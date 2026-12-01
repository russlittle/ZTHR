/**
 * The block certification gauge: holds every certification record to certification/STANDARD.md.
 *
 * It recomputes what the tree can show and derives each block's state from that alone: the hash of the block and
 * everything it depends on, the public surface read by the TypeScript checker, block and package imports, the
 * mutation result and its history, each planted defect re-applied and its tests re-run, and each review read from the
 * keyed ledger with the model call behind it. A record whose state differs from the derived one is refused, so no
 * record can claim more than its evidence shows. Catalogue entries with no code are listed in
 * certification/catalogue-gaps.json, which the gauge computes and checks.
 *
 *   intent certify check [--json] [--parts] [--write-gaps] [--intent <dir>] [--base <sha>] [--trusted-ref <ref>]
 *   intent certify exports <block> [--home <home>]
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { compile, type Validator } from '../blocks/json-schema/index.ts';
import { Digest } from '../blocks/objects/index.ts';
import { isValid as isExactVersion } from '../blocks/semver/index.ts';
import { familyOfModel } from './agents/families.ts';
import { ledgerKey, readLines, verifyLog, type Ledger, type LogEntry, type ReviewRecord } from './agents/ledger.ts';
import { uncounted } from './agents/tools.ts';
import { CERT_NAMESPACE, CERT_ROLE, certReviewMessage, repoId, reviewHash } from './agents/cert-signer.ts';
import { parseKey, unarmor, verify as verifySsh, type PublicKey } from './governance/sshsig.ts';
import { baseKey, countBy as countKeys, fingerprint, identityHash, LIBRARY_TESTS_CONFIG, mutantKey, mutationHome, mutationIdOf, remaining, runStryker, STRYKER, type BlockResult, type Mutant, type Ruling } from '../../tools/mutation/lib.ts';

export const STATES = ['certified', 'single-family', 'failed', 'unknown', 'no-code'] as const;
export type State = (typeof STATES)[number];
export const CRITERIA = ['contract', 'primarySource', 'testsProven', 'noHandRolling', 'licence', 'security'] as const;
export type CriterionName = (typeof CRITERIA)[number];
/** The only criteria a reviewer may find not applicable, with a reason. */
export const MAY_NOT_APPLY: readonly CriterionName[] = ['primarySource', 'security'];
export const ALLOWED_LICENCES: readonly string[] = ['FSL-1.1-ALv2', 'Apache-2.0', 'MIT', 'BSD-2-Clause', 'BSD-3-Clause', 'ISC', '0BSD', 'CC0-1.0'];
/** How many public functions a spot re-run of the mutation result samples. */
export const SPOT_SAMPLE = 3;
/** The parts catalogue: the files whose entries the manifest draws parts from. */
export const PART_FILES: readonly { file: string; keys: readonly string[] }[] = [
  { file: 'top50.json', keys: ['blocks'] },
  { file: 'delight.json', keys: ['delighters', 'visual'] },
  { file: 'admin.json', keys: ['blocks'] },
  { file: 'intent.json', keys: ['parts'] },
  { file: 'housekeeping.json', keys: ['parts'] },
];

/** A re-run of the mutation runner, for a block's mutation id, over some lines of one of its files (relative to intent/); null when no runner is available. */
export type Rerun = (id: string, file: string, from: number, to: number) => BlockResult | null;

/**
 * Where the gauge reads from, and what it is given rather than reaching for: the ledger's key, the mutation runner and
 * randomness for the spot re-run. `intent` is the intent folder; `control` holds the person-only floors.
 */
export interface Roots {
  readonly intent: string;
  readonly control: string;
  readonly ledgerKey?: Buffer | undefined;
  readonly rerun?: Rerun;
  readonly random?: () => number;
  /**
   * The protected branch the trust root is read from (default refs/remotes/origin/main). The base is the merge-base of
   * HEAD with it, unless a base-owned workflow passes one, which must lie on that branch and in HEAD's history.
   */
  readonly trustedRef?: string;
  readonly base?: string | null;
}
export const TRUSTED_REF = 'refs/remotes/origin/main';
const HERE = dirname(fileURLToPath(import.meta.url));
/** The mutation loop's own runner, on blocks under intent/blocks and library packages; none when Stryker is not installed. */
export const strykerRerun: Rerun = (id, file, from, to) => (existsSync(STRYKER) ? runStryker(id, { mutate: `${file}:${from}-${to}` }) : null);
export const defaultRoots = (): Roots => ({ intent: resolve(HERE, '..'), control: resolve(HERE, '..', '..', 'control'), ledgerKey: ledgerKey(), rerun: strykerRerun, random: Math.random, trustedRef: TRUSTED_REF });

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
export interface Plant {
  function: string;
  defect: string;
  patch: string;
  designedBy: Run;
  caught: boolean | null;
}
export interface CertRecord {
  schema: 'zthr-block-cert/2';
  block: string;
  home: string;
  commit: string;
  hash: { algorithm: 'sha256-closure/1'; value: string };
  authors: Run[];
  certifier: Run;
  criteria: Record<CriterionName, Criterion>;
  mutation: { resultFile: string; score: number; fingerprint: string };
  plants: Plant[];
  reviews: { ledger: string; change: string };
  reviewers: Run[];
  state: State;
}

export interface CatalogueBlock {
  name: string;
  purpose?: string;
  home?: string;
  requires?: string[];
  contract?: { exports?: { name: string }[] };
}

export interface Finding {
  readonly criterion: CriterionName | 'hash' | 'commit' | 'mutation' | 'plants' | 'reviewers' | 'surface';
  readonly result: 'fail' | 'unknown';
  readonly why: string;
}

/** Run ids compared as a person would read them: case, and spaces around and within, do not make a new run. */
export const sameRun = (id: string) => id.normalize('NFKC').toLowerCase().replace(/\s+/g, '');

const readJson = <T>(p: string): { value: T } | { error: string } => {
  try {
    return { value: JSON.parse(readFileSync(p, 'utf8')) as T };
  } catch (e) {
    return { error: `${p.split(sep).slice(-3).join('/')} cannot be read: ${(e as Error).message}` };
  }
};

// ---------------------------------------------------------------------------------------------------------------
// Where a block's code is

const walk = (dir: string): string[] =>
  readdirSync(dir)
    .sort()
    .flatMap((name) => {
      const p = join(dir, name);
      return statSync(p).isDirectory() ? walk(p) : [p];
    });
const inside = (root: string, p: string) => p === root || p.startsWith(root + sep);
const realIntent = (roots: Roots) => realpathSync(roots.intent);

/** The folder fingerprint: the mutation runner's own (tools/mutation/lib.ts), so a result is matched to its folder. */
export const blockHash = (dir: string): string => fingerprint(dir.split(sep).pop()!, dirname(dir));

/** Where a catalogue entry's code is: its folder and its entry module, or why it has none. */
export type Located = { readonly dir: string; readonly module: string } | { readonly missing: string };

/**
 * A home is code only when, with every link resolved, it is a folder inside the intent folder with an entry module
 * inside it: `index.ts`, or the `main` of the folder's package.json. A package.json must also name the entry
 * (`@zthr/<name>`) and, where it describes itself, describe it as the catalogue does.
 */
export function locate(roots: Roots, b: CatalogueBlock): Located {
  if (!b.home) return { missing: 'the entry declares no home' };
  const root = realIntent(roots);
  const asked = resolve(roots.intent, b.home.replace(/^intent\//, ''));
  if (!inside(resolve(roots.intent), asked) || asked === resolve(roots.intent)) return { missing: `${b.home} is outside the intent folder` };
  if (!existsSync(asked)) return { missing: `${b.home} does not exist` };
  const dir = realpathSync(asked);
  if (!inside(root, dir) || dir === root) return { missing: `${b.home} is outside the intent folder` };
  if (!statSync(dir).isDirectory()) return { missing: `${b.home} is not a folder` };
  const pkgPath = join(dir, 'package.json');
  let module = join(dir, 'index.ts');
  if (existsSync(pkgPath)) {
    const read = readJson<{ name?: string; main?: string; description?: string }>(pkgPath);
    if ('error' in read) return { missing: read.error };
    const pkg = read.value;
    if (pkg.name !== `@zthr/${b.name}`) return { missing: `${b.home}/package.json names ${pkg.name ?? 'nothing'}, not @zthr/${b.name}` };
    if (pkg.description !== undefined && pkg.description !== b.purpose) return { missing: `${b.home}/package.json describes another part` };
    if (!existsSync(module)) {
      if (!pkg.main) return { missing: `${b.home} has no index.ts and its package.json has no main` };
      module = resolve(dir, pkg.main);
    }
  }
  if (!existsSync(module)) return { missing: `no index.ts at ${b.home}` };
  const real = realpathSync(module);
  if (!inside(dir, real)) return { missing: `the entry module of ${b.home} is outside it` };
  return { dir, module: real };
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

// ---------------------------------------------------------------------------------------------------------------
// The public surface, read by the TypeScript checker

const sourceOf = (file: string) => ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);

/** One public function: its name as a caller writes it, and where it is declared. */
export interface PublicFunction {
  readonly name: string;
  readonly file: string;
  readonly from: number;
  readonly to: number;
  /** The lines of its body: what a planted defect in it may change. */
  readonly bodyFrom: number;
  readonly bodyTo: number;
}
export interface Surface {
  /** Every export name, values and types, following re-exports. */
  readonly exports: readonly string[];
  readonly functions: readonly PublicFunction[];
  readonly signatures: readonly { name: string; kind: string; signature: string }[];
  /** Re-exports and imports the checker could not follow: while any remain, the surface is not known. */
  readonly unresolved: readonly string[];
}

const hiddenMember = (d: ts.Declaration) =>
  (ts.canHaveModifiers(d) && (ts.getModifiers(d) ?? []).some((m) => m.kind === ts.SyntaxKind.PrivateKeyword || m.kind === ts.SyntaxKind.ProtectedKeyword)) ||
  (() => {
    const name = (d as unknown as { name?: ts.Node }).name;
    return !!name && ts.isPrivateIdentifier(name);
  })();

/**
 * The public surface of a module. The checker follows `export *`, `export { f }`, default exports and namespaces, and
 * reads each value by its type: anything callable is a public function, a class gives its public methods and static
 * functions, and an object or namespace gives its callable members, one level down.
 */
export function surface(roots: Roots, module: string): Surface {
  const paths: Record<string, string[]> = {};
  for (const b of safeCatalogue(roots)) {
    const l = locate(roots, b);
    if ('module' in l && existsSync(join(l.dir, 'package.json'))) paths[`@zthr/${b.name}`] = [l.module];
  }
  const program = ts.createProgram([module], {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    allowImportingTsExtensions: true,
    noEmit: true,
    strict: true,
    skipLibCheck: true,
    types: [],
    baseUrl: roots.intent,
    paths,
  });
  const checker = program.getTypeChecker();
  const sf = program.getSourceFile(module);
  const unresolved: string[] = [];
  for (const f of program.getSourceFiles()) {
    if (f.isDeclarationFile || !inside(realIntent(roots), f.fileName)) continue;
    for (const s of f.statements) {
      const spec = (ts.isExportDeclaration(s) || ts.isImportDeclaration(s)) && s.moduleSpecifier && ts.isStringLiteral(s.moduleSpecifier) ? s.moduleSpecifier : null;
      if (!spec || spec.text.startsWith('node:') || isBuiltin(spec.text)) continue;
      if (!checker.getSymbolAtLocation(spec)) unresolved.push(`${relative(roots.intent, f.fileName)}: ${spec.text}`);
    }
  }
  const msym = sf && checker.getSymbolAtLocation(sf);
  if (!sf || !msym) return { exports: [], functions: [], signatures: [], unresolved: [...unresolved, `${relative(roots.intent, module)} is not a module`] };
  const lineOf = (f: ts.SourceFile, pos: number) => f.getLineAndCharacterOfPosition(pos).line + 1;
  const bodyOf = (d: ts.Node): ts.Node => {
    if ((ts.isFunctionLike(d) || ts.isFunctionExpression(d) || ts.isArrowFunction(d)) && 'body' in d && d.body) return d.body as ts.Node;
    if ((ts.isVariableDeclaration(d) || ts.isPropertyDeclaration(d) || ts.isPropertyAssignment(d)) && d.initializer) {
      let init: ts.Expression = d.initializer;
      while (ts.isParenthesizedExpression(init) || ts.isAsExpression(init) || ts.isSatisfiesExpression(init)) init = init.expression;
      return ts.isArrowFunction(init) || ts.isFunctionExpression(init) ? bodyOf(init) : init;
    }
    if (ts.isExportAssignment(d)) return bodyOf(d.expression as unknown as ts.Declaration);
    return d;
  };
  const where = (d: ts.Declaration) => {
    const f = d.getSourceFile();
    const b = bodyOf(d);
    return { file: f.fileName, from: lineOf(f, d.getStart(f)), to: lineOf(f, d.getEnd()), bodyFrom: lineOf(f, b.getStart(f)), bodyTo: lineOf(f, b.getEnd()) };
  };
  const callable = (t: ts.Type) => t.getCallSignatures().length > 0;
  const functions = new Map<string, PublicFunction>();
  const add = (name: string, d: ts.Declaration | undefined) => d && !functions.has(name) && functions.set(name, { name, ...where(d) });
  const root = realIntent(roots);
  const members = (prefix: string, t: ts.Type, depth: number) => {
    if (!(t.flags & ts.TypeFlags.Object)) return;
    for (const p of t.getProperties()) {
      const d = p.valueDeclaration ?? p.declarations?.[0];
      // Members the block declares: not those a primitive or a built-in class brings with it.
      if (!d || hiddenMember(d) || p.name === 'prototype' || !inside(root, d.getSourceFile().fileName)) continue;
      const pt = checker.getTypeOfSymbolAtLocation(p, d);
      if (callable(pt) || ts.isGetAccessorDeclaration(d) || ts.isSetAccessorDeclaration(d)) add(`${prefix}.${p.name}`, d);
      else if (depth > 0 && p.flags & ts.SymbolFlags.Namespace) members(`${prefix}.${p.name}`, pt, depth - 1);
    }
  };
  const signatures: Surface['signatures'][number][] = [];
  const exports = checker.getExportsOfModule(msym);
  for (const e of exports) {
    const sym = e.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(e) : e;
    const d = sym.valueDeclaration ?? sym.declarations?.[0];
    if (!d) {
      unresolved.push(`${e.name}: no declaration`);
      continue;
    }
    const isValue = !!(sym.flags & ts.SymbolFlags.Value);
    if (!isValue) {
      signatures.push({ name: e.name, kind: sym.flags & ts.SymbolFlags.Interface ? 'interface' : sym.flags & ts.SymbolFlags.Enum ? 'enum' : 'type', signature: d.getText(d.getSourceFile()).replace(/\s+/g, ' ').replace(/^export\s+(default\s+)?/, '') });
      continue;
    }
    const t = checker.getTypeOfSymbolAtLocation(sym, d);
    const construct = t.getConstructSignatures();
    if (construct.length) {
      members(e.name, construct[0]!.getReturnType(), 0);
      members(e.name, t, 0);
      if (callable(t)) add(e.name, d);
      signatures.push({ name: e.name, kind: 'class', signature: `${e.name}: ${checker.typeToString(t, undefined, ts.TypeFormatFlags.NoTruncation)}` });
    } else if (callable(t)) {
      add(e.name, d);
      signatures.push({ name: e.name, kind: 'function', signature: `${e.name}: ${checker.typeToString(t, undefined, ts.TypeFormatFlags.NoTruncation)}` });
    } else {
      members(e.name, t, sym.flags & ts.SymbolFlags.Namespace ? 2 : 0);
      signatures.push({ name: e.name, kind: sym.flags & ts.SymbolFlags.Namespace ? 'namespace' : 'const', signature: `${e.name}: ${checker.typeToString(t, undefined, ts.TypeFormatFlags.NoTruncation)}` });
    }
  }
  const byName = (a: { name: string }, b: { name: string }) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  return { exports: exports.map((e) => e.name).sort(), functions: [...functions.values()].sort(byName), signatures: signatures.sort(byName), unresolved };
}

export const exportNames = (roots: Roots, module: string): string[] => [...surface(roots, module).exports];
export const publicFunctions = (roots: Roots, module: string): string[] => surface(roots, module).functions.map((f) => f.name);
export const exportSignatures = (roots: Roots, module: string) => [...surface(roots, module).signatures];

// ---------------------------------------------------------------------------------------------------------------
// Imports, dependencies and the closure a block's behaviour rests on

/** Module specifiers imported or re-exported by files in the folder; tests too when asked. */
export function importsOf(dir: string, o: { tests?: boolean } = {}): { file: string; spec: string }[] {
  return importsOfFiles(walk(dir).filter((p) => /\.(ts|mts|js|mjs)$/.test(p) && (o.tests || !/\.test\.[mc]?[tj]s$/.test(p))));
}
function importsOfFiles(files: readonly string[]): { file: string; spec: string }[] {
  const out: { file: string; spec: string }[] = [];
  for (const file of files) {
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

type Lock = { packages?: Record<string, { version?: string; integrity?: string; dependencies?: Record<string, string>; optionalDependencies?: Record<string, string>; peerDependencies?: Record<string, string> }> };
const lockOf = (roots: Roots): Lock => {
  const p = join(roots.intent, 'package-lock.json');
  if (!existsSync(p)) return {};
  const r = readJson<Lock>(p);
  return 'value' in r ? r.value : {};
};

export interface Dependencies {
  /** Other catalogue blocks imported by the block's own code. */
  blocks: string[];
  /** Blocks imported but not in the entry's requires. */
  undeclared: string[];
  /** Relative imports that leave the block library. */
  outside: string[];
  /** Third-party packages imported, and those not pinned in the lockfile with an exact version and integrity. */
  packages: string[];
  unpinned: string[];
}

const otherEntries = (roots: Roots, dir: string) =>
  safeCatalogue(roots).flatMap((b) => {
    const l = locate(roots, b);
    return 'dir' in l && l.dir !== dir ? [{ name: b.name, dir: l.dir, packaged: existsSync(join(l.dir, 'package.json')) }] : [];
  });

export function dependencies(roots: Roots, dir: string, entry: CatalogueBlock): Dependencies {
  const others = otherEntries(roots, dir);
  const blocks = new Set<string>();
  const outside = new Set<string>();
  const packages = new Set<string>();
  for (const { file, spec } of importsOf(dir)) {
    if (spec.startsWith('.')) {
      const target = resolve(dirname(file), spec);
      if (inside(dir, target)) continue;
      const owner = others.find((o) => inside(o.dir, target));
      if (owner) blocks.add(owner.name);
      else outside.add(relative(roots.intent, target));
    } else if (!spec.startsWith('node:') && !isBuiltin(spec)) {
      const pkg = packageOf(spec);
      const owner = pkg.startsWith('@zthr/') ? others.find((o) => o.packaged && o.name === pkg.slice('@zthr/'.length)) : undefined;
      if (owner) blocks.add(owner.name);
      else packages.add(pkg);
    }
  }
  const lock = lockOf(roots);
  const pinned = (p: string) => {
    const e = lock.packages?.[`node_modules/${p}`];
    return !!e && typeof e.version === 'string' && isExactVersion(e.version) && typeof e.integrity === 'string' && e.integrity.length > 0;
  };
  const requires = new Set(entry.requires ?? []);
  const sorted = (s: Iterable<string>) => [...s].sort();
  return { blocks: sorted(blocks), undeclared: sorted([...blocks].filter((b) => !requires.has(b))), outside: sorted(outside), packages: sorted(packages), unpinned: sorted([...packages].filter((p) => !pinned(p))) };
}

/** File-reading calls whose path decides what a module runs on. */
const FS_READS = new Set(['readFileSync', 'readFile', 'createReadStream', 'openSync', 'open', 'readdirSync', 'readdir', 'opendirSync', 'opendir', 'statSync', 'lstatSync', 'existsSync', 'accessSync', 'readlinkSync', 'cpSync', 'copyFileSync', 'globSync', 'glob']);
const isCodeFile = (p: string) => /\.(ts|mts|cts|js|mjs|cjs|tsx|jsx)$/.test(p);
const calleeName = (e: ts.Expression): string | null => (ts.isIdentifier(e) ? e.text : ts.isPropertyAccessExpression(e) ? e.name.text : null);
const mentionsModulePlace = (n: ts.Node, src: ts.SourceFile) => /import\.meta|__dirname|__filename|process\.cwd\(\)/.test(n.getText(src));

/**
 * A path an expression names, when it can be read statically: a literal (relative to the working directory), or a path
 * built from the module's own place (`new URL('x', import.meta.url)`, `join(import.meta.dirname, 'x')`,
 * `fileURLToPath(...)` of either). Null when it comes from somewhere else, such as a parameter.
 */
export function staticPath(e: ts.Expression, file: string): { abs: string } | { cwd: string } | null {
  while (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isNonNullExpression(e)) e = e.expression;
  if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return { cwd: e.text };
  const here = (x: ts.Expression): string | null => {
    const t = x.getText();
    if (/^import\.meta\.(dirname|url)$/.test(t) || t === '__dirname' || /^dirname\(\s*fileURLToPath\(\s*import\.meta\.url\s*\)\s*\)$/.test(t)) return dirname(file);
    return null;
  };
  if (ts.isNewExpression(e) && e.expression.getText() === 'URL' && e.arguments?.length === 2) {
    const [a, b] = e.arguments;
    if ((ts.isStringLiteral(a!) || ts.isNoSubstitutionTemplateLiteral(a!)) && b!.getText() === 'import.meta.url') return { abs: resolve(dirname(file), a!.text) };
    return null;
  }
  if (ts.isCallExpression(e)) {
    const name = calleeName(e.expression);
    if (name === 'fileURLToPath' && e.arguments[0]) return staticPath(e.arguments[0], file);
    if ((name === 'join' || name === 'resolve') && e.arguments.length) {
      const [first, ...rest] = e.arguments;
      const start = here(first!);
      if (start === null || !rest.every((x) => ts.isStringLiteral(x) || ts.isNoSubstitutionTemplateLiteral(x))) return null;
      return { abs: resolve(start, ...rest.map((x) => (x as ts.StringLiteral).text)) };
    }
  }
  return null;
}

/** What a file reaches at run time that its imports do not show: computed module specifiers, and files it reads. */
export interface Reaches {
  /** Imports or requires whose specifier is not a plain string. */
  readonly computed: readonly string[];
  /** Files read at a path the module fixes, resolved. */
  readonly reads: readonly string[];
  /** Reads whose path depends on the module's place or the working directory but cannot be read statically. */
  readonly unresolved: readonly string[];
  /** Capabilities a test may not use: sensing the mutation run, reading code, or reading a function's source. */
  readonly sensing: readonly string[];
}

export function reachesOf(file: string, o: { test: boolean }): Reaches {
  const src = sourceOf(file);
  const computed: string[] = [];
  const reads: string[] = [];
  const unresolved: string[] = [];
  const sensing: string[] = [];
  const at = (n: ts.Node) => `${relative(process.cwd(), file)}:${src.getLineAndCharacterOfPosition(n.getStart(src)).line + 1}`;
  const imported = new Set<string>();
  for (const st of src.statements) if (ts.isImportDeclaration(st) && st.importClause) {
    if (st.importClause.name) imported.add(st.importClause.name.text);
    const b = st.importClause.namedBindings;
    if (b && ts.isNamedImports(b)) b.elements.forEach((x) => imported.add(x.name.text));
    if (b && ts.isNamespaceImport(b)) imported.add(b.name.text);
  }
  const visit = (n: ts.Node) => {
    if (ts.isCallExpression(n)) {
      const name = calleeName(n.expression);
      const arg = n.arguments[0];
      if ((n.expression.kind === ts.SyntaxKind.ImportKeyword || name === 'require') && arg && !ts.isStringLiteral(arg) && !ts.isNoSubstitutionTemplateLiteral(arg)) computed.push(`${at(n)} ${n.getText(src).slice(0, 80)}`);
      if (name === 'createRequire') computed.push(`${at(n)} createRequire`);
      if (name && FS_READS.has(name) && arg) {
        const path = staticPath(arg, file);
        if (path && 'abs' in path) reads.push(path.abs);
        else if (path && 'cwd' in path) unresolved.push(`${at(n)} reads ${JSON.stringify(path.cwd)} relative to the working directory`);
        else if (mentionsModulePlace(arg, src)) unresolved.push(`${at(n)} reads ${arg.getText(src).slice(0, 80)}`);
      }
      if (o.test && (name === 'String' && arg && ts.isIdentifier(arg) && imported.has(arg.text))) sensing.push(`${at(n)} reads the source of ${arg.text}`);
      if (o.test && name === 'toString' && ts.isPropertyAccessExpression(n.expression) && ts.isIdentifier(n.expression.expression) && imported.has(n.expression.expression.text)) sensing.push(`${at(n)} reads the source of ${n.expression.expression.text}`);
    }
    if (o.test && (ts.isIdentifier(n) || ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isPrivateIdentifier(n)) && /stryker/i.test(n.text)) sensing.push(`${at(n)} senses the mutation run (${n.text.slice(0, 40)})`);
    ts.forEachChild(n, visit);
  };
  visit(src);
  if (o.test) for (const r of reads) if (isCodeFile(r)) sensing.push(`${relative(process.cwd(), file)} reads code (${relative(dirname(file), r)})`);
  return { computed, reads, unresolved, sensing };
}

/** Everything a block's behaviour and tests rest on: its folder, the blocks it imports, shared helpers, packages. */
export interface Closure {
  /** Catalogue folders, the block's own first. */
  readonly dirs: readonly string[];
  /** Files outside any catalogue folder that the block or its tests import. */
  readonly files: readonly string[];
  /** Third-party packages with the version and integrity the lockfile resolves them to. */
  readonly packages: readonly string[];
  /** Imports that leave the intent folder: nothing outside it can be hashed or committed here. */
  readonly escapes: readonly string[];
  /** Computed imports, and run-time reads that cannot be resolved or leave the intent folder: the hash cannot cover them. */
  readonly uncovered: readonly string[];
  /** Test files that sense the mutation run, read code, or read a function's source. */
  readonly sensing: readonly string[];
}

export function closure(roots: Roots, dir: string): Closure {
  const root = realIntent(roots);
  const others = otherEntries(roots, dir);
  const dirs = [dir];
  const files = new Set<string>();
  const packages = new Set<string>();
  const escapes = new Set<string>();
  const queue = [...walk(dir).filter((p) => /\.(ts|mts|js|mjs)$/.test(p))];
  const seen = new Set(queue);
  const enqueue = (p: string) => {
    if (seen.has(p)) return;
    seen.add(p);
    queue.push(p);
  };
  const addDir = (d: string) => {
    if (dirs.includes(d)) return;
    dirs.push(d);
    walk(d)
      .filter((p) => /\.(ts|mts|js|mjs)$/.test(p) && !/\.test\.[mc]?[tj]s$/.test(p))
      .forEach(enqueue);
  };
  const uncovered = new Set<string>();
  const sensing = new Set<string>();
  while (queue.length) {
    const file = queue.shift()!;
    const test = /\.test\.[mc]?[tj]s$/.test(file);
    const r = reachesOf(file, { test });
    r.computed.forEach((x) => uncovered.add(`a computed import: ${x}`));
    r.unresolved.forEach((x) => uncovered.add(`a run-time read the hash cannot cover: ${x}`));
    r.sensing.forEach((x) => sensing.add(x));
    for (const read of r.reads) {
      const target = existsSync(read) ? realpathSync(read) : read;
      if (dirs.some((d) => inside(d, target))) continue;
      if (!inside(root, target) || !existsSync(target)) uncovered.add(`a run-time read outside the intent folder: ${relative(roots.intent, file)} reads ${relative(roots.intent, target)}`);
      else files.add(target);
    }
    for (const { spec } of importsOfFiles([file])) {
      if (spec.startsWith('.')) {
        const target = existsSync(resolve(dirname(file), spec)) ? realpathSync(resolve(dirname(file), spec)) : resolve(dirname(file), spec);
        if (dirs.some((d) => inside(d, target))) continue;
        const owner = others.find((o) => inside(o.dir, target));
        if (owner) addDir(owner.dir);
        else if (!inside(root, target) || !existsSync(target)) escapes.add(`${relative(roots.intent, file)} -> ${spec}`);
        else {
          files.add(target);
          enqueue(target);
        }
      } else if (!spec.startsWith('node:') && !isBuiltin(spec)) {
        const pkg = packageOf(spec);
        const owner = pkg.startsWith('@zthr/') ? others.find((o) => o.packaged && o.name === pkg.slice('@zthr/'.length)) : undefined;
        if (owner) addDir(owner.dir);
        else packages.add(pkg);
      }
    }
  }
  // A library package's tests run under the vitest settings that resolve its @zthr/ imports, and those settings read
  // every package's package.json: all of it is part of what the package rests on.
  const config = join(root, LIBRARY_TESTS_CONFIG);
  if (inside(join(root, 'library', 'packages'), dir) && existsSync(config)) {
    files.add(realpathSync(config));
    const packagesDir = join(root, 'library', 'packages');
    for (const name of readdirSync(packagesDir).sort()) if (existsSync(join(packagesDir, name, 'package.json'))) files.add(realpathSync(join(packagesDir, name, 'package.json')));
  }
  return { dirs, files: [...files].sort(), packages: lockClosure(lockOf(roots), [...packages]), escapes: [...escapes].sort(), uncovered: [...uncovered].sort(), sensing: [...sensing].sort() };
}

/**
 * Every package the lockfile resolves for the ones imported, transitively, as npm resolves them: a dependency is the
 * nearest node_modules copy above the package that needs it. Each with its version and integrity.
 */
export function lockClosure(lock: Lock, direct: readonly string[]): string[] {
  const entries = lock.packages ?? {};
  const out = new Map<string, string>();
  const find = (from: string, name: string): string | null => {
    for (let at = from; ; ) {
      const p = `${at ? `${at}/` : ''}node_modules/${name}`;
      if (entries[p]) return p;
      if (!at) return null;
      const i = at.lastIndexOf('/node_modules/');
      at = i < 0 ? '' : at.slice(0, i);
    }
  };
  const visit = (path: string | null, name: string) => {
    if (!path) {
      out.set(`unresolved:${name}`, `${name}@unresolved#none`);
      return;
    }
    if (out.has(path)) return;
    const e = entries[path] as { version?: string; integrity?: string; dependencies?: Record<string, string>; optionalDependencies?: Record<string, string>; peerDependencies?: Record<string, string> };
    out.set(path, `${path}@${e.version ?? 'unresolved'}#${e.integrity ?? 'none'}`);
    for (const d of Object.keys({ ...e.dependencies, ...e.optionalDependencies, ...e.peerDependencies }).sort()) visit(find(path, d), d);
  };
  for (const name of [...direct].sort()) visit(find('', name), name);
  return [...out.values()].sort();
}

/** The intent folder's own settings every block runs and is checked under. */
const SETTINGS = ['package.json', 'tsconfig.json'];

/**
 * The record's hash: the block's folder, each block it depends on (by that block's own folder hash), each shared file
 * it or its tests import, the lockfile's resolution of each package it imports, and the intent folder's settings.
 */
export function closureHash(roots: Roots, dir: string, c: Closure = closure(roots, dir)): string {
  const d = new Digest(['SHA256']);
  const put = (...parts: (string | Uint8Array)[]) => parts.forEach((x) => (d.update(typeof x === 'string' ? Buffer.from(x) : x), d.update(new Uint8Array([0]))));
  const rel = (p: string) => relative(realIntent(roots), p).split(sep).join('/');
  for (const x of c.dirs) put('dir', rel(x), blockHash(x));
  for (const f of c.files) put('file', rel(f), readFileSync(f));
  for (const p of c.packages) put('package', p);
  for (const s of SETTINGS) put('settings', s, existsSync(join(roots.intent, s)) ? readFileSync(join(roots.intent, s)) : 'absent');
  return d.result()[0]!.slice('SHA256:'.length);
}

/** Every file the closure holds, relative to the intent folder. */
const closurePaths = (roots: Roots, c: Closure): string[] => {
  const root = realIntent(roots);
  return [...c.dirs.flatMap((x) => walk(x)), ...c.files, ...SETTINGS.map((s) => join(root, s)).filter(existsSync)].map((p) => relative(root, p).split(sep).join('/'));
};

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

// ---------------------------------------------------------------------------------------------------------------
// Git: what is committed, and what history says

const git = (roots: Roots, ...args: string[]) => spawnSync('git', ['-C', roots.intent, ...args], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
const gitShow = (roots: Roots, rev: string, rel: string): string | null => {
  const r = git(roots, 'show', `${rev}:./${rel}`);
  return r.status === 0 ? r.stdout : null;
};

/** Why the files are not exactly as committed at HEAD, or null when they are. Untracked and changed files both count. */
export function uncommitted(roots: Roots, paths: readonly string[]): string | null {
  if (!paths.length) return null;
  const r = git(roots, 'status', '--porcelain', '--untracked-files=all', '--', ...paths);
  if (r.status !== 0) return `git cannot say whether the files are committed: ${r.stderr.trim()}`;
  const lines = r.stdout.split('\n').filter(Boolean);
  return lines.length ? `not committed: ${lines.slice(0, 3).map((l) => l.trim()).join(', ')}${lines.length > 3 ? ` and ${lines.length - 3} more` : ''}` : null;
}

/** The record's commit must exist, be in HEAD's history, and hold the closure exactly as HEAD does. */
export function commitFindings(roots: Roots, commit: string, paths: readonly string[]): Finding[] {
  const repo = git(roots, 'rev-parse', '--verify', 'HEAD');
  if (repo.status !== 0) return [{ criterion: 'commit', result: 'unknown', why: `there is no git history to check the record's commit against: ${repo.stderr.trim()}` }];
  if (git(roots, 'cat-file', '-e', `${commit}^{commit}`).status !== 0) {
    // In a shallow clone a commit can be missing only because the history was cut: that is not known, not false.
    if (git(roots, 'rev-parse', '--is-shallow-repository').stdout.trim() === 'true') return [{ criterion: 'commit', result: 'unknown', why: `the record's commit ${commit.slice(0, 12)} is not in this shallow clone` }];
    return [{ criterion: 'commit', result: 'fail', why: `the record's commit ${commit.slice(0, 12)} does not exist` }];
  }
  if (git(roots, 'merge-base', '--is-ancestor', commit, 'HEAD').status !== 0) return [{ criterion: 'commit', result: 'fail', why: `the record's commit ${commit.slice(0, 12)} is not in HEAD's history` }];
  const d = git(roots, 'diff', '--quiet', commit, 'HEAD', '--', ...paths);
  if (d.status === 1) return [{ criterion: 'commit', result: 'unknown', why: `the block's files changed after the record's commit ${commit.slice(0, 12)}` }];
  if (d.status !== 0) return [{ criterion: 'commit', result: 'unknown', why: `git cannot compare the record's commit with HEAD: ${d.stderr.trim()}` }];
  return [];
}

// ---------------------------------------------------------------------------------------------------------------
// Mutation

/** A person's floor for the block when control/mutation-floors.json names it; a floor file that cannot be read is a problem, never ignored. */
export function mutationFloor(roots: Roots, key: string): { floor: number | null; problem?: string } {
  const p = join(roots.control, 'mutation-floors.json');
  if (!existsSync(p)) return { floor: null };
  const r = readJson<unknown>(p);
  if ('error' in r) return { floor: null, problem: r.error };
  const floors = (r.value as { floors?: unknown } | null)?.floors;
  if (typeof floors !== 'object' || floors === null || Array.isArray(floors)) return { floor: null, problem: 'control/mutation-floors.json has no floors object' };
  if (!(key in floors)) return { floor: null };
  const v = (floors as Record<string, unknown>)[key];
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 100) return { floor: null, problem: `the floor for ${key} is ${JSON.stringify(v)}, not a percentage` };
  return { floor: v };
}

/** A ruling counts only when it is keyed to its own mutant and an equivalent verdict came from a judge of another known family. */
export function rulingProblem(block: string, r: Ruling): string | null {
  if (r.block !== block) return `a ruling for ${r.block} sits in ${block}'s rulings`;
  if (!r.mutant || r.key !== mutantKey(r.mutant)) return `a ruling's key does not match its mutant (line ${r.mutant?.line})`;
  if (r.status !== 'equivalent') return null;
  const by = familyOfModel(r.by);
  const judge = familyOfModel(r.judge);
  if (r.verdict !== 'equivalent') return `a ruling marked equivalent on a verdict of ${r.verdict}`;
  if (!by || !judge) return `a ruling marked equivalent whose ${!by ? `claimant ${JSON.stringify(r.by)}` : `judge ${JSON.stringify(r.judge)}`} is no known model family`;
  if (by === judge) return `a ruling marked equivalent by a judge of the claimant's own family (${by})`;
  return null;
}

const countBy = (keys: readonly string[]) => countKeys([...keys]);

/**
 * The ratchet over the whole history of the result: a mutant identity that any committed result detected may not
 * survive now in greater number than the most it was ever detected less what is detected now. Deleting the file,
 * re-adding it or reformatting it changes nothing, because every version that held it is read. The score may not fall
 * below the most recent committed result that differs from this one in content.
 */
export function ratchetFindings(roots: Roots, rel: string, cur: BlockResult): Finding[] {
  const f: Finding[] = [];
  const unknown = (why: string) => f.push({ criterion: 'mutation', result: 'unknown', why });
  const shallow = git(roots, 'rev-parse', '--is-shallow-repository');
  if (shallow.status !== 0) return [{ criterion: 'mutation', result: 'unknown', why: `the history of ${rel} cannot be read: ${shallow.stderr.trim()}` }];
  if (shallow.stdout.trim() === 'true') return [{ criterion: 'mutation', result: 'unknown', why: `the clone is shallow, so the history of ${rel} is incomplete` }];
  const log = git(roots, 'log', '--format=%H', '--diff-filter=ACMRT', '--', rel);
  if (log.status !== 0) return [{ criterion: 'mutation', result: 'unknown', why: `the history of ${rel} cannot be read: ${log.stderr.trim()}` }];
  const versions: BlockResult[] = [];
  for (const c of log.stdout.split('\n').filter(Boolean)) {
    const text = gitShow(roots, c, rel);
    if (text === null) {
      unknown(`${rel} at ${c.slice(0, 12)} cannot be read`);
      continue;
    }
    try {
      versions.push(JSON.parse(text) as BlockResult);
    } catch {
      unknown(`${rel} at ${c.slice(0, 12)} is not JSON`);
    }
  }
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const prior = versions.filter((v) => !same(v, cur));
  const latest = prior[0];
  if (latest && typeof latest.score === 'number' && cur.score < latest.score) f.push({ criterion: 'mutation', result: 'fail', why: `the ratchet does not hold: the score fell from ${latest.score} to ${cur.score}` });
  const most = new Map<string, number>();
  for (const v of versions) for (const [k, n] of countBy((v.killedKeys ?? []).map(baseKey))) most.set(k, Math.max(most.get(k) ?? 0, n));
  const now = countBy((cur.killedKeys ?? []).map(baseKey));
  const survivors = new Map<string, BlockResult['survivors']>();
  for (const m of cur.survivors ?? []) survivors.set(identityHash(m), [...(survivors.get(identityHash(m)) ?? []), m]);
  for (const [k, ms] of survivors) {
    const lost = Math.min((most.get(k) ?? 0) - (now.get(k) ?? 0), ms.length);
    if (lost > 0) f.push({ criterion: 'mutation', result: 'fail', why: `the ratchet does not hold: line ${ms[0]!.line} ${ms[0]!.mutator} ${JSON.stringify(ms[0]!.original)} -> ${JSON.stringify(ms[0]!.replacement)} was killed in an earlier result and survives now` });
  }
  return f;
}

/** A sample re-run must agree with the result: every mutant it finds is in the result, detected or surviving as it was. */
/** The file a mutant was cut from: its own, or the one file of a one-file result. */
const fileOf = (m: Mutant, only: string) => m.file ?? only;

/**
 * A re-run of some lines must agree with the result on those lines: every mutant the runner detects there is listed as
 * detected, and the survivors there are the same set, both ways.
 */
export function spotFindings(result: BlockResult, sample: BlockResult, where: { file: string; from: number; to: number; only: string }): Finding[] {
  const label = `${where.file} (lines ${where.from}-${where.to})`;
  const detected = countBy((result.killedKeys ?? []).map(baseKey));
  const inRange = (m: Mutant, only: string) => fileOf(m, only) === where.file && m.line >= where.from && m.line <= where.to;
  const survived = countBy((result.survivors ?? []).filter((m) => inRange(m, where.only)).map(identityHash));
  const sampleSurvived = countBy((sample.survivors ?? []).filter((m) => inRange(m, where.file)).map(identityHash));
  const f: Finding[] = [];
  for (const [k, n] of countBy((sample.killedKeys ?? []).map(baseKey))) if ((detected.get(k) ?? 0) < n) f.push({ criterion: 'mutation', result: 'fail', why: `a re-run of ${label} detects a mutant the result does not list as detected` });
  for (const [k, n] of sampleSurvived) if ((survived.get(k) ?? 0) < n) f.push({ criterion: 'mutation', result: 'fail', why: `a re-run of ${label} has a surviving mutant the result does not list as surviving` });
  for (const [k, n] of survived) if ((sampleSurvived.get(k) ?? 0) < n) f.push({ criterion: 'mutation', result: 'fail', why: `the result lists a survivor in ${label} that a re-run does not find surviving` });
  if (sample.mutants > result.mutants) f.push({ criterion: 'mutation', result: 'fail', why: `a re-run of ${label} alone makes ${sample.mutants} mutants; the result claims ${result.mutants} in all` });
  return f;
}

/** A file this many lines long or shorter is re-run whole; a longer one is sampled in windows of SPOT_WINDOW lines. */
export const SPOT_WHOLE = 400;
export const SPOT_WINDOW = 40;

/**
 * The mutation criterion: the committed result was taken on these files and agrees with its own counts and with a
 * spot re-run; every survivor has an accepted ruling; the ratchet holds over the result's history; and, where a person
 * has set one, the score is at or above the floor.
 */
export function mutationFindings(roots: Roots, block: string, fingerprint: string, stated: CertRecord['mutation'] | null, mutated: readonly string[] = [], floorKey = `intent/blocks/${block}/index.ts`, equivalentBy: ReadonlyMap<string, ReadonlySet<string>> = new Map()): Finding[] {
  const f: Finding[] = [];
  const fail = (why: string) => f.push({ criterion: 'mutation', result: 'fail', why });
  const unknown = (why: string) => f.push({ criterion: 'mutation', result: 'unknown', why });
  const rel = `eval/mutation/${block}.json`;
  const rulingsRel = `eval/mutation/equivalent/${block}.json`;
  const path = join(roots.intent, rel);
  if (!existsSync(path)) return [{ criterion: 'mutation', result: 'unknown', why: 'no mutation result' }];
  const read = readJson<BlockResult>(path);
  if ('error' in read) return [{ criterion: 'mutation', result: 'unknown', why: read.error }];
  const result = read.value;
  if (typeof result !== 'object' || result === null || typeof result.mutants !== 'number' || typeof result.killed !== 'number' || typeof result.timeout !== 'number' || typeof result.score !== 'number' || !Array.isArray(result.survivors)) return [{ criterion: 'mutation', result: 'unknown', why: `${rel} is not a mutation result` }];
  const committed = uncommitted(roots, [rel]);
  if (committed) unknown(`${rel}: ${committed}`);
  if (result.fingerprint !== fingerprint) unknown('the mutation result is stale: it was taken on other files');
  if (stated) {
    if (stated.resultFile !== rel) fail(`the record cites ${stated.resultFile}, not ${rel}`);
    if (result.score !== stated.score) fail(`the record states a score of ${stated.score}; the result file says ${result.score}`);
    if (stated.fingerprint !== result.fingerprint) fail('the record cites a different mutation fingerprint from the result file');
  }

  let rulings: Ruling[] = [];
  let rulingsRead = true;
  if (existsSync(join(roots.intent, rulingsRel))) {
    const rr = readJson<{ rulings?: Ruling[] }>(join(roots.intent, rulingsRel));
    if ('error' in rr) {
      rulingsRead = false;
      unknown(rr.error);
    }
    else rulings = Array.isArray(rr.value?.rulings) ? rr.value.rulings : [];
    const c = uncommitted(roots, [rulingsRel]);
    if (c) unknown(`${rulingsRel}: ${c}`);
  }
  rulings.map((r) => rulingProblem(block, r)).forEach((why) => why && fail(`rulings: ${why}`));
  // A ruling is a claim; it counts only with the evidence a review needs: a counted, signed certification review over
  // this hash that judges the mutant equivalent, from a family other than the claimant's.
  const evidenced = (r: Ruling) => {
    const claimant = familyOfModel(r.by);
    return [...(equivalentBy.get(identityHash(r.mutant)) ?? [])].some((fam) => fam !== claimant);
  };
  const wellFormed = rulings.filter((r) => rulingProblem(block, r) === null);
  const accepted = wellFormed.filter(evidenced);
  const undetected = result.mutants - result.killed - result.timeout;
  const computed = result.mutants === 0 ? 100 : Math.round(((result.killed + result.timeout) / result.mutants) * 10000) / 100;
  if (result.score !== computed) fail(`the result states a score of ${result.score}; its counts give ${computed}`);
  if (result.survivors.length !== undetected) fail(`the result lists ${result.survivors.length} survivors for ${undetected} undetected mutants`);
  if ((result.killedKeys ?? []).length !== result.killed + result.timeout) fail(`the result lists ${(result.killedKeys ?? []).length} detected mutants for ${result.killed + result.timeout} counted`);
  const left = remaining(result, accepted);
  const awaiting = left.filter((m) => remaining({ ...result, survivors: [m] }, wellFormed).length === 0);
  if (left.length && !rulingsRead) unknown(`${left.length} surviving mutant(s) cannot be matched to rulings that cannot be read`);
  else if (left.length && awaiting.length === left.length) unknown(`${left.length} surviving mutant(s) are ruled equivalent, but no counted, signed certification review of another family judges them so (first at line ${left[0]!.line})`);
  else if (left.length) fail(`${left.length} surviving mutant(s) with no accepted ruling, first at line ${left[0]!.line}: ${left[0]!.mutator} ${JSON.stringify(left[0]!.original)} -> ${JSON.stringify(left[0]!.replacement)}`);

  f.push(...ratchetFindings(roots, rel, result));

  // A spot re-run over every file the runner mutates: a short file whole, a long one in windows chosen at check time,
  // so private helpers and module-level code are sampled as well as public functions.
  if (stated) {
    const root = realIntent(roots);
    const random = roots.random ?? Math.random;
    const only = mutated.length === 1 ? relative(root, mutated[0]!).split(sep).join('/') : '';
    for (const abs of mutated) {
      const file = relative(root, abs).split(sep).join('/');
      const n = existsSync(abs) ? readFileSync(abs, 'utf8').split('\n').length : 0;
      const windows: [number, number][] = n <= SPOT_WHOLE ? [[1, n]] : [...Array(SPOT_SAMPLE)].map(() => {
        const from = 1 + Math.floor(random() * Math.max(1, n - SPOT_WINDOW));
        return [from, Math.min(n, from + SPOT_WINDOW - 1)] as [number, number];
      });
      let ran = true;
      for (const [from, to] of windows) {
        const sample = roots.rerun ? roots.rerun(block, file, from, to) : null;
        if (!sample) {
          unknown(`no mutation runner to re-run ${file} (lines ${from}-${to})`);
          ran = false;
          break;
        }
        f.push(...spotFindings(result, sample, { file, from, to, only }));
      }
      if (!ran) break;
    }
    if (!mutated.length) unknown('the mutation runner mutates no file of this block, so nothing can be re-run');
  }

  const floor = mutationFloor(roots, floorKey);
  if (floor.problem) unknown(floor.problem);
  else if (floor.floor !== null && result.score < floor.floor) fail(`mutation score ${result.score} is under the floor of ${floor.floor}`);
  return f;
}

// ---------------------------------------------------------------------------------------------------------------
// Planted defects, re-applied and re-run

/** A copy of the block's closure in a temporary git repository, where plants are applied by git without touching the tree. */
function sandbox(roots: Roots, c: Closure): { box: string; intent: string; git: (args: readonly string[], input?: string) => ReturnType<typeof spawnSync> } {
  const root = realIntent(roots);
  const box = mkdtempSync(join(tmpdir(), 'zthr-certify-plant-'));
  const intent = join(box, 'intent');
  for (const rel of closurePaths(roots, c)) {
    mkdirSync(dirname(join(intent, rel)), { recursive: true });
    copyFileSync(join(root, rel), join(intent, rel));
  }
  const g = (args: readonly string[], input?: string) => spawnSync('git', ['-C', intent, '-c', 'user.name=gauge', '-c', 'user.email=gauge@invalid', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...(input !== undefined ? { input } : {}) });
  g(['init', '-q']);
  writeFileSync(join(intent, '.git', 'info', 'exclude'), 'node_modules\n');
  g(['add', '-A']);
  g(['commit', '-q', '-m', 'the block as committed']);
  if (existsSync(join(roots.intent, 'node_modules'))) symlinkSync(realpathSync(join(roots.intent, 'node_modules')), join(intent, 'node_modules'));
  return { box, intent, git: g };
}

/** Runs a block's tests the way the mutation runner does: node's runner for intent/blocks, vitest for a library package. */
const runTests = (intent: string, relDir: string, tests: readonly string[]) => {
  const { NODE_TEST_CONTEXT: _parent, ...env } = process.env;
  const [cmd, ...args] = relDir.startsWith('library/packages/') ? [join(intent, 'node_modules', '.bin', 'vitest'), 'run', '--config', LIBRARY_TESTS_CONFIG, relDir] : [process.execPath, '--test', ...tests];
  return spawnSync(cmd!, args, { cwd: intent, encoding: 'utf8', env, timeout: 5 * 60_000, maxBuffer: 64 * 1024 * 1024 });
};
/** Why a run did not complete (a timeout, a buffer overflow, a signal), or null when it ran to an exit code. */
const incomplete = (r: ReturnType<typeof spawnSync>): string | null =>
  r.error ? `${(r.error as NodeJS.ErrnoException).code ?? r.error.message}` : r.signal ? `killed by ${r.signal}` : typeof r.status !== 'number' ? 'no exit status' : null;

/**
 * Each plant is applied by git to a copy of the block and its tests are run: it is caught only when the tests ran to
 * completion on the real code and passed, then ran to completion on the planted code and failed. The patch must be one
 * git reads, apply cleanly, change one file (the named function's) without renaming, copying, creating, deleting or
 * changing the mode of any file, in one hunk whose changed lines all lie within the function's body, and still parse.
 * A run that does not complete is unknown, never caught.
 */
export function plantFindings(roots: Roots, dir: string, c: Closure, rec: CertRecord, fns: readonly PublicFunction[], excluded: ReadonlySet<string>): Finding[] {
  const f: Finding[] = [];
  const fail = (why: string) => f.push({ criterion: 'plants', result: 'fail', why });
  const unknown = (why: string) => f.push({ criterion: 'plants', result: 'unknown', why });
  const root = realIntent(roots);
  const relDir = relative(root, dir).split(sep).join('/');
  const tests = walk(dir)
    .filter((p) => /\.test\.[mc]?[tj]s$/.test(p))
    .map((p) => relative(root, p).split(sep).join('/'));
  const caught = new Set<string>();
  if (!tests.length) unknown('the block has no tests to catch a planted defect');
  else if (rec.plants.length) {
    const sb = sandbox(roots, c);
    const out = (r: ReturnType<typeof spawnSync>) => `${String(r.stdout ?? '')}${String(r.stderr ?? '')}`.trim();
    try {
      const clean = runTests(sb.intent, relDir, tests);
      const cleanStop = incomplete(clean);
      if (cleanStop) unknown(`the block's tests did not complete on the real code (${cleanStop})`);
      else if (clean.status !== 0) unknown(`the block's tests do not pass on the real code: ${out(clean).split('\n').slice(-2).join(' / ')}`);
      else {
        for (const p of rec.plants) {
          const fn = fns.find((x) => x.name === p.function);
          const label = `the plant in ${p.function}`;
          if (!fn) {
            fail(`a plant names ${p.function}, which is not a public function`);
            continue;
          }
          const fnRel = relative(root, fn.file).split(sep).join('/');
          try {
            // git reads the patch: what it changes, and whether it renames, copies, creates, deletes or re-modes a file.
            const numstat = sb.git(['apply', '--numstat', '--unidiff-zero', '-'], p.patch);
            if (numstat.status !== 0 || !String(numstat.stdout).trim()) {
              fail(`${label} has no patch that changes anything`);
              continue;
            }
            const summary = String(sb.git(['apply', '--summary', '--unidiff-zero', '-'], p.patch).stdout).trim();
            if (summary) {
              fail(`${label} renames, copies, creates, deletes or changes the mode of a file: ${summary.split('\n')[0]!.trim()}`);
              continue;
            }
            const check = sb.git(['apply', '--check', '--unidiff-zero', '--whitespace=nowarn', '-'], p.patch);
            if (check.status !== 0) {
              fail(`${label} does not apply: ${String(check.stderr).trim().split('\n')[0]}`);
              continue;
            }
            sb.git(['apply', '--unidiff-zero', '--whitespace=nowarn', '-'], p.patch);
            const changed = String(sb.git(['diff', '--name-status', '-M', '-C', 'HEAD']).stdout).split('\n').filter(Boolean).map((l) => l.split('\t'));
            const notCode = changed.filter(([, ...paths]) => paths.some((x) => !x.startsWith(`${relDir}/`) || /\.test\.[mc]?[tj]s$/.test(x)));
            if (notCode.length) {
              fail(`${label} changes files that are not the block's code: ${notCode.map((x) => x.slice(1).join(' -> ')).join(', ')}`);
              continue;
            }
            if (changed.length !== 1 || changed[0]![0] !== 'M' || changed[0]![1] !== fnRel) {
              fail(`${label} does not change ${p.function} alone: it changes ${changed.map((x) => `${x[0]} ${x.slice(1).join(' -> ')}`).join(', ') || 'nothing'}`);
              continue;
            }
            // git's own hunks of what changed: one, and every changed line inside the function's body.
            const hunks = [...String(sb.git(['diff', '-U0', 'HEAD', '--', fnRel]).stdout).matchAll(/^@@ -(\d+)(?:,(\d+))? \+\d+(?:,\d+)? @@/gm)].map((m) => ({ from: Number(m[1]), count: m[2] === undefined ? 1 : Number(m[2]) }));
            const inBody = (h: { from: number; count: number }) => (h.count === 0 ? h.from >= fn.bodyFrom && h.from < fn.bodyTo : h.from >= fn.bodyFrom && h.from + h.count - 1 <= fn.bodyTo);
            if (hunks.length !== 1 || !inBody(hunks[0]!)) {
              fail(`${label} does not change ${p.function} alone: ${hunks.length === 1 ? `it changes lines ${hunks[0]!.from}${hunks[0]!.count > 1 ? `-${hunks[0]!.from + hunks[0]!.count - 1}` : ''}` : `it has ${hunks.length} hunks`}, and its body is ${fnRel}:${fn.bodyFrom}-${fn.bodyTo}`);
              continue;
            }
            const parsed = ts.transpileModule(readFileSync(join(sb.intent, fnRel), 'utf8'), { reportDiagnostics: true, fileName: fnRel, compilerOptions: { target: ts.ScriptTarget.ES2022 } });
            if ((parsed.diagnostics ?? []).length) {
              fail(`${label} does not parse once applied (${fnRel}): a broken file proves nothing`);
              continue;
            }
            const run = runTests(sb.intent, relDir, tests);
            const stop = incomplete(run);
            if (stop) unknown(`${label}: the run with it did not complete (${stop}), so whether it was caught is not known`);
            else if (run.status === 0) fail(`${label} was not caught: the tests pass with it (${p.defect})`);
            else if (p.caught !== true) fail(`${label} was caught, but the record says ${String(p.caught)}`);
            else if (!excluded.has(sameRun(p.designedBy.runId))) caught.add(p.function);
          } finally {
            sb.git(['checkout', '-q', '--', '.']);
            sb.git(['clean', '-fdq']);
          }
        }
      }
    } finally {
      rmSync(sb.box, { recursive: true, force: true });
    }
  }
  for (const p of rec.plants) if (excluded.has(sameRun(p.designedBy.runId))) fail(`the plant in ${p.function} was designed by an author's run (${p.designedBy.runId})`);
  for (const fn of fns) if (!caught.has(fn.name)) unknown(`no caught planted defect, designed by a non-author, for ${fn.name}`);
  return f;
}

// ---------------------------------------------------------------------------------------------------------------
// Reviews, from the keyed ledger

/** The change id a certification review of one block is recorded under. */
export const certChange = (block: string, home: string) => `cert:${block}@${home}`;
/** The API tool that records a certification review over a block's record hash. */
export const CERT_REVIEW_TOOL = 'cert_review_submit';

/**
 * The certifier-review keys: control/people.json "reviewers" under the role "cert-review", read at the trusted base
 * (never from the tree under check, which a change could alter). A key under any other role does not count.
 */
export function certReviewKeys(roots: Roots): { keys: PublicKey[]; base: string } | { why: string } {
  const base = trustedBase(roots);
  if ('why' in base) return base;
  const r = git(roots, 'show', `${base.sha}:control/people.json`);
  if (r.status !== 0) return { why: `control/people.json cannot be read at the base ${base.sha.slice(0, 12)}: ${r.stderr.trim().split('\n')[0]}` };
  let lines: unknown;
  try {
    lines = (JSON.parse(r.stdout) as { reviewers?: Record<string, unknown> }).reviewers?.[CERT_ROLE];
  } catch (e) {
    return { why: `control/people.json at the base is not JSON: ${(e as Error).message}` };
  }
  const keys = (Array.isArray(lines) ? lines : []).filter((x): x is string => typeof x === 'string').map(parseKey).filter((k): k is PublicKey => k !== null);
  return keys.length ? { keys, base: base.sha } : { why: `no ${CERT_ROLE} key is registered in control/people.json at the base` };
}

/**
 * The trusted base: a commit on the protected branch, in HEAD's history. By default the merge-base of HEAD with the
 * protected branch; a base passed in (by a workflow that runs the base's own gauge) must be on that branch and an
 * ancestor of HEAD, so neither HEAD nor anything the change adds can be the trust root.
 */
export function trustedBase(roots: Roots): { sha: string } | { why: string } {
  const ref = roots.trustedRef ?? TRUSTED_REF;
  const main = git(roots, 'rev-parse', '--verify', '-q', `${ref}^{commit}`);
  if (main.status !== 0) return { why: `the protected branch ${ref} is not fetched, so there is no trusted base` };
  const head = git(roots, 'rev-parse', '--verify', 'HEAD^{commit}');
  if (head.status !== 0) return { why: 'there is no HEAD to find a trusted base for' };
  let sha: string;
  if (roots.base) {
    const b = git(roots, 'rev-parse', '--verify', '-q', `${roots.base}^{commit}`);
    if (b.status !== 0) return { why: `the base ${roots.base} given is not a commit` };
    sha = b.stdout.trim();
    if (git(roots, 'merge-base', '--is-ancestor', sha, main.stdout.trim()).status !== 0) return { why: `the base ${sha.slice(0, 12)} given is not on ${ref}` };
    if (git(roots, 'merge-base', '--is-ancestor', sha, head.stdout.trim()).status !== 0) return { why: `the base ${sha.slice(0, 12)} given is not in HEAD's history` };
  } else {
    const mb = git(roots, 'merge-base', 'HEAD', main.stdout.trim());
    if (mb.status !== 0) return { why: `HEAD shares no history with ${ref}` };
    sha = mb.stdout.trim();
  }
  return { sha };
}

/** Who wrote a block, from git and the admission records: the families and identities that may not review it. */
export interface Authorship {
  readonly families: ReadonlySet<string>;
  readonly ids: ReadonlySet<string>;
}

/**
 * The authors of a block, from provenance rather than from the record: every commit that touched its files, with the
 * families its author and Co-Authored-By trailers name and the session its Claude-Session trailer names, and every
 * admission record (agents/changes) for those commits, with the session the API recorded as the author.
 */
export function authorship(roots: Roots, paths: readonly string[], ledgerDir: string | null): Authorship | { why: string } {
  const families = new Set<string>();
  const ids = new Set<string>();
  const r = git(roots, 'log', '--format=%H%x1f%an%x1f%ae%x1f%(trailers:key=Co-Authored-By,valueonly,separator=%x1e)%x1f%(trailers:key=Claude-Session,valueonly,separator=%x1e)%x1d', '--', ...paths);
  if (r.status !== 0) return { why: `the history of the block's files cannot be read: ${r.stderr.trim().split('\n')[0]}` };
  const commits = new Set<string>();
  for (const rec of r.stdout.split('\x1d').map((x) => x.trim()).filter(Boolean)) {
    const [sha, name, email, coauthors, sessions] = rec.split('\x1f');
    commits.add(sha!);
    for (const who of [name, email, ...(coauthors ?? '').split('\x1e')].map((x) => (x ?? '').trim()).filter(Boolean)) {
      const fam = familyOfModel(who);
      if (fam) families.add(fam);
      ids.add(sameRun(who));
    }
    for (const sess of (sessions ?? '').split('\x1e').map((x) => x.trim()).filter(Boolean)) ids.add(sameRun(sess));
  }
  if (ledgerDir && existsSync(join(ledgerDir, 'agents', 'changes'))) {
    for (const f of readdirSync(join(ledgerDir, 'agents', 'changes')).filter((x) => x.endsWith('.json'))) {
      const ch = readJson<{ commit?: string; author?: { family?: string; agent?: string } }>(join(ledgerDir, 'agents', 'changes', f));
      if ('error' in ch) return { why: ch.error };
      if (!ch.value.commit || !commits.has(ch.value.commit)) continue;
      if (ch.value.author?.family) families.add(ch.value.author.family);
      if (ch.value.author?.agent) ids.add(sameRun(ch.value.author.agent));
    }
  }
  return { families, ids };
}

/** The bytes a signature carries, so the same signature wrapped another way is still the same. */
const signatureBytes = (armored: string): string | null => {
  try {
    return unarmor(armored).signature.toString('base64');
  } catch {
    return null;
  }
};
const signerOf = (armored: string): string | null => {
  try {
    return unarmor(armored).key?.fingerprint ?? null;
  } catch {
    return null;
  }
};

export interface ReviewEvidenceRead {
  findings: Finding[];
  families: string[];
  paths: string[];
  /** For each surviving mutant's identity hash: the families of counted reviews, over this hash, that judge it equivalent. */
  equivalent: Map<string, Set<string>>;
}

/**
 * The reviews a record cites, as the ledger recorded them. Only a review the API signed with the certifier-review key
 * counts, verified against the keys at the trusted base. Every version of the ledger in git is read, so a review that
 * was committed and later dropped still stands; each key's reviews form a chain, so a gap leaves what follows it
 * unknown; a review counts only in the ledger and repository it was issued into, over this block's hash, from a model
 * call whose response reviewed no other block, by a reviewer who neither wrote nor certified the block and is not of
 * an author's family. A blocking review over this hash, in any version, fails the block.
 */
export function reviewFindings(roots: Roots, rec: CertRecord, hash: string, excluded: ReadonlySet<string>, authors: Authorship): ReviewEvidenceRead {
  const f: Finding[] = [];
  const fail = (why: string) => f.push({ criterion: 'reviewers', result: 'fail', why });
  const unknown = (why: string) => f.push({ criterion: 'reviewers', result: 'unknown', why });
  const none = (x: Finding): ReviewEvidenceRead => ({ findings: [x], families: [], paths: [], equivalent: new Map() });
  const root = realIntent(roots);
  const asked = resolve(roots.intent, rec.reviews.ledger);
  if (!existsSync(join(asked, 'agents'))) return none({ criterion: 'reviewers', result: 'unknown', why: `no ledger at ${rec.reviews.ledger}` });
  const ws = realpathSync(asked);
  if (!inside(root, ws)) return none({ criterion: 'reviewers', result: 'fail', why: `the ledger ${rec.reviews.ledger} is outside the intent folder` });
  const ledgerRel = relative(root, ws).split(sep).join('/');
  if (ledgerRel !== rec.reviews.ledger.replace(/\/+$/, '')) return none({ criterion: 'reviewers', result: 'fail', why: `the ledger ${rec.reviews.ledger} is reached through a link to ${ledgerRel}` });
  const l: Ledger = { dir: join(ws, 'agents'), now: () => '', ...(roots.ledgerKey ? { key: roots.ledgerKey } : {}) };
  const reviewsRel = `${ledgerRel}/agents/reviews.jsonl`;
  const paths = ['log.jsonl', 'reviews.jsonl'].map((x) => `${ledgerRel}/agents/${x}`).filter((p) => existsSync(join(root, p)));
  const change = certChange(rec.block, rec.home);
  if (rec.reviews.change !== change) fail(`the record cites reviews under ${JSON.stringify(rec.reviews.change)}; certification reviews of this block are recorded under ${JSON.stringify(change)}`);

  const parse = (text: string, where: string): ReviewRecord[] | null => {
    try {
      return text.split('\n').filter(Boolean).map((x) => JSON.parse(x) as ReviewRecord);
    } catch (e) {
      unknown(`${where} cannot be read: ${(e as Error).message}`);
      return null;
    }
  };
  const current = existsSync(join(l.dir, 'reviews.jsonl')) ? parse(readFileSync(join(l.dir, 'reviews.jsonl'), 'utf8'), reviewsRel) : [];
  if (!current) return { findings: f, families: [], paths, equivalent: new Map() };
  const history: ReviewRecord[] = [];
  const log = git(roots, 'log', '--format=%H', '--diff-filter=ACMRT', '--', reviewsRel);
  if (log.status !== 0) unknown(`the history of ${reviewsRel} cannot be read: ${log.stderr.trim().split('\n')[0]}`);
  else if (git(roots, 'rev-parse', '--is-shallow-repository').stdout.trim() === 'true') unknown(`the clone is shallow, so the history of ${reviewsRel} is incomplete`);
  else
    for (const c of log.stdout.split('\n').filter(Boolean)) {
      const text = gitShow(roots, c, reviewsRel);
      const rows = text === null ? (unknown(`${reviewsRel} at ${c.slice(0, 12)} cannot be read`), null) : parse(text, `${reviewsRel} at ${c.slice(0, 12)}`);
      if (rows) history.push(...rows);
    }

  // The ledger's HMAC chain, where its key is at hand, is checked as well; it never makes a review count on its own.
  if (roots.ledgerKey) {
    const v = verifyLog(l);
    if (!v.ok) fail(`the ledger does not verify at entry ${v.at}: ${v.why}`);
    const submitted = countBy(readLines<LogEntry>(l, 'log.jsonl').filter((e) => e.tool === CERT_REVIEW_TOOL && e.outcome === 'ok').map((e) => sameRun(e.session.agent)));
    const recorded = countBy(current.filter((r) => r.evidence?.subject === 'block').map((r) => sameRun(r.by.agent)));
    for (const [agent, n] of recorded) if ((submitted.get(agent) ?? 0) < n) fail(`the ledger holds ${n} certification review(s) by ${agent} but the keyed log records ${submitted.get(agent) ?? 0} ${CERT_REVIEW_TOOL} call(s)`);
  }

  const keys = certReviewKeys(roots);
  if ('why' in keys) unknown(keys.why);
  const repo = repoId(roots.intent);
  // Every signed entry ever committed or present, once each by its signature's bytes; each verified at most once.
  const verified = new Map<string, ReviewRecord>();
  const seen = new Set<string>();
  for (const r of current) {
    if (r.change !== change || r.evidence?.subject !== 'block') continue;
    if (!r.signature) unknown(`${r.by.agent}'s review carries no certifier-review signature: an entry with only the ledger's HMAC never counts`);
    else {
      const bytes = signatureBytes(r.signature);
      if (bytes && seen.has(bytes)) fail(`${r.by.agent}'s review is a replay: its signature is already in the ledger`);
      if (bytes) seen.add(bytes);
    }
  }
  for (const r of [...current, ...history]) {
    if (!r.signature || 'why' in keys) continue;
    const bytes = signatureBytes(r.signature);
    if (!bytes || verified.has(bytes)) continue;
    const { signature, ...body } = r;
    const v = verifySsh(certReviewMessage(body), signature, CERT_NAMESPACE, keys.keys);
    if (v.ok) verified.set(bytes, r);
    else if (r.change === change) fail(`${r.by.agent}'s review does not verify against the certifier-review keys at the base: ${v.why}`);
  }
  const bound = (r: ReviewRecord) => r.chain?.ledger === ledgerRel && r.chain.repo === repo;
  const currentBytes = new Set(current.flatMap((r) => (r.signature ? [signatureBytes(r.signature)] : [])));

  // A blocking review over this hash stands in any version; a verified review of this block that was dropped fails it.
  for (const r of verified.values()) {
    if (r.change !== change || !bound(r)) continue;
    if (r.verdict === 'block' && r.evidence?.tree === hash) fail(`${r.by.agent} (${r.evidence?.model ?? r.by.family}) blocked the block: ${r.findings.map((x) => x.what).join('; ')}`);
    if (!currentBytes.has(signatureBytes(r.signature!))) fail(`${r.by.agent}'s review of this block was in the ledger and has been removed from it`);
  }
  // Each key's chain, in the order the ledger holds it: after the first gap or break, nothing of that key counts.
  const chained = new Set<string>();
  const lastOf = new Map<string, ReviewRecord | null>();
  for (const r of current) {
    const bytes = r.signature ? signatureBytes(r.signature) : null;
    if (!bytes || !verified.has(bytes) || !bound(r)) continue;
    const k = signerOf(r.signature!)!;
    const prev = lastOf.get(k);
    if (prev === null) continue;
    if (r.chain!.seq !== (prev?.chain?.seq ?? 0) + 1 || r.chain!.prev !== (prev ? reviewHash(prev) : 'genesis')) {
      lastOf.set(k, null);
      continue;
    }
    lastOf.set(k, r);
    chained.add(bytes);
  }
  // One model response reviews one block.
  const changesOf = new Map<string, Set<string>>();
  for (const r of verified.values()) if (r.evidence) changesOf.set(`${r.evidence.provider}:${r.evidence.response}`, (changesOf.get(`${r.evidence.provider}:${r.evidence.response}`) ?? new Set()).add(r.change));

  const reviews: ReviewRecord[] = [];
  for (const r of current) {
    if (r.change !== change || r.evidence?.subject !== 'block' || !r.signature) continue;
    const bytes = signatureBytes(r.signature);
    if (!bytes || !verified.has(bytes)) continue;
    if (!bound(r)) {
      unknown(`${r.by.agent}'s review was issued into ${r.chain?.ledger ?? 'no ledger'} of ${r.chain?.repo?.slice(0, 12) ?? 'no repository'}, not this ledger of this repository`);
      continue;
    }
    if (!chained.has(bytes)) {
      unknown(`${r.by.agent}'s review comes after a gap in its key's chain, so it does not count`);
      continue;
    }
    const resp = r.evidence ? `${r.evidence.provider}:${r.evidence.response}` : '';
    if ((changesOf.get(resp)?.size ?? 0) > 1) {
      fail(`${r.by.agent}'s model response ${r.evidence!.response} is recorded as the review of more than one block`);
      continue;
    }
    reviews.push(r);
  }

  const families = new Set<string>();
  const responses = new Set<string>();
  const dispatched = new Set<string>();
  const equivalent = new Map<string, Set<string>>();
  for (const d of rec.reviewers) {
    const id = sameRun(d.runId);
    if (dispatched.has(id)) {
      fail(`${JSON.stringify(d.runId)} is listed as a reviewer more than once`);
      continue;
    }
    dispatched.add(id);
    if (excluded.has(id)) {
      fail(`${JSON.stringify(d.runId)} reviewed the block and also wrote or certified it`);
      continue;
    }
    const latest = reviews.filter((r) => sameRun(r.by.agent) === id).at(-1);
    if (!latest) {
      unknown(`${d.runId} was dispatched and has no review in the ledger`);
      continue;
    }
    if (latest.verdict !== 'pass') continue;
    const why = uncounted(latest, hash, '');
    if (why) {
      unknown(`${d.runId}: not counted: ${why}`);
      continue;
    }
    const e = latest.evidence!;
    if (e.model !== d.model) fail(`${d.runId} was dispatched as ${d.model}, but its review came from ${e.model}`);
    const fam = familyOfModel(e.model)!;
    if (authors.families.has(fam)) {
      unknown(`${d.runId}: not counted: ${e.model} is of the ${fam} family, which wrote the block`);
      continue;
    }
    const call = `${e.provider}:${e.response}`;
    if (responses.has(call)) {
      fail(`${d.runId}: response ${e.response} from ${e.provider} is already counted for another reviewer`);
      continue;
    }
    responses.add(call);
    families.add(fam);
    for (const k of latest.equivalent ?? []) equivalent.set(k, (equivalent.get(k) ?? new Set()).add(fam));
  }
  return { findings: f, families: [...families].sort(), paths, equivalent };
}

// ---------------------------------------------------------------------------------------------------------------
// Deriving a state

export interface Judged {
  readonly block: string;
  readonly derived: State;
  readonly claimed: State | null;
  readonly findings: readonly Finding[];
  readonly families: readonly string[];
  readonly stale: boolean;
}

let validator: { path: string; v: Validator } | null = null;
export function schemaValidator(roots: Roots): Validator {
  const path = join(roots.intent, 'certification', 'record.schema.json');
  if (!validator || validator.path !== path) validator = { path, v: compile(JSON.parse(readFileSync(path, 'utf8'))) };
  return validator.v;
}

/** Derive one block's state from its files, its catalogue entry, its history, the ledger and its record. */
export function judge(roots: Roots, entry: CatalogueBlock, dir: string, rec: CertRecord): Judged {
  const f: Finding[] = [];
  const fail = (criterion: Finding['criterion'], why: string) => f.push({ criterion, result: 'fail', why });
  const unknown = (criterion: Finding['criterion'], why: string) => f.push({ criterion, result: 'unknown', why });
  const authors = new Set(rec.authors.map((a) => sameRun(a.runId)));
  const certifiers = new Set([rec.certifier.runId, ...CRITERIA.flatMap((c) => (rec.criteria[c].checkedBy ? [rec.criteria[c].checkedBy!.runId] : [])), ...rec.plants.map((p) => p.designedBy.runId)].map(sameRun));
  const excluded = new Set([...authors, ...certifiers]);
  if (authors.has(sameRun(rec.certifier.runId))) fail('hash', `the certifier ${JSON.stringify(rec.certifier.runId)} is also an author`);

  // The files: the closure as it is, committed, and as the record's commit holds it.
  const c = closure(roots, dir);
  c.escapes.forEach((x) => fail('noHandRolling', `imports something outside the intent folder: ${x}`));
  c.uncovered.forEach((x) => unknown('hash', `the hash cannot cover ${x}`));
  c.sensing.forEach((x) => fail('testsProven', `a test does what the capability rule refuses: ${x}`));
  const hash = closureHash(roots, dir, c);
  const stale = rec.hash.value !== hash;
  if (stale) unknown('hash', `the record was made on files hashing ${rec.hash.value.slice(0, 12)}; the block and what it rests on now hash ${hash.slice(0, 12)}`);
  const paths = closurePaths(roots, c);
  const dirty = uncommitted(roots, paths);
  if (dirty) unknown('commit', `the block's files are ${dirty}`);
  f.push(...commitFindings(roots, rec.commit, paths));

  // The authors, from git and the admission records, join the authors the record names.
  const ledgerAt = resolve(roots.intent, rec.reviews.ledger);
  const prov = authorship(roots, paths, existsSync(ledgerAt) ? ledgerAt : null);
  const written: Authorship = 'why' in prov ? { families: new Set(), ids: new Set() } : prov;
  if ('why' in prov) unknown('reviewers', `who wrote the block cannot be read: ${prov.why}`);
  for (const id of written.ids) excluded.add(id);

  for (const name of CRITERIA) {
    const r = rec.criteria[name];
    if (r.result === 'fail') fail(name, `${name} recorded as failed${r.reason ? `: ${r.reason}` : ''}`);
    else if (r.result === 'unknown') unknown(name, `${name} has no result`);
    else if (r.result === 'not-applicable' && !MAY_NOT_APPLY.includes(name)) fail(name, `${name} cannot be not-applicable`);
    if (r.checkedBy && authors.has(sameRun(r.checkedBy.runId)) && r.result !== 'unknown') fail(name, `${name} was checked by an author's run (${r.checkedBy.runId})`);
  }

  // The public surface, as the checker reads it.
  const module = moduleOf(roots, entry);
  const s = surface(roots, module);
  s.unresolved.forEach((x) => unknown('surface', `the checker cannot follow ${x}`));
  const listed = entry.contract?.exports?.map((e) => e.name);
  if (!listed) unknown('contract', 'the catalogue entry has no contract');
  else {
    const missing = s.exports.filter((n) => !listed.includes(n));
    const extra = listed.filter((n) => !s.exports.includes(n));
    if (missing.length || extra.length) fail('contract', `contract and code differ: not in the contract [${missing.join(', ')}], not in the code [${extra.join(', ')}]`);
  }

  // Dependencies and licences, from the tree.
  const deps = dependencies(roots, dir, entry);
  if (deps.undeclared.length) fail('noHandRolling', `imports blocks not in requires: ${deps.undeclared.join(', ')}`);
  if (deps.outside.length) fail('noHandRolling', `imports code outside the block library: ${deps.outside.join(', ')}`);
  if (deps.unpinned.length) fail('licence', `third-party packages not pinned in package-lock.json: ${deps.unpinned.join(', ')}`);
  const lic = disallowedLicences(dir);
  if (lic.length) fail('licence', `licences not on the allowed list: ${lic.join(', ')}`);

  let id: string | null = null;
  try {
    id = mutationIdOf(relative(realIntent(roots), dir).split(sep).join('/'));
  } catch (e) {
    unknown('mutation', `${(e as Error).message}, so it has no mutation result`);
  }
  const rv = reviewFindings(roots, rec, hash, excluded, written);
  if (id) {
    const mutated = mutationHome(id, realIntent(roots)).mutate.map((r) => join(realIntent(roots), r));
    f.push(...mutationFindings(roots, id, blockHash(dir), rec.mutation, mutated, `intent/${relative(realIntent(roots), module).split(sep).join('/')}`, rv.equivalent));
  }
  const writers = new Set([...authors, ...written.ids]);
  f.push(...plantFindings(roots, dir, c, rec, s.functions, writers));
  for (const p of rec.plants) if (!writers.has(sameRun(p.designedBy.runId)) && sameRun(p.designedBy.runId) !== sameRun(rec.certifier.runId)) unknown('plants', `the plant in ${p.function} was designed by ${p.designedBy.runId}, who is not the record's certifier`);
  f.push(...rv.findings);
  const ledgerDirty = uncommitted(roots, rv.paths);
  if (ledgerDirty) unknown('reviewers', `the ledger is ${ledgerDirty}`);

  const families = rv.families;
  const derived: State = f.some((x) => x.result === 'fail') ? 'failed' : f.length ? 'unknown' : families.length >= 2 ? 'certified' : families.length === 1 ? 'single-family' : 'unknown';
  if (derived === 'unknown' && !f.length) f.push({ criterion: 'reviewers', result: 'unknown', why: 'no passing reviewer' });
  return { block: rec.block, derived, claimed: rec.state, findings: f, families, stale };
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
  const r = readJson<{ blocks?: CatalogueBlock[] }>(join(roots.intent, 'catalog', 'catalog.json'));
  if ('error' in r) throw new Error(r.error);
  if (!Array.isArray(r.value?.blocks)) throw new Error('catalog/catalog.json has no blocks list');
  return r.value.blocks;
}
/** The catalogue, or nothing when it cannot be read: for helpers that only look other blocks up. */
const safeCatalogue = (roots: Roots): CatalogueBlock[] => {
  try {
    return catalogue(roots);
  } catch {
    return [];
  }
};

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
    const r = readJson<Record<string, { name: string; studentAdvocate?: { coverage?: string; from?: string } }[]>>(p);
    if ('error' in r) throw new Error(r.error);
    for (const k of keys) {
      for (const e of r.value[k] ?? []) {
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
const emptyCounts = () => Object.fromEntries(STATES.map((s) => [s, 0])) as Record<State, number>;

export function check(roots: Roots = defaultRoots()): Report {
  const refusals: string[] = [];
  let cat: CatalogueBlock[];
  let gaps: Gaps;
  try {
    cat = catalogue(roots);
    gaps = computeGaps(roots);
  } catch (e) {
    return { ok: false, counts: emptyCounts(), blocks: [], partsWithoutBlock: [], refusals: [`the catalogue cannot be read, so nothing can be judged: ${(e as Error).message}`] };
  }
  const v = schemaValidator(roots);
  // Records are matched to catalogue entries by block name and home, so two entries of one name stay apart.
  const recDir = join(roots.intent, 'certification', 'records');
  const records = new Map<string, { file: string; rec: CertRecord | null }>();
  if (existsSync(recDir)) {
    for (const file of readdirSync(recDir).filter((n) => n.endsWith('.json')).sort()) {
      const read = readJson<unknown>(join(recDir, file));
      if ('error' in read) {
        refusals.push(`${file}: not JSON (${read.error})`);
        continue;
      }
      const raw = read.value;
      const r = (raw ?? {}) as { block?: unknown; home?: unknown };
      const name = typeof r.block === 'string' ? r.block : file.slice(0, -'.json'.length);
      const key = recordKey(name, r.home);
      if (records.has(key)) refusals.push(`${name}: more than one record for ${key} (${records.get(key)!.file}, ${file})`);
      const valid = v.validate(raw);
      if (!valid.valid) refusals.push(`${name}: the record is not valid: ${problemsOf(valid.problems)}`);
      records.set(key, { file, rec: valid.valid ? (raw as CertRecord) : null });
    }
  }
  const counts = emptyCounts();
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
    let j: Judged;
    try {
      j = judge(roots, entry, dir, found.rec);
    } catch (e) {
      j = { block: entry.name, derived: 'unknown', claimed: found.rec.state, findings: [{ criterion: 'hash', result: 'unknown', why: `the evidence cannot be read: ${(e as Error).message}` }], families: [], stale: false };
    }
    if (j.claimed !== j.derived) refusals.push(`${entry.name}: the record says ${j.claimed}; the evidence shows ${j.derived}: ${j.findings.map((x) => `${x.result} ${x.why}`).join('; ') || `families ${j.families.join(', ')}`}`);
    counts[j.derived]++;
    blocks.push({ name: entry.name, home, state: j.derived, stale: j.stale, findings: j.findings });
  }
  for (const [key, { file }] of records) if (!matched.has(key)) refusals.push(`${key.split('@')[0]}: a record for a block with no code in the catalogue (${file}, home ${key.split('@').slice(1).join('@')})`);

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

export function certifyCli(args: readonly string[], given: Roots = defaultRoots()): number {
  const [sub, ...rest] = args;
  const flag = (name: string) => (rest.includes(name) ? rest[rest.indexOf(name) + 1] : undefined);
  // A base-owned workflow runs this gauge, from the base, against the head's tree (--intent) and passes the base it
  // checked out (--base); the gauge still requires that base to lie on the protected branch and in HEAD's history.
  const intentFlag = flag('--intent');
  const roots: Roots = { ...given, ...(intentFlag ? { intent: resolve(intentFlag), control: resolve(intentFlag, '..', 'control') } : {}), ...(flag('--base') ? { base: flag('--base')! } : {}), ...(flag('--trusted-ref') ? { trustedRef: flag('--trusted-ref')! } : {}) };
  if (sub === 'exports' && rest[0]) {
    const home = rest.includes('--home') ? rest[rest.indexOf('--home') + 1] : undefined;
    const entry = catalogue(roots).find((b) => b.name === rest[0] && codeDir(roots, b) && (home === undefined || b.home === home));
    if (!entry) {
      console.error(`${rest[0]}: no catalogue entry with code`);
      return 1;
    }
    const dir = codeDir(roots, entry)!;
    const module = moduleOf(roots, entry);
    const s = surface(roots, module);
    console.log(
      JSON.stringify(
        {
          block: entry.name,
          home: entry.home,
          hash: closureHash(roots, dir),
          fingerprint: blockHash(dir),
          exports: s.signatures,
          publicFunctions: s.functions.map((x) => ({ ...x, file: relative(realIntent(roots), x.file) })),
          unresolved: s.unresolved,
          dependencies: dependencies(roots, dir, entry),
          closure: closure(roots, dir),
          mutationId: mutationIdOf(relative(realIntent(roots), dir).split(sep).join('/')),
          mutation: mutationFindings(roots, mutationIdOf(relative(realIntent(roots), dir).split(sep).join('/')), blockHash(dir), null),
          floor: mutationFloor(roots, `intent/${relative(realIntent(roots), module).split(sep).join('/')}`),
        },
        (k, v) => (k === 'dirs' || k === 'files' ? (v as string[]).map((p) => relative(realIntent(roots), p)) : v),
        2,
      ),
    );
    return 0;
  }
  if (sub !== 'check') {
    console.error('usage: intent certify check [--json] [--parts] [--write-gaps] [--intent <dir>] [--base <sha>] [--trusted-ref <ref>] | intent certify exports <block> [--home <home>]');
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
