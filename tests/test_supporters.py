from __future__ import annotations

import json
import subprocess
import sys
import time
import tempfile
import threading
import unittest
from http.client import IncompleteRead
from pathlib import Path
from unittest import mock
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import Request

from maw.supporters import (
    MANIFEST_URL, MAX_MANIFEST_BYTES, SupporterDirectory,
    _SafeRedirect, _download, validate_manifest,
)


def manifest(**changes):
    return {"schema_version": 1, "updated_at": "2026-10-17", "supporters": [
        {"id": "friend-1", "name": "朋友 <b>甲</b>"},
        {"id": "friend-2", "name": "青*客"},
        {"id": "friend-3", "name": "青舟客"},
    ], **changes}


class SupporterDirectoryTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        bundled = mock.patch("maw.supporters._bundled_manifest_path", return_value=self.root / "bundled.json")
        bundled.start()
        self.addCleanup(bundled.stop)
        self.service = SupporterDirectory(self.root)

    def bundle(self, document=None):
        (self.root / "bundled.json").write_text(json.dumps(document or manifest()), encoding="utf-8")
        return SupporterDirectory(self.root)

    def test_first_launch_displays_bundle_before_network_and_retains_it_offline(self):
        with mock.patch("maw.supporters._download", side_effect=URLError("offline")) as download:
            service = self.bundle()
            download.assert_not_called()
            self.assertEqual(service.snapshot()["source"], "bundled")
            self.assertEqual(len(service.snapshot()["supporters"]), 3)
            self.assertFalse((self.root / "directory.json").exists())
            service.refresh(automatic=True)
            service._worker.join(3)
        self.assertEqual(service.snapshot()["source"], "bundled")
        self.assertEqual(service.snapshot()["error"], "refresh_failed")
        self.assertEqual(len(service.snapshot()["supporters"]), 3)

    def test_online_snapshot_replaces_bundle_and_removals_survive_restart(self):
        self.service = self.bundle()
        self.refresh(manifest(updated_at="2026-10-18", supporters=[{"id": "friend-2", "name": "公开新名称"}]))
        restored = SupporterDirectory(self.root).snapshot()
        self.assertEqual([row["name"] for row in restored["supporters"]], ["公开新名称"])
        self.refresh(manifest(updated_at="2026-10-19", supporters=[]))
        restored = SupporterDirectory(self.root).snapshot()
        self.assertEqual(restored["source"], "cache")
        self.assertEqual(restored["supporters"], [])

    def test_newer_bundle_beats_stale_cache_without_reusing_its_etag(self):
        self.refresh(manifest(updated_at="2026-10-16"))
        self.service = self.bundle(manifest(updated_at="2026-10-18", supporters=[{"id": "new", "name": "新快照"}]))
        self.assertEqual(self.service.snapshot()["source"], "bundled")
        self.assertEqual(self.service.snapshot()["supporters"][0]["id"], "new")
        download = self.refresh(manifest(updated_at="2026-10-19"))
        download.assert_called_once_with(MANIFEST_URL, MAX_MANIFEST_BYTES, "")

    def test_newer_cache_wins_over_bundle(self):
        self.refresh(manifest(updated_at="2026-10-19", supporters=[{"id": "remote", "name": "线上朋友"}]))
        service = self.bundle(manifest(updated_at="2026-10-18"))
        self.assertEqual(service.snapshot()["source"], "cache")
        self.assertEqual(service.snapshot()["supporters"][0]["id"], "remote")

    def test_stale_online_snapshot_cannot_erase_newer_bundled_names(self):
        self.service = self.bundle(manifest(updated_at="2026-10-18"))
        self.refresh(manifest(updated_at="2026-10-17", supporters=[]))
        snapshot = self.service.snapshot()
        self.assertEqual(snapshot["source"], "bundled")
        self.assertEqual(snapshot["error"], "refresh_failed")
        self.assertEqual(len(snapshot["supporters"]), 3)
        self.assertFalse((self.root / "directory.json").exists())

    def test_invalid_cache_preserves_bundle_and_invalid_bundle_preserves_cache(self):
        (self.root / "directory.json").write_bytes(b"broken")
        service = self.bundle()
        self.assertEqual(service.snapshot()["source"], "bundled")
        self.refresh()
        for raw in [b"broken", b"x" * (MAX_MANIFEST_BYTES + 1)]:
            (self.root / "bundled.json").write_bytes(raw)
            self.assertEqual(SupporterDirectory(self.root).snapshot()["source"], "cache")

    def refresh(self, document=None, *, automatic=False):
        with mock.patch("maw.supporters._download", return_value=(json.dumps(document or manifest()).encode(), '"version-1"')) as download:
            self.service.refresh(automatic=automatic)
            self.service._worker.join(3)
            self.assertFalse(self.service._worker.is_alive())
            return download

    def test_concurrent_processes_cannot_restore_removed_names(self):
        worker = r"""
import json, pathlib, sys, time
from unittest import mock
from maw.supporters import SupporterDirectory
root, role, old_date = pathlib.Path(sys.argv[1]), sys.argv[2], sys.argv[3]
old = {'schema_version': 1, 'updated_at': old_date, 'supporters': [{'id': 'fake-id', 'name': 'Fixture Name'}]}
new = {'schema_version': 1, 'updated_at': '2026-10-18', 'supporters': []}
with mock.patch('maw.supporters._bundled_manifest_path', return_value=root / 'absent.json'):
    directory = SupporterDirectory(root)
    def download(*args):
        if role.startswith('slow'):
            (root / 'ready').write_text('ready')
            deadline = time.monotonic() + 15
            while not (root / 'release').exists():
                if time.monotonic() > deadline: raise RuntimeError('timed out waiting for release')
                time.sleep(.02)
        if role == 'slow_error': raise OSError('offline')
        return json.dumps(old if role == 'slow' else new).encode(), role
    with mock.patch('maw.supporters._download', side_effect=download):
        directory.refresh()
        directory._worker.join(15)
        if directory._worker.is_alive(): raise RuntimeError('refresh did not finish')
    print(json.dumps(directory.snapshot()))
"""
        for old_date, role in (('2026-10-17', 'slow'), ('2026-10-18', 'slow'), ('2026-10-18', 'slow_error')):
            with self.subTest(old_date=old_date, role=role):
                root = self.root / (old_date + role)
                root.mkdir()
                slow = subprocess.Popen([sys.executable, '-c', worker, str(root), role, old_date],
                                        stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
                try:
                    deadline = time.monotonic() + 15
                    while not (root / 'ready').exists() and time.monotonic() < deadline:
                        if slow.poll() is not None:
                            self.fail('slow process exited before download')
                        time.sleep(.02)
                    self.assertTrue((root / 'ready').exists(), 'slow process did not start')
                    fast = subprocess.run([sys.executable, '-c', worker, str(root), 'fast', old_date],
                                          capture_output=True, text=True, timeout=15, check=True)
                    self.assertEqual(json.loads(fast.stdout)['supporters'], [])
                    (root / 'release').write_text('go')
                    stdout, stderr = slow.communicate(timeout=15)
                    self.assertEqual(slow.returncode, 0, stderr)
                    self.assertEqual(json.loads(stdout)['supporters'], [])
                    self.assertEqual(json.loads((root / 'directory.json').read_text(encoding='utf-8'))['document']['supporters'], [])
                finally:
                    if slow.poll() is None:
                        slow.kill()
                        slow.communicate()

    def test_network_result_is_cached_and_read_without_network_in_a_new_session(self):
        self.refresh()
        with mock.patch("maw.supporters._download") as download:
            restored = SupporterDirectory(self.root).snapshot()
        download.assert_not_called()
        self.assertEqual(restored["source"], "cache")
        self.assertEqual([row["name"] for row in restored["supporters"]], ["朋友 <b>甲</b>", "青*客", "青舟客"])

    def test_automatic_refresh_only_once_even_after_failure_but_manual_refresh_retries(self):
        with mock.patch("maw.supporters._download", side_effect=URLError("offline")) as download:
            self.service.refresh(automatic=True)
            self.service._worker.join(3)
            self.service.refresh(automatic=True)
            self.assertEqual(download.call_count, 1)
        self.assertEqual(self.service.snapshot()["error"], "refresh_failed")
        self.refresh()
        self.assertEqual(self.service.snapshot()["source"], "network")
        self.assertEqual(self.service.snapshot()["error"], "")

    def test_refresh_returns_immediately_and_concurrent_requests_are_coalesced(self):
        started, release = threading.Event(), threading.Event()
        def blocked(*_args):
            started.set()
            release.wait(3)
            return json.dumps(manifest()).encode(), ""
        with mock.patch("maw.supporters._download", side_effect=blocked) as download:
            self.service.refresh(automatic=True)
            self.assertTrue(started.wait(1))
            try:
                self.assertTrue(self.service.snapshot()["refreshing"])
                self.service.refresh()
                self.service.refresh(automatic=True)
                self.assertEqual(download.call_count, 1)
            finally:
                release.set()
                self.service._worker.join(3)
        self.assertFalse(self.service.snapshot()["refreshing"])

    def test_invalid_data_and_network_failures_never_replace_valid_cache(self):
        self.refresh()
        cache = (self.root / "directory.json").read_bytes()
        for data in [b"<html>404</html>", b"{}", b"[" * 1500 + b"]" * 1500, json.dumps(manifest(supporters=[{}, {}])).encode()]:
            with self.subTest(data=data), mock.patch("maw.supporters._download", return_value=(data, "")):
                self.service.refresh()
                self.service._worker.join(3)
                self.assertEqual(self.service.snapshot()["error"], "refresh_failed")
                self.assertEqual((self.root / "directory.json").read_bytes(), cache)
                self.assertEqual(len(self.service.snapshot()["supporters"]), 3)

    def test_empty_published_list_removes_old_names(self):
        self.refresh()
        self.refresh(manifest(supporters=[]))
        self.assertEqual(self.service.snapshot()["supporters"], [])
        self.assertEqual(SupporterDirectory(self.root).snapshot()["supporters"], [])

    def test_process_with_old_memory_observes_same_day_cache_before_request(self):
        self.refresh(manifest(updated_at="2026-10-18"))
        other = SupporterDirectory(self.root)
        with mock.patch("maw.supporters._download", return_value=(json.dumps(manifest(updated_at="2026-10-18", supporters=[])).encode(), 'new')):
            other.refresh()
            other._worker.join(3)
        self.assertEqual(other.snapshot()["supporters"], [])
        self.refresh(manifest(updated_at="2026-10-18"))
        self.assertEqual(self.service.snapshot()["supporters"], [])
        self.assertEqual(SupporterDirectory(self.root).snapshot()["supporters"], [])

    def test_interrupted_download_reloads_names_removed_by_another_process(self):
        self.refresh()
        stale = SupporterDirectory(self.root)
        self.assertEqual(len(stale.snapshot()["supporters"]), 3)
        self.refresh(manifest(supporters=[]))
        with mock.patch("maw.supporters._download", side_effect=IncompleteRead(b"partial")):
            stale.refresh()
            stale._worker.join(3)
        snapshot = stale.snapshot()
        self.assertFalse(snapshot["refreshing"])
        self.assertEqual(snapshot["error"], "refresh_failed")
        self.assertEqual(snapshot["supporters"], [])
        self.assertEqual(SupporterDirectory(self.root).snapshot()["supporters"], [])

    def test_same_day_removal_cannot_be_undone_by_old_response_restart_or_304(self):
        old = manifest(updated_at="2026-10-18")
        removed = manifest(updated_at="2026-10-18", supporters=[])
        self.refresh(old)
        self.refresh(removed)
        self.refresh(old)
        self.assertEqual(self.service.snapshot()["supporters"], [])
        cache = json.loads((self.root / "directory.json").read_text(encoding="utf-8"))
        self.assertEqual(cache["document"]["supporters"], [])
        self.assertEqual(cache["etag"], "")
        restarted = SupporterDirectory(self.root)
        self.assertEqual(restarted.snapshot()["supporters"], [])
        with mock.patch("maw.supporters._download", return_value=(None, 'old-tag')) as download:
            restarted.refresh()
            restarted._worker.join(3)
        self.assertEqual(download.call_args.args[2], "")
        self.assertEqual(restarted.snapshot()["supporters"], [])
        self.refresh(manifest(updated_at="2026-10-19"))
        self.assertEqual(len(self.service.snapshot()["supporters"]), 3)

    def test_same_day_rename_is_not_reintroduced_by_an_old_response(self):
        self.refresh(manifest(updated_at="2026-10-18", supporters=[{"id": "fake-id", "name": "Example A"}]))
        self.refresh(manifest(updated_at="2026-10-18", supporters=[{"id": "fake-id", "name": "Example B"}]))
        self.refresh(manifest(updated_at="2026-10-18", supporters=[{"id": "fake-id", "name": "Example A"}]))
        self.assertEqual(self.service.snapshot()["supporters"], [])
        self.assertEqual(SupporterDirectory(self.root).snapshot()["supporters"], [])

    def test_same_day_partial_changes_are_intersected_until_a_later_date(self):
        first = [{"id": "a", "name": "Test One"}, {"id": "b", "name": "Test Two"}]
        changed = [{"id": "b", "name": "Test Two"}, {"id": "c", "name": "Test Three"}]
        self.refresh(manifest(updated_at="2026-10-18", supporters=first))
        self.refresh(manifest(updated_at="2026-10-18", supporters=changed))
        self.assertEqual([r["id"] for r in self.service.snapshot()["supporters"]], ["b"])
        self.assertEqual(self.service._etag, "")
        self.refresh(manifest(updated_at="2026-10-18", supporters=first))
        self.assertEqual([r["id"] for r in SupporterDirectory(self.root).snapshot()["supporters"]], ["b"])
        self.refresh(manifest(updated_at="2026-10-19", supporters=changed))
        self.assertEqual([r["id"] for r in self.service.snapshot()["supporters"]], ["b", "c"])

    def test_placeholder_accepts_first_valid_older_dated_snapshot(self):
        (self.root / "bundled.json").write_text(json.dumps(manifest(updated_at="2026-12-03", supporters=[])), encoding="utf-8")
        service = SupporterDirectory(self.root)
        with mock.patch("maw.supporters._download", return_value=(json.dumps(manifest(updated_at="2026-11-30")).encode(), 'first')):
            service.refresh()
            service._worker.join(3)
        self.assertEqual(len(service.snapshot()["supporters"]), 3)
        self.assertEqual(service.snapshot()["updatedAt"], "2026-11-30")

    def test_bundled_same_day_removal_is_not_undone_by_older_cache(self):
        self.refresh(manifest(updated_at="2026-10-18"))
        (self.root / "bundled.json").write_text(json.dumps(manifest(updated_at="2026-10-18", supporters=[])), encoding="utf-8")
        restarted = SupporterDirectory(self.root)
        self.assertEqual(restarted.snapshot()["supporters"], [])
        self.assertEqual(restarted._etag, "")

    def test_first_real_snapshot_replaces_only_the_bundled_placeholder(self):
        (self.root / "bundled.json").write_text(json.dumps(manifest(updated_at="2026-12-03", supporters=[])), encoding="utf-8")
        service = SupporterDirectory(self.root)
        with mock.patch("maw.supporters._download", return_value=(json.dumps(manifest(updated_at="2026-12-03")).encode(), 'first')):
            service.refresh()
            service._worker.join(3)
        self.assertEqual(len(service.snapshot()["supporters"]), 3)
        with mock.patch("maw.supporters._download", return_value=(json.dumps(manifest(updated_at="2026-12-03", supporters=[])).encode(), 'empty')):
            service.refresh()
            service._worker.join(3)
        self.assertEqual(service.snapshot()["supporters"], [])
        restarted = SupporterDirectory(self.root)
        with mock.patch("maw.supporters._download", return_value=(json.dumps(manifest(updated_at="2026-12-03")).encode(), 'old')):
            restarted.refresh()
            restarted._worker.join(3)
        self.assertEqual(restarted.snapshot()["supporters"], [])

    def test_same_day_sequential_removal_is_accepted(self):
        self.refresh(manifest(updated_at="2026-10-18"))
        self.refresh(manifest(updated_at="2026-10-18", supporters=[]))
        self.assertEqual(self.service.snapshot()["supporters"], [])
        self.assertEqual(SupporterDirectory(self.root).snapshot()["supporters"], [])

    def test_busy_cache_never_publishes_uncommitted_response(self):
        self.refresh()
        original = (self.root / "directory.json").read_bytes()
        with mock.patch("maw.supporters._try_lock", return_value=False):
            self.refresh(manifest(supporters=[]))
        self.assertEqual((self.root / "directory.json").read_bytes(), original)
        self.assertEqual(self.service.snapshot()["supporters"], [])
        self.assertEqual(self.service.snapshot()["error"], "cache_unavailable")

    def test_conditional_request_uses_etag_and_304_retains_names(self):
        self.refresh()
        with mock.patch("maw.supporters._download", return_value=(None, '"version-1"')) as download:
            self.service.refresh()
            self.service._worker.join(3)
        download.assert_called_once_with(MANIFEST_URL, MAX_MANIFEST_BYTES, '"version-1"')
        self.assertEqual(len(self.service.snapshot()["supporters"]), 3)
        self.assertEqual(self.service.snapshot()["error"], "")
        self.assertEqual(self.service._etag, '"version-1"')

    def test_unwritable_cache_keeps_network_list_and_reports_persistence_failure(self):
        with mock.patch("maw.supporters._write_atomic", side_effect=PermissionError):
            self.refresh()
        self.assertEqual(self.service.snapshot()["error"], "cache_write_failed")
        self.assertEqual(len(self.service.snapshot()["supporters"]), 3)

    def test_corrupt_or_other_source_cache_is_ignored(self):
        for content in [b"broken", json.dumps({"source_url": "https://example.com", "document": manifest()}).encode()]:
            (self.root / "directory.json").write_bytes(content)
            self.assertEqual(SupporterDirectory(self.root).snapshot()["source"], "none")

    def test_snapshot_mutation_does_not_modify_directory(self):
        self.refresh()
        snapshot = self.service.snapshot()
        snapshot["supporters"][0]["name"] = "changed"
        self.assertNotEqual(self.service.snapshot()["supporters"][0]["name"], "changed")

    def test_interface_payload_carries_only_published_display_names(self):
        rows = [{"id": "a", "name": "A", "amount": "10.10"},
                {"id": "b", "name": "B", "amount": 100, "url": "https://example.com/b",
                 "avatar": "avatars/b.png", "github": "octocat", "tier": "friend"}]
        self.refresh(manifest(supporters=rows))
        for service in [self.service, SupporterDirectory(self.root)]:
            snapshot = service.snapshot()
            self.assertEqual([row["id"] for row in snapshot["supporters"]], ["b", "a"])
            for row in snapshot["supporters"]:
                self.assertEqual(set(row), {"id", "name"})
        cached = json.loads((self.root / "directory.json").read_text(encoding="utf-8"))
        self.assertEqual(cached["document"]["supporters"][0]["amount"], "100.00")
        for key in ["url", "avatar", "github", "tier"]:
            self.assertNotIn(key, cached["document"]["supporters"][0])
            self.assertNotIn(key, cached["document"]["supporters"][1])

    def test_amount_sort_is_stable_and_survives_cache(self):
        rows = [{"id": "a", "name": "A", "amount": "10.10"},
                {"id": "b", "name": "B", "amount": 100},
                {"id": "c", "name": "C", "amount": 10.1},
                {"id": "d", "name": "D"}]
        self.refresh(manifest(supporters=rows))
        for service in [self.service, SupporterDirectory(self.root)]:
            snapshot = service.snapshot()
            self.assertEqual([row["id"] for row in snapshot["supporters"]], ["b", "a", "c", "d"])


class ManifestValidationTests(unittest.TestCase):
    def test_ignores_links_avatars_and_reserved_private_fields(self):
        document = validate_manifest(manifest(supporters=[
            {"id": "a", "name": "甲", "url": "https://example.com/a", "avatar": "avatars/a.png",
             "github": "octocat", "tier": "friend"},
            {"id": "b", "name": "乙", "url": "javascript:alert(1)", "avatar": "https://127.0.0.1/a.png"},
        ]))
        for row in document["supporters"]:
            self.assertEqual(set(row), {"id", "name", "amount"})

    def test_rejects_invalid_amounts_and_mixed_currencies(self):
        for amount in [-1, True, "NaN", "Infinity", "0.001", "1000000001", {}, "bad"]:
            with self.subTest(amount=amount), self.assertRaises(ValueError):
                validate_manifest(manifest(supporters=[{"id": "a", "name": "A", "amount": amount}]))
        with self.assertRaises(ValueError):
            validate_manifest(manifest(currency="USD"))

    def test_large_directory_validates_and_has_a_bounded_limit(self):
        rows = [{"id": f"friend-{index}", "name": f"朋友 {index}", "amount": index} for index in range(10_000)]
        document = validate_manifest(manifest(supporters=rows))
        self.assertEqual(len(document["supporters"]), 10_000)
        self.assertEqual(document["supporters"][0]["id"], "friend-9999")
        with self.assertRaises(ValueError):
            validate_manifest(manifest(supporters=rows + [{"id": "overflow", "name": "X"}]))

    def test_rejects_bad_documents_instead_of_publishing_partial_lists(self):
        invalid = [None, [], {}, manifest(schema_version=True), manifest(schema_version=2),
                   manifest(updated_at="2026-02-30"), manifest(supporters=[{}]),
                   manifest(supporters=[{"id": "x", "name": " "}]),
                   manifest(supporters=[{"id": "../x", "name": "x"}]),
                   manifest(supporters=[{"id": "x", "name": "x"}] * 2)]
        for value in invalid:
            with self.subTest(value=value), self.assertRaises(ValueError):
                validate_manifest(value)

    def test_repository_manifest_is_valid_and_has_no_demo_sponsors(self):
        document = json.loads((Path(__file__).resolve().parents[1] / "supporters/supporters.json").read_text(encoding="utf-8"))
        self.assertEqual(validate_manifest(document)["schema_version"], 1)

    def test_repository_snapshot_has_only_public_fields_and_opaque_ids(self):
        document = json.loads((Path(__file__).resolve().parents[1] / "supporters/supporters.json").read_text(encoding="utf-8"))
        for row in document["supporters"]:
            self.assertLessEqual(set(row), {"id", "name"})
            self.assertRegex(row["id"], r"^supporter-[a-f0-9]{16}$")
        # Amounts were sorted privately before export; omitted amounts must
        # preserve that order rather than reconstructing private amounts.
        self.assertEqual([row["id"] for row in validate_manifest(document)["supporters"]],
                         [row["id"] for row in document["supporters"]])

    def test_redirects_cannot_leave_the_fixed_manifest_host(self):
        handler = _SafeRedirect()
        request = Request(MANIFEST_URL)
        manifest_host = urlsplit(MANIFEST_URL).hostname
        with self.subTest(url="same host"):
            redirect = handler.redirect_request(request, None, 302, "Found", {}, f"https://{manifest_host}/supporters/other.json")
            self.assertIsNotNone(redirect)
        for url in ["http://raw.githubusercontent.com/a", "https://127.0.0.1/", "https://evil.example/a", f"https://{manifest_host}:8443/a"]:
            with self.subTest(url=url), self.assertRaises(ValueError):
                handler.redirect_request(request, None, 302, "Found", {}, url)

    def test_download_limits_response_and_sends_etag_without_credentials(self):
        response = mock.MagicMock()
        response.__enter__.return_value = response
        response.headers = {"ETag": '"next"'}
        response.read.return_value = b"{}"
        with mock.patch("maw.supporters.build_opener") as opener:
            opener.return_value.open.return_value = response
            self.assertEqual(_download(MANIFEST_URL, MAX_MANIFEST_BYTES, '"previous"'), (b"{}", '"next"'))
            request = opener.return_value.open.call_args.args[0]
            self.assertEqual(request.get_header("If-none-match"), '"previous"')
            self.assertIsNone(request.get_header("Authorization"))
            self.assertEqual(request.get_header("Accept"), "application/json")
            response.read.assert_called_once_with(MAX_MANIFEST_BYTES + 1)

    def test_download_handles_not_modified(self):
        with mock.patch("maw.supporters.build_opener") as opener:
            opener.return_value.open.side_effect = HTTPError(MANIFEST_URL, 304, "Not Modified", {}, None)
            self.assertEqual(_download(MANIFEST_URL, MAX_MANIFEST_BYTES, '"v1"'), (None, '"v1"'))
