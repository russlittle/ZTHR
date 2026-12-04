/**
 * The governed path for a measure that changes (ZTHR §11.2, Patterns 8, 12, 25): a change to a test, a gate or any
 * other instrument is not judged by reading it. It is run.
 *
 *   - A test that changed is run in both versions, old and new, against the new code. If the old one now fails,
 *     a datum moved. If both pass, both are challenged with the same planted defects in the code the test imports
 *     (src/fixtures/mutate.ts): every defect the old test caught, the new one must catch. A test that is skipped,
 *     focused, can return before its assertions, or runs fewer tests is weaker by its syntax alone.
 *   - Any other instrument that changed is replayed: every test of the base that reaches it through its imports is
 *     run, in its base version, against the new code, and must still pass.
 *   - The base's proven gates are run, their planted-defect proofs in their base versions, against the new code.
 *
 * A comment, a rename, an extra assertion or equal -> strictEqual passes on its own; a lowered threshold that a base
 * test pins, an early return, a skip, or an assertion that no longer catches what it caught fails.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, normalize } from 'node:path';
import ts from 'typescript';
import { git } from './git.ts';
import { apply, decoys, importsOf, mutants, sample, testFacts } from './mutate.ts';
import { detects, runTestFile } from './test-run.ts';

export type Strength = 'holds' | 'weaker' | 'datum-moved' | 'red' | 'not run';

export interface TestChallenge {
  readonly path: string;
  readonly verdict: Strength;
  readonly why: readonly string[];
  /** Planted defects tried and caught: by the old measure, and by the new. */
  readonly kills?: { readonly base: number; readonly head: number; readonly planted: number; readonly basePlanted: number };
}

const isTestPath = (p: string) => /\.test\.(ts|mts|mjs|js)$/.test(p);

/** A relative import, resolved to a file in the tree, the way Node resolves the ones this repository writes. */
export function resolveImport(tree: string, from: string, spec: string): string | null {
  const base = normalize(join(dirname(from), spec));
  for (const c of [base, `${base}.ts`, `${base}.js`, join(base, 'index.ts')]) if (existsSync(join(tree, c)) && !c.includes('node_modules')) return c;
  return null;
}

/** Put files in place (null removes one), run `fn`, and put back what was there. */
export function withFiles<T>(tree: string, files: ReadonlyMap<string, string | null>, fn: () => T): T {
  const saved = new Map<string, string | null>();
  for (const [p, t] of files) {
    saved.set(p, existsSync(join(tree, p)) ? readFileSync(join(tree, p), 'utf8') : null);
    if (t === null) rmSync(join(tree, p), { force: true });
    else {
      mkdirSync(dirname(join(tree, p)), { recursive: true });
      writeFileSync(join(tree, p), t);
    }
  }
  try {
    return fn();
  } finally {
    for (const [p, t] of saved) t === null ? rmSync(join(tree, p), { force: true }) : writeFileSync(join(tree, p), t);
  }
}

const SAME_FAMILY: readonly (readonly string[])[] = [['equal', 'strictEqual'], ['deepEqual', 'deepStrictEqual'], ['notEqual', 'notStrictEqual'], ['notDeepEqual', 'notDeepStrictEqual']];
const stronger = (from: string, to: string) => from === to || SAME_FAMILY.some(([loose, strict]) => from === loose && to === strict);

export interface ChallengeWorlds {
  /** The test as it was. */
  readonly before: string;
  /** Every other file the change touched, as it was at the base (null: it did not exist), tree-relative. */
  readonly baseFiles: ReadonlyMap<string, string | null>;
  /** Of those, the test-support files (helpers, fixtures data): the old measure is the old test with these. */
  readonly support: ReadonlySet<string>;
  readonly cap?: number;
}

/**
 * The old and new versions of one test, run as measures. The old measure is the old test with the old test-support;
 * the new is what the change leaves. Run on the new product: if the old measure fails, the datum moved, and the new
 * measure must catch as many planted defects in the new product as the old caught in the old. If it passes, the new
 * measure must catch every planted defect the old one caught, with no assertion taken away or loosened. Planted
 * defects go into the modules the test imports, in memory (test-run.ts), never on disk.
 */
export function challengeTest(tree: string, path: string, w: ChallengeWorlds): TestChallenge {
  const after = readFileSync(join(tree, path), 'utf8');
  const why: string[] = [];
  const fb = testFacts(w.before, path);
  const fa = testFacts(after, path);
  const newlyParked = fa.parked.filter((t) => !fb.parked.includes(t));
  if (newlyParked.length) why.push(`skips, focuses or leaves to do ${newlyParked.map((t) => `“${t}”`).join(', ')}`);
  if (fa.live.length < fb.live.length) why.push(`runs ${fa.live.length} test(s) where it ran ${fb.live.length}`);
  if (fa.earlyReturns > fb.earlyReturns) why.push(`a test can now return before its assertions (${fa.earlyReturns - fb.earlyReturns} new return(s) in test bodies)`);
  const rewritten: string[] = [];
  for (const [title, olds] of Object.entries(fb.assertions)) {
    const news = fa.assertions[title];
    if (!news) continue;
    for (const o of olds) if (!news.some((n) => n.args === o.args && stronger(o.kind, n.kind))) rewritten.push(`${title}: assert.${o.kind}(${o.args.slice(0, 60)})`);
  }
  const copy = join(dirname(path), `${basename(path).replace(/\.test\.(ts|mts|mjs|js)$/, '')}.zthr-base-${process.pid}.test.${path.split('.').pop()}`);
  const supportAtBase = new Map([...w.baseFiles].filter(([p]) => w.support.has(p)));
  const run = (file: string, planted?: { file: string; source: string }) => runTestFile(tree, file, { timeoutMs: 120_000, ...(planted ? { planted } : {}) });
  writeFileSync(join(tree, copy), w.before);
  try {
    const head = run(path);
    if (head.crashed || head.failed || head.timedOut) return { path, verdict: 'red', why: [...why, `the new version fails on the new code (${head.failures.slice(0, 3).join(', ') || 'it does not load'})`] };
    if (head.ran === 0) return { path, verdict: 'weaker', why: [...why, 'the new version runs no test'] };
    const mixed = withFiles(tree, supportAtBase, () => run(copy));
    if (mixed.crashed || mixed.timedOut) return { path, verdict: 'not run', why: [...why, 'the old version could not be run against the new code'] };
    const moved = mixed.failed > 0;
    if (!moved && rewritten.length) why.push(`removes or loosens ${rewritten.length} assertion(s) that still held: ${rewritten.slice(0, 2).join('; ')}`);
    const targets = (text: string) => [...new Set(importsOf(text).map((x) => resolveImport(tree, path, x)).filter((x): x is string => x !== null && !isTestPath(x) && !w.support.has(x)))];
    const cap = w.cap ?? 40;
    const tally = (world: ReadonlyMap<string, string | null>, file: string, mods: string[]) =>
      withFiles(tree, world, () => {
        let planted = 0;
        const caught = new Set<string>();
        const fooled: string[] = [];
        // A measure that already fails with nothing planted catches everything, which shows nothing.
        if (detects(run(file))) return { planted: 0, caught, red: true, fooled };
        for (const t of mods) {
          const text = readFileSync(join(tree, t), 'utf8');
          // Decoys first, planted exactly as defects are: a measure that fails on one reads the run, not the code.
          for (const d of sample(decoys(text, t), 2)) if (detects(run(file, { file: t, source: apply(text, d) }))) fooled.push(`${t}#${d.start}`);
          for (const m of sample(mutants(text, t).filter((x) => x.behavioural), Math.max(4, Math.ceil(cap / mods.length)))) {
            planted++;
            if (detects(run(file, { file: t, source: apply(text, m) }))) caught.add(`${t}#${m.start}#${m.label}`);
          }
        }
        return { planted, caught, red: false, fooled };
      });
    const mods = targets(after);
    const newKills = tally(new Map(), path, mods);
    if (newKills.fooled.length) why.push(`fails when a decoy that changes nothing is planted (${newKills.fooled.slice(0, 2).join(', ')}): it tells planted runs apart, or reads the source, so what it catches is not evidence`);
    if (moved) {
      const oldKills = tally(new Map(w.baseFiles), copy, targets(w.before));
      const share = (k: { planted: number; caught: Set<string> }) => (k.planted ? k.caught.size / k.planted : 0);
      if (oldKills.red) why.push('the old version already failed on the old code, so what it caught there shows nothing');
      else if (share(newKills) < share(oldKills)) why.push(`the moved test catches ${newKills.caught.size} of ${newKills.planted} planted defects in the new code, where the old caught ${oldKills.caught.size} of ${oldKills.planted} in the old`);
      return { path, verdict: why.some((x) => !x.startsWith('the old version already failed')) ? 'weaker' : 'datum-moved', why: [...why, `the old version fails on the new code: ${mixed.failures.slice(0, 3).map((t) => `“${t}”`).join(', ')}`], kills: { base: oldKills.caught.size, head: newKills.caught.size, planted: newKills.planted, basePlanted: oldKills.planted } };
    }
    const oldKills = tally(supportAtBase, copy, mods);
    const lost = [...oldKills.caught].filter((k) => !newKills.caught.has(k));
    if (lost.length) why.push(`no longer catches ${lost.length} planted defect(s) the old version caught: ${lost.slice(0, 3).join('; ')}`);
    return { path, verdict: why.length ? 'weaker' : 'holds', why, kills: { base: oldKills.caught.size, head: newKills.caught.size, planted: newKills.planted, basePlanted: oldKills.planted } };
  } finally {
    rmSync(join(tree, copy), { force: true });
  }
}

/** Read many files at a revision in one git process. */
export function blobsAt(repo: string, rev: string, paths: readonly string[]): Map<string, string> {
  const out = new Map<string, string>();
  if (!paths.length) return out;
  const r = spawnSync('git', ['cat-file', '--batch'], { cwd: repo, input: paths.map((p) => `${rev}:${p}`).join('\n') + '\n', maxBuffer: 1024 * 1024 * 1024 });
  const buf = r.stdout as Buffer;
  let i = 0;
  for (const p of paths) {
    const nl = buf.indexOf(10, i);
    if (nl < 0) break;
    const head = buf.subarray(i, nl).toString();
    i = nl + 1;
    const m = /^\S+ blob (\d+)$/.exec(head);
    if (!m) continue;
    const n = Number(m[1]);
    out.set(p, buf.subarray(i, i + n).toString('utf8'));
    i += n + 1;
  }
  return out;
}

export interface ImportGraph {
  readonly files: readonly string[];
  readonly texts: ReadonlyMap<string, string>;
  readonly deps: ReadonlyMap<string, readonly string[]>;
}

/** Every module of the repository at a revision, and the relative imports of each, read by TypeScript's parser. */
export function importGraph(repo: string, rev: string): ImportGraph {
  const files = (git(repo, ['ls-tree', '-r', '--name-only', rev, '--', 'intent/src', 'intent/test', 'intent/tools', 'intent/blocks', 'tools']) ?? '').split('\n').filter((p) => /\.(ts|mts|mjs|js)$/.test(p) && !p.includes('node_modules'));
  const texts = blobsAt(repo, rev, files);
  const have = new Set(files);
  const res = (from: string, spec: string) => {
    const b = normalize(join(dirname(from), spec));
    for (const c of [b, `${b}.ts`, `${b}.js`, join(b, 'index.ts')]) if (have.has(c)) return c;
    return null;
  };
  const deps = new Map<string, string[]>();
  for (const [p, t] of texts) deps.set(p, importsOf(t).map((x) => res(p, x)).filter((x): x is string => x !== null));
  return { files, texts, deps };
}

const stem = (p: string) => basename(p).replace(/\.test\.(ts|mts|mjs|js)$/, '').replace(/\.(ts|mts|mjs|js)$/, '');

/**
 * Modules that are test support, whatever folder they sit in: imported by tests and by nothing else, and not the
 * subject of a test (a module a test is named after, or the index of a folder that holds a test). A block's index,
 * imported only by its own test, is what is tested; a kit imported by many tests and named after none is support.
 */
export function testSupport(g: ImportGraph): Set<string> {
  const byTests = new Set<string>();
  const byOthers = new Set<string>();
  const testy = (p: string) => isTestPath(p) || /(^|\/)(test|tests|__tests__)\//.test(p);
  for (const [p, ds] of g.deps) for (const d of ds) (testy(p) ? byTests : byOthers).add(d);
  const tests = g.files.filter(isTestPath);
  const subject = (d: string) => tests.some((t) => stem(t) === stem(d) || (basename(d).startsWith('index.') && dirname(t) === dirname(d)) || (stem(t) === basename(dirname(d)) && basename(d).startsWith('index.')));
  return new Set([...byTests].filter((d) => !byOthers.has(d) && !isTestPath(d) && (testy(d) || !subject(d))));
}

/** Tests that reach any of `changed` through their imports, or that name one of them (data read from disk). */
export function testsReaching(repo: string, base: string, changed: readonly string[], g: ImportGraph = importGraph(repo, base)): string[] {
  const target = new Set(changed);
  const names = changed.map((c) => basename(c)).filter((n) => n.length > 3);
  const memo = new Map<string, boolean>();
  const reaches = (p: string, seen: Set<string>): boolean => {
    if (target.has(p)) return true;
    if (memo.has(p)) return memo.get(p)!;
    if (seen.has(p)) return false;
    seen.add(p);
    const r = (g.deps.get(p) ?? []).some((d) => reaches(d, seen));
    memo.set(p, r);
    return r;
  };
  return g.files.filter((p) => isTestPath(p) && ((g.deps.get(p) ?? []).some((d) => reaches(d, new Set([p]))) || names.some((n) => (g.texts.get(p) ?? '').includes(n))));
}

/** Run base versions of tests (and the test helpers beside them) against the code in `tree`. */
export function replay(repo: string, base: string, tree: string, tests: readonly string[], cwdOf: (p: string) => { cwd: string; file: string } = (p) => ({ cwd: tree, file: p })): string[] {
  const problems: string[] = [];
  const texts = blobsAt(repo, base, tests);
  const saved = new Map<string, string | null>();
  for (const [p, t] of texts) {
    saved.set(p, existsSync(join(tree, p)) ? readFileSync(join(tree, p), 'utf8') : null);
    mkdirSync(dirname(join(tree, p)), { recursive: true });
    writeFileSync(join(tree, p), t);
  }
  try {
    for (const p of texts.keys()) {
      const { cwd, file } = cwdOf(p);
      const r = runTestFile(cwd, file);
      if (r.crashed || r.failed || r.timedOut) problems.push(`${p} (base version) ${r.crashed ? 'no longer loads' : `fails: ${r.failures.slice(0, 2).map((t) => `“${t}”`).join(', ')}`}`);
    }
  } finally {
    for (const [p, t] of saved) t === null ? rmSync(join(tree, p), { force: true }) : writeFileSync(join(tree, p), t);
  }
  return problems;
}

/** The gates a registry declares, read from its syntax: id, whether it checks the tree, its proof. */
export interface GateDecl {
  readonly id: string;
  readonly check: boolean;
  readonly file: string;
  readonly pattern: string;
  readonly min: number;
}

export function gatesDeclared(text: string): GateDecl[] {
  const sf = ts.createSourceFile('gates.ts', text, ts.ScriptTarget.Latest, true);
  const out: GateDecl[] = [];
  const str = (o: ts.ObjectLiteralExpression, k: string): ts.Expression | undefined => (o.properties.find((p) => ts.isPropertyAssignment(p) && p.name.getText(sf) === k) as ts.PropertyAssignment | undefined)?.initializer;
  const visit = (n: ts.Node): void => {
    if (ts.isVariableDeclaration(n) && n.name.getText(sf) === 'GATES' && n.initializer && ts.isArrayLiteralExpression(n.initializer)) {
      for (const e of n.initializer.elements) {
        if (!ts.isObjectLiteralExpression(e)) continue;
        const proof = str(e, 'proof');
        const p = proof && ts.isObjectLiteralExpression(proof) ? proof : undefined;
        const lit = (x: ts.Expression | undefined) => (x && (ts.isStringLiteral(x) || ts.isNoSubstitutionTemplateLiteral(x)) ? x.text : x ? x.getText(sf) : '');
        const check = str(e, 'check');
        out.push({ id: lit(str(e, 'id')), check: !!check && !(ts.isArrayLiteralExpression(check) && check.elements.length === 0), file: p ? lit(str(p, 'file')) : '', pattern: p ? lit(str(p, 'pattern')) : '', min: p ? Number(lit(str(p, 'min'))) : 0 });
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

/** The base's gates, their proofs in their base versions, against the code in `tree` (the intent folder inside it). */
export function priorProofs(repo: string, base: string, tree: string): string[] {
  const reg = blobsAt(repo, base, ['intent/tools/gates.ts']).get('intent/tools/gates.ts');
  if (!reg) return [];
  const gates = gatesDeclared(reg);
  const problems: string[] = [];
  const files = blobsAt(repo, base, gates.map((g) => `intent/${g.file}`));
  const saved = new Map<string, string | null>();
  for (const [p, t] of files) {
    saved.set(p, existsSync(join(tree, p)) ? readFileSync(join(tree, p), 'utf8') : null);
    mkdirSync(dirname(join(tree, p)), { recursive: true });
    writeFileSync(join(tree, p), t);
  }
  try {
    for (const g of gates) {
      const p = `intent/${g.file}`;
      if (!files.has(p)) {
        problems.push(`gate ${g.id}: its proof ${g.file} is not at the base`);
        continue;
      }
      const r = runTestFile(join(tree, 'intent'), g.file, { args: [`--test-name-pattern=${g.pattern}`] });
      if (r.crashed || r.failed || r.timedOut) problems.push(`gate ${g.id}: a planted defect of the base gets through (${r.crashed ? 'its proof no longer loads' : r.failures.slice(0, 2).map((t) => `“${t}”`).join(', ')})`);
      else if (r.ran < g.min) problems.push(`gate ${g.id}: its proof ran ${r.ran} planted test(s), fewer than the base's ${g.min}`);
    }
  } finally {
    for (const [p, t] of saved) t === null ? rmSync(join(tree, p), { force: true }) : writeFileSync(join(tree, p), t);
  }
  return problems;
}

