import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PEOPLE, Refused, seed } from './index.ts';

const mem = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
};

test('the sample copy walks requests to every stage through the real steps, and the log is unbroken', async () => {
  const cpl = await seed(mem());
  const by = (s: string) => cpl.db.requests.filter((r) => r.status === s).length;
  for (const s of ['draft', 'with the mentor', 'with the Office of Prior Learning', 'with an evaluator', 'with the committee', 'awarded', 'declined']) assert.ok(by(s) > 0, s);
  assert.equal((await cpl.checkLog()).ok, true);
  const awarded = cpl.db.requests.filter((r) => r.award);
  assert.ok(awarded.every((r) => r.decision?.byRole === 'committee'));
  assert.ok(cpl.db.requests.some((r) => r.ai?.status === 'agreed'));
  assert.ok(cpl.db.requests.filter((r) => r.counterfactual).every((r) => r.counterfactual!.steady));
});

test('the guards hold: no identity before the blind score, no award without the committee, no one else\'s request', async () => {
  const cpl = await seed(mem(), undefined, 1);
  const r = cpl.db.requests[0]!;
  assert.equal(r.status, 'with an evaluator');
  await assert.rejects(cpl.interview(PEOPLE.evaluator, r.id), /blind score first/);
  await assert.rejects(cpl.blindView({ role: 'evaluator', id: 'ev-grant', name: 'x' }, r.id), /not assigned/);
  await assert.rejects(cpl.tryAward({ ...PEOPLE.committee, kind: 'ai' }, r.id), /no award without a person/);
  await assert.rejects(cpl.markKeyed(PEOPLE.registrar, r.id), /has not awarded/);
  await assert.rejects(cpl.decide(PEOPLE.opl, r.id, 'approve', 'x'), Refused);
  assert.ok(cpl.entries().filter((e) => e.action === 'refused').length >= 5, 'every refusal is recorded');
});
