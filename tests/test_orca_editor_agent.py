import io
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import os
from pathlib import Path
from queue import Empty, Queue
import subprocess
import sys
from threading import Event, Thread
import unittest
from unittest.mock import patch
from urllib.error import HTTPError, URLError

from examples.orca_editor_agent import AgentClient, main


PAIRING = {'server': 'http://127.0.0.1:1234', 'windowId': 'a' * 32,
           'credential': 'maw-agent-' + 'b' * 43}


class Opener:
    def __init__(self, *results):
        self.requests = []
        self.results = iter(results)

    def open(self, request, timeout):
        self.requests.append(request)
        body = json.loads(request.data)
        result = next(self.results, {'status': 'idle'})
        if isinstance(result, Exception):
            raise result
        return io.BytesIO(json.dumps({**{k: body[k] for k in ('windowId', 'requestId', 'command')},
                                       'ok': True, 'result': result}).encode())


class AgentTests(unittest.TestCase):
    def test_commands_and_legacy_shape(self):
        opener = Opener()
        client = AgentClient(PAIRING, opener)
        for command in ('editor.context', 'editor.nextTask', 'editor.propose', 'editor.result', 'editor.notify'):
            result = client.request(command, {}, 'retry', 'fr')
            body = json.loads(opener.requests[-1].data)
            self.assertEqual(body['payload'], {})
            self.assertEqual(body['secondaryTrackId'], 'fr')
            self.assertEqual(result['result']['status'], 'idle')
        for command in ('editor.snapshot', 'editor.probe'):
            client.request(command, request_id='old')
            self.assertNotIn('payload', json.loads(opener.requests[-1].data))
        self.assertEqual(opener.requests[-1].get_header('Authorization'), 'Bearer ' + PAIRING['credential'])

    def test_rejects_nonlocal_and_bad_correlation(self):
        with self.assertRaises(ValueError):
            AgentClient({**PAIRING, 'server': 'http://localhost:1234'})
        class Wrong(Opener):
            def open(self, request, timeout):
                return io.BytesIO(b'{}')
        with self.assertRaises(ValueError):
            AgentClient(PAIRING, Wrong()).request('editor.context', {})

    def test_stream_reuses_pairing_and_hides_input(self):
        opener = Opener()
        client = AgentClient(PAIRING, opener)
        source = io.StringIO(json.dumps(PAIRING) + '\n' + '{"command":"editor.nextTask","payload":{}}\n' * 2)
        output = io.StringIO()
        with patch('examples.orca_editor_agent.AgentClient', return_value=client), patch('sys.stdin', source), patch('sys.stdout', output):
            self.assertEqual(main(), 0)
        self.assertEqual(len(opener.requests), 2)
        self.assertNotIn(PAIRING['credential'], output.getvalue())


REF = {'track_id': 'main', 'segment_id': 'cue1'}
OP = {'id': 'edit', 'action': 'replace_text', 'target': REF, 'text': '修改'}


def task(key='one'):
    return {'status': 'task', 'taskId': key, 'prompt': '请改字',
            'context': {'status': 'ready', 'snapshotId': 'snapshot_' + key,
                        'permissions': ['replace_text'], 'assets': [], 'windowId': PAIRING['windowId'],
                        'selection': {'refs': [REF], 'current': REF},
                        'tracks': [{'id': 'main', 'role': 'main', 'segments': [
                            {'id': 'cue1', 'text': '修该', 'start': 0, 'end': 100,
                             'words': [{'id': 'w', 'text': '修'}], 'path': 'private'}]}]}}


def receipt(status, batch='batch'):
    return {'status': status, 'batchId': batch, 'results': [
        {'id': 'edit', 'status': status, 'credential': PAIRING['credential']}]}


def answer(key='one'):
    return {'taskId': key, 'operations': [OP]}


class PipeTests(unittest.TestCase):
    def test_utf8_jsonl_with_legacy_windows_stdio(self):
        # PYTHONIOENCODING overrides even -X utf8. Use bytes at both pipe ends
        # so the parent can't silently transcode a broken child stream.
        prompt, replacement = '请校对字幕 🔍', '已修改 👍'
        operation = {**OP, 'text': replacement}
        script = Path(__file__).resolve().parents[1] / 'examples' / 'orca_editor_agent.py'
        calls = []

        class Relay(BaseHTTPRequestHandler):
            timeout = 3

            def log_message(self, *args):
                pass

            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
                command = body['command']
                calls.append((command, body['payload']))
                if command == 'editor.nextTask':
                    result = {**task(), 'prompt': prompt}
                elif command == 'editor.context':
                    result = {**task()['context'], 'snapshotId': 'standalone'}
                    result['tracks'][0]['segments'][0]['text'] = prompt
                else:
                    result = {'status': 'applied', 'batchId': 'batch', 'results': [{'id': 'edit', 'status': 'applied'}]}
                envelope = {k: body[k] for k in ('windowId', 'requestId', 'command')}
                self.send_response(200)
                self.end_headers()
                self.wfile.write(json.dumps(dict(envelope, ok=True, result=result), ensure_ascii=False).encode('utf-8'))

        with HTTPServer(('127.0.0.1', 0), Relay) as server:
            pairing = {**PAIRING, 'server': f'http://127.0.0.1:{server.server_port}'}
            worker = Thread(target=server.serve_forever, args=(0.05,), daemon=True)
            worker.start()
            try:
                for listen in (False, True):
                    with self.subTest(listen=listen):
                        calls.clear()
                        args = [sys.executable, '-X', 'utf8', '-u', str(script)]
                        proposal = {'operations': [operation]}
                        if listen:
                            args.extend(['--listen', '--timeout', '3'])
                            proposal['taskId'] = 'one'
                            lines = [pairing, proposal]
                        else:
                            proposal['snapshotId'] = 'standalone'
                            lines = [pairing, {'command': 'editor.context', 'payload': {}},
                                     {'command': 'editor.propose', 'payload': proposal}]
                        data = ''.join(json.dumps(row, ensure_ascii=False) + '\n' for row in lines)
                        proc = subprocess.run(args, input=data.encode('utf-8'), capture_output=True, timeout=8,
                                              env={**os.environ, 'PYTHONIOENCODING': 'cp437'})
                        self.assertEqual(proc.returncode, 0)
                        self.assertFalse(proc.stderr)
                        self.assertFalse(PAIRING['credential'].encode() in proc.stdout)
                        first, last = map(json.loads, proc.stdout.decode('utf-8').splitlines())
                        if listen:
                            self.assertEqual(first['prompt'], prompt)
                            self.assertEqual(first['context']['snapshotId'], 'snapshot_one')
                            proposal['snapshotId'] = 'snapshot_one'
                            self.assertEqual(last['event'], 'receipt')
                        else:
                            self.assertEqual(first.get('ok'), True)
                            self.assertEqual(first['result']['snapshotId'], 'standalone')
                            self.assertEqual(first['result']['tracks'][0]['segments'][0]['text'], prompt)
                        self.assertEqual(last['result']['status'], 'applied')
                        self.assertEqual(calls, [('editor.nextTask' if listen else 'editor.context', {}),
                                                 ('editor.propose', proposal)])
            finally:
                server.shutdown()
                worker.join(timeout=1)


class ListenerTests(unittest.TestCase):
    def test_cancelled_task_late_answer_is_discarded_before_next_task(self):
        closed = Event()
        lines = iter([None, json.dumps(answer()), json.dumps({'taskId': 'two', 'operations': []})])
        def get_line(*args, **kwargs):
            line = next(lines)
            if line is None:
                raise Empty
            if json.loads(line)['taskId'] == 'two':
                closed.set()
            return line
        with (patch('examples.orca_editor_agent.Event', return_value=closed),
              patch('examples.orca_editor_agent._read_replies'),
              patch('examples.orca_editor_agent.Queue.get', side_effect=get_line),
              patch('examples.orca_editor_agent.time.sleep')):
            self.assertEqual(self.run_listener([task(), {'status': 'idle'}, task('two'),
                                                {'status': 'skipped', 'batchId': 'batch', 'results': []}], []), 0)
        proposals = [call for call in self.calls if call['command'] == 'editor.propose']
        self.assertEqual(len(proposals), 1)
        self.assertEqual(proposals[0]['payload']['taskId'], 'two')

    def test_empty_task_proposal_completes(self):
        result = {'status': 'skipped', 'batchId': 'batch', 'results': []}
        self.assertEqual(self.run_listener([task(), result], [{'taskId': 'one', 'operations': []}]), 0)
        self.assertEqual(self.calls[1]['payload']['operations'], [])
        self.assertEqual(self.events[-1]['result'], result)

    def run_listener(self, results, answers=(), *, source=None, args=(), tty=False):
        opener = Opener(*results)
        if source is None:
            lines = ([] if tty else [PAIRING]) + list(answers)
            source = io.StringIO(''.join(json.dumps(row) + '\n' for row in lines))
            source.isatty = lambda: tty
        output, errors = io.StringIO(), io.StringIO()
        with (patch('examples.orca_editor_agent.build_opener', return_value=opener),
              patch('examples.orca_editor_agent.getpass', return_value=json.dumps(PAIRING)) as password,
              patch('sys.stdin', source), patch('sys.stdout', output), patch('sys.stderr', errors)):
            code = main(['--listen', '--timeout', '3', *args])
        self.assertEqual(password.call_count, int(tty))
        for secret in (*PAIRING.values(), 'private', 'Bearer '):
            self.assertNotIn(secret, output.getvalue() + errors.getvalue())
        self.calls = [json.loads(request.data) for request in opener.requests]
        self.commands = [call['command'] for call in self.calls]
        self.events = [json.loads(line) for line in output.getvalue().splitlines()]
        return code

    def test_utf8_pipe_answers_only_after_flushed_task(self):
        opener = Opener(task(), receipt('applied'))
        read_fd, write_fd = os.pipe()
        events = []

        class Host(io.TextIOWrapper):
            def flush(self):
                super().flush()
                for line in self.buffer.getvalue().decode('utf-8').splitlines()[len(events):]:
                    event = json.loads(line)
                    events.append(event)
                    if event['event'] == 'task':
                        reply = json.dumps(answer(event['taskId']), ensure_ascii=False)
                        writer.write(reply.encode('utf-8') + b'\n')
                        writer.close()

        with (os.fdopen(read_fd, 'r') as reader, os.fdopen(write_fd, 'wb') as writer,
              Host(io.BytesIO(), encoding='ascii') as host,
              patch('examples.orca_editor_agent.build_opener', return_value=opener),
              patch('sys.stdin', reader), patch('sys.__stdin__', reader), patch('sys.stdout', host)):
            writer.write(json.dumps(PAIRING).encode() + b'\n')
            writer.flush()
            self.assertEqual(main(['--listen', '--timeout', '3']), 0)
        self.assertEqual([e['event'] for e in events], ['task', 'receipt'])
        self.assertEqual(events[0]['prompt'], '请改字')
        self.assertEqual(json.loads(opener.requests[1].data)['payload']['operations'], [OP])

    def test_editor_cancels_during_agent_wait(self):
        with patch('examples.orca_editor_agent.Queue.get', side_effect=Empty):
            self.assertEqual(self.run_listener([task(), {'status': 'idle'}], [answer()]), 1)
        self.assertGreaterEqual(len(self.commands), 2)
        self.assertTrue(all(command == 'editor.nextTask' for command in self.commands))
        self.assertEqual(self.calls[0]['requestId'], self.calls[1]['requestId'])
        self.assertEqual(self.events[-1]['clientError'], 'timeout')

    def test_two_tasks_pending_review_then_rejection(self):
        results = [{'status': 'idle'}, task(), receipt('pending'), receipt('pending'), receipt('applied'),
                   task('two'), receipt('rejected', 'second')]
        with patch('examples.orca_editor_agent.time.sleep') as sleep:
            self.assertEqual(self.run_listener(results, [answer(), answer('two')],
                                               args=['--secondary-track-id', 'fr'], tty=True), 0)
        self.assertGreaterEqual(sleep.call_count, 3)
        self.assertTrue(all(call.args[0] > 0 for call in sleep.call_args_list))
        self.assertTrue(all(call['secondaryTrackId'] == 'fr' for call in self.calls))
        self.assertEqual(self.commands[:7], ['editor.nextTask', 'editor.nextTask', 'editor.propose',
                                            'editor.result', 'editor.result', 'editor.nextTask', 'editor.propose'])
        self.assertEqual([call['payload'] for call in self.calls if call['command'] == 'editor.propose'],
                         [{**answer(key), 'snapshotId': 'snapshot_' + key} for key in ('one', 'two')])
        self.assertEqual([call['payload'] for call in self.calls[3:5]], [{'batchId': 'batch'}] * 2)
        self.assertEqual([e['event'] for e in self.events], ['task', 'receipt', 'receipt', 'task', 'receipt'])
        self.assertEqual([e['result']['status'] for e in self.events if 'result' in e],
                         ['pending', 'applied', 'rejected'])
        self.assertEqual(self.events[0]['prompt'], '请改字')
        self.assertEqual(self.events[0]['context']['selection']['refs'], [REF])
        self.assertEqual(self.events[0]['context']['tracks'][0]['segments'][0]['words'][0]['text'], '修')

    def test_cross_task_or_snapshot_override_never_written(self):
        for bad, code in [(answer('other'), 'task_mismatch'), ({**answer(), 'snapshotId': 'x'}, 'invalid_input'),
                          (None, 'input_closed')]:
            with self.subTest(code=code):
                self.assertEqual(self.run_listener([task()], [bad] if bad else []), 1)
                self.assertEqual(self.commands, ['editor.nextTask'])
                self.assertEqual(self.events[-1]['clientError'], code)

    def test_redelivery_and_wrong_batch_stop_without_resubmission(self):
        for followup, code in [([receipt('cancelled'), task()], 'duplicate_task'),
                               ([receipt('pending'), receipt('applied', 'wrong')], 'invalid_response')]:
            with self.subTest(code=code), patch('examples.orca_editor_agent.time.sleep'):
                self.assertEqual(self.run_listener([task(), *followup], [answer(), answer()]), 1)
                self.assertEqual(self.commands.count('editor.propose'), 1)
                self.assertEqual(self.events[-1]['clientError'], code)
                self.assertEqual(sum(e['event'] == 'task' for e in self.events), 1)

    def test_busy_forbidden_cancelled_and_lost_reply(self):
        for response, expected in [(receipt('busy'), 'busy'),
                                   (HTTPError('', 403, PAIRING['credential'], {}, None), 'forbidden'),
                                   (URLError(PAIRING['credential']), 'editor_unavailable'), (TimeoutError(), 'timeout')]:
            with self.subTest(expected=expected):
                self.assertEqual(self.run_listener([task(), response], [answer()]), 1)
                self.assertEqual(self.commands, ['editor.nextTask', 'editor.propose'])
                last = self.events[-1]
                result = last.get('result', {})
                self.assertEqual(last.get('clientError') or result.get('reason') or result.get('status'), expected)

    def test_cancelled_proposal_returns_to_listener(self):
        self.assertEqual(self.run_listener([task(), {'status': 'error', 'reason': 'cancelled'}], [answer()]), 0)
        self.assertEqual(self.commands[:2], ['editor.nextTask', 'editor.propose'])
        self.assertEqual(self.events[-1]['result']['reason'], 'cancelled')

    def test_task_read_error_never_submits_or_falls_back_to_context(self):
        for reason in ('secondary_mismatch', 'context_limit'):
            with self.subTest(reason=reason):
                error = {'status': 'error', 'reason': reason}
                self.assertEqual(self.run_listener([error], [answer()]), 1)
                self.assertEqual(self.commands, ['editor.nextTask'])
                self.assertEqual(self.events, [{'event': 'error', 'taskId': None, 'result': error}])

    def test_idle_and_pending_share_total_deadline(self):
        for results in [[{'status': 'idle'}], [task(), receipt('pending')]]:
            clock = [0]
            with (patch('examples.orca_editor_agent.time.monotonic', side_effect=lambda: clock[0]),
                  patch('examples.orca_editor_agent.time.sleep', side_effect=lambda duration: clock.__setitem__(0, clock[0] + duration))):
                self.assertEqual(self.run_listener(results, [answer()], args=['--timeout', '1']), 1)
            self.assertEqual(clock[0], 1)
            self.assertEqual(self.events[-1]['clientError'], 'timeout')
            self.assertLessEqual(self.commands.count('editor.propose'), 1)

    def test_silent_agent_does_not_block_deadline(self):
        lines = Queue()
        lines.put(json.dumps(PAIRING) + '\n')
        stream = io.StringIO()
        stream.readline = lambda limit: lines.get(timeout=5)
        try:
            self.assertEqual(self.run_listener([task()], source=stream, args=['--timeout', '1']), 1)
            self.assertEqual(self.commands, ['editor.nextTask'])
            self.assertEqual(self.events[-1]['clientError'], 'timeout')
        finally:
            lines.put('')


if __name__ == '__main__':
    unittest.main()
