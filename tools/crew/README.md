# The crew

The crew works the night shift's work orders on the owner's Google Cloud Vertex project, each with the cheapest model that has been proven good enough for that kind of work. A reviewer panel of three model families then reviews every push. A worker's claim counts for nothing. The gate (`tools/mutation/accept.ts`) decides whether a change is kept. A model is trusted only on its measured pass rate. A review counts only if a provider response id shows that the call really happened.

| Part | File | What it does |
| --- | --- | --- |
| Router | [`intent/blocks/router`](../../intent/blocks/router/index.ts) | Holds the catalogue and the measured pass rates. Picks the model, climbs the escalation ladder, enforces the budget and works out cost |
| Prices | [`intent/factory/prices.json`](../../intent/factory/prices.json) | The dated price table. A test fails when it is more than 30 days old |
| Harness | [`harness.ts`](harness.ts) | The agent loop for OpenAI-compatible models, with four tools confined to the task |
| Dispatcher | [`dispatch.ts`](dispatch.ts) | Takes work orders in order, routes each one, runs the worker and the gate, keeps or restores, records the result, stops at the budget |
| Gate wrapper | [`accept.ts`](accept.ts), [`no-network.sh`](no-network.sh) | Runs the mutation gate with credentials scrubbed, in CI inside a namespace with no network |
| Reviewer | [`review.ts`](review.ts) | Three families review each push to `intent-surface` |
| Adversarial seat | [`review-seat.ts`](../../intent/src/governance/review-seat.ts), [`kms.ts`](../../intent/src/governance/kms.ts), [`review-seat.cloudbuild.yaml`](../../intent/tools/review-seat.cloudbuild.yaml) | DeepSeek V4.1 Flash, pinned, tries to break each pull request into `main` on Cloud Build; every run is signed with Cloud KMS and kept by tree and by pull request |
| Report | [`report.ts`](report.ts) | The morning report: what was fixed, escalated and parked, the cost and the pass rates |
| Workflows | [`crew.yml`](../../.github/workflows/crew.yml), [`review.yml`](../../.github/workflows/review.yml) | Run the crew after the night shift and review each push |
| Setup | [`setup-cloudshell.sh`](setup-cloudshell.sh) | The owner's one-time Google Cloud setup |

## Dispatch, routing and escalation

```mermaid
flowchart TD
  NS[Night shift: survivors become work orders<br/>intent/factory/queue/mutation] --> Q[dispatch.ts: next work order<br/>fix-bug, then kill-mutant by line, then simplify]
  Q --> DL{deadline or<br/>max tasks reached?}
  DL -- yes --> REP
  DL -- no --> LV[level from this task's recorded failures<br/>one above the highest level that failed it]
  LV -- 6 or more --> PK[parked for a person]
  LV --> R{router.choose}
  R -- budget left is 0, or no model fits it --> STOP[stop dispatch]
  R -- every model at the level ruled out,<br/>or none can hold the task --> UP[next level up] --> R
  R -- a trusted model exists --> X{random below<br/>explore rate 0.1?}
  X -- yes, and a cheaper unproven model exists --> E[explore: the least-tried cheaper model]
  X -- no --> T[the cheapest trusted model]
  R -- nothing trusted yet --> N[the least-tried model, cheapest first]
  E & T & N --> W{runner}
  W -- openai-compatible --> H[harness.ts on Vertex MaaS or Gemini<br/>read_file, write_file to mayEdit only,<br/>run_acceptance, finish]
  W -- claude-code --> C[claude -p on Vertex<br/>Edit and Write on mayEdit only,<br/>Bash only for the gate command, dontAsk]
  H & C --> RS[restore every file outside mayEdit]
  RS --> EQ{worker claims<br/>the mutant is equivalent?}
  EQ -- yes --> J[chooseJudge: a judge of another family at the judgment level,<br/>or the highest level with one; ruling recorded by tools/mutation/equivalent.ts]
  EQ -- no --> G[the gate: tools/mutation/accept.ts<br/>scrubbed environment, no network]
  G -- pass --> K[keep the change, move the task to done/]
  G -- bug-found --> F[keep the failing test, hand out the fix-bug task next]
  G -- rejected --> RB[restore the mayEdit files]
  J & K & F & RB --> LOG[append to intent/factory/results.jsonl]
  LOG --> Q
  STOP & PK --> REP[morning report: intent/factory/reports/date.md and the job summary]
  REP --> CM[commit as zthr-crew, outside 06:30-08:30 UTC]
  CM --> RV[review.yml: three families review the push]
```

### When a model is trusted

For each model and each kind of task, a model is trusted when it has at least five scored attempts and the Wilson lower bound (z = 1.96) of its pass rate is at least 0.5. It is ruled out when it has at least five scored attempts and the upper bound is below 0.5. Until then it is exploring. A model with few tries can win a task, but it is not trusted on that basis.

```mermaid
stateDiagram-v2
  [*] --> exploring: no attempts, interval [0, 1]
  exploring --> trusted: n >= 5 and lower bound >= 0.5
  exploring --> ruled_out: n >= 5 and upper bound < 0.5
  trusted --> exploring: failures pull the lower bound under 0.5
  ruled_out --> exploring: passes lift the upper bound to 0.5 or more
```

| Passes / attempts | Lower bound | Upper bound | Standing |
| --- | --- | --- | --- |
| 0 / 0 | 0 | 1 | exploring |
| 4 / 4 | 0.510 | 1 | exploring (too few) |
| 5 / 5 | 0.566 | 1 | trusted |
| 4 / 5 | 0.376 | 0.964 | exploring |
| 0 / 5 | 0 | 0.434 | ruled out |
| 9 / 10 | 0.596 | 0.982 | trusted |

Some attempts are scored as neither a pass nor a failure. These are a `bug-found` (the new test failed on the real code, so a fix-bug task follows), a mutant ruled equivalent, a "no simplification" ruling and an infrastructure error. Their cost still counts against the budget. A disputed equivalence claim counts as a failure.

### Escalation

```mermaid
flowchart LR
  subgraph worker
    g[gpt-oss-120b<br/>openai]
    h[claude-haiku-5-5<br/>anthropic]
    d[deepseek-v4.1-flash<br/>deepseek]
    gl[gemini-3.5-flash-lite<br/>google]
  end
  subgraph escalation
    gf[gemini-3.8-flash<br/>google]
    s[claude-sonnet-5-5<br/>anthropic]
  end
  subgraph judgment
    o[claude-opus-5-5<br/>anthropic]
  end
  worker -- a failure --> escalation -- a failure --> judgment -- a failure --> p[parked for a person]
```

Within one run a task gets up to three attempts (`--per-task`). Each failure is recorded, and the next attempt starts one level above the highest level a model that failed it sits at. A model that already failed the task is passed over. Failures recorded in earlier runs count too, so a task that failed at worker last night starts at escalation tonight.

### Cost

Cost is worked out per request, from token counts and the price table:

- When one request's input is over the long-context threshold (100,000 tokens for Haiku 5.5, cached input included), every token of that request is billed at the long rates.
- Regional and multi-region endpoints cost 1.1 times the global rate. The crew uses the global endpoint.
- Claude prompt-cache reads are billed at 0.1 times the input rate and cache writes at 1.25 times.

The harness takes usage from each response. For Claude Code, the dispatcher reads `--output-format stream-json`, so each API message is priced separately. The daily budget covers both crew spending (`results.jsonl`) and review spending (`intent/factory/reviews/*.json`). The day is the UTC day.

## Prices

Global endpoint, USD per million tokens, read on 2026-11-27. Regional endpoints cost about 10% more.

| Model | Vertex model id | Family | Runner | Input | Output | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| Claude Opus 5.5 | `claude-opus-5-5` | anthropic | claude-code | 4.00 | 20.00 | batch 2.50 / 12.50 |
| Claude Sonnet 5.5 | `claude-sonnet-5-5` | anthropic | claude-code | 2.00 | 10.00 | |
| Claude Haiku 5.5 | `claude-haiku-5-5` | anthropic | claude-code | 0.10 | 0.50 | 0.50 / 2.50 above 100K input (threshold unconfirmed) |
| DeepSeek V4.1 Flash | `deepseek-ai/deepseek-v4.1-flash-maas` | deepseek | openai-compatible | 0.30 | 1.20 | global, 1M context |
| gpt-oss 120B | `openai/gpt-oss-120b-maas` | openai | openai-compatible | 0.09 | 0.36 | global, 131,072 context |
| Gemini 3.5 Flash-Lite | `google/gemini-3.5-flash-lite` | google | openai-compatible | 0.30 | 2.50 | |
| Gemini 3.8 Flash | `google/gemini-3.8-flash` | google | openai-compatible | 0.75 | 3.75 | introductory until 2026-12-31, then 1.50 / 7.50 |
| Qwen3 Coder 480B | `qwen/qwen3-coder-480b-a35b-instruct-maas` | alibaba | openai-compatible | 0.22 | 1.80 | retired 2026-10-21; listed, never chosen |

Sources: [partner model pricing](https://cloud.google.com/model-garden/partner-models/pricing), [Vertex AI generative AI pricing](https://cloud.google.com/vertex-ai/generative-ai/pricing), and [Claude on Vertex AI](https://platform.claude.com/docs/build-with-claude/claude-on-vertex-ai) for the model ids and the regional premium.

Endpoints:

- Open models and Gemini use the OpenAI-compatible endpoint: `POST https://aiplatform.googleapis.com/v1/projects/PROJECT/locations/global/endpoints/openapi/chat/completions`. The `model` field takes the form `publisher/model`, as in the table.
- Claude uses the Messages API: `POST https://aiplatform.googleapis.com/v1/projects/PROJECT/locations/global/publishers/anthropic/models/MODEL:rawPredict` with `anthropic_version: vertex-2023-10-16`.
- Claude Code runs with `CLAUDE_CODE_USE_VERTEX=1`, `CLOUD_ML_REGION=global` and `ANTHROPIC_VERTEX_PROJECT_ID`. It also gets `ANTHROPIC_MODEL` and `ANTHROPIC_DEFAULT_{OPUS,SONNET,HAIKU}_MODEL`, each pinned to the ids above.

To refresh the table, re-read each source, update the rows and the `checked` dates, and run `node --test intent/blocks/router/router.test.ts`.

## Data

```mermaid
erDiagram
  PRICE_TABLE ||--|{ PRICE_ENTRY : lists
  CATALOGUE_ENTRY ||--|| PRICE_ENTRY : "priced by (id)"
  CATALOGUE_ENTRY ||--o{ RESULT : "attempted by (model)"
  WORK_ORDER ||--o{ RESULT : "identified by (task key)"
  REVIEW_RECORD ||--|{ SEAT_VERDICT : holds
  CATALOGUE_ENTRY ||--o{ SEAT_VERDICT : "reviews as (model)"
  PRICE_TABLE {
    date checked
    number regionalMultiplier
  }
  PRICE_ENTRY {
    string id PK
    number input "USD per 1M"
    number output "USD per 1M"
    object long "aboveInputTokens, input, output"
    object batch "input, output"
    object cache "read, write multiples"
    string source "https URL"
    date checked
    date validUntil
    date retired
  }
  CATALOGUE_ENTRY {
    string id PK
    string vertexId
    string family
    string runner "claude-code or openai-compatible"
    string levels "worker, escalation, judgment"
    number contextTokens
    string location
  }
  WORK_ORDER {
    string kind "fix-bug, kill-mutant, simplify"
    string block
    object mutant
    string mayEdit
    string acceptance
    number budgetTokens
    string prompt
    object baseline
  }
  RESULT {
    datetime at
    string task "block:kind:mutant hash"
    string file
    string kind
    string model FK
    string family
    string level
    boolean pass "null when neutral"
    string outcome
    number inputTokens
    number outputTokens
    number cacheReadTokens
    number costUsd
    string responseIds
  }
  REVIEW_RECORD {
    string sha PK
    string base
    string tree
    boolean reviewerPinnedToBase
    number costUsd
    boolean admitted
  }
  SEAT_VERDICT {
    string role "context-aided, unaided, independent"
    string family
    string provider
    string vertexId
    string responseId
    string verdict "pass, block, none"
    number costUsd
  }
```

The task key is the block, the kind and a hash of the mutant's content. Mutant ids and task file names change every run, but the key does not, so failures carry over from night to night.

## What a worker can touch

| | Harness (open models, Gemini) | Claude Code headless |
| --- | --- | --- |
| Read | files tracked by git, and the task's mayEdit files. Never `.git/`, never outside the repository, never through a link | `Read`, `Glob`, `Grep`. `Read(./gha-creds-*.json)` and `.git/` denied |
| Write | `write_file` to paths in mayEdit only | `Edit(./<file>)` and `Write(./<file>)` for each mayEdit file |
| Run | `run_acceptance`, which runs the task's gate and nothing else, at most four times | `Bash(node tools/crew/accept.ts <task>)`, the exact command and nothing else |
| Anything else | refused, and the refusal is returned to the model | `--permission-mode dontAsk` denies it; no MCP servers, no web tools |
| Network | the Vertex AI endpoint only; any other host is refused | Vertex only, with nonessential traffic off |
| Afterwards | every file outside mayEdit is restored, whatever the gate says | the same |

The gate runs code a model wrote. It gets a scrubbed environment, with no `GOOGLE_*`, `CLOUDSDK_*`, `ACTIONS_*`, `GITHUB_TOKEN` or `CREW_*` variables. In CI it also runs in a network namespace that has only loopback. The CI credentials file is moved out of the working tree before any worker runs.

## Review

```mermaid
sequenceDiagram
  participant P as push to intent-surface
  participant W as review.yml
  participant B as reviewer from the base commit
  participant C as Claude (context-aided)
  participant G as Gemini (unaided)
  participant O as open model (independent)
  P->>W: push, or workflow_call from the crew
  W->>B: git worktree at the base commit
  B->>C: diff, commit messages, changed files, Pattern 21
  B->>G: diff and one short context page only
  B->>O: changed files on their own terms
  C-->>B: verdict, findings, response id
  G-->>B: verdict, findings, response id
  O-->>B: verdict, findings, response id
  B->>W: intent/factory/reviews/sha.json with tree hash and cost
  W-->>P: fails if fewer than three families answered, or any blocks
```

Each seat gets the cheapest model of its family that is not ruled out for `review`. Today those are `claude-haiku-5-5`, `google/gemini-3.5-flash-lite` and `openai/gpt-oss-120b-maas`. All reviewers are held to Pattern 21 (`zthr-patterns.json`, ZTHR-P21). Every finding must name a location, the expectation it violates and its support.

A reply that cannot be read gives no verdict. A verdict without a provider response id also counts as none. A failed call counts as none too. Each of these leaves fewer than three families, so the job fails.

The reviewer runs from the base commit, so a change cannot approve itself. The only exception is the first run, before the reviewer exists at any base. The record says so.

### The adversarial seat

One model, pinned, reviews every pull request into `main` on Google Cloud Build and tries to find what would fail. It is a different family from every family that built or touched the change, and it is denied everything a pull request could use to steer it. **It has not yet made a live call:** everything below is tested offline, against a labelled fixture of the documented API shapes, until the owner runs the setup.

| | |
| --- | --- |
| Model | `publishers/deepseek-ai/models/deepseek-v4.1-flash-maas`, sent as `deepseek-ai/deepseek-v4.1-flash-maas` to Vertex's OpenAI-compatible Chat Completions API on the `global` endpoint ([Google's announcement](https://discuss.google.dev/t/deepseek-v4-1-flash-is-now-available-as-a-fully-managed-api-in-model-garden/405410)). Pinned in `SEAT` in `review-seat.ts`; never routed, never an alias. Every call's record names what the provider reported it ran; a reply naming no model or another model is NOT RUN |
| Reads | The diff of every changed text file, whole, and the commit messages; with `PAPER.md`, `intent/PAPER.md` and the nearest `intent.md` **as they stand at the base**. A file holding a NUL byte is shown by size and hash only when its extension is on the base's binary list (images, PDF, fonts) and it is not a program or script; a program or script on that list is read whole; any other file holding a NUL byte is NOT RUN. A `package-lock.json` is shown as every package added, removed or changed, every field included, only when its bytes are exactly as npm writes them and every key outside `"packages"` is unchanged; otherwise it is read whole. A change larger than one call is read in chunks, every chunk whole, one call each; a change larger than eight chunks is refused, never cut |
| Denied | The change's files (Cloud Build deletes them unread and fetches into a bare repository), its git attributes and diff drivers (`--text`, no textconv, no external diff, no config or attributes file), its own reviewer (the seat's code comes from the base branch's tip), its own configuration (the build steps live in the trigger), a way out of its fence (the change is one JSON value in a fence named by a random nonce), the signing key (it never leaves Cloud KMS, and every build step runs one image pinned by digest), and any change its own family built or touched (read from signed provenance, never from commit trailers) |
| Replies | Per chunk: a verdict, at least three attacks it actually tried, and findings that each name a location, the expectation violated and support. An attack that broke the change, or any blocker, is a block. On a pull request that was blocked before, every earlier finding is answered `cleared`, `stands` or `elsewhere` |
| NOT RUN | No pull request, a head that moved, a base with no seat, earlier runs of the tree or the pull request that cannot be read or do not verify, no signed provenance or the seat's own family in it, a model that refused or was not enabled, no response id, no model or another model reported, no finish reason or one other than `stop`, an unreadable reply, a pass with fewer than three attacks, any chunk not answered, a change too large, a record not signed, a record the bucket did not confirm, a run that lost its tree's sequence number to another. NOT RUN is never green |

```mermaid
sequenceDiagram
  participant PR as pull request into main
  participant CB as Cloud Build trigger zthr-review-seat (inline steps, image by digest)
  participant S as review-seat.ts from the base tip
  participant B as review bucket (the seat's alone, create-only for the seat, versioned)
  participant V as Vertex: deepseek-v4.1-flash-maas (global)
  participant K as Cloud KMS: review-seat (Ed25519)
  participant J as seatState, from the base
  PR->>CB: opened or pushed
  CB->>CB: delete /workspace unread; bare fetch of base tip and refs/pull/N/head; head must equal COMMIT_SHA
  CB->>S: run, as zthr-review-seat (token from the metadata server)
  S->>B: earlier runs of this tree and this pull request, and the tree's provenance (unreadable or unverified: NOT RUN)
  alt a signed block for this tree exists
    S->>S: block, without asking the model
  else
    S->>V: one call per chunk: standard and intent at the base; the change and the pull request's earlier findings as fenced JSON
    V-->>S: verdict, attacks, findings, earlier findings cleared or standing, response id, model, finish reason
  end
  S->>K: asymmetricSign over the SSHSIG blob (namespace zthr-review)
  S->>B: keep as reviews/trees/TREE/SEQ, then reviews/prs/N/TREE-SEQ, create-only, retried until confirmed
  S-->>CB: evidence at the end of the log, only once confirmed; no model text in the log
  CB-->>PR: check: green only for a signed, confirmed pass
  J->>PR: every zthr-review-seat check run on the head
  J->>J: reviewers.review-seat key and pin at the base, exact tree; any signed block fails; highest sequence decides
```

What the bucket holds, and what each record carries:

```mermaid
erDiagram
  TREE_RUN ||--|| PR_RUN : "the same evidence block"
  TREE_RUN ||--|| SEAT_RECORD : holds
  SEAT_RECORD ||--o{ CALL : "one per chunk"
  SEAT_RECORD ||--o{ FINDING : finds
  SEAT_RECORD ||--o{ PRIOR : "earlier runs of the tree"
  SEAT_RECORD ||--o{ EARLIER : "earlier findings of the pull request"
  SEAT_RECORD }o--|| PROVENANCE : "families from"
  TREE_RUN {
    string name "reviews/trees/TREE/SEQ.adversarial, create-only"
    string body "record and SSHSIG signature, one block"
  }
  PR_RUN {
    string name "reviews/prs/N/TREE-SEQ.adversarial"
  }
  PROVENANCE {
    string name "provenance/trees/TREE/..."
    string signer "provenance.agent-ledger or provenance.admission at the base"
    string builder "family, or null when unknown"
    string touched "every family that touched the change"
  }
  SEAT_RECORD {
    int version "3"
    string tree
    int pr
    string verdict "pass, block or NOT RUN"
    string builderFamilies
    string context "earlier finding ids, and those cleared"
  }
  CALL {
    string responseId
    string model "as the provider reported it"
    string finishReason "stop, or the call is NOT RUN"
  }
  FINDING {
    string severity "blocker, major or minor"
    string location
    string expectation
    string support
  }
  PRIOR {
    int seq
    string verdict
  }
  EARLIER {
    string id "hash of the finding"
    string run "the run that found it"
  }
```

A signed block for a tree stands: a later run of that tree blocks without asking the model. A new tree of the same pull request, however small the edit, is reviewed with every earlier finding of the pull request in front of the model, and blocks until a review shows each one cleared and none standing. Two runs of one tree cannot both be its run 1: the object name holds only the tree and the sequence, and the second write is refused. A block or a pass the bucket does not confirm is NOT RUN and is not printed, so it cannot be shown anywhere and then forgotten.

`seatState(tree, base, runs)` reads every `zthr-review-seat` check run GitHub shows for the head (`fetchSeatRuns`), with the log Cloud Build sends. It counts a record only when it verifies against a key listed as `reviewers["review-seat"]` in `control/people.json` **at the base** (no other name counts), names the model the base pins, and names the head's exact tree. Any signed block for that tree fails, in any run or in any run's record of earlier runs. Otherwise the run with the highest sequence decides: a pass is pass and anything else is NOT RUN. A run still going, or one whose log holds no counting record, is NOT RUN, and so are check runs that could not be read. No required check calls `seatState` yet. The judge in the pinned-judge pull request is where it belongs: `verdicts['adversarial-review'] = seatState(tree, base, await fetchSeatRuns(repo, head)).state`, in its own commit.

**Setup, once, in Cloud Shell:** `bash intent/tools/review-seat-setup.sh`. It enables the APIs and creates the `zthr-review-seat` service account, with these roles and no others:

- `roles/aiplatform.user` and `roles/logging.logWriter` on the project
- `roles/cloudkms.signer` and `roles/cloudkms.publicKeyViewer` on the one key
- `roles/storage.objectCreator` and `roles/storage.objectViewer` on the review bucket

It also creates the `zthr-review/review-seat` Ed25519 signing key and the review bucket `gs://<project>-reviews`: the seat's alone, object versioning on, no retention policy unless `ZTHR_REVIEW_RETENTION` names one, locked only when `ZTHR_REVIEW_LOCK=yes` as well (a lock cannot be undone, so it is never the default), and every other member's role on the bucket removed except the project's owners and viewers. It creates the trigger, or updates an existing trigger to the current steps. Then it calls the pinned model and the alternate (Muse Ember 1.1) once each to show they are reachable, and prints the key line. Two owner's changes remain, signed, in `control/people.json`: the seat's key as `reviewers["review-seat"]`, and the key that signs provenance statements as `provenance["agent-ledger"]`. Until both are listed, and provenance statements are kept for each tree, every adversarial review is NOT RUN.

## What the owner runs

1. **Google Cloud.** In Cloud Shell, from a clone of the repository, run:

   ```sh
   git clone https://github.com/russlittle/ZTHR.git && cd ZTHR && git checkout intent-surface
   bash tools/crew/setup-cloudshell.sh YOUR-PROJECT-ID 5
   ```

   The script:
   - enables the APIs
   - creates `zthr-crew@YOUR-PROJECT-ID.iam.gserviceaccount.com` with `roles/aiplatform.user` only
   - creates the `github` Workload Identity pool and the `zthr` OIDC provider, which accept only this repository (pinned by its GitHub ids) on `refs/heads/intent-surface` and `refs/heads/main`
   - binds the provider to the service account with `roles/iam.workloadIdentityUser`
   - offers a monthly budget alert of 31 times the daily budget
   - prints the variables to set

   It is safe to run again.
2. **Model Garden.** Enable `claude-haiku-5-5`, `claude-sonnet-5-5`, `claude-opus-5-5`, `gpt-oss-120b-maas` and `deepseek-v4.1-flash-maas` in the project, and accept Anthropic's terms. Gemini needs no enabling.
3. **GitHub repository variables** (Settings, Secrets and variables, Actions, Variables). Set `GCP_PROJECT`, `GCP_WIF_PROVIDER`, `GCP_SERVICE_ACCOUNT` and `CREW_DAILY_BUDGET_USD` to the values the script printed. These are identifiers, not secrets.
4. **Workflows on main.** GitHub runs scheduled and `workflow_run` triggers only from the default branch. `crew.yml` must therefore be on `main` to run after the Night shift, and the Night shift must be on `main` too. Both check out `intent-surface`. `review.yml` runs on every push to `intent-surface` from that branch's own copy.
5. **First run.** Run the Crew workflow by hand with `dry_run` ticked. It lists each work order, the model it would get and the estimated cost, and runs nothing. Then run it by hand with `max_tasks` set to 3. After that it runs every night after the Night shift.

To work locally, with `gcloud auth application-default login` and `gcloud auth login` done:

```sh
node --test intent/blocks/router/router.test.ts tools/crew/crew.test.ts   # the tests, fake models only
node tools/crew/dispatch.ts --dry-run --budget-usd 2                      # the plan, nothing run
GCP_PROJECT=YOUR-PROJECT-ID node tools/crew/dispatch.ts --budget-usd 0.50 --max-tasks 2 --report
node tools/crew/harness.ts intent/factory/queue/mutation/geo-11.json --model gpt-oss-120b --project YOUR-PROJECT-ID
```

The harness also works as the mutation loop's worker. In that case the loop runs the gate itself:

```sh
MUTATION_WORKER='node tools/crew/harness.ts {task} --model deepseek-v4.1-flash --no-record' node tools/mutation/loop.ts geo
```
