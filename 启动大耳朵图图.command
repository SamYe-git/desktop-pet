#!/bin/zsh
# 双击即可启动。首次运行需要下载一次 Electron，以后可以离线打开。
set -e
cd "${0:A:h}"
runtime="$PWD/.desktop-runtime"
binary="$runtime/Electron.app/Contents/MacOS/Electron"
if [[ ! -x "$binary" ]]; then
  mkdir -p "$runtime"
  curl -fLsS --retry 2 -o "$runtime/electron.zip" https://github.com/electron/electron/releases/download/v45.8.2/electron-v45.8.2-darwin-arm64.zip
  echo '4b70082b29acbb746d1a0d4f20290ca7f988f2c07a29a2082b2b3b88bac79b1e  .desktop-runtime/electron.zip' | shasum -a 256 -c -
  ditto -x -k "$runtime/electron.zip" "$runtime"
fi
open -n "$runtime/Electron.app" --args "$PWD/desktop/main.cjs"
