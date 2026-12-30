"""Shared validation for explicitly entered combination requirements."""

import re

_PRIVATE = re.compile(
    r"(?i)(?:(?<![A-Za-z0-9])[A-Z]:[\\/]|\\\\[^\s]+|"
    r"(?<![A-Za-z0-9])(?:~|\.{1,2})[\\/][^\s/\\]+|"
    r"(?<![A-Za-z0-9])[^\s/\\，。！？：；、]+\\[^\s/\\，。！？：；、]+|"
    r"(?<![A-Za-z0-9])/[^\s/\\]+(?:/[^\s/\\]+|\.[A-Za-z0-9]{1,10}\b)|https?://|"
    r"(?<![A-Za-z0-9])(?:api[_-]?key|authorization|password|secret|token)[\"'“”‘’「」『』]?\s*[:=：]|"
    r"(?<![A-Za-z0-9])bearer\s+\S+|(?<![A-Za-z0-9])sk-[A-Za-z0-9_-]{12,})"
)


def validate_requirements(value: object, *, limit: int = 2000) -> str:
    if not isinstance(value, str) or len(value) > limit or "\x00" in value or _PRIVATE.search(value):
        raise ValueError("Workflow requirements contain invalid or private data")
    return value
