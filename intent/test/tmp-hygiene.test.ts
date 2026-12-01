/**
 * The temp-directory gauge fails a run that leaves anything in its private TMPDIR, and passes one that cleans up.
 * Its fixtures are tests the suite does not pick up (they are not named *.test.ts); only this file runs them.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { gauge } from '../tools/tmp-hygiene.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

test('planted: a test that leaves its temp directory behind fails the gauge', () => {
  const g = gauge(ROOT, ['test/fixtures/tmp-hygiene/leaks.fixture.ts']);
  assert.equal(g.status, 0, 'the fixture test itself passes');
  assert.equal(g.leftovers.length, 1);
  assert.match(g.leftovers[0]!, /^planted-leak-/);
});

test('a test that removes its temp directory leaves the gauge empty', () => {
  const g = gauge(ROOT, ['test/fixtures/tmp-hygiene/clean.fixture.ts']);
  assert.equal(g.status, 0);
  assert.deepEqual(g.leftovers, []);
});
