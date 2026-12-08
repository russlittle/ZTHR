#!/usr/bin/env python3
"""Render ZTHR canon markdown manuscripts into static on-site HTML pages under docs/papers/."""
from __future__ import annotations

import html
import pathlib
import re
import markdown

ROOT = pathlib.Path(__file__).resolve().parent.parent
MANUSCRIPTS = ROOT / "manuscripts"
OUT_DIR = ROOT / "docs" / "papers"

PAPERS = [
    {
        "slug": "series-overview",
        "tab": "Series Overview",
        "title": "ZTHR Series Overview — Zero Trust, High Reliability",
        "src": "ZTHR_Series_Overview_v2.0.md",
        "description": "Overview of the four-volume ZTHR Manufacturing Quality System (ZTHR I-IV, 114 patterns).",
    },
    {
        "slug": "zthr-i",
        "tab": "Paper I · Free Like a Puppy",
        "title": "ZTHR-I — Free Like a Puppy",
        "src": "ZTHR_I_Free_Like_a_Puppy_v2.0.md",
        "description": "A Pattern Language for Chartering, Sizing, Licensing, and Sustaining AI-Built Software (C1-C27).",
    },
    {
        "slug": "zthr-ii",
        "tab": "Paper II · Intent as the Datum",
        "title": "ZTHR-II — Intent as the Datum",
        "src": "ZTHR_II_Intent_as_the_Datum_v2.0.md",
        "description": "A Pattern Language for Turning Human Intent into Verifiable Software Specifications (I1-I28).",
    },
    {
        "slug": "zthr-iii",
        "tab": "Paper III · The Fixture Inversion",
        "title": "ZTHR-III — The Fixture Inversion",
        "src": "ZTHR_III_The_Fixture_Inversion_v2.0.md",
        "description": "A Pattern Language for Autonomous AI Software Factories and Falsification-Proven Quality (B1-B35).",
    },
    {
        "slug": "zthr-iv",
        "tab": "Paper IV · Shipped Is Not Done",
        "title": "ZTHR-IV — Shipped Is Not Done",
        "src": "ZTHR_IV_Shipped_Is_Not_Done_v2.0.md",
        "description": "A Pattern Language for Metrology Calibration, Live Commissioning, and Fleet Stewardship (P1-P24).",
    },
]


def slugify(text: str) -> str:
    clean = re.sub(r"<[^>]+>", "", text)
    clean = re.sub(r"[^a-zA-Z0-9\s-]", "", clean).strip().lower()
    return re.sub(r"[\s-]+", "-", clean) or "section"


def add_heading_ids_and_toc(body_html: str) -> tuple[str, list[tuple[int, str, str]]]:
    toc: list[tuple[int, str, str]] = []
    seen: dict[str, int] = {}

    def repl(match: re.Match[str]) -> str:
        level = int(match.group(1))
        inner = match.group(2)
        plain = html.unescape(re.sub(r"<[^>]+>", "", inner)).strip()
        base = slugify(plain)
        count = seen.get(base, 0) + 1
        seen[base] = count
        hid = base if count == 1 else f"{base}-{count}"
        if level in (2, 3):
            toc.append((level, hid, plain))
        return f'<h{level} id="{hid}">{inner}</h{level}>'

    updated = re.sub(r"<h([234])>(.*?)</h\1>", repl, body_html, flags=re.DOTALL)
    return updated, toc


def render_page(idx: int) -> None:
    paper = PAPERS[idx]
    md_text = (MANUSCRIPTS / paper["src"]).read_text(encoding="utf-8")
    body_html = markdown.markdown(
        md_text,
        extensions=["tables", "fenced_code", "sane_lists", "smarty"],
    )
    body_html, toc = add_heading_ids_and_toc(body_html)

    tabs_html = (
        '      <a class="paper-tab" href="/papers/">14 Station PDFs</a>\n'
        + "\n".join(
            f'      <a class="paper-tab" href="/papers/{p["slug"]}"'
            + (' aria-current="page"' if p["slug"] == paper["slug"] else "")
            + f'>{html.escape(p["tab"])}</a>'
            for p in PAPERS
        )
    )

    toc_items = "\n".join(
        f'        <li><a class="toc-h{lvl}" href="#{hid}">{html.escape(label)}</a></li>'
        for lvl, hid, label in toc
    )

    prev_link = (
        f'<a href="/papers/{PAPERS[idx - 1]["slug"]}">&larr; {html.escape(PAPERS[idx - 1]["tab"])}</a>'
        if idx > 0
        else '<a href="/papers/">&larr; All 14 Station Papers</a>'
    )
    next_link = (
        f'<a href="/papers/{PAPERS[idx + 1]["slug"]}">{html.escape(PAPERS[idx + 1]["tab"])} &rarr;</a>'
        if idx + 1 < len(PAPERS)
        else '<a href="/#artifacts">Back to ZTHR Overview &rarr;</a>'
    )

    gh_url = f"https://github.com/russlittle/ZTHR/blob/main/manuscripts/{paper['src']}"

    page = f"""<!doctype html>
<html lang="en" data-theme="light">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>{html.escape(paper["title"])} · ZTHR</title>
  <meta name="description" content="{html.escape(paper["description"])}" />
  <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500;600&family=Plus+Jakarta+Sans:wght@600;700;800&display=swap" />
  <link rel="stylesheet" href="/papers/manuscript.css" />
</head>
<body>
  <header class="top">
    <div class="top-in">
      <a class="brand" href="/">
        <span class="brand-mark">ZTHR</span>
        <span>Zero Trust, High Reliability</span>
      </a>
      <nav class="nav" aria-label="Primary">
        <a href="/">Overview</a>
        <a href="/papers/" aria-current="page">Papers</a>
        <a href="/plant">Plant</a>
        <a href="/line/">How It Works</a>
        <a href="/reference/">Reference App</a>
        <a href="/intent">Studio</a>
        <button class="icon-btn" id="themeBtn" type="button" aria-label="Switch to dark mode" title="Toggle light/dark mode">&#9790;</button>
      </nav>
    </div>
  </header>

  <div class="paper-switcher">
    <div class="paper-switcher-in">
      <div class="paper-tabs" role="navigation" aria-label="ZTHR Canon Papers">
{tabs_html}
      </div>
      <a class="source-link" href="{gh_url}" target="_blank" rel="noopener">Markdown Source on GitHub &nearr;</a>
    </div>
  </div>

  <main class="layout">
    <aside class="toc" aria-label="Table of Contents">
      <p class="toc-title">Contents</p>
      <ul>
{toc_items}
      </ul>
    </aside>

    <article class="article">
{body_html}
      <nav class="paper-footer" aria-label="Paper navigation">
        {prev_link}
        {next_link}
      </nav>
    </article>
  </main>

  <script src="/papers/manuscript.js" defer></script>
</body>
</html>
"""
    (OUT_DIR / f"{paper['slug']}.html").write_text(page, encoding="utf-8")


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    for i in range(len(PAPERS)):
        render_page(i)
    print(f"Rendered {len(PAPERS)} manuscripts into {OUT_DIR}")


if __name__ == "__main__":
    main()
