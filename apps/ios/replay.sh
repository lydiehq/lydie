#!/bin/sh
# Plays the contracts' recordings on the real screens (UITests/), headlessly and without an
# Xcode project, as packages/plume/native/ios/uitest.sh does. Run ./build.sh -none first (it installs the
# app). -only <class or test>... for some of them, as HomeTests or HomeTests/testLocal. Prints a line for each recording.
set -e
cd "$(dirname "$0")"
[ -n "$HEAVY_HELD" ] || exec ../../scripts/heavy.sh "$PWD/replay.sh" "$@"
SIM=${SIMULATOR:?a simulator udid}
DEV=$(xcode-select -p)/Platforms/iPhoneSimulator.platform/Developer
OUT=build/uitest
CONTRACT=$(cd ../../packages/contract && pwd)
RUNNER=$OUT/LydieUITests-Runner.app
TESTS=$RUNNER/PlugIns/LydieUITests.xctest
rm -rf "$OUT" && mkdir -p "$OUT"
cp -R "$DEV/Library/Xcode/Agents/XCTRunner.app" "$RUNNER"
mv "$RUNNER/XCTRunner" "$RUNNER/LydieUITests-Runner"
plutil -replace CFBundleExecutable -string LydieUITests-Runner "$RUNNER/Info.plist"
plutil -replace CFBundleName -string LydieUITests-Runner "$RUNNER/Info.plist"
plutil -replace CFBundleIdentifier -string co.lydie.app.uitests.xctrunner "$RUNNER/Info.plist"
mkdir -p "$TESTS" "$RUNNER/Frameworks"
for name in XCTest XCUIAutomation Testing _Testing_Foundation; do
  cp -R "$DEV/Library/Frameworks/$name.framework" "$RUNNER/Frameworks/"
done
cp -R "$DEV"/Library/PrivateFrameworks/XCT*.framework \
  "$DEV"/usr/lib/libXCTestSwiftSupport.dylib "$DEV"/usr/lib/lib_TestingInterop.dylib "$RUNNER/Frameworks/"
xcrun -sdk iphonesimulator swiftc -target arm64-apple-ios18.0-simulator -module-name LydieUITests -parse-as-library \
  -emit-library -Xlinker -bundle -F "$DEV/Library/Frameworks" -F "$DEV/Library/PrivateFrameworks" -I "$DEV/usr/lib" -L "$DEV/usr/lib" \
  -framework XCTest -framework XCUIAutomation -lXCTestSwiftSupport \
  -Xlinker -rpath -Xlinker @executable_path/Frameworks ${TESTS_OF:-UITests/*.swift} "$CONTRACT"/generated/screens/swift/*.swift "$CONTRACT/src/screens/native/ScreenSupport.swift" -o "$TESTS/LydieUITests"
plutil -create xml1 "$TESTS/Info.plist"
plutil -insert CFBundleExecutable -string LydieUITests "$TESTS/Info.plist"
plutil -insert CFBundleIdentifier -string co.lydie.app.uitests "$TESTS/Info.plist"
plutil -insert CFBundleName -string LydieUITests "$TESTS/Info.plist"
plutil -insert CFBundlePackageType -string BNDL "$TESTS/Info.plist"
codesign --force --sign - "$TESTS" >/dev/null 2>&1
codesign --force --deep --sign - "$RUNNER" >/dev/null 2>&1
cat > "$OUT/LydieUITests.xctestrun" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>LydieUITests</key><dict>
    <key>IsUITestBundle</key><true/>
    <key>IsXCTRunnerHostedTestBundle</key><true/>
    <key>TestHostPath</key><string>__TESTROOT__/LydieUITests-Runner.app</string>
    <key>TestBundlePath</key><string>__TESTHOST__/PlugIns/LydieUITests.xctest</string>
    <key>TestHostBundleIdentifier</key><string>co.lydie.app.uitests.xctrunner</string>
    <key>UITargetAppPath</key><string>__TESTROOT__/../Lydie.app</string>
    <key>ProductModuleName</key><string>LydieUITests</string>
    <key>TestingEnvironmentVariables</key><dict><key>RECORDINGS</key><string>$CONTRACT/generated/screens/recordings</string></dict>
  </dict>
  <key>__xctestrun_metadata__</key><dict><key>FormatVersion</key><integer>1</integer></dict>
</dict></plist>
PLIST
if [ "$1" = "-only" ]; then
  shift
  for test in "$@"; do ONLY="$ONLY -only-testing:LydieUITests/$test"; done
fi
xcodebuild test-without-building -xctestrun "$OUT/LydieUITests.xctestrun" -destination "id=$SIM" \
  -derivedDataPath "$OUT/derived" $ONLY 2>&1
