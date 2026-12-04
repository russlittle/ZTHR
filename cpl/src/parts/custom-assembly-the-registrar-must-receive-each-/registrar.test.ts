import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decide } from '../custom-assembly-the-faculty-committee-approves-c/index.ts';
import { award } from '../custom-assembly-only-the-faculty-committee-award/index.ts';
import { bannerRecord, form, markKeyed } from './index.ts';

const d = decide({ request: 'R1', title: 'ISM', credits: 4, level: 'introductory', liberalArts: false, placement: 'Concentration', complete: true }, 'approve', 'ok', { id: 'dw', role: 'committee' }, new Date(0));
const a = award(d, { id: 'dw', role: 'committee', kind: 'person' }, { id: 'A1', term: 'Spring 2027', at: new Date(0) });
const reg = { id: 'rg', role: 'registrar' };

test('the form has every field the registrar keys in, the key, the signatures and the transfer notice', () => {
  const f = form(a, 'A00123456', 'Maria Ortiz (sample)');
  for (const label of ['Student ID', 'Title', 'Credits', 'Level', 'Liberal arts and sciences', 'General education category', 'Degree placement', 'Term', 'Source code', 'Method code', 'Confirmation key']) assert.ok(f.fields.some((x) => x.label === label), label);
  assert.equal(f.signatures.length, 2);
  assert.match(f.notice!, /may not transfer/);
  assert.equal(bannerRecord(a, 'A00123456').key, 'cpl-award-A1');
  assert.equal((bannerRecord(a, 'A00123456').body['credit'] as { amount: number }).amount, 4);
});

test('keyed once, by the registrar, only for an award', () => {
  const k = markKeyed(a, undefined, reg, new Date(0));
  assert.throws(() => markKeyed(a, k, reg, new Date(0)), /recorded once/);
  assert.throws(() => markKeyed(undefined, undefined, reg, new Date(0)), /has not awarded/);
  assert.throws(() => markKeyed(a, undefined, { id: 'x', role: 'office' }, new Date(0)), /only the registrar/);
});
