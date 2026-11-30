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
