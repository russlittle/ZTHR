# Factory floor

> Build to the build package, and measure what was built. An operator agent drives each product down the line; nothing red is pushed, and nothing is admitted on anyone's word.

## TL;DR

An operator agent drives each product down the line, station by station, and agents build to the build package, each in a role defined by what it is denied. A builder runs the existing tests on the base and then on its own commit before anything is pushed. The factory's API runs every required check itself and records what the process returned. Two reviewers from model families other than the author's must pass the change. Admission is computed from that record; nobody can set it. A failure in a change opens a case and is corrected without asking anyone; a failure QA finds in the built product goes to [rework](rework.md).

{{diagram:factory}}

## Explain it simply

The shop floor builds to the process planners' binder. An operator walks each shelf along the line. Before a part leaves a bench, the worker checks it against the drawing, and checks the bench itself is true first. Then the part goes through gauges the worker does not control, and two inspectors from different shops look at it. If any of that fails, it goes back with a ticket saying what failed. Most tickets are a mistake to fix. A few say the drawing is unclear, and those go back to the drafting office through the front office.

## Engineer

### The operator and the roles

The operator agent is the one seat that sees a product from the build package to the built product: it requests each station in order, within its budget and by the model router's choice of the cheapest model that passes, and it cannot skip a station or record a result. Every other agent has a role:

{{table:roles}}

Every call to the API is logged in a hash chain. A refusal says why and what to do instead.

### Before a push

`change_open` runs typecheck and tests on the base first: a test already failing there becomes its own case against the base, and the new work waits on a green base. Then it runs them on the commit; a red commit is refused. The paths a commit touches are read from git, not from the builder's list, so a locked path cannot be left off. A pre-push hook refuses any commit the API has not seen pass.

### Required checks

{{table:checks}}

Manufacturing engineering defines these checks; the floor runs them. They run cheapest first, stop at the first failure, and are not run again on an identical tree. A model reviews a change only after every check has passed.

{{diagram:checks}}

### Work orders from a build package

The floor turns a build package into work orders, one per line of its bill of materials, in build order: every part a line uses is built before it. Each order says what to build, which balloons it answers, which library blocks to build from, the only paths the worker may change, and the commands that decide whether it is done. Any coding agent can work an order. Its say-so is never evidence: only the acceptance commands are.

```mermaid
flowchart LR
  pkg["Build package<br><small>build-manifest.json</small>"] --> plan["intent floor plan"]
  plan --> sk["Product skeleton<br><small>always first</small>"]
  sk --> wire["Wire<br><small>standard assembly, as is</small>"]
  sk --> ext["Extend a block<br><small>back to the library</small>"]
  sk --> mk["Make a block<br><small>catalogued, once</small>"]
  plan --> part["Make a part<br><small>custom, in the product</small>"]
  ext --> lib["Block library<br><small>tests and a mutation floor</small>"]
  mk --> lib
  lib --> part
  wire --> part
  part --> acc["Acceptance<br><small>typecheck, tests, journeys implemented</small>"]
  acc --> qa["QA runs the journeys"]
```

| Kind | From the bill of materials | May change | Accepted when |
| --- | --- | --- | --- |
| scaffold | Always first | the product's skeleton: package, app entry, journeys index | it typechecks and its own tests pass |
| wire | Standard assembly, as is | the product's wiring | a wiring file imports the block, and a wiring test calls the block through it |
| extend-block | Standard assembly, extended | that block in the library | the block's tests pass and its mutation run is recorded |
| make-block | Catalogued part, to make | the new block in the library | the same, for the new block |
| make-part | Custom assembly, new | that part in the product | at least one of its tests runs and calls it, and its journeys walk it; once accepted it is offered back to the library as a candidate block, its mutation run queued |

The journeys and gauges come from the package, and no order may change them. The floor runs each journey an order names: it must export a function, take a step, check every outcome the package forbids without any happening, and call the part while it does. A skeleton, or a file that only exports a constant, is refused.

```sh
# A build package, issued as a revision once signed
intent floor plan --package releases/rev-1 --into build/my-product
# A pilot from a workspace that is not signed yet: nothing is issued, and nothing built from it ships
intent floor plan --workspace my-workspace --into build/my-product
# Work every order that is ready, through any coding agent; {order} is the order file
intent floor run --orders build/my-product/orders --into build/my-product --worker "my-agent --task {order}"
```

The runner decides, never the worker. It snapshots the tree before and after the worker and refuses any change outside the order's allowed files, refuses a worker that exits non-zero, runs the acceptance commands itself from the order the planner sealed, refuses an order under which no test ran or whose part was never called, and writes the log itself, outside the build directory (`intent/factory/floor/<product>.log.jsonl`). Each record carries the order's digest, the tree before and after, the paths changed, every command's exit status and a digest of its output, and a seal made with a key the worker is never given; acceptance is read back only from records whose seal verifies. An accepted order is never run again, and an order waits until everything it uses is accepted.

```sh
# Code that is already there, checked order by order with no worker; what fails is reported
intent floor check --orders my-product/orders --into my-product
```

### The maturity loop

A design improves in rounds. `intent walk --workspace <dir>` runs one: it takes every default, as a person who presses next, next, next would, and reports what that leaves.

- **Stops:** questions that offered nothing to take. Each one is a place where the studio has not done its job yet.
- **Pedantic questions:** questions whose every answer builds the same thing. These are not asked.
- **Friction edges:** where what one person comes to do touches what protects another, a part no journey walks, a strict measure met by someone other than the people it serves, and anyone served less well than the rest.

Model seats from different families argue each edge from its sides. The gauge decides, not the seats: a change is kept only if no one is worse off and it removes parts or outcomes, raises someone, or calms an edge. A round that keeps nothing is the fixed point for that revision.

### Correction without asking

A failure opens a case. The builder diagnoses it: a **bug** (the work misses a clear datum) is fixed, test first, with nobody asked. **Intent**, **infeasible** or **factory** must name the balloons and be confirmed by a reviewer of another family. A confirmed intent case is clarified with examples and notes; the API compares the draft with the signed revision, and a Class II clarification is issued by the factory under the holder's delegation. A case goes to a person when the intent cannot be met, a change would be Class I, three attempts in a row fail no better, or it passes its spending ceiling.

{{diagram:correction}}

### Cost

The fixture judges the work, not the model, so each seat runs the cheapest model that can do its job, and every token is metered against a ceiling that pauses the agenda when it is reached.

{{table:models}}

## Architect

The factory is where Symmetric Zero Trust is enforced: no participant gains authority by asserting success.

- **Results are measured, not reported.** The API runs checks and records exit codes; the pipeline records stage results; admission is computed. An agent can read every result and write none.
- **Independence is structural.** Readers never see each other's readings; reviewers are of other families than the author; {{review.families}} families touch every change.
- **Authority by absence.** The {{agents.personOnly}} acts only a person takes have no tool. Locked, person-only and generated paths are refused at `change_open` from the commit's real diff.
- **The cheap path is the default.** Machines before models; cheapest check first; content-addressed reuse; one review family at a time; an empty agenda wakes nobody.
- **Builds are reproducible.** The same package gives the same bytes, so a build can be checked byte for byte anywhere.
- **Every miss becomes a fixture.** A bug becomes a failing test and a ratchet; a clarification becomes a revision; a new capability becomes a part or a block for the next product.

See [the factory, run by agents](../agents.md) and the [tool reference](../agents-tools.md).
