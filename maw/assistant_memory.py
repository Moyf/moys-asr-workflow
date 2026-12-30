"""Local, user-confirmed references for the editor and reusable ASR vocabulary."""
from __future__ import annotations

import hashlib
import os
import re
import unicodedata
from contextlib import ExitStack
from pathlib import Path
from threading import Lock

from maw.app_paths import default_app_data_root
from maw.combo_validation import validate_requirements
from maw.file_mutex import file_mutex
from maw.hotword_matching import Spelling, nearby_spellings
from maw.review_terms import _Error, _directory, _publish_text, _read_bytes

_FILES = {"memory": "Memory.md", "hotwords": "global-hotwords.txt"}
_LIMIT = {"memory": 2000, "hotwords": 20000}
_LOCK = Lock()


class PersonalRevisionChanged(ValueError):
    """An approved memory or hotword revision is no longer current."""


def _revision(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _library_lines(text: str):
    """Yield (scope, entry, original line). A bare heading changes the scope, an inline tag doesn't."""
    section = ""
    for raw in text.splitlines():
        line = raw.strip()
        heading = re.fullmatch(r"\[([^\[\]]*)\]", line)
        if heading:
            section = heading[1].strip()
            yield section, None, line
            continue
        tag = re.match(r"^\[([^\]\n]+)\]\s*", line)
        yield (tag[1].strip(), line[tag.end():], line) if tag else (section, line, line)


def _normalize(kind: str, value: str) -> str:
    value = value.replace("\r\n", "\n").replace("\r", "\n")
    if kind == "hotwords":
        lines, seen = [], set()
        blank = False
        for topic, entry, line in _library_lines(value):
            if not line:
                blank = True
                continue
            if entry is None:
                # Repeated headings (including []) have meaning. Keep a
                # single spacer before each section if the author used one.
                if blank and lines:
                    lines.append("")
            elif (topic, entry) in seen:
                continue
            else:
                seen.add((topic, entry))
            lines.append(line)
            blank = False
        value = "\n".join(lines)
    return value.rstrip("\n") if value.strip() else ""


def personal_document(root: Path, kind: str, payload: dict, *, save: bool = False) -> dict:
    """Read one fixed file or replace exactly the version displayed in the editor."""
    if kind not in _FILES or not isinstance(payload, dict) or set(payload) != ({"text", "revision"} if save else set()):
        return {"ok": False, "code": "invalid_request"}
    return _local_text(root / "xiaomo" / _FILES[kind], kind, payload, _LIMIT[kind], save=save)


def episode_words(root: Path, payload: dict, *, save: bool = False) -> dict:
    """Keep pending episode words local, outside the reusable library and AI references."""
    fields = {"mediaPath", "text", "revision"} if save else {"mediaPath"}
    if not isinstance(payload, dict) or set(payload) != fields:
        return {"ok": False, "code": "invalid_request"}
    media = payload["mediaPath"]
    if not isinstance(media, str) or not media.strip() or "\x00" in media:
        return {"ok": False, "code": "invalid_request"}
    try:
        # Do not probe arbitrary files as the user types a path.
        key = _revision(os.path.normcase(os.path.abspath(media.strip())))
    except (OSError, ValueError):
        return {"ok": False, "code": "invalid_request"}
    path = root / "xiaomo" / "episode-words" / (key + ".txt")
    return _local_text(path, "episode", payload, 2000, save=save)


def _local_text(path: Path, kind: str, payload: dict, limit: int, *, save: bool) -> dict:
    folder = path.parent
    if save:
        try:
            updated = _normalize(kind, validate_requirements(payload["text"], limit=limit))
        except ValueError:
            return {"ok": False, "code": "invalid_text", "detail": f"最多 {limit} 字，请移除路径、链接和密钥。"}
    try:
        with _LOCK, ExitStack() as stack:
            directory = stack.enter_context(_directory(folder, create=save))
            text = ""
            if directory is not None:
                fd, identity = directory
                if save:
                    stack.enter_context(file_mutex(folder / ".memory.lock", timeout=2, directory_fd=fd, secure=True))
                data, original = _read_bytes(path, fd, limit * 4 + 192)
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
            raise PersonalRevisionChanged("记忆或全局热词已变化，请在小墨中重新确认后再发送。")
        try:
            text = validate_requirements(document["text"], limit=_LIMIT[kind])
        except ValueError:
            raise ValueError(f"最多 {_LIMIT[kind]} 字，请移除路径、链接和密钥。") from None
        if text:
            result[kind] = text
    return result


def _fold(text: str) -> str:
    return unicodedata.normalize("NFKC", text).casefold()


def topic_names(value: object) -> list[str]:
    if not isinstance(value, list) or any(
        not isinstance(item, str) or not item.strip() or re.search(r"[\[\]|\r\n]", item) for item in value
    ):
        raise ValueError("专题名称无效。")
    names = list(dict.fromkeys(item.strip() for item in value))
    validate_requirements("\n".join(names), limit=_LIMIT["hotwords"])
    return names


def hotword_scope(value: object) -> dict:
    """Only the names of local topics and the episode's own words travel with a project."""
    if (not isinstance(value, dict) or set(value) != {"include_global", "topics", "words"}
            or type(value["include_global"]) is not bool):
        raise ValueError("请重新选择专题热词。")
    return {"include_global": value["include_global"], "topics": topic_names(value["topics"]),
            "words": validate_requirements(value["words"]).strip()}


def scoped_library(library: str, scope: dict, *, source_ranks: dict[str, int] | None = None) -> str:
    """Resolve each spelling once, in project, linked topics, global order."""
    topics = set(scope["topics"])
    layers = [scope["words"].splitlines(), [], []]
    for topic, entry, _ in _library_lines(library):
        if not entry:
            continue
        if topic in topics:
            layers[1].append(entry)
        elif not topic and scope["include_global"]:
            layers[2].append(entry)
    result: dict[str, list[str]] = {}
    owners = {}
    for rank, layer in enumerate(layers):
        for line in layer:
            name, *aliases = (part.strip() for part in line.split("|"))
            if not name:
                continue
            key = _fold(name)
            owner = owners.setdefault(key, key)
            if owner != key:
                continue
            entry = result.setdefault(key, [name])
            if source_ranks is not None:
                source_ranks.setdefault(entry[0], rank)
            for alias in aliases:
                if alias and _fold(alias) not in owners:
                    owners[_fold(alias)] = key
                    entry.append(alias)
    return "\n".join(" | ".join(parts) for parts in result.values())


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


def relevant_hotwords(library: str, text: str, *, asr: bool = True, scope: dict | None = None,
                      spellings: dict[str, Spelling] | None = None) -> str:
    """Select approved standards. Only observed spellings may accompany proofreading."""
    query = _fold(text)
    if not query.strip():
        return ""
    source_ranks: dict[str, int] = {}
    if scope is not None:
        library = scoped_library(library, scope, source_ranks=source_ranks)
    # For proofreading, reserve the limited context for likely mistakes ahead
    # of names already spelled correctly. Other tasks keep exact hits first.
    exact, alias_hit, close = (2, 0, 1) if spellings is not None else (0, 1, 2)
    names, known, matches, pairs = {}, set(), {}, {}
    for _, entry, _ in _library_lines(library):
        if not entry:
            continue
        name, *aliases = (v.strip() for v in entry.split("|"))
        if not name or len(name) > 100:
            continue
        key = _fold(name)
        names[key] = name
        known.add(key)
        if _contains(query, key):
            matches[name] = exact
        for alias in filter(None, aliases):
            source = _fold(alias)
            known.add(source)
            if _contains(query, source):
                matches[name] = min(matches.get(name, alias_hit), alias_hit)
                pairs[source] = Spelling(name)

    for source, option in nearby_spellings(names, query, known, asr=asr):
        priority = 3 if option.weak else close
        matches[option.name] = min(matches.get(option.name, priority), priority)
        pairs[source] = option

    def selection_order(word: str):
        # Preserve explicit aliases and close corrections first. A weak
        # project or topic clue can then outrank an already-correct global
        # word, but not an exact hit from the same source.
        quality = matches[word]
        group = min(quality, exact) if spellings is not None else quality
        return group, source_ranks.get(word, 2), quality, -len(word)

    selected, budget = [], 480
    for name in sorted(matches, key=selection_order):
        if len(selected) >= 12:
            break
        if len(name) <= budget:
            selected.append(name)
            budget -= len(name) + 1
    if spellings is not None:
        for source, option in pairs.items():
            if option.name in selected and len(source) <= 40:
                spellings[source] = option
    return "\n".join(selected)
