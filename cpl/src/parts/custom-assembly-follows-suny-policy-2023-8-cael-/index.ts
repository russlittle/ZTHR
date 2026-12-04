/**
 * The rules the tool follows, read from SUNY Empire's own published process (cpl/data/process.json, a public-data
 * snapshot of 2026-11-30), each with its source: the flat iCPL fee and when it is charged, the evaluator's 45-day
 * clock, the evaluator report's required sections, the advanced standing limits, the college-level learning
 * criteria and the conflict-of-interest rules. Where the sources disagree, the point is marked unconfirmed.
 */
import process from '../../../data/process.json' with { type: 'json' };

export interface Sourced<T> {
  readonly value: T;
  readonly text: string;
  readonly sources: readonly { readonly title: string; readonly url: string }[];
  readonly unconfirmed?: string;
}

type Src = { title: string; url: string };
const P = process as unknown as {
  fees: { items: { fee: string; amount: string; when: string; refund: string; sources: Src[] }[] };
  timelines: { items: { rule: string; sources: Src[] }[] };
  evaluatorReport: { requiredSections: string[]; rules: string[]; sources?: Src[] };
  limits: { items: { rule: string; status?: string; sources: Src[] }[] };
  collegeLevelLearningCriteria: { items: string[]; catalogAdds: string[]; sources: Src[] };
  evaluators: { conflictOfInterest?: string[]; qualifications: string[]; sources?: Src[] };
  levelDefinitions: Record<string, string>;
  conflictsBetweenSources: string[];
  principles: { items: string[]; sources: Src[] };
  interview: { rules: string[]; sources?: Src[] };
  appeals: { text: string; sources: Src[] };
  retrieved: string;
};

const find = <T extends { rule: string }>(items: readonly T[], re: RegExp): T => {
  const x = items.find((i) => re.test(i.rule));
  if (!x) throw new Error(`the process snapshot has no rule matching ${re}`);
  return x;
};

const fee = P.fees.items[0]!;
const clock = find(P.timelines.items, /45 calendar days/);
const standing = find(P.limits.items, /Advanced standing/);
const outstanding = find(P.limits.items, /16 outstanding/);
const perEvaluator = find(P.limits.items, /20 credits per student/);

export const RETRIEVED = P.retrieved;

export const FEE: Sourced<number> & { when: string; refund: string } = {
  value: Number(/\$(\d+)/.exec(fee.amount)?.[1] ?? 0),
  text: `${fee.fee}: ${fee.amount}`,
  when: fee.when,
  refund: fee.refund,
  sources: fee.sources,
  unconfirmed: P.conflictsBetweenSources.find((c) => /Fee trigger/.test(c)) ?? '',
};

export const EVALUATOR_DAYS: Sourced<number> = { value: 45, text: clock.rule, sources: clock.sources };

export const ADVANCED_STANDING: Sourced<{ associate: number; bachelor: number }> = { value: { associate: 40, bachelor: 94 }, text: standing.rule, sources: standing.sources, unconfirmed: P.conflictsBetweenSources.find((c) => /Bachelor's minimums/.test(c)) ?? '' };

export const OUTSTANDING_ICPL: Sourced<number> = { value: 16, text: outstanding.rule, sources: outstanding.sources };

export const PER_EVALUATOR_PER_STUDENT: Sourced<number> = { value: 20, text: perEvaluator.rule, sources: perEvaluator.sources, unconfirmed: perEvaluator.status ?? 'unconfirmed' };

export const REPORT_SECTIONS: readonly string[] = P.evaluatorReport.requiredSections;
export const REPORT_RULES: readonly string[] = P.evaluatorReport.rules;
export const COLLEGE_LEVEL: readonly string[] = [...P.collegeLevelLearningCriteria.items, ...P.collegeLevelLearningCriteria.catalogAdds];
export const CONFLICT_RULES: readonly string[] = P.evaluators.conflictOfInterest ?? [];
export const LEVELS_DEFINED: Readonly<Record<string, string>> = P.levelDefinitions;
export const PRINCIPLES: readonly string[] = P.principles.items;
export const INTERVIEW_RULES: readonly string[] = P.interview.rules;
export const APPEALS: string = P.appeals.text;
export const UNCONFIRMED: readonly string[] = P.conflictsBetweenSources;

/** Days left on the evaluator's clock, from the assignment; negative when overdue. */
export function daysLeft(assignedAt: string, now: Date): number {
  return EVALUATOR_DAYS.value - Math.floor((now.getTime() - Date.parse(assignedAt)) / 86_400_000);
}

/** Refuses an award that would take the student past the advanced standing limit (transfer + prior learning). */
export function checkStanding(existing: number, adding: number, degree: 'associate' | 'bachelor' = 'bachelor'): void {
  const max = ADVANCED_STANDING.value[degree];
  if (existing + adding > max) throw new Error(`this would bring transfer and prior learning credit to ${existing + adding}, over the ${max}-credit ${degree}'s limit`);
}
