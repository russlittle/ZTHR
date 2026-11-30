/**
 * A workflow, run without a runner. The YAML is parsed; every job and step condition is evaluated as the runner
 * evaluates it (src/fixtures/expr.ts); every `run:` script is executed by bash itself, with the runner's flags, so
 * quoting, `||`, `if`, subshells, comments and `set -e` mean what they mean to bash. Nothing outside bash runs: every
 * external command (git, node, curl, …) is answered by a stub that records the command and succeeds, unless the
 * scenario says otherwise:
 *
 *   - failCommand: that exact command fails (a planted defect: "this check goes red");
 *   - a step that reads a missing variable or secret runs its programs as refusing (a program handed an empty
 *     setting is assumed to fail closed; a script that checks the setting itself is judged as written);
 *   - ratchet 'fail': tools/mutation/ratchet.ts exits 1.
 *
 * The stub also keeps the measurement state the ratchet rule needs: certificates laid (tools/mutation/adopt.ts,
 * tools/mutation/run.ts, a copy into intent/eval/mutation), whether a ratchet has passed since, and every commit or
 * push (git's own argument parsing: `git -C dir commit`, `git -c k=v push`, a commit action) with that state.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { condition, evaluate, interpolate, parseExpr, readsOf, toStr, truthy, type Scope, type Value } from './expr.ts';

export interface Step {
  readonly id?: string;
  readonly name?: string;
  readonly run?: string;
  readonly uses?: string;
  readonly if?: string | boolean;
  readonly with?: Record<string, unknown>;
  readonly env?: Record<string, unknown>;
  readonly shell?: string;
  readonly 'continue-on-error'?: boolean | string;
}
export interface Job {
  readonly if?: string | boolean;
  readonly needs?: string | readonly string[];
  readonly steps?: readonly Step[];
  readonly uses?: string;
  readonly env?: Record<string, unknown>;
  readonly outputs?: Record<string, string>;
  readonly strategy?: { matrix?: unknown };
  readonly 'continue-on-error'?: boolean | string;
}
export interface Workflow {
  readonly on?: unknown;
  readonly env?: Record<string, unknown>;
  readonly jobs?: Record<string, Job>;
}

export const parseWorkflow = (text: string): Workflow => (parse(text) as Workflow | null) ?? {};

export interface Scenario {
  readonly event: string;
  /** Values of variables and secrets; a name absent from both is unset (''). */
  readonly settings: Readonly<Record<string, string>>;
  /** Settings treated as missing: '' and, for steps that read them, refusing programs. */
  readonly missing?: readonly string[];
  readonly failCommand?: string;
  readonly failUses?: string;
  readonly ratchet?: 'pass' | 'fail';
  /** Folders to create in the simulated workspace, so `cd intent` works. */
  readonly dirs?: readonly string[];
  /**
   * Steps that fail even with every setting present, because the simulation lacks what the runner has (a file an
   * action wrote, a variable it exported). They are taken as succeeding unless this scenario's own defect reaches
   * them: they read a missing setting, run the failing command, or run a failing ratchet. See `baseline`.
   */
  readonly assumeOk?: ReadonlySet<string>;
}

export interface StepRun {
  readonly job: string;
  readonly key: string;
  readonly ran: boolean;
  readonly outcome: 'success' | 'failure' | 'skipped';
  readonly commands: readonly string[];
  readonly reads: ReadonlySet<string>;
}
export interface CommitEvent {
  readonly job: string;
  readonly step: string;
  readonly what: string;
  readonly laid: boolean;
  readonly ratchetPassed: boolean;
}
export interface SimResult {
  readonly conclusion: 'success' | 'failure';
  readonly jobs: Readonly<Record<string, { result: 'success' | 'failure' | 'skipped'; steps: readonly StepRun[] }>>;
  readonly commits: readonly CommitEvent[];
  /** What could not be simulated (an unreadable expression, a step that did not finish): never read as a pass. */
  readonly unknown: readonly string[];
}

const PRELUDE = String.raw`
sim_put() { printf '%s' "$2" > "$SIM_DIR/$1"; }
sim_get() { if [ -e "$SIM_DIR/$1" ]; then printf '%s' "$(<"$SIM_DIR/$1")"; fi; }
sim_answer() {
  if [ -n "\${SIM_FAIL:-}" ] && [ "$1" = "$SIM_FAIL" ]; then return 1; fi
  if [ "\${SIM_TAINTED:-0}" = 1 ]; then return 1; fi
  return "$2"
}
command_not_found_handle() {
  local a=("$@")
  while [ \${#a[@]} -gt 0 ]; do
    case "\${a[0]}" in
      timeout) a=("\${a[@]:1}"); while [ \${#a[@]} -gt 0 ] && [[ "\${a[0]}" == -* ]]; do a=("\${a[@]:1}"); done; a=("\${a[@]:1}");;
      nice|nohup|stdbuf|sudo|xargs) a=("\${a[@]:1}"); while [ \${#a[@]} -gt 0 ] && [[ "\${a[0]}" == -* ]]; do a=("\${a[@]:1}"); done;;
      env) a=("\${a[@]:1}"); while [ \${#a[@]} -gt 0 ] && [[ "\${a[0]}" == *=* || "\${a[0]}" == -* ]]; do a=("\${a[@]:1}"); done;;
      *) break;;
    esac
  done
  [ \${#a[@]} -eq 0 ] && return 0
  local line="\${a[*]}"
  printf '%s\n' "$line" >> "$SIM_DIR/commands"
  case "$line" in
    *tools/mutation/adopt.ts*|*tools/mutation/run.ts*) sim_put laid 1; sim_put ratchet 0;;
  esac
  case "\${a[0]}" in
    cp|mv|rsync|install) case "\${a[\${#a[@]}-1]}" in *intent/eval/mutation*) sim_put laid 1; sim_put ratchet 0;; esac;;
  esac
  case "$line" in
    *tools/mutation/ratchet.ts*)
      if [ "\${SIM_RATCHET:-pass}" = fail ] || ! sim_answer "$line" 0; then sim_put ratchet 0; return 1; fi
      sim_put ratchet 1; return 0;;
  esac
  if [ "\${a[0]}" = git ]; then
    local i=1 sub=""
    while [ $i -lt \${#a[@]} ]; do
      case "\${a[$i]}" in
        -C|-c|--git-dir|--work-tree|--namespace|--exec-path|--super-prefix|--config-env) i=$((i+2));;
        -*) i=$((i+1));;
        *) sub="\${a[$i]}"; break;;
      esac
    done
    case "$sub" in
      commit|push|merge|cherry-pick|am) printf '%s\t%s\t%s\n' "$sub" "$(sim_get laid)" "$(sim_get ratchet)" >> "$SIM_DIR/commits";;
      diff) local x; for x in "\${a[@]}"; do if [ "$x" = --quiet ] || [ "$x" = --exit-code ]; then sim_answer "$line" 1; return $?; fi; done;;
    esac
  fi
  sim_answer "$line" 0
}
`;

const keyOf = (s: Step, i: number) => s.id ?? s.name ?? s.uses ?? `step ${i + 1}`;

function readsOfStep(s: Step): Set<string> {
  const r = new Set<string>();
  const add = (v: unknown, bare = false) => {
    if (typeof v === 'string') for (const x of readsOf(v, bare)) r.add(x);
    else if (v && typeof v === 'object') for (const y of Object.values(v)) add(y);
  };
  add(s.if, true);
  add(s.run);
  add(s.with);
  add(s.env);
  return r;
}

/** Every variable and secret a workflow reads, as "vars.X" or "secrets.Y" (the runner's own token aside). */
export function settingsOf(wf: Workflow): string[] {
  const r = new Set<string>();
  const walk = (v: unknown, key = ''): void => {
    if (typeof v === 'string') for (const x of readsOf(v, key === 'if')) if (/^(vars|secrets)\.[A-Za-z0-9_]+$/.test(x) && x !== 'secrets.GITHUB_TOKEN') r.add(x);
    if (Array.isArray(v)) v.forEach((y) => walk(y));
    else if (v && typeof v === 'object') for (const [k, y] of Object.entries(v)) walk(y, k);
  };
  walk(wf.jobs);
  walk(wf.env);
  return [...r].sort();
}

/** The events a workflow runs on. */
export function eventsOf(wf: Workflow): string[] {
  const on = wf.on ?? (wf as Record<string, unknown>)['true'];
  if (typeof on === 'string') return [on];
  if (Array.isArray(on)) return on.map(String);
  return on && typeof on === 'object' ? Object.keys(on) : [];
}

function inputsOf(wf: Workflow, event: string): Record<string, Value> {
  const on = (wf.on ?? {}) as Record<string, { inputs?: Record<string, { default?: unknown; type?: string }> } | null>;
  const ins = on && typeof on === 'object' ? (on[event]?.inputs ?? {}) : {};
  return Object.fromEntries(Object.entries(ins).map(([k, d]) => [k, (d?.default as Value | undefined) ?? (d?.type === 'boolean' ? false : '')]));
}

function parseOutputs(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    const heredoc = /^([^=<]+)<<(.+)$/.exec(l);
    if (heredoc) {
      const end = heredoc[2]!;
      const body: string[] = [];
      for (i++; i < lines.length && lines[i] !== end; i++) body.push(lines[i]!);
      out[heredoc[1]!] = body.join('\n');
    } else {
      const eq = l.indexOf('=');
      if (eq > 0) out[l.slice(0, eq)] = l.slice(eq + 1);
    }
  }
  return out;
}

const COMMIT_ACTION = /commit|push/i;

/** bash itself, found once on the caller's PATH: the simulated steps get an empty one. */
const BASH = spawnSync('sh', ['-c', 'command -v bash'], { encoding: 'utf8' }).stdout.trim() || '/bin/bash';

/** Run a workflow under one scenario. */
export function simulate(wf: Workflow, sc: Scenario): SimResult {
  const root = mkdtempSync(join(tmpdir(), 'zthr-sim-'));
  const empty = join(root, 'bin');
  const prelude = join(root, 'prelude.sh');
  mkdirSync(empty);
  writeFileSync(prelude, PRELUDE.replace(/\\\$\{/g, '${'));
  const unknown: string[] = [];
  const commits: CommitEvent[] = [];
  const jobs: Record<string, { result: 'success' | 'failure' | 'skipped'; steps: StepRun[]; outputs: Record<string, string> }> = {};
  const missing = new Set(sc.missing ?? []);
  const settingValue = (k: string) => (missing.has(k) ? '' : (sc.settings[k] ?? ''));
  const vars: Record<string, Value> = {};
  const secrets: Record<string, Value> = { GITHUB_TOKEN: 'token' };
  for (const k of Object.keys(sc.settings)) {
    const [kind, name] = k.split('.') as [string, string];
    (kind === 'vars' ? vars : secrets)[name] = settingValue(k);
  }
  for (const k of missing) {
    const [kind, name] = k.split('.') as [string, string];
    (kind === 'vars' ? vars : secrets)[name] = '';
  }
  const inputs = inputsOf(wf, sc.event);
  const github: Value = {
    event_name: sc.event,
    event: { inputs, before: 'b'.repeat(40), after: 'a'.repeat(40), pull_request: { number: 1, base: { sha: 'b'.repeat(40), ref: 'main' }, head: { sha: 'a'.repeat(40), ref: 'change' } }, workflow_run: { conclusion: 'success', id: 1 } },
    sha: 'a'.repeat(40),
    ref: 'refs/heads/main',
    ref_name: 'main',
    run_id: '1',
    repository: 'owner/repo',
    token: 'token',
    workspace: '',
    actor: 'someone',
  };
  const order: string[] = [];
  const all = wf.jobs ?? {};
  const needsOf = (j: Job) => (j.needs === undefined ? [] : Array.isArray(j.needs) ? [...j.needs] : [j.needs as string]);
  const visit = (id: string, seen = new Set<string>()) => {
    if (order.includes(id) || seen.has(id)) return;
    seen.add(id);
    for (const n of needsOf(all[id]!)) if (all[n]) visit(n, seen);
    order.push(id);
  };
  Object.keys(all).forEach((id) => visit(id));

  try {
    for (const jid of order) {
      const job = all[jid]!;
      const needs: Record<string, Value> = {};
      for (const n of needsOf(job)) needs[n] = { result: jobs[n]?.result ?? 'skipped', outputs: jobs[n]?.outputs ?? {} };
      const needsOk = needsOf(job).every((n) => jobs[n]?.result === 'success');
      const base = { github, inputs, vars, secrets, needs, runner: { temp: '', os: 'Linux' }, matrix: {} as Value, strategy: {}, job: { status: 'success' } };
      const scopeOf = (env: Record<string, Value>, steps: Record<string, Value>, failed: boolean): Scope => ({ ctx: { ...base, env, steps }, status: { success: !failed, failure: failed, cancelled: false } });
      let runs: boolean;
      try {
        runs = condition(job.if, { ctx: base, status: { success: needsOk, failure: needsOf(job).some((n) => jobs[n]?.result === 'failure'), cancelled: false } });
      } catch (e) {
        unknown.push(`job ${jid}: its condition cannot be read (${(e as Error).message})`);
        runs = true;
      }
      if (!runs) {
        jobs[jid] = { result: 'skipped', steps: [], outputs: {} };
        continue;
      }
      if (job.strategy?.matrix && typeof job.strategy.matrix === 'object') {
        const m: Record<string, Value> = {};
        for (const [k, v] of Object.entries(job.strategy.matrix as Record<string, unknown>)) {
          const val = typeof v === 'string' ? (() => {
            try {
              return /\$\{\{/.test(v) ? evaluate(parseExpr(/^\$\{\{([\s\S]*)\}\}$/.exec(v.trim())?.[1] ?? 'null'), { ctx: base }) : v;
            } catch {
              return null;
            }
          })() : (v as Value);
          m[k] = Array.isArray(val) ? (val[0] ?? null) : val;
        }
        (base as { matrix: Value }).matrix = m;
      }
      if (job.uses) {
        jobs[jid] = { result: 'success', steps: [], outputs: {} };
        unknown.push(`job ${jid} calls ${job.uses}, which is judged on its own`);
        continue;
      }
      const dir = mkdtempSync(join(root, `${jid}-`));
      const ws = join(dir, 'ws');
      const temp = join(dir, 'tmp');
      mkdirSync(ws);
      mkdirSync(temp);
      for (const d of sc.dirs ?? []) mkdirSync(join(ws, d), { recursive: true });
      (base.runner as { temp: string }).temp = temp;
      const env: Record<string, Value> = {};
      const evalEnv = (e: Record<string, unknown> | undefined, s: Scope) => {
        for (const [k, v] of Object.entries(e ?? {})) {
          try {
            env[k] = typeof v === 'string' ? interpolate(v, s) : toStr(v as Value);
          } catch (err) {
            unknown.push(`job ${jid}: env ${k} cannot be read (${(err as Error).message})`);
            env[k] = '';
          }
        }
      };
      const steps: Record<string, Value> = {};
      const stepRuns: StepRun[] = [];
      evalEnv(wf.env, scopeOf(env, steps, false));
      evalEnv(job.env, scopeOf(env, steps, false));
      const jobReads = new Set([...readsOf(job.if, true), ...readsOfStep({ env: job.env as Record<string, unknown> }), ...readsOfStep({ env: wf.env as Record<string, unknown> })]);
      let failed = false;
      for (const [i, s] of (job.steps ?? []).entries()) {
        const key = keyOf(s, i);
        const reads = new Set([...jobReads, ...readsOfStep(s)]);
        const stepEnv: Record<string, Value> = { ...env };
        let ok: boolean;
        try {
          ok = condition(s.if, scopeOf(stepEnv, steps, failed));
        } catch (e) {
          unknown.push(`job ${jid}, ${key}: its condition cannot be read (${(e as Error).message})`);
          ok = true;
        }
        if (!ok) {
          stepRuns.push({ job: jid, key, ran: false, outcome: 'skipped', commands: [], reads });
          if (s.id) steps[s.id] = { outcome: 'skipped', conclusion: 'skipped', outputs: {} };
          continue;
        }
        const sc2 = scopeOf(stepEnv, steps, failed);
        for (const [k, v] of Object.entries(s.env ?? {})) {
          try {
            stepEnv[k] = typeof v === 'string' ? interpolate(v, sc2) : toStr(v as Value);
          } catch (e) {
            unknown.push(`job ${jid}, ${key}: env ${k} cannot be read (${(e as Error).message})`);
          }
        }
        const tainted = [...reads].some((r) => missing.has(r));
        let outcome: 'success' | 'failure' = 'success';
        let outputs: Record<string, string> = {};
        const before = existsSync(join(dir, 'commands')) ? readFileSync(join(dir, 'commands'), 'utf8').split('\n').filter(Boolean).length : 0;
        if (s.uses) {
          const withVals: Record<string, string> = {};
          for (const [k, v] of Object.entries(s.with ?? {})) {
            try {
              withVals[k] = typeof v === 'string' ? interpolate(v, sc2) : toStr(v as Value);
            } catch {
              withVals[k] = '';
            }
          }
          const emptiedSetting = Object.entries(s.with ?? {}).some(([k, v]) => typeof v === 'string' && [...readsOf(v)].some((r) => /^(vars|secrets)\./.test(r)) && withVals[k] === '');
          if (sc.failUses === `${jid}/${key}` || emptiedSetting) outcome = 'failure';
          if (/download-artifact/.test(s.uses) && /intent\/eval\/mutation/.test(withVals['path'] ?? '')) {
            writeFileSync(join(dir, 'laid'), '1');
            writeFileSync(join(dir, 'ratchet'), '0');
          }
          if (COMMIT_ACTION.test(s.uses.split('@')[0]!) && !/checkout|setup-|cache|upload|download/.test(s.uses)) {
            const r = (f: string) => (existsSync(join(dir, f)) ? readFileSync(join(dir, f), 'utf8') : '');
            commits.push({ job: jid, step: key, what: s.uses, laid: r('laid') === '1', ratchetPassed: r('ratchet') === '1' });
          }
        } else if (s.run !== undefined) {
          let script: string;
          try {
            script = interpolate(s.run, sc2);
          } catch (e) {
            unknown.push(`job ${jid}, ${key}: its script cannot be read (${(e as Error).message})`);
            script = s.run;
          }
          const shell = s.shell ?? 'default';
          if (shell !== 'bash' && shell !== 'default' && shell !== 'sh') {
            unknown.push(`job ${jid}, ${key}: a ${shell} script is not simulated`);
          } else {
            const file = join(dir, `step-${i}.sh`);
            writeFileSync(file, script);
            const files = { GITHUB_OUTPUT: join(dir, `out-${i}`), GITHUB_ENV: join(dir, `env-${i}`), GITHUB_STEP_SUMMARY: join(dir, 'summary'), GITHUB_PATH: join(dir, 'path') };
            for (const f of [files.GITHUB_OUTPUT, files.GITHUB_ENV]) writeFileSync(f, '');
            const flags = shell === 'bash' ? ['--noprofile', '--norc', '-eo', 'pipefail'] : shell === 'sh' ? ['-e'] : ['-e'];
            const r = spawnSync(BASH, [...flags, file], {
              cwd: ws,
              encoding: 'utf8',
              timeout: 15_000,
              input: '',
              env: { ...Object.fromEntries(Object.entries(stepEnv).map(([k, v]) => [k, toStr(v)])), ...files, PATH: empty, HOME: dir, BASH_ENV: prelude, RUNNER_TEMP: temp, GITHUB_WORKSPACE: ws, GITHUB_EVENT_NAME: sc.event, GITHUB_SHA: 'a'.repeat(40), CI: 'true', SIM_DIR: dir, SIM_FAIL: sc.failCommand ?? '', SIM_TAINTED: tainted ? '1' : '0', SIM_RATCHET: sc.ratchet ?? 'pass' },
            });
            if (r.error || r.signal) {
              unknown.push(`job ${jid}, ${key}: the script did not finish (${r.error?.message ?? r.signal})`);
              outcome = 'failure';
            } else if (r.status !== 0) {
              outcome = 'failure';
              if (process.env['ZTHR_SIM_DEBUG']) process.stderr.write(`[sim] ${jid}/${key} exit ${r.status}: ${(r.stderr ?? '').slice(-400)}\n`);
            }
            outputs = parseOutputs(readFileSync(files.GITHUB_OUTPUT, 'utf8'));
            Object.assign(env, parseOutputs(readFileSync(files.GITHUB_ENV, 'utf8')));
            if (existsSync(join(dir, 'commits'))) {
              for (const l of readFileSync(join(dir, 'commits'), 'utf8').split('\n').filter(Boolean)) {
                const [what = '', laid = '', ratchet = ''] = l.split('\t');
                commits.push({ job: jid, step: key, what: `git ${what}`, laid: laid === '1', ratchetPassed: ratchet === '1' });
              }
              rmSync(join(dir, 'commits'));
            }
          }
        }
        const lines = existsSync(join(dir, 'commands')) ? readFileSync(join(dir, 'commands'), 'utf8').split('\n').filter(Boolean) : [];
        const mine = lines.slice(before);
        const reached = tainted || (sc.failCommand !== undefined && mine.includes(sc.failCommand)) || (sc.ratchet === 'fail' && mine.some((c) => c.includes('tools/mutation/ratchet.ts'))) || sc.failUses === `${jid}/${key}`;
        if (outcome === 'failure' && sc.assumeOk?.has(`${jid}/${key}`) && !reached) outcome = 'success';
        const soft = truthy((typeof s['continue-on-error'] === 'string' ? (() => {
          try {
            return evaluate(parseExpr(/^\$\{\{([\s\S]*)\}\}$/.exec(s['continue-on-error'] as string)?.[1] ?? 'false'), sc2);
          } catch {
            return false;
          }
        })() : s['continue-on-error']) as Value);
        stepRuns.push({ job: jid, key, ran: true, outcome, commands: [...mine, ...(s.uses ? [`uses:${s.uses}`] : [])], reads });
        if (s.id) steps[s.id] = { outcome, conclusion: outcome === 'failure' && soft ? 'success' : outcome, outputs };
        if (outcome === 'failure' && !soft) failed = true;
      }
      const outScope = scopeOf(env, steps, failed);
      const outputs: Record<string, string> = {};
      for (const [k, v] of Object.entries(job.outputs ?? {})) {
        try {
          outputs[k] = interpolate(v, outScope);
        } catch {
          outputs[k] = '';
        }
      }
      jobs[jid] = { result: failed ? 'failure' : 'success', steps: stepRuns, outputs };
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  const softJob = (id: string) => {
    const c = all[id]?.['continue-on-error'];
    return c === true || c === 'true';
  };
  const conclusion = Object.entries(jobs).some(([id, j]) => j.result === 'failure' && !softJob(id)) ? 'failure' : 'success';
  return { conclusion, jobs: Object.fromEntries(Object.entries(jobs).map(([k, v]) => [k, { result: v.result, steps: v.steps }])), commits, unknown };
}

/** Settings all set, for the events a workflow runs on. */
export function allSet(wf: Workflow): Record<string, string> {
  return Object.fromEntries(settingsOf(wf).map((k) => [k, `set-${k}`]));
}

/**
 * The steps to take as succeeding for this event: run with every setting present, and every step that still fails
 * is one the simulation cannot run faithfully. Repeated, because a step taken as succeeding lets later ones run.
 */
export function baseline(wf: Workflow, event: string, settings: Readonly<Record<string, string>>, dirs: readonly string[] = []): { assumeOk: Set<string>; run: SimResult } {
  const assumeOk = new Set<string>();
  for (let i = 0; i < 25; i++) {
    const run = simulate(wf, { event, settings, dirs, assumeOk });
    const failed = Object.values(run.jobs).flatMap((j) => j.steps.filter((x) => x.outcome === 'failure').map((x) => `${x.job}/${x.key}`));
    const fresh = failed.filter((k) => !assumeOk.has(k));
    if (!fresh.length) return { assumeOk, run };
    fresh.forEach((k) => assumeOk.add(k));
  }
  return { assumeOk, run: simulate(wf, { event, settings, dirs, assumeOk }) };
}

/**
 * A workflow that changed, challenged with known defects: every command (and action) the old version ran is made to
 * fail, one at a time. Where that failure ended the old version red, it must end the new one red too; a command the
 * new version no longer runs at all is a check taken out. An event the old version ran on and the new one does not
 * is a check taken out too.
 */
export function weakenedWorkflow(name: string, before: string, after: string, dirs: readonly string[] = []): string[] {
  const problems: string[] = [];
  const b = parseWorkflow(before);
  let a: Workflow;
  try {
    a = parseWorkflow(after);
  } catch (e) {
    return [`${name}: the new version cannot be read (${(e as Error).message})`];
  }
  const settings = { ...allSet(b), ...allSet(a) };
  for (const event of eventsOf(b)) {
    const bb = baseline(b, event, settings, dirs);
    const ran = Object.values(bb.run.jobs).flatMap((j) => j.steps.filter((s) => s.ran));
    if (!ran.length) continue;
    if (!eventsOf(a).includes(event)) {
      problems.push(`${name}: no longer runs on ${event}`);
      continue;
    }
    const ab = baseline(a, event, settings, dirs);
    const aRan = Object.values(ab.run.jobs).flatMap((j) => j.steps.filter((s) => s.ran));
    const aCommands = new Set(aRan.flatMap((s) => s.commands));
    const commands = [...new Set(ran.flatMap((s) => s.commands.filter((c) => !c.startsWith('uses:'))))];
    for (const c of commands) {
      if (simulate(b, { event, settings, failCommand: c, assumeOk: bb.assumeOk, dirs }).conclusion !== 'failure') continue;
      if (!aCommands.has(c)) problems.push(`${name} on ${event}: \`${c}\` no longer runs, and its failure used to fail the run`);
      else if (simulate(a, { event, settings, failCommand: c, assumeOk: ab.assumeOk, dirs }).conclusion !== 'failure') problems.push(`${name} on ${event}: a failure of \`${c}\` no longer fails the run`);
    }
    for (const s of ran.filter((x) => x.commands.some((c) => c.startsWith('uses:')))) {
      if (simulate(b, { event, settings, failUses: `${s.job}/${s.key}`, assumeOk: bb.assumeOk, dirs }).conclusion !== 'failure') continue;
      const uses = s.commands.find((c) => c.startsWith('uses:'))!;
      const twin = aRan.find((x) => x.job === s.job && x.commands.includes(uses));
      if (!twin) problems.push(`${name} on ${event}: ${s.job} no longer runs ${uses.slice(5)}, whose failure used to fail the run`);
      else if (simulate(a, { event, settings, failUses: `${twin.job}/${twin.key}`, assumeOk: ab.assumeOk, dirs }).conclusion !== 'failure') problems.push(`${name} on ${event}: a failure of ${uses.slice(5)} no longer fails the run`);
    }
  }
  return [...new Set(problems)];
}
