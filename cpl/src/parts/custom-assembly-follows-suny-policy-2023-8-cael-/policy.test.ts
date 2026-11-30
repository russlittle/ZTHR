import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkStanding, daysLeft, EVALUATOR_DAYS, FEE, PER_EVALUATOR_PER_STUDENT, REPORT_SECTIONS } from './index.ts';

test('the published values, each with its source; disputed ones marked unconfirmed', () => {
  assert.equal(FEE.value, 700);
  assert.match(FEE.refund, /Nonrefundable/);
  assert.ok(FEE.sources.length > 0 && FEE.unconfirmed);
  assert.equal(EVALUATOR_DAYS.value, 45);
  assert.ok(REPORT_SECTIONS.includes('Evaluation methods used'));
  assert.equal(REPORT_SECTIONS.length, 10);
  assert.match(PER_EVALUATOR_PER_STUDENT.unconfirmed!, /unconfirmed/);
});

test('the 45-day clock and the advanced standing limit', () => {
  assert.equal(daysLeft('2026-11-01T00:00:00Z', new Date('2026-11-11T12:00:00Z')), 35);
  checkStanding(80, 14);
  assert.throws(() => checkStanding(80, 15), /over the 94-credit/);
  assert.throws(() => checkStanding(30, 11, 'associate'), /40-credit/);
});
