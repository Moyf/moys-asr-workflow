"""Isolated local review dictionary contracts. Never use the application profile."""

import json
import os
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

from maw.review_terms import review_terms


LIST = "list_review_terms"
SAVE = "save_review_term"
DELETE = "delete_review_term"
PAIR = {"source": "阿莫", "target": "阿墨"}


class ReviewTermsTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.parent = Path(tmp.name).resolve()
        self.root = self.parent / "profile"
        self.path = self.root / "review-terms.json"

    def call(self, method, payload):
        return review_terms(self.root, method, payload)

    def error(self, method, payload, code=None):
        response = self.call(method, payload)
        self.assertEqual(set(response), {"ok", "code", "detail"})
        self.assertIs(response["ok"], False)
        self.assertTrue(response["detail"])
        self.assertNotIn(str(self.parent), str(response))
        self.assertNotIn("阿莫", str(response))
        if code:
            self.assertEqual(response["code"], code)

    def test_missing_store_and_invalid_requests_do_not_write(self):
        self.assertEqual(self.call(LIST, {}), {"ok": True, "terms": []})
        self.error(DELETE, dict(PAIR, confirmed=True), "stale")
        self.error(SAVE, dict(PAIR, overwrite=True, previous="阿默"), "stale")
        for method, payload in [
            (LIST, {"path": "private"}), (LIST, None), ("save", PAIR), (SAVE, []),
            (SAVE, dict(PAIR, path="override")), (SAVE, dict(PAIR, text="body")),
            (SAVE, dict(PAIR, overwrite=True)), (SAVE, dict(PAIR, overwrite=False)),
            (SAVE, dict(PAIR, previous="阿默")), (SAVE, dict(PAIR, overwrite=1, previous="阿默")),
            (SAVE, dict(PAIR, overwrite=True, previous=" 阿默")),
            (DELETE, PAIR), (DELETE, dict(PAIR, confirmed=1)), (DELETE, {"confirmed": True}),
        ]:
            with self.subTest(method=method, payload=payload):
                self.error(method, payload, "invalid_request")
        self.assertFalse(self.root.exists())

    def test_reopen_exact_case_and_explicit_update_delete(self):
        first = self.call(SAVE, {"source": "  阿莫", "target": "阿墨　"})
        self.assertEqual(first, {"ok": True, "terms": [PAIR]})
        tech = {"source": "ORCA", "target": "Orca"}
        self.assertEqual(self.call(SAVE, tech)["terms"], [PAIR, tech])
        other = {"source": "orca", "target": "Orca"}
        self.assertEqual(self.call(SAVE, other)["terms"], [PAIR, tech, other])
        old = self.path.read_bytes()
        self.error(SAVE, PAIR, "duplicate")
        self.error(SAVE, dict(PAIR, target="阿默"), "duplicate")
        self.assertEqual(self.path.read_bytes(), old)
        update = dict(PAIR, target="阿默", overwrite=True, previous="阿墨")
        new = dict(PAIR, target="阿默")
        self.assertEqual(self.call(SAVE, update)["terms"], [new, tech, other])
        self.error(SAVE, update, "stale")
        self.error(DELETE, dict(PAIR, confirmed=True), "stale")
        self.assertEqual(self.call(DELETE, dict(new, confirmed=True))["terms"], [tech, other])
        self.error(SAVE, update, "stale")
        self.assertEqual(json.loads(self.path.read_bytes()), {
            "schema": "maw.review-terms.v1", "terms": [tech, other],
        })
        # A separate profile sees nothing. Reopen the original solely from its JSON.
        second = self.parent / "another-profile"
        self.assertEqual(review_terms(second, LIST, {})["terms"], [])
        second.mkdir()
        (second / self.path.name).write_bytes(self.path.read_bytes())
        self.assertEqual(review_terms(second, LIST, {}), {"ok": True, "terms": [tech, other]})
        self.assertEqual(list(second.iterdir()), [second / self.path.name])

    def test_short_terms_and_model_spelling(self):
        pairs = [
            ("GPT-6", "GPT 6"), ("Node.js", "Node  JS"), ("c++", "C++"), ("c#", "C#"),
            ("openai", "OpenAI"), ("dotnet", ".NET"), ("甲" * 36, "乙" * 36),
            ("GPT-6 Pro", "GPT 6 Pro"), ("OneDrive", "onedrive"), ("stone", "phone"),
        ]
        for source, target in pairs:
            pair = {"source": source, "target": target}
            self.assertEqual(self.call(SAVE, pair)["terms"][-1], pair)

    def test_reject_private_unsafe_or_numeric_content(self):
        for word in [
            None, True, 42, {}, [], "", "甲", "甲" * 37, "阿莫", "多行\n", "\t制表", "零\u200b宽",
            "ab\u2028cd", "first second third fourth fifth sixth seventh", "一整句话。还有一句",
            "C:\\private", "../secret", "/tmp/data", ".env", "input.srt", "https://example.test",
            "Bearer example", "sk-example", "api_key=example", "ghp_example", "x@y.test",
            "<i>Orca</i>", "{\\b1}Orca", "**bold**", "[link]", "10", "1.5%", "ab\ud800",
        ]:
            with self.subTest(word=word):
                self.error(SAVE, dict(PAIR, target=word), "invalid_term")
        for source, target in [
            ("GPT-6", "GPT 7"), ("GPT-6", "GPT"), ("GPT", "GPT 6"), ("v1.2", "v12"),
            ("品种三", "品种四"), ("10公里", "10公斤"), ("12kg", "12lb"), ("100MB", "100Mb"),
            ("2 米", "2 秒"), ("型号2A", "型号2B"), ("公斤", "千米"), ("kg", "lb"),
        ]:
            with self.subTest(source=source):
                self.error(SAVE, {"source": source, "target": target}, "number_change")
        self.assertFalse(self.root.exists())

    def test_number_words_and_contextual_units_require_manual_review(self):
        for source, target in [
            ("one", "two"), ("ONE", "Two"), ("one hour", "two hour"), ("one hour", "one day"),
            ("hour", "minute"), ("hours", "days"), ("one mile", "one meter"),
            ("two kilograms", "two pounds"), ("three percent", "three dollars"),
            ("thirteen hours", "thirteen minutes"), ("ｏｎｅ", "ｔｗｏ"),
            ("两小时", "三小时"), ("三点半", "三点钟"), ("十万元", "十万块"),
            ("三千瓦", "三千瓦时"), ("三秒钟", "三秒"), ("百分之三", "百分之四"),
            ("壹佰元", "贰佰元"), ("三帧", "三帧率"),
        ]:
            with self.subTest(source=source, target=target):
                self.error(SAVE, {"source": source, "target": target}, "number_change")
        self.assertFalse(self.root.exists())

    def test_legacy_quantity_pairs_are_separate_and_preserved_on_safe_updates(self):
        legacy = [{"source": "one", "target": "two"}, {"source": "one hour", "target": "one day"},
                  {"source": "三秒钟", "target": "三秒"}]
        doc = {"schema": "maw.review-terms.v1", "terms": [*legacy, PAIR]}
        self.root.mkdir()
        self.path.write_text(json.dumps(doc), encoding="utf-8")
        original = self.path.read_bytes()
        self.assertEqual(self.call(LIST, {}), {"ok": True, "terms": [PAIR], "inactiveTerms": legacy})
        self.error(SAVE, dict(legacy[0], overwrite=True, previous="two"), "number_change")
        self.error(SAVE, dict(source="one", target="one brand", overwrite=True, previous="two"), "number_change")
        self.assertEqual(self.path.read_bytes(), original)
        safe = {"source": "GPT-6", "target": "GPT 6"}
        self.assertEqual(self.call(SAVE, safe), {"ok": True, "terms": [PAIR, safe], "inactiveTerms": legacy})
        self.assertEqual(json.loads(self.path.read_bytes())["terms"], [*legacy, PAIR, safe])
        self.assertEqual(self.call(DELETE, dict(PAIR, confirmed=True)),
                         {"ok": True, "terms": [safe], "inactiveTerms": legacy})
        self.assertEqual(json.loads(self.path.read_bytes())["terms"], [*legacy, safe])
        doc["terms"].append(legacy[0])
        self.path.write_text(json.dumps(doc), encoding="utf-8")
        self.assert_preserved()

    def test_full_inactive_store_requires_exact_confirmed_deletion_to_free_space(self):
        legacy = [{"source": f"one {i}", "target": f"two {i}"} for i in range(250)]
        self.root.mkdir()
        self.path.write_text(json.dumps({"schema": "maw.review-terms.v1", "terms": legacy}), encoding="utf-8")
        original = self.path.read_bytes()
        self.assertEqual(self.call(LIST, {}), {"ok": True, "terms": [], "inactiveTerms": legacy})
        self.error(SAVE, PAIR, "limit")
        self.error(DELETE, legacy[0], "invalid_request")
        self.error(DELETE, dict(legacy[0], confirmed=1), "invalid_request")
        self.error(DELETE, dict(legacy[0], confirmed=True, source=" one 0"), "invalid_request")
        self.error(DELETE, dict(legacy[0], confirmed=True, target="two 0 "), "invalid_request")
        self.error(DELETE, dict(legacy[0], confirmed=True, target="two 1"), "stale")
        self.assertEqual(self.path.read_bytes(), original)
        delete = dict(legacy[0], confirmed=True)
        self.assertEqual(self.call(DELETE, delete), {"ok": True, "terms": [], "inactiveTerms": legacy[1:]})
        self.assertEqual(self.call(SAVE, PAIR), {"ok": True, "terms": [PAIR], "inactiveTerms": legacy[1:]})
        self.error(DELETE, delete, "stale")
        self.assertEqual(json.loads(self.path.read_bytes())["terms"], [*legacy[1:], PAIR])

    def test_last_inactive_deletion_and_invalid_store_guards(self):
        old = {"source": "one", "target": "two"}
        self.root.mkdir()
        for invalid in ({"source": "../file", "target": "two"}, {"source": "one", "target": "sk-example"},
                        dict(old, extra=True)):
            doc = {"schema": "maw.review-terms.v1", "terms": [PAIR, invalid]}
            self.path.write_text(json.dumps(doc), encoding="utf-8")
            self.assert_preserved()
        doc["terms"] = [PAIR, old]
        self.path.write_text(json.dumps(doc), encoding="utf-8")
        self.assertEqual(self.call(DELETE, dict(old, confirmed=True)), {"ok": True, "terms": [PAIR]})
        self.assertEqual(self.call(LIST, {}), {"ok": True, "terms": [PAIR]})

    def test_cycles_and_concurrent_compare_and_swap(self):
        self.assertTrue(self.call(SAVE, PAIR)["ok"])
        self.assertTrue(self.call(SAVE, {"source": "阿墨", "target": "阿默"})["ok"])
        self.error(SAVE, {"source": "阿默", "target": "阿莫"}, "cycle")
        updates = [dict(PAIR, target=t, overwrite=True, previous="阿墨") for t in ("阿沫", "阿陌")]
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(lambda payload: self.call(SAVE, payload), updates))
        self.assertCountEqual([r.get("code", "ok") for r in results], ["ok", "stale"])
        self.assertEqual(self.call(LIST, {}), next(r for r in results if r["ok"]))

    def test_limit_and_corruption_never_replace_original(self):
        self.assertTrue(self.call(SAVE, PAIR)["ok"])
        doc = json.loads(self.path.read_bytes())
        doc["terms"] = [{"source": f"GPT-{i}", "target": f"GPT {i}"} for i in range(250)]
        self.path.write_text(json.dumps(doc), encoding="utf-8")
        self.error(SAVE, PAIR, "limit")
        self.assertEqual(len(self.call(LIST, {})["terms"]), 250)
        for rows in [doc["terms"] + [PAIR], [PAIR, PAIR], [dict(PAIR, path="private")],
                     [dict(PAIR, target=" 阿墨")], [PAIR, {"source": "阿墨", "target": "阿莫"}]]:
            self.path.write_text(json.dumps(dict(doc, terms=rows)), encoding="utf-8")
            self.assert_preserved()
        for raw in [b"", b"\xff", b"{" * 2000, b" " * 100000, b"{}",
                    b'{"schema":"maw.review-terms.v1","terms":[],"terms":[]}']:
            self.path.write_bytes(raw)
            self.assert_preserved()

    def assert_preserved(self):
        old = self.path.read_bytes()
        self.error(LIST, {}, "invalid_store")
        self.error(SAVE, PAIR, "invalid_store")
        self.error(DELETE, dict(PAIR, confirmed=True), "invalid_store")
        self.assertEqual(self.path.read_bytes(), old)

    def test_write_failure_leaves_original_and_retry_works(self):
        self.assertTrue(self.call(SAVE, PAIR)["ok"])
        old = self.path.read_bytes()
        for operation in ("fsync", "replace"):
            with patch("maw.review_terms.os." + operation, side_effect=OSError(str(self.parent) + "阿莫")):
                self.error(DELETE, dict(PAIR, confirmed=True), "storage_error")
            self.assertEqual(self.path.read_bytes(), old)
            self.assertFalse(list(self.root.glob("*.tmp")))
        self.assertEqual(self.call(DELETE, dict(PAIR, confirmed=True)), {"ok": True, "terms": []})
        self.assertEqual(self.call(LIST, {})["terms"], [])

    def test_hardlinks_refused_for_store_and_lock(self):
        self.root.mkdir()
        outside = self.parent / "outside"
        outside.write_bytes(b"private")
        for path in (self.root / ".review-terms.lock", self.path):
            try:
                os.link(outside, path)
            except OSError as exc:
                self.skipTest(f"Hard links unavailable ({exc.errno})")
            self.error(SAVE, PAIR, "storage_error")
            self.assertEqual(outside.read_bytes(), b"private")
            path.unlink()

    def test_symlinks_refused(self):
        other = self.parent / "other"
        other.mkdir()
        try:
            self.root.symlink_to(other, target_is_directory=True)
        except OSError as exc:
            self.skipTest(f"Symlinks unavailable ({exc.errno})")
        self.error(SAVE, PAIR, "storage_error")
        self.assertEqual(list(other.iterdir()), [])
        self.root.unlink()
        self.root.mkdir()
        self.path.symlink_to(other / "missing")
        self.error(SAVE, PAIR, "storage_error")
        self.error(LIST, {}, "storage_error")
        self.assertTrue(self.path.is_symlink())
