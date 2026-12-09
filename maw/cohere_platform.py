"""Select only the Nano runtime a machine can plausibly use; no downloads here."""
from __future__ import annotations

import functools
import platform
import shutil
import subprocess
import sys

from maw.gui_platform import creationflags, startupinfo

ENGINE = "cohere-transcribe-nano"


@functools.lru_cache(maxsize=1)
def _nvidia_bf16() -> bool:
    executable = shutil.which("nvidia-smi")
    if not executable:
        return False
    try:
        output = subprocess.check_output(
            [executable, "--query-gpu=compute_cap", "--format=csv,noheader"],
            text=True, timeout=3, startupinfo=startupinfo(), creationflags=creationflags(),
            stderr=subprocess.DEVNULL,
        )
        # The CUDA worker uses device zero; do not claim BF16 from an unrelated
        # second card when the default device cannot run the locked runtime.
        return int(output.splitlines()[0].strip().split(".")[0]) >= 8
    except (OSError, ValueError, IndexError, subprocess.SubprocessError):
        return False


def backend() -> str:
    arch = platform.machine().lower()
    if sys.platform == "darwin" and arch in {"arm64", "aarch64"}:
        major = platform.mac_ver()[0].split(".")[0]
        return "mlx" if major.isdigit() and int(major) >= 14 else ""
    if sys.platform == "win32" and arch in {"amd64", "x86_64"}:
        return "cuda" if _nvidia_bf16() else "gguf"
    return ""


def adapter(selected: str):
    if selected == "mlx":
        from maw import cohere_mlx_runtime
        return cohere_mlx_runtime
    if selected == "gguf":
        from maw import cohere_gguf_runtime
        return cohere_gguf_runtime
    if selected == "cuda":
        from maw import cohere_runtime
        return cohere_runtime
    raise ValueError("Cohere Nano Beta 目前仅支持 macOS 14+ Apple 芯片 Mac 和 Windows x64。")


def profile(selected: str) -> tuple[str, str]:
    return {
        "mlx": ("Apple MLX", "940 MB"),
        "gguf": ("GGUF / CPU", "504 MB"),
        "cuda": ("NVIDIA CUDA + Qwen", "912 MB"),
    }.get(selected, ("", ""))
