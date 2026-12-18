"""Offline bridge for the pinned CrispASR CLI. No Python runtime dependencies."""

from __future__ import annotations

import json
import os
import subprocess
import tempfile
import wave
from pathlib import Path

from maw.gui_platform import creationflags, startupinfo
from maw.local_asr import LocalAsrError


def _command(executable: Path, model: Path, audio: Path, prefix: Path) -> list[str]:
    return [
        str(executable), "--backend", "cohere_v2", "--no-gpu", "-l", "zh",
        "--transcript-mode", "verbatim", "-bs", "1", "-t", str(min(8, os.cpu_count() or 1)),
        "-m", str(model), "-f", str(audio), "-ojf", "-of", str(prefix), "--require-word-timestamps", "--no-auto-aligner",
    ]


def _decode(executable, model, audio, prefix, emit):
    env = {k: v for k, v in os.environ.items() if not k.startswith("CRISPASR_")}
    # The process uses absolute local files and an explicit backend. No auto
    # model spec or remote service, and it inherits the Launcher's process tree.
    env.update(HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1")
    command = _command(executable, model, audio, prefix)
    with subprocess.Popen(
        command, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
        stdin=subprocess.DEVNULL, encoding="utf-8", errors="replace",
        env=env, cwd=prefix.parent, startupinfo=startupinfo(), creationflags=creationflags(),
    ) as proc:
        try:
            assert proc.stdout is not None
            last = ""
            for line in proc.stdout:
                if line.strip():
                    last = line.strip()
                    emit(last)
            if code := proc.wait():
                status = code & 0xffffffff
                if status in (0xC0000135, 0xC000007B):
                    last = "请检查 Microsoft Visual C++ x64 Redistributable；Windows N 还需要 Media Feature Pack。"
                raise LocalAsrError(f"CrispASR CPU 运行失败（0x{status:08X}）：{last[-500:]}")
        finally:
            if proc.poll() is None:
                proc.kill()
    try:
        rows = prefix.with_suffix(".json").read_text(encoding="utf-8")
        return json.loads(rows)["transcription"]
    except (OSError, ValueError, KeyError, TypeError) as exc:
        raise LocalAsrError("CrispASR 未输出有效的离线转写。") from exc


def _normalize(transcription) -> dict:
    if not isinstance(transcription, list):
        raise LocalAsrError("CrispASR 返回的文本或时间码列表无效。")
    if any(not isinstance(r, dict) or not isinstance(r.get("text"), str) for r in transcription):
        raise LocalAsrError("CrispASR 返回的完整识别文本无效。")
    text = "".join(row["text"] for row in transcription).strip()
    items = []
    for segment in transcription:
        words = segment.get("words", [])
        if not isinstance(words, list) or (segment["text"].strip() and not words):
            raise LocalAsrError("CrispASR 没有返回原生字词时间码。")
        items.extend(_timed_words(words))
    return {"text": text, "items": items}


def _timed_words(words):
    items = []
    for row in words:
        if not isinstance(row, dict) or not isinstance(row.get("text"), str):
            raise LocalAsrError("CrispASR 返回的字词记录无效。")
        if not row["text"].strip():
            continue
        offsets = row.get("offsets")
        if not isinstance(offsets, dict):
            raise LocalAsrError("CrispASR 没有返回原生字词时间码。")
        start, end = offsets.get("from"), offsets.get("to")
        if type(start) is not int or type(end) is not int or not 0 <= start <= end:
            raise LocalAsrError("CrispASR 返回的字词时间码无效。")
        items.append({"text": row["text"], "start": start, "end": end})
    return items


# Only split demonstrably silent PCM. No VAD model or amplitude threshold
# means the adapter doesn't discard faint narration, music or background sound.
_SAMPLE_RATE = 16_000
_SCAN_FRAMES = 1_600
_MIN_SILENCE_FRAMES = 2 * _SAMPLE_RATE
_COLLAR_FRAMES = _SAMPLE_RATE // 4


def _speech_spans(audio: Path) -> tuple[int, list[tuple[int, int]]]:
    with wave.open(str(audio), "rb") as source:
        if (source.getnchannels(), source.getsampwidth(), source.getframerate()) != (1, 2, _SAMPLE_RATE):
            raise LocalAsrError("Nano GGUF CPU 需要 16 kHz 单声道 PCM 音频。")
        total = source.getnframes()
        spans = []
        start = last_speech_end = None
        cursor = 0
        while raw := source.readframes(_SCAN_FRAMES):
            end = cursor + len(raw) // 2
            if raw.count(0) != len(raw):
                if start is None:
                    start = max(0, cursor - _COLLAR_FRAMES) if cursor >= _MIN_SILENCE_FRAMES else 0
                elif cursor - last_speech_end >= _MIN_SILENCE_FRAMES:
                    spans.append((start, last_speech_end + _COLLAR_FRAMES))
                    start = cursor - _COLLAR_FRAMES
                last_speech_end = end
            cursor = end
        if cursor != total:
            raise LocalAsrError("Nano GGUF 的 PCM 音频提前结束。")
        if start is not None and last_speech_end is not None:
            stop = last_speech_end + _COLLAR_FRAMES if total - last_speech_end >= _MIN_SILENCE_FRAMES else total
            spans.append((start, stop))
        return total, spans


def _write_span(source: wave.Wave_read, target: Path, start: int, stop: int) -> None:
    source.setpos(start)
    with wave.open(str(target), "wb") as output:
        output.setparams(source.getparams())
        remaining = stop - start
        while remaining:
            payload = source.readframes(min(65_536, remaining))
            if not payload:
                raise LocalAsrError("Nano GGUF 的 PCM 音频窗口提前结束。")
            output.writeframesraw(payload)
            remaining -= len(payload) // 2


def recognize(executable: Path, model: Path, audio: Path, output: Path, *, on_event=None) -> None:
    executable, model, audio = (Path(p).resolve(strict=True) for p in (executable, model, audio))
    emit = on_event or (lambda _: None)
    total, spans = _speech_spans(audio)
    text_parts, items = [], []
    with tempfile.TemporaryDirectory(prefix="maw-nano-gguf-") as tmp, wave.open(str(audio), "rb") as source:
        directory = Path(tmp)
        for index, (start, stop) in enumerate(spans, start=1):
            span = audio if (start, stop) == (0, total) else directory / "span.wav"
            if span != audio:
                _write_span(source, span, start, stop)
            emit(f"[local] Nano GGUF CPU：正在识别并计时 {index}/{len(spans)}（{start / _SAMPLE_RATE:.1f}s）……")
            result = _normalize(_decode(executable, model, span, directory / f"full-{index}", emit))
            text_parts.append(result["text"])
            offset = round(start * 1000 / _SAMPLE_RATE)
            limit = round(stop * 1000 / _SAMPLE_RATE)
            for item_index, item in enumerate(result["items"]):
                first, last = item["start"] + offset, item["end"] + offset
                if last > limit:
                    # The backend reports a 10 ms frame grid. Allow only the
                    # last word to spill at most one frame beyond the PCM.
                    if item_index != len(result["items"]) - 1 or last > limit + 10 or first >= limit:
                        raise LocalAsrError("Nano GGUF 时间码超出音频范围。")
                    last = limit
                items.append({**item, "start": first, "end": last})
    output.write_text(json.dumps({"text": "".join(text_parts), "items": items}, ensure_ascii=False), encoding="utf-8")
