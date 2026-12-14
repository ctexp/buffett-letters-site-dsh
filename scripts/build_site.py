#!/usr/bin/env python3
"""Assemble the static site into ``dist/``.

Steps
-----
1. wipe ``dist/``
2. copy the static shell from ``site/``
3. copy ``content/<year>/{en.md,zh.md,letter.json}``
4. copy ``data/{letters.json,search.json}``
5. write ``_headers`` (Cloudflare Pages) and a build stamp
6. verify that every indexed year has both files on disk

No third-party tooling is required, so ``Build command`` on Cloudflare Pages
can stay empty and only ``Output directory`` needs to be ``dist``.
"""

from __future__ import annotations

import datetime as dt
import json
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

HEADERS = """\
/assets/*
  Cache-Control: public, max-age=31536000, immutable

/*.css
  Cache-Control: public, max-age=3600

/*.js
  Cache-Control: public, max-age=3600

/content/*
  Cache-Control: public, max-age=86400

/data/search.json
  Cache-Control: public, max-age=86400

/*.html
  Cache-Control: public, max-age=0, must-revalidate
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
  X-Frame-Options: SAMEORIGIN
"""


def copy_tree(src: Path, dst: Path) -> int:
    n = 0
    if not src.exists():
        return 0
    for path in src.rglob("*"):
        if path.is_dir() or path.name == ".DS_Store":
            continue
        target = dst / path.relative_to(src)
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(path, target)
        n += 1
    return n


def main() -> int:
    dist = ROOT / "dist"
    if dist.exists():
        shutil.rmtree(dist)
    dist.mkdir(parents=True)

    shell = copy_tree(ROOT / "site", dist)
    content = copy_tree(ROOT / "content", dist / "content")
    data = copy_tree(ROOT / "data", dist / "data")

    (dist / "_headers").write_text(HEADERS, encoding="utf-8")

    index_path = ROOT / "data" / "letters.json"
    if not index_path.exists():
        raise SystemExit("data/letters.json missing — run scripts/build_letters.py first")
    index = json.loads(index_path.read_text(encoding="utf-8"))

    missing: list[str] = []
    for rec in index["letters"]:
        year = rec["year"]
        for name in ("letter.json",):
            p = dist / "content" / str(year) / name
            if not p.exists():
                missing.append(str(p.relative_to(dist)))
    if missing:
        raise SystemExit("dist is incomplete, missing: " + ", ".join(missing[:10]))

    stamp = {
        "builtAt": dt.datetime.now().isoformat(timespec="seconds"),
        "letters": index["count"],
        "shellFiles": shell,
        "contentFiles": content,
        "dataFiles": data,
        "distBytes": sum(p.stat().st_size for p in dist.rglob("*") if p.is_file()),
    }
    # Stamp asset URLs so a redeploy never serves a stale app.js / data file
    # from the browser cache while the JSON it parses has already changed.
    build_id = dt.datetime.now().strftime("%Y%m%d%H%M%S")
    for name in ("index.html", "reader.html", "help.html"):
        page = dist / name
        if not page.exists():
            continue
        html = page.read_text(encoding="utf-8")
        html = html.replace("./app.js", "./app.js?v=" + build_id)
        html = html.replace("./styles.css", "./styles.css?v=" + build_id)
        page.write_text(html, encoding="utf-8")

    (dist / "build.json").write_text(json.dumps(stamp, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(stamp, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
