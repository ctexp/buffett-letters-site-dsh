#!/usr/bin/env python3
"""Convert a Berkshire shareholders-letter PDF into structured Markdown.

Usage:
    en_from_pdf.py <input.pdf> <output.md> [--year 2004]

Requires PyMuPDF:  pip install pymupdf

Why not ``pymupdf4llm`` / ``pdftotext``
--------------------------------------
Berkshire PDFs are laid out like printed pages, not like documents:

* paragraphs are hard-wrapped and separated by a slightly larger leading gap,
  with the first line indented;
* printed "schedules" (earnings tables, the S&P performance table) are aligned
  with **runs of dot leaders**, not with table borders, so a naive extractor
  turns them into a wall of dots;
* running furniture repeats on every page ("BERKSHIRE HATHAWAY INC.", folios).

So structure is reconstructed from geometry:

1. group text lines into visual rows (same baseline within a page);
2. merge currency prefixes and split numeric columns by right-edge anchors;
3. detect leader-table regions and rebuild them as GFM tables with headers;
4. join the remaining rows into paragraphs, breaking on leading gap, indent,
   or vertical whitespace jump.
"""

from __future__ import annotations

import argparse
import re
import sys
from dataclasses import dataclass, field

import pymupdf

DOT_ONLY = re.compile(r"^[\.\s]+$")
DOTS_IN = re.compile(r"\.{4,}|(?:\.\s){4,}")
TRAILING_DOTS = re.compile(r"\s*(?:\.\s*){4,}\s*$")
RULE = re.compile(r"^[\s\-=_]{6,}$")
PAGE_NO = re.compile(r"^\d{1,3}$")
FURNITURE = re.compile(
    r"^(berkshire hathaway inc\.?|berkshire hathaway inc\.? and subsidiaries|"
    r"chairman'?s letter.*|annual report.*|performance vs\.? the s&p 500.*)$",
    re.I,
)
SENTENCE_END = re.compile(r"[.!?:;\"”']\s*$")
NUMERIC = re.compile(r"^[\(\[]?[$+\-–−]?\s?[\d,\.]*\d[\d,\.]*[\)\]]?[%*]*$")
NUMERICISH = re.compile(r"^[\d,\.\(\)\]\[%$+\-–−*]*\d[\d,\.\(\)\]\[%$+\-–−*]*$")
BOLD_FLAG = 2 ** 4

CURRENCY_PREFIX = {"$", "US$", "€", "£", "¥", "("}
ORDINAL_SUFFIX = {"st", "nd", "rd", "th"}
NO_SPACE_BEFORE = {".", ",", ";", ":", "!", "?", ")", "]", "%", "”", "’", "''", "\"", "'"}
NO_SPACE_AFTER = {"(", "[", "“", "‘", "$", "€", "£", "¥"}


@dataclass
class Word:
    text: str
    x0: float
    x1: float
    bold: bool
    size: float


@dataclass
class Row:
    page: int
    y: float
    words: list[Word] = field(default_factory=list)

    def text(self) -> str:
        return smart_join(self.words)

    @property
    def x0(self) -> float:
        return min(w.x0 for w in self.words)

    @property
    def x1(self) -> float:
        return max(w.x1 for w in self.words)

    @property
    def size(self) -> float:
        return max(w.size for w in self.words)

    @property
    def bold(self) -> bool:
        body = [w for w in self.words if w.text.strip()]
        return bool(body) and all(w.bold for w in body)


def smart_join(words: list[Word]) -> str:
    out = ""
    prev: Word | None = None
    for w in words:
        t = w.text
        if not out:
            out = t
        elif t in ORDINAL_SUFFIX and prev is not None and NUMERICISH.match(prev.text):
            out += t
        elif t in NO_SPACE_BEFORE:
            out += t
        elif out.endswith(tuple(NO_SPACE_AFTER)) or prev and prev.text in NO_SPACE_AFTER:
            out += t
        else:
            out += " " + t
        prev = w
    return out.strip()


def merge_currency(words: list[Word]) -> list[Word]:
    """'$' + '9,020' are separate spans; glue them so columns stay intact."""
    merged: list[Word] = []
    i = 0
    while i < len(words):
        w = words[i]
        if (
            w.text in CURRENCY_PREFIX
            and i + 1 < len(words)
            and NUMERICISH.match(words[i + 1].text)
            and words[i + 1].x0 - w.x1 < 12
        ):
            nxt = words[i + 1]
            merged.append(Word(w.text + nxt.text, w.x0, nxt.x1, w.bold and nxt.bold, w.size))
            i += 2
            continue
        merged.append(w)
        i += 1
    return merged


def collect_rows(doc) -> list[Row]:
    rows: list[Row] = []
    for pno, page in enumerate(doc):
        page_rows: list[Row] = []
        for block in page.get_text("dict")["blocks"]:
            if block.get("type") != 0:
                continue
            for line in block.get("lines", []):
                line_words: list[Word] = []
                for span in line["spans"]:
                    txt = span["text"]
                    if not txt.strip():
                        continue
                    bold = bool(span["flags"] & BOLD_FLAG) or "bold" in span["font"].lower()
                    sx0, sx1 = span["bbox"][0], span["bbox"][2]
                    span_w = max(sx1 - sx0, 1e-6)
                    n = max(len(txt), 1)
                    for m in re.finditer(r"\S+", txt):
                        x0 = sx0 + (m.start() / n) * span_w
                        x1 = sx0 + (m.end() / n) * span_w
                        line_words.append(Word(m.group(0), x0, x1, bold, span["size"]))
                if not line_words:
                    continue
                line_words = merge_currency(line_words)
                target = None
                for r in page_rows:
                    if abs(r.y - line["bbox"][1]) < 3.0:
                        target = r
                        break
                if target is None:
                    target = Row(pno, line["bbox"][1])
                    page_rows.append(target)
                target.words.extend(line_words)
        page_rows.sort(key=lambda r: r.y)
        for r in page_rows:
            r.words.sort(key=lambda w: w.x0)
        rows.extend(page_rows)
    return rows


# ----------------------------------------------------------- table rebuilding


def is_leader_row(row: Row) -> bool:
    return bool(DOTS_IN.search(row.text() + " "))


def cluster_anchors(values: list[float], tol: float = 14.0) -> list[float]:
    if not values:
        return []
    vals = sorted(values)
    groups = [[vals[0]]]
    for v in vals[1:]:
        if v - groups[-1][-1] <= tol:
            groups[-1].append(v)
        else:
            groups.append([v])
    return [sum(g) / len(g) for g in groups]


def nearest_anchor(x1: float, anchors: list[float]) -> int:
    return min(range(len(anchors)), key=lambda i: abs(anchors[i] - x1))


def split_at_dots(row: Row) -> tuple[list[Word], list[Word], bool]:
    """Split a leader row at its dot run: (label words, value words, had_dots)."""
    dot_idx = [i for i, w in enumerate(row.words) if DOT_ONLY.match(w.text) and "." in w.text]
    if dot_idx:
        cut = dot_idx[-1] + 1
        return row.words[:dot_idx[0]], row.words[cut:], True
    return [], [w for w in row.words if not DOT_ONLY.match(w.text)], False


def header_cells(rows: list[Row], start: int, anchors: list[float], left: float) -> list[str]:
    """Collect column captions from the rows immediately above a table.

    Captions are often stacked over several short lines ("Annual Percentage
    Change in Per-Share Market Value of Berkshire"). We stack them top-down per
    column, and ignore unit captions such as "(in $ millions)".
    """
    cols: list[list[str]] = [[] for _ in anchors]
    for k in range(1, min(6, start + 1)):
        row = rows[start - k]
        if is_leader_row(row):
            break
        if row.page != rows[start].page or rows[start].y - row.y > 70:
            break
        words = [w for w in row.words if not DOT_ONLY.match(w.text)]
        if not words:
            continue
        text = row.text()
        if re.match(r"^\(?\s*in\s+[$€£¥]", text) or re.match(r"^\(\s*\$", text):
            continue
        if len(words) > 14 or SENTENCE_END.search(text):
            break
        if row.x1 < anchors[0] - 60:
            continue
        per_col: list[list[str]] = [[] for _ in anchors]
        for w in words:
            if (w.x0 + w.x1) / 2 < anchors[0] - 34:
                continue
            per_col[nearest_anchor(w.x1, anchors)].append(w.text)
        for i, ws in enumerate(per_col):
            if ws:
                cols[i].insert(0, " ".join(ws))

    out = [" ".join(c).strip() for c in cols]
    if sum(1 for c in out if re.search(r"[A-Za-z0-9]", c)) < max(2, len(anchors) // 2):
        return []
    return out


def render_leader_table(rows: list[Row], start: int, end: int, left: float) -> str:
    block = [r for r in rows[start:end] if r.text()]
    if not block:
        return ""

    # Column anchors come from the values only; the label column is identified
    # by the dot run that Word used to fake right alignment.
    values: list[float] = []
    for r in block:
        _, vals, had_dots = split_at_dots(r)
        if had_dots:
            values.extend(w.x1 for w in vals if NUMERIC.match(w.text))
    anchors = cluster_anchors(values)

    if len(anchors) < 2:
        lines = []
        for r in block:
            words = [w for w in r.words if not DOT_ONLY.match(w.text)]
            if not words:
                continue
            lines.append(TRAILING_DOTS.sub("", smart_join(words)))
        return "```text\n" + "\n".join(lines) + "\n```" if len(lines) > 1 else ""

    width = len(anchors)
    labels = header_cells(rows, start, anchors, left)
    if not labels:
        labels = [f"列 {i + 1}" for i in range(width)]

    out = ["| 项目 | " + " | ".join(l.replace("|", "\\|") for l in labels) + " |"]
    out.append("| --- | " + " | ".join("---:" for _ in range(width)) + " |")

    for r in block:
        label_words, val_words, had_dots = split_at_dots(r)
        if not had_dots:
            # e.g. a bold "Operating earnings .... $47,437" line may be emitted
            # as a separate row; fall back to anchoring positions.
            label_words = [w for w in r.words if (w.x0 + w.x1) / 2 < anchors[0] - 34]
            val_words = [w for w in r.words if (w.x0 + w.x1) / 2 >= anchors[0] - 34]
        cols: list[list[Word]] = [[] for _ in range(width)]
        for w in val_words:
            if not NUMERIC.match(w.text):
                # a stray label-ish token inside the value area: append to last col
                cols[-1].append(w)
                continue
            cols[nearest_anchor(w.x1, anchors)].append(w)
        label = TRAILING_DOTS.sub("", smart_join(label_words)).strip(" .")
        if not label or not any(cols):
            continue
        cells = [smart_join(c) for c in cols]
        out.append("| " + label.replace("|", "\\|") + " | " + " | ".join(c.replace("|", "\\|") for c in cells) + " |")
    return "\n".join(out) if len(out) > 2 else ""


def find_table_blocks(rows: list[Row]) -> list[tuple[int, int]]:
    blocks: list[tuple[int, int]] = []
    i = 0
    while i < len(rows):
        if is_leader_row(rows[i]):
            j = i
            while j < len(rows) and (is_leader_row(rows[j]) or not rows[j].text()):
                j += 1
            blocks.append((i, j))
            i = j
        else:
            i += 1
    return blocks


# ------------------------------------------------------- paragraph assembly


def is_heading(row: Row, body_size: float) -> bool:
    t = row.text().strip()
    if not t or len(t) > 130:
        return False
    if not re.search(r"[A-Za-z]{2}", t):
        return False
    if not row.bold:
        return False
    if SENTENCE_END.search(t) and not t.isupper():
        return False
    if NUMERIC.match(t):
        return False
    return row.size >= body_size - 0.6


def is_separator(row: Row) -> bool:
    t = row.text()
    return bool(t) and set(t.replace(" ", "")) <= {"*", "o", "-", "—", "·"} and len(t.replace(" ", "")) >= 4


def median(values: list[float]) -> float:
    if not values:
        return 0.0
    s = sorted(values)
    return s[len(s) // 2]


def convert(path: str) -> str:
    doc = pymupdf.open(path)
    raw_rows = collect_rows(doc)

    rows: list[Row] = []
    for r in raw_rows:
        t = re.sub(r"\s+", " ", r.text()).strip()
        if not t:
            continue
        if PAGE_NO.match(t):
            continue
        if FURNITURE.match(t) and len(t) < 60:
            continue
        if RULE.match(t) and not is_leader_row(r):
            continue
        rows.append(r)

    sizes = [w.size for r in rows[:400] for w in r.words if w.text.strip()]
    body_size = median(sizes) or 12.0
    left = median([r.x0 for r in rows]) or 70.0

    gaps = [
        cur.y - prev.y
        for prev, cur in zip(rows, rows[1:])
        if prev.page == cur.page and 0 < cur.y - prev.y < 60
    ]
    base_gap = median(gaps) or 12.0

    in_table: dict[int, tuple[int, int]] = {}
    for s, e in find_table_blocks(rows):
        for i in range(s, e):
            in_table[i] = (s, e)

    out: list[str] = []
    para: list[str] = []
    skip_until = -1

    def flush():
        if para:
            out.append(" ".join(para).strip())
            para.clear()

    for i, row in enumerate(rows):
        if i < skip_until:
            continue
        if i in in_table:
            s, e = in_table[i]
            flush()
            md = render_leader_table(rows, s, e, left)
            if md:
                out.append(md)
            skip_until = e
            continue

        t = row.text()
        if is_heading(row, body_size):
            flush()
            out.append(f"## {re.sub(r'[ ]+', ' ', t)}")
            continue
        if is_separator(row) or t.strip() in {"* * *", "* * * * *"}:
            flush()
            continue

        prev = rows[i - 1] if i else None
        new_para = not para
        if prev is not None and para:
            if prev.page != row.page:
                if row.x0 > left + 6:
                    new_para = True
            else:
                gap = row.y - prev.y
                indented = row.x0 > left + 6 and prev.x0 <= left + 6
                if gap > base_gap * 1.55 or indented or (
                    SENTENCE_END.search(prev.text()) and row.x0 > left + 6
                ):
                    new_para = True
        if new_para:
            flush()
        if para and para[-1].endswith("-") and t[:1].islower():
            para[-1] = para[-1][:-1] + t
        else:
            para.append(t)
    flush()

    text = "\n\n".join(b for b in out if b.strip())
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip() + "\n"


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("src")
    ap.add_argument("dst")
    ap.add_argument("--year", type=int, default=0)
    args = ap.parse_args()
    md = convert(args.src)
    open(args.dst, "w", encoding="utf-8").write(md)
    print(f"{args.year or args.src}: {len(md)} chars -> {args.dst}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
