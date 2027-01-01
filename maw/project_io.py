"""Shared MAW project serialization and source-media metadata enrichment."""

from __future__ import annotations

import json
import copy
import os
import tempfile
from collections.abc import Mapping
from pathlib import Path
from typing import Any

from maw.media import MediaConversionError, probe_audio_tracks, probe_video_fps, project_media_reference, project_mp3_m4a, requires_source_confirmation
from maw.media_identity import source_fingerprint
from maw.project import normalize_project

# 工程级波形缓存键。生成端把它们合并进运行态工程供页面即时使用，落盘边界
# （serialize_mosp / server 保存）统一剥掉：缓存真源是媒体旁的 .quapeaks /
# .mopeaks，写进工程只会让文件被 base64 撑大 33% 且每次保存"复活"。
# loudness（整文件响度标量）同样是 reapeaks 响度层的运行态派生物，随保存
# 一并恢复/剥离，编辑器据此自动定波形振幅。
INLINE_CACHE_KEYS: tuple[str, ...] = ("waveform", "spectral", "waveform_reapeaks", "loudness")


def rebase_project_media(
    project: Mapping[str, Any],
    target: Path | str,
    *,
    media_path: Path | str | None = None,
    source_project_path: Path | str | None = None,
) -> dict[str, Any]:
    """Copy a project with its media reference rebased to a known save target.

    Explicit media is a native path (relative to cwd); existing relative
    references belong to the source project, not the process working directory.
    """
    result = dict(project)
    raw = result.get("media")
    source = media_path
    if source is None and isinstance(raw, str) and raw.strip():
        source = Path(raw.strip()).expanduser()
        if not source.is_absolute():
            origin = Path(source_project_path or target).expanduser().resolve().parent
            source = origin / source
    if source is not None:
        result["media"] = project_media_reference(target, source)
    return result


def _persistent_fields(project: Mapping[str, Any]) -> dict[str, Any]:
    """Read-only projection. Copy only the containers we need to edit."""
    def clean(value):
        if not isinstance(value, dict) or "_dirty" not in value:
            return value
        result = value.copy()
        del result["_dirty"]
        return result

    def clean_track(track):
        if not isinstance(track, dict) or not isinstance(track.get("segments"), list):
            return clean(track)
        return {**clean(track), "segments": [clean(cue) for cue in track["segments"]]}

    def clean_tracks(container):
        if not isinstance(container, dict) or not isinstance(container.get("tracks"), list):
            return clean(container)
        return {**clean(container), "tracks": [clean_track(track) for track in container["tracks"]]}

    result = dict(project)
    for key in INLINE_CACHE_KEYS:
        result.pop(key, None)
    result = clean_tracks(clean_track(result))
    if "overlay_track" in result:
        result["overlay_track"] = clean_track(result["overlay_track"])
    if "multi_subtitle" in result:
        result["multi_subtitle"] = clean_tracks(result["multi_subtitle"])
    if "bilingual" in result:
        result["bilingual"] = clean(result["bilingual"])
    return result


def strip_inline_caches(project: Mapping[str, Any]) -> dict[str, Any]:
    """Copy persistent content without caches or reserved session highlights."""
    return copy.deepcopy(_persistent_fields(project))


def serialize_project_snapshot(project: Mapping[str, Any]) -> str:
    """Immediately serialize a validated project without retaining shared references."""
    return json.dumps(_persistent_fields(project), ensure_ascii=False, indent=2) + "\n"


def selected_audio_track_from_metadata(metadata: object) -> int | None:
    """Return the persisted logical audio-track selection, when valid."""
    if not isinstance(metadata, Mapping):
        return None
    value = metadata.get("selected_audio_track")
    if isinstance(value, int) and not isinstance(value, bool) and value >= 0:
        return value
    return None


def default_audio_track_from_metadata(metadata: object) -> int:
    """Return the container default track, falling back to audio index 0."""
    if not isinstance(metadata, Mapping):
        return 0
    tracks = metadata.get("audio_tracks")
    if not isinstance(tracks, list):
        return 0
    for track in tracks:
        if not isinstance(track, Mapping) or track.get("default") is not True:
            continue
        value = track.get("audio_index")
        if isinstance(value, int) and not isinstance(value, bool) and value >= 0:
            return value
    return 0


def isolate_source_caches(project: dict[str, Any]) -> None:
    """Do not read or overwrite weak, path-scoped sidecars after a relink."""
    for key in (*INLINE_CACHE_KEYS, "media_time_reference"):
        project.pop(key, None)
    project["media_metadata"] = {**(project.get("media_metadata") or {}), "cache_policy": "content-v1"}


def confirm_source(project: dict[str, Any], path: Path, *, identity: str | None = None) -> bool:
    """Persist proof for an explicit source change, not its old derived data."""
    identity = identity or source_fingerprint(path)
    if not identity:
        raise ValueError("无法确认媒体内容，请重新选择完整文件")
    metadata = dict(project.get("media_metadata") or {})
    if metadata.get("source_fingerprint") == identity and not requires_source_confirmation(project):
        return False
    project.pop("browser_media_reference", None)
    for key in ("video_width", "video_height", "video_fps", "video_fps_ratio",
                "audio_tracks", "source_confirmation_required"):
        metadata.pop(key, None)
    metadata["source_fingerprint"] = identity
    project["media_metadata"] = metadata
    isolate_source_caches(project)
    return True


def update_confirmed_media(project: dict[str, Any], target: Path, reference: str, *,
                           identity: str | None = None) -> bool:
    """One explicit relink, including replacement at the very same path."""
    changed = confirm_source(project, target.parent / reference, identity=identity)
    if project.get("media") == reference:
        return changed
    project["media"] = reference
    isolate_source_caches(project)
    return True


def enrich_project_media_metadata(
    project: Mapping[str, Any],
    media_path: Path | str | None = None,
    *,
    ffprobe_path: Path | str | None = None,
) -> dict[str, Any]:
    """Return a project copy with optional source-media metadata.

    Existing metadata fields are deliberately preserved. Callers can pass the
    active media explicitly; otherwise the project's ``media`` field is used
    as a best-effort fallback. FFprobe failures are handled by the media probe
    helpers and never block serialization.
    """

    enriched = dict(project)
    existing_metadata = enriched.get("media_metadata")
    if requires_source_confirmation(enriched):
        return enriched
    if existing_metadata is not None and not isinstance(existing_metadata, Mapping):
        return enriched
    metadata = dict(existing_metadata) if isinstance(existing_metadata, Mapping) else {}
    # Only a known native path is evidence; never sample relative to CWD.
    # Do not silently bless a stale same-name file over a stored identity.
    if media_path and enriched.get("media") and "source_fingerprint" not in metadata:
        identity = source_fingerprint(Path(media_path))
        if identity:
            metadata["source_fingerprint"] = identity
            enriched["media_metadata"] = metadata
    need_video_fps = "video_fps" not in metadata
    need_video_dimensions = (
        "video_width" not in metadata or "video_height" not in metadata
    )
    need_audio_tracks = "audio_tracks" not in metadata
    if not need_video_fps and not need_video_dimensions and not need_audio_tracks:
        return enriched

    candidate = media_path
    if candidate is None:
        raw_media = enriched.get("media")
        if isinstance(raw_media, str) and raw_media.strip():
            candidate = raw_media
    if candidate is None or (isinstance(candidate, str) and not candidate.strip()):
        return enriched

    if need_video_fps or need_video_dimensions:
        video_metadata = probe_video_fps(candidate, ffprobe_path=ffprobe_path)
        if video_metadata is not None:
            metadata.update(video_metadata)
    if need_audio_tracks:
        audio_tracks = probe_audio_tracks(candidate, ffprobe_path=ffprobe_path)
        if audio_tracks is not None:
            metadata["audio_tracks"] = audio_tracks
    if metadata:
        if "media" in enriched and "media_metadata" not in enriched:
            media = enriched.pop("media")
            return {"media": media, "media_metadata": metadata, **enriched}
        enriched["media_metadata"] = metadata
    return enriched


def serialize_mosp(
    project: Mapping[str, Any],
    *,
    media_path: Path | str | None = None,
    ffprobe_path: Path | str | None = None,
    selected_audio_track: int | None = None,
) -> str:
    """Import and validate a project before serializing its persistent fields."""

    return serialize_normalized_mosp(
        normalize_project(dict(project)), media_path=media_path,
        ffprobe_path=ffprobe_path, selected_audio_track=selected_audio_track,
    )


def serialize_normalized_mosp(
    project: Mapping[str, Any],
    *,
    media_path: Path | str | None = None,
    ffprobe_path: Path | str | None = None,
    selected_audio_track: int | None = None,
) -> str:
    """Reuse input validation, then validate the enriched fields actually saved."""

    enriched = enrich_project_media_metadata(
        project,
        media_path,
        ffprobe_path=ffprobe_path,
    )
    if selected_audio_track is not None:
        metadata = enriched.get("media_metadata")
        merged_metadata = dict(metadata) if isinstance(metadata, Mapping) else {}
        merged_metadata["selected_audio_track"] = selected_audio_track
        enriched["media_metadata"] = merged_metadata
    canonical = normalize_project(strip_inline_caches(enriched))
    canonical = {"schema": canonical["schema"], **canonical}
    return json.dumps(canonical, ensure_ascii=False, indent=2) + "\n"


def write_mosp(
    path: Path | str,
    project: Mapping[str, Any],
    *,
    media_path: Path | str | None = None,
    ffprobe_path: Path | str | None = None,
    selected_audio_track: int | None = None,
) -> Path:
    """Write a UTF-8 LF-terminated ``.mosp`` project and return its path."""

    target = Path(path).expanduser()
    portable = rebase_project_media(project, target, media_path=media_path)
    probe_media_path = media_path
    raw_media = project.get("media")
    if probe_media_path is None and isinstance(raw_media, str) and raw_media.strip():
        probe_media_path = Path(raw_media.strip()).expanduser()
        if not probe_media_path.is_absolute():
            probe_media_path = target.resolve().parent / probe_media_path
    if probe_media_path and not requires_source_confirmation(portable) and Path(probe_media_path).suffix.lower() == ".mp3":
        try:
            converted = project_mp3_m4a(
                Path(probe_media_path), target.parent, ffmpeg_path=Path(ffprobe_path) if ffprobe_path else None,
            )
        except (OSError, MediaConversionError) as error:
            print(f"[警告] MP3 转 M4A 失败，工程保留原音频，跳转可能不准：{error}")
        else:
            if converted != Path(probe_media_path):
                print(f"[媒体] MP3 已转为 M4A：{converted.name}")
                portable = rebase_project_media(portable, target, media_path=converted)
                portable.pop("media_metadata", None)
                probe_media_path = converted
    content = serialize_mosp(
        portable,
        media_path=probe_media_path,
        ffprobe_path=ffprobe_path,
        selected_audio_track=selected_audio_track,
    )
    return write_serialized_mosp(target, content)


def write_serialized_mosp(target: Path, content: str) -> Path:
    """Atomically publish a project that has already been serialized for this path."""
    target.parent.mkdir(parents=True, exist_ok=True)
    descriptor, temporary = tempfile.mkstemp(prefix=f".{target.name}-", suffix=".tmp", dir=target.parent)
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8", newline="\n") as output:
            output.write(content)
        os.replace(temporary, target)
    except BaseException:
        Path(temporary).unlink(missing_ok=True)
        raise
    return target
