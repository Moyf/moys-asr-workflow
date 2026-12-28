"""Wire format and local checkpoints for independent subtitle boundary decisions."""

from __future__ import annotations

import hashlib
import json
import time
from collections.abc import Callable, Mapping
from concurrent.futures import ThreadPoolExecutor

from maw.app_paths import default_app_data_root
from maw.postprocess_draft import draft_lines
from maw.postprocess_io import _atomic_write


def local_block(rows: list[dict], number: int) -> dict:
    units = []
    cuts = []
    for row in rows:
        for item in row["items"]:
            units.append([len(units) + 1, item["text"]])
        cuts.append(len(units))
    return {
        "block": number,
        "before": rows[0].get("contextBefore", ""),
        "units": units,
        "cuts": cuts[:-1],
        "after": rows[-1].get("contextAfter", ""),
    }


def _unique(pairs):
    # A duplicate block ID or field invalidates just that decision. No valid
    # field accepts null, and an ambiguous value must never be used.
    result = {}
    for key, value in pairs:
        result[key] = None if key in result else value
    return result


def decode_edits(response: Mapping, count: int) -> dict:
    draft = response.get("draft")
    if not isinstance(draft, str):
        raise ValueError("缺少断句编辑结果")
    try:
        data = json.loads("\n".join(draft_lines(draft)), object_pairs_hook=_unique)
    except (json.JSONDecodeError, RecursionError) as exc:
        raise ValueError("需要完整的 JSON 对象") from exc
    if not isinstance(data, dict):
        raise ValueError("断句结果必须为对象")
    if count == 1:
        if any(value is None for value in data.values()):
            raise ValueError("断句结果含重复字段或空值")
        return {"1": data}
    if not set(data) <= {str(i + 1) for i in range(count)}:
        raise ValueError("包含未知区块")
    return data


def normalize_edits(block: dict, edit: object) -> dict:
    if isinstance(edit, dict) and set(edit) == {"cuts"}:
        cuts = edit["cuts"]
        if (
            not isinstance(cuts, list)
            or any(type(i) is not int or not 0 < i < len(block["units"]) for i in cuts)
            or cuts != sorted(set(cuts))
        ):
            raise ValueError("cuts 只接受递增、不重复的内部断点编号")
        original = set(block["cuts"])
        return {"add": sorted(set(cuts) - original), "remove": sorted(original - set(cuts))}
    if not isinstance(edit, dict) or set(edit) != {"add", "remove"}:
        raise ValueError("每块必须提供 cuts 数组")
    original = set(block["cuts"])
    last = len(block["units"])
    for name, values in edit.items():
        if (
            not isinstance(values, list)
            or any(type(i) is not int or not 0 < i <= last for i in values)
            or values != sorted(set(values))
        ):
            raise ValueError(f"{name} 只接受递增、不重复的合法断点编号")
    add, remove = set(edit["add"]), set(edit["remove"])
    if add & remove or not remove <= original:
        raise ValueError("只能移除已有内部断点，不能同时新增和移除同一位置")
    # Reasserting a retained cut or the implicit tail cannot change the result.
    # A reply consisting solely of such positions is not an explicit no-op.
    new = add - original - {last}
    if add and not new and not remove:
        raise ValueError("没有有效改动，保留原断句请返回两个空数组")
    return {"add": sorted(new), "remove": edit["remove"]}


def resolve_edits(block: dict, edit: object) -> list[int]:
    edit = normalize_edits(block, edit)
    ends = (set(block["cuts"]) - set(edit["remove"])) | set(edit["add"])
    return sorted(ends) + [len(block["units"])]


class BoundaryCheckpoint:
    """Only store validated edits, never subtitle text, prompts or credentials."""

    def __init__(self, profile, prompt, sources, batches, warnings):
        self.path = None
        self.edits = {}
        self.warnings = warnings
        if not profile:
            return
        signature = json.dumps(
            ["edits-v1", profile, prompt, sources, batches],
            ensure_ascii=False,
            sort_keys=True,
        ).encode("utf-8")
        digest = hashlib.sha256(signature).hexdigest()
        self.path = default_app_data_root() / "resegment" / (digest + ".json")
        try:
            data = json.loads(self.path.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                self.edits = data
        except FileNotFoundError:
            pass
        except (OSError, ValueError, RecursionError):
            warnings.append("断句进度不可读，已从头开始。")

    def save(self, number: int, edit: dict) -> None:
        # Valid replies remain usable in this run even if the cache is read-only.
        self.edits[str(number)] = edit
        self.flush()

    def flush(self) -> None:
        if not self.path:
            return
        payload = json.dumps(self.edits, separators=(",", ":"))
        for attempt in range(2):
            try:
                _atomic_write(self.path, payload)
                return
            except OSError:
                if attempt == 0:
                    # A brief file lock should not disable checkpoints for the whole job.
                    time.sleep(0.05)
        self.warnings.append("无法保存断句进度，本次继续处理。")
        self.path = None


def _pack(number, batches, checkpoint, *, stop=None):
    """Combine at most four small blocks, without joining their editable cuts."""
    from maw.postprocess import (
        MAX_LLM_CUES_PER_REQUEST,
        MAX_LLM_INPUT_CHARS_PER_REQUEST,
    )

    from maw.postprocess_resegment import request_block

    pack = []
    chars = cues = 0
    group = batches[number - 1][0].get("packGroup") if number <= len(batches) else None
    for index in range(number, min(number + 4, len(batches) + 1)):
        if index == stop:
            break
        batch = batches[index - 1]
        if batch[0].get("packGroup") != group:
            break
        size = sum(len(row["items"]) for row in batch)
        if size == 1 or str(index) in checkpoint.edits:
            break
        cues += len(batch)
        chars += sum(len(row["text"]) for row in batch)
        large = group is None and (size > 32 or len(batch) > 6)
        if pack and (
            large
            or cues > MAX_LLM_CUES_PER_REQUEST
            or chars > MAX_LLM_INPUT_CHARS_PER_REQUEST
        ):
            break
        pack.append(request_block(batch, len(pack) + 1))
        if large:
            break
    return pack


def _instruction(prompt: str, packed: list) -> str:
    if len(packed) == 1:
        return prompt
    return prompt + (
        "\n本次为多块。最外层必须是 JSON 对象，键为各 block 编号的字符串，"
        "每块恰好一个含 cuts 数组的对象，不能省略未改动的块。各块编号独立。"
    )


class BoundaryRequests:
    """One foreground call and at most one speculative call, consumed in source order."""

    def __init__(self, complete: Callable, pack: bool, pool: ThreadPoolExecutor):
        self.complete = complete
        self.pack = pack
        self.pool = pool
        self.pending = {}
        self.ahead = None
        self.parallel = False
        self.throttled = False
        self.calls = 0

    def fetch(self, number, attempt, prompt, batches, checkpoint, trace):
        from maw.postprocess_resegment import request_block

        if number in self.pending:
            return None
        if self.ahead and self.ahead[0] == number:
            _, blocks, future = self.ahead
            self.ahead = None
        else:
            future = None
            blocks = (
                _pack(number, batches, checkpoint, stop=self.ahead[0] if self.ahead else None)
                if self.pack and attempt == 1
                else [request_block(batches[number - 1], 1)]
            )
        instruction = _instruction(prompt, blocks)
        trace.start(number, attempt, instruction, blocks)
        if future is not None:
            response = future.result()
        else:
            if (
                self.pack
                and self.parallel
                and not self.throttled
                and attempt == 1
                and not self.ahead
            ):
                following = number + len(blocks)
                extra = _pack(following, batches, checkpoint)
                if extra:
                    self.calls += 1
                    task = self.pool.submit(
                        self.complete, _instruction(prompt, extra), extra
                    )
                    self.ahead = following, extra, task
            self.calls += 1
            response = self.complete(instruction, blocks)
        trace.update(response=response)
        return response, len(blocks)

    def decode(self, number, reply):
        if reply is None:
            return self.pending.pop(number)
        response, count = reply
        try:
            edits = decode_edits(response, count)
        except ValueError:
            # A provider unable to return the multi-block envelope should not
            # pay for another failed envelope on each remaining block.
            if count > 1:
                self.pack = False
            raise
        for offset in range(1, count):
            self.pending[number + offset] = edits.get(str(offset + 1))
        return edits.get("1")
