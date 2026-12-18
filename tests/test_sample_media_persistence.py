from concurrent.futures import ThreadPoolExecutor
import errno
import hashlib
from pathlib import Path
import tempfile
import unittest
from unittest import mock

from tests.test_local_editor_server import server_editor


class SampleMediaPersistenceTests(unittest.TestCase):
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
