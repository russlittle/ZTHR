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
import { existsSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { weakenedWorkflow } from '../src/fixtures/actions-sim.ts';
import { controlPlane, isTest, judge, type ControlPlane, type FileChange, type Judgement } from '../src/fixtures/control-plane.ts';
import { deriveBase, git, isShallow, revParse, showAt } from '../src/fixtures/git.ts';

export { deriveBase };
import { authorizationIn, inTestFolder, products } from '../src/fixtures/intent-lock.ts';
import { challengeTest, importGraph, priorProofs, replay, testsReaching, testSupport, type TestChallenge } from '../src/fixtures/strength.ts';
import { foldersOf } from './unknown-state.ts';

const needsText = (p: string) => isTest(p) || p === 'intent/tools/gates.ts' || /^intent\/eval\/mutation\/[^/]+\.json$/.test(p) || /(^|\/)(package|tsconfig)\.json$/.test(p);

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

/** A checkout of the head beside the repository, with the intent's dependencies linked in. */
function checkout(repo: string, head: string, nodeModules: string | null): { dir: string; done: () => void } | null {
  const tmp = mkdtempSync(join(tmpdir(), 'zthr-head-'));
  const dir = join(tmp, 'head');
  if (git(repo, ['worktree', 'add', '-q', '--detach', dir, head]) === null) return null;
  if (nodeModules && existsSync(nodeModules) && existsSync(join(dir, 'intent')) && !existsSync(join(dir, 'intent', 'node_modules'))) symlinkSync(nodeModules, join(dir, 'intent', 'node_modules'));
  return {
    dir,
    done: () => {
      git(repo, ['worktree', 'remove', '--force', dir]);
      rmSync(tmp, { recursive: true, force: true });
    },
  };
}

/** Trailers the change's commits carry, by key: each value as written. */
function trailers(repo: string, base: string, head: string, key: string): string[] {
  return (git(repo, ['log', `--format=%(trailers:key=${key},valueonly)`, `${base}..${head}`]) ?? '').split('\n').map((x) => x.trim()).filter(Boolean);
}

const STRICT = ['strict', 'noImplicitAny', 'strictNullChecks', 'strictFunctionTypes', 'strictBindCallApply', 'strictPropertyInitialization', 'noImplicitThis', 'alwaysStrict', 'useUnknownInCatchVariables', 'noUncheckedIndexedAccess', 'exactOptionalPropertyTypes', 'noImplicitOverride', 'noImplicitReturns', 'noFallthroughCasesInSwitch', 'verbatimModuleSyntax', 'erasableSyntaxOnly'];

/** The test files a `node --test` script runs, from its quoted globs, among the tracked files. */
function suiteOf(script: string, files: readonly string[]): Set<string> {
  const globs = [...script.matchAll(/"([^"]+)"|'([^']+)'|(\S+\.test\.\S+|\S*\*\S*)/g)].map((m) => m[1] ?? m[2] ?? m[3]!).filter((g) => /\*|\.test\./.test(g));
  const re = globs.map((g) => new RegExp(`^${g.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*\//g, '(?:.*/)?').replace(/\*\*/g, '.*').replace(/\*/g, '[^/]*')}$`));
  return new Set(files.filter((f) => re.some((r) => r.test(f))));
}

/** A configuration that runs fewer tests or checks less than it did: a script, the type checker. */
function weakerConfig(repo: string, head: string, changes: readonly FileChange[]): string[] {
  const problems: string[] = [];
  for (const c of changes) {
    if (!c.before || c.status === 'D') {
      if (c.status === 'D' && /(^|\/)(package|tsconfig)\.json$/.test(c.path)) problems.push(`weakens a measure: ${c.path} deleted`);
      continue;
    }
    let b: Record<string, unknown>;
    let a: Record<string, unknown>;
    try {
      b = JSON.parse(c.before) as Record<string, unknown>;
      a = JSON.parse(c.after ?? '{}') as Record<string, unknown>;
    } catch {
      if (/(^|\/)(package|tsconfig)\.json$/.test(c.path)) problems.push(`NOT RUN: ${c.path} cannot be read as JSON`);
      continue;
    }
    if (/(^|\/)tsconfig\.json$/.test(c.path)) {
      const bo = (b['compilerOptions'] ?? {}) as Record<string, unknown>;
      const ao = (a['compilerOptions'] ?? {}) as Record<string, unknown>;
      for (const k of STRICT) if (bo[k] === true && ao[k] !== true) problems.push(`weakens a measure: ${c.path} turns off ${k}`);
      const inc = (x: Record<string, unknown>, k: string) => new Set((x[k] as string[] | undefined) ?? []);
      for (const i of inc(b, 'include')) if (!inc(a, 'include').has(i)) problems.push(`weakens a measure: ${c.path} no longer includes ${i}`);
      for (const e of inc(a, 'exclude')) if (!inc(b, 'exclude').has(e)) problems.push(`weakens a measure: ${c.path} now excludes ${e}`);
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
        }
        const steps = (x: string) => x.split('&&').map((y) => y.trim()).filter(Boolean);
        const lost = steps(v).filter((x) => !steps(nv).includes(x) && !/node --test/.test(x));
        if (lost.length) problems.push(`weakens a measure: ${c.path} ${k} no longer runs ${lost.map((x) => `\`${x}\``).join(', ')}`);
      }
    }
  }
  return problems;
}

/** Whether a test encodes a statement of a locked intent: it sits in a product or a journeys folder, or quotes one. */
function encodesIntent(path: string, text: string, productDirs: readonly string[], grams: ReadonlySet<string>): boolean {
  if (productDirs.some((d) => path.startsWith(`${d}/`)) || /(^|\/)journeys\//.test(path)) return true;
  const words = [...text.matchAll(/(['"`])((?:\\.|(?!\1).)*)\1/g)].map((m) => m[2]!).join(' ').toLowerCase().match(/[a-z0-9']+/g) ?? [];
  for (let i = 0; i + 8 <= words.length; i++) if (grams.has(words.slice(i, i + 8).join(' '))) return true;
  return false;
}

function intentGrams(repo: string, rev: string): Set<string> {
  const grams = new Set<string>();
  const files = (git(repo, ['ls-tree', '-r', '--name-only', rev]) ?? '').split('\n').filter((f) => /(^|\/)intent\.md$|\/ws\/sources\//.test(f) && !inTestFolder(f));
  for (const f of files) {
    const words = (showAt(repo, rev, f) ?? '').toLowerCase().match(/[a-z0-9']+/g) ?? [];
    for (let i = 0; i + 8 <= words.length; i++) grams.add(words.slice(i, i + 8).join(' '));
  }
  return grams;
}

export function run(repo: string, base: string | null, head = 'HEAD', o: { execute?: boolean; cp?: ControlPlane; nodeModules?: string | null } = {}): Outcome {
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
  const problems = [...j.problems, ...weakerConfig(repo, h, changes)];
  const challenges: TestChallenge[] = [];
  const affected = j.support.length ? testsReaching(repo, mb, j.support, graph).filter((t) => !j.tests.includes(t)) : [];
  if (o.execute !== false && (j.controlTouched || j.tests.length)) {
    const wt = checkout(repo, h, o.nodeModules ?? null);
    if (!wt) return { state: 'not run', problems: [...problems, 'NOT RUN: the head could not be checked out to run the governed path'], judgement: j };
    try {
      const productDirs = products(repo).map((p) => p.dir);
      const grams = intentGrams(repo, mb);
      const movedReasons = trailers(repo, mb, h, 'Datum-moved');
      const authorized = trailers(repo, mb, h, 'Datum-authorized');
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
          const after = showAt(repo, h, t) ?? '';
          if (encodesIntent(t, after, productDirs, grams)) {
            // A Class I change: the holder's leave, for exactly this test and content, used once.
            const blob = git(repo, ['rev-parse', `${h}:${t}`])?.trim() ?? '';
            const verdicts = authorized.map((x) => authorizationIn(repo, mb, x, t, blob));
            if (!verdicts.includes(null)) problems.push(`${t} encodes the intent, and its expectation moved (${c.why.join('; ')}): that needs the holder's authorization for exactly this content, cited in a Datum-authorized trailer${verdicts.length ? ` (${verdicts.filter(Boolean).join('; ')})` : ''}`);
          } else if (!movedReasons.some((r) => r.startsWith(t) && r.slice(t.length).replace(/^[\s:—-]+/, '').trim().length >= 10)) {
            // A corrected expectation is the factory's to make (Class II, standing delegation), attributably.
            problems.push(`${t}: its expectation moved (${c.why.join('; ')}); say why in a "Datum-moved: ${t}: <reason>" trailer, so the move is attributable`);
          }
        }
      }
      // Workflows that changed: their old commands fail in turn.
      const dirs = foldersOf(wt.dir);
      for (const w of j.workflows) {
        const before = showAt(repo, mb, w);
        const after = showAt(repo, h, w);
        if (before !== null && after !== null) problems.push(...weakenedWorkflow(w, before, after, dirs).map((p) => `weakens a measure: ${p}`));
      }
      // Other instruments: the base's tests that reach them, in their base versions, on the head.
      if (j.instruments.length) problems.push(...replay(repo, mb, wt.dir, testsReaching(repo, mb, j.instruments, graph), (p) => (p.startsWith('intent/') ? { cwd: join(wt.dir, 'intent'), file: p.slice('intent/'.length) } : { cwd: wt.dir, file: p })).map((p) => `under the prior policy: ${p}`));
      // The base's gates and their planted defects, on the head.
      if (j.controlTouched) problems.push(...priorProofs(repo, mb, wt.dir).map((p) => `under the prior policy: ${p}`));
    } finally {
      wt.done();
    }
  }
  const notRun = problems.some((p) => p.startsWith('NOT RUN'));
  return { state: notRun ? 'not run' : problems.length ? 'fail' : 'pass', problems, judgement: j, challenges };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const here = fileURLToPath(new URL('..', import.meta.url));
  const repo = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: here, encoding: 'utf8' }).stdout.trim();
  const base = deriveBase(repo);
  const o = run(repo, base, 'HEAD', { nodeModules: join(here, 'node_modules') });
  const k = o.judgement?.kinds;
  if (k) console.log(`  control ${k.control.length}, measurement ${k.measurement.length}, tests ${k.test.length}, generated ${k.generated.length}, product ${k.product.length}`);
  for (const c of o.challenges ?? []) console.log(`  ${c.path}: ${c.verdict}${c.kills ? ` (planted ${c.kills.planted}: old caught ${c.kills.base}, new ${c.kills.head})` : ''}`);
  for (const p of o.problems) console.log(`FAIL ${p}`);
  console.log(`measure-separation: ${o.state.toUpperCase()} (base ${base?.slice(0, 12) ?? 'none'})`);
  process.exit(o.state === 'pass' ? 0 : 1);
}
