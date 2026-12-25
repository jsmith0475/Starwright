#!/bin/bash
# Makes Starwright.app, for macOS 12 or newer. Nothing is downloaded.
#   desktop/mac/build.sh            dist/Starwright.app, for this Mac. Needs Apple's command line tools
#                                   (xcode-select --install).
#   desktop/mac/build.sh --zip      for Macs with Apple chips and with Intel ones, and dist/Starwright-mac.zip of it,
#                                   for a release. Needs Xcode: the small tools no longer build for Intel.
#
# Without a developer certificate the app is for the Mac that built it. Others get a warning from macOS. To sign one
# for everybody:  SIGN="Developer ID Application: Your Name (TEAMID)" desktop/mac/build.sh --zip
# and then hand the zip to Apple:  xcrun notarytool submit dist/Starwright-mac.zip --keychain-profile … --wait
set -euo pipefail
cd "$(dirname "$0")/../.."
HERE=desktop/mac
OUT="${OUT:-dist}"
APP="$OUT/Starwright.app"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
VERSION="$(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' package.json)"

rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources/game/media"

archs=("$(uname -m)")
if [ "${1:-}" = --zip ]; then archs=(arm64 x86_64); fi
for arch in "${archs[@]}"; do
  # shellcheck disable=SC2086
  swiftc -O -swift-version 5 -target "$arch-apple-macos12.0" ${CHECK:+-D CHECK} -o "$WORK/$arch" "$HERE/main.swift" ${CHECK:+$HERE/check.swift}
done
lipo -create -output "$APP/Contents/MacOS/Starwright" "${archs[@]/#/$WORK/}"

# The game, as it is. media/ is mostly pictures for the README; the game itself reads only the leaves and bark.
cp -R index.html css js LICENSE "$APP/Contents/Resources/game/"
cp -R media/flora "$APP/Contents/Resources/game/media/"

swift "$HERE/icon.swift" "$WORK/Starwright.iconset"
iconutil -c icns -o "$APP/Contents/Resources/Starwright.icns" "$WORK/Starwright.iconset"

cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>Starwright</string>
  <key>CFBundleIdentifier</key><string>${BUNDLE_ID:-io.github.jsmith0475.starwright}</string>
  <key>CFBundleExecutable</key><string>Starwright</string>
  <key>CFBundleIconFile</key><string>Starwright</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>$VERSION</string>
  <key>CFBundleVersion</key><string>$VERSION</string>
  <key>LSMinimumSystemVersion</key><string>12.0</string>
  <key>LSApplicationCategoryType</key><string>public.app-category.simulation-games</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSHumanReadableCopyright</key><string>Copyright (c) 2026 Jerry Smith. MIT License.</string>
</dict></plist>
PLIST

codesign --force --options runtime --sign "${SIGN:--}" ${SIGN:+--timestamp} "$APP"
codesign --verify --strict "$APP"
if [ "${1:-}" = --zip ]; then ditto -c -k --keepParent "$APP" "$OUT/Starwright-mac.zip"; fi
echo "Made $APP"
