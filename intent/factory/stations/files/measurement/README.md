# Measurement setup: Files — Nextcloud-Compatible Cloud Files, revision 1

**DRAFT: not released.** The holder, Russ Little, has not signed this setup (no person has signed the setup). The release has 1 problem(s). The setup has 14 gap(s). The floor plans from a draft only as a pilot; a pilot build cannot pass the floor's ship check.

Engineered from release `12cd0551b73a1216` (datum `34494d8b66cfd51c`) before any product code exists. Every criterion here was set from that revision of the intent, which its holder has not signed: until they do, every criterion is a proposal. Journeys are walked only by walkers locked in this setup (`walkers/`, none yet: each journey stays pending, and a pending criterion fails the floor); the attempts at each critical mark are judged from what the app does and records. The floor checks this folder against its own manifest and against the setup hash in the release manifest before planning and around every order, and judges each order with the fixtures floor, which refuses any change outside the order's files. A worker's own tests count only in addition.

```mermaid
flowchart LR
  I[Signed intent] --> S[This setup<br>238 criteria]
  S --> B[Before release<br>222]
  S --> U[In use<br>16]
  B --> F[Floor acceptance<br>179 parts]
  U --> O[Reports and monitors]
```

| Criteria | Count |
| --- | --- |
| Journeys, each an acceptance test against its locked card | 23 |
| Attempts at each critical mark, written by the station from the intent: allowed for the person it is for, refused for each other side | 5 |
| Interface contracts, the signed information and compliance evidence the product must deliver as defined | 3 |
| Times, taken over the journeys | 4 |
| Measures judged in use, to a target and a starting floor | 6 |
| Confirmed examples awaiting an instrument | 0 |
| Library blocks' own tests, locked by hash and by name | 103 |
| Controls holding the critical and significant marks | 23 |
| Production monitors | 5 |
| Docs, training and as-built, generated and kept fresh | 66 |

## Open, for the holder

_Nothing._

## What it lacks

- line 150 (Custom assembly: bypass per-user quota checks, alter file ch): nothing accepts it, so the floor will refuse its order
- line 151 (Custom assembly: Configurable Cross-Origin WebDAV / CORS (ne): nothing accepts it, so the floor will refuse its order
- line 152 (Custom assembly: Consistent mtime preservation (nextcloud/se): nothing accepts it, so the floor will refuse its order
- line 154 (Custom assembly: Delta-sync / byte-range differential sync (): nothing accepts it, so the floor will refuse its order
- line 155 (Custom assembly: delta-sync, checksums, mtime preservation, ): nothing accepts it, so the floor will refuse its order
- line 156 (Custom assembly: Display & sort by Upload Date (nextcloud/se): nothing accepts it, so the floor will refuse its order
- line 157 (Custom assembly: End-to-end file checksums (nextcloud/server): nothing accepts it, so the floor will refuse its order
- line 161 (Custom assembly: Non-goals for this release: PHP plugin comp): nothing accepts it, so the floor will refuse its order
- line 163 (Custom assembly: Reliable: 100% of acknowledged writes survi): nothing accepts it, so the floor will refuse its order
- line 165 (Custom assembly: Safe filenames & Unicode NFC: Decomposed ma): nothing accepts it, so the floor will refuse its order
- line 166 (Custom assembly: Safe thumbnails/previews + link-preview tog): nothing accepts it, so the floor will refuse its order
- line 167 (Custom assembly: Security & durability: scrypt password hash): nothing accepts it, so the floor will refuse its order
- line 173 (Custom assembly: the outside service and its owner see what ): nothing accepts it, so the floor will refuse its order
- line 174 (Custom assembly: Unchanged client compatibility: Login Flow ): nothing accepts it, so the floor will refuse its order
