from __future__ import annotations

import unittest
from unittest import mock
from urllib.error import HTTPError

from maw import launcher_release_feed as feed


class LauncherReleaseFeedTests(unittest.TestCase):
    def test_uses_only_known_release_metadata_endpoints(self) -> None:
        for url in (
            "http://127.0.0.1:8000/",
            "https://moyf.github.io.evil.example/moys-asr-workflow/releases/index.json",
            "https://moyf.github.io/moys-asr-workflow/releases/index.json?token=bad",
            "https://moyf.github.io/moys-asr-workflow/releases/../notes.json",
            "https://api.github.com/repos/Other/repo/releases?per_page=100&page=1",
            "https://api.github.com/repos/Moyf/moys-asr-workflow/releases?per_page=100&page=11",
            None,
        ):
            with self.subTest(url=url), mock.patch.object(feed, "build_opener") as opener:
                self.assertEqual(feed.fetch_release_json(url), {"ok": False})
                opener.assert_not_called()

    def test_reads_bounded_json_and_only_returns_pagination_as_a_boolean(self) -> None:
        url = "https://api.github.com/repos/Moyf/moys-asr-workflow/releases?per_page=100&page=1"
        with mock.patch.object(feed, "build_opener") as opener:
            open_request = opener.return_value.open
            response = open_request.return_value.__enter__.return_value
            response.headers = {"Link": '<https://external.example/data>; rel="next"'}
            response.read.return_value = b'[{"tag_name":"v1.14.0-beta.1"}]'
            self.assertEqual(feed.fetch_release_json(url), {
                "ok": True, "data": [{"tag_name": "v1.14.0-beta.1"}], "next": True,
            })
            args, kwargs = open_request.call_args
            self.assertEqual(args[0].full_url, url)
            self.assertEqual(kwargs, {"timeout": 6})
            response.read.assert_called_once_with(feed._MAX_BYTES + 1)
            self.assertIsNone(opener.call_args.args[0].redirect_request())

    def test_unavailable_or_unexpected_responses_are_not_success(self) -> None:
        url = "https://moyf.github.io/moys-asr-workflow/releases/1.13.0/notes.json"
        with mock.patch.object(feed, "build_opener") as opener:
            open_request = opener.return_value.open
            response = open_request.return_value.__enter__.return_value
            for body in (b"oops", b"false", b" " * (feed._MAX_BYTES + 1)):
                with self.subTest(size=len(body)):
                    response.read.return_value = body
                    self.assertEqual(feed.fetch_release_json(url), {"ok": False})
            open_request.side_effect = HTTPError(url, 302, "Found", None, None)
            self.assertEqual(feed.fetch_release_json(url), {"ok": False, "code": "pages_unavailable"})

    def test_github_rate_limit_requires_explicit_header(self) -> None:
        url = feed._GITHUB_LIST + "1"
        with mock.patch.object(feed, "build_opener") as opener:
            for headers, code in (({"X-RateLimit-Remaining": "0"}, "github_rate_limit"),
                                  ({"X-RateLimit-Remaining": "2"}, "github_unavailable")):
                opener.return_value.open.side_effect = HTTPError(url, 403, "Forbidden", headers, None)
                self.assertEqual(feed.fetch_release_json(url), {"ok": False, "code": code})
