"""Retrieve short MAW help passages from the user guides shipped with this build."""
from __future__ import annotations

import re
from collections import Counter
from functools import lru_cache
from math import log

from maw.gui_platform import asset_path

# Only public, authored guides are eligible. Never search the project, user data,
# local settings, or a path supplied by the caller.
_GUIDES = ("EDITOR_GUIDE", "LAUNCHER_GUIDE", "WORKFLOW", "FAQ", "PROVIDERS", "MULTI_SUBTITLE",
           "POSTPROCESS_PIPELINE", "ASS_STYLES", "LOCAL_ASR", "TOOLBOX", "KEYBOARD_ADJUSTMENT",
           "EXTERNAL_AI", "SCRIPT_DRIVEN_ALIGNMENT", "OCR_SUBTITLE_DEDUP", "CLI")
_ALIASES = (
    ("拆分", "断句", "切开", "拆句", "split", "分割"),
    ("合并", "拼接", "merge", "結合"),
    ("加空格", "智能判断合并", "merge spacing"),
    ("快捷键", "热键", "按键", "shortcut", "hotkey", "快捷鍵", "ショートカット"),
    ("导出", "输出", "export", "匯出", "書き出し"),
    ("转写", "转录", "语音识别", "transcrib", "transcription", "轉寫", "文字起こし"),
    ("密钥", "apikey", "api key", "金鑰", "キー"),
    ("草稿", "恢复", "找回", "recovery", "draft", "復元"),
    ("字词时间码", "字级时间", "逐字时间", "word timing"),
    ("双语", "副轨", "翻译", "bilingual", "translat", "翻譯", "翻訳"),
    ("千问", "qwen", "百炼", "dashscope"),
)


def _terms(text: str) -> set[str]:
    words = set(re.findall(r"[a-z][a-z0-9_+-]*|[\u3400-\u9fff]{2,}", text.casefold()))
    terms = set()
    for word in words:
        if word.isascii():
            terms.add(word)
        else:
            terms.update(word[i:i+2] for i in range(len(word) - 1))
    return terms - {"如何", "怎么", "怎样", "什么", "可以", "字幕", "一个", "maw", "the", "how", "to", "in", "do", "cue", "a", "i"}


@lru_cache(maxsize=1)
def _index():
    rows, counts = [], Counter()
    for guide in _GUIDES:
        path = asset_path(f"docs/user/{guide}.md")
        try:
            if path.is_symlink():
                continue
            raw = path.read_text(encoding="utf-8")
        except (OSError, UnicodeError):
            continue
        title = section = ""
        raw = re.sub(r"(?ms)^```.*?^```[^\n]*", "", raw)
        for block in re.split(r"\n\s*\n", raw):
            lines = []
            for line in block.splitlines():
                if line.startswith("#"):
                    section = line.lstrip("# ").strip()
                    if line.startswith("# "):
                        title = section
                elif not line.startswith(("![", "<", "| ---")):
                    lines.append(line)
            body = re.sub(r"!?\[([^]]*)\]\([^)]*\)", r"\1", "\n".join(lines)).replace("**", "").strip()
            heading = " · ".join(dict.fromkeys(filter(None, (title, section))))
            for start in range(0, len(body), 520):
                text = body[start:start + 600]
                terms = _terms(text)
                if not terms:
                    continue
                labels = _terms(section) if title != section else set()
                counts.update(terms | labels)
                rows.append((heading, text, terms, labels))
    return rows, counts


def help_passages(question: str, history: list[dict]) -> list[dict[str, str]]:
    """Rank short passages locally. Never let a follow-up outweigh a new topic."""
    rows, counts = _index()
    query = _terms(question)
    phrases = re.findall(r"[一-鿿]{3,}|[a-z0-9]+", re.sub(
        r"请问|一下|如何|怎么|怎样|可以|我要|帮我|的时候|在哪|我想", " ", question.casefold()))
    related = set()
    primary = []
    for group in _ALIASES:
        if any(term in question.casefold() for term in group):
            primary.append(group[0])
            related.update(_terms(" ".join(group)))
    previous = next((item["text"] for item in reversed(history) if item["role"] == "user"), "")
    weights = {term: 0.25 for term in _terms(previous)}
    weights.update(dict.fromkeys(related, 0.55))
    weights.update(dict.fromkeys(query, 1.0))
    weights = {term: factor * log(1 + len(rows) / counts[term])
               for term, factor in weights.items() if counts[term]}
    ranked = []
    for heading, text, terms, labels in rows:
        score = sum(weight * ((term in terms) + 0.7 * (term in labels))
                    for term, weight in weights.items())
        if score:
            # Prefer an exact control name and the editor guide to artifacts
            # mentioning the same words in unrelated workflows.
            score += sum(4 for topic in primary if topic in text)
            score += sum(8 for phrase in phrases if len(phrase) >= 3 and phrase in text.casefold())
            if heading.startswith("MAWE 编辑器指南"):
                score *= 1.3
            ranked.append((score, heading, text))
    return [{"section": heading, "text": text} for _, heading, text in
            sorted(ranked, key=lambda row: -row[0])[:4]]
