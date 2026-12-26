"""Read-only preflight of the resources used by the selected local transcription.

The plan is computed locally before any install. Actions deliberately reuse the
existing runtime/model/aligner entry points, not a second download manager.
"""
from __future__ import annotations

import sys
from collections.abc import Callable, Mapping
from dataclasses import replace
from pathlib import Path

from maw.alignment_models import (
    FIRERED_ASR2_CTC_MODEL_ID, QWEN_FORCED_ALIGNER_MODEL_ID,
    alignment_model_by_id, inspect_alignment_model, normalize_alignment_model_id,
)
from maw.gui_config import ModelConfig
from maw.local_models import (
    _explicit_directory_structure_error, _explicit_model_dir_with_marker,
    _find_ct_punc_model, _find_modelscope_model, _funasr_model_uses_vad,
    firered_components_ready, inspect_local_model,
)
from maw.local_runtime import LocalRuntimeStatus, resolve_model_cache_root
from maw.prepare_recovery import recovery_info
from maw.punctuation import CT_PUNC_MODEL_REF


def vad_path(root: str) -> Path | None:
    for ref in ("iic/speech_fsmn_vad_zh-cn-16k-common-pytorch",
                "damo/speech_fsmn_vad_zh-cn-16k-common-pytorch", "fsmn-vad"):
        path = _find_modelscope_model(ref, root)
        if path and _explicit_model_dir_with_marker("funasr", path):
            return path
    return None


def usable_cached_main(engine: str, path: str) -> bool:
    """Match the existing explicit-folder checks rather than trusting a lone weight file."""
    directory = Path(path)
    return bool(path and _explicit_model_dir_with_marker(engine, directory)
                and not _explicit_directory_structure_error(engine, directory))


def model_prepare_plan(
    model: ModelConfig, values: Mapping[str, object], root: str,
    runtime_for: Callable[[str, str], LocalRuntimeStatus],
) -> dict[str, object]:
    runtime = runtime_for(root, model.engine)
    custom = str(values.get("modelPath") or "").strip()
    alignment_paths = values.get("alignmentModelPaths") or {}
    if not isinstance(alignment_paths, Mapping):
        alignment_paths = {}
    if model.engine == "firered" and not custom:
        custom = str(alignment_paths.get(FIRERED_ASR2_CTC_MODEL_ID) or "").strip()
    cache = str(resolve_model_cache_root(root))
    status = inspect_local_model(model, custom, model_cache_root=root, runtime_status=runtime, alignment_model_paths=alignment_paths)
    # inspect_local_model stops at runtime_missing before examining the files.
    # Inventory existing files separately, without downloading or importing the engine.
    files = status if status.runtime_available else inspect_local_model(
        model, custom, model_cache_root=root, runtime_status=replace(runtime, ready=True), alignment_model_paths=alignment_paths)
    rows: list[dict[str, object]] = []
    steps: list[dict[str, object]] = []

    def row(kind: str, label: str, ready: bool, source: str, path: str,
            action: str, target: str, estimate: str = "", model_path: str = "") -> None:
        rows.append(dict(kind=kind, label=label, ready=ready, source=source,
                         path=path, estimate=estimate if not ready else ""))
        step = dict(action=action, target=target)
        if model_path:
            step["modelPath"] = model_path
        if not ready and step not in steps:
            steps.append(step)

    model_source = {"firered": "FireRed", "funasr": "ModelScope"}.get(model.engine, "Hugging Face / ModelScope")
    runtime_current = status.runtime_source == "current"
    row("runtime", "MOSS" if model.engine == "moss" else "ASR", status.runtime_available,
        "current" if runtime_current else "pip / uv", str(Path(sys.executable).parent) if runtime_current else runtime.path,
        "runtime", model.id)
    invalid = files.status in {"path_invalid", "path_mismatch"}
    main_ready = files.installed or (files.status == "partial" and bool(files.path))
    if model.engine == "firered":
        main_ready, _ = firered_components_ready(model, custom, model_cache_root=root)
    elif main_ready and not custom:
        main_ready = usable_cached_main(model.engine, files.path)
    no_punc = model.engine == "firered" and values.get("fireredPunc") == "none"
    restore_ctc = recovery_info(alignment_model_by_id(FIRERED_ASR2_CTC_MODEL_ID), root, custom) if no_punc else {}
    if restore_ctc:
        main_ready = False
    row("weights", model.model_ref, bool(main_ready and not invalid), "custom" if custom else model_source,
        (files.path if main_ready or custom else "") or cache,
        "alignment" if no_punc else "model", FIRERED_ASR2_CTC_MODEL_ID if no_punc else model.id, model.estimated_size,
        model_path=custom if no_punc else "")

    recovery = recovery_info(model, root, custom) if not no_punc else restore_ctc
    if recovery and not no_punc and {"action": "model", "target": model.id} not in steps:
        steps.append({"action": "model", "target": model.id})
    if model.engine == "firered" and not no_punc:
        punc = _find_ct_punc_model(root)
        row("punctuation", CT_PUNC_MODEL_REF, bool(punc), "ModelScope", str(punc or cache), "model", model.id)
    if model.engine == "funasr" and _funasr_model_uses_vad(model.model_ref):
        vad = vad_path(root)
        row("vad", "FSMN-VAD", bool(vad), "ModelScope", str(vad or cache), "model", model.id)

    requested = normalize_alignment_model_id(str(values.get("alignmentModel") or ""))
    aligners = list(dict.fromkeys(normalize_alignment_model_id(ref) for ref in (*model.required_model_refs, requested) if ref))
    for key in aligners:
        if key == FIRERED_ASR2_CTC_MODEL_ID and model.engine == "firered" and not custom:
            continue
        aligner = alignment_model_by_id(key)
        ar = runtime if model.engine != "moss" else runtime_for(root, "")
        aligner_path = str(alignment_paths.get(key) or "").strip()
        st = inspect_alignment_model(key, aligner_path, model_cache_root=root, runtime_available=True if ar.ready else None)
        if not st.runtime_available and (model.engine == "moss" or status.runtime_available):
            row("runtime", "ASR / " + aligner.label, False, "pip / uv", ar.path, "runtime", "")
        prior = recovery_info(aligner, root, aligner_path)
        if prior:
            recovery = recovery or prior
        if st.status == "path_invalid":
            invalid = True
            files = st
        row("aligner", aligner.label, st.installed and not prior, "custom" if aligner_path else ("Hugging Face / ModelScope" if key == QWEN_FORCED_ALIGNER_MODEL_ID else "FireRed"),
            st.path or cache, "alignment", key, aligner.estimated_size, model_path=aligner_path)
    for step in steps:
        if step["action"] == "runtime":
            needed_runtime = runtime if step["target"] == model.id else runtime_for(root, "")
            if needed_runtime.status not in {"missing", "ready"}:
                step["repair"] = True
    return dict(ok=True, modelId=model.id, cacheRoot=cache, rows=rows, ready=not steps and not invalid,
                blocked=files.detail if invalid else "", recovery=recovery, nextStep=steps[0] if steps and not invalid else None)
