/**
 * The AI review: a panel of three seats from three model families (the model-panel block), each reading only the
 * numbered, de-identified passages, the rubric and the outcome ids, and replying with claims that cite passages,
 * a score per criterion and a recommendation. Plain code checks every reply (citations and quotes real, outcomes
 * real, scores in range, experience never credited). All three scores are shown side by side; when they are further
 * apart than the thresholds the panel reruns, and if they still disagree the result says split, plainly.
 *
 * The seats here are SAMPLE SEATS: deterministic stand-ins that read the prompt the way a model would and answer
 * by keyword rules, so the UAT runs with no network. Real seats are configured (provider, model, version) and are
 * passed in the same way.
 */
import { creditOnly, Panel, type PanelResult, type Seat, type SeatRequest } from '../../../../intent/blocks/model-panel/index.ts';
import type { CurricularMap, Rubric } from '../custom-assembly-the-curricular-map-is-the-source/index.ts';
import { allCourses } from '../custom-assembly-the-curricular-map-is-the-source/index.ts';
import { tag } from '../custom-assembly-the-essay-is-shown-decomposed-pa/index.ts';
import { shows } from '../custom-assembly-a-mapping-layer-lines-up-the-lea/index.ts';

export type { PanelResult };

export const KINDS = ['learning', 'experience'] as const;

export const INSTRUCTIONS =
  'You are one reviewer on a panel. Decompose the numbered passages into skills, abilities, knowledge and experiences. For each piece of learning name the outcome ids it meets and cite the passages, quoting their exact words. Experience is context and names no outcome. Score each rubric criterion 0 (not shown) to 3 (advanced). Recommend credits, level and liberal arts status.';

export const RECOMMENDATION = {
  type: 'object',
  additionalProperties: false,
  required: ['credits', 'level', 'liberalArts'],
  properties: { credits: { type: 'number', minimum: 0 }, level: { enum: ['introductory', 'advanced'] }, liberalArts: { type: 'boolean' } },
} as const;

export interface SeatProfile {
  readonly id: string;
  readonly model: string;
  readonly family: string;
  /** How the sample seat reads passages that are both learning and experience. */
  readonly mixed: 'credit' | 'discount' | 'ignore';
  /** Fewest passages for a criterion to be "shown" (2). */
  readonly shownAt: number;
  readonly costPer1k: number;
}

export const SAMPLE_SEATS: readonly SeatProfile[] = [
  { id: 'review-1', model: 'gemini-flash-lite (sample seat)', family: 'google', mixed: 'discount', shownAt: 1, costPer1k: 0.0004 },
  { id: 'review-2', model: 'claude-haiku (sample seat)', family: 'anthropic', mixed: 'discount', shownAt: 1, costPer1k: 0.001 },
  { id: 'review-3', model: 'llama-4 (sample seat)', family: 'meta', mixed: 'credit', shownAt: 1, costPer1k: 0.0003 },
];

export const SAMPLE_NOTE = 'Sample seats: deterministic stand-ins so the UAT runs offline. Real seats are configured.';

/** What a seat was sent: read back from the prompt, which is all a seat ever receives. */
export function readPrompt(prompt: string): { passages: { n: number; text: string }[]; rubric: Rubric; targets: string[] } {
  const start = prompt.indexOf('\nINPUT\n');
  const end = prompt.indexOf('\n\nREPLY WITH JSON ONLY');
  return JSON.parse(prompt.slice(start + 7, end)) as { passages: { n: number; text: string }[]; rubric: Rubric; targets: string[] };
}

const firstWords = (s: string, n = 8) => s.split(/\s+/).slice(0, n).join(' ');

/** A sample seat's reply, from the prompt alone and the outcome keywords of the map. */
export function sampleAnswer(profile: SeatProfile, map: CurricularMap, r: SeatRequest): unknown {
  const input = readPrompt(r.prompt);
  const outcomes = allCourses(map).flatMap((c) => c.outcomes.map((o) => ({ ...o, course: c })));
  const byId = new Map(outcomes.map((o) => [o.id, o]));
  const claims: unknown[] = [];
  const support = new Map<string, number>();
  for (const p of input.passages) {
    const t = tag(p.text).tag;
    const learning = t === 'learning' || (t === 'both' && profile.mixed !== 'ignore');
    const meets = learning ? input.targets.filter((id) => byId.get(id) && shows(p.text, byId.get(id)!.keywords)) : [];
    if (meets.length) {
      claims.push({ text: `Shows: ${meets.map((id) => byId.get(id)!.text).join('; ')}`, kind: 'learning', passages: [p.n], quotes: [{ passage: p.n, text: firstWords(p.text) }], targets: meets });
      const weight = t === 'both' && profile.mixed === 'discount' ? 0.5 : 1;
      for (const id of meets) support.set(id, (support.get(id) ?? 0) + weight);
    } else claims.push({ text: 'Context: what was done, where or for how long', kind: 'experience', passages: [p.n], targets: [] });
  }
  const scores: Record<string, number> = {};
  for (const c of input.rubric.criteria) {
    const s = support.get(c.id) ?? 0;
    scores[c.id] = s === 0 ? 0 : s < profile.shownAt ? 1 : s < profile.shownAt + 1.5 ? 2 : 3;
  }
  const courses = [...new Map(input.rubric.criteria.map((c) => byId.get(c.id)?.course).filter((c) => c !== undefined).map((c) => [c.code, c])).values()];
  const credited = courses.filter((c) => {
    const ids = c.outcomes.map((o) => o.id);
    return ids.filter((id) => (scores[id] ?? 0) >= 2).length * 2 >= ids.length;
  });
  const recommendation = {
    credits: credited.reduce((t, c) => t + c.credits, 0),
    level: credited.some((c) => c.level === 'advanced') ? 'advanced' : 'introductory',
    liberalArts: credited.length > 0 && credited.every((c) => c.liberalArts),
  };
  return JSON.stringify({ claims, scores, recommendation });
}

export function sampleSeats(map: CurricularMap, profiles: readonly SeatProfile[] = SAMPLE_SEATS): Seat[] {
  return profiles.map((p) => ({ id: p.id, model: p.model, version: 'sample-1', family: p.family, call: async (r: SeatRequest) => sampleAnswer(p, map, r) }));
}

export const costOf = (profile: SeatProfile, prompt: string): number => Math.round((prompt.length / 1000) * profile.costPer1k * 1e5) / 1e5;

export interface ReviewOptions {
  readonly seats?: readonly Seat[];
  readonly perCriterion?: number;
  readonly overall?: number;
  readonly maxReruns?: number;
  readonly now: () => number;
}

/** Runs the review panel on de-identified passages only. */
export async function review(map: CurricularMap, passages: readonly { n: number; text: string }[], rubric: Rubric, o: ReviewOptions): Promise<PanelResult> {
  const targets = rubric.criteria.map((c) => c.id);
  const panel = new Panel({
    seats: o.seats ?? sampleSeats(map),
    instructions: INSTRUCTIONS,
    kinds: [...KINDS],
    minFamilies: 3,
    thresholds: { perCriterion: o.perCriterion ?? 1, overall: o.overall ?? 3 },
    maxReruns: o.maxReruns ?? 1,
    rules: [creditOnly(['experience'])],
    recommendation: RECOMMENDATION as never,
    now: o.now,
  });
  return panel.run({ passages: passages.map((p) => ({ n: p.n, text: p.text })), rubric: { id: rubric.id, version: rubric.version, criteria: rubric.criteria.map((c) => ({ id: c.id, min: c.min, max: c.max, label: c.label })) }, targets });
}

export interface SeatRow {
  readonly seat: string;
  readonly model: string;
  readonly family: string;
  readonly valid: boolean;
  readonly problems: readonly string[];
  readonly scores: Readonly<Record<string, number>>;
  readonly total: number;
  readonly credits?: number;
  readonly level?: string;
  readonly cites: readonly number[];
}

/** The seats side by side, from the last round. */
export function seatRows(r: PanelResult): SeatRow[] {
  return r.answers.map((a) => {
    const rec = a.answer?.recommendation as { credits: number; level: string } | undefined;
    const scores = a.answer?.scores ?? {};
    return {
      seat: a.seat,
      model: a.model,
      family: a.family,
      valid: !!a.answer,
      problems: a.problems.map((p) => p.message),
      scores,
      total: Object.values(scores).reduce((t, v) => t + v, 0),
      ...(rec ? { credits: rec.credits, level: rec.level } : {}),
      cites: [...new Set((a.answer?.claims ?? []).filter((c) => c.kind === 'learning').flatMap((c) => c.passages))].sort((x, y) => x - y),
    };
  });
}

/** The panel's recommendation: the median credits of the valid answers, the most common level, liberal arts by majority. */
export function panelRecommendation(r: PanelResult): { credits: number; level: string; liberalArts: boolean } | null {
  const recs = r.answers.flatMap((a) => (a.answer ? [a.answer.recommendation as { credits: number; level: string; liberalArts: boolean }] : []));
  if (!recs.length) return null;
  const cs = recs.map((x) => x.credits).sort((a, b) => a - b);
  const credits = cs.length % 2 ? cs[cs.length >> 1]! : (cs[cs.length / 2 - 1]! + cs[cs.length / 2]!) / 2;
  const adv = recs.filter((x) => x.level === 'advanced').length;
  return { credits, level: adv * 2 > recs.length ? 'advanced' : 'introductory', liberalArts: recs.filter((x) => x.liberalArts).length * 2 > recs.length };
}
