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
        // Pressed on in the person's place: what it becomes is a default until the holder answers it themselves.
        answers[q.id] = { ...g, by: 'default' };
        changed = true;
      } else stops.set(q.id, q);
    }
    if (!changed) break;
    p = prepare({ ...input, answers, journeys: { accepted, own } });
  }
  return { prepared: p, review: review(p), answers, accepted, stops: [...stops.values()].filter((q) => p.questions.some((x) => x.id === q.id)) };
}

/**
 * A pedantic question: one no answer would change. Every option is tried in the person's place, and when each
 * leaves the schematic exactly as the others do, asking it costs them a step and protects nothing.
 */
export function pedantic(input: Input, w: Walked): Question[] {
  const sig = (p: Prepared) =>
    p.statements
      .map((s) => `${s.slot}|${s.text}|${s.tolerance ?? ''}|${s.mark ?? ''}`)
      .sort()
      .join('\n');
  const asked = new Map<string, Question>();
  // Every question asked along the way, including those a later answer settled.
  const all = (answers: Record<string, Given>) => prepare({ ...input, answers, journeys: { accepted: [...w.accepted], own: input.journeys?.own ?? [] } });
  for (const id of Object.keys(w.answers)) {
    const without = { ...w.answers };
    delete without[id];
    const q = all(without).questions.find((x) => x.id === id);
    if (q) asked.set(id, q);
  }
  const out: Question[] = [];
  for (const q of asked.values()) {
    const a = q.answer;
    if (!a || (a.kind !== 'single' && a.kind !== 'multi') || a.options.length < 2) continue;
    if (changesNothing(a.options, (o) => sig(all({ ...w.answers, [q.id]: a.kind === 'single' ? { pick: o } : { picks: [o] } })))) out.push(q);
  }
  return out;
}

/** Whether every option leads to the same result: the test that makes a question pedantic. */
export const changesNothing = (options: readonly string[], result: (o: string) => string): boolean => options.length >= 2 && new Set(options.map(result)).size === 1;
