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
import { signedRevisionIn } from '../src/fixtures/intent-lock.ts';
import { challengeTest, priorProofs, replay, testsReaching, type TestChallenge } from '../src/fixtures/strength.ts';
import { foldersOf } from './unknown-state.ts';

const needsText = (p: string) => isTest(p) || p === 'intent/tools/gates.ts' || /^intent\/eval\/mutation\/[^/]+\.json$/.test(p) || /(^|\/)package\.json$/.test(p);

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

/** Datum moves the change cites: Intent-revision trailers naming a signed revision already in the base's record. */
function citedRevisions(repo: string, base: string, head: string): { ok: string[]; bad: string[] } {
  const trailers = (git(repo, ['log', '--format=%(trailers:key=Intent-revision,valueonly)', `${base}..${head}`]) ?? '').split('\n').map((x) => x.trim()).filter(Boolean);
  const ok: string[] = [];
  const bad: string[] = [];
  for (const t of trailers) (signedRevisionIn(repo, base, t) ? ok : bad).push(t);
  return { ok, bad };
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
  const j = judge(changes, o.cp ?? controlPlane(repo));
  const problems = [...j.problems];
  const challenges: TestChallenge[] = [];
  if (o.execute !== false && (j.controlTouched || j.tests.length)) {
    const wt = checkout(repo, h, o.nodeModules ?? null);
    if (!wt) return { state: 'not run', problems: [...problems, 'NOT RUN: the head could not be checked out to run the governed path'], judgement: j };
    try {
      // Tests that changed: run old and new, and challenge both with planted defects.
      for (const t of j.tests) {
        const before = changes.find((c) => c.path === t)?.before;
        if (before == null) continue;
        const inIntent = t.startsWith('intent/');
        const c = challengeTest(inIntent ? join(wt.dir, 'intent') : wt.dir, inIntent ? t.slice('intent/'.length) : t, before);
        challenges.push({ ...c, path: t });
        if (c.verdict === 'weaker') problems.push(`weakens a measure: ${t} ${c.why.join('; ')}`);
        else if (c.verdict === 'red') problems.push(`${t}: ${c.why.join('; ')}`);
        else if (c.verdict === 'not run') problems.push(`NOT RUN: ${t}: ${c.why.join('; ')}`);
      }
      const moved = challenges.filter((c) => c.verdict === 'datum-moved');
      if (moved.length) {
        const cited = citedRevisions(repo, mb, h);
        if (!cited.ok.length) problems.push(`a datum moved with no signed intent revision behind it: ${moved.map((c) => `${c.path} (${c.why.join('; ')})`).join(' / ')}. A datum moves when what people need changes: cite the holder's signed revision, already released, in an Intent-revision trailer${cited.bad.length ? ` (cited, but not a signed revision at the base: ${cited.bad.join(', ')})` : ''}`);
      }
      // Workflows that changed: their old commands fail in turn.
      const dirs = foldersOf(wt.dir);
      for (const w of j.workflows) {
        const before = showAt(repo, mb, w);
        const after = showAt(repo, h, w);
        if (before !== null && after !== null) problems.push(...weakenedWorkflow(w, before, after, dirs).map((p) => `weakens a measure: ${p}`));
      }
      // Other instruments: the base's tests that reach them, in their base versions, on the head.
      if (j.instruments.length) problems.push(...replay(repo, mb, wt.dir, testsReaching(repo, mb, j.instruments), (p) => (p.startsWith('intent/') ? { cwd: join(wt.dir, 'intent'), file: p.slice('intent/'.length) } : { cwd: wt.dir, file: p })).map((p) => `under the prior policy: ${p}`));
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
