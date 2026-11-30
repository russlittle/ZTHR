import assert from 'node:assert/strict';
import { test } from 'node:test';
import { seed } from '../custom-assembly-a-fully-working-copy-with-sample/index.ts';
import { allReports, awardRates, csv, inventory } from './index.ts';

const mem = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
};

test('every standard report has a header and exports as CSV; small groups are hidden', async () => {
  const cpl = await seed(mem());
  const now = new Date(Date.UTC(2026, 11, 1));
  const rs = allReports(cpl.db, now);
  assert.deepEqual(rs.map((r) => r.id), ['stages', 'load', 'awards', 'agreement', 'sends', 'inventory', 'usage']);
  for (const r of rs) assert.ok(csv(r).split('\n').length >= 2, r.id);
  const a = awardRates(cpl.db, 10);
  assert.ok(!a.rows.some((row) => row[0] === 'Student group' && Number(row[2]) < 10));
  const inv = inventory(cpl.db, 2026);
  assert.equal(inv.rows.at(-1)![3], cpl.db.requests.filter((r) => r.award).length);
  assert.match(inv.note!, /15 January 2027/);
});
