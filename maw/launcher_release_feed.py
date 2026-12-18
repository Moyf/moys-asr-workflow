"""Read public MAW update metadata for Launcher hosts that load a local page."""

from __future__ import annotations

import http.client
import json
import re
from urllib.request import HTTPRedirectHandler, Request, build_opener
from urllib.error import HTTPError


_RELEASES = "https://moyf.github.io/moys-asr-workflow/releases/"
_VERSION = r"(?:0|[1-9][0-9]{0,5})(?:\.(?:0|[1-9][0-9]{0,5})){2}"
_GITHUB_LIST = "https://api.github.com/repos/Moyf/moys-asr-workflow/releases?per_page=100&page="
_ALLOWED_URL = re.compile(
    rf"(?:{re.escape(_RELEASES)}(?:index\.json|{_VERSION}/notes\.json)|"
    rf"{re.escape(_GITHUB_LIST)}(?:[1-9]|10))"
)
_MAX_BYTES = 2 * 1024 * 1024


class _NoRedirects(HTTPRedirectHandler):
    def redirect_request(self, *args: object, **kwargs: object) -> None:
        return None


def fetch_release_json(url: object) -> dict[str, object]:
    if not isinstance(url, str) or _ALLOWED_URL.fullmatch(url) is None:
        return {"ok": False}
    try:
        request = Request(url, headers={"Accept": "application/json", "User-Agent": "MAW-Launcher"})
        with build_opener(_NoRedirects()).open(request, timeout=6) as response:
            body = response.read(_MAX_BYTES + 1)
            if len(body) > _MAX_BYTES:
                return {"ok": False}
            data: object = json.loads(body)
            if not isinstance(data, (dict, list)):
                return {"ok": False}
            more = url.startswith(_GITHUB_LIST) and bool(
                re.search(r';\s*rel="next"(?:\s*[,;]|\s*$)', response.headers.get("Link", ""))
            )
            return {"ok": True, "data": data, "next": more}
    except HTTPError as error:
        if url.startswith(_GITHUB_LIST) and error.code in (403, 429) and error.headers and error.headers.get("X-RateLimit-Remaining") == "0":
            return {"ok": False, "code": "github_rate_limit"}
        return {"ok": False, "code": "github_unavailable" if url.startswith(_GITHUB_LIST) else "pages_unavailable"}
    except (OSError, ValueError, RecursionError, http.client.HTTPException):
        return {"ok": False}
