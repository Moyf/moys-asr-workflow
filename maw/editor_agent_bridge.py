"""Opt-in local relay for scoped access to a live editor."""

from dataclasses import dataclass, field
from hashlib import sha256
from http import HTTPStatus
import json
from math import ceil
import re
import secrets
from threading import Condition
from time import monotonic

PREFIX = "/api/agent-bridge/"
AGENT_BEARER = "maw-agent-"
MCP_BEARER = AGENT_BEARER + "mcp-"
MCP_LINK_SECONDS = 120
MCP_TOOLS = {"get_context": "editor.context", "get_task": "editor.nextTask",
             "propose": "editor.propose", "get_result": "editor.result"}
LEGACY_COMMANDS = frozenset({"editor.snapshot", "editor.probe"})
NEW_COMMANDS = frozenset({"editor.context", "editor.nextTask", "editor.propose", "editor.result", "editor.notify"})
COMMANDS = LEGACY_COMMANDS | NEW_COMMANDS
ACTIONS = frozenset({"replace_text", "set_color", "add_review", "add_marker", "add_gap", "bind_sticker", "notify"})
EDITOR_ACTION_FIELDS = {
    "poll": (), "pair": (), "close": (), "reply": ("deliveryId", "result"), "commit": ("deliveryId",),
    "link-mcp": ("code",),
}
PAIRING_SECONDS = 600
WINDOW_SECONDS = 12
REQUEST_SECONDS = 5
MAX_WINDOWS = 16
MAX_REPLY_BYTES = 4 * 1024 * 1024
OPAQUE = re.compile(r"[A-Za-z0-9_-]{1,128}")


class BridgeError(Exception):
    def __init__(self, status: HTTPStatus, code: str):
        super().__init__(code)
        self.status = status


def denied():
    return BridgeError(HTTPStatus.FORBIDDEN, "forbidden")


def invalid():
    return BridgeError(HTTPStatus.BAD_REQUEST, "invalid_request")


def stale():
    return BridgeError(HTTPStatus.CONFLICT, "inactive_delivery")


def opaque(value):
    if not isinstance(value, str) or not OPAQUE.fullmatch(value):
        raise invalid()
    return value


def matches(provided, expected):
    return (isinstance(provided, str) and len(provided) <= 128 and provided.isascii()
            and bool(expected) and secrets.compare_digest(provided, expected))


def mcp_client_label(name) -> str:
    """An optional, unverified display label. Never use it for authorization."""
    if not isinstance(name, str) or not 1 <= len(name) <= 48 or not name[0].isalpha():
        return ""
    if any(not (c.isalnum() or c in ".-_ ()") for c in name) or name.startswith(AGENT_BEARER):
        return ""
    return name.strip()


def _mcp_digest(bearer):
    if not isinstance(bearer, str) or not re.fullmatch(MCP_BEARER + r"[A-Za-z0-9_-]{43}", bearer):
        raise denied()
    return sha256(bearer.encode("ascii")).hexdigest()


def fields(value, *names):
    if not isinstance(value, dict) or value.keys() != set(names):
        raise invalid()


def optional_field(value, name, *required):
    fields(value, *required, *((name,) if isinstance(value, dict) and name in value else ()))


@dataclass
class Delivery:
    command: str
    id: str
    deadline: float
    secondary_track_id: str | None = None
    sent: bool = False
    reply: dict | None = None
    committed: bool = False
    request_id: str = ""
    payload: dict | None = None


@dataclass
class EditorWindow:
    secret: str
    deadline: float
    grant: str = ""
    mcp_digest: str = ""
    grant_deadline: float = 0
    include_secondary: bool = False
    pending: Delivery | None = None
    closed: bool = False
    transmitting: bool = False
    permissions: frozenset = frozenset()
    scope: str = "tracks"
    requests: dict = field(default_factory=dict)

    def live(self, now):
        return not self.closed and now < self.deadline

    def authorized(self, now):
        return self.live(now) and bool(self.grant) and now < self.grant_deadline


class EditorAgentBridge:
    def __init__(self, approval: str, *, clock=monotonic):
        # Explicitly provisioned by the local operator; never injected into HTML.
        self.approval = approval if re.fullmatch(r"[A-Za-z0-9_-]{32,128}", approval) else ""
        self._clock = clock
        self._changed = Condition()
        self._windows: dict[str, EditorWindow] = {}
        # The display code identifies a pending client, but never authorizes a request.
        self._mcp_links: dict[str, tuple[str, float, str]] = {}
        self._revoking = False

    @property
    def enabled(self):
        return bool(self.approval)

    def _prune_windows(self, now):
        # Retained writers are only needed for the close barrier. Their
        # presence in the registry never extends the lease or the grant.
        expired = [key for key, window in self._windows.items()
                   if window.deadline <= now and not window.transmitting]
        for key in expired:
            del self._windows[key]
        if expired:
            self._changed.notify_all()

    def revoke_all(self):
        with self._changed:
            self._revoking = True
            for window in self._windows.values():
                window.closed = True
                window.pending = None
            self._changed.notify_all()
            self._changed.wait_for(lambda: not any(w.transmitting for w in self._windows.values()))
            self._windows.clear()
            self._mcp_links.clear()
            self._revoking = False

    def connect_mcp(self, bearer, body):
        """Only the stdio process has the private ticket. Never return a window grant."""
        optional_field(body, "clientName")
        client_name = mcp_client_label(body.get("clientName"))
        if "clientName" in body and not client_name:
            raise invalid()
        if not self.enabled:
            raise denied()
        digest = _mcp_digest(bearer)
        with self._changed:
            if self._revoking:
                raise denied()
            now = self._clock()
            self._prune_windows(now)
            for window_id, window in self._windows.items():
                if window.authorized(now) and matches(digest, window.mcp_digest):
                    return {"status": "connected", "windowId": window_id}
            self._mcp_links = {code: entry for code, entry in self._mcp_links.items() if entry[1] > now}
            for code, (key, deadline, _) in self._mcp_links.items():
                if matches(digest, key):
                    return {"status": "pairing_required", "code": code, "expiresIn": ceil(deadline - now)}
            if len(self._mcp_links) >= MAX_WINDOWS:
                raise BridgeError(HTTPStatus.SERVICE_UNAVAILABLE, "link_limit")
            code = secrets.token_hex(5).upper()
            while code in self._mcp_links:
                code = secrets.token_hex(5).upper()
            self._mcp_links[code] = (digest, now + MCP_LINK_SECONDS, client_name)
            return {"status": "pairing_required", "code": code, "expiresIn": MCP_LINK_SECONDS}

    def register(self, body):
        fields(body, "approval")
        if not matches(body["approval"], self.approval):
            raise denied()
        with self._changed:
            if self._revoking:
                raise denied()
            now = self._clock()
            self._prune_windows(now)
            if len(self._windows) >= MAX_WINDOWS:
                raise BridgeError(HTTPStatus.SERVICE_UNAVAILABLE, "window_limit")
            window_id = secrets.token_urlsafe(24)
            secret = secrets.token_urlsafe(32)
            self._windows[window_id] = EditorWindow(secret, now + WINDOW_SECONDS)
            return {"windowId": window_id, "windowSecret": secret}

    def editor(self, action, body):
        if action == "pair":
            if not isinstance(body, dict) or not {"windowId", "windowSecret"} <= body.keys() or body.keys() - {"windowId", "windowSecret", "includeSecondary", "permissions", "scope"}:
                raise invalid()
        else:
            fields(body, "windowId", "windowSecret", *EDITOR_ACTION_FIELDS[action])
        window_id = opaque(body["windowId"])
        with self._changed:
            now = self._clock()
            self._prune_windows(now)
            window = self._windows.get(window_id)
            # Unknown server-generated IDs cannot be registered again. This
            # also confirms a retry after a close response was lost.
            if action == "close" and window is None:
                return {"ok": True}
            if not window or not matches(body["windowSecret"], window.secret):
                raise denied()
            if action == "close":
                window.closed = True
                window.pending = None
                self._changed.notify_all()
                # Confirm only after any result already handed to the HTTP
                # writer has finished or failed. Other windows can progress.
                self._changed.wait_for(lambda: not window.transmitting)
                self._windows.pop(window_id, None)
            elif not window.live(now):
                raise denied()
            elif action == "pair":
                if window.grant:
                    raise denied()
                include_secondary = body.get("includeSecondary", False)
                if type(include_secondary) is not bool:
                    raise invalid()
                permissions = body.get("permissions", [])
                scope = body.get("scope", "tracks")
                if (not isinstance(permissions, list) or any(not isinstance(x, str) or x not in ACTIONS for x in permissions)
                        or len(set(permissions)) != len(permissions) or scope not in ("selection", "tracks")):
                    raise invalid()
                window.include_secondary = include_secondary
                window.permissions = frozenset(permissions)
                window.scope = scope
                window.grant = AGENT_BEARER + secrets.token_urlsafe(32)
                window.grant_deadline = now + PAIRING_SECONDS
                return {"credential": window.grant, "expiresIn": PAIRING_SECONDS}
            elif not window.authorized(now):
                raise denied()
            elif action == "link-mcp":
                code = opaque(body["code"])
                link = self._mcp_links.get(code)
                if window.mcp_digest or not link or link[1] <= now:
                    raise denied()
                window.mcp_digest = link[0]
                del self._mcp_links[code]
                return {"ok": True, **({"clientName": link[2]} if link[2] else {})}
            elif action == "poll":
                window.deadline = now + WINDOW_SECONDS
                delivery = window.pending
                if delivery and not delivery.sent and delivery.deadline > now:
                    delivery.sent = True
                    data = {"id": delivery.id, "command": delivery.command,
                            "secondaryTrackId": delivery.secondary_track_id}
                    if delivery.command in NEW_COMMANDS:
                        data.update(requestId=delivery.request_id, payload=delivery.payload)
                    return {"delivery": data}
                return {"delivery": None}
            else:
                delivery = window.pending
                if (not delivery or not delivery.sent or delivery.committed
                        or delivery.id != opaque(body["deliveryId"]) or delivery.deadline <= now):
                    raise stale()
                if action == "reply" and delivery.reply is None:
                    delivery.reply = validate_reply(delivery.command, body["result"], delivery.secondary_track_id,
                                                    window.permissions, window.scope, delivery.payload)
                elif action == "commit" and delivery.reply is not None:
                    delivery.committed = True
                else:
                    raise stale()
            self._changed.notify_all()
            return {"ok": True}

    def request(self, bearer, body, send_result):
        if not isinstance(body, dict) or not {"windowId", "requestId", "command"} <= body.keys() or body.keys() - {"windowId", "requestId", "command", "secondaryTrackId", "payload"}:
            raise invalid()
        window_id = opaque(body["windowId"])
        request_id = opaque(body["requestId"])
        with self._changed:
            now = self._clock()
            self._prune_windows(now)
            window = self._windows.get(window_id)
            if not window or not window.authorized(now):
                raise denied()
            command = body["command"]
            if not isinstance(command, str) or command not in COMMANDS:
                raise denied()
            if not matches(bearer, window.grant):
                if command not in MCP_TOOLS.values() or not matches(_mcp_digest(bearer), window.mcp_digest):
                    raise denied()
            if command in NEW_COMMANDS:
                if "payload" not in body:
                    raise invalid()
                validate_payload(command, body["payload"])
                if command == "editor.notify" and "notify" not in window.permissions:
                    raise denied()
            elif "payload" in body:
                raise invalid()
            secondary_track_id = None
            if "secondaryTrackId" in body:
                if not window.include_secondary:
                    raise denied()
                secondary_track_id = project_id(body["secondaryTrackId"], legacy=command in LEGACY_COMMANDS)
            if window.pending:
                raise BridgeError(HTTPStatus.CONFLICT, "window_busy")
            if command in NEW_COMMANDS:
                # Keep request history bounded even for large text batches and
                # compare immutable contents rather than caller-owned objects.
                encoded = json.dumps([command, secondary_track_id, body["payload"]],
                                     ensure_ascii=True, sort_keys=True, separators=(",", ":")).encode("ascii")
                fingerprint = sha256(encoded).digest()
                previous = window.requests.get(request_id)
                if previous is not None and previous != fingerprint:
                    raise invalid()
                if previous is None and len(window.requests) >= 4096:
                    raise BridgeError(HTTPStatus.SERVICE_UNAVAILABLE, "request_limit")
                window.requests[request_id] = fingerprint
            delivery = Delivery(command, secrets.token_urlsafe(24), now + REQUEST_SECONDS, secondary_track_id,
                                request_id=request_id, payload=body.get("payload"))
            window.pending = delivery
            try:
                while True:
                    now = self._clock()
                    if (self._windows.get(window_id) is not window or window.pending is not delivery
                            or not window.authorized(now)):
                        raise denied()
                    if delivery.deadline <= now:
                        raise BridgeError(HTTPStatus.GATEWAY_TIMEOUT, "editor_unavailable")
                    if delivery.committed:
                        window.transmitting = True
                        break
                    self._changed.wait(min(delivery.deadline, window.grant_deadline, window.deadline) - now)
            finally:
                if not window.transmitting and window.pending is delivery:
                    window.pending = None
        try:
            return send_result({"windowId": window_id, "requestId": request_id, "deliveryId": delivery.id,
                                "command": command, **delivery.reply})
        finally:
            with self._changed:
                window.transmitting = False
                if window.pending is delivery:
                    window.pending = None
                self._changed.notify_all()


def validate_reply(command, result, secondary_track_id=None, permissions=frozenset(), scope="tracks", payload=None, legacy=True):
    """Validate the projection reported by the authenticated editor.

    The live page owns the unsaved model and its track roles. The relay
    checks the declared projection without consulting a stale disk model.
    """
    if command in NEW_COMMANDS:
        validate_new_reply(command, result, secondary_track_id, permissions, scope, payload)
        return {"ok": True, "result": result}
    if isinstance(result, dict) and result.keys() == {"ok"} and result["ok"] is False:
        return {"ok": False, "error": "editor_could_not_read"}
    probe = command == "editor.probe"
    if probe:
        fields(result, "tracks")
    else:
        fields(result, "tracks", "selection")
    if not isinstance(result["tracks"], list):
        raise invalid()
    cue_refs = set()
    track_ids = set()
    roles = set()
    selection_count = 0
    for track in result["tracks"]:
        fields(track, "id", "role", "selectionCount" if probe else "segments")
        track_id = project_id(track["id"], legacy=legacy)
        role = track["role"]
        if not (role in ("main", "overlay") or (role == "secondary" and track_id == secondary_track_id)):
            raise invalid()
        if track_id in track_ids or role in roles:
            raise invalid()
        track_ids.add(track_id)
        roles.add(role)
        if probe:
            count = track["selectionCount"]
            if type(count) is not int or count < 0:
                raise invalid()
            selection_count += count
            continue
        if not isinstance(track["segments"], list):
            raise invalid()
        for cue in track["segments"]:
            fields(cue, "id", "start", "end", "text")
            if type(cue["start"]) is not int or type(cue["end"]) is not int or not isinstance(cue["text"], str):
                raise invalid()
            cue["text"].encode("utf-8")
            cue_refs.add((track_id, project_id(cue["id"], legacy=legacy)))
    if probe:
        result = {"selectionCount": selection_count}
    else:
        selection = result["selection"]
        fields(selection, "refs", "current")
        if not isinstance(selection["refs"], list):
            raise invalid()
        refs = selection["refs"]
        for ref in refs:
            fields(ref, "track_id", "segment_id")
            if (project_id(ref["track_id"], legacy=legacy), project_id(ref["segment_id"], legacy=legacy)) not in cue_refs:
                raise invalid()
        if selection["current"] != (refs[0] if refs else None):
            raise invalid()
        if scope == "selection" and cue_refs != {(r["track_id"], r["segment_id"]) for r in refs}:
            raise invalid()
    return {"ok": True, "result": result}


def bounded_text(value, maximum, minimum=1):
    if not isinstance(value, str) or not minimum <= len(value.encode('utf-16-le')) // 2 <= maximum:
        raise invalid()
    value.encode("utf-8")
    return value


def validate_payload(command, payload):
    if command in ("editor.context", "editor.nextTask"):
        fields(payload)
    elif command == "editor.result":
        fields(payload, "batchId")
        opaque(payload["batchId"])
    elif command == "editor.notify":
        fields(payload, "text")
        bounded_text(payload["text"], 500)
    else:
        if not isinstance(payload, dict) or not {"snapshotId", "operations"} <= payload.keys() or payload.keys() - {"snapshotId", "taskId", "operations"}:
            raise invalid()
        opaque(payload["snapshotId"])
        if "taskId" in payload:
            opaque(payload["taskId"])
        operations = payload["operations"]
        if not isinstance(operations, list) or len(operations) > 100 or (not operations and "taskId" not in payload):
            raise invalid()
        seen = set()
        for op in operations:
            if not isinstance(op, dict) or not {"id", "action", "target"} <= op.keys():
                raise invalid()
            ident = op["id"]
            if not isinstance(ident, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", ident) or ident in seen:
                raise invalid()
            seen.add(ident)
            fields(op["target"], "track_id", "segment_id")
            project_id(op["target"]["track_id"])
            project_id(op["target"]["segment_id"])
            action = op["action"]
            if not isinstance(action, str):
                raise invalid()
            extra = {"replace_text": "text", "set_color": "color", "add_review": "reason", "add_marker": "name", "bind_sticker": "assetId"}.get(action)
            if action == "add_gap":
                extra = "wordIds" if "wordIds" in op else "text"
            if extra is None:
                raise invalid()
            fields(op, "id", "action", "target", extra)
            value = op[extra]
            if extra == "wordIds":
                if not isinstance(value, list) or not 1 <= len(value) <= 4000:
                    raise invalid()
                for word in value:
                    project_id(word)
            elif extra == "color":
                if not isinstance(value, str) or not re.fullmatch(r"#[0-9A-Fa-f]{6}", value):
                    raise invalid()
            elif extra == "assetId":
                project_id(value)
            else:
                bounded_text(value, {"text": 4000, "reason": 300, "name": 120}[extra])


def validate_new_reply(command, result, secondary_track_id, permissions, scope, payload=None):
    if not isinstance(result, dict) or not isinstance(result.get("status"), str):
        raise invalid()
    status = result["status"]
    if status == "error":
        fields(result, "status", "reason")
        if not isinstance(result["reason"], str) or not re.fullmatch(r"[a-z][a-z0-9_]{0,63}", result["reason"]):
            raise invalid()
        return
    if command == "editor.notify":
        fields(result, "status")
        if status != "notified":
            raise invalid()
    elif command in ("editor.propose", "editor.result"):
        fields(result, "status", "batchId", "results")
        if status not in ("pending", "applied", "skipped", "busy", "rejected", "cancelled"):
            raise invalid()
        opaque(result["batchId"])
        if command == "editor.result" and payload is not None and result["batchId"] != payload["batchId"]:
            raise invalid()
        if not isinstance(result["results"], list) or len(result["results"]) > 100:
            raise invalid()
        seen = set()
        proposed = {op["id"]: op for op in payload["operations"]} if command == "editor.propose" and payload is not None else None
        for item in result["results"]:
            if not isinstance(item, dict) or not {"id", "status"} <= item.keys() or item.keys() - {"id", "status", "reason"}:
                raise invalid()
            if not isinstance(item["id"], str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", item["id"]):
                raise invalid()
            if item["id"] in seen or (proposed is not None and item["id"] not in proposed):
                raise invalid()
            seen.add(item["id"])
            if not isinstance(item["status"], str) or not re.fullmatch(r"[a-z][a-z0-9_]{0,63}", item["status"]):
                raise invalid()
            if proposed is not None and proposed[item["id"]]["action"] not in permissions and item["status"] == "applied":
                raise invalid()
            if "reason" in item:
                bounded_text(item["reason"], 500)
    elif command == "editor.nextTask":
        if status == "idle":
            fields(result, "status")
        elif status == "task":
            fields(result, "status", "taskId", "prompt", "context")
            opaque(result["taskId"])
            bounded_text(result["prompt"], 2000)
            validate_new_reply("editor.context", result["context"], secondary_track_id, permissions, scope)
            if result["context"]["status"] != "ready":
                raise invalid()
        else:
            raise invalid()
    else:
        optional_field(result, "palette", "status", "snapshotId", "tracks", "selection", "assets", "permissions")
        if status != "ready":
            raise invalid()
        opaque(result["snapshotId"])
        if "palette" in result:
            palette = result["palette"]
            if "set_color" not in permissions or not isinstance(palette, list) or len(palette) > 64:
                raise invalid()
            for color in palette:
                fields(color, "name", "value")
                if (not isinstance(color["name"], str) or not 1 <= len(color["name"].encode('utf-16-le')) // 2 <= 64
                        or re.search(r"[\x00-\x1f\x7f<>/\\]", color["name"])
                        or not isinstance(color["value"], str) or not re.fullmatch(r"#[0-9A-Fa-f]{6}", color["value"])):
                    raise invalid()
        if not isinstance(result["permissions"], list) or any(not isinstance(x, str) or x not in permissions for x in result["permissions"]):
            raise invalid()
        if not isinstance(result["assets"], list) or (result["assets"] and "bind_sticker" not in permissions):
            raise invalid()
        for asset in result["assets"]:
            fields(asset, "id", "name")
            project_id(asset["id"])
            bounded_text(asset["name"], 120)
        tracks = []
        if not isinstance(result["tracks"], list):
            raise invalid()
        for track in result["tracks"]:
            fields(track, "id", "role", "segments")
            if not isinstance(track["segments"], list):
                raise invalid()
            segments = []
            for segment in track["segments"]:
                if not isinstance(segment, dict) or not {"id", "start", "end", "text"} <= segment.keys() or segment.keys() - {"id", "start", "end", "text", "words"}:
                    raise invalid()
                bounded_text(segment["text"], 4000, 0)
                if "words" in segment:
                    if not isinstance(segment["words"], list):
                        raise invalid()
                    for word in segment["words"]:
                        fields(word, "id", "text")
                        project_id(word["id"])
                        bounded_text(word["text"], 4000, 0)
                segments.append({k: v for k, v in segment.items() if k != "words"})
            tracks.append({**track, "segments": segments})
        validate_reply("editor.snapshot", {"tracks": tracks, "selection": result["selection"]}, secondary_track_id, permissions, scope, legacy=False)


def project_id(value, *, legacy=False):
    if not isinstance(value, str) or not 0 < (len(value) if legacy else len(value.encode('utf-16-le')) // 2) <= 160 or not value.strip():
        raise invalid()
    value.encode("utf-8")
    return value
