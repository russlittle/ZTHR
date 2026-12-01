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
