# pyright: reportAny=false, reportArgumentType=false, reportAttributeAccessIssue=false, reportUnknownArgumentType=false, reportUnknownMemberType=false

"""Automatic subtitle post-processing after a successful transcription."""

from __future__ import annotations
from maw.project_tracks import get_main_track, get_track

import hashlib
import json
import os
import shutil
import tempfile
import time
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, is_dataclass, replace
from datetime import datetime
from pathlib import Path
from threading import Event
from typing import Final

from maw.combo_validation import validate_requirements
from maw.file_errors import file_error_code, file_write_operation, intermediate_file_operation
from maw.local_log import redact_sensitive_text
from maw.launcher_ai_task import translation_receipt
from maw.launcher_review import Review, ReviewGate, ReviewInputs
from maw.gui_config import load_env
from maw.output_naming import format_elapsed, operation_suffix, postprocess_workspace, resolve_lang, sanitize_component, translation_marker_name
from maw.postprocess import (
    BILINGUAL_LINE_ORDERS,
    FixedProcessRequest,
    LlmPostprocessRequest,
    OutputMode,
    PostprocessStepError,
    Replacement,
    embed_translated_project,
    fixed_process_operation,
    merge_bilingual_project,
    run_fixed_process,
    run_llm_postprocess,
    translation_backfill_warning,
)
from maw.postprocess_translation import attach_translation_project
from maw.postprocess_ai_cleanup import AiCleanupRequest, llm_complete, run_ai_cleanup
from maw.postprocess_resegment import complete_boundaries, fallback_limit, limit_mode, normalize_max_chars
from maw.postprocess_io import (
    _available_output, SourceChangedError, SubtitleArtifact, read_project, verify_source, write_artifacts,
)
from maw.postprocess_llm import (
    DEFAULT_REASONING_MODE,
    LlmSettings,
    LlmClientError,
    complete_subtitle_groups,
    CompletionDispatch,
    normalize_reasoning_mode,
    preset_by_id,
    postprocess_api_key_required,
)
from maw.postprocess_match import (
    DEFAULT_EXTRA_SPLIT_PUNCTUATION,
    DEFAULT_PRESERVE_PUNCTUATION,
    ScriptMatchRequest,
    run_script_match,
)
from maw.postprocess_ocr import OcrDedupArtifact, OcrDedupRequest, OcrRegion, run_ocr_dedup
from maw.postprocess_ffmpeg import BurnSubtitleRequest, MediaToolCancelled, normalize_video_encoder, run_burn_subtitles
from maw.ocr_runtime import OCR_MODEL_ID, run_ocr_in_runtime
from maw.project_preview import JsonDict, JsonValue
from maw.task_publication import COMPARISON_ROLES, PublicationCancelled, file_digest
from maw.text_conversion import TextConversion, normalize_text_conversion_mode


POSTPROCESS_PLAN_VERSION: Final[int] = 2
POSTPROCESS_CONFIG_FILENAME: Final[str] = "maw-postprocess.json"
STEP_ORDER: Final[tuple[str, ...]] = (
    "match",
    "cleanup",
    "replace",
    "proofread",
    "resegment",
    "ocr",
    "translate",
    "burn",
)
TRANSLATION_TARGETS: Final[frozenset[str]] = frozenset({"zh", "en"})
_REVIEW_STEPS = {"cleanup", "proofread", "resegment", "combo", "translate"}
_BILLABLE_STEPS = _REVIEW_STEPS
SCRIPT_EXTENSIONS: Final[frozenset[str]] = frozenset({".txt", ".md", ".markdown"})
# 断句符号的唯一真源：文稿匹配与转写共用。不再有隐式基础断句集，
# 默认值即完整清单，用户删除某行 = 该符号不再断句、也不再从句尾剥除。
VIDEO_EXTENSIONS: Final[frozenset[str]] = frozenset({
    ".mp4", ".mkv", ".avi", ".mov", ".wmv", ".flv", ".webm", ".ts", ".m4v",
})


def default_postprocess_plan() -> dict[str, object]:
    return {
        "version": POSTPROCESS_PLAN_VERSION,
        "enabled": False,
        "manualReview": False,
        "reviewBold": False,
        "retainIntermediate": True,
        "steps": [
            {
                "id": "match",
                "enabled": False,
                "scriptPath": "",
                "scriptSourceMode": "file",
                "scriptText": "",
                "matchMode": "script",
                "aiCleanup": False,
                "aiCleanupNotes": "",
                "providerId": "deepseek",
                "extraSplitPunctuation": list(DEFAULT_EXTRA_SPLIT_PUNCTUATION),
                "preservePunctuation": list(DEFAULT_PRESERVE_PUNCTUATION),
                "cleanMarkdownSymbols": False,
            },
            {"id": "cleanup", "enabled": False, "scriptPath": "", "providerId": "deepseek", "customPrompt": "", "generateComparison": False, "cleanMarkdownSymbols": True, "reviewEnabled": False},
            {"id": "replace", "enabled": False, "replacements": [], "replacementSeparator": "arrow", "replacementTrim": True, "replacementCustomSeparator": "", "conversion": TextConversion.OFF.value},
            {"id": "proofread", "enabled": False, "providerId": "deepseek", "customPrompt": "", "generateComparison": False},
            {"id": "resegment", "enabled": False, "providerId": "deepseek", "customPrompt": "", "generateComparison": False, "limitMode": "inherit", "maxChars": 0, "asrMaxLen": 18, "asrMaxWords": 13},
            {"id": "ocr", "enabled": False, "videoPath": "", "videoPathMode": "", "regionMode": "full", "regionX1": 0.0, "regionY1": 0.0, "regionX2": 100.0, "regionY2": 100.0, "threshold": 0.5, "report": False},
            {"id": "translate", "enabled": False, "providerId": "deepseek", "target": "zh", "mergeBilingual": False, "embedTranslations": False, "bilingualLineOrder": "", "customPrompt": "", "generateComparison": False, "skipTargetLanguage": True},
            {"id": "burn", "enabled": False, "videoEncoder": "auto"},
        ],
    }


def normalize_plan(raw: object) -> dict[str, object]:
    """Return a safe, versioned plan containing only supported step fields."""

    defaults = default_postprocess_plan()
    if not isinstance(raw, Mapping):
        return defaults
    # v1 计划依赖隐式基础断句集（，。,. + 换行）；v2 起断句符号完全来自
    # 配置。旧计划一次性并入默认断句清单，避免 ，。 断句行为倒退。
    legacy_plan = raw.get("version") != POSTPROCESS_PLAN_VERSION
    for key in ("manualReview", "reviewBold"):
        if not isinstance(raw.get(key, False), bool):
            raise ValueError(f"{key} 必须为布尔值。")
    plan: dict[str, object] = {
        "version": POSTPROCESS_PLAN_VERSION,
        "enabled": bool(raw.get("enabled")),
        "manualReview": raw.get("manualReview", False),
        "reviewBold": raw.get("reviewBold", False),
        "retainIntermediate": bool(raw.get("retainIntermediate", defaults["retainIntermediate"])),
        "steps": [],
    }
    by_id: dict[str, Mapping[str, object]] = {}
    raw_steps = raw.get("steps")
    if isinstance(raw_steps, Sequence) and not isinstance(raw_steps, (str, bytes)):
        for item in raw_steps:
            if isinstance(item, Mapping):
                step_id = str(item.get("id") or "")
                if step_id in STEP_ORDER:
                    by_id[step_id] = item
    legacy_match = by_id.get("match", {})
    if legacy_match.get("aiCleanup") is True:
        if "cleanup" not in by_id:
            by_id["cleanup"] = {
                "id": "cleanup", "enabled": legacy_match.get("enabled", False),
                "scriptPath": legacy_match.get("scriptPath", ""), "providerId": legacy_match.get("providerId", "deepseek"),
                "customPrompt": legacy_match.get("aiCleanupNotes", ""),
            }
        by_id["match"] = {**legacy_match, "enabled": False, "aiCleanup": False}
    normalized_steps: list[dict[str, object]] = []
    for default_step in defaults["steps"]:
        assert isinstance(default_step, dict)
        step_id = str(default_step["id"])
        source = by_id.get(step_id, {})
        step = dict(default_step)
        step["enabled"] = bool(source.get("enabled"))
        if plan["manualReview"] and step_id in {"proofread", "resegment", "translate"} and "taskPrompt" in source:
            step["taskPrompt"] = str(source["taskPrompt"] or "")
        replacement_trim = bool(source.get("replacementTrim", True))
        for key in default_step:
            if key in {"id", "enabled"} or key not in source:
                continue
            value = source[key]
            if key == "replacements":
                step[key] = _normalize_replacements(value, trim=replacement_trim)
            elif key == "replacementTrim":
                step[key] = bool(value)
            elif key == "conversion":
                step[key] = normalize_text_conversion_mode(value).value
            elif key in ("asrMaxLen", "asrMaxWords"):
                step[key] = fallback_limit(value, int(default_step[key]))
            elif key == "maxChars":
                try:
                    step[key] = normalize_max_chars(value)
                except ValueError:
                    step[key] = str(value)
            elif key == "target":
                # Keep unsupported explicit targets visible to validate_plan.
                step[key] = str(value or "zh")
            elif key == "mergeBilingual":
                step[key] = bool(value)
            elif key == "embedTranslations":
                step[key] = bool(value)
            elif key == "skipTargetLanguage":
                step[key] = value is not False
            elif key == "bilingualLineOrder":
                step[key] = str(value or "") if str(value or "") in BILINGUAL_LINE_ORDERS else ""
            elif key in {"regionX1", "regionY1", "regionX2", "regionY2", "threshold"}:
                step[key] = _number_or_default(value, step[key])
            elif key in {"report", "generateComparison", "reviewEnabled"}:
                step[key] = bool(value)
            elif key == "matchMode":
                step[key] = str(value or "script") if str(value or "script") in {"script", "text"} else "script"
            elif key == "scriptSourceMode":
                step[key] = "text" if value == "text" else "file"
            elif key == "scriptText":
                step[key] = value if isinstance(value, str) else ""
            elif key == "aiCleanup":
                step[key] = bool(value)
            elif key == "aiCleanupNotes":
                step[key] = str(value or "").strip()
            elif key == "cleanMarkdownSymbols":
                step[key] = bool(value)
            elif key == "videoPathMode":
                mode = str(value or "").strip()
                step[key] = mode if mode in {"", "auto", "manual"} else ""
            elif key == "videoEncoder":
                step[key] = normalize_video_encoder(value)
            elif key in {"extraSplitPunctuation", "preservePunctuation"}:
                step[key] = [str(item).strip() for item in value if str(item).strip()] if isinstance(value, Sequence) and not isinstance(value, (str, bytes)) else []
            else:
                step[key] = str(value or "").strip()
        if step_id == "resegment" and not source.get("limitMode"):
            step["limitMode"] = "custom" if step["maxChars"] else "inherit"
        if step_id == "match":
            extra = step.get("extraSplitPunctuation")
            preserve = step.get("preservePunctuation")
            if legacy_plan and isinstance(extra, list) and isinstance(preserve, list):
                legacy_preserved = {"？", "！", "?", "!"}
                migrated = [
                    symbol
                    for symbol in preserve
                    if symbol in legacy_preserved and symbol not in extra
                ]
                if migrated:
                    step["extraSplitPunctuation"] = [*extra, *migrated]
            if legacy_plan and isinstance(step.get("extraSplitPunctuation"), list):
                merged = [str(item) for item in step["extraSplitPunctuation"] if str(item)]
                merged.extend(
                    symbol
                    for symbol in DEFAULT_EXTRA_SPLIT_PUNCTUATION
                    if symbol not in merged
                )
                step["extraSplitPunctuation"] = merged
        normalized_steps.append(step)
    plan["steps"] = normalized_steps
    return plan


def enabled_steps(plan: Mapping[str, object]) -> list[dict[str, object]]:
    raw_steps = plan.get("steps")
    if not isinstance(raw_steps, Sequence) or isinstance(raw_steps, (str, bytes)):
        return []
    by_id = {
        str(item.get("id")): dict(item)
        for item in raw_steps
        if isinstance(item, Mapping) and str(item.get("id") or "") in STEP_ORDER and bool(item.get("enabled"))
    }
    return [by_id[step_id] for step_id in STEP_ORDER if step_id in by_id]


def _execution_steps(plan: Mapping[str, object], manifest: Mapping[str, object] | None = None) -> list[dict]:
    """Compile only the execution order. Keep the user's individual settings intact."""
    steps = enabled_steps(plan)
    if not plan.get("manualReview"):
        return steps
    bold = plan.get("reviewBold") is True
    selected = [step for step in steps if step["id"] in ("proofread", "resegment")]
    if selected and (bold or len(selected) == 2):
        first = steps.index(selected[0])
        provider = selected[0].get("providerId") or "deepseek"
        prompt = str(selected[0].get("customPrompt") or "")
        compatible = steps[first:first + len(selected)] == selected and all(
            (step.get("providerId") or "deepseek") == provider
            and step.get("customPrompt") == prompt and "taskPrompt" not in step
            for step in selected
        )
        if compatible:
            try:
                validate_requirements(prompt)
            except ValueError:
                compatible = False
        if compatible:
            # A pre-combination manual checkpoint may already have paid for one
            # of the two steps. Resume its exact sequence, never recombine it.
            if manifest is not None and not bold:
                rows = manifest.get("steps")
                if _same_step_sequence(steps, rows):
                    return steps
            combo = {
                "id": "combo", "providerId": provider, "customPrompt": prompt,
                **{key: selected[-1][key] for key in ("maxChars", "limitMode", "asrMaxLen", "asrMaxWords")
                   if selected[-1]["id"] == "resegment" and key in selected[-1]},
                "generateComparison": any(s.get("generateComparison") for s in selected),
                "comboOptions": {"proofread": selected[0]["id"] == "proofread",
                                 "resegment": selected[-1]["id"] == "resegment", "bold": bold},
            }
            return [*steps[:first], combo, *steps[first + len(selected):]]
    if bold:
        raise ValueError("局部加粗需要启用校对或重新断句，并使用相同供应商和兼容的提示要求。请调整设置或关闭加粗。")
    return steps


def preview_steps(raw_plan: object) -> list[dict]:
    """Use the new-run compiler without exposing prompts, file paths or settings."""
    plan = normalize_plan(raw_plan)
    if not plan["enabled"]:
        return []
    return [{"id": step["id"], "review": bool(plan["manualReview"] and step["id"] in _REVIEW_STEPS),
             **({"comboOptions": step["comboOptions"]} if "comboOptions" in step else {})}
            for step in _execution_steps(plan)]


def _step_identity(step: dict) -> dict:
    identity = {"id": step["id"]}
    if step["id"] == "combo":
        identity["comboOptions"] = dict(step["comboOptions"])
    return identity


def _same_step_sequence(steps: list[dict], rows: object) -> bool:
    return isinstance(rows, list) and len(rows) == len(steps) and all(
        isinstance(row, dict) and all(row.get(k) == v for k, v in _step_identity(step).items())
        for step, row in zip(steps, rows)
    )


def _llm_operation(step: Mapping[str, object]) -> str:
    if step["id"] == "cleanup":
        return "ai_cleanup"
    if step["id"] == "translate":
        return "translate_zh" if (step.get("target") or "zh") == "zh" else "translate_en"
    return str(step["id"])


def postprocess_config_path(env_path: Path) -> Path:
    return Path(env_path).expanduser().resolve().with_name(POSTPROCESS_CONFIG_FILENAME)


def load_postprocess_config(path: Path) -> dict[str, object]:
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except (FileNotFoundError, OSError, UnicodeError, json.JSONDecodeError):
        return {"version": POSTPROCESS_PLAN_VERSION, "plan": default_postprocess_plan(), "verification": {}}
    if not isinstance(raw, Mapping):
        return {"version": POSTPROCESS_PLAN_VERSION, "plan": default_postprocess_plan(), "verification": {}}
    verification = raw.get("verification")
    return {
        "version": POSTPROCESS_PLAN_VERSION,
        "plan": normalize_plan(raw.get("plan")),
        "verification": dict(verification) if isinstance(verification, Mapping) else {},
    }


def load_postprocess_plan(env_path: Path) -> dict[str, object]:
    return normalize_plan(load_postprocess_config(postprocess_config_path(env_path)).get("plan"))


def save_postprocess_plan(env_path: Path, raw_plan: object) -> dict[str, object]:
    path = postprocess_config_path(env_path)
    config = load_postprocess_config(path)
    plan = normalize_plan(raw_plan)
    _save_config(path, {"version": POSTPROCESS_PLAN_VERSION, "plan": plan, "verification": config.get("verification", {})})
    return plan


def _llm_values(env_path: Path, provider_id: str) -> dict[str, str]:
    preset = preset_by_id(provider_id)
    values = load_env(env_path)
    prefix = preset.env_prefix
    api_key = os.environ.get(f"{prefix}_API_KEY") or values.get(f"{prefix}_API_KEY", "")
    if provider_id == "qwen" and not api_key:
        api_key = os.environ.get("DASHSCOPE_API_KEY") or values.get("DASHSCOPE_API_KEY", "")
    return {
        "apiKey": api_key,
        "baseUrl": os.environ.get(f"{prefix}_BASE_URL") or values.get(f"{prefix}_BASE_URL", "") or preset.base_url,
        "model": os.environ.get(f"{prefix}_MODEL") or values.get(f"{prefix}_MODEL", "") or preset.model,
        "reasoningMode": os.environ.get(f"{prefix}_REASONING_MODE") or values.get(f"{prefix}_REASONING_MODE", DEFAULT_REASONING_MODE),
    }


def _llm_fingerprint(provider_id: str, values: Mapping[str, str]) -> str:
    payload = {
        "providerId": provider_id,
        "apiKey": values.get("apiKey", ""),
        "baseUrl": values.get("baseUrl", ""),
        "model": values.get("model", ""),
    }
    # Keep existing verification records for the original default setting.
    mode = values.get("reasoningMode") or DEFAULT_REASONING_MODE
    if mode != DEFAULT_REASONING_MODE:
        payload["reasoningMode"] = mode
    return hashlib.sha256(json.dumps(payload, ensure_ascii=False, sort_keys=True).encode("utf-8")).hexdigest()


def is_llm_verified(env_path: Path, provider_id: str) -> bool:
    values = _llm_values(env_path, provider_id)
    config = load_postprocess_config(postprocess_config_path(env_path))
    verification = config.get("verification")
    return isinstance(verification, Mapping) and verification.get(provider_id) == _llm_fingerprint(provider_id, values)


def record_llm_verification(env_path: Path, provider_id: str, values: Mapping[str, str] | None = None) -> None:
    path = postprocess_config_path(env_path)
    config = load_postprocess_config(path)
    verification = dict(config.get("verification") or {})
    current = dict(values or _llm_values(env_path, provider_id))
    verification[provider_id] = _llm_fingerprint(provider_id, current)
    _save_config(path, {"version": POSTPROCESS_PLAN_VERSION, "plan": config["plan"], "verification": verification})


def invalidate_llm_verification_if_changed(
    env_path: Path,
    provider_id: str,
    previous_values: Mapping[str, str],
    current_values: Mapping[str, str],
) -> None:
    if _llm_fingerprint(provider_id, previous_values) == _llm_fingerprint(provider_id, current_values):
        return
    path = postprocess_config_path(env_path)
    config = load_postprocess_config(path)
    verification = dict(config.get("verification") or {})
    verification.pop(provider_id, None)
    _save_config(path, {"version": POSTPROCESS_PLAN_VERSION, "plan": config["plan"], "verification": verification})


def postprocess_provider_status(env_path: Path, provider_id: str) -> dict[str, object]:
    values = _llm_values(env_path, provider_id)
    return {
        "verified": is_llm_verified(env_path, provider_id),
        "hasApiKey": bool(values["apiKey"]),
        "apiKeyRequired": postprocess_api_key_required(provider_id, values["baseUrl"]),
        "hasBaseUrl": bool(values["baseUrl"]),
        "hasModel": bool(values["model"]),
    }


def snapshot_postprocess_llm_settings(
    env_path: Path,
    plan: Mapping[str, object],
) -> dict[str, dict[str, str]]:
    """Capture effective LLM settings for a run without writing them anywhere."""

    snapshot: dict[str, dict[str, str]] = {}
    for step in enabled_steps(plan):
        step_id = str(step.get("id") or "")
        if step_id == "match":
            if step.get("aiCleanup") is not True:
                continue
        elif step_id not in {"cleanup", "proofread", "resegment", "translate"}:
            continue
        provider_id = str(step.get("providerId") or "deepseek")
        if provider_id in snapshot:
            continue
        values = _llm_values(env_path, provider_id)
        snapshot[provider_id] = {
            "apiKey": values["apiKey"],
            "baseUrl": values["baseUrl"],
            "model": values["model"],
            "verified": "1" if is_llm_verified(env_path, provider_id) else "",
            "reasoningMode": normalize_reasoning_mode(values["reasoningMode"]),
        }
    return snapshot


def _llm_provider_error(
    step: Mapping[str, object],
    *,
    env_path: Path,
    llm_settings: Mapping[str, Mapping[str, str]] | None,
) -> dict[str, str] | None:
    """Return the blocking provider configuration error for one LLM step."""

    provider_id = str(step.get("providerId") or "deepseek")
    status = _snapshot_provider_status(llm_settings.get(provider_id), provider_id) if llm_settings and provider_id in llm_settings else postprocess_provider_status(env_path, provider_id)
    if not status["hasApiKey"] and status["apiKeyRequired"]:
        return {"step": str(step.get("id") or ""), "field": "llmApiKey", "message": "LLM 供应商缺少 API Key，请在工具箱设置中填写并保存。"}
    if not status["hasBaseUrl"]:
        return {"step": str(step.get("id") or ""), "field": "llmBaseUrl", "message": "LLM 供应商缺少 API URL，请在工具箱设置中填写并保存。"}
    if not status["hasModel"]:
        return {"step": str(step.get("id") or ""), "field": "llmModel", "message": "LLM 供应商缺少模型，请在工具箱设置中填写并保存。"}
    if not status["verified"]:
        return {"step": str(step.get("id") or ""), "field": "llmModel", "message": "LLM 连接尚未验证，请在设置中点击“测试连接”。"}
    return None


def validate_plan(
    raw_plan: object,
    *,
    env_path: Path,
    media_path: Path,
    ffmpeg_path: Path | None = None,
    llm_settings: Mapping[str, Mapping[str, str]] | None = None,
) -> tuple[dict[str, object], tuple[dict[str, str], ...]]:
    plan = normalize_plan(raw_plan)
    if not bool(plan.get("enabled")):
        return plan, ()
    errors: list[dict[str, str]] = []
    active_steps = enabled_steps(plan)
    if plan["manualReview"]:
        try:
            _execution_steps(plan)
        except ValueError as error:
            return plan, ({"step": "combo", "field": "autoReviewBold", "message": str(error)},)
    if not active_steps:
        return plan, ({"step": "", "field": "autoPostprocessEnabled", "message": "启用自动后处理时至少选择一个处理步骤。"},)
    for step in active_steps:
        step_id = str(step["id"])
        if step_id == "match":
            if step.get("scriptSourceMode") == "text":
                if not str(step.get("scriptText") or "").strip():
                    errors.append({"step": step_id, "field": "postprocessScriptText", "message": "请输入文稿内容。"})
            else:
                path = Path(str(step.get("scriptPath") or "")).expanduser()
                if path.suffix.lower() not in SCRIPT_EXTENSIONS or not path.is_file():
                    errors.append({"step": step_id, "field": "postprocessScriptPath", "message": "文稿匹配需要一个存在的 .txt、.md 或 .markdown 文稿文件。"})
            if step.get("aiCleanup") is True:
                provider_error = _llm_provider_error(step, env_path=env_path, llm_settings=llm_settings)
                if provider_error is not None:
                    errors.append(provider_error)
        elif step_id in {"cleanup", "proofread", "resegment", "translate"}:
            provider_error = _llm_provider_error(step, env_path=env_path, llm_settings=llm_settings)
            if provider_error is not None:
                errors.append(provider_error)
            if step_id == "resegment":
                if "taskPrompt" in step:
                    errors.append({"step": step_id, "field": "postprocessPrompt", "message": "断句协议不允许替换任务提示词，请使用附加要求。"})
                try:
                    limit_mode(step.get("limitMode"), normalize_max_chars(step.get("maxChars")))
                except ValueError as error:
                    errors.append({"step": step_id, "field": "postprocessResegmentMaxChars", "message": str(error)})
            if step_id == "cleanup" and str(step.get("scriptPath") or "").strip():
                path = Path(str(step["scriptPath"])).expanduser()
                if path.suffix.lower() not in SCRIPT_EXTENSIONS or not path.is_file():
                    errors.append({"step": step_id, "field": "postprocessCleanupScriptPath", "message": "参考文稿必须是存在的文本文件，也可留空。"})
            if step_id == "translate" and str(step.get("target") or "zh") not in TRANSLATION_TARGETS:
                errors.append({"step": step_id, "field": "autoTranslateTarget", "message": "翻译目标必须是中文或英文。"})
            if step_id == "translate" and bool(step.get("mergeBilingual")) and bool(step.get("embedTranslations")):
                errors.append({"step": step_id, "field": "autoTranslateMergeBilingual", "message": "「将双语字幕合并为单个字幕」与「只翻译非中文（英文）的字幕」不能同时启用，请只选择一个输出方式。"})
        elif step_id == "ocr":
            video_text = str(step.get("videoPath") or "").strip()
            video = Path(video_text).expanduser() if video_text else media_path
            if video.suffix.lower() not in VIDEO_EXTENSIONS or not video.is_file():
                errors.append({"step": step_id, "field": "ocrVideoPath", "message": "OCR 字幕去重需要一个存在的视频文件。音频转写请在工具箱中指定视频。"})
            region_mode = str(step.get("regionMode") or "full")
            if region_mode not in {"full", "bottom30", "custom"}:
                errors.append({"step": step_id, "field": "ocrRegionMode", "message": "OCR 画面区域配置无效。"})
            elif region_mode == "custom":
                coordinates = {
                    "ocrRegionX1": _number_or_default(step.get("regionX1"), 0),
                    "ocrRegionY1": _number_or_default(step.get("regionY1"), 0),
                    "ocrRegionX2": _number_or_default(step.get("regionX2"), 100),
                    "ocrRegionY2": _number_or_default(step.get("regionY2"), 100),
                }
                if any(value < 0 or value > 100 for value in coordinates.values()):
                    errors.append({"step": step_id, "field": "ocrRegionX1", "message": "OCR 自定义画面区域必须在 0 到 100 之间。"})
                elif coordinates["ocrRegionX2"] <= coordinates["ocrRegionX1"]:
                    errors.append({"step": step_id, "field": "ocrRegionX2", "message": "OCR 自定义区域的右边界必须大于左边界。"})
                elif coordinates["ocrRegionY2"] <= coordinates["ocrRegionY1"]:
                    errors.append({"step": step_id, "field": "ocrRegionY2", "message": "OCR 自定义区域的下边界必须大于上边界。"})
            threshold = _number_or_default(step.get("threshold"), 0.5)
            if not 0 <= threshold <= 1:
                errors.append({"step": step_id, "field": "ocrThreshold", "message": "OCR 相似度阈值必须在 0 到 1 之间。"})
            if ffmpeg_path is None or not ffmpeg_path.is_file():
                errors.append({"step": step_id, "field": "ocrVideoPath", "message": "找不到 FFmpeg，无法执行 OCR 字幕去重。"})
        elif step_id == "burn":
            # 自动流程的烧录由转写原媒体直接驱动，不要求预先填写；
            # 原媒体是音频时按「绿幕视频」处理（用字幕时间轴生成绿幕底）。
            if not media_path.is_file():
                errors.append({"step": step_id, "field": "mediaPath", "message": "找不到原始媒体文件，无法烧录字幕。"})
            if ffmpeg_path is None or not ffmpeg_path.is_file():
                errors.append({"step": step_id, "field": "mediaPath", "message": "找不到 FFmpeg，无法烧录字幕。"})
    return plan, tuple(errors)


@dataclass(frozen=True, slots=True)
class PipelineResult:
    project_path: Path
    srt_path: Path
    run_directory: Path
    completed_steps: tuple[str, ...]
    warnings: tuple[str, ...] = ()
    translated_srt_path: Path | None = None
    media_path: Path | None = None
    skipped_steps: tuple[str, ...] = ()
    completion_manifest_path: Path | None = None
    fallback_batches: int = 0
    resegment_summary: dict[str, object] | None = None
    proofread_review: bool = False


class PostprocessCancelled(RuntimeError):
    """Raised when the transcription cancellation event reaches the pipeline."""


class PostprocessPipelineError(RuntimeError):
    """A failed step with enough local state to support a later retry."""

    def __init__(
        self,
        message: str,
        *,
        run_directory: Path,
        failed_index: int,
        current_project: Path,
        current_srt: Path,
        completed_steps: Sequence[str],
        failed_step: str = "",
        cause: BaseException | None = None,
        review_completed: bool = False,
    ) -> None:
        super().__init__(message)
        self.run_directory = run_directory
        self.failed_index = failed_index
        self.current_project = current_project
        self.current_srt = current_srt
        self.completed_steps = tuple(completed_steps)
        self.failed_step = failed_step
        self.review_completed = review_completed
        self.category = str(getattr(cause, "category", "") or "")
        status_code = getattr(cause, "status_code", None)
        self.status_code = status_code if isinstance(status_code, int) else None
        self.diagnostic = str(getattr(cause, "diagnostic", "") or "")


PipelineEvent = Callable[[Mapping[str, object]], None]


def _pipeline_artifact_label(operation: str, *, lang: str) -> str:
    """Return the concise stage label used inside an automatic run directory."""
    marker = operation.rsplit("-", 1)[-1] if operation.startswith("translate-") else ""
    if marker in {"bilingual", "combined", "backfill"}:
        return translation_marker_name(marker, lang=lang)
    return operation_suffix(operation, lang=lang).lstrip(".")


def _pipeline_artifact_base(source_stem: str, index: int, operation: str, *, lang: str) -> str:
    stem = sanitize_component(source_stem, "字幕")
    postprocess = operation_suffix("postprocess", lang=lang).lstrip(".")
    label = sanitize_component(_pipeline_artifact_label(operation, lang=lang), "产物")
    return f"{stem}.{postprocess}.{index}.{label}"


def _pipeline_artifact_path(
    run_directory: Path,
    source_stem: str,
    index: int,
    operation: str,
    suffix: str,
    *,
    lang: str,
) -> Path:
    return run_directory / f"{_pipeline_artifact_base(source_stem, index, operation, lang=lang)}{suffix}"


def _pipeline_step_operation(step: Mapping[str, object]) -> str:
    step_id = str(step.get("id") or "")
    if step_id == "cleanup" or step_id == "match" and step.get("aiCleanup") is True:
        return "ai_cleanup"
    if step_id == "translate":
        target = str(step.get("target") or "zh")
        return f"translate-{target}"
    if step_id == "replace":
        replacements = tuple(
            Replacement(source=str(item.get("source") or ""), target=str(item.get("target") or ""))
            for item in _normalize_replacements(step.get("replacements"))
            if isinstance(item, Mapping) and str(item.get("source") or "")
        )
        return fixed_process_operation(replacements, normalize_text_conversion_mode(step.get("conversion")))
    if step_id == "ocr":
        return "ocr-dedup"
    return step_id


def _available_pipeline_destinations(
    run_directory: Path,
    source_stem: str,
    index: int,
    operation: str,
    paths: Sequence[Path],
    *,
    lang: str,
) -> tuple[Path, ...]:
    base = _pipeline_artifact_base(source_stem, index, operation, lang=lang)
    counter = 1
    while True:
        marker = "" if counter == 1 else f"-{counter}"
        destinations = tuple(run_directory / f"{base}{marker}{path.suffix}" for path in paths)
        if all(
            not destination.exists()
            or destination.resolve() == path.expanduser().resolve()
            for destination, path in zip(destinations, paths, strict=True)
        ):
            return destinations
        counter += 1


@intermediate_file_operation
def _relocate_pipeline_artifact(path: Path, destination: Path) -> Path:
    source = path.expanduser().resolve()
    target = destination.expanduser().resolve()
    if source == target:
        return target
    target.parent.mkdir(parents=True, exist_ok=True)
    if source.parent == target.parent:
        source.replace(target)
    else:
        _copy_atomic(source, target, project_file=source.suffix.lower() in {".mosp", ".json"})
    return target


def _number_pipeline_artifact(
    artifact: SubtitleArtifact | OcrDedupArtifact,
    *,
    run_directory: Path,
    source_stem: str,
    index: int,
    operation: str,
    lang: str,
) -> tuple[SubtitleArtifact | OcrDedupArtifact, int]:
    paths = tuple(path for path in (artifact.project_path, artifact.srt_path) if isinstance(path, Path))
    if not paths:
        return artifact, index
    destinations = _available_pipeline_destinations(
        run_directory,
        source_stem,
        index,
        operation,
        paths,
        lang=lang,
    )
    renamed = iter(destinations)
    project_path = _relocate_pipeline_artifact(artifact.project_path, next(renamed)) if artifact.project_path is not None else None
    srt_path = _relocate_pipeline_artifact(artifact.srt_path, next(renamed)) if artifact.srt_path is not None else None
    if is_dataclass(artifact):
        renamed = replace(artifact, project_path=project_path, srt_path=srt_path)
    else:
        # 保持对旧版 OCR 适配器（只提供最小属性对象）的兼容。
        renamed = SubtitleArtifact(
            source_project_path=getattr(artifact, "source_project_path", None),
            source_srt_path=getattr(artifact, "source_srt_path", None),
            project_path=project_path,
            srt_path=srt_path,
            warnings=tuple(getattr(artifact, "warnings", ()) or ()),
            translated_srt_path=getattr(artifact, "translated_srt_path", None),
        )
    return renamed, index + 1


@intermediate_file_operation
def _ensure_initial_pipeline_artifacts(
    run_directory: Path,
    source_project_path: Path,
    source_srt_path: Path,
    *,
    source_stem: str,
    lang: str,
    manifest: Mapping[str, object],
) -> tuple[Path, Path]:
    defaults = (
        _pipeline_artifact_path(run_directory, source_stem, 0, "original", source_project_path.suffix, lang=lang),
        _pipeline_artifact_path(run_directory, source_stem, 0, "original", source_srt_path.suffix, lang=lang),
    )
    targets: list[Path] = []
    for key, default in zip(("initialProjectPath", "initialSrtPath"), defaults, strict=True):
        raw = str(manifest.get(key) or "").strip()
        candidate = Path(raw).expanduser().resolve() if raw else default
        if candidate.parent != run_directory.expanduser().resolve():
            candidate = default
        targets.append(candidate)
    project_target, srt_target = targets
    if not project_target.is_file():
        _copy_atomic(source_project_path, project_target, project_file=True)
    if not srt_target.is_file():
        _copy_atomic(source_srt_path, srt_target)
    return project_target, srt_target


def _bind_review_inputs(manifest: dict, directory: Path, project: Path, srt: Path, resume_from: int) -> ReviewInputs:
    """Pin the original pair, plus the completed prefix when explicitly resumed."""
    inputs = ReviewInputs()
    manifest["sourceProjectSha256"] = inputs.bind(project, manifest.get("sourceProjectSha256"))
    manifest["sourceSrtSha256"] = inputs.bind(srt, manifest.get("sourceSrtSha256"))
    for row in manifest["steps"][:resume_from]:
        for key in ("project", "srt", "translatedSrt"):
            if not row.get(key + "Path") and key == "translatedSrt":
                continue
            path = Path(row[key + "Path"])
            if path not in (project, srt) and path.resolve().parent != directory.resolve():
                raise SourceChangedError("核验依赖的中间文件不在本次工作目录。")
            inputs.bind(path, row.get(key + "Sha256"))
    return inputs


def review_requires_project(source: Path, result: Path) -> bool:
    """Compare the approved output with the recognition snapshot, including on resume."""
    before, after = read_project(source), read_project(result)
    if any(before.get(key) != after.get(key) for key in ("markers", "gap_remove")):
        return True

    def non_text(project):
        # A plain translation creates a whole new track. Only compare cues
        # carrying project-only state, including styles that were removed.
        return {
            (track["id"], cue["id"]): (cue.get("inline_bold"), cue.get("inline_color"), cue.get("disabled") is True)
            for track in project["tracks"] for cue in track["segments"]
            if cue.get("inline_bold") or cue.get("inline_color") or cue.get("disabled") is True
        }

    return non_text(before) != non_text(after)


def _review_receipt(receipt: Mapping[str, object]) -> dict:
    """Expose only the existing post-commit summary, never the review session."""
    fields = ("taskId", "snapshotId", "batchId", "host", "trigger", "source", "policy", "status",
              "total", "appliedCount", "skippedCount", "truncated")
    summary = {key: receipt[key] for key in fields if isinstance(receipt.get(key), (str, int))}
    rows = receipt.get("results")
    if isinstance(rows, list):
        summary["results"] = [
            {key: row[key] for key in ("id", "status", "reason") if isinstance(row.get(key), str)}
            for row in rows[:100] if isinstance(row, Mapping)
        ]
    output = receipt.get("output")
    if isinstance(output, Mapping):
        keys = ("mode", "secondaryAction", "secondaryBefore", "secondaryAfter", "mainChanged")
        summary["output"] = {key: output[key] for key in keys if isinstance(output.get(key), (str, int))}
    return summary


def run_postprocess_pipeline(
    plan: Mapping[str, object],
    *,
    media_path: Path,
    project_path: Path,
    srt_path: Path,
    env_path: Path,
    ffmpeg_path: Path | None,
    ocr_runtime_root: str | Path | None = None,
    cancel_event: Event,
    on_event: PipelineEvent | None = None,
    llm_settings: Mapping[str, Mapping[str, str]] | None = None,
    resume_directory: Path | None = None,
    resume_from: int = 0,
    resume_project_path: Path | None = None,
    resume_srt_path: Path | None = None,
    ui_language: str | None = None,
    managed=None,
    review: Review | None = None,
) -> PipelineResult:
    if plan.get("manualReview") is True and not callable(review):
        raise ValueError("人工核验需要可交互的核验回调。")
    if plan.get("manualReview") is not True:
        review = None
    if review is not None and resume_from and resume_directory is None:
        raise ValueError("恢复人工核验流程需要原有步骤清单。")
    language = resolve_lang(ui_language)
    normalized, errors = validate_plan(plan, env_path=env_path, media_path=media_path, ffmpeg_path=ffmpeg_path, llm_settings=llm_settings)
    if errors:
        raise ValueError(errors[0]["message"])
    steps = _execution_steps(normalized)
    if not steps:
        raise ValueError("自动后处理没有选择任何步骤。")
    if managed is not None:
        run_directory = managed.work / "postprocess"
        if resume_directory is None:
            run_directory.mkdir(mode=0o700, exist_ok=True)
            if run_directory.resolve(strict=True) != run_directory or any(run_directory.iterdir()):
                raise ValueError("Post-processing workspace is not an empty task directory")
        elif resume_directory != run_directory or run_directory.resolve(strict=True) != run_directory:
            raise ValueError("Mismatch in managed post-processing workspace")
    else:
        run_directory = resume_directory.expanduser().resolve() if resume_directory is not None else _create_run_directory(media_path, lang=language)
    if resume_directory is not None and not run_directory.is_dir():
        raise ValueError(f"找不到可恢复的后处理目录：{run_directory}")
    source_stem = srt_path.stem or project_path.stem
    manifest: dict[str, object]
    if resume_directory is not None:
        manifest = _load_manifest(run_directory)
        if review is not None:
            steps = _execution_steps(normalized, manifest)
            rows = manifest.get("steps")
            if (not _same_step_sequence(steps, rows) or not 0 <= resume_from <= len(steps)
                    or any((row.get("status") in ("done", "skipped")) != (index < resume_from)
                           for index, row in enumerate(rows))):
                raise ValueError("核验步骤与恢复清单不匹配，已停止后处理。")
            if any(row["id"] in _REVIEW_STEPS and row.get("status") not in ("done", "pending", "failed")
                   for row in rows):
                raise ValueError("无法确认上次核验步骤的完成状态，已停止后处理。")
    else:
        manifest = {
            "version": POSTPROCESS_PLAN_VERSION,
            "mediaPath": str(media_path),
            "sourceProjectPath": str(project_path),
            "sourceSrtPath": str(srt_path),
            "retainIntermediate": bool(normalized.get("retainIntermediate")),
            "steps": [{**_step_identity(step), "status": "pending"} for step in steps],
        }
    inputs = _bind_review_inputs(manifest, run_directory, project_path, srt_path, resume_from) if review is not None else None
    initial_project_path, initial_srt_path = _ensure_initial_pipeline_artifacts(
        run_directory,
        project_path,
        srt_path,
        source_stem=source_stem,
        lang=language,
        manifest=manifest,
    )
    discard = managed is not None and not normalized.get("retainIntermediate")
    if discard and resume_directory is None:
        managed.remember_intermediates(initial_project_path, initial_srt_path)
    manifest["initialProjectPath"] = str(initial_project_path)
    manifest["initialSrtPath"] = str(initial_srt_path)
    try:
        artifact_index = int(manifest.get("nextArtifactIndex") or 1)
    except (TypeError, ValueError):
        artifact_index = 1
    artifact_index = max(1, artifact_index)
    manifest["nextArtifactIndex"] = artifact_index
    _write_manifest(run_directory, manifest)
    if managed is not None:
        managed.task.update("postprocess", resumable=True, details={
            "runDirectory": str(run_directory), "intermediateIds": sorted(managed.intermediate_ids),
        })
    _emit(on_event, {"stage": "start", "total": len(steps), "resumed": resume_directory is not None, "runDirectory": str(run_directory)})
    current_project = resume_project_path or project_path
    current_srt = resume_srt_path or srt_path
    if inputs is not None and resume_from:
        previous_row = manifest["steps"][resume_from - 1]
        if current_project != Path(previous_row["projectPath"]) or current_srt != Path(previous_row["srtPath"]):
            raise SourceChangedError("核验恢复输入与已完成的步骤不一致。")
    current_media = media_path
    current_translated_srt: Path | None = None
    translation_input: tuple[Path, str] | None = None
    translation_target: str | None = None
    bilingual_output = False
    embed_output = False
    resume_count = max(0, resume_from)
    manifest_steps = manifest.get("steps")
    for previous_index, previous_step in enumerate(steps[:resume_count]):
        previous_manifest_step = (
            manifest_steps[previous_index]
            if isinstance(manifest_steps, list) and previous_index < len(manifest_steps)
            else None
        )
        if isinstance(previous_manifest_step, Mapping):
            if previous_manifest_step.get("status") == "skipped":
                continue
            previous_media = str(previous_manifest_step.get("mediaPath") or "").strip()
            if previous_media:
                current_media = Path(previous_media).expanduser().resolve()
        if str(previous_step.get("id") or "") == "translate":
            translation_target = str(previous_step.get("target") or "zh")
            bilingual_output = bool(previous_step.get("mergeBilingual"))
            embed_output = bool(previous_step.get("embedTranslations")) and not bilingual_output
            if isinstance(previous_manifest_step, Mapping):
                embed_output = embed_output and previous_manifest_step.get("backfillApplied", True) is not False
                previous_path = str(previous_manifest_step.get("translatedSrtPath") or "").strip()
                if previous_path:
                    current_translated_srt = Path(previous_path).expanduser().resolve()
    previous = manifest.get("steps", [])[:resume_count]
    skipped = [str(item["id"]) for item in previous if item.get("status") == "skipped"]
    completed: list[str] = [str(step["id"]) for step in steps[:resume_count] if str(step["id"]) not in skipped]
    warnings: list[str] = [str(item["warning"]) for item in previous if item.get("warning")]
    pipeline_t0 = time.perf_counter()
    publishing = False
    try:
        for index, step in enumerate(steps[max(0, resume_from):], max(0, resume_from) + 1):
            _check_cancel(cancel_event)
            if inputs is not None:
                inputs.verify()
            step_id = str(step["id"])
            step_review = None
            if review is not None and step_id in _REVIEW_STEPS:
                step_review = ReviewGate(review, cancel_event, _llm_operation(step), inputs=inputs,
                                         combo_resegment=step_id == "combo" and step["comboOptions"]["resegment"])
            manifest_steps = manifest["steps"]
            assert isinstance(manifest_steps, list)
            if managed is not None:
                # Commit intent before any paid call. A crash or timeout after
                # this point is not sufficient proof the provider didn't bill.
                if not managed.task.update("postprocess", billing_unknown=step_id in _BILLABLE_STEPS,
                                           resumable=step_id not in _BILLABLE_STEPS, starting=True):
                    raise PostprocessCancelled("后处理已取消。")
            manifest_steps[index - 1].pop("boundaryStats", None)
            manifest_steps[index - 1].pop("comparisonPath", None)
            manifest_steps[index - 1]["status"] = "running"
            _write_manifest(run_directory, manifest)
            options = {"comboOptions": dict(step["comboOptions"])} if step_id == "combo" else {}
            _emit(on_event, {"stage": "step_start", "index": index, "total": len(steps), "step": step_id, **options})
            step_t0 = time.perf_counter()
            translation_intermediate_project: Path | None = None
            translation_intermediate_srt: Path | None = None
            translation_before = (translation_target, bilingual_output, embed_output)
            try:
                with CompletionDispatch() as dispatched:
                    if inputs is not None:
                        inputs.verify()
                    artifact = _run_step(
                        step,
                        project_path=current_project,
                        srt_path=current_srt,
                        media_path=current_media,
                        env_path=env_path,
                        ffmpeg_path=ffmpeg_path,
                        ocr_runtime_root=ocr_runtime_root,
                        output_directory=run_directory,
                        cancel_event=cancel_event,
                        on_event=on_event,
                        llm_settings=llm_settings,
                        **({"review": step_review} if step_review is not None else {}),
                        **({"managed_output": True} if managed is not None else {}),
                    )
                _check_cancel(cancel_event)
                if inputs is not None:
                    inputs.verify()
                if step_id == "translate":
                    translation_target = str(step.get("target") or "zh")
                    bilingual_output = bool(step.get("mergeBilingual"))
                    embed_output = bool(step.get("embedTranslations")) and not bilingual_output
                    artifact, artifact_index = _number_pipeline_artifact(
                        artifact,
                        run_directory=run_directory,
                        source_stem=source_stem,
                        index=artifact_index,
                        operation=f"translate-{translation_target}",
                        lang=language,
                    )
                    manifest["nextArtifactIndex"] = artifact_index
                    translation_intermediate_project = artifact.project_path
                    translation_intermediate_srt = artifact.srt_path
                    source_hash = getattr(artifact, "translation_source_digest", None)
                    if translation_intermediate_project is not None:
                        manifest_steps[index - 1]["translationIntermediateProjectPath"] = str(translation_intermediate_project)
                    if translation_intermediate_srt is not None:
                        manifest_steps[index - 1]["translationIntermediateSrtPath"] = str(translation_intermediate_srt)
                    _write_manifest(run_directory, manifest)
                    if bool(step.get("mergeBilingual")):
                        # Keep the standalone translation in the run directory
                        # as an inspectable intermediate; only the merged
                        # artifact is published as the final output.
                        artifact = _merge_bilingual_subtitles(
                            **({"reviewed": True} if step_review is not None else {}),
                            source_project_path=current_project,
                            source_srt_path=current_srt,
                            translated_artifact=artifact,
                            target=str(step.get("target") or "zh"),
                            line_order=str(step.get("bilingualLineOrder") or ""),
                            output_directory=run_directory,
                            media_path=media_path,
                        )
                        artifact, artifact_index = _number_pipeline_artifact(
                            artifact,
                            run_directory=run_directory,
                            source_stem=source_stem,
                            index=artifact_index,
                            operation=f"translate-{translation_target}-bilingual",
                            lang=language,
                        )
                    elif embed_output:
                        # 回填单语：翻译结果替换原字幕对应句子，只发布单条字幕；
                        # 独立翻译产物与双语路径一样保留为可检查的中间产物。
                        artifact = _embed_translated_subtitles(
                            **({
                                "reviewed": True,
                                "generate_comparison": bool(step.get("generateComparison")),
                                "line_order": str(step.get("bilingualLineOrder") or ""),
                            } if step_review is not None else {}),
                            source_project_path=current_project,
                            source_srt_path=current_srt,
                            translated_artifact=artifact,
                            target=str(step.get("target") or "zh"),
                            output_directory=run_directory,
                            media_path=media_path,
                        )
                        embed_output = artifact.srt_path != translation_intermediate_srt
                        manifest_steps[index - 1]["backfillApplied"] = embed_output
                        if embed_output:
                            artifact, artifact_index = _number_pipeline_artifact(
                                artifact,
                                run_directory=run_directory,
                                source_stem=source_stem,
                                index=artifact_index,
                                operation=f"translate-{translation_target}-backfill",
                                lang=language,
                            )
                    else:
                        artifact = _attach_translation_track(
                            **({"reviewed": True} if step_review is not None else {}),
                            source_project_path=current_project,
                            source_srt_path=current_srt,
                            translated_artifact=artifact,
                            target=str(step.get("target") or "zh"),
                            output_directory=run_directory,
                            media_path=media_path,
                        )
                        artifact, artifact_index = _number_pipeline_artifact(
                            artifact,
                            run_directory=run_directory,
                            source_stem=source_stem,
                            index=artifact_index,
                            operation=f"translate-{translation_target}-combined",
                            lang=language,
                        )
                    if source_hash is not None:
                        verify_source(current_project, source_hash)
                        translation_input = (current_project, source_hash)
                else:
                    artifact, artifact_index = _number_pipeline_artifact(
                        artifact,
                        run_directory=run_directory,
                        source_stem=source_stem,
                        index=artifact_index,
                        operation=_pipeline_step_operation(step),
                        lang=language,
                    )
            except PostprocessCancelled:
                raise
            except Exception as error:
                _check_cancel(cancel_event)
                if getattr(error, "category", "") == "cancelled":
                    raise PostprocessCancelled(str(error)) from error
                if (
                    step_review is None and step_id in _BILLABLE_STEPS
                    and isinstance(error, (LlmClientError, PostprocessStepError, ValueError))
                    and not isinstance(error, SourceChangedError)
                    and not file_error_code(error)
                ):
                    # Nothing from this failed step becomes the next input.
                    # Keep its files and an exact pre-step input snapshot.
                    translation_target, bilingual_output, embed_output = translation_before
                    failed_directory = run_directory / f"failed-{index}-{step_id}"
                    failed_directory.mkdir(exist_ok=True)
                    if step_id != "proofread":
                        _copy_atomic(current_project, failed_directory / "input.mosp", project_file=True)
                        _copy_atomic(current_srt, failed_directory / "input.srt")
                    detail = "校对请求或结果校验失败。" if step_id == "proofread" else redact_sensitive_text(error)
                    _atomic_failure_report(failed_directory, step_id, detail)
                    warning = f"AI 步骤 {step_id} 失败，已跳过并沿用该步前结果。原因：{detail}\n失败资料：{run_directory}"
                    skipped.append(step_id)
                    warnings.append(warning)
                    manifest_steps[index - 1].update({
                        "status": "skipped", "error": detail, "warning": warning,
                        "category": str(getattr(error, "category", "")),
                        "httpStatus": getattr(error, "status_code", None),
                        "failureDirectory": str(failed_directory),
                        "projectPath": str(current_project), "srtPath": str(current_srt),
                        "elapsedSeconds": round(time.perf_counter() - step_t0, 3),
                    })
                    manifest["nextArtifactIndex"] = artifact_index
                    if managed is not None:
                        manifest_steps[index - 1].update(projectSha256=file_digest(current_project),
                                                         srtSha256=file_digest(current_srt))
                    _write_manifest(run_directory, manifest)
                    if managed is not None:
                        # A resume skips this call; a NEW paid run might repeat it.
                        checkpoint = {"nextStage": index}
                        if dispatched.is_set() or getattr(error, "category", "") in {
                            "network", "protocol", "provider_response",
                        }:
                            checkpoint["skippedBillingUnknown"] = True
                        managed.task.update("postprocess", billing_unknown=False, resumable=True,
                                            details=checkpoint)
                    _emit(on_event, {"stage": "step_skipped", "index": index, "total": len(steps), "step": step_id, "warning": warning})
                    continue
                if step_review is not None and not step_review.approved and managed is None:
                    # Only a known pre-approval failure may use the legacy explicit retry.
                    # Interrupted or approved-but-unpublished paid steps stay "running".
                    manifest_steps[index - 1]["status"] = "failed"
                raise PostprocessPipelineError(
                    f"处理步骤 {step_id} 失败：{error}",
                    run_directory=run_directory,
                    failed_index=index - 1,
                    current_project=current_project,
                    current_srt=current_srt,
                    completed_steps=completed,
                    failed_step=step_id,
                    cause=error,
                    review_completed=step_review is not None and step_review.approved,
                ) from error
            _check_cancel(cancel_event)
            current_project = artifact.project_path or current_project
            current_srt = artifact.srt_path or current_srt
            artifact_media_path = getattr(artifact, "media_path", None)
            if artifact_media_path is not None:
                current_media = artifact_media_path
            translated_srt_path = getattr(artifact, "translated_srt_path", None)
            if isinstance(translated_srt_path, Path):
                current_translated_srt = translated_srt_path
            completed.append(step_id)
            comparison_path = getattr(artifact, "comparison_path", None)
            if isinstance(comparison_path, Path):
                destination = _available_output(
                    project_path, f"{_pipeline_step_operation(step)}-comparison", ".html",
                    output_directory=run_directory if managed is not None else None,
                )
                _relocate_pipeline_artifact(comparison_path, destination)
                if managed is None:
                    warnings.append(f"处理前后对比：{destination}")
                else:
                    manifest_steps[index - 1]["comparisonSha256"] = file_digest(destination)
                    if discard:
                        managed.remember_intermediates(destination)
                manifest_steps[index - 1]["comparisonPath"] = str(destination)
            warnings.extend(artifact.warnings)
            if step_id == "proofread":
                review_warnings = [warning for warning in artifact.warnings if warning.startswith("校对需人工核查：")]
                if review_warnings:
                    manifest_steps[index - 1]["reviewRequired"] = True
                    manifest_steps[index - 1]["reviewWarnings"] = review_warnings
                diagnostic_path = getattr(artifact, "diagnostic_path", None)
                if isinstance(diagnostic_path, Path) and bool(normalized.get("retainIntermediate")):
                    manifest_steps[index - 1]["diagnosticPath"] = str(diagnostic_path)
            if step_id == "resegment" and getattr(artifact, "stats", None):
                manifest_steps[index - 1]["boundaryStats"] = dict(artifact.stats)
            step_elapsed = time.perf_counter() - step_t0
            manifest_steps[index - 1]["status"] = "done"
            manifest_steps[index - 1]["elapsedSeconds"] = round(step_elapsed, 3)
            manifest_steps[index - 1]["projectPath"] = str(current_project)
            manifest_steps[index - 1]["srtPath"] = str(current_srt)
            if current_media != media_path:
                manifest_steps[index - 1]["mediaPath"] = str(current_media)
            if current_translated_srt is not None:
                manifest_steps[index - 1]["translatedSrtPath"] = str(current_translated_srt)
            if translation_intermediate_project is not None:
                manifest_steps[index - 1]["translationIntermediateProjectPath"] = str(translation_intermediate_project)
            if translation_intermediate_srt is not None:
                manifest_steps[index - 1]["translationIntermediateSrtPath"] = str(translation_intermediate_srt)
            manifest["nextArtifactIndex"] = artifact_index
            if inputs is not None:
                row = manifest_steps[index - 1]
                row["projectSha256"] = inputs.bind(current_project)
                row["srtSha256"] = inputs.bind(current_srt)
                if current_translated_srt is not None:
                    row["translatedSrtSha256"] = inputs.bind(current_translated_srt)
            if managed is not None:
                manifest_steps[index - 1].update(projectSha256=file_digest(current_project), srtSha256=file_digest(current_srt))
                if current_media != media_path:
                    manifest_steps[index - 1]["mediaSha256"] = file_digest(current_media)
                if current_translated_srt is not None:
                    manifest_steps[index - 1]["translatedSrtSha256"] = file_digest(current_translated_srt)
            _write_manifest(run_directory, manifest)
            if managed is not None:
                if discard:
                    managed.remember_intermediates(
                        artifact.project_path, artifact.srt_path, artifact_media_path, translated_srt_path,
                        translation_intermediate_project, translation_intermediate_srt,
                        getattr(artifact, "diagnostic_path", None),
                    )
                managed.task.update("postprocess", billing_unknown=False, resumable=True,
                                    details={"nextStage": index, "intermediateIds": sorted(managed.intermediate_ids)})
            print(f"处理步骤 {step_id} 耗时 {format_elapsed(step_elapsed)}")
            receipt = getattr(artifact, "ai_receipt", None)
            if review is not None and receipt is not None:
                receipt = _review_receipt(receipt)
            _emit(on_event, {
                "stage": "step_done",
                **options,
                **({"aiReceipt": receipt} if receipt is not None else {}),
                "boundaryStats": manifest_steps[index - 1].get("boundaryStats", {}),
                "index": index,
                "total": len(steps),
                "step": step_id,
                "elapsedSeconds": round(step_elapsed, 3),
                "projectName": current_project.name,
                "srtName": current_srt.name,
                "translatedSrtName": current_translated_srt.name if current_translated_srt is not None else "",
                "mediaName": current_media.name if current_media != media_path else "",
                "warnings": list(artifact.warnings),
            })
        _check_cancel(cancel_event)
        fallback_batches = sum(s.get("boundaryStats", {}).get("fallbackBatches", 0) for s in manifest_steps if s.get("status") == "done")
        manifest["fallbackBatches"] = fallback_batches
        # In manual mode the user has already decided what to keep before delivery.
        proofread_review = review is None and any(step.get("reviewRequired") for step in manifest_steps)
        partial = bool(skipped or fallback_batches or proofread_review)
        keep_intermediate = bool(normalized.get("retainIntermediate") or partial)
        completion = None
        # A later stage or event handler may have modified the translation
        # input after composition. Never publish that stale run.
        if translation_input is not None:
            verify_source(*translation_input)
        delivered_comparisons = None
        final_media = current_media if current_media != media_path else None
        if managed is not None:
            comparisons = []
            for item in manifest["steps"]:
                if item.get("comparisonPath"):
                    report = Path(item["comparisonPath"])
                    managed._owned_file(report)
                    if file_digest(report) != item.get("comparisonSha256"):
                        raise ValueError("Post-processing comparison changed before publication")
                    comparisons.append(report)
            # Processing is complete. The task ledger tracks any subsequent
            # delivery failure and retry. Keep this checkpoint intact so a
            # retry does not inherit a stale failure or a replaced manifest.
            manifest["status"] = "processed"
            _write_manifest(run_directory, manifest)
            if discard:
                managed.remember_intermediates(run_directory / "manifest.json")
            review_project = (
                review is not None and getattr(managed, "srt_only", False) is True
                and any(step in _REVIEW_STEPS for step in completed)
                and review_requires_project(project_path, current_project)
            )
            if inputs is not None:
                inputs.verify()
            publishing = True
            delivered = managed.commit(current_project, current_srt, translated=current_translated_srt,
                                       video=final_media, comparisons=comparisons, partial=partial,
                                       **({"review_project": True} if review_project else {}))
            final_project = Path(delivered["jsonPath"]) if "jsonPath" in delivered else current_project
            final_srt = Path(delivered["srtPath"]) if "srtPath" in delivered else current_srt
            final_translated_srt = Path(delivered["translatedSrtPath"]) if "translatedSrtPath" in delivered else None
            final_media = Path(delivered["videoPath"]) if "videoPath" in delivered else None
            delivered_comparisons = [delivered[key] for key in COMPARISON_ROLES if key in delivered]
            warnings.extend(f"处理前后对比：{path}" for path in delivered_comparisons)
            completion = Path(delivered["completionManifestPath"])
            manifest["completionManifestPath"] = str(completion)
        else:
            if inputs is not None:
                inputs.verify()
            final_project, final_srt, final_translated_srt = _publish_final(
                project_path, srt_path, current_project, current_srt, translated_srt=current_translated_srt,
                translation_target=translation_target, bilingual=bilingual_output,
                backfill=embed_output, ui_language=language,
            )
        manifest["status"] = "partial" if managed is not None and partial else "done"
        # Compare this step only, even when proofread or translation also ran.
        resegment_summary = None
        before = str(initial_project_path)
        reports = iter(delivered_comparisons or ())
        for item in manifest_steps:
            if item.get("status") != "done":
                continue
            after = item.get("projectPath") or before
            comparison = item.get("comparisonPath")
            if comparison and managed is not None:
                comparison = next(reports, None)
            if item.get("id") == "resegment" and item.get("boundaryStats"):
                resegment_summary = {"stats": item["boundaryStats"]}
                if comparison:
                    resegment_summary["comparisonPath"] = comparison
                elif keep_intermediate and before != after:
                    resegment_summary["paths"] = [before, after]
                elif completed == ["resegment"] and managed is None:
                    resegment_summary["paths"] = [str(srt_path), str(final_srt)]
            before = after
        manifest["skippedSteps"] = skipped
        manifest["warnings"] = warnings
        manifest["finalProjectPath"] = str(final_project)
        manifest["finalSrtPath"] = str(final_srt)
        if final_media is not None:
            manifest["finalMediaPath"] = str(final_media)
        pipeline_elapsed = time.perf_counter() - pipeline_t0
        manifest["elapsedSeconds"] = round(pipeline_elapsed, 3)
        if final_translated_srt is not None:
            manifest["finalTranslatedSrtPath"] = str(final_translated_srt)
        if managed is not None:
            # The completion receipt/ledger is now authoritative. Failure to
            # refresh an intermediate report is not failure to publish.
            if keep_intermediate:
                _write_failure_manifest(run_directory, manifest)
        else:
            _write_manifest(run_directory, manifest)
        print(f"后处理总用时: {format_elapsed(pipeline_elapsed)}")
        _emit(on_event, {
            "stage": "done",
            "resegmentSummary": resegment_summary,
            "skippedSteps": skipped,
            "fallbackBatches": fallback_batches,
            "warnings": warnings,
            "total": len(steps),
            "elapsedSeconds": round(pipeline_elapsed, 3),
            "projectName": final_project.name,
            "srtName": final_srt.name,
            "translatedSrtName": final_translated_srt.name if final_translated_srt is not None else "",
            "mediaName": final_media.name if final_media is not None else "",
            "comparisonPaths": delivered_comparisons if delivered_comparisons is not None else [
                str(item["comparisonPath"])
                for item in manifest["steps"]
                if item.get("comparisonPath")
            ],
            "outputDirectory": str(final_srt.parent),
        })
        result = PipelineResult(
            final_project,
            final_srt,
            run_directory,
            tuple(completed),
            tuple(warnings),
            final_translated_srt,
            final_media,
            tuple(skipped),
            completion,
            fallback_batches,
            resegment_summary,
            proofread_review=proofread_review,
        )
        if managed is None and not keep_intermediate:
            shutil.rmtree(run_directory, ignore_errors=True)
            # 中间产物清掉后，只为这次运行而建的「后处理」根目录如果是空的也一并移除；
            # 仍有其他运行的目录或用户文件时不动（rmdir 只在空目录时成功）。
            try:
                run_directory.parent.rmdir()
            except OSError:
                pass
        return result
    except (PostprocessCancelled, PublicationCancelled):
        if not publishing:
            manifest["status"] = "cancelled"
            _write_failure_manifest(run_directory, manifest)
        _emit(on_event, {"stage": "cancelled", "completed": len(completed), "total": len(steps), "runDirectory": str(run_directory)})
        raise
    except PostprocessPipelineError as error:
        manifest["status"] = "failed"
        _write_failure_manifest(run_directory, manifest)
        _emit(on_event, {
            "stage": "failed",
            "completed": len(completed),
            "total": len(steps),
            "runDirectory": str(run_directory),
            "step": error.failed_step,
            "failedIndex": error.failed_index,
        })
        raise
    except Exception:
        if not publishing:
            manifest["status"] = "failed"
            _write_failure_manifest(run_directory, manifest)
        _emit(on_event, {"stage": "failed", "completed": len(completed), "total": len(steps), "runDirectory": str(run_directory)})
        raise


@intermediate_file_operation
def _atomic_failure_report(directory: Path, step: str, detail: str) -> None:
    from maw.postprocess_io import _atomic_write

    _atomic_write(directory / "failure.md", f"# AI 步骤失败：{step}\n\n已跳过本步骤，使用该步前的结果继续后续工序。\n\n{detail}\n")


def _run_step(
    step: Mapping[str, object],
    *,
    project_path: Path,
    srt_path: Path,
    media_path: Path,
    env_path: Path,
    ffmpeg_path: Path | None,
    ocr_runtime_root: str | Path | None,
    output_directory: Path,
    cancel_event: Event,
    on_event: PipelineEvent | None,
    llm_settings: Mapping[str, Mapping[str, str]] | None,
    managed_output: bool = False,
    review: ReviewGate | None = None,
) -> SubtitleArtifact:
    step_id = str(step["id"])
    output_mode = OutputMode.BOTH
    if step_id == "cleanup" or step_id == "match" and step.get("aiCleanup") is True:
        return _run_ai_cleanup_step(
            step,
            project_path=project_path,
            srt_path=srt_path,
            media_path=media_path,
            env_path=env_path,
            output_directory=output_directory,
            cancel_event=cancel_event,
            on_event=on_event,
            llm_settings=llm_settings,
            **({"review": review} if review is not None else {}),
        )
    if step_id == "match":
        inline = step.get("scriptSourceMode") == "text"
        return run_script_match(ScriptMatchRequest(
            project_path=project_path,
            srt_path=srt_path,
            script_path=None if inline else Path(str(step.get("scriptPath") or "")).expanduser(),
            output_mode=output_mode,
            output_directory=output_directory,
            media_path=media_path,
            match_mode=str(step.get("matchMode") or "script"),
            extra_split_punctuation=tuple(str(value) for value in step.get("extraSplitPunctuation", ()) if str(value)),
            preserve_punctuation=tuple(str(value) for value in step.get("preservePunctuation", ()) if str(value)),
            clean_markdown_symbols=step.get("cleanMarkdownSymbols") is True,
            script_text=str(step.get("scriptText") or "") if inline else None,
        ))
    if step_id == "replace":
        replacements = tuple(
            Replacement(source=str(item.get("source") or ""), target=str(item.get("target") or ""))
            for item in _normalize_replacements(step.get("replacements"))
            if isinstance(item, Mapping) and str(item.get("source") or "")
        )
        return run_fixed_process(FixedProcessRequest(
            project_path=project_path,
            srt_path=srt_path,
            output_mode=output_mode,
            replacements=replacements,
            conversion=normalize_text_conversion_mode(step.get("conversion")),
            output_directory=output_directory,
            media_path=media_path,
        ))
    if step_id == "ocr":
        if ffmpeg_path is None:
            raise ValueError("找不到 FFmpeg，无法执行 OCR 字幕去重。")
        region_mode = str(step.get("regionMode") or "full")
        region = OcrRegion(
            mode=region_mode,
            x1=float(_number_or_default(step.get("regionX1"), 0)) / 100,
            y1=float(_number_or_default(step.get("regionY1"), 0)) / 100,
            x2=float(_number_or_default(step.get("regionX2"), 100)) / 100,
            y2=float(_number_or_default(step.get("regionY2"), 100)) / 100,
        )
        def on_status(key: str, details: Mapping[str, int]) -> None:
            _check_cancel(cancel_event)
            _emit(on_event, {"stage": "detail", "step": step_id, "key": key, **dict(details)})
        request = OcrDedupRequest(
            project_path=project_path,
            srt_path=srt_path,
            video_path=Path(str(step.get("videoPath") or "")).expanduser() if str(step.get("videoPath") or "").strip() else None,
            fallback_video_path=media_path,
            output_mode=output_mode,
            region=region,
            threshold=float(_number_or_default(step.get("threshold"), 0.5)),
            report=bool(step.get("report")),
            output_directory=output_directory,
            media_path=media_path,
        )
        if ocr_runtime_root is not None:
            return _ocr_artifact_from_runtime_result(run_ocr_in_runtime(
                request,
                ffmpeg_path=ffmpeg_path,
                runtime_root=ocr_runtime_root,
                model_id=str(step.get("modelId") or OCR_MODEL_ID),
                on_status=on_status,
                cancel_event=cancel_event,
            ))
        return run_ocr_dedup(request, ffmpeg_path=ffmpeg_path, on_status=on_status)
    if step_id == "burn":
        if ffmpeg_path is None:
            raise ValueError("找不到 FFmpeg，无法烧录字幕。")

        def on_progress(details: Mapping[str, str]) -> None:
            _check_cancel(cancel_event)
            _emit(on_event, {"stage": "detail", "step": step_id, "key": "toolbox_status_burning", **dict(details)})

        try:
            # 原媒体是音频时无法烧录画面：视作勾选「绿幕视频」，
            # 用字幕时间轴生成绿幕底视频而不是烧进原画面。
            green_screen = media_path.suffix.lower() not in VIDEO_EXTENSIONS
            result = run_burn_subtitles(
                BurnSubtitleRequest(
                    media_path=media_path,
                    subtitle_path=srt_path,
                    green_screen=green_screen,
                    # 自动流水线的绿幕（音频素材兜底）没有尺寸选项，
                    # 显式保持既有 1080p 行为；工具箱手动绿幕默认 4K。
                    green_screen_size="1080p",
                    video_encoder=normalize_video_encoder(step.get("videoEncoder")),
                ),
                ffmpeg_path=ffmpeg_path,
                cancel_event=cancel_event,
                on_progress=on_progress,
                **({"output_directory": output_directory} if managed_output else {}),
            )
        except MediaToolCancelled as error:
            raise PostprocessCancelled(str(error)) from error
        # 烧录不修改字幕产物，project/srt 保持 None 以跳过产物重编号；
        # 新视频通过 SubtitleArtifact.media_path 进入 manifest 链。
        return SubtitleArtifact(
            source_project_path=project_path,
            source_srt_path=srt_path,
            project_path=None,
            srt_path=None,
            media_path=result.media_path,
        )
    operation = _llm_operation(step)
    provider_id = str(step.get("providerId") or "deepseek")
    values = dict(llm_settings.get(provider_id)) if llm_settings and provider_id in llm_settings else _llm_values(env_path, provider_id)
    settings = LlmSettings(
        provider_id=provider_id,
        api_key=values["apiKey"],
        base_url=values["baseUrl"],
        model=values["model"],
        reasoning_mode=normalize_reasoning_mode(values.get("reasoningMode", DEFAULT_REASONING_MODE)),
    )
    def complete(prompt: str, cues: list[dict[str, JsonValue]]) -> Mapping[str, JsonValue]:
        _check_cancel(cancel_event)
        completion = complete_boundaries if step_id == "resegment" else complete_subtitle_groups
        if review is not None or step_id == "resegment":
            return completion(settings, prompt, cues, is_cancelled=cancel_event.is_set)
        return completion(settings, prompt, cues)

    def on_status(key: str, details: Mapping[str, int]) -> None:
        _check_cancel(cancel_event)
        _emit(on_event, {"stage": "detail", "step": step_id, "key": key, **dict(details)})

    request = LlmPostprocessRequest(
        trigger="pipeline",
        project_path=project_path,
        srt_path=None if step_id == "combo" else srt_path,
        output_mode=output_mode,
        operation=operation,
        custom_prompt=str(step.get("customPrompt") or "").strip(),
        **({"task_prompt": str(step["taskPrompt"])} if "taskPrompt" in step else {}),
        output_directory=output_directory,
        media_path=media_path,
        bilingual_line_order=str(step.get("bilingualLineOrder") or ""),
        skip_target_language=step.get("skipTargetLanguage") is not False,
        max_chars=normalize_max_chars(step.get("maxChars")) if step_id in ("resegment", "combo") else 0,
        limit_mode=str(step.get("limitMode") or ""),
        asr_max_len=fallback_limit(step.get("asrMaxLen"), 18),
        asr_max_words=fallback_limit(step.get("asrMaxWords"), 13),
        boundary_profile=(settings.provider_id, settings.model, settings.base_url, settings.reasoning_mode)
        if step_id == "resegment" else (),
        pack_boundaries=step_id == "resegment",
        diagnostic_provider=provider_id if step_id == "proofread" else "",
        diagnostic_model=settings.model if step_id == "proofread" else "",
        diagnostic_reasoning_mode=settings.reasoning_mode if step_id == "proofread" else "",
        diagnostic_secret=settings.api_key if step_id == "proofread" else "",
        # In manual backfill the final project may be single- or dual-track.
        # Render one comparison only after the replacement guard decides.
        generate_comparison=bool(step.get("generateComparison")) and not (
            review is not None and step_id == "translate" and step.get("embedTranslations")
        ),
        **({"review": review} if review is not None else {}),
    )
    if step_id == "combo":
        from maw.postprocess_combo import Options, run_file

        if review is None:
            raise ValueError("组合步骤需要人工核验。")
        result = run_file(request, Options(**step["comboOptions"]), settings, on_status=on_status,
                          is_cancelled=cancel_event.is_set, begin_commit=review.begin_commit)
    elif review is None:
        if step_id == "resegment":
            return run_llm_postprocess(request, complete=complete, on_status=on_status, is_cancelled=cancel_event.is_set)
        return run_llm_postprocess(request, complete=complete, on_status=on_status)
    else:
        result = run_llm_postprocess(request, complete=complete, on_status=on_status,
                                     is_cancelled=cancel_event.is_set, begin_commit=review.begin_commit)
    _check_cancel(cancel_event)
    review.begin_commit()
    return result


def _run_ai_cleanup_step(
    step: Mapping[str, object],
    *,
    project_path: Path,
    srt_path: Path,
    media_path: Path,
    env_path: Path,
    output_directory: Path,
    cancel_event: Event,
    on_event: PipelineEvent | None,
    llm_settings: Mapping[str, Mapping[str, str]] | None,
    review: ReviewGate | None = None,
) -> SubtitleArtifact:
    provider_id = str(step.get("providerId") or "deepseek")
    values = dict(llm_settings.get(provider_id)) if llm_settings and provider_id in llm_settings else _llm_values(env_path, provider_id)
    settings = LlmSettings(
        provider_id=provider_id,
        api_key=values["apiKey"],
        base_url=values["baseUrl"],
        model=values["model"],
        reasoning_mode=normalize_reasoning_mode(values.get("reasoningMode", DEFAULT_REASONING_MODE)),
    )
    transport = llm_complete(settings, is_cancelled=cancel_event.is_set) if review is not None else llm_complete(settings)

    def complete(prompt: str, clips: list[dict[str, str]]) -> Mapping[str, object]:
        _check_cancel(cancel_event)
        response = transport(prompt, clips)
        _check_cancel(cancel_event)
        return response

    def on_status(key: str) -> None:
        _check_cancel(cancel_event)
        _emit(on_event, {"stage": "detail", "step": "cleanup", "key": key})

    request = AiCleanupRequest(
        project_path=project_path,
        srt_path=srt_path,
        script_path=Path(str(step["scriptPath"])).expanduser() if str(step.get("scriptPath") or "").strip() else None,
        output_mode=OutputMode.BOTH,
        output_directory=output_directory,
        media_path=media_path,
        clean_markdown_symbols=step.get("cleanMarkdownSymbols", True) is not False,
        notes=str(step.get("customPrompt") or step.get("aiCleanupNotes") or "").strip(),
        generate_comparison=bool(step.get("generateComparison")),
        review_enabled=bool(step.get("reviewEnabled", False)),
        **({"review": review} if review is not None else {}),
    )
    if review is None:
        return run_ai_cleanup(request, complete=complete, on_status=on_status)
    result = run_ai_cleanup(request, complete=complete, on_status=on_status,
                            is_cancelled=cancel_event.is_set, begin_commit=review.begin_commit)
    _check_cancel(cancel_event)
    review.begin_commit()
    return result


def _ocr_artifact_from_runtime_result(result: Mapping[str, object]) -> OcrDedupArtifact:
    """Adapt the managed OCR worker payload to the pipeline artifact contract."""

    raw_warnings = result.get("warnings")
    warnings = (
        tuple(str(item) for item in raw_warnings if str(item).strip())
        if isinstance(raw_warnings, Sequence) and not isinstance(raw_warnings, (str, bytes))
        else ()
    )

    def path_value(key: str) -> Path | None:
        value = str(result.get(key) or "").strip()
        return Path(value).expanduser().resolve() if value else None

    def count_value(key: str) -> int:
        try:
            return int(result.get(key) or 0)
        except (TypeError, ValueError):
            return 0

    return OcrDedupArtifact(
        source_project_path=path_value("sourceProjectPath"),
        source_srt_path=path_value("sourceSrtPath"),
        project_path=path_value("projectPath"),
        srt_path=path_value("srtPath"),
        report_path=path_value("reportPath"),
        warnings=warnings,
        newly_disabled_count=count_value("newlyDisabledCount"),
        existing_disabled_count=count_value("existingDisabledCount"),
        processed_count=count_value("processedCount"),
        skipped_count=count_value("skippedCount"),
        failed_count=count_value("failedCount"),
    )


def _read_translation_source(path: Path, artifact: SubtitleArtifact) -> JsonDict:
    expected = artifact.translation_source_digest
    # Older file-only artifacts have no live AI receipt or captured digest.
    if expected is None and artifact.ai_receipt is not None:
        raise SourceChangedError("翻译源文件快照不可用，未写出结果。")
    verify_source(path, expected)
    try:
        return read_project(path)
    finally:
        verify_source(path, expected)


def _attach_translation_track(
    *,
    reviewed: bool = False,
    source_project_path: Path,
    source_srt_path: Path,
    translated_artifact: SubtitleArtifact,
    target: str,
    output_directory: Path,
    media_path: Path | None = None,
) -> SubtitleArtifact:
    """Keep the pre-translation main track and add the translation as an extension track."""

    if translated_artifact.project_path is None or translated_artifact.srt_path is None:
        raise ValueError("翻译步骤没有生成完整的工程和 SRT 产物。")
    source_project = _read_translation_source(source_project_path, translated_artifact)
    translated_project = translated_artifact.translation_project or read_project(translated_artifact.project_path)
    combined = attach_translation_project(source_project, translated_project, target=target,
                                          **({"reviewed": True} if reviewed else {}))
    source_segments = get_main_track(source_project)["segments"]
    extension_segments = get_track(combined, combined["bilingual"]["active_track_id"])["segments"]

    skipped_identical = len(source_segments) - len(extension_segments)
    blank_count = sum(not cue["text"].strip() for cue in extension_segments)
    warnings = (
        *translated_artifact.warnings,
        "翻译结果已作为副字幕保存，主字幕保留翻译前版本。",
    )
    if reviewed and (disabled := sum(cue.get("disabled") is True for cue in source_segments)):
        # A disabled source may retain a previous binding or have no secondary
        # cue at all. Neither case counts as a new translation or a duplicate.
        warnings = (
            *warnings,
            f"副轨共 {len(extension_segments)} 条字幕，主轨有 {disabled} 条停用字幕未翻译。",
        )
    elif reviewed and skipped_identical:
        empty = sum(not cue["text"].strip() for cue in source_segments)
        warnings = (
            *warnings,
            f"副字幕保留 {len(extension_segments)} 条核验结果，未重复添加 {skipped_identical - empty} 条相同字幕和 {empty} 条原有空字幕。",
        )
    elif blank_count:
        warnings = (
            *warnings,
            f"副字幕中有 {len(extension_segments) - blank_count} 条译文与主字幕不同，另保留 {blank_count} 条空字幕。"
            f"与主字幕相同的 {skipped_identical} 条未重复添加。",
        )
    elif skipped_identical:
        warnings = (
            *warnings,
            f"副字幕仅包含与主字幕不同的 {len(extension_segments)} 条译文；与主字幕相同的 {skipped_identical} 条未重复添加。",
        )
    combined_artifact = write_artifacts(
        combined,
        source_project_path=source_project_path,
        source_srt_path=source_srt_path,
        expected_source_digest=translated_artifact.translation_source_digest,
        operation=f"translate-{target}-combined",
        write_project=True,
        write_srt=True,
        warnings=warnings,
        output_directory=output_directory,
        media_path=media_path,
    )
    return SubtitleArtifact(
        source_project_path=combined_artifact.source_project_path,
        source_srt_path=combined_artifact.source_srt_path,
        project_path=combined_artifact.project_path,
        srt_path=combined_artifact.srt_path,
        warnings=combined_artifact.warnings,
        translated_srt_path=translated_artifact.srt_path,
        comparison_path=translated_artifact.comparison_path,
        ai_receipt=translation_receipt(translated_artifact.ai_receipt, source_project, combined),
    )


def _merge_bilingual_subtitles(
    *,
    reviewed: bool = False,
    source_project_path: Path,
    source_srt_path: Path,
    translated_artifact: SubtitleArtifact,
    target: str,
    line_order: str = "",
    output_directory: Path,
    media_path: Path | None = None,
) -> SubtitleArtifact:
    """Keep editable tracks in MOSP and compose only the delivery SRT."""

    if translated_artifact.project_path is None or translated_artifact.srt_path is None:
        raise ValueError("翻译步骤没有生成完整的工程和 SRT 产物。")
    source_project = _read_translation_source(source_project_path, translated_artifact)
    translated_project = translated_artifact.translation_project or read_project(translated_artifact.project_path)
    merged = merge_bilingual_project(
        source_project,
        translated_project,
        translation_target=target,
        line_order=line_order,
        **({"reviewed": True} if reviewed else {}),
    )
    warnings = (
        *translated_artifact.warnings,
        "工程保留原文主轨与译文副轨，SRT 输出为双语合一字幕。",
    )
    combined = attach_translation_project(source_project, translated_project, target=target,
                                          **({"reviewed": True} if reviewed else {}))
    merged_artifact = write_artifacts(
        combined,
        srt_project=merged,
        source_project_path=source_project_path,
        source_srt_path=source_srt_path,
        expected_source_digest=translated_artifact.translation_source_digest,
        operation=f"translate-{target}-bilingual",
        write_project=True,
        write_srt=True,
        warnings=warnings,
        output_directory=output_directory,
        media_path=media_path,
    )
    return SubtitleArtifact(
        source_project_path=merged_artifact.source_project_path,
        source_srt_path=merged_artifact.source_srt_path,
        project_path=merged_artifact.project_path,
        srt_path=merged_artifact.srt_path,
        warnings=merged_artifact.warnings,
        comparison_path=translated_artifact.comparison_path,
        ai_receipt=translation_receipt(translated_artifact.ai_receipt, source_project, combined),
    )


def _embed_translated_subtitles(
    *,
    reviewed: bool = False,
    generate_comparison: bool = False,
    line_order: str = "",
    source_project_path: Path,
    source_srt_path: Path,
    translated_artifact: SubtitleArtifact,
    target: str,
    output_directory: Path,
    media_path: Path | None = None,
) -> SubtitleArtifact:
    """Publish a single-track artifact with translations backfilled into the source cues.

    与双语路径一样，独立翻译产物留在 run 目录作为可检查的中间产物；最终只发布
    回填后的单条字幕。目标语言预过滤保留的句子逐字节保留原文。
    """

    if translated_artifact.project_path is None or translated_artifact.srt_path is None:
        raise ValueError("翻译步骤没有生成完整的工程和 SRT 产物。")
    source_project = _read_translation_source(source_project_path, translated_artifact)
    translated_project = translated_artifact.translation_project or read_project(translated_artifact.project_path)
    embedded = embed_translated_project(source_project, translated_project, **({"reviewed": True} if reviewed else {}))
    backfill_warning = translation_backfill_warning(source_project, embedded)
    comparison = {}
    if reviewed and (generate_comparison or translated_artifact.comparison_path is not None):
        comparison = dict(comparison_source=source_project, comparison_translation=translated_project,
                          reviewed_translation=True, bilingual_line_order=line_order)
    if backfill_warning:
        verify_source(source_project_path, translated_artifact.translation_source_digest)
        report = translated_artifact.comparison_path
        if comparison and report is None:
            # The guard kept the existing two-track intermediate. Render only
            # its report and never rewrite either already approved artifact.
            report = write_artifacts(
                read_project(translated_artifact.project_path),
                source_project_path=source_project_path, source_srt_path=source_srt_path,
                expected_source_digest=translated_artifact.translation_source_digest,
                operation=f"translate_{target}", write_project=False, write_srt=False,
                output_directory=output_directory, media_path=media_path, **comparison,
            ).comparison_path
        return replace(translated_artifact, warnings=(*translated_artifact.warnings, backfill_warning),
                       comparison_path=report)
    warnings = (
        *translated_artifact.warnings,
        "翻译前后的独立字幕已保留为中间产物，最终输出为回填后的单条字幕。",
    )
    embedded_artifact = write_artifacts(
        embedded,
        source_project_path=source_project_path,
        source_srt_path=source_srt_path,
        expected_source_digest=translated_artifact.translation_source_digest,
        operation=f"translate_{target}-backfill" if comparison else f"translate-{target}-backfill",
        write_project=True,
        write_srt=True,
        warnings=warnings,
        output_directory=output_directory,
        media_path=media_path,
        **comparison,
    )
    return SubtitleArtifact(
        source_project_path=embedded_artifact.source_project_path,
        source_srt_path=embedded_artifact.source_srt_path,
        project_path=embedded_artifact.project_path,
        srt_path=embedded_artifact.srt_path,
        warnings=embedded_artifact.warnings,
        comparison_path=embedded_artifact.comparison_path if comparison else translated_artifact.comparison_path,
        ai_receipt=translation_receipt(translated_artifact.ai_receipt, source_project, embedded),
    )


@intermediate_file_operation
def _create_run_directory(media_path: Path, *, lang: str | None = None) -> Path:
    root = postprocess_workspace(media_path, lang=lang)
    root.mkdir(parents=True, exist_ok=True)
    stem = sanitize_component(media_path.stem, "media")
    timestamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    base = root / f"{stem}-{timestamp}"
    candidate = base
    counter = 2
    while True:
        try:
            candidate.mkdir()
            return candidate.resolve()
        except FileExistsError:
            candidate = root / f"{base.name}-{counter}"
            counter += 1


def _publish_final(
    source_project: Path,
    source_srt: Path,
    project: Path,
    srt: Path,
    *,
    translated_srt: Path | None = None,
    translation_target: str | None = None,
    bilingual: bool = False,
    backfill: bool = False,
    ui_language: str | None = None,
) -> tuple[Path, Path, Path | None]:
    source_srt = source_srt.expanduser().resolve()
    source_project = source_project.expanduser().resolve()
    suffix = source_project.suffix.lower() if source_project.suffix.lower() in {".mosp", ".json"} else ".mosp"
    combined_marker = "bilingual" if bilingual else ("backfill" if backfill else "")
    combined_suffix = (
        f".{translation_marker_name(combined_marker, lang=ui_language)}" if combined_marker else ""
    )
    base = source_srt.with_name(f"{source_srt.stem}{operation_suffix('postprocess', lang=ui_language)}{combined_suffix}")
    counter = 1
    while True:
        marker = "" if counter == 1 else f"-{counter}"
        final_srt = base.with_name(f"{base.name}{marker}.srt")
        final_project = base.with_name(f"{base.name}{marker}{suffix}")
        final_translated_srt = None
        if translated_srt is not None:
            target = translation_target if translation_target in TRANSLATION_TARGETS else "zh"
            final_translated_srt = base.with_name(
                f"{base.name}{marker}{operation_suffix(f'translate-{target}', lang=ui_language)}.srt"
            )
        destinations = (final_project, final_srt, final_translated_srt)
        if all(not path.exists() for path in destinations if path is not None):
            _copy_atomic(srt, final_srt)
            _copy_atomic(project, final_project, project_file=True)
            if translated_srt is not None and final_translated_srt is not None:
                _copy_atomic(translated_srt, final_translated_srt)
            return final_project.resolve(), final_srt.resolve(), final_translated_srt.resolve() if final_translated_srt is not None else None
        counter += 1


@file_write_operation
def _copy_atomic(source: Path, destination: Path, *, project_file: bool = False) -> None:
    destination.parent.mkdir(parents=True, exist_ok=True)
    descriptor, temporary_name = tempfile.mkstemp(prefix=f".{destination.name}.", suffix=".tmp", dir=destination.parent)
    os.close(descriptor)
    try:
        if project_file and source.resolve().parent != destination.resolve().parent:
            from maw.project_io import rebase_project_media

            project = json.loads(source.read_text(encoding="utf-8-sig"))
            portable = rebase_project_media(project, destination, source_project_path=source)
            if portable != project:
                Path(temporary_name).write_text(json.dumps(portable, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
            else:
                shutil.copyfile(source, temporary_name)
        else:
            shutil.copyfile(source, temporary_name)
        os.replace(temporary_name, destination)
    except OSError:
        try:
            Path(temporary_name).unlink(missing_ok=True)
        except OSError:
            pass  # Do not hide the write failure if cleanup also fails.
        raise


@intermediate_file_operation
def _write_manifest(directory: Path, payload: Mapping[str, object]) -> None:
    target = directory / "manifest.json"
    text = json.dumps(payload, ensure_ascii=False, indent=2) + "\n"
    descriptor, temporary_name = tempfile.mkstemp(prefix=".manifest.", suffix=".tmp", dir=directory)
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8", newline="\n") as handle:
            handle.write(text)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary_name, target)
    except (OSError, UnicodeError):
        try:
            Path(temporary_name).unlink(missing_ok=True)
        except OSError:
            pass  # Do not hide the write failure if cleanup also fails.
        raise


def _write_failure_manifest(directory: Path, payload: Mapping[str, object]) -> None:
    try:
        _write_manifest(directory, payload)
    except (OSError, UnicodeError):
        # The original failure/cancellation is more useful than a second write error.
        pass


def _load_manifest(directory: Path) -> dict[str, object]:
    try:
        raw = json.loads((directory / "manifest.json").read_text(encoding="utf-8"))
    except (OSError, UnicodeError, json.JSONDecodeError) as error:
        raise ValueError(f"无法读取后处理恢复清单：{directory}") from error
    if not isinstance(raw, dict):
        raise ValueError(f"后处理恢复清单格式无效：{directory}")
    return raw


def managed_resume_inputs(output, plan, project: Path, srt: Path) -> dict:
    """Find the first unfinished step without replaying the completed prefix."""
    directory = output.work / "postprocess"
    if not directory.exists():
        return {}
    if directory.resolve(strict=True) != directory:
        raise ValueError("Invalid post-processing checkpoint path")
    target = directory / "manifest.json"
    if not target.is_file():
        # A crash before the first manifest commit did not start any step.
        if any(directory.iterdir()):
            raise ValueError("Missing post-processing checkpoint")
        return {}
    manifest = _load_manifest(directory)
    steps = manifest.get("steps")
    expected = _execution_steps(normalize_plan(plan), manifest)
    if (str(project) != manifest.get("sourceProjectPath") or str(srt) != manifest.get("sourceSrtPath")
            or not _same_step_sequence(expected, steps)):
        raise ValueError("Post-processing checkpoint does not match the saved inputs")
    count = 0
    for row in steps:
        if row.get("status") not in ("done", "skipped"):
            # Legacy unknown metadata is never interpreted as permission to
            # repeat a possibly accepted request. The ledger blocks this too.
            if row.get("status") == "running" and row["id"] in _BILLABLE_STEPS:
                raise ValueError("Cannot confirm the previous paid step; it will not be sent again")
            break
        for path_key, hash_key in (
            ("projectPath", "projectSha256"), ("srtPath", "srtSha256"),
            ("mediaPath", "mediaSha256"), ("translatedSrtPath", "translatedSrtSha256"),
            ("comparisonPath", "comparisonSha256"),
        ):
            if not row.get(path_key) and not row.get(hash_key) and path_key in ("mediaPath", "translatedSrtPath", "comparisonPath"):
                continue
            name = Path(str(row.get(path_key) or ""))
            output._owned_file(name)
            if file_digest(name) != row.get(hash_key):
                raise ValueError("Post-processing checkpoint artifact changed")
            if path_key == "projectPath":
                project = name
            elif path_key == "srtPath":
                srt = name
        count += 1
    return dict(resume_directory=directory, resume_from=count, resume_project_path=project, resume_srt_path=srt)


def _save_config(path: Path, payload: Mapping[str, object]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(payload, ensure_ascii=False, indent=2) + "\n"
    descriptor, temporary_name = tempfile.mkstemp(prefix=f".{path.name}.", suffix=".tmp", dir=path.parent)
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8", newline="\n") as handle:
            handle.write(text)
        os.replace(temporary_name, path)
    except (OSError, UnicodeError):
        Path(temporary_name).unlink(missing_ok=True)
        raise


def _normalize_replacements(value: object, *, trim: bool = True) -> list[dict[str, str]]:
    if not isinstance(value, Sequence) or isinstance(value, (str, bytes)):
        return []
    return [
        {
            "source": (str(item.get("source") or "").strip() if trim else str(item.get("source") or "")),
            "target": (str(item.get("target") or "").strip() if trim else str(item.get("target") or "")),
        }
        for item in value
        if isinstance(item, Mapping) and str(item.get("source") or "").strip()
    ]


def _number_or_default(value: object, default: object) -> float:
    try:
        return float(value)
    except (TypeError, ValueError):
        return float(default)


def _snapshot_provider_status(values: Mapping[str, str] | None, provider_id: str) -> dict[str, object]:
    values = values or {}
    return {
        "verified": bool(values.get("verified", "")),
        "hasApiKey": bool(values.get("apiKey", "")),
        "apiKeyRequired": postprocess_api_key_required(provider_id, values.get("baseUrl", "")),
        "hasBaseUrl": bool(values.get("baseUrl", "")),
        "hasModel": bool(values.get("model", "")),
    }


def _check_cancel(cancel_event: Event) -> None:
    if cancel_event.is_set():
        raise PostprocessCancelled("后处理已取消。")


def _emit(callback: PipelineEvent | None, event: Mapping[str, object]) -> None:
    if callback is not None:
        callback(event)
