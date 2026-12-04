import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addVersion, assertKept, compare, type Recommendation } from './index.ts';

const r: Recommendation = { by: 'ev1', kind: 'evaluator', credits: 4, level: 'introductory', liberalArts: false, title: 'ISM', rubricVersion: 'r1', mapVersion: 'm1' };

test('versions are appended with their rubric and map versions, and the earlier ones kept', () => {
  const v1 = addVersion([], r, new Date(0));
  const v2 = addVersion(v1, { ...r, credits: 3, note: 'after the interview' }, new Date(1));
  assert.deepEqual(v2.map((v) => v.version), [1, 2]);
  assert.equal(v2[0]!.credits, 4);
  assertKept(v1, v2);
  assert.throws(() => assertKept(v2, v1), /deleted/);
  assert.throws(() => assertKept(v2, [{ ...v2[0]!, credits: 9 }, v2[1]!]), /changed/);
  const d = compare(v2[0]!, v2[1]!);
  assert.ok(d.some((x) => x.op === 'removed' && x.text === 'Credits: 4'));
  assert.ok(d.some((x) => x.op === 'added' && x.text === 'Credits: 3'));
});
