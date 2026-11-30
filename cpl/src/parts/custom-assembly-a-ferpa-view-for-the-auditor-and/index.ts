/**
 * The FERPA view, for the auditor and the provost: every disclosure of a student's record (who, when, why), every
 * model call with its leak-check result proving no identity went out, and the provider agreements on file.
 */
import type { Entry } from '../../../../intent/blocks/audit/index.ts';
import type { Db } from '../custom-assembly-a-fully-working-copy-with-sample/index.ts';

export interface Disclosure {
  readonly n: number;
  readonly at: string;
  readonly who: string;
  readonly request: string;
  readonly what: string;
  readonly why: string;
}

export interface ModelCall {
  readonly request: string;
  readonly at: string;
  readonly seats: readonly string[];
  readonly promptHash: string;
  readonly passagesSent: number;
  readonly identityFieldsSent: number;
  readonly leakOk: boolean;
  readonly counterfactualSteady?: boolean;
}

export function disclosures(entries: readonly Entry[]): Disclosure[] {
  return entries.filter((e) => e.sensitivity).map((e) => ({ n: e.n, at: e.at, who: e.actor, request: e.target, what: e.action === 'identity.view' ? 'student identity, for the interview' : e.action === 'record.view' ? 'full record' : e.action, why: e.reason ?? '' }));
}

export function modelCalls(entries: readonly Entry[]): ModelCall[] {
  return entries
    .filter((e) => e.action === 'ai.review')
    .map((e) => {
      const d = (e.detail ?? {}) as { seats?: string[]; promptHash?: string; passagesSent?: number; identityFieldsSent?: number; leakOk?: boolean; counterfactualSteady?: boolean };
      return { request: e.target, at: e.at, seats: d.seats ?? [], promptHash: d.promptHash ?? '', passagesSent: d.passagesSent ?? 0, identityFieldsSent: d.identityFieldsSent ?? 0, leakOk: d.leakOk === true, ...(d.counterfactualSteady === undefined ? {} : { counterfactualSteady: d.counterfactualSteady }) };
    });
}

/** Re-proves, from the stored passages, that no identifier of the student is in what the models were sent. */
export function reprove(db: Db): { request: string; ok: boolean }[] {
  return db.requests
    .filter((r) => r.ai)
    .map((r) => {
      const s = db.students.find((x) => x.id === r.student)!;
      const sent = (r.passages ?? []).map((p) => p.text).join(' ').toLowerCase();
      const ids = [s.name, ...s.name.split(' '), s.universityId, s.email, s.employer].map((x) => x.toLowerCase());
      return { request: r.id, ok: !ids.some((x) => x.length > 2 && new RegExp(`(?<![a-z0-9])${x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![a-z0-9])`).test(sent)) };
    });
}
