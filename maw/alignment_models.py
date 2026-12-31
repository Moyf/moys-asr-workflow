"""Optional local alignment-model registry, discovery, and preparation.

The alignment models intentionally live outside the ordinary ASR model list.
They are shared components: Qwen3-ASR can use the same Forced Aligner that is
also used for MOSS, an imported SRT, or a project whose item timings were lost.
Keeping the registry here avoids coupling the post-processing toolbox to one
particular transcription provider.
"""

from __future__ import annotations

import importlib.util
import json
import os
import shutil
import tarfile
import tempfile
import threading
import time
from collections.abc import Callable, Iterable, Mapping
from dataclasses import dataclass
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

from maw.app_paths import default_app_data_root


def resolve_model_cache_root(configured: str | Path | None = None) -> Path:
    """Resolve the shared model cache without importing the host GUI runtime.

    Alignment workers are copied into the managed local runtime as a small
    ``maw`` package.  Keeping this path helper dependency-free lets those
    workers use the same cache even though the host-only RuntimeSpec modules
    are not part of the managed environment.
    """
    override = str(configured or "").strip() or os.environ.get("MAW_MODEL_CACHE_ROOT", "").strip()
    if override:
        return Path(override).expanduser().resolve(strict=False)
    return default_app_data_root() / "model-cache"


def model_cache_environment(model_cache_root: str | Path | None = None) -> dict[str, str]:
    root = resolve_model_cache_root(model_cache_root)
    huggingface = root / "huggingface"
    modelscope = root / "modelscope"
    return {
        "MAW_MODEL_CACHE_ROOT": str(root),
        # 保持与模型 worker 的安全下载策略一致。
        "HF_HUB_DISABLE_XET": "1",
        "HF_HOME": str(huggingface),
        "HF_HUB_CACHE": str(huggingface / "hub"),
        "HUGGINGFACE_HUB_CACHE": str(huggingface / "hub"),
        "MODELSCOPE_CACHE": str(modelscope),
        "MODELSCOPE_HOME": str(modelscope),
    }


QWEN_FORCED_ALIGNER_MODEL_ID = "qwen3-forced-aligner-0.6b"
QWEN_FORCED_ALIGNER_REF = "Qwen/Qwen3-ForcedAligner-0.6B"
FIRERED_ASR2_CTC_MODEL_ID = "firered-asr2-ctc"
FIRERED_ASR2_CTC_REF = FIRERED_ASR2_CTC_MODEL_ID
FIRERED_ASR2_CTC_ARCHIVE = "sherpa-onnx-fire-red-asr2-ctc-zh_en-int8-2026-02-25.tar.bz2"
FIRERED_ASR2_CTC_DIRECTORY = FIRERED_ASR2_CTC_ARCHIVE.removesuffix(".tar.bz2")
FIRERED_ASR2_CTC_URL = (
    "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/"
    f"{FIRERED_ASR2_CTC_ARCHIVE}"
)
FIRERED_ASR2_CTC_MODEL_FILE = "model.int8.onnx"
FIRERED_ASR2_CTC_TOKENS_FILE = "tokens.txt"


AlignmentEvent = Callable[[str], None]
AlignmentProgress = Callable[[Mapping[str, object]], None]


@dataclass(frozen=True, slots=True)
class AlignmentModelConfig:
    id: str
    label: str
    engine: str
    model_ref: str
    runtime_packages: tuple[str, ...]
    note: str
    estimated_size: str
    languages: tuple[str, ...]
    device_support: str = ""
    resource_level: str = ""
    supports_word_timestamps: bool = True


@dataclass(frozen=True, slots=True)
class AlignmentModelStatus:
    model_id: str
    engine: str
    model_ref: str
    status: str
    runtime_available: bool
    installed: bool
    path: str = ""
    detail: str = ""
    runtime_source: str = "current"
    runtime_python: str = ""
    installed_size: str = ""

    def to_payload(self) -> dict[str, object]:
        return {
            "id": self.model_id,
            "modelId": self.model_id,
            "engine": self.engine,
            "modelRef": self.model_ref,
            "status": self.status,
            "runtimeAvailable": self.runtime_available,
            "installed": self.installed,
            "path": self.path,
            "detail": self.detail,
            "installedSize": self.installed_size,
            "runtimeSource": self.runtime_source,
            "runtimePython": self.runtime_python,
        }


ALIGNMENT_MODELS: tuple[AlignmentModelConfig, ...] = (
    AlignmentModelConfig(
        id=QWEN_FORCED_ALIGNER_MODEL_ID,
        label="Qwen3-ForcedAligner 0.6B",
        engine="qwen",
        model_ref=QWEN_FORCED_ALIGNER_REF,
        runtime_packages=("qwen_asr", "torch"),
        note="文本 + 音频输入，输出字词级时间码；与 Qwen Local 共用 Hugging Face 缓存。",
        estimated_size="1.7G+",
        languages=("zh", "yue", "en", "ja", "ko", "fr", "de", "es"),
        device_support="gpu_preferred",
        resource_level="medium",
    ),
    AlignmentModelConfig(
        id=FIRERED_ASR2_CTC_MODEL_ID,
        label="FireRedASR2-CTC（CPU）",
        engine="firered",
        model_ref=FIRERED_ASR2_CTC_REF,
        runtime_packages=("sherpa_onnx", "soundfile"),
        note="sherpa-onnx int8 CTC；可独立运行，也可将识别 token 与已有稿件对齐。",
        estimated_size="0.9G",
        languages=("zh", "en"),
        device_support="cpu",
        resource_level="low",
    ),
)


def alignment_model_by_id(model_id: str) -> AlignmentModelConfig:
    normalized = normalize_alignment_model_id(model_id)
    for model in ALIGNMENT_MODELS:
        if model.id == normalized:
            return model
    raise ValueError(f"未知的对齐模型：{model_id}")


def normalize_alignment_model_id(model_id: str) -> str:
    value = str(model_id or "").strip().casefold().replace("_", "-")
    aliases = {
        "": "",
        "none": "",
        "off": "",
        "qwen": QWEN_FORCED_ALIGNER_MODEL_ID,
        "qwen3-forced-aligner": QWEN_FORCED_ALIGNER_MODEL_ID,
        "qwen3-forced-aligner-0.6b": QWEN_FORCED_ALIGNER_MODEL_ID,
        QWEN_FORCED_ALIGNER_REF.casefold(): QWEN_FORCED_ALIGNER_MODEL_ID,
        "fire-red": FIRERED_ASR2_CTC_MODEL_ID,
        "firered": FIRERED_ASR2_CTC_MODEL_ID,
        "firered-asr2": FIRERED_ASR2_CTC_MODEL_ID,
        "firered-asr2-ctc": FIRERED_ASR2_CTC_MODEL_ID,
    }
    return aliases.get(value, value)


def configured_alignment_model_paths(env_path: Path) -> dict[str, str]:
    """Read saved manual alignment-model directories."""
    from maw.gui_config import load_env
    try:
        saved = json.loads(os.environ.get("MAW_GUI_ALIGNMENT_MODEL_PATHS")
                           or load_env(env_path).get("MAW_GUI_ALIGNMENT_MODEL_PATHS", "{}"))
    except (TypeError, ValueError):
        return {}
    valid = {model.id for model in ALIGNMENT_MODELS}
    return {key: value.strip() for key, value in saved.items()
            if key in valid and isinstance(value, str) and value.strip()
            and not any(c in value for c in "\x00\n\r")} if isinstance(saved, dict) else {}


def alignment_models_payload(
    model_cache_root: str | Path | None = None,
    *,
    runtime_available: bool | None = None,
    runtime_source: str = "current",
    runtime_python: str = "",
    model_paths: Mapping[str, str] | None = None,
) -> list[dict[str, object]]:
    payload: list[dict[str, object]] = []
    for model in ALIGNMENT_MODELS:
        item: dict[str, object] = {
            "id": model.id,
            "modelId": model.id,
            "customPath": (model_paths or {}).get(model.id, ""),
            "engine": model.engine,
            "modelRef": model.model_ref,
            "label": model.label,
            "note": model.note,
            "estimatedSize": model.estimated_size,
            "deviceSupport": model.device_support,
            "resourceLevel": model.resource_level,
            "supportsWordTimestamps": model.supports_word_timestamps,
            "languages": list(model.languages),
            "runtimePackages": list(model.runtime_packages),
        }
        item.update(
            inspect_alignment_model(
                model.id,
                (model_paths or {}).get(model.id, ""),
                model_cache_root=model_cache_root,
                runtime_available=runtime_available,
                runtime_source=runtime_source,
                runtime_python=runtime_python,
            ).to_payload()
        )
        payload.append(item)
    return payload


def inspect_alignment_model(
    model_id: str,
    model_path: str | Path = "",
    *,
    model_cache_root: str | Path | None = None,
    runtime_available: bool | None = None,
    runtime_source: str = "current",
    runtime_python: str = "",
) -> AlignmentModelStatus:
    model = alignment_model_by_id(model_id)
    if runtime_available is None:
        runtime_available = not _missing_runtime_packages(model.runtime_packages)
    try:
        explicit = _normalise_path(model_path)
    except (OSError, RuntimeError, ValueError):
        return _status(model, "path_invalid", runtime_available, False, Path(str(model_path).strip()),
                       "所选对齐模型目录路径无效或无法解析。", runtime_source, runtime_python)
    if explicit is not None and not explicit.is_dir():
        return _status(model, "path_invalid", runtime_available, False, explicit, "所选对齐模型目录不存在，或不是文件夹。", runtime_source, runtime_python)
    if explicit is not None:
        problem = manual_alignment_directory_error(model, explicit)
        if problem:
            return _status(model, "path_invalid", runtime_available, False, explicit, problem, runtime_source, runtime_python)
        found = explicit
    else:
        found = find_alignment_model_path(model.id, model_cache_root=model_cache_root)
    if not runtime_available:
        return _status(
            model,
            "runtime_missing",
            False,
            found is not None,
            found,
            f"缺少对齐模型依赖：{', '.join(model.runtime_packages)}。请先安装本地模型支持。",
            runtime_source,
            runtime_python,
        )
    if found is None:
        return _status(model, "missing", True, False, None, "尚未检测到对齐模型；可点击下载。", runtime_source, runtime_python)
    detail = "已使用指定的对齐模型目录。" if explicit is not None else "已检测到对齐模型。"
    return _status(model, "installed", True, True, found, detail, runtime_source, runtime_python)


def find_alignment_model_path(
    model_id: str,
    *,
    model_cache_root: str | Path | None = None,
) -> Path | None:
    model = alignment_model_by_id(model_id)
    if model.engine == "qwen":
        return _find_qwen_model(model.model_ref, model_cache_root)
    root = resolve_model_cache_root(model_cache_root) / "aligners"
    candidates = (
        root / FIRERED_ASR2_CTC_DIRECTORY,
        root / FIRERED_ASR2_CTC_MODEL_ID,
        resolve_model_cache_root(model_cache_root) / FIRERED_ASR2_CTC_DIRECTORY,
    )
    for candidate in candidates:
        if _model_files_present(model, candidate):
            return candidate.resolve(strict=False)
    return None


def resolve_alignment_model_path(
    model_id: str,
    model_path: str | Path = "",
    *,
    model_cache_root: str | Path | None = None,
) -> Path | str:
    model = alignment_model_by_id(model_id)
    try:
        explicit = _normalise_path(model_path)
    except (OSError, RuntimeError, ValueError) as error:
        raise FileNotFoundError("所选对齐模型目录路径无效或无法解析。") from error
    if explicit is not None:
        problem = manual_alignment_directory_error(model, explicit)
        if problem:
            raise FileNotFoundError(problem)
        return explicit
    found = find_alignment_model_path(model.id, model_cache_root=model_cache_root)
    if found is not None:
        return found
    if model.engine == "qwen":
        # Qwen's loader can download on demand. The cache environment is still
        # supplied by the caller, so this path reuses the normal QwenLocal cache.
        return model.model_ref
    raise FileNotFoundError(f"尚未下载对齐模型：{model.label}")


def prepare_alignment_model(
    model_id: str,
    *,
    model_path: str | Path = "",
    model_cache_root: str | Path | None = None,
    on_event: AlignmentEvent | None = None,
    on_progress: AlignmentProgress | None = None,
    cancel_event: threading.Event | None = None,
) -> AlignmentModelStatus:
    """Download one alignment model and return its freshly scanned status."""
    model = alignment_model_by_id(model_id)
    if on_progress:
        on_progress({"kind": "phase", "phase": "check_cache", "component": model.label, "message": "正在检查对齐模型目录与缓存……"})
    status = inspect_alignment_model(model.id, model_path, model_cache_root=model_cache_root)
    if status.status == "installed":
        if on_progress:
            on_progress({"kind": "phase", "phase": "cached", "component": model.label, "message": "已复用本地对齐模型。"})
        return status
    if status.status in {"runtime_missing", "path_invalid"}:
        raise RuntimeError(status.detail)
    emit = on_event or (lambda _message: None)
    stop = cancel_event or threading.Event()
    emit(f"[aligner] 正在准备 {model.label}（{model.estimated_size}）……")
    if model.engine == "qwen":
        _download_qwen(model.model_ref, model_cache_root, emit, on_progress, stop)
    else:
        _download_firered(model_cache_root, emit, on_progress, stop)
    emit(f"[aligner] 正在检查 {model.label} 文件完整性……")
    if on_progress is not None:
        on_progress({"kind": "phase", "phase": "verify", "component": model.label,
                     "message": f"正在检查 {model.label} 文件完整性……"})
    result = inspect_alignment_model(model.id, model_path, model_cache_root=model_cache_root)
    if not result.installed:
        raise RuntimeError(f"对齐模型下载完成但未通过完整性检查：{result.detail}")
    emit(f"[aligner] {model.label} 已准备完成。")
    return result


def _status(
    model: AlignmentModelConfig,
    status: str,
    runtime_available: bool,
    installed: bool,
    path: Path | None,
    detail: str,
    runtime_source: str,
    runtime_python: str,
) -> AlignmentModelStatus:
    return AlignmentModelStatus(
        model.id,
        model.engine,
        model.model_ref,
        status,
        bool(runtime_available),
        bool(installed),
        str(path or ""),
        detail,
        runtime_source,
        runtime_python,
        _installed_model_size(path) if installed else "",
    )


def _download_qwen(
    model_ref: str,
    model_cache_root: str | Path | None,
    emit: AlignmentEvent,
    on_progress: AlignmentProgress | None,
    cancel_event: threading.Event,
) -> None:
    from maw.hub_download import prepare_hub_snapshot

    if cancel_event.is_set():
        raise RuntimeError("对齐模型准备已取消。")
    emit(f"[aligner] 正在准备 {model_ref}（Hugging Face 失败时自动回退 ModelScope）……")
    snapshot = prepare_hub_snapshot(
        model_ref,
        model_cache_root=model_cache_root,
        emit=emit,
        cancel_event=cancel_event,
    )
    if cancel_event.is_set():
        raise RuntimeError("对齐模型准备已取消。")
    if on_progress is not None:
        file_count, total_size = _cache_snapshot([snapshot.path])
        source_label = {"huggingface": "Hugging Face", "modelscope": "ModelScope"}.get(
            snapshot.source, "本地缓存"
        )
        on_progress({
            "message": f"[aligner] {source_label}缓存已写入 {file_count} 个文件 / {_format_bytes(total_size)}。",
            "fileCount": file_count,
            "currentBytes": total_size,
        })


def _download_firered(
    model_cache_root: str | Path | None,
    emit: AlignmentEvent,
    on_progress: AlignmentProgress | None,
    cancel_event: threading.Event,
) -> None:
    cache_root = resolve_model_cache_root(model_cache_root)
    target_root = cache_root / "aligners"
    target_root.mkdir(parents=True, exist_ok=True)
    final_dir = target_root / FIRERED_ASR2_CTC_DIRECTORY
    if _model_files_present(alignment_model_by_id(FIRERED_ASR2_CTC_MODEL_ID), final_dir):
        return
    archive_dir = target_root / "downloads"
    archive_dir.mkdir(parents=True, exist_ok=True)
    archive_path = archive_dir / FIRERED_ASR2_CTC_ARCHIVE
    partial = archive_path.with_suffix(archive_path.suffix + ".part")
    emit(f"[aligner] 正在下载 FireRedASR2-CTC：{FIRERED_ASR2_CTC_URL}")
    if on_progress:
        on_progress({"kind": "phase", "phase": "connect", "source": "GitHub", "component": "FireRedASR2-CTC", "message": "正在连接 GitHub 下载源……"})
    request = Request(FIRERED_ASR2_CTC_URL, headers={"User-Agent": "MAW/aligner"})
    downloaded = 0
    last_report = 0.0
    reported_bytes = 0

    def report(total: int) -> None:
        nonlocal last_report, reported_bytes
        if on_progress is None:
            return
        now = time.monotonic()
        elapsed = now - last_report
        rate = int((downloaded - reported_bytes) / elapsed) if elapsed >= 0.5 else 0
        last_report, reported_bytes = now, downloaded
        known = total > 0 and downloaded <= total
        on_progress({
            "kind": "transfer", "component": "FireRedASR2-CTC", "source": "GitHub",
            "message": f"GitHub · FireRedASR2-CTC：已下载 {_format_bytes(downloaded)}"
            + (f" / {_format_bytes(total)}（{100 * downloaded // total}%）" if known else ""),
            "currentBytes": downloaded,
            **({"bytesPerSecond": rate} if rate > 0 else {}),
            **({"totalBytes": total, "percent": 100 * downloaded / total} if known else {}),
        })

    try:
        with urlopen(request, timeout=60) as response, partial.open("wb") as handle:  # noqa: S310 - fixed official URL
            length = response.headers.get("Content-Length", "")
            total = int(length) if length.isascii() and length.isdecimal() and len(length) < 20 else 0
            # Start measuring only once headers arrive, not during DNS/connect.
            last_report = time.monotonic()
            report(total)
            read_chunk = getattr(response, "read1", response.read)
            while True:
                if cancel_event.is_set():
                    raise RuntimeError("对齐模型准备已取消。")
                chunk = read_chunk(1024 * 1024)
                if cancel_event.is_set():
                    raise RuntimeError("对齐模型准备已取消。")
                if not chunk:
                    break
                handle.write(chunk)
                downloaded += len(chunk)
                if time.monotonic() - last_report >= 0.5:
                    report(total)
            if total and downloaded < total:
                raise OSError(f"下载中断：只收到 {downloaded} / {total} 字节。")
            if downloaded != reported_bytes:
                report(total)
        if cancel_event.is_set():
            raise RuntimeError("对齐模型准备已取消。")
        partial.replace(archive_path)
    except RuntimeError:
        # Cancellation is deliberately allowed to keep its user-facing error
        # while still removing the partial archive.
        partial.unlink(missing_ok=True)
        raise
    except (HTTPError, URLError, OSError) as error:
        partial.unlink(missing_ok=True)
        raise RuntimeError(f"FireRed 模型下载失败：{error}") from error
    emit("[aligner] 下载完成，正在解压 FireRedASR2-CTC……")
    if on_progress is not None:
        on_progress({"kind": "phase", "phase": "extract", "component": "FireRedASR2-CTC",
                     "message": "正在解压 FireRedASR2-CTC……"})
    temp_parent = Path(tempfile.mkdtemp(prefix=".firered-extract-", dir=target_root))
    try:
        with tarfile.open(archive_path, mode="r:bz2") as archive:
            _validate_tar_members(archive, temp_parent)
            archive.extractall(temp_parent)
        extracted = _find_firered_extracted_root(temp_parent)
        if extracted is None:
            raise RuntimeError("FireRed 压缩包中未找到 model.int8.onnx 和 tokens.txt。")
        if final_dir.exists():
            # Another preparation process won the race; retain its complete
            # directory and discard only our private extraction directory.
            if not _model_files_present(alignment_model_by_id(FIRERED_ASR2_CTC_MODEL_ID), final_dir):
                raise RuntimeError(f"FireRed 目标目录已存在但不完整：{final_dir}")
        else:
            os.replace(str(extracted), str(final_dir))
    finally:
        shutil.rmtree(temp_parent, ignore_errors=True)
        archive_path.unlink(missing_ok=True)
    if on_progress is not None:
        on_progress({
            "message": "[aligner] FireRed 模型解压完成。",
            "currentBytes": _cache_snapshot([final_dir])[1],
        })


def _validate_tar_members(archive: tarfile.TarFile, root: Path) -> None:
    root_resolved = root.resolve()
    for member in archive.getmembers():
        if member.issym() or member.islnk():
            raise RuntimeError("FireRed 模型压缩包包含不支持的链接文件。")
        candidate = (root / member.name).resolve(strict=False)
        try:
            candidate.relative_to(root_resolved)
        except ValueError as error:
            raise RuntimeError("FireRed 模型压缩包包含越界路径。") from error


def _find_firered_extracted_root(root: Path) -> Path | None:
    candidates = [root, *[path for path in root.rglob("*") if path.is_dir()]]
    for candidate in candidates:
        if (candidate / FIRERED_ASR2_CTC_MODEL_FILE).is_file() and (candidate / FIRERED_ASR2_CTC_TOKENS_FILE).is_file():
            return candidate
    return None


def _find_qwen_model(model_ref: str, model_cache_root: str | Path | None) -> Path | None:
    if "/" not in model_ref:
        return None
    found = _find_qwen_model_in_huggingface_cache(model_ref, model_cache_root)
    if found is not None:
        return found
    # ModelScope 回退下载写入 <缓存根>/modelscope 的仓库同样有效。
    return _find_qwen_model_in_modelscope_cache(model_ref, model_cache_root)


def _find_qwen_model_in_huggingface_cache(model_ref: str, model_cache_root: str | Path | None) -> Path | None:
    from maw.prepare_recovery import snapshot_pending

    if snapshot_pending(model_cache_root, "huggingface", model_ref):
        return None
    owner, name = model_ref.split("/", 1)
    repo_name = f"models--{owner}--{name}"
    for cache_root in _huggingface_cache_roots(model_cache_root):
        repo = cache_root / repo_name
        snapshots = repo / "snapshots"
        if snapshots.is_dir():
            candidates = [path for path in snapshots.iterdir() if path.is_dir() and _model_files_present(alignment_model_by_id(QWEN_FORCED_ALIGNER_MODEL_ID), path)]
            if candidates:
                return max(candidates, key=lambda path: path.stat().st_mtime).resolve(strict=False)
        if _model_files_present(alignment_model_by_id(QWEN_FORCED_ALIGNER_MODEL_ID), repo):
            return repo.resolve(strict=False)
    return None


def _find_qwen_model_in_modelscope_cache(model_ref: str, model_cache_root: str | Path | None) -> Path | None:
    from maw.hub_download import modelscope_repo_id

    from maw.prepare_recovery import snapshot_pending

    model = alignment_model_by_id(QWEN_FORCED_ALIGNER_MODEL_ID)
    ref = modelscope_repo_id(model_ref)
    if snapshot_pending(model_cache_root, "modelscope", ref):
        return None
    parts = [part for part in ref.split("/") if part]
    if not parts:
        return None
    joined = "--".join(parts) if len(parts) == 2 else ""
    for root in _modelscope_cache_roots(model_cache_root):
        candidates = [
            root.joinpath(*parts),
            root / "models" / Path(*parts),
            root / "hub" / Path(*parts),
        ]
        if joined:
            candidates.extend([root / joined, root / "models" / joined, root / "hub" / joined])
        for candidate in candidates:
            snapshots = candidate / "snapshots"
            if snapshots.is_dir():
                revisions = [
                    path for path in snapshots.iterdir()
                    if path.is_dir() and _model_files_present(model, path)
                ]
                if revisions:
                    return max(revisions, key=lambda path: path.stat().st_mtime).resolve(strict=False)
            if _model_files_present(model, candidate):
                return candidate.resolve(strict=False)
    return None


def _modelscope_cache_roots(model_cache_root: str | Path | None) -> list[Path]:
    roots: list[Path] = []
    for key in ("MODELSCOPE_CACHE", "MODELSCOPE_HOME"):
        value = os.environ.get(key, "").strip()
        if value:
            roots.append(Path(value).expanduser())
    roots.append(resolve_model_cache_root(model_cache_root) / "modelscope")
    roots.append(Path.home() / ".cache" / "modelscope" / "hub")
    return _unique_paths(roots)


def _huggingface_cache_roots(model_cache_root: str | Path | None) -> list[Path]:
    roots: list[Path] = []
    for key in ("HF_HUB_CACHE", "HUGGINGFACE_HUB_CACHE"):
        value = os.environ.get(key, "").strip()
        if value:
            roots.append(Path(value).expanduser())
    home = os.environ.get("HF_HOME", "").strip()
    if home:
        roots.append(Path(home).expanduser() / "hub")
    cache_env = model_cache_environment(model_cache_root)
    roots.extend((Path(cache_env["HF_HUB_CACHE"]), resolve_model_cache_root(model_cache_root)))
    roots.append(Path.home() / ".cache" / "huggingface" / "hub")
    return _unique_paths(roots)


def manual_alignment_directory_error(model: AlignmentModelConfig, path: Path) -> str:
    """Validate required configuration, tokenizer files, and weight shards."""
    def present(name: str) -> bool:
        file = path / name
        return file.is_file() and file.stat().st_size > 0

    try:
        required = ((FIRERED_ASR2_CTC_MODEL_FILE, FIRERED_ASR2_CTC_TOKENS_FILE)
                    if model.engine == "firered" else
                    ("config.json", "preprocessor_config.json", "tokenizer_config.json"))
        missing = [name for name in required if not present(name)]
        if missing:
            return "对齐模型目录缺少或文件为空：" + "、".join(missing)
        if model.engine == "firered":
            return ""
        for name in required:
            config = json.loads((path / name).read_text(encoding="utf-8"))
            if not isinstance(config, dict):
                return "对齐模型配置格式无效：" + name
            if name == "config.json":
                # As with explicit ASR models, reject an identified different
                # family; leave absent family metadata to the actual loader.
                model_type = str(config.get("model_type") or "")
                architectures = config.get("architectures")
                if isinstance(architectures, (list, tuple)):
                    architectures = " ".join(str(item) for item in architectures)
                else:
                    architectures = str(architectures or "")
                fingerprint = f"{model_type} {architectures}".casefold()
                if fingerprint.strip() and "qwen" not in fingerprint:
                    return "对齐模型 config.json 的模型类型与 Qwen 对齐器不匹配。"
        if present("tokenizer.json"):
            tokenizer_file = "tokenizer.json"
        elif present("vocab.json") and present("merges.txt"):
            tokenizer_file = "vocab.json"
        else:
            return "对齐模型目录缺少分词文件：tokenizer.json，或 vocab.json 与 merges.txt。"
        if not isinstance(json.loads((path / tokenizer_file).read_text(encoding="utf-8")), dict):
            return "对齐模型分词文件格式无效：" + tokenizer_file

        # from_pretrained() loads standard filenames from the selected directory,
        # not arbitrary checkpoints or another model in a nested directory.
        has_weights = False
        for filename in ("model.safetensors", "pytorch_model.bin"):
            has_weights = has_weights or present(filename)
            index = path / (filename + ".index.json")
            if not index.exists() and not index.is_symlink():
                continue
            if not index.is_file():
                return "对齐模型权重索引格式无效：" + index.name
            manifest = json.loads(index.read_text(encoding="utf-8"))
            weights = manifest.get("weight_map") if isinstance(manifest, dict) else None
            if not isinstance(weights, dict) or not weights:
                return "对齐模型权重索引格式无效：" + index.name
            for name in weights.values():
                # Index paths must stay in this directory. HF cache snapshots
                # legitimately use symlink files, so do not require that the
                # resolved shard target also lies inside the snapshot.
                if (not isinstance(name, str) or not name or any(c in name for c in "/\\:\x00\n\r")
                        or name in {".", ".."} or Path(name).suffix != Path(filename).suffix):
                    return "对齐模型权重索引包含无效文件路径。"
                if not present(name):
                    return "对齐模型目录缺少或分片为空：" + name
            has_weights = True
        if not has_weights:
            return "对齐模型目录缺少非空模型权重（例如 model.safetensors）或有效权重索引。"
        return ""
    except (OSError, RuntimeError, ValueError, TypeError, AttributeError):
        return "对齐模型配置无法读取或 JSON 格式无效。"


def _model_files_present(model: AlignmentModelConfig, path: Path) -> bool:
    if not path.is_dir():
        return False
    if model.engine == "firered":
        return all((path / name).is_file() and (path / name).stat().st_size > 0 for name in (FIRERED_ASR2_CTC_MODEL_FILE, FIRERED_ASR2_CTC_TOKENS_FILE))
    try:
        return any(
            child.is_file() and child.stat().st_size > 0 and child.suffix.casefold() in {".safetensors", ".bin", ".pt", ".pth"}
            for child in path.rglob("*")
        ) and any((path / name).is_file() for name in ("config.json", "preprocessor_config.json", "tokenizer_config.json"))
    except OSError:
        return False


def _missing_runtime_packages(packages: Iterable[str]) -> tuple[str, ...]:
    missing: list[str] = []
    for package in packages:
        try:
            if importlib.util.find_spec(package) is None:
                missing.append(package)
        except (ImportError, ModuleNotFoundError, ValueError):
            missing.append(package)
    return tuple(missing)


def _normalise_path(value: str | Path) -> Path | None:
    text = str(value or "").strip()
    return Path(text).expanduser().resolve(strict=False) if text else None


def _unique_paths(paths: Iterable[Path]) -> list[Path]:
    result: list[Path] = []
    seen: set[str] = set()
    for path in paths:
        key = str(path.resolve(strict=False)).casefold()
        if key not in seen:
            seen.add(key)
            result.append(path)
    return result


def _cache_snapshot(paths: Iterable[Path]) -> tuple[int, int]:
    files = 0
    size = 0
    pending = list(paths)
    visited: set[str] = set()
    while pending:
        path = pending.pop()
        try:
            key = str(path.resolve(strict=False)).casefold()
            if key in visited:
                continue
            visited.add(key)
            if path.is_file():
                files += 1
                size += path.stat().st_size
            elif path.is_dir():
                pending.extend(path.iterdir())
        except (OSError, RuntimeError):
            # An unrelated broken or cyclic link must not make size reporting
            # fail for an otherwise valid model directory.
            continue
    return files, size


def _format_bytes(value: int) -> str:
    if value >= 1024**3:
        return f"{value / 1024**3:.2f} GB"
    if value >= 1024**2:
        return f"{value / 1024**2:.1f} MB"
    if value >= 1024:
        return f"{value / 1024:.1f} KB"
    return f"{value} B"


def _installed_model_size(path: Path | None) -> str:
    if path is None:
        return ""
    _file_count, total_size = _cache_snapshot([path])
    return _format_bytes(total_size) if total_size else ""


__all__ = [
    "ALIGNMENT_MODELS",
    "AlignmentModelConfig",
    "AlignmentModelStatus",
    "FIRERED_ASR2_CTC_ARCHIVE",
    "FIRERED_ASR2_CTC_DIRECTORY",
    "FIRERED_ASR2_CTC_MODEL_ID",
    "FIRERED_ASR2_CTC_MODEL_FILE",
    "FIRERED_ASR2_CTC_REF",
    "FIRERED_ASR2_CTC_TOKENS_FILE",
    "FIRERED_ASR2_CTC_URL",
    "QWEN_FORCED_ALIGNER_MODEL_ID",
    "QWEN_FORCED_ALIGNER_REF",
    "alignment_model_by_id",
    "alignment_models_payload",
    "find_alignment_model_path",
    "inspect_alignment_model",
    "normalize_alignment_model_id",
    "prepare_alignment_model",
    "resolve_alignment_model_path",
]
