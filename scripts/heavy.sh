#!/bin/sh
# Heavy commands take turns across every session on this machine: builds, simulators, browser suites,
# fuzzers and whole test suites. Several at once ran it out of memory and disk. Three lanes, one command
# in each: "ios" (one shared build folder and simulator), "light" (unit tests and typechecks) and "main".
# Usage: scripts/heavy.sh <command...>   HEAVY_LANE=ios|light|main overrides the guess; HEAVY_MAX_MIN=60.
set -u

# From inside a heavy command: it has its turn already.
if [ -n "${HEAVY_HELD:-}" ]; then exec "$@"; fi

dir="${HEAVY_DIR:-$HOME/Library/Caches/lydie-heavy}"
min_free_mb="${HEAVY_MIN_FREE_MB:-1500}"
max_min="${HEAVY_MAX_MIN:-60}"

is_ios() {
  case "$1" in
  *apps/ios* | *native/ios* | *xcodebuild* | *simctl* | *"swift test"* | *"swift build"*) return 0 ;;
  esac
  return 1
}
lane="${HEAVY_LANE:-}"
if [ -z "$lane" ]; then
  if is_ios "$PWD $*"; then lane=ios; else lane=main; fi
fi
case "$lane" in
ios | light)
  slot="$dir/slot-$lane"
  line="$dir/line-$lane"
  ;;
*)
  slot="$dir/slot-1"
  line="$dir/line"
  ;;
esac
mkdir -p "$line"

free_mb() { df -m "$HOME" | awk 'NR==2 {print $4}'; }

# Waiters are served in the order they came, so a short check is not passed over for an hour.
ticket="$(date +%s)-$$"
echo "$*" >"$line/$ticket"
lock=""
trap 'rm -f "$line/$ticket"; [ -n "$lock" ] && rm -rf "$lock"' EXIT
trap 'exit 130' INT TERM

first_in_line() {
  for t in $(ls "$line" | sort -t- -k1,1n -k2,2n); do
    if kill -0 "${t##*-}" 2>/dev/null; then
      [ "$t" = "$ticket" ]
      return
    fi
    rm -f "$line/$t"
  done
  return 1
}

held() {
  owner=$(cat "$1/pid" 2>/dev/null || echo "")
  [ -d "$1" ] || return 1
  if [ -n "$owner" ] && ! kill -0 "$owner" 2>/dev/null; then
    rm -rf "$1"
    return 1
  fi
  return 0
}

take() {
  # A build or simulator run that took its turn in the main lane still has the shared build folder.
  if [ "$lane" = ios ] && held "$dir/slot-1" && is_ios "$(cat "$dir/slot-1/command" 2>/dev/null)"; then
    return 1
  fi
  held "$slot" && return 1
  mkdir "$slot" 2>/dev/null || return 1
  lock="$slot"
  echo $$ >"$lock/pid"
  echo "$*" >"$lock/command"
}

waited=0
until first_in_line && take "$@"; do
  if [ $((waited % 60)) -eq 0 ]; then
    ahead=$(($(ls "$line" | wc -l) - 1))
    echo "heavy ($lane): waiting, $ahead in line; running: $(cut -c1-80 "$slot/command" 2>/dev/null)" >&2
  fi
  sleep 5
  waited=$((waited + 5))
done
rm -f "$line/$ticket"

if [ "$(free_mb)" -lt "$min_free_mb" ]; then
  echo "heavy: only $(free_mb) MB free, under $min_free_mb. Free space first." >&2
  exit 75
fi

# Its own process group, so a command over its time is stopped with everything it started.
HEAVY_HELD=1 nice -n 10 perl -e '
  my $max = shift;
  my $pid = fork();
  if (!$pid) { setpgrp(0, 0); exec @ARGV or exit 127; }
  $SIG{ALRM} = sub {
    print STDERR "heavy: over $max minutes, stopped. Split the command or set HEAVY_MAX_MIN.\n";
    kill "TERM", -$pid; sleep 5; kill "KILL", -$pid;
  };
  $SIG{TERM} = $SIG{INT} = sub { kill "TERM", -$pid };
  alarm($max * 60);
  waitpid($pid, 0);
  exit(($? & 127) ? 124 : $? >> 8);
' "$max_min" "$@"
