"""Subtitle-driven OCR evidence and explicit, text-only review exports."""

from __future__ import annotations

import base64
import copy
import hashlib
import json
import os
import re
import tempfile
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from pathlib import Path

from maw.output_naming import operation_suffix
from maw.postprocess import _validated_items
from maw.postprocess_ai_cleanup_items import verified_scope_indices
from maw.postprocess_io import _parse_srt_time
from maw.postprocess_ocr import (
    OcrRegion,
    _extract_frame,
    _open_image,
    _prepare_image,
    _RapidOcrRecognizer,
    _resolve_video_path,
)

ALLOWED_POINTS = (1, 3, 5)
DEFAULT_POINTS = 3
_BREAKS = re.compile(r"((?:\r\n|\n|\r(?!\n))(?:[ \t]*(?:\r\n|\n|\r(?!\n)))+)")


def _normalize_newlines(text: str) -> str:
    return text.replace("\r\n", "\n").replace("\r", "\n")


def _unique_retained_items(cue: dict, text: str) -> list[dict] | None:
    """Keep timings only when one ordered subset of whole items spells the edit."""
    items = _validated_items(cue)
    if not items or not text or len(text) > len(cue["text"]):
        return None

    # A prefix has either one way to reach it (the linked item indexes) or
    # multiple ways (None). Iterate a snapshot so each item can be used once.
    paths = {0: ()}
    for index, item in enumerate(items):
        word = item["text"]
        for offset, prefix in tuple(paths.items()):
            if not text.startswith(word, offset):
                continue
            end = offset + len(word)
            paths[end] = None if prefix is None or end in paths else (index, prefix)
        if len(text) in paths and paths[len(text)] is None:
            return None

    path = paths.get(len(text))
    if not path:
        return None
    retained = []
    while path:
        index, path = path
        retained.append(items[index])
    retained.reverse()
    return retained


class ReviewSource:
    def __init__(self, path: Path) -> None:
        self.path = path.expanduser().resolve()
        raw = self.path.read_bytes()
        self.digest = hashlib.sha256(raw).hexdigest()
        self.project = None
        self.blocks = []
        if self.path.suffix.lower() in {".mosp", ".json"}:
            self.project = json.loads(raw)
            self.cues = self.project.get("segments") if isinstance(self.project, dict) else None
            if not isinstance(self.cues, list):
                raise ValueError("Invalid MOSP: missing segments.")
        elif self.path.suffix.lower() == ".srt":
            self.bom = raw.startswith(b"\xef\xbb\xbf")
            self.parts = _BREAKS.split(raw.decode("utf-8-sig"))
            self.cues = []
            for index in range(0, len(self.parts), 2):
                block = self.parts[index]
                if not block.strip():
                    continue
                timing = re.search(r"(?:\A|(?<=[\r\n]))([^\r\n]+?)-->[ \t]*([^\s]+)[^\r\n]*(\r\n|\n|\r|$)", block)
                if timing is None:
                    raise ValueError(f"Invalid SRT cue {len(self.cues) + 1}.")
                number = len(self.cues) + 1
                start = _parse_srt_time(timing[1].strip(), self.path, number)
                end = _parse_srt_time(timing[2], self.path, number)
                tail = block[timing.end():]
                self.blocks.append((index, timing.end(), timing[3] or "\n", re.search(r"[\r\n]*$", tail)[0]))
                text = _normalize_newlines(tail.rstrip("\r\n"))
                self.cues.append({"start": start, "end": end, "text": text})
        else:
            raise ValueError("Choose a MOSP or SRT file.")
        for cue in self.cues:
            if (not isinstance(cue, dict) or type(cue.get("start")) is not int
                    or type(cue.get("end")) is not int or not 0 <= cue["start"] < cue["end"]
                    or not isinstance(cue.get("text"), str)):
                raise ValueError("Invalid subtitle text or timing.")
        if not self.cues:
            raise ValueError("No subtitles to review.")

    def apply(self, edits: dict[int, str]) -> tuple[bytes, list[int]]:
        if self.project is None:
            parts = self.parts.copy()
            for index, text in edits.items():
                part, prefix, newline, suffix = self.blocks[index]
                header = parts[part][:prefix]
                if not header.endswith(("\r", "\n")):
                    header += newline
                parts[part] = header + text.replace("\n", newline) + suffix
            return "".join(parts).encode("utf-8-sig" if self.bom else "utf-8"), []

        project = copy.deepcopy(self.project)
        gap_remove = project.get("gap_remove")
        provenance = gap_remove.get("provenance") if isinstance(gap_remove, dict) else None
        sources = provenance.get("sources") if isinstance(provenance, dict) else None
        ranges = sources.get("ai_cleanup") if isinstance(sources, dict) else None
        scopes_by_id = {}
        for entry in ranges if isinstance(ranges, list) else ():
            scope = entry.get("cleanup_scope") if isinstance(entry, dict) else None
            if isinstance(scope, dict) and isinstance(scope.get("segment_id"), str):
                scopes_by_id.setdefault(scope["segment_id"], []).append(entry)
        conflicts = []
        for index, text in edits.items():
            cue = project["segments"][index]
            original = self.cues[index]
            items = _unique_retained_items(original, text)
            cue["text"] = text
            if items is None:
                cue.pop("items", None)
            else:
                cue["items"] = items
            cue_id = original.get("id")
            if isinstance(cue_id, str) and any(
                verified_scope_indices(entry, original) and not verified_scope_indices(entry, cue)
                for entry in scopes_by_id.get(cue_id, ())
            ):
                conflicts.append(index)
        return (json.dumps(project, ensure_ascii=False, indent=2, allow_nan=False) + "\n").encode(), conflicts


@dataclass(frozen=True)
class OcrCheckRequest:
    source: Path
    frames_dir: Path
    video_path: Path | None = None
    fallback_video_path: Path | None = None
    region: OcrRegion = OcrRegion()
    points: int = DEFAULT_POINTS
    offset_ms: int = 0


_VIDEO_CHANGED = "Reference video changed or became unavailable during the scan. Reopen OCR Review and scan again."


def _video_identity(info: os.stat_result) -> tuple[int, int, int, int, int]:
    return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns


def _require_video_identity(video: Path, expected: tuple[int, int, int, int, int]) -> None:
    try:
        current = _video_identity(video.stat())
    except OSError as error:
        raise ValueError(_VIDEO_CHANGED) from error
    if current != expected:
        raise ValueError(_VIDEO_CHANGED)


def _video_digest(video: Path, expected: tuple[int, int, int, int, int]) -> str:
    """Read the content once, ensuring the open file and pathname stay bound."""
    _require_video_identity(video, expected)
    try:
        with video.open("rb") as handle:
            if _video_identity(os.fstat(handle.fileno())) != expected:
                raise ValueError(_VIDEO_CHANGED)
            digest = hashlib.file_digest(handle, "sha256").hexdigest()
            if _video_identity(os.fstat(handle.fileno())) != expected:
                raise ValueError(_VIDEO_CHANGED)
    except OSError as error:
        raise ValueError(_VIDEO_CHANGED) from error
    _require_video_identity(video, expected)
    return digest


def run_ocr_check(
    request: OcrCheckRequest, *, ffmpeg_path: Path, model_type: str,
    on_status=None, on_segment: Callable[[dict], None], recognizer=None,
    extract=_extract_frame, load=_open_image,
) -> dict:
    if type(request.points) is not int or request.points not in ALLOWED_POINTS:
        raise ValueError("Choose 1, 3 or 5 frames per cue.")
    source = ReviewSource(request.source)
    video = _resolve_video_path(request.video_path, request.fallback_video_path,
                                source.project or {}, source.path if source.project else None)
    if on_status:
        on_status("toolbox_status_ocr_initializing", {})
    # Each ffmpeg extraction reopens this pathname. Bind all evidence to the
    # same resolved reference video, not just to its filename or the subtitles.
    try:
        video_identity = _video_identity(video.stat())
    except OSError as error:
        raise ValueError(_VIDEO_CHANGED) from error
    video_digest = _video_digest(video, video_identity)
    recognize = recognizer or _RapidOcrRecognizer(model_type).recognize
    for index, cue in enumerate(source.cues):
        if on_status:
            on_status("toolbox_status_ocr_frame", {"current": index + 1, "total": len(source.cues)})
        start, end, text = cue["start"], cue["end"], cue["text"]
        frames = []
        if not cue.get("disabled") and text.strip():
            times = sorted({
                start + (end - start) * point // (request.points + 1) + request.offset_ms
                for point in range(1, request.points + 1)
            })
            for time in times:
                _require_video_identity(video, video_identity)
                path = request.frames_dir / f"{index}-{len(frames)}.jpg"
                frame = {"time": time, "status": "frame_failed", "text": "", "evidence": False}
                try:
                    extracted = time >= 0 and extract(ffmpeg_path, video, time / 1000, path)
                    if extracted:
                        with load(path) as image:
                            image.load()
                        frame["evidence"] = True
                except (OSError, ValueError):
                    extracted = False
                if extracted:
                    try:
                        with load(path) as image:
                            candidate = "\n".join(value.strip() for value, _ in
                                                  recognize(_prepare_image(request.region.crop(image)))
                                                  if value.strip())
                        frame["text"] = candidate
                        frame["status"] = ("no_text" if not candidate else "match"
                                           if candidate.split() == text.split() else "diff")
                    except Exception:  # A failed recognition still has frame evidence.
                        frame["status"] = "ocr_failed"
                # A replacement is a scan failure, not an ordinary unreadable
                # frame or OCR error. Check outside both recovery handlers.
                _require_video_identity(video, video_identity)
                frames.append(frame)
        on_segment({"index": index, "start": start, "end": end, "text": text, "frames": frames})
    # A same-size modification with restored timestamps can evade a metadata
    # check. Hash again before the worker emits a publishable summary, rather
    # than reading a potentially large video in full for every frame.
    if _video_digest(video, video_identity) != video_digest:
        raise ValueError(_VIDEO_CHANGED)
    return {"digest": source.digest, "video": video.name, "total": len(source.cues)}


class OcrReviewApi:
    def __init__(self, source: ReviewSource, scan: Mapping, request: OcrCheckRequest, lang: str) -> None:
        self._source = source
        self._request = request
        self._lang = lang
        self._rows = scan["rows"]
        self._video = scan["video"]
        if (scan["digest"] != source.digest or scan["total"] != len(source.cues)
                or [row["index"] for row in self._rows] != list(range(len(source.cues)))):
            raise ValueError("Subtitle source changed during the scan or scan data is incomplete.")

    def review_data(self) -> dict:
        return {"source": self._source.path.name, "video": self._video, "lang": self._lang,
                "offset": self._request.offset_ms, "rows": self._rows}

    def evidence(self, index: int, frame: int) -> str:
        if type(index) is int and type(frame) is int and 0 <= index < len(self._rows):
            frames = self._rows[index]["frames"]
            if 0 <= frame < len(frames) and frames[frame]["evidence"]:
                path = self._request.frames_dir / f"{index}-{frame}.jpg"
                try:
                    return "data:image/jpeg;base64," + base64.b64encode(path.read_bytes()).decode("ascii")
                except OSError:
                    pass
        return ""

    def export_review(self, payload: dict) -> dict:
        try:
            edits = {}
            for index, text in payload["edits"]:
                if (type(index) is not int or not 0 <= index < len(self._rows) or index in edits
                        or not self._rows[index]["frames"] or not isinstance(text, str) or not text.strip()):
                    raise ValueError("Invalid subtitle edit.")
                text = _normalize_newlines(text)
                if self._source.project is None and any(not line.strip() for line in text.split("\n")):
                    raise ValueError("SRT cue text cannot contain blank lines.")
                if text != self._source.cues[index]["text"]:
                    edits[index] = text
            if not edits:
                raise ValueError("No changes to export.")
            content, conflicts = self._source.apply(edits)
            confirmation = hashlib.sha256(content).hexdigest()
            if conflicts and payload.get("confirmation") != confirmation:
                return {"ok": False, "conflicts": conflicts, "confirmation": confirmation}
            if hashlib.sha256(self._source.path.read_bytes()).hexdigest() != self._source.digest:
                raise ValueError("Subtitle source changed. Reopen OCR Review before exporting.")
            return {"ok": True, "path": str(self._write_new(content))}
        except (TypeError, KeyError, OSError, ValueError) as error:
            return {"ok": False, "error": str(error)}

    def _write_new(self, content: bytes) -> Path:
        source = self._source.path
        stem = source.stem + operation_suffix("ocr-check", self._lang)
        extension = ".mosp" if self._source.project is not None else ".srt"
        with tempfile.TemporaryDirectory(prefix=".maw-ocr-export-", dir=source.parent) as directory:
            staged = Path(directory) / "subtitle"
            staged.write_bytes(content)
            number = 1
            while True:
                suffix = "" if number == 1 else f"-{number}"
                target = source.with_name(stem + suffix + extension)
                try:
                    if os.name == "nt":
                        staged.rename(target)
                    else:
                        os.link(staged, target)
                    return target
                except FileExistsError:
                    number += 1
