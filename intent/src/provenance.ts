/**
 * Who a grade rests on. The review counts statements whoever supplied them, so a statement the factory filled in (a
 * default it pressed on with, an assumption two readings agreed on, a lexicon term's reading) can make a check hold
 * that the person never stood behind. Such a statement is unconfirmed until the holder answers or confirms it, or the
 * intake page brings back their reply. A grade that holds only because of unconfirmed statements is provisional:
 * shown as it reads, labelled provisional, and never enough to call a product releasable.
 *
 * Found by running the review twice: once as it stands, once on the confirmed statements alone. A check that holds
 * in the first and not in the second rests on defaults.
 */
import type { Statement } from './frame.ts';
import type { Prepared } from './pipeline.ts';
import type { Graded } from './release.ts';
import { review, type Review } from './review.ts';

/** Filled in by the factory and not yet confirmed by the holder: a default, an assumption, a lexicon reading. */
export const unconfirmed = (s: Statement): boolean => s.state !== 'confirmed';

export interface Provisional extends Graded {
  /** The grade on what the holder confirmed alone. */
  readonly confirmedOverall: string;
  /** How many statements the factory filled in that nobody has confirmed. */
  readonly unconfirmed: number;
}

const holding = (r: Review): Set<string> =>
  new Set([...r.panel.flatMap((x) => x.checks.filter((c) => c.holds).map((c) => `${x.id}:${c.id}`)), ...r.people.flatMap((x) => x.checks.filter((c) => c.holds).map((c) => `${x.name}:${c.id}`))]);

/** The review's grade, with the checks that hold only on statements nobody confirmed. */
export function provisional(p: Prepared, full: Review = review(p)): Provisional {
  const open = p.statements.filter(unconfirmed);
  const confirmedOnly = open.length ? review({ ...p, statements: p.statements.filter((s) => !unconfirmed(s)) }) : full;
  const now = holding(confirmedOnly);
  const resting = [...holding(full)].filter((k) => !now.has(k)).sort();
  return { overall: full.overall, provisional: resting.length > 0, resting, confirmedOverall: confirmedOnly.overall, unconfirmed: open.length };
}
