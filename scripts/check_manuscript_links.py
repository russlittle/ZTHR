#!/usr/bin/env python3
"""
Deterministic freshness & cross-reference gate for ZTHR v2.0 manuscripts (B4, B14).
"""
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
REG = json.loads((ROOT / "registry" / "ecosystem.json").read_text(encoding="utf-8"))
VALID_IDS = {p["id"] for p in REG["patterns"]}
SHA = REG["canonical_sha256"]

SINGLE_ID_RE = re.compile(r"`([CIBP]\d+)`")
RANGE_ID_RE = re.compile(r"`([CIBP]\d+)[–-]([CIBP]\d+)`")

def main() -> int:
    errors = []
    checked = 0
    total_refs = 0
    for md_path in sorted((ROOT / "manuscripts").glob("*.md")):
        checked += 1
        text = md_path.read_text(encoding="utf-8")
        if SHA not in text:
            errors.append(f"{md_path.name}: stale or missing canonical SHA-256 ({SHA[:12]})")
        for m in SINGLE_ID_RE.finditer(text):
            pid = m.group(1)
            total_refs += 1
            if pid not in VALID_IDS:
                errors.append(f"{md_path.name}: unknown pattern citation `{pid}`")
        for m in RANGE_ID_RE.finditer(text):
            a, b = m.group(1), m.group(2)
            total_refs += 2
            if a not in VALID_IDS:
                errors.append(f"{md_path.name}: unknown range start `{a}`")
            if b not in VALID_IDS:
                errors.append(f"{md_path.name}: unknown range end `{b}`")

    if errors:
        print("MANUSCRIPT LINK & FRESHNESS CHECK: FAIL", file=sys.stderr)
        for e in errors:
            print(f"  - {e}", file=sys.stderr)
        return 1

    print(f"MANUSCRIPT LINK & FRESHNESS CHECK: PASS ({checked} files, {total_refs} citations, SHA-256={SHA[:12]})")
    return 0

if __name__ == "__main__":
    raise SystemExit(main())
