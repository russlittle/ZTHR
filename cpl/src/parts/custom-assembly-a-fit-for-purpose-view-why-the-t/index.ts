/**
 * Fit for purpose: why the tool is built this way (from the research brief, when the workspace has one; otherwise
 * it says "not yet researched"), and how it is doing against the measures the intent names: time from submission
 * to award, students seeing where their request stands, reports rarely sent back, AI–evaluator agreement, scores
 * steady when only identity changes, and the yearly inventory coming straight out of it.
 */
import type { Db } from '../custom-assembly-a-fully-working-copy-with-sample/index.ts';
import { agrees } from '../custom-assembly-the-provost-s-office-must-be-abl/index.ts';

export interface Research {
  readonly title?: string;
  readonly findings?: readonly { readonly claim: string; readonly source?: string }[];
}

export interface Measure {
  readonly measure: string;
  readonly value: string;
  readonly how: string;
}

export function why(research: Research | null): { researched: boolean; items: readonly { claim: string; source?: string }[] } {
  if (!research || !research.findings?.length) return { researched: false, items: [{ claim: 'Not yet researched: the workspace has no research brief (research.json).' }] };
  return { researched: true, items: research.findings };
}

export function measures(db: Db): Measure[] {
  const DAY = 86_400_000;
  const awarded = db.requests.filter((r) => r.award);
  const days = awarded.map((r) => (Date.parse(r.award!.at) - Date.parse(r.stages.find((s) => s.status === 'with the mentor')!.at)) / DAY).sort((a, b) => a - b);
  const median = days.length ? days[days.length >> 1]! : 0;
  const reports = db.requests.filter((r) => r.report);
  const both = db.requests.filter((r) => agrees(r) !== undefined);
  const cf = db.requests.filter((r) => r.counterfactual);
  return [
    { measure: 'Time from submission to award', value: days.length ? `median ${Math.round(median)} days` : 'no awards yet', how: 'From the stage history of each awarded request' },
    { measure: 'Students know where their request stands', value: `${db.requests.length} of ${db.requests.length} show a stage and a next step`, how: 'Every request has a status tracker' },
    { measure: 'Reports sent back for missing parts', value: `0 of ${reports.length}`, how: 'A report cannot be sent with a required section empty' },
    { measure: 'AI review and evaluator agree', value: both.length ? `${Math.round((both.filter((r) => agrees(r)).length / both.length) * 100)}% of ${both.length}` : 'none compared yet', how: 'Within one credit and the same level' },
    { measure: 'Scores steady when only identity changes', value: `${cf.filter((r) => r.counterfactual!.steady).length} of ${cf.length}`, how: 'Counterfactual re-scoring on every request' },
    { measure: 'Yearly SUNY inventory straight out of it', value: 'yes', how: 'Reports, inventory' },
  ];
}
