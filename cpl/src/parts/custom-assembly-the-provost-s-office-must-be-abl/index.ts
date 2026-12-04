/**
 * The standard reports the provost's office runs and exports: requests by stage and how long each has waited,
 * evaluator load and turnaround (with the 45-day clock), award rates by program and across student groups (groups
 * under ten hidden), how often the AI review and the evaluator agree, sends to the registrar, the yearly SUNY credit
 * for prior learning inventory, and usage counts. Each report is rows with a header, so it exports to CSV (opens in
 * Excel) through the tabular block, and prints to PDF from the browser.
 */
import { toCsv } from '../../../../intent/blocks/tabular/index.ts';
import { rates } from '../../../../intent/blocks/fairness/index.ts';
import type { Db, Request } from '../custom-assembly-a-fully-working-copy-with-sample/index.ts';
import { daysLeft, RETRIEVED } from '../custom-assembly-follows-suny-policy-2023-8-cael-/index.ts';

export interface Report {
  readonly id: string;
  readonly title: string;
  readonly note?: string;
  readonly rows: readonly (readonly (string | number)[])[];
}

const DAY = 86_400_000;
const since = (iso: string, now: Date) => Math.max(0, Math.round((now.getTime() - Date.parse(iso)) / DAY));
const entered = (r: Request) => r.stages.at(-1)!.at;
const pct = (x: number) => `${Math.round(x * 100)}%`;

export function byStage(db: Db, now: Date): Report {
  const stages = ['draft', 'with the mentor', 'with the Office of Prior Learning', 'with an evaluator', 'with the committee', 'awarded', 'declined', 'withdrawn'];
  const rows = stages.map((s) => {
    const rs = db.requests.filter((r) => r.status === s);
    const waits = rs.map((r) => since(entered(r), now));
    return [s, rs.length, waits.length ? Math.max(...waits) : 0, waits.length ? Math.round(waits.reduce((t, w) => t + w, 0) / waits.length) : 0];
  });
  return { id: 'stages', title: 'Requests by stage, and how long they have waited (days)', rows: [['Stage', 'Requests', 'Longest wait', 'Average wait'], ...rows] };
}

export function evaluatorLoad(db: Db, now: Date): Report {
  const rows = db.evaluators.map((e) => {
    const mine = db.requests.filter((r) => r.assignment?.evaluator === e.id);
    const open = mine.filter((r) => r.status === 'with an evaluator');
    const done = mine.filter((r) => r.report);
    const turn = done.map((r) => (Date.parse(r.report!.sentAt) - Date.parse(r.assignment!.at)) / DAY);
    const overdue = open.filter((r) => daysLeft(r.assignment!.at, now) < 0).length;
    return [e.name, open.length, done.length, turn.length ? Math.round(turn.reduce((t, x) => t + x, 0) / turn.length) : '', overdue];
  });
  return { id: 'load', title: 'Evaluator load and turnaround', note: 'The evaluator has 45 calendar days from assignment to report (SUNY Empire, Interviewing Students page). This report describes the work; it is never used to evaluate, rank or discipline faculty.', rows: [['Evaluator', 'Open', 'Reports sent', 'Average days to report', 'Past 45 days'], ...rows] };
}

export function awardRates(db: Db, minGroup = 10): Report {
  const decided = db.requests.filter((r) => r.status === 'awarded' || r.status === 'declined');
  const byProgram = rates(decided.map((r) => ({ group: db.map.programs.find((p) => p.id === r.program)?.name ?? r.program, outcome: r.status === 'awarded' })), { minGroup: 1 });
  const byGroup = rates(decided.map((r) => ({ group: db.students.find((s) => s.id === r.student)?.group ?? 'unknown', outcome: r.status === 'awarded' })), { minGroup });
  return {
    id: 'awards',
    title: 'Award rates by program and across groups of students',
    note: `Groups of fewer than ${minGroup} students are not shown, so no one can be picked out (${byGroup.suppressed} hidden).`,
    rows: [['By', 'Group', 'Decided', 'Awarded', 'Rate'], ...byProgram.groups.map((g) => ['Program', g.group, g.n, g.yes, pct(g.rate)]), ...byGroup.groups.map((g) => ['Student group', g.group, g.n, g.yes, pct(g.rate)]), ['All', 'All decided', byProgram.overall.n, byProgram.overall.yes, pct(byProgram.overall.rate)]],
  };
}

/** Agreement: the evaluator's recommendation after the interview within one credit of the AI's, at the same level. */
export const agrees = (r: Request): boolean | undefined => (r.ai?.recommendation && r.report ? Math.abs(r.ai.recommendation.credits - r.report.credits) <= 1 && r.ai.recommendation.level === r.report.level : undefined);

export function agreement(db: Db): Report {
  const both = db.requests.filter((r) => agrees(r) !== undefined);
  const yes = both.filter((r) => agrees(r));
  return {
    id: 'agreement',
    title: 'How often the AI review and the evaluator agree',
    note: 'Agree: within one credit and the same level. Each disagreement shows its reason.',
    rows: [['Request', 'Evaluator', 'AI review', 'AI status', 'Agree', 'Why they differ'], ...both.map((r) => [r.id, `${r.report!.credits} ${r.report!.level}`, `${r.ai!.recommendation!.credits} ${r.ai!.recommendation!.level}`, r.ai!.status, agrees(r) ? 'yes' : 'no', agrees(r) ? '' : r.ai!.status === 'split' ? 'The AI seats split' : `Credits differ by ${Math.abs(r.ai!.recommendation!.credits - r.report!.credits)}`]), ['All', '', '', '', both.length ? pct(yes.length / both.length) : 'n/a', '']],
  };
}

export function registrarSends(db: Db): Report {
  const aw = db.requests.filter((r) => r.award);
  return { id: 'sends', title: 'Sends to the registrar, and any not yet confirmed', note: db.settings.banner ? 'Banner connection on.' : 'Banner connection off: awards go as a signed form; the registrar marks each keyed.', rows: [['Request', 'Award', 'Credits', 'Awarded', 'Keyed', 'Key'], ...aw.map((r) => [r.id, r.award!.id, r.award!.credits, r.award!.at.slice(0, 10), r.keyed ? r.keyed.at.slice(0, 10) : 'not yet', r.keyed?.key ?? ''])] };
}

/** The yearly SUNY CPL inventory: credit awarded through individualized assessment, by program, source and method. */
export function inventory(db: Db, year: number): Report {
  const aw = db.requests.filter((r) => r.award && new Date(r.award.at).getUTCFullYear() === year);
  const byProg = new Map<string, { n: number; credits: number; students: Set<string> }>();
  for (const r of aw) {
    const k = db.map.programs.find((p) => p.id === r.program)?.name ?? r.program;
    const x = byProg.get(k) ?? { n: 0, credits: 0, students: new Set() };
    x.n++;
    x.credits += r.award!.credits;
    x.students.add(r.student);
    byProg.set(k, x);
  }
  return {
    id: 'inventory',
    title: `SUNY credit for prior learning inventory, ${year}`,
    note: `Source PLA, method ICPL (individualized assessment). The SUNY inventory is due 15 January ${year + 1}. Values from the public-data snapshot of ${RETRIEVED}.`,
    rows: [['Program', 'Source', 'Method', 'Awards', 'Students', 'Credits'], ...[...byProg].map(([k, v]) => [k, 'PLA', 'ICPL', v.n, v.students.size, v.credits]), ['All', 'PLA', 'ICPL', aw.length, new Set(aw.map((r) => r.student)).size, aw.reduce((t, r) => t + r.award!.credits, 0)]],
  };
}

export function usage(db: Db): Report {
  return { id: 'usage', title: 'Usage counts', note: 'Counts only; no content and no person is recorded here.', rows: [['What', 'Times'], ...Object.entries(db.usage).sort((a, b) => b[1] - a[1])] };
}

export function allReports(db: Db, now: Date): Report[] {
  return [byStage(db, now), evaluatorLoad(db, now), awardRates(db, db.settings.minGroup), agreement(db), registrarSends(db), inventory(db, now.getUTCFullYear()), usage(db)];
}

export const csv = (r: Report): string => toCsv(r.rows);
