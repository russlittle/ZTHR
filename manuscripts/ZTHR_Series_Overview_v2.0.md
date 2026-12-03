# **ZTHR Manufacturing Quality System (v2.0) — Series Overview & Master Registry**

**Zero Trust – High Reliability: A Four-Volume Pattern Language for AI-Built Software**  
Russ Little · Dec 2, 2026 · Schema `ZTHR-QMS-2.0` · Canonical SHA-256: `01d2add0b8c0` · CC BY 4.0  
Series Anchor DOI: `10.5281/zenodo.23826734`

---

## **1. The Four Volumes (114 Patterns, Zero Overlap)**

| Volume | Title | Prefix | Patterns | Released Artifact | Review Question |
| :--- | :--- | :---: | :---: | :--- | :--- |
| **ZTHR-I** | **Free Like a Puppy** | `C` | 27 | `Product & Service Charter (charter.json + Promise Ledger)` | *What job is this bred to do, what real meters and human desks feed it, and what proves it still earns its keep?* |
| **ZTHR-II** | **Intent as the Datum** | `I` | 28 | `Signed, Content-Hashed Datum Package (datum-package.tar + manifest.sha256)` | *Which balloon asks for that, who confirmed it, and what gauge measures it?* |
| **ZTHR-III** | **The Fixture Inversion** | `B` | 35 | `FAT-Verified Candidate Build & Signed Provenance Attestation (build-attestation.json)` | *Which fixture forces that, and has it been shown to bite?* |
| **ZTHR-IV** | **Shipped Is Not Done** | `P` | 24 | `Certificate of Conformance (coc.json), FAI Evidence Packet & In-Service SPC State` | *Can this gauge tell truth from a counterfeit, is the build wired and usable in Serving/UAT, and is the fleet healthy?* |

---

## **2. The Four Typed Artifact Seams**

| Seam | Boundary | Typed Artifact | Admission Gate |
| :---: | :---: | :--- | :--- |
| `SEAM-1` | `ZTHR-I -> ZTHR-II` | Product & Service Charter (charter.json + Promise Ledger) | Charter Completeness & Step-Function Tiering Gate (C5, C6, C8) |
| `SEAM-2` | `ZTHR-II -> ZTHR-III` | Signed, Content-Hashed Datum Package (datum-package.tar + manifest.sha256) | Multi-Lens Read-Back (I26) + Scoped Signatures (I16) + Package Hash Seal (I27) |
| `SEAM-3` | `ZTHR-III -> ZTHR-IV` | FAT Candidate Build & Signed Provenance Attestation (build-attestation.json) | Zero-Bypass FAT Admission (B7) + Proven-to-Bite Proofs (B8) + Signed Provenance (B34) |
| `SEAM-4` | `ZTHR-IV -> ZTHR-I` | Certificate of Conformance (coc.json), FAI Packet & In-Service SPC Telemetry | SAT/FAI (P5-P7) + Commercial FAI (C26) + Serving Chain of Custody (P12) |

---

## **3. The Eight Closed Loops**

| Loop | Name | Trigger | Close Condition |
| :---: | :--- | :--- | :--- |
| `LOOP-1` | **Build, Rework & Wiring Closure** | Valid FAT bench gauge or SAT installed wiring/UX check rejects candidate | Candidate passes independent QA FAT and wired Three-Axis SAT in Serving/UAT |
| `LOOP-2` | **Gauge Calibration, Satisfiability & Fleet Recall** | QA/Rework disputes false fail, or escape/audit exposes false pass | Repaired gauge passes falsification, MSA, and Joint Satisfiability + where-used reassessment clears/quarantines fleet |
| `LOOP-3` | **Intent Change & Assumption Retirement** | Corroborated ambiguity, contradiction, or Class I scope shift | New immutable datum revision released -> Metrology updates gauges -> Builder targets revision -> Class II assumptions retired |
| `LOOP-4` | **Breeding-Line & Catalog Promotion** | Recurring rework class, capability built twice, or catalog part stretched past envelope | Promoted to governed foundation or qualified catalog block (tested in consumer template) and rolled out via Service Bulletins |
| `LOOP-5` | **Field Escape, Break-Glass Re-Entry & In-Service SPC** | Production incident, SPC drift toward tolerance edge, or emergency break-glass hotfix | Quarantined signal routed to Rework, Metrology recall, or Class I intent + proven-to-bite fixture added + break-glass reconciled within 24-72h |
| `LOOP-6` | **Exception, Deferral & Ratchet Reset** | Deferred finding, unmeasured balloon, stop-ship concession, or miscalibrated ratchet floor | Mandatory expiry forces fix or re-authorization; stale entries fail build until retired; ratchet resets logged to immutable audit |
| `LOOP-7` | **Capture, Lexicon & Value Calibration** | Post-sign redlines, recurring clarifications, lexicon overrides, or 30/60/90-day kill-trigger breach | Updated rule/lexicon replayed against historical intents; underperforming products revised or retired cleanly via P19 |
| `LOOP-8` | **Control-Plane Authority, Security & Supply-Chain Audit** | Scheduled sweep, permission/rule change, or model provider shift | Live branch rules/grants match committed policy, negative capability tests pass, and fleet re-qualifies cleanly on model/provider shifts |

---

## **4. Shared Six-Metric Executive Scorecard**

| ID | Shared Series Metric | What It Tests | Governing Patterns |
| :---: | :--- | :--- | :--- |
| `M1` | **Live Intent Completion Rate** | Are real users completing the jobs the software was bred to do? | `C1`, `I12`, `P6`, `P8` |
| `M2` | **Cost per Recurring vs. Novel Obligation** | Is horizontal breeding-line reuse driving recurring obligation cost down? | `C2`, `C7`, `B2`, `P15` |
| `M3` | **Metered Unit Cost-to-Serve & Plant P&L Ratio** | Are runtime, tokens, verification burn, and Plant P&L inside tolerance? | `C4`, `C7`, `C13`, `P8` |
| `M4` | **Irreducible Exception Minutes / 1,000 Jobs** | Are we training out routine support while funding real human judgment desks? | `C18`, `C20`, `B30`, `P8` |
| `M5` | **Escaped Defect Rate & Unplugged-Logic Rejections** | Are FAT/SAT/Metrology catching defects before users ever touch them? | `B8`, `B11`, `P5`, `P6` |
| `M6` | **Metrology Recall & Service Bulletin Closure Latency** | How fast do gauge recalls and security/catalog fixes reach live Serving across the fleet? | `P3`, `P4`, `P15`, `P16` |

---

## **5. Complete Published ZTHR v1 (`v1 P1–P33`) -> Unified v2 Crosswalk**

| Published v1 | v1 Pattern Name | Unified v2 ID(s) | Volume | Disposition |
| :---: | :--- | :--- | :---: | :--- |
| `v1 P1` | Governed Foundation | `B1` | ZTHR-III | Retained verbatim; fed by C2 & I20 |
| `v1 P2` | Parts Catalog with Purpose Notes | `B2` | ZTHR-III | Retained verbatim; paired with I21 envelopes |
| `v1 P3` | Test the Part Where It Lives | `B3` | ZTHR-III | Retained verbatim |
| `v1 P4` | Single Source, Generated Mirrors | `B4` | ZTHR-III | Retained verbatim; drives zthr.ai + PDFs |
| `v1 P5` | Describe, Never Write | `B5` | ZTHR-III | Retained verbatim |
| `v1 P6` | Authorship Tiers by Consequence | `B6` | ZTHR-III | Retained verbatim; right-sized by C12 |
| `v1 P7` | Zero-Bypass Admission | `B7` | ZTHR-III | Retained verbatim; hardened by B35 quorum |
| `v1 P8` | Prove the Gate Can Fail | `B8` | ZTHR-III | Retained verbatim; fleet-governed by P1-P4 |
| `v1 P9` | Unknown Is a State | `B9` | ZTHR-III | Retained verbatim |
| `v1 P10` | Ratchet | `B10` | ZTHR-III | Retained verbatim |
| `v1 P11` | Mutation-Measured Tests | `B11` | ZTHR-III | Retained verbatim |
| `v1 P12` | Measure From the Datum | `B12` | ZTHR-III | Retained verbatim |
| `v1 P13` | Register, Don't Suppress | `B13` | ZTHR-III | Retained verbatim |
| `v1 P14` | Documentation Derived From the System | `B14` | ZTHR-III | Retained; extended commercially by C23 Promise Ledger |
| `v1 P15` | Intent as the Primary Datum | `I1`, `I6`, `I12`, `I23`, `I27` | ZTHR-II | Graduated into full companion Volume II (I1-I28) |
| `v1 P16` | Walk Like a User | `B15` | ZTHR-III | Retained verbatim |
| `v1 P17` | Oracles From the Record | `B16` | ZTHR-III | Retained; anchored to ZTHR II event semantics (4:55/5:00) |
| `v1 P18` | Locked Intent | `B17` | ZTHR-III | Retained verbatim |
| `v1 P19` | The Determinism Ladder | `B18` | ZTHR-III | Retained verbatim |
| `v1 P20` | Roles Defined by What They Are Denied | `B19` | ZTHR-III | Retained verbatim |
| `v1 P21` | Multi-Family Review | `B20` | ZTHR-III | Retained verbatim; backed by P21 supply-chain resilience |
| `v1 P22` | Diversity of Representation | `B21` | ZTHR-III | Retained verbatim |
| `v1 P23` | Done Means Serving | `P9`, `P10`, `P11`, `P12` | ZTHR-IV | Graduated into full Shipping & Chain of Custody family |
| `v1 P24` | The Persistent Operator | `B22` | ZTHR-III | Retained verbatim |
| `v1 P25` | A Dispatch Is Not a Result | `B23` | ZTHR-III | Retained verbatim |
| `v1 P26` | Leases | `B24` | ZTHR-III | Retained verbatim |
| `v1 P27` | Bounded by Structure | `B25` | ZTHR-III | Retained verbatim |
| `v1 P28` | The Deterministic Sandwich | `B27` | ZTHR-III | Retained verbatim |
| `v1 P29` | Refuse to Start Misconfigured | `B28` | ZTHR-III | Retained verbatim |
| `v1 P30` | Authorization by Absence | `B29` | ZTHR-III | Retained verbatim |
| `v1 P31` | Fail Closed, Keep Serving the User | `B30` | ZTHR-III | Retained verbatim; exception queue sized by C20 |
| `v1 P32` | Held Out Means Held Out | `B31` | ZTHR-III | Retained verbatim |
| `v1 P33` | Twin What You Don't Own | `B32` | ZTHR-III | Retained verbatim; fed by C15/C17 contracts |

---

## **6. Master Glossary**

| Term | Volume | Meaning |
| :--- | :---: | :--- |
| **Balloon** | ZTHR-II | A single independently changeable obligation on a schematic carrying a permanent semantic ID (I6). |
| **Bloodline Asset** | ZTHR-I | A qualified foundation block, catalog part, capture rule, digital twin, or gauge bred to inherit across all descendants in a product line (C2). |
| **Certificate of Conformance (CoC)** | ZTHR-IV | Immutable, content-hashed shipping manifest binding datum revision, build manifest, artifact digest, signed provenance, SAT/FAI verdicts, and Metrology gauge versions (P9). |
| **Charter** | ZTHR-I | Upstream machine- and human-readable artifact declaring a product's job, demand envelope, metered unit economics, authorities, license boundary, exception model, and Promise Ledger. |
| **Class I vs. Class II Change** | ZTHR-II | Class I alters a signed obligation or tightens acceptance criteria (holder signature required); Class II settles in-scope detail preserving form, fit, and function under standing delegation (I18). |
| **Commercial FAI** | ZTHR-I | Service & Launch Readiness Gate verifying billing, partner keys, Promise Ledger, docs, licenses, and exception desks are wired before broad launch (C26). |
| **Datum** | ZTHR-II | The fixed, immutable, scoped-signed specification package for a release against which every candidate build and gauge is measured (I27). |
| **Deterministic Sandwich** | ZTHR-III | Six-layer runtime architecture surrounding AI models with deterministic inbound screens, PII scrubbing, claim guards, record field verifiers, and an independent enumerated judge (B27). |
| **FAT vs. SAT** | ZTHR-IV | Factory Acceptance Testing (pre-merge bench checks) vs. Site Acceptance Testing (wired, unmocked verification in live Serving/UAT eliminating unplugged logic, P5). |
| **First Article Inspection (FAI)** | ZTHR-IV | Balloon-by-balloon witnessed commissioning evidence packet in Serving/UAT required for new products and Class I revisions before marking Intent Complete (P7). |
| **Fixture Inversion** | ZTHR-III | Moving repeatable quality out of the author's skill into governed jigs, falsification-proven gauges, and locked journeys so generators iterate to compliance. |
| **Gage R&R (MSA)** | ZTHR-IV | Measurement System Analysis quantifying repeatability, reproducibility, bias, and discrimination of non-deterministic judges before allowing automated gating (P2). |
| **Joint Fixture Satisfiability** | ZTHR-IV | Metrology proof that a newly added check does not contradict existing checks, verified by passing the entire combined fixture set on a clean reference build (P3). |
| **Metrology vs. QA** | ZTHR-IV | QA inspects builds against locked gauges and routes rework or disputes; Metrology calibrates, falsifies, qualifies, and recalls the gauges across the fleet (P1). |
| **Promise Ledger** | ZTHR-I | Traceable register linking every factual claim in marketing, sales, ads, and help docs to a signed datum balloon and active gauge (C23). |
| **Step-Function Wall** | ZTHR-I | Non-linear capacity ceiling—domain breadth, Metrology WIP, exception volume, adversarial exposure, or SZT separation—requiring an honest tier step-up (C6). |
| **Symmetric Zero Trust (SZT)** | ZTHR-III | No author, reviewer, runtime model, operator, check, or report gains authority by asserting success; claims count only on evidence the claimant does not control. |
| **Zero-Fatigue Exhaustiveness** | ZTHR-III | Machines suffer no working-memory overload or gate resentment; check suites stay uncompromised and iterate until convergence or stuck-state contradiction (B26). |

---

*Generated deterministically from `registry/ecosystem.json` (SHA-256: `01d2add0b8c00e5a609ed28864959257bc34003856c3a8b632bd4b7bf0aea27f`) under Pattern `B4`.*
