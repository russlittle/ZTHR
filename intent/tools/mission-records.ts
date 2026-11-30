/**
 * Gathers the records mission control computes from, once, at build time. The site build writes them to
 * /mission/mission.json; src/console/mission-data.ts turns them into the overview. Every product is found from its
 * records, never listed by hand:
 *
 *   intent/factory/walks/<slug>/ws/          a workspace: the intent, its readings, answers, research brief, agents' ledger
 *   <slug>/routing.md, orders/, floor.log.jsonl   the product's build directory: the floor's plan and what it accepted
 *   <slug>/tests/journeys/, src/journeys/    the journeys, and which are implemented (src/floor.ts, implemented)
 *   <slug>/FLOOR-GAPS.md                     where an order alone was not enough: open and fixed
 *   intent/factory/walks/<slug>/intake/      the intake form put to the institution; ws/intake/<id>/ the reply applied
 *   <dir>/oracle/*.json                      a product at first article against a reference system
 *   docs/advocate.html, docs/reference/      the reference product, served
 *   intent/examples/<slug>/meta.json         the studio's built-in examples
 *   intent/factory/queue/, eval/mutation/    the night crew's work orders and the blocks' calibration (tools/night.ts)
 *   intent/catalog/catalog.json, intent/blocks/   the block catalogue and the built library; src/manifest.ts each product's bill
 *   intent/eval/mutation/ (and its git history)    each block's mutation score, and the trend
 *   intent/catalog/models.json               the seats and the models that sit in them
 *   agents/spend.jsonl, agents/log.jsonl, intent/factory/results.jsonl   every recorded model call, and its cost
 *   control/live-rules.json                  stop-the-line and the required checks: a person's
 *   intent/factory/levers.json               the levers in ordinary config
 *
 *   node tools/mission-records.ts > mission.json
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WORK_PATH, area } from '../src/console/plant-model.ts';
import type { Call, FloorEntry, ProductIn, Records, Src } from '../src/console/mission-data.ts';
import { budget } from '../src/agents/cost.ts';
import { PERSON_ONLY } from '../src/agents/duties.ts';
import { validActs } from '../src/agents/ledger.ts';
import { implemented, plan as floorPlan, type BomLine } from '../src/floor.ts';
import { release } from '../src/release.ts';
import { levers } from '../src/levers-file.ts';
import { READERS } from '../src/levers.ts';
import { walkWorkspace } from '../src/walk.ts';
import { load } from '../src/workspace.ts';
import { manifest, unanswered } from '../src/manifest.ts';
import type { Night } from '../src/console/night.ts';
import { readNight } from './night.ts';

const ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const at = (...p: string[]) => join(ROOT, ...p);
const has = (...p: string[]) => existsSync(at(...p));
const isDir = (...p: string[]) => has(...p) && statSync(at(...p)).isDirectory();
const ls = (...p: string[]) => (isDir(...p) ? readdirSync(at(...p)).filter((f) => !f.startsWith('.')).sort() : []);
const text = (...p: string[]) => (has(...p) ? readFileSync(at(...p), 'utf8') : null);
const json = <T>(...p: string[]): T | null => {
  try {
    return JSON.parse(readFileSync(at(...p), 'utf8')) as T;
  } catch {
    return null;
  }
};
const lines = <T>(...p: string[]): T[] =>
  (text(...p) ?? '')
    .split('\n')
    .filter((l) => l.trim())
    .flatMap((l) => {
      try {
        return [JSON.parse(l) as T];
      } catch {
        return [];
      }
    });
const git = (...args: string[]): string | null => {
  try {
    return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null;
  } catch {
    return null;
  }
};
/** When a path was first and last written, from git; null outside a checkout. */
const firstAt = (p: string) => git('log', '--reverse', '--format=%cI', '--', p)?.split('\n')[0] ?? null;
const lastAt = (p: string) => git('log', '-1', '--format=%cI', '--', p);
const src = (label: string, path: string): Src => ({ label, path });
const latest = (xs: (string | null | undefined)[]) => xs.filter((x): x is string => !!x && Number.isFinite(Date.parse(x))).sort((a, b) => Date.parse(a) - Date.parse(b)).at(-1) ?? null;

/** A markdown table's body rows under the first heading matching `heading`, up to the next heading. */
export function tableRows(md: string, heading: RegExp): string[][] {
  const out: string[][] = [];
  let inside = false;
  for (const l of md.split('\n')) {
    if (/^#{1,6}\s/.test(l)) {
      if (inside) break;
      inside = heading.test(l);
      continue;
    }
    if (!inside || !l.startsWith('|')) continue;
    const cells = l.split('|').slice(1, -1).map((c) => c.trim());
    if (cells.every((c) => /^-+$/.test(c))) continue;
    out.push(cells);
  }
  return out.slice(1);
}

/** The floor's plan in a build directory: its orders when they are there, otherwise the routing's table of kinds. */
function plannedIn(dir: string): { planned: number | null; kinds: Record<string, number> } {
  const orders = ls(dir, 'orders').filter((f) => f.endsWith('.json'));
  if (orders.length) {
    const kinds: Record<string, number> = {};
    for (const f of orders) {
      const k = json<{ kind?: string }>(dir, 'orders', f)?.kind ?? 'unread';
      kinds[k] = (kinds[k] ?? 0) + 1;
    }
    return { planned: orders.length, kinds };
  }
  const r = text(dir, 'routing.md');
  if (!r) return { planned: null, kinds: {} };
  const kinds: Record<string, number> = {};
  for (const l of r.split('\n')) {
    const m = /^\|\s*(scaffold|wire|extend-block|make-block|make-part)\s*\|\s*(\d+)\s*\|$/.exec(l.trim());
    if (m) kinds[m[1]!] = Number(m[2]);
  }
  const n = Object.values(kinds).reduce((a, b) => a + b, 0);
  return { planned: Object.keys(kinds).length ? n : null, kinds };
}

function journeysIn(dir: string): ProductIn['journeys'] {
  const skel = ls(dir, 'tests', 'journeys').filter((f) => f.endsWith('.ts'));
  if (!skel.length) return null;
  const done = skel.filter((f) => implemented(text(dir, 'tests', 'journeys', f) ?? '') || implemented(text(dir, 'src', 'journeys', f) ?? '')).length;
  return { total: skel.length, implemented: done, src: src('journeys', `${dir}/tests/journeys`) };
}

/**
 * The gaps in a FLOOR-GAPS.md: tables under "Open" and "Fixed" headings, or a list of "- topic (where): what" items, where
 * an item that says it was fixed, added or is now a standard part counts as fixed in the factory.
 */
export function gapsOf(md: string): { open: { order: string; missing: string }[]; fixed: { order: string; missing: string }[] } {
  const open = tableRows(md, /^#+\s*Open/i).map((c) => ({ order: c[0] ?? '', missing: c[1] ?? '' }));
  const fixed = tableRows(md, /^#+\s*Fixed/i).map((c) => ({ order: c[0] ?? '', missing: c[1] ?? '' }));
  for (const l of md.split('\n')) {
    const m = /^[-*]\s+(.+)$/.exec(l.trim());
    if (!m) continue;
    const body = m[1]!;
    // The first ": " outside parentheses ends the topic: "(factory: where)" belongs to it.
    let depth = 0;
    let cut = -1;
    for (let k = 0; k < body.length - 1 && cut < 0; k++) {
      const ch = body[k];
      if (ch === '(') depth += 1;
      else if (ch === ')') depth = Math.max(0, depth - 1);
      else if (ch === ':' && body[k + 1] === ' ' && depth === 0) cut = k;
    }
    const head = cut < 0 ? body : body.slice(0, cut);
    const item = { order: head.replace(/\s*\(.*\)\s*$/, '').trim(), missing: cut < 0 ? '' : body.slice(cut + 2).trim() };
    (/(^|[.;:]\s+)(Fixed|Added|Now)\b/.test(body) ? fixed : open).push(item);
  }
  return { open, fixed };
}

function gapsIn(dir: string): ProductIn['gaps'] {
  const md = text(dir, 'FLOOR-GAPS.md');
  if (md === null) return null;
  const g = gapsOf(md);
  return { open: g.open, fixed: g.fixed.length, fixedItems: g.fixed, src: src('floor gaps', `${dir}/FLOOR-GAPS.md`) };
}

/** The product's floor orders, each with the library blocks it builds from: its orders directory, or planned from the workspace as intent floor plan --workspace would. */
function ordersIn(build: string | null, ws: string): NonNullable<ProductIn['orders']> | null {
  if (build && ls(build, 'orders').some((f) => f.endsWith('.json'))) {
    const list = ls(build, 'orders')
      .filter((f) => f.endsWith('.json'))
      .flatMap((f) => {
        const o = json<{ id?: string; kind?: string; part?: string; blocks?: string[] }>(build, 'orders', f);
        return o?.id ? [{ id: o.id, kind: o.kind ?? 'unread', part: o.part ?? o.id, blocks: o.blocks ?? [] }] : [];
      });
    return { list, src: src('floor orders', `${build}/orders`) };
  }
  try {
    const r = release(load({ dir: at(ws) }) as never, { revision: 0 } as never) as { files: Record<string, string> };
    const bm = JSON.parse(r.files['build-manifest.json'] ?? '{"lines":[]}') as { lines: BomLine[] };
    const list = floorPlan(bm.lines, { pilot: true }).map((o) => ({ id: o.id, kind: o.kind, part: o.part, blocks: [...o.blocks] }));
    return list.length ? { list, src: src('floor plan, from the workspace (intent floor plan)', ws) } : null;
  } catch {
    return null;
  }
}

/**
 * A product's bill of materials, as the manifest works it out from the workspace: the library blocks it uses, the
 * parts made by hand and the reason each exists, and any hand-made part a block already answers (src/manifest.ts unanswered).
 */
function libraryIn(ws: string): NonNullable<ProductIn['library']> | null {
  try {
    const m = manifest(load({ dir: at(ws) }) as never);
    const used = [...new Set(m.lines.flatMap((l) => l.library.map((b) => b.name)))].sort();
    return {
      counts: { stock: m.counts.stock, modify: m.counts.modify, catalogued: m.counts['make: catalogued'], made: m.counts['make: new'] },
      used,
      made: m.lines.filter((l) => l.source === 'make: new').map((l) => ({ part: l.part.replace(/^Custom assembly:\s*/, ''), why: l.why.map((r) => r.text) })),
      covered: unanswered(m).map((x) => ({ part: x.part.replace(/^Custom assembly:\s*/, ''), block: x.block, answer: x.answer })),
      src: src('the manifest (src/manifest.ts), from the workspace', ws),
    };
  } catch {
    return null;
  }
}

/** The intake form put to the institution, and the reply applied to the workspace, if one is. */
function intakeIn(slug: string, ws: string): NonNullable<ProductIn['intake']> | null {
  const dir = `intent/factory/walks/${slug}/intake`;
  const form = json<{ id?: string; title?: string; for?: string; sections?: { title?: string; who?: string; items?: { id?: string }[] }[] }>(dir, 'form.json');
  if (!form?.id || !Array.isArray(form.sections)) return null;
  const kept = json<{ receivedAt?: string; submission?: { replies?: Record<string, unknown>; files?: unknown[] } }>(ws, 'intake', form.id, 'submission.json');
  const replies = kept?.submission?.replies ?? {};
  return {
    title: form.title ?? form.id,
    for: form.for ?? null,
    page: `/${slug}/intake`,
    sections: form.sections.map((x) => ({ title: x.title ?? '', who: x.who ?? '', items: x.items?.length ?? 0, answered: (x.items ?? []).filter((i) => i.id && i.id in replies).length })),
    reply: kept?.receivedAt ? { receivedAt: kept.receivedAt, files: kept.submission?.files?.length ?? 0 } : null,
    src: src('intake form', `${dir}/form.json`),
    replySrc: kept ? src('intake reply', `${ws}/intake/${form.id}/submission.json`) : null,
  };
}

const nameOf = (slug: string) => (slug.length <= 4 ? slug.toUpperCase() : slug[0]!.toUpperCase() + slug.slice(1));

function spendIn(ws: string): ProductIn['spend'] {
  return lines<{ usd?: number; at?: string; role?: string; model?: string }>(ws, 'agents', 'spend.jsonl')
    .filter((r) => typeof r.usd === 'number' && typeof r.at === 'string')
    .map((r) => ({ usd: r.usd!, at: r.at!, role: r.role ?? 'not recorded', model: r.model ?? 'not recorded' }));
}

function workspaceProduct(slug: string, rounds: number | null): ProductIn {
  const ws = `intent/factory/walks/${slug}/ws`;
  const readings = ls(ws, 'readings').map((f) => json<{ family?: string }>(ws, 'readings', f)?.family ?? 'unknown');
  let questions = 0;
  let title = nameOf(slug);
  try {
    const p = load({ dir: at(ws) });
    questions = p.questions.length;
    title = p.model.title || title;
  } catch {
    /* an unreadable workspace shows what its files show */
  }
  const history = lines<{ revision: number; ready: boolean }>(ws, 'history.jsonl');
  const signatures = lines<{ decision?: string }>(ws, 'agents', 'signatures.jsonl');
  const build = isDir(slug) && (has(slug, 'routing.md') || has(slug, 'floor.log.jsonl')) ? slug : null;
  const routingTitle = build ? /^# Routing: (.+?), revision/m.exec(text(build, 'routing.md') ?? '')?.[1] : undefined;
  let walk: ProductIn['walk'] = null;
  if (rounds !== null) {
    try {
      const { walked: w, edges } = walkWorkspace(at(ws), rounds);
      walk = { overall: w.review.overall, panel: w.review.panel.map((r) => ({ name: r.name, grade: r.grade })), people: w.review.people.map((r) => ({ name: r.name, grade: r.grade })), stops: w.stops.length, edges: edges.map((e) => ({ kind: e.kind, sides: e.sides })), src: src('the walk (intent walk)', ws) };
    } catch {
      walk = null;
    }
  }
  const plan = build ? plannedIn(build) : null;
  const log = build ? lines<FloorEntry>(build, 'floor.log.jsonl').filter((e) => typeof e.order === 'string' && typeof e.at === 'string') : [];
  return {
    slug,
    name: nameOf(slug),
    title: routingTitle ?? title,
    intent: { readings: readings.length, families: readings, questions, signed: history.some((h) => h.ready) || signatures.some((s) => s.decision === 'signed'), revisions: history.length, since: firstAt(ws), src: src('workspace', ws) },
    walk,
    research: has(ws, 'research.json') ? { brief: true, src: src('research brief', `${ws}/research.json`) } : null,
    floor: build && plan ? { planned: plan.planned, kinds: plan.kinds, log, src: src('routing', `${build}/${has(build, 'orders') ? 'orders' : 'routing.md'}`), logSrc: has(build, 'floor.log.jsonl') ? src('floor log', `${build}/floor.log.jsonl`) : null } : null,
    journeys: build ? journeysIn(build) : null,
    qa: null,
    release: null,
    inService: has('intent/factory/fleet/in-service', `${slug}.json`),
    gaps: build ? gapsIn(build) : null,
    orders: ordersIn(build, ws),
    library: libraryIn(ws),
    intake: intakeIn(slug, ws),
    spend: spendIn(ws),
    lastActivity: latest([lastAt(ws), build ? lastAt(build) : null, ...log.map((e) => e.at)]),
  };
}

const empty = (slug: string, name: string, title: string): ProductIn => ({ slug, name, title, intent: null, walk: null, research: null, floor: null, journeys: null, qa: null, release: null, inService: has('intent/factory/fleet/in-service', `${slug}.json`), gaps: null, spend: [], lastActivity: null });

/** Products at first article: a top-level directory with an oracle that names its reference system. */
function oracleProducts(taken: Set<string>): ProductIn[] {
  return ls('.')
    .filter((d) => !taken.has(d) && isDir(d) && isDir(d, 'oracle') && has(d, 'package.json'))
    .flatMap((d) => {
      const o = ls(d, 'oracle').filter((f) => f.endsWith('.json')).map((f) => ({ f, j: json<{ reference?: string; steps?: unknown[] }>(d, 'oracle', f) })).find((x) => x.j?.reference);
      if (!o) return [];
      const tests = ls(d, 'test').filter((f) => f.endsWith('.test.ts')).reduce((a, f) => a + ((text(d, 'test', f) ?? '').match(/^\s*(?:test|it)\(/gm)?.length ?? 0), 0);
      return [{ ...empty(d, nameOf(d), nameOf(d)), qa: { reference: o.j!.reference ?? null, steps: o.j!.steps?.length ?? 0, tests, since: firstAt(`${d}/oracle`), src: src('first article', `${d}/oracle/${o.f}`) }, journeys: journeysIn(d), lastActivity: lastAt(d) }];
    });
}

/** The reference product: served from docs/, with its evidence pages. */
function referenceProduct(): ProductIn[] {
  const page = text('docs', 'advocate.html');
  if (!page || !isDir('docs', 'reference')) return [];
  const title = /<title>([^<]+)<\/title>/.exec(page)?.[1]?.trim() ?? 'Reference';
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  return [{ ...empty(slug, title, `${title}, the reference product`), release: { releases: ls('intent/factory/releases').filter((f) => f.startsWith(slug)).length, served: '/reference', since: lastAt('docs/reference'), src: src('served build and evidence', 'docs/reference/factory') }, lastActivity: lastAt('docs/reference') }];
}

function exampleProducts(): ProductIn[] {
  return ls('intent/examples')
    .filter((d) => has('intent/examples', d, 'meta.json'))
    .map((d) => {
      const m = json<{ product?: string; state?: string }>('intent/examples', d, 'meta.json') ?? {};
      return { ...empty(`example-${d}`, m.product ?? d, m.product ?? d), example: true, intent: { readings: 0, families: [], questions: 0, signed: m.state === 'signed', revisions: 0, since: null, src: src('example', `intent/examples/${d}`) } };
    });
}

const DAY_MS = 86_400_000;

/** Each block's mutation results at a commit, read in one pass through git. */
function scoresAt(commits: readonly string[]): Map<string, { score: number; survived: number }[]> {
  const out = new Map<string, { score: number; survived: number }[]>();
  const want: { commit: string; sha: string }[] = [];
  for (const c of commits)
    for (const l of (git('ls-tree', '-r', c, '--', 'intent/eval/mutation') ?? '').split('\n')) {
      const m = /^\d+ blob ([0-9a-f]+)\t.+\.json$/.exec(l);
      if (m) want.push({ commit: c, sha: m[1]! });
    }
  if (!want.length) return out;
  let raw: Buffer;
  try {
    raw = execFileSync('git', ['cat-file', '--batch'], { cwd: ROOT, input: want.map((w) => w.sha).join('\n') + '\n', maxBuffer: 1 << 30, stdio: ['pipe', 'pipe', 'ignore'] });
  } catch {
    return out;
  }
  let at = 0;
  for (const w of want) {
    const nl = raw.indexOf(10, at);
    const size = Number(raw.subarray(at, nl).toString('utf8').split(' ')[2]);
    const body = raw.subarray(nl + 1, nl + 1 + size).toString('utf8');
    at = nl + 1 + size + 1;
    try {
      const j = JSON.parse(body) as { score?: number | null; survived?: number };
      if (typeof j.score === 'number') out.set(w.commit, [...(out.get(w.commit) ?? []), { score: j.score, survived: j.survived ?? 0 }]);
    } catch {
      /* a certificate that does not parse is not counted */
    }
  }
  return out;
}

/** The library: what the catalogue lists, what is built, what changed this week, and the mutation trend by day. */
export function libraryRecords(now: Date): NonNullable<Records['library']> {
  const cat = json<{ blocks?: { name: string }[] }>('intent/catalog/catalog.json')?.blocks ?? [];
  const built = ls('intent/blocks').filter((d) => has('intent/blocks', d, 'index.ts'));
  const since = new Date(now.getTime() - 7 * DAY_MS).toISOString();
  const week = new Set<string>();
  const fresh = new Set<string>();
  for (const l of (git('log', `--since=${since}`, '--format=', '--name-status', '--', 'intent/blocks') ?? '').split('\n')) {
    const m = /^([AMDR])\d*\t(?:\S+\t)?intent\/blocks\/([^/]+)\//.exec(l);
    if (!m || !built.includes(m[2]!)) continue;
    if (m[1] === 'A' && /\/index\.ts$/.test(l)) fresh.add(m[2]!);
    else if (m[1] === 'M' || m[1] === 'R') week.add(m[2]!);
  }
  // The trend: the last commit of each day that wrote a certificate, over the last fortnight.
  const days = new Map<string, string>();
  for (const l of (git('log', `--since=${new Date(now.getTime() - 14 * DAY_MS).toISOString()}`, '--format=%H %cI', '--', 'intent/eval/mutation') ?? '').split('\n')) {
    const [h, t] = l.split(' ');
    if (h && t && !days.has(t.slice(0, 10))) days.set(t.slice(0, 10), h);
  }
  const at = scoresAt([...days.values()]);
  const trend = [...days]
    .map(([day, c]) => {
      const xs = at.get(c) ?? [];
      const sorted = xs.map((x) => x.score).sort((a, b) => a - b);
      const median = sorted.length ? (sorted.length % 2 ? sorted[sorted.length >> 1]! : (sorted[(sorted.length >> 1) - 1]! + sorted[sorted.length >> 1]!) / 2) : null;
      return { day, measured: xs.length, certified: xs.filter((x) => x.score === 100 && x.survived === 0).length, median };
    })
    .filter((x) => x.measured)
    .sort((a, b) => a.day.localeCompare(b.day));
  return { catalogued: cat.length, built: built.length, extended: [...week].sort(), added: [...fresh].sort(), trend, src: src('block catalogue', 'intent/catalog/catalog.json'), trendSrc: src('mutation certificates, and their history', 'intent/eval/mutation') };
}

export function missionRecords(now = new Date(), night: Night = readNight()): Records {
  const lv = levers(ROOT);
  const rounds = lv.levers.maturityLoop.on ? lv.levers.maturityLoop.rounds : null;
  const walks = ls('intent/factory/walks').filter((d) => isDir('intent/factory/walks', d, 'ws', 'sources'));
  const products = [...walks.map((s) => workspaceProduct(s, rounds)), ...oracleProducts(new Set(walks)), ...referenceProduct(), ...exampleProducts()];

  const queueOpen = night.tasks.filter((t) => t.state === 'queued' || t.state === 'in work' || t.state === 'held').length;
  const plan = json<{ checked: string; seats: Record<string, string[]>; models: Record<string, { provider: string; family: string; price: { in: number; out: number } }> }>('intent/catalog/models.json') ?? { checked: '', seats: {}, models: {} };
  const famOf = (model: string) => plan.models[model]?.family ?? Object.values(plan.models).find((m) => (m as { model?: string }).model === model)?.family ?? 'unknown';
  const families = new Set(Object.values(plan.models).map((m) => m.family));

  const calls: Call[] = [];
  for (const s of walks) {
    const ws = `intent/factory/walks/${s}/ws`;
    for (const e of lines<{ at: string; session?: { role?: string; family?: string } }>(ws, 'agents', 'log.jsonl')) if (e.session?.family && families.has(e.session.family) && e.session.role) calls.push({ role: e.session.role, family: e.session.family, at: e.at });
    for (const r of spendIn(ws)) calls.push({ role: r.role, family: famOf(r.model), model: r.model, at: r.at });
  }
  for (const r of lines<{ model?: string; at?: string; role?: string; kind?: string }>('intent/factory/results.jsonl')) if (r.model) calls.push({ role: r.role ?? 'builder', family: famOf(r.model), model: r.model, at: r.at ?? '' });

  // The budget and the autonomy a person signed: the first workspace in priority that has a ledger.
  const ordered = [...walks].sort((a, b) => (lv.levers.priority.indexOf(a) + 1 || 1e9) - (lv.levers.priority.indexOf(b) + 1 || 1e9));
  const wsl = ordered.map((s) => `intent/factory/walks/${s}/ws`).find((ws) => isDir(ws, 'agents'));
  const ledger = wsl ? { dir: at(wsl, 'agents'), now: () => now.toISOString() } : null;
  const b = ledger ? budget(ledger) : { dailyUSD: 1, caseUSD: 0.25 };
  const signedBudget = ledger ? validActs(ledger, 'budget').at(-1) : undefined;
  const delegate = ledger ? validActs(ledger, 'delegate').at(-1) : undefined;
  const rules = json<{ branches?: Record<string, { stop_on?: string[]; required_checks?: string[] }> }>('control/live-rules.json');
  const people = json<{ people?: string[] }>('control/people.json');

  const stations = WORK_PATH.map((k) => area(k)).map((a) => ({ key: a.key, label: a.label, page: a.page }));
  return {
    schema: 'zthr-mission/1',
    builtAt: now.toISOString(),
    revision: git('rev-parse', '--short', 'HEAD'),
    stations,
    products,
    crew: { queue: queueOpen, oldest: night.tags.map((t) => t.raisedAt).filter(Boolean).sort()[0] ?? null, done: night.tasks.filter((t) => t.state === 'accepted').length, shifts: night.shifts.length, spentUSD: Number(night.shifts.reduce((a, s) => a + s.spentUSD, 0).toFixed(4)), runner: night.runner === 'live', src: src('work orders', 'intent/factory/queue') },
    blocks: night.scores.map((s) => ({ block: s.block, score: s.score, survived: s.survived })),
    plan: { seats: Object.fromEntries(Object.entries(plan.seats)), models: Object.fromEntries(Object.entries(plan.models).map(([k, m]) => [k, { provider: m.provider, family: m.family, price: { in: m.price.in, out: m.price.out } }])), checked: plan.checked, src: src('models and seats', 'intent/catalog/models.json') },
    calls,
    budget: { dailyUSD: b.dailyUSD, caseUSD: b.caseUSD, signedBy: signedBudget?.by ?? null, src: src(signedBudget ? 'signed budget act' : 'the default ceiling', signedBudget && wsl ? `${wsl}/agents/acts.jsonl` : 'intent/src/agents/cost.ts') },
    autonomy: { classII: delegate ? delegate.fields['classII'] === true : null, personActs: [...PERSON_ONLY], people: people?.people?.length ?? 0, src: src('what only a person does', 'intent/src/agents/duties.ts') },
    stopLine: { branches: Object.entries(rules?.branches ?? {}).map(([branch, r]) => ({ branch, stopOn: r.stop_on ?? [], required: (r.required_checks ?? []).map((c) => c.replace(/ \(app \d+\)$/, '')) })), src: src('branch rules', 'control/live-rules.json') },
    levers: lv,
    readers: READERS,
    library: libraryRecords(now),
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.stdout.write(`${JSON.stringify(missionRecords(), null, 1)}\n`);
