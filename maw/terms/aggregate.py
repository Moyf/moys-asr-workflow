"""OCR 识别块 → 显示事件 → 变体分组 → 术语候选。

设计要点（继承外部设计文档）：
- 区分「原始命中次数」与「独立显示事件次数」，固定 UI 不因重复采样刷分；
- 近似写法只分组展示、不自动合并（「LJ-8」与「LJ-84」可能是两个真实物品）；
- 候选保留时间点与证据帧引用，误判可回查。
"""

from __future__ import annotations

import re
from collections import Counter
from collections.abc import Callable, Iterable, Mapping, Sequence
from typing import Final

from maw.postprocess_ocr import _levenshtein_similarity, normalize

# 上下文模板：v1 内置中文游戏 UI 常见句式（SPEC §3.4）。
CONTEXT_TEMPLATES: Final[tuple[tuple[str, str, re.Pattern[str]], ...]] = (
    ("goto", "地点", re.compile(r"前往(.{1,12}?)(?=[，。,！？!?\s]|$)")),
    # 「欢迎来到」地名模板：冒号/分号截开对白，ASCII 句点只有
    # 不接正文时才算句读——「St. Denis」的缩写点意味着后面还有名称，整行不命中
    # 模板、保留原行供人工复核，避免截成「St」这样的半个词。
    ("welcome", "地名", re.compile(
        r"欢迎来到[ \t]*([^\s，,。.!！？?…：:；;]{1,12})"
        r"[ \t]*(?:(?=[，,。!！？?…：:；;\r\n])|(?=\.(?!\s*[^\s，,。.!！？?…：:；;]))|$)"
    )),
    ("talk", "人物", re.compile(r"与(.{1,8}?)(?:交谈|对话|谈话)")),
    # 「获得了」优先当完整提示词消费，再匹配「获得/取得/拾取」；同一 obtain 模板
    # 不额外叠分。「获得了你的喵！」抽出「你的喵」，不会生出「了你的喵」。
    ("obtain", "道具", re.compile(r"(?:获得了|获得|取得|拾取)(.{1,12}?)(?=[，。,！？!?\s]|$)")),
    ("unlock-skill", "技能", re.compile(r"解锁技能[「『“]?(.{1,12}?)(?:[」』”]|$)")),
    ("quoted", "其他专名", re.compile(r"[「『《]([^」』》\n]{1,12}?)[」』》]")),
)
# 型号词形：字母 + 可选连字符 + 数字（如 LJ-84）。
MODEL_SHAPE: Final[re.Pattern[str]] = re.compile(r"^[A-Za-z]{1,6}[-–]?\d{1,5}$")

VARIANT_SIMILARITY: Final[float] = 0.85
MIN_WORD_CHARS: Final[int] = 2

# 纯数字与「数字:数字」时间不作为候选（用户反馈 150/23/12:30 这类值无热词价值）。
# normalize 会丢弃标点并把全角转半角，「12:30」归一化后即「1230」，故只需按
# 纯数字键排除；「12:30E车」「LJ-84」等字母数字混合词形不受影响。
PURE_NUMBER_KEY: Final[re.Pattern[str]] = re.compile(r"\d+")
# 余段只剩 ASCII 字母/数字时不启用截断规则，保留型号、英文词原有的相似度判定。
_ASCII_ALNUM_REMAINDER: Final[re.Pattern[str]] = re.compile(r"[A-Za-z0-9]*")

SamplingRates = float | Mapping[str, float]


def event_gap_ms(fps: float) -> int:
    """同文本两帧之间超过该间隔即视为新的独立显示事件。"""

    return int(2000.0 / max(fps, 0.2) + 500)


def _source_gap(fps: SamplingRates, source_id: str) -> int:
    return event_gap_ms(fps[source_id] if isinstance(fps, Mapping) else fps)


def aggregate_events(blocks: Sequence[Mapping[str, object]], fps: SamplingRates) -> list[dict[str, object]]:
    """把 OCR 命中按「同文本 + 时间连续」聚合为显示事件。

    只按时间窗合并、不看位置框：弹幕滚动、同屏双框、画面轻微变化都属于
    同一连续显示时段，位置门槛会把它们误拆成多个事件、虚增独立事件数。
    事件内部仍保留各帧的文字框证据（evidence）。
    """

    grouped: dict[tuple[str, str], list[dict[str, object]]] = {}
    for block in blocks:
        text = str(block.get("text") or "").strip()
        key = normalize(text)
        if not text or len(key) < MIN_WORD_CHARS or PURE_NUMBER_KEY.fullmatch(key):
            continue
        source_id = str(block.get("sourceId") or "")
        grouped.setdefault((source_id, key), []).append(
            {
                "text": text,
                "score": float(block.get("score") or 0.0),
                "box": list(block.get("box") or []),
                "tMs": int(block.get("tMs") or 0),
                "frame": block.get("frame"),
                "sourceText": str(block.get("_sourceText") or text),
            }
        )

    events: list[dict[str, object]] = []
    for (source_id, key), hits in grouped.items():
        for cluster in _cluster_by_time(hits, _source_gap(fps, source_id)):
            event = _build_event(key, cluster)
            if source_id:
                event["sourceId"] = source_id
            events.append(event)
    source_order = {source: i for i, source in enumerate(fps)} if isinstance(fps, Mapping) else {}
    events.sort(key=lambda event: (source_order.get(event.get("sourceId"), 0), event["startMs"], event["key"]))
    return events


def _cluster_by_time(
    hits: Sequence[Mapping[str, object]], gap: int
) -> list[list[dict[str, object]]]:
    """按时间间隔把命中聚成簇：相邻命中间隔 ≤ gap 即同一连续显示时段。"""

    clusters: list[list[dict[str, object]]] = []
    for hit in sorted(hits, key=lambda item: int(item["tMs"])):
        if clusters and int(hit["tMs"]) - int(clusters[-1][-1]["tMs"]) <= gap:
            clusters[-1].append(dict(hit))
            continue
        clusters.append([dict(hit)])
    return clusters


def _build_event(key: str, cluster: list[dict[str, object]]) -> dict[str, object]:
    text_counter = Counter(str(hit["text"]) for hit in cluster)
    word_times: dict[str, set[int]] = {}
    for hit in cluster:
        word_times.setdefault(str(hit["text"]), set()).add(int(hit["tMs"]))
    frames = [hit["frame"] for hit in cluster if hit.get("frame")]
    evidence = []
    source_counts: Counter[str] = Counter()
    for hit in cluster:
        source = str(hit.get("sourceText") or hit["text"])
        if hit.get("frame") and len(list(hit.get("box") or [])) == 4 and source_counts[source] < 3:
            evidence.append({
                "frame": str(hit["frame"]), "box": list(hit["box"] or []),
                "tMs": hit["tMs"], "sourceText": source,
            })
            source_counts[source] += 1
    return {
        "key": key,
        "text": text_counter.most_common(1)[0][0],
        "startMs": cluster[0]["tMs"],
        "endMs": cluster[-1]["tMs"],
        # Sample counts are timestamps, not boxes: multiple same-screen boxes
        # must not boost the score as if additional video frames were sampled.
        "hits": len({int(hit["tMs"]) for hit in cluster}),
        "sampleTimesMs": sorted({int(hit["tMs"]) for hit in cluster}),
        "wordTimesMs": {text: sorted(times) for text, times in word_times.items()},
        "rawBlockHits": len(cluster),
        "avgConf": round(sum(float(hit["score"]) for hit in cluster) / len(cluster), 4),
        "frames": sorted(set(str(frame) for frame in frames)),
        "evidence": evidence,
    }


def group_variants(
    events: Sequence[Mapping[str, object]], threshold: float = VARIANT_SIMILARITY,
    *, template_keys: frozenset[str] = frozenset(),
    check_cancelled: Callable[[], None] | None = None,
) -> list[dict[str, object]]:
    """按编辑距离把近似写法归组；每组取命中最多者为标准候选，其余列为变体。

    短词（归一化 ≤ 3 字符，如「星核/星孩」）整体相似度天然偏低，补充规则：
    首字相同且编辑距离为 1 时也视为同一写法的近似变体。「LJ-84/LJ-85」这类
    4 字符以上型号不受短词规则影响，仍按 0.85 相似度判定，避免错误合并。
    未命中模板的前后缀仅在唯一长词有模板支持时视为截断（如「痛镇」）。
    先对完整写法分组，再挂接截断事件，避免高频截断覆盖标准写法。
    """

    keys = {str(event.get("key") or "") for event in events}
    template_keys = template_keys & keys
    truncations, protected = _template_truncations(template_keys, keys)
    owners = set(truncations.values())
    ordered = sorted(
        events,
        key=lambda event: (event["key"] in protected, event["key"] in owners, int(event["hits"])),
        reverse=True,
    )
    deferred: list[tuple[str, Mapping[str, object]]] = []
    groups_by_key: dict[str, dict[str, object]] = {}
    groups: list[dict[str, object]] = []
    for event in ordered:
        if check_cancelled:
            check_cancelled()
        key = str(event.get("key") or "")
        full_key = truncations.get(key)
        if full_key is not None:
            deferred.append((full_key, event))
            continue
        if key in groups_by_key:
            groups_by_key[key]["members"].append(event)
            continue
        for group in groups:
            canonical = str(group["canonical"].get("key") or "")
            # Only explicitly independent nested terms must keep their own
            # candidates. Owners of distinct truncations may still be OCR variants.
            if (key in protected and canonical in protected) or not _keys_similar(canonical, key, threshold):
                continue
            group["members"].append(event)
            break
        else:
            group = {"canonical": event, "members": [event]}
            groups.append(group)
        groups_by_key[key] = group
    for full_key, event in deferred:
        groups_by_key[full_key]["members"].append(event)
    return groups


def _merge_variant_events(
    members: Sequence[Mapping[str, object]], fps: SamplingRates
) -> list[dict[str, object]]:
    """同组近似写法的重叠/相邻区间只算一次显示，不扩大变体分组规则。"""

    clusters: list[list[Mapping[str, object]]] = []
    ends: list[int] = []
    source_order = {source: i for i, source in enumerate(fps)} if isinstance(fps, Mapping) else {}
    ordered = sorted(members, key=lambda event: (source_order.get(event.get("sourceId"), 0), int(event["startMs"])))
    for member in ordered:
        source_id = member.get("sourceId")
        if (clusters and source_id == clusters[-1][0].get("sourceId")
                and int(member["startMs"]) <= ends[-1] + _source_gap(fps, str(source_id or ""))):
            clusters[-1].append(member)
            ends[-1] = max(ends[-1], int(member["endMs"]))
        else:
            clusters.append([member])
            ends.append(int(member["endMs"]))
    merged: list[dict[str, object]] = []
    for cluster, end_ms in zip(clusters, ends):
        times = sorted({int(t) for event in cluster for t in event["sampleTimesMs"]})
        representative = max(cluster, key=lambda event: int(event["hits"]))
        merged.append({
            **({"sourceId": representative["sourceId"]} if "sourceId" in representative else {}),
            "key": representative["key"],
            "text": representative["text"],
            "startMs": int(cluster[0]["startMs"]),
            "endMs": end_ms,
            "hits": len(times),
            "sampleTimesMs": times,
            "rawBlockHits": sum(int(event["rawBlockHits"]) for event in cluster),
            "avgConf": _weighted_confidence(cluster),
            "frames": sorted({str(frame) for event in cluster for frame in event["frames"]}),
            "evidence": [evidence for event in cluster for evidence in event["evidence"]],
        })
    return merged


def _variant_counts(
    members: Sequence[Mapping[str, object]], word: str
) -> list[dict[str, object]]:
    """每种写法一条统计，重复事件和同屏框均按实际采样时间去重。"""

    times_by_text: dict[str, set[tuple[object, int]]] = {}
    for member in members:
        for text, times in member["wordTimesMs"].items():
            if text != word:
                times_by_text.setdefault(text, set()).update((member.get("sourceId"), t) for t in times)
    return [
        {"text": text, "count": len(times)}
        for text, times in sorted(times_by_text.items(), key=lambda item: (-len(item[1]), item[0]))
    ]


def _template_truncations(
    template_keys: frozenset[str], observed_keys: set[str],
) -> tuple[dict[str, str], set[str]]:
    owners: dict[str, set[str]] = {}
    protected: set[str] = set()
    for full in template_keys:
        for length in range(MIN_WORD_CHARS, len(full)):
            for short, remainder in ((full[:length], full[length:]), (full[-length:], full[:-length])):
                if short not in observed_keys or _ASCII_ALNUM_REMAINDER.fullmatch(remainder):
                    continue
                if short in template_keys:
                    # Neither independently backed term may lose its own name
                    # to an unrelated fuzzy canonical.
                    protected.update((short, full))
                else:
                    owners.setdefault(short, set()).add(full)
    truncations = {short: next(iter(full_keys)) for short, full_keys in owners.items() if len(full_keys) == 1}
    return truncations, protected


def _nested_keys(left: str, right: str) -> bool:
    short, long = sorted((left, right), key=len)
    return bool(
        (long.startswith(short) and not _ASCII_ALNUM_REMAINDER.fullmatch(long[len(short):]))
        or (long.endswith(short) and not _ASCII_ALNUM_REMAINDER.fullmatch(long[:-len(short)]))
    )


def _keys_similar(left: str, right: str, threshold: float) -> bool:
    if not left or not right or _nested_keys(left, right):
        return False
    similarity = _levenshtein_similarity(left, right)
    if similarity >= threshold:
        return True
    if len(left) <= 3 and len(right) <= 3 and left[0] == right[0]:
        distance = round((1.0 - similarity) * max(len(left), len(right)))
        return distance <= 1
    return False


def extract_candidates(
    blocks: Sequence[Mapping[str, object]], fps: SamplingRates,
    *, check_cancelled: Callable[[], None] | None = None,
) -> list[dict[str, object]]:
    """从识别块生成完整候选列表（含变体、事件证据、类型猜测、上下文样例）。

    候选来源有两类：显示事件本身的标准写法，以及上下文模板从整行文字中
    抽出的词（如「前往星核」抽出「星核」）——后者即使从未单独成块，也以
    来源块的命中构造伪事件，保留时间点证据。
    """

    template_hits, template_matched = _template_hits(blocks)
    # Direct blocks and template-derived terms enter the same event/group
    # pipeline. Per (source block, normalized term) dedup prevents multiple
    # templates (or an exact direct match) from inventing extra block hits.
    source_hits: dict[tuple[int, str], dict[str, object]] = {}
    template_sources = template_matched
    for block in blocks:
        text = str(block.get("text") or "").strip()
        # A matched instruction is context for its extracted term, not an
        # additional independent candidate named e.g. "获得AB1". Unmatched
        # complete dialogue remains available for manual/AI review.
        if id(block) not in template_sources:
            source_hits.setdefault((id(block), normalize(text)), dict(block))
    for key, matches in template_hits.items():
        for _name, _type, term, block in matches:
            source_hits.setdefault((id(block), key), {**block, "text": term,
                                                      "_sourceText": str(block.get("text") or "")})
    groups = group_variants(
        aggregate_events(list(source_hits.values()), fps),
        template_keys=frozenset(template_hits), check_cancelled=check_cancelled,
    )
    candidates: list[dict[str, object]] = []
    for group in groups:
        if check_cancelled:
            check_cancelled()
        canonical = group["canonical"]
        members: list[Mapping[str, object]] = group["members"]
        word = str(canonical["text"])
        word_key = str(canonical["key"])
        member_keys = {str(member["key"]) for member in members}
        merged_events = _merge_variant_events(members, fps)
        variants = _variant_counts(members, word)
        templates: list[dict[str, object]] = []
        seen_templates: set[tuple[str, str, str, str]] = set()
        for key, matches in template_hits.items():
            if key not in member_keys:
                continue
            for name, type_guess, term, source in matches:
                identity = (name, type_guess, term, str(source.get("text") or ""))
                if identity not in seen_templates:
                    seen_templates.add(identity)
                    templates.append(dict(zip(("name", "type", "term", "source"), identity)))
        candidate = {
            "word": word,
            "typeGuess": _guess_type(word, templates),
            "variants": variants,
            "events": [_event_payload(event) for event in merged_events],
            "eventCount": len(merged_events),
            "hitCount": sum(int(event["hits"]) for event in merged_events),
            "rawBlockHits": sum(int(event["rawBlockHits"]) for event in merged_events),
            "avgConf": _weighted_confidence(members),
            "contexts": _context_samples(word_key, members, blocks),
            "templates": templates,
        }
        candidates.append(candidate)
    candidates.sort(key=lambda candidate: (-candidate["hitCount"], candidate["word"]))  # type: ignore[arg-type, return-value]
    return candidates


def apply_ai_additions(
    candidates: Sequence[dict[str, object]],
    additions: Sequence[Mapping[str, str]],
    blocks: Sequence[Mapping[str, object]],
    fps: SamplingRates,
    *, check_cancelled: Callable[[], None] | None = None, separate_nested: bool = False,
) -> list[dict[str, object]]:
    """Ground proposed substrings in raw OCR and aggregate new terms independently."""

    existing = {normalize(str(candidate["word"])): candidate for candidate in candidates}
    raw = [(str(block.get("text") or "").strip(), block) for block in blocks]
    raw_texts = {text for text, _ in raw}
    grouped: dict[str, list[Mapping[str, str]]] = {}
    for addition in additions:
        word, source = addition["word"], addition["source"]
        key = normalize(word)
        if (
            len(key) >= MIN_WORD_CHARS and not PURE_NUMBER_KEY.fullmatch(key)
            and source in raw_texts and word in source and word != source
        ):
            grouped.setdefault(key, []).append(addition)

    # Launcher 审阅按独立出现计数。仅用已保留的词和有原文支撑的增补词划分边界，
    # 不能让原始候选里的整句对白遮住所有短词。
    accepted = set()
    if separate_nested:
        accepted.update(str(c["word"]) for c in candidates if (c.get("ai") or {}).get("verdict") == "keep")
        accepted.update(p["word"] for proposals in grouped.values() for p in proposals)
        accepted = {name for name in accepted if not re.search(r"[，。！？；：…!?,;:]", name)}
    new_candidates = []
    for key, proposals in grouped.items():
        if check_cancelled:
            check_cancelled()
        proposal = proposals[0]
        word = proposal["word"]
        spellings = tuple(dict.fromkeys(item["word"] for item in proposals))
        patterns = [
            re.compile(
                (r"(?<![A-Za-z0-9])" if spelling[0].isascii() and spelling[0].isalnum() else "")
                + re.escape(spelling)
                + (r"(?![A-Za-z0-9])" if spelling[-1].isascii() and spelling[-1].isalnum() else "")
            )
            for spelling in spellings
        ]
        # 逐个命中判定。同一行的「莱恩斯，莱恩！」仍然包含一次独立的「莱恩」。
        # Precompute where a short spelling falls inside each accepted longer term.
        covering = {
            short: [(name, offset) for name in accepted
                    if len(name) > len(short) and short in name
                    and name.removeprefix(short) not in ("先生", "女士", "夫人", "小姐")
                    for offset in range(len(name) - len(short) + 1) if name.startswith(short, offset)]
            for short in spellings
        }

        def independent(text: str) -> bool:
            for pattern in patterns:
                for match in pattern.finditer(text):
                    if not any(match.start() >= offset and text.startswith(name, match.start() - offset)
                               for name, offset in covering[match[0]]):
                        return True
            return False

        sources = list(dict.fromkeys(item["source"] for item in proposals if independent(item["source"])))
        if not sources:
            continue
        supported = [(text, block) for text, block in raw if independent(text)]
        events = aggregate_events(
            [{**block, "text": word, "_sourceText": text} for text, block in supported], fps,
        )
        meta = {"sources": sources[:3], "reason": proposal["reason"], "isNew": key not in existing}
        if separate_nested:
            meta["type"] = proposal["type"]
        evidence_events = [_event_payload(event) for event in events]
        if key in existing:
            # Existing counts contain variant/template evidence. Show supplemental
            # frames separately instead of counting overlapping detections again.
            existing[key]["aiAddition"] = {**meta, "events": evidence_events}
            continue
        raw_hits = sum(int(event["rawBlockHits"]) for event in events)
        avg_conf = sum(int(event["rawBlockHits"]) * float(event["avgConf"]) for event in events) / raw_hits
        new_candidates.append({
            "word": word,
            "typeGuess": proposal["type"],
            "variants": [],
            "events": evidence_events,
            "eventCount": len(events),
            "hitCount": sum(int(event["hits"]) for event in events),
            "rawBlockHits": raw_hits,
            "avgConf": round(avg_conf, 4),
            "contexts": list(dict.fromkeys([*sources, *(text for text, _ in supported)]))[:3],
            "templates": [],
            "aiAddition": meta,
            "ai": {"verdict": "keep", "type": proposal["type"], "reason": proposal["reason"]},
        })
    return new_candidates


def _template_hits(
    blocks: Sequence[Mapping[str, object]]
) -> tuple[dict[str, list[tuple[str, str, str, Mapping[str, object]]]], set[int]]:
    """扫描全部识别行，收集模板命中的词 → (模板名, 类型, 提取词, 来源块)。

    同时返回所有命中过模板的块 id：即使提取词被排除（如纯数字），该行也
    保持「模板上下文」身份，不回退成独立候选。
    """

    hits: dict[str, list[tuple[str, str, str, Mapping[str, object]]]] = {}
    matched: set[int] = set()
    for block in blocks:
        text = str(block.get("text") or "")
        if len(text) < 3:
            continue
        for name, type_guess, pattern in CONTEXT_TEMPLATES:
            for match in pattern.finditer(text):
                term = match.group(1).strip()
                key = normalize(term)
                if PURE_NUMBER_KEY.fullmatch(key):
                    matched.add(id(block))
                elif len(key) >= MIN_WORD_CHARS:
                    matched.add(id(block))
                    hits.setdefault(key, []).append((name, type_guess, term, block))
    return hits, matched


def _guess_type(word: str, templates: Sequence[Mapping[str, object]]) -> str:
    if MODEL_SHAPE.match(word):
        return "型号"
    if templates:
        return str(templates[0]["type"])
    return ""


def _weighted_confidence(members: Sequence[Mapping[str, object]]) -> float:
    total_weight = 0
    weighted = 0.0
    for member in members:
        weight = int(member.get("rawBlockHits", member["hits"]))  # type: ignore[arg-type]
        total_weight += weight
        weighted += float(member["avgConf"]) * weight  # type: ignore[arg-type]
    return round(weighted / total_weight, 4) if total_weight else 0.0


def _context_samples(
    word_key: str,
    members: Iterable[Mapping[str, object]],
    blocks: Sequence[Mapping[str, object]],
) -> list[str]:
    variant_keys = {str(member["key"]) for member in members} | {word_key}
    contexts: list[str] = []
    seen: set[str] = set()
    for block in blocks:
        text = str(block.get("text") or "").strip()
        key = normalize(text)
        if not text or key in seen or len(text) > 40:
            continue
        if any(variant in key for variant in variant_keys):
            seen.add(key)
            contexts.append(text)
    return contexts[:3]


def _event_payload(event: Mapping[str, object]) -> dict[str, object]:
    source = {"sourceId": event["sourceId"]} if "sourceId" in event else {}
    return {
        **source,
        "text": str(event["text"]),
        "startMs": event["startMs"],
        "endMs": event["endMs"],
        "hits": event["hits"],
        "rawBlockHits": event["rawBlockHits"],
        "avgConf": event["avgConf"],
        "frames": list(event["frames"]),  # type: ignore[arg-type]
        "evidence": [{**entry, **source} for entry in event["evidence"]],  # type: ignore[union-attr]
    }
