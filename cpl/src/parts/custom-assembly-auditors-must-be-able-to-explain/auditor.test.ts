import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Audit, storageAudit } from '../custom-assembly-the-audit-log-cannot-be-edited-o/index.ts';
import { explain, history, search } from './index.ts';

test('search by any words; history and explanation from the log, in order, in plain words', async () => {
  const m = new Map<string, string>();
  const store = storageAudit({ getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v) });
  const audit = new Audit(store, { now: () => new Date(0) });
  await audit.record({ actor: 'opl', action: 'evaluator.assign', target: 'CPL-1', reason: 'closest subject' });
  await audit.record({ actor: 'opl', action: 'evaluator.assign', target: 'CPL-2' });
  await audit.record({ actor: 'dw', action: 'committee.decide', target: 'CPL-1', reason: 'four of five outcomes' });
  assert.deepEqual(history(store.all(), 'CPL-1').map((e) => e.n), [1, 3]);
  assert.deepEqual(explain(store.all(), 'CPL-1').map((s) => s.what), ['Evaluator assigned', 'Committee decided']);
  const items = [{ id: 'CPL-1', title: 'Information Systems', status: 'awarded', program: 'BME' }, { id: 'CPL-2', title: 'Fundraising', status: 'with the committee', program: 'BME' }];
  assert.deepEqual(search(items, 'systems awarded').map((r) => r.id), ['CPL-1']);
  assert.equal(search(items, '').length, 2);
});
