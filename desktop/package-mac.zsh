#!/bin/zsh
set -euo pipefail
cd "${0:A:h}/.."
unset ELECTRON_RUN_AS_NODE
runtime="$PWD/.desktop-runtime"
echo "4b70082b29acbb746d1a0d4f20290ca7f988f2c07a29a2082b2b3b88bac79b1e  $runtime/electron.zip" | shasum -a 256 -c -
mkdir -p dist
work=$(mktemp -d "${TMPDIR:-/private/tmp}/xiaodong-build.XXXXXXXX")
name=$(plutil -extract pet.name raw config.json)
folder="$name · Mac 版"
share="$work/$folder"
mkdir "$share"
bundle="$share/$name.app"
contents="$bundle/Contents"
resources="$contents/Resources"
target="$resources/app"
ditto -x -k "$runtime/electron.zip" "$work"
mv "$work/Electron.app" "$bundle"
mkdir -p "$target/desktop" "$work/Pet.iconset"
"$contents/MacOS/Electron" "$PWD/desktop/build-icon.cjs" "$work/Pet.iconset"
iconutil --convert icns "$work/Pet.iconset" -o "$resources/Pet.icns"
mv "$resources/default_app.asar" "$work/"
mv "$resources/electron.icns" "$work/"
mv "$contents/MacOS/Electron" "$contents/MacOS/$name"
cp "$work/LICENSE" "$resources/LICENSE.electron.txt"
cp "$work/LICENSES.chromium.html" "$resources/"
cp index.html app.js style.css config.json "$target/"
cp desktop/{main.cjs,preload.cjs,pet.css} "$target/desktop/"
index=0
while track=$(plutil -extract "tracks.$index.file" raw config.json 2>/dev/null); do
  cp "$track" "$target/"
  chmod 644 "$target/$track"
  index=$((index + 1))
done
[[ $index -gt 0 ]]
echo '{"name":"tutu-pet","version":"1.1.0","main":"desktop/main.cjs"}' > "$target/package.json"
plutil -insert productName -string "$name" "$target/package.json"
plutil -convert json "$target/package.json"
plist="$contents/Info.plist"
for key in CFBundleName CFBundleDisplayName CFBundleExecutable; do
  plutil -replace "$key" -string "$name" "$plist"
done
plutil -replace CFBundleIdentifier -string com.samye.desktop-pet "$plist"
plutil -replace CFBundleIconFile -string Pet.icns "$plist"
plutil -replace CFBundleShortVersionString -string 1.1.0 "$plist"
plutil -replace CFBundleVersion -string 3 "$plist"
plutil -replace LSApplicationCategoryType -string public.app-category.healthcare-fitness "$plist"
for key in ElectronAsarIntegrity NSAudioCaptureUsageDescription NSCameraUsageDescription NSMicrophoneUsageDescription NSBluetoothAlwaysUsageDescription NSBluetoothPeripheralUsageDescription NSAppTransportSecurity; do
  plutil -remove "$key" "$plist"
done
codesign --force --deep --sign - "$bundle"
codesign --verify --deep --strict "$bundle"
# 分享目录只包含应用和自带图标的离线指南。
guide="$share/先看这里 · 使用指南.html"
{
  sed '/<!-- ICON -->/,$d' desktop/guide.html
  sed -n '/<svg .*class="art"/,/<\/svg>/{ /<svg .*class="art"/d; /<\/svg>/d; p; }' index.html
  sed '1,/<!-- ICON -->/d' desktop/guide.html
} > "$guide"
archive="$name-Mac版-Apple芯片.zip"
ditto -c -k --keepParent --norsrc "$share" "$work/$archive"
if [[ -e "dist/$folder" ]]; then
  mv "dist/$folder" "$work/previous"
fi
mv "$share" dist/
mv "$work/$archive" dist/
echo "已生成 dist/$folder 和 dist/$archive"
