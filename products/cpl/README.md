# Credit for Prior Learning (SUNY Empire) — INCOMPLETE CHECKPOINT

**Status: incomplete. Not runnable as a product.** Hand build stopped at the foundations so the product can be
built through the ZTHR factory instead. The requirement is the intent captured in the ZTHR intent studio
("Credit for Prior Learning at Empire State University").

## What exists

| Path | State |
|---|---|
| `package.json` | Dependencies chosen: `yaml`, `pg` (Postgres), `pdfjs-dist` (PDF text extraction), `nodemailer` (SMTP). |
| `src/blocks.ts` | Single import point for the ZTHR blocks used: audit, pdf, docparse, idempotency, llm-provider, oidc, zip-write, json-schema, html-sanitize. |
| `src/types.ts` | Complete data model: users, students, programs, courses, rubric, requests with multi-part packages, passages, evidence, fee, blind score, interview, evaluator report, committee decision, appeal, AI review run (seat calls, prompts, raw replies, costs, agreement), SIS send. |
| `src/config.ts` | Complete settings model: defaults, JSON Schema, YAML/JSON loader with `extends`, `CPL__a__b` env overrides, cross-checks (three model families per panel, fixture never scores under real sign-in, secrets refused in files), config version hash, safe-edit list for the admin screen. |
| `test/config.test.ts` | 8 passing tests for config validation. |
| `tsconfig.json` | Scoped type check for this folder (passes). |

## Not built (everything else in the brief)

De-identification and passage numbering; file text extraction (.docx/.pdf/.rtf/.md/.odt/.txt); store adapters
(memory/file, Firestore, Postgres); file adapters (local, GCS, Azure Blob); notices (console, SMTP, Graph, Teams);
model provider adapters (Vertex Gemini/Claude/Llama, Azure OpenAI/AI inference, Anthropic, Gemini, fixture);
the review sandwich (schemas, post-checks, agreement, rerun, split); evaluator matching; workflow and
permissions; report completeness gate; blind reveal; forms (PDF and Word); SIS outbound (Ethos, webhook, file,
mock); reports (inventory, award rates, agreement, bias harness); Notes migration importer and samples; seed
data; web UI; Dockerfile, GCP and Azure deploy, packaging script; docs; journeys.

## Researched model defaults (for the seat table, as of 2026-11-29)

| Cloud | Seat model | Family | List price per 1M tokens (in / out) |
|---|---|---|---|
| GCP (Vertex) | `gemini-3.5-flash-lite` (or `gemini-3.1-flash-lite`) | Gemini | about $0.30 / $2.50 (third-party listing; confirm on Vertex pricing) |
| GCP (Vertex, global endpoint) | `claude-haiku-4-5` | Claude | $1.00 / $5.00 |
| GCP (Vertex MaaS, us-east5) | `meta/llama-4-maverick-17b-128e-instruct-maas` | Llama | $0.35 / $1.15 |
| Azure | `gpt-5.4-mini` (Global Standard) | GPT | $0.75 / $4.50 |
| Azure (Foundry) | Llama 4 Maverick 17B, Mistral Small | Llama, Mistral | not shown on Azure pricing page; confirm in calculator |
