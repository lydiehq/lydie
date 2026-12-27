#!/bin/sh
# Builds the proof for the iOS simulator without an Xcode project, installs it on a simulator that is
# already booted (`xcrun simctl boot <udid>`, no window) and starts it. README.md has the results.
#   SIMULATOR=<udid> ./build.sh                       the list of pages
#   SIMULATOR=<udid> ./build.sh -create               the same, after making three pages
#   SIMULATOR=<udid> ./build.sh -selftest             measures and checks; prints JSON
#   ... ./build.sh -selftest -hosted "Core proof"  also against a local core on port 4100 (-skiplocal: only that)
# The simulator lets an app compile JavaScript and a phone does not, so the script turns that off;
# JIT=1 leaves it on.
set -e
cd "$(dirname "$0")"
SIM=${SIMULATOR:-booted}
APP=build/CoreProof.app
ID=co.lydie.core.proof
ROOT=../..
SQLITE=$ROOT/node_modules/@op-engineering/op-sqlite/cpp
# PowerSync's Rust core as the phone app's own pods have it (`pod install` in apps/mobile fetched it).
POWERSYNC=${POWERSYNC_XCFRAMEWORK:-$ROOT/apps/mobile/ios/Pods/powersync-sqlite-core/powersync-sqlite-core.xcframework}
FRAMEWORK=$POWERSYNC/ios-arm64_x86_64-simulator/powersync-sqlite-core.framework
TARGET=arm64-apple-ios17.0-simulator
[ -d "$FRAMEWORK" ] || { echo "No PowerSync core at $FRAMEWORK"; exit 1; }
rm -f build/objects/shim.o; rm -rf "$APP" && mkdir -p "$APP/Frameworks" build/objects

bun build js/globals.ts --format=iife --target=browser --minify --outfile="$APP/globals.js" >/dev/null
bun build js/entry.ts --format=iife --target=browser --minify --outfile="$APP/core.js" >/dev/null
# The editor beside it, for typing while the core works: the phone app's built engine (`bun run build:plume`
# there) and PlumeKit as last committed, so other work on either does not stop this one.
cp $ROOT/apps/mobile/modules/plume/ios/plume-hosted-engine.js "$APP/editor.js"
PLUMEKIT=packages/plume/native/ios/Sources/PlumeKit
rm -rf build/plume && mkdir -p build/plume
(cd $ROOT && git archive HEAD $PLUMEKIT) | tar -x -C build/plume
# The options op-sqlite builds with, and full-text search.
if [ ! -f build/objects/sqlite3.o ]; then
  xcrun -sdk iphonesimulator clang -c -O2 -target $TARGET "$SQLITE/sqlite3.c" -o build/objects/sqlite3.o -w \
    -DSQLITE_ENABLE_FTS5=1 -DSQLITE_THREADSAFE=2 -DSQLITE_DQS=0 -DSQLITE_DEFAULT_MEMSTATUS=0 \
    -DSQLITE_DEFAULT_WAL_SYNCHRONOUS=1 -DSQLITE_LIKE_DOESNT_MATCH_BLOBS=1 -DSQLITE_MAX_EXPR_DEPTH=0 \
    -DSQLITE_OMIT_SHARED_CACHE=1 -DSQLITE_USE_ALLOCA=1 -DHAVE_USLEEP=1 -DSQLITE_ENABLE_LOCKING_STYLE=0
fi
xcrun -sdk iphonesimulator clang -c -O2 -target $TARGET -I"$SQLITE" Sources/CSQLite/shim.c -o build/objects/shim.o
xcrun -sdk iphonesimulator swiftc -O -swift-version 5 -target $TARGET -module-name CoreProof -parse-as-library \
  -Xcc -I"$SQLITE" -import-objc-header Sources/CSQLite/shim.h \
  Sources/CoreHost/*.swift Sources/Proof/*.swift build/plume/$PLUMEKIT/*.swift \
  build/objects/sqlite3.o build/objects/shim.o -o "$APP/CoreProof"
cp Info.plist "$APP/"
cp -R "$FRAMEWORK" "$APP/Frameworks/"
codesign --force --sign - "$APP/Frameworks/powersync-sqlite-core.framework" >/dev/null 2>&1
codesign --force --sign - "$APP" >/dev/null 2>&1

xcrun simctl install "$SIM" "$APP"
xcrun simctl terminate "$SIM" $ID >/dev/null 2>&1 || true
DATA=$(xcrun simctl get_app_container "$SIM" $ID data)
rm -f "$DATA/Documents/selftest.json"
[ -n "$JIT" ] || export SIMCTL_CHILD_JSC_useJIT=false
xcrun simctl launch "$SIM" $ID "$@" >/dev/null
case " $* " in
  *" -selftest "*)
    for _ in $(seq 1 1200); do [ -f "$DATA/Documents/selftest.json" ] && break; sleep 0.5; done
    cat "$DATA/Documents/selftest.json"
    ;;
esac
