#!/usr/bin/env python3
"""Convert a Word-generated Berkshire shareholders-letter HTML into clean Markdown.

Usage: en_from_html.py <input.html> <output.md> [--year 1990]

Why a custom converter
----------------------
Berkshire's 1977-1997 letters are Microsoft Word "HTML" exports with markup that
is hostile to generic converters:

  * markup is mis-nested: ``<B><P>text</B></P>``
  * section headings are plain paragraphs where the whole text is bold
  * a heading may be glued to the end of the previous paragraph after ``<BR>``
  * earnings tables exist in two forms: ``<PRE>`` with dotted leaders, or
    real ``<TABLE>`` used purely for column layout
  * a Google Analytics ``<script>`` block is injected at the top

So we parse the tree, flatten each block into visual lines (``<BR>`` = line
break), classify every line as mono / heading / paragraph, and emit Markdown
that preserves reading order.
"""

from __future__ import annotations

import argparse
import re
import sys
from html.parser import HTMLParser

VOID = {"br", "hr", "img", "meta", "link", "input", "col", "area", "base", "param", "source", "wbr"}
SKIP = {"script", "style", "head", "title", "meta", "link"}
BLOCK = {"p", "div", "center", "h1", "h2", "h3", "h4", "h5", "h6", "pre", "table", "ul", "ol"}
STRUCT = {"pre", "table", "ul", "ol"}
AUTOCLOSE = {"p", "li", "td", "th", "tr"}

LEADER_LINE = re.compile(r"^(?P<label>.*?)\s*\.{3,}\s*(?P<value>\S.*)$")
SENTENCE_END = re.compile(r"[.!?。！？]\s*$")


def clean_spaces(text: str) -> str:
    return re.sub(r"[ \t]+", " ", text.replace("\xa0", " "))


class Node:
    __slots__ = ("tag", "attrs", "text", "children")

    def __init__(self, tag: str = "root", attrs=None):
        self.tag = tag
        self.attrs = dict(attrs or {})
        self.text: list[str] = []
        self.children: list[Node] = []

    def plain(self) -> str:
        parts = list(self.text)
        for c in self.children:
            parts.append(c.plain())
        return "".join(parts)


class TreeBuilder(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.root = Node()
        self.stack: list[Node] = [self.root]
        self.skip = 0

    def handle_starttag(self, tag, attrs):
        tag = tag.lower()
        if tag in SKIP:
            if tag not in VOID:
                self.skip += 1
            return
        if self.skip:
            return
        if tag in AUTOCLOSE:
            while len(self.stack) > 1 and self.stack[-1].tag in AUTOCLOSE:
                self.stack.pop()
        node = Node(tag, attrs)
        self.stack[-1].children.append(node)
        if tag not in VOID:
            self.stack.append(node)

    def handle_startendtag(self, tag, attrs):
        tag = tag.lower()
        if self.skip or tag in SKIP:
            return
        self.stack[-1].children.append(Node(tag, attrs))

    def handle_endtag(self, tag):
        tag = tag.lower()
        if tag in SKIP:
            self.skip = max(0, self.skip - 1)
            return
        if self.skip:
            return
        for i in range(len(self.stack) - 1, 0, -1):
            if self.stack[i].tag == tag:
                del self.stack[i:]
                return

    def handle_data(self, data):
        if not self.skip:
            self.stack[-1].text.append(data)


# --------------------------------------------------------------- inline lines


class Line:
    """One visual line inside a block: text plus how much of it was bold."""

    __slots__ = ("chars", "bold")

    def __init__(self):
        self.chars: list[tuple[str, bool]] = []
        self.bold = False

    def add(self, text: str, bold: bool):
        self.chars.extend((ch, bold) for ch in text)

    def text(self) -> str:
        return "".join(ch for ch, _ in self.chars)


def block_lines(node: Node, bold: bool = False) -> list[Line]:
    """Flatten a block element into visual lines, honouring <BR> and <PRE>."""
    lines: list[Line] = [Line()]

    def walk(n: Node, bold: bool):
        tag = n.tag
        if tag == "br":
            lines.append(Line())
            return
        if tag in {"b", "strong"}:
            bold = True
        if tag == "pre":
            # PRE blocks carry their own newlines and must keep them.
            for i, seg in enumerate(n.plain().split("\n")):
                if i:
                    lines.append(Line())
                lines[-1].add(seg, True)
            return
        for chunk in n.text:
            lines[-1].add(chunk, bold)
        for c in n.children:
            walk(c, bold)

    for chunk in node.text:
        lines[-1].add(chunk, bold)
    for child in node.children:
        walk(child, bold)

    for line in lines:
        raw = line.text()
        stripped = raw.strip()
        line.bold = bool(stripped) and all(
            b for ch, b in line.chars if not ch.isspace()
        )
    return lines


def join_text(lines: list[Line]) -> str:
    chunks = [clean_spaces(l.text()).strip() for l in lines]
    chunks = [c for c in chunks if c]
    if not chunks:
        return ""
    out = chunks[0]
    for c in chunks[1:]:
        if out.endswith("-") and c[:1].islower():
            out = out[:-1] + c
        else:
            out += " " + c
    return re.sub(r"\s+", " ", out).strip()


def is_heading(text: str) -> bool:
    t = text.strip()
    if len(t) < 3 or len(t) > 120:
        return False
    # Bold bullet glyphs ("o", "-", "*") are list markers, not headings.
    if not re.search(r"[A-Za-z]{2}", t):
        return False
    if t.isupper():
        return True
    if t.endswith(":") and len(t) < 80:
        return True
    if SENTENCE_END.search(t):
        return False
    if re.match(r"^[\(\[]?\d", t):
        return False
    # A bold paragraph that does not end a sentence is a section heading.
    return True


# ----------------------------------------------------------------- structural


def pre_to_markdown(text: str) -> str:
    lines = [clean_spaces(l).rstrip() for l in text.replace("\r", "").split("\n")]
    while lines and not lines[0].strip():
        lines.pop(0)
    while lines and not lines[-1].strip():
        lines.pop()
    if len(lines) < 2 or not any(l.strip() for l in lines):
        return ""
    return "```text\n" + "\n".join(realign_leaders(lines)) + "\n```"


def realign_leaders(lines: list[str]) -> list[str]:
    """Word faked right-aligned columns with runs of dots; restore alignment.

    Two fixes:
      1. dotted leaders become padded label columns
      2. numeric tokens are right-aligned into fixed-width cells so the
         monospace block reads like the printed table
    """
    parsed = [LEADER_LINE.match(l) for l in lines]
    labels = [m.group("label").strip() for m in parsed if m]
    if not labels:
        return lines
    width = min(54, max(len(l) for l in labels) + 2)

    CELL = 12
    NUMERIC = re.compile(r"^[\(\[]?[$+\-]?[\d,\.]+[\)\]%]?[*,]?$")

    def align_values(values: str) -> str:
        tokens = values.split()
        if not tokens:
            return ""
        cells = []
        for tok in tokens:
            cells.append(tok.rjust(CELL) if NUMERIC.match(tok) else " " + tok)
        return "".join(cells)

    out = []
    for line, m in zip(lines, parsed):
        if not m:
            out.append(line.rstrip())
            continue
        label = m.group("label").strip()
        values = align_values(m.group("value"))
        if not values:
            out.append(label)
        else:
            out.append(label.ljust(width) + values.lstrip(" "))
    return out


def table_to_markdown(table: Node) -> str:
    rows: list[list[str]] = []

    def walk(n: Node):
        for c in n.children:
            if c.tag == "tr":
                cells = []
                for cell in c.children:
                    if cell.tag in {"td", "th"}:
                        # A cell may itself hold <BR>-separated lines.
                        inner = join_text(block_lines(cell))
                        cells.append(clean_spaces(inner).strip())
                    elif cell.tag == "table":
                        pass
                if any(cells):
                    rows.append(cells)
            elif c.tag != "table":
                walk(c)

    walk(table)
    if len(rows) < 2:
        return ""

    width = max(len(r) for r in rows)
    norm = [r + [""] * (width - len(r)) for r in rows]

    def cell(v: str) -> str:
        v = re.sub(r"\s+", " ", v).replace("|", "\\|").strip()
        return v if v else " "

    out = ["| " + " | ".join(cell(v) for v in norm[0]) + " |"]
    out.append("| " + " | ".join("---" for _ in range(width)) + " |")
    for r in norm[1:]:
        out.append("| " + " | ".join(cell(v) for v in r) + " |")
    return "\n".join(out)


def list_to_markdown(lst: Node) -> str:
    items = []
    for c in lst.children:
        if c.tag == "li":
            t = join_text(block_lines(c))
            if t:
                items.append(t)
    return "\n".join(f"- {i}" for i in items)


# -------------------------------------------------------------------- emitter


def emit_block(node: Node, out: list[str], bold: bool = False):
    """Classify a block element's lines and append Markdown blocks."""
    lines = block_lines(node, bold)
    # A block can hold: leading text, a heading-only line, trailing text.
    group: list[Line] = []

    def flush():
        if group:
            t = join_text(group)
            if t:
                out.append(t)
            group.clear()

    for line in lines:
        text = re.sub(r"\s+", " ", clean_spaces(line.text())).strip()
        if not text:
            flush()
            continue
        if line.bold and is_heading(text):
            flush()
            out.append(f"## {text}")
            continue
        group.append(line)
    flush()


def walk(node: Node, out: list[str], bold: bool = False):
    for child in node.children:
        tag = child.tag
        if tag == "pre":
            md = pre_to_markdown(child.plain())
            if md:
                out.append(md)
            elif join_text(block_lines(child)).strip():
                out.append(join_text(block_lines(child)))
        elif tag == "table":
            md = table_to_markdown(child)
            if md:
                out.append(md)
        elif tag in {"ul", "ol"}:
            md = list_to_markdown(child)
            if md:
                out.append(md)
        elif tag in BLOCK:
            emit_block(child, out, bold)
            walk(child, out, bold)
        elif tag in {"b", "strong"}:
            walk(child, out, True)
        else:
            walk(child, out, bold)


def convert(source: str) -> str:
    builder = TreeBuilder()
    builder.feed(source)
    builder.close()
    blocks: list[str] = []
    walk(builder.root, blocks)
    text = "\n\n".join(b for b in blocks if b.strip())
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip() + "\n"


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("src")
    ap.add_argument("dst")
    ap.add_argument("--year", type=int, default=0)
    args = ap.parse_args()

    raw = open(args.src, "rb").read()
    for enc in ("utf-8", "cp1252", "latin-1"):
        try:
            source = raw.decode(enc)
            break
        except UnicodeDecodeError:
            continue
    else:
        source = raw.decode("utf-8", "replace")

    md = convert(source)
    open(args.dst, "w", encoding="utf-8").write(md)
    print(f"{args.year or args.src}: {len(md)} chars -> {args.dst}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
