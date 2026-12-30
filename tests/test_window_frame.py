import ctypes
import sys
import unittest
from ctypes import wintypes

from maw.window_frame import _extend_client


@unittest.skipUnless(sys.platform == "win32", "Windows non-client frame")
class WindowFrameTests(unittest.TestCase):
    def test_top_border_and_resize_targets(self):
        user = ctypes.WinDLL("user32")
        user.CreateWindowExW.restype = wintypes.HWND

        def insets():
            origin = wintypes.POINT()
            self.assertTrue(user.GetWindowRect(hwnd, ctypes.byref(bounds)))
            self.assertTrue(user.ClientToScreen(hwnd, ctypes.byref(origin)))
            return origin.x - bounds.left, origin.y - bounds.top

        def hit(x, y):
            pos = ((bounds.left + x) & 0xffff) | (((bounds.top + y) & 0xffff) << 16)
            return user.SendMessageW(hwnd, 0x0084, 0, ctypes.c_ssize_t(pos))  # WM_NCHITTEST

        for maximized in (False, True):
            with self.subTest(maximized=maximized):
                # Hidden system dialog (#32770). Negative coordinates exercise
                # signed screen positions on monitors above and left of the primary.
                style = 0x00cf0000 | (0x01000000 if maximized else 0)  # WS_OVERLAPPEDWINDOW, WS_MAXIMIZE
                hwnd = wintypes.HWND(user.CreateWindowExW(0, "#32770", "", style, -900, -600, 800, 500,
                                                         None, None, None, None))
                self.assertTrue(hwnd)
                self.addCleanup(user.DestroyWindow, hwnd)
                bounds = wintypes.RECT()
                self.assertEqual(bool(user.IsZoomed(hwnd)), maximized)
                original = insets()
                restore = _extend_client(hwnd)
                self.assertIsNotNone(restore)
                border, top = insets()
                self.assertEqual(top, border if maximized else 1)
                if maximized:
                    self.assertEqual(hit(200, top), 1)  # HTCLIENT
                else:
                    edge = max(1, border // 2)
                    for y in range(edge):
                        self.assertEqual(hit(200, y), 12)  # HTTOP
                        self.assertEqual(hit(1, y), 13)  # HTTOPLEFT
                        self.assertEqual(hit(bounds.right - bounds.left - 2, y), 14)  # HTTOPRIGHT
                    self.assertEqual(hit(200, edge), 1)
                restore()
                self.assertEqual(insets(), original)
