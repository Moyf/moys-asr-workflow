"""Windows desktop handoff for MAW editor links.

The inbox lives under the current user's app data. HTTP clients can review a
pending link through the editor, but cannot submit an arbitrary path to it.
"""

from __future__ import annotations

import errno
import json
import os
import re
import secrets
import sys
import time
from collections.abc import Callable, Iterator, Sequence
from contextlib import ExitStack, contextmanager, suppress
from pathlib import Path
from typing import BinaryIO
from urllib.parse import quote

from maw.app_paths import default_app_data_root
from maw.protocol_uri import MAX_URI_LENGTH, ProtocolUriError, parse_protocol_uri


_LEASE_NAME = re.compile(r"editor-(\d{1,5})-(?:window-(\d+)-)?[0-9a-f]{24}\.lock")
_LINK_TTL_SECONDS = 300


def _directory() -> Path:
    return default_app_data_root() / "editor-protocol"


def _try_lock(handle: BinaryIO) -> bool:
    import msvcrt

    handle.seek(0)
    try:
        msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
    except OSError as error:
        # Windows reports a conflicting byte-range lock as EACCES.
        if error.errno != errno.EACCES:
            raise
        return False
    return True


@contextmanager
def _dispatch_lock(directory: Path, *, timeout: float | None = 3, name: str = "dispatch.lock") -> Iterator[BinaryIO]:
    directory.mkdir(parents=True, exist_ok=True)
    with (directory / name).open("a+b") as handle:
        deadline = time.monotonic() + timeout if timeout is not None else None
        while not _try_lock(handle):
            if deadline is not None and time.monotonic() >= deadline:
                raise ProtocolUriError("另一个 MAW 链接正在处理，请稍后再试。")
            time.sleep(0.05)
        yield handle


class EditorProtocolInbox:
    def __init__(self, lease_path: Path) -> None:
        self.lease_path = lease_path
        self.pending_path = lease_path.with_suffix(".json")

    def _read(self) -> tuple[str, str] | None:
        try:
            with self.pending_path.open("rb") as handle:
                expired = time.time() - os.fstat(handle.fileno()).st_mtime > _LINK_TTL_SECONDS
                record = None if expired else json.loads(handle.read(MAX_URI_LENGTH * 2))
        except (FileNotFoundError, ValueError, TypeError):
            return None
        if expired:
            # Callers hold the dispatch lock, so this cannot remove a newly
            # published link. Close the file first for Windows sharing rules.
            self.pending_path.unlink(missing_ok=True)
            return None
        if not isinstance(record, list) or len(record) != 2:
            return None
        request_id, uri = record
        if not isinstance(request_id, str) or not isinstance(uri, str):
            return None
        return request_id, uri

    def peek(self) -> tuple[str, str] | None:
        with _dispatch_lock(self.lease_path.parent):
            return self._read()

    def publish(self, uri: str) -> None:
        if self._read():
            raise ProtocolUriError("编辑器有一个等待确认的 MAW 链接，请先处理它。")
        staging = self.pending_path.with_suffix(".tmp")
        try:
            staging.write_text(json.dumps([secrets.token_hex(16), uri]), encoding="utf-8")
            staging.replace(self.pending_path)
        finally:
            staging.unlink(missing_ok=True)

    def consume(self, request_id: str) -> str | None:
        # All publishers and consumers use the same lock, including different
        # tabs racing to answer the same confirmation.
        with _dispatch_lock(self.lease_path.parent):
            pending = self._read()
            if pending is None or pending[0] != request_id:
                return None
            self.pending_path.unlink()
            return pending[1]

    def _remove_files(self) -> None:
        with suppress(OSError):
            self.pending_path.unlink(missing_ok=True)
            self.pending_path.with_suffix(".tmp").unlink(missing_ok=True)
            self.lease_path.unlink(missing_ok=True)


@contextmanager
def editor_protocol_inbox(
    port: int, initial_uri: str | None = None, launch_lock: BinaryIO | None = None,
    *, before_ready: Callable[[], None] | None = None, desktop: bool = False,
) -> Iterator[EditorProtocolInbox | None]:
    if sys.platform != "win32":
        yield None
        return
    directory = _directory()
    window = f"window-{os.getpid()}-" if desktop else ""
    inbox = EditorProtocolInbox(directory / f"editor-{port}-{window}{secrets.token_hex(12)}.lock")
    with ExitStack() as stack:
        try:
            if before_ready is not None:
                before_ready()
            with _dispatch_lock(directory, timeout=None):
                lease = stack.enter_context(inbox.lease_path.open("xb"))
                if not _try_lock(lease):
                    raise ProtocolUriError("无法登记本机编辑器。")
                if initial_uri is not None:
                    inbox.publish(initial_uri)
            if launch_lock is not None:
                launch_lock.close()
        except (OSError, ProtocolUriError):
            stack.close()
            if launch_lock is not None:
                raise
            print("[serve] 无法启用 MAW 协议链接；其他编辑功能仍可使用。", file=sys.stderr)
            yield None
        else:
            try:
                yield inbox
            finally:
                # Dispatch must observe either the live lease or completed
                # shutdown, never publish after we release the lease.
                with suppress(OSError, ProtocolUriError), _dispatch_lock(directory):
                    stack.close()
                    inbox._remove_files()


def _active_editors(directory: Path) -> list[tuple[int, EditorProtocolInbox]]:
    """Discover current editors while the caller holds the dispatch lock."""
    active = []
    for path in directory.glob("editor-*.lock"):
        match = _LEASE_NAME.fullmatch(path.name)
        if match is None:
            continue
        inbox = EditorProtocolInbox(path)
        if _lease_is_active(path):
            active.append((int(match[1]), inbox))
        else:
            inbox._remove_files()
    return active


def _lease_is_active(path: Path) -> bool:
    try:
        with path.open("r+b") as lease:
            return not _try_lock(lease)
    except FileNotFoundError:
        return False


def _show_message(message: str, *, error: bool = False) -> None:
    if sys.platform == "win32":
        import ctypes

        ctypes.windll.user32.MessageBoxW(None, message, "MAW 链接", 0x10 if error else 0x40)
    else:
        print(message, file=sys.stderr)


def run_protocol_entry(
    argv: Sequence[str], *, start_launcher: Callable[[], int], start_editor: Callable[..., int],
) -> int:
    try:
        if len(argv) != 1:
            raise ProtocolUriError("MAW 协议入口只接受一个完整链接。")
        uri = argv[0]
        route, parameters = parse_protocol_uri(uri)
        if sys.platform != "win32":
            raise ProtocolUriError("当前版本只在 Windows 支持 MAW 协议入口。")
        if route == "editor":
            return _dispatch_editor(uri, parameters, start_editor=start_editor)
    except ProtocolUriError as error:
        _show_message(str(error), error=True)
    except OSError:
        _show_message("无法打开 MAW 链接，请检查 MAW 是否正常运行后重试。", error=True)
    else:
        return start_launcher()
    return 1


def _focus_editor(pid: int) -> None:
    """Restore only the MAWE frame belonging to the live desktop lease."""
    import ctypes
    from ctypes import wintypes

    user = ctypes.windll.user32

    @ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
    def visit(handle, _):
        hwnd = wintypes.HWND(handle)
        owner = wintypes.DWORD()
        user.GetWindowThreadProcessId(hwnd, ctypes.byref(owner))
        if owner.value != pid or not user.IsWindowVisible(hwnd):
            return True
        title = ctypes.create_unicode_buffer(256)
        user.GetWindowTextW(hwnd, title, len(title))
        if not title.value.startswith("MAWE "):
            return True
        if user.IsIconic(hwnd):
            user.ShowWindowAsync(hwnd, 9)  # SW_RESTORE
        if not user.SetForegroundWindow(hwnd):
            # Windows may deny focus to a background sender. Never block that
            # sender with a second, modal confirmation over the editor.
            user.FlashWindow(hwnd, True)
        return False

    user.EnumWindows(visit, 0)


def focus_desktop_editor(port: int) -> bool:
    if sys.platform != "win32":
        return False
    directory = _directory()
    with _dispatch_lock(directory):
        for number, inbox in _active_editors(directory):
            match = _LEASE_NAME.fullmatch(inbox.lease_path.name)
            if number == port and match and match[2]:
                pid = int(match[2])
                break
        else:
            return False
    _focus_editor(pid)
    return True


def _send_to_active_editor(directory: Path, uri: str | None, *, desktop_only: bool = False) -> int | None:
    with _dispatch_lock(directory):
        active = _active_editors(directory)
        windows = [(port, inbox) for port, inbox in active if "-window-" in inbox.lease_path.name]
        if desktop_only or windows:
            active = windows
        if len(active) > 1:
            raise ProtocolUriError("有多个本机编辑器正在运行，请只保留要接收链接的编辑器后重试。")
        if not active:
            return None
        port, inbox = active[0]
        if uri is not None:
            inbox.publish(uri)
        if not _lease_is_active(inbox.lease_path):
            inbox._remove_files()
            return None
        match = _LEASE_NAME.fullmatch(inbox.lease_path.name)
    if match and match[2]:
        _focus_editor(int(match[2]))
        return 0  # The window itself shows the pending-switch confirmation.
    return port


def open_project_entry(argv: Sequence[str], *, start_editor: Callable[..., int]) -> int:
    """A file chosen in Explorer can load directly on cold start. Never replace a live draft."""
    try:
        if len(argv) != 1 or Path(argv[0]).suffix.lower() != ".mosp":
            raise ProtocolUriError("请选择一个 .mosp 工程文件。")
        path = Path(argv[0]).resolve(strict=True)
        if not path.is_file() or path.suffix.lower() != ".mosp":
            raise ProtocolUriError("无法打开该 .mosp 工程。")
        args = ["--port", "0", "--", str(path)]
        if sys.platform != "win32":
            return start_editor(args)
        directory = _directory()
        with _dispatch_lock(directory, name="launch.lock") as launch_lock:
            uri = "maw://editor?file=" + quote(str(path), safe="")
            parse_protocol_uri(uri)
            port = _send_to_active_editor(directory, uri, desktop_only=True)
            if port is None:
                return start_editor(args, protocol_launch_lock=launch_lock)
            return 0
    except ProtocolUriError as error:
        _show_message(str(error), error=True)
    except OSError:
        _show_message("无法读取工程，请检查文件位置和访问权限。", error=True)
    return 1


def _dispatch_editor(uri: str, parameters: dict[str, str], *, start_editor: Callable[..., int]) -> int:
    directory = _directory()
    pending = uri if parameters else None
    port = _send_to_active_editor(directory, pending)
    if port is None:
        # Only protocol cold starts contend on this lock. Normal instances and
        # requests for an already registered Editor do not wait on its setup.
        with _dispatch_lock(directory, name="launch.lock") as launch_lock:
            port = _send_to_active_editor(directory, pending)
            if port is None:
                status = start_editor(["--blank"], protocol_uri=pending, protocol_launch_lock=launch_lock)
                if status != 0:
                    raise ProtocolUriError("本机编辑器启动失败，请直接启动 MAW 查看错误后重试。")
                return status
    if port:
        _show_message(f"请切换到正在运行的 MAWE 确认操作。服务地址 http://127.0.0.1:{port}/")
    return 0
