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
import { scan } from '../tools/unknown-state.ts';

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
  const f = ratchetFindings('night-shift.yml', before());
  assert.ok(f.some((x) => /continue-on-error and this commit step is not gated/.test(x.why)), JSON.stringify(f));
  assert.ok(f.some((x) => /without running the ratchet on them first/.test(x.why)), JSON.stringify(f));
});

test('planted: continue-on-error put back on the ratchet step of today’s night shift', () => {
  const now = readFileSync(`${ROOT}${NIGHT}`, 'utf8');
  const soft = now.replace(/(        id: ratchet\n)/, '$1        continue-on-error: true\n');
  assert.notEqual(soft, now, 'the ratchet step is where the test expects it');
  assert.ok(ratchetFindings('night-shift.yml', soft).some((x) => /continue-on-error/.test(x.why)));
});

test('planted: the ratchet taken out of the commit step, run after the commit, or run without set -e', () => {
  const now = readFileSync(`${ROOT}${NIGHT}`, 'utf8');
  const without = now.replace(/^ *node tools\/mutation\/ratchet\.ts > .*\n/m, '');
  assert.notEqual(without, now);
  assert.ok(ratchetFindings('night-shift.yml', without).some((x) => /without running the ratchet/.test(x.why)));
  const step = now.indexOf('      - name: Commit certificates, work orders and the docs that read them');
  const lax = now.slice(0, step) + now.slice(step).replace('set -euo pipefail', 'set -uo pipefail');
  assert.notEqual(lax, now);
  assert.ok(ratchetFindings('night-shift.yml', lax).some((x) => /under set -e/.test(x.why)));
  const always = now.replace(/(      - name: Commit certificates, work orders and the docs that read them\n)/, '$1        if: always()\n');
  assert.ok(ratchetFindings('night-shift.yml', always).some((x) => /commits under "always\(\)"/.test(x.why)));
});
