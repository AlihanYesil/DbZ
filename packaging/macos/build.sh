#!/bin/bash
# macOS paketi: packaging/macos/build.sh <yayım klasörü> <sürüm> <arm64|x64> <çıktı klasörü>
set -euo pipefail
publish=$1 version=$2 arch=$3 out=$4
mkdir -p "$out"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

app=$work/dmg/dbZ.app
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources" "$work/dbZ.iconset"
cp -R "$publish/" "$app/Contents/MacOS/"
chmod 755 "$app/Contents/MacOS/dbZ"

for size in 16 32 128 256; do
  sips -z $size $size "$publish/dbZ.png" --out "$work/dbZ.iconset/icon_${size}x${size}.png" >/dev/null
  sips -z $((size * 2)) $((size * 2)) "$publish/dbZ.png" --out "$work/dbZ.iconset/icon_${size}x${size}@2x.png" >/dev/null
done
iconutil -c icns "$work/dbZ.iconset" -o "$app/Contents/Resources/dbZ.icns"

cat > "$app/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleName</key><string>dbZ</string>
<key>CFBundleDisplayName</key><string>dbZ</string>
<key>CFBundleIdentifier</key><string>io.github.alihanyesil.dbz</string>
<key>CFBundleExecutable</key><string>dbZ</string>
<key>CFBundleIconFile</key><string>dbZ</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>$version</string>
<key>CFBundleVersion</key><string>$version</string>
<key>LSMinimumSystemVersion</key><string>14.0</string>
<key>LSApplicationCategoryType</key><string>public.app-category.developer-tools</string>
<key>NSHighResolutionCapable</key><true/>
<key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>
</dict></plist>
PLIST

# Apple geliştirici hesabı yok: yerel (ad-hoc) imza. Apple işlemcili Mac'ler imzasız kodu hiç çalıştırmaz.
codesign --force --deep --sign - "$app"
codesign --verify --deep "$app"
ln -s /Applications "$work/dmg/Applications"
hdiutil create -quiet -volname dbZ -srcfolder "$work/dmg" -format UDZO "$out/dbZ-$version-macos-$arch.dmg"
