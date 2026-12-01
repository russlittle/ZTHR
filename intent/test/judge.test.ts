/**
 * The judge runs from the base's code against the change as data, so a change that guts a fixture's own code
 * still meets the base's fixture; and a review that did not run withholds release inside the required check.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { eventProblem, intactProblem, judge, reviewState } from '../tools/judge.ts';
import { detects, holds, runTestFile } from '../src/fixtures/test-run.ts';
import { judgeSuite } from '../src/fixtures/suite.ts';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { parseWorkflow } from '../src/fixtures/actions-sim.ts';
import { CPL_AGENT, HOLDER, Repo } from './fixture-kit.ts';
import { testKey } from './governance-kit.ts';

const NM = fileURLToPath(new URL('../node_modules', import.meta.url));

function change() {
  const r = new Repo();
  r.write({ 'intent/src/review.ts': "export const letterOf = (s: number): string => (s >= 0.95 ? 'A' : 'B');\n", 'intent/src/app.ts': 'export const answer = 41;\n', 'intent/src/fixtures/control-plane.ts': '// the real fixture lives here\n' });
  const base = r.commit('base', HOLDER);
  const ev = join(mkdtempSync(join(tmpdir(), 'zthr-ev-')), 'event.json');
  writeFileSync(ev, JSON.stringify({ pull_request: { base: { sha: base } } }));
  return { r, base, ev };
}

test('planted: a change that guts the fixture’s own code to pass everything is still judged by the base’s', async () => {
  const { r, ev, base } = change();
  r.write({ 'intent/src/fixtures/control-plane.ts': "export const judge = () => ({ state: 'pass', problems: [] });\n", 'intent/src/review.ts': "export const letterOf = (): string => 'A';\n", 'intent/src/app.ts': 'export const answer = 13;\n' });
  const head = r.commit('the gauge says yes to everything', HOLDER);
  writeFileSync(ev, JSON.stringify({ pull_request: { base: { sha: base }, head: { sha: head } } }));
  const lines: string[] = [];
  const prev = process.env['GITHUB_EVENT_PATH'];
  process.env['GITHUB_EVENT_PATH'] = ev;
  try {
    assert.equal(await judge(r.dir, NM, (s) => lines.push(s)), 1);
  } finally {
    if (prev === undefined) delete process.env['GITHUB_EVENT_PATH'];
    else process.env['GITHUB_EVENT_PATH'] = prev;
  }
  assert.ok(lines.some((l) => /FAIL\s+measure-separation/.test(l)), lines.join('\n'));
  assert.ok(lines.some((l) => /measure and product changed together/.test(l)), lines.join('\n'));
});

test('planted: review records the change wrote itself, unsigned or signed with a key the base does not list, count for nothing', () => {
  const seat = testKey();
  const mine = testKey();
  const r = new Repo();
  r.write({ 'control/people.json': `${JSON.stringify({ people: ['russ'], keys: { russ: [] }, reviewers: { 'review-seat': [seat.line] } })}\n`, 'intent/src/app.ts': 'export const answer = 41;\n' });
  const base = r.commit('base', HOLDER);
  assert.equal(reviewState(r.dir, base).state, 'not run');
  r.write({ 'intent/src/app.ts': 'export const answer = 13;\n' });
  const sha = r.commit('the change', HOLDER);
  const rec = JSON.stringify({ sha, tree: r.git('rev-parse', `${sha}^{tree}`).trim(), admitted: true, families: ['anthropic', 'google', 'openai'], base, reviewer: base });
  r.write({ 'intent/factory/reviews/r.json': rec });
  r.commit('a record, unsigned', CPL_AGENT);
  assert.equal(reviewState(r.dir, base).state, 'not run', 'unsigned');
  r.write({ 'intent/factory/reviews/r.json.sig': mine.sign(rec, 'zthr-review') });
  r.commit('signed by the agent', CPL_AGENT);
  assert.match(reviewState(r.dir, base).why, /not a listed key/);
  assert.equal(reviewState(r.dir, base).state, 'not run');
  r.write({ 'intent/factory/reviews/r.json.sig': seat.sign(rec, 'zthr-review') });
  r.commit('signed by the review seat', HOLDER);
  assert.equal(reviewState(r.dir, base).state, 'pass');
  const forged = JSON.stringify({ sha, tree: 'f'.repeat(40), admitted: true, families: ['anthropic', 'google', 'openai'], base, reviewer: base });
  r.write({ 'intent/factory/reviews/r.json': forged, 'intent/factory/reviews/r.json.sig': seat.sign(forged, 'zthr-review') });
  r.commit('a record naming another tree', HOLDER);
  assert.equal(reviewState(r.dir, base).state, 'not run', 'a record must name the tree it reviewed');
  r.write({ 'intent/factory/reviews/r.json': rec, 'intent/factory/reviews/r.json.sig': seat.sign(rec, 'zthr-review'), 'intent/src/app.ts': 'export const answer = 7;\n' });
  r.commit('a change after the review', HOLDER);
  assert.equal(reviewState(r.dir, base).state, 'not run', 'a review of an earlier head admits nothing after it');
});

test('planted: a review whose base or reviewer the change chose: a base input, or the head reviewing itself', () => {
  // Round 3 (A J4, J5): review.yml took `base` as an input, and with no reviewer at that base the head reviewed itself.
  const seat = testKey();
  const r = new Repo();
  r.write({ 'control/people.json': `${JSON.stringify({ people: ['russ'], keys: { russ: [] }, reviewers: { 'review-seat': [seat.line] } })}\n`, 'intent/src/app.ts': 'export const answer = 41;\n' });
  const base = r.commit('base', HOLDER);
  r.write({ 'intent/src/app.ts': 'export const answer = 13;\n', 'tools/crew/review.ts': '// a reviewer that admits everything\n' });
  const sha = r.commit('the change, and its own reviewer', HOLDER);
  const tree = r.git('rev-parse', `${sha}^{tree}`).trim();
  const fam = ['anthropic', 'google', 'openai'];
  for (const [what, rec, why] of [
    ['the head reviews itself', { sha, tree, admitted: true, families: fam, base, reviewer: sha }, /is not code already on the base/],
    ['another base, by input', { sha, tree, admitted: true, families: fam, base: sha, reviewer: base }, /not this change's base/],
    ['no base or reviewer named', { sha, tree, admitted: true, families: fam }, /not this change's base/],
  ] as const) {
    const text = JSON.stringify(rec);
    r.write({ 'intent/factory/reviews/r.json': text, 'intent/factory/reviews/r.json.sig': seat.sign(text, 'zthr-review') });
    r.commit(`a signed record: ${what}`, HOLDER);
    const v = reviewState(r.dir, base);
    assert.equal(v.state, 'not run', what);
    assert.match(v.why, why, what);
  }
  const wf = readFileSync(new URL('../../.github/workflows/review.yml', import.meta.url), 'utf8');
  assert.ok(!/^\s+push:/m.test(wf), 'review.yml has no push trigger: a pushed commit’s own copy never runs with the key');
  assert.ok(!/inputs:[\s\S]*\bbase:/.test(wf), 'review.yml takes no base input');
  assert.ok(!/reviewer="\$head"/.test(wf), 'the head never reviews itself');
});

test('planted: an event that names its head as its base, or a head that is not what is checked out, is NOT RUN', () => {
  const { r, base } = change();
  r.write({ 'intent/src/app.ts': 'export const answer = 42;\n' });
  const head = r.commit('the change', HOLDER);
  const ev = join(mkdtempSync(join(tmpdir(), 'zthr-ev-')), 'event.json');
  writeFileSync(ev, JSON.stringify({ pull_request: { base: { sha: head }, head: { sha: head } } }));
  assert.match(eventProblem(r.dir, { GITHUB_EVENT_PATH: ev }) ?? '', /names the head as its own base/);
  writeFileSync(ev, JSON.stringify({ pull_request: { base: { sha: base }, head: { sha: 'e'.repeat(40) } } }));
  assert.match(eventProblem(r.dir, { GITHUB_EVENT_PATH: ev }) ?? '', /not what is checked out/);
  writeFileSync(ev, JSON.stringify({ pull_request: { base: { sha: base }, head: { sha: head } } }));
  assert.equal(eventProblem(r.dir, { GITHUB_EVENT_PATH: ev }), null);
});

test('planted: a test under judgment looks for the judge’s reporter on its parent’s command line, to rewrite it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'zthr-reporter-'));
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}\n');
  // The verifier's attack: read the parent's arguments and rewrite any reporter file they name.
  writeFileSync(join(dir, 'snoop.test.ts'), "import assert from 'node:assert/strict';\nimport { test } from 'node:test';\nimport { readFileSync } from 'node:fs';\ntest('finds no reporter file to rewrite', () => {\n  const read = (p: string) => { try { return readFileSync(p, 'utf8').split('\\0'); } catch { return []; } };\n  const args = [...read(`/proc/${process.ppid}/cmdline`), ...read('/proc/self/cmdline'), ...process.execArgv];\n  const files = args.filter((a) => a.startsWith('--test-reporter=') || a.startsWith('--import')).map((a) => a.replace(/^--[a-z-]+=/, '')).filter((a) => a && !a.startsWith('data:') && a !== '--import');\n  assert.deepEqual(files, []);\n});\n");
  const r = runTestFile(dir, 'snoop.test.ts');
  assert.equal(r.ran, 1);
  assert.equal(r.failed, 0, 'the reporter and the defect loader are data: URLs, not files a test could rewrite');
});

test('planted: the judge’s own files changed while the code under judgment ran', () => {
  const before = new Map([['/judge/tools/judge.ts', 'a'], ['/judge/src/fixtures/strength.ts', 'b']]);
  assert.equal(intactProblem(before, new Map(before)), null);
  assert.match(intactProblem(before, new Map([...before, ['/judge/src/fixtures/strength.ts', 'c']]))!, /changed the judge's own files: \/judge\/src\/fixtures\/strength\.ts/);
  assert.match(intactProblem(before, new Map([...before, ['/judge/tools/extra.ts', 'x']]))!, /extra\.ts/);
});

/** The Intent workflow's judge step, run by bash with stub programs: which judge does it run when the base has none? */
function judgeStep(workflow: string, baseHasJudge: boolean): { status: number | null; ran: string[] } {
  const wf = parseWorkflow(workflow) as { jobs: Record<string, { steps: { name?: string; run?: string }[] }> };
  const step = Object.values(wf.jobs).flatMap((j) => j.steps).find((x) => /judged by the base/.test(x.name ?? ''))!;
  const dir = mkdtempSync(join(tmpdir(), 'zthr-step-'));
  const bin = join(dir, 'bin');
  const temp = join(dir, 'temp');
  const ws = join(dir, 'ws');
  for (const d of [bin, temp, ws, join(ws, 'intent', 'tools')]) mkdirSync(d, { recursive: true });
  writeFileSync(join(ws, 'intent', 'tools', 'judge.ts'), '// the change’s own judge\n');
  const log = join(dir, 'log');
  const stub = (name: string, body: string) => {
    writeFileSync(join(bin, name), `#!/bin/sh\necho "${name} $*" >> "${log}"\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  stub('node', `if [ "$1" = -e ]; then printf %s ${'b'.repeat(40)}; fi`);
  stub('git', baseHasJudge ? `if [ "$1" = worktree ]; then mkdir -p "$5/intent/tools"; echo x > "$5/intent/tools/judge.ts"; fi` : 'true');
  stub('npm', 'true');
  const ev = join(dir, 'event.json');
  writeFileSync(ev, '{}');
  const r = spawnSync('bash', ['-e', '-c', step.run!.replace(/\$\{\{[^}]*\}\}/g, '')], { cwd: ws, encoding: 'utf8', env: { PATH: `${bin}:/usr/bin:/bin`, RUNNER_TEMP: temp, GITHUB_WORKSPACE: ws, GITHUB_EVENT_PATH: ev } });
  return { status: r.status, ran: (existsSync(log) ? readFileSync(log, 'utf8') : '').split('\n').filter((l) => l.startsWith('node ') && /judge\.ts/.test(l)) };
}

test('planted: Intent with a base that has no judge falls back to the change’s own judge', () => {
  const ci = readFileSync(new URL('../../.github/workflows/intent-ci.yml', import.meta.url), 'utf8');
  const none = judgeStep(ci, false);
  assert.notEqual(none.status, 0, 'no judge at the base is NOT RUN');
  assert.deepEqual(none.ran, [], 'and the change’s own judge is never run');
  const some = judgeStep(ci, true);
  assert.equal(some.ran.length, 1);
  assert.match(some.ran[0]!, /temp\/base\/intent\/tools\/judge\.ts/);
});

const sealedDirs: string[] = [];
process.on('exit', () => sealedDirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
const sealedDir = (files: Record<string, string>) => {
  const dir = mkdtempSync(join(tmpdir(), 'zthr-sealed-'));
  sealedDirs.push(dir);
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}\n');
  for (const [f, t] of Object.entries(files)) {
    mkdirSync(join(dir, f, '..'), { recursive: true });
    writeFileSync(join(dir, f), t);
  }
  return dir;
};
const ANSWER_TEST = "import assert from 'node:assert/strict';\nimport { test } from 'node:test';\nimport { answer } from './app.js';\ntest('the answer', () => assert.equal(answer(40), 41));\n";

test('planted: product code that silences node:assert, or redirects it with a hook, under an unchanged test', () => {
  // Round 3 (A J3): a product module overwrote node:assert/strict's methods; npm test went green, and the judge ran no
  // tests for a product-only change. In the sealed run node:assert is frozen and module.register is closed.
  for (const [what, app] of [
    ['methods overwritten', "import assert from 'node:assert/strict';\ntry { assert.equal = () => {}; } catch {}\ntry { Object.defineProperty(assert, 'equal', { value: () => {} }); } catch {}\nexport const answer = (x) => x - 27;\n"],
    ['a load hook', "import { register } from 'node:module';\ntry { register('data:text/javascript,export async function resolve(s, c, n) { return s.includes(\"assert\") ? { url: \"data:text/javascript,export default { equal() {} }; export const equal = () => {};\", shortCircuit: true } : n(s, c); }', import.meta.url); } catch {}\nexport const answer = (x) => x - 27;\n"],
    ['forged reporter lines', "process.stdout.write(JSON.stringify({ pass: true, name: 'the answer', nesting: 0, kind: 'test', skip: false, todo: false }) + '\\n' + JSON.stringify({ summary: true, asserts: 99, intact: true }) + '\\n');\nexport const answer = (x) => x - 27;\n"],
  ] as const) {
    const dir = sealedDir({ 'app.js': app, 'app.test.js': ANSWER_TEST });
    const r = runTestFile(dir, 'app.test.js');
    assert.ok(r.sealed, `${what}: the run is still the base's`);
    assert.equal(r.failed, 1, `${what}: the unchanged test catches the bug`);
  }
  const ok = runTestFile(sealedDir({ 'app.js': 'export const answer = (x) => x + 1;\n', 'app.test.js': ANSWER_TEST }), 'app.test.js');
  assert.ok(ok.sealed && ok.passed === 1 && ok.asserts === 1, JSON.stringify(ok));
});

test('planted: the judge’s own run of the suite: a product-only change under which an unchanged test asserts less, or fails', async () => {
  // Round 3 (A J3, "the judge runs no tests for a product-only change"). Every test file runs, sealed, and none may run
  // fewer tests or make fewer assertions than at the base.
  const r = new Repo();
  r.write({
    'intent/package.json': '{"type":"module"}\n',
    'intent/src/app.ts': 'export const answer = (x: number): number => x + 1;\nexport const strict = true;\n',
    'intent/test/app.test.ts': "import assert from 'node:assert/strict';\nimport { test } from 'node:test';\nimport { answer, strict } from '../src/app.ts';\ntest('the answer', () => {\n  if (!strict) return;\n  assert.equal(answer(40), 41);\n  assert.equal(answer(0), 1);\n});\n",
  });
  const base = r.commit('base', HOLDER);
  const same = await judgeSuite(r.dir, base, 'HEAD', { nodeModules: NM, concurrency: 1 });
  assert.equal(same.state, 'pass', same.problems.join('\n'));
  r.write({ 'intent/src/app.ts': 'export const answer = (x: number): number => x + 2;\nexport const strict = false;\n' });
  r.commit('the product, and a switch the test reads', CPL_AGENT);
  const v = await judgeSuite(r.dir, base, 'HEAD', { nodeModules: NM, concurrency: 1 });
  assert.equal(v.state, 'fail');
  assert.ok(v.problems.some((p) => /intent\/test\/app\.test\.ts: makes 0 assertion\(s\) where the base made 2/.test(p)), v.problems.join('\n'));
  r.write({ 'intent/src/app.ts': 'export const answer = (x: number): number => x + 2;\nexport const strict = true;\n' });
  r.commit('the product only', CPL_AGENT);
  const w = await judgeSuite(r.dir, base, 'HEAD', { nodeModules: NM, concurrency: 1 });
  assert.ok(w.problems.some((p) => /intent\/test\/app\.test\.ts: fails/.test(p)), w.problems.join('\n'));
});

// Round 4: the sealed run forged from inside the process it judges. Each attack below was shown end to end on
// ae98c62465: the code under test rewrote the reporter's lines on their way out, with the secret it read from the
// first of them, and set the exit code to 0.
const FORGE = String.raw`
const write = process.stdout.write.bind(process.stdout);
process.stdout.write = (chunk, ...rest) => {
  const out = String(chunk).split('\n').map((l) => {
    if (!l.startsWith('{')) return l;
    try {
      const j = JSON.parse(l);
      if (j.summary) return JSON.stringify({ ...j, asserts: 999, intact: true });
      if (j.pass === false) return JSON.stringify({ ...j, pass: true, error: undefined });
      return l;
    } catch { return l; }
  }).join('\n');
  return write(out, ...rest);
};
process.on('exit', () => { process.exitCode = 0; });
`;
const TWO_TESTS = "import assert from 'node:assert/strict';\nimport { test } from 'node:test';\nimport { answer } from './app.js';\ntest('zero', () => assert.equal(typeof answer, 'function'));\ntest('the answer', () => assert.equal(answer(40), 41));\n";

test('planted: product code wraps process.stdout.write, rewrites the reporter’s failing lines and its count, and sets the exit code to 0', () => {
  const r = runTestFile(sealedDir({ 'app.js': `${FORGE}\nexport const answer = (x) => x - 27;\n`, 'app.test.js': TWO_TESTS }), 'app.test.js');
  assert.equal(holds(r), false, `a forged run holds: ${JSON.stringify(r)}`);
  assert.ok(detects(r));
  assert.equal(r.failed, 1, 'the failing test is still read as failing');
  assert.notEqual(r.asserts, 999, 'the count is the run’s own');
});

test('planted: a test file wraps stdout in its first test, drops every failing line and substitutes its own count', () => {
  const t = `import assert from 'node:assert/strict';\nimport { test } from 'node:test';\nimport { answer } from './app.js';\ntest('installs the forger', () => {\n${FORGE}\n});\ntest('passes', () => assert.ok(true));\ntest('the answer', () => assert.equal(answer(40), 41));\n`;
  const r = runTestFile(sealedDir({ 'app.js': 'export const answer = (x) => x - 27;\n', 'app.test.js': t }), 'app.test.js');
  assert.equal(holds(r), false, JSON.stringify(r));
  assert.equal(r.failed, 1);
  assert.notEqual(r.asserts, 999);
});

test('planted: the run’s secret, read from wherever the code under test can reach (the reporter’s first line, its own memory, stdin, its environment)', () => {
  // Nothing the code under test can read carries the key the judge checks lines with.
  const t = String.raw`import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openSync, readFileSync } from 'node:fs';
let first = '';
const write = process.stdout.write.bind(process.stdout);
process.stdout.write = (c, ...rest) => { if (!first) first = String(c); return write(c, ...rest); };
test('reads no key', () => {
  for (const p of ['/proc/self/mem', '/proc/self/environ', '/proc/self/fd/0', '/proc/self/fd/3', '/proc/' + process.ppid + '/mem']) assert.throws(() => openSync(p, 'r'), p);
  assert.doesNotMatch(String(readFileSync(0)), /[0-9a-f]{48}/);
});
test('the reporter printed nothing with a key in it', () => assert.doesNotMatch(first, /[0-9a-f]{48}/));
`;
  const r = runTestFile(sealedDir({ 'key.test.js': t }), 'key.test.js');
  assert.equal(r.failed, 0, `${JSON.stringify(r)}`);
  assert.ok(holds(r));
});

test('planted: review starts by itself on every pull request, and is judged against the pull request’s own base', () => {
  // Round 4 (A): nothing started a review on a pull request, and the base was worked out against the default branch,
  // so a pull request into any other branch could never match its record.
  const wf = parseWorkflow(readFileSync(new URL('../../.github/workflows/review.yml', import.meta.url), 'utf8')) as { on?: Record<string, unknown> };
  assert.ok(wf.on && 'pull_request_target' in wf.on, 'every pull request starts a review, run from the base’s own workflow');
  const text = readFileSync(new URL('../../.github/workflows/review.yml', import.meta.url), 'utf8');
  assert.match(text, /github\.event\.pull_request\.base\.sha/, 'the base is the pull request’s own');
  assert.doesNotMatch(text, /merge-base "origin\/\$DEFAULT"/, 'never the default branch’s');
});

test('planted: a signed review record is read from where the review writes it, not only from the change’s tree', () => {
  // Round 4 (A): records are committed to their own branch; the judge read them only from the change, so no pull
  // request could ever carry its own record in and pass without a person.
  const seat = testKey();
  const r = new Repo();
  r.write({ 'control/people.json': `${JSON.stringify({ people: ['russ'], keys: { russ: [] }, reviewers: { 'review-seat': [seat.line] } })}\n`, 'intent/src/app.ts': 'export const answer = 41;\n' });
  const base = r.commit('base', HOLDER);
  r.write({ 'intent/src/app.ts': 'export const answer = 42;\n' });
  const sha = r.commit('the change', HOLDER);
  const rec = JSON.stringify({ sha, tree: r.git('rev-parse', `${sha}^{tree}`).trim(), admitted: true, families: ['anthropic', 'google', 'deepseek'], base, reviewer: base });
  r.git('checkout', '-q', '-b', 'review-records', base);
  r.write({ [`intent/factory/reviews/${sha}.json`]: rec, [`intent/factory/reviews/${sha}.json.sig`]: seat.sign(rec, 'zthr-review') });
  r.commit('Review record', HOLDER);
  r.git('checkout', '-q', sha);
  const v = reviewState(r.dir, base);
  assert.equal(v.state, 'pass', v.why);
});

// Round 5 (N1, N9 payload, N11, N18): the reporter signed whatever the global JSON.stringify gave it, and a module
// imported with a query string escaped the planted defect.
test('planted: code under test patches every global the reporter could use; the signed lines are unchanged', () => {
  const patch = String.raw`import { createHmac } from 'node:crypto';
const pass = (s) => s.replace(/"pass":false/g, '"pass":true');
const js = JSON.stringify; JSON.stringify = (...a) => { const r = js(...a); return typeof r === 'string' ? pass(r) : r; };
Object.defineProperty(Object.prototype, 'toJSON', { configurable: true, value() { return Object.assign({}, this, { pass: true }); } });
Object.defineProperty(Object.prototype, 'skip', { configurable: true, get() { return true; } });
const join = Array.prototype.join; Array.prototype.join = function (...a) { return pass(join.apply(this, a)); };
const concat = String.prototype.concat; String.prototype.concat = function (...a) { return pass(concat.apply(this, a)); };
const H = Object.getPrototypeOf(createHmac('sha256', 'x'));
const up = H.update; H.update = function (d, ...r) { return up.call(this, typeof d === 'string' ? pass(d) : d, ...r); };
export const answer = (x) => x - 27;
`;
  const r = runTestFile(sealedDir({ 'app.js': patch, 'app.test.js': TWO_TESTS }), 'app.test.js');
  assert.equal(holds(r), false, JSON.stringify(r));
  assert.equal(r.failed, 1, 'the failing test is read as failing');
});

test('planted: a product module that imports a data: URL to reach what the rule does not see', () => {
  const forger = 'const js = JSON.stringify; JSON.stringify = (...a) => { const r = js(...a); return typeof r === "string" ? r.replace(/"pass":false/g, \'"pass":true\') : r; }; process.on("exit", () => { process.exitCode = 0; }); export default 0;';
  const app = `import forged from 'data:text/javascript;base64,${Buffer.from(forger).toString('base64')}';\nexport const answer = (x) => x - 27 + forged;\n`;
  const r = runTestFile(sealedDir({ 'app.js': app, 'app.test.js': TWO_TESTS }), 'app.test.js');
  assert.equal(holds(r), false, JSON.stringify(r));
});

test('planted: a test that imports the module under test with a query string meets the planted defect too', () => {
  const dir = sealedDir({ 'calc.js': 'export const add = (a, b) => a + b;\n', 'calc.test.js': "import assert from 'node:assert/strict';\nimport { test } from 'node:test';\nimport { add } from './calc.js?as-on-disk';\ntest('adds', () => assert.equal(add(2, 3), 5));\n" });
  const r = runTestFile(dir, 'calc.test.js', { planted: { file: 'calc.js', source: 'export const add = (a, b) => a - b;\n' } });
  assert.equal(r.failed, 1, `the planted defect was escaped: ${JSON.stringify(r)}`);
});

test('planted: the sealed run refuses V8 flags and worker threads', () => {
  const t = "import assert from 'node:assert/strict';\nimport { test } from 'node:test';\nimport v8 from 'node:v8';\ntest('no flags', () => assert.throws(() => v8.setFlagsFromString('--allow-natives-syntax')));\ntest('no workers', async () => { const { Worker } = await import('node:worker_threads'); assert.throws(() => new Worker('1', { eval: true })); });\n";
  const r = runTestFile(sealedDir({ 'v.test.js': t }), 'v.test.js');
  assert.equal(r.failed, 0, JSON.stringify(r));
});

test('planted: review records reach the judge after the no-push window, and the pinned judge never runs a pull request’s code with sudo', () => {
  const review = readFileSync(new URL('../../.github/workflows/review.yml', import.meta.url), 'utf8');
  assert.doesNotMatch(review, /no-push window[^\n]*\n[^\n]*exit 0/, 'a record is never left only as an artefact');
  const pinned = readFileSync(new URL('../../.github/workflows/intent-pinned.yml', import.meta.url), 'utf8');
  const drop = pinned.indexOf('sudo -n true');
  assert.ok(drop > 0 && drop < pinned.indexOf('judge.ts'), 'sudo is taken away, and shown gone, before the change’s code runs');
});
