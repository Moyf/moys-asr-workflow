# pyright: reportAny=false, reportImplicitOverride=false

"""Subtitle post-processing file boundaries and artifact naming."""

from __future__ import annotations

import errno
import json
import os
import re
import shutil
import tempfile
from collections.abc import Mapping
from dataclasses import dataclass, field
from enum import StrEnum
from hashlib import file_digest
from pathlib import Path

from maw.file_errors import file_write_operation
from maw.output_naming import OPERATION_NAMES, is_translation_operation, operation_suffix
from maw.project import normalize_project
from maw.project_tracks import get_main_track, make_project
from maw.track_output import select_export_tracks
from maw.project_boundary import import_project
from maw.project_preview import JsonDict, JsonValue
from maw.speaker_export import labelled_export_text


ARTIFACT_PAIR_PARTIAL_PUBLISH = "自动对齐产物已部分发布"


class OutputMode(StrEnum):
    """Output format shared by post-processing and standalone workers."""

    JSON = "json"
    SRT = "srt"
    BOTH = "both"


@dataclass(frozen=True, slots=True)
class SubtitleArtifact:
    source_project_path: Path | None
    source_srt_path: Path | None
    project_path: Path | None
    srt_path: Path | None
    warnings: tuple[str, ...] = ()
    translated_srt_path: Path | None = None
    media_path: Path | None = None
    # Operation-specific counters (currently the AI cleanup pass); surfaced by
    # the toolbox bridge but never part of the written files themselves.
    stats: Mapping[str, int] | None = None
    comparison_path: Path | None = None
    diagnostic_path: Path | None = None
    # Validated translation before track composition; carried between pipeline
    # steps in memory, never serialized as a second project source of truth.
    translation_project: JsonDict | None = None
    # Bounded, host-only completion data. Never part of MOSP or the manifest.
    ai_receipt: Mapping[str, object] | None = None
    # Bind final composition to the source read before translation. Memory only.
    translation_source_digest: str | None = field(default=None, repr=False, compare=False)


class SourceChangedError(ValueError):
    """A changed input is no longer safe to publish, even as a skipped step."""


def source_digest(path: Path) -> str:
    with path.open("rb") as stream:
        return file_digest(stream, "sha256").hexdigest()


def verify_source(path: Path, expected: str | None) -> None:
    if expected is None:
        return
    try:
        if source_digest(path) == expected:
            return
    except OSError as error:
        raise SourceChangedError("源文件已不可读取，未写出结果。") from error
    raise SourceChangedError("源文件在处理期间发生变化，未写出结果。")


@dataclass(frozen=True, slots=True)
class PostprocessFileError(ValueError):
    path: Path
    message: str

    def __str__(self) -> str:
        return f"{self.path}: {self.message}"


def read_project(path: Path) -> JsonDict:
    source = path.expanduser().resolve()
    if not source.is_file() or source.suffix.lower() not in {".json", ".mosp"}:
        raise PostprocessFileError(source, "project must be an existing .mosp or .json file")
    try:
        raw: JsonValue = json.loads(source.read_text(encoding="utf-8"))
    except (OSError, UnicodeError, json.JSONDecodeError) as error:
        raise PostprocessFileError(source, f"cannot read project: {error}") from error
    return import_project(raw)


def read_srt(path: Path, *, strict: bool = False) -> JsonDict:
    """解析 SRT 为工程 JSON。

    ``strict=True`` 时不允许任何重叠（用于文稿匹配等需要顺序 cue 的场景）；
    默认（非 strict）允许第二层落入叠加轨，第三层并发才报错。
    """
    source = path.expanduser().resolve()
    if not source.is_file() or source.suffix.lower() != ".srt":
        raise PostprocessFileError(source, "subtitle must be an existing .srt file")
    try:
        text = source.read_text(encoding="utf-8-sig")
    except (OSError, UnicodeError) as error:
        raise PostprocessFileError(source, f"cannot read SRT: {error}") from error
    segments: list[JsonValue] = []
    overlay_segments: list[JsonValue] = []
    previous_start = 0
    main_end = overlay_end = 0
    stripped = text.strip()
    blocks = re.split(r"\r?\n\s*\r?\n", stripped) if stripped else []
    for cue_index, block in enumerate(blocks, 1):
        lines = block.splitlines()
        timing_index = next((index for index, line in enumerate(lines) if "-->" in line), -1)
        if timing_index < 0:
            raise PostprocessFileError(source, f"cue {cue_index} has no timing line")
        timing_parts = lines[timing_index].split("-->")
        if len(timing_parts) != 2:
            raise PostprocessFileError(source, f"cue {cue_index} has an invalid timestamp")
        left, right = (part.strip() for part in timing_parts)
        right_parts = right.split()
        if not right_parts:
            raise PostprocessFileError(source, f"cue {cue_index} has an invalid timestamp")
        start = _parse_srt_time(left, source, cue_index)
        end = _parse_srt_time(right_parts[0], source, cue_index)
        if start < previous_start or end <= start:
            raise PostprocessFileError(source, f"cue {cue_index} has overlapping or invalid timing")
        cue = {"start": start, "end": end, "text": "\n".join(lines[timing_index + 1 :]).strip()}
        # Starts are ordered and each track is non-overlapping, so only its
        # last accepted end can conflict with the incoming interval.
        if start >= main_end:
            segments.append(cue)
            main_end = end
        elif strict:
            raise PostprocessFileError(source, f"cue {cue_index} has overlapping timing")
        elif start >= overlay_end:
            overlay_segments.append(cue)
            overlay_end = end
        else:
            raise PostprocessFileError(source, f"cue {cue_index} cannot fit into the main and overlay tracks")
        previous_start = start
    project: JsonDict = make_project(segments)
    if overlay_segments:
        reserved = {segment["id"] for segment in get_main_track(project)["segments"]}
        for index, segment in enumerate(overlay_segments, 1):
            identifier = f"overlay-cue-{index}"
            while identifier in reserved:
                identifier += "-2"
            segment["id"] = identifier
            reserved.add(identifier)
        project["tracks"].append({"id": "overlay", "role": "overlay", "name": "Overlay", "enabled": True,
                                  "segments": overlay_segments})
    return normalize_project(project)


def write_artifacts(
    project: JsonDict,
    *,
    source_project_path: Path | None,
    source_srt_path: Path | None,
    operation: str,
    write_project: bool,
    write_srt: bool,
    warnings: tuple[str, ...] = (),
    output_directory: Path | None = None,
    media_path: Path | None = None,
    stats: Mapping[str, int] | None = None,
    comparison_source: Mapping[str, object] | None = None,
    comparison_rows: list[Mapping[str, object]] | None = None,
    comparison_translation: Mapping[str, object] | None = None,
    reviewed_translation: bool = False,
    bilingual_line_order: str = "",
    srt_project: JsonDict | None = None,
    expected_source_digest: str | None = None,
    grouped_pair: bool = False,
) -> SubtitleArtifact:
    normalized = normalize_project(project)
    raw_media = normalized.get("media")
    if media_path is not None and str(media_path).strip() and (
        not isinstance(raw_media, str) or not raw_media.strip()
    ):
        # The active media is a fallback for SRT or media-less project input;
        # never overwrite a project that already carries its own media.
        normalized["media"] = str(media_path.expanduser().resolve(strict=False))
    base = source_project_path or source_srt_path
    if base is None:
        raise PostprocessFileError(Path("."), "an input project or SRT is required")
    output_directory = output_directory.expanduser().resolve() if output_directory is not None else None
    project_suffix = base.suffix if source_project_path else ".mosp"
    if grouped_pair and write_project and write_srt:
        project_path, srt_path = _available_output_pair(base, operation, project_suffix, output_directory=output_directory)
    else:
        project_path = _available_output(base, operation, project_suffix, output_directory=output_directory) if write_project else None
        srt_path = _available_output(base, operation, ".srt", output_directory=output_directory) if write_srt else None
    comparison_path = _available_output(base, f"{operation}-comparison", ".html", output_directory=output_directory) if comparison_source is not None else None
    comparison_html = None
    if comparison_source is not None:
        from maw.postprocess_comparison import comparison_data, render_comparison
        comparison_html = render_comparison(comparison_data(comparison_source, normalized, operation, comparison_rows or [], translation=comparison_translation, reviewed_translation=reviewed_translation, line_order=bilingual_line_order, download_name=f"{base.stem}.核对后.mosp"))
    srt_content = None
    if srt_path is not None:
        export_project = normalize_project(srt_project) if srt_project is not None else normalized
        srt_content = _render_normalized_srt(export_project, mode="main")
    project_content = None
    if project_path is not None:
        from maw.project_io import rebase_project_media, serialize_normalized_mosp

        portable = rebase_project_media(normalized, project_path, source_project_path=base)
        project_content = serialize_normalized_mosp(portable)
    # Rendering/serialization may take time. Verify just before the first write.
    verify_source(base, expected_source_digest)
    if grouped_pair and project_path is not None and srt_path is not None:
        _publish_artifact_pair(((project_path, project_content), (srt_path, srt_content)))
    else:
        if project_path is not None:
            _atomic_write(project_path, project_content)
        if srt_path is not None:
            _atomic_write(srt_path, srt_content)
    if comparison_path is not None and comparison_html is not None:
        _atomic_write(comparison_path, comparison_html)
    return SubtitleArtifact(
        source_project_path=source_project_path,
        source_srt_path=source_srt_path,
        project_path=project_path,
        srt_path=srt_path,
        warnings=warnings,
        stats=stats,
        comparison_path=comparison_path,
    )


def srt_cue_text(text: str) -> str:
    return re.sub(r"\r?\n\s*\r?\n+", "\n", text.strip())


def render_srt(project: JsonDict, *, mode: str = "main") -> str:
    return _render_normalized_srt(normalize_project(project), mode=mode)


def _render_normalized_srt(project: JsonDict, *, mode: str) -> str:
    from maw.postprocess_ai_cleanup_items import cleaned_srt_segments
    selected = select_export_tracks(project, mode)
    main_segments = next((track["segments"] for track in selected if track["role"] == "main"), [])
    if not isinstance(main_segments, list):
        return ""
    # Source segments remain reversible. Only trustworthy, still-active local
    # AI scopes hide words in this export projection.
    from maw.script_alignment import project_cleanup_retained_segments
    main_segments = project_cleanup_retained_segments(main_segments, project.get("gap_remove"))
    blocks: list[str] = []
    for output_index, segment in enumerate(_srt_segments(selected, cleaned_srt_segments(project, main_segments)), 1):
        if not isinstance(segment, dict):
            continue
        if segment.get("disabled") is True:
            continue
        start = segment.get("start")
        end = segment.get("end")
        text = segment.get("text")
        if type(start) is int and type(end) is int and isinstance(text, str) and text.strip():
            safe_text = labelled_export_text(project, segment, srt_cue_text(text))
            blocks.append(f"{output_index}\n{_format_srt_time(start)} --> {_format_srt_time(end)}\n{safe_text}\n")
    return "\n".join(blocks)


def _srt_segments(selected: list[JsonDict], main_segments: list[JsonValue]) -> list[JsonValue]:
    """Return selected cues ordered by start time and track."""
    cues = [
        (segment, track_index, segment_index)
        for track_index, track in enumerate(selected)
        for segment_index, segment in enumerate(main_segments if track["role"] == "main" else track["segments"])
        if isinstance(segment, dict)
        and segment.get("disabled") is not True
        and type(segment.get("start")) is int
        and type(segment.get("end")) is int
        and isinstance(segment.get("text"), str)
        and segment["text"].strip()
    ]
    cues.sort(key=lambda cue: (cue[0]["start"], cue[1], cue[2]))
    return [cue[0] for cue in cues]


def _parse_srt_time(value: str, path: Path, cue_index: int) -> int:
    match = re.fullmatch(r"(\d+):(\d{2}):(\d{2})[,.](\d{3})", value)
    if match is None:
        raise PostprocessFileError(path, f"cue {cue_index} has an invalid timestamp")
    hours, minutes, seconds, milliseconds = (int(part) for part in match.groups())
    if minutes >= 60 or seconds >= 60:
        raise PostprocessFileError(path, f"cue {cue_index} has an invalid timestamp")
    return hours * 3_600_000 + minutes * 60_000 + seconds * 1_000 + milliseconds


def _format_srt_time(milliseconds: int) -> str:
    hours, remainder = divmod(milliseconds, 3_600_000)
    minutes, remainder = divmod(remainder, 60_000)
    seconds, millis = divmod(remainder, 1_000)
    return f"{hours:02d}:{minutes:02d}:{seconds:02d},{millis:03d}"


def _available_output(source: Path, operation: str, suffix: str, *, output_directory: Path | None = None, lang: str | None = None) -> Path:
    safe_operation = _operation_file_token(operation, lang=lang)
    directory = output_directory or source.parent
    candidate = directory / f"{source.stem}.{safe_operation}{suffix}"
    counter = 2
    while candidate.exists():
        candidate = directory / f"{source.stem}.{safe_operation}-{counter}{suffix}"
        counter += 1
    return candidate.resolve()


def _available_output_pair(
    source: Path, operation: str, project_suffix: str, *, output_directory: Path | None,
) -> tuple[Path, Path]:
    directory = (output_directory or source.parent).resolve()
    prefix = f"{source.stem}.{_operation_file_token(operation)}"
    counter = 1
    while True:
        stem = prefix if counter == 1 else f"{prefix}-{counter}"
        pair = (directory / f"{stem}{project_suffix}", directory / f"{stem}.srt")
        if not any(path.exists() or path.is_symlink() for path in pair):
            return pair
        counter += 1


@file_write_operation
def _publish_artifact_pair(entries: tuple[tuple[Path, str], tuple[Path, str]]) -> None:
    directory = entries[0][0].parent
    directory.mkdir(parents=True, exist_ok=True)
    # Staging uses normal per-file atomic writes, including the existing SRT
    # encoding. A failed second write cannot leave a published first artifact.
    with tempfile.TemporaryDirectory(prefix=".maw-alignment-", dir=directory, ignore_cleanup_errors=True) as scratch:
        staged = []
        for index, (target, text) in enumerate(entries):
            stage = Path(scratch) / f"part-{index}{target.suffix}"
            _atomic_write(stage, text)
            staged.append((stage, target))

        published: list[Path] = []
        try:
            for stage, target in staged:
                try:
                    # Atomic and no-clobber on NTFS/Unix. Never overwrite an
                    # output created after the name-availability check.
                    os.link(stage, target)
                    published.append(target)
                except OSError as error:
                    unsupported = {errno.EPERM, errno.EACCES, errno.EXDEV, errno.ENOSYS, errno.EINVAL, errno.ENOTSUP}
                    if error.errno not in unsupported:
                        raise
                    # FAT/exFAT and other filesystems may lack hard links.
                    # Exclusive create never overwrites a preexisting file.
                    with stage.open("rb") as source, target.open("xb") as output:
                        published.append(target)
                        shutil.copyfileobj(source, output, length=1024 * 1024)
                        output.flush()
        except OSError as error:
            if published:
                # Never unlink a public path to roll back: another process can
                # replace it between any identity check and the unlink. Leave
                # public files untouched, clean only private staging, and do
                # not offer automatic retry when it could create duplicates.
                raise OSError(
                    f"{ARTIFACT_PAIR_PARTIAL_PUBLISH}：请先检查可能不完整的生成文件"
                    f"（{', '.join(path.name for path in published)}），原转写仍可打开。"
                ) from error
            raise


def _operation_file_token(operation: str, *, lang: str | None = None) -> str:
    """Return the safe filename segment for an artifact operation.

    Operations listed in the naming contract and translation artifacts
    (``translate-{target}`` with optional ``-bilingual``/``-combined``/``-backfill``
    marker; both hyphen and underscore bases are recognized) get their localized display
    name. In the zh UI the marker is localized too, keeping the dot separator
    (``翻译为中文.双语合一``); the en UI keeps the pre-change byte output
    (``translate-zh-bilingual`` / legacy ``translate-zh`` for underscore bases).
    Dot-joined compound operations (fixed processing's ``replace.traditional``)
    are localized segment by segment. Operations that fall outside these groups
    keep the legacy ASCII cleaning so unrelated names do not change shape.
    """
    segments = operation.split(".")
    if len(segments) > 1 and all(segment in OPERATION_NAMES for segment in segments):
        return ".".join(_known_operation_token(segment, lang=lang) for segment in segments)
    if operation in OPERATION_NAMES:
        return _known_operation_token(operation, lang=lang)
    if is_translation_operation(operation):
        display = operation_suffix(operation, lang=lang).lstrip(".")
        # zh 界面翻译段以点分隔本地化标记（翻译为中文.双语合一），点必须保留；
        # en 界面 / 未知 target 的 display 即 legacy 清洗后的 operation，
        # 结果与改动前逐字节一致。
        return re.sub(r"[^\w.-]+", "-", display, flags=re.UNICODE).strip(".-") or "processed"
    return re.sub(r"[^a-z0-9-]+", "-", operation.lower()).strip("-") or "processed"


def _known_operation_token(operation: str, *, lang: str | None = None) -> str:
    display = operation_suffix(operation, lang=lang).lstrip(".")
    return re.sub(r"[^\w-]+", "-", display, flags=re.UNICODE).strip("-") or "processed"


@file_write_operation
def _atomic_write(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    descriptor, temporary_name = tempfile.mkstemp(prefix=f".{path.name}.", suffix=".tmp", dir=path.parent)
    try:
        encoding = "utf-8-sig" if path.suffix.lower() == ".srt" else "utf-8"
        with os.fdopen(descriptor, "w", encoding=encoding, newline="\n") as handle:
            _ = handle.write(text)
        os.replace(temporary_name, path)
    except (OSError, UnicodeError):
        try:
            Path(temporary_name).unlink(missing_ok=True)
        except OSError:
            pass  # Do not hide the write failure if cleanup also fails.
        raise
