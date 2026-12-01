/**
 * The capability rule: what code under test may use, read from its syntax (TypeScript's own parser). It is an
 * allow-list: anything not on it is a reach, with the reason given.
 *
 * A product module, a test and the judge's reporter share one process (src/fixtures/test-run.ts), so code under test
 * that reaches the process itself can rewrite what the reporter sees, or behave one way under test and another in
 * production. What a change adds to the product or its tests may use only:
 *
 *   - modules: a relative file (no query, no fragment), a Node module from a fixed list that reaches neither the
 *     process nor the global object, or a package the intent package depends on; the same for every re-export and
 *     every require() or import() of a plain string. No data:, blob:, file: or http(s): URL, nothing else;
 *   - globals: a fixed list of built-ins (Math, JSON, Object, Array, Map, Promise, Buffer, URL, timers and the like),
 *     each only called, constructed, or read through a member that is not on the banned list; never aliased, never
 *     assigned, never the target of Object.assign; `process` only for env, cwd, platform and a few other read-only
 *     facts, except inside the canonical entry-point guard, read from the AST:
 *     `if (process.argv[1] === fileURLToPath(import.meta.url))` or `if (import.meta.main)` at the top level, outside a
 *     test file;
 *   - members: none named constructor, prototype, __proto__, defineProperty, getPrototypeOf, setPrototypeOf, stack,
 *     captureStackTrace, prepareStackTrace, isFrozen and the like, written plainly, as a string, or built from strings
 *     the rule can fold (concatenation, a template, an array joined); a computed member of a built-in, an import, the
 *     process or a function written in place is a reach;
 *   - strings: none naming /proc, /dev/fd, sudo, gdb or ptrace, folded the same way;
 *   - other processes: spawn, spawnSync, execFile or execFileSync of a plain 'git' or 'ssh-keygen' or the running
 *     Node, with an argument list written out; git's first argument a subcommand from a fixed list, and no -c,
 *     --config-env, --exec-path, --upload-pack or --receive-pack; Node given a file, never code inline or a preload;
 *     no shell, no npm or npx; an `env` option must keep the run's own environment (...process.env first);
 *   - in a test, never the source text of a function it imports (String(f), f.toString(), `${f}`, f + '', or an alias);
 *   - `this` outside a class in a CommonJS file, `with`, eval, Function, Reflect, globalThis and the symbol registry
 *     are not on the list.
 *
 * What the rule cannot read (a key computed at run time from data, on a value passed in) it does not see; the sealed
 * run (src/fixtures/test-run.ts) is built so that such code still cannot sign a line, and genesis.md lists the rest.
 *
 * Only what a change adds is judged: each file's reaches at the head, less the same reaches at the base.
 */
import ts from 'typescript';

export interface Reach {
  readonly line: number;
  /** What is reached, as the rule names it (the key a base and a head are compared by). */
  readonly what: string;
}

/** Node modules that reach neither the process nor the global object. */
export const NODE_MODULES = new Set(['assert', 'assert/strict', 'buffer', 'crypto', 'events', 'fs', 'fs/promises', 'os', 'path', 'path/posix', 'path/win32', 'stream', 'stream/promises', 'stream/web', 'string_decoder', 'url', 'util', 'zlib', 'timers', 'timers/promises', 'querystring', 'readline', 'http', 'https', 'http2', 'net', 'tls', 'dns', 'dns/promises', 'perf_hooks', 'child_process', 'sqlite']);
/** The packages the intent package depends on (intent/package.json), and their subpaths. */
export const PACKAGES = ['firebase', 'yaml', '@duckdb/node-api', '@prisma/prisma-schema-wasm', 'ajv', 'ajv-formats', 'esbuild', 'typescript', 'vitest', '@zthr/intent'];
const GLOBALS = new Set(['undefined', 'NaN', 'Infinity', 'Math', 'JSON', 'Object', 'Array', 'String', 'Number', 'Boolean', 'BigInt', 'Symbol', 'Map', 'Set', 'WeakMap', 'WeakSet', 'WeakRef', 'Promise', 'Date', 'RegExp', 'Error', 'TypeError', 'RangeError', 'SyntaxError', 'ReferenceError', 'EvalError', 'URIError', 'AggregateError', 'URL', 'URLSearchParams', 'TextEncoder', 'TextDecoder', 'Buffer', 'console', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'setImmediate', 'clearImmediate', 'queueMicrotask', 'structuredClone', 'ArrayBuffer', 'DataView', 'Uint8Array', 'Int8Array', 'Uint16Array', 'Int16Array', 'Uint32Array', 'Int32Array', 'Float32Array', 'Float64Array', 'BigInt64Array', 'BigUint64Array', 'Uint8ClampedArray', 'Intl', 'isNaN', 'isFinite', 'parseInt', 'parseFloat', 'encodeURIComponent', 'decodeURIComponent', 'encodeURI', 'decodeURI', 'AbortController', 'AbortSignal', 'fetch', 'Request', 'Response', 'Headers', 'FormData', 'Blob', 'crypto', 'performance', 'Event', 'EventTarget', 'process']);
/** Built-ins that may be handed on as a function (arr.filter(Boolean)): nothing reaches anything through them. */
const PASSABLE = new Set(['String', 'Number', 'Boolean', 'BigInt', 'parseInt', 'parseFloat', 'isNaN', 'isFinite', 'encodeURIComponent', 'decodeURIComponent', 'undefined', 'NaN', 'Infinity']);
const PROCESS_OK = new Set(['env', 'cwd', 'platform', 'arch', 'version', 'versions', 'pid', 'hrtime', 'nextTick', 'execPath', 'uptime', 'memoryUsage']);
const BANNED = new Set(['constructor', 'prototype', '__proto__', '__defineGetter__', '__defineSetter__', '__lookupGetter__', '__lookupSetter__', 'defineProperty', 'defineProperties', 'setPrototypeOf', 'getPrototypeOf', 'getOwnPropertyDescriptor', 'getOwnPropertyDescriptors', 'stack', 'captureStackTrace', 'prepareStackTrace', 'stackTraceLimit', 'isFrozen', 'isSealed', 'isExtensible', 'caller', 'callee', 'for', 'keyFor', 'globalThis', 'process', 'binding', 'mainModule']);
const PLACES = /\/proc\/|\/proc\b|\/dev\/(fd|mem)\b|\bsudo\b|\bgdb\b|\bptrace\b/;
const GIT_SUBCOMMANDS = new Set(['init', 'add', 'commit', 'rev-parse', 'show', 'log', 'diff', 'status', 'ls-files', 'ls-tree', 'cat-file', 'worktree', 'merge-base', 'checkout', 'switch', 'branch', 'tag', 'clone', 'fetch', 'hash-object', 'write-tree', 'read-tree', 'update-ref', 'for-each-ref', 'rev-list', 'reset', 'rm', 'mv', 'merge', 'cherry-pick', 'symbolic-ref', 'check-ignore', 'describe', 'stash', 'diff-tree', 'show-ref', 'remote', 'push', 'mktree', 'commit-tree', 'name-rev', 'restore', 'apply', 'grep', 'blame', 'count-objects', 'gc', 'prune', 'verify-commit', 'notes']);
const GIT_FLAGS = /^(-c|--config-env.*|--exec-path.*|--upload-pack.*|--receive-pack.*|-u|--exec.*|--template.*)$/;
const NODE_FLAGS = /^-/;
const CHILD = new Set(['spawn', 'spawnSync', 'execFile', 'execFileSync']);

const isTestPath = (p: string) => /\.test\.(ts|mts|cts|mjs|cjs|js)$/.test(p) || /(^|\/)(test|tests|__tests__)\//.test(p);
const moduleName = (spec: string) => spec.replace(/^node:/, '');

/** Whether a module specifier is on the allow-list; null when it is, otherwise why not. */
export function moduleProblem(spec: string, test: boolean): string | null {
  if (/[?#]/.test(spec)) return `a module named with a query or fragment (${spec.slice(0, 60)})`;
  if (spec.startsWith('./') || spec.startsWith('../')) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(spec) && !spec.startsWith('node:')) return `a module from a URL (${spec.slice(0, 40)})`;
  const m = moduleName(spec);
  if (m === 'test') return test ? null : 'node:test outside a test';
  if (NODE_MODULES.has(m)) return null;
  if (PACKAGES.some((p) => spec === p || spec.startsWith(`${p}/`))) return null;
  return `a module off the allow-list (${spec.slice(0, 60)})`;
}

function inType(n: ts.Node): boolean {
  for (let p: ts.Node | undefined = n.parent; p; p = p.parent) {
    if (ts.isTypeNode(p) || ts.isInterfaceDeclaration(p) || ts.isTypeAliasDeclaration(p) || ts.isImportTypeNode(p) || ts.isExpressionWithTypeArguments(p) || ts.isTypeQueryNode(p)) return true;
    if (ts.isStatement(p) && !ts.isBlock(p)) return false;
  }
  return false;
}

/** Whether an identifier is a reference (not a property name, a declaration's name or a key). */
function isReference(id: ts.Identifier): boolean {
  const p = id.parent;
  if (!p) return false;
  if (ts.isPropertyAccessExpression(p) && p.name === id) return false;
  if ((ts.isPropertyAssignment(p) || ts.isPropertyDeclaration(p) || ts.isMethodDeclaration(p) || ts.isPropertySignature(p) || ts.isMethodSignature(p) || ts.isGetAccessor(p) || ts.isSetAccessor(p) || ts.isEnumMember(p)) && p.name === id) return false;
  if ((ts.isVariableDeclaration(p) || ts.isFunctionDeclaration(p) || ts.isClassDeclaration(p) || ts.isParameter(p) || ts.isBindingElement(p) || ts.isFunctionExpression(p) || ts.isClassExpression(p) || ts.isEnumDeclaration(p) || ts.isTypeParameterDeclaration(p) || ts.isModuleDeclaration(p)) && (p as { name?: ts.Node }).name === id) return false;
  if (ts.isBindingElement(p) && p.propertyName === id) return false;
  if (ts.isImportClause(p) || ts.isImportSpecifier(p) || ts.isNamespaceImport(p) || ts.isExportSpecifier(p) || ts.isNamespaceExport(p) || ts.isLabeledStatement(p) || ts.isBreakOrContinueStatement(p) || ts.isImportEqualsDeclaration(p)) return false;
  if (ts.isQualifiedName(p) || ts.isMetaProperty(p)) return false;
  return !inType(id);
}

function declaredNames(sf: ts.SourceFile): Set<string> {
  const out = new Set<string>();
  const bind = (n: ts.BindingName | undefined) => {
    if (!n) return;
    if (ts.isIdentifier(n)) out.add(n.text);
    else for (const e of n.elements) if (!ts.isOmittedExpression(e)) bind(e.name);
  };
  const visit = (n: ts.Node): void => {
    if (ts.isVariableDeclaration(n) || ts.isParameter(n) || ts.isBindingElement(n)) bind(n.name);
    else if ((ts.isFunctionDeclaration(n) || ts.isClassDeclaration(n) || ts.isFunctionExpression(n) || ts.isClassExpression(n) || ts.isEnumDeclaration(n) || ts.isModuleDeclaration(n)) && n.name && ts.isIdentifier(n.name)) out.add(n.name.text);
    else if (ts.isImportClause(n) && n.name) out.add(n.name.text);
    else if (ts.isNamespaceImport(n) || ts.isImportSpecifier(n)) out.add(n.name.text);
    else if (ts.isImportEqualsDeclaration(n)) out.add(n.name.text);
    else if (ts.isCatchClause(n) && n.variableDeclaration) bind(n.variableDeclaration.name);
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

/** The string a constant expression always makes, when the rule can work it out: literals, +, templates, [..].join(). */
export function fold(e: ts.Expression): string | null {
  if (ts.isStringLiteralLike(e)) return e.text;
  if (ts.isNumericLiteral(e)) return e.text;
  if (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isNonNullExpression(e)) return fold(e.expression);
  if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const a = fold(e.left);
    const b = fold(e.right);
    return a !== null && b !== null ? a + b : null;
  }
  if (ts.isTemplateExpression(e)) {
    let out = e.head.text;
    for (const sp of e.templateSpans) {
      const v = fold(sp.expression);
      if (v === null) return null;
      out += v + sp.literal.text;
    }
    return out;
  }
  if (ts.isCallExpression(e) && ts.isPropertyAccessExpression(e.expression) && e.expression.name.text === 'join' && ts.isArrayLiteralExpression(e.expression.expression)) {
    const parts = e.expression.expression.elements.map((x) => (ts.isExpression(x) ? fold(x) : null));
    const sep = e.arguments[0] ? fold(e.arguments[0]) : ',';
    return parts.every((x) => x !== null) && sep !== null ? parts.join(sep) : null;
  }
  return null;
}

/** The canonical entry-point guard, by its AST: process.argv[1] === fileURLToPath(import.meta.url), or import.meta.main. */
function isMainGuard(e: ts.Expression): boolean {
  const meta = (x: ts.Node, name: string) => ts.isPropertyAccessExpression(x) && ts.isMetaProperty(x.expression) && x.expression.keywordToken === ts.SyntaxKind.ImportKeyword && x.name.text === name;
  if (meta(e, 'main')) return true;
  if (!ts.isBinaryExpression(e) || e.operatorToken.kind !== ts.SyntaxKind.EqualsEqualsEqualsToken) return false;
  const argv = (x: ts.Expression) => ts.isElementAccessExpression(x) && ts.isNumericLiteral(x.argumentExpression) && x.argumentExpression.text === '1' && ts.isPropertyAccessExpression(x.expression) && x.expression.name.text === 'argv' && ts.isIdentifier(x.expression.expression) && x.expression.expression.text === 'process';
  const self = (x: ts.Expression) => ts.isCallExpression(x) && ts.isIdentifier(x.expression) && x.expression.text === 'fileURLToPath' && x.arguments.length === 1 && meta(x.arguments[0]!, 'url');
  return (argv(e.left) && self(e.right)) || (self(e.left) && argv(e.right));
}

/** What a module reaches that code under test may not. */
export function reaches(text: string, fileName = 'module.ts'): Reach[] {
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, /\.[cm]?jsx?$/.test(fileName) ? ts.ScriptKind.JS : ts.ScriptKind.TS);
  const out: Reach[] = [];
  const test = isTestPath(fileName);
  const commonjs = /\.(cts|cjs|js)$/.test(fileName);
  const declared = declaredNames(sf);
  const isGlobal = (id: ts.Identifier) => !declared.has(id.text);
  const imported = new Set<string>();
  const relativeImports = new Set<string>();
  const childImports = new Set<string>();
  const add = (n: ts.Node, what: string) => out.push({ line: sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1, what });
  const guards = sf.statements.filter((st): st is ts.IfStatement => ts.isIfStatement(st) && !test && isMainGuard(st.expression));
  const inMain = (n: ts.Node) => guards.some((g) => (n.pos >= g.thenStatement.pos && n.end <= g.thenStatement.end) || (n.pos >= g.expression.pos && n.end <= g.expression.end));
  const checkSpec = (n: ts.Node, spec: string) => {
    const why = moduleProblem(spec, test);
    if (why) add(n, why);
  };
  for (const st of sf.statements) {
    if (ts.isImportDeclaration(st) && ts.isStringLiteral(st.moduleSpecifier)) {
      if (st.importClause?.isTypeOnly) continue;
      const spec = st.moduleSpecifier.text;
      checkSpec(st, spec);
      const c = st.importClause;
      const names: string[] = [];
      if (c?.name) names.push(c.name.text);
      if (c?.namedBindings) {
        if (ts.isNamespaceImport(c.namedBindings)) names.push(c.namedBindings.name.text);
        else for (const e of c.namedBindings.elements) if (!e.isTypeOnly) names.push(e.name.text);
      }
      for (const x of names) {
        imported.add(x);
        if (spec.startsWith('.')) relativeImports.add(x);
        if (moduleName(spec) === 'child_process') childImports.add(x);
      }
    } else if (ts.isExportDeclaration(st) && st.moduleSpecifier && ts.isStringLiteral(st.moduleSpecifier) && !st.isTypeOnly) checkSpec(st, st.moduleSpecifier.text);
    else if (ts.isImportEqualsDeclaration(st)) add(st, 'import = require()');
  }
  const rootOf = (e: ts.Expression): ts.Expression => {
    let r = e;
    while (ts.isPropertyAccessExpression(r) || ts.isElementAccessExpression(r) || ts.isParenthesizedExpression(r) || ts.isNonNullExpression(r) || ts.isAsExpression(r) || ts.isCallExpression(r)) r = (r as { expression: ts.Expression }).expression;
    return r;
  };
  const builtin = (e: ts.Expression) => ts.isIdentifier(e) && isGlobal(e) && GLOBALS.has(e.text);
  const fnInPlace = (e: ts.Expression): boolean => ts.isArrowFunction(e) || ts.isFunctionExpression(e) || ts.isClassExpression(e) || ((ts.isParenthesizedExpression(e) || ts.isAsExpression(e)) && fnInPlace(e.expression));
  const sourceOf = (n: ts.Node, x: ts.Expression) => test && ts.isIdentifier(x) && relativeImports.has(x.text) && add(n, `the source text of ${x.text}`);
  const visit = (n: ts.Node): void => {
    if (ts.isWithStatement(n)) add(n, 'a with statement');
    if (n.kind === ts.SyntaxKind.ThisKeyword && commonjs && !ts.findAncestor(n, (x) => ts.isClassLike(x))) add(n, '`this` outside a class in a CommonJS file');
    // Strings, folded: a banned name, or a place.
    if (ts.isExpression(n) && !(n.parent && ts.isExpression(n.parent) && fold(n.parent as ts.Expression) !== null) && !ts.isImportDeclaration(n.parent) && !ts.isExportDeclaration(n.parent) && !(ts.isCallExpression(n.parent) && n.parent.expression.kind === ts.SyntaxKind.ImportKeyword) && !ts.isLiteralTypeNode(n.parent)) {
      const v = ts.isNumericLiteral(n) ? null : fold(n);
      if (v !== null && !ts.isPropertyAssignment(n.parent)) {
        if (PLACES.test(v)) add(n, `a string naming ${PLACES.exec(v)![0]}`);
        else if (BANNED.has(v) && (ts.isElementAccessExpression(n.parent) || !ts.isStringLiteralLike(n) || ts.isVariableDeclaration(n.parent))) add(n, `the name ${v}, as a string`);
      }
    }
    if (ts.isIdentifier(n) && isReference(n) && isGlobal(n)) {
      const t = n.text;
      const p = n.parent;
      if (!GLOBALS.has(t)) {
        if (!(t === 'require' && ts.isCallExpression(p) && p.expression === n) && !(t === 'module' && commonjs && ts.isPropertyAccessExpression(p) && p.name.text === 'exports') && !(t === 'exports' && commonjs)) add(n, `a global off the allow-list (${t})`);
      } else if (t === 'process') {
        if (!inMain(n)) {
          if (ts.isPropertyAccessExpression(p) && p.expression === n && PROCESS_OK.has(p.name.text)) {
            if (p.name.text !== 'env' && ts.isBinaryExpression(p.parent) && p.parent.left === p) add(p, `an assignment to process.${p.name.text}`);
          } else if (ts.isPropertyAccessExpression(p) && p.expression === n) add(p, `process.${p.name.text}`);
          else if (ts.isElementAccessExpression(p) && p.expression === n) add(p, 'a computed member of process');
          else add(n, 'process itself');
        }
      } else {
        // A built-in: called, constructed, read through a plain member, compared, or (a few) handed on.
        const ok =
          (ts.isCallExpression(p) && p.expression === n) ||
          (ts.isNewExpression(p) && p.expression === n) ||
          (ts.isPropertyAccessExpression(p) && p.expression === n) ||
          (ts.isBinaryExpression(p) && p.right === n && p.operatorToken.kind === ts.SyntaxKind.InstanceOfKeyword) ||
          ts.isTypeOfExpression(p) ||
          (PASSABLE.has(t) && !(ts.isBinaryExpression(p) && p.left === n));
        if (!ok) add(n, `${t} used as a value (aliased, assigned or handed on)`);
        if (t === 'Symbol' && ts.isPropertyAccessExpression(p) && (p.name.text === 'for' || p.name.text === 'keyFor')) add(p, `Symbol.${p.name.text}`);
      }
      if (t === 'require' && ts.isCallExpression(p) && p.expression === n) {
        const a = p.arguments[0];
        if (!a || !ts.isStringLiteralLike(a)) add(p, 'require of a name that is not a plain string');
        else checkSpec(p, a.text);
      }
    }
    if (ts.isCallExpression(n) && n.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const a = n.arguments[0];
      if (!a || !ts.isStringLiteralLike(a)) add(n, 'import() of a name that is not a plain string');
      else checkSpec(n, a.text);
    }
    if (ts.isPropertyAccessExpression(n) && !inType(n) && BANNED.has(n.name.text) && !(n.name.text === 'for' || n.name.text === 'process' || n.name.text === 'stack' && false)) {
      if (!(n.name.text === 'process' && ts.isIdentifier(n.expression))) add(n, `.${n.name.text}`);
    }
    if (ts.isPropertyAccessExpression(n) && !inType(n) && (n.name.text === 'process' || n.name.text === 'mainModule')) add(n, `.${n.name.text}`);
    // A computed member of what the rule cannot see through: a built-in, an import, the process, a function in place.
    if (ts.isElementAccessExpression(n)) {
      const key = fold(n.argumentExpression);
      const obj = rootOf(n.expression);
      const sensitive = builtin(obj) || (ts.isIdentifier(obj) && imported.has(obj.text)) || fnInPlace(n.expression) || n.expression.kind === ts.SyntaxKind.ThisKeyword && commonjs;
      if (key === null && sensitive && !(ts.isIdentifier(obj) && obj.text === 'process' && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === 'env')) add(n, `a computed member of ${obj.getText(sf).slice(0, 30)}`);
      if (key !== null && BANNED.has(key)) add(n, `a computed member of ${obj.getText(sf).slice(0, 30)}: ${JSON.stringify(key)}`);
    }
    // Assignments: to a member of a built-in or an import, through Object.assign, or to a name never declared.
    const target = ts.isBinaryExpression(n) && n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && n.operatorToken.kind <= ts.SyntaxKind.LastAssignment ? n.left : ts.isDeleteExpression(n) ? n.expression : ts.isPrefixUnaryExpression(n) || ts.isPostfixUnaryExpression(n) ? n.operand : null;
    if (target) {
      if (ts.isIdentifier(target) && isGlobal(target) && !inMain(n)) add(n, `an assignment to ${target.text}, which the file never declares`);
      if (ts.isPropertyAccessExpression(target) || ts.isElementAccessExpression(target)) {
        const r = rootOf(target);
        const envWrite = ts.isIdentifier(r) && r.text === 'process' && ts.getTextOfNode?.(target).startsWith('process.env');
        if (ts.isIdentifier(r) && ((builtin(r) && !envWrite) || imported.has(r.text)) && !inMain(n)) add(n, `an assignment to a member of ${r.text}`);
      }
    }
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && ts.isIdentifier(n.expression.expression) && n.expression.expression.text === 'Object' && n.expression.name.text === 'assign') {
      const t0 = n.arguments[0];
      if (!t0 || !(ts.isObjectLiteralExpression(t0) || ts.isArrayLiteralExpression(t0) || t0.kind === ts.SyntaxKind.ThisKeyword || (ts.isIdentifier(t0) && !builtin(t0) && !imported.has(t0.text)))) add(n, 'Object.assign onto something not made here');
    }
    // Timers given code as a string.
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && /^set(Timeout|Interval|Immediate)$/.test(n.expression.text) && n.arguments[0] && fold(n.arguments[0]) !== null) add(n, `${n.expression.text} given a string`);
    // The source text of an imported function, in a test.
    if (test) {
      if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === 'toString') sourceOf(n, n.expression.expression);
      if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'String' && n.arguments[0]) sourceOf(n, n.arguments[0]);
      if (ts.isTemplateSpan(n)) sourceOf(n, n.expression);
      if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken) {
        sourceOf(n, n.left);
        sourceOf(n, n.right);
      }
      if (ts.isVariableDeclaration(n) && n.initializer && ts.isIdentifier(n.initializer) && relativeImports.has(n.initializer.text)) add(n, `an alias of ${n.initializer.text}`);
    }
    // Other processes.
    if (ts.isCallExpression(n)) {
      const callee = n.expression;
      const name = ts.isIdentifier(callee) && childImports.has(callee.text) ? callee.text : ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && childImports.has(callee.expression.text) ? callee.name.text : '';
      if (name) {
        if (!CHILD.has(name)) add(n, name === 'exec' || name === 'execSync' ? `${name}, a shell command line` : `${name}, which runs a module the rule cannot read`);
        else {
          const a = n.arguments[0];
          const cmd = a && ts.isStringLiteralLike(a) ? a.text : a && a.getText(sf) === 'process.execPath' ? 'node' : null;
          if (!cmd || !['git', 'ssh-keygen', 'node'].includes(cmd)) add(n, `${name} of ${cmd ? `'${cmd}'` : 'a command the rule cannot read'}`);
          const args = n.arguments[1];
          if (!args || !ts.isArrayLiteralExpression(args)) add(n, `${name} with arguments the rule cannot read`);
          else {
            const lits = args.elements.map((x) => (ts.isExpression(x) ? fold(x) : null));
            // git's arguments may be passed through a helper: the sealed run's git refuses what cannot be read here.
            if (cmd !== 'git' && args.elements.some((x) => ts.isSpreadElement(x))) add(n, `${name} with arguments spread in`);
            if (cmd === 'git' && !ts.isSpreadElement(args.elements[0] ?? args) && !(lits[0] !== null && lits[0] !== undefined && (GIT_SUBCOMMANDS.has(lits[0]) || (lits[0] === '-C' && lits[2] !== null && lits[2] !== undefined && GIT_SUBCOMMANDS.has(lits[2]))))) add(n, `git with a subcommand off the list (${String(lits[0])})`);
            if (cmd === 'git') for (const l of lits) if (l !== null && GIT_FLAGS.test(l)) add(n, `git given ${l}`);
            if (cmd === 'node' && (lits[0] === null || lits[0] === undefined || NODE_FLAGS.test(lits[0]))) add(n, `node given ${String(lits[0] ?? 'no file')} first (code inline, a preload, or a flag)`);
          }
          const opts = n.arguments[2];
          if (opts && ts.isObjectLiteralExpression(opts)) {
            const env = opts.properties.find((x) => ts.isPropertyAssignment(x) && x.name.getText(sf) === 'env') as ts.PropertyAssignment | undefined;
            if (env && !(ts.isObjectLiteralExpression(env.initializer) && env.initializer.properties[0] && ts.isSpreadAssignment(env.initializer.properties[0]) && env.initializer.properties[0].expression.getText(sf) === 'process.env')) add(env, 'a child given an environment that drops the run’s own');
          }
        }
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

/** What `after` reaches that `before` did not: each reach counted, so one more of the same kind is new. */
export function added(before: string | null, after: string, fileName: string): Reach[] {
  const had = new Map<string, number>();
  for (const r of before === null ? [] : reaches(before, fileName)) had.set(r.what, (had.get(r.what) ?? 0) + 1);
  const out: Reach[] = [];
  for (const r of reaches(after, fileName)) {
    const n = had.get(r.what) ?? 0;
    if (n > 0) had.set(r.what, n - 1);
    else out.push(r);
  }
  return out;
}

export const isCode = (p: string) => /\.(ts|mts|cts|tsx|js|mjs|cjs|jsx)$/.test(p) && !p.endsWith('.d.ts');
