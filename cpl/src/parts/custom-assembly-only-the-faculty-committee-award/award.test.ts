import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decide } from '../custom-assembly-the-faculty-committee-approves-c/index.ts';
import { award } from './index.ts';

const rep = { request: 'R1', title: 'ISM', credits: 4, level: 'introductory' as const, liberalArts: false, placement: 'Concentration', complete: true };
const d = decide(rep, 'approve', 'meets four of five outcomes', { id: 'dw', role: 'committee' }, new Date(0));
const o = { id: 'A1', term: 'Spring 2027', at: new Date(0) };

test('the committee awards from its decision; no grade, not in the GPA, the transfer notice attached', () => {
  const a = award(d, { id: 'dw', role: 'committee', kind: 'person' }, o);
  assert.equal(a.credits, 4);
  assert.equal(a.grade, null);
  assert.equal(a.inGpa, false);
  assert.match(a.transferNotice, /may not transfer/);
  assert.match(a.standard, /C or better/);
});

test('the AI never awards, nor anyone but the committee, nor without a decision, nor a decline', () => {
  assert.throws(() => award(d, { id: 'panel', role: 'committee', kind: 'ai' }, o), /no award without a person/);
  assert.throws(() => award(d, { id: 'ev', role: 'evaluator', kind: 'person' }, o), /only the faculty committee/);
  assert.throws(() => award(undefined, { id: 'dw', role: 'committee', kind: 'person' }, o), /no award without a committee decision/);
  assert.throws(() => award(decide(rep, 'decline', 'experience only', { id: 'dw', role: 'committee' }, new Date(0)), { id: 'dw', role: 'committee', kind: 'person' }, o), /declined/);
});
