"""Standalone local-files-only inference subprocess; no MAW/Qwen dependencies here."""

from __future__ import annotations

import json
import sys
import wave
from collections.abc import Callable
from pathlib import Path


# CohereLabs/cohere-transcribe-2.0-nano, BF16 model used in the Mandarin benchmark.
MODEL_REVISION = "5c711e69110b7a9759876fe2e1ad4d831ab7bdc8"


def check_model(model_path: Path) -> None:
    config = json.loads((model_path / "config.json").read_text(encoding="utf-8"))
    if (
        config.get("model_type") != "cohere_asr_v2"
        or config.get("encoder_config", {}).get("hidden_size") != 768
        or (model_path / "model.safetensors").stat().st_size != 912_147_414
    ):
        raise ValueError("请选择完整的 Cohere Transcribe 2 Nano BF16 模型目录（不是 2B）。")


def transcribe_windows(audio_path: Path, output_path: Path, seconds: int, recognize: Callable[[bytes], str]) -> None:
    if not 1 <= seconds <= 30:
        raise ValueError("Nano 音频窗口必须在 1–30 秒之间。")
    with wave.open(str(audio_path), "rb") as source, output_path.open("x", encoding="utf-8") as output:
        if (source.getnchannels(), source.getsampwidth(), source.getframerate()) != (1, 2, 16_000):
            raise ValueError("Cohere Nano 需要 16 kHz 单声道 PCM。")
        total = source.getnframes()
        start = 0
        while start < total:
            raw = source.readframes(seconds * 16_000)
            stop = start + len(raw) // 2
            if stop <= start:
                raise ValueError("PCM 音频提前结束。")
            text = recognize(raw)
            output.write(json.dumps({"start_frame": start, "end_frame": stop, "text": text}, ensure_ascii=False) + "\n")
            print(f"[local] Nano 中文识别：{stop / 16_000:.1f}/{total / 16_000:.1f}s", flush=True)
            start = stop


def check_eos(sequences, eos_token_id) -> None:
    """Single-window greedy decoding must finish, not silently stop at the token cap."""
    eos = {eos_token_id} if isinstance(eos_token_id, int) else set(eos_token_id or ())
    if len(sequences) != 1 or int(sequences[0][-1]) not in eos:
        raise RuntimeError("Cohere Nano 未完整解码音频窗口；请缩短 --batch-size-s 后重试。")


def load_recognizer(model_path: Path) -> Callable[[bytes], str]:
    check_model(model_path)
    import numpy as np
    import torch
    from transformers import AutoModelForSpeechSeq2Seq, AutoProcessor

    if sys.platform != "win32" or not torch.cuda.is_available() or not torch.cuda.is_bf16_supported(including_emulation=False):
        raise RuntimeError("Cohere Nano Beta 需要 Windows 和支持 BF16 的 NVIDIA CUDA 显卡。")
    processor = AutoProcessor.from_pretrained(str(model_path), local_files_only=True, trust_remote_code=False)
    model = AutoModelForSpeechSeq2Seq.from_pretrained(
        str(model_path), local_files_only=True, trust_remote_code=False, dtype=torch.bfloat16, use_kernels=False,
    ).to("cuda:0").eval()

    def recognize(pcm: bytes) -> str:
        audio = np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32768
        with torch.inference_mode():
            inputs = processor.apply_transcription_request(audio, language="zh").to(model.device, dtype=model.dtype)
            generated = model.generate(**inputs, num_beams=1, do_sample=False, max_new_tokens=256, return_alignment_logits=False)
            # Do not use native timestamp chunks as the source text. They can silently drop Mandarin characters.
            sequences = getattr(generated, "sequences", generated)
            check_eos(sequences, model.generation_config.eos_token_id)
            texts = processor.decode(
                sequences, skip_special_tokens=True,
                audio_chunk_index=inputs["audio_chunk_index"],
            )
        if len(texts) != 1 or not isinstance(texts[0], str):
            raise RuntimeError("Cohere Nano 未返回该音频窗口的完整文本。")
        return texts[0]

    return recognize


if __name__ == "__main__":
    try:
        model, audio, output = map(Path, sys.argv[1:4])
        transcribe_windows(audio, output, int(sys.argv[4]), load_recognizer(model))
    except (ImportError, RuntimeError, ValueError, OSError) as exc:
        print(f"Cohere Nano：{exc}", file=sys.stderr)
        sys.exit(1)
