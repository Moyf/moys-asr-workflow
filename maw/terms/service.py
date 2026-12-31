"""Launcher 的单视频提取。只发布校验完成的本地扫描，评分不进入缓存。"""

from __future__ import annotations

import base64
import hashlib
import os
import tempfile
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from pathlib import Path
from threading import Event

from maw.ffmpeg import FfmpegTools
from maw.media import VIDEO_EXTENSIONS
from maw.postprocess_llm import LlmSettings, LlmClientError
from maw.ocr_runtime import OCR_MODEL_ID, OCR_MODEL_TYPES, ocr_model_type, run_ocr_scan_in_runtime
from maw.postprocess_ocr import OcrRegion
from maw.thumbnails import probe_video

from .aggregate import apply_ai_additions, extract_candidates
from .ai_filter import FilterCheckpoint, filter_candidates, TermAiFilterError
from .live import TermLive
from .output_lock import lock_output
from .scan import (
    OCR_JSON, ScanOptions, ScanResult, _check_cancelled, _region_payload,
    _source_identity, _video_digest, load_scan, stage_scan,
)
from .score import apply_scoring


class RescanRequired(ValueError):
    """现有缓存不可复用，只有明确要求重扫时才替换。"""


def _check_local(path: Path) -> None:
    if path.resolve() != path:
        raise ValueError("术语缓存路径不能经过链接。")


def _video_stat_identity(video: Path) -> tuple[int, int, int, int, int]:
    _check_local(video)
    details = video.stat()
    return details.st_dev, details.st_ino, details.st_size, details.st_mtime_ns, details.st_ctime_ns


@dataclass(frozen=True)
class TermEvidence:
    source_id: str
    directory: Path
    frames: dict[str, bytes]
    # A cold-restored reader must not outlive the currently published index.
    manifest: Path | None = None
    manifest_digest: bytes | None = None
    video: Path | None = None
    video_identity: tuple[int, int, int, int, int] | None = None

    def _check_current(self) -> None:
        # A verified digest on restore plus a cheap identity check per click
        # avoids hashing the whole movie again while rejecting replaced files.
        if self.video is not None and _video_stat_identity(self.video) != self.video_identity:
            raise ValueError("视频已变更，画面缓存不可用。")
        if self.manifest is not None:
            _check_local(self.manifest)
            if hashlib.sha256(self.manifest.read_bytes()).digest() != self.manifest_digest:
                raise ValueError("扫描代际已变更，画面缓存不可用。")

    def image(self, source_id: str, generation: str, name: str) -> str:
        if source_id != self.source_id or generation != self.directory.name or name not in self.frames:
            raise ValueError("画面不属于当前提取结果。")
        self._check_current()
        path = self.directory / name
        _check_local(path)
        with path.open("rb") as stream:
            data = stream.read(8 * 1024 * 1024 + 1)
        if (len(data) > 8 * 1024 * 1024 or not data.startswith(b"\xff\xd8")
                or hashlib.sha256(data).digest() != self.frames[name]):
            raise ValueError("证据帧已变更或无效。")
        self._check_current()
        return "data:image/jpeg;base64," + base64.b64encode(data).decode("ascii")


def _verify_evidence(result: ScanResult, manifest: Path, reused: bool, cancel: Event | None) -> dict[str, bytes]:
    """将识别文本和对应证据绑定到同一代，防止残缺或被替换的缓存被继续使用。"""
    directory = result.frames_dir
    _check_local(directory)
    checksum = hashlib.sha256(manifest.read_bytes())
    names = {block.get("frame") for block in result.blocks}
    if None in names:
        raise ValueError("未能保存证据帧，请检查磁盘空间后重新扫描。")
    frames = {}
    for name in sorted(names):
        _check_cancelled(cancel)
        path = directory / name
        _check_local(path)
        if not path.is_file() or not path.stat().st_size:
            raise ValueError("缺少证据帧，请重新扫描。")
        frames[name] = hashlib.sha256(path.read_bytes()).digest()
        checksum.update(frames[name])
    stamp = directory / ".term-checksum"
    _check_local(stamp)
    if reused:
        if stamp.read_bytes() != checksum.digest():
            raise ValueError("扫描记录或证据帧已变更，请重新扫描。")
    else:
        stamp.write_bytes(checksum.digest())
    return frames


def _source_id(video: Path) -> str:
    return hashlib.sha256(os.fsencode(os.path.normcase(video))).hexdigest()


def has_cached_scan(video: Path, cache_root: Path) -> bool:
    """只探测索引是否存在。读取时仍须完整校验视频和证据。"""
    try:
        video = video.expanduser().resolve()
        return (video.suffix.lower() in VIDEO_EXTENSIONS
                and (cache_root / _source_id(video) / OCR_JSON).is_file())
    except (OSError, RuntimeError, ValueError):
        return False


def restore_term_evidence(video: Path, *, cache_root: Path, source_id: str, generation: str) -> TermEvidence:
    """Recover only the exact published evidence, without scanning, scoring or creating files."""
    video = video.expanduser().resolve(strict=True)
    if video.suffix.lower() not in VIDEO_EXTENSIONS or not video.is_file() or _source_id(video) != source_id:
        raise ValueError("画面不属于当前视频。")
    directory = cache_root.parent.resolve() / cache_root.name / source_id
    manifest = directory / OCR_JSON
    for path in (directory, directory / "frames", manifest):
        _check_local(path)
    video_identity = _video_stat_identity(video)
    source = _source_identity(video)
    manifest_digest = hashlib.sha256(manifest.read_bytes()).digest()
    digest = _video_digest(video, None)
    result = load_scan(ScanOptions(None, None, None, None), video=video, source=source,
                       ocr_json_path=manifest, frames_root=directory, source_id=source_id, digest=digest)
    if result.frames_dir.name != generation:
        raise ValueError("扫描代际已变更，画面缓存不可用。")
    frames = _verify_evidence(result, manifest, True, None)
    evidence = TermEvidence(source_id, result.frames_dir, frames, manifest=manifest,
                            manifest_digest=manifest_digest, video=video, video_identity=video_identity)
    evidence._check_current()
    if _source_identity(video) != source:
        raise ValueError("读取画面期间视频已变更。")
    return evidence


def extract_video_terms(
    video: Path, *, cache_root: Path, tools: FfmpegTools | None, runtime_root: str | Path | None,
    model_id: str = OCR_MODEL_ID, region: OcrRegion = OcrRegion(), fps: float = 1.0,
    ai_settings: LlmSettings | None = None, live: TermLive | None = None,
    checkpoint: FilterCheckpoint | None = None, parallelism: int = 1,
    max_frames: int = 20000, min_score: int = 60, rescan: bool = False,
    on_status: Callable[[str, Mapping[str, int]], None] | None = None,
    cancel_event: Event | None = None,
    on_evidence: Callable[[TermEvidence], None] | None = None, cache_only: bool = False,
) -> dict[str, object]:
    _check_cancelled(cancel_event)
    video = video.expanduser().resolve()
    if video.suffix.lower() not in VIDEO_EXTENSIONS or not video.is_file():
        raise ValueError("请选择可读取的本地视频文件。")
    if type(max_frames) is not int or not 1 <= max_frames <= 20000:
        raise ValueError("采样帧上限必须是 1 到 20000 的整数。")
    if type(min_score) is not int or type(rescan) is not bool:
        raise ValueError("推荐分数或重新扫描选项无效。")
    if fps is None:
        raise ValueError("采样频率不能为空。")
    # 只读复用沿用原扫描参数，不受当前机器安装的模型或表单默认值影响。
    options = (ScanOptions(None, None, None, None) if cache_only
               else ScanOptions(fps, ocr_model_type(model_id), region, max_frames))
    source_id = _source_id(video)
    directory = cache_root.parent.resolve() / cache_root.name / source_id
    manifest = directory / OCR_JSON
    for path in (directory, directory / ".term-output.lock", directory / "frames", manifest):
        _check_local(path)
    if cache_only and (rescan or not manifest.is_file()):
        raise RescanRequired("本地缓存已失效，请重新扫描。")
    directory.mkdir(parents=True, exist_ok=True)
    with lock_output(directory), tempfile.TemporaryDirectory(dir=directory) as temp:
        stage = Path(temp)
        source = _source_identity(video)
        if on_status:
            on_status("ocr_verify_source", {})
        digest = _video_digest(video, cancel_event)
        reused = not rescan and manifest.exists()
        if cache_only and not reused:
            raise RescanRequired("本地缓存已失效，请重新扫描。")
        if reused:
            try:
                result = load_scan(options, video=video, source=source, ocr_json_path=manifest,
                                   frames_root=directory, source_id=source_id, digest=digest)
                frames = _verify_evidence(result, manifest, True, cancel_event)
            except (OSError, ValueError, TypeError, OverflowError, RecursionError) as error:
                raise RescanRequired("视频、扫描参数或证据与缓存不符，请重新扫描。") from error
        else:
            if tools is None or runtime_root is None:
                raise ValueError("扫描视频需要 OCR 和 FFmpeg。")
            info = probe_video(video, ffprobe_path=tools.ffprobe, cancel=cancel_event)
            if info is None:
                raise ValueError("没有可识别的视频画面，请检查媒体文件。")

            def scan(path: Path, *, model: str, **kwargs) -> dict[str, object]:
                if live:
                    live.scanning(stage)
                try:
                    return run_ocr_scan_in_runtime(
                        path, ffmpeg_path=tools.ffmpeg, runtime_root=runtime_root, model_id=model_id,
                        offline_only=True, on_preview=live.frame if live else None, **kwargs,
                    )
                finally:
                    if live:
                        live.scanning(None)

            result = stage_scan(
                options, video=video, source=source, stage_dir=stage, duration_ms=info.duration_ms,
                scan=scan, cancel_event=cancel_event, on_status=on_status, source_id=source_id, digest=digest,
            )
            frames = _verify_evidence(result, stage / OCR_JSON, False, cancel_event)

        _check_cancelled(cancel_event)
        if on_status:
            on_status("ocr_extract_candidates", {})
        candidates = extract_candidates(
            result.blocks, result.fps, check_cancelled=lambda: _check_cancelled(cancel_event),
        )
        scored = apply_scoring(candidates, min_score=min_score, require_exportable=False)
        _check_cancelled(cancel_event)
        if (not reused and _video_digest(video, cancel_event) != digest) or _source_identity(video) != source:
            raise ValueError("提取期间视频已变更，请重新扫描。")
        _check_cancelled(cancel_event)
        if not reused:
            # 先移动本次独立证据目录，最后原子替换索引。失败时收回尚未发布的帧。
            staged_frames = result.frames_dir
            result.publish_frames(directory)
            try:
                _check_cancelled(cancel_event)
                os.replace(stage / OCR_JSON, manifest)
            except BaseException:
                os.replace(result.frames_dir, staged_frames)
                raise
        # OCR 已独立发布。筛选失败或取消后仍可从缓存重试，无需重新抽帧。
        ai_status = "off"
        ai_error = {}
        ai_total = len(scored)
        verdicts = {}
        if ai_settings and scored:
            def progress(current: int, total: int) -> None:
                if on_status:
                    on_status("ocr_filter_terms", {"current": current, "total": total})

            additions: list[dict[str, str]] = []
            checkpoint = checkpoint or FilterCheckpoint()
            progress(0, len(scored))
            try:
                verdicts = filter_candidates(
                    scored, ai_settings, additions=additions, extract_phrases=True, parallelism=parallelism,
                    checkpoint=checkpoint, generation=f"{source_id}/{result.frames_dir.name}",
                    cancel_event=cancel_event, on_progress=progress, live=live,
                )
            except (LlmClientError, TermAiFilterError) as error:
                _check_cancelled(cancel_event)
                verdicts = checkpoint.verdicts
                ai_status = "partial" if verdicts else "failed"
                ai_error = {"category": getattr(error, "category", "protocol"),
                            "status": getattr(error, "status_code", None)}
            else:
                ai_status = "done"
            _check_cancelled(cancel_event)
            if verdicts:
                for candidate in scored:
                    if candidate["word"] not in verdicts:
                        candidate["recommended"] = False
                        continue
                    candidate["ai"] = verdicts[candidate["word"]]
                    candidate["recommended"] &= candidate["ai"]["verdict"] == "keep"
                extra = apply_ai_additions(
                    scored, additions, result.blocks, result.fps, separate_nested=True,
                    check_cancelled=lambda: _check_cancelled(cancel_event),
                )
                added = apply_scoring(extra, min_score=min_score, require_exportable=False)
                for item in added:
                    item["recommended"] = False
                scored = added + scored
        _check_cancelled(cancel_event)
        if ai_settings and _source_identity(video) != source:
            raise ValueError("筛选期间视频已变更，请重新扫描。")
        if on_evidence:
            on_evidence(TermEvidence(source_id, result.frames_dir, frames))
        return {
            "aiProcessed": len(verdicts), "aiTotal": ai_total,
            "aiStatus": ai_status, "aiError": ai_error, "sourceId": source_id, "video": video.name, "durationMs": result.duration_ms,
            "generation": result.frames_dir.name, "cacheHit": reused, "scan": result.summary,
            "modelId": next(key for key, value in OCR_MODEL_TYPES.items() if value == result.model),
            "region": _region_payload(result.region), "candidates": scored,
        }
