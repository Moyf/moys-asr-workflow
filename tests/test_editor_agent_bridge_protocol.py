from concurrent.futures import ThreadPoolExecutor
from http import HTTPStatus
from time import monotonic, sleep
import unittest

from maw.editor_agent_bridge import BridgeError, EditorAgentBridge, validate_payload, validate_reply


class ProtocolTests(unittest.TestCase):
    def test_legacy_unicode_id_uses_codepoints_new_context_uses_utf16(self):
        for count in (80, 81):
            cue_id = '😀' * count
            snapshot = {'tracks': [{'id': 'main', 'role': 'main', 'segments': [{'id': cue_id, 'start': 0, 'end': 1, 'text': 'x'}]}],
                        'selection': {'refs': [], 'current': None}}
            self.assertTrue(validate_reply('editor.snapshot', snapshot)['ok'])
            context = {'status': 'ready', 'snapshotId': 'snap', **snapshot, 'assets': [], 'permissions': []}
            if count == 80:
                self.assertTrue(validate_reply('editor.context', context)['ok'])
            else:
                with self.assertRaises(BridgeError):
                    validate_reply('editor.context', context)
    def test_review_reason_uses_utf16_units(self):
        op = {"id": "one", "action": "add_review", "target": {"track_id": "m", "segment_id": "s"}, "reason": "😀" * 150}
        validate_payload("editor.propose", {"snapshotId": "s", "operations": [op]})
        op["reason"] += "x"
        with self.assertRaises(BridgeError):
            validate_payload("editor.propose", {"snapshotId": "s", "operations": [op]})
    def test_empty_operations_require_task_id(self):
        validate_payload("editor.propose", {"snapshotId": "snap", "taskId": "task", "operations": []})
        with self.assertRaises(BridgeError):
            validate_payload("editor.propose", {"snapshotId": "snap", "operations": []})

    def test_palette_is_optional_bounded_and_requires_color_permission(self):
        context = {"status": "ready", "snapshotId": "snap", "tracks": [],
                   "selection": {"refs": [], "current": None}, "assets": [], "permissions": [],
                   "palette": [{"name": "黄色", "value": "#aBc123"}]}
        self.assertTrue(validate_reply("editor.context", context, permissions={"set_color"})["ok"])
        with self.assertRaises(BridgeError):
            validate_reply("editor.context", context)
        for palette in ([{"name": "<html>", "value": "#ffffff"}],
                        [{"name": "safe", "value": "red"}],
                        [{"name": "safe", "value": "#ffffff", "path": "x"}],
                        [{"name": "safe", "value": "#ffffff"}] * 65):
            with self.subTest(palette=palette), self.assertRaises(BridgeError):
                validate_reply("editor.context", {**context, "palette": palette}, permissions={"set_color"})

    def test_all_operation_shapes_and_rejected_extras(self):
        base = {"id": "op-1", "target": {"track_id": "main", "segment_id": "cue"}}
        variants = [
            {"action": "replace_text", "text": "replacement"},
            {"action": "set_color", "color": "#aB12ef"},
            {"action": "add_review", "reason": "check"},
            {"action": "add_marker", "name": "marker"},
            {"action": "add_gap", "wordIds": ["word-1"]},
            {"action": "add_gap", "text": "word"},
            {"action": "bind_sticker", "assetId": "asset"},
        ]
        for variant in variants:
            op = {**base, **variant}
            with self.subTest(variant=variant):
                validate_payload("editor.propose", {"snapshotId": "snap", "taskId": "task", "operations": [op]})
                with self.assertRaises(BridgeError):
                    validate_payload("editor.propose", {"snapshotId": "snap", "operations": [{**op, "html": "x"}]})
        for variant in ({"action": "set_color", "color": "red"},
                        {"action": "add_gap", "text": "a", "wordIds": ["a"]},
                        {"action": "bind_sticker", "assetId": 1},
                        {"action": "add_marker", "name": "x" * 121}):
            with self.subTest(variant=variant), self.assertRaises(BridgeError):
                validate_payload("editor.propose", {"snapshotId": "snap", "operations": [{**base, **variant}]})

    def test_five_commands_and_result_correlation(self):
        for command in ("editor.context", "editor.nextTask"):
            validate_payload(command, {})
            with self.assertRaises(BridgeError):
                validate_payload(command, {"extra": True})
        validate_payload("editor.result", {"batchId": "batch"})
        validate_payload("editor.notify", {"text": "notice"})
        context = {"status": "ready", "snapshotId": "snap", "tracks": [],
                   "selection": {"refs": [], "current": None}, "assets": [], "permissions": []}
        for command, result in (("editor.context", context), ("editor.nextTask", {"status": "idle"}),
                                ("editor.nextTask", {"status": "task", "taskId": "task", "prompt": "do it", "context": context}),
                                ("editor.notify", {"status": "notified"}),
                                ("editor.propose", {"status": "pending", "batchId": "batch", "results": []}),
                                ("editor.result", {"status": "applied", "batchId": "batch", "results": []})):
            with self.subTest(command=command):
                self.assertEqual(validate_reply(command, result)["result"], result)
        with self.assertRaises(BridgeError):
            validate_reply("editor.result", {"status": "applied", "batchId": "other", "results": []}, payload={"batchId": "batch"})
        operation = {"id": "one", "action": "replace_text", "target": {"track_id": "m", "segment_id": "s"}, "text": "x"}
        batch = {"status": "applied", "batchId": "batch", "results": [{"id": "one", "status": "applied"}]}
        with self.assertRaises(BridgeError):
            validate_reply("editor.propose", batch, payload={"operations": [operation]})
        self.assertTrue(validate_reply("editor.propose", batch, permissions={"replace_text"}, payload={"operations": [operation]})["ok"])
        with self.assertRaises(BridgeError):
            validate_reply("editor.propose", {**batch, "results": [{"id": "other", "status": "skipped"}]}, payload={"operations": [operation]})

    def test_pair_permissions_reject_bad_types_without_consuming_window(self):
        bridge = EditorAgentBridge("A" * 43)
        keys = bridge.register({"approval": "A" * 43})
        for extra in ({"permissions": "notify"}, {"permissions": ["unknown"]},
                      {"permissions": ["notify", "notify"]}, {"permissions": [{}]},
                      {"scope": "all"}, {"includeSecondary": 1}, {"extra": True}):
            with self.subTest(extra=extra), self.assertRaises(BridgeError):
                bridge.editor("pair", {**keys, **extra})
        self.assertTrue(bridge.editor("pair", {**keys, "permissions": ["notify"], "scope": "selection"})["credential"])

    def test_payload_structure_and_limits(self):
        op = {"id": "op_1", "action": "replace_text", "target": {"track_id": "main", "segment_id": "s"}, "text": "hello"}
        payload = {"snapshotId": "snap", "operations": [op]}
        validate_payload("editor.propose", payload)
        for bad in ({**payload, "path": "private"}, {**payload, "operations": [{**op, "start": 0}]},
                    {**payload, "operations": [{**op, "action": []}]}, {**payload, "operations": [op, op]},
                    {**payload, "operations": [{**op, "text": "x" * 4001}]}):
            with self.subTest(bad=bad), self.assertRaises(BridgeError):
                validate_payload("editor.propose", bad)

    def test_context_rejects_hidden_fields_and_ungranted_assets(self):
        context = {"status": "ready", "snapshotId": "snap", "tracks": [],
                   "selection": {"refs": [], "current": None}, "assets": [], "permissions": []}
        self.assertTrue(validate_reply("editor.context", context)["ok"])
        for bad in ({**context, "path": "private"}, {**context, "assets": [{"id": "x", "name": "x"}]},
                    {**context, "permissions": ["notify"]}):
            with self.subTest(bad=bad), self.assertRaises(BridgeError):
                validate_reply("editor.context", bad)

    def test_context_words_secondary_and_selection_scope(self):
        ref = {"track_id": "main", "segment_id": "a"}
        cue = {"id": "a", "start": 0, "end": 10, "text": "text", "words": [{"id": "w", "text": "text"}]}
        context = {"status": "ready", "snapshotId": "snap", "tracks": [{"id": "main", "role": "main", "segments": [cue]}],
                   "selection": {"refs": [ref], "current": ref}, "assets": [{"id": "asset", "name": "sticker"}],
                   "permissions": ["bind_sticker"]}
        self.assertTrue(validate_reply("editor.context", context, permissions={"bind_sticker"}, scope="selection")["ok"])
        bad_track = {"id": "main", "role": "main", "segments": [cue, {"id": "other", "start": 10, "end": 20, "text": "other"}]}
        with self.assertRaises(BridgeError):
            validate_reply("editor.context", {**context, "tracks": [bad_track]}, permissions={"bind_sticker"}, scope="selection")
        secondary = {"id": "fr", "role": "secondary", "segments": []}
        with self.assertRaises(BridgeError):
            validate_reply("editor.context", {**context, "tracks": [context["tracks"][0], secondary]}, permissions={"bind_sticker"})
        self.assertTrue(validate_reply("editor.context", {**context, "tracks": [context["tracks"][0], secondary]},
                                       "fr", {"bind_sticker"})["ok"])
        bad_cue = {**cue, "words": [{"id": "w", "text": "text", "start": 0}]}
        with self.assertRaises(BridgeError):
            validate_reply("editor.context", {**context, "tracks": [{"id": "main", "role": "main", "segments": [bad_cue]}]}, permissions={"bind_sticker"})

    def test_revoke_interrupts_inflight_delivery(self):
        bridge = EditorAgentBridge("A" * 43)
        keys = bridge.register({"approval": "A" * 43})
        grant = bridge.editor("pair", keys)["credential"]
        body = {"windowId": keys["windowId"], "requestId": "req", "command": "editor.context", "payload": {}}
        with ThreadPoolExecutor(max_workers=1) as pool:
            future = pool.submit(bridge.request, grant, body, lambda x: x)
            deadline = monotonic() + 2
            delivery = None
            while delivery is None and monotonic() < deadline:
                delivery = bridge.editor("poll", keys)["delivery"]
                if delivery is None:
                    sleep(0.005)
            self.assertIsNotNone(delivery)
            bridge.revoke_all()
            with self.assertRaises(BridgeError):
                future.result(timeout=2)
            with self.assertRaises(BridgeError):
                bridge.editor("reply", {**keys, "deliveryId": delivery["id"], "result": {"status": "error", "reason": "cancelled"}})

    def test_new_delivery_retry_and_revoke(self):
        bridge = EditorAgentBridge("A" * 43)
        keys = bridge.register({"approval": "A" * 43})
        grant = bridge.editor("pair", {**keys, "permissions": ["notify"]})["credential"]
        body = {"windowId": keys["windowId"], "requestId": "req", "command": "editor.notify", "payload": {"text": "hello"}}
        with ThreadPoolExecutor(max_workers=1) as pool:
            for _ in range(2):
                future = pool.submit(bridge.request, grant, body, lambda x: x)
                deadline = monotonic() + 2
                delivery = None
                while delivery is None and monotonic() < deadline:
                    delivery = bridge.editor("poll", keys)["delivery"]
                    if delivery is None:
                        sleep(0.005)
                self.assertEqual(delivery["requestId"], "req")
                self.assertEqual(delivery["payload"], {"text": "hello"})
                bridge.editor("reply", {**keys, "deliveryId": delivery["id"], "result": {"status": "notified"}})
                bridge.editor("commit", {**keys, "deliveryId": delivery["id"]})
                self.assertEqual(future.result(timeout=2)["result"], {"status": "notified"})
        with self.assertRaises(BridgeError):
            bridge.request(grant, {**body, "payload": {"text": "different"}}, lambda x: x)
        bridge.revoke_all()
        with self.assertRaises(BridgeError) as error:
            bridge.request(grant, body, lambda x: x)
        self.assertEqual(error.exception.status, HTTPStatus.FORBIDDEN)

    def test_notify_needs_permission_and_empty_approval_stays_forbidden(self):
        bridge = EditorAgentBridge("A" * 43)
        with self.assertRaises(BridgeError):
            bridge.register({"approval": ""})
        keys = bridge.register({"approval": "A" * 43})
        grant = bridge.editor("pair", keys)["credential"]
        with self.assertRaises(BridgeError):
            bridge.request(grant, {"windowId": keys["windowId"], "requestId": "req", "command": "editor.notify", "payload": {"text": "hello"}}, lambda x: x)
