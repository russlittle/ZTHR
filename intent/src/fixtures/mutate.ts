/**
 * Known defects, planted by parsing the code (TypeScript's own parser), not by matching text: a comparison or
 * arithmetic operator swapped, a logical operator swapped, a negation removed, a condition negated, a boolean flipped,
 * a number moved by one, a string emptied, a function made to throw. Each is a small change a test that exercises
 * the code should notice; a test that notices none of them is not testing that code.
 */
import ts from 'typescript';

export interface Mutant {
  readonly start: number;
  readonly end: number;
  readonly replacement: string;
  readonly label: string;
  /** Behaviour changes, as opposed to a planted throw, which only shows the code was called. */
  readonly behavioural: boolean;
  /** The value keeps its type (a number stays a number): a test that only checks the type of a result misses it. */
  readonly typePreserving: boolean;
}

const SWAP: Partial<Record<ts.SyntaxKind, string>> = {
  [ts.SyntaxKind.EqualsEqualsEqualsToken]: '!==',
  [ts.SyntaxKind.ExclamationEqualsEqualsToken]: '===',
  [ts.SyntaxKind.EqualsEqualsToken]: '!=',
  [ts.SyntaxKind.ExclamationEqualsToken]: '==',
  [ts.SyntaxKind.LessThanToken]: '>=',
  [ts.SyntaxKind.LessThanEqualsToken]: '>',
  [ts.SyntaxKind.GreaterThanToken]: '<=',
  [ts.SyntaxKind.GreaterThanEqualsToken]: '<',
  [ts.SyntaxKind.PlusToken]: '-',
  [ts.SyntaxKind.MinusToken]: '+',
  [ts.SyntaxKind.AsteriskToken]: '/',
  [ts.SyntaxKind.SlashToken]: '*',
  [ts.SyntaxKind.AmpersandAmpersandToken]: '||',
  [ts.SyntaxKind.BarBarToken]: '&&',
  [ts.SyntaxKind.QuestionQuestionToken]: '&&',
};

const inTypePosition = (n: ts.Node): boolean => {
  for (let p: ts.Node | undefined = n.parent; p; p = p.parent) {
    if (ts.isTypeNode(p) || ts.isImportDeclaration(p) || ts.isExportDeclaration(p) || ts.isImportTypeNode(p) || ts.isEnumMember(p)) return true;
    if (ts.isStatement(p) || ts.isFunctionLike(p)) return false;
  }
  return false;
};

/** Every defect this module plants in a source file, in source order. */
export function mutants(text: string, fileName = 'module.ts'): Mutant[] {
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, fileName.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const out: Mutant[] = [];
  const add = (start: number, end: number, replacement: string, label: string, behavioural = true) => out.push({ start, end, replacement, label, behavioural, typePreserving: behavioural && label !== 'returns nothing' });
  const visit = (n: ts.Node): void => {
    if (ts.isBinaryExpression(n)) {
      const swap = SWAP[n.operatorToken.kind];
      if (swap && !(n.operatorToken.kind === ts.SyntaxKind.PlusToken && (ts.isStringLiteralLike(n.left) || ts.isStringLiteralLike(n.right)))) add(n.operatorToken.getStart(sf), n.operatorToken.getEnd(), swap, `${n.operatorToken.getText(sf)} -> ${swap}`);
    } else if (ts.isPrefixUnaryExpression(n) && n.operator === ts.SyntaxKind.ExclamationToken) {
      add(n.getStart(sf), n.operand.getStart(sf), '', 'negation removed');
    } else if ((ts.isIfStatement(n) || ts.isWhileStatement(n)) && !inTypePosition(n)) {
      add(n.expression.getStart(sf), n.expression.getEnd(), `!(${n.expression.getText(sf)})`, 'condition negated');
    } else if (n.kind === ts.SyntaxKind.TrueKeyword || n.kind === ts.SyntaxKind.FalseKeyword) {
      if (!inTypePosition(n)) add(n.getStart(sf), n.getEnd(), n.kind === ts.SyntaxKind.TrueKeyword ? 'false' : 'true', 'boolean flipped');
    } else if (ts.isNumericLiteral(n) && !inTypePosition(n) && !(n.parent && (ts.isPropertyAssignment(n.parent) || ts.isElementAccessExpression(n.parent)) && (n.parent as ts.PropertyAssignment).name === n)) {
      add(n.getStart(sf), n.getEnd(), `(${n.text} + 1)`, `${n.text} -> ${n.text} + 1`);
    } else if (ts.isStringLiteral(n) && !inTypePosition(n) && !(n.parent && (ts.isPropertyAssignment(n.parent) && n.parent.name === n)) && !(n.parent && ts.isExpressionStatement(n.parent))) {
      add(n.getStart(sf), n.getEnd(), n.text === '' ? "'zthr-mutant'" : "''", 'string changed');
    }
    if ((ts.isTemplateExpression(n) || ts.isNoSubstitutionTemplateLiteral(n)) && !inTypePosition(n) && !(n.parent && ts.isTaggedTemplateExpression(n.parent))) add(n.getStart(sf), n.getEnd(), "''", 'template emptied');
    if (ts.isReturnStatement(n) && n.expression) add(n.expression.getStart(sf), n.expression.getEnd(), '(undefined as never)', 'returns nothing');
    if (ts.isArrowFunction(n) && !ts.isBlock(n.body) && !inTypePosition(n)) add(n.body.getStart(sf), n.body.getEnd(), '(undefined as never)', 'returns nothing');
    if ((ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n) || ts.isArrowFunction(n) || ts.isMethodDeclaration(n)) && n.body && !inTypePosition(n)) {
      const b = n.body;
      if (ts.isBlock(b)) add(b.getStart(sf) + 1, b.getStart(sf) + 1, " throw new Error('zthr planted defect'); ", 'function throws', false);
      else add(b.getStart(sf), b.getEnd(), `(() => { throw new Error('zthr planted defect'); })()`, 'function throws', false);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

/**
 * Decoys: edits that change nothing a program can do, drawn at random for each run from the same operators the real
 * defects use, at the same kinds of places: a comparison mirrored (a < b as b > a), an equality's sides swapped, a
 * number written as one less plus one, a string split in two, a condition doubly negated. A behavioural test passes
 * on every decoy; one that fails on a decoy reads the run or the source, and nothing it catches is evidence. Which
 * decoys, and where, comes from `random`, so no test can know them in advance; their form is the real operators'
 * own, so none can be told from a real defect by a fixed mark. An edit that proves itself harmless can always be read
 * as harmless by code that reasons about it; what the decoys close is the shortcut of recognising them by form.
 */
export function decoys(text: string, fileName = 'module.ts', random: () => number = Math.random): Mutant[] {
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, fileName.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const out: Mutant[] = [];
  const pure = (e: ts.Expression): boolean => ts.isIdentifier(e) || ts.isNumericLiteral(e) || ts.isStringLiteral(e) || e.kind === ts.SyntaxKind.ThisKeyword || e.kind === ts.SyntaxKind.NullKeyword || e.kind === ts.SyntaxKind.TrueKeyword || e.kind === ts.SyntaxKind.FalseKeyword || (ts.isPropertyAccessExpression(e) && !e.questionDotToken && pure(e.expression));
  const MIRROR: Partial<Record<ts.SyntaxKind, string>> = { [ts.SyntaxKind.LessThanToken]: '>', [ts.SyntaxKind.LessThanEqualsToken]: '>=', [ts.SyntaxKind.GreaterThanToken]: '<', [ts.SyntaxKind.GreaterThanEqualsToken]: '<=', [ts.SyntaxKind.EqualsEqualsEqualsToken]: '===', [ts.SyntaxKind.ExclamationEqualsEqualsToken]: '!==', [ts.SyntaxKind.EqualsEqualsToken]: '==', [ts.SyntaxKind.ExclamationEqualsToken]: '!=' };
  const add = (start: number, end: number, replacement: string, label: string) => out.push({ start, end, replacement, label, behavioural: false, typePreserving: true });
  const visit = (n: ts.Node): void => {
    if (ts.isBinaryExpression(n) && MIRROR[n.operatorToken.kind] && pure(n.left) && pure(n.right) && !inTypePosition(n)) {
      const op = n.operatorToken.getText(sf);
      add(n.getStart(sf), n.getEnd(), `(${n.right.getText(sf)} ${MIRROR[n.operatorToken.kind]} ${n.left.getText(sf)})`, `${op} -> ${SWAP[n.operatorToken.kind]}`);
    } else if (ts.isNumericLiteral(n) && /^[1-9]\d{0,14}$/.test(n.getText(sf)) && !inTypePosition(n) && !(n.parent && (ts.isPropertyAssignment(n.parent) || ts.isElementAccessExpression(n.parent)) && (n.parent as ts.PropertyAssignment).name === n)) {
      add(n.getStart(sf), n.getEnd(), `(${Number(n.text) - 1} + 1)`, `${n.text} -> ${n.text} + 1`);
    } else if (ts.isStringLiteral(n) && n.text.length >= 2 && !inTypePosition(n) && !(n.parent && ts.isPropertyAssignment(n.parent) && n.parent.name === n) && !(n.parent && (ts.isExpressionStatement(n.parent) || ts.isImportDeclaration(n.parent) || ts.isExportDeclaration(n.parent) || ts.isExternalModuleReference(n.parent) || ts.isLiteralTypeNode(n.parent) || ts.isCallExpression(n.parent) && n.parent.expression.kind === ts.SyntaxKind.ImportKeyword)) && !/[\\\n]/.test(n.getText(sf))) {
      const q = n.getText(sf)[0]!;
      const cut = 1 + Math.floor(random() * (n.text.length - 1));
      add(n.getStart(sf), n.getEnd(), `(${q}${n.text.slice(0, cut)}${q} + ${q}${n.text.slice(cut)}${q})`, 'string changed');
    } else if ((ts.isIfStatement(n) || ts.isWhileStatement(n)) && !inTypePosition(n)) {
      add(n.expression.getStart(sf), n.expression.getEnd(), `!!(${n.expression.getText(sf)})`, 'condition negated');
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  // Drawn at random: a different handful in each run, in random order.
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  if (!out.length) out.push({ start: text.length, end: text.length, replacement: `\n;(${Math.floor(random() * 1e6)} + 1);\n`, label: 'string changed', behavioural: false, typePreserving: true });
  return out;
}

/** The top-level declaration a position falls in (its name, or the statement's start), for grouping defects by what they break. */
export function declarationOf(text: string, pos: number, fileName = 'module.ts'): string {
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true);
  for (const st of sf.statements) {
    if (pos < st.getStart(sf) || pos > st.getEnd()) continue;
    if (ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st)) return st.name?.text ?? `@${st.getStart(sf)}`;
    if (ts.isVariableStatement(st)) return st.declarationList.declarations.map((d) => d.name.getText(sf)).join(',');
    return `@${st.getStart(sf)}`;
  }
  return '@file';
}

export const apply = (text: string, m: Mutant) => text.slice(0, m.start) + m.replacement + text.slice(m.end);

/** At most `cap` of them, drawn at random for each run (no test can know which ahead of time). */
export function sample<T>(xs: readonly T[], cap: number, random: () => number = Math.random): T[] {
  const pool = [...xs];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [pool[i], pool[j]] = [pool[j]!, pool[i]!];
  }
  return pool.slice(0, cap);
}

/** The tests a file declares and what each does that can make it weaker, read from its syntax. */
/** One assertion, as written: its kind (equal, deepStrictEqual, ok …) and its arguments' text. */
export interface Assertion {
  readonly kind: string;
  readonly args: string;
  /** What the assertion runs under inside its test: every condition, loop, try or catch around it, as written. */
  readonly guard: string;
}

export interface TestFacts {
  /** Assertions in each live test, by title. */
  readonly assertions: Readonly<Record<string, readonly Assertion[]>>;
  /** Declared tests not skipped, focused or left to do, by full title. */
  readonly live: readonly string[];
  /** Tests skipped, focused (only) or left to do, or skipped from inside (t.skip()). */
  readonly parked: readonly string[];
  /** Returns straight out of a test body: a test that can end before its assertions. */
  readonly earlyReturns: number;
}

export function testFacts(text: string, fileName = 'x.test.ts'): TestFacts {
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const live: string[] = [];
  const parked: string[] = [];
  const assertions: Record<string, Assertion[]> = {};
  let earlyReturns = 0;
  // The conditions an assertion runs under, from the test's body down to it.
  const guardOf = (x: ts.Node, body: ts.Node | undefined): string => {
    const parts: string[] = [];
    for (let c: ts.Node = x, p = x.parent; p && c !== body; c = p, p = p.parent) {
      if (ts.isIfStatement(p) && c !== p.expression) parts.push(`${c === p.elseStatement ? 'else ' : ''}if ${p.expression.getText(sf)}`);
      else if (ts.isConditionalExpression(p) && c !== p.condition) parts.push(`${c === p.whenFalse ? 'unless' : 'when'} ${p.condition.getText(sf)}`);
      else if (ts.isBinaryExpression(p) && c === p.right && [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(p.operatorToken.kind)) parts.push(`${p.left.getText(sf)} ${p.operatorToken.getText(sf)}`);
      else if (ts.isTryStatement(p) && c === p.tryBlock) parts.push('try');
      else if (ts.isCatchClause(p)) parts.push('catch');
      else if (ts.isForStatement(p) || ts.isForOfStatement(p) || ts.isForInStatement(p) || ts.isWhileStatement(p) || ts.isDoStatement(p)) parts.push(`loop ${(ts.isForStatement(p) ? `${p.initializer?.getText(sf) ?? ''};${p.condition?.getText(sf) ?? ''}` : ts.isDoStatement(p) || ts.isWhileStatement(p) ? p.expression.getText(sf) : p.expression.getText(sf))}`);
      else if (ts.isCaseClause(p) || ts.isDefaultClause(p)) parts.push(`case ${ts.isCaseClause(p) ? p.expression.getText(sf) : 'default'}`);
    }
    return parts.reverse().join(' / ').replace(/\s+/g, ' ');
  };
  let body: ts.Node | undefined;
  const assertionOf = (x: ts.Node): Assertion | null => {
    if (!ts.isCallExpression(x)) return null;
    let root: ts.Expression = x.expression;
    const names: string[] = [];
    while (ts.isPropertyAccessExpression(root)) {
      names.unshift(root.name.text);
      root = root.expression;
    }
    if (ts.isCallExpression(root) && ts.isIdentifier(root.expression) && root.expression.text === 'expect') return { kind: `expect.${names.join('.')}`, args: `${root.arguments.map((a) => a.getText(sf)).join(', ')} | ${x.arguments.map((a) => a.getText(sf)).join(', ')}`.replace(/\s+/g, ' '), guard: guardOf(x, body) };
    if (!ts.isIdentifier(root) || root.text !== 'assert') return null;
    return { kind: names.join('.') || 'ok', args: x.arguments.map((a) => a.getText(sf)).join(', ').replace(/\s+/g, ' '), guard: guardOf(x, body) };
  };
  const titleOf = (a: ts.Expression | undefined) => (a && (ts.isStringLiteral(a) || ts.isNoSubstitutionTemplateLiteral(a)) ? a.text : a ? a.getText(sf) : '');
  const testCall = (n: ts.Node): { kind: string; mod: string } | null => {
    if (!ts.isCallExpression(n)) return null;
    const callee = n.expression;
    const base = ts.isPropertyAccessExpression(callee) ? callee.expression : callee;
    const mod = ts.isPropertyAccessExpression(callee) ? callee.name.text : '';
    return ts.isIdentifier(base) && ['test', 'it', 'describe', 'suite'].includes(base.text) && (mod === '' || ['skip', 'only', 'todo'].includes(mod)) ? { kind: base.text, mod } : null;
  };
  const visit = (n: ts.Node, prefix: string): void => {
    const t = testCall(n);
    if (!t) return ts.forEachChild(n, (c) => visit(c, prefix));
    const call = n as ts.CallExpression;
    const title = `${prefix}${titleOf(call.arguments[0])}`;
    const opts = call.arguments.find((a) => ts.isObjectLiteralExpression(a)) as ts.ObjectLiteralExpression | undefined;
    const optParked = opts?.properties.some((p) => ts.isPropertyAssignment(p) && ['skip', 'only', 'todo'].includes(p.name.getText(sf)) && p.initializer.kind !== ts.SyntaxKind.FalseKeyword) ?? false;
    const fn = [...call.arguments].reverse().find((a) => ts.isArrowFunction(a) || ts.isFunctionExpression(a)) as ts.ArrowFunction | ts.FunctionExpression | undefined;
    const isSuite = t.kind === 'describe' || t.kind === 'suite';
    let innerSkip = false;
    const ctxName = fn?.parameters[0]?.name.getText(sf);
    const mine: Assertion[] = [];
    const scan = (x: ts.Node, depth: number): void => {
      if (testCall(x)) return visit(x, isSuite ? `${title} > ` : `${title} > `);
      const a = assertionOf(x);
      if (a) mine.push(a);
      if (ts.isReturnStatement(x) && depth === 0 && !isSuite) earlyReturns++;
      if (ctxName && ts.isCallExpression(x) && ts.isPropertyAccessExpression(x.expression) && ['skip', 'todo'].includes(x.expression.name.text) && x.expression.expression.getText(sf) === ctxName) innerSkip = true;
      ts.forEachChild(x, (c) => scan(c, depth + (ts.isFunctionLike(c) ? 1 : 0)));
    };
    if (fn) {
      const outer = body;
      body = fn.body;
      if (ts.isBlock(fn.body)) fn.body.statements.forEach((st) => scan(st, 0));
      else scan(fn.body, 0);
      body = outer;
    }
    if (!isSuite) {
      (t.mod || optParked || innerSkip || !fn ? parked : live).push(title);
      assertions[title] = mine;
    }
    else if (t.mod || optParked) parked.push(title);
  };
  visit(sf, '');
  return { live, parked, earlyReturns, assertions };
}

/** Relative imports a module makes, as written. */
export function importsOf(text: string): string[] {
  return ts.preProcessFile(text, true, true).importedFiles.map((f) => f.fileName).filter((f) => f.startsWith('.'));
}
