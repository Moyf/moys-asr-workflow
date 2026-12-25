
"""Durable intent and replay-free publication of a managed batch receipt."""
from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import tempfile

from maw.task_publication import _assert_identity, _rename_no_replace, _source_file, _sync_directory, directory_identity


_BATCH_MAX = 16 * 1024 * 1024


def _intent_path(task) -> Path:
    return task.ledger.directory.resolve() / "batch-receipts" / (task.id + ".json")


def save_batch_intent(task, target: Path, manifest: dict, summary: dict) -> dict:
    intent = _intent_path(task)
    intent.parent.mkdir(parents=True, mode=0o700, exist_ok=True)
    directory_identity(intent.parent)
    raw = (json.dumps(manifest, ensure_ascii=False, indent=2, allow_nan=False) + "\n").encode("utf-8")
    if len(raw) > _BATCH_MAX:
        raise ValueError("Batch receipt is too large")
    with intent.open("xb") as handle:
        handle.write(raw)
        handle.flush()
        os.fsync(handle.fileno())
    _sync_directory(intent.parent)
    details = {"batchTarget": str(target), "receiptDigest": hashlib.sha256(raw).hexdigest(),
               "batchFinishState": "succeeded" if manifest["status"] == "done" else manifest["status"], **summary}
    task.update("batch-publish", details=details, resumable=True)
    return details


def batch_receipt(path: Path, task_id: str, digest: str) -> dict:
    directory_identity(path.parent)
    info = _source_file(path)
    if info.st_size > _BATCH_MAX:
        raise ValueError("Invalid batch receipt size")
    with path.open("rb") as handle:
        raw = handle.read(_BATCH_MAX + 1)
    if not digest or hashlib.sha256(raw).hexdigest() != digest:
        raise ValueError("Batch receipt differs from the committed intent")
    record = json.loads(raw)
    if not isinstance(record, dict) or record.get("version") != 1 or record.get("taskId") != task_id:
        raise ValueError("Batch receipt does not belong to this task")
    return record


def verify_batch_publication(task_id: str, details: dict) -> Path:
    path = Path(details["batchTarget"])
    record = batch_receipt(path, task_id, details["receiptDigest"])
    expected = "done" if details["batchFinishState"] == "succeeded" else details["batchFinishState"]
    if record.get("status") != expected:
        raise ValueError("Batch receipt doesn't match the saved outcome")
    return path


def publish_batch_intent(task, details: dict) -> Path:
    target = Path(details["batchTarget"])
    if os.path.lexists(target):
        return verify_batch_publication(task.id, details)
    intent = _intent_path(task)
    batch_receipt(intent, task.id, details["receiptDigest"])
    raw = intent.read_bytes()
    if hashlib.sha256(raw).hexdigest() != details["receiptDigest"]:
        raise ValueError("Batch intent changed")
    target.parent.mkdir(parents=True, exist_ok=True)
    parent_id = directory_identity(target.parent)
    prefix = f".maw-incomplete-batch-{task.id}-"
    if sum(path.name.startswith(prefix) for path in target.parent.iterdir()) >= 2:
        raise ValueError("Earlier incomplete reports remain; move them aside before retrying")
    descriptor, name = tempfile.mkstemp(prefix=prefix, dir=target.parent)
    staged = Path(name)
    with os.fdopen(descriptor, "wb") as handle:
        handle.write(raw)
        handle.flush()
        os.fsync(handle.fileno())
    batch_receipt(staged, task.id, details["receiptDigest"])
    _assert_identity(target.parent, parent_id)
    _rename_no_replace(staged, target)
    _sync_directory(target.parent)
    return verify_batch_publication(task.id, details)
