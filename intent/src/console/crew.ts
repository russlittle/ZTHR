/**
 * The night shift's crew: the stations it works and the kinds of task it takes. Which model takes a task is not
 * decided here: it is the router block (blocks/router), over the dated price table the crew itself routes by
 * (factory/prices.json), so the console shows the rule that runs. Prices are a dated reading of a list, not a fact
 * about the world: the table says when and where each was read.
 */
import table from '../../factory/prices.json' with { type: 'json' };
import { cost, LEVELS, models, POLICY, Router, type Level, type Model, type PriceTable, type Result, type Standing } from '../../blocks/router/index.ts';

export type { Model, PriceTable, Standing };
export type Tier = Level;
export const TIERS: readonly Tier[] = LEVELS;

export type Station = 'gauges' | 'wear' | 'restore' | 'scrap' | 'suspicion';

/** The stations of the night shift: each repairs one kind of thing the day shift and metrology tag. */
export const STATIONS: readonly { key: Station; label: string; checks: string; tags: string }[] = [
  { key: 'gauges', label: 'Gauge repair', checks: 'Work orders from metrology’s calibration: a surviving mutant is a planted defect a test failed to reject; add the test, fix the defect it finds, or remove code that does nothing', tags: 'metrology’s calibration runs' },
  { key: 'wear', label: 'Wear checks', checks: 'Fuzzing, dependency advisories, and certificates, keys and tokens nearing expiry', tags: 'fuzz runs, advisories, expiry dates' },
  { key: 'restore', label: 'Restore drills', checks: 'Every backup proved by restoring it and reading it back', tags: 'backup schedules' },
  { key: 'scrap', label: 'Scrap review', checks: 'Problem reports turned into failing tests', tags: 'user reports and incidents' },
  { key: 'suspicion', label: 'Open suspicions', checks: 'Doubts a reviewer recorded without blocking: confirmed by a test, or dismissed with reasons another family accepts', tags: 'reviews and gates' },
];

export type TaskKind = 'fix-bug' | 'kill-mutant' | 'simplify' | 'patch-dependency' | 'renew' | 'restore-drill' | 'reproduce' | 'investigate' | 'check' | 'rule';

export interface KindSpec {
  readonly key: TaskKind;
  readonly station: readonly Station[];
  readonly does: string;
  /** What must be true before the change is accepted, on top of the gates every change passes. */
  readonly accepted: string;
  /** The lowest tier that may take it. */
  readonly from: Tier;
  /** Tokens a typical task of this kind reads and writes, for the budget's estimate before it starts. */
  readonly tokens: { readonly in: number; readonly out: number };
}

/** Task kinds, in the order a round takes them. Mutation work goes fix-bug, then kill-mutant, then simplify. */
export const KINDS: readonly KindSpec[] = [
  { key: 'fix-bug', station: ['gauges', 'wear', 'scrap'], does: 'A test that fails on the real code has found a real defect: fix the code, with the test attached', accepted: 'the attached test failed before the fix and passes after it', from: 'worker', tokens: { in: 40_000, out: 6_000 } },
  { key: 'kill-mutant', station: ['gauges'], does: 'A mutant survived: add the test that should have rejected it', accepted: 'the new test fails on the mutant and passes on the real code', from: 'worker', tokens: { in: 24_000, out: 4_000 } },
  { key: 'simplify', station: ['gauges'], does: 'An equivalent mutant points at code that does nothing: remove or tighten it', accepted: 'every test still passes, and a judge from another family agrees the mutant was equivalent', from: 'worker', tokens: { in: 24_000, out: 3_000 } },
  { key: 'patch-dependency', station: ['wear'], does: 'An advisory names a dependency in use: move to a fixed version', accepted: 'every test passes on the new version, and the advisory no longer matches', from: 'worker', tokens: { in: 20_000, out: 2_000 } },
  { key: 'renew', station: ['wear'], does: 'A certificate, key or token nears expiry: prepare its renewal', accepted: 'the renewal is proposed with its new expiry; any person-only act waits for a person', from: 'escalation', tokens: { in: 12_000, out: 2_000 } },
  { key: 'restore-drill', station: ['restore'], does: 'Restore a backup into a scratch place and read it back', accepted: 'the restored copy matches its recorded checksums and opens', from: 'worker', tokens: { in: 10_000, out: 1_500 } },
  { key: 'reproduce', station: ['scrap'], does: 'Turn a problem report into a test that fails for the reason reported', accepted: 'the test fails on the code the person used, for the reason they gave', from: 'worker', tokens: { in: 30_000, out: 4_000 } },
  { key: 'investigate', station: ['suspicion'], does: 'Settle a reviewer’s open suspicion: a failing test that confirms it, or reasons it is unfounded', accepted: 'a confirming test, or a dismissal another family agrees with', from: 'escalation', tokens: { in: 40_000, out: 4_000 } },
  { key: 'check', station: ['gauges', 'wear', 'restore', 'scrap', 'suspicion'], does: 'The independent check on every fix: the failing test came first, the fix makes it pass, nothing was weakened', accepted: 'the checker is of another family than the fixer, and finds nothing', from: 'worker', tokens: { in: 30_000, out: 1_500 } },
  { key: 'rule', station: ['gauges', 'suspicion'], does: 'Judge a claim another model made: that a mutant is equivalent, or that a suspicion is unfounded', accepted: 'recorded with its reasoning; counts only when the judge is of another family than the claimant', from: 'judgment', tokens: { in: 16_000, out: 2_000 } },
];

/** The price table the crew routes by: the same file tools/crew reads. */
export const PRICES = table as unknown as PriceTable;

/** A crew model as the console shows it: the router's model, by its key, at its lowest tier. */
export interface CrewModel extends Model {
  readonly key: string;
  readonly name: string;
  readonly tier: Tier;
}

/** The crew's models, each joined to its price. */
export const MODELS: readonly CrewModel[] = models(PRICES).map((m) => ({ ...m, key: m.id, name: m.id, tier: m.levels[0]! }));

export const kind = (k: TaskKind) => KINDS.find((x) => x.key === k)!;
export const model = (key: string): CrewModel | undefined => MODELS.find((m) => m.key === key);

/** Dollars for one request on a model, by the router's own cost: the long-context tier and regional premium applied. */
export const usd = (m: Model, tokens: { in: number; out: number }): number => cost(m, { inputTokens: tokens.in, outputTokens: tokens.out }, { regionalMultiplier: PRICES.regionalMultiplier });

/** How one model has done at one kind of task: every attempt counted, accepted only when every gate passed. */
export interface Perf {
  readonly model: string;
  readonly kind: TaskKind;
  readonly attempts: number;
  readonly accepted: number;
  readonly usd: number;
}

/**
 * The bar. A model is proven for a kind when the router trusts it (the Wilson lower bound of its pass rate clears
 * the router's bar after enough attempts). It is below the bar when the router rules it out, or when after as many
 * attempts fewer than four in five were accepted: a fix the gates reject most of the time is not worth a trial.
 */
export const BAR = { attempts: POLICY.minAttempts, rate: 0.8, lower: POLICY.bar } as const;

export type CrewStanding = 'proven' | 'on trial' | 'below the bar';

/** Perf rows as the router's results: one scored result per attempt, the accepted ones passing. */
export const results = (perf: readonly Perf[]): Result[] =>
  perf.flatMap((p) => Array.from({ length: p.attempts }, (_, i): Result => ({ at: '', model: p.model, kind: p.kind, pass: i < p.accepted, inputTokens: 0, outputTokens: 0, costUsd: i ? 0 : p.usd })));

/** The router over the perf rows. Exploration is off: the console says what the router would choose, not a draw. */
const routerOf = (perf: readonly Perf[]) => new Router(PRICES, results(perf), { now: new Date(), random: () => 1 });

const WORDS: Record<Standing, CrewStanding> = { trusted: 'proven', exploring: 'on trial', 'ruled-out': 'below the bar' };

/** A model's standing for a kind: the router's, and below the bar on the rate as well. */
export function standing(perf: readonly Perf[], key: string, k: TaskKind): CrewStanding {
  const m = model(key);
  const r = perf.find((p) => p.model === key && p.kind === k);
  if (r && r.attempts >= BAR.attempts && r.accepted / r.attempts < BAR.rate) return 'below the bar';
  return m ? WORDS[routerOf(perf).standing(m, k).standing] : 'on trial';
}

export interface RouteAsk {
  readonly kind: TaskKind;
  readonly perf?: readonly Perf[];
  /** Models already tried on this task and failed: the next try goes a tier above the highest of them. */
  readonly failed?: readonly string[];
  /** Families that may not take it: the author's, for a check. */
  readonly notFamilies?: readonly string[];
  readonly spentToday?: number;
  readonly dailyUSD?: number;
}

export type Route =
  | { readonly to: 'model'; readonly model: CrewModel; readonly standing: Exclude<CrewStanding, 'below the bar'>; readonly estimate: number; readonly why: string }
  | { readonly to: 'held'; readonly why: string }
  | { readonly to: 'person'; readonly why: string };

const estimateOf = (k: KindSpec) => ({ inputTokens: k.tokens.in, outputTokens: k.tokens.out });
const WHY = { trusted: 'the cheapest proven for this kind', explore: 'a cheaper model being tried', 'not-yet-proven': 'no model is proven for this kind at this tier yet; the cheapest is on trial' } as const;

/**
 * The cheapest model allowed to take the task that is proven good enough for it, chosen by the router block at the
 * task's tier: the kind's lowest tier, or one above the highest tier a model that failed it sits at. Failing any
 * proven, the cheapest on trial, so the table fills. Models below the bar, and those that failed it, are passed over.
 * Past the top tier, or with no model of an allowed family left, it goes to a person. A task the day's budget cannot
 * cover waits for the next shift: nothing is skipped.
 */
export function route(ask: RouteAsk): Route {
  const k = kind(ask.kind);
  const perf = ask.perf ?? [];
  const r = routerOf(perf);
  const failed = (ask.failed ?? []).map(model).filter((m): m is CrewModel => !!m);
  const after = r.levelAfter(ask.failed ?? []);
  if (!after) return { to: 'person', why: `tried at every tier up to ${TIERS.at(-1)} and not accepted` };
  const floor = Math.max(TIERS.indexOf(k.from), TIERS.indexOf(after));
  const avoid = [...failed.map((m) => m.key), ...MODELS.filter((m) => standing(perf, m.key, k.key) === 'below the bar').map((m) => m.key)];
  const left = ask.dailyUSD === undefined ? Number.POSITIVE_INFINITY : ask.dailyUSD - (ask.spentToday ?? 0);
  const at = (level: Tier) => r.choose(k.key, estimateOf(k), left, { level, avoid, ...(ask.notFamilies ? { excludeFamilies: ask.notFamilies } : {}) });
  const c = at(TIERS[floor]!);
  if (!c.stop && avoid.includes(c.model.id)) return { to: 'person', why: `no model left at the ${TIERS[floor]} tier or above that has not failed it or fallen below the bar` };
  if (!c.stop) return { to: 'model', model: model(c.model.id)!, standing: c.standing === 'trusted' ? 'proven' : 'on trial', estimate: c.estCostUsd, why: WHY[c.why] };
  if (c.reason === 'budget') return { to: 'held', why: `the day's budget of $${(ask.dailyUSD ?? 0).toFixed(2)} cannot cover it; it waits for the next shift` };
  return { to: 'person', why: c.detail };
}

/** The independent check on a fix: a model of another family than the one that made it. */
export const checker = (fixer: string, perf: readonly Perf[] = []): Route => route({ kind: 'check', perf, notFamilies: [model(fixer)?.family ?? ''] });

/** The judge of an equivalence or a dismissal, as the router judges for the crew: the judgment tier when its family differs, otherwise the highest tier of another family. */
export function judge(claimant: string, perf: readonly Perf[] = []): Route {
  const c = routerOf(perf).chooseJudge(model(claimant)?.family ?? 'unknown', estimateOf(kind('rule')), Number.POSITIVE_INFINITY, 'rule');
  if (c.stop) return { to: 'person', why: c.detail };
  return { to: 'model', model: model(c.model.id)!, standing: c.standing === 'trusted' ? 'proven' : 'on trial', estimate: c.estCostUsd, why: 'the judgment tier, of another family' };
}
