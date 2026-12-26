"""Japanese glossary validation without writing tracked catalogs."""

from __future__ import annotations

import csv
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from scripts import ja_ui_glossary as glossary


class JapaneseGlossaryTests(unittest.TestCase):
    def test_partial_roundtrip_updates_only_translation_and_keeps_existing_rows(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "review.csv"
            source = {
                "launcher": {"ready": "就绪", "count": "{count} 条"},
                "launcher.error": {}, "editor": {}, "editor.feedback": {},
            }
            catalogs = {
                "launcher": {"ready": "準備完了", "count": "{count} 件"},
                "launcher.error": {}, "editor": {}, "editor.feedback": {},
            }
            with (
                patch.object(glossary, "source_tables", return_value=source),
                patch.object(glossary, "read_catalogs", return_value=catalogs),
                patch.object(glossary, "write_catalogs") as write,
            ):
                glossary.run(path, None)
                self.assertTrue(path.read_bytes().startswith(b"\xef\xbb\xbf"))
                with path.open(encoding="utf-8-sig", newline="") as stream:
                    rows = list(csv.DictReader(stream))
                row = next(entry for entry in rows if entry["ID"] == "launcher:count")
                row["日语初稿"] = "合計 {count} 件"
                with path.open("w", encoding="utf-8-sig", newline="") as stream:
                    writer = csv.DictWriter(stream, glossary.FIELDS)
                    writer.writeheader()
                    writer.writerow(row)
                glossary.run(None, path)
                write.assert_called_once_with({
                    "launcher": {"ready": "準備完了", "count": "合計 {count} 件"},
                    "launcher.error": {}, "editor": {}, "editor.feedback": {},
                })

    def test_rejects_lost_placeholders_and_new_render_markers_or_html(self) -> None:
        for draft in ("確定", "確定 {count} {count}", "確定 {count} __APP_VERSION__", "確定 {count} <img>"):
            with self.subTest(draft=draft), self.assertRaises(ValueError):
                glossary.validate("launcher", "count", "已选 {count} 项", draft)
        glossary.validate("launcher", "count", "已选 {count} 项", "{count} 件を選択しました")
