# pyright: reportAny=false, reportUnusedCallResult=false, reportUnknownArgumentType=false, reportUnknownMemberType=false, reportUnknownVariableType=false

from __future__ import annotations

import argparse
import importlib
import importlib.util
import sys
import traceback
from collections.abc import Callable, Sequence
from contextlib import redirect_stderr
from http.server import ThreadingHTTPServer
from pathlib import Path
from typing import BinaryIO

from maw.app_paths import default_app_data_root, default_log_directory, installed_preview
from maw.console import configure_utf8_stdio
from maw.diagnostics import context_label, error_context


_INTERNAL_FLAGS = frozenset(
    {
        "--smoke-import",
        "--transcribe",
        "--transcribe-soniox",
        "--transcribe-doubao",
        "--transcribe-local",
        "--transcribe-bcut",
        "--transcribe-tencent",
        "--transcribe-openai",
        "--transcribe-moss",
        "--serve",
        "--serve-alignment",
    }
)
_TRANSCRIPTION_FLAGS = frozenset(
    {
        "--transcribe",
        "--transcribe-soniox",
        "--transcribe-doubao",
        "--transcribe-local",
        "--transcribe-bcut",
        "--transcribe-tencent",
        "--transcribe-openai",
        "--transcribe-moss",
    }
)
_GUI_DEBUG_FLAGS = frozenset({"-dbg", "--debug", "-dt", "--devtools"})
_DESKTOP_EDITOR_FLAG = "--desktop-editor"
_WEBVIEW_LAUNCHER_FLAG = "--webview-editor"
_BROWSER_LAUNCHER_FLAG = "--browser-editor"
_WINDOWS_BLOCKED_RUNTIME_MARKERS = (
    "python.runtime.loader.initialize",
    "python.runtime.dll",
)


def _gui_port_value(value: str) -> int:
    try:
        port = int(value)
    except ValueError as error:
        raise argparse.ArgumentTypeError("端口必须是 1 到 65535 之间的整数") from error
    if not 1 <= port <= 65535:
        raise argparse.ArgumentTypeError("端口必须是 1 到 65535 之间的整数")
    return port


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Moy's ASR Workflow GUI")
    parser.add_argument("--smoke-import", action="store_true", help=argparse.SUPPRESS)
    parser.add_argument(
        "--transcribe",
        action="store_true",
        help=argparse.SUPPRESS,
    )
    parser.add_argument(
        "--transcribe-soniox",
        action="store_true",
        help=argparse.SUPPRESS,
    )
    parser.add_argument(
        "--transcribe-doubao",
        action="store_true",
        help=argparse.SUPPRESS,
    )
    parser.add_argument(
        "--transcribe-local",
        action="store_true",
        help=argparse.SUPPRESS,
    )
    parser.add_argument(
        "--transcribe-bcut",
        action="store_true",
        help=argparse.SUPPRESS,
    )
    parser.add_argument("--transcribe-tencent", action="store_true", help=argparse.SUPPRESS)
    parser.add_argument(
        "--transcribe-openai",
        action="store_true",
        help=argparse.SUPPRESS,
    )
    parser.add_argument("--transcribe-moss", action="store_true", help=argparse.SUPPRESS)
    parser.add_argument(
        "--serve",
        action="store_true",
        help=argparse.SUPPRESS,
    )
    parser.add_argument(
        "--serve-alignment",
        action="store_true",
        help=argparse.SUPPRESS,
    )
    parser.add_argument(
        "-dbg",
        "--debug",
        action="store_true",
        help="开启启动器和独立编辑器的 WebView 调试功能",
    )
    parser.add_argument(
        "-dt",
        "--devtools",
        action="store_true",
        help="启动器和独立编辑器启动时自动打开开发者工具",
    )
    parser.add_argument(
        "--port",
        dest="debug_port",
        type=_gui_port_value,
        help="调试 Launcher 时默认使用的本机编辑器端口",
    )
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    configure_utf8_stdio()
    raw_argv = list(sys.argv[1:] if argv is None else argv)
    if installed_preview():
        from maw.starlight import profile_is_separate, register_running_preview

        if not profile_is_separate() or (sys.platform == "win32" and not register_running_preview()):
            return 1
    if raw_argv[:1] == ["--open-project"] or _bare_project(raw_argv):
        from maw.editor_protocol import open_project_entry

        return open_project_entry(raw_argv[1:] if raw_argv[0] == "--open-project" else raw_argv,
                                  start_editor=_run_internal_serve)
    # Internal editor arguments belong to serve.py. The debug Launcher parser
    # would swallow --port (and reject 0 for a new Open With window).
    if raw_argv[:1] == ["--serve"]:
        return _run_internal_serve(raw_argv[1:])
    if raw_argv == ["--import-v1-appearance"]:
        from maw.starlight import import_appearance

        return 0 if import_appearance() else 1
    if raw_argv[:1] == ["--protocol-uri"]:
        from maw.editor_protocol import run_protocol_entry

        return run_protocol_entry(
            raw_argv[1:], start_launcher=_run_launcher, start_editor=_run_internal_serve,
        )
    if raw_argv and raw_argv[0] == _DESKTOP_EDITOR_FLAG:
        from maw.editor_webview import EditorAlreadyOpenError, editor_instance, run_editor_window
        from maw.local_log import LocalLogSink, TeeWriter

        try:
            with editor_instance(default_app_data_root() / "webview-editor.lock"):
                # Detached and windowed builds may have no console. Keep the Editor's
                # diagnostics in the same log directory the Launcher exposes.
                log_sink = LocalLogSink()
                with (
                    TeeWriter(log_sink, sys.stderr, label="webview-editor") as diagnostics,
                    redirect_stderr(diagnostics),
                ):
                    try:
                        from functools import partial

                        # Consume only window options. Keep server flags and paths after -- intact.
                        parser = argparse.ArgumentParser(add_help=False, allow_abbrev=False, argument_default=argparse.SUPPRESS)
                        parser.add_argument("--follow-system-language", dest="follow_system", action="store_true")
                        parser.add_argument("--debug", action="store_true")
                        parser.add_argument("--devtools", action="store_true")
                        options, server_args = parser.parse_known_args(raw_argv[1:])
                        runner = partial(run_editor_window, **vars(options))
                        return _run_internal_serve(server_args, window_runner=runner)
                    except Exception:
                        log_sink.write_text(traceback.format_exc(), label="webview-editor")
                        raise
        except EditorAlreadyOpenError as error:
            if sys.platform == "win32":
                import ctypes

                ctypes.windll.user32.MessageBoxW(None, str(error), "MAWE", 0x30)
            else:
                print(str(error), file=sys.stderr)
            return 1
    # Old shortcuts remain valid, but all interactive launches now use WebView.
    if raw_argv and raw_argv[0] in {_WEBVIEW_LAUNCHER_FLAG, _BROWSER_LAUNCHER_FLAG}:
        raw_argv = raw_argv[1:]
    if _bare_media(raw_argv):
        from maw.gui_web import run_app

        run_app(startup_media=Path(raw_argv[0]).expanduser().resolve())
        return 0
    if raw_argv and not _is_gui_debug_invocation(raw_argv) and raw_argv[0] not in _INTERNAL_FLAGS:
        from maw.cli import main as cli_main

        return cli_main(raw_argv)

    args, rest = build_parser().parse_known_args(raw_argv)
    if args.smoke_import:
        return 0
    if args.transcribe:
        return _run_internal_transcribe(rest)
    if args.transcribe_soniox:
        return _run_internal_transcribe_soniox(rest)
    if args.transcribe_doubao:
        return _run_internal_transcribe_doubao(rest)
    if args.transcribe_local:
        return _run_internal_transcribe_local(rest)
    if args.transcribe_bcut:
        return _run_internal_transcribe_bcut(rest)
    if args.transcribe_tencent:
        return _run_internal_transcribe_tencent(rest)
    if args.transcribe_openai:
        return _run_internal_transcribe_openai(rest)
    if args.transcribe_moss:
        return _run_internal_transcribe_moss(rest)
    if args.serve:
        return _run_internal_serve(rest)
    if args.serve_alignment:
        return _run_internal_alignment_serve(rest)

    return _run_launcher(debug=args.debug or args.devtools, devtools=args.devtools, server_port=args.debug_port)


def _run_launcher(*, debug: bool = False, devtools: bool = False, server_port: int | None = None,
                  webview_editor: bool = True) -> int:
    from maw.gui_web import run_app

    run_app(debug=debug, devtools=devtools, server_port=server_port, webview_editor=webview_editor)
    return 0


def run_entrypoint(argv: Sequence[str] | None = None) -> int:
    """Handle only the two known frozen-package failures at the executable boundary.

    This is deliberately a narrow boundary.  PyInstaller's native traceback is
    useful for every other GUI, server, and CLI failure, so unknown exceptions
    must continue through unchanged.
    """
    raw_argv = list(sys.argv[1:] if argv is None else argv)
    try:
        return main(raw_argv)
    except Exception as error:  # noqa: BLE001 - final executable boundary
        context = error_context()
        if _is_gui_invocation(raw_argv):
            from maw.webview_startup import WindowsLauncherDependencyError, missing_vc_runtime

            if isinstance(error, WindowsLauncherDependencyError):
                log_path = _write_startup_error_log(error, context=context)
                _show_startup_error(error, log_path, context=context)
                return 1
            missing_vc = missing_vc_runtime(error) if sys.platform == "win32" else None
            if missing_vc:
                log_path = _write_startup_error_log(error, context=context)
                friendly = WindowsLauncherDependencyError(
                    f"无法加载 {missing_vc} 或其依赖。请先重新完整解压 MAW；如仍失败，"
                    "请安装 Microsoft Visual C++ Redistributable x64 后重试：\n"
                    "https://learn.microsoft.com/cpp/windows/latest-supported-vc-redist"
                )
                _show_startup_error(friendly, log_path, context=context)
                return 1
            if not _is_windows_blocked_runtime_error(error):
                if sys.platform == "win32":
                    log_path = _write_startup_error_log(error, context=context)
                    _show_unknown_startup_hint(context=context, log_path=log_path)
                raise
            log_path = _write_startup_error_log(error, context=context)
            _show_startup_error(error, log_path, context=context)
            return 1
        if _is_transcription_invocation(raw_argv):
            # Diagnostic output must never replace the exception being reported.
            try:
                print(f"[{context_label(context)}]", file=sys.stderr)
            except (OSError, ValueError):
                pass
        if _is_transcription_invocation(raw_argv) and _is_ffmpeg_missing_error(error):
            print(f"错误：{_friendly_child_error(error)}", file=sys.stderr)
            return 1
        raise


def _bare_project(argv: Sequence[str]) -> bool:
    return len(argv) == 1 and not argv[0].startswith("-") and argv[0].lower().endswith(".mosp")


def _bare_media(argv: Sequence[str]) -> bool:
    if len(argv) != 1 or argv[0].startswith("-"):
        return False
    from maw.gui_web import MEDIA_EXTS

    path = Path(argv[0]).expanduser()
    return path.suffix.lower() in MEDIA_EXTS and path.is_file()


def _is_gui_invocation(argv: Sequence[str]) -> bool:
    return (
        not argv
        or _bare_project(argv)
        or _bare_media(argv)
        or argv[0] in {_DESKTOP_EDITOR_FLAG, _WEBVIEW_LAUNCHER_FLAG, _BROWSER_LAUNCHER_FLAG, "--open-project"}
        or _is_gui_debug_invocation(argv)
        or (
            len(argv) == 2 and argv[0] == "--protocol-uri"
            and argv[1][:6].lower() == "maw://" and argv[1][6:] == "launcher"
        )
    )


def _is_transcription_invocation(argv: Sequence[str]) -> bool:
    return bool(argv) and argv[0] in _TRANSCRIPTION_FLAGS


def _is_windows_blocked_runtime_error(error: Exception) -> bool:
    if sys.platform != "win32":
        return False
    return _has_python_runtime_error(error)


def _has_python_runtime_error(error: BaseException) -> bool:
    seen: set[int] = set()
    current: BaseException | None = error
    while current is not None and id(current) not in seen:
        seen.add(id(current))
        if any(marker in str(current).casefold() for marker in _WINDOWS_BLOCKED_RUNTIME_MARKERS):
            return True
        current = current.__cause__ or current.__context__
    return False


def _startup_context_text(context: object = None) -> str:
    captured = error_context(context)
    occurred_at = captured["occurredAt"].replace("T", " ")
    return f"版本：{captured['version']}\n发生时间：{occurred_at}"


def _show_unknown_startup_hint(*, context: object = None, log_path: Path | None = None) -> None:
    """Give Windows users a short owner/FAQ route before the native traceback."""
    if sys.platform != "win32":
        return
    message = (
        "MAW 启动时遇到未识别错误。\n\n"
        "请先查看发布包内的 docs/FAQ-常见问题.txt。\n"
        "如仍无法解决，请复制随后显示的完整报错，并前往项目 Issue 页面反馈：\n"
        "https://github.com/Moyf/moys-asr-workflow/issues/new"
    )
    message += "\n\n" + _startup_context_text(context)
    if log_path is not None:
        message += f"\n\n诊断日志：{log_path}"
    try:
        import ctypes

        ctypes.windll.user32.MessageBoxW(None, message, "MAW 启动失败", 0x10)
    except (AttributeError, OSError):
        pass


def _is_ffmpeg_missing_error(error: Exception) -> bool:
    """Return true only for an explicit missing FFmpeg/FFprobe executable.

    A generic ``FileNotFoundError`` is commonly a missing media/config file and
    must not be presented as an FFmpeg problem.  Require either the executable
    name as the exception filename, or an explicit WinError/not-found message
    that names one of the two tools.
    """
    detail = str(error).casefold()
    filename = Path(str(getattr(error, "filename", "") or "")).name.casefold()
    if filename in {"ffmpeg", "ffmpeg.exe", "ffprobe", "ffprobe.exe"}:
        return True
    mentions_tool = "ffmpeg" in detail or "ffprobe" in detail
    if not mentions_tool:
        return False
    return any(
        marker in detail
        for marker in (
            "[winerror 2]",
            "system cannot find",
            "系统找不到指定的文件",
            "not found",
            "找不到",
        )
    )


def _friendly_child_error(error: Exception) -> str:
    detail = str(error).strip()
    filename = Path(str(getattr(error, "filename", "") or "")).name.casefold()
    if isinstance(error, FileNotFoundError) and filename in {"ffmpeg", "ffmpeg.exe", "ffprobe", "ffprobe.exe"}:
        return (
            "找不到 FFmpeg / FFprobe。请下载不带 lite 的完整 MAW；"
            "或安装 FFmpeg，并确保 ffmpeg 与 ffprobe 均可用。"
        )
    return detail or error.__class__.__name__


def _startup_error_log_path() -> Path:
    """Return the shared MAW startup diagnostics path."""
    return default_log_directory() / "launcher-startup.log"


def _startup_error_fallback_log_path() -> Path:
    """Return the shared MAW startup diagnostics path."""
    return default_log_directory() / "launcher-startup.log"


def _write_startup_error_log(error: Exception, *, context: object = None) -> Path | None:
    try:
        return _write_startup_error_log_unchecked(error, context=context)
    except Exception:  # Diagnostics must not replace the original startup error.
        return None


def _write_startup_error_log_unchecked(error: Exception, *, context: object = None) -> Path | None:
    from maw.local_log import redact_sensitive_text

    content = redact_sensitive_text(
        context_label(error_context(context)) + "\n\n"
        + "".join(traceback.format_exception(type(error), error, error.__traceback__))
    )
    paths = [_startup_error_log_path()]
    fallback = _startup_error_fallback_log_path()
    if fallback not in paths:
        paths.append(fallback)
    for path in paths:
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(content, encoding="utf-8", errors="replace", newline="\n")
        except OSError:
            continue
        return path
    return None


def _startup_error_message(error: Exception, log_path: Path | None = None, *, context: object = None) -> str:
    detail = str(error).strip()
    if _has_python_runtime_error(error):
        message = (
            "MAW 的 Python 运行组件无法加载，可能被 Windows 阻止。\n\n"
            "请按以下步骤处理：\n"
            "1. 退出 MAW，并找到最初下载的 MAW ZIP 压缩包。\n"
            "2. 右键 ZIP → 属性 → 勾选“解除锁定”→ 应用。\n"
            "3. 将已解除锁定的 ZIP 完整解压到新目录。\n"
            "4. 保留启动程序、_internal 和 bootstrap 在同一目录中。\n\n"
            "若仍无法启动，请查看诊断日志和发布包内的 docs/FAQ-常见问题.txt。"
        )
    else:
        summary = detail or error.__class__.__name__
        message = f"MAW 启动失败：{summary}\n\n请查看发布包内的 docs/FAQ-常见问题.txt。"
    if log_path is not None:
        message += f"\n\n诊断日志：{log_path}"
    message += "\n\n" + _startup_context_text(context)
    return message


def _show_startup_error(error: Exception, log_path: Path | None = None, *, context: object = None) -> None:
    message = _startup_error_message(error, log_path, context=context)
    if sys.platform == "win32":
        try:
            import ctypes

            ctypes.windll.user32.MessageBoxW(None, message, "MAW 启动失败", 0x10)
            return
        except (AttributeError, OSError):
            pass
    print(message, file=sys.stderr)


def _is_gui_debug_invocation(argv: Sequence[str]) -> bool:
    if not argv or not any(argument in _GUI_DEBUG_FLAGS for argument in argv):
        return False
    expects_port = False
    for argument in argv:
        if expects_port:
            expects_port = False
            continue
        if argument == "--port" or argument.startswith("--port="):
            expects_port = argument == "--port"
            continue
        if argument not in _GUI_DEBUG_FLAGS:
            return False
    return not expects_port


def _run_internal_transcribe(argv: Sequence[str]) -> int:
    import maw.asr.qwen

    old_argv = sys.argv[:]
    try:
        sys.argv = ["maw.asr.qwen", *argv]
        result = maw.asr.qwen.main()
    finally:
        sys.argv = old_argv
    return 0 if result is None else int(result)


def _run_internal_transcribe_soniox(argv: Sequence[str]) -> int:
    import maw.asr.soniox

    old_argv = sys.argv[:]
    try:
        sys.argv = ["maw.asr.soniox", *argv]
        result = maw.asr.soniox.main()
    finally:
        sys.argv = old_argv
    return 0 if result is None else int(result)


def _run_internal_transcribe_doubao(argv: Sequence[str]) -> int:
    import maw.asr.doubao

    old_argv = sys.argv[:]
    try:
        sys.argv = ["maw.asr.doubao", *argv]
        result = maw.asr.doubao.main()
    finally:
        sys.argv = old_argv
    return 0 if result is None else int(result)


def _run_internal_transcribe_local(argv: Sequence[str]) -> int:
    import maw.asr.local

    old_argv = sys.argv[:]
    try:
        sys.argv = ["maw.asr.local", *argv]
        result = maw.asr.local.main()
    finally:
        sys.argv = old_argv
    return 0 if result is None else int(result)


def _run_internal_transcribe_bcut(argv: Sequence[str]) -> int:
    import maw.asr.bcut

    old_argv = sys.argv[:]
    try:
        sys.argv = ["maw.asr.bcut", *argv]
        result = maw.asr.bcut.main()
    finally:
        sys.argv = old_argv
    return 0 if result is None else int(result)


def _run_internal_transcribe_tencent(argv: Sequence[str]) -> int:
    import maw.asr.tencent

    old_argv = sys.argv[:]
    try:
        sys.argv = ["maw.asr.tencent", *argv]
        result = maw.asr.tencent.main()
    finally:
        sys.argv = old_argv
    return 0 if result is None else int(result)


def _run_internal_transcribe_openai(argv: Sequence[str]) -> int:
    import maw.asr.openai

    old_argv = sys.argv[:]
    try:
        sys.argv = ["maw.asr.openai", *argv]
        result = maw.asr.openai.main()
    finally:
        sys.argv = old_argv
    return 0 if result is None else int(result)


def _run_internal_transcribe_moss(argv: Sequence[str]) -> int:
    import maw.asr.moss

    old_argv = sys.argv[:]
    try:
        sys.argv = ["maw.asr.moss", *argv]
        result = maw.asr.moss.main()
    finally:
        sys.argv = old_argv
    return 0 if result is None else int(result)


def _run_internal_serve(
    argv: Sequence[str], *, protocol_uri: str | None = None, protocol_launch_lock: BinaryIO | None = None,
    window_runner: Callable[[ThreadingHTTPServer, str], None] | None = None,
) -> int:
    server_dir = Path(__file__).resolve().parent / "server-editor"
    if str(server_dir) not in sys.path:
        sys.path.insert(0, str(server_dir))
    serve = importlib.import_module("serve")

    old_argv = sys.argv[:]
    try:
        sys.argv = ["serve.py", *argv]
        if protocol_launch_lock is not None:
            result = serve.main(protocol_uri=protocol_uri, protocol_launch_lock=protocol_launch_lock)
        else:
            result = serve.main(window_runner=window_runner) if window_runner is not None else serve.main()
    finally:
        sys.argv = old_argv
    return 0 if result is None else int(result)


def _run_internal_alignment_serve(argv: Sequence[str]) -> int:
    server_path = Path(__file__).resolve().parent / "server-align" / "serve.py"
    spec = importlib.util.spec_from_file_location("_maw_alignment_server", server_path)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"无法加载口播对齐 Server：{server_path}")
    serve = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = serve
    spec.loader.exec_module(serve)

    old_argv = sys.argv[:]
    try:
        sys.argv = ["serve.py", *argv]
        result = serve.main()
    finally:
        sys.argv = old_argv
    return 0 if result is None else int(result)


if __name__ == "__main__":
    raise SystemExit(run_entrypoint())
