"""Exercise Editor's real HTTP commit boundary with synthetic local files only."""

from __future__ import annotations

import copy
import errno
import hashlib
import json
import os
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from pathlib import Path
from unittest import mock

from maw.project import normalize_project
from maw.project_tracks import get_main_track, make_project
from tests.test_local_editor_server import server_editor


class EditorSaveIntegrityTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.original = make_project([{"id": "one", "start": 0, "end": 1000, "text": "old"}])
        self.path = self.root / "example.mosp"
        self.path.write_bytes(json.dumps(self.original).encode())
        self.enterContext(mock.patch.object(server_editor.EditorServer, "_thumbnail_base_ready", return_value=False))
        self.server = self.open_server(self.path)

    def load(self, path):
        return server_editor.load_project(path, None, str(self.root), no_waveform=True, peaks_per_second=100)

    def open_server(self, path):
        server = server_editor.EditorServer(("127.0.0.1", 0), self.load(path), no_waveform=True)
        self.addCleanup(server.server_close)
        thread = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True)
        thread.start()
        self.addCleanup(thread.join, 5)
        self.addCleanup(server.shutdown)
        return server

    def save(self, server, page, text, **options):
        data = copy.deepcopy(self.original)
        get_main_track(data)["segments"][0]["text"] = text
        page = {k: page[k] for k in ("bindingGeneration", "sourceMediaId", "contentRevision") if k in page}
        return self.post(server, "/api/project", {**page, "project": data, **options})

    def post(self, server, route, payload):
        request = urllib.request.Request(
            f"http://127.0.0.1:{server.server_address[1]}{route}",
            data=json.dumps(payload).encode(),
            headers={"Content-Type": "application/json"}, method="POST",
        )
        try:
            with urllib.request.urlopen(request, timeout=8) as response:
                return response.status, json.loads(response.read())
        except urllib.error.HTTPError as error:
            return error.code, json.loads(error.read())

    def assert_conflict(self, result):
        status, response = result
        self.assertEqual(status, 409)
        self.assertEqual(response["code"], "revision_conflict")
        self.assertFalse(response["committed"])
        self.assertNotIn("contentRevision", response)

    def test_two_pages_share_binding_not_future_content_or_backup_rights(self):
        first = self.server.project_binding_payload()
        second = self.server.project_binding_payload()
        status, receipt = self.save(self.server, first, "winner")
        self.assertEqual(status, 200)
        before = self.path.read_bytes()
        self.assert_conflict(self.save(self.server, second, "stale"))
        self.assertEqual(receipt["bindingGeneration"], first["bindingGeneration"])
        self.assertEqual(receipt["sourceMediaId"], first["sourceMediaId"])
        self.assertNotEqual(receipt["contentRevision"], first["contentRevision"])
        self.assertNotIn("contentRevision", json.loads(before))
        for witness in (None, "", 123, [], {}):
            self.assert_conflict(self.save(self.server, {**receipt, "contentRevision": witness}, "stale"))
        self.assert_conflict(self.save(self.server, second, "stale", backupOnly=True, backupLimit=2))
        self.assertFalse((self.root / "_maw").exists())
        self.assertEqual(self.path.read_bytes(), before)
        status, backup = self.save(self.server, receipt, "draft", backupOnly=True, backupLimit=2)
        self.assertEqual(status, 200)
        self.assertFalse(backup["committed"])
        self.assertEqual(backup["contentRevision"], receipt["contentRevision"])
        self.assertEqual(self.path.read_bytes(), before)
        self.assertEqual(self.save(self.server, receipt, "followup")[0], 200)

    def test_receipt_lookup_requires_matching_operation_page_binding_and_unchanged_disk(self):
        first = self.server.project_binding_payload()
        request_id = "original-page:1"
        status, receipt = self.save(self.server, first, "published", saveRequestId=request_id)
        self.assertEqual(status, 200)
        self.assertEqual(receipt["saveRequestId"], request_id)
        payload = {**first, "requestToken": self.server.request_token, "saveRequestId": request_id}

        def check(**changes):
            return self.post(self.server, "/api/project/save-status", {**payload, **changes})

        before = {p.name: p.read_bytes() for p in self.root.iterdir() if p.is_file()}
        self.assertEqual(check(), (200, receipt))
        self.assertNotIn("project", receipt)
        self.assertNotIn("published", json.dumps(receipt))
        for changes in ({"requestToken": ""}, {"saveRequestId": "other:1"}, {"sourceMediaId": "wrong"},
                        {"bindingGeneration": 2}, {"contentRevision": receipt["contentRevision"]}):
            with self.subTest(changes=list(changes)):
                status, body = check(**changes)
                self.assertIn(status, {403, 409})
                self.assertNotIn("filename", body)
                self.assertNotIn("contentRevision", body)
        self.assertEqual(before, {p.name: p.read_bytes() for p in self.root.iterdir() if p.is_file()})
        self.assertEqual(self.save(self.server, receipt, "newer", saveRequestId="another-page:2")[0], 200)
        self.assertEqual(check()[0], 409)
        self.path.write_bytes(b"different project")
        self.assertEqual(check(saveRequestId="another-page:2", contentRevision=receipt["contentRevision"])[0], 409)
        self.assertEqual(self.path.read_bytes(), b"different project")

    def test_relink_checks_the_original_read_even_if_editor_load_was_slow(self):
        revision = self.server.project.disk_revision
        changed = self.path.read_bytes().replace(b'"old"', b'"new"')
        self.path.write_bytes(changed)
        with self.assertRaisesRegex(ValueError, "无法记住关联"):
            server_editor.remember_project_media(self.path, "test.wav", expected_revision=revision)
        self.assertEqual(self.path.read_bytes(), changed)
        self.assertFalse(self.path.with_suffix(".mosp.bak").exists())

    def test_second_instance_cannot_write_stale_disk_or_backup(self):
        other = self.open_server(self.path)
        other_page = other.project_binding_payload()
        self.assertEqual(self.save(self.server, self.server.project_binding_payload(), "A")[0], 200)
        before = self.path.read_bytes()
        self.assert_conflict(self.save(other, other_page, "B"))
        self.assert_conflict(self.save(other, other_page, "B", backupOnly=True, backupLimit=2))
        self.assertEqual(self.path.read_bytes(), before)

    def test_other_instance_cannot_enter_publish_during_commit(self):
        other = self.open_server(self.path)
        other_page = other.project_binding_payload()
        real_publish = server_editor.publish_project
        entered, release = threading.Event(), threading.Event()
        result = []

        def blocked(*args, **kwargs):
            if not entered.is_set():
                entered.set()
                if not release.wait(6):
                    raise AssertionError("test did not release writer")
            return real_publish(*args, **kwargs)

        with mock.patch.object(server_editor, "publish_project", side_effect=blocked):
            thread = threading.Thread(target=lambda: result.append(
                self.save(self.server, self.server.project_binding_payload(), "first")))
            thread.start()
            try:
                self.assertTrue(entered.wait(3))
                status, busy = self.save(other, other_page, "second")
                self.assertEqual(status, 409)
                self.assertEqual(busy["code"], "save_busy")
            finally:
                release.set()
                thread.join(6)
        self.assertEqual(result[0][0], 200)
        self.assert_conflict(self.save(other, other_page, "second"))

    def test_metadata_touch_does_not_block_identical_bytes_on_the_same_local_file(self):
        page = self.server.project_binding_payload()
        previous = self.path.stat()
        before = self.path.read_bytes()
        os.utime(self.path, ns=(previous.st_atime_ns, previous.st_mtime_ns + 10_000_000_000))
        self.assertNotEqual(previous.st_mtime_ns, self.path.stat().st_mtime_ns)
        self.assertEqual(self.save(self.server, page, "next")[0], 200)
        self.assertEqual(self.path.with_suffix(".mosp.bak").read_bytes(), before)
        self.assert_conflict(self.save(self.server, page, "stale"))

    def test_external_write_same_size_and_timestamp_replacement_and_removal(self):
        for action in ("edit", "replace", "move"):
            with self.subTest(action=action):
                self.path.write_bytes(json.dumps(self.original).encode())
                server = self.open_server(self.path)
                page = server.project_binding_payload()
                stat = self.path.stat()
                if action == "move":
                    self.path.rename(self.root / "moved.mosp")
                elif action == "replace":
                    other = self.root / "replacement.mosp"
                    other.write_bytes(self.path.read_bytes())
                    os.utime(other, ns=(stat.st_atime_ns, stat.st_mtime_ns))
                    os.replace(other, self.path)
                else:
                    self.path.write_bytes(self.path.read_bytes().replace(b'"old"', b'"new"'))
                    os.utime(self.path, ns=(stat.st_atime_ns, stat.st_mtime_ns))
                snapshot = self.path.read_bytes() if self.path.exists() else None
                self.assert_conflict(self.save(server, page, "obsolete"))
                self.assertEqual(self.path.read_bytes() if self.path.exists() else None, snapshot)
                self.assertFalse(self.path.with_suffix(".mosp.bak").exists())
                self.assertEqual(server.project_binding_payload(), page)

    def test_changed_during_staging_and_linked_backup_cannot_clobber_either_file(self):
        before = self.server.project_binding_payload()
        unrelated = self.root / "unrelated"
        unrelated.write_bytes(b"do not truncate")
        backup = self.path.with_suffix(".mosp.bak")
        os.link(unrelated, backup)
        original_replace = os.replace

        def change_after_staging(source, destination):
            original_replace(source, destination)
            if Path(destination) == backup:
                self.path.write_bytes(b"changed before replace")

        with mock.patch.object(os, "replace", side_effect=change_after_staging):
            self.assert_conflict(self.save(self.server, before, "do not publish"))
        self.assertEqual(unrelated.read_bytes(), b"do not truncate")
        self.assertEqual(self.path.read_bytes(), b"changed before replace")
        self.assertEqual(self.server.project_binding_payload(), before)

    def test_backup_and_settings_warning_after_publish_does_not_lie_or_repeat(self):
        first = self.server.project_binding_payload()
        with (mock.patch.object(server_editor, "write_backup_content", side_effect=OSError(errno.ENOSPC, "full")),
              mock.patch.object(self.server, "_remember_project_locked", side_effect=PermissionError("unavailable"))):
            status, receipt = self.save(self.server, first, "published", backupLimit=2)
        self.assertEqual(status, 200)
        self.assertTrue(receipt["committed"])
        self.assertEqual(set(receipt["warnings"]), {"backup_failed", "recent_projects_failed"})
        self.assertIsNone(receipt["backup"])
        self.assertEqual(self.server.project.data, self.load(self.path).data)
        self.assertEqual(get_main_track(self.server.project.data)["segments"][0]["text"], "published")
        self.assert_conflict(self.save(self.server, first, "wrong"))
        self.assertEqual(self.save(self.server, receipt, "next")[0], 200)

    def test_disk_full_interruption_and_backup_only_failure_leave_original_and_page(self):
        first = self.server.project_binding_payload()
        before = self.path.read_bytes()
        original_replace = os.replace

        def interrupt(source, destination):
            if Path(destination) == self.path:
                raise InterruptedError("cancel")
            return original_replace(source, destination)

        for fault, code, options in (
            (mock.patch.object(os, "fsync", side_effect=OSError(errno.ENOSPC, "full")), "disk_full", {}),
            (mock.patch.object(os, "replace", side_effect=interrupt), "write_failed", {}),
            (mock.patch.object(server_editor, "write_backup_content", side_effect=PermissionError("readonly")),
             "backup_failed", {"backupLimit": 2, "backupOnly": True}),
        ):
            with self.subTest(code=code), fault:
                status, response = self.save(self.server, first, "new", **options)
                self.assertGreaterEqual(status, 500)
                self.assertFalse(response["committed"])
                self.assertEqual(response["code"], code)
                self.assertEqual(self.path.read_bytes(), before)
                self.assertEqual(self.server.project_binding_payload(), first)
        self.assertEqual(self.save(self.server, first, "retry")[0], 200)

    def test_save_as_never_overwrites_another_project(self):
        target = self.root / "other.mosp"
        target.write_bytes(b"another project")
        before = self.path.read_bytes()
        page = self.server.project_binding_payload()
        status, _ = self.save(self.server, page, "edited", filename=target.name)
        self.assertEqual(status, 400)
        self.assertEqual(target.read_bytes(), b"another project")
        self.assertEqual(self.path.read_bytes(), before)
        self.assertEqual(self.server.project_binding_payload(), page)

    def test_migration_interruption_and_copy_preserve_source_and_project_details(self):
        legacy = json.loads((Path(__file__).parent / "fixtures/project-tracks/legacy-three-tracks.input.json")
                            .read_text(encoding="utf8"))
        del legacy["media"]
        earlier = normalize_project(legacy)
        for key in ("speakers", "annotation_mode", "palette_size", "speaker_shortcuts"):
            earlier.pop(key, None)
        v15 = {**legacy, "schema": "moy.asr.project.v1.5", "subtitle_groups": {"color": [], "sticker": []},
               "segments": [{"id": "main1", "start": 0, "end": 100, "text": "甲",
                             "items": [{"start": 0, "end": 100, "text": "甲"}]}]}
        del v15["multi_subtitle"]
        for index, raw in enumerate((legacy, v15, earlier)):
            with self.subTest(schema=raw["schema"]):
                source = self.root / f"source-{index}.mosp"
                target = self.root / f"migrated-{index}.mosp"
                source.write_bytes(json.dumps(raw, ensure_ascii=False).encode())
                before = hashlib.sha256(source.read_bytes()).hexdigest()
                server = self.open_server(source)
                original_page = server.project_binding_payload()
                expected = copy.deepcopy(server.project.data)
                self.assertTrue(original_page["requiresMigrationSaveAs"])
                self.assertEqual(hashlib.sha256(source.read_bytes()).hexdigest(), before)
                with mock.patch.object(os, "rename" if os.name == "nt" else "link", side_effect=InterruptedError):
                    with self.assertRaises(InterruptedError):
                        server.save_project(expected, filename=target.name, binding=original_page)
                self.assertFalse(target.exists())
                self.assertEqual(server.project_binding_payload(), original_page)
                self.assertEqual(hashlib.sha256(source.read_bytes()).hexdigest(), before)
                server.save_project(expected, filename=target.name, binding=original_page)
                self.assertEqual(self.load(target).data, expected)
                self.assertEqual(hashlib.sha256(source.read_bytes()).hexdigest(), before)
                self.assertFalse(server.project_binding_payload()["requiresMigrationSaveAs"])
