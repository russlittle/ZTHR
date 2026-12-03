# **ZTHR-I — Free Like a Puppy**

## **A Pattern Language for Chartering, Sizing, Licensing, and Sustaining AI-Built Software**

**Why cheap code does not repeal the physics of owning, feeding, training, scaling, and retiring software—and how to steward a working breeding line instead of hand-raising pets.**

Russ Little · Pattern paper · Unified Canon v2.0 · Dec 2, 2026  
Schema `ZTHR-QMS-2.0` · Canonical Registry SHA-256: `01d2add0b8c0` · © 2026 Russ Little. Licensed under CC BY 4.0.  
Part of the four-volume **ZTHR Manufacturing Quality System** (*ZTHR I–IV*; series anchor DOI `10.5281/zenodo.23826734`).

---

## **Abstract**

Open-source veterans know the honest answer to 'How much does it cost?': it is free like a puppy. AI software factories bring that physics to custom software at fleet scale—you are stewarding a breeding line (`C1–C27`), not one pet.

***Central proposition.*** *AI factories collapse software acquisition to compute without repealing operating physics.*

---

## **1. The problem: acquisition dropped to compute, ownership did not**

AI factories remove the six-month payroll filter overnight, exposing unfed puppies, envelope mismatch, and promise shear (`C23`).

---

## **2. Principle one: earn the job, breed the line**

Software exists to do an observable job (`C1`, `I12`) and belongs to a breeding line (`C2`, `C5`, `C7`).

---

## **3. Principle two: engineer the operating envelope**

Real operating constraints (`C9–C23`, `B26`, `P3`) are engineered alongside the software.

### **The review question**

> ***What job is this bred to do, what real meters and human desks feed it, and what proves it still earns its keep?***

---

## **4. How to read the patterns**

Every pattern is stated in four parts—**Problem**, **Forces**, **Pattern**, and **Consequences**—independent of cloud provider, language, or model vendor. Global ID prefixes (`C`, `I`, `B`, `P`) keep cross-volume citations unambiguous across all 114 patterns in the ZTHR canon.

| Family | Pattern Range | Count |
| :--- | :--- | ---: |
| The Job, the Line & Economics | `C1–C7` | 7 |
| Authority, Conditions & Transition | `C8–C10` | 3 |
| Scale & Envelopes | `C11–C13` | 3 |
| Counterparties & Licensing | `C14–C17` | 4 |
| Training, Self-Reliance & Operations | `C18–C22` | 5 |
| Promises, Launch & Lifecycle | `C23–C27` | 5 |

**Upstream seam received:** Closes **SEAM-4** from *ZTHR IV* (`P8`, `P19`).  
**Downstream artifact released:** `Product & Service Charter (charter.json + Promise Ledger)` — Opens **SEAM-1** into *ZTHR II*.

---

## **5. The Job, the Line & Economics (`C1–C7`)**

### **Pattern C1. Define the Job, Not the Feature List**

**Problem.** Cheap generation turns vague feature wishlists into running software that solves no measurable problem and lingers forever.

**Forces.** Balances the job, the line & economics rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`C2`, `C3`, `C5`, `C8`, `C9`, `C27`, `I12`).

**Pattern.** Open every charter with one observable real-world job, the live metric proving it works, a fast 30/60/90-day proof window, and explicit kill or pivot triggers.

**Consequences.** Enforces **State the observable real-world job, fast 30/60/90-day live proof window, and kill criteria before capture.** Connects upstream from Entry boundary and feeds downstream into `C2`, `C3`, `C5`, `C8`, `C9`, `C27`, `I12`. Adoption stage: **Stage 1** · Primary roles: Executive, Product.

### **Pattern C2. Breed the Line, Don't Hand-Raise Pets**

**Problem.** Treating every app as a bespoke pet re-solves auth, notifications, billing bridges, and recovery flows repeatedly without compounding.

**Forces.** Balances the job, the line & economics rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`C5`, `C7`, `C14`, `C18`, `I20`, `I21`, `B2`, `P15`).

**Pattern.** Classify each major capability as inherited from the product line, local delta, or candidate bloodline trait built as a first article for catalog promotion.

**Consequences.** Enforces **Classify every capability as inherited, local delta, or candidate bloodline trait for fleet reuse.** Connects upstream from `C1` and feeds downstream into `C5`, `C7`, `C14`, `C18`, `I20`, `I21`, `B2`, `P15`. Adoption stage: **Stage 4** · Primary roles: Executive, Product, Engineering.

### **Pattern C3. Size the Real Demand**

**Problem.** Idealized TAM guesses yield architectures wildly mismatched to actual concurrency, deadlines, and user adoption ceilings.

**Forces.** Balances the job, the line & economics rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`C4`, `C9`, `C11`, `C20`).

**Pattern.** Separate aspirational reach from working demand: launch and 90-day active users, peak concurrency spikes, monthly job volume, and historical log reconciliation.

**Consequences.** Enforces **Ground active users, concurrent peak spikes, and throughput in real adoption constraints—not slide-deck TAM.** Connects upstream from `C1` and feeds downstream into `C4`, `C9`, `C11`, `C20`. Adoption stage: **Stage 1** · Primary roles: Executive, Product, Operations.

### **Pattern C4. Metered Unit Economics**

**Problem.** Craft 3-year maintenance-squad TCOs distort build decisions, while ignoring variable AI/API meters creates silent cost blowups.

**Forces.** Balances the job, the line & economics rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`C7`, `C13`, `C14`, `C25`, `C27`).

**Pattern.** Model economics in factory meters: runtime infra, inference tokens, recurring verification CI compute, third-party API tolls, exception minutes/1k jobs, and fractional plant share.

**Consequences.** Enforces **Price runtime, tokens, verification burn, API tolls, exceptions, and plant share per unit of work—never craft dev spreadsheets.** Connects upstream from `C3` and feeds downstream into `C7`, `C13`, `C14`, `C25`, `C27`. Adoption stage: **Stage 1** · Primary roles: Executive, Product, Engineering.

### **Pattern C5. Tier Commitment to Uncertainty**

**Problem.** Full datum rigor on an unproven guess stalls learning; letting an un-gauged prototype drift into live production creates operational debt.

**Forces.** Balances the job, the line & economics rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`C6`, `I1`, `I17`).

**Pattern.** Enforce three tiers—Disposable Probe (time-boxed, isolated, auto-teardown), Governed Product (signed datum + gauges), and Bloodline Asset—requiring a fresh Revision 1 datum to graduate.

**Consequences.** Enforces **Separate Disposable Probes, Governed Products, and Bloodline Assets with hard graduation gates.** Connects upstream from `C1`, `C2` and feeds downstream into `C6`, `I1`, `I17`. Adoption stage: **Stage 4** · Primary roles: Executive, Product.

### **Pattern C6. Operating Capacity & Step-Function Walls**

**Problem.** Code generation outruns domain authority, Metrology calibration WIP, real-world exception desks, and 24/7 adversarial defense.

**Forces.** Balances the job, the line & economics rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`C7`, `C8`, `C12`, `C20`, `P20`).

**Pattern.** Govern intake against four step-function scaling tiers (Micro-Plant through Hyperscale); crossing a wall requires training down load, retiring an asset, or funding the next staffing tier.

**Consequences.** Enforces **Bound portfolio intake by honest holder, Metrology, exception-desk, and exposure walls—never craft ratios or shoebox fantasies.** Connects upstream from `C5` and feeds downstream into `C7`, `C8`, `C12`, `C20`, `P20`. Adoption stage: **Stage 4** · Primary roles: Executive, Operations, Metrology.

### **Pattern C7. Pay for the Plant Explicitly**

**Problem.** Evaluating AI-built apps solely on marginal token cost hides fixed platform CapEx, Metrology staffing, and verification compute.

**Forces.** Balances the job, the line & economics rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`C22`, `P15`, `P21`).

**Pattern.** Maintain a transparent Plant P&L allocated across live products and test breakeven against Minimum Efficient Scale; rent a shared plant below breakeven.

**Consequences.** Enforces **Track factory CapEx/OpEx in a separate Plant P&L justified by horizontal reuse at Minimum Efficient Scale.** Connects upstream from `C2`, `C4`, `C6` and feeds downstream into `C22`, `P15`, `P21`. Adoption stage: **Stage 4** · Primary roles: Executive, Engineering.

---

## **6. Authority, Conditions & Transition (`C8–C10`)**

### **Pattern C8. Authority & Decision Boundaries**

**Problem.** Unspoken ownership across departments forces engineers and generators to guess policy mid-build and breaks Zero Trust.

**Forces.** Balances authority, conditions & transition rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`C12`, `C19`, `C26`, `I16`, `B19`, `P13`).

**Pattern.** Map four functional authorities independent of org titles, settle balloon-level precedence upfront, and bar single-person overlap of Obligation, Metrology, and Release at high consequence.

**Consequences.** Enforces **Name Economic, Obligation, Operating, and Risk authorities and resolve overlaps before capture begins.** Connects upstream from `C1`, `C6` and feeds downstream into `C12`, `C19`, `C26`, `I16`, `B19`, `P13`. Adoption stage: **Stage 1** · Primary roles: Executive, Product, Legal, Operations.

### **Pattern C9. Users as Operating Conditions**

**Problem.** Demographic marketing posters tell builders and gauges nothing about how software is actually stressed in the field.

**Forces.** Balances authority, conditions & transition rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`C10`, `C18`, `C24`, `I5`, `I23`, `B15`, `P6`).

**Pattern.** Specify real operating conditions on both sides of every workflow (device dimensions, network floor, lighting/noise, frequency, assistive tech) and feed them straight into gauges.

**Consequences.** Enforces **Specify real devices, connectivity, physical environments, and accessibility constraints instead of decorative personas.** Connects upstream from `C1`, `C3` and feeds downstream into `C10`, `C18`, `C24`, `I5`, `I23`, `B15`, `P6`. Adoption stage: **Stage 2** · Primary roles: Product, Marketing.

### **Pattern C10. Adoption & Switching-Cost Reality**

**Problem.** Superior software fails in live use when nobody engineers the painful transition from legacy portals, spreadsheets, or paper.

**Forces.** Balances authority, conditions & transition rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`C24`, `C27`, `I13`, `I24`).

**Pattern.** Document displaced tools, required historical data migration, parallel-run parity windows, and immediate day-one payoff for frontline workers before building.

**Consequences.** Enforces **Engineer data migration, parallel runs, and day-one user payoff to overcome incumbent switching friction.** Connects upstream from `C9` and feeds downstream into `C24`, `C27`, `I13`, `I24`. Adoption stage: **Stage 2** · Primary roles: Product, Marketing, Operations.

---

## **7. Scale & Envelopes (`C11–C13`)**

### **Pattern C11. Declare the Operating Envelope & Step-Up Triggers**

**Problem.** Open-ended scale produces either fragile toys that buckle on launch week or over-engineered fortresses for small internal tools.

**Forces.** Balances scale & envelopes rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`C12`, `C13`, `C27`, `I8`, `P8`).

**Pattern.** Declare steady/peak concurrency, throughput, latency, availability, retention, and jurisdiction paired with numeric SPC step-up triggers monitored continuously in Serving.

**Consequences.** Enforces **Fix concurrency, retention, availability, and numeric SPC triggers for architectural step-up.** Connects upstream from `C3` and feeds downstream into `C12`, `C13`, `C27`, `I8`, `P8`. Adoption stage: **Stage 1** · Primary roles: Product, Engineering, Operations.

### **Pattern C12. Right-Size Architecture & Authorship Tier**

**Problem.** Uniform controls either smother low-risk tools or leave regulated public surfaces dangerously under-guarded.

**Forces.** Balances scale & envelopes rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`B6`, `P7`, `P10`).

**Pattern.** Bind the Operating Envelope, exposure tier, and harm consequence directly to ZTHR III authorship tiers, multi-family review depth, twin requirements, and human separation of duties.

**Consequences.** Enforces **Map audience exposure, data sensitivity, and harm directly onto ZTHR authorship tiers and infrastructure posture.** Connects upstream from `C6`, `C8`, `C11` and feeds downstream into `B6`, `P7`, `P10`. Adoption stage: **Stage 1** · Primary roles: Engineering, Metrology, Legal.

### **Pattern C13. Cost-to-Serve as a Hard Tolerance**

**Problem.** An uncached model loop or chatty API retry can multiply unit operating cost tenfold without tripping any functional error.

**Forces.** Balances scale & envelopes rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`C15`, `C25`, `I8`, `P6`, `P8`).

**Pattern.** Encode unit token, API, compute, and storage budgets as machine-readable datum tolerances measured in pre-release journeys and enforced via live SPC budget ceilings.

**Consequences.** Enforces **Enforce unit compute, token, and API ceilings as build-failing pre-release and live SPC tolerances.** Connects upstream from `C4`, `C11` and feeds downstream into `C15`, `C25`, `I8`, `P6`, `P8`. Adoption stage: **Stage 3** · Primary roles: Executive, Engineering, Operations.

---

## **8. Counterparties & Licensing (`C14–C17`)**

### **Pattern C14. Rent vs. Roll Your Own**

**Problem.** Teams either pay permanent SaaS rent for core workflows or waste effort reinventing commodity payment/payroll plumbing.

**Forces.** Balances counterparties & licensing rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`C15`, `C16`).

**Pattern.** Evaluate SaaS rental, open-source adoption, and in-house breeding on differentiation, metered cost vs. rent, data sovereignty, liability transfer, and horizontal reuse.

**Consequences.** Enforces **Rent liability-heavy commodities; roll your own where domain fit, data ownership, unit cost, and breeding-line reuse win.** Connects upstream from `C2`, `C4` and feeds downstream into `C15`, `C16`. Adoption stage: **Stage 1** · Primary roles: Executive, Product, Engineering.

### **Pattern C15. Commercial & Technical Integration Contracts**

**Problem.** Code integrated strictly from API docs breaks in production when commercial rate cliffs, data-use limits, or sudden deprecations hit.

**Forces.** Balances counterparties & licensing rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`C17`, `C26`, `B32`, `P21`).

**Pattern.** Record every external dependency as a coupled technical-and-commercial contract; feed technical failure semantics to calibrated digital twins and pricing cliffs to cost tolerances.

**Consequences.** Enforces **Couple external API schemas and failure modes with pricing cliffs, data rights, SLAs, and deprecation terms.** Connects upstream from `C13`, `C14` and feeds downstream into `C17`, `C26`, `B32`, `P21`. Adoption stage: **Stage 2** · Primary roles: Product, Engineering, Legal.

### **Pattern C16. Own the License Boundary (Open vs. Closed Source)**

**Problem.** AI agents pull copyleft code or non-commercial weights into proprietary builds while teams ship without clear outbound IP boundaries.

**Forces.** Balances counterparties & licensing rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`C25`, `C26`, `I14`, `B7`, `B34`).

**Pattern.** Enforce a deterministic inbound license gate on code, containers, datasets, and weights; declare outbound licensing explicitly across datum, bloodline catalog, product code, and data.

**Consequences.** Enforces **Enforce inbound dependency/model-weight license allowlists and declare outbound open/closed strategy per artifact.** Connects upstream from `C14` and feeds downstream into `C25`, `C26`, `I14`, `B7`, `B34`. Adoption stage: **Stage 1** · Primary roles: Executive, Engineering, Legal.

### **Pattern C17. Degrade Without Dying**

**Problem.** Sunny-day integrations turn a partner throttle, price shock, or model outage into a complete application crash.

**Forces.** Balances counterparties & licensing rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`C18`, `B27`, `B30`, `B32`, `P21`).

**Pattern.** Specify exact degraded modes—queued idempotent retry, secondary model family, deterministic rule fallback, or read-only staleness—and verify each against simulated outages in twins.

**Consequences.** Enforces **Define and twin-test explicit fallback modes for every external dependency and AI model provider.** Connects upstream from `C15` and feeds downstream into `C18`, `B27`, `B30`, `B32`, `P21`. Adoption stage: **Stage 2** · Primary roles: Engineering, Operations.

---

## **9. Training, Self-Reliance & Operations (`C18–C22`)**

### **Pattern C18. Train Out the Helpdesk (Self-Service First)**

**Problem.** Accepting high ticket volume as normal forces human desks to absorb preventable status checks and simple reversals.

**Forces.** Balances training, self-reliance & operations rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`C19`, `C20`, `C21`, `I12`).

**Pattern.** Build live two-sided status visibility, policy-bounded self-service recovery, and datum-derived help upfront; route every recurring post-launch ticket back into the datum or catalog.

**Consequences.** Enforces **Engineer transparent status and safe self-service recovery upfront; treat recurring support tickets as breeding-line defects.** Connects upstream from `C2`, `C9`, `C17` and feeds downstream into `C19`, `C20`, `C21`, `I12`. Adoption stage: **Stage 2** · Primary roles: Product, Operations.

### **Pattern C19. Tiered Escalation & Bounded Autonomy**

**Problem.** Without explicit escalation authority, trivial issues interrupt engineers or frontline operators make unauthorized overrides.

**Forces.** Balances training, self-reliance & operations rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`C20`, `C21`, `C26`, `B27`, `B30`).

**Pattern.** Enforce four authority tiers—Tier 0 (self-service + bounded deterministic-sandwich AI), Tier 1 (audited ops tools), Tier 2 (ops/Metrology triage), Tier 3 (Class I obligation authority).

**Consequences.** Enforces **Bound Tier 0–3 authority strictly so runtime AI and frontline staff never invent policy or waive controls.** Connects upstream from `C8`, `C18` and feeds downstream into `C20`, `C21`, `C26`, `B27`, `B30`. Adoption stage: **Stage 3** · Primary roles: Product, Operations, Legal.

### **Pattern C20. Bound the Irreducible Human Exception Queue**

**Problem.** Fail-closed safety routes uncertain cases to humans; unstaffed receiving queues create fatal pressure to loosen safety gates.

**Forces.** Balances training, self-reliance & operations rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`C21`, `C26`, `B30`, `P8`).

**Pattern.** Model irreducible exception minutes per 1,000 jobs against peak demand, fund capacity before launch, and trigger automated triage whenever SPC sees arrival rates breach budget.

**Consequences.** Enforces **Size real human desks strictly to the irreducible exception arrival rate per 1,000 jobs and guard under SPC.** Connects upstream from `C3`, `C6`, `C18`, `C19` and feeds downstream into `C21`, `C26`, `B30`, `P8`. Adoption stage: **Stage 3** · Primary roles: Executive, Operations.

### **Pattern C21. Operator Tooling & Runbooks Are First-Class Scope**

**Problem.** Shipping polished customer UI with zero admin tools forces raw database edits during the first incident, shattering audit trails.

**Forces.** Balances training, self-reliance & operations rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`C26`, `I6`, `B29`, `P23`).

**Pattern.** Balloon operator inspect/replay/override tools and system-derived runbooks directly inside the signed datum under full RBAC, audit logging, and UAT commissioning.

**Consequences.** Enforces **Specify audited inspect, replay, and bounded override tools in the datum; prohibit routine raw-SQL fixes.** Connects upstream from `C18`, `C19`, `C20` and feeds downstream into `C26`, `I6`, `B29`, `P23`. Adoption stage: **Stage 2** · Primary roles: Engineering, Operations.

### **Pattern C22. Workforce Sustainment & The Broken Apprenticeship Ladder**

**Problem.** When factories absorb junior coding work, the traditional pipeline producing senior systems and Metrology engineers dries up.

**Forces.** Balances training, self-reliance & operations rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`P1`, `P2`, `P20`).

**Pattern.** Rotate developing engineers through escape forensics, Metrology falsification and digital twins, isolated catalog part authoring, and UAT commissioning; measure QMS outcomes, not LOC.

**Consequences.** Enforces **Reproduce senior systems and Metrology judgment through structured QMS apprenticeship rotations.** Connects upstream from `C7` and feeds downstream into `P1`, `P2`, `P20`. Adoption stage: **Stage 4** · Primary roles: Executive, Engineering, Metrology.

---

## **10. Promises, Launch & Lifecycle (`C23–C27`)**

### **Pattern C23. Promise-to-Datum Parity (The Promise Ledger)**

**Problem.** Commercial promises ('instant sync', 'same-day cancellation') drift from engineering specs, breaking trust despite green boards.

**Forces.** Balances promises, launch & lifecycle rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`C26`, `C27`, `I6`, `I18`, `B14`, `P13`).

**Pattern.** Maintain a traceable Promise Ledger mapping every factual external claim to a signed balloon and live gauge; block publication on unlinked claims and flag impacts on Class I changes.

**Consequences.** Enforces **Bind every factual marketing, sales, and ad claim in a Promise Ledger linked to signed balloons and active gauges.** Connects upstream from Entry boundary and feeds downstream into `C26`, `C27`, `I6`, `I18`, `B14`, `P13`. Adoption stage: **Stage 2** · Primary roles: Product, Marketing, Legal.

### **Pattern C24. First Contact Is a Locked Journey**

**Problem.** Teams verify authenticated steady-state screens while signup, empty states, and initial imports quietly lose users.

**Forces.** Balances promises, launch & lifecycle rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`C26`, `I23`, `B15`, `P6`).

**Pattern.** Lock First Contact to First Completed Job as an executable functional journey tested in Serving/UAT under target user operating conditions and time/action budgets.

**Consequences.** Enforces **Gauge acquisition, onboarding, migration, and time-to-first-completed-job end to end in Serving/UAT.** Connects upstream from `C9`, `C10` and feeds downstream into `C26`, `I23`, `B15`, `P6`. Adoption stage: **Stage 3** · Primary roles: Product, Marketing, Engineering.

### **Pattern C25. Price Tracks Real Cost Drivers**

**Problem.** Flat unlimited subscriptions invert margin when AI inference, SMS tolls, or exception queues scale with power users.

**Forces.** Balances promises, launch & lifecycle rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`C26`, `C27`).

**Pattern.** Tie commercial packaging and internal usage visibility directly to metered cost drivers; stress-test pricing tiers against adversarial and power-user load profiles before launch.

**Consequences.** Enforces **Align commercial pricing units to dominant metered cost drivers so heavy adoption stays margin-positive.** Connects upstream from `C4`, `C13`, `C16` and feeds downstream into `C26`, `C27`. Adoption stage: **Stage 3** · Primary roles: Executive, Product, Marketing.

### **Pattern C26. Service & Launch Readiness Gate (Commercial FAI)**

**Problem.** Technically working apps fail launch week because partner keys, billing plans, help docs, or exception desks were never wired.

**Forces.** Balances promises, launch & lifecycle rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`C27`, `P7`, `P10`).

**Pattern.** Require inspectable Commercial FAI evidence—active partner creds, clean C16 license scan, reconciled Promise Ledger, live docs, verified operator tools, and SPC telemetry—before broad opening.

**Consequences.** Enforces **Hold broad release until Commercial FAI proves billing, partners, licenses, docs, promises, and exception desks are wired.** Connects upstream from `C8`, `C15`, `C16`, `C19`, `C20`, `C21`, `C23`, `C24`, `C25` and feeds downstream into `C27`, `P7`, `P10`. Adoption stage: **Stage 2** · Primary roles: Product, Marketing, Operations, Legal.

### **Pattern C27. Live Value Loop & Clean Retirement**

**Problem.** Launched apps linger for years after their job ends, consuming compute, audit surface, and holder attention forever.

**Forces.** Balances promises, launch & lifecycle rigor against delivery speed; skipping this boundary looks cheaper on day one and compounds silently across downstream builds (`I18`, `P8`, `P19`).

**Pattern.** Evaluate live value, retention, unit meters, and exception load at the 30/60/90-day proof window and continuously thereafter—routing cleanly to Hold, Scale Up, Class I Revision, or Retirement (P19).

**Consequences.** Enforces **Review live job completion and meters against kill criteria to hold, scale up, revise, or cleanly decommission.** Connects upstream from `C1`, `C4`, `C10`, `C11`, `C23`, `C25`, `C26` and feeds downstream into `I18`, `P8`, `P19`. Adoption stage: **Stage 3** · Primary roles: Executive, Product, Operations.


---

## **11. Authority, boundaries, and structural denial**

Four functional authorities (`C8`) and the four-tier step-function scaling curve (`C6`).

---

## **12. Closed loops and system dynamics**

Volume I anchors **Loop 3** (`C8`, `C23`), **Loop 4** (`C2`, `C18`), and **Loop 7** (`C27`, `P19`).

---

## **13. Following the 4:55 receipt anchor thread through ZTHR-I**

Student Operations charters a billing reminder system for 14,000 enrolled students (`C1`, `C2`, `C3`, `C4`, `C6`, `C13`, `C15`, `C16`, `C18`, `C21`, `C23`).

---

## **14. What changes for people**

Product leaders replace ROI fiction with 30/60/90-day live proof and real meters (`C22`).

---

## **15. Adopting ZTHR-I in four stages**

Stages 1–4 across `C1–C27`.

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


**Factory-Scale Reference Meters:** Off-peak DeepSeek (`$0.15/$0.60` per 1M tokens, `$0.003` cache hit) + independent review (`B20`).

---

## **17. Lineage**

Open-source stewardship, NPI/APQP, MIL-HDBK-502A, Cloud FinOps, SPDX/OpenChain.

---

## **18. What this language does not claim**

Not that a charter guarantees market demand or replaces SaaS for commodity liability (`C14`).

---

## **19. Anticipated objections and open questions**

Disposable Probes (`C5`) require three fields; regulated products enforce cost, license, and promise checks deterministically.

---

## **20. Conclusion**

**SEAM-1** hands the Charter straight to **ZTHR II (*Intent as the Datum*)**.

---

## **Appendix A. Canonical pattern index (`C1–C27`)**

| ID | Pattern | Family | Stage | In one line |
| :--- | :--- | :--- | :---: | :--- |
| `C1` | Define the Job, Not the Feature List | The Job, the Line & Economics | 1 | State the observable real-world job, fast 30/60/90-day live proof window, and kill criteria before capture. |
| `C2` | Breed the Line, Don't Hand-Raise Pets | The Job, the Line & Economics | 4 | Classify every capability as inherited, local delta, or candidate bloodline trait for fleet reuse. |
| `C3` | Size the Real Demand | The Job, the Line & Economics | 1 | Ground active users, concurrent peak spikes, and throughput in real adoption constraints—not slide-deck TAM. |
| `C4` | Metered Unit Economics | The Job, the Line & Economics | 1 | Price runtime, tokens, verification burn, API tolls, exceptions, and plant share per unit of work—never craft dev spreadsheets. |
| `C5` | Tier Commitment to Uncertainty | The Job, the Line & Economics | 4 | Separate Disposable Probes, Governed Products, and Bloodline Assets with hard graduation gates. |
| `C6` | Operating Capacity & Step-Function Walls | The Job, the Line & Economics | 4 | Bound portfolio intake by honest holder, Metrology, exception-desk, and exposure walls—never craft ratios or shoebox fantasies. |
| `C7` | Pay for the Plant Explicitly | The Job, the Line & Economics | 4 | Track factory CapEx/OpEx in a separate Plant P&L justified by horizontal reuse at Minimum Efficient Scale. |
| `C8` | Authority & Decision Boundaries | Authority, Conditions & Transition | 1 | Name Economic, Obligation, Operating, and Risk authorities and resolve overlaps before capture begins. |
| `C9` | Users as Operating Conditions | Authority, Conditions & Transition | 2 | Specify real devices, connectivity, physical environments, and accessibility constraints instead of decorative personas. |
| `C10` | Adoption & Switching-Cost Reality | Authority, Conditions & Transition | 2 | Engineer data migration, parallel runs, and day-one user payoff to overcome incumbent switching friction. |
| `C11` | Declare the Operating Envelope & Step-Up Triggers | Scale & Envelopes | 1 | Fix concurrency, retention, availability, and numeric SPC triggers for architectural step-up. |
| `C12` | Right-Size Architecture & Authorship Tier | Scale & Envelopes | 1 | Map audience exposure, data sensitivity, and harm directly onto ZTHR authorship tiers and infrastructure posture. |
| `C13` | Cost-to-Serve as a Hard Tolerance | Scale & Envelopes | 3 | Enforce unit compute, token, and API ceilings as build-failing pre-release and live SPC tolerances. |
| `C14` | Rent vs. Roll Your Own | Counterparties & Licensing | 1 | Rent liability-heavy commodities; roll your own where domain fit, data ownership, unit cost, and breeding-line reuse win. |
| `C15` | Commercial & Technical Integration Contracts | Counterparties & Licensing | 2 | Couple external API schemas and failure modes with pricing cliffs, data rights, SLAs, and deprecation terms. |
| `C16` | Own the License Boundary (Open vs. Closed Source) | Counterparties & Licensing | 1 | Enforce inbound dependency/model-weight license allowlists and declare outbound open/closed strategy per artifact. |
| `C17` | Degrade Without Dying | Counterparties & Licensing | 2 | Define and twin-test explicit fallback modes for every external dependency and AI model provider. |
| `C18` | Train Out the Helpdesk (Self-Service First) | Training, Self-Reliance & Operations | 2 | Engineer transparent status and safe self-service recovery upfront; treat recurring support tickets as breeding-line defects. |
| `C19` | Tiered Escalation & Bounded Autonomy | Training, Self-Reliance & Operations | 3 | Bound Tier 0–3 authority strictly so runtime AI and frontline staff never invent policy or waive controls. |
| `C20` | Bound the Irreducible Human Exception Queue | Training, Self-Reliance & Operations | 3 | Size real human desks strictly to the irreducible exception arrival rate per 1,000 jobs and guard under SPC. |
| `C21` | Operator Tooling & Runbooks Are First-Class Scope | Training, Self-Reliance & Operations | 2 | Specify audited inspect, replay, and bounded override tools in the datum; prohibit routine raw-SQL fixes. |
| `C22` | Workforce Sustainment & The Broken Apprenticeship Ladder | Training, Self-Reliance & Operations | 4 | Reproduce senior systems and Metrology judgment through structured QMS apprenticeship rotations. |
| `C23` | Promise-to-Datum Parity (The Promise Ledger) | Promises, Launch & Lifecycle | 2 | Bind every factual marketing, sales, and ad claim in a Promise Ledger linked to signed balloons and active gauges. |
| `C24` | First Contact Is a Locked Journey | Promises, Launch & Lifecycle | 3 | Gauge acquisition, onboarding, migration, and time-to-first-completed-job end to end in Serving/UAT. |
| `C25` | Price Tracks Real Cost Drivers | Promises, Launch & Lifecycle | 3 | Align commercial pricing units to dominant metered cost drivers so heavy adoption stays margin-positive. |
| `C26` | Service & Launch Readiness Gate (Commercial FAI) | Promises, Launch & Lifecycle | 2 | Hold broad release until Commercial FAI proves billing, partners, licenses, docs, promises, and exception desks are wired. |
| `C27` | Live Value Loop & Clean Retirement | Promises, Launch & Lifecycle | 3 | Review live job completion and meters against kill criteria to hold, scale up, revise, or cleanly decommission. |

---

## **Appendix B. Glossary terms anchored in ZTHR-I**

| Term | Volume | Meaning |
| :--- | :---: | :--- |
| **Bloodline Asset** | ZTHR-I | A qualified foundation block, catalog part, capture rule, digital twin, or gauge bred to inherit across all descendants in a product line (C2). |
| **Charter** | ZTHR-I | Upstream machine- and human-readable artifact declaring a product's job, demand envelope, metered unit economics, authorities, license boundary, exception model, and Promise Ledger. |
| **Commercial FAI** | ZTHR-I | Service & Launch Readiness Gate verifying billing, partner keys, Promise Ledger, docs, licenses, and exception desks are wired before broad launch (C26). |
| **Promise Ledger** | ZTHR-I | Traceable register linking every factual claim in marketing, sales, ads, and help docs to a signed datum balloon and active gauge (C23). |
| **Step-Function Wall** | ZTHR-I | Non-linear capacity ceiling—domain breadth, Metrology WIP, exception volume, adversarial exposure, or SZT separation—requiring an honest tier step-up (C6). |

---

*Generated from `registry/ecosystem.json` (`ZTHR-QMS-2.0`, SHA-256: `01d2add0b8c00e5a609ed28864959257bc34003856c3a8b632bd4b7bf0aea27f`) under Pattern `B4` (Single Source, Generated Mirrors).*
