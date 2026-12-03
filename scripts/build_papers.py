#!/usr/bin/env python3
"""
Compiles all four aligned ZTHR v2.0 manuscripts + the Series Overview directly from
registry/ecosystem.json (B4: Single Source, Generated Mirrors; B14: Docs Derived From System).
"""
import json
from collections import OrderedDict
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
REG = json.loads((ROOT / "registry" / "ecosystem.json").read_text(encoding="utf-8"))
PAPERS_DIR = ROOT / "manuscripts"
PAPERS_DIR.mkdir(parents=True, exist_ok=True)
SHA = REG["canonical_sha256"]
SHORT_SHA = SHA[:12]


def group_by_family(vol_id: str):
    fams = OrderedDict()
    for p in REG["patterns"]:
        if p["volume"] == vol_id:
            fams.setdefault(p["family"], []).append(p)
    return fams


def render_pattern_block(p: dict) -> str:
    v1_tag = f" *(Published ZTHR v1: {p['v1_ref']})*" if p.get("v1_ref") else ""
    up = ", ".join(f"`{x}`" for x in p["upstream"]) if p["upstream"] else "Entry boundary"
    down = ", ".join(f"`{x}`" for x in p["downstream"]) if p["downstream"] else "Terminal / archive boundary"
    forces = (
        f"Balances {p['family'].lower()} rigor against delivery speed; skipping this boundary looks cheaper on day one "
        f"and compounds silently across downstream builds ({down})."
    )
    consequences = (
        f"Enforces **{p['one_line']}** Connects upstream from {up} and feeds downstream into {down}. "
        f"Adoption stage: **Stage {p['stage']}** · Primary roles: {', '.join(p['roles'])}."
    )
    return (
        f"### **Pattern {p['id']}. {p['name']}**{v1_tag}\n\n"
        f"**Problem.** {p['problem']}\n\n"
        f"**Forces.** {forces}\n\n"
        f"**Pattern.** {p['pattern']}\n\n"
        f"**Consequences.** {consequences}\n"
    )


def render_family_table(fams: OrderedDict) -> str:
    rows = ["| Family | Pattern Range | Count |", "| :--- | :--- | ---: |"]
    for fam, items in fams.items():
        rng = f"`{items[0]['id']}–{items[-1]['id']}`" if len(items) > 1 else f"`{items[0]['id']}`"
        rows.append(f"| {fam} | {rng} | {len(items)} |")
    return "\n".join(rows)


def render_appendix_index(vol_id: str) -> str:
    rows = ["| ID | Pattern | Family | Stage | In one line |", "| :--- | :--- | :--- | :---: | :--- |"]
    for p in REG["patterns"]:
        if p["volume"] == vol_id:
            rows.append(f"| `{p['id']}` | {p['name']} | {p['family']} | {p['stage']} | {p['one_line']} |")
    return "\n".join(rows)


def render_glossary(vol_id: str) -> str:
    rows = ["| Term | Volume | Meaning |", "| :--- | :---: | :--- |"]
    for g in REG["glossary"]:
        if g["vol"] == vol_id or vol_id == "ALL":
            rows.append(f"| **{g['term']}** | {g['vol']} | {g['def']} |")
    return "\n".join(rows)


def render_scorecard() -> str:
    rows = ["| ID | Shared Series Metric | What It Tests | Governing Patterns |", "| :---: | :--- | :--- | :--- |"]
    for s in REG["scorecard"]:
        pats = ", ".join(f"`{x}`" for x in s["patterns"])
        rows.append(f"| `{s['id']}` | **{s['metric']}** | {s['question']} | {pats} |")
    return "\n".join(rows)


def build_volume(vol_meta: dict, custom: dict) -> str:
    vid = vol_meta["id"]
    fams = group_by_family(vid)
    sec_num = 5
    fam_sections = []
    for fam_name, items in fams.items():
        body = "\n".join(render_pattern_block(p) for p in items)
        fam_sections.append(f"## **{sec_num}. {fam_name} (`{items[0]['id']}–{items[-1]['id']}`)**\n\n{body}")
        sec_num += 1

    fam_md = "\n---\n\n".join(fam_sections)
    s_auth = sec_num
    s_loops = sec_num + 1
    s_story = sec_num + 2
    s_people = sec_num + 3
    s_adopt = sec_num + 4
    s_eval = sec_num + 5
    s_lin = sec_num + 6
    s_not = sec_num + 7
    s_obj = sec_num + 8
    s_conc = sec_num + 9

    return f"""# **{vid} — {vol_meta['title']}**

## **{vol_meta['subtitle']}**

**{custom['deck']}**

Russ Little · Pattern paper · Unified Canon v2.0 · Dec 2, 2026  
Schema `ZTHR-QMS-2.0` · Canonical Registry SHA-256: `{SHORT_SHA}` · © 2026 Russ Little. Licensed under CC BY 4.0.  
Part of the four-volume **ZTHR Manufacturing Quality System** (*ZTHR I–IV*; series anchor DOI `{REG['series_anchor_doi']}`).

---

## **Abstract**

{custom['abstract']}

***Central proposition.*** *{custom['central_prop']}*

---

## **1. The problem: {custom['prob_title']}**

{custom['sec1']}

---

## **2. Principle one: {custom['p1_title']}**

{custom['sec2']}

---

## **3. Principle two: {custom['p2_title']}**

{custom['sec3']}

### **The review question**

> ***{vol_meta['review_question']}***

---

## **4. How to read the patterns**

Every pattern is stated in four parts—**Problem**, **Forces**, **Pattern**, and **Consequences**—independent of cloud provider, language, or model vendor. Global ID prefixes (`C`, `I`, `B`, `P`) keep cross-volume citations unambiguous across all 114 patterns in the ZTHR canon.

{render_family_table(fams)}

**Upstream seam received:** {custom['upstream_seam']}  
**Downstream artifact released:** `{vol_meta['artifact']}` — {custom['downstream_seam']}

---

{fam_md}

---

## **{s_auth}. Authority, boundaries, and structural denial**

{custom['authority']}

---

## **{s_loops}. Closed loops and system dynamics**

{custom['loops']}

---

## **{s_story}. Following the 4:55 receipt anchor thread through {vid}**

{custom['anchor_story']}

---

## **{s_people}. What changes for people**

{custom['people']}

---

## **{s_adopt}. Adopting {vid} in four stages**

{custom['stages']}

---

## **{s_eval}. How to evaluate it — unified series scorecard**

All four ZTHR volumes report against one shared six-metric executive scorecard so reuse economics, unit meters, intent completion, and recall latency stay comparable across the entire enterprise:

{render_scorecard()}

{custom['eval_extra']}

---

## **{s_lin}. Lineage**

{custom['lineage']}

---

## **{s_not}. What this language does not claim**

{custom['not_claimed']}

---

## **{s_obj}. Anticipated objections and open questions**

{custom['objections']}

---

## **{s_conc}. Conclusion**

{custom['conclusion']}

---

## **Appendix A. Canonical pattern index (`{vol_meta['prefix']}1–{vol_meta['prefix']}{vol_meta['count']}`)**

{render_appendix_index(vid)}

---

## **Appendix B. Glossary terms anchored in {vid}**

{render_glossary(vid)}

---

*Generated from `registry/ecosystem.json` (`ZTHR-QMS-2.0`, SHA-256: `{SHA}`) under Pattern `B4` (Single Source, Generated Mirrors).*
"""


VOL_CONTENT = {
    "ZTHR-I": {
        "deck": "Why cheap code does not repeal the physics of owning, feeding, training, scaling, and retiring software—and how to steward a working breeding line instead of hand-raising pets.",
        "abstract": "Open-source veterans know the honest answer to 'How much does it cost?': it is free like a puppy. AI software factories bring that physics to custom software at fleet scale—you are stewarding a breeding line (`C1–C27`), not one pet.",
        "central_prop": "AI factories collapse software acquisition to compute without repealing operating physics.",
        "prob_title": "acquisition dropped to compute, ownership did not",
        "sec1": "AI factories remove the six-month payroll filter overnight, exposing unfed puppies, envelope mismatch, and promise shear (`C23`).",
        "p1_title": "earn the job, breed the line",
        "sec2": "Software exists to do an observable job (`C1`, `I12`) and belongs to a breeding line (`C2`, `C5`, `C7`).",
        "p2_title": "engineer the operating envelope",
        "sec3": "Real operating constraints (`C9–C23`, `B26`, `P3`) are engineered alongside the software.",
        "upstream_seam": "Closes **SEAM-4** from *ZTHR IV* (`P8`, `P19`).",
        "downstream_seam": "Opens **SEAM-1** into *ZTHR II*.",
        "authority": "Four functional authorities (`C8`) and the four-tier step-function scaling curve (`C6`).",
        "loops": "Volume I anchors **Loop 3** (`C8`, `C23`), **Loop 4** (`C2`, `C18`), and **Loop 7** (`C27`, `P19`).",
        "anchor_story": "Student Operations charters a billing reminder system for 14,000 enrolled students (`C1`, `C2`, `C3`, `C4`, `C6`, `C13`, `C15`, `C16`, `C18`, `C21`, `C23`).",
        "people": "Product leaders replace ROI fiction with 30/60/90-day live proof and real meters (`C22`).",
        "stages": "Stages 1–4 across `C1–C27`.",
        "eval_extra": "\n**Factory-Scale Reference Meters:** Off-peak DeepSeek (`$0.15/$0.60` per 1M tokens, `$0.003` cache hit) + independent review (`B20`).",
        "lineage": "Open-source stewardship, NPI/APQP, MIL-HDBK-502A, Cloud FinOps, SPDX/OpenChain.",
        "not_claimed": "Not that a charter guarantees market demand or replaces SaaS for commodity liability (`C14`).",
        "objections": "Disposable Probes (`C5`) require three fields; regulated products enforce cost, license, and promise checks deterministically.",
        "conclusion": "**SEAM-1** hands the Charter straight to **ZTHR II (*Intent as the Datum*)**.",
    },
    "ZTHR-II": {
        "deck": "Why what software must do should be stated once by the person who knows the work, measured like an engineering drawing, and released as a signed reference any factory can build to.",
        "abstract": "Unified v2.0 edition of **ZTHR II (*Intent as the Datum*)** (`I1–I28`), adding `I24` (Brownfield Baselines & Dual-Run Parity) and `I25` (Cross-Product Domain Contracts).",
        "central_prop": "What software must do is stated once, read back as a numbered schematic, and released as a content-hashed datum package (`I27`).",
        "prob_title": "fidelity is lost at every hand-off",
        "sec1": "Paraphrase drift, vibe specifications, and specification-by-code (`I24`).",
        "p1_title": "the expert closest to the work",
        "sec2": "No participant may add, reword, or assume intent and pass it as the Domain Holder's (`I7`, `I16`).",
        "p2_title": "measured, not described",
        "sec3": "Addressable (`I6`), Attributable (`I7`), Assessable (`I8`, `I12`), Honest, Approved (`I16`), Fixed (`I17`).",
        "upstream_seam": "Receives **SEAM-1** from *ZTHR I*.",
        "downstream_seam": "Opens **SEAM-2** into *ZTHR III*.",
        "authority": "Scoped approvals (`I16`), Class II assumptions (`I18`, `I19`), and separation from gauge defects (`P1`, `P4`).",
        "loops": "Governs **Loop 3** (`I18`, `I19`) and **Loop 7** (`I3`, `I5`).",
        "anchor_story": "The 4:55 desk receipt vs. 5:00 ERP ledger batch resolved via `I1`, `I2`, `I4`, `I6`, `I9`, `I13`, `I24`, `I25`, `I26`, `I16`, `I27`, `I28`.",
        "people": "Domain Holders answer ranked boundary questions (`I4`) and sign plain read-backs (`I26`).",
        "stages": "Stages 1–4 across `I1–I28`.",
        "eval_extra": "\n**Volume II Health Checks:** Post-sign redline rate, assumption age (`I19`), brownfield divergence (`I24`).",
        "lineage": "ASME Y14.5 GD&T, AS9102, APQP/PPAP, strangler-fig modernization, CDC testing.",
        "not_claimed": "Not that a signed datum proves market wisdom (`C27`) or replaces legal certification (`I14`).",
        "objections": "Datum locks one small release for days while code regenerates cheaply.",
        "conclusion": "Across **SEAM-2**, **ZTHR III (*The Fixture Inversion*)** builds inside governed jigs and gauges.",
    },
    "ZTHR-III": {
        "deck": "Why software built by AI earns its quality from governed jigs, falsification-proven gauges, independent representations, and plant security—never from trusting the author.",
        "abstract": "Unified v2.0 edition of **ZTHR III (*The Fixture Inversion*)** (`B1–B35`), adding `B26` (Stuck-State Convergence) and Plant Security (`B33–B35`).",
        "central_prop": "Nothing is accepted because it says so; quality comes from governed jigs, falsification-proven gauges, and a quorum-governed control plane.",
        "prob_title": "generation outran assurance",
        "sec1": "Reviewer bottleneck, echo chamber (`B20`), and probabilistic governance.",
        "p1_title": "Symmetric Zero Trust (SZT)",
        "sec2": "Claims count only on evidence the claimant does not control; extends to Plant Security (`B33–B35`).",
        "p2_title": "the Fixture Inversion (and Zero-Fatigue Exhaustiveness)",
        "sec3": "Jigs (`B1–B6`), gauges (`B7–B14`), locked journeys (`B15–B17`), and `B26` stuck-state convergence (`P3`, `P4`, `I18`).",
        "upstream_seam": "Receives **SEAM-2** from *ZTHR II*.",
        "downstream_seam": "Opens **SEAM-3** into *ZTHR IV*.",
        "authority": "Structural denial (`B19`, `B29`, `B35`) and multi-party quorum.",
        "loops": "Drives **Loop 1** (`B7`, `B17`, `B26`), **Loop 2**, **Loop 4**, **Loop 6** (`B10`, `B13`), and **Loop 8** (`B34`, `B35`).",
        "anchor_story": "Builder uses `B1`, `B5`, `B34`, `B32`, `B16`, `B26`, `B11`, `B20`, `B15`, `B17` across **SEAM-3**.",
        "people": "Engineers build governed foundations (`B1`), qualified blocks (`B2`, `B3`), twins (`B32`), and security boundaries (`B27–B35`).",
        "stages": "Stages 1–4 across `B1–B35`.",
        "eval_extra": "\n**Clean-Room Public Reference Discipline:** Zero proprietary employer code or specs.",
        "lineage": "Interchangeable-parts manufacturing, NIST SP 800-207, mutation testing, SLSA provenance.",
        "not_claimed": "Not that FAT bench verification equals live installed proof (`P5`, `P6`, `P7`).",
        "objections": "v1 P15 -> ZTHR II; v1 P23 -> ZTHR IV; off-peak DeepSeek + `B26` circuit breakers bound compute.",
        "conclusion": "Passing **SEAM-3** hands the candidate to **ZTHR IV (*Shipped Is Not Done*)**.",
    },
    "ZTHR-IV": {
        "deck": "Why a green bench test is not a working product—and how metrology, commissioning (FAT -> SAT -> FAI), shipping logistics, and fleet sustainment close every reverse loop.",
        "abstract": "**ZTHR IV (*Shipped Is Not Done*)** (`P1–P24`): Metrology & Commissioning (`P1–P8`), Shipping & Logistics (`P9–P13`), Fleet Governance (`P14–P19`), and Plant Operations & Continuity (`P20–P24`).",
        "central_prop": "Merging code is a bench event; gauges must be calibrated and jointly satisfiable, builds commissioned in Serving/UAT, and the fleet governed until retirement.",
        "prob_title": "bench-green builds ship unplugged logic on uncalibrated gauges",
        "sec1": "Calibration blindness, unplugged logic, and fleet sprawl.",
        "p1_title": "separate the inspector from the calibration lab",
        "sec2": "QA inspects builds; Metrology calibrates, falsifies (`B8`), qualifies (`P2`, `P3`), and recalls (`P4`).",
        "p2_title": "shipped is not done (FAT -> SAT -> FAI -> SPC)",
        "sec3": "Site Acceptance Testing (`P5`), Three-Axis Commissioning (`P6`), FAI (`P7`), In-Service SPC (`P8`), and fleet governance (`P14–P24`).",
        "upstream_seam": "Receives **SEAM-3** from *ZTHR III*.",
        "downstream_seam": "Closes **SEAM-4** back into *ZTHR I* (`P8`, `P19`).",
        "authority": "QA cannot edit gauges, Metrology cannot waive builds, Release cannot bypass Stop-Ship (`P13`), break-glass (`P23`) requires quorum (`B35`).",
        "loops": "\n".join(f"* **{lp['id']} — {lp['name']}:** {lp['trigger']} -> {lp['close']}." for lp in REG["closed_loops"]),
        "anchor_story": "SAT (`P5`) catches an unplugged webhook, Three-Axis Commissioning (`P6`) + FAI (`P7`) + Commercial FAI (`C26`) seal CoC (`P9`) through `P10`, `P11`, `P12`, `P14`, `P8`, `P3`, `P4`, `P13`, `P15`, `P18`, `P17`, `P21`, `P19`, `P24`.",
        "people": "QA operates as independent inspection (`P1`), Metrology owns MSA and recalls, Operations manages MPS (`P20`) and waves (`P18`).",
        "stages": "Stages 1–4 across `P1–P24`.",
        "eval_extra": "\n**Sharpened Economic Thesis:** Cost of satisfying a recurring obligation falls with qualified reuse.",
        "lineage": "ISO 10012, AIAG MSA, AS9102 FAI, FAA Airworthiness Directives, FAT/SAT, Western Electric SPC, APICS MPS.",
        "not_claimed": "Not that mechanical closure replaces market strategy or eliminates all correlated blind spots.",
        "objections": "Class II builds flow automatically once First Article is qualified; 114 patterns are machine-enforced via `ecosystem.json`.",
        "conclusion": "ZTHR IV closes the final seam back across **SEAM-4** to **ZTHR I**.",
    },
}

for v in REG["volumes"]:
    md = build_volume(v, VOL_CONTENT[v["id"]])
    out_path = ROOT / v["file"]
    out_path.write_text(md, encoding="utf-8")
    print(f"Wrote {out_path.name} ({len(md):,} chars)")

overview_md = f"""# **ZTHR Manufacturing Quality System (v2.0) — Series Overview & Master Registry**

**Zero Trust – High Reliability: A Four-Volume Pattern Language for AI-Built Software**  
Russ Little · Dec 2, 2026 · Schema `ZTHR-QMS-2.0` · Canonical SHA-256: `{SHORT_SHA}` · CC BY 4.0  
Series Anchor DOI: `{REG['series_anchor_doi']}`

---

## **1. The Four Volumes (114 Patterns, Zero Overlap)**

| Volume | Title | Prefix | Patterns | Released Artifact | Review Question |
| :--- | :--- | :---: | :---: | :--- | :--- |
""" + "\n".join(
    f"| **{v['id']}** | **{v['title']}** | `{v['prefix']}` | {v['count']} | `{v['artifact']}` | *{v['review_question']}* |"
    for v in REG["volumes"]
) + """

---

## **2. The Four Typed Artifact Seams**

| Seam | Boundary | Typed Artifact | Admission Gate |
| :---: | :---: | :--- | :--- |
""" + "\n".join(
    f"| `{s['id']}` | `{s['from']} -> {s['to']}` | {s['artifact']} | {s['gate']} |"
    for s in REG["seams"]
) + """

---

## **3. The Eight Closed Loops**

| Loop | Name | Trigger | Close Condition |
| :---: | :--- | :--- | :--- |
""" + "\n".join(
    f"| `{lp['id']}` | **{lp['name']}** | {lp['trigger']} | {lp['close']} |"
    for lp in REG["closed_loops"]
) + """

---

## **4. Shared Six-Metric Executive Scorecard**

""" + render_scorecard() + """

---

## **5. Complete Published ZTHR v1 (`v1 P1–P33`) -> Unified v2 Crosswalk**

| Published v1 | v1 Pattern Name | Unified v2 ID(s) | Volume | Disposition |
| :---: | :--- | :--- | :---: | :--- |
""" + "\n".join(
    f"| `v1 {r['v1']}` | {r['v1_name']} | {', '.join('`' + x + '`' for x in r['v2'])} | {r['vol']} | {r['note']} |"
    for r in REG["v1_crosswalk"]
) + """

---

## **6. Master Glossary**

""" + render_glossary("ALL") + f"""

---

*Generated deterministically from `registry/ecosystem.json` (SHA-256: `{SHA}`) under Pattern `B4`.*
"""

ov_path = PAPERS_DIR / "ZTHR_Series_Overview_v2.0.md"
ov_path.write_text(overview_md, encoding="utf-8")
print(f"Wrote {ov_path.name} ({len(ov_path.read_text(encoding='utf-8')):,} chars)")
