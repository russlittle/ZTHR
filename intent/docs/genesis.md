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
   - In `control/live-rules.json`, add `"Intent (pinned) (app 15368)"` to the default branch's `required_checks`.

5. **Check, commit signed, and merge once.**

   ```sh
   node tools/genesis.ts --check     # must print: genesis is complete
   git commit -S -am 'Genesis: the holder signs the intent record and lists the review and floor keys'
   ```

   Push the commit to the genesis pull request. Merge it with the ruleset bypass. This is its one use.

6. **Settings outside the repository.** These are things only GitHub's settings can hold:
   - **Environment `review-signing`:**
     - Deployment branches: the default branch only.
     - Secret `ZTHR_REVIEW_SIGNING_KEY`: the contents of `review_seat` (the private half).
     - A copy of `review.yml` on any other branch then gets no key.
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

7. **Confirm.** `node tools/genesis.ts --check origin/<default branch>` prints `genesis is complete`.

## After genesis: how a fixture change is released

```mermaid
sequenceDiagram
  participant C as Change (a fixture, say)
  participant P as Intent (pinned), from the base
  participant J as Base judge
  participant R as Review (default-branch reviewer)
  C->>P: pull request
  P->>J: judge.ts from the base, --tree the change
  J->>J: intent-lock against the base record and people
  J->>J: measure-separation: governed path, prior policy, base proofs
  J->>J: tests: every file, sealed, counts against the base
  J->>J: unknown-state, ratchet
  R->>C: three families review; record signed with base and reviewer inside
  J->>J: review: signed by a key the base lists, for this base
  J-->>C: releasable, or what is missing
```

- **A change to the fixtures, the judge's code or a gate's proof:** travels alone, under the prior policy. The base's
  judge runs it on the governed path, the base's planted-defect proofs run on it, and its tests run sealed. It is
  released when those pass and the signed review admits it. The holder is not asked.
- **A change to the judge's own workflows** (`intent-ci.yml`, `intent-pinned.yml`, `review.yml`): needs the holder's
  signed authorization for exactly the new file, cited in a `Datum-authorized` trailer. These decide who judges and
  who reviews, so a change may not choose them.
- **A moved test expectation:** needs the holder's signed authorization for exactly that test's new content, used
  once. A trailer the change writes itself waives nothing.
- **An intent revision:**
  - Class I is signed by the holder.
  - Class II (a release that removes, rewords or loosens nothing) is issued by the factory under the holder's
    standing delegation, signed once.

## What genesis does not do

The floor's isolation from the worker cannot be shown from inside this repository. It needs:

- a separate OS user, or a container, for the worker;
- the floor key outside the worker's reach;
- the worker's processes ended before the floor's log is written.

The same holds for the judge's isolation from the code it runs. The pinned job runs the change's tests as the same
user, on a runner where `sudo` is available. What the repository does is detect, not prevent:

- the judge checks its own files after the run;
- the sealed run freezes `node:assert` and the test API;
- the floor looks at the tree again after it judges.
