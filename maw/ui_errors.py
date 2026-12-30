"""Desktop UI failures. Branch on code, render messageId with args, retain error for older clients."""

from typing import Any


def ui_error(code: str, error: str, *, message_id: str = "", args: tuple = (), **fields: Any) -> dict[str, Any]:
    result = {"ok": False, "code": code, "error": error, **fields}
    if message_id:
        result.update(messageId=message_id, args=list(args))
    return result


def editor_error(code: str, template: str, *args: str | int, message_id: str = "", **fields: Any) -> dict[str, Any]:
    """Only pass display-safe values. Format the legacy fallback once, never parse exception text."""
    return ui_error(code, template.format(*args), message_id=message_id or f"editor.error.{code}",
                    args=args, **fields)
