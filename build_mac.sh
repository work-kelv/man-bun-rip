#!/usr/bin/env bash
# Builds the Mac app with PyInstaller (--windowed --onedir). Two editions:
#
#   ./build_mac.sh                    # dist/Man Bun Rip Advanced.app  (downloader + Stem Studio)
#   EDITION=basic ./build_mac.sh      # dist/Man Bun Rip.app           (downloader only, small)
#   PYTHON=/opt/homebrew/bin/python3.12 ./build_mac.sh   # pick a specific Python 3.11+
set -euo pipefail

cd "$(dirname "$0")"
EDITION="${EDITION:-advanced}"
case "$EDITION" in
  basic)    APP_NAME="Man Bun Rip";          BUNDLE_ID="com.manbunrip.app" ;;
  advanced) APP_NAME="Man Bun Rip Advanced"; BUNDLE_ID="com.manbunrip.advanced" ;;
  *) echo "EDITION must be basic or advanced" >&2; exit 1 ;;
esac
echo "Building $APP_NAME ($EDITION)"
PYTHON="${PYTHON:-python3}"

[[ "$(uname -s)" == "Darwin" ]] || { echo "Build on macOS." >&2; exit 1; }

"$PYTHON" -c 'import sys; sys.exit(0 if sys.version_info >= (3, 11) else 1)' || {
  echo "Python 3.11+ required (found: $("$PYTHON" --version 2>&1)). Install from python.org or Homebrew." >&2
  exit 1
}

# 1. Virtualenv + dependencies -------------------------------------------------
if [[ ! -d .venv ]]; then
  echo "→ Creating .venv"
  "$PYTHON" -m venv .venv
fi
# shellcheck disable=SC1091
source .venv/bin/activate
python -m pip install --upgrade pip >/dev/null
python -m pip install -r requirements.txt pyinstaller
# Intel Macs can't run MLX: Advanced splits with PyTorch on the CPU instead. 2.2.2 is PyTorch's last
# release for Intel Macs, and it needs numpy 1.x. demucs 4.1 needs sphn, which has no Intel Mac
# build, so stay on 4.0.1 (same htdemucs model).
INTEL=0
[[ "$(uname -m)" == x86_64 ]] && INTEL=1
if [[ $INTEL -eq 1 && "$EDITION" == advanced ]]; then
  python -m pip install "torch==2.2.2" "torchaudio==2.2.2" "numpy<2" "demucs==4.0.1"
fi

# 2. Bundled binaries ----------------------------------------------------------
if [[ ! -x bin/ffmpeg || ! -x bin/ffprobe || ! -x bin/deno ]]; then
  echo "→ Fetching ffmpeg / ffprobe / deno"
  ./setup_bins.sh
fi

# 3. App icon from the bassist illustration ------------------------------------
mkdir -p build
ICONSET="build/AppIcon.iconset"
ICON="build/AppIcon.icns"
if [[ ! -f "$ICON" ]]; then
  echo "→ Generating app icon"
  rm -rf "$ICONSET"; mkdir -p "$ICONSET"
  sips -s format png static/img/bassist.jpg --out build/icon_1024.png >/dev/null
  for size in 16 32 128 256 512; do
    sips -z $size $size build/icon_1024.png --out "$ICONSET/icon_${size}x${size}.png" >/dev/null
    double=$((size * 2))
    sips -z $double $double build/icon_1024.png --out "$ICONSET/icon_${size}x${size}@2x.png" >/dev/null
  done
  iconutil -c icns "$ICONSET" -o "$ICON"
fi

# 4. PyInstaller -----------------------------------------------------------------
# Stem Studio's engine (MLX + demucs-mlx) ships its Metal kernels and data files as package
# data, so collect those packages whole. Skipped if not installed (e.g. on an Intel Mac).
# The basic edition leaves them (and torch) out entirely.
STEM_ARGS=()
for pkg in mlx demucs_mlx mlx_audio_io mlx_spectro; do
  if [[ "$EDITION" == basic ]]; then
    STEM_ARGS+=(--exclude-module "$pkg")
  elif python -c "import $pkg" 2>/dev/null; then
    STEM_ARGS+=(--collect-all "$pkg")
  else
    echo "  (Stem Studio: $pkg not installed, skipping)"
  fi
done
if [[ "$EDITION" == basic ]]; then
  STEM_ARGS+=(--exclude-module torch --exclude-module torchaudio --exclude-module demucs)
elif python -c "import demucs, torch" 2>/dev/null; then
  STEM_ARGS+=(--collect-all demucs --collect-submodules torchaudio)
fi
echo "$EDITION" > build/EDITION

echo "→ Running PyInstaller"
rm -rf "dist/$APP_NAME.app" "dist/$APP_NAME"
pyinstaller \
  --noconfirm --clean \
  --windowed --onedir \
  --name "$APP_NAME" \
  --osx-bundle-identifier "$BUNDLE_ID" \
  --icon "$ICON" \
  --add-data "static:static" \
  --add-data "build/EDITION:." \
  --add-binary "bin/ffmpeg:bin" \
  --add-binary "bin/ffprobe:bin" \
  --add-binary "bin/deno:bin" \
  --collect-all yt_dlp \
  --collect-all yt_dlp_ejs \
  --collect-submodules uvicorn \
  --collect-submodules webview \
  --hidden-import backend.server \
  --hidden-import backend.stems.worker \
  --hidden-import backend.stems.engines \
  ${STEM_ARGS[@]+"${STEM_ARGS[@]}"} \
  main.py

APP="dist/$APP_NAME.app"
PLIST="$APP/Contents/Info.plist"

# 5. Info.plist tweaks: allow the WebView to talk to the local http:// server ----
/usr/libexec/PlistBuddy -c "Add :NSAppTransportSecurity dict" "$PLIST" 2>/dev/null || true
/usr/libexec/PlistBuddy -c "Add :NSAppTransportSecurity:NSAllowsLocalNetworking bool true" "$PLIST" 2>/dev/null \
  || /usr/libexec/PlistBuddy -c "Set :NSAppTransportSecurity:NSAllowsLocalNetworking true" "$PLIST"
/usr/libexec/PlistBuddy -c "Add :NSDesktopFolderUsageDescription string 'Man Bun Rip saves your tracks to the Desktop.'" "$PLIST" 2>/dev/null || true
/usr/libexec/PlistBuddy -c "Add :NSDownloadsFolderUsageDescription string 'Man Bun Rip can save your tracks to the Downloads folder.'" "$PLIST" 2>/dev/null || true
/usr/libexec/PlistBuddy -c "Add :NSHighResolutionCapable bool true" "$PLIST" 2>/dev/null || true

# 6. Clear quarantine + ad-hoc sign (needed after editing Info.plist) -----------
xattr -cr "$APP"
codesign --force --deep --sign - "$APP"
codesign --verify --deep "$APP" && echo "✓ Ad-hoc signature OK"

echo
echo "Built: $APP"
echo "Run it:  open \"$APP\""
echo "Install: cp -R \"$APP\" /Applications/"
