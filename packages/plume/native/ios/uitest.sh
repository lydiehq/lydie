#!/bin/sh
# Types on the simulator's real software keyboard (UITests/KeyboardTests.swift), headlessly and
# without an Xcode project: a UI test bundle built with swiftc inside Xcode's own XCTRunner.app.
# Run ./build.sh first (it installs the proof). -only <test method> for one test.
set -e
cd "$(dirname "$0")"
SIM=${SIMULATOR:?a simulator udid}
DEV=$(xcode-select -p)/Platforms/iPhoneSimulator.platform/Developer
OUT=build/uitest
RUNNER=$OUT/PlumeUITests-Runner.app
TESTS=$RUNNER/PlugIns/PlumeUITests.xctest
rm -rf "$OUT" && mkdir -p "$OUT"
cp -R "$DEV/Library/Xcode/Agents/XCTRunner.app" "$RUNNER"
mv "$RUNNER/XCTRunner" "$RUNNER/PlumeUITests-Runner"
plutil -replace CFBundleExecutable -string PlumeUITests-Runner "$RUNNER/Info.plist"
plutil -replace CFBundleName -string PlumeUITests-Runner "$RUNNER/Info.plist"
plutil -replace CFBundleIdentifier -string co.lydie.plume.uitests.xctrunner "$RUNNER/Info.plist"
mkdir -p "$TESTS" "$RUNNER/Frameworks"
for name in XCTest XCUIAutomation Testing _Testing_Foundation; do
  cp -R "$DEV/Library/Frameworks/$name.framework" "$RUNNER/Frameworks/"
done
cp -R "$DEV"/Library/PrivateFrameworks/XCT*.framework \
  "$DEV"/usr/lib/libXCTestSwiftSupport.dylib "$DEV"/usr/lib/lib_TestingInterop.dylib "$RUNNER/Frameworks/"
xcrun -sdk iphonesimulator swiftc -target arm64-apple-ios17.0-simulator -module-name PlumeUITests -parse-as-library \
  -emit-library -Xlinker -bundle -F "$DEV/Library/Frameworks" -F "$DEV/Library/PrivateFrameworks" -I "$DEV/usr/lib" -L "$DEV/usr/lib" \
  -framework XCTest -framework XCUIAutomation -lXCTestSwiftSupport \
  -Xlinker -rpath -Xlinker @executable_path/Frameworks UITests/*.swift -o "$TESTS/PlumeUITests"
plutil -create xml1 "$TESTS/Info.plist"
plutil -insert CFBundleExecutable -string PlumeUITests "$TESTS/Info.plist"
plutil -insert CFBundleIdentifier -string co.lydie.plume.uitests "$TESTS/Info.plist"
plutil -insert CFBundleName -string PlumeUITests "$TESTS/Info.plist"
plutil -insert CFBundlePackageType -string BNDL "$TESTS/Info.plist"
codesign --force --sign - "$TESTS" >/dev/null 2>&1
codesign --force --deep --sign - "$RUNNER" >/dev/null 2>&1
cat > "$OUT/PlumeUITests.xctestrun" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>PlumeUITests</key><dict>
    <key>IsUITestBundle</key><true/>
    <key>IsXCTRunnerHostedTestBundle</key><true/>
    <key>TestHostPath</key><string>__TESTROOT__/PlumeUITests-Runner.app</string>
    <key>TestBundlePath</key><string>__TESTHOST__/PlugIns/PlumeUITests.xctest</string>
    <key>TestHostBundleIdentifier</key><string>co.lydie.plume.uitests.xctrunner</string>
    <key>UITargetAppPath</key><string>__TESTROOT__/../PlumeProof.app</string>
    <key>ProductModuleName</key><string>PlumeUITests</string>
    <key>TestingEnvironmentVariables</key><dict/>
  </dict>
  <key>__xctestrun_metadata__</key><dict><key>FormatVersion</key><integer>1</integer></dict>
</dict></plist>
PLIST
[ "$1" = "-only" ] && ONLY="-only-testing:PlumeUITests/KeyboardTests/$2"
xcodebuild test-without-building -xctestrun "$OUT/PlumeUITests.xctestrun" -destination "id=$SIM" \
  -derivedDataPath "$OUT/derived" $ONLY 2>&1
