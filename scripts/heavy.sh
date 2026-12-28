#!/bin/sh
# Runs one heavy command at a time across every session on this machine: builds, simulators,
# browser suites, fuzzers and whole test suites. Several of them at once ran the machine out of
# memory and disk. Usage: scripts/heavy.sh <command...>   (HEAVY_SLOTS=2 allows two)
set -u

# From inside a heavy command: it has its turn already.
if [ -n "${HEAVY_HELD:-}" ]; then exec "$@"; fi

dir="${HEAVY_DIR:-$HOME/Library/Caches/lydie-heavy}"
slots="${HEAVY_SLOTS:-1}"
min_free_mb="${HEAVY_MIN_FREE_MB:-1500}"
mkdir -p "$dir/line"

free_mb() { df -m "$HOME" | awk 'NR==2 {print $4}'; }

# Waiters are served in the order they came, so a short check is not passed over for an hour.
ticket="$(date +%s)-$$"
echo "$*" >"$dir/line/$ticket"
lock=""
trap 'rm -f "$dir/line/$ticket"; [ -n "$lock" ] && rm -rf "$lock"' EXIT INT TERM

first_in_line() {
  for t in $(ls "$dir/line" | sort -t- -k1,1n -k2,2n); do
    if kill -0 "${t##*-}" 2>/dev/null; then
      [ "$t" = "$ticket" ]
      return
    fi
    rm -f "$dir/line/$t"
  done
  return 1
}

take() {
  i=1
  while [ "$i" -le "$slots" ]; do
    try="$dir/slot-$i"
    if mkdir "$try" 2>/dev/null; then
      lock="$try"
      echo $$ >"$lock/pid"
      echo "$*" >"$lock/command"
      return 0
    fi
    owner=$(cat "$try/pid" 2>/dev/null || echo "")
    if [ -n "$owner" ] && ! kill -0 "$owner" 2>/dev/null; then
      rm -rf "$try"
      continue
    fi
    i=$((i + 1))
  done
  return 1
}

waited=0
until first_in_line && take "$@"; do
  if [ $((waited % 60)) -eq 0 ]; then
    ahead=$(($(ls "$dir/line" | wc -l) - 1))
    echo "heavy: waiting, $ahead in line; running: $(cat "$dir"/slot-*/command 2>/dev/null | head -1 | cut -c1-80)" >&2
  fi
  sleep 5
  waited=$((waited + 5))
done
rm -f "$dir/line/$ticket"

if [ "$(free_mb)" -lt "$min_free_mb" ]; then
  echo "heavy: only $(free_mb) MB free, under $min_free_mb. Free space first." >&2
  exit 75
fi

HEAVY_HELD=1 nice -n 10 "$@"
