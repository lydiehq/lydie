#!/bin/sh
# Times the engine in JavaScript against the one in Rust (packages/plume-rs), which no app has, on the same pages.
#   ./build.sh           on a simulator (SIMULATOR=<udid>), both engines; its numbers are the computer's
#   ./build.sh phone     makes PlumeBench.xcodeproj for a phone; "On a phone" in README.md has the rest
# Needs `rustup target add aarch64-apple-ios aarch64-apple-ios-sim`, which adds to the toolchain of packages/plume-rs.
set -e
cd "$(dirname "$0")"
ROOT=../../../../..
mkdir -p build/resources
if [ "$1" = phone ]; then TARGET=aarch64-apple-ios SDK=iphoneos; else TARGET=aarch64-apple-ios-sim SDK=iphonesimulator; fi
bun build $ROOT/packages/host/src/engine/plume-hosted.ts --outfile build/resources/hosted.js --format iife --target browser --minify >/dev/null
bun $ROOT/apps/android/plume/js/pages.ts build/resources/pages.json
cp $ROOT/packages/plume-lydie/definitions/hosted.json build/resources/
export CARGO_TARGET_DIR="$PWD/build/cargo" IPHONEOS_DEPLOYMENT_TARGET=18.0
(cd $ROOT/packages/plume-rs && "${CARGO:-cargo}" rustc -q -p plume-ffi --lib --release --target $TARGET --crate-type staticlib)
mkdir -p build/$SDK
cp build/cargo/$TARGET/release/libplume_ffi.a build/$SDK/
xcodegen --quiet
[ "$1" != phone ] || { echo "Open $PWD/PlumeBench.xcodeproj"; exit 0; }
SIM=${SIMULATOR:-booted}
ID=co.lydie.plume.bench
xcodebuild -quiet -project PlumeBench.xcodeproj -scheme PlumeBench -configuration Release -sdk iphonesimulator \
  -destination "generic/platform=iOS Simulator" -derivedDataPath build/derived CODE_SIGNING_ALLOWED=NO build
APP=build/derived/Build/Products/Release-iphonesimulator/PlumeBench.app
codesign --force --sign - "$APP" >/dev/null 2>&1
xcrun simctl install "$SIM" "$APP"
DATA=$(xcrun simctl get_app_container "$SIM" $ID data)
# An app on a phone may not compile JavaScript; a simulator would.
export SIMCTL_CHILD_JSC_useJIT=false
clear=-clear
for engine in JavaScript Rust Rust JavaScript; do
  rm -f "$DATA/Documents/bench.txt"
  xcrun simctl terminate "$SIM" $ID >/dev/null 2>&1 || true
  xcrun simctl launch "$SIM" $ID -$engine $clear >/dev/null
  clear=
  for _ in $(seq 1 600); do [ -f "$DATA/Documents/bench.txt" ] && break; sleep 0.5; done
  head -1 "$DATA/Documents/bench.txt"
done
tail -n +3 "$DATA/Documents/bench.txt"
