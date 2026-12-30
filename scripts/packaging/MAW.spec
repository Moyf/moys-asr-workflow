# -*- mode: python ; coding: utf-8 -*-

import sys
import shutil
import tempfile
from pathlib import Path

try:
    from PyInstaller.utils.hooks import collect_data_files, collect_submodules
except ImportError:  # pragma: no cover - only reached outside a PyInstaller build
    collect_data_files = lambda _package: []
    collect_submodules = lambda _package: []

ROOT = Path(SPECPATH).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from maw.editor_entry_policy import standalone_editor_supported

# bundle 是构建产物（不入库）：打包前必须先构建（build-windows.ps1 /
# build-appimage.sh / release 工作流都会显式构建）。在这里 fail fast，
# 避免 PyInstaller 把缺失产物的 web/ 静默打成无法加载编辑器的坏包。
_BUNDLE_ARTIFACTS = [
    ROOT / "web" / "editor" / "boot" / "editor-bundle.js",
    ROOT / "web" / "editor" / "boot" / "editor-bundle.meta.json",
    ROOT / "web" / "launcher" / "boot" / "launcher-bundle.js",
    ROOT / "web" / "launcher" / "boot" / "launcher-bundle.meta.json",
]
_MISSING_BUNDLES = [p for p in _BUNDLE_ARTIFACTS if not p.is_file()]
if _MISSING_BUNDLES:
    raise SystemExit(
        "MAW.spec: 缺少 web 构建产物: "
        + ", ".join(p.relative_to(ROOT).as_posix() for p in _MISSING_BUNDLES)
        + "。请先执行 pnpm install --frozen-lockfile && pnpm run build 再打包。"
    )

# Existing but stale artifacts are also unsafe, including a previous successful
# bundle left behind after a failed local build command.
sys.path.insert(0, str(ROOT))
from maw.web_build import bundle_status

for _kind in ("editor", "launcher"):
    _status, _reason = bundle_status(ROOT, _kind)
    if _status != "fresh":
        raise SystemExit(f"MAW.spec: {_kind} bundle {_status}: {_reason}。请重新构建后再打包。")

binaries = []
# Metadata controls source builds; frozen programs use the bundled fallbacks.
# Reject mixed versions before collecting a package, including manual builds.
import subprocess

_version_check = subprocess.run(
    [sys.executable, str(ROOT / "scripts" / "sync_launcher_version.py"), "--check"],
    cwd=ROOT, capture_output=True, text=True, check=False,
)
if _version_check.returncode:
    raise SystemExit(
        "MAW.spec: bundled version markers disagree with project metadata. "
        "Run python scripts/sync_launcher_version.py --write, rebuild bundles, then package again.\n"
        + (_version_check.stderr or _version_check.stdout).strip()
    )

if sys.platform == "linux":
    # Qt 6.5+ 的 xcb 平台插件需要 libxcb-cursor；部分环境（如 ubuntu-22.04
    # runner）PyInstaller 的 ldd 分析收集不到它，导致 AppImage 无法启动。
    # 显式收集，保证 AppImage 自包含。
    try:
        import subprocess

        def _ld_so_path(name: str) -> str | None:
            table = subprocess.check_output(["ldconfig", "-p"], text=True, stderr=subprocess.DEVNULL)
            for line in table.splitlines():
                parts = line.split("=>")
                if len(parts) == 2 and name in parts[0]:
                    return parts[1].strip()
            return None

        libxcb_cursor = _ld_so_path("libxcb-cursor.so.0")
        if libxcb_cursor:
            # 必须放在 Qt 的 LibrariesPath（_internal/PyQt6/Qt6/lib）：QLibrary
            # 搜索 xcb-cursor 时走 Qt 库目录，不走 LD_LIBRARY_PATH。
            binaries.append((libxcb_cursor, "PyQt6/Qt6/lib"))
            # Qt 用 QLibrary("xcb-cursor") 找无版本 libxcb-cursor.so；
            # ubuntu 等发行版只提供 .so.0，需复制一份无版本名。
            unversioned = Path(libxcb_cursor).with_name("libxcb-cursor.so")
            if not unversioned.exists():
                import tempfile

                tmpdir = tempfile.mkdtemp(prefix="maw-spec-")
                unversioned = Path(tmpdir) / "libxcb-cursor.so"
                shutil.copy2(libxcb_cursor, unversioned)
            binaries.append((str(unversioned), "PyQt6/Qt6/lib"))
    except Exception as exc:  # noqa: BLE001 - 收集失败时回退 ldd 默认行为
        print(f"Warning: libxcb-cursor collection failed: {exc}", file=sys.stderr)

_SAMPLE_PROJECT_ROOT = ROOT / "assets" / "sample-project"
_SAMPLE_PROJECT_FILES = [_SAMPLE_PROJECT_ROOT / "sample.mosp"]
for _sample_file in _SAMPLE_PROJECT_FILES:
    if not _sample_file.is_file():
        raise SystemExit(f"MAW.spec: missing bundled sample asset: {_sample_file.name}")

datas = [
    (str(ROOT / "assets" / "sample-project" / "sample.mosp"), "assets/sample-project"),
    (str(ROOT / "web"), "web"),
    (str(ROOT / "tools" / "compare.html"), "tools"),
    (str(ROOT / "tools" / "timestamp-compare.html"), "tools"),
    (str(ROOT / "tools" / "shared" / "tool-page.css"), "tools/shared"),
    (str(ROOT / "tools" / "shared" / "tool-page.js"), "tools/shared"),
    (str(ROOT / "server-editor"), "server-editor"),
    (str(ROOT / "server-align"), "server-align"),
    (str(ROOT / "LICENSE"), "."),
    (str(ROOT / "THIRD_PARTY_NOTICES.md"), "."),
    (str(ROOT / "docs" / "user" / "FAQ-常见问题.txt"), "."),
    *((str(guide), "docs/user") for guide in (ROOT / "docs" / "user").glob("*.md") if not guide.is_symlink()),
    (str(ROOT / "assets" / "maw.ico"), "assets"),
    (str(ROOT / "assets" / "mose.ico"), "assets"),
    (str(ROOT / "assets" / "show.webp"), "assets"),
    (str(ROOT / "assets" / "support-qr.png"), "assets"),
    (str(ROOT / "supporters" / "supporters.json"), "supporters"),
    (str(ROOT / "maw" / "asr" / "__init__.py"), "local-runtime/maw/asr"),
    (str(ROOT / "maw" / "asr" / "common.py"), "local-runtime/maw/asr"),
    (str(ROOT / "maw" / "asr" / "segmentation.py"), "local-runtime/maw/asr"),
    (str(ROOT / "maw" / "asr" / "local.py"), "local-runtime/maw/asr"),
    (str(ROOT / "maw" / "transcript.py"), "local-runtime/maw"),
    (str(ROOT / "edit.py"), "local-runtime"),
    (str(ROOT / "maw" / "waveform.py"), "local-runtime/maw"),
    (str(ROOT / "maw" / "quapeaks.py"), "local-runtime/maw"),
    (str(ROOT / "maw" / "mopeaks.py"), "local-runtime/maw"),
    (str(ROOT / "maw" / "media_cache.py"), "local-runtime/maw"),
    (str(ROOT / "maw" / "thumbnails.py"), "local-runtime/maw"),
    (str(ROOT / "maw" / "thumbnail_cache.py"), "local-runtime/maw"),
    (str(ROOT / "maw" / "thumbnail_jobs.py"), "local-runtime/maw"),
    (str(ROOT / "maw" / "output_naming.py"), "local-runtime/maw"),
    (str(ROOT / "maw" / "gui_config.py"), "local-runtime/maw"),
    (str(ROOT / "maw" / "ui_locale.py"), "local-runtime/maw"),
    (str(ROOT / "maw" / "asr_errors.py"), "local-runtime/maw"),
    (str(ROOT / "maw" / "audio_diagnostics.py"), "local-runtime/maw"),
    (str(ROOT / "maw" / "__init__.py"), "local-runtime/maw"),
    (str(ROOT / "maw" / "app_paths.py"), "local-runtime/maw"),
    (str(ROOT / "maw" / "console.py"), "local-runtime/maw"),
    (str(ROOT / "maw" / "editor_entry_policy.py"), "local-runtime/maw"),
    (str(ROOT / "maw" / "diagnostics.py"), "local-runtime/maw"),
    (str(ROOT / "maw" / "gui_platform.py"), "local-runtime/maw"),
    (str(ROOT / "maw" / "local_models.py"), "local-runtime/maw"),
    (str(ROOT / "maw" / "local_runtime.py"), "local-runtime/maw"),
    (str(ROOT / "maw" / "local_debug.py"), "local-runtime/maw"),
    (str(ROOT / "maw" / "runtime_manifest.py"), "local-runtime/maw"),
    (str(ROOT / "maw" / "runtime_mirror_picker.py"), "local-runtime/maw"),
    (str(ROOT / "maw" / "moss_runtime.py"), "local-runtime/maw"),
    (str(ROOT / "maw" / "local_asr.py"), "local-runtime/maw"),
    (str(ROOT / "maw" / "energy_valley.py"), "local-runtime/maw"),
    (str(ROOT / "maw" / "punctuation.py"), "local-runtime/maw"),
    (str(ROOT / "maw" / "punctuation_runtime.py"), "local-runtime/maw"),
    (str(ROOT / "maw" / "runtimes" / "__init__.py"), "local-runtime/maw/runtimes"),
    (str(ROOT / "maw" / "runtimes" / "base.py"), "local-runtime/maw/runtimes"),
    (str(ROOT / "maw" / "runtimes" / "freezer.py"), "local-runtime/maw/runtimes"),
    (str(ROOT / "maw" / "runtimes" / "local_spec.py"), "local-runtime/maw/runtimes"),
    (str(ROOT / "maw" / "runtimes" / "moss_spec.py"), "local-runtime/maw/runtimes"),
    (str(ROOT / "maw" / "runtimes" / "ocr_spec.py"), "local-runtime/maw/runtimes"),
    (str(ROOT / "maw" / "runtimes" / "pathwin.py"), "local-runtime/maw/runtimes"),
    (str(ROOT / "maw" / "runtimes" / "winsecurity.py"), "local-runtime/maw/runtimes"),
    (str(ROOT / "maw" / "alignment_models.py"), "local-runtime/maw"),
    (str(ROOT / "maw" / "prepare_recovery.py"), "local-runtime/maw"),
    (str(ROOT / "maw" / "hub_download.py"), "local-runtime/maw"),
    (str(ROOT / "maw" / "timestamp_alignment.py"), "local-runtime/maw"),
    (str(ROOT / "maw" / "script_timestamp_alignment.py"), "local-runtime/maw"),
    (str(ROOT / "maw" / "postprocess_io.py"), "local-runtime/maw"),
    (str(ROOT / "maw" / "track_styles.py"), "local-runtime/maw"),
    (str(ROOT / "maw" / "track_output.py"), "local-runtime/maw"),
    (str(ROOT / "maw" / "track_policy.py"), "local-runtime/maw"),
    (str(ROOT / "maw" / "postprocess_annotations.py"), "local-runtime/maw"),
    (str(ROOT / "maw" / "inline_bold.py"), "local-runtime/maw"),
    (str(ROOT / "maw" / "inline_color.py"), "local-runtime/maw"),
    (str(ROOT / "maw" / "postprocess_translation.py"), "local-runtime/maw"),
    (str(ROOT / "maw" / "postprocess_translation_review.py"), "local-runtime/maw"),
    (str(ROOT / "maw" / "postprocess_comparison.py"), "local-runtime/maw"),
    (str(ROOT / "maw" / "postprocess_ai_cleanup_items.py"), "local-runtime/maw"),
    (str(ROOT / "maw" / "postprocess_ai_cleanup_safety.py"), "local-runtime/maw"),
    (str(ROOT / "maw" / "file_errors.py"), "local-runtime/maw"),
    (str(ROOT / "maw" / "local_runtime_worker.py"), "local-runtime/maw"),
    (str(ROOT / "maw" / "script_recording_workflow.py"), "local-runtime/maw"),
    (str(ROOT / "maw" / "script_alignment.py"), "local-runtime/maw"),
    (str(ROOT / "maw" / "media.py"), "local-runtime/maw"),
    (str(ROOT / "maw" / "media_identity.py"), "local-runtime/maw"),
    (str(ROOT / "maw" / "project_io.py"), "local-runtime/maw"),
    (str(ROOT / "maw" / "ffmpeg.py"), "local-runtime/maw"),
    (str(ROOT / "maw" / "media_jobs.py"), "local-runtime/maw"),
    (str(ROOT / "maw" / "ui_errors.py"), "local-runtime/maw"),
    (str(ROOT / "maw" / "native_burn_output.py"), "local-runtime/maw"),
    (str(ROOT / "maw" / "burn_diagnostics.py"), "local-runtime/maw"),
    (str(ROOT / "maw" / "local_log.py"), "local-runtime/maw"),
    (str(ROOT / "maw" / "media_export_audio.py"), "local-runtime/maw"),
    (str(ROOT / "maw" / "project.py"), "local-runtime/maw"),
    (str(ROOT / "maw" / "project_tracks.py"), "local-runtime/maw"),
    (str(ROOT / "maw" / "project_mutations.py"), "local-runtime/maw"),
    (str(ROOT / "maw" / "project_boundary.py"), "local-runtime/maw"),
    (str(ROOT / "maw" / "subtitle_groups.py"), "local-runtime/maw"),
    (str(ROOT / "maw" / "text_processing_presets.py"), "local-runtime/maw"),
    (str(ROOT / "maw" / "language.py"), "local-runtime/maw"),
    (str(ROOT / "maw" / "subtitle_segmentation.py"), "local-runtime/maw"),
    (str(ROOT / "maw" / "project_preview.py"), "local-runtime/maw"),
    (str(ROOT / "maw" / "qwen_audio.py"), "local-runtime/maw"),
    (str(ROOT / "maw" / "colors.py"), "local-runtime/maw"),
    (str(ROOT / "maw" / "speaker.py"), "local-runtime/maw"),
    (str(ROOT / "maw" / "speaker_identity.py"), "local-runtime/maw"),
    (str(ROOT / "maw" / "speaker_export.py"), "local-runtime/maw"),
    (str(ROOT / "maw" / "stickers.py"), "local-runtime/maw"),
    (str(ROOT / "maw" / "__init__.py"), "ocr-runtime/maw"),
    (str(ROOT / "maw" / "console.py"), "ocr-runtime/maw"),
    (str(ROOT / "maw" / "gui_platform.py"), "ocr-runtime/maw"),
    (str(ROOT / "maw" / "media.py"), "ocr-runtime/maw"),
    (str(ROOT / "maw" / "media_identity.py"), "ocr-runtime/maw"),
    (str(ROOT / "maw" / "ffmpeg.py"), "ocr-runtime/maw"),
    (str(ROOT / "maw" / "media_jobs.py"), "ocr-runtime/maw"),
    (str(ROOT / "maw" / "ui_errors.py"), "ocr-runtime/maw"),
    (str(ROOT / "maw" / "native_burn_output.py"), "ocr-runtime/maw"),
    (str(ROOT / "maw" / "burn_diagnostics.py"), "ocr-runtime/maw"),
    (str(ROOT / "maw" / "media_export_audio.py"), "ocr-runtime/maw"),
    (str(ROOT / "maw" / "ai_batches.py"), "ocr-runtime/maw"),
    (str(ROOT / "maw" / "file_mutex.py"), "ocr-runtime/maw"),
    (str(ROOT / "maw" / "postprocess.py"), "ocr-runtime/maw"),
    (str(ROOT / "maw" / "inline_bold.py"), "ocr-runtime/maw"),
    (str(ROOT / "maw" / "inline_color.py"), "ocr-runtime/maw"),
    (str(ROOT / "maw" / "proofread_guard.py"), "ocr-runtime/maw"),
    (str(ROOT / "maw" / "postprocess_translation.py"), "ocr-runtime/maw"),
    (str(ROOT / "maw" / "postprocess_resegment.py"), "ocr-runtime/maw"),
    (str(ROOT / "maw" / "postprocess_boundary_edits.py"), "ocr-runtime/maw"),
    (str(ROOT / "maw" / "postprocess_resegment_diagnostics.py"), "ocr-runtime/maw"),
    (str(ROOT / "maw" / "postprocess_draft.py"), "ocr-runtime/maw"),
    (str(ROOT / "maw" / "diagnostics.py"), "ocr-runtime/maw"),
    (str(ROOT / "maw" / "local_log.py"), "ocr-runtime/maw"),
    (str(ROOT / "maw" / "postprocess_llm.py"), "ocr-runtime/maw"),
    (str(ROOT / "maw" / "postprocess_llm_diagnostics.py"), "ocr-runtime/maw"),
    (str(ROOT / "maw" / "postprocess_io.py"), "ocr-runtime/maw"),
    (str(ROOT / "maw" / "track_styles.py"), "ocr-runtime/maw"),
    (str(ROOT / "maw" / "track_output.py"), "ocr-runtime/maw"),
    (str(ROOT / "maw" / "track_policy.py"), "ocr-runtime/maw"),
    (str(ROOT / "maw" / "project_io.py"), "ocr-runtime/maw"),
    (str(ROOT / "maw" / "postprocess_annotations.py"), "ocr-runtime/maw"),
    (str(ROOT / "maw" / "postprocess_translation_review.py"), "ocr-runtime/maw"),
    (str(ROOT / "maw" / "postprocess_comparison.py"), "ocr-runtime/maw"),
    (str(ROOT / "maw" / "postprocess_ai_cleanup_items.py"), "ocr-runtime/maw"),
    (str(ROOT / "maw" / "postprocess_ai_cleanup_safety.py"), "ocr-runtime/maw"),
    (str(ROOT / "maw" / "file_errors.py"), "ocr-runtime/maw"),
    (str(ROOT / "maw" / "postprocess_ocr.py"), "ocr-runtime/maw"),
    (str(ROOT / "maw" / "text_conversion.py"), "ocr-runtime/maw"),
    (str(ROOT / "maw" / "project.py"), "ocr-runtime/maw"),
    (str(ROOT / "maw" / "project_tracks.py"), "ocr-runtime/maw"),
    (str(ROOT / "maw" / "speaker_identity.py"), "ocr-runtime/maw"),
    (str(ROOT / "maw" / "speaker_export.py"), "ocr-runtime/maw"),
    (str(ROOT / "maw" / "colors.py"), "ocr-runtime/maw"),
    (str(ROOT / "maw" / "project_mutations.py"), "ocr-runtime/maw"),
    (str(ROOT / "maw" / "project_boundary.py"), "ocr-runtime/maw"),
    (str(ROOT / "maw" / "subtitle_groups.py"), "ocr-runtime/maw"),
    (str(ROOT / "maw" / "text_processing_presets.py"), "ocr-runtime/maw"),
    (str(ROOT / "maw" / "language.py"), "ocr-runtime/maw"),
    (str(ROOT / "maw" / "subtitle_segmentation.py"), "ocr-runtime/maw"),
    (str(ROOT / "maw" / "project_preview.py"), "ocr-runtime/maw"),
    (str(ROOT / "maw" / "output_naming.py"), "ocr-runtime/maw"),
    (str(ROOT / "maw" / "gui_config.py"), "ocr-runtime/maw"),
    (str(ROOT / "maw" / "ui_locale.py"), "ocr-runtime/maw"),
    (str(ROOT / "maw" / "asr_errors.py"), "ocr-runtime/maw"),
    (str(ROOT / "maw" / "audio_diagnostics.py"), "ocr-runtime/maw"),
    (str(ROOT / "maw" / "app_paths.py"), "ocr-runtime/maw"),
    (str(ROOT / "maw" / "ocr_runtime_worker.py"), "ocr-runtime/maw"),
    (str(ROOT / "maw" / "ocr_scan.py"), "ocr-runtime/maw"),
    (str(ROOT / "maw" / "script_alignment.py"), "local-runtime/maw"),
    (str(ROOT / "maw" / "mopeaks.py"), "ocr-runtime/maw"),
    (str(ROOT / "maw" / "quapeaks.py"), "ocr-runtime/maw"),
    (str(ROOT / "maw" / "script_alignment.py"), "ocr-runtime/maw"),
    (str(ROOT / "maw" / "waveform.py"), "ocr-runtime/maw"),
]
# Build a self-contained tutorial before splitting the full and lite packages.
# Source-only development builds may lack FFmpeg and can render it at runtime.
_sample_ffmpeg = shutil.which("ffmpeg")
if _sample_ffmpeg:
    from maw.sample_project import render_sample_media

    _sample_build = tempfile.TemporaryDirectory(prefix="maw-sample-build-")
    _sample_media = Path(_sample_build.name) / "sample.mp4"
    render_sample_media(_sample_ffmpeg, _sample_media)
    datas.append((str(_sample_media), "assets/sample-project"))

if standalone_editor_supported():
    datas.append((str(ROOT / "blank-editor.html"), "."))

opencc_datas = collect_data_files("opencc")
datas.extend(opencc_datas)
datas.extend(collect_data_files("pypinyin"))
# 托管 Runtime 依赖清单（CI 构建时由 maw/runtimes/freezer.py 生成，frozen
# 后随包分发；缺失时跳过——源码模式不打包 runtime txt）。CPU 变体由
# freezer 从声明源剥离 GPU 参数后原生冻结（带 CPU wheel 真实哈希），供无
# NVIDIA GPU 的机器首装时直接使用。
_runtime_req_local = ROOT / "build" / "requirements-local.txt"
_runtime_req_ocr = ROOT / "build" / "requirements-ocr.txt"
_runtime_req_moss = ROOT / "build" / "requirements-moss.txt"
_runtime_req_local_cpu = ROOT / "build" / "requirements-local-cpu.txt"
_runtime_req_moss_cpu = ROOT / "build" / "requirements-moss-cpu.txt"
if _runtime_req_local.is_file():
    datas.append((str(_runtime_req_local), "local-runtime"))
if _runtime_req_ocr.is_file():
    datas.append((str(_runtime_req_ocr), "ocr-runtime"))
if _runtime_req_moss.is_file():
    datas.append((str(_runtime_req_moss), "moss-runtime"))
if _runtime_req_local_cpu.is_file():
    datas.append((str(_runtime_req_local_cpu), "local-runtime"))
if _runtime_req_moss_cpu.is_file():
    datas.append((str(_runtime_req_moss_cpu), "moss-runtime"))
opencc_hiddenimports = collect_submodules("opencc")

# OCR dependencies and model files stay outside the frozen bundle. The bundled
# worker only bootstraps the optional runtime when the user installs it.
# Subtitle image export uses FFmpeg; Pillow belongs to the optional OCR runtime.

excluded_local_modules = [
    "PIL",
    "accelerate",
    "funasr",
    "hf_xet",
    "huggingface_hub",
    "modelscope",
    "qwen_asr",
    "onnxruntime",
    "rapidocr",
    "torch",
    "torchaudio",
    "transformers",
    "readline",
    "moss_transcribe_diarize",
]

a = Analysis(
    [str(ROOT / "maw_gui.py")],
    pathex=[str(ROOT), str(ROOT / "server-editor")],
    binaries=binaries,
    datas=datas,
    hiddenimports=[
        "edit",
        "maw.console",
        "maw.media_cache",
        "maw.waveform",
        "maw.quapeaks",
        "maw.mopeaks",
        "maw.output_naming",
        "maw.project_backups",
        "maw.asr.qwen",
        "maw.asr.soniox",
        "maw.asr.doubao",
        "maw.asr.tencent",
        "maw.asr.openai",
        "maw.asr.local",
        "maw.asr.bcut",
        "maw.asr.moss",
        "serve",
        "maw.media_jobs",
        "maw.media_export_audio",
        "maw.script_alignment",
        "maw.script_recording_workflow",
        "maw.recording_review_server",
        "maw.recording_preparation",
        "maw.gui_web",
        "maw.webview_startup",
        "maw.gui_config",
        "maw.asr_errors",
        "maw.audio_diagnostics",
        "maw.gui_workflow",
        "maw.local_models",
        "maw.local_runtime",
        "maw.local_debug",
        "maw.local_asr",
        "maw.energy_valley",
        "maw.punctuation",
        "maw.punctuation_runtime",
        "maw.alignment_models",
        "maw.timestamp_alignment",
        "maw.script_timestamp_alignment",
        "maw.moss_runtime",
        "maw.ocr_runtime",
        "maw.runtimes",
        "maw.runtimes.base",
        "maw.runtimes.freezer",
        "maw.runtimes.local_spec",
        "maw.runtimes.ocr_spec",
        "maw.runtimes.moss_spec",
        "maw.runtimes.pathwin",
        "maw.runtimes.winsecurity",
        "maw.cli",
        "maw.postprocess",
        "maw.text_conversion",
        "maw.text_processing_presets",
        "maw.postprocess_io",
        "maw.postprocess_llm",
        "maw.postprocess_ffmpeg",
        "maw.postprocess_match",
        "maw.postprocess_ocr",
        "maw.project",
        "maw.soniox",
        "maw.doubao",
        "maw.moss",
        "maw.tencent",
        "maw.bcut",
        "opencc",
        *opencc_hiddenimports,
        "quapeaks",
    ],
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[str(ROOT / "maw" / "pyinstaller_utf8.py")],
    excludes=excluded_local_modules,
    noarchive=False,
    optimize=0,
)
# MAW uses jieba.cut and posseg.cut under CPython. Keyword extraction
# (analyse) and Paddle (lac_small) are optional; the finalseg/posseg pickle
# data are Jython-only duplicates of probability modules already in the PYZ.
def include_data(destination):
    path = Path(destination)
    if "__pycache__" in path.parts:
        return False
    if path.parent.as_posix() in {"jieba/finalseg", "jieba/posseg"} and path.suffix == ".p":
        return False
    return path.as_posix() != "jieba/analyse/idf.txt" and not path.as_posix().startswith("jieba/lac_small/")


a.datas = [entry for entry in a.datas if include_data(entry[0])]
pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name='MAW',
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=False,
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
    icon=str(ROOT / 'assets' / 'maw.ico') if sys.platform == 'win32' else None,
)
coll = COLLECT(
    exe,
    a.binaries,
    a.datas,
    strip=False,
    upx=False,
    upx_exclude=[],
    name='MAW',
)

if sys.platform == 'darwin':
    app = BUNDLE(
        coll,
        name='MAW.app',
        icon=str(ROOT / 'assets' / 'maw.icns'),
        bundle_identifier='com.moy.mawsasrworkflow.starlight',
        info_plist={
            'CFBundleName': 'MAW Starlight',
            'CFBundleDisplayName': 'MAW Starlight',
            'MAWReleaseChannel': 'starlight-preview',
            'MAWAutoInstallUpdates': False,
        },
    )
