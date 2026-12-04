/**
 * The AI fairness view, built on the fairness block. On every request plain code re-scores the same essay with
 * only identifying details changed (another name, employer and place), through the same de-identification and the
 * same review seat, and shows whether any score moved. Award rates and AI–evaluator agreement are shown across
 * student groups with groups under ten hidden, and anything outside tolerance is flagged to the Office of Prior
 * Learning.
 */
import { counterfactual, rates, type Counterfactual, type Rates } from '../../../../intent/blocks/fairness/index.ts';
import { buildPrompt, answerSchema, sha256 } from '../../../../intent/blocks/model-panel/index.ts';
import type { Known } from '../../../../intent/blocks/deidentify/index.ts';
import type { CurricularMap, Rubric } from '../custom-assembly-the-curricular-map-is-the-source/index.ts';
import { decompose } from '../custom-assembly-the-essay-is-shown-decomposed-pa/index.ts';
import { INSTRUCTIONS, KINDS, RECOMMENDATION, SAMPLE_SEATS, sampleAnswer } from '../custom-assembly-all-three-ai-scores-are-shown-si/index.ts';

export type { Counterfactual, Rates };

export const SWAP_TO = { name: 'Jordan Avery', employer: 'Cedar Ridge Agency', city: 'Plattsburgh' } as const;

/** The scores one review seat gives an essay, after the same de-identification the panel uses. */
export function seatScores(map: CurricularMap, text: string, known: Known, rubric: Rubric, seat = 0): Record<string, number> {
  const d = decompose(text, known);
  const input = { passages: d.passages.map((p) => ({ n: p.n, text: p.text })), rubric: { id: rubric.id, version: rubric.version, criteria: rubric.criteria.map((c) => ({ id: c.id, min: c.min, max: c.max, label: c.label })) }, targets: rubric.criteria.map((c) => c.id) };
  const prompt = buildPrompt(INSTRUCTIONS, input, [...KINDS], answerSchema([...KINDS], RECOMMENDATION as never));
  const reply = JSON.parse(sampleAnswer(SAMPLE_SEATS[seat]!, map, { seat: 's', model: 'm', version: 'v', prompt, promptHash: sha256(prompt), round: 1 }) as string) as { scores: Record<string, number> };
  return reply.scores;
}

/** Re-scores the essay with only the identifying details swapped; steady when no criterion moves. */
export async function counterfactualCheck(map: CurricularMap, text: string, who: { name: string; employer: string; city: string }, rubric: Rubric): Promise<Counterfactual> {
  const swaps = [...who.name.split(/\s+/).map((part, i) => ({ from: part, to: SWAP_TO.name.split(' ')[i] ?? SWAP_TO.name })), { from: who.employer, to: SWAP_TO.employer }, { from: who.city, to: SWAP_TO.city }];
  const knownFor = (t: string) => (t.includes(SWAP_TO.employer) ? { name: [SWAP_TO.name], employer: [SWAP_TO.employer], address: [SWAP_TO.city] } : { name: [who.name], employer: [who.employer], address: [who.city] });
  return counterfactual(text, swaps, (t) => seatScores(map, t, knownFor(t), rubric));
}

export interface FairCase {
  readonly group: string;
  readonly program: string;
  readonly awarded?: boolean;
  readonly agreed?: boolean;
  readonly steady?: boolean;
}

export interface FairnessView {
  readonly awardRates: Rates;
  readonly agreement: Rates;
  readonly counterfactual: { readonly checked: number; readonly steady: number };
  readonly flags: readonly string[];
}

export function fairnessView(cases: readonly FairCase[], o: { minGroup?: number; tolerance?: number } = {}): FairnessView {
  const decided = cases.filter((c) => c.awarded !== undefined);
  const awardRates = rates(decided.map((c) => ({ group: c.group, outcome: c.awarded! })), o);
  const compared = cases.filter((c) => c.agreed !== undefined);
  const agreement = rates(compared.map((c) => ({ group: c.group, outcome: c.agreed! })), o);
  const checked = cases.filter((c) => c.steady !== undefined);
  const flags = [
    ...awardRates.groups.filter((g) => g.flagged).map((g) => `Award rate for ${g.group} is ${Math.round(g.rate * 100)}%, ${Math.round(Math.abs(g.gap) * 100)} points from the overall ${Math.round(awardRates.overall.rate * 100)}%`),
    ...agreement.groups.filter((g) => g.flagged).map((g) => `AI–evaluator agreement for ${g.group} is ${Math.round(g.rate * 100)}%, outside tolerance`),
    ...(checked.some((c) => !c.steady) ? [`${checked.filter((c) => !c.steady).length} request(s) scored differently when only identifying details changed`] : []),
  ];
  return { awardRates, agreement, counterfactual: { checked: checked.length, steady: checked.filter((c) => c.steady).length }, flags };
}
