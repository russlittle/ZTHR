/**
 * Every form the next step needs, as real Word documents (the docx-write block): the student's request, the
 * evaluator's recommendation report (which cannot be produced without every required section), the committee
 * decision, the award notice with the notice that credit may not transfer, the fee notice, the appeal form, and the
 * registrar's form with every field and signature lines. Headings are real headings and tables have header rows,
 * so each form reads well with a screen reader.
 */
import { docxWrite, type Block } from '../../../../intent/blocks/docx-write/index.ts';
import type { RegistrarForm } from '../../../../intent/blocks/sis-connector/index.ts';

export interface ReportSections {
  readonly request: string;
  readonly title: string;
  readonly methods: string;
  readonly elements: readonly string[];
  readonly credits: number;
  readonly level: string;
  readonly levelWhy: string;
  readonly liberalArts: boolean;
  readonly liberalArtsWhy: string;
  readonly interview: string;
  readonly evaluator: string;
  readonly scores: readonly { readonly criterion: string; readonly level: string; readonly passages: string }[];
}

/** The required sections still empty; a report with any is not ready to send. */
export function missingSections(r: ReportSections): string[] {
  const out: string[] = [];
  if (!r.title.trim()) out.push('title');
  if (!r.methods.trim()) out.push('methods used');
  if (!r.elements.length) out.push('elements of learning');
  if (!(r.credits >= 0)) out.push('credits');
  if (r.level === 'advanced' && !r.levelWhy.trim()) out.push('justification for advanced level');
  if (r.liberalArts && !r.liberalArtsWhy.trim()) out.push('justification for liberal arts status');
  if (!r.interview.trim()) out.push('interview notes');
  return out;
}

const meta = (title: string, at: Date) => ({ title, language: 'en-US', created: at, author: 'SUNY Empire Credit for Prior Learning (UAT, sample data)', size: 'Letter' as const });

export function recommendationReport(r: ReportSections, at: Date): Uint8Array {
  const missing = missingSections(r);
  if (missing.length) throw new Error(`the report cannot be produced without: ${missing.join(', ')}`);
  const blocks: Block[] = [
    { h: 'Credit recommendation report' },
    { p: [{ text: 'Request ', bold: true }, r.request, '  ·  sample data, UAT'] },
    { h: 'Title', level: 2 }, { p: r.title },
    { h: 'Methods used', level: 2 }, { p: r.methods },
    { h: 'Elements of learning', level: 2 }, { list: [...r.elements] },
    { h: 'Rubric scores', level: 2 },
    { table: [['Criterion', 'Level', 'Passages'], ...r.scores.map((s) => [s.criterion, s.level, s.passages])], header: true, caption: 'Blind score, recorded before the student was identified' },
    { h: 'Credit', level: 2 }, { field: 'Credits', value: String(r.credits) }, { field: 'Level', value: r.level },
    ...(r.levelWhy ? [{ p: `Why this level: ${r.levelWhy}` }] : []),
    { field: 'Liberal arts and sciences', value: r.liberalArts ? 'Yes' : 'No' },
    ...(r.liberalArtsWhy ? [{ p: `Why: ${r.liberalArtsWhy}` }] : []),
    { h: 'Interview', level: 2 }, { p: r.interview },
    { field: 'Evaluator', value: r.evaluator }, { field: 'Signature and date', lines: 1 },
  ];
  return docxWrite(blocks, meta(`Credit recommendation report ${r.request}`, at));
}

export function registrarDocx(f: RegistrarForm & { student: string }, at: Date): Uint8Array {
  return docxWrite(
    [
      { h: f.title },
      { p: 'The Banner connection is off at this campus, so the award goes as this form. Sample data, UAT.' },
      { field: 'Student', value: f.student },
      { table: [['Field', 'Value'], ...f.fields.map((x) => [x.label, x.value])], header: true, caption: 'Every field the registrar keys into Banner' },
      ...(f.notice ? [{ p: f.notice }] : []),
      ...f.signatures.flatMap((s) => [{ field: `${s.role}: name`, lines: 1 }, { field: `${s.role}: signature and date`, lines: 1 }]),
    ],
    meta(`${f.title} ${f.key}`, at),
  );
}

export interface Notice {
  readonly kind: 'request' | 'decision' | 'award' | 'fee' | 'appeal';
  readonly request: string;
  readonly to: string;
  readonly lines: readonly (readonly [string, string])[];
  readonly body: readonly string[];
}

const TITLES: Record<Notice['kind'], string> = { request: 'Credit for prior learning request', decision: 'Faculty committee decision', award: 'Award notice', fee: 'Assessment fee notice', appeal: 'Student academic appeal' };

export function noticeDocx(n: Notice, at: Date): Uint8Array {
  const blocks: Block[] = [{ h: TITLES[n.kind] }, { p: `Request ${n.request} · sample data, UAT` }, { field: 'To', value: n.to }, ...n.lines.map(([field, value]) => ({ field, value })), ...n.body.map((p) => ({ p }))];
  if (n.kind === 'appeal') blocks.push({ field: 'What you are appealing and why', lines: 6 }, { field: 'Signature and date', lines: 1 });
  return docxWrite(blocks, meta(`${TITLES[n.kind]} ${n.request}`, at));
}

export const noticeTitle = (k: Notice['kind']): string => TITLES[k];
