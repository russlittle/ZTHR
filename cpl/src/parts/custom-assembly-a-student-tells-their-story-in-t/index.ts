/**
 * The student's story: the essay in their own words, evidence of what they learned (documents, certificates, work
 * samples, letters: a name, a kind and a description), the program they want to start and the courses it might
 * count toward, and a proposed title, credits, level and liberal arts status. Prompts help them say what they
 * learned, not only what they did. Before it goes to the mentor, it says plainly what is still missing.
 */
export type Lang = 'en' | 'es';

export const PROMPTS: Readonly<Record<Lang, readonly string[]>> = {
  en: ['What problems did you learn to solve?', 'What would you teach someone new?', 'How do you know it worked?'],
  es: ['¿Qué problemas aprendió a resolver?', '¿Qué le enseñaría a alguien nuevo?', '¿Cómo sabe que funcionó?'],
};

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

const MISSING: Readonly<Record<Lang, readonly ((d: Draft) => string)[]>> = {
  en: [(d) => `your learning description (${d.words} of at least 100 words)`, () => 'at least one piece of evidence', () => 'a course or area of learning it might count toward', () => 'a title for the learning', () => 'the credits you are asking for'],
  es: [(d) => `su descripción del aprendizaje (${d.words} de al menos 100 palabras)`, () => 'al menos una prueba de su aprendizaje', () => 'un curso o área de aprendizaje al que podría contar', () => 'un título para el aprendizaje', () => 'los créditos que solicita'],
};

/** What is still missing before it can go to the mentor, in the student's language; empty when ready. */
export function missing(d: Draft, lang: Lang = 'en'): string[] {
  const m = MISSING[lang];
  const checks = [d.words < 100, !d.evidence, !d.courses, !d.title.trim(), !(d.credits > 0)];
  return checks.flatMap((bad, i) => (bad ? [m[i]!(d)] : []));
}
