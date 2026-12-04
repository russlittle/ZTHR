# Credit for prior learning (SUNY Empire)

Built by the ZTHR factory from the intent in `intent/factory/walks/cpl`. The factory floor plans it as work
orders (`intent floor plan --workspace intent/factory/walks/cpl/ws --into cpl`) and accepts each order only when its
commands pass; `floor.log.jsonl` records every attempt.

Everything that differs between a review copy and SUNY Empire's own is a setting (`src/app/settings.ts`): where it
runs (Google Cloud or Azure), sign-in (Entra ID or Google), where awarded credit goes (Banner through Ethos, a signed
form for the registrar, or off) and whether the AI review tier is on.

```sh
npm test          # the product's own tests
npm start         # with the settings in the environment
```

## The user acceptance copy at zthr.ai/cpl

The same parts, composed into one service, run in the browser at `https://zthr.ai/cpl`, behind the site's invitation
gate (an admin opens it to a person on `/admin` by giving them the CPL area). It holds sample programs from SUNY
Empire's public catalog, synthetic students and essays, model readings recorded as fixtures (said on every AI
screen), and Banner off (the registrar gets a signed form). Each browser keeps its own copy; "Reset the sample copy"
starts again.

```mermaid
flowchart LR
  G[Guided demo] --> S[Student] --> M[Mentor] --> O[Office] --> E[Evaluator: blind, AI review, interview, report]
  E --> C[Committee] --> R[Registrar] --> A[Audit, FERPA, fairness, fit for purpose, reports]
  B[records.json: About, training per role, as built] -.-> G
```

`src/web/` holds it: `intents.ts` (the intent every screen serves, and the guided demo), `state.ts` (every action,
through the service), `views.ts` (the screens), `records.ts` (About, training and as-built, generated from the
records when the site is built), `shims/` (what the blocks take from Node, in plain code for the browser) and
`build.ts`, which `intent/tools/build-site.ts` calls.
