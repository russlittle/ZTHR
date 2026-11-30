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
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, delimiter, dirname, join, posix, relative, resolve, sep } from 'node:path';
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
  /** Run from the build directory by the runner; every one must exit 0, at least one test must run. */
  readonly acceptance: readonly string[];
  /** Folders (or files) whose code the acceptance must call: the part made, or the block wired and the wiring that uses it. */
  readonly exercises?: readonly string[];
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
    exercises: ['src/app'],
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
      // A wiring is proved by a test that imports the wiring and calls the block through it, never by the typecheck alone.
      ...(kind === 'wire' ? blocks.map((b) => `node --test src/wiring/${b}.test.ts`) : []),
      // A journey skeleton exports nothing and would pass any test run; the floor runs the journey and checks it calls the part.
      ...journeys.map((j) => `intent floor journey ${j}`),
    ];
    const exercises = kind === 'wire' ? ['src/wiring', ...blocks.map((b) => `${lib}/${b}`)] : kind === 'make-part' ? [`src/parts/${slug(l.part)}`] : [`${lib}/${block}`];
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
    return { id: idOf(l), seq: i + 1, kind, part: l.part, balloons: [...l.balloons], blocks, after: ['000-scaffold', ...after], mayEdit, journeys, acceptance, exercises, pilot: opts.pilot, prompt };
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
  sealOrders(dir);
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
  /** The first reason it was refused, or null. */
  readonly failed: string | null;
  readonly at: string;
  /** Every reason it was refused. */
  readonly refused?: readonly string[];
}

/** One acceptance command as the runner ran it: what it was, how it exited, how many tests it ran, and a digest of what it printed. */
export interface CommandRecord {
  readonly cmd: string;
  readonly status: number | null;
  readonly tests: number;
  readonly digest: string;
}

/** A log record, written only by the runner, sealed with a key the worker never sees. */
export interface FloorRecord {
  readonly order: string;
  readonly product: string;
  readonly mode: 'run' | 'check';
  /** The sha256 of the order file the runner read: the order it judged. */
  readonly orderDigest: string;
  readonly before: string;
  readonly after: string;
  /** Paths the worker changed, relative to the build directory. */
  readonly changed: readonly string[];
  readonly worker: { readonly cmd: string; readonly status: number | null; readonly family: string } | null;
  readonly commands: readonly CommandRecord[];
  readonly tests: number;
  /** What the order had to exercise, and what it did. */
  readonly exercised: Readonly<Record<string, boolean>>;
  /** The sha256 over every command's digest: the evidence, in one value. */
  readonly digest: string;
  readonly accepted: boolean;
  readonly refused: readonly string[];
  readonly at: string;
  readonly seal: string;
}

export interface RunOptions {
  /** Where the runner keeps its log: outside the build directory. */
  readonly log?: string;
  /** The key the log and the orders are sealed with; never passed to the worker. */
  readonly key?: string;
  /** The factory (intent) directory, where accepted custom parts are offered back to the library. */
  readonly factory?: string;
  /** The worker's model family, recorded with every attempt. */
  readonly family?: string;
  /**
   * For a check with no worker (CI): an order counts as sealed when it is exactly as committed, with no change in the
   * working tree, since no worker ran to change it. A run with a worker never takes this.
   */
  readonly committed?: boolean;
}

const sha256 = (b: string | Buffer) => createHash('sha256').update(b).digest('hex');
const sealOf = (key: string, body: unknown) => createHmac('sha256', key).update(JSON.stringify(body)).digest('hex');

/** The runner's key: FLOOR_LOG_KEY, or one kept outside every repository, made on first use. The worker is never given it. */
export function floorKey(): string {
  const env = process.env['FLOOR_LOG_KEY'];
  if (env) return env;
  const p = join(homedir(), '.config', 'zthr', 'floor.key');
  if (!existsSync(p)) {
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, randomBytes(32).toString('hex'), { mode: 0o600 });
  }
  return readFileSync(p, 'utf8').trim();
}

/** Seal the orders a planner wrote: a worker that edits an order's acceptance edits an order the runner no longer runs. */
export function sealOrders(ordersDir: string, key: string = floorKey()): void {
  const orders = Object.fromEntries(
    readdirSync(ordersDir)
      .filter((f) => f.endsWith('.json') && f !== 'index.json')
      .sort()
      .map((f) => [f.replace(/\.json$/, ''), sha256(readFileSync(join(ordersDir, f)))]),
  );
  writeFileSync(join(ordersDir, 'index.json'), `${JSON.stringify({ orders, seal: sealOf(key, orders) }, null, 2)}\n`);
}

/** Where the runner keeps a product's log when none is named: in the factory beside it, never in the build directory. */
export function defaultLog(buildDir: string): string {
  const b = resolve(buildDir);
  const factory = join(dirname(b), 'intent');
  return existsSync(factory) ? join(factory, 'factory', 'floor', `${basename(b)}.log.jsonl`) : join(dirname(b), '.floor', `${basename(b)}.log.jsonl`);
}

/** A glob from an order's mayEdit as a pattern: ** crosses folders, * does not. */
const globRe = (g: string) =>
  new RegExp(`^${posix.normalize(g).replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*\*/g, '\u0000').replace(/\*/g, '[^/]*').replace(/\u0000/g, '.*')}$`);
export const mayChange = (path: string, mayEdit: readonly string[]): boolean => mayEdit.some((g) => globRe(g).test(posix.normalize(path)));

const SKIP = new Set(['node_modules', '.git']);
interface Snapshot { readonly tree: string; readonly head: string; readonly top: string | null; readonly files: ReadonlyMap<string, string> }

/** What the tree is now: in git, HEAD plus every changed or untracked file's content; outside git, every file under the build directory. */
export function snapshot(buildDir: string): Snapshot {
  const b = resolve(buildDir);
  const top = spawnSync('git', ['-C', b, 'rev-parse', '--show-toplevel'], { encoding: 'utf8' });
  const files = new Map<string, string>();
  const hashOf = (p: string) => (existsSync(p) && statSync(p).isFile() ? sha256(readFileSync(p)) : 'gone');
  if (top.status === 0) {
    const root = top.stdout.trim();
    const head = spawnSync('git', ['-C', root, 'rev-parse', '-q', '--verify', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
    const st = spawnSync('git', ['-C', root, 'status', '--porcelain=v1', '-z', '--untracked-files=all'], { encoding: 'utf8', maxBuffer: 1 << 28 }).stdout.split('\0');
    for (let i = 0; i < st.length; i++) {
      const e = st[i]!;
      if (e.length < 4) continue;
      const xy = e.slice(0, 2);
      const p = e.slice(3);
      files.set(p, `${xy}:${hashOf(join(root, p))}`);
      if (xy[0] === 'R' || xy[0] === 'C') files.set(st[++i]!, `${xy}:moved`);
    }
    const tree = sha256(`${head}\n${[...files].sort().map(([p, h]) => `${p}\0${h}`).join('\n')}`);
    return { tree, head, top: root, files };
  }
  const walk = (d: string) => {
    for (const name of readdirSync(d).sort()) {
      if (SKIP.has(name)) continue;
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else files.set(relative(b, p), sha256(readFileSync(p)));
    }
  };
  walk(b);
  return { tree: sha256([...files].sort().map(([p, h]) => `${p}\0${h}`).join('\n')), head: '', top: null, files };
}

/** The paths that changed between two snapshots, relative to the build directory. */
export function changedPaths(buildDir: string, a: Snapshot, z: Snapshot): string[] {
  const out = new Set<string>();
  for (const k of new Set([...a.files.keys(), ...z.files.keys()])) if (a.files.get(k) !== z.files.get(k)) out.add(k);
  if (z.top && a.head !== z.head) {
    const d = spawnSync('git', ['-C', z.top, 'diff', '--name-only', '-z', a.head || '4b825dc642cb6eb9a060e54bf8d69288fbee4904', z.head], { encoding: 'utf8', maxBuffer: 1 << 28 });
    for (const p of d.stdout.split('\0').filter(Boolean)) out.add(p);
  }
  const b = resolve(buildDir);
  return [...out].map((p) => (z.top ? relative(b, join(z.top, p)) : p)).map((p) => p.split(sep).join('/')).sort();
}

/** How many tests a node --test run reported, in either reporter. */
export function testsRan(output: string): number {
  return [...output.matchAll(/^(?:# |\u2139 )tests (\d+)\s*$/gm)].reduce((n, m) => n + Number(m[1]), 0);
}

/** Which of these folders had a function of theirs (not only the module's top level, and not a test file) called, from V8 coverage. */
export function exercisedIn(coverageDir: string, dirs: readonly string[]): Record<string, boolean> {
  const hit = Object.fromEntries(dirs.map((d) => [d, false]));
  if (!existsSync(coverageDir)) return hit;
  const abs = dirs.map((d) => [d, resolve(d) + sep] as const);
  for (const f of readdirSync(coverageDir).filter((x) => x.endsWith('.json'))) {
    const cov = JSON.parse(readFileSync(join(coverageDir, f), 'utf8')) as { result: { url: string; functions: { functionName: string; ranges: { startOffset: number; count: number }[] }[] }[] };
    for (const s of cov.result) {
      if (!s.url.startsWith('file:')) continue;
      const p = fileURLToPath(s.url);
      if (/\.test\.[cm]?[jt]s$/.test(p)) continue;
      const called = s.functions.some((fn) => !(fn.functionName === '' && fn.ranges[0]?.startOffset === 0) && (fn.ranges[0]?.count ?? 0) > 0);
      if (!called) continue;
      for (const [d, a] of abs) if (p.startsWith(a) || `${p}${sep}` === a) hit[d] = true;
    }
  }
  return hit;
}

/** The folders an order must exercise: the part it makes, or the block it wires with the wiring that uses it. */
export function exercisesOf(o: Order): string[] {
  if (o.exercises) return [...o.exercises];
  return o.mayEdit.filter((g) => g.endsWith('/**')).map((g) => g.slice(0, -3));
}

const CLI = fileURLToPath(new URL('./cli.ts', import.meta.url));
/** The environment a worker or an acceptance command gets: never the runner's key, never a parent test run's context. */
const cleanEnv = (extra: Record<string, string>): NodeJS.ProcessEnv => {
  const { FLOOR_LOG_KEY: _k, NODE_TEST_CONTEXT: _t, NODE_V8_COVERAGE: _c, ...env } = process.env;
  return { ...env, ...extra };
};

/** Run an order's acceptance from the build directory, as the runner, and judge what came back. */
export function evaluate(o: Order, buildDir: string): { commands: CommandRecord[]; tests: number; exercised: Record<string, boolean>; refused: string[] } {
  const b = resolve(buildDir);
  const refused: string[] = [];
  const dirs = exercisesOf(o);
  const cov = mkdtempSync(join(tmpdir(), 'floor-cov-'));
  const commands: CommandRecord[] = [];
  try {
    for (const c of o.acceptance) {
      const cmd = c.replace(/^intent /, `${JSON.stringify(process.execPath)} ${JSON.stringify(CLI)} `);
      const r = spawnSync('sh', ['-c', cmd], { cwd: b, encoding: 'utf8', maxBuffer: 1 << 28, env: cleanEnv({ NODE_V8_COVERAGE: cov, FLOOR_PARTS: dirs.map((d) => resolve(b, d)).join(delimiter) }) });
      const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
      commands.push({ cmd: c, status: r.status, tests: testsRan(r.stdout ?? ''), digest: sha256(out) });
      if (r.status !== 0) refused.push(`acceptance failed: ${c}${out.trim() ? ` (${out.trim().split('\n').slice(-1)[0]!.slice(0, 200)})` : ''}`);
    }
    const tests = commands.reduce((n, c) => n + c.tests, 0);
    if (tests === 0) refused.push('no test ran: an order with zero tests is refused');
    const exercised = exercisedIn(cov, dirs.map((d) => resolve(b, d)));
    const named = Object.fromEntries(dirs.map((d) => [d, exercised[resolve(b, d)] ?? false]));
    for (const [d, hit] of Object.entries(named)) if (!hit) refused.push(`nothing in ${d} was called by its acceptance: the part was not exercised`);
    if (o.kind === 'wire') for (const blk of o.blocks) if (!wiringImports(b, blk)) refused.push(`no wiring imports the block ${blk}: a typecheck is not a wiring`);
    return { commands, tests, exercised: named, refused };
  } finally {
    rmSync(cov, { recursive: true, force: true });
  }
}

/** Whether a wiring source file (not a test) imports the block. */
export function wiringImports(buildDir: string, block: string): boolean {
  const dir = join(buildDir, 'src', 'wiring');
  if (!existsSync(dir)) return false;
  const re = new RegExp(`from\\s+['"][^'"]*/${block.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:/index(?:\\.ts)?)?['"]`);
  const files: string[] = [];
  const walk = (d: string) => {
    for (const n of readdirSync(d)) {
      const p = join(d, n);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.ts$/.test(n) && !/\.test\.ts$/.test(n)) files.push(p);
    }
  };
  walk(dir);
  return files.some((f) => re.test(readFileSync(f, 'utf8')));
}

/** The log as the runner wrote it, each record's seal checked; a record that does not verify is not evidence. */
export function readLog(log: string, key: string): { records: FloorRecord[]; forged: number } {
  if (!existsSync(log)) return { records: [], forged: 0 };
  const records: FloorRecord[] = [];
  let forged = 0;
  for (const l of readFileSync(log, 'utf8').split('\n').filter(Boolean)) {
    let r: FloorRecord;
    try {
      r = JSON.parse(l) as FloorRecord;
    } catch {
      forged++;
      continue;
    }
    const { seal, ...body } = r;
    if (typeof seal === 'string' && seal === sealOf(key, body)) records.push(r);
    else forged++;
  }
  return { records, forged };
}

/** The orders the planner sealed, each checked against the seal; an order that does not match is refused, never run. */
export function loadOrders(ordersDir: string, key: string): { order: Order; digest: string; sealed: boolean }[] {
  const ix = existsSync(join(ordersDir, 'index.json')) ? (JSON.parse(readFileSync(join(ordersDir, 'index.json'), 'utf8')) as { orders: Record<string, string>; seal: string }) : null;
  const indexOk = !!ix && ix.seal === sealOf(key, ix.orders);
  return readdirSync(ordersDir)
    .filter((f) => f.endsWith('.json') && f !== 'index.json')
    .sort()
    .map((f) => {
      const bytes = readFileSync(join(ordersDir, f));
      const digest = sha256(bytes);
      const order = JSON.parse(bytes.toString('utf8')) as Order;
      return { order, digest, sealed: indexOk && ix!.orders[order.id] === digest };
    });
}

/** Offer an accepted custom part back to the library: a candidate catalogue entry, and its mutation run queued. */
export function promote(o: Order, buildDir: string, factory: string, tests: number, at: string): string {
  const product = basename(resolve(buildDir));
  const name = slug(o.part);
  const entry = { name, purpose: o.part, requires: [] as string[], tests, mutationFloor: null, answers: [o.part], candidate: { product, order: o.id, path: `${product}/src/parts/${name}` } };
  const cat = join(factory, 'catalog', 'candidates.json');
  const list = existsSync(cat) ? (JSON.parse(readFileSync(cat, 'utf8')) as { blocks: (typeof entry)[] }).blocks : [];
  mkdirSync(dirname(cat), { recursive: true });
  writeFileSync(cat, `${JSON.stringify({ blocks: [...list.filter((x) => !(x.name === name && x.candidate.product === product)), entry] }, null, 2)}\n`);
  const q = join(factory, 'factory', 'queue', 'candidates', `${product}--${name}.json`);
  mkdirSync(dirname(q), { recursive: true });
  writeFileSync(q, `${JSON.stringify({ kind: 'candidate-block', block: name, from: entry.candidate, at, steps: [`copy ${entry.candidate.path} to intent/blocks/${name} as index.ts and ${name}.test.ts`, `node tools/mutation/run.ts ${name}`, 'catalogue it once it scores at or above its floor'], mutation: { queued: true, command: `node tools/mutation/run.ts ${name}` } }, null, 2)}\n`);
  return q;
}

/**
 * Run each order not yet accepted whose prerequisites are, through the worker, then its acceptance. Never commits.
 * The runner, never the worker, decides and writes the log: the worker's exit status counts, every path it changed
 * must be one its order allows, the acceptance commands come from the sealed order and run here, at least one test
 * must run, and the part must be called. Acceptance is read back only from records whose seal verifies.
 */
export function run(ordersDir: string, buildDir: string, worker: string | null, now: () => Date = () => new Date(), only: readonly string[] = [], opts: RunOptions = {}): Result[] {
  const key = opts.key ?? floorKey();
  const log = opts.log ?? defaultLog(buildDir);
  const product = basename(resolve(buildDir));
  const loaded = loadOrders(ordersDir, key);
  const digestOf = new Map(loaded.map((l) => [l.order.id, l.digest]));
  const accepted = new Set(readLog(log, key).records.filter((r) => r.accepted && r.refused.length === 0 && r.product === product && digestOf.get(r.order) === r.orderDigest).map((r) => r.order));
  const out: Result[] = [];
  for (const { order: o, digest, sealed } of loaded) {
    if (accepted.has(o.id) || !o.after.every((a) => accepted.has(a)) || (only.length && !only.includes(o.id))) continue;
    if (!worker) {
      out.push({ order: o.id, accepted: false, failed: 'no worker: dry run', at: now().toISOString() });
      continue;
    }
    const refused: string[] = [];
    if (!sealed) refused.push('the order is not as the planner sealed it: refused, not run');
    const before = snapshot(buildDir);
    let w: { cmd: string; status: number | null; family: string } | null = null;
    if (sealed) {
      const cmd = worker.replaceAll('{order}', join(ordersDir, `${o.id}.json`));
      const ws = spawnSync('sh', ['-c', cmd], { cwd: buildDir, input: o.prompt, env: cleanEnv({ FLOOR_ORDER: o.id, FLOOR_PROMPT: o.prompt }), stdio: ['pipe', 'inherit', 'inherit'] });
      w = { cmd, status: ws.status, family: opts.family ?? process.env['FLOOR_WORKER_FAMILY'] ?? 'unknown' };
      if (ws.status !== 0) refused.push(`the worker exited ${ws.status ?? ws.signal}`);
    }
    const after = snapshot(buildDir);
    const changed = changedPaths(buildDir, before, after);
    const outside = changed.filter((p) => !mayChange(p, o.mayEdit));
    if (outside.length) refused.push(`changed outside its order: ${outside.slice(0, 5).join(', ')}${outside.length > 5 ? ` and ${outside.length - 5} more` : ''}`);
    const ev = refused.length ? { commands: [], tests: 0, exercised: {}, refused: [] } : evaluate(o, buildDir);
    refused.push(...ev.refused);
    const r = record(key, { order: o.id, product, mode: 'run', orderDigest: digest, before: before.tree, after: after.tree, changed, worker: w, commands: ev.commands, tests: ev.tests, exercised: ev.exercised, refused, at: now().toISOString() });
    mkdirSync(dirname(log), { recursive: true });
    writeFileSync(log, `${JSON.stringify(r)}\n`, { flag: 'a' });
    out.push({ order: o.id, accepted: r.accepted, failed: refused[0] ?? null, at: r.at, refused });
    if (r.accepted) {
      accepted.add(o.id);
      if (o.kind === 'make-part' && opts.factory !== undefined) promote(o, buildDir, opts.factory, ev.tests, r.at);
      else if (o.kind === 'make-part' && existsSync(join(dirname(resolve(buildDir)), 'intent', 'catalog'))) promote(o, buildDir, join(dirname(resolve(buildDir)), 'intent'), ev.tests, r.at);
    }
  }
  return out;
}

function record(key: string, body: Omit<FloorRecord, 'seal' | 'digest' | 'accepted'>): FloorRecord {
  const digest = sha256(body.commands.map((c) => `${c.cmd}\0${c.status}\0${c.digest}`).join('\n'));
  const full = { ...body, digest, accepted: body.refused.length === 0 };
  // Key order is fixed here, so the seal can be checked from the parsed line.
  const ordered = { order: full.order, product: full.product, mode: full.mode, orderDigest: full.orderDigest, before: full.before, after: full.after, changed: full.changed, worker: full.worker, commands: full.commands, tests: full.tests, exercised: full.exercised, digest: full.digest, accepted: full.accepted, refused: full.refused, at: full.at };
  return { ...ordered, seal: sealOf(key, ordered) };
}

/** Whether every order file is tracked and unchanged from the commit checked out. */
export function asCommitted(ordersDir: string): boolean {
  const tracked = spawnSync('git', ['-C', ordersDir, 'ls-files', '--error-unmatch', '.'], { encoding: 'utf8' });
  const dirty = spawnSync('git', ['-C', ordersDir, 'status', '--porcelain', '--untracked-files=all', '--', '.'], { encoding: 'utf8' });
  return tracked.status === 0 && dirty.status === 0 && dirty.stdout.trim() === '';
}

/**
 * Check code that is already there, order by order, with no worker: each sealed order's acceptance is run by the
 * runner and the verdict logged. This is how a product that was built outside the floor is brought under it: what
 * fails is reported, never waved through.
 */
export function check(ordersDir: string, buildDir: string, now: () => Date = () => new Date(), only: readonly string[] = [], opts: RunOptions = {}): Result[] {
  const key = opts.key ?? floorKey();
  const log = opts.log ?? defaultLog(buildDir);
  const product = basename(resolve(buildDir));
  const out: Result[] = [];
  const clean = opts.committed === true && asCommitted(ordersDir);
  for (const { order: o, digest, sealed: s } of loadOrders(ordersDir, key)) {
    const sealed = s || clean;
    if (only.length && !only.includes(o.id)) continue;
    const tree = snapshot(buildDir).tree;
    const ev = sealed ? evaluate(o, buildDir) : { commands: [], tests: 0, exercised: {}, refused: ['the order is not as the planner sealed it: refused, not run'] };
    const r = record(key, { order: o.id, product, mode: 'check', orderDigest: digest, before: tree, after: tree, changed: [], worker: null, commands: ev.commands, tests: ev.tests, exercised: ev.exercised, refused: ev.refused, at: now().toISOString() });
    mkdirSync(dirname(log), { recursive: true });
    writeFileSync(log, `${JSON.stringify(r)}\n`, { flag: 'a' });
    out.push({ order: o.id, accepted: r.accepted, failed: ev.refused[0] ?? null, at: r.at, refused: ev.refused });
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

/** Whether a journey file implements its gauge: it exports something outside comments. A skeleton never counts. */
export function implemented(source: string): boolean {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
  return /^\s*export\s+(?:async\s+)?(?:function|const|default)\b/m.test(code);
}

/**
 * Run a journey as the gauge it is: it must export a function, the floor calls it with the app, it must take at least
 * one step, every outcome its package skeleton forbids must be checked and not have happened, and the part it is
 * judged for must be called while it runs. A file that only exports a constant is none of these.
 */
export function journeyCheck(skeleton: string, cwd: string, parts: readonly string[]): { ok: boolean; why: string[] } {
  const why: string[] = [];
  if (!parts.length) return { ok: false, why: ['a journey must name the part it exercises (FLOOR_PARTS, or --part)'] };
  const src = readFileSync(resolve(cwd, skeleton), 'utf8');
  const forbids = [...src.matchAll(/ctx\.forbid\(\s*("(?:[^"\\]|\\.)*")/g)].map((m) => JSON.parse(m[1]!) as string);
  const name = basename(skeleton);
  const impl = [resolve(cwd, skeleton), ...parts.map((p) => join(resolve(cwd, p), 'journeys', name)), join(resolve(cwd), 'src', 'journeys', name)].find((p) => existsSync(p) && implemented(readFileSync(p, 'utf8')));
  if (!impl) return { ok: false, why: [`no implementation of ${name}: a skeleton is reported unknown, never passed`] };
  const app = ['src/app/app.ts', 'src/app/index.ts', 'src/app.ts'].map((a) => resolve(cwd, a)).find(existsSync) ?? '';
  const cov = mkdtempSync(join(tmpdir(), 'floor-journey-'));
  try {
    const r = spawnSync(process.execPath, [fileURLToPath(new URL('./floor-journey.ts', import.meta.url)), impl, app], { cwd, encoding: 'utf8', env: cleanEnv({ NODE_V8_COVERAGE: cov }) });
    const last = (r.stdout ?? '').trim().split('\n').slice(-1)[0] ?? '';
    let rep: { functions: number; acts: number; forbids: Record<string, boolean | null>; error: string | null };
    try {
      rep = JSON.parse(last) as typeof rep;
    } catch {
      return { ok: false, why: [`the journey did not run: ${(r.stderr ?? '').trim().split('\n').slice(-1)[0] ?? r.status}`] };
    }
    if (rep.functions === 0) why.push('the journey exports no function to walk');
    if (rep.error) why.push(`the journey threw: ${rep.error}`);
    if (rep.acts === 0) why.push('the journey took no step (ctx.act)');
    for (const f of forbids) {
      if (!(f in rep.forbids)) why.push(`forbidden outcome never checked: ${f}`);
      else if (rep.forbids[f] === null) why.push(`forbidden outcome checked with no answer: ${f}`);
      else if (rep.forbids[f]) why.push(`forbidden outcome happened: ${f}`);
    }
    const hit = exercisedIn(cov, parts.map((p) => resolve(cwd, p)));
    for (const p of parts) if (!hit[resolve(cwd, p)]) why.push(`the journey never called the part in ${p}`);
    return { ok: why.length === 0, why };
  } finally {
    rmSync(cov, { recursive: true, force: true });
  }
}

