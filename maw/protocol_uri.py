"""Parse the external MAW protocol independently of the command-line interface."""

from __future__ import annotations

import re
from pathlib import PureWindowsPath
from urllib.parse import unquote


MAX_URI_LENGTH = 8192
_QUERY_VALUE = re.compile(r"(?:[A-Za-z0-9._~-]|%[0-9A-Fa-f]{2})+")
_CONTROL = re.compile(r"[\x00-\x1f\x7f-\x9f]")
_DRIVE_ROOT = re.compile(r"[A-Za-z]:\\")
_INVALID_PATH_CHARS = re.compile(r'[<>:"|?*]')
_MAX_TIME_MS = 2**53 - 1


class ProtocolUriError(ValueError):
    """An external link cannot be opened."""


def protocol_project_path(value: str) -> PureWindowsPath:
    """Validate drive and standard UNC paths without probing the filesystem."""
    path = value.replace("/", "\\")
    if _DRIVE_ROOT.match(path):
        parts = path[3:].split("\\")
    elif path.startswith("\\\\"):
        parts = path[2:].split("\\")
        if len(parts) < 3:
            raise ProtocolUriError("UNC 路径必须包含服务器、共享和工程文件。")
    else:
        raise ProtocolUriError("工程须使用盘符或 UNC 绝对路径。")
    if any(not part or part.endswith((" ", ".")) or _INVALID_PATH_CHARS.search(part)
           or PureWindowsPath(part).is_reserved() for part in parts):
        raise ProtocolUriError("工程路径包含不支持的 Windows 路径组件。")
    candidate = PureWindowsPath(path)
    if candidate.suffix.lower() != ".mosp":
        raise ProtocolUriError("MAW 链接只能打开 .mosp 工程。")
    return candidate


def parse_protocol_uri(uri: str) -> tuple[str, dict[str, str]]:
    """Parse only the MAW routes and decode each query value exactly once."""
    if len(uri) > MAX_URI_LENGTH or not uri.isascii() or _CONTROL.search(uri):
        raise ProtocolUriError("MAW 链接过长或包含未编码的字符。")
    if uri[:6].lower() != "maw://":
        raise ProtocolUriError("链接必须以 maw:// 开头。")

    route, separator, query = uri[6:].partition("?")
    if route == "launcher":
        if separator:
            raise ProtocolUriError("maw://launcher 不接受参数。")
        return route, {}
    if route != "editor":
        raise ProtocolUriError("不支持的 MAW 链接入口。")
    if not separator:
        return route, {}

    parameters: dict[str, str] = {}
    for field in query.split("&"):
        key, equals, encoded = field.partition("=")
        if key not in {"file", "time"} or key in parameters:
            raise ProtocolUriError("编辑器链接包含未知或重复的参数。")
        if not equals or not _QUERY_VALUE.fullmatch(encoded):
            raise ProtocolUriError("链接参数必须使用 UTF-8 百分号编码。")
        try:
            value = unquote(encoded, encoding="utf-8", errors="strict")
        except UnicodeError as error:
            raise ProtocolUriError("链接参数不是有效的 UTF-8。") from error
        if _CONTROL.search(value):
            raise ProtocolUriError("链接参数包含控制字符。")
        parameters[key] = value
    if "file" in parameters:
        protocol_project_path(parameters["file"])
    if "time" in parameters:
        value = parameters["time"]
        if not re.fullmatch(r"[0-9]{1,16}", value) or int(value) > _MAX_TIME_MS:
            raise ProtocolUriError("time 必须为有效的非负整数毫秒。")
    return route, parameters
