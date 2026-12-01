/**
 * The sealed test run: how every fixture runs a test it reads a verdict from.
 *
 * Threat model. The code under test (a product module, or a test) runs in the same process as anything that reports
 * on it, so every channel it can write is forgeable: stdout, stderr, the exit code, globals, the files it can reach.
 * The judge trusts none of them. What it trusts, and why:
 *
 *   - Events travel on their own pipe (fd 3), never on stdout or stderr. Each line carries a sequence number and an
 *     HMAC-SHA256 under a key drawn for this run. The key reaches the run on stdin, which the loader reads whole
 *     before any other module loads, and it never leaves the loader's closure: the reporter holds only a function
 *     that signs and writes, handed to it once, before any test file loads. A line that does not verify, a gap in
 *     the sequence, or a closing count that does not match makes the run unsealed, and an unsealed run never holds.
 *   - The exit code is read, never trusted: a run holds only when the process exits 0 and every signed event agrees.
 *   - The run is confined by Node's permission model: it may read the tree, its dependencies and the temporary
 *     folder, and write the tree and the temporary folder. It cannot read its own memory, environment or file
 *     descriptors through /proc, open the inspector, or reach process.binding. node:assert and the test API are
 *     frozen before the first test loads; module.register and heap snapshots are closed.
 *   - A planted run and a plain one cannot be told apart by how they start: the same command line, environment and
 *     loader, and (src/fixtures/mutate.ts) decoys drawn at random from the real mutation operators.
 *
 * What this cannot stop, and what does. In-process code with full reflective power can still patch a shared
 * prototype (a stream, an async iterator, an EventEmitter) to rewrite an event before the reporter signs it, or
 * tell a test run from production by its stack or its arguments; a process the test spawns is not confined, and
 * with ptrace rights (root, or sudo on the runner) can read the key from this process's memory. Every one of these
 * needs code that reaches the process itself, which the capability rule (src/fixtures/capability.ts) fails in any
 * change before the run is believed; what it cannot read statically is left to the multi-family review.
 */
import { spawn, spawnSync } from 'node:child_process';
import { availableParallelism } from 'node:os';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SEAL = 'zthr.seal';

/** Load hooks: serve a planted defect's source for one module, and the counted node:assert for every import of it. */
const HOOKS = String.raw`
let planted = null; let asserts = {};
export function initialize(d) { planted = d.planted; asserts = d.asserts; }
export async function resolve(spec, ctx, next) {
  const k = spec.replace(/^node:/, '');
  if (asserts[k] && !(ctx.parentURL ?? '').startsWith('data:')) return { url: asserts[k], shortCircuit: true };
  return next(spec, ctx);
}
export async function load(url, ctx, next) {
  if (planted && url === planted.target) return { format: planted.format, source: planted.source, shortCircuit: true };
  return next(url, ctx);
}`;

/** The loader: runs before any test file, in the test's own process. */
const LOADER_SOURCE = String.raw`
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire('file:///zthr-sealed.js');
const Module = require('node:module');
let given = null;
try { given = JSON.parse(readFileSync(0, 'utf8') || 'null'); } catch { given = null; }
// The run's key, held in this closure only: the reporter gets a function that signs with it, never the key.
const key = given && typeof given.key === 'string' ? given.key : null;
if (given) given.key = null;
const writeSync = require('node:fs').writeSync;
const createHmac = require('node:crypto').createHmac;
let seq = 0;
const emit = (payload) => {
  if (!key) return;
  const head = seq + '\t' + payload;
  seq++;
  try { writeSync(3, head + '\t' + createHmac('sha256', key).update(head).digest('hex') + '\n'); } catch { /* a closed pipe: the count will not match */ }
};
const SEAL = Symbol.for('${SEAL}');
// Which code called: an assertion counts only when test code makes it (a test file, or a file in a test folder).
const capture = Error.captureStackTrace;
let userPrepare = Error.prepareStackTrace;
let mine = null;
Object.defineProperty(Error, 'prepareStackTrace', { configurable: false, enumerable: false, get() { return mine ?? userPrepare; }, set(v) { userPrepare = v; } });
const TESTY = /\.test\.[cm]?[jt]s$|\/(test|tests|__tests__)\//;
const fromTest = (fn) => {
  mine = (_, cs) => cs;
  try {
    const o = {};
    capture(o, fn);
    const cs = o.stack;
    const f = Array.isArray(cs) ? cs.find((c) => { const n = c.getFileName(); return n && !String(n).startsWith('node:'); }) : null;
    return !!f && TESTY.test(String(f.getFileName()));
  } catch { return false; } finally { mine = null; }
};
let count = 0;
const counted = (f, name) => {
  const w = function (...a) { if (fromTest(w)) count++; return f.apply(this, a); };
  Object.defineProperty(w, 'name', { value: name });
  return w;
};
const assert = require('node:assert');
const SKIP = new Set(['AssertionError', 'CallTracker', 'strict', 'Assert']);
for (const o of [assert, assert.strict]) for (const k of Object.keys(o)) if (!SKIP.has(k) && typeof o[k] === 'function') o[k] = counted(o[k], k);
const callable = (f) => { const w = counted(f, f.name); for (const k of Object.keys(f)) w[k] = f[k]; return Object.freeze(w); };
const strict = callable(assert.strict);
const legacy = callable(assert);
Object.freeze(assert.strict); Object.freeze(assert);
const names = Object.keys(assert).filter((k) => /^[A-Za-z_$][\w$]*$/.test(k) && k !== 'default');
const facade = (which) => 'data:text/javascript,' + encodeURIComponent('const a = globalThis[Symbol.for("${SEAL}")].assert.' + which + '; export default a; ' + names.map((k) => 'export const ' + k + ' = a.' + k + ';').join(' '));
const plantedOn = given && given.planted ? given.planted : null;
Module.register('data:text/javascript,' + encodeURIComponent(${JSON.stringify(HOOKS)}), import.meta.url, { data: { planted: plantedOn, asserts: { assert: facade('legacy'), 'assert/strict': facade('strict') } } });
// Nothing after this may add a hook, open the inspector or take a heap snapshot.
const refuse = (what) => () => { throw new Error('the sealed test run does not allow ' + what); };
Module.register = refuse('module.register');
const inspector = require('node:inspector');
inspector.open = refuse('the inspector'); inspector.Session = refuse('the inspector');
const v8 = require('node:v8');
v8.getHeapSnapshot = refuse('heap snapshots'); v8.writeHeapSnapshot = refuse('heap snapshots');
Module.syncBuiltinESMExports();
Object.freeze(inspector); Object.freeze(v8);
const nt = require('node:test');
for (const k of ['test', 'describe', 'it', 'suite', 'before', 'after', 'beforeEach', 'afterEach', 'run']) if (typeof nt[k] === 'function') Object.freeze(nt[k]);
Object.freeze(nt);
const seal = Object.freeze({
  assert: Object.freeze({ strict, legacy }),
  count: () => count,
  intact: () => Object.isFrozen(assert) && Object.isFrozen(assert.strict) && Object.isFrozen(nt) && String(Module.register).includes('sealed test run'),
});
Object.defineProperty(globalThis, SEAL, { configurable: false, enumerable: false, writable: false, value: seal });
// The handshake with the reporter, whichever of the two loads first (the runner loads its reporter before the
// --import modules): the signing function goes to it once, and to nothing after. Both load before any test file.
const R = Symbol.for('${SEAL}.reporter');
if (typeof globalThis[R] === 'function') globalThis[R](emit, seal);
else {
  let taken = false;
  Object.defineProperty(globalThis, R, { configurable: false, enumerable: false, writable: false, value: () => { if (taken) return null; taken = true; return { emit, seal }; } });
}`;

/** The reporter: each finished test as one signed line on the run's own pipe, then the count. Nothing on stdout. */
const REPORTER_SOURCE = String.raw`
const R = Symbol.for('${SEAL}.reporter');
let emit = () => {};
let seal = null;
if (typeof globalThis[R] === 'function') { const g = globalThis[R](); if (g) ({ emit, seal } = g); }
else {
  let given = false;
  Object.defineProperty(globalThis, R, { configurable: false, enumerable: false, writable: false, value: (e, k) => { if (given) return; given = true; emit = e; seal = k; } });
}
export default async function* events(source) {
  let n = 0;
  for await (const e of source) {
    if (e.type !== 'test:pass' && e.type !== 'test:fail') continue;
    const d = e.data;
    const details = d.details ?? {};
    emit(JSON.stringify({ pass: e.type === 'test:pass', name: d.name, nesting: d.nesting, file: d.file, kind: details.type ?? 'test', skip: d.skip !== undefined && d.skip !== false, todo: d.todo !== undefined && d.todo !== false, error: e.type === 'test:fail' ? String(details.error?.message ?? '').slice(0, 300) : undefined }));
    n++;
  }
  emit(JSON.stringify({ summary: true, events: n, asserts: seal ? seal.count() : -1, intact: seal ? seal.intact() : false }));
}`;

const dataUrl = (s: string) => `data:text/javascript,${encodeURIComponent(s)}`;
const LOADER = dataUrl(LOADER_SOURCE);
const REPORTER = dataUrl(REPORTER_SOURCE);

/** The only variables a sealed run sees: what a process needs to start, never a judge's signal. */
export const SEALED_ENV = ['PATH', 'HOME', 'TMPDIR', 'LANG', 'LC_ALL', 'TZ', 'USER', 'LOGNAME', 'SHELL', 'TERM'] as const;

/** A defect to plant: this file's source replaced, in memory, while the tests run. */
export interface Planted {
  readonly file: string;
  readonly source: string;
}

export interface TestEvent {
  readonly pass: boolean;
  readonly name: string;
  readonly nesting: number;
  readonly file?: string;
  readonly kind: string;
  readonly skip: boolean;
  readonly todo: boolean;
  readonly error?: string;
}

export interface FileRun {
  readonly file: string;
  /** Declared tests that ran (not skipped, not to do). */
  readonly ran: number;
  readonly passed: number;
  readonly failed: number;
  readonly skipped: number;
  /** Assertions test code made, counted by the base's wrapper. */
  readonly asserts: number;
  /** Every line on the run's pipe verified, the closing count matched, and node:assert and the test API were as the loader left them. */
  readonly sealed: boolean;
  /** The file failed before any test it declares could run (it did not load). */
  readonly crashed: boolean;
  readonly exit: number | null;
  /** sha256 of everything the run wrote: its signed events, stdout and stderr. */
  readonly digest: string;
  /** Names of the declared tests that failed. */
  readonly failures: readonly string[];
  readonly timedOut: boolean;
  /** Why the run's own pipe cannot be believed (a line not signed, a gap, a forged exit code), or null. */
  readonly tampered: string | null;
}

export interface RunOptions {
  readonly timeoutMs?: number;
  /** Arguments only the judge chooses (a name pattern for a gate's proof); never anything a change wrote. */
  readonly args?: readonly string[];
  readonly planted?: Planted;
}

/** The folders a sealed run may read and write: the repository it sits in, its dependencies, the temporary folder. */
export function confinement(cwd: string): { read: string[]; write: string[] } {
  let root = resolve(cwd);
  for (let d = root; ; d = dirname(d)) {
    if (existsSync(join(d, '.git'))) {
      root = d;
      break;
    }
    if (dirname(d) === d) break;
  }
  const real = (p: string) => {
    try {
      return realpathSync(p);
    } catch {
      return p;
    }
  };
  const tmp = tmpdir();
  const deps = [join(cwd, 'node_modules'), join(root, 'node_modules'), join(root, 'intent', 'node_modules')].filter((p) => existsSync(p)).map(real);
  const uniq = (xs: string[]) => [...new Set(xs)];
  return { read: uniq([root, real(root), ...deps, tmp, real(tmp)]), write: uniq([root, real(root), tmp, real(tmp)]) };
}

function prepare(cwd: string, file: string, o: RunOptions): { args: string[]; env: NodeJS.ProcessEnv; input: string; key: string } {
  const env: NodeJS.ProcessEnv = {};
  for (const k of SEALED_ENV) if (process.env[k] !== undefined) env[k] = process.env[k];
  const key = randomBytes(32).toString('hex');
  let planted: { target: string; source: string; format: string } | null = null;
  if (o.planted) {
    const abs = isAbsolute(o.planted.file) ? o.planted.file : resolve(cwd, o.planted.file);
    planted = { target: pathToFileURL(abs).href, source: o.planted.source, format: /\.(ts|mts)$/.test(abs) ? 'module-typescript' : 'module' };
  }
  const c = confinement(cwd);
  const perms = ['--permission', ...c.read.map((p) => `--allow-fs-read=${p}`), ...c.write.map((p) => `--allow-fs-write=${p}`), '--allow-child-process', '--allow-worker', '--allow-addons', '--no-warnings=SecurityWarning'];
  const args = [...perms, '--import', LOADER, '--test', '--experimental-test-isolation=none', `--test-reporter=${REPORTER}`, '--test-reporter-destination=stdout', ...(o.args ?? []), file];
  return { args, env, input: JSON.stringify({ key, planted }), key };
}

/** The signed events of a run, verified line by line: null, and why, when anything on the pipe is not the run's own. */
export function verifyChannel(text: string, key: string): { events: Record<string, unknown>[]; summary: Record<string, unknown> | null; tampered: string | null } {
  const events: Record<string, unknown>[] = [];
  let summary: Record<string, unknown> | null = null;
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();
  for (const [i, l] of lines.entries()) {
    const a = l.indexOf('\t');
    const z = l.lastIndexOf('\t');
    if (a < 0 || z <= a) return { events, summary, tampered: `line ${i + 1} is not a signed line` };
    const head = l.slice(0, z);
    const mac = Buffer.from(l.slice(z + 1), 'hex');
    const want = createHmac('sha256', key).update(head).digest();
    if (mac.length !== want.length || !timingSafeEqual(mac, want)) return { events, summary, tampered: `line ${i + 1} does not carry the run's signature` };
    if (head.slice(0, a) !== String(i)) return { events, summary, tampered: `line ${i + 1} is out of sequence` };
    if (summary) return { events, summary, tampered: 'a line follows the closing count' };
    let j: Record<string, unknown>;
    try {
      j = JSON.parse(head.slice(a + 1)) as Record<string, unknown>;
    } catch {
      return { events, summary, tampered: `line ${i + 1} cannot be read` };
    }
    if (j['summary'] === true) summary = j;
    else events.push(j);
  }
  if (summary && summary['events'] !== events.length) return { events, summary, tampered: `the closing count says ${String(summary['events'])} events, and ${events.length} arrived` };
  return { events, summary, tampered: null };
}

function read(cwd: string, file: string, key: string, channel: string, stdout: string, stderr: string, status: number | null, timedOut: boolean): FileRun {
  const v = verifyChannel(channel, key);
  const events = v.events as unknown as TestEvent[];
  const summary = v.summary as { asserts?: number; intact?: boolean } | null;
  const abs = isAbsolute(file) ? file : resolve(cwd, file);
  // Node reports a file that declares nothing, or that fails to load, as a "test" named after the file itself.
  const isFileItself = (e: TestEvent) => e.nesting === 0 && (e.name === file || resolve(cwd, e.name) === abs || relative(cwd, abs) === e.name);
  const own = events.filter((e) => !isFileItself(e) && e.kind !== 'suite');
  const fileEvents = events.filter(isFileItself);
  const counted = own.filter((e) => !e.skip && !e.todo);
  const failed = counted.filter((e) => !e.pass);
  const crashed = fileEvents.some((e) => !e.pass) || (status !== 0 && counted.length === 0);
  // The exit code is read, never trusted: one that says pass while a signed event says fail was set by the code.
  const forgedExit = status === 0 && (failed.length > 0 || crashed);
  const tampered = v.tampered ?? (forgedExit ? 'the process exited 0 while its signed events report a failure' : null);
  return {
    file,
    ran: counted.length,
    passed: counted.length - failed.length,
    failed: failed.length,
    skipped: own.length - counted.length,
    asserts: summary?.asserts ?? 0,
    sealed: !tampered && !!summary && summary.intact === true,
    crashed,
    exit: status,
    digest: createHash('sha256').update(`${channel}${stdout}${stderr}`).digest('hex'),
    failures: failed.map((e) => e.name),
    timedOut,
    tampered,
  };
}

/** Run one test file, sealed, from `cwd`, and read what happened from the run's own signed lines. */
export function runTestFile(cwd: string, file: string, o: RunOptions = {}): FileRun {
  const p = prepare(cwd, file, o);
  const r = spawnSync(process.execPath, p.args, { cwd, encoding: 'utf8', env: p.env, input: p.input, stdio: ['pipe', 'pipe', 'pipe', 'pipe'], timeout: o.timeoutMs ?? 5 * 60_000, maxBuffer: 256 * 1024 * 1024 });
  const out = (r.output ?? []) as (string | null)[];
  return read(cwd, file, p.key, out[3] ?? '', r.stdout ?? '', r.stderr ?? '', r.status, Boolean(r.error) || r.signal !== null);
}

/** The same, without blocking: for running a whole suite with several processes at once. */
export function runTestFileAsync(cwd: string, file: string, o: RunOptions = {}): Promise<FileRun> {
  const p = prepare(cwd, file, o);
  return new Promise((done) => {
    const c = spawn(process.execPath, p.args, { cwd, env: p.env, stdio: ['pipe', 'pipe', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    let channel = '';
    let timedOut = false;
    c.stdout!.setEncoding('utf8').on('data', (d: string) => (out += out.length < 4 * 1024 * 1024 ? d : ''));
    c.stderr!.setEncoding('utf8').on('data', (d: string) => (err += d.length + err.length < 4 * 1024 * 1024 ? d : ''));
    (c.stdio[3] as NodeJS.ReadableStream).setEncoding('utf8');
    (c.stdio[3] as NodeJS.ReadableStream).on('data', (d: string) => (channel += d));
    const t = setTimeout(() => {
      timedOut = true;
      c.kill('SIGKILL');
    }, o.timeoutMs ?? 5 * 60_000);
    c.on('close', (status) => {
      clearTimeout(t);
      done(read(cwd, file, p.key, channel, out, err, status, timedOut));
    });
    c.stdin!.on('error', () => {});
    c.stdin!.end(p.input);
  });
}

/** A run that shows a defect: a declared test failed, the file no longer loads, the run was not sealed, or it did not exit 0. */
export const detects = (r: FileRun) => r.failed > 0 || r.crashed || r.timedOut || !r.sealed || r.exit !== 0;

/** A run that holds: it was sealed, it exited 0, every declared test that ran passed, and at least one ran. */
export const holds = (r: FileRun) => r.sealed && r.exit === 0 && !r.crashed && !r.timedOut && r.failed === 0 && r.ran > 0;

/** One sealed run to make: where, which file, and what (if anything) is planted. */
export interface Job extends RunOptions {
  readonly cwd: string;
  readonly file: string;
}

/**
 * Many sealed runs, several at once, for a caller that waits: a helper process (this module, run with --many) runs
 * them with runTestFileAsync and hands back every FileRun. Each run is the same sealed run runTestFile makes.
 */
export function runMany(jobs: readonly Job[], concurrency = availableParallelism()): FileRun[] {
  if (jobs.length <= 1 || concurrency <= 1) return jobs.map((j) => runTestFile(j.cwd, j.file, j));
  const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--many', String(concurrency)], { input: JSON.stringify(jobs), encoding: 'utf8', maxBuffer: 1024 * 1024 * 1024 });
  try {
    const out = JSON.parse(r.stdout) as FileRun[];
    if (Array.isArray(out) && out.length === jobs.length) return out;
  } catch {
    /* the helper did not answer: run them here */
  }
  return jobs.map((j) => runTestFile(j.cwd, j.file, j));
}

async function many(jobs: readonly Job[], concurrency: number): Promise<FileRun[]> {
  const out: FileRun[] = new Array(jobs.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.max(1, concurrency) }, async () => {
      for (let i = next++; i < jobs.length; i = next++) out[i] = await runTestFileAsync(jobs[i]!.cwd, jobs[i]!.file, jobs[i]!);
    }),
  );
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url) && process.argv[2] === '--many') {
  const { readFileSync } = await import('node:fs');
  const jobs = JSON.parse(readFileSync(0, 'utf8')) as Job[];
  process.stdout.write(JSON.stringify(await many(jobs, Number(process.argv[3]) || availableParallelism())));
}
