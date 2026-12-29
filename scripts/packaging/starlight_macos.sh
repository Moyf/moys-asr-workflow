#!/usr/bin/env bash
# Shared by hosted PR tests and the existing tag workflow. Ad-hoc signing only.
set -euo pipefail
test ! -e dist/MAW.app/Contents/MacOS/ffmpeg
test ! -e dist/MAW-lite.app
test "$(plutil -extract CFBundleIdentifier raw dist/MAW.app/Contents/Info.plist)" = com.moy.mawsasrworkflow.starlight
test "$(plutil -extract MAWReleaseChannel raw dist/MAW.app/Contents/Info.plist)" = starlight-preview
cp -R dist/MAW.app dist/MAW-lite.app
test ! -e dist/MAW-lite.app/Contents/MacOS/ffmpeg
codesign --verify --deep --strict dist/MAW-lite.app
dist/MAW-lite.app/Contents/MacOS/MAW --smoke-import
# Non-Mach-O files under MacOS depend on extended attribute signatures, which
# ZIP doesn't keep. Seal license/source records as Resources instead (TN2206).
mkdir -p dist/MAW.app/Contents/MacOS/ffmpeg/bin dist/MAW.app/Contents/Resources/ffmpeg
for tool in ffmpeg ffprobe; do
  cp "build/macos-ffmpeg-tools/bin/$tool" dist/MAW.app/Contents/MacOS/ffmpeg/bin/
done
for notice in LICENSE.md COPYING.GPLv3 COPYING.LGPLv2.1 COPYING.LGPLv3 SOURCE.txt; do
  test -s "build/macos-ffmpeg-tools/$notice"
  cp "build/macos-ffmpeg-tools/$notice" dist/MAW.app/Contents/Resources/ffmpeg/
done

codesign --force --deep --sign - dist/MAW.app
dist/MAW.app/Contents/MacOS/ffmpeg/bin/ffmpeg -version >/dev/null
dist/MAW.app/Contents/MacOS/ffmpeg/bin/ffprobe -version >/dev/null
dist/MAW.app/Contents/MacOS/MAW --smoke-import
dist/MAW.app/Contents/MacOS/MAW --help >/dev/null
codesign --verify --deep --strict --verbose=2 dist/MAW.app

# Smoke SRT burn with bundled macOS FFmpeg
set -euo pipefail
Tools="$PWD/dist/MAW.app/Contents/MacOS/ffmpeg/bin"
mkdir -p build/macos-srt-smoke
cd build/macos-srt-smoke
printf '1\n00:00:00,000 --> 00:00:00,900\nMAW SRT smoke\n' > smoke.srt
"$Tools/ffmpeg" -hide_banner -loglevel error -y \
  -f lavfi -i 'color=c=black:s=160x96:r=10:d=1' \
  -vf 'subtitles=smoke.srt' -c:v libx264 -pix_fmt yuv420p burned.mp4
Stream=$("$Tools/ffprobe" -v error -select_streams v:0 \
  -show_entries stream=codec_name,width,height -of csv=p=0 burned.mp4)
test "$Stream" = 'h264,160,96'
# Decode inside the cue from a plain black source. A valid but blank
# H.264 stream is not proof that libass found a font and rendered text.
"$Tools/ffmpeg" -hide_banner -loglevel error -y -i burned.mp4 -ss 0.4 \
  -frames:v 1 -pix_fmt gray -f rawvideo cue.luma
python3 - <<'PYTHON'
from pathlib import Path
pixels = Path("cue.luma").read_bytes()
if len(pixels) != 160 * 96 or sum(level >= 96 for level in pixels) < 8:
    raise SystemExit("Bundled FFmpeg did not render visible SRT glyphs")
PYTHON
