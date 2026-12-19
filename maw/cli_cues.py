"""Bounded cue queries and create-only edits of canonical v2 projects."""

from __future__ import annotations

import hashlib
import heapq
import itertools
import unicodedata
from collections.abc import Iterator
from pathlib import Path
from typing import Any

from maw.cli_subtitles import (
    PROJECT_EXTENSIONS,
    V2,
    _decode_project,
    _project_bytes,
    _publish_new_file,
    _rebase_if_moved,
    _validate_v2,
)

from maw.media import MediaResolution, resolve_project_media
from maw.project_io import rebase_project_media

DEFAULT_CUE_LIMIT = 10
MAX_CUE_LIMIT = 30
MAX_CUE_PREVIEW_CHARS = 512
MAX_NEW_TEXT_CHARS = 4096
_MAX_NEW_TEXT_BYTES = 4 * MAX_NEW_TEXT_CHARS + 3  # UTF-8, including a possible BOM


def _revision(data: bytes) -> str:
    return "sha256:" + hashlib.sha256(data).hexdigest()


def _snapshot(source: Path, revision: str | None = None) -> tuple[Path, str, dict[str, Any]]:
    source = source.expanduser()
    if source.suffix.lower() not in PROJECT_EXTENSIONS:
        raise ValueError("逐条字幕操作只接受 v2 .mosp / .json 工程")
    source = source.resolve(strict=True)
    if not source.is_file():
        raise ValueError("输入必须是字幕工程文件")
    data = source.read_bytes()
    current = _revision(data)
    if revision is not None and revision != current:
        raise ValueError("源工程版本已变化或版本不匹配；请重新查询字幕后再编辑")
    project = _decode_project(data)
    if project.get("schema") != V2:
        raise ValueError("逐条字幕操作只接受原生 v2 工程；旧工程请先用 --upgrade-project")
    _validate_v2(project)
    return source, current, project


def _track_hits(track: dict[str, Any], start: int, end: int) -> Iterator[tuple[int, str, dict[str, Any]]]:
    for cue in track["segments"]:
        if cue["start"] >= end:
            break
        if cue["end"] > start:
            yield cue["start"], track["id"], cue


def list_cues(source: Path, start: int, end: int, limit: int, track_id: str | None = None) -> dict[str, Any]:
    _, revision, project = _snapshot(source)
    tracks = {track["id"]: track for track in project["tracks"]}
    if track_id is not None and track_id not in tracks:
        raise ValueError("找不到指定的轨道 ID")
    selected = tracks.values() if track_id is None else (tracks[track_id],)
    hits = heapq.merge(*(_track_hits(track, start, end) for track in selected), key=lambda hit: hit[:2])
    subset = list(itertools.islice(hits, limit + 1))
    return {
        "operation": "list_cues", "schema": V2, "revision": revision, "written": False,
        "from_ms": start, "to_ms": end, "has_more": len(subset) > limit,
        "cues": [
            {
                "id": cue["id"], "track_id": tid, "role": tracks[tid]["role"],
                "track_enabled": tracks[tid]["enabled"], "disabled": cue.get("disabled", False),
                "start_ms": cue["start"], "end_ms": cue["end"],
                "text": cue["text"][:MAX_CUE_PREVIEW_CHARS],
                "text_truncated": len(cue["text"]) > MAX_CUE_PREVIEW_CHARS,
                "timed_items": len(cue.get("items", [])),
            }
            for _, tid, cue in subset[:limit]
        ],
    }


def _replacement_text(text: str | None, text_file: Path | None) -> str:
    if text_file is not None:
        text_file = text_file.expanduser()
        if not text_file.is_file():
            raise ValueError("替换文本路径必须是普通 UTF-8 文件")
        with text_file.open("rb") as stream:
            raw = stream.read(_MAX_NEW_TEXT_BYTES + 1)
        if len(raw) > _MAX_NEW_TEXT_BYTES:
            raise ValueError("替换文本文件过长")
        text = raw.decode("utf-8-sig")
    assert text is not None
    text = text.replace("\r\n", "\n")
    if not text.strip() or len(text) > MAX_NEW_TEXT_CHARS:
        raise ValueError(f"替换文本必须非空且不超过 {MAX_NEW_TEXT_CHARS} 个字符")
    if any(unicodedata.category(char) in {"Cc", "Cs"} and char not in "\t\n" for char in text):
        raise ValueError("替换文本含不受支持的控制字符或无效 Unicode 字符")
    return text


def _cleanup_scopes(project: dict[str, Any], cue_id: str) -> list[dict[str, Any]]:
    """Find local AI cuts even if temporarily restored by a manual override."""
    node: Any = project
    for key in ("gap_remove", "provenance", "sources", "ai_cleanup"):
        node = node.get(key) if isinstance(node, dict) else None
    if not isinstance(node, list):
        return []
    return [
        scope for entry in node if isinstance(entry, dict)
        and isinstance(scope := entry.get("cleanup_scope"), dict) and scope.get("segment_id") == cue_id
    ]


def _guard_cleanup_items(scopes: list[dict[str, Any]], remapped_index: int | None) -> None:
    """The export projector verifies exact item text, range, and source identity."""
    for scope in scopes:
        first, last = scope.get("item_start"), scope.get("item_end")
        if (
            remapped_index is None or type(first) is not int or type(last) is not int
            or not 0 <= first < last or first <= remapped_index < last
        ):
            raise ValueError("此次改字会影响 AI 局部清理所依赖的字词；请在编辑器中复核清理范围后再修改")


def _remap_single_letter(before: str, after: str, items: list[dict[str, Any]]) -> int | None:
    """Narrow case of the editor's equal-length correction: no new time values."""
    if len(before) != len(after) or len(before) < 2 or "".join(item["text"] for item in items) != before:
        return None
    changes = [index for index, (a, b) in enumerate(zip(before, after)) if a != b]
    if len(changes) != 1:
        return None
    index = changes[0]
    a, b = before[index], after[index]
    if not (a.isalpha() and b.isalpha()):
        return None
    if unicodedata.name(a, " ").partition(" ")[0] != unicodedata.name(b, " ").partition(" ")[0]:
        return None
    if any(unicodedata.category(char).startswith("M") for char in before[index + 1:index + 2]):
        return None
    cursor = 0
    for item_index, item in enumerate(items):
        end = cursor + len(item["text"])
        if cursor <= index < end:
            if item["start"] >= item["end"]:
                return None
            item["text"] = after[cursor:end]
            return item_index
        cursor = end
    return None


def _media_identity(resolution: MediaResolution) -> tuple:
    return resolution.status, resolution.resolved_path, resolution.candidates


def _copy_media(project: dict[str, Any], source: Path, output: Path) -> dict[str, Any]:
    """A new basename/directory must not silently change MAW native media lookup."""
    moved = _rebase_if_moved(project, source, output)
    original = resolve_project_media(source, project)
    identity = _media_identity(original)
    if _media_identity(resolve_project_media(output, moved)) == identity:
        return moved
    media = project.get("media")
    if original.loadable and original.resolved_path is not None and isinstance(media, str) and media.strip():
        # The stored reference was stale but native fallback identified its
        # media. Record that exact identity, retaining an existing FLV request
        # when playback actually uses the paired MP4.
        requested = original.requested_path
        media_path = requested if requested is not None and requested.is_file() else original.resolved_path
        pinned = rebase_project_media(project, output, media_path=media_path)
        if _media_identity(resolve_project_media(output, pinned)) == identity:
            return pinned
    # An empty media field means subtitle-only when opening the server
    # directly. Do not turn a filename guess into an explicit attachment.
    raise ValueError("另存位置会改变关联媒体；请在编辑器中先确认并保存媒体引用，或另选输出路径")


def edit_cue(
    source: Path, *, cue_id: str, revision: str, text: str | None, text_file: Path | None,
    output: Path | None, drop_word_timing: bool,
) -> dict[str, Any]:
    source, current, project = _snapshot(source, revision)
    if output is not None:
        output = output.expanduser()
        if output.suffix.lower() not in PROJECT_EXTENSIONS:
            raise ValueError("输出必须是 .mosp 或 .json 工程")
        if output.exists() or output.is_symlink():
            raise ValueError("输出路径已经存在；不会覆盖现有文件")
    target = next(
        ((track, cue) for track in project["tracks"] for cue in track["segments"] if cue["id"] == cue_id), None,
    )
    if target is None:
        raise ValueError("找不到指定的字幕 ID")
    track, cue = target
    replacement = _replacement_text(text, text_file)
    original = cue["text"]
    items = cue.get("items", [])
    timing = "unchanged"
    remapped_index = None
    if replacement != original:
        remapped_index = _remap_single_letter(original, replacement, items) if items else None
        _guard_cleanup_items(_cleanup_scopes(project, cue_id), remapped_index)
    if replacement != original and items:
        if remapped_index is not None:
            timing = "remapped"
        elif drop_word_timing:
            del cue["items"]
            timing = "dropped"
        elif output is not None:
            raise ValueError("本次改字不能安全沿用字词码；请先预检，或明确加 --drop-word-timing 仅保留这句的起止时间")
        else:
            del cue["items"]
            timing = "requires_drop"
    cue["text"] = replacement
    if output is not None:
        project = _copy_media(project, source, output)
    _validate_v2(project)
    # A dry run should also catch a project that cannot serialize as valid UTF-8.
    data = _project_bytes(project)
    if output is not None:
        # Copy derives from the already validated snapshot; check again if the
        # editor saved while we were planning. We never write to the source.
        if _revision(source.read_bytes()) != current:
            raise ValueError("源工程在处理时已更新；请重新查询字幕后再编辑")
        _publish_new_file(output, data)
    return {
        "operation": "edit_cue", "schema": V2, "source_revision": current,
        "id": cue_id, "track_id": track["id"], "changed": replacement != original,
        "timing": timing, "timed_items_before": len(items),
        "timed_items_after": len(cue.get("items", [])),
        "requires_alignment": timing in {"dropped", "requires_drop"},
        "written": output is not None,
        **({"output_revision": _revision(data)} if output is not None else {}),
    }
