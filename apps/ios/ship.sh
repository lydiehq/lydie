#!/bin/sh
# The app for App Store Connect, from this Mac, which has no certificate: archived unsigned, signed ad hoc so
# that the export knows each part's entitlements, and signed by Apple's cloud at the export.
#   ./ship.sh archive   build/ship/Lydie.xcarchive; needs no account
#   ./ship.sh export    build/ship/Lydie.ipa, signed
#   ./ship.sh upload    to TestFlight
# export and upload take an App Store Connect team key from the environment: ASC_KEY_ID, ASC_ISSUER_ID and
# ASC_KEY_PATH (the .p8 file). README.md, "To TestFlight", has what is done once before.
set -e
cd "$(dirname "$0")"
OUT=$PWD/build/ship
ARCHIVE=$OUT/Lydie.xcarchive
APP=$ARCHIVE/Products/Applications/Lydie.app
key() {
  : "${ASC_KEY_ID:?the key id of an App Store Connect team key}" "${ASC_ISSUER_ID:?its issuer id}" "${ASC_KEY_PATH:?the path of its .p8 file}"
}

case "$1" in
archive)
  bun prepare.ts
  xcodegen --quiet
  rm -rf "$OUT" && mkdir -p "$OUT"
  # Paths in the binaries and their symbols start at the repository, not at this Mac's folders. Given here, as
  # the settings of the project do not reach its packages.
  ROOT=$(cd ../.. && pwd -P)
  nice xcodebuild archive -project Lydie.xcodeproj -scheme Lydie -configuration Release \
    -destination generic/platform=iOS -archivePath "$ARCHIVE" -derivedDataPath build/xcode \
    OTHER_SWIFT_FLAGS="\$(inherited) -file-prefix-map $ROOT=." OTHER_CFLAGS="\$(inherited) -ffile-prefix-map=$ROOT=." \
    CODE_SIGNING_ALLOWED=NO >"$OUT/archive.log" 2>&1 || { grep -E "error:" "$OUT/archive.log" | sort -u | head -30; exit 1; }
  sign() {
    if [ -z "$2" ]; then codesign --force --sign - "$1"; return; fi
    sed -e 's|$(LYDIE_ID)|co.lydie.app|g; s|$(LYDIE_APS)|production|g' "$2" >"$OUT/expanded.entitlements"
    ! grep -q '\$(' "$OUT/expanded.entitlements" || { echo "An entitlement of $2 was not expanded"; exit 1; }
    codesign --force --sign - --entitlements "$OUT/expanded.entitlements" "$1"
  }
  [ -d "$APP" ] || { echo "The archive has no app"; exit 1; }
  plutil -remove NSAppTransportSecurity "$APP/Info.plist"
  # Inside out: a signature covers what is in the bundle.
  for framework in "$APP"/Frameworks/*; do sign "$framework"; done
  sign "$APP/PlugIns/LydieShare.appex" Extensions/Share/Share.entitlements
  sign "$APP/PlugIns/LydieWidget.appex" Extensions/Widget/Widget.entitlements
  sign "$APP" Lydie.entitlements
  codesign --verify --deep --strict "$APP"
  du -sh "$APP" | cut -f1
  ;;
export)
  key
  cat >"$OUT/export.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>method</key><string>app-store-connect</string>
  <key>destination</key><string>export</string>
  <key>signingStyle</key><string>automatic</string>
  <key>teamID</key><string>73GQN42S3K</string>
  <key>manageAppVersionAndBuildNumber</key><false/>
</dict></plist>
PLIST
  rm -rf "$OUT/export"
  xcodebuild -exportArchive -archivePath "$ARCHIVE" -exportPath "$OUT/export" -exportOptionsPlist "$OUT/export.plist" \
    -allowProvisioningUpdates -authenticationKeyID "$ASC_KEY_ID" -authenticationKeyIssuerID "$ASC_ISSUER_ID" -authenticationKeyPath "$ASC_KEY_PATH"
  mv "$OUT"/export/*.ipa "$OUT/Lydie.ipa"
  ;;
upload)
  key
  xcrun altool --upload-package "$OUT/Lydie.ipa" --api-key "$ASC_KEY_ID" --api-issuer "$ASC_ISSUER_ID" --p8-file-path "$ASC_KEY_PATH"
  ;;
*)
  sed -n '2,9s/^# \{0,1\}//p' "$0"
  exit 1
  ;;
esac
