"""Windows Launcher WebView2 startup checks."""

import logging


class WebView2Unavailable(RuntimeError):
    """The Windows renderer selected by pywebview is not WebView2."""


def require_webview2() -> None:
    # Check the renderer pywebview will actually use, including its .NET and
    # runtime checks. Merely checking a registry key can give a false positive.
    from webview.guilib import initialize

    gui = initialize("edgechromium")
    if gui.renderer != "edgechromium":
        raise WebView2Unavailable(
            "未能启用 WebView2。请安装 Microsoft Edge WebView2 Runtime 后重试：\n"
            "https://developer.microsoft.com/microsoft-edge/webview2/\n"
            "如果已安装，请检查运行组件和诊断日志。"
        )


class InitializationLogHandler(logging.Handler):
    """Capture pywebview's asynchronous WebView2 initialization failure."""

    def __init__(self, sink, notify):
        super().__init__(logging.ERROR)
        self.sink = sink
        self.notify = notify
        self.reported = False

    def emit(self, record):
        message = self.format(record)
        if "WebView2 initialization failed with exception:" not in message or self.reported:
            return
        self.reported = True
        self.sink.write_text(message, label="webview2")
        self.notify()
