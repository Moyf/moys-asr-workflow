"""Optional Cohere Nano recognition in a child, then Qwen alignment in its own runtime."""

from __future__ import annotations

import importlib.util
import json
import os
import subprocess
import tempfile
import wave
from collections.abc import Callable, Sequence
from pathlib import Path

from maw import cohere_platform
from maw.alignment_models import (
    QWEN_FORCED_ALIGNER_MODEL_ID, QWEN_FORCED_ALIGNER_REF,
    resolve_alignment_model_path, resolve_model_cache_root,
)
from maw.gui_platform import creationflags, startupinfo
from maw.language import timestamp_items_cover_text
from maw.local_asr import (
    LocalAsrError, LocalTranscription, _extract_audio_for_local,
    _group_qwen_zero_width_items, _restore_qwen_alignment_text,
)
from maw.timestamp_alignment import QwenForcedAlignerBackend

COHERE_ENGINE = "cohere-transcribe-nano"
COHERE_MODEL = "CohereLabs/cohere-transcribe-2.0-nano"
MAX_CHUNK_SECONDS = 30


def _pcm16_mono(path: Path) -> bool:
    try:
        with wave.open(str(path), "rb") as audio:
            return (audio.getframerate(), audio.getnchannels(), audio.getsampwidth()) == (16_000, 1, 2)
    except (wave.Error, EOFError):
        return False


def _recognize(python: Path, model: Path, audio: Path, output: Path, seconds: int, emit: Callable[[str], None]) -> None:
    # The child exits before the Qwen model is loaded; neither Python packages
    # nor GPU allocations are shared. Inherit the Launcher process group for cancellation.
    worker = Path(__file__).with_name("cohere_nano_worker.py")
    env = {**os.environ, "HF_HUB_OFFLINE": "1", "TRANSFORMERS_OFFLINE": "1", "PYTHONIOENCODING": "utf-8"}
    for key in ("PYTHONPATH", "PYTHONHOME", "VIRTUAL_ENV"):
        env.pop(key, None)
    command = [str(python), "-I", "-X", "utf8", "-u", str(worker), str(model), str(audio), str(output), str(seconds)]
    with subprocess.Popen(
        command, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL,
        text=True, encoding="utf-8", errors="replace", env=env, startupinfo=startupinfo(), creationflags=creationflags(),
    ) as process:
        try:
            assert process.stdout is not None
            last = ""
            for line in process.stdout:
                if line.strip():
                    last = line.strip()
                    emit(last)
            if code := process.wait():
                if not last:
                    last = "子进程未返回诊断。请检查 NVIDIA 驱动与 CUDA 运行环境。"
                raise LocalAsrError(f"Cohere Nano 识别失败（0x{code & 0xffffffff:08X}）：{last[-500:]}")
        finally:
            if process.poll() is None:
                process.kill()


class CohereNanoEngine:
    model = COHERE_MODEL

    def __init__(self, *, model=None, model_path=None, device="auto", forced_aligner=None, model_cache_root=None):
        self.selected_model = model
        self.model_path = model_path
        self.device = device
        self.forced_aligner = forced_aligner
        self.cache = model_cache_root

    def transcribe(
        self, audio_path: Path, *, language: str | None = None, batch_size_s: int = MAX_CHUNK_SECONDS,
        hotwords: Sequence[str] = (), on_event=None, ffmpeg_path=None, ffprobe_path=None,
    ) -> LocalTranscription:
        selected = cohere_platform.backend()
        if (language or "zh").lower() != "zh" or hotwords:
            raise LocalAsrError("Cohere Nano Beta 只支持普通话，不支持热词。")
        if selected in {"mlx", "gguf"}:
            from maw.cohere_native import transcribe_native

            if self.device not in ({"auto", "cpu"} if selected == "gguf" else {"auto", "mps"}):
                raise LocalAsrError("请将 Cohere Nano 的计算设备设为自动，以使用当前机器的后端。")
            return transcribe_native(
                selected, audio_path, self.model_path, self.cache,
                emit=on_event or (lambda _: None), ffmpeg_path=ffmpeg_path,
            )
        if selected != "cuda" or self.device not in ("auto", "cuda"):
            raise LocalAsrError("Cohere Nano Beta 需要 macOS 14+ Apple 芯片 Mac 或 Windows x64；建议计算设备选自动。")
        explicit = self.model_path or (self.selected_model if self.selected_model not in (None, COHERE_MODEL) else None)
        model_dir = Path(explicit).expanduser() if explicit else self._cached_model()
        if model_dir is None or not model_dir.is_dir():
            raise LocalAsrError("请先在 Launcher 下载 Cohere Transcribe 2 Nano，或用 --model-path 指定本地快照。")
        python = Path(os.environ.get("MAW_COHERE_PYTHON", ""))
        if not python.is_file():
            raise LocalAsrError("未找到独立的 Cohere Nano 运行环境，请先安装，或设置 MAW_COHERE_PYTHON。")
        aligner = resolve_alignment_model_path(
            QWEN_FORCED_ALIGNER_MODEL_ID,
            "" if str(self.forced_aligner or "") in ("", QWEN_FORCED_ALIGNER_REF) else self.forced_aligner,
            model_cache_root=self.cache,
        )
        if not Path(aligner).is_dir():
            raise LocalAsrError("Cohere Nano 需要共享的 Qwen3 Forced Aligner，请先在「AI 模型」下载对齐模型。")
        if importlib.util.find_spec("qwen_asr") is None:
            raise LocalAsrError("未找到 Qwen 字词对齐运行环境。请先安装普通本地 ASR 运行环境，并使用它启动此命令。")
        seconds = min(MAX_CHUNK_SECONDS, max(1, int(batch_size_s)))
        emit = on_event or (lambda _: None)
        with tempfile.TemporaryDirectory(prefix="maw-cohere-") as scratch:
            tmp = Path(scratch)
            audio = audio_path
            if not _pcm16_mono(audio):
                audio = tmp / "pcm.wav"
                _extract_audio_for_local(str(audio_path), str(audio), ffmpeg_path=ffmpeg_path)
            result = tmp / "transcripts.jsonl"
            emit("[local] 加载 Cohere Nano（阶段 1/2，仅使用本地权重）……")
            _recognize(python, model_dir, audio, result, seconds, emit)
            emit("[local] Nano 已退出，正在使用 Qwen Forced Aligner 对齐（阶段 2/2）……")
            backend = QwenForcedAlignerBackend(model_path=aligner, model_cache_root=self.cache, device="cuda")
            return self._align(audio, result, seconds, tmp / "align.wav", backend, emit)

    def _cached_model(self) -> Path | None:
        # Managed Qwen workers do not include host Launcher/runtime modules.
        from maw.cohere_nano_download import cache_candidates, is_nano_model
        return next((p for p in cache_candidates(resolve_model_cache_root(self.cache)) if is_nano_model(p)), None)

    def _align(self, audio, result, seconds, span, backend, emit) -> LocalTranscription:
        segments, all_items = [], []
        with wave.open(str(audio), "rb") as source, result.open(encoding="utf-8") as records:
            total = source.getnframes()
            cursor = 0
            for index, line in enumerate(records, start=1):
                record = json.loads(line)
                stop = min(total, cursor + 16_000 * seconds)
                text = record["text"]
                if (
                    stop <= cursor or record["start_frame"] != cursor or record["end_frame"] != stop
                    or not isinstance(text, str)
                ):
                    raise LocalAsrError("Cohere Nano 输出的音频窗口不完整。")
                start_frame, cursor = cursor, stop
                if not text.strip():  # Silence still advances the absolute sample offset.
                    continue
                source.setpos(start_frame)
                with wave.open(str(span), "wb") as target:
                    target.setparams((1, 2, 16_000, 0, "NONE", "not compressed"))
                    target.writeframes(source.readframes(stop - start_frame))
                emit(f"[aligner] 正在对齐第 {index} 段（{stop / 16_000:.1f}/{total / 16_000:.1f}s）")
                tokens = backend.align(span, text, language="zh")
                start, end = round(start_frame / 16), round(stop / 16)
                # Milliseconds are rounded independently at window edges. Beyond a single
                # millisecond the alignment describes audio outside the supplied window.
                if any(t.start < 0 or t.end < t.start or t.end > end - start + 1 for t in tokens):
                    raise LocalAsrError(f"第 {index} 段 Qwen 时间码超出音频窗口。")
                items = [
                    {"text": token.text, "start": min(end, start + token.start), "end": min(end, start + token.end)}
                    for token in tokens
                ]
                if any(item["end"] < item["start"] or item["start"] < start for item in items) or any(
                    curr["start"] < prev["start"] or curr["end"] < prev["end"] for prev, curr in zip(items, items[1:])
                ):
                    raise LocalAsrError(f"第 {index} 段 Qwen 时间码顺序异常。")
                complete = timestamp_items_cover_text(text, items)
                items, mapped = _restore_qwen_alignment_text(text, items)
                items = _group_qwen_zero_width_items(items, "continuous")
                if not complete or not mapped or not items or "".join(item["text"] for item in items) != text:
                    raise LocalAsrError(f"第 {index} 段 Qwen 时间码未覆盖完整 Nano 原文；未输出不完整字幕。")
                segments.append({"text": text, "start": items[0]["start"], "end": items[-1]["end"], "items": items})
                all_items.extend(items)
            if cursor != total:
                raise LocalAsrError("Cohere Nano 未读取到音频末尾。")
        return LocalTranscription(
            "".join(s["text"] for s in segments), "zh", all_items, segments, COHERE_MODEL,
            "hint", "continuous", "char" if all_items else "unknown", preserve_punctuation=True,
        )
