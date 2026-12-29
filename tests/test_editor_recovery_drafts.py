from __future__ import annotations

import os
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from maw.editor_recovery_drafts import DraftConflict, RecoveryDrafts
from maw.project_tracks import make_project
from maw.runtimes.winsecurity import current_user_sid, private_data_access


class RecoveryDraftTests(unittest.TestCase):
    def test_refuses_to_write_plaintext_in_an_existing_readable_directory(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve() / "recovery"
            if os.name == "nt":
                private_data_access(root, current_user_sid(), directory=True, create=True)
                subprocess.run(["icacls", str(root), "/grant", "*S-1-5-32-545:(OI)(CI)(RX)"],
                               check=True, capture_output=True)
            else:
                root.mkdir(mode=0o755)
            with self.assertRaises(OSError):
                RecoveryDrafts(root).save(None, 1, "private", "a" * 32, make_project([]))
            with self.assertRaises(OSError):
                RecoveryDrafts(root).export_project(make_project([]))
            self.assertEqual(list(root.iterdir()), [])

    def test_export_never_overwrites_an_existing_destination(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve() / "recovery"
            store = RecoveryDrafts(root)
            store.list()
            existing = root / f"project-v2-{'a' * 32}.mosp"
            existing.write_bytes(b"existing content")
            with patch("maw.editor_recovery_drafts.secrets.token_hex", side_effect=["a" * 32, "b" * 32]):
                with self.assertRaises(FileExistsError):
                    store.export_project(make_project([]))
            self.assertEqual(existing.read_bytes(), b"existing content")
            self.assertFalse(list(root.glob("*.tmp")))

    @unittest.skipUnless(os.name == "nt", "Windows inherited DACLs")
    def test_new_directory_does_not_inherit_read_access_from_its_parent(self):
        with tempfile.TemporaryDirectory() as directory:
            parent = Path(directory).resolve()
            subprocess.run(["icacls", str(parent), "/grant", "*S-1-5-32-545:(OI)(CI)(RX)"],
                           check=True, capture_output=True)
            store = RecoveryDrafts(parent / "recovery")
            draft_id = store.save(None, 1, "private", "a" * 32, make_project([]))
            self.assertEqual(store.load(draft_id, 1)["name"], "private")

    def test_rejects_an_existing_draft_with_broader_permissions(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve() / "recovery"
            store = RecoveryDrafts(root)
            draft_id = store.save(None, 1, "private", "a" * 32, make_project([]))
            draft = root / f"{draft_id}.json"
            if os.name == "nt":
                subprocess.run(["icacls", str(draft), "/grant", "*S-1-5-32-545:(R)"],
                               check=True, capture_output=True)
            else:
                draft.chmod(0o644)
            with self.assertRaises(OSError):
                store.load(draft_id, 1)
            with self.assertRaises(OSError):
                store.list()

    def test_isolates_drafts_and_rejects_stale_writes_and_deletes(self):
        with tempfile.TemporaryDirectory() as directory:
            store = RecoveryDrafts(Path(directory).resolve() / "recovery")
            owner, other = "a" * 32, "b" * 32
            project = make_project([])
            first = store.save(None, 2, "one", owner, project, requiresMigrationSaveAs=False)
            second = store.save(None, 1, "two", other, project)
            with self.assertRaises(DraftConflict):
                store.save(first, 1, "stale", owner, project)
            with self.assertRaises(DraftConflict):
                store.save(first, 3, "wrong window", other, project)
            with self.assertRaises(DraftConflict):
                store.delete(first, 1)
            self.assertEqual(store.load(first, 2)["name"], "one")
            self.assertFalse(store.load(first, 2)["requiresMigrationSaveAs"])
            self.assertTrue(store.load(second, 1)["requiresMigrationSaveAs"])
            self.assertEqual({entry["id"] for entry in store.list()}, {first, second})
            store.delete(first, 2)
            with self.assertRaises(FileNotFoundError):
                store.save(first, 3, "late", owner, project)
            self.assertEqual([entry["id"] for entry in store.list()], [second])

    def test_rejects_path_and_invalid_project(self):
        with tempfile.TemporaryDirectory() as directory:
            store = RecoveryDrafts(Path(directory).resolve() / "recovery")
            with self.assertRaises(ValueError):
                store.save("../outside", 1, "bad", "a" * 32, {})
            with self.assertRaises(ValueError):
                store.save(None, 1, "bad", "a" * 32, {"schema": "unknown"})

    def test_does_not_follow_linked_draft_or_lock(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            external = root / "outside.json"
            external.write_text("outside", encoding="utf-8")
            drafts = root / "drafts"
            store = RecoveryDrafts(drafts)
            self.assertEqual(store.list(), [])
            draft_id = "a" * 32
            os.link(external, drafts / f"{draft_id}.json")
            self.assertEqual(store.list(), [])
            with self.assertRaises(ValueError):
                store.load(draft_id, 1)
            other = root / "other"
            if os.name == "nt":
                private_data_access(other, current_user_sid(), directory=True, create=True)
            else:
                other.mkdir(mode=0o700)
            os.link(external, other / ".lock")
            with self.assertRaises(ValueError):
                RecoveryDrafts(other).list()
            self.assertEqual(external.read_text(encoding="utf-8"), "outside")

    def test_does_not_create_drafts_under_a_linked_ancestor(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            external = root / "outside"
            external.mkdir()
            linked = root / "linked"
            if os.name == "nt":
                subprocess.run(["cmd.exe", "/d", "/c", "mklink", "/J", str(linked), str(external)],
                               check=True, capture_output=True)
            else:
                linked.symlink_to(external, target_is_directory=True)
            with self.assertRaises(ValueError):
                RecoveryDrafts(linked / "missing" / "editor-recovery").list()
            self.assertFalse((external / "missing").exists())
