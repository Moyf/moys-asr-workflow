"""Check DashScope upload authorization, without uploading media or running ASR."""

from __future__ import annotations

import re
from collections.abc import Mapping

import requests

from maw.asr.qwen import _compute_base_url
from maw.asr_errors import api_key_error_code
from maw.gui_config import QWEN_MODELS


# https://help.aliyun.com/zh/model-studio/error-code
_CODES = {
    "invalidapikey": "probe_auth", "invalid_api_key": "probe_auth",
    "workspace.accessdenied": "probe_workspace", "workspacenotfound": "probe_workspace",
    "bailiangateway.workspace.notauthorised": "probe_workspace",
    "model.accessdenied": "probe_model_access", "accessdenied.unpurchased": "probe_model_access",
    "modelnotfound": "probe_model_unavailable", "model_not_found": "probe_model_unavailable",
    "arrearage": "probe_balance", "accountoverdue": "probe_balance",
    "allocationquota.freetieronly": "probe_free_quota",
    "throttling": "probe_throttled", "throttling.ratequota": "probe_throttled",
    "throttling.allocationquota": "probe_quota", "insufficient_quota": "probe_quota",
}


def _failure(status: int, body: dict) -> str:
    denied = False
    for part in (body, body.get("output"), body.get("error")):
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
    return {401: "probe_auth", 403: "probe_denied", 408: "probe_timeout", 429: "probe_throttled",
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
