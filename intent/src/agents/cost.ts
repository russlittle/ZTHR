/**
 * What the factory spends, and where it stops. The work is judged by the fixture (checks, gauges, ratchets, walks),
 * not by the model, so each seat runs the cheapest model that can do its job, and every token is metered against a
 * ceiling the person sets. When the ceiling is reached the agenda pauses: nothing is skipped, it waits.
 *
 *   agents/acts.jsonl    the person's signed ceiling: dollars a day, and dollars a case. Raised only by a person.
 *   agents/budget.json   a lower ceiling anyone may set; it never raises the signed one
 *   agents/spend.jsonl   every model call the driver made: seat, model, tokens, dollars
 *
 * A call is priced by the llm-provider block (costOf) and spending is metered by the costmeter block: the plan's
 * prices, recorded with each charge, are its rate card (input, cached input and output tokens), every spend line is a use
 * attributed to the seat and the case, and the person's ceilings are its hard budgets. What is left here is the
 * factory's own rule: which ceiling holds (a person's signed act, lowered by anyone, never raised).
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import plan from '../../catalog/models.json' with { type: 'json' };
import { Meter, type Budget as MeterBudget, type Rate, type Use } from '../../blocks/costmeter/index.ts';
import { costOf, type ModelInfo } from '../../blocks/llm-provider/index.ts';
import type { Role } from './duties.ts';
import { append, readLines, validActs, type Ledger } from './ledger.ts';

export interface ModelSpec {
  readonly provider: 'vertex' | 'ollama';
  readonly model: string;
  readonly region?: string;
  readonly family: string;
  readonly price: { readonly in: number; readonly cachedIn: number; readonly cacheWriteIn?: number; readonly out: number };
  readonly for: string;
}

export interface Plan {
  readonly checked: string;
  readonly models: Readonly<Record<string, ModelSpec>>;
  readonly seats: Readonly<Record<Role, readonly string[]>>;
  readonly limits: { readonly maxOutputTokens: Readonly<Partial<Record<Role, number>>>; readonly maxTurns: number };
}

export const PLAN = plan as unknown as Plan;

/** The models a seat may use, cheapest that fits first, leaving out any family the API would refuse. */
export function seatModels(role: Role, notFamilies: readonly string[] = [], p: Plan = PLAN): { key: string; spec: ModelSpec }[] {
  return (p.seats[role] ?? []).map((key) => ({ key, spec: p.models[key]! })).filter((m) => m.spec && !notFamilies.includes(m.spec.family));
}

export interface Usage {
  readonly in: number;
  readonly cachedIn?: number;
  readonly cacheWrite?: number;
  readonly out: number;
}

/** A model's prices as llm-provider prices a call: cached input as a multiple of the input price. */
export const modelInfo = (key: string, m: ModelSpec): ModelInfo => ({ id: key, inputPerMTok: m.price.in, outputPerMTok: m.price.out, cacheReadMultiple: m.price.in ? m.price.cachedIn / m.price.in : 0, cacheWriteMultiple: m.price.in ? (m.price.cacheWriteIn ?? m.price.in) / m.price.in : 0 });

/** Dollars for one call: llm-provider's cost, with the cached part of the input at the cached rate. */
export const dollars = (m: ModelSpec, u: Usage): number => costOf(modelInfo(m.model, m), { inputTokens: u.in - (u.cachedIn ?? 0) - (u.cacheWrite ?? 0), outputTokens: u.out, cacheReadTokens: u.cachedIn ?? 0, cacheWriteTokens: u.cacheWrite ?? 0 });

/** The meter for one part of a charge at the prices it was made at. */
const meterOf = (r: Spend & { price: ModelSpec['price'] }, part: 'input' | 'cached' | 'cacheWrite' | 'output') => `${r.model}@${r.price.in}/${r.price.cachedIn}/${r.price.cacheWriteIn ?? r.price.in}/${r.price.out}.${part}`;

/**
 * The meter's rate card for these spend lines: each line is priced at the prices recorded with it, never at today's,
 * so a price change does not re-price spending already done. A line written before prices were recorded with it is
 * metered at the dollars it recorded.
 */
export const rates = (rows: readonly Spend[]): Rate[] => [
  { meter: 'recorded', unit: 'USD', microCentsPerUnit: 1e8 },
  ...rows.flatMap((r) =>
    r.price
      ? [
          { meter: meterOf({ ...r, price: r.price }, 'input'), unit: 'token', microCentsPerUnit: r.price.in * 100 },
          { meter: meterOf({ ...r, price: r.price }, 'cached'), unit: 'token', microCentsPerUnit: r.price.cachedIn * 100 },
          { meter: meterOf({ ...r, price: r.price }, 'cacheWrite'), unit: 'token', microCentsPerUnit: (r.price.cacheWriteIn ?? r.price.in) * 100 },
          { meter: meterOf({ ...r, price: r.price }, 'output'), unit: 'token', microCentsPerUnit: r.price.out * 100 },
        ]
      : [],
  ),
];

/** A spend line as the meter's uses: attributed to the seat, and to the case when there is one. */
const uses = (r: Spend): Use[] => {
  const base = { feature: r.role, tenant: r.case ?? '', at: r.at };
  if (!r.price) return [{ ...base, meter: 'recorded', units: r.usd }];
  const priced = { ...r, price: r.price };
  const cw = r.cacheWrite ?? 0;
  return [
    { ...base, meter: meterOf(priced, 'input'), units: r.in - r.cachedIn - cw },
    { ...base, meter: meterOf(priced, 'cached'), units: r.cachedIn },
    ...(cw ? [{ ...base, meter: meterOf(priced, 'cacheWrite'), units: cw }] : []),
    { ...base, meter: meterOf(priced, 'output'), units: r.out },
  ];
};

/** A meter over spend lines, with the given budgets. */
function meterOver(rows: readonly Spend[], budgets: readonly MeterBudget[]): Meter {
  const m = new Meter(rates(rows), budgets);
  for (const r of rows) for (const u of uses(r)) m.record(u);
  return m;
}

/** Dollars a meter recorded, over every month it saw, for a scope. */
const spentUsd = (m: Meter, rows: readonly Spend[], scope: { tenant?: string } = {}): number => [...new Set(rows.map((r) => r.at.slice(0, 7)))].reduce((a, month) => a + m.spent(month, scope), 0) / 100;

export interface Spend {
  readonly at: string;
  readonly role: Role;
  readonly model: string;
  readonly in: number;
  readonly cachedIn: number;
  readonly cacheWrite?: number;
  readonly out: number;
  readonly usd: number;
  /** The prices the call was charged at, per million tokens, as the plan gave them when it was made. */
  readonly price?: ModelSpec['price'];
  readonly case?: string;
}

export function meter(l: Ledger, role: Role, key: string, u: Usage, kase?: string, p: Plan = PLAN): Spend {
  const m = p.models[key]!;
  const cw = u.cacheWrite ?? 0;
  const row: Spend = { at: l.now(), role, model: key, in: u.in, cachedIn: u.cachedIn ?? 0, ...(cw ? { cacheWrite: cw } : {}), out: u.out, usd: Number(dollars(m, u).toFixed(6)), price: { ...m.price }, ...(kase ? { case: kase } : {}) };
  append(l, 'spend.jsonl', row);
  return row;
}

export interface Budget {
  readonly dailyUSD: number;
  readonly caseUSD: number;
}

/** Without a ceiling set by a person, the factory spends a dollar a day: enough to prove the loop, not to hurt. */
export const DEFAULT_BUDGET: Budget = { dailyUSD: 1, caseUSD: 0.25 };

/**
 * The ceiling: the last one a person signed (agents/acts.jsonl), or the default. A lower ceiling is always safe, so
 * agents/budget.json, written by anyone, can only lower it; raising it is a person's signed act.
 */
export function budget(l: Ledger): Budget {
  const a = validActs(l, 'budget').at(-1);
  const signed: Budget = a ? { dailyUSD: Number(a.fields['dailyUSD']), caseUSD: Number(a.fields['caseUSD']) } : DEFAULT_BUDGET;
  const p = join(l.dir, 'budget.json');
  if (!existsSync(p)) return signed;
  const local = JSON.parse(readFileSync(p, 'utf8')) as Partial<Budget>;
  const lower = (x: unknown, y: number) => (typeof x === 'number' && x >= 0 ? Math.min(x, y) : y);
  return { dailyUSD: lower(local.dailyUSD, signed.dailyUSD), caseUSD: lower(local.caseUSD, signed.caseUSD) };
}

/**
 * Where spending stands: the costmeter over today's spend lines, with the daily ceiling as a hard budget for
 * everything; and over the case's lines, summed across every month the case ran. The meter's budgets are monthly, so
 * the day is metered on its own, and a case, which can run past the end of a month, is compared with its ceiling
 * here. Paused once the day's budget stops spending; a case over its ceiling goes to a person.
 */
export function budgetState(l: Ledger, kase?: string) {
  const b = budget(l);
  const today = l.now().slice(0, 10);
  const rows = readLines<Spend>(l, 'spend.jsonl');
  const todays = rows.filter((r) => r.at.startsWith(today));
  const day = meterOver(todays, [{ name: 'daily', cents: b.dailyUSD * 100, hard: true }]);
  const caseRows = kase ? rows.filter((r) => r.case === kase) : [];
  const spentToday = spentUsd(day, todays);
  const spentCase = kase ? spentUsd(meterOver(caseRows, []), caseRows, { tenant: kase }) : 0;
  return {
    ceiling: b,
    spentToday: Number(spentToday.toFixed(4)),
    spentCase: Number(spentCase.toFixed(4)),
    paused: !day.allowed('any seat', '', today.slice(0, 7)),
    caseOver: kase ? spentCase >= b.caseUSD : false,
  };
}
