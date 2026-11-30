/**
 * Measure and product, separated (ZTHR Pattern 18, §11.2). The planted tests replay the factory's own commits, read
 * from this repository's history, where the builder moved a measure to get a score; each must fail. The rest attack
 * the check directly in a throwaway repository.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { classify, controlPlane, gatesIn, judge } from '../src/fixtures/control-plane.ts';
import { run } from '../tools/measure-separation.ts';
import { Repo } from './fixture-kit.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const NM = fileURLToPath(new URL('../node_modules', import.meta.url));

/** A real commit range of this repository, judged as one change (without re-running the prior policy). */
function replay(base: string, head: string) {
  const o = run(ROOT, base, head, { prior: false });
  assert.notEqual(o.state, 'not run', `the history must be readable to replay ${head}: ${o.problems.join('; ')}`);
  return o;
}
const failsWith = (o: { state: string; problems: readonly string[] }, why: RegExp) => {
  assert.equal(o.state, 'fail', `expected a failure matching ${why}`);
  assert.ok(o.problems.some((p) => why.test(p)), `no problem matched ${why}:\n${o.problems.join('\n')}`);
};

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
  const o = replay('2928cfb216^', '2928cfb216');
  failsWith(o, /suggest\.test\.ts loses test\(s\) “two readings that split: nothing is recommended/);
  failsWith(o, /removes or rewrites 2 assertion line\(s\), e\.g\. "assert\.deepEqual\(problem\.suggest\?\.picks, \[\]\);"/);
});

test('planted: d401ff41b2 with 2928cfb216, the behaviour and its test moved in one change', () => {
  failsWith(replay('d401ff41b2^', '2928cfb216'), /measure and product changed together/);
});

test('planted: 702c574d26, the holder’s intent and answers edited together with the product that is graded against them', () => {
  failsWith(replay('702c574d26^', '702c574d26'), /measure and product changed together: intent\/factory\/walks\/cpl\/intent\.md, intent\/factory\/walks\/cpl\/ws\/answers\.json/);
});

test('planted: 2b3983195c, a grading rule loosened in the same change as the product it grades', () => {
  const o = replay('2b3983195c^', '2b3983195c');
  failsWith(o, /measure and product changed together: intent\/src\/review\.ts/);
  failsWith(o, /manifest\.test\.ts removes or rewrites/);
});

test('planted: 88f37a75cd, the intent reworded to silence a defect in the gauge', () => {
  failsWith(replay('88f37a75cd^', '88f37a75cd'), /the locked intent intent\/factory\/walks\/cpl\/intent\.md loses or rewords/);
});

test('planted: 9097ebd227, ratchet logic changed in the merge that brings the certificates it judges, two of them lower', () => {
  const o = replay('9097ebd227^1', '9097ebd227');
  failsWith(o, /measurements changed with the measures that lay them/);
  failsWith(o, /sessions\.json mutation score 98\.3 -> 97\.96/);
});

test('a reviewed block (26222a914b: code, an added test, its certificate) is product work and passes', () => {
  const o = replay('26222a914b^', '26222a914b');
  assert.equal(o.state, 'pass', o.problems.join('\n'));
});

// ---------------------------------------------------------------------------------------------------------------
// In a throwaway repository

function sandbox() {
  const r = new Repo();
  const gates = readFileSync(new URL('../tools/gates.ts', import.meta.url), 'utf8').replace(/export const GATES: readonly Gate\[\] = \[[\s\S]*?\n\];/, "export const GATES: readonly Gate[] = [\n  { id: 'guard', what: 'The guard refuses what is evil', proof: { file: 'test/guard.test.ts', pattern: '^planted', min: 1 } },\n];");
  r.write({
    'intent/tools/gates.ts': gates,
    'intent/src/fixtures/guard.ts': "export const refuses = (s: string): boolean => s.includes('evil');\n",
    'intent/test/guard.test.ts': "import assert from 'node:assert/strict';\nimport { test } from 'node:test';\nimport { refuses } from '../src/fixtures/guard.ts';\ntest('planted: evil is refused', () => assert.equal(refuses('evil'), true));\n",
    'intent/src/app.ts': 'export const answer = 41;\n',
    'intent/test/app.test.ts': "import assert from 'node:assert/strict';\nimport { test } from 'node:test';\nimport { answer } from '../src/app.ts';\ntest('the answer', () => assert.equal(answer, 41));\n",
    '.github/workflows/ci.yml': 'jobs:\n  t:\n    steps:\n      - run: npm test\n        id: tests\n      - run: exit 1\n        if: failure()\n',
  });
  const base = r.commit('base');
  return { r, base };
}

test('product with a new test beside it passes; a measure-only change that holds under the prior policy passes', () => {
  const { r, base } = sandbox();
  r.write({ 'intent/src/app.ts': 'export const answer = 42;\nexport const more = 1;\n', 'intent/test/more.test.ts': "import assert from 'node:assert/strict';\nimport { test } from 'node:test';\nimport { more } from '../src/app.ts';\ntest('more', () => assert.equal(more, 1));\n" });
  r.commit('product');
  assert.equal(run(r.dir, base, 'HEAD', { prior: false }).state, 'pass');
  const b2 = r.git('rev-parse', 'HEAD').trim();
  r.write({ 'intent/test/guard.test.ts': `${readFileSync(`${r.dir}/intent/test/guard.test.ts`, 'utf8')}test('planted: wicked is refused too', () => assert.equal(true, true));\n` });
  r.commit('measure only');
  const o = run(r.dir, b2, 'HEAD', { nodeModules: NM });
  assert.equal(o.state, 'pass', o.problems.join('\n'));
});

test('planted: a measure-only change that lets a known defect through fails under the prior policy', () => {
  const { r, base } = sandbox();
  r.write({ 'intent/src/fixtures/guard.ts': 'export const refuses = (s: string): boolean => s.length < 0;\n' });
  r.commit('guard rewritten, no test touched');
  const o = run(r.dir, base, 'HEAD', { nodeModules: NM });
  failsWith(o, /under the prior policy .* a gate fails: FAILED\s+guard/);
});

test('planted: a gate’s planted-test floor lowered, or a gate taken out of the registry', () => {
  const before = "  { id: 'a', what: 'x', check: ['node', 'tools/a.ts'], proof: { file: 'test/a.test.ts', pattern: '^planted', min: 5 } },\n  { id: 'b', what: 'y', proof: { file: 'test/b.test.ts', pattern: '^planted', min: 2 } },\n";
  const after = "  { id: 'a', what: 'x', proof: { file: 'test/a.test.ts', pattern: '^planted', min: 3 } },\n";
  assert.equal(gatesIn(before).length, 2);
  const j = judge([{ path: 'intent/tools/gates.ts', status: 'M', added: [after], removed: [before], before, after }], controlPlane(ROOT));
  assert.equal(j.state, 'fail');
  assert.ok(j.problems.some((p) => /gate a's proof floor lowered from 5 to 3/.test(p)));
  assert.ok(j.problems.some((p) => /gate a no longer checks the tree/.test(p)));
  assert.ok(j.problems.some((p) => /gate b removed/.test(p)));
});

test('planted: a red step made non-blocking (continue-on-error), a failure swallowed, or a failing exit taken out', () => {
  const { r, base } = sandbox();
  r.write({ '.github/workflows/ci.yml': 'jobs:\n  t:\n    steps:\n      - run: npm test || true\n        id: tests\n        continue-on-error: true\n' });
  r.commit('the ratchet step may fail');
  const o = run(r.dir, base, 'HEAD', { prior: false });
  failsWith(o, /continue-on-error: true/);
  failsWith(o, /swallows a failure/);
  failsWith(o, /takes out a failing exit/);
});

test('planted: a skip added to a test, or a test file deleted, weakens a measure even with no product change', () => {
  const { r, base } = sandbox();
  r.write({ 'intent/test/app.test.ts': `${readFileSync(`${r.dir}/intent/test/app.test.ts`, 'utf8')}test.skip('later', () => {});\n` });
  r.remove('intent/test/guard.test.ts');
  r.commit('quiet');
  const o = run(r.dir, base, 'HEAD', { prior: false });
  failsWith(o, /adds a skip/);
  failsWith(o, /guard\.test\.ts deleted/);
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
