"""Deterministic ordering checks for the synthetic lifecycle fixture."""
from __future__ import annotations

import json
import os
from pathlib import Path
import runpy
import subprocess
import sys
from types import SimpleNamespace
import unittest
from unittest import mock


FIXTURE = Path(__file__).parent / 'fixtures' / 'e2e-process-tree.py'


class ProcessTreeFixtureTests(unittest.TestCase):
    def run_fixture(self, *, leaf=False, pipe_value=b'1'):
        events = []
        child, watchdog, server = mock.Mock(), mock.Mock(), mock.Mock()
        child.pid = 24680
        child.stdin.write.side_effect = lambda data: events.append(('release', data))
        child.stdin.close.side_effect = lambda: events.append(('close',))
        child.wait.side_effect = lambda: events.append(('wait',))
        watchdog.start.side_effect = lambda: events.append(('watchdog-start',))
        watchdog.cancel.side_effect = lambda: events.append(('watchdog-cancel',))
        server.serve_forever.side_effect = lambda: events.append(('serve',))

        def write(path, text, *_args, **_kwargs):
            if path.name == 'owned-pids.tmp':
                events.append(('pids-written', json.loads(text)))
            return len(text)

        def replace(path, target):
            events.append(('pids-published', path.name, target.name))

        def read(size):
            events.append(('read', size))
            return pipe_value

        def listen(address, _handler):
            events.append(('listen', address))
            return server

        argv = [str(FIXTURE), '--port', '12345', *(['--leaf'] if leaf else [])]
        stdin = SimpleNamespace(buffer=SimpleNamespace(read=read))
        with (mock.patch.object(sys, 'argv', argv), mock.patch.object(sys, 'stdin', stdin),
              mock.patch.dict(os.environ, {'MAW_APP_DATA_ROOT': '/test/settings'}),
              mock.patch.object(Path, 'read_text', return_value='ready'),
              mock.patch.object(Path, 'write_text', new=write),
              mock.patch.object(Path, 'replace', new=replace),
              mock.patch.object(Path, 'is_file', return_value=True),
              mock.patch('subprocess.Popen', return_value=child) as spawn,
              mock.patch('threading.Timer', return_value=watchdog),
              mock.patch('http.server.ThreadingHTTPServer', side_effect=listen)):
            try:
                runpy.run_path(str(FIXTURE), run_name='__main__')
                exit_code = None
            except SystemExit as error:
                exit_code = error.code
        return events, spawn, exit_code

    def test_wrapper_publishes_complete_pids_before_releasing_leaf(self):
        events, spawn, exit_code = self.run_fixture()
        self.assertIsNone(exit_code)
        self.assertEqual(spawn.call_args.kwargs.get('stdin'), subprocess.PIPE)
        self.assertEqual(events, [('pids-written', [os.getpid(), 24680]),
                                  ('pids-published', 'owned-pids.tmp', 'owned-pids.json'),
                                  ('release', b'1'), ('close',), ('wait',)])

    def test_leaf_reads_release_before_listening(self):
        events, _spawn, exit_code = self.run_fixture(leaf=True)
        self.assertIsNone(exit_code)
        self.assertEqual(events, [('watchdog-start',), ('read', 1),
                                  ('listen', ('127.0.0.1', 12345)), ('serve',)])

    def test_leaf_eof_cancels_watchdog_without_listening(self):
        events, _spawn, exit_code = self.run_fixture(leaf=True, pipe_value=b'')
        self.assertEqual(exit_code, 1)
        self.assertEqual(events, [('watchdog-start',), ('read', 1), ('watchdog-cancel',)])


if __name__ == '__main__':
    unittest.main()
