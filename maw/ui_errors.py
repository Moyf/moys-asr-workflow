"""Desktop UI failures. Branch on code, render messageId with args, retain error for older clients."""

import errno
import json
import socket
import subprocess
from typing import Any
from urllib.error import HTTPError, URLError

try:
    from requests import exceptions as transport
except ModuleNotFoundError:  # The isolated OCR worker does not require requests.
    transport = None


def ui_error(code: str, error: str, *, message_id: str = "", args: tuple = (), **fields: Any) -> dict[str, Any]:
    result = {"ok": False, "code": code, "error": error, **fields}
    if message_id:
        result.update(messageId=message_id, args=list(args))
    return result


def editor_error(code: str, template: str, *args: str | int | Exception, message_id: str = "", **fields: Any) -> dict[str, Any]:
    """Only pass display-safe values. Format the legacy fallback once, never parse exception text."""
    if len(args) == 1 and isinstance(args[0], Exception):
        fields["causeId"] = failure_id(args[0], "system.unexpected")
        args = (str(args[0]),)
    return ui_error(code, template.format(*args), message_id=message_id or f"editor.error.{code}",
                    args=args, **fields)

# Only public classifications cross the UI boundary. Never serialize exception
# attributes, request bodies, command lines or response objects as format args.
_PROVIDER_STATUS = {
    401: "auth", 402: "quota", 403: "forbidden", 404: "endpoint",
    408: "timeout", 413: "large", 429: "limit", 504: "timeout",
}
_CATEGORY = {
    "network": "network", "protocol": "protocol", "cancelled": "cancelled",
    "provider_response": "provider", "timeout": "timeout",
}
_ERRNO = {
    errno.ENOSPC: "space", errno.EROFS: "readonly", errno.ENAMETOOLONG: "path",
    errno.ENOMEM: "memory", errno.EBUSY: "locked", errno.ETIMEDOUT: "timeout",
    errno.ENETUNREACH: "network", errno.EHOSTUNREACH: "network",
}


def failure_id(error: BaseException, default: str = "") -> str:
    """Prefer a concrete cause over a wrapper. A local HTTP 403 is not a provider 403."""
    current = error
    for _ in range(5):
        status = getattr(current, "status_code", None)
        if isinstance(current, HTTPError):
            status = current.code
        elif transport and isinstance(current, transport.HTTPError) and current.response is not None:
            status = current.response.status_code
        if isinstance(status, int) and 400 <= status < 600:
            kind = _PROVIDER_STATUS.get(status, "service" if status >= 500 else "provider")
            return f"system.{kind}"
        if isinstance(current, URLError) and isinstance(current.reason, TimeoutError):
            return "system.timeout"
        if isinstance(current, (TimeoutError, subprocess.TimeoutExpired)) or (transport and isinstance(current, transport.Timeout)):
            return "system.timeout"
        if transport and isinstance(current, transport.JSONDecodeError):
            return "system.protocol"
        if isinstance(current, (ConnectionError, socket.gaierror, URLError)) or (transport and isinstance(current, transport.RequestException)):
            return "system.network"
        if isinstance(current, MemoryError):
            return "system.memory"
        if isinstance(current, OSError):
            if getattr(current, "winerror", None) in (32, 33):
                return "system.locked"
            if getattr(current, "winerror", None) == 206:
                return "system.path"
            if current.errno in _ERRNO:
                return f"system.{_ERRNO[current.errno]}"
            if isinstance(current, PermissionError):
                return "system.access" if current.errno is not None else "system.denied"
            if isinstance(current, FileNotFoundError):
                return "system.missing"
            if isinstance(current, FileExistsError):
                return "system.exists"
        category = getattr(current, "category", "")
        if category in _CATEGORY:
            return f"system.{_CATEGORY[category]}"
        if isinstance(current, subprocess.CalledProcessError):
            return "system.process"
        if isinstance(current, UnicodeDecodeError):
            return "system.encoding"
        if isinstance(current, json.JSONDecodeError):
            return "system.json"
        if current.__cause__ is None:
            break
        current = current.__cause__
    return "system.io" if isinstance(current, OSError) else default


def exception_payload(error: Exception, **fields: Any) -> dict[str, Any]:
    """Local HTTP handlers add the status code when no operation-specific code exists."""
    result = {"ok": False, "error": str(error), **fields}
    result.update(failure_fields(error))
    return result


def failure_fields(error: Exception) -> dict[str, Any]:
    """Preserve existing event codes and separately redacted diagnostics."""
    message_id = failure_id(error)
    return {"messageId": message_id, "args": []} if message_id else {}
