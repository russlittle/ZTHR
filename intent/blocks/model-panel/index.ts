/**
 * A panel of model seats from different families wrapped in plain code on both sides, so no single model's read
 * decides anything and nothing a model says is believed unchecked.
 *
 * Before: the input is numbered passages, a rubric (criteria, each with a score range, and a version), the targets an
 * answer may name (outcome ids, course codes) and the kinds a claim may be tagged with. The panel refuses to start
 * with fewer distinct model families than configured. Every seat gets the same prompt, built from the caller's
 * instructions and the input in a stable encoding, and its SHA-256 is recorded.
 *
 * After: each seat's reply is parsed as JSON and validated strictly (no unknown fields), then checked: every claim
 * cites passages that exist, every quoted span occurs in a passage the claim cites, every target is in the allowed
 * set, every criterion is scored once within its range, and the caller's rules hold (for example `creditOnly`, which
 * refuses targets on claims tagged as experience). A reply with any problem is kept, with its problems, and left out
 * of the agreement measure.
 *
 * Agreement: for each criterion, the spread (highest minus lowest) across the valid answers, and the spread of their
 * totals. When valid answers from enough families agree within the thresholds, the result is `agreed` with the
 * median of each criterion. Otherwise the whole panel runs again, up to the configured reruns; if it still disagrees
 * the result is `split`, and if too few valid answers came back it is `incomplete`. Every answer of every round is
 * kept, with its seat, model id and version, family, prompt hash and rubric version.
 *
 * Seats are transports passed in; the panel has no network, clock or randomness of its own.
 *
 * ```mermaid
 * flowchart TD
 *   I[passages, rubric, targets, kinds] --> F{distinct families >= minimum?}
 *   F -- no --> X[PanelRefused]
 *   F -- yes --> P[one prompt, hashed]
 *   P --> S1[seat 1] & S2[seat 2] & S3[seat 3]
 *   S1 & S2 & S3 --> V[parse, strict schema, citations, quotes, targets, ranges, rules]
 *   V --> A{enough valid families, spreads within thresholds?}
 *   A -- yes --> G[agreed: medians]
 *   A -- no, reruns left --> P
 *   A -- no, none left --> SP[split or incomplete: every answer kept]
 * ```
 *
 * ```mermaid
 * erDiagram
 *   RESULT ||--|{ ROUND : "ran"
 *   ROUND ||--|{ SEAT_ANSWER : "holds"
 *   SEAT_ANSWER ||--o| ANSWER : "parsed as"
 *   SEAT_ANSWER ||--o{ PROBLEM : "found"
 *   ANSWER ||--|{ CLAIM : "makes"
 *   CLAIM ||--o{ QUOTE : "quotes"
 *   RESULT { string status }
 *   ROUND { int round string outcome }
 *   SEAT_ANSWER { string seat string model string version string family string promptHash string rubricVersion number at }
 *   CLAIM { string text string kind int_array passages string_array targets }
 *   QUOTE { int passage string text }
 * ```
 */
import { createHash } from 'node:crypto';
import { compile, type SchemaValue } from '../json-schema/index.ts';
import type { Problem } from '../validate/index.ts';

export interface Passage {
  readonly n: number;
  readonly text: string;
}

export interface Criterion {
  readonly id: string;
  readonly min: number;
  readonly max: number;
  readonly label?: string;
}

export interface Rubric {
  readonly id: string;
  readonly version: string;
  readonly criteria: readonly Criterion[];
}

export interface Quote {
  readonly passage: number;
  readonly text: string;
}

export interface Claim {
  readonly text: string;
  readonly kind: string;
  readonly passages: readonly number[];
  readonly quotes?: readonly Quote[];
  readonly targets: readonly string[];
}

export interface Answer {
  readonly claims: readonly Claim[];
  readonly scores: Readonly<Record<string, number>>;
  readonly recommendation?: unknown;
}

export interface PanelInput {
  readonly passages: readonly Passage[];
  readonly rubric: Rubric;
  readonly targets: readonly string[];
}

export interface SeatRequest {
  readonly seat: string;
  readonly model: string;
  readonly version: string;
  readonly prompt: string;
  readonly promptHash: string;
  /** 1 for the first round, 2 for the first rerun, and so on. */
  readonly round: number;
}

/** A seat's transport: sends the prompt to its model and returns the reply, as JSON text or already parsed. */
export type Transport = (r: SeatRequest) => Promise<unknown>;

export interface Seat {
  readonly id: string;
  readonly model: string;
  readonly version: string;
  readonly family: string;
  readonly call: Transport;
}

/** A rule over a parsed answer: the problems it finds, none when the answer holds. */
export type Rule = (a: Answer, input: PanelInput) => readonly Problem[];

export interface Thresholds {
  /** Largest spread allowed on any one criterion, or per criterion id (criteria not listed are not limited). */
  readonly perCriterion?: number | Readonly<Record<string, number>>;
  /** Largest spread allowed on the total of all criteria. */
  readonly overall?: number;
}

export interface PanelOptions {
  readonly seats: readonly Seat[];
  /** The task, in words; the input and the reply format are added after it. */
  readonly instructions: string;
  /** Kinds a claim may be tagged with. */
  readonly kinds: readonly string[];
  /** Fewest distinct model families the panel runs with, and agrees with. Default 3. */
  readonly minFamilies?: number;
  readonly thresholds: Thresholds;
  /** Times the whole panel runs again after a round that did not agree. Default 2. */
  readonly maxReruns?: number;
  readonly rules?: readonly Rule[];
  /** Schema for the answer's `recommendation`; when given, the field is required. */
  readonly recommendation?: SchemaValue;
  readonly now: () => number;
}

export interface SeatAnswer {
  readonly round: number;
  readonly seat: string;
  readonly model: string;
  readonly version: string;
  readonly family: string;
  readonly promptHash: string;
  readonly rubricId: string;
  readonly rubricVersion: string;
  readonly at: number;
  /** The reply as received. */
  readonly raw: unknown;
  /** Present when the reply parsed and passed every check. */
  readonly answer?: Answer;
  readonly problems: readonly Problem[];
}

export interface Agreement {
  readonly perCriterion: Readonly<Record<string, number>>;
  /** Each answer's total over all criteria, in seat order, shown side by side. */
  readonly totals: readonly number[];
  readonly overall: number;
}

export interface Round {
  readonly round: number;
  readonly answers: readonly SeatAnswer[];
  /** Spreads across the valid answers, when there were enough. */
  readonly agreement?: Agreement;
  readonly outcome: 'agreed' | 'disagreed' | 'too-few-valid';
  readonly why?: string;
}

export interface PanelResult {
  readonly status: 'agreed' | 'split' | 'incomplete';
  readonly promptHash: string;
  readonly rubricId: string;
  readonly rubricVersion: string;
  readonly rounds: readonly Round[];
  /** The answers of the last round, valid or not. */
  readonly answers: readonly SeatAnswer[];
  /** The median score per criterion of the agreeing answers. */
  readonly consensus?: Readonly<Record<string, number>>;
}

export class PanelRefused extends Error {
  constructor(why: string) {
    super(`the panel will not run: ${why}`);
    this.name = 'PanelRefused';
  }
}

/** Keys sorted at every level, so the same input always gives the same prompt and hash. */
export const canonical = (v: unknown): string =>
  Array.isArray(v)
    ? `[${v.map(canonical).join(',')}]`
    : v && typeof v === 'object'
      ? `{${Object.keys(v)
          .sort()
          .map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`)
          .join(',')}}`
      : JSON.stringify(v);

export const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');

/** Runs of whitespace as one space, ends trimmed: how quotes and passages are compared. */
export const squash = (s: string): string => s.replace(/\s+/g, ' ').trim();

/** The schema every reply must meet: exactly these fields, nothing else. */
export function answerSchema(kinds: readonly string[], recommendation?: SchemaValue): SchemaValue {
  return {
    type: 'object',
    additionalProperties: false,
    required: recommendation === undefined ? ['claims', 'scores'] : ['claims', 'scores', 'recommendation'],
    properties: {
      claims: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['text', 'kind', 'passages', 'targets'],
          properties: {
            text: { type: 'string', minLength: 1 },
            kind: { enum: [...kinds] },
            passages: { type: 'array', minItems: 1, items: { type: 'integer' } },
            quotes: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['passage', 'text'], properties: { passage: { type: 'integer' }, text: { type: 'string', minLength: 1 } } } },
            targets: { type: 'array', items: { type: 'string' } },
          },
        },
      },
      scores: { type: 'object', additionalProperties: { type: 'number' } },
      ...(recommendation === undefined ? {} : { recommendation }),
    },
  };
}

/** The prompt every seat receives: the instructions, then the input and the reply schema in a stable encoding. */
export function buildPrompt(instructions: string, input: PanelInput, kinds: readonly string[], schema: SchemaValue): string {
  return `${instructions}\n\nINPUT\n${canonical({ passages: input.passages, rubric: input.rubric, targets: input.targets, kinds })}\n\nREPLY WITH JSON ONLY, MATCHING THIS SCHEMA\n${canonical(schema)}`;
}

/** Problems in a parsed, schema-valid answer: citations, quotes, targets and scores. */
export function check(a: Answer, input: PanelInput): Problem[] {
  const out: Problem[] = [];
  const passages = new Map(input.passages.map((p) => [p.n, squash(p.text)]));
  const targets = new Set(input.targets);
  a.claims.forEach((c, i) => {
    const at = `claims[${i}]`;
    for (const n of c.passages) if (!passages.has(n)) out.push({ path: `${at}.passages`, code: 'citation-missing', message: `passage ${n} does not exist` });
    (c.quotes ?? []).forEach((q, j) => {
      const path = `${at}.quotes[${j}]`;
      if (!c.passages.includes(q.passage)) out.push({ path, code: 'quote-uncited', message: `the quote is from passage ${q.passage}, which the claim does not cite` });
      else {
        // A passage that does not exist is already reported as a missing citation.
        const text = passages.get(q.passage);
        const want = squash(q.text);
        if (text !== undefined && !(want && text.includes(want))) out.push({ path, code: 'quote-not-found', message: `the quoted words do not occur in passage ${q.passage}` });
      }
    });
    for (const t of c.targets) if (!targets.has(t)) out.push({ path: `${at}.targets`, code: 'target-unknown', message: `${t} is not one of the allowed targets` });
  });
  const criteria = new Map(input.rubric.criteria.map((c) => [c.id, c]));
  for (const [id, v] of Object.entries(a.scores)) {
    const c = criteria.get(id);
    if (!c) out.push({ path: `scores.${id}`, code: 'score-unknown', message: `${id} is not a criterion of rubric ${input.rubric.id}` });
    else if (v < c.min || v > c.max) out.push({ path: `scores.${id}`, code: 'score-out-of-range', message: `${v} is outside ${c.min} to ${c.max}` });
  }
  for (const id of criteria.keys()) if (!Object.hasOwn(a.scores, id)) out.push({ path: `scores.${id}`, code: 'score-missing', message: `criterion ${id} is not scored` });
  return out;
}

/** A rule: claims of these kinds (for example experience) may not name a target, so they cannot earn credit. */
export function creditOnly(notCreditable: readonly string[]): Rule {
  return (a) =>
    a.claims.flatMap((c, i) => (notCreditable.includes(c.kind) && c.targets.length > 0 ? [{ path: `claims[${i}].targets`, code: 'not-creditable', message: `a claim of kind ${c.kind} is credited toward ${c.targets.join(', ')}` }] : []));
}

/** The middle value, or the mean of the two middle values. */
export function median(xs: readonly number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

const spread = (xs: readonly number[]) => Math.max(...xs) - Math.min(...xs);

/** Spreads per criterion and of the totals across answers. */
export function agreement(answers: readonly Answer[], rubric: Rubric): Agreement {
  const perCriterion: Record<string, number> = {};
  for (const c of rubric.criteria) perCriterion[c.id] = spread(answers.map((a) => a.scores[c.id]!));
  const totals = answers.map((a) => rubric.criteria.reduce((t, c) => t + a.scores[c.id]!, 0));
  return { perCriterion, totals, overall: spread(totals) };
}

/** Why an agreement is outside the thresholds, or null when it is within them. */
export function disagreement(g: Agreement, t: Thresholds): string | null {
  for (const [id, s] of Object.entries(g.perCriterion)) {
    const limit = typeof t.perCriterion === 'number' ? t.perCriterion : t.perCriterion?.[id];
    if (s > (limit ?? Infinity)) return `criterion ${id} is ${s} apart, more than ${limit}`;
  }
  if (g.overall > (t.overall ?? Infinity)) return `the totals are ${g.overall} apart, more than ${t.overall}`;
  return null;
}

const familyOf = (f: string) => f.trim().toLowerCase();

export class Panel {
  private readonly o: PanelOptions;
  private readonly minFamilies: number;
  private readonly validator: ReturnType<typeof compile>;
  private readonly schema: SchemaValue;

  constructor(o: PanelOptions) {
    this.o = o;
    this.minFamilies = o.minFamilies ?? 3;
    const ids = new Set(o.seats.map((s) => s.id));
    if (ids.size !== o.seats.length) throw new PanelRefused('two seats share an id');
    const families = new Set(o.seats.map((s) => familyOf(s.family)));
    if (families.size < this.minFamilies) throw new PanelRefused(`it has ${families.size} distinct model ${families.size === 1 ? 'family' : 'families'} (${[...families].sort().join(', ')}), and needs ${this.minFamilies}`);
    this.schema = answerSchema(o.kinds, o.recommendation);
    this.validator = compile(this.schema);
  }

  private async ask(seat: Seat, prompt: string, promptHash: string, round: number, input: PanelInput): Promise<SeatAnswer> {
    const base = { round, seat: seat.id, model: seat.model, version: seat.version, family: seat.family, promptHash, rubricId: input.rubric.id, rubricVersion: input.rubric.version };
    let raw: unknown;
    try {
      raw = await seat.call({ seat: seat.id, model: seat.model, version: seat.version, prompt, promptHash, round });
    } catch (e) {
      return { ...base, at: this.o.now(), raw: undefined, problems: [{ path: '', code: 'transport', message: e instanceof Error ? e.message : String(e) }] };
    }
    const at = this.o.now();
    let parsed: unknown = raw;
    if (typeof raw === 'string') {
      try {
        parsed = JSON.parse(raw);
      } catch {
        return { ...base, at, raw, problems: [{ path: '', code: 'not-json', message: 'the reply is not JSON' }] };
      }
    }
    const v = this.validator.validate(parsed);
    if (!v.valid) return { ...base, at, raw, problems: v.problems.map((p) => ({ path: p.path, code: 'schema', message: p.message })) };
    const answer = parsed as Answer;
    const problems = [...check(answer, input), ...(this.o.rules ?? []).flatMap((r) => r(answer, input))];
    return problems.length ? { ...base, at, raw, problems } : { ...base, at, raw, answer, problems };
  }

  async run(input: PanelInput): Promise<PanelResult> {
    if (!input.rubric.criteria.length) throw new PanelRefused('the rubric has no criteria');
    const prompt = buildPrompt(this.o.instructions, input, this.o.kinds, this.schema);
    const promptHash = sha256(prompt);
    const rounds: Round[] = [];
    const maxRounds = 1 + (this.o.maxReruns ?? 2);
    for (let round = 1; round <= maxRounds; round++) {
      const answers = await Promise.all(this.o.seats.map((s) => this.ask(s, prompt, promptHash, round, input)));
      const valid = answers.filter((a) => a.answer);
      const families = new Set(valid.map((a) => familyOf(a.family)));
      const head = { promptHash, rubricId: input.rubric.id, rubricVersion: input.rubric.version, answers };
      if (families.size < this.minFamilies) {
        rounds.push({ round, answers, outcome: 'too-few-valid', why: `valid answers came from ${families.size} of the ${this.minFamilies} families needed` });
        continue;
      }
      const g = agreement(
        valid.map((a) => a.answer!),
        input.rubric,
      );
      const why = disagreement(g, this.o.thresholds);
      if (why) {
        rounds.push({ round, answers, agreement: g, outcome: 'disagreed', why });
        continue;
      }
      rounds.push({ round, answers, agreement: g, outcome: 'agreed' });
      const consensus = Object.fromEntries(input.rubric.criteria.map((c) => [c.id, median(valid.map((a) => a.answer!.scores[c.id]!))]));
      return { status: 'agreed', ...head, rounds, consensus };
    }
    const last = rounds.at(-1)!;
    return { status: last.outcome === 'disagreed' ? 'split' : 'incomplete', promptHash, rubricId: input.rubric.id, rubricVersion: input.rubric.version, rounds, answers: last.answers };
  }
}
