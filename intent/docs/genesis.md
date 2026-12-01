# Genesis

Genesis installs the judge's roots of trust. The holder performs it once. Before it, the base of every change has
none of the following, so every change is NOT RUN:

- a judge;
- an intent record;
- a reviewer key;
- a floor key.

After genesis the base holds all four. From then on, every change is judged by the base's own code, against the
base's record and keys. That includes a change to the fixtures and a change to the judge itself. A change is
released when it passes and three model families have reviewed it. No owner bypass is needed again.

```mermaid
flowchart LR
  subgraph Before
    B0[base: no judge, no record, no keys] --> N[every change NOT RUN]
  end
  subgraph Genesis["Genesis (the holder, once)"]
    G1[read the change] --> G2[generate the review and floor keys]
    G2 --> G3[sign the baseline locks]
    G3 --> G4[list the keys and require Intent pinned]
    G4 --> G5[signed commit, merged once with the bypass]
    G5 --> G6[settings outside the repository]
  end
  subgraph After
    A0[base: judge, signed record, keys] --> A1[a change, judged by the base]
    A1 --> A2{passes, and three families reviewed?}
    A2 -->|yes| R[released, no owner act]
    A2 -->|no| F[fails, or NOT RUN]
  end
  Before --> Genesis --> After
```

## Why it cannot be done any other way

A change cannot install the code that judges it, or the keys that make its own evidence count. The whole point of
the judge is that nothing a change carries is evidence for that change. The first judge, the first record and the
first keys must therefore come from outside a judged change: from the holder, once, by a signed act.

The owner bypass exists for exactly this one act. Using it for anything else is the routine owner gatekeeping that
Pattern 7 forbids.

## The steps

All commands run in a checkout of the genesis branch, on the holder's own machine. The holder's SSH signing key
never leaves it.

1. **Read the change.**
   - Read the whole genesis pull request: the fixtures, the judge, the workflows, and `intent/factory/intent-lock/log.jsonl`.
   - The baseline in the log is unsigned, written by an agent. Read what it locks: every product folder as it
     stands.

2. **Generate the two keys the factory signs with.** Neither has a passphrase. Neither goes into the repository.

   ```sh
   ssh-keygen -t ed25519 -N '' -C 'zthr review seat' -f review_seat
   ssh-keygen -t ed25519 -N '' -C 'zthr floor' -f floor_key
   ```

3. **Sign the baseline.** This rewrites the record as one lock per product, each signed by you with namespace
   `zthr-intent`:

   ```sh
   cd intent
   node tools/genesis.ts --sign-baseline --key ~/.ssh/<your signing key> --by russ
   ```

4. **List the keys, and require the pinned judge.** Both files are person-signed, which is why only you can make
   this edit.
   - In `control/people.json`, add the contents of `review_seat.pub` under `"reviewers": { "review-seat": [...] }`.
   - In the same file, add the contents of `floor_key.pub` under `"floor": { "floor-runner": [...] }`.
   - In `control/live-rules.json`, add `"Intent (pinned) (app 15368)"` to `required_checks` of every branch that
     takes pull requests (`branches.<branch>.required_checks`, where `pull_request` is true), and list `repair`, which
     the factory's pull requests go into, with the same check.

5. **Check, commit signed, and merge once.**

   ```sh
   node tools/genesis.ts --check     # must print: genesis is complete
   git commit -S -am 'Genesis: the holder signs the intent record and lists the review and floor keys'
   ```

   Push the commit to the genesis pull request. Merge it with the ruleset bypass. This is its one use.

6. **Settings outside the repository.** These are things only GitHub's settings can hold:
   - **Environment `review-signing`:**
     - Deployment branches: the protected branches that take pull requests (the base a `pull_request_target` run
       carries), and no other.
     - Secret `ZTHR_REVIEW_SIGNING_KEY`: the contents of `review_seat` (the private half).
     - A copy of `review.yml` on any other branch then gets no key.
   - **Branch `review-records`:** created by the first review. The Review workflow's token pushes to it; nothing
     else needs to. Only a record's signature makes it evidence, so where it sits grants nothing.
   - **The adversarial seat** (DeepSeek on Cloud Build, `review-seat`): its trigger covers pull requests into every
     branch that takes them.
   - **Repository secret `ZTHR_REVIEW_SIGNING_KEY`:** remove it if it exists, so the key lives only in the
     environment.
   - **Floor key:** give the private half `floor_key` to the floor runner only. That means a separate OS user, or
     a CI job no worker step shares, holding it in a file the worker's processes cannot read.
   - **Ruleset on the default branch:**
     - The required checks match `control/live-rules.json`, now including `Intent (pinned)`.
     - The bypass list is then emptied, or kept for break-glass only.
   - **Google Cloud for the review seats (`GCP_WIF_PROVIDER`, `GCP_PROJECT`, `GCP_SERVICE_ACCOUNT`):** as
     `tools/crew/README.md` describes.
   - Then delete `review_seat` and `floor_key` from your machine.

7. **Confirm.** `node tools/genesis.ts --check origin/<default branch>` prints `genesis is complete`. It reads the
   required checks where `control/live-rules.json` keeps them, `branches.<branch>.required_checks`.

## After genesis: how a fixture change is released

```mermaid
sequenceDiagram
  participant C as Change (a fixture, say)
  participant P as Intent (pinned), from the base
  participant J as Base judge
  participant R as Review, from the base
  participant B as review-records branch
  C->>P: pull request (pull_request_target)
  C->>R: the same pull request (pull_request_target)
  P->>J: judge.ts from the base, --tree the change
  J->>J: intent-lock against the base record and people
  J->>J: measure-separation: governed path, prior policy, base proofs, capability rule
  J->>J: tests: every file, sealed, counts against the base
  J->>J: unknown-state, ratchet
  R->>B: three families review; record signed with the PR's base and the reviewer inside
  R->>P: run the pinned judge again
  J->>B: review: signed by a key the base lists, for this base
  J-->>C: releasable, or what is missing
```

- **A change to the fixtures, the judge's code or a gate's proof:** travels alone, under the prior policy. The base's
  judge runs it on the governed path, the base's planted-defect proofs run on it, and its tests run sealed. It is
  released when those pass and the signed review admits it. The holder is not asked.
- **A change to the judge's own workflows** (`intent-ci.yml`, `intent-pinned.yml`, `review.yml`): needs the holder's
  signed authorization for exactly the new file, cited in a `Datum-authorized` trailer. These decide who judges and
  who reviews, so a change may not choose them.
- **A moved test expectation:**
  - Class II, for a test that encodes no locked intent (it is not in a product's folder, and no product file names
    it): passes when the new test catches at least the share of planted defects the old one did, and the admitted
    three-family review of the head confirms it. No person is asked.
  - Class I, for a test that encodes a locked intent: needs the holder's signed authorization for exactly that test's
    new content, used once.
  - A trailer the change writes itself waives nothing.
- **An intent revision:**
  - Class I is signed by the holder.
  - Class II is issued by the factory under the holder's standing delegation, signed once, and judged on meaning,
    file by file and field by field: a tolerance tightened (its range, and its words stating the tighter bound), a
    mark raised, a statement's state raised along a known order, a ratchet floor tightened, notes, examples and tests
    added. A statement, balloon, forbidden outcome, journey, file or any other field removed, reworded, loosened or
    added, a state lowered, or a second tolerance for a balloon makes it Class I.

## Threat model: the judge and the code it runs

Code under test runs in the same process as the reporter that reports on it, so every channel it can write is
forgeable: stdout, stderr, the exit code, globals, the files it can reach. The judge trusts none of them.

```mermaid
flowchart TB
  subgraph Run["Sealed run (one process, Node's permission model)"]
    RP[reporter: takes every built-in it uses when it loads, before any test or product] --> E
    L[loader: key from stdin as bytes, buffer zeroed] --> E[emit: JSON written by hand, HMAC-SHA256 on typed arrays]
    T[test file] --> P[product]
    T -->|git, ssh-keygen, node| C[children: shims, git with no hooks or unknown config, node under the permission model]
  end
  E -->|fd 3| J[judge: every line verifies, no gap, count matches, exit 0 agrees]
  T -.->|stdout, stderr, exit code: read, never trusted| J
  CAP[capability allow-list on what the change adds] --> V{releasable}
  MUT[defects planted in changed product lines] --> V
  J --> V
  REV[three-family review] --> V
```

| Attack | Stopped by | Shown by |
|---|---|---|
| Rewrite the reporter's lines on stdout; set the exit code to 0 over a failure | Events on fd 3 only; the exit code must agree with them | `judge.test.ts` |
| Patch JSON, String, Array, Object.prototype or the Hmac prototype so the reporter signs a forged event | The reporter and the signer use only what they took before any test or product loaded; the HMAC is computed on typed arrays | `judge.test.ts` |
| Import a data: URL, or the module under test with a query string | The loader refuses URL modules; a defect is planted in the file whatever names it | `judge.test.ts` |
| V8 flags, heap queries, a worker given code | Refused in the run | `judge.test.ts` |
| Read the key through `/proc`, stdin or the environment from the test process | Permission model; stdin read first and zeroed | `judge.test.ts` |
| Spawn a program through git (-c, an alias, a hook, a filter) or npm | git shim: no system or user configuration, hooks off, only an allow-listed repository configuration; npm and npx refused | `capability.test.ts`, shim |
| Reach the process, globals or prototypes in what the change adds | Capability allow-list | `capability.test.ts` |
| A product that recognises its test's inputs | Defects planted in the changed lines must each be caught | `measure-separation.test.ts` |
| A test that compares the module with an unplanted copy, or a new test that checks nothing | Plant by path; new tests challenged | `measure-separation.test.ts` |

What is **not** prevented, and which layer catches it:

1. **A key computed from data at run time.** The allow-list folds constant strings, but a member name decoded at run
   time (for example by `decodeURIComponent`) on a value passed in is not visible to it. Through it, code could reach
   a stream or async-iterator prototype and rewrite an event before the reporter reads it. The reporter's own
   serialisation and signing cannot be patched; event delivery by Node's stream machinery can. Layer: review.
2. **Children of children.** git, ssh-keygen and Node children are constrained (shims, the permission model through
   NODE_OPTIONS). A binary an existing test already runs (ffmpeg, xmllint and the like) is not shimmed; a Node child
   started with a fresh environment loses NODE_OPTIONS (new code may not do this; existing code is trusted).
3. **ptrace.** A process running as the same user with ptrace rights (root, or `sudo` on a GitHub-hosted runner) can
   read the test process's memory and the key. The key is kept as bytes, not text, which is not a defence. The pinned
   job removes sudo before the change's code runs and refuses to run if it remains; local runs as root are not
   confined.
4. **Native addons** from a dependency (`--allow-addons` for DuckDB): a new dependency is a supply-chain change the
   review reads.
5. **Workers** given a file in the tree run under the same permission model, with the run's built-ins.
6. **Decoys are provably harmless**, so code that reasons about equivalence can recognise one; random decoys only
   remove recognition by a fixed mark.
7. **Changed-line mutation is sampled** (at most 24 per file, at random). An input-recognising product that survives
   every sampled defect is not caught; an equivalent defect fails a correct change.
8. **The assertion count counts call sites**, not strength: a test can still add assertions that check nothing.
   Planted defects, not counts, decide strength.
9. **Prompt injection against the review seats**: the reviewers read the change's text. Only a signed record counts,
   but a seat can be talked into admitting. Layer: three families must agree; the adversarial seat runs outside the
   repository.
10. **The pinned job runs the change's tests on pull_request_target.** It holds a read-only token and no secret, and
    sudo is removed first; runner memory beyond the job's own processes is out of reach without ptrace, which is not
    shown here on a GitHub runner.
11. **The capability rule covers the product and its tests.** The judge's own code travels alone, is judged by the
    base's code, and is reviewed.
12. **The whole suite under the permission model** has not been run sealed end to end; a test that reads outside its
    tree and the temporary folder fails in the judge's run until it is changed.
13. **measure-separation's budget** is 45 minutes on a GitHub runner; whether a change touching the fixtures fits it
    is shown only by running it there.
14. **Genesis** requires the pinned judge on main and repair; `control/live-rules.json` is the holder's to edit, and
    repair is not yet listed in it.

## What genesis does not do

The floor's isolation from the worker cannot be shown from inside this repository. It needs:

- a separate OS user, or a container, for the worker;
- the floor key outside the worker's reach;
- the worker's processes ended before the floor's log is written.

The judge's isolation from the code it runs is bounded as the threat model above says. In addition:

- the judge checks its own files after the run;
- the floor looks at the tree again after it judges.
