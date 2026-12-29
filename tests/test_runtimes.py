"""Tests for the shared managed-runtime abstraction (maw.runtimes).

安装过程不联网：embedded Python 解压 / pip 安装 / verify 全部 mock，只断言
构造出的命令参数（-r / 镜像 / extra index / CUDA 兜底）与状态机迁移。
"""

from __future__ import annotations

from tests.compact_assertions import CompactContainerAssertions

import json
import os
import shutil
import sys
import tempfile
import unittest
from pathlib import Path
from threading import Event
from unittest import mock

import maw.runtimes as runtimes  # noqa: F401  (intentionally imported for registry coverage)
import maw.runtimes.base as base_mod
from maw.runtime_manifest import STATUS_INSTALLING, STATUS_READY, write_runtime_manifest
from maw.runtimes import LOCAL, MOSS, OCR, get_runtime
from maw.runtimes import pathwin
from maw.runtimes.base import ManagedRuntime, ManagedRuntimeError, RuntimeCancelled, RuntimeSpec
from maw.runtimes.local_spec import LOCAL_SPEC, PYTORCH_INDEX, LocalRuntimeCancelled, LocalRuntimeError
from maw.runtimes.moss_spec import MOSS_SPEC, PYTORCH_INDEX as MOSS_PYTORCH_INDEX
from maw.runtimes.ocr_spec import OCR_MODEL_ID, OCR_SPEC

PYTHON_RELATIVE = "python/python.exe" if os.name == "nt" else "python/bin/python"


def _fake_extract(_zip_path: Path, target_dir: Path) -> None:
    """假解压：制造 Windows embedded 布局的 python 占位（内嵌流测试固定 win32）。"""
    python = target_dir / "python.exe"
    python.parent.mkdir(parents=True, exist_ok=True)
    python.write_bytes(b"python")


class RuntimeRegistryTests(unittest.TestCase):
    def test_default_runtime_reuses_maw_except_existing_preview_or_overrides(self) -> None:
        with (
            tempfile.TemporaryDirectory() as directory,
            mock.patch("maw.app_paths.user_data_parent", return_value=Path(directory).resolve()),
            mock.patch.dict(os.environ, {"MAW_APP_DATA_ROOT": "", "MAW_LOCAL_RUNTIME_ROOT": ""}),
        ):
            parent = Path(directory).resolve()
            shared = parent / "MAW" / "local-runtime"
            preview = parent / "MAW-Starlight" / "local-runtime"
            self.assertEqual(LOCAL.resolve_root(), shared)
            shared.mkdir(parents=True)
            write_runtime_manifest(shared, status=STATUS_READY, runtime_version=LOCAL_SPEC.runtime_version,
                                   python_version=LOCAL_SPEC.python_version)
            for package in LOCAL_SPEC.package_dirs:
                (LOCAL.site_packages(shared) / package).mkdir(parents=True)
            preview.mkdir(parents=True)
            self.assertEqual(LOCAL.resolve_root(), shared)
            self.assertTrue(LOCAL.status().ready)
            write_runtime_manifest(preview, status=STATUS_INSTALLING, runtime_version=LOCAL_SPEC.runtime_version,
                                   python_version=LOCAL_SPEC.python_version)
            self.assertEqual(LOCAL.resolve_root(), preview)
            os.environ["MAW_APP_DATA_ROOT"] = str(parent / "portable")
            self.assertEqual(LOCAL.resolve_root(), parent.resolve() / "portable" / "local-runtime")
            os.environ["MAW_LOCAL_RUNTIME_ROOT"] = str(parent / "custom")
            self.assertEqual(LOCAL.resolve_root(), parent.resolve() / "custom")
            self.assertEqual(LOCAL.resolve_root(shared), shared.resolve())

    def test_builtin_instances_expose_spec_key_and_get_runtime_resolves(self) -> None:
        self.assertEqual(LOCAL.spec.key, "local")
        self.assertEqual(OCR.spec.key, "ocr")
        self.assertEqual(MOSS.spec.key, "moss")
        self.assertIs(get_runtime("local"), LOCAL)
        self.assertIs(get_runtime("ocr"), OCR)
        self.assertIs(get_runtime("moss"), MOSS)

    def test_runtime_default_directories_are_distinct(self) -> None:
        self.assertEqual(
            {LOCAL.spec.dir_name, OCR.spec.dir_name, MOSS.spec.dir_name},
            {"local-runtime", "ocr-runtime", "local-runtime-moss"},
        )

    def test_get_runtime_unknown_key_raises(self) -> None:
        with self.assertRaises(KeyError):
            get_runtime("nonsense")

    def test_specs_are_frozen_declarations(self) -> None:
        for spec in (LOCAL_SPEC, OCR_SPEC):
            self.assertIsInstance(spec, RuntimeSpec)
            self.assertIsInstance(spec.package_dirs, tuple)
            self.assertTrue(spec.verify_command)
            self.assertTrue(spec.requirements_key)
        self.assertIsInstance(LOCAL, ManagedRuntime)

    def test_moss_spec_is_real_embedded_spec_not_placeholder(self) -> None:
        # uv 迁移后 moss 与 local/ocr 走同一 embedded + frozen txt 机制：
        # 无 install_uv 占位、无手写 requirements 列表。
        self.assertFalse(getattr(MOSS.spec, "install_uv", False))
        self.assertIsNone(MOSS.spec.requirements)
        self.assertEqual(MOSS.spec.package_dirs, ("certifi", "moss_transcribe_diarize", "modelscope", "transformers", "torch", "torchaudio"))
        self.assertEqual(MOSS.spec.requirements_key, "moss")
        self.assertEqual(MOSS.spec.requirements_bundle_name, "requirements-moss.txt")

    def test_verify_command_imports_every_package_dir(self) -> None:
        # 安装自检必须 import 齐 package_dirs 的全部关键包：依赖清单与 spec
        # 脱节（如 reapeaks→quapeaks 改名后仍按陈旧清单装旧包）时，安装要在
        # verify 阶段当场报错，而不是静默成功后陷入「需要修复」循环。
        for runtime in (LOCAL, OCR, MOSS):
            for package in runtime.spec.package_dirs:
                self.assertIn(package, runtime.spec.verify_command, f"{runtime.spec.key}: {package}")


class RuntimePathTests(unittest.TestCase):
    @mock.patch("maw.runtimes.base.sys.frozen", True, create=True)
    @mock.patch("maw.runtimes.base.sys.platform", "win32")
    def test_frozen_windows_embedded_path_is_stable_on_unix_runners(self) -> None:
        root = Path("runtime")
        self.assertEqual(LOCAL.python_path(root), root / "python" / "python.exe")


class RuntimeInstallCommandTests(unittest.TestCase):
    # 内嵌流（embedded）测试固定 win32 + frozen：install 分支、CUDA 兜底与
    # python_path 布局在 mac/linux CI 上与 Windows 一致。resolve_root 的
    # win32 分支会先算 fallback 路径比对（需要 current_user_sid → WinDLL），
    # 非 Windows 平台没有该 API，各测试显式 mock SID（形态同
    # tests/test_runtime_winsecurity.py）。
    @mock.patch("maw.runtimes.pathwin.winsecurity.current_user_sid", new=mock.MagicMock(return_value="S-1-5-21-1-2-3-1001"))
    @mock.patch("maw.runtimes.base.sys.frozen", True, create=True)
    @mock.patch("maw.runtimes.base.sys.platform", "win32")
    @mock.patch("maw.runtimes.base.probe_index_reachable", new=mock.MagicMock(return_value=True))
    def test_local_install_uses_requirements_mirror_and_cu130_extra_index(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir) / "local-runtime"
            requirements_txt = Path(temp_dir) / "requirements-local.txt"
            requirements_txt.write_text("funasr==1.4.2\nqwen-asr==0.0.6\njieba==0.42.1\n", encoding="utf-8")
            calls: list[list[str]] = []

            def fake_run(command: list[str], **_kwargs: object) -> int:
                calls.append(command)
                if "install" in command:
                    site = root / "site-packages"
                    for name in ("certifi", "faster_whisper", "funasr", "qwen_asr", "jieba", "torch", "torchaudio", "quapeaks", "sherpa_onnx", "soundfile"):
                        (site / name).mkdir(parents=True, exist_ok=True)
                return 0

            with mock.patch("maw.runtimes.base._find_bootstrap_asset", side_effect=[Path("embed.zip"), Path("get-pip.py")]):
                with mock.patch("maw.runtimes.base._extract_embed_python", side_effect=_fake_extract):
                    with mock.patch.object(LOCAL, "requirements_path", return_value=requirements_txt):
                        with mock.patch("maw.runtimes.base._has_cuda", return_value=True):
                            with mock.patch("maw.runtimes.base.ranked_mirrors", return_value=["https://pypi.org/simple"]):
                                with mock.patch("maw.runtimes.base._run_process", side_effect=fake_run):
                                    status = LOCAL.install(runtime_root=root)

            install_command = calls[1]
            verify_command = calls[2]
            self.assertTrue(status.ready)
            self.assertEqual(status.status, "ready")
            self.assertIn("-r", install_command)
            self.assertTrue(any("requirements-local.txt" in str(arg) for arg in install_command))
            self.assertIn("--index-url", install_command)
            self.assertIn("https://pypi.org/simple", install_command)
            self.assertIn("--extra-index-url", install_command)
            self.assertIn(PYTORCH_INDEX, install_command)
            # verify 命令是 python -c 自检
            self.assertTrue(any("import jieba" in str(arg) for arg in verify_command))

    @mock.patch("maw.runtimes.pathwin.winsecurity.current_user_sid", new=mock.MagicMock(return_value="S-1-5-21-1-2-3-1001"))
    @mock.patch("maw.runtimes.base.probe_index_reachable", return_value=False)
    @mock.patch("maw.runtimes.base.sys.frozen", True, create=True)
    @mock.patch("maw.runtimes.base.sys.platform", "win32")
    def test_install_fails_fast_when_pytorch_index_unreachable(self, probe: mock.MagicMock) -> None:
        """#127 缺陷 2：PyTorch 源不可达时立刻失败并给出可操作提示。

        pip/uv 会用 extra index 参与所有依赖的候选解析，源不可达时只会以
        无关包（issue 里的 msgpack）的 "from versions: none" 收场。
        """
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir) / "local-runtime"
            requirements_txt = Path(temp_dir) / "requirements-local.txt"
            requirements_txt.write_text("funasr==1.4.2\nmsgpack==1.0.3\n", encoding="utf-8")
            calls: list[list[str]] = []

            def fake_run(command: list[str], **_kwargs: object) -> int:
                calls.append(command)
                return 0

            with mock.patch("maw.runtimes.base._find_bootstrap_asset", side_effect=[Path("embed.zip"), Path("get-pip.py")]):
                with mock.patch("maw.runtimes.base._extract_embed_python", side_effect=_fake_extract):
                    with mock.patch.object(LOCAL, "requirements_path", return_value=requirements_txt):
                        with mock.patch("maw.runtimes.base._has_cuda", return_value=True):
                            with mock.patch("maw.runtimes.base.ranked_mirrors", return_value=["https://pypi.org/simple"]):
                                with mock.patch("maw.runtimes.base._run_process", side_effect=fake_run):
                                    with self.assertRaises(LocalRuntimeError) as context:
                                        LOCAL.install(runtime_root=root)

        probe.assert_called_once_with(PYTORCH_INDEX)
        # 依赖安装整体没有开始（只有 get-pip 一段先跑）
        self.assertEqual(len(calls), 1)
        self.assertIn("MAW_PYTORCH_INDEX", str(context.exception))
        self.assertIn("download.pytorch.org", str(context.exception))

    @mock.patch("maw.runtimes.pathwin.winsecurity.current_user_sid", new=mock.MagicMock(return_value="S-1-5-21-1-2-3-1001"))
    @mock.patch("maw.runtimes.base.probe_index_reachable", return_value=True)
    @mock.patch("maw.runtimes.base.sys.frozen", True, create=True)
    @mock.patch("maw.runtimes.base.sys.platform", "win32")
    def test_extra_index_env_override_swaps_pytorch_source(self, _probe: mock.MagicMock) -> None:
        """#127 缺陷 2：MAW_PYTORCH_INDEX 可把 PyTorch 源整源替换为可达镜像。"""
        mirror = "https://mirrors.aliyun.com/pytorch-wheels/cu130"
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir) / "local-runtime"
            requirements_txt = Path(temp_dir) / "requirements-local.txt"
            requirements_txt.write_text("funasr==1.4.2\nqwen-asr==0.0.6\n", encoding="utf-8")
            calls: list[list[str]] = []

            def fake_run(command: list[str], **_kwargs: object) -> int:
                calls.append(command)
                if "install" in command:
                    site = root / "site-packages"
                    for name in ("certifi", "faster_whisper", "funasr", "qwen_asr", "jieba", "torch", "torchaudio", "quapeaks", "sherpa_onnx", "soundfile"):
                        (site / name).mkdir(parents=True, exist_ok=True)
                return 0

            with mock.patch("maw.runtimes.base._find_bootstrap_asset", side_effect=[Path("embed.zip"), Path("get-pip.py")]):
                with mock.patch("maw.runtimes.base._extract_embed_python", side_effect=_fake_extract):
                    with mock.patch.object(LOCAL, "requirements_path", return_value=requirements_txt):
                        with mock.patch("maw.runtimes.base._has_cuda", return_value=True):
                            with mock.patch("maw.runtimes.base.ranked_mirrors", return_value=["https://pypi.org/simple"]):
                                with mock.patch("maw.runtimes.base._run_process", side_effect=fake_run):
                                    with mock.patch.dict(os.environ, {"MAW_PYTORCH_INDEX": mirror}):
                                        status = LOCAL.install(runtime_root=root)

            install_command = calls[1]
            self.assertTrue(status.ready)
            self.assertIn("--extra-index-url", install_command)
            self.assertIn(mirror, install_command)
            self.assertNotIn(PYTORCH_INDEX, install_command)

    @mock.patch("maw.runtimes.pathwin.winsecurity.current_user_sid", new=mock.MagicMock(return_value="S-1-5-21-1-2-3-1001"))
    @mock.patch("maw.runtimes.base.sys.frozen", True, create=True)
    @mock.patch("maw.runtimes.base.sys.platform", "win32")
    def test_ocr_install_skips_cu130_extra_index(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir) / "ocr-runtime"
            requirements_txt = Path(temp_dir) / "requirements-ocr.txt"
            requirements_txt.write_text("numpy==2.4.6\nonnxruntime==1.28.0\nrapidocr==3.9.2\nPillow==11.0.0\n", encoding="utf-8")
            calls: list[list[str]] = []

            def fake_run(command: list[str], **_kwargs: object) -> int:
                calls.append(command)
                if "install" in command:
                    site = root / "site-packages"
                    for name in ("certifi", "numpy", "onnxruntime", "PIL", "rapidocr"):
                        (site / name).mkdir(parents=True, exist_ok=True)
                return 0

            with mock.patch("maw.runtimes.base._find_bootstrap_asset", side_effect=[Path("embed.zip"), Path("get-pip.py")]):
                with mock.patch("maw.runtimes.base._extract_embed_python", side_effect=_fake_extract):
                    with mock.patch.object(OCR, "requirements_path", return_value=requirements_txt):
                        with mock.patch("maw.runtimes.base.ranked_mirrors", return_value=["https://pypi.org/simple"]):
                            with mock.patch("maw.runtimes.base._run_process", side_effect=fake_run):
                                status = OCR.install(runtime_root=root)

            install_command = calls[1]
            self.assertTrue(status.ready)
            manifest = json.loads((root / "runtime.json").read_text(encoding="utf-8"))
            self.assertEqual(manifest["modelId"], OCR_MODEL_ID)
            self.assertIn("-r", install_command)
            self.assertTrue(any("requirements-ocr.txt" in str(arg) for arg in install_command))
            self.assertIn("--index-url", install_command)
            self.assertNotIn("extra-index-url", install_command)

    # 类装饰器语义（win32 + frozen）由下方两个 mock 提供：CUDA 兜底只对非
    # darwin 平台执行，win32 同时保证不误入 unix venv 分支。
    @mock.patch("maw.runtimes.pathwin.winsecurity.current_user_sid", new=mock.MagicMock(return_value="S-1-5-21-1-2-3-1001"))
    @mock.patch("maw.runtimes.base.sys.frozen", True, create=True)
    @mock.patch("maw.runtimes.base.sys.platform", "win32")
    def test_local_install_falls_back_to_cpu_torch_without_nvidia(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir) / "local-runtime"
            requirements_txt = Path(temp_dir) / "requirements-local.txt"
            requirements_txt.write_text(
                "torch==2.13.0+cu130; sys_platform != 'darwin'\n"
                "torchaudio==2.11.0+cu130; sys_platform != 'darwin'\n"
                "funasr==1.4.2\n",
                encoding="utf-8",
            )
            cpu_txt = Path(temp_dir) / "requirements-local-cpu.txt"
            cpu_txt.write_text(
                "torch==2.13.0; sys_platform != 'darwin'\n"
                "torchaudio==2.11.0; sys_platform != 'darwin'\n"
                "funasr==1.4.2\n",
                encoding="utf-8",
            )
            calls: list[list[str]] = []

            def fake_run(command: list[str], **_kwargs: object) -> int:
                calls.append(command)
                if "install" in command:
                    site = root / "site-packages"
                    for name in ("certifi", "faster_whisper", "funasr", "qwen_asr", "jieba", "torch", "torchaudio", "quapeaks", "sherpa_onnx", "soundfile"):
                        (site / name).mkdir(parents=True, exist_ok=True)
                return 0

            def fake_requirements_path(*, cpu: bool = False) -> Path:
                return cpu_txt if cpu else requirements_txt

            with mock.patch("maw.runtimes.base._find_bootstrap_asset", side_effect=[Path("embed.zip"), Path("get-pip.py")]):
                with mock.patch("maw.runtimes.base._extract_embed_python", side_effect=_fake_extract):
                    with mock.patch.object(LOCAL, "requirements_path", side_effect=fake_requirements_path):
                        with mock.patch("maw.runtimes.base._has_cuda", return_value=False):
                            with mock.patch("maw.runtimes.base.ranked_mirrors", return_value=["https://pypi.org/simple"]):
                                with mock.patch("maw.runtimes.base._run_process", side_effect=fake_run):
                                    status = LOCAL.install(runtime_root=root)

            # 0=get-pip 1=依赖（CPU 版清单） 2=verify —— 旧「先装 cu130 再覆盖」步骤已移除
            install_command = calls[1]
            verify_command = calls[2]
            self.assertTrue(status.ready)
            # CPU 清单随包分发，首装直接调用：-r 指向 requirements-local-cpu.txt，
            # 且不再附加 cu130 extra index
            self.assertTrue(any(str(cpu_txt) in str(arg) for arg in install_command))
            self.assertNotIn("extra-index-url", install_command)
            self.assertNotIn("+cu130", cpu_txt.read_text(encoding="utf-8"))
            self.assertTrue(any("import jieba" in str(arg) for arg in verify_command))

    @mock.patch("maw.runtimes.pathwin.winsecurity.current_user_sid", new=mock.MagicMock(return_value="S-1-5-21-1-2-3-1001"))
    @mock.patch("maw.runtimes.base.sys.frozen", True, create=True)
    @mock.patch("maw.runtimes.base.sys.platform", "win32")
    @mock.patch("maw.runtimes.base.probe_index_reachable", new=mock.MagicMock(return_value=True))
    def test_moss_install_uses_frozen_txt_and_cu130_extra_index(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir) / "local-runtime-moss"
            requirements_txt = Path(temp_dir) / "requirements-moss.txt"
            requirements_txt.write_text(
                "transformers==5.16.1\ntorch==2.13.0+cu130\nmoss-transcribe-diarize @ https://github.com/OpenMOSS/MOSS-Transcribe-Diarize/archive/e607537b1b870475e7898969d40b864de8b691b6.zip\n",
                encoding="utf-8",
            )
            calls: list[list[str]] = []

            def fake_run(command: list[str], **_kwargs: object) -> int:
                calls.append(command)
                if "install" in command:
                    site = root / "site-packages"
                    for name in ("certifi", "moss_transcribe_diarize", "modelscope", "transformers", "torch", "torchaudio"):
                        (site / name).mkdir(parents=True, exist_ok=True)
                return 0

            with mock.patch("maw.runtimes.base._find_bootstrap_asset", side_effect=[Path("embed.zip"), Path("get-pip.py")]):
                with mock.patch("maw.runtimes.base._extract_embed_python", side_effect=_fake_extract):
                    with mock.patch.object(MOSS, "requirements_path", return_value=requirements_txt):
                        with mock.patch("maw.runtimes.base._has_cuda", return_value=True):
                            with mock.patch("maw.runtimes.base.ranked_mirrors", return_value=["https://pypi.org/simple"]):
                                with mock.patch("maw.runtimes.base._run_process", side_effect=fake_run):
                                    status = MOSS.install(runtime_root=root)

            install_command = calls[1]
            verify_command = calls[2]
            self.assertTrue(status.ready)
            self.assertIn("-r", install_command)
            self.assertTrue(any("requirements-moss.txt" in str(arg) for arg in install_command))
            self.assertIn("--index-url", install_command)
            self.assertIn("--extra-index-url", install_command)
            self.assertIn(PYTORCH_INDEX, install_command)
            # verify 命令是 python -c 自检（moss_transcribe_diarize 导入）
            self.assertTrue(any("moss_transcribe_diarize" in str(arg) for arg in verify_command))


class SourceModeInstallTests(unittest.TestCase):
    """源码模式（非打包）安装：零下载，直接复用开发环境的 uv 与解释器。"""

    @mock.patch("maw.runtimes.base.probe_index_reachable", new=mock.MagicMock(return_value=True))
    def test_source_mode_installs_via_uv_into_target_without_bootstrap(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir) / "local-runtime-moss"
            requirements_txt = Path(temp_dir) / "requirements-moss.txt"
            requirements_txt.write_text("transformers==5.16.1\n", encoding="utf-8")
            calls: list[list[str]] = []

            def fake_run(command: list[str], **_kwargs: object) -> int:
                calls.append(command)
                if "install" in command:
                    site = root / "site-packages"
                    for name in ("certifi", "moss_transcribe_diarize", "modelscope", "transformers", "torch", "torchaudio"):
                        (site / name).mkdir(parents=True, exist_ok=True)
                return 0

            def forbid_bootstrap(_filename: str) -> Path:
                raise AssertionError("source mode must not touch embedded bootstrap assets")

            with mock.patch("maw.runtimes.base.shutil.which", return_value=str(Path("C:/tools/uv.exe"))):
                with mock.patch("maw.runtimes.base._find_bootstrap_asset", side_effect=forbid_bootstrap):
                    with mock.patch.object(MOSS, "requirements_path", return_value=requirements_txt):
                        with mock.patch("maw.runtimes.base._has_cuda", return_value=True):
                            with mock.patch("maw.runtimes.base.ranked_mirrors", return_value=["https://pypi.org/simple"]):
                                with mock.patch.object(MOSS, "_ensure_frozen_requirements"):
                                    with mock.patch("maw.runtimes.base._run_process", side_effect=fake_run):
                                        status = MOSS.install(runtime_root=root)

            self.assertTrue(status.ready)
            # 源码模式没有解压/get-pip 步骤：只有 install + verify 两段。
            self.assertEqual(len(calls), 2)
            install_command = calls[0]
            verify_command = calls[-1]
            self.assertEqual(install_command[:3], [str(Path("C:/tools/uv.exe")), "pip", "install"])
            self.assertIn("--target", install_command)
            self.assertIn("-r", install_command)
            # 解释器是 MAW 自己的开发环境，而不是托管目录里的嵌入式 Python。
            self.assertNotIn(str(root), str(status.python_path))
            self.assertTrue(any("moss_transcribe_diarize" in str(arg) for arg in verify_command))

    def test_source_mode_without_uv_fails_with_install_hint(self) -> None:
        from maw.runtimes.base import ManagedRuntimeError

        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir) / "local-runtime"
            with mock.patch("maw.runtimes.base.shutil.which", return_value=None):
                with self.assertRaises(ManagedRuntimeError) as ctx:
                    LOCAL.install(runtime_root=root)

        self.assertIn("uv", str(ctx.exception))


class RuntimeStatusTransitionTests(unittest.TestCase):
    def test_installing_manifest_is_reported_installing_not_broken(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir) / "local-runtime"
            python = root / PYTHON_RELATIVE
            python.parent.mkdir(parents=True, exist_ok=True)
            python.write_bytes(b"python")

            write_runtime_manifest(
                root,
                status=STATUS_INSTALLING,
                runtime_version=LOCAL_SPEC.runtime_version,
                python_version=LOCAL_SPEC.python_version,
            )

            status = LOCAL.status(runtime_root=root)
            self.assertEqual(status.status, "installing")
            self.assertFalse(status.ready)

    def test_missing_status_uses_empty_python_path_and_cache_separate(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir) / "local-runtime"
            cache = Path(temp_dir) / "models"
            status = LOCAL.status(runtime_root=root, model_cache_root=cache)

            self.assertEqual(status.status, "missing")
            self.assertFalse(status.ready)
            self.assertEqual(status.python_path, "")
            self.assertEqual(Path(status.model_cache_path), cache.resolve())
            self.assertNotEqual(Path(status.path), Path(status.model_cache_path))
            # 所有负载字段必须可 JSON 序列化（WindowsPath 会击穿 pywebview bridge）
            json.dumps(status.to_payload())
            self.assertIsInstance(status.model_cache_path, str)

    def test_ready_status_accepts_top_level_module_file(self) -> None:
        """soundfile 安装为 soundfile.py 时不能被误判为缺少依赖。"""
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir) / "local-runtime"
            site = root / "site-packages"
            site.mkdir(parents=True)
            for name in LOCAL_SPEC.package_dirs:
                if name == "soundfile":
                    (site / "soundfile.py").write_text("", encoding="utf-8")
                else:
                    (site / name).mkdir()
            write_runtime_manifest(
                root,
                status=STATUS_READY,
                runtime_version=LOCAL_SPEC.runtime_version,
                python_version=LOCAL_SPEC.python_version,
            )

            status = LOCAL.status(runtime_root=root)

            self.assertTrue(status.ready)
            self.assertEqual(status.status, STATUS_READY)

    def test_dist_info_alone_does_not_satisfy_missing_target_dependency(self) -> None:
        """状态检查必须以目标 site-packages 的可导入条目为准。"""
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir) / "local-runtime"
            site = root / "site-packages"
            site.mkdir(parents=True)
            for name in LOCAL_SPEC.package_dirs:
                if name != "soundfile":
                    (site / name).mkdir()
            (site / "soundfile-0.14.0.dist-info").mkdir()
            write_runtime_manifest(
                root,
                status=STATUS_READY,
                runtime_version=LOCAL_SPEC.runtime_version,
                python_version=LOCAL_SPEC.python_version,
            )

            status = LOCAL.status(runtime_root=root)

            self.assertFalse(status.ready)
            self.assertEqual(status.status, "broken")
            self.assertEqual(LOCAL.missing_package_dirs(root), ("soundfile",))


@mock.patch("maw.runtimes.base.sys.frozen", True, create=True)
@mock.patch("maw.runtimes.base.sys.platform", "linux")
class VenvRuntimeInstallTests(unittest.TestCase):
    """unix 打包版：宿主 python3 创建 venv 走同一份 frozen 清单（无需 bootstrap 资产）。"""

    @staticmethod
    def _venv_site_packages(root: Path) -> Path:
        site = root / "lib" / "python3.11" / "site-packages"
        site.mkdir(parents=True, exist_ok=True)
        return site

    def test_venv_layout_paths(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir) / "runtime"
            self.assertEqual(LOCAL.python_path(root), root / "bin" / "python")
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir) / "runtime"
            site = self._venv_site_packages(root)
            self.assertEqual(LOCAL.site_packages(root), site)

    @mock.patch("maw.runtimes.base.probe_index_reachable", new=mock.MagicMock(return_value=True))
    def test_venv_install_uses_host_python_without_bootstrap_assets(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir) / "local-runtime"
            # GitHub Runner 的 %TEMP% 可能是 8.3 短路径（如 C:\Users\RUNNER~1\...）；
            # install() 会把 runtime_root 经 Path.resolve() 规范化后再拼进命令，
            # 断言与桩必须使用同一份规范化结果，否则仅在短路径环境下失败。
            canonical_root = root.expanduser().resolve(strict=False)
            requirements_txt = Path(temp_dir) / "requirements-local.txt"
            requirements_txt.write_text("funasr==1.4.2\njieba==0.42.1\n", encoding="utf-8")
            calls: list[list[str]] = []

            def fake_run(command: list[str], **_kwargs: object) -> int:
                calls.append(command)
                if "-m" in command and "venv" in command[2:4]:
                    python = canonical_root / "bin" / "python"
                    python.parent.mkdir(parents=True, exist_ok=True)
                    python.write_bytes(b"python")
                elif "-r" in command:
                    for name in ("certifi", "faster_whisper", "funasr", "qwen_asr", "jieba", "torch", "torchaudio", "quapeaks", "sherpa_onnx", "soundfile"):
                        (self._venv_site_packages(canonical_root) / name).mkdir(parents=True, exist_ok=True)
                return 0

            def forbid_bootstrap(_filename: str) -> Path:
                raise AssertionError("unix venv must not touch embedded bootstrap assets")

            # 版本探针（subprocess.run）直接返回成功；未 mock 任何 bootstrap 资产。
            with mock.patch("maw.runtimes.base.shutil.which", return_value="python3"):
                with mock.patch("maw.runtimes.base.subprocess.run", return_value=unittest.mock.MagicMock(returncode=0)):
                    with mock.patch("maw.runtimes.base._find_bootstrap_asset", side_effect=forbid_bootstrap):
                        with mock.patch.object(LOCAL, "requirements_path", return_value=requirements_txt):
                            with mock.patch("maw.runtimes.base._has_cuda", return_value=True):
                                with mock.patch("maw.runtimes.base.ranked_mirrors", return_value=["https://pypi.org/simple"]):
                                    with mock.patch("maw.runtimes.base._run_process", side_effect=fake_run):
                                        status = LOCAL.install(runtime_root=root)

            create_command = calls[0]
            bootstrap_command = calls[1]
            install_command = calls[2]
            verify_command = calls[3]
            self.assertIn(base_mod.PIP_BOOTSTRAP_REQUIREMENT, bootstrap_command)
            self.assertTrue(status.ready)
            # venv 创建：宿主 python3 -m venv <root>（root 不存在，无 --clear）
            self.assertEqual(create_command[:3], ["python3", "-m", "venv"])
            self.assertTrue(any(str(canonical_root) in str(arg) for arg in create_command))
            self.assertNotIn("--clear", create_command)
            # pip 直装 venv：bin/python -m pip install -r <主清单>，无 --target
            bin_python = str(canonical_root / "bin" / "python")
            self.assertEqual(install_command[0], bin_python)
            self.assertIn("-r", install_command)
            self.assertTrue(any("requirements-local.txt" in str(arg) for arg in install_command))
            self.assertNotIn("--target", install_command)
            self.assertIn("--index-url", install_command)
            self.assertIn("--extra-index-url", install_command)
            self.assertIn(PYTORCH_INDEX, install_command)
            # verify 用 venv 内的 bin/python
            self.assertEqual(verify_command[0], bin_python)
            self.assertTrue(any("import jieba" in str(arg) for arg in verify_command))

    def test_venv_install_without_host_python3_explains_requirement(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir) / "local-runtime"
            with mock.patch("maw.runtimes.base.shutil.which", return_value=None):
                with mock.patch("maw.runtimes.base._has_cuda", return_value=True):
                    with self.assertRaises(ManagedRuntimeError) as context:
                        LOCAL.install(runtime_root=root)

        self.assertIn("宿主 python3", str(context.exception))
        self.assertIn("Python 3.11", str(context.exception))

    def test_venv_install_falls_back_to_cpu_requirements_without_nvidia(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir) / "local-runtime"
            requirements_txt = Path(temp_dir) / "requirements-local.txt"
            requirements_txt.write_text("torch==2.13.0+cu130\nfunasr==1.4.2\n", encoding="utf-8")
            cpu_txt = Path(temp_dir) / "requirements-local-cpu.txt"
            cpu_txt.write_text("torch==2.13.0\nfunasr==1.4.2\n", encoding="utf-8")
            calls: list[list[str]] = []

            def fake_run(command: list[str], **_kwargs: object) -> int:
                calls.append(command)
                if "-m" in command and "venv" in command[2:4]:
                    python = root / "bin" / "python"
                    python.parent.mkdir(parents=True, exist_ok=True)
                    python.write_bytes(b"python")
                elif "-r" in command:
                    for name in ("certifi", "faster_whisper", "funasr", "qwen_asr", "jieba", "torch", "torchaudio", "quapeaks", "sherpa_onnx", "soundfile"):
                        (self._venv_site_packages(root) / name).mkdir(parents=True, exist_ok=True)
                return 0

            def fake_requirements_path(*, cpu: bool = False) -> Path:
                return cpu_txt if cpu else requirements_txt

            with mock.patch("maw.runtimes.base.shutil.which", return_value="python3"):
                with mock.patch("maw.runtimes.base.subprocess.run", return_value=unittest.mock.MagicMock(returncode=0)):
                    with mock.patch.object(LOCAL, "requirements_path", side_effect=fake_requirements_path):
                        with mock.patch("maw.runtimes.base._has_cuda", return_value=False):
                            with mock.patch("maw.runtimes.base.ranked_mirrors", return_value=["https://pypi.org/simple"]):
                                with mock.patch("maw.runtimes.base._run_process", side_effect=fake_run):
                                    status = LOCAL.install(runtime_root=root)

            install_command = calls[2]
            self.assertTrue(status.ready)
            # venv 下同样走 CPU 清单前置：-r requirements-local-cpu.txt、无 cu130 extra index
            self.assertTrue(any(str(cpu_txt) in str(arg) for arg in install_command))
            self.assertNotIn("extra-index-url", install_command)


class AutoFreezeRequirementsTests(CompactContainerAssertions, unittest.TestCase):
    """源码模式缺 frozen 清单时按构建管线同款命令自动补齐（全新 clone 零手工步骤）。"""

    def _temp_build_dir(self) -> Path:
        build = Path(tempfile.mkdtemp()) / "build"
        build.mkdir(parents=True)
        (build.parent / "scripts" / "packaging").mkdir(parents=True)
        self.addCleanup(lambda: shutil.rmtree(build.parent, ignore_errors=True))
        return build

    def test_freeze_commands_mirror_build_pipeline(self) -> None:
        uv = Path("C:/tools/uv.exe")
        build = Path("repo/build")
        # local 主清单：独立 dependency group 的 uv export（uv.lock 离线）
        self.assertEqual(
            base_mod.freezer.main_freeze_command(uv, LOCAL_SPEC, build),
            [str(uv), "export", "--frozen", "--only-group", "local",
             "--format", "requirements-txt", "-o", str(build / "requirements-local.txt")],
        )
        # local CPU 变体：生成式 in（build/ 下）原生冻结（带哈希）
        self.assertEqual(
            base_mod.freezer.cpu_freeze_command(uv, LOCAL_SPEC, build),
            [str(uv), "pip", "compile", str(build / "local-cpu-requirements.in"), "-p", "3.11",
             "--generate-hashes",
             "--index-strategy", "unsafe-best-match",
             "-o", str(build / "requirements-local-cpu.txt")],
        )
        # ocr：仅主清单；无 CPU 变体
        self.assertEqual(
            base_mod.freezer.main_freeze_command(uv, OCR_SPEC, build),
            [str(uv), "export", "--frozen", "--only-group", "ocr",
             "--format", "requirements-txt", "-o", str(build / "requirements-ocr.txt")],
        )
        self.assertIsNone(base_mod.freezer.cpu_freeze_command(uv, OCR_SPEC, build))
        # moss：uv pip compile（in 文件 pin cu130，必须带 extra index）
        self.assertEqual(
            base_mod.freezer.main_freeze_command(uv, MOSS_SPEC, build),
            [str(uv), "pip", "compile", "scripts/packaging/moss-requirements.in", "-p", "3.11",
             "--extra-index-url", MOSS_PYTORCH_INDEX,
             "--index-strategy", "unsafe-best-match",
             "-o", str(build / "requirements-moss.txt")],
        )
        # moss CPU 变体：同一 in 文件剥离生成（带哈希），与 local-cpu 同构
        self.assertEqual(
            base_mod.freezer.cpu_freeze_command(uv, MOSS_SPEC, build),
            [str(uv), "pip", "compile", str(build / "moss-cpu-requirements.in"), "-p", "3.11",
             "--generate-hashes",
             "--index-strategy", "unsafe-best-match",
             "-o", str(build / "requirements-moss-cpu.txt")],
        )

    def test_missing_main_txt_is_generated_with_progress_events(self) -> None:
        build = self._temp_build_dir()
        emitted: list[str] = []
        calls: list[list[str]] = []

        def fake_run(command: list[str], **_kwargs: object) -> int:
            calls.append(command)
            index = command.index("-o")
            Path(command[index + 1]).write_text("funasr==1.4.2\n", encoding="utf-8")
            return 0

        with mock.patch.object(base_mod, "_build_dir", return_value=build):
            with mock.patch("maw.runtimes.base._run_process", side_effect=fake_run):
                LOCAL._ensure_frozen_requirements(
                    Path("C:/tools/uv.exe"), cpu=False,
                    emit=lambda message, _percent, _stage: emitted.append(message),
                    cancel=Event(),
                )

        self.assertTrue((build / "requirements-local.txt").is_file())
        self.assertIn("正在生成", "".join(emitted))
        self.assertEqual(calls[0][1:3], ["export", "--frozen"])

    def test_existing_txt_skips_generation(self) -> None:
        build = self._temp_build_dir()
        self._write_fake_pyproject(build, 'local = ["funasr==1.4.2", "quapeaks>=2026.0.0"]\n')
        (build / "requirements-local.txt").write_text(
            "funasr==1.4.2\nquapeaks==2026.6.0\n", encoding="utf-8"
        )
        with mock.patch.object(base_mod, "_build_dir", return_value=build):
            with mock.patch("maw.runtimes.base._run_process", side_effect=AssertionError("must not run")):
                LOCAL._ensure_frozen_requirements(
                    Path("C:/tools/uv.exe"), cpu=False,
                    emit=lambda *event: None, cancel=Event(),
                )

    def test_stale_txt_missing_new_dependencies_regenerates(self) -> None:
        # runtime 7 案例：build/ 里留着旧清单（reapeaks 时代，缺 sherpa-onnx /
        # quapeaks），升级声明后修复运行环境不得按旧清单安装，应强制重新冻结。
        build = self._temp_build_dir()
        self._write_fake_pyproject(build, 'local = ["funasr==1.4.2", "quapeaks>=2026.0.0"]\n')
        (build / "requirements-local.txt").write_text("funasr==1.4.2\n", encoding="utf-8")
        calls: list[list[str]] = []
        emitted: list[str] = []

        def fake_run(command: list[str], **_kwargs: object) -> int:
            calls.append(command)
            index = command.index("-o")
            Path(command[index + 1]).write_text(
                "funasr==1.4.2\nquapeaks==2026.6.0\n", encoding="utf-8"
            )
            return 0

        with mock.patch.object(base_mod, "_build_dir", return_value=build):
            with mock.patch("maw.runtimes.base._run_process", side_effect=fake_run):
                LOCAL._ensure_frozen_requirements(
                    Path("C:/tools/uv.exe"), cpu=False,
                    emit=lambda message, _percent, _stage: emitted.append(message),
                    cancel=Event(),
                )

        self.assertEqual(calls[0][1:3], ["export", "--frozen"])
        self.assertIn("重新冻结", "".join(emitted))
        self.assertIn("quapeaks", (build / "requirements-local.txt").read_text(encoding="utf-8"))

    def _write_fake_pyproject(self, build: Path, local_group: str) -> None:
        (build.parent / "pyproject.toml").write_text(
            "[dependency-groups]\n" + local_group, encoding="utf-8"
        )

    def test_missing_moss_cpu_txt_is_generated_for_no_nvidia_machines(self) -> None:
        # MOSS 无 GPU 首装走 moss-cpu 清单（from moss-requirements.in 剥离生成，
        # in 先落盘 build/ 再原生冻结，与 local-cpu 同构）。
        build = self._temp_build_dir()
        (build.parent / MOSS_SPEC.requirements_in).write_text(
            "torch==2.13.0+cu130; sys_platform != 'darwin'\n",
            encoding="utf-8",
        )
        calls: list[list[str]] = []

        def fake_run(command: list[str], **_kwargs: object) -> int:
            calls.append(command)
            index = command.index("-o")
            Path(command[index + 1]).write_text("transformers==5.16.1\ntorch==2.13.0\n", encoding="utf-8")
            return 0

        with mock.patch.object(base_mod, "_build_dir", return_value=build):
            with mock.patch("maw.runtimes.base._run_process", side_effect=fake_run):
                MOSS._ensure_frozen_requirements(
                    Path("C:/tools/uv.exe"), cpu=True,
                    emit=lambda *event: None, cancel=Event(),
                )

        self.assertTrue((build / "requirements-moss-cpu.txt").is_file())
        # 生成式 in 已落盘，再由 uv pip compile 原生冻结
        self.assertTrue((build / "moss-cpu-requirements.in").is_file())
        cpu_in = (build / "moss-cpu-requirements.in").read_text(encoding="utf-8")
        self.assertIn("torch==2.13.0\n", cpu_in)
        self.assertNotIn("+cu130", cpu_in)
        self.assertEqual(calls[0][1:3], ["pip", "compile"])
        self.assertIn(str(build / "moss-cpu-requirements.in"), calls[0])
        self.assertIn("--generate-hashes", calls[0])
        self.assertNotIn("extra-index-url", calls[0])

    def test_generation_failure_wraps_error_and_keeps_hint(self) -> None:
        build = self._temp_build_dir()
        with mock.patch.object(base_mod, "_build_dir", return_value=build):
            with mock.patch("maw.runtimes.base._run_process", side_effect=LocalRuntimeError("镜像 404")):
                with self.assertRaises(ManagedRuntimeError) as context:
                    LOCAL._ensure_frozen_requirements(
                        Path("C:/tools/uv.exe"), cpu=False,
                        emit=lambda *event: None, cancel=Event(),
                    )

        self.assertIn("自动生成依赖清单失败", str(context.exception))
        self.assertIn("镜像 404", str(context.exception))

    def test_missing_uv_emits_warning_before_failing(self) -> None:
        events: list[tuple[str, int, str]] = []
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir) / "local-runtime"
            with mock.patch("maw.runtimes.base.shutil.which", return_value=None):
                with self.assertRaises(ManagedRuntimeError) as ctx:
                    LOCAL.install(runtime_root=root, on_event=lambda m, p, s: events.append((m, p, s)))

        self.assertTrue(any("[警告]" in message and "uv" in message for message, _p, _s in events))
        hint = str(ctx.exception)
        self.assertIn("astral.sh/uv/install.ps1", hint)
        self.assertIn("astral.sh/uv/install.sh", hint)


class DependencyProgressTests(unittest.TestCase):
    def test_counts_only_actual_bytes_of_current_pip_download(self) -> None:
        events = []
        report = base_mod._dependency_line(lambda *event: events.append(event), pip_raw=True)
        for line in (
            "Collecting torch", "Downloading torch.whl (2.0 MiB)",
            "Progress 524288 of 2097152", "Progress 550000 of 2097152", "Progress 2097152 of 2097152",
            "Using cached numpy.whl", "Progress 100 of 100",  # cannot attribute after cache hit
            "Resuming download second.whl", "Progress 3000 of 0",  # unknown total
            "Installing collected packages: torch, numpy",
        ):
            self.assertRegex(line, base_mod._PIP_PROGRESS_PATTERN)
            report(line)
        self.assertEqual([(p, stage) for _, p, stage in events], [
            (None, "dependencies"), (None, "download"), (25, "download"), (100, "download"),
            (None, "cached"), (None, "download"), (None, "download"), (None, "install"),
        ])
        self.assertEqual(events[2][0], "torch.whl · 512.0 KiB / 2.0 MiB · 25%")
        self.assertEqual(events[-2][0], "second.whl · 2.9 KiB")

    def test_cancel_during_downloader_backoff_stops_child_and_next_attempt(self) -> None:
        stop = Event()
        lines = []

        def on_line(line):
            lines.append(line)
            stop.set()  # like clicking Cancel as the child waits between download tries

        with tempfile.TemporaryDirectory() as cwd:
            kw = dict(env=dict(os.environ), cancel=stop, on_line=on_line, cwd=cwd,
                      error_class=ManagedRuntimeError, cancelled_class=RuntimeCancelled,
                      cancelled_message="cancelled", message_prefix="test")
            cmd = [sys.executable, "-u", "-c", "import time; print('backoff'); time.sleep(30); print('retry')"]
            with self.assertRaisesRegex(RuntimeCancelled, "cancelled"):
                base_mod._run_process(cmd, **kw)
            with mock.patch.object(base_mod, "popen_process_tree") as popen:
                with self.assertRaises(RuntimeCancelled):
                    base_mod._run_process(cmd, **kw)
                popen.assert_not_called()
        self.assertEqual(lines, ["backoff"])

    def test_rate_uses_same_file_intervals_not_resumed_or_cached_bytes(self) -> None:
        events = []
        report = base_mod._dependency_line(lambda *event: events.append(event), pip_raw=True)
        with mock.patch("maw.runtimes.base.time.monotonic", side_effect=[0.0, 2.0, 4.0, 9.0]):
            report("Resuming download large.whl")
            report("Progress 4096 of 8192")
            report("Progress 6144 of 8192")
            report("Progress 1024 of 8192")  # counter reset on another attempt
            report("Downloading another.whl")
            report("Progress 1024 of 0")
        self.assertNotIn("/s", events[1][0])
        self.assertIn("1.0 KiB/s", events[2][0])
        self.assertNotIn("/s", events[3][0])
        self.assertNotIn("/s", events[-1][0])

    def test_uv_parallel_announcements_do_not_invent_byte_progress(self) -> None:
        events = []
        report = base_mod._dependency_line(lambda *event: events.append(event), pip_raw=False)
        for line in ("Resolved 3 packages", "Downloading torch (3.0GiB)", "Downloading numpy (1.0MiB)",
                     "Downloaded numpy", "Installed 3 packages"):
            report(line)
        self.assertEqual([p for _, p, _ in events], [None] * 5)
        self.assertEqual([stage for _, _, stage in events], [
            "dependencies", "download", "download", "dependencies", "install",
        ])


class RuntimeHostEnvironmentTests(unittest.TestCase):
    """回归：打包版 Linux 的运行时子进程不能继承包内更旧的 LD_LIBRARY_PATH。

    venv 创建（``python3 -m venv`` 内部的 ensurepip）、pip 安装、verify 与 worker
    都跑在宿主解释器上；继承 AppImage 的 ``_internal`` 会让宿主的 pyexpat / _ssl /
    _hashlib 因缺少新符号或版本节点而导入失败（宿主 expat / OpenSSL 比包内新），
    表现为 "ensurepip ... returned non-zero exit status 1"，venv 直接建不出来。
    """

    @staticmethod
    def _home_preserving_env(parent_env: dict[str, str]) -> dict[str, str]:
        """clear=True 需保留 home 变量：LOCAL 环境构建经 app_paths 依赖 Path.home()。"""
        return {
            **parent_env,
            "USERPROFILE": os.environ.get("USERPROFILE", ""),
            "HOME": os.environ.get("HOME", ""),
        }

    def test_frozen_linux_drops_bundled_library_path(self) -> None:
        parent_env = {"LD_LIBRARY_PATH": "/app/_internal", "MAW_TEST": "preserved"}
        patched_env = self._home_preserving_env(parent_env)
        with mock.patch.object(sys, "platform", "linux"):
            with mock.patch.object(sys, "frozen", True, create=True):
                with mock.patch.dict(os.environ, patched_env, clear=True):
                    env = OCR.environment(Path("/tmp/ocr-runtime"))
                    self.assertEqual(dict(os.environ), patched_env)

        self.assertNotIn("LD_LIBRARY_PATH", env)
        self.assertEqual(env["MAW_TEST"], "preserved")

    def test_frozen_linux_restores_recorded_original_library_path(self) -> None:
        parent_env = {
            "LD_LIBRARY_PATH": "/app/_internal",
            "LD_LIBRARY_PATH_ORIG": "/run/current-system/sw/lib",
        }
        with mock.patch.object(sys, "platform", "linux"):
            with mock.patch.object(sys, "frozen", True, create=True):
                with mock.patch.dict(os.environ, self._home_preserving_env(parent_env), clear=True):
                    env = LOCAL.environment(Path("/tmp/local-runtime"))

        self.assertEqual(env["LD_LIBRARY_PATH"], "/run/current-system/sw/lib")

    def test_source_mode_and_non_linux_keep_library_path(self) -> None:
        parent_env = {"LD_LIBRARY_PATH": "/opt/cuda/lib64"}
        patched_env = self._home_preserving_env(parent_env)
        with mock.patch.object(sys, "platform", "linux"):
            with mock.patch.object(sys, "frozen", False, create=True):
                with mock.patch.dict(os.environ, patched_env, clear=True):
                    env = LOCAL.environment(Path("/tmp/local-runtime"))
        self.assertEqual(env["LD_LIBRARY_PATH"], "/opt/cuda/lib64")

        with mock.patch.object(sys, "platform", "win32"):
            with mock.patch.object(sys, "frozen", True, create=True):
                with mock.patch.dict(os.environ, patched_env, clear=True):
                    env = LOCAL.environment(Path("/tmp/local-runtime"))
        self.assertEqual(env["LD_LIBRARY_PATH"], "/opt/cuda/lib64")


class RuntimeAsciiPathTests(unittest.TestCase):
    """Windows 非 ASCII 用户路径：--target / 解释器 / PYTHONPATH 的 ASCII 化决策表。

    真实 Windows 行为不在本机验证范围（pathwin 三分支 seam mock 见
    tests/test_runtime_pathwin.py）；本类聚焦 ``install()`` 对根目录形态的
    消费：命令与环境变量里出现哪条路径、verify 失败的错误增强。
    """

    PACKAGE_DIRS = (
        "certifi", "faster_whisper", "funasr", "qwen_asr", "jieba",
        "torch", "torchaudio", "quapeaks", "sherpa_onnx", "soundfile",
    )

    def setUp(self):
        for patch in (
            mock.patch.object(pathwin.winsecurity, "current_user_sid", return_value="S-1-5-21-1-2-3-1001"),
            mock.patch.object(pathwin.winsecurity, "private_runtime_root"),
        ):
            patch.start()
            self.addCleanup(patch.stop)

    @staticmethod
    def _fake_run(calls: list[list[str]], envs: list[dict[str, str]]):
        def fake_run(command: list[str], **kwargs: object) -> int:
            calls.append(command)
            envs.append(dict(kwargs.get("env") or {}))
            if "--target" in command:
                site = Path(command[command.index("--target") + 1])
                for name in RuntimeAsciiPathTests.PACKAGE_DIRS:
                    (site / name).mkdir(parents=True, exist_ok=True)
            return 0

        return fake_run

    @unittest.skipIf(sys.platform == "win32", "unix 直通断言：Windows 上 resolve_root 会做 ASCII 化")
    def test_resolve_root_is_passthrough_on_unix(self) -> None:
        """macOS/Linux 直通语义：默认目录与显式配置都原样返回。"""
        with tempfile.TemporaryDirectory() as temp_dir:
            temp = Path(temp_dir).resolve()
            explicit = temp / "自定义" / "runtime"
            with mock.patch.dict(os.environ, {"MAW_APP_DATA_ROOT": str(temp / "測試用戶")}):
                os.environ.pop("MAW_LOCAL_RUNTIME_ROOT", None)
                self.assertEqual(LOCAL.resolve_root(), temp / "測試用戶" / "local-runtime")
                self.assertEqual(LOCAL.resolve_root(explicit), explicit)

    @mock.patch("maw.runtimes.base.probe_index_reachable", new=mock.MagicMock(return_value=True))
    @mock.patch("maw.runtimes.base.sys.frozen", True, create=True)
    @mock.patch("maw.runtimes.base.sys.platform", "win32")
    def test_install_targets_short_path_alias_when_83_available(self) -> None:
        """默认目录含非 ASCII 且 8.3 可用：--target/verify/PYTHONPATH 全用短路径别名。"""
        with tempfile.TemporaryDirectory() as temp_dir:
            temp = Path(temp_dir).resolve()
            alias_root = temp / "short-alias" / "local-runtime"
            requirements_txt = temp / "requirements-local.txt"
            requirements_txt.write_text("funasr==1.4.2\nqwen-asr==0.0.6\n", encoding="utf-8")
            calls: list[list[str]] = []
            envs: list[dict[str, str]] = []

            def fake_ascii_root(path: Path, *, dir_name: str, allow_relocate: bool = True) -> Path:
                return alias_root if "測試用戶" in str(path) else Path(path)

            with mock.patch.dict(os.environ, {"MAW_APP_DATA_ROOT": str(temp / "測試用戶"), "PROGRAMDATA": ""}):
                os.environ.pop("MAW_LOCAL_RUNTIME_ROOT", None)
                with mock.patch("maw.runtimes.pathwin.ensure_ascii_root", side_effect=fake_ascii_root):
                    with mock.patch("maw.runtimes.base._find_bootstrap_asset", side_effect=[Path("embed.zip"), Path("get-pip.py")]):
                        with mock.patch("maw.runtimes.base._extract_embed_python", side_effect=_fake_extract):
                            with mock.patch.object(LOCAL, "requirements_path", return_value=requirements_txt):
                                with mock.patch("maw.runtimes.base._has_cuda", return_value=True):
                                    with mock.patch("maw.runtimes.base.ranked_mirrors", return_value=["https://pypi.org/simple"]):
                                        with mock.patch("maw.runtimes.base._run_process", side_effect=self._fake_run(calls, envs)):
                                            status = LOCAL.install()

        self.assertTrue(status.ready)
        install_command = calls[1]
        verify_command = calls[2]
        self.assertEqual(install_command[install_command.index("--target") + 1], str(alias_root / "site-packages"))
        self.assertEqual(verify_command[0], str(alias_root / "python" / "python.exe"))
        # verify 跑在别名解释器上（embedded ._pth 的 ../site-packages 相对解析随其 ASCII 化）
        self.assertEqual(envs[2].get("PYTHONPATH"), str(alias_root / "site-packages"))

    @mock.patch("maw.runtimes.pathwin.sys.platform", "win32")
    @mock.patch("maw.runtimes.base.probe_index_reachable", new=mock.MagicMock(return_value=True))
    @mock.patch("maw.runtimes.base.sys.frozen", True, create=True)
    @mock.patch("maw.runtimes.base.sys.platform", "win32")
    def test_install_relocates_to_common_dir_when_short_path_unavailable(self) -> None:
        """8.3 不可用（显式模拟）：默认目录迁移到 PROGRAMDATA 公共目录（按用户隔离），原中文目录不动。

        ``win32_get_short_path`` 恒原样返回 = 8.3 名称生成被禁用：任何已存在
        前缀都转不出短名，别名必然放弃。不 mock 时本用例在 macOS 靠 POSIX
        直通、在 Windows 靠「尾段非 ASCII」意外达成同一结论，场景声明与实际
        执行不一致（Windows CI run 42745061077 的回归由此暴露）；显式 mock 后
        三平台走同一条「8.3 被禁用 → fallback」路径。
        """
        with tempfile.TemporaryDirectory() as temp_dir:
            temp = Path(temp_dir).resolve()
            requirements_txt = temp / "requirements-local.txt"
            requirements_txt.write_text("funasr==1.4.2\nqwen-asr==0.0.6\n", encoding="utf-8")
            calls: list[list[str]] = []
            envs: list[dict[str, str]] = []

            with mock.patch.dict(os.environ, {"MAW_APP_DATA_ROOT": str(temp / "測試用戶"), "PROGRAMDATA": str(temp / "progdata"), "USERNAME": "alice"}):
                os.environ.pop("MAW_LOCAL_RUNTIME_ROOT", None)
                fallback = temp / "progdata" / (pathwin.COMMON_RUNTIME_PREFIX + pathwin.user_hash()) / "local-runtime"
                with mock.patch("maw.runtimes.base._find_bootstrap_asset", side_effect=[Path("embed.zip"), Path("get-pip.py")]):
                    with mock.patch("maw.runtimes.base._extract_embed_python", side_effect=_fake_extract):
                        with mock.patch.object(LOCAL, "requirements_path", return_value=requirements_txt):
                            with mock.patch("maw.runtimes.base._has_cuda", return_value=True):
                                with mock.patch("maw.runtimes.base.ranked_mirrors", return_value=["https://pypi.org/simple"]):
                                    with mock.patch("maw.runtimes.base._run_process", side_effect=self._fake_run(calls, envs)):
                                        with mock.patch.object(pathwin, "win32_get_short_path", side_effect=lambda p: p):
                                            status = LOCAL.install()

            self.assertTrue(status.ready)
            install_command = calls[1]
            verify_command = calls[2]
            self.assertEqual(install_command[install_command.index("--target") + 1], str(fallback / "site-packages"))
            self.assertEqual(verify_command[0], str(fallback / "python" / "python.exe"))
            self.assertEqual(envs[2].get("PYTHONPATH"), str(fallback / "site-packages"))
            # 动工前 probe 已建自己用户的隔离子树；默认「运行时根」全程未被创建
            # （model-cache 仍按设计放在默认 app-data 根下，不随迁移）
            self.assertTrue(fallback.is_dir())
            self.assertFalse((temp / "測試用戶" / "local-runtime").exists())

    @mock.patch("maw.runtimes.pathwin.sys.platform", "win32")
    @mock.patch("maw.runtimes.base.probe_index_reachable", new=mock.MagicMock(return_value=True))
    @mock.patch("maw.runtimes.base.sys.frozen", True, create=True)
    @mock.patch("maw.runtimes.base.sys.platform", "win32")
    def test_install_ready_survives_mid_install_ancestor_materialization(self) -> None:
        """Windows CI run 42745061077 回归：安装中途建出的非 ASCII 祖先不能让 ready 判定漂移。

        机制（8.3 启用的真机）：t0 别名走查因「尾段非 ASCII」放弃 → 迁移
        fallback；安装中途 model-cache 在默认 app 根下 mkdir 出
        ``測試用戶\\model-cache``，使 ``測試用戶`` 从此存在且尾段变纯 ASCII，
        别名重新可行——若结尾 status 重新解析，会拿到一条从未物化的别名路径，
        把刚装好的运行时判成 missing。mock ``_path_exists`` 为分隔符感知版本、
        ``win32_get_short_path`` 对含「測試用戶」的路径返回假短名，在 POSIX 上
        复现同一条漂移链。
        """
        fake_short = "C:\\USERS\\RUNNER~1\\TEMP\\TESTS~1"

        def mixed_get_short_path(path: str) -> str:
            # 8.3 启用模拟：非 ASCII 目录有短名；纯 ASCII 前缀（temp 等）自身
            # 8.3 兼容，无短名
            return fake_short if "測試用戶" in path else path

        def separator_aware_exists(path: object) -> bool:
            return os.path.exists(str(path).replace("\\", "/"))

        with tempfile.TemporaryDirectory() as temp_dir:
            temp = Path(temp_dir).resolve()
            requirements_txt = temp / "requirements-local.txt"
            requirements_txt.write_text("funasr==1.4.2\nqwen-asr==0.0.6\n", encoding="utf-8")
            calls: list[list[str]] = []
            envs: list[dict[str, str]] = []

            with mock.patch.dict(os.environ, {"MAW_APP_DATA_ROOT": str(temp / "測試用戶"), "PROGRAMDATA": str(temp / "progdata"), "USERNAME": "alice"}):
                os.environ.pop("MAW_LOCAL_RUNTIME_ROOT", None)
                fallback = temp / "progdata" / (pathwin.COMMON_RUNTIME_PREFIX + pathwin.user_hash()) / "local-runtime"
                with mock.patch("maw.runtimes.base._find_bootstrap_asset", side_effect=[Path("embed.zip"), Path("get-pip.py")]):
                    with mock.patch("maw.runtimes.base._extract_embed_python", side_effect=_fake_extract):
                        with mock.patch.object(LOCAL, "requirements_path", return_value=requirements_txt):
                            with mock.patch("maw.runtimes.base._has_cuda", return_value=True):
                                with mock.patch("maw.runtimes.base.ranked_mirrors", return_value=["https://pypi.org/simple"]):
                                    with mock.patch("maw.runtimes.base._run_process", side_effect=self._fake_run(calls, envs)):
                                        with mock.patch.object(pathwin, "_path_exists", side_effect=separator_aware_exists):
                                            with mock.patch.object(pathwin, "win32_get_short_path", side_effect=mixed_get_short_path):
                                                status = LOCAL.install()

            # 别名路径（假短名前缀）从未物化：ready 判定必须仍钉在 fallback 根上
            self.assertTrue(status.ready)
            self.assertEqual(status.path, str(fallback))
            self.assertFalse(Path(fake_short).exists())
            install_command = calls[1]
            verify_command = calls[2]
            self.assertEqual(install_command[install_command.index("--target") + 1], str(fallback / "site-packages"))
            self.assertEqual(verify_command[0], str(fallback / "python" / "python.exe"))
            self.assertEqual(envs[2].get("PYTHONPATH"), str(fallback / "site-packages"))

    def test_install_parent_dir_permission_error_gets_self_rescue_hint(self) -> None:
        """父目录无权创建（受保护位置 / 加固的公共目录）：转成含自救指引的可操作错误。

        路径纯 ASCII，三平台同语义：PermissionError 发生在 probe_writable 之前，
        错误必须带 MAW_RUNTIME_ASCII_ROOT 自救指引而不是裸 PermissionError。
        """
        with tempfile.TemporaryDirectory() as temp_dir:
            temp = Path(temp_dir).resolve()
            root = temp / "locked" / "local-runtime"
            locked_parent = root.parent
            real_mkdir = Path.mkdir

            def rejecting_mkdir(path_self, *args, **kwargs):
                if path_self == locked_parent:
                    raise PermissionError(13, "拒绝访问（模拟）")
                return real_mkdir(path_self, *args, **kwargs)

            with mock.patch.dict(os.environ, {"MAW_APP_DATA_ROOT": str(temp / "locked")}):
                os.environ.pop("MAW_LOCAL_RUNTIME_ROOT", None)
                with mock.patch.object(Path, "mkdir", rejecting_mkdir):
                    with self.assertRaises(LocalRuntimeError) as context:
                        LOCAL.install()
        message = str(context.exception)
        self.assertIn("父目录无法创建", message)
        self.assertIn("MAW_RUNTIME_ASCII_ROOT", message)
        self.assertFalse(locked_parent.exists())  # 失败后不留半成品

    @mock.patch("maw.runtimes.pathwin.sys.platform", "win32")
    @mock.patch("maw.runtimes.base.probe_index_reachable", new=mock.MagicMock(return_value=True))
    @mock.patch("maw.runtimes.base.sys.frozen", True, create=True)
    @mock.patch("maw.runtimes.base.sys.platform", "win32")
    def test_explicit_runtime_root_is_never_relocated(self) -> None:
        """显式配置尊重用户选择：无法 8.3 别名化也保持原路径（不做公共目录迁移）。"""
        with tempfile.TemporaryDirectory() as temp_dir:
            temp = Path(temp_dir).resolve()
            root = temp / "測試用戶" / "local-runtime"
            requirements_txt = temp / "requirements-local.txt"
            requirements_txt.write_text("funasr==1.4.2\nqwen-asr==0.0.6\n", encoding="utf-8")
            calls: list[list[str]] = []
            envs: list[dict[str, str]] = []

            with mock.patch.dict(os.environ, {"PROGRAMDATA": str(temp / "progdata")}):
                with mock.patch("maw.runtimes.base._find_bootstrap_asset", side_effect=[Path("embed.zip"), Path("get-pip.py")]):
                    with mock.patch("maw.runtimes.base._extract_embed_python", side_effect=_fake_extract):
                        with mock.patch.object(LOCAL, "requirements_path", return_value=requirements_txt):
                            with mock.patch("maw.runtimes.base._has_cuda", return_value=True):
                                with mock.patch("maw.runtimes.base.ranked_mirrors", return_value=["https://pypi.org/simple"]):
                                    with mock.patch("maw.runtimes.base._run_process", side_effect=self._fake_run(calls, envs)):
                                        status = LOCAL.install(runtime_root=root)

            self.assertTrue(status.ready)
            install_command = calls[1]
            self.assertEqual(install_command[install_command.index("--target") + 1], str(root / "site-packages"))
            # 未迁移：公共目录方案没有被使用
            self.assertFalse((temp / "progdata").exists())

    @staticmethod
    def _verify_runtime_environment(temp: Path, calls: list[list[str]]) -> dict[str, object]:
        requirements_txt = temp / "requirements-local.txt"
        requirements_txt.write_text("funasr==1.4.2\nqwen-asr==0.0.6\n", encoding="utf-8")
        return {
            "bootstrap": mock.patch("maw.runtimes.base._find_bootstrap_asset", side_effect=[Path("embed.zip"), Path("get-pip.py")]),
            "extract": mock.patch("maw.runtimes.base._extract_embed_python", side_effect=_fake_extract),
            "requirements": mock.patch.object(LOCAL, "requirements_path", return_value=requirements_txt),
            "cuda": mock.patch("maw.runtimes.base._has_cuda", return_value=True),
            "mirror": mock.patch("maw.runtimes.base.ranked_mirrors", return_value=["https://pypi.org/simple"]),
            "run": mock.patch("maw.runtimes.base._run_process", side_effect=RuntimeAsciiPathTests._fake_run(calls, [])),
        }

    @staticmethod
    def _start_patches(patches: dict[str, object]) -> None:
        """手动启动补丁集（不用 stopall：会误停类装饰器管理的 patch）。"""
        for patch in patches.values():
            patch.start()  # type: ignore[attr-defined]

    @staticmethod
    def _stop_patches(patches: dict[str, object]) -> None:
        for patch in reversed(list(patches.values())):
            patch.stop()  # type: ignore[attr-defined]

    @mock.patch("maw.runtimes.pathwin.sys.platform", "win32")
    @mock.patch("maw.runtimes.base.probe_index_reachable", new=mock.MagicMock(return_value=True))
    @mock.patch("maw.runtimes.base.sys.frozen", True, create=True)
    @mock.patch("maw.runtimes.base.sys.platform", "win32")
    def test_verify_failure_appends_ascii_path_hint_for_non_ascii_root(self) -> None:
        """verify 失败且路径仍含非 ASCII：错误附带自救与反馈指引，不再是裸 traceback。"""
        with tempfile.TemporaryDirectory() as temp_dir:
            temp = Path(temp_dir).resolve()
            root = temp / "測試用戶" / "local-runtime"
            calls: list[list[str]] = []
            patches = self._verify_runtime_environment(temp, calls)

            def fake_run_with_verify_failure(command: list[str], **kwargs: object) -> int:
                if "-c" in command:  # verify 自检是第三段命令（get-pip / install / verify）
                    raise LocalRuntimeError(
                        "本地运行环境命令失败（退出码 1）。"
                        "RuntimeError: Could not read model from "
                        f"{root / 'site-packages' / 'nagisa' / 'data' / 'nagisa_v001.model'}"
                    )
                return RuntimeAsciiPathTests._fake_run(calls, [])(command, **kwargs)

            patches["run"] = mock.patch("maw.runtimes.base._run_process", side_effect=fake_run_with_verify_failure)
            with mock.patch.dict(os.environ, {"PROGRAMDATA": str(temp / "progdata")}):
                self._start_patches(patches)
                try:
                    with self.assertRaises(LocalRuntimeError) as context:
                        LOCAL.install(runtime_root=root)
                finally:
                    self._stop_patches(patches)

        message = str(context.exception)
        self.assertIn("退出码 1", message)  # 原始失败信息保留
        self.assertIn("非 ASCII", message)
        self.assertIn("MAW_RUNTIME_ASCII_ROOT", message)
        self.assertIn("https://github.com/Moyf/moys-asr-workflow/issues", message)

    @mock.patch("maw.runtimes.pathwin.sys.platform", "win32")
    @mock.patch("maw.runtimes.base.probe_index_reachable", new=mock.MagicMock(return_value=True))
    @mock.patch("maw.runtimes.base.sys.frozen", True, create=True)
    @mock.patch("maw.runtimes.base.sys.platform", "win32")
    def test_verify_failure_ascii_root_gets_no_hint_and_cancel_not_swallowed(self) -> None:
        """ASCII 根目录的 verify 失败不附提示；取消异常不被增强逻辑吞掉。"""
        with tempfile.TemporaryDirectory() as temp_dir:
            temp = Path(temp_dir).resolve()
            calls: list[list[str]] = []
            patches = self._verify_runtime_environment(temp, calls)

            def fake_run_ascii_verify_failure(command: list[str], **kwargs: object) -> int:
                if "-c" in command:
                    raise LocalRuntimeError("本地运行环境命令失败（退出码 1）。boom")
                return RuntimeAsciiPathTests._fake_run(calls, [])(command, **kwargs)

            patches["run"] = mock.patch("maw.runtimes.base._run_process", side_effect=fake_run_ascii_verify_failure)
            with mock.patch.dict(os.environ, {"PROGRAMDATA": str(temp / "progdata")}):
                self._start_patches(patches)
                try:
                    with self.assertRaises(LocalRuntimeError) as context:
                        LOCAL.install(runtime_root=temp / "plain" / "local-runtime")
                finally:
                    self._stop_patches(patches)
        self.assertNotIn("非 ASCII", str(context.exception))

        # 取消：cancelled_class 优先于 error_class，不得被增强逻辑转写
        with tempfile.TemporaryDirectory() as temp_dir:
            temp = Path(temp_dir).resolve()
            calls: list[list[str]] = []
            patches = self._verify_runtime_environment(temp, calls)

            def fake_run_cancelled(command: list[str], **kwargs: object) -> int:
                if "-c" in command:
                    raise LocalRuntimeCancelled("本地运行环境安装已取消。")
                return RuntimeAsciiPathTests._fake_run(calls, [])(command, **kwargs)

            patches["run"] = mock.patch("maw.runtimes.base._run_process", side_effect=fake_run_cancelled)
            with mock.patch.dict(os.environ, {"PROGRAMDATA": str(temp / "progdata")}):
                self._start_patches(patches)
                try:
                    with self.assertRaises(LocalRuntimeCancelled) as cancelled_context:
                        LOCAL.install(runtime_root=temp / "plain" / "local-runtime")
                finally:
                    self._stop_patches(patches)
        self.assertIn("取消", str(cancelled_context.exception))


if __name__ == "__main__":
    unittest.main()
