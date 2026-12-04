# Manufacturing engineering

> Define how to build the product from the product spec: the build package, its routing, fixtures, gates and required checks. Then keep improving the line and the process from what the line measures.

## TL;DR

Product engineering says *what* is built; manufacturing engineering says *how*. It takes the released product spec and writes the build package the factory floor builds to: the routing (the {{delivery.stages}} delivery stages, in order), the fixtures (gauges, working ranges, starting ratchets), the gates, each proven able to fail, and the {{checks.required}} required checks every change must pass. It then sets up the line to build it, and keeps improving the line, QA and shipping from what the line measures: process capability, which is not measured yet.

{{diagram:process}}

## Explain it simply

The drafting office has drawn the shelf. The process planners decide how the shop will make it: which steps, in which order, with which jigs, which gauge at each step, and which checks the shelf must pass before it moves on. They test the checks on purpose-made bad parts, so a check that cannot fail is thrown out. They hand the shop floor a binder, and after that they watch how the shop runs and change the binder when a step is slow, wasteful or lets a defect through.

## Engineer

### The build package

The build package holds what the factory floor needs and nothing it has to invent: the routing, the control plan, the gauges, the working ranges and starting ratchets, the pending tests and the agents' brief. For the worked example it sits inside the released revision, counted by folder:

{{table:package}}

### The measurement setup, locked before any code

Before the floor sees an order, the station (`src/station.ts`, `intent station`) turns the released drawing into the measurement setup, in the package's `measurement/` folder:

- every journey as an acceptance test against its locked card, walked only by a walker the setup itself lists and hashes (none is written yet, so every journey is pending, and pending fails the floor);
- for each critical mark, four journeys that try to break it from each side of the activity, and an attempt that drives the app's interface with fresh people and a fresh secret (the owner and the person it was shared with must be shown it; anyone else, or the excluded person written another way, must not; after the owner takes it back, it must stay hidden; something that cannot be undone must need confirming), judged on what each caller was handed, never on what the app says about itself;
- every time the intent names, taken over the walks, and every other measure set to its target and starting ratchet, to be judged in use;
- each library block's own tests, locked by hash, or for an extension by its locked text, kept as the start of the file with only new tests after it;
- the interface contracts (operation and channel ids read from the documents' structure, matched exactly), the signed information schema with migrations that may never drop or blank a record, and compliance evidence that must be a non-empty record of its own kind;
- each outcome, the platform outcomes it introduces, refines or masters, and the criteria that assess it;
- the docs, training and as-built records the product must generate from its own source and keep fresh, and the repository hooks that rerun them.

Confirmed examples are listed as open items for the holder: signing the setup confirms them as stated, and each stays pending until an instrument independent of the builder walks it.

```mermaid
flowchart LR
  R[Release] --> S[Station]
  S --> M[measurement/]
  M --> X[Signed content: the setup as released,<br>its blockers, gaps and open items,<br>and every package file by hash]
  H[The intent's holder<br>key at the merge-base with main] -->|SSH signature| X
  X --> F{Floor}
  F -->|any package file moved| N1[Refused]
  F -->|not signed as released| P[Pilot only]
  F -->|released| O[Orders]
  O --> W[Fixtures floor judges each order<br>plan sealed in its signed log]
  W --> SC{Ship check}
  SC -->|pilot, partial, or seal broken| N2[Does not ship]
```

A setup reads as released only when nothing stands in its way and the intent's holder has signed it as released, with a key listed in `control/people.json` at the merge-base with main (never a ref the caller names). The signature covers the status, the blockers, the gaps, the open items, the setup and every other file of the package, so a draft edited to say released, or any file changed, reads as a draft or is refused. A draft builds only a pilot. The floor seals its plan (the build record and every order) in its signed log before any worker runs, judges each order with the fixtures floor (a change outside the order's files is refused, a to-do is never a pass, a planted defect in the part must be caught), and its ship check refuses a pilot, a build with any order not accepted, and a broken seal.

What this does not yet hold: no walker exists, so no journey can pass until one is written independently of the builder; a worker running as the same operating-system user as the floor could read the floor's key if it found it (the floor keeps it out of the worker's environment; a separate user or sandbox closes this); product code runs in the harness's process, so tampering with the setup during a run is detected after the fact, not prevented; and block criteria test the library, not the product's use of it.

### The routing

Every product follows the same routing, written once and neutrally in `src/delivery.ts`, with each cloud as an adapter over it:

{{table:stages}}

The routing is defined for every product; which stages a product has run is recorded by its pipeline, not here.

### Gates proven able to fail

There are {{gates.count}} structural gates. A gate counts only while its planted defects still make it fail, so each names the tests that plant them and how many there must be at least; a proof that matches no test, or fewer than it did, fails the run instead of passing quietly.

### Required checks

{{table:checks}}

Checks run cheapest first and stop at the first failure.

### What the process page shows

The routing, the gates with their proofs, the required checks and whether the branch rules are recorded, read from the repository when the site is built; the gate proofs and ratchets the latest build measured; and process capability, which shows *not measured yet* until the line's runs are recorded.

## Architect

Manufacturing engineering is the area that makes the line better, not only the product: a defect that reaches QA twice is a defect in the routing.

- **Fixtures before work.** The factory floor does not start from a blank page. Everything it needs to check its own work is in the build package, so a builder designs only the delta.
- **A gate that cannot fail is not a gate.** Every gate is shown to fail on a planted defect before it counts, and goes back to unproven the day its proof stops holding.
- **Enforcement is a record, not a promise.** The branch rules are recorded in `control/live-rules.json`, a file only a person changes, and the Governance workflow compares them with GitHub's live rules on every push and each night, so a rule loosened in GitHub shows as a failure. `main` takes changes only by pull request with the three required checks passing; `intent-surface` blocks force-pushes and deletion but takes direct pushes.

```mermaid
flowchart LR
  R["control/live-rules.json<br><small>signed by a person</small>"] --> W["Governance workflow"]
  G["GitHub's live rules"] --> W
  W -->|"same"| OK["green"]
  W -->|"differs"| X["red: the line stops"]
```
- **Capability is measured from the line.** Whether the process holds its own measures over many runs is read from the line's records and charted by [metrology](metrology.md); nothing is claimed before there are runs to chart.
- **It serves the whole line.** It improves the [factory floor](factory.md)'s routing, [QA](qa.md)'s gates and [shipping](shipping.md)'s stages from what each measures, and hands the next product a better package.
