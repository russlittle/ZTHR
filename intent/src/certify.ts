/**
 * The block certification gauge: holds every certification record to certification/STANDARD.md.
 *
 * It recomputes what the tree can show (the block hash, the public exports, block and package imports, the mutation
 * result, the families behind each reviewer) and derives each block's state from that and the record's evidence. A
 * record whose state differs from the derived one is refused, so no record can claim more than its evidence shows.
 * Catalogue entries with no code are listed in certification/catalogue-gaps.json, which the gauge computes and checks.
 *
 *   intent certify check [--json] [--parts] [--write-gaps]
 *   intent certify exports <block> [--home <home>]
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { compile, type Validator } from '../blocks/json-schema/index.ts';
import { Digest } from '../blocks/objects/index.ts';
import { familyOfModel } from './agents/families.ts';
import { compareResults, mutantKey, remaining, rule, type BlockResult, type Ruling } from '../../tools/mutation/lib.ts';

export const STATES = ['certified', 'single-family', 'failed', 'unknown', 'no-code'] as const;
export type State = (typeof STATES)[number];
export const CRITERIA = ['contract', 'primarySource', 'testsProven', 'noHandRolling', 'licence', 'security'] as const;
export type CriterionName = (typeof CRITERIA)[number];
export const ALLOWED_LICENCES: readonly string[] = ['FSL-1.1-ALv2', 'Apache-2.0', 'MIT', 'BSD-2-Clause', 'BSD-3-Clause', 'ISC', '0BSD', 'CC0-1.0'];
/** The parts catalogue: the files whose entries the manifest draws parts from. */
export const PART_FILES: readonly { file: string; keys: readonly string[] }[] = [
  { file: 'top50.json', keys: ['blocks'] },
  { file: 'delight.json', keys: ['delighters', 'visual'] },
  { file: 'admin.json', keys: ['blocks'] },
  { file: 'intent.json', keys: ['parts'] },
  { file: 'housekeeping.json', keys: ['parts'] },
];

/** Where the gauge reads from. `intent` is the intent folder; `control` holds the person-only floors. */
export interface Roots {
  readonly intent: string;
  readonly control: string;
}
const HERE = dirname(fileURLToPath(import.meta.url));
export const defaultRoots = (): Roots => ({ intent: resolve(HERE, '..'), control: resolve(HERE, '..', '..', 'control') });

interface Run {
  model: string;
  runId: string;
}
interface Evidence {
  kind: string;
  [k: string]: unknown;
}
interface Criterion {
  result: 'pass' | 'fail' | 'unknown' | 'not-applicable';
  reason?: string;
  checkedBy?: Run;
  evidence: Evidence[];
}
export interface CertRecord {
  schema: 'zthr-block-cert/1';
  block: string;
  home: string;
  commit: string;
  hash: { algorithm: 'sha256-tree/1'; value: string };
  authors: Run[];
  criteria: Record<CriterionName, Criterion>;
  mutation: { resultFile: string; score: number; fingerprint: string };
  plants: { function: string; defect: string; patch: string; designedBy: Run; caught: boolean | null; evidence: Evidence[] }[];
  reviewers: { model: string; family: string; runId: string; verdict: 'pass' | 'fail' | null; evidence: Evidence[] }[];
  state: State;
}

export interface CatalogueBlock {
  name: string;
  home?: string;
  requires?: string[];
  contract?: { exports?: { name: string }[] };
}

// ---------------------------------------------------------------------------------------------------------------
// What the tree shows

const walk = (dir: string): string[] =>
  readdirSync(dir)
    .sort()
    .flatMap((name) => {
      const p = join(dir, name);
      return statSync(p).isDirectory() ? walk(p) : [p];
    });

/**
 * SHA-256 over every file in the folder, in sorted path order: relative path, a zero byte, the bytes, a zero byte.
 * The same fingerprint the mutation runner stores with its results.
 */
export function blockHash(dir: string): string {
  const d = new Digest(['SHA256']);
  const zero = new Uint8Array([0]);
  for (const p of walk(dir)) {
    d.update(Buffer.from(relative(dir, p).split(sep).join('/')));
    d.update(zero);
    d.update(readFileSync(p));
    d.update(zero);
  }
  return d.result()[0]!.slice('SHA256:'.length);
}

/** Where a catalogue entry's code is: its folder and its entry module, or why it has none. */
export type Located = { readonly dir: string; readonly module: string } | { readonly missing: string };

/**
 * A home is code only when it is a folder inside the intent folder with an entry module: `index.ts`, or the `main` of
 * the folder's package.json. A package.json must also name the entry (`@zthr/<name>`) and, where it describes itself,
 * describe it as the catalogue does.
 */
export function locate(roots: Roots, b: CatalogueBlock): Located {
  if (!b.home) return { missing: 'the entry declares no home' };
  const root = resolve(roots.intent) + sep;
  const dir = resolve(roots.intent, b.home.replace(/^intent\//, ''));
  if (!dir.startsWith(root)) return { missing: `${b.home} is outside the intent folder` };
  if (!existsSync(dir) || !statSync(dir).isDirectory()) return { missing: `${b.home} does not exist` };
  const pkgPath = join(dir, 'package.json');
  if (existsSync(pkgPath)) {
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { name?: string; main?: string; description?: string };
    if (pkg.name !== `@zthr/${b.name}`) return { missing: `${b.home}/package.json names ${pkg.name ?? 'nothing'}, not @zthr/${b.name}` };
    if (pkg.description !== undefined && 'purpose' in b && pkg.description !== (b as { purpose?: string }).purpose) return { missing: `${b.home}/package.json describes another part` };
    if (!existsSync(join(dir, 'index.ts'))) {
      const main = pkg.main ? resolve(dir, pkg.main) : null;
      if (!main || !main.startsWith(dir + sep) || !existsSync(main)) return { missing: `${b.home} has no index.ts and its package.json main is not in it` };
      return { dir, module: main };
    }
  }
  return existsSync(join(dir, 'index.ts')) ? { dir, module: join(dir, 'index.ts') } : { missing: `no index.ts at ${b.home}` };
}

/** The folder holding a catalogue entry's code, or null when it has none. */
export function codeDir(roots: Roots, b: CatalogueBlock): string | null {
  const l = locate(roots, b);
  return 'dir' in l ? l.dir : null;
}
const moduleOf = (roots: Roots, b: CatalogueBlock): string => {
  const l = locate(roots, b);
  if (!('module' in l)) throw new Error(`${b.name}: ${l.missing}`);
  return l.module;
};

const sourceOf = (file: string) => ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
const exported = (n: ts.Node) => ts.canHaveModifiers(n) && (ts.getModifiers(n) ?? []).some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
const isFnInit = (e: ts.Expression | undefined): boolean => {
  while (e && (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isSatisfiesExpression(e))) e = e.expression;
  return !!e && (ts.isArrowFunction(e) || ts.isFunctionExpression(e));
};
const hidden = (m: ts.ClassElement) =>
  (ts.canHaveModifiers(m) && (ts.getModifiers(m) ?? []).some((x) => x.kind === ts.SyntaxKind.PrivateKeyword || x.kind === ts.SyntaxKind.ProtectedKeyword)) ||
  (m.name !== undefined && ts.isPrivateIdentifier(m.name));

/** Every export name of a module: what the contract must list. */
export function exportNames(file: string): string[] {
  const out = new Set<string>();
  for (const s of sourceOf(file).statements) {
    if (ts.isExportDeclaration(s)) {
      if (s.exportClause && ts.isNamedExports(s.exportClause)) s.exportClause.elements.forEach((e) => out.add(e.name.text));
      else out.add(`* from ${(s.moduleSpecifier as ts.StringLiteral | undefined)?.text ?? '?'}`);
      continue;
    }
    if (ts.isExportAssignment(s)) {
      out.add('default');
      continue;
    }
    if (!exported(s)) continue;
    if (ts.isVariableStatement(s)) s.declarationList.declarations.forEach((d) => ts.isIdentifier(d.name) && out.add(d.name.text));
    else if ((ts.isFunctionDeclaration(s) || ts.isClassDeclaration(s) || ts.isInterfaceDeclaration(s) || ts.isTypeAliasDeclaration(s) || ts.isEnumDeclaration(s)) && s.name) out.add(s.name.text);
  }
  return [...out].sort();
}

/**
 * Every export with its declared types, as written: the mechanical half of a contract draft. Function bodies and
 * initialisers other than functions are left out; interfaces, type aliases and enums are given whole.
 */
export function exportSignatures(file: string): { name: string; kind: string; signature: string }[] {
  const src = sourceOf(file);
  const text = (n: ts.Node) => n.getText(src).replace(/\s+/g, ' ').trim();
  const head = (n: ts.Node, body: ts.Node | undefined) => (body ? src.text.slice(n.getStart(src), body.getStart(src)) : n.getText(src)).replace(/\s+/g, ' ').replace(/^export\s+/, '').trim();
  const out: { name: string; kind: string; signature: string }[] = [];
  for (const s of src.statements) {
    if (!exported(s)) continue;
    if (ts.isFunctionDeclaration(s) && s.name) out.push({ name: s.name.text, kind: 'function', signature: head(s, s.body) });
    else if (ts.isVariableStatement(s)) {
      for (const d of s.declarationList.declarations) {
        if (!ts.isIdentifier(d.name)) continue;
        let init = d.initializer;
        while (init && (ts.isParenthesizedExpression(init) || ts.isAsExpression(init) || ts.isSatisfiesExpression(init))) init = init.expression;
        const fn = init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) ? init : null;
        const sig = d.type ? text(d.type) : fn ? head(fn, fn.body) : '(type inferred from its value)';
        out.push({ name: d.name.text, kind: fn ? 'function' : 'const', signature: `${d.name.text}: ${sig}` });
      }
    } else if (ts.isClassDeclaration(s) && s.name) {
      const members = s.members
        .filter((m) => !hidden(m) && !(m.name && ts.isPrivateIdentifier(m.name)))
        .map((m) => (ts.isMethodDeclaration(m) || ts.isConstructorDeclaration(m) || ts.isGetAccessorDeclaration(m) || ts.isSetAccessorDeclaration(m) ? head(m, m.body) : text(m)));
      out.push({ name: s.name.text, kind: 'class', signature: `class ${s.name.text}${s.heritageClauses ? ` ${s.heritageClauses.map(text).join(' ')}` : ''} { ${members.join('; ')} }` });
    } else if ((ts.isInterfaceDeclaration(s) || ts.isTypeAliasDeclaration(s) || ts.isEnumDeclaration(s)) && s.name) {
      out.push({ name: s.name.text, kind: ts.isInterfaceDeclaration(s) ? 'interface' : ts.isTypeAliasDeclaration(s) ? 'type' : 'enum', signature: text(s).replace(/^export\s+/, '') });
    }
  }
  return out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/** The public functions a planted defect must cover: exported functions, exported function constants, and the public methods of exported classes. */
export function publicFunctions(file: string): string[] {
  const out = new Set<string>();
  for (const s of sourceOf(file).statements) {
    if (!exported(s)) continue;
    if (ts.isFunctionDeclaration(s) && s.name && s.body) out.add(s.name.text);
    else if (ts.isVariableStatement(s)) s.declarationList.declarations.forEach((d) => ts.isIdentifier(d.name) && isFnInit(d.initializer) && out.add(d.name.text));
    else if (ts.isClassDeclaration(s) && s.name) {
      for (const m of s.members) {
        if (hidden(m) || !m.name || ts.isPrivateIdentifier(m.name)) continue;
        const name = ts.isIdentifier(m.name) || ts.isStringLiteral(m.name) ? m.name.text : null;
        if (!name) continue;
        const fn = (ts.isMethodDeclaration(m) && !!m.body) || ts.isGetAccessorDeclaration(m) || ts.isSetAccessorDeclaration(m) || (ts.isPropertyDeclaration(m) && isFnInit(m.initializer));
        if (fn) out.add(`${s.name.text}.${name}`);
      }
    }
  }
  return [...out].sort();
}

/** Module specifiers imported or re-exported by the block's own code (tests excluded). */
export function importsOf(dir: string): { file: string; spec: string }[] {
  const out: { file: string; spec: string }[] = [];
  for (const file of walk(dir).filter((p) => /\.(ts|mts|js|mjs)$/.test(p) && !/\.test\.[mc]?[tj]s$/.test(p))) {
    const visit = (n: ts.Node) => {
      if ((ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) && n.moduleSpecifier && ts.isStringLiteral(n.moduleSpecifier)) out.push({ file, spec: n.moduleSpecifier.text });
      else if (ts.isCallExpression(n) && n.expression.kind === ts.SyntaxKind.ImportKeyword && n.arguments[0] && ts.isStringLiteral(n.arguments[0])) out.push({ file, spec: n.arguments[0].text });
      ts.forEachChild(n, visit);
    };
    visit(sourceOf(file));
  }
  return out;
}

/** The package a bare specifier names: `pkg` or `@scope/pkg`. */
const packageOf = (spec: string) => spec.split('/').slice(0, spec.startsWith('@') ? 2 : 1).join('/');

export interface Dependencies {
  /** Other catalogue blocks imported. */
  blocks: string[];
  /** Blocks imported but not in the entry's requires. */
  undeclared: string[];
  /** Relative imports that leave the block library. */
  outside: string[];
  /** Third-party packages imported, and those not pinned in the lockfile with a version and integrity. */
  packages: string[];
  unpinned: string[];
}

export function dependencies(roots: Roots, dir: string, entry: CatalogueBlock): Dependencies {
  // Every other catalogue entry with code: by folder, for relative imports, and by package name, for @zthr/ imports.
  const others = catalogue(roots).flatMap((b) => {
    const d = codeDir(roots, b);
    return d && d !== dir ? [{ name: b.name, dir: d }] : [];
  });
  const blocks = new Set<string>();
  const outside = new Set<string>();
  const packages = new Set<string>();
  for (const { file, spec } of importsOf(dir)) {
    if (spec.startsWith('.')) {
      const target = resolve(dirname(file), spec);
      if (target.startsWith(dir + sep)) continue;
      const owner = others.find((o) => target.startsWith(o.dir + sep));
      if (owner) blocks.add(owner.name);
      else outside.add(relative(roots.intent, target));
    } else if (!spec.startsWith('node:') && !isBuiltin(spec)) {
      const pkg = packageOf(spec);
      const owner = pkg.startsWith('@zthr/') ? others.find((o) => o.name === pkg.slice('@zthr/'.length) && existsSync(join(o.dir, 'package.json'))) : undefined;
      if (owner) blocks.add(owner.name);
      else packages.add(pkg);
    }
  }
  const lockPath = join(roots.intent, 'package-lock.json');
  const lock = existsSync(lockPath) ? (JSON.parse(readFileSync(lockPath, 'utf8')) as { packages?: Record<string, { version?: string; integrity?: string }> }) : {};
  const pinned = (p: string) => {
    const e = lock.packages?.[`node_modules/${p}`];
    return !!e && typeof e.version === 'string' && /^\d+\.\d+\.\d+/.test(e.version) && typeof e.integrity === 'string' && e.integrity.length > 0;
  };
  const requires = new Set(entry.requires ?? []);
  const sorted = (s: Iterable<string>) => [...s].sort();
  return {
    blocks: sorted(blocks),
    undeclared: sorted([...blocks].filter((b) => !requires.has(b))),
    outside: sorted(outside),
    packages: sorted(packages),
    unpinned: sorted([...packages].filter((p) => !pinned(p))),
  };
}

/** SPDX identifiers in the block's files that are not on the allowed list. */
export function disallowedLicences(dir: string): string[] {
  const bad = new Set<string>();
  for (const p of walk(dir)) {
    for (const m of readFileSync(p, 'utf8').matchAll(/SPDX-License-Identifier:\s*([A-Za-z0-9.+\-() ]+?)\s*(?:\*\/|-->|$)/gm)) {
      const ids = m[1]!.split(/\s+(?:OR|AND|WITH)\s+|[()]/).map((x) => x.trim()).filter(Boolean);
      for (const id of ids) if (!ALLOWED_LICENCES.includes(id)) bad.add(id);
    }
  }
  return [...bad].sort();
}

/** A person's floor for the block, when control/mutation-floors.json exists and names it; otherwise none applies. */
export function mutationFloor(roots: Roots, block: string): number | null {
  const p = join(roots.control, 'mutation-floors.json');
  if (!existsSync(p)) return null;
  const v = (JSON.parse(readFileSync(p, 'utf8')) as { floors?: Record<string, unknown> }).floors?.[`intent/blocks/${block}/index.ts`];
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/** A file's content at a commit, read from git in the intent folder; null when the commit does not hold it. */
const gitShow = (roots: Roots, rev: string, rel: string): string | null => {
  const r = spawnSync('git', ['-C', roots.intent, 'show', `${rev}:./${rel}`], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  return r.status === 0 ? r.stdout : null;
};
const gitLog = (roots: Roots, rel: string): string[] | null => {
  const r = spawnSync('git', ['-C', roots.intent, 'log', '--format=%H', '--', rel], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.split('\n').filter(Boolean) : null;
};

/** A ruling counts only as its mechanism makes it: an equivalent verdict from a judge of another family, keyed to its own mutant. */
export function rulingProblem(block: string, r: Ruling): string | null {
  if (r.block !== block) return `a ruling for ${r.block} sits in ${block}'s rulings`;
  if (r.key !== mutantKey(r.mutant)) return `a ruling's key does not match its mutant (line ${r.mutant?.line})`;
  if (r.status === 'equivalent' && rule(r.verdict, r.by, r.judge) !== 'equivalent') return `a ruling marked equivalent that its mechanism would not accept (verdict ${r.verdict}, by ${r.by}, judge ${r.judge})`;
  return null;
}

/**
 * The mutation criterion: the committed result was taken on these files; every mutant is detected or every survivor
 * has a ruling its mechanism accepts; no mutant the previous committed result killed survives now; and, where a
 * person has set one, the score is at or above the floor.
 */
export function mutationFindings(roots: Roots, block: string, hash: string, stated: CertRecord['mutation'] | null): Finding[] {
  const f: Finding[] = [];
  const fail = (why: string) => f.push({ criterion: 'mutation', result: 'fail', why });
  const unknown = (why: string) => f.push({ criterion: 'mutation', result: 'unknown', why });
  const rel = `eval/mutation/${block}.json`;
  const rulingsRel = `eval/mutation/equivalent/${block}.json`;
  const path = join(roots.intent, rel);
  if (!existsSync(path)) return [{ criterion: 'mutation', result: 'unknown', why: 'no mutation result' }];
  const text = readFileSync(path, 'utf8');
  const result = JSON.parse(text) as BlockResult;
  const committed = gitShow(roots, 'HEAD', rel);
  if (committed === null) unknown(`${rel} is not committed`);
  else if (committed !== text) unknown(`${rel} differs from its committed version`);
  if (result.fingerprint !== hash) unknown('the mutation result is stale: it was taken on other files');
  if (stated) {
    if (stated.resultFile !== rel) fail(`the record cites ${stated.resultFile}, not ${rel}`);
    if (result.score !== stated.score) fail(`the record states a score of ${stated.score}; the result file says ${result.score}`);
    if (stated.fingerprint !== result.fingerprint) fail('the record cites a different mutation fingerprint from the result file');
  }

  const rulingsPath = join(roots.intent, rulingsRel);
  const rulingsText = existsSync(rulingsPath) ? readFileSync(rulingsPath, 'utf8') : null;
  if (rulingsText !== null && gitShow(roots, 'HEAD', rulingsRel) !== rulingsText) unknown(`${rulingsRel} differs from its committed version`);
  const rulings = rulingsText === null ? [] : ((JSON.parse(rulingsText) as { rulings?: Ruling[] }).rulings ?? []);
  const bad = rulings.map((r) => rulingProblem(block, r)).filter((x): x is string => x !== null);
  bad.forEach((why) => fail(`rulings: ${why}`));
  const accepted = rulings.filter((r) => rulingProblem(block, r) === null);
  const undetected = result.mutants - result.killed - result.timeout;
  const computed = result.mutants === 0 ? 100 : Math.round(((result.killed + result.timeout) / result.mutants) * 10000) / 100;
  if (result.score !== computed) fail(`the result states a score of ${result.score}; its counts give ${computed}`);
  if (result.survivors.length !== undetected) fail(`the result lists ${result.survivors.length} survivors for ${undetected} undetected mutants`);
  const left = remaining(result, accepted);
  if (left.length) fail(`${left.length} surviving mutant(s) with no accepted ruling, first at line ${left[0]!.line}: ${left[0]!.mutator} ${JSON.stringify(left[0]!.original)} -> ${JSON.stringify(left[0]!.replacement)}`);

  const history = gitLog(roots, rel);
  if (history === null) unknown(`cannot read the history of ${rel}`);
  else if (history.length > 1) {
    const prevText = gitShow(roots, history[1]!, rel);
    const prev = prevText === null ? undefined : (JSON.parse(prevText) as BlockResult);
    for (const r of compareResults(prev, result)) fail(`the ratchet does not hold: ${r.kind} ${r.detail}`);
  }

  const floor = mutationFloor(roots, block);
  if (floor !== null && result.score < floor) fail(`mutation score ${result.score} is under the floor of ${floor}`);
  return f;
}

// ---------------------------------------------------------------------------------------------------------------
// Deriving a state

export interface Finding {
  readonly criterion: CriterionName | 'hash' | 'mutation' | 'plants' | 'reviewers';
  readonly result: 'fail' | 'unknown';
  readonly why: string;
}

export interface Judged {
  readonly block: string;
  readonly derived: State;
  readonly claimed: State | null;
  readonly findings: readonly Finding[];
  readonly families: readonly string[];
  readonly stale: boolean;
}

let validator: Validator | null = null;
export function schemaValidator(roots: Roots): Validator {
  if (!validator) validator = compile(JSON.parse(readFileSync(join(roots.intent, 'certification', 'record.schema.json'), 'utf8')));
  return validator;
}

/** Derive one block's state from its files, its catalogue entry, the floors and its record. */
export function judge(roots: Roots, entry: CatalogueBlock, dir: string, rec: CertRecord): Judged {
  const f: Finding[] = [];
  const fail = (criterion: Finding['criterion'], why: string) => f.push({ criterion, result: 'fail', why });
  const unknown = (criterion: Finding['criterion'], why: string) => f.push({ criterion, result: 'unknown', why });
  const authors = new Set(rec.authors.map((a) => a.runId));

  const hash = blockHash(dir);
  const stale = rec.hash.value !== hash;
  if (stale) unknown('hash', `the record was made on files hashing ${rec.hash.value.slice(0, 12)}; the block now hashes ${hash.slice(0, 12)}`);

  for (const c of CRITERIA) {
    const r = rec.criteria[c];
    if (r.result === 'fail') fail(c, `${c} recorded as failed${r.reason ? `: ${r.reason}` : ''}`);
    else if (r.result === 'unknown') unknown(c, `${c} has no result`);
    else if (r.result === 'not-applicable' && !['primarySource', 'security'].includes(c)) fail(c, `${c} cannot be not-applicable`);
    if (r.checkedBy && authors.has(r.checkedBy.runId) && r.result !== 'unknown') fail(c, `${c} was checked by an author's run (${r.checkedBy.runId})`);
  }

  // Contract: the catalogue entry's exports are the code's exports.
  const code = exportNames(moduleOf(roots, entry));
  const listed = entry.contract?.exports?.map((e) => e.name);
  if (!listed) unknown('contract', 'the catalogue entry has no contract');
  else {
    const missing = code.filter((n) => !listed.includes(n));
    const extra = listed.filter((n) => !code.includes(n));
    if (missing.length || extra.length) fail('contract', `contract and code differ: not in the contract [${missing.join(', ')}], not in the code [${extra.join(', ')}]`);
  }

  // Dependencies and licences, from the tree.
  const deps = dependencies(roots, dir, entry);
  if (deps.undeclared.length) fail('noHandRolling', `imports blocks not in requires: ${deps.undeclared.join(', ')}`);
  if (deps.outside.length) fail('noHandRolling', `imports code outside the block library: ${deps.outside.join(', ')}`);
  if (deps.unpinned.length) fail('licence', `third-party packages not pinned in package-lock.json: ${deps.unpinned.join(', ')}`);
  const lic = disallowedLicences(dir);
  if (lic.length) fail('licence', `licences not on the allowed list: ${lic.join(', ')}`);

  // Mutation: the committed result on these files, every survivor ruled, the ratchet held.
  f.push(...mutationFindings(roots, rec.block, hash, rec.mutation));

  // Planted defects: one caught per public function, designed by a run that did not author the block.
  const fns = publicFunctions(moduleOf(roots, entry));
  for (const p of rec.plants) {
    if (!fns.includes(p.function)) fail('plants', `a plant names ${p.function}, which is not a public function`);
    if (p.caught === false) fail('plants', `the planted defect in ${p.function} was not caught: ${p.defect}`);
  }
  for (const fn of fns) {
    const caught = rec.plants.filter((p) => p.function === fn && p.caught === true && !authors.has(p.designedBy.runId));
    if (!caught.length) unknown('plants', `no caught planted defect, designed by a non-author, for ${fn}`);
  }

  // Reviewers: families from model ids, none an author, every dispatch with a result.
  const families = new Set<string>();
  for (const r of rec.reviewers) {
    const fam = familyOfModel(r.model);
    if (fam !== null && fam !== r.family) fail('reviewers', `${r.runId} states family ${r.family}; its model ${r.model} is ${fam}`);
    if (authors.has(r.runId)) {
      fail('reviewers', `${r.runId} reviewed and authored the block`);
      continue;
    }
    if (r.verdict === null) unknown('reviewers', `${r.runId} was dispatched and has no result`);
    else if (r.verdict === 'fail') fail('reviewers', `${r.runId} (${r.model}) failed the block`);
    else if (fam === null) unknown('reviewers', `${r.runId}: model ${r.model} names no known family`);
    else families.add(fam);
  }

  const derived: State = f.some((x) => x.result === 'fail') ? 'failed' : f.length ? 'unknown' : families.size >= 2 ? 'certified' : families.size === 1 ? 'single-family' : 'unknown';
  if (derived === 'unknown' && !f.length) f.push({ criterion: 'reviewers', result: 'unknown', why: 'no passing reviewer' });
  return { block: rec.block, derived, claimed: rec.state, findings: f, families: [...families].sort(), stale };
}

// ---------------------------------------------------------------------------------------------------------------
// Catalogue gaps

export interface Gaps {
  schema: 'zthr-catalogue-gaps/1';
  computedBy: string;
  counts: { blocks: number; parts: number };
  blocks: { name: string; home: string | null; why: string }[];
  parts: { name: string; catalogue: string; coverage: string; names: string[]; why: string }[];
}

export function catalogue(roots: Roots): CatalogueBlock[] {
  return (JSON.parse(readFileSync(join(roots.intent, 'catalog', 'catalog.json'), 'utf8')) as { blocks: CatalogueBlock[] }).blocks;
}

/** Block names a parts-catalogue coverage note names, from the head of each `name: what` clause. */
export function namedBlocks(from: string | undefined, names: readonly string[]): string[] {
  if (!from) return [];
  const heads = from.split(';').map((c) => c.split(':')[0]!.trim());
  const words = heads.flatMap((h) => h.split(/\s*,\s*|\s+and\s+/)).map((w) => w.trim());
  return [...new Set(words.filter((w) => names.includes(w)))].sort();
}

export function computeGaps(roots: Roots): Gaps {
  const cat = catalogue(roots);
  const withCode = new Set(cat.filter((b) => codeDir(roots, b)).map((b) => b.name));
  const blocks = cat.flatMap((b) => {
    const l = locate(roots, b);
    return 'missing' in l ? [{ name: b.name, home: b.home ?? null, why: l.missing }] : [];
  });
  const allNames = cat.map((b) => b.name);
  const parts: Gaps['parts'] = [];
  for (const { file, keys } of PART_FILES) {
    const p = join(roots.intent, 'catalog', file);
    if (!existsSync(p)) continue;
    const data = JSON.parse(readFileSync(p, 'utf8')) as Record<string, { name: string; studentAdvocate?: { coverage?: string; from?: string } }[]>;
    for (const k of keys) {
      for (const e of data[k] ?? []) {
        const names = namedBlocks(e.studentAdvocate?.from, allNames);
        if (names.some((n) => withCode.has(n))) continue;
        parts.push({
          name: e.name,
          catalogue: `catalog/${file}#${k}`,
          coverage: e.studentAdvocate?.coverage ?? 'none',
          names,
          why: names.length ? `names only blocks with no code: ${names.join(', ')}` : 'names no catalogued block',
        });
      }
    }
  }
  return { schema: 'zthr-catalogue-gaps/1', computedBy: 'intent certify check --write-gaps', counts: { blocks: blocks.length, parts: parts.length }, blocks, parts };
}

// ---------------------------------------------------------------------------------------------------------------
// The check

export interface Report {
  readonly ok: boolean;
  readonly counts: Record<State, number>;
  readonly blocks: readonly { name: string; home: string | null; state: State; stale?: boolean; findings?: readonly Finding[] }[];
  /** Entries in the parts catalogue that name no catalogued block with code: their own list, apart from the counts. */
  readonly partsWithoutBlock: Gaps['parts'];
  readonly refusals: readonly string[];
}

const recordKey = (block: unknown, home: unknown) => `${String(block)}@${String(home)}`;
const problemsOf = (problems: readonly { path: string; message: string }[]) => problems.map((p) => (p.path && !p.message.startsWith(p.path) ? `${p.path}: ${p.message}` : p.message)).join('; ');

export function check(roots: Roots = defaultRoots()): Report {
  const refusals: string[] = [];
  const cat = catalogue(roots);
  const v = schemaValidator(roots);
  // Records are matched to catalogue entries by block name and home, so two entries of one name stay apart.
  const recDir = join(roots.intent, 'certification', 'records');
  const records = new Map<string, { file: string; rec: CertRecord | null }>();
  if (existsSync(recDir)) {
    for (const file of readdirSync(recDir).filter((n) => n.endsWith('.json')).sort()) {
      let raw: unknown;
      try {
        raw = JSON.parse(readFileSync(join(recDir, file), 'utf8'));
      } catch (e) {
        refusals.push(`${file}: not JSON (${(e as Error).message})`);
        continue;
      }
      const r = (raw ?? {}) as { block?: unknown; home?: unknown };
      const name = typeof r.block === 'string' ? r.block : file.slice(0, -'.json'.length);
      const key = recordKey(name, r.home);
      if (records.has(key)) refusals.push(`${name}: more than one record for ${key} (${records.get(key)!.file}, ${file})`);
      const valid = v.validate(raw);
      if (!valid.valid) refusals.push(`${name}: the record is not valid: ${problemsOf(valid.problems)}`);
      records.set(key, { file, rec: valid.valid ? (raw as CertRecord) : null });
    }
  }
  const counts = Object.fromEntries(STATES.map((s) => [s, 0])) as Record<State, number>;
  const blocks: Report['blocks'][number][] = [];
  const matched = new Set<string>();

  for (const entry of cat) {
    const home = entry.home ?? null;
    const dir = codeDir(roots, entry);
    if (!dir) {
      counts['no-code']++;
      blocks.push({ name: entry.name, home, state: 'no-code' });
      continue;
    }
    const key = recordKey(entry.name, entry.home);
    if (matched.has(key)) refusals.push(`${entry.name}: more than one catalogue entry with code at ${entry.home}`);
    matched.add(key);
    const found = records.get(key);
    if (!found || !found.rec) {
      counts.unknown++;
      blocks.push({ name: entry.name, home, state: 'unknown' });
      continue;
    }
    const j = judge(roots, entry, dir, found.rec);
    if (j.claimed !== j.derived) refusals.push(`${entry.name}: the record says ${j.claimed}; the evidence shows ${j.derived}: ${j.findings.map((x) => `${x.result} ${x.why}`).join('; ') || `families ${j.families.join(', ')}`}`);
    counts[j.derived]++;
    blocks.push({ name: entry.name, home, state: j.derived, stale: j.stale, findings: j.findings });
  }
  for (const [key, { file }] of records) if (!matched.has(key)) refusals.push(`${key.split('@')[0]}: a record for a block with no code in the catalogue (${file}, home ${key.split('@').slice(1).join('@')})`);

  const gaps = computeGaps(roots);
  const gapsPath = join(roots.intent, 'certification', 'catalogue-gaps.json');
  const want = `${JSON.stringify(gaps, null, 2)}\n`;
  if (!existsSync(gapsPath)) refusals.push('certification/catalogue-gaps.json is missing; run intent certify check --write-gaps');
  else if (readFileSync(gapsPath, 'utf8') !== want) refusals.push('certification/catalogue-gaps.json differs from what the catalogue and the tree give; run intent certify check --write-gaps');

  return { ok: refusals.length === 0, counts, blocks, partsWithoutBlock: gaps.parts, refusals };
}

export function writeGaps(roots: Roots = defaultRoots()): Gaps {
  const g = computeGaps(roots);
  writeFileSync(join(roots.intent, 'certification', 'catalogue-gaps.json'), `${JSON.stringify(g, null, 2)}\n`);
  return g;
}

export function certifyCli(args: readonly string[], roots: Roots = defaultRoots()): number {
  const [sub, ...rest] = args;
  if (sub === 'exports' && rest[0]) {
    const home = rest.includes('--home') ? rest[rest.indexOf('--home') + 1] : undefined;
    const entry = catalogue(roots).find((b) => b.name === rest[0] && codeDir(roots, b) && (home === undefined || b.home === home));
    if (!entry) {
      console.error(`${rest[0]}: no catalogue entry with code`);
      return 1;
    }
    const dir = codeDir(roots, entry)!;
    const hash = blockHash(dir);
    console.log(JSON.stringify({ block: entry.name, hash, home: entry.home, exports: exportSignatures(moduleOf(roots, entry)), publicFunctions: publicFunctions(moduleOf(roots, entry)), dependencies: dependencies(roots, dir, entry), mutation: mutationFindings(roots, entry.name, hash, null), floor: mutationFloor(roots, entry.name) }, null, 2));
    return 0;
  }
  if (sub !== 'check') {
    console.error('usage: intent certify check [--json] [--parts] [--write-gaps] | intent certify exports <block> [--home <home>]');
    return 2;
  }
  if (rest.includes('--write-gaps')) writeGaps(roots);
  const r = check(roots);
  if (rest.includes('--json')) console.log(JSON.stringify(r, null, 2));
  else {
    console.log(STATES.map((s) => `${s}: ${r.counts[s]}`).join('  '));
    console.log(`parts with no block: ${r.partsWithoutBlock.length}`);
    if (rest.includes('--parts')) r.partsWithoutBlock.forEach((p) => console.log(`  ${p.name} (${p.catalogue}): ${p.why}`));
    r.refusals.forEach((x) => console.log(`refused: ${x}`));
  }
  return r.ok ? 0 : 1;
}

if (import.meta.main) process.exit(certifyCli(process.argv.slice(2)));
