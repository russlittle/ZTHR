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
 *   intent certify check [--json] [--parts] [--write-gaps]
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
import { CERT_NAMESPACE, CERT_ROLE, certReviewMessage } from './agents/cert-signer.ts';
import { parseKey, verify as verifySsh, type PublicKey } from './governance/sshsig.ts';
import { identityHash, LIBRARY_TESTS_CONFIG, mutantKey, mutationHome, mutationIdOf, remaining, runStryker, STRYKER, type BlockResult, type Ruling } from '../../tools/mutation/lib.ts';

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
  /** The trusted base, a git revision, whose control/people.json holds the certifier-review keys. */
  readonly base?: string | null;
}
const HERE = dirname(fileURLToPath(import.meta.url));
/** The mutation loop's own runner, on blocks under intent/blocks and library packages; none when Stryker is not installed. */
export const strykerRerun: Rerun = (id, file, from, to) => (existsSync(STRYKER) ? runStryker(id, { mutate: `${file}:${from}-${to}` }) : null);
export const defaultRoots = (): Roots => ({ intent: resolve(HERE, '..'), control: resolve(HERE, '..', '..', 'control'), ledgerKey: ledgerKey(), rerun: strykerRerun, random: Math.random, base: process.env['ZTHR_BASE']?.trim() || null });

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
  const where = (d: ts.Declaration) => {
    const f = d.getSourceFile();
    return { file: f.fileName, from: f.getLineAndCharacterOfPosition(d.getStart(f)).line + 1, to: f.getLineAndCharacterOfPosition(d.getEnd()).line + 1 };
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

type Lock = { packages?: Record<string, { version?: string; integrity?: string }> };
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
  while (queue.length) {
    const file = queue.shift()!;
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
  // A library package's tests run under the vitest settings that resolve its @zthr/ imports: they are part of what it rests on.
  const config = join(root, LIBRARY_TESTS_CONFIG);
  if (inside(join(root, 'library', 'packages'), dir) && existsSync(config)) files.add(realpathSync(config));
  const lock = lockOf(roots);
  const pinnedAs = (p: string) => {
    const e = lock.packages?.[`node_modules/${p}`];
    return `${p}@${e?.version ?? 'unresolved'}#${e?.integrity ?? 'none'}`;
  };
  return { dirs, files: [...files].sort(), packages: [...packages].sort().map(pinnedAs), escapes: [...escapes].sort() };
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

const baseKey = (k: string) => k.split('#')[0]!;
const countBy = (keys: readonly string[]) => keys.reduce((m, k) => m.set(k, (m.get(k) ?? 0) + 1), new Map<string, number>());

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
export function spotFindings(result: BlockResult, sample: BlockResult, where: string): Finding[] {
  const detected = countBy((result.killedKeys ?? []).map(baseKey));
  const survived = countBy((result.survivors ?? []).map(identityHash));
  const f: Finding[] = [];
  for (const [k, n] of countBy((sample.killedKeys ?? []).map(baseKey))) if ((detected.get(k) ?? 0) < n) f.push({ criterion: 'mutation', result: 'fail', why: `a re-run of ${where} detects a mutant the result does not list as detected` });
  for (const [k, n] of countBy((sample.survivors ?? []).map(identityHash))) if ((survived.get(k) ?? 0) < n) f.push({ criterion: 'mutation', result: 'fail', why: `a re-run of ${where} has a surviving mutant the result does not list` });
  if (sample.mutants > result.mutants) f.push({ criterion: 'mutation', result: 'fail', why: `a re-run of ${where} alone makes ${sample.mutants} mutants; the result claims ${result.mutants} in all` });
  return f;
}

/**
 * The mutation criterion: the committed result was taken on these files and agrees with its own counts and with a
 * spot re-run; every survivor has an accepted ruling; the ratchet holds over the result's history; and, where a person
 * has set one, the score is at or above the floor.
 */
export function mutationFindings(roots: Roots, block: string, fingerprint: string, stated: CertRecord['mutation'] | null, fns: readonly PublicFunction[] = [], mutated: readonly string[] = [], floorKey = `intent/blocks/${block}/index.ts`): Finding[] {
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
  const accepted = rulings.filter((r) => rulingProblem(block, r) === null);
  const undetected = result.mutants - result.killed - result.timeout;
  const computed = result.mutants === 0 ? 100 : Math.round(((result.killed + result.timeout) / result.mutants) * 10000) / 100;
  if (result.score !== computed) fail(`the result states a score of ${result.score}; its counts give ${computed}`);
  if (result.survivors.length !== undetected) fail(`the result lists ${result.survivors.length} survivors for ${undetected} undetected mutants`);
  if ((result.killedKeys ?? []).length !== result.killed + result.timeout) fail(`the result lists ${(result.killedKeys ?? []).length} detected mutants for ${result.killed + result.timeout} counted`);
  const left = remaining(result, accepted);
  if (left.length && !rulingsRead) unknown(`${left.length} surviving mutant(s) cannot be matched to rulings that cannot be read`);
  else if (left.length) fail(`${left.length} surviving mutant(s) with no accepted ruling, first at line ${left[0]!.line}: ${left[0]!.mutator} ${JSON.stringify(left[0]!.original)} -> ${JSON.stringify(left[0]!.replacement)}`);

  f.push(...ratchetFindings(roots, rel, result));

  // A spot re-run: the runner, on a few public functions chosen at check time, must find what the result says.
  const root = realIntent(roots);
  const inModule = fns.filter((x) => mutated.includes(x.file));
  if (stated && fns.length && !inModule.length) unknown('no public function lies in the files the mutation runner mutates, so no sample can be re-run');
  if (stated && inModule.length) {
    const random = roots.random ?? Math.random;
    const pool = [...inModule];
    const picked: PublicFunction[] = [];
    while (pool.length && picked.length < SPOT_SAMPLE) picked.push(pool.splice(Math.floor(random() * pool.length), 1)[0]!);
    for (const p of picked) {
      const sample = roots.rerun ? roots.rerun(block, relative(root, p.file).split(sep).join('/'), p.from, p.to) : null;
      if (!sample) {
        unknown(`no mutation runner to re-run ${p.name} (lines ${p.from}-${p.to})`);
        break;
      }
      f.push(...spotFindings(result, sample, `${p.name} (lines ${p.from}-${p.to})`));
    }
  }

  const floor = mutationFloor(roots, floorKey);
  if (floor.problem) unknown(floor.problem);
  else if (floor.floor !== null && result.score < floor.floor) fail(`mutation score ${result.score} is under the floor of ${floor.floor}`);
  return f;
}

// ---------------------------------------------------------------------------------------------------------------
// Planted defects, re-applied and re-run

/** The files a unified diff changes, relative to where it applies, and whether it changes anything. */
function patchFiles(patch: string): { files: string[]; hunks: { file: string; from: number; count: number }[]; changes: number } {
  const files: string[] = [];
  const hunks: { file: string; from: number; count: number }[] = [];
  let changes = 0;
  let current = '';
  for (const line of patch.split('\n')) {
    const header = /^(?:---|\+\+\+) (?:[ab]\/)?(\S+)/.exec(line);
    if (header && header[1] !== '/dev/null') {
      current = header[1]!;
      if (!files.includes(current)) files.push(current);
      continue;
    }
    const h = /^@@ -(\d+)(?:,(\d+))? \+\d+(?:,\d+)? @@/.exec(line);
    if (h) hunks.push({ file: current, from: Number(h[1]), count: h[2] === undefined ? 1 : Number(h[2]) });
    else if (/^[+-]/.test(line) && !/^(?:---|\+\+\+)/.test(line)) changes++;
  }
  return { files, hunks, changes };
}

/** A copy of the block's closure in a temporary folder, where plants can be applied without touching the tree. */
function sandbox(roots: Roots, c: Closure): string {
  const root = realIntent(roots);
  const box = mkdtempSync(join(tmpdir(), 'zthr-certify-plant-'));
  const intent = join(box, 'intent');
  for (const rel of closurePaths(roots, c)) {
    mkdirSync(dirname(join(intent, rel)), { recursive: true });
    copyFileSync(join(root, rel), join(intent, rel));
  }
  if (existsSync(join(roots.intent, 'node_modules'))) symlinkSync(realpathSync(join(roots.intent, 'node_modules')), join(intent, 'node_modules'));
  return box;
}

/** Runs a block's tests the way the mutation runner does: node's runner for intent/blocks, vitest for a library package. */
const runTests = (intent: string, relDir: string, tests: readonly string[]) => {
  const { NODE_TEST_CONTEXT: _parent, ...env } = process.env;
  const [cmd, ...args] = relDir.startsWith('library/packages/') ? [join(intent, 'node_modules', '.bin', 'vitest'), 'run', '--config', LIBRARY_TESTS_CONFIG, relDir] : [process.execPath, '--test', ...tests];
  return spawnSync(cmd!, args, { cwd: intent, encoding: 'utf8', env, timeout: 5 * 60_000, maxBuffer: 64 * 1024 * 1024 });
};

/**
 * Each plant is applied to a copy of the block and its tests are run: it is caught only when the tests pass on the
 * real code and fail on the planted code. A patch must change the named function's own lines in the block's code,
 * leave the tests alone and still parse, so a patch that breaks the file, changes nothing or changes something else
 * proves nothing.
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
    const box = sandbox(roots, c);
    const intent = join(box, 'intent');
    try {
      const clean = runTests(intent, relDir, tests);
      if (clean.status !== 0) unknown(`the block's tests do not pass on the real code: ${`${clean.stdout}${clean.stderr}`.trim().split('\n').slice(-2).join(' / ')}`);
      else {
        for (const p of rec.plants) {
          const fn = fns.find((x) => x.name === p.function);
          const label = `the plant in ${p.function}`;
          if (!fn) {
            fail(`a plant names ${p.function}, which is not a public function`);
            continue;
          }
          const { files, hunks, changes } = patchFiles(p.patch);
          const fnRel = relative(root, fn.file).split(sep).join('/');
          if (!files.length || !hunks.length || !changes) {
            fail(`${label} has no patch that changes anything`);
            continue;
          }
          const bad = files.filter((x) => !x.startsWith(`${relDir}/`) || /\.test\.[mc]?[tj]s$/.test(x));
          if (bad.length) {
            fail(`${label} changes files that are not the block's code: ${bad.join(', ')}`);
            continue;
          }
          if (!hunks.some((h) => h.file === fnRel && h.from <= fn.to && h.from + Math.max(h.count, 1) - 1 >= fn.from)) {
            fail(`${label} does not change ${p.function} (${fnRel}:${fn.from}-${fn.to})`);
            continue;
          }
          const saved = new Map(files.map((x) => [x, readFileSync(join(intent, x))]));
          try {
            const applied = spawnSync('git', ['apply', '--unidiff-zero', '--whitespace=nowarn', '-'], { cwd: intent, input: p.patch, encoding: 'utf8' });
            if (applied.status !== 0) {
              fail(`${label} does not apply: ${applied.stderr.trim().split('\n')[0]}`);
              continue;
            }
            const broken = files.filter((x) => (ts.transpileModule(readFileSync(join(intent, x), 'utf8'), { reportDiagnostics: true, fileName: x, compilerOptions: { target: ts.ScriptTarget.ES2022 } }).diagnostics ?? []).length > 0);
            if (broken.length) {
              fail(`${label} does not parse once applied (${broken.join(', ')}): a broken file proves nothing`);
              continue;
            }
            const run = runTests(intent, relDir, tests);
            const wasCaught = run.status !== 0;
            if (!wasCaught) fail(`${label} was not caught: the tests pass with it (${p.defect})`);
            else if (p.caught !== true) fail(`${label} was caught, but the record says ${String(p.caught)}`);
            else if (!excluded.has(sameRun(p.designedBy.runId))) caught.add(p.function);
          } finally {
            for (const [x, bytes] of saved) writeFileSync(join(intent, x), bytes);
          }
        }
      }
    } finally {
      rmSync(box, { recursive: true, force: true });
    }
  }
  for (const p of rec.plants) if (excluded.has(sameRun(p.designedBy.runId))) fail(`the plant in ${p.function} was designed by an author's run (${p.designedBy.runId})`);
  for (const fn of fns) if (!caught.has(fn.name)) unknown(`no caught planted defect, designed by a non-author, for ${fn.name}`);
  return f;
}

// ---------------------------------------------------------------------------------------------------------------
// Reviews, from the keyed ledger

/**
 * The reviews a record cites, as the ledger recorded them. A review counts only when the ledger verifies with its
 * key, the review was submitted through the API (its call is in the keyed log), it carries the model call that made it
 * over this block's hash, its reviewer neither wrote nor certified the block, and its response is counted once. Each
 * family counts once, read from the model id. A dispatched reviewer with no review is unknown; a block always fails.
 */
/**
 * The certifier-review keys: control/people.json "reviewers" under the role "cert-review", read at the trusted base
 * (never from the tree under check, which a pull request could change). A key under any other role does not count.
 */
export function certReviewKeys(roots: Roots): { keys: PublicKey[] } | { why: string } {
  if (!roots.base) return { why: 'no trusted base is given (ZTHR_BASE), so no certifier-review key can be read' };
  const r = git(roots, 'show', `${roots.base}:control/people.json`);
  if (r.status !== 0) return { why: `control/people.json cannot be read at the base ${roots.base}: ${r.stderr.trim().split('\n')[0]}` };
  let lines: unknown;
  try {
    lines = (JSON.parse(r.stdout) as { reviewers?: Record<string, unknown> }).reviewers?.[CERT_ROLE];
  } catch (e) {
    return { why: `control/people.json at the base is not JSON: ${(e as Error).message}` };
  }
  const keys = (Array.isArray(lines) ? lines : []).filter((x): x is string => typeof x === 'string').map(parseKey).filter((k): k is PublicKey => k !== null);
  return keys.length ? { keys } : { why: `no ${CERT_ROLE} key is registered in control/people.json at the base` };
}

/** The change id a certification review of one block is recorded under. */
export const certChange = (block: string, home: string) => `cert:${block}@${home}`;
/** The API tool that records a certification review over a block's record hash. */
export const CERT_REVIEW_TOOL = 'cert_review_submit';

export function reviewFindings(roots: Roots, rec: CertRecord, hash: string, excluded: ReadonlySet<string>): { findings: Finding[]; families: string[]; paths: string[] } {
  const f: Finding[] = [];
  const fail = (why: string) => f.push({ criterion: 'reviewers', result: 'fail', why });
  const unknown = (why: string) => f.push({ criterion: 'reviewers', result: 'unknown', why });
  const root = realIntent(roots);
  const asked = resolve(roots.intent, rec.reviews.ledger);
  if (!existsSync(join(asked, 'agents'))) return { findings: [{ criterion: 'reviewers', result: 'unknown', why: `no ledger at ${rec.reviews.ledger}` }], families: [], paths: [] };
  const ws = realpathSync(asked);
  if (!inside(root, ws)) return { findings: [{ criterion: 'reviewers', result: 'fail', why: `the ledger ${rec.reviews.ledger} is outside the intent folder` }], families: [], paths: [] };
  const l: Ledger = { dir: join(ws, 'agents'), now: () => '', ...(roots.ledgerKey ? { key: roots.ledgerKey } : {}) };
  const paths = ['log.jsonl', 'reviews.jsonl'].map((x) => relative(root, join(l.dir, x)).split(sep).join('/')).filter((p) => existsSync(join(root, p)));
  let logLines: LogEntry[];
  let reviews: ReviewRecord[];
  try {
    logLines = readLines<LogEntry>(l, 'log.jsonl');
    // Only certification reviews count: made through cert_review_submit, over a block's record hash. A review of a
    // change's git tree, recorded by review_submit, never stands in for one.
    reviews = readLines<ReviewRecord>(l, 'reviews.jsonl').filter((r) => r.change === certChange(rec.block, rec.home) && r.evidence?.subject === 'block');
  } catch (e) {
    return { findings: [{ criterion: 'reviewers', result: 'unknown', why: `the ledger cannot be read: ${(e as Error).message}` }], families: [], paths };
  }
  // The ledger's HMAC chain, where its key is at hand, is checked as well; it never makes a review count on its own.
  if (roots.ledgerKey) {
    const v = verifyLog(l);
    if (!v.ok) fail(`the ledger does not verify at entry ${v.at}: ${v.why}`);
  }
  if (rec.reviews.change !== certChange(rec.block, rec.home)) fail(`the record cites reviews under ${JSON.stringify(rec.reviews.change)}; certification reviews of this block are recorded under ${JSON.stringify(certChange(rec.block, rec.home))}`);
  if (roots.ledgerKey) {
  const submitted = countBy(logLines.filter((e) => e.tool === CERT_REVIEW_TOOL && e.outcome === 'ok').map((e) => sameRun(e.session.agent)));
  const recorded = countBy(readLines<ReviewRecord>(l, 'reviews.jsonl').filter((r) => r.evidence?.subject === 'block').map((r) => sameRun(r.by.agent)));
  for (const [agent, n] of recorded) if ((submitted.get(agent) ?? 0) < n) fail(`the ledger holds ${n} certification review(s) by ${agent} but the keyed log records ${submitted.get(agent) ?? 0} ${CERT_REVIEW_TOOL} call(s)`);
  }

  // A review counts only with the certifier-review key's signature, by a key a person registered at the trusted base.
  const keys = certReviewKeys(roots);
  if ('why' in keys) unknown(keys.why);
  const signatures = new Set<string>();
  const signed: ReviewRecord[] = [];
  for (const r of reviews) {
    if (!r.signature) {
      unknown(`${r.by.agent}'s review carries no certifier-review signature: an entry with only the ledger's HMAC never counts`);
      continue;
    }
    if (signatures.has(r.signature)) {
      fail(`${r.by.agent}'s review is a replay: its signature is already in the ledger`);
      continue;
    }
    signatures.add(r.signature);
    if ('why' in keys) continue;
    const { signature, ...body } = r;
    const v = verifySsh(certReviewMessage(body), signature, CERT_NAMESPACE, keys.keys);
    if (!v.ok) {
      fail(`${r.by.agent}'s review does not verify against the certifier-review keys at the base: ${v.why}`);
      continue;
    }
    signed.push(r);
  }
  reviews = signed;
  for (const r of reviews) if (r.verdict === 'block') fail(`${r.by.agent} (${r.evidence?.model ?? r.by.family}) blocked the block: ${r.findings.map((x) => x.what).join('; ')}`);

  const families = new Set<string>();
  const responses = new Set<string>();
  const dispatched = new Set<string>();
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
    const call = `${e.provider}:${e.response}`;
    if (responses.has(call)) {
      fail(`${d.runId}: response ${e.response} from ${e.provider} is already counted for another reviewer`);
      continue;
    }
    responses.add(call);
    families.add(familyOfModel(e.model)!);
  }
  return { findings: f, families: [...families].sort(), paths };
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
  const hash = closureHash(roots, dir, c);
  const stale = rec.hash.value !== hash;
  if (stale) unknown('hash', `the record was made on files hashing ${rec.hash.value.slice(0, 12)}; the block and what it rests on now hash ${hash.slice(0, 12)}`);
  const paths = closurePaths(roots, c);
  const dirty = uncommitted(roots, paths);
  if (dirty) unknown('commit', `the block's files are ${dirty}`);
  f.push(...commitFindings(roots, rec.commit, paths));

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
  if (id) {
    const mutated = mutationHome(id, realIntent(roots)).mutate.map((r) => join(realIntent(roots), r));
    f.push(...mutationFindings(roots, id, blockHash(dir), rec.mutation, s.functions, mutated, `intent/${relative(realIntent(roots), module).split(sep).join('/')}`));
  }
  f.push(...plantFindings(roots, dir, c, rec, s.functions, authors));
  for (const p of rec.plants) if (!authors.has(sameRun(p.designedBy.runId)) && sameRun(p.designedBy.runId) !== sameRun(rec.certifier.runId)) unknown('plants', `the plant in ${p.function} was designed by ${p.designedBy.runId}, who is not the record's certifier`);
  const rv = reviewFindings(roots, rec, hash, excluded);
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
