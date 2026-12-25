"""Locale identifiers for MAW UI only, not ASR, projects or output paths."""

from __future__ import annotations

import re

UI_LOCALES = ("zh", "zh-TW", "ja", "en")
_LOCALE_TAG = re.compile(r"[a-z]{2,3}(?:-[a-z0-9]{1,8})*")


def normalize_ui_preference(value: object) -> str | None:
    if not isinstance(value, str):
        return None
    tag = value.strip().lower().replace("_", "-")
    if tag == "system":
        return tag
    if not _LOCALE_TAG.fullmatch(tag):
        return None
    language, *parts = tag.split("-")
    if language in {"en", "ja"}:
        return language
    if language != "zh":
        return None
    script = next((part for part in parts if len(part) == 4 and part.isalpha()), None)
    if script in {"hant", "hans"}:
        return "zh-TW" if script == "hant" else "zh"
    region = next((part for part in parts if len(part) == 2 and part.isalpha()), None)
    return "zh-TW" if region in {"tw", "hk", "mo"} else "zh"


def ui_message(locale: str, *, zh: str, en: str, traditional: str, ja: str) -> str:
    """Choose MAW-owned native dialog text; OS buttons are outside this catalog."""
    return {"zh": zh, "en": en, "zh-TW": traditional, "ja": ja}.get(locale, zh)
