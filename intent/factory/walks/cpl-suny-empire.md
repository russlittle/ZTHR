# Factory walk: Credit for Prior Learning, SUNY Empire State University

A real product taken through the plant, station by station, to find out whether the factory can carry a new product from
a person's words to a running app. The product is the fixture; the factory is what is under test. Each station records
what the factory did itself, what a person or an agent had to do by hand, and the work that would let the factory do
it next time.

Holder: Russ Little. Requested by an IT leader at SUNY Empire as a candidate to replace the last process still on Lotus
Notes. Intent text: entered in the Intent studio under the holder's account.

```mermaid
flowchart LR
  i["Intent studio"] --> r["R&D"] --> d["Product engineering"] --> p["Manufacturing engineering"] --> f["Factory floor"] --> q["QA"] --> s["Shipping"] --> fl["Fleet"]
  classDef done fill:#dfe9dc,stroke:#4c6b46
  classDef partial fill:#f3e7c9,stroke:#8a6d1f
  classDef blocked fill:#f1d6d2,stroke:#8f3b2f
  class i,r partial
  class d,p,f,q,s,fl blocked
```

## Station status

| Station | State | Done by the factory | Done by hand | Gap to close |
| --- | --- | --- | --- | --- |
| Sign-in to the plant | Working | Google sign-in, invitation check, Firestore rules | Firestore database created, rules published, invitation added, OAuth redirect and authorized domain set, all in the console | A one-step plant setup that creates the database, publishes `firestore.rules` from the repository on every deploy, and registers the OAuth redirect; the deploy publishes hosting only today |
| Intent studio: rough intent | Working | Took 15,000 characters of intent, numbered statements, autosaved to the workspace | — | — |
| R&D | Partial | The research brief ([cpl/research-brief.md](cpl/research-brief.md), kept as `cpl/ws/research.json`): 24 findings, each cited with the day it was read, 31 requirements on the schematic as research, 5 peers, 6 fit-for-purpose choices and 6 open questions for the holder; R&D grades it A | The sources were found and read by an agent working outside the plant, and the brief added with `intent research` | No model is seated as researcher (`catalog/models.json`), because no seat has a tool to read the web; the holder has not yet confirmed the research statements or answered the open questions |
| Intent studio: rule reading | Weak | Schematic drawn before any model reading | — | The rule reading put a personal-finance template on a credit-for-prior-learning intent ("financial details are shown only to…", "where the amounts and due dates come from"); the defaults it draws on are not chosen by the subject of the intent |
| Intent studio: readings | Partial | Accepted a reading as JSON and turned it into redlines; the plant's reader seats (DeepSeek and Gemini on Vertex) read the same intent through the Plant workflow | The first reading was written by one family and pasted into the studio | The studio on zthr.ai cannot call the reader seats itself ("Read with Claude" is hidden outside an artifact), and the studio's workspace in the browser and the plant's workspace in the repository are two copies with no sync |
| Intent studio: redlines, sign | Waiting on the holder | Nine redlines generated | — | — |
| Product engineering | Not started | — | — | Today the page shows the reference product's spec; there is no path from a signed package of a new product to its product spec |
| Manufacturing engineering | Not started | — | — | Same: shows the reference build's gates and ratchets, not a build package for a new product |
| Plant on GitHub | Blocked on the holder | The Plant workflow starts, checks the workspace and asks for Google credentials | — | Google Cloud has never been connected to this repository: `GCP_WIF_PROVIDER` and the other variables are unset, so no seat, crew work order or three-family review has ever reached a model on GitHub. The reviewer workflow says so in its summary and passes; nothing failed loudly. The owner's setup in `tools/crew/README.md` is the fix. The first run also showed the plant did not install its own dependencies (fixed) |
| Factory floor | Not started | The maintenance crew exists for block mutations only | — | No station builds a new product from a build package. The crew failed on every GitHub run because its own preflight test counted the `GITHUB_ACTIONS` flag as a leaked credential (fixed, 214ed0b) |
| QA, Shipping, Fleet | Not started | — | — | The reference product's evidence is shown; a new product has no path into them |

## The design loop: C to A

The review the studio runs before signing grades the intent by rule. The loop ran it against the engine directly,
changed the intent in the holder's voice, and ran it again, until every rater and every person reached A.

| Rater | First read | After the loop |
| --- | --- | --- |
| Overall | C | A |
| Product | A- | A |
| R&D | F (no brief) | A |
| Engineering | B | A |
| QA | F | A |
| Design and access | C+ | A |
| Security and privacy | B | A |

What moved it: accepting the journeys the factory suggests; a goal and a limit in words for every person on the other
side; the records described in the holder's words; how each person uses it (device, language, assistive technology,
how often); the frameworks that apply named outright; and one rule reworded as a "never" so a journey tries to break it.

Engine defects the loop found and fixed, each with a test that fails without the fix:

- Outcomes were matched to their journeys by an id cut at three different lengths (48, 56 and 60 characters), so any
  outcome longer than 48 characters never found its journey: the review asked for journeys that already existed, and
  the first-time, returning, low vision and another-language journeys were tied to nothing, so no intent could ever
  master the accessible, plain, recoverable or inclusive platform outcomes.

Defects found and left for a decision:

- The education role lexicon is the Student Advocate's: an intent that mentions students or a college is offered
  counseling, case management, housing, utility, food and community health staff as people who may see its records.
  Credit for prior learning has none of them. The lexicon needs domains by purpose, not one per sector.
- The plant's workspace keeps the words, readings and answers but not the journeys accepted or how each person is
  tuned; the studio keeps both. The same intent grades lower in the plant than in the studio. The tuning and staff
  answers used in the loop are kept in `cpl/tuning-and-staff.json` until the workspace can hold them.
- A typed answer in the studio has no confirm button; Enter adds a line, and the answer is kept only when focus leaves
  the box.

## Running the plant

The intent, the first reading and the workspace are in [cpl/](cpl/): `intent.md` is the holder's words as entered in
the studio, `reading-claude.json` the first reading, and `ws/` the workspace the seats work on. The plant runs on
GitHub through the Plant workflow (`.github/workflows/plant.yml`), on the owner's Vertex project through Workload
Identity Federation, so the seats run without anyone's laptop and without stored keys. The holder's acts (signing,
the budget, delegation) stay with the holder's own key.

## What a hand build showed

An agent started building the product outside the factory before the walk was redirected. It got as far as the data
model and the settings model, and its notes are the starting inventory for product engineering.

How the blocks it reached for fit:

| Block | Fit | Gap |
| --- | --- | --- |
| json-schema | Fits | Which field names the failing location was unclear from the API |
| audit | Fits | No conditional append: two instances of a scaled-out service can fork the hash chain |
| llm-provider | Fits; the injected transport handles Azure keys and Vertex tokens | No Gemini or Vertex adapter, no Anthropic-on-Vertex variant |
| oidc | Fits | No discovery of a provider's endpoints, no Entra ID or Google presets |
| docparse | Reads .docx | Cannot read .odt, .rtf or .pdf |
| pdf | Fits generated forms | Characters outside basic Latin print as "?"; no tagged structure, so forms fall short of WCAG 2.1 AA |
| outbound | Good gate for the student information system calls | Blocks cloud metadata addresses by design, so cloud credentials need their own declared path |
| zip-write, idempotency, html-sanitize | Fit | — |

Blocks the product needs that the library lacks: cloud credentials (Google default credentials, Azure managed
identity); store adapters (Firestore, Postgres, file); object storage (Cloud Storage, Azure Blob); text from PDF, RTF
and ODT; a Word writer; tagged accessible PDF; de-identification with a leak check against the person's known
identifiers; Gemini and Vertex model adapters; a multi-model panel (seats, strict schema, citation checks, agreement,
rerun, split); email and Teams transports (SMTP, Microsoft Graph, Teams webhook); a student information system
connector (Ellucian Ethos, signed webhook, file export, mock receiver); a hash-chained audit store with a conditional
append.

What the factory needs to do this step itself:

- The intent turned into a structured spec: roles, states, rules, settings and a check for each measure.
- A block catalog that can be searched, with a short summary of each block's API.
- A dated source of current model identifiers and prices on each cloud.
- Deploy templates that stage a product together with the blocks it imports.
- A format for journey cards that run as checks in a browser.

```mermaid
flowchart TB
  intent["Signed intent package"] --> spec["Product spec"]
  spec --> have["Blocks the library has<br><small>11 used, 7 with gaps</small>"]
  spec --> need["Blocks the library lacks<br><small>12</small>"]
  need --> build["New blocks, built and gauged like any other"]
  have --> fix["Gaps fixed in place"]
  build --> pkg["Build package"]
  fix --> pkg
```
