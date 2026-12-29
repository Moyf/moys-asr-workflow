from concurrent.futures import ThreadPoolExecutor
from http.client import HTTPMessage
from http import HTTPStatus
from io import BytesIO
import json
from threading import Event
from time import monotonic, sleep
from types import SimpleNamespace
import unittest
from unittest.mock import Mock

from maw.editor_agent_bridge import (
    MAX_WINDOWS, MCP_BEARER, MCP_LINK_SECONDS, PAIRING_SECONDS, WINDOW_SECONDS,
    BridgeError, EditorAgentBridge, validate_reply,
)
from tests.test_local_editor_server import server_editor


def probe(count, *, track_id="main", role="main"):
    return {"tracks": [{"id": track_id, "role": role, "selectionCount": count}]}


class EditorAgentBridgeHeaderTests(unittest.TestCase):
    def test_mcp_only_uses_an_enabled_loopback_agent_channel(self):
        ticket = MCP_BEARER + "T" * 43
        for enabled, headers, expected in (
            (True, {}, 200), (False, {}, 403),
            (True, {"Origin": "http://127.0.0.1:8123"}, 403),
            (True, {"Sec-Fetch-Site": "same-origin"}, 403),
            (True, {"Host": "localhost:8123"}, 403),
            (True, {"Authorization": "Bearer maw-agent-" + "X" * 43}, 403),
            (True, {"Transfer-Encoding": "chunked"}, 400),
        ):
            with self.subTest(headers=list(headers), enabled=enabled):
                handler = object.__new__(server_editor.EditorRequestHandler)
                handler.server = SimpleNamespace(server_address=("127.0.0.1", 8123),
                    agent_bridge=EditorAgentBridge("A" * 43 if enabled else ""))
                handler.path = "/api/agent-bridge/agent/connect-mcp"
                handler.client_address = ("127.0.0.1", 12345)
                handler.connection = Mock()
                handler.send_json = Mock()
                handler.rfile = BytesIO(b"{}")
                handler.headers = HTTPMessage()
                for key, value in {"Host": "127.0.0.1:8123", "Authorization": "Bearer " + ticket,
                                   "Content-Type": "application/json", "Content-Length": "2", **headers}.items():
                    handler.headers[key] = value
                handler.do_POST()
                status, body = handler.send_json.call_args.args
                self.assertEqual(status, expected)
                self.assertNotIn(ticket, str(body))
                if expected == 200:
                    self.assertEqual(set(body), {"status", "code", "expiresIn"})

    def test_register_keeps_host_and_origin_exact_except_for_the_default_http_port(self):
        for port, host, origin, expected in (
            (80, "127.0.0.1", "http://127.0.0.1", 200),
            (80, "127.0.0.1:80", "http://127.0.0.1:80", 200),
            (80, "127.0.0.1:80", "http://127.0.0.1", 200),
            (80, "localhost", "http://localhost", 403),
            (80, "127.0.0.1", "http://127.0.0.1:81", 403),
            (80, "127.0.0.1", "https://127.0.0.1", 403),
            (8123, "127.0.0.1:8123", "http://127.0.0.1:8123", 200),
            (8123, "127.0.0.1", "http://127.0.0.1:8123", 403),
            (8123, "127.0.0.1:8123", "http://127.0.0.1", 403),
        ):
            with self.subTest(port=port, host=host, origin=origin):
                approval = "A" * 43
                body = json.dumps({"approval": approval}).encode()
                handler = object.__new__(server_editor.EditorRequestHandler)
                handler.server = SimpleNamespace(
                    server_address=("127.0.0.1", port), agent_bridge=EditorAgentBridge(approval),
                    request_token="test-page",
                )
                handler.path = "/api/agent-bridge/editor/register"
                handler.client_address = ("127.0.0.1", 12345)
                handler.connection = Mock()
                handler.send_json = Mock()
                handler.rfile = BytesIO(body)
                handler.headers = HTTPMessage()
                handler.headers["Host"] = host
                handler.headers["Origin"] = origin
                handler.headers["X-MAW-Request-Token"] = "test-page"
                handler.headers["Content-Type"] = "application/json"
                handler.headers["Content-Length"] = str(len(body))
                handler.do_POST()
                self.assertEqual(handler.send_json.call_args.args[0], expected)


class EditorAgentBridgeTests(unittest.TestCase):
    def setUp(self):
        start = monotonic()
        self.offset = 0
        self.clock = lambda: monotonic() - start + self.offset
        self.approval = "A" * 43
        self.bridge = EditorAgentBridge(self.approval, clock=self.clock)
        self.target = self.register_window()
        self.grant = self.editor("pair")["credential"]

    def register_window(self):
        return self.bridge.register({"approval": self.approval})

    def editor(self, action, **payload):
        return self.bridge.editor(action, {**self.target, **payload})

    def request(self, credential=None, send_result=lambda result: result, **payload):
        return self.bridge.request(credential or self.grant, {
            "windowId": self.target["windowId"], "requestId": "same-request", "command": "editor.probe", **payload,
        }, send_result)

    def wait_delivery(self, target=None):
        deadline = monotonic() + 2
        while monotonic() < deadline:
            delivery = self.bridge.editor("poll", target or self.target)["delivery"]
            if delivery:
                return delivery["id"]
            sleep(0.005)
        self.fail("The editor did not receive a pending command")

    def assert_status(self, status, call, *args, **kwargs):
        with self.assertRaises(BridgeError) as received:
            call(*args, **kwargs)
        self.assertEqual(received.exception.status, status)

    def test_scope_and_approval_are_separate_from_window_secret(self):
        other = self.register_window()
        self.assert_status(HTTPStatus.FORBIDDEN, self.request, windowId=other["windowId"])
        self.assert_status(HTTPStatus.FORBIDDEN, self.request, credential=self.target["windowSecret"])
        self.assert_status(HTTPStatus.FORBIDDEN, self.request, command="editor.setText")
        self.assert_status(HTTPStatus.FORBIDDEN, self.bridge.register, {"approval": self.target["windowSecret"]})
        self.assert_status(HTTPStatus.FORBIDDEN, self.bridge.editor, "poll", other)
        self.assert_status(HTTPStatus.FORBIDDEN, self.editor, "poll", windowSecret=self.grant)

    def test_mcp_link_is_single_use_bound_to_the_approved_window_and_four_commands(self):
        ticket, other = (MCP_BEARER + c * 43 for c in "XY")
        self.assert_status(400, self.bridge.connect_mcp, ticket, {"clientName": "fake\nconnected"})
        link = self.bridge.connect_mcp(ticket, {"clientName": "Chat 桌面客户端"})
        self.assertEqual(self.bridge.connect_mcp(ticket, {})["code"], link["code"])
        self.assert_status(403, self.request, ticket, command="editor.context", payload={})
        self.assert_status(403, self.editor, "link-mcp", windowSecret=self.grant, code=link["code"])
        self.assert_status(400, self.editor, "link-mcp", code=link["code"], permissions=["replace_text"])
        self.assertEqual(self.editor("link-mcp", code=link["code"]), {"ok": True, "clientName": "Chat 桌面客户端"})
        self.assertEqual(self.bridge.connect_mcp(ticket, {}),
                         {"status": "connected", "windowId": self.target["windowId"]})
        other_code = self.bridge.connect_mcp(other, {})["code"]
        self.assert_status(403, self.editor, "link-mcp", code=other_code)
        self.assert_status(403, self.request, other, command="editor.context", payload={})
        self.assert_status(403, self.request, link["code"], command="editor.context", payload={})
        other_window = self.register_window()
        self.bridge.editor("pair", other_window)
        self.assert_status(403, self.bridge.editor, "link-mcp", {**other_window, "code": link["code"]})
        self.assert_status(403, self.request, ticket, command="editor.context", payload={}, windowId=other_window["windowId"])
        self.assert_status(403, self.request, ticket, command="editor.context", payload={}, secondaryTrackId="fr")
        self.assert_status(403, self.request, ticket, command="editor.snapshot")
        self.assert_status(403, self.request, ticket, command="editor.notify", payload={"text": "hi"})
        self.editor("close")
        self.assert_status(403, self.request, ticket, command="editor.context", payload={})
        self.assertEqual(self.bridge.connect_mcp(ticket, {})["status"], "pairing_required")

    def test_mcp_link_timeout_capacity_and_revocation_cannot_enable_access(self):
        def client(i):
            return MCP_BEARER + str(i).zfill(43)

        pending = [self.bridge.connect_mcp(client(i), {}) for i in range(MAX_WINDOWS)]
        self.assert_status(503, self.bridge.connect_mcp, client(MAX_WINDOWS), {})
        self.offset += MCP_LINK_SECONDS
        self.target = self.register_window()
        self.assert_status(403, self.editor, "link-mcp", code=pending[0]["code"])
        self.editor("pair")
        self.assert_status(403, self.editor, "link-mcp", code=pending[0]["code"])
        link = self.bridge.connect_mcp(client(0), {})
        self.editor("link-mcp", code=link["code"])
        self.offset += WINDOW_SECONDS
        self.assert_status(403, self.request, client(0), command="editor.context", payload={})
        pending = self.bridge.connect_mcp(client(1), {})
        self.bridge.revoke_all()
        self.target = self.register_window()
        self.editor("pair")
        self.assert_status(403, self.editor, "link-mcp", code=pending["code"])

    def test_repair_requires_a_new_window_and_late_reply_cannot_satisfy_it(self):
        with ThreadPoolExecutor(max_workers=1) as executor:
            first = executor.submit(self.request)
            old_id = self.wait_delivery()
            self.assert_status(HTTPStatus.CONFLICT, self.request)
            self.assert_status(HTTPStatus.FORBIDDEN, self.editor, "pair")
            self.editor("close")
            self.assertEqual(self.editor("close"), {"ok": True})
            self.assert_status(HTTPStatus.FORBIDDEN, first.result, timeout=2)
            self.assert_status(HTTPStatus.FORBIDDEN, self.request)
            self.target = self.register_window()
            self.grant = self.editor("pair")["credential"]
            next_request = executor.submit(self.request)
            new_id = self.wait_delivery()
            self.assertNotEqual(old_id, new_id)
            self.assert_status(HTTPStatus.CONFLICT, self.editor, "reply", deliveryId=old_id,
                               result=probe(99))
            self.editor("reply", deliveryId=new_id, result=probe(2))
            self.editor("commit", deliveryId=new_id)
            self.assertEqual(next_request.result(timeout=2), {
                "ok": True, "windowId": self.target["windowId"], "requestId": "same-request",
                "deliveryId": new_id, "command": "editor.probe", "result": {"selectionCount": 2},
            })

    def test_expiry_denies_access_to_a_connected_window_and_late_reply(self):
        self.target = self.register_window()
        self.grant = self.editor("pair", includeSecondary=True)["credential"]
        # Keep the editor live throughout, so expiry is testing the grant.
        for _ in range(PAIRING_SECONDS // (WINDOW_SECONDS - 1)):
            self.offset += WINDOW_SECONDS - 1
            self.editor("poll")
        self.offset = PAIRING_SECONDS - 2
        other = self.register_window()
        self.editor("poll")
        with ThreadPoolExecutor(max_workers=1) as executor:
            pending = executor.submit(self.request, secondaryTrackId="fr")
            delivery_id = self.wait_delivery()
            self.offset = PAIRING_SECONDS + 1
            self.assert_status(HTTPStatus.FORBIDDEN, self.editor, "reply", deliveryId=delivery_id,
                               result=probe(0, track_id="fr", role="secondary"))
            self.assert_status(HTTPStatus.FORBIDDEN, self.request, secondaryTrackId="fr")
            self.bridge.editor("close", other)
            self.assert_status(HTTPStatus.FORBIDDEN, pending.result, timeout=2)

    def test_revoke_discards_staged_result_and_close_waits_for_an_existing_http_handoff(self):
        with ThreadPoolExecutor(max_workers=2) as executor:
            staged = executor.submit(self.request)
            delivery_id = self.wait_delivery()
            self.editor("reply", deliveryId=delivery_id, result=probe(1))
            self.assertFalse(staged.done())
            self.editor("close")
            self.assert_status(HTTPStatus.FORBIDDEN, self.editor, "commit", deliveryId=delivery_id)
            self.assert_status(HTTPStatus.FORBIDDEN, staged.result, timeout=2)

            self.target = self.register_window()
            self.grant = self.editor("pair")["credential"]
            started, finish = Event(), Event()

            def send_result(receipt):
                started.set()
                self.assertTrue(finish.wait(2))
                return receipt

            handoff = executor.submit(self.request, send_result=send_result)
            delivery_id = self.wait_delivery()
            self.editor("reply", deliveryId=delivery_id, result=probe(1))
            self.editor("commit", deliveryId=delivery_id)
            self.assertTrue(started.wait(2))
            close = executor.submit(self.editor, "close")
            try:
                other = self.register_window()
                self.assertTrue(self.bridge.editor("pair", other)["expiresIn"])
                self.assertFalse(close.done())
            finally:
                finish.set()
            self.assertTrue(handoff.result(timeout=2)["ok"])
            self.assertTrue(close.result(timeout=2)["ok"])
            self.assert_status(HTTPStatus.FORBIDDEN, self.request)

    def test_expired_window_with_a_writer_is_only_retained_for_close(self):
        started, finish = Event(), Event()

        def stalled_writer(receipt):
            started.set()
            self.assertTrue(finish.wait(4))
            return receipt

        with ThreadPoolExecutor(max_workers=3) as executor:
            handoff = executor.submit(self.request, send_result=stalled_writer)
            delivery_id = self.wait_delivery()
            envelope = {"deliveryId": delivery_id}
            self.editor("reply", **envelope, result=probe(1))
            self.editor("commit", **envelope)
            self.assertTrue(started.wait(2))
            try:
                self.offset += WINDOW_SECONDS + 1
                self.assert_status(HTTPStatus.FORBIDDEN, self.editor, "poll")
                self.assert_status(HTTPStatus.FORBIDDEN, self.editor, "pair", includeSecondary=True)
                self.assert_status(HTTPStatus.FORBIDDEN, self.editor, "reply", **envelope, result=probe(0))
                self.assert_status(HTTPStatus.FORBIDDEN, self.editor, "commit", **envelope)
                self.assert_status(HTTPStatus.FORBIDDEN, self.request)
                close = executor.submit(self.editor, "close")
                with self.bridge._changed:
                    self.assertTrue(self.bridge._changed.wait_for(
                        lambda: self.bridge._windows[self.target["windowId"]].closed, timeout=1))
                other = self.register_window()
                credential = self.bridge.editor("pair", other)["credential"]
                pending = executor.submit(self.request, credential=credential, windowId=other["windowId"])
                second = {**other, "deliveryId": self.wait_delivery(other)}
                self.bridge.editor("reply", {**second, "result": probe(0)})
                self.bridge.editor("commit", second)
                self.assertTrue(pending.result(timeout=2)["ok"])
                self.assertFalse(close.done())
            finally:
                finish.set()
            self.assertTrue(handoff.result(timeout=2)["ok"])
            self.assertEqual(close.result(timeout=2), {"ok": True})
            self.assert_status(HTTPStatus.FORBIDDEN, self.editor, "poll")
            self.assert_status(HTTPStatus.FORBIDDEN, self.request)

    def test_unapproved_windows_cannot_claim_capacity_and_non_paired_registrations_cannot_renew(self):
        for _ in range(MAX_WINDOWS):
            self.assert_status(HTTPStatus.FORBIDDEN, self.bridge.register, {"approval": "wrong"})
        slots = [self.register_window() for _ in range(MAX_WINDOWS - 1)]
        self.assert_status(HTTPStatus.SERVICE_UNAVAILABLE, self.register_window)
        self.assert_status(HTTPStatus.FORBIDDEN, self.bridge.editor, "poll", slots[0])
        self.offset += WINDOW_SECONDS
        self.register_window()

    def test_dead_window_may_not_resume_polling_or_reuse_credentials(self):
        self.offset += WINDOW_SECONDS
        self.assert_status(HTTPStatus.FORBIDDEN, self.editor, "poll")
        self.assert_status(HTTPStatus.FORBIDDEN, self.request)

    def test_snapshot_validation_excludes_extra_fields_and_unresolved_refs(self):
        cue = {"id": "cue", "start": 0, "end": 100, "text": "synthetic"}
        ref = {"track_id": "main", "segment_id": "cue"}
        snapshot = {
            "tracks": [{"id": "main", "role": "main", "segments": [cue]}],
            "selection": {"refs": [ref], "current": ref},
        }
        self.assertEqual(validate_reply("editor.snapshot", snapshot), {"ok": True, "result": snapshot})
        cue["media_path"] = "not permitted"
        self.assert_status(HTTPStatus.BAD_REQUEST, validate_reply, "editor.snapshot", snapshot)
        del cue["media_path"]
        ref["track_id"] = "wrong-track"
        self.assert_status(HTTPStatus.BAD_REQUEST, validate_reply, "editor.snapshot", snapshot)

    def test_secondary_request_and_replies_require_the_grant_and_exact_track(self):
        for track_id in ("fr", "unknown"):
            self.assert_status(HTTPStatus.FORBIDDEN, self.request, secondaryTrackId=track_id)
        opted_in = self.register_window()
        self.assert_status(HTTPStatus.BAD_REQUEST, self.bridge.editor, "pair", {**opted_in, "includeSecondary": "yes"})
        grant = self.bridge.editor("pair", {**opted_in, "includeSecondary": True})["credential"]
        self.assert_status(HTTPStatus.BAD_REQUEST, self.request, credential=grant,
                           windowId=opted_in["windowId"], secondaryTrackId=None)
        secondary_probe = probe(3, track_id="fr", role="secondary")
        self.assert_status(HTTPStatus.BAD_REQUEST, validate_reply, "editor.probe", secondary_probe)
        self.assert_status(HTTPStatus.BAD_REQUEST, validate_reply, "editor.probe", secondary_probe, "it")
        self.assertEqual(validate_reply("editor.probe", secondary_probe, "fr"),
                         {"ok": True, "result": {"selectionCount": 3}})
        snapshot = {
            "tracks": [{"id": "fr", "role": "secondary",
                        "segments": [{"id": "private", "start": 0, "end": 100, "text": "synthetic"}]}],
            "selection": {"refs": [{"track_id": "fr", "segment_id": "private"}],
                          "current": {"track_id": "fr", "segment_id": "private"}},
        }
        self.assert_status(HTTPStatus.BAD_REQUEST, validate_reply, "editor.snapshot", snapshot)
        self.assert_status(HTTPStatus.BAD_REQUEST, validate_reply, "editor.snapshot", snapshot, "it")
        self.assertTrue(validate_reply("editor.snapshot", snapshot, "fr")["ok"])

    def test_snapshot_representative_must_be_derived_from_the_returned_refs(self):
        first = {"track_id": "main", "segment_id": "cue-1"}
        second = {"track_id": "main", "segment_id": "cue-2"}
        snapshot = {
            "tracks": [{"id": "main", "role": "main", "segments": [
                {"id": "cue-1", "start": 0, "end": 100, "text": "synthetic first"},
                {"id": "cue-2", "start": 100, "end": 200, "text": "synthetic second"},
            ]}],
            "selection": {"refs": [first, second], "current": first},
        }
        self.assertTrue(validate_reply("editor.snapshot", snapshot)["ok"])
        for current in (None, second, {**first, "track_id": "hidden"}):
            snapshot["selection"]["current"] = current
            self.assert_status(HTTPStatus.BAD_REQUEST, validate_reply, "editor.snapshot", snapshot)
        snapshot["selection"] = {"refs": [], "current": None}
        self.assertTrue(validate_reply("editor.snapshot", snapshot)["ok"])
