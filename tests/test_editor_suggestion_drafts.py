import json
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

from maw.editor_recovery_drafts import DraftConflict
from maw.editor_suggestion_drafts import SuggestionDrafts


class SuggestionDraftTests(unittest.TestCase):
    def setUp(self):
        storage = TemporaryDirectory()
        self.addCleanup(storage.cleanup)
        self.root = Path(storage.name) / "drafts"
        self.store = SuggestionDrafts(self.root)
        self.project = Path(storage.name) / "subtitles.mosp"
        self.draft = {"kind": "ai-instruct", "track": "main", "extension": None,
                      "validatePreset": False, "language": "zh",
                      "rows": [{"id": "cue1", "checked": False, "after": "建议文稿", "original": "a" * 64}]}

    def request(self, action="ai-read", *, project=None, source=None, **body):
        return self.store.exchange(project or self.project, None, 0, source, action, body)

    def test_draft_is_scoped_by_project_and_source_and_has_no_credentials(self):
        self.assertIsNone(self.request()["draft"])
        self.assertFalse(self.root.exists())
        stamp = self.request("ai-save", draft=self.draft, stamp=None)["stamp"]
        self.assertEqual(self.request()["draft"], self.draft)
        self.assertIsNone(self.request(project=self.project.with_name("other.mosp"))["draft"])
        self.assertIsNone(self.request(source=[2, 3])["draft"])
        body = json.loads(next(self.root.glob("*.json")).read_text(encoding="utf-8"))
        self.assertNotIn(self.project.name, json.dumps(body))
        self.assertEqual(body["draft"], self.draft)
        self.request("ai-delete", stamp=stamp)
        self.assertIsNone(self.request()["draft"])

    def test_two_pages_cannot_overwrite_or_delete_a_newer_revision(self):
        first = self.request("ai-save", draft=self.draft, stamp=None)["stamp"]
        second = self.request("ai-save", draft=self.draft, stamp=first)["stamp"]
        self.assertNotEqual(first, second)
        with self.assertRaises(DraftConflict):
            self.request("ai-save", draft=self.draft, stamp=first)
        self.request("ai-delete", stamp=second)
        self.request("ai-save", draft=self.draft, stamp=None)
        with self.assertRaises(DraftConflict):
            self.request("ai-delete", stamp=second)

    def test_no_grants_prompts_paths_or_duplicate_ids(self):
        for extra in ({"kind": "external"}, {"kind": []}, {"instruction": "prompt"}, {"grant": "abc"},
                      {"rows": self.draft["rows"] * 2}, {"rows": [dict(self.draft["rows"][0], original="bad")]},
                      {"rows": [dict(self.draft["rows"][0], checked=1)]}):
            with self.assertRaises(ValueError):
                self.request("ai-save", draft=self.draft | extra, stamp=None)
        with self.assertRaises(ValueError):
            self.request(path="unexpected")
        self.assertFalse(self.root.exists())
