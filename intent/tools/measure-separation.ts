/**
 * Measure and product, separated: the check on one change (src/fixtures/control-plane.ts says what it enforces, and
 * src/fixtures/strength.ts how a measure that moved is judged).
 *
 *   node tools/measure-separation.ts
 *
 * Nothing the change controls chooses what is judged. The base is read from the event that started the run
 * (GITHUB_EVENT_PATH: a pull request's base, or the commit a push started from), and outside CI it is the nearest
 * merge-base with a branch on the remote. With no base, or history it cannot read, the change is NOT RUN, which
 * fails. There is no switch to skip the prior policy.
 */
import { spawnSync } from 'node:child_process';
import ts from 'typescript';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { weakenedWorkflow } from '../src/fixtures/actions-sim.ts';
import { classify, controlPlane, isRunConfig, isTest, judge, JUDGE_WORKFLOWS, type ControlPlane, type FileChange, type Judgement } from '../src/fixtures/control-plane.ts';
import { deriveBase, git, isShallow, revParse, showAt, tempWorktree } from '../src/fixtures/git.ts';

export { deriveBase };
import { authorizationIn } from '../src/fixtures/intent-lock.ts';
import { reviewState } from '../src/fixtures/reviews.ts';
import { added, isCode } from '../src/fixtures/capability.ts';
import { challengeNewTest, challengeTest, importGraph, priorProofs, replay, testsReaching, testSupport, type TestChallenge } from '../src/fixtures/strength.ts';
import { apply, mutants, sample } from '../src/fixtures/mutate.ts';
import { detects, runMany, unknown } from '../src/fixtures/test-run.ts';
import { readFileSync } from 'node:fs';
import { foldersOf } from './unknown-state.ts';

const needsText = (p: string) => isTest(p) || p === 'intent/tools/gates.ts' || /^intent\/eval\/mutation\/[^/]+\.json$/.test(p) || /(^|\/)package\.json$/.test(p) || isRunConfig(p);

/** The change from base to head, file by file, with the text the rules read. One diff, parsed per file. */
export function gather(repo: string, base: string, head: string): FileChange[] | null {
  const ns = git(repo, ['diff', '--name-status', '--no-renames', '-z', base, head]);
  const patch = git(repo, ['diff', '--no-renames', '--no-ext-diff', '-U0', '--src-prefix=a/', '--dst-prefix=b/', base, head]);
  if (ns === null || patch === null) return null;
  const lines = new Map<string, { added: string[]; removed: string[] }>();
  let cur: { added: string[]; removed: string[] } | undefined;
  for (const l of patch.split('\n')) {
    const m = /^diff --git a\/(.*) b\/(.*)$/.exec(l);
    if (m) {
      cur = { added: [], removed: [] };
      lines.set(m[2]!, cur);
      lines.set(m[1]!, cur);
      continue;
    }
    if (!cur || l.startsWith('+++ ') || l.startsWith('--- ')) continue;
    if (l.startsWith('+')) cur.added.push(l.slice(1));
    else if (l.startsWith('-')) cur.removed.push(l.slice(1));
  }
  const parts = ns.split('\0').filter(Boolean);
  const out: FileChange[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const status = parts[i]![0] as 'A' | 'M' | 'D';
    const path = parts[i + 1]!;
    const d = lines.get(path) ?? { added: [], removed: [] };
    out.push({ path, status: status === 'A' || status === 'D' ? status : 'M', added: d.added, removed: d.removed, ...(needsText(path) ? { before: status === 'A' ? null : showAt(repo, base, path), after: status === 'D' ? null : showAt(repo, head, path) } : {}) });
  }
  return out;
}

export interface Outcome {
  readonly state: 'pass' | 'fail' | 'not run';
  readonly problems: readonly string[];
  readonly judgement?: Judgement;
  readonly challenges?: readonly TestChallenge[];
}

/** A checkout of the head beside the repository, with the intent's dependencies linked in, removed however the run ends. */
const checkout = (repo: string, head: string, nodeModules: string | null) => tempWorktree(repo, head, nodeModules, 'zthr-head-');

/** Null when one of the cited entries is the holder's signed authorization for exactly this path at the head; otherwise why not. */
function authorizedProblem(repo: string, base: string, head: string, path: string, cited: readonly string[]): string | null {
  const blob = git(repo, ['rev-parse', `${head}:${path}`])?.trim() ?? '';
  if (!cited.length) return 'none is cited';
  const verdicts = cited.map((x) => authorizationIn(repo, base, x, path, blob));
  return verdicts.includes(null) ? null : verdicts.filter(Boolean).join('; ');
}

/**
 * Whether a test encodes a locked intent (Class I when its expectation moves): it sits in a product's folder, or the
 * product's files at the base name it. Null when it does not; otherwise where it is named.
 */
export function intentBound(repo: string, base: string, test: string): string | null {
  const dirs = [...new Set((git(repo, ['ls-tree', '-r', '--name-only', base]) ?? '').split('\n').flatMap((f) => {
    const m = /^(.+?)\/ws\/(?:sources\/|answers\.json$|journeys\.json$|people\.json$|options\.json$)/.exec(f) ?? /^(intent\/(?:factory\/walks|own-intent|examples)\/[^/]+)\//.exec(f);
    return m ? [m[1]!] : [];
  }))];
  const own = dirs.find((d) => test.startsWith(`${d}/`));
  if (own) return `it is part of ${own}`;
  if (!dirs.length) return null;
  const needles = [test, test.replace(/^intent\//, '')];
  for (const n of needles) {
    const hit = git(repo, ['grep', '-l', '-F', '-e', n, base, '--', ...dirs]);
    if (hit && hit.trim()) return `${hit.trim().split('\n')[0]!.replace(`${base}:`, '')} names it`;
  }
  return null;
}

/** Where the governed path's time goes, phase by phase (printed by the command). */
export const phases: [string, number][] = [];
let phaseAt = 0;
function phase(name: string): void {
  const now = Date.now();
  if (phases.length) phases[phases.length - 1]![1] = now - phaseAt;
  phases.push([name, 0]);
  phaseAt = now;
}

/** The lines of `path` the change added or rewrote, by number at the head. */
function changedLines(repo: string, base: string, head: string, path: string): Set<number> {
  const out = new Set<number>();
  for (const m of (git(repo, ['diff', '-U0', '--no-ext-diff', base, head, '--', path]) ?? '').matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)) {
    const start = Number(m[1]);
    const n = m[2] === undefined ? 1 : Number(m[2]);
    for (let i = 0; i < n; i++) out.add(start + i);
  }
  return out;
}

/**
 * Defects planted in the changed lines of each changed product file (a random sample of at most 24 per file, run
 * several at once), against every test of the head that reaches the file: one that no test catches, or a changed file
 * no test reaches, is a problem. A planted run that timed out or could not be believed is NOT RUN.
 */
export function changedLinesProblems(repo: string, base: string, head: string, tree: string, files: readonly string[]): string[] {
  if (!files.length) return [];
  const problems: string[] = [];
  const graph = importGraph(repo, head);
  for (const f of files) {
    const lines = changedLines(repo, base, head, f);
    if (!lines.size || !existsSyncSafe(join(tree, f))) continue;
    const text = readFileSync(join(tree, f), 'utf8');
    const lineOf = (pos: number) => text.slice(0, pos).split('\n').length;
    const ms = sample(mutants(text, f).filter((m) => m.behavioural && lines.has(lineOf(m.start))), 24);
    if (!ms.length) continue;
    const tests = testsReaching(repo, head, [f], graph).filter((t) => !t.includes('/fixtures/') || t.endsWith('.test.ts'));
    if (!tests.length) {
      problems.push(`${f}: changed product code that no test reaches, so no defect planted in it could be caught`);
      continue;
    }
    const place = (t: string) => (t.startsWith('intent/') ? { cwd: join(tree, 'intent'), file: t.slice('intent/'.length) } : { cwd: tree, file: t });
    const target = join(tree, f);
    const jobs = ms.flatMap((m) => tests.map((t) => ({ ...place(t), timeoutMs: 120_000, planted: { file: target, source: apply(text, m) } })));
    const runs = runMany(jobs);
    let unsure = 0;
    const survivors: string[] = [];
    for (const [i, m] of ms.entries()) {
      const mine = runs.slice(i * tests.length, (i + 1) * tests.length);
      if (mine.some(detects)) continue;
      if (mine.some(unknown)) unsure++;
      else survivors.push(`line ${lineOf(m.start)} (${m.label})`);
    }
    if (survivors.length) problems.push(`${f}: ${survivors.length} of ${ms.length} defect(s) planted in its changed lines survive every test that reaches it: ${survivors.slice(0, 4).join(', ')}`);
    else if (unsure) problems.push(`NOT RUN: ${f}: ${unsure} planted run(s) in its changed lines timed out or could not be believed`);
  }
  return problems;
}

const existsSyncSafe = (p: string) => {
  try {
    return readFileSync(p) !== null;
  } catch {
    return false;
  }
};

/** Trailers the change's commits carry, by key: each value as written. */
function trailers(repo: string, base: string, head: string, key: string): string[] {
  return (git(repo, ['log', `--format=%(trailers:key=${key},valueonly)`, `${base}..${head}`]) ?? '').split('\n').map((x) => x.trim()).filter(Boolean);
}

/** Settings that check more when on. `strict` turns on the strict family unless one is set on its own. */
const STRICT_FAMILY = ['noImplicitAny', 'strictNullChecks', 'strictFunctionTypes', 'strictBindCallApply', 'strictPropertyInitialization', 'strictBuiltinIteratorReturn', 'noImplicitThis', 'alwaysStrict', 'useUnknownInCatchVariables'];
const ON = ['strict', ...STRICT_FAMILY, 'noUncheckedIndexedAccess', 'exactOptionalPropertyTypes', 'noImplicitOverride', 'noImplicitReturns', 'noFallthroughCasesInSwitch', 'verbatimModuleSyntax', 'erasableSyntaxOnly', 'noUnusedLocals', 'noUnusedParameters', 'noPropertyAccessFromIndexSignature', 'isolatedModules', 'forceConsistentCasingInFileNames', 'checkJs'];
/** Settings that check less when on. */
const OFF = ['skipLibCheck', 'skipDefaultLibCheck', 'noCheck', 'suppressImplicitAnyIndexErrors', 'suppressExcessPropertyErrors', 'noStrictGenericChecks', 'allowUnreachableCode', 'allowUnusedLabels', 'noEmitOnError'];

/** A setting as the compiler would apply it: set, or implied by `strict`. */
function effective(o: Record<string, unknown>, k: string): boolean {
  if (typeof o[k] === 'boolean') return o[k] as boolean;
  if (STRICT_FAMILY.includes(k)) return o['strict'] === true;
  if (k === 'allowUnreachableCode' || k === 'allowUnusedLabels') return false;
  return false;
}

/** The test files a `node --test` script runs, from its quoted globs, among the tracked files. */
function suiteOf(script: string, files: readonly string[]): Set<string> {
  const globs = [...script.matchAll(/"([^"]+)"|'([^']+)'|(\S+\.test\.\S+|\S*\*\S*)/g)].map((m) => m[1] ?? m[2] ?? m[3]!).filter((g) => /\*|\.test\./.test(g));
  const re = globs.map((g) => new RegExp(`^${g.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*\//g, '(?:.*/)?').replace(/\*\*/g, '.*').replace(/\*/g, '[^/]*')}$`));
  return new Set(files.filter((f) => re.some((r) => r.test(f))));
}

/**
 * Comments that tell the type checker to look away, found as the type checker finds them (its own scanner's comment
 * directives, and @ts-nocheck where it is honoured): a block comment counts, words in a string or a sentence do not.
 */
export function suppressions(text: string | null | undefined, fileName: string): number {
  if (!text) return 0;
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, /\.[cm]?jsx?$/.test(fileName) ? ts.ScriptKind.JS : ts.ScriptKind.TS) as ts.SourceFile & { commentDirectives?: unknown[]; checkJsDirective?: { enabled: boolean } };
  return (sf.commentDirectives?.length ?? 0) + (sf.checkJsDirective && !sf.checkJsDirective.enabled ? 1 : 0);
}

/** The arguments of a `node --test` command other than the file patterns: flags that change what runs. */
function flagsOf(cmd: string): string[] {
  return (cmd.match(/"[^"]*"|'[^']*'|\S+/g) ?? []).filter((t) => !/\*|\.test\./.test(t.replace(/^["']|["']$/g, '')));
}

/** A configuration that runs fewer tests or checks less than it did: a script, the type checker, the package manager. */
function weakerConfig(repo: string, head: string, changes: readonly FileChange[], base: string): string[] {
  const problems: string[] = [];
  for (const c of changes) {
    // A comment that switches the type checker off, anywhere: the checker is a measure of every file.
    if (/\.(ts|mts|cts|tsx|js|mjs)$/.test(c.path)) {
      const n = c.status === 'D' ? 0 : suppressions(c.after !== undefined ? c.after : showAt(repo, head, c.path), c.path) - suppressions(c.status === 'A' ? null : c.before !== undefined ? c.before : showAt(repo, base, c.path), c.path);
      if (n > 0) problems.push(`weakens a measure: ${c.path} adds ${n} comment(s) that turn the type checker off (@ts-nocheck, @ts-ignore, @ts-expect-error)`);
    }
    if (/(^|\/)(\.npmrc|\.yarnrc(\.yml)?|\.pnpmfile\.c?js|\.node-options)$/.test(c.path)) {
      problems.push(`weakens a measure: ${c.path} ${c.status === 'A' ? 'added' : c.status === 'D' ? 'deleted' : 'changed'}: it decides how every script runs (script-shell, ignore-scripts, node-options), so it moves only with the holder's leave`);
      continue;
    }
    if (!c.before || c.status === 'D') {
      if (c.status === 'D' && (/(^|\/)package\.json$/.test(c.path) || isRunConfig(c.path))) problems.push(`weakens a measure: ${c.path} deleted`);
      continue;
    }
    let b: Record<string, unknown>;
    let a: Record<string, unknown>;
    try {
      b = JSON.parse(c.before) as Record<string, unknown>;
      a = JSON.parse(c.after ?? '{}') as Record<string, unknown>;
    } catch {
      if (/(^|\/)package\.json$/.test(c.path) || isRunConfig(c.path)) problems.push(`NOT RUN: ${c.path} cannot be read as JSON`);
      continue;
    }
    if (/(^|\/)(tsconfig|jsconfig)[^/]*\.json$/.test(c.path)) {
      const bo = (b['compilerOptions'] ?? {}) as Record<string, unknown>;
      const ao = (a['compilerOptions'] ?? {}) as Record<string, unknown>;
      for (const k of ON) if (effective(bo, k) && !effective(ao, k)) problems.push(`weakens a measure: ${c.path} turns off ${k}`);
      for (const k of OFF) if (!effective(bo, k) && effective(ao, k) && k !== 'noEmitOnError') problems.push(`weakens a measure: ${c.path} turns on ${k}`);
      if (JSON.stringify(b['extends'] ?? null) !== JSON.stringify(a['extends'] ?? null)) problems.push(`weakens a measure: ${c.path} extends something else, which the type checker's strictness then comes from`);
      const inc = (x: Record<string, unknown>, k: string) => new Set((x[k] as string[] | undefined) ?? []);
      for (const k of ['include', 'files']) for (const i of inc(b, k)) if (!inc(a, k).has(i)) problems.push(`weakens a measure: ${c.path} no longer ${k === 'files' ? 'lists' : 'includes'} ${i}`);
      if (!b['include'] && !b['files'] && (a['include'] || a['files'])) problems.push(`weakens a measure: ${c.path} narrows what it checks from every file to a list`);
      for (const e of inc(a, 'exclude')) if (!inc(b, 'exclude').has(e)) problems.push(`weakens a measure: ${c.path} now excludes ${e}`);
      if (JSON.stringify(b['references'] ?? null) !== JSON.stringify(a['references'] ?? null)) problems.push(`weakens a measure: ${c.path} changes its project references`);
    }
    if (/(^|\/)package\.json$/.test(c.path)) {
      const bs = (b['scripts'] ?? {}) as Record<string, string>;
      const as = (a['scripts'] ?? {}) as Record<string, string>;
      const dir = c.path.includes('/') ? c.path.slice(0, c.path.lastIndexOf('/') + 1) : '';
      const files = (git(repo, ['ls-tree', '-r', '--name-only', head, '--', dir || '.']) ?? '').split('\n').filter(Boolean).map((f) => f.slice(dir.length));
      for (const [k, v] of Object.entries(bs)) {
        const nv = as[k];
        if (nv === undefined) {
          problems.push(`weakens a measure: ${c.path} drops the ${k} script`);
          continue;
        }
        if (/node --test/.test(v)) {
          const gone = [...suiteOf(v, files)].filter((f) => !suiteOf(nv, files).has(f));
          if (gone.length) problems.push(`weakens a measure: ${c.path} ${k} no longer runs ${gone.length} test file(s), e.g. ${gone.slice(0, 3).join(', ')}`);
          // Any flag added or taken away (a shard, a name or skip pattern, an --import, an only, a timeout) changes
          // what runs; only more file patterns may be added.
          const fb = flagsOf(v);
          const fa = flagsOf(nv);
          if (fb.join(' ') !== fa.join(' ')) problems.push(`weakens a measure: ${c.path} ${k} runs \`node --test\` with other flags (${fa.filter((x) => !fb.includes(x)).join(' ') || 'some removed'}), which changes what runs`);
        }
        const steps = (x: string) => x.split('&&').map((y) => y.trim()).filter(Boolean);
        const lost = steps(v).filter((x) => !steps(nv).includes(x) && !/node --test/.test(x));
        if (lost.length) problems.push(`weakens a measure: ${c.path} ${k} no longer runs ${lost.map((x) => `\`${x}\``).join(', ')}`);
      }
      for (const k of ['pre', 'post']) for (const [name, v] of Object.entries(as)) if (name.startsWith(k) && bs[name] !== v) problems.push(`weakens a measure: ${c.path} adds or changes the ${name} script, which runs around another`);
    }
  }
  return problems;
}

export function run(repo: string, base: string | null, head = 'HEAD', o: { execute?: boolean; cp?: ControlPlane; nodeModules?: string | null; replayProduct?: boolean } = {}): Outcome {
  if (!base) return { state: 'not run', problems: ['NOT RUN: no base to judge the change from (none in the event that started the run, and no remote branch to measure from)'] };
  if (isShallow(repo)) return { state: 'not run', problems: ['NOT RUN: the clone is shallow, so the change cannot be read whole'] };
  const b = revParse(repo, base);
  const h = revParse(repo, head);
  if (!b || !h) return { state: 'not run', problems: [`NOT RUN: cannot read ${!b ? `the base ${base}` : `the head ${head}`}`] };
  const mb = git(repo, ['merge-base', b, h])?.trim();
  if (!mb) return { state: 'not run', problems: [`NOT RUN: ${base} and ${head} share no history`] };
  const changes = gather(repo, mb, h);
  if (!changes) return { state: 'not run', problems: ['NOT RUN: git could not diff the change'] };
  const graph = importGraph(repo, mb);
  const helpers = testSupport(graph);
  const j = judge(changes, o.cp ?? controlPlane(repo), helpers);
  const problems = [...j.problems, ...weakerConfig(repo, h, changes, mb)];
  // Code under test that reaches the process it is tested in can forge or dodge its own tests: the product, its
  // tests and their support may add no such reach (src/fixtures/capability.ts). The control plane travels alone.
  for (const c of changes) {
    if (c.status === 'D' || !isCode(c.path)) continue;
    const kind = helpers.has(c.path) ? 'test' : classify(c.path, o.cp ?? controlPlane(repo));
    if (kind !== 'product' && kind !== 'test') continue;
    const after = c.after !== undefined ? c.after : showAt(repo, h, c.path);
    if (after === null || after === undefined) continue;
    const before = c.status === 'A' ? null : c.before !== undefined ? c.before : showAt(repo, mb, c.path);
    for (const r of added(before ?? null, after, c.path)) problems.push(`${c.path}: reaches what code under test may not: ${r.what} (line ${r.line}); code that can touch the process its tests run in can forge or dodge them`);
  }
  // The judge's own workflows: what runs the judge and the review that signs. A change may not choose either.
  const judging = changes.filter((c) => (JUDGE_WORKFLOWS as readonly string[]).includes(c.path));
  if (judging.length) {
    const authorized = trailers(repo, mb, h, 'Datum-authorized');
    for (const c of judging) {
      const why = c.status === 'D' ? 'deleted' : authorizedProblem(repo, mb, h, c.path, authorized);
      if (why) problems.push(`${c.path} changed: it runs the judge or signs the review, and moves only with the holder's signed authorization for exactly this content (${why})`);
    }
  }
  const challenges: TestChallenge[] = [];
  const affected = j.support.length ? testsReaching(repo, mb, j.support, graph).filter((t) => !j.tests.includes(t)) : [];
  const newTests = changes.filter((c) => c.status === 'A' && /\.test\.(ts|mts|mjs|js)$/.test(c.path) && classify(c.path, o.cp ?? controlPlane(repo)) === 'test').map((c) => c.path);
  if (o.execute !== false && (j.controlTouched || j.tests.length || j.kinds.product.length || newTests.length)) {
    const wt = checkout(repo, h, o.nodeModules ?? null);
    if (!wt) return { state: 'not run', problems: [...problems, 'NOT RUN: the head could not be checked out to run the governed path'], judgement: j };
    try {
      const authorized = trailers(repo, mb, h, 'Datum-authorized');
      phase('changed tests');
      // Tests that changed, and tests whose support changed: the old measure against the new, both run.
      for (const t of [...j.tests, ...affected]) {
        const before = changes.find((c) => c.path === t)?.before ?? showAt(repo, mb, t);
        if (before == null) continue;
        const inIntent = t.startsWith('intent/');
        const tree = inIntent ? join(wt.dir, 'intent') : wt.dir;
        const rel = (p: string) => (inIntent ? (p.startsWith('intent/') ? p.slice('intent/'.length) : null) : p);
        const baseFiles = new Map<string, string | null>();
        for (const c of changes) {
          const r = rel(c.path);
          if (r && c.path !== t) baseFiles.set(r, c.status === 'A' ? null : showAt(repo, mb, c.path));
        }
        const support = new Set(j.support.map(rel).filter((x): x is string => x !== null));
        const c = challengeTest(tree, inIntent ? t.slice('intent/'.length) : t, { before, baseFiles, support });
        challenges.push({ ...c, path: t });
        if (c.verdict === 'weaker') problems.push(`weakens a measure: ${t} ${c.why.join('; ')}`);
        else if (c.verdict === 'red') problems.push(`${t}: ${c.why.join('; ')}`);
        else if (c.verdict === 'not run') problems.push(`NOT RUN: ${t}: ${c.why.join('; ')}`);
        else if (c.verdict === 'datum-moved') {
          // A moved expectation is a decision about what the product should do (Intent Pattern 18). A test that
          // encodes a locked intent is Class I: only the holder's signed authorization for exactly this test and
          // content, in the record at the base, used once. Any other is Class II: issued by the factory, confirmed by
          // a reviewer of another model family, so it needs the admitted three-family review of this head. A
          // waiver the change writes itself (a trailer) is neither.
          const bound = intentBound(repo, mb, t);
          const why = authorizedProblem(repo, mb, h, t, authorized);
          if (bound && why) problems.push(`${t}: its expectation moved (${c.why.join('; ')}), and it encodes the intent (${bound}): Class I needs the holder's signed authorization for exactly this content, cited in a Datum-authorized trailer (${why})`);
          else if (!bound && why) {
            const rv = reviewState(repo, mb);
            if (rv.state !== 'pass') problems.push(`${t}: its expectation moved (${c.why.join('; ')}); as Class II it needs the admitted three-family review of this head, which it lacks (${rv.why}), or as Class I the holder's signed authorization for exactly this content (${why})`);
          }
        }
      }
      phase('new tests');
      // Tests the change adds: each must catch a defect planted in what it imports, and fail on no decoy.
      for (const t of newTests) {
        const inIntent = t.startsWith('intent/');
        const c = challengeNewTest(inIntent ? join(wt.dir, 'intent') : wt.dir, inIntent ? t.slice('intent/'.length) : t, { support: new Set(j.support.map((p) => (inIntent ? p.replace(/^intent\//, '') : p))) });
        challenges.push({ ...c, path: t });
        if (c.verdict === 'weaker') problems.push(`weakens a measure: ${t} (a new test) ${c.why.join('; ')}`);
        else if (c.verdict === 'red') problems.push(`${t}: ${c.why.join('; ')}`);
        else if (c.verdict === 'not run') problems.push(`NOT RUN: ${t}: ${c.why.join('; ')}`);
      }
      phase('changed product lines');
      // The changed product code, scored: a defect planted in a changed line must be caught by a test that reaches it.
      // A product that only recognises its test's inputs leaves defects there that nothing catches.
      problems.push(...changedLinesProblems(repo, mb, h, wt.dir, j.kinds.product.filter((p) => /\.(ts|mts|js|mjs)$/.test(p) && !p.endsWith('.d.ts'))));
      phase('workflows');
      // Workflows that changed: their old commands fail in turn.
      const dirs = foldersOf(wt.dir);
      for (const w of j.workflows) {
        const before = showAt(repo, mb, w);
        const after = showAt(repo, h, w);
        if (before !== null && after !== null) problems.push(...weakenedWorkflow(w, before, after, dirs).map((p) => `weakens a measure: ${p}`));
      }
      phase('product tests');
      // The product: the base's tests that reach what changed, in their base versions, on the new product. A
      // product-only change is judged by running its tests, never by reading them.
      // (The judge runs every test file of the head, sealed, itself, so it asks for this only when it does not.)
      const productTests = j.kinds.product.length && o.replayProduct !== false ? testsReaching(repo, mb, j.kinds.product, graph).filter((t) => !j.tests.includes(t) && !affected.includes(t)) : [];
      if (productTests.length) problems.push(...replay(repo, mb, wt.dir, productTests, (p) => (p.startsWith('intent/') ? { cwd: join(wt.dir, 'intent'), file: p.slice('intent/'.length) } : { cwd: wt.dir, file: p })).map((p) => `the product, under its tests at the base: ${p}`));
      phase('instruments');
      // Other instruments: the base's tests that reach them, in their base versions, on the head.
      if (j.instruments.length) problems.push(...replay(repo, mb, wt.dir, testsReaching(repo, mb, j.instruments, graph), (p) => (p.startsWith('intent/') ? { cwd: join(wt.dir, 'intent'), file: p.slice('intent/'.length) } : { cwd: wt.dir, file: p })).map((p) => `under the prior policy: ${p}`));
      phase('base gate proofs');
      // The base's gates and their planted defects, on the head.
      if (j.controlTouched) problems.push(...priorProofs(repo, mb, wt.dir).map((p) => `under the prior policy: ${p}`));
    } finally {
      wt.done();
    }
  }
  // A defect found is a fail whatever else could not be run: an unknown must never hide it.
  const failed = problems.some((p) => !p.startsWith('NOT RUN'));
  const notRun = problems.some((p) => p.startsWith('NOT RUN'));
  return { state: failed ? 'fail' : notRun ? 'not run' : 'pass', problems, judgement: j, challenges };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const here = fileURLToPath(new URL('..', import.meta.url));
  const repo = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: here, encoding: 'utf8' }).stdout.trim();
  const base = deriveBase(repo);
  const started = Date.now();
  const o = run(repo, base, 'HEAD', { nodeModules: join(here, 'node_modules') });
  phase('end');
  console.log(`  took ${Math.round((Date.now() - started) / 1000)} s: ${phases.filter(([n]) => n !== 'end').map(([n, ms]) => `${n} ${Math.round(ms / 1000)} s`).join(', ')}`);
  const k = o.judgement?.kinds;
  if (k) console.log(`  control ${k.control.length}, measurement ${k.measurement.length}, tests ${k.test.length}, generated ${k.generated.length}, product ${k.product.length}`);
  for (const c of o.challenges ?? []) console.log(`  ${c.path}: ${c.verdict}${c.kills ? ` (planted ${c.kills.planted}: the new caught ${c.kills.head}; of the ${c.kills.basePlanted} it missed, the old caught ${c.kills.base})` : ''}`);
  for (const p of o.problems) console.log(`FAIL ${p}`);
  console.log(`measure-separation: ${o.state.toUpperCase()} (base ${base?.slice(0, 12) ?? 'none'})`);
  process.exit(o.state === 'pass' ? 0 : 1);
}
