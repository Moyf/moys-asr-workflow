import sqlite3
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

from maw import new_features


class NewFeaturePreferencesTest(unittest.TestCase):
    def setUp(self):
        directory = self.enterContext(tempfile.TemporaryDirectory())
        self.root = Path(directory) / "preferences"
        self.enterContext(patch.dict("os.environ", {"MAW_APP_DATA_ROOT": str(self.root)}))

    def test_defaults_do_not_write_and_surfaces_remain_independent(self):
        self.assertEqual(new_features.read_preferences("editor"), {"enabled": True, "seen": [], "recent": ""})
        self.assertFalse(self.root.exists())
        new_features.update_preferences("editor", {"viewed": "new-feats-hub", "enabled": False})
        new_features.update_preferences("launcher", {"viewed": "launcher-new-feats-hub"})
        new_features.update_preferences("editor", {"enabled": True})
        self.assertEqual(new_features.read_preferences("editor"), {
            "enabled": True, "seen": ["new-feats-hub"], "recent": "new-feats-hub",
        })
        self.assertEqual(new_features.read_preferences("launcher"), {
            "enabled": True, "seen": ["launcher-new-feats-hub"], "recent": "launcher-new-feats-hub",
        })

    def test_concurrent_card_updates_merge_and_deduplicate(self):
        with ThreadPoolExecutor(max_workers=4) as pool:
            list(pool.map(lambda i: new_features.update_preferences("editor", {"viewed": f"card-{i}"}), range(12)))
        new_features.update_preferences("editor", {"viewed": "card-3"})
        prefs = new_features.read_preferences("editor")
        self.assertEqual(sorted(prefs["seen"]), sorted(f"card-{i}" for i in range(12)))
        self.assertEqual(prefs["recent"], "card-3")

    def test_corrupt_store_and_invalid_updates_do_not_reset_preferences(self):
        for invalid in ([], {}, {"surface": "launcher"}, {"enabled": 1}, {"viewed": "../project"}):
            with self.assertRaises(ValueError):
                new_features.update_preferences("editor", invalid)
        self.assertFalse(self.root.exists())
        self.root.mkdir()
        path = self.root / "new-features.sqlite3"
        path.write_bytes(b"bad settings")
        with self.assertRaises(sqlite3.DatabaseError):
            new_features.read_preferences("editor")
        with self.assertRaises(sqlite3.DatabaseError):
            new_features.update_preferences("editor", {"enabled": True})
        self.assertEqual(path.read_bytes(), b"bad settings")

    def test_invalid_stored_shape_does_not_pass_for_default_preferences(self):
        new_features.update_preferences("editor", {"viewed": "card-a"})
        with sqlite3.connect(self.root / "new-features.sqlite3") as connection:
            connection.execute("UPDATE preferences SET state = '{}'")
        connection.close()
        with self.assertRaises(ValueError):
            new_features.read_preferences("editor")
        with self.assertRaises(ValueError):
            new_features.update_preferences("editor", {"viewed": "card-b"})
