"""Optional desktop title bars. Keep the native window controls on unsupported hosts."""
from __future__ import annotations

import ctypes
import os
import sys
from ctypes import wintypes


def editor_frame(window):
    from maw.app_paths import default_env_path
    from maw.gui_config import load_env, window_style

    try:
        key = "MAW_GUI_WINDOW_STYLE"
        style = os.environ[key] if key in os.environ else load_env(default_env_path()).get(key)
    except (OSError, UnicodeError):
        style = "native"
    return WindowFrame(window, window_style(style))


class WindowFrame:
    def __init__(self, window, style: str, theme: str | None = None, *, flush_top: bool = False):
        self.window = window
        self.style = style
        self._initial_theme = theme
        self._flush_top = flush_top
        self._restore = None
        self._drag_ready = False
        self._close_timer = None

    def bind_close(self, handler):
        def closing():
            # WinForms can dispatch another WM_CLOSE while WebView2 is disposing.
            # pywebview has already removed this window from its instance map.
            if self.window.events.closed.is_set():
                return False
            return handler()

        self.window.events.closing += closing

    def prepare(self):
        """Run on the native UI thread before the first page load."""
        if sys.platform == "darwin" and self.style == "integrated":
            self._prepare_mac()
        if sys.platform != "win32":
            return
        if self._initial_theme in ("light", "dark"):
            form = self.window.native
            self._theme(form, wintypes.HWND(form.Handle.ToInt64()), self._initial_theme == "dark")
        if self.style != "integrated":
            return

        def restore(_sender, _event):
            # A reload or failed renderer must not strand the user without a close button.
            if self._restore is not None:
                self._restore()
                self._restore = None

        def failed(sender, event):
            if str(event.ProcessFailedKind) in ("BrowserProcessExited", "RenderProcessExited"):
                restore(sender, event)

        def ready(sender, event):
            try:
                if event.IsSuccess:
                    core = sender.CoreWebView2
                    core.ContentLoading += restore
                    core.ProcessFailed += failed
                    core.Settings.IsNonClientRegionSupportEnabled = True
                    self._drag_ready = True
            except Exception:
                # Older runtimes must retain the full native title bar.
                pass

        try:
            self.window.native.webview.CoreWebView2InitializationCompleted += ready
        except Exception:
            pass

    def _prepare_mac(self):
        # Use a titled NSWindow, so AppKit keeps the traffic lights and handles fullscreen.
        try:
            import AppKit
            native = self.window.native
            mask = native.styleMask()
            original = native.titleVisibility()
            transparent = native.titlebarAppearsTransparent()
        except (ImportError, AttributeError):
            return

        def reserve_controls():
            self.window.evaluate_js("document.documentElement.dataset.macTitlebar = 'true'")

        try:
            native.setStyleMask_(mask | AppKit.NSFullSizeContentViewWindowMask)
            native.setTitleVisibility_(AppKit.NSWindowTitleHidden)
            native.setTitlebarAppearsTransparent_(True)
            self.window.events.loaded += reserve_controls
        except Exception:
            native.setStyleMask_(mask)
            native.setTitleVisibility_(original)
            native.setTitlebarAppearsTransparent_(transparent)

    def dispatch(self, action):
        if sys.platform != "win32" or not isinstance(action, str):
            return None
        try:
            from System import Action

            form = self.window.native
            result = []

            def on_ui():
                result.append(self._handle(form, action))

            form.Invoke(Action(on_ui))
            return result[0]
        except Exception:
            # WebView2 may be unavailable or already shutting down.
            return None

    def _handle(self, form, action):
        hwnd = wintypes.HWND(form.Handle.ToInt64())
        user = ctypes.windll.user32
        if action in ("light", "dark"):
            self._theme(form, hwnd, action == "dark")
            if self._restore is None and self._drag_ready:
                from System.Windows.Forms import SystemInformation
                if not SystemInformation.HighContrast:
                    self._restore = _extend_client(hwnd, flush_top=self._flush_top)
        elif self._restore is None:
            return None
        elif action == "resize-top" and self._flush_top:
            # The WebView child may receive the initial press before WM_NCHITTEST.
            if not user.IsZoomed(hwnd) and user.GetAsyncKeyState(1) & 0x8000:
                user.ReleaseCapture()
                user.PostMessageW(hwnd, 0x0112, 0xF003, 0)  # SC_SIZE | WMSZ_TOP
        elif action == "close":
            self._close(form)
        elif action in ("minimize", "toggle"):
            command = 0xF020 if action == "minimize" else (0xF120 if user.IsZoomed(hwnd) else 0xF030)
            user.PostMessageW(hwnd, 0x0112, command, 0)  # WM_SYSCOMMAND
        elif action != "state":
            return None
        return {"integrated": self._restore is not None, "maximized": bool(user.IsZoomed(hwnd))}

    def _close(self, form):
        # Let pywebview deliver its JS reply before disposing the webview. Form.Close
        # follows the same cancellable FormClosing path as Alt+F4.
        from System.Windows.Forms import Timer
        if self._close_timer is not None:
            return

        def close(sender, _event):
            sender.Dispose()
            self._close_timer = None
            if not form.IsDisposed and self._restore is not None and not self.window.events.closed.is_set():
                form.Close()

        self._close_timer = Timer()
        self._close_timer.Interval = 100
        self._close_timer.Tick += close
        self._close_timer.Start()

    @staticmethod
    def _theme(form, hwnd, dark):
        from System.Drawing import Color
        from System.Windows.Forms import SystemInformation

        if SystemInformation.HighContrast:
            return
        rgb = (28, 28, 32) if dark else (244, 244, 245)
        form.BackColor = Color.FromArgb(*rgb)
        # DWM color attributes (Windows 11) take COLORREF, not HTML RGB.
        dwm = ctypes.windll.dwmapi
        for key, value in ((20, int(dark)), (35, rgb[0] | rgb[1] << 8 | rgb[2] << 16),
                           (36, 0xEEF1F3 if dark else 0x201C1C)):
            dwm.DwmSetWindowAttribute(hwnd, key, ctypes.byref(wintypes.DWORD(value)), 4)


# A native callback must remain alive through WM_NCDESTROY, even during Python GC.
_callbacks = {}


def _extend_client(hwnd, *, flush_top=False):
    """Keep WS_THICKFRAME and normal system commands. Only reclaim the caption height."""
    user = ctypes.windll.user32
    com = ctypes.WinDLL("comctl32")
    args = (wintypes.HWND, wintypes.UINT, ctypes.c_size_t, ctypes.c_ssize_t)
    callback = ctypes.WINFUNCTYPE(ctypes.c_ssize_t, *args, ctypes.c_size_t, ctypes.c_size_t)
    default = com.DefSubclassProc
    default.argtypes, default.restype = args, ctypes.c_ssize_t
    com.SetWindowSubclass.argtypes = (wintypes.HWND, callback, ctypes.c_size_t, ctypes.c_size_t)
    com.RemoveWindowSubclass.argtypes = (wintypes.HWND, callback, ctypes.c_size_t)
    resize_height = 0

    @callback
    def proc(handle, msg, wp, lp, uid, data):
        nonlocal resize_height
        if msg == 0x0083 and wp:  # WM_NCCALCSIZE, NCCALCSIZE_PARAMS starts with the new RECT
            rect = wintypes.RECT.from_address(lp)
            left, top = rect.left, rect.top
            default(handle, msg, wp, lp)
            # A restored window only needs the one-pixel system outline above the
            # WebView. Keep the full invisible frame outside the maximized work area.
            border = rect.left - left
            maximized = user.IsZoomed(handle)
            rect.top = top + (border if maximized else (0 if flush_top else 1))
            resize_height = 0 if maximized else max(1, border // 2)
            return 0
        if msg == 0x0084 and resize_height:  # WM_NCHITTEST
            bounds = wintypes.RECT()
            y = ctypes.c_short(lp >> 16).value
            if user.GetWindowRect(handle, ctypes.byref(bounds)) and 0 <= y - bounds.top < resize_height:
                # Hit-test the real top edge at the same x so Windows still
                # distinguishes the two resize corners at the current DPI.
                edge = (lp & 0xffff) | ((bounds.top & 0xffff) << 16)
                hit = default(handle, msg, wp, edge)
                return 12 if hit == 1 else hit  # HTCLIENT -> HTTOP
        if msg == 0x0082:  # WM_NCDESTROY
            com.RemoveWindowSubclass(handle, proc, uid)
            _callbacks.pop(handle, None)
        return default(handle, msg, wp, lp)

    def refresh():
        # SWP_FRAMECHANGED without moving, resizing, activating or reordering the window.
        return user.SetWindowPos(hwnd, None, 0, 0, 0, 0, 0x37)

    def restore():
        if com.RemoveWindowSubclass(hwnd, proc, 1):
            _callbacks.pop(hwnd.value, None)
            refresh()

    if not com.SetWindowSubclass(hwnd, proc, 1, 0):
        return None
    _callbacks[hwnd.value] = proc
    if not refresh():
        restore()
        return None
    return restore
