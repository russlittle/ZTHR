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
import { foldersOf, scan } from '../tools/unknown-state.ts';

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
  const f = notRunFindings('review.yml', at(BEFORE, '.github/workflows/review.yml'), { dirs: foldersOf(ROOT) });
  assert.ok(f.some((x) => /with vars\.GCP_WIF_PROVIDER missing the run ends green/.test(x.why)), JSON.stringify(f));
});

test('planted: the deploy that skipped when its credential was missing, and went green', () => {
  const f = notRunFindings('deploy.yml', at(BEFORE, '.github/workflows/deploy.yml'), { dirs: foldersOf(ROOT) });
  assert.ok(f.some((x) => /with secrets\.FIREBASE_SERVICE_ACCOUNT missing the run ends green/.test(x.why)), JSON.stringify(f));
});

const REVIEW = (notLive: string) => `on: [push]
jobs:
  review:
    if: vars.GCP_WIF_PROVIDER != ''
    runs-on: ubuntu-latest
    steps:
      - run: node tools/crew/review.ts --provider "\${{ vars.GCP_WIF_PROVIDER }}"
${notLive}`;
const job = (cond: string, run: string, extra = '') => `  not-live:
    if: ${cond}
    runs-on: ubuntu-latest${extra}
    steps:
      - run: |
${run.split('\n').map((l) => `          ${l}`).join('\n')}
`;
const caught = (wf: string) => notRunFindings('review.yml', wf).length > 0;

test('a not-live job that ends red holds; so does one written with !vars', () => {
  assert.equal(caught(REVIEW(job("vars.GCP_WIF_PROVIDER == ''", "echo 'Review: NOT RUN'\nexit 1"))), false);
  assert.equal(caught(REVIEW(job('${{ !vars.GCP_WIF_PROVIDER }}', "echo 'Reviewer unavailable'\nexit 1"))), false);
});

test('planted: a seat job gated on ${{ !vars.X }} that says "Reviewer unavailable" and exits 0', () => {
  assert.ok(caught(REVIEW(job('${{ !vars.GCP_WIF_PROVIDER }}', "echo 'Reviewer unavailable'"))));
});

test('planted: "exit 1" only inside an echo, or only in a comment, does not end the run red', () => {
  assert.ok(caught(REVIEW(job("vars.GCP_WIF_PROVIDER == ''", "echo 'not set up; a stricter run would exit 1 here'"))));
  assert.ok(caught(REVIEW(job("vars.GCP_WIF_PROVIDER == ''", "echo 'not configured'\n# exit 1"))));
});

test('planted: a failing exit swallowed by || true, or a job marked continue-on-error', () => {
  assert.ok(caught(REVIEW(job("vars.GCP_WIF_PROVIDER == ''", "echo 'not set up'; (exit 1) || true"))));
  assert.ok(caught(REVIEW(job("vars.GCP_WIF_PROVIDER == ''", "echo 'Review: NOT RUN'\nexit 1", '\n    continue-on-error: true'))));
});

test('planted: an emulator step that checks its own setting, skips, and lets the job end green', () => {
  const wf = `on: [push]
jobs:
  rules:
    runs-on: ubuntu-latest
    steps:
      - id: has
        env:
          TOKEN: \${{ secrets.EMULATOR_TOKEN }}
        run: |
          if [ -z "$TOKEN" ]; then echo "present=false" >> "$GITHUB_OUTPUT"; else echo "present=true" >> "$GITHUB_OUTPUT"; fi
      - if: steps.has.outputs.present == 'true'
        env:
          TOKEN: \${{ secrets.EMULATOR_TOKEN }}
        run: npx firebase emulators:exec "node --test rules.test.mjs"
`;
  assert.ok(notRunFindings('rules.yml', wf).length > 0);
  const fixed = `${wf}      - if: steps.has.outputs.present != 'true'
        run: |
          echo "NOT RUN: no emulator token"
          exit 1
`;
  assert.deepEqual(notRunFindings('rules.yml', fixed), []);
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
