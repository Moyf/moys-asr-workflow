"""Host-only scope and receipts. Never serialize a task/plan into a model or HTTP request.

The host assigns snapshot-local bijective aliases for absent/oversized cue IDs,
checks identity, permissions, values, conflicts and selection, then commits
accepted changes (all or none for atomic). Pass only local review codes as
reason, never add_review content. Launcher extensions have no wire mapping.
"""

import re

_ID = re.compile(r"[A-Za-z0-9_-]{1,128}")
_REASON = re.compile(r"[a-z0-9_]{1,80}")
# Match String.trim(), including BOM, without normalizing nonblank IDs.
_SPACE = "\t\n\v\f\r \xa0\u1680\u2028\u2029\u202f\u205f\u3000\ufeff" + "".join(map(chr, range(0x2000, 0x200B)))
_ACTIONS = ("replace_text", "set_color", "add_review", "add_marker", "add_gap", "bind_sticker")
_LOCAL = ("resegment", "inline_bold", "inline_color", "translate")
_CHOICES = {
    "host": ("launcher", "editor"),
    "trigger": ("pipeline", "direct"),
    "source": ("internal", "external"),
    "policy": ("partial", "atomic"),
}


def _id(value, limit=128):
    if not isinstance(value, str) or len(value) > limit or not _ID.fullmatch(value):
        raise ValueError("invalid_id")
    return value


def _key(ref):
    if not isinstance(ref, dict):
        return None
    pair = ref.get("track_id"), ref.get("segment_id")
    for part in pair:
        if not isinstance(part, str) or len(part) > 160 or not part.strip(_SPACE):
            return None
        if len(part.encode("utf-16-le", "surrogatepass")) > 320:
            return None
    return pair


def create_ai_task(fields):
    """Copy the known fields only. Context and targets must be disjoint."""
    if not isinstance(fields, dict):
        raise ValueError("invalid_task")
    task = {name: _id(fields.get(name)) for name in ("taskId", "snapshotId")}
    for name, choices in _CHOICES.items():
        if fields.get(name) not in choices:
            raise ValueError("invalid_task")
        task[name] = fields[name]
    seen = set()
    for name in ("targets", "context"):
        refs = fields.get(name, [] if name == "context" else None)
        if not isinstance(refs, list):
            raise ValueError("invalid_task")
        task[name] = []
        for ref in refs:
            key = _key(ref)
            if key is None:
                raise ValueError("invalid_ref")
            if key in seen:
                raise ValueError("duplicate_ref")
            seen.add(key)
            task[name].append({"track_id": key[0], "segment_id": key[1]})
    return task


def _skip(item_id, reason):
    return {"id": item_id, "status": "skipped", "reason": reason}


def plan_ai_task(task, candidates):
    """Require unambiguous receipt IDs. Atomic plans need one item per target."""
    task = create_ai_task(task)
    if not isinstance(candidates, list):
        raise ValueError("invalid_candidates")
    targets = {_key(ref) for ref in task["targets"]}
    atomic = task["policy"] == "atomic"
    local = task["host"] == "launcher" and task["source"] == "internal"
    ids, seen = set(), set()
    accepted, results = [], []
    for item in candidates:
        if not isinstance(item, dict):
            raise ValueError("invalid_candidates")
        item_id = _id(item.get("id"), 64)
        if item_id in ids:
            raise ValueError("duplicate_id")
        ids.add(item_id)
        key, action = _key(item.get("target")), item.get("action")
        reason = item.get("reason", "")
        if reason != "":
            if not isinstance(reason, str) or not _REASON.fullmatch(reason):
                reason = "invalid_operation"
        elif action not in _ACTIONS and not (local and action in _LOCAL):
            reason = "unsupported_action"
        elif key not in targets:
            reason = "outside_scope"
        else:
            operation = key if atomic else (key, action)
            if operation in seen:
                reason = "duplicate_operation"
            seen.add(operation)
        if reason:
            results.append(_skip(item_id, reason))
        else:
            accepted.append(item_id)
            results.append({"id": item_id, "status": "pending"})

    if atomic and (len(accepted) != len(targets) or len(accepted) != len(results)):
        results = [_skip(r["id"], r.get("reason", "atomic_incomplete")) for r in results]
        accepted = []
    return {"policy": task["policy"], "acceptedIds": accepted, "results": results}


def finish_ai_task(batch_id, plan, applied_ids):
    """Use the original local plan and IDs actually committed by the host."""
    _id(batch_id)
    if not isinstance(plan, dict) or plan.get("policy") not in _CHOICES["policy"]:
        raise ValueError("invalid_plan")
    accepted, rows = plan.get("acceptedIds"), plan.get("results")
    if not isinstance(accepted, list) or not isinstance(rows, list):
        raise ValueError("invalid_plan")
    if not isinstance(applied_ids, list):
        raise ValueError("invalid_applied_ids")
    applied = {_id(i, 64) for i in applied_ids}
    if len(applied) != len(applied_ids):
        raise ValueError("duplicate_id")
    pending, results, seen = [], [], set()
    for row in rows:
        if not isinstance(row, dict):
            raise ValueError("invalid_plan")
        item_id = _id(row.get("id"), 64)
        if item_id in seen:
            raise ValueError("duplicate_id")
        seen.add(item_id)
        if row.get("status") == "pending" and "reason" not in row:
            pending.append(item_id)
            results.append({"id": item_id, "status": "applied"} if item_id in applied
                           else _skip(item_id, "not_applied"))
        elif row.get("status") == "skipped" and isinstance(row.get("reason"), str) and _REASON.fullmatch(row["reason"]):
            results.append(_skip(item_id, row["reason"]))
        else:
            raise ValueError("invalid_plan")
    if pending != accepted:
        raise ValueError("invalid_plan")
    if not applied.issubset(pending):
        raise ValueError("unapproved_id")
    if plan["policy"] == "atomic" and applied and len(applied) != len(rows):
        raise ValueError("atomic_incomplete")
    return {"batchId": batch_id, "status": "applied" if applied else "skipped", "results": results}
