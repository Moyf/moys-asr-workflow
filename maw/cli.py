# pyright: reportAny=false, reportMissingImports=false, reportUnknownArgumentType=false, reportUnknownMemberType=false

from __future__ import annotations

import argparse
import ctypes
import io
import json
import os
import sys
from collections.abc import Iterator, Sequence
from contextlib import contextmanager
from http.client import HTTPConnection, HTTPException
from pathlib import Path

from maw.app_paths import DEFAULT_EDITOR_PORT, EDITOR_SERVICE, EDITOR_SHUTDOWN_ROUTE
from maw.editor_entry_policy import RETIREMENT_MESSAGE, standalone_editor_supported
from maw.console import configure_utf8_stdio
from maw.gui_config import DEFAULT_MODEL_ID
from maw.gui_platform import asset_path
from maw.gui_workflow import (
    _child_environment,
    default_srt_path,
    render_editor_html,
)


DEFAULT_SERVER_PORT = DEFAULT_EDITOR_PORT
_WINDOWS_STD_INPUT = -10
_WINDOWS_STD_OUTPUT = -11
_WINDOWS_STD_ERROR = -12
_INVALID_HANDLE_VALUE = -1


def _port_value(value: str) -> int:
    try:
        port = int(value)
    except ValueError as error:
        raise argparse.ArgumentTypeError("端口必须是 1 到 65535 之间的整数") from error
    if not 1 <= port <= 65535:
        raise argparse.ArgumentTypeError("端口必须是 1 到 65535 之间的整数")
    return port


def build_parser(prog: str | None = None) -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog=prog or Path(sys.argv[0]).name,
        description="MAW 命令行：转写媒体、烧录字幕、打开字幕对比、处理字幕文件，或管理本机字幕编辑器 Server。",
        epilog=(
            "示例:\n"
            "  %(prog)s -i \"clip.mp3\" -o \"clip.srt\" \"clip.mosp\"\n"
            "  %(prog)s --provider soniox -i \"clip.mp4\" -o \"clip.srt\"\n"
            "  %(prog)s --burn \"clip.srt\" -i \"clip.mp4\" --encoder amf\n"
            "  %(prog)s --compare \"before.mosp\" \"after.srt\"\n"
            "  %(prog)s --inspect-subtitles \"clip.srt\"\n"
            "  %(prog)s --shift-subtitles \"clip.srt\" --offset-ms -250 -o \"shifted.srt\"\n"
            "  %(prog)s --upgrade-project \"old.mosp\" -o \"converted.mosp\"\n"
            "  %(prog)s --server 8350\n"
            "  %(prog)s --mcp --port 8350\n"
            "  %(prog)s --stop-server 8350\n"
            "\n"
            "API Key 仍从环境变量或 MAW 本机 .env 读取，不要把密钥写进命令行。"
        ),
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )

    server_group = parser.add_mutually_exclusive_group()
    server_group.add_argument(
        "--mcp", action="store_true",
        help="通过标准输入输出提供 MCP 工具，连接已启用外部 AI 配对的本机编辑器",
    )
    server_group.add_argument(
        "--server",
        nargs="?",
        const="",
        metavar="PORT",
        help="启动本机 Server；可写 --server 8350，省略端口时使用 8350",
    )
    server_group.add_argument(
        "--stop-server",
        nargs="?",
        const="",
        metavar="PORT",
        help="停止指定端口上的 MAW Server；省略端口时使用 8350",
    )
    server_group.add_argument(
        "--burn",
        metavar="SUBTITLE",
        help="把 SRT/ASS/SSA 或 .mosp/.json 字幕烧录进 -i 视频，输出 <原名>.压字幕.mp4",
    )
    server_group.add_argument(
        "--compare",
        nargs="+",
        metavar="SUBTITLE",
        help="将最多 10 份 .mosp/.srt/.json 直接载入同一个转写对比窗口",
    )
    server_group.add_argument("--inspect-subtitles", metavar="FILE", help="验证 SRT 或 MOSP/JSON，输出只读 JSON 摘要")
    server_group.add_argument("--shift-subtitles", metavar="FILE", help="整份 SRT 或 v2 MOSP 字幕平移；保留原文件")
    server_group.add_argument("--upgrade-project", metavar="FILE", help="将旧 MOSP/JSON 显式转换为 v2；保留原文件")
    parser.add_argument("--offset-ms", type=int, help="仅用于字幕平移，有符号整数毫秒（正数变晚）")
    parser.add_argument("--dry-run", action="store_true", help="用于字幕平移或工程转换；验证结果，不写文件，不使用 -o")
    parser.add_argument(
        "--encoder",
        choices=("auto", "cpu", "nvenc", "amf", "qsv"),
        help="烧录视频编码器（仅 --burn；默认 auto，硬件失败自动回退 CPU）",
    )
    parser.add_argument("--port", type=_port_value, help="--server、--stop-server 或 --mcp 使用的编辑器端口（默认 8350）")
    parser.add_argument("server_project", nargs="?", metavar="PROJECT",
                        help="Server 启动时打开的 .mosp/.json 工程。单独传入媒体文件路径可打开启动器转写页，等待手动开始。")
    parser.add_argument("--media", dest="server_media", help="Server 工程的媒体路径覆盖")
    parser.add_argument("-s", "--stickers", help="表情包目录（Server 或工程 HTML 使用）")
    parser.add_argument("--no-open", action="store_true", help="只启动 Server，不打开 MAWE 桌面窗口")
    parser.add_argument("--no-waveform", action="store_true", help="Server 启动时跳过波形预计算")
    parser.add_argument("--waveform-peaks-per-second", type=int, help="Server 波形峰值密度")

    parser.add_argument("-i", "--input", help="要转写的音频或视频路径")
    parser.add_argument("--align-script", metavar="SCRIPT", help="文稿 + 媒体直接生成 .mosp 与 SRT，跳过 ASR（Qwen ForcedAligner）")
    parser.add_argument("--alignment-check", action="store_true", help="只检查文稿、音轨与分块，输出 JSON；不加载模型、不写字幕")
    parser.add_argument("--alignment-model-path", help="已有 Qwen ForcedAligner 模型目录")
    parser.add_argument("--alignment-output-directory", help="文稿对齐输出目录（默认文稿所在目录；不会覆盖已有文件）")
    parser.add_argument("--alignment-device", choices=("auto", "cpu", "cuda", "mps"), default="auto")
    parser.add_argument("--alignment-audio-track", type=int, help="文稿对齐使用的零基声音轨道（默认容器默认轨）")
    parser.add_argument("--alignment-silence-db", type=float, default=-35.0)
    parser.add_argument("--alignment-silence-ms", type=int, default=500)
    parser.add_argument("--alignment-anchors", help="长录音人工锚点 JSON（按非空文稿行指定毫秒范围）")
    parser.add_argument(
        "-o",
        "--output",
        dest="outputs",
        nargs="+",
        metavar="OUTPUT",
        help="输出路径：第一个是 SRT，第二个可选路径是 .mosp；省略时按输入自动命名",
    )
    parser.add_argument("--mosp", dest="mosp_output", help="单独指定 .mosp 工程输出路径（等价于 -o SRT MOSP 的第二个路径）")
    parser.add_argument(
        "--provider",
        choices=("qwen", "soniox", "doubao", "tencent", "openai", "bcut", "moss"),
        default="qwen",
        help="ASR 供应商（默认 qwen；openai 为 OpenAI 兼容接口）",
    )
    parser.add_argument("--model", help="覆盖当前供应商的 ASR 模型")
    parser.add_argument("--base-url", help="OpenAI 兼容 ASR Base URL（仅适用于 --provider openai；默认读取 .env）")
    parser.add_argument("--max-len", type=int, help="每条字幕最大字数")
    parser.add_argument("--min-len", type=int, help="句号间最短字数")
    parser.add_argument("--max-words", type=int, help="英文每条字幕最大单词数")
    parser.add_argument("--min-words", type=int, help="英文短句合并阈值（单词数）")
    parser.add_argument("--language", help="语言提示；Soniox 可写逗号分隔的多个语言")
    parser.add_argument("--keep-punct", action="store_true", help="保留字幕末尾的逗号和句号")
    parser.add_argument("--strip-tail-punct", help="句尾剥除的标点集合；传空串禁用剥除")
    parser.add_argument("--extra-strong-punct", help="断句符号清单（逐字符）；留空禁用标点断句")
    parser.add_argument("--gap-split", type=int, help="静音切句阈值（毫秒）")
    parser.add_argument("--speaker", action="store_true", help="开启说话人分离")
    parser.add_argument("--speaker-colors", action="store_true", help="开启说话人分离并按独立身份着色；超过五人自动扩展为九色")
    parser.add_argument("-ll", "--length-limit", help="只处理媒体前 N 时长，例如 2m、20s、1h")
    parser.add_argument("--json", dest="json_output", action="store_true", help="兼容旧 CLI；MAW CLI 默认总是生成 .mosp")
    parser.add_argument("--with-waveform", action="store_true", help="在媒体旁生成外置 .quapeaks 波形缓存（不再写进工程文件；GUI 转写默认开启）")
    parser.add_argument(
        "--with-spectral",
        action="store_true",
        help="在 .ReaPeaks 波形缓存中额外生成频谱数据（需要 --with-waveform）",
    )
    html_group = parser.add_mutually_exclusive_group()
    html_group.add_argument("--html", action="store_true", help="仅 1.x：额外生成便携 .edit.html；2.0 起退役，请用 --server")
    html_group.add_argument("--no-html", dest="no_html", action="store_true", help="兼容旧 CLI；默认行为就是不生成 HTML")
    parser.add_argument("--debug", action="store_true", help="输出 API 调试信息")

    parser.add_argument("--region", help="Qwen 地域，例如 beijing 或 singapore")
    parser.add_argument("--workspace-id", help="Qwen Workspace ID；也可放在 .env")
    parser.add_argument("--file-url", help="Qwen 已上传文件的公网/OSS URL")
    parser.add_argument("--vocabulary-id", help="Qwen 预编译词表 ID")
    parser.add_argument("--hotword", action="append", help="Qwen/豆包 即时热词；可重复传入")
    parser.add_argument("--hotword-file", help="Qwen 即时热词 UTF-8 文本文件")
    parser.add_argument("--hotword-weight", help="Qwen 即时热词权重（1-5 或 50）")
    parser.add_argument("--context", help="Qwen-Audio context，最多 400 字符")
    parser.add_argument("--context-file", help="从 UTF-8 文件读取 Qwen-Audio context")
    parser.add_argument(
        "--keep-dialect", action="store_true",
        help="Qwen 保留方言表达，不转写为普通话（仅 qwen-audio-3.1-asr-flash-filetrans）",
    )
    parser.add_argument(
        "--soniox-context-json",
        help="Soniox context JSON（general/text/terms/translation_terms，约 10000 字符以内）",
    )
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    prepare_cli_stdio()
    parser = build_parser()
    args = parser.parse_args(argv)
    if args.mcp:
        raw = list(sys.argv[1:] if argv is None else argv)
        options = [arg for arg in raw if arg != "--mcp"]
        port_only = ((len(options) == 2 and options[0] == "--port")
                     or (len(options) == 1 and options[0].startswith("--port=")))
        if raw.count("--mcp") != 1 or (options and not port_only):
            parser.error("--mcp 只能与 --port 一起使用")
        from maw.mcp_stdio import serve

        stdin = sys.stdin
        if stdin is None and os.name == "nt":
            stdin = _windows_stream(_WINDOWS_STD_INPUT)
        reader, writer = getattr(stdin, "buffer", None), getattr(sys.stdout, "buffer", None)
        if reader is None or writer is None:
            return 1
        return serve(args.port or DEFAULT_SERVER_PORT, reader, writer)
    if args.html and not standalone_editor_supported():
        parser.error(RETIREMENT_MESSAGE)
    if args.html:
        print("[deprecated] " + RETIREMENT_MESSAGE, file=sys.stderr)
    if args.alignment_check and not args.align_script:
        parser.error("--alignment-check 需要 --align-script")
    for path in (args.inspect_subtitles, args.shift_subtitles, args.upgrade_project):
        if path is not None:
            if not path.strip():
                parser.error("字幕或工程文件路径不能为空")
            return _run_subtitle_file(parser, args)
    if args.offset_ms is not None or args.dry_run:
        parser.error("--dry-run 仅用于字幕平移或工程转换；--offset-ms 仅用于字幕平移")
    if args.compare:
        return _run_compare(parser, args)
    if args.burn:
        return _run_burn(parser, args)
    if args.align_script:
        return _run_script_alignment(parser, args)
    if args.server is not None:
        return _run_server(parser, args)
    if args.stop_server is not None:
        return _run_stop_server(parser, args)
    return _run_transcription(parser, args)


def _run_subtitle_file(parser: argparse.ArgumentParser, args: argparse.Namespace) -> int:
    from maw.cli_subtitles import MAX_TIME, run_subtitle_file

    allowed = {"inspect_subtitles"}
    if args.shift_subtitles:
        allowed = {"shift_subtitles", "offset_ms", "outputs", "dry_run"}
    if args.upgrade_project:
        allowed = {"upgrade_project", "outputs", "dry_run"}
    if any(name not in allowed and value != parser.get_default(name) for name, value in vars(args).items()):
        parser.error("本地字幕文件命令不能与转写、对齐、烧录、Server 或其他参数混用")
    if args.shift_subtitles:
        if args.offset_ms is None or abs(args.offset_ms) > MAX_TIME:
            parser.error("--shift-subtitles 需要可精确表示的整数 --offset-ms")
    if args.shift_subtitles or args.upgrade_project:
        if args.dry_run and args.outputs:
            parser.error("--dry-run 不支持 -o")
        if not args.dry_run and (not args.outputs or len(args.outputs) != 1):
            parser.error("需要一个 -o 输出文件，或使用 --dry-run")
    try:
        result = run_subtitle_file(
            Path(args.inspect_subtitles or args.shift_subtitles or args.upgrade_project),
            offset_ms=args.offset_ms,
            output=Path(args.outputs[0]) if args.outputs else None,
            upgrade=bool(args.upgrade_project),
        )
    except OverflowError:
        print("处理字幕文件失败：输入有超出可表示范围的数字", file=sys.stderr)
        return 1
    except (ValueError, OSError) as error:
        print(f"处理字幕文件失败：{error}", file=sys.stderr)
        return 1
    print(json.dumps(result, ensure_ascii=False))
    return 0


def _run_compare(parser: argparse.ArgumentParser, args: argparse.Namespace) -> int:
    if any(
        name != "compare" and value != parser.get_default(name)
        for name, value in vars(args).items()
    ):
        parser.error("--compare 不支持与其他转写或 Server 参数混用")
    from maw.tool_windows import open_comparison_window, transcript_compare_payload

    try:
        paths = list(dict.fromkeys(Path(value).expanduser().absolute() for value in args.compare))
        payload = transcript_compare_payload(paths)
        if payload["warning"]:
            print(payload["warning"], file=sys.stderr)
        if not payload["files"]:
            print("没有可对比的字幕文件。", file=sys.stderr)
            return 1
        import webview

        page = asset_path("tools/compare.html")
        try:
            open_comparison_window(page.parent.parent, page=page, title="MAW 转写对比", payload=payload)
            webview.start()
        except webview.WebViewException as error:
            raise RuntimeError(str(error)) from error
    except (ImportError, OSError, RuntimeError, ValueError) as error:
        print(f"打开转写对比失败：{error}", file=sys.stderr)
        return 1
    return 0


def _run_script_alignment(parser: argparse.ArgumentParser, args: argparse.Namespace) -> int:
    if not args.input:
        parser.error("文稿对齐必须提供 -i/--input 媒体")
    allowed = {
        "align_script", "input", "language", "alignment_model_path",
        "alignment_output_directory", "alignment_device", "alignment_audio_track",
        "alignment_silence_db", "alignment_silence_ms", "alignment_anchors",
        "alignment_check",
    }
    unsupported = [
        name for name, value in vars(args).items()
        if name not in allowed and value != parser.get_default(name)
    ]
    if unsupported:
        parser.error("--align-script 不支持其他转写 / Server 参数；请使用 --alignment-* 参数配置文稿对齐")
    from maw.alignment_models import QWEN_FORCED_ALIGNER_MODEL_ID
    from maw.ffmpeg import resolve_ffmpeg_tools
    from maw.gui_config import DEFAULT_ENV_PATH, load_env
    from maw.local_runtime import managed_runtime_status, run_timestamp_alignment_in_runtime
    from maw.script_timestamp_alignment import ScriptAlignmentRequest, check_script_alignment, run_script_alignment

    options = {
        "script_path": Path(args.align_script), "media_path": Path(args.input),
        "model_path": Path(args.alignment_model_path) if args.alignment_model_path else None,
        "output_directory": Path(args.alignment_output_directory) if args.alignment_output_directory else None,
        "language": args.language or "zh", "device": args.alignment_device,
        "audio_track": args.alignment_audio_track,
        "silence_db": args.alignment_silence_db, "silence_ms": args.alignment_silence_ms,
        "anchors_path": Path(args.alignment_anchors) if args.alignment_anchors else None,
    }
    try:
        configured_ffmpeg = os.environ.get("FFMPEG_PATH") or load_env(DEFAULT_ENV_PATH).get("FFMPEG_PATH", "")
        tools = resolve_ffmpeg_tools(configured_ffmpeg or None)
        if args.alignment_check:
            report = check_script_alignment(ScriptAlignmentRequest(**options), ffmpeg_path=tools.ffmpeg, ffprobe_path=tools.ffprobe)
            print(json.dumps(report.to_payload(), ensure_ascii=False, indent=2))
            return 0
        if managed_runtime_status().ready:
            result = run_timestamp_alignment_in_runtime(
                model_id=QWEN_FORCED_ALIGNER_MODEL_ID, on_event=print, ffmpeg_path=configured_ffmpeg or None, **options,
            )
            artifact = result["artifact"]
            warnings = artifact.get("warnings", [])
            project_path, srt_path = artifact["projectPath"], artifact["srtPath"]
            report_payload = result["report"]
        else:
            artifact, report = run_script_alignment(ScriptAlignmentRequest(**options), ffmpeg_path=tools.ffmpeg, ffprobe_path=tools.ffprobe)
            warnings = report.warnings
            project_path, srt_path = artifact.project_path, artifact.srt_path
            report_payload = report.to_payload()
        print(f"MOSP: {project_path}\nSRT: {srt_path}")
        print("REPORT: " + json.dumps(report_payload, ensure_ascii=False))
        for warning in warnings:
            print(f"WARNING: {warning}", file=sys.stderr)
        return 0
    except (OSError, ValueError, RuntimeError) as error:
        print(f"文稿对齐失败：{error}", file=sys.stderr)
        return 1


def _run_burn(parser: argparse.ArgumentParser, args: argparse.Namespace) -> int:
    if not args.input:
        parser.error("烧录必须提供 -i/--input 视频")
    allowed = {"burn", "input", "encoder"}
    unsupported = [
        name for name, value in vars(args).items()
        if name not in allowed and value != parser.get_default(name)
    ]
    if unsupported:
        parser.error("--burn 不支持转写 / Server 参数；视频编码器用 --encoder 指定")
    from maw.ffmpeg import resolve_ffmpeg_tool
    from maw.postprocess_ffmpeg import BurnSubtitleRequest, run_burn_subtitles

    ffmpeg_path = resolve_ffmpeg_tool("ffmpeg")
    ffprobe_path = resolve_ffmpeg_tool("ffprobe", configured_path=ffmpeg_path)
    try:
        result = run_burn_subtitles(
            BurnSubtitleRequest(
                media_path=Path(args.input),
                subtitle_path=Path(args.burn),
                video_encoder=args.encoder or "auto",
            ),
            ffmpeg_path=ffmpeg_path,
            ffprobe_path=ffprobe_path,
        )
    except (OSError, ValueError, RuntimeError) as error:
        print(f"烧录失败：{error}", file=sys.stderr)
        return 1
    print(f"视频已烧录字幕: {result.media_path}")
    print(f"编码器: {result.video_encoder}")
    for warning in result.warnings:
        print(f"WARNING: {warning}", file=sys.stderr)
    return 0


def prepare_cli_stdio() -> None:
    """Make help/errors usable when the GUI PyInstaller bootloader has no streams."""
    if sys.stdout is not None and sys.stderr is not None:
        configure_utf8_stdio()
        return
    if os.name == "nt":
        if sys.stdout is None:
            sys.stdout = _windows_stream(_WINDOWS_STD_OUTPUT)
        if sys.stderr is None:
            sys.stderr = _windows_stream(_WINDOWS_STD_ERROR)
        if sys.stdout is None or sys.stderr is None:
            _attach_parent_console()
            if sys.stdout is None:
                sys.stdout = _open_console_stream()
            if sys.stderr is None:
                sys.stderr = _open_console_stream()
    if sys.stdout is None:
        sys.stdout = open(os.devnull, "w", encoding="utf-8", errors="replace")
    if sys.stderr is None:
        sys.stderr = sys.stdout
    configure_utf8_stdio()


def _windows_stream(handle_number: int) -> io.TextIOBase | None:
    try:
        import msvcrt

        handle = ctypes.windll.kernel32.GetStdHandle(handle_number)
        if handle in (0, _INVALID_HANDLE_VALUE):
            return None
        reading = handle_number == _WINDOWS_STD_INPUT
        fd = msvcrt.open_osfhandle(handle, (os.O_RDONLY if reading else os.O_WRONLY) | os.O_BINARY)
        return os.fdopen(fd, "r" if reading else "w", encoding="utf-8", errors="replace", buffering=1, closefd=False)
    except (AttributeError, OSError, ValueError):
        return None


def _attach_parent_console() -> None:
    try:
        ctypes.windll.kernel32.AttachConsole(-1)
    except (AttributeError, OSError):
        return


def _open_console_stream() -> io.TextIOBase | None:
    try:
        return open("CONOUT$", "w", encoding="utf-8", errors="replace")
    except OSError:
        return None


def _run_transcription(parser: argparse.ArgumentParser, args: argparse.Namespace) -> int:
    if not args.input:
        parser.error("转写必须提供 -i/--input；启动 Server 请使用 --server")
    if args.encoder:
        parser.error("--encoder 仅适用于 --burn")
    if args.port is not None or args.server_project or args.server_media or args.no_open or args.no_waveform or args.waveform_peaks_per_second is not None:
        parser.error("转写不支持 --port、Server 工程和 Server 专用参数")
    if args.outputs and len(args.outputs) > 2:
        parser.error("-o/--output 最多接受两个路径：SRT 和 MOSP")
    if args.outputs and args.mosp_output:
        parser.error("请在 -o/--output 的第二个路径和 --mosp 中选择一个工程输出路径")
    if args.with_spectral and not args.with_waveform:
        parser.error("--with-spectral 需要同时指定 --with-waveform")
    if args.base_url and args.provider != "openai":
        parser.error("--base-url 仅适用于 --provider openai")
    if args.provider == "openai" and (
        any(
            value is not None
            for value in (
                args.region,
                args.workspace_id,
                args.file_url,
                args.vocabulary_id,
                args.hotword_file,
                args.hotword_weight,
            args.context,
            args.context_file,
            args.soniox_context_json,
        )
        )
        or args.hotword
        or args.keep_dialect
        or args.speaker
        or args.speaker_colors
    ):
        parser.error("--provider openai 仅支持 --base-url、--model、--language 和通用字幕参数")
    if args.provider == "soniox" and (
        any(
            value is not None
            for value in (
                args.region,
                args.workspace_id,
                args.file_url,
                args.vocabulary_id,
                args.hotword_file,
                args.hotword_weight,
                args.context,
                args.context_file,
            )
        )
        or args.hotword
        or args.keep_dialect
    ):
        parser.error("--provider soniox 不支持 Qwen 专用的地域、词表、热词、context 或 file-url 参数")
    if args.provider == "doubao" and (
        any(
            value is not None for value in (
                args.region, args.workspace_id, args.file_url, args.vocabulary_id,
                args.hotword_file, args.hotword_weight, args.context,
                args.context_file, args.soniox_context_json,
            )
        )
        or args.keep_dialect
    ):
        parser.error("--provider doubao 仅支持 --model、--language、--hotword 和通用字幕参数")
    if args.provider == "tencent" and (
        any(
            value is not None for value in (
                args.region, args.workspace_id, args.vocabulary_id, args.hotword_file,
                args.hotword_weight, args.context, args.context_file, args.soniox_context_json,
            )
        )
        or args.hotword
        or args.keep_dialect
    ):
        parser.error("--provider tencent 仅支持 --file-url、--model、--language 和通用字幕参数")
    if args.provider == "moss" and (
        any(
            value is not None for value in (
                args.region, args.workspace_id, args.file_url, args.vocabulary_id,
                args.hotword_file, args.hotword_weight, args.context,
                args.context_file, args.soniox_context_json, args.language,
            )
        )
        or args.keep_dialect
    ):
        parser.error(
            "--provider moss 仅支持 --model、--hotword、--speaker-colors 和通用字幕参数；"
            "MOSS 自动识别语言，不支持指定语言"
        )
    if args.provider == "bcut" and (
        any(
            value is not None
            for value in (
                args.region,
                args.workspace_id,
                args.file_url,
                args.vocabulary_id,
                args.hotword_file,
                args.hotword_weight,
                args.context,
                args.context_file,
                args.model,
                args.language,
            )
        )
        or args.hotword
        or args.keep_dialect
        or args.speaker
        or args.speaker_colors
        ):
        parser.error("--provider bcut 不支持语言、模型、说话人、地域、词表、热词、context 或 file-url 参数")
    if args.provider == "qwen" and args.soniox_context_json is not None:
        parser.error("--soniox-context-json 仅适用于 --provider soniox")

    input_path = Path(args.input).expanduser()
    if args.outputs:
        srt_path = Path(args.outputs[0]).expanduser().resolve()
        mosp_path = Path(args.outputs[1]).expanduser().resolve() if len(args.outputs) == 2 else None
    else:
        srt_path = default_srt_path(
            input_path,
            provider=args.provider,
            model=args.model or DEFAULT_MODEL_ID,
        ).resolve()
        mosp_path = None
    if args.mosp_output:
        mosp_path = Path(args.mosp_output).expanduser().resolve()
    srt_path.parent.mkdir(parents=True, exist_ok=True)
    expected_mosp = srt_path.with_suffix(".mosp")
    final_mosp = mosp_path or expected_mosp
    final_mosp.parent.mkdir(parents=True, exist_ok=True)

    generator_args = _generator_args(args, input_path, srt_path)
    with _runtime_environment(args.workspace_id):
        result = _invoke_generator(args.provider, generator_args)
    if result != 0:
        return result
    if not srt_path.is_file() or not expected_mosp.is_file():
        print("转写返回成功，但没有生成预期的 SRT/.mosp 文件", file=sys.stderr)
        return 1
    if final_mosp != expected_mosp:
        expected_mosp.replace(final_mosp)
    if args.html:
        html_path = srt_path.with_suffix(".edit.html")
        try:
            rendered_html = render_editor_html(final_mosp, input_path, html_path)
        except Exception as error:  # HTML was explicitly requested; report a failing artifact.
            print(f"便携 HTML 生成失败：{error}", file=sys.stderr)
            return 1
        if rendered_html is None or not html_path.is_file():
            print("便携 HTML 生成失败：没有生成预期的 .edit.html 文件", file=sys.stderr)
            return 1
    print(f"SRT: {srt_path}")
    print(f"MOSP: {final_mosp}")
    if args.html:
        print(f"HTML: {html_path}")
    return 0


def _generator_args(args: argparse.Namespace, input_path: Path, srt_path: Path) -> list[str]:
    # Render the optional HTML in this process so frozen MAW can use the
    # bundled editor module and web assets without requiring edit.py on disk.
    result = [str(input_path), "--output", str(srt_path), "--json", "--no-html"]
    if args.max_len is not None:
        result.extend(["--max-len", str(args.max_len)])
    if args.min_len is not None:
        result.extend(["--min-len", str(args.min_len)])
    if args.max_words is not None:
        result.extend(["--max-words", str(args.max_words)])
    if args.min_words is not None:
        result.extend(["--min-words", str(args.min_words)])
    for flag, value in (
        ("--language", args.language),
        ("--base-url", args.base_url if args.provider == "openai" else None),
        ("--gap-split", args.gap_split),
        ("--length-limit", args.length_limit),
        ("--model", args.model),
        ("--stickers", args.stickers),
        ("--region", args.region),
        ("--file-url", args.file_url),
        ("--vocabulary-id", args.vocabulary_id),
        ("--hotword-file", args.hotword_file),
        ("--hotword-weight", args.hotword_weight),
        ("--context", args.context),
        ("--context-file", args.context_file),
        ("--context-json", args.soniox_context_json),
    ):
        if value is not None and value != "":
            result.extend([flag, str(value)])
    if args.extra_strong_punct is not None:
        result.append(f"--extra-strong-punct={args.extra_strong_punct}")
    if args.strip_tail_punct == "":
        result.append("--strip-tail-punct=")
    elif args.strip_tail_punct is not None:
        result.extend(["--strip-tail-punct", args.strip_tail_punct])
    if args.keep_punct:
        result.append("--keep-punct")
    if args.keep_dialect:
        result.append("--keep-dialect")
    if args.speaker:
        result.append("--speaker")
    if args.speaker_colors:
        result.append("--speaker-colors")
    if args.with_waveform:
        result.append("--with-waveform")
    if args.with_spectral:
        result.append("--with-spectral")
    if args.debug:
        result.append("--debug")
    for hotword in args.hotword or []:
        result.extend(["--hotword", hotword])
    return result


def _invoke_generator(provider: str, argv: Sequence[str]) -> int:
    if provider == "soniox":
        import maw.asr.soniox as generator

        script_name = "maw.asr.soniox"
    elif provider == "doubao":
        import maw.asr.doubao as generator

        script_name = "maw.asr.doubao"
    elif provider == "bcut":
        import maw.asr.bcut as generator

        script_name = "maw.asr.bcut"
    elif provider == "tencent":
        import maw.asr.tencent as generator

        script_name = "maw.asr.tencent"
    elif provider == "openai":
        import maw.asr.openai as generator

        script_name = "maw.asr.openai"
    elif provider == "moss":
        import maw.asr.moss as generator

        script_name = "maw.asr.moss"
    else:
        import maw.asr.qwen as generator

        script_name = "maw.asr.qwen"
    old_argv = sys.argv[:]
    try:
        sys.argv = [script_name, *argv]
        result = generator.main()
    finally:
        sys.argv = old_argv
    return 0 if result is None else int(result)


def _run_server(parser: argparse.ArgumentParser, args: argparse.Namespace) -> int:
    port, project = _resolve_server_target(parser, args.server, args.port, args.server_project)
    if any(
        (
            args.input,
            args.outputs,
            args.mosp_output,
            args.provider != "qwen",
            args.model,
            args.max_len is not None,
            args.min_len is not None,
            args.max_words is not None,
            args.min_words is not None,
            args.language,
            args.keep_punct,
            args.gap_split is not None,
            args.speaker,
            args.speaker_colors,
            args.length_limit,
            args.json_output,
            args.with_waveform,
            args.with_spectral,
            args.html,
            args.no_html,
            args.debug,
            args.base_url,
            args.region,
            args.workspace_id,
            args.file_url,
            args.vocabulary_id,
            args.hotword,
            args.hotword_file,
            args.hotword_weight,
            args.context,
            args.context_file,
            args.soniox_context_json,
            args.keep_dialect,
        )
    ):
        parser.error("转写参数不能与 --server 混用")
    if args.server_media and not project:
        parser.error("--media 需要和 Server 工程路径一起使用")
    server_args: list[str] = []
    if project:
        server_args.append(str(Path(project).expanduser()))
        if args.server_media:
            server_args.extend(["--media", str(Path(args.server_media).expanduser())])
    if args.stickers:
        server_args.extend(["--stickers", args.stickers])
    server_args.extend(["--port", str(port)])
    if args.no_open:
        server_args.append("--no-open")
    if args.no_waveform:
        server_args.append("--no-waveform")
    if args.waveform_peaks_per_second is not None:
        server_args.extend(["--waveform-peaks-per-second", str(args.waveform_peaks_per_second)])
    with _runtime_environment(""):
        return _invoke_server(server_args)


def _resolve_server_target(
    parser: argparse.ArgumentParser,
    target: str,
    explicit_port: int | None,
    project: str | None,
) -> tuple[int, str | None]:
    port = explicit_port or DEFAULT_SERVER_PORT
    if target:
        try:
            port = _port_value(target)
        except argparse.ArgumentTypeError:
            if project:
                parser.error("--server 后只能有一个工程路径；请用 --port 指定端口")
            project = target
    return port, project


def _invoke_server(argv: Sequence[str]) -> int:
    server_dir = asset_path("server-editor")
    if str(server_dir) not in sys.path:
        sys.path.insert(0, str(server_dir))
    import importlib

    server = importlib.import_module("serve")
    old_argv = sys.argv[:]
    try:
        sys.argv = ["serve.py", *argv]
        result = server.main()
    finally:
        sys.argv = old_argv
    return 0 if result is None else int(result)


def _run_stop_server(parser: argparse.ArgumentParser, args: argparse.Namespace) -> int:
    if any(
        (
            args.input,
            args.outputs,
            args.mosp_output,
            args.server_project,
            args.server_media,
            args.stickers,
            args.no_open,
            args.no_waveform,
            args.waveform_peaks_per_second is not None,
            args.provider != "qwen",
            args.model,
            args.max_len is not None,
            args.min_len is not None,
            args.max_words is not None,
            args.min_words is not None,
            args.language,
            args.keep_punct,
            args.gap_split is not None,
            args.speaker,
            args.speaker_colors,
            args.length_limit,
            args.json_output,
            args.with_waveform,
            args.with_spectral,
            args.html,
            args.no_html,
            args.debug,
            args.base_url,
            args.region,
            args.workspace_id,
            args.file_url,
            args.vocabulary_id,
            args.hotword,
            args.hotword_file,
            args.hotword_weight,
            args.context,
            args.context_file,
            args.soniox_context_json,
        )
    ):
        parser.error("转写参数不能与 --stop-server 混用")
    target = args.stop_server
    if target:
        try:
            port = _port_value(target)
        except argparse.ArgumentTypeError:
            parser.error("--stop-server 后只能填写端口号")
        if args.port is not None and args.port != port:
            parser.error("--stop-server 的端口与 --port 不一致")
    else:
        port = args.port or DEFAULT_SERVER_PORT
    if _request_server_shutdown(port):
        print(f"已请求停止 MAW Server：127.0.0.1:{port}")
        return 0
    print(f"没有找到可安全停止的 MAW Server：127.0.0.1:{port}", file=sys.stderr)
    return 1


def _request_server_shutdown(port: int) -> bool:
    # A generic MAW.exe can be 1.x. Check before POST, use a distinct route
    # even if the port changes owners, and never fall back to taskkill.
    for method, route in (("GET", "/api/startup-status"), ("POST", EDITOR_SHUTDOWN_ROUTE)):
        connection = HTTPConnection("127.0.0.1", port, timeout=1.5)
        try:
            connection.request(method, route, headers={"Content-Type": "application/json"})
            response = connection.getresponse()
            if response.status != 200:
                return False
            payload = json.loads(response.read(4096))
            if not isinstance(payload, dict) or payload.get("ok") is not True or payload.get("service") != EDITOR_SERVICE:
                return False
        except (HTTPException, OSError, ValueError):
            return False
        finally:
            connection.close()
    return True


@contextmanager
def _runtime_environment(workspace_id: str) -> Iterator[None]:
    runtime = _child_environment(os.environ, "", provider="")
    keys = ("PATH", "PYTHONUNBUFFERED", "PYTHONUTF8", "PYTHONIOENCODING")
    previous = {key: os.environ.get(key) for key in keys}
    previous_workspace = os.environ.get("DASHSCOPE_WORKSPACE_ID")
    try:
        for key in keys:
            if key in runtime:
                os.environ[key] = runtime[key]
        if workspace_id:
            os.environ["DASHSCOPE_WORKSPACE_ID"] = workspace_id
        yield
    finally:
        for key, value in previous.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value
        if previous_workspace is None:
            os.environ.pop("DASHSCOPE_WORKSPACE_ID", None)
        else:
            os.environ["DASHSCOPE_WORKSPACE_ID"] = previous_workspace
