/**
 * The faculty committee's queue: complete reports only, the ones where the evaluator and the AI review differ (or
 * the AI split) first. The committee approves, changes or declines, one or many at a time, sets level, liberal arts
 * status, General Education status and where the credit sits in the degree, and the reason is kept with who decided.
 */
export type DecisionKind = 'approve' | 'change' | 'decline';

export interface ReportSummary {
  readonly request: string;
  readonly title: string;
  readonly credits: number;
  readonly level: 'introductory' | 'advanced';
  readonly liberalArts: boolean;
  readonly genEd?: string;
  readonly placement: string;
  /** The AI review's recommendation and status, when the tier ran. */
  readonly ai?: { readonly credits: number; readonly level: string; readonly status: string };
  readonly complete: boolean;
}

export interface Decision {
  readonly request: string;
  readonly kind: DecisionKind;
  readonly reason: string;
  readonly by: string;
  readonly byRole: 'committee';
  readonly at: string;
  readonly credits: number;
  readonly level: 'introductory' | 'advanced';
  readonly liberalArts: boolean;
  readonly genEd?: string;
  readonly placement: string;
  readonly title: string;
}

/** Whether the evaluator and the AI review differ, and how. */
export function differs(r: ReportSummary): string | null {
  if (!r.ai) return null;
  if (r.ai.status === 'split') return 'AI split, shown as split';
  if (Math.abs(r.ai.credits - r.credits) > 1 || r.ai.level !== r.level) return `Differ: AI says ${r.ai.credits}, ${r.ai.level}`;
  return null;
}

/** The queue: incomplete reports never reach it; disagreements first, then by request. */
export function queue(reports: readonly ReportSummary[]): ReportSummary[] {
  return reports.filter((r) => r.complete).sort((a, b) => Number(!differs(a)) - Number(!differs(b)) || a.request.localeCompare(b.request));
}

export interface Change {
  readonly credits?: number;
  readonly level?: 'introductory' | 'advanced';
  readonly liberalArts?: boolean;
  readonly genEd?: string;
  readonly placement?: string;
  readonly title?: string;
}

export function decide(r: ReportSummary, kind: DecisionKind, reason: string, by: { id: string; role: string }, at: Date, change: Change = {}): Decision {
  if (by.role !== 'committee') throw new Error('only the faculty committee decides');
  if (!r.complete) throw new Error('the report is missing required sections: it goes back to the evaluator');
  if (!reason.trim()) throw new Error('give the reason: it is kept with the decision');
  if (kind !== 'change' && Object.keys(change).length) throw new Error('to set different values, choose change');
  const genEd = change.genEd ?? r.genEd;
  return {
    request: r.request,
    kind,
    reason: reason.trim(),
    by: by.id,
    byRole: 'committee',
    at: at.toISOString(),
    credits: kind === 'decline' ? 0 : change.credits ?? r.credits,
    level: change.level ?? r.level,
    liberalArts: change.liberalArts ?? r.liberalArts,
    ...(genEd ? { genEd } : {}),
    placement: change.placement ?? r.placement,
    title: change.title ?? r.title,
  };
}

/** Approve many at once, each with the same reason and its own record. */
export function batchApprove(rs: readonly ReportSummary[], reason: string, by: { id: string; role: string }, at: Date): Decision[] {
  return rs.map((r) => decide(r, 'approve', reason, by, at));
}
