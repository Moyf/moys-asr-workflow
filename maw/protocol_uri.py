"""Parse the external MAW protocol independently of the command-line interface."""

from __future__ import annotations

import re
from urllib.parse import unquote


MAX_URI_LENGTH = 8192
_QUERY_VALUE = re.compile(r"(?:[A-Za-z0-9._~-]|%[0-9A-Fa-f]{2})+")
_CONTROL = re.compile(r"[\x00-\x1f\x7f-\x9f]")


class ProtocolUriError(ValueError):
    """An external link cannot be opened."""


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
    return route, parameters
