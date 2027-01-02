#!/bin/bash
set -euo pipefail
bash scripts/macos/test.sh
version=$(node -p 'require("./package.json").version')
out="$PWD/out/mac"
work=$(mktemp -d)
app="$work/image/FUEL Free Setup.app"
res="$app/Contents/Resources"
bin="$app/Contents/MacOS"
icons="$work/FUEL.iconset"
mkdir -p "$res" "$bin" "$icons" "$out"
tgz=$(npm pack --ignore-scripts --pack-destination "$out" --silent)
cp "$out/$tgz" "$res/plugin.tgz"
(cd "$res" && shasum -a 256 plugin.tgz > plugin.sha256)
echo "$version" > "$res/version.txt"
cp scripts/macos/manage.sh "$res/"
cp docs/mac.zh.md "$res/安装与故障帮助.txt"
cat docs/privacy-and-services.zh.md LICENSE docs/*MIT.txt dist/parser/LICENSE.txt dist/parser/ThirdPartyNoticeText.txt > "$res/隐私与开源声明.txt"
cp docs/guide.en.md "$res/Setup help.txt"
cat docs/guide.en.md SECURITY.md LICENSE docs/*MIT.txt dist/parser/LICENSE.txt dist/parser/ThirdPartyNoticeText.txt > "$res/Privacy & licenses.txt"
swift scripts/macos/Icon.swift "$icons"
iconutil -c icns "$icons" -o "$res/FUEL.icns"
cp "$icons/icon_128x128.png" "$res/logo.png"
bash scripts/macos/universal.sh scripts/macos/Setup.swift "$bin/Setup"
cat > "$app/Contents/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>Setup</string>
<key>CFBundleName</key><string>FUEL Free Setup</string>
<key>CFBundleIdentifier</key><string>cc.anyall.fuel.setup</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleIconFile</key><string>FUEL.icns</string>
<key>CFBundleVersion</key><string>117.1</string>
<key>CFBundleShortVersionString</key><string>${version%%-*}</string>
<key>FuelVersion</key><string>$version</string>
<key>NSHighResolutionCapable</key><true/>
<key>LSMinimumSystemVersion</key><string>13.0</string>
</dict></plist>
EOF
plutil -lint "$app/Contents/Info.plist"
codesign --force --sign - "$app"
codesign --verify --strict --deep "$app"
cp docs/mac.zh.md "$work/image/安装说明.txt"
dmg="$out/FUEL-Free-$version-macOS-universal.dmg"
hdiutil create -volname "FUEL Free $version" -srcfolder "$work/image" -format UDZO -fs HFS+ -ov "$dmg"
hdiutil verify "$dmg"
mount="$work/mounted"
hdiutil attach -nobrowse -readonly -mountpoint "$mount" "$dmg"
trap 'hdiutil detach "$mount"' EXIT
mounted="$mount/FUEL Free Setup.app"
codesign --verify --deep --strict "$mounted"
cmp "$mounted/Contents/Resources/plugin.tgz" "$out/$tgz"
tar -xzf "$mounted/Contents/Resources/plugin.tgz" -C "$work"
test -x "$work/package/dist/fuel-keychain"
xcrun lipo "$work/package/dist/fuel-keychain" -verify_arch arm64 x86_64
node --input-type=module -e 'import {pathToFileURL} from "node:url";const c=await import(pathToFileURL(process.argv[1]));if(c.openCredential(c.protectCredential("fixture"))!=="fixture") process.exit(1)' "$work/package/dist/credentials.js"
"$mounted/Contents/MacOS/Setup" --preview > "$out/Setup.png"
sips -g pixelWidth -g pixelHeight "$out/Setup.png"
(cd "$out" && shasum -a 256 *.dmg *.tgz > SHA256SUMS.txt && shasum -a 256 -c SHA256SUMS.txt)
