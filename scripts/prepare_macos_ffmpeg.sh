#!/usr/bin/env bash
# Prepare the same pinned macOS tools for media tests and the full application bundle.
set -euo pipefail

download_dir=${1:?Usage: prepare_macos_ffmpeg.sh DOWNLOAD_DIRECTORY TOOLS_DIRECTORY}
tools_dir=${2:?Missing tools directory}
version=8.1.3
release="$version-2"
provider=https://github.com/jellyfin/jellyfin-ffmpeg
source_commit=7250de8375a4959ac1c25c139ce9789fdac199fb
source_url="$provider/tree/$source_commit"
source_archive="$provider/archive/$source_commit.tar.gz"
license_url="https://raw.githubusercontent.com/jellyfin/jellyfin-ffmpeg/$source_commit"
asset="jellyfin-ffmpeg_${release}_portable_macarm64-gpl.tar.xz"
download_url="$provider/releases/download/v$release/$asset"
archive_sha=d898cc819e7c4e9219d6410ddbdaada0838f14bec6ff89e283639915394cb43f
ffmpeg_binary_sha=e953803964c1281b3821aedca2fb0e486c61aef107f950d3ffc24f632d994677
ffprobe_binary_sha=521743b80d71cbbac90ffe18ce356430478d0dc1393c7cd6e92f35457b51bb92

download() {
    curl --fail --location --silent --show-error --retry 3 --retry-all-errors \
        --connect-timeout 20 --max-time 180 --output "$2" "$1"
}

mkdir -p "$download_dir" "$tools_dir/bin"
archive="$download_dir/$asset"
download "$download_url" "$archive"
printf '%s  %s\n' "$archive_sha" "$archive" | shasum -a 256 -c -
tar -xJf "$archive" -C "$tools_dir/bin" ffmpeg ffprobe

for tool in ffmpeg ffprobe; do
    case "$tool" in
        ffmpeg) binary_sha=$ffmpeg_binary_sha ;;
        ffprobe) binary_sha=$ffprobe_binary_sha ;;
    esac
    binary="$tools_dir/bin/$tool"
    printf '%s  %s\n' "$binary_sha" "$binary" | shasum -a 256 -c -
    chmod +x "$binary"
    test "$(lipo -archs "$binary")" = arm64
    # Only macOS-provided libraries/frameworks are resolvable on an unconfigured install.
    otool -L "$binary" | awk 'NR > 1 && $1 !~ /^\/(System\/Library|usr\/lib)\// { print; bad=1 } END { exit bad }'
    codesign --verify --strict "$binary"
    actual=$("$binary" -version | awk 'NR == 1 { print $3 }')
    test "$actual" = "$version-Jellyfin"
done

filters=$("$tools_dir/bin/ffmpeg" -hide_banner -filters)
encoders=$("$tools_dir/bin/ffmpeg" -hide_banner -encoders)
for filter in ass subtitles; do
    printf '%s\n' "$filters" | grep -E "[[:space:]]$filter[[:space:]]+V->V"
done
for codec in libx264 libx265 libwebp aac libopus libmp3lame; do
    printf '%s\n' "$encoders" | grep -E "[[:space:]]$codec[[:space:]]"
done

for file in LICENSE.md COPYING.GPLv3 COPYING.LGPLv2.1 COPYING.LGPLv3; do
    download "$license_url/$file" "$tools_dir/$file"
done
cat > "$tools_dir/SOURCE.txt" <<EOF
FFmpeg $version Apple Silicon static builds by Jellyfin (GPL-3.0-or-later).
Provider release: $provider/releases/tag/v$release
Original archive: $download_url
Archive SHA-256: $archive_sha
Corresponding source archive: $source_archive
Source, including the native build recipe and release patches: $source_url
Build recipe: $source_url/builder/buildmac.sh
Dependency sources and revisions: $source_url/builder/scripts.d
macOS build dependencies: $source_url/builder/images/macos
x264 source pin: $source_url/builder/scripts.d/50-x264.sh
The MAW full package includes only ffmpeg and ffprobe from the binary archive.
See LICENSE.md and the included COPYING files.
EOF
