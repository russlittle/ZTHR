# Factory walk: Credit for Prior Learning, SUNY Empire State University

A real product taken through the plant, station by station, to find out whether the factory can carry a new product from
a person's words to a running app. The product is the fixture; the factory is what is under test. Each station records
what the factory did itself, what a person or an agent had to do by hand, and the work that would let the factory do
it next time.

Holder: Russ Little. Requested by an IT leader at SUNY Empire as a candidate to replace the last process still on Lotus
Notes. Intent text: entered in the Intent studio under the holder's account.

```mermaid
flowchart LR
  i["Intent studio"] --> d["Product engineering"] --> p["Manufacturing engineering"] --> f["Factory floor"] --> q["QA"] --> s["Shipping"] --> fl["Fleet"]
  classDef done fill:#dfe9dc,stroke:#4c6b46
  classDef partial fill:#f3e7c9,stroke:#8a6d1f
  classDef blocked fill:#f1d6d2,stroke:#8f3b2f
  class i partial
  class d,p,f,q,s,fl blocked
```

## Station status

| Station | State | Done by the factory | Done by hand | Gap to close |
| --- | --- | --- | --- | --- |
| Sign-in to the plant | Working | Google sign-in, invitation check, Firestore rules | Firestore database created, rules published, invitation added, OAuth redirect and authorized domain set, all in the console | A one-step plant setup that creates the database, publishes `firestore.rules` from the repository on every deploy, and registers the OAuth redirect; the deploy publishes hosting only today |
| Intent studio: rough intent | Working | Took 15,000 characters of intent, numbered statements, autosaved to the workspace | Research for the intent (SUNY Empire process, SUNY policy, CAEL, Middle States, NYSED, UUP, FERPA, ADA) was done outside the studio | A research step in the studio that gathers the standards and sources a product must meet and cites them in the intent |
| Intent studio: rule reading | Weak | Schematic drawn before any model reading | — | The rule reading put a personal-finance template on a credit-for-prior-learning intent ("financial details are shown only to…", "where the amounts and due dates come from"); the defaults it draws on are not chosen by the subject of the intent |
| Intent studio: readings | Partial | Accepted a reading as JSON and turned it into redlines | The reading was written by hand by one model family and pasted in; the second family's reading must be fetched by the holder and pasted | The studio cannot call model families itself on zthr.ai ("Read with Claude" is hidden outside an artifact); two readings by two families should be one press |
| Intent studio: redlines, sign | Waiting on the holder | Nine redlines generated | — | — |
| Product engineering | Not started | — | — | Today the page shows the reference product's spec; there is no path from a signed package of a new product to its product spec |
| Manufacturing engineering | Not started | — | — | Same: shows the reference build's gates and ratchets, not a build package for a new product |
| Factory floor | Not started | The maintenance crew exists for block mutations only | — | No station builds a new product from a build package. The crew failed on every GitHub run because its own preflight test counted the `GITHUB_ACTIONS` flag as a leaked credential (fixed, 214ed0b) |
| QA, Shipping, Fleet | Not started | — | — | The reference product's evidence is shown; a new product has no path into them |

## What a hand build showed

An agent began building the product outside the factory before the walk was redirected. Its notes on which blocks fit,
which were missing, and which steps needed a person are the starting inventory for product engineering and are added
here when its report lands.
