from __future__ import annotations

from tests.compact_assertions import CompactContainerAssertions

import ast
import hashlib
import json
import os
import posixpath
import re
import shutil
import subprocess
import sys
import tempfile
import tomllib
import unittest
import zipfile
from unittest import mock
from pathlib import Path

from tests.launcher_sources import launcher_sources_text
from scripts.verify_web_bundle_payload import verify as verify_web_bundle_payload


ROOT = Path(__file__).resolve().parents[1]


def read_text(relative_path: str) -> str:
    return (ROOT / relative_path).read_text(encoding="utf-8")


def _local_module_path(module_name: str) -> Path | None:
    module_path = ROOT / (module_name.replace(".", "/") + ".py")
    if module_path.is_file():
        return module_path
    package_path = ROOT / module_name.replace(".", "/") / "__init__.py"
    return package_path if package_path.is_file() else None


def _local_import_modules(path: Path, module_name: str) -> set[str]:
    tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
    imported: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                if _local_module_path(alias.name):
                    imported.add(alias.name)
            continue
        if not isinstance(node, ast.ImportFrom):
            continue
        if node.level:
            base = module_name.split(".")[:-node.level]
            if node.module:
                base.extend(node.module.split("."))
            candidate = ".".join(base)
        else:
            candidate = node.module or ""
        if candidate and _local_module_path(candidate):
            # 不在此处跳过：即使候选本身是本地模块，也要继续收集
            # `from maw import x` 形式的子模块别名（如 maw.moss_runtime），
            # 否则导入图低估依赖、spec 漏带源文件。
            imported.add(candidate)
        for alias in node.names:
            child = f"{candidate}.{alias.name}" if candidate else alias.name
            if _local_module_path(child):
                imported.add(child)
    return imported


def _local_import_graph(seed_modules: set[str]) -> set[str]:
    modules = set(seed_modules)
    pending = list(modules)
    while pending:
        module_name = pending.pop()
        path = _local_module_path(module_name)
        if path is None:
            continue
        for imported in _local_import_modules(path, module_name):
            if imported not in modules:
                modules.add(imported)
                pending.append(imported)
    return modules


def _local_runtime_import_graph() -> set[str]:
    return _local_import_graph({"maw.local_runtime_worker", "maw.asr.local"})


def _ocr_runtime_import_graph() -> set[str]:
    return _local_import_graph({"maw.ocr_runtime_worker"})


def _local_runtime_spec_entry(relative_path: str) -> str:
    parts = Path(relative_path).parts
    expression = " / ".join(["ROOT", *(f'"{part}"' for part in parts)])
    if parts[0] == "maw":
        target = "local-runtime/" + "/".join(parts[:-1])
    else:
        target = "local-runtime"
    return f"(str({expression}), \"{target}\")"


class PackagingContractTests(CompactContainerAssertions, unittest.TestCase):
    def test_image_editor_runtime_does_not_require_pillow_in_main_bundle(self) -> None:
        tree = ast.parse(read_text("scripts/packaging/MAW.spec"))
        excluded = next(
            ast.literal_eval(node.value)
            for node in tree.body if isinstance(node, ast.Assign)
            if any(isinstance(target, ast.Name) and target.id == "excluded_local_modules"
                   for target in node.targets)
        )
        self.assertIn("PIL", excluded)
        project = tomllib.loads(read_text("pyproject.toml"))
        self.assertFalse(any(item.lower().startswith("pillow") for item in project["project"]["dependencies"]))

    def test_windows_preview_starts_packaged_editor_instead_of_only_help(self) -> None:
        workflow = read_text(".github/workflows/pr-release-windows.yml")
        step = workflow.split("- name: Smoke MAW executable", 1)[1].split("- name:", 1)[0]
        self.assertIn("scripts/packaging/smoke_editor.py $ExePath", step)
        self.assertIn("--timeout 120", step)
        self.assertIn("$LASTEXITCODE -ne 0", step)
        self.assertNotIn("'--help'", step)

    def test_relocated_spec_resolves_repository_resources(self) -> None:
        tree = ast.parse(read_text("scripts/packaging/MAW.spec"))
        assignments = {
            target.id: node.value
            for node in tree.body if isinstance(node, ast.Assign)
            for target in node.targets if isinstance(target, ast.Name)
        }
        resolved_root = eval(
            compile(ast.Expression(assignments["ROOT"]), "MAW.spec ROOT", "eval"),
            {"Path": Path, "SPECPATH": str(ROOT / "scripts" / "packaging")},
        )
        self.assertEqual(resolved_root, ROOT)
        data_files = eval(
            compile(ast.Expression(assignments["datas"]), "MAW.spec datas", "eval"),
            {"ROOT": resolved_root, "str": str},
        )
        self.assertIn((str(ROOT / "docs" / "user" / "FAQ-常见问题.txt"), "."), data_files)
        self.assertIn((str(ROOT / "assets" / "sample-project" / "sample.mosp"), "assets/sample-project"), data_files)
        for source, _destination in data_files:
            self.assertTrue(Path(source).exists(), f"Missing packaged source: {Path(source).relative_to(ROOT)}")

    def test_bundled_supporter_snapshot_loads_from_spec_resources_without_network(self) -> None:
        from maw.supporters import SupporterDirectory

        tree = ast.parse(read_text("scripts/packaging/MAW.spec"))
        assignment = next(node for node in tree.body if isinstance(node, ast.Assign)
                          and any(isinstance(target, ast.Name) and target.id == "datas" for target in node.targets))
        data_files = eval(compile(ast.Expression(assignment.value), "MAW.spec datas", "eval"),
                          {"ROOT": ROOT, "str": str})
        entries = [(source, destination) for source, destination in data_files if destination == "supporters"]
        self.assertEqual(entries, [(str(ROOT / "supporters" / "supporters.json"), "supporters")])
        with tempfile.TemporaryDirectory() as temporary:
            package = Path(temporary) / "_internal"
            for source, destination in entries:
                target = package / destination / Path(source).name
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(source, target)
            before = target.read_bytes()
            with mock.patch.object(sys, "_MEIPASS", str(package), create=True), mock.patch("maw.supporters._download") as download:
                directory = SupporterDirectory(Path(temporary) / "cache")
            download.assert_not_called()
            self.assertEqual(directory.snapshot()["source"], "bundled")
            self.assertEqual(len(directory.snapshot()["supporters"]), len(json.loads(before)["supporters"]))
            self.assertTrue(all("amount" not in row for row in directory.snapshot()["supporters"]))
            self.assertEqual(target.read_bytes(), before)

    def test_local_html_asset_references_are_covered_by_packaged_datas(self) -> None:
        """Given packaged HTML pages reference repository assets by relative path, When the spec datas are read, Then every local reference ships in the bundle.

        裂图回归防护：Launcher 赞助二维码（ca77c129）改了 index.html 但漏改
        MAW.spec datas，e2e 跑源码态路径解析正确、打包版一直裂图。此契约扫描
        打包 HTML 中 <img>/<script>/<link> 的本地相对引用，断言每个引用要么
        位于整目录打包的目录（web/、server-editor/、server-align/）内，要么被
        datas 显式带上，让「页面引用了仓库文件但打包没带上」在 CI 就红。
        校验按包内落位对齐：文件条目落位为 _internal/<dest>/<basename>，页面
        随整目录条目按相对路径镜像（web/... → _internal/web/...），引用解析出的
        包内期望路径必须命中某个 datas 条目的落位——源文件在清单里但目标目录
        写错（如 assets → .）同样红。

        目录内引用不做仓库存在性检查：整目录随包走、不存在漏打包面，且
        web/*/boot/*-bundle.js 是不入库的构建产物，干净 checkout 缺失属正常。

        契约边界（按设计，不扩展）：datas 覆盖集取 spec 首个顶层字面量
        Assign，datas.extend / 条件 append（opencc、build/requirements-*.txt）
        不进集合——方向是可能误报、不会漏放；扫描只覆盖 <img>/<script>/<link>
        的双引号 src/href，CSS url() / srcset / 单引号属性不在范围内
        （当前树零漏报）。
        """
        tree = ast.parse(read_text("scripts/packaging/MAW.spec"))
        assignment = next(
            node for node in tree.body
            if isinstance(node, ast.Assign)
            and any(isinstance(target, ast.Name) and target.id == "datas" for target in node.targets)
        )
        data_pairs = eval(
            compile(ast.Expression(assignment.value), "MAW.spec datas", "eval"),
            {"ROOT": ROOT, "str": str},
        )
        # 包内落位模型（PyInstaller onedir）：文件条目 → _internal/<dest>/<basename>；
        # 目录条目 → _internal/<dest>/ 下整目录镜像。用 posixpath 保持与
        # PyInstaller 包内布局一致（Windows CI 上 os.path 会反斜杠化）。
        packaged_bundle_files: set[str] = set()
        packaged_bundle_dirs: list[str] = []
        for source, destination in data_pairs:
            if Path(source).is_dir():
                packaged_bundle_dirs.append(posixpath.normpath(posixpath.join("_internal", destination)))
            else:
                packaged_bundle_files.add(
                    posixpath.normpath(posixpath.join("_internal", destination, Path(source).name))
                )

        # blank-editor.html 由 edit.py 从 editor-template.html 生成（打包根目录），
        # 模板扫描即覆盖其源头；__XX__ 形态占位符与 data: URI 由运行时注入。
        offenders: list[str] = []
        for page in ("web/launcher/index.html", "web/editor-template.html"):
            for match in re.finditer(r'<(?:img|script|link)\b[^>]*?\s(?:src|href)="([^"]+)"', read_text(page)):
                reference = match.group(1).split("?", 1)[0].split("#", 1)[0]
                if (
                    not reference
                    or reference.startswith(("data:", "#", "mailto:"))
                    or re.fullmatch(r"(?:https?:)?//\S+", reference)
                    or re.fullmatch(r"__[A-Z0-9_]+__", reference)
                ):
                    continue
                resolved = ((ROOT / page).parent / reference).resolve()
                # 包内落位：页面在 _internal/<page>，引用按相同相对关系解析。
                expected = posixpath.normpath(posixpath.join("_internal", posixpath.dirname(page), reference))
                if any(
                    expected == directory or expected.startswith(directory + "/")
                    for directory in packaged_bundle_dirs
                ):
                    # 整目录条目镜像范围内的引用随目录进包，不存在漏打包面；且该
                    # 范围内的构建产物（如 web/*/boot/*-bundle.js）不入库，干净
                    # checkout 缺失属正常，不做仓库存在性检查。
                    continue
                if not resolved.is_file():
                    offenders.append(f"{page}: 引用的仓库文件不存在: {reference}")
                elif expected not in packaged_bundle_files:
                    offenders.append(f"{page}: {reference} 的包内落位 {expected} 无 datas 条目覆盖（源文件在清单但目标目录不对同样算未覆盖）")
        self.assertEqual(offenders, [])

    def test_pages_builds_repository_bundles_before_portable_editor(self) -> None:
        workflow = read_text(".github/workflows/deploy-editor-pages.yml")
        build_step = workflow.index("- name: Build web bundles")
        portable_step = workflow.index("- name: Add portable editor page")
        self.assertLess(build_step, portable_step)
        root_build = workflow[build_step:workflow.index("- name: Install website dependencies")]
        self.assertIn("pnpm install --frozen-lockfile && pnpm run build", root_build)
        self.assertNotIn("working-directory: website", root_build)

    def test_launcher_version_matches_project_metadata(self) -> None:
        """Given project metadata, When the Launcher is packaged, Then every displayed fallback version matches it."""
        project = tomllib.loads(read_text("pyproject.toml"))
        version = project["project"]["version"]
        launcher_html = read_text("web/launcher/index.html")
        launcher_js = launcher_sources_text(ROOT)
        editor = read_text("edit.py")

        self.assertIn(f'id="appVersion">v{version}</span>', launcher_html)
        self.assertIn(f'appVersion: "{version}"', launcher_js)
        self.assertIn(f'BUNDLED_APP_VERSION = "{version}"', read_text("maw/diagnostics.py"))
        self.assertIn(f'BUNDLED_EDITOR_VERSION = "{version}"', editor)

    def test_pyinstaller_build_dependency_is_locked_outside_runtime_dependencies(self) -> None:
        """Given packaging needs PyInstaller, When metadata is read, Then build deps are locked."""
        pyproject = read_text("pyproject.toml")
        lockfile = read_text("uv.lock")

        self.assertIsNone(re.search(r'(?s)dependencies = \[[^\]]*"pyinstaller', pyproject))
        self.assertRegex(pyproject, r'(?s)\[dependency-groups\].*build = \[[^\]]*"pyinstaller==6\.16\.0"')
        self.assertIn('name = "pyinstaller"', lockfile)

    def test_desktop_proofreading_bundles_mandarin_readings(self) -> None:
        groups = tomllib.loads(read_text("pyproject.toml"))["dependency-groups"]
        self.assertIn({"include-group": "term-phonetic"}, groups["build"])
        self.assertIn('collect_data_files("pypinyin")', read_text("scripts/packaging/MAW.spec"))

    def test_local_runtime_sherpa_pair_is_pinned_together(self) -> None:
        """Given uv lock drops sherpa-onnx's transitive core edge, When the local group is read, Then both packages are declared directly with the same exact pin."""
        project = tomllib.loads(read_text("pyproject.toml"))
        pins: dict[str, str] = {}
        for requirement in project["dependency-groups"]["local"]:
            match = re.fullmatch(r"sherpa-onnx(-core)?==(\d+\.\d+\.\d+)(?:\s*;.*)?", requirement)
            if match:
                pins["sherpa-onnx-core" if match.group(1) else "sherpa-onnx"] = match.group(2)

        self.assertEqual(
            set(pins),
            {"sherpa-onnx", "sherpa-onnx-core"},
            "local 组必须同时以 == 精确声明 sherpa-onnx 与 sherpa-onnx-core（uv 通用解析会丢弃 core 的传递依赖边）",
        )
        self.assertEqual(
            pins["sherpa-onnx"],
            pins["sherpa-onnx-core"],
            "sherpa-onnx 与 sherpa-onnx-core 必须同版本：core 的 DLL 解包进 sherpa_onnx/lib，错配会导致 import 失败",
        )

        lockfile = read_text("uv.lock")
        for name, version in sorted(pins.items()):
            self.assertIsNotNone(
                re.search(rf'name = "{re.escape(name)}"\r?\nversion = "{re.escape(version)}"', lockfile),
                f"uv.lock 缺少 {name}=={version} 的锁定条目",
            )

    def test_gitignore_keeps_local_windows_bundle_and_generated_build_state_untracked(self) -> None:
        """Given local EXE builds are retained, When ignore rules are read, Then binaries stay local."""
        ignored_paths = set(read_text(".gitignore").splitlines())

        self.assertIn("/dist/", ignored_paths)
        self.assertIn("/build/", ignored_paths)
        self.assertIn("*.spec.bak", ignored_paths)
        self.assertIn("*.exe", ignored_paths)
        self.assertIn("!/scripts/packaging/MAW.spec", ignored_paths)
        self.assertIn("/dist/MAW/MAW.exe", ignored_paths)

    def test_spec_packages_full_gui_resources_without_sensitive_or_heavy_outputs(self) -> None:
        """Given the Windows GUI bundle, When MAW.spec is read, Then it is onedir/windowed/noupx."""
        spec = read_text("scripts/packaging/MAW.spec")

        self.assertIn("maw_gui.py", spec)
        self.assertIn("name='MAW'", spec)
        self.assertIn("console=False", spec)
        self.assertIn("upx=False", spec)
        self.assertIn('"maw.console"', spec)
        self.assertIn("pyinstaller_utf8.py", spec)
        self.assertIn("maw.gui_web", spec)
        self.assertIn('"maw.webview_startup"', spec)
        self.assertIn("maw.cli", spec)
        self.assertIn("maw.script_alignment", spec)
        self.assertNotIn('collect_all("rapidocr")', spec)
        self.assertNotIn('collect_all("onnxruntime")', spec)
        self.assertIn('binaries=binaries', spec)
        self.assertIn("binaries = []", spec)
        self.assertNotIn("rapidocr_datas", spec)
        self.assertNotIn("onnxruntime_datas", spec)
        for module in (
            "maw.postprocess",
            "maw.postprocess_io",
            "maw.postprocess_llm",
            "maw.postprocess_ffmpeg",
            "maw.postprocess_match",
            "maw.postprocess_ocr",
        ):
            self.assertIn(module, spec)
        self.assertNotIn("sv_ttk", spec)
        self.assertIn("maw.asr.qwen", spec)
        self.assertIn("maw.asr.soniox", spec)
        self.assertIn("maw.asr.doubao", spec)
        self.assertIn("maw.asr.bcut", spec)
        self.assertIn("maw.asr.openai", spec)
        self.assertIn("maw.asr.moss", spec)
        self.assertIn("maw.soniox", spec)
        self.assertIn("maw.doubao", spec)
        self.assertIn("maw.moss", spec)
        self.assertIn("local-runtime", spec)
        self.assertIn('"app_paths.py"), "local-runtime/maw"', spec)
        self.assertIn("local_runtime_worker.py", spec)
        self.assertIn('(str(ROOT / "maw" / "hub_download.py"), "local-runtime/maw")', spec)
        self.assertIn('(str(ROOT / "maw" / "prepare_recovery.py"), "local-runtime/maw")', spec)
        self.assertIn("ocr-runtime", spec)
        self.assertIn("ocr_runtime_worker.py", spec)
        for module in ("media.py", "ai_batches.py", "file_mutex.py", "postprocess.py", "postprocess_io.py", "postprocess_ocr.py", "text_conversion.py", "project.py", "project_preview.py"):
            self.assertIn(f'"{module}"), "ocr-runtime/maw"', spec)
        self.assertIn("maw.bcut", spec)
        self.assertIn("assets", spec)
        self.assertIn("maw.ico", spec)
        self.assertIn('(str(ROOT / "assets" / "mose.ico"), "assets")', spec)
        self.assertIn("show.webp", spec)
        self.assertIn("support-qr.png", spec)
        self.assertIn("icon=str(ROOT / 'assets' / 'maw.ico')", spec)
        self.assertIn("COLLECT(", spec)
        self.assertNotIn("onefile=True", spec)
        for bundled_path in ("web", "server-editor", "server-align", "LICENSE", "THIRD_PARTY_NOTICES.md"):
            self.assertIn(bundled_path, spec)
        faq_path = ROOT / "docs" / "user" / "FAQ-常见问题.txt"
        self.assertTrue(faq_path.is_file())
        faq = faq_path.read_text(encoding="utf-8")
        self.assertIn("Python.Runtime.Loader.Initialize", faq)
        self.assertIn("解除锁定", faq)
        self.assertIn("Bandizip", faq)
        self.assertIn("MAW-lite", faq)
        self.assertIn("下载带内置 FFmpeg 的完整版 MAW 包", faq)
        self.assertIn("FAQ-常见问题.txt", spec)
        for excluded_module in ("funasr", "qwen_asr", "onnxruntime", "rapidocr", "torch", "torchaudio", "readline"):
            self.assertIn(f'"{excluded_module}"', spec)
        self.assertIn('"maw.waveform"', spec)
        self.assertNotIn('"waveform",', spec)
        self.assertNotIn('"*.mp4"', spec)
        self.assertNotIn('"*.srt"', spec)

    def test_staged_release_docs_open_from_a_clean_package(self) -> None:
        """An extracted package has readable, offline user guides and the runtime skill only."""
        with tempfile.TemporaryDirectory() as temp_dir:
            package = Path(temp_dir) / "MAW 体验版"
            subprocess.run(
                [sys.executable, str(ROOT / "scripts/packaging/stage_docs.py"), str(package)],
                cwd=temp_dir, check=True,
            )
            docs = package / "docs"
            sources = {f"user/{src.name}": src for src in (ROOT / "docs/user").glob("*.md")}
            skill = "skills/maw-subtitle-pipeline/SKILL.md"
            sources[skill] = ROOT / ".agents" / skill
            sources["FAQ-常见问题.txt"] = ROOT / "docs/user/FAQ-常见问题.txt"
            actual = {p.relative_to(docs).as_posix() for p in docs.rglob("*") if p.is_file()}
            self.assertEqual(actual, set(sources) | {"README.md"})
            for rel, source in sources.items():
                self.assertEqual((docs / rel).read_bytes(), source.read_bytes(), rel)
            for link in re.findall(r"\]\(([^)]+)\)", (docs / "README.md").read_text(encoding="utf-8")):
                if not link.startswith("https://"):
                    self.assertTrue((docs / link).is_file(), link)
            self.assertIn("--help", (docs / skill).read_text(encoding="utf-8"))

    def test_runtime_uses_frozen_requirements_txt_not_handwritten_constants(self) -> None:
        """Given the frozen txt runtime install design, When runtime specs and base are read, Then no hand-written requirement constants remain and install reads -r txt."""
        spec = read_text("scripts/packaging/MAW.spec")
        runtimes_base = read_text("maw/runtimes/base.py")
        local_spec = read_text("maw/runtimes/local_spec.py")
        ocr_spec = read_text("maw/runtimes/ocr_spec.py")
        release = read_text(".github/workflows/release.yml")

        # 三套 Runtime 统一由 RuntimeSpec 描述；手写依赖常量仅允许 moss 迁移期占位。
        for text in (local_spec, ocr_spec):
            self.assertNotIn("GENERAL_REQUIREMENTS", text)
            self.assertNotIn("WINDOWS_TORCH_REQUIREMENTS", text)
            self.assertNotIn("OTHER_TORCH_REQUIREMENTS", text)
        self.assertNotIn("OCR_REQUIREMENTS", ocr_spec)

        self.assertIn("requirements_key", local_spec)
        self.assertIn("requirements_key", ocr_spec)
        self.assertIn("requirements_path", runtimes_base)
        self.assertIn('"-r"', runtimes_base)
        self.assertIn("requirements_group", runtimes_base)
        self.assertIn('requirements_group="local"', local_spec)
        self.assertIn('requirements_group="ocr"', ocr_spec)

        self.assertIn("requirements-local.txt", spec)
        self.assertIn("requirements-ocr.txt", spec)

        # 构建管线不再内联 uv 冻结命令：统一走 freezer 模块（声明驱动）。
        self.assertIn("maw.runtimes.freezer", release)
        self.assertNotIn("uv export --frozen", release)

        self.assertIn('RUNTIME_VERSION = "8"', local_spec)
        self.assertIn('OCR_RUNTIME_VERSION = "5"', ocr_spec)

        self.assertIn("_has_cuda", runtimes_base)
        self.assertIn("requirements_in", runtimes_base)

    def test_cpu_requirements_variant_is_generated_natively_not_hand_edited(self) -> None:
        """Given no-GPU machines install from requirements-*-cpu.txt, Then CPU variants
        derive from the single source (dependency group export / in 文件) via the freezer, and no
        hand-edited declaration files or inline build commands remain."""
        from maw.runtimes import freezer as freezer_mod

        pyproject = read_text("pyproject.toml")
        spec = read_text("scripts/packaging/MAW.spec")

        # 手写 CPU 声明文件已退役：声明源单一（pyproject dependency group /
        # moss-requirements.in）。
        for legacy in ("local-cpu-requirements.in", "moss-cpu-requirements.in"):
            self.assertFalse((ROOT / legacy).exists(), f"{legacy} 应已退役（生成式替代）")

        # 构建管线统一引用 freezer 模块，不再内联 uv 冻结命令。
        for build_entry in (
            read_text("scripts/build-windows.ps1"),
            read_text("scripts/build-appimage.sh"),
            read_text(".github/workflows/release.yml"),
        ):
            self.assertIn("maw.runtimes.freezer", build_entry)
            self.assertIn("freeze --force", build_entry)
            self.assertNotIn("local-cpu-requirements.in", build_entry)
            self.assertNotIn("moss-cpu-requirements.in", build_entry)
            self.assertNotIn("freeze_cpu_requirements", build_entry)

        # CPU 变体 frozen txt 仍随包分发（MAW.spec datas 条件追加）。
        for txt in ("requirements-local-cpu.txt", "requirements-moss-cpu.txt"):
            self.assertIn(txt, spec)

        # 生成规则防"版本漂移"：pyproject 的 cu130 pin 剥去本地版本号后
        # 必须可由生成函数复现（torch/torchaudio 版本不悄悄漂移）。
        import re as _re

        for package in ("torch", "torchaudio"):
            gpu_match = _re.search(rf'{package}==(\d+\.\d+\.\d+)\+cu130', pyproject)
            self.assertIsNotNone(gpu_match, f"pyproject 缺少 {package} 的 cu130 pin")
        cpu_pins = freezer_mod.cpu_requirements_lines(
            "torch==2.13.0+cu130; sys_platform != 'darwin'\n"
            "torchaudio==2.11.0+cu130; sys_platform != 'darwin'\n"
        )
        self.assertEqual(cpu_pins, ["torch==2.13.0", "torchaudio==2.11.0"])
        self.assertNotIn("+cu130", "\n".join(cpu_pins))

    def test_moss_cpu_requirements_generated_from_gpu_variant(self) -> None:
        """Given no-GPU machines install MOSS from requirements-moss-cpu.txt, Then the
        generated CPU input mirrors moss-requirements.in natively (pin 对齐、无 marker)。"""
        from maw.runtimes import freezer as freezer_mod

        import re as _re

        gpu_in = read_text("scripts/packaging/moss-requirements.in")
        cpu_in = freezer_mod.cpu_input_text(gpu_in, header="# MOSS CPU 变体\n")

        # torch / torchaudio 的版本 pin 必须与 moss-requirements.in 一致
        # （CPU 变体只是去掉 +cu130 后缀，不能悄悄漂移到其它版本）。
        for package in ("torch", "torchaudio"):
            gpu_match = _re.search(rf"(?m)^{package}==(\d+\.\d+\.\d+)\+cu130;", gpu_in)
            self.assertIsNotNone(gpu_match, f"moss-requirements.in 缺少 {package} 的 cu130 pin")
            self.assertIn(f"{package}=={gpu_match.group(1)}\n", cpu_in)
        # 其余直接依赖全集保持一致（CPU 变体仅去掉 darwin marker 行与 +cu130）。
        for direct in ("av>=", "librosa>=", "numba>=", "packaging>=", "safetensors>=", "soundfile>=", "soxr>="):
            self.assertRegex(cpu_in, rf"(?m)^{_re.escape(direct.split('>=')[0])}>=")
            self.assertIn(direct, gpu_in)
        self.assertIn("transformers>=5.6.0,<6.0.0", cpu_in)
        self.assertIn(
            "moss-transcribe-diarize @ https://github.com/OpenMOSS/MOSS-Transcribe-Diarize/archive/",
            cpu_in,
        )
        # CPU 变体不带任何 marker 行（仅被非 darwin 无 GPU 机器消费）。
        self.assertNotIn("; sys_platform", cpu_in)
        self.assertNotIn("+cu130", cpu_in)

    def test_ocr_dependencies_are_isolated_and_runtime_worker_is_bundled_purely(self) -> None:
        """Given optional OCR support, When metadata and the frozen spec are read, Then the main package stays OCR-free."""
        project = tomllib.loads(read_text("pyproject.toml"))
        dependencies = set(project["project"]["dependencies"])
        ocr_dependencies = set(project["dependency-groups"]["ocr"])
        self.assertNotIn("onnxruntime>=1.18", dependencies)
        self.assertFalse(any(item.lower().startswith("pillow") for item in dependencies))
        self.assertNotIn("rapidocr>=3.9.0", dependencies)
        self.assertNotIn("numpy>=2.2,<2.5", dependencies)
        self.assertEqual(
            ocr_dependencies,
            {
                "certifi>=2026.10.19",
                "urllib3>=2.8.0",
                "numpy>=2.2,<2.5",
                "onnxruntime>=1.18",
                "pillow>=10.0.0",
                "rapidocr>=3.9.0",
            },
        )
        self.assertNotIn("optional-dependencies", project["project"])
        local_dependencies = set(project["dependency-groups"]["local"])
        self.assertIn("jieba>=0.42", local_dependencies)
        self.assertIn("requests>=2.28", local_dependencies)
        self.assertIn("quapeaks>=2026.0.1", dependencies)
        self.assertIn("quapeaks>=2026.0.1", local_dependencies)
        self.assertIn("sherpa-onnx==1.13.8", local_dependencies)
        self.assertIn("sherpa-onnx-core==1.13.8", local_dependencies)
        self.assertIn("soundfile>=0.12", local_dependencies)
        self.assertFalse(any(value.startswith("pywebview") for value in local_dependencies))
        self.assertFalse(any(value.startswith("opencc-") for value in local_dependencies))
        self.assertFalse(any(value.startswith("fonttools") for value in local_dependencies))
        lockfile = read_text("uv.lock")
        self.assertIn('ocr = [', lockfile)
        self.assertNotIn('marker = "extra == \'ocr\'"', lockfile)
        spec = read_text("scripts/packaging/MAW.spec")
        for relative in (
            "maw/ocr_runtime_worker.py",
            "maw/postprocess_ocr.py",
            "maw/postprocess_io.py",
            "maw/console.py",
            "maw/text_conversion.py",
        ):
            self.assertIn(f'(str(ROOT / "{relative.split("/")[0]}" / "{relative.split("/")[1]}"), "ocr-runtime/maw")', spec)

    def test_local_runtime_bundles_every_local_import_dependency(self) -> None:
        """Given local ASR entrypoints, When packaging is read, Then their local imports are copied beside them."""
        spec = read_text("scripts/packaging/MAW.spec")
        bundled_paths = {
            str(_local_module_path(module).relative_to(ROOT)).replace("\\", "/")
            for module in _local_runtime_import_graph()
            if _local_module_path(module) is not None
        }

        self.assertIn("maw/asr/segmentation.py", bundled_paths)
        self.assertNotIn("maw/asr/qwen.py", bundled_paths)
        for relative_path in sorted(bundled_paths):
            self.assertIn(_local_runtime_spec_entry(relative_path), spec)

    def test_spec_local_runtime_can_import_the_transcription_entrypoint(self) -> None:
        """Run the real entrypoint using only source files copied by the spec."""
        self._assert_copied_runtime_entrypoint_help("local-runtime", "maw/asr/local.py")

    def test_spec_ocr_runtime_can_import_the_worker_entrypoint(self) -> None:
        """The separate OCR payload can start without the review workbench."""
        self._assert_copied_runtime_entrypoint_help("ocr-runtime", "maw/ocr_runtime_worker.py")

    def _assert_copied_runtime_entrypoint_help(self, runtime: str, entrypoint: str) -> None:
        tree = ast.parse(read_text("scripts/packaging/MAW.spec"))
        assignment = next(
            node for node in tree.body
            if isinstance(node, ast.Assign)
            and any(isinstance(target, ast.Name) and target.id == "datas" for target in node.targets)
        )
        # Evaluate only the literal datas declaration, without running the
        # spec's build checks or PyInstaller. Keep the file selection identical
        # to the package instead of masking omissions by copying all of maw/.
        data_files = eval(
            compile(ast.Expression(assignment.value), "MAW.spec datas", "eval"),
            {"ROOT": ROOT, "str": str},
        )
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            for source, destination in data_files:
                if destination == runtime or destination.startswith(runtime + "/"):
                    target = root / destination / Path(source).name
                    target.parent.mkdir(parents=True, exist_ok=True)
                    shutil.copyfile(source, target)
            environment = dict(os.environ)
            environment.pop("PYTHONPATH", None)
            result = subprocess.run(
                [sys.executable, "-I", str(root / runtime / entrypoint), "--help"],
                cwd=root,
                env=environment,
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=30,
                check=False,
            )

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("usage:", result.stdout.lower())

    def test_local_runtime_stays_out_of_the_editor_stack(self) -> None:
        """Given local ASR entrypoints, When the import graph is built, Then the editor generator is absent.

        Issue 96：转写 CLI 只需要「默认表情包目录」这一项配置，它过去住在 edit.py 里，
        于是每个转写入口都连带导入整个编辑器和 Rust 波形内核；依赖清单不含该内核的
        托管 Runtime（MOSS）在加载模型之前就 ModuleNotFoundError。
        """
        graph = _local_runtime_import_graph()

        self.assertNotIn("edit", graph)
        self.assertNotIn("maw.asr.qwen", graph)
        self.assertNotIn("maw.asr.openai", graph)
        self.assertNotIn("maw.postprocess_pipeline", graph)
        self.assertIn("maw.asr.common", graph)

    def test_rust_quapeaks_kernel_is_imported_only_at_the_call_site(self) -> None:
        """Given managed runtimes may lack the Rust kernel, When the parser module is read, Then its import is lazy."""
        # 打包缺模块属于"源码跑得好、产物一开就崩"：media_cache 在模块级导入
        # maw.mopeaks，spec 漏了它，本地 ASR worker 会在波形阶段 ImportError，
        # 而现有导入图检查只覆盖 OCR runtime 那条链，抓不到。
        spec = read_text("scripts/packaging/MAW.spec")
        self.assertIn(
            '(str(ROOT / "maw" / "mopeaks.py"), "local-runtime/maw")', spec
        )
        self.assertIn('"maw.mopeaks"', spec)
        source = read_text("maw/quapeaks.py")
        tree = ast.parse(source)
        top_level: set[str] = set()
        for node in ast.iter_child_nodes(tree):
            if isinstance(node, ast.Import):
                top_level.update(alias.name for alias in node.names)
            elif isinstance(node, ast.ImportFrom) and not node.level and node.module:
                top_level.add(node.module)

        self.assertNotIn("quapeaks", top_level)
        self.assertIn("import quapeaks as rust_generate", source)

    def test_ocr_runtime_bundles_every_local_import_dependency(self) -> None:
        """Given the OCR worker entrypoint, When packaging is read, Then its local imports are copied beside it."""
        spec = read_text("scripts/packaging/MAW.spec")
        bundled_paths = {
            str(_local_module_path(module).relative_to(ROOT)).replace("\\", "/")
            for module in _ocr_runtime_import_graph()
            if _local_module_path(module) is not None
        }

        for relative_path in sorted(bundled_paths):
            parts = Path(relative_path).parts
            expression = " / ".join(["ROOT", *(f'"{part}"' for part in parts)])
            self.assertIn(f'(str({expression}), "ocr-runtime/maw")', spec)

    def test_ocr_runtime_stays_out_of_the_ai_workbench(self) -> None:
        """Selecting an output format must not import launcher-only review code."""
        graph = _ocr_runtime_import_graph()
        self.assertIn("maw.postprocess_io", graph)
        self.assertNotIn("maw.postprocess", graph)
        self.assertNotIn("maw.launcher_ai_task", graph)
        self.assertNotIn("maw.postprocess_combo", graph)
        self.assertNotIn("maw.review_workbench", graph)

    def test_media_job_runtime_copies_include_local_import_dependencies(self) -> None:
        """Given copied media jobs, When either runtime imports them, Then local dependencies are present."""
        spec = read_text("scripts/packaging/MAW.spec")
        for module in sorted(_local_import_graph({"maw.media_jobs"})):
            path = _local_module_path(module)
            if path is None:
                continue
            parts = path.relative_to(ROOT).parts
            expression = " / ".join(["ROOT", *(f'"{part}"' for part in parts)])
            for runtime in ("local-runtime", "ocr-runtime"):
                target = runtime + "/" + "/".join(parts[:-1])
                self.assertIn(f'(str({expression}), "{target}")', spec)

    def test_audio_export_runtime_copies_include_local_import_dependencies(self) -> None:
        """Accurate audio exports remain importable from copied packaged runtimes."""
        spec = read_text("scripts/packaging/MAW.spec")
        self.assertIn('"maw.media_export_audio"', spec)
        for module in sorted(_local_import_graph({"maw.media_export_audio"})):
            path = _local_module_path(module)
            if path is None:
                continue
            parts = path.relative_to(ROOT).parts
            expression = " / ".join(["ROOT", *(f'"{part}"' for part in parts)])
            for runtime in ("local-runtime", "ocr-runtime"):
                target = runtime + "/" + "/".join(parts[:-1])
                self.assertIn(f'(str({expression}), "{target}")', spec)

    def test_runtime_path_security_is_available_in_copied_runtime(self) -> None:
        spec = read_text("scripts/packaging/MAW.spec")
        for module in ("pathwin", "winsecurity"):
            self.assertIn(f'"maw.runtimes.{module}"', spec)
            self.assertIn(
                f'(str(ROOT / "maw" / "runtimes" / "{module}.py"), "local-runtime/maw/runtimes")',
                spec,
            )

    def test_macos_bundle_uses_the_icns_app_icon(self) -> None:
        """Given a macOS app bundle, When PyInstaller builds it, Then the bundle has the branded ICNS icon."""
        spec = read_text("scripts/packaging/MAW.spec")
        workflow = read_text(".github/workflows/release.yml")
        icon = (ROOT / "assets" / "maw.icns").read_bytes()

        self.assertIn("icon=str(ROOT / 'assets' / 'maw.icns')", spec)
        self.assertNotIn("icon=None", spec)
        self.assertIn("scripts/build_macos_icon.py --check", workflow)
        self.assertTrue(icon.startswith(b"icns"))
        self.assertEqual(int.from_bytes(icon[4:8], "big"), len(icon))
        self.assertIn(b"ic07", icon)
        self.assertIn(b"ic08", icon)

    def test_macos_release_workflow_publishes_maw_archives_without_mose_or_checksums(self) -> None:
        """Given a macOS arm64 release, When packaging runs, Then only MAW app variants are uploaded."""
        workflow = read_text(".github/workflows/release.yml")

        self.assertIn("os: macos-15", workflow)
        self.assertIn("arch: arm64", workflow)
        self.assertNotIn("osxexperts.net", workflow)
        self.assertNotIn("MOSE", workflow)
        self.assertNotIn("actions/setup-node@v4", workflow)
        self.assertNotIn("dtolnay/rust-toolchain@stable", workflow)
        self.assertNotIn("cargo check --manifest-path src-tauri/Cargo.toml", workflow)

    def test_tag_release_workflows_use_idempotent_release_uploads(self) -> None:
        """Given the merged release workflow publishes one tag release, When it runs, Then uploads go through the idempotent draft-publish script."""
        workflow = read_text(".github/workflows/release.yml")
        publisher = read_text("scripts/publish_release.py")
        self.assertIn('scripts/publish_release.py --tag "$RELEASE_TAG" --notes release-notes.md --artifacts release-artifacts', workflow)
        # 幂等发布契约在脚本内：已有草稿不重复创建、重跑已发布版本不撤回
        self.assertIn("'--draft'", publisher)
        self.assertIn("'--draft=false'", publisher)
        self.assertIn("'--clobber'", publisher)
        self.assertIn("'--verify-tag'", publisher)
        self.assertIn("def find_release", publisher)
        self.assertIn("scripts/prepare_release_notes.py", workflow)
        # publish 必须同时满足 tag 触发 + Windows 构建成功，否则 dispatch 会误发 Release
        self.assertIn("startsWith(github.ref, 'refs/tags/v') && !cancelled() && needs.build-windows.result == 'success'", workflow)
        # 不完整构建警告：needs 上下文只提供单数 result（矩阵 job 的聚合结果），
        # 复数 results 不是有效属性，会让警告永不触发
        self.assertIn("needs.build-aux.result == 'failure'", workflow)
        self.assertNotIn("needs.build-aux.results", workflow)
        # macOS-specific assertions
        macos_workflow = read_text(".github/workflows/release.yml")
        self.assertNotIn("tauri.macos.conf.json", macos_workflow)
        self.assertIn("MAW.app/Contents/MacOS/ffmpeg/bin", read_text("scripts/packaging/starlight_macos.sh"))
        self.assertIn("codesign --force --deep --sign - dist/MAW.app", macos_workflow)
        self.assertIn("MAW-macOS-arm64-${Version}.zip", macos_workflow)
        self.assertIn("MAW-lite-macOS-arm64-${Version}.zip", macos_workflow)
        self.assertIn("scripts/sync_launcher_version.py --write", macos_workflow)
        self.assertIn("scripts/sync_launcher_version.py --check", macos_workflow)
        self.assertIn('StandardStage="build/release/standard"', macos_workflow)
        self.assertIn('LiteStage="build/release/lite"', macos_workflow)
        self.assertIn('zip -qry "$GITHUB_WORKSPACE/$StandardArchive" MAW-Starlight.app', macos_workflow)
        self.assertIn('zip -qry "$GITHUB_WORKSPACE/$LiteArchive" MAW-Starlight-Lite.app', macos_workflow)
        self.assertIn('FAQ-常见问题.txt', macos_workflow)
        self.assertNotIn("MOSE.app", macos_workflow)
        self.assertIn("MAW-lite-macOS-arm64-*.zip", macos_workflow)
        self.assertNotIn(".zip.sha256", macos_workflow)

    def test_appimage_build_drops_bundled_cpp_runtime(self) -> None:
        """Given the AppImage build script and workflow, When the AppDir is assembled, Then bundled libstdc++/libgcc_s/libgbm are removed and CI forbids them."""
        script = read_text("scripts/build-appimage.sh")
        workflow = read_text(".github/workflows/release.yml")

        self.assertIn('rm -f "$APP_DIR/_internal/libstdc++.so.6" "$APP_DIR/_internal/libgcc_s.so.1"', script)
        self.assertIn('"$APP_DIR/_internal/libgbm.so.1"', script)
        self.assertIn('"$APP_DIR"/_internal/libreadline.so.*', script)
        self.assertIn("Verify no bundled C++ runtime in AppImage", workflow)
        self.assertIn("_internal/libgbm.so.1", workflow)
        self.assertIn("_internal/libreadline.so.*", workflow)

    def test_release_workflow_installs_ffmpeg_before_cross_platform_python_tests(self) -> None:
        """Given macOS/Linux release jobs, When media tests run, Then the packaged FFmpeg is verified and active."""
        workflow = read_text(".github/workflows/release.yml")
        matrix_at = workflow.index('  build-aux:')
        tests_at = workflow.index('- name: Run Python tests', matrix_at)
        macos_install = workflow.index('- name: Install FFmpeg for macOS media tests', matrix_at)
        linux_install = workflow.index('- name: Install Linux system dependencies', matrix_at)
        linux_media_ffmpeg = workflow.index(' for Linux media tests\n', matrix_at)
        self.assertLess(macos_install, tests_at)
        self.assertLess(linux_install, tests_at)
        self.assertLess(linux_media_ffmpeg, tests_at)
        macos_setup = workflow[macos_install:linux_install]
        self.assertIn("if: matrix.platform == 'macos'", macos_setup)
        self.assertIn("bash scripts/prepare_macos_ffmpeg.sh build/macos-ffmpeg-downloads build/macos-ffmpeg-tools", macos_setup)
        self.assertIn('echo "$PWD/build/macos-ffmpeg-tools/bin" >> "$GITHUB_PATH"', macos_setup)
        self.assertIn("if: matrix.platform == 'linux'", workflow[linux_install:tests_at])
        self.assertIn("ffmpeg squashfs-tools", workflow[linux_install:tests_at])
        linux_media_setup = workflow[linux_media_ffmpeg:tests_at]
        self.assertIn('bash scripts/prepare_linux_ffmpeg.sh build/linux-ffmpeg-cache build/linux-ffmpeg-tools', linux_media_setup)
        self.assertIn('echo "$PWD/build/linux-ffmpeg-tools/bin" >> "$GITHUB_PATH"', linux_media_setup)
        self.assertNotIn('/releases/latest', linux_media_setup)

    def test_macos_release_reuses_verified_media_tools_in_full_bundle(self) -> None:
        workflow = read_text(".github/workflows/release.yml")
        start = workflow.index("- name: Create MAW-lite app bundle")
        finish = workflow.index("- name: Create release archives", start)
        self.assertIn("bash scripts/packaging/starlight_macos.sh", workflow[start:finish])
        bundle = read_text("scripts/packaging/starlight_macos.sh")
        self.assertLess(
            bundle.index("cp -R dist/MAW.app dist/MAW-lite.app"),
            bundle.index('cp "build/macos-ffmpeg-tools/bin/$tool" dist/MAW.app/Contents/MacOS/ffmpeg/bin/'),
        )
        self.assertIn('cp "build/macos-ffmpeg-tools/$notice" dist/MAW.app/Contents/Resources/ffmpeg/', bundle)
        self.assertNotIn("cp -R build/macos-ffmpeg-tools dist/MAW.app/Contents/MacOS", bundle)
        hosted = read_text(".github/workflows/starlight-preview.yml")
        self.assertIn('cmp "$GITHUB_WORKSPACE/build/macos-ffmpeg-tools/$notice" "$app/Contents/Resources/ffmpeg/$notice"', hosted)
        self.assertLess(hosted.index("ditto -x -k full.zip out"), hosted.index('codesign --verify --deep --strict "$app"'))
        self.assertNotIn("curl ", bundle)
        self.assertIn("codesign --verify --deep --strict", bundle)
        self.assertIn("dist/MAW.app/Contents/MacOS/MAW --smoke-import", bundle)
        smoke = bundle[bundle.index("# Smoke SRT burn with bundled macOS FFmpeg"):]
        self.assertIn('Tools="$PWD/dist/MAW.app/Contents/MacOS/ffmpeg/bin"', smoke)
        self.assertIn("-vf 'subtitles=smoke.srt'", smoke)
        self.assertIn('"$Tools/ffprobe"', smoke)
        self.assertIn("h264,160,96", smoke)
        self.assertIn("-frames:v 1 -pix_fmt gray -f rawvideo cue.luma", smoke)
        self.assertIn("did not render visible SRT glyphs", smoke)

    def test_macos_ffmpeg_has_pinned_archives_binaries_and_distribution_checks(self) -> None:
        prepare = read_text("scripts/prepare_macos_ffmpeg.sh")
        self.assertIn("version=8.1.3", prepare)
        self.assertIn('release="$version-2"', prepare)
        for variable in ("archive_sha", "ffmpeg_binary_sha", "ffprobe_binary_sha"):
            self.assertRegex(prepare, rf"(?m)^{variable}=[0-9a-f]{{64}}$")
        self.assertLess(prepare.index('"$archive_sha" "$archive" | shasum'), prepare.index('tar -xJf'))
        self.assertLess(prepare.index('"$binary_sha" "$binary" | shasum'), prepare.index('lipo -archs'))
        self.assertIn("otool -L", prepare)
        self.assertIn('codesign --verify --strict "$binary"', prepare)
        self.assertIn('libx264 libx265 libwebp aac libopus libmp3lame', prepare)
        self.assertIn("COPYING.GPLv3", prepare)
        self.assertIn("Corresponding source archive:", prepare)
        self.assertIn("Dependency sources and revisions:", prepare)

    def test_release_workflow_verifies_esm_payload_in_all_three_platform_packages(self) -> None:
        """Given release packages for Windows/macOS/Linux, When CI completes, Then each package's ESM bundle and source hashes are checked."""
        workflow = read_text(".github/workflows/release.yml")
        self.assertIn(
            "uv run python scripts/verify_web_bundle_payload.py dist/MAW/_internal/web",
            workflow,
        )
        self.assertIn(
            "uv run python scripts/verify_web_bundle_payload.py dist/MAW.app/Contents/Resources/web",
            workflow,
        )
        linux_check = workflow.index("python3 ../scripts/verify_web_bundle_payload.py squashfs-root/_internal/web")
        linux_cleanup = workflow.index("rm -r squashfs-root", linux_check)
        self.assertLess(linux_check, linux_cleanup)
        self.assertIn('name: Verify packaged ESM bundles and source hashes', workflow)

    def test_appimage_build_ships_ffmpeg_gpl_license_and_source_notice(self) -> None:
        """AppImage retains the mirrored FFmpeg archive's GPLv3 text and source notice."""
        build = read_text("scripts/build-appimage.sh")
        prepare = read_text("scripts/prepare_linux_ffmpeg.sh")

        self.assertIn('scripts/packaging/stage_docs.py dist/MAW', build)
        self.assertIn('bash scripts/prepare_linux_ffmpeg.sh build/linux-ffmpeg-cache dist/MAW/ffmpeg', build)
        self.assertIn('mv "$tools/LICENSE.txt" "$tools/GPLv3.txt"', prepare)
        self.assertIn('"$tools/SOURCE.txt"', prepare)
        self.assertIn('Build provider: https://github.com/BtbN/FFmpeg-Builds', prepare)
        self.assertRegex(prepare, r'https://github\.com/FFmpeg-Builds/FFmpeg-Builds/tree/[0-9a-f]{40}')
        self.assertIn('Archive SHA-256: $sha256', prepare)

    def test_linux_ffmpeg_is_locked_before_extracting_required_tools_and_libraries(self) -> None:
        prepare = read_text("scripts/prepare_linux_ffmpeg.sh")

        self.assertIn('mirror=https://github.com/mifi/ffmpeg-builds/releases', prepare)
        self.assertRegex(prepare, r'(?m)^mirror_tag=[0-9]+\.[0-9]+-[0-9]+$')
        self.assertIn('$mirror/download/$mirror_tag/$asset', prepare)
        self.assertIn('cache="$cache/$mirror_tag"', prepare)
        self.assertRegex(prepare, r'(?m)^sha256=[0-9a-f]{64}$')
        self.assertLess(prepare.index('sha256sum --check --strict'), prepare.index('tar -xf "$archive"'))
        self.assertIn("'*/bin/ffmpeg' '*/bin/ffprobe' '*/lib/lib*.so*'", prepare)
        self.assertNotIn('/releases/latest', prepare)

    def test_local_build_script_invokes_uv_and_pyinstaller_for_maw_onedir(self) -> None:
        """Given a Windows developer build, When the script is read, Then it builds dist/MAW/MAW.exe."""
        script = read_text("scripts/build-windows.ps1")

        self.assertIn("uv sync --group build --frozen", script)
        self.assertIn("uv run --group build pyinstaller", script)
        self.assertIn("MAW.spec", script)
        self.assertIn("dist\\MAW\\MAW.exe", script)
        self.assertIn("scripts/packaging/stage_docs.py dist/MAW", script)
        self.assertNotIn("cargo check --manifest-path", script)
        self.assertNotIn("npm run tauri -- build", script)
        self.assertNotIn("desktop", script)
        self.assertNotIn("MOSE", script)
        self.assertIn("bootstrap", script)
        self.assertIn("python-3.11.9-embed-amd64.zip", script)
        self.assertIn("get-pip.py", script)
        self.assertIn("$ErrorActionPreference = 'Stop'", script)

    def test_windows_preview_workflow_verifies_launcher_version(self) -> None:
        """Given a Windows preview build, When packaging starts, Then stale Launcher versions fail early."""
        workflow = read_text(".github/workflows/pr-release-windows.yml")

        self.assertIn("scripts/sync_launcher_version.py --check", workflow)

    def test_pages_workflow_uses_node24_configure_pages(self) -> None:
        """Given the Pages deployment workflow, When GitHub configures Pages, Then it uses the Node24 action."""
        workflow = read_text(".github/workflows/deploy-editor-pages.yml")

        self.assertIn("actions/configure-pages@v6", workflow)
        self.assertNotIn("actions/configure-pages@v5", workflow)

    def test_windows_preview_workflow_downloads_bootstrap_assets_before_build(self) -> None:
        """Given a clean checkout, When the preview builds, Then bootstrap assets exist before PyInstaller runs."""
        workflow = read_text(".github/workflows/pr-release-windows.yml")

        self.assertIn("Download embedded Python bootstrap assets", workflow)
        self.assertIn(
            "https://www.python.org/ftp/python/3.11.9/python-3.11.9-embed-amd64.zip",
            workflow,
        )
        self.assertIn("https://bootstrap.pypa.io/get-pip.py", workflow)
        self.assertIn("build-windows.ps1 -SkipTests", workflow)
        self.assertLess(
            workflow.index("python-3.11.9-embed-amd64.zip"),
            workflow.index("build-windows.ps1 -SkipTests"),
            "bootstrap 下载步骤必须在调用 build-windows.ps1 之前",
        )

    @unittest.skipUnless(sys.platform == "win32", "Windows archive build")
    def test_windows_zip_preserves_non_ascii_filenames_for_standard_extractors(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source = root / "MAW"
            source.mkdir()
            name = "常见问题 FAQ.txt"
            (source / name).write_bytes(b"FAQ")
            archive = root / "release.zip"
            subprocess.run([
                "pwsh", "-NoProfile", "-File", str(ROOT / "scripts/packaging/compress-windows-archive.ps1"),
                "-Source", str(source), "-Destination", str(archive),
            ], check=True, capture_output=True, timeout=30)
            with zipfile.ZipFile(archive) as package:
                member = package.getinfo(f"MAW/{name}")
                self.assertTrue(member.flag_bits & 0x800, "ZIP must declare UTF-8 member names")
                self.assertEqual(package.read(member), b"FAQ")

    def test_release_workflow_is_tag_triggered_and_publishes_both_windows_packages(self) -> None:
        """Given a v* tag push, When workflow is read, Then it releases MAW and MAW-lite builds."""
        workflow = read_text(".github/workflows/release.yml")

        self.assertRegex(workflow, re.compile(r"on:\s+push:\s+tags:\s+- 'v\*'", re.MULTILINE))
        self.assertIn("windows-2022", workflow)
        self.assertNotIn("actions/setup-node@v4", workflow)
        self.assertNotIn("dtolnay/rust-toolchain@stable", workflow)
        self.assertIn("pyproject.toml", workflow)
        self.assertIn("github.ref_name", workflow)
        self.assertIn(r's/^version = "\(.*\)"$/\1/p', workflow)
        self.assertIn("scripts/sync_launcher_version.py --write", workflow)
        self.assertIn("scripts/sync_launcher_version.py --check", workflow)
        self.assertIn("PYTHONUTF8: '1'", workflow)
        self.assertIn("dist\\MAW\\MAW.exe", workflow)
        self.assertNotIn("MOSE", workflow)
        self.assertIn("scripts/packaging/compress-windows-archive.ps1", workflow)
        self.assertIn("Get-FileHash", workflow)
        self.assertIn("$FfmpegVersion = '8.1.2'", workflow)
        self.assertIn("ffmpeg-$FfmpegVersion-essentials_build.zip", workflow)
        self.assertIn("https://github.com/GyanD/codexffmpeg/releases/download", workflow)
        self.assertIn("for ($attempt = 1; $attempt -le 3; $attempt++)", workflow)
        self.assertIn("Start-Sleep -Seconds 10", workflow)
        self.assertIn("$DownloadedUrl", workflow)
        self.assertIn("db580001caa24ac104c8cb856cd113a87b0a443f7bdf47d8c12b1d740584a2ec", workflow)
        self.assertIn("ffmpeg.exe", workflow)
        self.assertIn("ffprobe.exe", workflow)
        self.assertNotIn("ffplay.exe", workflow)
        self.assertIn("MAW-Windows-x64-${{ steps.version.outputs.version }}.zip", workflow)
        self.assertIn("MAW-lite-Windows-x64-${{ steps.version.outputs.version }}.zip", workflow)
        self.assertIn("actions/upload-artifact@v6", workflow)
        self.assertIn("scripts/publish_release.py", workflow)
        self.assertIn("--notes release-notes.md", workflow)
        self.assertIn("GITHUB_TOKEN: ${{ github.token }}", workflow)
        self.assertNotIn(".zip.sha256", workflow)

    def test_windows_release_runs_python_tests_with_locked_build_and_test_dependencies(self) -> None:
        workflow = read_text(".github/workflows/release.yml")
        windows_job = workflow.split("\n  build-windows:\n", 1)[1].split("\n  build-aux:\n", 1)[0]
        sync = "run: uv sync --group build --group test --frozen\n"
        contract_tests = "run: uv run --no-sync python scripts/run_tests.py tests/test_packaging_contract.py\n"
        full_tests = "run: uv run --no-sync python scripts/run_tests.py --github-summary\n"

        self.assertIn(sync, windows_job)
        self.assertIn(contract_tests, windows_job)
        self.assertIn(full_tests, windows_job)
        self.assertLess(windows_job.index(sync), windows_job.index(contract_tests))
        self.assertLess(windows_job.index(sync), windows_job.index(full_tests))

    def test_pr_release_workflow_builds_only_the_no_ffmpeg_windows_preview(self) -> None:
        """Given a pull request, When packaging runs, Then only a read-only standard ZIP is uploaded."""
        workflow = read_text(".github/workflows/pr-release-windows.yml")

        self.assertRegex(workflow, re.compile(r"on:\s+pull_request:", re.MULTILINE))
        self.assertIn("windows-2022", workflow)
        self.assertIn("permissions:\n  contents: read", workflow)
        self.assertNotIn("actions/setup-node@v4", workflow)
        self.assertNotIn("dtolnay/rust-toolchain@stable", workflow)
        # checkout 默认 merge ref（与 GitHub 选取的 workflow 文件版本一致）；
        # 显式 checkout PR 头 commit 会在 PR 落后 main 时错配 workflow 与
        # 被测代码（2026-10-24 Group `test` 事故，2026-10-26 改回默认）。
        checkout_steps = [
            step for step in re.split(r"(?m)^      - ", workflow)
            if re.search(r"(?m)^\s*uses:\s*actions/checkout@", step)
        ]
        self.assertTrue(checkout_steps, "PR preview workflow must check out the repository")
        self.assertNotRegex(checkout_steps[0], r"(?m)^\s*ref\s*:")
        self.assertIn("uv sync --group build --frozen", workflow)
        self.assertIn("scripts\\build-windows.ps1 -SkipTests", workflow)
        self.assertIn("dist\\MAW\\MAW.exe", workflow)
        self.assertNotIn("MOSE", workflow)
        self.assertIn("Verify no FFmpeg is bundled", workflow)
        self.assertIn("scripts/packaging/compress-windows-archive.ps1", workflow)
        self.assertIn("actions/upload-artifact@v6", workflow)
        self.assertIn("retention-days: 14", workflow)
        self.assertIn("MAW-lite-Windows-x64-pr-", workflow)
        self.assertNotIn(".zip.sha256", workflow)
        self.assertIn("persist-credentials: false", checkout_steps[0])
        self.assertNotIn("MAWxFF", workflow)
        self.assertNotIn("softprops/action-gh-release", workflow)

    def test_pr_release_comment_workflow_updates_the_pr_with_the_run_link(self) -> None:
        """Given a completed PR package run, When the comment workflow runs, Then it updates one PR comment."""
        workflow = read_text(".github/workflows/pr-release-comment.yml")

        self.assertIn("workflow_run:", workflow)
        self.assertIn("workflows: [Preview Windows Release, Windows release preview (advisory)]", workflow)
        self.assertIn("types: [completed]", workflow)
        self.assertIn("pull-requests: write", workflow)
        self.assertIn("actions/github-script@v8", workflow)
        self.assertIn("maw-windows-pr-release", workflow)
        self.assertIn("issues.updateComment", workflow)
        self.assertIn("issues.createComment", workflow)
        self.assertIn("run.html_url", workflow)


class WebBundlePayloadVerifierTests(unittest.TestCase):
    def test_verifies_bundles_and_every_packaged_source_against_metadata(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            web_root = Path(temporary)
            for name in ("editor", "launcher"):
                boot = web_root / name / "boot"
                source = web_root / name / "sample.js"
                boot.mkdir(parents=True)
                bundle = boot / f"{name}-bundle.js"
                source.write_bytes(f"export const {name} = true;".encode())
                bundle.write_bytes(f"import './sample.js'; // {name}".encode())
                metadata = {
                    "bundleHash": hashlib.sha256(bundle.read_bytes()).hexdigest(),
                    "sourceFiles": [f"{name}/sample.js"],
                    "inputs": {
                        f"{name}/sample.js": hashlib.sha256(source.read_bytes()).hexdigest()
                    },
                }
                helper = web_root / name / "imported-helper.js"
                helper.write_text("export const value = 1;\n", encoding="utf-8")
                metadata["inputs"][f"{name}/imported-helper.js"] = hashlib.sha256(
                    helper.read_bytes()
                ).hexdigest()
                (boot / f"{name}-bundle.meta.json").write_text(
                    json.dumps(metadata), encoding="utf-8"
                )

            results = verify_web_bundle_payload(web_root)
            self.assertEqual(len(results), 2)

            (web_root / "launcher" / "imported-helper.js").write_text(
                "changed", encoding="utf-8"
            )
            with self.assertRaisesRegex(ValueError, "source hash"):
                verify_web_bundle_payload(web_root)
            (web_root / "launcher" / "imported-helper.js").write_text(
                "export const value = 1;\n", encoding="utf-8"
            )

            (web_root / "editor" / "sample.js").write_text("changed", encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "source hash"):
                verify_web_bundle_payload(web_root)


if __name__ == "__main__":
    _ = unittest.main()
