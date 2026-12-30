
"""Reuse MAW's recognition/postprocess runners with a durable managed output."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field, replace
import hashlib
import json
import os
from pathlib import Path
import stat

from maw.gui_workflow import TranscriptionCancelledError, TranscriptionRequest, TranscriptionResult
from maw.task_ledger import TaskRun, TaskUnavailable
from maw.task_publication import (
    ARTIFACT_ROLES, ASR_FILES, COMPARISON_ROLES, Artifact, _same_file, artifact_stem,
    directory_identity, file_digest, publish, raw_filename, result_directory,
)


def _media_digest(media: Path, info: os.stat_result, cancel) -> str:
    """Stream the original bytes on the worker, not the Launcher UI thread."""
    if not stat.S_ISREG(info.st_mode):
        raise TaskUnavailable("The original media must be a regular file.")
    digest = hashlib.sha256()
    with media.open("rb") as source:
        if not _same_file(info, os.fstat(source.fileno())):
            raise TaskUnavailable("The original media changed before fingerprinting.")
        while True:
            if cancel.is_set():
                raise TranscriptionCancelledError
            block = source.read(1024 * 1024)
            if not block:
                break
            digest.update(block)
        if not _same_file(info, os.fstat(source.fileno())) or not _same_file(info, media.stat()):
            raise TaskUnavailable("The original media changed during fingerprinting.")
    return digest.hexdigest()


def may_bill(request: TranscriptionRequest) -> bool:
    from maw.postprocess_pipeline import _BILLABLE_STEPS, enabled_steps

    return request.provider != "local" or any(
        step["id"] in _BILLABLE_STEPS for step in enabled_steps(request.postprocess_plan or {})
    )


def _apply_transcript_edits(path: Path, plan: dict) -> None:
    """Run fixed edits in the Launcher so local ASR only needs transcript capture."""
    from maw.postprocess_pipeline import enabled_steps
    from maw.text_conversion import apply_text_conversion, normalize_text_conversion_mode

    for step in enabled_steps(plan):
        if step["id"] != "replace":
            continue
        text = path.read_text(encoding="utf-8")
        for entry in step["replacements"]:
            if entry["source"]:
                text = text.replace(entry["source"], entry["target"])
        holder = {"text": text}
        apply_text_conversion([holder], normalize_text_conversion_mode(step["conversion"]))
        path.write_text(holder["text"], encoding="utf-8", newline="\n")


def plan_digest(plan: Mapping[str, object]) -> str:
    from maw.postprocess_pipeline import normalize_plan

    return _digest(normalize_plan(plan))


def _digest(plan: Mapping[str, object]) -> str:
    encoded = json.dumps(plan, sort_keys=True, ensure_ascii=False, allow_nan=False)
    return hashlib.sha256(encoded.encode("utf-8")).hexdigest()


def resume_plan(plan: Mapping[str, object], expected: object, *, project: Path | None = None) -> dict:
    """Keep the exact execution settings captured by this version or the two prior lab formats."""
    from maw.postprocess_pipeline import normalize_plan

    current = normalize_plan(plan)
    if _digest(current) == expected:
        return current

    # Old plans included maxChars but neither a mode nor ASR fallback values.
    # A zero meant unlimited, even when the current default would be inherit.
    segment = next(s for s in current["steps"] if s["id"] == "resegment")
    legacy_mode = "custom" if segment["maxChars"] else "unlimited"
    old_segment = {k: v for k, v in segment.items() if k not in ("asrMaxLen", "asrMaxWords", "limitMode")}
    legacy = {**current, "steps": [old_segment if step is segment else step for step in current["steps"]]}
    matches = expected == _digest(legacy)
    if not matches and not legacy["manualReview"] and not legacy["reviewBold"]:
        del legacy["manualReview"], legacy["reviewBold"]
        matches = expected == _digest(legacy)
    compatible = segment["limitMode"] == legacy_mode or (legacy_mode == "unlimited" and segment["limitMode"] == "inherit")
    if matches and compatible:
        segment["limitMode"] = legacy_mode
        return current

    if project is not None and segment["enabled"] and segment["limitMode"] == "inherit":
        # A single-file run captures live values even if the saved plan still
        # has older defaults. The verified recognition project records both.
        from maw.postprocess_io import read_project

        limits = read_project(project).get("asr_limits")
        if limits:
            segment.update(asrMaxLen=limits["max_len"], asrMaxWords=limits["max_words"])
            if _digest(current) == expected:
                return current
    raise TaskUnavailable("Restore the original post-processing plan before resuming.")


@dataclass(frozen=True)
class ManagedOutput:
    task: TaskRun
    requested: Path
    srt_only: bool
    work: Path
    base: Path
    work_id: tuple[int, int]
    raw: Path | None = None
    include_project: bool = True
    omit_srt: bool = False
    output_names: dict[str, str] = field(default_factory=dict)
    intermediate_ids: set[str] = field(default_factory=set, compare=False, repr=False)
    variants: dict[str, Path] = field(default_factory=dict, compare=False, repr=False)
    variant_digests: dict[str, str] = field(default_factory=dict, compare=False, repr=False)
    incomplete: bool = False

    @classmethod
    def create(cls, task: TaskRun, request: TranscriptionRequest):
        work = task.ledger.directory.resolve() / "work" / task.id
        work.mkdir(parents=True, mode=0o700, exist_ok=False)
        target = request.srt_path.expanduser().resolve()
        identity = directory_identity(work)
        output = cls(task, target, request.srt_only, work, result_directory(target, task.id), identity,
                     omit_srt=request.omit_srt, output_names=request.output_names or {})
        media = request.media_path.resolve(strict=True)
        info = media.stat()
        details = {"mediaPath": str(media), "mediaSize": info.st_size, "mediaMtime": info.st_mtime_ns,
                   "mediaDigest": _media_digest(media, info, task.cancel),
                   "workDirectory": str(work), "outputPath": str(target), "srtOnly": request.srt_only,
                   "omitSrt": request.omit_srt, "burnOutput": request.burn_output,
                   "publishPath": str(output.base), "batchItem": task.kind == "batch-item",
                   "workIdentity": f"{identity[0]}:{identity[1]}"}
        if output.output_names:
            details["outputNames"] = output.output_names
        if request.postprocess_plan:
            details["planDigest"] = plan_digest(request.postprocess_plan)
        if request.alignment_model and request.engine.strip().casefold() == "moss":
            details.update(pendingAlignment=True, alignmentModel=request.alignment_model,
                           alignmentModelPath=request.alignment_model_path, device=request.device)
        task.update("admitted", details=details)
        return output

    def staged_request(self, request: TranscriptionRequest) -> TranscriptionRequest:
        # The stage name incorporates the task id so even legacy debug sidecars
        # written by the child cannot collide with the original request's name.
        staged = self.work / ("asr-" + self.task.id + ".srt")
        return replace(request, srt_path=staged, generate_html=False)

    def recognize(self, request, transcribe, *, multi_billable=False, **kwargs) -> tuple[ManagedOutput, TranscriptionResult]:
        if self.task.cancel.is_set():
            raise TranscriptionCancelledError
        if not self.task.update("transcribe", billing_unknown=request.provider != "local" or multi_billable,
                                resumable=False, starting=True):
            raise TranscriptionCancelledError
        result = transcribe(self.staged_request(request), cancel_event=self.task.cancel, managed_workspace=self.work, **kwargs)
        if request.transcript:
            transcript = (result.variants or {}).get("txtPath")
            if transcript is None:
                raise ValueError("TXT 文稿未生成")
            self._owned_file(transcript)
            _apply_transcript_edits(transcript, request.transcript_edits or {})
        checkpoint = replace(self, raw=result.raw_path, incomplete=result.incomplete)
        checkpoint.save_recognition(result)
        return checkpoint, result

    def align_saved(self, request, result, align) -> TranscriptionResult:
        """Only advance the saved recognition after a complete, source-matched alignment."""
        if not self.task.update("align", resumable=True, starting=True):
            raise TranscriptionCancelledError
        try:
            aligned = align(request, result, self.task.cancel)
        except (OSError, RuntimeError, ValueError) as error:
            from maw.postprocess_io import ARTIFACT_PAIR_PARTIAL_PUBLISH

            if ARTIFACT_PAIR_PARTIAL_PUBLISH in str(error):
                self.task.update("align", resumable=False)
            raise
        if self.task.cancel.is_set():
            raise TranscriptionCancelledError
        self.check_media(self.task.checkpoint()[1])
        self.save_recognition(aligned, aligned=True)
        return aligned

    def save_recognition(self, result: TranscriptionResult, *, aligned: bool = False) -> None:
        self._owned_file(result.json_path)
        self._owned_file(result.srt_path)
        details = {"sourceProjectPath": str(result.json_path), "sourceSrtPath": str(result.srt_path),
                   "sourceProjectDigest": file_digest(result.json_path), "sourceSrtDigest": file_digest(result.srt_path)}
        if self.raw is not None:
            self._owned_file(self.raw)
            details["rawPath"] = str(self.raw)
        for key, path in (result.variants or {}).items():
            if key not in ASR_FILES:
                raise ValueError("Unknown recognition output")
            if ((self.omit_srt and ASR_FILES[key].endswith(".srt"))
                    or (self.srt_only and ASR_FILES[key].endswith(".mosp"))):
                continue
            self._owned_file(path)
            self.variants[key] = path
            self.variant_digests[key] = file_digest(path)
            details[key] = str(path)
        if self.variants:
            details["artifactDigests"] = self.variant_digests
            if self.incomplete:
                details.update(partialResult=True, skippedBillingUnknown=True)
        if aligned:
            details["pendingAlignment"] = False
        self.task.update("recognition-saved", billing_unknown=False, resumable=True, details=details)

    def _owned_file(self, path: Path) -> None:
        if (directory_identity(self.work) != self.work_id or path.resolve(strict=True) != path
                or not path.is_relative_to(self.work) or not path.is_file()):
            raise ValueError("Task checkpoint is outside its private working directory")
        directory_identity(path.parent)

    @classmethod
    def reopen(cls, task: TaskRun) -> tuple[ManagedOutput, str, dict]:
        stage, data = task.checkpoint()
        expected = task.ledger.directory.resolve() / "work" / task.id
        try:
            requested, destination, work = (Path(str(data[key])) for key in ("outputPath", "publishPath", "workDirectory"))
        except KeyError as error:
            raise TaskUnavailable("Task has no saved recognition checkpoint.") from error
        identity = directory_identity(work)
        if (work != expected or data.get("workIdentity") != f"{identity[0]}:{identity[1]}"
                or destination != result_directory(requested, task.id)):
            raise TaskUnavailable("Task checkpoint is no longer available.")
        raw = Path(data["rawPath"]) if data.get("rawPath") else None
        return cls(task, requested, bool(data.get("srtOnly")), work, destination, identity, raw,
                   omit_srt=bool(data.get("omitSrt")), output_names=data.get("outputNames", {}),
                   variants={k: Path(data[k]) for k in ASR_FILES if data.get(k)},
                   variant_digests={k: v for k, v in data.get("artifactDigests", {}).items() if k in ASR_FILES},
                   incomplete=bool(data.get("partialResult")),
                   intermediate_ids=set(data.get("intermediateIds", []))), stage, data

    def _intermediate_id(self, path: Path) -> str | None:
        """Bind one generated filename to both its real directory and revision."""
        if path.parent != self.work / "postprocess":
            return None
        try:
            if directory_identity(self.work) != self.work_id:
                return None
            parent = directory_identity(path.parent)
            info = path.lstat()
        except (OSError, ValueError):
            return None
        if (not stat.S_ISREG(info.st_mode) or not info.st_ino or not parent[1] or info.st_nlink != 1
                or getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT):
            return None
        revision = (self.task.id, parent, path.name, info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns)
        return hashlib.sha256(json.dumps(revision).encode("utf-8")).hexdigest()

    def remember_intermediates(self, *paths: Path | None) -> None:
        for path in paths:
            if path is not None and (identity := self._intermediate_id(path)):
                self.intermediate_ids.add(identity)

    def _discard_intermediates(self) -> None:
        # Only after the receipt and terminal ledger record are durable.
        # Never recurse, follow links, or trust a path from manifest.json.
        if not self.intermediate_ids:
            return
        folder = self.work / "postprocess"
        try:
            if directory_identity(self.work) != self.work_id:
                return
            identity = directory_identity(folder)
            removed = False
            for path in folder.iterdir():
                if self._intermediate_id(path) in self.intermediate_ids:
                    path.unlink()
                    removed = True
            if removed and directory_identity(folder) == identity:
                folder.rmdir()  # succeeds only when empty
        except (OSError, ValueError):
            pass  # Uncertain leftovers never invalidate a committed delivery.

    def check_media(self, data: Mapping[str, object]) -> Path:
        media = Path(str(data["mediaPath"]))
        try:
            info = media.stat()
            if (not data.get("mediaDigest") or info.st_size != data["mediaSize"]
                    or info.st_mtime_ns != data["mediaMtime"]
                    or _media_digest(media, info, self.task.cancel) != data["mediaDigest"]):
                raise TaskUnavailable("The original media changed; this checkpoint is not safe to resume.")
        except OSError as error:
            raise TaskUnavailable("The original media is no longer available.") from error
        return media

    def read_recognition(self, data: Mapping[str, object]) -> tuple[Path, Path, Path]:
        media = self.check_media(data)
        project, srt = Path(str(data["sourceProjectPath"])), Path(str(data["sourceSrtPath"]))
        for path, key in ((project, "sourceProjectDigest"), (srt, "sourceSrtDigest")):
            self._owned_file(path)
            if file_digest(path) != data[key]:
                raise TaskUnavailable("The saved recognition artifact changed.")
        return media, project, srt

    def commit(self, project: Path, srt: Path, *, translated=None, video=None, comparisons=(), partial=False,
               hashes=None, receipt_digest=None, review_project=False) -> dict[str, str]:
        stem = artifact_stem(self.requested)
        deliver_project = self.include_project and (not self.srt_only or review_project)
        candidates = {"srtPath": None if self.omit_srt else srt, "jsonPath": project if deliver_project else None,
                      "translatedSrtPath": None if self.omit_srt else translated, "videoPath": video, "rawPath": self.raw}
        names = {"srtPath": stem + ".srt", "jsonPath": stem + ".mosp", "translatedSrtPath": stem + ".translated.srt",
                 "videoPath": stem + ".rendered" + (video.suffix if video else ""),
                 "rawPath": raw_filename(self.requested, local=bool(self.raw and self.raw.name.endswith(".local-debug.json")))}
        partial = partial or self.incomplete
        candidates.update(self.variants)
        names.update({k: stem + ASR_FILES[k] for k in self.variants})
        names.update(self.output_names)
        # A custom primary filename can match an automatic translation or ASR variant.
        # Keep the chosen name and disambiguate only the auxiliary file.
        used = {name.casefold() for role, name in self.output_names.items() if candidates.get(role)}
        for role, name in names.items():
            if role in self.output_names or not candidates.get(role):
                continue
            if name.casefold() in used:
                path = Path(name)
                index = 1
                while names[role].casefold() in used:
                    names[role] = f"{path.stem}-{index}{path.suffix}"
                    index += 1
            used.add(names[role].casefold())
        for index, (role, report) in enumerate(zip(COMPARISON_ROLES[:len(comparisons)], comparisons, strict=True), 1):
            candidates[role] = report
            names[role] = stem + (".comparison.html" if len(comparisons) == 1 else f".comparison-{index:02}.html")
        task = self.task
        # Persist the exact inputs before the single directory commit, so a
        # failed publication never needs to rerun recognition or a paid step.
        details = {key: str(path) for key, path in candidates.items() if path is not None}
        details["partialResult"] = partial
        if self.srt_only and deliver_project:
            # Reopen the same inventory on publication retry without rerunning
            # review or trusting a client-supplied delivery override.
            details["srtOnly"] = False
        if hashes is None:
            for path in candidates.values():
                if path is not None:
                    self._owned_file(path)
            hashes = {key: file_digest(path) for key, path in candidates.items() if path is not None}
        elif set(hashes) != {key for key, path in candidates.items() if path is not None}:
            raise TaskUnavailable("The saved publication inventory changed.")
        if any(hashes[k] != self.variant_digests.get(k) for k in self.variants):
            raise TaskUnavailable("The saved recognition variants changed.")
        details["artifactDigests"] = hashes
        if self.intermediate_ids:
            details["intermediateIds"] = sorted(self.intermediate_ids)
        task.update("publish", details=details, billing_unknown=False, resumable=True)
        result = dict(publish(self.base, task.id,
                              [Artifact(role, path, names[role], hashes[role]) for role, path in candidates.items() if path is not None],
                              partial=partial, cancel=task.cancel.is_set, begin_commit=task.begin_commit,
                              receipt_digest=receipt_digest))
        task.update("complete", state="partial" if partial else "succeeded", details=result, resumable=False)
        if not partial:
            self._discard_intermediates()
        return result

    def resume_publication(self, data: Mapping[str, object]) -> dict[str, str]:
        if not os.path.lexists(self.base):
            for key in ARTIFACT_ROLES:
                if data.get(key):
                    self._owned_file(Path(str(data[key])))
        optional = {argument: Path(str(data[key])) for argument, key in (
            ("translated", "translatedSrtPath"), ("video", "videoPath"),
        ) if data.get(key)}
        reports = [Path(str(data[key])) for key in COMPARISON_ROLES if data.get(key)]
        return self.commit(Path(str(data.get("jsonPath") or data["sourceProjectPath"])), Path(str(data.get("srtPath") or data["sourceSrtPath"])),
                           **optional, comparisons=reports, partial=bool(data.get("partialResult")),
                           hashes=data["artifactDigests"], receipt_digest=data.get("receiptDigest"))
