/**
 * The student's story: the essay in their own words, evidence of what they learned (documents, certificates, work
 * samples, letters: a name, a kind and a description), the program they want to start and the courses it might
 * count toward, and a proposed title, credits, level and liberal arts status. Prompts help them say what they
 * learned, not only what they did. Before it goes to the mentor, it says plainly what is still missing.
 */
export const PROMPTS = ['What problems did you learn to solve?', 'What would you teach someone new?', 'How do you know it worked?'] as const;

export const EVIDENCE_KINDS = ['document', 'certificate', 'work sample', 'letter', 'other'] as const;
export type EvidenceKind = (typeof EVIDENCE_KINDS)[number];

export interface Evidence {
  readonly name: string;
  readonly kind: EvidenceKind;
  readonly description: string;
  readonly at: string;
}

export function evidence(name: string, kind: string, description: string, at: Date): Evidence {
  if (!name.trim()) throw new Error('give the evidence a name');
  if (!(EVIDENCE_KINDS as readonly string[]).includes(kind)) throw new Error(`the kind is one of: ${EVIDENCE_KINDS.join(', ')}`);
  return { name: name.trim(), kind: kind as EvidenceKind, description: description.trim(), at: at.toISOString() };
}

export interface Draft {
  readonly words: number;
  readonly evidence: number;
  readonly courses: number;
  readonly title: string;
  readonly credits: number;
}

/** What is still missing before it can go to the mentor; empty when ready. */
export function missing(d: Draft): string[] {
  const out: string[] = [];
  if (d.words < 100) out.push(`your learning description (${d.words} of at least 100 words)`);
  if (!d.evidence) out.push('at least one piece of evidence');
  if (!d.courses) out.push('a course or area of learning it might count toward');
  if (!d.title.trim()) out.push('a title for the learning');
  if (!(d.credits > 0)) out.push('the credits you are asking for');
  return out;
}
