from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

import maw_gui
from maw.editor_webview import EditorAlreadyOpenError, _bind_project_drop, _CloseController, editor_instance, run_editor_window
from maw.gui_web import LauncherApi, LauncherPaths
from maw.launcher_recent import RecentProjects
from maw.window_frame import WindowFrame
from tests.compact_assertions import CompactContainerAssertions
from tests.test_local_editor_server import server_editor


class EditorWebviewTests(CompactContainerAssertions, unittest.TestCase):
    def test_project_drop_only_accepts_native_files_from_the_guarded_editor(self) -> None:
        class WebMessages:
            def __iadd__(self, handler):
                self.receive = handler
                return self

        class CoreWebView2File:
            def __init__(self, path):
                self.Path = str(path)

        url = "http://127.0.0.1:1234/?maw-webview=1"
        other = "http://127.0.0.1:1234/other"
        view = SimpleNamespace(Source=url, CoreWebView2=mock.Mock(), WebMessageReceived=WebMessages())
        server = mock.Mock()
        server.stage_project_drop.return_value = "once"
        guarded = threading.Event()
        _bind_project_drop(view, server, {url}, guarded)
        dispatch = view.WebMessageReceived.receive
        post = view.CoreWebView2.PostWebMessageAsJson
        project = Path.cwd() / "访谈 10% & 版本.mosp"
        media = Path.cwd() / "原片.mp4"
        files = [CoreWebView2File(project), CoreWebView2File(media)]
        args = SimpleNamespace(Source=url, get_WebMessageAsJson=lambda: '"FilesDropped"',
                               get_AdditionalObjects=lambda: files)
        dispatch(view, args)
        guarded.set()
        args.Source = other
        dispatch(view, args)
        args.Source, view.Source = url, other
        dispatch(view, args)
        view.Source = url
        files[:] = [SimpleNamespace(Path=str(project))]
        dispatch(view, args)
        server.stage_project_drop.assert_not_called()
        post.assert_not_called()
        files[:] = [CoreWebView2File(project), CoreWebView2File(media)]
        dispatch(view, args)
        server.stage_project_drop.assert_called_once_with(project, media)
        self.assertEqual(json.loads(post.call_args.args[0]), {
            "type": "mawe-project-drop", "name": project.name, "ticket": "once",
        })
        post.reset_mock()
        with tempfile.TemporaryDirectory() as tmp:
            local = Path(tmp) / "原片 1.MOV"
            local.write_bytes(b"video")
            files[:] = [CoreWebView2File(local)]
            guarded.clear()
            dispatch(view, args)
            guarded.set()
            args.Source = other
            dispatch(view, args)
            args.Source = url
            post.assert_not_called()
            dispatch(view, args)
            post.assert_called_once()
            self.assertEqual(json.loads(post.call_args.args[0]), {
                "type": "mawe-media-file", "path": str(local), "name": local.name,
                "size": 5, "lastModified": local.stat().st_mtime_ns // 1_000_000,
            })
            server.stage_project_drop.assert_called_once_with(project, media)

    def test_recovery_http_rejects_cross_origin_bad_token_and_client_paths(self) -> None:
        with tempfile.TemporaryDirectory() as directory, mock.patch.dict(os.environ, {"MAW_APP_DATA_ROOT": directory}):
            blank = server_editor.load_blank_project(None)
            with server_editor.EditorServer(("127.0.0.1", 0), blank) as server:
                thread = threading.Thread(target=server.serve_forever, daemon=True)
                thread.start()
                origin = f"http://127.0.0.1:{server.server_address[1]}"

                def post(body, *, source=origin, token=server.request_token):
                    url = origin + "/api/project/recovery"
                    req = Request(url, json.dumps(body).encode(), headers={
                        "Origin": source, "X-MAW-Request-Token": token, "Content-Type": "application/json",
                    })
                    try:
                        with urlopen(req, timeout=5) as response:
                            return response.status, json.load(response)
                    except HTTPError as error:
                        with error:
                            return error.code, json.load(error)

                try:
                    self.assertEqual(post({"action": "list"}, source="http://example.invalid")[0], 403)
                    self.assertEqual(post({"action": "list"}, token="wrong")[0], 403)
                    self.assertEqual(post({"action": "list", "path": "somewhere"})[0], 400)
                    self.assertEqual(post({"action": "load", "draft_id": "../elsewhere", "revision": 1})[0], 400)
                    self.assertEqual(post({"action": "list"}), (200, {"ok": True, "drafts": []}))
                    with mock.patch.object(server_editor.RecoveryDrafts, "list", side_effect=server_editor.DraftPrivacyError):
                        status, payload = post({"action": "list"})
                    self.assertEqual(status, 403)
                    self.assertEqual(payload["code"], "draft_privacy")
                    project = server_editor.make_project([{"id": "cue", "start": 0, "end": 200, "text": "current edit"}])
                    export = {"action": "export", "project": project}
                    self.assertEqual(post({**export, "path": "../outside.mosp"})[0], 400)
                    self.assertEqual(post({**export, "filename": "chosen.mosp"})[0], 400)
                    self.assertEqual(post(export, token="wrong")[0], 403)
                    status, payload = post(export)
                    self.assertEqual(status, 200)
                    copy = Path(payload["path"])
                    self.assertEqual(copy.parent, Path(directory).resolve() / "editor-recovery")
                    self.assertEqual(copy.suffix, ".mosp")
                    self.assertEqual(json.loads(copy.read_bytes())["tracks"][0]["segments"][0]["text"], "current edit")
                    self.assertEqual(post({"action": "list"}), (200, {"ok": True, "drafts": []}))
                finally:
                    server.shutdown()
                    thread.join(timeout=5)

    def test_two_servers_cannot_overwrite_a_newer_project_from_a_stale_binding(self) -> None:
        with tempfile.TemporaryDirectory() as directory, mock.patch.dict(os.environ, {"MAW_APP_DATA_ROOT": directory}):
            path = Path(directory) / "shared.mosp"
            make_project = server_editor.make_project
            original = make_project([{"id": "cue", "start": 0, "end": 100, "text": "original"}])
            path.write_text(json.dumps(original), encoding="utf-8")
            args = (path, None, None)
            first = server_editor.load_project(*args, no_waveform=True, peaks_per_second=1)
            second = server_editor.load_project(*args, no_waveform=True, peaks_per_second=1)
            with (
                server_editor.EditorServer(("127.0.0.1", 0), first) as browser,
                server_editor.EditorServer(("127.0.0.1", 0), second) as desktop,
            ):
                edited = make_project([{"id": "cue", "start": 0, "end": 100, "text": "browser edit"}])
                outside_backup = Path(directory) / "other-file"
                outside_backup.write_bytes(b"not a project backup")
                os.link(outside_backup, path.with_suffix(".mosp.bak"))
                browser.save_project(edited)
                latest = path.read_bytes()
                self.assertEqual(outside_backup.read_bytes(), b"not a project backup")
                self.assertEqual(json.loads(path.with_suffix(".mosp.bak").read_bytes()), original)
                with self.assertRaises(server_editor.ProjectRevisionConflict):
                    desktop.save_project(original)
                self.assertEqual(path.read_bytes(), latest)
                existing = Path(directory) / "existing.mosp"
                existing.write_bytes(b"must not be overwritten")
                with self.assertRaises(server_editor.SaveProjectError):
                    desktop.save_project(original, existing.name)
                self.assertEqual(existing.read_bytes(), b"must not be overwritten")
                desktop.save_project(original, "separate.mosp")
                browser.save_project(edited)  # Its own previous write is the new baseline.

    def test_unreadable_history_cannot_interrupt_project_loading_or_switching(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            path = root / "settings.json"
            paths = [root / name for name in ("first.mosp", "second.mosp")]
            for project in paths:
                project.write_text(json.dumps(server_editor.make_project([])), encoding="utf-8")
            loaded = server_editor.load_project(paths[0], None, None, no_waveform=True, peaks_per_second=1)
            for invalid in (b"invalid", b"[]"):
                with self.subTest(invalid=invalid), server_editor.EditorServer(
                    ("127.0.0.1", 0), server_editor.load_blank_project(None), settings_path=path,
                ) as server:
                    server.settings = server_editor.remember_project(server.settings, paths[1])
                    path.write_bytes(invalid)
                    server._load_initial_project(lambda progress: loaded)
                    self.assertEqual(server.startup_status, "ready")
                    self.assertEqual(server.project.json_path, paths[0])
                    server.open_recent_project(str(paths[1]))
                    self.assertEqual(server.project.json_path, paths[1])
                    self.assertEqual(path.read_bytes(), invalid)

    def test_edit_does_not_replace_settings_that_cannot_be_read(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "settings.json"
            blank = server_editor.load_blank_project(None)
            with server_editor.EditorServer(("127.0.0.1", 0), blank, settings_path=path) as server:
                server.save_workspace("Keep", {"navigation": {}}, overwrite=False)
                before = path.read_bytes()
                with mock.patch.object(Path, "read_text", side_effect=PermissionError("busy")):
                    with self.assertRaises(PermissionError):
                        server.set_auto_open_last_project(False)
                self.assertEqual(path.read_bytes(), before)
                self.assertIn("Keep", server.settings.saved_workspaces)
                for source in (b"invalid", b"[]"):
                    path.write_bytes(source)
                    with self.assertRaises((OSError, ValueError)):
                        server.set_auto_open_last_project(False)
                    self.assertEqual(path.read_bytes(), source)

    def test_webview_preferences_survive_restart_without_accepting_unknown_keys(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "settings.json"
            blank = server_editor.load_blank_project(None)
            with server_editor.EditorServer(("127.0.0.1", 0), blank, settings_path=path) as first:
                first.set_ai_preferences({"aiEnabled": True})
                first.set_ai_preferences({"aiAssistant": True})
                first.set_webview_preferences({"mawe.language": "ja", "mawe.ai.review.internal": "false"})
                first.set_webview_preferences({"moy.asr.editor.shortcuts.v1": '{"play":["F2"]}'})
                for patch in [{"requestToken": "private"}, {"unknown": "x"}, {"mawe.language": False}]:
                    with self.assertRaises(ValueError):
                        first.set_webview_preferences(patch)
                with self.assertRaises(ValueError):
                    first.set_ai_preferences({"aiEnabled": "false"})
            saved = server_editor.read_server_settings(path)
            self.assertEqual(saved.ai_preferences, {"aiEnabled": True, "aiAssistant": True})
            self.assertEqual(saved.webview_preferences, {
                "mawe.language": "ja", "mawe.ai.review.internal": "false", "moy.asr.editor.shortcuts.v1": '{"play":["F2"]}',
            })

    def test_two_servers_update_only_their_own_settings_fields(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            path = root / "settings.json"
            blank = server_editor.load_blank_project(None)
            with (
                server_editor.EditorServer(("127.0.0.1", 0), blank, settings_path=path) as browser,
                server_editor.EditorServer(("127.0.0.1", 0), blank, settings_path=path) as desktop,
            ):
                browser.set_auto_open_last_project(False)
                browser.save_workspace("Browser", {"navigation": {}}, overwrite=False)
                desktop.remember_project(root / "desktop.mosp")
                desktop.save_workspace("Desktop", {"navigation": {}}, overwrite=False)
                browser.remember_project(root / "browser.mosp")
                saved = server_editor.read_server_settings(path)
                self.assertFalse(saved.auto_open_last_project)
                self.assertEqual(set(saved.saved_workspaces), {"Browser", "Desktop"})
                self.assertEqual([project.name for project in saved.recent_projects], ["browser.mosp", "desktop.mosp"])

    def test_skipped_onboarding_does_not_overwrite_completion_from_another_server(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "settings.json"
            blank = server_editor.load_blank_project(None)
            with (
                server_editor.EditorServer(("127.0.0.1", 0), blank, settings_path=path) as first,
                server_editor.EditorServer(("127.0.0.1", 0), blank, settings_path=path) as second,
            ):
                first.set_onboarding_status("completed")
                second.set_onboarding_status("skipped")
                self.assertEqual(server_editor.read_server_settings(path).onboarding_status, "completed")

    def test_second_server_refreshes_settings_when_serving_a_page(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "settings.json"
            blank = server_editor.load_blank_project(None)
            with (
                server_editor.EditorServer(("127.0.0.1", 0), blank, settings_path=path) as first,
                server_editor.EditorServer(("127.0.0.1", 0), blank, settings_path=path) as second,
            ):
                first.save_workspace("PR484_workspace_unique_72b9", {"navigation": {}}, overwrite=False)
                thread = threading.Thread(target=second.serve_forever, daemon=True)
                thread.start()
                try:
                    with urlopen(f"http://127.0.0.1:{second.server_address[1]}/", timeout=10) as response:
                        self.assertIn("PR484_workspace_unique_72b9", response.read().decode("utf-8"))
                    first.delete_workspace("PR484_workspace_unique_72b9")
                    with urlopen(f"http://127.0.0.1:{second.server_address[1]}/", timeout=10) as response:
                        self.assertNotIn("PR484_workspace_unique_72b9", response.read().decode("utf-8"))
                finally:
                    second.shutdown()
                    thread.join(timeout=5)

    def test_webview_updates_launcher_history_after_project_load_if_enabled(self) -> None:
        with tempfile.TemporaryDirectory() as directory, mock.patch.dict(os.environ, {"MAW_APP_DATA_ROOT": directory}):
            root = Path(directory)
            project = root / "project.mosp"
            project.write_text(json.dumps(server_editor.make_project([])), encoding="utf-8")
            history = RecentProjects(root / "launcher-recent-projects.json")

            def start(server: server_editor.EditorServer, _lang: str) -> None:
                self.assertEqual(history.get()["entries"], [])
                self.assertTrue(server.start_project_load())
                server.startup_thread.join(timeout=5)
                self.assertEqual(server.startup_status, "ready")

            args = ["--desktop-editor", "--no-waveform", str(project)]
            with mock.patch("maw.editor_webview.run_editor_window", side_effect=start):
                history.update({"action": "enabled", "enabled": False})
                self.assertEqual(maw_gui.main(args), 0)
                self.assertEqual(history.get()["entries"], [])
                history.update({"action": "enabled", "enabled": True})
                self.assertEqual(maw_gui.main(args), 0)
            self.assertEqual([entry["path"] for entry in history.get()["entries"]], [str(project)])

    def test_existing_editor_lock_rejects_second_launch_and_allows_reopen(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "editor.lock"
            with editor_instance(path):
                with self.assertRaises(EditorAlreadyOpenError), editor_instance(path):
                    self.fail("Second editor acquired the lock")
            with editor_instance(path):
                self.assertTrue(path.exists())

    def test_webview_entry_serves_the_real_editor_without_a_browser_or_native_bridge(self) -> None:
        window = mock.Mock()
        window.events.closing = mock.MagicMock()
        window.events.before_show = mock.MagicMock()
        view = SimpleNamespace(settings={}, create_window=mock.Mock(return_value=window), start=mock.Mock())
        platforms = SimpleNamespace(winforms=SimpleNamespace(renderer="edgechromium"))

        def start(**_kwargs: object) -> None:
            url = view.create_window.call_args.kwargs["url"]
            self.assertRegex(url, r"^http://127\.0\.0\.1:\d+/\?lang=en&maw-webview=1$")
            status_url = url.split("?", 1)[0] + "api/startup-status"
            with urlopen(status_url, timeout=3) as response:
                self.assertEqual(json.load(response)["status"], "ready")
            with urlopen(url, timeout=10) as response:
                self.assertEqual(response.status, 200)

        view.start.side_effect = start
        with tempfile.TemporaryDirectory() as temp, mock.patch.dict(
            os.environ, {"MAW_APP_DATA_ROOT": temp},
        ), mock.patch.dict(sys.modules, {"webview": view, "webview.platforms": platforms}), mock.patch("webbrowser.open") as browser:
            previous = Path(temp) / "previous.mosp"
            previous.touch()
            server_editor.write_server_settings(
                server_editor.default_settings_path(),
                server_editor.ServerSettings(recent_projects=(server_editor.RecentProject(previous, previous.name),)),
            )
            self.assertEqual(maw_gui.main(["--desktop-editor", "--blank", "--lang", "en"]), 0)
            browser.assert_not_called()

        kwargs = view.create_window.call_args.kwargs
        self.assertEqual((kwargs["width"], kwargs["height"]), (1920, 1080))
        self.assertTrue(kwargs["confirm_close"])
        self.assertNotIn("js_api", kwargs)
        if sys.platform == "win32":
            self.assertFalse(window.expose.call_args.args[0]())
        else:
            window.expose.assert_not_called()
        self.assertTrue(view.settings["ALLOW_DOWNLOADS"])
        with self.assertRaises(URLError), urlopen(kwargs["url"], timeout=1):
            self.fail("Server survived the Editor window")

    def test_webview_accepts_each_launcher_locale_and_retains_system_choice(self) -> None:
        for lang, prompt in (("ja", "閉じ"), ("zh-TW", "關閉"), ("en", "Close"), ("zh", "关闭")):
            with self.subTest(lang=lang), tempfile.TemporaryDirectory() as directory, mock.patch.dict(
                os.environ, {"MAW_APP_DATA_ROOT": directory},
            ):
                window = mock.MagicMock()
                view = SimpleNamespace(settings={}, create_window=mock.Mock(return_value=window), start=mock.Mock())
                platforms = SimpleNamespace(winforms=SimpleNamespace(renderer="edgechromium"))
                with mock.patch.dict(sys.modules, {"webview": view, "webview.platforms": platforms}):
                    args = ["--desktop-editor", "--blank", "--lang", lang]
                    self.assertEqual(maw_gui.main(args), 0)
                    options = view.create_window.call_args.kwargs
                    self.assertEqual(view.create_window.call_args.args[0], {
                        "ja": "MAWE 字幕エディター", "zh-TW": "墨嗷字幕編輯器",
                        "en": "MAWE Subtitle Editor", "zh": "墨嗷字幕编辑器",
                    }[lang])
                    self.assertIn(f"?lang={lang}&maw-webview=1", options["url"])
                    self.assertIn(prompt, options["localization"]["global.quitConfirmation"])
                    if lang == "ja":
                        self.assertEqual(maw_gui.main([args[0], "--follow-system-language", *args[1:]]), 0)
                        options = view.create_window.call_args.kwargs
                        self.assertIn("?lang=system&maw-webview=1", options["url"])
                        self.assertIn(prompt, options["localization"]["global.quitConfirmation"])

    def test_native_close_vetoes_until_bridge_confirms_and_retries_failure(self) -> None:
        class ClosingEvent:
            def __iadd__(self, handler):
                self.handler = handler
                return self

        event = ClosingEvent()
        navigation = ClosingEvent()
        window = mock.Mock()
        window.events.closing = event
        window.events.closed = threading.Event()
        window.events.before_show = ClosingEvent()
        window.native.webview.NavigationStarting = navigation
        window.get_current_url.return_value = 'http://127.0.0.1:1234/?maw-webview=1'
        view = SimpleNamespace(settings={}, create_window=mock.Mock(return_value=window), start=mock.Mock())
        platforms = SimpleNamespace(winforms=SimpleNamespace(renderer="edgechromium"))
        server = mock.Mock()
        server.server_address = ("127.0.0.1", 1234)
        callbacks = []
        requested = threading.Event()

        def evaluate(_script, callback=None):
            if '.request(' in _script:
                callbacks.append(callback)
                requested.set()

        window.evaluate_js.side_effect = evaluate

        def start(**_kwargs):
            window.events.before_show.handler()
            attest = window.expose.call_args.args[0]
            ready = window.expose.call_args.args[-1]
            self.assertEqual(ready.__name__, 'editor_close_ready')
            self.assertTrue(attest())
            update_title = window.expose.call_args.args[1]
            window.localization = {'global.quitConfirmation': 'Close the editor?'}
            update_title('zh-CN')
            update_title('arbitrary text')
            self.assertEqual(window.localization['global.quitConfirmation'], '关闭编辑器？未保存的更改可能会丢失。')
            window.set_title.assert_called_once_with('墨嗷字幕编辑器')
            window.get_current_url.return_value = 'http://127.0.0.1:1234/untrusted'
            self.assertFalse(attest())
            update_title('en')
            self.assertEqual(window.localization['global.quitConfirmation'], '关闭编辑器？未保存的更改可能会丢失。')
            window.set_title.assert_called_once_with('墨嗷字幕编辑器')
            pick = window.expose.call_args.args[3]
            choose_folder = window.expose.call_args.args[4]
            self.assertIsNone(pick("draft.mosp"))
            self.assertIsNone(choose_folder())
            window.create_file_dialog.assert_not_called()
            with mock.patch("maw.window_frame.WindowFrame.dispatch") as dispatch:
                self.assertIsNone(window.expose.call_args.args[2]("close"))
                dispatch.assert_not_called()
            window.get_current_url.return_value = 'http://127.0.0.1:1234/?maw-webview=1'
            view.FileDialog = SimpleNamespace(SAVE=30, FOLDER=20)
            window.create_file_dialog.return_value = None
            self.assertIsNone(choose_folder())
            window.create_file_dialog.assert_called_once_with(view.FileDialog.FOLDER)
            directory = tempfile.gettempdir()
            window.create_file_dialog.return_value = (directory,)
            self.assertEqual(choose_folder(), {"path": directory})

            def navigate_away(_kind):
                window.get_current_url.return_value = "http://127.0.0.1:1234/untrusted"
                return (directory,)

            window.create_file_dialog.side_effect = navigate_away
            self.assertIsNone(choose_folder())
            window.get_current_url.return_value = 'http://127.0.0.1:1234/?maw-webview=1'
            window.create_file_dialog.side_effect = None
            window.create_file_dialog.return_value = None
            self.assertIsNone(pick("../draft.mosp"))
            self.assertEqual(window.create_file_dialog.call_args.kwargs["save_filename"], "Untitled.mosp")
            server.stage_draft_save.assert_not_called()
            target = Path(tempfile.gettempdir()) / "draft.mosp"
            window.create_file_dialog.return_value = (str(target),)
            server.stage_draft_save.return_value = "ticket"
            self.assertEqual(pick("draft.mosp"), {"name": target.name, "path": str(target), "ticket": "ticket"})
            server.stage_draft_save.assert_called_once_with(target)
            docs = "https://moyf.github.io/moys-asr-workflow/docs/"
            with mock.patch("webbrowser.open") as external:
                link = SimpleNamespace(Uri=docs, Cancel=False)
                navigation.handler(None, link)
                self.assertTrue(link.Cancel)
                external.assert_called_once_with(docs)
                for invalid in (docs + "?redirect=untrusted", docs + "../", "file:///local", "https://example.invalid/"):
                    blocked_link = SimpleNamespace(Uri=invalid, Cancel=False)
                    navigation.handler(None, blocked_link)
                    self.assertTrue(blocked_link.Cancel)
                window.get_current_url.return_value = "http://127.0.0.1:1234/other"
                navigation.handler(None, link)
                external.assert_called_once_with(docs)
                window.get_current_url.return_value = 'http://127.0.0.1:1234/?maw-webview=1'
            blocked = SimpleNamespace(Uri='https://example.invalid/', Cancel=False)
            navigation.handler(None, blocked)
            self.assertTrue(blocked.Cancel)
            blocked_on_error = SimpleNamespace(Uri='https://example.invalid/', Cancel=False)
            with mock.patch.object(_CloseController, 'navigation_started', side_effect=RuntimeError('failed')):
                with self.assertRaises(RuntimeError):
                    navigation.handler(None, blocked_on_error)
            self.assertTrue(blocked_on_error.Cancel)
            allowed = SimpleNamespace(Uri='http://127.0.0.1:1234/?maw-webview=1', Cancel=False)
            navigation.handler(None, allowed)
            self.assertFalse(allowed.Cancel)
            # A failed page bootstrap cannot answer close requests. Keep WinForms'
            # confirmation until the trusted page has installed its own handler.
            self.assertTrue(event.handler())
            self.assertTrue(window.confirm_close)
            self.assertFalse(requested.is_set())
            ready()
            self.assertTrue(window.confirm_close)  # Do not change an in-progress native confirmation.
            self.assertFalse(event.handler())
            self.assertFalse(window.confirm_close)
            self.assertTrue(requested.wait(3))
            self.assertFalse(event.handler())
            self.assertEqual(len(callbacks), 1)
            callbacks.pop()(False)
            requested.clear()
            self.assertFalse(event.handler())
            self.assertTrue(requested.wait(3))
            callbacks.pop()(True)
            for _ in range(100):
                if window.destroy.called:
                    break
                threading.Event().wait(.01)
            window.destroy.assert_called_once()
            self.assertTrue(event.handler())
            window.events.closed.set()
            self.assertFalse(event.handler())

        view.start.side_effect = start
        with mock.patch.dict(sys.modules, {"webview": view, "webview.platforms": platforms}), mock.patch("maw.editor_webview.sys.platform", "win32"):
            run_editor_window(server, "en")

    def test_close_timeout_retry_and_late_callbacks(self) -> None:
        callbacks = []
        window = mock.Mock()
        def evaluate(script, callback=None):
            if '.request(' in script:
                callbacks.append(callback)
        window.evaluate_js.side_effect = evaluate
        controller = _CloseController(window, lambda: True, timeout=.1, interval=.02)
        self.assertFalse(controller.closing())
        for _ in range(100):
            if callbacks and controller.current is None:
                break
            threading.Event().wait(.01)
        self.assertIsNone(controller.current)
        old = callbacks[0]
        self.assertFalse(controller.closing())
        for _ in range(100):
            if len(callbacks) == 2:
                break
            threading.Event().wait(.005)
        old(True)
        old(False)
        self.assertIsNotNone(controller.current)
        window.destroy.assert_not_called()
        callbacks[1](True)
        for _ in range(100):
            if window.destroy.called:
                break
            threading.Event().wait(.005)
        window.destroy.assert_called_once()
        controller.stop()

    def test_close_rejects_untrusted_page_and_rechecks_after_decision(self) -> None:
        callbacks = []
        trusted = [False]
        window = mock.Mock()
        window.evaluate_js.side_effect = lambda script, callback=None: callbacks.append(callback) if '.request(' in script else None
        controller = _CloseController(window, lambda: trusted[0], timeout=1, interval=.05)
        self.assertFalse(controller.closing())
        for _ in range(100):
            if controller.current is None:
                break
            threading.Event().wait(.005)
        self.assertEqual(callbacks, [])
        trusted[0] = True
        controller.closing()
        for _ in range(100):
            if callbacks:
                break
            threading.Event().wait(.005)
        trusted[0] = False
        callbacks[0](True)
        for _ in range(100):
            if controller.current is None:
                break
            threading.Event().wait(.005)
        window.destroy.assert_not_called()
        controller.stop()

    def test_heartbeat_keeps_a_long_user_decision_alive(self) -> None:
        callbacks = []
        window = mock.Mock()
        def evaluate(script, callback=None):
            if '.request(' in script:
                callbacks.append(callback)
            elif '.ping(' in script:
                callback(True)
        window.evaluate_js.side_effect = evaluate
        controller = _CloseController(window, lambda: True, timeout=.12, interval=.02)
        controller.closing()
        threading.Event().wait(.4)
        self.assertIsNotNone(controller.current)
        self.assertEqual(len(callbacks), 1)
        callbacks[0](False)
        controller.stop()

    def test_navigation_invalidates_pending_close_and_late_accept(self) -> None:
        callbacks = []
        window = mock.Mock()
        window.evaluate_js.side_effect = lambda script, callback=None: callbacks.append(callback) if '.request(' in script else None
        controller = _CloseController(window, lambda: True, timeout=1, interval=.05)
        controller.closing()
        for _ in range(100):
            if callbacks:
                break
            threading.Event().wait(.005)
        controller.navigation_started()
        callbacks[0](True)
        threading.Event().wait(.05)
        window.destroy.assert_not_called()
        self.assertIsNone(controller.current)
        controller.stop()

    def test_windows_rejects_mshtml_before_creating_a_window(self) -> None:
        view = SimpleNamespace(create_window=mock.Mock(), start=mock.Mock())
        platforms = SimpleNamespace(winforms=SimpleNamespace(renderer="mshtml"))
        with mock.patch("maw.editor_webview.sys.platform", "win32"), mock.patch.dict(
            sys.modules, {"webview": view, "webview.platforms": platforms},
        ):
            with self.assertRaisesRegex(RuntimeError, "WebView2.*repair.*Runtime"):
                run_editor_window(mock.Mock(), "en")
        view.create_window.assert_not_called()
        view.start.assert_not_called()

    def test_mac_integrated_frame_preserves_standard_buttons(self) -> None:
        window = mock.MagicMock()
        loaded = window.events.loaded
        window.native.styleMask.return_value = 7
        appkit = SimpleNamespace(NSFullSizeContentViewWindowMask=8, NSWindowTitleHidden=1)
        with mock.patch.dict(sys.modules, {"AppKit": appkit}), mock.patch.object(sys, "platform", "darwin"):
            WindowFrame(window, "integrated").prepare()
        window.native.setStyleMask_.assert_called_once_with(15)
        window.native.setTitlebarAppearsTransparent_.assert_called_once_with(True)
        window.native.standardWindowButton_.assert_not_called()
        loaded.__iadd__.call_args.args[0]()
        self.assertIn("macTitlebar", window.evaluate_js.call_args.args[0])

    def test_frame_waits_for_webview_support_and_restores_native_on_reload(self) -> None:
        window = mock.MagicMock()
        view = window.native.webview
        initialized = view.CoreWebView2InitializationCompleted
        loading = view.CoreWebView2.ContentLoading
        frame = WindowFrame(window, "integrated")
        with mock.patch.object(sys, "platform", "win32"):
            frame.prepare()
            self.assertFalse(frame._drag_ready)
            ready = initialized.__iadd__.call_args.args[0]
            ready(view, SimpleNamespace(IsSuccess=True))
            self.assertTrue(view.CoreWebView2.Settings.IsNonClientRegionSupportEnabled)
            self.assertTrue(frame._drag_ready)
            restore = mock.Mock()
            frame._restore = restore
            loading.__iadd__.call_args.args[0](None, None)
            restore.assert_called_once()
            self.assertIsNone(frame._restore)

    def test_non_windows_keeps_original_native_confirmation_without_close_api(self) -> None:
        for platform in ('darwin', 'linux'):
            with self.subTest(platform=platform):
                window = mock.Mock()
                view = SimpleNamespace(settings={}, create_window=mock.Mock(return_value=window), start=mock.Mock())
                server = mock.Mock()
                server.server_address = ('127.0.0.1', 1234)
                with mock.patch.dict(sys.modules, {'webview': view}), mock.patch('maw.editor_webview.sys.platform', platform):
                    run_editor_window(server, 'en')
                kwargs = view.create_window.call_args.kwargs
                self.assertTrue(kwargs['confirm_close'])
                self.assertNotIn('js_api', kwargs)
                self.assertEqual(kwargs['localization']['global.quitConfirmation'], 'Close the editor? Unsaved changes may be lost.')
                view.start.assert_called_once_with(gui=None, debug=False)
                window.expose.assert_not_called()
                window.evaluate_js.assert_not_called()

    def test_guard_failure_falls_back_to_native_confirmation_without_bridge_access(self) -> None:
        class Handler:
            def __iadd__(self, handler):
                self.handler = handler
                return self
        window = mock.Mock()
        window.events.before_show = Handler()
        window.events.closing = Handler()
        window.events.closed = threading.Event()
        window.native.webview.NavigationStarting = None
        window.get_current_url.return_value = 'http://127.0.0.1:1234/?maw-webview=1'
        view = SimpleNamespace(settings={'ALLOW_FILE_URLS': True, 'OPEN_EXTERNAL_LINKS_IN_BROWSER': True}, create_window=mock.Mock(return_value=window), start=mock.Mock())
        platforms = SimpleNamespace(winforms=SimpleNamespace(renderer='edgechromium'))
        server = mock.Mock()
        server.server_address = ('127.0.0.1', 1234)
        def start(**_kwargs):
            window.events.before_show.handler()
            self.assertTrue(window.confirm_close)
            self.assertTrue(window.events.closing.handler())
            self.assertFalse(window.expose.call_args.args[0]())
            window.evaluate_js.assert_not_called()
            self.assertTrue(view.settings['ALLOW_FILE_URLS'])
            self.assertTrue(view.settings['OPEN_EXTERNAL_LINKS_IN_BROWSER'])
        view.start.side_effect = start
        with mock.patch.dict(sys.modules, {'webview': view, 'webview.platforms': platforms}), mock.patch('maw.editor_webview.sys.platform', 'win32'):
            run_editor_window(server, 'en')

    def test_missing_native_expose_falls_back_to_original_confirmation(self) -> None:
        window = mock.Mock()
        window.expose.side_effect = AttributeError('unsupported')
        view = SimpleNamespace(settings={}, create_window=mock.Mock(return_value=window), start=mock.Mock())
        platforms = SimpleNamespace(winforms=SimpleNamespace(renderer='edgechromium'))
        server = mock.Mock()
        server.server_address = ('127.0.0.1', 1234)
        with mock.patch.dict(sys.modules, {'webview': view, 'webview.platforms': platforms}), mock.patch('maw.editor_webview.sys.platform', 'win32'):
            run_editor_window(server, 'zh')
        self.assertTrue(view.create_window.call_args.kwargs['confirm_close'])
        self.assertEqual(view.create_window.call_args.kwargs['localization']['global.quitConfirmation'], '关闭编辑器？未保存的更改可能会丢失。')
        window.evaluate_js.assert_not_called()
        self.assertEqual(view.create_window.call_args.args[0], "墨嗷字幕编辑器")
        icon = Path(__file__).resolve().parents[1] / "assets" / "mose.ico"
        self.assertTrue(icon.is_file())
        view.start.assert_called_once_with(gui="edgechromium", icon=str(icon), debug=False)

    def test_editor_inherits_launcher_debug_and_auto_open_only_from_launch_flags(self) -> None:
        with tempfile.TemporaryDirectory() as temp, mock.patch.dict(os.environ, {"MAW_APP_DATA_ROOT": temp}):
            root = Path(temp)
            paths = LauncherPaths(root=root, env_path=root / "unused.env", launcher_html=root / "launcher.html")
            for debug, devtools in ((False, False), (True, False), (True, True)):
                with self.subTest(debug=debug, devtools=devtools):
                    api = LauncherApi(paths=paths, webview_editor=True, editor_debug=debug, editor_devtools=devtools)
                    with mock.patch("maw.gui_web.subprocess.Popen") as popen:
                        popen.return_value.wait.return_value = 0
                        self.assertTrue(api.open_webview_editor({
                            "blank": True, "guiLang": "system", "uiLocale": "en", "debug": True, "devtools": True,
                        })["ok"])
                        command = popen.call_args.args[0]
                    view = SimpleNamespace(settings={}, create_window=mock.MagicMock(), start=mock.Mock())
                    platforms = SimpleNamespace(winforms=SimpleNamespace(renderer="edgechromium"))
                    with mock.patch.dict(sys.modules, {"webview": view, "webview.platforms": platforms}):
                        self.assertEqual(maw_gui.main(command[command.index("--desktop-editor"):]), 0)
                    self.assertEqual(view.start.call_args.kwargs["debug"], debug)
                    self.assertEqual(view.settings["OPEN_DEVTOOLS_IN_DEBUG"], devtools)
                    self.assertIn("?lang=system&maw-webview=1", view.create_window.call_args.kwargs["url"])

    def test_implicit_desktop_routes_start_webview_and_respect_single_instance(self) -> None:
        with tempfile.TemporaryDirectory() as temp, mock.patch.dict(
            os.environ, {"MAW_APP_DATA_ROOT": temp},
        ), mock.patch("maw.editor_webview.run_editor_window") as run, mock.patch("webbrowser.open") as browser:
            self.assertEqual(maw_gui.main(["--serve", "--blank", "--port", "0"]), 0)
            self.assertTrue(run.call_args.args[0].desktop_window)
            with editor_instance(Path(temp) / "webview-editor.lock"):
                self.assertEqual(maw_gui.main(["--serve", "--blank", "--port", "0"]), 1)
            run.assert_called_once()
            browser.assert_not_called()

    def test_legacy_browser_shortcut_also_uses_webview(self) -> None:
        for argv, enabled in (([], True), (["--webview-editor"], True), (["--browser-editor"], True)):
            with self.subTest(argv=argv), mock.patch("maw.gui_web.run_app") as launcher:
                self.assertTrue(maw_gui._is_gui_invocation(argv))
                self.assertEqual(maw_gui.main(argv), 0)
                launcher.assert_called_once_with(debug=False, devtools=False, server_port=None, webview_editor=enabled)

    def test_launcher_spawns_detached_editor_with_selected_project_and_media(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            project = root / "project with spaces.mosp"
            media = root / "media with spaces.mp4"
            project.write_text("{}", encoding="utf-8")
            media.touch()
            paths = LauncherPaths(root=root, env_path=root / ".env", launcher_html=root / "launcher.html")
            payload = {"jsonPath": str(project), "mediaPath": str(media), "rememberMedia": True, "guiLang": "en"}
            with mock.patch("maw.gui_web._independent_app_child_environment", return_value={}), mock.patch(
                "maw.gui_web.subprocess.Popen",
            ) as popen:
                self.assertFalse(LauncherApi(paths=paths).open_webview_editor(payload)["ok"])
                api = LauncherApi(paths=paths, webview_editor=True)
                popen.return_value.poll.return_value = None
                popen.return_value.wait.return_value = 0
                self.assertEqual(api.open_webview_editor(payload), {"ok": True})
                self.assertEqual(api.open_webview_editor(payload)["code"], "webview_editor_already_open")
                popen.assert_called_once()
                command = popen.call_args.args[0]
                self.assertEqual(command[2:], [
                    "--desktop-editor", "--lang", "en", "--media", str(media.resolve()),
                    "--remember-media", "--", str(project.resolve()),
                ])
                popen.return_value.poll.return_value = 0
                self.assertEqual(api.open_webview_editor({"blank": True, "guiLang": "en"}), {"ok": True})
                self.assertEqual(popen.call_args.args[0][2:], ["--desktop-editor", "--lang", "en", "--blank"])
                self.assertEqual(api.open_webview_editor({
                    "blank": True, "guiLang": "system", "uiLocale": "zh-TW",
                }), {"ok": True})
                self.assertEqual(popen.call_args.args[0][2:], [
                    "--desktop-editor", "--follow-system-language", "--lang", "zh-TW", "--blank",
                ])

    @unittest.skipUnless(os.name == "nt", "Windows console handling")
    def test_blank_editor_uses_windowed_python_and_no_console_fallback(self) -> None:
        with tempfile.TemporaryDirectory() as temp, mock.patch("maw.gui_web.subprocess.Popen") as popen:
            root = Path(temp)
            paths = LauncherPaths(root, root / ".env", root / "launcher.html")
            popen.return_value.wait.return_value = 0
            (root / "pythonw.exe").touch()
            for frozen, exe, expected in (
                (False, "python.exe", "pythonw.exe"),
                (True, "MAW.exe", "MAW.exe"),
                (False, "other.exe", "other.exe"),
            ):
                with self.subTest(exe=exe), mock.patch.object(sys, "executable", str(root / exe)), mock.patch.object(
                    sys, "frozen", frozen, create=True,
                ):
                    api = LauncherApi(paths=paths, webview_editor=True)
                    self.assertTrue(api.open_webview_editor({"blank": True})["ok"])
                    self.assertEqual(popen.call_args.args[0][0], str(root / expected))
                    self.assertEqual(
                        popen.call_args.kwargs["creationflags"],
                        subprocess.CREATE_NEW_PROCESS_GROUP | subprocess.CREATE_NO_WINDOW,
                    )

    def test_launcher_validates_project_and_media_before_spawning_webview(self) -> None:
        with tempfile.TemporaryDirectory() as temp, mock.patch("maw.gui_web.subprocess.Popen") as popen:
            root = Path(temp)
            api = LauncherApi(paths=LauncherPaths(root, root / ".env", root / "launcher.html"), webview_editor=True)
            invalid = root / "invalid.mosp"
            invalid.write_text("[]", encoding="utf-8")
            unbound = root / "unbound.mosp"
            unbound.write_text("{}", encoding="utf-8")

            for path, field, code in [
                ("", "jsonPath", "server_project_required"),
                (root / "missing.mosp", "jsonPath", "json_not_found"),
                (invalid, "jsonPath", "server_project_unreadable"),
                (unbound, "jsonPath", "server_project_unreadable"),
            ]:
                with self.subTest(code=code):
                    result = api.open_webview_editor({"jsonPath": str(path)})
                    self.assertFalse(result["ok"])
                    self.assertEqual((result["field"], result["code"]), (field, code))
            popen.assert_not_called()

    def test_launcher_rejects_unsupported_explicit_media_and_keeps_valid_overrides(self) -> None:
        with tempfile.TemporaryDirectory() as temp, mock.patch(
            "maw.gui_web._independent_app_child_environment", return_value={},
        ), mock.patch("maw.gui_web.subprocess.Popen") as popen:
            root = Path(temp)
            api = LauncherApi(paths=LauncherPaths(root, root / ".env", root / "launcher.html"), webview_editor=True)
            project = root / "project.mosp"
            project.write_text('{"media": "existing.wav"}', encoding="utf-8")
            (root / "existing.wav").touch()
            (root / "readme.txt").touch()
            payload = {"jsonPath": str(project), "rememberMedia": True}

            for name in ("readme.txt", "missing.mp4"):
                with self.subTest(media=name):
                    result = api.open_webview_editor({**payload, "mediaPath": str(root / name)})
                    self.assertFalse(result["ok"])
                    self.assertEqual((result["field"], result["code"]), ("serverMediaPath", "server_media_missing"))
            popen.assert_not_called()

            popen.return_value.poll.return_value = 0
            popen.return_value.wait.return_value = 0
            for name in ("override.wav", "convert.FLV"):
                with self.subTest(media=name):
                    media = root / name
                    media.touch()
                    result = api.open_webview_editor({**payload, "mediaPath": str(media)})
                    self.assertEqual(result, {"ok": True})
                    self.assertEqual(popen.call_args.args[0][-5:], [
                        "--media", str(media.resolve()), "--remember-media", "--", str(project.resolve()),
                    ])
            self.assertEqual(popen.call_count, 2)

    def test_missing_editor_bundle_writes_repair_instructions_without_a_console(self) -> None:
        with tempfile.TemporaryDirectory() as directory, mock.patch.dict(
            os.environ, {"MAW_APP_DATA_ROOT": directory, "HOME": directory, "USERPROFILE": directory}, clear=True,
        ), mock.patch.dict(sys.modules, {"serve": server_editor}), mock.patch.object(
            server_editor, "ROOT", Path(directory),
        ), mock.patch.object(sys, "stderr", None), mock.patch.object(server_editor, "open_editor_server") as open_server:
            self.assertEqual(maw_gui.main(["--desktop-editor", "--blank"]), 1)
            open_server.assert_not_called()
            log, = (Path(directory) / "logs").glob("maw-*.log")
            diagnostics = log.read_text(encoding="utf-8")
            self.assertIn("[webview-editor]", diagnostics)
            self.assertIn("pnpm run build:editor", diagnostics)

    def test_native_window_exception_is_logged_without_a_console(self) -> None:
        with tempfile.TemporaryDirectory() as directory, mock.patch.dict(
            os.environ, {"MAW_APP_DATA_ROOT": directory},
        ), mock.patch.object(sys, "stderr", None), mock.patch(
            "maw.editor_webview.run_editor_window", side_effect=ModuleNotFoundError("native WebView unavailable"),
        ):
            with self.assertRaisesRegex(ModuleNotFoundError, "native WebView unavailable"):
                maw_gui.main(["--desktop-editor", "--blank"])
            log, = (Path(directory) / "logs").glob("maw-*.log")
            self.assertIn("native WebView unavailable", log.read_text(encoding="utf-8"))

    def test_launcher_reports_normal_editor_close_to_reenable_open(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            api = LauncherApi(paths=LauncherPaths(root, root / ".env", root / "launcher.html"), webview_editor=True)
            process = mock.Mock()
            process.wait.return_value = 0
            api._webview_editor_process = process
            with mock.patch.object(api, "_emit") as emit:
                api._watch_webview_editor(process, "current")
                emit.assert_called_once_with({"type": "webviewEditorExited", "exitCode": 0, "requestId": "current"})

    def test_launcher_reports_nonzero_editor_exit_asynchronously(self) -> None:
        release_editor = threading.Event()
        reported = threading.Event()
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            api = LauncherApi(paths=LauncherPaths(root, root / ".env", root / "launcher.html"), webview_editor=True)
            process = mock.Mock()
            process.poll.return_value = None

            def wait() -> int:
                return 1 if release_editor.wait(5) else 0

            def emit(event: dict[str, object]) -> None:
                api.pump.enqueue(event)
                reported.set()

            process.wait.side_effect = wait
            with mock.patch("maw.gui_web.subprocess.Popen", return_value=process), mock.patch.object(api, "_emit", side_effect=emit):
                try:
                    self.assertEqual(api.open_webview_editor({"blank": True, "requestId": "editor-request"}), {"ok": True})
                    self.assertFalse(reported.is_set())
                finally:
                    release_editor.set()
                self.assertTrue(reported.wait(5))
            self.assertEqual(api.pump.events, [{
                "type": "webviewEditorExited", "exitCode": 1, "requestId": "editor-request",
            }])
