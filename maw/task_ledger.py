
"""Private 2.x Launcher task admission and restart journal.

A non-inheritable native file lease owns the scope across processes; SQLite
only contains receipts/checkpoints, not a queue that can submit work on boot.
Do not put request payloads, provider errors, transcript text or keys here.
"""

from __future__ import annotations

import errno
import json
import os
import re
import sqlite3
import stat
import threading
import time
import uuid
from collections.abc import Mapping
from contextlib import closing, contextmanager
from contextvars import ContextVar
from pathlib import Path

from maw.task_publication import ARTIFACT_ROLES, OUTPUT_FILES, _safe_name

ID = re.compile(r"[0-9a-f]{32}")
ACTIVE = ("queued", "running", "cancelling", "committing")
TERMINAL = ("succeeded", "partial", "failed", "cancelled", "interrupted", "needs_attention")
TASK: ContextVar[TaskRun | None] = ContextVar("maw_launcher_task", default=None)
_KINDS = {"transcription", "batch", "batch-item", "recording", "runtime", "ocr-runtime", "ocr-terms", "model", "alignment-model"}
_STAGES = {"admitted", "transcribe", "recognition-saved", "align", "postprocess", "publish", "install", "prepare",
           "items", "batch-publish", "complete"}
# Keep the durable schema and public metadata intentionally narrow. Local paths
# are allowed only under these names; errors and arbitrary settings are not.
_PATHS = {"mediaPath", *ARTIFACT_ROLES,
          "manifestPath", "completionManifestPath", "runDirectory", "sourceProjectPath",
          "sourceSrtPath", "outputPath", "publishPath", "workDirectory", "alignmentModelPath", "batchTarget"}
_NUMBERS = {"index", "total", "done", "failed", "cancelled", "partial", "mediaSize", "mediaMtime", "nextStage"}
_HASHES = {"mediaDigest", "planDigest", "sourceProjectDigest", "sourceSrtDigest", "receiptDigest"}
_FLAGS = {"omitSrt", "burnOutput", "srtOnly", "partialResult", "batchItem", "pendingAlignment", "skippedBillingUnknown"}


class TaskBusy(RuntimeError):
    """A different request or process still owns the Launcher task lease."""


class TaskUnavailable(RuntimeError):
    """Task cannot be resumed or cancelled under the supplied identity."""


class TaskReviewBilling(RuntimeError):
    """Do not create a new paid task for this media without a new consent."""


def _metadata(data: Mapping[str, object] | None) -> dict[str, object]:
    safe: dict[str, object] = {}
    for field, value in (data or {}).items():
        if field in _PATHS and isinstance(value, str) and len(value) <= 32767 and "\x00" not in value:
            safe[field] = value
        elif field in _NUMBERS and type(value) is int and 0 <= value < 2**64:
            safe[field] = value
        elif field in _HASHES and isinstance(value, str) and re.fullmatch("[a-f0-9]{64}", value):
            safe[field] = value
        elif field in _FLAGS and type(value) is bool:
            safe[field] = value
        elif field in ("alignmentModel", "device") and isinstance(value, str) and re.fullmatch(r"[A-Za-z0-9._-]{1,100}", value):
            safe[field] = value
        elif field == "intermediateIds" and isinstance(value, list):
            # Opaque identities of generated files, never paths supplied for deletion.
            safe[field] = [item for item in value if isinstance(item, str) and re.fullmatch("[a-f0-9]{64}", item)]
        elif field == "outputNames" and isinstance(value, dict):
            safe[field] = {role: value[role] for role, suffix in OUTPUT_FILES.values()
                           if _safe_name(value.get(role)) and value[role].endswith(suffix)}
        elif field == "artifactDigests" and isinstance(value, dict):
            safe[field] = {role: digest for role, digest in value.items() if role in ARTIFACT_ROLES
                           and isinstance(digest, str) and re.fullmatch("[a-f0-9]{64}", digest)}
        elif field == "workIdentity" and isinstance(value, str) and re.fullmatch(r"[0-9]+:[0-9]+", value):
            safe[field] = value
        elif field == "batchFinishState" and value in ("succeeded", "partial", "failed", "cancelled"):
            safe[field] = value
    return safe


def _can_resume(row, details) -> bool:
    # Legacy checkpoints lack a source digest. They may finish delivery of
    # already hashed artifacts or a batch report, never process media again.
    return bool(row["resume"] and not row["billing_unknown"]
                and (row["stage"] in ("publish", "batch-publish") or details.get("mediaDigest"))
                and (row["state"] in ("interrupted", "cancelled", "failed")
                     or (row["state"] == "partial" and row["stage"] == "batch-publish")))


def _take_lease(path: Path):
    from maw.task_publication import directory_identity

    directory_identity(path.parent)
    try:
        handle = path.open("x+b")
    except FileExistsError:
        handle = path.open("r+b")
    try:
        local, actual = path.lstat(), os.fstat(handle.fileno())
        if (not stat.S_ISREG(local.st_mode) or getattr(local, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
                or (local.st_dev, local.st_ino) != (actual.st_dev, actual.st_ino)):
            raise ValueError("Task lease has been replaced")
        handle.seek(0)
        if os.name == "nt":
            import msvcrt

            msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl

            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError as error:
        handle.close()
        if error.errno in {errno.EACCES, errno.EAGAIN, errno.EDEADLK}:
            raise TaskBusy("A Launcher task is already active.") from error
        raise
    except BaseException:
        handle.close()
        raise
    return handle


class TaskLedger:
    def __init__(self, directory: Path):
        self.directory = directory
        self.database = directory / "tasks.sqlite3"
        self.lock = directory / "owner.lock"

    @contextmanager
    def _db(self):
        from maw.task_publication import directory_identity

        self.directory.mkdir(parents=True, mode=0o700, exist_ok=True)
        directory_identity(self.directory)
        if self.database.is_symlink() or self.lock.is_symlink():
            raise ValueError("Task journal or lease is a link")
        with closing(sqlite3.connect(self.database, timeout=3)) as db, db:
            db.row_factory = sqlite3.Row
            db.execute("PRAGMA synchronous=FULL")
            db.execute(
                """CREATE TABLE IF NOT EXISTS tasks (
                    id TEXT PRIMARY KEY, kind TEXT NOT NULL, parent TEXT, state TEXT NOT NULL,
                    stage TEXT NOT NULL, owner TEXT NOT NULL, updated REAL NOT NULL,
                    billing_unknown INTEGER NOT NULL DEFAULT 0, resume INTEGER NOT NULL DEFAULT 0,
                    cancel INTEGER NOT NULL DEFAULT 0, details TEXT NOT NULL DEFAULT '{}'
                )"""
            )
            yield db

    @staticmethod
    def _abandoned(db) -> None:
        # Called ONLY while holding the native lease. An abandoned billable
        # step is not a proof that the provider never accepted it.
        db.execute(
            """UPDATE tasks SET state=CASE WHEN billing_unknown THEN 'needs_attention'
                                          WHEN cancel THEN 'cancelled' ELSE 'interrupted' END,
                   resume=CASE WHEN billing_unknown THEN 0 ELSE resume END, updated=?
               WHERE state IN ('queued', 'running', 'cancelling', 'committing')""", (time.time(),)
        )
        from maw.task_batch_receipt import verify_batch_publication

        for row in db.execute("SELECT id,details FROM tasks WHERE kind='batch' AND stage='batch-publish'").fetchall():
            details = _metadata(json.loads(row["details"]))
            try:
                manifest = verify_batch_publication(row["id"], details)
            except (OSError, ValueError, KeyError, TypeError):
                continue
            db.execute(
                """UPDATE tasks SET state=?,stage='complete',resume=0,updated=?,details=? WHERE id=?""",
                (details["batchFinishState"], time.time(), json.dumps({**details, "manifestPath": str(manifest)}), row["id"]),
            )

    def recover(self) -> None:
        if not self.database.is_file():
            return
        try:
            lease = _take_lease(self.lock)
        except TaskBusy:
            return  # Another process is alive. Never infer orphaning from a timeout.
        with lease, self._db() as db:
            self._abandoned(db)

    def repair_when_idle(self, repair) -> None:
        """Do not let a second Launcher repair a live install's manifest."""
        self.directory.mkdir(parents=True, mode=0o700, exist_ok=True)
        try:
            lease = _take_lease(self.lock)
        except TaskBusy:
            return
        with lease:
            repair()

    def claim(self, kind: str, *, resume_id: str | None = None, media=(), confirmed: bool = False) -> TaskRun:
        if kind not in _KINDS or (kind == "batch-item" and resume_id is None):
            raise ValueError("Invalid task kind")
        self.directory.mkdir(parents=True, mode=0o700, exist_ok=True)
        lease = _take_lease(self.lock)
        owner = uuid.uuid4().hex
        try:
            with self._db() as db:
                self._abandoned(db)
                if resume_id is None:
                    if media and not confirmed:
                        paths = {os.path.normcase(str(path.resolve())) for path in media}
                        for prior in db.execute(
                            "SELECT details FROM tasks WHERE billing_unknown OR json_extract(details, '$.skippedBillingUnknown') = 1"
                        ):
                            if os.path.normcase(str(json.loads(prior["details"]).get("mediaPath", ""))) in paths:
                                raise TaskReviewBilling("The provider may already have billed this media.")
                    task_id = uuid.uuid4().hex
                    self._insert(db, task_id, kind, owner)
                else:
                    task_id = resume_id
                    if not isinstance(task_id, str) or not ID.fullmatch(task_id):
                        raise TaskUnavailable("Unknown task identifier.")
                    row = db.execute("SELECT * FROM tasks WHERE id=? AND kind=?", (task_id, kind)).fetchone()
                    if row is None or not _can_resume(row, _metadata(json.loads(row["details"]))):
                        raise TaskUnavailable("This step cannot be resumed safely.")
                    db.execute(
                        "UPDATE tasks SET owner=?, state='queued', cancel=0, updated=? WHERE id=?",
                        (owner, time.time(), task_id),
                    )
            return TaskRun(self, task_id, kind, owner, lease)
        except BaseException:
            lease.close()
            raise

    @staticmethod
    def _insert(db, task_id: str, kind: str, owner: str, parent: str | None = None) -> None:
        db.execute(
            "INSERT INTO tasks (id,kind,parent,state,stage,owner,updated) VALUES (?,?,?,'queued','admitted',?,?)",
            (task_id, kind, parent, owner, time.time()),
        )

    def snapshot(self, task_id: str) -> dict | None:
        if not isinstance(task_id, str) or not ID.fullmatch(task_id) or not self.database.is_file():
            return None
        with self._db() as db:
            row = db.execute("SELECT * FROM tasks WHERE id=?", (task_id,)).fetchone()
        return self._public(row) if row is not None else None

    def recent(self) -> list[dict]:
        if not self.database.is_file():
            return []
        self.recover()
        with self._db() as db:
            # A large batch must not push its own early recoverable items off the list.
            rows = db.execute("""SELECT * FROM tasks WHERE resume = 1 OR id IN
                                 (SELECT id FROM tasks ORDER BY updated DESC, rowid DESC LIMIT 30)
                                 ORDER BY updated DESC, rowid DESC""")
            return [task for i, task in enumerate(map(self._public, rows)) if i < 30 or task["canResume"]]

    @staticmethod
    def _public(row) -> dict:
        details = _metadata(json.loads(row["details"]))
        committed = row["state"] in ("succeeded", "partial") and details.get("completionManifestPath")
        result = {field: value for field, value in details.items() if field in {
            *ARTIFACT_ROLES, "completionManifestPath",
        }} if committed else {}
        if row["kind"] == "batch" and row["state"] in TERMINAL:
            result = {field: details[field] for field in ("total", "done", "partial", "failed", "cancelled")
                      if field in details}
            if row["stage"] == "complete" and details.get("manifestPath"):
                result["manifestPath"] = details["manifestPath"]
        return dict(taskId=row["id"], kind=row["kind"], parentTaskId=row["parent"], state=row["state"],
                    stage=row["stage"], updatedAt=row["updated"], billingUnknown=bool(row["billing_unknown"] or details.get("skippedBillingUnknown")),
                    mediaName=Path(str(details["mediaPath"])).name if "mediaPath" in details else "",
                    canResume=_can_resume(row, details), result=result)

    def cancel(self, task_id: str, *, kind: str | None = None) -> bool:
        if not isinstance(task_id, str) or not ID.fullmatch(task_id) or not self.database.is_file():
            return False
        with self._db() as db:
            row = db.execute("SELECT kind,parent,owner FROM tasks WHERE id=?", (task_id,)).fetchone()
            if row is None or (kind is not None and row["kind"] != kind):
                return False
            if row["parent"]:
                parent = db.execute("SELECT owner FROM tasks WHERE id=?", (row["parent"],)).fetchone()
                if not parent or parent["owner"] == row["owner"]:
                    return False  # While inside a batch, cancel the parent. A resumed child has its own owner.
            # Applying to one ID must not cancel a later successor or other kind.
            return bool(db.execute(
                """UPDATE tasks SET cancel=1, state='cancelling', updated=?
                   WHERE id=? AND state IN ('queued', 'running', 'cancelling')""", (time.time(), task_id)
            ).rowcount)


class TaskCancel(threading.Event):
    """Worker-compatible cancellation. Local calls set immediately; other owners poll."""

    def __init__(self, run: TaskRun):
        super().__init__()
        self.run = run
        self.next_poll = 0.0

    def is_set(self) -> bool:
        if super().is_set():
            return True
        now = time.monotonic()
        if now >= self.next_poll:
            self.next_poll = now + 0.1
            with self.run.ledger._db() as db:
                row = db.execute(
                    "SELECT cancel, owner FROM tasks WHERE id=?", (self.run.id,)
                ).fetchone()
            if row is None or row["cancel"] or row["owner"] != self.run.owner:
                self.set()
        return super().is_set()

    def wait(self, timeout: float | None = None) -> bool:
        deadline = None if timeout is None else time.monotonic() + timeout
        while not self.is_set():
            remaining = 0.1 if deadline is None else min(0.1, deadline - time.monotonic())
            if remaining <= 0:
                return False
            super().wait(remaining)
        return True


class TaskRun:
    def __init__(self, ledger: TaskLedger, task_id: str, kind: str, owner: str, lease, *, cancel=None):
        self.ledger, self.id, self.kind, self.owner = ledger, task_id, kind, owner
        self.lease = lease
        self.cancel = cancel if cancel is not None else TaskCancel(self)

    def child(self) -> TaskRun:
        if self.kind != "batch" or self.lease is None or self.lease.closed:
            raise TaskUnavailable("Invalid batch owner.")
        task_id = uuid.uuid4().hex
        with self.ledger._db() as db:
            self.ledger._insert(db, task_id, "batch-item", self.owner, self.id)
        return TaskRun(self.ledger, task_id, "batch-item", self.owner, None, cancel=self.cancel)

    def checkpoint(self) -> tuple[str, dict]:
        with self.ledger._db() as db:
            row = db.execute("SELECT stage,details FROM tasks WHERE id=? AND owner=?", (self.id, self.owner)).fetchone()
        if row is None:
            raise TaskUnavailable("Task owner is no longer current.")
        return row["stage"], _metadata(json.loads(row["details"]))

    def update(self, stage: str, *, state: str | None = None, billing_unknown: bool | None = None,
               resumable: bool | None = None, details: Mapping[str, object] | None = None,
               starting: bool = False) -> bool:
        """Return False if cancellation already won admission to a new processing step."""
        if stage not in _STAGES or (state is not None and state not in TERMINAL):
            raise ValueError("Invalid task transition")
        with self.ledger._db() as db:
            db.execute("BEGIN IMMEDIATE")
            row = db.execute("SELECT * FROM tasks WHERE id=? AND owner=?", (self.id, self.owner)).fetchone()
            if row is None or row["state"] not in ACTIVE:
                raise TaskUnavailable("Task owner is no longer current.")
            if starting:
                # Do not rely on the worker's throttled poll for step admission.
                # A resumed child has a new owner and its own cancellation flag.
                cancelled = row["cancel"] or threading.Event.is_set(self.cancel)
                if self.cancel.run is not self:
                    parent = db.execute("SELECT cancel FROM tasks WHERE id=? AND owner=?",
                                        (row["parent"], self.owner)).fetchone()
                    cancelled = cancelled or not parent or parent["cancel"]
                if cancelled:
                    self.cancel.set()
                    return False
            uncertain = row["billing_unknown"] if billing_unknown is None else billing_unknown
            resume = row["resume"] if resumable is None else resumable
            status = state or ("committing" if row["state"] == "committing" else
                               ("cancelling" if row["cancel"] else "running"))
            if uncertain and state in ("failed", "interrupted"):
                status = "needs_attention"
            safe_details = _metadata(json.loads(row["details"])) | _metadata(details)
            db.execute(
                "UPDATE tasks SET state=?,stage=?,updated=?,billing_unknown=?,resume=?,details=? WHERE id=?",
                (status, stage, time.time(), uncertain, resume and not uncertain, json.dumps(safe_details), self.id),
            )
            return True

    def finish_if_active(self, state: str) -> None:
        value = self.ledger.snapshot(self.id)
        if value and value["state"] in ACTIVE:
            self.update(value["stage"], state=state)

    def begin_commit(self, digest: str) -> bool:
        with self.ledger._db() as db:
            db.execute("BEGIN IMMEDIATE")
            if self.kind == "batch-item" and self.cancel.run is not self:
                parent = db.execute("SELECT cancel FROM tasks WHERE id=?", (self.cancel.run.id,)).fetchone()
                if not parent or parent["cancel"]:
                    return False
            row = db.execute("SELECT details FROM tasks WHERE id=? AND owner=?", (self.id, self.owner)).fetchone()
            if row is None or not re.fullmatch("[a-f0-9]{64}", digest):
                return False
            details = _metadata(json.loads(row["details"])) | {"receiptDigest": digest}
            return bool(db.execute(
                """UPDATE tasks SET state='committing',updated=?,details=?
                   WHERE id=? AND owner=? AND cancel=0 AND state IN ('queued','running','cancelling')""",
                (time.time(), json.dumps(details), self.id, self.owner),
            ).rowcount)

    def close(self) -> None:
        if self.lease is not None:
            self.lease.close()
