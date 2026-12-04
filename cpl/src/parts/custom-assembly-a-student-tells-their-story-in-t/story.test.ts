import assert from 'node:assert/strict';
import { test } from 'node:test';
import { evidence, missing } from './index.ts';

test('evidence has a name, a kind and a description', () => {
  assert.equal(evidence(' Triage guide ', 'work sample', 'I wrote it', new Date(0)).name, 'Triage guide');
  assert.throws(() => evidence('', 'letter', '', new Date(0)), /name/);
  assert.throws(() => evidence('x', 'selfie', '', new Date(0)), /kind/);
});

test('it says plainly what is missing before the mentor sees it', () => {
  assert.equal(missing({ words: 10, evidence: 0, courses: 0, title: '', credits: 0 }).length, 5);
  assert.deepEqual(missing({ words: 200, evidence: 1, courses: 1, title: 'ISM', credits: 4 }), []);
  assert.match(missing({ words: 10, evidence: 1, courses: 1, title: 'x', credits: 4 }, 'es')[0]!, /descripción del aprendizaje \(10 de al menos 100/);
});
