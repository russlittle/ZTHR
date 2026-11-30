import assert from 'node:assert/strict';
import { test } from 'node:test';
import { seed, PEOPLE } from '../custom-assembly-a-fully-working-copy-with-sample/index.ts';
import { disclosures, modelCalls, reprove } from './index.ts';

test('every disclosure and model call is listed; no identity reached a model', async () => {
  const m = new Map<string, string>();
  const cpl = await seed({ getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v) });
  await cpl.viewRecord(PEOPLE.auditor, cpl.db.requests[0]!.id, 'annual review (sample)');
  const d = disclosures(cpl.entries());
  assert.ok(d.some((x) => x.what.startsWith('student identity')));
  assert.ok(d.some((x) => x.why === 'annual review (sample)'));
  const calls = modelCalls(cpl.entries());
  assert.ok(calls.length > 0 && calls.every((c) => c.leakOk && c.identityFieldsSent === 0 && c.seats.length === 3));
  assert.ok(reprove(cpl.db).every((x) => x.ok));
});
