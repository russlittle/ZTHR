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
 *              after the last lay?) and once with each ratchet run in turn failing, with every run after it (does a
 *              failure stop the commit, wherever it happens?). Anything written in the workspace since the last ratchet
 *              passed counts as laid, however it was written (a redirect, a merge, a program); a shell without -e
 *              (bash {0}) runs as written.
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
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
import { readsOf } from './expr.ts';
import { baseline, eventsOf, expandLocalActions, parseWorkflow, readsWholeContext, settingsOf, simulate, allSet, type SimResult, type Workflow } from './actions-sim.ts';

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
  /** The repository the workflow lives in, so local composite actions are read and inlined. */
  readonly repo?: string;
}

/**
 * Settings a workflow may lack by design, each with the reason it is safe to go without. Everything else a workflow
 * reads must, when missing, end the run red.
 */
export const OPTIONAL_SETTINGS: Readonly<Record<string, string>> = {
  'vars.ZTHR_PERSON_KEYS': 'the person-signed judge falls back to control/people.json at the base when it is unset (intent/src/governance/goalposts.ts, gather)',
};

function read(name: string, text: string, o: Options = {}): Workflow | Finding {
  try {
    const wf = parseWorkflow(text);
    return o.repo ? expandLocalActions(wf, (p) => (existsSync(join(o.repo!, p)) ? readFileSync(join(o.repo!, p), 'utf8') : null)) : wf;
  } catch (e) {
    return { workflow: name, where: 'the file', rule: 'NOT RUN', why: `cannot be read as a workflow (${(e as Error).message}), so nothing in it can be judged` };
  }
}
const isFinding = (x: Workflow | Finding): x is Finding => 'rule' in x;

/** The NOT RUN rule on one workflow. */
export function notRunFindings(name: string, text: string, o: Options = {}): Finding[] {
  const wf = read(name, text, o);
  if (isFinding(wf)) return [wf];
  const out: Finding[] = [];
  const settings0 = allSet(wf);
  for (const event of eventsOf(wf)) {
    const b0 = baseline(wf, event, settings0, o.dirs);
    for (const x of b0.run.external) out.push({ workflow: name, where: `on ${event}`, rule: 'NOT RUN', why: `${x}, a reusable workflow from outside this repository: what it does without a setting, or whether it runs at all, cannot be judged here` });
    for (const x of b0.run.apiReads) out.push({ workflow: name, where: `on ${event}`, rule: 'NOT RUN', why: `${x} reads a setting through the API, which the workflow never names, so what it does without it cannot be judged: name the setting (vars.X or secrets.X)` });
  }
  for (const whole of readsWholeContext(wf)) out.push({ workflow: name, where: 'the file', rule: 'NOT RUN', why: `reads the whole ${whole} context, so which setting it depends on, and what it does without it, cannot be judged: name each setting` });
  for (const x of scriptReads(wf, o).filter((y) => !/ratchet runs in the background/.test(y.why))) out.push({ workflow: name, where: x.where, rule: 'NOT RUN', why: x.why });
  const settings = allSet(wf);
  // A setting a condition reads decides whether a gate runs at all. With it missing, or set to a value the condition
  // compares against, nothing that reads it may be skipped while the run ends green: a switch that turns a gate
  // off reads as success otherwise.
  const switches = conditionSettings(wf).filter(([k]) => !(k in OPTIONAL_SETTINGS));
  for (const event of eventsOf(wf)) {
    const b = baseline(wf, event, settings, o.dirs);
    for (const [x, values] of switches) {
      for (const v of values) {
        const r = simulate(wf, { event, settings: { ...settings, [x]: v }, ...(v === '' ? { missing: [x] } : {}), assumeOk: b.assumeOk, dirs: o.dirs ?? [] });
        if (r.conclusion === 'failure') continue;
        const readers = readersOf(wf, x);
        const ran = readers.some(([job, key]) => (key === null ? r.jobs[job] !== undefined && r.jobs[job]!.result !== 'skipped' : !!r.jobs[job]?.steps.some((y) => y.key === key && y.ran)));
        if (!ran) out.push({ workflow: name, where: `on ${event}`, rule: 'NOT RUN', why: `with ${x} ${v === '' ? 'missing' : `set to "${v}"`}, nothing that reads it runs (${readers.slice(0, 3).map(([j, k]) => (k === null ? j : `${j}/${k}`)).join(', ')}), and the run ends green: a setting that switches a gate off reads as success` });
      }
    }
    for (const x of settingsOf(wf).filter((k) => !(k in OPTIONAL_SETTINGS))) {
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

const keyOfStep = (s: { id?: string; name?: string; uses?: string }, i: number) => s.id ?? s.name ?? s.uses ?? `step ${i + 1}`;
const SETTING = /^(vars|secrets)\.[A-Za-z0-9_]+$/;

/** Each setting a job or step condition reads (fromJSON and env indirection included), with the values to try it at. */
export function conditionSettings(wf: Workflow): [string, string[]][] {
  const envReads = new Map<string, Set<string>>();
  const settingIn = (v: unknown, bare = false) => [...(typeof v === 'string' ? readsOf(v, bare) : [])].filter((x) => SETTING.test(x) && x !== 'secrets.GITHUB_TOKEN');
  const noteEnv = (env: Record<string, unknown> | undefined) => {
    for (const [k, v] of Object.entries(env ?? {})) for (const x of settingIn(v)) envReads.set(k, new Set([...(envReads.get(k) ?? []), x]));
  };
  noteEnv(wf.env);
  const conds: string[] = [];
  for (const job of Object.values(wf.jobs ?? {})) {
    noteEnv(job.env);
    if (typeof job.if === 'string') conds.push(job.if);
    for (const st of job.steps ?? []) {
      noteEnv(st.env);
      if (typeof st.if === 'string') conds.push(st.if);
    }
  }
  const out = new Map<string, Set<string>>();
  for (const c of conds) {
    const named = new Set(settingIn(c, true));
    for (const [k, xs] of envReads) if (new RegExp(`\\benv\\.${k}\\b|\\benv\\[['"]${k}['"]\\]`).test(c)) xs.forEach((x) => named.add(x));
    const literals = [...c.matchAll(/'((?:[^']|'')*)'/g)].map((m) => m[1]!.replace(/''/g, "'"));
    for (const x of named) out.set(x, new Set([...(out.get(x) ?? []), '', 'true', 'false', '0', '1', '{}', ...literals, `not-${literals[0] ?? 'set'}`]));
  }
  return [...out].map(([k, v]) => [k, [...v]]);
}

/** Everything that reads a setting: jobs whose condition or environment reads it (key null), and steps that do. */
function readersOf(wf: Workflow, x: string): [string, string | null][] {
  const out: [string, string | null][] = [];
  const has = (v: unknown, bare = false): boolean => (typeof v === 'string' ? readsOf(v, bare).has(x) : !!v && typeof v === 'object' && Object.values(v).some((y) => has(y)));
  for (const [id, job] of Object.entries(wf.jobs ?? {})) {
    if (has(job.if, true) || has(job.env) || has(job.with) || has(job.secrets)) out.push([id, null]);
    for (const [i, st] of (job.steps ?? []).entries()) if (has(st.if, true) || has(st.run) || has(st.with) || has(st.env)) out.push([id, keyOfStep(st, i)]);
  }
  if (has(wf.env)) for (const id of Object.keys(wf.jobs ?? {})) out.push([id, null]);
  return out;
}

/**
 * A ratchet whose command or shell may not be the workspace's own: in a job where anything before it changes how a
 * command is found or what a shell or a program loads first (GITHUB_PATH, PATH, BASH_ENV, ENV, LD_PRELOAD,
 * LD_LIBRARY_PATH, NODE_PATH, NODE_OPTIONS), it may be a shim that exits 0.
 */
export function ratchetEnvironment(wf: Workflow): { where: string; why: string }[] {
  const out: { where: string; why: string }[] = [];
  const KEYS = /^(PATH|BASH_ENV|ENV|LD_PRELOAD|LD_LIBRARY_PATH|NODE_PATH|NODE_OPTIONS)$/;
  const TEXT = /GITHUB_PATH|\b(export\s+)?(PATH|BASH_ENV|ENV|LD_PRELOAD|LD_LIBRARY_PATH|NODE_PATH)\s*=/;
  const envKeys = (env: Record<string, unknown> | undefined) => Object.keys(env ?? {}).filter((k) => KEYS.test(k));
  for (const [id, job] of Object.entries(wf.jobs ?? {})) {
    const steps = job.steps ?? [];
    const at = steps.findIndex((st) => typeof st.run === 'string' && /tools\/mutation\/ratchet\.ts/.test(st.run));
    if (at < 0) continue;
    const touched = [...envKeys(wf.env), ...envKeys(job.env)];
    for (const [i, st] of steps.slice(0, at + 1).entries()) {
      touched.push(...envKeys(st.env));
      const run = typeof st.run === 'string' ? (i === at ? st.run.slice(0, st.run.search(/tools\/mutation\/ratchet\.ts/)) : st.run) : '';
      const m = TEXT.exec(run);
      if (m) touched.push(m[0].trim());
    }
    if (touched.length) out.push({ where: `${id}/${keyOfStep(steps[at]!, at)}`, why: `the ratchet runs after ${[...new Set(touched)].slice(0, 3).join(', ')} changed how its command is found or what loads first, so it may not be the ratchet` });
  }
  return out;
}

/** Strings joined to hide a word ('vari' + 'ables', ['vari', 'ables'].join('')), put back together. */
const joined = (t: string) => t.replace(/(['"`])\s*\+\s*(['"`])/g, '').replace(/(['"`])\s*,\s*(['"`])/g, '');
const SETTINGS_API = /\bgh\s+(variable|secret)\b|actions\/(variables|secrets)|environments\/[^\s'"`]*\/(variables|secrets)/;
const REACHES_API = /api\.github\.com|\/repos\/|\bgh\s+api\b|\boctokit\b|\bGITHUB_API_URL\b/i;
const HIDDEN = /\batob\s*\(|Buffer\.from\(\s*['"`][A-Za-z0-9+/=]{8,}['"`]\s*,\s*['"`]base64|base64\s+(-d|--decode)|b64decode|decodebytes|decode64|decode_base64|MIME::Base64|unhexlify|fromhex|codecs\.decode|rot13|pack\(\s*['"]H|fromCharCode\(\s*\d+\s*(,\s*\d+\s*){2,}|\beval\s*\(|new\s+Function\b|(\\x[0-9a-f]{2}){3,}|(\\u00[0-9a-f]{2}){3,}/i;

/**
 * Scripts a workflow runs, from the repository or inline (node -e, python -c), that read a setting through the API:
 * literally, with its path split to hide it, or with the request hidden (an encoded string, eval) where the API is
 * reached at all. What such a script does without the setting cannot be judged: NOT RUN. A ratchet sent to the
 * background is found here too: nothing after it waits for its result.
 */
export function scriptReads(wf: Workflow, o: Options = {}): { where: string; why: string }[] {
  const out: { where: string; why: string }[] = [];
  const seen = new Set<string>();
  const read = (rel: string): string | null => {
    if (!o.repo) return null;
    const p = join(o.repo, normalize(rel).replace(/^(\.\/)+/, ''));
    try {
      return existsSync(p) && statSync(p).isFile() ? readFileSync(p, 'utf8') : null;
    } catch {
      return null;
    }
  };
  // A script and what it imports from the repository, a few levels deep.
  const textOf = (rel: string, depth = 3): string => {
    const t = read(rel);
    if (t === null || depth === 0) return t ?? '';
    const near = [...t.matchAll(/(?:from|import|require)\s*\(?\s*['"](\.{1,2}\/[^'"]+)['"]/g)].map((m) => normalize(join(dirname(rel), m[1]!)));
    return [t, ...near.filter((n) => !seen.has(n) && seen.add(n)).map((n) => textOf(n, depth - 1))].join('\n');
  };
  const judge = (where: string, what: string, text: string, literal = false) => {
    const t = joined(text);
    // A word in prose (a comment, a message) is not a request: the setting's name must be a string of its own, or a
    // path segment, where the API is reached.
    const code = t.split('\n').filter((l) => !/^\s*(#|\/\/|\*)/.test(l)).join('\n');
    if (SETTINGS_API.test(code) || (!literal && REACHES_API.test(code) && /(['"`/])(variables|secrets)(['"`/])/.test(code.replace(/\$\{\{[^}]*\}\}/g, '')))) out.push({ where, why: `${what} reads a setting through the API, which the workflow never names, so what it does without it cannot be judged: name the setting (vars.X or secrets.X)` });
    else if (REACHES_API.test(code) && HIDDEN.test(code)) out.push({ where, why: `${what} reaches the API with what it asks for hidden (an encoded string, eval), so which setting it reads cannot be judged` });
  };
  const INLINE = /\b(?:node|python3?|deno|bun|ruby|perl)\s+(?:-[a-zA-Z-]+\s+)*(?:-e|-c|--eval|-p|--print)\s+("(?:[^"\\]|\\.)*"|'[^']*')/g;
  for (const [id, job] of Object.entries(wf.jobs ?? {})) {
    for (const [i, st] of (job.steps ?? []).entries()) {
      if (typeof st.run !== 'string') continue;
      const where = `${id}/${keyOfStep(st, i)}`;
      // A script the step runs: in a command's place, or given to a shell or an interpreter (not one named in a message).
      // In any language, or none named: a file of the repository in a command's place, or given to an interpreter.
      for (const m of st.run.matchAll(/(?:^|[;&|]|\$\(|\b(?:bash|sh|zsh|dash|node|python3?|deno|bun|tsx|ts-node|ruby|perl|php|lua|Rscript|pwsh|source|exec|\.)\s+(?:-[\w-]+(?:=\S+)?\s+)*)\s*((?:\.{0,2}\/)?[\w.-]+(?:\/[\w.-]+)*\.[A-Za-z0-9]+|\.{0,2}\/[\w.-]+(?:\/[\w.-]+)*)(?![\w./-])/gm)) {
        seen.clear();
        const t = textOf(m[1]!);
        if (t) judge(where, `the script ${m[1]}`, t);
      }
      for (const m of st.run.matchAll(INLINE)) judge(where, 'an inline script', m[1]!);
      judge(where, 'the step', st.run.replace(INLINE, ''), true);
      if (/tools\/mutation\/ratchet\.ts[^\n;&|]*&(?!&)/.test(st.run)) out.push({ where, why: 'the ratchet runs in the background, so nothing after it waits for its result' });
    }
  }
  const dedupe = new Set<string>();
  return out.filter((x) => !dedupe.has(x.where + x.why) && dedupe.add(x.where + x.why));
}


/** The RATCHET rule on one workflow. */
export function ratchetFindings(name: string, text: string, o: Options = {}): Finding[] {
  const wf = read(name, text, o);
  if (isFinding(wf)) return [wf];
  const out: Finding[] = [];
  for (const x of scriptReads(wf, o).filter((y) => /ratchet runs in the background/.test(y.why))) out.push({ workflow: name, where: x.where, rule: 'RATCHET', why: x.why });
  for (const x of ratchetEnvironment(wf)) out.push({ workflow: name, where: x.where, rule: 'RATCHET', why: x.why });
  const settings = allSet(wf);
  for (const event of eventsOf(wf)) {
    const b = baseline(wf, event, settings, o.dirs);
    for (const c of badCommits(b.run)) out.push({ workflow: name, where: `on ${event}, ${c.job}/${c.step}`, rule: 'RATCHET', why: `${c.what} can publish after certificates may have changed, with no ratchet passed on them since` });
    // Every ratchet in turn is the one that fails (and every one after it, on the same certificates): a failure
    // swallowed in a later step is reached even when an earlier ratchet passes.
    for (let k = 1; k <= Math.max(1, b.run.ratchets); k++) {
      const red = simulate(wf, { event, settings, ratchetFrom: k, assumeOk: b.assumeOk, dirs: o.dirs ?? [] });
      for (const c of badCommits(red)) out.push({ workflow: name, where: `on ${event}, ${c.job}/${c.step}`, rule: 'RATCHET', why: `${c.what} can still publish when the ratchet fails${k > 1 ? ` (from its ${k}th run)` : ''}: a score that fell becomes the next baseline` });
    }
  }
  const seen = new Set<string>();
  return out.filter((f) => !seen.has(f.where + f.why) && seen.add(f.where + f.why));
}

export const findings = (name: string, text: string, o: Options = {}): Finding[] => [...notRunFindings(name, text, o), ...ratchetFindings(name, text, o)];
