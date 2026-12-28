"""Local-only Jev evaluation page. No config file, no request logs, no redirects."""
import argparse
import base64
import http.client
import json
import math
import re
import secrets
import struct
import time
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1]
ASSETS = {
    'jev-eval/audio.js',
    'jev-eval/index.html', 'jev-eval/style.css', 'jev-eval/cases.js', 'jev-eval/app.js',
    'jev-eval/README.md', 'shared/tool-page.css', 'shared/tool-page.js', 'tool-docs-data.js',
    'shared/markdown.css', 'shared/doc-viewer.css', 'shared/vendor/marked-18.1.3/marked.umd.js',
    'shared/vendor/dompurify-3.4.17/purify.min.js',
}
MIME = {'.css':'text/css', '.js':'text/javascript', '.html':'text/html', '.md':'text/plain'}


def bailian_host(region, workspace):
    zone = {'beijing': 'cn-beijing', 'singapore': 'ap-southeast-1'}.get(region)
    if not workspace and region == 'beijing':
        workspace = 'trial'
    if (not zone or not re.fullmatch(r'[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?', workspace)
            or workspace.startswith('sk-')):
        raise ValueError
    return f'{workspace}.{zone}.maas.aliyuncs.com'


def evaluate(payload, auth, *, bailian=None):
    model = payload['model']
    questions = payload['questions']
    state = payload['state']
    if bailian is None:
        host, route = 'api.typesafe.ai', '/v1/systemone'
        valid = re.fullmatch(r'jev-[A-Za-z0-9._-]{1,80}', model)
    else:
        host, route = bailian_host(*bailian), '/compatible-mode/v1/systemone'
        valid = model == 'decision-model'
    if not valid or not isinstance(state, dict):
        raise ValueError
    (name,) = questions.keys()
    spec = questions[name]
    if not re.fullmatch('[a-z]+', name) or spec['type'] != 'choice' or not isinstance(spec['criteria'], dict):
        raise ValueError
    body = json.dumps({'model':model, 'state':state, 'questions':questions}, ensure_ascii=False).encode()
    conn = http.client.HTTPSConnection(host, timeout=25)
    try:
        conn.request('POST', route, body, {'Authorization':auth, 'Content-Type':'application/json'})
        res = conn.getresponse()
        if res.status != 200:
            return (res.status if 400 <= res.status < 600 else 502), {}
        try:
            data = json.loads(res.read(262144))
            answer = data['answers'][name]
            choice = answer['choice']
            if choice not in spec['criteria']:
                raise ValueError
            conf = answer.get('confidence')
            if type(conf) not in (float, int) or not math.isfinite(conf) or not 0 <= conf <= 1:
                conf = None
            return 200, {'choice':choice, 'confidence':conf}
        except (TypeError, KeyError, ValueError, AttributeError):
            return 502, {}
    finally:
        conn.close()


SPACE = 'funaudiollm-qwen-audio-jev.hf.space'
MODELS = {'Qwen-Audio-3.1-Jev-Tiny': 'decide_tiny', 'Qwen-Audio-3.1-Jev': 'decide'}
DEMO = ROOT / 'jev-eval' / 'demo'


def clips():
    return {path.stem: path for path in DEMO.glob('*.wav')
            if re.fullmatch(r'[a-z]+-\d\d', path.stem) and path.is_file()
            and not path.is_symlink() and 46 < path.stat().st_size < 1_000_000}


class SpaceError(Exception):
    def __init__(self, code=502):
        self.code = code


def space_request(route, body=None, mime='application/json'):
    # Never forward browser headers, local filenames or TypeSafe credentials.
    conn = http.client.HTTPSConnection(SPACE, timeout=65)
    try:
        conn.request('GET' if body is None else 'POST', '/gradio_api/' + route, body,
                     {'Content-Type': mime} if body is not None else {'Accept': 'text/event-stream'})
        res = conn.getresponse()
        if res.status != 200:
            raise SpaceError(res.status if res.status in (401, 403, 429, 503) else 502)
        if body is not None:
            return json.loads(res.read(131072))
        event = ''
        deadline = time.monotonic() + 100
        while time.monotonic() < deadline:
            line = res.readline(262144)
            if not line:
                break
            if line.startswith(b'event:'):
                event = line[6:].strip()
                if event == b'error':
                    raise SpaceError(503)
            elif event == b'complete' and line.startswith(b'data:'):
                return json.loads(line[5:])
        raise SpaceError(503)
    finally:
        conn.close()


def evaluate_audio(payload):
    api = MODELS[payload['model']]
    question = payload['question']
    options = payload['criteria']
    if not isinstance(question, str) or not 1 <= len(question) <= 4096:
        raise ValueError
    if (not isinstance(options, dict) or not 2 <= len(options) <= 16
            or any(not re.fullmatch('[a-z]+', name) or not isinstance(desc, str)
                   or not 1 <= len(desc) <= 512 or len(desc.splitlines()) != 1 for name, desc in options.items())):
        raise ValueError
    wav = base64.b64decode(payload['audio'], validate=True)
    # Only canonical 16 kHz mono PCM from the browser. No tags or trailing metadata.
    if not 46 <= len(wav) <= 960044 or len(wav) % 2:
        raise ValueError
    header = struct.pack('<4sI8sIHHIIHH4sI', b'RIFF', len(wav)-8, b'WAVEfmt ', 16,
                         1, 1, 16000, 32000, 2, 16, b'data', len(wav)-44)
    if wav[:44] != header:
        raise ValueError
    boundary = 'jev' + secrets.token_hex(16)
    upload = (f'--{boundary}\r\nContent-Disposition: form-data; name="files"; filename="clip.wav"\r\n'
              'Content-Type: audio/wav\r\n\r\n').encode() + wav + f'\r\n--{boundary}--\r\n'.encode()
    try:
        paths = space_request('upload', upload, 'multipart/form-data; boundary=' + boundary)
        if not isinstance(paths, list) or len(paths) != 1 or not isinstance(paths[0], str) or not paths[0]:
            raise SpaceError
        audio = {'path': paths[0], 'orig_name': 'clip.wav', 'meta': {'_type': 'gradio.FileData'}}
        choices = '\n'.join(f'{name}={desc}' for name, desc in options.items())
        data = ['choice', question, audio, choices, '', 'auto', '', '', None]
        route = 'call/' + api
        ticket = space_request(route, json.dumps({'data': data}).encode())
        if not re.fullmatch(r'[a-zA-Z0-9_-]{1,128}', ticket['event_id']):
            raise SpaceError
        result = space_request(route + '/' + ticket['event_id'])[0]
        probs = {item['label']: item['confidence'] for item in result['confidences']}
        if (set(probs) != set(options) or any(type(v) not in (int, float) or not 0 <= v <= 1
                                              for v in probs.values())):
            raise SpaceError
        top = max(probs, key=probs.get)
        return 200, {'choice': top, 'confidence': probs[top], 'probabilities': probs}
    except SpaceError as exc:
        return exc.code, {}
    except (ValueError, TypeError, KeyError, IndexError, AttributeError):
        return 502, {}


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def send_data(self, status, data=b'', mime='application/json'):
        self.send_response(status)
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Content-Type', mime if mime == 'audio/wav' else mime + '; charset=utf-8')
        self.send_header('Content-Length', str(len(data)))
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Referrer-Policy', 'no-referrer')
        self.send_header('Content-Security-Policy', "default-src 'self'; media-src 'self' blob:; object-src 'none'; frame-ancestors 'none'; form-action 'none'; base-uri 'self'")
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        asset = urlsplit(self.path).path.removeprefix('/')
        if self.headers.get('Host') != self.server.host:
            return self.send_data(404)
        if asset.startswith('demo/'):
            path = clips().get(asset[5:])
            return self.send_data(200, path.read_bytes(), 'audio/wav') if path else self.send_data(404)
        if asset not in ASSETS:
            return self.send_data(404)
        path = ROOT / asset
        data = path.read_bytes()
        if asset == 'jev-eval/index.html':
            names = ','.join(clips())
            data = data.replace(b'<html ', f'<html data-jev-service="true" data-bailian="true" data-clips="{names}" '.encode(), 1)
        self.send_data(200, data, MIME[path.suffix])

    def do_POST(self):
        if (self.headers.get('Host') != self.server.host
                or self.path not in ('/api/systemone', '/api/audio-jev', '/api/bailian')
                or self.headers.get('Origin') != 'http://' + self.server.host):
            return self.send_data(403)
        auth = self.headers.get('Authorization', '')
        audio = self.path == '/api/audio-jev'
        if audio and auth:
            return self.send_data(400)
        if not audio and not re.fullmatch(r'Bearer [!-~]{1,1024}', auth):
            return self.send_data(401)
        try:
            size = int(self.headers.get('Content-Length', '0'))
            if not 0 < size <= (1350000 if audio else 16384) or self.headers.get_content_type() != 'application/json':
                return self.send_data(400)
            payload = json.loads(self.rfile.read(size))
            if audio:
                code, result = evaluate_audio(payload)
            elif self.path == '/api/bailian':
                config = (self.headers.get('X-Bailian-Region'), self.headers.get('X-Bailian-Workspace', ''))
                code, result = evaluate(payload, auth, bailian=config)
            else:
                code, result = evaluate(payload, auth)
        except (ValueError, TypeError, KeyError, AttributeError):
            return self.send_data(400)
        except (OSError, http.client.HTTPException):
            return self.send_data(503)
        self.send_data(code, json.dumps(result).encode())


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--no-browser', action='store_true')
    parser.add_argument('--port', type=int, default=18761)
    args = parser.parse_args()
    with ThreadingHTTPServer(('127.0.0.1', args.port), Handler) as server:
        server.host = f'127.0.0.1:{server.server_port}'
        url = 'http://' + server.host + '/jev-eval/index.html'
        print('Jev / MAW    ' + url + '    Ctrl+C to stop', flush=True)
        if not args.no_browser:
            webbrowser.open(url)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
