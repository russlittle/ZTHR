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
 * A package that is not signed and released can still be planned as a pilot: the orders say so, and nothing built
 * from them ships.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';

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

export function plan(lines: readonly BomLine[], opts: { pilot: boolean; library?: string }): Order[] {
  const lib = opts.library ?? LIBRARY;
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
    acceptance: [TYPECHECK, testsUnder('src/app')],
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
    return { id: idOf(l), seq: i + 1, kind, part: l.part, balloons: [...l.balloons], blocks, after: ['000-scaffold', ...after], mayEdit, journeys, acceptance, pilot: opts.pilot, prompt };
  })];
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

/** Read a package directory and write its orders and routing under the build directory. */
export function planPackage(pkgDir: string, into: string, pilot: boolean): Order[] {
  const bm = JSON.parse(readFileSync(join(pkgDir, 'build-manifest.json'), 'utf8')) as { lines: BomLine[] };
  const m = JSON.parse(readFileSync(join(pkgDir, 'manifest.json'), 'utf8')) as { title: string; revision: number; ready: boolean };
  const orders = plan(bm.lines, { pilot: pilot || !m.ready });
  // The journeys the orders are judged by live in the product, as the package wrote them; no order may change them.
  const journeys = join(pkgDir, 'tests', 'journeys');
  if (existsSync(journeys))
    for (const f of readdirSync(journeys)) {
      mkdirSync(join(into, 'tests', 'journeys'), { recursive: true });
      writeFileSync(join(into, 'tests', 'journeys', f), readFileSync(join(journeys, f)));
    }
  const dir = join(into, 'orders');
  mkdirSync(dir, { recursive: true });
  for (const o of orders) writeFileSync(join(dir, `${o.id}.json`), `${JSON.stringify(o, null, 2)}\n`);
  const counts = (['scaffold', 'wire', 'extend-block', 'make-block', 'make-part'] as const).map((k) => `| ${k} | ${orders.filter((o) => o.kind === k).length} |`);
  writeFileSync(
    join(into, 'routing.md'),
    `# Routing: ${m.title}, revision ${m.revision}${orders[0]?.pilot ? ' (pilot)' : ''}\n\n${routing(orders)}\n\n| Kind | Orders |\n| --- | --- |\n${counts.join('\n')}\n\n| Seq | Order | Kind | After |\n| --- | --- | --- | --- |\n${orders.map((o) => `| ${o.seq} | ${o.part} | ${o.kind} | ${o.after.join(', ') || '—'} |`).join('\n')}\n`,
  );
  return orders;
}

export interface Result {
  readonly order: string;
  readonly accepted: boolean;
  readonly failed: string | null;
  readonly at: string;
}

/**
 * Run each order not yet accepted whose prerequisites are, through the worker, then its acceptance. Never commits.
 * After every accepted order the product's generated docs are made again from the records, so they never trail
 * the product: the generator is passed in, and none is run when there is none.
 */
export function run(ordersDir: string, buildDir: string, worker: string | null, now: () => Date = () => new Date(), only: readonly string[] = [], regenerate: ((buildDir: string) => void) | null = null): Result[] {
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
  for (const o of orders) {
    if (accepted.has(o.id) || !o.after.every((a) => accepted.has(a)) || (only.length && !only.includes(o.id))) continue;
    if (!worker) {
      out.push({ order: o.id, accepted: false, failed: 'no worker: dry run', at: now().toISOString() });
      continue;
    }
    spawnSync('sh', ['-c', worker.replaceAll('{order}', join(ordersDir, `${o.id}.json`))], { cwd: buildDir, input: o.prompt, env: { ...process.env, FLOOR_ORDER: o.id, FLOOR_PROMPT: o.prompt }, stdio: ['pipe', 'inherit', 'inherit'] });
    const failed = o.acceptance.find((c) => spawnSync('sh', ['-c', withIntent(c)], { cwd: buildDir, stdio: 'ignore' }).status !== 0) ?? null;
    const r = { order: o.id, accepted: failed === null, failed, at: now().toISOString() };
    writeFileSync(log, `${JSON.stringify(r)}\n`, { flag: 'a' });
    out.push(r);
    if (failed === null) {
      accepted.add(o.id);
      regenerate?.(buildDir);
    }
  }
  return out;
}

/** A pilot straight from a workspace: the package is worked out, kept beside the build, and planned. Nothing is issued. */
export async function planWorkspace(wsDir: string, into: string): Promise<Order[]> {
  const { load } = await import('./workspace.ts');
  const { release } = await import('./release.ts');
  const r = release(load({ dir: wsDir } as never), { revision: 0 });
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
  return journeyImplementedIn((rel) => {
    const f = join(buildDir, rel);
    return existsSync(f) ? readFileSync(f, 'utf8') : null;
  }, journey);
}

/** The same judgement over any reader of the product's files, by path from the product directory; null is a missing file. */
export function journeyImplementedIn(read: (path: string) => string | null, journey: string): boolean {
  const own = read(journey);
  if (own !== null && implemented(own)) return true;
  const name = basename(journey);
  const impl = read(join('src', 'journeys', name));
  const index = read(join('src', 'journeys', 'index.ts'));
  if (impl === null || index === null || !implemented(impl)) return false;
  const stem = name.replace(/\.ts$/, '');
  const code = index.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
  return new RegExp(`from\\s+['"]\\./${stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.ts['"]`).test(code);
}

/** Whether a journey file implements its gauge: it exports something outside comments. A skeleton never counts. */
export function implemented(source: string): boolean {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
  return /^\s*export\s+(?:async\s+)?(?:function|const|default)\b/m.test(code);
}
