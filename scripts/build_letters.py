#!/usr/bin/env python3
"""Build the Buffett letters library from the Yestoday knowledge base.

Source
------
``<SRC>/Berkshire_Hathaway_Letters/*_Letter_to_Berkshire_Shareholders.md``
Each file is a bilingual working document: front-matter bullets, a ``---``
rule, then the letter body with English and Chinese paragraphs **interleaved**
(usually EN then ZH). Headings often carry both languages on one line, e.g.::

    # Sources of Reported Earnings 报告收益的来源

Tables are English-only (the translator kept the schedules verbatim).

Output
------
content/<year>/en.md          English body with YAML front matter
content/<year>/zh.md          Chinese body with YAML front matter
data/letters.json             site index (metadata only, no body text)

The pairing rules are:
  * a ZH paragraph pairs with the immediately preceding unpaired EN paragraph;
  * a ZH run longer than the EN run is appended to the last pairing, so no
    Chinese text is ever dropped;
  * headings split into EN + ZH halves at the first CJK character;
  * tables are kept on the English side only and flagged in front matter.
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import re
import sys
from dataclasses import dataclass, field
from pathlib import Path

OVERLAY_PATH = Path(__file__).resolve().parent / "translations" / "overlay.json"

# Small, verified corrections for source-corpus typos. Keep these narrowly
# scoped: they repair transcription/translation mistakes without rewriting the
# translators' style.
TEXT_REPLACEMENTS = {
    "扔会低于零": "仍会低于零",
    "偶像哪里学习": "偶像那里学习",
    "卖的的GEICO": "卖的 GEICO",
    "帐面账面价值": "帐面价值",
    "具备长期经济效益的的公司": "具备长期经济效益的公司",
    "美国钢铁的的固定资产": "美国钢铁的固定资产",
    "有价证券所持有的的股票": "有价证券所持有的股票",
    "新飞机的的分时所有权": "新飞机的分时所有权",
    "每一年的的财务状况": "每一年的财务状况",
    "遇到当江湖骗子": "遇到江湖骗子",
    "融和了能力": "融合了能力",
    "年复合增长率约为 24.7%。[": "年复合增长率约为 24.7%。[^1]",
    "investedI by": "invested by",
    "former Langshaw MIill": "former Langshaw Mill",
}


def apply_text_replacements(text: str) -> str:
    for old, new in TEXT_REPLACEMENTS.items():
        text = text.replace(old, new)
    return text

CJK = re.compile(r"[\u4e00-\u9fff]")
ASCII_WORD = re.compile(r"[A-Za-z]{2,}")
FRONT_KEYS = {
    "标题": "title",
    "作者": "author",
    "发表时间": "published",
    "链接": "source_url",
    "中文翻译参考": "translator",
    "中文翻译": "translator",
    "整理": "editor",
    "校译": "proofreader",
    "修订": "reviser",
}
LINK = re.compile(r"\[([^\]]*)\]\(([^)]+)\)")


@dataclass
class Segment:
    kind: str  # heading | para | table | list | quote | rule | date
    en: str = ""
    zh: str = ""


@dataclass
class Letter:
    year: int
    meta: dict = field(default_factory=dict)
    segments: list[Segment] = field(default_factory=list)
    footnotes: list[tuple[str, str]] = field(default_factory=list)
    notes: list[tuple[str, str]] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)


def has_cjk(text: str) -> bool:
    return bool(CJK.search(text))


def has_en(text: str) -> bool:
    return bool(ASCII_WORD.search(text))


# The corpus carries a few malformed or Word-exported HTML fragments.
CENTER_STARS = re.compile(r'^<p\s+align="?center"?>\s*([*\-—·]\s*){3,}</p>$', re.I)
HTML_FIXES = [
    ("</be>", "</b>"),
    ("</br>", "<br>"),
    ("</BR>", "<br>"),
    ("&emsp;", "\u2003"),
    ("&nbsp;", " "),
]


def clean(text: str) -> str:
    text = text.replace("\xa0", " ").replace("\u200b", "")
    for old, new in HTML_FIXES:
        text = text.replace(old, new)
    text = re.sub(r"[ \t]+\n", "\n", text)
    return text.strip()


def is_center_stars(text: str) -> bool:
    return bool(CENTER_STARS.match(text.strip()))


DUAL_HEADING = re.compile(
    r"^(?P<en>\**\s*(?:To the (?:Stockholders|Shareholders) of Berkshire Hathaway Inc\.|"
    r"(?:Balance Sheet|Earnings Statement)[^*:\n]*?)\s*[:：]?\s*\**)\s*(?P<zh>致伯克希尔.*|.*[\u4e00-\u9fff].*)$"
)


def split_dual_heading(block: str) -> tuple[str, str]:
    """Split a single line that glues an English heading to its translation.

    Example::

        To the Shareholders of Berkshire Hathaway Inc.: 致伯克希尔·哈撒韦公司股东：

    Guard rails matter here: a Chinese sentence that merely *starts* with a
    proper noun (``BNSF每年仅仅维持…``) must never be cut into ``BNSF`` + rest, so
    the block has to look like a heading and the two halves have to be visibly
    separated.
    """
    text = block.strip()
    if not text or not has_cjk(text) or not has_en(text):
        return "", ""
    if not (text.startswith("#") or text.startswith("**")):
        return "", ""

    first_cjk = next((i for i, ch in enumerate(text) if CJK.match(ch)), None)
    if first_cjk is None or first_cjk == 0:
        return "", ""
    left, right = text[:first_cjk].rstrip(), text[first_cjk:].strip()
    # Require a real boundary: whitespace, or a closing emphasis/closing colon.
    boundary = text[first_cjk - 1]
    if boundary not in " \t*：:":
        return "", ""
    if len(left.split()) < 2 or not right:
        return "", ""
    return left, right


def split_mixed_block(block: str) -> tuple[str, str]:
    """Split a block holding an English run followed by a Chinese run.

    The corpus merges these two shapes::

        To the Stockholders of Berkshire Hathaway Inc.:
        致伯克希尔·哈撒韦公司全体股东：

        1. Operating Conditions-1966
        2. Survey of Operations 1961-1966
        ---
        1. 1966 年运营状况
    """
    lines = block.split("\n")
    if len(lines) < 2:
        return block, ""
    flags = [has_cjk(ln) for ln in lines]
    if not any(flags) or all(flags):
        return block, ""
    for i in range(1, len(lines)):
        if flags[i] != flags[i - 1]:
            en_part = "\n".join(lines[:i]).strip()
            zh_part = "\n".join(lines[i:]).strip()
            if en_part and zh_part:
                return en_part, zh_part
            break
    return block, ""


# --------------------------------------------------------------- front matter


# The knowledge base's working files are inconsistent: some separate the header
# from the body with a ``---`` rule, some do not, and in a few files the ``---``
# rule is a *body* section divider hundreds of lines down. So the header is
# consumed line by line instead of by splitting on a separator.
GREETING_CANDIDATES = [
    "To the Stockholders of Berkshire Hathaway Inc.:",
    "To the Shareholders of Berkshire Hathaway Inc.:",
    "**To the Stockholders of Berkshire Hathaway Inc.:**",
    "**To the Shareholders of Berkshire Hathaway Inc.:**",
]
FOOTNOTE_PREFIX = "[^*]"


def repair_fragment(tail: str) -> str:
    """The footnote line sometimes swallowed the start of the greeting line.

    Observed tails: ``rs of Berkshire Hathaway Inc.:`` (from a link whose target
    ran into the next line). Restore the full sentence when the tail is a proper
    suffix of a known greeting.
    """
    tail = tail.strip()
    if not tail or set(tail) <= set(":：-—* "):
        return ""
    for candidate in GREETING_CANDIDATES:
        if tail and candidate.endswith(tail) and candidate != tail:
            return candidate
    return tail


def parse_front(text: str) -> tuple[dict, str]:
    """Split the '原文信息' bullet block from the body, line by line."""
    meta: dict = {}
    lines = text.split("\n")
    i = 0
    n = len(lines)

    while i < n and not lines[i].strip():
        i += 1
    if i < n and lines[i].strip().startswith("原文信息"):
        i += 1

    recovered: list[str] = []
    while i < n:
        line = lines[i]
        stripped = line.strip()
        if not stripped:
            i += 1
            continue
        if stripped.startswith(FOOTNOTE_PREFIX):
            m = LINK.search(stripped)
            if m:
                tail = repair_fragment(stripped[m.end():])
                if tail:
                    recovered.append(tail)
            i += 1
            continue
        m = re.match(r"^-\s*([^:：]+)[:：]\s*(.*)$", stripped)
        if not m:
            break
        key, value = m.group(1).strip(), m.group(2).strip()
        i += 1
        field_name = FRONT_KEYS.get(key)
        if not field_name:
            continue
        lm = LINK.search(value)
        if lm:
            meta[field_name] = lm.group(2)
            meta.setdefault("source_label", lm.group(1))
        elif value:
            meta[field_name] = value

    body = "\n".join(recovered + lines[i:])
    return meta, body


def parse_year(path: Path) -> int:
    m = re.match(r"^(\d{4})_", path.name)
    if not m:
        raise ValueError(f"cannot infer year from {path.name}")
    return int(m.group(1))


# ---------------------------------------------------------------- classification


TABLE_SEP = re.compile(r"^\s*\|?[\s:\-|]*-[\s:\-|]*\|[\s:\-|]*$")


def is_table_block(text: str) -> bool:
    """Detect GFM tables, including the corpus's pipe-only style.

    Many files write tables without a leading pipe and without spaces::

        No. of Shares</br>股份数量|Company</br>公司名称|Cost</br>成本
        ---:|---|---:
        141,987|California Water Service Company|$3,608,711
    """
    lines = [ln for ln in text.split("\n") if ln.strip()]
    if len(lines) < 2:
        return False
    has_sep = any(TABLE_SEP.match(ln) and "|" in ln for ln in lines)
    if has_sep:
        return True
    # fall back: most lines carry the same number of pipes (>=2)
    counts = [ln.count("|") for ln in lines]
    return counts and min(counts) >= 1 and sum(1 for c in counts if c >= 1) >= max(2, len(lines) - 1) and max(counts) >= 2


def classify(block: str) -> str:
    text = block.strip()
    if not text:
        return "empty"
    if text == "---" or re.fullmatch(r"[-*_]{3,}", text):
        return "rule"
    if is_center_stars(text):
        return "rule"
    if is_table_block(text):
        return "table"
    if text.startswith("|"):
        return "table"
    if text.startswith("#"):
        return "heading"
    if all(re.match(r"^([-*+]|\d+[.)])\s", ln) for ln in text.split("\n") if ln.strip()):
        return "list"
    if text.startswith(">"):
        return "quote"
    return "para"


def split_heading(block: str) -> tuple[str, str]:
    """'# Sources of Reported Earnings 报告收益的来源' -> ('# ...', '# ...')."""
    m = re.match(r"^(#+)\s*(.*)$", block.strip())
    if not m:
        return block, ""
    hashes, rest = m.group(1), m.group(2).strip()
    if not has_cjk(rest):
        return block, ""
    idx = None
    for i, ch in enumerate(rest):
        if CJK.match(ch):
            idx = i
            break
    if idx is None:
        return block, ""
    left, right = rest[:idx].strip(" 　—-:："), rest[idx:].strip()
    # If the Chinese simply restates the English and the English half is real,
    # emit two headings; if there is no English half, emit Chinese only.
    if left and has_en(left):
        return f"{hashes} {left}", f"{hashes} {right}"
    return "", f"{hashes} {right}"


# ------------------------------------------------------------- translator notes
#
# The knowledge base embeds two very different kinds of footnote:
#   * genuine Buffett footnotes (e.g. the Class B share explanation in 1996);
#   * translator working notes ("肖良版：…", "共读版：…", "修改为：…",
#     "By <name> @<date>").
# Only the first kind belongs in the letter body. The second kind is collected
# into notes.md so the reading pane stays clean.

FN_DEF = re.compile(r"^\[\^(\d+)\]\s*:", re.M)
NOTE_SIGNATURE = re.compile(r"(By\s+[\w\u4e00-\u9fff]+\s*@|共读版|肖良版|修改为|参照|参考\s*DeepL|未译全)")

# A Chinese-only greeting means the footnote line ate the English one while the
# knowledge base was being assembled. The greeting is fixed boilerplate, so it
# can be restored exactly.
GREETING_ZH = re.compile(r"^致伯克希尔[·・]哈撒韦公司(全体|所有)股东[:：]$")
GREETING_EN = "To the Shareholders of Berkshire Hathaway Inc.:"


def split_footnotes(body: str) -> tuple[str, list[tuple[str, str]], list[tuple[str, str]]]:
    """Return (main_text, kept_footnotes, translator_notes).

    A footnote definition runs from its ``[^n]:`` marker across the following
    lines **only while those lines are blank or indented**; this is the standard
    Markdown continuation rule and it stops a footnote from swallowing the rest
    of the letter.
    """
    lines = body.split("\n")
    main: list[str] = []
    kept: list[tuple[str, str]] = []
    notes: list[tuple[str, str]] = []

    i = 0
    n = len(lines)
    while i < n:
        m = FN_DEF.match(lines[i])
        if not m:
            main.append(lines[i])
            i += 1
            continue

        label = m.group(1)
        chunk = [lines[i]]
        i += 1
        while i < n:
            cur = lines[i]
            if not cur.strip():
                # A blank line only continues the footnote if the next
                # non-blank line is indented.
                j = i
                while j < n and not lines[j].strip():
                    j += 1
                if j < n and (lines[j].startswith(("\t", "    ", "  "))):
                    chunk.extend(lines[i:j])
                    i = j
                    continue
                break
            if cur.startswith(("\t", "    ", "  ")):
                chunk.append(cur)
                i += 1
                continue
            break

        text = "\n".join(chunk).strip()
        if NOTE_SIGNATURE.search(text):
            notes.append((label, text))
        else:
            kept.append((label, text))

    return "\n".join(main), kept, notes


# --------------------------------------------------------------------- pairing


def load_overlay() -> dict[str, str]:
    """Translations for paragraphs the knowledge base left untranslated.

    The overlay is keyed by the exact English paragraph text, so it only fills a
    gap and can never overwrite a translation that already exists.
    """
    if not OVERLAY_PATH.exists():
        return {}
    try:
        raw = json.loads(OVERLAY_PATH.read_text(encoding="utf-8"))
    except json.JSONDecodeError:
        return {}
    return {k: v for k, v in raw.items() if isinstance(v, str) and v.strip()}


OVERLAY = load_overlay()


def parse_letter(path: Path) -> Letter:
    year = parse_year(path)
    raw = path.read_text(encoding="utf-8")
    meta, body = parse_front(raw)
    body, footnotes, notes = split_footnotes(body)
    letter = Letter(year=year, meta=meta, footnotes=footnotes, notes=notes)

    blocks = [clean(b) for b in re.split(r"\n\s*\n", body)]
    blocks = [b for b in blocks if b]

    pending_en: list[Segment] = []

    def take_pending_en() -> Segment | None:
        for seg in reversed(pending_en):
            return seg
        return None

    for block in blocks:
        kind = classify(block)

        if kind == "rule":
            letter.segments.append(Segment("rule"))
            continue

        if kind == "table":
            # Schedules are shared by both languages; the translator kept the
            # numbers verbatim, sometimes with a bilingual header row.
            letter.segments.append(Segment("table", en=block, zh=block))
            continue

        if kind == "heading":
            en_h, zh_h = split_heading(block)
            if en_h and zh_h:
                letter.segments.append(Segment("heading", en=en_h, zh=zh_h))
            elif zh_h:
                letter.segments.append(Segment("heading", en="", zh=zh_h))
            else:
                letter.segments.append(Segment("heading", en=block, zh=block))
            continue

        # A block may still carry both languages (greeting, TOC, definitions).
        en_part, zh_part = split_mixed_block(block)
        if en_part and zh_part and en_part != block:
            letter.segments.append(
                Segment(kind=kinds_for_en(kind), en=en_part, zh=zh_part)
            )
            continue

        if has_cjk(block) and has_en(block):
            en_h, zh_h = split_dual_heading(block)
            if en_h and zh_h:
                letter.segments.append(Segment(kind="para", en=en_h, zh=zh_h))
                continue

        if has_cjk(block) and not has_en(block):
            target = find_pair_target(letter.segments)
            if target is not None:
                target.zh = block
            else:
                letter.segments.append(Segment(kind=kinds_for_zh(kind), zh=block))
            continue

        if has_cjk(block):
            # Chinese-dominant with embedded English proper nouns.
            target = find_pair_target(letter.segments)
            if target is not None:
                target.zh = block
            else:
                letter.segments.append(Segment(kind=kinds_for_zh(kind), zh=block))
            continue

        letter.segments.append(Segment(kind=kinds_for_en(kind), en=block))

    if OVERLAY:
        applied = 0
        for seg in letter.segments:
            if seg.en and not seg.zh:
                fill = OVERLAY.get(seg.en.strip())
                if fill:
                    seg.zh = fill
                    applied += 1
        if applied:
            letter.warnings.append(f"overlay:{applied}")

    for seg in letter.segments:
        seg.en = apply_text_replacements(seg.en)
        seg.zh = apply_text_replacements(seg.zh)
    letter.footnotes = [(label, apply_text_replacements(text)) for label, text in letter.footnotes]
    letter.notes = [(label, apply_text_replacements(text)) for label, text in letter.notes]

    letter.segments = drop_body_notes(letter.segments, letter.notes)
    letter.segments = repair_greetings(letter.segments)
    letter.segments = merge_orphan_chinese(letter.segments)
    return letter


# Translator working notes also appear inline in the body (not only as ``[^n]``
# definitions); they must not reach the reading pane.
BODY_NOTE = re.compile(
    r"^(肖良版|共读版|参照|参考\s*DeepL|经讨论|为使表意|斟酌修改为|译文（|译者注)"
)


def drop_body_notes(segments: list[Segment], notes: list[tuple[str, str]]) -> list[Segment]:
    out: list[Segment] = []
    for seg in segments:
        text = (seg.zh or seg.en).strip()
        if text and BODY_NOTE.match(text):
            notes.append(("inline", text))
            continue
        out.append(seg)
    return out


def merge_orphan_chinese(segments: list[Segment]) -> list[Segment]:
    """Fold Chinese with no English counterpart into the previous segment.

    The translators sometimes split one English paragraph into several Chinese
    paragraphs (lists, enumerations, emphasis lines). Merging keeps reading
    order and guarantees no Chinese text is lost.
    """
    out: list[Segment] = []
    for seg in segments:
        if (
            seg.zh
            and not seg.en
            and seg.kind not in {"heading", "rule", "table"}
            and out
            and out[-1].zh
            and out[-1].kind not in {"heading", "rule", "table"}
        ):
            out[-1].zh = out[-1].zh.rstrip() + "\n\n" + seg.zh.strip()
            continue
        out.append(seg)
    return out


def repair_greetings(segments: list[Segment]) -> list[Segment]:
    """Restore an English greeting that the corpus lost to a footnote line."""
    out: list[Segment] = []
    seen_en_greeting = False
    for seg in segments:
        if seg.en and seg.en.strip().strip("*").strip() in (
            "To the Shareholders of Berkshire Hathaway Inc.:",
            "To the Stockholders of Berkshire Hathaway Inc.:",
        ):
            seen_en_greeting = True
        if (
            not seg.en
            and seg.zh
            and GREETING_ZH.match(seg.zh.strip().strip("*").strip())
            and not seen_en_greeting
        ):
            seg.en = GREETING_EN
            seen_en_greeting = True
        out.append(seg)
    return out


def find_pair_target(segments: list[Segment]) -> Segment | None:
    """Nearest preceding English paragraph still missing its Chinese twin.

    Section rules are crossed on purpose: the corpus occasionally places the
    ``---`` divider *between* an English paragraph and its translation, and
    breaking there would leave the translation stranded.
    """
    for seg in reversed(segments):
        if seg.kind in {"heading", "table"}:
            return None
        if seg.kind == "rule":
            continue
        if seg.zh:
            continue
        if seg.en:
            return seg
    return None


def kinds_for_en(kind: str) -> str:
    return {"list": "list", "quote": "quote"}.get(kind, "para")


def kinds_for_zh(kind: str) -> str:
    return {"list": "list", "quote": "quote"}.get(kind, "para")


# ------------------------------------------------------------------- rendering


def render(letter: Letter, lang: str) -> str:
    # A leading rule would render as a stray horizontal line under the title.
    segs = list(letter.segments)
    while segs and segs[0].kind == "rule" and not (segs[0].en or segs[0].zh):
        segs.pop(0)

    out: list[str] = []
    for seg in segs:
        text = seg.en if lang == "en" else seg.zh
        if seg.kind == "rule":
            if lang == "en":
                out.append("---")
            continue
        if seg.kind == "table":
            # Schedules appear on both sides: numbers and line items are left
            # verbatim, and the reading page flags this once per letter.
            out.append(seg.en)
            continue
        if not text:
            continue
        out.append(text)
    return "\n\n".join(out).strip() + "\n"


def front_matter(letter: Letter, lang: str) -> str:
    meta = letter.meta
    has_zh = any(s.zh for s in letter.segments)
    has_table = any(s.kind == "table" for s in letter.segments)
    today = dt.date.today().isoformat()

    if lang == "en":
        rows = [
            ("年份", letter.year),
            ("标题", meta.get("title") or f"{letter.year} Letter to Berkshire Shareholders"),
            ("作者", meta.get("author") or "Warren Buffett"),
            ("原始发布日期", meta.get("published") or "未标注"),
            ("英文原文来源", meta.get("source_url") or "未标注"),
            ("语种", "en"),
            ("是否完整收录", "是（来自项目内对照稿的英文部分）"),
            ("表格与附录", "保留原样" if has_table else "无表格"),
            ("最后更新时间", meta.get("published") or today),
        ]
    else:
        rows = [
            ("年份", letter.year),
            ("标题", meta.get("title") or f"{letter.year} Letter to Berkshire Shareholders"),
            ("中文译文来源", meta.get("translator") or "未标注"),
            ("整理", meta.get("editor") or "未标注"),
            ("校译", meta.get("proofreader") or meta.get("reviser") or "未标注"),
            ("原始发布日期", meta.get("published") or "未标注"),
            ("英文原文来源", meta.get("source_url") or "未标注"),
            ("语种", "zh"),
            ("是否完整收录", "是" if has_zh else "否（缺少中文）"),
            ("表格与附录", "表格保留英文原样，未逐格翻译" if has_table else "无表格"),
            ("最后更新时间", today),
        ]

    lines = ["---"]
    for key, value in rows:
        v = str(value).replace('"', "'")
        lines.append(f'{key}: "{v}"')
    lines.append("---")
    return "\n".join(lines) + "\n"


def build(src: Path, out: Path, only: list[int] | None = None) -> dict:
    files = sorted(src.glob("*_Letter_to_Berkshire_Shareholders.md"))
    if not files:
        raise SystemExit(f"no letters found in {src}")

    index: list[dict] = []
    content_dir = out / "content"
    content_dir.mkdir(parents=True, exist_ok=True)

    for f in files:
        letter = parse_letter(f)
        if only and letter.year not in only:
            continue

        year_dir = content_dir / str(letter.year)
        year_dir.mkdir(parents=True, exist_ok=True)

        en_md = front_matter(letter, "en") + "\n" + render(letter, "en")
        zh_md = front_matter(letter, "zh") + "\n" + render(letter, "zh")
        (year_dir / "en.md").write_text(en_md, encoding="utf-8")
        (year_dir / "zh.md").write_text(zh_md, encoding="utf-8")
        (year_dir / "letter.json").write_text(
            json.dumps(
                {
                    "year": letter.year,
                    "meta": letter.meta,
                    "segments": [
                        {"kind": s.kind, "en": s.en, "zh": s.zh}
                        for s in letter.segments
                        if s.kind != "rule" or s.en or s.zh
                    ],
                    "footnotes": [{"label": l, "text": t} for l, t in letter.footnotes],
                    "notes": [{"label": l, "text": t} for l, t in letter.notes],
                },
                ensure_ascii=False,
            ),
            encoding="utf-8",
        )

        en_chars = sum(len(s.en) for s in letter.segments)
        zh_chars = sum(len(s.zh) for s in letter.segments)
        headings = [re.sub(r"^#+\s*", "", s.en or s.zh) for s in letter.segments if s.kind == "heading"]

        index.append(
            {
                "year": letter.year,
                "title": letter.meta.get("title") or f"{letter.year} Letter to Berkshire Shareholders",
                "author": letter.meta.get("author") or "Warren Buffett",
                "publishedDate": letter.meta.get("published") or "",
                "sourceUrl": letter.meta.get("source_url") or "",
                "translator": letter.meta.get("translator") or "",
                "editor": letter.meta.get("editor") or "",
                "proofreader": letter.meta.get("proofreader") or letter.meta.get("reviser") or "",
                "hasEnglish": en_chars > 0,
                "hasChinese": zh_chars > 0,
                "enChars": en_chars,
                "zhChars": zh_chars,
                "hasTable": any(s.kind == "table" for s in letter.segments),
                "headings": headings[:60],
            }
        )

    index.sort(key=lambda r: r["year"])

    # Full-text search index: one entry per paired paragraph, so the browser can
    # find "浮存金" in the Chinese side and show the English counterpart.
    search_rows: list[dict] = []
    for rec in index:
        year = rec["year"]
        data = json.loads((content_dir / str(year) / "letter.json").read_text(encoding="utf-8"))
        all_segments = list(data["segments"])
        for i, seg in enumerate(all_segments):
            if seg["kind"] in {"rule"}:
                continue
            search_rows.append(
                {
                    "y": year,
                    "i": i,
                    "k": seg["kind"],
                    "en": re.sub(r"\s+", " ", seg["en"] or "")[:1600],
                    "zh": re.sub(r"\s+", " ", seg["zh"] or "")[:1600],
                }
            )
        for note_i, fn in enumerate(data.get("footnotes", [])):
            search_rows.append(
                {
                    "y": year,
                    "i": note_i,
                    "f": note_i,
                    "k": "footnote",
                    "en": re.sub(r"\s+", " ", fn["text"] or "")[:1600],
                    "zh": "",
                }
            )
    (out / "data").mkdir(parents=True, exist_ok=True)
    (out / "data" / "letters.json").write_text(
        json.dumps(
            {
                "generatedAt": dt.datetime.now().isoformat(timespec="seconds"),
                "count": len(index),
                "letters": index,
            },
            ensure_ascii=False,
            indent=2,
        ),
        encoding="utf-8",
    )
    (out / "data" / "search.json").write_text(
        json.dumps({"count": len(search_rows), "rows": search_rows}, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )
    return {
        "count": len(index),
        "years": [r["year"] for r in index],
        "segments": len(search_rows),
    }


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--src", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--only", default="")
    args = ap.parse_args()

    only = [int(y) for y in args.only.split(",") if y.strip()] if args.only else None
    result = build(Path(args.src).expanduser(), Path(args.out).expanduser(), only)
    print(json.dumps(result, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
