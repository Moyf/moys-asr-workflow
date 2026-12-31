import logging
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

from maw.webview_startup import (
    FrameworkUnavailable, InitializationLogHandler, WebView2Unavailable,
    framework_release, missing_vc_runtime, require_webview2, webview2_registered,
)


class WebViewStartupTests(unittest.TestCase):
    def test_rejects_ie_fallback(self):
        with mock.patch("maw.webview_startup.framework_release", return_value=528040), mock.patch(
            "maw.webview_startup.webview2_registered", return_value=True
        ), mock.patch(
            "webview.guilib.initialize", return_value=SimpleNamespace(renderer="mshtml")
        ):
            with self.assertRaisesRegex(WebView2Unavailable, "WebView2 Runtime"):
                require_webview2()

    def test_accepts_webview2(self):
        with mock.patch("maw.webview_startup.framework_release", return_value=528040), mock.patch(
            "maw.webview_startup.webview2_registered", return_value=True
        ), mock.patch(
            "webview.guilib.initialize", return_value=SimpleNamespace(renderer="edgechromium")
        ) as initialize:
            require_webview2()
        initialize.assert_called_once_with("edgechromium")

    def test_missing_framework_stops_before_loading_webview(self):
        with mock.patch("maw.webview_startup.framework_release", return_value=0), mock.patch(
            "webview.guilib.initialize"
        ) as initialize:
            with self.assertRaisesRegex(FrameworkUnavailable, ".NET Framework"):
                require_webview2()
        initialize.assert_not_called()

    def test_unknown_framework_stops_ie_initialization_without_claiming_missing(self):
        with mock.patch("maw.webview_startup.framework_release", return_value=None), mock.patch(
            "maw.webview_startup.webview2_registered", return_value=True
        ) as registered, mock.patch("webview.guilib.initialize") as initialize:
            with self.assertRaisesRegex(FrameworkUnavailable, "未能确认 .NET Framework") as error:
                require_webview2()
            self.assertNotIn("安装或启用", str(error.exception))
        initialize.assert_not_called()
        registered.assert_not_called()

    def test_configured_fixed_runtime_bypasses_registry_checks(self):
        with mock.patch("webview.settings", {"WEBVIEW2_RUNTIME_PATH": "fixed-runtime"}), mock.patch(
            "maw.webview_startup.framework_release", return_value=0
        ) as release, mock.patch("maw.webview_startup.webview2_registered") as registered, mock.patch(
            "webview.guilib.initialize", return_value=SimpleNamespace(renderer="edgechromium")
        ) as initialize:
            require_webview2()
        release.assert_not_called()
        registered.assert_not_called()
        initialize.assert_called_once_with("edgechromium")

    def test_missing_webview_stops_before_pywebview_initializes_ie(self):
        with mock.patch("maw.webview_startup.framework_release", return_value=528040), mock.patch(
            "maw.webview_startup.webview2_registered", return_value=False
        ), mock.patch("webview.guilib.initialize") as initialize:
            with self.assertRaisesRegex(WebView2Unavailable, "WebView2 Runtime"):
                require_webview2()
        initialize.assert_not_called()

    @mock.patch("maw.webview_startup.platform.machine", return_value="AMD64")
    def test_runtime_registry_missing_and_access_denied(self, _machine):
        registry = mock.Mock()
        registry.OpenKey.side_effect = FileNotFoundError()
        with mock.patch.dict(sys.modules, {"winreg": registry}):
            self.assertFalse(webview2_registered())
        registry.OpenKey.side_effect = PermissionError()
        with mock.patch.dict(sys.modules, {"winreg": registry}):
            self.assertIsNone(webview2_registered())

    def test_uncertain_webview_registry_never_initializes_ie(self):
        with mock.patch("maw.webview_startup.framework_release", return_value=528040), mock.patch(
            "maw.webview_startup.webview2_registered", return_value=None
        ), mock.patch("webview.guilib.initialize") as initialize:
            with self.assertRaisesRegex(WebView2Unavailable, "未能确认可用的 WebView2"):
                require_webview2()
        initialize.assert_not_called()

    @mock.patch("maw.webview_startup.platform.machine", return_value="AMD64")
    def test_denied_runtime_key_does_not_hide_later_valid_channel(self, _machine):
        registry = mock.Mock()
        key = mock.MagicMock()
        key.__enter__.return_value = key
        registry.OpenKey.side_effect = [PermissionError(), FileNotFoundError(), key]
        registry.QueryValueEx.return_value = ("109.0.0.0", 1)
        with mock.patch.dict(sys.modules, {"winreg": registry}):
            self.assertTrue(webview2_registered())
        self.assertEqual(registry.OpenKey.call_count, 3)

    @mock.patch("maw.webview_startup.platform.machine", return_value="AMD64")
    def test_runtime_registry_accepts_preview_channel(self, _machine):
        registry = mock.Mock()
        registry.OpenKey.return_value.__enter__ = mock.Mock(return_value="key")
        registry.OpenKey.return_value.__exit__ = mock.Mock(return_value=False)
        registry.QueryValueEx.return_value = ("109.0.0.0", 1)
        with mock.patch.dict(sys.modules, {"winreg": registry}):
            self.assertTrue(webview2_registered())

    @mock.patch("maw.webview_startup.platform.machine", return_value="AMD64")
    def test_malformed_first_channel_does_not_continue_to_later_channel(self, _machine):
        registry = mock.Mock()
        registry.OpenKey.return_value.__enter__ = mock.Mock(return_value="key")
        registry.OpenKey.return_value.__exit__ = mock.Mock(return_value=False)
        registry.QueryValueEx.side_effect = [("broken", 1), ("109.0.0.0", 1)]
        with mock.patch.dict(sys.modules, {"winreg": registry}):
            self.assertIsNone(webview2_registered())
        self.assertEqual(registry.QueryValueEx.call_count, 1)

    def test_unknown_startup_hint_requests_complete_error_report(self):
        import maw_gui

        fake_ctypes = SimpleNamespace(windll=SimpleNamespace(user32=SimpleNamespace(MessageBoxW=mock.Mock())))
        with mock.patch.object(maw_gui.sys, "platform", "win32"), mock.patch.dict(
            sys.modules, {"ctypes": fake_ctypes}
        ):
            maw_gui._show_unknown_startup_hint()
        message = fake_ctypes.windll.user32.MessageBoxW.call_args.args[1]
        self.assertIn("复制随后显示的完整报错", message)
        self.assertIn("反馈", message)

    def test_framework_registry_access_denied_is_unknown(self):
        fake_registry = mock.Mock()
        fake_registry.OpenKey.side_effect = PermissionError("access denied")
        with mock.patch.dict(sys.modules, {"winreg": fake_registry}):
            self.assertIsNone(framework_release())
        fake_registry.OpenKey.side_effect = FileNotFoundError()
        with mock.patch.dict(sys.modules, {"winreg": fake_registry}):
            self.assertEqual(framework_release(), 0)

    def test_framework_release_requires_real_integer_registry_value(self):
        registry = mock.Mock()
        registry.OpenKey.return_value = mock.MagicMock()
        registry.OpenKey.return_value.__enter__.return_value = "key"
        with mock.patch.dict(sys.modules, {"winreg": registry}):
            for release, expected in ((528040, 528040), ("528040", None), ("broken", None)):
                with self.subTest(release=release):
                    registry.QueryValueEx.return_value = (release, 1)
                    self.assertEqual(framework_release(), expected)

    def test_vc_hint_requires_specific_missing_filename(self):
        missing = FileNotFoundError(2, "not found", r"C:\example\VCRUNTIME140.dll")
        self.assertEqual(missing_vc_runtime(missing), "vcruntime140.dll")
        self.assertEqual(
            missing_vc_runtime(FileNotFoundError("Could not find module 'vcruntime140.dll' (or one of its dependencies)")),
            "vcruntime140.dll",
        )
        self.assertIsNone(missing_vc_runtime(ImportError("DLL load failed: VCRUNTIME140.dll")))
        self.assertIsNone(missing_vc_runtime(FileNotFoundError(2, "not found", "other.dll")))

    def test_async_initialization_failure_is_logged_and_reported_once(self):
        sink, notify = mock.Mock(), mock.Mock()
        handler = InitializationLogHandler(sink, notify)
        record = logging.LogRecord("pywebview", logging.ERROR, "", 0,
                                   "WebView2 initialization failed with exception: %s", ("failure detail",), None)
        handler.handle(record)
        handler.handle(record)
        sink.write_text.assert_called_once_with(
            "WebView2 initialization failed with exception: failure detail", label="webview2"
        )
        notify.assert_called_once_with()

    def test_failure_diagnostics_cannot_propagate_or_hide_each_other(self):
        for failing_sink, failing_notification in ((True, False), (False, True), (True, True)):
            with self.subTest(failing_sink=failing_sink, failing_notification=failing_notification):
                sink, notify = mock.Mock(), mock.Mock()
                if failing_sink:
                    sink.write_text.side_effect = RuntimeError("sink callback failed")
                if failing_notification:
                    notify.side_effect = RuntimeError("notification callback failed")
                handler = InitializationLogHandler(sink, notify)
                other = logging.LogRecord("pywebview", logging.ERROR, "", 0, "ordinary error", (), None)
                handler.handle(other)
                sink.write_text.assert_not_called()
                notify.assert_not_called()
                record = logging.LogRecord("pywebview", logging.ERROR, "", 0,
                                           "WebView2 initialization failed with exception: synthetic", (), None)
                handler.handle(record)
                handler.handle(record)
                sink.write_text.assert_called_once()
                notify.assert_called_once_with()

    def test_entrypoint_displays_and_logs_unavailable_runtime(self):
        import maw_gui

        error = WebView2Unavailable("install WebView2 Runtime")
        log = Path("startup.log")
        with (
            mock.patch.object(maw_gui, "main", side_effect=error),
            mock.patch.object(maw_gui, "_write_startup_error_log", return_value=log) as write_log,
            mock.patch.object(maw_gui, "_show_startup_error") as show_error,
        ):
            self.assertEqual(maw_gui.run_entrypoint([]), 1)
        self.assertIs(write_log.call_args.args[0], error)
        self.assertEqual(show_error.call_args.args, (error, log))

    def test_entrypoint_displays_framework_failure(self):
        import maw_gui

        error = FrameworkUnavailable("需要 .NET Framework")
        with mock.patch.object(maw_gui, "main", side_effect=error), mock.patch.object(
            maw_gui, "_write_startup_error_log"
        ), mock.patch.object(maw_gui, "_show_startup_error") as show_error:
            self.assertEqual(maw_gui.run_entrypoint([]), 1)
        self.assertIs(show_error.call_args.args[0], error)

    def test_entrypoint_shows_redistributable_for_named_missing_dll(self):
        import maw_gui

        error = FileNotFoundError(2, "not found", "vcruntime140.dll")
        with mock.patch.object(maw_gui.sys, "platform", "win32"), mock.patch.object(
            maw_gui, "main", side_effect=error
        ), mock.patch.object(maw_gui, "_write_startup_error_log"), mock.patch.object(
            maw_gui, "_show_startup_error"
        ) as show_error:
            self.assertEqual(maw_gui.run_entrypoint([]), 1)
        self.assertIn("Visual C++ Redistributable x64", str(show_error.call_args.args[0]))

    def test_python_runtime_error_in_context_is_reported(self):
        import maw_gui

        original = RuntimeError("Failed to resolve Python.Runtime.Loader.Initialize")
        error = RuntimeError("Failed to create a .NET runtime (coreclr)")
        error.__context__ = original
        with mock.patch.object(maw_gui.sys, "platform", "win32"):
            self.assertTrue(maw_gui._is_windows_blocked_runtime_error(error))
            self.assertIn("解除锁定", maw_gui._startup_error_message(error))
