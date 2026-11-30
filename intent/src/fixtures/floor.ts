/**
 * The floor owns acceptance (ZTHR Patterns 10, 20, 25, 26; §2.2). A worker is handed an order and a working copy; the
 * floor, not the worker, decides whether the order is done:
 *
 *   - the order names the intent hash it was cut against, and a stale or missing one is refused before any work;
 *   - an order with no tests is refused: there would be nothing to accept it on;
 *   - the floor snapshots the tree before and after the worker, and refuses any changed path outside the order;
 *   - the floor runs the order's tests and acceptance commands itself, and a run that reports zero tests is refused;
 *   - a journey passes only if it exercises its part: the part's code is seen running under the journey's tests
 *     (V8 coverage), so a one-line placeholder, or a journey that never calls the part, fails;
 *   - wiring is proved by a call: under the wiring's tests both the wiring and the block it wires are seen running.
 *     A typecheck proves neither;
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
 *   F->>R: run tests with coverage, then acceptance commands
 *   F->>F: tests > 0, all pass; part / block / wiring seen running
 *   F->>L: accept or refuse, with output digests and trees
 * ```
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { citation } from './intent-lock.ts';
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

/**
 * What a test run reports, read from TAP: the tests the file declares. A file that declares none is still reported
 * by Node as one passing "test" named after the file, so that entry is not counted: zero tests is zero.
 */
export function tapCounts(out: string, file: string): { tests: number; pass: number; fail: number } | null {
  if (!/^# tests \d+$/m.test(out)) return null;
  const top = [...out.matchAll(/^(not ok|ok) \d+ - (.*)$/gm)].filter((m) => m[2]!.replace(/ # .*$/, '').trim() !== file && !file.endsWith(m[2]!.trim()));
  const fail = top.filter((m) => m[1] === 'not ok').length;
  return { tests: top.length, pass: top.length - fail, fail };
}

/** Files, from the repository root, in which some function other than the module itself ran (V8 coverage). */
export function calledIn(covDir: string, repo: string): Set<string> {
  const out = new Set<string>();
  if (!existsSync(covDir)) return out;
  const root = resolve(repo);
  for (const f of readdirSync(covDir).filter((x) => x.endsWith('.json'))) {
    const j = JSON.parse(readFileSync(join(covDir, f), 'utf8')) as { result?: { url: string; functions: { ranges: { count: number }[] }[] }[] };
    for (const s of j.result ?? []) {
      if (!s.url.startsWith('file:')) continue;
      const abs = new URL(s.url).pathname;
      if (!abs.startsWith(root)) continue;
      if (s.functions.slice(1).some((fn) => (fn.ranges[0]?.count ?? 0) > 0)) out.add(relative(root, abs).split('\\').join('/'));
    }
  }
  return out;
}

/** Plan-time refusals: what no amount of work can make acceptable. */
export function refuseAtPlan(order: Order, lock?: readonly Entry[]): string[] {
  const why: string[] = [];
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
  const why: string[] = [...refuseAtPlan(order, o.lock)];
  const ran: Ran[] = [];
  let before = '';
  let after = '';
  let changed: string[] = [];
  let tests = { tests: 0, pass: 0, fail: 0 };
  const done = async (): Promise<FloorVerdict> => {
    const accepted = why.length === 0;
    const entry = await audit.record({ actor: 'floor', action: accepted ? 'accept' : 'refuse', target: order.id, detail: { product: order.product, intent: order.intent ?? null, kind: order.kind, before, after, changed, tests, ran, why } });
    return { accepted, why, entry };
  };
  if (why.length) return done();

  const own = JSON.parse(JSON.stringify(order)) as Order; // the floor's copy: what the worker does to its own is moot
  before = treeOf(repo);
  try {
    await o.worker(repo, JSON.parse(JSON.stringify(order)) as Order);
  } catch (e) {
    why.push(`the worker failed: ${(e as Error).message}`);
  }
  after = treeOf(repo);
  changed = git(repo, ['diff-tree', '-r', '--name-only', '--no-renames', before, after]).split('\n').filter(Boolean);
  const outside = changed.filter((p) => !inside(p, own.mayEdit));
  if (outside.length) why.push(`the worker changed ${outside.length} path(s) outside its order: ${outside.slice(0, 5).join(', ')}`);
  if (!changed.length) why.push('the worker changed nothing');
  if (why.length) return done();

  const cov = mkdtempSync(join(tmpdir(), 'zthr-floor-cov-'));
  try {
    const { NODE_TEST_CONTEXT: _parent, ...inherited } = process.env;
    const env: NodeJS.ProcessEnv = { ...inherited, NODE_V8_COVERAGE: cov };
    for (const t of own.tests) {
      if (!existsSync(join(repo, t))) {
        why.push(`${t} does not exist`);
        continue;
      }
      const argv = [process.execPath, '--test', '--test-reporter=tap', t];
      const r = spawnSync(argv[0]!, argv.slice(1), { cwd: repo, encoding: 'utf8', env, timeout: o.timeoutMs ?? 5 * 60_000, maxBuffer: 64 * 1024 * 1024 });
      const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
      ran.push({ argv: argv.slice(1), exit: r.status, digest: sha(out) });
      const c = tapCounts(r.stdout ?? '', t);
      if (!c) {
        why.push(`${t}: the run reported no count, so it is NOT RUN`);
        continue;
      }
      tests = { tests: tests.tests + c.tests, pass: tests.pass + c.pass, fail: tests.fail + c.fail };
      if (c.tests === 0) why.push(`${t} holds zero tests`);
      if (c.fail > 0 || r.status !== 0) why.push(`${t}: ${c.fail} test(s) failed`);
    }
    const called = calledIn(cov, repo);
    if (own.kind === 'journey' || own.kind === 'make-part')
      for (const p of own.part ?? []) if (!called.has(p)) why.push(`${p} never ran under the ${own.kind === 'journey' ? 'journey' : 'part'}'s tests: a ${own.kind === 'journey' ? 'journey' : 'test'} that does not exercise its part proves nothing about it`);
    if (own.kind === 'wire') {
      if (own.wiring && !called.has(own.wiring)) why.push(`${own.wiring} never ran: the wiring is not proved by a call`);
      if (own.block && !called.has(own.block)) why.push(`${own.block} was never called through the wiring: a typecheck is not a call`);
    }
  } finally {
    rmSync(cov, { recursive: true, force: true });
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
