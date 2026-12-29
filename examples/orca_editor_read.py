"""Read a live MAW editor from an Orca terminal using a temporary pairing.

Developer preview (2.0dev): launch the Editor Server with
MAW_EDITOR_AGENT_APPROVAL set in the server process environment to a fresh
random base64url string of 32–128 characters (e.g. secrets.token_urlsafe(32)).
Open the server's 127.0.0.1 URL in the shared editor. In that window's command
palette, choose “外部 Agent 连接与配对” and enter the local approval code.
For a read-only credential, leave every write and notification permission
unchecked. Choose “当前授权轨道的全部字幕” for the default full-track read
or select cues before pairing and choose “仅限当前选中的字幕（授权时固定）”.
The latter fixes the allowed cue IDs at authorization, even if you change
the selection later. Click “授权此窗口” and check the scope and permissions.

Give the resulting pairing JSON to the trusted Orca client through stdin,
or paste it at the hidden prompt:
    python examples/orca_editor_read.py editor.probe --request-id orca-probe
    python examples/orca_editor_read.py editor.snapshot --request-id orca-read
    python examples/orca_editor_read.py editor.snapshot --secondary-track-id fr

The approval code stays with the operator. Pairing JSON is a different,
read-only credential: it applies to that window and project session for up
to 10 minutes. Canceling Open Project before choosing a file keeps access.
Once a project load begins (even if canceled or unsuccessful), or when the
window reloads or closes, it stops replying and requests revocation. The
server rejects the old grant once revocation takes effect or the lease
expires. Snapshots, CueRefs, and probe counts cover only main and overlay by
default. To include a bilingual track
(secondary), the user must opt in at pairing and the client must specify
its exact ID in each request, including when the track is hidden or disabled.
Requesting a secondary track without permission is forbidden regardless of
whether the ID exists; with permission, an unmatched ID adds no track.
Snapshot selection.current is the first CueRef in the returned selection
order, or null if none is returned. It represents only this read scope
and does not report the editor's global focus.

The same-origin MAWE page, authenticated with its separate editor
credentials, owns the live model including unsaved edits and track roles.
The relay validates the declared projection against the request and grant.
It does not independently verify live roles from disk or from the server's
saved project view.
Text still inside an unapplied editor draft is outside the snapshot.

While revocation is unconfirmed, a request already sent can still be
processed. Five seconds is the server's wait for valid delivery confirmation,
not an end-to-end limit. Revocation confirmation waits for the server to
finish writing or fail; the client may still be reading. Data already handed
to the transport cannot be recalled.

Transport: POST JSON directly to the exact 127.0.0.1 authority with the Bearer
credential, without Origin, Sec-Fetch-* headers, proxies, or redirects.
An omitted port means HTTP port 80; other ports must be explicit. Use
this Python client or node:http; Node's built-in fetch sends Sec-Fetch-Mode
and is rejected, like browser requests. Keep pairing JSON out of arguments
and logs.
"""

import argparse
from getpass import getpass
import json
import re
import sys
from urllib.error import HTTPError, URLError
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener
from uuid import uuid4


class LocalOnly(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("command", choices=("editor.snapshot", "editor.probe"))
    parser.add_argument("--request-id", default=None)
    parser.add_argument("--secondary-track-id", help="Exact bilingual track ID; requires opt-in at pairing")
    args = parser.parse_args()
    request_id = args.request_id or uuid4().hex
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", request_id):
        parser.error("Invalid request ID.")
    secondary_track_id = args.secondary_track_id
    if secondary_track_id is not None and (not secondary_track_id.strip() or len(secondary_track_id) > 160):
        parser.error("Invalid secondary track ID.")
    try:
        pairing = json.loads(getpass("Paste MAW pairing JSON: ") if sys.stdin.isatty() else sys.stdin.read(2048))
        server, window_id, credential = (pairing[name] for name in ("server", "windowId", "credential"))
        authority = re.fullmatch(r"http://127\.0\.0\.1(?::([0-9]{1,5}))?", server)
        if not (authority and 0 < int(authority[1] or "80") <= 65535
                and re.fullmatch(r"[A-Za-z0-9_-]{32}", window_id)
                and re.fullmatch(r"maw-agent-[A-Za-z0-9_-]{43}", credential)):
            raise ValueError()
    except (ValueError, KeyError, TypeError, EOFError):
        print("Invalid MAW pairing.", file=sys.stderr)
        return 2
    correlation = {"windowId": window_id, "requestId": request_id, "command": args.command}
    body = dict(correlation)
    if secondary_track_id is not None:
        body["secondaryTrackId"] = secondary_track_id
    request = Request(server + "/api/agent-bridge/agent/request", json.dumps(body, ensure_ascii=False).encode("utf-8"), {
        "Content-Type": "application/json", "Authorization": f"Bearer {credential}",
    })
    try:
        with build_opener(ProxyHandler({}), LocalOnly()).open(request, timeout=8) as response:
            result = json.load(response)
        if not isinstance(result, dict) or any(result.get(key) != value for key, value in correlation.items()):
            raise ValueError()
    except HTTPError as error:
        print(f"MAW refused request {request_id} (HTTP {error.code}).", file=sys.stderr)
        return 1
    except (URLError, OSError, ValueError):
        print(f"MAW did not return a receipt for {request_id}.", file=sys.stderr)
        return 1
    print(json.dumps(result))
    return 0 if result.get("ok") else 1


if __name__ == "__main__":
    raise SystemExit(main())
