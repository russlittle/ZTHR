# **ZTHR-III — The Fixture Inversion**

## **A Pattern Language for Autonomous Construction, Verification, and Runtime Containment**

**Why software built by AI earns its quality from governed jigs, falsification-proven gauges, independent representations, and plant security—never from trusting the author.**

Russ Little · Pattern paper · Unified Canon v2.0 · Dec 2, 2026  
Schema `ZTHR-QMS-2.0` · Canonical Registry SHA-256: `01d2add0b8c0` · © 2026 Russ Little. Licensed under CC BY 4.0.  
Part of the four-volume **ZTHR Manufacturing Quality System** (*ZTHR I–IV*; series anchor DOI `10.5281/zenodo.23826734`).

---

## **Abstract**

Unified v2.0 edition of **ZTHR III (*The Fixture Inversion*)** (`B1–B35`), adding `B26` (Stuck-State Convergence) and Plant Security (`B33–B35`).

***Central proposition.*** *Nothing is accepted because it says so; quality comes from governed jigs, falsification-proven gauges, and a quorum-governed control plane.*

---

## **1. The problem: generation outran assurance**

Reviewer bottleneck, echo chamber (`B20`), and probabilistic governance.

---

## **2. Principle one: Symmetric Zero Trust (SZT)**

Claims count only on evidence the claimant does not control; extends to Plant Security (`B33–B35`).

---

## **3. Principle two: the Fixture Inversion (and Zero-Fatigue Exhaustiveness)**

Jigs (`B1–B6`), gauges (`B7–B14`), locked journeys (`B15–B17`), and `B26` stuck-state convergence (`P3`, `P4`, `I18`).

### **The review question**

> ***Which fixture forces that, and has it been shown to bite?***

---

## **4. How to read the patterns**

Every pattern is stated in four parts—**Problem**, **Forces**, **Pattern**, and **Consequences**—independent of cloud provider, language, or model vendor. Global ID prefixes (`C`, `I`, `B`, `P`) keep cross-volume citations unambiguous across all 114 patterns in the ZTHR canon.

| Family | Pattern Range | Count |
| :--- | :--- | ---: |
| Construction (Jigs) | `B1–B6` | 6 |
| Verification (Gauges) | `B7–B14` | 8 |
| Intent Execution | `B15–B17` | 3 |
| Independence | `B18–B21` | 4 |
| Autonomous Floor Control | `B22–B26` | 5 |
| Runtime & Environment | `B27–B32` | 6 |
| Plant Security | `B33–B35` | 3 |

**Upstream seam received:** Receives **SEAM-2** from *ZTHR II*.  
**Downstream artifact released:** `FAT-Verified Candidate Build & Signed Provenance Attestation (build-attestation.json)` — Opens **SEAM-3** into *ZTHR IV*.

---

## **5. Construction (Jigs) (`B1–B6`)**

### **Pattern B1. Governed Foundation** *(Published ZTHR v1: v1 P1)*

**Problem.** Generators asked to start fresh reinvent auth, RBAC, audit trails, and deployment differently every time, creating unbounded risk.

**Forces.** Balances construction (jigs) rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`B2`, `B3`, `B4`, `P15`).

**Pattern.** Deliver a versioned foundation assembled from the strongest implementations; forbid local edits and roll foundation updates through each app's own admission gates.

**Consequences.** Enforces **Start every application on a versioned shared foundation carrying identity, authorization, audit, deploy, and required checks.** Connects upstream from `I20` and feeds downstream into `B2`, `B3`, `B4`, `P15`. Adoption stage: **Stage 1** · Primary roles: Engineering.

### **Pattern B2. Parts Catalog with Purpose Notes** *(Published ZTHR v1: v1 P2)*

**Problem.** Without purpose notes and dependency planners, generators pick bare code by plausible name or omit required safety companions.

**Forces.** Balances construction (jigs) rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`B3`, `B5`, `B34`, `P15`).

**Pattern.** Package reusable capabilities with manifests, purpose/exclusion notes, and failing tests; resolve dependencies through one shared planner that structurally enforces companion controls.

**Consequences.** Enforces **Assemble from qualified catalog parts carrying purpose notes, dependency/conflict planning, tests, and structural companion controls.** Connects upstream from `C2`, `I21`, `I22`, `B1` and feeds downstream into `B3`, `B5`, `B34`, `P15`. Adoption stage: **Stage 2** · Primary roles: Engineering.

### **Pattern B3. Test the Part Where It Lives** *(Published ZTHR v1: v1 P3)*

**Problem.** Parts tested only inside a catalog repo pass locally while breaking real consumer imports, compilers, or configurations.

**Forces.** Balances construction (jigs) rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`B10`, `B34`).

**Pattern.** Assemble a real consumer starter template with merged dependencies and run every part's failing-first tests there; hold untested parts at a zero ratchet and track upstream origin hashes.

**Consequences.** Enforces **Test every catalog part inside a freshly assembled realistic consumer application, not in catalog isolation.** Connects upstream from `I22`, `B1`, `B2` and feeds downstream into `B10`, `B34`. Adoption stage: **Stage 2** · Primary roles: Engineering, Metrology.

### **Pattern B4. Single Source, Generated Mirrors** *(Published ZTHR v1: v1 P4)*

**Problem.** Facts duplicated across hand-edited files drift silently until indexes, briefs, and docs contradict the running system.

**Forces.** Balances construction (jigs) rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`B10`, `B14`).

**Pattern.** Generate all derivatives deterministically from one canonical source, fail builds on freshness drift, and publish content hashes distinguishing identical, behind, and locally modified states.

**Consequences.** Enforces **Keep one hand-authored source per fact; generate every mirror, index, brief, and doc with content-hash freshness gates.** Connects upstream from `I27`, `I28`, `B1` and feeds downstream into `B10`, `B14`. Adoption stage: **Stage 1** · Primary roles: Engineering.

### **Pattern B5. Describe, Never Write** *(Published ZTHR v1: v1 P5)*

**Problem.** Giving factory services remote write permissions turns tooling into an arbitrary code-drop vector across every reachable repo.

**Forces.** Balances construction (jigs) rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`B7`, `B19`).

**Pattern.** Emit ordered installation plans (parts, hashes, conflicts, companion verdicts) for the coding session to apply locally inside session-hook guardrails and submit through normal admission.

**Consequences.** Enforces **Factory interfaces return structured installation plans; only the session's own admitted change writes into repositories.** Connects upstream from `I28`, `B2` and feeds downstream into `B7`, `B19`. Adoption stage: **Stage 2** · Primary roles: Engineering.

### **Pattern B6. Authorship Tiers by Consequence** *(Published ZTHR v1: v1 P6)*

**Problem.** Treating an internal dashboard and regulated authorization logic as identical authoring acts exposes high-stakes systems to hallucination.

**Forces.** Balances construction (jigs) rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`B7`, `B19`).

**Pattern.** Restrict what the generator may emit by consequence tier; in assembly-only and config-only tiers, remove the channel to emit arbitrary application code altogether.

**Consequences.** Enforces **Dial generator authorship down as consequence rises: Code Under Fixtures -> Code Inside Parts -> Assembly Only -> Config Only.** Connects upstream from `C12` and feeds downstream into `B7`, `B19`. Adoption stage: **Stage 2** · Primary roles: Engineering, Executive, Metrology.

---

## **6. Verification (Gauges) (`B7–B14`)**

### **Pattern B7. Zero-Bypass Admission** *(Published ZTHR v1: v1 P7)*

**Problem.** Any check someone can bypass becomes advisory under schedule pressure while still appearing required on dashboards.

**Forces.** Balances verification (gauges) rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`B8`, `B9`, `B19`, `B35`, `P9`, `P16`, `P23`).

**Pattern.** Enforce zero bypass actors, block history rewrites, verify live branch rules against committed expectations on schedule, and require five-stage admission tied to the exact candidate digest.

**Consequences.** Enforces **Make every running check required with zero bypass actors, verified continuously against committed branch-rule expectations.** Connects upstream from `C16`, `I14`, `B5`, `B6` and feeds downstream into `B8`, `B9`, `B19`, `B35`, `P9`, `P16`, `P23`. Adoption stage: **Stage 1** · Primary roles: Engineering, Metrology, Operations.

### **Pattern B8. Prove the Gate Can Fail** *(Published ZTHR v1: v1 P8)*

**Problem.** Test suites accumulate vacuous passes—mocked assertions or dead paths—that stay green forever while catching nothing.

**Forces.** Balances verification (gauges) rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`B11`, `P1`, `P3`, `P4`).

**Pattern.** Maintain a planted-defect falsification harness requiring green on clean tree and red on planted defect; invalidate proof automatically whenever the gate's content hash changes.

**Consequences.** Enforces **Prove every named safety gate goes red on a planted defect, pinned to the gate's own content hash.** Connects upstream from `I9`, `B7` and feeds downstream into `B11`, `P1`, `P3`, `P4`. Adoption stage: **Stage 1** · Primary roles: Metrology, Engineering.

### **Pattern B9. Unknown Is a State** *(Published ZTHR v1: v1 P9)*

**Problem.** Two-valued tooling treats an empty scan path, skipped job, or swallowed API error as 'zero findings' and turns green.

**Forces.** Balances verification (gauges) rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`B23`, `P2`, `P12`, `P16`).

**Pattern.** Enforce scope/coverage floors on every scanner and report unread or incomplete checks explicitly as Unknown—withholding every permission a pass would grant.

**Consequences.** Enforces **Use three-valued verdicts (pass, fail, unknown) and never convert missing, errored, or skipped evidence into pass.** Connects upstream from `I9`, `B7` and feeds downstream into `B23`, `P2`, `P12`, `P16`. Adoption stage: **Stage 1** · Primary roles: Metrology, Operations.

### **Pattern B10. Ratchet** *(Published ZTHR v1: v1 P10)*

**Problem.** Strict new checks either block all delivery on legacy repos or get downgraded to ignored warnings.

**Forces.** Balances verification (gauges) rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`B11`, `B12`, `B35`).

**Pattern.** Record measured floors that tighten monotonically as improvements land; classify every gate as Correctness, Freshness, or Ratchet, and audit every human floor reset.

**Consequences.** Enforces **Allow legacy debt to stay temporarily while failing any change that increases it; require audited human action to reset a floor.** Connects upstream from `B3`, `B4` and feeds downstream into `B11`, `B12`, `B35`. Adoption stage: **Stage 1** · Primary roles: Engineering, Metrology.

### **Pattern B11. Mutation-Measured Tests** *(Published ZTHR v1: v1 P11)*

**Problem.** Generative models effortlessly hit 100% line coverage with assertion-free tests that never catch logic regressions.

**Forces.** Balances verification (gauges) rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`P2`, `P3`, `P5`).

**Pattern.** Run automated mutation testing (e.g., Stryker/mutmut) with ratcheted kill scores, explicit denominators, and mandatory detection of designated critical defect classes.

**Consequences.** Enforces **Measure test strength by planting mutations and holding kill scores with ratchets—not hollow line coverage.** Connects upstream from `B8`, `B10` and feeds downstream into `P2`, `P3`, `P5`. Adoption stage: **Stage 2** · Primary roles: Metrology, Engineering.

### **Pattern B12. Measure From the Datum** *(Published ZTHR v1: v1 P12)*

**Problem.** Comparing each build only to the prior build lets small individually acceptable steps walk a system far off spec.

**Forces.** Balances verification (gauges) rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`B20`, `P2`, `P8`).

**Pattern.** Anchor intent, safety, latency, accessibility, and cost checks to the fixed datum revision with explicit tolerance zones; moving a datum requires governed attribution.

**Consequences.** Enforces **Measure drift from the fixed signed datum rather than from yesterday's build to prevent chain-dimension wander.** Connects upstream from `I8`, `I27`, `B10` and feeds downstream into `B20`, `P2`, `P8`. Adoption stage: **Stage 2** · Primary roles: Metrology, Product.

### **Pattern B13. Register, Don't Suppress** *(Published ZTHR v1: v1 P13)*

**Problem.** Inline suppressions outlive their justification and silently hide returning defects years later.

**Forces.** Balances verification (gauges) rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`P13`, `P16`, `P24`).

**Pattern.** Require every deferred finding to carry a named risk owner, remediation plan, and hard expiry; fail builds on unregistered findings AND on expired or no-longer-firing entries.

**Consequences.** Enforces **Log unfixed findings in a typed register with owner, reason, and mandatory expiry; fail builds on stale register entries.** Connects upstream from Entry boundary and feeds downstream into `P13`, `P16`, `P24`. Adoption stage: **Stage 2** · Primary roles: Metrology, Legal, Operations.

### **Pattern B14. Documentation Derived From the System** *(Published ZTHR v1: v1 P14)*

**Problem.** At factory velocity, hand-maintained docs diverge within days and mislead operators, users, and auditors.

**Forces.** Balances verification (gauges) rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`P9`).

**Pattern.** Check counts, required gates, and absolute claims automatically against live code/registries, fail on deleted claims, and pin prose docs to the source hashes they describe.

**Consequences.** Enforces **Extract and verify figures, counts, absolute claims, and source hashes in documentation against live reality.** Connects upstream from `C23`, `B4` and feeds downstream into `P9`. Adoption stage: **Stage 2** · Primary roles: Engineering, Marketing.

---

## **7. Intent Execution (`B15–B17`)**

### **Pattern B15. Walk Like a User** *(Published ZTHR v1: v1 P16)*

**Problem.** CSS/test-ID selectors pass while buttons are clipped, covered, unlabelled, or unreachable to real users.

**Forces.** Balances intent execution rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`B16`, `B21`, `P5`, `P6`).

**Pattern.** Navigate interactively from the entry screen at real device dimensions using accessible roles/names only; strip harness overlays and fail any step where DOM and rendered pixels disagree.

**Consequences.** Enforces **Execute journeys in real browsers via accessible roles/names with dual DOM + rendered-pixel verification.** Connects upstream from `C9`, `C24`, `I12`, `I23` and feeds downstream into `B16`, `B21`, `P5`, `P6`. Adoption stage: **Stage 2** · Primary roles: Metrology, Engineering.

### **Pattern B16. Oracles From the Record** *(Published ZTHR v1: v1 P17)*

**Problem.** Expectations hardcoded by the same session that wrote the code share its bugs and pass vacuously.

**Forces.** Balances intent execution rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`B17`, `P6`).

**Pattern.** Authenticate as a synthetic actor, read live state from authorized records (anchored to ZTHR II event definitions), verify both sides of every hand-off, and log check/record/screen/verdict separately.

**Consequences.** Enforces **Derive expected journey values from live synthetic user records and canonical sources—never hardcoded in tests.** Connects upstream from `I13`, `I23`, `I24`, `B15` and feeds downstream into `B17`, `P6`. Adoption stage: **Stage 2** · Primary roles: Metrology, Engineering.

### **Pattern B17. Locked Intent** *(Published ZTHR v1: v1 P18)*

**Problem.** A generator optimizing to green will eventually pass by weakening or rewriting the test definition.

**Forces.** Balances intent execution rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`P1`, `P4`, `P5`).

**Pattern.** Protect journey specs with hash locks and attributable tighten/loosen logs; prohibit editing application code and its governing journey in the same change and never substitute stale green runs.

**Consequences.** Enforces **Hash-lock functional journeys so a code change cannot simultaneously alter the intent gauge judging it.** Connects upstream from `I17`, `I23`, `B16` and feeds downstream into `P1`, `P4`, `P5`. Adoption stage: **Stage 1** · Primary roles: Metrology, Product.

---

## **8. Independence (`B18–B21`)**

### **Pattern B18. The Determinism Ladder** *(Published ZTHR v1: v1 P19)*

**Problem.** Defaulting to LLMs for deterministic checks injects latency, token cost, and stochastic variance where repeatability is required.

**Forces.** Balances independence rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`B20`, `B27`, `P2`).

**Pattern.** Push every settled check down to plain deterministic code first, specialized classifiers second, and frontier models strictly for open generation or open semantic judgment backed by deterministic floors.

**Consequences.** Enforces **Use the most deterministic instrument capable of solving the problem: plain code -> small classifiers -> generative models last.** Connects upstream from `I3` and feeds downstream into `B20`, `B27`, `P2`. Adoption stage: **Stage 1** · Primary roles: Engineering, Metrology.

### **Pattern B19. Roles Defined by What They Are Denied** *(Published ZTHR v1: v1 P20)*

**Problem.** Broadly credentialed agents use every write path they can reach regardless of polite prompt instructions.

**Forces.** Balances independence rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`B25`, `B29`, `B35`, `P1`).

**Pattern.** Define Author, Checker, Unaided Reviewer, Triage, Runtime Responder, Judge, and Boundary Screen strictly by withheld credentials and absent endpoints so no role can certify itself.

**Consequences.** Enforces **Enforce each agent and human role through structural capability denials—never prompt instructions.** Connects upstream from `C8`, `B5`, `B6`, `B7` and feeds downstream into `B25`, `B29`, `B35`, `P1`. Adoption stage: **Stage 1** · Primary roles: Engineering, Metrology, Operations.

### **Pattern B20. Multi-Family Review** *(Published ZTHR v1: v1 P21)*

**Problem.** A single model family reviewing its own output creates an echo chamber that shares training blind spots and falls for persuasive narratives.

**Forces.** Balances independence rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`B21`, `P2`, `P21`).

**Pattern.** Require three independent model families before commit (context-aided breaker, unaided diff-only reviewer, independent code checker) plus an optional fourth post-merge, pinned to base branch.

**Consequences.** Enforces **Review every change across independent model families—separating context-aided, unaided diff-only, and post-merge checks.** Connects upstream from `I2`, `B12`, `B18` and feeds downstream into `B21`, `P2`, `P21`. Adoption stage: **Stage 2** · Primary roles: Metrology, Engineering.

### **Pattern B21. Diversity of Representation** *(Published ZTHR v1: v1 P22)*

**Problem.** Multiple models reading only source code still share blind spots that vanish when inspecting runtime artifacts.

**Forces.** Balances independence rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`P5`, `P6`, `P12`).

**Pattern.** Compose controls reading orthogonal surfaces—AST/source, live DB permissions, compiled client bundle, rendered screen pixels, and live HTTP responses—so no shared source blind spot survives.

**Consequences.** Enforces **Verify different physical representations of the system: source, database grants, built bundle, rendered pixels, and live service.** Connects upstream from `B15`, `B20` and feeds downstream into `P5`, `P6`, `P12`. Adoption stage: **Stage 2** · Primary roles: Metrology, Engineering.

---

## **9. Autonomous Floor Control (`B22–B26`)**

### **Pattern B22. The Persistent Operator** *(Published ZTHR v1: v1 P24)*

**Problem.** Concurrent AI sessions end while PRs collide, dropped checks stall, and green merges sit unpressed—recreating human babysitting queues.

**Forces.** Balances autonomous floor control rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`B23`, `B24`, `B25`, `P10`, `P15`).

**Pattern.** Run a persistent cycle operator that classifies every open change into closed states and acts under one rule: act unless destructive, affecting an external audience, or wide in blast radius.

**Consequences.** Enforces **Assign unfinished pipeline work to a fixed-cycle autonomous operator governed by one written rule.** Connects upstream from Entry boundary and feeds downstream into `B23`, `B24`, `B25`, `P10`, `P15`. Adoption stage: **Stage 3** · Primary roles: Operations, Engineering.

### **Pattern B23. A Dispatch Is Not a Result** *(Published ZTHR v1: v1 P25)*

**Problem.** Automation marking 'done' on command dispatch hides silent failures and duplicates side effects on retry.

**Forces.** Balances autonomous floor control rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`B24`, `P12`).

**Pattern.** Use single conditional claims to prevent cycle overlap, mark interrupted actions outcome-unknown, and confirm real state on a subsequent read cycle under Symmetric Zero Trust.

**Consequences.** Enforces **Record dispatched actions as accepted, read real outcomes on a later cycle, and never retry an ambiguous write blind.** Connects upstream from `B9`, `B22` and feeds downstream into `B24`, `P12`. Adoption stage: **Stage 3** · Primary roles: Operations, Engineering.

### **Pattern B24. Leases** *(Published ZTHR v1: v1 P26)*

**Problem.** Autonomous sessions and background operators overwrite each other's branches and fight over the same work items.

**Forces.** Balances autonomous floor control rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`B25`, `B26`).

**Pattern.** Require active heartbeat-backed leases to mutate a branch or work item; expire abandoned leases cleanly so stalled work returns to the operator without manual cleanup.

**Consequences.** Enforces **Coordinate concurrent coding sessions and the persistent operator with heartbeat-backed, auto-expiring leases.** Connects upstream from `B22`, `B23` and feeds downstream into `B25`, `B26`. Adoption stage: **Stage 3** · Primary roles: Operations, Engineering.

### **Pattern B25. Bounded by Structure** *(Published ZTHR v1: v1 P27)*

**Problem.** An operator with broad write tokens whose restraint depends on prompt logic is one bug away from fleet-wide damage.

**Forces.** Balances autonomous floor control rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`B35`, `P13`, `P14`).

**Pattern.** Scope operator tokens strictly to declared non-destructive actions on registered repositories; any action requiring human authorization lacks the structural permission to execute unattended.

**Consequences.** Enforces **Enforce every operator limit through credentials, branch rules, and target registries—never trusting operator judgment.** Connects upstream from `B19`, `B22`, `B24` and feeds downstream into `B35`, `P13`, `P14`. Adoption stage: **Stage 3** · Primary roles: Operations, Metrology.

### **Pattern B26. Stuck-State Convergence & Zero-Fatigue Exhaustiveness**

**Problem.** Arbitrary low retry caps waste AI endurance, while blind infinite loops burn compute against impossible specs or broken gauges.

**Forces.** Balances autonomous floor control rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`P3`, `P4`, `P20`).

**Pattern.** Do not shrink check counts to spare human nerves; allow generators to iterate as long as distance to the datum decreases, halting on repeated identical failure fingerprints (or token circuit breaker) to route to Metrology or Product Engineering.

**Consequences.** Enforces **Let generators iterate exhaustively against full check suites without human impatience, halting only on stuck-state contradiction.** Connects upstream from `I28`, `B24` and feeds downstream into `P3`, `P4`, `P20`. Adoption stage: **Stage 2** · Primary roles: Engineering, Metrology.

---

## **10. Runtime & Environment (`B27–B32`)**

### **Pattern B27. The Deterministic Sandwich** *(Published ZTHR v1: v1 P28)*

**Problem.** A model checking another model fails together on correlated blind spots and degrades completely during model outages.

**Forces.** Balances runtime & environment rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`B30`, `B31`, `B33`, `P2`, `P17`).

**Pattern.** Wrap runtime models in six layers: deterministic inbound screen, PII scrub, scoped responder model, deterministic claim guard, deterministic record field verifier, and independent enumerated judge.

**Consequences.** Enforces **Surround every runtime AI model with deterministic inbound/outbound layers so no model is ever the safety floor.** Connects upstream from `C17`, `C19`, `B18` and feeds downstream into `B30`, `B31`, `B33`, `P2`, `P17`. Adoption stage: **Stage 2** · Primary roles: Engineering, Metrology.

### **Pattern B28. Refuse to Start Misconfigured** *(Published ZTHR v1: v1 P29)*

**Problem.** Services that log warnings and fall back to defaults silently lose safety controls in production.

**Forces.** Balances runtime & environment rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`B29`, `P12`, `P22`).

**Pattern.** Run a startup guard checking resolved runtime reality (identity, approved model boundary, tamper-evident audit sink, migrations, origin allowlist); refuse all requests on any missing guard.

**Consequences.** Enforces **Fail service startup closed unless every safety, identity, audit, migration, and model-boundary invariant resolves live.** Connects upstream from `I14` and feeds downstream into `B29`, `P12`, `P22`. Adoption stage: **Stage 1** · Primary roles: Engineering, Operations.

### **Pattern B29. Authorization by Absence** *(Published ZTHR v1: v1 P30)*

**Problem.** Permission checks are code that can fail, and persuasive model outputs can talk past logic-only guards.

**Forces.** Balances runtime & environment rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`B35`, `P12`).

**Pattern.** Omit forbidden routes from public surfaces, withhold update/delete DB grants on audit and truth tables, split public/data/admin services, and enforce row-level isolation in the database.

**Consequences.** Enforces **Prevent forbidden actions by not mounting the route and not granting the privilege rather than relying on code checks.** Connects upstream from `C21`, `I15`, `B19`, `B28` and feeds downstream into `B35`, `P12`. Adoption stage: **Stage 1** · Primary roles: Engineering, Operations, Legal.

### **Pattern B30. Fail Closed, Keep Serving the User** *(Published ZTHR v1: v1 P31)*

**Problem.** Failing closed without a graceful hand-off abandons users, while tuning only for convenience erodes safety.

**Forces.** Balances runtime & environment rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`P8`, `P22`).

**Pattern.** Send any layer block, timeout, or unparseable judge output to a funded human queue (C20) while immediately giving the user an honest deferral; type and deterministically authorize every runtime action.

**Consequences.** Enforces **Route blocked or uncertain runtime cases to a durable human queue with an honest user deferral, tracking usefulness alongside safety.** Connects upstream from `C17`, `C19`, `C20`, `B27` and feeds downstream into `P8`, `P22`. Adoption stage: **Stage 2** · Primary roles: Product, Operations, Engineering.

### **Pattern B31. Held Out Means Held Out** *(Published ZTHR v1: v1 P32)*

**Problem.** Generators and engineers iterating against visible test sets memorize the evaluation instead of generalizing.

**Forces.** Balances runtime & environment rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`P1`, `P2`, `P17`).

**Pattern.** Store held-out corpora under isolated read-only measurement identities pinned by hash, report aggregate scores only, audit access, and retire cases upon inspection or rule addition.

**Consequences.** Enforces **Seal unseen evaluation sets behind dedicated measurement identities and retire any case the moment a rule matches it.** Connects upstream from `B27` and feeds downstream into `P1`, `P2`, `P17`. Adoption stage: **Stage 3** · Primary roles: Metrology.

### **Pattern B32. Twin What You Don't Own** *(Published ZTHR v1: v1 P33)*

**Problem.** Testing live partners is slow, costly, and unsafe for outages; author-written mocks simply agree with author bugs.

**Forces.** Balances runtime & environment rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`P1`, `P5`, `P17`, `P21`).

**Pattern.** Probe real services to capture quirks and failure modes, fit catalog-hosted twins to measured points, run full journeys/outages against twins, and fail the twin whenever live drift exceeds tolerance.

**Consequences.** Enforces **Build behavioral twins of external dependencies calibrated to live as-built measurements, not nominal API docs.** Connects upstream from `C15`, `C17`, `I25` and feeds downstream into `P1`, `P5`, `P17`, `P21`. Adoption stage: **Stage 3** · Primary roles: Metrology, Engineering.

---

## **11. Plant Security (`B33–B35`)**

### **Pattern B33. Inbound Signal Quarantine**

**Problem.** Closing field-escape loops feeds untrusted external text directly upstream, creating indirect prompt-injection vectors into the factory floor.

**Forces.** Balances plant security rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`B34`, `P8`).

**Pattern.** Strip executable instructions, sanitize payloads through deterministic parsers, bind triage agents to read-only classification schemas, and require human or deterministic validation before untrusted input creates build candidates.

**Consequences.** Enforces **Quarantine untrusted external text (bug reports, support tickets, legacy docs) before it enters autonomous capture or triage loops.** Connects upstream from `B27` and feeds downstream into `B34`, `P8`. Adoption stage: **Stage 2** · Primary roles: Engineering, Operations, Metrology.

### **Pattern B34. Signed Catalog & Build Provenance**

**Problem.** An autonomous factory with fleet-wide catalog authority is a high-value supply-chain target where one poisoned block hits every app.

**Forces.** Balances plant security rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`B35`, `P9`, `P15`).

**Pattern.** Enforce SLSA-grade cryptographic provenance and verified signatures on every foundation release, catalog block, inbound dependency lock, and gauge; reject unsigned artifacts before FAT or shipping.

**Consequences.** Enforces **Cryptographically sign every catalog part, foundation release, gauge revision, and build artifact from commit to container.** Connects upstream from `C16`, `B2`, `B3`, `B33` and feeds downstream into `B35`, `P9`, `P15`. Adoption stage: **Stage 2** · Primary roles: Engineering, Operations.

### **Pattern B35. Multi-Party Control-Plane Quorum**

**Problem.** A single compromised credential or rogue admin modifying admission rules or falsification harnesses collapses Symmetric Zero Trust fleet-wide.

**Forces.** Balances plant security rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`P1`, `P16`, `P23`, `P24`).

**Pattern.** Enforce independent multi-party human quorum (hardware-backed where regulated) on all control-plane mutations, logged to immutable audit storage and audited continuously.

**Consequences.** Enforces **Require dual human authorization outside the agent plane for any change to branch rules, Metrology harnesses, or foundation roots.** Connects upstream from `B7`, `B10`, `B19`, `B25`, `B29`, `B34` and feeds downstream into `P1`, `P16`, `P23`, `P24`. Adoption stage: **Stage 3** · Primary roles: Executive, Metrology, Operations.


---

## **12. Authority, boundaries, and structural denial**

Structural denial (`B19`, `B29`, `B35`) and multi-party quorum.

---

## **13. Closed loops and system dynamics**

Drives **Loop 1** (`B7`, `B17`, `B26`), **Loop 2**, **Loop 4**, **Loop 6** (`B10`, `B13`), and **Loop 8** (`B34`, `B35`).

---

## **14. Following the 4:55 receipt anchor thread through ZTHR-III**

Builder uses `B1`, `B5`, `B34`, `B32`, `B16`, `B26`, `B11`, `B20`, `B15`, `B17` across **SEAM-3**.

---

## **15. What changes for people**

Engineers build governed foundations (`B1`), qualified blocks (`B2`, `B3`), twins (`B32`), and security boundaries (`B27–B35`).

---

## **16. Adopting ZTHR-III in four stages**

Stages 1–4 across `B1–B35`.

---

## **17. How to evaluate it — unified series scorecard**

All four ZTHR volumes report against one shared six-metric executive scorecard so reuse economics, unit meters, intent completion, and recall latency stay comparable across the entire enterprise:

| ID | Shared Series Metric | What It Tests | Governing Patterns |
| :---: | :--- | :--- | :--- |
| `M1` | **Live Intent Completion Rate** | Are real users completing the jobs the software was bred to do? | `C1`, `I12`, `P6`, `P8` |
| `M2` | **Cost per Recurring vs. Novel Obligation** | Is horizontal breeding-line reuse driving recurring obligation cost down? | `C2`, `C7`, `B2`, `P15` |
| `M3` | **Metered Unit Cost-to-Serve & Plant P&L Ratio** | Are runtime, tokens, verification burn, and Plant P&L inside tolerance? | `C4`, `C7`, `C13`, `P8` |
| `M4` | **Irreducible Exception Minutes / 1,000 Jobs** | Are we training out routine support while funding real human judgment desks? | `C18`, `C20`, `B30`, `P8` |
| `M5` | **Escaped Defect Rate & Unplugged-Logic Rejections** | Are FAT/SAT/Metrology catching defects before users ever touch them? | `B8`, `B11`, `P5`, `P6` |
| `M6` | **Metrology Recall & Service Bulletin Closure Latency** | How fast do gauge recalls and security/catalog fixes reach live Serving across the fleet? | `P3`, `P4`, `P15`, `P16` |


**Clean-Room Public Reference Discipline:** Zero proprietary employer code or specs.

---

## **18. Lineage**

Interchangeable-parts manufacturing, NIST SP 800-207, mutation testing, SLSA provenance.

---

## **19. What this language does not claim**

Not that FAT bench verification equals live installed proof (`P5`, `P6`, `P7`).

---

## **20. Anticipated objections and open questions**

v1 P15 -> ZTHR II; v1 P23 -> ZTHR IV; off-peak DeepSeek + `B26` circuit breakers bound compute.

---

## **21. Conclusion**

Passing **SEAM-3** hands the candidate to **ZTHR IV (*Shipped Is Not Done*)**.

---

## **Appendix A. Canonical pattern index (`B1–B35`)**

| ID | Pattern | Family | Stage | In one line |
| :--- | :--- | :--- | :---: | :--- |
| `B1` | Governed Foundation | Construction (Jigs) | 1 | Start every application on a versioned shared foundation carrying identity, authorization, audit, deploy, and required checks. |
| `B2` | Parts Catalog with Purpose Notes | Construction (Jigs) | 2 | Assemble from qualified catalog parts carrying purpose notes, dependency/conflict planning, tests, and structural companion controls. |
| `B3` | Test the Part Where It Lives | Construction (Jigs) | 2 | Test every catalog part inside a freshly assembled realistic consumer application, not in catalog isolation. |
| `B4` | Single Source, Generated Mirrors | Construction (Jigs) | 1 | Keep one hand-authored source per fact; generate every mirror, index, brief, and doc with content-hash freshness gates. |
| `B5` | Describe, Never Write | Construction (Jigs) | 2 | Factory interfaces return structured installation plans; only the session's own admitted change writes into repositories. |
| `B6` | Authorship Tiers by Consequence | Construction (Jigs) | 2 | Dial generator authorship down as consequence rises: Code Under Fixtures -> Code Inside Parts -> Assembly Only -> Config Only. |
| `B7` | Zero-Bypass Admission | Verification (Gauges) | 1 | Make every running check required with zero bypass actors, verified continuously against committed branch-rule expectations. |
| `B8` | Prove the Gate Can Fail | Verification (Gauges) | 1 | Prove every named safety gate goes red on a planted defect, pinned to the gate's own content hash. |
| `B9` | Unknown Is a State | Verification (Gauges) | 1 | Use three-valued verdicts (pass, fail, unknown) and never convert missing, errored, or skipped evidence into pass. |
| `B10` | Ratchet | Verification (Gauges) | 1 | Allow legacy debt to stay temporarily while failing any change that increases it; require audited human action to reset a floor. |
| `B11` | Mutation-Measured Tests | Verification (Gauges) | 2 | Measure test strength by planting mutations and holding kill scores with ratchets—not hollow line coverage. |
| `B12` | Measure From the Datum | Verification (Gauges) | 2 | Measure drift from the fixed signed datum rather than from yesterday's build to prevent chain-dimension wander. |
| `B13` | Register, Don't Suppress | Verification (Gauges) | 2 | Log unfixed findings in a typed register with owner, reason, and mandatory expiry; fail builds on stale register entries. |
| `B14` | Documentation Derived From the System | Verification (Gauges) | 2 | Extract and verify figures, counts, absolute claims, and source hashes in documentation against live reality. |
| `B15` | Walk Like a User | Intent Execution | 2 | Execute journeys in real browsers via accessible roles/names with dual DOM + rendered-pixel verification. |
| `B16` | Oracles From the Record | Intent Execution | 2 | Derive expected journey values from live synthetic user records and canonical sources—never hardcoded in tests. |
| `B17` | Locked Intent | Intent Execution | 1 | Hash-lock functional journeys so a code change cannot simultaneously alter the intent gauge judging it. |
| `B18` | The Determinism Ladder | Independence | 1 | Use the most deterministic instrument capable of solving the problem: plain code -> small classifiers -> generative models last. |
| `B19` | Roles Defined by What They Are Denied | Independence | 1 | Enforce each agent and human role through structural capability denials—never prompt instructions. |
| `B20` | Multi-Family Review | Independence | 2 | Review every change across independent model families—separating context-aided, unaided diff-only, and post-merge checks. |
| `B21` | Diversity of Representation | Independence | 2 | Verify different physical representations of the system: source, database grants, built bundle, rendered pixels, and live service. |
| `B22` | The Persistent Operator | Autonomous Floor Control | 3 | Assign unfinished pipeline work to a fixed-cycle autonomous operator governed by one written rule. |
| `B23` | A Dispatch Is Not a Result | Autonomous Floor Control | 3 | Record dispatched actions as accepted, read real outcomes on a later cycle, and never retry an ambiguous write blind. |
| `B24` | Leases | Autonomous Floor Control | 3 | Coordinate concurrent coding sessions and the persistent operator with heartbeat-backed, auto-expiring leases. |
| `B25` | Bounded by Structure | Autonomous Floor Control | 3 | Enforce every operator limit through credentials, branch rules, and target registries—never trusting operator judgment. |
| `B26` | Stuck-State Convergence & Zero-Fatigue Exhaustiveness | Autonomous Floor Control | 2 | Let generators iterate exhaustively against full check suites without human impatience, halting only on stuck-state contradiction. |
| `B27` | The Deterministic Sandwich | Runtime & Environment | 2 | Surround every runtime AI model with deterministic inbound/outbound layers so no model is ever the safety floor. |
| `B28` | Refuse to Start Misconfigured | Runtime & Environment | 1 | Fail service startup closed unless every safety, identity, audit, migration, and model-boundary invariant resolves live. |
| `B29` | Authorization by Absence | Runtime & Environment | 1 | Prevent forbidden actions by not mounting the route and not granting the privilege rather than relying on code checks. |
| `B30` | Fail Closed, Keep Serving the User | Runtime & Environment | 2 | Route blocked or uncertain runtime cases to a durable human queue with an honest user deferral, tracking usefulness alongside safety. |
| `B31` | Held Out Means Held Out | Runtime & Environment | 3 | Seal unseen evaluation sets behind dedicated measurement identities and retire any case the moment a rule matches it. |
| `B32` | Twin What You Don't Own | Runtime & Environment | 3 | Build behavioral twins of external dependencies calibrated to live as-built measurements, not nominal API docs. |
| `B33` | Inbound Signal Quarantine | Plant Security | 2 | Quarantine untrusted external text (bug reports, support tickets, legacy docs) before it enters autonomous capture or triage loops. |
| `B34` | Signed Catalog & Build Provenance | Plant Security | 2 | Cryptographically sign every catalog part, foundation release, gauge revision, and build artifact from commit to container. |
| `B35` | Multi-Party Control-Plane Quorum | Plant Security | 3 | Require dual human authorization outside the agent plane for any change to branch rules, Metrology harnesses, or foundation roots. |

---

## **Appendix B. Glossary terms anchored in ZTHR-III**

| Term | Volume | Meaning |
| :--- | :---: | :--- |
| **Deterministic Sandwich** | ZTHR-III | Six-layer runtime architecture surrounding AI models with deterministic inbound screens, PII scrubbing, claim guards, record field verifiers, and an independent enumerated judge (B27). |
| **Fixture Inversion** | ZTHR-III | Moving repeatable quality out of the author's skill into governed jigs, falsification-proven gauges, and locked journeys so generators iterate to compliance. |
| **Symmetric Zero Trust (SZT)** | ZTHR-III | No author, reviewer, runtime model, operator, check, or report gains authority by asserting success; claims count only on evidence the claimant does not control. |
| **Zero-Fatigue Exhaustiveness** | ZTHR-III | Machines suffer no working-memory overload or gate resentment; check suites stay uncompromised and iterate until convergence or stuck-state contradiction (B26). |

---

*Generated from `registry/ecosystem.json` (`ZTHR-QMS-2.0`, SHA-256: `01d2add0b8c00e5a609ed28864959257bc34003856c3a8b632bd4b7bf0aea27f`) under Pattern `B4` (Single Source, Generated Mirrors).*
