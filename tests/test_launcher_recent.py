import json
from pathlib import Path
import tempfile
import unittest

from maw.launcher_recent import RecentProjects


class RecentProjectsTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        self.store = RecentProjects(self.root / "state" / "recent.json")

    def project(self, name="project.mosp"):
        path = self.root / name
        path.write_text('{"private": "must not be copied"}', encoding="utf-8")
        # store 端会规范化路径（Windows TEMP 8.3 别名 / macOS /var 符号链接），期望值保持同一形式。
        return str(path.resolve())

    def test_editor_history_merges_by_path_without_resurrecting_cleared_entries(self):
        first = self.project()
        other = self.project("other.mosp")
        editor = [{"path": first}, {"path": other, "name": "Other"}]
        store = RecentProjects(self.store.path, lambda: editor)
        items = store.update({"action": "remember", "path": first})["entries"]
        self.assertEqual([row["path"] for row in items], [first, other])
        self.assertEqual(items[1]["openedAt"], "")
        self.assertEqual(items[1]["name"], "Other")
        store.update({"action": "remove", "path": first})
        self.assertEqual([e["path"] for e in store.get()["entries"]], [other])
        store.update({"action": "clear"})
        self.assertEqual(RecentProjects(store.path, lambda: editor).get()["entries"], [])
        self.assertNotIn("other.mosp", store.path.read_text(encoding="utf-8"))
        editor.insert(0, {"path": self.project("new.mosp")})
        self.assertEqual(len(store.get()["entries"]), 1)
        self.assertEqual(store.update({"action": "enabled", "enabled": False})["entries"], [])

    def test_other_history_writer_cannot_resurrect_hidden_editor_entries(self):
        old, new = self.project("old.mosp"), self.project("new.mosp")
        for action in ("clear", "remove"):
            with self.subTest(action=action):
                editor = [{"path": old}]
                store = RecentProjects(self.root / (action + ".json"), lambda: editor)
                store.update({"action": action, "path": old})
                self.assertEqual(store.get()["entries"], [])
                editor.insert(0, {"path": new})
                RecentProjects(store.path).update({"action": "remember", "path": new})
                self.assertEqual([e["path"] for e in store.get()["entries"]], [new])

    def test_editor_only_missing_project_can_be_relocated(self):
        old = str((self.root / "old.mosp").resolve())
        store = RecentProjects(self.store.path, lambda: [{"path": old}])
        self.assertFalse(store.get()["entries"][0]["exists"])
        new = self.project()
        store.update({"action": "relocate", "path": new, "previousPath": old})
        self.assertEqual([e["path"] for e in store.get()["entries"]], [new])

    def test_empty_history_defaults_to_enabled_without_creating_a_file(self):
        self.assertEqual(self.store.get(), {
            "ok": True, "enabled": True, "entries": [], "limit": 30,
            "reopenLast": True, "lastEditedPath": "",
        })
        self.assertFalse(self.store.path.exists())

    def test_remember_deduplicates_moves_to_front_and_stores_only_path_and_time(self):
        first = self.project("one.mosp")
        second = self.project("two.json")
        for path in (first, second, first):
            result = self.store.update({"action": "remember", "path": path})
        self.assertEqual([entry["path"] for entry in result["entries"]], [first, second])
        self.assertTrue(all(entry["exists"] for entry in result["entries"]))
        raw = json.loads(self.store.path.read_text(encoding="utf-8"))
        self.assertEqual(set(raw["entries"][0]), {"path", "openedAt"})
        self.assertNotIn("must not be copied", self.store.path.read_text(encoding="utf-8"))
        self.assertNotIn(b"\r", self.store.path.read_bytes())

    def test_only_actual_opens_can_restore_even_after_generation_or_clearing(self):
        last = self.project("opened.mosp")
        newer = self.project("generated.json")
        editor = [{"path": last}]
        store = RecentProjects(self.store.path, lambda: editor)
        result = store.update({"action": "remember", "path": newer})
        self.assertEqual(result["entries"][0]["path"], newer)
        self.assertEqual(result["lastEditedPath"], last)
        self.assertEqual(store.update({"action": "enabled", "enabled": False})["lastEditedPath"], "")
        store.update({"action": "enabled", "enabled": True})
        self.assertEqual(store.update({"action": "clear"})["lastEditedPath"], "")
        self.assertEqual(store.update({"action": "remember", "path": last})["lastEditedPath"], "")
        RecentProjects(store.path).update({"action": "opened", "path": last})
        self.assertEqual(store.get()["lastEditedPath"], last)
        self.assertEqual(store.update({"action": "remove", "path": last})["lastEditedPath"], "")
        editor.insert(0, {"path": str(self.root / "missing.mosp")})
        self.assertEqual(store.get()["lastEditedPath"], "")

    def test_reopen_setting_is_shared_with_editor_and_preserves_unknown_fields(self):
        settings = self.root / "settings.json"
        store = RecentProjects(self.store.path, editor_settings=settings)
        self.assertTrue(store.get()["reopenLast"])
        original = {"recent_projects": [{"path": "saved"}], "extra": {"a": 42}}
        settings.write_text(json.dumps(original), encoding="utf-8")
        self.assertFalse(store.update({"action": "reopenLast", "enabled": False})["reopenLast"])
        self.assertEqual(json.loads(settings.read_text(encoding="utf-8")), {**original, "auto_open_last_project": False})
        self.assertFalse(RecentProjects(store.path, editor_settings=settings).get()["reopenLast"])
        store.update({"action": "enabled", "enabled": False})
        with self.assertRaises(ValueError):
            store.update({"action": "reopenLast", "enabled": True})
        store.update({"action": "enabled", "enabled": True})
        settings.write_text("malformed", encoding="utf-8")
        with self.assertRaises(ValueError):
            store.update({"action": "reopenLast", "enabled": True})
        self.assertEqual(settings.read_text(encoding="utf-8"), "malformed")
        self.assertFalse(store.get()["reopenLast"])

    def test_retains_at_most_thirty_projects(self):
        for index in range(33):
            self.store.update({"action": "remember", "path": self.project(f"{index}.mosp")})
        entries = self.store.get()["entries"]
        self.assertEqual(len(entries), 30)
        self.assertEqual(Path(entries[-1]["path"]).name, "3.mosp")

    def test_disabled_history_does_not_record_new_projects(self):
        first = self.project()
        self.store.update({"action": "enabled", "enabled": False})
        self.store.update({"action": "remember", "path": first})
        restored = RecentProjects(self.store.path).get()
        self.assertFalse(restored["enabled"])
        self.assertEqual(restored["entries"], [])

    def test_missing_file_is_flagged_and_can_be_relocated(self):
        old = self.project()
        self.store.update({"action": "remember", "path": old})
        new = self.root / "moved.mosp"
        Path(old).rename(new)
        self.assertFalse(self.store.get()["entries"][0]["exists"])
        updated = self.store.update({"action": "relocate", "path": str(new), "previousPath": old})
        self.assertEqual(updated["entries"][0]["path"], str(new.resolve()))
        self.assertTrue(updated["entries"][0]["exists"])
        self.assertEqual(len(updated["entries"]), 1)

    def test_remove_and_clear_never_delete_project_files(self):
        path = self.project()
        self.store.update({"action": "remember", "path": path})
        self.store.update({"action": "remove", "path": path})
        self.assertTrue(Path(path).is_file())
        self.store.update({"action": "remember", "path": path})
        self.store.update({"action": "clear"})
        self.assertTrue(Path(path).is_file())
        self.assertEqual(self.store.get()["entries"], [])

    def test_disabled_history_still_allows_manual_relocation(self):
        old = self.project()
        self.store.update({"action": "remember", "path": old})
        self.store.update({"action": "enabled", "enabled": False})
        new = self.root / "moved.mosp"
        Path(old).rename(new)
        result = self.store.update({"action": "relocate", "path": str(new), "previousPath": old})
        self.assertFalse(result["enabled"])
        self.assertEqual([entry["path"] for entry in result["entries"]], [str(new.resolve())])

    def test_invalid_paths_actions_and_booleans_are_rejected(self):
        for payload in [
            {"action": "remember", "path": "relative.mosp"},
            {"action": "remember", "path": str(self.root / "missing.mosp")},
            {"action": "remember", "path": self.project("not-a-project.txt")},
            {"action": "remember", "path": []},
            {"action": "enabled", "enabled": "false"},
            {"action": "unknown"},
        ]:
            with self.subTest(payload=payload), self.assertRaises(ValueError):
                self.store.update(payload)

    def test_relocate_requires_an_existing_history_entry(self):
        with self.assertRaises(ValueError):
            self.store.update({"action": "relocate", "path": self.project(), "previousPath": "unknown.mosp"})

    def test_corrupt_or_malformed_storage_is_safe(self):
        self.store.path.parent.mkdir()
        for raw in ["not JSON", "[]", '{"entries": 3}', '{"entries": [null, 4, {"path": "relative.mosp", "openedAt": "now"}]}']:
            with self.subTest(raw=raw):
                self.store.path.write_text(raw, encoding="utf-8")
                self.assertEqual(self.store.get()["entries"], [])


if __name__ == "__main__":
    unittest.main()
