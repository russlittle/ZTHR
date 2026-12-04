import assert from 'node:assert/strict';
import { test } from 'node:test';
import { batchApprove, decide, differs, queue, type ReportSummary } from './index.ts';

const rep = (request: string, extra: Partial<ReportSummary> = {}): ReportSummary => ({ request, title: 'T', credits: 4, level: 'introductory', liberalArts: false, placement: 'Concentration', complete: true, ...extra });
const cm = { id: 'dw', role: 'committee' };

test('disagreements first; incomplete reports never reach the queue', () => {
  const q = queue([rep('A', { ai: { credits: 4, level: 'introductory', status: 'agreed' } }), rep('B', { ai: { credits: 4, level: 'introductory', status: 'split' } }), rep('C', { complete: false }), rep('D', { ai: { credits: 1, level: 'introductory', status: 'agreed' } })]);
  assert.deepEqual(q.map((r) => r.request), ['B', 'D', 'A']);
  assert.match(differs(q[1]!)!, /AI says 1/);
});

test('approve, change or decline, with the reason and who; only the committee', () => {
  const at = new Date(0);
  assert.equal(decide(rep('A'), 'change', 'advanced learning shown', cm, at, { level: 'advanced', credits: 3 }).level, 'advanced');
  assert.equal(decide(rep('A'), 'decline', 'experience, not learning', cm, at).credits, 0);
  assert.throws(() => decide(rep('A'), 'approve', '', cm, at), /reason/);
  assert.throws(() => decide(rep('A'), 'approve', 'ok', { id: 'x', role: 'office' }, at), /only the faculty committee/);
  assert.throws(() => decide(rep('A'), 'approve', 'ok', cm, at, { credits: 9 }), /choose change/);
  assert.equal(batchApprove([rep('A'), rep('B')], 'meets outcomes', cm, at).length, 2);
});
