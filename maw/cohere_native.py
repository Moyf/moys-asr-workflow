"""Normalize native MLX/GGUF output without silently losing words or timecodes."""
from __future__ import annotations

import json
import os
import subprocess
import tempfile
import unicodedata
import wave
from pathlib import Path

from maw import cohere_platform
from maw.gui_platform import creationflags, startupinfo
from maw.language import timestamp_items_cover_text
from maw.local_asr import (
    LocalAsrError, LocalTranscription, _extract_audio_for_local,
    _group_qwen_zero_width_items, _restore_qwen_alignment_text,
)

from maw.cohere_asr import COHERE_MODEL, _pcm16_mono


def verified_result(payload, duration_ms: int) -> LocalTranscription:
    if not isinstance(payload, dict) or not isinstance(payload.get("text"), str) or not isinstance(payload.get("items"), list):
        raise LocalAsrError("Cohere Nano 未返回可识别的文本和时间码。")
    text, items = payload["text"], payload["items"]
    if not text.strip() and not items:
        return LocalTranscription("", "zh", [], [], COHERE_MODEL, "hint", "continuous", "unknown", True)
    prev_start = prev_end = 0
    for item in items:
        if not isinstance(item, dict) or not isinstance(item.get("text"), str):
            raise LocalAsrError("Cohere Nano 时间码格式无效。")
        start, end = item.get("start"), item.get("end")
        if not (
            type(start) is int and type(end) is int and prev_start <= start <= end <= duration_ms
            and prev_end <= end
        ):
            raise LocalAsrError("Cohere Nano 时间码超出音频范围或顺序无效。")
        prev_start, prev_end = start, end
    if not timestamp_items_cover_text(text, items):
        raise LocalAsrError("Cohere Nano 时间码未覆盖完整原文；未输出缺字字幕。")
    if "".join(item["text"] for item in items) == text:
        restored, complete = items, True
    else:
        # The forced-alignment text restorer attaches punctuation to the
        # matching speech item. Do not pass it separate punctuation/space
        # tokens as well, or they can be duplicated in the restored transcript.
        spoken = [
            item for item in items
            if any(not c.isspace() and not unicodedata.category(c).startswith("P") for c in item["text"])
        ]
        restored, complete = _restore_qwen_alignment_text(text, spoken)
    restored = _group_qwen_zero_width_items(restored, "continuous")
    if not complete or not restored or "".join(item["text"] for item in restored) != text:
        raise LocalAsrError("Cohere Nano 的字词时间码与原文不一致。")
    segment = {"text": text, "start": restored[0]["start"], "end": restored[-1]["end"], "items": restored}
    return LocalTranscription(text, "zh", restored, [segment], COHERE_MODEL, "hint", "continuous", "word", True)


def transcribe_native(
    selected, audio, model_path, model_cache_root, *, emit, ffmpeg_path=None,
) -> LocalTranscription:
    runtime = cohere_platform.adapter(selected)
    model = str(model_path or runtime.cached_nano_model(model_cache_root) or "")
    if not model or not runtime.is_nano_model(model):
        raise LocalAsrError("请先在 Launcher 为当前机器准备 Cohere Nano 权重。")
    status = runtime.managed_runtime_status(model_cache_root)
    if not status.ready:
        raise LocalAsrError(status.detail or "请先为当前机器安装 Cohere Nano 运行环境。")
    with tempfile.TemporaryDirectory(prefix="maw-nano-native-") as scratch:
        path = Path(scratch)
        if not _pcm16_mono(audio):
            pcm = path / "pcm.wav"
            _extract_audio_for_local(str(audio), str(pcm), ffmpeg_path=ffmpeg_path)
            audio = pcm
        with wave.open(str(audio), "rb") as source:
            duration = round(source.getnframes() / 16)
        result = path / "recognition.json"
        executable = Path(status.python_path)
        emit(f"[local] Cohere Nano：{cohere_platform.profile(selected)[0]} · 普通话")
        if selected == "gguf":
            try:
                runtime.recognize(executable, Path(model), audio, result, on_event=emit)
            except (OSError, RuntimeError) as exc:
                raise LocalAsrError(f"Cohere Nano 转写失败：{exc}") from exc
        else:
            _run_native(runtime.recognition_command(executable, Path(model), audio, result), result, emit)
        try:
            return verified_result(json.loads(result.read_text(encoding="utf-8")), duration)
        except (OSError, ValueError) as exc:
            raise LocalAsrError("Cohere Nano 输出无法读取。") from exc


def _run_native(args, result, emit):
    env = {**os.environ, "HF_HUB_OFFLINE": "1", "TRANSFORMERS_OFFLINE": "1"}
    for key in ("PYTHONPATH", "PYTHONHOME", "VIRTUAL_ENV"):
        env.pop(key, None)
    with subprocess.Popen(
        args, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL,
        text=True, encoding="utf-8", errors="replace", env=env,
        startupinfo=startupinfo(), creationflags=creationflags(),
    ) as proc:
        try:
            assert proc.stdout is not None
            last = ""
            for line in proc.stdout:
                if line.strip():
                    last = line.strip()
                    emit(last)
            if proc.wait() or not result.is_file():
                raise LocalAsrError(f"Cohere Nano 转写失败：{last[-500:] or '未收到结果。'}")
        finally:
            if proc.poll() is None:
                proc.kill()
