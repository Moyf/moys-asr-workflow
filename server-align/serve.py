"""Start the MAW recording-alignment MVP server.

The server is intentionally separate from MAWE.  It previews script lines,
alternative recording blocks, and extra source ranges, then writes a new
MAWE-compatible project with disabled source cues and gap-remove decisions.
It does not rewrite the source media.
"""

from __future__ import annotations

import argparse
import json
import mimetypes
import os
import secrets
import struct
import tempfile
import webbrowser
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import datetime
from hmac import compare_digest
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler
from pathlib import Path
from typing import NamedTuple
from urllib.parse import urlsplit


ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in os.sys.path:
    os.sys.path.insert(0, str(ROOT))

from maw import quapeaks  # noqa: E402
from maw.local_http import LocalHTTPServer  # noqa: E402
from maw.media import requires_source_confirmation, resolve_project_media  # noqa: E402
from maw.media_identity import source_fingerprint  # noqa: E402
from maw.postprocess_io import read_project  # noqa: E402
from maw.project import normalize_project  # noqa: E402
from maw.project_io import (  # noqa: E402
    default_audio_track_from_metadata,
    isolate_source_caches,
    selected_audio_track_from_metadata,
    serialize_mosp,
)
from maw.script_alignment import (  # noqa: E402
    align_project_to_script,
    apply_alignment_to_project,
    make_selection_manifest,
    normalize_gap_remove_settings,
)
from maw.script_timestamp_alignment import INLINE_MANUSCRIPT_PATH_ENV  # noqa: E402
from maw.waveform import audio_track_from_payloads, waveform_matches_media  # noqa: E402


PAGE_PATH = Path(__file__).with_name("index.html")
GAP_REMOVE_CORE_PATH = ROOT / "web" / "shared/gap-remove-core.js"
PAGE_CORE_PLACEHOLDER = "import { AsrGapRemoveCore } from '../web/shared/gap-remove-core.js';"
MAX_REQUEST_BYTES = 2 * 1024 * 1024


class ByteRange(NamedTuple):
    start: int
    end: int


@dataclass(frozen=True, slots=True)
class AlignmentState:
    project_path: Path
    script_path: Path
    media_path: Path | None
    project: dict[str, object]
    alignment: dict[str, object]
    gap_remove_override: dict[str, int | float] | None = None
    auto_mark_silence: bool = True

    @property
    def inline_script(self) -> bool:
        return os.environ.get(INLINE_MANUSCRIPT_PATH_ENV) == str(self.script_path)

    def payload(self) -> dict[str, object]:
        media_kind = ""
        if self.media_path is not None:
            media_kind = "video" if self.media_path.suffix.lower() in {
                ".mp4", ".mkv", ".mov", ".webm", ".avi", ".m4v", ".flv", ".ts",
            } else "audio"
        return {
            "projectName": self.project_path.name,
            "scriptName": "直接输入" if self.inline_script else self.script_path.name,
            "media": {
                "available": self.media_path is not None,
                "name": self.media_path.name if self.media_path is not None else "",
                "kind": media_kind,
                "url": "/media" if self.media_path is not None else "",
            },
            "waveform": {
                "available": isinstance(self.project.get("waveform"), dict),
                "url": "/api/waveform" if isinstance(self.project.get("waveform"), dict) else "",
            },
            "alignment": self.alignment,
        }


class AlignmentServer(LocalHTTPServer):
    allow_reuse_address = True

    def server_close(self) -> None:
        self.recording_job.close()
        super().server_close()

    def __init__(self, address: tuple[str, int], state: AlignmentState) -> None:
        self.state = state
        from maw.recording_review_server import RecordingReviewJob
        self.recording_job = RecordingReviewJob(state)
        self.request_token = secrets.token_urlsafe(32)
        super().__init__(address, AlignmentRequestHandler)


class AlignmentRequestHandler(BaseHTTPRequestHandler):
    server: AlignmentServer

    def end_headers(self) -> None:
        instance = os.environ.get("MAW_SERVER_INSTANCE_ID", "")
        if instance.isascii() and instance.isalnum():
            self.send_header("X-MAW-Instance", instance)
        super().end_headers()

    def do_GET(self) -> None:  # noqa: N802 - stdlib handler API
        self.handle_request(include_body=True)

    def do_HEAD(self) -> None:  # noqa: N802 - stdlib handler API
        self.handle_request(include_body=False)

    def do_POST(self) -> None:  # noqa: N802 - stdlib handler API
        path = urlsplit(self.path).path
        from maw.recording_review_server import handle_recording_post
        if handle_recording_post(self, path):
            return
        if path == "/api/preview":
            try:
                request = self.read_json()
                self.check_request_token(request)
                selected = request.get("selectedByLine", {})
                extra_actions = request.get("extraActions", {})
                candidate_actions = request.get("candidateActions", {})
                gap_remove = request.get("gapRemove")
                if not isinstance(selected, dict):
                    raise ValueError("selectedByLine 必须是对象")
                if not isinstance(extra_actions, dict):
                    raise ValueError("extraActions 必须是对象")
                if not isinstance(candidate_actions, dict):
                    raise ValueError("candidateActions 必须是对象")
                if gap_remove is None:
                    gap_remove = self.server.state.gap_remove_override
                elif not isinstance(gap_remove, dict):
                    raise ValueError("gapRemove 必须是对象")
                selection = make_selection_manifest(
                    self.server.state.alignment,
                    selected,
                    extra_actions=extra_actions,
                    candidate_actions=candidate_actions,
                )
                preview_project = apply_alignment_to_project(
                    self.server.state.project,
                    self.server.state.alignment,
                    selection,
                    **_gap_detection_kwargs(self.server.state),
                    gap_remove_override=gap_remove,
                )
                self.send_json(HTTPStatus.OK, {
                    "ok": True,
                    "selection": selection,
                    "gapRanges": preview_project.get("gap_remove", {}).get("gaps", []),
                    "gapRemove": preview_project.get("gap_remove", {}),
                })
            except PermissionError as error:
                self.send_json(HTTPStatus.FORBIDDEN, {"ok": False, "error": str(error)})
            except (UnicodeDecodeError, json.JSONDecodeError, OSError, ValueError) as error:
                self.send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": str(error)})
            return
        if path != "/api/export":
            self.send_json(HTTPStatus.NOT_FOUND, {"ok": False, "error": "未知接口"})
            return
        try:
            request = self.read_json()
            self.check_request_token(request)
            selected = request.get("selectedByLine", {})
            if not isinstance(selected, dict):
                raise ValueError("selectedByLine 必须是对象")
            extra_actions = request.get("extraActions", {})
            if not isinstance(extra_actions, dict):
                raise ValueError("extraActions 必须是对象")
            candidate_actions = request.get("candidateActions", {})
            gap_remove = request.get("gapRemove")
            if not isinstance(candidate_actions, dict):
                raise ValueError("candidateActions 必须是对象")
            if gap_remove is None:
                gap_remove = self.server.state.gap_remove_override
            elif not isinstance(gap_remove, dict):
                raise ValueError("gapRemove 必须是对象")
            selection = make_selection_manifest(
                self.server.state.alignment,
                selected,
                extra_actions=extra_actions,
                candidate_actions=candidate_actions,
            )
            output_project = apply_alignment_to_project(
                self.server.state.project,
                self.server.state.alignment,
                selection,
                **_gap_detection_kwargs(self.server.state),
                gap_remove_override=gap_remove,
            )
            output_project["script_alignment"]["createdAt"] = datetime.now().astimezone().isoformat(timespec="seconds")
            output_project["script_alignment"]["sourceProjectPath"] = str(self.server.state.project_path)
            if not self.server.state.inline_script:
                output_project["script_alignment"]["scriptPath"] = str(self.server.state.script_path)
            output_project = normalize_project(output_project)
            output_path = write_project(self.server.state.project_path, output_project)
        except PermissionError as error:
            self.send_json(HTTPStatus.FORBIDDEN, {"ok": False, "error": str(error)})
            return
        except (UnicodeDecodeError, json.JSONDecodeError, OSError, ValueError) as error:
            self.send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": str(error)})
            return
        self.send_json(HTTPStatus.OK, {
            "ok": True,
            "path": str(output_path),
            "selection": selection,
            "readyForMediaTrim": selection.get("readyForMediaTrim") is True,
        })

    def handle_request(self, *, include_body: bool) -> None:
        path = urlsplit(self.path).path
        if path == "/":
            try:
                body = render_page()
            except (OSError, ValueError) as error:
                self.send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"ok": False, "error": str(error)})
                return
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            if include_body:
                self.wfile.write(body)
            return
        if path == "/api/recording/status":
            self.send_json(HTTPStatus.OK, {"ok": True, **self.server.recording_job.snapshot()})
            return
        if path == "/api/state":
            self.send_json(HTTPStatus.OK, {
                **self.server.state.payload(),
                "requestToken": self.server.request_token,
                "recordingInputSignature": self.server.recording_job.signature,
            })
            return
        if path == "/api/waveform":
            waveform = self.server.state.project.get("waveform")
            if not isinstance(waveform, dict):
                self.send_json(HTTPStatus.NOT_FOUND, {"ok": False, "error": "工程没有内嵌波形"})
                return
            self.send_json(HTTPStatus.OK, waveform)
            return
        if path == "/media":
            media_path = self.server.state.media_path
            if media_path is None:
                self.send_json(HTTPStatus.NOT_FOUND, {"ok": False, "error": "没有可播放媒体"})
                return
            self.send_file(media_path, include_body=include_body)
            return
        self.send_json(HTTPStatus.NOT_FOUND, {"ok": False, "error": "未知资源"})

    def read_json(self) -> dict[str, object]:
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError as error:
            raise ValueError("请求长度无效") from error
        if length <= 0 or length > MAX_REQUEST_BYTES:
            raise ValueError("请求内容为空或超过 2 MB")
        payload = json.loads(self.rfile.read(length).decode("utf-8"))
        if not isinstance(payload, dict):
            raise ValueError("请求内容必须是对象")
        return payload

    def check_request_token(self, request: dict[str, object]) -> None:
        token = request.get("requestToken")
        if not isinstance(token, str) or not compare_digest(token, self.server.request_token):
            raise PermissionError("请求令牌无效")

    def send_json(self, status: HTTPStatus, payload: dict[str, object]) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def send_file(self, path: Path, *, include_body: bool) -> None:
        try:
            size = path.stat().st_size
            selected_range = parse_byte_range(self.headers.get("Range"), size)
        except (FileNotFoundError, OSError):
            self.send_json(HTTPStatus.NOT_FOUND, {"ok": False, "error": "媒体文件不存在"})
            return
        except ValueError:
            self.send_response(HTTPStatus.REQUESTED_RANGE_NOT_SATISFIABLE)
            self.send_header("Content-Range", f"bytes */{size}")
            self.end_headers()
            return

        start, end = selected_range if selected_range else (0, size - 1)
        length = end - start + 1
        self.send_response(HTTPStatus.PARTIAL_CONTENT if selected_range else HTTPStatus.OK)
        self.send_header("Content-Type", mimetypes.guess_type(path.name)[0] or "application/octet-stream")
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(length))
        if selected_range:
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.end_headers()
        if not include_body:
            return
        with path.open("rb") as media_file:
            media_file.seek(start)
            remaining = length
            try:
                while remaining:
                    chunk = media_file.read(min(128 * 1024, remaining))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    remaining -= len(chunk)
            except (BrokenPipeError, ConnectionAbortedError, ConnectionResetError):
                return

    def log_message(self, format: str, *args: object) -> None:
        print(f"[http] {self.address_string()} - {format % args}")


def parse_byte_range(value: str | None, size: int) -> ByteRange | None:
    if not value:
        return None
    if size <= 0 or not value.startswith("bytes="):
        raise ValueError("unsupported range")
    spec = value[6:].strip()
    if not spec or "," in spec or "-" not in spec:
        raise ValueError("invalid range")
    start_text, end_text = (part.strip() for part in spec.split("-", 1))
    if not start_text:
        if not end_text.isdigit() or int(end_text) <= 0:
            raise ValueError("invalid suffix range")
        return ByteRange(max(0, size - int(end_text)), size - 1)
    if not start_text.isdigit() or (end_text and not end_text.isdigit()):
        raise ValueError("invalid range")
    start = int(start_text)
    if start >= size:
        raise ValueError("range starts after file")
    end = min(int(end_text), size - 1) if end_text else size - 1
    if end < start:
        raise ValueError("range end before start")
    return ByteRange(start, end)


def load_state(
    project_path: Path,
    script_path: Path,
    media_path: Path | None,
    gap_remove_override: Mapping[str, object] | None = None,
    *,
    auto_mark_silence: bool = True,
) -> AlignmentState:
    project = read_project(project_path)
    script = script_path.read_text(encoding="utf-8-sig")
    resolved_media = resolve_media_path(project_path, project, media_path)
    _load_waveform_cache(project, resolved_media)
    alignment = align_project_to_script(project, script)
    normalized_gap_remove = (
        normalize_gap_remove_settings(gap_remove_override)
        if gap_remove_override is not None
        else None
    )
    return AlignmentState(
        project_path.resolve(),
        script_path.resolve(),
        resolved_media,
        project,
        alignment,
        normalized_gap_remove,
        auto_mark_silence,
    )


def _load_waveform_cache(project: dict[str, object], media_path: Path | None) -> None:
    """Load a matching runtime waveform from the project or media cache.

    The alignment server must be able to use media-adjacent ``.quapeaks`` files
    without turning a cache miss into an implicit FFmpeg scan.  A cache loaded
    here is runtime-only; :func:`write_project` removes it before serialization.
    """

    metadata = project.get("media_metadata")
    if isinstance(metadata, dict) and metadata.get("cache_policy") == "content-v1":
        # Alignment must not fall back to unverified sidecars or start FFmpeg.
        for key in ("waveform", "waveform_reapeaks", "spectral", "loudness"):
            project.pop(key, None)
        return
    if media_path is None:
        return
    payload_audio_track = audio_track_from_payloads(
        project.get("waveform"),
        project.get("spectral"),
        project.get("waveform_reapeaks"),
    )
    media_metadata = project.get("media_metadata")
    selected_audio_track = selected_audio_track_from_metadata(media_metadata)
    audio_track = payload_audio_track if selected_audio_track is None else selected_audio_track
    default_audio_track = default_audio_track_from_metadata(media_metadata)

    existing = project.get("waveform")
    if waveform_matches_media(existing, media_path, audio_track=audio_track):
        return
    project.pop("waveform", None)

    loaders = (
        quapeaks.load_self_wave_payload,
        quapeaks.load_waveform_payload,
    )
    for loader in loaders:
        try:
            cached = loader(
                media_path,
                audio_track=audio_track,
                default_audio_track=default_audio_track,
            )
        except (OSError, ValueError, IndexError, struct.error):
            continue
        if (
            cached is not None
            and audio_track_from_payloads(cached) == audio_track
            and waveform_matches_media(cached, media_path, audio_track=audio_track)
        ):
            project["waveform"] = cached
            print(
                f"[waveform] 已读取媒体缓存: {cached['peak_count']} peaks "
                f"({cached['peaks_per_second']}/秒)"
            )
            return


def _gap_detection_kwargs(state: AlignmentState) -> dict[str, object]:
    if not state.auto_mark_silence:
        return {"detect_audio_gaps": False}
    settings = state.gap_remove_override
    if settings is None:
        return {}
    return {
        "minimum_gap_ms": settings["minimum_ms"],
        "threshold_db": settings["threshold_db"],
        "hysteresis_db": settings["hysteresis_db"],
        "lead_in_ms": settings["lead_in_ms"],
        "lead_out_ms": settings["lead_out_ms"],
    }


def resolve_media_path(project_path: Path, project: dict[str, object], override: Path | None) -> Path | None:
    if override is not None and not override.is_absolute():
        override = project_path.parent / override
    resolution = resolve_project_media(project_path, project, str(override) if override else None)
    media = resolution.resolved_path
    if media is None:
        if requires_source_confirmation(project):
            isolate_source_caches(project)
        return None
    # A manual override bypasses saved identity checks. Never lend old peaks
    # to it, even when file name, size and mtime still match. Alignment does
    # not confirm a new source or rewrite the persisted ASR evidence.
    relocated = resolution.requested_path != media
    if override is not None:
        metadata = project.get("media_metadata") or {}
        proof = metadata.get("source_fingerprint")
        reference = str(project.get("media") or "").replace("\\", "/")
        relocated = (not proof or requires_source_confirmation(project)
                     or (project_path.parent / reference).resolve() != media
                     or source_fingerprint(media) != proof)
    if relocated:
        isolate_source_caches(project)
    return media


def write_project(project_path: Path, payload: dict[str, object]) -> Path:
    directory = project_path.parent
    base = directory / f"{project_path.stem}.aligned.mosp"
    candidate = base
    counter = 2
    while candidate.exists():
        candidate = directory / f"{project_path.stem}.aligned-{counter}.mosp"
        counter += 1
    text = serialize_mosp(payload)
    descriptor, temporary_name = tempfile.mkstemp(prefix=f".{candidate.name}.", suffix=".tmp", dir=directory)
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8", newline="\n") as handle:
            handle.write(text)
        os.replace(temporary_name, candidate)
    except Exception:
        Path(temporary_name).unlink(missing_ok=True)
        raise
    return candidate.resolve()


def render_page() -> bytes:
    """Inline the shared gap-remove core into the standalone alignment page."""
    page = PAGE_PATH.read_text(encoding="utf-8")
    core = GAP_REMOVE_CORE_PATH.read_text(encoding="utf-8").rstrip()
    if page.count(PAGE_CORE_PLACEHOLDER) != 1:
        raise ValueError("对齐页面缺少唯一的 Gap Core 注入占位符")
    extension = (ROOT / "web" / "alignment" / "recording-review.js").read_text(encoding="utf-8")
    page = page.replace("/* __RECORDING_REVIEW_JS__ */", extension)
    return page.replace(PAGE_CORE_PLACEHOLDER, core).encode("utf-8")


def main() -> int:
    parser = argparse.ArgumentParser(description="启动 MAW 口播对齐 MVP Server（仅本机访问）")
    parser.add_argument("project_path", help="MAW .mosp/.json 工程")
    parser.add_argument("script_path", help="UTF-8 文稿，每个非空行视为一行文稿")
    parser.add_argument("-m", "--media", help="覆盖工程中的媒体路径")
    parser.add_argument("-p", "--port", type=int, default=8260, help="监听端口（默认 8260，0=自动选择）")
    parser.add_argument("--gap-minimum-ms", type=int, help="自动空隙的最小长度（由 Launcher 传入时使用面板值）")
    parser.add_argument("--gap-threshold-db", type=float, help="自动空隙的音量阈值（由 Launcher 传入时使用面板值）")
    parser.add_argument("--gap-hysteresis-db", type=float, help="自动空隙的滞回值（由 Launcher 传入时使用面板值）")
    parser.add_argument("--gap-lead-in-ms", type=int, help="自动空隙的前端预留量（由 Launcher 传入时使用面板值）")
    parser.add_argument("--gap-lead-out-ms", type=int, help="自动空隙的后端预留量（由 Launcher 传入时使用面板值）")
    parser.add_argument("--no-open", action="store_true", help="只启动服务，不自动打开浏览器")
    parser.add_argument("--no-auto-mark-silence", action="store_true", help="不根据波形自动标记静音")
    args = parser.parse_args()

    project_path = Path(args.project_path).expanduser().resolve()
    script_path = Path(args.script_path).expanduser().resolve()
    if not project_path.is_file():
        parser.error(f"工程文件不存在：{project_path}")
    if not script_path.is_file():
        parser.error(f"文稿文件不存在：{script_path}")
    gap_remove_override = {
        name: value
        for name, value in (
            ("minimum_ms", args.gap_minimum_ms),
            ("threshold_db", args.gap_threshold_db),
            ("hysteresis_db", args.gap_hysteresis_db),
            ("lead_in_ms", args.gap_lead_in_ms),
            ("lead_out_ms", args.gap_lead_out_ms),
        )
        if value is not None
    }
    try:
        state = load_state(
            project_path,
            script_path,
            Path(args.media).expanduser() if args.media else None,
            gap_remove_override or None,
            auto_mark_silence=not args.no_auto_mark_silence,
        )
    except (OSError, ValueError, json.JSONDecodeError) as error:
        parser.error(str(error))

    with AlignmentServer(("127.0.0.1", args.port), state) as server:
        host, port = server.server_address[:2]
        url = f"http://{host}:{port}/"
        print("MAW 口播对齐 MVP Server 已启动（仅本机可访问）")
        print(f"工程: {project_path}")
        print("文稿: 直接输入" if state.inline_script else f"文稿: {script_path}")
        print(f"地址: {url}")
        if not args.no_open:
            webbrowser.open(url)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            print("\nMAW 口播对齐 MVP Server 已停止")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
