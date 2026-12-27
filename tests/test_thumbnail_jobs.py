from __future__ import annotations

import multiprocessing
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

from maw.thumbnail_jobs import LauncherThumbnailQueue, ThumbnailCoordinator, ThumbnailJobManager, plan_targets, source_key


def _lease_process(database, source, ready):
    coordinator = ThumbnailCoordinator(Path(database))
    coordinator.lease('child', source, playing=True)
    ready.set()


class ThumbnailCoordinatorTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.path = self.root / 'coord.sqlite3'
        self.coordinator = ThumbnailCoordinator(self.path)

    def test_cross_process_pause_and_expired_lease_resume(self):
        ready = multiprocessing.Event()
        process = multiprocessing.Process(target=_lease_process, args=(str(self.path), 'video', ready))
        process.start()
        self.assertTrue(ready.wait(5))
        process.join(5)
        self.assertEqual(process.exitcode, 0)
        self.assertTrue(self.coordinator.paused('video'))
        self.assertFalse(self.coordinator.paused('other'))
        with self.coordinator._db() as db:
            db.execute('UPDATE leases SET expires=?', (time.time()-1,))
        self.assertFalse(self.coordinator.paused('video'))

    def test_launcher_queue_delivers_thumbnail_outcome_to_current_subscriber(self):
        media = self.root / 'test.mp4'
        media.write_bytes(b'fixture')
        entered, release, finished = threading.Event(), threading.Event(), threading.Event()
        queue = LauncherThumbnailQueue(lambda _message: None, coordinator=self.coordinator)
        statuses = []

        def build(*args, **kwargs):
            entered.set()
            release.wait(5)
            return {"state": "ready"}

        def current(status):
            statuses.append(status)
            if status == "done":
                finished.set()

        with mock.patch('maw.thumbnail_jobs.cleanup_base_cache'), mock.patch(
            'maw.thumbnail_jobs.build_base', side_effect=build
        ) as run:
            try:
                self.assertTrue(queue.submit(media, exact=True))
                self.assertTrue(entered.wait(3))
                self.assertTrue(queue.submit(media, exact=True, on_state=current))
                release.set()
                self.assertTrue(finished.wait(3))
                self.assertEqual(statuses, ["running", "done"])
                self.assertEqual(run.call_count, 1)
            finally:
                release.set()
                queue.close()
                if queue.thread:
                    queue.thread.join(5)

    def test_launcher_queue_marks_job_and_deduplicates_until_close(self):
        media = self.root / 'test.mp4'
        media.write_bytes(b'fixture')
        entered = threading.Event()

        def blocked_build(path, *, cancel, **kwargs):
            entered.set()
            if not cancel.wait(5):
                raise TimeoutError('queue did not cancel')

        queue = LauncherThumbnailQueue(lambda _message: None, coordinator=self.coordinator)
        with mock.patch('maw.thumbnail_jobs.cleanup_base_cache'), mock.patch(
            'maw.thumbnail_jobs.build_base', side_effect=blocked_build
        ) as build:
            queue.submit(media, exact=True)
            try:
                self.assertTrue(entered.wait(3))
                thread = queue.thread
                self.assertFalse(thread.daemon)
                self.assertTrue(ThumbnailCoordinator(self.path).background_pending(source_key(media)))
                self.assertTrue(queue.submit(media, exact=True))
            finally:
                queue.close()
                if queue.thread:
                    queue.thread.join(5)
            self.assertFalse(thread.is_alive())
            self.assertEqual(build.call_count, 1)
            self.assertTrue(build.call_args.kwargs["background_batches"])
            self.assertFalse(self.coordinator.background_pending(source_key(media)))

    def test_pending_queue_renews_leases_and_reports_overflow(self):
        entered = threading.Event()
        renewed = threading.Event()
        files = [self.root / f"test-{i}.mp4" for i in range(34)]
        for path in files:
            path.write_bytes(b"fixture")

        def blocked_build(_path, *, cancel, **_kwargs):
            entered.set()
            cancel.wait(5)

        original_renew = self.coordinator.renew_background

        def renew(owner, sources):
            original_renew(owner, sources)
            if source_key(files[-2]) in sources:
                renewed.set()

        queue = LauncherThumbnailQueue(lambda _message: None, coordinator=self.coordinator)
        with mock.patch("maw.thumbnail_jobs.BACKGROUND_HEARTBEAT_SECONDS", .01), mock.patch(
            "maw.thumbnail_jobs.cleanup_base_cache"
        ) as cleanup, mock.patch("maw.thumbnail_jobs.build_base", side_effect=blocked_build), mock.patch.object(
            self.coordinator, "renew_background", side_effect=renew
        ):
            try:
                self.assertTrue(queue.submit(files[0], exact=True))
                self.assertTrue(entered.wait(3))
                worker = queue.thread
                self.assertTrue(all(queue.submit(path, exact=True) for path in files[1:-1]))
                self.assertFalse(queue.submit(files[-1], exact=True))
                self.assertTrue(renewed.wait(3))
                self.assertTrue(self.coordinator.background_pending(source_key(files[-2])))
                cleanup.assert_called_once()
            finally:
                thread = queue.thread
                queue.close()
                if thread:
                    thread.join(5)
            self.assertFalse(worker.is_alive())
            self.assertFalse(self.coordinator.background_pending(source_key(files[-2])))

    def test_closing_launcher_queue_reaps_running_thumbnail_subprocess(self):
        from maw.thumbnails import _run

        media = self.root / "fixture.mp4"
        media.write_bytes(b"fixture")
        started = threading.Event()
        children = []
        popen = subprocess.Popen

        def capture(*args, **kwargs):
            child = popen(*args, **kwargs)
            children.append(child)
            started.set()
            return child

        def build(_path, *, cancel, **_kwargs):
            _run([sys._base_executable, "-c", "import time; time.sleep(10)"], timeout_s=12, cancel=cancel)

        queue = LauncherThumbnailQueue(lambda _message: None, coordinator=self.coordinator)
        with mock.patch("maw.thumbnail_jobs.cleanup_base_cache"), mock.patch(
            "maw.thumbnail_jobs.build_base", side_effect=build
        ), mock.patch("maw.thumbnails.subprocess.Popen", side_effect=capture):
            self.assertTrue(queue.submit(media, exact=False))
            thread = queue.thread
            try:
                self.assertTrue(started.wait(3))
            finally:
                queue.close()
                thread.join(4)
                reaped = bool(children) and children[0].poll() is not None
                for child in children:
                    if child.poll() is None:
                        child.kill()
                        child.wait(3)
            self.assertFalse(thread.is_alive())
            self.assertTrue(reaped)

    def test_foreground_priority_and_duplicate_claim(self):
        self.coordinator.lease('view', 'video', visible=True)
        self.assertTrue(self.coordinator.paused('video', background=True))
        self.assertFalse(self.coordinator.paused('video'))
        self.assertEqual(self.coordinator.claim('video', ['frame'], 'launcher'), ['frame'])
        other = ThumbnailCoordinator(self.path)
        self.assertEqual(other.claim('video', ['frame'], 'editor'), [])
        self.assertTrue(other.busy('frame'))
        self.coordinator.finish('launcher')
        self.assertEqual(other.claim('video', ['frame'], 'editor'), ['frame'])
        self.coordinator.release('view')
        self.assertFalse(self.coordinator.paused('video', background=True))

    def test_build_base_reports_pause_and_resume_once(self):
        from maw import thumbnail_cache
        from maw.thumbnail_jobs import build_base
        source = self.root / "video.mp4"
        source.write_bytes(b"source")
        for background in (False, True):
            with self.subTest(background=background):
                messages = []

                def build(_path, **kwargs):
                    self.assertEqual(kwargs["background_batches"], background)
                    kwargs["before_batch"]([0])
                    return {"state": "ready"}

                options = {"background_batches": True} if background else {}
                with mock.patch.object(self.coordinator, "paused", side_effect=[True, True, False]), \
                     mock.patch("maw.thumbnail_jobs.time.sleep"), \
                     mock.patch("maw.thumbnail_jobs.time.monotonic", side_effect=[10, 10, 10, 10, 10.25]), \
                     mock.patch.object(thumbnail_cache, "load_or_build_base", side_effect=build):
                    result = build_base(source, coordinator=self.coordinator, progress=messages.append, **options)
                self.assertEqual(result["state"], "ready")
                self.assertEqual(messages[:2], [
                    "[thumbnails] 同源播放或可见画面需求优先，基础画面生成已暂停",
                    "[thumbnails] 同源优先需求已释放，继续生成基础画面",
                ])
                self.assertEqual(len(messages), 3 if background else 2)
                if background:
                    self.assertRegex(messages[2], r"^\[thumbnails\] CPU threads=\d+ .*\bpause=0\.25s\b")

    def test_claim_batch_and_lease_limits(self):
        # 上限测试与真实时长解耦：逐个创建 64 个租约一旦跨过 8s TTL，早期租约
        # 会被 _expire 清掉，第 65 个就不再抛错（Windows CI 偶发失败的机制）。
        # 过期行为本身由 test_lease_expiry_cleans_rows_after_ttl 用时钟推进覆盖。
        with mock.patch('maw.thumbnail_jobs.time.time', return_value=500.0):
            self.assertEqual(len(self.coordinator.claim('v', [str(i) for i in range(100)], 'o')), 16)
            for index in range(64):
                self.coordinator.lease(str(index), 'v')
            with self.assertRaises(RuntimeError):
                self.coordinator.lease('overflow', 'v')
            self.coordinator.lease('0', 'v', playing=True)

    def test_lease_expiry_cleans_rows_after_ttl(self):
        """时钟推过 LEASE_SECONDS 后 _expire 清掉过期租约行，腾出的名额立即可复用。"""
        with mock.patch('maw.thumbnail_jobs.time.time', return_value=1000.0):
            self.coordinator.lease('gone', 'v', playing=True)
            self.assertTrue(self.coordinator.paused('v'))
        with mock.patch('maw.thumbnail_jobs.time.time', return_value=1000.0 + 9.0):
            self.assertFalse(self.coordinator.paused('v'), '过期租约不再视为暂停')
            with self.coordinator._db() as db:
                self.assertIsNone(db.execute("SELECT 1 FROM leases WHERE id='gone'").fetchone(),
                    '过期租约行已被 _expire 删除')
            self.coordinator.lease('fresh', 'v')
            with self.coordinator._db() as db:
                self.assertEqual(db.execute('SELECT count(*) FROM leases').fetchone()[0], 1)

    def test_keyframe_pass_resumes_with_fresh_cancellation_and_configured_tools(self):
        from maw import thumbnail_cache, thumbnails
        from maw.thumbnail_jobs import build_base
        source = self.root / "resume.mp4"
        source.write_bytes(b"source")
        paused = threading.Event()
        attempts = []
        result = object()

        def extract(path, **kwargs):
            self.assertEqual(kwargs["ffmpeg_path"], "configured-tools")
            self.assertGreater(kwargs["timeout_s"], 0)
            self.assertLessEqual(kwargs["timeout_s"], 2)
            attempts.append(kwargs["cancel"])
            self.assertFalse(kwargs["cancel"].is_set())
            if len(attempts) == 1:
                paused.set()
                self.assertTrue(kwargs["cancel"].wait(1), "playback interrupts the active pass")
                paused.clear()
                raise thumbnails.ThumbnailCancelled("playback")
            self.assertIsNot(attempts[0], kwargs["cancel"])
            return result

        with mock.patch.object(self.coordinator, "paused", side_effect=lambda *_a, **_k: paused.is_set()), \
             mock.patch.object(thumbnail_cache, "load_or_build_base", side_effect=lambda _p, **kw: kw["keyframe_extract"]()), \
             mock.patch.object(thumbnails, "extract_keyframes", side_effect=extract):
            self.assertIs(build_base(source, coordinator=self.coordinator, exact=False,
                ffmpeg_path="configured-tools", timeout_s=2), result)
        self.assertEqual(len(attempts), 2)

    def test_keyframe_retry_stops_when_source_changes(self):
        from maw import thumbnail_cache, thumbnails
        from maw.thumbnail_jobs import build_base
        source = self.root / "replace.mp4"
        source.write_bytes(b"source")

        def extract(path, **kwargs):
            source.write_bytes(b"replacement source")
            self.assertTrue(kwargs["cancel"].wait(1))
            raise thumbnails.ThumbnailCancelled("source changed")

        with mock.patch.object(thumbnail_cache, "load_or_build_base", side_effect=lambda _p, **kw: kw["keyframe_extract"]()), \
             mock.patch.object(thumbnails, "extract_keyframes", side_effect=extract) as decode:
            with self.assertRaisesRegex(OSError, "source changed"):
                build_base(source, coordinator=self.coordinator, exact=False)
        self.assertEqual(decode.call_count, 1)

    def test_keyframe_retry_stops_at_original_deadline(self):
        from maw import thumbnail_cache, thumbnails
        from maw.thumbnail_jobs import build_base
        source = self.root / "deadline.mp4"
        source.write_bytes(b"source")

        with mock.patch("maw.thumbnail_jobs.time.monotonic", return_value=100) as clock:
            def extract(path, **kwargs):
                clock.return_value = 102
                raise thumbnails.ThumbnailCancelled("playback")

            with mock.patch.object(self.coordinator, "paused", return_value=False), \
                 mock.patch.object(thumbnail_cache, "load_or_build_base", side_effect=lambda _p, **kw: kw["keyframe_extract"]()), \
                 mock.patch.object(thumbnails, "extract_keyframes", side_effect=extract) as decode:
                with self.assertRaisesRegex(TimeoutError, "timed out"):
                    build_base(source, coordinator=self.coordinator, exact=False, timeout_s=1)
            self.assertEqual(decode.call_count, 1)

    def test_source_replacement_changes_identity(self):
        path = self.root / 'media.mp4'
        path.write_bytes(b'old')
        old = source_key(path)
        path.write_bytes(b'new-longer')
        self.assertNotEqual(source_key(path), old)


class ThumbnailDemandTests(unittest.TestCase):
    def test_hidden_playback_pauses_only_its_source_without_starting_a_worker(self):
        from maw import thumbnail_cache
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / 'media.mp4'
            path.write_bytes(b'media')
            coord = ThumbnailCoordinator(Path(temp) / 'jobs.sqlite3')
            manager = ThumbnailJobManager()
            manager.bind(path, 'binding')
            control = {'binding': 'binding', 'client_id': 'tab', 'view': 1,
                       'visible': False, 'decode': False, 'playing': True}
            try:
                with mock.patch('maw.thumbnail_jobs.ThumbnailCoordinator', return_value=coord), \
                     mock.patch.object(manager, '_start') as start, \
                     mock.patch.object(thumbnail_cache, 'sample_manifest') as manifest:
                    first = manager.demand(control)
                    self.assertTrue(coord.paused(source_key(path), background=True))
                    self.assertFalse(coord.paused('other-source', background=True))
                    expires = manager.leases[first['lease']]['expires']
                    with mock.patch('maw.thumbnail_jobs.time.monotonic', return_value=expires - 1):
                        manager.status('binding', client='tab', view=0)
                    self.assertEqual(manager.leases[first['lease']]['expires'], expires)
                    manager.release('binding', first['lease'], client='tab', view=0)
                    self.assertTrue(coord.paused(source_key(path), background=True))
                    manager.demand(dict(control, lease=first['lease'], view=2, playing=False))
                    manager.demand(control)  # A late play request must not undo the pause.
                    self.assertFalse(coord.paused(source_key(path), background=True))
                    start.assert_not_called()
                    manifest.assert_not_called()
            finally:
                manager.close()

    def test_empty_pins_skip_release_only_until_first_protection_attempt(self):
        from maw import thumbnail_cache
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / 'media.mp4'
            path.write_bytes(b'media')
            manager = ThumbnailJobManager()
            manager.bind(path, 'binding')
            manager.identity = source_key(path)
            manager.info = SimpleNamespace(stream_index=0, duration_ms=10000)
            lease = manager._lease(None, 'client')
            with mock.patch.object(thumbnail_cache, 'release_owner') as release, \
                 mock.patch.object(thumbnail_cache, 'protect_assets') as protect:
                manager._pins(lease, set())
                release.assert_not_called()
                manager._pins(lease, {'a'})
                manager._pins(lease, {'a'})
                self.assertEqual(protect.call_count, 2, 'live pins must still be renewed')
                manager._pins(lease, set())
                manager._pins(lease, set())
                self.assertEqual(release.call_count, 2, 'release must be retried after any attempt')
                other = manager._lease(None, 'other')
                protect.side_effect = OSError('unexpected failure')
                with self.assertRaises(OSError):
                    manager._pins(other, {'b'})
                manager._pins(other, set())
                self.assertEqual(release.call_count, 3, 'failed pin attempt must still be cleaned up')

    def test_source_zero_union_end_excluded_and_priority(self):
        targets = plan_targets([{'start_ms': 1750, 'end_ms': 4000},
                                {'start_ms': 2500, 'end_ms': 6000}], 1000, 6000, [3500])
        self.assertEqual(targets[0], 3500)
        self.assertEqual(len(targets), len(set(targets)))
        self.assertIn(1000, targets)
        self.assertNotIn(6000, targets)
        self.assertTrue(all(point < 6000 for point in targets))

    def test_malicious_density_and_ranges_rejected(self):
        for ranges, interval in (([{'start_ms': 0, 'end_ms': 7200000}], 250),
                                 ([{'start_ms': True, 'end_ms': 5}], 1000),
                                 ([{}]*33, 1000), ([], 123)):
            with self.assertRaises(ValueError):
                plan_targets(ranges, interval, 7200000)

    def test_client_nonce_is_idempotent_and_stale_view_cannot_resume_playback(self):
        with tempfile.TemporaryDirectory() as temp:
            coord = ThumbnailCoordinator(Path(temp)/'jobs.sqlite3')
            manager = ThumbnailJobManager(coordinator=coord)
            path = Path(temp)/'media.mp4'
            path.write_bytes(b"media")
            manager.bind(path, 'binding')
            manager.info = SimpleNamespace(stream_index=0, duration_ms=10000)
            manager.identity = source_key(path)
            manager._start = lambda: None
            manager._snapshot = lambda lease: dict(manager.leases[lease], lease=lease)
            base = {'binding':'binding', 'client_id':'tab', 'view':5, 'interval_ms':1000,
                    'ranges':[{'start_ms':0,'end_ms':5000}], 'playing':True, 'visible':True}
            first = manager.demand(base)
            second = manager.demand(dict(base, view=4, playing=False))
            self.assertEqual(first['lease'], second['lease'])
            self.assertTrue(second['playing'])
            self.assertEqual(second['view'], 5)
            self.assertTrue(coord.paused(manager.identity))
            current = manager.demand(dict(base, view=6, playing=False))
            self.assertFalse(current['playing'])
            manager.release('binding', first['lease'])
            self.assertFalse(coord.paused(manager.identity, background=True))
            manager.close()

    def test_binding_change_cancels_old_work_and_clears_lease(self):
        with tempfile.TemporaryDirectory() as temp:
            coord = ThumbnailCoordinator(Path(temp)/'jobs.sqlite3')
            manager = ThumbnailJobManager(coordinator=coord)
            manager.bind(None, 'old')
            old_event = manager.active_cancel
            with manager.lock:
                manager._lease(None, 'client')
            manager.bind(None, 'new')
            self.assertTrue(old_event.is_set())
            self.assertEqual(manager.leases, {})
            with self.assertRaises(ValueError):
                manager.status('old')
            manager.close()


    def test_background_packs_fresh_frames_when_cache_admission_refuses(self):
        from maw import thumbnail_cache, thumbnails
        from maw.thumbnail_jobs import coordinated_extract
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp)/"video.mp4"
            path.write_bytes(b"source")
            coord = ThumbnailCoordinator(Path(temp)/"jobs.sqlite3")
            fresh = thumbnails.FrameResult(0,0,"target",b"jpeg")
            with mock.patch.object(thumbnail_cache,"lookup_frames",return_value=[None]), \
                 mock.patch.object(thumbnail_cache,"sample_key",return_value="frame-key"), \
                 mock.patch.object(thumbnail_cache,"get_video_info",return_value=SimpleNamespace(stream_index=0,duration_ms=9000)), \
                 mock.patch.object(thumbnail_cache,"register_frames",return_value=[]), \
                 mock.patch.object(thumbnail_cache,"get_or_extract_frames",side_effect=AssertionError("fresh frame lost")), \
                 mock.patch.object(thumbnails,"extract_frames",return_value=[fresh]) as decode:
                result = coordinated_extract(path,[0],coordinator=coord,background=True)
            self.assertEqual(result,[fresh])
            decode.assert_called_once()

    def test_visible_decode_reuses_cached_video_info(self):
        from maw import thumbnail_cache, thumbnails
        from maw.thumbnail_jobs import coordinated_extract
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / 'video.mp4'
            path.write_bytes(b'source')
            coord = ThumbnailCoordinator(Path(temp) / 'jobs.sqlite3')
            video = SimpleNamespace(stream_index=0, duration_ms=9000)
            frame = thumbnails.FrameResult(0, 0, 'target', b'jpeg')
            with mock.patch.object(thumbnail_cache, 'lookup_frames', side_effect=[[None], [frame]]), \
                 mock.patch.object(thumbnail_cache, 'sample_key', return_value='frame-key'), \
                 mock.patch.object(thumbnail_cache, 'get_video_info', return_value=video) as get_info, \
                 mock.patch.object(thumbnail_cache, 'register_frames'), \
                 mock.patch.object(thumbnails, 'extract_frames', return_value=[frame]) as extract:
                self.assertEqual(coordinated_extract(path, [0], coordinator=coord), [frame])
            self.assertIs(extract.call_args.kwargs['info'], video)
            get_info.assert_called_once()

    def test_cached_info_is_not_used_after_source_replacement(self):
        from maw import thumbnail_cache, thumbnails
        from maw.thumbnail_jobs import coordinated_extract
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / 'video.mp4'
            path.write_bytes(b'source')
            coord = ThumbnailCoordinator(Path(temp) / 'jobs.sqlite3')
            def replace_source(*_args, **_kwargs):
                path.write_bytes(b'replacement source')
                return SimpleNamespace(stream_index=0, duration_ms=9000)
            with mock.patch.object(thumbnail_cache, 'lookup_frames', return_value=[None]), \
                 mock.patch.object(thumbnail_cache, 'sample_key', return_value='frame-key'), \
                 mock.patch.object(thumbnail_cache, 'get_video_info', side_effect=replace_source), \
                 mock.patch.object(thumbnail_cache, 'register_frames') as register, \
                 mock.patch.object(thumbnails, 'extract_frames') as extract:
                self.assertEqual(coordinated_extract(path, [0], coordinator=coord), [])
            extract.assert_not_called()
            register.assert_not_called()

    def test_cancel_during_cached_info_lookup_does_not_start_decode(self):
        from maw import thumbnail_cache, thumbnails
        from maw.thumbnail_jobs import coordinated_extract
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / 'video.mp4'
            path.write_bytes(b'source')
            coord = ThumbnailCoordinator(Path(temp) / 'jobs.sqlite3')
            cancel = threading.Event()
            def cancel_lookup(*_args, **_kwargs):
                cancel.set()
                return SimpleNamespace(stream_index=0, duration_ms=9000)
            with mock.patch.object(thumbnail_cache, 'lookup_frames', return_value=[None]), \
                 mock.patch.object(thumbnail_cache, 'sample_key', return_value='frame-key'), \
                 mock.patch.object(thumbnail_cache, 'get_video_info', side_effect=cancel_lookup), \
                 mock.patch.object(thumbnail_cache, 'register_frames') as register, \
                 mock.patch.object(thumbnails, 'extract_frames') as extract:
                with self.assertRaises(thumbnails.ThumbnailCancelled):
                    coordinated_extract(path, [0], coordinator=coord, cancel=cancel)
            extract.assert_not_called()
            register.assert_not_called()

    def test_visible_decode_demand_can_extend_beyond_limited_base(self):
        """共享的限长基础缓存不能限制当前工程的可见区补帧。"""
        from maw import thumbnail_cache, thumbnails
        import maw.thumbnail_jobs as jobs_module
        with tempfile.TemporaryDirectory() as temp:
            coord = ThumbnailCoordinator(Path(temp)/'jobs.sqlite3')
            manager = ThumbnailJobManager(coordinator=coord)
            path = Path(temp)/'media.mp4'
            path.write_bytes(b"media")
            manager.bind(path, 'binding')
            manager.info = SimpleNamespace(stream_index=0, duration_ms=9000)
            manager.identity = source_key(path)
            manager._start = lambda: None
            manager._snapshot = lambda lease: dict(manager.leases[lease], lease=lease)
            manager.demand({'binding': 'binding', 'client_id': 'tab', 'view': 1, 'interval_ms': 2000,
                            'ranges': [{'start_ms': 0, 'end_ms': 9000}], 'visible': True, 'decode': True})
            captured = {}

            def extract(media, batch, **kwargs):
                captured['batch'] = list(batch)
                raise thumbnails.ThumbnailCancelled('stop')

            with mock.patch.object(thumbnail_cache, 'load_base', return_value={'duration_limit_ms': 4000}), \
                 mock.patch.object(thumbnail_cache, 'lookup_frames', return_value=[None, None, None, None, None]), \
                 mock.patch.object(thumbnail_cache, 'can_prefetch', return_value=False), \
                 mock.patch.object(thumbnail_cache, 'sample_manifest', return_value={'assets': []}), \
                 mock.patch.object(thumbnail_cache, 'release_owner'), \
                 mock.patch.object(jobs_module, 'coordinated_extract', side_effect=extract):
                manager._step(thumbnails, thumbnail_cache)
            self.assertEqual(captured['batch'], [0, 2000, 4000, 6000, 8000])
            manager.close()

    def test_visible_decode_demand_without_limit_covers_whole_media(self):
        from maw import thumbnail_cache, thumbnails
        import maw.thumbnail_jobs as jobs_module
        with tempfile.TemporaryDirectory() as temp:
            coord = ThumbnailCoordinator(Path(temp)/'jobs.sqlite3')
            manager = ThumbnailJobManager(coordinator=coord)
            path = Path(temp)/'media.mp4'
            path.write_bytes(b"media")
            manager.bind(path, 'binding')
            manager.info = SimpleNamespace(stream_index=0, duration_ms=9000)
            manager.identity = source_key(path)
            manager._start = lambda: None
            manager._snapshot = lambda lease: dict(manager.leases[lease], lease=lease)
            manager.demand({'binding': 'binding', 'client_id': 'tab', 'view': 1, 'interval_ms': 2000,
                            'ranges': [{'start_ms': 0, 'end_ms': 9000}], 'visible': True, 'decode': True})
            captured = {}

            def extract(media, batch, **kwargs):
                captured['batch'] = list(batch)
                raise thumbnails.ThumbnailCancelled('stop')

            with mock.patch.object(thumbnail_cache, 'load_base', return_value=None), \
                 mock.patch.object(thumbnail_cache, 'lookup_frames', return_value=[None, None, None, None, None]), \
                 mock.patch.object(thumbnail_cache, 'can_prefetch', return_value=False), \
                 mock.patch.object(thumbnail_cache, 'sample_manifest', return_value={'assets': []}), \
                 mock.patch.object(thumbnail_cache, 'release_owner'), \
                 mock.patch.object(jobs_module, 'coordinated_extract', side_effect=extract):
                manager._step(thumbnails, thumbnail_cache)
            self.assertEqual(captured['batch'], [0, 2000, 4000, 6000, 8000],
                "无限长缓存时解码批次只受 8000ms 跨度约束")
            manager.close()

    def test_release_before_lease_adoption_blocks_late_requests(self):
        manager = ThumbnailJobManager()
        manager.bind(None, "binding")
        manager._start = lambda: None
        manager._snapshot = lambda lease: {"lease":lease}
        first = manager.status("binding",client="tab",view=3)
        manager.release("binding", "", client="tab", view=3)
        self.assertNotIn(first["lease"],manager.leases)
        for view in (0, 2, 3):
            with self.assertRaises(ValueError):
                manager.status("binding",client="tab",view=view)
        self.assertTrue(manager.status("binding",client="tab",view=4)["lease"])
        manager.close()

    def test_playback_cancels_sprite_and_resumes_same_block(self):
        from maw import thumbnails
        from maw.thumbnail_jobs import coordinated_pack
        import threading
        # 加固（v1.9.0 macOS CI 首跑超时）：产品契约是“取消最终会发生”（watcher 50ms 轮询），
        # 没有任何秒级时限保证；负载重的 runner 上线程调度停顿可以超过 2s。
        # 宽限放大到 10s；真实回归（lease 永远不取消）仍由下方 worker.join + is_alive 断言在 ~3s 内暴露。
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp)/"media.mp4"
            path.write_bytes(b"source")
            coord = ThumbnailCoordinator(Path(temp)/"jobs.sqlite3")
            started = threading.Event()
            attempts = []
            result = []
            def tile(jpegs, **kwargs):
                attempts.append(jpegs)
                if len(attempts) == 1:
                    started.set()
                    self.assertTrue(kwargs["cancel"].wait(10),
                                    "playing lease did not cancel sprite decode within 10s")
                    raise thumbnails.ThumbnailCancelled("playing")
                return b"sprite"
            def wait(_targets):
                deadline = time.monotonic()+10
                while coord.paused(source_key(path), background=True):
                    if time.monotonic() > deadline:
                        raise TimeoutError("lease did not release")
                    time.sleep(.01)
            with mock.patch.object(thumbnails, "make_sprite", side_effect=tile):
                worker = threading.Thread(target=lambda: result.append(coordinated_pack(path,[b"frame"],
                    coordinator=coord,before_batch=wait)))
                worker.start()
                self.assertTrue(started.wait(10), "worker did not reach sprite decode within 10s")
                coord.lease("playing",source_key(path),playing=True)
                time.sleep(.15)
                self.assertTrue(worker.is_alive())
                coord.release("playing")
                worker.join(10)
                self.assertFalse(worker.is_alive())
            self.assertEqual(result,[b"sprite"])
            self.assertEqual(attempts,[[b"frame"],[b"frame"]])


if __name__ == '__main__':
    unittest.main()
