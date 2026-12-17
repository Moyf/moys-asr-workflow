
"""Reuse MAW's recognition/postprocess runners with a durable managed output."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, replace
import hashlib
import json
import os
from pathlib import Path
import stat

from maw.gui_workflow import TranscriptionCancelledError, TranscriptionRequest, TranscriptionResult
from maw.task_ledger import TaskRun, TaskUnavailable
from maw.task_publication import Artifact, _same_file, artifact_stem, directory_identity, file_digest, publish, result_directory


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


def plan_digest(plan: Mapping[str, object]) -> str:
    from maw.postprocess_pipeline import normalize_plan

    encoded = json.dumps(normalize_plan(plan), sort_keys=True, ensure_ascii=False, allow_nan=False)
    return hashlib.sha256(encoded.encode("utf-8")).hexdigest()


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

    @classmethod
    def create(cls, task: TaskRun, request: TranscriptionRequest):
        work = task.ledger.directory.resolve() / "work" / task.id
        work.mkdir(parents=True, mode=0o700, exist_ok=False)
        target = request.srt_path.expanduser().resolve()
        identity = directory_identity(work)
        output = cls(task, target, request.srt_only, work, result_directory(target, task.id), identity)
        media = request.media_path.resolve(strict=True)
        info = media.stat()
        details = {"mediaPath": str(media), "mediaSize": info.st_size, "mediaMtime": info.st_mtime_ns,
                   "mediaDigest": _media_digest(media, info, task.cancel),
                   "workDirectory": str(work), "outputPath": str(target), "srtOnly": request.srt_only,
                   "publishPath": str(output.base), "batchItem": task.kind == "batch-item",
                   "workIdentity": f"{identity[0]}:{identity[1]}"}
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

    def recognize(self, request, transcribe, **kwargs) -> tuple[ManagedOutput, TranscriptionResult]:
        if self.task.cancel.is_set():
            raise TranscriptionCancelledError
        self.task.update("transcribe", billing_unknown=request.provider != "local", resumable=False)
        result = transcribe(self.staged_request(request), cancel_event=self.task.cancel, managed_workspace=self.work, **kwargs)
        checkpoint = replace(self, raw=result.raw_path)
        checkpoint.save_recognition(result)
        return checkpoint, result

    def save_recognition(self, result: TranscriptionResult, *, aligned: bool = False) -> None:
        self._owned_file(result.json_path)
        self._owned_file(result.srt_path)
        details = {"sourceProjectPath": str(result.json_path), "sourceSrtPath": str(result.srt_path),
                   "sourceProjectDigest": file_digest(result.json_path), "sourceSrtDigest": file_digest(result.srt_path)}
        if self.raw is not None:
            self._owned_file(self.raw)
            details["rawPath"] = str(self.raw)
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
        return cls(task, requested, bool(data.get("srtOnly")), work, destination, identity, raw), stage, data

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

    def commit(self, project: Path, srt: Path, *, translated=None, video=None, comparison=None, partial=False,
               hashes=None, receipt_digest=None) -> dict[str, str]:
        stem = artifact_stem(self.requested)
        candidates = {"srtPath": srt, "jsonPath": project if not self.srt_only and self.include_project else None,
                      "translatedSrtPath": translated, "videoPath": video, "comparisonPath": comparison, "rawPath": self.raw}
        names = {"srtPath": stem + ".srt", "jsonPath": stem + ".mosp", "translatedSrtPath": stem + ".translated.srt",
                 "comparisonPath": stem + ".comparison.html", "videoPath": stem + ".rendered" + (video.suffix if video else ""),
                 "rawPath": stem + ".asr-response.json"}
        task = self.task
        # Persist the exact inputs before the single directory commit, so a
        # failed publication never needs to rerun recognition or a paid step.
        details = {key: str(path) for key, path in candidates.items() if path is not None}
        details["partialResult"] = partial
        if hashes is None:
            for path in candidates.values():
                if path is not None:
                    self._owned_file(path)
            hashes = {key: file_digest(path) for key, path in candidates.items() if path is not None}
        details["artifactDigests"] = hashes
        task.update("publish", details=details, billing_unknown=False, resumable=True)
        result = dict(publish(self.base, task.id,
                              [Artifact(role, path, names[role], hashes[role]) for role, path in candidates.items() if path is not None],
                              partial=partial, cancel=task.cancel.is_set, begin_commit=task.begin_commit,
                              receipt_digest=receipt_digest))
        task.update("complete", state="partial" if partial else "succeeded", details=result, resumable=False)
        return result

    def resume_publication(self, data: Mapping[str, object]) -> dict[str, str]:
        if not os.path.lexists(self.base):
            for key in ("jsonPath", "srtPath", "translatedSrtPath", "videoPath", "comparisonPath", "rawPath"):
                if data.get(key):
                    self._owned_file(Path(str(data[key])))
        optional = {argument: Path(str(data[key])) for argument, key in (
            ("translated", "translatedSrtPath"), ("video", "videoPath"), ("comparison", "comparisonPath"),
        ) if data.get(key)}
        return self.commit(Path(str(data.get("jsonPath") or data["sourceProjectPath"])), Path(str(data["srtPath"])),
                           **optional, partial=bool(data.get("partialResult")),
                           hashes=data["artifactDigests"], receipt_digest=data.get("receiptDigest"))
