#!/bin/sh
# Builds the proof for the iOS simulator without an Xcode project, installs it on the booted
# simulator and starts it. Arguments after the script name are passed to the app:
#   ./build.sh              the sample document
#   ./build.sh -lydie       a page of Lydie's own nodes, on an engine with Lydie's schema
#                           (-end: scrolled to its end; -focus: keyboard and formatting bar;
#                           -ring: the embed selected; -cell: a table cell's sheet;
#                           -grid [cells|wide|across]: typing in a grid cell, cells selected,
#                           the last cell of a table wider than the page, or a selection run
#                           from the line above a table into it)
#   ./build.sh -selftest    run the self-test (both schemas) and print its result
#   ./build.sh -selftest -long    time a 5,000-block document (-blocks N for another size)
#   ./build.sh -selftest -conformance    replay the recordings of packages/plume and packages/plume-lydie (-only <part of a name>)
# SIMULATOR=<udid> picks a device when more than one is booted.
set -e
cd "$(dirname "$0")"
SIM=${SIMULATOR:-booted}
(cd ../.. && bun scripts/bundle.ts >/dev/null)
APP=build/PlumeProof.app
ID=co.lydie.plume.proof
rm -rf build && mkdir -p "$APP"
# Lydie's engine is the phone app's own bundle entry, in both table modes (the conformance
# recordings ask for either). lydie.js is the one the sample and the self-test use:
# PLUME_TABLES=object draws tables as one read-only object instead of a grid of cells.
for tables in grid object; do
  bun build ../../../../apps/mobile/modules/plume/engine.ts --outfile "$APP/lydie-$tables.js" --format iife \
    --target browser --minify --define "PLUME_TABLES=\"$tables\"" >/dev/null
  bun build ../../../plume-lydie/native/hosted.ts --outfile "$APP/hosted-$tables.js" --format iife \
    --target browser --minify --define "PLUME_TABLES=\"$tables\"" >/dev/null
done
cp "$APP/lydie-${PLUME_TABLES:-grid}.js" "$APP/lydie.js"
# The phone app's engine for hosted pages, whose replicas the self-test has edit one page.
bun build ../../../../apps/mobile/modules/plume/hosted.ts --outfile "$APP/shared.js" --format iife \
  --target browser --minify >/dev/null
mkdir -p "$APP/conformance"
cp ../../conformance/*.json ../../../plume-lydie/conformance/*.json "$APP/conformance/"
# The pod's deployment target, so nothing newer slips into PlumeKit.
xcrun -sdk iphonesimulator swiftc -O -target arm64-apple-ios16.4-simulator \
  -module-name PlumeProof -parse-as-library Sources/PlumeKit/*.swift Sources/Proof/*.swift -o "$APP/PlumeProof"
cp Info.plist ../../dist/plume.js "$APP/"
codesign --force --sign - "$APP" >/dev/null 2>&1
xcrun simctl install "$SIM" "$APP"
xcrun simctl terminate "$SIM" $ID >/dev/null 2>&1 || true
DATA=$(xcrun simctl get_app_container "$SIM" $ID data)
rm -f "$DATA/Documents/selftest.json"
xcrun simctl launch "$SIM" $ID "$@" >/dev/null
case " $* " in
  *" -selftest "*)
    for _ in $(seq 1 360); do [ -f "$DATA/Documents/selftest.json" ] && break; sleep 0.5; done
    cat "$DATA/Documents/selftest.json"
    ;;
esac
