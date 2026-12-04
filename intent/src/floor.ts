/**
 * The factory floor: from a build package to work orders, and from work orders to evidence. It is the same loop the
 * mutation crews run, so anyone can drive it with any coding agent: each order says what to build, which balloons it
 * answers, which library blocks to build from, the only files it may touch, and the command that decides whether it
 * is done. A worker's say-so is never evidence; the acceptance command is.
 *
 *   intent floor plan --package releases/rev-N --into build/<product> [--pilot]
 *   intent floor run  --orders build/<product>/orders [--worker "<cmd>"]
 *
 * Routing follows make or buy. A standard assembly is wired in as it is. One that is extended, and a catalogued part
 * not built yet, is built in the block library first, held to its mutation floor, so every later product gets it.
 * A custom assembly is built in the product. The order is the bill of materials' find order, with everything a part
 * uses built before it.
 *
 * A package that is not signed and released can still be planned as a pilot: the orders say so, and the ship check
 * (shipCheck) refuses any pilot build.
 *
 * Acceptance is defined before the floor, by the manufacturing engineering station (station.ts), and locked in the
 * package's measurement/ folder. The floor copies it into the product, cites its hash on every order, and adds its
 * strict part acceptance to every order's commands; a worker's own tests count only in addition. The floor refuses:
 * a released package with no locked measurement setup; a setup that is not what its manifest locked; a line the setup
 * defines no acceptance for (no order is issued for it); an order that is not a pilot and cites no setup; and the
 * work of any worker who changes the locked setup.
 */
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verify } from './acceptance.ts';
import { auditOf, parseLog } from './fixtures/record.ts';
import { createHash } from 'node:crypto';
import { acceptedIn, floorText, work, type FloorSigner, type Order as FixturesOrder, type Worker as FixturesWorker } from './fixtures/floor.ts';
import type { PublicKey } from './governance/sshsig.ts';
import { MEASUREMENT, readSetup } from './station.ts';

export type OrderKind = 'scaffold' | 'wire' | 'extend-block' | 'make-block' | 'make-part';

export interface BomLine {
  readonly find: number;
  readonly part: string;
  readonly group?: string;
  readonly source: 'stock' | 'modify' | 'make: catalogued' | 'make: new';
  readonly library?: readonly string[];
  readonly uses?: readonly string[];
  readonly balloons: readonly number[];
  readonly journeys: readonly string[];
  readonly from?: string;
  readonly gives?: string;
}

export interface Order {
  readonly id: string;
  readonly seq: number;
  readonly kind: OrderKind;
  readonly part: string;
  readonly balloons: readonly number[];
  /** Library blocks to build from, or the block to extend or make. */
  readonly blocks: readonly string[];
  /** Orders that must be accepted first. */
  readonly after: readonly string[];
  /** The only paths the worker may change. */
  readonly mayEdit: readonly string[];
  /** Journey tests that must pass, from the package, which the worker may not change. */
  readonly journeys: readonly string[];
  /** Run from the build directory; exit 0 is acceptance. */
  readonly acceptance: readonly string[];
  readonly pilot: boolean;
  readonly prompt: string;
  /** The locked measurement setup the order is accepted against: its hash, and the part's acceptance in it. */
  readonly measurement?: { readonly setup: string; readonly part: string; readonly criteria: number };
}

/** What the floor knows of a locked setup when it plans: its hash, and each line's acceptance by find number. */
export interface SetupView {
  readonly setup: string;
  readonly parts: ReadonlyMap<number, { readonly id: string; readonly criteria: number }>;
}

/** The command that runs a part's locked acceptance; pending criteria fail it. */
export const partAcceptance = (part: string) => `ACCEPTANCE=strict node --test ${MEASUREMENT}acceptance/parts/${part}.test.ts`;
/** The command that checks the setup is exactly what was locked. */
export const SETUP_HOLDS = `node ${MEASUREMENT}acceptance/run.ts`;

/** Lines the setup defines no acceptance for: the floor issues no order for them. */
export function refusedLines(lines: readonly BomLine[], setup: SetupView): BomLine[] {
  return lines.filter((l) => !(setup.parts.get(l.find)?.criteria ?? 0));
}

const KIND: Record<BomLine['source'], OrderKind> = { stock: 'wire', modify: 'extend-block', 'make: catalogued': 'make-block', 'make: new': 'make-part' };
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || 'part';

const WHAT: Record<OrderKind, string> = {
  scaffold: 'Make the product’s skeleton from the package: its package.json and tsconfig, the app entry that every part plugs into, the settings it reads (spec-sheet.json and connections.json say which), and src/journeys/index.ts exporting each journey as it is built. No feature yet: every part comes after this.',
  wire: 'Wire the standard assembly in as it is: configure it, never change it. If it does not fit, stop and say why; that is a finding for product engineering.',
  'extend-block': 'Extend the library block so it does what this part needs, without changing what it already does. The extension goes back to the library: its tests and its mutation floor come with it.',
  'make-block': 'Make the catalogued part once, to the catalogue’s spec, as a library block with its tests, held to a mutation floor. Every later product gets it.',
  'make-part': 'Make the custom assembly for this product from the library blocks listed, and nothing the library already does by hand.',
};

/** The work orders for one build manifest, in build order. */
/** Where the block library is, from the build directory: a product built beside the factory reaches it at ../intent/blocks. */
export const LIBRARY = '../intent/blocks';
/** A product built beside the factory typechecks with the factory's own compiler. */
export const TYPECHECK = 'npx --prefix ../intent tsc --noEmit -p .';
/** node --test takes files, not a folder: every test file under a path. */
const testsUnder = (dir: string) => `node --test "${dir}/**/*.test.ts"`;

export function plan(all: readonly BomLine[], opts: { pilot: boolean; library?: string; setup?: SetupView }): Order[] {
  const lib = opts.library ?? LIBRARY;
  const setup = opts.setup;
  // With a locked setup, a line it defines no acceptance for gets no order.
  const lines = setup ? all.filter((l) => !refusedLines([l], setup).length) : all;
  const byPart = new Map(lines.map((l) => [l.part, l]));
  const idOf = (l: BomLine) => `${String(l.find).padStart(3, '0')}-${slug(l.part)}`;
  // Build order: find order, with every part a line uses placed before it. Cycles fall back to find order.
  const done = new Set<string>();
  const order: BomLine[] = [];
  const visit = (l: BomLine, path: Set<string>) => {
    if (done.has(l.part) || path.has(l.part)) return;
    path.add(l.part);
    for (const u of l.uses ?? []) {
      const d = byPart.get(u);
      if (d) visit(d, path);
    }
    done.add(l.part);
    order.push(l);
  };
  for (const l of [...lines].sort((a, b) => a.find - b.find)) visit(l, new Set());
  const scaffold: Order = {
    id: '000-scaffold',
    seq: 0,
    kind: 'scaffold',
    part: 'Product skeleton',
    balloons: [],
    blocks: [],
    after: [],
    mayEdit: ['package.json', 'tsconfig.json', 'src/app/**', 'src/journeys/index.ts', 'README.md'],
    journeys: [],
    acceptance: [...(setup ? [SETUP_HOLDS] : []), TYPECHECK, testsUnder('src/app')],
    pilot: opts.pilot,
    prompt: [
      `${opts.pilot ? 'PILOT BUILD: the package is not signed and released. Build it to learn; nothing built from this order ships.\n\n' : ''}Order 000-scaffold: the product skeleton.`,
      'Make the product’s skeleton from the package: its package.json and tsconfig, the app entry that every part plugs into, the settings it reads (spec-sheet.json and connections.json in the package say which), and src/journeys/index.ts exporting each journey as it is built. No feature yet: every part comes after this.',
      'You may change only: package.json, tsconfig.json, src/app/**, src/journeys/index.ts, README.md.',
      `It is done when every acceptance command exits 0, run from the build directory:\n  ${TYPECHECK}\n  ${testsUnder('src/app')}`,
    ].join('\n\n'),
  };
  return [scaffold, ...order.map((l, i) => {
    const kind = KIND[l.source];
    const blocks = [...(l.library ?? [])];
    const block = blocks[0] ?? slug(l.part);
    const mayEdit = kind === 'wire' ? ['src/wiring/**'] : kind === 'make-part' ? [`src/parts/${slug(l.part)}/**`] : [`${lib}/${block}/**`];
    const journeys = l.journeys.map((j) => `tests/journeys/${j}.ts`);
    const acceptance = [
      TYPECHECK,
      ...(kind === 'extend-block' || kind === 'make-block' ? [`node --test ${lib}/${block}/${block}.test.ts`, `(cd ${lib}/../.. && node tools/mutation/run.ts ${block})`] : []),
      ...(kind === 'make-part' ? [testsUnder(`src/parts/${slug(l.part)}`)] : []),
      // A journey skeleton exports nothing and would pass any test run; the floor checks it is implemented, QA runs it.
      ...journeys.map((j) => `intent floor journey ${j}`),
      // The locked acceptance, set before any code: the setup holds, then every criterion of the part passes.
      ...(setup ? [SETUP_HOLDS, partAcceptance(setup.parts.get(l.find)!.id)] : []),
    ];
    const after = (l.uses ?? []).map((u) => byPart.get(u)).filter((d): d is BomLine => !!d).map(idOf);
    const prompt = [
      `${opts.pilot ? 'PILOT BUILD: the package is not signed and released. Build it to learn; nothing built from this order ships.\n\n' : ''}Order ${idOf(l)}: ${l.part}.`,
      WHAT[kind],
      l.gives ? `It gives: ${l.gives}.` : '',
      l.balloons.length ? `It answers balloons ${l.balloons.join(', ')} on the schematic (schematic.md in the package); build to their words, not around them.` : 'It is inherited by every product: no balloon calls for it, the baseline does.',
      blocks.length ? `Build from the library blocks: ${blocks.join(', ')}.` : '',
      `You may change only: ${mayEdit.join(', ')}. The journeys and gauges come from the package and are not yours to change.`,
      `It is done when every acceptance command exits 0, run from the build directory:\n${acceptance.map((a) => `  ${a}`).join('\n')}`,
    ]
      .filter(Boolean)
      .join('\n\n');
    // Every part plugs into the skeleton, so every order waits for it.
    const measurement = setup ? { setup: setup.setup, part: setup.parts.get(l.find)!.id, criteria: setup.parts.get(l.find)!.criteria } : undefined;
    if (mayEdit.some((m) => m.startsWith(MEASUREMENT) || m.startsWith('tests/'))) throw new Error(`order ${idOf(l)} would let its worker change what judges it`);
    return { id: idOf(l), seq: i + 1, kind, part: l.part, balloons: [...l.balloons], blocks, after: ['000-scaffold', ...after], mayEdit, journeys, acceptance, pilot: opts.pilot, prompt, ...(measurement ? { measurement } : {}) };
  })].map((o) => (o.kind === 'scaffold' && setup ? { ...o, measurement: { setup: setup.setup, part: '000-scaffold', criteria: 0 } } : o));
}

/** The routing as a picture: how many orders of each kind, and the order they run in. */
export function routing(orders: readonly Order[]): string {
  const n = (k: OrderKind) => orders.filter((o) => o.kind === k).length;
  return [
    '```mermaid',
    'flowchart LR',
    '  pkg["Build package"] --> sk["Product skeleton<br><small>' + n('scaffold') + ' order</small>"]',
    '  sk --> w["Wire standard assemblies<br><small>' + n('wire') + ' orders</small>"]',
    '  sk --> e["Extend library blocks<br><small>' + n('extend-block') + ' orders</small>"]',
    '  sk --> m["Make catalogued blocks<br><small>' + n('make-block') + ' orders</small>"]',
    '  e --> lib["Block library, held to mutation floors"]',
    '  m --> lib',
    '  lib --> p["Make custom assemblies<br><small>' + n('make-part') + ' orders</small>"]',
    '  w --> p',
    '  p --> j["Journeys from the package pass"]',
    '```',
  ].join('\n');
}

/** Where the floor keeps what no worker may write: the orders it cut, the build's record, its signed log. */
export const floorDir = (into: string): string => `${resolve(into)}.floor`;

/**
 * Read a package directory and write its orders and routing. With a locked setup, the orders, the build's record and
 * the log go beside the build, outside the working copy the worker is given (floorDir), and the build is a git
 * working copy the fixtures floor can diff.
 */
export function planPackage(pkgDir: string, into: string, pilot: boolean, o: { people?: string | null } = {}): Order[] {
  const bm = JSON.parse(readFileSync(join(pkgDir, 'build-manifest.json'), 'utf8')) as { lines: BomLine[] };
  const m = JSON.parse(readFileSync(join(pkgDir, 'manifest.json'), 'utf8')) as { title: string; revision: number; ready: boolean };
  // The measurement is set up before manufacturing: a released package without its locked setup is refused.
  const hasSetup = existsSync(join(pkgDir, MEASUREMENT, 'manifest.json'));
  if (!hasSetup && !(pilot || !m.ready)) throw new Error(`refused: ${pkgDir} carries no locked measurement setup (${MEASUREMENT}), so no order's acceptance is defined; run the station on the release first`);
  const s = hasSetup ? readSetup(pkgDir, o.people ?? null) : null;
  const setup: SetupView | undefined = s ? { setup: s.setup, parts: new Map(s.parts.map((p) => [p.find, { id: p.id, criteria: p.criteria.length + (p.journeys === 'all' ? 1 : p.journeys.length) }])) } : undefined;
  // A draft setup (unsigned, a signature that does not verify at the base, or gaps) builds only a pilot.
  const isPilot = pilot || !m.ready || (s !== null && s.status !== 'released');
  const orders = plan(bm.lines, { pilot: isPilot, ...(setup ? { setup } : {}) });
  const refused = setup ? refusedLines(bm.lines, setup) : [];
  mkdirSync(into, { recursive: true });
  if (s) {
    cpSync(join(pkgDir, MEASUREMENT), join(into, MEASUREMENT), { recursive: true });
    if (spawnSync('git', ['rev-parse', '--git-dir'], { cwd: into }).status !== 0) spawnSync('git', ['init', '-q'], { cwd: into });
  }
  // The journeys the orders are judged by live in the product, as the package wrote them; no order may change them.
  const journeys = join(pkgDir, 'tests', 'journeys');
  if (existsSync(journeys))
    for (const f of readdirSync(journeys)) {
      mkdirSync(join(into, 'tests', 'journeys'), { recursive: true });
      writeFileSync(join(into, 'tests', 'journeys', f), readFileSync(join(journeys, f)));
    }
  const dir = s ? join(floorDir(into), 'orders') : join(into, 'orders');
  mkdirSync(dir, { recursive: true });
  // A new plan replaces the last: an order the package no longer asks for, or one renumbered, does not linger.
  for (const f of readdirSync(dir)) if (f.endsWith('.json')) rmSync(join(dir, f));
  for (const x of orders) writeFileSync(join(dir, `${x.id}.json`), `${JSON.stringify(x, null, 2)}\n`);
  if (s) writeFileSync(join(floorDir(into), 'build.json'), `${JSON.stringify({ title: m.title, revision: m.revision, setup: s.setup, datum: s.datum, status: s.status, why: s.why, pilot: isPilot, orders: orders.map((x) => x.id) }, null, 2)}\n`);
  const counts = (['scaffold', 'wire', 'extend-block', 'make-block', 'make-part'] as const).map((k) => `| ${k} | ${orders.filter((x) => x.kind === k).length} |`);
  writeFileSync(
    join(into, 'routing.md'),
    `# Routing: ${m.title}, revision ${m.revision}${orders[0]?.pilot ? ' (pilot)' : ''}\n\n${routing(orders)}\n\n| Kind | Orders |\n| --- | --- |\n${counts.join('\n')}\n\n| Seq | Order | Kind | After |\n| --- | --- | --- | --- |\n${orders.map((x) => `| ${x.seq} | ${x.part} | ${x.kind} | ${x.after.join(', ') || '—'} |`).join('\n')}\n${
      s ? `\nAccepted against the locked measurement setup \`${s.setup.slice(0, 16)}\` (${s.status}).\n` : '\nNo locked measurement setup: a pilot. It cannot pass the ship check.\n'
    }${refused.length ? `\n## Refused: no acceptance defined in the locked setup\n\n${refused.map((l) => `- ${l.find}: ${l.part}`).join('\n')}\n` : ''}`,
  );
  return orders;
}

export interface Result {
  readonly order: string;
  readonly accepted: boolean;
  readonly failed: string | null;
  readonly at: string;
}

/** Run each order not yet accepted whose prerequisites are, through the worker, then its acceptance. Never commits. */
export function run(ordersDir: string, buildDir: string, worker: string | null, now: () => Date = () => new Date(), only: readonly string[] = []): Result[] {
  const log = join(buildDir, 'floor.log.jsonl');
  const accepted = new Set(
    existsSync(log)
      ? readFileSync(log, 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((l) => JSON.parse(l) as Result)
          .filter((r) => r.accepted)
          .map((r) => r.order)
      : [],
  );
  const orders = readdirSync(ordersDir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => JSON.parse(readFileSync(join(ordersDir, f), 'utf8')) as Order);
  const out: Result[] = [];
  const refuse = (o: Order, failed: string) => {
    const r = { order: o.id, accepted: false, failed, at: now().toISOString() };
    writeFileSync(log, `${JSON.stringify(r)}\n`, { flag: 'a' });
    out.push(r);
  };
  for (const o of orders) {
    if (accepted.has(o.id) || !o.after.every((a) => accepted.has(a)) || (only.length && !only.includes(o.id))) continue;
    // Only a pilot, which never ships, may run without acceptance defined in a locked setup.
    if (!o.pilot && !o.measurement) {
      refuse(o, 'refused: its acceptance is not defined in a locked measurement setup');
      continue;
    }
    // An order cut against a setup is judged only by the locked floor, whose log and orders no worker can reach.
    if (o.measurement) {
      refuse(o, 'refused: an order cut against a measurement setup is judged by the locked floor (intent floor run --into <build>), not here');
      continue;
    }
    if (!worker) {
      out.push({ order: o.id, accepted: false, failed: 'no worker: dry run', at: now().toISOString() });
      continue;
    }
    spawnSync('sh', ['-c', worker.replaceAll('{order}', join(ordersDir, `${o.id}.json`))], { cwd: buildDir, input: o.prompt, env: { ...process.env, FLOOR_ORDER: o.id, FLOOR_PROMPT: o.prompt }, stdio: ['pipe', 'inherit', 'inherit'] });
    const failed = o.acceptance.find((c) => spawnSync('sh', ['-c', withIntent(c)], { cwd: buildDir, stdio: 'ignore' }).status !== 0) ?? null;
    const r = { order: o.id, accepted: failed === null, failed, at: now().toISOString() };
    writeFileSync(log, `${JSON.stringify(r)}\n`, { flag: 'a' });
    out.push(r);
    if (failed === null) accepted.add(o.id);
  }
  return out;
}

/** The fixtures floor's order for one of ours: the files it may change, the part it makes, the tests the floor runs. */
export function lockedOrder(o: Order, datum: string): FixturesOrder | null {
  if (o.kind === 'extend-block' || o.kind === 'make-block') return null;
  const folder = (m: string) => (m.endsWith('/**') ? `${m.slice(0, -2)}` : m);
  const main = o.kind === 'scaffold' ? 'src/app/index.ts' : o.kind === 'wire' ? `src/wiring/${slug(o.part)}.ts` : `src/parts/${slug(o.part)}/index.ts`;
  // Type strictness is the factory's (its tsconfig is control plane), so the skeleton does not write its own.
  const mayEdit = o.kind === 'wire' ? [main, `src/wiring/${slug(o.part)}.test.ts`] : o.mayEdit.map(folder).filter((m) => m !== 'tsconfig.json');
  const tests = o.kind === 'scaffold' ? ['src/app/index.test.ts'] : [`${MEASUREMENT}acceptance/parts/${o.measurement!.part}.test.ts`];
  return {
    id: o.id,
    product: 'build',
    intent: datum,
    kind: 'make-part',
    mayEdit,
    tests,
    part: [main],
    acceptance: [['node', `${MEASUREMENT}acceptance/run.ts`], ...(o.kind === 'scaffold' ? [] : [['sh', '-c', partAcceptance(o.measurement!.part)]])],
  };
}

/** The build record and every order, by hash: what the floor seals in its signed log before any worker runs. */
export function sealOf(into: string): string {
  const fd = floorDir(into);
  const h = createHash('sha256');
  h.update(readFileSync(join(fd, 'build.json')));
  const od = join(fd, 'orders');
  for (const f of (existsSync(od) ? readdirSync(od) : []).sort()) h.update(`\0${f}\0`).update(readFileSync(join(od, f)));
  return h.digest('hex');
}

/**
 * The seal in the floor's signed log, verified: the log must hold, every entry carry the floor's signature, and the
 * first entry be the plan's seal. 'none' when there is no log yet.
 */
async function sealIn(log: string, keys: readonly PublicKey[]): Promise<{ state: 'none' } | { state: 'broken'; why: string } | { state: 'sealed'; seal: string }> {
  if (!existsSync(log)) return { state: 'none' };
  const v = await acceptedIn(log, 'build', keys);
  if (v.state === 'not run') return { state: 'broken', why: v.why };
  const first = parseLog(readFileSync(log, 'utf8'))[0];
  const seal = (first?.detail as { seal?: string } | undefined)?.seal;
  if (!first || first.action !== 'plan' || first.target !== 'build' || !seal) return { state: 'broken', why: 'the log does not begin with the floor’s seal of the plan' };
  return { state: 'sealed', seal };
}

export interface LockedResult {
  readonly order: string;
  readonly accepted: boolean;
  readonly why: readonly string[];
}

/**
 * The locked floor: every order cut against a setup, judged by the fixtures floor (src/fixtures/floor.ts, PR #48's
 * gates): the worker's changes inside the working copy must stay inside its order's files (so it cannot touch
 * another order's files or the setup), the floor runs the tests itself, a to-do is never a pass, a planted defect in
 * the part must be caught, and the verdict goes to a chained log beside the build, every entry signed with the
 * floor's key. The build record and the orders sit beside the working copy, where a worker running as the same user
 * could still write them: they are sealed in that signed log before any worker runs, and a seal that no longer
 * matches refuses every order and the ship check. Library work (extending or making a block) is not a product order:
 * it is refused here, and admitted by the library's own gates.
 */
export async function runLocked(into: string, worker: FixturesWorker, o: { signer: FloorSigner; keys: readonly PublicKey[]; now?: () => Date; only?: readonly string[] }): Promise<LockedResult[]> {
  const fd = floorDir(into);
  const build = JSON.parse(readFileSync(join(fd, 'build.json'), 'utf8')) as { setup: string; datum: string; orders: string[] };
  const log = join(fd, 'log.jsonl');
  const out: LockedResult[] = [];
  // Seal the plan in the signed log before any worker runs; from then on, a build record or order that moved is refused.
  const seal = await sealIn(log, o.keys);
  if (seal.state === 'none') {
    const detail = { seal: sealOf(into) };
    const signed = o.signer(floorText('0'.repeat(64), 'plan', 'build', detail));
    await auditOf(log, o.now).record({ actor: 'floor', action: 'plan', target: 'build', detail: { ...detail, by: signed.by, signature: signed.signature } });
  } else if (seal.state === 'broken') return build.orders.map((id) => ({ order: id, accepted: false, why: [`refused: ${seal.why}`] }));
  else if (seal.seal !== sealOf(into)) return build.orders.map((id) => ({ order: id, accepted: false, why: ['refused: the build record or an order changed since the floor sealed them'] }));
  const done = async (id: string) => (await acceptedIn(log, id, o.keys)).state === 'pass';
  for (const id of build.orders) {
    const order = JSON.parse(readFileSync(join(fd, 'orders', `${id}.json`), 'utf8')) as Order;
    if (order.measurement?.setup !== build.setup) {
      out.push({ order: id, accepted: false, why: ['refused: the order does not cite the build’s locked setup'] });
      continue;
    }
    if ((o.only?.length && !o.only.includes(id)) || (await done(id))) continue;
    let ready = true;
    for (const a of order.after) if (!(await done(a))) ready = false;
    if (!ready) continue;
    const v = verify(join(into, MEASUREMENT));
    if (!v.ok || v.setup !== build.setup) {
      out.push({ order: id, accepted: false, why: [`refused: the setup in the build is not the locked one (${v.problems.slice(0, 2).join('; ') || String(v.setup).slice(0, 12)})`] });
      continue;
    }
    const fo = lockedOrder(order, build.datum);
    if (!fo) {
      out.push({ order: id, accepted: false, why: ['refused: library work is admitted by the library’s own gates, not as a product order'] });
      continue;
    }
    const r = await work(fo, { repo: into, log, worker, signer: o.signer, ...(o.now ? { now: o.now } : {}) });
    out.push({ order: id, accepted: r.accepted, why: r.why });
  }
  return out;
}

/**
 * Whether a build may ship: only one planned from a released setup whose signature verifies at the base, with the
 * setup in the build still the locked one, and every order accepted in the floor's verified log. A pilot never ships.
 */
export async function shipCheck(into: string, keys: readonly PublicKey[]): Promise<{ ok: boolean; why: string[] }> {
  const fd = floorDir(into);
  if (!existsSync(join(fd, 'build.json'))) return { ok: false, why: ['no locked build record: the build was not planned from a locked measurement setup'] };
  const b = JSON.parse(readFileSync(join(fd, 'build.json'), 'utf8')) as { setup: string; status: string; pilot: boolean; orders: string[] };
  const why: string[] = [];
  const seal = await sealIn(join(fd, 'log.jsonl'), keys);
  if (seal.state !== 'sealed') why.push(seal.state === 'none' ? 'the floor never sealed this build' : `the floor's log does not hold: ${seal.why}`);
  else if (seal.seal !== sealOf(into)) why.push('the build record or an order changed since the floor sealed them');
  if (!b.orders.length) why.push('a build with no orders is not a build');
  if (b.pilot || b.status !== 'released') why.push(`a pilot build (setup ${b.status}) never ships`);
  const v = verify(join(into, MEASUREMENT));
  if (!v.ok || v.setup !== b.setup) why.push('the setup in the build is not the locked one');
  for (const id of b.orders) {
    const a = await acceptedIn(join(fd, 'log.jsonl'), id, keys);
    if (a.state !== 'pass') why.push(`${id}: ${a.why}`);
  }
  return { ok: why.length === 0, why };
}

/** A pilot straight from a workspace: the package is worked out, kept beside the build, and planned. Nothing is issued. */
export async function planWorkspace(wsDir: string, into: string): Promise<Order[]> {
  const { load } = await import('./workspace.ts');
  const { engineer } = await import('./station.ts');
  // The station sets up the measurement first, unsigned: a draft, so the pilot is still judged by locked criteria.
  const r = engineer(load({ dir: wsDir } as never), { revision: 0 });
  const pkg = join(into, 'package');
  for (const [f, text] of Object.entries(r.files)) {
    mkdirSync(join(pkg, f, '..'), { recursive: true });
    writeFileSync(join(pkg, f), text);
  }
  return planPackage(pkg, into, true);
}

const CLI = fileURLToPath(new URL('./cli.ts', import.meta.url));

/** An acceptance command that starts with `intent` runs this factory's own command line, installed on the path or not. */
export function withIntent(command: string, cli = CLI): string {
  return command.replace(/^intent(?=\s)/, `node ${JSON.stringify(cli)}`);
}

/**
 * Whether the journey a package wrote is implemented in the product. The package's file under tests/journeys stays
 * the skeleton it was written as; the product implements it in src/journeys under the same name and exports it
 * from src/journeys/index.ts. Either the package file itself or that implementation counts; a skeleton never does.
 */
export function journeyImplemented(buildDir: string, journey: string): boolean {
  const own = join(buildDir, journey);
  if (existsSync(own) && implemented(readFileSync(own, 'utf8'))) return true;
  const name = basename(journey);
  const impl = join(buildDir, 'src', 'journeys', name);
  const index = join(buildDir, 'src', 'journeys', 'index.ts');
  if (!existsSync(impl) || !existsSync(index) || !implemented(readFileSync(impl, 'utf8'))) return false;
  const stem = name.replace(/\.ts$/, '');
  const code = readFileSync(index, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
  return new RegExp(`from\\s+['"]\\./${stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.ts['"]`).test(code);
}

/** Whether a journey file implements its gauge: it exports something outside comments. A skeleton never counts. */
export function implemented(source: string): boolean {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
  return /^\s*export\s+(?:async\s+)?(?:function|const|default)\b/m.test(code);
}
