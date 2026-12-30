"""Explicit local spelling pairs for the review workbench. No project or model access."""

from __future__ import annotations

import json
import os
import re
import secrets
import stat
import unicodedata
from contextlib import ExitStack, contextmanager
from pathlib import Path
from threading import Lock

from maw.combo_validation import validate_requirements
from maw.file_mutex import file_mutex
from maw.native_burn_output import (
    _check_directory, _identity, _open_windows_pin, _pin_directory, _reparse, _snapshot, _target_info,
)
from maw.review_workbench_boundaries import SMALL_NUMBER_WORD, _UNIT as _REVIEW_UNIT, quantities

_FILE = "review-terms.json"
_SCHEMA = "maw.review-terms.v1"
_LIMIT = 250
_MAX_BYTES = 96 * 1024
_LOCK = Lock()
_LIST = "list_review_terms"
_SAVE = "save_review_term"
_DELETE = "delete_review_term"
_PAIR = {"source", "target"}
_PRIVATE = re.compile(
    r"(?i)(?:(?<![a-z0-9])sk[-_]|gh[pousr]_|github_pat_|xox[baprs]-|AKIA[A-Z0-9]{12}|AIza[A-Z0-9_-]{12}|"
    r"eyJ[\w-]+\.|(?:api[-_ ]?key|bearer|authorization|password|secret|token)[ _-]+\S|"
    r"(?=[a-z0-9_-]*\d)[a-z0-9_-]{24,}|[a-z0-9]{16,}\.[a-z0-9]{8,}|www\.|"
    r"\.(?:env|srt|ass|mosp|json|txt|mp[34]|wav|exe|log|pem|key|com|cn|org)$)"
)
# A model separator after a letter is optional (GPT-6 / GPT 6). Preserve
# signs, decimal points, individual digit runs and attached units otherwise.
_ZH_UNIT = (
    r"人民币|美元|欧元|港元|日元|英镑|公里|千米|厘米|毫米|公斤|千克|毫克|毫升|小时|分钟|毫秒|微秒|"
    r"像素|帧率|千?瓦(?:时|特)?|平方[米尺]|立方米|摄氏度|华氏度|"
    r"[元角分秒时天年月日周倍折度克斤吨米升帧岁个次块套台件箱张笔人只层页部节集期代届寸尺码磅]"
)
_AMOUNT = re.compile(
    r"(?:人民币|美元|港币|日元|欧元|英镑|USD|EUR|CNY|RMB|HKD|JPY|GBP|百分之|千分之|负|正|[+-])? *"
    r"(?:\d+(?:\.\d+)*|\.\d+|[零〇一二两三四五六七八九十百千万亿壹贰叁肆伍陆柒捌玖拾佰仟萬億]+)"
    rf"(?: *[十百千万亿])?(?: *(?:[a-zA-Zμ]+|{_ZH_UNIT}))?"
)
_UNIT = re.compile(rf"[kMGTPmunμ]?(?:g|m|L|l|Hz|B|b|W|V|A|s)|lb|ft|in|mph|fps|kWh|{_ZH_UNIT}")
# A spelling pair can be just the changed token of a longer quantity. It
# cannot rely on the following unit still being present, as a full cue can.
_COUNT_WORD = re.compile(
    rf"(?<![a-z])(?:{SMALL_NUMBER_WORD}|"
    r"thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|"
    rf"fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|billion)(?![a-z])(?:\s*{_REVIEW_UNIT})?",
    re.IGNORECASE,
)
_ERRORS = {
    "invalid_request": "请检查词库操作、字段和确认信息。",
    "invalid_term": "请填写两个不同的 2–36 字符短词，避免句子、路径、凭证和格式标记。",
    "number_change": "数字或单位变化需要逐条人工核对。",
    "duplicate": "原写法已存在，请确认是否覆盖。",
    "stale": "词条已更改或不存在，请刷新后重试。",
    "cycle": "这些词条会形成循环替换。",
    "limit": "最多可保存 250 对短词。",
    "invalid_store": "本机词库损坏或超限，已保留原文件。",
    "storage_error": "无法安全访问本机词库，请稍后重试。",
}


class _Error(Exception):
    pass


def _term(raw: object) -> str:
    if (not isinstance(raw, str) or len(raw) > 256
            or any(unicodedata.category(c)[0] == "C" or c in "\u2028\u2029" for c in raw)):
        raise _Error("invalid_term")
    word = raw.strip()
    check = unicodedata.normalize("NFKC", word)
    if (not 2 <= len(word) <= 36 or not any(c.isalpha() for c in word)
            or len(word.split()) > 6 or _PRIVATE.search(check)
            or any(not (c.isalpha() or c.isdecimal() or c in " .+#_-'’·&") for c in word)
            or ".." in word or ". " in word or word.endswith(".")
            or (word.startswith(".") and check.lower().split()[0] != ".net")
            or word.startswith(("#", "_", "-", "+")) or word.endswith("_")):
        raise _Error("invalid_term")
    try:
        validate_requirements(check)
    except ValueError:
        raise _Error("invalid_term") from None
    return word


def _amounts(word: str) -> tuple[list[str], list[str], list[str]]:
    text = re.sub(r"(?<=[a-zA-Z])-(?=\d)", "", word)
    amounts = [value.replace(" ", "") for value in _AMOUNT.findall(text)]
    return amounts, quantities(text), _COUNT_WORD.findall(text)


def _safe_quantities(source: str, target: str) -> bool:
    source, target = (unicodedata.normalize("NFKC", s) for s in (source, target))
    if any(_UNIT.fullmatch(s) or re.fullmatch(_REVIEW_UNIT, s, re.IGNORECASE) for s in (source, target)):
        return False
    return _amounts(source) == _amounts(target)


def _stored_pair(raw: dict) -> tuple[str, str]:
    source, target = _term(raw["source"]), _term(raw["target"])
    if source == target:
        raise _Error("invalid_term")
    return source, target


def _pair(raw: dict) -> tuple[str, str]:
    source, target = _stored_pair(raw)
    if not _safe_quantities(source, target):
        raise _Error("number_change")
    return source, target


def _request(method: str, payload: dict) -> tuple[str, str, str | None] | None:
    if not isinstance(payload, dict):
        raise _Error("invalid_request")
    fields = set(payload)
    if method == _LIST and not fields:
        return None
    if method == _SAVE:
        if fields == _PAIR:
            return (*_pair(payload), None)
        if fields == _PAIR | {"overwrite", "previous"} and payload["overwrite"] is True:
            previous = _term(payload["previous"])
            if previous == payload["previous"]:
                return (*_pair(payload), previous)
    if method == _DELETE and fields == _PAIR | {"confirmed"} and payload["confirmed"] is True:
        # Legacy quantities may only be removed by confirming the exact stored
        # pair. Do not normalize a different spelling into a deletion request.
        source, target = _stored_pair(payload)
        if (source, target) != (payload["source"], payload["target"]):
            raise _Error("invalid_request")
        return source, target, target
    raise _Error("invalid_request")


def _check_cycles(terms: dict[str, str]) -> None:
    checked = set()
    for key in terms:
        chain = set()
        while key in terms and key not in checked:
            if key in chain:
                raise _Error("cycle")
            chain.add(key)
            key = terms[key]
        checked.update(chain)


def _update(terms: dict[str, str], method: str, source: str, target: str, previous: str | None):
    if previous is not None and terms.get(source) != previous:
        raise _Error("stale")
    if method == _DELETE:
        del terms[source]
        return
    if previous is not None and not _safe_quantities(source, previous):
        raise _Error("number_change")
    if previous is None:
        if source in terms:
            raise _Error("duplicate")
        if len(terms) >= _LIMIT:
            raise _Error("limit")
    terms[source] = target
    _check_cycles(terms)


def _unique(items):
    result = dict(items)
    if len(result) != len(items):
        raise ValueError
    return result


def _parse(data: bytes) -> dict[str, str]:
    try:
        doc = json.loads(data.decode("utf-8"), object_pairs_hook=_unique)
        if (not isinstance(doc, dict) or set(doc) != {"schema", "terms"} or doc["schema"] != _SCHEMA
                or not isinstance(doc["terms"], list) or len(doc["terms"]) > _LIMIT):
            raise ValueError
        terms = {}
        for item in doc["terms"]:
            if not isinstance(item, dict) or set(item) != _PAIR:
                raise ValueError
            source, target = _stored_pair(item)
            if source in terms or (source, target) != (item["source"], item["target"]):
                raise ValueError
            terms[source] = target
        _check_cycles(terms)
        return terms
    except (ValueError, RecursionError, _Error):
        raise _Error("invalid_store") from None


@contextmanager
def _directory(root: Path, *, create: bool):
    try:
        info = root.lstat()
    except FileNotFoundError:
        if root == root.parent:
            raise
        if not create:
            yield None
            return
        with _directory(root.parent, create=True) as (parent, _):
            try:
                os.mkdir(root if parent is None else root.name, mode=0o700, dir_fd=parent)
            except FileExistsError:
                pass
            info = root.lstat()
    if not stat.S_ISDIR(info.st_mode) or _reparse(info):
        raise ValueError
    with _pin_directory(root, _identity(info)) as fd:
        yield fd, _identity(info)


def _read_bytes(path: Path, fd: int | None, limit: int):
    info = _target_info(path, fd)
    if info is None:
        return None, None
    if info.st_size > limit:
        raise _Error("invalid_store")
    with ExitStack() as stack:
        if os.name == "nt":
            _open_windows_pin(path, stack)
        flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0)
        handle = os.open(path if fd is None else path.name, flags, dir_fd=fd)
        with os.fdopen(handle, "rb") as stream:
            opened = os.fstat(handle)
            if not os.path.samestat(info, opened) or opened.st_nlink != 1:
                raise ValueError
            data = stream.read(limit + 1)
            if len(data) > limit:
                raise _Error("invalid_store")
    return data, _snapshot(info)


def _read(path: Path, fd: int | None):
    data, original = _read_bytes(path, fd, _MAX_BYTES)
    return ({} if data is None else _parse(data)), original


def _publish_json(path, fd, identity, original, document):
    _publish_text(path, fd, identity, original, json.dumps(document, ensure_ascii=False) + "\n")


def _publish_text(path, fd, identity, original, text):
    temporary = path.with_name(f".{path.stem}-{secrets.token_hex(16)}.tmp")
    temp = temporary if fd is None else temporary.name
    dest = path if fd is None else path.name
    handle = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600, dir_fd=fd)
    try:
        with os.fdopen(handle, "w", encoding="utf-8", newline="\n") as stream:
            stream.write(text)
            stream.flush()
            os.fsync(handle)
            staged = os.fstat(handle)
        _check_directory(path.parent, identity)
        info = _target_info(path, fd)
        if (_snapshot(info) if info else None) != original:
            raise _Error("stale")
        current = _target_info(temporary, fd)
        if current is None or not os.path.samestat(staged, current):
            raise ValueError
        if original is not None:
            os.replace(temp, dest, src_dir_fd=fd, dst_dir_fd=fd)
        elif os.name == "nt":
            os.rename(temp, dest)
        else:
            os.link(temp, dest, src_dir_fd=fd, dst_dir_fd=fd, follow_symlinks=False)
    finally:
        try:
            os.unlink(temp, dir_fd=fd)
        except FileNotFoundError:
            pass


def _rows(terms):
    return [{"source": source, "target": target} for source, target in terms.items()]


def review_terms(root: Path, method: str, payload: dict) -> dict:
    """The Launcher supplies the app data root. Only an explicit insert may create a store."""
    try:
        change = _request(method, payload)
        if not isinstance(root, Path) or not root.is_absolute() or ".." in root.parts or root == root.parent:
            raise ValueError
        path = root / _FILE
        with _LOCK, ExitStack() as stack:
            insert = change is not None and change[2] is None
            directory = stack.enter_context(_directory(root, create=insert))
            if directory is None or (not insert and _target_info(path, directory[0]) is None):
                if change:
                    raise _Error("stale")
                return {"ok": True, "terms": []}
            fd, identity = directory
            if change:
                stack.enter_context(file_mutex(root / ".review-terms.lock", timeout=2, directory_fd=fd, secure=True))
            terms, original = _read(path, fd)
            if change:
                _update(terms, method, *change)
            rows = _rows(terms)
            if change:
                _publish_json(path, fd, identity, original, {"schema": _SCHEMA, "terms": rows})
            # Inactive rows still count toward capacity and duplicate/cycle
            # checks. Only the separate management list may expose them.
            result = {"ok": True, "terms": []}
            for row in rows:
                key = "terms" if _safe_quantities(row["source"], row["target"]) else "inactiveTerms"
                result.setdefault(key, []).append(row)
            return result
    except _Error as error:
        code = error.args[0]
    except (OSError, ValueError, RuntimeError):
        code = "storage_error"
    return {"ok": False, "code": code, "detail": _ERRORS[code]}
