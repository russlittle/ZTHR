import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Audit, check, storageAudit } from './index.ts';

const mem = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
};

test('entries chain in storage; any edit breaks the check at that entry', async () => {
  const s = mem();
  const store = storageAudit(s);
  const audit = new Audit(store, { now: () => new Date(0) });
  await audit.record({ actor: 'student', action: 'essay.submit', target: 'CPL-1', reason: 'submitted' });
  await audit.record({ actor: 'opl', action: 'evaluator.assign', target: 'CPL-1', reason: 'closest subject' });
  assert.deepEqual(await check(audit, store), { ok: true, events: 2 });
  const es = JSON.parse(s.getItem('cpl-audit')!);
  es[0].reason = 'changed afterwards';
  s.setItem('cpl-audit', JSON.stringify(es));
  const r = await check(audit, store);
  assert.equal(r.ok, false);
  assert.equal(r.brokenAt, 1);
});

test('two writers on one store never fork the chain', async () => {
  const s = mem();
  const a = new Audit(storageAudit(s), { now: () => new Date(0) });
  const b = new Audit(storageAudit(s), { now: () => new Date(0) });
  await Promise.all([a.record({ actor: 'x', action: 'a', target: 't' }), b.record({ actor: 'y', action: 'b', target: 't' })]);
  assert.deepEqual(storageAudit(s).all().map((e) => e.n), [1, 2]);
  assert.equal((await check(a, storageAudit(s))).ok, true);
});
