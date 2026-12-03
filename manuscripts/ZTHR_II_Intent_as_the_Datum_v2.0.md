# **ZTHR-II — Intent as the Datum**

## **A Pattern Language for Capturing, Measuring, and Governing What Software Must Do**

**Why what software must do should be stated once by the person who knows the work, measured like an engineering drawing, and released as a signed reference any factory can build to.**

Russ Little · Pattern paper · Unified Canon v2.0 · Dec 2, 2026  
Schema `ZTHR-QMS-2.0` · Canonical Registry SHA-256: `01d2add0b8c0` · © 2026 Russ Little. Licensed under CC BY 4.0.  
Part of the four-volume **ZTHR Manufacturing Quality System** (*ZTHR I–IV*; series anchor DOI `10.5281/zenodo.23826734`).

---

## **Abstract**

Unified v2.0 edition of **ZTHR II (*Intent as the Datum*)** (`I1–I28`), adding `I24` (Brownfield Baselines & Dual-Run Parity) and `I25` (Cross-Product Domain Contracts).

***Central proposition.*** *What software must do is stated once, read back as a numbered schematic, and released as a content-hashed datum package (`I27`).*

---

## **1. The problem: fidelity is lost at every hand-off**

Paraphrase drift, vibe specifications, and specification-by-code (`I24`).

---

## **2. Principle one: the expert closest to the work**

No participant may add, reword, or assume intent and pass it as the Domain Holder's (`I7`, `I16`).

---

## **3. Principle two: measured, not described**

Addressable (`I6`), Attributable (`I7`), Assessable (`I8`, `I12`), Honest, Approved (`I16`), Fixed (`I17`).

### **The review question**

> ***Which balloon asks for that, who confirmed it, and what gauge measures it?***

---

## **4. How to read the patterns**

Every pattern is stated in four parts—**Problem**, **Forces**, **Pattern**, and **Consequences**—independent of cloud provider, language, or model vendor. Global ID prefixes (`C`, `I`, `B`, `P`) keep cross-volume citations unambiguous across all 114 patterns in the ZTHR canon.

| Family | Pattern Range | Count |
| :--- | :--- | ---: |
| Capture | `I1–I5` | 5 |
| Schematic | `I6–I11` | 6 |
| Outcomes & Information | `I12–I15` | 4 |
| Authority & Change | `I16–I19` | 4 |
| Composition | `I20–I25` | 6 |
| Hand-Off | `I26–I28` | 3 |

**Upstream seam received:** Receives **SEAM-1** from *ZTHR I*.  
**Downstream artifact released:** `Signed, Content-Hashed Datum Package (datum-package.tar + manifest.sha256)` — Opens **SEAM-2** into *ZTHR III*.

---

## **5. Capture (`I1–I5`)**

### **Pattern I1. Rough Is Fine**

**Problem.** Demanding formal templates upfront excludes domain experts and forces translation through intermediaries, introducing paraphrase drift.

**Forces.** Balances capture rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`I2`, `I3`, `I6`, `I7`).

**Pattern.** Ingest notes, transcripts, sketches, demos, or existing docs into one canonical intake while keeping verbatim source words strictly separable from derived structure.

**Consequences.** Enforces **Accept intent in whatever rough form experts supply while preserving exact verbatim wording and origin.** Connects upstream from `C5` and feeds downstream into `I2`, `I3`, `I6`, `I7`. Adoption stage: **Stage 1** · Primary roles: Product, Engineering.

### **Pattern I2. Independent Readers, Compared**

**Problem.** A single model or analyst resolves ambiguity silently, mixing what the expert said with plausible guesses.

**Forces.** Balances capture rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`I4`, `I7`, `I24`, `B20`).

**Pattern.** Run two independent model families—or distinct domain specialists—into the same schema on verbatim words, turning disagreements into minimal concrete boundary questions.

**Consequences.** Enforces **Have at least two independent readers interpret consequential prose and surface every disagreement as a concrete example.** Connects upstream from `I1` and feeds downstream into `I4`, `I7`, `I24`, `B20`. Adoption stage: **Stage 2** · Primary roles: Product, Engineering.

### **Pattern I3. Deterministic Before Model**

**Problem.** Routing every capture step through generative models makes specification non-reproducible and drifts across runs.

**Forces.** Balances capture rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`I4`, `I5`, `I8`, `I27`, `B18`).

**Pattern.** Execute versioned deterministic rules in fixed order for missing units, incomplete tables, required pairings, critical control checks, lexicon lookups, and package assembly.

**Consequences.** Enforces **Run repeatable deterministic rules for normalization, structural gaps, pairings, lexicon lookups, and packaging before calling models.** Connects upstream from `I1` and feeds downstream into `I4`, `I5`, `I8`, `I27`, `B18`. Adoption stage: **Stage 1** · Primary roles: Engineering, Metrology.

### **Pattern I4. Ask Only What Changes the Build**

**Problem.** Exhaustive requirements questionnaires burn out domain experts, causing rushed answers or abandonment.

**Forces.** Balances capture rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`I8`, `I16`, `I18`, `I19`).

**Pattern.** Trace every holder question to a deterministic gap or reader disagreement, show two concrete situations stating whose experience changes, and rank by harm and reversal cost.

**Consequences.** Enforces **Rank open questions by consequence and ask only minimal boundary questions whose answers alter what gets built.** Connects upstream from `I2`, `I3` and feeds downstream into `I8`, `I16`, `I18`, `I19`. Adoption stage: **Stage 1** · Primary roles: Product.

### **Pattern I5. The Lexicon of Feel**

**Problem.** Experiential qualities vanish in engineering because prose cannot fail a build, while forcing jargon onto experts breaks authority.

**Forces.** Balances capture rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`I8`, `I19`, `I23`, `P6`).

**Pattern.** Maintain a versioned design lexicon pairing experiential phrases with concrete examples and verifiable tolerances per audience context; surface mappings as assumptions for confirmation.

**Consequences.** Enforces **Map recurring human experiential phrases ('calm', 'snappy') to versioned, context-scoped, machine-checkable measures.** Connects upstream from `C9`, `I3` and feeds downstream into `I8`, `I19`, `I23`, `P6`. Adoption stage: **Stage 2** · Primary roles: Product, Marketing, Metrology.

---

## **6. Schematic (`I6–I11`)**

### **Pattern I6. Balloon Every Statement**

**Problem.** Positional references ('bullet 3 under alerts') break on the first edit, severing code, gauges, and audits from intent.

**Forces.** Balances schematic rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`I7`, `I9`, `I10`, `I11`, `I17`, `I23`, `I27`).

**Pattern.** Key balloon IDs to semantic identity (recording parent links on splits); require code, gauges, manifests, Promise Ledger entries, and change notices to cite balloon IDs.

**Consequences.** Enforces **Assign every independently changeable obligation a permanent semantic balloon ID surviving reordering and edits.** Connects upstream from `C21`, `C23`, `I1` and feeds downstream into `I7`, `I9`, `I10`, `I11`, `I17`, `I23`, `I27`. Adoption stage: **Stage 1** · Primary roles: Product, Engineering, Metrology.

### **Pattern I7. Say Who Supplied It**

**Problem.** Specifications blending verbatim expert words, model inferences, and defaults cannot be trusted line by line.

**Forces.** Balances schematic rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`I16`, `I19`, `I26`).

**Pattern.** Track source, proposer, and confirmation state on every balloon and render provenance cleanly on read-back; only holder words or explicit confirmation elevate a line to confirmed.

**Consequences.** Enforces **Record original source, proposer, and confirmation authority separately on every statement.** Connects upstream from `I1`, `I2`, `I6` and feeds downstream into `I16`, `I19`, `I26`. Adoption stage: **Stage 1** · Primary roles: Product, Legal.

### **Pattern I8. A Tolerance on Every Measure**

**Problem.** Words like 'fast', 'same day', and 'rarely' read like requirements yet cannot deterministically fail a build.

**Forces.** Balances schematic rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`I9`, `I12`, `I23`, `B12`, `P6`, `P8`).

**Pattern.** Specify exact units, reference events, calendars/boundaries, and variation bounds (or worked examples + named assessor for qualitative outcomes); raise missing tolerances as questions.

**Consequences.** Enforces **Require quantity, unit, reference event, observation boundary, and allowed variation on every measurable obligation.** Connects upstream from `C11`, `C13`, `I3`, `I4`, `I5` and feeds downstream into `I9`, `I12`, `I23`, `B12`, `P6`, `P8`. Adoption stage: **Stage 1** · Primary roles: Product, Metrology.

### **Pattern I9. Mark the Special Characteristics**

**Problem.** Uniform requirement lists bury the few invariants whose failure causes irreversible harm or legal breach.

**Forces.** Balances schematic rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`I14`, `I27`, `B8`, `B9`, `P6`, `P7`).

**Pattern.** Mark critical/significant balloons, bind each to a named control, owner, rationale, and boundary evidence (e.g., actual delayed dispatch paths); block release if unbound.

**Consequences.** Enforces **Flag the rare high-harm obligations as critical/significant and bind each to an explicit, evidenced control.** Connects upstream from `I6`, `I8` and feeds downstream into `I14`, `I27`, `B8`, `B9`, `P6`, `P7`. Adoption stage: **Stage 2** · Primary roles: Product, Metrology, Legal.

### **Pattern I10. Title and Revision Blocks**

**Problem.** Git commit diffs record text edits, not semantic intent revisions, approval scope, or business rationale.

**Forces.** Balances schematic rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`I17`, `I18`, `I27`, `P9`).

**Pattern.** Include a Title Block (identity, job, authorities, revision, open gaps, approvals) and Revision Block (change class, affected balloons, plain-language reason + immutable archive).

**Consequences.** Enforces **Give every schematic structured identity, named authorities, lifecycle state, and plain-language revision history.** Connects upstream from `I6` and feeds downstream into `I17`, `I18`, `I27`, `P9`. Adoption stage: **Stage 1** · Primary roles: Product, Legal.

### **Pattern I11. Notes Are Not Requirements**

**Problem.** Temporary workarounds written beside obligations lose context and harden into permanent unintended requirements.

**Forces.** Balances schematic rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`I18`, `I19`, `I27`).

**Pattern.** Store engineering notes (with owner and retirement condition) and deployment variants in separate linked sections; notes never alter what the software owes users.

**Consequences.** Enforces **Isolate temporary implementation compromises and deployment variants from binding business obligations.** Connects upstream from `I6` and feeds downstream into `I18`, `I19`, `I27`. Adoption stage: **Stage 2** · Primary roles: Engineering, Product.

---

## **7. Outcomes & Information (`I12–I15`)**

### **Pattern I12. Outcomes Before Build**

**Problem.** Criteria invented after looking at generated screens turn evaluation into rationalization.

**Forces.** Balances outcomes & information rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`I23`, `B15`, `P6`, `P7`).

**Pattern.** Require every outcome—including forbidden states and the receiving side of hand-offs—to declare assessment method, target, and evidence before build; incomplete outcomes block release.

**Consequences.** Enforces **Define who is served, accomplishment criteria, forbidden results, passing targets, and inspectable evidence before generation.** Connects upstream from `C1`, `C18`, `I8` and feeds downstream into `I23`, `B15`, `P6`, `P7`. Adoption stage: **Stage 1** · Primary roles: Product, Metrology.

### **Pattern I13. Information Is the Asset**

**Problem.** Screens are rebuilt frequently while durable information outlives every UI, stack, and vendor; sloppy fields collapse vital distinctions.

**Forces.** Balances outcomes & information rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`I14`, `I15`, `I24`, `I25`, `B16`, `P11`, `P19`, `P24`).

**Pattern.** Approve domain record meanings, event distinctions (e.g., desk receipt vs. ledger post), retention rules, and migration invariants explicitly; explicit legacy schemas override inference.

**Consequences.** Enforces **Specify durable records, semantic event distinctions, lifecycle, sensitivity, and non-destructive migration alongside intent.** Connects upstream from `C10` and feeds downstream into `I14`, `I15`, `I24`, `I25`, `B16`, `P11`, `P19`, `P24`. Adoption stage: **Stage 1** · Primary roles: Product, Engineering, Legal.

### **Pattern I14. Compliance Inside the Intent**

**Problem.** Post-build compliance audits uncover missing audit trails, prohibited field capture, and unguarded exports too late.

**Forces.** Balances outcomes & information rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`I27`, `B7`, `B28`, `P9`, `P24`).

**Pattern.** Carry machine-readable compliance scope, sensitive-data rules, inbound license rules, and named attestors for non-software practices inside the released datum package.

**Consequences.** Enforces **Encode regulatory applicability, sensitive-data inventory, control owners, and software-vs-org boundaries inside the datum.** Connects upstream from `C16`, `I9`, `I13` and feeds downstream into `I27`, `B7`, `B28`, `P9`, `P24`. Adoption stage: **Stage 2** · Primary roles: Legal, Product, Engineering.

### **Pattern I15. Defined Always, Enabled by Choice**

**Problem.** Bolted-on APIs and agent tools bypass primary screen authorization, isolation, and audit guarantees.

**Forces.** Balances outcomes & information rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`I25`, `I27`, `B29`, `P12`).

**Pattern.** Where multi-surface or partner reuse is credible, define contracts once from the datum and govern surface enablement through release config; disabled surfaces fail closed.

**Consequences.** Enforces **Define reusable APIs, events, and agent tools once from the datum under identical isolation/audit rules, toggling enablement via config.** Connects upstream from `I13` and feeds downstream into `I25`, `I27`, `B29`, `P12`. Adoption stage: **Stage 3** · Primary roles: Engineering, Product.

---

## **8. Authority & Change (`I16–I19`)**

### **Pattern I16. The Holder Signs**

**Problem.** Committee ownership blurs accountability; forcing non-engineers to sign dense technical appendices invites rubber-stamping.

**Forces.** Balances authority & change rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`I17`, `I18`, `I26`, `I27`, `P7`, `P24`).

**Pattern.** Record scoped signatures (business promise, event semantics, gauge mapping) against plain read-backs; altering a single word in scope invalidates approval until re-signed.

**Consequences.** Enforces **Bind cryptographic approval to both exact reviewed content and the signer's specific scope of competence.** Connects upstream from `C8`, `I4`, `I7` and feeds downstream into `I17`, `I18`, `I26`, `I27`, `P7`, `P24`. Adoption stage: **Stage 1** · Primary roles: Product, Legal.

### **Pattern I17. Release Under Change Control**

**Problem.** Living docs edited in place make it impossible to tell why a previously passing build now fails.

**Forces.** Balances authority & change rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`I18`, `I27`, `B17`, `P1`, `P4`, `P9`).

**Pattern.** Publish immutable numbered revisions; separate code repairs, Metrology gauge repairs (preserving prior gauges/verdicts), and authorized datum revisions; require human authorization to edit locked journeys.

**Consequences.** Enforces **Build strictly against immutable revisions and separate implementation repairs, gauge repairs, and datum revisions.** Connects upstream from `C5`, `I6`, `I10`, `I16` and feeds downstream into `I18`, `I27`, `B17`, `P1`, `P4`, `P9`. Adoption stage: **Stage 1** · Primary roles: Product, Engineering, Metrology.

### **Pattern I18. Class II by Delegation, Class I by Signature**

**Problem.** Escalating every minor clarification stalls the factory; resolving genuine policy changes silently in code drifts intent.

**Forces.** Balances authority & change rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`I19`, `P4`, `P7`, `P13`).

**Pattern.** Classify changes balloon by balloon: within-tolerance, implementation bug, gauge defect (Metrology), Class II delegated clarification (preserves form/fit/function), or Class I holder-signed revision.

**Consequences.** Enforces **Route minor in-scope clarifications under standing delegation while requiring holder signatures for obligation or stricter-gate shifts.** Connects upstream from `C23`, `C27`, `I4`, `I10`, `I11`, `I16`, `I17` and feeds downstream into `I19`, `P4`, `P7`, `P13`. Adoption stage: **Stage 2** · Primary roles: Product, Engineering, Metrology.

### **Pattern I19. Assumptions Wait for Confirmation**

**Problem.** Unconfirmed factory clarifications quietly harden into permanent product behavior if never reviewed by the holder.

**Forces.** Balances authority & change rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`I26`, `P16`).

**Pattern.** Mark every non-holder default with supplier, rationale, and cap; require explicit confirmation, edit, or rejection at the next Class I signature or cap breach.

**Consequences.** Enforces **Keep delegated defaults and lexicon mappings visibly marked as unconfirmed assumptions and retire them on a hard cadence.** Connects upstream from `I4`, `I5`, `I7`, `I11`, `I18` and feeds downstream into `I26`, `P16`. Adoption stage: **Stage 2** · Primary roles: Product, Engineering.

---

## **9. Composition (`I20–I25`)**

### **Pattern I20. Product Lines Before Products**

**Problem.** Starting every product from a blank page repeats boilerplate decisions and breeds contradictory conventions across siblings.

**Forces.** Balances composition rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`I21`, `I25`, `B1`, `P14`).

**Pattern.** Maintain versioned product-line datums carrying shared policies, lexicon entries, and compliance baselines; individual products declare their inherited line revision and delta.

**Consequences.** Enforces **Inherit shared domain context, identity, audit, and compliance baselines from a versioned product line so new products specify only their delta.** Connects upstream from `C2` and feeds downstream into `I21`, `I25`, `B1`, `P14`. Adoption stage: **Stage 3** · Primary roles: Product, Engineering.

### **Pattern I21. Parts Have Envelopes, Not Just Names**

**Problem.** Generators pick parts by plausible names and stretch them beyond what they were qualified to handle.

**Forces.** Balances composition rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`I22`, `B2`, `P15`).

**Pattern.** Require every catalog part to carry a machine-readable envelope (load, compliance scope, companion controls, prohibited uses) checked against the product's charter and datum.

**Consequences.** Enforces **Document each catalog part's qualified operating envelope, exclusions, companion controls, and known failure modes.** Connects upstream from `C2`, `I20` and feeds downstream into `I22`, `B2`, `P15`. Adoption stage: **Stage 3** · Primary roles: Engineering, Metrology.

### **Pattern I22. Assemble From Qualified Parts**

**Problem.** Undocumented reuse hides where shared code lives, preventing fleet-wide impact analysis when a part needs patching.

**Forces.** Balances composition rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`I27`, `B2`, `B3`, `P9`, `P15`).

**Pattern.** Emit a version-pinned build manifest tracing every balloon either to a qualified catalog part number (inside its envelope) or an explicitly scoped custom delta.

**Consequences.** Enforces **Compile an explicit build manifest mapping balloons to exact pinned catalog part versions and isolated local deltas.** Connects upstream from `I21` and feeds downstream into `I27`, `B2`, `B3`, `P9`, `P15`. Adoption stage: **Stage 3** · Primary roles: Engineering.

### **Pattern I23. Journeys From the Intent**

**Problem.** Component checks pass individually while tolerance stack-up breaks the real activity a user came to accomplish.

**Forces.** Balances composition rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`I26`, `I27`, `B15`, `B16`, `B17`, `P5`, `P6`).

**Pattern.** Generate functional journeys directly from confirmed outcomes, operating conditions, and lexicon tolerances—explicitly verifying both initiating and receiving sides of every hand-off.

**Consequences.** Enforces **Derive whole-activity user journeys—covering both sides of hand-offs—directly from signed balloons and outcomes.** Connects upstream from `C9`, `C24`, `I5`, `I6`, `I8`, `I12` and feeds downstream into `I26`, `I27`, `B15`, `B16`, `B17`, `P5`, `P6`. Adoption stage: **Stage 1** · Primary roles: Product, Metrology.

### **Pattern I24. Brownfield Baselines & Dual-Run Parity**

**Problem.** Most enterprises inherit undocumented legacy monoliths; guessing specs misses critical rules while blindly copying code enshrines historical bugs.

**Forces.** Balances composition rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`I26`, `I27`, `B16`, `P5`, `P10`).

**Pattern.** Wrap legacy surfaces in external journeys first, extract an unconfirmed baseline datum for holder triage (confirming obligations while pruning bugs), and run dual-run shadow parity until unexplained divergence reaches zero before slice cutover.

**Consequences.** Enforces **Extract unconfirmed baseline datums from legacy systems and verify strangler-fig replacements via dual-run shadow parity without enshrining bugs.** Connects upstream from `C10`, `I2`, `I13` and feeds downstream into `I26`, `I27`, `B16`, `P5`, `P10`. Adoption stage: **Stage 3** · Primary roles: Product, Engineering, Metrology.

### **Pattern I25. Cross-Product Domain Contracts**

**Problem.** Individual apps can each pass their own datum while inter-product seams break from semantic drift (e.g., differing definitions of 'paid').

**Forces.** Balances composition rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`I27`, `B32`, `P6`, `P14`, `P15`).

**Pattern.** Publish shared canonical domain contracts owned above individual products and run cross-application end-to-end journeys and consumer-driven contract gates before any sibling ships a breaking semantic change.

**Consequences.** Enforces **Govern shared canonical domain entities and events at the product-line or enterprise level with consumer-driven contract checks.** Connects upstream from `I13`, `I15`, `I20` and feeds downstream into `I27`, `B32`, `P6`, `P14`, `P15`. Adoption stage: **Stage 3** · Primary roles: Product, Engineering, Metrology.

---

## **10. Hand-Off (`I26–I28`)**

### **Pattern I26. Read Back Through Multiple Lenses**

**Problem.** Dense monolithic specs hide contradictions across roles until users encounter them in production.

**Forces.** Balances hand-off rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`I27`).

**Pattern.** Project the single schematic into tailored read-backs—frontline user, counterparty/receiver, operator, compliance, and engineer—highlighting unconfirmed assumptions and concrete 4:55/5:00-style boundary cases before signing.

**Consequences.** Enforces **Render the schematic back through plain role-specific lenses and worked boundary cases before collecting signatures.** Connects upstream from `I7`, `I16`, `I19`, `I23`, `I24` and feeds downstream into `I27`. Adoption stage: **Stage 1** · Primary roles: Product, Legal, Operations.

### **Pattern I27. Plain, Self-Contained, Hashed Package**

**Problem.** Specifications trapped inside proprietary vendor tools lock teams in and prevent clean rebuilds across new models or factories.

**Forces.** Balances hand-off rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`I28`, `B4`, `B12`, `P9`, `P24`).

**Pattern.** Export a deterministic, human- and machine-readable package pinned by a root content hash so any factory, stack, or independent rebuilder can verify and build to identical terms.

**Consequences.** Enforces **Release the complete datum—schematic, contracts, data model, compliance, manifest, and journeys—as a tool-independent, content-hashed bundle.** Connects upstream from `I3`, `I6`, `I9`, `I10`, `I11`, `I14`, `I15`, `I16`, `I17`, `I22`, `I23`, `I24`, `I25`, `I26` and feeds downstream into `I28`, `B4`, `B12`, `P9`, `P24`. Adoption stage: **Stage 1** · Primary roles: Engineering, Metrology.

### **Pattern I28. Derived Agent Brief, Never Authoritative**

**Problem.** Hand-edited agent prompts drift from signed requirements within days and quietly substitute prompt prose for real obligations.

**Forces.** Balances hand-off rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`B4`, `B5`, `B26`).

**Pattern.** Generate execution briefs deterministically from the hashed datum package with freshness checks (B4); briefs guide search speed but never override the package or its locked gauges.

**Consequences.** Enforces **Compile concise execution briefs for coding agents from the hashed package while keeping the package itself sole authority.** Connects upstream from `I27` and feeds downstream into `B4`, `B5`, `B26`. Adoption stage: **Stage 2** · Primary roles: Engineering.


---

## **11. Authority, boundaries, and structural denial**

Scoped approvals (`I16`), Class II assumptions (`I18`, `I19`), and separation from gauge defects (`P1`, `P4`).

---

## **12. Closed loops and system dynamics**

Governs **Loop 3** (`I18`, `I19`) and **Loop 7** (`I3`, `I5`).

---

## **13. Following the 4:55 receipt anchor thread through ZTHR-II**

The 4:55 desk receipt vs. 5:00 ERP ledger batch resolved via `I1`, `I2`, `I4`, `I6`, `I9`, `I13`, `I24`, `I25`, `I26`, `I16`, `I27`, `I28`.

---

## **14. What changes for people**

Domain Holders answer ranked boundary questions (`I4`) and sign plain read-backs (`I26`).

---

## **15. Adopting ZTHR-II in four stages**

Stages 1–4 across `I1–I28`.

---

## **16. How to evaluate it — unified series scorecard**

All four ZTHR volumes report against one shared six-metric executive scorecard so reuse economics, unit meters, intent completion, and recall latency stay comparable across the entire enterprise:

| ID | Shared Series Metric | What It Tests | Governing Patterns |
| :---: | :--- | :--- | :--- |
| `M1` | **Live Intent Completion Rate** | Are real users completing the jobs the software was bred to do? | `C1`, `I12`, `P6`, `P8` |
| `M2` | **Cost per Recurring vs. Novel Obligation** | Is horizontal breeding-line reuse driving recurring obligation cost down? | `C2`, `C7`, `B2`, `P15` |
| `M3` | **Metered Unit Cost-to-Serve & Plant P&L Ratio** | Are runtime, tokens, verification burn, and Plant P&L inside tolerance? | `C4`, `C7`, `C13`, `P8` |
| `M4` | **Irreducible Exception Minutes / 1,000 Jobs** | Are we training out routine support while funding real human judgment desks? | `C18`, `C20`, `B30`, `P8` |
| `M5` | **Escaped Defect Rate & Unplugged-Logic Rejections** | Are FAT/SAT/Metrology catching defects before users ever touch them? | `B8`, `B11`, `P5`, `P6` |
| `M6` | **Metrology Recall & Service Bulletin Closure Latency** | How fast do gauge recalls and security/catalog fixes reach live Serving across the fleet? | `P3`, `P4`, `P15`, `P16` |


**Volume II Health Checks:** Post-sign redline rate, assumption age (`I19`), brownfield divergence (`I24`).

---

## **17. Lineage**

ASME Y14.5 GD&T, AS9102, APQP/PPAP, strangler-fig modernization, CDC testing.

---

## **18. What this language does not claim**

Not that a signed datum proves market wisdom (`C27`) or replaces legal certification (`I14`).

---

## **19. Anticipated objections and open questions**

Datum locks one small release for days while code regenerates cheaply.

---

## **20. Conclusion**

Across **SEAM-2**, **ZTHR III (*The Fixture Inversion*)** builds inside governed jigs and gauges.

---

## **Appendix A. Canonical pattern index (`I1–I28`)**

| ID | Pattern | Family | Stage | In one line |
| :--- | :--- | :--- | :---: | :--- |
| `I1` | Rough Is Fine | Capture | 1 | Accept intent in whatever rough form experts supply while preserving exact verbatim wording and origin. |
| `I2` | Independent Readers, Compared | Capture | 2 | Have at least two independent readers interpret consequential prose and surface every disagreement as a concrete example. |
| `I3` | Deterministic Before Model | Capture | 1 | Run repeatable deterministic rules for normalization, structural gaps, pairings, lexicon lookups, and packaging before calling models. |
| `I4` | Ask Only What Changes the Build | Capture | 1 | Rank open questions by consequence and ask only minimal boundary questions whose answers alter what gets built. |
| `I5` | The Lexicon of Feel | Capture | 2 | Map recurring human experiential phrases ('calm', 'snappy') to versioned, context-scoped, machine-checkable measures. |
| `I6` | Balloon Every Statement | Schematic | 1 | Assign every independently changeable obligation a permanent semantic balloon ID surviving reordering and edits. |
| `I7` | Say Who Supplied It | Schematic | 1 | Record original source, proposer, and confirmation authority separately on every statement. |
| `I8` | A Tolerance on Every Measure | Schematic | 1 | Require quantity, unit, reference event, observation boundary, and allowed variation on every measurable obligation. |
| `I9` | Mark the Special Characteristics | Schematic | 2 | Flag the rare high-harm obligations as critical/significant and bind each to an explicit, evidenced control. |
| `I10` | Title and Revision Blocks | Schematic | 1 | Give every schematic structured identity, named authorities, lifecycle state, and plain-language revision history. |
| `I11` | Notes Are Not Requirements | Schematic | 2 | Isolate temporary implementation compromises and deployment variants from binding business obligations. |
| `I12` | Outcomes Before Build | Outcomes & Information | 1 | Define who is served, accomplishment criteria, forbidden results, passing targets, and inspectable evidence before generation. |
| `I13` | Information Is the Asset | Outcomes & Information | 1 | Specify durable records, semantic event distinctions, lifecycle, sensitivity, and non-destructive migration alongside intent. |
| `I14` | Compliance Inside the Intent | Outcomes & Information | 2 | Encode regulatory applicability, sensitive-data inventory, control owners, and software-vs-org boundaries inside the datum. |
| `I15` | Defined Always, Enabled by Choice | Outcomes & Information | 3 | Define reusable APIs, events, and agent tools once from the datum under identical isolation/audit rules, toggling enablement via config. |
| `I16` | The Holder Signs | Authority & Change | 1 | Bind cryptographic approval to both exact reviewed content and the signer's specific scope of competence. |
| `I17` | Release Under Change Control | Authority & Change | 1 | Build strictly against immutable revisions and separate implementation repairs, gauge repairs, and datum revisions. |
| `I18` | Class II by Delegation, Class I by Signature | Authority & Change | 2 | Route minor in-scope clarifications under standing delegation while requiring holder signatures for obligation or stricter-gate shifts. |
| `I19` | Assumptions Wait for Confirmation | Authority & Change | 2 | Keep delegated defaults and lexicon mappings visibly marked as unconfirmed assumptions and retire them on a hard cadence. |
| `I20` | Product Lines Before Products | Composition | 3 | Inherit shared domain context, identity, audit, and compliance baselines from a versioned product line so new products specify only their delta. |
| `I21` | Parts Have Envelopes, Not Just Names | Composition | 3 | Document each catalog part's qualified operating envelope, exclusions, companion controls, and known failure modes. |
| `I22` | Assemble From Qualified Parts | Composition | 3 | Compile an explicit build manifest mapping balloons to exact pinned catalog part versions and isolated local deltas. |
| `I23` | Journeys From the Intent | Composition | 1 | Derive whole-activity user journeys—covering both sides of hand-offs—directly from signed balloons and outcomes. |
| `I24` | Brownfield Baselines & Dual-Run Parity | Composition | 3 | Extract unconfirmed baseline datums from legacy systems and verify strangler-fig replacements via dual-run shadow parity without enshrining bugs. |
| `I25` | Cross-Product Domain Contracts | Composition | 3 | Govern shared canonical domain entities and events at the product-line or enterprise level with consumer-driven contract checks. |
| `I26` | Read Back Through Multiple Lenses | Hand-Off | 1 | Render the schematic back through plain role-specific lenses and worked boundary cases before collecting signatures. |
| `I27` | Plain, Self-Contained, Hashed Package | Hand-Off | 1 | Release the complete datum—schematic, contracts, data model, compliance, manifest, and journeys—as a tool-independent, content-hashed bundle. |
| `I28` | Derived Agent Brief, Never Authoritative | Hand-Off | 2 | Compile concise execution briefs for coding agents from the hashed package while keeping the package itself sole authority. |

---

## **Appendix B. Glossary terms anchored in ZTHR-II**

| Term | Volume | Meaning |
| :--- | :---: | :--- |
| **Balloon** | ZTHR-II | A single independently changeable obligation on a schematic carrying a permanent semantic ID (I6). |
| **Class I vs. Class II Change** | ZTHR-II | Class I alters a signed obligation or tightens acceptance criteria (holder signature required); Class II settles in-scope detail preserving form, fit, and function under standing delegation (I18). |
| **Datum** | ZTHR-II | The fixed, immutable, scoped-signed specification package for a release against which every candidate build and gauge is measured (I27). |

---

*Generated from `registry/ecosystem.json` (`ZTHR-QMS-2.0`, SHA-256: `01d2add0b8c00e5a609ed28864959257bc34003856c3a8b632bd4b7bf0aea27f`) under Pattern `B4` (Single Source, Generated Mirrors).*
