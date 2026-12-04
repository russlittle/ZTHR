import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assign, checkComplete, markPaid, postFee, rankEvaluators, type Evaluator } from './index.ts';

const ev = (id: string, disciplines: string[], extra: Partial<Evaluator> = {}): Evaluator => ({ id, name: id, email: `${id}@x`, disciplines, qualifiedLevel: 'advanced', trained: true, conflicts: [], ...extra });

test('the recommended evaluator is the closest subject with the lightest load and no conflict, and says why', () => {
  const list = [ev('a', ['management']), ev('b', ['information systems']), ev('c', ['information systems'], { conflicts: ['S1'] }), ev('d', ['information systems'])];
  const r = rankEvaluators(list, { student: 'S1', disciplines: ['information systems'], level: 'introductory', load: { b: 5, d: 2, c: 0 } });
  assert.equal(r[0]!.evaluator.id, 'd');
  assert.equal(r[0]!.recommended, true);
  assert.ok(r[0]!.reasons.some((x) => /subject: information systems/.test(x)));
  const c = r.find((x) => x.evaluator.id === 'c')!;
  assert.equal(c.eligible, false);
  assert.throws(() => assign(c, false, new Date()), /conflict of interest/);
  assert.equal(assign(r[0]!, false, new Date(0)).evaluator, 'd');
});

test('advanced credit needs an evaluator qualified at that level; untrained or overloaded are not eligible', () => {
  const r = rankEvaluators([ev('a', ['x'], { qualifiedLevel: 'introductory' }), ev('b', ['x'], { trained: false }), ev('c', ['x'])], { student: 'S', disciplines: ['x'], level: 'advanced', load: { c: 8 } });
  assert.ok(r.every((x) => !x.eligible));
  assert.ok(!r.some((x) => x.recommended));
});

test('the fee is a flat service fee, posted then paid; no payment details', () => {
  const f = markPaid(postFee(new Date(0)), new Date(1));
  assert.deepEqual(Object.keys(f).sort(), ['amount', 'paid', 'paidAt', 'postedAt']);
  assert.equal(f.paid, true);
  assert.equal(checkComplete({ essayWords: 10, evidence: 0, courses: 1, mentorApproved: true, title: 't' }).ok, false);
});
