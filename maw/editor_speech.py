"""Temporary ASR on a server-bound audio span. No caller-controlled files or endpoints."""

from dataclasses import replace
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import time

from maw.gui_config import PROVIDERS, effective_config
from maw.gui_platform import popen_process_tree, process_group_kwargs, release_process_tree, terminate_process_tree
from maw.gui_workflow import run_transcription
from maw.postprocess_io import read_project
from maw.project_tracks import get_main_track


def recognition_models(env_path=None):
    preferred = effective_config(env_path).last_model if env_path else None
    return [
        {"providerId": p.id, "modelId": m.id, "label": f"{p.label} · {m.label}", "local": p.kind == "local",
         "hotwords": m.supports_hotwords or m.supports_keywords or (p.id == "soniox" and m.supports_context),
         "note": p.note, "preferred": m.id == preferred}
        for p in PROVIDERS if not p.hidden and p.id != "deepseek"
        for m in p.models if not m.hidden
    ]


def _extract(payload, clip, cancelled):
    executable = payload["ffmpegPath"]
    if not executable:
        raise ValueError("请先在启动器中配置 FFmpeg。")
    start = payload["startMs"]
    command = [executable, "-nostdin", "-v", "error", "-ss", f"{start / 1000:.3f}", "-i", payload["mediaPath"],
               "-t", f"{(payload['endMs'] - start) / 1000:.3f}", "-map", f"0:a:{payload['audioTrack']}",
               "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", str(clip)]
    try:
        process = popen_process_tree(command, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, **process_group_kwargs())
    except OSError:
        raise ValueError("无法启动 FFmpeg，请核对配置。") from None
    try:
        deadline = time.monotonic() + 180
        while process.poll() is None:
            if cancelled() or time.monotonic() >= deadline:
                terminate_process_tree(process)
                raise ValueError("提取音频已取消或超时。")
            try:
                process.wait(timeout=0.1)
            except subprocess.TimeoutExpired:
                continue
        if process.returncode or not clip.is_file() or clip.stat().st_size <= 80:
            raise ValueError("选区内没有可用的音频，请检查音轨和选区。")
    finally:
        release_process_tree(process)


def _shifted(rows, offset, low, high, *, words=False):
    for row in rows:
        if not isinstance(row, dict) or type(row.get("start")) is not int or type(row.get("end")) is not int:
            continue
        start, end = max(offset + row["start"], low), min(offset + row["end"], high)
        if start >= end or not isinstance(row.get("text"), str) or not row["text"].strip():
            continue
        entry = {"text": row["text"], "start": start, "end": end}
        if not words and isinstance(row.get("items"), list):
            items = list(_shifted(row["items"], offset, start, end, words=True))
            if items:
                entry["items"] = items
        yield entry


def run_speech_range(env_path, payload, report, cancel):
    from maw.editor_ai import _CancelProbe
    from maw.gui_web import PreflightError, saved_recognition_request

    start, end = payload.get("startMs"), payload.get("endMs")
    if type(start) is not int or type(end) is not int or not 0 <= start < end <= 2**53 - 1:
        raise ValueError("请选择有效的音频范围。")
    if payload.get("confirmed") is not True:
        raise ValueError("请先确认选区和转写模型。")
    terms = payload.get("hotwords", "")
    if not isinstance(terms, str) or len(terms) > 4096:
        raise ValueError("热词最多 4096 字。")
    check = payload["checkBinding"]
    if not callable(check) or cancel():
        raise ValueError("选区转写已取消。")
    check()
    with TemporaryDirectory(prefix="maw-speech-") as name:
        folder = Path(name).resolve()
        clip = folder / "selection.wav"
        report("extract", 5)
        _extract(payload, clip, cancel)
        check()
        try:
            request = saved_recognition_request(
                payload.get("providerId"), payload.get("modelId"), env_path, media=clip, output=folder / "selection.srt",
                terms=[x.strip() for x in terms.splitlines() if x.strip()])
        except PreflightError as error:
            if error.field in ("apiKey", "model", "provider"):
                raise ValueError("请在启动器中检查所选转写模型和密钥配置。") from None
            raise ValueError("转写配置无效，请核对热词和启动器中的模型设置。") from None
        except Exception:
            raise ValueError("无法读取转写设置，请检查启动器中的配置。") from None
        report("transcribe", 25)
        check()
        try:
            result = run_transcription(replace(request, generate_html=False, generate_spectral=False),
                                       cancel_event=_CancelProbe(cancel), managed_workspace=folder)
            segments = get_main_track(read_project(result.json_path))["segments"]
        except Exception:
            # ASR diagnostics may include private transcripts, paths, URLs or credentials.
            raise ValueError("转写未完成，请检查音频、模型及启动器中的服务配置。") from None
        check()
        rows = list(_shifted(segments, start, start, end))
        if not rows:
            raise ValueError("选区内没有识别到字幕。")
        return {"segments": rows}
