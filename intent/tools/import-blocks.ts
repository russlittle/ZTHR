/**
 * Derives a manifest for every block in a block library from the block itself: its declared purpose and
 * mutation floor, what it exports, which other blocks it imports, and the "Use it for", "Not for" and
 * "Verified by" sections of its page. Anything the block does not declare is recorded as unknown, never guessed.
 *
 *   node tools/import-blocks.ts reference/student-advocate catalog
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { draft, leadComment } from './answers.ts';

/** Three-valued: a declared list, or unknown because the source says nothing. Unknown never counts as "none". */
export type Declared<T> = { known: true; value: T } | { known: false };

export interface Manifest {
  readonly name: string;
  readonly purpose: string;
  readonly provides: readonly string[];
  readonly requires: readonly string[];
  readonly externalRequires: readonly string[];
  readonly conflicts: Declared<string[]>;
  readonly companions: Declared<string[]>;
  readonly secrets: Declared<string[]>;
  readonly usedFor: string;
  readonly notFor: string;
  readonly verifiedBy: string;
  readonly mutationFloor: number | null;
  readonly tests: number;
  readonly source: { readonly path: string; readonly sha256: string };
}

const files = (dir: string): string[] =>
  existsSync(dir) ? readdirSync(dir, { recursive: true }).map(String).filter((f) => f.endsWith('.ts')).sort().map((f) => join(dir, f)) : [];

/** Names exported from a file: declarations and re-export lists. */
export function exportsOf(code: string): string[] {
  const out = new Set<string>();
  for (const m of code.matchAll(/^export\s+(?:declare\s+)?(?:async\s+)?(?:function\*?|const|let|class|interface|type|enum|abstract\s+class)\s+([A-Za-z_$][\w$]*)/gm)) out.add(m[1] ?? '');
  for (const m of code.matchAll(/^export\s+(?:type\s+)?\{([^}]*)\}/gm)) {
    for (const part of (m[1] ?? '').split(',')) {
      const name = part.trim().split(/\s+as\s+/).pop()?.replace(/^type\s+/, '').trim();
      if (name) out.add(name);
    }
  }
  out.delete('');
  return [...out].sort();
}

/** Package names imported by a file, split into blocks of this library and everything else. */
export function importsOf(code: string, scope: string): { blocks: string[]; external: string[] } {
  const blocks = new Set<string>();
  const external = new Set<string>();
  for (const m of code.matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)) {
    const spec = m[1] ?? '';
    if (spec.startsWith('.') || spec.startsWith('node:')) continue;
    if (spec.startsWith(`${scope}/`)) blocks.add(spec.slice(scope.length + 1).split('/')[0] ?? '');
    else external.add(spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : (spec.split('/')[0] ?? ''));
  }
  return { blocks: [...blocks].sort(), external: [...external].sort() };
}

/** The text of one "## Heading" section of a markdown page, up to the next heading of the same level. */
export function section(md: string, title: string): string {
  const lines = md.split('\n');
  const start = lines.findIndex((l) => l.trim().toLowerCase() === `## ${title}`.toLowerCase());
  if (start < 0) return '';
  const end = lines.findIndex((l, i) => i > start && /^##\s/.test(l));
  return lines
    .slice(start + 1, end < 0 ? undefined : end)
    .join('\n')
    .trim();
}

/** Names a file exports, following `export * from './x.ts'` into the files it names. */
export function reexported(file: string, seen = new Set<string>()): string[] {
  if (seen.has(file) || !existsSync(file)) return [];
  seen.add(file);
  const code = readFileSync(file, 'utf8');
  const out = new Set(exportsOf(code));
  for (const m of code.matchAll(/^export\s+\*\s+from\s+['"](\.[^'"]+)['"]/gm)) {
    const target = join(file, '..', (m[1] ?? '').replace(/\.js$/, '.ts'));
    for (const n of reexported(existsSync(target) ? target : `${target}.ts`, seen)) out.add(n);
  }
  return [...out].sort();
}

export function manifestOf(root: string, name: string, scope = '@zthr'): Manifest {
  const dir = join(root, 'packages', name);
  const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as {
    description?: string;
    zthr?: { purpose?: string; mutationFloor?: number; conflicts?: string[]; companions?: string[]; secrets?: string[] };
  };
  const src = files(join(dir, 'src'));
  const code = src.map((f) => readFileSync(f, 'utf8'));
  const entry = join(dir, 'src', 'index.ts');
  const provides = existsSync(entry) ? reexported(entry) : [];
  const requires = new Set<string>();
  const external = new Set<string>();
  for (const c of code) {
    const i = importsOf(c, scope);
    i.blocks.forEach((b) => b !== name && requires.add(b));
    i.external.forEach((e) => external.add(e));
  }
  const docPath = join(root, 'docs', 'blocks', `${name}.md`);
  const doc = existsSync(docPath) ? readFileSync(docPath, 'utf8') : '';
  const testFiles = files(join(dir, 'test'));
  const tests = testFiles.reduce((n, f) => n + [...readFileSync(f, 'utf8').matchAll(/^\s*(?:it|test)(?:\.each\([^)]*\))?\s*\(/gm)].length, 0);
  const declared = (v: string[] | undefined): Declared<string[]> => (v === undefined ? { known: false } : { known: true, value: [...v].sort() });
  const hash = createHash('sha256');
  for (const f of [join(dir, 'package.json'), ...src]) hash.update(f.slice(dir.length)).update(readFileSync(f));
  return {
    name,
    purpose: pkg.zthr?.purpose ?? pkg.description ?? '',
    provides,
    requires: [...requires].sort(),
    externalRequires: [...external].sort(),
    conflicts: declared(pkg.zthr?.conflicts),
    companions: declared(pkg.zthr?.companions),
    secrets: declared(pkg.zthr?.secrets),
    usedFor: section(doc, 'Use it for'),
    notFor: section(doc, 'Not for'),
    verifiedBy: section(doc, 'Verified by'),
    mutationFloor: pkg.zthr?.mutationFloor ?? null,
    tests,
    source: { path: `packages/${name}`, sha256: hash.digest('hex') },
  };
}

/** Blocks in an order where every block comes after the blocks it requires; a cycle is an error, named. */
export function buildOrder(manifests: readonly Manifest[]): string[] {
  const byName = new Map(manifests.map((m) => [m.name, m]));
  const done: string[] = [];
  const state = new Map<string, 'visiting' | 'done'>();
  const visit = (name: string, path: string[]): void => {
    if (state.get(name) === 'done') return;
    if (state.get(name) === 'visiting') throw new Error(`blocks require each other in a cycle: ${[...path, name].join(' -> ')}`);
    const m = byName.get(name);
    if (!m) throw new Error(`a block requires ${name}, which is not in the library`);
    state.set(name, 'visiting');
    m.requires.forEach((r) => visit(r, [...path, name]));
    state.set(name, 'done');
    done.push(name);
  };
  [...byName.keys()].sort().forEach((n) => visit(n, []));
  return done;
}

/**
 * A block built in this repository, catalogued from what it declares about itself. Its index.ts opens with a doc
 * comment: the first sentence is its purpose unless an `@purpose` line says otherwise, `@answers` lines are the needs
 * it answers (drafted from its own words when it declares none), `@asks` lines the words an intent may use for it, and
 * an `@infrastructure` line says why no need calls for it. What it requires is read from its imports of other blocks,
 * and its tests are counted from its test files, so nothing in the entry is written by hand.
 */
export interface HomeEntry {
  name: string;
  purpose: string;
  requires: string[];
  tests: number;
  home: string;
  answers: string[];
  asks?: string[];
  infrastructure?: string;
}

export function declared(blocksDir: string, name: string, homePrefix = 'intent/blocks'): HomeEntry | null {
  const dir = join(blocksDir, name);
  const entry = join(dir, 'index.ts');
  if (!existsSync(entry)) return null;
  const code = readFileSync(entry, 'utf8');
  const raw = /^\s*\/\*\*([\s\S]*?)\*\//.exec(code)?.[1] ?? '';
  const tags = new Map<string, string[]>();
  for (const m of raw.matchAll(/^\s*\*?\s*@(purpose|answers|asks|infrastructure)\s+(.+)$/gm)) tags.set(m[1]!, [...(tags.get(m[1]!) ?? []), m[2]!.trim()]);
  const prose = leadComment(code.replace(/^\s*\*?\s*@(purpose|answers|asks|infrastructure)\s+.+$/gm, ''));
  const first = prose.match(/^(.+?[.!?])(\s|$)/)?.[1]?.replace(/[.!?]$/, '') ?? prose;
  const purpose = tags.get('purpose')?.[0] ?? (first || name);
  const src = files(dir).filter((f) => !f.endsWith('.test.ts'));
  const requires = new Set<string>();
  for (const f of src) for (const m of readFileSync(f, 'utf8').matchAll(/from\s+['"]\.\.\/([a-z0-9-]+)\/index\.ts['"]/g)) if (m[1] !== name) requires.add(m[1]!);
  const tests = files(dir)
    .filter((f) => f.endsWith('.test.ts'))
    .reduce((n, f) => n + [...readFileSync(f, 'utf8').matchAll(/^\s*(?:it|test)(?:\.each\([^)]*\))?\s*\(/gm)].length, 0);
  return {
    name,
    purpose,
    requires: [...requires].sort(),
    tests,
    home: `${homePrefix}/${name}`,
    answers: tags.get('answers') ?? draft(purpose, prose),
    ...(tags.get('asks') ? { asks: tags.get('asks')! } : {}),
    ...(tags.get('infrastructure') ? { infrastructure: tags.get('infrastructure')!.join(' ') } : {}),
  };
}

/** Blocks built in this repository that the catalogue does not hold yet, each catalogued from its own declaration. */
export function uncatalogued(blocksDir: string, catalogued: ReadonlySet<string>): HomeEntry[] {
  if (!existsSync(blocksDir)) return [];
  return readdirSync(blocksDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !catalogued.has(d.name))
    .map((d) => declared(blocksDir, d.name))
    .filter((e): e is HomeEntry => e !== null)
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * What each block has already earned, for the factory to weigh reuse by: lines of code (tests excluded), tests, and
 * the mutation score last measured (intent/eval/mutation), or null when it has never been measured.
 */
export interface Earned {
  readonly lines: number;
  readonly tests: number;
  readonly mutation: number | null;
}

export function earned(blocksDir: string, libraryRoot: string, evalDir: string, entries: readonly { name: string; home?: string; tests: number; mutationFloor?: number | null }[]): Record<string, Earned> {
  const count = (fs: string[]) => fs.reduce((n, f) => n + readFileSync(f, 'utf8').split('\n').filter((l) => l.trim() && !/^\s*(\/\/|\*|\/\*\*?)/.test(l)).length, 0);
  const out: Record<string, Earned> = {};
  for (const e of [...entries].sort((a, b) => a.name.localeCompare(b.name))) {
    const dir = e.home ? join(blocksDir, e.name) : join(libraryRoot, 'packages', e.name, 'src');
    const lines = count(files(dir).filter((f) => !f.endsWith('.test.ts')));
    const measured = join(evalDir, `${e.name}.json`);
    const score = existsSync(measured) ? (JSON.parse(readFileSync(measured, 'utf8')) as { score?: number }).score : undefined;
    out[e.name] = { lines, tests: e.tests, mutation: typeof score === 'number' ? score : (e.mutationFloor ?? null) };
  }
  return out;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const flag = (f: string) => {
    const i = args.indexOf(f);
    return i < 0 ? null : (args.splice(i, 2)[1] ?? null);
  };
  const blocksDir = flag('--blocks') ?? join(import.meta.dirname, '..', 'blocks');
  const evalDir = flag('--eval') ?? join(import.meta.dirname, '..', 'eval', 'mutation');
  const [root = 'library', out = 'catalog'] = args;
  const names = readdirSync(join(root, 'packages'))
    .filter((n) => existsSync(join(root, 'packages', n, 'package.json')))
    .sort();
  const manifests = names.map((n) => manifestOf(root, n));
  mkdirSync(join(out, 'blocks'), { recursive: true });
  for (const m of manifests) writeFileSync(join(out, 'blocks', `${m.name}.json`), `${JSON.stringify(m, null, 2)}\n`);
  const order = buildOrder(manifests);
  const source = existsSync(join(root, 'SOURCE.json')) ? JSON.parse(readFileSync(join(root, 'SOURCE.json'), 'utf8')) : null;
  // What each block answers is kept from the catalogue as it stands, or drafted from the block's own words; the
  // blocks built in this repository are carried over as they are.
  type Entry = { name: string; home?: string; answers?: string[]; asks?: string[]; infrastructure?: string };
  const prior = existsSync(join(out, 'catalog.json')) ? (JSON.parse(readFileSync(join(out, 'catalog.json'), 'utf8')) as { blocks: Entry[] }).blocks : [];
  const kept = new Map(prior.filter((b) => !b.home).map((b) => [b.name, b]));
  const fresh = uncatalogued(blocksDir, new Set([...prior.map((b) => b.name), ...manifests.map((m) => m.name)]));
  writeFileSync(
    join(out, 'catalog.json'),
    `${JSON.stringify(
      {
        source,
        buildOrder: order,
        blocks: [
          ...manifests.map((m) => {
            const k = kept.get(m.name);
            return {
              name: m.name,
              purpose: m.purpose,
              requires: m.requires,
              tests: m.tests,
              mutationFloor: m.mutationFloor,
              undeclared: (['conflicts', 'companions', 'secrets'] as const).filter((x) => !m[x].known),
              answers: k?.answers?.length ? k.answers : draft(m.purpose, m.usedFor),
              ...(k?.asks ? { asks: k.asks } : {}),
              ...(k?.infrastructure ? { infrastructure: k.infrastructure } : {}),
            };
          }),
          ...prior.filter((b) => b.home),
          // A block built here that no entry holds yet is catalogued from its own declaration, never left out.
          ...fresh,
        ],
      },
      null,
      2,
    )}\n`,
  );
  const written = (JSON.parse(readFileSync(join(out, 'catalog.json'), 'utf8')) as { blocks: { name: string; home?: string; tests: number; mutationFloor?: number | null }[] }).blocks;
  writeFileSync(join(out, 'earned.json'), `${JSON.stringify({ blocks: earned(blocksDir, root, evalDir, written) }, null, 1)}\n`);
  for (const f of fresh) console.log(`catalogued from its own declaration: ${f.name} (${f.answers.length} answer${f.answers.length === 1 ? '' : 's'})`);
  console.log(`${manifests.length} blocks; build order: ${order.join(' -> ')}`);
  for (const m of manifests) console.log(`  ${m.name.padEnd(15)} ${String(m.tests).padStart(4)} tests  floor ${String(m.mutationFloor ?? '-').padStart(3)}  requires [${m.requires.join(', ')}]  provides ${m.provides.length}`);
}
