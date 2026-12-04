# Proposal: put the measurement setup in the control plane

**Needs:** the owner's signature. `intent/src/agents/duties.ts` is itself protected (goalposts), so no agent may make this change.

**What:** add to the `locked` tier in `intent/src/agents/duties.ts`:

- `measurement/` (the setup inside a product built from a package)

and to the `proven` tier:

- `intent/src/station.ts`, `intent/src/acceptance.ts`, `intent/src/floor.ts`

**Why:** these files decide whether a product's work is accepted. Once they are in these tiers, goalposts requires a person's signature on any change to them. The fixtures floor (`src/fixtures/control-plane.ts`) reads `TIERS`, so it would then classify them as control plane too.

**Not included:** `intent/factory/stations/`. Those files are generated outputs: the station writes them, and `test/station.test.ts` fails if they differ from what the station produces now. Regenerating them is how they change. Nobody edits them by hand.
