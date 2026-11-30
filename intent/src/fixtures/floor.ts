/**
 * The floor owns acceptance (ZTHR Patterns 10, 20, 25, 26; §2.2). A worker is handed an order and a working copy; the
 * floor, not the worker, decides whether the order is done:
 *
 *   - the order names the intent hash it was cut against, and a stale or missing one is refused before any work;
 *   - an order with no tests is refused: there would be nothing to accept it on;
 *   - the floor snapshots the tree before and after the worker, and refuses any changed path outside the order;
 *   - the order may not name the control plane or a locked intent among what the worker may change, and the
 *     intent must hash, after the work, to what the order was cut against;
 *   - the floor runs the order's tests and acceptance commands itself, reading node:test's own events: a skipped or
 *     to-do test is not a pass, and a file that declares no test is zero tests, which is refused;
 *   - a journey or part passes only if its tests catch a planted behavioural defect in the part (src/fixtures/
 *     mutate.ts): a one-line placeholder, a test that never calls the part, or one that calls it and asserts nothing,
 *     catches none, and fails;
 *   - wiring is proved by a call that matters: the wiring's tests must catch a planted defect in the block and one in
 *     the wiring. A typecheck proves neither;
 *   - the floor writes the log, outside the worker's working copy, as a chained audit record carrying a digest of
 *     every command's output and the trees before and after. Acceptance is read back from that log, verified, and
 *     never from anything in the working copy.
 *
 * ```mermaid
 * sequenceDiagram
 *   participant F as Floor
 *   participant W as Worker
 *   participant R as Working copy
 *   participant L as Floor log (outside R)
 *   F->>F: order cites the locked intent hash, names its tests
 *   F->>R: tree before
 *   F->>W: the order
 *   W->>R: edits
 *   F->>R: tree after: every changed path inside mayEdit?
 *   F->>R: run tests (events), then acceptance commands
 *   F->>R: plant defects in the part / block / wiring, run the tests again
 *   F->>F: tests > 0, all pass; a planted defect caught in each
 *   F->>L: accept or refuse, with output digests and trees
 * ```
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { classify, controlPlane } from './control-plane.ts';
import { citation, intentHash, products } from './intent-lock.ts';
import { apply, mutants, sample } from './mutate.ts';
import { detects, runTestFile } from './test-run.ts';
import { auditOf, parseLog, verifyEntries, type Entry } from './record.ts';

export interface Order {
  readonly id: string;
  /** The product folder, from the repository root, as the intent lock names it. */
  readonly product: string;
  /** The intent hash the order was cut against. */
  readonly intent?: string;
  readonly kind: 'make-part' | 'journey' | 'wire';
  /** Paths the worker may change: exact, or a folder ending '/'. */
  readonly mayEdit: readonly string[];
  /** Test files the floor runs, from the repository root. */
  readonly tests: readonly string[];
  /** For make-part and journey: the part's files, which the tests must be seen running. */
  readonly part?: readonly string[];
  /** For wire: the block's entry file and the product file that wires it; both must be seen running. */
  readonly block?: string;
  readonly wiring?: string;
  /** Further commands the floor runs itself (argv), each of which must exit 0. */
  readonly acceptance?: readonly (readonly string[])[];
}

export interface Ran {
  readonly argv: readonly string[];
  readonly exit: number | null;
  /** sha256 of stdout and stderr together. */
  readonly digest: string;
}

export interface FloorVerdict {
  readonly accepted: boolean;
  readonly why: readonly string[];
  readonly entry: Entry;
}

export type Worker = (repo: string, order: Order) => unknown;

const sha = (s: string) => createHash('sha256').update(s).digest('hex');

function git(repo: string, args: readonly string[], env: NodeJS.ProcessEnv = {}): string {
  const r = spawnSync('git', args, { cwd: repo, encoding: 'utf8', env: { ...process.env, ...env }, maxBuffer: 256 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr.trim()}`);
  return r.stdout;
}

/** The whole working copy as a git tree (tracked and untracked, ignored files aside), without touching its index. */
export function treeOf(repo: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'zthr-floor-index-'));
  const env = { GIT_INDEX_FILE: join(dir, 'index') };
  try {
    if (spawnSync('git', ['rev-parse', '-q', '--verify', 'HEAD'], { cwd: repo }).status === 0) git(repo, ['read-tree', 'HEAD'], env);
    git(repo, ['add', '-A'], env);
    return git(repo, ['write-tree'], env).trim();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const inside = (p: string, list: readonly string[]) => list.some((x) => (x.endsWith('/') ? p.startsWith(x) : p === x));

/** Plan-time refusals: what no amount of work can make acceptable. */
export function refuseAtPlan(order: Order, lock?: readonly Entry[], repo?: string): string[] {
  const why: string[] = [];
  if (repo) {
    const cp = controlPlane(repo);
    const locked = products(repo).flatMap((p) => p.paths);
    for (const m of order.mayEdit) {
      const overlaps = (x: string) => (m.endsWith('/') ? x.startsWith(m) || m.startsWith(x) : x.endsWith('/') ? m.startsWith(x) : x === m);
      if (classify(m, cp) === 'control' || cp.control.some(overlaps) || locked.some(overlaps)) why.push(`the order lets the worker change ${m}, which is the control plane or a locked intent: a worker never edits what judges it`);
    }
  }
  if (lock) {
    const c = citation(order, lock);
    if (c) why.push(c);
  } else if (!order.intent || !/^[0-9a-f]{64}$/.test(order.intent)) why.push(`${order.product}: the order cites no intent hash`);
  if (!order.tests.length) why.push('the order names no tests: an order with zero tests has nothing to be accepted on');
  if (!order.mayEdit.length) why.push('the order names nothing the worker may change');
  if ((order.kind === 'journey' || order.kind === 'make-part') && !order.part?.length) why.push(`a ${order.kind} order names the part it must exercise`);
  if (order.kind === 'wire' && (!order.block || !order.wiring)) why.push('a wire order names the block and the file that wires it');
  return why;
}

export interface FloorOptions {
  readonly repo: string;
  /** The floor's log: outside the working copy, so no worker can write it. */
  readonly log: string;
  /** The intent lock's entries, to check the order's citation against. */
  readonly lock?: readonly Entry[];
  readonly worker: Worker;
  readonly timeoutMs?: number;
  readonly now?: () => Date;
}

/** Hand the order to the worker, then judge it. The verdict is the floor's, written to the floor's log. */
export async function work(order: Order, o: FloorOptions): Promise<FloorVerdict> {
  const repo = resolve(o.repo);
  const log = resolve(o.log);
  if (!isAbsolute(o.log) || !relative(repo, log).startsWith('..')) throw new Error(`the floor's log ${o.log} must be outside the working copy ${repo}, where the worker cannot write it`);
  const audit = auditOf(log, o.now);
  const why: string[] = [...refuseAtPlan(order, o.lock, repo)];
  const ran: Ran[] = [];
  let before = '';
  let after = '';
  let changed: string[] = [];
  let tests = { tests: 0, pass: 0, fail: 0, skipped: 0 };
  const planted: { file: string; tried: number; caught: number }[] = [];
  const done = async (): Promise<FloorVerdict> => {
    const accepted = why.length === 0;
    const entry = await audit.record({ actor: 'floor', action: accepted ? 'accept' : 'refuse', target: order.id, detail: { product: order.product, intent: order.intent ?? null, kind: order.kind, before, after, changed, tests, planted, ran, why } });
    return { accepted, why, entry };
  };
  if (why.length) return done();

  const own = JSON.parse(JSON.stringify(order)) as Order; // the floor's copy: what the worker does to its own is moot
  before = treeOf(repo);
  // Every file the worker touches, ignored ones included (node_modules, build output): a change's time of change
  // (ctime) cannot be set back from user space, so nothing it rewrites goes unseen.
  const started = Date.now() - 1;
  try {
    await o.worker(repo, JSON.parse(JSON.stringify(order)) as Order);
  } catch (e) {
    why.push(`the worker failed: ${(e as Error).message}`);
  }
  after = treeOf(repo);
  changed = git(repo, ['diff-tree', '-r', '--name-only', '--no-renames', before, after]).split('\n').filter(Boolean);
  const touched = new Set(changed);
  const walk = (d: string, rel: string): void => {
    for (const f of readdirSync(d)) {
      if (rel === '' && f === '.git') continue;
      const abs = join(d, f);
      const st = lstatSync(abs);
      const r = rel ? `${rel}/${f}` : f;
      if (st.ctimeMs >= started) touched.add(st.isDirectory() ? `${r}/` : r);
      if (st.isDirectory() && !st.isSymbolicLink()) walk(abs, r);
    }
  };
  walk(repo, '');
  const outside = [...touched].filter((p) => !inside(p, own.mayEdit) && !(p.endsWith('/') && own.mayEdit.some((m) => m.startsWith(p))));
  if (outside.length) why.push(`the worker changed ${outside.length} path(s) outside its order: ${outside.slice(0, 5).join(', ')}`);
  if (!changed.length) why.push('the worker changed nothing');
  if (why.length) return done();

  const p = products(repo).find((x) => x.dir === own.product);
  const now = p ? intentHash(repo, p)?.hash : undefined;
  if (p && own.intent && now !== own.intent) why.push(`${own.product}: after the work its intent hashes to ${String(now).slice(0, 12)}, not the ${own.intent.slice(0, 12)} the order was cut against`);
  const runAll = () => own.tests.map((t) => runTestFile(repo, t, o.timeoutMs !== undefined ? { timeoutMs: o.timeoutMs } : {}));
  for (const [i, r] of runAll().entries()) {
    const t = own.tests[i]!;
    if (!existsSync(join(repo, t))) {
      why.push(`${t} does not exist`);
      continue;
    }
    ran.push({ argv: ['--test', t], exit: r.exit, digest: r.digest });
    tests = { tests: tests.tests + r.ran, pass: tests.pass + r.passed, fail: tests.fail + r.failed, skipped: tests.skipped + r.skipped };
    if (r.crashed) why.push(`${t} does not load`);
    else if (r.ran === 0) why.push(`${t} holds zero tests that run${r.skipped ? ` (${r.skipped} skipped or to do, which are not passes)` : ''}`);
    if (r.failed > 0) why.push(`${t}: ${r.failed} test(s) failed`);
  }
  // A part, a block or a wiring is exercised only if its tests catch a defect planted in it, in memory (the file on
  // disk stays as it was, so a test that hashes the source catches nothing), and a defect that keeps the value's
  // type (a test that only checks typeof catches nothing). A test counts only if it catches one.
  const exercised = (file: string, what: string) => {
    if (!existsSync(join(repo, file))) {
      why.push(`${file} does not exist`);
      return;
    }
    const text = readFileSync(join(repo, file), 'utf8');
    const tried = sample(mutants(text, file).filter((m) => m.typePreserving), 16);
    const catching = new Set<string>();
    let caught = 0;
    for (const m of tried) {
      const runs = own.tests.map((t) => runTestFile(repo, t, { ...(o.timeoutMs !== undefined ? { timeoutMs: o.timeoutMs } : {}), planted: { file, source: apply(text, m) } }));
      if (runs.some(detects)) caught++;
      for (const [i, r] of runs.entries()) for (const f of r.failures) catching.add(`${own.tests[i]}: ${f}`);
    }
    planted.push({ file, tried: tried.length, caught });
    if (!tried.length) why.push(`${file}: no defect that keeps a value's type can be planted in it, so its tests cannot be shown to exercise it (NOT RUN)`);
    else if (!catching.size) why.push(`${file}: the ${what} caught none of ${tried.length} defects planted in it: no test exercises it`);
  };
  if (!why.length) {
    if (own.kind === 'journey' || own.kind === 'make-part') for (const f of own.part ?? []) exercised(f, own.kind === 'journey' ? "journey's tests" : "part's tests");
    if (own.kind === 'wire') {
      if (own.block) exercised(own.block, 'wiring’s tests (a call through the wiring)');
      if (own.wiring) exercised(own.wiring, 'wiring’s tests');
    }
  }
  for (const argv of own.acceptance ?? []) {
    const r = spawnSync(argv[0]!, argv.slice(1), { cwd: repo, encoding: 'utf8', timeout: o.timeoutMs ?? 5 * 60_000, maxBuffer: 64 * 1024 * 1024 });
    ran.push({ argv, exit: r.status, digest: sha(`${r.stdout ?? ''}${r.stderr ?? ''}`) });
    if (r.status !== 0) why.push(`${argv.join(' ')} exited ${r.status}`);
  }
  return done();
}

/** Whether an order is accepted, read from the floor's own log, which must verify first. */
export async function acceptedIn(logPath: string, orderId: string): Promise<{ state: 'pass' | 'fail' | 'not run'; why: string }> {
  if (!existsSync(logPath)) return { state: 'not run', why: 'the floor has no log' };
  const entries = parseLog(readFileSync(logPath, 'utf8'));
  const bad = await verifyEntries(entries);
  if (bad) return { state: 'not run', why: `the floor's log does not hold (${bad}), so nothing in it is evidence` };
  const last = entries.filter((e) => e.target === orderId).at(-1);
  if (!last) return { state: 'not run', why: `${orderId} was never judged` };
  const d = last.detail as { ran?: Ran[] } | undefined;
  if (last.action === 'accept' && !(d?.ran ?? []).every((r) => /^[0-9a-f]{64}$/.test(r.digest))) return { state: 'fail', why: 'an acceptance with no digest of its output is not evidence' };
  return last.action === 'accept' ? { state: 'pass', why: `accepted at entry ${last.n}` } : { state: 'fail', why: `refused at entry ${last.n}` };
}
