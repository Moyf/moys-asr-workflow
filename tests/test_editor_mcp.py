"""The stdio contract runs without installing an SDK, a GUI or a model."""

from concurrent.futures import ThreadPoolExecutor
from contextlib import redirect_stderr
from io import BytesIO, StringIO
import json
from threading import Event
import unittest
from unittest.mock import patch

from maw import cli
from maw.editor_agent_bridge import MAX_REPLY_BYTES, MCP_TOOLS
from maw.editor_mcp import EditorMcp
from maw.mcp_stdio import LEGACY, META, MODERN, _Server, serve


def rpc(method, ident=1, **params):
    request = {"jsonrpc": "2.0", "method": method, "params": params}
    if ident is not None:
        request["id"] = ident
    return request


def modern(method, ident=1, version=MODERN, **params):
    return rpc(method, ident, _meta={META + "protocolVersion": version, META + "clientCapabilities": {}}, **params)


def handshake(version=LEGACY[0]):
    return (rpc("initialize", protocolVersion=version, clientInfo={"name": "test", "version": "1"}, capabilities={}),
            rpc("notifications/initialized", None))


def exchange(*messages):
    incoming = b"".join((m if isinstance(m, bytes) else json.dumps(m).encode()) + b"\n" for m in messages)
    output = BytesIO()
    assert serve(8350, BytesIO(incoming), output) == 0
    return [json.loads(line) for line in output.getvalue().splitlines()]


class StdioTests(unittest.TestCase):
    def test_cli_accepts_only_mcp_and_one_port(self):
        self.assertIn("--mcp", cli.build_parser().format_help())
        with (patch("maw.mcp_stdio.serve", return_value=0) as run, redirect_stderr(StringIO()),
              patch("sys.stdin") as source, patch("sys.stdout") as output):
            for args in (["--mcp", "-i", "song.wav"], ["--mcp", "--server"], ["--mcp", "project.mosp"],
                         ["--mcp", "--debug"], ["--mcp", "--provider", "qwen"], ["--mcp", "--port", "0"],
                         ["--mcp", "--port", "1", "--port", "2"], ["--mcp", "--mcp"]):
                with self.subTest(args=args), self.assertRaises(SystemExit):
                    cli.main(args)
            run.assert_not_called()
            for args, port in ((["--mcp"], 8350), (["--mcp", "--port", "8234"], 8234), (["--port=8123", "--mcp"], 8123)):
                with self.subTest(args=args):
                    self.assertEqual(cli.main(args), 0)
                    run.assert_called_with(port, source.buffer, output.buffer)
            with patch("sys.stdout", StringIO()):
                self.assertEqual(cli.main(["--mcp"]), 1)

    def test_discovery_and_negotiation_do_not_connect(self):
        with patch.object(EditorMcp, "_post") as send:
            for version in (*LEGACY, "2099-12-31"):
                hello, pong, tools = exchange(*handshake(version), rpc("ping", "p"), rpc("tools/list", 2))
                self.assertEqual(hello["result"]["protocolVersion"], version if version in LEGACY else LEGACY[0])
                self.assertEqual(pong["id"], "p")
                self.assertEqual(list(hello["result"]["capabilities"]), ["tools"])
                self.assertEqual([t["name"] for t in tools["result"]["tools"]], list(MCP_TOOLS))
            found, tools, unsupported, missing = exchange(
                modern("server/discover"), modern("tools/list", 2),
                modern("tools/list", 3, version="2099-12-31"), rpc("tools/list", 4))
            self.assertIn(MODERN, found["result"]["supportedVersions"])
            self.assertEqual(found["result"]["_meta"][META + "serverInfo"]["name"], "maw-editor")
            self.assertEqual(tools["result"]["resultType"], "complete")
            self.assertEqual(unsupported["error"]["code"], -32022)
            self.assertEqual(missing["error"]["code"], -32602)
            self.assertEqual([t["name"] for t in tools["result"]["tools"]], list(MCP_TOOLS))
            send.assert_not_called()

    def test_malformed_input_and_notifications_do_not_corrupt_the_next_response(self):
        messages = exchange(b"{", b"\xff", b'{"id":1,"id":2}', b'{"id":NaN}', b'{"id":"\\ud800"}',
                            b"a" * (MAX_REPLY_BYTES + 5000), [], *handshake(), rpc("notifications/cancelled", None),
                            rpc("unknown", 2), rpc("tools/call", 3, name="open_file"), rpc("ping", 4))
        self.assertEqual([m.get("error", {}).get("code") for m in messages],
                         [-32700] * 6 + [-32600, None, -32601, -32602, None])
        self.assertEqual(messages[-1]["id"], 4)

    def test_bad_operations_rejected_without_pairing_or_leaking_params(self):
        target = {"track_id": "main", "segment_id": "one"}
        gap = {"id": "x", "target": target, "action": "add_gap", "wordIds": ["w0"]}
        bad = [{"snapshotId": "s", "operations": ops} for ops in (
            [], [gap, gap], [{**gap, "wordIds": ["w0", "w0"]}], [{**gap, "text": "also"}],
            [{**gap, "wordIds": [str(i) for i in range(1001)]}], [{**gap, "action": "notify"}],
            [{**gap, "target": {"track_id": "main"}}])]
        with patch.object(EditorMcp, "_post") as send:
            for name, args in ([("propose", args) for args in bad] + [
                ("get_context", {"server": "private"}), ("get_task", {"secondaryTrackId": " "}),
                ("get_result", {"batchId": "id", "secondaryTrackId": "fr"})]):
                with self.subTest(tool=name):
                    reply, = exchange(modern("tools/call", name=name, arguments=args))
                    self.assertTrue(reply["result"]["isError"])
                    self.assertEqual(reply["result"]["structuredContent"]["reason"], "invalid_arguments")
                    self.assertNotIn("private", str(reply))
            send.assert_not_called()

    def test_pairing_label_optional_untrusted_and_not_returned_to_client(self):
        link = {"status": "pairing_required", "code": "AABBCCDDEE", "expiresIn": 30}
        with patch.object(EditorMcp, "_post", return_value=link) as send:
            replies = exchange(*handshake(), rpc("tools/call", 2, name="get_context"))
            send.assert_called_once_with("connect-mcp", {"clientName": "test"})
            self.assertNotIn("clientName", str(replies))
        with patch.object(EditorMcp, "_post", return_value=link) as send:
            exchange(rpc("initialize", protocolVersion=LEGACY[0], clientInfo={"name": "Spoof\nGrant"},
                         capabilities={}), handshake()[1], rpc("tools/call", 2, name="get_task"))
            send.assert_called_once_with("connect-mcp", {})

    def test_modern_inline_calls_and_legacy_tool_results(self):
        data = {"status": "task", "taskId": "t", "prompt": "检查字幕\n保持原意"}
        with patch.object(EditorMcp, "call", return_value=data):
            current, = exchange(modern("tools/call", name="get_task"))
            self.assertEqual(current["result"]["resultType"], "complete")
            self.assertEqual(current["result"]["structuredContent"], data)
            self.assertFalse(current["result"]["isError"])
            _, legacy = exchange(*handshake("2025-03-26"), rpc("tools/call", 2, name="get_task"))
            self.assertNotIn("structuredContent", legacy["result"])
            self.assertEqual(json.loads(legacy["result"]["content"][0]["text"]), data)

    def test_cancel_discards_inflight_receipt_and_queued_write(self):
        started, release, output = Event(), Event(), BytesIO()

        def read(*_):
            started.set()
            release.wait(3)
            return {"status": "idle"}

        with ThreadPoolExecutor(max_workers=1) as worker, patch.object(EditorMcp, "call", side_effect=read) as call:
            server = _Server(8350, output, worker)
            server.dispatch(modern("tools/call", 1, name="get_task"))
            self.assertTrue(started.wait(3))
            with server.lock:
                server.dispatch(modern("tools/call", 2, name="propose"))
                for ident in (1, 2):
                    server.dispatch(rpc("notifications/cancelled", None, requestId=ident))
            release.set()
        self.assertEqual(call.call_count, 1)
        self.assertEqual(output.getvalue(), b"")


class EditorMcpTests(unittest.TestCase):
    def setUp(self):
        self.client = EditorMcp(8234)
        self.client._window = "W" * 32

    def test_scoped_call_does_not_forward_metadata_or_credentials(self):
        def answer(route, body):
            self.assertEqual(route, "request")
            self.assertEqual(body["secondaryTrackId"], "fr")
            self.assertEqual(body["payload"], {})
            return {k: body[k] for k in ("windowId", "requestId", "command")} | {
                "deliveryId": "private", "ok": True, "result": {"status": "idle"}}

        with patch.object(self.client, "_post", side_effect=answer):
            self.assertEqual(self.client.call("get_task", {"secondaryTrackId": "fr"}), {"status": "idle"})

    def test_corrupt_replies_never_reach_the_model(self):
        for change in ({"requestId": "wrong"}, {"windowId": "wrong"}, {"command": "editor.context"},
                       {"ok": False}, {"result": {"status": "idle", "extra": "private"}},
                       {"result": {"status": "error", "reason": self.client._ticket}}):
            def answer(route, body):
                return {k: body[k] for k in ("windowId", "requestId", "command")} | {
                    "deliveryId": "private", "ok": True, "result": {"status": "idle"}} | change

            with patch.object(self.client, "_post", side_effect=answer):
                result = self.client.call("get_task", {})
            self.assertEqual(result["status"], "error")
            self.assertEqual(result["reason"], "invalid_response")
            self.assertNotIn(self.client._ticket, str(result))
            self.assertNotIn("private", str(result))

    def test_context_limits_actions_and_suppresses_embedded_transport_secrets(self):
        text = "校对字幕"

        def answer(route, body):
            result = {"status": "ready", "snapshotId": "s", "permissions": ["add_marker", "notify"],
                      "assets": [], "selection": {"refs": [], "current": None},
                      "tracks": [{"id": "main", "role": "main", "segments": [
                          {"id": "first", "start": 0, "end": 150, "text": text}]}]}
            return {k: body[k] for k in ("windowId", "requestId", "command")} | {
                "deliveryId": "private", "ok": True, "result": result}

        with patch.object(self.client, "_post", side_effect=answer):
            self.assertEqual(self.client.call("get_context", {})["permissions"], ["add_marker"])
            for text in (self.client._ticket, self.client._window):
                reply = self.client.call("get_context", {})
                self.assertEqual(reply["reason"], "invalid_response")
                self.assertNotIn(text, str(reply))

    def test_empty_task_reply_and_no_automatic_write_retry(self):
        payload = {"taskId": "t", "snapshotId": "s", "operations": []}
        with patch.object(self.client, "_post", side_effect=TimeoutError("private")) as send:
            response = self.client.call("propose", {**payload, "secondaryTrackId": "fr"})
        self.assertEqual(response["reason"], "editor_unavailable")
        self.assertNotIn("private", str(response))
        self.assertEqual(send.call_count, 1)
        self.assertEqual(send.call_args.args[1]["payload"], payload)
        self.assertEqual(send.call_args.args[1]["secondaryTrackId"], "fr")

    def test_local_http_rejects_redirect_without_revealing_ticket(self):
        self.client._reset()
        with patch("maw.editor_mcp.HTTPConnection") as connection:
            conn = connection.return_value
            conn.getresponse.return_value.status = 302
            result = self.client.call("get_context", {})
            connection.assert_called_once_with("127.0.0.1", 8234, timeout=8)
            self.assertEqual(conn.request.call_count, 1)
            conn.close.assert_called_once()
        self.assertEqual(result["reason"], "invalid_response")
        self.assertNotIn(self.client._ticket, str(result))
