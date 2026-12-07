#!/usr/bin/env bash
# Builds a universal (Intel + Apple Silicon) Manifest DMG, ad-hoc signed.
# Run on macOS: npm run dist:mac
# Output: release/Manifest-<version>-mac.dmg
set -euo pipefail
cd "$(dirname "$0")/.."

VERSION=$(node -p "require('./package.json').version")
APP=release/mac-universal/Manifest.app
DMG=release/Manifest-$VERSION-mac.dmg

# 1. Build the web UI and package a universal .app (no Developer ID).
npm run build
CSC_IDENTITY_AUTO_DISCOVERY=false npx electron-builder --mac dir --universal --publish never

# 2. Ad-hoc sign so Apple Silicon Macs will run it.
codesign --force --deep --sign - "$APP"
codesign --verify --deep --strict "$APP"

# 3. Wrap the signed app in a DMG with an Applications shortcut.
rm -rf release/dmg-src "$DMG"
mkdir release/dmg-src
ditto "$APP" release/dmg-src/Manifest.app
ln -s /Applications release/dmg-src/Applications
hdiutil create -volname "Manifest $VERSION" -srcfolder release/dmg-src -ov -format UDZO "$DMG"
rm -rf release/dmg-src

echo "Built $DMG"
