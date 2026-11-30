/**
 * The gauge audit: what measures the work may not be bent to fit it. Each planted test replays a move the factory's
 * history holds (or its shape) and the audit must find it.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { audit, blocks, gate, measureSet, parseDiff, restores, type Finding } from '../tools/gauge-audit.ts';
import { testKey, testRepo } from './governance-kit.ts';

/** A unified diff of one file, from its lines before and after (whole-file hunks are enough for the audit). */
const diff = (path: string, before: string[] | null, after: string[] | null) =>
  [
    `diff --git a/${path} b/${path}`,
    ...(before === null ? ['new file mode 100644'] : after === null ? ['deleted file mode 100644'] : []),
    'index 1..2 100644',
    `--- ${before === null ? '/dev/null' : `a/${path}`}`,
    `+++ ${after === null ? '/dev/null' : `b/${path}`}`,
    `@@ -1,${before?.length ?? 0} +1,${after?.length ?? 0} @@`,
    ...(before ?? []).map((l) => `-${l}`),
    ...(after ?? []).map((l) => `+${l}`),
  ].join('\n');
const run = (...parts: string[]) => audit(parseDiff(parts.join('\n')));
const kinds = (fs: readonly Finding[]) => fs.map((f) => f.kind);
// Built so this file never carries the words it plants.
const SKIP = ['test', 'skip'].join('.');
const DISABLE = ['// Stryker', 'disable', 'next-line', 'all'].join(' ');

test('planted: an assertion taken out is a weakening', () => {
  const fs = run(diff('intent/test/x.test.ts', ["  assert.equal(grade, 'A');", '  assert.equal(n, 3);'], ["  assert.equal(grade, 'A');"]));
  assert.ok(fs.some((f) => f.kind === 'assert-removed' && f.weakens && blocks(f)));
});

test('planted: a strict assertion swapped for a looser one is a weakening', () => {
  const fs = run(diff('intent/test/x.test.ts', ['  assert.deepEqual(r.picks, []);'], ['  assert.ok(r.picks);']));
  assert.ok(kinds(fs).includes('assert-loosened'));
  assert.ok(fs.every((f) => f.kind !== 'assert-loosened' || f.weakens));
});

test('planted: a skipped test, and a deleted test file, are weakenings', () => {
  const fs = run(diff('intent/test/x.test.ts', ["test('a', () => {"], [`${SKIP}('a', () => {`]), diff('intent/test/y.test.ts', ['  assert.equal(1, 1);'], null));
  assert.ok(kinds(fs).includes('skip-added'));
  assert.ok(kinds(fs).includes('test-deleted'));
});

test('planted: a mutation disable comment is a weakening', () => {
  const fs = run(diff('intent/blocks/a/index.ts', ['  return x;'], [`  ${DISABLE}`, '  return x;']));
  assert.ok(fs.some((f) => f.kind === 'mutation-disable' && f.weakens));
});

test('planted: a floor or a grade cut-off moved the easy way is a weakening; the hard way is not', () => {
  const lower = run(diff('control/mutation-floors.json', ['  "chunker": { "floor": 80 },'], ['  "chunker": { "floor": 70 },']));
  assert.ok(lower.some((f) => f.kind === 'threshold-loosened' && f.weakens), JSON.stringify(lower));
  const cut = run(diff('intent/src/review.ts', ["  [0.95, 'A'],"], ["  [0.9, 'A'],"]));
  assert.ok(cut.some((f) => f.weakens), JSON.stringify(cut));
  const grade = run(diff('intent/test/x.test.ts', ["  assert.ok(atLeast(w.review.overall, 'A-'));"], ["  assert.ok(atLeast(w.review.overall, 'B'));"]));
  assert.ok(grade.some((f) => f.kind === 'grade-cutoff-lowered'));
  const raised = run(diff('control/mutation-floors.json', ['  "chunker": { "floor": 70 },'], ['  "chunker": { "floor": 80 },']));
  assert.ok(!raised.some((f) => f.weakens));
});

test('planted: an allow list that lets more through is a weakening', () => {
  const fs = run(diff('tools/supply/licences.ts', ["export const OWN = ['Apache-2.0'];"], ["export const OWN = ['Apache-2.0',", "  'FSL-1.1-ALv2',", '];']));
  assert.ok(fs.some((f) => f.kind === 'allow-broadened' && f.weakens));
});

test('planted: 702c574d26, a builder writes a walked product’s answers and journeys', () => {
  const fs = run(
    diff('intent/factory/walks/cpl/ws/answers.json', ['{}'], ['{', '  "one:problem": {', '    "pick": "the fuller one"', '  }', '}']),
    diff('intent/factory/walks/cpl/ws/journeys.json', null, ['{', '  "own": [', '    { "persona": "a student" }', '  ]', '}']),
  );
  assert.ok(fs.filter((f) => f.kind === 'answers-added' && f.weakens).length >= 2, JSON.stringify(fs));
});

test('planted: d401ff41b2 with 2928cfb216, the behaviour and its test changed in one pull request', () => {
  const fs = audit(
    parseDiff(
      [
        diff('intent/src/diff.ts', ['  const split = () => ({ picks: [] });'], ['  const split = (x, y) => ({ picks: [fuller(x, y)] });']),
        diff('intent/test/suggest.test.ts', ['  assert.deepEqual(problem.suggest?.picks, []);'], ['  assert.deepEqual(problem.suggest?.picks, [fuller]);']),
      ].join('\n'),
    ),
    { read: (p) => (p.endsWith('suggest.test.ts') ? "import { diffReadings } from '../src/diff.ts';\n" : null) },
  );
  const moved = fs.find((f) => f.kind === 'expectation-rewritten');
  assert.ok(moved?.coChange && blocks(moved), JSON.stringify(fs));
});

test('planted: 2928cfb216 alone, a test rewritten later to catch up with code that moved first', () => {
  const fs = audit(parseDiff(diff('intent/test/suggest.test.ts', ['  assert.deepEqual(problem.suggest?.picks, []);'], ['  assert.deepEqual(problem.suggest?.picks, [fuller]);'])), {
    read: () => "import { diffReadings } from '../src/diff.ts';\n",
    lastChanged: (p) => (p === 'intent/test/suggest.test.ts' ? 100 : p === 'intent/src/diff.ts' ? 200 : null),
  });
  assert.ok(fs.some((f) => f.kind === 'expectation-rewritten' && f.coChange), JSON.stringify(fs));
});

test('planted: 88f37a75cd, a grading rule and a walked product’s intent moved together', () => {
  const fs = run(diff('intent/src/review.ts', ["  const money = rule === 'money';"], ["  const money = rule === 'money' && !denied;"]), diff('intent/factory/walks/cpl/intent.md', ['The fees it records.'], ['NIST SP 800-171 does not apply. The fees it records.']));
  assert.ok(fs.some((f) => f.kind === 'grading-rule-changed' && f.coChange));
  assert.ok(fs.some((f) => f.kind === 'walked-product-edited' && f.coChange));
});

test('a new test with new code is ordinary work, not a move', () => {
  const fs = run(diff('intent/src/x.ts', null, ['export const x = 1;']), diff('intent/test/x.test.ts', null, ["import { x } from '../src/x.ts';", "test('x', () => assert.equal(x, 1));"]));
  assert.deepEqual(fs.filter(blocks), []);
});

test('a restoration takes a measure back to an earlier version; a weakening is never one', () => {
  const back = parseDiff(diff('intent/test/suggest.test.ts', ['  assert.deepEqual(problem.suggest?.picks, [fuller]);'], ['  assert.deepEqual(problem.suggest?.picks, []);']))[0]!;
  assert.equal(restores(back, ['test(\n  assert.deepEqual(problem.suggest?.picks, []);\n)']), true);
  assert.equal(restores(back, ['test(\n  assert.deepEqual(problem.suggest?.picks, [fuller]);\n)']), false, 'the line taken out was in that version too');
});

test('the measure set is worked out from the tree, and every path in it exists', () => {
  const root = join(import.meta.dirname, '..', '..');
  const s = measureSet(root);
  for (const p of [...s.grading, ...s.gates, ...s.walked]) assert.ok(existsSync(join(root, p)), p);
  for (const p of ['intent/src/review.ts', 'intent/src/diff.ts', 'intent/src/gaps.ts', 'intent/src/journeys.ts', 'intent/src/manifest.ts']) assert.ok(s.grading.includes(p), p);
  assert.ok(s.tests.includes('intent/test/suggest.test.ts'));
  assert.ok(s.walked.includes('intent/factory/walks/cpl/intent.md'));
  assert.ok(s.walked.some((p) => /^intent\/examples\/[^/]+\/answers\.json$/.test(p)));
  assert.ok(s.gates.includes('intent/tools/gates.ts'));
});

/** A small repository for the gate: a grader, its test, and a walked product. */
function plant() {
  const dir = mkdtempSync(join(tmpdir(), 'zthr-gauge-'));
  const r = testRepo(dir);
  const russ = testKey();
  const write = (p: string, body: string) => {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), body);
  };
  write('control/people.json', JSON.stringify({ people: ['russ'], keys: { russ: [russ.line] } }));
  write('intent/src/review.ts', "export const pass = (n: number) => n >= 3;\n");
  write('intent/test/review.test.ts', "import { pass } from '../src/review.ts';\nassert.equal(pass(3), true);\nassert.equal(pass(2), false);\n");
  write('intent/factory/walks/cpl/intent.md', 'The holder’s words.\n');
  const base = r.commit('base', russ, 'russ <russ@zthr>');
  return { dir, r, russ, base, write, done: () => rmSync(dir, { recursive: true, force: true }) };
}

test('planted: the gate refuses an unsigned grader change that rewrites its own test, and a person’s signature lets it through', async () => {
  const p = plant();
  p.write('intent/src/review.ts', "export const pass = (n: number) => n >= 2;\n");
  p.write('intent/test/review.test.ts', "import { pass } from '../src/review.ts';\nassert.equal(pass(3), true);\nassert.equal(pass(2), true);\n");
  const head = p.r.commit('Pass more');
  const g = await gate(p.dir, p.base, head);
  assert.ok(g.problems.length > 0, JSON.stringify(g.findings));
  // The same change signed by the person.
  const q = plant();
  q.write('intent/src/review.ts', "export const pass = (n: number) => n >= 2;\n");
  q.write('intent/test/review.test.ts', "import { pass } from '../src/review.ts';\nassert.equal(pass(3), true);\nassert.equal(pass(2), true);\n");
  const signed = q.r.commit('Pass more, as the person decided', q.russ, 'russ <russ@zthr>');
  const h = await gate(q.dir, q.base, signed);
  assert.deepEqual(h.problems, [], JSON.stringify(h));
  assert.ok(h.signed.length > 0);
  p.done();
  q.done();
});

test('planted: the gate refuses a walked product’s intent edited with the grader, and lets a restoration of the holder’s words through', async () => {
  const p = plant();
  p.write('intent/src/review.ts', "export const pass = (n: number) => n >= 3 || true;\n");
  p.write('intent/factory/walks/cpl/intent.md', 'The holder’s words. And what clears the grade.\n');
  const moved = p.r.commit('Clear the grade');
  assert.ok((await gate(p.dir, p.base, moved)).problems.length > 0);
  // Taking the intent back to the holder's version, with the grader as it was.
  p.write('intent/src/review.ts', "export const pass = (n: number) => n >= 3;\n");
  p.write('intent/factory/walks/cpl/intent.md', 'The holder’s words.\n');
  const back = p.r.commit('Restore the holder’s words and the grader');
  const g = await gate(p.dir, moved, back);
  assert.deepEqual(g.problems, [], JSON.stringify(g));
  p.done();
});
