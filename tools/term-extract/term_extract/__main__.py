"""term-extract CLI：视频 → OCR → 聚合评分 → AI 筛选 → HTML 确认页。

用法见 README；规格见 SPEC。测试可通过 provider / duration_prober 注入假件。
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import re
import shutil
import sys
import tempfile
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from datetime import datetime
from importlib.util import find_spec
from pathlib import Path
from threading import Event
from uuid import uuid4

from maw.asr.common import get_duration_sec
from maw.ffmpeg import resolve_ffmpeg_tool
from maw.postprocess_ocr import OcrRegion
from maw.postprocess_llm import LlmClientError, LlmSettings, _sanitize_error_text
from maw.ocr_runtime import OcrRuntimeCancelled

if __package__ in (None, ""):  # 直接执行 python term_extract/__main__.py 时补路径
    _tool_dir = str(Path(__file__).resolve().parents[1])
    _repo_root = str(Path(__file__).resolve().parents[3])
    for _path in (_repo_root, _tool_dir):
        if _path not in sys.path:
            sys.path.insert(0, _path)
    from term_extract import aggregate, ai_filter, export, phonetic_review, provider, report, score
    from term_extract.output_lock import lock_output
else:
    from . import aggregate, ai_filter, export, phonetic_review, provider, report, score
    from .output_lock import lock_output

REPO_ROOT = Path(__file__).resolve().parents[3]
DEFAULT_MIN_SCORE = 60
OCR_JSON = "ocr.json"
FRAMES_DIRNAME = "frames"
FRAME_SOURCE_MARKER = ".term-source"
BATCH_CACHE_DIRNAME = "ocr-sources"
CACHE_VERSION = 3
PUBLICATION_MARKER = ".term-publication.json"

DurationProber = Callable[[Path], int]


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="term-extract",
        description="从视频画面提取游戏术语候选，生成热词确认页（独立工具，规格见 SPEC.md）",
    )
    parser.add_argument("video", help="输入视频路径")
    parser.add_argument("--video", action="append", default=[], dest="extra_videos", metavar="PATH",
                        help="追加一个视频（可重复）；多视频须指定 --out")
    parser.add_argument("--fps", type=float, default=None, help="采样密度（0.2–2.0，默认 1），resume 沿用缓存")
    parser.add_argument("--model", choices=("tiny", "small"), default=None, help="PP-OCRv6 模型档位（默认 tiny），resume 沿用缓存")
    parser.add_argument(
        "--region",
        nargs="+",
        metavar=("MODE", "X1"),
        default=None,
        help="画面区域：full | bottom30 | custom x1 y1 x2 y2（0–1 归一化）",
    )
    parser.add_argument("--min-score", type=int, default=DEFAULT_MIN_SCORE, help="推荐分数线（默认 60）")
    parser.add_argument("--ocr", choices=("runtime", "local"), default="runtime", help="OCR 执行模式")
    ai_mode = parser.add_mutually_exclusive_group()
    ai_mode.add_argument(
        "--no-ai",
        action="store_true",
        help="跳过 AI 筛选（仅开发调试；推荐项将只依赖规则评分，未经语义判断）",
    )
    ai_mode.add_argument(
        "--phonetic-review", action="store_true",
        help="实验：追加 AI 同音复核建议（需 term-phonetic 依赖，每批至少 2 个词）",
    )
    parser.add_argument("--out", default="", help="产物目录（默认视频旁 <视频名>.termextract/）")
    parser.add_argument("--resume", action="store_true", help="复用已有的逐视频 OCR 缓存，只扫描无缓存的视频")
    parser.add_argument(
        "--weight-by-score",
        action="store_true",
        help="导出时按分数带映射权重（≥80→5、70–79→4、60–69→3）",
    )
    parser.add_argument("--max-frames", type=int, default=None, help="采样帧数安全上限（正整数，默认 20000）")
    parser.add_argument("--llm-preset", default="", help=f"LLM 预设：{'/'.join(ai_filter.available_presets())}")
    parser.add_argument("--llm-base-url", default="", help="自定义 LLM base_url（覆盖预设）")
    parser.add_argument("--llm-model", default="", help="自定义 LLM 模型（覆盖预设）")
    parser.add_argument("--llm-api-key", default="", help="API Key（默认读环境变量 MAW_TERMS_LLM_API_KEY）")
    parser.add_argument(
        "--ai-batch-size", type=_parse_ai_batch_size, default=ai_filter.AI_BATCH_SIZE,
        help=f"AI 每请求最多候选词数（1–{ai_filter.AI_MAX_BATCH_SIZE}，默认 %(default)s）",
    )
    return parser


def _parse_ai_batch_size(value: str) -> int:
    try:
        return ai_filter.validate_batch_size(int(value))
    except ValueError as error:
        raise argparse.ArgumentTypeError(f"候选数必须是 1–{ai_filter.AI_MAX_BATCH_SIZE} 的整数") from error


def parse_region(values: list[str]) -> OcrRegion:
    if not values:
        raise ValueError("--region 需要区域模式")
    mode = values[0]
    if mode == "custom":
        if len(values) != 5:
            raise ValueError("--region custom 需要 x1 y1 x2 y2 四个 0–1 数值")
        try:
            x1, y1, x2, y2 = (float(value) for value in values[1:])
        except ValueError as error:
            raise ValueError("--region custom 的坐标必须是数字") from error
        return OcrRegion(mode="custom", x1=x1, y1=y1, x2=x2, y2=y2)
    if len(values) != 1 or mode not in {"full", "bottom30"}:
        raise ValueError("--region 只支持 full、bottom30 或 custom x1 y1 x2 y2")
    return OcrRegion(mode=mode)


def default_output_dir(video: Path) -> Path:
    return video.parent / f"{video.stem}.termextract"


def probe_duration_ms(video: Path) -> int:
    ffprobe = resolve_ffmpeg_tool("ffprobe", configured_path=None)
    return int(get_duration_sec(str(video), ffprobe_path=ffprobe) * 1000)


def run_pipeline(
    args: argparse.Namespace,
    *,
    scan_provider: provider.RuntimeScanProvider | provider.LocalScanProvider | None = None,
    duration_prober: DurationProber | None = None,
    cancel_event: Event | None = None,
) -> int:
    try:
        return _run_pipeline(args, scan_provider=scan_provider, duration_prober=duration_prober, cancel_event=cancel_event)
    except (KeyboardInterrupt, OcrRuntimeCancelled):
        print("\n[中断] 操作已取消；--resume 只复用已完成的 OCR 缓存。", file=sys.stderr)
        return 130
    except Exception as error:  # noqa: BLE001 - CLI 失败以友好诊断返回非零码
        print(f"[错误] {_safe_error(error)}", file=sys.stderr)
        return 1


def _run_pipeline(
    args: argparse.Namespace,
    *,
    scan_provider: provider.RuntimeScanProvider | provider.LocalScanProvider | None,
    duration_prober: DurationProber | None,
    cancel_event: Event | None,
) -> int:
    if args.phonetic_review:
        if args.ai_batch_size < 2:
            raise ValueError("--phonetic-review 要求 --ai-batch-size 至少为 2")
        if find_spec("pypinyin") is None:
            raise ValueError("同音复核缺少 pypinyin；请运行 uv sync --group term-phonetic（保留所需的 --group ocr 等选项）")
    extra_videos = getattr(args, "extra_videos", [])
    batch = bool(extra_videos)
    if batch and not args.out:
        raise ValueError("多视频模式须指定单独的 --out 目录")
    videos = [Path(path).expanduser().resolve() for path in (args.video, *extra_videos)]
    for video in videos:
        if not video.is_file():
            raise ValueError(f"找不到视频：{video.name}")
    out_dir = Path(args.out).expanduser().resolve() if args.out else default_output_dir(videos[0])
    out_dir.mkdir(parents=True, exist_ok=True)
    with lock_output(out_dir):
        _recover_publication(out_dir)
        if (batch and (out_dir / OCR_JSON).exists()
                or not batch and (out_dir / BATCH_CACHE_DIRNAME).exists()):
            raise ValueError("单视频和多视频不能共用 --out 目录")
        stage = tempfile.TemporaryDirectory(prefix=".term-staging-", dir=out_dir)
        try:
            return _run_staged_pipeline(
                args, videos=videos, batch=batch, out_dir=out_dir, stage_dir=Path(stage.name),
                scan_provider=scan_provider, duration_prober=duration_prober, cancel_event=cancel_event,
            )
        finally:
            if (out_dir / PUBLICATION_MARKER).exists():
                # 恢复本身失败时保留恢复所需备份；不可被临时目录析构吞掉。
                stage._finalizer.detach()
            else:
                stage.cleanup()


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


def _scan_source(
    args: argparse.Namespace, *, video: Path, source: dict[str, object],
    cache_dir: Path, stage_dir: Path, frames_root: Path, source_id: str = "", digest: str | None = None,
    scan_provider: provider.RuntimeScanProvider | provider.LocalScanProvider | None,
    duration_prober: DurationProber | None, cancel_event: Event | None,
) -> ScanResult:
    fps = _valid_fps(args.fps if args.fps is not None else 1.0)
    model = args.model or "tiny"
    region = parse_region(list(args.region or ["full"]))
    max_frames = _positive_int(args.max_frames if args.max_frames is not None else 20000, "max_frames")
    ocr_json_path = cache_dir / OCR_JSON
    if args.resume and ocr_json_path.is_file():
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
            expected = _frame_source_marker(source_id, digest, generation)
            if not ownership.is_file() or ownership.stat().st_size != len(expected) or ownership.read_bytes() != expected:
                raise ValueError("OCR 缓存证据目录与视频来源不匹配；请去掉 --resume 重新扫描")
        print(f"[resume] 复用已验证缓存：fps={fps}，模型 {model}，区域 {region.mode}，max_frames={max_frames}")
        if digest is None:
            (cache_dir / export.HOTWORDS_FILENAME).write_text("", encoding="utf-8", newline="\n")
    else:
        if args.resume:
            print("[resume] 没有 ocr.json，改为完整扫描。")
        duration_ms = _positive_int((duration_prober or probe_duration_ms)(video), "durationMs")
        if digest is None:
            (cache_dir / export.HOTWORDS_FILENAME).write_text("", encoding="utf-8", newline="\n")
        generation = uuid4().hex
        frames_base = f"{FRAMES_DIRNAME}/run-{generation}"
        frames_dir = stage_dir / FRAMES_DIRNAME
        frames_dir.mkdir(parents=True)
        print(f"[scan] {video.name} 时长 {duration_ms / 1000:.1f}s，fps={fps}，模式 {args.ocr}/{model}")
        active_provider = scan_provider or provider.make_provider(args.ocr)

        def on_scan_status(key: str, details: Mapping[str, int]) -> None:
            current = details.get("current")
            total = details.get("total")
            if current is not None and total and (current % 30 == 0 or current == total):
                print(f"[scan] {current}/{total} 帧")

        payload = active_provider.scan(
            video,
            duration_ms=duration_ms,
            fps=fps,
            region=region,
            model=model,
            frames_dir=frames_dir,
            max_frames=max_frames,
            on_status=on_scan_status,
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
    print(
        f"[scan] 完成：识别块 {len(blocks)} 个"
        + (f"，跳过静止帧 {scan_summary.get('framesSkippedDuplicate', '?')} 个" if scan_summary else "")
    )
    if scan_summary.get("framesFailed"):
        print(f"[警告] {scan_summary['framesFailed']} 帧扫描失败，候选仅覆盖成功采样部分。", file=sys.stderr)
    if scan_summary.get("truncated"):
        print(f"[警告] 帧数上限截断扫描：{scan_summary.get('framesTotal', '?')} / {scan_summary.get('framesPlanned', '?')} 帧，采样至 {scan_summary.get('sampledThroughMs', '?')}ms。", file=sys.stderr)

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


def _scan_batch(
    args: argparse.Namespace, videos: list[Path], out_dir: Path, stage_dir: Path, *,
    scan_provider: provider.RuntimeScanProvider | provider.LocalScanProvider | None,
    duration_prober: DurationProber | None, cancel_event: Event | None,
) -> list[ScanResult]:
    results: list[ScanResult] = []
    digests: set[str] = set()
    for video in dict.fromkeys(videos):
        index = len(results) + 1
        try:
            _check_cancelled(cancel_event)
            source = _source_identity(video)
            print(f"[batch] 校验视频内容：{video.name}")
            digest = _video_digest(video, cancel_event)
            if _source_identity(video) != source:
                raise ValueError("读取期间源视频已变更，请重试")
            if digest in digests:
                print(f"[batch] 跳过内容相同的视频：{video.name}")
                continue
            digests.add(digest)
            print(f"[batch] 来源 {index}：{video.name}")
            source_id = hashlib.sha256(os.fsencode(os.path.normcase(video))).hexdigest()
            relative_cache = Path(BATCH_CACHE_DIRNAME) / source_id
            cache_dir = out_dir / relative_cache
            source_stage = stage_dir / source_id
            result = _scan_source(
                args, video=video, source=source, cache_dir=cache_dir, stage_dir=source_stage,
                frames_root=out_dir, source_id=source_id, digest=digest, scan_provider=scan_provider,
                duration_prober=duration_prober, cancel_event=cancel_event,
            )
            _check_cancelled(cancel_event)
            if (source_stage / OCR_JSON).is_file():
                if _video_digest(video, cancel_event) != digest or _source_identity(video) != source:
                    raise ValueError("扫描期间源视频已变更，请重新扫描")
                result.publish_frames(out_dir)
                cache_dir.mkdir(parents=True, exist_ok=True)
                os.replace(source_stage / OCR_JSON, cache_dir / OCR_JSON)
            results.append(result)
        except OcrRuntimeCancelled:
            raise
        except Exception as error:
            raise ValueError(f"来源 {index}（{video.name}）处理失败：{_safe_error(error)}；未发布本轮汇总") from error
    return results


def _run_staged_pipeline(
    args: argparse.Namespace, *, videos: list[Path], batch: bool, out_dir: Path, stage_dir: Path,
    scan_provider: provider.RuntimeScanProvider | provider.LocalScanProvider | None,
    duration_prober: DurationProber | None, cancel_event: Event | None,
) -> int:
    if batch:
        results = _scan_batch(args, videos, out_dir, stage_dir, scan_provider=scan_provider,
                              duration_prober=duration_prober, cancel_event=cancel_event)
        blocks = [{**block, "sourceId": result.source_id} for result in results for block in result.blocks]
        rates = {result.source_id: result.fps for result in results}
        sources = [{
            "id": result.source_id, "label": f"{result.video.name}（来源 {i}）",
            "durationMs": result.duration_ms, "fps": result.fps, "model": result.model,
            "region": _region_payload(result.region), "scan": result.summary, "framesBaseDir": result.frames_base,
        } for i, result in enumerate(results, 1)]
        scan_summary = {
            key: sum(int(result.summary[key]) for result in results)
            for key in ("framesScanned", "framesTotal", "framesPlanned", "framesFailed", "framesSkippedDuplicate")
        }
        scan_summary["truncated"] = any(result.summary["truncated"] for result in results)
    else:
        video = videos[0]
        result = _scan_source(
            args, video=video, source=_source_identity(video), cache_dir=out_dir, stage_dir=stage_dir,
            frames_root=out_dir, scan_provider=scan_provider, duration_prober=duration_prober, cancel_event=cancel_event,
        )
        results = [result]
        blocks, rates, sources, scan_summary = result.blocks, result.fps, [], result.summary

    _check_cancelled(cancel_event)
    print("[aggregate] 聚合显示事件与候选…")
    candidates = aggregate.extract_candidates(blocks, rates)
    ignore_words = score.load_ignore_words(out_dir / score.IGNORE_EXTRA_FILENAME)
    scored = score.apply_scoring(candidates, min_score=args.min_score, ignore_words=ignore_words)
    for candidate in scored:
        issue = export.hotword_issue(str(candidate["word"]))
        candidate["export"] = {"ok": issue is None, "reason": issue}
    print(f"[aggregate] 候选 {len(scored)} 个，推荐 {sum(1 for c in scored if c['recommended'])} 个")

    ai_enabled = not args.no_ai
    ai_model: str | None = None
    phonetic_result = {"status": "pending"} if args.phonetic_review else None
    for candidate in scored:
        candidate["ai"] = None
        candidate["ruleRecommended"] = bool(candidate["recommended"])

    def save_report(ai_status: str, enabled: bool, *, hotwords_text: str = "") -> None:
        first = results[0]
        report_payload = report.build_report(
            video_name=f"{len(results)} 个视频" if batch else first.video.name,
            fps=None if batch else first.fps, model=None if batch else first.model,
            duration_ms=sum(result.duration_ms for result in results),
            min_score=args.min_score, scan_summary=scan_summary, candidates=scored,
            ai_enabled=enabled, ai_model=ai_model, ai_status=ai_status,
            weight_by_score=args.weight_by_score,
            region=None if batch else _region_payload(first.region),
            frames_dir=None if batch else first.frames_dir,
            frames_base_dir=FRAMES_DIRNAME if batch else first.frames_base,
            sources=sources, source_frames={result.source_id: result.frames_dir for result in results} if batch else None,
            ai_batch_size=args.ai_batch_size if ai_enabled else None,
            phonetic_review=phonetic_result, ocr_blocks=blocks,
        )
        report.write_candidates_json(stage_dir / report.CANDIDATES_FILENAME, report_payload)
        report.write_report_csv(stage_dir / report.REPORT_CSV_FILENAME, scored, sources=sources)
        report.write_report_html(stage_dir / report.REPORT_HTML_FILENAME, report_payload)
        (stage_dir / export.HOTWORDS_FILENAME).write_text(hotwords_text, encoding="utf-8", newline="\n")
        publishing_cancelled = ai_status == "cancelled" or (phonetic_result or {}).get("status") == "cancelled"
        publication_cancel = None if publishing_cancelled else cancel_event
        _check_cancelled(publication_cancel)
        for result in results:
            if result.digest is not None and _video_digest(result.video, publication_cancel) != result.digest:
                raise ValueError(f"生成产物期间源视频（{result.video.name}）内容已变更，请重新扫描")
            if _source_identity(result.video) != result.source:
                raise ValueError(f"生成产物期间源视频（{result.video.name}）已变更，请重新扫描")
        names = [report.CANDIDATES_FILENAME, report.REPORT_CSV_FILENAME, report.REPORT_HTML_FILENAME, export.HOTWORDS_FILENAME]
        if (stage_dir / OCR_JSON).is_file():
            first.publish_frames(out_dir)
            names.append(OCR_JSON)
        _check_cancelled(publication_cancel)
        _publish_artifacts(out_dir, stage_dir, names)

    # AI 请求前持久化本轮规则证据，不让旧推荐/热词伪装成本轮成功结果。
    # 多视频的逐源缓存已独立发布；语义筛选失败时保留已有汇总。
    if ai_enabled and not batch:
        save_report("pending", False)
    if ai_enabled:
        settings = None
        try:
            ai_filter.check_cancelled(cancel_event)
            settings = ai_filter.build_settings(
                preset_id=args.llm_preset or None,
                base_url=args.llm_base_url or None,
                model=args.llm_model or None,
                api_key=args.llm_api_key or None,
            )
            ai_model = settings.model
            print(f"[ai] 语义筛选（{settings.provider_id}/{settings.model}）…")
            additions: list[dict[str, str]] = []
            verdicts = ai_filter.filter_candidates(
                scored, settings, additions=additions, batch_size=args.ai_batch_size, cancel_event=cancel_event,
            )
            if set(verdicts) != {str(c["word"]) for c in scored} or any(
                not isinstance(v, Mapping) or v.get("verdict") not in {"keep", "reject"} for v in verdicts.values()
            ):
                raise ai_filter.TermAiFilterError("AI 判定缺失或无效")
        except (Exception, KeyboardInterrupt) as error:  # AI 失败/取消必须落盘并显式退出
            if phonetic_result is not None:
                phonetic_result = {"status": "not-run"}
            if _is_ai_cancelled(error):
                if not batch:
                    save_report("cancelled", False)
                print("\n[中断] AI 筛选已取消。", file=sys.stderr)
                return 130
            if not batch:
                save_report("failed", False)
            record = out_dir / "ai-failure-record.md"
            record.write_text(
                f"# AI 筛选失败记录\n\n- 时间：{datetime.now().isoformat(timespec='seconds')}\n"
                f"- 候选数：{len(scored)}\n- 错误：{_safe_error(error, settings=settings)}\n\n"
                + ("本轮未发布多视频汇总；已有报告与热词仍是上次结果。\n" if batch else
                   "已完成的 candidates.json 仅含规则评分，推荐项未经语义筛选，请勿直接全量导出。\n"),
                encoding="utf-8",
                newline="\n",
            )
            print(f"[错误] AI 筛选失败，详见产物目录中的 {record.name}", file=sys.stderr)
            return 2
        for candidate in scored:
            verdict = verdicts.get(str(candidate["word"]))
            candidate["ai"] = verdict
            candidate["recommended"] = bool(candidate["ruleRecommended"] and verdict and verdict["verdict"] == "keep")
        added = aggregate.apply_ai_additions(scored, additions, blocks, rates)
        if added:
            scored_additions = score.apply_scoring(added, min_score=args.min_score, ignore_words=ignore_words)
            for candidate in scored_additions:
                issue = export.hotword_issue(str(candidate["word"]))
                candidate.update(recommended=False, ruleRecommended=False, export={"ok": issue is None, "reason": issue})
            scored.extend(scored_additions)
        kept = sum(1 for c in scored if (c.get("ai") or {}).get("verdict") == "keep")
        print(f"[ai] 完成：保留 {kept - len(added)}，排除 {len(scored) - kept}，增补 {len(added)}")
    else:
        for candidate in scored:
            candidate["ai"] = None
        print("[ai] 已按 --no-ai 跳过：推荐项仅来自规则评分，未经语义筛选！")

    hotwords_text, rejected = export.build_hotwords(
        [c for c in scored if c["recommended"]], weight_by_score=args.weight_by_score
    )
    ai_status = "complete" if ai_enabled else "disabled"
    if args.phonetic_review:
        # Keep batch publication atomic. Single-video reports already show
        # this run's screening while independent phonetic review is pending.
        if not batch:
            save_report(ai_status, ai_enabled, hotwords_text=hotwords_text)
        error: BaseException | None = None
        try:
            eligible = [
                c for c in scored if c["export"]["ok"]
                and not score.is_ignored(str(c["word"]), ignore_words)
                and not (c.get("aiAddition") or {}).get("isNew")
            ]
            plan = phonetic_review.plan_review(eligible, batch_size=args.ai_batch_size, cancel_event=cancel_event)
            phonetic_result = phonetic_review.review_pairs(plan, settings, cancel_event=cancel_event)
        except (Exception, KeyboardInterrupt) as review_error:
            error = review_error
        if error is None:
            try:
                save_report(ai_status, ai_enabled, hotwords_text=hotwords_text)
            except (KeyboardInterrupt, OcrRuntimeCancelled) as publication_error:
                error = publication_error
        if error is not None:
            cancelled = _is_ai_cancelled(error)
            phonetic_result = {"status": "cancelled" if cancelled else "failed"}
            if not cancelled:
                phonetic_result["error"] = _safe_error(error, settings=settings)
            save_report(ai_status, ai_enabled, hotwords_text=hotwords_text)
            print(
                f"[同音复核] {'已取消' if cancelled else '失败'}；语义筛选已保存，详见确认页。",
                file=sys.stderr,
            )
            return 130 if cancelled else 2
        print(
            f"[同音复核] 比较 {phonetic_result['reviewedPairs']} 对，建议 {len(phonetic_result['suggestions'])} 对"
            f"；受限未比较 {phonetic_result['skippedPairs']} 对、{phonetic_result['skippedGroups']} 组。"
        )
    else:
        save_report(ai_status, ai_enabled, hotwords_text=hotwords_text)
    print(f"[done] 产物目录：{out_dir}")
    print(f"[done] 确认页：{out_dir / report.REPORT_HTML_FILENAME}（浏览器打开，勾选后在右侧导出栏导出）")
    if rejected:
        print(f"[警告] {len(rejected)} 个推荐词未导出（词项或 2000 个数量上限）：{', '.join(item['word'] for item in rejected[:5])}", file=sys.stderr)
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    return run_pipeline(args)


def _is_ai_cancelled(error: BaseException) -> bool:
    return isinstance(error, (KeyboardInterrupt, OcrRuntimeCancelled)) or (
        isinstance(error, LlmClientError) and error.category == "cancelled"
    )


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


def _publish_artifacts(out_dir: Path, stage_dir: Path, names: list[str]) -> None:
    """逐文件原子替换 + 持久恢复记录；证据目录永不覆盖。

    中断/写入失败回滚原有文件；进程硬退出留下 marker，下一次 CLI 在读 cache
    前恢复。普通文件系统没有跨多个文件的原子替换，因此不宣称全套瞬时原子。
    """

    backups = stage_dir / "backups"
    backups.mkdir(exist_ok=True)
    existed: dict[str, bool] = {}
    for name in names:
        target = out_dir / name
        existed[name] = target.is_file()
        if target.exists() and not target.is_file():
            raise ValueError(f"产物 {name} 不是普通文件，拒绝覆盖")
        if existed[name]:
            shutil.copyfile(target, backups / name)
    marker = out_dir / PUBLICATION_MARKER
    journal = {"stage": stage_dir.name, "files": existed, "committed": False}
    _write_json(marker, journal)
    try:
        for name in names:
            os.replace(stage_dir / name, out_dir / name)
        _write_json(marker, {**journal, "committed": True})
    except BaseException:
        _recover_publication(out_dir)
        raise
    marker.unlink()


def _recover_publication(out_dir: Path) -> None:
    marker = out_dir / PUBLICATION_MARKER
    if not marker.is_file():
        return
    journal = _load_json(marker)
    allowed = {OCR_JSON, report.CANDIDATES_FILENAME, report.REPORT_CSV_FILENAME, report.REPORT_HTML_FILENAME, export.HOTWORDS_FILENAME}
    if not isinstance(journal, dict) or not isinstance(journal.get("stage"), str) or not re.fullmatch(r"\.term-staging-[\w-]+", journal["stage"]):
        raise ValueError("产物发布恢复记录无效，拒绝自动恢复")
    files = journal.get("files")
    if not isinstance(files, dict) or not files or not set(files) <= allowed or any(not isinstance(v, bool) for v in files.values()) or not isinstance(journal.get("committed"), bool):
        raise ValueError("产物发布恢复记录字段无效，拒绝自动恢复")
    if not journal["committed"]:
        backups = out_dir / journal["stage"] / "backups"
        if any(existed and not (backups / name).is_file() for name, existed in files.items()):
            raise ValueError("产物发布备份不完整，拒绝复用混合缓存，请重新扫描")
        for name, existed in files.items():
            if existed:
                # copy 后原子替换，恢复本身即使再次中断也可重复执行。
                restored = backups / f"restore-{name}"
                shutil.copyfile(backups / name, restored)
                os.replace(restored, out_dir / name)
            else:
                (out_dir / name).unlink(missing_ok=True)
    marker.unlink()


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
    payload: object, source: Mapping[str, object], args: argparse.Namespace,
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
        "region": (_region_payload(parse_region(args.region)) if args.region is not None else None, stored_region),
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


def _safe_error(error: object, *, settings: LlmSettings | None = None) -> str:
    text = _sanitize_error_text(error, settings=settings)
    # LLM 隐私过滤之后额外隐藏本机路径；失败记录不保存原始异常/凭据。
    text = re.sub(r"[A-Za-z]:[\\/][^\r\n'\"<>]*", "[本机路径]", text)
    text = re.sub(r"(?<![\w:])/(?:[^\s/]+/)+[^\s'\"<>]*", "[本机路径]", text)
    return text[:1000]


if __name__ == "__main__":
    raise SystemExit(main())
