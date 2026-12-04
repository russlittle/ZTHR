/**
 * Only the faculty committee awards. An award is made from a committee decision to approve or change, decided by
 * a person on the committee; never from a score, never from the AI review, never from an evaluator's
 * recommendation alone. Credit means learning at C or better (B or better for graduate); it carries no grade and
 * is not counted in the GPA. The student is told it may not transfer to other institutions.
 */
import type { Decision } from '../custom-assembly-the-faculty-committee-approves-c/index.ts';

export interface Actor {
  readonly id: string;
  readonly role: string;
  /** A person, or an automated actor such as the AI review. */
  readonly kind: 'person' | 'ai' | 'system';
}

export interface Award {
  readonly id: string;
  readonly request: string;
  readonly decision: Decision;
  readonly title: string;
  readonly credits: number;
  readonly level: 'introductory' | 'advanced';
  readonly liberalArts: boolean;
  readonly genEd?: string;
  readonly placement: string;
  readonly term: string;
  readonly source: string;
  readonly method: string;
  readonly grade: null;
  readonly inGpa: false;
  readonly standard: string;
  readonly transferNotice: string;
  readonly awardedBy: string;
  readonly at: string;
}

export const TRANSFER_NOTICE = 'Credit awarded for prior learning may not transfer to other institutions; each institution decides what it accepts.';
export const SUNY_SOURCE = 'PLA';
export const SUNY_METHOD = 'ICPL';

export function award(d: Decision | undefined, actor: Actor, o: { id: string; term: string; graduate?: boolean; at: Date }): Award {
  if (actor.kind !== 'person') throw new Error('no award without a person deciding it: the AI review and automated steps only recommend');
  if (actor.role !== 'committee') throw new Error('only the faculty committee awards credit');
  if (!d) throw new Error('no award without a committee decision');
  if (d.byRole !== 'committee') throw new Error('the decision was not made by the faculty committee');
  if (d.kind === 'decline') throw new Error('the committee declined this request: there is nothing to award');
  if (!(d.credits > 0)) throw new Error('an award needs credits above zero');
  return {
    id: o.id,
    request: d.request,
    decision: d,
    title: d.title,
    credits: d.credits,
    level: d.level,
    liberalArts: d.liberalArts,
    ...(d.genEd ? { genEd: d.genEd } : {}),
    placement: d.placement,
    term: o.term,
    source: SUNY_SOURCE,
    method: SUNY_METHOD,
    grade: null,
    inGpa: false,
    standard: o.graduate ? 'Learning at B or better (graduate)' : 'Learning at C or better',
    transferNotice: TRANSFER_NOTICE,
    awardedBy: actor.id,
    at: o.at.toISOString(),
  };
}
