"""Sequential batch transcription for the Launcher bridge."""

from __future__ import annotations

import json
import os
import tempfile
import time
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, replace
from pathlib import Path
from threading import Event

from maw.asr_errors import asr_error_code, redact_asr_text
from maw.file_errors import file_error_code
from maw.app_paths import default_env_path
from maw.ffmpeg import media_duration_seconds
from maw.gui_workflow import (
    MissingOutputError,
    TranscriptionCancelledError,
    TranscriptionProcessError,
    TranscriptionRequest,
    TranscriptionResult,
    build_output_paths,
    run_transcription,
)
from maw.local_runtime import LocalRuntimeCancelled
from maw.output_naming import format_elapsed
from maw.postprocess_io import ARTIFACT_PAIR_PARTIAL_PUBLISH
from maw.timestamp_alignment import TimestampAlignmentCancelled
from maw.postprocess_pipeline import (
    _REVIEW_STEPS, PipelineResult, PostprocessCancelled, PostprocessPipelineError, enabled_steps, review_requires_project,
)
from maw.task_publication import PublicationCancelled


@dataclass(frozen=True, slots=True)
class BatchItem:
    item_id: str
    request: TranscriptionRequest | None
    preflight_error: str = ""
    preflight_code: str = ""


BatchEvent = Callable[[Mapping[str, object]], None]
TranscribeRunner = Callable[..., TranscriptionResult]
PostprocessRunner = Callable[..., object]


def manifest_payload(items: Sequence[BatchItem], settings: Mapping[str, object]) -> dict[str, object]:
    """Return a persisted batch manifest without credentials or secret fields."""
    return {
        "version": 1,
        "settings": _without_secrets(settings),
        "items": [
            {
                "id": item.item_id,
                "mediaPath": str(item.request.media_path) if item.request else "",
                "srtPath": str(item.request.srt_path) if item.request else "",
                "status": "pending",
            }
            for item in items
        ],
    }


def run_batch(
    items: Sequence[BatchItem],
    *,
    settings: Mapping[str, object],
    manifest_path: Path,
    cancel_event: Event,
    on_event: BatchEvent | None = None,
    stage_for_line: Callable[[str, str], str] | None = None,
    transcribe: TranscribeRunner = run_transcription,
    align: Callable[[TranscriptionRequest, TranscriptionResult, Event], TranscriptionResult] | None = None,
    postprocess: PostprocessRunner | None = None,
    env_path: Path | None = None,
    ffmpeg_path: Path | None = None,
    ocr_runtime_root: Path | None = None,
    task=None,
) -> dict[str, object]:
    """Run items FIFO, never overlapping workers, and isolate item failures."""
    # Managed tasks use the private ledger during the run. Publish the batch
    # completion manifest once; never replace a user's selected existing file.
    manifest = manifest_payload(items, settings if task is None else {})
    manifest_target = manifest_path if task is None else None
    if postprocess is None:
        from maw.postprocess_pipeline import run_postprocess_pipeline

        postprocess = run_postprocess_pipeline
    if task is None:
        _write_manifest(manifest_path, manifest)
    else:
        if os.path.lexists(manifest_path):
            raise FileExistsError("The batch completion manifest already exists.")
        task.update("items", details={"total": len(items)})
        manifest["taskId"] = task.id
    _emit(on_event, {"type": "batch_started", "total": len(items), **({"manifestPath": str(manifest_path)} if task is None else {})})
    outcomes: list[dict[str, object]] = []
    counts = dict.fromkeys(("done", "partial", "failed", "cancelled"), 0)
    reserved: set[Path] = set()

    def record(index, outcome):
        outcomes.append(outcome)
        counts[outcome["status"]] += 1
        # Provider diagnostics belong only to the live UI, including when
        # outcome fields are projected into the per-item manifest rows.
        stored = outcome if task is None else {key: value for key, value in outcome.items() if key != "error"}
        _update_manifest(manifest, index, stored, manifest_target)
        if task is not None:
            task.update("items", details=counts)
        # Terminal events carry a child task ID. Also identify the run that owns the queue row.
        _emit(on_event, {"type": "batch_item", **outcome, **({"batchTaskId": task.id} if task is not None else {})})

    for index, item in enumerate(items):
        child = task.child() if task is not None else None
        if child is not None:
            child.update("items", details={"index": index, "mediaPath": str(item.request.media_path) if item.request else ""})
        if item.preflight_error or item.request is None:
            outcome = {
                "id": item.item_id,
                "status": "failed",
                "index": index,
                "code": item.preflight_code or "batch_item_invalid",
                "error": item.preflight_error or "Batch item is invalid.",
            }
            if child is not None:
                child.finish_if_active("failed")
                outcome["taskId"] = child.id
            record(index, outcome)
            continue
        if cancel_event.is_set():
            outcome = {"id": item.item_id, "status": "cancelled", "index": index}
            if child is not None:
                child.finish_if_active("cancelled")
                outcome["taskId"] = child.id
            record(index, outcome)
            continue
        _emit(on_event, {"type": "batch_item", "id": item.item_id, "index": index, "status": "running"})
        reviewing = False
        pipeline_result = None
        aligning = False
        try:
            request = replace(item.request, srt_path=_batch_unique_output_path(item.request.srt_path, reserved, item.request.media_path))
            reserved.update(batch_artifact_paths(request.srt_path, item.request.media_path))
            item_t0 = time.perf_counter()
            sanitized_plan = _batch_postprocess_plan(request.postprocess_plan or {})
            active = enabled_steps(sanitized_plan)
            moss = request.engine.strip().casefold() == "moss"
            # Plain SRT only contains cue times. Keep progress and the saved plan
            # consistent with the steps that will actually run.
            request = replace(request, postprocess_plan=sanitized_plan if active else None,
                              alignment_model="" if moss and request.srt_only and not active else request.alignment_model)
            managed = None
            progress = {}
            if stage_for_line is not None and on_event is not None:
                progress["on_event"] = _item_progress(on_event, item.item_id, index, request, stage_for_line)
            if child is not None:
                from maw.launcher_task_workflow import ManagedOutput

                managed = ManagedOutput.create(child, request)
                managed, result = managed.recognize(request, transcribe, **progress)
            else:
                result = transcribe(request, cancel_event=cancel_event, **progress)
            if moss and request.alignment_model:
                aligning = True
                if align is None:
                    raise ValueError("批量 MOSS 缺少字词对齐入口。")
                if cancel_event.is_set():
                    raise TranscriptionCancelledError()
                if progress:
                    _emit(on_event, {"type": "batch_item_stage", "id": item.item_id, "index": index, "stage": "align"})
                if managed is not None:
                    result = managed.align_saved(request, result, align)
                else:
                    result = align(request, result, cancel_event)
                    if cancel_event.is_set():
                        raise TranscriptionCancelledError()
                aligning = False
            transcription_elapsed = time.perf_counter() - item_t0
            if active:
                if progress:
                    _emit(on_event, {"type": "batch_item_stage", "id": item.item_id, "index": index, "stage": "post"})
                reviewing = sanitized_plan.get("manualReview") is True and any(
                    step["id"] in _REVIEW_STEPS for step in active
                )
                pipeline_result = postprocess(
                    sanitized_plan,
                    media_path=request.media_path,
                    project_path=result.json_path,
                    srt_path=result.srt_path,
                    env_path=env_path or default_env_path(),
                    ffmpeg_path=ffmpeg_path,
                    ocr_runtime_root=ocr_runtime_root,
                    cancel_event=cancel_event,
                    llm_settings=request.postprocess_llm_settings,
                    on_event=lambda event: _emit_item_log(on_event, item, index, event),
                    **({"managed": managed} if managed is not None else {}),
                )
            final_srt = getattr(pipeline_result, "srt_path", result.srt_path)
            final_json: Path | None = getattr(pipeline_result, "project_path", result.json_path)
            final_html: Path | None = getattr(pipeline_result, "html_path", result.html_path)
            final_video: Path | None = getattr(pipeline_result, "media_path", None)
            item_total_elapsed = time.perf_counter() - item_t0
            _emit_item_timing(
                on_event, item, index,
                total_elapsed=item_total_elapsed,
                transcription_elapsed=transcription_elapsed,
                postprocess_elapsed=(item_total_elapsed - transcription_elapsed) if pipeline_result is not None else None,
                media_duration=media_duration_seconds(request.media_path, ffprobe_path=ffmpeg_path),
            )
            if managed is not None:
                if pipeline_result is None:
                    managed.commit(result.json_path, result.srt_path)
                delivery = child.ledger.snapshot(child.id)
                outcome = {
                    "id": item.item_id, "taskId": child.id, "index": index,
                    "status": "partial" if delivery["state"] == "partial" else "done",
                    **delivery["result"],
                }
            elif request.srt_only:
                if final_json is not None and not (reviewing and review_requires_project(result.json_path, final_json)):
                    final_json.unlink(missing_ok=True)
                    final_json = None
                if final_html:
                    Path(final_html).unlink(missing_ok=True)
                final_html = None
            if managed is None:
                outcome = {
                    "id": item.item_id,
                    "status": "done",
                    "index": index,
                    "srtPath": str(final_srt),
                    "jsonPath": str(final_json or ""),
                    "htmlPath": str(final_html or ""),
                    "videoPath": str(final_video or ""),
                }
            skipped = list(pipeline_result.skipped_steps) if isinstance(pipeline_result, PipelineResult) else []
            fallback = pipeline_result.fallback_batches if isinstance(pipeline_result, PipelineResult) else 0
            if isinstance(pipeline_result, PipelineResult) and pipeline_result.resegment_summary:
                outcome["resegmentSummary"] = pipeline_result.resegment_summary
            review = isinstance(pipeline_result, PipelineResult) and pipeline_result.proofread_review
            if skipped or fallback or review:
                outcome.update(postprocessStatus="partial", skippedSteps=skipped, fallbackBatches=fallback)
                detail = f"跳过步骤 {', '.join(skipped)}" if skipped else ""
                if fallback:
                    detail += f" 断句 {fallback} 批改用本地规则"
                if review:
                    directory = pipeline_result.run_directory
                    outcome["reviewRequired"] = True
                    if child is None:
                        outcome["postprocessRunDirectory"] = str(directory)
                        location = f"{directory.parent.name}/{directory.name}"
                    else:
                        location = f"launcher-tasks-v1/work/{child.id}/postprocess"
                    detail += f" 校对需人工核查，带标记的工程已保留在 {location}"
                _emit_item_log(on_event, item, index, {"message": f"[后处理] 部分完成，{detail.strip()}，请复核。"})
        except (TranscriptionCancelledError, LocalRuntimeCancelled, TimestampAlignmentCancelled, PostprocessCancelled, PublicationCancelled):
            outcome = {"id": item.item_id, "status": "cancelled", "index": index}
            cancel_event.set()
        except (
            MissingOutputError,
            OSError,
            PostprocessPipelineError,
            RuntimeError,
            TranscriptionProcessError,
            ValueError,
        ) as error:
            if reviewing and pipeline_result is None and (
                isinstance(error, ValueError)
                or isinstance(error, PostprocessPipelineError) and error.failed_step in _REVIEW_STEPS
            ):
                # Do not start a new recognition after an unapproved review.
                cancel_event.set()
            if aligning:
                if ARTIFACT_PAIR_PARTIAL_PUBLISH in str(error):
                    code = "alignment_workspace_incomplete" if child is not None else "alignment_output_incomplete"
                else:
                    code = file_error_code(error) or "alignment_failed"
            elif isinstance(error, PostprocessPipelineError):
                code = file_error_code(error) or "postprocess_failed"
            else:
                code = file_error_code(error) or asr_error_code(error, provider=item.request.provider) or "transcription_failed"
            outcome = {
                "id": item.item_id,
                "status": "failed",
                "index": index,
                "code": code,
                "error": "" if code == "alignment_workspace_incomplete" else redact_asr_text(error, item.request.api_key),
            }
        if child is not None:
            if outcome["status"] not in {"done", "partial"}:
                child.finish_if_active(str(outcome["status"]))
            outcome["taskId"] = child.id
        record(index, outcome)
        if outcome["status"] == "cancelled":
            for remaining_index in range(index + 1, len(items)):
                remaining = items[remaining_index]
                remaining_outcome = {"id": remaining.item_id, "status": "cancelled", "index": remaining_index}
                if task is not None:
                    pending = task.child()
                    pending.update("items", state="cancelled", details={"index": remaining_index,
                                   "mediaPath": str(remaining.request.media_path) if remaining.request else ""})
                    remaining_outcome["taskId"] = pending.id
                record(remaining_index, remaining_outcome)
            break
    status = "cancelled" if cancel_event.is_set() else "done"
    if any(outcome.get("postprocessStatus") == "partial" for outcome in outcomes):
        manifest["postprocessStatus"] = "partial"
    if task is not None:
        status = ("cancelled" if counts["cancelled"]
                  else "partial" if counts["partial"] or (counts["failed"] and counts["done"])
                  else "failed" if counts["failed"] else "done")
    manifest["status"] = status
    manifest["outcomes"] = (
        [{key: value for key, value in outcome.items() if key != "error"} for outcome in outcomes]
        if task is not None else outcomes
    )
    if task is None:
        _write_manifest(manifest_path, manifest)
    else:
        from maw.task_batch_receipt import publish_batch_intent, save_batch_intent

        prepared = False
        try:
            intent = save_batch_intent(task, manifest_path, manifest, counts)
            prepared = True
            publish_batch_intent(task, intent)
        except (OSError, ValueError):
            status = "partial" if counts["done"] or counts["partial"] else ("cancelled" if status == "cancelled" else "failed")
            task.update("batch-publish" if prepared else "items", state=status, resumable=prepared, details=counts)
            _emit(on_event, {"type": "batch_done", "status": status, "outcomes": outcomes,
                             "code": "background_batch_manifest_failed", "manifestPath": ""})
            return {"status": status, "manifestPath": "", "outcomes": outcomes}
        task.update("complete", state="succeeded" if status == "done" else status,
                    details={"manifestPath": str(manifest_path), **counts}, resumable=False)
    summary = {"status": status, "manifestPath": str(manifest_path), "outcomes": outcomes}
    if "postprocessStatus" in manifest:
        summary["postprocessStatus"] = manifest["postprocessStatus"]
    _emit(on_event, {"type": "batch_done", **summary})
    return summary


def _batch_postprocess_plan(plan: Mapping[str, object]) -> dict[str, object]:
    """Batch V1 deliberately skips manuscript matching for every item."""
    steps = plan.get("steps")
    if not isinstance(steps, Sequence) or isinstance(steps, (str, bytes)):
        return dict(plan)
    return {
        **dict(plan),
        "steps": [
            {**dict(step), "enabled": False} if isinstance(step, Mapping) and str(step.get("id") or "") == "match" else step
            for step in steps
        ],
    }


def batch_artifact_paths(path: Path, media_path: Path | None = None) -> set[Path]:
    srt = Path(path)
    return {srt, srt.with_suffix(".mosp"), build_output_paths(srt, media_path).html}


def _batch_unique_output_path(path: Path, reserved: set[Path], media_path: Path | None = None) -> Path:
    candidate = path
    counter = 1
    while True:
        paths = batch_artifact_paths(candidate, media_path)
        if paths.isdisjoint(reserved) and not any(item.exists() for item in paths):
            return candidate
        candidate = path.with_name(f"{path.stem}-{counter}{path.suffix}")
        counter += 1


def _update_manifest(manifest: dict[str, object], index: int, outcome: Mapping[str, object], path: Path | None) -> None:
    raw_items = manifest["items"]
    assert isinstance(raw_items, list)
    raw_items[index] = {**raw_items[index], **dict(outcome)}
    if path is not None:
        _write_manifest(path, manifest)


def _write_manifest(path: Path, manifest: Mapping[str, object]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    descriptor, temporary_name = tempfile.mkstemp(prefix=f".{path.name}.", suffix=".tmp", dir=path.parent)
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8", newline="\n") as handle:
            json.dump(manifest, handle, ensure_ascii=False, indent=2)
            handle.write("\n")
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary_name, path)
    finally:
        Path(temporary_name).unlink(missing_ok=True)


def _emit(on_event: BatchEvent | None, event: Mapping[str, object]) -> None:
    if on_event is not None:
        on_event(event)


def _item_progress(
    emit: BatchEvent,
    item_id: str,
    index: int,
    request: TranscriptionRequest,
    stage_for_line: Callable[[str, str], str],
) -> Callable[[str], None]:
    """Forward the same named milestones as single transcription, never raw process output."""
    event = {"type": "batch_item_stage", "id": item_id, "index": index}
    align = ""
    if request.alignment_model:
        align = "after_write" if str(request.engine or "").strip().casefold() == "moss" else "before_cache"
    emit({**event, "stage": "prepare", "local": request.provider == "local", "align": align,
          "srtOnly": request.srt_only, "omitSrt": request.omit_srt, "postprocess": bool(request.postprocess_plan)})
    previous = "prepare"

    def report(line: str) -> None:
        nonlocal previous
        stage = stage_for_line(line, request.provider)
        if stage and stage != previous:
            previous = stage
            emit({**event, "stage": stage})

    return report


def _emit_item_log(on_event: BatchEvent | None, item: BatchItem, index: int, event: Mapping[str, object]) -> None:
    step = event.get("step")
    message = str(event.get("message") or event.get("detail") or step or "").strip()
    if event.get("stage") == "step_skipped":
        message = f"[后处理] {step} 失败，已跳过并沿用上一步结果，详见失败记录。"
    elif step == "resegment":
        position = f"{event.get('current')}/{event.get('total')}"
        if event.get("stage") == "step_start":
            message = "[重新断句] 开始"
        elif event.get("stage") == "step_done":
            stats = event.get("boundaryStats") or {}
            message = (f"[重新断句] 共 {stats.get('totalBatches', 0)} 批，调用 {stats.get('requests', 0)} 次，"
                       f"本地处理 {stats.get('localBatches', 0)} 批，复用 {stats.get('restoredBatches', 0)} 批，"
                       f"回退本地 {stats.get('fallbackBatches', 0)} 批。")
        elif event.get("fallback"):
            reason = "网络请求失败" if event.get("network") else "断点校验失败"
            if event.get("stopped"):
                reason = "已停止新请求"
            message = f"[重新断句] {position} {reason}，改用本地规则，待复核。"
        elif event.get("wait"):
            message = f"[重新断句] {position} 网络异常，{event['wait']} 秒后重试。"
        elif event.get("attempt"):
            message = f"[重新断句] {position} 第 {event['attempt']} 次尝试"
        else:
            return
    if message:
        _emit(on_event, {"type": "batch_item_log", "id": item.item_id, "index": index, "message": message})


def _emit_item_timing(
    on_event: BatchEvent | None,
    item: BatchItem,
    index: int,
    *,
    total_elapsed: float,
    transcription_elapsed: float,
    postprocess_elapsed: float | None,
    media_duration: float | None,
) -> None:
    """批量单条目的端到端耗时汇总，进 Launcher 批量日志。"""
    parts = [f"转写 {format_elapsed(transcription_elapsed)}"]
    if postprocess_elapsed is not None:
        parts.append(f"后处理 {format_elapsed(postprocess_elapsed)}")
    _emit_item_log(on_event, item, index, {"message": f"[计时] 该条目全程总用时: {format_elapsed(total_elapsed)}"})
    _emit_item_log(on_event, item, index, {"message": f"[计时] 耗时汇总: {' / '.join(parts)}"})
    if media_duration is not None and media_duration > 0 and total_elapsed > 0:
        _emit_item_log(
            on_event, item, index,
            {"message": f"[计时] 全程耗时为媒体时长的 {total_elapsed / media_duration:.2f} 倍"},
        )


def _without_secrets(value: object) -> object:
    if isinstance(value, Mapping):
        return {
            str(key): _without_secrets(item)
            for key, item in value.items()
            if not any(token in str(key).casefold() for token in ("key", "secret", "token", "password"))
        }
    if isinstance(value, Sequence) and not isinstance(value, (str, bytes)):
        return [_without_secrets(item) for item in value]
    return value
