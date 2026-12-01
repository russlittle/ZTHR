# Block certification standard

A block is certified when evidence its author does not control shows that the block does what its catalogue entry
says, to the standards it claims, with tests that are proven to catch defects, reviewed by two model families that had
no part in writing it. This page defines each criterion, who or what checks it, the evidence that counts, and the
state a block is in when the evidence is incomplete.

The gauge, `intent certify check`, holds every record to this page. It recomputes what it can from the tree itself and
refuses any claim the evidence does not support.

Paths on this page are relative to `intent/`, except `control/`, which is at the repository root and is person-only.

```mermaid
flowchart LR
  A["Author<br/>writes the block"] --> C["Catalogue entry<br/>purpose, requires"]
  A --> T["Block tests"]
  Cert["Certifier<br/>(not the author)"] --> K["Contract<br/>exports, types, limits, errors"]
  K --> C
  Cert --> P["Planted defects<br/>one or more per public function"]
  Cert --> R1["Reviewer, family 1"]
  Cert --> R2["Reviewer, family 2"]
  C & T & P & R1 & R2 --> Rec["Certification record<br/>certification/records/&lt;block&gt;.json"]
  M["Mutation result<br/>eval/mutation/&lt;block&gt;.json"] --> G
  Q["Rulings<br/>eval/mutation/equivalent/&lt;block&gt;.json"] --> G
  H["Git history of the result<br/>(the ratchet)"] --> G
  Rec --> G{"Gauge<br/>intent certify check"}
  G --> S["Derived state:<br/>certified, single-family,<br/>failed, unknown, no-code"]
```

## Roles

| Role | Does | Is denied |
| --- | --- | --- |
| Author | Writes the block, its tests and its catalogue entry's purpose and requires | Drafting the contract, designing the planted defects, reviewing, writing the record |
| Certifier | Drafts the contract, designs and runs the planted defects, dispatches the reviewers, writes the record | Changing the block's code or tests, this standard or the gauge |
| Reviewer | Judges the criteria a machine cannot, with evidence | Having authored or certified the block |
| Gauge | Recomputes hashes, exports, imports, mutation evidence and families; derives the state | Accepting a state it cannot derive |
| Person | May set a mutation floor in `control/mutation-floors.json`; none is needed to certify | Nothing here; floors are person-only |

This standard, the record schema and the gauge are measures. They change only in their own commits, never in a commit
that also changes a block or a record.

## States

Every catalogue entry is in exactly one state. The gauge derives it; the record's own `state` must equal what the gauge
derives, or the gauge refuses the record.

```mermaid
stateDiagram-v2
  [*] --> no_code: catalogue entry, no code at its home
  [*] --> unknown: code, no record
  unknown --> unknown: record stale, evidence missing,<br/>a review dispatched with no result
  unknown --> failed: any criterion fails,<br/>a planted defect is not caught,<br/>an unruled surviving mutant
  unknown --> single_family: every criterion passes,<br/>reviewers from one family
  unknown --> certified: every criterion passes,<br/>reviewers from two families
  certified --> unknown: any file in the block changes
  single_family --> unknown: any file in the block changes
  single_family --> certified: a second-family review passes
```

| State | Meaning |
| --- | --- |
| `certified` | Every criterion passes on the current files, and two reviewers from different model families passed it |
| `single-family` | Every criterion passes, but the passing reviewers come from one model family (for example Opus and Sonnet) |
| `failed` | Evidence shows a criterion is not met |
| `unknown` | The evidence is incomplete, stale or unreadable. A dispatched review with no result is unknown, never a pass |
| `no-code` | The catalogue lists the entry, and no code exists at the home it declares |

Order of derivation: `no-code` if there is no code; otherwise `failed` if any evidence fails; otherwise `unknown` if any
evidence is missing; otherwise `certified` or `single-family` by the count of reviewer families.

## Where a block's code is

A catalogue entry's `home` is the folder that holds its code. The gauge counts it as code only when:

- the folder exists inside `intent/`;
- it has an entry module: `index.ts`, or the `main` of its `package.json`, inside the folder;
- where it has a `package.json`, that names the entry (`@zthr/<name>`) and, if it carries a description, describes it
  as the catalogue's purpose does.

Anything else is `no-code`, with the reason. Blocks under `intent/blocks/` have an `index.ts`; the reference-library
parts under `intent/library/packages/` are packages with a `main`. A packaged block that imports another by package name
(`@zthr/<name>`) depends on that block, and must declare it like any other.

## What is hashed

A record binds to the exact files it judged. The block hash is SHA-256 over every file in the block's folder, in sorted
path order, each fed as its relative path, a zero byte, its bytes and a zero byte. That is the same fingerprint the
mutation runner stores with each result, so a mutation score and a record can be matched to the same files. Any change
to any file in the folder, tests included, changes the hash and makes the record stale.

## Criteria

Each criterion has a result of `pass`, `fail`, `unknown` or `not-applicable` (only where this page allows it), and at
least one piece of evidence for any result other than `unknown`. Evidence is a command with its output, a file and
line, a primary-source section, or a reviewer's finding with its run id. Where the gauge can compute a criterion
itself, its computation wins over the record.

```mermaid
flowchart TD
  subgraph machine["Checked by the gauge, from the tree"]
    H["Hash matches the files"]
    X["Contract exports = code exports"]
    D["Block imports ⊆ declared requires"]
    L["Third-party imports pinned in the lockfile"]
    MU["Committed mutation result on these files:<br/>every survivor ruled, ratchet held"]
    PL["A caught plant per public function,<br/>designed by a non-author run"]
    FA["Two families, derived from model ids,<br/>no reviewer an author"]
  end
  subgraph review["Checked by a named reviewer, with evidence"]
    PS["Primary source: sections cited,<br/>MUST/SHOULD tested, vectors used"]
    HR["No hand-rolling of another block"]
    LP["Licence and provenance"]
    SE["Security posture"]
  end
  machine --> V{"Derived state"}
  review --> V
```

### 1. Contract

The block's catalogue entry in `catalog/catalog.json` carries a `contract`: every public export with its inputs,
outputs, errors and limits.

The contract is drafted during certification by the certifier, who is not the block's author, in two parts:

1. **Mechanically**, from the code: `intent certify exports <block>` lists every export, and each export's inputs and
   outputs are taken from its declared types.
2. **From the primary source**: the limits and errors each export must observe are taken from the standards the block
   claims (criterion 2), and from the code where no standard applies, each cited by section or by file and line.

The second-family reviewer reviews the drafted contract against the code and the primary source. Until a contract
exists, this criterion is `unknown`.

- **Gauge.** The set of export names in the contract equals the set of exports of the block's entry module. A missing
  contract is `unknown`; a mismatch is `fail`.
- **Reviewer.** Each export's stated inputs, outputs, errors and limits match what the code does, cited by file and line.

### 2. Primary source

Each behaviour that claims a standard (an RFC, a W3C or ISO specification, a vendor specification) cites the document
and section. The tests exercise that section's normative MUST and SHOULD requirements, and use the official test vectors
where the standard publishes them.

- **Evidence.** For each standard: its name, the section, a URL to the primary source, the tests that exercise each
  normative requirement (file and line), and whether official vectors exist and are used. A MUST with no test is `fail`.
  Official vectors that exist and are not used are `fail`.
- **Not applicable** only when the block claims no standard, stated by the reviewer after reading the code and its
  documentation.

### 3. Tests are proven

- **Mutation.** Every mutant is detected, or every survivor is ruled equivalent by the rulings mechanism, on the
  current files, and nothing the tests caught before escapes now. The gauge checks each part:

  | Check | Not met |
  | --- | --- |
  | `eval/mutation/<block>.json` exists and equals its committed version | `unknown` |
  | Its fingerprint equals the block hash (the result is fresh for these files) | `unknown` |
  | Its score agrees with its own counts, and it lists every undetected mutant as a survivor | `fail` |
  | The score is 100%, or every survivor has an accepted ruling in `eval/mutation/equivalent/<block>.json` | `fail` |
  | Every ruling is as its mechanism (`tools/mutation/equivalent.ts`) makes it: keyed to its own mutant, and marked equivalent only for an equivalent verdict from a judge of another model family | `fail` |
  | The rulings file, where there is one, equals its committed version | `unknown` |
  | The ratchet holds: against the previous committed version of the result, the score has not dropped and no mutant it killed survives now | `fail` |
  | Where `control/mutation-floors.json` exists and names `intent/blocks/<block>/index.ts`, the score is at or above it | `fail` |
  | The record's stated score and fingerprint equal the result file's | `fail` |

- **Planted defects.** For every public function, at least one defect designed by the certifier, not the author, is
  planted in the code and the block's tests are run against it. Every plant must be caught: the tests fail on the
  planted code and pass on the real code. A plant that is not caught is `fail`. A public function with no caught plant
  is `unknown`. Each plant records the function, the defect, the patch, who designed it (model and run id) and the
  command and output that show it caught.

Public functions are the exported functions, exported constants whose value is a function, and the public methods of
exported classes, named `Class.method`. The gauge lists them from `index.ts`.

### 4. No hand-rolling

- **Gauge.** Every import of another block (`../<name>/…`) is declared in the catalogue entry's `requires`. An
  undeclared block dependency is `fail`.
- **Reviewer.** The block does not reimplement a capability another catalogued block provides. Evidence names each
  overlapping block considered and why it is or is not a reimplementation.

### 5. Licence and provenance

- **Gauge.** Every third-party package the block imports is pinned in `package-lock.json` with an exact version and an
  integrity hash. Every `SPDX-License-Identifier` in the block's files is on the allowed list: FSL-1.1-ALv2,
  Apache-2.0, MIT, BSD-2-Clause, BSD-3-Clause, ISC, 0BSD, CC0-1.0.
- **Reviewer.** No third-party code is copied without attribution and a compatible licence.

### 6. Security posture

Where the block handles untrusted input, secrets or objects built from input, the reviewer confirms each with file and
line:

- input limits on sizes, counts and depths;
- no regular expression with catastrophic backtracking on untrusted input;
- secrets and tokens compared in constant time;
- no prototype pollution from keys taken from input;
- safe defaults, so an omitted option is the safe choice.

`not-applicable` is allowed only with the reason it does not apply (for example, the block takes no untrusted input).

### 7. Two families

At least two reviewers, each from a different model family, review the block against criteria 1 to 6 and pass it.

- The family is derived from the reviewer's model id, not from the family the record states. A model id that names no
  known family does not count. A stated family that differs from the derived one is refused.
- No reviewer may be an author: a reviewer's run id must not appear among the authors' run ids.
- A reviewer with no verdict was dispatched and has not returned. That is `unknown`, never a pass.
- Any reviewer verdict of `fail` makes the block `failed` until a new record is made on new files.
- Two passing reviewers from one family (for example Opus and Sonnet) give `single-family`, never `certified`.

## The record

One record per catalogue entry in `certification/records/`, valid against [record.schema.json](record.schema.json).
A record names its entry by `block` and `home` together, so two entries of one name stay apart. Two records for one
entry, or a record for an entry with no code, are refused.

```mermaid
erDiagram
  RECORD ||--|| HASH : "binds to"
  RECORD ||--|{ AUTHOR : "written by"
  RECORD ||--|| CRITERIA : "judged on"
  CRITERIA ||--|{ CRITERION : "contract, primarySource, testsProven, noHandRolling, licence, security"
  CRITERION ||--|{ EVIDENCE : "shown by"
  RECORD ||--|| MUTATION : "measured by"
  RECORD ||--|{ PLANT : "proven by"
  RECORD ||--|{ REVIEWER : "reviewed by"
  RECORD {
    string schema "zthr-block-cert/1"
    string block
    string home
    string commit "40 hex"
    string state "certified|single-family|failed|unknown|no-code"
  }
  HASH { string algorithm "sha256-tree/1" string value "64 hex" }
  AUTHOR { string model string runId }
  CRITERION { string result "pass|fail|unknown|not-applicable" string reason }
  EVIDENCE { string kind "command|file|source|finding" string command string output string file int line string url string section }
  MUTATION { string resultFile number score string fingerprint }
  PLANT { string function string defect string patch string designedByModel string designedByRunId boolean caught }
  REVIEWER { string model string family string runId string verdict "pass|fail|null" }
```

## The gauge

```mermaid
flowchart TD
  start["intent certify check"] --> cat["Read catalog/catalog.json"]
  cat --> each["For each catalogue entry"]
  each --> code{"Code at its home?"}
  code -- no --> nc["no-code<br/>(listed in catalogue-gaps.json)"]
  code -- yes --> rec{"Record?"}
  rec -- no --> unk["unknown"]
  rec -- yes --> sch{"Valid against the schema?"}
  sch -- no --> ref["Refused"]
  sch -- yes --> der["Derive the state from the tree and the record"]
  der --> eq{"Record state = derived state?"}
  eq -- no --> ref
  eq -- yes --> count["Counted"]
  nc & unk & count --> gaps{"catalogue-gaps.json = computed?"}
  gaps -- no --> ref
  gaps -- yes --> out["Counts: certified, single-family,<br/>failed, unknown, no-code;<br/>parts with no block, listed apart"]
  ref --> exit1["Exit 1"]
```

- `intent certify check` prints the counts, the number of parts-catalogue entries with no block, and every refusal,
  and exits 1 on any refusal. `--parts` lists those parts; `--json` prints everything as JSON.
- `intent certify check --write-gaps` writes `catalogue-gaps.json` from the catalogue and the tree.
- `intent certify exports <block> [--home <home>]` lists the exports with their declared types, the public functions
  the planted defects must cover, the block's dependencies and its mutation findings.

### Catalogue gaps

`catalogue-gaps.json` is computed by the gauge and checked on every run, so it cannot be edited by hand. It lists:

- **blocks**: entries in `catalog/catalog.json` with no code at the home they declare, each with the reason;
- **parts**: a list of its own, apart from the block counts: entries in the parts catalogue (`top50.json`, `delight.json`, `admin.json`, `intent.json`,
  `housekeeping.json`) whose coverage note names no catalogued block that has code.

## Certifying a block

```mermaid
sequenceDiagram
  participant C as Certifier
  participant G as Gauge
  participant M as Mutation runner
  participant R1 as Reviewer (family 1)
  participant R2 as Reviewer (family 2)
  C->>G: intent certify exports <block>
  G-->>C: exports with their types, public functions, block hash
  C->>C: draft the contract: types from the code, limits and errors from the primary source
  C->>M: node tools/mutation/run.ts <block>
  M-->>C: score, fingerprint
  loop each public function
    C->>C: design a defect, plant it, run the block tests, restore
  end
  par independent reviews
    C->>R1: block, catalogue entry, this standard
    R1-->>C: verdict and evidence per criterion
  and
    C->>R2: block, catalogue entry, this standard
    R2-->>C: verdict and evidence per criterion, and a review of the contract
  end
  C->>C: write certification/records/<block>.json
  C->>G: intent certify check
  G-->>C: derived state, or refusal
```
