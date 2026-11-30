/**
 * The code reference for a product, made from its source with the TypeScript compiler: each module's leading doc
 * comment, every export with its doc comment and signature, linked to its line, the tests that name it, and a graph
 * of which module imports which. An export with no doc comment is listed as undocumented, never left out.
 *
 * ```mermaid
 * flowchart LR
 *   src["src/**.ts"] --> parse["TypeScript parser"]
 *   parse --> mod["Module doc"]
 *   parse --> ex["Exports: doc, signature, line"]
 *   tests["*.test.ts"] --> cover["Tests that name each export"]
 *   parse --> graph["Import graph"]
 *   mod --> md["code.md"]
 *   ex --> md
 *   cover --> md
 *   graph --> md
 * ```
 */
import ts from 'typescript';
import { posix } from 'node:path';

export interface Export {
  readonly name: string;
  readonly kind: string;
  readonly doc: string | null;
  readonly signature: string;
  readonly line: number;
  readonly tests: readonly string[];
}

export interface Module {
  readonly path: string;
  readonly doc: string | null;
  readonly exports: readonly Export[];
  /** Modules of the product this one imports, by path. */
  readonly imports: readonly string[];
  /** Anything else it imports: library blocks and packages. */
  readonly external: readonly string[];
}

const isTest = (p: string) => /\.test\.tsx?$/.test(p);

/** A JSDoc comment's text, without its stars. */
export function docText(comment: string): string {
  return comment
    .replace(/^\/\*\*\s?/, '')
    .replace(/\s*\*\/$/, '')
    .split('\n')
    .map((l) => l.replace(/^\s*\* ?/, ''))
    .join('\n')
    .trim();
}

const jsdocs = (text: string, pos: number) => (ts.getLeadingCommentRanges(text, pos) ?? []).filter((c) => text.slice(c.pos, c.pos + 3) === '/**');

function signatureOf(node: ts.Node, sf: ts.SourceFile): string {
  const text = sf.text;
  const start = node.getStart(sf);
  let body: ts.Node | undefined;
  if (ts.isFunctionDeclaration(node)) body = node.body;
  else if (ts.isClassDeclaration(node)) {
    const head = text.slice(start, node.members.pos).replace(/\{\s*$/, '').trim();
    const members = node.members
      .filter((m) => !(ts.getCombinedModifierFlags(m as ts.Declaration) & (ts.ModifierFlags.Private | ts.ModifierFlags.Protected)))
      .map((m) => {
        const b = (m as ts.MethodDeclaration).body;
        return `  ${text.slice(m.getStart(sf), b ? b.getStart(sf) : m.end).trim().replace(/;$/, '')};`;
      });
    return `${head} {\n${members.join('\n')}\n}`;
  } else if (ts.isVariableStatement(node)) {
    const d = node.declarationList.declarations[0];
    const init = d?.initializer;
    if (init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) && init.body && ts.isBlock(init.body)) body = init.body;
    else if (init && !ts.isArrowFunction(init)) return text.slice(start, init.getStart(sf)).replace(/=\s*$/, '').trim() || text.slice(start, node.end).trim();
  }
  const sig = text.slice(start, body ? body.getStart(sf) : node.end).trim().replace(/[{;]\s*$/, '').trim();
  const lines = sig.split('\n');
  return lines.length > 24 ? `${lines.slice(0, 24).join('\n')}\n  …` : sig;
}

const nameOf = (node: ts.Node): string[] => {
  if (ts.isVariableStatement(node)) return node.declarationList.declarations.map((d) => d.name.getText());
  const n = (node as ts.DeclarationStatement).name;
  return n ? [n.getText()] : ['default'];
};

const isExported = (n: ts.Node) => ts.canHaveModifiers(n) && !!ts.getModifiers(n)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);

const KIND: [(n: ts.Node) => boolean, string][] = [
  [ts.isFunctionDeclaration, 'function'],
  [ts.isClassDeclaration, 'class'],
  [ts.isInterfaceDeclaration, 'interface'],
  [ts.isTypeAliasDeclaration, 'type'],
  [ts.isEnumDeclaration, 'enum'],
  [ts.isVariableStatement, 'const'],
];

/** One module's doc, exports and imports. */
export function moduleOf(path: string, text: string, all: ReadonlySet<string>, tests: Readonly<Record<string, string>>): Module {
  const sf = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, path.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const first = sf.statements[0];
  // The module's doc is the file's first doc comment, unless it sits on an export as that export's own doc.
  const head = first ? jsdocs(text, first.getFullStart()) : [];
  const firstIsExport = !!first && isExported(first);
  const moduleDoc = head.length >= 2 || (head.length === 1 && !firstIsExport) ? docText(text.slice(head[0]!.pos, head[0]!.end)) : null;
  const exports: Export[] = [];
  const imports = new Set<string>();
  const external = new Set<string>();
  for (const node of sf.statements) {
    if (ts.isImportDeclaration(node) || (ts.isExportDeclaration(node) && node.moduleSpecifier)) {
      const spec = (node.moduleSpecifier as ts.StringLiteral).text;
      if (spec.startsWith('.')) {
        const to = posix.normalize(posix.join(posix.dirname(path), spec));
        if (all.has(to)) imports.add(to);
        else external.add(/intent\/blocks\/([a-z0-9-]+)/.exec(to)?.[1] ? `block: ${/intent\/blocks\/([a-z0-9-]+)/.exec(to)![1]}` : spec);
      } else external.add(spec);
      continue;
    }
    if (!isExported(node)) continue;
    const kind = KIND.find(([is]) => is(node))?.[1];
    if (!kind) continue;
    const docs = jsdocs(text, node.getFullStart());
    const own = docs.length ? docs[docs.length - 1]! : null;
    const doc = own && !(node === first && moduleDoc && docs.length === 1) ? docText(text.slice(own.pos, own.end)) : null;
    for (const name of nameOf(node)) {
      const re = new RegExp(`\\b${name.replace(/[$]/g, '\\$')}\\b`);
      exports.push({ name, kind, doc, signature: signatureOf(node, sf), line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1, tests: Object.entries(tests).filter(([, t]) => re.test(t)).map(([p]) => p).sort() });
    }
  }
  return { path, doc: moduleDoc, exports, imports: [...imports].sort(), external: [...external].sort() };
}

/** Every module of the product's source, in path order. */
export function modules(files: Readonly<Record<string, string>>): Module[] {
  const src = Object.keys(files).filter((p) => p.startsWith('src/') && /\.tsx?$/.test(p)).sort();
  const tests = Object.fromEntries(src.filter(isTest).map((p) => [p, files[p]!]));
  const all = new Set(src);
  return src.filter((p) => !isTest(p)).map((p) => moduleOf(p, files[p]!, all, tests));
}

const id = (p: string) => p.replace(/[^A-Za-z0-9]/g, '_');

/** The code reference, as Markdown linked from the product's docs/ directory to its source lines. */
export function codedocs(files: Readonly<Record<string, string>>, product: string): string {
  const ms = modules(files);
  const tests = Object.keys(files).filter((p) => p.startsWith('src/') && isTest(p)).sort();
  const exported = ms.reduce((n, m) => n + m.exports.length, 0);
  const undocumented = ms.flatMap((m) => m.exports.filter((x) => !x.doc).map((x) => `${m.path}: ${x.name}`));
  const l: string[] = [];
  l.push(`# Code reference: ${product}`, '');
  l.push(`${ms.length} modules, ${exported} exports (${exported - undocumented.length} with a doc comment), ${tests.length} test files.`, '');
  if (ms.length) {
    l.push('## How the modules fit together', '', '```mermaid', 'flowchart LR');
    for (const m of ms) l.push(`  ${id(m.path)}["${m.path}"]`);
    const ext = new Set<string>();
    for (const m of ms) {
      for (const i of m.imports.filter((x) => !isTest(x))) l.push(`  ${id(m.path)} --> ${id(i)}`);
      for (const e of m.external.filter((x) => x.startsWith('block: '))) {
        ext.add(e);
        l.push(`  ${id(m.path)} --> ${id(e)}`);
      }
    }
    for (const e of ext) l.push(`  ${id(e)}[("${e}")]`);
    l.push('```', '');
  }
  for (const m of ms) {
    l.push(`## [${m.path}](../${m.path})`, '');
    l.push(m.doc ?? '_No module doc comment._', '');
    if (m.external.length) l.push(`Uses: ${m.external.map((e) => `\`${e}\``).join(', ')}.`, '');
    for (const x of m.exports) {
      l.push(`### ${x.kind} \`${x.name}\``, '');
      l.push(`[${m.path}, line ${x.line}](../${m.path}#L${x.line})`, '');
      l.push(x.doc ?? '_Undocumented: no doc comment._', '');
      l.push('```ts', x.signature, '```', '');
      l.push(x.tests.length ? `Named by: ${x.tests.map((t) => `[${t}](../${t})`).join(', ')}.` : 'Named by no test.', '');
    }
  }
  if (tests.length) {
    l.push('## Tests', '', '| File | Tests |', '| --- | --- |');
    for (const t of tests) l.push(`| [${t}](../${t}) | ${[...files[t]!.matchAll(/^\s*(?:test|it)\(\s*['"`]/gm)].length} |`);
    l.push('');
  }
  return `${l.join('\n')}\n`;
}
