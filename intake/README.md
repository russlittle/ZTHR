# Intake receiver

The receiving end of a factory intake page (zthr.ai/<product>/intake): people outside the team send answers and files here, and nothing is ever served back. Each form is the factory's own definition (`intent/factory/walks/<product>/intake/form.json`, drawn by `intent intake form`), so the page, this receiver and the workspace check a reply the same way.

```mermaid
flowchart LR
  page[zthr.ai/cpl/intake<br/>static page, drafts in the browser] -->|POST file, upload only| run[Cloud Run: intake<br/>scales to zero]
  page -->|POST reply JSON| run
  run -->|uploadsafe: name, kind, size, real type<br/>textfile + screen: student details| run
  run -->|bytes| gcs[(bucket: cpl/files/key)]
  run -->|reply + receivedAt| gcs2[(bucket: cpl/replies/key)]
  gcs --> apply[intent intake apply]
  gcs2 --> apply
  apply --> said[sources/intake-cpl.md<br/>what senders chose]
  apply --> assumed[sources/assumed-intake-cpl.md<br/>what nobody chose]
  apply --> rec[intake/cpl/provenance.json<br/>who said each line]
  apply --> kept[intake/cpl/files/ and submissions.json]
  said --> walk[the walk]
  assumed -->|read as the factory's assumptions| walk
  rec -->|the only source of who supplied a statement| walk
```

| Route | What it does |
| --- | --- |
| `POST /v1/<form>/files?item=<id>&name=<name>` | Keeps one file after its checks; a file with signs of student details is refused (422, with the kinds found) unless sent with `x-confirm-no-student-details: yes` |
| `POST /v1/<form>/submit` | Keeps a reply the definition accepts whose files were all received |
| `GET /health` | Readiness (health block): each store answers, and the revision serving; 503 when a store does not or while shutting down (not `/healthz`, which Cloud Run keeps for itself) |

Only the listed pages may send (cors-cookies), every answer carries the API security headers (secheaders), an unexpected failure is logged as one redacted line with the request's trace (observe), and the settings are declared once (`src/settings.ts`, the config block):

| Setting | Default | What it is |
| --- | --- | --- |
| `INTAKE_STORE` | `disk` | `gcs` (a Cloud Storage bucket) or `disk` (a local folder, for trying it out; refused in production) |
| `INTAKE_BUCKET` | | The bucket, needed with `gcs` |
| `INTAKE_DIR` | `/tmp/intake` | The folder, with `disk` |
| `INTAKE_ORIGINS` | `https://zthr.ai` | The pages that may send here, comma separated; https only in production |
| `INTAKE_PROXY_HOPS` | `1` | Proxies in front whose X-Forwarded-For entry is trusted |
| `PORT` | `8080` | Where to listen |
| `K_REVISION` | `local` | The revision serving; Cloud Run sets it |

A missing, malformed or (with `NODE_ENV=production`) unsafe setting stops the receiver before it listens, naming the setting.

Deploy from a cold Cloud Shell with `bash intake/deploy/cloudshell.sh`. Read what arrived into the workspace:

```bash
gcloud storage cp -r gs://zthr-ai-intake/cpl /tmp/intake-copy
cd intent && node src/cli.ts intake apply --workspace factory/walks/cpl/ws --from /tmp/intake-copy/cpl --form factory/walks/cpl/intake/form.json
```

## What the factory does with the replies

```mermaid
flowchart TB
  r[every kept reply] --> c{the same checks as the page}
  c -->|unreadable, invalid, or a character it refuses| x[left out, named with why]
  c -->|accepted| m[merged in the order received]
  m --> a[an answer: overrides earlier answers to that item]
  m --> d[left at the recommendation: changes nothing]
  m --> k[passed on after an answer: the answer stands, the ask is shown beside it]
  m --> f[a file: belongs to the reply that first listed it, kept only if its bytes match its checksum]
```

Three things hold by design, and are stated here so no one reads more into a reply than it carries:

- **A sender is who they typed.** The name and email on a reply are what the person typed on the page, checked for form and for the characters below, and nothing more. A name that mixes scripts, or looks like another sender's, is kept and flagged: every line it said stays open until a person confirms who it is. Nothing authenticates them: anyone who can reach the page can type anyone's name. The sources say so, and every attribution in them is marked unverified.
- **A later answer replaces an earlier one, whoever sends it.** When two replies answer the same item, the later one received is the answer the walk reads, attributed to its sender; the earlier one is no longer in the sources. Every reply stays in `intake/<form>/submissions.json`, exactly as received, so nothing is lost and the history can be read there.
- **A listed file with no bytes stops the apply.** The receiver keeps a reply only after every file it lists has arrived, so a listed file missing from the copy means the copy is incomplete. `intent intake apply` stops and names the file rather than write sources from part of what was sent; copy the bucket folder again and rerun it.

## Who said each line

Who supplied each statement the walk reads from a reply is taken from `intake/<form>/provenance.json` alone, never from the words of the source. That one location is the only record read for `sources/intake-<form>.md`; a record anywhere else is not read for it.

```mermaid
flowchart TB
  src[sources/intake-form.md] --> chk{record at intake/form/provenance.json<br/>still matches?}
  rec[(provenance.json)] --> chk
  kept[(submissions.json)] --> chk
  chk -->|yes| ok[each recorded line: the person's word, with who said it]
  chk -->|yes, line not recorded| as1[that line: an assumption]
  chk -->|missing, empty, edited, or no longer matching| as2[every line: an assumption, with why]
  ok -->|a name flagged for mixed scripts or a look-alike| open[open, until a person confirms who it is]
```

```mermaid
erDiagram
  RECORD ||--o{ LINE : "attributes, by line number"
  RECORD {
    int version "2"
    string source "intake-form.md"
    string sha256 "of the exact source"
    string content "of the source, sender names masked where they say who said something"
    string replies "of submissions.json"
    string seal "of everything above"
  }
  LINE {
    string sha256 "of the line's content"
    list by "name, email, check if a person must confirm who it is"
    list replies "the kept reply each name came from"
  }
  LINE }o--|| KEPT_REPLY : "each name is the sender of"
```

The walk refuses the whole record, and reads every line of the source as an assumption, when the record is missing, empty or unreadable; when it is not the one the apply step writes; when any part of it was edited without redoing its seal; when a name in it is not the sender of the kept reply it cites, or carries the wrong check; when the kept replies changed; or when the source's content changed, a line inserted, removed or edited anywhere. A copy of what the intake wrote under another name has no record, so it is no one's word either. Rewriting only the sender names in the text, where they say who said something, changes nothing the walk reads; who said what still comes from the record.

What this does not do: the workspace is not signed. Someone able to rewrite the source, the kept replies and the record together, consistently, can still put words in a sender's name; the bucket the receiver keeps stays the evidence to check against.

## Characters a sender can type

Everything a sender types (names, notes, answers, people to ask, file names and types) is checked by Unicode property (Unicode 17.0, as Node reports and as checked against the Unicode Character Database 17.0.0 files), not by a list:

| Refused, with where and why | Passes |
| --- | --- |
| every Default_Ignorable_Code_Point and format (Cf) character, except a zero width joiner or non-joiner where UAX #31 says a script needs it and the parts of an emoji sequence | Persian and Urdu ZWNJ, Hindi, Bengali, Malayalam, Sinhala and Myanmar joiners after a virama, emoji ZWJ sequences, keycaps, flags |
| unassigned code points and noncharacters, private use, lone surrogates | every assigned character of every script |
| U+FFFC, U+2800, the keycap mark on its own, a space that compatibility normalisation does not read as a space (U+1680) | U+3000, the no-break and narrow no-break spaces |
| look-alikes: anything whose compatibility form is an angle bracket (＜, ﹤), canonical singletons (Ω OHM SIGN, K KELVIN SIGN, ; GREEK QUESTION MARK, CJK compatibility ideographs), ligatures of letters (ﬁ, ĳ, ǆ) | fullwidth and halfwidth forms, compatibility and conjoining jamo, decomposed accents, the ellipsis, ™, ℃, №, superscripts, circled and roman numerals |

Refused although some writing uses them, so a sender must type around them: Mongolian free variation selectors, ideographic variation selectors, Hangul fillers, CJK compatibility ideographs, letter-only ligature presentation forms (such as ﷲ), and emoji ZWJ sequences outside the recommended set.

Text is written into the sources in NFC (never NFKC, which can change what was meant); the bytes as typed stay in `submissions.json`.

