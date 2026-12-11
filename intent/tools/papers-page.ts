/**
 * Builds the interactive 14-paper ZTHR Factory & Pattern Suite page (/papers/index.html)
 * with 3 interactive depth levels (TL;DR / ELI5, Dev Level, Full Patterns), an interactive
 * SVG plant-flow diagram, group filters, and direct PDF downloads.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = join(dirname(fileURLToPath(import.meta.url)), '..');
const FACTORY_URL = 'https://zthr-factory-567326777025.us-central1.run.app';

export interface PaperSpec {
  readonly id: string;
  readonly group: 'Roll-up' | 'Front Office' | 'Engineering' | 'The Line' | 'Field' | 'Support';
  readonly title: string;
  readonly pdf: string;
  readonly route?: string;
  readonly owns: string;
  readonly handoff: string;
  readonly tldr: string;
  readonly dev: string;
  readonly patterns: string;
}

export const PAPERS: readonly PaperSpec[] = [
  {
    id: 'the-line',
    group: 'Roll-up',
    title: 'The Line — How the Factory Fits Together',
    pdf: 'the-line.pdf',
    route: '/line/',
    owns: 'End-to-end separation of duties across 13 plant areas in 5 groups',
    handoff: 'Coordinates one clean hand-off per area with zero shared authority',
    tldr: 'Think of an assembly line where nobody grades their own homework. Each station does one job, hands off a sealed artifact, and the next station verifies it independently.',
    dev: 'Defines the 5-group plant topology, role-by-denial boundaries, hash-chained logs, and worked Files example tying intake, engineering, floor, QA, and deployment together.',
    patterns: 'Roll-up pattern language connecting Symmetric Zero Trust, Fixture Inversion, Separation of Duties, and compounding block-library value.',
  },
  {
    id: 'mission-control',
    group: 'Front Office',
    title: 'Mission Control — Priorities, Budgets & Approvals',
    pdf: 'mission-control.pdf',
    route: '/mission',
    owns: 'Priorities, human approvals, stop-the-line, and spend ceilings',
    handoff: 'Queues approved work and surfaces honest status lamps across products',
    tldr: 'The plant’s front desk: shows every product at a glance with honest green/red lamps, what is waiting on a human decision, and a big red stop-the-line switch.',
    dev: 'Reads live standing from `plant-model.ts` and `plant-facts.ts`, enforces budget caps, and routes human-only approvals without exposing deployment keys to agents.',
    patterns: 'Honest Lamps, Single Front Office, Spend Ceiling, Human-in-the-Loop Gate.',
  },
  {
    id: 'product-lines',
    group: 'Front Office',
    title: 'Product Lines — Shared Family Rules & Defaults',
    pdf: 'product-lines.pdf',
    route: '/lines',
    owns: 'Shared family decisions, inherited baselines, and line-level defaults',
    handoff: 'Passes inherited constraints and baseline parts to Intent Studio',
    tldr: 'Decide once for a whole family of apps instead of re-arguing the same security, privacy, and UX choices on every project.',
    dev: 'Stores family baselines (`catalog/baseline.json`), marks inherited vs local choices in `studio/app.ts`, and propagates updates across member products.',
    patterns: 'Shared Baseline, Inherited Decisions Shown as Inherited, Family Governance.',
  },
  {
    id: 'intent-as-the-datum',
    group: 'Front Office',
    title: 'Intent as the Datum — Signed Plain-English Blueprint',
    pdf: 'intent-as-the-datum.pdf',
    route: '/intent',
    owns: 'Capturing rough human words into a numbered, signed schematic',
    handoff: 'Locked `datum.json` + signed `schematic.md` → Product Engineering',
    tldr: 'You write or speak what you want in plain English. The studio numbers every requirement, flags only the few questions that change what gets built, and locks your signature on it.',
    dev: 'Deterministic `prepare()` + `graph()` + `release()` pipeline (`src/pipeline.ts`), two-family reading diff, confirm/reject assumption list on Sign, SSH/datum hash lock.',
    patterns: 'Intent as the Datum, Two-Family Parse & Diff, Redline Settlement, Signed Datum.',
  },
  {
    id: 'engineering',
    group: 'Engineering',
    title: 'Product Engineering — Data, Compliance & Parts List',
    pdf: 'engineering.pdf',
    route: '/engineering',
    owns: 'Product specification, data schema, compliance mapping, and BOM',
    handoff: 'Released build package (`manifest.json`, `build-manifest.json`) → Manufacturing Engineering',
    tldr: 'Turns the signed wish list into a complete blueprint: exact data records, compliance controls, and a parts list showing what we already have vs. what must be built.',
    dev: 'Generates `outcomes/framework.json`, OSCAL compliance evidence, SQL/Prisma schemas, `build-manifest.json` (stock / modify / make: catalogued / make: new), and `SPEC.md`.',
    patterns: 'Complete Product Spec, Make-or-Buy BOM, Traceability Chain (`outcome -> test -> criterion -> evidence`).',
  },
  {
    id: 'manufacturing-engineering',
    group: 'Engineering',
    title: 'Manufacturing Engineering — Locked Checks Before Building',
    pdf: 'manufacturing-engineering.pdf',
    route: '/process',
    owns: 'Routing, falsification-proven gates, branch checks, and measurement setup',
    handoff: 'Locked `measurement/` setup + `spec.zip` → Factory Floor',
    tldr: 'Before any builder writes a line of code, this station locks the exact tests and gauges that will judge the build—and proves those tests can actually catch broken code.',
    dev: 'Runs `engineer()` (`src/station.ts`), builds `measurement/criteria.json`, `acceptance/run.ts`, red-team corpus, SSH-signed setup manifest, and sharded CI gates.',
    patterns: 'Falsification-Proven Gates, Locked Measurement Setup, Branch-Protected Checks, Fixtures.',
  },
  {
    id: 'factory',
    group: 'The Line',
    title: 'Factory Floor — Building From Certified Parts',
    pdf: 'factory.pdf',
    route: '/factory',
    owns: 'Work order execution, role-by-denial isolation, and cost-capped repair loops',
    handoff: 'Verified build + hash-chained floor log → QA',
    tldr: 'Robots build one part at a time in strict order. A builder can only edit its own files, can never edit the tests, and its "I’m done" claim means nothing until the tests pass.',
    dev: 'Orchestrates `planPackage()`, `lockedOrder()`, `runLocked()`, and `shipCheck()` (`src/floor.ts`); enforces `mayEdit` via git diff, runs planted-defect checks, and seals `floor.log.jsonl`.',
    patterns: 'Role by Denial, Computed Admission, Self-Correction Without a Person, Budgeted Execution.',
  },
  {
    id: 'qa',
    group: 'The Line',
    title: 'QA — Independent Testing & Quality Ratchets',
    pdf: 'qa.pdf',
    route: '/qa',
    owns: 'End-to-end journey walks, mutation-proven gauges, and monotonic ratchets',
    handoff: 'Pass verdict → Shipping, or Return with evidence → Rework',
    tldr: 'Tests the finished app from the outside like a real user, checks that nothing forbidden happened, and locks every passing check so quality can never slide backward.',
    dev: 'Executes `walkCard()`, `judge()`, `judgeTime()`, and `judgeAttempt()` (`src/acceptance.ts`) in strict mode; enforces monotonic ratchets and replaced-system equivalence.',
    patterns: 'Outside-In Journeys, Gauges Proven to Bite, Monotonic Ratchets, Replaced System as Gauge.',
  },
  {
    id: 'rework',
    group: 'The Line',
    title: 'Rework — Fixing Failed Builds With Proof',
    pdf: 'rework.pdf',
    route: '/rework',
    owns: 'Evidence-backed returns, failing-test-first fixes, and full re-inspection',
    handoff: 'Fixed build + new ratchet test → QA',
    tldr: 'When QA rejects something, it sends back the exact proof of what broke. The fixer must first write a test that reproduces the failure, fix it, and send the whole app back through QA.',
    dev: 'Captures failing journey ID, expected vs actual evidence, measure-first regression test committed before fix, and full-product re-inspection.',
    patterns: 'Evidence-Carrying Return, Measure-First Fix, Full Re-Inspection.',
  },
  {
    id: 'shipping',
    group: 'The Line',
    title: 'Shipping — Staged Rollouts & Delivery Receipts',
    pdf: 'shipping.pdf',
    route: '/shipping',
    owns: 'Signed release packaging, staged rollout gates, and one-step rollback',
    handoff: 'Verified live release → Fleet',
    tldr: 'Packages the signed build, rolls it out stage by stage with automated checks at each gate, requires a human nod for production, and keeps a one-click rollback ready.',
    dev: 'Verifies `shipCheck()` seal, packages artifacts, runs canary/staging health gates, enforces human production approval, and tags rollback targets.',
    patterns: 'Signed Release Artifact, Staged Delivery Gates, Human Production Gate, One-Step Rollback.',
  },
  {
    id: 'fleet',
    group: 'Field',
    title: 'Fleet — Live App Telemetry & Rollbacks',
    pdf: 'fleet.pdf',
    route: '/fleet',
    owns: 'Installed base telemetry, error budgets, and incident-to-ratchet feedback',
    handoff: 'Field incidents & telemetry → QA ratchets & Intent Studio',
    tldr: 'Watches every deployed app in the wild. If an app burns its error budget or hits a bug, it automatically rolls back and turns that incident into a permanent test.',
    dev: 'Tracks SLOs, error budgets, OTA rollbacks, and converts production alerts into new regression ratchets and studio clarifications.',
    patterns: 'OTA with Automatic Rollback, Error Budget Gate, Incident-to-Ratchet Loop.',
  },
  {
    id: 'maintenance',
    group: 'Support',
    title: 'Maintenance — Night-Shift Sweeps & Morning Reports',
    pdf: 'maintenance.pdf',
    route: '/maintenance',
    owns: 'Nightly tag queue, crew routing by measured pass rates, and morning reports',
    handoff: 'Completed maintenance PRs & crew metrics → Mission Control',
    tldr: 'The night shift: works through backlog tags using the exact same strict gates as day work, tracks which AI models actually pass without help, and leaves a morning summary.',
    dev: 'Runs `night-shift` workflows, routes tasks by `blocks/router` pass-rate history (`Policy.rate`), logs cross-family reviews, and emits the morning report.',
    patterns: 'Same-Gate Night Shift, Crew Staffed by Measured Pass Rates, Morning Report.',
  },
  {
    id: 'metrology',
    group: 'Support',
    title: 'Metrology — Calibration Lab Proving Tests Work',
    pdf: 'metrology.pdf',
    route: '/metrology',
    owns: 'Reference measures, gauge certification, plant control charts, and claims audit',
    handoff: 'Certified gauges & block certification records → QA & Engineering',
    tldr: 'The calibration lab: makes sure the rulers themselves aren’t crooked. Audits every block, runs mutation testing, and requires two independent AI families to certify.',
    dev: 'Enforces `intent/certification/STANDARD.md` via `intent certify check` (`src/certify.ts`), `tools/mutation`, planted defects, and cross-family signed reviews.',
    patterns: 'Calibrated Gauges, Two-Family Block Certification, Plant Control Charts, Claims Audit.',
  },
  {
    id: 'deployment-engineering',
    group: 'Support',
    title: 'Deployment Engineering — Cloud Runways & Key Isolation',
    pdf: 'deployment-engineering.pdf',
    route: '/deployment',
    owns: 'Environments as code, human-approved deploys, OTA channels, and monitoring',
    handoff: 'Reproducible cloud targets & live health signals → Shipping & Fleet',
    tldr: 'Builds and maintains the cloud runways where apps land—everything defined as code, with no agent ever holding production deploy keys.',
    dev: 'Generates Cloud Run / Firebase / Cloud Build configs, isolates deploy credentials to human-approved pipelines, and wires uptime/latency monitors.',
    patterns: 'Environments as Code, Credential Isolation, Continuous Verification.',
  },
];

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function renderPapersPage(): string {
  const catPath = join(HERE, 'catalog/catalog.json');
  const blockCount = existsSync(catPath) ? (JSON.parse(readFileSync(catPath, 'utf8')) as { blocks: unknown[] }).blocks.length : 329;
  const groups = ['All', 'Roll-up', 'Front Office', 'Engineering', 'The Line', 'Field', 'Support'] as const;

  const cards = PAPERS.map(
    (p, idx) => `<section class="paper-card" id="${esc(p.id)}" data-group="${esc(p.group)}" data-depth="tldr">
  <div class="card-head">
    <div>
      <span class="eyebrow">${String(idx + 1).padStart(2, '0')} · ${esc(p.group)}</span>
      <h2>${esc(p.title)}</h2>
    </div>
    <div class="card-links">
      <a class="btn small" href="/papers/${esc(p.pdf)}">PDF</a>
      ${p.route ? `<a class="btn small ghost" href="${FACTORY_URL}${esc(p.route)}" target="_blank" rel="noopener">Open ↗</a>` : ''}
    </div>
  </div>
  <div class="depth-tabs" role="tablist" aria-label="${esc(p.title)} depth">
    <button type="button" role="tab" aria-selected="true" data-card-depth="tldr">TL;DR / ELI5</button>
    <button type="button" role="tab" aria-selected="false" data-card-depth="dev">Dev Level</button>
    <button type="button" role="tab" aria-selected="false" data-card-depth="patterns">Full Patterns</button>
  </div>
  <div class="depth-panels">
    <div class="depth-panel" data-panel="tldr"><p>${esc(p.tldr)}</p></div>
    <div class="depth-panel" data-panel="dev" hidden><p>${esc(p.dev)}</p></div>
    <div class="depth-panel" data-panel="patterns" hidden><p>${esc(p.patterns)}</p><p class="pdf-cta"><a href="/papers/${esc(p.pdf)}">Read full paper: ${esc(p.pdf)} &rarr;</a></p></div>
  </div>
  <dl class="meta-grid">
    <div><dt>Owns</dt><dd>${esc(p.owns)}</dd></div>
    <div><dt>Hand-off</dt><dd>${esc(p.handoff)}</dd></div>
  </dl>
</section>`,
  ).join('\n');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>ZTHR Factory &amp; Pattern Suite · Papers</title>
<meta name="description" content="All 14 ZTHR pattern papers with TL;DR/ELI5, Dev Level, and Full Patterns views, interactive plant flow, and PDF editions.">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500;600&family=Plus+Jakarta+Sans:wght@600;700;800&display=swap">
<style>
:root {
  --paper: #f8fafc; --sheet: #ffffff; --sheet-2: #f1f5f9; --ink: #0f172a; --ink-2: #475569;
  --rule: #e2e8f0; --rule-strong: #cbd5e1; --layout: #4338ca; --layout-soft: rgba(67,56,202,.08);
  --shadow-sm: 0 1px 2px rgba(15,23,42,.05);
  --font-display: "Plus Jakarta Sans", "Inter", system-ui, sans-serif;
  --font-body: "Inter", system-ui, -apple-system, sans-serif;
  --font-mono: "JetBrains Mono", ui-monospace, monospace;
}
@media (prefers-color-scheme: dark) {
  :root {
    --paper: #0b0f17; --sheet: #131a24; --sheet-2: #1a2332; --ink: #f1f5f9; --ink-2: #94a3b8;
    --rule: #1e293b; --rule-strong: #334155; --layout: #818cf8; --layout-soft: rgba(129,140,248,.14);
    color-scheme: dark;
  }
}
* { box-sizing: border-box; min-width: 0; }
html { scroll-behavior: smooth; }
@media (prefers-reduced-motion: reduce) { html { scroll-behavior: auto; } * { transition: none !important; animation: none !important; } }
body { margin: 0; background: var(--paper); color: var(--ink); font-family: var(--font-body); font-size: 16px; line-height: 1.62; overflow-x: clip; }
a { color: var(--layout); text-decoration: none; }
a:hover { text-decoration: underline; }
.top { position: sticky; top: 0; z-index: 20; background: color-mix(in srgb, var(--sheet) 90%, transparent); backdrop-filter: blur(10px); border-bottom: 1px solid var(--rule); padding: 12px 24px; }
.top-in { max-width: 1140px; margin: 0 auto; display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px 18px; }
.brand { font-family: var(--font-display); font-weight: 700; text-decoration: none; color: var(--ink); letter-spacing: -.02em; }
.nav { display: flex; flex-wrap: wrap; gap: 14px; font-size: 13.5px; font-weight: 500; }
.nav a { text-decoration: none; color: var(--ink-2); }
.nav a:hover, .nav a[aria-current="page"] { color: var(--layout); font-weight: 600; }
main { max-width: 1140px; margin: 0 auto; padding: 32px 24px 72px; }
.hero { background: var(--sheet); border: 1px solid var(--rule); border-radius: 14px; padding: 28px; margin-bottom: 24px; box-shadow: var(--shadow-sm); }
.hero h1 { font-family: var(--font-display); font-size: clamp(26px, 4vw, 38px); margin: 4px 0 8px; line-height: 1.14; letter-spacing: -.025em; }
.eyebrow { font-size: 11.5px; text-transform: uppercase; letter-spacing: .08em; color: var(--layout); font-weight: 700; }
.stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 12px; margin-top: 18px; }
.stat { border: 1px solid var(--rule); border-radius: 10px; padding: 12px 14px; background: var(--sheet-2); }
.stat strong { display: block; font-family: var(--font-display); font-size: 22px; }
.stat span { font-size: 12.5px; color: var(--ink-2); }
.controls { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; margin: 20px 0; padding: 14px 16px; background: var(--sheet); border: 1px solid var(--rule); border-radius: 12px; box-shadow: var(--shadow-sm); }
.btn-group { display: flex; flex-wrap: wrap; gap: 6px; }
.btn { font-family: var(--font-body); font-size: 13px; font-weight: 600; padding: 7px 13px; min-height: 34px; border-radius: 8px; border: 1px solid var(--layout); background: var(--layout); color: #fff; text-decoration: none; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; white-space: nowrap; flex-shrink: 0; }
.btn.small { padding: 5px 11px; min-height: 30px; font-size: 12.5px; }
.btn.ghost, [role="tab"][aria-selected="false"] { background: var(--sheet); color: var(--ink); border-color: var(--rule-strong); }
.btn.ghost:hover { border-color: var(--layout); color: var(--layout); text-decoration: none; }
[role="tab"][aria-selected="true"] { background: var(--layout); color: #fff; border-color: var(--layout); }
.flow-box { background: var(--sheet); border: 1px solid var(--rule); border-radius: 14px; padding: 18px; margin-bottom: 22px; overflow-x: auto; box-shadow: var(--shadow-sm); }
.flow-box svg { width: 100%; min-width: 720px; height: auto; display: block; }
.flow-node { cursor: pointer; }
.flow-node rect { fill: var(--sheet-2); stroke: var(--layout); stroke-width: 1.5; rx: 8; transition: fill .15s; }
.flow-node:hover rect { fill: var(--layout-soft); }
.flow-node text { fill: var(--ink); font-family: var(--font-body); font-size: 12px; font-weight: 600; }
.grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(330px, 1fr)); gap: 18px; }
.paper-card { background: var(--sheet); border: 1px solid var(--rule); border-radius: 12px; padding: 20px; display: flex; flex-direction: column; gap: 12px; scroll-margin-top: 72px; box-shadow: var(--shadow-sm); }
.paper-card.highlight { border-color: var(--layout); box-shadow: 0 0 0 2px var(--layout-soft); }
.card-head { display: flex; justify-content: space-between; align-items: start; gap: 12px; }
.card-head h2 { font-family: var(--font-display); font-size: 19px; margin: 2px 0 0; letter-spacing: -.015em; }
.card-links { display: flex; gap: 6px; flex: none; }
.depth-tabs { display: flex; flex-wrap: wrap; gap: 6px; }
.depth-tabs button { font-family: var(--font-body); font-size: 12px; font-weight: 600; padding: 5px 10px; border-radius: 7px; border: 1px solid var(--rule); cursor: pointer; white-space: nowrap; }
.depth-panels p { margin: 0; font-size: 14.5px; color: var(--ink-2); }
.pdf-cta { margin-top: 8px !important; font-size: 13px !important; font-weight: 600; }
.meta-grid { display: grid; grid-template-columns: 1fr; gap: 6px; margin: auto 0 0; padding-top: 12px; border-top: 1px solid var(--rule); font-size: 13.5px; color: var(--ink-2); }
.meta-grid dt { font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: .05em; color: var(--ink-2); }
.meta-grid dd { margin: 0; }
</style>
</head>
<body>
<header class="top"><div class="top-in">
  <a class="brand" href="/">ZTHR · Zero Trust – High Reliability</a>
  <nav class="nav" aria-label="Primary">
    <a href="/">Overview</a>
    <a href="/papers/" aria-current="page">Pattern Papers (14)</a>
    <a href="${FACTORY_URL}/plant/" target="_blank" rel="noopener">Plant ↗</a>
    <a href="${FACTORY_URL}/line/" target="_blank" rel="noopener">How It Works ↗</a>
    <a href="/reference/">Reference App</a>
    <a href="${FACTORY_URL}/intent/" target="_blank" rel="noopener">Studio ↗</a>
  </nav>
</div></header>
<main>
  <section class="hero">
    <span class="eyebrow">ZTHR Pattern Suite · PDF Editions &amp; Interactive Guide</span>
    <h1>The 14-Paper Factory Architecture</h1>
    <p>Every area of the ZTHR software factory has one clear responsibility, one hand-off, and independent verification. Switch every card between <strong>TL;DR / ELI5</strong>, <strong>Dev Level</strong>, and <strong>Full Patterns</strong>, or click any station in the flow chart to jump straight to it.</p>
    <div class="stats">
      <div class="stat"><strong>14</strong><span>Pattern Papers (PDF)</span></div>
      <div class="stat"><strong>5</strong><span>Factory Groups</span></div>
      <div class="stat"><strong>${blockCount}</strong><span>Catalogued Blocks</span></div>
      <div class="stat"><strong>3</strong><span>Depth Levels</span></div>
    </div>
    <div class="btn-group" style="margin-top:16px;" role="navigation" aria-label="Core Canon Papers">
      <a class="btn small" href="/papers/series-overview">Series Overview</a>
      <a class="btn small ghost" href="/papers/zthr-i">Paper I · Free Like a Puppy</a>
      <a class="btn small ghost" href="/papers/zthr-ii">Paper II · Intent as the Datum</a>
      <a class="btn small ghost" href="/papers/zthr-iii">Paper III · The Fixture Inversion</a>
      <a class="btn small ghost" href="/papers/zthr-iv">Paper IV · Shipped Is Not Done</a>
    </div>
  </section>

  <section class="flow-box" aria-label="Interactive factory flow">
    <svg viewBox="0 0 1020 156" role="img" aria-label="ZTHR factory flow from Front Office to Engineering, The Line, Field, and Support">
      <defs><marker id="arr" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0 1 L10 5 L0 9 z" fill="currentColor"/></marker></defs>
      <g stroke="currentColor" stroke-opacity=".45" stroke-width="1.5" fill="none">
        <path d="M150 45 H185" marker-end="url(#arr)"/><path d="M355 45 H390" marker-end="url(#arr)"/>
        <path d="M560 45 H595" marker-end="url(#arr)"/><path d="M775 45 H810" marker-end="url(#arr)"/>
        <path d="M475 75 V102" marker-end="url(#arr)"/>
      </g>
      <a href="#the-line" class="flow-node"><rect x="15" y="18" width="135" height="54"/><text x="82" y="42" text-anchor="middle">01 · The Line</text><text x="82" y="58" text-anchor="middle" opacity=".7">Roll-up</text></a>
      <a href="#intent-as-the-datum" class="flow-node"><rect x="185" y="18" width="170" height="54"/><text x="270" y="42" text-anchor="middle">Front Office</text><text x="270" y="58" text-anchor="middle" opacity=".7">Mission · Lines · Intent</text></a>
      <a href="#engineering" class="flow-node"><rect x="390" y="18" width="170" height="54"/><text x="475" y="42" text-anchor="middle">Engineering</text><text x="475" y="58" text-anchor="middle" opacity=".7">Spec · Mfg Eng</text></a>
      <a href="#factory" class="flow-node"><rect x="595" y="18" width="180" height="54"/><text x="685" y="42" text-anchor="middle">The Line</text><text x="685" y="58" text-anchor="middle" opacity=".7">Floor · QA · Rework · Ship</text></a>
      <a href="#fleet" class="flow-node"><rect x="810" y="18" width="170" height="54"/><text x="895" y="42" text-anchor="middle">Field</text><text x="895" y="58" text-anchor="middle" opacity=".7">Fleet &amp; Telemetry</text></a>
      <a href="#metrology" class="flow-node"><rect x="305" y="102" width="340" height="42"/><text x="475" y="127" text-anchor="middle">Support: Maintenance · Metrology · Deployment</text></a>
    </svg>
  </section>

  <section class="controls" aria-label="Depth and group filters">
    <div class="btn-group" role="group" aria-label="Global depth">
      <button type="button" class="btn small" data-global-depth="tldr">All: TL;DR / ELI5</button>
      <button type="button" class="btn small ghost" data-global-depth="dev">All: Dev Level</button>
      <button type="button" class="btn small ghost" data-global-depth="patterns">All: Full Patterns</button>
    </div>
    <div class="btn-group" role="group" aria-label="Filter by group">
      ${groups.map((g, i) => `<button type="button" class="btn small ${i === 0 ? '' : 'ghost'}" data-group-filter="${esc(g)}">${esc(g)}</button>`).join('')}
    </div>
  </section>

  <div class="grid" id="papers-grid">
    ${cards}
  </div>
</main>
<script src="/papers/app.js" defer></script>
</body>
</html>
`;
}

export function papersAppJs(): string {
  return `const setCardDepth = (card, d) => {
  card.dataset.depth = d;
  card.querySelectorAll('[data-card-depth]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.cardDepth === d)));
  card.querySelectorAll('[data-panel]').forEach((p) => { p.hidden = p.dataset.panel !== d; });
};
document.getElementById('papers-grid')?.addEventListener('click', (e) => {
  const b = e.target.closest('[data-card-depth]');
  if (b) setCardDepth(b.closest('.paper-card'), b.dataset.cardDepth);
});
document.querySelectorAll('[data-global-depth]').forEach((btn) => btn.addEventListener('click', () => {
  const d = btn.dataset.globalDepth;
  document.querySelectorAll('[data-global-depth]').forEach((x) => x.classList.toggle('ghost', x !== btn));
  document.querySelectorAll('.paper-card').forEach((c) => setCardDepth(c, d));
}));
document.querySelectorAll('[data-group-filter]').forEach((btn) => btn.addEventListener('click', () => {
  const g = btn.dataset.groupFilter;
  document.querySelectorAll('[data-group-filter]').forEach((x) => x.classList.toggle('ghost', x !== btn));
  document.querySelectorAll('.paper-card').forEach((c) => { c.hidden = g !== 'All' && c.dataset.group !== g; });
}));
`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const out = renderPapersPage();
  const js = papersAppJs();
  writeFileSync(join(HERE, 'papers/pdf/index.html'), out);
  writeFileSync(join(HERE, 'papers/pdf/app.js'), js);
  writeFileSync(join(HERE, '../docs/papers/index.html'), out);
  writeFileSync(join(HERE, '../docs/papers/app.js'), js);
  console.log('wrote papers/pdf/{index.html,app.js} and docs/papers/{index.html,app.js}');
}
