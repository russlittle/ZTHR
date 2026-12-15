/**
 * The fix loop: a pull request whose required check failed on something mechanical is fixed, the failing step alone
 * is run again, and the fix is committed for the full checks to judge. It grinds out the small things that kick a
 * change back without needing anyone to decide anything, and hands back everything that does.
 *
 * Its licence is narrow and written down here, not left to a model's judgement:
 *
 *   - A remedy the failing check names itself ("run: node tools/docs.ts --write") is applied when that generator is
 *     on the list below. No model is asked.
 *   - Line endings a Windows checkout turned into CRLF are put back to LF, in the files the pull request changed.
 *   - Anything else may go to one pinned model (the review seat's primary, on Vertex), which proposes a patch to the
 *     files the failure names. Its patch is applied only if it keeps inside the licence.
 *   - Every change, whoever made it, is checked against the licence before it is kept: no file under control/ or
 *     .github/, no intent (the datum), no gate, rule, licence, paper, pin or dependency, no deleted file, and no
 *     test weakened (an assertion removed, a test skipped or narrowed). Anything that would need one of those is a
 *     decision, and goes back to the owner untouched.
 *   - The failing step is run again, alone, with credentials scrubbed. Only a step that now passes is committed.
 *   - It stops when the same failure comes back after a fix (no progress), after a set number of attempts on the
 *     pull request, or past its spend.
 *
 * ```mermaid
 * flowchart TD
 *   F[required check fails on a pull request] --> L[failed log: job, step, lines]
 *   L --> S[step's own command, from the workflow file]
 *   L --> P{same failure as the last fix?}
 *   P -->|yes| N[no progress: hand back]
 *   P -->|no| R{remedy}
 *   R -->|check names a listed generator| G[run the generator]
 *   R -->|CRLF in changed files| E[restore LF]
 *   R -->|otherwise| M[pinned model proposes a patch]
 *   G --> B{inside the licence?}
 *   E --> B
 *   M --> B
 *   B -->|no| D[needs a decision: hand back, nothing kept]
 *   B -->|yes| T[rerun the failing step alone, scrubbed]
 *   T -->|fails| A{attempts left?}
 *   A -->|yes| R
 *   A -->|no| N
 *   T -->|passes| C[commit as zthr-fixloop with trailers; full checks run on the push]
 * ```
 *
 *   node tools/fixloop.ts --log <gh run view --log-failed output> --workflow <file> --base <sha> [--root <checkout>]
 *        [--attempts 3] [--pr-attempts 6] [--project P] [--max-usd 0.25] [--out result.json] [--report report.md]
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

// ---------------------------------------------------------------------------------------------------------------------
// The failure, as GitHub's failed-step log gives it.

export interface Failure {
  readonly job: string;
  readonly step: string;
  /** The failing step's lines, timestamps and ANSI colour removed. */
  readonly lines: readonly string[];
}

const ANSI = /\u001b\[[0-9;]*m/g;
const STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z ?/;

/** Each failing step in `gh run view --log-failed` output (job TAB step TAB line), in the order they appear. */
export function failures(log: string): Failure[] {
  const out = new Map<string, { job: string; step: string; lines: string[] }>();
  for (const raw of log.split(/\r?\n/)) {
    const parts = raw.split('\t');
    if (parts.length < 3) continue;
    const [job, step] = [parts[0]!.trim(), parts[1]!.trim()];
    if (!job || !step) continue;
    const line = parts.slice(2).join('\t').replace(STAMP, '').replace(ANSI, '');
    const k = `${job}\u0000${step}`;
    if (!out.has(k)) out.set(k, { job, step, lines: [] });
    out.get(k)!.lines.push(line);
  }
  return [...out.values()];
}

/**
 * What identifies a failure across runs: its job, step and the lines that say what failed, with anything that moves
 * between runs (times, durations, temp paths, ids, counts of milliseconds) taken out. The same fingerprint after a fix
 * means the fix did nothing.
 */
export function fingerprint(f: Failure): string {
  const said = f.lines
    .filter((l) => /\b(fail|failed|error|stale|not ok|expected|assert|refused|mismatch|missing|cannot|must)\b/i.test(l))
    .map((l) =>
      l
        .replace(/\/tmp\/[^\s'"]+/g, '/tmp/*')
        .replace(/\b\d+(\.\d+)?\s?(ms|s|m)\b/g, '#t')
        .replace(/\b[0-9a-f]{7,64}\b/g, '#h')
        .replace(/\s+/g, ' ')
        .trim(),
    )
    .filter(Boolean);
  return createHash('sha256').update([f.job, f.step, ...said].join('\n')).digest('hex').slice(0, 16);
}

// ---------------------------------------------------------------------------------------------------------------------
// The failing step's own command, read from the workflow file at the pull request's head.

export interface StepCommand {
  readonly run: string;
  /** Repository-relative; '.' for the root. */
  readonly cwd: string;
  /** The job's install steps before it (npm ci, npm install), each with its directory: run first, scripts off. */
  readonly setup?: readonly { run: string; cwd: string }[];
}

/** An install step the rerun needs first: npm ci or npm install, alone or chained, and nothing else. */
const INSTALL = /^npm (ci|install)\b[^;|&<>`$]*$/;

/** GitHub's display name of a step with no name: "Run " and its command's first line. */
const shownName = (s: { name?: unknown; run?: unknown; uses?: unknown }) =>
  typeof s.name === 'string' ? s.name : typeof s.run === 'string' ? `Run ${s.run.split('\n')[0]!.trim()}` : typeof s.uses === 'string' ? `Run ${s.uses}` : '';

/** The command of the step that failed, or null when it is not a run step of this workflow (an action, a setup). */
export function stepCommand(workflowYaml: string, job: string, step: string): StepCommand | null {
  let w: { jobs?: Record<string, { name?: string; defaults?: { run?: { 'working-directory'?: string } }; steps?: { name?: string; run?: string; uses?: string; 'working-directory'?: string }[] }> };
  try {
    w = parse(workflowYaml) as typeof w;
  } catch {
    return null;
  }
  for (const [key, j] of Object.entries(w?.jobs ?? {})) {
    if (j.name !== job && key !== job) continue;
    const steps = j.steps ?? [];
    const at = steps.findIndex((x) => shownName(x) === step || shownName(x).startsWith(step) || step.startsWith(shownName(x)));
    const s = steps[at];
    if (!s || typeof s.run !== 'string') return null;
    if (/\$\{\{/.test(s.run)) return null; // a command built from the event's values is not run outside the event
    const dir = (x: { 'working-directory'?: string }) => (x['working-directory'] ?? j.defaults?.run?.['working-directory'] ?? '.').replace(/^\.\/?/, '') || '.';
    const setup = steps
      .slice(0, at)
      .filter((x): x is { run: string; 'working-directory'?: string } => typeof x.run === 'string' && !/\$\{\{/.test(x.run))
      .flatMap((x) => {
        // A chain of commands: follow its cd's, keep only its installs.
        let cwd = dir(x);
        const out: { run: string; cwd: string }[] = [];
        for (const part of x.run.split(/\s*&&\s*/).map((p) => p.trim())) {
          const cd = /^cd ([\w./-]+)$/.exec(part);
          if (cd) cwd = cwd === '.' ? cd[1]! : `${cwd}/${cd[1]}`;
          else if (INSTALL.test(part)) out.push({ run: part, cwd });
        }
        return out;
      });
    return { run: s.run, cwd: dir(s), ...(setup.length ? { setup } : {}) };
  }
  return null;
}

// ---------------------------------------------------------------------------------------------------------------------
// The licence: what the loop may change, checked on every change before it is kept.

/** Paths the loop never changes: anything here is a decision, not a fix. */
export const NEVER: readonly RegExp[] = [
  /^control\//, // the control plane: people, keys, rules, proposals
  /^\.github\//, // workflows and their settings
  /(^|\/)intent\.md$/, // the intent is the datum
  /(^|\/)PAPER\.md$/,
  /(^|\/)(LICENSE|LICENSING\.md|CITATION\.cff|SECURITY\.md)$/,
  /^firestore\.rules$/,
  /^firebase\.json$/,
  /(^|\/)package(-lock)?\.json$/, // dependencies are a supply-chain decision
  /^intent\/src\/governance\//, // the gates themselves
  /^intent\/tools\/(gates|goalposts|live-rules|fixloop|review-seat-setup)\.ts$/,
  /^intent\/tools\/review-seat/,
  /^intent\/catalog\/models\.json$/, // model pins and families
  /^intent\/factory\/prices\.json$/,
  /^tools\/(crew|mutation|supply)\//, // the crew's and the gauges' own tools
  /(^|\/)\.env/,
];

export interface Change {
  readonly path: string;
  /** A (added), M (modified), D (deleted), R (renamed). */
  readonly status: string;
  readonly added: readonly string[];
  readonly removed: readonly string[];
}

const TEST_FILE = /(\.test\.[cm]?[jt]sx?|\.spec\.[cm]?[jt]sx?)$|(^|\/)test\//;
const ASSERTS = /\bassert\b|\bexpect\(|\.(equal|deepEqual|strictEqual|match|ok|throws|rejects|doesNotMatch|notEqual)\(|\btest\(|\bit\(|\bdescribe\(/;
const WEAKEN = /\.(skip|only|todo)\(|\b(skip|todo)\s*:\s*(true|['"])|\bxit\(|\bxdescribe\(/;
/** Silencing a checker anywhere: the type checker, the linter, a coverage or mutation gauge. */
const SILENCE = /@ts-(ignore|nocheck|expect-error)|eslint-disable|istanbul ignore|c8 ignore|Stryker disable/;

/** Why a set of changes is outside the licence; empty when every change is inside it. */
export function licence(changes: readonly Change[], o: { maxLines?: number } = {}): string[] {
  const why: string[] = [];
  let lines = 0;
  for (const c of changes) {
    lines += c.added.length + c.removed.length;
    const hit = NEVER.find((r) => r.test(c.path));
    if (hit) why.push(`${c.path} is not the loop's to change (${hit.source}): that is a decision`);
    if (c.status.startsWith('D')) why.push(`${c.path} would be deleted: the loop never removes a file`);
    if (c.status.startsWith('R')) why.push(`${c.path} would be renamed: the loop never moves a file`);
    const hush = c.added.find((l) => SILENCE.test(l));
    if (hush) why.push(`${c.path} would skip, narrow or silence a check (${hush.trim().slice(0, 80)})`);
    if (TEST_FILE.test(c.path)) {
      const gone = c.removed.filter((l) => ASSERTS.test(l)).length;
      const kept = c.added.filter((l) => ASSERTS.test(l)).length;
      if (gone > kept) why.push(`${c.path} would lose ${gone - kept} assertion(s) or test(s): a test is never weakened to make it pass`);
      const weak = c.added.find((l) => WEAKEN.test(l));
      if (weak) why.push(`${c.path} would skip, narrow or silence a test (${weak.trim().slice(0, 80)})`);
    }
  }
  if (o.maxLines !== undefined && lines > o.maxLines) why.push(`the change is ${lines} lines, more than the ${o.maxLines} a model's fix may be`);
  return why;
}

// ---------------------------------------------------------------------------------------------------------------------
// Remedies that need no model.

export interface Generator {
  /** The command as a check names it, after "run" or "run:". */
  readonly names: RegExp;
  readonly cwd: string;
  readonly argv: readonly string[];
}

/** Generators the loop may run because a failing check named them. Each rewrites only what it generates. */
export const GENERATORS: readonly Generator[] = [
  { names: /node tools\/docs\.ts --write/, cwd: 'intent', argv: ['node', 'tools/docs.ts', '--write'] },
  { names: /node tools\/examples\.ts --write/, cwd: 'intent', argv: ['node', 'tools/examples.ts', '--write'] },
  { names: /node tools\/answers\.ts --write/, cwd: 'intent', argv: ['node', 'tools/answers.ts', '--write'] },
  { names: /node tools\/papers-page\.ts\b/, cwd: 'intent', argv: ['node', 'tools/papers-page.ts'] },
  { names: /node tools\/docs-check\.ts --write/, cwd: 'files', argv: ['node', 'tools/docs-check.ts', '--write'] },
];

/** The listed generators a failure names as its own remedy, each once. A command not on the list is never run. */
export function namedRemedies(f: Failure): Generator[] {
  const said = f.lines.filter((l) => /\brun:?\s+node\b|\bthen run\b|\bregenerate\b/i.test(l)).join('\n');
  return GENERATORS.filter((g) => g.names.test(said));
}

/** A text file's bytes with CRLF put back to LF, or null when it has none or is not text. */
export function toLf(bytes: Buffer): Buffer | null {
  if (bytes.includes(0)) return null;
  const s = bytes.toString('utf8');
  if (!s.includes('\r\n')) return null;
  return Buffer.from(s.replace(/\r\n/g, '\n'), 'utf8');
}

// ---------------------------------------------------------------------------------------------------------------------
// The model's remedy: one pinned model proposes a patch, and the patch is held to the licence like any other change.

export interface Proposal {
  readonly patch: string;
  readonly costUsd: number;
  readonly responseId: string;
  readonly model: string;
}

export type Propose = (f: Failure, files: readonly { path: string; text: string }[]) => Promise<Proposal | null>;

export const FIX_SYSTEM = [
  'You fix a failing continuous-integration step in a pull request. You are licensed for mechanical fixes only: the',
  'kind a careful engineer makes without asking anyone, such as an out-of-date generated value, a typo in a name, a',
  'missing import, a count in a test that a deliberate change moved, a lint or type error with one obvious repair.',
  'You may not change what any test asserts to make it pass unless the failure shows the code is right and the',
  'expectation is out of date; you may not delete, skip or loosen a test; you may not change rules, thresholds,',
  'intent, workflows or dependencies. If the fix needs any of those, or you are not sure, answer with',
  '{"patch": null, "why": "<one sentence>"}. Otherwise answer with {"patch": "<a unified diff against the files given,',
  'paths relative to the repository root, with a/ and b/ prefixes>"} and nothing else.',
].join('\n');

/** The files a failure's lines name, that exist in the repository, smallest first, within a character budget. */
export function namedFiles(f: Failure, read: (p: string) => string | null, budget = 60_000): { path: string; text: string }[] {
  const seen = new Set<string>();
  for (const l of f.lines) for (const m of l.matchAll(/(?:^|[\s('"`])((?:[\w.-]+\/)*[\w.-]+\.(?:ts|tsx|js|mjs|json|md|yaml|yml|css|html))(?::\d+)?/g)) seen.add(m[1]!.replace(/^\.\//, ''));
  const out: { path: string; text: string }[] = [];
  let used = 0;
  const candidates = [...seen].flatMap((p) => [p, `intent/${p}`, `files/${p}`]).map((p) => ({ p, t: read(p) })).filter((x): x is { p: string; t: string } => x.t !== null);
  for (const { p, t } of candidates.sort((a, b) => a.t.length - b.t.length)) {
    if (out.some((o) => o.path === p) || used + t.length > budget) continue;
    out.push({ path: p, text: t });
    used += t.length;
  }
  return out;
}

/** The user turn for the model: the failing step, its lines, and the files they name. */
export function fixPrompt(f: Failure, files: readonly { path: string; text: string }[]): string {
  const tail = f.lines.slice(-200).join('\n');
  return [`Job: ${f.job}`, `Step: ${f.step}`, '', 'The step failed with:', '```', tail, '```', '', ...files.flatMap((x) => [`File: ${x.path}`, '```', x.text, '```', ''])].join('\n');
}

/** The patch in the model's answer, or null when it declined or answered with something else. */
export function patchOf(text: string): string | null {
  const a = text.indexOf('{');
  const b = text.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  try {
    const j = JSON.parse(text.slice(a, b + 1)) as { patch?: unknown };
    return typeof j.patch === 'string' && /^(diff --git|--- )/m.test(j.patch) ? j.patch : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// The loop.

export interface Exec {
  (argv: readonly string[], o: { cwd: string; env?: Record<string, string>; input?: string; timeoutMs?: number }): { status: number; out: string };
}

/** Variables the rerun must never see: cloud and GitHub credentials, and the loop's own settings. */
const SECRET = /^(GOOGLE_|CLOUDSDK_|GCLOUD_|GCP_|ACTIONS_|GITHUB_TOKEN$|GH_TOKEN$|APP_|FIXLOOP_|ANTHROPIC_|CLAUDE_|CREW_|OPENAI_|AWS_|AZURE_|NPM_TOKEN$|NODE_AUTH_TOKEN$)/;
export const scrubbed = (env: NodeJS.ProcessEnv = process.env): Record<string, string> =>
  Object.fromEntries(Object.entries(env).filter((e): e is [string, string] => e[1] !== undefined && !SECRET.test(e[0])));

/** Runs commands in a checkout: cwd is relative to its root. */
export const execIn =
  (root: string): Exec =>
  (argv, o) => {
    const r = spawnSync(argv[0]!, argv.slice(1), { cwd: resolve(root, o.cwd), env: o.env ?? scrubbed(), input: o.input, encoding: 'utf8', timeout: o.timeoutMs ?? 1_800_000, maxBuffer: 64 * 1024 * 1024 });
    return { status: r.status ?? 1, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
  };
export const realExec: Exec = execIn(ROOT);

/** What the working tree changed against HEAD, as the licence reads it. */
export function changesOf(exec: Exec): Change[] {
  exec(['git', 'add', '-N', '.'], { cwd: '.' });
  const names = exec(['git', 'diff', '--name-status', '-M', 'HEAD'], { cwd: '.' }).out.trim();
  if (!names) return [];
  return names.split('\n').map((l) => {
    const [status, ...paths] = l.split('\t');
    const path = paths.at(-1)!;
    const diff = exec(['git', 'diff', '--no-color', '-U0', 'HEAD', '--', ...paths], { cwd: '.' }).out.split('\n');
    return {
      path,
      status: status!,
      added: diff.filter((d) => d.startsWith('+') && !d.startsWith('+++')).map((d) => d.slice(1)),
      removed: diff.filter((d) => d.startsWith('-') && !d.startsWith('---')).map((d) => d.slice(1)),
    };
  });
}

export interface Options {
  readonly log: string;
  /** The workflow file's text at the head, for the failing step's command. */
  readonly workflow: string;
  /** The pull request's base commit: LF is restored only in files the pull request changed. */
  readonly base: string;
  /** Attempts in this run. */
  readonly attempts?: number;
  /** Fix-loop commits already on the pull request, and the fingerprints they fixed (from their trailers). */
  readonly earlier?: readonly { fingerprint: string }[];
  /** Most fix-loop commits on one pull request. */
  readonly prAttempts?: number;
  readonly propose?: Propose | null;
  readonly maxUsd?: number;
  /** A prefix the rerun runs under: in CI, a namespace with no network. */
  readonly prefix?: readonly string[];
  readonly exec?: Exec;
  /** The checkout's root, for the files the loop reads and writes itself. */
  readonly root?: string;
}

export type Outcome = 'fixed' | 'needs-decision' | 'no-progress' | 'out-of-attempts' | 'nothing-to-fix';

export interface Result {
  readonly outcome: Outcome;
  readonly failure: { job: string; step: string; fingerprint: string } | null;
  readonly how: string[];
  readonly why: string[];
  readonly changed: string[];
  readonly costUsd: number;
  readonly commit: string | null;
  readonly model: string | null;
}

const ME = { name: 'zthr-fixloop', email: '41898282+github-actions[bot]@users.noreply.github.com' };

/** One run of the loop on the checked-out head of a pull request. Commits (never pushes) when it fixes the step. */
export async function fixLoop(o: Options): Promise<Result> {
  const exec = o.exec ?? realExec;
  const fs = failures(o.log);
  const base = { how: [] as string[], why: [] as string[], changed: [] as string[], costUsd: 0, commit: null, model: null as string | null };
  // The first failing step that is a command of this workflow: an action that failed (checkout, setup) is not ours.
  const first = fs.map((f) => ({ f, cmd: stepCommand(o.workflow, f.job, f.step) })).find((x) => x.cmd !== null);
  if (!first) return { ...base, outcome: 'nothing-to-fix', failure: null, why: [fs.length ? `no failing step is a run step of this workflow (${fs.map((f) => `${f.job} / ${f.step}`).join('; ')})` : 'the log names no failing step'] };
  const { f, cmd } = first as { f: Failure; cmd: StepCommand };
  const print = fingerprint(f);
  const failure = { job: f.job, step: f.step, fingerprint: print };
  if ((o.earlier ?? []).some((e) => e.fingerprint === print)) return { ...base, outcome: 'no-progress', failure, why: [`this failure (${print}) was already fixed once on this pull request and came back: the fix did not hold, so it needs a person`] };
  if ((o.earlier ?? []).length >= (o.prAttempts ?? 6)) return { ...base, outcome: 'out-of-attempts', failure, why: [`${o.earlier!.length} fix-loop commits are already on this pull request, the most it makes`] };

  // The job's installs, once, with package scripts off so nothing in the pull request runs while they install.
  for (const st of cmd.setup ?? []) {
    const r = exec(['bash', '-eo', 'pipefail', '-c', `${st.run} --ignore-scripts`], { cwd: st.cwd, env: scrubbed() });
    if (r.status !== 0) return { ...base, outcome: 'needs-decision', failure, why: [`the job's install step (${st.run} in ${st.cwd}) failed here: ${r.out.slice(-300)}`] };
  }
  const rerun = () => exec([...(o.prefix ?? []), 'bash', '-eo', 'pipefail', '-c', cmd.run], { cwd: cmd.cwd, env: scrubbed() });
  const reset = () => {
    exec(['git', 'reset', '-q', '--hard', 'HEAD'], { cwd: '.' });
    exec(['git', 'clean', '-qfd', '--', '.'], { cwd: '.' });
  };
  const how: string[] = [];
  const why: string[] = [];
  let cost = 0;
  let model: string | null = null;
  let current: Failure = f;
  const root = o.root ?? ROOT;
  const named = async () => {
    const gens = namedRemedies(current);
    if (!gens.length) return null;
    for (const g of gens) {
      const r = exec([...(o.prefix ?? []), ...g.argv], { cwd: g.cwd, env: scrubbed() });
      if (r.status !== 0) return `the named remedy ${g.argv.join(' ')} failed: ${r.out.slice(-300)}`;
    }
    return `ran the remedy the check named: ${gens.map((g) => `(cd ${g.cwd} && ${g.argv.join(' ')})`).join('; ')}`;
  };
  const lineEndings = async () => {
    const files = exec(['git', 'diff', '--name-only', '--diff-filter=AM', `${o.base}...HEAD`], { cwd: '.' }).out.trim().split('\n').filter(Boolean);
    const fixed: string[] = [];
    for (const p of files) {
      const full = join(root, p);
      if (!existsSync(full)) continue;
      const lf = toLf(readFileSync(full));
      if (lf) {
        writeFileSync(full, lf);
        fixed.push(p);
      }
    }
    return fixed.length ? `restored LF line endings in ${fixed.join(', ')}` : null;
  };
  const byModel = async () => {
    if (!o.propose || cost >= (o.maxUsd ?? 0.25)) return null;
    const files = namedFiles(current, (p) => (existsSync(join(root, p)) ? readFileSync(join(root, p), 'utf8') : null));
    const p = await o.propose(current, files);
    if (!p) return null;
    cost += p.costUsd;
    model = p.model;
    const applied = exec(['git', 'apply', '--whitespace=nowarn', '--recount', '-'], { cwd: '.', input: p.patch });
    if (applied.status !== 0) return `MODEL:${p.model}'s patch did not apply: ${applied.out.slice(0, 300)}`;
    return `MODEL:applied ${p.model}'s patch (response ${p.responseId})`;
  };

  // The remedies that need no model come first, once each; then the model, again and again on whatever failure is
  // left, while attempts and spend last. A remedy that changed something and moved the failure is kept and built on;
  // one that left the same failure is undone.
  const attempts = o.attempts ?? 3;
  const sequence = [named, lineEndings, ...Array.from({ length: attempts }, () => byModel)];
  let tried = 0;
  let kept = 0;
  for (const remedy of sequence) {
    if (tried >= attempts) break;
    const before = exec(['git', 'stash', 'create'], { cwd: '.' }).out.trim();
    const raw = await remedy();
    if (raw === null) continue;
    tried++;
    const isModel = raw.startsWith('MODEL:');
    const did = isModel ? raw.slice(6) : raw;
    if (/did not apply|failed:/.test(did)) {
      why.push(did);
      continue;
    }
    const changes = changesOf(exec);
    if (!changes.length) {
      why.push(`${did}, which changed nothing`);
      continue;
    }
    const outside = licence(changes, isModel ? { maxLines: 400 } : {});
    if (outside.length) {
      reset();
      return { ...base, outcome: 'needs-decision', failure, how: [...how, did], why: [...why, ...outside], costUsd: cost, model };
    }
    const r = rerun();
    if (r.status === 0) {
      how.push(did);
      const changed = changes.map((c) => c.path);
      exec(['git', 'add', '-A', '--', ...changed], { cwd: '.' });
      const trailers = [`Fix-loop-fingerprint: ${print}`, `Fix-loop-step: ${f.job} / ${f.step}`, ...(model ? [`Co-authored-by: ${model} <fixloop@zthr.ai>`] : [])];
      const msg = `fix-loop: ${f.job} / ${f.step}\n\n${how.join('\n')}\n\n${trailers.join('\n')}\n`;
      const c = exec(['git', '-c', `user.name=${ME.name}`, '-c', `user.email=${ME.email}`, '-c', 'core.hooksPath=/dev/null', 'commit', '-q', '--no-verify', '-F', '-'], { cwd: '.', input: msg });
      if (c.status !== 0) return { ...base, outcome: 'needs-decision', failure, how, why: [...why, `the commit failed: ${c.out.slice(0, 300)}`], costUsd: cost, model };
      const sha = exec(['git', 'rev-parse', 'HEAD'], { cwd: '.' }).out.trim();
      return { outcome: 'fixed', failure, how, why, changed, costUsd: cost, commit: sha, model };
    }
    const next = failures(r.out.split('\n').map((l) => `${f.job}\t${f.step}\t${l}`).join('\n'))[0];
    if (next && fingerprint(next) !== fingerprint(current)) {
      // Progress: this failure is gone and another stands behind it. Keep the fix and go after the next one.
      how.push(did);
      why.push(`${did}; the step then failed on something else, which the next attempt takes`);
      current = next;
      kept++;
    } else {
      why.push(`${did}; the step failed the same way, so it was undone`);
      reset();
      if (before) exec(['git', 'stash', 'apply', '-q', before], { cwd: '.' });
    }
  }
  if (kept) reset();
  return { ...base, outcome: tried ? 'out-of-attempts' : 'needs-decision', failure, how: kept ? [] : how, why: why.length ? why : ['no remedy the loop is licensed for applies: the check named no listed generator, nothing had CRLF, and no model was given'], costUsd: cost, model };
}

/** The fingerprints fix-loop commits on the branch since the base fixed, from their trailers. */
export function earlierFixes(exec: Exec, base: string): { fingerprint: string }[] {
  const log = exec(['git', 'log', '--format=%an%x09%(trailers:key=Fix-loop-fingerprint,valueonly,separator=%x2C)', `${base}..HEAD`], { cwd: '.' }).out;
  return log
    .split('\n')
    .filter((l) => l.startsWith(`${ME.name}\t`))
    .map((l) => ({ fingerprint: l.split('\t')[1]!.trim() }))
    .filter((e) => e.fingerprint);
}

/** The pull request comment: what failed, what the loop did, and what is left for a person. */
export function report(r: Result): string {
  const head: Record<Outcome, string> = {
    fixed: 'Fixed, and the failing step passes again on its own. The full checks run on the push.',
    'needs-decision': 'Needs a decision. Nothing was changed.',
    'no-progress': 'Stopped: the same failure came back after a fix.',
    'out-of-attempts': 'Stopped: out of attempts.',
    'nothing-to-fix': 'Nothing for the fix loop here.',
  };
  return [
    `### Fix loop: ${head[r.outcome]}`,
    '',
    r.failure ? `**Failing step:** ${r.failure.job} / ${r.failure.step} (fingerprint \`${r.failure.fingerprint}\`)` : '',
    r.how.length ? `**Done:**\n${r.how.map((h) => `- ${h}`).join('\n')}` : '',
    r.changed.length ? `**Changed:** ${r.changed.map((c) => `\`${c}\``).join(', ')}` : '',
    r.why.length ? `**Why${r.outcome === 'fixed' ? ' (earlier attempts)' : ''}:**\n${r.why.map((w) => `- ${w}`).join('\n')}` : '',
    r.costUsd ? `**Model spend:** $${r.costUsd.toFixed(4)}${r.model ? ` (${r.model})` : ''}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}

// ---------------------------------------------------------------------------------------------------------------------
// The command line.

async function main(argv: string[]): Promise<number> {
  const arg = (k: string) => {
    const i = argv.indexOf(k);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const log = arg('--log');
  const workflow = arg('--workflow');
  const base = arg('--base');
  if (!log || !workflow || !base) {
    console.error('usage: node tools/fixloop.ts --log <failed log> --workflow <file> --base <sha> [--root <checkout>] [--attempts 3] [--pr-attempts 6] [--project P] [--max-usd 0.25] [--prefix "bash tools/crew/no-network.sh"] [--out result.json] [--report report.md]');
    return 2;
  }
  const project = arg('--project');
  let propose: Propose | null = null;
  if (project) {
    const { callSeat, cost, SEAT } = await import('../src/governance/review-seat.ts');
    const token = async () => {
      const r = spawnSync('gcloud', ['auth', 'print-access-token'], { encoding: 'utf8' });
      if (r.status !== 0) throw new Error('no Google access token');
      return r.stdout.trim();
    };
    propose = async (f, files) => {
      const c = await callSeat(project, token, FIX_SYSTEM, fixPrompt(f, files));
      const patch = patchOf(c.text);
      return patch ? { patch, costUsd: cost(c), responseId: c.responseId, model: SEAT.model } : null;
    };
  }
  const root = resolve(arg('--root') ?? ROOT);
  const exec = execIn(root);
  const r = await fixLoop({
    root,
    log: readFileSync(log, 'utf8'),
    workflow: readFileSync(workflow, 'utf8'),
    base,
    attempts: Number(arg('--attempts') ?? 3),
    prAttempts: Number(arg('--pr-attempts') ?? 6),
    earlier: earlierFixes(exec, base),
    propose,
    maxUsd: Number(arg('--max-usd') ?? 0.25),
    prefix: arg('--prefix')?.split(' ').filter(Boolean) ?? [],
    exec,
  });
  const out = arg('--out');
  if (out) writeFileSync(out, `${JSON.stringify(r, null, 2)}\n`);
  const rep = arg('--report');
  if (rep) writeFileSync(rep, `${report(r)}\n`);
  console.log(report(r));
  return r.outcome === 'fixed' ? 0 : r.outcome === 'nothing-to-fix' ? 0 : 3;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exit(await main(process.argv.slice(2)));
