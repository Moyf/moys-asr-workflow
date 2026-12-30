"""Shared media-path resolution for MAW project loading."""

from __future__ import annotations

import hashlib
import json
import math
import os
import re
import struct
import subprocess
import tempfile
from collections.abc import Mapping
from dataclasses import dataclass
from enum import Enum
from fractions import Fraction
from pathlib import Path
from typing import Any, Final

from maw.ffmpeg import resolve_ffmpeg_tool
from maw.gui_platform import creationflags, startupinfo
from maw.media_identity import BLOCK_SIZE, Progress, is_content_id, proxy_directory, source_fingerprint, verified_proxy
from maw.output_naming import MEDIA_SUFFIX_NAMES, OPERATION_NAMES, TRANSLATION_MARKER_NAMES, TRANSLATION_TARGET_NAMES, maw_root


class MediaStatus(str, Enum):
    SUCCESS = "success"
    MISSING = "missing"
    UNSUPPORTED = "unsupported"
    CONVERSION_NEEDED = "conversion_needed"
    CONFLICT = "conflict"
    VERIFICATION_NEEDED = "verification_needed"


VIDEO_EXTENSIONS = frozenset({
    ".mp4", ".mkv", ".avi", ".mov", ".wmv", ".flv", ".webm", ".ts", ".m4v",
})
AUDIO_EXTENSIONS = frozenset({
    ".wav", ".mp3", ".m4a", ".aac", ".ogg", ".flac", ".opus",
})
MEDIA_EXTENSIONS = VIDEO_EXTENSIONS | AUDIO_EXTENSIONS
CONVERSION_EXTENSIONS = frozenset({".flv"})


def read_bwf_time_reference(path: Path) -> dict[str, int] | None:
    """Read the BWF bext media origin from a WAV file.

    The time_reference field is the sample position of the first sample on
    the source timeline. It is deliberately kept as sample units here; the
    editor converts it to its fixed 60 fps OTIO rate. Non-BWF WAV files and
    malformed or unreadable files return None so media loading remains
    optional metadata enrichment.
    """

    if path.suffix.lower() != ".wav":
        return None
    try:
        with path.open("rb") as stream:
            header = stream.read(12)
            if (
                len(header) != 12
                or header[0:4] not in {b"RIFF", b"RF64"}
                or header[8:12] != b"WAVE"
            ):
                return None

            sample_rate: int | None = None
            time_reference: int | None = None
            while True:
                chunk_header = stream.read(8)
                if len(chunk_header) != 8:
                    break
                chunk_id = chunk_header[0:4]
                chunk_size = struct.unpack("<I", chunk_header[4:8])[0]
                payload_size = min(chunk_size, 346 if chunk_id == b"bext" else 8)
                payload = stream.read(payload_size)
                if len(payload) != payload_size:
                    break
                if chunk_size > payload_size:
                    stream.seek(chunk_size - payload_size, os.SEEK_CUR)
                if chunk_size % 2:
                    stream.seek(1, os.SEEK_CUR)

                if chunk_id == b"fmt " and chunk_size >= 8:
                    sample_rate = struct.unpack("<I", payload[4:8])[0]
                elif chunk_id == b"bext" and chunk_size >= 346:
                    low, high = struct.unpack("<II", payload[338:346])
                    time_reference = low | (high << 32)

                if sample_rate and time_reference is not None:
                    return {
                        "sample_rate": sample_rate,
                        "time_reference_samples": time_reference,
                    }
    except (OSError, struct.error, ValueError):
        return None
    return None


def find_ffprobe(configured_path: str | os.PathLike[str] | None = None) -> Path | None:
    """Find FFprobe through the shared application-wide resolver."""
    return resolve_ffmpeg_tool("ffprobe", configured_path)


def _parse_probe_frame_rate(value: object) -> tuple[float, str] | None:
    raw = str(value or "").strip()
    if not raw or raw.upper() in {"N/A", "NA"}:
        return None
    try:
        ratio = Fraction(raw)
    except (OverflowError, ValueError, ZeroDivisionError):
        return None
    if ratio <= 0:
        return None
    fps = float(ratio)
    if not math.isfinite(fps) or not 1.0 <= fps <= 240.0:
        return None
    return fps, f"{ratio.numerator}/{ratio.denominator}"


def probe_video_fps(
    path: Path | str,
    *,
    ffprobe_path: str | os.PathLike[str] | None = None,
) -> dict[str, float | int | str] | None:
    """Read a local video's frame rate and dimensions as project metadata.

    ``avg_frame_rate`` is preferred because it is the most useful constant
    rate for the editor's frame-to-millisecond mapping; ``r_frame_rate`` is a
    fallback for files where FFprobe cannot calculate an average.  Width and
    height are included when FFprobe reports a valid video stream. A missing
    FFprobe executable, an audio-only input, invalid metadata, or any probe
    failure simply returns ``None`` so metadata enrichment never blocks ASR.
    """

    source = Path(path).expanduser()
    if source.suffix.lower() not in VIDEO_EXTENSIONS:
        return None
    try:
        if not source.is_file():
            return None
    except OSError:
        return None

    executable = find_ffprobe(ffprobe_path)
    if executable is None:
        return None
    command = [
        str(executable), "-v", "error",
        "-select_streams", "v:0",
        "-show_entries", "stream=width,height,avg_frame_rate,r_frame_rate",
        "-of", "json", str(source),
    ]
    try:
        result = subprocess.run(
            command,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            check=True,
            timeout=10,
            startupinfo=startupinfo(),
            creationflags=creationflags(),
        )
        payload = json.loads(result.stdout or "")
    except (OSError, subprocess.SubprocessError, TypeError, ValueError):
        return None

    streams = payload.get("streams") if isinstance(payload, dict) else None
    stream = streams[0] if isinstance(streams, list) and streams else None
    if not isinstance(stream, dict):
        return None
    metadata: dict[str, float | int | str] = {}
    for key in ("avg_frame_rate", "r_frame_rate"):
        parsed = _parse_probe_frame_rate(stream.get(key))
        if parsed is not None:
            fps, ratio = parsed
            metadata.update(video_fps=fps, video_fps_ratio=ratio)
            break
    width = _parse_probe_integer(stream.get("width"), minimum=1)
    height = _parse_probe_integer(stream.get("height"), minimum=1)
    if width is not None and height is not None:
        metadata.update(video_width=width, video_height=height)
    return metadata or None


def _parse_probe_integer(value: object, *, minimum: int = 0) -> int | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        parsed = value
    elif isinstance(value, str) and re.fullmatch(r"\d+", value.strip()):
        parsed = int(value.strip())
    else:
        return None
    return parsed if parsed >= minimum else None


def probe_audio_tracks(
    path: Path | str,
    *,
    ffprobe_path: str | os.PathLike[str] | None = None,
) -> list[dict[str, Any]] | None:
    """Read the source media's audio streams as optional project metadata.

    ``audio_index`` is the zero-based order among audio streams while
    ``stream_index`` is FFmpeg's stream index in the original container.  A
    successful probe with no audio streams returns an empty list; an absent
    FFprobe executable or any probe failure returns ``None`` so metadata
    enrichment never blocks project generation.
    """

    source = Path(path).expanduser()
    if source.suffix.lower() not in MEDIA_EXTENSIONS:
        return None
    try:
        if not source.is_file():
            return None
    except OSError:
        return None

    executable = find_ffprobe(ffprobe_path)
    if executable is None:
        return None
    command = [
        str(executable), "-v", "error",
        "-select_streams", "a",
        "-show_entries",
        "stream=index,codec_name,channels,sample_rate:stream_tags=language,title,name,handler_name:stream_disposition=default",
        "-of", "json", str(source),
    ]
    try:
        result = subprocess.run(
            command,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            check=True,
            timeout=10,
            startupinfo=startupinfo(),
            creationflags=creationflags(),
        )
        payload = json.loads(result.stdout or "")
    except (OSError, subprocess.SubprocessError, TypeError, ValueError):
        return None

    streams = payload.get("streams") if isinstance(payload, Mapping) else None
    if not isinstance(streams, list):
        return None
    tracks: list[dict[str, Any]] = []
    for stream in streams:
        if not isinstance(stream, Mapping):
            return None
        stream_index = _parse_probe_integer(stream.get("index"))
        if stream_index is None:
            # Malformed metadata is not proof that audio is absent. Skipping a
            # stream would also shift later audio_index values and map wrongly.
            return None
        tags = stream.get("tags") if isinstance(stream.get("tags"), Mapping) else {}
        disposition = stream.get("disposition") if isinstance(stream.get("disposition"), Mapping) else {}
        channels = _parse_probe_integer(stream.get("channels"), minimum=1)
        sample_rate = _parse_probe_integer(stream.get("sample_rate"), minimum=1)
        default_value = _parse_probe_integer(disposition.get("default"))
        tracks.append({
            "audio_index": len(tracks),
            "stream_index": stream_index,
            "codec": str(stream.get("codec_name") or "").strip(),
            "channels": channels,
            "sample_rate": sample_rate,
            "language": str(tags.get("language") or "").strip(),
            "title": _first_nonempty_tag(tags, "title", "name", "handler_name"),
            "default": default_value == 1,
        })
    return tracks


def resolve_default_audio_track(
    path: Path | str,
    explicit: int | None,
    *,
    ffprobe_path: str | os.PathLike[str] | None = None,
) -> int:
    """Resolve the container default audio index, falling back to index 0."""
    if explicit is not None:
        if not isinstance(explicit, int) or isinstance(explicit, bool) or explicit < 0:
            raise ValueError("default audio track must be a non-negative integer")
        return explicit
    tracks = probe_audio_tracks(path, ffprobe_path=ffprobe_path) or []
    for track in tracks:
        if track.get("default") is True:
            value = track.get("audio_index")
            if isinstance(value, int) and not isinstance(value, bool) and value >= 0:
                return value
    return 0


def _first_nonempty_tag(tags: Mapping[object, object], *names: str) -> str:
    """Return the first non-empty FFprobe stream tag, tolerating key casing."""
    normalized = {
        str(key).strip().casefold(): value
        for key, value in tags.items()
    }
    for name in names:
        value = str(normalized.get(name.casefold()) or "").strip()
        if value:
            return value
    return ""


@dataclass(frozen=True, slots=True)
class MediaResolution:
    status: MediaStatus
    project_path: Path
    requested_path: Path | None = None
    resolved_path: Path | None = None
    candidates: tuple[Path, ...] = ()
    message: str = ""

    @property
    def loadable(self) -> bool:
        return self.resolved_path is not None and self.status in {
            MediaStatus.SUCCESS,
            MediaStatus.CONVERSION_NEEDED,
        }

    def to_dict(self) -> dict[str, Any]:
        return {
            "status": self.status.value,
            "projectPath": str(self.project_path),
            "requestedPath": str(self.requested_path) if self.requested_path else "",
            "resolvedPath": str(self.resolved_path) if self.resolved_path else "",
            "candidates": [str(path) for path in self.candidates],
            "message": self.message,
        }


class MediaResolutionError(ValueError):
    def __init__(self, resolution: MediaResolution) -> None:
        self.resolution = resolution
        super().__init__(resolution.message or resolution.status.value)


class MediaConversionError(ValueError):
    """The source media was found, but could not be prepared for browser playback."""


def find_ffmpeg(configured_path: str | os.PathLike[str] | None = None) -> Path | None:
    """Find FFmpeg through the shared application-wide resolver."""
    return resolve_ffmpeg_tool("ffmpeg", configured_path)


def _media_digest(path: Path) -> str:
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()[:16]


# Keep in sync with needsMp3Conversion in web/editor/media/mp3-m4a.js.
def mp3_seek_risk(source: Path) -> bool:
    """Only trust a VBR marker in the first Layer III frame, never ID3 text or CBR Info."""
    if source.suffix.lower() != ".mp3":
        return False
    with source.open("rb") as stream:
        tag = stream.read(10)
        if len(tag) == 10 and tag.startswith(b"ID3"):
            size = 0
            for byte in tag[6:10]:
                size = (size << 7) | (byte & 127)
            stream.seek(10 + size)
        else:
            stream.seek(0)
        frame = stream.read(40)
    if len(frame) < 40 or frame[0] != 255 or frame[1] & 0xE6 != 0xE2:
        return False
    mono = frame[3] >> 6 == 3
    side = (17 if mono else 32) if frame[1] & 0x18 == 0x18 else (9 if mono else 17)
    return frame[4 + side:8 + side] == b"Xing" or frame[36:40] == b"VBRI"


M4A_AUDIO_ARGS = ("-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart")


def encode_mp3_m4a(source: Path, output: Path, ffmpeg_path: Path | None) -> None:
    executable = find_ffmpeg(ffmpeg_path)
    if not executable:
        raise MediaConversionError("找不到 FFmpeg")
    try:
        result = subprocess.run(
            [str(executable), "-nostdin", "-v", "error", "-xerror", "-f", "mp3",
             "-i", str(source), "-map", "0:a:0", "-map_metadata", "-1", "-profile:a", "aac_low",
             *M4A_AUDIO_ARGS, str(output)],
            capture_output=True, startupinfo=startupinfo(), creationflags=creationflags(), timeout=900,
        )
    except subprocess.TimeoutExpired as error:
        raise MediaConversionError("MP3 转 M4A 超时") from error
    if result.returncode or not _looks_like_m4a(output):
        raise MediaConversionError("无法完整转换 MP3，请检查源文件和磁盘空间")


def _looks_like_m4a(path: Path) -> bool:
    if path.is_symlink() or not path.is_file() or path.stat().st_size < 512:
        return False
    with path.open("rb") as stream:
        return stream.read(8)[4:] == b"ftyp"


def project_mp3_m4a(source: Path, directory: Path, *, ffmpeg_path: Path | None = None) -> Path:
    """Keep the project audio beside the MOSP, independent of disposable caches."""
    if not mp3_seek_risk(source):
        return source
    # Browser uploads have a server-generated temporary name. Match by content
    # so re-selecting the native source does not trigger a second encode.
    directory.mkdir(parents=True, exist_ok=True)
    marker = f".mp3-{_media_digest(source)}-"
    prefix = f"{source.stem[:40]}{marker}"
    for path in directory.iterdir():
        if (path.suffix == ".m4a" and path.stem[:-16].endswith(marker)
                and _looks_like_m4a(path) and path.stem[-16:] == _media_digest(path)):
            return path

    with tempfile.TemporaryDirectory(dir=directory, prefix=".maw-mp3-") as work:
        temp = Path(work) / "audio.m4a"
        encode_mp3_m4a(source, temp, ffmpeg_path)
        digest = _media_digest(temp)
        output = directory / f"{prefix}{digest}.m4a"
        try:
            # Windows rename and POSIX link both publish without overwriting.
            if os.name == "nt":
                temp.rename(output)
            else:
                os.link(temp, output)
        except FileExistsError:
            if not _looks_like_m4a(output) or _media_digest(output) != digest:
                raise MediaConversionError("目标 M4A 已存在且内容不同，未覆盖") from None
        return output


def convert_media_for_browser(
    source: Path,
    *,
    ffmpeg_path: str | os.PathLike[str] | None = None,
    cache_dir: Path | None = None,
    progress: Progress | None = None,
) -> Path:
    """Remux/transcode a browser-incompatible source into a cached MP4."""

    source = source.expanduser().resolve()
    if source.suffix.lower() not in CONVERSION_EXTENSIONS:
        return source
    source_id = source_fingerprint(source, progress=progress)
    if source_id is None:
        raise MediaConversionError("不能确认 FLV 原片，请检查文件是否完整。")
    directory = proxy_directory(source_id, cache_dir or maw_root(source))
    try:
        directory.mkdir(parents=True, exist_ok=True)
        cached = verified_proxy(directory, source_id, progress=progress)
        if cached is not None:
            return cached
    except OSError as error:
        raise MediaConversionError(f"无法读取播放缓存：{error}") from error

    executable = find_ffmpeg(ffmpeg_path)
    if executable is None:
        raise MediaConversionError(
            "检测到 FLV 媒体，但找不到 FFmpeg；请配置 FFMPEG_PATH 或将 ffmpeg 加入 PATH"
        )

    commands = (
        [
            str(executable), "-y", "-nostdin", "-hide_banner", "-loglevel", "error",
            "-i", str(source), "-map", "0:v:0?", "-map", "0:a:0?", "-c", "copy",
            "-movflags", "+faststart",
        ],
        [
            str(executable), "-y", "-nostdin", "-hide_banner", "-loglevel", "error",
            "-i", str(source), "-map", "0:v:0?", "-map", "0:a:0?", "-c:v", "libx264",
            "-preset", "ultrafast", "-c:a", "aac", "-movflags", "+faststart",
        ],
    )
    errors: list[str] = []
    for command in commands:
        # Each conversion owns its private output. A second instance never
        # removes another worker's file; the small binding is published last.
        try:
            fd, name = tempfile.mkstemp(dir=directory, suffix=".mp4")
            os.close(fd)
            output = Path(name)
        except OSError as error:
            raise MediaConversionError(f"无法创建播放缓存：{error}") from error
        published = False
        try:
            result = subprocess.run(
                [*command, str(output)], capture_output=True, text=True, encoding="utf-8", errors="replace",
                startupinfo=startupinfo(), creationflags=creationflags(),
            )
            preview_id = source_fingerprint(output, progress=progress) if result.returncode == 0 else None
            if preview_id is not None:
                if source_fingerprint(source, progress=progress) != source_id:
                    raise MediaConversionError("转换期间原片已更改，请重新打开工程。")
                with output.with_suffix(".binding").open("x", encoding="ascii", newline="\n") as marker:
                    marker.write(f"{source_id}\n{preview_id}\n")
                published = True
                return output
            detail = (result.stderr or result.stdout or "FFmpeg 未生成可播放文件").strip()
            errors.append(f"FFmpeg 退出码 {result.returncode}：{detail[-1000:]}")
        except OSError as error:
            raise MediaConversionError(f"创建 FFmpeg 播放缓存失败：{error}") from error
        finally:
            if not published:
                output.unlink(missing_ok=True)
    raise MediaConversionError(
        f"FFmpeg 无法将 {source.name} 转换为浏览器可播放的 MP4：{errors[-1]}"
    )


def _path_from_value(value: str, base_dir: Path, *, cwd_relative: bool = False) -> Path:
    path = Path(value).expanduser()
    if path.is_absolute():
        return path.resolve()
    return ((Path.cwd() if cwd_relative else base_dir) / path).resolve()


def project_media_reference(project_path: Path | str, media_path: Path | str) -> str:
    """Store media relative to the project directory, or absolute across drives."""
    source = Path(media_path).expanduser().resolve()
    directory = Path(project_path).expanduser().resolve().parent
    try:
        return Path(os.path.relpath(source, directory)).as_posix()
    except ValueError:
        return source.as_posix()


# ASR 引擎输出的命名后缀（小写、带前导与尾随点，用于文件名中段的标记）。
_MEDIA_ASR_TAGS = (
    ".qwen3-asr.", ".qwen3-asr-api.", ".funasr.", ".glm-asr.",
    ".paraformer.", ".sensevoice.", ".nano.",
)

# 操作后缀（output_naming.OPERATION_NAMES 两种语言的带点形式 + zh 界面翻译段
# 显示名 + 本地化组合标记，小写后匹配）：后处理 / OCR 去重 / 文稿匹配 /
# 批量替换 / 转简体 / 转繁体 / 校对文本 / 重新断句 / 自定义 / 翻译产出的
# 派生文件形如 `<原始主名>.<操作名>.<扩展名>`，查找同主名媒体时必须把末尾的操作段
# 剥掉，否则 `clip.OCR去重.mp4` 找不到原始 `clip.*`。中文不随 lower() 变化，英文
# 部分按小写匹配，因此这里统一存小写。翻译段只登记 zh 界面名（翻译为中文 /
# 翻译为英文），组合标记只登记 zh 界面名（双语合一 / 整合）；英文界面与旧版
# `.translate-*` / `.bilingual` 命名不识别，保持既有行为。
_MEDIA_TRANSLATION_NAMES = tuple(
    f"翻译为{target_name}".lower()
    for target_name in TRANSLATION_TARGET_NAMES["zh"].values()
)
_MEDIA_MARKER_NAMES = tuple(
    marker_names["zh"].lower()
    for marker_names in TRANSLATION_MARKER_NAMES.values()
)
# 旧版 zh 界面操作名（只读兼容，不再产出）：文稿匹配曾用「匹配」。
_MEDIA_LEGACY_OPERATION_NAMES: Final[tuple[str, ...]] = ("匹配",)
_MEDIA_OPERATION_NAMES = tuple(
    name.lower()
    for operation in OPERATION_NAMES
    for name in (OPERATION_NAMES[operation]["zh"], OPERATION_NAMES[operation]["en"])
) + _MEDIA_TRANSLATION_NAMES + _MEDIA_MARKER_NAMES + _MEDIA_LEGACY_OPERATION_NAMES + tuple(
    name.lower()
    for suffix in MEDIA_SUFFIX_NAMES
    for name in (MEDIA_SUFFIX_NAMES[suffix]["zh"], MEDIA_SUFFIX_NAMES[suffix]["en"])
)
_MEDIA_OPERATION_TAGS = tuple(f".{name}." for name in _MEDIA_OPERATION_NAMES)
_MEDIA_OPERATION_TERMINALS = tuple(f".{name}" for name in _MEDIA_OPERATION_NAMES)

# 中段标记沿用既有的「任意位置截断」语义；ASR 引擎标记只以中段形式出现，
# 操作标记既可能出现在中段（后处理中间产物带双语后缀等），也可能作为
# 主名末尾的一段直接顶在扩展名前。
_MEDIA_STEM_TAGS = _MEDIA_ASR_TAGS + _MEDIA_OPERATION_TAGS


def _media_stem(value: str) -> str:
    stem = Path(value).stem
    lowered = stem.lower()
    for tag in _MEDIA_STEM_TAGS:
        index = lowered.find(tag)
        if index >= 0:
            return lowered[:index]
    for terminal in _MEDIA_OPERATION_TERMINALS:
        if lowered.endswith(terminal):
            return lowered[: -len(terminal)]
    return lowered


def _classify_existing(
    project_path: Path,
    path: Path,
    *,
    requested_path: Path | None = None,
) -> MediaResolution:
    suffix = path.suffix.lower()
    if suffix not in MEDIA_EXTENSIONS:
        return MediaResolution(
            MediaStatus.UNSUPPORTED,
            project_path,
            requested_path=requested_path or path,
            message=f"不支持的媒体格式：{path.suffix or '无扩展名'}",
        )
    status = MediaStatus.CONVERSION_NEEDED if suffix in CONVERSION_EXTENSIONS else MediaStatus.SUCCESS
    message = "FLV 文件无法预览，将自动转为 MP4 格式。" if status is MediaStatus.CONVERSION_NEEDED else ""
    return MediaResolution(
        status,
        project_path,
        requested_path=requested_path or path,
        resolved_path=path,
        message=message,
    )


def _portable_path_name(value: str) -> str:
    """从 POSIX 或 Windows 风格的工程路径中取得文件名。"""

    return Path(value.replace("\\", "/")).name


def _same_name_candidates(project_path: Path, expected_stem: str) -> tuple[Path, ...]:
    if not expected_stem:
        return ()
    try:
        entries = tuple(project_path.parent.iterdir())
    except OSError:
        return ()
    candidates = [
        path.resolve()
        for path in entries
        if path.suffix.lower() in MEDIA_EXTENSIONS
        and _media_stem(path.name) == expected_stem
        and path.is_file()
    ]
    return tuple(sorted(candidates, key=lambda path: path.name.casefold()))


def requires_source_confirmation(project: Mapping[str, Any]) -> bool:
    """A 1.x browser filename and sample do not prove the full recording.

    Only an explicit relink replaces this legacy record with v2 evidence.
    Its presence matters even when the record is empty or malformed.
    """
    metadata = project.get("media_metadata")
    return "browser_media_reference" in project or (
        isinstance(metadata, Mapping) and bool(metadata.get("source_confirmation_required"))
    )


def resolve_project_media(
    project_path: Path,
    data: dict[str, Any],
    explicit_media: str | None = None,
    *,
    progress: Progress | None = None,
    preflight: bool = False,
) -> MediaResolution:
    """Resolve a *source*, never a playback proxy. A name alone cannot relink."""
    project_path = project_path.expanduser().resolve()
    base_dir = project_path.parent
    if explicit_media:
        requested = _path_from_value(explicit_media, base_dir, cwd_relative=True)
        if not requested.is_file():
            return MediaResolution(
                MediaStatus.MISSING, project_path, requested_path=requested,
                message=f"找不到指定媒体文件：{requested}",
            )
        return _classify_existing(project_path, requested)

    raw_media = data.get("media")
    if not isinstance(raw_media, str) or not raw_media.strip():
        return MediaResolution(MediaStatus.MISSING, project_path, message="工程没有关联媒体，请手动指定媒体")

    # Interpret portable separators, but never turn another OS's absolute
    # path into a relative path under the project or the process CWD.
    portable = raw_media.strip().replace("\\", "/")
    requested = Path(portable).expanduser()
    foreign = not requested.is_absolute() and (portable.startswith("/") or portable[1:3] == ":/")
    metadata = data.get("media_metadata")
    metadata = metadata if isinstance(metadata, Mapping) else {}
    recorded = metadata.get("source_fingerprint")
    needs_confirmation = requires_source_confirmation(data)
    can_verify = not needs_confirmation and is_content_id(recorded)
    candidates: list[Path] = []

    def defer(candidate: Path) -> bool:
        if not preflight:
            return False
        try:
            return candidate.stat().st_size > BLOCK_SIZE
        except OSError:
            return True

    if not foreign:
        requested = _path_from_value(portable, base_dir)
        if requested.is_file():
            if (not needs_confirmation and "source_fingerprint" not in metadata) or (
                    can_verify and not defer(requested) and source_fingerprint(requested, progress=progress) == recorded):
                return _classify_existing(project_path, requested)
            candidates.append(requested)

    name = _portable_path_name(portable)
    for stem in dict.fromkeys((_media_stem(name), _media_stem(project_path.name))):
        candidates.extend(_same_name_candidates(project_path, stem))
    # Old generators wrote bare names in _maw. Offer the exact parent file
    # for confirmation, but do not scan ancestors or change extensions.
    if base_dir.name.casefold().endswith("_maw") and Path(name).suffix.lower() in MEDIA_EXTENSIONS:
        parent = base_dir.parent / name
        if parent.is_file():
            candidates.append(parent.resolve())
    options = tuple(dict.fromkeys(candidates))
    if can_verify:
        for candidate in options:
            # The launch form only does a bounded preflight. It cannot grant
            # access; the Editor validates all bytes in its startup worker.
            if candidate.suffix.lower() == Path(name).suffix.lower() and defer(candidate):
                return MediaResolution(MediaStatus.VERIFICATION_NEEDED, project_path,
                                       requested_path=requested, candidates=options)
            if (candidate != requested and candidate.suffix.lower() == Path(name).suffix.lower()
                    and source_fingerprint(candidate, progress=progress) == recorded):
                return _classify_existing(project_path, candidate, requested_path=requested)
    return MediaResolution(
        MediaStatus.CONFLICT if options else MediaStatus.MISSING,
        project_path, requested_path=requested, candidates=options,
        message="无法确认同名文件是原片，请手动重新关联媒体" if options else "找不到工程关联媒体文件，请手动指定媒体",
    )
