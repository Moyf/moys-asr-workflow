import logging
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

from maw.webview_startup import InitializationLogHandler, WebView2Unavailable, require_webview2


class WebViewStartupTests(unittest.TestCase):
    def test_rejects_ie_fallback(self):
        with mock.patch("webview.guilib.initialize", return_value=SimpleNamespace(renderer="mshtml")):
            with self.assertRaisesRegex(WebView2Unavailable, "WebView2 Runtime"):
                require_webview2()

    def test_accepts_webview2(self):
        with mock.patch("webview.guilib.initialize", return_value=SimpleNamespace(renderer="edgechromium")) as initialize:
            require_webview2()
        initialize.assert_called_once_with("edgechromium")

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
