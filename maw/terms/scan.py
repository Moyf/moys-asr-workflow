"""CLI 和桌面端共享的 v3 OCR 扫描、校验与暂存。"""

from __future__ import annotations

import hashlib
import json
import math
import os
import re
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from pathlib import Path
from threading import Event
from uuid import uuid4

from maw.ocr_runtime import OcrRuntimeCancelled
from maw.postprocess_ocr import OcrRegion

OCR_JSON = "ocr.json"
FRAMES_DIRNAME = "frames"
FRAME_SOURCE_MARKER = ".term-source"
CACHE_VERSION = 3


@dataclass(frozen=True)
class ScanOptions:
    fps: float | None
    model: str | None
    region: OcrRegion | None
    max_frames: int | None

    def __post_init__(self) -> None:
        if self.fps is not None:
            _valid_fps(self.fps)
        if self.max_frames is not None:
            _positive_int(self.max_frames, "max_frames")


@dataclass
class ScanResult:
    video: Path
    source: dict[str, object]
    duration_ms: int
    fps: float
    model: str
    region: OcrRegion
    summary: dict[str, object]
    blocks: list[dict[str, object]]
    frames_base: str
    frames_dir: Path
    source_id: str = ""
    digest: str | None = None

    def publish_frames(self, frames_root: Path) -> None:
        destination = frames_root / self.frames_base
        destination.parent.mkdir(parents=True, exist_ok=True)
        os.replace(self.frames_dir, destination)
        self.frames_dir = destination


def _check_cancelled(cancel_event: Event | None) -> None:
    if cancel_event is not None and cancel_event.is_set():
        raise OcrRuntimeCancelled("cancelled")


def load_scan(
    args: ScanOptions, *, video: Path, source: dict[str, object], ocr_json_path: Path,
    frames_root: Path, source_id: str = "", digest: str | None = None,
) -> ScanResult:
    ocr_payload = _load_json(ocr_json_path)
    duration_ms, fps, model, region, max_frames, scan_summary, blocks = _validated_cache(ocr_payload, source, args)
    if digest is not None and (ocr_payload.get("contentSha256") != digest or ocr_payload.get("sourceId") != source_id):
        raise ValueError("OCR 缓存内容或路径身份不匹配；请去掉 --resume 重新扫描")
    frames_base = _valid_frames_directory(ocr_payload.get("framesDirectory"))
    frames_dir = frames_root / frames_base
    if source_id:
        generation = ocr_payload.get("frameGeneration")
        if not isinstance(generation, str) or frames_base != f"{FRAMES_DIRNAME}/run-{generation}":
            raise ValueError("OCR 缓存证据目录与扫描代际不匹配；请去掉 --resume 重新扫描")
        ownership = frames_dir / FRAME_SOURCE_MARKER
        if ownership.resolve() != frames_root.resolve() / frames_base / FRAME_SOURCE_MARKER:
            raise ValueError("OCR 缓存证据目录或来源标记不能经过链接，请重新扫描")
        expected = _frame_source_marker(source_id, digest, generation)
        if not ownership.is_file() or ownership.stat().st_size != len(expected) or ownership.read_bytes() != expected:
            raise ValueError("OCR 缓存证据目录与视频来源不匹配；请去掉 --resume 重新扫描")
    return ScanResult(video, source, duration_ms, fps, model, region, scan_summary,
                      blocks, frames_base, frames_dir, source_id, digest)


def stage_scan(
    args: ScanOptions, *, video: Path, source: dict[str, object], stage_dir: Path,
    duration_ms: int, scan: Callable[..., dict[str, object]], cancel_event: Event | None,
    on_status: Callable[[str, Mapping[str, int]], None] | None = None,
    source_id: str = "", digest: str | None = None,
) -> ScanResult:
    _positive_int(duration_ms, "durationMs")
    fps = float(args.fps) if args.fps is not None else 1.0
    model = args.model or "tiny"
    region = args.region or OcrRegion()
    max_frames = args.max_frames if args.max_frames is not None else 20000
    generation = uuid4().hex
    frames_base = f"{FRAMES_DIRNAME}/run-{generation}"
    frames_dir = stage_dir / FRAMES_DIRNAME
    frames_dir.mkdir(parents=True)
    payload = scan(
        video,
        duration_ms=duration_ms,
        fps=fps,
        region=region,
        model=model,
        frames_dir=frames_dir,
        max_frames=max_frames,
        on_status=on_status,
        cancel_event=cancel_event,
    )
    _check_cancelled(cancel_event)
    blocks = _validated_blocks(payload.get("blocks"), duration_ms)
    scan_summary = {
        key: value for key, value in payload.items() if key != "blocks"
    }
    _validate_scan_summary(scan_summary, blocks, duration_ms=duration_ms, fps=fps, max_frames=max_frames)
    if _source_identity(video) != source:
        raise ValueError("扫描期间源视频已变更，请重新扫描")
    if source_id:
        (frames_dir / FRAME_SOURCE_MARKER).write_bytes(_frame_source_marker(source_id, digest, generation))
    _write_json(
        stage_dir / OCR_JSON,
        {
            "video": video.name,
            "cacheVersion": CACHE_VERSION,
            "source": source,
            **({"sourceId": source_id, "contentSha256": digest, "frameGeneration": generation}
               if digest is not None else {}),
            "durationMs": duration_ms,
            "fps": fps,
            "model": model,
            "region": _region_payload(region),
            "maxFrames": max_frames,
            "framesDirectory": frames_base,
            "scan": scan_summary,
            "blocks": blocks,
        },
    )
    return ScanResult(video, source, duration_ms, fps, model, region, scan_summary,
                      blocks, frames_base, frames_dir, source_id, digest)


def _video_digest(video: Path, cancel_event: Event | None) -> str:
    digest = hashlib.sha256()
    with video.open("rb") as stream:
        while chunk := stream.read(1024 * 1024):
            _check_cancelled(cancel_event)
            digest.update(chunk)
    return digest.hexdigest()


def _frame_source_marker(source_id: str, digest: str | None, generation: str) -> bytes:
    return f"{source_id}:{digest}:{generation}".encode("ascii")


def _write_json(path: Path, payload: Mapping[str, object]) -> None:
    text = json.dumps(payload, ensure_ascii=False, allow_nan=False) + "\n"
    temporary = path.with_name(f".{path.name}-{uuid4().hex}.tmp")
    try:
        temporary.write_text(text, encoding="utf-8", newline="\n")
        os.replace(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)


def _load_json(path: Path) -> object:
    def invalid_constant(value: str) -> None:
        raise ValueError(f"JSON 不允许非有限数值 {value}")

    payload = json.loads(path.read_text(encoding="utf-8"), parse_constant=invalid_constant)
    # 1e999 也会被 Python 解为 inf；拒绝任意深度的非有限数字。
    json.dumps(payload, allow_nan=False)
    return payload


def _positive_int(value: object, field: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value <= 0:
        raise ValueError(f"{field} 必须是正整数")
    return value


def _valid_fps(value: object) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not 0.2 <= value <= 2.0:
        raise ValueError("fps 必须在 0.2 到 2.0 之间")
    return float(value)


def _source_identity(video: Path) -> dict[str, object]:
    stat = video.stat()
    return {"name": video.name, "size": stat.st_size, "mtimeNs": stat.st_mtime_ns}


def _region_payload(region: OcrRegion) -> dict[str, object]:
    return {"mode": region.mode, "x1": region.x1, "y1": region.y1, "x2": region.x2, "y2": region.y2}


def _validated_blocks(value: object, duration_ms: int) -> list[dict[str, object]]:
    if not isinstance(value, list):
        raise ValueError("扫描缓存 blocks 必须是数组，请重新扫描")
    for block in value:
        if not isinstance(block, dict) or not isinstance(block.get("text"), str):
            raise ValueError("扫描缓存中存在无效文字块，请重新扫描")
        t_ms = block.get("tMs")
        if isinstance(t_ms, bool) or not isinstance(t_ms, int) or not 0 <= t_ms < duration_ms:
            raise ValueError("扫描缓存 tMs 必须为视频时长内的整数毫秒，请重新扫描")
        confidence = block.get("score")
        if isinstance(confidence, bool) or not isinstance(confidence, (int, float)) or not 0 <= confidence <= 1:
            raise ValueError("扫描缓存 score 必须在 0 到 1 之间，请重新扫描")
        box = block.get("box")
        if not isinstance(box, list) or len(box) != 4 or any(
            isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v) for v in box
        ):
            raise ValueError("扫描缓存 box 必须是四个有限数值，请重新扫描")
        frame = block.get("frame")
        if frame is not None and (not isinstance(frame, str) or not re.fullmatch(r"frame-\d+\.jpg", frame)):
            raise ValueError("扫描缓存 frame 必须是本地证据帧文件名，请重新扫描")
    return value


def _validate_scan_summary(
    summary: Mapping[str, object], blocks: list[dict[str, object]], *, duration_ms: int, fps: float, max_frames: int,
) -> None:
    json.dumps(summary, allow_nan=False)
    for field in ("framesTotal", "framesScanned", "framesFailed", "framesSkippedDuplicate", "framesPlanned", "blocksTotal", "blocksRecognized", "sampledThroughMs", "durationMs"):
        value = summary.get(field)
        if isinstance(value, bool) or not isinstance(value, int) or value < 0:
            raise ValueError(f"扫描缓存 {field} 必须为非负整数且不可缺失")
    if summary["framesScanned"] <= 0:
        raise ValueError("OCR 扫描没有成功识别任何帧，请检查扫描错误后重新扫描")
    if not isinstance(summary.get("truncated"), bool):
        raise ValueError("扫描缓存 truncated 必须为布尔值")
    if _valid_fps(summary.get("fps")) != fps or summary["durationMs"] != duration_ms:
        raise ValueError("OCR 扫描汇总与外层 fps/durationMs 不一致")
    total = summary["framesTotal"]
    planned = summary["framesPlanned"]
    step_ms = 1000.0 / fps
    expected_planned = max(0, math.ceil(duration_ms / step_ms))
    while expected_planned and int(round((expected_planned - 1) * step_ms)) >= duration_ms:
        expected_planned -= 1
    while int(round(expected_planned * step_ms)) < duration_ms:
        expected_planned += 1
    if total != summary["framesScanned"] + summary["framesSkippedDuplicate"] + summary["framesFailed"]:
        raise ValueError("OCR 帧计数不一致：total 必须等于 scanned + reused + failed")
    if planned != expected_planned or total != min(planned, max_frames) or summary["truncated"] != (planned > total):
        raise ValueError("OCR 采样计划或截断标记与时长/fps/maxFrames 不一致")
    sampled = summary["sampledThroughMs"]
    if not 0 <= sampled < duration_ms or sampled != int(round((total - 1) * step_ms)):
        raise ValueError("OCR sampledThroughMs 不是本轮最后采样时间点")
    if any(block["tMs"] > sampled for block in blocks):
        raise ValueError("OCR 识别块晚于最后采样时间点")
    if summary["blocksTotal"] != len(blocks) or summary["blocksRecognized"] > len(blocks):
        raise ValueError("OCR 文字块计数与实际输出不一致")
    if summary["framesSkippedDuplicate"] == 0 and summary["blocksRecognized"] != len(blocks):
        raise ValueError("OCR 无复用帧时 recognized 必须等于 emitted blocks")


def _valid_frames_directory(value: object) -> str:
    if not isinstance(value, str) or not re.fullmatch(r"frames/run-[0-9a-f]{32}", value):
        raise ValueError("OCR 缓存缺少安全的独立证据目录，请重新扫描")
    return value


def _validated_cache(
    payload: object, source: Mapping[str, object], args: ScanOptions,
) -> tuple[int, float, str, OcrRegion, int, dict[str, object], list[dict[str, object]]]:
    if not isinstance(payload, dict):
        raise ValueError("ocr.json 必须是对象，请重新扫描")
    json.dumps(payload, allow_nan=False)
    if payload.get("cacheVersion") != CACHE_VERSION or not isinstance(payload.get("source"), dict) or not isinstance(payload.get("region"), dict):
        raise ValueError("旧版 OCR 缓存缺少当前 source/region/独立证据目录契约；请去掉 --resume 重新扫描")
    stored_source = payload["source"]
    if set(stored_source) != {"name", "size", "mtimeNs"} or not isinstance(stored_source["name"], str) or any(
        isinstance(stored_source[k], bool) or not isinstance(stored_source[k], int) or stored_source[k] < 0 for k in ("size", "mtimeNs")
    ):
        raise ValueError("OCR 缓存 source 元数据无效，请重新扫描")
    if payload["source"] != source or payload.get("video") != source["name"]:
        raise ValueError("OCR 缓存与源视频身份不匹配（文件名、大小或修改时间不同）；请重新扫描")
    duration_ms = _positive_int(payload.get("durationMs"), "缓存 durationMs")
    fps = _valid_fps(payload.get("fps"))
    model = payload.get("model")
    if model not in {"tiny", "small"}:
        raise ValueError("OCR 缓存 model 无效，请重新扫描")
    stored_region = payload["region"]
    if set(stored_region) != {"mode", "x1", "y1", "x2", "y2"} or any(
        isinstance(stored_region[k], bool) or not isinstance(stored_region[k], (int, float)) for k in ("x1", "y1", "x2", "y2")
    ):
        raise ValueError("OCR 缓存 region 元数据不完整，请重新扫描")
    region = OcrRegion(**stored_region)
    if _region_payload(region) != stored_region or (region.mode == "full" and region != OcrRegion()):
        raise ValueError("OCR 缓存 region 不是规范坐标，请重新扫描")
    max_frames = _positive_int(payload.get("maxFrames"), "缓存 maxFrames")
    explicit = {
        "fps": (args.fps, fps), "model": (args.model, model),
        "region": (_region_payload(args.region) if args.region is not None else None, stored_region),
        "max-frames": (args.max_frames, max_frames),
    }
    for field, (requested, stored) in explicit.items():
        if requested is not None and requested != stored:
            raise ValueError(f"--resume 的 --{field} 与缓存冲突；复用不会重新扫描，请去掉 --resume 重跑")
    summary = payload.get("scan")
    if not isinstance(summary, dict):
        raise ValueError("OCR 缓存 scan 必须是对象，请重新扫描")
    blocks = _validated_blocks(payload.get("blocks"), duration_ms)
    _validate_scan_summary(summary, blocks, duration_ms=duration_ms, fps=fps, max_frames=max_frames)
    _valid_frames_directory(payload.get("framesDirectory"))
    return duration_ms, fps, model, region, max_frames, summary, blocks
