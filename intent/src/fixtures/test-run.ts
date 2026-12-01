/**
 * The sealed test run: how every fixture runs a test it reads a verdict from. A green run means the tests really ran,
 * unweakened, against the real product.
 *
 *   - The judge builds the process itself: Node, a fixed command line (the base's loader and reporter, in-process
 *     isolation, nothing from a package.json script, an .npmrc, NODE_OPTIONS or any --test-* flag the change
 *     wrote), and an environment cut to a fixed list. No variable says whether a defect is planted.
 *   - What the judge hands the run (a planted defect, or none, and a secret the reporter signs its lines with)
 *     comes on stdin, which the loader reads whole before any test loads. A planted run and a plain one have the
 *     same command line, environment and loader; they differ only in the module the defect is planted in.
 *   - node:assert and the test API are frozen before the first test loads, so neither a test nor the product can
 *     replace an assertion or the runner. Every assertion called from test code is counted through the base's own
 *     wrapper; module.register, the inspector and heap snapshots are closed, so nothing can reach the secret.
 *   - The reporter writes each finished test, and a closing count, as JSON lines that carry the secret. A line a
 *     test prints without it is not an event. A run that does not end with the reporter's own count is not sealed,
 *     and an unsealed run is never a pass.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { isAbsolute, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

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
const secret = given && given.secret;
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
// The handshake with the reporter, whichever loaded first: the secret goes to it once, and to nothing after.
const R = Symbol.for('${SEAL}.reporter');
if (typeof globalThis[R] === 'function') globalThis[R](secret, seal);
else {
  let taken = false;
  Object.defineProperty(globalThis, R, { configurable: false, enumerable: false, writable: false, value: () => { if (taken) return null; taken = true; return { secret, seal }; } });
}`;

/** The reporter: each finished test as one JSON line, then the count, every line carrying the run's secret. */
const REPORTER_SOURCE = String.raw`
const R = Symbol.for('${SEAL}.reporter');
let secret = null;
let seal = null;
if (typeof globalThis[R] === 'function') { const g = globalThis[R](); if (g) ({ secret, seal } = g); }
else {
  let given = false;
  Object.defineProperty(globalThis, R, { configurable: false, enumerable: false, writable: false, value: (s, k) => { if (given) return; given = true; secret = s; seal = k; } });
}
export default async function* events(source) {
  for await (const e of source) {
    if (e.type !== 'test:pass' && e.type !== 'test:fail') continue;
    const d = e.data;
    const details = d.details ?? {};
    yield JSON.stringify({ secret, pass: e.type === 'test:pass', name: d.name, nesting: d.nesting, file: d.file, kind: details.type ?? 'test', skip: d.skip !== undefined && d.skip !== false, todo: d.todo !== undefined && d.todo !== false, error: e.type === 'test:fail' ? String(details.error?.message ?? '').slice(0, 300) : undefined }) + '\n';
  }
  yield JSON.stringify({ secret, summary: true, asserts: seal ? seal.count() : -1, intact: seal ? seal.intact() : false }) + '\n';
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
  /** The reporter closed the run with its own count, and node:assert and the test API were as the loader left them. */
  readonly sealed: boolean;
  /** The file failed before any test it declares could run (it did not load). */
  readonly crashed: boolean;
  readonly exit: number | null;
  /** sha256 of everything the run printed. */
  readonly digest: string;
  /** Names of the declared tests that failed. */
  readonly failures: readonly string[];
  readonly timedOut: boolean;
}

export interface RunOptions {
  readonly timeoutMs?: number;
  /** Arguments only the judge chooses (a name pattern for a gate's proof); never anything a change wrote. */
  readonly args?: readonly string[];
  readonly planted?: Planted;
}

function prepare(cwd: string, file: string, o: RunOptions): { args: string[]; env: NodeJS.ProcessEnv; input: string; secret: string } {
  const env: NodeJS.ProcessEnv = {};
  for (const k of SEALED_ENV) if (process.env[k] !== undefined) env[k] = process.env[k];
  const secret = randomBytes(24).toString('hex');
  let planted: { target: string; source: string; format: string } | null = null;
  if (o.planted) {
    const abs = isAbsolute(o.planted.file) ? o.planted.file : resolve(cwd, o.planted.file);
    planted = { target: pathToFileURL(abs).href, source: o.planted.source, format: /\.(ts|mts)$/.test(abs) ? 'module-typescript' : 'module' };
  }
  const args = ['--import', LOADER, '--test', '--experimental-test-isolation=none', `--test-reporter=${REPORTER}`, '--test-reporter-destination=stdout', ...(o.args ?? []), file];
  return { args, env, input: JSON.stringify({ secret, planted }), secret };
}

function read(cwd: string, file: string, secret: string, stdout: string, stderr: string, status: number | null, timedOut: boolean): FileRun {
  const lines = stdout
    .split('\n')
    .filter((l) => l.startsWith('{'))
    .flatMap((l) => {
      try {
        const j = JSON.parse(l) as Record<string, unknown>;
        return j['secret'] === secret ? [j] : [];
      } catch {
        return [];
      }
    });
  const summary = lines.find((j) => j['summary'] === true) as { asserts: number; intact: boolean } | undefined;
  const events = lines.filter((j) => j['summary'] !== true) as unknown as TestEvent[];
  const abs = isAbsolute(file) ? file : resolve(cwd, file);
  // Node reports a file that declares nothing, or that fails to load, as a "test" named after the file itself.
  const isFileItself = (e: TestEvent) => e.nesting === 0 && (e.name === file || resolve(cwd, e.name) === abs || relative(cwd, abs) === e.name);
  const own = events.filter((e) => !isFileItself(e) && e.kind !== 'suite');
  const fileEvents = events.filter(isFileItself);
  const counted = own.filter((e) => !e.skip && !e.todo);
  const failed = counted.filter((e) => !e.pass);
  const sealed = !!summary && summary.intact === true;
  return {
    file,
    ran: counted.length,
    passed: counted.length - failed.length,
    failed: failed.length,
    skipped: own.length - counted.length,
    asserts: summary?.asserts ?? 0,
    sealed,
    crashed: fileEvents.some((e) => !e.pass) || (status !== 0 && counted.length === 0),
    exit: status,
    digest: createHash('sha256').update(`${stdout}${stderr}`).digest('hex'),
    failures: failed.map((e) => e.name),
    timedOut,
  };
}

/** Run one test file, sealed, from `cwd`, and read what happened from the reporter's own lines. */
export function runTestFile(cwd: string, file: string, o: RunOptions = {}): FileRun {
  const p = prepare(cwd, file, o);
  const r = spawnSync(process.execPath, p.args, { cwd, encoding: 'utf8', env: p.env, input: p.input, timeout: o.timeoutMs ?? 5 * 60_000, maxBuffer: 256 * 1024 * 1024 });
  return read(cwd, file, p.secret, r.stdout ?? '', r.stderr ?? '', r.status, Boolean(r.error) || r.signal !== null);
}

/** The same, without blocking: for running a whole suite with several processes at once. */
export function runTestFileAsync(cwd: string, file: string, o: RunOptions = {}): Promise<FileRun> {
  const p = prepare(cwd, file, o);
  return new Promise((done) => {
    const c = spawn(process.execPath, p.args, { cwd, env: p.env, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    let timedOut = false;
    c.stdout.setEncoding('utf8').on('data', (d: string) => (out += d));
    c.stderr.setEncoding('utf8').on('data', (d: string) => (err += d.length + err.length < 4 * 1024 * 1024 ? d : ''));
    const t = setTimeout(() => {
      timedOut = true;
      c.kill('SIGKILL');
    }, o.timeoutMs ?? 5 * 60_000);
    c.on('close', (status) => {
      clearTimeout(t);
      done(read(cwd, file, p.secret, out, err, status, timedOut));
    });
    c.stdin.on('error', () => {});
    c.stdin.end(p.input);
  });
}

/** A run that shows a defect: a declared test failed, the file no longer loads, or the run was not sealed. */
export const detects = (r: FileRun) => r.failed > 0 || r.crashed || r.timedOut || !r.sealed;

/** A run that holds: it was sealed, every declared test that ran passed, and at least one ran. */
export const holds = (r: FileRun) => r.sealed && !r.crashed && !r.timedOut && r.failed === 0 && r.ran > 0;
