"""Local MAWE agent client. See orca_editor_agent.md for the JSONL protocol."""
import argparse
from getpass import GetPassWarning, getpass
from io import TextIOWrapper
import json
from queue import Empty, Queue
import re
import secrets
import sys
from threading import Event, Thread
import time
from urllib.error import HTTPError, URLError
from urllib.request import Request, ProxyHandler, build_opener
import warnings
try:
    from .orca_editor_read import LocalOnly
except ImportError:
    from orca_editor_read import LocalOnly

COMMANDS = {'editor.snapshot', 'editor.probe', 'editor.context', 'editor.nextTask',
            'editor.propose', 'editor.result', 'editor.notify'}


class AgentClient:
    def __init__(self, pairing, opener=None):
        if not isinstance(pairing, dict):
            raise ValueError('Invalid pairing')
        server, window, credential = (pairing.get(k) for k in ('server', 'windowId', 'credential'))
        match = re.fullmatch(r'http://127\.0\.0\.1(?::([0-9]{1,5}))?', server) if isinstance(server, str) else None
        if not (match and 0 < int(match[1] or '80') <= 65535
                and isinstance(window, str) and re.fullmatch(r'[A-Za-z0-9_-]{32}', window)
                and isinstance(credential, str) and re.fullmatch(r'maw-agent-[A-Za-z0-9_-]{43}', credential)):
            raise ValueError('Invalid pairing')
        self._server, self._window, self._credential = server, window, credential
        self._opener = opener or build_opener(ProxyHandler({}), LocalOnly())

    def request(self, command, payload=None, request_id=None, secondary_track_id=None, *, timeout=8):
        if command not in COMMANDS:
            raise ValueError('Invalid command')
        request_id = request_id or secrets.token_urlsafe(24)
        if not isinstance(request_id, str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,128}', request_id):
            raise ValueError('Invalid request ID')
        body = {'windowId': self._window, 'requestId': request_id, 'command': command}
        if secondary_track_id is not None:
            if not isinstance(secondary_track_id, str) or not secondary_track_id.strip() or len(secondary_track_id) > 160:
                raise ValueError('Invalid secondary track ID')
            body['secondaryTrackId'] = secondary_track_id
        if command not in ('editor.snapshot', 'editor.probe'):
            if not isinstance(payload, dict):
                raise ValueError('Payload must be an object')
            body['payload'] = payload
        elif payload is not None:
            raise ValueError('Legacy command does not accept payload')
        req = Request(self._server + '/api/agent-bridge/agent/request',
                      json.dumps(body, ensure_ascii=False).encode('utf-8'),
                      {'Content-Type': 'application/json', 'Authorization': 'Bearer ' + self._credential})
        with self._opener.open(req, timeout=timeout) as response:
            result = json.load(response)
        if not isinstance(result, dict) or any(result.get(k) != body[k] for k in ('windowId', 'requestId', 'command')):
            raise ValueError('Invalid response correlation')
        return result


class ListenError(Exception):
    """Only fixed client error codes may be sent to stdout."""


def _read_replies(stream, replies, closed):
    # A blocking pipe read must not hold up idle polling or the session deadline.
    try:
        while True:
            line = stream.readline(4 * 1024 * 1024 + 1)
            if not line:
                break
            if len(line) > 4 * 1024 * 1024:
                raise ValueError
            replies.put(line)
    except (OSError, ValueError):
        replies.put(None)
    finally:
        closed.set()


def _task_event(task):
    # The relay enforces the grant. Project only the public context fields here.
    context = task['context']
    if (context['status'] != 'ready' or not isinstance(task['prompt'], str)
            or not all(isinstance(key, str) and re.fullmatch(r'[A-Za-z0-9_-]{1,128}', key)
                       for key in (task['taskId'], context['snapshotId']))):
        raise ListenError('invalid_response')
    public = {key: context[key] for key in ('status', 'snapshotId', 'permissions')}
    refs = [{k: ref[k] for k in ('track_id', 'segment_id')} for ref in context['selection']['refs']]
    public['selection'] = {'refs': refs, 'current': refs[0] if refs else None}
    public['tracks'] = []
    for track in context['tracks']:
        segments = []
        for cue in track['segments']:
            segment = {k: cue[k] for k in ('id', 'start', 'end', 'text')}
            if 'words' in cue:
                segment['words'] = [{'id': w['id'], 'text': w['text']} for w in cue['words']]
            segments.append(segment)
        public['tracks'].append({'id': track['id'], 'role': track['role'], 'segments': segments})
    public['assets'] = [{'id': a['id'], 'name': a['name']} for a in context['assets']
                        if 'bind_sticker' in public['permissions']]
    if 'palette' in context and 'set_color' in public['permissions']:
        public['palette'] = [{'name': c['name'], 'value': c['value']} for c in context['palette']]
    return {'event': 'task', 'taskId': task['taskId'], 'prompt': task['prompt'], 'context': public}


def _operations(line, task_id):
    try:
        answer = json.loads(line)
    except (TypeError, ValueError, RecursionError):
        raise ListenError('invalid_input') from None
    if not isinstance(answer, dict) or answer.keys() != {'taskId', 'operations'}:
        raise ListenError('invalid_input')
    if answer['taskId'] != task_id:
        raise ListenError('task_mismatch')
    operations = answer['operations']
    if not isinstance(operations, list) or len(operations) > 100:
        raise ListenError('invalid_input')
    return operations


def _receipt_event(task_id, receipt, batch_id):
    if (receipt['status'] not in ('pending', 'applied', 'skipped', 'busy', 'rejected', 'cancelled')
            or not re.fullmatch(r'[A-Za-z0-9_-]{1,128}', receipt['batchId'])
            or (batch_id is not None and receipt['batchId'] != batch_id)):
        raise ListenError('invalid_response')
    results = []
    for row in receipt['results']:
        item = {'id': row['id'], 'status': row['status']}
        if 'reason' in row:
            item['reason'] = row['reason']
        results.append(item)
    return {'event': 'receipt', 'taskId': task_id,
            'result': {'status': receipt['status'], 'batchId': receipt['batchId'], 'results': results}}


def listen(client, stream, timeout, secondary_track_id):
    deadline = time.monotonic() + timeout
    replies, closed = Queue(maxsize=1), Event()
    Thread(target=_read_replies, args=(stream, replies, closed), daemon=True).start()
    seen = set()
    cancelled = set()
    deferred = None
    task_id = None

    def remaining():
        seconds = deadline - time.monotonic()
        if seconds <= 0:
            raise ListenError('timeout')
        return seconds

    def emit(event):
        line = json.dumps(event, ensure_ascii=False)
        if client._credential in line or client._window in line:
            raise ListenError('invalid_response')
        print(line, flush=True)

    def request(command, payload, request_id=None):
        response = client.request(command, payload, request_id, secondary_track_id, timeout=min(8, remaining()))
        if response.get('ok') is not True or not isinstance(response.get('result'), dict):
            raise ListenError('invalid_response')
        result = response['result']
        if result['status'] == 'error':
            if not re.fullmatch(r'[a-z][a-z0-9_]{0,63}', result['reason']):
                raise ListenError('invalid_response')
            emit({'event': 'error', 'taskId': task_id, 'result': {'status': 'error', 'reason': result['reason']}})
            if command == 'editor.propose' and result['reason'] in ('cancelled', 'snapshot_unavailable', 'task_mismatch'):
                return {'status': 'cancelled_task'}
            return None
        return result

    try:
        while True:
            claim_id = secrets.token_urlsafe(24)
            task = request('editor.nextTask', {}, claim_id)
            if task is None:
                return 1
            if task['status'] == 'idle':
                if cancelled and deferred is None:
                    try:
                        late = replies.get_nowait()
                    except Empty:
                        pass
                    else:
                        try:
                            parsed = json.loads(late)
                        except (TypeError, ValueError, RecursionError):
                            parsed = None
                        if not isinstance(parsed, dict) or parsed.get('taskId') not in cancelled:
                            deferred = late
                if closed.is_set() and replies.empty() and deferred is None:
                    return 0
                time.sleep(min(1, remaining()))
                continue
            if task['status'] != 'task':
                raise ListenError('invalid_response')
            event = _task_event(task)
            if event['taskId'] in seen:
                raise ListenError('duplicate_task')
            emit(event)
            task_id = event['taskId']
            seen.add(task_id)
            abandoned = False
            while True:
                if closed.is_set() and replies.empty() and deferred is None:
                    raise ListenError('input_closed')
                try:
                    if deferred is not None:
                        line, deferred = deferred, None
                    else:
                        line = replies.get(timeout=min(2, remaining()))
                    try:
                        candidate = json.loads(line)
                    except (TypeError, ValueError, RecursionError):
                        raise ListenError('invalid_input') from None
                    if isinstance(candidate, dict) and candidate.get('taskId') in cancelled:
                        continue
                    break
                except Empty:
                    if closed.is_set() and replies.empty():
                        raise ListenError('input_closed')
                    # The editor can cancel or revoke while the agent is thinking.
                    current = request('editor.nextTask', {}, claim_id)
                    if current is None:
                        return 1
                    if (current.get('taskId') != task_id
                            or current.get('context', {}).get('snapshotId') != task['context']['snapshotId']):
                        cancelled.add(task_id)
                        task_id = None
                        abandoned = True
                        break
            if abandoned:
                continue
            operations = _operations(line, task_id)
            # Never retry a write, even when its response is lost.
            receipt = request('editor.propose', {'taskId': task_id, 'snapshotId': task['context']['snapshotId'],
                                                 'operations': operations})
            if receipt is not None and receipt['status'] == 'cancelled_task':
                cancelled.add(task_id)
                task_id = None
                continue
            batch_id = None
            while receipt is not None:
                event = _receipt_event(task_id, receipt, batch_id)
                status = receipt['status']
                if batch_id is None or status != 'pending':
                    emit(event)
                if status == 'busy':
                    return 1
                if status != 'pending':
                    break
                batch_id = receipt['batchId']
                time.sleep(min(1, remaining()))
                receipt = request('editor.result', {'batchId': batch_id})
            if receipt is None:
                return 1
            if closed.is_set() and replies.empty():
                return 0
            task_id = None
    except ListenError as exc:
        code = str(exc)
    except HTTPError as exc:
        code = {400: 'invalid_request', 403: 'forbidden', 409: 'busy', 504: 'editor_unavailable'}.get(
            exc.code, 'request_failed')
    except TimeoutError:
        code = 'timeout'
    except BrokenPipeError:
        return 1
    except (URLError, OSError):
        code = 'editor_unavailable'
    except KeyboardInterrupt:
        code = 'interrupted'
    except Exception:
        code = 'invalid_response'
    emit({'event': 'error', 'taskId': task_id, 'clientError': code})
    return 1


def main(argv=()):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--listen', action='store_true', help='Receive tasks and submit their operations')
    parser.add_argument('--secondary-track-id', help='Exact authorized bilingual track ID for --listen')
    parser.add_argument('--timeout', type=int, help='Total listen time in seconds (1-600, default 600)')
    args = parser.parse_args(argv)
    if not args.listen and (args.timeout is not None or args.secondary_track_id is not None):
        parser.error('Listener options require --listen')
    if args.timeout is not None and not 1 <= args.timeout <= 600:
        parser.error('Invalid timeout')
    if args.secondary_track_id is not None and (not args.secondary_track_id.strip() or len(args.secondary_track_id) > 160):
        parser.error('Invalid secondary track ID')
    stream = sys.stdin
    if stream is sys.__stdin__ and isinstance(stream, TextIOWrapper):
        # JSONL stays UTF-8 even when Windows or PYTHONIOENCODING selects a legacy code page.
        if args.listen:
            # Keep the daemon's blocking read independent of Python's stdin shutdown lock.
            stream = open(stream.fileno(), encoding='utf-8', closefd=False)
        else:
            stream.reconfigure(encoding='utf-8')
    if isinstance(sys.stdout, TextIOWrapper):
        sys.stdout.reconfigure(encoding='utf-8')
    try:
        if stream.isatty():
            with warnings.catch_warnings():
                warnings.simplefilter('error', GetPassWarning)
                pairing = getpass('Paste MAWE pairing JSON: ')
        else:
            pairing = stream.readline(8193)
        if len(pairing) > 8192:
            raise ValueError
        client = AgentClient(json.loads(pairing))
    except (ValueError, TypeError, RecursionError, EOFError, OSError, GetPassWarning, KeyboardInterrupt):
        print('Invalid pairing', file=sys.stderr)
        return 2
    if args.listen:
        return listen(client, stream, args.timeout or 600, args.secondary_track_id)
    for line in stream:
        try:
            item = json.loads(line)
            if not isinstance(item, dict) or set(item) - {'command', 'payload', 'requestId', 'secondaryTrackId'}:
                raise ValueError('Invalid request')
            result = client.request(item.get('command'), item.get('payload'), item.get('requestId'), item.get('secondaryTrackId'))
            print(json.dumps(result, ensure_ascii=False), flush=True)
        except Exception:
            # No request content, credentials, URL, or server exception is logged.
            print(json.dumps({'clientError': 'request_failed'}), flush=True)
    return 0


if __name__ == '__main__':
    try:
        raise SystemExit(main(sys.argv[1:]))
    except BrokenPipeError:
        raise SystemExit(1)
