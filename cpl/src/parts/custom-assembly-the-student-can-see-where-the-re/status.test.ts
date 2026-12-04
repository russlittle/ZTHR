import assert from 'node:assert/strict';
import { test } from 'node:test';
import { track } from './index.ts';

test('every status has a now, a next and the five steps', () => {
  const t = track('with an evaluator');
  assert.deepEqual(t.steps.map((s) => s.state), ['done', 'done', 'now', 'to come', 'to come']);
  assert.match(t.next, /interview/);
  assert.match(track('awarded').next, /may not transfer/);
  assert.deepEqual(track('awarded', true).steps.map((s) => s.state), ['done', 'done', 'done', 'done', 'done']);
  assert.match(track('declined').next, /appeal/);
});
