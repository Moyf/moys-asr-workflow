from __future__ import annotations

import contextlib
import http.client
import importlib.util
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import traceback
import unittest
import urllib.error
import urllib.request
from pathlib import Path
from urllib.parse import urlencode
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location('thumbnail_editor_server', ROOT/'server-editor/serve.py')
server_editor = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = server_editor
SPEC.loader.exec_module(server_editor)


@unittest.skipUnless(shutil.which('ffmpeg') and shutil.which('ffprobe'), 'FFmpeg required')
class ThumbnailServerTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.fixture = tempfile.TemporaryDirectory()
        cls.video = Path(cls.fixture.name)/'fixture.mp4'
        subprocess.run(['ffmpeg','-nostdin','-v','error','-f','lavfi','-i','testsrc2=size=320x180:rate=2:duration=12',
                        '-c:v','libx264','-threads','2','-g','12','-y',str(cls.video)],check=True,capture_output=True,timeout=15)

    @classmethod
    def tearDownClass(cls):
        cls.fixture.cleanup()

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.env = mock.patch.dict(os.environ, {'MAW_APP_DATA_ROOT':str(self.root/'app')})
        self.env.start()
        self.addCleanup(self.env.stop)
        self.media = self.root/'video.mp4'
        shutil.copyfile(self.video,self.media)
        project = server_editor.ServerProject(data={'media':self.media.name,'segments':[]},json_path=None,
            media_path=self.media,source_media_path=self.media,sticker_root=None,stickers=[])
        self.server = server_editor.EditorServer(('127.0.0.1',0),project,no_waveform=True)
        self.thread = threading.Thread(target=self.server.serve_forever,kwargs={"poll_interval":0.01},daemon=True)
        self.thread.start()
        self.addCleanup(self.stop)
        self.url = f'http://127.0.0.1:{self.server.server_address[1]}'
        self.binding = self.server.project_binding_payload()['thumbnailBinding']

    def stop(self):
        self.server.shutdown()
        self.thread.join(3)
        self.server.server_close()
        self.assertFalse(self.thread.is_alive())
        worker = self.server.thumbnail_jobs.worker
        self.assertTrue(worker is None or not worker.is_alive())

    def request(self,path,body=None,*,headers=None,method=None):
        req = urllib.request.Request(self.url+path, data=json.dumps(body).encode() if body is not None else None,
            headers={'Content-Type':'application/json',**(headers or {})},method=method)
        try:
            response = urllib.request.urlopen(req,timeout=5)
        except urllib.error.HTTPError as error:
            response = error
        except (TimeoutError, urllib.error.URLError):
            # Do not acquire the manager lock while diagnosing a blocked request.
            manager = self.server.thumbnail_jobs
            print(f"thumbnail HTTP timeout: {req.get_method()} {path.split('?')[0]} "
                  f"state={manager.state} decoding={manager.decode_active} "
                  f"worker_alive={bool(manager.worker and manager.worker.is_alive())}",
                  file=sys.stderr)
            frames = sys._current_frames()
            for thread in threading.enumerate():
                frame = frames.get(thread.ident)
                if frame is not None:
                    print(f"thread {thread.name}:", file=sys.stderr)
                    traceback.print_stack(frame, limit=16, file=sys.stderr)
            raise
        with response:
            return response.status,dict(response.headers),response.read()

    def status(self, **extra):
        query = urlencode({'binding':self.binding,'client_id':'test',**extra})
        status,_,body = self.request('/api/thumbnails?'+query)
        self.assertEqual(status,200)
        return json.loads(body)

    def demand(self, **extra):
        request = {'binding':self.binding,'client_id':'test','view':1,'playing':False,'visible':True,
            'ranges':[{'start_ms':1000,'end_ms':3000}],'interval_ms':500,'representative_ms':[1250],
            'requestToken':self.server.request_token,**extra}
        status,_,body = self.request('/api/thumbnails/demand',request)
        self.assertEqual(status,200,body[:300])
        return json.loads(body)

    def ready(self):
        self.demand()
        started = time.monotonic()
        deadline = started+30
        while time.monotonic()<deadline:
            status = self.status()
            if status['state'] in ('ready','partial') and any(s['status']=='target' for s in status['samples']):
                return status
            self.assertNotEqual(status['state'],'error',status.get('error'))
            time.sleep(.05)
        manager = self.server.thumbnail_jobs
        with manager.lock:
            diagnostic = {"elapsed_s": round(time.monotonic()-started, 3),
                "state": status.get("state"), "error": status.get("error"),
                "decoding": status.get("decoding"),
                "target_sample_count": sum(sample["status"] == "target" for sample in status.get("samples", [])),
                "pending": [item["pending"] for item in manager.leases.values()],
                "active_targets": sorted(manager.active_targets),
                "failures": dict(list(manager.failures.items())[:16])}
        self.fail("visible thumbnail demand did not finish: " + json.dumps(diagnostic))

    def asset_url(self,status,asset=None,revision=None):
        asset = asset or status['assets'][0]['id']
        return '/api/thumbnails/asset/'+asset+'?'+urlencode({'binding':self.binding,'revision':revision or status['cache_revision']})

    def test_lazy_start_visible_only_assets_and_warm_hit(self):
        self.assertIsNone(self.server.thumbnail_jobs.worker)
        result = self.ready()
        self.assertFalse(Path(str(self.media)+'.mothumbs').exists())
        self.assertLess(len(result['samples']),24)
        self.assertTrue(all(sample['requested_ms']<4000 for sample in result['samples']))
        status,headers,jpeg = self.request(self.asset_url(result))
        self.assertEqual(status,200)
        self.assertEqual(headers['Content-Type'],'image/jpeg')
        self.assertTrue(jpeg.startswith(b'\xff\xd8'))
        from maw import thumbnails
        with mock.patch.object(thumbnails,'extract_frames',side_effect=AssertionError('warm hit decoded source')) as decode:
            self.demand(view=2)
            time.sleep(.25)
            self.assertEqual(self.status()['state'],'ready')
            decode.assert_not_called()

    def test_empty_status_does_not_wait_for_unrelated_cache_writer(self):
        from maw import thumbnail_cache
        from maw.thumbnail_jobs import source_key
        manager = self.server.thumbnail_jobs
        manager.info = thumbnail_cache.get_video_info(self.media)
        manager.identity = source_key(self.media)
        done, responses, errors = threading.Event(), [], []
        with mock.patch.object(manager, '_start'):
            first = self.status()
            self.assertEqual(first['assets'], [])

            def read_status():
                try:
                    responses.append(self.status(lease=first['lease']))
                except Exception as error:
                    errors.append(error)
                finally:
                    done.set()

            with contextlib.closing(thumbnail_cache._connect()) as writer:
                writer.execute('BEGIN IMMEDIATE')
                writer.execute('INSERT INTO bases VALUES(?,?,?,?)', ('uncommitted', 'other', 1, 0))
                thread = threading.Thread(target=read_status)
                thread.start()
                try:
                    completed_before_release = done.wait(2)
                finally:
                    writer.rollback()
                    thread.join(6)
        self.assertFalse(thread.is_alive())
        self.assertTrue(completed_before_release, 'empty HTTP status waited for unrelated cache writer')
        self.assertEqual(errors, [])
        self.assertEqual(responses[0]['assets'], [])
        self.assertEqual(responses[0]['lease'], first['lease'])

    def test_project_payload_reports_base_readiness(self):
        self.assertFalse(self.server.project_binding_payload()["thumbnailBaseReady"])
        from maw.thumbnail_jobs import build_base
        build_base(self.media)
        self.assertTrue(self.server.project_binding_payload()["thumbnailBaseReady"])

    def test_cold_binding_detects_cache_published_as_background_finishes(self):
        ready = False

        def finishing(_path):
            nonlocal ready
            ready = True
            return False

        with mock.patch.object(server_editor, "launcher_thumbnails_pending", side_effect=finishing), mock.patch.object(
            self.server, "_thumbnail_base_ready", side_effect=lambda: ready
        ):
            payload = self.server.project_binding_payload()
        self.assertTrue(payload["thumbnailBaseReady"])
        self.assertFalse(payload["thumbnailAutoPending"])

    def test_cache_only_demand_reads_without_decoding(self):
        from maw import thumbnails
        with mock.patch.object(thumbnails, 'extract_frames', side_effect=AssertionError('cache-only demand decoded')) as decode:
            self.demand(decode=False)
            started = time.monotonic()
            while time.monotonic() < started+10:
                status = self.status()
                if status['state'] in ('partial', 'ready'):
                    break
                self.assertNotEqual(status['state'], 'error', status.get('error'))
                time.sleep(.05)
            self.assertIn(self.status()['state'], ('partial', 'ready'))
            self.assertTrue(all(sample.get('asset') is None for sample in self.status()['samples']))
            self.demand(view=2, decode=False)
            time.sleep(.3)
            decode.assert_not_called()
            manager = self.server.thumbnail_jobs
            self.assertTrue(all(item.get('decode') is False for item in manager.leases.values()))
            self.assertFalse(manager.coordinator.paused(manager.identity, background=True),
                             'cache-only views must not pause the Launcher base build')
        self.demand(view=3, decode=True)
        status = self.ready()
        self.assertTrue(any(sample['status'] == 'target' for sample in status['samples']))

    def test_token_host_origin_paths_and_bounds(self):
        body={'binding':self.binding,'client_id':'test','requestToken':self.server.request_token}
        # Header checks must reject before reading a body. Adding one to these
        # probes can race the server's early close and reset the socket on Windows.
        for headers, status, error in (
            ({'Host': 'evil.example'}, 403, 'invalid thumbnail host'),
            ({'Origin': 'https://evil.example'}, 403, 'invalid thumbnail origin'),
            ({'Content-Length': '65537'}, 400, 'thumbnail request too large'),
        ):
            with self.subTest(headers=headers):
                host, port = self.server.server_address
                connection = http.client.HTTPConnection(host, port, timeout=5)
                with contextlib.closing(connection):
                    connection.putrequest('POST', '/api/thumbnails/demand', skip_host='Host' in headers)
                    connection.putheader('Content-Type', 'application/json')
                    for key, value in headers.items():
                        connection.putheader(key, value)
                    connection.endheaders()
                    with connection.getresponse() as response:
                        self.assertEqual(response.status, status)
                        self.assertEqual(response.getheader('Connection'), 'close')
                        self.assertEqual(json.load(response), {'error': error})
        for change, expected in (({'requestToken':'bad'},403),({'path':str(self.media)},400),
            ({'lease':{}},400),({'playing':'false'},400),({'view':True},400),
            ({'interval_ms':250,'ranges':[{'start_ms':0,'end_ms':7200000}]},400)):
            status,_,_ = self.request('/api/thumbnails/demand',{**body,**change})
            self.assertEqual(status,expected)
        status,_,_ = self.request('/api/thumbnails/demand',{'requestToken':self.server.request_token,'binding':'old'})
        self.assertEqual(status,409)

    def test_head_revision_and_rebinding_are_isolated(self):
        result = self.ready()
        status,headers,body = self.request(self.asset_url(result),method='HEAD')
        self.assertEqual(status,200)
        self.assertEqual(body,b'')
        self.assertGreater(int(headers['Content-Length']),0)
        status,_,_ = self.request(self.asset_url(result,revision='expired'))
        self.assertEqual(status,409)
        status,_,body = self.request('/api/thumbnails?'+urlencode({'binding':self.binding,'client_id':'test'}),method='HEAD')
        self.assertEqual(status,200)
        self.assertEqual(body,b'')
        with self.server.settings_lock:
            self.server._bind_project_locked(self.server.project)
        status,_,_ = self.request(self.asset_url(result))
        self.assertEqual(status,409)
        self.assertEqual(self.server.thumbnail_jobs.leases,{})

    def test_playback_stale_view_and_explicit_release(self):
        result=self.ready()
        lease=result['lease']
        self.demand(lease=lease,view=5,playing=True)
        stale=self.demand(lease=lease,view=4,playing=False)
        self.assertEqual(stale['view'],5)
        self.assertEqual(stale['state'],'paused')
        self.assertFalse(stale['decoding'])
        self.assertEqual(self.request(self.asset_url(result))[0],200)
        self.demand(lease=lease,view=6,playing=False)
        status,_,_=self.request('/api/thumbnails/release',{'binding':self.binding,'lease':lease,'client_id':'test',
            'requestToken':self.server.request_token})
        self.assertEqual(status,200)
        self.assertEqual(self.server.thumbnail_jobs.leases,{})

    def test_source_replacement_rejects_old_assets(self):
        result=self.ready()
        self.media.write_bytes(b'replaced source')
        status,_,_ = self.request(self.asset_url(result))
        self.assertEqual(status,409)
