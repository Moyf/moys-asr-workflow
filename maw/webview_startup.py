"""Windows Launcher WebView2 startup checks."""

import logging
import platform
from pathlib import PureWindowsPath


class WindowsLauncherDependencyError(RuntimeError):
    """An actionable Windows Launcher dependency error."""


class WebView2Unavailable(WindowsLauncherDependencyError):
    """The Windows renderer selected by pywebview is not WebView2."""


class FrameworkUnavailable(WindowsLauncherDependencyError):
    """The .NET Framework requirement is not satisfied or cannot be confirmed."""


_WEBVIEW2_CHANNELS = (
    "{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}",  # Runtime
    "{2CD8A007-E189-409D-A2C8-9AF4EF3C72AA}",  # Beta
    "{0D50BFEC-CD6A-4F9A-964C-C7416E3ACB10}",  # Dev
    "{65C35B14-6C1D-4122-AC46-7148CC9D6497}",  # Canary
)


def webview2_registered() -> bool | None:
    """Mirror pywebview's Windows runtime/channel lookup without initializing IE."""
    import winreg

    uncertain = False
    locations = (
        (winreg.HKEY_CURRENT_USER, r"SOFTWARE\Microsoft\EdgeUpdate\Clients"),
        (winreg.HKEY_LOCAL_MACHINE, (
            r"SOFTWARE\Microsoft\EdgeUpdate\Clients" if platform.machine() == "x86"
            else r"SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients"
        )),
    )
    for channel in _WEBVIEW2_CHANNELS:
        for hive, prefix in locations:
            try:
                with winreg.OpenKey(hive, prefix + "\\" + channel) as key:
                    version, _ = winreg.QueryValueEx(key, "pv")
                # pywebview 6.2.1 accepts channels whose major version is >= 86.
                if int(str(version).split(".")[0]) >= 86:
                    return True
            except FileNotFoundError:
                continue
            except (TypeError, ValueError):
                # pywebview aborts its channel loop on a malformed version.
                return None
            except OSError:
                uncertain = True
    return None if uncertain else False


def framework_release() -> int | None:
    """Read the .NET Framework release, or return None when access is uncertain."""
    import winreg

    try:
        with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\Microsoft\NET Framework Setup\NDP\v4\Full") as key:
            release, _ = winreg.QueryValueEx(key, "Release")
            # pywebview 6.2.1 compares Release directly with an integer.
            # A malformed string must not pass our preflight and then make
            # the native import fall through to its IE configuration.
            return release if type(release) is int else None
    except FileNotFoundError:
        return 0
    except (OSError, ValueError, TypeError):
        return None


def missing_vc_runtime(error: BaseException) -> str | None:
    """Identify an explicitly named missing or unloadable MSVC DLL."""
    known = {"vcruntime140.dll", "vcruntime140_1.dll", "msvcp140.dll"}
    seen: set[int] = set()
    current: BaseException | None = error
    while current is not None and id(current) not in seen:
        seen.add(id(current))
        filename = getattr(current, "filename", None)
        if isinstance(current, FileNotFoundError) and filename:
            name = PureWindowsPath(str(filename)).name.lower()
            if name in known:
                return name
        if isinstance(current, FileNotFoundError):
            detail = str(current).lower()
            for name in known:
                if f"could not find module '{name}'" in detail:
                    return name
        current = current.__cause__ or current.__context__
    return None


def require_webview2() -> None:
    # Check the renderer pywebview will actually use, including its .NET and
    # runtime checks. Merely checking a registry key can give a false positive.
    import webview
    from webview.guilib import initialize

    if not webview.settings.get("WEBVIEW2_RUNTIME_PATH"):
        # Match the pinned pywebview 6.2.1 selection path. A configured
        # fixed runtime bypasses the registry checks in its _is_chromium().
        release = framework_release()
        if release is None:
            # The native detector cannot select Edge when it cannot read
            # Release; importing it now could initialize its IE fallback.
            # Unreadable does not mean missing or require an installation.
            raise FrameworkUnavailable(
                "未能确认 .NET Framework 4.6.2 或更新版本。请检查系统注册表读取权限和运行组件，"
                "并查看诊断日志。此提示不代表 .NET Framework 未安装。"
            )
        if release < 394802:
            raise FrameworkUnavailable(
                "未检测到 .NET Framework 4.6.2 或更新版本。请检查 Windows 的 .NET Framework，"
                "并按系统版本安装或启用支持的版本：\n"
                "https://learn.microsoft.com/dotnet/framework/install/on-windows-and-server"
            )
        registered = webview2_registered()
        if registered is not True:
            raise WebView2Unavailable(
                "未能确认可用的 WebView2。请检查 Microsoft Edge WebView2 Runtime，"
                "缺失时请下载安装后重试：\n"
                "https://developer.microsoft.com/microsoft-edge/webview2/\n"
                "如果已安装，请检查系统权限并查看诊断日志。"
            )

    gui = initialize("edgechromium")
    if gui.renderer != "edgechromium":
        raise WebView2Unavailable(
            "未能启用 WebView2。请检查是否安装 Microsoft Edge WebView2 Runtime，"
            "缺失时请下载安装后重试：\n"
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
        # This executes in pywebview's native initialization callback. Neither
        # diagnostic destination may hide the original failure or prevent the
        # other one from being attempted.
        try:
            self.sink.write_text(message, label="webview2")
        except Exception:  # best-effort diagnostics
            pass
        try:
            self.notify()
        except Exception:  # best-effort native notification
            pass
