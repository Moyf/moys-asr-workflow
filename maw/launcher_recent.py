"""Launcher-only local project history. Stores paths and timestamps, never contents."""

from collections.abc import Callable
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import tempfile
from threading import Lock

from maw.file_mutex import file_mutex


class RecentProjects:
    LIMIT = 30

    def __init__(
        self, path: Path, editor_history: Callable[[], list[dict]] | None = None,
        *, editor_settings: Path | None = None,
    ):
        self.editor_settings = editor_settings
        self.editor_history = editor_history
        self.path = path
        self.lock = Lock()

    def _load(self) -> dict:
        try:
            raw = json.loads(self.path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            raw = {}
        if not isinstance(raw, dict):
            raw = {}
        entries = raw.get("entries", [])
        if not isinstance(entries, list):
            entries = []
        normalized = []
        seen = set()
        for entry in entries:
            if not isinstance(entry, dict):
                continue
            path = entry.get("path")
            opened = entry.get("openedAt")
            if not isinstance(path, str) or not path.strip() or not isinstance(opened, str):
                continue
            candidate = Path(path)
            if not candidate.is_absolute() or candidate.suffix.lower() not in {".mosp", ".json"}:
                continue
            key = os.path.normcase(str(candidate))
            if key in seen:
                continue
            seen.add(key)
            normalized.append({"path": str(candidate), "openedAt": opened})
        value = {"enabled": raw.get("enabled") is not False, "entries": normalized[:self.LIMIT]}
        hidden = raw.get("hiddenEditor", [])
        if isinstance(hidden, list):
            value["hiddenEditor"] = [key for key in hidden if isinstance(key, str)]
        return value

    @staticmethod
    def _key(path: str) -> str:
        # 移除启动器记录后，避免只读的编辑器历史把它加回来。无需另存原路径。
        return hashlib.sha256(os.fsencode(os.path.normcase(path))).hexdigest()

    def _editor_entries(self) -> dict[str, dict]:
        entries = {}
        for item in self.editor_history() if self.editor_history else ():
            path = item["path"]
            if Path(path).suffix.lower() in {".mosp", ".json"}:
                entries[self._key(path)] = {**item, "openedAt": ""}
        return entries

    def _editor_settings(self) -> dict:
        if self.editor_settings is None:
            return {}
        try:
            value = json.loads(self.editor_settings.read_text(encoding="utf-8"))
        except FileNotFoundError:
            return {"version": 1}
        if not isinstance(value, dict):
            raise ValueError("Invalid editor settings")
        return value

    @staticmethod
    def _save(path: Path, value: dict) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        temporary = None
        try:
            with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", newline="\n", dir=path.parent, delete=False) as stream:
                temporary = Path(stream.name)
                json.dump(value, stream, ensure_ascii=False, indent=2)
                stream.write("\n")
            temporary.replace(path)
        finally:
            # Only our short-lived temporary file is removed, never a user project.
            if temporary is not None and temporary.exists():
                temporary.unlink()

    def _payload(self, value: dict, editor: dict[str, dict]) -> dict:
        entries = []
        projects = list(value["entries"])
        if value["enabled"]:
            seen = {self._key(item["path"]) for item in projects}
            seen.update(value.get("hiddenEditor", []))
            projects.extend(item for key, item in editor.items() if key not in seen)
        for entry in projects[:self.LIMIT]:
            try:
                exists = Path(entry["path"]).is_file()
            except (OSError, ValueError):
                exists = False
            entries.append({**entry, "exists": exists})
        # Only the editor can confirm that a project was opened. A transcription
        # can put a different, never-opened project at the top of the merged list.
        last = next(iter(editor), None)
        last_path = ""
        if value["enabled"] and last and last not in value.get("hiddenEditor", ()):
            project = editor[last]
            if project.get("exists") is not False and Path(project["path"]).is_file():
                last_path = project["path"]
        try:
            reopen = self._editor_settings().get("auto_open_last_project") is not False
        except (OSError, ValueError):
            reopen = False
        return {
            "ok": True, "enabled": value["enabled"], "entries": entries, "limit": self.LIMIT,
            "reopenLast": reopen, "lastEditedPath": last_path,
        }

    def get(self) -> dict:
        with self.lock:
            value = self._load()
            return self._payload(value, self._editor_entries() if value["enabled"] else {})

    def update(self, payload: dict) -> dict:
        with self.lock, file_mutex(self.path.with_suffix(".lock"), timeout=5):
            value = self._load()
            action = payload.get("action")
            editor = self._editor_entries()
            # A detached desktop Editor does not load the Launcher's merged
            # history. Its empty view must not erase tombstones owned by Launcher.
            hidden = set(value.get("hiddenEditor", []))
            if action == "reopenLast":
                path = self.editor_settings
                if not value["enabled"] or path is None or not isinstance(payload.get("enabled"), bool):
                    raise ValueError("Invalid reopen preference")
                # Use the editor's lock and preserve workspaces and all unrelated settings.
                with file_mutex(path.with_suffix(".lock"), timeout=5):
                    settings = self._editor_settings()
                    settings["auto_open_last_project"] = payload["enabled"]
                    self._save(path, settings)
                return self._payload(value, editor)
            if action == "enabled":
                if not isinstance(payload.get("enabled"), bool):
                    raise ValueError("enabled must be a boolean")
                value["enabled"] = payload["enabled"]
            elif action == "clear":
                value["entries"] = []
                hidden.update(editor)
            elif action in {"remember", "opened", "relocate", "remove"}:
                raw = payload.get("path")
                if not isinstance(raw, str) or not raw.strip():
                    raise ValueError("Project path is required")
                path = Path(raw).expanduser()
                if not path.is_absolute() or path.suffix.lower() not in {".mosp", ".json"}:
                    raise ValueError("An absolute .mosp or .json path is required")
                path = path.resolve()
                key = os.path.normcase(str(path))
                if action == "remove":
                    hidden.add(self._key(str(path)))
                    value["entries"] = [entry for entry in value["entries"] if os.path.normcase(entry["path"]) != key]
                else:
                    if not path.is_file():
                        raise ValueError("Project file does not exist")
                    if action == "relocate":
                        old = payload.get("previousPath")
                        original = next((e for e in value["entries"] if e["path"] == old), None)
                        if original is None and isinstance(old, str) and value["enabled"]:
                            original = editor.get(self._key(old))
                        if not original or original["path"] != old:
                            raise ValueError("Previous project is not in history")
                        hidden.add(self._key(old))
                        value["entries"] = [entry for entry in value["entries"] if entry["path"] != old and os.path.normcase(entry["path"]) != key]
                        value["entries"].insert(0, {"path": str(path), "openedAt": original["openedAt"]})
                    elif value["enabled"]:
                        if action == "opened":
                            hidden.discard(self._key(str(path)))
                        value["entries"] = [entry for entry in value["entries"] if os.path.normcase(entry["path"]) != key]
                        value["entries"].insert(0, {"path": str(path), "openedAt": datetime.now(timezone.utc).isoformat()})
                        value["entries"] = value["entries"][:self.LIMIT]
            else:
                raise ValueError("Unknown recent project action")
            value["hiddenEditor"] = sorted(hidden.intersection(editor) if self.editor_history else hidden)
            self._save(self.path, value)
            return self._payload(value, editor)
