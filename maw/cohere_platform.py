"""Select only the Nano runtime a machine can plausibly use; no downloads here."""
from __future__ import annotations

import functools
import platform
import re
import shutil
import subprocess
import sys

from maw.gui_platform import creationflags, startupinfo

ENGINE = "cohere-transcribe-nano"


# Nano locks the PyTorch cu130 wheel. Use the Windows CUDA 13.0 GA
# R580 driver baseline, not the Linux driver number or the branch name alone.
# https://docs.nvidia.com/datacenter/tesla/tesla-release-notes-580-65-06/index.html
_MIN_WINDOWS_CUDA_DRIVER = (580, 88)


@functools.lru_cache(maxsize=1)
def cuda_fallback_reason() -> str:
    """Return the Windows CUDA preflight rejection, or an empty string if eligible."""
    executable = shutil.which("nvidia-smi")
    if not executable:
        return "未检测到可用的 NVIDIA CUDA 驱动"
    unknown = "无法确认 NVIDIA 显卡或驱动版本"
    try:
        output = subprocess.check_output(
            [executable, "--query-gpu=compute_cap,driver_version", "--format=csv,noheader"],
            text=True, timeout=3, startupinfo=startupinfo(), creationflags=creationflags(),
            stderr=subprocess.DEVNULL,
        )
        # Keep capability and driver from the same row. Do not use a second
        # GPU to qualify the default device used by the existing CUDA worker.
        capability, driver = (field.strip() for field in output.splitlines()[0].split(","))
        cap = re.fullmatch(r"([0-9]{1,2})\.[0-9]{1,2}", capability)
        version = re.fullmatch(r"([0-9]{3,5})\.([0-9]{1,3})", driver)
        if not cap or not version:
            return unknown
        if int(cap[1]) < 8:
            return "检测到的 NVIDIA 显卡不满足 BF16 要求"
        if (int(version[1]), int(version[2])) < _MIN_WINDOWS_CUDA_DRIVER:
            minimum = ".".join(map(str, _MIN_WINDOWS_CUDA_DRIVER))
            return f"NVIDIA 驱动 {driver} 低于 CUDA 13.0 要求（{minimum} 或更高）"
        return ""
    except (OSError, ValueError, IndexError, subprocess.SubprocessError):
        return unknown


def backend() -> str:
    arch = platform.machine().lower()
    if sys.platform == "darwin" and arch in {"arm64", "aarch64"}:
        major = platform.mac_ver()[0].split(".")[0]
        return "mlx" if major.isdigit() and int(major) >= 14 else ""
    if sys.platform == "win32" and arch in {"amd64", "x86_64"}:
        return "gguf" if cuda_fallback_reason() else "cuda"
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
