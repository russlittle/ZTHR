# Housekeeping blocks

Known-good code for the parts almost every app needs and most apps get wrong, so the factory starts from them and
the AI designs only what is different. Each block is plain TypeScript with no dependencies, takes its clock and its
randomness as arguments so every behaviour is testable, and ships with its tests.

<<<<<<< HEAD
<!-- fact:blocks.count -->318<!-- /fact --> blocks, <!-- fact:blocks.tests -->8786<!-- /fact --> tests between them:
<!-- fact:blocks.count -->318<!-- /fact --> blocks, <!-- fact:blocks.tests -->8786<!-- /fact --> tests between them:
=======
<!-- fact:blocks.count -->318<!-- /fact --> blocks, <!-- fact:blocks.tests -->8786<!-- /fact --> tests between them:
<!-- fact:blocks.count -->318<!-- /fact --> blocks, <!-- fact:blocks.tests -->8786<!-- /fact --> tests between them:
>>>>>>> origin/cpl-web

<!-- gen:blocks-here -->
| Block | What it holds | Tests |
| --- | --- | --- |
| [resilience](resilience/index.ts) | Timeouts with abort, bounded full-jitter retries, and a circuit breaker that half-opens on its own | 4 |
| [idempotency](idempotency/index.ts) | One result per idempotency key: repeats replay it, different content is refused, concurrent repeats wait | 4 |
| [money](money/index.ts) | Whole minor units per currency, half-even rounding, and splits that always add back to the total | 4 |
| [conflicts](conflicts/index.ts) | Versioned saves with a three-way merge of fields that do not clash, and the exact fields that do | 5 |
| [paging](paging/index.ts) | Stable keyset paging with opaque cursors, and only declared sorts and filters | 6 |
| [retention](retention/index.ts) | Trash with dependents, restore of all of it, and a retention sweep plan with reasons | 3 |
| [watchdog](watchdog/index.ts) | Missed, overlong, failed and overlapping scheduled runs, and a lease so one copy runs at a time | 3 |
| [expiry](expiry/index.ts) | Everything with an expiry date, and the alert each needs today | 2 |
| [tree](tree/index.ts) | Folders and files with stable ids, where a change re-tags every ancestor and keeps folder sizes, so sync skips unchanged subtrees | 50 |
| [objects](objects/index.ts) | Bytes streamed once with checksums computed on the way, byte ranges, and parts joined in the store; memory and disk stores | 8 |
| [uploads](uploads/index.ts) | Resumable chunked uploads: any order, repeats replace, quota checked up front, joined in a tree of compose calls, idle sessions swept | 10 |
| [leases](leases/index.ts) | Exclusive holds with owners, tokens and time limits that end on their own, covering everything below a folder when deep | 6 |
| [grants](grants/index.ts) | Permissions to people, groups and links, never more than the giver has; link passwords hashed and throttled; expiries | 35 |
| [devices](devices/index.ts) | A browser sign-in flow that hands a new app its own hashed password once; revoke one device, or wipe it remotely | 18 |
| [dav](dav/index.ts) | The DAV core: a namespace-aware XML reader that refuses DTDs, the multistatus writer, and the WebDAV headers | 41 |
| [oracle](oracle/index.ts) | Differential checks: the same requests to the reference and the candidate, answers normalised and compared, or recorded once | 17 |
| [ratelimit](ratelimit/index.ts) | Token buckets per key that say how long to wait, and failure counts that slow only mistakes, with bounded memory | 13 |
| [uploadsafe](uploadsafe/index.ts) | Names a client could not hold refused before any bytes are kept, size limits, the real type read from the first bytes, and signs of student details in text counted, never quoted | 18 |
| [validate](validate/index.ts) | One schema per input and one error format: every problem at once, each with its path and a message, as problem details for APIs and field errors for forms | 26 |
| [config](config/index.ts) | Typed settings and secrets by name, refusing to start when one is missing or unsafe, an inventory that never shows a value, rotation dates and drift | 22 |
| [observe](observe/index.ts) | Structured logs redacted where written, errors grouped by kind and place, metrics with percentiles, and traces carried through async work | 32 |
| [health](health/index.ts) | Readiness with deadlines, the running version, graceful drain on shutdown, maintenance windows, the environment badge and the status model | 5 |
| [jobs](jobs/index.ts) | A queue with jittered retries, dead letters and replay, keyed jobs, long tasks with progress and cancel, checkpointed backfills with a dry run, and cron | 24 |
| [audit](audit/index.ts) | A hash-chained audit log of changes and sensitive reads, verifiable end to end and against a published head, with a conditional append so instances sharing a store cannot fork the chain | 16 |
| [crypto](crypto/index.ts) | Envelope encryption bound to its record with a rotating key ring, purpose-bound expiring signed tokens, constant-time comparison and random ids | 10 |
| [rbac](rbac/index.ts) | Roles and grants declared once, narrowed by record rules, refusals that win, and the same evaluator explaining every decision and filtering lists | 15 |
| [secheaders](secheaders/index.ts) | Strict browser headers with script nonces and features off by default, session cookie attributes, and cross-site request checks | 12 |
| [apikeys](apikeys/index.ts) | Scoped API keys shown once and kept as hashes, found by prefix, rotated with an overlap, expired and revoked | 12 |
| [accounts](accounts/index.ts) | Sign-up with confirmation, sign-in, single-use password resets, organisations and invitations, a role switcher, deactivation and offboarding, and time-boxed act-as and break-glass that are recorded and announced | 104 |
| [sessions](sessions/index.ts) | Sessions with idle and absolute limits and a warning before expiry, ending all sessions, TOTP enrolment and checking (RFC 6238, no replay) and single-use recovery codes | 22 |
| [oidc](oidc/index.ts) | OpenID Connect sign-in: state, nonce and PKCE, a JWKS cache, and ID token checks (RS256/ES256 only; issuer, audience, expiry, nonce) | 17 |
| [webhooks](webhooks/index.ts) | Inbound webhooks believed only when signed, recent and not seen before; outbound delivery signed, retried with backoff, parked with the last answer, replayable, with failing endpoints paused | 32 |
| [flags](flags/index.ts) | Feature flags for people, groups, attributes and stable percentage rollouts, a kill switch, an explanation for every answer, and a list of flags past their removal date | 4 |
| [cache](cache/index.ts) | Read-through cache with one load per key under load, stale-while-refresh, tags, least-recently-used eviction and hit rates; failures are not cached | 4 |
| [consent](consent/index.ts) | Terms and consent by version: agreement recorded with when and how, withdrawal as a new record, required re-agreement when a new version needs it | 3 |
| [refdata](refdata/index.ts) | Versioned code lists with effective and retirement dates, labels as of a day, replacements, and checks that refuse a version which would orphan stored values | 3 |
| [notify](notify/index.ts) | Notifications by template (escaped, nothing missing), per-category channel choices, quiet hours in the person's zone, digests, bounce suppression, one-click unsubscribe (RFC 8058), reminders that stop when done, and receipts | 11 |
| [comments](comments/index.ts) | Threads and replies on any record, @mentions of people who can see it, edits with history, deletion markers, reactions, resolving and unread counts, shown escaped | 6 |
| [history](history/index.ts) | Field-level change history for any record: rebuild any version, compare two, undo as a new change that refuses to overwrite newer edits, and restore | 4 |
| [workflow](workflow/index.ts) | Declared state machines checked so no record can be stranded, guards that explain, approvals by distinct people who did not ask, reasons for rejection, deadlines that escalate, and a trail | 3 |
| [events](events/index.ts) | A CloudEvents 1.0 catalogue that refuses undeclared events or missing fields, a hub with replay for reconnecting clients, server-sent events, and presence | 6 |
| [slo](slo/index.ts) | Objectives, error budgets and multi-window burn-rate alerts; incidents with timelines and public notes; postmortems that need a cause, impact and owned actions | 5 |
| [costmeter](costmeter/index.ts) | Usage priced from a rate card and attributed to feature and tenant, free units, budgets that warn and can stop spending, and a month-end forecast | 6 |
| [tabular](tabular/index.ts) | CSV to RFC 4180 with formula defusing, column mapping suggestions, imports that quarantine bad rows with reasons, rule-based dedupe and merge, and export to CSV, JSON lines and .xlsx | 34 |
| [reports](reports/index.ts) | Grouped reports with count, sum, average, min, max and distinct, filters, totals, small-group suppression, pivots, parameterised templates and scheduled delivery with a log | 8 |
| [search](search/index.ts) | BM25 full-text search with field weights, accent folding and stemming, prefix while typing, phrases, facets and filters, escaped snippets, and a visibility check on every hit | 33 |
| [i18n](i18n/index.ts) | Message catalogues with each language's plural rules, fallback chains with a missing report, Accept-Language negotiation, text direction, Intl formatting, and a completeness check | 21 |
| [time](time/index.ts) | Wall time to instant across daylight-saving changes, RRULE recurrence in wall time (daily, weekly, monthly by day or weekday, yearly, until, count, exceptions), and working days | 31 |
| [booking](booking/index.ts) | Free time inside each person's local hours, find-a-time across zones ranked for everyone's day, and holds and bookings that cannot double-book, with buffers and expiry | 9 |
| [contact](contact/index.ts) | Names kept as written with a name to use and a sort key, addresses formatted and postcodes checked by country, and phone numbers normalised to E.164 | 20 |
| [analytics](analytics/index.ts) | Consent-gated product analytics with pseudonymous ids and allow-listed properties, forgetting, ordered funnels within a time limit, common journeys, and small-count suppression | 5 |
| [payments](payments/index.ts) | Payments behind a provider interface with a tested twin (declines, confirmation, idempotency, partial refunds), integer money, and billing: trials, renewals, prorated plan changes, retries and cancel at period end | 11 |
| [pdf](pdf/index.ts) | PDF 1.7 written directly: headings, wrapped paragraphs, tables with repeated headers, page numbers, escaped WinAnsi text and a correct cross-reference table (checked with qpdf) | 33 |
| [docparse](docparse/index.ts) | Text from .docx (headings, lists) and cells from .xlsx (shared and inline strings), read through a zip reader that refuses bombs, unsafe paths and damaged archives | 41 |
| [imagemeta](imagemeta/index.ts) | Image kind from the bytes, size for PNG, JPEG, GIF and WebP, EXIF orientation, refusal of decompression bombs, and stripping of EXIF, GPS and comments with the colour profile kept | 32 |
| [geo](geo/index.ts) | Great-circle distance, bounding boxes across the antimeridian, nearest places, service areas with holes, geohash, and coarsening a position to an area | 2 |
| [sitemap](sitemap/index.ts) | Head tags for public pages (canonical, Open Graph, Twitter, JSON-LD) escaped, a check for missing, long and duplicate titles, sitemaps with an index past 50,000 URLs, and robots.txt | 15 |
| [apiver](apiver/index.ts) | Date-based API versions with per-change transforms back to a pinned version, Deprecation and Sunset headers, refusal after sunset, and a list of callers still on old versions | 4 |
| [drafts](drafts/index.ts) | Autosaved drafts per person and record, spaced snapshots to restore, a conflict report when the record changed since, a list to pick up from, and sweeping | 5 |
| [palette](palette/index.ts) | A command palette with fuzzy matching, keywords, permission filtering, recent commands first, shortcut conflict detection and a shortcuts sheet | 6 |
| [testdata](testdata/index.ts) | Seeded, repeatable fake data in ranges reserved for fiction (example domains, 555-01xx numbers, published test cards), factories with overrides, and a guard against real-looking values | 15 |
| [privacy](privacy/index.ts) | A registry of personal-data sources; one-archive exports with a manifest and readable summary; erasure that reports removed, kept and why, and is complete only when every source succeeded | 3 |
| [surfaces](surfaces/index.ts) | A registry of every screen with its purpose, audience, help and words for loading, empty and error states, checked; contextual help, what's new once per person, a first-run checklist, and friendly error pages | 6 |
| [upkeep](upkeep/index.ts) | Dependency verdicts from advisories and current versions, expiry warnings for certificates, domains, tokens and keys, and SARIF findings with stable fingerprints, triaged into new, open, accepted and fixed | 26 |
| [backups](backups/index.ts) | Backups with per-collection row counts and order-free hashes, restore drills into scratch timed against a target, and grandfather-father-son retention that says why each backup is kept | 4 |
| [loadsoak](loadsoak/index.ts) | Open-model load runs at a fixed arrival rate with percentile and error-rate limits, and soak verdicts that find a steady climb by fitting a line, ignoring noise | 7 |
| [datagate](datagate/index.ts) | A classified inventory of every field with findings for gaps, a gate that allows, masks or denies each field per destination with the deciding rule, and evidence of every decision | 6 |
| [pipeline](pipeline/index.ts) | The delivery pipeline as stages and events: where each change is, what it waits for, what is stuck, and lead time, deployment frequency, change failure rate and time to restore | 3 |
| [sync](sync/index.ts) | One sync engine for outside systems: paged pulls with a cursor kept only after a page applies, pushes by external id, echo recognition, conflicts settled by a rule and reported, and twins for testing | 5 |
| [feedback](feedback/index.ts) | Problem reports in the person's words with redacted context, grouping of similar reports, a triage board ordered by overdue and severity, and defects with evidence and a failing test skeleton | 28 |
| [cmi5](cmi5/index.ts) | cmi5 training modules: launch URLs, the defined xAPI statements with cmi5 context, the session rules, mastery scores and moveOn | 5 |
| [pwa](pwa/index.ts) | A checked web app manifest, a service worker built from a caching plan with an offline page, and an offline queue that replays in order and sets aside what the server refuses | 6 |
| [ux](ux/index.ts) | Snooze to times people mean, previewed bulk edits, signed shared views, learned defaults, magic paste, honest progress, reading comfort CSS, why am I seeing this, and is it me or is it down | 23 |
| [migrations](migrations/index.ts) | Ordered, checksummed data migrations applied once each under a lock, with verify steps, dry runs, and refusal when an applied migration was edited, removed or arrives out of order | 7 |
| [mcp](mcp/index.ts) | Agent tools over the Model Context Protocol: a JSON-RPC 2.0 handler with initialize, tools/list and tools/call, schema-checked arguments, per-person permissions, read-only hints and a call log | 22 |
| [query](query/index.ts) | A read-only query console: a small query language parsed and checked against declared collections, capped results, masked sensitive fields, no filtering on hidden values, and a log of every query | 22 |
| [uat](uat/index.ts) | Test-environment overrides of flags, clock and role for one tester, time-limited with a reason, shown on a banner, recorded, and refused in production | 5 |
| [importer](importer/index.ts) | One way in for data from anywhere: uploaded bytes or pasted text recognised as CSV/TSV, .xlsx, .docx, JSON, JSON lines, vCard, iCalendar or a pasted table or address list, decoded from UTF-8 or UTF-16, held to size and row limits, matched to fields, with every bad row quarantined by where it was and why | 35 |
| [ask](ask/index.ts) | Plain-language questions over a declared dataset: a model's proposed report is checked against the fields, measures and filters the person may see, small groups are suppressed, and the answer comes with its records, a plain-English description of what was computed, and the report itself | 33 |
| [etl](etl/index.ts) | Declared extract-transform-load pipelines with per-step page checkpoints that resume, idempotent loads by id, capped row-level error capture, dry runs, per-run lineage with an every-row-accounted check, a cron schedule and a watch for stale, failed or drifting runs | 25 |
| [console](console/index.ts) | The model behind the admin console, housekeeping console and feature explorer: sections of items with status, reason, path and permission built from the app's registries, filtered by permission with a summary line, plus a feature explorer that joins and searches features, screens, flags, journeys and evidence | 29 |
| [factoryreports](factoryreports/index.ts) | Feature reports, operations reports and the improvement brief as documents with tables and evidenced findings, rendered to Markdown and delivered on a schedule, with the brief ranking what to change next by weighted evidence and saying why | 34 |
| [walkthrough](walkthrough/index.ts) | A guided, ordered walk through a feature's journey steps showing each claim, its evidence and whether that evidence is current, with step-by-step sign-off refused on stale, failed, missing or untraceable evidence and voided when covered code changes | 5 |
| [speech](speech/index.ts) | Speech transcripts turned into palette commands with spoken confirmation for destructive ones, dictation with spoken punctuation and corrections, and numbers and dates spoken in words, with a feature-detected Web Speech adapter | 43 |
| [router](router/index.ts) | Chooses the cheapest model proven good enough for each kind of task: a dated price table, per-request cost with long-context and regional rates, pass rates per model per task kind trusted on a Wilson lower bound, exploration of cheaper models, escalation through tiers, judges from another family, and a daily budget | 17 |
| [node-registry](node-registry/index.ts) | Node and credential types for workflow engines: parameter schemas checked, defaults filled, credentials redacted and authenticated, versions migrated | 14 |
| [execution-log](execution-log/index.ts) | Workflow runs and steps recorded with secrets redacted as written, size caps, a readable prune plan, pinned runs and replay from any step | 15 |
| [trigger-polling](trigger-polling/index.ts) | Poll and webhook triggers on the job queue: deduplicated polls, test polls and test listening, and an overview of every trigger | 17 |
| [storage-policies](storage-policies/index.ts) | Bucket policies with a decision engine, cleaned paths, sniffed content, signed URLs, and image transforms in one canonical form with size caps | 15 |
| [webrtc-signaling](webrtc-signaling/index.ts) | SDP read and written (RFC 8866), ICE candidates (RFC 8839), TURN credentials, signed room tokens and a signalling hub | 25 |
| [call-rooms](call-rooms/index.ts) | Call rooms with roles, signed join tokens, limits and recording plans | 18 |
| [icalendar](icalendar/index.ts) | iCalendar (RFC 5545): folded content lines, events, recurrence expanded to the RFC's own examples, time zones read and written, and alarms | 25 |
| [caldav](caldav/index.ts) | A CalDAV store: put, get, delete, calendar queries, free-busy, sync tokens and the scheduling inbox and outbox | 19 |
| [rest-filter-syntax](rest-filter-syntax/index.ts) | PostgREST, Strapi and Directus filter syntaxes read into one filter tree, with range headers, an evaluator and a canonical form | 18 |
| [view-engine](view-engine/index.ts) | Saved views shared and defaulted, compiled and run without ever widening access, exported and fingerprinted | 15 |
| [dashboards](dashboards/index.ts) | Dashboards: panels, time ranges, variables, grid layout, shares and public links kept as hashes, and provisioning from files | 18 |
| [dns-wire](dns-wire/index.ts) | DNS messages (RFC 1035) with name compression safe from pointer loops, EDNS(0), zone files read and written, and serial arithmetic | 19 |
| [geoip](geoip/index.ts) | MaxMind database reader, most-specific CIDR tables, special ranges, address truncation, and locations never finer than allowed | 18 |
| [text-diff](text-diff/index.ts) | Myers diff of lines, words or characters, unified patches identical to GNU diff, applied with offsets and reversed, and moved blocks | 16 |
| [oidc-provider](oidc-provider/index.ts) | An OpenID Provider: discovery, rotating keys, the code flow with PKCE, ID tokens, UserInfo, pairwise subjects, revocation and logout | 27 |
| [alert-rules](alert-rules/index.ts) | Alert rules that go pending, firing and resolved, with matchers, fingerprints, silences, grouping, routing and inhibition, as Alertmanager does | 20 |
| [cors-cookies](cors-cookies/index.ts) | CORS decisions by the Fetch standard, and cookies by RFC 6265bis: parsed, written, and kept in a jar with SameSite, domain and path rules | 24 |
| [sun-calc](sun-calc/index.ts) | Sun and moon positions, sunrise and sunset including polar day and night, and moon phases, after Meeus | 17 |
| [prometheus-text](prometheus-text/index.ts) | Prometheus and OpenMetrics text exposition, a registry with a cardinality cap, and a parser safe on hostile input | 16 |
| [svg-writer](svg-writer/index.ts) | A safe SVG writer: everything escaped, accessible titles, shapes and paths built and parsed, and text widths estimated | 18 |
| [chart-spec](chart-spec/index.ts) | Declarative charts drawn to SVG with nice ticks and scales, a colour-blind-safe palette checked for contrast, and alt text | 17 |
| [iam-policy](iam-policy/index.ts) | Policy evaluation as AWS IAM does it: explicit deny wins, wildcards, conditions and IP ranges, and policies validated | 40 |
| [identity-brokering](identity-brokering/index.ts) | Sign-in through other identity providers, with account linking that refuses pre-hijack and issuer mix-up, role mapping and unlinking | 16 |
| [columnar-agg](columnar-agg/index.ts) | A small column store: filters, group-by, approximate distinct counts and time rollups corrected for late data | 16 |
| [access-policy](access-policy/index.ts) | Forward-auth rules: paths normalised and double encoding refused, hosts and address ranges, a guard on slow patterns, and every decision explained | 52 |
| [email-threading](email-threading/index.ts) | Mail threads by the JWZ method, base subjects (RFC 5256), encoded words (RFC 2047), auto-reply rules (RFC 3834) and reply headers | 17 |
| [login-flows](login-flows/index.ts) | Declared login flows with step-up, required actions, brute-force lockout, and failures that never say whether an account exists | 17 |
| [stats-basic](stats-basic/index.ts) | Descriptive statistics and quantiles, common distributions, t and chi-square tests, confidence intervals, effect sizes and power | 20 |
| [cert-store](cert-store/index.ts) | Certificates read with a strict DER reader, chains built and checked, host names matched (RFC 9525), and expiry alerts | 75 |
| [subscriber-lists](subscriber-lists/index.ts) | Mailing lists with double opt-in, one-click unsubscribe (RFC 8058), preferences, suppression kept as keyed hashes, consent evidence and CSV | 22 |
| [webhook-catalog](webhook-catalog/index.ts) | Outgoing webhook events declared once: schemas checked, sample payloads, and a delivery log per subscriber | 17 |
| [template-engine](template-engine/index.ts) | A logic-light template language: escaped by default, filters, includes and a step limit so no template can run away | 18 |
| [tenant-model](tenant-model/index.ts) | Tenant isolation: a store scoped to the tenant, keys per tenant, quotas and fair shares, and permissions through roles | 16 |
| [smtp-protocol](smtp-protocol/index.ts) | SMTP and ESMTP client and server state machines: STARTTLS, AUTH, pipelining and reply parsing | 27 |
| [mail-queue](mail-queue/index.ts) | Outbound mail decisions: the retry curve, state per receiving domain, and sender warm-up | 17 |
| [api-client](api-client/index.ts) | Calls to outside APIs only to allowed hosts, with rate limits honoured, paging, and a circuit breaker | 19 |
| [html-sanitize](html-sanitize/index.ts) | Allow-list HTML cleaning in three strengths, for comments, posts and rich pages | 15 |
| [zip-write](zip-write/index.ts) | ZIP (with ZIP64) and tar written as streams, and read back, checked against Python's zipfile and GNU tar | 20 |
| [jwt](jwt/index.ts) | JSON Web Signatures signed and verified, claims checked, key sets rotated and revoked, JWKS and thumbprints (RFC 7515, 7638, 8037) | 19 |
| [ldap](ldap/index.ts) | LDAP names and filters (RFC 4514, 4515), a directory with scoped and paged search, safe binds, nested groups mapped to roles, and user sync | 19 |
| [webpush](webpush/index.ts) | Web Push: VAPID, payloads encrypted to RFC 8291 byte for byte, requests checked, and subscriptions kept sealed and pruned on 404 and 410 | 18 |
| [credential-vault](credential-vault/index.ts) | Stored credentials sealed to their owner, shared by level with expiry, sent only to their own hosts, refreshed one at a time and rotated | 44 |
| [workflow-graph](workflow-graph/index.ts) | Workflow graphs with branches, merges, loops, waits and per-item retries, validated, and run step by step as plain JSON on the job queue | 19 |
| [timeseries](timeseries/index.ts) | Time series downsampled and rolled up so rollups of rollups agree, counter rates across resets, gaps found and filled, tiered retention | 15 |
| [json-patch](json-patch/index.ts) | JSON Pointer, JSON Patch and Merge Patch (RFC 6901, 6902, 7396) applied atomically, diffed, inverted and merged three ways | 18 |
| [websocket-frames](websocket-frames/index.ts) | WebSocket (RFC 6455): the handshake, frames with masking and length rules, close codes, ping and pong, and backpressure | 24 |
| [ws-rpc](ws-rpc/index.ts) | Requests and subscriptions over WebSocket: sign-in first, allowed topics, signed resume tokens with replay, and slow clients closed | 16 |
| [magic-links](magic-links/index.ts) | Sign-in links and codes by email, stored as keyed hashes, bound to the device, safe from mail scanners, and throttled | 19 |
| [token-service](token-service/index.ts) | Access and refresh tokens: RFC 9068 access tokens, rotating refresh with reuse detection, introspection, revocation, exchange and binding | 49 |
| [webauthn](webauthn/index.ts) | Passkeys: registration and sign-in with COSE keys, authenticator data, counters and backup flags, and none, packed and U2F attestation | 56 |
| [document-templates](document-templates/index.ts) | Document templates merged strictly with roles and repeaters, frozen by content hash, and a stamped PDF footer | 18 |
| [mime](mime/index.ts) | Mail messages read and built (RFC 5322, 2045, 2047, 2231): folding, encoded words, quoted-printable and attachments | 23 |
| [pdf-parse](pdf-parse/index.ts) | PDF read with both kinds of cross-reference, object streams and repair, text extracted, and pages split, merged and rotated | 25 |
| [asn1-der](asn1-der/index.ts) | A strict DER reader and canonical writer, with X.509 certificates and certificate requests | 53 |
| [email-html](email-html/index.ts) | HTML for email: allow-list cleaning, CSS inlined by real specificity, tracked links, a plain-text part and a client-support report | 21 |
| [password-policy](password-policy/index.ts) | Password rules after NIST 800-63B: strength by guess count, breached-password checks by k-anonymity, and reuse history | 16 |
| [argon2id](argon2id/index.ts) | Argon2id, Argon2i and Argon2d (RFC 9106) and BLAKE2b (RFC 7693) in plain TypeScript, with every RFC vector | 17 |
| [password-hash](password-hash/index.ts) | Password hashing over Argon2id, scrypt and PBKDF2 with a rotating pepper, rehash on sign-in, and equal timing for unknown users | 16 |
| [xml-dsig](xml-dsig/index.ts) | XML signatures: exclusive canonicalisation, signing and verifying, with signature wrapping refused | 50 |
| [saml](saml/index.ts) | A SAML 2.0 service provider: signed requests, strict response checks, replay refused, and metadata written and read | 54 |
| [client-registry](client-registry/index.ts) | OAuth clients registered (RFC 7591, 7592), secrets rotated with an overlap, redirect addresses matched exactly, and scopes filtered | 16 |
| [oauth2-server](oauth2-server/index.ts) | An OAuth 2.1 authorisation server: PKCE, the device flow, rotating refresh tokens with reuse detection, introspection and revocation | 62 |
| [thumbnails](thumbnails/index.ts) | Images resized five ways with orientation applied, crop and fit planned, derivatives keyed for the cache, and PNG built in | 18 |
| [markdown](markdown/index.ts) | CommonMark and GitHub-flavoured Markdown read to a tree and written to safe HTML, with heading ids and front matter | 11 |
| [custom-fields](custom-fields/index.ts) | Custom fields people add to records: typed, stored, indexed, redacted and kept unique where asked | 15 |
| [toc-outline](toc-outline/index.ts) | Tables of contents and outlines with stable anchors, section ranges, word counts, reading time and excerpts | 14 |
| [scim](scim/index.ts) | A SCIM 2.0 server (RFC 7643, 7644): filters, patch operations, ETags, bulk requests and discovery | 19 |
| [snapshot-restore](snapshot-restore/index.ts) | Snapshots hashed and compared, and a restore planned, confirmed by code, applied and verified | 13 |
| [expression-engine](expression-engine/index.ts) | A sandboxed expression language for templates and workflows, with allowed methods only and limits on steps, size and memory | 24 |
| [json-schema](json-schema/index.ts) | JSON Schema 2020-12: validation with references and error paths, schemas inferred from samples, examples generated, and breaking changes found | 29 |
| [wiki-pages](wiki-pages/index.ts) | Wiki pages in a tree with revisions, templates, inherited permissions, edit locks and backlinks | 24 |
| [multipart-parse](multipart-parse/index.ts) | Form uploads (RFC 7578) parsed as they stream, with limits enforced as bytes arrive, real types checked and file names made safe | 24 |
| [llm-provider](llm-provider/index.ts) | One request shape over model vendors: streaming, tool calls, structured output with repair, retries and fallbacks, a twin, and cost records | 30 |
| [agent-loop](agent-loop/index.ts) | A bounded agent loop: budgets for steps, tools, cost, tokens and time, repeats caught, tools checked, approvals that suspend and resume, and a trace | 22 |
| [jsonpath](jsonpath/index.ts) | JSONPath (RFC 9535) with slices, filters and typed functions, normalised paths and limits, and a jq-like transform | 17 |
| [entity-registry](entity-registry/index.ts) | A registry of devices, entities and areas as Home Assistant keeps it: devices merged by identifiers, renames that keep old ids, and areas without loops | 16 |
| [automation-engine](automation-engine/index.ts) | Automations: triggers, conditions and actions with single, restart, queued and parallel modes, a safe template language, and traces | 27 |
| [plugin-manifest](plugin-manifest/index.ts) | Plugin manifests checked all at once, permissions reviewed, packages signed with Ed25519 against scoped trust, and install plans in dependency order | 24 |
| [relations](relations/index.ts) | Relations between records: belongs-to, one-to-one, ordered many-to-many and soft links, with delete plans and orphan repair | 18 |
| [media-assets](media-assets/index.ts) | A media library: real types sniffed, dangerous SVG refused, usage tracked, alt text reported, derivatives and srcset planned | 25 |
| [i18n-content](i18n-content/index.ts) | Content in many languages: variants that know when they are stale, review, machine translation with placeholders kept, and alternates | 18 |
| [avatars](avatars/index.ts) | Avatars: Gravatar hashes, identicons and initials on a palette checked for contrast, sizes and srcset | 16 |
| [emoji](emoji/index.ts) | Emoji found whole across joiners and skin tones, shortcodes, a custom set, safe HTML and reactions | 22 |
| [content-versions](content-versions/index.ts) | Content revisions with conflict detection, publish, schedule and roll back, field and text diffs, and signed preview links | 25 |
| [hooks](hooks/index.ts) | Actions and filters as WordPress has them: priorities, run-once, owners, a declared catalogue, deprecations forwarded, and async forms | 20 |
| [spam-heuristics](spam-heuristics/index.ts) | Spam scored by rules: honeypots, fill time, links, text shape, email, rate and duplicates, with reputation and an explanation | 19 |
| [feed-write](feed-write/index.ts) | RSS 2.0, Atom 1.0 and JSON Feed 1.1 written with podcast and media tags, every problem reported first, and conditional GET | 19 |
| [theme-resolver](theme-resolver/index.ts) | Themes: the template hierarchy, child themes with site edits on top, merged theme settings, hashed asset URLs with integrity | 20 |
| [webmention](webmention/index.ts) | Webmention sent and received with the source verified, private hosts refused, microformats read, and replies, likes and reposts sorted | 18 |
| [redirects](redirects/index.ts) | Redirect rules, exact, glob and pattern, safe from open redirects and slow patterns, with loops and chains found and flattened, and CSV | 20 |
| [signing-keys](signing-keys/index.ts) | Signing keys from pending to revoked with usage limits, rotation, JWKS and a revocation list; what a compromised key signed is voided, and algorithm confusion refused | 16 |
| [bounce-classify](bounce-classify/index.ts) | Bounces (RFC 3464), complaints and auto-replies read and classified, soft bounces tracked, and suppression fed to notifications | 17 |
| [realm-model](realm-model/index.ts) | Identity realms: roles that compose without cycles, a group tree, declared user attributes, password policy and lockout | 16 |
| [signature-capture](signature-capture/index.ts) | Signatures drawn, typed or uploaded, with the signer's statement of intent, device evidence and a seal | 16 |
| [unicode-text](unicode-text/index.ts) | Unicode text handled right: normalised, folded, split into graphemes, truncated safely, collated, and look-alike names caught (UTS #39) | 14 |
| [fuzzy-match](fuzzy-match/index.ts) | Fuzzy matching: edit distances, Jaro-Winkler, a trigram index as pg_trgm has it, Soundex and Metaphone, and suggestions | 16 |
| [doc-classify](doc-classify/index.ts) | Documents classified by rules or learned from examples, with slow patterns refused, and stored by path templates | 16 |
| [consume-inbox](consume-inbox/index.ts) | A document inbox: folders and mail polled, content sniffed, pages split by separator or barcode, and work queued | 16 |
| [email-address](email-address/index.ts) | Email addresses read as RFC 5322 has them, international domains in Punycode (RFC 3492), canonical forms and role addresses | 15 |
| [dkim-sign](dkim-sign/index.ts) | DKIM (RFC 6376): canonicalised, signed and verified, key records and selectors, alignment, and a rotation plan | 20 |
| [trusted-timestamp](trusted-timestamp/index.ts) | Trusted timestamps (RFC 3161) asked for, issued and verified, and Merkle trees with proofs (RFC 6962), checked against OpenSSL | 18 |
| [document-seal](document-seal/index.ts) | Documents sealed and verified, with a certificate of the signing as text, HTML or a PDF, and links by seal id | 16 |
| [mqtt](mqtt/index.ts) | MQTT 3.1.1 and 5: packets encoded and decoded, topics matched, shared subscriptions, retained messages, and QoS 1 and 2 sessions | 22 |
| [mdns-ssdp](mdns-ssdp/index.ts) | Local discovery: mDNS and DNS-SD announced, browsed and resolved with caches, and SSDP searches with the device's address checked | 28 |
| [state-store](state-store/index.ts) | Entity states with attributes and change times, change events published, history compacted, and statistics that survive meter resets | 22 |
| [status-pages](status-pages/index.ts) | Status pages: components from monitors, uptime bars, incident feeds in Atom and JSON, subscribers with signed links, and a badge | 18 |
| [push-monitors](push-monitors/index.ts) | Heartbeat monitors: cron schedules and next runs, late, down and overlong runs found, alerts tracked, and signed ping links | 15 |
| [assignment-rules](assignment-rules/index.ts) | Work assigned round-robin, least-loaded, by skill or by weight, within shifts and capacity, with fair shares and overrides | 14 |
| [ua-parse](ua-parse/index.ts) | User agents and client hints read by a versioned rule table, bots detected, with input capped | 16 |
| [sketches](sketches/index.ts) | Probabilistic summaries: HyperLogLog, t-digest, count-min and Bloom filters, serialised and checked | 21 |
| [pdf-sign](pdf-sign/index.ts) | PDF signing to PAdES-B-B with CMS SignedData and incremental updates, verified by OpenSSL, qpdf and pdfsig | 38 |
| [pdf-forms](pdf-forms/index.ts) | PDF forms read, filled, flattened and added, with required fields checked | 30 |
| [esign-envelope](esign-envelope/index.ts) | Signing envelopes: routing order, field checks, signed links, access codes with lockout, reminders, a hash-chained trail and a sealed certificate | 20 |
| [entitlements](entitlements/index.ts) | Plans and entitlements: features resolved, usage metered once per event, overage, trials and safe downgrades | 19 |
| [vault-model](vault-model/index.ts) | A password vault as Bitwarden keeps one: cipher strings, the key hierarchy, items, folders, organisations with key rotation, Send and emergency access | 25 |
| [secret-sharing](secret-sharing/index.ts) | Shamir secret sharing over GF(256) with checksummed shares and a commitment that names a bad share | 15 |
| [password-generator](password-generator/index.ts) | Passwords, passphrases, PINs and usernames generated without bias, with exact strength and site rules | 16 |
| [sequences](sequences/index.ts) | Outreach sequences: email, task and call steps with waits and send windows, a daily cap, and stops on reply, unsubscribe or bounce | 19 |
| [cohorts](cohorts/index.ts) | Cohort analysis: retention by period, growth accounting, churn and Kaplan-Meier survival, with small cells suppressed | 17 |
| [segments](segments/index.ts) | Audience segments as rule trees with references, previewed with counts, refreshed as snapshots, and exported safely with an audit log | 16 |
| [slugs](slugs/index.ts) | Slugs made by transliteration, kept unique, and remembered across renames so old addresses redirect | 14 |
| [permalinks](permalinks/index.ts) | Route patterns that match and build addresses, canonical URLs, paging links and one trailing-slash rule | 14 |
| [options-store](options-store/index.ts) | Typed site settings by scope: autoloaded, versioned, announced on change, and snapshotted | 14 |
| [menus](menus/index.ts) | Menus as trees with conditions and permissions, language, safe links, the active trail and breadcrumbs | 13 |
| [shortcodes](shortcodes/index.ts) | Shortcodes from an allow-list parsed and expanded with limits and escaping | 13 |
| [semver](semver/index.ts) | Semantic versions: strict parsing, npm ranges, a solver that explains conflicts, and calendar versions | 14 |
| [reading-time](reading-time/index.ts) | Reading and listening time across scripts and images, and excerpts cut at sentence, word or grapheme boundaries | 13 |
| [openapi](openapi/index.ts) | OpenAPI 3.1 built from routes and checked, breaking changes found, contract tests generated and responses verified | 15 |
| [crud-from-schema](crud-from-schema/index.ts) | Create, read, update and delete routes from one entity declaration, with validation, filters, paging, relations and field permissions | 14 |
| [html-parse](html-parse/index.ts) | A tolerant HTML reader with limits, CSS selectors, serialising, diffing and entities | 17 |
| [link-preview](link-preview/index.ts) | Link previews fetched safely (private addresses, DNS pinning, every redirect checked), cards read and oEmbed | 15 |
| [accessibility-checks](accessibility-checks/index.ts) | WCAG checks on HTML: contrast, accessible names, focus order and a report | 16 |
| [block-markup](block-markup/index.ts) | Block editor markup as Gutenberg has it: parsed and written, validated by a registry, plain text and a walker | 15 |
| [delta-sync](delta-sync/index.ts) | File sync by rolling checksums as rsync does it, three-way comparison with conflicts named, and ignore rules | 20 |
| [http-cache](http-cache/index.ts) | HTTP caching: dates, ETags, preconditions, Cache-Control and freshness, Vary, ranges and multipart byte ranges | 23 |
| [pricing](pricing/index.ts) | Prices with tiers, customer groups and dates, promotions that stack or exclude, coupons with limits, and every price explained | 15 |
| [ocr-plan](ocr-plan/index.ts) | OCR behind one interface with a twin: hOCR and ALTO read safely, confidence judged, retries, and the plan for a searchable PDF layer | 17 |
| [web-analytics](web-analytics/index.ts) | Privacy-first web analytics: visitor hashes salted daily, sessions, referrers and campaigns, bots and opt-outs filtered, goals and stats | 15 |
| [imap-protocol](imap-protocol/index.ts) | IMAP: responses with literals, fetch and body structure, sequence sets, modified UTF-7, safe commands, search, IDLE and a resync plan | 17 |
| [embed-protocol](embed-protocol/index.ts) | Embedding in other sites: allowed origins, snippets, a sequenced postMessage handshake, resizing and the headers that allow framing | 16 |
| [ledger](ledger/index.ts) | Double-entry bookkeeping: entries posted once and frozen in a hash chain, corrections only by reversal, periods closed, and statements | 13 |
| [inventory](inventory/index.ts) | Stock as moves between places, lots with expiry and serials, FIFO and average cost, reservations that expire, counts, and postings to the ledger | 13 |
| [cart](cart/index.ts) | Shopping carts: lines merged and capped, prices refreshed with changes reported, stock held, carts merged at sign-in, and abandonment | 18 |
| [checkout](checkout/index.ts) | Checkout as a state machine: address, shipping, payment, review and placed, totals computed on the server, charges idempotent and refunded on failure | 15 |
| [formula-engine](formula-engine/index.ts) | Spreadsheet formulas with Excel precedence and dates, a workbook with dependencies and cycles found, and over 80 functions | 21 |
| [form-builder](form-builder/index.ts) | Forms as data: rules by formula, validation, pages, routing, confirmation and prefill, with answers always kept as text | 15 |
| [mail-tracking](mail-tracking/index.ts) | Email opens and clicks tracked with signed links, in full, aggregate or off, proxy opens and bots discounted, and signed opt-out | 14 |
| [campaigns](campaigns/index.ts) | Email campaigns: segments, escaped templates, scheduling, throttled sending with retries, A/B variants, unsubscribe headers and reports | 17 |
| [experiments](experiments/index.ts) | Experiments: stable assignment behind flags, exposures logged, tests that stay valid while you watch, ratio checks, guardrails and a verdict | 17 |
| [uptime-probes](uptime-probes/index.ts) | Uptime probes over HTTP, keywords, JSON, TCP, DNS and certificates, with retries, flap damping, maintenance windows and private addresses refused | 22 |
| [activitypub](activitypub/index.ts) | ActivityPub: actors, WebFinger, activities built and checked, inboxes that refuse spoofing, delivery plans, and HTTP signatures with digests | 18 |
| [microblog](microblog/index.ts) | Posts with visibility and addressing, mentions and tags, safe HTML, and conversion to and from ActivityPub notes | 15 |
| [timeline-assembly](timeline-assembly/index.ts) | Home and list timelines by fan-out on write, read or both, with keyset paging and gaps found and repaired | 14 |
| [session-replay-plan](session-replay-plan/index.ts) | Session replay recorded safely: masking, scrubbing and sampling rules, rolling buffers led by snapshots, chunks and storage tiers | 16 |
| [dns-filter](dns-filter/index.ts) | DNS filtering: blocklists in hosts, domain and adblock forms, client groups, answers built, CNAME cloaking caught, snooze and a log | 15 |
| [adblock-rules](adblock-rules/index.ts) | Adblock filter lists parsed and matched by host, cosmetic selectors, and registrable domains | 14 |
| [chunker](chunker/index.ts) | Documents split into chunks along headings, each anchored to its exact source text for citations | 13 |
| [rag](rag/index.ts) | Retrieval for answers: keyword and embedding search fused, an evidence check that refuses weak answers, context fitted and citations checked | 17 |
| [message-search](message-search/index.ts) | Message search with operators, snippets, cursors and results trimmed to what the person may see | 13 |
| [token-count](token-count/index.ts) | Token counts per model vendor with an upper bound, BPE from tiktoken vocabularies, truncation and budgets | 14 |
| [prompt-store](prompt-store/index.ts) | Prompts versioned with labels and diffs, rolled out behind flags, evaluated, and promoted only through a gate | 12 |
| [moderation-model](moderation-model/index.ts) | Moderation: word lists and model classifiers under a checked policy, actions, review and appeals, calibration and a hash-chained log | 15 |
| [rate-plans](rate-plans/index.ts) | Rate limits by plan: bursts, route costs, windows, concurrency, cooldowns, fair shares and quota overage | 14 |
| [wiki-links](wiki-links/index.ts) | Wiki links read into a graph with backlinks, orphans and broken links, and renames planned and rewritten | 13 |
| [tax-engine](tax-engine/index.ts) | Tax by dated rules for place, category and customer: stacking levels, inclusive or exclusive prices, reverse charge, exemptions, rounding and withholding | 17 |
| [ocs-share-api](ocs-share-api/index.ts) | Nextcloud's sharing API (OCS v1 and v2, XML or JSON) over grants, with permissions held to what a file or link may carry | 47 |
| [carddav](carddav/index.ts) | A CardDAV server (RFC 6352): vCards read and written, address book queries and multiget | 16 |
| [rich-text-doc](rich-text-doc/index.ts) | A rich-text document model as ProseMirror has it: schemas, positions, steps that map and invert, and HTML in and out | 21 |
| [rich-text-collab](rich-text-collab/index.ts) | Collaborative rich-text editing: a central authority, steps rebased, selections mapped, and undo and redo per person | 15 |
| [fractional-index](fractional-index/index.ts) | Ordering keys that always fit between two others, with jitter, repair and rebalancing | 13 |
| [kanban](kanban/index.ts) | Kanban boards: cards ordered by fractional keys, WIP limits, blockers and tasks, merged by last writer wins | 16 |
| [vector-index](vector-index/index.ts) | Vector search, exact or HNSW, by cosine, dot or distance, with metadata filters and a checksummed save | 15 |
| [embeddings](embeddings/index.ts) | Embeddings behind one interface: batched, cached once per input, retried with a breaker, and dimensions checked | 15 |
| [sql-builder](sql-builder/index.ts) | SQL built with parameters for Postgres, SQLite and MySQL, and a read-only checker with allow-lists, hidden columns and cost caps | 22 |
| [table-schema](table-schema/index.ts) | Tables defined at run time: field types, constraints, conversions previewed, and migrations diffed for three dialects | 18 |
| [log-shipping](log-shipping/index.ts) | Logs and spans shipped in batches with backpressure and loss accounting, as Loki and OTLP bodies, redacted, with label limits | 18 |
| [change-feed](change-feed/index.ts) | Row changes as an ordered feed with transactions, signed resume tokens, filters, hidden columns, backpressure and CloudEvents | 18 |
| [sbom](sbom/index.ts) | Software bills of materials: package URLs, CycloneDX and SPDX read and written, advisories matched by path, VEX and diffs | 17 |
| [crm-pipeline](crm-pipeline/index.ts) | A sales pipeline: leads, deals and stages, scoring that decays, ownership rules, activities, rotting deals and a forecast | 15 |
| [datasource-queries](datasource-queries/index.ts) | Saved queries for no-code apps: typed parameters, paging, a cache scoped by role and person, and table, column and row permissions | 13 |
| [content-chunking](content-chunking/index.ts) | Content-defined chunking (FastCDC) with salted gears, keyed chunk ids, and a deduplicating chunk store with reference counts | 15 |
| [sigv4](sigv4/index.ts) | AWS Signature Version 4: signing, presigned links, verification with skew and scope checks, and signed streaming bodies | 57 |
| [graphql-schema](graphql-schema/index.ts) | GraphQL: schemas and queries parsed and validated, depth, alias and cost limits, introspection switched, and execution | 20 |
| [qr-barcode](qr-barcode/index.ts) | QR codes, Code 128, EAN and UPC, and Data Matrix encoded and decoded with Reed-Solomon, drawn as SVG or text | 20 |
| [png-codec](png-codec/index.ts) | PNG in every colour type and depth, interlaced, with checksums and a decompression-bomb ceiling; BMP and GIF too | 19 |
| [channels](channels/index.ts) | Chat channels, public, private and direct, with roles, threads, mentions, mutes, read markers, pins and retention | 17 |
| [exif-full](exif-full/index.ts) | Photo metadata, EXIF, GPS, IPTC and XMP, read safely from JPEG, PNG, WebP and TIFF, capture time and zone inferred, and location removed | 23 |
| [tasks](tasks/index.ts) | Shared tasks with subtasks, status by workflow, recurrence in the person's zone, reminders, progress rolled up and ranking | 15 |
| [notifications-inbox](notifications-inbox/index.ts) | A notifications inbox per person: grouped, deduplicated, safe links, read and archive, unread counts, paging and digests | 14 |
| [s3-api](s3-api/index.ts) | An S3-compatible API over any object store: buckets, objects with ranges and conditions, listing and multipart uploads, signed by SigV4 | 18 |
| [crdt-text](crdt-text/index.ts) | Collaborative text as a YATA sequence CRDT: state vectors, compact binary updates, out-of-order delivery and stable positions | 17 |
| [object-versioning](object-versioning/index.ts) | Object versions and delete markers, restore, object lock with legal hold and retention, and lifecycle rules | 16 |
| [webdav-props](webdav-props/index.ts) | WebDAV properties and search: PROPFIND, atomic PROPPATCH, COPY and MOVE with depth and quota, and DASL search | 18 |
| [vcard](vcard/index.ts) | vCard 3.0 and 4.0 read and written with folding, escapes and groups, photos checked, converted and merged three ways | 13 |
| [outbound](outbound/index.ts) | The one door out to the internet for app code: allowed hosts with named purposes, internal and resolved addresses refused, redirects re-checked, byte caps and a redacted log | 48 |
| [structured-query](structured-query/index.ts) | Structured queries as Metabase builds them, compiled to parameterised SQL for Postgres, MySQL, SQLite and BigQuery, within a schema allow-list | 22 |
| [trace-store](trace-store/index.ts) | Traces assembled from spans with self time, the critical path and orphans, a service graph, and tail sampling | 21 |
| [promql-lite](promql-lite/index.ts) | A PromQL subset parsed and evaluated over a series store | 28 |
| [lifecycle-hooks](lifecycle-hooks/index.ts) | Before and after hooks on create, update and delete, run inside the transaction with a depth limit | 24 |
| [content-types](content-types/index.ts) | Content types with components and dynamic zones, locales, draft and publish, and slug fields | 24 |
| [hls-dash](hls-dash/index.ts) | HLS and DASH playlists written and read, live playlists, and bitrate ladders | 24 |
| [iso-bmff-probe](iso-bmff-probe/index.ts) | MP4, MOV and HEIF boxes read for codecs, rotation, location, motion photos and fragments | 20 |
| [transcode-plan](transcode-plan/index.ts) | Direct play, remux or transcode decided with reasons, and ffmpeg arguments built safely | 18 |
| [blurhash](blurhash/index.ts) | Blurhash encoded and decoded against published examples, and Thumbhash | 16 |
| [image-plan](image-plan/index.ts) | Responsive images: srcset and sizes, picture markup, focal-point crops, metadata stripped, and formats by Accept | 18 |
| [photo-library](photo-library/index.ts) | A photo library: files placed by template, albums shared by grants, stacks, trash with retention and a timeline | 18 |
| [perceptual-hash](perceptual-hash/index.ts) | Perceptual hashes (aHash, dHash, pHash) compared across orientations and grouped for near duplicates | 15 |
| [face-cluster](face-cluster/index.ts) | Faces clustered, named people kept through merges, splits and re-clustering, and recognition with a confidence margin | 15 |
| [http-signatures](http-signatures/index.ts) | HTTP message signatures (RFC 9421 and the cavage draft) with digests, key caches, replay, skew and a signing policy | 60 |
| [jsonld](jsonld/index.ts) | JSON-LD expanded, compacted and normalised for federation, with allowed contexts only and limits on size | 18 |
| [invoices](invoices/index.ts) | Invoices and credit notes: exact money, tax rounded per rate, numbering with gaps found, terms and discounts, PDF, and UBL 2.1 / Peppol e-invoices | 16 |
| [recurring-billing](recurring-billing/index.ts) | Subscriptions billed on anniversaries, prorated to the second, paused, changed between plans, and dunned, with charges never doubled | 17 |
| [crdt-map](crdt-map/index.ts) | A map CRDT on a dot kernel: registers, observed-remove sets, counters and nested maps, causal delivery, and the merge laws tested | 15 |
| [slash-commands](slash-commands/index.ts) | Slash commands and chat apps: a registry, signed requests and actions, response URLs, Block Kit checked, modals and bot tokens | 16 |
| [crdt-awareness](crdt-awareness/index.ts) | Presence for collaborative editing, compatible with y-protocols: states that time out, identities bound, colours checked for contrast, cursors | 15 |
| [playback-state](playback-state/index.ts) | Playback state across devices: resume points, play counts, watched thresholds, and a queue with stable shuffle | 15 |
| [metadata-match](metadata-match/index.ts) | Media matched to catalogue entries: candidates scored, decided automatically or for review, choices locked, and providers behind a twin | 14 |
| [library-scan](library-scan/index.ts) | Library scans diffed against the catalogue with moves found by id, hash or fingerprint, ignore rules, a guard on suspicious scans, and a watcher | 15 |
| [audio-tags](audio-tags/index.ts) | Audio tags read and written: ID3 in every version, FLAC, MP4 and Vorbis comments, ReplayGain and cover art | 18 |
| [playlists](playlists/index.ts) | Playlists, manual and smart: versioned edits, typed rules, natural sort, fair shuffles, share links with passwords, and M3U | 22 |
| [opds-epub](opds-epub/index.ts) | EPUB read and written with paths checked and sizes capped, and OPDS catalogues in 1.2 and 2.0 with search and facets | 18 |
| [subtitles](subtitles/index.ts) | Subtitles in SRT, WebVTT, ASS and TTML on one model: converted, shifted, stretched, synced, repaired and merged | 22 |
| [xmltv-epg](xmltv-epg/index.ts) | TV guides in XMLTV read and written, channels mapped with time shifts, several sources merged, and recordings planned for the tuners | 17 |
| [media-name-parse](media-name-parse/index.ts) | Movie, episode, track and extra identities read from file and folder names, with quality, ids and subtitle languages, safe on hostile names | 18 |
| [matroska-probe](matroska-probe/index.ts) | Matroska and WebM headers read: tracks, HDR, profiles and levels, chapters, tags, attachments, duration, and what a partial read is missing | 18 |
| [model-panel](model-panel/index.ts) | A panel of model seats from different families between plain-code checks: strict reply schema, citations and quotes checked against numbered passages, allowed targets, score ranges and rules, agreement measured, reruns on disagreement and a split that keeps every answer, each recorded with model, prompt hash and rubric version | 19 |
| [sis-connector](sis-connector/index.ts) | Credit awards sent to a student information system exactly once per idempotency key: a canonical award record, a mapped Ethos-style JSON adapter, a signed webhook, a CSV file and a printable registrar form, safe retries, signed confirm-back, a log of every send, and a mock receiver | 29 |
| [deidentify](deidentify/index.ts) | Free text cleared of a person's known identifiers in every variant (case, accents, spacing, possessives, initials, digit groupings) and of patterns nobody listed, counted by category without the values, split into numbered passages, and proved clean by an independent leak check | 17 |
| [textfile](textfile/index.ts) | Any standard text file read from its bytes (.docx, .odt, .rtf, PDF, plain text or Markdown in UTF-8, UTF-16 or Windows-1252) as paragraphs with headings and lists, plain text, and an escaped rendering exactly as received, with its SHA-256 | 16 |
| [docx-write](docx-write/index.ts) | Word documents written directly: built-in heading styles, real bulleted and numbered lists, tables with repeating header rows and captions, form fields, images that must have alt text, and the language and document properties set | 10 |
| [factory-intake](factory-intake/index.ts) | One page a product's people fill in for the factory: every question pre-answered with the recommendation, sections to forward, questions handed to a named person, drafts, every reply checked the same way on the page and where it lands, and written back as two sources the walk reads: what each sender chose, as theirs and in their name, and what nobody chose, as the factory's assumptions. A sender is the name and email they typed, not an authenticated identity | 24 |
| [people](people/index.ts) | The admin surface every product carries for its own people: invite by address with a role and areas, pause, resume, make admin, close for good, switch Report a problem, and a roster of who invited whom, what changed and last sign-in | 14 |
| [fairness](fairness/index.ts) | Fairness checks a person can read: counterfactual re-scoring when identifying details change and outcome rates across groups with small-group suppression | 10 |
<!-- /gen -->

```mermaid
flowchart LR
  R[resilience] --> I[idempotency]
  I --> W[Outbound calls and jobs]
  M[money] --> D[Records]
  C[conflicts] --> D
  P[paging] --> L[Lists]
  T[retention] --> D
  WD[watchdog] --> H[Housekeeping console]
  E[expiry] --> H
  T --> H
```
