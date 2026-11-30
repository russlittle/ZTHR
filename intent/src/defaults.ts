/**
 * Next, next, next. The studio is built so that a person who takes every recommendation still gets a product
 * worth building: every question carries a default that is the expected answer, every suggested journey is
 * taken, and the result is reviewed as any other intent is. This is the walk that proves it, run by the tests on
 * every example and on every product started in a line.
 *
 * A question with no default is a stop: the person has to think and type before they can go on. Stops are
 * reported, never answered for them, because each one is a place the studio has not yet done its job.
 */
import type { Question } from './frame.ts';
import { suggestJourneys } from './journeys.ts';
import { prepare, type Given, type Prepared } from './pipeline.ts';
import { review, type Review } from './review.ts';

type Input = Parameters<typeof prepare>[0];

export interface Walked {
  readonly prepared: Prepared;
  readonly review: Review;
  readonly answers: Readonly<Record<string, Given>>;
  readonly accepted: readonly string[];
  /** Questions that offered nothing to take: the person would have had to stop and write. */
  readonly stops: readonly Question[];
}

/** The answer a person gives by pressing on: the recommendation, or the first offer where there is no other. */
export function defaultAnswer(q: Question): Given | null {
  const a = q.answer;
  const s = q.suggest?.picks ?? [];
  if (!a) return null;
  if (a.kind === 'confirm') return { yes: true };
  if (a.kind === 'single') {
    const pick = s[0] ?? a.recommended ?? null;
    return pick ? { pick } : null;
  }
  if (a.kind === 'multi') {
    const picks = s.length ? s : a.recommended ? [a.recommended] : [];
    return picks.length ? { picks } : null;
  }
  return null;
}

/** Take every default until nothing new is asked. */
export function nextNextNext(input: Input, rounds = 25): Walked {
  const answers: Record<string, Given> = { ...(input.answers ?? {}) };
  let accepted = [...(input.journeys?.accepted ?? [])];
  const own = input.journeys?.own ?? [];
  const stops = new Map<string, Question>();
  let p = prepare({ ...input, answers, journeys: { accepted, own } });
  for (let i = 0; i < rounds; i++) {
    let changed = false;
    const offered = suggestJourneys(p).map((j) => j.id).filter((id) => !accepted.includes(id));
    if (offered.length) {
      accepted = [...accepted, ...offered];
      changed = true;
    }
    for (const q of p.questions) {
      if (answers[q.id] || stops.has(q.id)) continue;
      const g = defaultAnswer(q);
      if (g) {
        answers[q.id] = g;
        changed = true;
      } else stops.set(q.id, q);
    }
    if (!changed) break;
    p = prepare({ ...input, answers, journeys: { accepted, own } });
  }
  return { prepared: p, review: review(p), answers, accepted, stops: [...stops.values()].filter((q) => p.questions.some((x) => x.id === q.id)) };
}
