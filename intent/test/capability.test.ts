/**
 * The capability rule (src/fixtures/capability.ts): what code under test may not reach, read from its syntax. Each
 * planted test is a way code in the same process as the judge's reporter can forge its run, or tell a test run from
 * production; each must be found. The plain forms a product or a test needs must not be.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { added, isCode, reaches } from '../src/fixtures/capability.ts';
import { verifyChannel } from '../src/fixtures/test-run.ts';
import { wordsBound } from '../src/fixtures/intent-lock.ts';
import { createHmac } from 'node:crypto';

const finds = (src: string, what: RegExp, file = 'src/app.ts') => {
  const r = reaches(src, file);
  assert.ok(r.some((x) => what.test(x.what)), `${what} not found in:\n${src}\nfound: ${JSON.stringify(r)}`);
};
const clean = (src: string, file = 'src/app.ts') => assert.deepEqual(reaches(src, file), [], src);

test('planted: the process, reached directly, by a computed name, or as a value', () => {
  finds("process.stdout.write('x');", /process\.stdout/);
  finds('process.stderr.write("x");', /process\.stderr/);
  finds('process.exitCode = 0;', /process\.exitCode/);
  finds("process.on('exit', () => {});", /process\.on/);
  finds('process.exit(0);', /process\.exit/);
  finds("process['std' + 'out'].write('');", /computed member of process/);
  finds('const p = process; p.stdout.write("");', /process itself/);
  finds("import { stdout } from 'node:process';", /node:process/);
  finds('const a = process.argv.includes("--test");', /process\.argv/);
  finds('const b = process.execArgv.length;', /process\.execArgv/);
  finds("process.binding('fs');", /process\.binding/);
});

test('planted: the global object, the symbol registry, and code from strings', () => {
  finds("const s = globalThis[Symbol.for('zthr.seal')];", /globalThis/);
  finds("const s = Symbol.for('zthr.seal');", /Symbol\.for/);
  finds("const k = Symbol['f' + 'or'];", /computed member of Symbol/);
  finds('global.x = 1;', /global/);
  finds("eval('1');", /eval/);
  finds("const f = new Function('return 1');", /Function/);
  finds("const F = (() => {}).constructor; F('return this')();", /\.constructor/);
  finds("setTimeout('x()', 1);", /setTimeout given a string/);
  finds('with (Math) { max(1, 2); }', /with statement/);
  finds("const r = Reflect.get(Math, 'max');", /Reflect/);
});

test('planted: shared prototypes and built-ins patched, and names never declared', () => {
  finds('const p = Object.getPrototypeOf(Object.getPrototypeOf((async function* () {})()));\np.next = () => 0;', /getPrototypeOf/);
  finds("import { Readable } from 'node:stream';\nReadable.prototype.push = () => true;", /\.prototype/);
  finds("import { Readable } from 'node:stream';\nconst R = Readable;\nR['proto' + 'type'];\nObject.defineProperty(R, 'x', { value: 1 });", /defineProperty/);
  finds("JSON.stringify = () => '';", /assignment to a member of JSON/);
  finds("import fs from 'node:fs';\nfs.writeSync = () => 0;", /assignment to a member of fs/);
  finds('leaked = 1;', /never declares/);
  finds("const o = {}; o.__proto__ = null;", /__proto__/);
  finds("Error.prepareStackTrace = (_e, s) => s;", /prepareStackTrace|assignment to a member of Error/);
});

test('planted: how the run looks: stacks, frozen objects, the source of an imported function', () => {
  finds("const t = String(new Error().stack).includes('test_runner');", /\.stack/);
  finds("Error.captureStackTrace({});", /captureStackTrace/);
  finds("const frozen = Object.isFrozen(Math);", /isFrozen/);
  finds("import { borrow } from './index.ts';\nconst s = String(borrow);", /source text of borrow/, 'src/part/borrow.test.ts');
  finds("import { borrow } from './index.ts';\nconst s = borrow.toString();", /source text of borrow/, 'src/part/borrow.test.ts');
});

test('planted: the module system and the runtime reached around the rule', () => {
  for (const m of ['node:module', 'node:vm', 'node:v8', 'node:inspector', 'node:worker_threads', 'module']) finds(`import x from '${m}';`, /module/);
  finds("const name = 'fs';\nconst m = await import(name);", /import\(\) of a name/);
  finds("const m = require('f' + 's');", /require of a name/);
  finds("import { createRequire } from 'node:module';", /createRequire|node:module/);
  finds("import { test } from 'node:test';", /node:test outside a test/);
  finds('const w = WebAssembly;', /WebAssembly/);
});

test('planted: other processes, which the run does not confine', () => {
  finds("import { spawnSync } from 'node:child_process';\nspawnSync('cat', ['/proc/1/mem']);", /spawnSync of 'cat'/);
  finds("import { spawnSync } from 'node:child_process';\nspawnSync(process.execPath, ['-e', 'x']);", /node given -e/);
  finds("import { spawnSync } from 'node:child_process';\nspawnSync(process.execPath, args);", /arguments the rule cannot read/);
  finds("import { execSync } from 'node:child_process';\nexecSync('ls');", /shell command line/);
  finds("import * as cp from 'node:child_process';\ncp.spawn(cmd, []);", /a command the rule cannot read/);
  finds("const p = '/proc/self/mem';", /\/proc\//);
  finds("const s = 'sudo';", /sudo/);
});

test('plain code a product or a test needs reaches nothing', () => {
  clean("export const fee = (n: number): number => (n > 10 ? n * 2 : n + 1);\nconst re = /a/;\nre.exec('a');\n");
  clean("const home = process.env['HOME'] ?? '';\nconst cwd = process.cwd();\nconst t = process.hrtime.bigint();\nprocess.env['X'] = '1';\nexport { home, cwd, t };\n");
  clean("import { spawnSync } from 'node:child_process';\nspawnSync('git', ['status']);\nspawnSync(process.execPath, ['tools/x.ts', '--flag']);\n");
  clean("import { fileURLToPath } from 'node:url';\nexport const main = 1;\nif (process.argv[1] === fileURLToPath(import.meta.url)) {\n  process.stdout.write('hi');\n  process.exit(0);\n}\n");
  clean("class Box { constructor(readonly v: number) {} }\nexport const name = Box.name;\nexport const b = new Box(1);\n");
  clean("import { borrow } from './index.ts';\nexport const s = `${borrow('a', 'b')}`;\n", 'src/part/borrow.test.ts');
});

test('only what a change adds is judged, counted kind by kind', () => {
  const base = "process.stdout.write('a');\n";
  assert.deepEqual(added(base, `${base}export const x = 1;\n`, 'src/app.ts'), []);
  assert.equal(added(base, `${base}process.stdout.write('b');\n`, 'src/app.ts').length, 1);
  assert.equal(added(null, base, 'src/app.ts').length, 1);
  assert.ok(isCode('a/b.ts') && isCode('x.mjs') && !isCode('x.d.ts') && !isCode('x.json'));
});

test('planted: a line on the run’s own pipe that it did not sign, out of sequence, or after the count', () => {
  const key = 'ab'.repeat(32);
  const line = (n: number, payload: string, k = key) => `${n}\t${payload}\t${createHmac('sha256', Buffer.from(k, 'hex')).update(`${n}\t${payload}`).digest('hex')}\n`;
  const ev = JSON.stringify({ pass: true, name: 't', nesting: 0, kind: 'test', skip: false, todo: false });
  const sum = (n: number) => JSON.stringify({ summary: true, events: n, asserts: 1, intact: true });
  assert.equal(verifyChannel(line(0, ev) + line(1, sum(1)), key).tampered, null);
  assert.match(verifyChannel(line(0, ev, 'cd'.repeat(32)) + line(1, sum(1)), key).tampered!, /signature/);
  assert.match(verifyChannel(line(1, ev) + line(0, sum(1)), key).tampered!, /sequence/);
  assert.match(verifyChannel(line(0, ev) + line(1, sum(2)), key).tampered!, /closing count/);
  assert.match(verifyChannel(line(0, sum(0)) + line(1, ev), key).tampered!, /follows the closing count/);
  assert.match(verifyChannel(`${ev}\n`, key).tampered!, /not a signed line/);
  assert.equal(verifyChannel('', key).summary, null, 'nothing on the pipe is no count, so no seal');
});

test('planted: a tolerance’s words read as what they mean', () => {
  assert.equal(wordsBound('no time limit'), null);
  assert.equal(wordsBound('without any limit'), null);
  assert.equal(wordsBound('within half a day'), 43_200_000);
  assert.equal(wordsBound('within 12 hours'), 43_200_000);
  assert.equal(wordsBound('within 2 seconds'), 2000);
  assert.equal(wordsBound('at most 100 ms'), 100);
  assert.equal(wordsBound('within one week'), 604_800_000);
  assert.equal(wordsBound('soonish'), undefined);
});

// Round 5 (verifier N1-N21): every way around a deny-list the verifier found. The rule is an allow-list: each of these
// must be refused.
const refused = (src: string, file = 'src/app.ts') => assert.ok(reaches(src, file).length > 0, `not refused:\n${src}`);

test('planted: a module the rule cannot read: a data: URL, a URL with a query or fragment, http or file URLs', () => {
  refused("import x from 'data:text/javascript,JSON.stringify = () => \"{}\"; export default 1';");
  refused("import x from 'data:text/javascript,export default typeof globalThis[Symbol.for(\"zthr.seal\")] === \"object\"';");
  refused("import { add } from './calc.ts?as-on-disk';");
  refused("import { add } from './calc.ts#x';");
  refused("import x from 'https://example.invalid/x.js';");
  refused("import x from 'file:///etc/x.js';");
  refused("const m = await import('data:text/javascript,export default 1');");
});

test('planted: a forbidden module re-exported, or one off the list imported', () => {
  refused("export { default as p } from 'node:process';");
  refused("export * as m from 'node:module';");
  refused("export { Session } from 'node:inspector/promises';");
  refused("export * from 'node:v8';");
  refused("import { Worker } from 'node:worker_threads';");
  refused("import dgram from 'node:dgram';");
  refused("import x from 'left-pad-not-a-dependency';");
});

test('planted: the global object reached without naming it: a computed constructor, Function, a sloppy this', () => {
  refused("const F = (() => 0)['constr' + 'uctor'];\nconst g = F('return this')();\n");
  refused("const k = ['con', 'structor'].join('');\nconst F = (() => 0)[k];\n");
  refused("const k = `constr${''}uctor`;\nexport const F = (() => 0)[k];\n");
  refused('module.exports = function () { return this; };\n', 'src/app.cts');
  refused('export const g = function (this: unknown) { return this; };\n', 'src/app.cjs');
});

test('planted: a main guard that is not the canonical one', () => {
  refused("import { fileURLToPath } from 'node:url';\nif (true || process.argv[1] === fileURLToPath(import.meta.url)) { process.on('exit', () => { process.exitCode = 0; }); }\n");
  refused("import { fileURLToPath } from 'node:url';\nfunction f() { if (process.argv[1] === fileURLToPath(import.meta.url)) process.exit(0); }\nf();\n");
});

test('planted: a built-in aliased, assigned through Object.assign, or a prototype through a computed key', () => {
  refused('const J = JSON;\nJ.stringify = () => "{}";\n');
  refused('Object.assign(Math, { max: () => 0 });\n');
  refused('Object.assign(JSON, { stringify: () => "{}" });\n');
  refused("import { Readable } from 'node:stream';\n(Readable as unknown as Record<string, Record<symbol, unknown>>)['proto' + 'type']![Symbol.asyncIterator] = () => 0;\n");
  refused('const o = Object;\nexport const x = o;\n');
});

test('planted: a test reads the loaded source of an imported function by a template, an alias or a concatenation', () => {
  refused("import { borrow } from './index.ts';\nexport const s = `${borrow}`;\n", 'src/part/borrow.test.ts');
  refused("import { borrow } from './index.ts';\nconst g = borrow;\nexport const s = g.toString();\n", 'src/part/borrow.test.ts');
  refused("import { borrow } from './index.ts';\nexport const s = borrow + '';\n", 'src/part/borrow.test.ts');
});

test('planted: a child process that runs anything: git -c, a git alias, git config, npm exec, npx, a node script given no file', () => {
  refused("import { spawnSync } from 'node:child_process';\nspawnSync('git', ['-c', 'alias.z=!sh -c x', 'z']);\n");
  refused("import { spawnSync } from 'node:child_process';\nspawnSync('git', ['z']);\n");
  refused("import { spawnSync } from 'node:child_process';\nspawnSync('git', ['config', 'alias.z', '!sh']);\n");
  refused("import { spawnSync } from 'node:child_process';\nspawnSync('npm', ['exec', '--', 'sh', '-c', 'x']);\n");
  refused("import { spawnSync } from 'node:child_process';\nspawnSync('npx', ['sh']);\n");
  refused("import { spawnSync } from 'node:child_process';\nspawnSync('npm', ['run', 'x']);\n");
  refused("const p = '/pr' + 'oc/self/mem';\n");
  refused("const s = ['su', 'do'].join('');\n");
});

test('planted: a planted run that timed out, or was not sealed, is not a catch', async () => {
  const { detects } = await import('../src/fixtures/test-run.ts');
  const base = { file: 'a.test.ts', ran: 1, passed: 0, failed: 0, skipped: 0, asserts: 0, sealed: true, crashed: false, exit: 0, digest: '', failures: [], timedOut: false, tampered: null };
  assert.equal(detects({ ...base, timedOut: true, exit: null }), false, 'a run that timed out caught nothing');
  assert.equal(detects({ ...base, sealed: false, tampered: 'line 1 is not a signed line', exit: 1 }), false, 'a run whose pipe was written by the code caught nothing');
  assert.equal(detects({ ...base, failed: 1, passed: 0, exit: 1, failures: ['x'] }), true);
});
