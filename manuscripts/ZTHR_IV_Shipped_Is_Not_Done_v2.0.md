# **ZTHR-IV — Shipped Is Not Done**

## **A Pattern Language for Metrology, Commissioning, Shipping, and Fleet Governance**

**Why a green bench test is not a working product—and how metrology, commissioning (FAT -> SAT -> FAI), shipping logistics, and fleet sustainment close every reverse loop.**

Russ Little · Pattern paper · Unified Canon v2.0 · Dec 2, 2026  
Schema `ZTHR-QMS-2.0` · Canonical Registry SHA-256: `01d2add0b8c0` · © 2026 Russ Little. Licensed under CC BY 4.0.  
Part of the four-volume **ZTHR Manufacturing Quality System** (*ZTHR I–IV*; series anchor DOI `10.5281/zenodo.23826734`).

---

## **Abstract**

**ZTHR IV (*Shipped Is Not Done*)** (`P1–P24`): Metrology & Commissioning (`P1–P8`), Shipping & Logistics (`P9–P13`), Fleet Governance (`P14–P19`), and Plant Operations & Continuity (`P20–P24`).

***Central proposition.*** *Merging code is a bench event; gauges must be calibrated and jointly satisfiable, builds commissioned in Serving/UAT, and the fleet governed until retirement.*

---

## **1. The problem: bench-green builds ship unplugged logic on uncalibrated gauges**

Calibration blindness, unplugged logic, and fleet sprawl.

---

## **2. Principle one: separate the inspector from the calibration lab**

QA inspects builds; Metrology calibrates, falsifies (`B8`), qualifies (`P2`, `P3`), and recalls (`P4`).

---

## **3. Principle two: shipped is not done (FAT -> SAT -> FAI -> SPC)**

Site Acceptance Testing (`P5`), Three-Axis Commissioning (`P6`), FAI (`P7`), In-Service SPC (`P8`), and fleet governance (`P14–P24`).

### **The review question**

> ***Can this gauge tell truth from a counterfeit, is the build wired and usable in Serving/UAT, and is the fleet healthy?***

---

## **4. How to read the patterns**

Every pattern is stated in four parts—**Problem**, **Forces**, **Pattern**, and **Consequences**—independent of cloud provider, language, or model vendor. Global ID prefixes (`C`, `I`, `B`, `P`) keep cross-volume citations unambiguous across all 114 patterns in the ZTHR canon.

| Family | Pattern Range | Count |
| :--- | :--- | ---: |
| Metrology & Commissioning | `P1–P8` | 8 |
| Shipping & Logistics | `P9–P13` | 5 |
| Fleet Governance | `P14–P19` | 6 |
| Plant Operations & Continuity | `P20–P24` | 5 |

**Upstream seam received:** Receives **SEAM-3** from *ZTHR III*.  
**Downstream artifact released:** `Certificate of Conformance (coc.json), FAI Evidence Packet & In-Service SPC State` — Closes **SEAM-4** back into *ZTHR I* (`P8`, `P19`).

---

## **5. Metrology & Commissioning (`P1–P8`)**

### **Pattern P1. Separate the Inspector From the Calibration Lab**

**Problem.** When one role runs checks and grades gauge health, schedule pressure loosens flaky tests and leaves vacuous passes green forever.

**Forces.** Balances metrology & commissioning rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`P2`, `P3`, `P4`, `P5`).

**Pattern.** Give QA authority to reject builds or open gauge disputes without editing gauges; give Metrology authority to calibrate, qualify, and recall gauges without waiving builds or redefining intent.

**Consequences.** Enforces **Split QA (executing locked gauges on builds) from Metrology (calibrating, falsifying, and recalling the gauges themselves).** Connects upstream from `C22`, `I17`, `B8`, `B17`, `B19`, `B31`, `B32`, `B35` and feeds downstream into `P2`, `P3`, `P4`, `P5`. Adoption stage: **Stage 1** · Primary roles: Metrology, Operations.

### **Pattern P2. Measurement System Analysis (Gage R&R) for Empirical Gauges**

**Problem.** Teams treat noisy empirical judges like hardened steel gauges, causing false fails or passing broken builds on retry.

**Forces.** Balances metrology & commissioning rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`P3`, `P4`, `P17`).

**Pattern.** Run golden-set MSA measuring variance across runs and model families; disqualify any gauge whose noise consumes too much of the tolerance zone until hardened or pushed down the Determinism Ladder.

**Consequences.** Enforces **Qualify LLM judges, OCR readers, and synthetic evaluators on repeatability, reproducibility, bias, and discrimination before gating.** Connects upstream from `C22`, `B9`, `B11`, `B12`, `B18`, `B20`, `B27`, `B31`, `P1` and feeds downstream into `P3`, `P4`, `P17`. Adoption stage: **Stage 2** · Primary roles: Metrology.

### **Pattern P3. Joint Fixture Satisfiability**

**Problem.** Exhaustive factories easily accumulate hundreds of checks; the real failure mode at scale is two mutually incompatible gates nobody can satisfy at once.

**Forces.** Balances metrology & commissioning rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`P4`, `P5`).

**Pattern.** Whenever Metrology adds or tightens a gauge, prove both individual defect sensitivity (B8) and simultaneous passage on a clean reference build across the full combined fixture set.

**Consequences.** Enforces **Prove that adding a new check preserves simultaneous satisfiability across the entire combined fixture set.** Connects upstream from `B8`, `B11`, `B26`, `P1`, `P2` and feeds downstream into `P4`, `P5`. Adoption stage: **Stage 2** · Primary roles: Metrology, Engineering.

### **Pattern P4. Calibration Recall & Where-Used Quarantine**

**Problem.** Patching a broken test in one repo leaves sibling apps standing on invalid false passes or deformed by coerced rework.

**Forces.** Balances metrology & commissioning rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`P13`, `P15`, `P16`, `P20`).

**Pattern.** Halt blind rework on disputed gauges, preserve prior gauge revisions and verdicts under change control, query the where-used register, reassess every affected serving build on false pass, and audit recent rework commits on false fail.

**Consequences.** Enforces **Treat a defective shared gauge as a fleet recall—halting blind rework and reassessing every build judged by the bad gauge revision.** Connects upstream from `I17`, `I18`, `B8`, `B17`, `B26`, `P1`, `P2`, `P3` and feeds downstream into `P13`, `P15`, `P16`, `P20`. Adoption stage: **Stage 2** · Primary roles: Metrology, Operations.

### **Pattern P5. Bench Test Is Not Installed Verification (FAT vs. SAT)**

**Problem.** AI builders routinely pass 100% of unit tests on logic that is never wired into live UI controls, routes, queues, or migrations ('unplugged logic').

**Forces.** Balances metrology & commissioning rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`P6`, `P7`, `P9`).

**Pattern.** Split pre-merge bench checks (FAT) from installed commissioning (SAT); reject any build where a signed balloon cannot be reached and executed end to end through the deployed serving artifact.

**Consequences.** Enforces **Refuse to mark an intent complete at merge; require end-to-end wired Site Acceptance Testing in Serving/UAT with zero mocked internal seams.** Connects upstream from `I23`, `I24`, `B11`, `B15`, `B17`, `B21`, `B32`, `P1`, `P3` and feeds downstream into `P6`, `P7`, `P9`. Adoption stage: **Stage 1** · Primary roles: Metrology, Engineering, Operations.

### **Pattern P6. Three-Axis Commissioning (Technical, Wired, Experiential)**

**Problem.** Clean database assertions hide broken UX; pretty screens hide unwired backend state or broken hand-off receivers.

**Forces.** Balances metrology & commissioning rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`P7`, `P8`, `P9`).

**Pattern.** Verify every intent in Serving/UAT across three axes derived from the same datum: technical state/isolation, exact installed event wiring across both hand-off sides, and DOM-vs-pixel UX + Lexicon of Feel tolerances.

**Consequences.** Enforces **Commission every serving release simultaneously across technical accuracy, exact installed wiring, and real browser user experience.** Connects upstream from `C9`, `C13`, `C24`, `I5`, `I8`, `I9`, `I12`, `I23`, `I25`, `B15`, `B16`, `B21`, `P5` and feeds downstream into `P7`, `P8`, `P9`. Adoption stage: **Stage 1** · Primary roles: Metrology, Product, Operations.

### **Pattern P7. First Article Inspection (FAI) in UAT / Serving**

**Problem.** Pushing new products or major scope changes straight to production gives holders zero witnessed proof that live reality matches what they signed.

**Forces.** Balances metrology & commissioning rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`P9`, `P10`, `P24`).

**Pattern.** Produce an immutable FAI packet linking each balloon to its live execution trace, rendered capture, record oracle, and tolerance readout; automate routine Class II builds once the first article is qualified.

**Consequences.** Enforces **Require a complete balloon-by-balloon FAI evidence packet witnessed in Serving/UAT for new products and Class I revisions before Intent Complete.** Connects upstream from `C12`, `C26`, `I9`, `I12`, `I16`, `I18`, `P5`, `P6` and feeds downstream into `P9`, `P10`, `P24`. Adoption stage: **Stage 2** · Primary roles: Product, Metrology, Operations.

### **Pattern P8. In-Service Statistical Process Control (SPC)**

**Problem.** Infrastructure alerts catch crashes after users fail, missing slow behavioral, latency, or cost drift across live traffic.

**Forces.** Balances metrology & commissioning rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`P10`, `P13`, `P16`, `P18`, `P20`).

**Pattern.** Apply SPC run rules continuously to live intent completion, deferral/exception rates, latency, and metered unit cost; open governed triage on out-of-control trends before tolerance breach.

**Consequences.** Enforces **Monitor live intent completion, action counts, cost-to-serve, and exception rates against control limits to catch drift before outage.** Connects upstream from `C11`, `C13`, `C20`, `C27`, `I8`, `B12`, `B30`, `B33`, `P6` and feeds downstream into `P10`, `P13`, `P16`, `P18`, `P20`. Adoption stage: **Stage 2** · Primary roles: Operations, Metrology, Product.

---

## **6. Shipping & Logistics (`P9–P13`)**

### **Pattern P9. Certificate of Conformance (The Shipping Manifest)** *(Published ZTHR v1: v1 P23)*

**Problem.** Shipping by container tag or commit hash leaves audits and recalls unable to prove which datum or gauge versions qualified a running build.

**Forces.** Balances shipping & logistics rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`P10`, `P11`, `P12`, `P13`, `P14`, `P15`, `P24`).

**Pattern.** Refuse shipment without a complete machine-generated CoC linking datum revision, catalog part versions, artifact digest, signed provenance, migrations, SAT/FAI verdicts, and Metrology gauge versions.

**Consequences.** Enforces **Seal every shippable build with an immutable content-hashed CoC binding datum, manifest, artifact, provenance, and gauge calibration revisions.** Connects upstream from `I10`, `I14`, `I17`, `I22`, `I27`, `B7`, `B14`, `B34`, `P5`, `P6`, `P7` and feeds downstream into `P10`, `P11`, `P12`, `P13`, `P14`, `P15`, `P24`. Adoption stage: **Stage 1** · Primary roles: Operations, Metrology, Legal.

### **Pattern P10. Staged Exposure, Not All-at-Once Cutover** *(Published ZTHR v1: v1 P23)*

**Problem.** Cutting 100% of users over at once turns any unmodeled traffic edge case into a full-audience outage.

**Forces.** Balances shipping & logistics rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`P11`, `P12`, `P18`).

**Pattern.** Ship through synthetic/internal ring -> bounded user cohort -> full serving, halting promotion automatically on any SPC drift and requiring backward-compatible migrations during overlap.

**Consequences.** Enforces **Promote certified builds across progressive traffic rings gated automatically by live In-Service SPC.** Connects upstream from `C12`, `C26`, `I24`, `B22`, `P7`, `P8`, `P9` and feeds downstream into `P11`, `P12`, `P18`. Adoption stage: **Stage 2** · Primary roles: Operations, Engineering.

### **Pattern P11. Reversible Dock (Pre-Staged Rollback & Recovery Class)** *(Published ZTHR v1: v1 P23)*

**Problem.** Teams assume rollbacks work until a dropped schema column or external ledger write blocks recovery mid-incident.

**Forces.** Balances shipping & logistics rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`P12`, `P23`).

**Pattern.** Record a verified rollback artifact before cutover and declare recovery class (traffic revert, forward repair, state restore, external compensation); bar unattended promotion on irreversible changes.

**Consequences.** Enforces **Capture verified rollback targets before traffic moves and require human release authorization for irreversible recovery classes.** Connects upstream from `I13`, `P9`, `P10` and feeds downstream into `P12`, `P23`. Adoption stage: **Stage 1** · Primary roles: Operations, Engineering.

### **Pattern P12. Chain of Custody to the Serving Surface** *(Published ZTHR v1: v1 P23)*

**Problem.** Deploy scripts exit zero while stale caches, drifted configs, or unapplied migrations leave something else serving users.

**Forces.** Balances shipping & logistics rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`P14`, `P16`, `P22`).

**Pattern.** Require an independent post-unload probe confirming serving-equals-built digest, clean client bundle, applied migrations, startup guards, and live smoke journey; unknown fails closed and rolls back.

**Consequences.** Enforces **Verify directly against the live serving surface that the exact CoC artifact, bundle, migrations, guards, and wired smoke journey are active.** Connects upstream from `I15`, `B9`, `B21`, `B23`, `B28`, `B29`, `P9`, `P10`, `P11` and feeds downstream into `P14`, `P16`, `P22`. Adoption stage: **Stage 1** · Primary roles: Operations, Metrology.

### **Pattern P13. Stop-Ship Authority & Dock Quarantine**

**Problem.** Pipeline momentum pushes already-green lots into production even after an upstream recall or critical defect is discovered.

**Forces.** Balances shipping & logistics rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`P15`, `P20`, `P24`).

**Pattern.** Automatically quarantine every queued build whose CoC references a recalled gauge, critical part notice, or disputed Class I balloon; clear only via newly qualified build or audited time-limited concession.

**Consequences.** Enforces **Grant QA, Metrology, and Operations automated Stop-Ship dock holds quarantining builds tied to recalled gauges, parts, or disputed balloons.** Connects upstream from `C8`, `C23`, `I18`, `B13`, `B25`, `P4`, `P8`, `P9` and feeds downstream into `P15`, `P20`, `P24`. Adoption stage: **Stage 2** · Primary roles: Metrology, Operations, Legal.

---

## **7. Fleet Governance (`P14–P19`)**

### **Pattern P14. The Declared Fleet Register (Asset & Pedigree Ledger)**

**Problem.** High creation velocity breeds shadow apps and unowned surfaces that automation cannot safely govern.

**Forces.** Balances fleet governance rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`P15`, `P16`, `P17`, `P18`, `P19`).

**Pattern.** Require every serving workload to register its product line, Domain/Ops/Risk owners, compliance scope, external sources, active CoC, and lifecycle state; flag or refuse unregistered endpoints.

**Consequences.** Enforces **Maintain one machine-checked ledger of every live product, owner, exposure tier, compliance regime, active CoC, and lifecycle state.** Connects upstream from `I20`, `I25`, `B25`, `P9`, `P12` and feeds downstream into `P15`, `P16`, `P17`, `P18`, `P19`. Adoption stage: **Stage 1** · Primary roles: Operations, Executive.

### **Pattern P15. Where-Used Traceability & Service Bulletins**

**Problem.** Publishing a fix to a shared library is routinely mistaken for fixing the thirty running apps still executing yesterday's version.

**Forces.** Balances fleet governance rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`P16`, `P18`, `P20`).

**Pattern.** Query CoC/manifest where-used indexes, issue typed Service Bulletins (mandatory recall vs. routine upgrade with deadlines), dispatch bounded upgrade candidates, and close only on observed serving adoption.

**Consequences.** Enforces **Compute exact where-used blast radius for part fixes, patches, or recalls and track typed Service Bulletins until adoption is observed in Serving.** Connects upstream from `C2`, `C7`, `I21`, `I22`, `I25`, `B1`, `B2`, `B22`, `B34`, `P4`, `P9`, `P13`, `P14` and feeds downstream into `P16`, `P18`, `P20`. Adoption stage: **Stage 2** · Primary roles: Operations, Engineering, Metrology.

### **Pattern P16. Continuous Fleet Readiness Grading**

**Problem.** Quiet stable apps suffer silent control rot—tweaked branch rules, expired risk items, aging proofs, or piling Class II assumptions.

**Forces.** Balances fleet governance rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`P20`, `P24`).

**Pattern.** Grade every fleet asset on schedule for gate integrity, zero bypass, serving-equals-built, Metrology currency, expired register items, assumption caps, and SPC health; unreadable checks report Unknown.

**Consequences.** Enforces **Run a read-only readiness sensor continuously across all registered assets, reporting unreadable signals as Unknown and revoking unattended shipping on rot.** Connects upstream from `I19`, `B7`, `B9`, `B13`, `B35`, `P4`, `P8`, `P12`, `P14`, `P15` and feeds downstream into `P20`, `P24`. Adoption stage: **Stage 2** · Primary roles: Operations, Metrology, Executive.

### **Pattern P17. Fleet-Wide Model & Runtime Re-Qualification**

**Problem.** Upstream provider updates silently shift behavior across running apps without a single line of application code changing.

**Forces.** Balances fleet governance rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`P18`, `P21`).

**Pattern.** Use the Fleet Register where-used index to run affected products' locked journeys, runtime deterministic-sandwich corpora, and calibrated twins against candidate models in parallel; quarantine drifting apps on pinned versions.

**Consequences.** Enforces **Treat AI model updates, deprecations, or major runtime shifts as supplier changes triggering parallel fleet re-qualification sweeps.** Connects upstream from `B27`, `B31`, `B32`, `P2`, `P14` and feeds downstream into `P18`, `P21`. Adoption stage: **Stage 3** · Primary roles: Metrology, Operations.

### **Pattern P18. Wave Rollouts & Canary Applications**

**Problem.** Pushing a shared platform change to forty apps simultaneously turns one subtle flaw into a fleet-wide outage.

**Forces.** Balances fleet governance rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`P20`).

**Pattern.** Partition the Fleet Register into Wave 0 (reference/synthetic), Wave 1 (low-exposure internal), Wave 2 (core internal), and Wave 3 (external/regulated); halt fleet promotion automatically on early-wave regression.

**Consequences.** Enforces **Roll shared foundation updates, new gates, and Service Bulletins across ordered exposure waves with SPC soak windows.** Connects upstream from `P8`, `P10`, `P14`, `P15`, `P17` and feeds downstream into `P20`. Adoption stage: **Stage 3** · Primary roles: Operations, Engineering.

### **Pattern P19. Controlled Retirement & Decommissioning**

**Problem.** Cheap creation without structured retirement leaves abandoned zombie apps with stale credentials, unpatched dependencies, and alert noise.

**Forces.** Balances fleet governance rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`P24`).

**Pattern.** Execute deterministic close-out on retirement disposition (C27): redirect active users, archive/migrate durable records per I13, revoke credentials and teardown endpoints, confirm non-response, and seal the register.

**Consequences.** Enforces **Make retirement a governed lifecycle stage that verifies zero traffic, archives durable records per statutory rules, tears down routes, and seals a Decommission Record.** Connects upstream from `C27`, `I13`, `P14` and feeds downstream into `P24`. Adoption stage: **Stage 2** · Primary roles: Operations, Product, Legal.

---

## **8. Plant Operations & Continuity (`P20–P24`)**

### **Pattern P20. Master Production Scheduling & Human WIP Limits**

**Problem.** Elastic compute masks scarce human judgment; concurrent recalls, bulletins, model sweeps, and feature requests thrash Holders and Metrology engineers.

**Forces.** Balances plant operations & continuity rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`P21`).

**Pattern.** Enforce strict queue priority—Safety/Security Recall > Calibration Recall > Production Escape > Service Bulletins > New Product Introduction—with hard WIP caps on human sign-off and Metrology queues.

**Consequences.** Enforces **Schedule competing plant work under strict priority classes and explicit human WIP caps so emergencies never thrash control-plane roles.** Connects upstream from `C6`, `C22`, `B26`, `P4`, `P8`, `P13`, `P15`, `P16`, `P18` and feeds downstream into `P21`. Adoption stage: **Stage 3** · Primary roles: Operations, Executive, Metrology.

### **Pattern P21. Factory Model & Compute Supply-Chain Resilience**

**Problem.** Provider throttling, sudden 2x–10x price shifts, silent weight regressions, or single-vendor outages can stall the entire factory floor.

**Forces.** Balances plant operations & continuity rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`P22`).

**Pattern.** Maintain pre-qualified multi-family provider substitutions, exploit off-peak batch scheduling for non-urgent sweeps (e.g., mutation and re-qualification), and enforce hard per-run token/compute circuit breakers.

**Consequences.** Enforces **Guard the plant's own model providers, multi-family slots, and build compute with pre-qualified fallbacks and spend circuit breakers.** Connects upstream from `C7`, `C15`, `C17`, `B20`, `B32`, `P17`, `P20` and feeds downstream into `P22`. Adoption stage: **Stage 3** · Primary roles: Engineering, Operations, Executive.

### **Pattern P22. Zero-Factory Runtime Independence**

**Problem.** Runtime coupling back to factory services turns a CI/control-plane outage into a simultaneous outage across every customer-facing application.

**Forces.** Balances plant operations & continuity rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`P23`).

**Pattern.** Keep all runtime execution, deterministic safety sandwiches, startup guards, and fallback modes strictly independent of factory availability; verify survival in periodic factory-disconnect drills.

**Consequences.** Enforces **Ensure every deployed product operates, fails safe, and degrades cleanly even if the factory control plane is completely offline or compromised.** Connects upstream from `B28`, `B30`, `P12`, `P21` and feeds downstream into `P23`. Adoption stage: **Stage 2** · Primary roles: Engineering, Operations.

### **Pattern P23. Audited Break-Glass & Mandatory Re-Entry Protocol**

**Problem.** Absolute prohibition fails in genuine crises, while unaudited break-glass hotfixes become permanent unverified drift.

**Forces.** Balances plant operations & continuity rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`P24`).

**Pattern.** Permit emergency bypass only under multi-party human quorum (B35) with automatic audit logging and a mandatory 24–72 hour Re-Entry clock; failure to reconcile datum, catalog, and gauges freezes normal shipping.

**Consequences.** Enforces **Allow dual-authorized emergency hotfixes during real crises strictly under a hard re-entry clock that folds the change back into datum and gauges.** Connects upstream from `C21`, `B7`, `B35`, `P11`, `P22` and feeds downstream into `P24`. Adoption stage: **Stage 2** · Primary roles: Operations, Metrology, Legal.

### **Pattern P24. Immutable Evidentiary Retention & Audit Defensibility**

**Problem.** Regulators and courts examining autonomous releases require durable, tamper-evident proof of who authorized obligations and what actually ran years earlier.

**Forces.** Balances plant operations & continuity rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (Terminal / archive boundary).

**Pattern.** Write detached cryptographic signatures, hashed datum packages, CoCs, FAI evidence, risk-register expiries, and retirement records to WORM/immutable archival storage matched to statutory horizons (e.g., 7+ years).

**Consequences.** Enforces **Archive signed datums, scoped approvals, CoCs, FAI packets, break-glass logs, and decommission records on immutable storage for statutory retention windows.** Connects upstream from `I13`, `I14`, `I16`, `I27`, `B13`, `B35`, `P7`, `P9`, `P13`, `P16`, `P19`, `P23` and feeds downstream into Terminal / archive boundary. Adoption stage: **Stage 3** · Primary roles: Legal, Operations, Executive.


---

## **9. Authority, boundaries, and structural denial**

QA cannot edit gauges, Metrology cannot waive builds, Release cannot bypass Stop-Ship (`P13`), break-glass (`P23`) requires quorum (`B35`).

---

## **10. Closed loops and system dynamics**

* **LOOP-1 — Build, Rework & Wiring Closure:** Valid FAT bench gauge or SAT installed wiring/UX check rejects candidate -> Candidate passes independent QA FAT and wired Three-Axis SAT in Serving/UAT.
* **LOOP-2 — Gauge Calibration, Satisfiability & Fleet Recall:** QA/Rework disputes false fail, or escape/audit exposes false pass -> Repaired gauge passes falsification, MSA, and Joint Satisfiability + where-used reassessment clears/quarantines fleet.
* **LOOP-3 — Intent Change & Assumption Retirement:** Corroborated ambiguity, contradiction, or Class I scope shift -> New immutable datum revision released -> Metrology updates gauges -> Builder targets revision -> Class II assumptions retired.
* **LOOP-4 — Breeding-Line & Catalog Promotion:** Recurring rework class, capability built twice, or catalog part stretched past envelope -> Promoted to governed foundation or qualified catalog block (tested in consumer template) and rolled out via Service Bulletins.
* **LOOP-5 — Field Escape, Break-Glass Re-Entry & In-Service SPC:** Production incident, SPC drift toward tolerance edge, or emergency break-glass hotfix -> Quarantined signal routed to Rework, Metrology recall, or Class I intent + proven-to-bite fixture added + break-glass reconciled within 24-72h.
* **LOOP-6 — Exception, Deferral & Ratchet Reset:** Deferred finding, unmeasured balloon, stop-ship concession, or miscalibrated ratchet floor -> Mandatory expiry forces fix or re-authorization; stale entries fail build until retired; ratchet resets logged to immutable audit.
* **LOOP-7 — Capture, Lexicon & Value Calibration:** Post-sign redlines, recurring clarifications, lexicon overrides, or 30/60/90-day kill-trigger breach -> Updated rule/lexicon replayed against historical intents; underperforming products revised or retired cleanly via P19.
* **LOOP-8 — Control-Plane Authority, Security & Supply-Chain Audit:** Scheduled sweep, permission/rule change, or model provider shift -> Live branch rules/grants match committed policy, negative capability tests pass, and fleet re-qualifies cleanly on model/provider shifts.

---

## **11. Following the 4:55 receipt anchor thread through ZTHR-IV**

SAT (`P5`) catches an unplugged webhook, Three-Axis Commissioning (`P6`) + FAI (`P7`) + Commercial FAI (`C26`) seal CoC (`P9`) through `P10`, `P11`, `P12`, `P14`, `P8`, `P3`, `P4`, `P13`, `P15`, `P18`, `P17`, `P21`, `P19`, `P24`.

---

## **12. What changes for people**

QA operates as independent inspection (`P1`), Metrology owns MSA and recalls, Operations manages MPS (`P20`) and waves (`P18`).

---

## **13. Adopting ZTHR-IV in four stages**

Stages 1–4 across `P1–P24`.

---

## **14. How to evaluate it — unified series scorecard**

All four ZTHR volumes report against one shared six-metric executive scorecard so reuse economics, unit meters, intent completion, and recall latency stay comparable across the entire enterprise:

| ID | Shared Series Metric | What It Tests | Governing Patterns |
| :---: | :--- | :--- | :--- |
| `M1` | **Live Intent Completion Rate** | Are real users completing the jobs the software was bred to do? | `C1`, `I12`, `P6`, `P8` |
| `M2` | **Cost per Recurring vs. Novel Obligation** | Is horizontal breeding-line reuse driving recurring obligation cost down? | `C2`, `C7`, `B2`, `P15` |
| `M3` | **Metered Unit Cost-to-Serve & Plant P&L Ratio** | Are runtime, tokens, verification burn, and Plant P&L inside tolerance? | `C4`, `C7`, `C13`, `P8` |
| `M4` | **Irreducible Exception Minutes / 1,000 Jobs** | Are we training out routine support while funding real human judgment desks? | `C18`, `C20`, `B30`, `P8` |
| `M5` | **Escaped Defect Rate & Unplugged-Logic Rejections** | Are FAT/SAT/Metrology catching defects before users ever touch them? | `B8`, `B11`, `P5`, `P6` |
| `M6` | **Metrology Recall & Service Bulletin Closure Latency** | How fast do gauge recalls and security/catalog fixes reach live Serving across the fleet? | `P3`, `P4`, `P15`, `P16` |


**Sharpened Economic Thesis:** Cost of satisfying a recurring obligation falls with qualified reuse.

---

## **15. Lineage**

ISO 10012, AIAG MSA, AS9102 FAI, FAA Airworthiness Directives, FAT/SAT, Western Electric SPC, APICS MPS.

---

## **16. What this language does not claim**

Not that mechanical closure replaces market strategy or eliminates all correlated blind spots.

---

## **17. Anticipated objections and open questions**

Class II builds flow automatically once First Article is qualified; 114 patterns are machine-enforced via `ecosystem.json`.

---

## **18. Conclusion**

ZTHR IV closes the final seam back across **SEAM-4** to **ZTHR I**.

---

## **Appendix A. Canonical pattern index (`P1–P24`)**

| ID | Pattern | Family | Stage | In one line |
| :--- | :--- | :--- | :---: | :--- |
| `P1` | Separate the Inspector From the Calibration Lab | Metrology & Commissioning | 1 | Split QA (executing locked gauges on builds) from Metrology (calibrating, falsifying, and recalling the gauges themselves). |
| `P2` | Measurement System Analysis (Gage R&R) for Empirical Gauges | Metrology & Commissioning | 2 | Qualify LLM judges, OCR readers, and synthetic evaluators on repeatability, reproducibility, bias, and discrimination before gating. |
| `P3` | Joint Fixture Satisfiability | Metrology & Commissioning | 2 | Prove that adding a new check preserves simultaneous satisfiability across the entire combined fixture set. |
| `P4` | Calibration Recall & Where-Used Quarantine | Metrology & Commissioning | 2 | Treat a defective shared gauge as a fleet recall—halting blind rework and reassessing every build judged by the bad gauge revision. |
| `P5` | Bench Test Is Not Installed Verification (FAT vs. SAT) | Metrology & Commissioning | 1 | Refuse to mark an intent complete at merge; require end-to-end wired Site Acceptance Testing in Serving/UAT with zero mocked internal seams. |
| `P6` | Three-Axis Commissioning (Technical, Wired, Experiential) | Metrology & Commissioning | 1 | Commission every serving release simultaneously across technical accuracy, exact installed wiring, and real browser user experience. |
| `P7` | First Article Inspection (FAI) in UAT / Serving | Metrology & Commissioning | 2 | Require a complete balloon-by-balloon FAI evidence packet witnessed in Serving/UAT for new products and Class I revisions before Intent Complete. |
| `P8` | In-Service Statistical Process Control (SPC) | Metrology & Commissioning | 2 | Monitor live intent completion, action counts, cost-to-serve, and exception rates against control limits to catch drift before outage. |
| `P9` | Certificate of Conformance (The Shipping Manifest) | Shipping & Logistics | 1 | Seal every shippable build with an immutable content-hashed CoC binding datum, manifest, artifact, provenance, and gauge calibration revisions. |
| `P10` | Staged Exposure, Not All-at-Once Cutover | Shipping & Logistics | 2 | Promote certified builds across progressive traffic rings gated automatically by live In-Service SPC. |
| `P11` | Reversible Dock (Pre-Staged Rollback & Recovery Class) | Shipping & Logistics | 1 | Capture verified rollback targets before traffic moves and require human release authorization for irreversible recovery classes. |
| `P12` | Chain of Custody to the Serving Surface | Shipping & Logistics | 1 | Verify directly against the live serving surface that the exact CoC artifact, bundle, migrations, guards, and wired smoke journey are active. |
| `P13` | Stop-Ship Authority & Dock Quarantine | Shipping & Logistics | 2 | Grant QA, Metrology, and Operations automated Stop-Ship dock holds quarantining builds tied to recalled gauges, parts, or disputed balloons. |
| `P14` | The Declared Fleet Register (Asset & Pedigree Ledger) | Fleet Governance | 1 | Maintain one machine-checked ledger of every live product, owner, exposure tier, compliance regime, active CoC, and lifecycle state. |
| `P15` | Where-Used Traceability & Service Bulletins | Fleet Governance | 2 | Compute exact where-used blast radius for part fixes, patches, or recalls and track typed Service Bulletins until adoption is observed in Serving. |
| `P16` | Continuous Fleet Readiness Grading | Fleet Governance | 2 | Run a read-only readiness sensor continuously across all registered assets, reporting unreadable signals as Unknown and revoking unattended shipping on rot. |
| `P17` | Fleet-Wide Model & Runtime Re-Qualification | Fleet Governance | 3 | Treat AI model updates, deprecations, or major runtime shifts as supplier changes triggering parallel fleet re-qualification sweeps. |
| `P18` | Wave Rollouts & Canary Applications | Fleet Governance | 3 | Roll shared foundation updates, new gates, and Service Bulletins across ordered exposure waves with SPC soak windows. |
| `P19` | Controlled Retirement & Decommissioning | Fleet Governance | 2 | Make retirement a governed lifecycle stage that verifies zero traffic, archives durable records per statutory rules, tears down routes, and seals a Decommission Record. |
| `P20` | Master Production Scheduling & Human WIP Limits | Plant Operations & Continuity | 3 | Schedule competing plant work under strict priority classes and explicit human WIP caps so emergencies never thrash control-plane roles. |
| `P21` | Factory Model & Compute Supply-Chain Resilience | Plant Operations & Continuity | 3 | Guard the plant's own model providers, multi-family slots, and build compute with pre-qualified fallbacks and spend circuit breakers. |
| `P22` | Zero-Factory Runtime Independence | Plant Operations & Continuity | 2 | Ensure every deployed product operates, fails safe, and degrades cleanly even if the factory control plane is completely offline or compromised. |
| `P23` | Audited Break-Glass & Mandatory Re-Entry Protocol | Plant Operations & Continuity | 2 | Allow dual-authorized emergency hotfixes during real crises strictly under a hard re-entry clock that folds the change back into datum and gauges. |
| `P24` | Immutable Evidentiary Retention & Audit Defensibility | Plant Operations & Continuity | 3 | Archive signed datums, scoped approvals, CoCs, FAI packets, break-glass logs, and decommission records on immutable storage for statutory retention windows. |

---

## **Appendix B. Glossary terms anchored in ZTHR-IV**

| Term | Volume | Meaning |
| :--- | :---: | :--- |
| **Certificate of Conformance (CoC)** | ZTHR-IV | Immutable, content-hashed shipping manifest binding datum revision, build manifest, artifact digest, signed provenance, SAT/FAI verdicts, and Metrology gauge versions (P9). |
| **FAT vs. SAT** | ZTHR-IV | Factory Acceptance Testing (pre-merge bench checks) vs. Site Acceptance Testing (wired, unmocked verification in live Serving/UAT eliminating unplugged logic, P5). |
| **First Article Inspection (FAI)** | ZTHR-IV | Balloon-by-balloon witnessed commissioning evidence packet in Serving/UAT required for new products and Class I revisions before marking Intent Complete (P7). |
| **Gage R&R (MSA)** | ZTHR-IV | Measurement System Analysis quantifying repeatability, reproducibility, bias, and discrimination of non-deterministic judges before allowing automated gating (P2). |
| **Joint Fixture Satisfiability** | ZTHR-IV | Metrology proof that a newly added check does not contradict existing checks, verified by passing the entire combined fixture set on a clean reference build (P3). |
| **Metrology vs. QA** | ZTHR-IV | QA inspects builds against locked gauges and routes rework or disputes; Metrology calibrates, falsifies, qualifies, and recalls the gauges across the fleet (P1). |

---

*Generated from `registry/ecosystem.json` (`ZTHR-QMS-2.0`, SHA-256: `01d2add0b8c00e5a609ed28864959257bc34003856c3a8b632bd4b7bf0aea27f`) under Pattern `B4` (Single Source, Generated Mirrors).*
