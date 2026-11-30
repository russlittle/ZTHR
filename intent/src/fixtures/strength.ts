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
import { apply, importsOf, mutants, sample, testFacts } from './mutate.ts';
import { detects, runTestFile } from './test-run.ts';

export type Strength = 'holds' | 'weaker' | 'datum-moved' | 'red' | 'not run';

export interface TestChallenge {
  readonly path: string;
  readonly verdict: Strength;
  readonly why: readonly string[];
  readonly kills?: { readonly base: number; readonly head: number; readonly planted: number };
}

const isTestPath = (p: string) => /\.test\.(ts|mts|mjs|js)$/.test(p);

/** A relative import, resolved to a file in the tree, the way Node resolves the ones this repository writes. */
export function resolveImport(tree: string, from: string, spec: string): string | null {
  const base = normalize(join(dirname(from), spec));
  for (const c of [base, `${base}.ts`, `${base}.js`, join(base, 'index.ts')]) if (existsSync(join(tree, c)) && !c.includes('node_modules')) return c;
  return null;
}

/** The old and new versions of one test, against the code in `tree` (where the new version is checked out). */
export function challengeTest(tree: string, path: string, before: string, o: { cap?: number } = {}): TestChallenge {
  const after = readFileSync(join(tree, path), 'utf8');
  const why: string[] = [];
  const fb = testFacts(before, path);
  const fa = testFacts(after, path);
  const newlyParked = fa.parked.filter((t) => !fb.parked.includes(t));
  if (newlyParked.length) why.push(`skips, focuses or leaves to do ${newlyParked.map((t) => `“${t}”`).join(', ')}`);
  if (fa.live.length < fb.live.length) why.push(`runs ${fa.live.length} test(s) where it ran ${fb.live.length}`);
  if (fa.earlyReturns > fb.earlyReturns) why.push(`a test can now return before its assertions (${fa.earlyReturns - fb.earlyReturns} new return(s) in test bodies)`);
  const copy = join(dirname(path), `${basename(path).replace(/\.test\.(ts|mts|mjs|js)$/, '')}.zthr-base-${process.pid}.test.${path.split('.').pop()}`);
  writeFileSync(join(tree, copy), before);
  try {
    const head = runTestFile(tree, path);
    if (head.crashed || head.failed || head.timedOut) return { path, verdict: 'red', why: [...why, `the new version fails on the new code (${head.failures.slice(0, 3).join(', ') || 'it does not load'})`] };
    if (head.ran === 0) return { path, verdict: 'weaker', why: [...why, 'the new version runs no test'] };
    const old = runTestFile(tree, copy);
    if (old.crashed || old.timedOut) return { path, verdict: 'not run', why: [...why, 'the old version could not be run against the new code'] };
    if (old.failed) return { path, verdict: why.length ? 'weaker' : 'datum-moved', why: [...why, `the old version fails on the new code: ${old.failures.slice(0, 3).map((t) => `“${t}”`).join(', ')}`] };
    const targets = [...new Set(importsOf(after).map((s) => resolveImport(tree, path, s)).filter((x): x is string => x !== null && !isTestPath(x)))];
    let planted = 0;
    let killedBase = 0;
    let killedHead = 0;
    const lost: string[] = [];
    const cap = o.cap ?? 40;
    for (const t of targets) {
      const text = readFileSync(join(tree, t), 'utf8');
      const ms = sample(mutants(text, t), Math.max(4, Math.ceil(cap / targets.length)));
      try {
        for (const m of ms) {
          writeFileSync(join(tree, t), apply(text, m));
          const kb = detects(runTestFile(tree, copy, { timeoutMs: 60_000 }));
          const kh = detects(runTestFile(tree, path, { timeoutMs: 60_000 }));
          planted++;
          if (kb) killedBase++;
          if (kh) killedHead++;
          if (kb && !kh) lost.push(`${t}: ${m.label} at ${text.slice(0, m.start).split('\n').length}`);
        }
      } finally {
        writeFileSync(join(tree, t), text);
      }
    }
    if (lost.length) why.push(`no longer catches ${lost.length} planted defect(s) the old version caught: ${lost.slice(0, 3).join('; ')}`);
    return { path, verdict: why.length ? 'weaker' : 'holds', why, kills: { base: killedBase, head: killedHead, planted } };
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

/** Base tests that reach any of `changed` through their imports, by path at the base. */
export function testsReaching(repo: string, base: string, changed: readonly string[]): string[] {
  const listed = (git(repo, ['ls-tree', '-r', '--name-only', base, '--', 'intent/src', 'intent/test', 'intent/tools', 'intent/blocks', 'tools']) ?? '').split('\n').filter((p) => /\.(ts|mts|mjs|js)$/.test(p) && !p.includes('node_modules'));
  const texts = blobsAt(repo, base, listed);
  const have = new Set(listed);
  const res = (from: string, spec: string) => {
    const b = normalize(join(dirname(from), spec));
    for (const c of [b, `${b}.ts`, `${b}.js`, join(b, 'index.ts')]) if (have.has(c)) return c;
    return null;
  };
  const deps = new Map<string, string[]>();
  for (const [p, t] of texts) deps.set(p, importsOf(t).map((s) => res(p, s)).filter((x): x is string => x !== null));
  const target = new Set(changed);
  const memo = new Map<string, boolean>();
  const reaches = (p: string, seen: Set<string>): boolean => {
    if (target.has(p)) return true;
    if (memo.has(p)) return memo.get(p)!;
    if (seen.has(p)) return false;
    seen.add(p);
    const r = (deps.get(p) ?? []).some((d) => reaches(d, seen));
    memo.set(p, r);
    return r;
  };
  return listed.filter((p) => isTestPath(p) && (deps.get(p) ?? []).some((d) => reaches(d, new Set([p]))));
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

