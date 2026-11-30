/**
 * Unknown is a state (ZTHR Pattern 9). A review, seat, emulator, deploy or mutation run that did not run reports
 * NOT RUN, never success, and cannot release. The planted tests read the workflows as they stood at 2622fa87ee (the
 * base this fixture was installed on), where the Review workflow's not-live job went green on all 88 of its runs.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { notRunFindings, ratchetVerdict, releasable } from '../src/fixtures/unknown.ts';

// The mutation tools live outside the intent package (and its type check); the ratchet's own comparison is loaded at run time.
type BlockResult = { block: string; score: number };
const { compareResults } = (await import(new URL('../../tools/mutation/lib.ts', import.meta.url).href)) as { compareResults: (prev: BlockResult | undefined, cur: BlockResult) => unknown[] };
import { scan } from '../tools/unknown-state.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const WORKFLOWS = `${ROOT}.github/workflows`;
/** The commit the fixture was installed on: its workflows are the defects the fixture exists to catch. */
const BEFORE = '2622fa87ee';

const at = (rev: string, path: string) => {
  const r = spawnSync('git', ['show', `${rev}:${path}`], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(r.status, 0, `the history must hold ${rev}:${path}`);
  return r.stdout;
};

test('the repository’s workflows hold: nothing that did not run reads as success', () => {
  assert.deepEqual(scan(WORKFLOWS, 'NOT RUN'), []);
});

test('planted: the Review workflow’s not-live job, which reported success when no reviewer ran', () => {
  const f = notRunFindings('review.yml', at(BEFORE, '.github/workflows/review.yml'));
  assert.ok(f.some((x) => x.where === 'job not-live' && /ends green/.test(x.why)), JSON.stringify(f));
});

test('planted: the deploy that skipped when its credential was missing, and went green', () => {
  const f = notRunFindings('deploy.yml', at(BEFORE, '.github/workflows/deploy.yml'));
  assert.ok(f.some((x) => /Check for Firebase credentials/.test(x.where)), JSON.stringify(f));
});

test('planted: a seat or emulator job that only says it is not set up, and exits 0', () => {
  const wf = "jobs:\n  seats:\n    if: vars.GCP_WIF_PROVIDER == ''\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo 'The emulator is not configured; skipping.'\n";
  const f = notRunFindings('plant.yml', wf);
  assert.equal(f.length, 2);
  const fixed = wf.replace("skipping.'\n", "skipping.'\n          exit 1\n").replace("      - run: echo", "      - run: |\n          echo");
  assert.deepEqual(notRunFindings('plant.yml', fixed), []);
});

test('planted: a mutation certificate that was not measured is NOT RUN, never "no regression"', () => {
  const cert = (score: number): BlockResult => ({ block: 'b', score, mutants: 10, killed: score / 10, survived: 10 - score / 10, timeout: 0, survivors: [] }) as BlockResult;
  const committed = (b: string) => (b === 'gone' || b === 'same' ? cert(80) : undefined);
  const current = (b: string) => (b === 'same' ? cert(80) : undefined);
  const v = ratchetVerdict(['gone', 'same'], committed, current, compareResults);
  assert.equal(v.state, 'not run');
  assert.deepEqual(v.notRun, ['gone']);
  assert.equal(ratchetVerdict(['same'], committed, current, compareResults).state, 'pass');
  assert.equal(ratchetVerdict(['same'], committed, () => cert(70), compareResults).state, 'fail');
});

test('planted: a release with a required review NOT RUN is withheld', () => {
  assert.deepEqual(releasable({ tests: 'pass', review: 'not run' }, ['tests', 'review']), { ok: false, why: ['review: NOT RUN'] });
  assert.deepEqual(releasable({ tests: 'pass' }, ['tests', 'review']), { ok: false, why: ['review: NOT RUN'] });
  assert.equal(releasable({ tests: 'pass', review: 'pass' }, ['tests', 'review']).ok, true);
});
