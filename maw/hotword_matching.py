"""Local ASR spelling candidates. No matching rule is an instruction to replace text."""
from __future__ import annotations

import re
import unicodedata
from collections import Counter, defaultdict
from typing import NamedTuple


class Spelling(NamedTuple):
    name: str
    weak: bool = False


_LATIN = re.compile(r"(?<![a-z0-9_])[a-z]{3,32}(?![a-z0-9_])")
_HAN = re.compile(r"[\u4e00-\u9fff]{2,}")


def _sound(word: str) -> str:
    # Common variations in Latin spellings and Mandarin transcriptions.
    word = re.sub(r"c(?=[eiy])", "s", word).replace("c", "k").replace("ph", "f")
    word = re.sub(r"(?<=[aeiou])r(?=[^aeiou])", "", word)
    return re.sub(r"(.)\1+", r"\1", word.replace("ou", "o"))


def _keys(word: str):
    key = _sound(word)
    yield 0, key
    # One missing letter or adjacent transposition, retaining the initial.
    yield 1, word
    for i in range(1, len(word)):
        yield 1, word[:i] + word[i + 1:]
    # ASR sometimes recognizes the first syllable but changes the ending.
    if len(word) >= 5:
        yield 2, key[:max(3, len(word) - 3)]


def nearby_spellings(names: dict[str, str], query: str, known: set[str], *, asr: bool):
    """Yield (observed spelling, canonical name). Ties and known spellings stay untouched."""
    keys = defaultdict(set)
    han = {}
    for word in names:
        if asr and re.fullmatch("[a-z]{4,32}", word):
            for key in _keys(word):
                keys[key].add(word)
        elif _HAN.fullmatch(word) and len(word) <= 12 and (asr or word not in query):
            han[word] = names[word]

    if keys:
        # A component of a registered name can be a valid word in its own
        # right (e.g. "Code" in "Claude Code" alongside "Codex").
        known_parts = {part for word in names for part in _LATIN.findall(word) if part != word}
        for token in dict.fromkeys(_LATIN.findall(query)):
            if token in known or token in known_parts:
                continue
            signatures = list(_keys(token))
            for rank in range(3):
                matches = set()
                for key in signatures:
                    if key[0] == rank:
                        matches.update(keys.get(key, ()))
                if matches:
                    if len(matches) == 1:
                        yield token, Spelling(names[next(iter(matches))], weak=rank == 2)
                    break

    if not (keys or han) or not _HAN.search(query):
        return
    try:
        from pypinyin import lazy_pinyin
    except ImportError:
        return

    readings = defaultdict(set)
    for word in han:
        readings[tuple(lazy_pinyin(word))].add(word)
    lengths = {len(r) for r in readings}
    if keys:
        lengths.update(range(2, 6))
    # Work in syllables within one Han run. Never join across a cue, a Latin
    # token or punctuation. A partial syllable is not evidence for a name.
    for run in _HAN.findall(query):
        sounds = lazy_pinyin(run)
        if len(sounds) != len(run):
            continue
        for size in lengths:
            for i in range(len(run) - size + 1):
                part = run[i:i + size]
                if part in known:
                    continue
                syllables = tuple(sounds[i:i + size])
                matches = readings.get(syllables)
                if not matches and keys and size <= 5:
                    matches = keys.get((0, _sound("".join(syllables))))
                if matches and len(matches) == 1:
                    yield part, Spelling(names[next(iter(matches))])


def _pattern(word: str) -> str:
    left = r"(?<![a-z0-9_])" if re.match(r"[a-z0-9_]", word) else ""
    right = r"(?![a-z0-9_])" if re.search(r"[a-z0-9_]$", word) else ""
    return left + re.escape(word) + right


def attach_spellings(cues: list[dict[str, str]], spellings: dict[str, Spelling]) -> tuple[list[dict[str, str]], bool]:
    """Return annotated copies and whether distinct candidate names share a cue."""
    if not spellings:
        return cues, False
    pattern = re.compile("|".join(_pattern(s) for s in sorted(spellings, key=len, reverse=True)), re.IGNORECASE)
    rows = []
    occurrences = Counter()
    continuation = False
    for cue in cues:
        text = unicodedata.normalize("NFKC", cue["text"])
        hints = []
        for match in pattern.finditer(text):
            option = spellings.get(match[0].casefold())
            if option and option.name != match[0]:
                hints.append((match, option))
        # A shared prefix needs a stronger clue in this line or the preceding
        # unfinished one. Never chain weak evidence through the batch.
        strong = any(not opt.weak for _, opt in hints)
        if not (strong or continuation) or len(hints) > 12:
            hints = []
        continuation = strong and bool(hints) and not text.rstrip().endswith(("。", ".", "！", "!", "？", "?"))
        occurrences.update(m[0].casefold() for m, _ in hints)
        rows.append((cue, text, hints))

    result = []
    multiple_names = False
    for cue, text, hints in rows:
        if not hints:
            result.append(cue)
            continue
        if len({opt.name for _, opt in hints}) > 1:
            multiple_names = True
        row = {**cue, "spellings": "；".join(f"{m[0]} → {opt.name}" for m, opt in hints)}
        # Repeated mentions can span multiple short subtitles. Keep offsets
        # safe and avoid duplicating large blocks of text in the request.
        if len(text) == len(cue["text"]) and any(occurrences[m[0].casefold()] > 1 for m, _ in hints):
            draft = cue["text"]
            for match, opt in reversed(hints):
                draft = draft[:match.start()] + opt.name + draft[match.end():]
            if len(draft) <= 256:
                row["alternative"] = draft
        result.append(row)
    return result, multiple_names


def check_spellings(cues: list[dict[str, str]], texts: dict[str, str], spellings: dict[str, Spelling]) -> None:
    """Discard misaligned rows and glossary insertions without a matching removal."""
    # Small models can repeat or skip one subtitle, then put all subsequent
    # lines under their neighbour's ID. A single repeated line is legitimate.
    for offset in (-1, 1):
        previous = None
        for i, cue in enumerate(cues):
            new = texts.get(cue["id"])
            if (new == cue["text"] or not 0 <= i + offset < len(cues)
                    or new != cues[i + offset]["text"]):
                previous = None
                continue
            if previous is not None:
                texts[previous["id"]] = previous["text"]
                texts[cue["id"]] = cue["text"]
            previous = cue

    sources = defaultdict(list)
    for source, option in spellings.items():
        sources[unicodedata.normalize("NFKC", option.name).casefold()].append(source)
    for cue in cues:
        old = cue["text"]
        new = texts.get(cue["id"], old)
        if new == old:
            continue
        before, after = (unicodedata.normalize("NFKC", s).casefold() for s in (old, new))
        for target, variants in sources.items():
            # Also count insertions inside IDs (e.g. replacing part of a
            # username), but only accept removals of complete variants.
            added = after.count(target) - before.count(target)
            if added <= 0:
                continue
            removed = sum(max(0, len(re.findall(_pattern(s), before)) - len(re.findall(_pattern(s), after)))
                          for s in variants)
            if added > removed:
                texts[cue["id"]] = old
                break
