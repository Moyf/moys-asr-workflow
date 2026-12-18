"""Standalone Apple Silicon Nano model transfer and recognition worker."""
from __future__ import annotations

import hashlib
import json
import math
import os
import sys
import urllib.request
import wave
from pathlib import Path

MODEL = "mlx-community/cohere-transcribe-2.0-nano-bf16"
REVISION = "c1deba980735741aa1bbfc82dd915a97aeb04154"
FILES = {
    "config.json": (2217, "d014b58f4c9fec2c13971308dabde191ec28eacf"),
    "processor_config.json": (1187, "4a1748576c0244f653a3ca291a5f387b19f66460"),
    "tokenizer.json": (1816684, "16371a71ddd4380f565fff11ee3faed9a746fc43"),
    "model.safetensors": (938978199, "bc24faf2d56b6b2f0c2d566d1380905b2974d52a7e0d48f9955bc3fa44af5aaa"),
}


def is_nano_model(path):
    if not path:
        return False
    try:
        root = Path(path)
        cfg = json.loads((root / "config.json").read_text(encoding="utf-8"))
        return (
            cfg["model_type"] == "cohere_asr_v2"
            and cfg["encoder_config"]["hidden_size"] == 768
            and cfg["decoder_config"]["num_hidden_layers"] == 4
            and all((root / name).is_file() and (root / name).stat().st_size == size
                    for name, (size, _) in FILES.items())
            and {file.name for file in root.glob("*.safetensors")} == {"model.safetensors"}
        )
    except (OSError, KeyError, ValueError, TypeError):
        return False


def _digest(size, checksum):
    return hashlib.sha256() if len(checksum) == 64 else hashlib.sha1(
        f"blob {size}\0".encode(), usedforsecurity=False,
    )


def _check_file(path, size, checksum):
    if not path.is_file() or path.stat().st_size != size:
        return False
    digest = _digest(size, checksum)
    with path.open("rb") as stream:
        while block := stream.read(4 << 20):
            digest.update(block)
    return digest.hexdigest() == checksum


def download(root, scratch):
    completed = 0
    total = sum(size for size, _ in FILES.values())
    for name, (size, checksum) in FILES.items():
        target = root / name
        if not _check_file(target, size, checksum):
            partial = scratch / "download.part"
            url = f"https://huggingface.co/{MODEL}/resolve/{REVISION}/{name}"
            digest = _digest(size, checksum)
            count = 0
            print(f"[Nano MLX] {name}: {completed}/{total} bytes", flush=True)
            with urllib.request.urlopen(url, timeout=45) as response, partial.open("wb") as out:
                while block := response.read(1 << 20):
                    if count + len(block) > size:
                        raise ValueError(f"{name}: wrong model file length")
                    digest.update(block)
                    out.write(block)
                    count += len(block)
                    if count % (8 << 20) == 0 and count < size:
                        print(f"[Nano MLX] {name}: {completed + count}/{total} bytes", flush=True)
            if count != size or digest.hexdigest() != checksum:
                raise ValueError(f"{name}: model checksum mismatch")
            os.replace(partial, target)
        completed += size
        print(f"[Nano MLX] {name}: {completed}/{total} bytes", flush=True)


def result_payload(result, duration_ms):
    if not isinstance(result.text, str) or not isinstance(result.segments, list):
        raise ValueError("Nano MLX returned an invalid transcription")
    items = []
    for segment in result.segments:
        words = segment.get("words")
        if not isinstance(words, list):
            raise ValueError("Nano MLX returned no word timestamps")
        for word in words:
            text, start, end = word["word"], float(word["start"]), float(word["end"])
            if (not isinstance(text, str) or not text or not math.isfinite(start) or not math.isfinite(end)
                    or not 0 <= start <= end):
                raise ValueError("Nano MLX returned an invalid word timestamp")
            first, last = round(start * 1000), round(end * 1000)
            # Encoder receptive fields can run past the final PCM sample. Do not
            # silently drop a word or turn a wholly out-of-range word into a match.
            if first >= duration_ms or last > duration_ms + 40:
                raise ValueError("Nano MLX word timestamp outside the audio")
            items.append({"text": text, "start": first, "end": min(last, duration_ms)})
    return {"text": result.text, "items": items}


def verify_runtime():
    import mlx.core as mx
    from mlx_audio.stt.models.cohere_asr_v2 import Model
    from mlx_audio.stt import load

    if not callable(Model.generate) or not callable(load) or not mx.metal.is_available():
        raise RuntimeError("Nano MLX needs an Apple Silicon Metal runtime")
    sample = mx.ones((2, 2), dtype=mx.bfloat16)
    mx.eval(sample @ sample)


def recognize(root, audio, output):
    if not is_nano_model(root):
        raise ValueError("Select the complete Nano MLX BF16 model folder, not the 2B or CUDA folder")
    with wave.open(str(audio), "rb") as media:
        if (media.getnchannels(), media.getsampwidth(), media.getframerate()) != (1, 2, 16000):
            raise ValueError("Nano MLX requires 16 kHz mono PCM")
        duration_ms = round(media.getnframes() / 16)
    os.environ.update(HF_HUB_OFFLINE="1", HF_HUB_DISABLE_TELEMETRY="1", TRANSFORMERS_OFFLINE="1")
    from mlx_audio.stt import load

    model = load(root, strict=True)
    result = model.generate(audio, language="zh", transcript_mode="verbatim", word_timestamps=True)
    payload = result_payload(result, duration_ms)
    with output.open("x", encoding="utf-8") as result_file:
        json.dump(payload, result_file, ensure_ascii=False)


if __name__ == "__main__":
    try:
        action, *args = sys.argv[1:]
        if action == "verify":
            verify_runtime()
        elif action == "download":
            download(*map(Path, args))
        elif action == "recognize":
            recognize(*map(Path, args))
        else:
            raise ValueError("Unknown Nano MLX worker action")
    except (ImportError, RuntimeError, ValueError, OSError, TypeError, KeyError) as error:
        print(json.dumps({"type": "error", "detail": f"Nano MLX: {error}"}, ensure_ascii=False), file=sys.stderr)
        sys.exit(1)
