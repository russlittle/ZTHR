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
 *   - every declaration of the part must be exercised: each top-level function or constant with a defect that can
 *     be planted in it has one caught, so a stub that one constant's test covers is refused;
 *   - decoys (edits that change nothing) are planted the same way as defects: a test that fails on one tells
 *     planted runs apart or reads the source, and nothing it catches counts;
 *   - every path the worker could have touched is looked at again after the tests ran, so a process it left behind
 *     that writes during the judging is seen;
 *   - the floor writes the log, outside the worker's working copy, as a chained audit record carrying a digest of
 *     every command's output and the trees before and after, each entry signed (namespace zthr-floor) with a key
 *     the floor runner holds and the worker cannot read. Acceptance is read back from that log, verified against
 *     the floor's public keys, and never from anything in the working copy; an unsigned entry, or one signed by any
 *     other key, is not evidence. Keeping the key out of the worker's reach (a separate OS user, or a key only the
 *     floor's CI job holds) is enforced outside this repository.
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
import { added, isCode } from './capability.ts';
import { classify, controlPlane } from './control-plane.ts';
import { citation, intentHash, products } from './intent-lock.ts';
import { verify as verifySsh, type PublicKey } from '../governance/sshsig.ts';
import { apply, decoys, declarationOf, mutants, sample } from './mutate.ts';
import { detects, runMany, unknown } from './test-run.ts';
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

/** The floor runner's signature over an entry's text (ssh-keygen -Y sign -n zthr-floor with the floor's key). */
export type FloorSigner = (text: string) => { by: string; signature: string };
export const FLOOR_NAMESPACE = 'zthr-floor';

/** What the floor signs for an entry: the entry it follows, what it decides, on what order, with what evidence. */
export const floorText = (prev: string, action: string, target: string, detail: unknown) => `zthr floor entry\nprev: ${prev}\naction: ${action}\ntarget: ${target}\ndetail: ${sha(JSON.stringify(detail))}\n`;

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
  /** Signs each entry. Without it the floor still judges, but what it writes is not evidence to acceptedIn(). */
  readonly signer?: FloorSigner;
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
    const action = accepted ? 'accept' : 'refuse';
    const detail = { product: order.product, intent: order.intent ?? null, kind: order.kind, before, after, changed, tests, planted, ran, why };
    const prev = existsSync(log) ? (parseLog(readFileSync(log, 'utf8')).at(-1)?.hash ?? '0'.repeat(64)) : '0'.repeat(64);
    const signed = o.signer ? o.signer(floorText(prev, action, order.id, detail)) : null;
    const entry = await audit.record({ actor: 'floor', action, target: order.id, detail: { ...detail, ...(signed ? { by: signed.by, signature: signed.signature } : {}) } });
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
  const walk = (d: string, rel: string, into: Set<string>, since: number): void => {
    for (const f of readdirSync(d)) {
      if (rel === '' && f === '.git') continue;
      const abs = join(d, f);
      const st = lstatSync(abs);
      const r = rel ? `${rel}/${f}` : f;
      if (st.ctimeMs >= since) into.add(st.isDirectory() ? `${r}/` : r);
      if (st.isDirectory() && !st.isSymbolicLink()) walk(abs, r, into, since);
    }
  };
  walk(repo, '', touched, started);
  const outsideOf = (paths: Iterable<string>) => [...paths].filter((p) => !inside(p, own.mayEdit) && !(p.endsWith('/') && own.mayEdit.some((m) => m.startsWith(p))));
  const outside = outsideOf(touched);
  if (outside.length) why.push(`the worker changed ${outside.length} path(s) outside its order: ${outside.slice(0, 5).join(', ')}`);
  const judged = Date.now() - 1;
  if (!changed.length) why.push('the worker changed nothing');
  // A part, or its tests, that reaches the process the tests run in can forge or dodge them (src/fixtures/capability.ts).
  for (const f of changed.filter(isCode)) {
    if (!existsSync(join(repo, f))) continue;
    const was = spawnSync('git', ['cat-file', '-p', `${before}:${f}`], { cwd: repo, encoding: 'utf8' });
    for (const r of added(was.status === 0 ? was.stdout : null, readFileSync(join(repo, f), 'utf8'), f)) why.push(`${f}: reaches what code under test may not: ${r.what} (line ${r.line})`);
  }
  if (why.length) return done();

  const p = products(repo).find((x) => x.dir === own.product);
  const now = p ? intentHash(repo, p)?.hash : undefined;
  if (p && own.intent && now !== own.intent) why.push(`${own.product}: after the work its intent hashes to ${String(now).slice(0, 12)}, not the ${own.intent.slice(0, 12)} the order was cut against`);
  // A plain run carries a decoy in the part, so whether anything is planted cannot tell a judged run from another.
  const target = [...(own.part ?? []), own.block, own.wiring].find((f): f is string => !!f && existsSync(join(repo, f)));
  const plainPlant = () => {
    if (!target) return {};
    const text = readFileSync(join(repo, target), 'utf8');
    const d = decoys(text, target)[0];
    return d ? { planted: { file: target, source: apply(text, d) } } : {};
  };
  const runAll = () => runMany(own.tests.map((t) => ({ cwd: repo, file: t, ...(o.timeoutMs !== undefined ? { timeoutMs: o.timeoutMs } : {}), ...plainPlant() })));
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
    else if (!r.crashed && (!r.sealed || r.exit !== 0)) why.push(`${t}: the run is not one the floor can believe (${r.tampered ?? `it exited ${r.exit}`})`);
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
    const jobs = (source: string) => own.tests.map((t) => ({ cwd: repo, file: t, ...(o.timeoutMs !== undefined ? { timeoutMs: o.timeoutMs } : {}), planted: { file, source } }));
    const runWith = (source: string) => runMany(jobs(source));
    // Decoys first, drawn at random from the real operators: a test that fails on an edit that changes nothing tells
    // planted runs apart or reads the source.
    const fooledBy = decoys(text, file).slice(0, 2).filter((d) => runWith(apply(text, d)).some(detects));
    if (fooledBy.length) why.push(`${file}: the ${what} fail when a decoy that changes nothing is planted in it, so they tell planted runs apart or read the source, and nothing they catch counts`);
    // Every declaration with a plantable defect: at least two tried in each, sixteen at least in all.
    const all = mutants(text, file).filter((m) => m.typePreserving);
    const byDecl = new Map<string, typeof all>();
    for (const m of all) {
      const k = declarationOf(text, m.start, file);
      byDecl.set(k, [...(byDecl.get(k) ?? []), m]);
    }
    const tried = [...new Set([...sample(all, 16), ...[...byDecl.values()].flatMap((ms) => sample(ms, 2))])];
    const catching = new Set<string>();
    const hit = new Set<string>();
    let caught = 0;
    // Every planted defect against every test, several runs at once.
    const all2 = runMany(tried.flatMap((m) => jobs(apply(text, m))));
    const unsure = all2.filter(unknown).length;
    if (unsure) why.push(`${file}: ${unsure} planted run(s) timed out or could not be believed, so what the ${what} catch is not known (NOT RUN)`);
    for (const [k, m] of tried.entries()) {
      const runs = all2.slice(k * own.tests.length, (k + 1) * own.tests.length);
      if (runs.some(detects)) {
        caught++;
        hit.add(declarationOf(text, m.start, file));
      }
      for (const [i, r] of runs.entries()) for (const f of r.failures) catching.add(`${own.tests[i]}: ${f}`);
    }
    planted.push({ file, tried: tried.length, caught });
    const missed = [...byDecl.keys()].filter((k) => !hit.has(k));
    if (!tried.length) why.push(`${file}: no defect that keeps a value's type can be planted in it, so its tests cannot be shown to exercise it (NOT RUN)`);
    else if (!catching.size) why.push(`${file}: the ${what} caught none of ${tried.length} defects planted in it: no test exercises it`);
    else if (missed.length) why.push(`${file}: the ${what} catch no defect planted in ${missed.slice(0, 4).join(', ')}: what they do is not tested`);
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
  // Looked at again: a process the worker left behind that writes while the floor judges is seen here. One that
  // waits until after is outside what this library can see; the floor runner's sandbox has to end it.
  const late = new Set<string>();
  walk(repo, '', late, judged);
  const lateOutside = outsideOf(late).filter((p) => !touched.has(p));
  if (lateOutside.length) why.push(`while the floor judged, ${lateOutside.length} path(s) outside the order changed: ${lateOutside.slice(0, 5).join(', ')} (a process the worker left behind)`);
  return done();
}

/**
 * Whether an order is accepted, read from the floor's own log: the chain must hold, and every entry must carry the
 * floor runner's signature (namespace zthr-floor) by one of `keys`, over exactly what it records. An unsigned entry,
 * or one any other key signed (a worker appending to the file), makes nothing in the log evidence.
 */
export async function acceptedIn(logPath: string, orderId: string, keys: readonly PublicKey[]): Promise<{ state: 'pass' | 'fail' | 'not run'; why: string }> {
  if (!existsSync(logPath)) return { state: 'not run', why: 'the floor has no log' };
  if (!keys.length) return { state: 'not run', why: 'no floor key is given, so no entry can be verified' };
  const entries = parseLog(readFileSync(logPath, 'utf8'));
  const bad = await verifyEntries(entries);
  if (bad) return { state: 'not run', why: `the floor's log does not hold (${bad}), so nothing in it is evidence` };
  for (const [i, e] of entries.entries()) {
    const { by, signature, ...detail } = (e.detail ?? {}) as { by?: string; signature?: string };
    if (!signature) return { state: 'not run', why: `entry ${e.n} is not signed by the floor, so nothing in the log is evidence` };
    const v = verifySsh(floorText(i ? entries[i - 1]!.hash : '0'.repeat(64), e.action, e.target, detail), signature, FLOOR_NAMESPACE, [...keys]);
    if (!v.ok) return { state: 'not run', why: `entry ${e.n} (${String(by)}) is not the floor's signature: ${v.why}; nothing in the log is evidence` };
  }
  const last = entries.filter((e) => e.target === orderId).at(-1);
  if (!last) return { state: 'not run', why: `${orderId} was never judged` };
  const d = last.detail as { ran?: Ran[] } | undefined;
  if (last.action === 'accept' && !(d?.ran ?? []).every((r) => /^[0-9a-f]{64}$/.test(r.digest))) return { state: 'fail', why: 'an acceptance with no digest of its output is not evidence' };
  return last.action === 'accept' ? { state: 'pass', why: `accepted at entry ${last.n}` } : { state: 'fail', why: `refused at entry ${last.n}` };
}
