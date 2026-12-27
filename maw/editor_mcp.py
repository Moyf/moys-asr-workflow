"""MCP tools backed exclusively by the opt-in live MAWE bridge."""

from http.client import HTTPConnection, HTTPException
import json
import re
import secrets

from maw.editor_agent_bridge import (
    ACTIONS, MAX_REPLY_BYTES, MCP_BEARER, MCP_LINK_SECONDS, MCP_TOOLS, PREFIX,
    BridgeError, fields, mcp_client_label, opaque, project_id, validate_payload, validate_reply,
)


def _object(properties, *required):
    return {"type": "object", "properties": properties, "required": list(required), "additionalProperties": False}


_ID = {"type": "string", "pattern": "^[A-Za-z0-9_-]{1,128}$"}
_PROJECT_ID = {"type": "string", "minLength": 1, "maxLength": 160}
_ACTIONS = ACTIONS - {"notify"}
_TRACK = {"secondaryTrackId": {**_PROJECT_ID, "description": "Only for an explicitly authorized bilingual track. "
                              "Use the same ID for reading and proposing."}}
_OPERATION = _object({
    "id": {"type": "string", "pattern": "^[A-Za-z0-9_-]{1,64}$", "description": "Unique within this batch."},
    "target": _object({"track_id": _PROJECT_ID, "segment_id": _PROJECT_ID}, "track_id", "segment_id"),
    "action": {"type": "string", "enum": sorted(_ACTIONS)},
    "text": {"type": "string", "minLength": 1, "maxLength": 4000,
             "description": "replace_text: full new cue. add_gap: exact unique span in this cue."},
    "wordIds": {"type": "array", "items": _PROJECT_ID, "minItems": 1, "maxItems": 1000, "uniqueItems": True,
                "description": "add_gap: contiguous words in order, instead of text."},
    "reason": {"type": "string", "minLength": 1, "maxLength": 300, "description": "add_review"},
    "name": {"type": "string", "minLength": 1, "maxLength": 120, "description": "add_marker"},
    "color": {"type": "string", "pattern": "^#[0-9a-fA-F]{6}$", "description": "set_color: use a palette value."},
    "assetId": {**_PROJECT_ID, "description": "bind_sticker: use an ID from assets."},
}, "id", "target", "action")
_OPERATION.update(minProperties=4, maxProperties=4)


def _tool(name, description, schema):
    return {"name": name, "description": description, "inputSchema": schema,
            "annotations": {"readOnlyHint": name in ("get_context", "get_result"), "openWorldHint": False}}


TOOLS = [
    _tool("get_context", "Read authorized live subtitles (times in source ms), selection.refs, permissions "
          "and snapshotId. A fixed grant stays on the original selection. Only read when needed.", _object(_TRACK)),
    _tool("get_task", "Claim a task sent from MAWE once. Returns idle or taskId, prompt and context. "
          "Use this task's context.snapshotId when proposing. Do not poll continuously.", _object(_TRACK)),
    _tool("propose", "Submit one batch using only granted actions and targets from the same snapshot. "
          "Each operation needs exactly one action-specific field. Include taskId only for get_task. "
          "An empty batch completes a claimed task without changes. May apply immediately if review is off. "
          "For pending, query get_result with batchId. Never automatically retry a write.",
          _object({**_TRACK, "snapshotId": _ID, "taskId": _ID,
                   "operations": {"type": "array", "items": _OPERATION, "maxItems": 100}}, "snapshotId", "operations")),
    _tool("get_result", "Read the original batch receipt, including per-operation results. "
          "Pending means the user must review in MAWE. This does not confirm a disk save.",
          _object({"batchId": _ID}, "batchId")),
]


def _error(reason, **extra):
    return {"status": "error", "reason": reason, **extra}


class _HttpFailure(Exception):
    pass


class EditorMcp:
    def __init__(self, port):
        self.port = port
        self.client_name = ""
        self._reset()

    def _reset(self):
        self._ticket = MCP_BEARER + secrets.token_urlsafe(32)
        self._window = None

    def _post(self, route, body):
        # Numeric loopback only. Never follow redirects or inherit a proxy.
        raw = json.dumps(body, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        if len(raw) > MAX_REPLY_BYTES:
            raise ValueError
        connection = HTTPConnection("127.0.0.1", self.port, timeout=8)
        try:
            connection.request("POST", PREFIX + "agent/" + route, raw, {
                "Content-Type": "application/json", "Authorization": "Bearer " + self._ticket,
            })
            response = connection.getresponse()
            if response.status != 200:
                raise _HttpFailure(response.status)
            data = response.read(MAX_REPLY_BYTES + 1)
            if len(data) > MAX_REPLY_BYTES:
                raise ValueError
            return json.loads(data.decode("utf-8"))
        finally:
            connection.close()

    def remember_client(self, info):
        if not self.client_name and isinstance(info, dict):
            self.client_name = mcp_client_label(info.get("name"))

    def _connect(self):
        link = self._post("connect-mcp", {"clientName": self.client_name} if self.client_name else {})
        if not isinstance(link, dict):
            raise ValueError
        if link.get("status") == "pairing_required":
            fields(link, "status", "code", "expiresIn")
            code = link["code"]
            if (not isinstance(code, str) or not re.fullmatch("[0-9A-F]{10}", code)
                    or type(link["expiresIn"]) is not int or not 0 < link["expiresIn"] <= MCP_LINK_SECONDS):
                raise ValueError
            return _error("pairing_required", code=code[:5] + "-" + code[5:], expiresIn=link["expiresIn"],
                          message="Show this code to the user. In MAWE search for MCP, authorize this window, "
                          "enter the code and click Connect MCP. Wait for confirmation, then retry this read. "
                          "Never request approval codes or credentials in chat.")
        fields(link, "status", "windowId")
        if (link["status"] != "connected" or not isinstance(link["windowId"], str)
                or not re.fullmatch("[A-Za-z0-9_-]{32}", link["windowId"])):
            raise ValueError
        self._window = link["windowId"]

    def call(self, name, arguments):
        command = MCP_TOOLS[name]
        payload = dict(arguments)
        secondary = None
        try:
            if name != "get_result" and "secondaryTrackId" in payload:
                secondary = project_id(payload.pop("secondaryTrackId"))
            validate_payload(command, payload)
            for op in payload.get("operations", []):
                words = op.get("wordIds", [])
                if len(words) > 1000 or len(set(words)) != len(words):
                    return _error("invalid_arguments")
        except (BridgeError, ValueError):
            return _error("invalid_arguments")

        try:
            if not self._window:
                if name not in ("get_context", "get_task"):
                    return _error("not_connected", message="Connect with get_context or get_task first.")
                pending = self._connect()
                if pending:
                    return pending
            request = {"windowId": self._window, "requestId": secrets.token_urlsafe(24),
                       "command": command, "payload": payload}
            if secondary is not None:
                request["secondaryTrackId"] = secondary
            reply = self._post("request", request)
            fields(reply, "windowId", "requestId", "command", "deliveryId", "ok", "result")
            opaque(reply["deliveryId"])
            if reply["ok"] is not True or any(reply[k] != request[k] for k in ("windowId", "requestId", "command")):
                raise ValueError
            result = reply["result"]
            # The authoritative scope/permission checks happen on the relay and again in MAWE.
            # Check the projection here too. No HTTP metadata or secrets go to the model.
            validate_reply(command, result, secondary, ACTIONS, payload=payload)
            if result["status"] in ("ready", "task"):
                context = result.get("context", result)
                context["permissions"] = [action for action in context["permissions"] if action in _ACTIONS]
            text = json.dumps(result, ensure_ascii=False)
            if self._ticket in text or self._window in text or request["requestId"] in text:
                raise ValueError
            return result
        except _HttpFailure as exc:
            status = exc.args[0]
            if status == 403 and secondary is None:
                self._reset()
            reason = {400: "invalid_request", 403: "forbidden", 409: "window_busy",
                      503: "limit_reached", 504: "editor_unavailable"}.get(status, "invalid_response")
        except (OSError, HTTPException):
            reason = "editor_unavailable"
        except (BridgeError, ValueError, RecursionError, TypeError):
            reason = "invalid_response"
        if name == "propose":
            return _error(reason, message="Check MAWE records before retrying. Delivery may be uncertain.")
        return _error(reason, message="Check the local editor port, external AI pairing, grant and track scope.",
                      port=self.port)
