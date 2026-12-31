"""Select only the Nano runtime a machine can plausibly use; no downloads here."""
from __future__ import annotations

import functools
import os
import platform
import re
import shutil
import subprocess
import sys
from collections.abc import Mapping

from maw.gui_platform import creationflags, startupinfo

ENGINE = "cohere-transcribe-nano"


# Nano locks the PyTorch cu130 wheel. Use the Windows CUDA 13.0 GA
# R580 driver baseline, not the Linux driver number or the branch name alone.
# https://docs.nvidia.com/datacenter/tesla/tesla-release-notes-580-65-06/index.html
_MIN_WINDOWS_CUDA_DRIVER = (580, 88)


_PCI_BUS_ID = re.compile(r"([0-9a-fA-F]{4,8}):([0-9a-fA-F]{2}):([0-9a-fA-F]{2})\.([0-7])")
_GPU_UUID = re.compile(r"GPU-[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}")


def _visible_device(rows: list[list[str]], first: str | None, order: str) -> list[str] | None:
    # NVML's listing order is not CUDA's default FASTEST_FIRST order. A full
    # GPU UUID is unambiguous; for numeric masks require PCI_BUS_ID ordering
    # (except for a genuinely single GPU). Do not guess from a raw row index.
    if first is not None and _GPU_UUID.fullmatch(first):
        matches = [row for row in rows if row[0] == first]
        return matches[0] if len(matches) == 1 else None
    if first is not None and not re.fullmatch(r"[0-9]+", first):
        return None
    ordinal = int(first) if first is not None else 0
    if order == "PCI_BUS_ID":
        addresses = [_PCI_BUS_ID.fullmatch(row[1]) for row in rows]
        if any(address is None for address in addresses):
            return None
        keys = [tuple(int(part, 16) for part in address.groups()) for address in addresses if address]
        if len(set(keys)) != len(rows):
            return None
        rows = [row for _, row in sorted(zip(keys, rows))]
    elif len(rows) != 1:
        return None
    return rows[ordinal] if ordinal < len(rows) else None


def cuda_fallback_reason(environment: Mapping[str, str] | None = None) -> str:
    """Return the Windows CUDA preflight rejection, or an empty string if eligible."""
    env = os.environ if environment is None else environment
    return _cuda_fallback_reason(env.get("CUDA_VISIBLE_DEVICES"), env.get("CUDA_DEVICE_ORDER", ""))


@functools.lru_cache(maxsize=4)
def _cuda_fallback_reason(mask: str | None, order: str) -> str:
    first = mask.split(",", 1)[0] if mask is not None else None
    if first in ("", "-1"):
        return "CUDA_VISIBLE_DEVICES 已隐藏 NVIDIA 显卡"
    unknown = "无法确认 NVIDIA 显卡或驱动版本"
    visible_unknown = "无法确认 CUDA_VISIBLE_DEVICES 或 CUDA_DEVICE_ORDER 指定的 NVIDIA 显卡"
    # Preserve the existing unmasked, default-order preflight. Only request
    # identities when an explicit mask or nondefault ordering needs mapping.
    explicit = mask is not None or order not in ("", "FASTEST_FIRST")
    if explicit and first is not None and not (_GPU_UUID.fullmatch(first) or re.fullmatch(r"[0-9]+", first)):
        return visible_unknown
    if explicit and order not in ("", "FASTEST_FIRST", "PCI_BUS_ID"):
        return visible_unknown
    executable = shutil.which("nvidia-smi")
    if not executable:
        return "未检测到可用的 NVIDIA CUDA 驱动"
    try:
        fields = "uuid,pci.bus_id,compute_cap,driver_version" if explicit else "compute_cap,driver_version"
        output = subprocess.check_output(
            [executable, f"--query-gpu={fields}", "--format=csv,noheader"],
            text=True, timeout=3, startupinfo=startupinfo(), creationflags=creationflags(),
            stderr=subprocess.DEVNULL,
        )
        rows = [[field.strip() for field in row.split(",")] for row in output.splitlines() if row.strip()]
        if explicit:
            if not rows or any(len(row) != 4 for row in rows):
                return visible_unknown
            visible = _visible_device(rows, first, order)
            if visible is None:
                return visible_unknown
            capability, driver = visible[2:]
        else:
            # Keep capability and driver from the same row. Do not use a
            # second GPU to qualify the default CUDA worker device.
            capability, driver = rows[0]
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


def backend(environment: Mapping[str, str] | None = None) -> str:
    arch = platform.machine().lower()
    if sys.platform == "darwin" and arch in {"arm64", "aarch64"}:
        major = platform.mac_ver()[0].split(".")[0]
        return "mlx" if major.isdigit() and int(major) >= 14 else ""
    if sys.platform == "win32" and arch in {"amd64", "x86_64"}:
        return "gguf" if cuda_fallback_reason(environment) else "cuda"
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
