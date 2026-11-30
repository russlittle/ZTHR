/**
 * Unknown is a state (ZTHR Pattern 9), and a failing ratchet cannot be committed (Pattern 10).
 *
 * A review, a seat, an emulator or a mutation run that did not run has approved nothing. Two-valued tooling turns
 * "did not run" into a green check: a job that only exists to say "not set up" and exits 0, a step that notices a
 * missing credential and lets the rest of the job skip, a ratchet step marked continue-on-error followed by a commit
 * that runs anyway. These rules read the workflows and refuse each shape.
 *
 *   NOT RUN    a job or step that reports a run did not happen must end the run red, never green
 *   RATCHET    a step that commits or pushes measurements (certificates under intent/eval/mutation) must run the
 *              ratchet itself first, under `set -e`, and the ratchet step before it may not be continue-on-error
 *              unless the commit step is gated on its success
 *
 * ```mermaid
 * stateDiagram-v2
 *   [*] --> pass: ran, and held
 *   [*] --> fail: ran, and found a defect
 *   [*] --> not_run: did not run, or could not be read
 *   pass --> release
 *   fail --> blocked
 *   not_run --> blocked: never converted to a pass
 * ```
 */
import { parse } from 'yaml';

export { ratchetVerdict, releasable, type State } from './verdict.ts';

interface Step {
  readonly id?: string;
  readonly name?: string;
  readonly run?: string;
  readonly if?: string;
  readonly uses?: string;
  readonly 'continue-on-error'?: boolean | string;
}
interface Job {
  readonly if?: string;
  readonly steps?: readonly Step[];
  readonly uses?: string;
}

/** Words a step prints when it noticed that nothing ran. */
const NOT_LIVE = /not (?:live|set up|configured|set yet)|skipping\b|is unset|no reviewer ran/i;
/** A job or step condition that is true only when a credential or setting is missing. */
const MISSING = /(vars|secrets)\.[A-Z0-9_]+\s*==\s*''|outputs\.\w+\s*!=\s*'true'|outputs\.present\s*==\s*'false'/;
const failsRed = (s: Step) => /\bexit [1-9]\b/.test(s.run ?? '');

export interface Finding {
  readonly workflow: string;
  readonly where: string;
  readonly rule: 'NOT RUN' | 'RATCHET';
  readonly why: string;
}

/** The NOT RUN rule on one workflow's text. */
export function notRunFindings(name: string, text: string): Finding[] {
  const wf = parse(text) as { jobs?: Record<string, Job> };
  const out: Finding[] = [];
  for (const [jid, job] of Object.entries(wf?.jobs ?? {})) {
    const steps = job.steps ?? [];
    // A whole job that runs only when something is missing: it must end red.
    if (job.if && MISSING.test(job.if) && !steps.some(failsRed)) out.push({ workflow: name, where: `job ${jid}`, rule: 'NOT RUN', why: `runs only when ${job.if.trim()}, and ends green: a run that did not happen reads as success` });
    // A step that notices nothing will run, and lets the job end green.
    for (const s of steps) {
      if (!s.run || !NOT_LIVE.test(s.run) || failsRed(s)) continue;
      const later = steps.slice(steps.indexOf(s) + 1);
      // Only a later step that runs when the thing is missing, and exits red, turns the not-run into a failure.
      const red = later.some((x) => failsRed(x) && MISSING.test(x.if ?? ''));
      if (!red) out.push({ workflow: name, where: `job ${jid}, step ${s.name ?? s.id ?? '(unnamed)'}`, rule: 'NOT RUN', why: 'reports that it did not run, and nothing after it fails the job: a run that did not happen reads as success' });
    }
  }
  return out;
}

const COMMITS = /\bgit (?:commit|push)\b/;
/** Certificates (not the equivalence rulings beside them, which the crew's gate admits one by one). */
const MEASUREMENTS = /intent\/eval\/mutation(?!\/equivalent)/;

/** The RATCHET rule on one workflow's text. */
export function ratchetFindings(name: string, text: string): Finding[] {
  const wf = parse(text) as { jobs?: Record<string, Job> };
  const out: Finding[] = [];
  for (const [jid, job] of Object.entries(wf?.jobs ?? {})) {
    const steps = job.steps ?? [];
    for (const [i, s] of steps.entries()) {
      if (!s.run || !COMMITS.test(s.run) || !MEASUREMENTS.test(s.run)) continue;
      const where = `job ${jid}, step ${s.name ?? s.id ?? i}`;
      const script = s.run;
      const ratchetAt = script.search(/tools\/mutation\/ratchet\.ts/);
      const commitAt = script.search(COMMITS);
      const strict = /set -[a-z]*e/.test(script.slice(0, Math.max(0, ratchetAt)));
      if (ratchetAt < 0 || ratchetAt > commitAt || !strict) out.push({ workflow: name, where, rule: 'RATCHET', why: 'commits certificates without running the ratchet on them first, under set -e: a score that fell becomes the next baseline' });
      for (const r of steps.slice(0, i)) {
        if (!/tools\/mutation\/ratchet\.ts/.test(r.run ?? '')) continue;
        const soft = r['continue-on-error'] === true || r['continue-on-error'] === 'true';
        const gated = r.id && new RegExp(`steps\\.${r.id}\\.outcome\\s*==\\s*'success'|steps\\.${r.id}\\.conclusion\\s*==\\s*'success'`).test(s.if ?? '');
        if (soft && !gated) out.push({ workflow: name, where, rule: 'RATCHET', why: `the ratchet step${r.id ? ` (${r.id})` : ''} is continue-on-error and this commit step is not gated on its success` });
        if (/always\(\)|failure\(\)/.test(s.if ?? '')) out.push({ workflow: name, where, rule: 'RATCHET', why: `commits under "${s.if}", after a ratchet that may have failed` });
      }
    }
  }
  return out;
}

export const findings = (name: string, text: string): Finding[] => [...notRunFindings(name, text), ...ratchetFindings(name, text)];
