#!/bin/sh
# Shared things survive the app being killed while it saves them, in the real App Group of a simulator: each
# becomes one page with its file, whenever the kill came. Run ./build.sh -none first; SIMULATOR=<udid>.
set -e
SIM=${SIMULATOR:?a simulator udid}
ID=co.lydie.app
export SIMCTL_CHILD_JSC_useJIT=false
QUEUE=$(xcrun simctl get_app_container "$SIM" $ID group.$ID)/capture/queue
DATABASE=$(xcrun simctl get_app_container "$SIM" $ID data)/Library/lydie-local.db

fail() { echo "FAIL $1"; exit 1; }
launch() { PID=$(xcrun simctl launch "$SIM" $ID | sed 's/.*: //'); }
# The tables under PowerSync's views: this Mac's sqlite3 cannot read one of the store's triggers, and only with
# this setting reads the rest.
rows() { sqlite3 -readonly "$DATABASE" "PRAGMA writable_schema = ON; $1" 2>/dev/null || true; }
until_is() { # <what> <wanted> <command>
  for _ in $(seq 1 300); do
    [ "$(eval "$3")" = "$2" ] && return
    sleep 0.1
  done
  fail "$1: want $2, have $(eval "$3")"
}
pages() { rows "SELECT count(*) FROM ps_data_local__documents WHERE data ->> 'title' = '$1'"; }
attached() { rows "SELECT count(*) FROM ps_data_local__attachments a JOIN ps_data_local__documents d ON d.id = a.data ->> 'document_id' WHERE d.data ->> 'title' = '$1'"; }
# As the extension leaves it (Share/CaptureQueue.swift): whole, then renamed.
share() {
  ITEM=$(uuidgen | tr 'A-Z' 'a-z')
  PHOTO=$(uuidgen | tr 'A-Z' 'a-z')
  mkdir -p "$QUEUE/.new-$(date +%s)-$ITEM"
  cd "$QUEUE/.new-"*"-$ITEM"
  printf 'the bytes of %s' "$1" >"$PHOTO"
  printf '{"version":1,"id":"%s","createdAt":"2026-12-28T10:00:00Z","title":"%s","note":"By the lake","files":[{"id":"%s","name":"lake.png","type":"image/png"}],"destination":{"kind":"local"}}' \
    "$ITEM" "$1" "$PHOTO" >item.json
  cd /
  mv "$QUEUE/.new-"*"-$ITEM" "$QUEUE/$ITEM"
}

RUN=$(date +%s)
xcrun simctl terminate "$SIM" $ID >/dev/null 2>&1 || true

# Between the save and the removal: the item cannot be moved away, so the app stands there.
share "Locked $RUN"
chflags uchg "$QUEUE/$ITEM"
launch
until_is "the page is saved" 1 "attached 'Locked $RUN'"
sleep 1
kill -9 "$PID"
[ -d "$QUEUE/$ITEM" ] || fail "the item left the queue"
chflags nouchg "$QUEUE/$ITEM"
launch
until_is "the item leaves" gone "[ -d '$QUEUE/$ITEM' ] || echo gone"
[ "$(pages "Locked $RUN")/$(attached "Locked $RUN")" = 1/1 ] || fail "pages/files: $(pages "Locked $RUN")/$(attached "Locked $RUN")"
echo "ok   killed between the save and the removal"
xcrun simctl terminate "$SIM" $ID >/dev/null 2>&1 || true

# Anywhere: a kill at a later moment of the start each time.
EARLY=0
for round in $(seq 1 12); do
  share "Round $round of $RUN"
  launch
  sleep "$(echo "scale=2; $round * 0.3" | bc)"
  kill -9 "$PID" 2>/dev/null || true
  [ ! -d "$QUEUE/$ITEM" ] || EARLY=$((EARLY + 1))
done
launch
until_is "the queue is empty" 0 "ls '$QUEUE' | wc -l | tr -d ' '"
for round in $(seq 1 12); do
  title="Round $round of $RUN"
  [ "$(pages "$title")/$(attached "$title")" = 1/1 ] || fail "$title: pages/files $(pages "$title")/$(attached "$title")"
done
[ "$EARLY" -gt 0 ] && [ "$EARLY" -lt 12 ] || fail "$EARLY of 12 kills came before the item had left: they have to be on both sides"
echo "ok   12 kills, $EARLY of them before the item had left the queue"
xcrun simctl terminate "$SIM" $ID >/dev/null 2>&1 || true
