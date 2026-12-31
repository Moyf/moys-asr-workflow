"""Windows window handoff and ownership, independent of a real WebView2 install."""

from __future__ import annotations

import io
import os
import subprocess
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from unittest import mock

from maw import editor_window
from maw.gui_config import effective_config
from maw.gui_web import LauncherApi, LauncherPaths


GRANT = "1700000000." + "a" * 64 + "." + "b" * 64
URL = "http://127.0.0.1:8250/?lang=en"
REQUEST = {"url": URL, "editor": True, "editorWindow": True}


class WindowCloseRequestTests(unittest.TestCase):
    def setUp(self):
        self.window = mock.Mock()
        self.confirmed = threading.Event()
        self.close = editor_window._WindowCloseRequests(self.window, self.confirmed)
        self.callbacks = []
        self.timeouts = []

        def evaluate(_source, *, callback):
            self.callbacks.append(callback)

        def thread(target, args, **_):
            return mock.Mock(start=lambda: target(*args))

        def timer(_seconds, target, args):
            self.timeouts.append(lambda: target(*args))
            return mock.Mock()

        self.window.evaluate_js.side_effect = evaluate
        self.enterContext(mock.patch.object(editor_window.threading, "Thread", side_effect=thread))
        self.enterContext(mock.patch.object(editor_window.threading, "Timer", side_effect=timer))

    def test_lost_callback_allows_retry_and_stale_true_cannot_destroy_window(self):
        self.close.request()
        self.close.request()
        self.assertEqual(len(self.callbacks), 1)
        self.timeouts[0]()
        self.close.request()
        self.assertEqual(len(self.callbacks), 2)
        self.callbacks[0](True)
        self.window.destroy.assert_not_called()
        self.assertFalse(self.confirmed.is_set())
        self.callbacks[1](False)
        self.close.request()
        self.callbacks[2](True)
        self.window.destroy.assert_called_once()
        self.assertTrue(self.confirmed.is_set())

    def test_long_save_or_confirmation_still_can_finish_without_a_retry(self):
        self.close.request()
        self.timeouts[0]()
        self.window.destroy.assert_not_called()
        self.callbacks[0](True)
        self.window.destroy.assert_called_once()

    def test_navigation_invalidates_late_true_even_without_timeout(self):
        self.close.request()
        self.close.invalidate()
        self.callbacks[0](True)
        self.window.destroy.assert_not_called()
        self.close.request()
        self.callbacks[1](True)
        self.window.destroy.assert_called_once()

    def test_evaluate_exception_allows_next_request(self):
        self.window.evaluate_js.side_effect = RuntimeError("bridge lost")
        self.close.request()
        self.assertFalse(self.confirmed.is_set())
        self.window.evaluate_js.side_effect = lambda _source, *, callback: self.callbacks.append(callback)
        self.close.request()
        self.callbacks[0](True)
        self.window.destroy.assert_called_once()


class EditorWindowTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        paths = LauncherPaths(self.root, self.root / "preferences.txt", self.root / "launcher.html")
        self.api = LauncherApi(paths=paths, window_getter=lambda: None)
        self.api._trusted_launcher_source = lambda: True
        self.host = self.api._native_burn_host = mock.Mock()
        self.host.owns_editor.return_value = True
        self.host.launch_grant.return_value = GRANT
        self.api._native_burn_port = 8250
        self.server = self.api.server_process = mock.Mock(pid=123)
        self.server.poll.return_value = None
        self.browser = self.enterContext(mock.patch("maw.gui_web._open_external"))
        self.launch = self.enterContext(mock.patch("maw.gui_web.launch_editor_window"))
        self.enterContext(mock.patch("maw.gui_web._independent_app_child_environment", return_value={}))

    def test_preference_is_opt_in_and_persists_only_a_boolean(self):
        with mock.patch.dict(os.environ):
            os.environ.pop("MAW_GUI_EDITOR_WINDOW", None)
            path = self.api.paths.env_path
            self.assertFalse(effective_config(path).editor_window)
            self.assertFalse(self.api.save_prefs({"editorWindow": "false"})["ok"])
            for value in (True, False):
                self.assertTrue(self.api.save_prefs({"editorWindow": value})["ok"])
                self.assertEqual(effective_config(path).editor_window, value)

    def test_browser_grant_unchanged_and_mode_switch_does_not_duplicate_an_editable_project(self):
        self.assertTrue(self.api.open_url({"url": URL, "editor": True})["ok"])
        self.browser.assert_called_once_with(URL + "#maw-burn-host=" + GRANT)
        with mock.patch.object(sys, "platform", "win32"):
            self.assertEqual(self.api.open_url(REQUEST)["code"], "editor_window_browser")
            self.assertEqual(self.api.start_server({"editorWindow": True})["code"], "editor_window_browser")
        self.launch.assert_not_called()

    def test_only_owned_root_can_be_opened_and_no_invalid_target_is_forwarded_to_browser(self):
        with mock.patch.object(sys, "platform", "win32"):
            for url in ("http://localhost:8250/", "http://127.0.0.1:8251/", URL + "#token",
                        URL + "&path=secret", "http://127.0.0.1:8250/api/project", "https://example.org/"):
                self.assertFalse(self.api.open_url({**REQUEST, "url": url})["ok"])
            self.api._trusted_launcher_source = lambda: False
            self.assertFalse(self.api.open_url(REQUEST)["ok"])
            self.api._trusted_launcher_source = lambda: True
            self.host.owns_editor.return_value = False
            self.assertEqual(self.api.open_url(REQUEST)["code"], "server_no_response")
            self.host.owns_editor.return_value = True
            self.server.poll.return_value = 1
            self.assertFalse(self.api.open_url(REQUEST)["ok"])
        self.host.launch_grant.assert_not_called()
        self.launch.assert_not_called()
        self.browser.assert_not_called()

    def test_failed_launch_waits_for_explicit_same_server_fallback(self):
        with mock.patch.object(sys, "platform", "win32"):
            self.launch.side_effect = OSError("WebView2 missing")
            failure = self.api.open_url(REQUEST)
            self.assertEqual(failure["code"], "editor_window_failed")
            self.assertFalse(self.api._desktop_editor_busy())
            self.browser.assert_not_called()
            request = {"editor": True, "url": URL, "fallbackPid": failure["fallbackPid"]}
            self.server.pid = 324
            self.assertFalse(self.api.open_url(request)["ok"])
            self.browser.assert_not_called()
            self.server.pid = 123
            self.assertTrue(self.api.open_url(request)["ok"])
            self.browser.assert_called_once()
            self.assertEqual(self.host.launch_grant.call_count, 2)

    def test_active_window_vetoes_stop_replacement_and_shutdown_without_cancelling_other_work(self):
        child = mock.Mock(pid=456)
        child.poll.return_value = None
        self.launch.return_value = child
        self.api._emit = mock.Mock()
        with mock.patch.object(sys, "platform", "win32"), mock.patch.object(self.api, "_watch_editor_window"), \
                mock.patch("maw.gui_web.focus_editor_window") as focus, \
                mock.patch("maw.gui_web.terminate_process_tree") as kill:
            self.assertTrue(self.api.open_url(REQUEST)["ok"])
            self.assertTrue(self.api.open_url(REQUEST)["ok"])
            self.launch.assert_called_once_with(self.root, {}, 8250, "en", GRANT, mock.ANY)
            recheck = self.launch.call_args.args[-1]
            self.assertTrue(recheck())
            self.host.owns_editor.return_value = False
            self.assertFalse(recheck())
            focus.assert_called_once_with(child)
            self.assertFalse(self.api.open_url({"url": URL, "editor": True})["ok"])
            self.browser.assert_not_called()
            self.assertEqual(self.api.start_server({})["code"], "editor_window_active")
            self.assertEqual(self.api.stop_server()["code"], "editor_window_active")
            self.assertIs(self.api.shutdown(), False)
            self.assertIs(self.api.server_process, self.server)
            self.assertTrue(self.api._desktop_editor_busy())
            self.host.stop_issuing_grants.assert_not_called()
            kill.assert_not_called()
            self.assertFalse(self.api.cancel_event.is_set() if self.api.cancel_event else False)
        child.wait.return_value = 1
        self.api._watch_editor_window(child)
        self.assertFalse(self.api._desktop_editor_busy())
        self.api._emit.assert_called_with({"type": "editorWindowExited"})
        self.assertIs(self.api.server_process, self.server)

    def test_late_exit_cannot_clear_a_replacement(self):
        current = self.api._desktop_window = mock.Mock()
        self.api._emit = mock.Mock()
        self.api._watch_editor_window(mock.Mock())
        self.assertIs(self.api._desktop_window, current)
        self.api._emit.assert_not_called()

    def test_startup_veto_is_non_blocking_and_does_not_stop_an_external_server_on_exit(self):
        blocked, release = threading.Event(), threading.Event()

        def start(*_):
            blocked.set()
            release.wait(timeout=3)
            return None

        self.launch.side_effect = start
        with mock.patch.object(sys, "platform", "win32"):
            worker = threading.Thread(target=self.api.open_url, args=(REQUEST,))
            worker.start()
            try:
                self.assertTrue(blocked.wait(timeout=2))
                self.assertTrue(self.api._desktop_editor_busy())
                self.assertIs(self.api.shutdown(), False)
                self.host.stop_issuing_grants.assert_not_called()
            finally:
                release.set()
                worker.join(timeout=3)
        self.api.server_process = self.api._native_burn_host = None
        with mock.patch("maw.gui_web._stop_external_maw_server") as stop:
            self.api.shutdown()
            stop.assert_not_called()

    def test_frozen_server_uses_the_same_nondefault_port_as_the_editor(self):
        import maw_gui
        from maw.gui_workflow import build_serve_command

        command = build_serve_command(Path("demo.mosp"), None, 49172, frozen=True)
        with mock.patch.object(maw_gui, "_run_internal_serve", return_value=0) as serve:
            self.assertEqual(maw_gui.main([*command[1:], "--no-open"]), 0)
        args = serve.call_args.args[0]
        self.assertIn("--no-open", args)
        self.assertEqual(args.count("--port"), 1)
        self.assertEqual(args[args.index("--port") + 1], "49172")

    def test_child_token_and_url_never_enter_argv_and_wait_for_readiness(self):
        line = f"8250 en {GRANT}\n"
        self.assertEqual(editor_window._editor_url(line), URL + "&maw-window=1#maw-burn-host=" + GRANT)
        for value in ("0", "65536", "https://example.org", "8250/path", "8250#"):
            with self.assertRaises(ValueError):
                editor_window._editor_url(f"{value} en {GRANT}\n")
        for frozen in (True, False):
            child = mock.Mock(stdin=io.BytesIO(), stdout=io.BytesIO(b"ready\r\n"))
            child.poll.return_value = None
            with mock.patch.object(sys, "frozen", frozen, create=True), \
                    mock.patch.object(subprocess, "Popen", return_value=child) as start:
                self.assertIs(editor_window.launch_editor_window(self.root, {}, 8250, "en", GRANT, lambda: True), child)
                argv = start.call_args.args[0]
                self.assertEqual(argv[-1], "--editor-window")
                self.assertNotIn(GRANT, str(start.call_args))
                self.assertEqual(len(argv), 2 if frozen else 3)
                self.assertEqual(child.stdin.getvalue(), (line + "show\n").encode("ascii"))

    def test_ready_child_never_shown_after_server_ownership_changes(self):
        child = mock.Mock(stdin=mock.Mock(), stdout=io.BytesIO(b"ready\n"))
        child.poll.return_value = None
        with mock.patch.object(subprocess, "Popen", return_value=child):
            self.assertIsNone(editor_window.launch_editor_window(self.root, {}, 8250, "en", GRANT, lambda: False))
        child.stdin.write.assert_called_once()
        child.stdin.close.assert_called_once()
        child.kill.assert_not_called()

    def test_external_stop_cannot_race_new_editor_admission(self):
        self.api.server_process = self.api._native_burn_host = None
        probe, release = threading.Event(), threading.Event()

        def checking(*_, **__):
            probe.set()
            release.wait(timeout=3)
            return True

        with mock.patch("maw.gui_web._wait_for_server", side_effect=checking), \
                mock.patch("maw.gui_web._stop_external_maw_server", return_value=True) as stop:
            worker = threading.Thread(target=self.api.stop_server, args=({"port": 8250},))
            worker.start()
            try:
                self.assertTrue(probe.wait(timeout=2))
                acquired = self.api._stop_server_lock.acquire(blocking=False)
                if acquired:
                    self.api._stop_server_lock.release()
                self.assertFalse(acquired)
                self.assertIs(self.api.shutdown(), False)
                stop.assert_not_called()
            finally:
                release.set()
                worker.join(timeout=3)
            stop.assert_called_once_with(8250)

    def test_missing_webview_and_unready_child_never_receive_show_command(self):
        child = mock.Mock(stdin=mock.Mock(), stdout=io.BytesIO())
        with mock.patch.object(subprocess, "Popen", return_value=child):
            self.assertIsNone(editor_window.launch_editor_window(self.root, {}, 8250, "en", GRANT, lambda: True))
        child.stdin.write.assert_called_once()
        child.stdin.close.assert_called_once()
        child.kill.assert_not_called()
        engine = mock.Mock(renderer="mshtml")
        with mock.patch.object(sys, "platform", "win32"), mock.patch.object(sys, "stdin", io.StringIO(f"8250 en {GRANT}\n")), \
                mock.patch.dict(sys.modules, {"webview": mock.Mock(), "webview.platforms": mock.Mock(winforms=engine)}), \
                mock.patch("maw.editor_window._run_window") as gui:
            self.assertEqual(editor_window.run_editor_window(), 1)
            gui.assert_not_called()
