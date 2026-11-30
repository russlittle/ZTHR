/**
 * A failing mutation ratchet cannot be committed (ZTHR Patterns 10, 11). On 2622fa87ee the night shift's ratchet step
 * was continue-on-error and the commit after it ran regardless, so a certificate with a lower score became the next
 * baseline (c2c6682bcd, 45300c3c52, 9097ebd227, 7cc38135e1, 74de35796a: scores fell with no change to the blocks).
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ratchetFindings } from '../src/fixtures/unknown.ts';
import { foldersOf, scan } from '../tools/unknown-state.ts';

const DIRS = { dirs: foldersOf(fileURLToPath(new URL('../..', import.meta.url))) };

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const NIGHT = '.github/workflows/night-shift.yml';

const before = () => {
  const r = spawnSync('git', ['show', `2622fa87ee:${NIGHT}`], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(r.status, 0, 'the history must hold the night shift as it was');
  return r.stdout;
};

test('the repository’s workflows commit no certificate past a red ratchet', () => {
  assert.deepEqual(scan(`${ROOT}.github/workflows`, 'RATCHET'), []);
});

test('planted: the night shift as it was, ratchet continue-on-error and an unconditional commit', () => {
  const f = ratchetFindings('night-shift.yml', before(), DIRS);
  assert.ok(f.some((x) => /still happens when the ratchet fails/.test(x.why)), JSON.stringify(f));
  assert.ok(f.some((x) => /no ratchet passed on them since/.test(x.why)), JSON.stringify(f));
});

const RECORD = (commit: string, extraSteps = '') => `on: [push]
jobs:
  record:
    runs-on: ubuntu-latest
    steps:
      - run: node tools/mutation/adopt.ts "$RUNNER_TEMP/certificates"
${extraSteps}      - run: |
${commit.split('\n').map((l) => `          ${l}`).join('\n')}
`;
const caught = (wf: string) => ratchetFindings('ns.yml', wf).length > 0;
const GOOD = 'set -euo pipefail\nnode tools/mutation/ratchet.ts\ngit add intent/eval/mutation\ngit commit -q -m certificates\ngit push -q origin HEAD';

test('a commit after the ratchet passes on the certificates it commits holds', () => {
  assert.deepEqual(ratchetFindings('ns.yml', RECORD(GOOD)), []);
});

test('planted: the ratchet swallowed with || true, or never reached inside if false', () => {
  assert.ok(caught(RECORD(GOOD.replace('node tools/mutation/ratchet.ts', 'node tools/mutation/ratchet.ts || true'))));
  assert.ok(caught(RECORD(GOOD.replace('node tools/mutation/ratchet.ts', 'if false; then node tools/mutation/ratchet.ts; fi'))));
  assert.ok(caught(RECORD(GOOD.replace('node tools/mutation/ratchet.ts', '# node tools/mutation/ratchet.ts'))));
});

test('planted: a commit through git -C, through git add -A, or through a commit action, with no ratchet', () => {
  assert.ok(caught(RECORD('set -euo pipefail\ngit -C "$GITHUB_WORKSPACE" add -A\ngit -C "$GITHUB_WORKSPACE" -c user.name=x commit -q -m certificates')));
  assert.ok(caught(RECORD('set -euo pipefail\ngit add -A\ngit commit -m certificates')));
  assert.ok(caught(RECORD('echo laid', '      - uses: stefanzweifel/git-auto-commit-action@v5\n        with:\n          commit_message: certificates\n')));
});

test('planted: continue-on-error put back on the ratchet step of today’s night shift', () => {
  const now = readFileSync(`${ROOT}${NIGHT}`, 'utf8');
  const soft = now.replace(/(        id: ratchet\n)/, '$1        continue-on-error: true\n').replace(/^ *node tools\/mutation\/ratchet\.ts > .*\n/m, '');
  assert.notEqual(soft, now, 'the ratchet step is where the test expects it');
  assert.ok(ratchetFindings('night-shift.yml', soft, DIRS).length > 0);
  assert.deepEqual(ratchetFindings('night-shift.yml', now, DIRS), []);
});

test('planted: the ratchet taken out of the commit step, so the certificates laid there are committed unjudged', () => {
  const now = readFileSync(`${ROOT}${NIGHT}`, 'utf8');
  const without = now.replace(/^ *node tools\/mutation\/ratchet\.ts > .*\n/m, '');
  assert.notEqual(without, now);
  assert.ok(ratchetFindings('night-shift.yml', without, DIRS).some((x) => /no ratchet passed on them since/.test(x.why)));
});
