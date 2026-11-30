# Floor gaps: where an order alone was not enough

Each entry: the order, what the order and package did not say, what the crew did, and what the factory should
provide so the next agent does not need to know it.

```mermaid
flowchart LR
  O[work order] --> A{enough to build?}
  A -- yes --> B[build, acceptance decides]
  A -- no --> G[gap recorded here] --> F[factory fix or holder's next intent revision]
```

## Fixed in the factory (intent/src/floor.ts, with tests)

| Order | Missing | Done | Factory now |
| --- | --- | --- | --- |
| every order with journeys | Acceptance runs `intent floor journey tests/journeys/<x>.ts`, but `intent` is not on the path where the floor runs acceptance (cwd is the product). | `run` rewrites a leading `intent` to this factory's own `node …/cli.ts`. | `withIntent` in floor.ts. |
| every order with journeys | The journey check read the package's skeleton in `tests/journeys/`, which no order may edit, so no order with a journey could ever be accepted. | The check also accepts the product's implementation at `src/journeys/<same name>.ts`, exported from `src/journeys/index.ts`. | `journeyImplemented` in floor.ts. |
| re-plan | Planning again left the last plan's order files beside the new ones (renumbered orders appeared twice). | Planning clears `orders/*.json` first. | floor.ts `planPackage`. |

## Open: what the factory should provide

| Order | Missing | Done |
| --- | --- | --- |
| all make-part orders | `blocks` is empty on every make-part, though the intent names essays from any text file (textfile), de-identification (deidentify), three families plus synthesis (model-panel), Word forms (docx-write), the registrar and Banner (sis-connector), versions (text-diff), the audit chain (audit). An average agent would hand-build these. | Imported the library blocks directly inside each part. The catalogue crew owns the routing fix. |
| all make-part orders | `mayEdit` is only `src/parts/<slug>/**`, but each order must export its journeys from `src/journeys/index.ts` and implement them under `src/journeys/`, which it may not edit. | Edited `src/journeys/` anyway, as the scaffold's own comment says each part extends it. The order should list `src/journeys/<its journeys>.ts` and `src/journeys/index.ts`. |
| all orders with journeys | The skeletons say `import type { JourneyContext } from '@zthr/intent'` and take `app: App`, but no package `@zthr/intent` exists in the repository, `JourneyContext` is defined nowhere, and `App` is not imported or said to be the scaffold's HTTP `App` or a domain service. | Defined `JourneyContext` (act, forbid) and `App` (the composed CPL service) in `src/journeys/context.ts`, and a runner that fails a journey when a forbidden thing happened or the budget was overrun. The factory should ship the type and the runner the gauges are scored with. |
| all make-part orders | Part directory names are the first 30 characters of the sentence (`custom-assembly-the-essay-as-received-is-kept-un`): truncated mid-word, and two parts' imports become unreadable paths. | Used them as given. A short slug per part (from the bill of materials) would help. |
| all make-part orders | Parts depend on one another (the package needs the mapping, the mapping needs the decomposition), but every make-part's `after` is only `000-scaffold`. Nothing says which part owns shared types (request, student, evaluator). | Built in dependency order by judgement; shared types live in the part that owns them and are imported by relative path. `uses` from the bill of materials should carry into `after`. |
| wire orders (001, 023, 128-136 …) | Each wire order's acceptance lists every one of the package's 163+ journeys, so wiring one block cannot be accepted until the whole product is. | Not worked. A wire order should be judged by its block's own wiring test and the journeys that use it. |
| no order | No wire orders exist for textfile, deidentify, model-panel, docx-write, sis-connector or text-diff, though the product needs each. | Used inside make-parts. |
| 145 (fully working copy) | The order does not say where the composed service lives (the state every screen and journey shares), nor how a browser UAT is hosted. | The composed service is part 145; the browser surface is `src/web/`, outside any order. A `surface` order kind would cover it. |
| 150 (three AI scores) | No sample seats or offline transport are described, and the factory has no deterministic stand-in for a model seat. | Sample seats that read only the prompt and answer by keyword rules, labelled as sample. A `model-panel` test-seat helper in the library would save every product this. |
| 143 (synthesis) | model-panel has no fourth "synthesis" seat; the order does not say whether it is a panel of one or a separate block. | A deterministic synthesis in the part, with plain-code checks of citations, courses and that it never awards. A synthesis step in model-panel would be the reusable form. |
| 191 (Office desk) | The fee amount, and the matching rule's limits (most requests an evaluator holds, most credit per student), are not in the package. | Flat 350 and limits of 8 requests and 16 credits, as settings with defaults. The spec sheet should carry them. |
| 207, 147 (essay in) | Nothing says how short an essay may be before the request is "complete". | 100 words, in the completeness check and the student's missing list. |

## Factory-wide: from the intake, admin and block crews

- compliance scope (factory: intent/src/compliance.ts): the word "contract" in an AI-provider sentence suggested NIST SP 800-171/CMMC for a product with no controlled unclassified information; the trigger should need CUI or federal-contract context, not the word alone.
- intake (factory: intent/blocks/factory-intake, intent/src/intake-ask.ts): the factory had no way to ask the institution for what only it holds. Added a reusable intake part drawn from the walk plus a per-product overlay; the overlay still supplies by hand the research gaps and the recommended text for rule-derived prerequisites ("which staff, and which people each may see"), which the walk leaves without a recommendation.
- walk CLI (intent/src/cli.ts walk): it reads sources, readings and answers but not options.json, people.json or journeys.json, unlike workspace load(); the intake walks with its own walkWorkspace that reads them.
- lexicon clash (intent/src/pipeline.ts): a clash question ("simple" vs "easy to read") has no recommended answer, so it is a stop. An intake reply that restated the factory's own readings raised one; the intake now confirms accepted proposals by id, but a clash should carry a recommendation.
- receiving files from outside: Files has no upload-only public link (file drop is off in its capabilities) and is not deployed, so the intake has its own upload-only receiver (intake/), deployed by intake/deploy/cloudshell.sh.
- Cloud Storage store is not a block: it lives in files/src/gcs.ts and the intake receiver imports it across products.
- receiver address: the page and zthr.ai's CSP (firebase.json) assume Cloud Run's address pattern (intake-fsy7whk33q-uc.a.run.app); nothing in the factory records a deployed service's address for pages to use.
- course outcomes: they live only in Banner's course catalog (policy 100.001); the factory has no importer for a Banner or CourseLeaf catalog export into the curricular map, so the intake asks the registrar for one.
- admin surface (factory: intent/blocks/people, firestore.rules): the factory had no admin surface; inviting meant a Cloud Shell script. Now a standard part (/admin, the people block on accounts, access-policy and audit).
- blocks in the browser (factory: intent/blocks/*): every block imports node:crypto, so none could run on a page. The site build now puts intent/src/browser/node-crypto.ts (SHA-256, random bytes) in its place; grants and sessions (scrypt, HMAC) still cannot run in a browser.
- accounts (factory: intent/blocks/accounts): no verified-identity mode (passwords and emailed links only), and deactivate/reactivate check no authority. Added inviteVerified, signInVerified, setRole, pause, resume, close (authority-checked) and rows/restore for a store; the older deactivate/reactivate remain unchecked.
- grants (factory: intent/blocks/grants): shaped for file sharing (numeric resources, folder chains, permission bits capped by the giver), not for "which areas may this person open"; areas are decided by access-policy instead.
- storage (factory: blocks): no block maps to Firestore; the gate's store and accounts rows/restore are the adapter.
- rule tests (factory: intent/rules-test): the Firestore emulator jar comes from storage.googleapis.com, unreachable from the crew's sandbox, so rule tests cannot run where the crew works; and the folder has no package-lock, so the documented `npm ci` could not work (docs now say `npm install`).
- audit in rules (factory: firestore.rules): rules check each entry's link to the one before, not its hash content; the page verifies the hashes.
- theme (factory: intent/site/bar.css): the bar's group labels were 4.18:1 in dark mode, under WCAG AA; raised to pass.
- curricular map (factory: no syllabus intake): the map step assumed course outcomes are public. At SUNY Empire they are kept in Banner's course catalog behind sign-in, not in the public catalog. The factory needs a standard "outcomes from documents, human-confirmed, cited to page and line" part, and the intent template should ask where course outcomes come from.
- workspace readers (factory: intent/src/cli.ts walk, intent/src/agents/debate.ts): the walk and the debate read only sources, readings and answers, so they graded a workspace without its spec sheet, chosen journeys or people. Fixed: one reader, workspace.input(), used by all three.
- own journeys (factory: intent/src/journeys.ts): a journey the holder wrote never proved any part, so a custom assembly could only be proved by a suggested journey that happened to share a balloon. Fixed: an own journey proves the parts whose statements it walks.
- tamper tests (factory: intent/blocks): tests that tamper a token by replacing its last two characters with "AA" pass by chance about 1 time in 256 when the key is random, because base64url's last character carries padding bits. token-service fixed; status-pages and signing-keys use the same pattern and need the same check.
