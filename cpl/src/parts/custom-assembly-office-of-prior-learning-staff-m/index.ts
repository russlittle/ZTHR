/**
 * The Office of Prior Learning desk, on one screen: check that a request is complete, post the assessment fee
 * (only that it was posted and whether it is paid: never payment details, never per credit), and assign an
 * evaluator, with the recommended one first and why: closest subject, qualified at the level, lightest load, no
 * conflict of interest, and not already holding too much credit for this student.
 */
import type { Level } from '../custom-assembly-the-curricular-map-is-the-source/index.ts';
import { FEE, PER_EVALUATOR_PER_STUDENT } from '../custom-assembly-follows-suny-policy-2023-8-cael-/index.ts';

export interface Evaluator {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly disciplines: readonly string[];
  readonly qualifiedLevel: Level;
  readonly trained: boolean;
  /** Students this evaluator has a declared conflict of interest with. */
  readonly conflicts: readonly string[];
}

export interface Fee {
  /** The assessment fee, for the service; the same whatever credit is awarded. */
  readonly amount: number;
  readonly postedAt: string;
  readonly paid: boolean;
  readonly paidAt?: string;
}

export interface Completeness {
  readonly ok: boolean;
  readonly items: readonly { readonly label: string; readonly ok: boolean }[];
}

export function checkComplete(r: { essayWords: number; evidence: number; courses: number; mentorApproved: boolean; title: string }): Completeness {
  const items = [
    { label: 'The learning description is written (at least 100 words)', ok: r.essayWords >= 100 },
    { label: 'At least one piece of evidence is attached', ok: r.evidence > 0 },
    { label: 'At least one course or area of learning is named', ok: r.courses > 0 },
    { label: 'A title is proposed', ok: r.title.trim().length > 0 },
    { label: 'The faculty mentor has approved it', ok: r.mentorApproved },
  ];
  return { ok: items.every((i) => i.ok), items };
}

/** The flat iCPL fee, charged when the request is accepted, nonrefundable once accepted: never per credit. */
export const ASSESSMENT_FEE = FEE.value;

export function postFee(at: Date, amount = ASSESSMENT_FEE): Fee {
  return { amount, postedAt: at.toISOString(), paid: false };
}

export function markPaid(f: Fee, at: Date): Fee {
  return { ...f, paid: true, paidAt: at.toISOString() };
}

export interface Candidate {
  readonly evaluator: Evaluator;
  readonly load: number;
  readonly eligible: boolean;
  readonly reasons: readonly string[];
  readonly score: number;
  readonly recommended: boolean;
}

export interface MatchInput {
  readonly student: string;
  readonly disciplines: readonly string[];
  readonly level: Level;
  /** Open requests each evaluator holds. */
  readonly load: Readonly<Record<string, number>>;
  /** Credit each evaluator has already assessed for this student. */
  readonly creditForStudent?: Readonly<Record<string, number>>;
  readonly maxCreditPerStudent?: number;
  readonly maxLoad?: number;
}

/** Evaluators ranked for one request: the ineligible last, each with the reasons. */
export function rankEvaluators(evaluators: readonly Evaluator[], m: MatchInput): Candidate[] {
  const maxLoad = m.maxLoad ?? 8;
  const maxCredit = m.maxCreditPerStudent ?? PER_EVALUATOR_PER_STUDENT.value;
  const ranked = evaluators.map((e) => {
    const reasons: string[] = [];
    let eligible = true;
    const subject = e.disciplines.filter((d) => m.disciplines.includes(d)).length;
    const load = m.load[e.id] ?? 0;
    if (e.conflicts.includes(m.student)) { eligible = false; reasons.push('conflict of interest declared'); }
    if (!e.trained) { eligible = false; reasons.push('not yet trained as an assessor'); }
    if (m.level === 'advanced' && e.qualifiedLevel !== 'advanced') { eligible = false; reasons.push('not qualified to teach at the advanced level'); }
    if ((m.creditForStudent?.[e.id] ?? 0) >= maxCredit) { eligible = false; reasons.push('already assessed the most credit allowed for this student'); }
    if (load >= maxLoad) { eligible = false; reasons.push(`holds ${load} requests, the most allowed`); }
    if (subject) reasons.push(`subject: ${e.disciplines.filter((d) => m.disciplines.includes(d)).join(', ')}`);
    else reasons.push('no matching subject');
    reasons.push(`${load} open`);
    if (eligible && !e.conflicts.includes(m.student)) reasons.push('no conflict');
    return { evaluator: e, load, eligible: eligible && subject > 0, reasons, score: (eligible && subject > 0 ? 1000 : 0) + subject * 100 - load };
  });
  ranked.sort((a, b) => b.score - a.score || a.evaluator.name.localeCompare(b.evaluator.name));
  return ranked.map((c, i) => ({ ...c, recommended: i === 0 && c.eligible }));
}

/** Assigning: refused to anyone ineligible for the request. */
export function assign(c: Candidate, conflictDeclared: boolean, at: Date): { evaluator: string; at: string; conflictDeclared: boolean } {
  if (!c.eligible) throw new Error(`${c.evaluator.name} cannot be assigned: ${c.reasons[0]}`);
  if (conflictDeclared) throw new Error(`${c.evaluator.name} declared a conflict of interest`);
  return { evaluator: c.evaluator.id, at: at.toISOString(), conflictDeclared };
}
