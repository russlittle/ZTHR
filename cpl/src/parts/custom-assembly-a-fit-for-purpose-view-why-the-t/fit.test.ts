import assert from 'node:assert/strict';
import { test } from 'node:test';
import { seed } from '../custom-assembly-a-fully-working-copy-with-sample/index.ts';
import { measures, why } from './index.ts';

test('says plainly when there is no research, and measures itself', async () => {
  assert.equal(why(null).researched, false);
  assert.match(why(null).items[0]!.claim, /Not yet researched/);
  assert.equal(why({ findings: [{ claim: 'x', source: 'y' }] }).researched, true);
  const m = new Map<string, string>();
  const cpl = await seed({ getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v) });
  const ms = measures(cpl.db);
  assert.equal(ms.length, 6);
  assert.match(ms[0]!.value, /median \d+ days/);
});
