"""Local, user-confirmed references for the editor and reusable ASR vocabulary."""
from __future__ import annotations

import hashlib
import re
import unicodedata
from contextlib import ExitStack
from pathlib import Path
from threading import Lock

from maw.app_paths import default_app_data_root
from maw.combo_validation import validate_requirements
from maw.file_mutex import file_mutex
from maw.review_terms import _Error, _directory, _publish_text, _read_bytes

_FILES = {"memory": "Memory.md", "hotwords": "global-hotwords.txt"}
_LIMIT = {"memory": 2000, "hotwords": 20000}
_LOCK = Lock()


def _revision(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _normalize(kind: str, value: str) -> str:
    value = value.replace("\r\n", "\n").replace("\r", "\n")
    if kind == "hotwords":
        words = (line.strip() for line in value.splitlines())
        value = "\n".join(dict.fromkeys(word for word in words if word))
    return value.rstrip("\n") if value.strip() else ""


def personal_document(root: Path, kind: str, payload: dict, *, save: bool = False) -> dict:
    """Read one fixed file or replace exactly the version displayed in the editor."""
    if kind not in _FILES or not isinstance(payload, dict) or set(payload) != ({"text", "revision"} if save else set()):
        return {"ok": False, "code": "invalid_request"}
    folder = root / "xiaomo"
    path = folder / _FILES[kind]
    if save:
        try:
            updated = _normalize(kind, validate_requirements(payload["text"], limit=_LIMIT[kind]))
        except ValueError:
            return {"ok": False, "code": "invalid_text", "detail": f"最多 {_LIMIT[kind]} 字，请移除路径、链接和密钥。"}
    try:
        with _LOCK, ExitStack() as stack:
            directory = stack.enter_context(_directory(folder, create=save))
            text = ""
            if directory is not None:
                fd, identity = directory
                if save:
                    stack.enter_context(file_mutex(folder / ".memory.lock", timeout=2, directory_fd=fd, secure=True))
                data, original = _read_bytes(path, fd, _LIMIT[kind] * 4 + 192)
                if data:
                    text = _normalize(kind, data.decode("utf-8-sig"))
                if save:
                    if payload["revision"] != _revision(text):
                        raise _Error("stale")
                    if text != updated:
                        _publish_text(path, fd, identity, original, updated + "\n" if updated else "")
                    text = updated
            return {"ok": True, "text": text, "revision": _revision(text)}
    except _Error as error:
        if error.args[0] == "stale":
            return {"ok": False, "code": "stale", "detail": "内容已在别处修改，请重新打开后核对。"}
    except (OSError, RuntimeError, ValueError):
        pass
    return {"ok": False, "code": "storage_error", "detail": "无法读写本机记忆或全局热词，请检查文件。"}


def selected_references(revisions: object) -> dict[str, str]:
    """Resolve only the individually approved versions, immediately before a model task."""
    if not isinstance(revisions, dict) or set(revisions) - _FILES.keys():
        raise ValueError("请重新确认小墨的记忆与热词。")
    result = {}
    for kind, revision in revisions.items():
        document = personal_document(default_app_data_root(), kind, {})
        if not document["ok"] or document["revision"] != revision:
            raise ValueError("记忆或全局热词已变化，请在小墨中重新确认后再发送。")
        try:
            text = validate_requirements(document["text"], limit=_LIMIT[kind])
        except ValueError:
            raise ValueError(f"最多 {_LIMIT[kind]} 字，请移除路径、链接和密钥。") from None
        if text:
            result[kind] = text
    return result


def _fold(text: str) -> str:
    return unicodedata.normalize("NFKC", text).casefold()


def _contains(text: str, word: str) -> bool:
    # Don't match AI inside "mail" or a player ID inside a longer ID.
    start = text.find(word)
    while start >= 0:
        end = start + len(word)
        left = text[start - 1] if start else ""
        right = text[end:end + 1]
        if not ((_identifier(word[0]) and _identifier(left)) or (_identifier(word[-1]) and _identifier(right))):
            return True
        start = text.find(word, start + 1)
    return False


def _identifier(char: str) -> bool:
    return char.isascii() and (char.isalnum() or char == "_")


def relevant_hotwords(library: str, text: str) -> str:
    """Search only the current request. Never transmit categories or unrelated aliases."""
    query = _fold(text)
    if not query.strip():
        return ""
    matches: dict[str, int] = {}
    names: list[str] = []
    for line in library.splitlines():
        name, *aliases = (v.strip() for v in re.sub(r"^\[[^\]\n]+\]\s*", "", line).split("|"))
        if not name or len(name) > 100:
            continue
        if _contains(query, _fold(name)):
            matches[name] = 0
        elif any(alias and _contains(query, _fold(alias)) for alias in aliases):
            matches.setdefault(name, 1)
        elif re.fullmatch(r"[\u4e00-\u9fff]{2,12}", name):
            names.append(name)
    # Reuse the optional term-phonetic dependency. Plain installs keep exact and alias lookup.
    if names and len(matches) < 12 and re.search(r"[\u4e00-\u9fff]{2}", query):
        try:
            from pypinyin import lazy_pinyin
        except ImportError:
            pass
        else:
            sounds = " " + " ".join(lazy_pinyin(query)) + " "
            for name in names:
                if " " + " ".join(lazy_pinyin(name)) + " " in sounds:
                    matches.setdefault(name, 2)
    selected, budget = [], 480
    for name in sorted(matches, key=lambda word: (matches[word], -len(word))):
        if len(selected) >= 12:
            break
        if len(name) <= budget:
            selected.append(name)
            budget -= len(name) + 1
    return "\n".join(selected)
