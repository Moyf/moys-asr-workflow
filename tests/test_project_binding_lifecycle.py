from __future__ import annotations

import json
import subprocess
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.parse
import urllib.request
import wave
from dataclasses import replace
from pathlib import Path
from unittest import mock

from tests.test_local_editor_server import server_editor
from maw.project import normalize_project
from maw.project_tracks import get_main_track


class ProjectBindingLifecycleTests(unittest.TestCase):
    def start_http(self):
        thread = threading.Thread(target=self.server.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True)
        thread.start()
        self.addCleanup(thread.join, 5)
        self.addCleanup(self.server.shutdown)

    def post(self, endpoint, payload, *, add_intent=True):
        if add_intent and endpoint in ("/api/project/attach", "/api/recent-projects/open"):
            payload = {**self.http_intent, **payload}
        request = urllib.request.Request(
            f"http://127.0.0.1:{self.server.server_address[1]}{endpoint}",
            data=json.dumps(payload).encode(), headers={"Content-Type": "application/json"}, method="POST")
        try:
            with urllib.request.urlopen(request, timeout=5) as response:
                return response.status, json.loads(response.read())
        except urllib.error.HTTPError as error:
            return error.code, json.loads(error.read())

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name).resolve()
        # The fixture is a known mono PCM WAV. Keep metadata merging real;
        # real probe compatibility is checked by test_ffprobe_failure_integration.
        tracks = [{"audio_index": 0, "stream_index": 0, "codec": "pcm_s16le",
                   "channels": 1, "sample_rate": 8000, "language": "", "title": "", "default": False}]
        self.enterContext(mock.patch("maw.project_io.probe_audio_tracks",
            side_effect=lambda *args, **kwargs: [dict(track) for track in tracks]))
        self.enterContext(mock.patch.object(server_editor.EditorServer, "_thumbnail_base_ready", return_value=False))
        self.paths = {}
        for name in ("a", "b"):
            media = self.root / f"{name}.wav"
            with wave.open(str(media), "wb") as stream:
                stream.setparams((1, 2, 8000, 0, "NONE", "not compressed"))
                stream.writeframes(b"\0\0" * 800)
            path = self.root / f"{name}.mosp"
            project = normalize_project({"media": str(media), "segments": [
                {"id": name, "start": 0, "end": 100, "text": name}]})
            path.write_text(json.dumps(project), encoding="utf8")
            self.paths[name] = path
        self.server = server_editor.EditorServer(("127.0.0.1", 0), self.load("a"), no_waveform=True)
        self.addCleanup(self.server.server_close)
        self.http_intent = {"switchPageId": "http-fixture", "switchGeneration": 0}
        self.server.advance_project_switch(self.http_intent)

    def load(self, name):
        return server_editor.load_project(self.paths[name], None, str(self.root), no_waveform=True, peaks_per_second=100)

    def test_native_open_consumes_a_host_ticket_without_a_browser_copy(self):
        self.start_http()
        path = self.paths["b"]
        original = path.read_bytes()
        ticket = self.server.stage_project_drop(path, None)
        payload = {**self.server.project_binding_payload(), "fileName": path.name, "dropTicket": ticket}
        endpoint = "/api/project/attach"
        self.assertEqual(self.post(endpoint, {**payload, "dropTicket": str(path)})[0], 400)
        self.assertEqual(self.post(endpoint, {**payload, "switchGeneration": -1})[0], 409)
        self.assertEqual(self.post(endpoint, {**payload, "bindingGeneration": -1})[0], 409)
        self.assertEqual(self.server.project.json_path, self.paths["a"])
        self.assertFalse(self.server.settings.recent_projects)
        with mock.patch.object(server_editor, "_attach_segments_match", side_effect=AssertionError):
            status, result = self.post(endpoint, payload)
        self.assertEqual(status, 200)
        self.assertEqual(result["bindingGeneration"], self.server.binding_generation)
        self.assertEqual(self.server.project.json_path, path)
        self.assertEqual(self.server.settings.recent_projects[0].path, path)
        self.assertEqual(path.read_bytes(), original)
        self.assertEqual(self.post(endpoint, {**payload, **self.server.project_binding_payload()})[0], 400)

    def test_native_open_failure_keeps_current_file_and_history(self):
        self.start_http()
        path = self.root / "broken.mosp"
        path.write_text("{}", encoding="utf-8")
        binding = self.server.project_binding_payload()
        for name in ("wrong.mosp", path.name):
            ticket = self.server.stage_project_drop(path, None)
            status, result = self.post("/api/project/attach", {**binding, "fileName": name, "dropTicket": ticket})
            self.assertEqual(status, 400)
            self.assertTrue(result["error"])
        self.assertEqual(self.server.project.json_path, self.paths["a"])
        self.assertEqual(self.server.project_binding_payload(), binding)
        self.assertFalse(self.server.settings.recent_projects)

    def test_stale_or_missing_http_binding_cannot_save_or_create_backup(self):
        binding = self.server.project_binding_payload()
        with self.server.settings_lock:
            self.server._bind_project_locked(self.load("b"))
        before = {name: path.read_bytes() for name, path in self.paths.items()}
        thread = threading.Thread(target=self.server.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True)
        thread.start()
        try:
            for token in ({}, binding):
                for backup in (False, True):
                    payload = {**token, "project": self.load("a").data, "backupOnly": backup, "backupLimit": 2}
                    request = urllib.request.Request(
                        f"http://127.0.0.1:{self.server.server_address[1]}/api/project",
                        data=json.dumps(payload).encode(), headers={"Content-Type": "application/json"}, method="POST")
                    with self.assertRaises(urllib.error.HTTPError) as error:
                        urllib.request.urlopen(request, timeout=5)
                    self.assertEqual(error.exception.code, 409)
            self.assertEqual({n: p.read_bytes() for n, p in self.paths.items()}, before)
            self.assertEqual(sorted(p.name for p in self.root.iterdir()), ["a.mosp", "a.wav", "b.mosp", "b.wav"])
        finally:
            self.server.shutdown()
            thread.join(5)

    def test_slow_old_attach_cannot_replace_a_new_binding(self):
        started, release = threading.Event(), threading.Event()
        binding = self.server.project_binding_payload()
        real_load = server_editor.load_project
        errors = []

        def delayed(path, *args, **kwargs):
            if Path(path) == self.paths["a"]:
                started.set()
                if not release.wait(5):
                    raise TimeoutError("test did not release old load")
            return real_load(path, *args, **kwargs)

        def old_attach():
            try:
                self.server.attach_project("a.mosp", self.load_data("a"), binding=binding)
            except Exception as error:
                errors.append(error)

        with mock.patch.object(server_editor, "load_project", side_effect=delayed):
            thread = threading.Thread(target=old_attach)
            thread.start()
            try:
                self.assertTrue(started.wait(5))
                self.server.attach_project("b.mosp", self.load_data("b"), binding=binding)
            finally:
                release.set()
                thread.join(5)
        self.assertFalse(thread.is_alive())
        self.assertEqual(len(errors), 1)
        self.assertIsInstance(errors[0], server_editor.ProjectBindingChangedError)
        self.assertEqual(self.server.project.json_path, self.paths["b"])

    def test_reopening_same_path_cannot_publish_a_snapshot_read_before_save(self):
        loaded, release = threading.Event(), threading.Event()
        binding = self.server.project_binding_payload()
        real_load = server_editor.load_project
        errors = []
        changed = self.load("a").data
        changed["speakers"] = []
        get_main_track(changed)["segments"][0]["text"] = "saved while reopening"

        def delayed_load(*args, **kwargs):
            project = real_load(*args, **kwargs)
            loaded.set()
            if not release.wait(5):
                raise TimeoutError("test did not release the open")
            return project

        def reopen():
            try:
                self.server._switch_to_project(self.paths["a"], binding, {}, None)
            except Exception as error:
                errors.append(error)

        with mock.patch.object(server_editor, "load_project", side_effect=delayed_load):
            thread = threading.Thread(target=reopen)
            thread.start()
            try:
                self.assertTrue(loaded.wait(5))
                self.server.save_project(changed, binding=binding)
            finally:
                release.set()
                thread.join(5)
        self.assertFalse(thread.is_alive())
        self.assertEqual(len(errors), 1)
        self.assertIsInstance(errors[0], server_editor.ProjectBindingChangedError)
        self.assertEqual(get_main_track(self.server.project.data)["segments"][0]["text"], "saved while reopening")

    def load_data(self, name):
        return json.loads(self.paths[name].read_text(encoding="utf8"))

    def test_local_switch_invalidates_old_http_attach_and_recent_before_publication(self):
        self.start_http()
        for endpoint in ("/api/project/attach", "/api/recent-projects/open"):
            with self.subTest(endpoint=endpoint):
                with self.server.settings_lock:
                    self.server._bind_project_locked(self.load("b"))
                self.server.settings = server_editor.remember_project(self.server.settings, self.paths["a"])
                binding = self.server.project_binding_payload()
                page_id = "page-" + endpoint.rsplit("/", 1)[-1]
                intent = {"switchPageId": page_id, "switchGeneration": 1}
                self.assertEqual(self.post("/api/project/switch-intent", {
                    "requestToken": self.server.request_token, **intent})[0], 200)
                started, release = threading.Event(), threading.Event()
                real_load = server_editor.load_project
                before_files = {n: p.read_bytes() for n, p in self.paths.items()}
                before_settings = self.server.settings
                result = []

                def delayed(path, *args, **kwargs):
                    if Path(path).resolve() == self.paths["a"]:
                        started.set()
                        if not release.wait(5):
                            raise TimeoutError("old load was not released")
                    return real_load(path, *args, **kwargs)

                payload = {**binding, **intent, "fileName": "a.mosp",
                           "project": self.load_data("a"), "path": str(self.paths["a"])}
                with (mock.patch.object(server_editor, "load_project", side_effect=delayed),
                      mock.patch.object(self.server, "_bind_project_locked") as publish,
                      mock.patch.object(self.server, "persist_settings") as persist,
                      mock.patch.object(self.server, "start_deferred_reapeaks_load") as loader):
                    thread = threading.Thread(target=lambda: result.append(self.post(endpoint, payload)))
                    thread.start()
                    try:
                        self.assertTrue(started.wait(5))
                        # Local portable B sends only this notification, no attach.
                        self.assertEqual(self.post("/api/project/switch-intent", {
                            "requestToken": self.server.request_token,
                            **intent, "switchGeneration": 2})[0], 200)
                    finally:
                        release.set()
                        thread.join(5)
                    self.assertFalse(thread.is_alive())
                    self.assertEqual(result[0][0], 409)
                    publish.assert_not_called()
                    persist.assert_not_called()
                    loader.assert_not_called()
                self.assertEqual(self.server.project_binding_payload(), binding)
                self.assertEqual(self.server.project.json_path, self.paths["b"])
                self.assertEqual(self.server.settings, before_settings)
                self.assertEqual({n: p.read_bytes() for n, p in self.paths.items()}, before_files)

    def test_switch_intents_require_token_and_never_roll_back_or_publish_a_binding(self):
        self.start_http()
        binding = self.server.project_binding_payload()
        intent = {"switchPageId": "page-a", "switchGeneration": 2}
        self.assertEqual(self.post("/api/project/switch-intent", intent)[0], 403)
        self.assertNotIn("page-a", self.server.project_switch_generations)
        for generation, status in ((2, 200), (1, 409), (2, 200), (3, 200)):
            self.assertEqual(self.post("/api/project/switch-intent", {
                "requestToken": self.server.request_token, **intent, "switchGeneration": generation})[0], status)
        for bad in ({}, {**intent, "switchGeneration": True}, {**intent, "switchGeneration": -1},
                    {**intent, "switchPageId": []}, {**intent, "switchGeneration": 9007199254740992}):
            self.assertEqual(self.post("/api/project/switch-intent", {
                "requestToken": self.server.request_token, **bad})[0], 400)
        self.assertEqual(self.server.project_binding_payload(), binding)
        payload = {**binding, "fileName": "b.mosp", "project": self.load_data("b")}
        with mock.patch.object(server_editor, "load_project") as load:
            for invalid in ({}, intent, {**intent, "switchPageId": []}):
                self.assertEqual(self.post("/api/project/attach", {**payload, **invalid}, add_intent=False)[0], 409)
            load.assert_not_called()
        self.assertEqual(self.post("/api/project/attach", {
            **payload, **intent, "switchGeneration": 3})[0], 200)

    def test_rejected_attach_proves_only_the_original_valid_binding(self):
        self.start_http()
        binding = self.server.project_binding_payload()
        payload = {**binding, "fileName": "local.mosp", "project": {"media": "relative.wav"}}
        status, result = self.post('/api/project/attach', {**payload, "requestToken": "wrong"})
        self.assertEqual(status, 400)
        self.assertNotIn('notApplied', result)
        status, result = self.post('/api/project/attach', {**payload, "requestToken": self.server.request_token})
        self.assertEqual(status, 400)
        self.assertIs(result['notApplied'], True)
        self.assertEqual(result['bindingGeneration'], binding['bindingGeneration'])
        self.assertEqual(result['sourceMediaId'], binding['sourceMediaId'])
        stale = {**payload, 'bindingGeneration': binding['bindingGeneration'] - 1,
                 'requestToken': self.server.request_token}
        self.assertEqual(self.post('/api/project/attach', stale)[0], 409)
        self.assertEqual(self.server.project_binding_payload(), binding)

    def test_other_pages_intents_do_not_cancel_this_page_but_binding_cas_still_applies(self):
        self.start_http()
        binding = self.server.project_binding_payload()
        first = {"switchPageId": "first-page", "switchGeneration": 1}
        other = {"switchPageId": "other-page", "switchGeneration": 99}
        for intent in (first, other):
            self.assertEqual(self.post("/api/project/switch-intent", {
                "requestToken": self.server.request_token, **intent})[0], 200)
        self.assertEqual(self.post("/api/project/attach", {
            **binding, **first, "fileName": "b.mosp", "project": self.load_data("b")})[0], 200)
        self.assertEqual(self.post("/api/project/attach", {
            **binding, **other, "fileName": "a.mosp", "project": self.load_data("a")})[0], 409)
        self.assertEqual(self.server.project.json_path, self.paths["b"])

    def test_save_and_binding_publication_cannot_cross_destinations(self):
        started, release = threading.Event(), threading.Event()
        real_write = server_editor.publish_project
        errors = []
        data = self.load("a").data
        get_main_track(data)["segments"][0]["text"] = "saved a"
        binding = self.server.project_binding_payload()
        before_b = self.paths["b"].read_bytes()

        def delayed_write(*args, **kwargs):
            started.set()
            if not release.wait(5):
                raise TimeoutError("test did not release save")
            return real_write(*args, **kwargs)

        def save():
            try:
                self.server.save_project(data, binding=binding)
            except Exception as error:
                errors.append(error)

        def attach():
            try:
                self.server.attach_project("b.mosp", self.load_data("b"), binding=binding)
            except Exception as error:
                errors.append(error)

        with mock.patch.object(server_editor, "publish_project", side_effect=delayed_write):
            saving = threading.Thread(target=save)
            switching = threading.Thread(target=attach)
            saving.start()
            try:
                self.assertTrue(started.wait(5))
                switching.start()
            finally:
                release.set()
                saving.join(5)
                if switching.ident:
                    switching.join(5)
        self.assertFalse(saving.is_alive() or switching.is_alive())
        self.assertEqual(errors, [])
        self.assertEqual(get_main_track(self.load_data("a"))["segments"][0]["text"], "saved a")
        self.assertEqual(self.paths["b"].read_bytes(), before_b)
        self.assertEqual(self.server.project.json_path, self.paths["b"])

    def test_http_switches_require_binding_and_response_owns_its_published_token(self):
        self.server.settings = server_editor.remember_project(self.server.settings, self.paths['b'])
        self.start_http()
        before = self.server.project_binding_payload()
        for endpoint, data in [('/api/project/attach', {'fileName': 'b.mosp', 'project': self.load_data('b')}),
                               ('/api/recent-projects/open', {'path': str(self.paths['b'])})]:
            self.assertEqual(self.post(endpoint, data)[0], 409)
            self.assertEqual(self.server.project_binding_payload(), before)
        real_start = self.server.start_deferred_reapeaks_load
        published = {}

        def cross_response():
            published.update(self.server.project_binding_payload())
            with self.server.settings_lock:
                self.server._bind_project_locked(self.load('a'))
            real_start()

        with mock.patch.object(self.server, 'start_deferred_reapeaks_load', side_effect=cross_response):
            status, result = self.post('/api/project/attach', {
                **before, 'fileName': 'b.mosp', 'project': self.load_data('b')})
        self.assertEqual(status, 200)
        self.assertEqual(result['bindingGeneration'], published['bindingGeneration'])
        self.assertEqual(result['sourceMediaId'], published['sourceMediaId'])
        self.assertNotEqual(result['bindingGeneration'], self.server.binding_generation)
        for endpoint, data in [('/api/project/attach', {'fileName': 'b.mosp', 'project': self.load_data('b')}),
                               ('/api/recent-projects/open', {'path': str(self.paths['b'])})]:
            self.assertEqual(self.post(endpoint, {**before, **data})[0], 409)
        status, recent = self.post('/api/recent-projects/open', {
            **self.server.project_binding_payload(), 'path': str(self.paths['b'])})
        self.assertEqual(status, 200)
        self.assertEqual(recent['bindingGeneration'], self.server.binding_generation)
        self.assertEqual(self.post('/api/project', {
            **recent, 'project': self.load_data('b')})[0], 200)

    def test_binding_recovery_read_requires_page_token_and_cannot_enable_a_stale_save(self):
        self.start_http()
        old = self.server.project_binding_payload()
        self.assertEqual(self.post('/api/project/binding', {})[0], 403)
        self.server.attach_project('b.mosp', self.load_data('b'), binding=old)
        status, recovered = self.post('/api/project/binding', {'requestToken': self.server.request_token})
        self.assertEqual(status, 200)
        self.assertEqual(recovered['bindingGeneration'], self.server.binding_generation)
        before = self.paths['b'].read_bytes()
        self.assertEqual(self.post('/api/project', {**old, 'project': self.load_data('a')})[0], 409)
        self.assertEqual(self.paths['b'].read_bytes(), before)

    def test_old_deferred_waveform_cannot_publish_in_the_binding_to_loader_start_window(self):
        project = self.server.project
        generation = self.server.reapeaks_generation
        binding_generation = self.server.binding_generation
        with self.server.settings_lock:
            self.server._bind_project_locked(self.load('b'))
            self.server.project.data.update({'spectral': {'owner': 'b'}, 'waveform_reapeaks': {'owner': 'b'}, 'loudness': {'owner': 'b'}})
        before = dict(self.server.project.data)
        with (mock.patch.object(server_editor.quapeaks, 'load_spectral_payload', return_value=None),
              mock.patch.object(server_editor.quapeaks, 'load_waveform_payload', return_value=None),
              mock.patch.object(server_editor.quapeaks, 'load_loudness_stats', return_value=None)):
            self.server._load_deferred_reapeaks(project, generation, binding_generation)
        self.assertEqual(self.server.project.data, before)
        self.assertEqual(self.server.project.json_path, self.paths['b'])

    def test_http_committed_replacement_survives_backup_and_recent_write_failures(self):
        self.start_http()
        self.server.settings_path = self.root / "settings.json"
        old = self.server.project_binding_payload()
        data = self.load_data("a")
        data["media_metadata"] = {"source_confirmation_required": True, "cache_policy": "content-v1"}
        with (mock.patch.object(server_editor, "write_backup_content", side_effect=OSError()),
              mock.patch.object(self.server, "persist_settings", side_effect=OSError())):
            status, saved = self.post("/api/project", {**old, "project": data, "backupLimit": 2})
        self.assertEqual(status, 200)
        self.assertEqual(saved["warnings"], ["backup_failed", "recent_projects_failed"])
        self.assertGreater(saved["bindingGeneration"], old["bindingGeneration"])
        self.assertIsNone(self.server.project.source_media_path)
        self.assertEqual(self.load_data("a")["media_metadata"], data["media_metadata"])
        self.assertEqual(self.post("/api/project", {**old, "project": data})[0], 409)
        self.assertEqual(self.post("/api/project", {**saved, "project": data})[0], 200)

    def test_http_save_as_survives_recent_write_failure(self):
        self.start_http()
        self.server.settings_path = self.root / "settings.json"
        old = self.server.project_binding_payload()
        data = self.load("a").data
        with mock.patch.object(self.server, "persist_settings", side_effect=OSError()):
            status, saved = self.post("/api/project", {**old, "project": data, "filename": "copy.mosp"})
        self.assertEqual(status, 200)
        self.assertEqual(saved["warnings"], ["recent_projects_failed"])
        self.assertGreater(saved["bindingGeneration"], old["bindingGeneration"])
        self.assertEqual(self.server.project.source_media_path, self.root / "a.wav")
        self.assertEqual(self.post("/api/project", {**saved, "project": data})[0], 200)

    def test_original_preview_media_range_is_pinned_to_its_tab_binding(self):
        self.start_http()
        binding = self.server.project_binding_payload()
        base = f"http://127.0.0.1:{self.server.server_address[1]}/media?"
        url = base + urllib.parse.urlencode({k: binding[k] for k in ("bindingGeneration", "sourceMediaId")})
        request = urllib.request.Request(url, headers={"Range": "bytes=0-7"})
        with urllib.request.urlopen(request, timeout=5) as response:
            self.assertEqual(response.status, 206)
            self.assertEqual(response.read(), (self.root / "a.wav").read_bytes()[:8])
        with self.server.settings_lock:
            self.server._bind_project_locked(self.load("b"))
        for target, code in ((request, 409), (base + "bindingGeneration=1", 400),
                             (url + "&sourceMediaId=duplicate", 400)):
            with self.assertRaises(urllib.error.HTTPError) as error:
                urllib.request.urlopen(target, timeout=5)
            self.assertEqual(error.exception.code, code)
            error.exception.close()

    def test_http_save_as_returns_new_binding_for_followup_save(self):
        self.start_http()
        old = self.server.project_binding_payload()
        status, saved = self.post('/api/project', {**old, 'project': self.load('a').data, 'filename': 'copy.mosp'})
        self.assertEqual(status, 200)
        self.assertGreater(saved['bindingGeneration'], old['bindingGeneration'])
        data = self.load('a').data
        get_main_track(data)['segments'][0]['text'] = 'followup'
        self.assertEqual(self.post('/api/project', {**saved, 'project': data})[0], 200)
        self.assertEqual(get_main_track(json.loads((self.root / 'copy.mosp').read_text(encoding='utf8')))['segments'][0]['text'], 'followup')
        self.assertEqual(get_main_track(self.load_data('a'))['segments'][0]['text'], 'a')

    def test_save_as_restarts_deferred_loader_after_changing_its_binding(self):
        entered, release = threading.Event(), threading.Event()
        self.server.defer_reapeaks = True
        self.server.no_waveform = False
        calls = 0

        def slow_spectral(*args, **kwargs):
            nonlocal calls
            calls += 1
            if calls == 1:
                entered.set()
                if not release.wait(5):
                    raise TimeoutError('test did not release loader')
            return None

        with (mock.patch.object(server_editor.quapeaks, 'load_spectral_payload', side_effect=slow_spectral),
              mock.patch.object(server_editor.quapeaks, 'load_waveform_payload', return_value=None),
              mock.patch.object(server_editor.quapeaks, 'load_loudness_stats', return_value=None)):
            self.server.start_deferred_reapeaks_load()
            original = self.server.reapeaks_thread
            try:
                self.assertTrue(entered.wait(5))
                self.server.save_project(self.load_data('a'), filename='copy.mosp', binding=self.server.project_binding_payload())
                replacement = self.server.reapeaks_thread
                self.assertIsNot(replacement, original)
            finally:
                release.set()
                original.join(5)
                self.server.reapeaks_thread.join(5)
        self.assertFalse(original.is_alive() or self.server.reapeaks_thread.is_alive())
        self.assertEqual(self.server.reapeaks_status_payload()['status'], 'ready')

    def test_same_basename_browser_replacement_detaches_previous_source_for_export_and_waveform(self):
        binding = self.server.project_binding_payload()
        current = self.server.project
        self.assertIsNotNone(current.data["media_metadata"]["source_fingerprint"])
        data = self.load_data("a")
        data["media_metadata"] = {"source_fingerprint": "content-v1:" + "a" * 64}
        self.server.save_project(data, binding=binding)
        active = self.server.project_binding_payload()
        self.assertGreater(active["bindingGeneration"], binding["bindingGeneration"])
        self.assertIsNone(self.server.project.media_path)
        self.assertIsNone(self.server.project.source_media_path)
        self.assertIsNone(self.server.project.reapeaks_path)
        with self.assertRaises(server_editor.ProjectBindingChangedError):
            self.server.gap_removed_media_source_snapshot(binding)
        with self.assertRaises(server_editor.GapRemovedVideoExportError):
            self.server.gap_removed_media_source_snapshot(active)
        self.assertEqual(self.load_data("a")["media_metadata"], data["media_metadata"])

    def test_switch_or_shutdown_cancels_source_verification_before_publication(self):
        before = self.server.project_binding_payload()
        old = self.server._switch_progress(before, self.http_intent)
        old("verifying_media", 35)
        self.server.advance_project_switch({**self.http_intent, "switchGeneration": 1})
        with self.assertRaises(server_editor.ProjectBindingChangedError):
            old("verifying_media", 37)
        self.server.server_close()
        with self.assertRaises(server_editor.ProjectBindingChangedError):
            self.server.update_startup_progress("verifying_media", 38)
        self.assertEqual(self.server.project_binding_payload(), before)

    def test_unreliable_change_stamp_cannot_authorize_export(self):
        with mock.patch("maw.media_identity._change_time", return_value=0):
            weak = self.load("a")
            with self.server.settings_lock:
                self.server._bind_project_locked(weak)
            binding = self.server.project_binding_payload()
            source = weak.source_media_path
            timestamp = source.stat()
            source.write_bytes(source.read_bytes()[:-2] + bytes((1, 1)))
            import os
            os.utime(source, ns=(timestamp.st_atime_ns, timestamp.st_mtime_ns))
            with self.assertRaises(server_editor.ProjectBindingChangedError):
                self.server.gap_removed_media_source_snapshot(binding)

    def test_local_replacement_without_webcrypto_is_not_an_older_client(self):
        binding = self.server.project_binding_payload()
        incoming = self.load_data("a")
        incoming["media_metadata"] = {"source_confirmation_required": True, "cache_policy": "content-v1"}
        self.server.project.data["waveform"] = {"old": True}
        self.server.save_project(incoming, binding=binding)
        self.assertIsNone(self.server.project.source_media_path)
        self.assertNotIn("waveform", self.server.project.data)
        self.assertEqual(self.load_data("a")["media_metadata"], incoming["media_metadata"])
        with self.assertRaises(server_editor.ProjectBindingChangedError):
            self.server.gap_removed_media_source_snapshot(binding)
        with self.assertRaises(server_editor.MediaResolutionError):
            self.load("a")

    def test_browser_reference_requires_explicit_relink_before_v2_upgrade(self):
        source = self.root / "b.wav"
        path = self.paths["b"]
        for record in ({"name": "b.wav", "needs_relink": True}, {"name": "b.wav", "size": 5}, None):
            with self.subTest(record=record):
                old = {"media": source.name, "browser_media_reference": record,
                       "segments": [{"start": 0, "end": 100, "text": "原文"}]}
                path.write_text(json.dumps(old), encoding="utf-8")
                original = path.read_bytes()
                with self.assertRaises(server_editor.MediaResolutionError):
                    self.load("b")
                self.assertEqual(path.read_bytes(), original)
                confirmed = server_editor.load_project(path, str(source), str(self.root),
                                                       no_waveform=True, peaks_per_second=100)
                self.assertNotIn("browser_media_reference", confirmed.data)
                self.assertTrue(confirmed.data["media_metadata"]["source_fingerprint"].startswith("content-v1:"))
                self.assertEqual(path.read_bytes(), original)
                server_editor.remember_project_media(path, source.name)
                saved = self.load_data("b")
                self.assertNotIn("browser_media_reference", saved)
                self.assertNotIn("tracks", saved)
                self.assertEqual(saved["segments"], old["segments"])
                self.assertEqual(self.load("b").source_media_path, source)

    def test_browser_only_reference_never_attaches_to_open_source(self):
        binding = self.server.project_binding_payload()
        browser = self.load_data("a")
        browser["browser_media_reference"] = {"needs_relink": True}
        with self.assertRaises(server_editor.AttachProjectError):
            self.server.attach_project("a.mosp", browser, binding=binding)
        self.assertEqual(self.server.project_binding_payload(), binding)

    def test_same_name_browser_attach_rejects_mismatched_source_or_track(self):
        binding = self.server.project_binding_payload()
        for metadata in ({"source_fingerprint": "content-v1:" + "b" * 64}, {"selected_audio_track": 1},
                         {"source_confirmation_required": True}):
            browser = self.load_data("a")
            browser["media_metadata"] = metadata
            with self.assertRaises(server_editor.AttachProjectError):
                self.server.attach_project("a.mosp", browser, binding=binding)
            self.assertEqual(self.server.project_binding_payload(), binding)

    def test_same_path_save_rejects_pending_waveform_for_previous_audio_track(self):
        entered, release = threading.Event(), threading.Event()
        self.server.defer_reapeaks = True
        self.server.no_waveform = False
        self.server.project = replace(self.server.project, waveform_pending=True)

        def delayed_waveform(*args, **kwargs):
            entered.set()
            if not release.wait(5):
                raise TimeoutError('test did not release waveform extraction')
            return {'peak_count': 10, 'peaks_per_second': 100}, True

        with mock.patch.object(server_editor.edit, 'load_or_extract_waveform', side_effect=delayed_waveform):
            self.server.start_deferred_reapeaks_load()
            worker = self.server.reapeaks_thread
            try:
                self.assertTrue(entered.wait(5))
                binding = self.server.project_binding_payload()
                data = self.load_data('a')
                data['media_metadata'] = {'selected_audio_track': 1}
                self.server.save_project(data, binding=binding)
                self.assertEqual(self.server.binding_generation, binding['bindingGeneration'])
            finally:
                release.set()
                worker.join(5)
        self.assertFalse(worker.is_alive())
        self.assertNotIn('waveform', self.server.project.data)
        self.assertNotIn('waveform', self.server.reapeaks_status_payload())

    def check_native_waveform_cancellation(self, *, switch_project):
        entered = threading.Event()
        processes = []
        exit_codes = []
        self.server.defer_reapeaks = True
        self.server.project = replace(self.server.project, waveform_pending=True)

        def slow_waveform(*args, on_process, **kwargs):
            with subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(20)']) as process:
                processes.append(process)
                on_process(process)
                entered.set()
                try:
                    exit_codes.append(process.wait(3))
                except subprocess.TimeoutExpired:
                    pass
                finally:
                    if process.poll() is None:
                        process.kill()
                # Even if a worker delivers a result after cancellation, it belongs to A.
                return {'peak_count': 10, 'peaks_per_second': 100}, True

        with mock.patch.object(server_editor.edit, 'load_or_extract_waveform', side_effect=slow_waveform):
            self.start_http()
            self.assertTrue(entered.wait(5))
            original = self.server.reapeaks_thread
            if switch_project:
                with self.server.settings_lock:
                    self.server._bind_project_locked(self.load('b'))
                self.server.start_deferred_reapeaks_load()
                self.server.reapeaks_thread.join(5)
                self.assertEqual(self.server.project.json_path, self.paths['b'])
                self.assertEqual(self.server.reapeaks_status_payload()['bindingGeneration'], self.server.binding_generation)
            else:
                self.server.shutdown()
            original.join(5)
        self.assertFalse(original.is_alive())
        self.assertNotEqual(processes[0].returncode, 0)
        self.assertEqual(exit_codes, [processes[0].returncode])
        self.assertNotIn('waveform', self.server.project.data)
        self.assertNotIn('waveform', self.server.reapeaks_status_payload())

    def test_rebinding_stops_native_waveform_and_rejects_late_peaks(self):
        self.check_native_waveform_cancellation(switch_project=True)

    def test_shutdown_stops_native_waveform_and_rejects_late_peaks(self):
        self.check_native_waveform_cancellation(switch_project=False)
