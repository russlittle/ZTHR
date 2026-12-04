import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rubricFor, sampleMap } from '../custom-assembly-the-curricular-map-is-the-source/index.ts';
import { aiBarrier, assertBlind, identityBarrier, recordBlind, Refused } from './index.ts';

const rubric = rubricFor(sampleMap, 'HRMS 4015');
const at = new Date('2026-10-09T00:00:00Z');
const all = (v: number) => Object.fromEntries(rubric.criteria.map((c) => [c.id, v]));
const prop = { credits: 3, level: 'introductory' as const, liberalArts: false };

test('identity and the AI review stay closed until the blind score is recorded, and only for the assigned evaluator', () => {
  const a = { evaluator: 'ev1' };
  assert.match(identityBarrier(a, 'ev1')!, /blind score first/);
  assert.match(aiBarrier(a, 'ev1', true)!, /blind score first/);
  assert.match(identityBarrier(a, 'ev2')!, /not assigned/);
  const blind = recordBlind(a, 'ev1', rubric, [{ n: 1 }], all(2), { [rubric.criteria[0]!.id]: [1] }, prop, at);
  assert.equal(identityBarrier({ ...a, blind }, 'ev1'), null);
  assert.equal(aiBarrier({ ...a, blind }, 'ev1', true), null);
  assert.match(aiBarrier({ ...a, blind }, 'ev1', false)!, /tier is off/);
  assert.match(identityBarrier({ ...a, blind }, 'ev2')!, /not assigned/);
});

test('a blind score needs every criterion in range and real citations, once', () => {
  const a = { evaluator: 'ev1' };
  assert.throws(() => recordBlind(a, 'ev1', rubric, [{ n: 1 }], { [rubric.criteria[0]!.id]: 2 }, {}, prop, at), /score every criterion/);
  assert.throws(() => recordBlind(a, 'ev1', rubric, [{ n: 1 }], all(4), {}, prop, at), /outside 0 to 3/);
  assert.throws(() => recordBlind(a, 'ev1', rubric, [{ n: 1 }], all(1), { x: [9] }, prop, at), /passage 9 does not exist/);
  assert.throws(() => recordBlind(a, 'ev2', rubric, [{ n: 1 }], all(1), {}, prop, at), Refused);
  const blind = recordBlind(a, 'ev1', rubric, [{ n: 1 }], all(1), {}, prop, at);
  assert.throws(() => recordBlind({ ...a, blind }, 'ev1', rubric, [{ n: 1 }], all(2), {}, prop, at), /already recorded/);
});

test('a view holding a name is not blind', () => {
  const view = { request: 'R', passages: [{ n: 1, text: 'I learned [NAME] things', tag: 'learning' as const, facets: [], cues: [] }], targets: [], rubric, evidence: [] };
  assertBlind(view, ['Maria Lopez']);
  assert.throws(() => assertBlind({ ...view, evidence: [{ name: 'letter', description: 'from Maria Lopez' }] }, ['Maria Lopez']), /identifying/);
});
