from __future__ import annotations

import unittest

from maw.script_alignment import (
    _decorate_gap_ranges,
    _gap_ranges_from_provenance,
    _normalize_gap_provenance,
    _replace_provenance_source,
    project_cleanup_retained_segments,
)


class TextCutProvenanceTests(unittest.TestCase):
    def test_reprojecting_and_rescanning_keeps_text_cut_separate_from_other_sources(self) -> None:
        word_cut = {
            "start": 120, "end": 280,
            "cleanup_scope": {"segment_id": "cue", "item_start": 0, "item_end": 1, "text": "嗯"},
        }
        provenance = _normalize_gap_provenance({
            "sources": {"text_cut": [word_cut], "audio_gate": [{"start": 250, "end": 400}]},
            "manual_overrides": [{"start": 190, "end": 200, "removed": False}],
        })
        self.assertEqual(provenance["sources"]["text_cut"][0]["cleanup_scope"], word_cut["cleanup_scope"])
        refreshed = _replace_provenance_source(provenance, "audio_gate", [])
        self.assertEqual(refreshed["sources"]["text_cut"], provenance["sources"]["text_cut"])
        projected = _decorate_gap_ranges(_gap_ranges_from_provenance(refreshed), refreshed)
        self.assertEqual([(g["start"], g["end"], g["removed"]) for g in projected],
                         [(120, 190, True), (190, 200, False), (200, 280, True)])
        self.assertEqual(projected[0]["source"], "text_cut")
        cue = {"id": "cue", "text": "嗯", "start": 120, "end": 280,
               "items": [{"text": "嗯", "start": 120, "end": 280}]}
        self.assertEqual(project_cleanup_retained_segments([cue], {"provenance": provenance}), [cue])
