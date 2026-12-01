/**
 * Next, next, next. The studio is built so that a person who takes every recommendation still gets a product
 * worth building: every question carries a default that is the expected answer, every suggested journey is
 * taken, and the result is reviewed as any other intent is. This is the walk that proves it, run by the tests on
 * every example and on every product started in a line.
 *
 * A question with no default is a stop: the person has to think and type before they can go on. Stops are
 * reported, never answered for them, because each one is a place the studio has not yet done its job.
 */
import { fuller, stricter } from './diff.ts';
import type { Question, Statement } from './frame.ts';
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

/**
 * The answer a person gives by pressing on: the recommendation, or the first offer where there is no other. A
 * recommendation labelled an assumption is taken as one, for the holder to confirm or reject when signing.
 */
export function defaultAnswer(q: Question): Given | null {
  const a = q.answer;
  const s = q.suggest?.picks ?? [];
  if (!a) return null;
  if (a.kind === 'confirm') return { yes: true };
  const label = s.length && q.suggest?.assumption ? { assumed: true as const } : {};
  if (a.kind === 'single') {
    const pick = s[0] ?? a.recommended ?? null;
    return pick ? { pick, ...label } : null;
  }
  if (a.kind === 'multi') {
    const picks = s.length ? s : a.recommended ? [a.recommended] : [];
    return picks.length ? { picks, ...label } : null;
  }
  return null;
}

/**
 * What is wrong with how a split between two readings was recommended and taken, checked against the owner's rule:
 * the stricter tolerance or the fuller wording is recommended, labelled an assumption, and a walk that takes it leaves
 * it for the holder. Empty when nothing is wrong, or when the question is not a split.
 */
export function splitFault(q: Question, given: Given | undefined, statements: readonly Statement[]): string[] {
  const [x, y] = q.choices ?? [];
  if (q.origin !== 'diff' || x === undefined || y === undefined || q.choices!.length !== 2) return [];
  const out: string[] = [];
  const pick = q.suggest?.picks[0];
  if (pick === undefined) out.push('nothing recommended');
  else {
    if (!q.suggest!.assumption) out.push('not labelled an assumption');
    if (q.tolerates !== undefined && pick !== stricter(x, y)) out.push('the looser tolerance recommended');
    if (q.tolerates === undefined && pick !== fuller(x, y)) out.push('the thinner wording recommended');
  }
  const mine = statements.filter((s) => s.id.startsWith(`A:${q.id}:`));
  if (given && (!given.assumed || mine.some((s) => s.state !== 'assumed' || s.supplied.kind === 'person'))) out.push('applied without the holder');
  return out;
}

/** Every split the walk took for the person, with what is wrong with it: empty when every one waits for the holder. */
export function splitFaults(input: Input, w: Walked): string[] {
  const out: string[] = [];
  for (const id of Object.keys(w.answers)) {
    if (input.answers?.[id]) continue;
    const without = { ...w.answers };
    delete without[id];
    const q = prepare({ ...input, answers: without, journeys: { accepted: [...w.accepted], own: input.journeys?.own ?? [] } }).questions.find((x) => x.id === id);
    if (q) out.push(...splitFault(q, w.answers[id], w.prepared.statements).map((f) => `${id} (${q.text}): ${f}`));
  }
  return out;
}

/**
 * The holder signs: each answer taken as an assumption is confirmed, becoming theirs, or rejected, so its question is
 * asked again. A signature that leaves any assumption undecided is refused.
 */
export function holderSigns(answers: Readonly<Record<string, Given>>, decisions: Readonly<Record<string, 'confirm' | 'reject'>>): Record<string, Given> {
  const undecided = Object.keys(answers).filter((id) => answers[id]!.assumed && !decisions[id]);
  if (undecided.length) throw new Error(`the holder has not confirmed or rejected: ${undecided.join(', ')}`);
  const out: Record<string, Given> = {};
  for (const [id, g] of Object.entries(answers)) {
    if (!g.assumed) out[id] = g;
    else if (decisions[id] === 'confirm') {
      const { assumed: _, ...theirs } = g;
      out[id] = theirs;
    }
  }
  return out;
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
