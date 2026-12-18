"""Shared media-path resolution for MAW project loading."""

from __future__ import annotations

import hashlib
import json
import math
import os
import stat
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
from maw.output_naming import MEDIA_SUFFIX_NAMES, OPERATION_NAMES, TRANSLATION_MARKER_NAMES, TRANSLATION_TARGET_NAMES, maw_root


class MediaStatus(str, Enum):
    SUCCESS = "success"
    MISSING = "missing"
    UNSUPPORTED = "unsupported"
    CONVERSION_NEEDED = "conversion_needed"
    CONFLICT = "conflict"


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


def _conversion_output_path(source: Path, cache_dir: Path | None = None) -> Path:
    """Return the persistent playback file for a source.

    By default the conversion cache lives in the source's ``_maw`` directory
    (per-video naming when that preference is on), so ``clip.flv`` converts to
    ``<媒体目录>/_maw/clip.mp4`` and reopening a project reuses the result.
    ``cache_dir`` remains available for isolated tests and callers that
    explicitly want a separate cache root.
    """

    if cache_dir is None:
        cache_dir = maw_root(source)
    cache_dir.mkdir(parents=True, exist_ok=True)
    return cache_dir / f"{source.stem}.mp4"


def _conversion_temp_path(output: Path, attempt: int) -> Path:
    return output.with_name(f"{output.stem}.part-{attempt}{output.suffix}")


def _is_conversion_temp_file(path: Path, output: Path) -> bool:
    if path.suffix.lower() != output.suffix.lower():
        return False
    if path.name in {_conversion_temp_path(output, 0).name, _conversion_temp_path(output, 1).name}:
        return True
    legacy = re.fullmatch(rf"{re.escape(output.stem)}\.part-\d+-\d+-\d+{re.escape(output.suffix)}", path.name, re.IGNORECASE)
    return legacy is not None


def _cleanup_conversion_temp_files(output: Path) -> None:
    try:
        entries = tuple(output.parent.iterdir())
    except OSError:
        return
    for path in entries:
        if path.is_file() and _is_conversion_temp_file(path, output):
            try:
                path.unlink()
            except OSError:
                pass


def _valid_media_file(path: Path) -> bool:
    try:
        return path.is_file() and path.stat().st_size > 0
    except OSError:
        return False


def _paired_mp4(path: Path) -> Path | None:
    if path.suffix.lower() != ".flv":
        return None
    candidate = path.with_suffix(".mp4")
    return candidate.resolve() if _valid_media_file(candidate) else None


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
) -> Path:
    """Remux/transcode a browser-incompatible source into a cached MP4."""

    source = source.expanduser().resolve()
    if source.suffix.lower() not in CONVERSION_EXTENSIONS:
        return source
    if cache_dir is None:
        # 旧版把转换缓存写在媒体旁（clip.flv -> clip.mp4）：存在且有效时直接
        # 复用，不复制也不迁移，让老工程在升级后仍命中既有缓存。
        legacy = source.with_suffix(".mp4")
        _cleanup_conversion_temp_files(legacy)
        if _valid_media_file(legacy):
            return legacy
    output = _conversion_output_path(source, cache_dir)
    _cleanup_conversion_temp_files(output)
    if _valid_media_file(output):
        return output

    executable = find_ffmpeg(ffmpeg_path)
    if executable is None:
        raise MediaConversionError(
            "检测到 FLV 媒体，但找不到 FFmpeg；请配置 FFMPEG_PATH 或将 ffmpeg 加入 PATH"
        )

    commands = (
        [
            str(executable), "-y", "-nostdin", "-hide_banner", "-loglevel", "error",
            "-i", str(source), "-map", "0:v:0?", "-map", "0:a:0?", "-c", "copy",
            "-movflags", "+faststart", str(output),
        ],
        [
            str(executable), "-y", "-nostdin", "-hide_banner", "-loglevel", "error",
            "-i", str(source), "-map", "0:v:0?", "-map", "0:a:0?", "-c:v", "libx264",
            "-preset", "ultrafast", "-c:a", "aac", "-movflags", "+faststart", str(output),
        ],
    )
    errors: list[str] = []
    for attempt, command in enumerate(commands):
        temporary = _conversion_temp_path(output, attempt)
        command = [*command[:-1], str(temporary)]
        try:
            result = subprocess.run(
                command, capture_output=True, text=True, encoding="utf-8", errors="replace",
                startupinfo=startupinfo(), creationflags=creationflags(),
            )
        except OSError as error:
            temporary.unlink(missing_ok=True)
            raise MediaConversionError(f"启动 FFmpeg 失败：{error}") from error

        if _valid_media_file(output):
            temporary.unlink(missing_ok=True)
            return output

        if result.returncode == 0 and _valid_media_file(temporary):
            # os.replace is atomic on the same volume and also tolerates a
            # same-name result created by a concurrent conversion.
            try:
                os.replace(temporary, output)
                return output
            except OSError as error:
                if _valid_media_file(output):
                    temporary.unlink(missing_ok=True)
                    return output
                temporary.unlink(missing_ok=True)
                errors.append(f"替换转换缓存失败：{error}")
                continue

        temporary.unlink(missing_ok=True)
        detail = (result.stderr or result.stdout or "FFmpeg 未生成可播放文件").strip()
        errors.append(f"FFmpeg 退出码 {result.returncode}：{detail[-1000:]}")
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
    message = "flv 无法预览，将会自动转换成 mp4 格式" if status is MediaStatus.CONVERSION_NEEDED else ""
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
        if path.is_file()
        and path.suffix.lower() in MEDIA_EXTENSIONS
        and _media_stem(path.name) == expected_stem
    ]
    return tuple(sorted(candidates, key=lambda path: path.name.casefold()))


def _classify_candidates(
    project_path: Path,
    candidates: tuple[Path, ...],
    requested: Path | None,
) -> MediaResolution | None:
    if not candidates:
        return None
    if requested and requested.suffix.lower() == ".flv":
        mp4_candidates = tuple(path for path in candidates if path.suffix.lower() == ".mp4")
        if len(mp4_candidates) == 1:
            return _classify_existing(project_path, mp4_candidates[0], requested_path=requested)
    if any(path.suffix.lower() == ".flv" for path in candidates):
        mp4_candidates = tuple(path for path in candidates if path.suffix.lower() == ".mp4")
        if len(mp4_candidates) == 1:
            return _classify_existing(project_path, mp4_candidates[0], requested_path=requested)
    if len(candidates) == 1:
        return _classify_existing(project_path, candidates[0], requested_path=requested)
    return MediaResolution(
        MediaStatus.CONFLICT,
        project_path,
        requested_path=requested,
        candidates=candidates,
        message="工程目录存在多个同名媒体文件，请手动指定一个",
    )


def browser_media_sample(candidate: Path, *, expected: dict | None = None) -> dict | None:
    """Bounded evidence for a source change, never proof that two files are identical."""
    try:
        stat = candidate.stat()
        block = 32 * 1024
        if not candidate.is_file():
            return None
        if expected is not None and (
            stat.st_size != expected.get("size")
            or stat.st_size > 2 * block and stat.st_mtime_ns // 1_000_000 != expected.get("modified_ms")
        ):
            return None
        with candidate.open("rb") as stream:
            if stat.st_size <= 2 * block:
                sample = stream.read(2 * block)
            else:
                sample = stream.read(block)
                stream.seek(-block, 2)
                sample += stream.read(block)
            after = os.fstat(stream.fileno())
            if (len(sample) != min(stat.st_size, 2 * block) or not os.path.samestat(after, stat)
                    or stat.st_size != after.st_size or stat.st_mtime_ns != after.st_mtime_ns):
                return None
        return {"size": stat.st_size, "sample_sha256": hashlib.sha256(sample).hexdigest()}
    except (OSError, ValueError):
        return None


def native_media_content_matches(candidate: Path, name: str, size: int, proof: str) -> bool:
    """Check every byte for an explicit picker only; automatic relink stays bounded."""
    if candidate.name != name or candidate.suffix.lower() not in MEDIA_EXTENSIONS:
        return False
    try:
        with candidate.open("rb") as stream:
            before = os.fstat(stream.fileno())
            if before.st_size != size or not stat.S_ISREG(before.st_mode):
                return False
            # Wire protocol shared with mediaContentProof. Fixed-size blocks and a
            # rolling SHA-256 keep both processes' memory independent of file size.
            block_size = 4 * 1024 * 1024
            digest = bytes(hashlib.sha256().digest_size)
            remaining = size
            while remaining:
                length = min(block_size, remaining)
                data = stream.read(length)
                if len(data) != length:
                    return False
                digest = hashlib.sha256(digest + data).digest()
                remaining -= length
            after = os.fstat(stream.fileno())
            current = candidate.stat()
            return (digest.hex() == proof and os.path.samestat(before, current)
                    and before.st_size == after.st_size == current.st_size
                    and before.st_mtime_ns == after.st_mtime_ns == current.st_mtime_ns
                    and before.st_ctime_ns == after.st_ctime_ns == current.st_ctime_ns)
    except (OSError, ValueError):
        return False


def browser_reference_matches(candidate: Path, record: object) -> bool:
    """Fail closed for an ambiguous browser filename. Read at most 64 KiB."""
    if not isinstance(record, dict):
        return False
    if candidate.name != record.get("name") or candidate.suffix.lower() not in MEDIA_EXTENSIONS:
        return False
    sample = browser_media_sample(candidate, expected=record)
    return sample is not None and sample["sample_sha256"] == record.get("sample_sha256")


def resolve_project_media(
    project_path: Path,
    data: dict[str, Any],
    explicit_media: str | None = None,
) -> MediaResolution:
    """Resolve explicit/project media, then one exact same-stem local fallback."""

    project_path = project_path.expanduser().resolve()
    base_dir = project_path.parent

    if explicit_media:
        requested = _path_from_value(explicit_media, base_dir, cwd_relative=True)
        if not requested.is_file():
            return MediaResolution(
                MediaStatus.MISSING,
                project_path,
                requested_path=requested,
                message=f"找不到指定媒体文件：{requested}",
            )
        paired = _paired_mp4(requested)
        return _classify_existing(project_path, paired or requested, requested_path=requested)

    raw_media = data.get("media")
    if "browser_media_reference" in data:
        # A dropped File gives no native directory. Never select a lookalike
        # via the legacy project-stem, parent-folder or paired-MP4 guesses.
        record = data.get("browser_media_reference")
        if (isinstance(raw_media, str) and raw_media and "/" not in raw_media and "\\" not in raw_media
                and isinstance(record, dict) and record.get("needs_relink") is not True
                and Path(raw_media).name == raw_media and browser_reference_matches(base_dir / raw_media, record)):
            return _classify_existing(project_path, base_dir / raw_media)
        return MediaResolution(MediaStatus.MISSING, project_path,
                               message="浏览器未提供原媒体位置，请手动定位导入的原始音视频文件")
    requested: Path | None = None
    if isinstance(raw_media, str) and raw_media.strip():
        requested = _path_from_value(raw_media.strip(), base_dir)
        if requested.is_file():
            paired = _paired_mp4(requested)
            return _classify_existing(project_path, paired or requested, requested_path=requested)

    candidate_stems: list[str] = []
    if isinstance(raw_media, str) and raw_media.strip():
        referenced_stem = _media_stem(_portable_path_name(raw_media.strip()))
        if referenced_stem:
            candidate_stems.append(referenced_stem)
    project_stem = _media_stem(project_path.name)
    if project_stem and project_stem not in candidate_stems:
        candidate_stems.append(project_stem)

    for expected_stem in candidate_stems:
        resolution = _classify_candidates(
            project_path,
            _same_name_candidates(project_path, expected_stem),
            requested,
        )
        if resolution is not None:
            return resolution
    # Legacy generators wrote only the basename even when output lived in a
    # MAW subfolder. Recover only that exact reference one level up; never scan
    # arbitrary ancestors or guess another extension there.
    if base_dir.name.casefold().endswith("_maw") and isinstance(raw_media, str) and raw_media.strip():
        name = _portable_path_name(raw_media.strip())
        candidate = base_dir.parent / name
        if Path(name).suffix.lower() in MEDIA_EXTENSIONS and candidate.is_file():
            paired = _paired_mp4(candidate)
            return _classify_existing(project_path, paired or candidate, requested_path=requested)
    return MediaResolution(
        MediaStatus.MISSING,
        project_path,
        requested_path=requested,
        message="找不到工程关联媒体文件，请手动指定媒体",
    )
