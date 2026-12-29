#!/bin/sh
# Builds the app for a simulator without an Xcode project. Waits for its turn (scripts/heavy.sh) by itself.
#   ./build.sh -compile            does it build? Only errors are printed; no simulator
#   ./build.sh -app                build/Lydie.app, for verify.sh
# The rest installs it on the shared simulator, which has to be booted, and starts it with the arguments:
#   ./build.sh                     the app on the notes of that simulator
#   ./build.sh -none               installs it only
#   ./build.sh -selftest | -keychain | -wiring | -measure      checks and measures; prints JSON
#   ./build.sh -conformance "$PWD/../../packages/runtime/conformance"   the core's recordings
#   ./build.sh -seeded [-view board]                            the app over 7,000 pages
# RELEASE=1: as shipped, for measurements; else a debug build, which only compiles the files that changed.
# API=http://localhost:4100: with accounts, on a local server (only a debug build takes one without TLS).
# JIT=1: a simulator may compile JavaScript, a phone may not.
set -e
cd "$(dirname "$0")"
[ -n "$HEAVY_HELD" ] || exec ../../scripts/heavy.sh "$PWD/build.sh" "$@"
SIM=${SIMULATOR:-$(xcrun simctl list devices | sed -n 's/^ *lydie-shared (\([0-9A-F-]*\)).*/\1/p' | head -1)}
BUILD=build
APP=$BUILD/Lydie.app
ID=co.lydie.app
if [ -n "$RELEASE" ]; then CONF=release PRODUCTS=Release; else CONF=debug PRODUCTS=Debug; fi
bun prepare.ts
xcodegen --quiet
# The names as a release has them: the tests and the notes of a simulator are that app's.
expand() {
  sed -e "s|\$(PRODUCT_BUNDLE_IDENTIFIER)|$ID|; s|\$(EXECUTABLE_NAME)|Lydie|; s|\$(PRODUCT_NAME)|Lydie|; s|\$(LYDIE_NAME)|Lydie|; s|\$(LYDIE_SCHEME)|lydie|" \
    -e "s|\$(PRODUCT_BUNDLE_PACKAGE_TYPE)|APPL|; s|\$(DEVELOPMENT_LANGUAGE)|en|; s|\$(LYDIE_ID)|$ID|; s|\$(LYDIE_APS)|development|" \
    -e "s|\$(MARKETING_VERSION)|$(setting MARKETING_VERSION)|; s|\$(CURRENT_PROJECT_VERSION)|$(setting CURRENT_PROJECT_VERSION)|" \
    -e "s|\$(LYDIE_API_URL)|$API|; s|\$(LYDIE_WEB_URL)|$API|; s|\$(LYDIE_UPDATE_URL)||" "$1"
}
setting() { sed -n "s/^ *$1: \"\(.*\)\"$/\1/p" project.yml; }
# A simulator reads what the app may do from the binary, not from its signature.
mkdir -p "$BUILD"
RIGHTS=$PWD/$BUILD/simulator.entitlements
expand Lydie.entitlements >"$RIGHTS"
plutil -insert application-identifier -string "73GQN42S3K.$ID" "$RIGHTS"
xcrun derq query -f xml -i "$RIGHTS" -o "$RIGHTS.der" --raw
# The SDK is said to the linker: Swift says 18.0, and iOS gives such an app the look and the bars it had then.
nice swift build --scratch-path "$BUILD/swift" --triple arm64-apple-ios18.0-simulator \
  --sdk "$(xcrun --sdk iphonesimulator --show-sdk-path)" -c $CONF ${RELEASE:+-Xswiftc -DHARNESS} \
  -Xlinker -rpath -Xlinker @executable_path/Frameworks \
  -Xlinker -platform_version -Xlinker ios-simulator -Xlinker 18.0 -Xlinker "$(xcrun --sdk iphonesimulator --show-sdk-version)" \
  -Xlinker -sectcreate -Xlinker __TEXT -Xlinker __entitlements -Xlinker "$RIGHTS" \
  -Xlinker -sectcreate -Xlinker __TEXT -Xlinker __ents_der -Xlinker "$RIGHTS.der" >"$BUILD/swift.log" 2>&1 || {
  perl -pe 's/\e\[[0-9;]*m//g; s/\e\]8;;[^\\]*\\//g' "$BUILD/swift.log" | grep -E '^/.*error:|^error:' | sort -u | cut -c1-300 | head -40
  exit 1
}
# The scripts, when something they are made of is newer.
SCRIPTS=$BUILD/scripts
if [ ! -f "$SCRIPTS/core.js" ] || [ -n "$(find js bundle.ts ../../packages/*/src ../../packages/runtime/conformance ../../packages/*/package.json ../../scripts/screens ../../scripts/seed ../../bun.lock -name '*.ts' -newer "$SCRIPTS/core.js" -print -quit -o -name '*.json' -newer "$SCRIPTS/core.js" -print -quit)" ]; then
  mkdir -p "$SCRIPTS"
  bun bundle.ts "$SCRIPTS" >"$BUILD/bundle.log" 2>&1 || { rm -f "$SCRIPTS/core.js"; grep -E "error|would not" "$BUILD/bundle.log" | head -10; exit 1; }
fi
[ "$1" != "-compile" ] || exit 0
vtool -show-build $BUILD/swift/out/Products/$PRODUCTS-iphonesimulator/LydieMain | grep -q "sdk $(xcrun --sdk iphonesimulator --show-sdk-version)" || { echo "error: the app would run with the look of an older iOS"; exit 1; }
rm -rf "$APP" && mkdir -p "$APP/Frameworks"
cp $BUILD/swift/out/Products/$PRODUCTS-iphonesimulator/LydieMain "$APP/Lydie"
cp "$SCRIPTS"/*.js "$APP/"
cp Resources/* "$APP/"
expand Info.plist >"$APP/Info.plist"
xcrun actool Assets.xcassets --compile "$APP" --platform iphonesimulator --target-device iphone --target-device ipad \
  --minimum-deployment-target 18.0 --app-icon AppIcon --output-partial-info-plist $BUILD/icon.plist >$BUILD/actool.log
plutil -insert MinimumOSVersion -string 18.0 "$APP/Info.plist"
plutil -insert UIDeviceFamily -json '[1]' "$APP/Info.plist"
/usr/libexec/PlistBuddy -c "Merge $BUILD/icon.plist" "$APP/Info.plist"
cp -R "$BUILD/swift/out/Products/$PRODUCTS-iphonesimulator/powersync-sqlite-core.framework" "$APP/Frameworks/"
codesign --force --sign - "$APP/Frameworks/powersync-sqlite-core.framework" >/dev/null 2>&1
codesign --force --sign - "$APP" >/dev/null 2>&1

[ "$1" != "-app" ] || exit 0
xcrun simctl install "$SIM" "$APP"
[ "$1" != "-none" ] || exit 0
xcrun simctl terminate "$SIM" $ID >/dev/null 2>&1 || true
DATA=$(xcrun simctl get_app_container "$SIM" $ID data)
rm -f "$DATA/Documents/selftest.json"
[ -n "$JIT" ] || export SIMCTL_CHILD_JSC_useJIT=false
xcrun simctl launch "$SIM" $ID "$@" >/dev/null
case " $* " in
  *" -selftest "* | *" -measure "* | *" -speed "* | *" -conformance "* | *" -keychain "* | *" -wiring "*)
    for _ in $(seq 1 600); do [ -f "$DATA/Documents/selftest.json" ] && break; sleep 0.5; done
    cat "$DATA/Documents/selftest.json"
    ;;
esac
