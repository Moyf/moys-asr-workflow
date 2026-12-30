"""Shared desktop AI batching. Keep document writes and progress callbacks on the owner thread."""
from __future__ import annotations

from collections import deque
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait
from contextlib import ExitStack
from contextvars import ContextVar, copy_context
from dataclasses import dataclass
from pathlib import Path
import time

from maw.file_mutex import file_mutex

DEFAULT = 5
MAX = 10
attempt_id = ContextVar("ai_batch_attempt", default=None)
batch_number = ContextVar("ai_batch_number", default=0)


def _limit(value, *, inherit=False):
    if type(value) is not int or not (0 if inherit else 1) <= value <= MAX:
        raise ValueError("AI parallelism must be an integer from 1 to 10")
    return value


def _read(value, default):
    return int(value) if value in {str(n) for n in range(1, MAX + 1)} else default


def preferences(values, prefix):
    return {
        "defaultParallelism": _read(values.get("MAW_AI_PARALLELISM"), DEFAULT),
        "providerParallelism": _read(values.get(f"{prefix}_PARALLELISM"), 0),
        "reduceOnLimit": values.get("MAW_AI_REDUCE_ON_LIMIT") != "0",
    }


def updates(payload, prefix):
    result = {}
    if "defaultParallelism" in payload:
        result["MAW_AI_PARALLELISM"] = str(_limit(payload["defaultParallelism"]))
    if "providerParallelism" in payload:
        result[f"{prefix}_PARALLELISM"] = str(_limit(payload["providerParallelism"], inherit=True))
    if "reduceOnLimit" in payload:
        if type(payload["reduceOnLimit"]) is not bool:
            raise ValueError("Invalid rate limit option")
        result["MAW_AI_REDUCE_ON_LIMIT"] = str(int(payload["reduceOnLimit"]))
    return result


@dataclass(frozen=True)
class BatchPolicy:
    limit: int = 1
    reduce: bool = True
    slots: Path | None = None

    def __post_init__(self):
        _limit(self.limit)


def policy(env_path, provider_id):
    from maw.app_paths import default_app_data_root
    from maw.gui_config import load_env
    from maw.postprocess_llm import preset_by_id

    prefix = preset_by_id(provider_id).env_prefix
    prefs = preferences(load_env(env_path), prefix)
    return BatchPolicy(prefs["providerParallelism"] or prefs["defaultParallelism"],
                       prefs["reduceOnLimit"], default_app_data_root() / "ai-slots" / prefix)


def _check(cancel):
    if cancel and cancel():
        from maw.postprocess_llm import LlmClientError
        raise LlmClientError("操作已取消。", category="cancelled", operation="completion")


def provider_slot(config, cancel):
    """Share the provider budget between processes without storing any request data."""
    stack = ExitStack()
    if config.slots is None:
        return stack
    while True:
        _check(cancel)
        for n in range(config.limit):
            try:
                stack.enter_context(file_mutex(config.slots / f"{n}.lock"))
            except TimeoutError:
                continue
            return stack
        time.sleep(.05)


def run_batches(items, worker, config, *, cancel=None, started=None, finished=None, failed=None, throttled=None, recover=None):
    """Return results in input order; publish validated results as they arrive.

    Stop scheduling on failure, draining the bounded set of in-flight requests.
    A 429 retries only denied batches, once, after draining and reducing concurrency.
    """
    queue = deque(enumerate(items))
    results = [None] * len(queue)
    limit = min(config.limit, len(queue))

    def execute(i, item):
        token = batch_number.set(i + 1)
        attempt = attempt_id.set(object())
        try:
            _check(cancel)
            return worker(item)
        finally:
            attempt_id.reset(attempt)
            batch_number.reset(token)

    def publish(i, item, result):
        results[i] = result
        if finished:
            finished(item, result)

    if limit <= 1:
        for i, item in queue:
            _check(cancel)
            if started:
                started(item)
            try:
                result = execute(i, item)
            except Exception as error:
                if not recover or not recover(error):
                    raise
                result = error
            publish(i, item, result)
        return results

    active = {}
    retry = []
    failure = None
    reduced = False
    with ThreadPoolExecutor(max_workers=limit, thread_name_prefix="maw-ai") as pool:
        while queue or active:
            _check(cancel)
            while queue and not failure and not retry and len(active) < limit:
                _check(cancel)
                i, item = queue.popleft()
                if started:
                    started(item)
                future = pool.submit(copy_context().run, execute, i, item)
                active[future] = (i, item)
            if not active:
                break
            done, _ = wait(active, return_when=FIRST_COMPLETED)
            for future in done:
                i, item = active.pop(future)
                try:
                    value = future.result()
                except Exception as error:
                    if (config.reduce and not reduced and getattr(error, "status_code", None) == 429
                            and getattr(error, "retry_batch", True)):
                        retry.append((i, item))
                        if throttled:
                            throttled(item, max(1, limit // 2))
                    elif recover and recover(error):
                        publish(i, item, error)
                    else:
                        failure = failure or error
                        if failed:
                            failed(item)
                else:
                    publish(i, item, value)
            if retry and not active and not failure:
                reduced = True
                limit = max(1, limit // 2)
                queue.extendleft(reversed(retry))
                retry.clear()
                for _ in range(10):
                    _check(cancel)
                    time.sleep(.1)
    _check(cancel)
    if failure:
        raise failure
    return results
