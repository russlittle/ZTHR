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
| wire | Standard assembly, as is | the product's wiring | it typechecks and its journeys are implemented |
| extend-block | Standard assembly, extended | that block in the library | the block's tests pass and its mutation run is recorded |
| make-block | Catalogued part, to make | the new block in the library | the same, for the new block |
| make-part | Custom assembly, new | that part in the product | its tests pass and its journeys are implemented |

The journeys and gauges come from the package, and no order may change them. A journey skeleton exports nothing, so it is reported as not implemented, never as passed. QA runs the journeys themselves.

```sh
# A build package, issued as a revision once signed
intent floor plan --package releases/rev-1 --into build/my-product
# A pilot from a workspace that is not signed yet: nothing is issued, and nothing built from it ships
intent floor plan --workspace my-workspace --into build/my-product
# Work every order that is ready, through any coding agent; {order} is the order file
intent floor run --orders build/my-product/orders --into build/my-product --worker "my-agent --task {order}"
```

Every attempt is logged in `floor.log.jsonl`. An accepted order is never run again, and an order waits until everything it uses is accepted.

### Product docs from records

Every product gets its documentation from the factory, made from records and never written by hand. `intent docs-product` reads the workspace, the product's floor log, its source and the block library, and writes the product's `docs/`:

| File | Made from |
| --- | --- |
| `training/<role>.md` | one guide per person on the schematic: what they come to do, each task walked by its journeys, what must never happen to them, how it should feel, sign-in and connections, questions people ask, a quick reference card, and a 60-minute train-the-trainer plan with the package's synthetic records |
| `glossary.md` | the design lexicon's words the intent uses, the words the intent defines where it uses them, and the records it keeps |
| `overview.md` | who it serves, the outcomes from start to finish as a flowchart, and the information it keeps as an entity-relationship diagram |
| `as-built.md`, `evidence.json` | the package hash, balloons and open questions; the review grades of the walk; every order attempt in the floor log; the blocks the source imports, with their tests and mutation scores; each journey, implemented or planned; the compliance in scope; and whether the factory's state is pilot, released or signed |
| `about.md` | what it is for, who it serves and what it never does, from the intent; how it was built and proved, from the evidence; and the training library |
| `code.md` | each module's doc comment, every export with its doc comment, signature, line and the tests that name it, and the import graph, read with the TypeScript compiler |
| `index.json` | every doc's title, role and path, for the product's own training library |

```mermaid
flowchart LR
  ws["Workspace"] --> pkg["Build package"]
  ws --> walk["The walk"]
  log["floor.log.jsonl"] --> ev["Evidence"]
  src["Product source"] --> ev
  src --> code["Code reference"]
  lib["Blocks and mutation records"] --> ev
  walk --> ev
  pkg --> hb["Training, glossary, overview"]
  pkg --> ev
  ev --> about["About"]
  hb --> about
  hb --> docs["docs/"]
  ev --> docs
  about --> docs
  code --> docs
```

A task is shown as done only when the product implements every journey that walks it; a journey skeleton is planned, never done. The About page says pilot until a revision is issued and a person has signed every gauge. Every Markdown file starts with a line saying it is generated, so a file a person wrote beside them is never touched, and one the records no longer make is removed.

```sh
# Write the product's docs
intent docs-product --workspace my-workspace --product build/my-product
# Exit 1 when anything in docs/ differs from what the records make, for CI
intent docs-product --workspace my-workspace --product build/my-product --check
# With the workspace, the floor makes the docs again after every accepted order
intent floor run --orders build/my-product/orders --into build/my-product --worker "my-agent --task {order}" --workspace my-workspace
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
