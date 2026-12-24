"""Global What’s New preferences, independent of project, port and app version."""
from __future__ import annotations

from contextlib import closing
import json
from pathlib import Path
import re
import sqlite3

from maw.app_paths import default_app_data_root

STORAGE_ERRORS = (OSError, ValueError, sqlite3.Error)


def _path(surface: str) -> Path:
    if surface not in ("editor", "launcher"):
        raise ValueError("Invalid feature surface")
    return default_app_data_root() / "new-features.sqlite3"


def _read(connection: sqlite3.Connection, surface: str) -> dict:
    row = connection.execute("SELECT state FROM preferences WHERE surface = ?", (surface,)).fetchone()
    if not row:
        return {"enabled": True, "seen": [], "recent": ""}
    prefs = json.loads(row[0])
    if (
        not isinstance(prefs, dict)
        or not isinstance(prefs.get("enabled"), bool)
        or not isinstance(prefs.get("seen"), list)
        or not all(isinstance(item, str) for item in prefs["seen"])
        or not isinstance(prefs.get("recent"), str)
        or ("reviewed" in prefs and (
            not isinstance(prefs["reviewed"], list)
            or not all(isinstance(item, str) for item in prefs["reviewed"])
        ))
    ):
        raise ValueError("Invalid stored feature preferences")
    return prefs


def read_preferences(surface: str) -> dict:
    path = _path(surface)
    try:
        path.stat()
    except FileNotFoundError:
        return {"enabled": True, "seen": [], "recent": ""}
    with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as connection:
        return _read(connection, surface)


def update_preferences(surface: str, patch: object) -> dict:
    allowed = {"viewed", "enabled", "resetHistory"}
    if surface == "editor":
        allowed.add("reviewed")
    if not isinstance(patch, dict) or not patch or patch.keys() - allowed:
        raise ValueError("Invalid feature preference update")
    if "resetHistory" in patch and (patch["resetHistory"] is not True or len(patch) != 1):
        raise ValueError("History reset must be a standalone operation")
    viewed = patch.get("viewed")
    reviewed = patch.get("reviewed")
    enabled = patch.get("enabled")
    for key, feature_id in (("viewed", viewed), ("reviewed", reviewed)):
        if key in patch and (not isinstance(feature_id, str) or not re.fullmatch(r"[a-z0-9-]{1,80}", feature_id)):
            raise ValueError("Invalid feature ID")
    if reviewed is not None and reviewed != viewed:
        raise ValueError("Reviewed card must match viewed card")
    if "enabled" in patch and not isinstance(enabled, bool):
        raise ValueError("Invalid automatic preference")

    path = _path(surface)
    path.parent.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(path)) as connection, connection:
        connection.execute("CREATE TABLE IF NOT EXISTS preferences (surface TEXT PRIMARY KEY, state TEXT NOT NULL)")
        # Another localhost port (or window) can update simultaneously. Merge the
        # individual operation under a write lock rather than replacing a stale snapshot.
        connection.execute("BEGIN IMMEDIATE")
        prefs = _read(connection, surface)
        if patch.get("resetHistory"):
            prefs.update(seen=[], recent="")
            prefs.pop("reviewed", None)
        if enabled is not None:
            prefs["enabled"] = enabled
        if viewed is not None:
            if viewed not in prefs["seen"]:
                prefs["seen"].append(viewed)
            prefs["recent"] = viewed
        if reviewed is not None:
            reviews = prefs.setdefault("reviewed", [])
            if reviewed not in reviews:
                reviews.append(reviewed)
        connection.execute("INSERT OR REPLACE INTO preferences VALUES (?, ?)", (surface, json.dumps(prefs)))
    return prefs
