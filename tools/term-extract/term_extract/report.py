"""candidates.json / report.csv / report.html（人工确认页）生成。"""

from __future__ import annotations

import csv
import hashlib
import io
import json
import re
from collections.abc import Iterable, Iterator, Mapping, Sequence
from datetime import datetime
from itertools import chain
from pathlib import Path
from typing import Final

CANDIDATES_FILENAME: Final[str] = "candidates.json"
REPORT_CSV_FILENAME: Final[str] = "report.csv"
REPORT_HTML_FILENAME: Final[str] = "report.html"

CSV_FIELDS: Final[tuple[str, ...]] = (
    "word", "score", "recommended", "typeGuess",
    "aiVerdict", "aiType", "aiReason",
    "eventCount", "hitCount", "avgConf",
    "exportable", "exportIssue", "variants", "contexts", "firstTimeMs",
)


def build_report(
    *,
    video_name: str,
    fps: float | None,
    model: str | None,
    duration_ms: int,
    min_score: int,
    scan_summary: Mapping[str, object],
    candidates: Sequence[Mapping[str, object]],
    ai_enabled: bool,
    ai_model: str | None = None,
    frames_dir: Path | None = None,
    weight_by_score: bool = False,
    ai_status: str | None = None,
    region: Mapping[str, object] | None = None,
    frames_base_dir: str = "frames",
    ai_batch_size: int | None = None,
    phonetic_review: Mapping[str, object] | None = None,
    ocr_blocks: Sequence[Mapping[str, object]] = (),
    sources: Sequence[Mapping[str, object]] = (),
    source_frames: Mapping[str, Path] | None = None,
) -> dict[str, object]:
    candidate_list = [dict(candidate) for candidate in candidates]
    if ai_enabled:
        for candidate in candidate_list:
            candidate["recommended"] = bool(candidate.get("recommended") and (candidate.get("ai") or {}).get("verdict") == "keep")
    review_payload = dict(phonetic_review) if phonetic_review is not None else None
    quote_evidence: dict[str, list[dict[str, object]]] = {}
    if review_payload is not None and review_payload.get("suggestions"):
        suggestions = review_payload["suggestions"]
        quote_evidence = _quote_evidence(suggestions, ocr_blocks, frames_dir, source_frames)
        review_payload["suggestions"] = [
            {**pair, "sourceEvidence": [quote_evidence[text] for text in pair["sources"]]}
            for pair in suggestions
        ]
    quote_entries = ((entry.get("sourceId"), entry) for entry in chain.from_iterable(quote_evidence.values()))
    _annotate_evidence_rects(
        chain(_candidate_evidence(candidate_list), quote_entries), frames_dir, source_frames,
    )
    return {
        "video": video_name,
        "fps": fps,
        "model": model,
        "durationMs": int(duration_ms),
        "minScore": int(min_score),
        "createdAt": datetime.now().isoformat(timespec="seconds"),
        "scan": dict(scan_summary),
        "aiEnabled": bool(ai_enabled),
        "aiModel": ai_model,
        "aiStatus": ai_status or ("complete" if ai_enabled else "disabled"),
        "weightByScore": bool(weight_by_score),
        "region": dict(region) if region is not None else None,
        "framesBaseDir": frames_base_dir,
        **({"sources": list(sources)} if sources else {}),
        "candidates": candidate_list,
        **({"aiBatchSize": ai_batch_size} if ai_batch_size is not None else {}),
        **({"phoneticReview": review_payload} if review_payload is not None else {}),
    }


def _quote_evidence(
    suggestions: Sequence[Mapping[str, object]], blocks: Sequence[Mapping[str, object]],
    frames_dir: Path | None, source_frames: Mapping[str, Path] | None,
) -> dict[str, list[dict[str, object]]]:
    """Resolve exact OCR quotes, keeping identical frame names from different sources apart."""
    by_text: dict[str, dict[tuple[object, str], dict[str, object]]] = {
        text: {} for suggestion in suggestions for text in suggestion["sources"]
    }
    for block in blocks:
        frames = by_text.get(str(block["text"]).strip())
        frame = block.get("frame")
        if frames is None or len(frames) >= 4 or not isinstance(frame, str) or not re.fullmatch(r"frame-\d+\.jpg", frame):
            continue
        source_id = block.get("sourceId")
        key = (source_id, frame)
        directory = source_frames.get(source_id) if source_frames is not None else frames_dir
        if key in frames or directory is None or not (directory / frame).is_file():
            continue
        entry = {"frame": frame, "box": block["box"]}
        if source_id is not None:
            entry.update(sourceId=source_id, tMs=block["tMs"])
        frames[key] = entry
    return {text: list(frames.values()) for text, frames in by_text.items()}


def _candidate_evidence(
    candidates: Sequence[Mapping[str, object]],
) -> Iterator[tuple[object, dict[str, object]]]:
    for candidate in candidates:
        events = list(candidate.get("events") or [])
        events.extend((candidate.get("aiAddition") or {}).get("events") or [])
        for event in events:
            for entry in event.get("evidence") or []:
                yield event.get("sourceId"), entry


def _annotate_evidence_rects(
    entries: Iterable[tuple[object, dict[str, object]]], frames_dir: Path | None,
    source_frames: Mapping[str, Path] | None,
) -> None:
    """把证据条目的像素 bbox 归一化为 rect（0–1，相对帧画面），确认页按百分比画框。

    帧尺寸从 frames/ 下的实际图片读取（PIL 只读文件头），旧扫描数据（--resume）
    同样适用；同时写入 frameSize 供确认页给 <img> 预留宽高、避免加载抖动。
    图片缺失或 pillow 不可用时静默跳过该条目，页面退化为无框缩略图。
    """

    if frames_dir is None and not source_frames:
        return
    sizes: dict[Path, tuple[int, int] | None] = {}
    for source_id, entry in entries:
        frame = str(entry.get("frame") or "")
        box = list(entry.get("box") or [])
        directory = source_frames.get(source_id) if source_frames is not None else frames_dir
        if not frame or len(box) != 4 or directory is None:
            continue
        path = directory / frame
        if path not in sizes:
            sizes[path] = _image_size(path)
        size = sizes[path]
        if size is None:
            continue
        width, height = size
        entry["frameSize"] = [width, height]
        x1, y1, x2, y2 = (float(value) for value in box)
        entry["rect"] = [
            round(min(1.0, max(0.0, x1 / width)), 4),
            round(min(1.0, max(0.0, y1 / height)), 4),
            round(min(1.0, max(0.0, (x2 - x1) / width)), 4),
            round(min(1.0, max(0.0, (y2 - y1) / height)), 4),
        ]


def _image_size(path: Path) -> tuple[int, int] | None:
    try:
        from PIL import Image  # 延迟导入：环境缺 pillow 时降级为无框模式

        with Image.open(path) as image:
            return int(image.width), int(image.height)
    except Exception:
        return None


def write_candidates_json(path: Path, report: Mapping[str, object]) -> None:
    path.write_text(
        json.dumps(report, ensure_ascii=False, indent=2, allow_nan=False) + "\n", encoding="utf-8", newline="\n"
    )


def write_report_csv(
    path: Path, candidates: Sequence[Mapping[str, object]], *, sources: Sequence[Mapping[str, object]] = (),
) -> None:
    json.dumps(candidates, allow_nan=False)
    output = io.StringIO(newline="")
    labels = {source["id"]: source["label"] for source in sources}
    fields = (*CSV_FIELDS, "firstSourceId", "firstSource") if labels else CSV_FIELDS
    writer = csv.DictWriter(output, fieldnames=fields, lineterminator="\n")
    writer.writeheader()
    for candidate in candidates:
        ai = candidate.get("ai") or {}
        export_info = candidate.get("export") or {}
        first_event = (candidate.get("events") or [{}])[0]
        writer.writerow(
            {
                "word": candidate.get("word", ""),
                "score": candidate.get("score", ""),
                "recommended": "是" if candidate.get("recommended") else "否",
                "typeGuess": candidate.get("typeGuess", ""),
                "aiVerdict": ai.get("verdict", ""),  # type: ignore[union-attr]
                "aiType": ai.get("type", ""),  # type: ignore[union-attr]
                "aiReason": ai.get("reason", ""),  # type: ignore[union-attr]
                "eventCount": candidate.get("eventCount", 0),
                "hitCount": candidate.get("hitCount", 0),
                "avgConf": candidate.get("avgConf", 0.0),
                "exportable": "是" if export_info.get("ok", True) else "否",  # type: ignore[union-attr]
                "exportIssue": export_info.get("reason", "") or "",  # type: ignore[union-attr]
                "variants": " / ".join(
                    str(item.get("text")) for item in candidate.get("variants") or []
                ),
                "contexts": " | ".join(str(item) for item in candidate.get("contexts") or []),
                "firstTimeMs": first_event.get("startMs", ""),
                **({"firstSourceId": first_event.get("sourceId", ""),
                    "firstSource": labels.get(first_event.get("sourceId"), "")} if labels else {}),
            }
        )
    # UTF-8 BOM 让 Excel 直接打开时识别编码（与 OCR 去重报告一致）。
    path.write_bytes(("\ufeff" + output.getvalue()).encode("utf-8"))


def render_report_html(report: Mapping[str, object]) -> str:
    frames_base = report.get("framesBaseDir", "frames")
    if not isinstance(frames_base, str) or not re.fullmatch(r"frames(?:/run-[0-9a-f]{32})?", frames_base):
        raise ValueError("报告证据目录必须是安全的相对路径")
    source_ids, directories = set(), set()
    for source in report.get("sources", ()):
        source_id, base = source["id"], source["framesBaseDir"]
        if (not re.fullmatch(r"[0-9a-f]{64}", source_id) or source_id in source_ids
                or not re.fullmatch(r"frames/run-[0-9a-f]{32}", base) or base in directories):
            raise ValueError("多视频报告必须为每个来源指定独立的安全证据目录")
        source_ids.add(source_id)
        directories.add(base)
    data_json = json.dumps(report, ensure_ascii=False, allow_nan=False).replace("</", "<\\/")
    review_id = hashlib.sha256(data_json.encode("utf-8")).hexdigest()
    return HTML_TEMPLATE.replace("__REVIEW_ID__", review_id).replace("__DATA_JSON__", data_json)


def write_report_html(path: Path, report: Mapping[str, object]) -> None:
    path.write_text(render_report_html(report), encoding="utf-8", newline="\n")


def format_time(t_ms: int) -> str:
    seconds = t_ms // 1000
    return f"{seconds // 60:02d}:{seconds % 60:02d}"


HTML_TEMPLATE = """<!doctype html>
<html lang="zh">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>术语提取确认页</title>
<script>try{var t=localStorage.getItem("maw-term-report-theme");document.documentElement.dataset.theme=t||(matchMedia("(prefers-color-scheme: light)").matches?"light":"dark");if(localStorage.getItem("maw-term-report-compact")==="1")document.documentElement.classList.add("compact");}catch(e){document.documentElement.dataset.theme="dark";}</script>
<style>
/* Hallmark · redesign: 工具确认页 · tone: utilitarian · palette: MAW Launcher 令牌（深色橙 / 浅色红强调），深色 / 浅色 */
:root,[data-theme=dark]{
  --bg-base:#1c1c20;--bg-panel:#26262b;--bg-raised:#2e2e34;--bg-input:#222226;--bg-hover:#2b2b31;
  --text-primary:#f3f1ee;--text-secondary:#d4d0cb;--text-muted:#b0aba5;--text-faint:#7c7873;
  --border-subtle:#33333a;--border:#44444c;--border-strong:#5a5a63;
  --accent:#f09a50;--accent-hover:#f5ad6c;--accent-text:#1c0f05;
  --tier-rec:#57c993;--tier-maybe:#f2bd5c;--tier-weak:#8fa6c8;--tier-noise:#7c7873;
  --good:#57c993;--bad:#f07c74;--warn:#f2bd5c;
  --mark:#ff4d6d;--mark-halo:rgba(0,0,0,.55);
  --shadow-1:0 1px 2px rgba(0,0,0,.25);--shadow-2:0 1px 2px rgba(0,0,0,.25),0 4px 14px rgba(0,0,0,.2);
  --scrim:rgba(12,12,14,.92);--on-scrim:#f3f1ee;--on-scrim-soft:rgba(255,255,255,.1);--on-scrim-line:rgba(255,255,255,.28);
  color-scheme:dark;
}
[data-theme=light]{
  --bg-base:#f4f4f5;--bg-panel:#ffffff;--bg-raised:#f1f1f3;--bg-input:#ffffff;--bg-hover:#f8f8f9;
  --text-primary:#1d1d20;--text-secondary:#46464d;--text-muted:#64646c;--text-faint:#a1a1a8;
  --border-subtle:#e6e6e9;--border:#d2d2d7;--border-strong:#b9b9c0;
  --accent:#c84545;--accent-hover:#b03a3a;--accent-text:#ffffff;
  --tier-rec:#1d8a57;--tier-maybe:#a86c0c;--tier-weak:#5b6b85;--tier-noise:#a1a1a8;
  --good:#1d8a57;--bad:#c84545;--warn:#946010;
  --mark:#e11d48;--mark-halo:rgba(255,255,255,.75);
  --shadow-1:0 1px 2px rgba(20,20,30,.05);--shadow-2:0 1px 2px rgba(20,20,30,.05),0 4px 14px rgba(20,20,30,.06);
  color-scheme:light;
}
:root{
  --font-sans:-apple-system,"Segoe UI","PingFang SC","Microsoft YaHei","Noto Sans CJK SC","Source Han Sans SC",sans-serif;
  --font-mono:ui-monospace,"Cascadia Mono",SFMono-Regular,Menlo,Consolas,monospace;
  --r-sm:6px;--r-md:9px;--r-lg:14px;
  --t-fast:130ms ease-out;
  --top-stick:0px;--dock-h:0px;
}
*{box-sizing:border-box}
html,body{overflow-x:clip}
[hidden]{display:none!important}
body{margin:0;font:14px/1.55 var(--font-sans);color:var(--text-primary);background:var(--bg-base)}
body.overlay-open{overflow:hidden}
button,input,select{font:inherit;color:inherit}
button{height:32px;padding:0 12px;border:1px solid var(--border);border-radius:var(--r-sm);background:var(--bg-raised);color:var(--text-secondary);font-size:13px;cursor:pointer;white-space:nowrap;transition:background var(--t-fast),border-color var(--t-fast),color var(--t-fast)}
button:hover{background:var(--bg-hover);border-color:var(--border-strong);color:var(--text-primary)}
button:active{transform:translateY(1px)}
button:disabled{opacity:.45;cursor:not-allowed;transform:none}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
button.primary{background:var(--accent);border-color:var(--accent);color:var(--accent-text);font-weight:600}
button.primary:hover{background:var(--accent-hover);border-color:var(--accent-hover);color:var(--accent-text)}
button.ghost{background:transparent;border-color:transparent;color:var(--text-muted)}
button.ghost:hover{background:var(--bg-raised);color:var(--text-primary)}

.top{position:sticky;top:0;z-index:6;background:var(--bg-panel);border-bottom:1px solid var(--border-subtle);box-shadow:var(--shadow-1)}
.top-row,.toolbar{max-width:1320px;margin:0 auto;padding-left:24px;padding-right:24px}
.top-row{display:flex;align-items:center;flex-wrap:wrap;gap:8px 20px;padding-top:14px;padding-bottom:12px}
.title{display:flex;align-items:baseline;gap:12px;min-width:0;flex:1 1 320px}
.title h1{margin:0;font-size:17px;font-weight:700;letter-spacing:.01em;white-space:nowrap}
.src{min-width:0;color:var(--text-faint);font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.stats{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 20px;color:var(--text-muted);font-size:12.5px}
.stats span{white-space:nowrap}
.stats b{margin-right:5px;font:600 16px var(--font-mono);color:var(--text-primary);font-variant-numeric:tabular-nums}
.stats .stat-picked b{color:var(--accent)}
#theme-btn{width:32px;padding:0;font-size:15px}
.toolbar{display:flex;flex-wrap:wrap;align-items:center;gap:8px 10px;padding-bottom:14px}
.field{display:inline-flex;align-items:stretch;height:32px;border:1px solid var(--border);border-radius:var(--r-sm);background:var(--bg-input);overflow:hidden;transition:border-color var(--t-fast)}
.field:hover{border-color:var(--border-strong)}
.field:focus-within{border-color:var(--accent)}
.field>span{display:flex;align-items:center;padding:0 9px;border-right:1px solid var(--border-subtle);background:var(--bg-raised);color:var(--text-muted);font-size:12.5px;white-space:nowrap}
.field input,.field select{min-width:0;border:0;background:transparent;padding:0 10px;font-size:13px;outline:none}
.field select{padding-right:6px;cursor:pointer}
.field-search{flex:1 1 168px;max-width:240px}
.field-search input{width:100%}
.review-bar{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-top:12px}
.review-status,.review-note{margin:8px 0 0;color:var(--text-muted);font-size:13px;overflow-wrap:anywhere}
.review-error{color:var(--bad)}
.edit-word{height:28px;padding:0 8px;font-size:12px}
.review-dialog{width:min(440px,calc(100% - 24px));max-height:calc(100% - 24px);overflow:auto;margin:auto;padding:16px;color:var(--text-primary);background:var(--bg-panel);border:1px solid var(--border);border-radius:var(--r-lg)}
.review-dialog::backdrop{background:var(--scrim)}
.review-dialog h2{margin:0;font-size:16px}
.review-dialog .field{display:flex;height:auto;margin-top:12px}
.review-dialog textarea{min-width:0;flex:1;resize:vertical;padding:6px 10px;border:0;background:transparent;color:inherit;font:inherit;outline:none}
.review-dialog .actions{display:flex;flex-wrap:wrap}
.batch-sources{margin-top:12px}
.batch-sources summary{cursor:pointer}
.batch-sources li{margin-top:8px;overflow-wrap:anywhere}
.num input{width:58px;font-family:var(--font-mono);cursor:ns-resize;-moz-appearance:textfield}
.num input::-webkit-inner-spin-button,.num input::-webkit-outer-spin-button{-webkit-appearance:none;margin:0}
.num input::placeholder,.field-search input::placeholder{color:var(--text-faint)}

.layout{max-width:1320px;margin:0 auto;padding:4px 24px 40px;display:grid;grid-template-columns:minmax(0,1fr) 300px;gap:24px;align-items:start}
#list{min-width:0}
.phonetic-review{margin:14px 0 8px;padding:12px 14px;background:var(--bg-panel);border:1px solid var(--border-subtle);border-radius:var(--r-md);overflow-wrap:anywhere}
.phonetic-review summary{cursor:pointer;font-weight:700}
.phonetic-review p{margin:8px 0 0;color:var(--text-secondary)}
.phonetic-pairs{list-style:none;padding:0;margin:8px 0 0}
.phonetic-pairs li{padding:8px 0;border-top:1px solid var(--border-subtle)}
.phonetic-pairs h2{font-size:14px;margin:0}
.phonetic-source{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-top:8px;color:var(--text-secondary)}
.phonetic-source button{scroll-margin:calc(var(--top-stick) + 8px) 0 calc(var(--dock-h) + 8px)}

.tier-head{position:sticky;top:var(--top-stick);z-index:3;display:flex;align-items:center;gap:10px;min-height:50px;margin-top:14px;padding:6px 8px 6px 4px;background:var(--bg-base);border-bottom:1px solid var(--border-subtle);border-radius:var(--r-sm) var(--r-sm) 0 0;cursor:pointer;user-select:none;transition:background var(--t-fast)}
.tier-head:hover{background:var(--bg-raised)}
.tier-toggle{flex:1 1 auto;display:flex;align-items:center;gap:9px;min-width:0;height:38px;padding:0 6px;border:0;background:transparent;color:var(--text-primary);font-size:14px;text-align:left}
.tier-toggle:hover{background:transparent}
.tier-toggle .arrow{width:12px;color:var(--text-faint);font-size:11px;transition:transform var(--t-fast)}
.tier-toggle[aria-expanded=false] .arrow{transform:rotate(-90deg)}
.tier-dot{width:9px;height:9px;border-radius:3px;flex:none;background:var(--tier-c)}
.tier-name{font-weight:700}
.tier-range{color:var(--text-faint);font-size:12.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.tier-count{padding:0 8px;border-radius:10px;background:color-mix(in oklab,var(--tier-c) 16%,transparent);color:var(--tier-c);font:600 12px/20px var(--font-mono);white-space:nowrap}
.tier-pick{height:28px;padding:0 10px;font-size:12.5px}
.tier-body{padding-top:10px}
.tier-rec{--tier-c:var(--tier-rec)}
.tier-addition{--tier-c:var(--tier-maybe)}
.tier-manual{--tier-c:var(--accent)}
.tier-maybe{--tier-c:var(--tier-maybe)}
.tier-weak{--tier-c:var(--tier-weak)}
.tier-noise{--tier-c:var(--tier-noise)}

.card{position:relative;display:grid;grid-template-columns:48px 52px minmax(0,1fr) auto;gap:0 14px;align-items:start;margin-bottom:8px;padding:14px 14px 14px 0;background:var(--bg-panel);border:1px solid var(--border-subtle);border-radius:var(--r-md);cursor:pointer;transition:background var(--t-fast),border-color var(--t-fast);content-visibility:auto;contain-intrinsic-size:auto 124px;scroll-margin-top:calc(var(--top-stick) + 60px);scroll-margin-bottom:calc(var(--dock-h) + 16px)}
@media print{.card{content-visibility:visible}}
.card::before{content:"";position:absolute;left:-1px;top:10px;bottom:10px;width:3px;border-radius:0 3px 3px 0;background:var(--tier-c);opacity:.9}
.card:hover{background:var(--bg-hover);border-color:var(--border)}
.card.is-picked{background:color-mix(in oklab,var(--accent) 9%,var(--bg-panel));border-color:color-mix(in oklab,var(--accent) 55%,transparent)}
.card.off{cursor:default;opacity:.62}
.card.tier-noise:not(.is-picked){opacity:.8}
.pick{align-self:stretch;display:flex;justify-content:center;margin:-14px 0;padding-top:28px;cursor:pointer}
.card.off .pick{cursor:not-allowed}
.box{appearance:none;-webkit-appearance:none;display:grid;place-content:center;width:24px;height:24px;margin:0;border:1.5px solid var(--border-strong);border-radius:6px;background:var(--bg-input);cursor:inherit;transition:background var(--t-fast),border-color var(--t-fast)}
.box::before{content:"";width:11px;height:6px;margin-top:-3px;border:solid var(--accent-text);border-width:0 0 2.5px 2.5px;transform:rotate(-45deg) scale(0);transition:transform var(--t-fast)}
.card:hover .box:not(:disabled){border-color:var(--accent)}
.box:checked{background:var(--accent);border-color:var(--accent)}
.box:checked::before{transform:rotate(-45deg) scale(1)}
.box:disabled{background:var(--bg-raised);border-style:dashed}
.score-cell{display:flex;flex-direction:column;align-items:center;justify-content:center;width:52px;height:52px;border-radius:10px;background:color-mix(in oklab,var(--tier-c) 15%,transparent);color:var(--tier-c);line-height:1}
.score-cell b{font:700 20px var(--font-mono);font-variant-numeric:tabular-nums}
.score-cell span{margin-top:5px;font-size:11px;opacity:.9}
.body{min-width:0;padding-top:1px}
.head{display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px}
.word{margin:0;font-size:18px;font-weight:700;line-height:1.3;overflow-wrap:anywhere;min-width:0;color:var(--text-primary)}
.badge{display:inline-block;padding:0 8px;border-radius:10px;background:var(--bg-raised);color:var(--text-muted);font-size:12px;line-height:20px;white-space:nowrap}
.badge.ai-keep{background:color-mix(in oklab,var(--good) 15%,transparent);color:var(--good)}
.badge.ai-reject{background:color-mix(in oklab,var(--bad) 15%,transparent);color:var(--bad)}
.badge.noexport{background:color-mix(in oklab,var(--warn) 15%,transparent);color:var(--warn);white-space:normal}
.facts{display:flex;flex-wrap:wrap;gap:2px 16px;margin-top:5px;color:var(--text-faint);font-size:12.5px}
.facts span{white-space:nowrap}
.facts b{margin:0 2px;font:600 12.5px var(--font-mono);color:var(--text-secondary);font-variant-numeric:tabular-nums}
.ctx{margin:8px 0 0;padding:3px 10px;border-left:2px solid var(--border-strong);border-radius:0 var(--r-sm) var(--r-sm) 0;background:var(--bg-raised);color:var(--text-muted);font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
mark{padding:0 1px;border-radius:3px;background:color-mix(in oklab,var(--accent) 28%,transparent);color:var(--text-primary)}
.more{margin-top:8px}
.more summary{display:inline-flex;align-items:center;gap:6px;height:26px;padding:0 10px;border:1px solid var(--border-subtle);border-radius:13px;color:var(--text-muted);font-size:12px;list-style:none;cursor:pointer;user-select:none}
.more summary::-webkit-details-marker{display:none}
.more summary::after{content:"";width:6px;height:6px;margin-top:-3px;border:solid currentColor;border-width:0 1.5px 1.5px 0;transform:rotate(45deg);transition:transform var(--t-fast)}
.more[open] summary::after{margin-top:3px;transform:rotate(-135deg)}
.more summary:hover{border-color:var(--border);color:var(--text-primary)}
.more-body{margin-top:8px;padding:10px 12px;border-radius:var(--r-sm);background:var(--bg-raised);cursor:auto}
.d-row{display:grid;grid-template-columns:52px minmax(0,1fr);gap:10px;font-size:12.5px;color:var(--text-secondary)}
.d-row+.d-row{margin-top:8px;padding-top:8px;border-top:1px solid var(--border-subtle)}
.d-k{color:var(--text-faint)}
.merged-evidence{display:flex;flex-wrap:wrap;align-items:center;gap:8px;overflow-wrap:anywhere}
.merged-evidence+.merged-evidence{margin-top:8px}
.reasons{margin:0;padding:0;list-style:none}
.reasons li+li{margin-top:2px}
.delta{display:inline-block;min-width:38px;font:600 12px var(--font-mono)}
.delta.plus{color:var(--good)}
.delta.minus{color:var(--bad)}
.times{display:flex;flex-wrap:wrap;gap:4px}
.times span{padding:0 6px;border-radius:4px;background:var(--bg-panel);font:12px/20px var(--font-mono);color:var(--text-secondary)}

.frame-wrap{position:relative;display:block;line-height:0}
.frame-rect{position:absolute;border:2px solid var(--mark);box-shadow:0 0 0 1px var(--mark-halo);border-radius:2px;pointer-events:none}
.thumb{position:relative;display:block;width:168px;height:auto;padding:0;border:1px solid var(--border-subtle);border-radius:var(--r-sm);overflow:hidden;background:var(--bg-raised);cursor:zoom-in}
.thumb img{display:block;width:100%;height:auto}
.thumb:hover{border-color:var(--accent);background:var(--bg-raised)}
.thumb-more{position:absolute;right:6px;bottom:6px;padding:0 7px;border-radius:9px;background:var(--scrim);color:var(--on-scrim);font:11px/18px var(--font-mono)}
.frames{display:flex;flex-wrap:wrap;gap:8px}
.frame-btn{height:auto;padding:0;border:1px solid var(--border-subtle);border-radius:var(--r-sm);overflow:hidden;background:var(--bg-panel);cursor:zoom-in}
.frame-btn img{display:block;height:72px;width:auto}
.empty{padding:56px 0;color:var(--text-muted);text-align:center}
.empty button{margin-left:8px}

.switch{display:inline-flex;align-items:center;gap:8px;height:32px;margin-left:auto;padding:0 4px;color:var(--text-secondary);font-size:13px;white-space:nowrap;cursor:pointer;user-select:none}
.filter-switch{margin-left:0}
.filter-switch:has(input:disabled){opacity:.45;cursor:not-allowed}
.switch input{position:absolute;opacity:0;width:1px;height:1px;pointer-events:none}
.switch-track{position:relative;width:34px;height:20px;border-radius:10px;background:var(--border);transition:background var(--t-fast)}
.switch-track::after{content:"";position:absolute;top:3px;left:3px;width:14px;height:14px;border-radius:50%;background:var(--text-primary);box-shadow:var(--shadow-1);transition:transform var(--t-fast)}
.switch:hover .switch-track{background:var(--border-strong)}
.switch input:checked+.switch-track{background:var(--accent)}
.switch input:checked+.switch-track::after{transform:translateX(14px);background:var(--accent-text)}
.switch input:focus-visible+.switch-track{outline:2px solid var(--accent);outline-offset:2px}

.compact .card{grid-template-columns:44px 44px minmax(0,1fr);align-items:center;margin-bottom:4px;padding:5px 12px 5px 0;contain-intrinsic-size:auto 46px}
.compact .card::before{top:7px;bottom:7px}
.compact .pick{align-items:center;margin:-5px 0;padding-top:0}
.compact .box{width:20px;height:20px;border-radius:5px}
.compact .box::before{width:9px;height:5px;border-width:0 0 2px 2px}
.compact .score-cell{width:44px;height:28px;border-radius:7px}
.compact .score-cell b{font-size:14px}
.compact .score-cell span,.compact .ctx,.compact .more,.compact .thumb{display:none}
.compact .body{display:flex;align-items:center;gap:6px 18px;padding-top:0}
.compact .head{flex:0 1 auto;flex-wrap:nowrap;min-width:0;overflow:hidden}
.compact .head .review-badge{display:none}
.compact .word{font-size:15px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.compact .facts{flex:0 0 auto;flex-wrap:nowrap;margin:0 0 0 auto;gap:0 14px}
.compact .tier-body{padding-top:6px}

.dock{position:sticky;top:calc(var(--top-stick) + 16px);display:flex;flex-direction:column;gap:12px;margin-top:16px;max-height:calc(100vh - var(--top-stick) - 32px);overflow:auto}
.panel{padding:16px;background:var(--bg-panel);border:1px solid var(--border-subtle);border-radius:var(--r-lg)}
.panel h2{margin:0;font-size:13px;font-weight:700;color:var(--text-primary)}
.panel-head{display:flex;align-items:baseline;justify-content:space-between;gap:8px;margin-bottom:12px}
.count{font:600 13px var(--font-mono);color:var(--accent)}
.dock-toggle{display:none}
.preview-body{display:flex;flex-wrap:wrap;align-content:flex-start;gap:6px;min-height:36px;max-height:min(36vh,300px);overflow:auto}
.preview-empty{color:var(--text-faint);font-size:12.5px}
.word-chip{display:inline-flex;align-items:center;gap:2px;height:26px;max-width:100%;padding:0 3px 0 10px;border-radius:13px;background:color-mix(in oklab,var(--accent) 14%,transparent);color:var(--text-primary);font-size:13px}
.word-chip span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.word-chip button{width:20px;height:20px;padding:0;border:0;border-radius:50%;background:transparent;color:var(--text-muted);font-size:14px;line-height:1}
.word-chip button:hover{background:color-mix(in oklab,var(--accent) 30%,transparent);color:var(--text-primary)}
.actions{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;margin-top:14px}
#export-btn,#copy-btn{height:36px}
.panel .hint{margin:12px 0 0;color:var(--text-faint);font-size:12px}
.keys,.source{display:grid;grid-template-columns:auto minmax(0,1fr);gap:7px 12px;margin:0;font-size:12.5px}
.keys dt{white-space:nowrap}
.keys dd,.source dd{margin:0;color:var(--text-muted);min-width:0;overflow-wrap:anywhere}
.source dt{color:var(--text-faint)}
.source dd{color:var(--text-secondary)}
kbd{display:inline-block;min-width:20px;padding:0 5px;border:1px solid var(--border);border-bottom-width:2px;border-radius:4px;background:var(--bg-raised);color:var(--text-secondary);font:11.5px/18px var(--font-mono);text-align:center}
.panel-aux h2{margin-bottom:12px}

.toast{position:fixed;left:50%;bottom:calc(var(--dock-h) + 24px);z-index:12;max-width:calc(100vw - 32px);padding:9px 16px;border-radius:var(--r-sm);background:var(--scrim);color:var(--on-scrim);font-size:13px;box-shadow:var(--shadow-2);opacity:0;transform:translate(-50%,8px);pointer-events:none;transition:opacity .16s ease,transform .16s ease}
.toast.show{opacity:1;transform:translate(-50%,0)}

.overlay{position:fixed;inset:0;z-index:9;display:none;flex-direction:column;align-items:center;justify-content:center;gap:14px;padding:16px 84px;background:var(--scrim)}
.overlay.open{display:flex}
.overlay-wrap{position:relative;line-height:0}
.overlay img{display:block;max-width:min(calc(100vw - 184px),1600px);max-height:78vh;border-radius:8px}
.overlay .frame-rect{border-width:3px;border-radius:3px}
.overlay-bar{display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:10px 16px;color:var(--on-scrim);font-size:13px}
.overlay-word{font-size:16px;font-weight:700}
.overlay-word,#overlay-count,#overlay-source-text,#overlay-image-status{max-width:100%;overflow-wrap:anywhere}
.facts .source-time,.times span{white-space:normal;overflow-wrap:anywhere;max-width:100%}
#overlay-count{font-family:var(--font-mono);opacity:.8}
.overlay button{border-color:var(--on-scrim-line);background:var(--on-scrim-soft);color:var(--on-scrim)}
.overlay button:hover{background:var(--on-scrim-line)}
.overlay button.primary{background:var(--accent);border-color:var(--accent);color:var(--accent-text)}
.overlay-nav{position:fixed;top:50%;display:flex;align-items:center;justify-content:center;width:52px;height:52px;padding:0;border-radius:50%;font-size:28px;line-height:1;transform:translateY(-50%)}
.overlay-nav:active{transform:translateY(-50%)}
#overlay-prev{left:20px}
#overlay-next{right:20px}
#overlay-close{position:fixed;top:16px;right:20px;width:40px;height:40px;padding:0;border-radius:50%;font-size:20px}

@media (max-width:959px){
  .layout{grid-template-columns:minmax(0,1fr);padding-bottom:16px}
  body{padding-bottom:var(--dock-h)}
  .dock{position:fixed;left:0;right:0;bottom:0;top:auto;z-index:7;margin:0;max-height:none;overflow:visible;gap:0}
  .dock .panel-aux{display:none}
  .export{display:grid;grid-template-columns:minmax(0,1fr) auto auto;grid-template-areas:"tog copy exp";align-items:center;gap:8px;padding:10px 16px calc(10px + env(safe-area-inset-bottom));border-width:1px 0 0;border-radius:0;box-shadow:0 -6px 20px rgba(0,0,0,.18)}
  .export .panel-head,.export .hint,.export .preview-body,#check-recommended,#uncheck-all{display:none}
  .export .actions{display:contents}
  .dock-toggle{grid-area:tog;display:flex;align-items:center;gap:8px;justify-self:start;max-width:100%;height:36px;padding:0 12px;background:transparent;border-color:transparent;color:var(--text-secondary)}
  .dock-toggle b{font:600 15px var(--font-mono);color:var(--accent)}
  .dock-toggle i{font-style:normal;color:var(--text-faint);font-size:11px;transition:transform var(--t-fast)}
  #copy-btn{grid-area:copy}
  #export-btn{grid-area:exp}
  .dock.expanded .export{grid-template-columns:repeat(4,minmax(0,1fr));grid-template-areas:"tog tog tog tog" "prev prev prev prev" "rec clr copy exp"}
  .dock.expanded .preview-body{grid-area:prev;display:flex;max-height:32vh;margin:2px 0 4px}
  .dock.expanded #check-recommended{grid-area:rec;display:block}
  .dock.expanded #uncheck-all{grid-area:clr;display:block}
  .dock.expanded .dock-toggle i{transform:rotate(180deg)}
  .card{grid-template-columns:44px 46px minmax(0,1fr);padding-right:12px}
  .score-cell{width:46px;height:46px}
  .score-cell b{font-size:17px}
  .pick{padding-top:25px}
  .card .thumb{grid-column:3;margin-top:10px;width:min(200px,100%)}
  .compact .card{grid-template-columns:40px 40px minmax(0,1fr)}
  .compact .score-cell{width:40px}
  .compact .body{display:block}
  .compact .facts{margin:1px 0 0;flex-wrap:wrap;gap:0 12px;font-size:12px}
  .compact .facts span:nth-child(n+3){display:none}
  .overlay{padding:16px 12px 88px}
  .overlay img{max-width:calc(100vw - 24px)}
  .overlay-nav{top:auto;bottom:20px;transform:none}
  .overlay-nav:active{transform:none}
}
@media (max-width:560px){
  .top{position:static}
  .top-row,.toolbar{padding-left:14px;padding-right:14px}
  .layout{padding-left:14px;padding-right:14px}
  .field-search{flex-basis:100%}
  .tier-range{display:none}
  .export{padding-left:10px;padding-right:10px}
  .dock.expanded .export{grid-template-columns:repeat(2,minmax(0,1fr));grid-template-areas:"tog tog" "prev prev" "rec clr" "copy exp"}
}
@media (prefers-reduced-motion:reduce){
  *{transition:none!important}
  button:active{transform:none}
}
</style>
</head>
<body>
<header class="top">
  <div class="top-row">
    <div class="title"><h1>术语提取确认页</h1><span class="src" id="src-name"></span></div>
    <div class="stats" id="stats"></div>
    <button type="button" id="theme-btn" class="ghost" title="切换深色 / 浅色" aria-label="切换深色或浅色主题">◐</button>
  </div>
  <div class="toolbar" role="search">
    <label class="field field-search"><input type="search" id="q" placeholder="搜索词 / 变体 / 上下文（按 / 聚焦）" aria-label="搜索"></label>
    <label class="field num" title="最低分数：留空不限；可键入，或悬停滚轮调整（±5）"><span>分数 ≥</span><input type="number" id="min-score" value="" placeholder="不限" step="5"></label>
    <label class="field num" title="最多字数：默认 6 字；清空不限字数；滚轮可调（±1）"><span>字数 ≤</span><input type="number" id="max-len" value="6" min="1"></label>
    <label class="field num" title="最少出现次数：按独立显示事件数过滤，默认 1 次；清空不限次数；滚轮可调（±1）"><span>出现 ≥</span><input type="number" id="min-events" value="1" min="0"></label>
    <label class="switch filter-switch" title="打开只显示 AI 保留或增补；关闭则不限 AI 判定"><input type="checkbox" id="ai-filter" role="switch"><span class="switch-track" aria-hidden="true"></span>AI 过滤</label>
    <button type="button" id="reset-filters" class="ghost">重置筛选</button>
    <button type="button" id="select-filtered" title="勾选符合当前筛选的可导出项，含折叠分组">全选</button>
    <label class="switch" title="精简显示：每个候选只占一行，隐藏缩略图、上下文与明细（V）"><input type="checkbox" id="compact-toggle" role="switch"><span class="switch-track" aria-hidden="true"></span>精简显示</label>
  </div>
</header>
<div class="layout">
  <main>
    <div class="review-bar">
      <button type="button" id="add-word">手动新增</button>
      <button type="button" id="save-review">下载审阅进度</button>
      <button type="button" id="load-review">打开审阅进度</button>
      <input type="file" id="review-file" accept=".json,application/json" hidden>
    </div>
    <p class="review-status" id="review-status" role="status">用审阅进度 JSON 在此报告继续；进度与 OCR 证据分开保存。</p>
    <details class="batch-sources" id="batch-sources" hidden><summary>视频来源与扫描范围</summary><ul id="source-list"></ul></details>
    <details class="phonetic-review" id="phonetic-review" hidden>
      <summary id="phonetic-summary"></summary>
      <p id="phonetic-status"></p>
      <ul class="phonetic-pairs" id="phonetic-pairs"></ul>
    </details>
    <div id="list"></div>
  </main>
  <aside class="dock" id="dock">
    <section class="panel export" aria-labelledby="preview-title">
      <div class="panel-head"><h2 id="preview-title">导出预览</h2><span class="count" id="preview-count">0 个词</span></div>
      <button type="button" class="dock-toggle" id="dock-toggle" aria-expanded="false" aria-controls="preview-body">已选 <b id="dock-count">0</b> 个词 <i>▲</i></button>
      <div class="preview-body" id="preview-body"></div>
      <div class="actions">
        <button type="button" id="export-btn" class="primary">导出热词 txt</button>
        <button type="button" id="copy-btn">复制清单</button>
        <button type="button" id="check-recommended">勾选推荐项</button>
        <button type="button" id="uncheck-all">清空勾选</button>
      </div>
      <p class="hint" id="export-hint">按候选顺序去重，最多导出 2000 个词；点 × 可移除单个词。</p>
    </section>
    <section class="panel panel-aux" aria-labelledby="keys-title">
      <h2 id="keys-title">快捷键</h2>
      <dl class="keys">
        <dt><kbd>J</kbd> <kbd>K</kbd></dt><dd>下一条 / 上一条</dd>
        <dt><kbd>X</kbd> <kbd>空格</kbd></dt><dd>勾选当前条（也可直接点整行）</dd>
        <dt><kbd>O</kbd> <kbd>Enter</kbd></dt><dd>查看证据帧</dd>
        <dt><kbd>←</kbd> <kbd>→</kbd></dt><dd>大图前后切换，<kbd>Esc</kbd> 关闭</dd>
        <dt><kbd>/</kbd></dt><dd>聚焦搜索</dd>
        <dt><kbd>V</kbd></dt><dd>切换精简显示</dd>
      </dl>
    </section>
    <section class="panel panel-aux" aria-labelledby="source-title">
      <h2 id="source-title">来源</h2>
      <dl class="source" id="source"></dl>
    </section>
  </aside>
</div>
<div class="toast" id="toast" role="status" aria-live="polite"></div>
<dialog class="review-dialog" id="review-dialog" aria-labelledby="review-title">
  <form id="review-form">
    <h2 id="review-title">编辑导出词</h2>
    <p class="review-note" id="review-original"></p>
    <label class="field"><span>导出写法</span><textarea id="review-word" rows="1" autofocus aria-describedby="review-issue"></textarea></label>
    <p class="review-status review-error" id="review-issue" role="status" hidden></p>
    <div class="actions">
      <button type="submit" class="primary" id="apply-word">应用</button>
      <button type="button" class="primary" id="merge-word" hidden>合并</button>
      <button type="button" id="reset-word" hidden>恢复原写法</button>
      <button type="button" id="remove-word" hidden>移除手动词</button>
      <button type="button" id="cancel-word">取消</button>
    </div>
  </form>
</dialog>
<div class="overlay" id="overlay" tabindex="-1" role="dialog" aria-modal="true" aria-label="证据帧大图">
  <button type="button" id="overlay-close" title="关闭（Esc）" aria-label="关闭">×</button>
  <button type="button" class="overlay-nav" id="overlay-prev" title="上一张（←）" aria-label="上一张">‹</button>
  <div class="overlay-wrap"><img id="overlay-img" alt="证据帧大图"><div class="overlay-rects" id="overlay-rects"></div></div>
  <div class="overlay-bar">
    <span class="overlay-word" id="overlay-word"></span><span id="overlay-evidence-kind"></span>
    <span id="overlay-count"></span><span id="overlay-source-text"></span>
    <span id="overlay-image-status" role="status"></span>
    <button type="button" id="overlay-fallback" hidden>改看候选帧</button>
    <button type="button" id="overlay-pick"></button>
  </div>
  <button type="button" class="overlay-nav" id="overlay-next" title="下一张（→）" aria-label="下一张">›</button>
</div>
<script type="application/json" id="candidate-data">__DATA_JSON__</script>
<script>
(function(){
"use strict";
var report=JSON.parse(document.getElementById("candidate-data").textContent);
var originals=report.candidates||[];
var cands=originals.slice();
var reviewId="__REVIEW_ID__";
var edits=new Map(),merged=new Map();
var dirty=false;
var sources=new Map((report.sources||[]).map(function(source){return [source.id,source];}));
var framesBase=report.framesBaseDir||"frames";
var line=report.minScore??60;
var list=document.getElementById("list");
var checkedState=new Set();
var collapsed={weak:true,noise:true};
var tierUI=[];
var lastShown=0;
var FILTER_DEFAULTS={"q":"","min-score":"","max-len":"6","min-events":"1"};
var HAS_AI_RESULTS=cands.some(function(c){return !!c.aiAddition||(c.ai&&(c.ai.verdict==="keep"||c.ai.verdict==="reject"));});
var IDX=new Map();
cands.forEach(function(c,i){IDX.set(c,i);});

function $(id){return document.getElementById(id);}
function fmtTime(ms){var s=Math.floor((ms||0)/1000);return String(Math.floor(s/60)).padStart(2,"0")+":"+String(s%60).padStart(2,"0");}
function mediaTime(id,ms){
  var fraction=id&&ms%1000?"."+String(ms%1000).padStart(3,"0"):"";
  return withSource(id,fmtTime(ms)+fraction);
}
function fmtSeconds(ms){var s=(ms||0)/1000;return (Math.round(s*10)/10)+" 秒";}
function esc(s){return String(s==null?"":s).replace(/[&<>"']/g,function(c){return{"&":"&amp;","<":"&lt;",">":"&gt;","\\"":"&quot;","'":"&#39;"}[c];});}
function withSource(id,text){return sources.has(id)?sources.get(id).label+" · "+text:text;}
function spelling(c){return edits.get(IDX.get(c))||c.word;}
function parseSpelling(value){
  var word=value.trim(),match=/^(.+?)\\s*[:：]\\s*([0-9]+)\\s*$/.exec(word);
  var key=match?match[1].trim():word;
  var weight=match?Number(match[2]):null;
  var issue=null;
  if(/[\\r\\n]/.test(value))issue="每个热词只能占一行";
  else if(!key)issue="热词名称为空";
  else if(match&&![1,2,3,4,5,50].includes(weight))issue="权重只能是 1–5 或 50";
  else if(/[^\\x00-\\x7f]/.test(key)){
    if(Array.from(key).length>15)issue="含非 ASCII 字符时最多 15 个字符";
  }else if(key.split(/\\s+/).length>7)issue="纯 ASCII 热词最多 7 个空格分隔的单词";
  return {word:word,key:key,weight:weight,issue:issue};
}
function exportIssue(c){
  var target=merged.get(IDX.get(c));
  if(target!=null)return "已合并到「"+spelling(cands[target])+"」";
  if(!edits.has(IDX.get(c))&&c.export&&!c.export.ok)return c.export.reason||"热词不符合限制";
  return parseSpelling(spelling(c)||"").issue;
}
function exportable(c){return !exportIssue(c);}
function recommended(c){return !!c.recommended&&(!c.ai||c.ai.verdict!=="reject")&&(!report.aiEnabled||(c.ai&&c.ai.verdict==="keep"));}
function highlight(text,word){
  var s=String(text||""),w=String(word||"");
  var k=w?s.toLowerCase().indexOf(w.toLowerCase()):-1;
  if(k<0)return esc(s);
  return esc(s.slice(0,k))+"<mark>"+esc(s.slice(k,k+w.length))+"</mark>"+esc(s.slice(k+w.length));
}

function rectStyle(r){
  return "left:"+(r[0]*100).toFixed(2)+"%;top:"+(r[1]*100).toFixed(2)+"%;width:"+(r[2]*100).toFixed(2)+"%;height:"+(r[3]*100).toFixed(2)+"%";
}
function rectsHtml(rects){
  return (rects||[]).map(function(r){return '<i class="frame-rect" style="'+rectStyle(r)+'"></i>';}).join("");
}

function resolveEvidence(entries){
  var frames=new Map(),firstBySource=new Map();
  entries.forEach(function(item){
    var id=item[0]||"",v=item[1],source=sources.get(id);
    var match=v&&/^frame-(\\d+)\\.jpg$/.exec(v.frame);
    if(!match||(sources.size&&!source))return;
    var url=(source?source.framesBaseDir:framesBase)+"/"+v.frame;
    if(!frames.has(url))frames.set(url,{rects:[],size:v.frameSize||[],label:mediaTime(id,v.tMs??Number(match[1])),texts:new Set()});
    if(!firstBySource.has(id))firstBySource.set(id,url);
    var entry=frames.get(url);
    if(v.rect)entry.rects.push(v.rect);
    if(v.sourceText)entry.texts.add(v.sourceText);
  });
  var limit=Math.max(4,firstBySource.size);
  var order=new Set(firstBySource.values());
  for(var url of frames.keys()){if(order.size>=limit)break;order.add(url);}
  return {frames:Array.from(order),entries:frames};
}
function evidenceOf(c){
  var events=(c.events||[]).concat((c.aiAddition||{}).events||[]);
  return resolveEvidence(events.flatMap(function(e){
    return (e.evidence||[]).map(function(entry){return [e.sourceId,entry];});
  }));
}
var EV=cands.map(evidenceOf);
var REC_COUNT=cands.filter(recommended).length;
var KEEP_COUNT=cands.filter(function(c){return c.ai&&c.ai.verdict==="keep";}).length;

function renderPhoneticReview(){
  var review=report.phoneticReview;
  if(!review)return;
  var panel=$("phonetic-review"),pairs=review.suggestions||[];
  var done=review.status==="complete"||review.status==="limited";
  var status={
    pending:["待完成","同音复核尚未完成。"],
    "not-run":["未运行","语义筛选未完成，本轮未运行同音复核。"],
    cancelled:["已取消","同音复核已取消，语义筛选结果可继续使用。"],
    failed:["失败","同音复核失败，语义筛选结果可继续使用。"]
  };
  var state=status[review.status]||["暂无结果","暂无复核结果。"];
  panel.hidden=false;
  $("phonetic-summary").textContent="同音复核（实验） · "+(done?pairs.length+" 对待人工复核"+(review.status==="limited"?" · 部分未比较":""):state[0]);
  $("phonetic-status").textContent=done?(
    "已比较 "+review.reviewedPairs+" 对；不同 "+review.distinctPairs+" 对，不确定 "+review.uncertainPairs+" 对。"+
    (review.status==="limited"?" 达到实验上限，另有 "+review.skippedPairs+" 对、"+review.skippedGroups+" 个候选组未比较。":"")+
    " 此处仅供比对，勾选和导出仍由候选列表决定。"
  ):state[1]+(review.error?" "+review.error:"");
  if(!pairs.length)return;
  var byWord=new Map(originals.map(function(c,i){return [c.word,i];}));
  var frameTargets=[];
  $("phonetic-pairs").innerHTML=pairs.map(function(pair){
    var words=pair.words;
    var snippets=words.map(function(word,side){
      var i=byWord.get(word);
      var text=pair.sources[side];
      var quote=resolveEvidence(((pair.sourceEvidence||[])[side]||[]).map(function(entry){
        return [entry.sourceId,{...entry,sourceText:text}];
      }));
      var exact=quote.frames.length>0;
      var evidence=exact?quote:EV[i];
      var frameButton="";
      if(i!==undefined&&evidence.frames.length){
        var label=exact?"引文帧":"候选帧";
        var target=frameTargets.push({candidate:i,evidence:evidence,exact:exact})-1;
        frameButton='<button type="button" data-phonetic-frame="'+target+'" aria-label="查看 '+esc(word)+' 的'+label+'">查看'+label+'</button>';
      }
      return '<div class="phonetic-source"><span>'+highlight(text,word)+"</span>"+frameButton+"</div>";
    }).join("");
    return '<li><h2>'+esc(words[0])+" / "+esc(words[1])+'</h2><p><span class="badge">'+
      (pair.match==="tone"?"带调读音相同":"去调读音相同 · 共享 OCR 上下文")+"</span> "+esc(pair.reason)+"</p>"+snippets+"</li>";
  }).join("");
  panel.addEventListener("click",function(ev){
    var button=ev.target.closest("button[data-phonetic-frame]");
    if(!button)return;
    var target=frameTargets[Number(button.dataset.phoneticFrame)];
    openOverlay(target.candidate,null,button,target.evidence,target.exact);
  });
}

function frameHtml(f,entry){
  var sz=entry.size;
  var dims=sz.length?' width="'+sz[0]+'" height="'+sz[1]+'"':"";
  return '<span class="frame-wrap"><img loading="lazy" decoding="async"'+dims+' src="'+esc(f)+'" alt="证据帧 '+esc(entry.label)+'">'+rectsHtml(entry.rects)+"</span>";
}

var TIERS=[
  {id:"rec",name:"推荐",desc:report.aiEnabled?"规则达到推荐线；自动勾选另需 AI 保留":"达到规则推荐线",cls:"rec"},
  {id:"addition",name:"AI 增补",desc:"由 OCR 原文摘取，需手动确认",cls:"addition"},
  {id:"manual",name:"手动词",desc:"没有 OCR 证据或 AI 判定",cls:"manual"},
  {id:"maybe",name:"待定",desc:"接近推荐线",cls:"maybe"},
  {id:"weak",name:"观察",desc:"信号较弱",cls:"weak"},
  {id:"noise",name:"排除",desc:"忽略词、整句等负面评分",cls:"noise"}
];
var TIER_NAME={};
TIERS.forEach(function(t){TIER_NAME[t.id]=t.name;});
function tierOf(c){
  if(c.manual)return "manual";
  if(c.aiAddition&&c.aiAddition.isNew)return "addition";
  var s=c.score||0;
  if(s>=line)return "rec";
  if(s>=line-20)return "maybe";
  if(s>0)return "weak";
  return "noise";
}
function tierRange(id){
  if(id==="manual")return "人工录入";
  if(id==="addition")return "补充候选";
  if(id==="rec")return "≥"+line+" 分";
  if(id==="maybe")return (line-20)+"–"+(line-1)+" 分";
  if(id==="weak")return "1–"+Math.max(line-21,0)+" 分";
  return "≤0 分";
}

function badgesHtml(c){
  var out=[],ai=c.ai;
  if(edits.has(IDX.get(c)))out.push('<span class="badge review-badge">已改写</span>');
  if(c.manual)out.push('<span class="badge review-badge">无 OCR 证据</span>');
  if(c.typeGuess)out.push('<span class="badge">'+esc(c.typeGuess)+"</span>");
  if(c.aiAddition)out.push('<span class="badge">AI 增补</span>');
  if(ai)out.push('<span class="badge ai-'+esc(ai.verdict)+'">AI '+(ai.verdict==="keep"?"保留":"排除")+(ai.type?" · "+esc(ai.type):"")+"</span>");
  else if(!c.manual&&(report.aiEnabled||["pending","failed","cancelled"].indexOf(report.aiStatus)>=0))out.push('<span class="badge">仅规则评分 · AI 未完成</span>');
  if(!exportable(c))out.push('<span class="badge noexport">不可导出：'+esc(exportIssue(c))+"</span>");
  return out.join("");
}

function detailRow(label,html){return '<div class="d-row"><span class="d-k">'+label+"</span><div>"+html+"</div></div>";}

function sourceCounts(events){
  if(!sources.size)return "";
  var counts=new Map();
  events.forEach(function(event){
    if(!sources.has(event.sourceId))return;
    if(!counts.has(event.sourceId))counts.set(event.sourceId,{events:0,hits:0});
    var count=counts.get(event.sourceId);
    count.events++;count.hits+=event.hits||0;
  });
  return Array.from(counts,function(pair){
    return "<span>"+esc(withSource(pair[0],pair[1].events+" 次 / "+pair[1].hits+" 帧"))+"</span>";
  }).join("");
}

function renderCard(c,i){
  var ev=EV[i],ok=exportable(c),picked=ok&&checkedState.has(i),tier=tierOf(c),word=spelling(c);
  var card=document.createElement("article");
  card.className="card tier-"+tier+(ok?"":" off")+(picked?" is-picked":"");
  card.tabIndex=0;
  card.dataset.i=String(i);
  var events=c.events||[],first=events[0];
  var facts=c.manual?['<span>人工录入 · 无 OCR 证据</span>']:[
    '<span title="独立显示事件数（同一段连续显示算一次）">出现<b>'+(c.eventCount||0)+"</b>次</span>",
    '<span title="被采样到的帧数">采样<b>'+(c.hitCount||0)+"</b>帧</span>",
    '<span title="OCR 平均置信度">置信<b>'+Math.round((c.avgConf||0)*100)+"%</b></span>"
  ];
  if(c.durationBonus)facts.push('<span title="持续显示加分：最长单段连续显示 '+fmtSeconds(c.longestDisplayMs)+'，不累计多段">持续<b>+'+c.durationBonus+"</b></span>");
  if(first)facts.push('<span class="source-time" title="按视频输入顺序记录的首次出现">首现<b>'+esc(mediaTime(first.sourceId,first.startMs))+"</b></span>");
  if(edits.has(i)&&!c.manual)facts.unshift('<span class="source-time">原候选：'+esc(c.word)+'</span>');
  var ctx=(c.contexts||[]).filter(function(s){return s&&s!==c.word;})[0]||"";
  var reasons=(c.reasons||[]).map(function(r){
    return '<li><span class="delta '+(r.delta>=0?"plus":"minus")+'">'+(r.delta>=0?"+":"")+r.delta+"</span>"+esc(r.detail)+"</li>";
  }).join("");
  var variants=(c.variants||[]).map(function(v){return esc(v.text)+" ×"+v.count;}).join("、");
  var times=events.slice(0,12).map(function(e){return "<span>"+esc(mediaTime(e.sourceId,e.startMs))+"</span>";}).join("");
  if(events.length>12)times+="<span>… 共 "+events.length+" 次</span>";
  var counts=sourceCounts(events);
  var attached=mergedFrom.get(i);
  var detail=
    (attached?detailRow("合并自",attached.map(function(j){
      return '<div class="merged-evidence"><span>'+esc(cands[j].word)+'</span>'+
        (EV[j].frames.length?'<button type="button" data-merged-frame="'+j+'">查看原证据</button>':"")+"</div>";
    }).join("")):"")+
    (reasons?detailRow("评分",'<ul class="reasons">'+reasons+"</ul>"):"")+
    (variants?detailRow("变体",variants):"")+
    (c.contexts&&c.contexts.length?detailRow("上下文",c.contexts.map(function(s){return highlight(s,c.word);}).join(" / ")):"")+
    (times?detailRow("出现",'<div class="times">'+times+"</div>"):"")+
    (counts?detailRow("按来源",'<div class="times">'+counts+"</div>"):"")+
    (c.ai&&c.ai.reason?detailRow("AI",esc(c.ai.reason)):"")+
    (c.aiAddition?detailRow("增补来源",(c.aiAddition.sources||[]).map(function(s){return highlight(s,c.word);}).join(" / ")+
      (!c.aiAddition.isNew&&c.aiAddition.reason?" · "+esc(c.aiAddition.reason):"")):"")+
    (ev.frames.length>1?detailRow("证据帧",'<div class="frames">'+ev.frames.map(function(f){
      var entry=ev.entries.get(f);
      return '<button type="button" class="frame-btn" data-frame="'+esc(f)+'" title="'+esc(entry.label)+'">'+frameHtml(f,entry)+"</button>";
    }).join("")+"</div>"):"");
  var nReasons=(c.reasons||[]).length;
  var f0=ev.frames[0];
  card.innerHTML=
    '<label class="pick" title="勾选（X）"><input type="checkbox" class="box" data-i="'+i+'"'+(picked?" checked":"")+(ok?"":" disabled")+' aria-label="勾选 '+esc(word)+'"></label>'+
    '<div class="score-cell" title="规则评分"><b>'+(c.manual?"—":c.score)+"</b><span>"+TIER_NAME[tier]+"</span></div>"+
    '<div class="body"><div class="head"><h3 class="word">'+esc(word)+'</h3><button type="button" class="edit-word" data-edit="'+i+'" aria-label="编辑 '+esc(word)+'">编辑</button>'+badgesHtml(c)+"</div>"+
      '<div class="facts">'+facts.join("")+"</div>"+
      (ctx?'<p class="ctx" title="'+esc(ctx)+'">'+highlight(ctx,c.word)+"</p>":"")+
      (detail?'<details class="more"><summary>证据与理由'+(nReasons?" · "+nReasons+" 条评分":"")+'</summary><div class="more-body">'+detail+"</div></details>":"")+
    "</div>"+
    (f0?'<button type="button" class="thumb" data-frame="'+esc(f0)+'" title="'+esc(ev.entries.get(f0).label)+'">'+frameHtml(f0,ev.entries.get(f0))+
      (ev.frames.length>1?'<span class="thumb-more">'+ev.frames.length+" 帧</span>":"")+"</button>":"");
  return card;
}

function currentFilter(){
  var q=$("q").value.trim().toLowerCase();
  var rawMin=$("min-score").value.trim();
  var min=rawMin===""?-Infinity:parseInt(rawMin,10)||0;
  var maxLen=parseInt($("max-len").value||"0",10)||0;
  var minEvents=parseInt($("min-events").value||"0",10)||0;
  var ai=$("ai-filter").checked;
  return cands.filter(function(c){
    var word=spelling(c);
    if(maxLen&&Array.from(parseSpelling(word).key).length>maxLen)return false;
    if(!c.manual){
      if((c.score||0)<min)return false;
      if(minEvents&&(c.eventCount||0)<minEvents)return false;
      if(ai&&!c.aiAddition&&(!c.ai||c.ai.verdict!=="keep"))return false;
    }
    if(q){
      var hay=(word+" "+c.word+" "+(c.variants||[]).map(function(v){return v.text;}).join(" ")+" "+(c.contexts||[]).join(" ")).toLowerCase();
      if(hay.indexOf(q)<0)return false;
    }
    return true;
  });
}

var openDetails=new Set(),mergedFrom=new Map();
list.addEventListener("toggle",function(event){
  if(!event.target.matches("details.more")||!event.target.isConnected)return;
  var id=Number(event.target.closest(".card").dataset.i);
  if(event.target.open)openDetails.add(id);else openDetails.delete(id);
},true);

function refresh(){
  var focused=document.activeElement;
  var focusedCard=list.contains(focused)&&focused.closest(".card");
  mergedFrom=new Map();
  merged.forEach(function(target,id){
    if(!mergedFrom.has(target))mergedFrom.set(target,[]);
    mergedFrom.get(target).push(id);
  });
  list.innerHTML="";
  tierUI=[];
  var shown=currentFilter();
  lastShown=shown.length;
  $("select-filtered").disabled=!shown.some(exportable);
  if(!shown.length){
    var empty=document.createElement("div");
    empty.className="empty";
    empty.innerHTML='当前筛选条件下没有候选<button type="button" class="ghost" id="empty-reset">重置筛选</button>';
    list.appendChild(empty);
  }
  var groups={};
  shown.forEach(function(c){var t=tierOf(c);(groups[t]=groups[t]||[]).push(IDX.get(c));});
  var frag=document.createDocumentFragment();
  TIERS.forEach(function(t){
    var idxs=groups[t.id]||[];
    if(!idxs.length)return;
    var isCollapsed=!!collapsed[t.id];
    var head=document.createElement("div");
    head.className="tier-head tier-"+t.cls;
    head.innerHTML='<button type="button" class="tier-toggle" aria-expanded="'+(!isCollapsed)+'"><span class="arrow">▼</span><span class="tier-dot"></span><span class="tier-name">'+t.name+'</span><span class="tier-range">'+tierRange(t.id)+" · "+t.desc+"</span></button>"+
      '<span class="tier-count"></span><button type="button" class="tier-pick ghost"></button>';
    var body=document.createElement("div");
    body.className="tier-body";
    body.hidden=isCollapsed;
    idxs.forEach(function(i){
      var card=renderCard(cands[i],i),details=card.querySelector("details");
      if(details&&openDetails.has(i))details.open=true;
      body.appendChild(card);
    });
    var toggle=head.querySelector(".tier-toggle");
    head.addEventListener("click",function(ev){
      if(ev.target.closest(".tier-pick"))return;
      collapsed[t.id]=!collapsed[t.id];
      body.hidden=collapsed[t.id];
      toggle.setAttribute("aria-expanded",String(!collapsed[t.id]));
    });
    var ui={idxs:idxs,count:head.querySelector(".tier-count"),btn:head.querySelector(".tier-pick")};
    ui.btn.addEventListener("click",function(){
      var pickable=ui.idxs.filter(function(i){return exportable(cands[i]);});
      var all=pickable.length&&pickable.every(function(i){return checkedState.has(i);});
      var rejectedCount=all?0:pickable.filter(function(i){return cands[i].ai&&cands[i].ai.verdict==="reject";}).length;
      pickable.forEach(function(i){setPicked(i,!all,true);});
      updatePreview();
      toast((all?"已取消":"已勾选")+"「"+t.name+"」组 "+pickable.length+" 项"+(rejectedCount?"；含 "+rejectedCount+" 个 AI 排除项，请人工核实":""));
    });
    tierUI.push(ui);
    frag.appendChild(head);
    frag.appendChild(body);
  });
  list.appendChild(frag);
  updatePreview();
  if(focusedCard)focusCard(focusedCard.dataset.i,focused.matches("[data-edit]"));
}

function focusCard(i,edit){
  var card=list.querySelector('.card[data-i="'+i+'"]');
  var target=card&&card.offsetParent!==null?(edit?card.querySelector("[data-edit]"):card):$("q");
  target.focus({preventScroll:true});
}

function setPicked(i,on,silent){
  if(on&&!exportable(cands[i]))return;
  var changed=on!==checkedState.has(i);
  if(on)checkedState.add(i);else checkedState.delete(i);
  if(changed)reviewChanged();
  var card=list.querySelector('.card[data-i="'+i+'"]');
  if(card){
    card.classList.toggle("is-picked",on);
    var box=card.querySelector(".pick input");
    if(box)box.checked=on;
  }
  if(!silent)updatePreview();
  if(on&&!silent&&cands[i].ai&&cands[i].ai.verdict==="reject")toast("已人工勾选 AI 排除项，请核实后导出");
}

function exportRecords(){
  var seen=new Set(),out=[],ignored=0;
  cands.forEach(function(c,i){
    if(!checkedState.has(i)||merged.has(i))return;
    var entry=parseSpelling(spelling(c));
    if(!exportable(c)||!entry.key){ignored++;return;}
    if(seen.has(entry.key))return;
    seen.add(entry.key);
    if(out.length>=2000){ignored++;return;}
    var scoreWeight=report.weightByScore&&entry.weight==null?(c.score>=80?5:c.score>=70?4:c.score>=60?3:null):null;
    out.push({word:entry.word,line:entry.word+(scoreWeight!=null?": "+scoreWeight:"")});
  });
  return {records:out,ignored:ignored};
}

function stat(n,label,cls){return '<span'+(cls?' class="'+cls+'"':"")+"><b>"+n+"</b>"+label+"</span>";}

function updatePreview(){
  var result=exportRecords(),records=result.records,words=records.map(function(r){return r.word;});
  $("preview-count").textContent=words.length+" 个词";
  $("dock-count").textContent=String(words.length);
  $("preview-body").innerHTML=words.length?records.map(function(r){
    return '<span class="word-chip"><span>'+esc(r.line)+'</span><button type="button" data-word="'+esc(r.word)+'" title="移除" aria-label="移除 '+esc(r.word)+'">×</button></span>';
  }).join(""):'<span class="preview-empty">尚未勾选。点击候选整行即可勾选，或聚焦后按 X。</span>';
  $("export-btn").disabled=!words.length;
  $("copy-btn").disabled=!words.length;
  $("uncheck-all").disabled=!checkedState.size;
  $("check-recommended").disabled=!cands.some(function(c){return recommended(c)&&exportable(c);});
  $("export-hint").textContent=(report.weightByScore?"按规则分数带附带权重；":"")+"按候选顺序去重，最多导出 2000 个词。"+(result.ignored?"已忽略 "+result.ignored+" 个超限或不可导出词；移除前项可让后项进入导出。":"点 × 可移除单个词。");
  tierUI.forEach(function(ui){
    var pickable=ui.idxs.filter(function(i){return exportable(cands[i]);});
    var n=pickable.filter(function(i){return checkedState.has(i);}).length;
    ui.count.textContent=(n?n+" / ":"")+ui.idxs.length;
    ui.count.title=n?"已选 "+n+" / 共 "+ui.idxs.length:"共 "+ui.idxs.length+" 个";
    ui.btn.textContent=pickable.length&&n===pickable.length?"取消本组":"全选本组";
    ui.btn.disabled=!pickable.length;
  });
  $("stats").innerHTML=stat(IDX.size,"候选")+stat(lastShown,"显示")+stat(REC_COUNT,"推荐")+
    (report.aiEnabled?stat(KEEP_COUNT,"AI 保留"):"")+stat(words.length,"已选","stat-picked");
}

var toastTimer=null;
function toast(msg){
  var el=$("toast");
  el.textContent=msg;
  el.classList.add("show");
  if(toastTimer)clearTimeout(toastTimer);
  toastTimer=setTimeout(function(){el.classList.remove("show");},2200);
}

function resetFilters(){
  if(qTimer){clearTimeout(qTimer);qTimer=null;}
  Object.keys(FILTER_DEFAULTS).forEach(function(id){$(id).value=FILTER_DEFAULTS[id];});
  $("ai-filter").checked=HAS_AI_RESULTS;
  refresh();
}

$("check-recommended").addEventListener("click",function(){
  var n=0;
  cands.forEach(function(c,i){if(recommended(c)&&exportable(c)){setPicked(i,true,true);n++;}});
  updatePreview();
  toast(n?"已勾选 "+n+" 个推荐项":"没有可导出的推荐项");
});
$("uncheck-all").addEventListener("click",function(){
  Array.from(checkedState).forEach(function(i){setPicked(i,false,true);});
  updatePreview();
  toast("已清空勾选");
});
$("reset-filters").addEventListener("click",resetFilters);
$("select-filtered").addEventListener("click",function(){
  if(qTimer){clearTimeout(qTimer);qTimer=null;refresh();}
  var newlyPicked=currentFilter().filter(function(c){return exportable(c)&&!checkedState.has(IDX.get(c));});
  newlyPicked.forEach(function(c){setPicked(IDX.get(c),true,true);});
  updatePreview();
  var rejected=newlyPicked.filter(function(c){return c.ai&&c.ai.verdict==="reject";}).length;
  toast(newlyPicked.length?"已勾选 "+newlyPicked.length+" 个筛选结果"+(rejected?"；含 "+rejected+" 个 AI 排除项，请人工核实":""):"筛选结果中的可导出项均已勾选");
});
$("preview-body").addEventListener("click",function(ev){
  var b=ev.target.closest("button[data-word]");
  if(!b)return;
  var key=parseSpelling(b.dataset.word).key;
  cands.forEach(function(c,i){
    if(checkedState.has(i)&&!merged.has(i)&&parseSpelling(spelling(c)).key===key)setPicked(i,false,true);
  });
  updatePreview();
});
$("dock-toggle").addEventListener("click",function(){
  var on=$("dock").classList.toggle("expanded");
  this.setAttribute("aria-expanded",String(on));
});
$("theme-btn").addEventListener("click",function(){
  var root=document.documentElement;
  var next=root.dataset.theme==="light"?"dark":"light";
  root.dataset.theme=next;
  try{localStorage.setItem("maw-term-report-theme",next);}catch(e){}
});
var compactBox=$("compact-toggle");
compactBox.checked=document.documentElement.classList.contains("compact");
function setCompact(on){
  var anchor=document.activeElement&&document.activeElement.closest?document.activeElement.closest(".card"):null;
  document.documentElement.classList.toggle("compact",on);
  compactBox.checked=on;
  try{localStorage.setItem("maw-term-report-compact",on?"1":"0");}catch(e){}
  if(anchor)anchor.scrollIntoView({block:"nearest"});
}
compactBox.addEventListener("change",function(){setCompact(compactBox.checked);});

var qTimer=null;
["q","min-score","max-len","min-events","ai-filter"].forEach(function(id){
  $(id).addEventListener(id==="q"?"input":"change",function(){
    if(id!=="q"){refresh();return;}
    if(qTimer)clearTimeout(qTimer);
    qTimer=setTimeout(function(){qTimer=null;refresh();},180);
  });
});
["min-score","max-len","min-events"].forEach(function(id){
  var el=$(id);
  el.addEventListener("wheel",function(ev){
    ev.preventDefault();
    if(el.value==="")el.value=FILTER_DEFAULTS[id]||"0";
    try{if(ev.deltaY<0)el.stepUp();else el.stepDown();}catch(err){return;}
    el.dispatchEvent(new Event("change"));
  },{passive:false});
});

list.addEventListener("change",function(ev){
  var t=ev.target;
  if(t&&t.type==="checkbox"&&t.dataset.i!=null)setPicked(parseInt(t.dataset.i,10),t.checked);
});
list.addEventListener("click",function(ev){
  var t=ev.target;
  if(t.id==="empty-reset"){resetFilters();return;}
  var fb=t.closest("[data-frame]");
  var card=t.closest(".card");
  var edit=t.closest("[data-edit]");
  if(edit){openEditor(Number(edit.dataset.edit));return;}
  var mergedFrame=t.closest("[data-merged-frame]");
  if(mergedFrame){openOverlay(Number(mergedFrame.dataset.mergedFrame));return;}
  if(fb){if(card)openOverlay(parseInt(card.dataset.i,10),fb.dataset.frame);return;}
  if(!card||t.closest(".pick,button,a,summary,.more-body,input"))return;
  var sel=window.getSelection?String(window.getSelection()):"";
  if(sel)return;
  var i=parseInt(card.dataset.i,10);
  if(!exportable(cands[i])){toast(exportIssue(cands[i]));return;}
  setPicked(i,!checkedState.has(i));
});

function exportText(result){return result.records.map(function(r){return r.line;}).join("\\n");}
function exportNotice(result){return result.ignored?"；已忽略 "+result.ignored+" 个超限或不可导出词":"";}
function downloadFile(text,type,name){
  var blob=new Blob([text],{type:type});
  var a=document.createElement("a");
  a.href=URL.createObjectURL(blob);a.download=name;a.click();
  setTimeout(function(){URL.revokeObjectURL(a.href);},2000);
}
$("export-btn").addEventListener("click",function(){
  var result=exportRecords();
  if(!result.records.length)return;
  downloadFile(exportText(result)+"\\n","text/plain;charset=utf-8","hotwords.txt");
  toast("已发起 hotwords.txt 下载："+result.records.length+" 个词"+exportNotice(result));
});
$("copy-btn").addEventListener("click",function(){
  var result=exportRecords(),text=exportText(result);
  if(!text)return;
  var n=text.split("\\n").length;
  var done=function(){toast("已复制 "+n+" 个术语"+exportNotice(result));};
  if(navigator.clipboard&&navigator.clipboard.writeText){
    navigator.clipboard.writeText(text).then(done,function(){fallbackCopy(text,done);});
  }else{fallbackCopy(text,done);}
});
function fallbackCopy(text,done){
  var ta=document.createElement("textarea");ta.value=text;document.body.appendChild(ta);
  ta.select();
  try{if(document.execCommand("copy"))done();else toast("复制失败，请改用导出 txt");}catch(e){toast("复制失败，请改用导出 txt");}
  document.body.removeChild(ta);
}

function reviewStatus(text,error){
  $("review-status").textContent=text;
  $("review-status").classList.toggle("review-error",!!error);
}
function reviewChanged(){
  if(dirty)return;
  dirty=true;
  reviewStatus("审阅进度有改动。下载 JSON 可稍后用同一份报告继续。");
}
window.addEventListener("beforeunload",function(event){
  if(dirty){event.preventDefault();event.returnValue=true;}
});

var editor=$("review-dialog"),editInput=$("review-word");
var editIndex=-1,pendingMerge=null;
function editorIssue(text,mergeTarget){
  pendingMerge=mergeTarget==null?null:mergeTarget;
  $("review-issue").textContent=text;
  $("review-issue").hidden=!text;
  $("merge-word").hidden=pendingMerge===null;
  $("apply-word").hidden=pendingMerge!==null;
  $("cancel-word").textContent=pendingMerge===null?"取消":"放弃合并";
}
function openEditor(i){
  editIndex=i;
  var c=cands[i],target=merged.get(i);
  $("review-title").textContent=c?"编辑导出词":"手动新增";
  $("review-original").textContent=c?(c.manual?"人工录入：":"原候选：")+c.word+
    (target==null?"":"；已合并到「"+spelling(cands[target])+"」"):"手动词没有 OCR 证据或 AI 判定。";
  editInput.value=c?spelling(c):"";
  $("reset-word").hidden=!edits.has(i)&&target==null;
  $("reset-word").textContent=target==null?"恢复原写法":"取消合并";
  $("remove-word").hidden=!c||!c.manual;
  editorIssue("");
  editor.showModal();
  editInput.select();
}
function finishEditor(i,message){
  editIndex=i;
  editor.close();
  reviewChanged();
  refresh();
  toast(message);
}
function manualCandidate(word){return {word:word,manual:true};}
function applySpelling(value,reset){
  var entry=parseSpelling(value),i=editIndex,c=cands[i];
  // Reset may intentionally restore an original OCR term that cannot be exported.
  if(entry.issue&&!reset){editorIssue(entry.issue);return;}
  if(reset&&mergedFrom.has(i)&&(entry.issue||(c.export&&!c.export.ok&&entry.word===c.word))){
    editorIssue("恢复后的写法不可导出，请先取消合并到这里的条目。");return;
  }
  if(c&&entry.word===spelling(c)&&!merged.has(i)){editor.close();return;}
  var conflicts=[];
  if(!entry.issue)cands.forEach(function(other,j){
    if(i!==j&&exportable(other)&&parseSpelling(spelling(other)).key===entry.key)conflicts.push(j);
  });
  var exact=conflicts.filter(function(j){return spelling(cands[j])===entry.word;});
  var sameWeight=conflicts.filter(function(j){return parseSpelling(spelling(cands[j])).weight===entry.weight;});
  var owners=exact.length?exact:sameWeight.length?sameWeight:conflicts;
  if(owners.length>1){
    editorIssue("有多个可能的合并目标。请明确输入已有项的写法与权重，或先处理重名项。");
    return;
  }
  var conflict=owners[0]??-1;
  if(conflict>=0){
    if(conflicts.some(function(j){return j!==conflict&&checkedState.has(j);})){
      editorIssue("另有同名词已勾选。请先取消其他同名词的勾选，再合并到此写法。");
      return;
    }
    editorIssue("「"+spelling(cands[conflict])+"」已有相同热词。合并后只导出已有项的写法和权重，保留原条目及其证据。",conflict);
    $("merge-word").focus();
    return;
  }
  if(c){
    if(entry.word===c.word)edits.delete(i);else edits.set(i,entry.word);
    merged.delete(i);
    if(!exportable(c))checkedState.delete(i);
  }else{
    i=cands.length;
    c=manualCandidate(entry.word);
    cands.push(c);IDX.set(c,i);EV.push(evidenceOf(c));
    checkedState.add(i);
  }
  finishEditor(i,reset?"已恢复原条目":c.manual?"已更新手动词":"已更新导出写法");
}
$("add-word").addEventListener("click",function(){openEditor(-1);});
editInput.addEventListener("input",function(){editorIssue("");});
editor.addEventListener("close",function(){
  if(editIndex<0)$("add-word").focus();else focusCard(editIndex,true);
});
$("review-form").addEventListener("submit",function(event){
  event.preventDefault();
  if(pendingMerge===null)applySpelling(editInput.value,false);
});
$("cancel-word").addEventListener("click",function(){
  if(pendingMerge===null){editor.close();return;}
  editorIssue("未合并，原条目未改动。");
  editInput.focus();
});
$("reset-word").addEventListener("click",function(){
  var c=cands[editIndex];
  applySpelling(merged.has(editIndex)?spelling(c):c.word,true);
});
$("merge-word").addEventListener("click",function(){
  var target=pendingMerge,i=editIndex;
  if(target===null)return;
  if(i>=0){
    merged.set(i,target);
    merged.forEach(function(owner,child){if(owner===i)merged.set(child,target);});
  }
  if(i<0||checkedState.has(i))setPicked(target,true,true);
  finishEditor(i>=0?i:target,"已合并到「"+spelling(cands[target])+"」");
});
$("remove-word").addEventListener("click",function(){
  var i=editIndex;
  if(mergedFrom.has(i)){editorIssue("请先取消合并到这里的条目。");return;}
  IDX.delete(cands[i]);delete cands[i];delete EV[i];
  edits.delete(i);merged.delete(i);checkedState.delete(i);
  finishEditor(-1,"已移除手动词");
});

function reviewSnapshot(){
  // IDs are indices in the fingerprinted original report; compact deleted manual rows.
  var ids=new Map(),manual=[];
  cands.forEach(function(c,i){
    ids.set(i,c.manual?originals.length+manual.length:i);
    if(c.manual)manual.push(c.word);
  });
  return {
    version:1,reportId:reviewId,manual:manual,
    edits:Array.from(edits,function(pair){return [ids.get(pair[0]),pair[1]];}),
    merged:Array.from(merged,function(pair){return pair.map(function(i){return ids.get(i);});}),
    checked:Array.from(checkedState,function(i){return ids.get(i);})
  };
}
function parseReview(data){
  if(!data||data.version!==1||data.reportId!==reviewId)throw new Error("审阅进度版本或报告不匹配。请打开对应的原报告。");
  function requireValid(condition){if(!condition)throw new Error("审阅进度内容无效，未替换当前进度。");}
  requireValid(["manual","edits","merged","checked"].every(function(key){return Array.isArray(data[key]);}));
  function validWord(word){return typeof word==="string"&&word===word.trim()&&!parseSpelling(word).issue;}
  requireValid(data.manual.every(validWord));
  var rows=originals.concat(data.manual.map(manualCandidate));
  function validId(i){return Number.isInteger(i)&&i>=0&&i<rows.length;}
  function readPairs(pairs,validValue){
    var items=new Map();
    pairs.forEach(function(pair){
      requireValid(Array.isArray(pair)&&pair.length===2&&validId(pair[0])&&validValue(pair[1])&&!items.has(pair[0]));
      items.set(pair[0],pair[1]);
    });
    return items;
  }
  var nextEdits=readPairs(data.edits,validWord),nextMerged=readPairs(data.merged,validId);
  requireValid(data.checked.every(validId));
  var checked=new Set(data.checked),targets=new Set(nextMerged.values()),activeKeys=new Map();
  rows.forEach(function(c,i){
    var parsed=parseSpelling(nextEdits.get(i)||c.word);
    if(nextMerged.has(i)){
      requireValid(!nextMerged.has(nextMerged.get(i)));
      return;
    }
    if(parsed.issue||(!nextEdits.has(i)&&c.export&&!c.export.ok)){
      requireValid(!checked.has(i)&&!targets.has(i));
      return;
    }
    var changed=c.manual||nextEdits.has(i);
    requireValid(!activeKeys.has(parsed.key)||!(changed||activeKeys.get(parsed.key)));
    activeKeys.set(parsed.key,changed);
  });
  return {rows:rows,edits:nextEdits,merged:nextMerged,checked:checked};
}
$("save-review").addEventListener("click",function(){
  try{
    downloadFile(JSON.stringify(reviewSnapshot(),null,2)+"\\n","application/json;charset=utf-8","term-review.json");
    dirty=false;
    reviewStatus("已发起审阅进度下载。请确认 term-review.json 下载完成。");
  }catch(error){reviewStatus("无法下载审阅进度；当前改动仍在页面中。",true);}
});
$("load-review").addEventListener("click",function(){$("review-file").click();});
var importRequest=0;
$("review-file").addEventListener("change",async function(){
  var file=this.files[0];
  this.value="";
  if(!file)return;
  var request=++importRequest;
  try{
    var text=await file.text();
    if(request!==importRequest)return;
    var state=parseReview(JSON.parse(text));
    if(dirty&&!confirm("打开审阅进度会替换当前未下载的改动。继续？"))return;
    cands=state.rows;edits=state.edits;merged=state.merged;checkedState=state.checked;
    IDX=new Map(cands.map(function(c,i){return [c,i];}));
    EV=cands.map(evidenceOf);
    openDetails.clear();
    dirty=false;
    refresh();
    reviewStatus("已打开审阅进度；OCR 证据未改动。");
  }catch(error){
    if(request!==importRequest)return;
    reviewStatus(error instanceof SyntaxError?"不是有效的审阅 JSON，未替换当前进度。":error.message,true);
  }
});

var ov={card:-1,frames:[],entries:new Map(),index:0,trigger:null,readOnly:false,exact:false,imageRequest:0};
function overlayOpen(){return $("overlay").classList.contains("open");}
function openOverlay(i,frame,returnFocus,evidence,exact){
  var ev=evidence||EV[i];
  var frames=ev&&ev.frames||[];
  if(!frames.length)return;
  ov.card=i;ov.frames=frames;ov.entries=ev.entries;
  ov.trigger=returnFocus||document.activeElement;
  ov.readOnly=!!returnFocus;
  ov.exact=!!exact;
  var k=frames.indexOf(frame);
  showOverlay(k<0?0:k);
  $("overlay").classList.add("open");
  document.body.classList.add("overlay-open");
  $("overlay").focus({preventScroll:true});
}
function showOverlay(index){
  var n=ov.frames.length;
  if(!n)return;
  ov.index=(index+n)%n;
  var f=ov.frames[ov.index];
  var entry=ov.entries.get(f);
  var image=$("overlay-img"),request=++ov.imageRequest;
  var status=$("overlay-image-status"),fallback=$("overlay-fallback");
  status.textContent="";
  fallback.hidden=true;
  image.src=f;
  image.decode().catch(function(){
    if(request!==ov.imageRequest||!overlayOpen())return;
    status.textContent=(ov.exact?"引文帧":"证据帧")+"无法读取，文件可能缺失或损坏。";
    fallback.hidden=!ov.exact||!EV[ov.card].frames.some(function(url){return !ov.frames.includes(url);});
  });
  $("overlay-rects").innerHTML=rectsHtml(entry.rects);
  var c=cands[ov.card];
  $("overlay-word").textContent=ov.readOnly?originals[ov.card].word:
    spelling(c)+(edits.has(ov.card)?"（原候选："+c.word+"）":"");
  $("overlay-evidence-kind").textContent=ov.readOnly?(ov.exact?"引文帧":"候选帧"):"";
  $("overlay-count").textContent=(n>1?(ov.index+1)+" / "+n+" · ":"")+entry.label;
  $("overlay-source-text").textContent=entry.texts.size?"OCR："+Array.from(entry.texts).join(" / "):"";
  $("overlay-prev").hidden=n<2;
  $("overlay-next").hidden=n<2;
  syncOverlayPick();
  [ov.index-1,ov.index+1].forEach(function(k){
    var nf=ov.frames[(k+n)%n];
    if(nf&&nf!==f){var pre=new Image();pre.src=nf;}
  });
}
function syncOverlayPick(){
  var b=$("overlay-pick"),ok=exportable(cands[ov.card]),on=checkedState.has(ov.card);
  b.hidden=ov.readOnly;
  b.disabled=!ok;
  b.textContent=!ok?"不可导出":on?"✓ 已勾选（X）":"勾选（X）";
  b.classList.toggle("primary",on);
}
function toggleOverlayPick(){
  if(ov.readOnly||!exportable(cands[ov.card]))return;
  setPicked(ov.card,!checkedState.has(ov.card));
  syncOverlayPick();
}
function closeOverlay(){
  ov.imageRequest++;
  $("overlay").classList.remove("open");
  document.body.classList.remove("overlay-open");
  if(ov.trigger&&ov.trigger.isConnected&&ov.trigger.offsetParent!==null){
    ov.trigger.focus({preventScroll:true});
  }else{focusCard(ov.card,false);}
}
$("overlay").addEventListener("click",function(ev){
  if(ev.target===this||ev.target.classList.contains("overlay-bar"))closeOverlay();
});
$("overlay-close").addEventListener("click",closeOverlay);
$("overlay-fallback").addEventListener("click",function(){
  var ev=EV[ov.card];
  ov.frames=ev.frames.filter(function(url){return !ov.frames.includes(url);});
  ov.entries=ev.entries;
  ov.exact=false;
  showOverlay(0);
  $("overlay").focus({preventScroll:true});
});
$("overlay-pick").addEventListener("click",toggleOverlayPick);
$("overlay-prev").addEventListener("click",function(){showOverlay(ov.index-1);});
$("overlay-next").addEventListener("click",function(){showOverlay(ov.index+1);});

function visibleCards(){
  return [].filter.call(list.querySelectorAll(".card"),function(el){return el.offsetParent!==null;});
}
function moveFocus(card,d){
  var cs=visibleCards();
  if(!cs.length)return;
  var k=card?cs.indexOf(card):-1;
  var next=k<0?cs[d>0?0:cs.length-1]:cs[Math.min(cs.length-1,Math.max(0,k+d))];
  next.focus({preventScroll:true});
  next.scrollIntoView({block:"nearest"});
}
document.addEventListener("keydown",function(ev){
  var t=ev.target;
  if($("review-dialog").open)return;
  var typing=t&&((t.tagName==="INPUT"&&t.type!=="checkbox")||t.tagName==="SELECT"||t.tagName==="TEXTAREA"||t.isContentEditable);
  if(ev.ctrlKey||ev.metaKey||ev.altKey)return;
  if(t===compactBox&&ev.key===" ")return;
  if(overlayOpen()){
    if(typing)return;
    if(ev.key==="ArrowLeft"){ev.preventDefault();showOverlay(ov.index-1);}
    else if(ev.key==="ArrowRight"){ev.preventDefault();showOverlay(ov.index+1);}
    else if(ev.key==="Escape"){ev.preventDefault();closeOverlay();}
    else if(ev.key==="x"||ev.key==="X"){ev.preventDefault();toggleOverlayPick();}
    else if(ev.key==="Tab"){
      var buttons=$("overlay").querySelectorAll("button:not([hidden]):not(:disabled)");
      if(t===$("overlay")||(ev.shiftKey?t===buttons[0]:t===buttons[buttons.length-1])){
        ev.preventDefault();
        buttons[ev.shiftKey?buttons.length-1:0].focus();
      }
    }
    return;
  }
  if(typing){
    if(ev.key==="Escape"&&t.id==="q")t.blur();
    return;
  }
  var card=t&&t.closest?t.closest(".card"):null;
  var key=ev.key;
  if(key==="/"){ev.preventDefault();$("q").focus();$("q").select();}
  else if(key==="v"||key==="V"){ev.preventDefault();setCompact(!compactBox.checked);}
  else if(key==="j"||key==="J"){ev.preventDefault();moveFocus(card,1);}
  else if(key==="k"||key==="K"){ev.preventDefault();moveFocus(card,-1);}
  else if(card&&(key==="x"||key==="X"||(key===" "&&t===card))){
    ev.preventDefault();
    var i=parseInt(card.dataset.i,10);
    setPicked(i,!checkedState.has(i));
  }
  else if(card&&(key==="o"||key==="O"||(key==="Enter"&&t===card))){
    ev.preventDefault();
    openOverlay(parseInt(card.dataset.i,10));
  }
});

var topBar=document.querySelector(".top");
var dockPanel=document.querySelector(".export");
var narrow=window.matchMedia("(max-width:959px)");
function syncLayout(){
  var root=document.documentElement.style;
  var sticky=getComputedStyle(topBar).position==="sticky";
  root.setProperty("--top-stick",(sticky?topBar.offsetHeight:0)+"px");
  root.setProperty("--dock-h",(narrow.matches?dockPanel.offsetHeight:0)+"px");
}
if(window.ResizeObserver){var ro=new ResizeObserver(syncLayout);ro.observe(topBar);ro.observe(dockPanel);}
window.addEventListener("resize",syncLayout);
syncLayout();

var scan=report.scan||{};
function scanBounds(scan){
  return (scan.truncated?"已截断：计划 "+scan.framesTotal+" / 全片 "+scan.framesPlanned+" 帧；采样至 "+fmtTime(scan.sampledThroughMs):"未标记截断")+
    (scan.framesFailed?"；失败 "+scan.framesFailed+" 帧":"");
}
if(sources.size){
  var srcList=$("source-list");
  sources.forEach(function(source){
    var item=document.createElement("li"),s=source.scan;
    item.textContent=source.label+" · "+fmtTime(source.durationMs)+" · "+s.framesScanned+" / "+s.framesTotal+
      " 帧 · fps "+source.fps+" · "+source.model+" · "+source.region.mode+" · "+scanBounds(s);
    srcList.appendChild(item);
  });
  $("batch-sources").hidden=false;
}
function srcRow(k,v){return "<dt>"+k+"</dt><dd>"+esc(v)+"</dd>";}
$("src-name").textContent=(report.video||"")+
  (!report.aiEnabled?" · "+(report.aiStatus==="failed"?"AI 失败":report.aiStatus==="pending"?"AI 待完成":report.aiStatus==="cancelled"?"AI 已取消":"未启用 AI")+"，仅规则评分":"")+
  (scan.truncated?" · 扫描已截断":"")+(scan.framesFailed?" · 部分帧失败":"");
$("src-name").title=$("src-name").textContent;
$("source").innerHTML=
  srcRow("视频",report.video||"—")+
  srcRow("扫描",(scan.framesScanned!=null?scan.framesScanned+" / "+(scan.framesTotal||0)+" 帧 · ":"")+(sources.size?"见逐视频扫描范围":"fps "+report.fps))+
  (sources.size?"":srcRow("OCR",report.model||"—")+
  srcRow("区域",report.region?report.region.mode+(report.region.mode==="custom"?" · "+[report.region.x1,report.region.y1,report.region.x2,report.region.y2].join(", "):""):"未记录")+
  srcRow("扫描边界",scanBounds(scan)))+
  srcRow("AI 筛选",report.aiEnabled?(report.aiModel||"已启用"):(report.aiStatus==="failed"?"失败；仅规则评分":report.aiStatus==="pending"?"待完成；仅规则评分":report.aiStatus==="cancelled"?"已取消；仅规则评分":"未启用；仅规则评分"))+
  (report.aiBatchSize?srcRow("AI 每批上限",report.aiBatchSize+" 个候选词"):"")+
  srcRow("推荐线",line+" 分")+
  srcRow("生成于",String(report.createdAt||"—").replace("T"," "));

$("ai-filter").checked=HAS_AI_RESULTS;
$("ai-filter").disabled=!HAS_AI_RESULTS;
renderPhoneticReview();
refresh();
})();
</script>
</body>
</html>
"""
