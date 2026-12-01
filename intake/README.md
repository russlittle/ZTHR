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
| `GET /healthz` | Health |

Deploy from a cold Cloud Shell with `bash intake/deploy/cloudshell.sh`. Read what arrived into the workspace:

```bash
gcloud storage cp -r gs://zthr-ai-intake/cpl /tmp/intake-copy
cd intent && node src/cli.ts intake apply --workspace factory/walks/cpl/ws --from /tmp/intake-copy/cpl --form factory/walks/cpl/intake/form.json
```

## What the factory does with the replies

```mermaid
flowchart TB
  r[every kept reply] --> c{the same checks as the page}
  c -->|unreadable, invalid, invisible or look-alike characters| x[left out, named with why]
  c -->|accepted| m[merged in the order received]
  m --> a[an answer: overrides earlier answers to that item]
  m --> d[left at the recommendation: changes nothing]
  m --> k[passed on after an answer: the answer stands, the ask is shown beside it]
  m --> f[a file: belongs to the reply that first listed it, kept only if its bytes match its checksum]
```

Three things hold by design, and are stated here so no one reads more into a reply than it carries:

- **A sender is who they typed.** The name and email on a reply are what the person typed on the page, checked for form and for invisible or look-alike characters, and nothing more. Nothing authenticates them: anyone who can reach the page can type anyone's name. The sources say so, and every attribution in them is marked unverified.
- **A later answer replaces an earlier one, whoever sends it.** When two replies answer the same item, the later one received is the answer the walk reads, attributed to its sender; the earlier one is no longer in the sources. Every reply stays in `intake/<form>/submissions.json`, exactly as received, so nothing is lost and the history can be read there.
- **A listed file with no bytes stops the apply.** The receiver keeps a reply only after every file it lists has arrived, so a listed file missing from the copy means the copy is incomplete. `intent intake apply` stops and names the file rather than write sources from part of what was sent; copy the bucket folder again and rerun it.

Who supplied each statement the walk reads from a reply is taken from `intake/<form>/provenance.json`, the record the apply step writes for every line it writes, never from the words of the source: nothing a sender types can create or change an attribution.
