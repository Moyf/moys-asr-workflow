from concurrent.futures import ThreadPoolExecutor
import errno
import hashlib
from http.client import HTTPMessage
import threading
from types import SimpleNamespace
from pathlib import Path
import tempfile
import unittest
from unittest import mock

from tests.test_local_editor_server import server_editor


class SampleMediaPersistenceTests(unittest.TestCase):
    def test_export_requires_one_loopback_origin_and_current_sample_binding(self):
        project = Path("sample.mosp").resolve()
        request = dict(bindingGeneration=1, sourceMediaId="sample")
        handler = server_editor.EditorRequestHandler.__new__(server_editor.EditorRequestHandler)
        server = handler.server = SimpleNamespace(
            server_address=("127.0.0.1", 80), request_token="test-only",
            project=SimpleNamespace(json_path=project, require_current_media=mock.Mock(),
                                    data={"media_metadata": {"source_fingerprint": "sample-id"}}),
            sample_path=project,
            sample_export_media="sample.mp4", settings_lock=threading.Lock(),
            binding_generation=1, source_media_id="sample",
        )
        server._check_project_binding_locked = lambda data: server_editor.EditorServer._check_project_binding_locked(server, data)
        handler.send_json = mock.Mock()
        for host, origin, token, body, extra_header, expected in (
            ("localhost", "http://localhost", "test-only", request, None, True),
            ("localhost:80", "http://localhost:80", "test-only", request, "Host", False),
            ("localhost:80", "http://localhost:80", "test-only", request, "Origin", False),
            ("localhost:80", "http://localhost:80", "test-only", request, "X-MAW-Request-Token", False),
            ("invalid.test", "http://invalid.test", "test-only", request, None, False),
            ("localhost:80", "http://invalid.test", "test-only", request, None, False),
            ("localhost:80", "http://localhost:80", "stale", request, None, False),
            ("localhost:80", "http://localhost:80", "test-only", dict(request, bindingGeneration=0), None, False),
            ("localhost:80", "http://localhost:80", "test-only", dict(request, path="other.mp4"), None, False),
        ):
            with self.subTest(host=host, extra=extra_header, body=body):
                headers = handler.headers = HTTPMessage()
                headers["Host"], headers["Origin"], headers["X-MAW-Request-Token"] = host, origin, token
                if extra_header:
                    headers[extra_header] = headers[extra_header]
                handler.read_json_request = mock.Mock(return_value=body)
                with mock.patch.object(server_editor, "persist_sample_media", return_value="library.mp4") as persist:
                    handler.prepare_sample_media()
                self.assertEqual(handler.send_json.call_args.args[1]["ok"], expected)
                self.assertEqual(persist.call_count, int(expected))

        handler.read_json_request = mock.Mock(return_value=request)
        handler.headers = HTTPMessage()
        for name, value in (("Host", "localhost"), ("Origin", "http://localhost"), ("X-MAW-Request-Token", "test-only")):
            handler.headers[name] = value
        server.project.require_current_media.side_effect = server_editor.ProjectBindingChangedError("replaced")
        with mock.patch.object(server_editor, "persist_sample_media", return_value="wrong.mp4") as publish:
            handler.prepare_sample_media()
        self.assertFalse(handler.send_json.call_args.args[1]["ok"])
        publish.assert_not_called()

    def test_staged_sample_must_still_match_the_original_media(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / "sample.mp4"
            source.write_bytes(b"original")
            expected = server_editor.source_fingerprint(source)
            source.write_bytes(b"replaced")
            with mock.patch.object(server_editor, "default_app_data_root", return_value=root / "data"):
                with self.assertRaises(ValueError):
                    server_editor.persist_sample_media(source, expected_source=expected)
            self.assertEqual(list((root / "data" / "sample-media").iterdir()), [])

    def test_no_hardlinks_collision_is_not_overwritten(self):
        with tempfile.TemporaryDirectory() as root:
            root = Path(root)
            source = root / 'source.mp4'
            source.write_bytes(b'fixture')
            library = root / 'data' / 'sample-media'
            library.mkdir(parents=True)
            target = library / (hashlib.sha256(b'fixture').hexdigest() + '.mp4')
            target.write_bytes(b'user data')
            with mock.patch.object(server_editor, 'default_app_data_root', return_value=root / 'data'), \
                 mock.patch.object(server_editor.os, 'link', side_effect=OSError(errno.EOPNOTSUPP, 'unsupported')):
                with self.assertRaisesRegex(OSError, '不匹配'):
                    server_editor.persist_sample_media(source)
            self.assertEqual(target.read_bytes(), b'user data')
            self.assertEqual(list(library.iterdir()), [target])

    def test_no_hardlinks_concurrent_and_reuse(self):
        with tempfile.TemporaryDirectory() as root:
            root = Path(root)
            source = root / 'source.mp4'
            source.write_bytes(b'fixture' * 20000)
            with mock.patch.object(server_editor, 'default_app_data_root', return_value=root / 'data'), \
                 mock.patch.object(server_editor.os, 'link', side_effect=OSError(errno.EOPNOTSUPP, 'unsupported')):
                with ThreadPoolExecutor(max_workers=4) as pool:
                    paths = list(pool.map(lambda _: server_editor.persist_sample_media(source), range(4)))
                self.assertTrue(all(path.read_bytes() == source.read_bytes() for path in paths))
                self.assertIn(server_editor.persist_sample_media(source), paths)

    def test_failed_copy_cleans_exclusive_files(self):
        with tempfile.TemporaryDirectory() as root:
            root = Path(root)
            source = root / 'source.mp4'
            source.write_bytes(b'fixture')
            with mock.patch.object(server_editor, 'default_app_data_root', return_value=root / 'data'), \
                 mock.patch.object(server_editor.os, 'link', side_effect=OSError(errno.EOPNOTSUPP, 'unsupported')), \
                 mock.patch.object(server_editor.shutil, 'copyfileobj', side_effect=OSError('write failed')):
                with self.assertRaisesRegex(OSError, 'write failed'):
                    server_editor.persist_sample_media(source)
            self.assertEqual(list((root / 'data' / 'sample-media').iterdir()), [])


if __name__ == '__main__':
    unittest.main()
