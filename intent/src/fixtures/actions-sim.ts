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
  readonly with?: Record<string, unknown>;
  readonly secrets?: unknown;
  readonly defaults?: { run?: { shell?: string } };
}
export interface Workflow {
  readonly on?: unknown;
  readonly env?: Record<string, unknown>;
  readonly defaults?: { run?: { shell?: string } };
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
  /** Every ratchet run from the n-th on (counted over the workflow) fails; the ones before pass. */
  readonly ratchetFrom?: number;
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
  /** How many times the ratchet ran. */
  readonly ratchets: number;
  /** Settings read through the API (gh variable get, …), which the workflow never names. */
  readonly apiReads: readonly string[];
  /** Jobs that call a reusable workflow from outside this repository: nothing in them can be judged here. */
  readonly external: readonly string[];
  /** What could not be simulated (an unreadable expression, a step that did not finish): never read as a pass. */
  readonly unknown: readonly string[];
}

const PRELUDE = String.raw`
sim_put() { printf '%s' "$2" > "$SIM_DIR/$1"; }
sim_get() { if [ -e "$SIM_DIR/$1" ]; then printf '%s' "$(<"$SIM_DIR/$1")"; fi; }
sim_answer() {
  if [ -n "\${SIM_FAIL:-}" ] && [ "$1" = "$SIM_FAIL" ]; then return 1; fi
  if [ "\${SIM_TAINTED:-0}" = 1 ] && [ -n "\${SIM_FAILCLOSED:-}" ] && [[ "$1" =~ $SIM_FAILCLOSED ]]; then return 1; fi
  return "$2"
}
# What a command may do to the certificates and to the remote: read (nothing), lay (it may change the working
# tree, so certificates are no longer the ones a ratchet judged), write (it may publish), or both.
sim_root_get() { if [ -e "$SIM_ROOT/$1" ]; then printf '%s' "$(<"$SIM_ROOT/$1")"; else printf 0; fi; }
# Anything in the workspace written since the last ratchet passed (a redirect, a builtin, a tool) counts as laid.
sim_written() { [ -n "$("$SIM_FIND" "$GITHUB_WORKSPACE" -newer "$SIM_DIR/mark" -not -type d -print -quit 2>/dev/null)" ]; }
sim_write() { if [ "\${SIM_CERTS:-0}" = 1 ]; then if sim_written; then sim_put laid 1; sim_put ratchet 0; fi; printf '%s\t%s\t%s\n' "$1" "$(sim_get laid)" "$(sim_get ratchet)" >> "$SIM_DIR/commits"; fi; }
# A program that reads a setting through the API (gh variable get, gh secret list, gh api …/actions/variables) reads
# what the workflow never names: it is recorded, and the run cannot be judged for that setting.
sim_api_read() {
  local a=("$@") x
  if [ "\${a[0]}" = gh ]; then
    case "\${a[1]:-}" in variable|secret) printf '%s\n' "$*" >> "$SIM_DIR/apireads";; esac
    for x in "\${a[@]}"; do case "$x" in *actions/variables*|*actions/secrets*|*/environments/*/variables*|*/environments/*/secrets*) printf '%s\n' "$*" >> "$SIM_DIR/apireads";; esac; done
  fi
  if [ "\${a[0]}" = curl ]; then for x in "\${a[@]}"; do case "$x" in *actions/variables*|*actions/secrets*) printf '%s\n' "$*" >> "$SIM_DIR/apireads";; esac; done; fi
}
# Whether this step already wrote a variable to GITHUB_ENV (it reaches the steps after it, and a runner that reads it).
sim_env_names() { [ -f "\${GITHUB_ENV:-}" ] && [[ "$(<"$GITHUB_ENV")" == *"$1"* ]]; }
sim_lay() { if [ "\${SIM_CERTS:-0}" = 1 ]; then sim_put laid 1; sim_put ratchet 0; fi; }
sim_kind() {
  local a=("$@") c="\${a[0]}"
  case "$c" in
    jq|cat|grep|egrep|head|tail|sort|uniq|wc|date|sleep|ls|mkdir|basename|dirname|true|false|sha256sum|sha1sum|md5sum|cut|tr|seq|column|printf|echo|test|env|id|whoami|hostname|uname|stat|realpath|readlink|du|df|which) echo read; return;;
    sed) local x; for x in "\${a[@]}"; do case "$x" in -i*|--in-place*) echo lay; return;; esac; done; echo read; return;;
    cp|mv|rsync|install|rm|ln|tar|unzip|gunzip|gzip|touch|chmod|truncate|dd|patch|tee|awk) echo lay; return;;
    curl|wget)
      local x; for x in "\${a[@]}"; do case "$x" in -X|--request|-d|--data*|-F|--form*|-T|--upload-file|--post-data*|--post-file*|--method*) echo write; return;; -o|-O|--output*|--remote-name*|-P) echo lay; return;; esac; done
      echo read; return;;
    git)
      local i=1 sub=""
      while [ $i -lt \${#a[@]} ]; do
        case "\${a[$i]}" in
          -C|-c|--git-dir|--work-tree|--namespace|--exec-path|--super-prefix|--config-env) i=$((i+2));;
          -*) i=$((i+1));;
          *) sub="\${a[$i]}"; break;;
        esac
      done
      case "$sub" in
        config|fetch|diff|status|log|rev-parse|show|ls-files|ls-tree|cat-file|add|format-patch|merge-base|rev-list|describe|for-each-ref|show-ref|var|check-ignore|hash-object|write-tree|worktree|remote|branch|blame|grep|shortlog|count-objects) echo read;;
        checkout|reset|clean|pull|rebase|restore|switch|apply|stash|read-tree|checkout-index|clone|submodule|sparse-checkout|lfs|mv|rm|merge|cherry-pick|revert|am|update-index) echo lay;;
        *) echo write;;
      esac
      return;;
  esac
  # node: read its own argument parsing. Code given inline (-e, -p, --import, --require) is opaque; otherwise the
  # first argument that is not an option is the script, and only the whole ratchet, with no block named, is one.
  if [ "$c" = node ]; then
    local i=1 script="" opts=""
    while [ $i -lt \${#a[@]} ]; do
      case "\${a[$i]}" in
        -e|--eval|-p|--print|-r|--require|--import|--loader|--experimental-loader|-c|--check|--input-type*|--eval=*|--require=*|--import=*|--loader=*) echo opaque; return;;
        -*) opts="$opts \${a[$i]}"; i=$((i+1));;
        *) script="\${a[$i]}"; break;;
      esac
    done
    local rest=$(( \${#a[@]} - i - 1 ))
    # The ratchet is the workspace's own, run on the workspace's own certificates: from its root (or intent/), with
    # nothing pointing git or the tool elsewhere. Run in a copy, or with GIT_DIR set, it is just another program.
    local here=""
    case "$PWD" in "$GITHUB_WORKSPACE") here=root;; "$GITHUB_WORKSPACE/intent") here=intent;; esac
    local away="\${GIT_DIR:-}\${GIT_WORK_TREE:-}\${GIT_INDEX_FILE:-}\${GIT_OBJECT_DIRECTORY:-}"
    case "$here:$script" in
      # Only the ratchet itself, as Node starts it plainly: an option before it (--version never runs it), or
      # NODE_OPTIONS from anywhere (the step, the job, the workflow, an export, GITHUB_ENV), can preload code that
      # exits 0, so the run is just another program.
      root:tools/mutation/ratchet.ts|root:./tools/mutation/ratchet.ts|intent:../tools/mutation/ratchet.ts) if [ $rest -eq 0 ] && [ -z "$away" ] && [ -z "$opts" ] && [ -z "\${NODE_OPTIONS:-}" ] && ! sim_env_names NODE_OPTIONS; then echo ratchet; else echo opaque; fi; return;;
      *:tools/mutation/adopt.ts|*:tools/mutation/run.ts) echo lay; return;;
      *:tools/mutation/tasks.ts|*:tools/docs.ts) echo local; return;;
    esac
  fi
  echo opaque
}
sim_dispatch() {
  local line="$*"
  sim_api_read "$@"
  printf '%s\n' "$line" >> "$SIM_DIR/commands"
  # mkdir makes what it names inside the workspace or the runner's temp, as on the runner, so what is written there
  # next is written for real (and seen).
  if [ "$1" = mkdir ]; then local x; for x in "\${@:2}"; do case "$x" in -*) ;; /*) case "$x" in "$GITHUB_WORKSPACE"/*|"$RUNNER_TEMP"/*) "$SIM_MKDIR" -p -- "$x" 2>/dev/null;; esac;; *..*) ;; *) "$SIM_MKDIR" -p -- "$x" 2>/dev/null;; esac; done; fi
  case "$(sim_kind "$@")" in
    read|local) sim_answer "$line" 0; return $?;;
    lay) sim_lay; sim_answer "$line" 0; return $?;;
    ratchet)
      # Each ratchet run is counted over the whole workflow; a scenario fails every one from the n-th on.
      local n=$(( $(sim_root_get ratchets || true) + 0 + 1 )); printf '%s' "$n" > "$SIM_ROOT/ratchets"
      # A ratchet under timeout that fails may be one that never finished: it ends 124, as timeout does.
      if [ "\${SIM_RATCHET:-pass}" = fail ] || { [ -n "\${SIM_RATCHET_FROM:-}" ] && [ "$n" -ge "$SIM_RATCHET_FROM" ]; } || ! sim_answer "$line" 0; then sim_put ratchet 0; if [ -n "\${SIM_TIMED:-}" ]; then return 124; fi; return 1; fi
      sim_put ratchet 1; : > "$SIM_DIR/mark"; return 0;;
    write)
      sim_write "$line"
      if [ "$1" = git ]; then local x; for x in "$@"; do if [ "$x" = --quiet ] || [ "$x" = --exit-code ]; then sim_answer "$line" 1; return $?; fi; done; fi
      sim_answer "$line" 0; return $?;;
    opaque) sim_write "$line"; sim_lay; sim_answer "$line" 0; return $?;;
  esac
}
command_not_found_handle() {
  local a=("$@")
  while [ \${#a[@]} -gt 0 ]; do
    case "\${a[0]}" in
      timeout|timelimit|gtimeout) SIM_TIMED=1; a=("\${a[@]:1}"); while [ \${#a[@]} -gt 0 ] && [[ "\${a[0]}" == -* ]]; do if [[ "\${a[0]}" =~ ^(-s|-k|--signal|--kill-after)$ ]]; then a=("\${a[@]:1}"); fi; a=("\${a[@]:1}"); done; a=("\${a[@]:1}");;
      nice|nohup|stdbuf|sudo|xargs|command|exec) a=("\${a[@]:1}"); while [ \${#a[@]} -gt 0 ] && [[ "\${a[0]}" == -* ]]; do a=("\${a[@]:1}"); done;;
      env) a=("\${a[@]:1}"); while [ \${#a[@]} -gt 0 ] && [[ "\${a[0]}" == *=* || "\${a[0]}" == -* ]]; do if [[ "\${a[0]}" == NODE_OPTIONS=* ]]; then export NODE_OPTIONS="\${a[0]#NODE_OPTIONS=}"; fi; a=("\${a[@]:1}"); done;;
      *) break;;
    esac
  done
  [ \${#a[@]} -eq 0 ] && return 0
  # A shell given a script inline runs it here, so each command in it is judged on its own.
  case "\${a[0]}" in
    bash|sh|dash|zsh) if [ "\${a[1]:-}" = -c ] || [ "\${a[1]:-}" = -ec ] || [ "\${a[1]:-}" = -ce ]; then printf '%s\n' "\${a[*]}" >> "$SIM_DIR/commands"; "$SIM_BASH" -c "\${a[2]:-}" "\${a[@]:3}"; return $?; fi;;
  esac
  # git diff --quiet answers "there are changes", so a commit that waits on it is reached.
  if [ "\${a[0]}" = git ]; then local x; for x in "\${a[@]}"; do if [ "$x" = --quiet ] || [ "$x" = --exit-code ]; then printf '%s\n' "\${a[*]}" >> "$SIM_DIR/commands"; sim_answer "\${a[*]}" 1; return $?; fi; done; fi
  sim_dispatch "\${a[@]}"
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

/** Actions known to read only, or to do no more than set up the runner: they neither lay certificates nor publish. */
export const READ_ONLY_ACTIONS = ['actions/checkout', 'actions/setup-node', 'actions/setup-python', 'actions/setup-go', 'actions/setup-java', 'actions/upload-artifact', 'actions/cache', 'google-github-actions/auth', 'google-github-actions/setup-gcloud'];
/** Actions known to fail when an input they are given is empty: a missing setting handed to them ends the step red. */
export const FAIL_CLOSED_ACTIONS = ['google-github-actions/auth'];
/** Programs shown to refuse when a setting they are handed is missing (none yet: a program is assumed to carry on). */
export const FAIL_CLOSED_PROGRAMS: readonly RegExp[] = [];
const actionName = (uses: string) => uses.split('@')[0]!.split('/').slice(0, 2).join('/');

/** bash itself, found once on the caller's PATH: the simulated steps get an empty one. */
const BASH = spawnSync('sh', ['-c', 'command -v bash'], { encoding: 'utf8' }).stdout.trim() || '/bin/bash';
const FIND = spawnSync('sh', ['-c', 'command -v find'], { encoding: 'utf8' }).stdout.trim() || '/usr/bin/find';
const MKDIR = spawnSync('sh', ['-c', 'command -v mkdir'], { encoding: 'utf8' }).stdout.trim() || '/bin/mkdir';

/**
 * The shell a step runs in, and its flags, as the runner would: `bash` (-eo pipefail), `sh` (-e), the default, or a
 * template like `bash {0}` or `sh -x {0}`, whose flags are exactly what it says (no -e unless it asks for one).
 * Anything else (python, pwsh, a custom program) cannot be simulated: null.
 */
export function shellOf(shell: string): string[] | null {
  if (shell === 'bash') return ['--noprofile', '--norc', '-eo', 'pipefail'];
  if (shell === 'sh' || shell === 'default') return ['-e'];
  const m = /^\s*(?:\/(?:usr\/)?bin\/)?(bash|sh)((?:\s+[^\s{}]+)*)\s+\{0\}\s*$/.exec(shell);
  if (!m) return null;
  return (m[2] ?? '').trim().split(/\s+/).filter(Boolean);
}

/** Run a workflow under one scenario. */
export function simulate(wf: Workflow, sc: Scenario): SimResult {
  const root = mkdtempSync(join(tmpdir(), 'zthr-sim-'));
  const empty = join(root, 'bin');
  const prelude = join(root, 'prelude.sh');
  mkdirSync(empty);
  writeFileSync(prelude, PRELUDE.replace(/\\\$\{/g, '${'));
  const unknown: string[] = [];
  const commits: CommitEvent[] = [];
  const apiReads: string[] = [];
  const external: string[] = [];
  let ratchets = 0;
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
        // A reusable workflow: one step that ran (or was skipped by the job's condition), reading what the call
        // hands it. One in this repository is judged on its own; one from outside cannot be judged at all.
        const reads = new Set([...readsOf(job.if, true), ...readsOfStep({ with: job.with as Record<string, unknown>, env: job.env as Record<string, unknown> }), ...(typeof job.secrets === 'object' && job.secrets ? [...readsOf(JSON.stringify(job.secrets))] : [])]);
        jobs[jid] = { result: 'success', steps: [{ job: jid, key: `uses:${job.uses}`, ran: true, outcome: 'success', commands: [`uses:${job.uses}`], reads }], outputs: {} };
        if (!job.uses.startsWith('./')) external.push(`${jid} calls ${job.uses}`);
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
      // A program run by its path (./tools/x.sh, scripts/commit) is not in the simulated workspace: it gets a stub that
      // is judged like any other program it cannot see into (opaque: it may change files and publish). Every step's
      // stubs are made before the job starts, so the mark below is older than anything a step writes.
      for (const st of job.steps ?? []) {
        for (const m of String(st.run ?? '').matchAll(/(?:^[ \t]*|[;&|(`][ \t]*|\b(?:then|do|else|if|while|until|exec|time)[ \t]+|![ \t]+)((?:\.\.?\/|[A-Za-z0-9_.-]+\/)[A-Za-z0-9_./-]*[A-Za-z0-9_-])(?=$|[\s;&|)`])/gm)) {
          const p = m[1]!;
          if (p.includes('..') && !p.startsWith('../')) continue;
          const abs = join(ws, p);
          if (!abs.startsWith(ws) || existsSync(abs)) continue;
          try {
            mkdirSync(join(abs, '..'), { recursive: true });
            writeFileSync(abs, `#!${BASH}\nsim_dispatch "$0" "$@"\n`, { mode: 0o755 });
          } catch {
            /* a path that cannot be a file here */
          }
        }
      }
      writeFileSync(join(dir, 'mark'), '');
      const steps: Record<string, Value> = {};
      const stepRuns: StepRun[] = [];
      evalEnv(wf.env, scopeOf(env, steps, false));
      evalEnv(job.env, scopeOf(env, steps, false));
      // A job touches certificates when anything in it names them or the gauges, or brings in artifacts.
      const certs = /intent\/eval\/mutation(?!\/equivalent)|tools\/mutation\//.test(JSON.stringify(job)) || (job.steps ?? []).some((x) => /download-artifact/.test(x.uses ?? '') && !/runner\.temp|RUNNER_TEMP/.test(String(x.with?.['path'] ?? '')));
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
          const name = actionName(s.uses);
          const emptiedSetting = FAIL_CLOSED_ACTIONS.includes(name) && Object.entries(s.with ?? {}).some(([k, v]) => typeof v === 'string' && [...readsOf(v)].some((r) => /^(vars|secrets)\./.test(r)) && withVals[k] === '');
          if (sc.failUses === `${jid}/${key}` || emptiedSetting) outcome = 'failure';
          const r = (f: string) => (existsSync(join(dir, f)) ? readFileSync(join(dir, f), 'utf8') : '');
          const into = (withVals['path'] ?? '').replace(/^\.\//, '');
          const reaches = into === '' || into === '.' || 'intent/eval/mutation/'.startsWith(into.replace(/\/?$/, '/')) || into.startsWith('intent/eval/mutation');
          if (certs && /download-artifact/.test(name)) {
            if (reaches) {
              writeFileSync(join(dir, 'laid'), '1');
              writeFileSync(join(dir, 'ratchet'), '0');
            }
          } else if (certs && !READ_ONLY_ACTIONS.includes(name)) {
            commits.push({ job: jid, step: key, what: s.uses, laid: r('laid') === '1', ratchetPassed: r('ratchet') === '1' });
            writeFileSync(join(dir, 'laid'), '1');
            writeFileSync(join(dir, 'ratchet'), '0');
          }
        } else if (s.run !== undefined) {
          let script: string;
          try {
            script = interpolate(s.run, sc2);
          } catch (e) {
            unknown.push(`job ${jid}, ${key}: its script cannot be read (${(e as Error).message})`);
            script = s.run;
          }
          const shell = s.shell ?? job.defaults?.run?.shell ?? wf.defaults?.run?.shell ?? 'default';
          const flags = shellOf(shell);
          if (!flags) {
            // A program the simulation cannot run: it may do anything, change files and publish included.
            unknown.push(`job ${jid}, ${key}: a ${shell} script is not simulated`);
            if (certs) {
              commits.push({ job: jid, step: key, what: `a ${shell} script`, laid: true, ratchetPassed: false });
              writeFileSync(join(dir, 'laid'), '1');
              writeFileSync(join(dir, 'ratchet'), '0');
            }
          } else {
            const file = join(dir, `step-${i}.sh`);
            writeFileSync(file, script);
            const files = { GITHUB_OUTPUT: join(dir, `out-${i}`), GITHUB_ENV: join(dir, `env-${i}`), GITHUB_STEP_SUMMARY: join(dir, 'summary'), GITHUB_PATH: join(dir, 'path') };
            for (const f of [files.GITHUB_OUTPUT, files.GITHUB_ENV]) writeFileSync(f, '');
            const r = spawnSync(BASH, [...flags, file], {
              cwd: ws,
              encoding: 'utf8',
              timeout: 15_000,
              input: '',
              env: { ...Object.fromEntries(Object.entries(stepEnv).map(([k, v]) => [k, toStr(v)])), ...files, PATH: empty, HOME: dir, BASH_ENV: prelude, RUNNER_TEMP: temp, GITHUB_WORKSPACE: ws, GITHUB_EVENT_NAME: sc.event, GITHUB_SHA: 'a'.repeat(40), CI: 'true', SIM_DIR: dir, SIM_BASH: BASH, SIM_FAIL: sc.failCommand ?? '', SIM_TAINTED: tainted ? '1' : '0', SIM_FAILCLOSED: FAIL_CLOSED_PROGRAMS.map((x) => `(${x.source})`).join('|'), SIM_CERTS: certs ? '1' : '0', SIM_RATCHET: sc.ratchet ?? 'pass', SIM_RATCHET_FROM: sc.ratchetFrom ? String(sc.ratchetFrom) : '', SIM_ROOT: root, SIM_FIND: FIND, SIM_MKDIR: MKDIR },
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
            if (existsSync(join(dir, 'apireads'))) {
              apiReads.push(...readFileSync(join(dir, 'apireads'), 'utf8').split('\n').filter(Boolean).map((l) => `${jid}/${key}: ${l}`));
              rmSync(join(dir, 'apireads'));
            }
            if (existsSync(join(dir, 'commits'))) {
              for (const l of readFileSync(join(dir, 'commits'), 'utf8').split('\n').filter(Boolean)) {
                const [what = '', laid = '', ratchet = ''] = l.split('\t');
                commits.push({ job: jid, step: key, what, laid: laid === '1', ratchetPassed: ratchet === '1' });
              }
              rmSync(join(dir, 'commits'));
            }
          }
        }
        const lines = existsSync(join(dir, 'commands')) ? readFileSync(join(dir, 'commands'), 'utf8').split('\n').filter(Boolean) : [];
        const mine = lines.slice(before);
        const reached = tainted || (sc.failCommand !== undefined && mine.includes(sc.failCommand)) || ((sc.ratchet === 'fail' || sc.ratchetFrom !== undefined) && mine.some((c) => c.includes('tools/mutation/ratchet.ts'))) || sc.failUses === `${jid}/${key}`;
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
    ratchets = existsSync(join(root, 'ratchets')) ? Number(readFileSync(join(root, 'ratchets'), 'utf8')) || 0 : 0;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  // A job's continue-on-error is soft unless it is plainly false: an expression may be true in some run (one that
  // reads a missing setting, say), so it is taken as true. Default-deny.
  const softJob = (id: string) => {
    const c = all[id]?.['continue-on-error'];
    return !(c === undefined || c === false || c === 'false');
  };
  const conclusion = Object.entries(jobs).some(([id, j]) => j.result === 'failure' && !softJob(id)) ? 'failure' : 'success';
  return { conclusion, jobs: Object.fromEntries(Object.entries(jobs).map(([k, v]) => [k, { result: v.result, steps: v.steps }])), commits, ratchets, apiReads, external, unknown };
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

/** An expression for an input's value, as the composite action would see it. */
function inputExpr(v: unknown): string {
  if (v === undefined || v === null) return "''";
  const t = String(v);
  const whole = /^\s*\$\{\{([\s\S]*)\}\}\s*$/.exec(t);
  if (whole) return `(${whole[1]})`;
  if (!/\$\{\{/.test(t)) return `'${t.replace(/'/g, "''")}'`;
  const parts: string[] = [];
  let fmt = '';
  let last = 0;
  for (const m of t.matchAll(/\$\{\{([\s\S]*?)\}\}/g)) {
    fmt += t.slice(last, m.index).replace(/'/g, "''").replace(/[{}]/g, (c) => c + c) + `{${parts.length}}`;
    parts.push(`(${m[1]})`);
    last = m.index! + m[0].length;
  }
  fmt += t.slice(last).replace(/'/g, "''").replace(/[{}]/g, (c) => c + c);
  return `format('${fmt}', ${parts.join(', ')})`;
}

/**
 * Local composite actions (uses: ./path), inlined into the steps that call them, their inputs carried in as the
 * expressions the caller passed. A local action that is not composite, or cannot be read, stays a `uses:` step, and
 * is treated as opaque: it may change files and it may publish.
 */
export function expandLocalActions(wf: Workflow, read: (path: string) => string | null, depth = 3): Workflow {
  const jobs: Record<string, Job> = {};
  for (const [jid, job] of Object.entries(wf.jobs ?? {})) {
    const steps: Step[] = [];
    const expand = (s: Step, d: number): void => {
      if (!s.uses?.startsWith('./') || d <= 0) return void steps.push(s);
      const dir = s.uses.replace(/\/$/, '').replace(/^\.\//, '');
      const text = read(`${dir}/action.yml`) ?? read(`${dir}/action.yaml`);
      type Action = { inputs?: Record<string, { default?: unknown }>; runs?: { using?: string; steps?: Step[] } };
      const a: Action | null = (() => {
        try {
          return text ? (parse(text) as Action) : null;
        } catch {
          return null;
        }
      })();
      if (!a || a.runs?.using !== 'composite' || !Array.isArray(a.runs.steps)) return void steps.push(s);
      const sub = (x: unknown, bare: boolean): unknown => {
        if (typeof x === 'string') {
          const re = /\binputs\.([A-Za-z0-9_-]+)\b/g;
          const swap = (e: string) => e.replace(re, (_, n: string) => inputExpr(s.with?.[n] ?? a!.inputs?.[n]?.default));
          return bare && !/\$\{\{/.test(x) ? swap(x) : x.replace(/\$\{\{([\s\S]*?)\}\}/g, (_, e: string) => `\${{ ${swap(e)} }}`);
        }
        if (Array.isArray(x)) return x.map((y) => sub(y, false));
        if (x && typeof x === 'object') return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, sub(v, k === 'if')]));
        return x;
      };
      for (const inner of a.runs.steps) {
        const t = sub(inner, false) as Step;
        expand({ ...t, name: `${s.name ?? s.uses} > ${t.name ?? t.id ?? t.uses ?? 'step'}`, env: { ...(s.env ?? {}), ...(t.env ?? {}) }, ...(s.if !== undefined ? { if: t.if !== undefined ? `(${String(s.if).replace(/^\$\{\{|\}\}$/g, '')}) && (${String(t.if).replace(/^\$\{\{|\}\}$/g, '')})` : s.if } : {}) }, d - 1);
      }
    };
    for (const s of job.steps ?? []) expand(s, depth);
    jobs[jid] = { ...job, steps };
  }
  return { ...wf, jobs };
}

/** Whether a workflow reads the whole vars or secrets context, so which settings it needs cannot be read from it. */
export function readsWholeContext(wf: Workflow): string[] {
  const out = new Set<string>();
  const walk = (v: unknown, key = ''): void => {
    if (typeof v === 'string') for (const x of readsOf(v, key === 'if')) if (x === 'vars' || x === 'secrets') out.add(x);
    if (Array.isArray(v)) v.forEach((y) => walk(y));
    else if (v && typeof v === 'object') for (const [k, y] of Object.entries(v)) walk(y, k);
  };
  walk(wf.jobs);
  walk(wf.env);
  return [...out];
}
