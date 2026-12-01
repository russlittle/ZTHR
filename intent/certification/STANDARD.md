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
  Cert -. dispatches .-> R1["Reviewer, family 1"]
  Cert -. dispatches .-> R2["Reviewer, family 2"]
  R1 & R2 --> L["Ledger<br/>each review signed with the certifier-review key"]
  C & T & P --> Rec["Certification record<br/>certification/records/&lt;block&gt;.json"]
  L --> G
  M["Mutation result<br/>eval/mutation/&lt;id&gt;.json"] --> G
  Q["Rulings<br/>eval/mutation/equivalent/&lt;id&gt;.json"] --> G
  H["Git history of the result<br/>(the ratchet)"] --> G
  Rec --> G{"Gauge<br/>intent certify check"}
  G --> S["Derived state:<br/>certified, single-family,<br/>failed, unknown, no-code"]
```

## Roles

| Role | Does | Is denied |
| --- | --- | --- |
| Author | Writes the block, its tests and its catalogue entry's purpose and requires | Drafting the contract, designing the planted defects, reviewing, writing the record |
| Certifier | Drafts the contract, designs and runs the planted defects, dispatches the reviewers, writes the record | Changing the block's code or tests, this standard or the gauge |
| Reviewer | Judges the criteria a machine cannot, through the API, which records the review with its model call and signs it with the certifier-review key | Having authored or certified the block: its run id, compared without regard to case or spaces, is none of the authors' or the certifier's |
| Gauge | Recomputes the hash, the public surface, imports, mutation evidence, plants and reviews; derives the state | Accepting a state it cannot derive |
| Person | May set a mutation floor in `control/mutation-floors.json`; none is needed to certify | Nothing here; floors are person-only |

This standard, the record schema, the gauge and its planted tests are measures. They change only in their own commits,
never in a commit that also changes a block, the catalogue it measures, or a record.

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
  certified --> unknown: anything in its hash changes
  single_family --> unknown: anything in its hash changes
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

- the folder exists and, with every link resolved, lies inside `intent/`;
- it has an entry module inside the folder: `index.ts`, or the `main` of its `package.json`;
- where it has a `package.json`, that names the entry (`@zthr/<name>`) and, if it carries a description, describes it
  as the catalogue's purpose does.

Anything else is `no-code`, with the reason. Blocks under `intent/blocks/` have an `index.ts`; packaged parts under
`intent/library/packages/` have a `main`. A packaged block that imports another by package name (`@zthr/<name>`)
depends on that block, and must declare it like any other.

## What is hashed

A record binds to everything the block's behaviour and tests rest on, as committed.

```mermaid
flowchart LR
  B["The block's folder<br/>code and tests"] --> Hh["Record hash<br/>sha256-closure/1"]
  D["Each block it imports,<br/>by that block's folder hash"] --> Hh
  F["Shared files it or its tests import,<br/>such as test helpers"] --> Hh
  P["Each third-party package it imports,<br/>at the version and integrity the lockfile resolves"] --> Hh
  S["intent/package.json<br/>intent/tsconfig.json"] --> Hh
```

- The **folder fingerprint** is SHA-256 over every file in the block's folder, in sorted path order, each fed as its
  relative path, a zero byte, its bytes and a zero byte. It is the fingerprint the mutation runner stores with each
  result, so a mutation result is matched to the folder it was taken on.
- The **record hash** covers the folder fingerprint of the block and of every block it imports (directly or through
  another), each shared file it or its tests import, the lockfile's resolution of each package it imports, and the
  intent folder's `package.json` and `tsconfig.json`, and for a library package the vitest settings its tests run
  under. A change to any of them makes the record stale, and a stale
  record is `unknown`.
- Every file in the hash must be committed: an untracked or changed file is `unknown`.
- The record's `commit` must exist, be in HEAD's history, and hold those files exactly as HEAD does. A commit that does
  not exist, or is not in HEAD's history, is `fail`; one that holds other files is `unknown`.

## Criteria

Each criterion has a result of `pass`, `fail`, `unknown` or `not-applicable` (only where this page allows it), and at
least one piece of evidence for any result other than `unknown`. Evidence is a command with its output, a file and
line, a primary-source section, or a reviewer's finding with its run id. Where the gauge can compute a criterion
itself, its computation wins over the record.

```mermaid
flowchart TD
  subgraph machine["Checked by the gauge, from the tree"]
    H["Hash matches the files and what they rest on;<br/>all committed, as at the record's commit"]
    X["Contract exports = code exports"]
    D["Block imports ⊆ declared requires"]
    L["Third-party imports pinned in the lockfile"]
    MU["Committed mutation result on these files,<br/>confirmed by a spot re-run:<br/>every survivor ruled, ratchet held over history"]
    PL["Each plant re-applied and the tests re-run:<br/>a caught plant per public function"]
    FA["Two families, from signed reviews<br/>with their model calls"]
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

- **Mutation.** Every mutant is detected, or every survivor is ruled equivalent, on the current files; the result is
  one the runner reproduces; and nothing the tests caught before escapes now. The mutation loop (`tools/mutation`)
  runs on a block by its mutation id:

  | Home | Mutation id | Files mutated | Tests run with |
  | --- | --- | --- | --- |
  | `intent/blocks/<name>` | `<name>` | `index.ts` | `node --test blocks/<name>/<name>.test.ts` |
  | `intent/library/packages/<name>` | `library.<name>` | every source file under `src/` | vitest, with `tools/library-tests.config.ts` resolving each `@zthr/<name>` to its package |

  The result is `eval/mutation/<id>.json` and the rulings `eval/mutation/equivalent/<id>.json`. The gauge checks each
  part:

  | Check | Not met |
  | --- | --- |
  | `eval/mutation/<id>.json` exists, can be read, and equals its committed version | `unknown` |
  | Its fingerprint equals the folder fingerprint (the result is fresh for these files) | `unknown` |
  | Its score agrees with its own counts, it lists every undetected mutant as a survivor, and it lists a key for every detected one | `fail` |
  | A spot re-run of the mutation runner over the lines of up to three public functions in the files it mutates, chosen at random when the gauge runs, finds no mutant the result does not list as it found it | `fail` |
  | No runner is available for the spot re-run, or no public function lies in the files it mutates | `unknown` |
  | The score is 100%, or every survivor has an accepted ruling in `eval/mutation/equivalent/<id>.json` | `fail` |
  | Every ruling is keyed to its own mutant, and is marked equivalent only for an equivalent verdict where the claimant's and the judge's model ids each name a known family (`familyOfModel`), and the two differ. A judge such as `self` names none | `fail` |
  | The rulings file, where there is one, can be read and equals its committed version | `unknown` |
  | The ratchet holds over the result's whole history: no mutant any committed version detected survives now in greater number than it lost detections, and the score is not below the most recent committed version that differs in content. Deleting, re-adding or reformatting the file reads the same history | `fail` |
  | The history can be read: a shallow clone, a version that cannot be read, or no git is `unknown`, never "no history" | `unknown` |
  | Where `control/mutation-floors.json` exists and names the block's entry module (such as `intent/blocks/<name>/index.ts`), the score is at or above it | `fail` |
  | A floors file that cannot be read, has no `floors` object, or gives the block a floor that is not a percentage | `unknown` |
  | The record's stated score and fingerprint equal the result file's | `fail` |

- **Planted defects.** For every public function, at least one defect designed by the certifier, not an author, is
  planted and caught. The gauge does not take the record's word for it: it copies the block and what it rests on to a
  temporary folder, runs the block's tests on the real code the way the mutation loop runs them (they must pass), then
  applies each plant's patch and runs them again.

  | Check | Not met |
  | --- | --- |
  | The patch is a unified diff, paths relative to `intent/`, that changes at least one line | `fail` |
  | It changes only the block's own code, never its tests | `fail` |
  | It changes the named function's own lines | `fail` |
  | It applies, and the changed file still parses | `fail` |
  | The tests fail with it: a plant the tests pass is not caught | `fail` |
  | The record's `caught` says what the run found | `fail` |
  | Its designer is not an author; a plant by anyone but the record's certifier is `unknown` | `fail` / `unknown` |
  | The block's tests pass on the real code | `unknown` |
  | Every public function has a caught plant | `unknown` |

Public functions are read by the TypeScript checker from the entry module (`index.ts`, or a package's `main`),
following every re-export (`export *`, `export { f }`, `export default`) to its declaration. Every export whose value
can be called is a public function, however it was made (a declaration, an arrow, `Object.freeze` of a function). An
exported class, or class expression, gives its public methods and accessors and its static functions, as
`Class.method`. An exported object or namespace gives the callable members it declares, as `api.method` or `NS.f`.
Members that come with a built-in type, private and protected members, and `#private` members are not public. Where
the checker cannot follow a re-export or an import of block code, the surface is `unknown`.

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
Reviews are read from the ledger the record names (`reviews.ledger`, a workspace inside `intent/`), under the change id
it names, the way the factory's admission reads them.

- A review counts only if the API recorded it with `cert_review_submit`: a review of one block, over the record hash
  the API itself computed from the tree (it refuses any other hash), under the change id `cert:<block>@<home>`, with
  the model call that made it. A review of a change's git tree, recorded by `review_submit`, never stands in for one,
  and a record that cites reviews under any other change id is `fail`.
- Every certification review is signed by the API with the certifier-review key: an SSH signature (namespace
  `zthr-cert-review`) over every field of the review. The private key lives only where the API runs, as a Cloud KMS
  Ed25519 key. The gauge verifies the signature against the keys a person registered in `control/people.json` under
  `reviewers["cert-review"]`, read at the trusted base (`ZTHR_BASE`), never from the tree under check. Verifying needs
  no secret, so pull-request CI checks it like everything else.

  | Check | Not met |
  | --- | --- |
  | The review carries a signature: an entry with only the ledger's HMAC never counts | `unknown` |
  | The signature is by a key registered under `cert-review` at the base: a key no one registered, one under another role, or one a change adds is refused | `fail` |
  | The signature matches every field of the review as the ledger holds it: an edited entry is refused | `fail` |
  | No signature appears twice: a replayed entry is refused | `fail` |
  | A trusted base is given, its `control/people.json` can be read, and it registers a `cert-review` key | `unknown` |

- Where the ledger's HMAC key is at hand, the ledger is also checked against it: a log that does not verify, or a
  certification review with no `cert_review_submit` call in the keyed log, is `fail`. The HMAC is never enough on its
  own.
- A review counts only with the record of its model call (provider, model id, the provider's response id) made over
  this block's record hash, from a model whose id names a known family (`familyOfModel`); otherwise it is `unknown`.
- Each dispatched reviewer is listed once in the record, with the model it was dispatched as. The review must come from
  that model. One response counts for one reviewer only.
- No reviewer may be an author or the certifier: its run id, compared without regard to case or spaces, is none of the
  authors', the certifier's, or any run that checked a criterion or designed a plant.
- A dispatched reviewer with no review in the ledger has not returned. That is `unknown`, never a pass.
- A review that blocks, by anyone, makes the block `failed` until a new record is made on new files.
- Families are counted from the model ids, each family once. Two passing reviewers from one family (for example Opus
  and Sonnet) give `single-family`, never `certified`.

## The record

One record per catalogue entry in `certification/records/`, valid against [record.schema.json](record.schema.json).
A record that cannot be read is refused; evidence that cannot be read leaves its block `unknown` and the rest of the
check runs.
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
  RECORD ||--|| CERTIFIER : "certified by"
  RECORD ||--|{ REVIEWER : "dispatched"
  RECORD ||--|| LEDGER : "reviews recorded in"
  LEDGER ||--|{ REVIEW : "holds"
  REVIEWER ||--o| REVIEW : "returned"
  RECORD {
    string schema "zthr-block-cert/2"
    string block
    string home
    string commit "40 hex"
    string state "certified|single-family|failed|unknown|no-code"
  }
  HASH { string algorithm "sha256-closure/1" string value "64 hex" }
  CERTIFIER { string model string runId }
  AUTHOR { string model string runId }
  CRITERION { string result "pass|fail|unknown|not-applicable" string reason }
  EVIDENCE { string kind "command|file|source|finding" string command string output string file int line string url string section }
  MUTATION { string resultFile number score string fingerprint }
  PLANT { string function string defect string patch "unified diff" string designedByRunId boolean caught }
  REVIEWER { string model string runId }
  LEDGER { string ledger "workspace inside intent/" string change }
  REVIEW { string verdict "pass|block" string agent string provider string model string response string tree }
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
  sch -- yes --> der["Derive the state from the tree, its history,<br/>the plants re-run, the spot re-run and the ledger"]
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
  the planted defects must cover with where each is declared, the record hash and folder fingerprint, the block's
  dependencies and everything in its hash, and its mutation findings.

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
  G-->>C: exports with their types, public functions, record hash, fingerprint
  C->>C: draft the contract: types from the code, limits and errors from the primary source
  C->>M: node tools/mutation/run.ts <id>
  M-->>C: eval/mutation/<id>.json: score, fingerprint, committed with the block
  loop each public function
    C->>C: design a defect as a patch to that function
  end
  par independent reviews, through the API
    C->>R1: block, catalogue entry, record hash, this standard
    R1-->>C: verdict per criterion, through cert_review_submit: signed, with its model call
  and
    C->>R2: block, catalogue entry, record hash, this standard
    R2-->>C: verdict per criterion and a review of the contract, recorded the same way
  end
  C->>C: write certification/records/<block>.json
  C->>G: intent certify check
  G->>G: re-apply each plant and re-run the tests; spot re-run the mutation runner; read the ledger
  G-->>C: derived state, or refusal
```
