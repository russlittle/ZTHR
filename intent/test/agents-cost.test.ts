/**
 * Spending is metered by the costmeter block and priced by llm-provider: a line is never dropped because its model
 * left the plan, a case is summed across months, and the day's ceiling stops spending.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { costOf } from '../blocks/llm-provider/index.ts';
import { budgetState, dollars, meter, PLAN } from '../src/agents/cost.ts';
import { ledgerOf } from '../src/agents/ledger.ts';

const at = (iso: string) => () => iso;

test('a call is priced by llm-provider, the cached input at the cached rate', () => {
  const flash = PLAN.models['deepseek-flash']!;
  assert.equal(dollars(flash, { in: 1_000_000, cachedIn: 900_000, out: 10_000 }), costOf({ id: 'f', inputPerMTok: 0.3, outputPerMTok: 1.2, cacheReadMultiple: 0.1 }, { inputTokens: 100_000, cacheReadTokens: 900_000, outputTokens: 10_000 }));
  assert.equal(dollars(PLAN.models['ollama-llama']!, { in: 5_000, out: 5_000 }), 0, 'a local model costs nothing, and a zero price is not divided by');
});

test('a spend line for a model the plan no longer prices still counts, at the dollars it recorded', () => {
  const l = ledgerOf(mkdtempSync(join(tmpdir(), 'zthr-cost-')), at('2026-11-30T10:00:00.000Z'), undefined);
  assert.equal(budgetState(l).paused, false);
  writeFileSync(join(l.dir, 'spend.jsonl'), `${JSON.stringify({ at: '2026-11-30T09:00:00.000Z', role: 'reviewer', model: 'a-retired-model', in: 1, cachedIn: 0, out: 1, usd: 1.25 })}\n`);
  const s = budgetState(l);
  assert.equal(s.spentToday, 1.25);
  assert.equal(s.paused, true, 'the default ceiling is a dollar a day');
});

test('only today counts against the day; a case counts across days and months', () => {
  const l = ledgerOf(mkdtempSync(join(tmpdir(), 'zthr-cost-')), at('2026-12-01T00:30:00.000Z'), undefined);
  const rows = [
    { at: '2026-11-30T23:50:00.000Z', role: 'builder', model: 'deepseek-flash', in: 100_000, cachedIn: 0, out: 50_000, usd: 0.09, case: 'k-1' },
    { at: '2026-12-01T00:10:00.000Z', role: 'builder', model: 'deepseek-flash', in: 100_000, cachedIn: 0, out: 50_000, usd: 0.09, case: 'k-1' },
  ];
  writeFileSync(join(l.dir, 'spend.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  const s = budgetState(l, 'k-1');
  assert.equal(s.spentToday, 0.09);
  assert.equal(s.spentCase, 0.18);
  assert.equal(s.caseOver, false, 'under the default $0.25 a case');
  meter(l, 'builder', 'deepseek-flash', { in: 100_000, out: 50_000 }, 'k-1');
  assert.equal(budgetState(l, 'k-1').caseOver, true);
  assert.equal(budgetState(l, 'k-2').spentCase, 0, 'another case has spent nothing');
});

test('each charge carries the prices it was made at, and is metered at them: cached input at the cached rate, past spend never re-priced', () => {
  const l = ledgerOf(mkdtempSync(join(tmpdir(), 'zthr-cost-')), at('2026-11-30T10:00:00.000Z'), undefined);
  const row = meter(l, 'reviewer', 'hydrogen', { in: 1_000_000, cachedIn: 1_000_000, out: 0 });
  assert.deepEqual(row.price, PLAN.models['hydrogen']!.price, 'the plan’s prices at the time, kept with the charge');
  assert.equal(budgetState(l).spentToday, 0.075, 'a million cached tokens at the cached rate of $0.075');
  const old = { at: '2026-11-30T09:00:00.000Z', role: 'builder', model: 'deepseek-flash', in: 1_000_000, cachedIn: 0, out: 0, usd: 1, price: { in: 1, cachedIn: 0.1, out: 2 } };
  writeFileSync(join(l.dir, 'spend.jsonl'), `${JSON.stringify(old)}\n`);
  assert.equal(budgetState(l).spentToday, 1, 'charged at $1 a million then; today’s $0.30 does not change what was spent');
});

test('dollars prices cacheWrite tokens at cacheWriteIn when present', () => {
  const m = { provider: 'vertex' as const, model: 'test-model', family: 'test', for: 'test', price: { in: 4.0, cachedIn: 0.4, cacheWriteIn: 5.0, out: 20.0 } };
  const usd = dollars(m as Parameters<typeof dollars>[0], { in: 1_000_000, cachedIn: 200_000, cacheWrite: 100_000, out: 0 } as Parameters<typeof dollars>[1]);
  // non-cached: 700k @ 4.0 = 2.80; cacheRead: 200k @ 0.4 = 0.08; cacheWrite: 100k @ 5.0 = 0.50 -> 3.38
  assert.ok(Math.abs(usd - 3.38) < 1e-6, `expected 3.38, got ${usd}`);
});
