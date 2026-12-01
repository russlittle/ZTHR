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
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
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
  // Code under test loads files and Node's own modules, never code carried in a URL.
  if (/^(data|blob|https?|ftp|wss?):/i.test(spec)) throw new Error('the sealed test run does not load modules from ' + spec.slice(0, 12) + ' URLs');
  return next(spec, ctx);
}
export async function load(url, ctx, next) {
  // Planted by the file it is, whatever query or fragment names it: no import can fetch the module unplanted.
  if (planted && url.replace(/[?#].*$/s, '') === planted.target) return { format: planted.format, source: planted.source, shortCircuit: true };
  return next(url, ctx);
}`;

/** The loader: runs before any test file, in the test's own process. */
const LOADER_SOURCE = String.raw`
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire('file:///zthr-sealed.js');
const Module = require('node:module');
// The run's key arrives first on stdin, as 64 hex digits: it is turned into bytes held in this closure, and the bytes it
// came in are zeroed. The planted defect, if any, follows as JSON.
const fsMod = require('node:fs');
const writeSync = fsMod.writeSync;
const input = (() => { try { return fsMod.readFileSync(0); } catch { return null; } })();
const KEY = new Uint8Array(32);
let keyed = false;
let given = null;
if (input && input.length >= 65) {
  const hexv = (c) => (c >= 48 && c <= 57 ? c - 48 : c >= 97 && c <= 102 ? c - 87 : -1);
  keyed = true;
  for (let i = 0; i < 32; i++) { const hi = hexv(input[2 * i]); const lo = hexv(input[2 * i + 1]); if (hi < 0 || lo < 0) keyed = false; KEY[i] = (hi << 4) | lo; }
  try { given = JSON.parse(input.subarray(65).toString('utf8') || 'null'); } catch { given = null; }
  input.fill(0);
}
// HMAC-SHA256 in this closure, on typed arrays and integer arithmetic only: nothing code under test can patch (a
// prototype, JSON, crypto) is on the path from an event to its signature.
const K256 = new Uint32Array([0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2]);
const sha256 = (bytes, n) => {
  const total = ((n + 9 + 63) >>> 6) << 6;
  const m = new Uint8Array(total);
  for (let i = 0; i < n; i++) m[i] = bytes[i];
  m[n] = 0x80;
  const bits = n * 8;
  m[total - 4] = (bits >>> 24) & 255; m[total - 3] = (bits >>> 16) & 255; m[total - 2] = (bits >>> 8) & 255; m[total - 1] = bits & 255;
  m[total - 5] = Math_floor(bits / 4294967296) & 255;
  const H = new Uint32Array([0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19]);
  const W = new Uint32Array(64);
  for (let o = 0; o < total; o += 64) {
    for (let t = 0; t < 16; t++) W[t] = (m[o + 4 * t] << 24) | (m[o + 4 * t + 1] << 16) | (m[o + 4 * t + 2] << 8) | m[o + 4 * t + 3];
    for (let t = 16; t < 64; t++) {
      const x = W[t - 15]; const y = W[t - 2];
      const s0 = ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3);
      const s1 = ((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10);
      W[t] = (W[t - 16] + s0 + W[t - 7] + s1) >>> 0;
    }
    let a = H[0], b = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
    for (let t = 0; t < 64; t++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const t1 = (h + S1 + ((e & f) ^ (~e & g)) + K256[t] + W[t]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const t2 = (S0 + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0; H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0; H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0; H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
  }
  const out = new Uint8Array(32);
  for (let i = 0; i < 8; i++) { out[4 * i] = H[i] >>> 24; out[4 * i + 1] = (H[i] >>> 16) & 255; out[4 * i + 2] = (H[i] >>> 8) & 255; out[4 * i + 3] = H[i] & 255; }
  return out;
};
const Math_floor = Math.floor;
const charCode = Function.prototype.call.bind(String.prototype.charCodeAt);
const fromCode = String.fromCharCode;
const HEX = '0123456789abcdef';
const utf8 = (s) => {
  const out = new Uint8Array(s.length * 3 + 8);
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    let c = charCode(s, i);
    if (c >= 0xd800 && c < 0xdc00 && i + 1 < s.length) { const d = charCode(s, i + 1); if (d >= 0xdc00 && d < 0xe000) { c = 0x10000 + ((c - 0xd800) << 10) + (d - 0xdc00); i++; } }
    if (c < 0x80) out[n++] = c;
    else if (c < 0x800) { out[n++] = 0xc0 | (c >> 6); out[n++] = 0x80 | (c & 63); }
    else if (c < 0x10000) { out[n++] = 0xe0 | (c >> 12); out[n++] = 0x80 | ((c >> 6) & 63); out[n++] = 0x80 | (c & 63); }
    else { out[n++] = 0xf0 | (c >> 18); out[n++] = 0x80 | ((c >> 12) & 63); out[n++] = 0x80 | ((c >> 6) & 63); out[n++] = 0x80 | (c & 63); }
  }
  return { out, n };
};
const hmacHex = (text) => {
  const { out, n } = utf8(text);
  const inner = new Uint8Array(64 + n);
  const outer = new Uint8Array(64 + 32);
  for (let i = 0; i < 64; i++) { const k = i < 32 ? KEY[i] : 0; inner[i] = k ^ 0x36; outer[i] = k ^ 0x5c; }
  for (let i = 0; i < n; i++) inner[64 + i] = out[i];
  const ih = sha256(inner, 64 + n);
  for (let i = 0; i < 32; i++) outer[64 + i] = ih[i];
  const d = sha256(outer, 96);
  let h = '';
  for (let i = 0; i < 32; i++) h += HEX[d[i] >> 4] + HEX[d[i] & 15];
  return h;
};
// Each event a list of [name, value] pairs of strings, numbers and booleans, written out here as JSON: no JSON.stringify,
// no toJSON, no prototype method between the event and its signature.
const quote = (s) => {
  let o = '"';
  for (let i = 0; i < s.length; i++) {
    const c = charCode(s, i);
    o += c === 34 ? '\\"' : c === 92 ? '\\\\' : c < 32 || c === 0x2028 || c === 0x2029 ? '\\u' + HEX[c >> 12] + HEX[(c >> 8) & 15] + HEX[(c >> 4) & 15] + HEX[c & 15] : fromCode(c);
  }
  return o + '"';
};
const json = (pairs) => {
  let o = '{';
  let first = true;
  for (let i = 0; i < pairs.length; i++) {
    const k = pairs[i][0]; const v = pairs[i][1];
    const t = typeof v;
    if (t !== 'string' && t !== 'number' && t !== 'boolean') continue;
    o += (first ? '' : ',') + quote(k) + ':' + (t === 'string' ? quote(v) : t === 'number' ? (v === v && v !== Infinity && v !== -Infinity ? '' + v : 'null') : v ? 'true' : 'false');
    first = false;
  }
  return o + '}';
};
let seq = 0;
const emit = (pairs) => {
  if (!keyed) return;
  const head = '' + seq + '\t' + json(pairs);
  seq++;
  try { writeSync(3, head + '\t' + hmacHex(head) + '\n'); } catch { /* a closed pipe: the count will not match */ }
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
    return !!f && TESTY.test(String(f.getFileName())) ? String(f.getFileName()) + ':' + f.getLineNumber() + ':' + f.getColumnNumber() : null;
  } catch { return null; } finally { mine = null; }
};
// Assertions are counted by where they are written, not by how often they run: a loop of assert.ok(true) is one.
const sites = new Set();
const counted = (f, name) => {
  const w = function (...a) { const at = fromTest(w); if (at) sites.add(at); return f.apply(this, a); };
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
v8.getHeapSnapshot = refuse('heap snapshots'); v8.writeHeapSnapshot = refuse('heap snapshots'); v8.setFlagsFromString = refuse('V8 flags'); v8.queryObjects = refuse('heap queries');
// A worker runs a file from the tree, never code given as a string or a URL.
const wt = require('node:worker_threads');
const RealWorker = wt.Worker;
wt.Worker = class extends RealWorker { constructor(f, o) { if ((o && o.eval) || typeof f !== 'string' && !(f instanceof URL) || /^(data|blob|https?):/i.test(String(f))) throw new Error('the sealed test run does not allow a worker given code'); super(f, o); } };
Object.freeze(wt);
Module.syncBuiltinESMExports();
Object.freeze(inspector); Object.freeze(v8);
const nt = require('node:test');
for (const k of ['test', 'describe', 'it', 'suite', 'before', 'after', 'beforeEach', 'afterEach', 'run']) if (typeof nt[k] === 'function') Object.freeze(nt[k]);
Object.freeze(nt);
const seal = Object.freeze({
  assert: Object.freeze({ strict, legacy }),
  count: () => sites.size,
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
// Everything this reporter uses is taken now, when it loads, before any test file or product module: what they do
// to JSON, String, Object or any prototype later changes nothing here.
const hasOwn = Object.hasOwn;
const slice = Function.prototype.call.bind(String.prototype.slice);
const own = (o, k) => (o !== null && typeof o === 'object' && hasOwn(o, k) ? o[k] : undefined);
const R = Symbol.for('${SEAL}.reporter');
let emit = () => {};
let seal = null;
if (typeof globalThis[R] === 'function') { const g = globalThis[R](); if (g) { emit = g.emit; seal = g.seal; } }
else {
  let given = false;
  Object.defineProperty(globalThis, R, { configurable: false, enumerable: false, writable: false, value: (e, k) => { if (given) return; given = true; emit = e; seal = k; } });
}
export default async function* events(source) {
  let n = 0;
  for await (const e of source) {
    const type = own(e, 'type');
    if (type !== 'test:pass' && type !== 'test:fail') continue;
    const d = own(e, 'data');
    const details = own(d, 'details');
    const skip = own(d, 'skip');
    const todo = own(d, 'todo');
    const err = own(details, 'error');
    const msg = own(err, 'message');
    const kind = own(details, 'type');
    emit([['pass', type === 'test:pass'], ['name', own(d, 'name')], ['nesting', own(d, 'nesting')], ['file', own(d, 'file')], ['kind', typeof kind === 'string' ? kind : 'test'], ['skip', skip !== undefined && skip !== false], ['todo', todo !== undefined && todo !== false], ['error', type === 'test:fail' ? (typeof msg === 'string' ? slice(msg, 0, 300) : '') : undefined]]);
    n++;
  }
  emit([['summary', true], ['events', n], ['asserts', seal ? seal.count() : -1], ['intact', seal ? seal.intact() : false]]);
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
  /** Every line on the pipe verified and the count closed (true even when the exit code was forged over a failure). */
  readonly verified?: boolean;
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

/**
 * What a sealed run's child processes find on PATH in place of git, npm, npx and ssh-keygen. git runs with no system
 * or user configuration (a judge-written one), no hooks, no fsmonitor and no pager, and only in a repository whose own
 * configuration sets nothing on an allow-list's outside (no alias, filter, driver, helper, editor or program): it
 * cannot be made to run a program. npm and npx do not run. ssh-keygen loads no provider library. A Node child inherits
 * NODE_OPTIONS, which puts it under the same permission model as the run.
 */
const GIT_SAFE = String.raw`^(core\.(repositoryformatversion|filemode|bare|logallrefupdates|ignorecase|precomposeunicode|autocrlf|symlinks|worktree|sharedrepository|quotepath|checkstat|trustctime)|user\.(name|email|signingkey)|commit\.gpgsign|tag\.gpgsign|init\.defaultbranch|remote\.[^.]+\.(url|fetch|pushurl|tagopt|mirror)|branch\.[^.]+\.(remote|merge|rebase)|extensions\.[a-z]+|gc\.[a-z]+|advice\.[a-z]+|safe\.directory|index\.[a-z]+|pack\.[a-z]+|pull\.(rebase|ff)|receive\.denycurrentbranch|maintenance\.auto|log\.showsignature|status\.showuntrackedfiles|transfer\.fsckobjects|fetch\.fsckobjects|merge\.conflictstyle|color\.[a-z.]+)$`;
let shimDir: string | null = null;
function shims(): string {
  if (shimDir && existsSync(shimDir)) return shimDir;
  const dir = mkdtempSync(join(tmpdir(), 'zthr-sealed-bin-'));
  const home = join(dir, 'home');
  mkdirSync(home);
  writeFileSync(join(home, '.gitconfig'), '[user]\n\tname = zthr sealed run\n\temail = sealed@zthr.invalid\n[commit]\n\tgpgsign = false\n[tag]\n\tgpgsign = false\n');
  const real = (name: string) => spawnSync('sh', ['-c', `command -v ${name}`], { encoding: 'utf8' }).stdout.trim();
  const git = real('git');
  const keygen = real('ssh-keygen');
  const write = (name: string, body: string) => {
    writeFileSync(join(dir, name), `#!/bin/bash\n${body}\n`);
    chmodSync(join(dir, name), 0o755);
  };
  write('git', [
    `REAL='${git}'`,
    `export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL='${join(home, '.gitconfig')}' HOME='${home}' GIT_TERMINAL_PROMPT=0 GIT_PAGER=cat PAGER=cat GIT_EDITOR=true GIT_SEQUENCE_EDITOR=true GIT_ASKPASS=true SSH_ASKPASS=true GIT_SSH_COMMAND=false GIT_EXTERNAL_DIFF= GIT_ALLOW_PROTOCOL=file:https`,
    'export GIT_CONFIG_COUNT=3 GIT_CONFIG_KEY_0=core.hooksPath GIT_CONFIG_VALUE_0=/dev/null GIT_CONFIG_KEY_1=core.fsmonitor GIT_CONFIG_VALUE_1=false GIT_CONFIG_KEY_2=core.pager GIT_CONFIG_VALUE_2=cat',
    `SAFE='${GIT_SAFE}'`,
    'refuse() { echo "the sealed test run does not let git $1" >&2; exit 97; }',
    'for a in "$@"; do case "$a" in --upload-pack*|--receive-pack*|--exec=*|--exec-path*|--template*|--config-env*|--ext-diff|--textconv|ext::*) refuse "take $a";; esac; done',
    'args=("$@"); i=0',
    'while [ $i -lt ${#args[@]} ]; do a="${args[$i]}"; case "$a" in',
    '  -c) kv="${args[$((i+1))]}"; k="${kv%%=*}"; k="${k,,}"; [[ "$k" =~ $SAFE ]] || refuse "set $k"; i=$((i+2));;',
    '  -C|--git-dir|--work-tree|--namespace) i=$((i+2));; --git-dir=*|--work-tree=*|--bare|--no-pager|--no-replace-objects|--literal-pathspecs|-P) i=$((i+1));;',
    '  -*) i=$((i+1));; *) break;; esac; done',
    'sub="${args[$i]:-}"',
    'case "$sub" in config) for b in "${args[@]:$((i+1))}"; do case "$b" in -*) ;; *) k="${b%%=*}"; k="${k,,}"; if [[ "$k" == *.* ]]; then [[ "$k" =~ $SAFE ]] || refuse "set $k"; fi; break;; esac; done;; esac',
    // The repository's own configuration, read without running anything: every key on the list.
    'pre=("${args[@]:0:$i}")',
    'while IFS= read -r k; do [ -z "$k" ] && continue; k="${k,,}"; [[ "$k" =~ $SAFE ]] || refuse "run in a repository whose configuration sets $k"; done < <("$REAL" "${pre[@]}" config --local --name-only --list 2>/dev/null)',
    'exec "$REAL" "$@"',
  ].join('\n'));
  write('npm', 'echo "the sealed test run does not run npm" >&2; exit 97');
  write('npx', 'echo "the sealed test run does not run npx" >&2; exit 97');
  write('ssh-keygen', `for a in "$@"; do case "$a" in -D|-O*|*pkcs11*|*provider*|*sk-provider*) echo "the sealed test run does not let ssh-keygen load $a" >&2; exit 97;; esac; done\nexec '${keygen}' "$@"`);
  shimDir = dir;
  process.once('exit', () => rmSync(dir, { recursive: true, force: true }));
  return dir;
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
  // Children: git and friends through the shims, Node under the same permission model.
  const bin = shims();
  env['PATH'] = `${bin}:${env['PATH'] ?? '/usr/bin:/bin'}`;
  env['HOME'] = join(bin, 'home');
  env['GIT_CONFIG_NOSYSTEM'] = '1';
  env['GIT_CONFIG_GLOBAL'] = join(bin, 'home', '.gitconfig');
  env['NODE_OPTIONS'] = perms.filter((x) => !x.startsWith('--no-warnings')).concat('--no-warnings').join(' ');
  const args = [...perms, '--import', LOADER, '--test', '--experimental-test-isolation=none', `--test-reporter=${REPORTER}`, '--test-reporter-destination=stdout', ...(o.args ?? []), file];
  return { args, env, input: `${key}\n${JSON.stringify({ planted })}`, key };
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
    const want = createHmac('sha256', Buffer.from(key, 'hex')).update(head).digest();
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
  // Every line verified and the count closed: what the lines say is the run's own, whatever the exit code claims.
  const verified = !v.tampered && !!summary && summary.intact === true;
  return {
    file,
    ran: counted.length,
    passed: counted.length - failed.length,
    failed: failed.length,
    skipped: own.length - counted.length,
    asserts: summary?.asserts ?? 0,
    sealed: !tampered && !!summary && summary.intact === true,
    verified,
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

/** A run that shows a defect: sealed and finished, and a declared test failed, the file did not load, or it did not exit 0. */
export const detects = (r: FileRun) => !unknown(r) && (r.failed > 0 || r.crashed || r.exit !== 0);

/** A run that shows nothing either way: it timed out, or its own pipe cannot be believed. Never a catch, never a pass. */
export const unknown = (r: FileRun) => r.timedOut || !(r.verified ?? r.sealed);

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
export function runMany(jobs: readonly Job[], concurrency = availableParallelism(), o: { cache?: boolean } = {}): FileRun[] {
  if (!o.cache) return runFresh(jobs, concurrency);
  // A run that held is kept by the exact content it ran on (the working tree's git tree, the job, the plant): the same
  // run on the same content is not made again. Only runs that held are kept, so a failure is always run afresh.
  const cache = join(tmpdir(), 'zthr-run-cache');
  const trees = new Map<string, string | null>();
  const keyOf = (j: Job) => {
    const root = confinement(j.cwd).read[0]!;
    if (!trees.has(root)) trees.set(root, contentTree(root));
    const t = trees.get(root);
    return t ? createHash('sha256').update(JSON.stringify([t, relative(root, resolve(j.cwd)), j.file, j.args ?? [], j.planted ?? null, j.timeoutMs ?? null])).digest('hex') : null;
  };
  const keys = jobs.map(keyOf);
  const hit = keys.map((k) => {
    if (!k || !existsSync(join(cache, k))) return null;
    try {
      return JSON.parse(readFileSync(join(cache, k), 'utf8')) as FileRun;
    } catch {
      return null;
    }
  });
  const todo = jobs.map((j, i) => ({ j, i })).filter(({ i }) => !hit[i]);
  const ran = runFresh(todo.map(({ j }) => j), concurrency);
  const out = [...hit] as (FileRun | null)[];
  for (const [n, { i }] of todo.entries()) {
    out[i] = ran[n]!;
    if (keys[i] && holds(ran[n]!)) {
      mkdirSync(cache, { recursive: true });
      writeFileSync(join(cache, keys[i]!), JSON.stringify(ran[n]));
    }
  }
  return out as FileRun[];
}

/** The working tree's content as one git tree id (tracked and untracked files, ignored ones aside), or null. */
export function contentTree(root: string): string | null {
  const dir = mkdtempSync(join(tmpdir(), 'zthr-index-'));
  try {
    const env = { ...process.env, GIT_INDEX_FILE: join(dir, 'index') };
    if (spawnSync('git', ['read-tree', 'HEAD'], { cwd: root, env }).status !== 0) return null;
    if (spawnSync('git', ['add', '-A'], { cwd: root, env }).status !== 0) return null;
    const r = spawnSync('git', ['write-tree'], { cwd: root, env, encoding: 'utf8' });
    return r.status === 0 ? r.stdout.trim() : null;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function runFresh(jobs: readonly Job[], concurrency: number): FileRun[] {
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
  const jobs = JSON.parse(readFileSync(0, 'utf8')) as Job[];
  process.stdout.write(JSON.stringify(await many(jobs, Number(process.argv[3]) || availableParallelism())));
}
