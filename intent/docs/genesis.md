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
     takes pull requests (`branches.<branch>.required_checks`, where `pull_request` is true).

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
    mark raised, a ratchet floor tightened, notes, examples and tests added. A statement, balloon, forbidden outcome,
    journey, file or any other field removed, reworded, loosened or added makes it Class I.

## Threat model: the judge and the code it runs

Code under test runs in the same process as the reporter that reports on it, so every channel it can write is
forgeable: stdout, stderr, the exit code, globals, the files it can reach. The judge trusts none of them.

```mermaid
flowchart TB
  subgraph Run["Sealed run (one process)"]
    L[loader: reads the key from stdin, then nothing else can] --> E[emit: HMAC and sequence on each line]
    RP[reporter: gets emit once, before any test file] --> E
    T[test file] --> P[product module]
    E -->|fd 3, its own pipe| J
    T -.->|stdout, stderr, exit code: read, never trusted| J
  end
  J[judge: every line verifies, no gap, count matches, exit 0 agrees] --> V{holds?}
  CAP[capability rule on the change's code] --> V
  REV[three-family review] --> V
  M[Node permission model: no /proc, no inspector, no process.binding] --> Run
```

| Attack | Stopped by | Shown by |
|---|---|---|
| Rewrite the reporter's lines on stdout, with a secret read from the first line | Events never touch stdout; the key never leaves the loader | `test/judge.test.ts`, planted |
| Set the exit code to 0 over a failing test | The exit code must agree with the signed events | `test/judge.test.ts`, planted |
| Write forged lines on the event pipe | Each line carries an HMAC under a key the code cannot read | `verifyChannel` |
| Read the key from memory, `/proc`, stdin, the environment | Permission model, stdin consumed before any test loads, the key out of the environment | `test/judge.test.ts`, planted |
| Detect the run (seal symbol, argv, stack, frozen globals) and behave only under test | Capability rule fails the change | `test/floor.test.ts`, planted |
| Patch a shared prototype (a stream, an async iterator) to rewrite events before they are signed | Capability rule fails the change | `test/measure-separation.test.ts`, planted |
| Tell a planted defect from a decoy by its form | Decoys drawn at random from the real operators | `test/measure-separation.test.ts`, `test/floor.test.ts`, planted |

What remains, and which layer catches it:

- **Reflective code the rule cannot read.** The capability rule reads syntax. Code that reaches the process by a
  route it does not list (a native addon a new dependency brings, an equivalence it cannot see) passes it. The
  multi-family review is the layer for this, and a new dependency is a supply-chain change it sees.
- **A process the test spawns.** Tests may run git, ssh-keygen, npm and Node. Such a process is not confined. With
  ptrace rights (root, or `sudo` on a GitHub-hosted runner) it could read the key from the test process's memory.
  The capability rule fails a change that spawns anything else, gives Node code inline or a preload, or names
  `/proc`, `sudo`, `gdb` or `ptrace`. Running the pinned job as a user without `sudo` would close it; that is a
  runner setting, outside this repository.
- **A product that recognises its test inputs.** Behaving correctly only for the values a test uses cannot be told
  from correct behaviour by any test. Mutation scores, journeys from the intent and the review are what catch it.
- **The control plane itself.** The capability rule applies to the product and its tests. A change to the judge's
  own code travels alone, is judged by the base's code, and is reviewed.

## What genesis does not do

The floor's isolation from the worker cannot be shown from inside this repository. It needs:

- a separate OS user, or a container, for the worker;
- the floor key outside the worker's reach;
- the worker's processes ended before the floor's log is written.

The judge's isolation from the code it runs is bounded as the threat model above says. In addition:

- the judge checks its own files after the run;
- the floor looks at the tree again after it judges.
