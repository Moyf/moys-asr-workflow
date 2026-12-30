"""Shared plumbing for user-managed runtimes (local ASR / OCR / moss).

The Launcher installs optional inference dependencies into separate Python
environments under the user's app-data directory instead of growing the
frozen MAW package.  Every managed runtime shares the same lifecycle:

    [Windows 打包] embedded Python 解压 -> get-pip ->
        pip install --target -r frozen txt（引导资产随包分发）
    [unix 打包]   宿主 python3 -m venv -> venv 内 pip 直装同一份 frozen txt
        （不内嵌解释器，产物不携带 unix 用不到的引导资产）
    [源码模式]    零下载 —— 检测开发环境的 uv，直接
        ``uv pip install -r frozen txt --target <site-packages>``，
        自检/worker 复用 MAW 自己的解释器。

``RuntimeSpec`` 声明式描述单个 Runtime（frozen txt 名 / 镜像 / verify 命令 /
关键包目录等）；``ManagedRuntime`` 把生命周期实现一次，local / ocr / moss
各自只提供一份 spec。``maw.runtimes`` 导出 LOCAL / OCR / MOSS 现成实例。
"""

from __future__ import annotations

import json
import os
import queue
import re
import shutil
import subprocess
import sys
import threading
import time
import zipfile
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from threading import Event
from typing import Final, TextIO
from urllib.parse import urlparse

from maw.app_paths import default_app_data_root, default_runtime_directory
from maw.gui_platform import (
    asset_path,
    popen_process_tree,
    process_group_kwargs,
    release_process_tree,
    restore_host_library_path,
    terminate_process_tree,
)
from maw.local_log import redact_sensitive_text
from maw.runtime_manifest import (
    STATUS_BROKEN,
    STATUS_INSTALLING,
    STATUS_READY,
    read_runtime_manifest,
    write_runtime_manifest,
)
from maw.runtime_mirror_picker import FALLBACK_SOURCE, configured_sources, probe_index_reachable, ranked_mirrors
from maw.runtimes import freezer, pathwin

GET_PIP_SCRIPT: Final = "get-pip.py"

# Python 安全团队提供的带独立哈希的引导包；避免沿用 ensurepip 的旧 CA。
PIP_BOOTSTRAP_REQUIREMENT: Final = (
    'pip @ https://files.pythonhosted.org/packages/3f/06/3e4420302363fbb71be3c7f35ce042f54bfca330e3e66b3a2e3c4cca579f/pip-26.2.2-py3-none-any.whl#sha256=fd7f4dfa8190e014013b9f08f3e973f4e4c26ffd179a204895533a7254813a70'
)

# 源码模式对开发环境的硬性要求（uv 用于托管依赖冻结与 --target 安装）。
UV_MISSING_WARNING: Final = (
    "未检测到 uv。源码模式安装/修复运行环境需要它——"
    'Windows PowerShell 执行 powershell -c "irm https://astral.sh/uv/install.ps1 | iex"；'
    "macOS / Linux 执行 curl -LsSf https://astral.sh/uv/install.sh | sh；"
    "安装后重启 MAW 再重试。"
)

RuntimeEvent = Callable[[str, int | None, str], None]
RuntimeLine = Callable[[str], bool | None]


class ManagedRuntimeError(RuntimeError):
    """Raised when a managed runtime cannot be installed or used."""


class RuntimeCancelled(ManagedRuntimeError):
    """Raised when the user cancels runtime work or MAW closes."""


@dataclass(frozen=True, slots=True)
class RuntimeSpec:
    """声明式描述一个托管 Runtime 的差异点。

    ``ManagedRuntime`` 只依赖本 spec 实现安装 / 状态 / 路径生命周期；
    新 Runtime（如迁移中的 moss）只需提供一份 spec。

    字段按用途分组：
    - 身份：key / runtime_version / python_version
    - 安装资产与依赖：embed_python_zip / requirements_key（兼容旧声明） /
      requirements_bundle_name / requirements（moss 迁移期的手写列表，之后
      删除）/ requirements_in（主清单用 uv pip compile 冻结的 in 文件） /
      requirements_group（主清单用 uv export --only-group 冻结的独立依赖组） /
      requirements_in_args（compile 附加参数，如 moss 的 pytorch cu130 index） /
      extra_index_url / cuda_fallback_packages
    - 进度与文案：requirements_emit / ready_emit_done / missing_detail /
      ready_detail / message_prefix / feature_label / fix_action_label
    - 布局：dir_name（app-data 下目录名）/ root_env（覆盖环境变量）/
      bundle_dir（打包版资产目录）
    - 验证与运行：verify_command（python -c 自检）/ package_dirs（site-
      packages 关键包条目）/ worker_module
    - 扩展：model_id / model_id_label（OCR 用）/ has_model_cache（local 用）
    - 异常：error_class / cancelled_class / cancelled_message
    - 迁移标记：install_uv（moss 尚未迁 embedded，占用后删除）
    """

    key: str
    runtime_version: str
    python_version: str
    embed_python_zip: str
    requirements_emit: str
    requirements_key: str
    requirements_bundle_name: str
    verify_command: str
    package_dirs: tuple[str, ...]
    worker_module: str
    message_prefix: str
    feature_label: str
    missing_detail: str
    ready_detail: str
    fix_action_label: str
    ready_emit_done: str
    dir_name: str
    root_env: str
    bundle_dir: str
    # 依赖与模型（可选）
    requirements: tuple[str, ...] | None = None
    # 主清单声明源：requirements_in 非 None 时用 uv pip compile <in>
    # （moss——与 local 的 Transformers 互斥而独立声明）；否则若声明
    # requirements_group，则用 uv export --only-group 导出该独立依赖组；最后
    # 回退到 requirements_key 对应的旧 optional-dependencies extra。CPU 变体
    # 的冻结配方由 maw/runtimes/freezer.py 按本字段与 cuda_fallback_packages 推导。
    requirements_in: str | None = None
    requirements_group: str | None = None
    requirements_in_args: tuple[str, ...] = ()
    extra_index_url: str | None = None
    cuda_fallback_packages: tuple[str, ...] = ()
    model_id: str | None = None
    model_id_label: str | None = None
    has_model_cache: bool = False
    # 异常
    error_class: type[ManagedRuntimeError] = ManagedRuntimeError
    cancelled_class: type[RuntimeCancelled] = RuntimeCancelled
    cancelled_message: str = "运行环境操作已取消。"


@dataclass(frozen=True, slots=True)
class RuntimeStatus:
    """Runtime 无关的状态视图；``to_payload`` 按字段存在性导出 Launcher 负载。"""

    status: str
    ready: bool
    path: str
    python_path: str
    detail: str
    runtime_version: str
    model_cache_path: str = ""
    model_id: str | None = None
    model_label: str | None = None

    def to_payload(self) -> dict[str, object]:
        payload: dict[str, object] = {
            "status": self.status,
            "ready": self.ready,
            "path": self.path,
            "pythonPath": self.python_path,
            "detail": self.detail,
            "runtimeVersion": self.runtime_version,
        }
        if self.model_cache_path:
            payload["modelCachePath"] = self.model_cache_path
        if self.model_id:
            payload["modelId"] = self.model_id
            payload["modelLabel"] = self.model_label or self.model_id
            payload["modelInstalled"] = self.ready
            payload["modelPath"] = self.path
        return payload


# ---------------------------------------------------------------------------
# 目录助手（模型缓存对全部 Runtime 通用；默认 app-data 根对全部 Runtime 通用）
# ---------------------------------------------------------------------------


def resolve_model_cache_root(configured: str | Path | None = None) -> Path:
    """Resolve an explicit cache root, then the process-level override."""
    override = str(configured or "").strip() or os.environ.get("MAW_MODEL_CACHE_ROOT", "").strip()
    if override:
        return Path(override).expanduser().resolve(strict=False)
    return default_app_data_root() / "model-cache"


def default_model_cache_root() -> Path:
    return resolve_model_cache_root()


def model_cache_environment(model_cache_root: str | Path | None = None) -> dict[str, str]:
    """Return cache variables shared by model preparation and inference."""
    root = resolve_model_cache_root(model_cache_root)
    huggingface = root / "huggingface"
    modelscope = root / "modelscope"
    return {
        "MAW_MODEL_CACHE_ROOT": str(root),
        # hf-xet 的稳定发行版尚未修复 RUSTSEC-2026-0382/0383。
        # 使用 huggingface_hub 的 HTTPS 回退，由修复后的 certifi 验证。
        "HF_HUB_DISABLE_XET": "1",
        "HF_HOME": str(huggingface),
        "HF_HUB_CACHE": str(huggingface / "hub"),
        "HUGGINGFACE_HUB_CACHE": str(huggingface / "hub"),
        "MODELSCOPE_CACHE": str(modelscope),
        "MODELSCOPE_HOME": str(modelscope),
    }


def _build_dir() -> Path:
    """源码模式的冻结清单目录（<repo>/build；gitignored，首次安装自动补齐）。"""
    return Path(__file__).resolve().parents[2] / "build"


# ---------------------------------------------------------------------------
# ManagedRuntime：一个 Runtime 的完整生命周期
# ---------------------------------------------------------------------------


class ManagedRuntime:
    """One runtime lifecycle built on a :class:`RuntimeSpec`."""

    def __init__(self, spec: RuntimeSpec) -> None:
        self.spec = spec

    # -- 路径 -----------------------------------------------------------------

    def resolve_root(self, configured: str | Path | None = None) -> Path:
        """显式配置 -> 进程级环境变量 -> 默认 app-data 目录。

        Windows 上结果经 :mod:`maw.runtimes.pathwin` 做 ASCII 化（8.3 短路径
        别名；默认目录无法别名化时迁移公共目录 fallback，显式配置只做别名、
        不迁移）：中文用户名等非 ASCII 路径会让 DyNet/nagisa 这类以窄字符
        API 打开数据文件的第三方依赖失败（决策表见 pathwin 模块 docstring）。
        非 Windows 与纯 ASCII 路径原样直通，行为不变。
        """
        override = str(configured or "").strip() or os.environ.get(self.spec.root_env, "").strip()
        if override:
            # 用户显式指定的路径尊重原选择：只做短路径别名（同一物理目录），
            # 不迁移公共目录；无法 ASCII 化时由 verify 错误增强给出指引。
            configured_path = Path(override).expanduser()
            # Preserve junction components until fallback security has checked
            # them. resolve() would turn a hostile fallback junction into an
            # unrelated ASCII path and bypass its validation.
            if sys.platform == "win32":
                raw = Path(os.path.abspath(configured_path))
                checked = pathwin.ensure_ascii_root(
                    raw, dir_name=self.spec.dir_name, allow_relocate=False,
                )
                # The original path must be checked before resolving a
                # junction, but ordinary explicit paths retain the previous
                # canonical form (including Windows TEMP's 8.3 alias).
                if checked != raw:
                    return checked
                normalized = raw.resolve(strict=False)
            else:
                normalized = configured_path.resolve(strict=False)
            return pathwin.ensure_ascii_root(
                normalized,
                dir_name=self.spec.dir_name,
                allow_relocate=False,
            )
        return pathwin.ensure_ascii_root(
            default_runtime_directory(self.spec.dir_name),
            dir_name=self.spec.dir_name,
        )

    def python_path(self, root: str | Path | None = None) -> Path:
        target = self.resolve_root(root) if root is None else Path(root)
        # unix 打包版走宿主 python3 的 venv（root/bin/python）；Windows 打包版
        # 用 bundle 内嵌解释器（root/python/python.exe）；源码模式沿用 embedded
        # 布局约定（仅作占位路径，实际解释器由 :meth:`interpreter` 决定）。
        if _uses_host_venv():
            return target / "bin" / "python"
        # python 可执行文件相对布局（win 内嵌流 python/python.exe；unix venv
        # python/bin/python）。用 sys.platform 而非 os.name：mock 友好且对
        # pathlib 无副作用（见 default_app_data_root 注释）。
        relative = Path("python") / "python.exe" if sys.platform == "win32" else Path("python") / "bin" / "python"
        return target / relative

    def interpreter(self, root: str | Path | None = None) -> Path:
        """实际执行自检 / worker 的解释器。

        打包版 = 托管环境内的解释器（Windows 内嵌 Python / unix 宿主 venv）；
        源码模式 = MAW 自己的开发环境解释器（依赖通过 ``--target site-packages``
        + PYTHONPATH 接入），因此源码模式不需要下载任何 bootstrap 资产。
        """
        if not getattr(sys, "frozen", False):
            return Path(sys.executable).resolve()
        return self.python_path(root)

    def site_packages(self, root: str | Path | None = None) -> Path:
        target = self.resolve_root(root) if root is None else Path(root)
        if _uses_host_venv():
            # venv 的 site-packages 按 python 版本分目录（lib/python3.x/site-packages）。
            candidates = sorted(target.glob("lib/python*/site-packages"))
            return candidates[0] if candidates else target / "lib" / "site-packages"
        return target / "site-packages"

    def package_dirs_ok(self, root: str | Path | None = None) -> bool:
        """site-packages 里关键包条目是否齐全（spec.package_dirs）。"""
        return not self.missing_package_dirs(root)

    def missing_package_dirs(self, root: str | Path | None = None) -> tuple[str, ...]:
        """返回托管 ``site-packages`` 中缺失的关键包条目。

        ``package_dirs`` 是历史字段名，但 Python 依赖不一定安装成目录：
        ``soundfile`` 就是顶层的 ``soundfile.py``，原先只检查同名目录会
        把已经安装好的运行时误判为 broken。
        """
        site = self.site_packages(root)
        return tuple(
            name for name in self.spec.package_dirs if not _site_package_entry_exists(site, name)
        )

    def bundle_root(self) -> Path:
        """打包版 = bundle 内 runtime 目录；源码模式 = 仓库根。"""
        if getattr(sys, "frozen", False):
            return asset_path(self.spec.bundle_dir)
        return Path(__file__).resolve().parents[2]

    def bundle_path(self, relative: str) -> Path:
        """bundle 内 worker / 数据文件路径（源码模式映射回仓库根）。"""
        if getattr(sys, "frozen", False):
            return asset_path(f"{self.spec.bundle_dir}/{relative}")
        return Path(__file__).resolve().parents[2] / relative

    def requirements_path(self, *, cpu: bool = False) -> Path:
        """frozen requirements txt（打包版随包分发；源码模式在 build/ 下，由 CI 生成）。

        传 ``cpu=True`` 时返回 `requirements-{key}-cpu.txt`：构建期由
        ``maw.runtimes.freezer`` 从声明源（uv export 直接依赖 / in 文件）
        剥离 GPU 参数后原生冻结的 CPU 清单，带 CPU wheel 真实哈希，供无
        NVIDIA GPU 的机器一次性安装 CPU Torch（与 cu130 清单并列打包，
        运行时不再做文本转换）。
        """
        bundle_name = self.spec.requirements_bundle_name
        if cpu:
            bundle_name = bundle_name[: -len(".txt")] + "-cpu.txt"
        if getattr(sys, "frozen", False):
            path = asset_path(f"{self.spec.bundle_dir}/{bundle_name}")
        else:
            path = _build_dir() / bundle_name
        if not path.is_file():
            kind = "CPU 版依赖清单" if cpu else "依赖清单"
            raise self._error(
                f"{self.spec.message_prefix}{kind}缺失：" + str(path) + "。"
                "打包版应随包分发；源码模式在「安装/修复」时会用 uv 按构建"
                "管线同源逻辑自动补齐（见 maw/runtimes/freezer.py），"
                + (
                    "请检查该命令的输出来定位失败原因后重试"
                    if cpu
                    else "或手动执行对应命令生成"
                )
            )
        return path

    # -- 状态 -----------------------------------------------------------------

    def status(
        self,
        *,
        runtime_root: str | Path | None = None,
        model_cache_root: str | Path | None = None,
    ) -> RuntimeStatus:
        """missing / broken / installing / ready，复用 runtime.json manifest。"""
        return self._status_at(self.resolve_root(runtime_root), model_cache_root=model_cache_root)

    def _status_at(
        self,
        root: Path,
        *,
        model_cache_root: str | Path | None = None,
    ) -> RuntimeStatus:
        """对调用方给定的根目录判定状态，不再重新解析。

        root 的解析依赖「哪些祖先目录当前存在」（8.3 别名走查，见
        :mod:`maw.runtimes.pathwin`）；安装中途 model-cache 等步骤会建出
        新祖先，若结尾重新解析可能漂移到一条从未物化的别名路径，把刚装好
        的运行时判成 missing（Windows CI run 42745061077 实证）。install()
        因此必须用安装入口解析出的同一个根做 ready 判定；独立查询走
        :meth:`status`。
        """
        python = self.interpreter(root)
        model_cache = resolve_model_cache_root(model_cache_root) if self.spec.has_model_cache else ""
        if not root.exists():
            return self._status("missing", False, root, "", self.spec.missing_detail, model_cache=model_cache)
        if not python.exists():
            return self._status(
                "broken",
                False,
                root,
                python,
                f"{self.spec.message_prefix}不完整，请点击“{self.spec.fix_action_label}”。",
                model_cache=model_cache,
            )
        manifest = read_runtime_manifest(root)
        if manifest.installing:
            return self._status(
                "installing",
                False,
                root,
                python,
                f"{self.spec.message_prefix}正在安装中，请稍候。",
                manifest.runtime_version or self.spec.runtime_version,
                model_cache=model_cache,
            )
        if not manifest.is_ready_for(self.spec.runtime_version):
            return self._status(
                "broken",
                False,
                root,
                python,
                f"{self.spec.message_prefix}需要修复，请点击“{self.spec.fix_action_label}”。",
                manifest.runtime_version or self.spec.runtime_version,
                model_cache=model_cache,
            )
        if not self.package_dirs_ok(root):
            return self._status(
                "broken",
                False,
                root,
                python,
                f"{self.spec.message_prefix}依赖不完整，请点击“{self.spec.fix_action_label}”。",
                model_cache=model_cache,
            )
        return self._status("ready", True, root, python, self.spec.ready_detail, model_cache=model_cache)

    def mark_install_aborted(self, runtime_root: str | Path | None = None) -> bool:
        """Mark an interrupted install as broken instead of leaving ``installing`` behind."""
        root = self.resolve_root(runtime_root)
        manifest = read_runtime_manifest(root)
        if not manifest.installing:
            return False
        extra = {"modelId": manifest.model_id} if manifest.model_id else None
        try:
            write_runtime_manifest(
                root,
                status=STATUS_BROKEN,
                runtime_version=manifest.runtime_version or self.spec.runtime_version,
                python_version=manifest.python_version or self.spec.python_version,
                extra=extra,
            )
        except OSError:
            return False
        return True

    def _status(
        self,
        status: str,
        ready: bool,
        root: Path,
        python: Path | str,
        detail: str,
        runtime_version: str | None = None,
        *,
        model_cache: str = "",
    ) -> RuntimeStatus:
        return RuntimeStatus(
            status=status,
            ready=ready,
            path=str(root),
            python_path=str(python),
            detail=detail,
            runtime_version=runtime_version or self.spec.runtime_version,
            model_cache_path=str(model_cache),
            model_id=self.spec.model_id,
            model_label=self.spec.model_id_label,
        )

    # -- 安装 -----------------------------------------------------------------

    def install(
        self,
        *,
        on_event: RuntimeEvent | None = None,
        cancel_event: Event | None = None,
        repair: bool = False,
        runtime_root: str | Path | None = None,
        model_cache_root: str | Path | None = None,
    ) -> RuntimeStatus:
        """Create or repair the managed runtime environment.

        Windows 打包版：bootstrap embedded Python -> pip -> verify -> manifest；
        unix 打包版：宿主 python3 建 venv -> venv 内 pip 直装同一份 frozen 清单；
        源码模式：uv --target 接入开发解释器（无解压 / get-pip 步骤）。
        """
        emit = on_event or (lambda _message, _percent, _stage: None)
        cancel = cancel_event or Event()
        spec = self.spec

        root = self.resolve_root(runtime_root)
        if root.exists() and not root.is_dir():
            raise self._error(f"{spec.message_prefix}路径不能是一个文件：{root}")
        try:
            # Create fallback parents with a private DACL before mkdir/manifest
            # or the ready shortcut can adopt an attacker-precreated runtime.
            pathwin.prepare_install_root(root, dir_name=spec.dir_name)
            root.parent.mkdir(parents=True, exist_ok=True)
        except pathwin.AsciiRootUnavailable as error:
            raise self._error(f"{spec.message_prefix}{error}") from error
        except OSError as error:
            # 无权创建父目录（公共目录 fallback / 自定义路径在受保护位置）
            # 会先于 probe_writable 失败：转成含自救指引的可操作错误，而不是
            # 裸 PermissionError。
            raise self._error(
                f"{spec.message_prefix}运行时父目录无法创建：{root.parent}（{error}）。"
                "请检查该位置的权限；公共目录回退场景可设置环境变量 "
                f"{pathwin.FALLBACK_ROOT_ENV} 指向一个无中文且当前用户可写的目录后重试。"
            ) from error

        # 引导策略按运行形态分叉：打包版（Windows）依赖随包分发的 bootstrap
        # 资产；打包版（unix）用宿主 python3 建 venv，无需任何 bundle 资产；
        # 源码模式零下载，复用开发环境现成的 uv 与解释器。
        frozen = bool(getattr(sys, "frozen", False))
        host_venv = _uses_host_venv()
        embed_zip: Path | None = None
        get_pip: Path | None = None
        uv_executable: Path | None = None
        if not frozen:
            found_uv = shutil.which("uv")
            uv_executable = Path(found_uv) if found_uv else None
            if uv_executable is None:
                # 先发进度事件（Launcher 日志可见），再以可操作文案中断安装。
                emit(f"[警告] {UV_MISSING_WARNING}", None, "bootstrap")
                raise self._error(
                    f"源码模式安装{spec.feature_label}需要 uv。" + UV_MISSING_WARNING
                )
        elif not host_venv:
            embed_zip = _find_bootstrap_asset(spec.embed_python_zip)
            get_pip = _find_bootstrap_asset(GET_PIP_SCRIPT)
            if embed_zip is None or get_pip is None:
                raise self._error(
                    f"未找到{spec.feature_label}安装资产（embedded Python 或 get-pip.py）。"
                    "请使用官方打包版。"
                )

        if self._status_at(root, model_cache_root=model_cache_root).ready and not repair:
            emit(spec.ready_emit_done, 100, "ready")
            return self._status_at(root, model_cache_root=model_cache_root)

        _may_cancel(cancel, spec)
        python = self.interpreter(root)
        if root.exists() and not python.exists() and any(root.iterdir()) and not repair:
            raise self._error(f"{spec.message_prefix}目录已存在但不完整，请更换路径或手动清理后重试。")
        # 安装开始即写入 installing 状态，避免安装过程中被判定为"需要修复"。
        # 公共目录安全验证与私有目录创建已在 ready 早退之前完成。
        write_runtime_manifest(
            root,
            status=STATUS_INSTALLING,
            runtime_version=spec.runtime_version,
            python_version=spec.python_version,
        )

        emit(f"正在准备{spec.feature_label}运行环境……", None, "bootstrap")
        if frozen and host_venv:
            self._prepare_host_venv(
                root,
                python,
                repair=repair,
                emit=emit,
                cancel=cancel,
                model_cache_root=model_cache_root,
            )
            _may_cancel(cancel, spec)
        elif frozen:
            python_dir = root / "python"
            if repair or not self.python_path(root).exists():
                if python_dir.exists():
                    shutil.rmtree(python_dir)
                _extract_embed_python(embed_zip, python_dir)
            _may_cancel(cancel, spec)

            emit("正在安装 pip……", None, "bootstrap")
            self.run(
                _get_pip_command(self.python_path(root), get_pip),
                env=self.environment(root, model_cache_root),
                cancel=cancel,
                on_line=_bootstrap_line(emit),
            )
            _may_cancel(cancel, spec)
        if frozen and not python.exists():
            raise self._error(f"{spec.message_prefix}Python 环境创建失败：未找到 {python}")

        emit(spec.requirements_emit, None, "dependencies")
        # CUDA 兜底判定需先于清单获取：决定补齐/读取哪份 frozen txt。
        # 无 NVIDIA GPU（非 darwin）时直接使用构建期冻结的 CPU 版清单
        # （requirements-{key}-cpu.txt，原生 CPU wheel 版本与哈希，不附加
        # cu130 index），一次性安装 CPU Torch，避免先下载完整 cu130 wheel
        # 与 nvidia-* 依赖再覆盖（PR review 3862518679）。
        needs_cpu_fallback = sys.platform != "darwin" and spec.cuda_fallback_packages and not _has_cuda()
        if not frozen:
            # 全新 clone 的 build/ 下没有清单；源码模式已具备 uv，按构建管线
            # 同款命令自动补齐，实现首次安装零手工步骤。
            self._ensure_frozen_requirements(
                uv_executable,
                cpu=needs_cpu_fallback,
                emit=emit,
                cancel=cancel,
            )
        requirements_file = self.requirements_path()
        site_packages = self.site_packages(root)
        requirements_arg = requirements_file
        extra_index = _resolve_extra_index(spec.extra_index_url)
        if needs_cpu_fallback:
            emit("未检测到 NVIDIA CUDA，改用 CPU 版 Torch……", None, "dependencies")
            requirements_arg = self.requirements_path(cpu=True)
            extra_index = None
        if extra_index:
            # extra index（PyTorch 轮子源）参与每个依赖的候选解析：它不可达时
            # pip/uv 只会在无关包上报模糊的版本解析错误，甚至重试数小时后才
            # 整体失败（#127 的 msgpack 案例）。先做轻量探测，失败立刻给出
            # 可操作提示，把两小时的盲等换成一目了然的失败原因。
            extra_label = _index_label(extra_index)
            emit(f"正在检查 PyTorch 依赖源可达性：{extra_label}", None, "dependencies")
            if not probe_index_reachable(extra_index):
                raise self._error(
                    f"PyTorch 依赖源当前不可达：{extra_label}。"
                    "GPU 版 Torch 只能从该源安装，pip 解析其他依赖时也会访问它，"
                    "继续执行只会以无关包的版本解析错误失败。请检查网络或代理后"
                    "重试；若该源在你的网络环境长期不可达，可设置环境变量 "
                    "MAW_PYTORCH_INDEX 指向可达的 PyTorch 镜像源。"
                )
        # 镜像测速给出排序候选；网络类失败（限频/超时/连接中断）时逐个换源
        # 重试，把「镜像抽风」从装失败降级成慢一点但能装上。测速明确失败的
        # 源不会出现在候选里；MAW_PIP_INDEX 只配一个源时自然只尝试一次。
        configured = configured_sources()
        official = next((url for url in configured if _is_official_index(url)), None) if configured else FALLBACK_SOURCE
        ranked = ranked_mirrors()
        # 显式配置可能列了多个官方 URL 变体；只保留测速排名最靠前的那个。
        ranked_official = next((url for url in ranked if _is_official_index(url)), None)
        mirror_attempts = list(dict.fromkeys(
            url for url in ranked if not _is_official_index(url) or url == ranked_official
        ))[:MIRROR_RETRY_ATTEMPTS]

        def build_install_command(index_url: str) -> list[str]:
            """用当前 index_url 重建安装命令，三分支与 CPU fallback 共用。"""
            if frozen and host_venv:
                return _venv_pip_install_command(
                    python,
                    index_url=index_url,
                    extra_index_url=extra_index,
                    requirements_file=requirements_arg,
                )
            if frozen:
                return _pip_install_command(
                    self.python_path(root),
                    site_packages,
                    requirements_arg,
                    index_url=index_url,
                    extra_index_url=extra_index,
                )
            return _uv_install_command(
                uv_executable,
                python,
                site_packages,
                requirements_arg,
                index_url=index_url,
                extra_index_url=extra_index,
            )

        mirror_failures: list[tuple[str, str]] = []
        official_tried = False
        official_network_failed = False
        for attempt_number, index_url in enumerate(mirror_attempts, start=1):
            _may_cancel(cancel, spec)
            is_official = _is_official_index(index_url)
            official_tried |= is_official
            if mirror_failures:
                failed_url, failed_summary = mirror_failures[-1]
                emit(
                    f"镜像 {_mirror_label(failed_url)} 安装失败（{failed_summary}），"
                    f"切换到 {_mirror_label(index_url)} 重试……"
                    f"（第 {attempt_number}/{len(mirror_attempts)} 次尝试）",
                    None,
                    "dependencies",
                )
            mtime = datetime.fromtimestamp(requirements_arg.stat().st_mtime, tz=timezone.utc).isoformat()
            extra_display = f"；额外源：{_index_label(extra_index)}" if extra_index else ""
            emit(
                f"依赖清单：{requirements_arg}（mtime={mtime}）；主源：{_index_label(index_url)}{extra_display}",
                None,
                "dependencies",
            )
            report = _dependency_line(emit, pip_raw=frozen)
            content_failure = None
            in_hard_error = False
            streamed_extra_failure = False
            pip_lookup = _PipIndexLookup(index_url) if frozen else None
            pip_extra_lookup = _PipIndexLookup(extra_index) if frozen and extra_index else None

            def on_install_line(line: str) -> None:
                # 最终八行可能截掉 pip 哈希标题或 uv 的错误链。仅从最后一个
                # 明确的错误及其续行保留信号，不把先前的重试警告当成归因。
                nonlocal content_failure, in_hard_error, streamed_extra_failure
                if _INSTALL_HARD_ERROR_PATTERN.match(line):
                    in_hard_error = True
                    content_failure = None
                    streamed_extra_failure = False
                elif line.strip() and not _INSTALL_ERROR_CONTINUATION_PATTERN.match(line):
                    in_hard_error = False
                if in_hard_error and not _INSTALL_WARNING_PATTERN.search(line):
                    content_failure = _dependency_content_failure(line) or content_failure
                    streamed_extra_failure |= _failure_blames_extra_index(line, extra_index)
                if pip_lookup is not None:
                    pip_lookup.observe(line)
                if pip_extra_lookup is not None:
                    pip_extra_lookup.observe(line)
                if pip_lookup is None or in_hard_error or _PIP_PROGRESS_PATTERN.match(line):
                    report(_redact_install_output(line))

            try:
                self.run(
                    build_install_command(index_url),
                    env=self.environment(root, model_cache_root),
                    cancel=cancel,
                    on_line=on_install_line,
                )
            except spec.cancelled_class:
                # 取消优先于换源：cancelled 是 error 的子类，必须先放行。
                raise
            except spec.error_class as error:
                _may_cancel(cancel, spec)
                terminal = str(error)
                detail = _redact_install_output(terminal)
                blames_primary = any(
                    _NETWORK_FAILURE_PATTERN.search(line) and _failure_blames_extra_index(line, index_url)
                    for line in terminal.splitlines()
                )
                # pip -vv 会列出索引和链接；这些 URL 不是 extra index 的终止错误。
                extra_detail = terminal if pip_lookup is None else "\n".join(
                    line for line in terminal.splitlines() if not _PIP_LOOKUP_TRACE_PATTERN.search(line)
                )
                content_failure = _dependency_content_failure(terminal) or (None if blames_primary else content_failure)
                blames_extra = _failure_blames_extra_index(extra_detail, extra_index) or (
                    streamed_extra_failure and not blames_primary
                ) or (
                    # pip 会把 CUDA wheel 索引的查询失败降级成「找不到版本」。
                    # 普通包也会查询这个索引，但失败不代表主源无法提供它们。
                    pip_extra_lookup is not None and pip_extra_lookup.cuda_pinned
                    and pip_extra_lookup.network_summary is not None
                    and content_failure is not None and content_failure != _HASH_MISMATCH_REASON
                )
                if blames_extra:
                    raise self._error(
                        f"{detail}\n请检查 PyTorch 源或代理；也可设置 MAW_PYTORCH_INDEX 指向可达的 PyTorch 镜像后重试。"
                    ) from None
                pip_network_summary = (
                    pip_lookup.network_summary
                    if pip_lookup is not None and content_failure and content_failure != _HASH_MISMATCH_REASON
                    else None
                )
                if content_failure and not pip_network_summary:
                    if official and not official_tried:
                        # 将官方提到下一位（不在前三则插入一次）。官方若遇网络
                        # 错误，继续原队列，不补入测速前三以外的普通镜像。
                        remaining = mirror_attempts[attempt_number:]
                        for offset, pending_url in enumerate(remaining):
                            if _is_official_index(pending_url):
                                official = remaining.pop(offset)
                                break
                        mirror_attempts[attempt_number:] = [official, *remaining]
                        mirror_failures.append((index_url, content_failure))
                        continue
                    if official_network_failed:
                        # 官方未能验证锁定内容，继续用原队列，不能再试官方或补入新镜像。
                        if attempt_number < len(mirror_attempts):
                            mirror_failures.append((index_url, content_failure))
                            continue
                        hint = "官方 PyPI 遇到网络错误，未能验证清单内容。请检查网络或代理后重试；若仍失败，请附上安装日志反馈。"
                    elif official_tried:
                        hint = "官方 PyPI 已尝试。请确认 MAW 为最新版本；若仍失败，请附上安装日志和清单路径反馈。"
                    else:
                        hint = f"可设置 MAW_PIP_INDEX={FALLBACK_SOURCE} 后重试；若仍失败，请附上安装日志反馈。"
                    raise self._error(f"{detail}\n{content_failure}。{hint}") from None
                if not pip_network_summary and not _looks_like_network_failure(error):
                    if detail != terminal:
                        raise self._error(detail) from None
                    raise
                official_network_failed |= is_official
                mirror_failures.append((index_url, pip_network_summary or _network_failure_summary(error)))
                if attempt_number >= len(mirror_attempts):
                    raise self._error(_mirror_retry_exhausted_message(mirror_failures)) from None
                continue
            break
        else:  # pragma: no cover - ranked_mirrors 恒非空，防御性保留
            raise self._error("未找到可用的镜像源，无法安装依赖。")
        _may_cancel(cancel, spec)

        emit(f"正在验证{spec.feature_label}运行时……", None, "verify")
        verify_command = [str(python), "-c", spec.verify_command]
        try:
            self.run(
                verify_command,
                env=self.environment(root, model_cache_root),
                cancel=cancel,
                on_line=lambda line: emit(line, None, "verify"),
            )
        except spec.cancelled_class:
            raise
        except spec.error_class as error:
            # DyNet/nagisa 类依赖在 Windows 上打不开非 ASCII 路径下的数据文件，
            # verify 的 import 链是第一个撞上的环节；补充定位提示，避免用户
            # 只看到裸的 C++ traceback 无从下手（cancelled 不能被吞）。
            raise self._error(str(error) + pathwin.ascii_path_failure_hint(root)) from error
        _may_cancel(cancel, spec)

        missing = self.missing_package_dirs(root)
        if missing:
            missing_names = "、".join(missing)
            raise self._error(
                f"{spec.message_prefix}安装后仍缺少关键依赖：{missing_names}。"
                f"请点击“{spec.fix_action_label}”重试。"
            )

        extra = {"modelId": spec.model_id} if spec.model_id else None
        write_runtime_manifest(
            root,
            status=STATUS_READY,
            runtime_version=spec.runtime_version,
            python_version=spec.python_version,
            extra=extra,
        )
        if spec.has_model_cache:
            cache_environment = model_cache_environment(model_cache_root)
            for path in (
                resolve_model_cache_root(model_cache_root),
                Path(cache_environment["HF_HUB_CACHE"]),
                Path(cache_environment["MODELSCOPE_CACHE"]),
            ):
                path.mkdir(parents=True, exist_ok=True)
        emit(spec.ready_emit_done, 100, "ready")
        # ready 判定钉在入口解析的 root 上：中途建出的目录可能让重解析漂移
        # （详见 _status_at docstring），不能把刚装好的运行时判成 missing。
        return self._status_at(root, model_cache_root=model_cache_root)

    def _prepare_host_venv(
        self,
        root: Path,
        python: Path,
        *,
        repair: bool,
        emit: RuntimeEvent,
        cancel: Event,
        model_cache_root: str | Path | None,
    ) -> None:
        """unix 打包版：用宿主 python3 创建 venv（bundle 不携带内嵌资产）。"""
        spec = self.spec
        host = shutil.which("python3")
        if host is None:
            raise self._error(
                f"未找到宿主 python3。{spec.message_prefix}依赖系统安装的 Python 3.11+"
                "（unix 平台不再内嵌解释器）；请安装后重试。"
            )
        probe = subprocess.run(
            [host, "-c", "import sys; raise SystemExit(0 if sys.version_info >= (3, 11) else 1)"],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=30,
        )
        if probe.returncode != 0:
            raise self._error(f"宿主 python3 版本过低：{spec.message_prefix}需要 Python 3.11+。")
        emit(f"正在创建 {spec.feature_label} Python 虚拟环境（宿主 python3）……", None, "bootstrap")
        venv_args = [host, "-m", "venv"]
        if repair:
            # 修复时重建：root 已在安装开始写 installing manifest 时创建，
            # 不能在初次安装因 root 已存在而 --clear（会清掉 installing 状态）。
            venv_args.append("--clear")
        venv_args.append(str(root))
        self.run(
            venv_args,
            env=self.environment(root, model_cache_root),
            cancel=cancel,
            on_line=_bootstrap_line(emit),
        )
        self.run(
            [str(python), "-m", "pip", "install", "--upgrade", "--no-deps", PIP_BOOTSTRAP_REQUIREMENT],
            env=self.environment(root, model_cache_root),
            cancel=cancel,
            on_line=_bootstrap_line(emit),
        )

    def _ensure_frozen_requirements(
        self,
        uv_executable: Path | None,
        *,
        cpu: bool,
        emit: RuntimeEvent,
        cancel: Event,
    ) -> None:
        """源码模式：缺 frozen 清单时用开发环境的 uv 自动补齐（幂等）。

        全新 clone 的 ``build/`` 是 gitignored 的 CI 产物，初始为空。既然源码
        安装已约定必须具备 uv，这里委托 ``maw.runtimes.freezer`` 执行与三
        条构建管线（build-windows.ps1 / build-appimage.sh / release.yml）
        完全同源的冻结逻辑，使首次安装零手工步骤；清单已存在则直接返回。
        """
        if uv_executable is None:
            # 理论上不可达：install() 门槛已保证 uv 存在；防御时给出同款警告。
            emit(f"[警告] {UV_MISSING_WARNING}", None, "bootstrap")
            raise self._error(UV_MISSING_WARNING)

        def run(command: list[str]) -> int:
            return self.run(
                command,
                env=self.environment(),
                cancel=cancel,
                on_line=_bootstrap_line(emit),
                cwd=_build_dir().parent,
            )

        def notify(message: str) -> None:
            emit(message, None, "bootstrap")

        # 清单已可用（打包版随包分发 / 此前已生成）则通常直接跳过：
        # requirements_path 才是权威判定，避免对 build/ 目录的偶然状态敏感
        # （干净 checkout 的 build/ 为空，但在线用户无需任何冻结步骤）。
        try:
            self.requirements_path(cpu=cpu)
        except self.spec.error_class:
            pass
        else:
            # 但清单内容可能早于当前依赖声明（例如 runtime 版本升级新增
            # 依赖后复用旧产物，runtime 7 的 quapeaks / sherpa-onnx 案例）。
            # 覆盖度不满足时按当前声明强制重新冻结，而不是装出缺包的运行时
            # 后让 verify 阶段才失败。
            main_stale = freezer.requirements_stale(self.spec, _build_dir(), cpu=False)
            cpu_stale = cpu and freezer.requirements_stale(self.spec, _build_dir(), cpu=True)
            if not main_stale and not cpu_stale:
                return
            emit("依赖清单与当前依赖声明不一致，正在重新冻结……", None, "bootstrap")
            try:
                if main_stale:
                    freezer.ensure_frozen(
                        uv_executable,
                        self.spec,
                        cpu=False,
                        build_dir=_build_dir(),
                        run=run,
                        emit=notify,
                        force=True,
                    )
                if cpu_stale:
                    # 主清单刚按当前声明重冻结，CPU 变体从它提取直接依赖。
                    freezer.ensure_frozen(
                        uv_executable,
                        self.spec,
                        cpu=True,
                        build_dir=_build_dir(),
                        run=run,
                        emit=notify,
                        force=True,
                    )
            except self.spec.error_class as error:
                raise self._error(f"自动生成依赖清单失败：{error}") from error
            return

        try:
            freezer.ensure_frozen(
                uv_executable,
                self.spec,
                cpu=cpu,
                build_dir=_build_dir(),
                run=run,
                emit=notify,
            )
        except self.spec.error_class as error:
            raise self._error(f"自动生成依赖清单失败：{error}") from error
        if cpu and not self.spec.cuda_fallback_packages:
            # 该 runtime 无 CPU 变体（ocr 无 CUDA 组件）；交回上层用
            # requirements_path 的缺失报错给出明确指引，而不是装错清单。
            return
        # 重试读取；仍缺失说明命令未产出文件，让 requirements_path 报最终
        # 缺失错误（含目标路径，便于排查）。
        try:
            self.requirements_path(cpu=cpu)
        except self.spec.error_class as verify_error:
            raise self._error(f"自动生成依赖清单后仍未找到文件：{verify_error}") from verify_error

    # -- 进程与环境 -----------------------------------------------------------

    def environment(
        self,
        runtime_root: str | Path | None = None,
        model_cache_root: str | Path | None = None,
    ) -> dict[str, str]:
        """Runtime 子进程环境：UTF-8 固定项 + 模型缓存变量 + site-packages PYTHONPATH。"""
        env = dict(os.environ)
        env["PYTHONUNBUFFERED"] = "1"
        env["PYTHONUTF8"] = "1"
        env["PYTHONIOENCODING"] = "utf-8"
        env["PYTHONNOUSERSITE"] = "1"
        if self.spec.has_model_cache:
            env.update(model_cache_environment(model_cache_root))
        if runtime_root is not None:
            env["PYTHONPATH"] = str(self.site_packages(runtime_root))
        # venv 创建 / pip 安装 / verify / worker 全部跑在宿主解释器上，
        # 不能继承冻结包内更旧的 libexpat / libssl（见 restore_host_library_path）。
        return restore_host_library_path(env)

    def run(
        self,
        command: list[str],
        *,
        env: Mapping[str, str],
        cancel: Event | None = None,
        on_line: RuntimeLine | None = None,
        cwd: Path | None = None,
    ) -> int:
        """在 runtime 上下文里跑一个可取消子进程树，异常映射到 spec 错误类。"""
        return _run_process(
            command,
            env=env,
            cancel=cancel or Event(),
            on_line=on_line or (lambda _line: None),
            cwd=str(cwd if cwd is not None else self.bundle_root()),
            error_class=self.spec.error_class,
            cancelled_class=self.spec.cancelled_class,
            cancelled_message=self.spec.cancelled_message,
            message_prefix=self.spec.message_prefix,
        )

    def _error(self, message: str) -> ManagedRuntimeError:
        return self.spec.error_class(message)


# ---------------------------------------------------------------------------
# 共享内部工具
# ---------------------------------------------------------------------------


def _site_package_entry_exists(site: Path, name: str) -> bool:
    """Return whether an importable top-level package/module exists in ``site``."""
    if (site / name).exists() or (site / f"{name}.py").is_file():
        return True
    # Native-only modules carry an ABI suffix on Windows/Linux (for example
    # ``module.cp311-win_amd64.pyd``), so they cannot be checked by one exact
    # filename.  The glob is restricted to import-name prefixes and does not
    # match the usual ``name-version.dist-info`` metadata directory.
    return any(
        path.is_file()
        for pattern in (f"{name}*.pyd", f"{name}*.so", f"{name}*.dylib")
        for path in site.glob(pattern)
    )


def _uses_host_venv() -> bool:
    """打包形态的平台差异：unix 打包版用宿主 python3 创建的 venv。

    仅在 ``sys.frozen``（官方打包版）且非 Windows 时成立；源码模式依赖开发
    环境自己的 uv 与解释器，托管目录布局与 Windows 打包版一致（扁平
    site-packages）。
    """
    return bool(getattr(sys, "frozen", False)) and sys.platform != "win32"


def _find_bootstrap_asset(filename: str) -> Path | None:
    """在 bundle / exe 邻目录里找安装资产（embedded zip、get-pip.py）。

    仅打包版安装流程使用；源码模式走 uv（见 :meth:`ManagedRuntime.install`）。
    """
    candidates: list[Path] = [
        asset_path(f"bootstrap/{filename}"),
        Path(sys.executable).resolve().parent / "bootstrap" / filename,
    ]
    for candidate in candidates:
        if candidate.is_file():
            return candidate.resolve()
    return None


def _extract_embed_python(zip_path: Path, target_dir: Path) -> None:
    """解压 embedded Python 并打开 site + target 支持（改 python*._pth）。"""
    target_dir.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(zip_path) as archive:
        archive.extractall(target_dir)
    pth_files = sorted(target_dir.glob("python*._pth"))
    if not pth_files:
        return
    pth_path = pth_files[0]
    text = pth_path.read_text(encoding="utf-8")
    text = text.replace("#import site", "import site")
    # 嵌入版 Python 的 _pth 控制 sys.path 且忽略 PYTHONPATH；把 pip --target
    # 安装目录 ../site-packages 加进去。
    if "../site-packages" not in text:
        text = text.rstrip() + "\n../site-packages\n"
    pth_path.write_text(text, encoding="utf-8", newline="\n")


def _get_pip_command(python_exe: Path, get_pip_path: Path) -> list[str]:
    """Build the command to bootstrap pip into an embedded Python."""
    return [str(python_exe), str(get_pip_path), PIP_BOOTSTRAP_REQUIREMENT]


def _uv_install_command(
    uv_executable: Path | None,
    interpreter: Path,
    target_dir: Path,
    requirements_file: Path | None,
    *,
    index_url: str = "https://pypi.org/simple",
    extra_index_url: str | None = None,
) -> list[str]:
    """Build the source-mode install command: reuse the dev interpreter, no downloads.

    ``uv`` 自带锁定解析与并行下载；``--python`` 指向 MAW 自己的 venv 解释器，
    依赖经 ``--target site-packages`` 与打包版保持同一目录布局，因此
    status / verify / worker 启动逻辑在两种模式下完全一致。
    """
    if uv_executable is None:
        raise ManagedRuntimeError("源码模式安装需要 uv（https://docs.astral.sh/uv/）。")
    command = [
        str(uv_executable),
        "pip",
        "install",
        "--python",
        str(interpreter),
        "--target",
        str(target_dir),
        # 镜像快照可能缺少某个锁定的精确版本（如 torch 生态传递依赖）；
        # 与 moss 清单冻结管线一致采用聚合索引策略，避免 first-index-wins 误杀。
        "--index-strategy",
        "unsafe-best-match",
        "--index-url",
        index_url,
    ]
    if extra_index_url:
        command.extend(["--extra-index-url", extra_index_url])
    if requirements_file is not None:
        command.extend(["-r", str(requirements_file)])
    return command


def _venv_pip_install_command(
    python_exe: Path,
    *,
    index_url: str = "https://pypi.org/simple",
    extra_index_url: str | None = None,
    requirements_file: Path | None = None,
) -> list[str]:
    """Build the pip install command inside a host venv（无 --target，直装 venv）。"""
    command = [
        str(python_exe), "-m", "pip", "install", "--upgrade", "-vv", "--progress-bar", "raw",
        "--index-url", index_url,
    ]
    if extra_index_url:
        command.extend(["--extra-index-url", extra_index_url])
    if requirements_file is not None:
        command.extend(["-r", str(requirements_file)])
    return command


def _pip_install_command(
    python_exe: Path,
    target_dir: Path,
    requirements_file: Path | None,
    *,
    index_url: str = "https://pypi.org/simple",
    extra_index_url: str | None = None,
    packages: list[str] | None = None,
) -> list[str]:
    """Build a pip install --target command for the managed runtime."""
    command = [
        str(python_exe), "-m", "pip", "install", "--upgrade", "-vv", "--progress-bar", "raw",
        "--target", str(target_dir),
        "--index-url", index_url,
    ]
    if extra_index_url:
        command.extend(["--extra-index-url", extra_index_url])
    if requirements_file is not None:
        command.extend(["-r", str(requirements_file)])
    if packages:
        command.extend(packages)
    return command


def _requirement_package_names(path: Path) -> set[str]:
    """Extract lowercased package names from a frozen requirements.txt for progress tracking."""
    names: set[str] = set()
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        match = re.match(r"^([A-Za-z0-9_.-]+)", line)
        if match:
            names.add(match.group(1).casefold())
    return names


def _has_cuda() -> bool:
    """Detect NVIDIA CUDA availability via nvidia-smi."""
    nvidia_smi = shutil.which("nvidia-smi")
    if nvidia_smi is None:
        return False
    try:
        result = subprocess.run(
            [nvidia_smi, "--query-gpu=name", "--format=csv,noheader"],
            capture_output=True,
            timeout=10,
        )
        return result.returncode == 0
    except (subprocess.TimeoutExpired, OSError):
        return False


def _resolve_extra_index(extra_index: str | None) -> str | None:
    """安装期解析 PyTorch extra index；环境变量 MAW_PYTORCH_INDEX 可整源替换。

    download.pytorch.org 没有官方镜像，在部分网络环境长期不可达（#127），
    而 pip/uv 会用它参与所有依赖的版本解析，把它换成可达镜像是失败时的
    主要自救手段。frozen 清单带哈希，镜像分发的同版本 wheel 可正常通过校验。
    """
    if not extra_index:
        return extra_index
    override = os.environ.get("MAW_PYTORCH_INDEX", "").strip()
    return override or extra_index


#: 安装命令输出里的网络类失败特征：镜像限频/拒绝（403、429）、网关类 5xx、
#: 超时与连接中断。HTTP 状态码两组分别覆盖 pip（「HTTP Error 403」）与 uv
#: （「HTTP status client error (403 Forbidden)」「HTTP status 403」）的实际
#: 措辞——uv 的 HTTP 与状态码之间隔着「status client error」，不能沿用 pip
#: 的邻接写法；uv 的超时/断连措辞（operation timed out、connection refused、
#: Failed to fetch）与 pip/urllib3（ReadTimeoutError、ConnectionError 等）
#: 并列收录。缺候选/哈希不匹配另行分类。404（pip 与 uv 均有对应形态）有意排除。
_NETWORK_FAILURE_PATTERN = re.compile(
    r"HTTP(?:\s+Error)?\s*(?:403|429|5\d\d)"
    r"|HTTP\s+status(?:\s+client\s+error)?\s*\(?\s*(?:403|429|5\d\d)"
    r"|ReadTimeoutError|ConnectionError|IncompleteRead"
    r"|Max retries exceeded|SSLError"
    r"|operation timed out|Failed to fetch|connection refused",
    re.IGNORECASE,
)

#: 网络换源尝试次数上限（最快源 + 2 个候补）；内容错误可额外尝试一次官方源。
MIRROR_RETRY_ATTEMPTS = 3

_HASH_MISMATCH_REASON = "下载文件与清单哈希不匹配"
_HASH_MISMATCH_PATTERN = re.compile(
    r"do not match the hashes from the requirements file|\bhash mismatch\b", re.IGNORECASE,
)
_MISSING_CANDIDATE_PATTERN = re.compile(
    # pip 的两条错误；uv resolver 的具体原因（不是泛化的 No solution found）。
    r"Could not find a version that satisfies the requirement|No matching distribution found for"
    r"|(?:there (?:is|are) no (?:available )?versions? of|was not found in the package registry)\b"
    r"|only (?:the following versions of .+ are available|\S+==\S+ is available)\b",
    re.IGNORECASE,
)
_INSTALL_HARD_ERROR_PATTERN = re.compile(r"^\s*(?:error:|[×✗]\s)", re.IGNORECASE)
_INSTALL_ERROR_CONTINUATION_PATTERN = re.compile(r"^(?:\s+|[│├╰]|Caused by:)", re.IGNORECASE)
# runner 的退出码前缀可能紧贴第一行的 WARNING。
_INSTALL_WARNING_PATTERN = re.compile(r"(?:^|）。)\s*warning:", re.IGNORECASE)
# Apostrophes and parentheses are valid in URL credentials and query values.
_HTTP_URL_PATTERN = re.compile(r"https?://[^\s\"<>`]+", re.IGNORECASE)

_PIP_LOOKUP_PATTERN = re.compile(r"^(Could not fetch URL|Fetched page) (\S+?)(?=:\s|\s)(.*)$")
_PIP_LOOKUP_TRACE_PATTERN = re.compile(
    r"(?:^|）。)\s*(?:Could not fetch URL |Fetched page |Getting page |Fetching project page |"
    r"Found index url |Found link |Skipping link:|\* https?://)",
)
_PIP_MISSING_PATTERN = re.compile(
    r"^ERROR: (?:Could not find a version that satisfies the requirement|No matching distribution found for) "
    r"([A-Za-z0-9_.-]+)(==[^\s(;]+)?(?=[<>=!~\[\s(;]|$)",
)
_PIP_CUDA_PIN_PATTERN = re.compile(r"==[0-9][A-Za-z0-9.!_-]*\+cu[0-9]+", re.IGNORECASE)
_PIP_LOOKUP_HTTP_FAILURE_PATTERN = re.compile(r"^:\s*(?:403|429) Client Error:")
_PIP_PROGRESS_PATTERN = re.compile(
    r"^\s*(?:WARNING:|ERROR:|Looking in indexes:|Collecting |Downloading |Resuming download |Progress [0-9]+ of [0-9]+$|Using cached |"
    r"Processing |Requirement already satisfied:|Installing |Successfully )",
)


class _PipIndexLookup:
    """Correlate pip -vv's final lookup outcome with the exact missing project."""

    def __init__(self, index_url: str) -> None:
        self.prefix = _index_label(index_url).rstrip("/") + "/"
        self.failures: dict[str, str] = {}
        self.fetched: set[str] = set()
        self.missing: str | None = None
        self.cuda_pinned = False

    def observe(self, line: str) -> None:
        if match := _PIP_MISSING_PATTERN.match(line):
            self.missing = re.sub(r"[-_.]+", "-", match[1]).lower()
            self.cuda_pinned = self.missing in {"torch", "torchaudio"} and bool(
                _PIP_CUDA_PIN_PATTERN.fullmatch(match[2] or "")
            )
            # (from versions: ...) aggregates every index and cannot establish
            # that this specific index answered for the project.
            return
        if _INSTALL_HARD_ERROR_PATTERN.match(line):
            self.missing = None
            self.cuda_pinned = False
        if not (match := _PIP_LOOKUP_PATTERN.match(line)):
            return
        operation, url, detail = match.groups()
        page = _index_label(url).rstrip("/")
        if not page.startswith(self.prefix):
            return
        project = page[len(self.prefix):]
        if not re.fullmatch(r"[A-Za-z0-9_.-]+", project):
            return
        project = re.sub(r"[-_.]+", "-", project).lower()
        # Relative Retry warnings do not say if the last attempt succeeded,
        # nor distinguish main/extra with identical paths. Use the full URL
        # in pip's debug outcome instead. HTTP 404 is not a network error.
        if operation == "Fetched page":
            self.fetched.add(project)
        elif detail.endswith(" - skipping") and (
            _NETWORK_FAILURE_PATTERN.search(detail)
            or _PIP_LOOKUP_HTTP_FAILURE_PATTERN.match(detail)
            or "didn't respond within" in detail or "Read timed out" in detail
        ):
            self.failures[project] = _redact_install_output(line)[:160]

    @property
    def network_summary(self) -> str | None:
        if self.missing is not None and self.missing not in self.fetched:
            return self.failures.get(self.missing)
        return None


def _dependency_content_failure(text: str) -> str | None:
    if _HASH_MISMATCH_PATTERN.search(text):
        return _HASH_MISMATCH_REASON
    if _MISSING_CANDIDATE_PATTERN.search(text):
        return "当前源未提供符合锁定版本及当前平台的候选包"
    return None


def _looks_like_network_failure(error: BaseException) -> bool:
    """判断安装命令失败是否属于换源可能救回来的网络类错误。"""
    return bool(_NETWORK_FAILURE_PATTERN.search(str(error)))


def _failure_blames_extra_index(error: BaseException | str, extra_index: str | None) -> bool:
    """判断失败是否归因于 PyTorch extra index 本身。

    主源换掉救不了 extra 不可达（GPU 轮子只有一个来源），此时换源重试只会
    把同样的失败再拖两轮；extra 的可达性已由安装前的 probe 单独把关。

    归因要求错误文本里出现以 extra_index 为前缀的完整 URL（容许尾随包路径
    与尾斜杠差异）：用户可能把 MAW_PIP_INDEX 与 MAW_PYTORCH_INDEX 指到同一
    镜像主机，裸主机名匹配会把主源失败误判成 extra 失败、跳过换源。
    """
    if not extra_index:
        return False
    prefix = _index_label(extra_index).rstrip("/").lower()
    for line in str(error).splitlines():
        if "looking in indexes:" in line.lower() or _INSTALL_WARNING_PATTERN.search(line):
            continue  # 源列表和可恢复的警告不是失败归因。
        for match in _HTTP_URL_PATTERN.finditer(line):
            url = _index_label(match.group(0)).rstrip("/:,").lower()
            if url != "<无效源>" and (url == prefix or url.startswith(prefix + "/")):
                return True
    return False


def _network_failure_summary(error: BaseException) -> str:
    """从失败输出里压缩出一行可读摘要（优先取命中网络特征的那一行）。"""
    text = _redact_install_output(str(error))
    for line in text.splitlines():
        if _NETWORK_FAILURE_PATTERN.search(line):
            return line.strip()[:160] or "未知错误"
    return text.strip()[:160] or "未知错误"


def _index_label(index_url: str) -> str:
    """显示索引的地址，去掉 URL 的 userinfo、查询参数与 fragment。"""
    try:
        url = urlparse(index_url)
        if url.scheme in {"http", "https"} and url.hostname:
            return f"{url.scheme}://{url.netloc.rsplit('@', 1)[-1]}{url.path}"
    except ValueError:
        pass
    return "<无效源>"


def _is_official_index(index_url: str) -> bool:
    return _index_label(index_url).lower().rstrip("/") in {FALLBACK_SOURCE, "https://pypi.org:443/simple"}


def _redact_install_output(text: str) -> str:
    return redact_sensitive_text(_HTTP_URL_PATTERN.sub(lambda match: _index_label(match.group(0)), text))


def _mirror_label(index_url: str) -> str:
    return urlparse(_index_label(index_url)).netloc or "<无效源>"


def _mirror_retry_exhausted_message(failures: list[tuple[str, str]]) -> str:
    """全部候选源用尽后的错误正文：列出已尝试源与各自失败摘要 + 自救指引。"""
    lines = ["依赖安装失败：所有候选镜像源均不可用。已尝试："]
    for number, (index_url, summary) in enumerate(failures, start=1):
        lines.append(f"{number}. {_index_label(index_url)} — {summary}")
    lines.append("网络恢复后可直接重试；也可设置环境变量 MAW_PIP_INDEX 指定可用的镜像源（逗号分隔多个候选）后再试。")
    return "\n".join(lines)


def _bootstrap_line(emit: RuntimeEvent) -> RuntimeLine:
    def report(line: str) -> None:
        text = line.strip()
        if text:
            emit(text, None, "bootstrap")

    return report


def _transfer_size(n: int) -> str:
    for unit, divisor in (("GiB", 1 << 30), ("MiB", 1 << 20), ("KiB", 1 << 10)):
        if n >= divisor:
            return f"{n / divisor:.1f} {unit}"
    return f"{n} B"


def _dependency_line(emit: RuntimeEvent, *, pip_raw: bool) -> RuntimeLine:
    """pip raw counters belong to the preceding file, not the whole install.

    The development uv installer can prepare several packages concurrently. Its
    package announcements carry no transferred-byte count; never infer one.
    """
    filename = ""
    last_update = None
    last_received = 0

    def report(line: str) -> None:
        nonlocal filename, last_update, last_received
        text = line.strip()
        if not text:
            return
        progress = re.fullmatch(r"Progress ([0-9]{1,20}) of ([0-9]{1,20})", text)
        if pip_raw and progress:
            if not filename:
                return
            received, total = map(int, progress.groups())
            now = time.monotonic()
            if last_update is not None and received < last_received:
                last_update = None  # restarted file: never carry rates across attempts
            elapsed = now - last_update if last_update is not None else 0.0
            if last_update is not None and elapsed < 1 and received != total:
                return
            rate = int((received - last_received) / elapsed) if elapsed >= 1 else 0
            last_update, last_received = now, received
            detail = f"{filename} · {_transfer_size(received)}"
            percent = None
            if total and received <= total:
                percent = received * 100 // total
                detail += f" / {_transfer_size(total)} · {percent}%"
            if rate > 0:
                detail += f" · {_transfer_size(rate)}/s"
            emit(detail, percent, "download")
            return
        filename = ""
        last_update = None
        last_received = 0
        stage = "dependencies"
        artifact = re.match(r"(?:Downloading|Resuming download) (\S+)", text)
        if artifact:
            stage = "download"
            # Work on the already redacted text. Don't echo a signed URL or
            # assign counters to a previously downloaded artifact.
            filename = artifact[1].rsplit("/", 1)[-1] if pip_raw else ""
        elif text.startswith(("Using cached ", "Requirement already satisfied:")):
            stage = "cached"
        elif text.startswith(("Installing ", "Installed ", "Successfully installed")):
            stage = "install"
        emit(text, None, stage)

    return report


def _run_process(
    command: list[str],
    *,
    env: Mapping[str, str],
    cancel: Event,
    on_line: RuntimeLine,
    cwd: str,
    error_class: type[ManagedRuntimeError],
    cancelled_class: type[RuntimeCancelled],
    cancelled_message: str,
    message_prefix: str,
) -> int:
    """运行子进程树，支持取消；失败时优先提取 JSON error 行（OCR worker 协议）。"""
    if cancel.is_set():
        raise cancelled_class(cancelled_message)
    try:
        process = popen_process_tree(
            command,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            encoding="utf-8",
            errors="replace",
            env=dict(env),
            cwd=cwd,
            **process_group_kwargs(),
        )
    except OSError as error:
        raise error_class(f"无法启动{message_prefix}命令：{error}") from error

    output: list[str] = []
    lines: queue.Queue[str | None] = queue.Queue()
    reader = threading.Thread(
        target=_read_process_lines,
        args=(process.stdout, lines),
        name="maw-runtime-output",
        daemon=True,
    )
    completed = False
    try:
        reader.start()
        while True:
            if cancel.is_set():
                raise cancelled_class(cancelled_message)
            try:
                raw_line = lines.get(timeout=0.1)
            except queue.Empty:
                if process.poll() is not None and not reader.is_alive():
                    break
                continue
            if raw_line is None:
                break
            line = raw_line.rstrip("\r\n")
            if line:
                # Large transient payloads (e.g. preview JPEGs) must not accumulate
                # in diagnostics or appear in a worker failure message.
                if on_line(line) is not False:
                    output.append(line)
        # A worker may close stdout before exiting; cancellation must remain
        # responsive while waiting for its final exit as well.
        while True:
            if cancel.is_set():
                raise cancelled_class(cancelled_message)
            try:
                return_code = process.wait(timeout=0.1)
                break
            except subprocess.TimeoutExpired:
                continue
        completed = True
    finally:
        # Includes KeyboardInterrupt / SystemExit and callback exceptions, not
        # just Event cancellation. Only the tree created above is reclaimed.
        try:
            if completed:
                release_process_tree(process)
            else:
                terminate_process_tree(process)
        finally:
            if reader.ident is not None:
                reader.join(timeout=1.0)
            # Closing a stream being read in another thread may block forever
            # on its I/O lock. Only close here once the bounded join succeeds.
            if not reader.is_alive() and process.stdout is not None:
                try:
                    process.stdout.close()
                except (OSError, ValueError):
                    pass
    if return_code != 0:
        for line in reversed(output):
            try:
                message = json.loads(line)
            except ValueError:
                continue
            if isinstance(message, Mapping) and message.get("type") == "error":
                raise error_class(str(message.get("detail") or f"{message_prefix}命令失败"))
        detail = "\n".join(output[-8:])
        raise error_class(f"{message_prefix}命令失败（退出码 {return_code}）。{detail}")
    return return_code


def _read_process_lines(stdout: TextIO | None, lines: queue.Queue[str | None]) -> None:
    try:
        if stdout is not None:
            for line in stdout:
                lines.put(line)
    finally:
        lines.put(None)


def _may_cancel(cancel: Event, spec: RuntimeSpec) -> None:
    if cancel.is_set():
        raise spec.cancelled_class(spec.cancelled_message)
