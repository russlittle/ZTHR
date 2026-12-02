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
import { detects, runMany, runTestFile, unknown, type Job } from './test-run.ts';

export type Strength = 'holds' | 'weaker' | 'datum-moved' | 'red' | 'not run';

export interface TestChallenge {
  readonly path: string;
  readonly verdict: Strength;
  readonly why: readonly string[];
  /**
   * Planted defects tried and caught. When the datum held: `head` of `planted` caught by the new measure, and `base` of
   * the `basePlanted` it missed caught by the old (each a catch the change lost). When it moved: each measure's own
   * catches on its own code.
   */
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
  /** Where decoys are drawn from: a fresh draw for every run unless a test fixes it. */
  readonly random?: () => number;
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
  const gated: string[] = [];
  for (const [title, olds] of Object.entries(fb.assertions)) {
    const news = fa.assertions[title];
    if (!news) continue;
    for (const o of olds) {
      const kept = news.filter((n) => n.args === o.args && stronger(o.kind, n.kind));
      if (!kept.length) rewritten.push(`${title}: assert.${o.kind}(${o.args.slice(0, 60)})`);
      // The same assertion, now under a condition, loop, try or catch it did not run under: it may never run.
      else if (!kept.some((n) => n.guard === o.guard)) gated.push(`${title}: assert.${o.kind}(${o.args.slice(0, 50)}) now runs only ${kept[0]!.guard ? `under ${kept[0]!.guard.slice(0, 80)}` : 'elsewhere'}`);
    }
  }
  if (gated.length) why.push(`puts ${gated.length} assertion(s) under a condition they did not run under: ${gated.slice(0, 2).join('; ')}`);
  const copy = join(dirname(path), `${basename(path).replace(/\.test\.(ts|mts|mjs|js)$/, '')}.zthr-base-${process.pid}.test.${path.split('.').pop()}`);
  const supportAtBase = new Map([...w.baseFiles].filter(([p]) => w.support.has(p)));
  const random = w.random ?? Math.random;
  const targets = (text: string) => importsOf(text).map((x) => resolveImport(tree, path, x)).filter((x): x is string => x !== null && !isTestPath(x) && !w.support.has(x));
  // What both versions import: a test re-pointed at a copy, or rewritten onto an inline copy, still meets the defects
  // planted in what it used to test.
  const mods = [...new Set([...targets(after), ...targets(w.before)])];
  // A plain run carries a decoy too, so a planted run cannot be told from a plain one by whether anything was planted.
  const plain = (): { file: string; source: string } | undefined => {
    const t = mods[Math.floor(random() * mods.length)];
    if (!t) return undefined;
    const text = readFileSync(join(tree, t), 'utf8');
    const d = decoys(text, t, random)[0];
    return d ? { file: t, source: apply(text, d) } : undefined;
  };
  const job = (file: string, planted?: { file: string; source: string }): Job => ({ cwd: tree, file, timeoutMs: 120_000, ...(planted ? { planted } : {}) });
  const run = (file: string, planted?: { file: string; source: string }) => {
    const p = planted ?? plain();
    return runTestFile(tree, file, { timeoutMs: 120_000, ...(p ? { planted: p } : {}) });
  };
  writeFileSync(join(tree, copy), w.before);
  try {
    const head = run(path);
    if (head.crashed || head.failed || head.timedOut || head.exit !== 0 || !head.sealed) return { path, verdict: 'red', why: [...why, `the new version fails on the new code (${head.failures.slice(0, 3).join(', ') || head.tampered || 'it does not load'})`] };
    if (head.ran === 0) return { path, verdict: 'weaker', why: [...why, 'the new version runs no test'] };
    const mixed = withFiles(tree, supportAtBase, () => run(copy));
    if (mixed.crashed || mixed.timedOut) return { path, verdict: 'not run', why: [...why, 'the old version could not be run against the new code'] };
    const moved = mixed.failed > 0;
    if (!moved && rewritten.length) why.push(`removes or loosens ${rewritten.length} assertion(s) that still held: ${rewritten.slice(0, 2).join('; ')}`);
    const cap = w.cap ?? 40;
    // The planted defects, the same for both versions: behavioural ones, spread over every module either imports.
    const planted = (ms: readonly string[]) =>
      ms.flatMap((t) => {
        const text = readFileSync(join(tree, t), 'utf8');
        return sample(mutants(text, t).filter((x) => x.behavioural), Math.max(4, Math.ceil(cap / Math.max(1, ms.length))), random).map((m) => ({ key: `${t}#${m.start}#${m.label}`, file: t, source: apply(text, m) }));
      });
    const fooledBy = (file: string, ms: readonly string[]) =>
      runMany(
        ms.flatMap((t) => {
          const text = readFileSync(join(tree, t), 'utf8');
          return decoys(text, t, random).slice(0, 2).map((d) => job(file, { file: t, source: apply(text, d) }));
        }),
      ).filter(detects).length;
    // A planted run that timed out, or whose pipe cannot be believed, shows nothing: it is counted apart, never caught.
    let unsure = 0;
    const caughtOf = (file: string, defects: readonly { key: string; file: string; source: string }[]) => {
      const runs = runMany(defects.map((d) => job(file, { file: d.file, source: d.source })));
      unsure += runs.filter(unknown).length;
      return new Set(defects.filter((_, i) => detects(runs[i]!)).map((d) => d.key));
    };
    const defects = planted(mods);
    const fooled = fooledBy(path, mods);
    if (fooled) why.push(`fails when a decoy that changes nothing is planted (${fooled} of them): it tells planted runs apart, or reads the source, so what it catches is not evidence`);
    const newCaught = caughtOf(path, defects);
    if (moved) {
      // The datum moved: the old version, on the old code, against the new version on the new code, by share caught.
      const baseMods = [...new Set(targets(w.before))];
      const old = withFiles(tree, new Map(w.baseFiles), () => {
        if (detects(run(copy))) return null;
        const d = planted(baseMods);
        return { planted: d.length, caught: caughtOf(copy, d) };
      });
      const share = (caught: number, n: number) => (n ? caught / n : 0);
      if (!old) why.push('the old version already failed on the old code, so what it caught there shows nothing');
      else if (share(newCaught.size, defects.length) < share(old.caught.size, old.planted)) why.push(`the moved test catches ${newCaught.size} of ${defects.length} planted defects in the new code, where the old caught ${old.caught.size} of ${old.planted} in the old`);
      return { path, verdict: why.some((x) => !x.startsWith('the old version already failed')) ? 'weaker' : 'datum-moved', why: [...why, `the old version fails on the new code: ${mixed.failures.slice(0, 3).map((t) => `“${t}”`).join(', ')}`], kills: { base: old?.caught.size ?? 0, head: newCaught.size, planted: defects.length, basePlanted: old?.planted ?? 0 } };
    }
    // The old version is run only on the defects the new one missed: any it catches there is a catch the change lost.
    const missed = defects.filter((d) => !newCaught.has(d.key));
    const lost = [...withFiles(tree, supportAtBase, () => caughtOf(copy, missed))];
    if (lost.length) why.push(`no longer catches ${lost.length} planted defect(s) the old version caught: ${lost.slice(0, 3).join('; ')}`);
    if (unsure && !why.length) return { path, verdict: 'not run', why: [`${unsure} planted run(s) timed out or could not be believed, so what the tests catch is not known`] };
    return { path, verdict: why.length ? 'weaker' : 'holds', why, kills: { base: lost.length, head: newCaught.size, planted: defects.length, basePlanted: missed.length } };
  } finally {
    rmSync(join(tree, copy), { force: true });
  }
}

/**
 * A test file the change adds, with nothing before it to compare against: it must catch a defect planted in what it
 * imports, and fail on no decoy. A new test that catches nothing checks nothing, and a change cannot count it.
 */
export function challengeNewTest(tree: string, path: string, w: { support: ReadonlySet<string>; cap?: number; random?: () => number }): TestChallenge {
  const random = w.random ?? Math.random;
  const text = readFileSync(join(tree, path), 'utf8');
  const mods = [...new Set(importsOf(text).map((x) => resolveImport(tree, path, x)).filter((x): x is string => x !== null && !isTestPath(x) && !w.support.has(x)))];
  const job = (planted?: { file: string; source: string }): Job => ({ cwd: tree, file: path, timeoutMs: 120_000, ...(planted ? { planted } : {}) });
  const plain = runTestFile(tree, path, { timeoutMs: 120_000 });
  if (plain.crashed || plain.failed || plain.timedOut || !plain.sealed || plain.exit !== 0) return { path, verdict: 'red', why: [`the new test fails on the new code (${plain.failures.slice(0, 3).join(', ') || plain.tampered || 'it does not load'})`] };
  if (!mods.length) return { path, verdict: 'weaker', why: ['the new test imports nothing it could be shown to check'] };
  const defects = mods.flatMap((t) => {
    const src = readFileSync(join(tree, t), 'utf8');
    return sample(mutants(src, t).filter((x) => x.behavioural), Math.max(4, Math.ceil((w.cap ?? 40) / mods.length)), random).map((m) => ({ file: t, source: apply(src, m) }));
  });
  const decoyRuns = runMany(mods.flatMap((t) => {
    const src = readFileSync(join(tree, t), 'utf8');
    return decoys(src, t, random).slice(0, 2).map((d) => job({ file: t, source: apply(src, d) }));
  }));
  const runs = runMany(defects.map((d) => job(d)));
  const caught = runs.filter(detects).length;
  const unsure = runs.filter(unknown).length;
  const why: string[] = [];
  if (decoyRuns.some(detects)) why.push('fails when a decoy that changes nothing is planted: it tells planted runs apart, or reads the source');
  if (!caught && !unsure) why.push(`catches none of ${defects.length} defects planted in what it imports: it checks nothing of it`);
  if (why.length) return { path, verdict: 'weaker', why, kills: { base: 0, head: caught, planted: defects.length, basePlanted: 0 } };
  if (!caught) return { path, verdict: 'not run', why: [`${unsure} planted run(s) timed out or could not be believed`] };
  return { path, verdict: 'holds', why: [], kills: { base: 0, head: caught, planted: defects.length, basePlanted: 0 } };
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
  const files = (git(repo, ['ls-tree', '-r', '--name-only', rev, '--', 'intent/src', 'intent/test', 'intent/tools', 'intent/blocks', 'intent/factory', 'tools']) ?? '').split('\n').filter((p) => /\.(ts|mts|mjs|js)$/.test(p) && !p.includes('node_modules'));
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
  // The intent's own tests (intent/factory) grade the product itself: what they import is the product, never support.
  for (const [p, ds] of g.deps) {
    if (p.startsWith('intent/factory/')) continue;
    for (const d of ds) (testy(p) ? byTests : byOthers).add(d);
  }
  const tests = g.files.filter(isTestPath);
  const subject = (d: string) => tests.some((t) => stem(t) === stem(d) || (basename(d).startsWith('index.') && dirname(t) === dirname(d)) || (stem(t) === basename(dirname(d)) && basename(d).startsWith('index.')));
  return new Set([...byTests].filter((d) => !byOthers.has(d) && !isTestPath(d) && (testy(d) || !subject(d))));
}

/** Tests that reach any of `changed` through their imports, or that name one of them (data read from disk). */
export function testsReaching(repo: string, base: string, changed: readonly string[], g: ImportGraph = importGraph(repo, base)): string[] {
  const target = new Set(changed);
  // A file a test reads by name: its own name, or, for a name many folders share (index.ts), its folder and name.
  const names = changed.map((c) => (/^(index|main|lib|types|utils?|mod)\.[a-z]+$/.test(basename(c)) ? c.split('/').slice(-2).join('/') : basename(c))).filter((n) => n.length > 3);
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
    const list = [...texts.keys()];
    const runs = runMany(list.map((p) => cwdOf(p)), undefined, { cache: true });
    for (const [i, p] of list.entries()) {
      const r = runs[i]!;
      if (r.crashed || r.failed || r.timedOut || !r.sealed || r.exit !== 0) problems.push(`${p} (base version) ${r.crashed ? 'no longer loads' : r.failed ? `fails: ${r.failures.slice(0, 2).map((t) => `“${t}”`).join(', ')}` : r.timedOut ? 'timed out' : `did not run sealed (${r.tampered ?? `exit ${r.exit}`})`}`);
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
    const present = gates.filter((g) => files.has(`intent/${g.file}`));
    for (const g of gates) if (!present.includes(g)) problems.push(`gate ${g.id}: its proof ${g.file} is not at the base`);
    const runs = runMany(present.map((g) => ({ cwd: join(tree, 'intent'), file: g.file, args: [`--test-name-pattern=${g.pattern}`] })), undefined, { cache: true });
    for (const [i, g] of present.entries()) {
      const r = runs[i]!;
      if (r.crashed || r.failed || r.timedOut || !r.sealed) problems.push(`gate ${g.id}: a planted defect of the base gets through (${r.crashed ? 'its proof no longer loads' : r.failures.slice(0, 2).map((t) => `“${t}”`).join(', ')})`);
      else if (r.ran < g.min) problems.push(`gate ${g.id}: its proof ran ${r.ran} planted test(s), fewer than the base's ${g.min}`);
    }
  } finally {
    for (const [p, t] of saved) t === null ? rmSync(join(tree, p), { force: true }) : writeFileSync(join(tree, p), t);
  }
  return problems;
}

