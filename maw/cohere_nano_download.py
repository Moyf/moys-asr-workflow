"""Standalone fixed-manifest model transfer. Invoked only by the user's Prepare action."""
from __future__ import annotations

import hashlib
import json
import os
import sys
import urllib.request
from pathlib import Path

MODEL = "CohereLabs/cohere-transcribe-2.0-nano"
REVISION = "5c711e69110b7a9759876fe2e1ad4d831ab7bdc8"
# Official Git blob IDs for metadata, LFS SHA-256 for the weights.
FILES = {
    "config.json": (1936, "ed1cfecb6d0c82285e3c34eff01438c7fd34f3f2"),
    "processor_config.json": (1187, "4a1748576c0244f653a3ca291a5f387b19f66460"),
    "generation_config.json": (250, "42c2b9b1b90418714b53765425d19b6ebef69ede"),
    "chat_template.jinja": (1921, "b0fb6e41154d035db76b0950b88a1be13495c64a"),
    "tokenizer.json": (1816684, "16371a71ddd4380f565fff11ee3faed9a746fc43"),
    "tokenizer_config.json": (4238, "fe9d73ee297dc8a7f1e8eb8b41d5c123ddfcc838"),
    "special_tokens_map.json": (4086, "33344ee8224d3570e8cb99f7325e278a89139929"),
    "alignment_tokenizer/tokenizer.json": (1639617, "6945f556ff731cf5188098aaefa083aac70f6ad3"),
    "alignment_tokenizer/tokenizer_config.json": (269, "01ee1ee7e4ef6e812a7b5cc8e14b72a440db3a8e"),
    "model.safetensors": (912147414, "4b59b6cec716eb988ac7e2e519293d42c5ddd6c615f58914849508f6d2bedc14"),
}


def is_nano_model(path):
    if not path:
        return False
    root = Path(path)
    try:
        cfg = json.loads((root / "config.json").read_text(encoding="utf-8"))
        return (cfg["model_type"] == "cohere_asr_v2"
                and cfg["encoder_config"]["hidden_size"] == 768
                and cfg["decoder_config"]["num_hidden_layers"] == 4
                and all((root / f).is_file() and (root / f).stat().st_size == size
                        for f, (size, _) in FILES.items()))
    except (OSError, KeyError, ValueError, TypeError):
        return False


def cache_candidates(cache: Path) -> tuple[Path, Path]:
    name = "models--" + MODEL.replace("/", "--")
    return (cache / "cohere-nano" / REVISION, cache / "huggingface" / "hub" / name / "snapshots" / REVISION)


def _hash(size, digest):
    if len(digest) == 64:
        return hashlib.sha256()
    return hashlib.sha1(f"blob {size}\0".encode(), usedforsecurity=False)


def download(root: Path, staging: Path) -> None:
    completed = 0
    total = sum(size for size, _ in FILES.values())
    for name, (size, digest) in FILES.items():
        dst = root / name
        url = f"https://huggingface.co/{MODEL}/resolve/{REVISION}/{name}"
        if dst.is_file() and dst.stat().st_size == size:
            h = _hash(size, digest)
            with dst.open("rb") as f:
                while part := f.read(4 << 20):
                    h.update(part)
            if h.hexdigest() == digest:
                completed += size
                print(f"[Nano] {name} verified: {completed}/{total} bytes", flush=True)
                continue
        dst.parent.mkdir(parents=True, exist_ok=True)
        tmp = staging / "download.part"
        h = _hash(size, digest)
        count = 0
        print(f"[Nano] {name}: {completed}/{total} bytes", flush=True)
        with urllib.request.urlopen(url, timeout=45) as response, tmp.open("wb") as f:
            while part := response.read(1 << 20):
                count += len(part)
                if count > size:
                    raise ValueError(f"{name}: unexpected length")
                h.update(part)
                f.write(part)
                if count // (8 << 20) != (count - len(part)) // (8 << 20) or count == size:
                    print(f"[Nano] {name}: {completed + count}/{total} bytes", flush=True)
        if count != size or h.hexdigest() != digest:
            raise ValueError(f"{name}: download integrity check failed; please retry")
        os.replace(tmp, dst)
        completed += size


if __name__ == "__main__":
    download(Path(sys.argv[1]), Path(sys.argv[2]))
