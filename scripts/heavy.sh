#!/bin/sh
# Runs one heavy command at a time across every session on this machine: builds, simulators,
# browser suites, fuzzers and whole test suites. Several of them at once ran the machine out of
# memory and disk. Usage: scripts/heavy.sh <command...>   (HEAVY_SLOTS=2 allows two)
set -u
dir="${HEAVY_DIR:-$HOME/Library/Caches/lydie-heavy}"
slots="${HEAVY_SLOTS:-1}"
min_free_mb="${HEAVY_MIN_FREE_MB:-1500}"
mkdir -p "$dir"

free_mb() { df -m "$HOME" | awk 'NR==2 {print $4}'; }

take() {
  i=1
  while [ "$i" -le "$slots" ]; do
    lock="$dir/slot-$i"
    if mkdir "$lock" 2>/dev/null; then
      echo $$ >"$lock/pid"
      echo "$*" >"$lock/command"
      return 0
    fi
    owner=$(cat "$lock/pid" 2>/dev/null || echo "")
    if [ -n "$owner" ] && ! kill -0 "$owner" 2>/dev/null; then
      rm -rf "$lock"
      continue
    fi
    i=$((i + 1))
  done
  return 1
}

waited=0
until take "$@"; do
  if [ $((waited % 60)) -eq 0 ]; then
    echo "heavy: waiting for $(cat "$dir"/slot-*/command 2>/dev/null | head -1)" >&2
  fi
  sleep 5
  waited=$((waited + 5))
done
trap 'rm -rf "$lock"' EXIT INT TERM

if [ "$(free_mb)" -lt "$min_free_mb" ]; then
  echo "heavy: only $(free_mb) MB free, under $min_free_mb. Free space first." >&2
  exit 75
fi

nice -n 10 "$@"
