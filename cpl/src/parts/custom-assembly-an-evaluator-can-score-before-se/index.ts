/**
 * Blind scoring. The evaluator first sees only the knowledge to be assessed: the de-identified passages, their
 * decomposition, the target outcomes and the rubric. No name, employer or demographics. The blind score records a
 * level for every rubric criterion, the passages it rests on, and a proposed credit, level and liberal arts status.
 * Only once it is recorded can the evaluator open the AI review (when the AI tier is on) and the student's identity
 * for the interview, and only for a request assigned to them.
 *
 * ```mermaid
 * stateDiagram-v2
 *   [*] --> Assigned
 *   Assigned --> BlindScored: every criterion scored, citations real
 *   BlindScored --> AiOpen: AI tier on
 *   BlindScored --> IdentityOpen: interview
 *   AiOpen --> IdentityOpen
 * ```
 */
import type { Level, Rubric } from '../custom-assembly-the-curricular-map-is-the-source/index.ts';
import type { TaggedPassage } from '../custom-assembly-the-essay-is-shown-decomposed-pa/index.ts';

export class Refused extends Error {
  constructor(why: string) {
    super(why);
    this.name = 'Refused';
  }
}

export interface Proposal {
  readonly credits: number;
  readonly level: Level;
  readonly liberalArts: boolean;
}

export interface BlindScore {
  readonly evaluator: string;
  readonly rubricId: string;
  readonly rubricVersion: string;
  readonly scores: Readonly<Record<string, number>>;
  readonly cites: Readonly<Record<string, readonly number[]>>;
  readonly proposal: Proposal;
  readonly at: string;
}

export interface BlindView {
  readonly request: string;
  readonly passages: readonly TaggedPassage[];
  readonly targets: readonly { readonly id: string; readonly text: string }[];
  readonly rubric: Rubric;
  readonly evidence: readonly { readonly name: string; readonly description: string }[];
}

/** What an assignment needs to know to guard the steps after it. */
export interface Assigned {
  readonly evaluator: string;
  readonly blind?: BlindScore;
}

/** Records the blind score: every criterion once, in range, each citing passages that exist. */
export function recordBlind(a: Assigned, evaluator: string, rubric: Rubric, passages: readonly { n: number }[], scores: Record<string, number>, cites: Record<string, number[]>, proposal: Proposal, at: Date): BlindScore {
  if (a.evaluator !== evaluator) throw new Refused('only the evaluator assigned to this request can score it');
  if (a.blind) throw new Refused('the blind score is already recorded; it is kept as it was');
  const ns = new Set(passages.map((p) => p.n));
  for (const c of rubric.criteria) {
    const v = scores[c.id];
    if (v === undefined) throw new Refused(`score every criterion first: "${c.label}" has no level`);
    if (!Number.isInteger(v) || v < c.min || v > c.max) throw new Refused(`"${c.label}" is scored ${v}, outside ${c.min} to ${c.max}`);
  }
  for (const list of Object.values(cites)) for (const n of list) if (!ns.has(n)) throw new Refused(`passage ${n} does not exist`);
  for (const id of Object.keys(scores)) if (!rubric.criteria.some((c) => c.id === id)) throw new Refused(`${id} is not a criterion of this rubric`);
  if (!(proposal.credits >= 0)) throw new Refused('credits must be zero or more');
  return { evaluator, rubricId: rubric.id, rubricVersion: rubric.version, scores: { ...scores }, cites: Object.fromEntries(Object.entries(cites).map(([k, v]) => [k, [...v]])), proposal: { ...proposal }, at: at.toISOString() };
}

/** Why the evaluator cannot see the student's identity yet, or null when they can. */
export function identityBarrier(a: Assigned | undefined, evaluator: string): string | null {
  if (!a || a.evaluator !== evaluator) return 'this request is not assigned to you';
  if (!a.blind) return 'record your blind score first: the student is shown only after it';
  return null;
}

/** Why the evaluator cannot open the AI review yet, or null when they can. */
export function aiBarrier(a: Assigned | undefined, evaluator: string, tierOn: boolean): string | null {
  if (!tierOn) return 'the AI review tier is off';
  if (!a || a.evaluator !== evaluator) return 'this request is not assigned to you';
  if (!a.blind) return 'record your blind score first, so the AI does not anchor your judgement';
  return null;
}

/** The total of a set of scores. */
export const total = (scores: Readonly<Record<string, number>>): number => Object.values(scores).reduce((t, v) => t + v, 0);

/** A view is blind when no known identifier of the student appears anywhere in it. */
export function assertBlind(view: BlindView, identity: readonly string[]): void {
  const text = JSON.stringify(view).toLowerCase();
  for (const id of identity) if (id && text.includes(id.toLowerCase())) throw new Refused('the blind view holds an identifying detail');
}
