from dataclasses import dataclass
from http import HTTPStatus
from pathlib import Path
from threading import Lock
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import Mock, patch

from tests.test_local_editor_server import server_editor as server


@dataclass
class Project:
    sticker_root: Path | None
    stickers: list


class StickerRevisionTests(TestCase):
    def setUp(self):
        self.instance = object.__new__(server.EditorServer)
        self.instance.project = Project(Path('A'), [{'rel': 'face.png'}])
        self.instance.sticker_revision = 'initial'
        self.instance.settings_lock = Lock()
        self.instance.sticker_lock = Lock()

    def test_same_library_stays_stable_and_other_root_changes_revision(self):
        with patch.object(server, 'validate_sticker_root', side_effect=lambda value: (Path(value), [{'rel': 'face.png'}])):
            self.instance.set_sticker_root('A')
            self.assertEqual(self.instance.sticker_revision, 'initial')
            self.instance.set_sticker_root('B')
            self.assertNotEqual(self.instance.sticker_revision, 'initial')

    def test_read_only_revision_check_and_mismatch(self):
        handler = object.__new__(server.EditorRequestHandler)
        handler.server = self.instance
        handler._check_request_token = Mock()
        handler.send_json = Mock()
        handler.read_json_request = Mock(return_value={'requestToken': 'token', 'checkRevision': 'initial'})
        handler.set_sticker_root()
        self.assertEqual(handler.send_json.call_args.args, (HTTPStatus.OK, {'ok': True, 'stickerRevision': 'initial'}))
        handler.read_json_request.return_value = {'requestToken': 'token', 'checkRevision': 'old'}
        handler.set_sticker_root()
        self.assertEqual(handler.send_json.call_args.args[0], HTTPStatus.CONFLICT)
        handler.read_json_request.return_value = {'requestToken': 'token', 'checkRevision': 'initial', 'path': 'B'}
        handler.set_sticker_root()
        self.assertEqual(handler.send_json.call_args.args[0], HTTPStatus.BAD_REQUEST)

    def test_revision_check_requires_server_token(self):
        self.instance.request_token = 'actual-token'
        handler = object.__new__(server.EditorRequestHandler)
        handler.server = self.instance
        handler.send_json = Mock()
        handler.read_json_request = Mock(return_value={'requestToken': 'wrong', 'checkRevision': 'initial'})
        handler.set_sticker_root()
        self.assertEqual(handler.send_json.call_args.args[0], HTTPStatus.FORBIDDEN)

    def test_revision_is_optional_for_legacy_and_checked_when_present(self):
        server.check_sticker_revision({}, 'current')
        server.check_sticker_revision({'stickerRevision': 'current'}, 'current')
        for value in ('old', '', None, '中文'):
            with self.subTest(value=value), self.assertRaises(server.StickerRevisionChangedError):
                server.check_sticker_revision({'stickerRevision': value}, 'current')

    def test_timeline_sticker_detection(self):
        self.assertFalse(server.timeline_has_stickers({'children': [{'OTIO_SCHEMA': 'Clip.2'}]}))
        self.assertTrue(server.timeline_has_stickers({'children': [{'OTIO_SCHEMA': 'Clip.2', 'metadata': {'moy': {'sticker_rel': 'face.png'}}}]}))

    def test_get_pins_real_source_and_rejects_stale_revision(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            for name, content in [('A', b'first'), ('B', b'second')]:
                (root / name).mkdir()
                (root / name / 'face.png').write_bytes(content)
            self.instance.project = Project(root / 'A', [{'rel': 'face.png'}])
            handler = object.__new__(server.EditorRequestHandler)
            handler.server = self.instance
            handler.send_json = Mock()
            def switch_during_send(path, include):
                with self.instance.settings_lock:
                    self.instance.project = Project(root / 'B', [{'rel': 'face.png'}])
                    self.instance.sticker_revision = 'new'
                self.assertEqual(path.read_bytes(), b'first')
            handler.send_file = Mock(side_effect=switch_during_send)
            handler.path = '/stickers/face.png?stickerRevision=initial'
            handler.handle_request(include_body=True)
            self.assertEqual(handler.send_file.call_count, 1)
            handler.handle_request(include_body=True)
            self.assertEqual(handler.send_file.call_count, 1)
            self.assertEqual(handler.send_json.call_args.args[0], HTTPStatus.CONFLICT)

    def test_timeline_export_uses_bound_root_and_ignores_stale_revision_without_stickers(self):
        self.instance.timeline_otioz_lock = Lock()
        handler = object.__new__(server.EditorRequestHandler)
        handler.server = self.instance
        handler._check_request_token = Mock()
        handler.send_json = Mock()
        handler.send_response = Mock()
        handler.send_header = Mock()
        handler.end_headers = Mock()
        handler.wfile = Mock()
        request = {'requestToken': 'token', 'kind': 'source', 'stickerRevision': 'old', 'timeline': {'OTIO_SCHEMA': 'Timeline.1'}}
        handler.read_json_request = Mock(return_value=request)
        with patch.object(server, 'export_timeline_otioz', return_value=(b'zip', 'x.otio')) as export:
            handler.export_timeline_otioz()
            self.assertEqual(export.call_args.args[3], Path('A'))
            request['timeline']['children'] = [{'OTIO_SCHEMA': 'Clip.2', 'metadata': {'moy': {'sticker_rel': 'face.png'}}}]
            handler.export_timeline_otioz()
            self.assertEqual(export.call_count, 1)
            self.assertEqual(handler.send_json.call_args.args[0], HTTPStatus.CONFLICT)
