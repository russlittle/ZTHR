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
  apply --> ws[workspace sources/intake-cpl.md<br/>intake/cpl/files/]
  ws --> walk[the walk reads it beside the intent]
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
