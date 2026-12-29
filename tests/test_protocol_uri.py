import os
import sys
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import Mock, patch
from urllib.parse import quote

import maw_gui
from maw import editor_protocol
from maw.protocol_uri import ProtocolUriError, parse_protocol_uri


class ProtocolUriTests(unittest.TestCase):
    def test_routes_and_percent_encoded_query_values(self):
        file = r"D:\字幕工程\中文 空格 & 进度%20+1#.mosp"
        encoded = quote(file, safe="")

        self.assertEqual(parse_protocol_uri("maw://launcher"), ("launcher", {}))
        self.assertEqual(parse_protocol_uri("MAW://editor"), ("editor", {}))
        self.assertEqual(
            parse_protocol_uri(f"maw://editor?file={encoded}"),
            ("editor", {"file": file}),
        )

    def test_rejects_invalid_routes_parameters_and_encodings(self):
        for uri in (
            "https://editor",
            "maw://open",
            "maw://launcher?file=test.mosp",
            "maw://person@editor",
            "maw://editor:80",
            "maw://editor/more",
            "maw://editor#",
            "maw://editor?",
            "maw://editor?file=a&file=b",
            "maw://editor?file=a&time=1&time=2",
            "maw://editor?file=a&run=command",
            "maw://editor?file=a&",
            "maw://editor?file",
            "maw://editor?file=",
            "maw://editor?file=a.mosp#",
            "maw://editor?file=中文.mosp",
            "maw://editor?file=a+b.mosp",
            "maw://editor?file=%",
            "maw://editor?file=%GG",
            "maw://editor?file=%FF",
            "maw://editor?file=%00",
            "maw://editor?file=a\n",
            "maw://editor?file=" + "a" * 8192,
        ):
            with self.subTest(uri=uri[:80]), self.assertRaises(ProtocolUriError):
                parse_protocol_uri(uri)

    def test_unc_and_integer_millisecond_links(self):
        file = r"\\server\share\中文 空格.MOSP"
        self.assertEqual(parse_protocol_uri(f"maw://editor?file={quote(file, safe='')}&time=12500"),
                         ("editor", {"file": file, "time": "12500"}))
        self.assertEqual(parse_protocol_uri("maw://editor?time=0"), ("editor", {"time": "0"}))
        for value in ("-1", "1.5", "1e3", "9007199254740992", "１２"):
            with self.subTest(value=value), self.assertRaises(ProtocolUriError):
                parse_protocol_uri(f"maw://editor?time={quote(value, safe='')}")

    def test_only_absolute_mosp_paths_on_drives_or_unc_shares(self):
        for path in (
            "clip.mosp", r"C:clip.mosp", r"\clip.mosp", r"C:\project.json", r"C:\clip.mosp:hidden",
            r"C:\project\..\clip.mosp", r"C:\NUL.mosp", r"\\server\clip.mosp",
            r"\\?\C:\clip.mosp", r"\\.\C$\clip.mosp",
        ):
            with self.subTest(path=path), self.assertRaises(ProtocolUriError):
                parse_protocol_uri(f"maw://editor?file={quote(path, safe='')}")

    @patch("maw.editor_protocol.sys")
    @patch("maw.editor_protocol._show_message")
    @patch("maw.gui_web.run_app")
    def test_launcher_protocol_uses_normal_launcher_entry(self, run_app, show_message, platform):
        platform.platform = "win32"
        self.assertEqual(maw_gui.main(["--protocol-uri", "maw://launcher"]), 0)
        run_app.assert_called_once_with(debug=False, devtools=False, server_port=None, webview_editor=True)
        show_message.assert_not_called()

    @patch("maw.editor_protocol._show_message")
    @patch("maw.gui_web.run_app")
    def test_protocol_does_not_forward_extra_arguments_to_launcher(self, run_app, show_message):
        self.assertEqual(maw_gui.main(["--protocol-uri", "maw://launcher", "--devtools"]), 1)
        run_app.assert_not_called()
        show_message.assert_called_once()

    @patch("maw_gui._show_startup_error")
    @patch("maw_gui._write_startup_error_log")
    @patch("maw.gui_web.run_app", side_effect=RuntimeError("python.runtime.loader.initialize"))
    @patch("maw.editor_protocol.sys")
    @patch("maw_gui._is_windows_blocked_runtime_error", return_value=True)
    def test_launcher_protocol_uses_startup_diagnostics(self, blocked, platform, run_app, write_log, show_error):
        platform.platform = "win32"
        self.assertEqual(maw_gui.run_entrypoint(["--protocol-uri", "MAW://launcher"]), 1)
        write_log.assert_called_once()
        show_error.assert_called_once()


@unittest.skipUnless(sys.platform == "win32", "Windows file locks")
class EditorProtocolInboxTests(unittest.TestCase):
    link = "maw://editor?file=C%3A%5Cexample.mosp"
    unc_link = "maw://editor?file=" + quote(r"\\服务器\共享文件夹\工程文件.mosp", safe="") + "&time=625"

    def setUp(self):
        directory = self.enterContext(TemporaryDirectory())
        self.directory = Path(directory)
        self.enterContext(patch.object(editor_protocol, "_directory", return_value=self.directory))
        self.enterContext(patch.object(editor_protocol, "_show_message"))

    def test_cold_start_keeps_project_in_inbox_until_consumed(self):
        def start(argv, *, protocol_uri, protocol_launch_lock):
            self.assertEqual(argv, ["--blank"])
            with editor_protocol.editor_protocol_inbox(8250, protocol_uri, protocol_launch_lock) as inbox:
                request_id, uri = inbox.peek()
                self.assertEqual(uri, link)
                self.assertIsNone(inbox.consume("unrelated"))
                self.assertEqual(inbox.consume(request_id), link)
                self.assertIsNone(inbox.peek())
            return 0

        for link in (self.link, self.unc_link):
            with self.subTest(link=link):
                self.assertEqual(editor_protocol.run_protocol_entry(
                    [link], start_launcher=Mock(), start_editor=start,
                ), 0)

    def test_shell_file_opens_directly_then_reuses_only_the_desktop_inbox(self):
        project = self.directory / "中文 100% #1.MOSP"
        project.write_text("{}", encoding="utf-8")
        start = Mock(return_value=0)
        with editor_protocol.editor_protocol_inbox(8350) as headless:
            with patch.object(maw_gui, "_run_internal_serve", start):
                self.assertEqual(maw_gui.main(["--open-project", str(project)]), 0)
                self.assertEqual(start.call_args.args[0], ["--port", "0", "--", str(project.resolve())])
                self.assertEqual(maw_gui.main(["--open-project", str(project), "--debug"]), 1)
                self.assertEqual(maw_gui.main(["--open-project", "other.json"]), 1)
                self.assertEqual(maw_gui.main(["--open-project", "missing.mosp"]), 1)
                with (editor_protocol.editor_protocol_inbox(8351, desktop=True) as desktop,
                      patch.object(editor_protocol, "_focus_editor", return_value=True) as focus):
                    self.assertEqual(maw_gui.main([str(project)]), 0)
                    focus.assert_called_once_with(os.getpid())
                    pending = desktop.peek()
                    self.assertEqual(parse_protocol_uri(pending[1])[1]["file"], str(project.resolve()))
                    self.assertEqual(maw_gui.main([str(project)]), 1)
                    self.assertEqual(desktop.peek(), pending)
            self.assertIsNone(headless.peek())
        start.assert_called_once()

    def test_cold_start_does_not_publish_a_lease_before_browser_opens(self):
        registered = threading.Event()

        def fail_to_open():
            self.assertEqual(list(self.directory.glob("editor-*.lock")), [])
            # While the cold browser handoff is pending, a normal Editor
            # can register without waiting for the separate launch lock.
            threading.Thread(target=register_normal, daemon=True).start()
            self.assertTrue(registered.wait(timeout=2))
            raise ProtocolUriError("browser failed")

        def register_normal():
            with editor_protocol.editor_protocol_inbox(8251) as inbox:
                available = inbox is not None
            if available:
                registered.set()

        def start(argv, *, protocol_uri, protocol_launch_lock):
            with editor_protocol.editor_protocol_inbox(
                8250, protocol_uri, protocol_launch_lock, before_ready=fail_to_open,
            ):
                self.fail("failed browser must not serve protocol links")

        self.assertEqual(editor_protocol.run_protocol_entry(
            [self.link], start_launcher=Mock(), start_editor=start,
        ), 1)
        self.assertEqual(list(self.directory.glob("editor-*")), [])

    def test_warm_start_reuses_inbox_and_preserves_pending_request(self):
        start = Mock()
        with editor_protocol.editor_protocol_inbox(8250) as inbox:
            self.assertEqual(editor_protocol.run_protocol_entry(
                [self.unc_link], start_launcher=Mock(), start_editor=start,
            ), 0)
            pending = inbox.peek()
            self.assertEqual(pending[1], self.unc_link)
            self.assertEqual(editor_protocol.run_protocol_entry(
                [self.link], start_launcher=Mock(), start_editor=start,
            ), 1)
            self.assertEqual(inbox.peek(), pending)
        start.assert_not_called()

    def test_editor_exit_waits_until_dispatch_releases_the_lock(self):
        exit_attempted_dispatch_lock = threading.Event()
        try_lock = editor_protocol._try_lock

        def observe_lock_attempt(handle):
            if threading.current_thread() is not threading.main_thread():
                exit_attempted_dispatch_lock.set()
            return try_lock(handle)

        with ThreadPoolExecutor(max_workers=1) as executor:
            editor = editor_protocol.editor_protocol_inbox(8250)
            inbox = editor.__enter__()
            with editor_protocol._dispatch_lock(self.directory):
                with patch.object(editor_protocol, "_try_lock", side_effect=observe_lock_attempt):
                    finished = executor.submit(editor.__exit__, None, None, None)
                    self.assertTrue(exit_attempted_dispatch_lock.wait(timeout=2))
                    self.assertFalse(finished.done())
                    self.assertTrue(inbox.lease_path.is_file())
            finished.result(timeout=3)
            self.assertFalse(inbox.lease_path.exists())

    def test_dispatch_removes_its_orphaned_inbox(self):
        abandoned = self.directory / ("editor-8250-" + "a" * 24 + ".lock")
        abandoned.touch()
        inbox = editor_protocol.EditorProtocolInbox(abandoned)
        inbox.publish(self.link)
        other_file = self.directory / "keep.json"
        other_file.touch()

        with editor_protocol._dispatch_lock(self.directory):
            self.assertEqual(editor_protocol._active_editors(self.directory), [])
        self.assertFalse(abandoned.exists())
        self.assertFalse(inbox.pending_path.exists())
        self.assertTrue(other_file.is_file())

    def test_peek_reclaims_an_expired_request_without_retiring_the_editor(self):
        with editor_protocol.editor_protocol_inbox(8250, self.link) as inbox:
            os.utime(inbox.pending_path, (0, 0))
            self.assertIsNone(inbox.peek())
            self.assertFalse(inbox.pending_path.exists())
            with editor_protocol._dispatch_lock(self.directory):
                self.assertEqual(len(editor_protocol._active_editors(self.directory)), 1)
                inbox.publish(self.link)
            self.assertEqual(inbox.peek()[1], self.link)

    def test_normal_editor_registration_waits_past_the_dispatch_deadline(self):
        try_lock = editor_protocol._try_lock
        attempts = 0

        def release_after_retry(handle):
            nonlocal attempts
            if Path(handle.name).name == "dispatch.lock":
                attempts += 1
                if attempts == 1:
                    return False
            return try_lock(handle)

        with (patch.object(editor_protocol, "_try_lock", side_effect=release_after_retry),
              patch.object(editor_protocol.time, "monotonic", side_effect=[0, 4]),
              editor_protocol.editor_protocol_inbox(8250) as inbox):
            self.assertIsNotNone(inbox)

    def test_dispatch_retries_cold_start_if_editor_exits_during_publish(self):
        lease_path = self.directory / ("editor-8250-" + "a" * 24 + ".lock")
        publish = editor_protocol.EditorProtocolInbox.publish
        start = Mock(return_value=0)
        with lease_path.open("xb") as lease:
            self.assertTrue(editor_protocol._try_lock(lease))

            def publish_after_exit(inbox, uri):
                lease.close()
                publish(inbox, uri)

            with patch.object(editor_protocol.EditorProtocolInbox, "publish", publish_after_exit):
                self.assertEqual(editor_protocol.run_protocol_entry(
                    [self.link], start_launcher=Mock(), start_editor=start,
                ), 0)

        start.assert_called_once()
        self.assertEqual(start.call_args.args, (["--blank"],))
        self.assertEqual(start.call_args.kwargs["protocol_uri"], self.link)
        self.assertFalse(lease_path.exists())
