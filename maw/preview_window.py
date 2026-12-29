"""Host the editor's one same-origin video popup in a resizable WebView2 form."""
from __future__ import annotations

import json
import logging

from maw.ui_locale import ui_message

_PREVIEW_URL = "about:blank#mawe-video-preview"
_PREVIEW_NAME = "mawe-video-preview"
_GEOMETRY = ("x", "y", "width", "height")
_LOG = logging.getLogger(__name__)


def _valid_options(options):
    if not isinstance(options, dict):
        return False
    keys = set(options)
    if not keys <= {*_GEOMETRY, "alwaysOnTop", "maximized", "atCursor"}:
        return False
    if any(type(options[key]) is not bool for key in keys.difference(_GEOMETRY)):
        return False
    if keys.intersection(_GEOMETRY):
        return all(type(options.get(key)) is int for key in _GEOMETRY)
    return True


def _fit(rect, screens):
    """Use native working areas, including negative monitor coordinates and taskbars."""
    x, y, w, h = rect

    def overlap(area):
        left, top, width, height = area
        return max(0, min(x + w, left + width) - max(x, left)) * max(0, min(y + h, top + height) - max(y, top))

    left, top, width, height = max(screens, key=overlap)
    w, h = min(width, max(320, w)), min(height, max(200, h))
    return min(max(x, left), left + width - w), min(max(y, top), top + height - h), w, h


def _rect(bounds):
    return bounds.X, bounds.Y, bounds.Width, bounds.Height


class PreviewWindow:
    def __init__(self, window, pages, lang):
        self.window = window
        self.pages = pages
        self.title = ui_message(
            lang, zh="视频预览", traditional="影片預覽", ja="動画プレビュー", en="Video preview",
        )
        self.core = None
        self.form = None
        self.options = None
        self.last_state = None

    def prepare(self):
        def closing(_sender, event):
            # pywebview's dirty-project veto runs first. Dispose our second
            # WebView before pywebview starts waiting for its browser to exit.
            if not event.Cancel:
                self._close()

        def ready(view, event):
            if not event.IsSuccess:
                return
            try:
                core = view.CoreWebView2
                # pywebview normally redirects every popup into the editor itself.
                core.NewWindowRequested += self._requested
                core.NewWindowRequested -= native.browser.on_new_window_request
                core.ContentLoading += self._close
                native.FormClosing += closing
                self.core = core
            except Exception:
                _LOG.exception("Could not attach WebView2 preview window")

        try:
            native = self.window.native
            native.webview.CoreWebView2InitializationCompleted += ready
        except (AttributeError, TypeError):
            pass

    def configure(self, options):
        if self.core is None or not _valid_options(options):
            return False
        from System import Action

        accepted = False

        def apply():
            from System.Windows.Forms import Cursor
            nonlocal accepted
            if str(self.core.Source) not in self.pages:
                return
            if options.get("atCursor") and self.window.native.Bounds.Contains(Cursor.Position):
                return
            if self.form is None:
                self.options = options
            else:
                self._apply(options)
                self._publish()
            accepted = True

        try:
            self.window.native.Invoke(Action(apply))
        except Exception:
            return False
        return accepted

    def _requested(self, sender, args):
        args.Handled = True
        if str(args.Uri) != _PREVIEW_URL:
            self.window.native.browser.on_new_window_request(sender, args)
            return
        options = self.options
        self.options = None
        if options is None or self.form is not None or str(sender.Source) not in self.pages:
            return
        try:
            if args.Name != _PREVIEW_NAME or str(args.OriginalSourceFrameInfo.Source) not in self.pages:
                return
            deferral = args.GetDeferral()
        except Exception:
            # Older WebView2 runtimes may not expose the initiating frame.
            return
        try:
            self._open(args, deferral, options)
        except Exception:
            _LOG.exception("Could not create WebView2 preview")
            deferral.Complete()
            self._close()

    def _open(self, args, deferral, options):
        from Microsoft.Web.WebView2.WinForms import WebView2
        from System.Drawing import Size
        from System.Windows.Forms import DockStyle, Form, FormStartPosition, Timer

        form = self.form = Form()
        form.Text = self.title
        form.Icon = self.window.native.Icon
        form.StartPosition = FormStartPosition.Manual
        form.MinimumSize = Size(320, 200)
        view = WebView2()
        view.Dock = DockStyle.Fill
        view.AllowExternalDrop = False
        form.Controls.Add(view)
        timer = Timer()
        timer.Interval = 250

        def closed(_sender, _event):
            if self.form is not form:
                return
            self._publish()
            self.form = None
            self.last_state = None
            self._notify({"closed": True})

        def guard(_sender, event):
            event.Cancel = str(event.Uri) not in ("about:blank", _PREVIEW_URL)

        def ready(_sender, event):
            try:
                if self.form is not form or form.IsDisposed:
                    return
                if not event.IsSuccess or str(self.core.Source) not in self.pages:
                    self._close()
                    return
                core = view.CoreWebView2
                core.NavigationStarting += guard
                core.NewWindowRequested += lambda _s, e: setattr(e, "Handled", True)
                core.WindowCloseRequested += lambda *_: form.Close()
                core.Settings.AreDefaultContextMenusEnabled = False
                core.Settings.AreBrowserAcceleratorKeysEnabled = False
                core.Settings.AreDevToolsEnabled = False
                core.Settings.IsWebMessageEnabled = False
                core.Settings.IsStatusBarEnabled = False
                args.NewWindow = core
                self._apply(options, initial=True)
                form.Show()
                self._publish()
                timer.Start()
            except Exception:
                _LOG.exception("Could not connect WebView2 preview")
                self._close()
            finally:
                deferral.Complete()

        form.FormClosed += closed
        form.Disposed += lambda *_: timer.Dispose()
        timer.Tick += self._tick
        view.CoreWebView2InitializationCompleted += ready
        # Sharing both environment and profile preserves window.opener. No second
        # pywebview JS bridge, media server, or video decoder is needed.
        env = self.core.Environment
        profile = env.CreateCoreWebView2ControllerOptions()
        profile.ProfileName = self.core.Profile.ProfileName
        profile.IsInPrivateModeEnabled = self.core.Profile.IsInPrivateModeEnabled
        view.EnsureCoreWebView2Async(env, profile)

    @staticmethod
    def _screens():
        from System.Windows.Forms import Screen
        return tuple(_rect(s.WorkingArea) for s in Screen.AllScreens)

    def _apply(self, options, initial=False):
        from System.Drawing import Rectangle
        from System.Windows.Forms import Cursor, FormWindowState, Screen
        form = self.form
        if initial or "x" in options or options.get("atCursor"):
            self.screens = self._screens()
            target = self.screens
            if options.get("atCursor"):
                cursor = Cursor.Position
                target = (_rect(Screen.FromPoint(cursor).WorkingArea),)
                width, height = options.get("width", 800), options.get("height", 500)
                rect = cursor.X - width // 2, cursor.Y - 18, width, height
            elif "x" in options:
                rect = tuple(options[k] for k in _GEOMETRY)
            else:
                left, top, width, height = _rect(Screen.FromControl(self.window.native).WorkingArea)
                rect = left + (width - 800) // 2, top + (height - 500) // 2, 800, 500
            form.WindowState = FormWindowState.Normal
            form.Bounds = Rectangle(*_fit(rect, target))
        if "alwaysOnTop" in options:
            form.TopMost = options["alwaysOnTop"]
        if "maximized" in options:
            form.WindowState = FormWindowState.Maximized if options["maximized"] else FormWindowState.Normal

    def _tick(self, _sender, _args):
        from System.Windows.Forms import FormWindowState
        if self.form is None or self.form.WindowState == FormWindowState.Minimized:
            return
        if self.screens != self._screens():
            self._apply(self._state())
        self._publish()

    def _state(self):
        from System.Windows.Forms import FormWindowState
        form = self.form
        maximized = form.WindowState == FormWindowState.Maximized
        rect = _rect(form.RestoreBounds if maximized else form.Bounds)
        return dict(zip(_GEOMETRY, rect), maximized=maximized, alwaysOnTop=form.TopMost)

    def _publish(self):
        from System.Windows.Forms import FormWindowState
        if self.form.WindowState == FormWindowState.Minimized:
            return
        state = self._state()
        if state != self.last_state:
            self.last_state = state
            self._notify(state)

    def _notify(self, state):
        if not self.window.native.IsDisposed and str(self.core.Source) in self.pages:
            self.core.ExecuteScriptAsync(
                f"window.dispatchEvent(new CustomEvent('mawe-video-preview-state', {{detail:{json.dumps(state)}}}))"
            )

    def _close(self, *_):
        # Parent navigation or shutdown must not persist a user-requested dock.
        self.options = None
        self.last_state = None
        if self.form is not None:
            form, self.form = self.form, None
            form.Dispose()
