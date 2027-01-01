"""Time-safe subtitle text post-processing."""

from __future__ import annotations

import copy
import difflib
import re
import unicodedata
from collections.abc import Callable, Collection, Mapping, Sequence
from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import Final

from maw import ai_batches
from maw.project_mutations import replace_main_segments
from maw.project_tracks import get_main_track, get_tracks_by_role, iter_segments
from maw.language import normalize_language_code
from maw.launcher_ai_task import LauncherTask, translation_receipt
from maw.output_naming import TRANSLATION_TARGET_NAMES, translation_marker_name
from maw.postprocess_io import (
    OutputMode, SourceChangedError, SubtitleArtifact, read_project, read_srt, source_digest, verify_source, write_artifacts,
)
from maw.postprocess_annotations import ANNOTATION_PROMPT, validate_annotations, write_annotations
from maw.postprocess_llm import LlmClientError
from maw.project import normalize_project
from maw.postprocess_translation import (
    INLINE_STYLE_FIELDS, attach_translation_project, restore_visible_styles, translation_style_change,
    visible_translation_source,
)
from maw.project_preview import JsonDict, JsonValue
from maw.text_conversion import TextConversion, apply_text_conversion
from maw.speaker_identity import can_merge_speaker_segments


PROOFREAD_INSTRUCTION = (
    "\n校对时优先逐条修正；不要为了拼出长句而合并多条字幕。"
    "合并时 source_ids 必须列出文字涉及的全部源字幕 ID，不得吞入未声明字幕的文字。"
    "输入条目可能带有 no_merge_before: true，表示其前方是不可跨越的合并边界。"
    "可以参考边界两侧的语境，但禁止在同一个输出组中包含边界两侧的字幕 ID。"
)


@dataclass(frozen=True, slots=True)
class Replacement:
    source: str
    target: str


@dataclass(frozen=True, slots=True)
class FixedProcessRequest:
    project_path: Path | None
    srt_path: Path | None
    output_mode: OutputMode
    replacements: tuple[Replacement, ...]
    output_directory: Path | None = None
    media_path: Path | None = None
    conversion: TextConversion = TextConversion.OFF


# Kept as a source-compatible alias for integrations and saved callers using the
# old "fixed replacement" name. The user-facing operation is now fixed process.
ReplacementRequest = FixedProcessRequest


@dataclass(frozen=True, slots=True)
class LlmPostprocessRequest:
    project_path: Path | None
    srt_path: Path | None
    output_mode: OutputMode
    operation: str
    custom_prompt: str
    task_prompt: str | None = None
    output_directory: Path | None = None
    media_path: Path | None = None
    merge_bilingual: bool = False
    embed_translations: bool = False
    bilingual_line_order: str = ""
    generate_comparison: bool = False
    max_chars: int = 0
    skip_target_language: bool = True
    trigger: str = "direct"
    review: Callable[[dict], dict] | None = field(default=None, repr=False, compare=False)
    diagnostic_provider: str = ""
    diagnostic_model: str = ""
    diagnostic_reasoning_mode: str = ""
    diagnostic_secret: str = field(default="", repr=False)
    # Non-secret transport identity. Legacy callbacks use the original cue protocol.
    boundary_profile: tuple[str, ...] = ()
    pack_boundaries: bool = False
    limit_mode: str = ""
    asr_max_len: int = 18
    asr_max_words: int = 13
    batches: ai_batches.BatchPolicy = ai_batches.BatchPolicy()


class PostprocessStepError(RuntimeError):
    """A bounded error from one LLM post-processing step."""

    def __init__(
        self,
        message: str,
        *,
        category: str = "",
        status_code: int | None = None,
        diagnostic: str = "",
        operation: str = "",
    ) -> None:
        super().__init__(message)
        self.category = category
        self.status_code = status_code
        self.diagnostic = diagnostic
        self.operation = operation


LlmComplete = Callable[[str, list[dict[str, JsonValue]]], Mapping[str, JsonValue]]
LlmStatus = Callable[[str, Mapping[str, int]], None]

PROMPTS: Final[dict[str, str]] = {
    "proofread": "校对字幕中的错别字、漏字和明显识别错误，不扩写事实。",
    "resegment": "重新整理句子的字幕拆分。可以合并或拆分连续字幕，但不得删除内容。",
    "translate_en": "翻译为自然英文。必须保持原字幕的段数、顺序和每段时间范围，一条输入字幕只能对应一条输出字幕；不得合并、拆分或重排相邻字幕。",
    "translate_zh": "翻译为自然中文。必须保持原字幕的段数、顺序和每段时间范围，一条输入字幕只能对应一条输出字幕；不得合并、拆分或重排相邻字幕。",
    "custom": "按照用户指令处理字幕文本。",
}

SAFE_SCALARS: Final = ("speaker", "disabled")
VISUAL_FIELDS: Final = ("sticker_group_id", "color_group_id")
# Structured subtitle output is considerably longer than the input text.  Keep
# requests small enough that a model has room to return every ID, especially
# for one-to-one translation where an omitted final cue would make the result
# unusable as a secondary subtitle track.
MAX_LLM_CUES_PER_REQUEST: Final = 40
MAX_LLM_INPUT_CHARS_PER_REQUEST: Final = 4000
MAX_LLM_WARNING_TEXT_CHARS: Final = 240
MAX_SINGLE_CUE_TRANSLATION_ATTEMPTS: Final = 2
MAX_TRANSLATION_REPAIR_REQUESTS_PER_BATCH: Final = 32
# 翻译组合产物（双语合一 / 回填）在文件名中的标记 ID 与 zh 界面显示名都识别：
# 旧版英文命名（clip.translate-zh-bilingual / clip.translate-zh-backfill / 中间产物带
# .bilingual 段）与 zh 界面本地化命名（clip.翻译为中文.双语合一 / .回填 等）再次进入
# 翻译时必须被拦截。
BILINGUAL_ARTIFACT_MARKER: Final = "bilingual"
BACKFILL_ARTIFACT_MARKER: Final = "backfill"
_TRANSLATION_COMBINED_MARKER_NAMES: Final[tuple[str, ...]] = tuple(
    name
    for marker in (BILINGUAL_ARTIFACT_MARKER, BACKFILL_ARTIFACT_MARKER)
    for name in (marker, translation_marker_name(marker, lang="zh"))
)
BILINGUAL_ARTIFACT_PATTERN: Final[re.Pattern[str]] = re.compile(
    rf"(?:^|[.-])(?:{'|'.join(re.escape(name) for name in _TRANSLATION_COMBINED_MARKER_NAMES)})(?:-\d+)?$"
)
TIMING_FIELDS: Final = ("start", "end", "text", "items")
ONE_TO_ONE_TRANSLATION_OPERATIONS: Final = frozenset({"translate_en", "translate_zh"})
PROOFREAD_MERGE_GAP_MS: Final = 2000
PROOFREAD_MERGE_SPAN_MS: Final = 10000
# 仅在有明确中文来源且全文无日/韩文字时使用占比；汉字本身不能区分中日文。
CJK_TARGET_RATIO_THRESHOLD: Final[float] = 0.7
_CJK_CHAR_PATTERN: Final[re.Pattern[str]] = re.compile(r"[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]")
_LATIN_CHAR_PATTERN: Final[re.Pattern[str]] = re.compile(r"[A-Za-z]")
_ANY_LETTER_PATTERN: Final[re.Pattern[str]] = re.compile(r"[^\W\d_]", re.UNICODE)
_JAPANESE_KOREAN_PATTERN: Final[re.Pattern[str]] = re.compile(
    r"[\u3040-\u30ff\u31f0-\u31ff\uff66-\uff9f"
    r"\U0001aff0-\U0001afff\U0001b000-\U0001b16f"
    r"\u1100-\u11ff\u3130-\u318f\ua960-\ua97f\uac00-\ud7af\ud7b0-\ud7ff\uffa0-\uffdc]"
)


@dataclass(slots=True)
class _TranslationRepairBudget:
    """Bound follow-up requests and retain the complete unfinished ID set."""

    cue_ids: tuple[str, ...]
    limit: int = MAX_TRANSLATION_REPAIR_REQUESTS_PER_BATCH
    used: int = 0
    resolved_ids: set[str] = field(default_factory=set)

    def record(self, batch: Sequence[Mapping[str, JsonValue]], skipped: Collection[str]) -> None:
        skipped_set = set(skipped)
        self.resolved_ids.update(
            str(cue["id"])
            for cue in batch
            if str(cue["id"]) not in skipped_set
        )

    def consume(self, *, batch_number: int, total_batches: int) -> None:
        if self.used >= self.limit:
            unfinished = tuple(cue_id for cue_id in self.cue_ids if cue_id not in self.resolved_ids)
            unfinished_text = "、".join(unfinished) or "（无法确定）"
            message = (
                f"第 {batch_number}/{total_batches} 批翻译补救请求已达到上限（{self.limit} 次），"
                f"未完成 cue ID：{unfinished_text}。未写出输出产物。"
            )
            raise ValueError(message)
        self.used += 1


# 简繁转换方向对应的产物 operation 名：全部繁体变体共用 "traditional"，
# 文件名后缀只区分「转简体 / 转繁体」两个方向。
FIXED_CONVERSION_OPERATIONS: Final[dict[TextConversion, str]] = {
    TextConversion.TO_SIMPLIFIED: "simplified",
    TextConversion.TO_TRADITIONAL: "traditional",
    TextConversion.TO_TRADITIONAL_TW: "traditional",
    TextConversion.TO_TRADITIONAL_TWP: "traditional",
    TextConversion.TO_TRADITIONAL_HK: "traditional",
}


def fixed_process_operation(replacements: tuple[Replacement, ...], conversion: TextConversion) -> str:
    """按固定替换实际启用的部分计算产物 operation。

    批量替换规则非空计 "replace"，转换方向非 off 计对应方向；两者以点连接。
    都未启用时返回空串，调用方应跳过该步骤，不写出文件也不加后缀。
    """
    parts: list[str] = []
    if any(entry.source for entry in replacements):
        parts.append("replace")
    direction = FIXED_CONVERSION_OPERATIONS.get(conversion)
    if direction is not None:
        parts.append(direction)
    return ".".join(parts)


def run_fixed_process(request: FixedProcessRequest) -> SubtitleArtifact:
    project, source_project, source_srt = _load_input(request.project_path, request.srt_path)
    operation = fixed_process_operation(request.replacements, request.conversion)
    if not operation:
        return SubtitleArtifact(
            source_project_path=source_project,
            source_srt_path=source_srt,
            project_path=None,
            srt_path=None,
            warnings=("固定替换未启用批量替换或简繁转换，已跳过该步骤。",),
        )
    segments = _segments(project)
    for segment in segments:
        original = segment.get("text")
        if not isinstance(original, str):
            continue
        processed = original
        for entry in request.replacements:
            if entry.source:
                processed = processed.replace(entry.source, entry.target)
        if processed != original:
            reconciled_items = _reconcile_fixed_replacements(
                original,
                segment.get("items"),
                request.replacements,
            )
            if reconciled_items is None:
                _ = segment.pop("items", None)
            else:
                segment["items"] = list[JsonValue](reconciled_items)

        # Convert through the project helper so standalone and pipeline runs
        # share the same OpenCC behavior. Item timing is retained when each
        # item maps independently and the converted items reconstruct the cue.
        holder: JsonDict = {"text": processed}
        if segment.get("items") is not None:
            holder["items"] = segment["items"]
        _ = apply_text_conversion([holder], request.conversion)
        converted = str(holder["text"])
        if "items" in holder:
            segment["items"] = holder["items"]
        else:
            _ = segment.pop("items", None)
        if converted != original:
            segment["text"] = converted
    return _write(
        project,
        source_project,
        source_srt,
        operation,
        request.output_mode,
        output_directory=request.output_directory,
        media_path=request.media_path,
    )


def run_fixed_replacement(request: ReplacementRequest) -> SubtitleArtifact:
    """Compatibility wrapper for the pre-1.4 fixed-replacement API."""

    return run_fixed_process(request)


# 可降级为「保留原文」的瞬时请求失败：连接 / 超时类网络错误，以及服务端
# 瞬时状态（408 请求超时、429 限流、5xx 网关或服务错误）。鉴权 / 配置类
# 4xx 与协议错误不降级——降级会静默写出未处理的结果，掩盖真正的问题。
TRANSIENT_LLM_HTTP_STATUS = frozenset({408, 429})


def _is_transient_llm_failure(error: LlmClientError | PostprocessStepError) -> bool:
    if error.category == "network":
        return True
    if error.category == "provider_response" and error.status_code is not None:
        return error.status_code in TRANSIENT_LLM_HTTP_STATUS or 500 <= error.status_code <= 599
    return False


def run_llm_postprocess(
    request: LlmPostprocessRequest,
    *,
    complete: LlmComplete,
    on_status: LlmStatus | None = None,
    is_cancelled: Callable[[], bool] | None = None,
    begin_commit: Callable[[], bool] | None = None,
) -> SubtitleArtifact:
    if request.operation == "resegment":
        from maw.postprocess_resegment import run_resegment
        return run_resegment(request, complete=complete, on_status=on_status, is_cancelled=is_cancelled, begin_commit=begin_commit)
    if request.review is not None:
        # Failure traces include the original text and complete model responses.
        return _run_llm_postprocess(request, complete=complete, on_status=on_status,
                                    is_cancelled=is_cancelled, begin_commit=begin_commit)
    from maw.postprocess_llm_diagnostics import LlmFailureTrace

    trace = LlmFailureTrace(complete, request.project_path or request.srt_path, request.output_directory, request.operation)
    trace.metadata = {"provider": request.diagnostic_provider, "model": request.diagnostic_model,
                      "reasoning_mode": request.diagnostic_reasoning_mode, "secret": request.diagnostic_secret}
    try:
        artifact = _run_llm_postprocess(request, complete=trace, on_status=on_status, is_cancelled=is_cancelled, begin_commit=begin_commit)
        if request.operation == "proofread" and request.output_directory is not None:
            try:
                path = trace.success(provider=request.diagnostic_provider, model=request.diagnostic_model,
                                     reasoning_mode=request.diagnostic_reasoning_mode, secret=request.diagnostic_secret)
                if path:
                    artifact = replace(artifact, diagnostic_path=path)
            except (OSError, ValueError, UnicodeError):
                artifact = replace(artifact, warnings=(*artifact.warnings, "校对诊断记录保存失败，结果仍已写出。"))
        return artifact
    except Exception as error:
        hint = trace.failure(error)
        if hint:
            if isinstance(error, LlmClientError):
                raise replace(error, message=f"{error}\n{hint}") from error
            if isinstance(error, PostprocessStepError):
                raise _postprocess_step_error(f"{error}\n{hint}", error) from error
            if isinstance(error, SourceChangedError):
                raise SourceChangedError(f"{error}\n{hint}") from error
            if isinstance(error, ValueError):
                raise ValueError(f"{error}\n{hint}") from error
        raise


def _run_llm_postprocess(
    request: LlmPostprocessRequest,
    *,
    complete: LlmComplete,
    on_status: LlmStatus | None,
    is_cancelled: Callable[[], bool] | None,
    begin_commit: Callable[[], bool] | None,
) -> SubtitleArtifact:
    _raise_if_cancelled(is_cancelled)
    _notify_status(on_status, "toolbox_status_reading")
    strict_translation = request.operation in ONE_TO_ONE_TRANSLATION_OPERATIONS
    proofread = request.operation == "proofread"
    scoped = strict_translation or proofread or request.review is not None
    source_path = request.project_path or request.srt_path
    if scoped and source_path:
        source_path = source_path.expanduser().resolve()
    # Leave invalid input diagnostics to the normal project/SRT reader.
    before = source_digest(source_path) if (
        scoped and source_path and (request.review is not None or (
            source_path.suffix.lower() in {".json", ".mosp", ".srt"} and source_path.is_file()
        ))
    ) else None
    try:
        project, source_project, source_srt = _load_input(request.project_path, request.srt_path)
    finally:
        if source_path is not None:
            verify_source(source_path, before)
    operation_prompt = PROMPTS.get(request.operation, PROMPTS["custom"]) if request.task_prompt is None else request.task_prompt.strip()
    custom = request.custom_prompt.strip()
    if strict_translation:
        if request.merge_bilingual and request.embed_translations:
            raise ValueError("「将双语字幕合并为单个字幕」与「只翻译非中文（英文）的字幕」不能同时启用，请只选择一个输出方式。")
        if source_project is None or not get_tracks_by_role(project, "secondary"):
            _reject_recursive_translation_input(source_project, source_srt, request.operation)
    item_aware_resegment = request.operation == "resegment" and _has_complete_items(project)
    system_prompt = _protocol_prompt(
        operation_prompt,
        custom,
        strict_translation=strict_translation,
        item_aware_resegment=item_aware_resegment,
    )
    if proofread:
        system_prompt += PROOFREAD_INSTRUCTION
    system_prompt += ANNOTATION_PROMPT
    original_project = project
    reviewed_translation = strict_translation and request.review is not None
    if reviewed_translation:
        project = visible_translation_source(original_project)
    cues = _llm_cues(project, include_items=item_aware_resegment, include_merge_boundaries=proofread)
    if proofread and not cues:
        raise ValueError("工程没有可校对的字幕，未写出输出产物。")
    preserved_disabled_source_ids: set[str] = set()
    preserved_blank_source_ids: set[str] = set()
    preserved_target_source_ids: set[str] = set()
    if strict_translation and request.review is not None:
        # Bind host state to the original aliases before any filtering.
        # A partial cleanup scope leaves the cue enabled and translatable.
        preserved_disabled_source_ids = {
            str(cue["id"]) for cue, source in zip(cues, _segments(project), strict=True)
            if source.get("disabled") is True
        }
        cues = [cue for cue in cues if str(cue["id"]) not in preserved_disabled_source_ids]
    if strict_translation or proofread:
        preserved_blank_source_ids = {
            str(cue["id"])
            for cue in cues
            if not str(cue.get("text") or "").strip()
        }
        if preserved_blank_source_ids:
            if proofread:
                for previous, current in zip(cues, cues[1:]):
                    if previous["id"] in preserved_blank_source_ids:
                        current["no_merge_before"] = True
            cues = [cue for cue in cues if str(cue["id"]) not in preserved_blank_source_ids]
    if proofread and not cues:
        raise ValueError("工程没有可校对的字幕，未写出输出产物。")
    if strict_translation:
        if cues and request.skip_target_language:
            source_is_chinese = _can_prefilter_chinese(project, cues)
            preserved_target_source_ids = {
                str(cue["id"])
                for cue in cues
                if _is_already_target_language(
                    str(cue.get("text") or ""), request.operation, source_is_chinese=source_is_chinese,
                )
            }
            if preserved_target_source_ids:
                cues = [cue for cue in cues if str(cue["id"]) not in preserved_target_source_ids]
        if not cues:
            if preserved_disabled_source_ids:
                raise ValueError("没有需要翻译的已启用字幕，未写出输出产物。")
            if preserved_target_source_ids:
                target_name = TRANSLATION_TARGET_NAMES["zh"]["zh" if request.operation == "translate_zh" else "en"]
                raise ValueError(
                    f"所有非空字幕已经是{target_name}，没有需要翻译的内容，未写出输出产物。"
                )
            raise ValueError("工程没有可翻译的非空字幕，未写出输出产物。")
    filtered = preserved_disabled_source_ids | preserved_blank_source_ids | preserved_target_source_ids
    task = LauncherTask(
        _segments(project), trigger=request.trigger, translation=strict_translation,
        srt_only=request.output_mode == OutputMode.SRT,
        filtered=filtered,
    ) if scoped else None
    batches = _llm_batches(cues)
    _notify_status(on_status, "toolbox_status_preparing_llm")
    responses: list[Mapping[str, JsonValue]] = []
    skipped_source_ids: set[str] = set()
    response_warnings: list[str] = []
    response_modes: list[str] = []
    degraded_warnings: list[str] = []
    degraded_batches = 0
    degraded_source_ids: set[str] = set()
    failed_proofread_ids: set[str] = set()
    proofread_reasons_by_id: dict[str, set[str]] = {}
    work = []
    offset = 0
    for index, batch in enumerate(batches, 1):
        # Adjacent source cues are read-only drift evidence, including at batch boundaries.
        context = cues[max(0, offset - 1):offset + len(batch) + 1] if proofread else ()
        work.append((index, batch, context))
        offset += len(batch)

    def process(item):
        index, batch, context = item
        local_failed = set()
        signals = set()
        first_id = batch[0]["id"] if batch else "?"
        last_id = batch[-1]["id"] if batch else "?"
        try:
            if strict_translation:
                repair_budget = _TranslationRepairBudget(tuple(str(cue["id"]) for cue in batch))
                clean_response, batch_skipped, batch_warnings = _complete_strict_translation_batch(
                    complete, system_prompt, batch, batch_number=index,
                    total_batches=len(batches), repair_budget=repair_budget,
                )
                response_mode = "cues"
            elif proofread:
                clean_response, batch_skipped, batch_warnings, signals = _complete_proofread_batch(
                    complete, system_prompt, batch, context, batch_number=index, failed_ids=local_failed,
                    is_cancelled=is_cancelled,
                )
                response_mode = "cues"
            else:
                response = complete(system_prompt, batch)
                clean_response, batch_skipped, batch_warnings, response_mode = _sanitize_llm_response(
                    response, batch, batch_number=index, strict_translation=False,
                    item_aware_resegment=item_aware_resegment,
                    guard_proofread_merges=request.operation == "proofread",
                )
        except (LlmClientError, PostprocessStepError) as error:
            if error.category == "cancelled":
                raise
            if not _is_transient_llm_failure(error):
                raise _postprocess_step_error(
                    f"第 {index}/{len(batches)} 批（{first_id}–{last_id}）处理失败：{error}", error,
                ) from error
            raise
        except RuntimeError as error:
            raise _postprocess_step_error(
                f"第 {index}/{len(batches)} 批（{first_id}–{last_id}）处理失败：{error}", error,
            ) from error
        return clean_response, response_mode, batch_skipped, batch_warnings, local_failed, signals

    completed = 0

    def report_done(item, result):
        nonlocal completed
        completed += 1
        _notify_status(on_status, "toolbox_status_llm_batch_done", current=completed, total=len(work))

    results = ai_batches.run_batches(
        work, process, request.batches, cancel=is_cancelled,
        started=lambda item: _notify_status(
            on_status, "toolbox_status_llm_batch", current=item[0], total=len(work),
            **({"completed": completed} if request.batches.limit > 1 and len(work) > 1 else {}),
        ),
        finished=report_done,
        recover=lambda error: isinstance(error, (LlmClientError, PostprocessStepError)) and _is_transient_llm_failure(error),
    )
    for (index, batch, _), result in zip(work, results, strict=True):
        if isinstance(result, Exception):
            first_id, last_id = batch[0]["id"], batch[-1]["id"]
            degraded_batches += 1
            degraded_source_ids.update(str(cue["id"]) for cue in batch)
            degraded_warnings.append(
                f"第 {index}/{len(batches)} 批（{first_id}–{last_id}）网络/服务请求失败，该批字幕保留原文。"
            )
            continue
        clean_response, response_mode, batch_skipped, batch_warnings, local_failed, signals = result
        failed_proofread_ids.update(local_failed)
        if signals:
            for cue in batch:
                proofread_reasons_by_id[str(cue["id"])] = signals
        responses.append(clean_response)
        response_modes.append(response_mode)
        skipped_source_ids.update(batch_skipped)
        response_warnings.extend(batch_warnings)
    if degraded_batches and degraded_batches == len(batches):
        raise ValueError("所有批次的网络/服务请求都失败，字幕没有任何改动，未写出输出产物。")
    if strict_translation and degraded_batches:
        raise ValueError("翻译批次未全部成功，未替换原有副字幕，未写出输出产物。")
    source_ids = {str(cue["id"]) for cue in cues} - degraded_source_ids
    if source_ids and skipped_source_ids >= source_ids and not proofread:
        report = _format_skip_report(skipped_source_ids, response_warnings)
        detail = f"\n{report}" if report else ""
        raise ValueError(f"LLM 没有生成可用字幕，未写出输出产物。{detail}")
    if strict_translation and skipped_source_ids:
        report = _format_skip_report(skipped_source_ids, response_warnings)
        detail = f"\n{report}" if report else ""
        raise ValueError(f"翻译结果仍有遗漏，未写出输出产物。{detail}")
    _notify_status(on_status, "toolbox_status_reorganizing")
    response = _combine_llm_responses(responses)
    # A response that needs human review is still distinct from every
    # request failing before it yielded a decision.
    if failed_proofread_ids and failed_proofread_ids >= source_ids:
        raise ValueError("校对请求失败，没有可用的校对结果，未写出输出产物。")
    if item_aware_resegment and all(mode == "atoms" for mode in response_modes):
        processed, warnings = _apply_llm_atom_groups_with_warnings(
            project,
            response,
            skipped_source_ids=skipped_source_ids | degraded_source_ids,
            preserve_skipped_source_ids=degraded_source_ids,
        )
    elif item_aware_resegment and all(mode == "cues" for mode in response_modes):
        processed, warnings = _apply_llm_groups_with_warnings(
            project,
            response,
            strict_translation=strict_translation,
            skipped_source_ids=skipped_source_ids | degraded_source_ids,
            preserve_skipped_source_ids=degraded_source_ids,
            preserve_items_on_equal_text=False,
            drop_items=True,
        )
        warnings = (
            "模型未返回字词边界，已使用字幕级安全重分句；成功处理的字幕不保留逐词时间码，失败批次原样保留。",
            *warnings,
        )
    elif item_aware_resegment:
        raise ValueError("LLM 分批返回了不一致的字词边界协议，未写出输出产物。")
    else:
        application_skipped_source_ids = skipped_source_ids | degraded_source_ids | filtered
        processed, warnings = _apply_llm_groups_with_warnings(
            project,
            response,
            strict_translation=strict_translation,
            skipped_source_ids=application_skipped_source_ids,
            preserve_skipped_source_ids=application_skipped_source_ids if task else degraded_source_ids,
            launcher_task=task,
            pending_review=request.review is not None,
            preserve_items_on_equal_text=not strict_translation,
            drop_items=strict_translation,
            guard_proofread_merges=request.operation == "proofread",
        )
    if skipped_source_ids:
        warnings = (
            (f"校对未采用结果已保留原文并标记待核查：{len(skipped_source_ids)} 条。" if proofread else _format_skip_summary(skipped_source_ids)),
            *_format_skip_report_lines(response_warnings),
            *warnings,
        )
    else:
        warnings = (*response_warnings, *warnings)
    if degraded_warnings:
        warnings = (*degraded_warnings, *warnings)
    if preserved_disabled_source_ids:
        warnings = (
            f"已保留 {len(preserved_disabled_source_ids)} 条停用字幕，未发送给模型。",
            *warnings,
        )
    if proofread and (proofread_reasons_by_id or degraded_source_ids):
        proofread_review_reasons = {reason for reasons in proofread_reasons_by_id.values() for reason in reasons}
        if degraded_source_ids:
            proofread_review_reasons.add("网络/服务请求失败")
        warnings = (f"校对需人工核查：{'、'.join(sorted(proofread_review_reasons))}；已拆批重试或保留原文。", *warnings)
    elif proofread and any(note["kind"] == "review" for note in response.get("annotations", [])):
        warnings = ("校对需人工核查：模型已标记待确认的字幕。", *warnings)
    if preserved_blank_source_ids:
        warnings = (
            f"{'校对' if proofread else '翻译'}时已跳过并原样保留 {len(preserved_blank_source_ids)} 条空字幕；这些字幕未发送给模型。",
            *warnings,
        )
    if preserved_target_source_ids:
        target_name = TRANSLATION_TARGET_NAMES["zh"]["zh" if request.operation == "translate_zh" else "en"]
        warnings = (
            f"翻译时已跳过并原样保留 {len(preserved_target_source_ids)} 条已是{target_name}的字幕；这些字幕未发送给模型。",
            *warnings,
        )
    if len(batches) > 1:
        warnings = (f"字幕较长，已分批处理（共 {len(batches)} 批）。",) + warnings
    sources_for_notes = {f"c{i:04d}": segment for i, segment in enumerate(_segments(project), 1)}
    # The marker message has a length limit. Local safety/recovery reasons
    # must remain visible even if the model supplies a full-length review.
    task_annotations = []
    for source_id in sorted(degraded_source_ids):
        task_annotations.append({"source_ids": [source_id], "kind": "review", "message": "网络/服务请求失败，本段保留原文，需重试处理。"})
    for source_id, reasons in sorted(proofread_reasons_by_id.items()):
        task_annotations.append({"source_ids": [source_id], "kind": "review", "message": f"校对异常信号：{'、'.join(sorted(reasons))}；请核查本批字幕。"})
    task_annotations.extend(response.get("annotations", []))
    note_warnings = write_annotations(processed, sources_for_notes, task_annotations, request.operation)
    warnings = (*warnings, *note_warnings)
    mode = request.output_mode
    if request.review is not None:
        assert task is not None and source_path is not None and before is not None
        processed, mode, review_warnings = _review_result(
            request, task, project, processed, source_path, before, is_cancelled,
        )
        warnings = (*warnings, *review_warnings)
    project = original_project
    translation_snapshot = copy.deepcopy(processed) if strict_translation else None
    output_operation = request.operation
    if request.merge_bilingual and strict_translation:
        processed = merge_bilingual_project(
            project,
            processed,
            translation_target="zh" if request.operation == "translate_zh" else "en",
            line_order=request.bilingual_line_order,
            reviewed=reviewed_translation,
        )
        output_operation = f"{request.operation}-{BILINGUAL_ARTIFACT_MARKER}"
        warnings = ("已将原始文本和翻译文本合并为单条双语字幕。", *warnings)
    elif request.embed_translations and strict_translation:
        embedded = embed_translated_project(project, processed, reviewed=request.review is not None)
        backfill_warning = translation_backfill_warning(project, embedded)
        if backfill_warning:
            warnings = (backfill_warning, *warnings)
        else:
            processed = embedded
            output_operation = f"{request.operation}-{BACKFILL_ARTIFACT_MARKER}"
            warnings = ("已将翻译结果回填进原字幕，输出为单条字幕。", *warnings)
    if "markers" in (translation_snapshot or {}):
        processed["markers"] = copy.deepcopy(translation_snapshot["markers"])
    srt_project = None
    if translation_snapshot is not None and not output_operation.endswith(f"-{BACKFILL_ARTIFACT_MARKER}"):
        # MOSP is the editable source; only SRT receives translated/stacked text.
        srt_project = processed
        processed = attach_translation_project(
            project, translation_snapshot, reviewed=request.review is not None,
            target="zh" if request.operation == "translate_zh" else "en",
        )
        warnings = (*warnings, "MOSP 保留原文主字幕、字词时间码和可编辑的译文副字幕。")
    _raise_if_cancelled(is_cancelled)
    _notify_status(on_status, "toolbox_status_writing")
    if begin_commit is not None and not begin_commit():
        raise LlmClientError(
            "操作已取消。", category="cancelled", operation="postprocess"
        )
    _raise_if_cancelled(is_cancelled)
    if source_path is not None:
        verify_source(source_path, before)
    artifact = _write(
        processed,
        source_project,
        source_srt,
        output_operation,
        mode,
        warnings,
        output_directory=request.output_directory,
        media_path=request.media_path,
        comparison_source=project if request.generate_comparison else None,
        comparison_translation=translation_snapshot if request.generate_comparison else None,
        reviewed_translation=reviewed_translation,
        bilingual_line_order=request.bilingual_line_order,
        srt_project=srt_project,
        expected_source_digest=before,
    )
    receipt = task.committed() if task else None
    if strict_translation:
        receipt = translation_receipt(receipt, project, processed if artifact.project_path else None)
    return replace(
        artifact, translation_project=translation_snapshot, ai_receipt=receipt,
        translation_source_digest=before if strict_translation else None,
    )


def _review_result(
    request: LlmPostprocessRequest, task: LauncherTask, original: JsonDict, proposed: JsonDict,
    source: Path, digest: str, is_cancelled: Callable[[], bool] | None,
    *, allow_boundaries: bool = False,
) -> tuple[JsonDict, OutputMode, tuple[str, ...]]:
    """One local decision after all model calls, before any output projection."""
    from maw.review_workbench import review_candidate

    review = request.review
    if not callable(review):
        raise LlmClientError("核验会话已关闭。", category="cancelled", operation="postprocess")

    markers_only = False

    def confirm(view: dict) -> dict:
        nonlocal markers_only
        _raise_if_cancelled(is_cancelled)
        verify_source(source, digest)
        try:
            answer = review(view)
        except Exception:
            # Never include callback data or exception text in host diagnostics.
            raise LlmClientError("核验会话已中断。", category="cancelled", operation="postprocess") from None
        _raise_if_cancelled(is_cancelled)
        markers_only = answer == {"action": "markers"}
        return answer

    _raise_if_cancelled(is_cancelled)
    reviewed, decisions, warnings = review_candidate(
        original, proposed, operation=request.operation, review=confirm,
        protected_ids={task.sources[key]["id"] for key in task.locked}, max_chars=request.max_chars,
        allow_boundaries=allow_boundaries,
    )
    _raise_if_cancelled(is_cancelled)
    verify_source(source, digest)
    mode = request.output_mode
    segments = _segments(reviewed)
    if mode == OutputMode.SRT and (
        markers_only or not task.srt_only or reviewed.get("markers") != original.get("markers")
        or any(action in {"inline_bold", "inline_color"} for action, _ in decisions)
        or any(key in cue for rows in (segments, task.sources.values()) for cue in rows for key in INLINE_STYLE_FIELDS)
    ):
        mode = OutputMode.BOTH
        warnings = (*warnings, "已同时生成 MOSP 保存标记和句内样式，SRT 仅保留纯文本。")
    task.srt_only = mode == OutputMode.SRT
    task.authorize_reviewed(decisions, segments)
    return reviewed, mode, warnings


def _raise_if_cancelled(is_cancelled: Callable[[], bool] | None) -> None:
    if is_cancelled is not None and is_cancelled():
        raise LlmClientError(
            "操作已取消。", category="cancelled", operation="postprocess"
        )


BILINGUAL_LINE_ORDERS: Final[frozenset[str]] = frozenset({"", "translation_first", "original_first"})


def merge_bilingual_project(
    source_project: JsonDict,
    translated_project: JsonDict,
    *,
    translation_target: str,
    line_order: str = "",
    reviewed: bool = False,
) -> JsonDict:
    """Combine matching cues into stacked two-line bilingual subtitles.

    ``line_order`` 控制上下行序：空串跟随历史默认（翻译成中文时译文在上，
    翻译成英文时原文在上），``translation_first`` 强制译文在上，
    ``original_first`` 强制原文在上。
    """

    if line_order not in BILINGUAL_LINE_ORDERS:
        raise ValueError("双语行序必须是「译文在上」或「原文在上」。")
    if line_order == "translation_first":
        translation_first = True
    elif line_order == "original_first":
        translation_first = False
    else:
        translation_first = translation_target == "zh"

    source_project, translated_project = normalize_project(source_project), normalize_project(translated_project)
    source_segments = _segments(visible_translation_source(source_project) if reviewed else source_project)
    translated_segments = _segments(translated_project)
    if len(source_segments) != len(translated_segments):
        raise ValueError("双语字幕合并要求翻译前后保持相同的字幕段数。")

    merged_segments: list[JsonValue] = []
    for index, (source, translated) in enumerate(zip(source_segments, translated_segments, strict=True), 1):
        if (
            source.get("id") != translated.get("id")
            or source.get("start") != translated.get("start")
            or source.get("end") != translated.get("end")
        ):
            raise ValueError(f"第 {index} 条翻译结果未保持原字幕时间范围或稳定 ID，无法合并双语字幕。")
        source_text = source.get("text")
        translated_text = translated.get("text")
        if not isinstance(source_text, str) or not isinstance(translated_text, str):
            raise ValueError(f"第 {index} 条字幕缺少有效的原始文本或翻译文本。")
        source_has_text = bool(source_text.strip())
        translated_has_text = bool(translated_text.strip())
        if not source_has_text and not translated_has_text:
            continue
        merged = copy.deepcopy(source)
        if not source_has_text:
            merged["text"] = translated_text
        elif not translated_has_text:
            merged["text"] = source_text
        elif translated_text.strip() == source_text.strip():
            # 目标语言预过滤保留的句子，翻译与原文相同；堆叠会出现重复行。
            merged["text"] = source_text
        elif translation_first:
            merged["text"] = f"{translated_text}\n{source_text}"
        else:
            merged["text"] = f"{source_text}\n{translated_text}"
        _ = merged.pop("items", None)
        merged_segments.append(merged)

    merged_project = copy.deepcopy(source_project)
    # A bilingual merge is intentionally a single-track result.  Do not carry
    # an older extension track into the final project if the input was already
    # a multi-subtitle project. This is a detached export projection, so empty
    # source cues can be dropped without modifying the editable source project.
    merged_project["tracks"] = [track for track in merged_project["tracks"] if track["role"] != "secondary"]
    merged_project["bindings"] = []
    get_main_track(merged_project)["segments"] = merged_segments
    merged_project["bilingual"].pop("active_track_id", None)
    merged_project["bilingual"]["display_mode"] = "main"
    merged_project.pop("extensionSegments", None)
    return normalize_project(merged_project)


def translation_backfill_warning(source_project: JsonDict, embedded_project: JsonDict) -> str | None:
    """Guard majority replacement using the validated, actual backfill result."""
    source_segments = _segments(source_project)
    embedded_segments = _segments(embedded_project)
    replaced = sum(
        source.get("text") != embedded.get("text")
        for source, embedded in zip(source_segments, embedded_segments, strict=True)
    )
    total = len(source_segments)
    if replaced * 2 > total:
        return (
            f"已跳过回填：将替换 {replaced}/{total} 条字幕（超过 50%），疑似整篇翻译场景；"
            "请关闭回填。独立翻译结果已正常保留。"
        )
    return None


def embed_translated_project(
    source_project: JsonDict, translated_project: JsonDict, *, reviewed: bool = False,
) -> JsonDict:
    """把翻译结果回填进原字幕：译句替换对应原文，其余句子逐字节保留。

    与 merge_bilingual_project 的双语堆叠不同，补译回填只输出单条字幕：翻译
    结果与原文相同的句子（含目标语言预过滤保留的句子）完整保留原段（含字词
    时间码）；发生翻译的句子替换文本并丢弃字词时间码。
    """

    source_project, translated_project = normalize_project(source_project), normalize_project(translated_project)
    source_segments = _segments(source_project)
    translated_segments = _segments(translated_project)
    if len(source_segments) != len(translated_segments):
        raise ValueError("翻译回填要求翻译前后保持相同的字幕段数。")

    visible = _segments(visible_translation_source(source_project)) if reviewed else source_segments
    embedded_segments: list[JsonValue] = []
    for index, (source, translated) in enumerate(zip(source_segments, translated_segments, strict=True), 1):
        if (
            source.get("id") != translated.get("id")
            or source.get("start") != translated.get("start")
            or source.get("end") != translated.get("end")
        ):
            raise ValueError(f"第 {index} 条翻译结果未保持原字幕时间范围或稳定 ID，无法回填。")
        source_text = source.get("text")
        translated_text = translated.get("text")
        if not isinstance(source_text, str) or not isinstance(translated_text, str):
            raise ValueError(f"第 {index} 条字幕缺少有效的原文或翻译文本。")
        merged = copy.deepcopy(source)
        shown = visible[index - 1]
        if reviewed and shown["text"] != source_text and translated_text == shown["text"]:
            # Keep hidden words and their exact restoration scopes on same-text backfills.
            if not shown.get("disabled") and translation_style_change(shown, translated):
                restore_visible_styles(source_project, source, translated, merged)
            embedded_segments.append(merged)
            continue
        # A reviewed edit can spell the pre-cut text exactly. Keeping the old
        # word timings would apply the cut a second time during SRT export.
        if translated_text.strip() and translated_text != shown["text"]:
            merged["text"] = translated_text
            _ = merged.pop("items", None)
        if reviewed:
            for key in INLINE_STYLE_FIELDS:
                if key in translated:
                    merged[key] = copy.deepcopy(translated[key])
                else:
                    merged.pop(key, None)
        embedded_segments.append(merged)

    embedded_project = copy.deepcopy(source_project)
    if reviewed and "markers" in translated_project:
        embedded_project["markers"] = copy.deepcopy(translated_project["markers"])
    replace_main_segments(embedded_project, embedded_segments)
    embedded_project["tracks"] = [track for track in embedded_project["tracks"] if track["role"] != "secondary"]
    embedded_project["bindings"] = []
    embedded_project["bilingual"].pop("active_track_id", None)
    embedded_project["bilingual"]["display_mode"] = "main"
    embedded_project.pop("extensionSegments", None)
    return normalize_project(embedded_project)


def _notify_status(on_status: LlmStatus | None, key: str, **details: int) -> None:
    if on_status is not None:
        on_status(key, details)


def _postprocess_step_error(message: str, error: BaseException, *, repair: bool = False) -> PostprocessStepError:
    status_code = getattr(error, "status_code", None)
    if not isinstance(status_code, int):
        status_code = None
    failure = PostprocessStepError(
        message,
        category=str(getattr(error, "category", "") or ""),
        status_code=status_code,
        diagnostic=str(getattr(error, "diagnostic", "") or ""),
        operation=str(getattr(error, "operation", "") or ""),
    )
    # A repair only requested missing rows. Requeuing its parent would resend accepted rows.
    failure.retry_batch = not repair
    return failure


def apply_llm_groups(project: JsonDict, response: Mapping[str, JsonValue]) -> JsonDict:
    processed, _warnings = _apply_llm_groups_with_warnings(normalize_project(project), response)
    return processed


def _llm_batches(cues: list[dict[str, JsonValue]]) -> list[list[dict[str, JsonValue]]]:
    batches: list[list[dict[str, JsonValue]]] = []
    current: list[dict[str, JsonValue]] = []
    current_chars = 0
    for cue in cues:
        cue_chars = len(str(cue["text"]))
        if current and (
            len(current) >= MAX_LLM_CUES_PER_REQUEST
            or current_chars + cue_chars > MAX_LLM_INPUT_CHARS_PER_REQUEST
        ):
            batches.append(current)
            current = []
            current_chars = 0
        current.append(cue)
        current_chars += cue_chars
    if current or not batches:
        batches.append(current)
    return batches


def _missing_translation_retry_prompt(system_prompt: str) -> str:
    """Request only the subtitles that a structurally valid answer omitted."""
    return (
        f"{system_prompt}\n\n"
        "上一轮有字幕未遵循一对一协议。本轮输入只包含需要补齐的字幕；必须为输入中的每一个 "
        "cue 各返回一条非空翻译。每个 group 必须只用该 cue 的 id 字段，按输入顺序完整覆盖。"
        "只输出严格有效的 JSON 对象。"
    )


def _complete_strict_translation_batch(
    complete: LlmComplete,
    system_prompt: str,
    batch: list[dict[str, JsonValue]],
    *,
    batch_number: int,
    total_batches: int,
    repair_budget: _TranslationRepairBudget,
    is_repair: bool = False,
) -> tuple[JsonDict, frozenset[str], tuple[str, ...]]:
    """Return a verified one-to-one translation, adaptively splitting bad replies.

    A model can sometimes return a syntactically valid JSON object while merging
    adjacent subtitle IDs.  Retrying the same large list repeats that failure.
    Keep any individually verified rows, then split only the invalid/missing
    subset until each response is structurally verifiable.  A single cue gets a
    small bounded retry before the whole translation is rejected by the caller.
    """
    if is_repair:
        repair_budget.consume(batch_number=batch_number, total_batches=total_batches)
    prompt = _missing_translation_retry_prompt(system_prompt) if is_repair else system_prompt
    try:
        response = complete(prompt, batch)
    except RuntimeError as error:
        first_id = batch[0]["id"] if batch else "?"
        last_id = batch[-1]["id"] if batch else "?"
        label = "遗漏字幕重试" if is_repair else "处理"
        raise _postprocess_step_error(
            f"第 {batch_number}/{total_batches} 批{label}（{first_id}–{last_id}）失败：{error}",
            error, repair=is_repair,
        ) from error
    clean_response, skipped, warnings, response_mode = _sanitize_llm_response(
        response,
        batch,
        batch_number=batch_number,
        strict_translation=True,
        item_aware_resegment=False,
    )
    if response_mode != "cues":
        raise ValueError("翻译返回了不兼容的结果格式，未写出输出产物。")
    repair_budget.record(batch, skipped)
    if not skipped:
        return clean_response, frozenset(), ()

    response_parts: list[Mapping[str, JsonValue]] = [clean_response]
    missing_batch = [cue for cue in batch if str(cue["id"]) in skipped]
    if len(missing_batch) > 1:
        midpoint = len(missing_batch) // 2
        unresolved: set[str] = set()
        unresolved_warnings: list[str] = []
        for subset in (missing_batch[:midpoint], missing_batch[midpoint:]):
            repaired, remaining, repair_warnings = _complete_strict_translation_batch(
                complete,
                system_prompt,
                subset,
                batch_number=batch_number,
                total_batches=total_batches,
                repair_budget=repair_budget,
                is_repair=True,
            )
            response_parts.append(repaired)
            unresolved.update(remaining)
            unresolved_warnings.extend(repair_warnings)
        return (
            _merge_translation_response_parts(response_parts, batch),
            frozenset(unresolved),
            tuple(unresolved_warnings),
        )

    # At one cue there is nothing left to split.  A bounded retry tolerates a
    # transient malformed/empty model answer without permitting partial output.
    for _ in range(MAX_SINGLE_CUE_TRANSLATION_ATTEMPTS):
        repair_budget.consume(batch_number=batch_number, total_batches=total_batches)
        try:
            repair_response = complete(_missing_translation_retry_prompt(system_prompt), missing_batch)
        except RuntimeError as error:
            cue_id = missing_batch[0]["id"]
            raise _postprocess_step_error(
                f"第 {batch_number}/{total_batches} 批遗漏字幕重试（{cue_id}）失败：{error}",
                error, repair=True,
            ) from error
        repaired, remaining, repair_warnings, repaired_mode = _sanitize_llm_response(
            repair_response,
            missing_batch,
            batch_number=batch_number,
            strict_translation=True,
            item_aware_resegment=False,
        )
        if repaired_mode != "cues":
            raise ValueError("翻译遗漏字幕重试返回了不兼容的结果格式，未写出输出产物。")
        repair_budget.record(missing_batch, remaining)
        response_parts.append(repaired)
        if not remaining:
            return _merge_translation_response_parts(response_parts, batch), frozenset(), ()
        warnings = repair_warnings
    return _merge_translation_response_parts(response_parts, batch), skipped, warnings


def _merge_translation_response_parts(
    response_parts: Sequence[Mapping[str, JsonValue]],
    batch: Sequence[Mapping[str, JsonValue]],
) -> JsonDict:
    """Restore the original cue order after one or more missing-cue repairs."""
    groups_by_source_id: dict[str, JsonValue] = {}
    for response in response_parts:
        groups = response.get("groups")
        if not isinstance(groups, list):
            continue
        for group in groups:
            if not isinstance(group, dict):
                continue
            source_ids = group.get("source_ids")
            if (
                isinstance(source_ids, list)
                and len(source_ids) == 1
                and isinstance(source_ids[0], str)
            ):
                groups_by_source_id[source_ids[0]] = group
    return {
        "annotations": [a for response in response_parts for a in response.get("annotations", [])],
        "groups": [
            groups_by_source_id[str(cue["id"])]
            for cue in batch
            if str(cue["id"]) in groups_by_source_id
        ]
    }


def _can_prefilter_chinese(project: JsonDict, cues: Sequence[Mapping[str, JsonValue]]) -> bool:
    """Only trust explicit Chinese metadata, with a whole-input script veto.

    SRT and inferred/legacy language labels cannot distinguish all-Han Japanese
    from Chinese. Even a Chinese hint must yield to kana/Hangul elsewhere in
    the input so short Han-only cues in the same file are sent to the model.
    """
    return (
        normalize_language_code(get_main_track(project).get("language")) == "zh"
        and get_main_track(project).get("language_source") in ("detected", "hint")
        and not any(_JAPANESE_KOREAN_PATTERN.search(str(cue.get("text") or "")) for cue in cues)
    )


def _is_already_target_language(text: str, operation: str, *, source_is_chinese: bool = False) -> bool:
    """判断一条字幕是否已是翻译目标语言（或不含可翻译文字），无需发送给模型。

    汉字占比只用于已有明确中文来源的输入；来源不明的汉字、其他文字脚本、
    翻译成英文的拉丁文字均交给模型，避免把日文当中文或西语、法语当英文。
    """
    letters = len(_ANY_LETTER_PATTERN.findall(text))
    cjk = len(_CJK_CHAR_PATTERN.findall(text))
    latin = len(_LATIN_CHAR_PATTERN.findall(text))
    if letters > cjk + latin:
        return False
    if operation == "translate_en":
        return cjk == 0 and latin == 0
    if cjk == 0:
        return latin == 0
    return source_is_chinese and cjk / (cjk + latin) >= CJK_TARGET_RATIO_THRESHOLD


def _reject_recursive_translation_input(
    source_project: Path | None,
    source_srt: Path | None,
    operation: str,
) -> None:
    """Apply a filename-convention guard, not content-based translation detection."""
    language = "zh" if operation == "translate_zh" else "en"
    language_label = "中文" if language == "zh" else "英文"
    markers = (
        f".translate-{language}",
        f".翻译为{TRANSLATION_TARGET_NAMES['zh'][language]}",
    )
    source_paths = tuple(path for path in (source_project, source_srt) if path is not None)
    for source in source_paths:
        stem = source.stem.lower()
        if BILINGUAL_ARTIFACT_PATTERN.search(stem):
            message = (
                f"当前文件名符合已生成的双语字幕命名规则（{source.name}）。"
                "请选择最初的原字幕工程或 SRT，再执行翻译，避免把双语结果再次处理。"
            )
            raise ValueError(message)
        if any(marker in stem for marker in markers):
            message = (
                f"当前文件名符合已生成的{language_label}翻译命名规则（{source.name}）。"
                "请选择最初的原字幕工程或 SRT，再执行翻译，避免把残缺或已翻译结果再次处理。"
            )
            raise ValueError(message)


def _cue_number(source_id: str) -> str:
    try:
        return str(int(source_id.removeprefix("c")))
    except ValueError:
        return "?"


def _cue_text_preview(text: str) -> str:
    value = " ".join(text.split())
    if len(value) <= MAX_LLM_WARNING_TEXT_CHARS:
        return value or "（空）"
    return f"{value[:MAX_LLM_WARNING_TEXT_CHARS - 1]}…"


def _format_skip_detail(
    cue: Mapping[str, JsonValue],
    *,
    batch_number: int,
    group_index: int | None,
    reason: str,
) -> str:
    source_id = str(cue["id"])
    text = str(cue.get("text") or "")
    group_label = f"，模型第 {group_index} 组" if group_index is not None else ""
    return (
        f"第 {_cue_number(source_id)} 条（{source_id}，第 {batch_number} 批{group_label}）："
        f"{reason}；原文：{_cue_text_preview(text)}"
    )


def _format_skip_summary(skipped_source_ids: Collection[str]) -> str:
    return f"已跳过 {len(set(skipped_source_ids))} 条不合规字幕。"


def _format_skip_report_lines(details: Sequence[str]) -> tuple[str, ...]:
    if not details:
        return ()
    return ("不合规字幕明细：", *(f"- {detail}" for detail in details))


def _format_skip_report(skipped_source_ids: Collection[str], details: Sequence[str]) -> str:
    lines = (_format_skip_summary(skipped_source_ids), *_format_skip_report_lines(details))
    return "\n".join(lines)


def _complete_proofread_batch(
    complete: LlmComplete,
    prompt: str,
    batch: list[dict[str, JsonValue]],
    context: Sequence[dict[str, JsonValue]],
    *,
    batch_number: int,
    failed_ids: set[str],
    is_cancelled: Callable[[], bool] | None,
) -> tuple[JsonDict, frozenset[str], tuple[str, ...], set[str]]:
    from maw.proofread_guard import review_signals

    # A full binary tree of depth three caps each original batch at 15 calls.
    def attempt(part: list[dict[str, JsonValue]], depth: int) -> tuple[JsonDict, set[str], list[str], set[str]]:
        _raise_if_cancelled(is_cancelled)
        try:
            raw = complete(prompt, part)
        except (LlmClientError, PostprocessStepError) as error:
            # Keep the ordinary top-level failure contract (including an all-
            # failed run). A failed child must not discard a verified sibling.
            if depth == 0 or (error.category != "protocol" and not _is_transient_llm_failure(error)):
                raise
            reason = "回复格式无效" if error.category == "protocol" else "网络/服务请求失败"
            ids = [str(cue["id"]) for cue in part]
            failed_ids.update(ids)
            return ({"groups": [], "annotations": []}, set(ids),
                    [f"第 {batch_number} 批校对重试（{ids[0]}–{ids[-1]}）{reason}，该段保留原文。"],
                    {reason})
        try:
            cleaned, missing, details, _ = _sanitize_llm_response(
                raw, part, batch_number=batch_number, strict_translation=False,
                item_aware_resegment=False,
            )
        except ValueError:
            cleaned, missing, details = {"groups": [], "annotations": []}, frozenset(str(c["id"]) for c in part), ()
        signals = review_signals(cleaned, part, context)
        if missing:
            signals.add("空结果")
        record_cleaned = getattr(complete, "record_cleaned", None)
        if callable(record_cleaned):
            record_cleaned(cleaned, missing, signals)
        if not signals:
            return cleaned, set(), list(details), set()
        if len(part) > 1 and depth < 3:
            midpoint = len(part) // 2
            left = attempt(part[:midpoint], depth + 1)
            right = attempt(part[midpoint:], depth + 1)
            return (_combine_llm_responses([left[0], right[0]]), left[1] | right[1],
                    left[2] + right[2], signals | left[3] | right[3])
        return {"groups": [], "annotations": []}, {str(c["id"]) for c in part}, [], signals

    result, missing, details, signals = attempt(batch, 0)
    return result, frozenset(missing), tuple(details), signals


def _sanitize_llm_response(
    response: Mapping[str, JsonValue],
    batch: Sequence[dict[str, JsonValue]],
    *,
    batch_number: int,
    strict_translation: bool,
    item_aware_resegment: bool,
    guard_proofread_merges: bool = False,
) -> tuple[JsonDict, frozenset[str], tuple[str, ...], str]:
    """Keep valid groups and mark source cues with unusable model output.

    A malformed JSON document is rejected by the client before this function
    runs. Once the document is valid JSON, however, one bad group must not
    prevent otherwise valid subtitle cues from being written.
    """
    raw_groups = response.get("groups")
    if not isinstance(raw_groups, list):
        raise ValueError("LLM response must contain a groups array")
    response_mode = _response_mode(response, item_aware_resegment=item_aware_resegment)
    if response_mode == "atoms":
        return _sanitize_atom_response(response, batch, batch_number=batch_number)
    expected_ids = tuple(str(cue["id"]) for cue in batch)
    expected_set = set(expected_ids)
    index_by_id = {cue_id: index for index, cue_id in enumerate(expected_ids)}
    cue_by_id = {str(cue["id"]): cue for cue in batch}
    accepted_groups: list[JsonValue] = []
    accepted_sequence: list[str] = []
    accepted_ids: set[str] = set()
    skipped_details: dict[str, str] = {}
    last_group_ids: tuple[str, ...] = ()
    accepted_merges: list[tuple[int, tuple[str, ...]]] = []

    def reject(group_index: int, reason: str, ids: Sequence[str]) -> None:
        known_ids = tuple(cue_id for cue_id in ids if cue_id in expected_set)
        for cue_id in known_ids:
            _ = skipped_details.setdefault(
                cue_id,
                _format_skip_detail(
                    cue_by_id[cue_id],
                    batch_number=batch_number,
                    group_index=group_index,
                    reason=reason,
                ),
            )

    for group_index, raw_group in enumerate(raw_groups, start=1):
        if not isinstance(raw_group, dict):
            reject(group_index, "结果不是对象", ())
            continue
        if strict_translation:
            raw_id = raw_group.get("id")
            raw_source_ids = raw_group.get("source_ids")
            if isinstance(raw_id, str) and raw_id:
                if "source_ids" in raw_group and raw_source_ids != [raw_id]:
                    reject(group_index, "翻译 id 与 source_ids 不一致", [raw_id])
                    continue
                raw_ids: object = [raw_id]
            elif isinstance(raw_source_ids, list):
                # Qwen models commonly use the generic source_ids schema even
                # when asked for id.  A single, verified source ID is just as
                # safe for a translation; only grouping multiple IDs is unsafe.
                raw_ids = raw_source_ids
            else:
                reject(group_index, "翻译结果缺少有效 id", ())
                continue
        else:
            raw_ids = raw_group.get("source_ids")
            if raw_ids is None and isinstance(raw_group.get("id"), str):
                raw_ids = [raw_group["id"]]
        candidate_ids = tuple(value for value in raw_ids if isinstance(value, str)) if isinstance(raw_ids, list) else ()
        if (
            not isinstance(raw_ids, list)
            or not raw_ids
            or len(candidate_ids) != len(raw_ids)
            or any(not value for value in candidate_ids)
        ):
            reject(group_index, "缺少有效 source_ids", candidate_ids)
            continue
        if any(cue_id not in expected_set for cue_id in candidate_ids):
            reject(group_index, "包含未知 source ID", candidate_ids)
            continue
        if len(set(candidate_ids)) != len(candidate_ids):
            reject(group_index, "同一组重复 source ID", candidate_ids)
            continue
        text = raw_group.get("text")
        if not isinstance(text, str) or not text.strip():
            reject(group_index, "text 为空", candidate_ids)
            continue
        if strict_translation and len(candidate_ids) != 1:
            reject(group_index, "翻译结果必须一条输入对应一条输出", candidate_ids)
            continue
        positions = [index_by_id[cue_id] for cue_id in candidate_ids]
        if len(positions) > 1 and positions != list(range(positions[0], positions[0] + len(positions))):
            reject(group_index, "合并的字幕必须相邻", candidate_ids)
            continue
        is_split_repeat = (
            not strict_translation
            and len(candidate_ids) == 1
            and last_group_ids == candidate_ids
        )
        if any(cue_id in accepted_ids for cue_id in candidate_ids) and not is_split_repeat:
            reject(group_index, "重复覆盖已经处理的 source ID", candidate_ids)
            continue
        if accepted_sequence and not is_split_repeat and positions[0] <= index_by_id[accepted_sequence[-1]]:
            reject(group_index, "source ID 顺序错误", candidate_ids)
            continue
        accepted_groups.append({
            "source_ids": list[JsonValue](candidate_ids),
            "text": text.strip(),
        })
        accepted_sequence.extend(candidate_ids)
        accepted_ids.update(candidate_ids)
        for cue_id in candidate_ids:
            _ = skipped_details.pop(cue_id, None)
        last_group_ids = candidate_ids
        if guard_proofread_merges and len(candidate_ids) > 1:
            accepted_merges.append((group_index, candidate_ids))

    # Accepted merges are disjoint. A later conflict invalidates the whole
    # merge before the batch contributes to failure checks and warning counts.
    for group_index, ids in accepted_merges:
        if any(cue_id in skipped_details for cue_id in ids):
            reject(group_index, "合并中的其他字幕存在冲突", ids)

    missing_ids = [cue_id for cue_id in expected_ids if cue_id not in accepted_ids]
    for cue_id in missing_ids:
        _ = skipped_details.setdefault(
            cue_id,
            _format_skip_detail(
                cue_by_id[cue_id],
                batch_number=batch_number,
                group_index=None,
                reason="模型未返回该字幕的可用 group（可能因输出遗漏、截断或 group 格式错误）",
            ),
        )
    skipped_ids = frozenset(skipped_details)
    details = tuple(skipped_details[cue_id] for cue_id in expected_ids if cue_id in skipped_details)
    annotations, note_warnings = validate_annotations(response.get("annotations"), cue_by_id)
    return {"groups": accepted_groups, "annotations": annotations}, skipped_ids, (*details, *note_warnings), "cues"


def _response_mode(response: Mapping[str, JsonValue], *, item_aware_resegment: bool) -> str:
    if not item_aware_resegment:
        return "cues"
    raw_groups = response.get("groups")
    if not isinstance(raw_groups, list) or not raw_groups:
        return "cues"
    return "atoms" if any(
        isinstance(group, dict) and "atom_ids" in group
        for group in raw_groups
    ) else "cues"


def _sanitize_atom_response(
    response: Mapping[str, JsonValue],
    batch: Sequence[dict[str, JsonValue]],
    *,
    batch_number: int,
) -> tuple[JsonDict, frozenset[str], tuple[str, ...], str]:
    """Validate an atom-only response without trusting model text or timing."""
    expected_atom_ids: list[str] = []
    for cue in batch:
        raw_items = cue.get("items")
        if not isinstance(raw_items, list):
            return _reject_atom_batch(batch, batch_number, "输入字幕缺少有效字词时间码")
        for item in raw_items:
            if not isinstance(item, dict) or not isinstance(item.get("id"), str):
                return _reject_atom_batch(batch, batch_number, "输入字词时间码格式无效")
            expected_atom_ids.append(str(item["id"]))

    raw_groups = response.get("groups")
    if not isinstance(raw_groups, list) or not raw_groups:
        return _reject_atom_batch(batch, batch_number, "模型未返回有效 atom_ids")
    atom_positions = {atom_id: index for index, atom_id in enumerate(expected_atom_ids)}
    accepted_groups: list[JsonValue] = []
    flattened: list[str] = []
    seen: set[str] = set()
    for group_index, raw_group in enumerate(raw_groups, start=1):
        if not isinstance(raw_group, dict):
            return _reject_atom_batch(batch, batch_number, f"模型第 {group_index} 组不是对象")
        raw_ids = raw_group.get("atom_ids")
        if (
            not isinstance(raw_ids, list)
            or not raw_ids
            or not all(isinstance(value, str) and value for value in raw_ids)
        ):
            return _reject_atom_batch(batch, batch_number, f"模型第 {group_index} 组缺少有效 atom_ids")
        atom_ids = [str(value) for value in raw_ids]
        if any(atom_id not in atom_positions for atom_id in atom_ids):
            return _reject_atom_batch(batch, batch_number, f"模型第 {group_index} 组包含未知 atom ID")
        if any(atom_id in seen for atom_id in atom_ids):
            return _reject_atom_batch(batch, batch_number, f"模型第 {group_index} 组重复覆盖 atom ID")
        positions = [atom_positions[atom_id] for atom_id in atom_ids]
        if positions != list(range(positions[0], positions[0] + len(positions))):
            return _reject_atom_batch(batch, batch_number, f"模型第 {group_index} 组的 atom ID 必须连续")
        seen.update(atom_ids)
        flattened.extend(atom_ids)
        accepted_groups.append({"atom_ids": list[JsonValue](atom_ids)})
    if flattened != expected_atom_ids:
        return _reject_atom_batch(batch, batch_number, "模型遗漏、重排或跳过了部分 atom ID")
    return {"groups": accepted_groups}, frozenset(), (), "atoms"


def _reject_atom_batch(
    batch: Sequence[dict[str, JsonValue]],
    batch_number: int,
    reason: str,
) -> tuple[JsonDict, frozenset[str], tuple[str, ...], str]:
    skipped = tuple(str(cue["id"]) for cue in batch)
    details = tuple(
        _format_skip_detail(cue, batch_number=batch_number, group_index=None, reason=reason)
        for cue in batch
    )
    return {"groups": []}, frozenset(skipped), details, "atoms"


def _apply_llm_groups_with_warnings(
    project: JsonDict,
    response: Mapping[str, JsonValue],
    *,
    strict_translation: bool = False,
    skipped_source_ids: Collection[str] = (),
    preserve_skipped_source_ids: Collection[str] = (),
    preserve_items_on_equal_text: bool = True,
    drop_items: bool = False,
    guard_proofread_merges: bool = False,
    launcher_task: LauncherTask | None = None,
    pending_review: bool = False,
) -> tuple[JsonDict, tuple[str, ...]]:
    if launcher_task is not None and any(
        original is not current
        for original, current in zip(launcher_task.sources.values(), _segments(project), strict=True)
    ):
        raise ValueError("原字幕已变化，未写出结果。")
    project = normalize_project(project)
    source_segments = _segments(project)
    raw_groups = response.get("groups")
    if not isinstance(raw_groups, list):
        raise ValueError("LLM response must contain a groups array")
    parsed: list[tuple[tuple[str, ...], str]] = []
    for group_index, raw_group in enumerate(raw_groups, start=1):
        if not isinstance(raw_group, dict):
            raise ValueError(f"LLM group {group_index} must be an object")
        raw_ids = raw_group.get("source_ids")
        if raw_ids is None and isinstance(raw_group.get("id"), str):
            raw_ids = [raw_group["id"]]
        if not isinstance(raw_ids, list) or not raw_ids or not all(isinstance(value, str) for value in raw_ids):
            raise ValueError(f"LLM group {group_index} must contain source_ids")
        text = raw_group.get("text")
        if not isinstance(text, str) or not text.strip():
            raise ValueError(f"LLM group {group_index} must contain non-empty text")
        source_ids = tuple(value for value in raw_ids if isinstance(value, str))
        if len(set(source_ids)) != len(source_ids):
            raise ValueError(f"LLM group {group_index} cannot repeat a source ID inside one group")
        parsed.append((source_ids, text.strip()))
    all_expected = [f"c{index:04d}" for index in range(1, len(source_segments) + 1)]
    skipped = set(skipped_source_ids) & set(all_expected)
    preserved = set(preserve_skipped_source_ids) & skipped
    if guard_proofread_merges and skipped:
        parsed = [(ids, text) for ids, text in parsed if not skipped.intersection(ids)]
        preserved.update(skipped)
    expected = [cue_id for cue_id in all_expected if cue_id not in skipped]
    if strict_translation and (
        len(parsed) != len(expected)
        or any(source_ids != (expected_id,) for (source_ids, _text), expected_id in zip(parsed, expected))
    ):
        raise ValueError("translation output must preserve one source cue per group in order")
    flattened = [cue_id for source_ids, _text in parsed for cue_id in source_ids]
    collapsed = [cue_id for index, cue_id in enumerate(flattened) if index == 0 or cue_id != flattened[index - 1]]
    if collapsed != expected:
        raise ValueError("LLM groups must cover source cue IDs once, in order; only consecutive split repeats are allowed")
    occurrences: dict[str, list[int]] = {}
    for group_index, (source_ids, _text) in enumerate(parsed):
        for cue_id in source_ids:
            occurrences.setdefault(cue_id, []).append(group_index)
    for cue_id, group_indexes in occurrences.items():
        if len(group_indexes) > 1 and any(len(parsed[index][0]) != 1 for index in group_indexes):
            raise ValueError(f"LLM split groups for {cue_id} must contain only one source ID")
    index_by_id = {cue_id: index for index, cue_id in enumerate(all_expected)}
    warnings: list[str] = []
    protected_groups = 0
    protected_ids: set[str] = set()
    safe_groups: list[tuple[tuple[str, ...], str]] = []
    for source_ids, text in parsed:
        sources = [source_segments[index_by_id[source_id]] for source_id in source_ids]
        if any(len({source.get(field) for source in sources}) > 1 for field in VISUAL_FIELDS):
            protected_groups += 1
            protected_ids.update(source_ids)
            safe_groups.extend(((source_id,), str(source_segments[index_by_id[source_id]]["text"]))
                               for source_id in source_ids)
        else:
            safe_groups.append((source_ids, text))
    parsed = safe_groups
    if guard_proofread_merges:
        safe_groups = []
        blocked_ranges: list[str] = []
        for source_ids, text in parsed:
            sources = [source_segments[index_by_id[source_id]] for source_id in source_ids]
            if len(source_ids) > 1 and (
                len({s.get("disabled") is True for s in sources}) > 1 or not can_merge_speaker_segments(sources)
            ):
                protected_ids.update(source_ids)
                safe_groups.extend(((source_id,), str(source["text"]))
                                   for source_id, source in zip(source_ids, sources))
                warnings.append(f"校对拟合并字幕的启用状态或说话人不一致，已保留原文和时间码（{source_ids[0]}–{source_ids[-1]}）。")
            elif len(source_ids) > 1 and (
                index_by_id[source_ids[-1]] - index_by_id[source_ids[0]] + 1 != len(source_ids)
                or _unsafe_proofread_merge(sources)
            ):
                protected_ids.update(source_ids)
                safe_groups.extend(((source_id,), str(source_segments[index_by_id[source_id]]["text"]))
                                   for source_id in source_ids)
                blocked_ranges.append(f"{source_ids[0]}–{source_ids[-1]}")
            else:
                safe_groups.append((source_ids, text))
        parsed = safe_groups
        if blocked_ranges:
            examples = "、".join(blocked_ranges[:3]) + ("等" if len(blocked_ranges) > 3 else "")
            warnings.append(
                f"校对有 {len(blocked_ranges)} 组拟合并字幕跨空字幕、较长停顿或合并后显示过久，已保留原文和时间码（{examples}）。"
            )
    if launcher_task is not None:
        launcher_task.review_groups(parsed, protected_ids, preserved, pending_review=pending_review)
    regrouped = any(len(ids) != 1 for ids, _text in parsed) or len(parsed) != len(expected)
    # Insert preserved original cues in source order only after validating the
    # successful response's coverage. Each parsed group produces one segment.
    build_groups = list(parsed)
    if preserved and not strict_translation:
        build_groups.extend(((source_id,), str(source_segments[index_by_id[source_id]]["text"]))
                            for source_id in preserved)
        build_groups.sort(key=lambda group: index_by_id[group[0][0]])
    new_segments = _build_segments(
        source_segments,
        build_groups,
        index_by_id,
        preserve_items_on_equal_text=preserve_items_on_equal_text,
        drop_items=drop_items,
        reserved_ids={cue["id"] for track in project["tracks"] if track["role"] != "main" for cue in track["segments"]},
    )
    exact_original_ids = preserved | protected_ids
    if exact_original_ids and not strict_translation:
        for index, (source_ids, _text) in enumerate(build_groups):
            if len(source_ids) == 1 and source_ids[0] in exact_original_ids:
                new_segments[index] = copy.deepcopy(source_segments[index_by_id[source_ids[0]]])
    if guard_proofread_merges and not pending_review:
        lost_item_groups = sum(
            len(ids) > 1
            and isinstance(segment, dict) and not segment.get("items")
            and any(source_segments[index_by_id[id_]].get("items") for id_ in ids)
            for (ids, _text), segment in zip(build_groups, new_segments)
        )
        if lost_item_groups:
            warnings.append(
                f"校对有 {lost_item_groups} 组合并后的逐词时间无法可靠对齐，已清理已有词项；"
                "后续重新断句只能以整条字幕为单元，无法在原词项处拆分。"
            )
    if preserved and strict_translation:
        # 空字幕没有可翻译内容，但仍可能携带时间或展示元数据；按原位置完整放回。
        translated = iter(new_segments)
        rebuilt_segments: list[JsonValue] = []
        for source_id, source_segment in zip(all_expected, source_segments):
            if source_id in preserved:
                rebuilt_segments.append(copy.deepcopy(source_segment))
            else:
                rebuilt_segments.append(next(translated))
        try:
            _ = next(translated)
        except StopIteration:
            pass
        else:
            raise ValueError("translation output contains unexpected extra cues")
        new_segments = rebuilt_segments
    result = copy.deepcopy(project)
    _release_changed_main_bindings(source_segments, new_segments, result, [] if pending_review else warnings)
    replace_main_segments(result, new_segments)
    if protected_groups:
        warnings.append(f"{protected_groups} 组模型合并跨越颜色或贴纸组，未应用这些模型文本；已原样保留字幕，请人工复核。")
    if regrouped and not pending_review:
        warnings.append("已按模型结果重组字幕；受影响字幕的逐词时间可能需要重新对齐。")
    return normalize_project(result), tuple(warnings)


def _proofread_gap_is_boundary(previous_end: int, start: int) -> bool:
    return start - previous_end >= PROOFREAD_MERGE_GAP_MS


def _unsafe_proofread_merge(cues: Sequence[JsonDict]) -> bool:
    ranges = [(_required_ms(cue, "start"), _required_ms(cue, "end")) for cue in cues]
    start, covered_end = ranges[0]
    for next_start, next_end in ranges[1:]:
        if _proofread_gap_is_boundary(covered_end, next_start):
            return True
        covered_end = max(covered_end, next_end)
    span = ranges[-1][1] - start
    return span > max(PROOFREAD_MERGE_SPAN_MS, max(end - begin for begin, end in ranges))


def _apply_llm_atom_groups_with_warnings(
    project: JsonDict,
    response: Mapping[str, JsonValue],
    *,
    skipped_source_ids: Collection[str] = (),
    preserve_skipped_source_ids: Collection[str] = (),
) -> tuple[JsonDict, tuple[str, ...]]:
    """Rebuild resegmented cues from original item atoms only.

    The provider never supplies text or timing in this mode.  This makes the
    LLM responsible only for selecting legal boundaries; the local project is
    the sole source of text, timestamps, metadata, and media.
    """
    source_segments = _segments(project)
    all_source_ids = [f"c{index:04d}" for index in range(1, len(source_segments) + 1)]
    skipped = set(skipped_source_ids) & set(all_source_ids)
    preserved = set(preserve_skipped_source_ids) & skipped
    active_source_ids = [source_id for source_id in all_source_ids if source_id not in skipped]
    source_index_by_id = {source_id: index for index, source_id in enumerate(all_source_ids)}

    atom_by_id: dict[str, JsonDict] = {}
    source_atoms: dict[str, tuple[str, ...]] = {}
    active_atom_ids: list[str] = []
    for source_id, source_index in source_index_by_id.items():
        items = _validated_items(source_segments[source_index])
        if items is None:
            raise ValueError(f"{source_id} 缺少可用于重新断句的有效字词时间码")
        source_atom_ids: list[str] = []
        for item_index, item in enumerate(items, 1):
            atom_id = f"{source_id}a{item_index:04d}"
            source_atom_ids.append(atom_id)
            atom_by_id[atom_id] = copy.deepcopy(item)
            if source_id not in skipped:
                active_atom_ids.append(atom_id)
        source_atoms[source_id] = tuple(source_atom_ids)

    raw_groups = response.get("groups")
    if not isinstance(raw_groups, list) or not raw_groups:
        raise ValueError("LLM atom response must contain a non-empty groups array")
    active_positions = {atom_id: index for index, atom_id in enumerate(active_atom_ids)}
    parsed: list[tuple[str, ...]] = []
    flattened: list[str] = []
    seen: set[str] = set()
    for group_index, raw_group in enumerate(raw_groups, 1):
        if not isinstance(raw_group, dict):
            raise ValueError(f"LLM atom group {group_index} must be an object")
        raw_ids = raw_group.get("atom_ids")
        if not isinstance(raw_ids, list) or not raw_ids or not all(isinstance(value, str) for value in raw_ids):
            raise ValueError(f"LLM atom group {group_index} must contain atom_ids")
        group_atom_ids = tuple(str(value) for value in raw_ids)
        if any(atom_id not in active_positions for atom_id in group_atom_ids):
            raise ValueError(f"LLM atom group {group_index} contains an unknown or skipped atom ID")
        if any(atom_id in seen for atom_id in group_atom_ids):
            raise ValueError(f"LLM atom group {group_index} repeats an atom ID")
        positions = [active_positions[atom_id] for atom_id in group_atom_ids]
        if positions != list(range(positions[0], positions[0] + len(positions))):
            raise ValueError(f"LLM atom group {group_index} must contain consecutive atom IDs")
        parsed.append(group_atom_ids)
        flattened.extend(group_atom_ids)
        seen.update(group_atom_ids)
    if flattened != active_atom_ids:
        raise ValueError("LLM atom groups must cover all active atom IDs once, in order")

    atom_source_id = {
        atom_id: source_id
        for source_id, atom_ids in source_atoms.items()
        for atom_id in atom_ids
        if source_id not in skipped
    }
    source_occurrences: dict[str, int] = {}
    for atom_ids in parsed:
        for source_id in {atom_source_id[atom_id] for atom_id in atom_ids}:
            source_occurrences[source_id] = source_occurrences.get(source_id, 0) + 1
    regrouped = bool(skipped) or len(parsed) != len(active_source_ids) or any(
        len({atom_source_id[atom_id] for atom_id in atom_ids}) != 1
        for atom_ids in parsed
    ) or any(source_occurrences.get(source_id, 0) != 1 for source_id in active_source_ids)

    output_segments: list[JsonValue] = []
    split_positions: dict[str, int] = {}
    preserved_indexes = iter(sorted(source_index_by_id[source_id] for source_id in preserved))
    next_preserved = next(preserved_indexes, None)
    used_output_ids = {segment["id"] for segment in iter_segments(project)}
    retained_source_ids = {source_segments[source_index_by_id[source_id]]["id"] for source_id in preserved}
    for atom_ids in parsed:
        group_source_ids = tuple(dict.fromkeys(atom_source_id[atom_id] for atom_id in atom_ids))
        source_indexes = [source_index_by_id[source_id] for source_id in group_source_ids]
        while next_preserved is not None and next_preserved < source_indexes[0]:
            output_segments.append(copy.deepcopy(source_segments[next_preserved]))
            next_preserved = next(preserved_indexes, None)
        if next_preserved is not None and next_preserved <= source_indexes[-1]:
            raise ValueError("LLM atom groups cannot merge across a preserved source cue")
        source_group = [source_segments[index] for index in source_indexes]
        disabled_states = {source.get("disabled") is True for source in source_group}
        if len(disabled_states) > 1:
            raise ValueError("LLM atom groups cannot merge enabled and disabled cues")
        first_source = source_group[0]
        first_atom = atom_by_id[atom_ids[0]]
        last_atom = atom_by_id[atom_ids[-1]]
        full_source = len(group_source_ids) == 1 and atom_ids == source_atoms[group_source_ids[0]]
        if full_source:
            start = _required_ms(first_source, "start")
            end = _required_ms(first_source, "end")
        else:
            start = _required_ms(first_atom, "start")
            end = _required_ms(last_atom, "end")
        if end <= start:
            raise ValueError("LLM atom groups cannot create a non-positive subtitle duration")
        text = "".join(str(atom_by_id[atom_id]["text"]) for atom_id in atom_ids)
        segment = copy.deepcopy(first_source) if full_source and not regrouped else _copy_common_metadata(source_group)
        segment.update({"start": start, "end": end, "text": text})
        if first_source["id"] not in retained_source_ids:
            segment["id"] = first_source["id"]
            retained_source_ids.add(first_source["id"])
        elif not full_source or regrouped:
            segment["id"] = _unique_derived_segment_id(
                first_source,
                group_source_ids[0],
                split_positions.get(group_source_ids[0], 0) + 1,
                used_output_ids,
            )
        else:
            used_output_ids.add(str(segment["id"]))
        if len(group_source_ids) == 1:
            split_positions[group_source_ids[0]] = split_positions.get(group_source_ids[0], 0) + 1
        segment["items"] = [copy.deepcopy(atom_by_id[atom_id]) for atom_id in atom_ids]
        for visual_field in VISUAL_FIELDS:
            if visual_field in first_source:
                segment[visual_field] = copy.deepcopy(first_source[visual_field])
        for scalar_field in SAFE_SCALARS:
            first_value = first_source.get(scalar_field)
            if first_value is not None and all(source.get(scalar_field) == first_value for source in source_group):
                segment[scalar_field] = copy.deepcopy(first_value)
        output_segments.append(segment)

    while next_preserved is not None:
        output_segments.append(copy.deepcopy(source_segments[next_preserved]))
        next_preserved = next(preserved_indexes, None)
    warnings: list[str] = []
    result = copy.deepcopy(project)
    _release_changed_main_bindings(source_segments, output_segments, result, warnings)
    replace_main_segments(result, output_segments)
    if regrouped:
        warnings.append("已按字词时间码重新断句，并保留逐词时间对齐。")
    return normalize_project(result), tuple(warnings)


def _release_changed_main_bindings(
    source_segments: list[JsonDict], replacement_segments: Sequence[Mapping[str, JsonValue]],
    result: JsonDict, warnings: list[str],
) -> None:
    """Keep extension cues intact when regrouping invalidates one-to-one links."""
    bindings = result.get("bindings")
    if not isinstance(bindings, list):
        return
    # Validate the original v2 graph before detaching anything.  Otherwise a
    # malformed relation could disappear merely because its main cue changes.
    normalize_project(result)
    main_track_id = get_main_track(result)["id"]
    updated_ranges = {
        segment.get("id"): (segment.get("start"), segment.get("end"))
        for segment in replacement_segments if isinstance(segment, Mapping)
    }
    changed_ids = {
        segment["id"] for segment in source_segments
        if isinstance(segment.get("id"), str)
        and updated_ranges.get(segment["id"]) != (segment.get("start"), segment.get("end"))
    }
    retained: list[JsonValue] = []
    for binding in bindings:
        source = binding.get("source") if isinstance(binding, dict) else None
        # Leave malformed or already-dangling links for strict validation.
        if (isinstance(source, dict) and source.get("track_id") == main_track_id
                and isinstance(source.get("segment_id"), str)
                and source["segment_id"] in changed_ids):
            continue
        retained.append(binding)
    removed = len(bindings) - len(retained)
    if removed:
        result["bindings"] = retained
        warnings.append(
            f"主字幕合并或拆分后已解除 {removed} 组受影响的主副字幕绑定；"
            "副字幕文字和时间已保留，未受影响的绑定保持不变。"
        )


def _build_segments(
    sources: list[JsonDict],
    groups: Sequence[tuple[tuple[str, ...], str]],
    index_by_id: Mapping[str, int],
    *,
    preserve_items_on_equal_text: bool = True,
    drop_items: bool = False,
    reserved_ids: set[str] | None = None,
) -> list[JsonValue]:
    split_counts: dict[str, int] = {}
    for source_ids, _text in groups:
        if len(source_ids) == 1:
            split_counts[source_ids[0]] = split_counts.get(source_ids[0], 0) + 1
    split_positions: dict[str, int] = {}
    used_output_ids: set[str] = set(reserved_ids or ())
    original_ids = {str(source["id"]) for source in sources}
    taken_ids = used_output_ids | original_ids

    def derived_id(source: JsonDict, source_id: str, part: int) -> str:
        result = _unique_derived_segment_id(source, source_id, part, taken_ids)
        used_output_ids.add(result)
        return result
    result: list[JsonValue] = []
    for source_ids, text in groups:
        source_indexes = [index_by_id[cue_id] for cue_id in source_ids]
        first = sources[source_indexes[0]]
        last = sources[source_indexes[-1]]
        disabled_states = {sources[index].get("disabled") is True for index in source_indexes}
        if len(disabled_states) > 1:
            raise ValueError("LLM groups cannot merge enabled and disabled cues")
        start = _required_ms(first, "start")
        end = _required_ms(last, "end")
        if len(source_ids) == 1 and split_counts.get(source_ids[0], 0) > 1:
            split_position = split_positions.get(source_ids[0], 0)
            split_total = split_counts[source_ids[0]]
            duration = end - start
            if duration < split_total:
                raise ValueError("source cue is too short to split while preserving positive durations")
            part_start = start + round(duration * split_position / split_total)
            part_end = start + round(duration * (split_position + 1) / split_total)
            split_positions[source_ids[0]] = split_position + 1
            start, end = part_start, part_end
        unchanged = len(source_ids) == 1 and split_counts.get(source_ids[0], 0) == 1 and text == first.get("text")
        segment: JsonDict = copy.deepcopy(first) if unchanged else _copy_common_metadata(
            [sources[index] for index in source_indexes],
        )
        segment.update({"start": start, "end": end, "text": text})
        if len(source_ids) == 1 and split_counts.get(source_ids[0], 0) > 1:
            split_position = split_positions[source_ids[0]]
            if split_position == 1:
                segment["id"] = first["id"]
                used_output_ids.add(first["id"])
            else:
                segment["id"] = derived_id(first, source_ids[0], split_position)
        elif source_ids:
            candidate_id = str(first.get("id") or source_ids[0])
            if candidate_id in used_output_ids:
                candidate_id = derived_id(first, source_ids[0], 1)
            else:
                used_output_ids.add(candidate_id)
            segment["id"] = candidate_id
        group_regrouped = len(source_ids) != 1 or split_counts.get(source_ids[0], 0) > 1
        if drop_items:
            _ = segment.pop("items", None)
        elif group_regrouped:
            _ = segment.pop("items", None)
            if preserve_items_on_equal_text and len(source_ids) > 1:
                from maw.postprocess_resegment import merged_source_items

                items = merged_source_items(sources, source_indexes, text, start, end)
                if items is not None:
                    segment["items"] = items
                else:
                    items = _reconcile_merged_source_items(sources, source_indexes, segment, text, start, end)
                    if items is not None:
                        segment["items"] = items
        elif not unchanged:
            if preserve_items_on_equal_text:
                reconciled_items = _reconcile_items(
                    str(first.get("text") or ""),
                    first.get("items"),
                    text,
                )
                if reconciled_items is None:
                    _ = segment.pop("items", None)
                else:
                    segment["items"] = list[JsonValue](reconciled_items)
            else:
                _ = segment.pop("items", None)
        elif not preserve_items_on_equal_text:
            _ = segment.pop("items", None)
        for visual_field in VISUAL_FIELDS:
            if visual_field in first:
                segment[visual_field] = copy.deepcopy(first[visual_field])
        scalar_values = {field: first.get(field) for field in SAFE_SCALARS}
        for scalar_field, value in scalar_values.items():
            if value is not None and all(source.get(scalar_field) == value for source in (sources[index] for index in source_indexes)):
                segment[scalar_field] = copy.deepcopy(value)
        result.append(segment)
    return result


def _copy_common_metadata(source_segments: Sequence[JsonDict]) -> JsonDict:
    if not can_merge_speaker_segments(source_segments):
        raise ValueError("cannot merge cues with different speaker identities; assign the same speaker first")
    first = source_segments[0]
    excluded = set(TIMING_FIELDS) | set(SAFE_SCALARS) | set(VISUAL_FIELDS) | {"assOverride", "assStyle", "cue_style_id"}
    # Split outputs inherit independent copies; merged cues take the first
    # source position, including its absence, just like the editor's merge.
    result: JsonDict = {}
    for visual_field in VISUAL_FIELDS:
        values = {source.get(visual_field) for source in source_segments}
        if len(values) > 1:
            raise ValueError("cannot merge cues with different subtitle group membership")
        if visual_field in first:
            result[visual_field] = copy.deepcopy(first[visual_field])
    if "assOverride" in first:
        result["assOverride"] = copy.deepcopy(first["assOverride"])
    if "cue_style_id" in first:
        result["cue_style_id"] = first["cue_style_id"]
    if "assStyle" in first:
        result["assStyle"] = copy.deepcopy(first["assStyle"])
    for metadata_key, value in first.items():
        if metadata_key in excluded:
            continue
        result[metadata_key] = copy.deepcopy(value)
    return result

def _derived_segment_id(source: JsonDict, source_id: str, part_number: int) -> str:
    """Create a deterministic, unique ID for a split output cue."""
    base = str(source.get("id") or source_id or "main")
    suffix = f"-part-{max(1, part_number):03d}"
    return f"{base[:160 - len(suffix)]}{suffix}"


def _unique_derived_segment_id(
    source: JsonDict,
    source_id: str,
    part_number: int,
    used_ids: set[str],
) -> str:
    base = _derived_segment_id(source, source_id, part_number)
    candidate = base
    suffix_number = 2
    while candidate in used_ids:
        suffix = f"-{suffix_number}"
        candidate = f"{base[:160 - len(suffix)]}{suffix}"
        suffix_number += 1
    used_ids.add(candidate)
    return candidate


def _validated_item_chunks(raw_items: JsonValue, expected_text: str) -> list[JsonDict] | None:
    """Copy item timing data only when it still maps exactly to the text."""
    if not isinstance(raw_items, list) or not raw_items:
        return None
    items: list[JsonDict] = []
    text_parts: list[str] = []
    previous_start = 0
    previous_end = 0
    for raw_item in raw_items:
        if not isinstance(raw_item, dict):
            return None
        item_text = raw_item.get("text")
        item_start = raw_item.get("start")
        item_end = raw_item.get("end")
        if (
            not isinstance(item_text, str)
            or not item_text
            or type(item_start) is not int
            or type(item_end) is not int
            or item_end < item_start
            or item_start < previous_start
            or item_start < previous_end
            or item_end < previous_end
        ):
            return None
        text_parts.append(item_text)
        items.append(copy.deepcopy(raw_item))
        previous_start = item_start
        previous_end = item_end
    if "".join(text_parts) != expected_text:
        return None
    return items

def _item_text_spans(items: Sequence[JsonDict]) -> list[tuple[int, int]]:
    spans: list[tuple[int, int]] = []
    offset = 0
    for item in items:
        text = str(item["text"])
        end = offset + len(text)
        spans.append((offset, end))
        offset = end
    return spans


def _overlapping_item_indexes(
    spans: Sequence[tuple[int, int]],
    start: int,
    end: int,
) -> list[int]:
    indexes = [
        index
        for index, (item_start, item_end) in enumerate(spans)
        if item_end > start and item_start < end
    ]
    if indexes:
        return indexes
    if not spans:
        return []
    # This is only used for insertion anchors.  A non-empty source should
    # overlap at least one item, but keeping the fallback makes the helper
    # robust to an unusual zero-width item boundary.
    boundary = max(0, min(start, spans[-1][1]))
    for index, (item_start, item_end) in enumerate(spans):
        if item_start <= boundary <= item_end:
            return [index]
    return [len(spans) - 1]


def _replace_item_span(
    items: list[JsonDict],
    start: int,
    end: int,
    target: str,
) -> list[JsonDict] | None:
    spans = _item_text_spans(items)
    affected = _overlapping_item_indexes(spans, start, end)
    if not affected:
        return None
    first_index = affected[0]
    last_index = affected[-1]
    if len(target) == end - start:
        updated = copy.deepcopy(items)
        for index in affected:
            item_start, item_end = spans[index]
            overlap_start = max(item_start, start)
            overlap_end = min(item_end, end)
            source_local_start = overlap_start - item_start
            source_local_end = overlap_end - item_start
            target_local_start = overlap_start - start
            target_local_end = overlap_end - start
            item_text = str(updated[index]["text"])
            updated[index]["text"] = (
                item_text[:source_local_start]
                + target[target_local_start:target_local_end]
                + item_text[source_local_end:]
            )
        return updated

    first_text = str(items[first_index]["text"])
    last_text = str(items[last_index]["text"])
    prefix = first_text[: max(0, start - spans[first_index][0])]
    suffix = last_text[max(0, end - spans[last_index][0]) :]
    merged = copy.deepcopy(items[first_index])
    merged["text"] = prefix + target + suffix
    merged["start"] = items[first_index]["start"]
    merged["end"] = items[last_index]["end"]
    replacement = items[:first_index]
    if merged["text"]:
        replacement.append(merged)
    replacement.extend(items[last_index + 1 :])
    return copy.deepcopy(replacement)


def _reconcile_fixed_replacements(
    original_text: str,
    raw_items: JsonValue,
    replacements: Sequence[Replacement],
) -> list[JsonDict] | None:
    """Apply known replacements while retaining the narrowest safe item range."""
    items = _validated_item_chunks(raw_items, original_text)
    if items is None:
        return None
    current_text = original_text
    for entry in replacements:
        source = entry.source
        if not source:
            continue
        occurrences: list[tuple[int, int]] = []
        cursor = 0
        while True:
            start = current_text.find(source, cursor)
            if start < 0:
                break
            end = start + len(source)
            occurrences.append((start, end))
            cursor = end
        for start, end in reversed(occurrences):
            updated = _replace_item_span(items, start, end, entry.target)
            if updated is None:
                return None
            items = updated
            current_text = current_text[:start] + entry.target + current_text[end:]
    if "".join(str(item["text"]) for item in items) != current_text:
        return None
    return items or None


def _item_index_at_boundary(spans: Sequence[tuple[int, int]], position: int) -> list[int]:
    if not spans:
        return []
    if position <= spans[0][0]:
        return [0]
    if position >= spans[-1][1]:
        return [len(spans) - 1]
    for index, (item_start, item_end) in enumerate(spans):
        if item_start < position < item_end:
            return [index]
        if position == item_start:
            return [max(0, index - 1), index]
    return [len(spans) - 1]


def _reconcile_merged_source_items(
    sources: Sequence[JsonDict], indexes: Sequence[int], segment: JsonDict,
    text: str, start: int, end: int,
) -> list[JsonValue] | None:
    from maw.postprocess_resegment import source_units

    original_text = "".join(str(sources[index].get("text") or "") for index in indexes)
    if text == original_text or list(indexes) != sorted(set(indexes)):
        return None
    merged_items: list[JsonDict] = []
    boundaries: set[int] = set()
    previous_end = start
    for index in indexes:
        if merged_items:
            boundaries.add(len(merged_items))
        for unit in source_units(sources[index], index):
            if unit.item is None or not previous_end <= unit.start <= unit.end <= end:
                return None
            merged_items.append({**unit.item, "text": unit.text})
            previous_end = unit.end
    items = _reconcile_items(original_text, merged_items, text, protected_item_boundaries=boundaries)
    if items is None:
        return None
    candidate = dict(segment, items=list[JsonValue](items))
    return candidate["items"] if all(unit.item is not None for unit in source_units(candidate, indexes[0])) else None


def _reconcile_items(
    original_text: str,
    raw_items: JsonValue,
    new_text: str,
    *,
    protected_item_boundaries: Collection[int] = (),
) -> list[JsonDict] | None:
    """Reuse local item ranges without coalescing protected source boundaries."""
    items = _validated_item_chunks(raw_items, original_text)
    if items is None:
        return None
    if original_text == new_text:
        return items

    spans = _item_text_spans(items)
    matcher = difflib.SequenceMatcher(None, original_text, new_text, autojunk=False)
    opcodes = matcher.get_opcodes()
    equal_chars = sum(end - start for tag, start, end, _new_start, _new_end in opcodes if tag == "equal")
    comparable_length = max(1, min(len(original_text), len(new_text)))
    changed_original = len(original_text) - equal_chars
    changed_target = len(new_text) - equal_chars
    if (
        equal_chars == 0
        or equal_chars < max(1, round(comparable_length * 0.25))
        or changed_original > len(original_text) * 0.75
        or changed_target > len(new_text) * 0.75
    ):
        # Without a meaningful unchanged anchor there is no reliable local
        # correspondence.  A coarse whole-cue timestamp would look precise
        # while being effectively fabricated.
        return None
    affected: set[int] = set()
    edited_indexes: dict[int, list[int]] = {}
    for opcode_index, (tag, start, end, new_start, new_end) in enumerate(opcodes):
        if tag == "equal":
            continue
        if start < end:
            indexes = _overlapping_item_indexes(spans, start, end)
        else:
            indexes = _item_index_at_boundary(spans, start)
            if (
                len(indexes) == 2 and indexes[1] in protected_item_boundaries
                and all(char.isspace() or unicodedata.category(char).startswith("P")
                        for char in new_text[new_start:new_end])
            ):
                # Boundary punctuation belongs to the preceding original item;
                # it must not consume the next cue's word time across a pause.
                indexes = indexes[:1]
        if any(index in protected_item_boundaries for index in indexes[1:]):
            return None
        edited_indexes[opcode_index] = indexes
        affected.update(indexes)
    if not affected:
        return None

    components: dict[int, tuple[int, int]] = {}
    sorted_affected = sorted(affected)
    component_start = sorted_affected[0]
    component_end = component_start
    for index in sorted_affected[1:]:
        if index == component_end + 1 and index not in protected_item_boundaries:
            component_end = index
            continue
        components[component_start] = (component_start, component_end)
        component_start = component_end = index
    components[component_start] = (component_start, component_end)
    item_component: dict[int, int] = {
        index: component_start
        for component_start, (first_index, last_index) in components.items()
        for index in range(first_index, last_index + 1)
    }

    target_keys: list[tuple[str, int]] = []
    for opcode_index, (tag, start, end, new_start, new_end) in enumerate(opcodes):
        if tag == "equal":
            for source_index in range(start, end):
                item_index = next(
                    index
                    for index, (item_start, item_end) in enumerate(spans)
                    if item_start <= source_index < item_end
                )
                target_keys.append(("affected", item_component[item_index]) if item_index in item_component else ("item", item_index))
        elif new_start < new_end:
            indexes = edited_indexes[opcode_index]
            if not indexes:
                return None
            component = item_component.get(indexes[0])
            if component is None:
                return None
            target_keys.extend(("affected", component) for _ in range(new_end - new_start))

    runs: list[tuple[tuple[str, int], int, int]] = []
    for index, key in enumerate(target_keys):
        if runs and runs[-1][0] == key:
            previous_key, previous_start, _previous_end = runs[-1]
            runs[-1] = (previous_key, previous_start, index + 1)
        else:
            runs.append((key, index, index + 1))

    reconciled: list[JsonDict] = []
    used_keys: set[tuple[str, int]] = set()
    for key, start, end in runs:
        if key in used_keys:
            # A non-contiguous remap would create duplicate timing ownership.
            return None
        used_keys.add(key)
        text = new_text[start:end]
        if not text:
            continue
        if key[0] == "item":
            item = copy.deepcopy(items[key[1]])
        else:
            first_index, last_index = components[key[1]]
            item = copy.deepcopy(items[first_index])
            item["start"] = items[first_index]["start"]
            item["end"] = items[last_index]["end"]
        item["text"] = text
        reconciled.append(item)
    if not reconciled or "".join(str(item["text"]) for item in reconciled) != new_text:
        return None
    return reconciled


def _validated_items(segment: JsonDict) -> list[JsonDict] | None:
    """Return item timing data only when it can safely be used as atoms."""
    text = segment.get("text")
    raw_items = segment.get("items")
    segment_start = segment.get("start")
    segment_end = segment.get("end")
    if (
        not isinstance(text, str)
        or type(segment_start) is not int
        or type(segment_end) is not int
        or segment_end <= segment_start
    ):
        return None
    items = _validated_item_chunks(raw_items, text)
    if items is None:
        return None
    previous_start = segment_start
    previous_end = segment_start
    for item in items:
        item_start = item["start"]
        item_end = item["end"]
        if (
            type(item_start) is not int
            or type(item_end) is not int
            or item_start < segment_start
            or item_end > segment_end
            or item_start < previous_start
            or item_start < previous_end
            or item_end < previous_end
        ):
            return None
        previous_start = item_start
        previous_end = item_end
    return items

def _has_complete_items(project: JsonDict) -> bool:
    segments = _segments(project)
    return bool(segments) and all(_validated_items(segment) is not None for segment in segments)


def _combine_llm_responses(responses: Sequence[Mapping[str, JsonValue]]) -> JsonDict:
    groups: list[JsonValue] = []
    for response in responses:
        raw_groups = response.get("groups")
        if not isinstance(raw_groups, list):
            raise ValueError("LLM response must contain a groups array")
        groups.extend(raw_groups)
    return {"groups": groups, "annotations": [a for response in responses for a in response.get("annotations", [])]}


def _protocol_prompt(
    operation_prompt: str,
    custom_prompt: str,
    *,
    strict_translation: bool = False,
    item_aware_resegment: bool = False,
) -> str:
    task = f"\n任务：{operation_prompt}" if operation_prompt else ""
    custom = f"\n用户附加要求：{custom_prompt}" if custom_prompt else ""
    if item_aware_resegment:
        return (
            "你处理的是带字词时间码的字幕。输入按顺序包含 cue ID、文字和 items；每个 item 都有不透明 atom ID 与文字。"
            "本次只允许重新组织字幕边界，不得改写、增删或重排任何文字。"
            "不要猜测、输出或修改时间。只返回严格有效的 JSON 对象，不要 Markdown 代码块、注释、解释或额外文字。"
            "返回格式：{\"groups\":[{\"atom_ids\":[\"c0001a0001\",\"c0001a0002\"]}]}。"
            "atom_ids 必须按输入顺序完整覆盖，每个 atom ID 恰好出现一次；每组必须是连续的 atom ID。"
            "不得返回 source_ids、添加未知 atom ID、遗漏 atom ID 或返回空组。"
            f"{task}{custom}"
        )
    if strict_translation:
        return (
            "你处理的是字幕，不是普通文章。输入只有按顺序排列的不透明 cue ID 与文字。"
            "不要猜测、输出或修改时间。只返回严格有效的 JSON 对象，不要 Markdown 代码块、注释、解释或额外文字。"
            "返回格式：{\"groups\":[{\"id\":\"c0001\",\"text\":\"...\"}]}。"
            "规范格式中每个 group 必须包含一个非空 id 和一个非空 text。"
            "兼容接收仅含一个 ID 的 source_ids 数组，但不要主动使用；多个 source_ids 一律无效。"
            "每个输入 cue 必须返回且只能返回一条同 id 的翻译，按输入顺序完整覆盖；"
            "不得合并、拆分、重排、跳过或添加 ID。text 中的双引号、反斜杠和换行必须按 JSON 规则转义。"
            f"{task}{custom}"
        )
    grouping = "source_ids 必须按输入顺序完整覆盖；合并连续字幕时放入同一组，拆分一条字幕时可让连续多组重复同一个 ID。"
    return (
        "你处理的是字幕，不是普通文章。输入只有按顺序排列的不透明 cue ID 与文字。"
        "不要猜测、输出或修改时间。只返回严格有效的 JSON 对象，不要 Markdown 代码块、注释、解释或额外文字。"
        "返回格式：{\"groups\":[{\"source_ids\":[\"c0001\"],\"text\":\"...\"}]}。"
        "每个 group 都必须包含非空 text 字符串；text 中的双引号、反斜杠和换行必须按 JSON 规则转义。"
        f"{grouping}"
        "不得重排 ID、跳过 ID、添加未知 ID 或返回空文字。"
        f"{task}{custom}"
    )


def _llm_cues(
    project: JsonDict, *, include_items: bool = False, include_merge_boundaries: bool = False,
) -> list[dict[str, JsonValue]]:
    cues: list[dict[str, JsonValue]] = []
    previous_end = None
    for index, segment in enumerate(_segments(project), 1):
        cue: dict[str, JsonValue] = {"id": f"c{index:04d}", "text": str(segment["text"])}
        if include_merge_boundaries:
            if previous_end is not None and _proofread_gap_is_boundary(previous_end, _required_ms(segment, "start")):
                cue["no_merge_before"] = True
            previous_end = _required_ms(segment, "end")
        if include_items:
            items = _validated_items(segment)
            if items is None:
                raise ValueError(f"c{index:04d} 缺少可用于重新断句的有效字词时间码")
            cue["items"] = [
                {
                    "id": f"c{index:04d}a{item_index:04d}",
                    "text": str(item["text"]),
                }
                for item_index, item in enumerate(items, 1)
            ]
        cues.append(cue)
    return cues


def _load_input(project_path: Path | None, srt_path: Path | None) -> tuple[JsonDict, Path | None, Path | None]:
    if project_path is not None:
        resolved = project_path.expanduser().resolve()
        return read_project(resolved), resolved, srt_path.expanduser().resolve() if srt_path else None
    if srt_path is not None:
        resolved = srt_path.expanduser().resolve()
        return read_srt(resolved), None, resolved
    raise ValueError("a project or SRT input is required")


def _write(
    project: JsonDict,
    source_project: Path | None,
    source_srt: Path | None,
    operation: str,
    mode: OutputMode,
    warnings: tuple[str, ...] = (),
    output_directory: Path | None = None,
    media_path: Path | None = None,
    comparison_source: Mapping[str, object] | None = None,
    comparison_translation: Mapping[str, object] | None = None,
    reviewed_translation: bool = False,
    bilingual_line_order: str = "",
    srt_project: JsonDict | None = None,
    expected_source_digest: str | None = None,
) -> SubtitleArtifact:
    return write_artifacts(
        project,
        source_project_path=source_project,
        source_srt_path=source_srt,
        operation=operation,
        write_project=mode in {OutputMode.JSON, OutputMode.BOTH},
        write_srt=mode in {OutputMode.SRT, OutputMode.BOTH},
        warnings=warnings,
        output_directory=output_directory,
        media_path=media_path,
        comparison_source=comparison_source,
        comparison_translation=comparison_translation,
        reviewed_translation=reviewed_translation,
        bilingual_line_order=bilingual_line_order,
        srt_project=srt_project,
        expected_source_digest=expected_source_digest,
    )


def _segments(project: JsonDict) -> list[JsonDict]:
    raw_segments = get_main_track(project)["segments"]
    if not isinstance(raw_segments, list):
        raise ValueError("project segments must be an array")
    segments: list[JsonDict] = []
    for segment in raw_segments:
        if not isinstance(segment, dict):
            raise ValueError("project segment must be an object")
        segments.append(segment)
    return segments


def _required_ms(segment: JsonDict, field: str) -> int:
    value = segment.get(field)
    if type(value) is not int:
        raise ValueError(f"segment {field} must be integer milliseconds")
    return value
