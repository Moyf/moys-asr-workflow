"""Check the current ASR form; never send project media or return provider text."""

from __future__ import annotations

import re
from collections.abc import Mapping

import requests

from maw.asr.qwen import _compute_base_url
from maw.asr_errors import api_key_error_code
from maw.gui_config import QWEN_MODELS


# https://help.aliyun.com/zh/model-studio/error-code-start
_CODES = {
    "invalidapikey": "probe_auth", "invalid_api_key": "probe_auth",
    "workspace.accessdenied": "probe_workspace", "workspacenotfound": "probe_workspace",
    "bailiangateway.workspace.notauthorised": "probe_workspace",
    "model.accessdenied": "probe_model_access", "accessdenied.unpurchased": "probe_inactive",
    "modelnotfound": "probe_model_unavailable", "model_not_found": "probe_model_unavailable",
    "arrearage": "probe_balance", "accountoverdue": "probe_balance",
    "allocationquota.freetieronly": "probe_free_quota",
    "throttling": "probe_throttled", "throttling.ratequota": "probe_throttled",
    "throttling.allocationquota": "probe_quota", "insufficient_quota": "probe_quota",
}


def _failure(status: int, body: dict) -> str:
    denied = False
    for part in (body, body.get("output"), body.get("error"), body.get("data")):
        if not isinstance(part, dict):
            continue
        code = str(part.get("code") or "").casefold()
        if code in _CODES:
            return _CODES[code]
        if code in {"accessdenied", "access_denied"}:
            if "api-key restrictions" in str(part.get("message") or "").casefold():
                return "probe_model_access"
            denied = True
    if denied:
        return "probe_denied"
    return {401: "probe_unauthenticated", 403: "probe_denied", 408: "probe_timeout", 429: "probe_throttled",
            504: "probe_timeout"}.get(status, "probe_service" if status >= 500 else "probe_unexpected")


def check_asr_upload_policy(payload: Mapping[str, object]) -> str:
    """Return only a local error code, never any part of the policy or provider text."""
    if payload.get("providerId") != "qwen":
        return "probe_unsupported"
    model = payload.get("modelId")
    if model not in tuple(item.id for item in QWEN_MODELS):
        return "probe_model_unavailable"
    key = str(payload.get("apiKey") or "").strip()
    if (error := api_key_error_code(key)):
        return error
    region = str(payload.get("region") or "beijing")
    workspace = str(payload.get("workspaceId") or "").strip()
    # A workspace is one DNS label, never an arbitrary hostname, path or URL.
    if (
        region not in {"beijing", "singapore"}
        or (region == "singapore" and not workspace)
        or (workspace and not re.fullmatch(r"[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?", workspace))
    ):
        return "probe_workspace"
    url = _compute_base_url(region, workspace) + "/api/v1/uploads"
    # https://help.aliyun.com/zh/model-studio/get-temporary-file-url
    # This is only step 1 of local-file ASR. Never follow the upload_host or submit a job.
    try:
        response = requests.get(
            url, params={"action": "getPolicy", "model": model},
            headers={"Authorization": f"Bearer {key}"}, timeout=(4, 8), allow_redirects=False,
        )
    except requests.Timeout:
        return "probe_timeout"
    except requests.RequestException:
        return "probe_network"
    try:
        body = response.json()
    except ValueError:
        body = {}
    if not isinstance(body, dict):
        body = {}
    if response.status_code != 200 or body.get("code") not in (None, "", 200, "200") or body.get("error"):
        return _failure(response.status_code, body)
    policy = body.get("data") or body.get("output")
    if not isinstance(policy, dict):
        return "probe_unexpected"
    if policy.get("code") not in (None, "", 200, "200"):
        return _failure(response.status_code, body)
    required = (
        policy.get("policy"), policy.get("signature"),
        policy.get("oss_access_key_id") or policy.get("access_key_id"),
        policy.get("upload_host") or policy.get("host"),
        policy.get("upload_dir") or policy.get("key_prefix") or policy.get("object_prefix"),
    )
    return "" if all(isinstance(value, str) and value.strip() for value in required) else "probe_unexpected"


# No remote response body, header or provider-controlled link crosses the bridge.
_VENDOR_CODES = {
    "organization_balance_exhausted": "probe_balance",
    "organization_monthly_budget_exhausted": "probe_quota", "project_monthly_budget_exhausted": "probe_quota",
    "unauthenticated": "probe_auth", "authentication_error": "probe_auth",
    "permission_denied": "probe_denied", "permission_error": "probe_denied",
    "authorization_error": "probe_model_access", "model_not_found": "probe_model_unavailable",
    "billing_error": "probe_balance", "insufficient_credits": "probe_balance",
    "payment_required": "probe_balance", "insufficient_balance": "probe_balance",
    "insufficient_quota": "probe_quota", "quota_exceeded": "probe_quota",
    "rate_limit_error": "probe_throttled", "rate_limit_exceeded": "probe_throttled",
    "concurrency_limit_exceeded": "probe_throttled", "invalid_api_key": "probe_auth",
    "55000031": "probe_service", "55000000": "probe_service",
}


def _body(response) -> dict:
    try:
        value = response.json()
    except ValueError:
        return {}
    return value if isinstance(value, dict) else {}


def _vendor_error(response, body: dict) -> str:
    for part in (body, body.get("error"), body.get("header")):
        if not isinstance(part, dict):
            continue
        for field in ("code", "error_type", "type"):
            code = _VENDOR_CODES.get(str(part.get(field, "")).lower())
            if code:
                return code
    # Volcengine can return its gateway reason in X-Api-Message.
    if "X-Api-Status-Code" in response.headers:
        message = response.headers.get("X-Api-Message", "").lower()
        for marker, code in (("not granted", "probe_model_access"), ("insufficient balance", "probe_balance"),
                             ("quota exceeded", "probe_quota"), ("invalid api key", "probe_auth")):
            if marker in message:
                return code
        code = _VENDOR_CODES.get(response.headers.get("X-Api-Status-Code", ""))
        if code:
            return code
    return {401: "probe_auth", 402: "probe_balance", 403: "probe_denied",
            404: "probe_endpoint", 408: "probe_timeout", 429: "probe_throttled", 504: "probe_timeout"}.get(
                response.status_code, "probe_service" if response.status_code >= 500 else "probe_unexpected")


def _get_model_access(provider: str, key: str, model: str, base_url: str, confirmed: bool) -> str:
    from urllib.parse import urlsplit
    from maw.asr.openai import normalize_base_url

    options = {"timeout": (4, 8), "allow_redirects": False}
    if provider == "openai":
        try:
            raw = urlsplit(base_url)
            _ = raw.port
            if (not raw.hostname or raw.username is not None or raw.password is not None or raw.query or raw.fragment
                or "\\" in base_url or any(c.isspace() or ord(c) < 32 for c in base_url)
                or not (raw.scheme == "https" or (raw.scheme == "http" and raw.hostname in {"localhost", "127.0.0.1", "::1"}))):
                return "probe_endpoint"
        except ValueError:
            return "probe_endpoint"
        base = normalize_base_url(base_url)
        normalized = urlsplit(base)
        official = (normalized.scheme == "https" and normalized.port in (None, 443))
        # OpenRouter's /models is public and cannot authenticate a key.
        if official and normalized.hostname == "openrouter.ai" and normalized.path == "/api/v1":
            response = requests.get(base + "/key", headers={"Authorization": f"Bearer {key}"}, **options)
            body = _body(response)
            if response.status_code != 200 or body.get("error"):
                return _vendor_error(response, body)
            data = body.get("data")
            return "" if isinstance(data, dict) and isinstance(data.get("label"), str) and data["label"] else "probe_unexpected"
        url = base + "/models"
        if not (official and normalized.hostname == "api.openai.com" and normalized.path == "/v1"):
            # Compatible gateways can expose a public catalog or omit /models. Check
            # the configured transcription route, with informed consent and no user media.
            if not confirmed:
                return "probe_consent"
            response = requests.post(base + "/audio/transcriptions", headers={"Authorization": f"Bearer {key}"},
                                     files={"file": ("maw-test.wav", _sample_wav(), "audio/wav")},
                                     data={"model": model}, **options)
            body = _body(response)
            if response.status_code != 200 or body.get("error"):
                return _vendor_error(response, body)
            return "" if isinstance(body.get("text"), str) else "probe_unexpected"
    else:
        url = {"soniox": "https://api.soniox.com/v1/models", "moss": "https://api.mosi.cn/v1/models"}[provider]
    response = requests.get(url, headers={"Authorization": f"Bearer {key}"}, **options)
    body = _body(response)
    if response.status_code != 200 or body.get("error") or body.get("error_type"):
        return _vendor_error(response, body)
    items = body.get("models" if provider == "soniox" else "data")
    if not isinstance(items, list):
        return "probe_unexpected"
    return "" if any(isinstance(item, dict) and item.get("id") == model for item in items) else "probe_model_unavailable"


def _sample_wav() -> bytes:
    import io
    import wave

    out = io.BytesIO()
    with wave.open(out, "wb") as stream:
        stream.setparams((1, 2, 16000, 0, "NONE", ""))
        stream.writeframes(bytes(32000))  # 1 second of generated silence; never read a file.
    return out.getvalue()


def _doubao_test(key: str, model: str, confirmed: bool) -> str:
    # Volcengine's ASR task API has no documented key-only preflight. Don't
    # interpret an invalid task ID as auth success. Require explicit consent.
    if not confirmed:
        return "probe_consent"
    import base64
    import uuid
    from maw import doubao

    data = doubao.build_submit_payload(base64.b64encode(_sample_wav()).decode("ascii"), audio_format="wav", audio_codec="raw")
    headers = doubao.build_headers(key, model, str(uuid.uuid4()), sequence="-1")
    response = requests.post(doubao.BASE_URL + doubao.SUBMIT_PATH, headers=headers, json=data,
                             timeout=(4, 8), allow_redirects=False)
    return "" if response.status_code == 200 and response.headers.get("X-Api-Status-Code") == doubao.STATUS_OK else _vendor_error(response, _body(response))


def verified_key_updates(payload: Mapping[str, object]) -> tuple[str, dict[str, str]]:
    from maw.gui_config import OPENAI_ASR_DEFAULT_BASE_URL, OPENAI_ASR_MODEL_ID, PROVIDERS
    provider = payload.get("providerId")
    # Tencent is CLI-only (hidden); free, local and placeholder rows take no credentials.
    if provider not in ("qwen", "soniox", "moss", "doubao", "openai"):
        return "probe_unsupported", {}
    key = str(payload.get("apiKey") or "").strip()
    if error := api_key_error_code(key):
        return error, {}
    config = next(p for p in PROVIDERS if p.id == provider)
    model = next((m for m in config.models if m.id == payload.get("modelId")), None)
    if not model:
        return "probe_model_unavailable", {}
    updates = {model.env_key: key}
    try:
        if provider == "qwen":
            error = check_asr_upload_policy(payload)
            updates.update(DASHSCOPE_REGION=str(payload.get("region") or "beijing"),
                           DASHSCOPE_WORKSPACE_ID=str(payload.get("workspaceId") or "").strip())
        elif provider == "doubao":
            error = _doubao_test(key, model.id, payload.get("allowSampleRequest") is True)
        else:
            base = str(payload.get("openaiBaseUrl") or OPENAI_ASR_DEFAULT_BASE_URL).strip()
            name = str(payload.get("openaiModel") or "").strip() if model.id == OPENAI_ASR_MODEL_ID else model.id
            if not name or any(ord(c) < 32 for c in name):
                return "probe_model_unavailable", {}
            error = _get_model_access(str(provider), key, name, base, payload.get("allowSampleRequest") is True)
            if provider == "openai":
                updates.update(MAW_OPENAI_ASR_BASE_URL=base, MAW_OPENAI_ASR_MODEL=name)
    except requests.Timeout:
        return "probe_timeout", {}
    except requests.RequestException:
        return "probe_network", {}
    return (error, {}) if error else ("", updates)
