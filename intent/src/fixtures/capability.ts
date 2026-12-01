/**
 * The capability rule: what code under test may not reach, read from its syntax (TypeScript's own parser).
 *
 * A product module, a test and the judge's reporter share one process (src/fixtures/test-run.ts), so code under test
 * that reaches the process itself can rewrite what the reporter sees, or behave one way under test and another in
 * production. The rule fails any change that adds such a reach, in the product or in its tests:
 *
 *   - the process: any member of `process` but a short list of read-only facts (env, cwd, platform, …), the process
 *     object itself, or a computed member of it; node:process;
 *   - the global object and the symbol registry: globalThis, global, Symbol.for, Symbol.keyFor;
 *   - code from strings: eval, Function, a constructor reached through `.constructor`, a timer given a string;
 *   - the module system and the runtime: a require or import whose specifier is not a plain string, createRequire,
 *     node:module, node:vm, node:v8, node:inspector, node:worker_threads, node:repl, node:wasi, WebAssembly; node:test
 *     outside a test;
 *   - shared objects: `.prototype`, `__proto__`, getPrototypeOf, setPrototypeOf, defineProperty, Reflect; an
 *     assignment to a member of a built-in, of a Node module, or to a name the file never declares;
 *   - how the run looks: an error's stack, captureStackTrace, prepareStackTrace, isFrozen, isSealed, isExtensible,
 *     and, in a test, the source text of a function it imports (String(f), f.toString());
 *   - other processes: a child process whose command is not a plain git, ssh-keygen, npm or the running node, a shell
 *     command line, node given code inline or a preload, and any string naming /proc, /dev/fd, sudo, gdb or ptrace;
 *   - a `with` statement.
 *
 * A name the rule cannot read statically (a computed member of one of these, an alias of process) is itself a reach:
 * obfuscation fails, it does not pass. Inside a module's own entry point (`if (process.argv[1] ===
 * fileURLToPath(import.meta.url))` or `import.meta.main`, outside a test file) the process rules do not apply, since
 * that block never runs when a test imports the module.
 *
 * Only what a change adds is judged: each file's reaches at the head, less the same reaches at the base.
 */
import ts from 'typescript';

export interface Reach {
  readonly line: number;
  /** What is reached, as the rule names it (the key a base and a head are compared by). */
  readonly what: string;
}

const PROCESS_OK = new Set(['env', 'cwd', 'platform', 'arch', 'version', 'versions', 'pid', 'hrtime', 'nextTick', 'execPath', 'emitWarning', 'memoryUsage', 'uptime', 'release', 'features', 'umask', 'getuid', 'getgid', 'cpuUsage', 'resourceUsage', 'availableMemory', 'constrainedMemory']);
const GLOBAL_OBJECTS = new Set(['globalThis', 'global', 'window', 'self']);
const BUILTINS = new Set(['Object', 'Array', 'Function', 'String', 'Number', 'Boolean', 'Symbol', 'BigInt', 'Error', 'TypeError', 'RangeError', 'SyntaxError', 'ReferenceError', 'EvalError', 'URIError', 'AggregateError', 'Promise', 'JSON', 'Math', 'Date', 'RegExp', 'Map', 'Set', 'WeakMap', 'WeakSet', 'WeakRef', 'Proxy', 'Reflect', 'Intl', 'Atomics', 'ArrayBuffer', 'SharedArrayBuffer', 'DataView', 'Uint8Array', 'Int8Array', 'Uint16Array', 'Int16Array', 'Uint32Array', 'Int32Array', 'Float32Array', 'Float64Array', 'BigInt64Array', 'BigUint64Array', 'Uint8ClampedArray', 'console', 'Buffer', 'URL', 'URLSearchParams', 'TextEncoder', 'TextDecoder', 'setTimeout', 'setInterval', 'setImmediate', 'clearTimeout', 'clearInterval', 'clearImmediate', 'queueMicrotask', 'structuredClone', 'fetch', 'Request', 'Response', 'Headers', 'AbortController', 'AbortSignal', 'Event', 'EventTarget', 'crypto', 'performance', 'process', 'require', 'module', 'exports']);
const FORBIDDEN_MODULES = new Set(['module', 'vm', 'v8', 'inspector', 'inspector/promises', 'worker_threads', 'process', 'repl', 'wasi', 'trace_events', 'cluster']);
const CHILD_CALLS = new Set(['spawn', 'spawnSync', 'execFile', 'execFileSync', 'fork', 'exec', 'execSync']);
const COMMANDS = new Set(['git', 'ssh-keygen', 'npm', 'npx']);
const INLINE_FLAGS = /^(-e|--eval|-p|--print|-r|--require|--import|--loader|--experimental-loader|--inspect.*|--inspect-brk.*|-c|--check|--expose-internals|--allow-natives-syntax)(=.*)?$/;
const PLACES = /\/proc\/|\/dev\/(fd|mem)\b|\bsudo\b|\bgdb\b|\bptrace\b/;
const SNIFF = new Set(['stack', 'captureStackTrace', 'prepareStackTrace', 'stackTraceLimit', 'isFrozen', 'isSealed', 'isExtensible']);
const SHARED = new Set(['prototype', '__proto__', 'getPrototypeOf', 'setPrototypeOf', 'defineProperty', 'defineProperties', '__defineGetter__', '__defineSetter__', '__lookupGetter__', '__lookupSetter__']);

const moduleName = (spec: string) => spec.replace(/^node:/, '');
const isTestPath = (p: string) => /\.test\.(ts|mts|mjs|js)$/.test(p) || /(^|\/)(test|tests|__tests__)\//.test(p);

function inType(n: ts.Node): boolean {
  for (let p: ts.Node | undefined = n.parent; p; p = p.parent) {
    if (ts.isTypeNode(p) || ts.isInterfaceDeclaration(p) || ts.isTypeAliasDeclaration(p) || ts.isImportTypeNode(p) || ts.isExpressionWithTypeArguments(p)) return true;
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
  if ((ts.isVariableDeclaration(p) || ts.isFunctionDeclaration(p) || ts.isClassDeclaration(p) || ts.isParameter(p) || ts.isBindingElement(p) || ts.isFunctionExpression(p) || ts.isClassExpression(p) || ts.isEnumDeclaration(p) || ts.isTypeParameterDeclaration(p)) && (p as { name?: ts.Node }).name === id) return false;
  if (ts.isBindingElement(p) && p.propertyName === id) return false;
  if (ts.isImportClause(p) || ts.isImportSpecifier(p) || ts.isNamespaceImport(p) || ts.isExportSpecifier(p) || ts.isLabeledStatement(p) || ts.isBreakOrContinueStatement(p)) return false;
  if (ts.isQualifiedName(p) || ts.isMetaProperty(p)) return false;
  return !inType(id);
}

/** Every name the file declares anywhere: a reference to anything else is to a global. */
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
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

const MAIN_GUARD = /process\.argv\[1\]\s*===?\s*fileURLToPath\(\s*import\.meta\.url\s*\)|fileURLToPath\(\s*import\.meta\.url\s*\)\s*===?\s*process\.argv\[1\]|^import\.meta\.main$/;

/** What a module reaches that code under test may not. */
export function reaches(text: string, fileName = 'module.ts'): Reach[] {
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, /\.[cm]?jsx?$/.test(fileName) ? ts.ScriptKind.JS : ts.ScriptKind.TS);
  const out: Reach[] = [];
  const test = isTestPath(fileName);
  const declared = declaredNames(sf);
  const global = (id: ts.Identifier) => !declared.has(id.text);
  const nodeImports = new Set<string>(); // local names bound to a node: module (namespace, default or named)
  const childImports = new Set<string>(); // local names bound to child_process (the module, or one of its functions)
  const relativeImports = new Set<string>(); // local names bound by an import from a relative path
  const add = (n: ts.Node, what: string) => out.push({ line: sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1, what });
  const inMain = (n: ts.Node) => {
    if (test) return false;
    for (let p: ts.Node | undefined = n.parent; p; p = p.parent) if (ts.isIfStatement(p) && MAIN_GUARD.test(p.expression.getText(sf).replace(/\s+/g, ' ').trim()) && n.end <= p.thenStatement.end) return true;
    return false;
  };
  const checkModule = (n: ts.Node, spec: string) => {
    const m = moduleName(spec);
    if (FORBIDDEN_MODULES.has(m)) add(n, `the ${spec} module`);
    if (m === 'test' && !test) add(n, 'node:test outside a test');
  };
  for (const st of sf.statements) {
    if (ts.isImportDeclaration(st) && ts.isStringLiteral(st.moduleSpecifier)) {
      const spec = st.moduleSpecifier.text;
      checkModule(st, spec);
      const names: string[] = [];
      const c = st.importClause;
      if (c?.name) names.push(c.name.text);
      if (c?.namedBindings) {
        if (ts.isNamespaceImport(c.namedBindings)) names.push(c.namedBindings.name.text);
        else for (const e of c.namedBindings.elements) {
          names.push(e.name.text);
          if ((e.propertyName ?? e.name).text === 'createRequire') add(e, 'createRequire');
        }
      }
      for (const x of names) (spec.startsWith('node:') || /^[a-z_]+$/.test(spec) ? nodeImports : spec.startsWith('.') ? relativeImports : new Set<string>()).add(x);
      if (moduleName(spec) === 'child_process') for (const x of names) childImports.add(x);
    }
  }
  const rootOf = (e: ts.Expression): ts.Expression => {
    let r = e;
    while (ts.isPropertyAccessExpression(r) || ts.isElementAccessExpression(r) || ts.isParenthesizedExpression(r) || ts.isNonNullExpression(r) || ts.isAsExpression(r)) r = (r as { expression: ts.Expression }).expression;
    return r;
  };
  const visit = (n: ts.Node): void => {
    if (ts.isWithStatement(n)) add(n, 'a with statement');
    if (ts.isStringLiteralLike(n) && PLACES.test(n.text) && !ts.isImportDeclaration(n.parent)) add(n, `a string naming ${PLACES.exec(n.text)![0].trim()}`);
    if (ts.isIdentifier(n) && isReference(n) && global(n)) {
      const t = n.text;
      const p = n.parent;
      if (t === 'process' && !inMain(n)) {
        if (ts.isPropertyAccessExpression(p) && p.expression === n) {
          if (!PROCESS_OK.has(p.name.text)) add(p, `process.${p.name.text}`);
        } else if (ts.isElementAccessExpression(p) && p.expression === n) add(p, 'a computed member of process');
        else add(n, 'process itself');
      }
      if (GLOBAL_OBJECTS.has(t)) add(n, t);
      if (t === 'eval' || t === 'Function' || t === 'Reflect' || t === 'WebAssembly') add(n, t);
      if (t === 'Symbol' && ts.isPropertyAccessExpression(p) && p.expression === n && (p.name.text === 'for' || p.name.text === 'keyFor')) add(p, `Symbol.${p.name.text}`);
      if (t === 'Symbol' && ts.isElementAccessExpression(p) && p.expression === n) add(p, 'a computed member of Symbol');
      if (t === 'require' && ts.isCallExpression(p) && p.expression === n) {
        const a = p.arguments[0];
        if (!a || !ts.isStringLiteralLike(a)) add(p, 'require of a name that is not a plain string');
        else checkModule(p, a.text);
      }
    }
    if (ts.isCallExpression(n) && n.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const a = n.arguments[0];
      if (!a || !ts.isStringLiteralLike(a)) add(n, 'import() of a name that is not a plain string');
      else checkModule(n, a.text);
    }
    if (ts.isPropertyAccessExpression(n) && !inType(n)) {
      const name = n.name.text;
      if (SHARED.has(name)) add(n, `.${name}`);
      if (SNIFF.has(name)) add(n, `.${name}`);
      if (name === 'constructor' && !(ts.isPropertyAccessExpression(n.parent) && n.parent.expression === n && n.parent.name.text === 'name')) add(n, '.constructor');
    }
    if (ts.isElementAccessExpression(n) && ts.isStringLiteralLike(n.argumentExpression) && (SHARED.has(n.argumentExpression.text) || SNIFF.has(n.argumentExpression.text) || n.argumentExpression.text === 'constructor')) add(n, `['${n.argumentExpression.text}']`);
    // Assignments: to a member of a built-in or a Node module, or to a name the file never declares.
    const target = ts.isBinaryExpression(n) && n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && n.operatorToken.kind <= ts.SyntaxKind.LastAssignment ? n.left : ts.isDeleteExpression(n) ? n.expression : null;
    if (target) {
      if (ts.isIdentifier(target) && global(target) && !inMain(n)) add(n, `an assignment to ${target.text}, which the file never declares`);
      if (ts.isPropertyAccessExpression(target) || ts.isElementAccessExpression(target)) {
        const r = rootOf(target);
        if (ts.isIdentifier(r) && ((BUILTINS.has(r.text) && global(r) && !(r.text === 'process' && ts.isPropertyAccessExpression(r.parent) && (r.parent as ts.PropertyAccessExpression).name.text === 'env')) || nodeImports.has(r.text)) && !(r.text === 'process' && inMain(n))) add(n, `an assignment to a member of ${r.text}`);
      }
    }
    // Timers given code as a string.
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && /^set(Timeout|Interval|Immediate)$/.test(n.expression.text) && n.arguments[0] && (ts.isStringLiteralLike(n.arguments[0]) || ts.isTemplateExpression(n.arguments[0]) || ts.isBinaryExpression(n.arguments[0]))) add(n, `${n.expression.text} given a string`);
    // The source text of an imported function.
    if (test && ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === 'toString' && n.arguments.length === 0 && ts.isIdentifier(n.expression.expression) && relativeImports.has(n.expression.expression.text)) add(n, `the source text of ${n.expression.expression.text}`);
    if (test && ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'String' && n.arguments[0] && ts.isIdentifier(n.arguments[0]) && relativeImports.has(n.arguments[0].text)) add(n, `the source text of ${n.arguments[0].text}`);
    // Other processes.
    if (ts.isCallExpression(n)) {
      const callee = n.expression;
      const name = ts.isIdentifier(callee) && childImports.has(callee.text) ? callee.text : ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && childImports.has(callee.expression.text) ? callee.name.text : '';
      if (CHILD_CALLS.has(name) || (name && ts.isIdentifier(callee))) {
        const a = n.arguments[0];
        const execPath = a && ts.isPropertyAccessExpression(a) && a.getText(sf) === 'process.execPath';
        if (name === 'exec' || name === 'execSync') add(n, `${name}, a shell command line`);
        else if (!a || !(ts.isStringLiteralLike(a) && COMMANDS.has(a.text)) && !execPath) add(n, `${name} of ${a ? (ts.isStringLiteralLike(a) ? `'${a.text}'` : 'a command the rule cannot read') : 'nothing'}`);
        const args = n.arguments[1];
        if (execPath && args && ts.isArrayLiteralExpression(args)) {
          for (const e of args.elements) if (ts.isStringLiteralLike(e) && INLINE_FLAGS.test(e.text)) add(e, `node given ${e.text}`);
        } else if (execPath) add(n, 'node started with arguments the rule cannot read');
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
