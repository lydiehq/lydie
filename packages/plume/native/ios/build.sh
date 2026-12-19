#!/bin/sh
# Builds the proof for the iOS simulator without an Xcode project, installs it on the booted
# simulator and starts it. Arguments after the script name are passed to the app:
#   ./build.sh              the sample document
#   ./build.sh -selftest    run the self-test and print its result
#   ./build.sh -selftest -long    the same on a 5,000-block document
set -e
cd "$(dirname "$0")"
(cd ../.. && bun scripts/bundle.ts >/dev/null)
APP=build/PlumeProof.app
ID=co.lydie.plume.proof
rm -rf build && mkdir -p "$APP"
xcrun -sdk iphonesimulator swiftc -O -target arm64-apple-ios17.0-simulator \
  -module-name PlumeProof -parse-as-library Sources/PlumeKit/*.swift Sources/Proof/*.swift -o "$APP/PlumeProof"
cp Info.plist ../../dist/plume.js "$APP/"
codesign --force --sign - "$APP" >/dev/null 2>&1
xcrun simctl install booted "$APP"
xcrun simctl terminate booted $ID >/dev/null 2>&1 || true
DATA=$(xcrun simctl get_app_container booted $ID data)
rm -f "$DATA/Documents/selftest.json"
xcrun simctl launch booted $ID "$@" >/dev/null
case " $* " in
  *" -selftest "*)
    for _ in $(seq 1 60); do [ -f "$DATA/Documents/selftest.json" ] && break; sleep 0.5; done
    cat "$DATA/Documents/selftest.json"
    ;;
esac
