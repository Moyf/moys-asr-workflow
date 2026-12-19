"""Local, non-destructive inspection and whole-file subtitle time shifting."""

from __future__ import annotations

import codecs
import json
import math
import os
import re
import tempfile
from pathlib import Path, PureWindowsPath
from typing import Any

from maw.postprocess_io import _format_srt_time, _parse_srt_time
from maw.project import ProjectValidationFailed, validate_project
from maw.project_io import rebase_project_media
from maw.project_tracks import (
    GROUP_PROJECT_SCHEMAS,
    LEGACY_PROJECT_SCHEMA,
    TRACKS_PROJECT_SCHEMA,
    import_project as migrate_tracks,
    validate_tracks_project,
)

MAX_TIME = (1 << 53) - 1
V2 = TRACKS_PROJECT_SCHEMA
PROJECT_EXTENSIONS = {".mosp", ".json"}
_SRT_BLOCK_BREAK = re.compile(r"((?:\r\n|\n)(?:[ \t]*(?:\r\n|\n))+)")
_SRT_TIMING = re.compile(
    r"(?m)^[ \t]*(?P<start>[0-9]+:[0-9]{2}:[0-9]{2}[,.][0-9]{3})"
    r"[ \t]*-->[ \t]*(?P<end>[0-9]+:[0-9]{2}:[0-9]{2}[,.][0-9]{3})"
    r"(?=[ \t]|\r?$)"
)


def _shift_time(value: int, offset_ms: int) -> int:
    shifted = value + offset_ms
    if not 0 <= shifted <= MAX_TIME:
        raise ValueError("偏移后的时间码超出有效毫秒范围（必须非负且可精确表示）")
    return shifted


def _summary(role: str, enabled: bool, cues: list[dict[str, Any]]) -> dict[str, Any]:
    return {
        "role": role,
        "enabled": enabled,
        "cues": len(cues),
        "cues_with_timed_items": sum(bool(cue.get("items")) for cue in cues),
        "first_start_ms": min((cue["start"] for cue in cues), default=None),
        "last_end_ms": max((cue["end"] for cue in cues), default=None),
    }


def _srt(source: Path, offset_ms: int | None) -> tuple[dict[str, Any], bytes]:
    raw = source.read_bytes()
    has_bom = raw.startswith(codecs.BOM_UTF8)
    parts = _SRT_BLOCK_BREAK.split(raw.decode("utf-8-sig"))
    cues = []
    for index in range(0, len(parts), 2):
        block = parts[index]
        if not block.strip():
            continue
        # Only the first or second line may be timing; timestamp-like cue text
        # must not be interpreted as another header.
        header = "".join(block.splitlines(keepends=True)[:2])
        timing = _SRT_TIMING.search(header)
        if timing is None or (timing.start() and not re.fullmatch(r"[0-9]+", header[:timing.start()].strip())):
            raise ValueError(f"SRT 第 {len(cues) + 1} 段没有有效的时间行")
        # Readers may recognize another cue in the same block, with or
        # without a sequence number. Refuse ambiguous headers instead of
        # shifting only the first cue. An unnumbered terminal timestamp
        # with no following text remains literal subtitle text.
        body = block[timing.end():].splitlines()[1:]
        for line_index, candidate in enumerate(body):
            if not _SRT_TIMING.match(candidate):
                continue
            numbered = line_index > 0 and re.fullmatch(r"[0-9]+", body[line_index - 1].strip())
            followed_by_text = line_index + 1 < len(body) and bool(body[line_index + 1].strip())
            if numbered or followed_by_text:
                raise ValueError("SRT 字幕间可能缺少空行：同一段内出现歧义时间行")
        start, end = (
            _parse_srt_time(timing[name], source, len(cues) + 1)
            for name in ("start", "end")
        )
        if not 0 <= start < end <= MAX_TIME:
            raise ValueError(f"SRT 第 {len(cues) + 1} 段时间范围无效")
        if offset_ms is not None:
            start = _shift_time(start, offset_ms)
            end = _shift_time(end, offset_ms)
            if offset_ms:
                for name, value in (("end", end), ("start", start)):
                    a, b = timing.span(name)
                    token = _format_srt_time(value)
                    if "." in timing[name]:
                        token = token.replace(",", ".")
                    block = block[:a] + token + block[b:]
                parts[index] = block
        cues.append({"start": start, "end": end})
    encoding = "utf-8-sig" if has_bom else "utf-8"
    return {"format": "srt", "tracks": [_summary("srt", True, cues)]}, "".join(parts).encode(encoding)


def _unique_properties(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("工程 JSON 含重复字段")
        result[key] = value
    return result


def _invalid_number(_value: str) -> None:
    raise ValueError("工程 JSON 含非有限数字")


def _finite_float(value: str) -> float:
    number = float(value)
    if not math.isfinite(number):
        _invalid_number(value)
    return number


def _decode_project(data: bytes) -> dict[str, Any]:
    project = json.loads(
        data.decode("utf-8-sig"),
        object_pairs_hook=_unique_properties,
        parse_constant=_invalid_number,
        parse_float=_finite_float,
    )
    if not isinstance(project, dict) or ("schema" in project and not isinstance(project["schema"], str)):
        raise ValueError("工程 JSON 必须是对象，schema 若存在必须是字符串")
    return project


def _read_project(source: Path) -> dict[str, Any]:
    return _decode_project(source.read_bytes())


def _project_report(project: dict[str, Any], schema: str | None) -> dict[str, Any]:
    return {
        "format": "mosp",
        "schema": schema,
        "tracks": [
            {**_summary(track["role"], track["enabled"], track["segments"]), "id": track["id"]}
            for track in project["tracks"]
        ],
    }


def _rebase_if_moved(project: dict[str, Any], source: Path, output: Path | None) -> dict[str, Any]:
    media = project.get("media")
    if (
        output is not None and output.parent.resolve() != source.parent
        and isinstance(media, str) and media.strip()
        and not Path(media).is_absolute() and not PureWindowsPath(media).is_absolute()
    ):
        return rebase_project_media(project, output, source_project_path=source)
    return project


def _project_bytes(project: dict[str, Any]) -> bytes:
    return (json.dumps(project, ensure_ascii=False, indent=2, allow_nan=False) + "\n").encode("utf-8")


def _validate_v2(project: dict[str, Any]) -> None:
    valid = validate_tracks_project(project)
    if valid.project is None:
        raise ProjectValidationFailed(valid.errors)


def _project(source: Path, offset_ms: int | None, output: Path | None) -> tuple[dict[str, Any], bytes]:
    raw = _read_project(source)
    valid = validate_project(raw)
    if valid.project is None:
        raise ProjectValidationFailed(valid.errors)
    if offset_ms is None:
        return _project_report(valid.project, raw.get("schema")), b""

    if raw.get("schema") != V2:
        raise ValueError("平移只接受原生 v2 工程；旧工程请先在编辑器另存为 v2")
    if raw.get("timebase", {}).get("unit") == "frames":
        raise ValueError("暂不支持帧模式工程；请用编辑器调整帧时间码")
    duration = raw.get("media_metadata", {}).get("duration_ms")
    tracks = raw["tracks"]
    for track in tracks:
        for cue in track["segments"]:
            for entry in (cue, *cue.get("items", [])):
                if "start_frame" in entry or "end_frame" in entry:
                    raise ValueError("工程含独立帧时间码，请在编辑器中调整")
                entry["start"] = _shift_time(entry["start"], offset_ms)
                entry["end"] = _shift_time(entry["end"], offset_ms)
            if type(duration) is int and duration > 0 and cue["end"] > duration:
                raise ValueError("偏移后的字幕会超出工程记录的媒体时长")
    raw = _rebase_if_moved(raw, source, output)
    valid = validate_project(raw)
    if valid.project is None:
        raise ProjectValidationFailed(valid.errors)
    return _project_report(raw, raw["schema"]), _project_bytes(raw)


def _assert_upgrade_content_preserved(old: dict[str, Any], new: dict[str, Any]) -> None:
    multi = old.get("multi_subtitle") or {}
    overlay = old.get("overlay_track")
    extensions = multi.get("tracks") or []
    by_role = {"main": old["segments"], "overlay": (overlay or {}).get("segments") or [],
               "secondary": (extensions[0].get("segments") or []) if extensions else []}

    def cue_content(cue: dict[str, Any]) -> tuple[Any, ...]:
        return tuple(cue.get(field) for field in (
            "text", "start", "end", "items", "disabled", "start_frame", "end_frame",
        ))

    for track in new["tracks"]:
        if [cue_content(cue) for cue in track["segments"]] != [cue_content(cue) for cue in by_role[track["role"]]]:
            raise ValueError("转换会改变字幕正文、句界或字词码；未写入，请在编辑器中复核")
    if len(new["bindings"]) != len(multi.get("bindings") or []):
        raise ValueError("转换会解除已有字幕绑定；未写入，请在编辑器中复核")


def _upgrade_project(source: Path, output: Path | None) -> tuple[dict[str, Any], bytes]:
    raw = _read_project(source)
    schema = raw.get("schema", LEGACY_PROJECT_SCHEMA)
    if schema not in {LEGACY_PROJECT_SCHEMA, *GROUP_PROJECT_SCHEMAS}:
        raise ValueError("只接受 v1/v1.5 工程；不重复转换现有 v2 或未知格式")
    # No timing repair: the same canonical migration used by the editor
    # raises on unsupported or invalid data instead of attempting a repair.
    migrated = migrate_tracks(raw)
    project = migrated.project
    _assert_upgrade_content_preserved(raw, project)
    rebased = _rebase_if_moved(project, source, output)
    _validate_v2(rebased)
    changes = [{"path": change["path"], "kind": change["kind"]} for change in migrated.changes]
    if rebased.get("media") != project.get("media"):
        changes.append({"path": "$.media", "kind": "replace"})
    warnings = ["v2 使用统一轨道与项目内唯一字幕 ID；缺少的 ID 或设置由现有迁移器补全。"]
    if output is None and isinstance(project.get("media"), str):
        warnings.append("若输出在其他目录，写入时会重定位适用的相对媒体路径。")
    return {
        **_project_report(rebased, V2),
        "source_schema": schema,
        "changes": changes,
        "repairs": [],
        "warnings": warnings,
    }, _project_bytes(rebased)


def _publish_new_file(destination: Path, data: bytes) -> None:
    """Stage next to the destination; never replace a name created by another process."""
    descriptor, name = tempfile.mkstemp(prefix=f".{destination.name}.", suffix=".tmp", dir=destination.parent)
    staged = Path(name)
    try:
        with os.fdopen(descriptor, "wb") as stream:
            stream.write(data)
        if os.name == "nt":
            # On Windows rename refuses an existing destination (unlike POSIX rename).
            os.rename(staged, destination)
        else:
            os.link(staged, destination)
    except FileExistsError as error:
        raise ValueError("输出路径已经存在；不会覆盖现有文件") from error
    finally:
        staged.unlink(missing_ok=True)


def run_subtitle_file(
    source: Path, *, offset_ms: int | None = None, output: Path | None = None, upgrade: bool = False,
) -> dict[str, Any]:
    source = source.expanduser()
    extension = source.suffix.lower()
    source = source.resolve(strict=True)
    if not source.is_file():
        raise ValueError("输入必须是字幕文件")
    if output is not None:
        output = output.expanduser()
        if output.exists() or output.is_symlink():
            raise ValueError("输出路径已经存在；不会覆盖现有文件")
        if (output.suffix.lower() == ".srt") != (extension == ".srt") or output.suffix.lower() not in (PROJECT_EXTENSIONS | {".srt"}):
            raise ValueError("输入、输出必须同为 SRT，或同为 MOSP/JSON")
    if upgrade:
        if extension not in PROJECT_EXTENSIONS:
            raise ValueError("工程转换只接受 .mosp / .json")
        summary, data = _upgrade_project(source, output)
    elif extension == ".srt":
        summary, data = _srt(source, offset_ms)
    elif extension in PROJECT_EXTENSIONS:
        summary, data = _project(source, offset_ms, output)
    else:
        raise ValueError("仅支持 .srt、.mosp 和 .json")
    operation = "upgrade" if upgrade else "inspect" if offset_ms is None else "shift"
    result = {"operation": operation, **summary, "written": output is not None}
    if offset_ms is not None:
        result["offset_ms"] = offset_ms
    if output is not None:
        _publish_new_file(output, data)
    return result
