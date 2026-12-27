from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock


from maw.local_runtime import (
    LocalRuntimeError,
    _runtime_env,
    install_local_runtime,
    managed_runtime_status,
    model_cache_environment,
    prepare_model_in_process,
    prepare_model_in_runtime,
    recover_local_runtime_install,
)
from maw.runtime_manifest import STATUS_BROKEN, STATUS_INSTALLING, write_runtime_manifest
from maw.runtimes import LOCAL


class LocalRuntimeTests(unittest.TestCase):
    def test_local_transcription_script_imports_bundled_maw_without_script_path(self) -> None:
        """回归：Windows embedded Python 的 ``._pth`` 不会自动加入脚本目录。"""
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            bundle_root = temp_root / "local-runtime"
            package_root = bundle_root / "maw"
            asr_root = package_root / "asr"
            asr_root.mkdir(parents=True)
            (asr_root / "__init__.py").write_text("\n", encoding="utf-8")
            shutil.copyfile(
                Path(__file__).resolve().parents[1] / "maw" / "asr" / "local.py",
                asr_root / "local.py",
            )
            source_package = Path(__file__).resolve().parents[1] / "maw"
            for relative in ("asr/segmentation.py", "colors.py", "speaker.py", "speaker_identity.py",
                             "subtitle_segmentation.py", "media_identity.py"):
                shutil.copyfile(source_package / relative, package_root / relative)
            (package_root / "__init__.py").write_text("\n", encoding="utf-8")
            shutil.copyfile(
                Path(__file__).resolve().parents[1] / "maw" / "ffmpeg.py",
                package_root / "ffmpeg.py",
            )
            shutil.copyfile(
                Path(__file__).resolve().parents[1] / "maw" / "gui_platform.py",
                package_root / "gui_platform.py",
            )
            shutil.copyfile(
                Path(__file__).resolve().parents[1] / "maw" / "language.py",
                package_root / "language.py",
            )
            shutil.copyfile(
                Path(__file__).resolve().parents[1] / "maw" / "output_naming.py",
                package_root / "output_naming.py",
            )
            shutil.copyfile(
                Path(__file__).resolve().parents[1] / "maw" / "media.py",
                package_root / "media.py",
            )
            shutil.copyfile(
                Path(__file__).resolve().parents[1] / "maw" / "local_debug.py",
                package_root / "local_debug.py",
            )
            shutil.copyfile(
                Path(__file__).resolve().parents[1] / "maw" / "energy_valley.py",
                package_root / "energy_valley.py",
            )
            (package_root / "console.py").write_text(
                "def configure_utf8_stdio():\n"
                "    pass\n",
                encoding="utf-8",
            )
            (package_root / "local_asr.py").write_text(
                "FUNASR_DEFAULT_MODEL = 'funasr'\n"
                "QWEN_DEFAULT_CHUNK_SECONDS = 30\n"
                "QWEN_DEFAULT_FORCED_ALIGNER = 'aligner'\n"
                "QWEN_DEFAULT_MODEL = 'qwen'\n"
                "FIRERED_DEFAULT_MODEL = 'firered'\n"
                "WHISPER_DEFAULT_MODEL = 'whisper'\n"
                "def build_local_segments(*args, **kwargs): pass\n"
                "def create_local_engine(*args, **kwargs): pass\n"
                "def parse_duration(value): return int(value)\n"
                "def prepared_audio(*args, **kwargs): pass\n"
                "def write_local_outputs(*args, **kwargs): pass\n",
                encoding="utf-8",
            )
            script = asr_root / "local.py"
            work_dir = temp_root / "work"
            work_dir.mkdir()
            environment = dict(os.environ)
            environment.pop("PYTHONPATH", None)
            driver = (
                "import sys\n"
                "from pathlib import Path\n"
                f"script = Path({str(script)!r})\n"
                "sys.path = [entry for entry in sys.path if Path(entry or '.').resolve() != script.parent.resolve()]\n"
                "sys.argv = [str(script), '--help']\n"
                "namespace = {'__name__': '__main__', '__file__': str(script), '__package__': None}\n"
                "exec(compile(script.read_text(encoding='utf-8'), str(script), 'exec'), namespace, namespace)\n"
            )
            result = subprocess.run(
                [sys.executable, "-c", driver],
                cwd=work_dir,
                capture_output=True,
                text=True,
                env=environment,
                check=False,
            )

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("usage:", result.stdout.lower())
        self.assertIn("--extra-strong-punct", result.stdout)

    def test_local_entry_imports_without_rust_kernel(self) -> None:
        """Issue 96 回归：托管 Runtime 未装 Rust 波形内核（reapeaks）时，转写入口必须可导入。

        MOSS 用独立的 ``local-runtime-moss`` 环境跑 ``local-runtime`` 脚本镜像，该环境
        的依赖清单里没有 ``reapeaks``。此前入口经 ``maw.local_asr`` → 共享 API 模块 →
        ``edit.py`` → ``maw.quapeaks`` 在导入期就 ModuleNotFoundError，模型根本没机会加载。
        """
        repo_root = Path(__file__).resolve().parents[1]
        driver = (
            "import sys\n"
            f"sys.path.insert(0, {str(repo_root)!r})\n"
            # 改名后内核包叫 quapeaks；这里若还屏蔽 reapeaks，测试等于在验证
            # "缺一个已经不存在的包时仍可导入"，真正要保的场景没有覆盖到。
            "sys.modules['quapeaks'] = None\n"
            "import maw.asr.local\n"
            "print('MAW_LOCAL_ENTRY_IMPORT_OK')\n"
        )
        environment = dict(os.environ)
        environment.pop("PYTHONPATH", None)

        result = subprocess.run(
            [sys.executable, "-c", driver],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            env=environment,
            check=False,
        )

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("MAW_LOCAL_ENTRY_IMPORT_OK", result.stdout)

    def test_runtime_worker_imports_maw_when_started_by_file_path(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            temp_root = Path(temp_dir)
            bundle_root = temp_root / "bundle"
            package_root = bundle_root / "maw"
            package_root.mkdir(parents=True)
            (package_root / "__init__.py").write_text("\n", encoding="utf-8")
            (package_root / "local_asr.py").write_text(
                "def create_local_engine(*_args, **_kwargs):\n"
                "    class Engine:\n"
                "        def _load(self, emit):\n"
                "            emit('fake model loaded')\n"
                "    return Engine()\n",
                encoding="utf-8",
            )
            # These are the actual modules shipped into local-runtime/maw by
            # the common MAW.spec. Only the optional inference engine is fake.
            for name in ("local_runtime_worker.py", "console.py", "hub_download.py",
                         "prepare_recovery.py", "alignment_models.py", "app_paths.py"):
                shutil.copyfile(Path(__file__).resolve().parents[1] / "maw" / name, package_root / name)
            work_dir = temp_root / "work"
            work_dir.mkdir()
            environment = dict(os.environ)
            environment.pop("PYTHONPATH", None)

            result = subprocess.run(
                [
                    sys.executable,
                    str(package_root / "local_runtime_worker.py"),
                    "prepare",
                    "--engine",
                    "fake",
                    "--model",
                    "fake-model",
                ],
                cwd=work_dir,
                capture_output=True,
                text=True,
                env=environment,
                check=False,
            )

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("fake model loaded", result.stdout)

    def test_missing_runtime_is_user_scoped_and_keeps_model_cache_separate(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir) / "runtime"
            cache = Path(temp_dir) / "models"
            with mock.patch.dict(os.environ, {"MAW_LOCAL_RUNTIME_ROOT": str(root), "MAW_MODEL_CACHE_ROOT": str(cache)}):
                status = managed_runtime_status()
                environment = model_cache_environment()

        self.assertEqual(status.status, "missing")
        self.assertEqual(Path(status.path), root.resolve())
        self.assertEqual(Path(status.model_cache_path), cache.resolve())
        self.assertNotEqual(Path(status.path), Path(status.model_cache_path))
        self.assertEqual(Path(environment["HF_HUB_CACHE"]), cache.resolve() / "huggingface" / "hub")

    def test_recover_local_runtime_install_turns_stale_installing_into_broken(self) -> None:
        """#127 缺陷 1：安装线程死后残留的 installing 标记必须能自愈为 broken。

        install() 开始即写 installing manifest，失败/取消/退出后无人回写时，
        ``status()`` 会永远停在 installing，UI 既不能取消也不能重装。
        """
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir) / "runtime"
            python = LOCAL.python_path(root)
            python.parent.mkdir(parents=True, exist_ok=True)
            python.write_bytes(b"python")
            write_runtime_manifest(
                root,
                status=STATUS_INSTALLING,
                runtime_version=LOCAL.spec.runtime_version,
                python_version=LOCAL.spec.python_version,
            )

            with mock.patch.dict(os.environ, {"MAW_LOCAL_RUNTIME_ROOT": str(root)}):
                self.assertTrue(recover_local_runtime_install())
                self.assertFalse(recover_local_runtime_install())
                status = managed_runtime_status()
                manifest = json.loads((root / "runtime.json").read_text(encoding="utf-8"))

        self.assertEqual(status.status, STATUS_BROKEN)
        self.assertEqual(manifest["status"], STATUS_BROKEN)

    # 内嵌流测试固定 win32：install 分支与 python_path 布局在 mac/linux CI 上一致。
    # resolve_root 的 win32 分支会先算 fallback 路径比对（需要 current_user_sid），
    # 非 Windows 平台没有 WinDLL，SID 需显式 mock（同 tests/test_ocr_runtime.py）。
    @mock.patch("maw.runtimes.pathwin.winsecurity.current_user_sid", new=mock.MagicMock(return_value="S-1-5-21-1-2-3-1001"))
    @mock.patch("maw.runtimes.base.sys.frozen", True, create=True)
    @mock.patch("maw.runtimes.base.sys.platform", "win32")
    @mock.patch("maw.runtimes.base.probe_index_reachable", new=mock.MagicMock(return_value=True))
    def test_install_creates_manifest_after_venv_and_dependency_steps(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir) / "runtime"
            cache = Path(temp_dir) / "models"
            events: list[tuple[str, int, str]] = []

            def fake_extract(_zip_path: Path, target_dir: Path) -> None:
                python = target_dir / ("python.exe" if sys.platform == "win32" else "bin/python")
                python.parent.mkdir(parents=True, exist_ok=True)
                python.touch()

            def fake_run(command: list[str], **_kwargs: object) -> int:
                if "install" in command:
                    packages = root / "site-packages"
                    for name in ("certifi", "faster_whisper", "funasr", "qwen_asr", "jieba", "torch", "torchaudio", "quapeaks", "sherpa_onnx", "soundfile"):
                        (packages / name).mkdir(parents=True, exist_ok=True)
                return 0

            requirements_txt = Path(temp_dir) / "requirements-local.txt"
            requirements_txt.write_text("funasr==1.4.2\nqwen-asr==0.0.6\n", encoding="utf-8")
            with mock.patch.dict(os.environ, {"MAW_LOCAL_RUNTIME_ROOT": str(root), "MAW_MODEL_CACHE_ROOT": str(cache)}):
                with mock.patch("maw.runtimes.base._find_bootstrap_asset", side_effect=[Path("embed.zip"), Path("get-pip.py")]):
                    with mock.patch("maw.runtimes.base._extract_embed_python", side_effect=fake_extract):
                        with mock.patch.object(LOCAL, "requirements_path", return_value=requirements_txt):
                            with mock.patch("maw.runtimes.base._has_cuda", return_value=True):
                                with mock.patch("maw.runtimes.base.ranked_mirrors", return_value=["https://pypi.org/simple"]):
                                    with mock.patch("maw.runtimes.base._run_process", side_effect=fake_run) as run_process:
                                        status = install_local_runtime(on_event=lambda *event: events.append(event))

            self.assertTrue(status.ready)
            self.assertTrue((root / "runtime.json").exists())
            self.assertGreaterEqual(run_process.call_count, 3)
            self.assertEqual(events[-1][1], 100)
            self.assertTrue((cache / "huggingface" / "hub").is_dir())
            self.assertTrue((cache / "modelscope").is_dir())

            install_command = run_process.call_args_list[1].args[0]
            verify_command = run_process.call_args_list[2].args[0]

        self.assertIn("-r", install_command)
        self.assertTrue(any("requirements-local.txt" in str(arg) for arg in install_command))
        self.assertIn("--target", install_command)
        self.assertIn("import jieba", verify_command[-1])

    @mock.patch("maw.runtimes.pathwin.winsecurity.current_user_sid", new=mock.MagicMock(return_value="S-1-5-21-1-2-3-1001"))
    @mock.patch("maw.runtimes.base.sys.frozen", True, create=True)
    @mock.patch("maw.runtimes.base.sys.platform", "win32")
    def test_install_without_bootstrap_assets_explains_packaged_requirement(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            with mock.patch.dict(os.environ, {"MAW_LOCAL_RUNTIME_ROOT": temp_dir}):
                with mock.patch("maw.runtimes.base._find_bootstrap_asset", return_value=None):
                    with self.assertRaises(LocalRuntimeError) as context:
                        install_local_runtime()

        self.assertIn("embedded Python", str(context.exception))

    def test_source_model_prepare_uses_current_python_and_shared_cache(self) -> None:
        with mock.patch("maw.local_runtime._run_process", return_value=0) as run_process:
            result = prepare_model_in_process(
                engine="qwen-asr",
                model="Qwen/Qwen3-ASR-0.6B",
                device="cpu",
                forced_aligner="Qwen/Qwen3-ForcedAligner-0.6B",
            )

        self.assertEqual(result, 0)
        command = run_process.call_args.args[0]
        self.assertEqual(command[0], sys.executable)
        self.assertIn("local_runtime_worker.py", command[1])
        self.assertIn("--forced-aligner", command)
        environment = run_process.call_args.kwargs["env"]
        self.assertEqual(environment["HF_HUB_CACHE"], model_cache_environment()["HF_HUB_CACHE"])

    def test_prepare_entries_forward_process_error_mapping_kwargs(self) -> None:
        """回归：`runtimes.base._run_process` 的 cwd / error_class / cancelled_class /
        cancelled_message / message_prefix 是必填关键字参数。prepare 两个入口若漏传，
        GUI「下载模型」点击即抛 TypeError（PR #77 实测），mock 无法替它兜底。"""
        from maw.local_runtime import (
            LocalRuntimeError,
            LocalRuntimeStatus,
        )
        from maw.runtimes.base import RuntimeCancelled

        ready = LocalRuntimeStatus("ready", True, "path", "python", "cache", "")

        def assert_mapping_kwargs(run_process: mock.Mock) -> None:
            kwargs = run_process.call_args.kwargs
            self.assertIs(kwargs["error_class"], LocalRuntimeError)
            self.assertTrue(issubclass(kwargs["cancelled_class"], RuntimeCancelled))
            self.assertTrue(str(kwargs["cancelled_message"]).strip())
            self.assertTrue(str(kwargs["message_prefix"]).strip())
            self.assertTrue(Path(str(kwargs["cwd"])).is_dir())

        with mock.patch("maw.local_runtime.managed_runtime_status", return_value=ready):
            with mock.patch("maw.local_runtime._run_process", return_value=0) as run_process:
                prepare_model_in_runtime(
                    engine="whisper",
                    model="Systran/faster-whisper-large-v3",
                    device="cpu",
                )
        assert_mapping_kwargs(run_process)

        with mock.patch("maw.local_runtime._run_process", return_value=0) as run_process:
            prepare_model_in_process(engine="qwen-asr", model="Qwen/Qwen3-ASR-0.6B", device="cpu")
        assert_mapping_kwargs(run_process)


class LocalRuntimeEnvironmentTests(unittest.TestCase):
    """回归：本地 ASR worker 跑在托管 venv 的宿主解释器上。"""

    def test_runtime_env_drops_bundled_library_path_for_frozen_linux(self) -> None:
        parent_env = {"LD_LIBRARY_PATH": "/app/_internal", "MAW_TEST": "preserved"}
        # clear=True 需保留 home 变量：环境构建经 app_paths 依赖 Path.home()。
        patched_env = {
            **parent_env,
            "USERPROFILE": os.environ.get("USERPROFILE", ""),
            "HOME": os.environ.get("HOME", ""),
        }
        with mock.patch.object(sys, "platform", "linux"):
            with mock.patch.object(sys, "frozen", True, create=True):
                with mock.patch.dict(os.environ, patched_env, clear=True):
                    env = _runtime_env(None, Path("/tmp/local-runtime"))

        self.assertNotIn("LD_LIBRARY_PATH", env)
        self.assertEqual(env["MAW_TEST"], "preserved")


if __name__ == "__main__":
    unittest.main()
