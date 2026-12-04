/**
 * Every form the next step needs, as real Word documents (the docx-write block): the student's request, the
 * evaluator's recommendation report (which cannot be produced without every required section), the committee
 * decision, the award notice with the notice that credit may not transfer, the fee notice, the appeal form, and the
 * registrar's form with every field and signature lines. Headings are real headings and tables have header rows,
 * so each form reads well with a screen reader.
 */
import { docxWrite, type Block } from '../../../../intent/blocks/docx-write/index.ts';
import type { RegistrarForm } from '../../../../intent/blocks/sis-connector/index.ts';

/** The evaluator report's required sections, as SUNY Empire publishes them (see the policy part for the sources). */
export interface ReportSections {
  readonly request: string;
  readonly title: string;
  readonly methods: string;
  readonly source: string;
  readonly elements: readonly string[];
  readonly credits: number;
  readonly creditsWhy: string;
  readonly level: string;
  readonly levelWhy: string;
  readonly liberalArts: boolean;
  readonly liberalArtsWhy: string;
  readonly genEd: string;
  readonly genEdWhy: string;
  readonly redundancy: string;
  readonly qualifications: string;
  readonly interview: string;
  readonly evaluator: string;
  readonly scores: readonly { readonly criterion: string; readonly level: string; readonly passages: string }[];
}

/** The required sections still empty; a report with any is not ready to send. */
export function missingSections(r: ReportSections): string[] {
  const out: string[] = [];
  if (!r.methods.trim()) out.push('evaluation methods used');
  if (!r.source.trim()) out.push('source of the learning');
  if (!r.elements.length) out.push('specific elements of college-level knowledge');
  if (r.level === 'advanced' && !r.levelWhy.trim()) out.push('justification for advanced level');
  if (r.liberalArts && !r.liberalArtsWhy.trim()) out.push('justification for liberal arts and sciences placement');
  if (r.genEd.trim() && !r.genEdWhy.trim()) out.push('justification for SUNY General Education fit');
  if (!r.title.trim()) out.push('title describing the learning');
  if (!(r.credits >= 0) || !r.creditsWhy.trim()) out.push('recommended credit with its justification');
  if (!r.interview.trim()) out.push('the real-time interview');
  return out;
}

const meta = (title: string, at: Date) => ({ title, language: 'en-US', created: at, author: 'SUNY Empire Credit for Prior Learning (UAT, sample data)', size: 'Letter' as const });

export function recommendationReport(r: ReportSections, at: Date): Uint8Array {
  const missing = missingSections(r);
  if (missing.length) throw new Error(`the report cannot be produced without: ${missing.join(', ')}`);
  const blocks: Block[] = [
    { h: 'Credit recommendation report' },
    { p: [{ text: 'Request ', bold: true }, r.request, '  ·  sample data, UAT'] },
    { h: 'Title describing the learning', level: 2 }, { p: r.title },
    { h: 'Evaluation methods used', level: 2 }, { p: r.methods },
    { h: 'Source of the learning', level: 2 }, { p: r.source },
    { h: 'Specific elements of college-level knowledge demonstrated', level: 2 }, { list: [...r.elements] },
    { h: 'Rubric scores', level: 2 },
    { table: [['Criterion', 'Level', 'Passages'], ...r.scores.map((s) => [s.criterion, s.level, s.passages])], header: true, caption: 'Blind score, recorded before the student was identified' },
    { h: 'Level', level: 2 }, { field: 'Level', value: r.level },
    ...(r.levelWhy ? [{ p: `Why this level: ${r.levelWhy}` }] : []),
    { h: 'Liberal arts and sciences placement', level: 2 }, { field: 'Liberal arts and sciences', value: r.liberalArts ? 'Yes' : 'No' },
    ...(r.liberalArtsWhy ? [{ p: `Why: ${r.liberalArtsWhy}` }] : []),
    { h: 'SUNY General Education fit', level: 2 }, { field: 'General Education', value: r.genEd || 'None' },
    ...(r.genEdWhy ? [{ p: `Why: ${r.genEdWhy}` }] : []),
    { h: 'Redundancy with other degree plan components', level: 2 }, { p: r.redundancy || 'None found' },
    { h: 'Recommended credit', level: 2 }, { field: 'Semester-hour credits', value: String(r.credits) }, { p: `Justification: ${r.creditsWhy}` },
    ...(r.qualifications ? [{ h: 'Evaluator qualifications', level: 2 }, { p: r.qualifications }] : []),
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

/** How notices reach people in this copy, said plainly wherever a message might be expected. */
export const NOTICE_DELIVERY = 'This copy sends no messages: every notice is a Word document that a person sends, to someone who has agreed to be contacted, at a time that suits them.';

export const noticeTitle = (k: Notice['kind']): string => TITLES[k];
