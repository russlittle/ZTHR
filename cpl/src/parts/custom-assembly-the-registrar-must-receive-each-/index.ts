/**
 * The registrar receives each award once, with every field Banner needs, and confirms it back. With the Banner
 * connection off (the UAT), the award goes as a form with every field the registrar keys in (the sis-connector
 * block's registrar form), downloadable and printable, and the registrar marks it keyed. With the connection on,
 * the same record goes as JSON (the sis-connector mapping) under one idempotency key. Credit the committee has not
 * awarded is never recorded.
 */
import { checkAward, mapAward, registrarForm, type Award as SisAward, type RegistrarForm } from '../../../../intent/blocks/sis-connector/index.ts';
import type { Award } from '../custom-assembly-only-the-faculty-committee-award/index.ts';

export interface Keyed {
  readonly by: string;
  readonly at: string;
  readonly key: string;
}

export function sisAward(a: Award, universityId: string): SisAward {
  return { id: a.id, student: universityId, title: a.title, credits: a.credits, level: a.level, liberalArts: a.liberalArts, ...(a.genEd ? { genEd: a.genEd } : {}), placement: a.placement, term: a.term, source: a.source, method: a.method };
}

/** The idempotency key for an award: the same award always gives the same key. */
export const keyOf = (a: Award): string => `cpl-award-${a.id}`;

export function form(a: Award, universityId: string, studentName: string): RegistrarForm & { student: string } {
  const s = sisAward(a, universityId);
  const problems = checkAward(s);
  if (problems.length) throw new Error(`the award cannot go to the registrar: ${problems.map((p) => p.message).join('; ')}`);
  return { ...registrarForm(s, keyOf(a), { signers: ['Office of Prior Learning', 'Registrar, keyed into Banner'], notice: a.transferNotice }), student: studentName };
}

/** The JSON that would go to Banner when the connection is on. */
export function bannerRecord(a: Award, universityId: string): { key: string; body: Record<string, unknown> } {
  return { key: keyOf(a), body: mapAward(sisAward(a, universityId), { constants: { 'source.system': 'cpl' } }) };
}

/** The registrar marks the award keyed: only an award the committee made, and only once. */
export function markKeyed(a: Award | undefined, existing: Keyed | undefined, by: { id: string; role: string }, at: Date): Keyed {
  if (by.role !== 'registrar') throw new Error('only the registrar records credit');
  if (!a) throw new Error('the committee has not awarded this credit: nothing to record');
  if (a.decision.byRole !== 'committee') throw new Error('the committee has not awarded this credit');
  if (existing) throw new Error(`already keyed on ${existing.at.slice(0, 10)}: each award is recorded once`);
  return { by: by.id, at: at.toISOString(), key: keyOf(a) };
}
