"""Platform-independent checks for the Windows WebView2 preview boundary."""
from types import SimpleNamespace
import unittest
from unittest.mock import Mock

from maw.preview_window import PreviewWindow, _fit, _valid_options


class PreviewWindowTests(unittest.TestCase):
    def test_preserves_negative_screen_coordinates_and_limits_to_work_area(self):
        screens = [(0, 0, 1920, 1040), (-1600, 80, 1600, 860)]
        self.assertEqual(_fit((-1500, 100, 920, 590), screens), (-1500, 100, 920, 590))
        self.assertEqual(_fit((-1602, 5, 920, 1000), screens), (-1600, 80, 920, 860))
        self.assertEqual(_fit((1870, 1010, 10, 15), screens), (1600, 840, 320, 200))

    def test_disconnected_screen_returns_to_visible_area(self):
        self.assertEqual(_fit((2800, 100, 900, 550), [(0, 0, 2560, 1392)]), (1660, 100, 900, 550))
        self.assertEqual(_fit((-1500, 100, 900, 550), [(0, 0, 800, 500)]), (0, 0, 800, 500))

    def test_accepts_geometry_or_controls_but_not_paths_or_partial_bounds(self):
        self.assertTrue(_valid_options({"x": -100, "y": 0, "width": 900, "height": 550, "maximized": True}))
        self.assertTrue(_valid_options({"atCursor": True, "alwaysOnTop": False}))
        for invalid in (None, [], {"x": 1}, {"alwaysOnTop": 1}, {"url": "file:///video.mp4"},
                        {"x": True, "y": 0, "width": 900, "height": 550}):
            with self.subTest(invalid=invalid):
                self.assertFalse(_valid_options(invalid))

    def test_only_one_named_popup_per_request_from_a_trusted_frame(self):
        page = "http://127.0.0.1:1234/?maw-webview=1"
        host = PreviewWindow(Mock(), {page}, "en")
        host._open = Mock()
        deferral = Mock()
        sender = SimpleNamespace(Source=page)
        frame = SimpleNamespace(Source=page)
        args = SimpleNamespace(Uri="about:blank#mawe-video-preview", Name="mawe-video-preview",
                               OriginalSourceFrameInfo=frame, GetDeferral=lambda: deferral, Handled=False)
        host._requested(sender, args)
        self.assertTrue(args.Handled)
        for obj, attribute in [(sender, "Source"), (frame, "Source"), (args, "Name")]:
            previous = getattr(obj, attribute)
            setattr(obj, attribute, "about:blank")
            host.options = {}
            host._requested(sender, args)
            setattr(obj, attribute, previous)
        host._open.assert_not_called()
        host.options = {"alwaysOnTop": True}
        host._requested(sender, args)
        host._requested(sender, args)
        host._open.assert_called_once_with(args, deferral, {"alwaysOnTop": True})

    def test_creation_failure_completes_deferral_and_allows_retry(self):
        page = "http://127.0.0.1:1234/?maw-webview=1"
        host = PreviewWindow(Mock(), {page}, "en")
        host.options = {}
        host._open = Mock(side_effect=RuntimeError("controller unavailable"))
        sender = SimpleNamespace(Source=page)
        args = Mock(Uri="about:blank#mawe-video-preview", Name="mawe-video-preview", OriginalSourceFrameInfo=sender)
        with self.assertLogs("maw.preview_window", "ERROR"):
            host._requested(sender, args)
        args.GetDeferral.return_value.Complete.assert_called_once_with()
        self.assertIsNone(host.form)
        self.assertIsNone(host.options)
