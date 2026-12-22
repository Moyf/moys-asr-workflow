"""Opt-in local relay for temporary, read-only access to a live editor."""

from dataclasses import dataclass
from http import HTTPStatus
import re
import secrets
from threading import Condition
from time import monotonic

PREFIX = "/api/agent-bridge/"
AGENT_BEARER = "maw-agent-"
COMMANDS = frozenset({"editor.snapshot", "editor.probe"})
EDITOR_ACTION_FIELDS = {
    "poll": (), "pair": (), "close": (), "reply": ("deliveryId", "result"), "commit": ("deliveryId",),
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


@dataclass
class EditorWindow:
    secret: str
    deadline: float
    grant: str = ""
    grant_deadline: float = 0
    include_secondary: bool = False
    pending: Delivery | None = None
    closed: bool = False
    transmitting: bool = False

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

    def register(self, body):
        fields(body, "approval")
        if not matches(body["approval"], self.approval):
            raise denied()
        with self._changed:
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
            optional_field(body, "includeSecondary", "windowId", "windowSecret")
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
                window.include_secondary = include_secondary
                window.grant = AGENT_BEARER + secrets.token_urlsafe(32)
                window.grant_deadline = now + PAIRING_SECONDS
                return {"credential": window.grant, "expiresIn": PAIRING_SECONDS}
            elif not window.authorized(now):
                raise denied()
            elif action == "poll":
                window.deadline = now + WINDOW_SECONDS
                delivery = window.pending
                if delivery and not delivery.sent and delivery.deadline > now:
                    delivery.sent = True
                    return {"delivery": {"id": delivery.id, "command": delivery.command,
                                         "secondaryTrackId": delivery.secondary_track_id}}
                return {"delivery": None}
            else:
                delivery = window.pending
                if (not delivery or not delivery.sent or delivery.committed
                        or delivery.id != opaque(body["deliveryId"]) or delivery.deadline <= now):
                    raise stale()
                if action == "reply" and delivery.reply is None:
                    delivery.reply = validate_reply(delivery.command, body["result"], delivery.secondary_track_id)
                elif action == "commit" and delivery.reply is not None:
                    delivery.committed = True
                else:
                    raise stale()
            self._changed.notify_all()
            return {"ok": True}

    def request(self, bearer, body, send_result):
        optional_field(body, "secondaryTrackId", "windowId", "requestId", "command")
        window_id = opaque(body["windowId"])
        request_id = opaque(body["requestId"])
        with self._changed:
            now = self._clock()
            self._prune_windows(now)
            window = self._windows.get(window_id)
            if not window or not window.authorized(now) or not matches(bearer, window.grant):
                raise denied()
            command = body["command"]
            if not isinstance(command, str) or command not in COMMANDS:
                raise denied()
            secondary_track_id = None
            if "secondaryTrackId" in body:
                if not window.include_secondary:
                    raise denied()
                secondary_track_id = project_id(body["secondaryTrackId"])
            if window.pending:
                raise BridgeError(HTTPStatus.CONFLICT, "window_busy")
            delivery = Delivery(command, secrets.token_urlsafe(24), now + REQUEST_SECONDS, secondary_track_id)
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


def validate_reply(command, result, secondary_track_id=None):
    """Validate the projection reported by the authenticated editor.

    The live page owns the unsaved model and its track roles. The relay
    checks the declared projection without consulting a stale disk model.
    """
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
        track_id = project_id(track["id"])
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
            cue_refs.add((track_id, project_id(cue["id"])))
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
            if (project_id(ref["track_id"]), project_id(ref["segment_id"])) not in cue_refs:
                raise invalid()
        if selection["current"] != (refs[0] if refs else None):
            raise invalid()
    return {"ok": True, "result": result}


def project_id(value):
    if not isinstance(value, str) or not 0 < len(value) <= 160 or not value.strip():
        raise invalid()
    value.encode("utf-8")
    return value
