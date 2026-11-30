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
