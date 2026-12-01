/**
 * The whole suite, sealed (test-run.ts): every test file the repository tracks, found by name, never by a script the
 * change can edit, each run in-process from the folder of its nearest package.json, several at once.
 */
import { existsSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { git, isShallow, revParse } from './git.ts';
import { importGraph, testsReaching } from './strength.ts';
import { holds, runTestFileAsync, type FileRun } from './test-run.ts';

export const isTestFile = (p: string) => /\.test\.(ts|mts|mjs|js)$/.test(p) && !p.split('/').includes('node_modules');

/** Every test file tracked at `rev`. */
export function testFiles(repo: string, rev: string): string[] {
  return (git(repo, ['ls-tree', '-r', '--name-only', rev]) ?? '').split('\n').filter(isTestFile).sort();
}

/** Where a test file runs from: the nearest folder above it with a package.json, as `npm test` there would. */
export function placeOf(tree: string, file: string): { cwd: string; file: string } {
  let d = dirname(join(tree, file));
  while (d.startsWith(tree) && d !== tree && !existsSync(join(d, 'package.json'))) d = dirname(d);
  return { cwd: d, file: relative(d, join(tree, file)) };
}

/** Run the given test files in `tree`, sealed, and return each file's run. */
export async function runSuite(tree: string, files: readonly string[], o: { concurrency?: number; timeoutMs?: number } = {}): Promise<Map<string, FileRun>> {
  const out = new Map<string, FileRun>();
  const queue = [...files];
  const n = Math.max(1, o.concurrency ?? availableParallelism());
  await Promise.all(
    Array.from({ length: n }, async () => {
      for (let f = queue.shift(); f !== undefined; f = queue.shift()) {
        const p = placeOf(tree, f);
        out.set(f, await runTestFileAsync(p.cwd, p.file, { timeoutMs: o.timeoutMs ?? 10 * 60_000 }));
      }
    }),
  );
  return out;
}

/**
 * What a head run of the suite shows: every file holds, and none runs fewer tests or makes fewer assertions than the
 * base's run of the same file. A file that does not load at the base either (a package built elsewhere) is noted,
 * not judged; one that loaded at the base and no longer does fails.
 */
export function suiteProblems(head: ReadonlyMap<string, FileRun>, base: ReadonlyMap<string, FileRun> = new Map()): { problems: string[]; notes: string[] } {
  const problems: string[] = [];
  const notes: string[] = [];
  for (const [f, r] of head) {
    const b = base.get(f);
    if (r.crashed && b?.crashed && b.sealed && r.sealed) {
      notes.push(`${f}: does not load, at the base either`);
      continue;
    }
    if (!r.sealed) problems.push(`${f}: the run was not sealed (the reporter's own count is missing, or node:assert or the test API was replaced)`);
    else if (r.timedOut) problems.push(`${f}: timed out`);
    else if (r.crashed) problems.push(`${f}: does not load`);
    else if (r.failed) problems.push(`${f}: fails ${r.failures.slice(0, 3).map((t) => `“${t}”`).join(', ')}`);
    else if (r.ran === 0 && !(b && b.ran === 0)) problems.push(`${f}: runs no test`);
    if (!b || !holds(b)) continue;
    if (r.ran < b.ran) problems.push(`${f}: runs ${r.ran} test(s) where the base ran ${b.ran}`);
    if (r.asserts < b.asserts) problems.push(`${f}: makes ${r.asserts} assertion(s) where the base made ${b.asserts}`);
  }
  return { problems, notes };
}

/** A checkout of `rev` beside the repository, with the intent's dependencies linked in. */
function worktree(repo: string, rev: string, nodeModules: string | null): { dir: string; done: () => void } | null {
  const tmp = mkdtempSync(join(tmpdir(), 'zthr-suite-'));
  const dir = join(tmp, 'tree');
  if (git(repo, ['worktree', 'add', '-q', '--detach', dir, rev]) === null) return null;
  if (nodeModules && existsSync(nodeModules) && existsSync(join(dir, 'intent')) && !existsSync(join(dir, 'intent', 'node_modules'))) symlinkSync(nodeModules, join(dir, 'intent', 'node_modules'));
  return {
    dir,
    done: () => {
      git(repo, ['worktree', 'remove', '--force', dir]);
      rmSync(tmp, { recursive: true, force: true });
    },
  };
}

export interface SuiteVerdict {
  readonly state: 'pass' | 'fail' | 'not run';
  readonly problems: readonly string[];
  readonly notes: readonly string[];
}

/**
 * The judge's own run of the change's tests: every test file the head tracks, sealed, in a checkout of the head; and,
 * for each file the change could have moved (it changed, it reaches something that changed, or it did not hold), the
 * base's run of the same file in a checkout of the base, to compare counts against. Nothing the change wrote chooses
 * which files run, how, or with what.
 */
export async function judgeSuite(repo: string, base: string | null, head = 'HEAD', o: { nodeModules?: string | null; concurrency?: number } = {}): Promise<SuiteVerdict> {
  if (!base) return { state: 'not run', problems: ['NOT RUN: no base to compare the suite against'], notes: [] };
  if (isShallow(repo)) return { state: 'not run', problems: ['NOT RUN: the clone is shallow'], notes: [] };
  const b = revParse(repo, base);
  const h = revParse(repo, head);
  const mb = b && h ? git(repo, ['merge-base', b, h])?.trim() : null;
  if (!mb || !h) return { state: 'not run', problems: ['NOT RUN: the base and head cannot be read'], notes: [] };
  const files = testFiles(repo, h);
  if (!files.length) return { state: 'not run', problems: ['NOT RUN: the head tracks no test file'], notes: [] };
  const wh = worktree(repo, h, o.nodeModules ?? null);
  if (!wh) return { state: 'not run', problems: ['NOT RUN: the head could not be checked out'], notes: [] };
  let headRuns: Map<string, FileRun>;
  try {
    headRuns = await runSuite(wh.dir, files, o.concurrency ? { concurrency: o.concurrency } : {});
  } finally {
    wh.done();
  }
  const atBase = new Set(testFiles(repo, mb));
  const changed = (git(repo, ['diff', '--name-only', '--no-renames', mb, h]) ?? '').split('\n').filter(Boolean);
  const moved = new Set([...changed.filter((f) => atBase.has(f)), ...testsReaching(repo, mb, changed, importGraph(repo, mb)), ...[...headRuns].filter(([, r]) => !holds(r)).map(([f]) => f)]);
  const again = files.filter((f) => atBase.has(f) && moved.has(f));
  let baseRuns = new Map<string, FileRun>();
  if (again.length) {
    const wb = worktree(repo, mb, o.nodeModules ?? null);
    if (!wb) return { state: 'not run', problems: ['NOT RUN: the base could not be checked out'], notes: [] };
    try {
      baseRuns = await runSuite(wb.dir, again, o.concurrency ? { concurrency: o.concurrency } : {});
    } finally {
      wb.done();
    }
  }
  const r = suiteProblems(headRuns, baseRuns);
  const ran = [...headRuns.values()].reduce((a, x) => a + x.ran, 0);
  const asserts = [...headRuns.values()].reduce((a, x) => a + x.asserts, 0);
  return { state: r.problems.length ? 'fail' : 'pass', problems: r.problems, notes: [`${files.length} test files, ${ran} tests, ${asserts} assertions, sealed; ${again.length} compared with the base`, ...r.notes] };
}
