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
  const add = (start: number, end: number, replacement: string, label: string, behavioural = true) => out.push({ start, end, replacement, label, behavioural });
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

export const apply = (text: string, m: Mutant) => text.slice(0, m.start) + m.replacement + text.slice(m.end);

/** At most `cap` of them, spread evenly over the file, the same ones every time. */
export function sample<T>(xs: readonly T[], cap: number): T[] {
  if (xs.length <= cap) return [...xs];
  const step = xs.length / cap;
  return Array.from({ length: cap }, (_, i) => xs[Math.floor(i * step)]!);
}

/** The tests a file declares and what each does that can make it weaker, read from its syntax. */
export interface TestFacts {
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
  let earlyReturns = 0;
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
    const scan = (x: ts.Node, depth: number): void => {
      if (testCall(x)) return visit(x, isSuite ? `${title} > ` : `${title} > `);
      if (ts.isReturnStatement(x) && depth === 0 && !isSuite) earlyReturns++;
      if (ctxName && ts.isCallExpression(x) && ts.isPropertyAccessExpression(x.expression) && ['skip', 'todo'].includes(x.expression.name.text) && x.expression.expression.getText(sf) === ctxName) innerSkip = true;
      ts.forEachChild(x, (c) => scan(c, depth + (ts.isFunctionLike(c) ? 1 : 0)));
    };
    if (fn) {
      if (ts.isBlock(fn.body)) fn.body.statements.forEach((st) => scan(st, 0));
      else scan(fn.body, 0);
    }
    if (!isSuite) (t.mod || optParked || innerSkip || !fn ? parked : live).push(title);
    else if (t.mod || optParked) parked.push(title);
  };
  visit(sf, '');
  return { live, parked, earlyReturns };
}

/** Relative imports a module makes, as written. */
export function importsOf(text: string): string[] {
  return ts.preProcessFile(text, true, true).importedFiles.map((f) => f.fileName).filter((f) => f.startsWith('.'));
}
