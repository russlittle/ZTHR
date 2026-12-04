/**
 * The final synthesis pass: a fourth seat reads the three reviews, the passages and the curricular map, makes its
 * own review in that context, says where the three agree and differ, and recommends credit, level and liberal arts
 * course by course. Every point cites the student's own passages and every course comes from the curricular map;
 * plain code rejects a citation or a course that does not exist. It recommends; it never awards.
 *
 * The synthesis seat here is a SAMPLE SEAT (deterministic); the real one is configured like the review seats.
 */
import type { PanelResult } from '../../../../intent/blocks/model-panel/index.ts';
import type { CurricularMap } from '../custom-assembly-the-curricular-map-is-the-source/index.ts';
import { courseOf } from '../custom-assembly-the-curricular-map-is-the-source/index.ts';

export interface CourseRecommendation {
  readonly course: string;
  readonly credits: number;
  readonly level: 'introductory' | 'advanced';
  readonly liberalArts: boolean;
  readonly cites: readonly number[];
  readonly why: string;
}

export interface Synthesis {
  readonly seat: string;
  readonly agreement: string;
  readonly differences: readonly string[];
  readonly courses: readonly CourseRecommendation[];
  /** Always false: the synthesis recommends, a person decides. */
  readonly awards: false;
}

export const SYNTHESIS_SEAT = 'synthesis (sample seat; the real seat is configured)';

/** Plain-code checks on a synthesis: every citation is a real passage, every course is in the map, it awards nothing. */
export function checkSynthesis(s: Synthesis, passages: readonly { n: number }[], map: CurricularMap): string[] {
  const out: string[] = [];
  const ns = new Set(passages.map((p) => p.n));
  for (const c of s.courses) {
    if (!courseOf(map, c.course)) out.push(`${c.course} is not a course in curricular map ${map.version}`);
    if (!c.cites.length) out.push(`${c.course} cites no passage`);
    for (const n of c.cites) if (!ns.has(n)) out.push(`${c.course} cites passage ${n}, which does not exist`);
  }
  if ((s as { awards: unknown }).awards !== false) out.push('a synthesis may recommend, never award');
  return out;
}

/** The sample synthesis seat: medians of the valid seats, course by course, citing what the seats cited. */
export function synthesize(r: PanelResult, map: CurricularMap, courses: readonly string[]): Synthesis {
  const valid = r.answers.filter((a) => a.answer);
  const out: CourseRecommendation[] = [];
  const differences: string[] = [];
  for (const code of courses) {
    const c = courseOf(map, code);
    if (!c) continue;
    const ids = c.outcomes.map((o) => o.id);
    const med = (id: string) => {
      const xs = valid.map((a) => a.answer!.scores[id] ?? 0).sort((x, y) => x - y);
      return xs.length ? xs[xs.length >> 1]! : 0;
    };
    for (const id of ids) {
      const xs = valid.map((a) => a.answer!.scores[id] ?? 0);
      if (xs.length && Math.max(...xs) !== Math.min(...xs)) differences.push(`${id}: seats scored ${xs.join(', ')}`);
    }
    const shown = ids.filter((id) => med(id) >= 2);
    const cites = [...new Set(valid.flatMap((a) => a.answer!.claims.filter((cl) => cl.kind === 'learning' && cl.targets.some((t) => ids.includes(t))).flatMap((cl) => cl.passages)))].sort((x, y) => x - y);
    if (shown.length * 2 >= ids.length && cites.length) out.push({ course: code, credits: c.credits, level: c.level, liberalArts: c.liberalArts, cites, why: `${shown.length} of ${ids.length} outcomes shown at the median, in passages ${cites.join(', ')}` });
  }
  const agreement = r.status === 'agreed' ? `The three seats agree within the thresholds (${r.rounds.length} round${r.rounds.length > 1 ? 's' : ''}).` : r.status === 'split' ? 'The three seats still disagree after a rerun: a split decision for the evaluator.' : 'Too few valid reviews to agree.';
  return { seat: SYNTHESIS_SEAT, agreement, differences, courses: out, awards: false };
}
