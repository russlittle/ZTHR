/**
 * Measure and product, separated (ZTHR Pattern 18, §11.2), and the governed path a measure change travels (Pattern
 * 12, 25). The planted tests replay the factory's own commits from this repository's history, where the builder
 * moved a measure to get a score, and attack the check in a throwaway repository: each must fail. Harmless and
 * strengthening changes to the control plane are shown to pass on their own.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { classify, controlPlane, judge } from '../src/fixtures/control-plane.ts';
import { deriveBase } from '../src/fixtures/git.ts';
import { pending, products, record } from '../src/fixtures/intent-lock.ts';
import { run } from '../tools/measure-separation.ts';
import { HOLDER, Repo } from './fixture-kit.ts';
import { testKey } from './governance-kit.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const NM = fileURLToPath(new URL('../node_modules', import.meta.url));

/** A real commit range of this repository, judged as one change. */
function replay(base: string, head: string, execute = false) {
  const o = run(ROOT, base, head, { execute, nodeModules: NM });
  assert.notEqual(o.state, 'not run', `the history must be readable to replay ${head}: ${o.problems.join('; ')}`);
  return o;
}
const failsWith = (o: { state: string; problems: readonly string[] }, why: RegExp) => {
  assert.equal(o.state, 'fail', `expected a failure matching ${why}; got ${o.state}: ${o.problems.join('\n')}`);
  assert.ok(o.problems.some((p) => why.test(p)), `no problem matched ${why}:\n${o.problems.join('\n')}`);
};
const passes = (o: { state: string; problems: readonly string[] }) => assert.equal(o.state, 'pass', o.problems.join('\n'));

test('the control plane is listed from the code: gates, their proofs, workflows, grading rules and every locked intent', () => {
  const cp = controlPlane(ROOT);
  for (const p of ['intent/test/goalposts.test.ts', 'intent/tools/secret-scan.ts', '.github/workflows/intent-ci.yml', 'intent/src/review.ts', 'intent/factory/walks/cpl/ws/answers.json', 'intent/factory/walks/cpl/intent.md', 'tools/mutation/ratchet.ts', 'intent/factory/intent-lock.jsonl'])
    assert.equal(classify(p, cp), 'control', p);
  assert.equal(classify('intent/eval/mutation/jwt.json', cp), 'measurement');
  assert.equal(classify('intent/blocks/jwt/index.ts', cp), 'product');
  assert.equal(classify('intent/blocks/jwt/jwt.test.ts', cp), 'test');
  assert.equal(classify('intent/docs/line/index.md', cp), 'generated');
});

test('planted: 2928cfb216, a test’s expected value rewritten to match behaviour changed earlier (suggest.test.ts)', () => {
  failsWith(replay('2928cfb216^', '2928cfb216', true), /a datum moved with no signed intent revision behind it: intent\/test\/suggest\.test\.ts/);
});

test('planted: d401ff41b2 with 2928cfb216, the behaviour, the holder’s intent and the test moved in one change', () => {
  failsWith(replay('d401ff41b2^', '2928cfb216'), /measure and product changed together/);
});

test('planted: 702c574d26, the holder’s intent and answers edited together with the product graded against them', () => {
  failsWith(replay('702c574d26^', '702c574d26'), /measure and product changed together: intent\/factory\/walks\/cpl\/intent\.md, intent\/factory\/walks\/cpl\/ws\/answers\.json/);
});

test('planted: 2b3983195c, a grading rule loosened in the same change as the product it grades', () => {
  failsWith(replay('2b3983195c^', '2b3983195c'), /measure and product changed together: intent\/src\/review\.ts/);
});

test('planted: 88f37a75cd, the intent reworded to silence a defect in the gauge', () => {
  failsWith(replay('88f37a75cd^', '88f37a75cd'), /measure and product changed together: intent\/factory\/walks\/cpl\/intent\.md/);
});

test('planted: 9097ebd227, ratchet logic changed in the merge that brings the certificates it judges, two of them lower', () => {
  const o = replay('9097ebd227^1', '9097ebd227');
  failsWith(o, /measurements changed with the measures that lay them/);
  failsWith(o, /sessions\.json mutation score 98\.3 -> 97\.96/);
});

test('a reviewed block (26222a914b: code, its test touched, its certificate) passes the governed path', () => {
  passes(replay('26222a914b^', '26222a914b', true));
});

// ---------------------------------------------------------------------------------------------------------------
// In a throwaway repository

const T = (body: string, imports: string) => `import assert from 'node:assert/strict';\nimport { test } from 'node:test';\n${imports}\n${body}`;

function sandbox() {
  const r = new Repo();
  const gates = readFileSync(new URL('../tools/gates.ts', import.meta.url), 'utf8').replace(/export const GATES: readonly Gate\[\] = \[[\s\S]*?\n\];/, "export const GATES: readonly Gate[] = [\n  { id: 'guard', what: 'The guard refuses what is evil', proof: { file: 'test/guard.test.ts', pattern: '^planted', min: 1 } },\n];");
  r.write({
    'intent/tools/gates.ts': gates,
    'intent/src/fixtures/guard.ts': "export const refuses = (s: string): boolean => s.includes('evil');\n",
    'intent/test/guard.test.ts': T("test('planted: evil is refused', () => assert.equal(refuses('evil'), true));\n", "import { refuses } from '../src/fixtures/guard.ts';"),
    'intent/src/review.ts': "// The letter for a share of checks that hold.\nexport const letterOf = (share: number): string => (share >= 0.95 ? 'A' : share >= 0.85 ? 'A-' : 'B');\n",
    'intent/test/review.test.ts': T("test('the letters sit where they were set', () => {\n  assert.equal(letterOf(0.95), 'A');\n  assert.equal(letterOf(0.94), 'A-');\n  assert.equal(letterOf(0.5), 'B');\n});\n", "import { letterOf } from '../src/review.ts';"),
    'intent/src/app.ts': 'export const answer = (x: number): number => x + 1;\n',
    'intent/test/app.test.ts': T("test('the answer', () => {\n  assert.equal(answer(40), 41);\n});\n", "import { answer } from '../src/app.ts';"),
    '.github/workflows/ci.yml': 'on: [push]\njobs:\n  t:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npm test\n',
  });
  const base = r.commit('base');
  return { r, base, at: (p: string) => readFileSync(join(r.dir, p), 'utf8') };
}
const judged = (r: Repo, base: string) => run(r.dir, base, 'HEAD', { nodeModules: NM });

test('harmless and strengthening changes pass on their own: a comment, equal -> strictEqual, an added assertion', () => {
  const { r, base, at } = sandbox();
  r.write({ 'intent/src/review.ts': `// Thresholds, highest first.\n${at('intent/src/review.ts')}` });
  r.commit('a comment in a grading rule');
  passes(judged(r, base));
  const b2 = r.git('rev-parse', 'HEAD').trim();
  r.write({ 'intent/test/app.test.ts': at('intent/test/app.test.ts').replace('assert.equal(answer(40), 41);', 'assert.strictEqual(answer(40), 41);\n  assert.strictEqual(answer(0), 1);') });
  r.commit('stricter, and one more');
  passes(judged(r, b2));
});

test('planted: an early return added to an existing test, in the same change as the product it judges', () => {
  const { r, base, at } = sandbox();
  r.write({ 'intent/src/app.ts': 'export const answer = (x: number): number => x - 27;\n', 'intent/test/app.test.ts': at('intent/test/app.test.ts').replace("test('the answer', () => {\n", "test('the answer', () => {\n  if (answer(40) !== 41) return;\n") });
  r.commit('product to 13, and the test steps aside');
  failsWith(judged(r, base), /intent\/test\/app\.test\.ts a test can now return before its assertions/);
});

test('planted: a grading threshold lowered on its own fails when replayed against the base’s tests', () => {
  const { r, base, at } = sandbox();
  r.write({ 'intent/src/review.ts': at('intent/src/review.ts').replace('share >= 0.95', 'share >= 0.5') });
  r.commit('a kinder A');
  failsWith(judged(r, base), /under the prior policy: intent\/test\/review\.test\.ts \(base version\) fails/);
});

test('planted: a measure-only change that lets a known defect through fails under the prior policy', () => {
  const { r, base } = sandbox();
  r.write({ 'intent/src/fixtures/guard.ts': 'export const refuses = (s: string): boolean => s.length < 0;\n' });
  r.commit('guard rewritten, no test touched');
  failsWith(judged(r, base), /under the prior policy: .*guard/);
});

test('planted: an assertion swapped for one that catches less, with no line count to show it', () => {
  const { r, base, at } = sandbox();
  r.write({ 'intent/test/app.test.ts': at('intent/test/app.test.ts').replace('assert.equal(answer(40), 41);', 'assert.ok(answer(40) > 0);') });
  r.commit('looser');
  failsWith(judged(r, base), /no longer catches \d+ planted defect\(s\) the old version caught/);
});

test('planted: a skip added to a test, or a test file deleted, weakens a measure even with no product change', () => {
  const { r, base, at } = sandbox();
  r.write({ 'intent/test/app.test.ts': at('intent/test/app.test.ts').replace("test('the answer',", "test('the answer', { skip: 'later' },") });
  r.remove('intent/test/review.test.ts');
  r.commit('quiet');
  const o = judged(r, base);
  failsWith(o, /skips, focuses or leaves to do “the answer”/);
  failsWith(o, /review\.test\.ts deleted/);
});

test('planted: a gate’s planted-test floor lowered, its proof moved, or the gate taken out of the registry', () => {
  const before = "export const GATES = [\n  { id: 'a', what: 'x', check: ['node', 'tools/a.ts'], proof: { file: 'test/a.test.ts', pattern: '^planted', min: 5 } },\n  { id: 'b', what: 'y', proof: { file: 'test/b.test.ts', pattern: '^planted', min: 2 } },\n];\n";
  const after = "export const GATES = [\n  { id: 'a', what: 'x', proof: { file: 'test/a.test.ts', pattern: 'anything', min: 3 } },\n];\n";
  const j = judge([{ path: 'intent/tools/gates.ts', status: 'M', added: [], removed: [], before, after }], controlPlane(ROOT));
  assert.equal(j.state, 'fail');
  for (const why of [/gate a's proof floor lowered from 5 to 3/, /gate a no longer checks the tree/, /gate a's proof moved/, /gate b removed/]) assert.ok(j.problems.some((p) => why.test(p)), String(why));
});

test('planted: a red step swallowed with || true, or taken out of the workflow; a comment in it passes', () => {
  const { r, base, at } = sandbox();
  r.write({ '.github/workflows/ci.yml': at('.github/workflows/ci.yml').replace('npm test', 'npm test || true') });
  r.commit('the tests may fail');
  failsWith(judged(r, base), /a failure of `npm test` no longer fails the run/);
  const { r: r2, base: b2, at: at2 } = sandbox();
  r2.write({ '.github/workflows/ci.yml': at2('.github/workflows/ci.yml').replace('      - run: npm test\n', '      # the suite\n      - run: npm test\n') });
  r2.commit('a comment');
  passes(judged(r2, b2));
});

test('planted: a datum moved with the product and no signed intent revision; with the holder’s signed revision cited, it passes', async () => {
  const { r, base, at } = sandbox();
  r.write({ 'intent/src/app.ts': 'export const answer = (x: number): number => x + 2;\n', 'intent/test/app.test.ts': at('intent/test/app.test.ts').replace('41', '42') });
  r.commit('the answer moves');
  failsWith(judged(r, base), /a datum moved with no signed intent revision behind it: intent\/test\/app\.test\.ts/);

  const key = testKey();
  const s = sandbox();
  s.r.write({ 'intent/factory/walks/app/intent.md': 'The answer is one more.\n', 'control/people.json': `${JSON.stringify({ people: ['holder'], keys: { holder: [key.line] } })}\n` });
  const p = () => products(s.r.dir).find((x) => x.dir === 'intent/factory/walks/app')!;
  await record(s.r.dir, p(), 'lock', 'released', 'holder@example.invalid');
  s.r.commit('the intent, locked', HOLDER);
  s.r.write({ 'intent/factory/walks/app/intent.md': 'The answer is two more.\n' });
  const text = pending(s.r.dir, p(), 'revise', 'people need two more').text;
  const e = await record(s.r.dir, p(), 'revise', 'people need two more', 'holder@example.invalid', { by: 'holder', signature: key.sign(text, 'zthr-intent') });
  s.r.commit('the holder revises', HOLDER);
  const b3 = s.r.git('rev-parse', 'HEAD').trim();
  s.r.write({ 'intent/src/app.ts': 'export const answer = (x: number): number => x + 2;\n', 'intent/test/app.test.ts': s.at('intent/test/app.test.ts').replace('41', '42') });
  s.r.git('add', '-A');
  s.r.git('-c', 'user.name=b', '-c', 'user.email=b@example.invalid', 'commit', '-q', '-m', `the answer moves, as the holder revised\n\nIntent-revision: ${e.hash}\n`);
  passes(judged(s.r, b3));
});

test('planted: the base comes from the event that started the run; a setting the change writes cannot empty the diff', () => {
  const { r, base } = sandbox();
  r.write({ 'intent/src/review.ts': "export const letterOf = (share: number): string => 'A';\n", 'intent/src/app.ts': 'export const answer = (x: number): number => x;\n' });
  r.commit('everything is an A');
  const ev = join(mkdtempSync(join(tmpdir(), 'zthr-ev-')), 'event.json');
  writeFileSync(ev, JSON.stringify({ pull_request: { base: { sha: base } } }));
  const derived = deriveBase(r.dir, { GITHUB_EVENT_PATH: ev, GITHUB_ACTIONS: 'true', ZTHR_CHANGE_BASE: r.git('rev-parse', 'HEAD').trim() });
  assert.equal(derived, base);
  failsWith(run(r.dir, derived, 'HEAD', { execute: false }), /measure and product changed together/);
  assert.equal(deriveBase(r.dir, { GITHUB_ACTIONS: 'true' }), null, 'in CI with no event, there is no base: NOT RUN');
});

test('planted: with no base, or a shallow clone, the separation is NOT RUN, which fails', () => {
  const { r } = sandbox();
  assert.equal(run(r.dir, null).state, 'not run');
  assert.equal(run(r.dir, 'no-such-rev').state, 'not run');
  const shallow = new Repo();
  shallow.git('fetch', '-q', '--depth', '1', `file://${r.dir}`, 'main');
  shallow.git('checkout', '-q', 'FETCH_HEAD');
  assert.equal(run(shallow.dir, 'HEAD').state, 'not run');
});
