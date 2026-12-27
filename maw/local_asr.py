"""Optional local ASR adapters and the shared local-transcription flow.

The optional model packages are deliberately imported inside the adapters.  The
cloud-only MAW installation therefore remains importable and testable without
Torch, QwenASR, FunASR, or faster-whisper installed.
"""

from __future__ import annotations

import inspect
import math
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
from collections.abc import Callable, Iterable, Iterator, Mapping, Sequence
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Protocol

from maw.speaker_identity import make_asr_project
from maw.asr.common import extract_audio, generate_srt, get_duration_sec, parse_duration
from maw.asr.segmentation import (
    is_cjk_char,
    repair_nonpositive_duration_segments,
    split_coarse_segments,
    split_segments_auto,
    strong_punctuation_item_ends,
)
from maw.editor_entry_policy import should_generate_standalone_editor
from maw.ffmpeg import resolve_ffmpeg_tool
from maw.alignment_models import FIRERED_ASR2_CTC_MODEL_ID
from maw.gui_platform import creationflags, startupinfo
from maw.hub_download import prepare_hub_snapshot
from maw.local_debug import debug_json_value
from maw.punctuation import PunctuationError, punctuate_timed_tokens
from maw.language import (
    DEFAULT_MAX_WORDS,
    DEFAULT_MIN_WORDS,
    normalize_language_code,
    normalize_timestamp_range,
    resolve_language,
    split_mode_for_text,
    timestamp_items_cover_text,
    timestamp_granularity_for_items,
)
from maw.project import repair_segment_durations
from maw.project_io import write_mosp
from maw.subtitle_segmentation import body_character_count


ProgressCallback = Callable[[str], None]

VIDEO_EXTENSIONS = frozenset({
    ".mp4", ".mkv", ".avi", ".mov", ".wmv", ".flv", ".webm", ".ts", ".m4v",
})

QWEN_DEFAULT_MODEL = "Qwen/Qwen3-ASR-0.6B"
QWEN_DEFAULT_FORCED_ALIGNER = "Qwen/Qwen3-ForcedAligner-0.6B"
QWEN_DEFAULT_CHUNK_SECONDS = 30
QWEN_MAX_NEW_TOKENS = 1024
FUNASR_DEFAULT_MODEL = "paraformer-zh"
SENSEVOICE_DEFAULT_MERGE_LENGTH_S = 15
MOSS_DEFAULT_MODEL = "OpenMOSS-Team/MOSS-Transcribe-Diarize"
MOSS_DEFAULT_REVISION = "e8681d68e7042738ffca8ac8212bc8fcb1131ab8"
MOSS_MAX_NEW_TOKENS = 65_536
MOSS_MAX_AUDIO_SECONDS = 90 * 60
MOSS_PROGRESS_INTERVAL_S = 5.0
WHISPER_DEFAULT_MODEL = "large-v3"
WHISPER_DEFAULT_VAD_MIN_SILENCE_MS = 500
FIRERED_DEFAULT_MODEL = FIRERED_ASR2_CTC_MODEL_ID


def _missing_moss_dependency(cause: ImportError) -> MissingLocalDependency:
    actual = str(getattr(cause, "name", "") or "").strip()
    package = actual or "moss-transcribe-diarize"
    return MissingLocalDependency(
        f"缺少 MOSS 本地运行环境依赖 {package}；请在 Launcher 中安装 MOSS 运行环境，"
        "或按 docs/user/LOCAL_ASR.md 配置独立的 MOSS 开发环境。"
    )


class LocalAsrError(RuntimeError):
    """Base error for local model setup or inference failures."""


class MissingLocalDependency(LocalAsrError):
    """Raised when an optional local ASR package has not been installed."""


@dataclass(frozen=True, slots=True)
class LocalTranscription:
    """Provider-neutral result before MAW subtitle segmentation."""

    text: str
    language: str
    items: list[dict[str, Any]]
    segments: list[dict[str, Any]]
    model: str
    language_source: str = "unknown"
    split_mode: str = ""
    timestamp_granularity: str = "unknown"
    preserve_punctuation: bool = False


@dataclass(frozen=True, slots=True)
class LocalOutputPaths:
    srt: Path
    json: Path | None
    html: Path | None


class LocalAsrEngine(Protocol):
    """Small interface implemented by each optional local runtime."""

    model: str

    def transcribe(
        self,
        audio_path: Path,
        *,
        language: str | None = None,
        batch_size_s: int = 300,
        hotwords: Sequence[str] = (),
        on_event: ProgressCallback | None = None,
        ffmpeg_path: str | Path | None = None,
        ffprobe_path: str | Path | None = None,
    ) -> LocalTranscription: ...


def _media_duration_seconds(
    filepath: str,
    ffprobe_path: str | Path | None = None,
) -> float:
    if ffprobe_path is None:
        return get_duration_sec(filepath)
    return get_duration_sec(filepath, ffprobe_path=ffprobe_path)


def _extract_audio_for_local(
    source_path: str,
    output_path: str,
    duration_limit: float | None = None,
    *,
    ffmpeg_path: str | Path | None = None,
    audio_track: int = 0,
) -> None:
    if not isinstance(audio_track, int) or isinstance(audio_track, bool) or audio_track < 0:
        raise ValueError("audio_track must be a non-negative integer")
    if ffmpeg_path is None:
        extract_audio(
            source_path,
            output_path,
            duration_limit=duration_limit,
            audio_track=audio_track,
        )
    else:
        extract_audio(
            source_path,
            output_path,
            duration_limit=duration_limit,
            ffmpeg_path=ffmpeg_path,
            audio_track=audio_track,
        )


def _mps_available(torch_module: object) -> bool:
    try:
        return bool(torch_module.backends.mps.is_available())  # type: ignore[attr-defined]
    except (AttributeError, RuntimeError):
        return False


def resolve_device(device: str, *, allow_mps: bool = False) -> str:
    """Prefer CUDA for ``auto`` and use MPS only when explicitly requested."""
    normalized = device.strip().lower()
    if normalized != "auto":
        if normalized == "mps" and allow_mps:
            try:
                import torch  # type: ignore[import-not-found]
            except ImportError as error:
                raise ValueError("MPS requires Torch") from error
            if not _mps_available(torch):
                raise ValueError("MPS is not available on this device")
            return "mps"
        if normalized not in {"cpu", "cuda"}:
            choices = "auto, cpu, cuda, mps" if allow_mps else "auto, cpu, cuda"
            raise ValueError(f"device must be one of: {choices}")
        return normalized

    try:
        import torch  # type: ignore[import-not-found]
    except ImportError:
        return "cpu"
    if torch.cuda.is_available():
        return "cuda"
    return "cpu"


def _missing_dependency(
    package: str,
    extra: str = "local",
    cause: ImportError | None = None,
) -> MissingLocalDependency:
    actual = str(getattr(cause, "name", "") or "").strip()
    if actual:
        package = {
            "qwen_asr": "qwen-asr",
            "faster_whisper": "faster-whisper",
        }.get(actual, actual)
    return MissingLocalDependency(
        f"缺少本地模型依赖 {package}；请先运行 `uv sync --group {extra}`。"
    )


def _read_field(value: object, name: str, default: object = None) -> object:
    if isinstance(value, Mapping):
        return value.get(name, default)
    return getattr(value, name, default)


def _as_text(value: object) -> str:
    return str(value or "")


def _as_ms(value: object, default: int = 0) -> int:
    if value is None:
        return default
    try:
        number = float(value)
    except (TypeError, ValueError, OverflowError):
        return default
    return int(round(number)) if math.isfinite(number) else default


def _alignment_key(value: str) -> str:
    """Normalize text for matching Qwen alignment tokens to ASR text."""
    return "".join(
        "'" if char in {"'", "’"} else char.casefold()
        for char in value
        if char.isalnum() or char in {"'", "’"}
    )


def _restore_qwen_alignment_text(
    text: str,
    items: list[dict[str, Any]],
) -> tuple[list[dict[str, Any]], bool]:
    """Restore ASR spaces and punctuation onto forced-alignment timestamps.

    Qwen's forced aligner returns normalized word/character tokens without most
    punctuation, while the accompanying ASR text retains it.  Map each aligned
    token back to the source text so MAW's sentence splitter can prefer actual
    sentence boundaries instead of falling back to word-count cuts.
    """
    restored = [dict(item) for item in items]
    cursor = 0
    complete = True

    for index, item in enumerate(restored):
        token = _alignment_key(_as_text(item.get("text")))
        if not token:
            continue

        match_start: int | None = None
        match_end: int | None = None
        for start in range(cursor, len(text)):
            candidate = ""
            for end in range(start, len(text)):
                candidate += _alignment_key(text[end])
                if not token.startswith(candidate):
                    break
                if candidate == token:
                    match_start = start
                    match_end = end + 1
                    break
            if match_end is not None:
                break

        if match_start is None or match_end is None:
            complete = False
            continue

        if _alignment_key(text[cursor:match_start]):
            complete = False

        # Attach punctuation immediately following the aligned token. Whitespace
        # starts the next item so western-language spaces remain intact.
        while (
            match_end < len(text)
            and not text[match_end].isspace()
            and not text[match_end].isalnum()
            and text[match_end] not in {"'", "’"}
        ):
            match_end += 1
        item["text"] = text[cursor:match_end]
        cursor = match_end

    if cursor < len(text) and restored:
        if _alignment_key(text[cursor:]):
            complete = False
        restored[-1]["text"] = f"{restored[-1]['text']}{text[cursor:]}"
    return restored, complete


def _qwen_alignment_range(start: object, end: object) -> tuple[int, int] | None:
    """Keep finite zero-width aligner tokens for text-preserving grouping."""
    valid = normalize_timestamp_range(start, end, scale=1000)
    if valid is not None:
        return valid
    if isinstance(start, bool) or isinstance(end, bool):
        return None
    try:
        first, last = float(start), float(end)
        if not (math.isfinite(first) and math.isfinite(last) and 0 <= first <= last):
            return None
        first_ms, last_ms = round(first * 1000), round(last * 1000)
    except (TypeError, ValueError, OverflowError):
        return None
    return (first_ms, last_ms) if first_ms == last_ms else None


def _group_qwen_zero_width_items(
    items: list[dict[str, Any]], split_mode: str,
) -> list[dict[str, Any]]:
    """Absorb untimed tokens into an adjacent timed group, without losing text.

    The group uses the outer provider range; no independent word boundary is
    invented. An entirely zero-width alignment still has no usable duration.
    """
    strong_ends = strong_punctuation_item_ends(items, split_mode)
    grouped: list[dict[str, Any]] = []
    leading: list[dict[str, Any]] = []
    for index, source in enumerate(items):
        item = dict(source)
        if item["end"] <= item["start"]:
            if grouped and not leading and index not in strong_ends:
                grouped[-1]["text"] += item["text"]
                grouped[-1]["start"] = min(grouped[-1]["start"], item["start"])
                grouped[-1]["end"] = max(grouped[-1]["end"], item["end"])
            else:
                # A zero-width token after a cut belongs to the next timed
                # item, not to the subtitle on the other side of the cut.
                leading.append(item)
            continue
        if leading:
            item["text"] = "".join(part["text"] for part in leading) + item["text"]
            item["start"] = min(item["start"], *(part["start"] for part in leading))
            item["end"] = max(item["end"], *(part["end"] for part in leading))
            leading = []
        grouped.append(item)
    if grouped and leading:
        # There is no following timed item; keep the otherwise untimed tail.
        grouped[-1]["text"] += "".join(part["text"] for part in leading)
        grouped[-1]["end"] = max(grouped[-1]["end"], *(part["end"] for part in leading))
    return grouped


def _speaker(value: object) -> str | None:
    if value is None or not str(value).strip():
        return None
    return str(value)


def _item(text: str, start: int, end: int, speaker: object = None) -> dict[str, Any]:
    result: dict[str, Any] = {"text": text, "start": int(start), "end": int(end)}
    speaker_value = _speaker(speaker)
    if speaker_value is not None:
        result["speaker"] = speaker_value
    return result


def _segment(
    text: str,
    start: int,
    end: int,
    items: list[dict[str, Any]],
    speaker: object = None,
) -> dict[str, Any]:
    result: dict[str, Any] = {
        "start": int(start),
        "end": int(end),
        "text": text,
        "items": items,
    }
    speaker_value = _speaker(speaker)
    if speaker_value is not None:
        result["speaker"] = speaker_value
    return result


def _timestamp_pair(value: object) -> tuple[int, int] | None:
    scale = 1.0
    if isinstance(value, Mapping):
        if "start_time" in value and "end_time" in value:
            start = value.get("start_time")
            end = value.get("end_time")
            scale = 1000.0
        else:
            start = value.get(
                "start",
                value.get("start_ms", value.get("begin_time")),
            )
            end = value.get(
                "end",
                value.get(
                    "end_ms",
                    value.get("end_time_ms", value.get("end_time")),
                ),
            )
    elif isinstance(value, Sequence) and not isinstance(value, (str, bytes)) and len(value) >= 2:
        start, end = value[0], value[1]
    else:
        return None
    if start is None or end is None:
        return None
    return normalize_timestamp_range(start, end, scale=scale, allow_zero=True)


def _text_units(text: str, count: int) -> list[str]:
    if count == len(text):
        return list(text)
    units = re.findall(r"\s*\S+", text)
    if len(units) == count and "".join(units) == text:
        return units
    if count == 1:
        return [text]
    return []


def _timestamp_range(timestamps: object) -> tuple[int, int] | None:
    """Return the outer range covered by every usable timestamp pair."""
    if not isinstance(timestamps, Sequence) or isinstance(timestamps, (str, bytes)):
        return None
    pairs = [
        pair
        for value in timestamps
        if (pair := _timestamp_pair(value)) is not None
    ]
    if not pairs:
        return None
    return min(pair[0] for pair in pairs), max(pair[1] for pair in pairs)


def items_from_timestamps(text: str, timestamps: object) -> list[dict[str, Any]]:
    """Map FunASR timestamp pairs to items without inventing word boundaries."""
    if not isinstance(timestamps, Sequence) or isinstance(timestamps, (str, bytes)):
        return []
    pairs = [_timestamp_pair(value) for value in timestamps]
    if not pairs or any(pair is None for pair in pairs):
        if len(pairs) == 1 and pairs[0] is not None and text:
            start, end = pairs[0]
            return [_item(text, start, end)]
        return []
    valid_pairs = [pair for pair in pairs if pair is not None]
    if len(valid_pairs) == len(text) and any(char.isspace() for char in text):
        # Fun-ASR-Nano returns character-level timestamps for western-language
        # text.  MAW's western splitter works on words, so fold each character
        # span into a whitespace-preserving word span before splitting cues.
        word_matches = list(re.finditer(r"\s*\S+", text))
        if word_matches and "".join(match.group(0) for match in word_matches) == text:
            return [
                _item(
                    match.group(0),
                    valid_pairs[match.start()][0],
                    max(end for _, end in valid_pairs[match.start():match.end()]),
                )
                for match in word_matches
            ]
    units = _text_units(text, len(valid_pairs))
    if not units:
        return []
    return [_item(unit, pair[0], pair[1]) for unit, pair in zip(units, valid_pairs)]


def _first_mapping(value: object) -> dict[str, Any]:
    if isinstance(value, Mapping):
        nested = value.get("output")
        if isinstance(nested, Mapping):
            return dict(nested)
        if isinstance(nested, Sequence) and not isinstance(nested, (str, bytes)):
            for entry in nested:
                if isinstance(entry, Mapping):
                    return dict(entry)
        return dict(value)
    if isinstance(value, Sequence) and not isinstance(value, (str, bytes)):
        for entry in value:
            if isinstance(entry, Mapping):
                return dict(entry)
    return {}


def _rich_funasr_text(value: object, *, enabled: bool) -> str:
    text = _as_text(value)
    if not enabled or not text:
        return text
    try:
        from funasr.utils.postprocess_utils import rich_transcription_postprocess  # type: ignore[import-not-found]
    except ImportError:
        return text
    return _as_text(rich_transcription_postprocess(text))


def funasr_output_to_transcription(
    raw: object,
    model: str,
    *,
    rich_postprocess: bool = False,
    language_hint: str | None = None,
) -> LocalTranscription:
    """Normalize common FunASR ``generate`` result shapes.

    FunASR models differ in whether they return ``sentence_info`` and whether
    timestamp pairs are character-level or word-level.  We preserve sentence
    boundaries when available and only create items when their text mapping is
    unambiguous.
    """
    payload = _first_mapping(raw)
    sentence_values = payload.get("sentence_info") or payload.get("sentences") or []
    sentence_info = (
        sentence_values
        if isinstance(sentence_values, Sequence) and not isinstance(sentence_values, (str, bytes))
        else []
    )
    segments: list[dict[str, Any]] = []
    all_items: list[dict[str, Any]] = []
    sentence_texts: list[str] = []
    has_explicit_timestamp_items = False
    has_fallback_segments = False
    has_unranged_text = False

    for sentence in sentence_info:
        if not isinstance(sentence, Mapping):
            continue
        text = _rich_funasr_text(
            sentence.get("text") or sentence.get("sentence"),
            enabled=rich_postprocess,
        )
        if not text:
            continue
        sentence_texts.append(text)
        raw_timestamps = (
            sentence.get("timestamp")
            or sentence.get("timestamps")
            or sentence.get("word_timestamps")
        )
        timestamp_items = items_from_timestamps(text, raw_timestamps)
        items = timestamp_items if len(timestamp_items) > 1 else []
        if items:
            has_explicit_timestamp_items = True
        sentence_range = normalize_timestamp_range(
            sentence.get("start", sentence.get("begin_time")),
            sentence.get("end", sentence.get("end_time")),
            allow_zero=True,
        )
        timestamp_range = _timestamp_range(raw_timestamps)
        if timestamp_range is not None:
            if sentence_range is None:
                sentence_range = timestamp_range
            else:
                sentence_range = (
                    min(sentence_range[0], timestamp_range[0]),
                    max(sentence_range[1], timestamp_range[1]),
                )
        if sentence_range is None:
            has_unranged_text = True
            continue
        start, end = sentence_range
        if not items:
            has_fallback_segments = True
        speaker = sentence.get("spk", sentence.get("speaker", sentence.get("speaker_id")))
        if speaker is not None:
            for item in items:
                item.setdefault("speaker", str(speaker))
        segment = _segment(text, start, end, items, speaker)
        if not items:
            segment.pop("items", None)
        segments.append(segment)
        all_items.extend(items)

    text = _rich_funasr_text(payload.get("text"), enabled=rich_postprocess) or "".join(sentence_texts)
    if (
        text
        and sentence_texts
        and re.sub(r"\s+", "", text) != re.sub(r"\s+", "", "".join(sentence_texts))
    ):
        # A partial sentence list must not make text outside the listed ranges
        # disappear when the caller builds cues from ``segments``.
        has_unranged_text = True
    if has_unranged_text:
        # The caller knows the media duration, so an unplaced sentence can be
        # preserved as one whole-media fallback instead of being silently lost.
        all_items = []
        segments = []
    if not segments and not has_unranged_text:
        raw_timestamps = (
            payload.get("timestamp")
            or payload.get("timestamps")
            or payload.get("word_timestamps")
        )
        timestamp_items = items_from_timestamps(text, raw_timestamps)
        all_items = timestamp_items if len(timestamp_items) > 1 else []
        has_explicit_timestamp_items = bool(all_items)
        fallback_range = _timestamp_range(raw_timestamps)
        if not all_items and fallback_range is not None and text:
            start, end = fallback_range
            segments = [{"start": start, "end": end, "text": text}]
            has_fallback_segments = True

    language, language_source = resolve_language(
        payload.get("language") or payload.get("lang"),
        language_hint,
        text,
    )
    split_mode = split_mode_for_text(text, language)
    timestamp_granularity = timestamp_granularity_for_items(
        all_items,
        split_mode,
        explicit_items=has_explicit_timestamp_items and not has_fallback_segments,
        has_segments=bool(segments),
    )
    return LocalTranscription(
        text,
        language,
        all_items,
        segments,
        model,
        language_source,
        split_mode,
        timestamp_granularity,
    )


_QWEN_LANGUAGE_NAMES = {
    "zh": "Chinese", "yue": "Cantonese", "en": "English", "ja": "Japanese",
    "ko": "Korean", "fr": "French", "de": "German", "es": "Spanish",
}


def resolve_engine_model_source(
    value: str | Path | None,
    *,
    emit: ProgressCallback | None = None,
    revision: str = "",
) -> str | Path | None:
    """Repo ID → 本地快照目录；显式目录与短别名原样返回。

    Hugging Face 仓库 ID（含 ``/``）先复用本地缓存，未命中时走
    ``prepare_hub_snapshot``（Hugging Face 失败自动回退 ModelScope），
    让上游加载器只面对本地目录，不再自行联网。``revision`` 仅约束
    Hugging Face 下载路径的 commit pin。
    """
    if value is None:
        return None
    text = str(value).strip()
    if not text or "/" not in text or Path(text).is_dir():
        return value
    snapshot = prepare_hub_snapshot(text, emit=emit, revision=revision)
    return str(snapshot.path)


class QwenAsrEngine:
    """Lazy Qwen3-ASR runtime adapter."""

    def __init__(
        self,
        model: str = QWEN_DEFAULT_MODEL,
        *,
        model_path: str | Path | None = None,
        device: str = "auto",
        forced_aligner: str | Path | None = QWEN_DEFAULT_FORCED_ALIGNER,
        debug_writer: Callable[[str, object], object] | None = None,
    ) -> None:
        self.model = model
        self.model_path = str(model_path) if model_path else model
        self.device = device
        self.forced_aligner = str(forced_aligner) if forced_aligner else None
        self.debug_writer = debug_writer
        self._runtime: Any = None

    def _load(self, on_event: ProgressCallback | None = None) -> Any:
        if self._runtime is not None:
            return self._runtime
        requested_device = self.device.strip().lower()
        if sys.platform == "darwin" and requested_device == "mps":
            os.environ.setdefault("PYTORCH_ENABLE_MPS_FALLBACK", "1")
        if on_event:
            on_event("[local-stage] runtime_import")
        try:
            from qwen_asr import Qwen3ASRModel  # type: ignore[import-not-found]
        except ImportError as error:
            raise _missing_dependency("qwen-asr", cause=error) from error
        try:
            import torch  # type: ignore[import-not-found]
        except ImportError as error:
            raise _missing_dependency("torch", cause=error) from error

        if on_event:
            on_event("[local-stage] device_check")
        resolved_device = resolve_device(self.device, allow_mps=True)
        if on_event:
            on_event("[local-stage] cache_lookup")
        # 主模型与 Forced Aligner 都可能是 HF 仓库 ID：先解析成本地快照
        # （复用缓存；Hugging Face 失败时回退 ModelScope），避免上游加载器
        # 各自联网时无法享受统一的回退与缓存布局。
        model_source = resolve_engine_model_source(self.model_path, emit=on_event)
        aligner_source = (
            resolve_engine_model_source(self.forced_aligner, emit=on_event)
            if self.forced_aligner
            else None
        )

        def load_runtime(target_device: str) -> Any:
            device_map = "cuda:0" if target_device == "cuda" else target_device
            accelerated = target_device in {"cuda", "mps"}
            kwargs: dict[str, Any] = {
                "dtype": torch.float16 if accelerated else torch.float32,
                "device_map": device_map,
                "max_inference_batch_size": 1,
                # Keep each request bounded by the chunk size, while leaving enough
                # room for timestamp tokens and a dense speech segment.
                "max_new_tokens": QWEN_MAX_NEW_TOKENS,
            }
            if aligner_source:
                kwargs["forced_aligner"] = aligner_source
                kwargs["forced_aligner_kwargs"] = {
                    "dtype": kwargs["dtype"],
                    "device_map": device_map,
                }
            if on_event:
                on_event(f"[local] loading QwenASR: {model_source} ({target_device})")
            return Qwen3ASRModel.from_pretrained(model_source, **kwargs)

        self._runtime = load_runtime(resolved_device)
        if on_event:
            on_event("[local] QwenASR loaded")
        return self._runtime

    def _transcribe_one(
        self,
        runtime: Any,
        audio_path: Path,
        *,
        language: str | None,
        hotwords: Sequence[str],
        on_event: ProgressCallback | None,
        debug_records: list[dict[str, object]] | None = None,
        chunk_index: int = 0,
        offset_ms: int = 0,
    ) -> LocalTranscription:
        if on_event:
            on_event(f"[local] transcribing: {audio_path.name}")
        language_hint = normalize_language_code(language)
        language_name = _QWEN_LANGUAGE_NAMES.get(language_hint, language_hint or None)
        kwargs: dict[str, Any] = {
            "audio": str(audio_path),
            "language": language_name,
        }
        if self.forced_aligner:
            kwargs["return_time_stamps"] = True
        elif on_event:
            on_event("[local] 未指定 Forced Aligner，QwenASR 将只返回文本")
        if hotwords:
            try:
                signature = inspect.signature(runtime.transcribe)
                supports_context = (
                    "context" in signature.parameters
                    or any(
                        parameter.kind is inspect.Parameter.VAR_KEYWORD
                        for parameter in signature.parameters.values()
                    )
                )
            except (TypeError, ValueError):
                supports_context = False
            if supports_context:
                kwargs["context"] = " ".join(hotwords)
            elif on_event:
                on_event("[local] 当前 QwenASR 运行时不支持 context，已跳过热词")
        result = runtime.transcribe(**kwargs)
        if debug_records is not None:
            debug_records.append({
                "chunkIndex": chunk_index,
                "offsetMs": offset_ms,
                "raw": debug_json_value(result),
            })
        first = result[0] if isinstance(result, Sequence) and not isinstance(result, (str, bytes)) else result
        text = _as_text(_read_field(first, "text"))
        alignment_items: list[dict[str, Any]] = []
        alignment_texts: list[str] = []
        invalid_alignment = False
        timestamps = _read_field(
            first,
            "time_stamps",
            _read_field(first, "timestamps", []),
        ) or []
        if isinstance(timestamps, Iterable) and not isinstance(timestamps, (str, bytes, Mapping)):
            for timestamp in timestamps:
                timestamp_text = _as_text(_read_field(timestamp, "text"))
                if not timestamp_text.strip():
                    continue
                alignment_texts.append(timestamp_text)
                timestamp_range = _qwen_alignment_range(
                    _read_field(timestamp, "start_time"),
                    _read_field(timestamp, "end_time"),
                )
                if timestamp_range is None:
                    invalid_alignment = True
                    continue
                alignment_items.append(
                    _item(timestamp_text, timestamp_range[0], timestamp_range[1])
                )
        alignment_text = text or "".join(alignment_texts).strip()
        language_value, language_source = resolve_language(
            _read_field(first, "language"),
            language,
            alignment_text,
        )
        split_mode = split_mode_for_text(alignment_text, language_value)
        if not text and alignment_text:
            # A few QwenASR wrappers omit the redundant transcript field but
            # still return aligned tokens.  Resolve the language from the raw
            # tokens first, then add spaces only for word-mode text; otherwise
            # Chinese alignment tokens would be joined with incorrect spaces.
            text = (
                " ".join(str(item).strip() for item in alignment_texts)
                if split_mode == "word"
                else alignment_text
            ).strip()
        items: list[dict[str, Any]] = []
        if not invalid_alignment:
            for raw_item in alignment_items:
                item = dict(raw_item)
                if (
                    split_mode == "word"
                    and items
                    and not str(item["text"]).startswith(" ")
                ):
                    item["text"] = f" {item['text']}"
                items.append(item)
        if items:
            items, alignment_complete = _restore_qwen_alignment_text(text, items)
            if not alignment_complete:
                invalid_alignment = True
                items = []
            else:
                items = _group_qwen_zero_width_items(items, split_mode)
                if not items:
                    invalid_alignment = True
        segments: list[dict[str, Any]] = []
        if invalid_alignment and text:
            sentence_range = normalize_timestamp_range(
                _read_field(first, "start"),
                _read_field(first, "end"),
                scale=1000,
            )
            alignment_range = (
                min(item["start"] for item in alignment_items),
                max(item["end"] for item in alignment_items),
            ) if any(item["end"] > item["start"] for item in alignment_items) else None
            if alignment_range is not None:
                if sentence_range is None:
                    sentence_range = alignment_range
                else:
                    sentence_range = (
                        min(sentence_range[0], alignment_range[0]),
                        max(sentence_range[1], alignment_range[1]),
                    )
            if sentence_range is not None:
                segments.append({
                    "start": sentence_range[0],
                    "end": sentence_range[1],
                    "text": text,
                })
        if on_event:
            if not items and text:
                on_event("[local] 警告：Qwen 词级对齐不完整或时间码无效，本识别块将保留为整段字幕")
            on_event(f"[local] detected language: {language_value or 'unknown'}")
        return LocalTranscription(
            text,
            language_value,
            items,
            segments,
            self.model,
            language_source,
            split_mode,
            timestamp_granularity_for_items(
                items,
                split_mode,
                explicit_items=bool(items) and not invalid_alignment,
                has_segments=bool(segments) or bool(text),
            ),
        )

    @staticmethod
    def _extract_chunk(
        source_path: Path,
        target_path: Path,
        *,
        start_s: float,
        duration_s: float,
        ffmpeg_path: str | Path | None = None,
    ) -> None:
        ffmpeg = resolve_ffmpeg_tool(
            "ffmpeg",
            ffmpeg_path,
            allow_missing_explicit=bool(ffmpeg_path),
        )
        if ffmpeg is None:
            raise LocalAsrError("找不到 ffmpeg，无法切分本地音频")
        command = [
            str(ffmpeg),
            "-v", "error",
            "-ss", f"{start_s:.3f}",
            "-i", str(source_path),
            "-t", f"{duration_s:.3f}",
            "-vn",
            "-acodec", "pcm_s16le",
            "-ar", "16000",
            "-ac", "1",
            "-y", str(target_path),
        ]
        subprocess.run(command, check=True, capture_output=True, startupinfo=startupinfo(), creationflags=creationflags())

    @staticmethod
    def _shift_chunk_result(
        transcription: LocalTranscription,
        offset_ms: int,
        *,
        add_leading_space: bool = False,
    ) -> LocalTranscription:
        items: list[dict[str, Any]] = []
        for item_index, item in enumerate(transcription.items):
            shifted = dict(item)
            shifted["start"] = _as_ms(item.get("start")) + offset_ms
            shifted["end"] = _as_ms(item.get("end")) + offset_ms
            if (
                add_leading_space
                and item_index == 0
                and shifted.get("text")
                and not str(shifted["text"]).startswith(" ")
            ):
                shifted["text"] = f" {shifted['text']}"
            items.append(shifted)

        segments: list[dict[str, Any]] = []
        for segment in transcription.segments:
            shifted_segment = dict(segment)
            shifted_segment["start"] = _as_ms(segment.get("start")) + offset_ms
            shifted_segment["end"] = _as_ms(segment.get("end")) + offset_ms
            if "items" in segment:
                shifted_items: list[dict[str, Any]] = []
                for item_index, item in enumerate(segment.get("items") or []):
                    shifted_item = dict(item)
                    shifted_item["start"] = _as_ms(item.get("start")) + offset_ms
                    shifted_item["end"] = _as_ms(item.get("end")) + offset_ms
                    if (
                        add_leading_space
                        and item_index == 0
                        and shifted_item.get("text")
                        and not str(shifted_item["text"]).startswith(" ")
                    ):
                        shifted_item["text"] = f" {shifted_item['text']}"
                    shifted_items.append(shifted_item)
                shifted_segment["items"] = shifted_items
            if (
                add_leading_space
                and shifted_segment.get("text")
                and not str(shifted_segment["text"]).startswith(" ")
            ):
                shifted_segment["text"] = f" {shifted_segment['text']}"
            segments.append(shifted_segment)

        return LocalTranscription(
            transcription.text,
            transcription.language,
            items,
            segments,
            transcription.model,
            transcription.language_source,
            transcription.split_mode,
            transcription.timestamp_granularity,
            transcription.preserve_punctuation,
        )

    def transcribe(
        self,
        audio_path: Path,
        *,
        language: str | None = None,
        batch_size_s: int = QWEN_DEFAULT_CHUNK_SECONDS,
        hotwords: Sequence[str] = (),
        on_event: ProgressCallback | None = None,
        ffmpeg_path: str | Path | None = None,
        ffprobe_path: str | Path | None = None,
    ) -> LocalTranscription:
        if batch_size_s <= 0:
            raise ValueError("batch_size_s must be greater than 0")
        runtime = self._load(on_event)
        debug_records: list[dict[str, object]] | None = [] if self.debug_writer else None
        if not audio_path.exists():
            result = self._transcribe_one(
                runtime,
                audio_path,
                language=language,
                hotwords=hotwords,
                on_event=on_event,
                debug_records=debug_records,
            )
            if self.debug_writer and debug_records is not None:
                self.debug_writer("qwen-raw", {"chunks": debug_records})
            return result

        if on_event:
            on_event("[local-stage] asr_probe")
        duration_s = _media_duration_seconds(str(audio_path), ffprobe_path)
        if not math.isfinite(duration_s) or duration_s <= batch_size_s:
            started = time.perf_counter()
            result = self._transcribe_one(
                runtime,
                audio_path,
                language=language,
                hotwords=hotwords,
                on_event=on_event,
                debug_records=debug_records,
            )
            if on_event and math.isfinite(duration_s) and duration_s > 0:
                elapsed = time.perf_counter() - started
                on_event(f"[local-progress] 1/1 audio={duration_s:.6f}s processing={elapsed:.6f}s total={duration_s:.6f}s")
            if self.debug_writer and debug_records is not None:
                self.debug_writer("qwen-raw", {"chunks": debug_records})
            return result

        chunk_count = math.ceil(duration_s / batch_size_s)
        if on_event:
            on_event(
                f"[local] 长音频 {duration_s:.1f}s，将分为 {chunk_count} 段识别"
                f"（每段不超过 {batch_size_s}s）"
            )

        chunk_results: list[LocalTranscription] = []
        processed_s = processing_s = 0.0
        with tempfile.TemporaryDirectory(prefix="maw-qwen-chunks-") as temp_dir:
            for chunk_index in range(chunk_count):
                start_s = chunk_index * batch_size_s
                chunk_duration_s = min(batch_size_s, duration_s - start_s)
                if chunk_duration_s <= 0:
                    break
                if on_event:
                    on_event(
                        f"[local] 正在识别第 {chunk_index + 1}/{chunk_count} 段"
                        f"（{start_s:.1f}s - {start_s + chunk_duration_s:.1f}s）"
                    )
                    on_event("[local-stage] chunk_extract")
                chunk_path = Path(temp_dir) / f"chunk-{chunk_index:04d}.wav"
                self._extract_chunk(
                    audio_path,
                    chunk_path,
                    start_s=start_s,
                    duration_s=chunk_duration_s,
                    ffmpeg_path=ffmpeg_path,
                )
                started = time.perf_counter()
                chunk_result = self._transcribe_one(
                    runtime,
                    chunk_path,
                    language=language,
                    hotwords=hotwords,
                    on_event=on_event,
                    debug_records=debug_records,
                    chunk_index=chunk_index,
                    offset_ms=int(round(start_s * 1000)),
                )
                processing_s += time.perf_counter() - started
                processed_s += chunk_duration_s
                if on_event:
                    on_event(f"[local-progress] {chunk_index + 1}/{chunk_count} audio={processed_s:.6f}s "
                             f"processing={processing_s:.6f}s total={duration_s:.6f}s")
                if (
                    chunk_result.text
                    and not chunk_result.items
                    and not chunk_result.segments
                ):
                    # A chunk without aligned items still needs its own
                    # timed cue; otherwise a later aligned chunk would make
                    # the unaligned text disappear during segmentation.
                    chunk_result = LocalTranscription(
                        chunk_result.text,
                        chunk_result.language,
                        chunk_result.items,
                        [{
                            "start": 0,
                            "end": max(int(round(chunk_duration_s * 1000)), 1),
                            "text": chunk_result.text,
                        }],
                        chunk_result.model,
                        chunk_result.language_source,
                        chunk_result.split_mode,
                        chunk_result.timestamp_granularity,
                    )
                chunk_results.append(
                    self._shift_chunk_result(
                        chunk_result,
                        int(round(start_s * 1000)),
                    )
                )

        language_value = next(
            (result.language for result in chunk_results if result.language),
            normalize_language_code(language),
        )
        language_source = next(
            (
                result.language_source
                for result in chunk_results
                if result.language_source != "unknown"
            ),
            "hint" if language_value else "unknown",
        )
        merged_items: list[dict[str, Any]] = []
        merged_segments: list[dict[str, Any]] = []
        texts: list[str] = []
        sample_text = next((result.text for result in chunk_results if result.text), "")
        uses_spaces = split_mode_for_text(sample_text, language_value) == "word"
        has_fallback_chunk = any(
            result.text
            and result.timestamp_granularity not in {"word", "char"}
            for result in chunk_results
        )
        has_explicit_chunk = any(
            result.text
            and result.timestamp_granularity in {"word", "char"}
            for result in chunk_results
        )
        use_chunk_segments = has_fallback_chunk and has_explicit_chunk
        for chunk_index, result in enumerate(chunk_results):
            add_leading_space = uses_spaces and chunk_index > 0
            if add_leading_space:
                result = self._shift_chunk_result(result, 0, add_leading_space=True)
            merged_items.extend(result.items)
            if use_chunk_segments:
                if result.segments:
                    merged_segments.extend(result.segments)
                elif result.items:
                    merged_segments.append({
                        "start": result.items[0]["start"],
                        "end": result.items[-1]["end"],
                        "text": result.text,
                        "items": [dict(item) for item in result.items],
                    })
            else:
                merged_segments.extend(result.segments)
            if result.text:
                texts.append(result.text.strip())
        text = (" ".join(texts) if uses_spaces else "".join(texts)).strip()
        if on_event:
            on_event(f"[local] 长音频分块识别完成，共 {len(chunk_results)} 段")
        split_mode = split_mode_for_text(text, language_value)
        timestamp_granularity = timestamp_granularity_for_items(
            merged_items,
            split_mode,
            explicit_items=bool(chunk_results) and all(
                not result.text
                or result.timestamp_granularity in {"word", "char"}
                for result in chunk_results
            ),
            has_segments=bool(merged_segments) or bool(text),
        )
        result = LocalTranscription(
            text,
            normalize_language_code(language_value),
            merged_items,
            merged_segments,
            self.model,
            language_source,
            split_mode,
            timestamp_granularity,
        )
        if self.debug_writer and debug_records is not None:
            self.debug_writer("qwen-raw", {"chunks": debug_records})
        return result


class FunAsrEngine:
    """Lazy FunASR ``AutoModel`` adapter."""

    def __init__(
        self,
        model: str = FUNASR_DEFAULT_MODEL,
        *,
        model_path: str | Path | None = None,
        device: str = "auto",
        vad_model: str | None = None,
        punc_model: str | None = None,
        speaker_model: str | None = None,
        trust_remote_code: bool = False,
        rich_postprocess: bool = False,
        debug_writer: Callable[[str, object], object] | None = None,
    ) -> None:
        self.model = model
        self.model_path = str(model_path) if model_path else model
        self.device = device
        model_key = model.casefold()
        self.is_sensevoice = "sensevoice" in model_key
        self.is_fun_asr_nano = "fun-asr-nano" in model_key
        self.uses_vad = self.is_sensevoice or self.is_fun_asr_nano
        self.vad_model = vad_model or ("fsmn-vad" if self.uses_vad else None)
        self.punc_model = punc_model
        self.speaker_model = speaker_model
        self.vad_max_single_segment_time = 30000 if self.uses_vad else 0
        self.trust_remote_code = trust_remote_code or self.is_fun_asr_nano
        self.rich_postprocess = rich_postprocess or self.is_sensevoice
        self.debug_writer = debug_writer
        self._runtime: Any = None

    def _load(self, on_event: ProgressCallback | None = None) -> Any:
        if self._runtime is not None:
            return self._runtime
        try:
            from funasr import AutoModel  # type: ignore[import-not-found]
        except ImportError as error:
            raise _missing_dependency("funasr", cause=error) from error

        resolved_device = resolve_device(self.device)
        if on_event:
            on_event(f"[local] loading FunASR: {self.model_path} ({resolved_device})")
        kwargs: dict[str, Any] = {
            "model": self.model_path,
            "device": resolved_device,
            "disable_update": True,
        }
        if self.vad_model:
            kwargs["vad_model"] = self.vad_model
            if self.vad_max_single_segment_time:
                kwargs["vad_kwargs"] = {
                    "max_single_segment_time": self.vad_max_single_segment_time,
                }
        if self.punc_model:
            kwargs["punc_model"] = self.punc_model
        if self.speaker_model:
            kwargs["spk_model"] = self.speaker_model
        if self.trust_remote_code:
            kwargs["trust_remote_code"] = True
        self._runtime = AutoModel(**kwargs)
        if on_event:
            on_event("[local] FunASR loaded")
        return self._runtime

    def transcribe(
        self,
        audio_path: Path,
        *,
        language: str | None = None,
        batch_size_s: int = 300,
        hotwords: Sequence[str] = (),
        on_event: ProgressCallback | None = None,
        ffmpeg_path: str | Path | None = None,
        ffprobe_path: str | Path | None = None,
    ) -> LocalTranscription:
        runtime = self._load(on_event)
        if language and on_event:
            on_event(f"[local] FunASR model controls language: {language}")
        if on_event:
            on_event(f"[local] transcribing: {audio_path.name}")
        kwargs: dict[str, Any] = {
            "input": str(audio_path),
            "batch_size_s": batch_size_s,
        }
        if self.is_fun_asr_nano:
            # Older Nano checkpoints may expose text without timestamps.  The
            # FunASR pipeline can still return one cue per VAD region when
            # sentence timestamps are requested.
            kwargs["sentence_timestamp"] = True
        if self.is_sensevoice:
            # SenseVoice does not reliably return ``sentence_info`` unless the
            # caller asks for sentence timestamps.  Keep VAD regions merged
            # into manageable chunks so punctuation/AED has enough context,
            # while retaining the region boundaries for subtitle cues.
            kwargs.update({
                "sentence_timestamp": True,
                "use_itn": True,
                "merge_vad": bool(self.vad_model),
                "merge_length_s": SENSEVOICE_DEFAULT_MERGE_LENGTH_S,
            })
        if language:
            kwargs["language"] = language
        if hotwords:
            kwargs["hotword"] = " ".join(hotwords)
        raw = runtime.generate(**kwargs)
        if self.debug_writer:
            self.debug_writer("funasr-raw", {"result": debug_json_value(raw)})
        return funasr_output_to_transcription(
            raw,
            self.model,
            rich_postprocess=self.rich_postprocess,
            language_hint=language,
        )


class MossDiarizeEngine:
    """Lazy MOSS-Transcribe-Diarize adapter with speaker-aware segments."""

    def __init__(
        self,
        model: str = MOSS_DEFAULT_MODEL,
        *,
        model_path: str | Path | None = None,
        device: str = "auto",
        debug_writer: Callable[[str, object], object] | None = None,
    ) -> None:
        self.model = model
        self.model_path = str(model_path) if model_path else model
        self.device = device
        self.debug_writer = debug_writer
        self._runtime: tuple[Any, Any, Any] | None = None

    def _load(self, on_event: ProgressCallback | None = None) -> tuple[Any, Any, Any]:
        if self._runtime is not None:
            return self._runtime
        try:
            import torch  # type: ignore[import-not-found]
            from transformers import AutoProcessor  # type: ignore[import-not-found]
            from moss_transcribe_diarize.attention import load_model_with_attention_fallback  # type: ignore[import-not-found]
        except ImportError as error:
            raise _missing_moss_dependency(error) from error

        resolved = resolve_device(self.device)
        device = torch.device("cuda:0" if resolved == "cuda" else resolved)
        dtype = torch.bfloat16 if device.type == "cuda" else torch.float32
        if on_event:
            on_event(f"[local] loading MOSS-Transcribe-Diarize: {self.model_path} ({device})")
        revision = MOSS_DEFAULT_REVISION if self.model == MOSS_DEFAULT_MODEL else ""
        # 默认模型的 commit pin 在快照下载阶段生效（Hugging Face 路径，
        # 失败回退 ModelScope 时无法对齐 MS 侧 commit）；解析结果总是本地
        # 目录或显式透传路径，加载阶段不再携带 revision。
        model_source = resolve_engine_model_source(self.model_path, emit=on_event, revision=revision)
        model, attention_report = load_model_with_attention_fallback(
            model_source,
            device=device,
            dtype=dtype,
        )
        model = model.to(dtype=dtype).to(device).eval()
        processor = AutoProcessor.from_pretrained(model_source, trust_remote_code=True)
        self._runtime = (model, processor, attention_report)
        if on_event:
            on_event("[local] MOSS-Transcribe-Diarize loaded")
        return self._runtime

    def transcribe(
        self,
        audio_path: Path,
        *,
        language: str | None = None,
        batch_size_s: int = 300,
        hotwords: Sequence[str] = (),
        on_event: ProgressCallback | None = None,
        ffmpeg_path: str | Path | None = None,
        ffprobe_path: str | Path | None = None,
    ) -> LocalTranscription:
        del batch_size_s
        if language and on_event:
            on_event("[local] MOSS 自动识别语言，已忽略语言提示")
        if hotwords and on_event:
            on_event("[local] MOSS 不接受 MAW 热词参数，已忽略热词")
        duration_s = _media_duration_seconds(str(audio_path), ffprobe_path)
        if math.isfinite(duration_s) and duration_s > MOSS_MAX_AUDIO_SECONDS:
            raise LocalAsrError("MOSS 单次推理最多支持约 90 分钟音频；请先裁剪媒体后重试。")
        try:
            from moss_transcribe_diarize import parse_transcript  # type: ignore[import-not-found]
            from moss_transcribe_diarize.inference_utils import build_transcription_messages, generate_transcription  # type: ignore[import-not-found]
        except ImportError as error:
            raise _missing_moss_dependency(error) from error
        model, processor, attention_report = self._load(on_event)
        if on_event:
            on_event(f"[local] MOSS 正在准备输入：{audio_path.name}")
        messages = build_transcription_messages(audio_path)
        last_progress_at = 0.0
        last_progress_tokens = 0

        def report_input_ready(_prompt_tokens: int) -> None:
            if on_event:
                on_event("[local] MOSS 音频特征已准备，开始生成转写")

        def report_token_progress(generated_tokens: int) -> None:
            nonlocal last_progress_at, last_progress_tokens
            if on_event is None:
                return
            tokens = max(int(generated_tokens), 0)
            if tokens <= 0:
                return
            now = time.monotonic()
            # Always show the first callback, then throttle the noisy stream.
            if last_progress_tokens and now - last_progress_at < MOSS_PROGRESS_INTERVAL_S:
                return
            last_progress_at = now
            last_progress_tokens = tokens
            on_event(f"[local] MOSS 生成中：已生成 {tokens:,} tokens")

        try:
            generation_signature = inspect.signature(generate_transcription)
            generation_parameters = generation_signature.parameters
            supports_var_kwargs = any(
                parameter.kind is inspect.Parameter.VAR_KEYWORD
                for parameter in generation_parameters.values()
            )
        except (TypeError, ValueError):
            generation_parameters = {}
            supports_var_kwargs = False

        generation_kwargs: dict[str, Any] = {
            "max_new_tokens": MOSS_MAX_NEW_TOKENS,
            "do_sample": False,
            "device": next(model.parameters()).device,
            "dtype": next(model.parameters()).dtype,
            "attention_report": attention_report,
        }
        if on_event and ("input_callback" in generation_parameters or supports_var_kwargs):
            generation_kwargs["input_callback"] = report_input_ready
        if on_event and ("token_callback" in generation_parameters or supports_var_kwargs):
            generation_kwargs["token_callback"] = report_token_progress
        elif on_event:
            on_event("[local] 当前 MOSS 运行包不支持 token 进度回调，将仅显示阶段状态")
        result = generate_transcription(model, processor, messages, **generation_kwargs)
        raw_result = debug_json_value(result)
        if self.debug_writer:
            self.debug_writer("moss-raw", {"result": raw_result})
        generated_tokens = int(result.get("generated_tokens") or last_progress_tokens or 0)
        if on_event and generated_tokens:
            on_event(f"[local] MOSS 生成完成：共 {generated_tokens:,} tokens")
        if generated_tokens >= MOSS_MAX_NEW_TOKENS and on_event:
            on_event("[local] 警告：MOSS 输出达到最大 token 数，字幕可能在音频结尾处被截断")
        parsed = parse_transcript(str(result.get("text") or ""))
        parsed_debug: list[dict[str, object]] = []
        segments: list[dict[str, Any]] = []
        items: list[dict[str, Any]] = []
        has_unranged_text = False
        for entry in parsed:
            timestamp = normalize_timestamp_range(entry.start, entry.end, scale=1000, allow_zero=True)
            entry_text = str(entry.text or "")
            if not entry_text.strip():
                continue
            if timestamp is None:
                # A valid later segment cannot justify silently dropping this
                # text.  Clear all segment precision below so the caller can
                # preserve the complete transcript as one whole-media cue.
                has_unranged_text = True
                continue
            start, end = timestamp
            parsed_debug.append({
                "start": start,
                "end": end,
                "text": entry_text,
                "speaker": getattr(entry, "speaker", None),
            })
            # MOSS exposes one start/end pair per diarized segment.  It does
            # not expose word/character boundaries, so an item here would be
            # misleading and would make the shared splitter count characters
            # as words. Keep the segment timing and leave items absent.
            segment = _segment(entry_text, start, end, [], entry.speaker)
            segment.pop("items", None)
            segments.append(segment)
        if has_unranged_text:
            segments = []
        if not segments and result.get("text") and on_event:
            on_event("[local] 警告：MOSS 返回的文本未解析出有效时间戳")
        for previous, current in zip(segments, segments[1:]):
            if current["start"] - previous["end"] > 10_000 and on_event:
                on_event(f"[local] 警告：检测到超过 10 秒的无字幕空档（{previous['end']}–{current['start']}ms）")
        text = str(result.get("text") or "")
        language_value, language_source = resolve_language(
            result.get("language"),
            None,
            text,
        )
        split_mode = split_mode_for_text(text, language_value)
        if self.debug_writer:
            self.debug_writer(
                "moss-raw",
                {"result": raw_result, "parsedSegments": parsed_debug},
            )
        return LocalTranscription(
            text,
            language_value,
            items,
            segments,
            self.model,
            language_source,
            split_mode,
            "segment",
        )


class FireRedAsrEngine:
    """sherpa-onnx FireRedASR2-CTC adapter.

    FireRed is intentionally kept separate from the Qwen/FunASR Torch path:
    the int8 CTC model runs on CPU, returns token timestamps, and can therefore
    also serve as a light-weight known-text aligner. Long input is split into
    at most 75-second WAV spans before decoding, then shifted back to the
    original timeline.
    """

    def __init__(
        self,
        model: str = FIRERED_DEFAULT_MODEL,
        *,
        model_path: str | Path | None = None,
        device: str = "auto",
        model_cache_root: str | Path | None = None,
        use_punc: bool = True,
        debug_writer: Callable[[str, object], object] | None = None,
    ) -> None:
        self.model = model
        self.model_path = str(model_path) if model_path else ""
        self.requested_device = str(device or "auto")
        # FireRed's sherpa-onnx int8 model is CPU-only.  The Launcher keeps a
        # shared device preference, so switching from a CUDA model must not
        # make FireRed fail before inference starts.
        self.device = "cpu"
        self.model_cache_root = str(model_cache_root) if model_cache_root else None
        self.use_punc = bool(use_punc)
        self.debug_writer = debug_writer
        self._backend: Any = None

    def _load(self, on_event: ProgressCallback | None = None) -> Any:
        if self._backend is not None:
            return self._backend
        try:
            from maw.timestamp_alignment import FireRedCtcBackend
        except ImportError as error:
            raise _missing_dependency("sherpa-onnx") from error
        if on_event:
            if self.requested_device.strip().casefold() not in {"", "auto", "cpu"}:
                on_event(
                    f"[local] FireRedASR2-CTC 不支持 {self.requested_device}，已回退到 CPU"
                )
            on_event(f"[local] loading FireRedASR2-CTC: {self.model}")
        self._backend = FireRedCtcBackend(
            model_path=self.model_path,
            model_cache_root=self.model_cache_root,
        )
        # Trigger the lazy recognizer load now so Launcher model preparation
        # and a real inference fail at the same boundary.
        self._backend._load()
        if on_event:
            on_event("[local] FireRedASR2-CTC loaded")
        return self._backend

    def _decode_one(
        self,
        backend: Any,
        audio_path: Path,
        *,
        language: str | None,
        on_event: ProgressCallback | None,
        debug_records: list[dict[str, object]] | None = None,
        chunk_index: int = 0,
        offset_ms: int = 0,
    ) -> LocalTranscription:
        if on_event:
            on_event(f"[local] FireRedASR2-CTC 正在识别：{audio_path.name}")
        decoded = backend.decode(audio_path)
        from maw.timestamp_alignment import firered_tokens_to_items

        decoded_text = decoded.text.strip()
        debug_record: dict[str, object] = {
            "chunkIndex": chunk_index,
            "offsetMs": offset_ms,
            "durationMs": int(decoded.duration_ms),
            "rawText": str(decoded.text or ""),
            "tokens": list(decoded.tokens),
            "timestamps": list(decoded.timestamps),
        }
        if debug_records is not None:
            debug_records.append(debug_record)
            if self.debug_writer:
                self.debug_writer("firered-ctc", {"chunks": debug_records})
        if not decoded_text:
            language_value, language_source = resolve_language(None, language, "")
            return LocalTranscription(
                "",
                language_value,
                [],
                [],
                self.model,
                language_source,
                split_mode_for_text("", language_value),
                "unknown",
                True,
            )
        items = firered_tokens_to_items(
            decoded_text,
            decoded.tokens,
            decoded.timestamps,
            decoded.duration_ms,
            decoded_text=decoded.text,
        )
        if not items:
            language_value, language_source = resolve_language(None, language, "")
            return LocalTranscription(
                "",
                language_value,
                [],
                [],
                self.model,
                language_source,
                split_mode_for_text("", language_value),
                "unknown",
                True,
            )
        timed_items = [_item(item.text, item.start, item.end) for item in items]
        debug_record["items"] = timed_items
        if self.debug_writer and debug_records is not None:
            self.debug_writer("firered-ctc", {"chunks": debug_records})
        if not self.use_punc:
            if on_event:
                on_event("[local] FireRedASR2-CTC 未使用 ct-punc，保留原始字词时间码")
            text = "".join(str(item.get("text") or "") for item in timed_items).strip()
            language_value, language_source = resolve_language(None, language, text)
            split_mode = split_mode_for_text(text, language_value)
            return LocalTranscription(
                text,
                language_value,
                timed_items,
                [],
                self.model,
                language_source,
                split_mode,
                timestamp_granularity_for_items(
                    timed_items,
                    split_mode,
                    explicit_items=bool(timed_items),
                    has_segments=False,
                ),
                False,
            )
        if on_event:
            on_event("[local] FunASR ct-punc 正在按字词时间码生成标点和分句")
        try:
            punctuated_segments = punctuate_timed_tokens(
                timed_items,
                model_cache_root=self.model_cache_root,
                device=self.device,
                on_event=on_event,
            )
        except (PunctuationError, RuntimeError, OSError, ValueError) as error:
            raise LocalAsrError(
                f"FunASR ct-punc 自动标点失败，未生成 FireRedASR2 结果：{error}"
            ) from error
        punctuated_items = [
            item
            for segment in punctuated_segments
            for item in segment.get("items") or []
        ]
        debug_record["punctuated"] = {
            "text": "".join(str(item.get("text") or "") for item in punctuated_items).strip(),
            "items": punctuated_items,
            "segments": punctuated_segments,
        }
        text = "".join(str(item.get("text") or "") for item in punctuated_items).strip()
        if not text or not punctuated_segments:
            raise LocalAsrError("FunASR ct-punc 未生成可用的带标点分句，未生成 FireRedASR2 结果。")
        language_value, language_source = resolve_language(None, language, text)
        split_mode = split_mode_for_text(text, language_value)
        return LocalTranscription(
            text,
            language_value,
            punctuated_items,
            [],  # ct-punc supplies marks; MAW owns the final subtitle boundaries.
            self.model,
            language_source,
            split_mode,
            timestamp_granularity_for_items(
                punctuated_items,
                split_mode,
                explicit_items=bool(punctuated_items),
                has_segments=bool(punctuated_segments),
            ),
            self.use_punc,
        )

    def transcribe(
        self,
        audio_path: Path,
        *,
        language: str | None = None,
        batch_size_s: int = 300,
        hotwords: Sequence[str] = (),
        on_event: ProgressCallback | None = None,
        ffmpeg_path: str | Path | None = None,
        ffprobe_path: str | Path | None = None,
    ) -> LocalTranscription:
        if hotwords and on_event:
            on_event("[local] FireRedASR2-CTC 不接受热词参数，已忽略热词")
        if batch_size_s <= 0:
            raise ValueError("batch_size_s must be greater than 0")
        backend = self._load(on_event)
        duration_s = _media_duration_seconds(str(audio_path), ffprobe_path)
        debug_records: list[dict[str, object]] | None = [] if self.debug_writer else None
        chunk_seconds = min(max(int(batch_size_s), 1), 75)
        if not math.isfinite(duration_s) or duration_s <= chunk_seconds:
            result = self._decode_one(
                backend,
                audio_path,
                language=language,
                on_event=on_event,
                debug_records=debug_records,
            )
            if self.debug_writer and debug_records is not None:
                self.debug_writer("firered-ctc", {"chunks": debug_records})
                punctuated = [record for record in debug_records if "punctuated" in record]
                if punctuated:
                    self.debug_writer("firered-punctuated", {"chunks": punctuated})
            return result

        chunk_count = math.ceil(duration_s / chunk_seconds)
        if on_event:
            on_event(
                f"[local] FireRed 长音频 {duration_s:.1f}s，将分为 {chunk_count} 段识别"
                f"（每段不超过 {chunk_seconds}s）"
            )
        results: list[LocalTranscription] = []
        with tempfile.TemporaryDirectory(prefix="maw-firered-chunks-") as temp_dir:
            for index in range(chunk_count):
                start_s = index * chunk_seconds
                current_duration = min(chunk_seconds, duration_s - start_s)
                if current_duration <= 0:
                    break
                chunk_path = Path(temp_dir) / f"chunk-{index:04d}.wav"
                QwenAsrEngine._extract_chunk(
                    audio_path,
                    chunk_path,
                    start_s=start_s,
                    duration_s=current_duration,
                    ffmpeg_path=ffmpeg_path,
                )
                current = self._decode_one(
                    backend,
                    chunk_path,
                    language=language,
                    on_event=on_event,
                    debug_records=debug_records,
                    chunk_index=index,
                    offset_ms=int(round(start_s * 1000)),
                )
                results.append(
                    QwenAsrEngine._shift_chunk_result(
                        current,
                        int(round(start_s * 1000)),
                        add_leading_space=bool(index and split_mode_for_text(current.text, language) == "word"),
                    )
                )
        texts = [result.text.strip() for result in results if result.text.strip()]
        sample = texts[0] if texts else ""
        uses_spaces = split_mode_for_text(sample, language) == "word"
        text = (" ".join(texts) if uses_spaces else "".join(texts)).strip()
        merged_items = [item for result in results for item in result.items]
        merged_segments = [segment for result in results for segment in result.segments]
        language_value = normalize_language_code(language) or next(
            (result.language for result in results if result.language),
            "",
        )
        split_mode = split_mode_for_text(text, language_value)
        result = LocalTranscription(
            text,
            language_value,
            merged_items,
            merged_segments,
            self.model,
            "hint" if language else "detected",
            split_mode,
            timestamp_granularity_for_items(
                merged_items,
                split_mode,
                explicit_items=bool(merged_items) and all(result.items for result in results),
                has_segments=bool(merged_segments),
            ),
            self.use_punc,
        )
        if self.debug_writer and debug_records is not None:
            self.debug_writer("firered-ctc", {"chunks": debug_records})
            punctuated = [record for record in debug_records if "punctuated" in record]
            if punctuated:
                self.debug_writer("firered-punctuated", {"chunks": punctuated})
        return result


# CTranslate2 用 LoadLibrary/dlopen 惰性装载 CUDA 运行库，装载失败统一抛
# 「Library <name> is not found or cannot be loaded」；未装载完成就调用对应
# 函数时抛「cuBLAS/cuDNN is not loaded」。只把这些文案识别为「缺运行库」，
# 显存不足、模型损坏等其他 CUDA RuntimeError 不属于此类，不触发 CPU 回退。
_CUDA_LIBRARY_LOAD_FAILURE = re.compile(
    r"library\s+\S*(?:cublas|cudnn|cuda)\S*\s+is not found or cannot be loaded",
    re.IGNORECASE,
)
_CUDA_STUB_NOT_LOADED = re.compile(
    r"cu(?:blas|dnn) is not loaded",
    re.IGNORECASE,
)


def _is_missing_cuda_runtime_error(error: BaseException) -> bool:
    """识别 CTranslate2 无法装载 CUDA/cuBLAS/cuDNN 运行库的错误。"""
    text = str(error)
    return bool(
        _CUDA_LIBRARY_LOAD_FAILURE.search(text) or _CUDA_STUB_NOT_LOADED.search(text)
    )


# 缺 CUDA 运行库时的可操作指引：改选 CPU，或安装与 CTranslate2 版本匹配的
# CUDA 12 cuBLAS / cuDNN 9 并确保 DLL 及传递依赖可被进程搜索到。不说缺整个
# CUDA Toolkit，也不建议改名单个 DLL 或整体重装环境。
_CUDA_RUNTIME_LIBRARY_GUIDANCE = (
    "Faster-Whisper（CTranslate2）无法加载与自身匹配的 CUDA 12 cuBLAS 或 "
    "CUDA 12 对应的 cuDNN 9 运行库。可把设备明确设为 CPU 继续转写；如需 GPU，"
    "请安装与 CTranslate2 版本匹配的运行库，并确保其 DLL 及传递依赖位于进程"
    "搜索路径（不要把 CUDA 13 的库改名使用，也不要从不可信来源下载单个 DLL）。"
)

_WHISPER_CPU_FALLBACK_EVENT = (
    "[local] faster-whisper CUDA 运行库缺失或无法加载，自动回退到 CPU"
    "（速度可能变慢；如需 GPU，请安装与 CTranslate2 匹配的 CUDA 12 cuBLAS "
    "与 cuDNN 9 运行库）"
)


class WhisperEngine:
    """Lazy faster-whisper (CTranslate2) adapter.

    faster-whisper 自带 Silero VAD、30 秒滑窗与 word-level timestamps，
    长音频由上游内部处理，不需要 MAW 的 FFmpeg 分块。词级时间戳以
    浮点秒返回，统一归一化为 MAW 要求的整数毫秒 items；句段拆分交给
    共享的 ``split_segments_auto``（与 Qwen Forced Aligner 路径一致）。
    """

    def __init__(
        self,
        model: str = WHISPER_DEFAULT_MODEL,
        *,
        model_path: str | Path | None = None,
        device: str = "auto",
        debug_writer: Callable[[str, object], object] | None = None,
    ) -> None:
        self.model = model
        self.model_path = str(model_path) if model_path else model
        self.device = device
        self.debug_writer = debug_writer
        self._runtime: Any = None
        # 实际构造 runtime 的设备（不是请求设备）：auto 的 Torch CUDA 可用
        # 不代表 CTranslate2 的 CUDA 运行库可装载，恢复决策以实际设备为准。
        self._runtime_device: str | None = None
        self._model_source: str | Path | None = None

    def _loading_event(self, device: str) -> str:
        compute_type = "float16" if device == "cuda" else "int8"
        return (
            f"[local] loading faster-whisper: {self.model_path}"
            f" ({device}, compute_type={compute_type})"
        )

    def _model_kwargs(self, device: str) -> dict[str, Any]:
        """构造 WhisperModel 参数；CUDA 用 float16，其余设备用 int8。"""
        kwargs: dict[str, Any] = {
            "device": device,
            "compute_type": "float16" if device == "cuda" else "int8",
        }
        # 仅当按模型 ID（HF Hub）加载时才应用统一的模型缓存目录；显式本地
        # 目录是已转换好的 CTranslate2 工程，不涉及下载。faster-whisper 的
        # download_root 是显式参数，会覆盖 HF_HUB_CACHE 环境变量，因此必须
        # 自己对齐 model_cache_environment 的 hub 约定（<缓存根>/huggingface/
        # hub）——直接用 MAW_MODEL_CACHE_ROOT 裸根会把 models--* 仓库下载
        # 到缓存根本体，导致统一的缓存发现看不到它。
        hub_cache = (
            os.environ.get("HF_HUB_CACHE", "").strip()
            or os.environ.get("HUGGINGFACE_HUB_CACHE", "").strip()
        )
        if not hub_cache:
            cache_root = os.environ.get("MAW_MODEL_CACHE_ROOT", "").strip()
            if cache_root:
                hub_cache = str(Path(cache_root) / "huggingface" / "hub")
        if hub_cache and not Path(str(self._model_source)).is_dir():
            kwargs["download_root"] = hub_cache
        return kwargs

    def _construct_runtime(self, whisper_model: Any, device: str) -> Any:
        """按指定设备构造 WhisperModel，并记录当前 runtime 的实际设备。"""
        runtime = whisper_model(self._model_source, **self._model_kwargs(device))
        self._runtime_device = device
        return runtime

    def _load(self, on_event: ProgressCallback | None = None) -> Any:
        if self._runtime is not None:
            return self._runtime
        try:
            from faster_whisper import WhisperModel  # type: ignore[import-not-found]
        except ImportError as error:
            raise _missing_dependency("faster-whisper", cause=error) from error

        resolved_device = resolve_device(self.device)
        if on_event:
            on_event(self._loading_event(resolved_device))
        # 仓库 ID 先解析为本地快照（HF 失败回退 ModelScope）；短别名
        # （large-v3 等）与显式目录原样透传，由上游加载器处理。
        self._model_source = resolve_engine_model_source(self.model_path, emit=on_event)
        requested_device = self.device.strip().lower()
        try:
            self._runtime = self._construct_runtime(WhisperModel, resolved_device)
        except RuntimeError as error:
            missing_library = (
                resolved_device == "cuda" and _is_missing_cuda_runtime_error(error)
            )
            if requested_device == "auto" and missing_library:
                # ``auto`` 只验证了 Torch 的 CUDA，而 CTranslate2 还需要自己的
                # CUDA 12/cuDNN 9 运行库；确认缺库时回退 CPU。显存不足、模型
                # 损坏等其他 CUDA 错误不在此列，避免掩盖真实问题。
                if on_event:
                    on_event(_WHISPER_CPU_FALLBACK_EVENT)
                    on_event(self._loading_event("cpu"))
                try:
                    self._runtime = self._construct_runtime(WhisperModel, "cpu")
                except Exception as fallback_error:  # noqa: BLE001 - 保留双错误
                    raise LocalAsrError(
                        "faster-whisper 模型加载失败；CUDA 错误："
                        f"{error}；自动回退 CPU 也失败：{fallback_error}。"
                        + _CUDA_RUNTIME_LIBRARY_GUIDANCE
                    ) from fallback_error
            elif missing_library:
                # 显式选择 ``cuda`` 时不静默降级：保留原错误并给出可操作指引。
                raise LocalAsrError(
                    "faster-whisper 模型加载失败："
                    + _CUDA_RUNTIME_LIBRARY_GUIDANCE
                    + f"原始错误：{error}"
                ) from error
            else:
                raise LocalAsrError(f"faster-whisper 模型加载失败: {error}") from error
        except (TypeError, ValueError) as error:
            raise LocalAsrError(f"faster-whisper 模型加载失败: {error}") from error
        if on_event:
            on_event("[local] faster-whisper loaded")
        return self._runtime

    def transcribe(
        self,
        audio_path: Path,
        *,
        language: str | None = None,
        batch_size_s: int = 300,
        hotwords: Sequence[str] = (),
        on_event: ProgressCallback | None = None,
        ffmpeg_path: str | Path | None = None,
        ffprobe_path: str | Path | None = None,
    ) -> LocalTranscription:
        del batch_size_s  # 上游自行处理长音频，MAW 无需再分块
        runtime = self._load(on_event)
        try:
            return self._run_transcription(
                runtime,
                audio_path,
                language=language,
                hotwords=hotwords,
                on_event=on_event,
            )
        except RuntimeError as error:
            # ``transcribe()`` 调用与生成器迭代都可能首次触发 CUDA 运行库装载
            # （语言检测也可能在调用期用 GPU），模型 loaded 不代表推理依赖可用。
            # 只有当前 runtime 确实运行在 CUDA 上且错误确认为缺库时才恢复，
            # 其余错误原样抛出。
            is_cuda_runtime = self._runtime_device == "cuda"
            if not is_cuda_runtime or not _is_missing_cuda_runtime_error(error):
                raise
            if self.device.strip().lower() != "auto":
                raise LocalAsrError(
                    "faster-whisper 转写失败：" + _CUDA_RUNTIME_LIBRARY_GUIDANCE + f"原始错误：{error}"
                ) from error
            cuda_error = str(error)

        # Leave the exception handler before allocating the CPU model: the
        # traceback retains the failed decoding frame, including partial output.
        self._runtime = None
        self._runtime_device = None
        del runtime
        return self._recover_from_cuda_library_error(
            cuda_error, audio_path, language=language, hotwords=hotwords, on_event=on_event,
        )

    def _recover_from_cuda_library_error(
        self,
        error: str,
        audio_path: Path,
        *,
        language: str | None,
        hotwords: Sequence[str],
        on_event: ProgressCallback | None,
    ) -> LocalTranscription:
        """Retry automatic transcription once on CPU after releasing the failed CUDA runtime."""
        if on_event:
            on_event(_WHISPER_CPU_FALLBACK_EVENT)
        try:
            from faster_whisper import WhisperModel  # type: ignore[import-not-found]
            if on_event:
                on_event(self._loading_event("cpu"))
            self._runtime = self._construct_runtime(WhisperModel, "cpu")
        except Exception as fallback_error:  # noqa: BLE001 - 保留双错误
            raise LocalAsrError(
                "faster-whisper 自动回退 CPU 失败。CUDA 错误："
                f"{error}；CPU 错误：{fallback_error}。"
                + _CUDA_RUNTIME_LIBRARY_GUIDANCE
            ) from fallback_error
        if on_event:
            on_event("[local] faster-whisper loaded")
        try:
            return self._run_transcription(
                self._runtime,
                audio_path,
                language=language,
                hotwords=hotwords,
                on_event=on_event,
            )
        except Exception as cpu_error:  # noqa: BLE001 - 保留双错误
            raise LocalAsrError(
                "faster-whisper 自动回退 CPU 后转写仍失败。CUDA 错误："
                f"{error}；CPU 错误：{cpu_error}。" + _CUDA_RUNTIME_LIBRARY_GUIDANCE
            ) from cpu_error

    def _run_transcription(
        self,
        runtime: Any,
        audio_path: Path,
        *,
        language: str | None,
        hotwords: Sequence[str],
        on_event: ProgressCallback | None,
    ) -> LocalTranscription:
        if on_event:
            on_event(f"[local] transcribing: {audio_path.name}")
        kwargs: dict[str, Any] = {
            "word_timestamps": True,
            "vad_filter": True,
            # 关闭跨段上下文：长音频中一句幻觉会被后续段落持续放大。
            "condition_on_previous_text": False,
            "vad_parameters": {
                "min_silence_duration_ms": WHISPER_DEFAULT_VAD_MIN_SILENCE_MS,
            },
        }
        if language:
            kwargs["language"] = language
        if hotwords:
            kwargs["hotwords"] = " ".join(hotwords)

        raw_segments, info = runtime.transcribe(str(audio_path), **kwargs)
        raw_language = _read_field(info, "language")
        language_value = normalize_language_code(raw_language) or normalize_language_code(language)
        uses_spaces: bool | None = (
            split_mode_for_text("", language_value) == "word"
            if language_value
            else None
        )
        items: list[dict[str, Any]] = []
        texts: list[str] = []
        engine_segments: list[dict[str, Any]] = []
        debug_segments: list[dict[str, object]] = []
        has_fallback_segment = False
        has_unranged_fallback = False
        # ``transcribe`` 返回生成器，迭代到 segment 时才真正执行推理。
        for segment in raw_segments:
            text_value = _as_text(_read_field(segment, "text")).strip()
            words = _read_field(segment, "words") or []
            words = (
                list(words)
                if isinstance(words, Iterable)
                and not isinstance(words, (str, bytes, Mapping))
                else []
            )
            debug_segments.append({
                "text": _read_field(segment, "text"),
                "start": _read_field(segment, "start"),
                "end": _read_field(segment, "end"),
                "words": words,
                "speaker": _read_field(segment, "speaker"),
            })
            if not text_value:
                # faster-whisper normally repeats the segment text, but some
                # compatible wrappers expose only the word entries. Preserve
                # that recognition text instead of returning timed items with
                # an empty top-level transcript.
                text_value = "".join(
                    _as_text(_read_field(word, "word")) for word in words
                ).strip()
            if uses_spaces is None:
                mode_text = text_value or "".join(
                    _as_text(_read_field(word, "word")) for word in words
                )
                uses_spaces = split_mode_for_text(mode_text, language_value) == "word"
            word_entries = [
                word for word in words
                if _as_text(_read_field(word, "word")).strip()
            ]
            valid_segment_range = normalize_timestamp_range(
                _read_field(segment, "start"),
                _read_field(segment, "end"),
                scale=1000,
                allow_zero=True,
            )
            segment_items: list[dict[str, Any]] = []
            invalid_word_timestamp = False
            for word in words:
                word_text = _as_text(_read_field(word, "word"))
                if not word_text.strip():
                    continue
                timestamp_range = normalize_timestamp_range(
                    _read_field(word, "start"),
                    _read_field(word, "end"),
                    scale=1000,
                    allow_zero=True,
                )
                if timestamp_range is None:
                    invalid_word_timestamp = True
                    continue
                start, end = timestamp_range
                if uses_spaces and (items or segment_items) and not word_text.startswith(" "):
                    word_text = f" {word_text}"
                item = _item(word_text, start, end)
                segment_items.append(item)
            segment_item_range = (
                min(item["start"] for item in segment_items),
                max(item["end"] for item in segment_items),
            ) if segment_items else None
            if (
                segment_items
                and not invalid_word_timestamp
                and text_value
                and not timestamp_items_cover_text(text_value, segment_items)
            ):
                invalid_word_timestamp = True
            # A segment with missing or partially unusable word timestamps is
            # a sentence-level fallback. Do not label the whole response as
            # word-granular just because the raw ``words`` field was present.
            if invalid_word_timestamp:
                fallback_item_range = segment_item_range
                segment_items = []
            else:
                fallback_item_range = None
            if text_value and (not word_entries or invalid_word_timestamp):
                has_fallback_segment = True
            if segment_item_range is not None:
                if valid_segment_range is None:
                    valid_segment_range = segment_item_range
                else:
                    valid_segment_range = (
                        min(valid_segment_range[0], segment_item_range[0]),
                        max(valid_segment_range[1], segment_item_range[1]),
                    )
            if segment_items and not invalid_word_timestamp:
                items.extend(segment_items)
            if invalid_word_timestamp and valid_segment_range is None:
                valid_segment_range = fallback_item_range
            if text_value and valid_segment_range is not None:
                engine_segment = {
                    "start": valid_segment_range[0],
                    "end": valid_segment_range[1],
                    "text": text_value,
                }
                if segment_items and not invalid_word_timestamp:
                    engine_segment["items"] = [dict(item) for item in segment_items]
                engine_segments.append(engine_segment)
            elif text_value and (not word_entries or invalid_word_timestamp):
                has_unranged_fallback = True
            if text_value:
                texts.append(text_value.strip())
        if on_event:
            on_event(f"[local] detected language: {language_value or 'unknown'}")
        raw_text = "".join(texts)
        language_value, language_source = resolve_language(raw_language, language, raw_text)
        split_mode = split_mode_for_text(raw_text, language_value)
        # If the engine did not return language metadata, preserve natural
        # spaces for Latin-script text while keeping CJK text continuous.
        text = (" ".join(texts) if split_mode == "word" else raw_text).strip()
        segments = [] if has_unranged_fallback else engine_segments if has_fallback_segment else []
        if has_unranged_fallback:
            items = []
        if self.debug_writer:
            self.debug_writer(
                "whisper-raw",
                {
                    "info": debug_json_value(info),
                    "segments": debug_json_value(debug_segments),
                },
            )
        return LocalTranscription(
            text,
            language_value,
            items,
            segments,
            self.model,
            language_source,
            split_mode,
            timestamp_granularity_for_items(
                items,
                split_mode,
                explicit_items=bool(items) and not has_fallback_segment,
                has_segments=bool(segments) or bool(text),
            ),
        )


def create_local_engine(
    engine: str,
    *,
    model: str | None = None,
    model_path: str | Path | None = None,
    device: str = "auto",
    model_cache_root: str | Path | None = None,
    forced_aligner: str | Path | None = None,
    vad_model: str | None = None,
    punc_model: str | None = None,
    speaker_model: str | None = None,
    trust_remote_code: bool = False,
    rich_postprocess: bool = False,
    use_punc: bool = True,
    debug_writer: Callable[[str, object], object] | None = None,
) -> LocalAsrEngine:
    normalized = engine.strip().lower()
    if normalized in {"qwen", "qwen-asr", "qwen3-asr"}:
        return QwenAsrEngine(
            model or QWEN_DEFAULT_MODEL,
            model_path=model_path,
            device=device,
            forced_aligner=forced_aligner or QWEN_DEFAULT_FORCED_ALIGNER,
            debug_writer=debug_writer,
        )
    if normalized in {"funasr", "fun-asr"}:
        return FunAsrEngine(
            model or FUNASR_DEFAULT_MODEL,
            model_path=model_path,
            device=device,
            vad_model=vad_model,
            punc_model=punc_model,
            speaker_model=speaker_model,
            trust_remote_code=trust_remote_code,
            rich_postprocess=rich_postprocess,
            debug_writer=debug_writer,
        )
    if normalized == "moss":
        return MossDiarizeEngine(
            model or MOSS_DEFAULT_MODEL,
            model_path=model_path,
            device=device,
            debug_writer=debug_writer,
        )
    if normalized in {"firered", "fire-red", "firered-asr2-ctc"}:
        return FireRedAsrEngine(
            model or FIRERED_DEFAULT_MODEL,
            model_path=model_path,
            device=device,
            model_cache_root=model_cache_root,
            use_punc=use_punc,
            debug_writer=debug_writer,
        )
    if normalized == "whisper":
        return WhisperEngine(
            model or WHISPER_DEFAULT_MODEL,
            model_path=model_path,
            device=device,
            debug_writer=debug_writer,
        )
    raise ValueError("engine must be one of: qwen-asr, funasr, moss, firered, whisper")


_LOCAL_TAIL_PUNCT = "，。；,.;"


def _char_weight_weights(text: str) -> list[float]:
    """Estimate relative speaking duration per character (CJK heavier than latin)."""
    return [
        1.0 if is_cjk_char(char) or char.isdigit() else 0.5
        for char in text
    ]


def _expand_coarse_item(item: Mapping[str, Any]) -> list[dict[str, Any]]:
    """Split one sentence-span item into per-character items with estimated times.

    Some local adapters return one coarse item covering a whole sentence with a
    single start/end pair.  MAW's splitter can only regroup items, so a coarse
    item is expanded into character units whose timings are interpolated from
    the enclosing span; the last character always ends exactly at the original
    ``end`` so neighbouring segments keep their real boundaries. Segment-only
    adapters such as MOSS do not call this helper.
    """
    text = str(item.get("text") or "")
    start = int(item.get("start") or 0)
    end = int(item.get("end") or 0)
    if not text or end <= start:
        return [dict(item)]
    weights = _char_weight_weights(text)
    total_weight = sum(weights) or float(len(weights))
    span = end - start
    if span < len(text):
        # There is not enough integer-millisecond space for one positive
        # range per character.  Keeping the coarse item preserves the valid
        # enclosing range; forcing ``cursor + 1`` would make later items end
        # before they start and lose the original boundary.
        return [dict(item)]
    expanded: list[dict[str, Any]] = []
    consumed = 0.0
    cursor = start
    for index, (char, weight) in enumerate(zip(text, weights)):
        consumed += weight
        if index == len(text) - 1:
            char_end = end
        else:
            char_end = start + int(round(span * consumed / total_weight))
            if char_end <= cursor:
                char_end = cursor + 1
        expanded.append(_item(char, cursor, char_end, item.get("speaker")))
        cursor = char_end
    return expanded


def _segment_speaker(engine_segment: Mapping[str, Any]) -> str | None:
    value = engine_segment.get("speaker")
    if value is not None:
        speaker_value = _speaker(value)
        if speaker_value is not None:
            return speaker_value
    for nested_item in engine_segment.get("items") or []:
        found = _speaker(nested_item.get("speaker")) if isinstance(nested_item, Mapping) else None
        if found is not None:
            return found
    return None


def _resplit_engine_segment(
    engine_segment: Mapping[str, Any],
    *,
    max_len: int,
    min_len: int,
    gap_split_ms: int,
    max_words: int,
    min_words: int,
    split_mode: str | None = None,
) -> list[dict[str, Any]]:
    """Re-group one engine-provided segment through MAW's shared splitter.

    Only cues exceeding the configured character/word limit are rebuilt; well
    behaved engine cues pass through untouched so real word timestamps keep
    dominating whenever they exist.  Items lacking usable sub-granularity are
    expanded via ``_expand_coarse_item`` first in continuous mode.
    """
    text = str(engine_segment.get("text") or "")
    source_items = [
        item for item in engine_segment.get("items") or []
        if isinstance(item, Mapping) and item.get("text")
    ]
    if split_mode == "word":
        needs_split = len(source_items) > max_words
    else:
        needs_split = body_character_count(text) > max_len
    if not needs_split:
        return [dict(engine_segment)]
    unit_items: list[dict[str, Any]] = []
    for nested_item in source_items:
        if split_mode != "word" and body_character_count(str(nested_item.get("text") or "")) > max_len:
            unit_items.extend(_expand_coarse_item(nested_item))
        else:
            unit_items.append(dict(nested_item))
    if not unit_items:
        return [dict(engine_segment)]
    rebuilt = split_segments_auto(
        unit_items,
        max_len=max_len,
        min_len=min_len,
        gap_split_ms=gap_split_ms,
        max_words=max_words,
        min_words=min_words,
        split_mode=split_mode,
    )
    if not rebuilt:
        return [dict(engine_segment)]
    speaker = _segment_speaker(engine_segment)
    if speaker is not None:
        for rebuilt_segment in rebuilt:
            rebuilt_segment.setdefault("speaker", speaker)
    return rebuilt


def _strip_trailing_punct(segments: list[dict[str, Any]], strip_chars: str = _LOCAL_TAIL_PUNCT) -> None:
    """Strip trailing punctuation, mirroring the cloud pipeline.

    ``strip_chars`` comes from the shared 保留符号 settings (symbols kept at
    cue tails are subtracted from the strip candidates); an empty string
    disables stripping entirely.
    """
    if not strip_chars:
        return
    for segment in segments:
        segment["text"] = segment["text"].rstrip(strip_chars)
        segment_items = segment.get("items")
        if segment_items:
            k = len(segment_items) - 1
            while k >= 0:
                segment_items[k]["text"] = segment_items[k]["text"].rstrip(strip_chars)
                if segment_items[k]["text"]:
                    break
                segment_items.pop(k)
                k -= 1


def build_local_segments(
    transcription: LocalTranscription,
    *,
    duration_ms: int,
    max_len: int = 18,
    min_len: int = 5,
    gap_split_ms: int = 500,
    max_words: int = DEFAULT_MAX_WORDS,
    min_words: int = DEFAULT_MIN_WORDS,
    strip_tail_punct: str = _LOCAL_TAIL_PUNCT,
    interpolated_boundary_indices: set[int] | None = None,
) -> list[dict[str, Any]]:
    """Turn adapter output into MAW's integer-millisecond subtitle segments."""
    if transcription.segments:
        segments: list[dict[str, Any]] = []
        if transcription.timestamp_granularity == "segment":
            # Segment-only engines (MOSS, FunASR / Qwen fallbacks) still obey
            # the cue-length settings: re-split overlong cues at punctuation
            # for continuous languages and at word boundaries for Latin text,
            # with interpolated in-segment times, mirroring the cloud
            # coarse-segment path. Pieces carry no items because interpolated
            # times must not pose as word-level precision.
            sources = [dict(source) for source in transcription.segments]
            if any(source["start"] == source["end"] for source in sources):
                # Keep point cues independent when they mark a speaker turn.
                for source in sources:
                    raw_items = source.get("items")
                    if isinstance(raw_items, list):
                        source["items"] = [
                            dict(item) if isinstance(item, dict) else item for item in raw_items
                        ]
                repair_segment_durations(sources)
            segments.extend(
                split_coarse_segments(
                    sources,
                    max_len=max_len,
                    min_len=min_len,
                    gap_split_ms=gap_split_ms,
                    max_words=max_words,
                    min_words=min_words,
                    split_mode=transcription.split_mode or None,
                    interpolated_boundary_indices=interpolated_boundary_indices,
                )
            )
        else:
            for source in transcription.segments:
                segments.extend(
                    _resplit_engine_segment(
                        source,
                        max_len=max_len,
                        min_len=min_len,
                        gap_split_ms=gap_split_ms,
                        max_words=max_words,
                        min_words=min_words,
                        split_mode=transcription.split_mode or None,
                    )
                )
    elif transcription.items:
        segments = split_segments_auto(
            transcription.items,
            max_len=max_len,
            min_len=min_len,
            gap_split_ms=gap_split_ms,
            max_words=max_words,
            min_words=min_words,
            split_mode=transcription.split_mode or None,
        )
    elif transcription.text:
        segments = [{"start": 0, "end": max(duration_ms, 1), "text": transcription.text, "items": []}]
    else:
        return []
    _strip_trailing_punct(
        segments,
        "" if transcription.preserve_punctuation else strip_tail_punct,
    )
    return repair_nonpositive_duration_segments(segments)


@contextmanager
def prepared_audio(
    input_path: Path,
    length_limit_s: float | None = None,
    *,
    on_event: ProgressCallback | None = None,
    ffmpeg_path: str | Path | None = None,
    ffprobe_path: str | Path | None = None,
    audio_track: int = 0,
) -> Iterator[tuple[Path, int]]:
    """Provide a local 16 kHz mono WAV for video, AAC, or limited-length inputs."""
    if not input_path.exists():
        raise FileNotFoundError(f"媒体文件不存在: {input_path}")
    if length_limit_s is not None and length_limit_s <= 0:
        raise ValueError("length limit must be greater than 0")
    if not isinstance(audio_track, int) or isinstance(audio_track, bool) or audio_track < 0:
        raise ValueError("audio_track must be a non-negative integer")
    # Raw AAC duration can be estimated from bitrate. Decode before probing
    # so local chunkers don't stop early when that estimate is too short.
    suffix = input_path.suffix.lower()
    needs_decode = suffix == ".aac" or suffix in VIDEO_EXTENSIONS or length_limit_s is not None
    if not needs_decode and audio_track == 0:
        if on_event:
            on_event("[local-stage] media_probe")
        duration_ms = max(int(round(_media_duration_seconds(str(input_path), ffprobe_path) * 1000)), 1)
        if on_event:
            on_event("[local] 正在准备加载模型……")
        yield input_path, duration_ms
        return

    with tempfile.TemporaryDirectory(prefix="maw-local-") as temp_dir:
        audio_path = Path(temp_dir) / "audio.wav"
        if on_event:
            on_event("[local-stage] media_prepare")
        if needs_decode:
            _extract_audio_for_local(
                str(input_path),
                str(audio_path),
                duration_limit=length_limit_s,
                ffmpeg_path=ffmpeg_path,
                audio_track=audio_track,
            )
        else:
            shutil.copy2(input_path, audio_path)
        if on_event:
            on_event("[local-stage] media_probe")
        duration_s = _media_duration_seconds(str(audio_path), ffprobe_path)
        if length_limit_s is not None:
            duration_s = min(duration_s, length_limit_s)
        if on_event:
            on_event("[local] 正在准备加载模型……")
        yield audio_path, max(int(round(duration_s * 1000)), 1)


def write_local_outputs(
    *,
    input_path: Path,
    cache_media_path: Path | None = None,
    output_srt: Path,
    transcription: LocalTranscription,
    segments: list[dict[str, Any]],
    write_json: bool,
    generate_html: bool,
    with_waveform: bool,
    speaker_colors: bool = False,
    generate_spectral: bool = False,
    ffmpeg_path: str | Path | None = None,
    ffprobe_path: str | Path | None = None,
    audio_track: int = 0,
    default_audio_track: int = 0,
) -> LocalOutputPaths:
    """Write SRT and optional MAW project/portable editor outputs."""
    output_srt.parent.mkdir(parents=True, exist_ok=True)
    output_srt.write_text(generate_srt(segments), encoding="utf-8", newline="\n")
    if not write_json:
        return LocalOutputPaths(output_srt, None, None)

    json_path = output_srt.with_suffix(".mosp")
    language = normalize_language_code(transcription.language)
    split_mode = transcription.split_mode or split_mode_for_text(
        transcription.text,
        language,
    )
    timestamp_granularity = transcription.timestamp_granularity
    if timestamp_granularity == "unknown":
        timestamp_granularity = timestamp_granularity_for_items(
            transcription.items,
            split_mode,
            has_segments=bool(segments),
        )
    project: dict[str, Any] = make_asr_project(
        segments,
        main_fields={
            'language': language,
            'language_source': transcription.language_source,
            'split_mode': split_mode,
            'timestamp_granularity': timestamp_granularity,
            'model': transcription.model,
        },
        project_fields={
            'media': str(input_path),
        },
    )
    if speaker_colors:
        from maw.speaker import apply_project_speaker_colors
        apply_project_speaker_colors(project)
    if with_waveform:
        from maw.media_cache import embed_media_caches

        cache_kwargs: dict[str, object] = {
            "source_media_path": input_path,
            "generate_spectral": generate_spectral,
            "audio_track": audio_track,
            "default_audio_track": default_audio_track,
        }
        if ffmpeg_path is not None:
            cache_kwargs["ffmpeg_bin"] = str(ffmpeg_path)
        project = embed_media_caches(
            project,
            cache_media_path or input_path,
            **cache_kwargs,
        ).project
    print("[输出] 正在写入工程文件...")
    write_mosp(
        json_path,
        project,
        media_path=input_path,
        ffprobe_path=ffprobe_path,
        selected_audio_track=audio_track,
    )

    html_path: Path | None = None
    if should_generate_standalone_editor(generate_html):
        edit_script = Path(__file__).resolve().parents[1] / "edit.py"
        candidate = json_path.with_name(f"{json_path.stem}.edit.html")
        completed = subprocess.run(
            [sys.executable, str(edit_script), str(json_path), "-m", str(input_path)],
            cwd=str(edit_script.parent),
            capture_output=True,
            text=True,
            check=False,
        )
        if completed.returncode == 0 and candidate.exists():
            html_path = candidate
        else:
            detail = (completed.stderr or completed.stdout or "edit.py failed").strip()
            print(f"[html] 警告: 未生成便携编辑器: {detail[:300]}")
    return LocalOutputPaths(output_srt, json_path, html_path)


__all__ = [
    "FIRERED_DEFAULT_MODEL",
    "FUNASR_DEFAULT_MODEL",
    "MOSS_DEFAULT_MODEL",
    "MOSS_DEFAULT_REVISION",
    "MOSS_MAX_NEW_TOKENS",
    "MOSS_MAX_AUDIO_SECONDS",
    "WHISPER_DEFAULT_MODEL",
    "WHISPER_DEFAULT_VAD_MIN_SILENCE_MS",
    "LocalAsrEngine",
    "LocalAsrError",
    "LocalOutputPaths",
    "LocalTranscription",
    "MissingLocalDependency",
    "QWEN_DEFAULT_MODEL",
    "QWEN_DEFAULT_FORCED_ALIGNER",
    "QWEN_DEFAULT_CHUNK_SECONDS",
    "QWEN_MAX_NEW_TOKENS",
    "FunAsrEngine",
    "FireRedAsrEngine",
    "MossDiarizeEngine",
    "QwenAsrEngine",
    "WhisperEngine",
    "build_local_segments",
    "create_local_engine",
    "funasr_output_to_transcription",
    "items_from_timestamps",
    "parse_duration",
    "prepared_audio",
    "resolve_device",
    "write_local_outputs",
]
