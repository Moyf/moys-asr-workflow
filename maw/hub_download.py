"""Hugging Face → ModelScope 回退下载助手。

Qwen3-ASR、MOSS-Transcribe-Diarize、Faster-Whisper 与 Qwen3-ForcedAligner
的权重都发布在 Hugging Face Hub，而国内网络直连 huggingface.co 经常失败。
这些仓库在 ModelScope 上均有官方或等价镜像（已逐一核对仓库内容），因此
模型准备统一走这里：先按原 Hugging Face 仓库 ID 下载，连接失败时自动改用
ModelScope 镜像下载；两者都写入 MAW 统一的模型缓存布局
（HF → ``<缓存根>/huggingface/hub``，MS → ``<缓存根>/modelscope``），
已下载完成的文件在重试时按缓存复用。

缓存扫描复用 ``maw.local_models`` 的发现逻辑（函数级导入，避免模块环），
因此 GUI「已安装」检测与本模块的「可加载」判断不会漂移。

与上游加载器一致，单个文件内的字节级续传由 hub 库自行处理；取消依赖
prepare 流程杀掉子进程来实现，本模块只在两次尝试之间响应 cancel_event。
"""

from __future__ import annotations

import inspect
import threading
import time
from contextlib import contextmanager, nullcontext
from contextvars import ContextVar
from collections.abc import Callable, Iterator, Mapping
from dataclasses import dataclass
from functools import wraps
from importlib import import_module
from pathlib import Path

from maw.prepare_recovery import snapshot_attempt, snapshot_pending

HubEvent = Callable[[str], None]

# Only the dedicated Launcher prepare worker opts in. Transcription, CLI and
# unrelated threads keep the upstream progress implementation untouched.
_SnapshotProgress = Callable[[Mapping[str, object]], None]
_prepare_progress: ContextVar[_SnapshotProgress | None] = ContextVar("maw_hub_progress", default=None)


@contextmanager
def reporting_snapshot_progress(emit: _SnapshotProgress, *, funasr: bool = False) -> Iterator[None]:
    token = _prepare_progress.set(emit)
    try:
        with _funasr_modelscope_progress(emit) if funasr else nullcontext():
            yield
    finally:
        _prepare_progress.reset(token)


def _file_progress_class(repo_id: str, emit: _SnapshotProgress) -> type:
    from tqdm.auto import tqdm  # optional dependency of huggingface_hub

    class SnapshotFiles(tqdm):
        def __iter__(self):
            # HF 0.36 exposes the repository iterator, not byte updates for
            # its parallel downloads. Cached files also count as ready.
            total = self.total
            last_count = -1
            last_at = 0.0

            def report(count: int) -> None:
                nonlocal last_count, last_at
                message = f"Hugging Face · {repo_id}：已就绪 {count}" + (f" / {total}" if total else "") + " 个文件"
                emit({"kind": "files", "source": "Hugging Face", "component": repo_id,
                      "filesReady": count, "totalFiles": total, "message": message})
                last_count, last_at = count, time.monotonic()

            count = 0
            report(count)
            for item in super().__iter__():
                count += 1
                if time.monotonic() - last_at >= 0.5:
                    report(count)
                yield item
            if count != last_count:
                report(count)

        def __init__(self, *args, **kwargs):
            # Avoid a duplicate terminal progress bar in the GUI's log pipe.
            super().__init__(*args, **{**kwargs, "disable": True})

    return SnapshotFiles


def _mirror_file_progress(emit: _SnapshotProgress) -> type:
    # In ModelScope Hub 0.2.0, retries credit the existing partial/range
    # again. Even a count below file_size can be wrong (200 then +200 for
    # exactly the same bytes). Use this callback solely to identify files.
    lock = threading.Lock()
    last_name = ""
    last_at = float("-inf")

    class FileProgress:
        def __init__(self, filename: str, file_size: int):
            self.name = str(filename).replace("\\", "/").rsplit("/", 1)[-1][:160]
            self.update(0)

        def update(self, size: int) -> None:
            nonlocal last_name, last_at
            with lock:
                now = time.monotonic()
                if self.name == last_name or now - last_at < 0.5:
                    return
                last_name, last_at = self.name, now
                emit({"kind": "file", "source": "ModelScope", "component": self.name,
                      "message": f"ModelScope · 正在下载 {self.name}……"})

        def end(self) -> None:
            pass  # called before the SDK verifies the file

    return FileProgress


@contextmanager
def _funasr_modelscope_progress(emit: _SnapshotProgress) -> Iterator[None]:
    """Observe FunASR's own downloads, only inside the dedicated prepare subprocess."""
    # FunASR 1.4.2 imports this function inside get_or_download_model_dir,
    # after alias resolution, for the main model and each auxiliary model.
    try:
        module = import_module("modelscope.hub.snapshot_download")
        original = module.snapshot_download
        signature = inspect.signature(original)
    except (ImportError, AttributeError, TypeError, ValueError):
        yield  # Optional SDK or an older API: loading must still work.
        return
    if "progress_callbacks" not in signature.parameters:
        yield
        return

    @wraps(original)
    def download(*args, **kwargs):
        bound = signature.bind(*args, **kwargs)
        existing = bound.arguments.get("progress_callbacks") or ()
        bound.arguments["progress_callbacks"] = [*existing, _mirror_file_progress(emit)]
        repo = next(iter(bound.arguments.values()), "")
        # Resolved Hub IDs only, not user-provided directories or aliases.
        if isinstance(repo, str) and len(repo.split("/")) == 2 and all(repo.split("/")):
            with snapshot_attempt(None, "modelscope", repo):
                return original(*bound.args, **bound.kwargs)
        return original(*bound.args, **bound.kwargs)

    module.snapshot_download = download
    try:
        yield
    finally:
        module.snapshot_download = original


# HF 与 ModelScope 仓库 ID 不同的模型（默认同名，仅组织名不一致时在此登记）。
MODELSCOPE_REPO_ALIASES: dict[str, str] = {
    "OpenMOSS-Team/MOSS-Transcribe-Diarize": "OpenMOSS/MOSS-Transcribe-Diarize",
}


def modelscope_repo_id(hf_repo_id: str) -> str:
    """Return the ModelScope repo id for an HF repo id (identity by default)."""
    repo_id = str(hf_repo_id or "").strip()
    return MODELSCOPE_REPO_ALIASES.get(repo_id, repo_id)


@dataclass(frozen=True, slots=True)
class HubSnapshot:
    """A locally usable model snapshot directory and where it came from."""

    path: Path
    source: str  # "cache" | "huggingface" | "modelscope"


def _cache_environment(model_cache_root: str | Path | None) -> dict[str, str]:
    # 唯一真源在 alignment_models（worker 打包依赖最少的模块）；函数级导入
    # 避免与 ``from maw import hub_download`` 形成模块环。
    from maw.alignment_models import model_cache_environment

    return model_cache_environment(model_cache_root)


def _find_cached_snapshot(
    repo_id: str,
    model_cache_root: str | Path | None,
) -> Path | None:
    from maw.local_models import _find_hub_model

    return _find_hub_model(repo_id, model_cache_root)


def _huggingface_snapshot_download(
    repo_id: str,
    model_cache_root: str | Path | None,
    revision: str = "",
    *,
    verify_interrupted: bool = False,
) -> Path:
    from maw.alignment_models import resolve_model_cache_root

    try:
        from huggingface_hub import snapshot_download  # type: ignore[import-not-found]
    except ImportError as error:
        raise RuntimeError("缺少 huggingface_hub；请先安装本地模型支持。") from error

    cache_env = _cache_environment(model_cache_root)
    hub_cache = Path(cache_env["HF_HUB_CACHE"]) if cache_env.get("HF_HUB_CACHE") else resolve_model_cache_root(model_cache_root)
    hub_cache.mkdir(parents=True, exist_ok=True)
    kwargs: dict[str, object] = {
        "repo_id": repo_id,
        "cache_dir": str(hub_cache),
    }
    if progress := _prepare_progress.get():
        kwargs["tqdm_class"] = _file_progress_class(repo_id, progress)
    if revision:
        kwargs["revision"] = revision
    try:
        path = Path(snapshot_download(**kwargs))
    except TypeError:
        # Older huggingface_hub versions accepted resume_download; newer ones
        # removed it. Keeping no version-specific keyword works for both.
        kwargs["resume_download"] = True
        path = Path(snapshot_download(**kwargs))
    if verify_interrupted:
        # HF 0.36 silently returns an existing (possibly partial) snapshot if
        # the network is offline. For an interrupted preparation, validate the
        # pinned inventory instead of trusting directory existence.
        from huggingface_hub import HfApi
        files = HfApi().list_repo_files(repo_id, revision=path.name)
        if not files or not all((path / filename).is_file() for filename in files):
            raise RuntimeError("上次未完成的 Hugging Face 快照仍缺少文件。")
    return path


def _modelscope_snapshot_download(
    repo_id: str,
    model_cache_root: str | Path | None,
    emit: HubEvent,
) -> Path:
    try:
        from modelscope import snapshot_download  # type: ignore[import-not-found]
    except ImportError as error:
        raise RuntimeError(
            "ModelScope 回退需要 modelscope 包；请先安装本地模型支持。"
        ) from error

    cache_env = _cache_environment(model_cache_root)
    ms_cache = cache_env.get("MODELSCOPE_CACHE") or str(
        Path.home() / ".cache" / "modelscope" / "hub"
    )
    Path(ms_cache).mkdir(parents=True, exist_ok=True)
    ms_repo_id = modelscope_repo_id(repo_id)
    if ms_repo_id != repo_id:
        emit(f"[hub] ModelScope 镜像仓库：{ms_repo_id}")
    # ModelScope 无法对齐 Hugging Face 的 commit pin；镜像仓库由 MS 侧维护，
    # 默认拉取其主版本。cache_dir 布局为 <cache>/models/<owner>--<name>/。
    kwargs = {}
    if (progress := _prepare_progress.get()) and "progress_callbacks" in inspect.signature(snapshot_download).parameters:
        kwargs["progress_callbacks"] = [_mirror_file_progress(progress)]
    return Path(snapshot_download(ms_repo_id, cache_dir=ms_cache, **kwargs))


def _is_cancelled(cancel_event: threading.Event | None) -> bool:
    return cancel_event is not None and cancel_event.is_set()


def prepare_hub_snapshot(
    repo_id: str,
    *,
    model_cache_root: str | Path | None = None,
    emit: HubEvent | None = None,
    cancel_event: threading.Event | None = None,
    revision: str = "",
) -> HubSnapshot:
    """Return a local snapshot dir for ``repo_id``, falling back to ModelScope.

    1. 复用既有缓存（HF / ModelScope，含 funasr 遗留布局）；
    2. Hugging Face ``snapshot_download``（``revision`` 仅在此步生效，用于
       固定默认模型的 commit pin）；
    3. 上一步因网络等原因失败时，ModelScope ``snapshot_download``（镜像
       仓库 ID 由 :data:`MODELSCOPE_REPO_ALIASES` 映射，默认同名；MS 侧
       无法对齐 HF 的 commit pin）。
    """
    repo_id = str(repo_id or "").strip()
    if "/" not in repo_id:
        raise ValueError(f"不是 Hugging Face 仓库 ID：{repo_id}")
    notify = emit or (lambda _message: None)
    if cancel_event is not None and cancel_event.is_set():
        raise RuntimeError("模型准备已取消。")

    progress = _prepare_progress.get()
    if progress:
        progress({"kind": "phase", "phase": "check_cache", "component": repo_id,
                  "message": f"正在检查本地模型缓存：{repo_id}……"})
    cached = _find_cached_snapshot(repo_id, model_cache_root)
    if cached is not None:
        notify(f"[hub] 复用本地已缓存快照：{repo_id}")
        if progress:
            progress({"kind": "phase", "phase": "cached", "component": repo_id,
                      "message": f"复用本地已缓存快照：{repo_id}"})
        return HubSnapshot(cached, "cache")

    hub_error: Exception | None = None
    try:
        notify(f"[hub] 正在从 Hugging Face 下载 {repo_id}……")
        if progress:
            progress({"kind": "phase", "phase": "connect", "source": "Hugging Face",
                      "component": repo_id, "message": "正在等待 Hugging Face 下载响应……"})
        tracked = _prepare_progress.get() or snapshot_pending(model_cache_root, "huggingface", repo_id)
        receipt = snapshot_attempt(model_cache_root, "huggingface", repo_id) if tracked else nullcontext()
        with receipt as interrupted:
            if interrupted:
                path = _huggingface_snapshot_download(repo_id, model_cache_root, revision=revision, verify_interrupted=True)
            else:
                path = _huggingface_snapshot_download(repo_id, model_cache_root, revision=revision)
        notify(f"[hub] Hugging Face 下载完成：{repo_id}")
        return HubSnapshot(path, "huggingface")
    except Exception as error:  # noqa: BLE001 - 回退判断在 except 内分类
        # ``except ... as error`` 在块结束时会解除绑定，需另存供汇总使用。
        hub_error = error
        if _is_cancelled(cancel_event):
            raise RuntimeError("模型准备已取消。") from error

    notify(f"[hub] Hugging Face 下载失败（{hub_error}），改用 ModelScope 镜像……")
    if progress := _prepare_progress.get():
        progress({"kind": "phase", "phase": "fallback", "source": "ModelScope",
                  "component": modelscope_repo_id(repo_id), "message": "Hugging Face 请求失败，改用 ModelScope 镜像。"})
    if _is_cancelled(cancel_event):
        raise RuntimeError("模型准备已取消。")
    try:
        mirror_id = modelscope_repo_id(repo_id)
        if progress:
            progress({"kind": "phase", "phase": "connect", "source": "ModelScope",
                      "component": mirror_id, "message": "正在等待 ModelScope 下载响应……"})
        tracked = _prepare_progress.get() or snapshot_pending(model_cache_root, "modelscope", mirror_id)
        with snapshot_attempt(model_cache_root, "modelscope", mirror_id) if tracked else nullcontext():
            path = _modelscope_snapshot_download(repo_id, model_cache_root, notify)
    except Exception as ms_error:  # noqa: BLE001 - 汇总两侧错误后向用户呈现
        if _is_cancelled(cancel_event):
            raise RuntimeError("模型准备已取消。") from ms_error
        raise RuntimeError(
            "Hugging Face 与 ModelScope 下载均失败。"
            f"Hugging Face：{hub_error}；ModelScope：{ms_error}"
        ) from ms_error
    notify(f"[hub] ModelScope 下载完成：{repo_id}")
    return HubSnapshot(path, "modelscope")


__all__ = [
    "MODELSCOPE_REPO_ALIASES",
    "HubSnapshot",
    "modelscope_repo_id",
    "prepare_hub_snapshot",
]
