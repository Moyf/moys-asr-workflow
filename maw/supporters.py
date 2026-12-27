"""Public supporter directory with offline fallback.

Only this module downloads directory data. It never reads application secrets.
The manifest URL is fixed in the application, not supplied by the WebView.
The interface consumes only the published display names; profile links and
avatars are not exported by the maintenance side and are never requested.
"""

from __future__ import annotations

import json
import os
import re
import sys
import tempfile
import threading
from datetime import date, datetime, timezone
from decimal import Decimal, InvalidOperation
from http.client import HTTPException
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

from maw.app_paths import default_app_data_root
from maw.web_build import _try_lock, _unlock


MANIFEST_URL = "https://raw.githubusercontent.com/Moyf/moys-asr-workflow/main/supporters/supporters.json"
MAX_MANIFEST_BYTES = 4 * 1024 * 1024
MAX_SUPPORTERS = 10_000
NETWORK_TIMEOUT = 4
# The initial bundled empty snapshot is a placeholder, not a published removal.
_PLACEHOLDER_DATE = "2026-12-03"


def _amount(value: object) -> str:
    """Normalize cumulative CNY amounts exactly, without binary-float sorting."""
    if (
        isinstance(value, bool)
        or not isinstance(value, (int, float, str))
        or len(str(value)) > 32
    ):
        raise ValueError("Invalid supporter amount")
    try:
        amount = Decimal(str(value))
        if (
            not amount.is_finite()
            or not 0 <= amount <= 1_000_000_000
            or amount != amount.quantize(Decimal("0.01"))
        ):
            raise ValueError("Invalid supporter amount")
        return format(amount, ".2f")
    except InvalidOperation as error:
        raise ValueError("Invalid supporter amount") from error


def validate_manifest(value: object) -> dict:
    """Validate the entire document before replacing a known-good cache."""
    if (
        not isinstance(value, dict)
        or type(value.get("schema_version")) is not int
        or value["schema_version"] != 1
    ):
        raise ValueError("Unsupported supporter schema")
    updated = value.get("updated_at")
    if not isinstance(updated, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", updated):
        raise ValueError("Invalid update date")
    date.fromisoformat(updated)
    if value.get("currency", "CNY") != "CNY":
        raise ValueError("Invalid directory display settings")
    rows = value.get("supporters")
    if not isinstance(rows, list) or len(rows) > MAX_SUPPORTERS:
        raise ValueError("Invalid supporter list")
    supporters = []
    seen = set()
    for row in rows:
        if not isinstance(row, dict):
            raise ValueError("Invalid supporter")
        identifier, name = row.get("id"), row.get("name")
        if (
            not isinstance(identifier, str)
            or not re.fullmatch(r"[A-Za-z0-9_-]{1,80}", identifier)
            or identifier in seen
        ):
            raise ValueError("Invalid or duplicate supporter id")
        if (
            not isinstance(name, str)
            or not name.strip()
            or len(name) > 80
            or any(ord(char) < 32 or 0xD800 <= ord(char) <= 0xDFFF for char in name)
        ):
            raise ValueError("Invalid supporter name")
        seen.add(identifier)
        # Only the published display name is consumed; profile links, avatars,
        # GitHub handles, and tiers are not exported and are never surfaced
        # even if an older snapshot still carries them.
        item = {
            "id": identifier,
            "name": name.strip(),
            "amount": _amount(row.get("amount", 0)),
        }
        supporters.append(item)
    # Python's stable sort preserves the maintained order when amounts tie.
    supporters.sort(key=lambda row: Decimal(row["amount"]), reverse=True)
    return {
        "schema_version": 1,
        "updated_at": updated,
        "currency": "CNY",
        "supporters": supporters,
    }


class _SafeRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        parts = urlsplit(
            newurl
        )  # Never follow redirects away from the fixed manifest host.
        if (parts.scheme, parts.hostname) != (
            "https",
            urlsplit(MANIFEST_URL).hostname,
        ) or parts.port not in (None, 443):
            raise ValueError("Redirect away from the manifest host")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def _download(url: str, limit: int, etag: str = "") -> tuple[bytes | None, str]:
    headers = {"User-Agent": "MAW-Supporters/1", "Accept": "application/json"}
    if etag:
        headers["If-None-Match"] = etag
    try:
        with build_opener(_SafeRedirect()).open(
            Request(url, headers=headers), timeout=NETWORK_TIMEOUT
        ) as response:
            data = response.read(limit + 1)
            if len(data) > limit:
                raise ValueError("Response too large")
            return data, str(response.headers.get("ETag", ""))[:256]
    except HTTPError as error:
        if error.code == 304:
            return None, etag
        raise


def _write_atomic(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    # Unique files also allow two independently running Launchers to refresh.
    with tempfile.NamedTemporaryFile(
        dir=path.parent, prefix=".supporters-", suffix=".tmp", delete=False
    ) as handle:
        temporary = Path(handle.name)
        try:
            handle.write(data)
        except BaseException:
            handle.close()
            temporary.unlink(missing_ok=True)
            raise
    try:
        os.replace(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)


def _read_cache(root: Path) -> tuple[bytes | None, dict | None, str, str]:
    try:
        with (root / "directory.json").open("rb") as handle:
            raw = handle.read(MAX_MANIFEST_BYTES * 2 + 1)
    except FileNotFoundError:
        return None, None, "", ""
    if len(raw) > MAX_MANIFEST_BYTES * 2:
        return raw, None, "", ""
    try:
        cached = json.loads(raw)
        if cached.get("source_url") != MANIFEST_URL:
            return raw, None, "", ""
        return (
            raw,
            validate_manifest(cached["document"]),
            str(cached.get("etag", ""))[:256],
            str(cached.get("checked_at", ""))[:40],
        )
    except (ValueError, KeyError, TypeError, AttributeError, RecursionError):
        return raw, None, "", ""


def _intersection(left: dict, right: dict) -> dict:
    """For equal-date snapshots retain only identical public identities."""
    allowed = {(row["id"], row["name"]) for row in right["supporters"]}
    return {
        **left,
        "supporters": [
            row for row in left["supporters"] if (row["id"], row["name"]) in allowed
        ],
    }


def _bundled_manifest_path() -> Path:
    root = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parents[1]))
    return root / "supporters" / "supporters.json"


class SupporterDirectory:
    def __init__(self, cache_root: Path | None = None) -> None:
        self._root = cache_root or default_app_data_root() / "cache" / "supporters"
        self._lock = threading.Lock()
        self._automatic_checked = False
        self._refreshing = False
        self._error = ""
        self._etag = ""
        self._checked_at = ""
        self._document = None
        self._placeholder = False
        self._source = "none"
        self._worker: threading.Thread | None = None
        # PyInstaller keeps these read-only resources under _MEIPASS. Source
        # runs read the same file from the repository, independent of cwd.
        try:
            with _bundled_manifest_path().open("rb") as handle:
                raw = handle.read(MAX_MANIFEST_BYTES + 1)
            if len(raw) > MAX_MANIFEST_BYTES:
                raise ValueError("Bundled manifest too large")
            self._document = validate_manifest(json.loads(raw))
            self._placeholder = (
                self._document["updated_at"] == _PLACEHOLDER_DATE
                and not self._document["supporters"]
            )
            self._source = "bundled"
        except (OSError, ValueError, TypeError, RecursionError):
            pass
        try:
            _, document, etag, checked_at = _read_cache(self._root)
            if document is not None and (
                self._document is None
                or self._placeholder
                or document["updated_at"] > self._document["updated_at"]
            ):
                self._document, self._etag, self._checked_at = (
                    document,
                    etag,
                    checked_at,
                )
                self._placeholder = False
                self._source = "cache"
            elif (
                document is not None
                and document["updated_at"] == self._document["updated_at"]
            ):
                merged = _intersection(document, self._document)
                self._document, self._etag, self._checked_at = (
                    merged,
                    etag if merged == document else "",
                    checked_at,
                )
                self._placeholder = False
                self._source = "cache"
        except OSError:
            pass

    def snapshot(self) -> dict:
        with self._lock:
            document = self._document or {}
            return {
                # Legacy amounts may remain in the cache; the WebView payload carries only
                # the published display names.
                "ok": True,
                "supporters": [
                    {key: row[key] for key in ("id", "name")}
                    for row in document.get("supporters", [])
                ],
                "updatedAt": document.get("updated_at", ""),
                "checkedAt": self._checked_at,
                "source": self._source,
                "refreshing": self._refreshing,
                "error": self._error,
            }

    def refresh(self, *, automatic: bool = False) -> None:
        with self._lock:
            if automatic and self._automatic_checked:
                return
            if automatic:
                self._automatic_checked = True
            if self._refreshing:
                return
            self._refreshing, self._error = True, ""
            self._worker = threading.Thread(
                target=self._refresh, name="maw-supporters", daemon=True
            )
            self._worker.start()

    def _refresh(self) -> None:
        try:
            # Capture the conditional request's source before another process can update disk.
            request_etag = self._etag if self._document else ""
            try:
                data, response_etag = _download(
                    MANIFEST_URL, MAX_MANIFEST_BYTES, request_etag
                )
                if data is None and not request_etag:
                    raise ValueError("Not modified without a source ETag")
                incoming = (
                    validate_manifest(json.loads(data))
                    if data is not None
                    else self._document
                )
                if incoming is None:
                    raise ValueError("Not modified without a document")
                network_failed = False
            except (OSError, HTTPException, ValueError, TypeError, RecursionError):
                data, response_etag, incoming, network_failed = None, "", None, True
            self._root.mkdir(parents=True, exist_ok=True)
            with (self._root / "directory.lock").open("a+b") as handle:
                if not _try_lock(handle):
                    raise BlockingIOError("Supporter cache is busy")
                try:
                    _, disk, disk_etag, disk_checked = _read_cache(self._root)
                    baseline, baseline_checked = self._document, self._checked_at
                    placeholder = self._placeholder and disk is None
                    source = self._source
                    if disk is not None:
                        if (
                            baseline is None
                            or disk["updated_at"] > baseline["updated_at"]
                            or self._placeholder
                        ):
                            baseline, baseline_checked, source = (
                                disk,
                                disk_checked,
                                "cache",
                            )
                        elif disk["updated_at"] == baseline["updated_at"]:
                            baseline = _intersection(disk, baseline)
                            baseline_checked, source = disk_checked, "cache"
                        placeholder = False
                    if incoming is not None:
                        if (
                            baseline is None
                            or placeholder
                            or incoming["updated_at"] > baseline["updated_at"]
                        ):
                            result = incoming
                        elif incoming["updated_at"] == baseline["updated_at"]:
                            result = _intersection(baseline, incoming)
                        else:
                            result, network_failed = baseline, True
                    else:
                        result = baseline
                    if result is None:
                        raise ValueError("No valid supporter snapshot")
                    # A derived intersection is not the representation described by the response ETag.
                    etag = (
                        response_etag
                        if result == incoming
                        and not network_failed
                        and (data is not None or request_etag)
                        else ""
                    )
                    if network_failed and result == disk:
                        etag = disk_etag if result == baseline else ""
                    checked_at = (
                        datetime.now(timezone.utc).isoformat(timespec="seconds")
                        if not network_failed
                        else baseline_checked
                    )
                    if not network_failed or (disk is not None and result != disk):
                        cached = {
                            "source_url": MANIFEST_URL,
                            "document": result,
                            "etag": etag,
                            "checked_at": checked_at,
                        }
                        try:
                            _write_atomic(
                                self._root / "directory.json",
                                json.dumps(cached, ensure_ascii=False).encode("utf-8"),
                            )
                        except OSError:
                            with self._lock:
                                self._error = "cache_write_failed"
                    with self._lock:
                        self._document, self._etag, self._checked_at = (
                            result,
                            etag,
                            checked_at,
                        )
                        self._placeholder = placeholder and network_failed
                        self._source = source if network_failed else "network"
                        if network_failed and not self._error:
                            self._error = "refresh_failed"
                finally:
                    _unlock(handle)
        except OSError:
            # A busy or unreadable cache cannot establish which snapshot is current.
            with self._lock:
                self._document, self._etag, self._checked_at = None, "", ""
                self._placeholder = False
                self._source, self._error = "none", "cache_unavailable"
        except (ValueError, TypeError, RecursionError):
            with self._lock:
                self._error = "refresh_failed"
        finally:
            with self._lock:
                self._refreshing = False
