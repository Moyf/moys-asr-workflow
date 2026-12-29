"""Create a readable transcript before subtitle punctuation is stripped."""
from __future__ import annotations

import os
from pathlib import Path
import re
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from maw.local_asr import LocalTranscription


_END = re.compile(r"""[。！？.!?…]["'”’」』）)]*$""")
_CJK = re.compile(r"[\u3000-\u30ff\u3400-\u9fff\uff00-\uffef]")


def _timed_text(rows: list[dict], source: str):
    """Preserve original spacing and punctuation when timestamps contain bare words."""
    parts = [str(row.get("text") or "") for row in rows]
    joined = "".join(parts)
    if (not source or not joined or re.sub(r"\W", "", source) != re.sub(r"\W", "", joined)
            or len(re.sub(r"\s", "", source)) < len(re.sub(r"\s", "", joined))):
        return parts, False
    # Distribute intervening punctuation up to the next word. The provider's
    # text stays intact even if its timestamps split a word into subwords.
    positions = iter(re.finditer(r"\w", source))
    next_word = next(positions, None)
    start = 0
    for index, part in enumerate(parts):
        for _ in re.finditer(r"\w", part):
            next_word = next(positions, None)
        end = next_word.start() if next_word else len(source)
        parts[index] = source[start:end]
        start = end
    return parts, True


def _paragraphs(text: str):
    start = 0
    for match in re.finditer(r"""(?:[。！？…]+|[.!?]+(?=\s|$))["'”’」』）)]*""", text):
        if match.end() - start >= 180:
            yield text[start:match.end()].strip()
            start = match.end()
    if text[start:].strip():
        yield text[start:].strip()


def format_transcript(rows: list[dict], source: str = "") -> str:
    parts, exact = _timed_text(rows, source)
    if not any(part.strip() for part in parts):
        rows, parts = [{}], [source]
    paragraphs = []
    paragraph = ""
    previous = None
    for row, part in zip(rows, parts, strict=True):
        if not part.strip():
            continue
        text = re.sub(r"\s+", " ", part) if exact else " ".join(part.split())
        if previous is not None:
            speaker, last = row.get("speaker"), previous.get("speaker")
            gap = (row.get("start") or 0) - (previous.get("end") or 0)
            changed = speaker is not None and last is not None and speaker != last
            if changed or gap >= 1500 or (gap >= 650 and _END.search(paragraph.rstrip())):
                paragraphs.extend(_paragraphs(paragraph))
                paragraph = ""
        if (not exact and paragraph and not _CJK.search(paragraph[-1] + text[0])
                and text[0] not in ",.;:!?)]}’" and paragraph[-1] not in "([{‘-"):
            paragraph += " "
        paragraph += text
        previous = row
    paragraphs.extend(_paragraphs(paragraph))
    return "\n\n".join(paragraphs) + "\n"


def capture_transcript(result: dict | LocalTranscription) -> None:
    name = os.environ.get("MAW_INTERNAL_TRANSCRIPT")
    stage = os.environ.get("MAW_INTERNAL_RECOGNITION_STAGE")
    if not name or not stage or Path(name).name != name or not name.endswith(".txt"):
        return
    if isinstance(result, dict):
        rows = result.get("sentences") or result.get("segments") or result.get("items") or []
        source = str(result.get("text") or "")
    else:
        rows = result.segments or result.items
        source = result.text
    with (Path(stage) / name).open("x", encoding="utf-8", newline="\n") as stream:
        stream.write(format_transcript(rows, source))


def apply_fixed_edits(path: Path, plan: dict) -> None:
    from maw.postprocess_pipeline import enabled_steps
    from maw.text_conversion import apply_text_conversion, normalize_text_conversion_mode

    for step in enabled_steps(plan):
        if step["id"] != "replace":
            continue
        text = path.read_text(encoding="utf-8")
        for entry in step["replacements"]:
            if entry["source"]:
                text = text.replace(entry["source"], entry["target"])
        holder = {"text": text}
        apply_text_conversion([holder], normalize_text_conversion_mode(step["conversion"]))
        path.write_text(holder["text"], encoding="utf-8", newline="\n")
