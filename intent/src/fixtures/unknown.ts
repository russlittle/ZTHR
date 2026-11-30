/**
 * Unknown is a state (ZTHR Pattern 9), and a failing ratchet cannot be committed (Pattern 10).
 *
 * A review, a seat, an emulator or a mutation run that did not run has approved nothing. Both rules run the workflow
 * (src/fixtures/actions-sim.ts: the YAML parsed, every condition evaluated, every script executed by bash with its
 * programs stubbed) rather than reading its text for shapes:
 *
 *   NOT RUN    with any one variable or secret the workflow reads missing, the run must end red. A green run in
 *              which a step that reads that setting did not run as configured is a run that did not happen, shown
 *              as success.
 *   RATCHET    no commit or push (git's own argument parsing, or a commit action) may happen after certificates are
 *              laid unless a ratchet has passed on them since: run once with every ratchet passing (is it there, and
 *              after the last lay?) and once with every ratchet failing (does a failure stop the commit?).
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
import { baseline, eventsOf, parseWorkflow, settingsOf, simulate, allSet, type SimResult, type Workflow } from './actions-sim.ts';

export { ratchetVerdict, releasable, type State } from './verdict.ts';


export interface Finding {
  readonly workflow: string;
  readonly where: string;
  readonly rule: 'NOT RUN' | 'RATCHET';
  readonly why: string;
}

/** Folders a workflow may cd into, so the simulation does not fail where the runner would not. */
export interface Options {
  readonly dirs?: readonly string[];
}

function read(name: string, text: string): Workflow | Finding {
  try {
    return parseWorkflow(text);
  } catch (e) {
    return { workflow: name, where: 'the file', rule: 'NOT RUN', why: `cannot be read as a workflow (${(e as Error).message}), so nothing in it can be judged` };
  }
}
const isFinding = (x: Workflow | Finding): x is Finding => 'rule' in x;

/** The NOT RUN rule on one workflow. */
export function notRunFindings(name: string, text: string, o: Options = {}): Finding[] {
  const wf = read(name, text);
  if (isFinding(wf)) return [wf];
  const out: Finding[] = [];
  const settings = allSet(wf);
  for (const event of eventsOf(wf)) {
    const b = baseline(wf, event, settings, o.dirs);
    for (const x of settingsOf(wf)) {
      const r = simulate(wf, { event, settings, missing: [x], assumeOk: b.assumeOk, dirs: o.dirs ?? [] });
      if (r.conclusion === 'failure') continue;
      const relied = Object.values(b.run.jobs).flatMap((j) => j.steps.filter((st) => st.ran && st.reads.has(x)));
      if (!relied.length) continue;
      const skipped = relied.filter((st) => !r.jobs[st.job]?.steps.some((y) => y.key === st.key && y.ran));
      out.push({ workflow: name, where: `on ${event}`, rule: 'NOT RUN', why: `with ${x} missing the run ends green, though ${skipped.length ? `${skipped.map((st) => `${st.job}/${st.key}`).slice(0, 3).join(', ')} did not run` : `${relied.map((st) => `${st.job}/${st.key}`).slice(0, 3).join(', ')} ran without it`}: a run that did not happen reads as success` });
    }
  }
  return out;
}

const badCommits = (r: SimResult) => r.commits.filter((c) => c.laid && !c.ratchetPassed);

/** The RATCHET rule on one workflow. */
export function ratchetFindings(name: string, text: string, o: Options = {}): Finding[] {
  const wf = read(name, text);
  if (isFinding(wf)) return [wf];
  const out: Finding[] = [];
  const settings = allSet(wf);
  for (const event of eventsOf(wf)) {
    const b = baseline(wf, event, settings, o.dirs);
    for (const c of badCommits(b.run)) out.push({ workflow: name, where: `on ${event}, ${c.job}/${c.step}`, rule: 'RATCHET', why: `${c.what} after certificates were laid, with no ratchet passed on them since` });
    const red = simulate(wf, { event, settings, ratchet: 'fail', assumeOk: b.assumeOk, dirs: o.dirs ?? [] });
    for (const c of badCommits(red)) out.push({ workflow: name, where: `on ${event}, ${c.job}/${c.step}`, rule: 'RATCHET', why: `${c.what} still happens when the ratchet fails: a score that fell becomes the next baseline` });
  }
  const seen = new Set<string>();
  return out.filter((f) => !seen.has(f.where + f.why) && seen.add(f.where + f.why));
}

export const findings = (name: string, text: string, o: Options = {}): Finding[] => [...notRunFindings(name, text, o), ...ratchetFindings(name, text, o)];
