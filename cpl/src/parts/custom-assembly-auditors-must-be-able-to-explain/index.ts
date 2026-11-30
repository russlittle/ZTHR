/**
 * Explaining an award from the stored record, without help: search every request, award and decision, open a
 * request's full history from the audit log (who, when, what, why), and read the story of the award step by step
 * with the rubric and curricular map versions it used. Auditors read; nothing here changes a record.
 */
import type { Entry } from '../../../../intent/blocks/audit/index.ts';

export interface Searchable {
  readonly id: string;
  readonly title: string;
  readonly status: string;
  readonly program: string;
  readonly decision?: string;
  readonly award?: string;
}

/** Requests whose number, title, status, program, decision or award contains every word of the query. */
export function search<T extends Searchable>(items: readonly T[], q: string): T[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [...items];
  return items.filter((r) => {
    const hay = [r.id, r.title, r.status, r.program, r.decision ?? '', r.award ?? ''].join(' ').toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

/** Every audit event about one request, in order. */
export const history = (entries: readonly Entry[], request: string): Entry[] => entries.filter((e) => e.target === request).sort((a, b) => a.n - b.n);

const PLAIN: Record<string, string> = {
  'essay.receive': 'Essay received as written',
  'essay.deidentify': 'Identifying details removed',
  'request.submit': 'Student submitted',
  'mentor.approve': 'Mentor approved and sent to the Office of Prior Learning',
  'request.check': 'Office of Prior Learning checked the request',
  'fee.post': 'Assessment fee posted',
  'fee.paid': 'Assessment fee paid',
  'evaluator.assign': 'Evaluator assigned',
  'blind.view': 'Evaluator read the de-identified passages',
  'blind.score': 'Blind score recorded',
  'ai.review': 'AI review',
  'ai.view': 'Evaluator opened the AI review',
  'identity.view': 'Student identity shown for the interview',
  'interview.notes': 'Interview notes saved',
  'recommendation.version': 'Recommendation version kept',
  'report.send': 'Report sent to the committee',
  'committee.decide': 'Committee decided',
  'award.make': 'Credit awarded',
  'registrar.keyed': 'Registrar keyed it into Banner',
  'refused': 'Refused',
};

export const plain = (action: string): string => PLAIN[action] ?? action;

export interface Step {
  readonly n: number;
  readonly at: string;
  readonly what: string;
  readonly who: string;
  readonly why: string;
}

/** The award's story from its history: what happened, who did it, and why, in plain words. */
export function explain(entries: readonly Entry[], request: string): Step[] {
  return history(entries, request).map((e) => ({ n: e.n, at: e.at, what: plain(e.action), who: e.actor, why: e.reason ?? '' }));
}
