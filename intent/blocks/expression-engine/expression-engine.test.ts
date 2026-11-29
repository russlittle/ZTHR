import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  compile, evaluate, references, render, resolve, resolveDeep, compileTemplate,
  ExpressionSyntaxError, ExpressionRuntimeError, ExpressionLimitError, ExpressionForbidden,
} from './index.ts';

const ev = (s: string, ctx: unknown = {}) => evaluate(s, ctx);

test('arithmetic and precedence', () => {
  assert.equal(ev('1 + 2 * 3'), 7);
  assert.equal(ev('(1 + 2) * 3'), 9);
  assert.equal(ev('2 ** 3 ** 2'), 512);
  assert.equal(ev('10 % 4'), 2);
  assert.equal(ev('-3 + 5'), 2);
});

test('strings, concatenation and comparison', () => {
  assert.equal(ev('"a" + "b" + 1'), 'ab1');
  assert.equal(ev('"abc" < "abd"'), true);
  assert.equal(ev('1 === 1 && 2 !== 3'), true);
});

test('logic operators return operands', () => {
  assert.equal(ev('0 || "x"'), 'x');
  assert.equal(ev('"a" && "b"'), 'b');
  assert.equal(ev('null ?? 5'), 5);
  assert.equal(ev('0 ?? 5'), 0);
  assert.equal(ev('true ? 1 : 2'), 1);
});

test('context lookup, member access and optional chaining', () => {
  const ctx = { user: { name: 'Ada', tags: ['a', 'b'] } };
  assert.equal(ev('user.name', ctx), 'Ada');
  assert.equal(ev('user.tags[1]', ctx), 'b');
  assert.equal(ev('user.missing?.x', ctx), undefined);
  assert.equal(ev('user.tags.length', ctx), 2);
  assert.throws(() => ev('user.missing.x', ctx), ExpressionRuntimeError);
});

test('array methods with arrow functions', () => {
  assert.deepEqual(ev('[1,2,3].map(x => x * 2)'), [2, 4, 6]);
  assert.deepEqual(ev('[1,2,3,4].filter(x => x % 2 === 0)'), [2, 4]);
  assert.equal(ev('[1,2,3].reduce((a, b) => a + b, 0)'), 6);
  assert.equal(ev('[3,1,2].sort().join("-")'), '1-2-3');
  assert.equal(ev('[1,2,3].some(x => x > 2)'), true);
  assert.equal(ev('[1,2,3].every(x => x > 2)'), false);
});

test('string methods and builtins', () => {
  assert.equal(ev('"Hello".toUpperCase()'), 'HELLO');
  assert.deepEqual(ev('"a,b".split(",")'), ['a', 'b']);
  assert.equal(ev('sum([1,2,3])'), 6);
  assert.equal(ev('Math.max(1, 5, 3)'), 5);
  assert.equal(ev('len("héllo")'), 5);
  assert.deepEqual(ev('range(3)'), [0, 1, 2]);
  assert.equal(ev('(3.14159).toFixed(2)'), '3.14');
});

test('object literals and keys', () => {
  assert.deepEqual(ev('{ a: 1, "b": 2 }'), { a: 1, b: 2 });
  assert.deepEqual(ev('keys({ x: 1, y: 2 })'), ['x', 'y']);
});

test('now() uses the injected clock', () => {
  assert.equal(evaluate('now()', {}, { now: () => 0 }), '1970-01-01T00:00:00.000Z');
});

test('hostile: prototype and constructor access refused', () => {
  assert.throws(() => ev('x.constructor', { x: {} }), ExpressionForbidden);
  assert.throws(() => ev('x.__proto__', { x: {} }), ExpressionForbidden);
  assert.throws(() => ev('"a".constructor.constructor("return 1")()'), ExpressionForbidden);
  assert.throws(() => ev('x["constructor"]', { x: [] }), ExpressionForbidden);
  assert.throws(() => ev('{ __proto__: 1 }'), ExpressionForbidden);
});

test('hostile: host globals are not reachable', () => {
  assert.equal(ev('typeof_x', {}), undefined);
  assert.equal(ev('process'), undefined);
  assert.throws(() => evaluate('process', {}, { strict: true }), ExpressionRuntimeError);
  assert.throws(() => ev('this'), ExpressionSyntaxError);
  assert.throws(() => ev('new Date()'), ExpressionSyntaxError);
  assert.throws(() => ev('x = 1'), ExpressionSyntaxError);
});

test('hostile: class instances and functions in context are refused', () => {
  class Secret { v = 1; }
  assert.throws(() => ev('s.v', { s: new Secret() }), ExpressionForbidden);
  assert.throws(() => ev('f', { f: () => 1 }), ExpressionForbidden);
  assert.throws(() => ev('d.getTime()', { d: new Date(0) }), ExpressionForbidden);
});

test('methods are allow-listed, not prototype lookups', () => {
  assert.throws(() => ev('"a".anchor("x")'), ExpressionRuntimeError);
  assert.throws(() => ev('[1].constructor()'), ExpressionForbidden);
  assert.throws(() => ev('[1].push(2)'), ExpressionRuntimeError);
  assert.throws(() => ev('({}).hasOwnProperty("a")'), ExpressionRuntimeError);
});

test('limits: steps, memory, output, source length, exponent', () => {
  assert.throws(() => evaluate('range(1000).map(x => range(1000).length)', {}, { limits: { maxSteps: 5000 } }), ExpressionLimitError);
  assert.throws(() => ev('"x".repeat(1000000000)'), ExpressionLimitError);
  assert.throws(() => ev('2 ** 5000'), ExpressionLimitError);
  assert.throws(() => compile('1+' .repeat(3000) + '1'), ExpressionSyntaxError);
  assert.throws(() => render('{{ "ab".repeat(1000) }}', {}, { limits: { maxOutput: 100, maxSize: 5000 } }), ExpressionLimitError);
});

test('limits: nesting depth', () => {
  assert.throws(() => compile('('.repeat(200) + '1' + ')'.repeat(200)), (e) => e instanceof ExpressionSyntaxError || e instanceof ExpressionLimitError);
});

test('syntax errors carry a position', () => {
  try { compile('1 + * 2'); assert.fail('should throw'); } catch (e) {
    assert.ok(e instanceof ExpressionSyntaxError);
    assert.equal(e.at, 4);
  }
});

test('references lists free names, not arrow params', () => {
  assert.deepEqual(references('a + b.c + [1].map(x => x + d).length').sort(), ['a', 'b', 'd']);
  assert.deepEqual(references('Math.max(x, 1)'), ['x']);
});

test('templates render text and expressions', () => {
  assert.equal(render('Hi {{ name }}, you have {{ n + 1 }} items', { name: 'Ada', n: 2 }), 'Hi Ada, you have 3 items');
  assert.equal(render('{{ missing }}!', {}), '!');
  assert.equal(render('\\{{ literal }}', {}), '{{ literal }}');
  assert.equal(render('{{ { a: 1 }.a }}', {}), '1');
});

test('templates escape html when asked', () => {
  assert.equal(render('<p>{{ x }}</p>', { x: '<b>&"\'' }, { escape: 'html' }), '<p>&lt;b&gt;&amp;&quot;&#39;</p>');
  assert.equal(render('<p>{{ x }}</p>', { x: '<b>' }), '<p><b></p>');
});

test('template syntax errors', () => {
  assert.throws(() => compileTemplate('{{ }}'), ExpressionSyntaxError);
  assert.throws(() => compileTemplate('{{ 1 + '), ExpressionSyntaxError);
  assert.throws(() => compileTemplate('a {{ 1 + }} b'), ExpressionSyntaxError);
});

test('resolve keeps type for a single expression', () => {
  assert.equal(resolve('{{ 1 + 2 }}', {}), 3);
  assert.deepEqual(resolve('{{ items }}', { items: [1, 2] }), [1, 2]);
  assert.equal(resolve('n={{ 1 + 2 }}', {}), 'n=3');
});

test('resolveDeep walks JSON and drops dangerous keys', () => {
  const out = resolveDeep({ a: '{{ x }}', b: ['{{ x + 1 }}', 'plain'], n: 5 }, { x: 1 }) as Record<string, unknown>;
  assert.deepEqual(out, { a: 1, b: [2, 'plain'], n: 5 });
  const bad = JSON.parse('{"__proto__": {"p": 1}, "ok": 1}');
  const r = resolveDeep(bad, {}) as Record<string, unknown>;
  assert.equal(Object.getPrototypeOf(r), Object.prototype);
  assert.deepEqual(Object.keys(r), ['ok']);
});

test('caller functions return plain data only', () => {
  const functions = { double: (n: unknown) => (n as number) * 2, bad: () => new Date(0), evil: () => ({ __proto__: null, constructor: 1, ok: 1 }) };
  assert.equal(evaluate('double(4)', {}, { functions }), 8);
  assert.throws(() => evaluate('bad()', {}, { functions }), ExpressionForbidden);
  assert.deepEqual(evaluate('evil()', {}, { functions }), { ok: 1 });
});

test('result that is a function is refused', () => {
  assert.throws(() => ev('Math.max'), ExpressionRuntimeError);
});

test('evaluation is deterministic and context is not mutated', () => {
  const ctx = { list: [3, 1, 2] };
  assert.equal(ev('list.sort().join("")', ctx), '123');
  assert.deepEqual(ctx.list, [3, 1, 2]);
  assert.equal(ev('list.sort().join("")', ctx), ev('list.sort().join("")', ctx));
});

// ---------------------------------------------------------------------------------------------------------------
// Defects found by surviving mutants: each test below failed on the code as it stood.
// ---------------------------------------------------------------------------------------------------------------

test('defect: a request for NaN or negative units can neither poison nor credit the memory budget', () => {
  const limits = { maxMemory: 1000 };
  assert.throws(() => evaluate('[range(NaN), "x".repeat(900), "y".repeat(900)]', {}, { limits }), ExpressionLimitError);
  assert.throws(() => evaluate('["a".repeat(NaN), "x".repeat(900), "y".repeat(900)]', {}, { limits }), ExpressionLimitError);
  assert.throws(() => evaluate('["".padStart(-100000), "x".repeat(900), "y".repeat(900)]', {}, { limits }), ExpressionLimitError);
  assert.equal(evaluate('"ab".padStart(-5)', {}), 'ab');
  assert.equal(evaluate('"ab".padEnd(NaN)', {}), 'ab');
});

test('defect: range with a step too small to move the counter terminates', () => {
  assert.deepEqual(evaluate('range(1e15, 1e15 + 3)', {}), [1e15, 1e15 + 1, 1e15 + 2]);
  // 1e17 + 1 === 1e17 in a double: the old loop never advanced and filled the heap
  const out = evaluate('range(100000000000000000, 100000000000000016)', {}) as number[];
  assert.ok(out.length <= 16);
});

test('defect: a very long chain is a limit error, not a native stack overflow', () => {
  const chain = '1' + '+1'.repeat(30000);
  const big = { maxSourceLength: 100_000, maxSteps: 1e9 };
  assert.throws(() => evaluate(chain, {}, { limits: big }), ExpressionLimitError);
  assert.throws(() => render('{{ ' + chain + ' }}', {}), ExpressionLimitError);
  assert.throws(() => evaluate('x' + '.x'.repeat(30000), { x: {} }, { limits: big }), ExpressionLimitError);
  assert.throws(() => references(compile(chain, big)), ExpressionLimitError);
  assert.equal(evaluate('1' + '+1'.repeat(2000), {}), 2001);
});

test('defect: functions never escape inside lists or objects, and their internals are not readable', () => {
  assert.throws(() => evaluate('[x => x]', {}), ExpressionRuntimeError);
  assert.throws(() => evaluate('{ f: x => x }', {}), /contains a function/);
  assert.throws(() => evaluate('[1].concat(x => x)', {}), ExpressionRuntimeError);
  assert.throws(() => evaluate('[Math]', {}), ExpressionRuntimeError);
  assert.throws(() => evaluate('[sum]', {}), ExpressionRuntimeError);
  assert.throws(() => evaluate('[1].reduce((a, b) => a, x => x)', {}), ExpressionRuntimeError);
  assert.throws(() => render('{{ [x => x] }}', {}), /function cannot be shown/);
  assert.throws(() => render('{{ { m: Math } }}', {}), /function cannot be shown/);
  assert.equal(evaluate('[x => x][0].body', {}), undefined);
  assert.equal(evaluate('[x => x][0].params', {}), undefined);
  assert.equal(evaluate('[sum][0].impl', {}), undefined);
  assert.equal(evaluate('[sum][0].name', {}), undefined);
  assert.throws(() => evaluate('[x => x][0](7)', {}), ExpressionForbidden); // a list slot is not a method name
  assert.equal(evaluate('(x => x)(7)', {}), 7);
});

test('defect: elements read out of context lists are checked like any other value', () => {
  assert.throws(() => ev('l[0]', { l: [new Date(0)] }), ExpressionForbidden);
  assert.throws(() => ev('l[0]', { l: [() => 1] }), ExpressionForbidden);
  assert.equal(ev('l[1]', { l: [1, 'b'] }), 'b');
  assert.equal(ev('l[10]', { l: Array.from({ length: 12 }, (_, i) => i) }), 10);
  assert.equal(ev('l["01"]', { l: [1, 2] }), undefined);
  assert.equal(ev('"abc"["01"]'), undefined);
});

test('defect: a call takes at most 32 arguments', () => {
  const n = (k: number) => Array.from({ length: k }, (_, i) => i).join(',');
  assert.equal(ev(`max(${n(32)})`), 31);
  assert.throws(() => compile(`max(${n(33)})`), /too many arguments/);
  assert.throws(() => compile(`max(${n(34)})`), /too many arguments/);
});

// ---------------------------------------------------------------------------------------------------------------
// Behaviour pinned by the mutation work orders
// ---------------------------------------------------------------------------------------------------------------

const fails = (src: string, kind: new (...a: never[]) => Error, re: RegExp, ctx: unknown = {}, o: Parameters<typeof evaluate>[2] = {}) =>
  assert.throws(() => evaluate(src, ctx, o), (e: unknown) => e instanceof kind && re.test((e as Error).message), `${src} should fail with ${re}`);

test('lexer: string escapes, quotes and unicode', () => {
  assert.equal(ev(String.raw`"a\nb"`), 'a\nb');
  assert.equal(ev(String.raw`"a\tb"`), 'a\tb');
  assert.equal(ev(String.raw`"a\rb"`), 'a\rb');
  assert.equal(ev(String.raw`"a\\b"`), 'a\\b');
  assert.equal(ev(String.raw`"a\"b"`), 'a"b');
  assert.equal(ev(String.raw`"a\'b"`), "a'b");
  assert.equal(ev(String.raw`"a\0b"`), 'a\0b');
  assert.equal(ev(String.raw`'it\'s'`), "it's");
  assert.equal(ev(`'say "hi"'`), 'say "hi"');
  assert.equal(ev(`"it's"`), "it's");
  assert.equal(ev(String.raw`"\u0041\u00e9"`), 'A\u00e9');
  assert.equal(ev(String.raw`"\ud83d\ude00"`), '\ud83d\ude00');
  assert.equal(ev(String.raw`"\u0041BC"`), 'ABC');
  assert.equal(ev(String.raw`"\u00FF\uabcd"`), '\u00ff\uabcd');
  assert.equal(ev(String.raw`"x\u0041"`), 'xA');
  fails(String.raw`"\u004"`, ExpressionSyntaxError, /a bad \\u escape/);
  fails(String.raw`"\u004G"`, ExpressionSyntaxError, /a bad \\u escape/);
  assert.equal(ev(String.raw`"a\nb" + "c"`), 'a\nbc');
  fails(String.raw`"\u00zz"`, ExpressionSyntaxError, /^a bad \\u escape \(at position 1\)$/);
  fails(String.raw`"\u12"`, ExpressionSyntaxError, /a bad \\u escape/);
  fails(String.raw`"\x41"`, ExpressionSyntaxError, /^a bad escape \(at position 1\)$/);
  fails('"abc\\', ExpressionSyntaxError, /a bad escape/);
  fails('"abc', ExpressionSyntaxError, /^an unterminated string \(at position 0\)$/);
  fails("1 + 'abc", ExpressionSyntaxError, /^an unterminated string \(at position 4\)$/);
  fails('"', ExpressionSyntaxError, /unterminated/);
  fails('1 # 2', ExpressionSyntaxError, /^cannot read "#" \(at position 2\)$/);
});

test('lexer: numbers', () => {
  assert.equal(ev('123'), 123);
  assert.equal(ev('12.34'), 12.34);
  assert.equal(ev('.25'), 0.25);
  assert.equal(ev('5.'), 5);
  assert.equal(ev('1e3'), 1000);
  assert.equal(ev('1E-2'), 0.01);
  assert.equal(ev('1e+2'), 100);
  assert.equal(ev('2.5e1'), 25);
  assert.equal(ev('1.e2'), 100);
  assert.equal(ev('.5 + .5'), 1);
  assert.equal(ev('12e2'), 1200);
  assert.equal(ev('0.5'), 0.5);
  assert.equal(ev('a.b', { a: { b: 4 } }), 4);
  assert.equal(ev('[1.5, .5][1]'), 0.5);
  assert.equal(ev('true?.5:1'), 0.5);
  assert.equal(ev('false?.5:1'), 1);
  assert.equal(ev('x ?.5 : 1', { x: 1 }), 0.5);
  assert.equal(ev('x?.y', { x: { y: 3 } }), 3);
  assert.deepEqual(ev('{ 1.50: "a", 2: "b" }'), { '1.5': 'a', 2: 'b' });
  assert.equal(ev('$a + _b + c1', { $a: 1, _b: 2, c1: 3 }), 6);
  assert.equal(ev('  \t\n 7 \n'), 7);
});

test('operators: every symbol is recognised and means what it says', () => {
  assert.equal(ev('5 - 2'), 3);
  assert.equal(ev('6 / 4'), 1.5);
  assert.equal(ev('7 % 4'), 3);
  assert.equal(ev('2 * 3'), 6);
  assert.equal(ev('1 == 1'), true);
  assert.equal(ev('1 != 2'), true);
  assert.equal(ev('1 <= 1'), true);
  assert.equal(ev('2 >= 2'), true);
  assert.equal(ev('!true'), false);
  assert.equal(ev('!0'), true);
  assert.equal(ev('+"5"'), 5);
  assert.equal(ev('-"5"'), -5);
  assert.equal(ev('- -5'), 5);
  assert.equal(ev('!!"a"'), true);
  assert.equal(ev('1 < 2 === true'), true);
  assert.equal(ev('2 * 3 + 4 * 5'), 26);
  assert.equal(ev('10 - 4 - 3'), 3);
  assert.equal(ev('100 / 10 / 5'), 2);
  assert.equal(ev('1 < 2 == 2 > 1'), true);
  assert.equal(ev('null ?? 0 || 5'), 5);
  assert.equal(ev('1 || 0 && 0'), 1);
  assert.equal(ev('1 ? 2 ? 3 : 4 : 5'), 3);
  assert.equal(ev('0 ? 1 : 0 ? 2 : 3'), 3);
});

test('operator tokens inside strings are never operators', () => {
  assert.throws(() => compile('1 "+" 2'), ExpressionSyntaxError);
  assert.throws(() => compile('[1 "," 2]'), ExpressionSyntaxError);
  assert.throws(() => compile('(1 ")"'), ExpressionSyntaxError);
  assert.throws(() => compile('x "?" 1 : 2'), ExpressionSyntaxError);
  assert.deepEqual(ev('["+", ",", ")", "?", "["]'), ['+', ',', ')', '?', '[']);
});

test('syntax error messages and positions', () => {
  fails('1 + * 2', ExpressionSyntaxError, /^unexpected "\*" \(at position 4\)$/);
  fails('(1', ExpressionSyntaxError, /^expected \) \(at position 2\)$/);
  fails('1 +', ExpressionSyntaxError, /^the expression ends too soon \(at position 3\)$/);
  fails('', ExpressionSyntaxError, /^the expression ends too soon \(at position 0\)$/);
  fails('1 2', ExpressionSyntaxError, /^unexpected "2" \(at position 2\)$/);
  fails(')', ExpressionSyntaxError, /^unexpected "\)" \(at position 0\)$/);
  fails('a.', ExpressionSyntaxError, /^expected a property name \(at position 2\)$/);
  fails('a?.', ExpressionSyntaxError, /^expected a property name \(at position 3\)$/);
  fails('a?.+', ExpressionSyntaxError, /expected a property name/);
  fails('a.(', ExpressionSyntaxError, /expected a property name/);
  fails('[1 2]', ExpressionSyntaxError, /^expected \] /);
  fails('f(1 2)', ExpressionSyntaxError, /^expected \) /);
  fails('a[1', ExpressionSyntaxError, /^expected \] /);
  fails('a?.[1', ExpressionSyntaxError, /^expected \] /);
  fails('x ? 1', ExpressionSyntaxError, /^expected : /);
  fails('{ a: 1 b: 2 }', ExpressionSyntaxError, /^expected } /);
  fails('{ + }', ExpressionSyntaxError, /^expected a property name /);
  fails('{ "a" }', ExpressionSyntaxError, /^expected : /);
  fails('{ 1 }', ExpressionSyntaxError, /^expected : /);
  fails('{ [1] }', ExpressionSyntaxError, /^expected : /);
  fails('{ [1 }', ExpressionSyntaxError, /^expected \] /);
  assert.throws(() => compile('1 + 1', { maxSourceLength: 4 }), /^ExpressionSyntaxError|an expression may be at most 4 characters \(at position 0\)$/);
  assert.equal(compile('1 + 1', { maxSourceLength: 5 }).source, '1 + 1');
  assert.throws(() => compile('1 + 1', { maxSourceLength: 4 }), (e) => e instanceof ExpressionSyntaxError && /^an expression may be at most 4 characters \(at position 0\)$/.test((e as Error).message));
  assert.equal(new ExpressionSyntaxError('why', 3).message, 'why (at position 3)');
});

test('parser: nesting depth boundary and recovery', () => {
  assert.equal(compile('1', { maxDepth: 1 }).source, '1');
  assert.throws(() => compile('(1)', { maxDepth: 1 }), (e) => e instanceof ExpressionSyntaxError && /^the expression is nested too deeply/.test((e as Error).message));
  assert.equal(compile('(1)', { maxDepth: 2 }).source, '(1)');
  assert.throws(() => compile('((1))', { maxDepth: 2 }), /nested too deeply/);
  // siblings do not accumulate depth
  assert.equal(compile('[1,2,3,4,5,6]', { maxDepth: 2 }).source, '[1,2,3,4,5,6]');
  assert.equal(compile('f(1,2,3,4,5,6)', { maxDepth: 2 }).source, 'f(1,2,3,4,5,6)');
  assert.equal(compile('1+2+3+4', { maxDepth: 1 }).source, '1+2+3+4');
  assert.throws(() => compile('- - - 1', { maxDepth: 3 }), /nested too deeply/);
  assert.throws(() => compile('2 ** 2 ** 2 ** 2', { maxDepth: 3 }), /nested too deeply/);
  assert.equal(compile('- - 1', { maxDepth: 3 }).source, '- - 1');
  assert.throws(() => compileTemplate('{{ ((((1)))) }}', { maxDepth: 3 }), /nested too deeply/);
  assert.throws(() => compileTemplate('{{ ' + '('.repeat(50) + '1' + ')'.repeat(50) + ' }}'), /nested too deeply/);
  assert.equal(render('{{ (((1))) }}', {}, { limits: { maxDepth: 4 } }), '1');
});

test('parser: forbidden words and keys', () => {
  for (const w of ['this', 'new', 'delete', 'void', 'function', 'class', 'import', 'await', 'yield', 'var', 'let', 'const', 'return', 'throw', 'in', 'instanceof', 'typeof']) {
    fails(w, ExpressionSyntaxError, new RegExp(`^"${w}" is not allowed in an expression \\(at position 0\\)$`));
  }
  assert.equal(ev('x.new + x.in', { x: { new: 1, in: 2 } }), 3);
  for (const k of ['__proto__', 'constructor', 'prototype', '__defineGetter__', '__defineSetter__', '__lookupGetter__', '__lookupSetter__']) {
    fails(`x.${k}`, ExpressionForbidden, new RegExp(`^access to ${k} is not allowed$`), { x: {} });
    fails(`x["${k}"]`, ExpressionForbidden, /not allowed/, { x: [] });
    fails(k, ExpressionForbidden, new RegExp(`^access to ${k} is not allowed$`));
    fails(`{ ${k}: 1 }`, ExpressionForbidden, new RegExp(`^${k} cannot be a key$`));
    fails(`{ [ "${k}" ]: 1 }`, ExpressionForbidden, /cannot be a key/);
    fails(`x.${k}()`, ExpressionForbidden, new RegExp(`^calling ${k} is not allowed$`), { x: {} });
    fails(`"a".${k}()`, ExpressionForbidden, /not allowed/);
    const bad = JSON.parse(`{"${k}": 1, "ok": 2}`);
    assert.deepEqual(Object.keys(resolveDeep(bad, {}) as object), ['ok']);
    assert.deepEqual(Object.keys(evaluate('f()', {}, { functions: { f: () => bad } }) as object), ['ok']);
  }
  fails('x[[1]]', ExpressionRuntimeError, /^a property name must be text or a number$/, { x: {} });
  fails('x[true]', ExpressionRuntimeError, /property name must be text or a number/, { x: {} });
  fails('x[null]', ExpressionRuntimeError, /property name must be text or a number/, { x: {} });
  assert.equal(ev('x[1]', { x: { 1: 'one' } }), 'one');
  assert.equal(ev('x["a"]', { x: { a: 'A' } }), 'A');
});

test('literals', () => {
  assert.equal(ev('false'), false);
  assert.equal(ev('true'), true);
  assert.equal(ev('null'), null);
  assert.equal(ev('undefined'), undefined);
  assert.equal(evaluate('undefined', {}, { strict: true }), undefined);
  assert.equal(evaluate('[undefined, null][1]', {}, { strict: true }), null);
  assert.deepEqual(ev('[1, 2, ]'), [1, 2]);
  assert.deepEqual(ev('[]'), []);
  assert.deepEqual(ev('[1]'), [1]);
  assert.deepEqual(ev('{}'), {});
  assert.deepEqual(ev('{ a: 1, }'), { a: 1 });
  assert.deepEqual(ev('{ a: 1, b: 2 }'), { a: 1, b: 2 });
  assert.deepEqual(ev('{ a, b }', { a: 1, b: 2 }), { a: 1, b: 2 });
  assert.deepEqual(ev('{ a, b: 3 }', { a: 1 }), { a: 1, b: 3 });
  assert.deepEqual(ev('{ ["k" + 1]: 1 }'), { k1: 1 });
  assert.deepEqual(ev('{ [1]: 2 }'), { 1: 2 });
  assert.deepEqual(ev('{ a: undefined }'), { a: undefined });
  fails('{ [true]: 1 }', ExpressionRuntimeError, /^an object key must be text or a number$/);
  fails('{ [null]: 1 }', ExpressionRuntimeError, /an object key must be text or a number/);
  fails('{ [x]: 1 }', ExpressionRuntimeError, /an object key must be text or a number/);
  const o = ev('{ a: 1 }') as object;
  assert.deepEqual(Object.getOwnPropertyDescriptor(o, 'a'), { value: 1, writable: true, enumerable: true, configurable: true });
  assert.equal(Object.getPrototypeOf(o), Object.prototype);
});

test('arrow functions: parameters, scopes and misuse', () => {
  assert.equal(ev('(() => 5)()'), 5);
  assert.equal(ev('((a) => a + 1)(1)'), 2);
  assert.equal(ev('((a, b) => a * b)(3, 4)'), 12);
  assert.equal(ev('(a => a)(2)'), 2);
  assert.equal(ev('((a, b) => b)(1)'), undefined);
  assert.equal(ev('(x) + 1', { x: 1 }), 2);
  assert.equal(ev('(x)', { x: 1 }), 1);
  assert.equal(ev('(1 + 2) * 2'), 6);
  assert.throws(() => compile('(a b)'), (e) => e instanceof ExpressionSyntaxError && /^expected \) /.test((e as Error).message));
  assert.throws(() => compile('(a, b)'), (e) => e instanceof ExpressionSyntaxError && /^expected \) /.test((e as Error).message));
  assert.throws(() => compile('(1, 2)'), (e) => e instanceof ExpressionSyntaxError && /^expected \) /.test((e as Error).message));
  assert.throws(() => compile('(a,) => 1'), ExpressionSyntaxError);
  assert.throws(() => compile('(a => '), ExpressionSyntaxError);
  assert.throws(() => compile('(a, b'), ExpressionSyntaxError);
  assert.throws(() => compile('(a) 5'), ExpressionSyntaxError);
  assert.deepEqual(ev('[1, 2].map(a => a)', { a: 9 }), [1, 2]);
  assert.deepEqual(ev('[1, 2].map(x => [10, 20].map(y => x + y))'), [[11, 21], [12, 22]]);
  assert.deepEqual(ev('[1, 2].map(x => (y => x + y)(10))'), [11, 12]);
  assert.deepEqual(ev('["a", "b"].map((v, i) => v + i)'), ['a0', 'b1']);
  assert.deepEqual(ev('[5, 6].map(x => x + n)', { n: 1 }), [6, 7]);
  fails('[1].map(5)', ExpressionRuntimeError, /^a function was expected here$/);
  fails('[1].map(sum)', ExpressionRuntimeError, /a function was expected here/);
  fails('x()', ExpressionRuntimeError, /^that is not a function \(at position 1\)$/, { x: 5 });
  fails('1 + x()', ExpressionRuntimeError, /^that is not a function \(at position 5\)$/, { x: 5 });
  fails('x()', ExpressionRuntimeError, /not a function/, {});
  fails('x()', ExpressionRuntimeError, /not a function/, { x: null });
});

test('closure depth is bounded and restored after each call', () => {
  const rec = '(f => n => n === 0 ? 0 : f(f)(n - 1))';
  const c = compile(`${rec}(${rec})(3)`);
  assert.equal(evaluate(c, {}, { limits: { maxDepth: 4 } }), 0);
  assert.throws(() => evaluate(c, {}, { limits: { maxDepth: 3 } }), (e) => e instanceof ExpressionLimitError && /^functions nested too deeply$/.test((e as Error).message));
  assert.throws(() => ev('(f => f(f))(f => f(f))'), ExpressionLimitError);
  // many sequential calls do not accumulate depth
  assert.equal(evaluate('range(10).map(x => x).length', {}, { limits: { maxDepth: 4 } }), 10);
  assert.equal(evaluate('range(10).filter(x => x > 4).length', {}, { limits: { maxDepth: 4 } }), 5);
});

test('references: free names of every node type', () => {
  assert.deepEqual(references('[a, b]'), ['a', 'b']);
  assert.deepEqual(references('{ k: v }'), ['v']);
  assert.deepEqual(references('{ [k]: v }'), ['k', 'v']);
  assert.deepEqual(references('{ a }'), ['a']);
  assert.deepEqual(references('!a'), ['a']);
  assert.deepEqual(references('-a'), ['a']);
  assert.deepEqual(references('a && b'), ['a', 'b']);
  assert.deepEqual(references('a || b ?? c'), ['a', 'b', 'c']);
  assert.deepEqual(references('a + b'), ['a', 'b']);
  assert.deepEqual(references('c ? a : b'), ['a', 'b', 'c']);
  assert.deepEqual(references('x[i]'), ['i', 'x']);
  assert.deepEqual(references('x.y.z'), ['x']);
  assert.deepEqual(references('f(a, b)'), ['a', 'b', 'f']);
  assert.deepEqual(references('f?.(a)'), ['a', 'f']);
  assert.deepEqual(references('zed + alpha + mid'), ['alpha', 'mid', 'zed']);
  assert.deepEqual(references('a + a + a'), ['a']);
  assert.deepEqual(references('now() + undefined + Math.PI + sum([1])'), []);
  assert.deepEqual(references('xs.map((a, b) => a + b + c)'), ['c', 'xs']);
  assert.deepEqual(references('xs.map(a => a.map(b => b + a + z))'), ['xs', 'z']);
  assert.deepEqual(references(compile('beta + alpha')), ['alpha', 'beta']);
  assert.deepEqual(references('1 + "s" + true + null'), []);
  assert.deepEqual(references('[x => x][0]'), []);
});

test('limits: steps, size and memory boundaries', () => {
  assert.equal(evaluate('1 + 1', {}, { limits: { maxSteps: 3 } }), 2);
  assert.throws(() => evaluate('1 + 1', {}, { limits: { maxSteps: 2 } }), (e) => e instanceof ExpressionLimitError && /^more than 2 steps$/.test((e as Error).message));
  assert.equal(evaluate('"x".repeat(6)', {}, { limits: { maxSize: 6 } }), 'xxxxxx');
  assert.throws(() => evaluate('"x".repeat(7)', {}, { limits: { maxSize: 6 } }), (e) => e instanceof ExpressionLimitError && /^a string or list larger than 7$|^a string or list larger than 6$/.test((e as Error).message));
  assert.equal(evaluate('"abc"', {}, { limits: { maxMemory: 3 } }), 'abc');
  assert.throws(() => evaluate('"abc"', {}, { limits: { maxMemory: 2 } }), (e) => e instanceof ExpressionLimitError && /^more than 2 units of memory$/.test((e as Error).message));
  assert.throws(() => evaluate('"abc" + "def"', {}, { limits: { maxMemory: 5 } }), ExpressionLimitError);
  assert.throws(() => evaluate('[1,2,3,4]', {}, { limits: { maxMemory: 3 } }), ExpressionLimitError);
  assert.throws(() => evaluate('range(10)', {}, { limits: { maxSize: 5 } }), ExpressionLimitError);
  assert.equal((evaluate('range(5)', {}, { limits: { maxSize: 5 } }) as number[]).length, 5);
  assert.equal((evaluate('range(0, 10, 2)', {}, { limits: { maxSize: 5 } }) as number[]).length, 5);
  assert.equal((evaluate('range(5, 10)', {}, { limits: { maxSize: 5 } }) as number[]).length, 5);
  assert.equal((evaluate('range(10, 0, -2)', {}, { limits: { maxSize: 5 } }) as number[]).length, 5);
  assert.equal((evaluate('"a".padStart(10)', {}, { limits: { maxSize: 10 } }) as string).length, 10);
  assert.throws(() => evaluate('"a".padStart(11)', {}, { limits: { maxSize: 10 } }), ExpressionLimitError);
  assert.throws(() => evaluate('"a".padEnd(11)', {}, { limits: { maxSize: 10 } }), ExpressionLimitError);
  assert.equal((evaluate('"a".padEnd(10)', {}, { limits: { maxSize: 10 } }) as string).length, 10);
  assert.equal(evaluate('"ab".repeat(4)', {}, { limits: { maxSize: 8 } }), 'abababab');
  assert.throws(() => evaluate('"ab".repeat(5)', {}, { limits: { maxSize: 8 } }), ExpressionLimitError);
  assert.throws(() => render('{{ "ab" }}{{ "cd" }}', {}, { limits: { maxMemory: 3 } }), ExpressionLimitError);
  assert.equal(render('{{ "ab" }}{{ "cd" }}', {}, { limits: { maxMemory: 4 } }), 'abcd');
});

test('runtime error messages name what went wrong', () => {
  fails('x.y', ExpressionRuntimeError, /^cannot read "y" of null$/, { x: null });
  fails('x.y', ExpressionRuntimeError, /^cannot read "y" of undefined$/, {});
  fails('x[0]', ExpressionRuntimeError, /^cannot read "0" of null$/, { x: null });
  fails('x[0]', ExpressionRuntimeError, /^cannot read "0" of undefined$/);
  fails('x.f()', ExpressionRuntimeError, /^cannot call f on null$/, { x: null });
  fails('x.f()', ExpressionRuntimeError, /^cannot call f on undefined$/);
  fails('"a".nope()', ExpressionRuntimeError, /^string has no method nope$/);
  fails('[1].nope()', ExpressionRuntimeError, /^array has no method nope$/);
  fails('(1).nope()', ExpressionRuntimeError, /^number has no method nope$/);
  fails('true.nope()', ExpressionRuntimeError, /^boolean has no method nope$/);
  fails('x.nope()', ExpressionRuntimeError, /^object has no method nope$/, { x: {} });
  fails('x[1]()', ExpressionForbidden, /^calling 1 is not allowed$/, { x: [] });
  fails('x[true]()', ExpressionForbidden, /^calling true is not allowed$/, { x: {} });
  fails('1 + zzz', ExpressionRuntimeError, /^zzz is not defined \(at position 4\)$/, {}, { strict: true });
  assert.equal(ev('x.y.z', { x: { y: { z: 4 } } }), 4);
  assert.equal(ev('x?.y', { x: null }), undefined);
  assert.equal(ev('x?.y', {}), undefined);
  assert.equal(ev('x?.y', { x: 0 }), undefined);
  assert.equal(ev('x?.y', { x: { y: 1 } }), 1);
  assert.equal(ev('x?.[k]', { x: { y: 1 }, k: 'y' }), 1);
  assert.equal(ev('x?.[b.c.d]', { x: null }), undefined);
  assert.equal(ev('x?.[b.c.d]', {}), undefined);
  assert.equal(ev('x?.f(b.c.d)', {}), undefined);
  assert.equal(ev('x?.f(b.c.d)', { x: null }), undefined);
  assert.equal(ev('x?.toUpperCase()', { x: 'a' }), 'A');
  assert.equal(ev('f?.()', {}), undefined);
  assert.equal(ev('f?.()', { f: null }), undefined);
  assert.equal(ev('f?.(b.c.d)', {}), undefined);
  fails('f?.()', ExpressionRuntimeError, /not a function/, { f: 5 });
  fails('x.y', ExpressionRuntimeError, /cannot read/, { x: undefined });
});

test('truthiness, equality and comparison', () => {
  for (const [src, want] of [['0', false], ['""', false], ['null', false], ['undefined', false], ['NaN', false], ['false', false], ['1', true], ['"0"', true], ['"a"', true], ['[]', true], ['{}', true], ['-1', true], ['Infinity', true], ['" "', true]] as const) {
    assert.equal(ev(`!!(${src})`), want, src);
    assert.equal(ev(`Boolean(${src})`), want, src);
    assert.equal(ev(`${src} ? 1 : 2`), want ? 1 : 2, src);
    assert.deepEqual(ev(`${src} && 7`), want ? 7 : ev(src), src);
    assert.deepEqual(ev(`${src} || 7`), want ? ev(src) : 7, src);
  }
  assert.equal(ev('undefined ?? 5'), 5);
  assert.equal(ev('x ?? 5', {}), 5);
  assert.equal(ev('"" ?? 5'), '');
  assert.equal(ev('false ?? 5'), false);
  assert.equal(ev('null ?? undefined ?? 3'), 3);
  assert.equal(ev('1 !== 1'), false);
  assert.equal(ev('1 !== 2'), true);
  assert.equal(ev('1 === 1'), true);
  assert.equal(ev('1 === "1"'), false);
  assert.equal(ev('1 == "1"'), true);
  assert.equal(ev('0 == ""'), true);
  assert.equal(ev('null == undefined'), true);
  assert.equal(ev('null == null'), true);
  assert.equal(ev('null == 0'), false);
  assert.equal(ev('undefined == 0'), false);
  assert.equal(ev('[1] == 1'), false);
  assert.equal(ev('1 == [1]'), false);
  assert.equal(ev('[] == []'), false);
  assert.equal(ev('x == x', { x: { a: 1 } }), true);
  assert.equal(ev('x == y', { x: {}, y: {} }), false);
  assert.equal(ev('x == null', { x: {} }), false);
  assert.equal(ev('null == x', { x: {} }), false);
  assert.equal(ev('x == 1', { x: {} }), false);
  assert.equal(ev('1 != "1"'), false);
  assert.equal(ev('1 != 2'), true);
  assert.equal(ev('null != undefined'), false);
  assert.equal(ev('null != null'), false);
  assert.equal(ev('null != 0'), true);
  assert.equal(ev('[1] != 1'), true);
  assert.equal(ev('1 != [1]'), true);
  assert.equal(ev('x != x', { x: { a: 1 } }), false);
  assert.equal(ev('x != y', { x: {}, y: {} }), true);
  assert.equal(ev('x != null', { x: {} }), true);
  assert.equal(ev('null != x', { x: {} }), true);
  assert.equal(ev('x !== x', { x: {} }), false);
  assert.equal(ev('NaN === NaN'), false);
  for (const [a, b] of [[1, 2], [2, 1], [1, 1]] as const) {
    assert.equal(ev(`${a} < ${b}`), a < b);
    assert.equal(ev(`${a} > ${b}`), a > b);
    assert.equal(ev(`${a} <= ${b}`), a <= b);
    assert.equal(ev(`${a} >= ${b}`), a >= b);
  }
  for (const [a, b] of [['a', 'b'], ['b', 'a'], ['a', 'a']] as const) {
    assert.equal(ev(`"${a}" < "${b}"`), a < b);
    assert.equal(ev(`"${a}" > "${b}"`), a > b);
    assert.equal(ev(`"${a}" <= "${b}"`), a <= b);
    assert.equal(ev(`"${a}" >= "${b}"`), a >= b);
  }
  assert.equal(ev('"10" < "9"'), true);
  assert.equal(ev('"10" < 9'), false);
  assert.equal(ev('10 > "9"'), true);
  assert.equal(ev('true > 0'), true);
  fails('"a" < 1', ExpressionRuntimeError, /^comparison needs a number, not string$/);
  fails('1 < "a"', ExpressionRuntimeError, /^comparison needs a number, not string$/);
  fails('[1] < 2', ExpressionRuntimeError, /comparison needs a number, not array/);
  fails('2 > {}', ExpressionRuntimeError, /comparison needs a number, not object/);
  fails('undefined < 1', ExpressionRuntimeError, /comparison needs a number, not undefined/);
});

test('arithmetic coercion and its errors', () => {
  assert.equal(ev('"5" * 2'), 10);
  assert.equal(ev('" 5 " * 2'), 10);
  assert.equal(ev('"1e3" - 1'), 999);
  assert.equal(ev('true * 3'), 3);
  assert.equal(ev('false + 1'), 1);
  assert.equal(ev('null * 3'), 0);
  assert.equal(ev('true + true'), 2);
  assert.equal(ev('null + 1'), 1);
  assert.equal(ev('1 + 2'), 3);
  assert.equal(ev('1 + "a"'), '1a');
  assert.equal(ev('"a" + 1'), 'a1');
  assert.equal(ev('"a" + null + undefined + true'), 'atrue');
  assert.equal(ev('"a" + [1, 2]'), 'a[1,2]');
  assert.equal(ev('"a" + { b: 1 }'), 'a{"b":1}');
  assert.deepEqual(ev('[1] + [2, 3]'), [1, 2, 3]);
  assert.equal(ev('5 - 3'), 2);
  assert.equal(ev('9 / 3'), 3);
  assert.equal(ev('9 % 4'), 1);
  assert.equal(ev('2 ** 10'), 1024);
  assert.equal(ev('2 ** -1'), 0.5);
  assert.equal(ev('"2" ** 3'), 8);
  for (const [op, what] of [['+', 'adding'], ['-', 'subtraction'], ['*', 'multiplication'], ['/', 'division'], ['%', 'modulo'], ['**', 'power']] as const) {
    fails(`{} ${op} 1`, ExpressionRuntimeError, new RegExp(`^${what.replace('*', '\\*')} needs a number, not object$`));
    fails(`1 ${op} {}`, ExpressionRuntimeError, new RegExp(`^${what} needs a number, not object$`));
    fails(`"x" ${op} 1`.replace(/^"x" \+/, '[] +'), ExpressionRuntimeError, /needs a number/);
  }
  fails('"abc" * 2', ExpressionRuntimeError, /^multiplication needs a number, not string$/);
  fails('"" * 2', ExpressionRuntimeError, /needs a number, not string/);
  fails('"  " * 2', ExpressionRuntimeError, /needs a number, not string/);
  fails('"Infinity" * 2', ExpressionRuntimeError, /needs a number, not string/);
  fails('x * 2', ExpressionRuntimeError, /^multiplication needs a number, not undefined$/);
  fails('[1] * 2', ExpressionRuntimeError, /^multiplication needs a number, not array$/);
  fails('[1] + 2', ExpressionRuntimeError, /^adding needs a number, not array$/);
  fails('2 + [1]', ExpressionRuntimeError, /^adding needs a number, not array$/);
  fails('undefined + undefined', ExpressionRuntimeError, /adding needs a number/);
  fails('-"x"', ExpressionRuntimeError, /^negation needs a number, not string$/);
  fails('+"x"', ExpressionRuntimeError, /^unary plus needs a number, not string$/);
  assert.equal(ev('-null'), -0);
  assert.equal(ev('2 ** 1000'), 2 ** 1000);
  assert.equal(ev('2 ** -1000'), 2 ** -1000);
  fails('2 ** 1001', ExpressionLimitError, /^an exponent over 1000$/);
  fails('2 ** -1001', ExpressionLimitError, /exponent over 1000/);
  assert.equal(ev('pow(2, 1000)'), 2 ** 1000);
  assert.equal(ev('pow(2, -1000)'), 2 ** -1000);
  assert.equal(ev('Math.pow(3, 2)'), 9);
  fails('pow(2, 1001)', ExpressionLimitError, /^an exponent over 1000$/);
  fails('pow(2, -1001)', ExpressionLimitError, /exponent over 1000/);
  fails('pow("x", 2)', ExpressionRuntimeError, /^pow needs a number, not string$/);
  fails('pow(2, "x")', ExpressionRuntimeError, /^pow needs a number, not string$/);
});

test('context values: what may be read and what is refused', () => {
  assert.equal(ev('a', { a: null }), null);
  assert.equal(ev('a', { a: undefined }), undefined);
  assert.equal(ev('a', { a: true }), true);
  assert.equal(ev('a', { a: false }), false);
  assert.equal(ev('a', { a: 's' }), 's');
  assert.equal(ev('a', { a: 4 }), 4);
  assert.deepEqual(ev('a', { a: [1, { b: 2 }] }), [1, { b: 2 }]);
  assert.equal((ev('a', { a: Object.create(null, { v: { value: 1, enumerable: true } }) }) as { v: number }).v, 1);
  assert.equal(ev('a.b', { a: Object.create(null, { b: { value: 2, enumerable: true } }) }), 2);
  fails('a', ExpressionForbidden, /^functions in the context cannot be used$/, { a: () => 1 });
  fails('a', ExpressionForbidden, /^a bigint cannot be used$/, { a: 10n });
  fails('a', ExpressionForbidden, /^a symbol cannot be used$/, { a: Symbol('s') });
  fails('a', ExpressionForbidden, /^only plain data/, { a: new Date(0) });
  fails('a', ExpressionForbidden, /^only plain data/, { a: new Map() });
  fails('a.b', ExpressionForbidden, /^only plain data/, { a: { b: new Date(0) } });
  fails('a.b.c', ExpressionForbidden, /^functions in the context/, { a: { b: () => 1 } });
  fails('keys(a)', ExpressionForbidden, /only plain data/, { a: new Date(0) });
  assert.equal(ev('len({ f: sum })', {}), 1);
  assert.equal(ev('Boolean({ f: sum }.f)'), true);
  assert.equal(ev('Boolean({ f: x => x }.f)'), true);
  assert.equal(ev('Boolean({ m: Math }.m)'), true);
  assert.equal(ev('len([sum, Math, x => x])'), 3);
  // an own property named like a prototype member is data; an inherited one is nothing
  assert.equal(ev('a.toString', { a: {} }), undefined);
  assert.equal(ev('a.hasOwnProperty', { a: {} }), undefined);
  assert.equal(ev('toString', {}), undefined);
  assert.equal(ev('hasOwnProperty', {}), undefined);
  assert.equal(ev('a.length', { a: { length: 7 } }), 7);
  assert.equal(ev('length', 'abc'), undefined);
  assert.equal(ev('0', 'abc' as unknown), 0);
  assert.equal(ev('x', null), undefined);
  assert.equal(ev('x', undefined), undefined);
  assert.equal(ev('x', 5), undefined);
  assert.equal(ev('x', [1]), undefined);
  assert.equal(ev('max', { max: 'mine' }), 'mine');
});

test('strings and arrays are read by position and length', () => {
  assert.equal(ev('"😀a".length'), 2);
  assert.equal(ev('"abc".length'), 3);
  assert.equal(ev('"abc"[1]'), 'b');
  assert.equal(ev('"abc"["1"]'), 'b');
  assert.equal(ev('"abcdefghijkl"[10]'), 'k');
  assert.equal(ev('"abc"[5]'), undefined);
  assert.equal(ev('"abc".foo'), undefined);
  assert.equal(ev('"abc"[-1]'), undefined);
  assert.equal(ev('"abc"["x1"]'), undefined);
  assert.equal(ev('"abc"["1x"]'), undefined);
  assert.equal(ev('[1, 2].length'), 2);
  assert.equal(ev('[7, 8][1]'), 8);
  assert.equal(ev('[7, 8][2]'), undefined);
  assert.equal(ev('[7, 8].foo'), undefined);
  assert.equal(ev('[7, 8][-1]'), undefined);
  assert.equal(ev('x[3]', { x: Array.from({ length: 12 }, (_, i) => i * 2) }), 6);
  assert.equal(ev('x[10]', { x: Array.from({ length: 12 }, (_, i) => i * 2) }), 20);
  assert.equal(ev('x["1"]', { x: [1, 2] }), 2);
  assert.equal(ev('(5).foo'), undefined);
  assert.equal(ev('true.foo'), undefined);
});

test('show: how values become text', () => {
  const r = (src: string, ctx: unknown = {}) => render(`{{ ${src} }}`, ctx);
  assert.equal(r('null'), '');
  assert.equal(r('undefined'), '');
  assert.equal(r('"s"'), 's');
  assert.equal(r('12'), '12');
  assert.equal(r('NaN'), 'NaN');
  assert.equal(r('Infinity'), 'Infinity');
  assert.equal(r('-Infinity'), '-Infinity');
  assert.equal(r('true'), 'true');
  assert.equal(r('false'), 'false');
  assert.equal(r('{ a: 1 }'), '{"a":1}');
  assert.equal(r('[1, "b", null]'), '[1,"b",null]');
  assert.equal(r('[]'), '[]');
  assert.equal(r('x', { x: { a: { b: [1] } } }), '{"a":{"b":[1]}}');
  fails('sum', ExpressionRuntimeError, /^the result is a function, not a value$/);
  assert.throws(() => render('{{ sum }}', {}), (e) => e instanceof ExpressionRuntimeError && /^a function cannot be shown as text$/.test((e as Error).message));
  assert.throws(() => render('{{ Math }}', {}), /a function cannot be shown as text/);
  assert.throws(() => render('{{ x => x }}', {}), /a function cannot be shown as text/);
  assert.throws(() => render('{{ o }}', { o: { a: 10n } }), (e) => e instanceof ExpressionRuntimeError && /^that value cannot be shown as text$/.test((e as Error).message));
  const cyc: Record<string, unknown> = {}; cyc.self = cyc;
  assert.throws(() => render('{{ o }}', { o: cyc }), /that value cannot be shown as text/);
  assert.equal(ev('String(null) + String(undefined) + String(1) + String([1])'), '1[1]');
  assert.equal(ev('json("x")'), 'x');
  assert.equal(ev('json({ a: 1 })'), '{"a":1}');
  assert.equal(ev('json(null)'), '');
  fails('json({ a: 1 })', ExpressionLimitError, /a string or list larger than 3/, {}, { limits: { maxSize: 3 } });
});

test('sort: default order and comparator', () => {
  assert.deepEqual(ev('["b", "a", "c", "a"].sort()'), ['a', 'a', 'b', 'c']);
  assert.deepEqual(ev('["c", "b", "a"].sort()'), ['a', 'b', 'c']);
  assert.deepEqual(ev('[10, 9, 1].sort()'), [1, 9, 10]);
  assert.deepEqual(ev('[10, "9", 1].sort()'), [1, 10, '9']);
  assert.deepEqual(ev('[1, "1"].sort()'), [1, '1']);
  assert.deepEqual(ev('["1", 1].sort()'), ['1', 1]);
  assert.deepEqual(ev('[2, "2", 2].sort()'), [2, '2', 2]);
  assert.deepEqual(ev('["a", null, 3].sort()'), [null, 3, 'a']);
  assert.deepEqual(ev('[3, 1, 2].sort((a, b) => b - a)'), [3, 2, 1]);
  assert.deepEqual(ev('[3, 1, 2].sort((a, b) => a - b)'), [1, 2, 3]);
  assert.deepEqual(ev('[{ n: 2 }, { n: 1 }].sort((a, b) => a.n - b.n)'), [{ n: 1 }, { n: 2 }]);
  fails('[2, 1].sort((a, b) => "x")', ExpressionRuntimeError, /^a sort comparison needs a number, not string$/);
  assert.deepEqual(ev('[2, 1].sort((a, b) => "1")'), ev('[2, 1].sort((a, b) => 1)'));
  fails('range(100).sort((a, b) => 0)', ExpressionLimitError, /more than 50 steps/, {}, { limits: { maxSteps: 50 } });
});

test('string methods', () => {
  assert.equal(ev('"aBc".toUpperCase()'), 'ABC');
  assert.equal(ev('"aBc".toLowerCase()'), 'abc');
  assert.equal(ev('"  a b  ".trim()'), 'a b');
  assert.equal(ev('"  a ".trimStart()'), 'a ');
  assert.equal(ev('"  a ".trimEnd()'), '  a');
  assert.deepEqual(ev('"a-b-c".split("-")'), ['a', 'b', 'c']);
  assert.deepEqual(ev('"a-b-c".split("-", 2)'), ['a', 'b']);
  assert.deepEqual(ev('"abc".split("")'), ['a', 'b', 'c']);
  assert.deepEqual(ev('"abc".split()'), ['abc']);
  assert.deepEqual(ev('"a-b-c".split("-", 0)'), []);
  assert.equal(ev('"abc".includes("bc")'), true);
  assert.equal(ev('"abc".includes("x")'), false);
  assert.equal(ev('"abc".startsWith("ab")'), true);
  assert.equal(ev('"abc".startsWith("bc")'), false);
  assert.equal(ev('"abc".endsWith("bc")'), true);
  assert.equal(ev('"abc".endsWith("ab")'), false);
  assert.equal(ev('"abcb".indexOf("b")'), 1);
  assert.equal(ev('"abcb".lastIndexOf("b")'), 3);
  assert.equal(ev('"abc".indexOf("z")'), -1);
  assert.equal(ev('"abcdef".slice(2)'), 'cdef');
  assert.equal(ev('"abcdef".slice()'), 'abcdef');
  assert.equal(ev('"abcdef".slice(1, 3)'), 'bc');
  assert.equal(ev('"abcdef".slice(-2)'), 'ef');
  assert.equal(ev('"abcdef".slice(0, -1)'), 'abcde');
  assert.equal(ev('"abcdef".substring(4, 1)'), 'bcd');
  assert.equal(ev('"abcdef".substring(2)'), 'cdef');
  assert.equal(ev('"abcdef".substring()'), 'abcdef');
  assert.equal(ev('"abc".charAt(1)'), 'b');
  assert.equal(ev('"abc".charAt()'), 'a');
  assert.equal(ev('"abc".charAt(9)'), '');
  assert.equal(ev('"abc".at(-1)'), 'c');
  assert.equal(ev('"abc".at()'), 'a');
  assert.equal(ev('"abc".at(1.9)'), 'b');
  assert.equal(ev('"a".concat("b", 1, null, [2])'), 'ab1[2]');
  assert.equal(ev('"a".concat()'), 'a');
  assert.equal(ev('"aXbX".replace("X", "-")'), 'a-bX');
  assert.equal(ev('"abc".replace("b", "$&$&")'), 'a$&$&c');
  assert.equal(ev('"aXbX".replaceAll("X", "-")'), 'a-b-');
  assert.equal(ev('"abc".replaceAll("b", "$&")'), 'a$&c');
  assert.equal(ev('"5".padStart(3, "0")'), '005');
  assert.equal(ev('"5".padStart(3)'), '  5');
  assert.equal(ev('"5".padEnd(3, "0")'), '500');
  assert.equal(ev('"5".padEnd(3)'), '5  ');
  assert.equal(ev('"ab".repeat(3)'), 'ababab');
  assert.equal(ev('"ab".repeat()'), '');
  assert.equal(ev('"ab".repeat(0)'), '');
  assert.equal(ev('"ab".toString()'), 'ab');
  fails('"ab".repeat(-1)', ExpressionRuntimeError, /^repeat needs zero or more$/);
  fails('"ab".includes(1)', ExpressionRuntimeError, /^includes needs text$/);
  fails('"ab".startsWith(1)', ExpressionRuntimeError, /^startsWith needs text$/);
  fails('"ab".endsWith(1)', ExpressionRuntimeError, /^endsWith needs text$/);
  fails('"ab".indexOf(1)', ExpressionRuntimeError, /^indexOf needs text$/);
  fails('"ab".lastIndexOf(1)', ExpressionRuntimeError, /^lastIndexOf needs text$/);
  fails('"ab".split(1)', ExpressionRuntimeError, /^split needs text$/);
  fails('"ab".replace(1, "x")', ExpressionRuntimeError, /^replace needs text$/);
  fails('"ab".replace("a", 1)', ExpressionRuntimeError, /^replace needs text$/);
  fails('"ab".replaceAll(1, "x")', ExpressionRuntimeError, /^replaceAll needs text$/);
  fails('"ab".replaceAll("a", 1)', ExpressionRuntimeError, /^replaceAll needs text$/);
  fails('"ab".padStart(5, 1)', ExpressionRuntimeError, /^padStart needs text$/);
  fails('"ab".padEnd(5, 1)', ExpressionRuntimeError, /^padEnd needs text$/);
  fails('"ab".slice("x")', ExpressionRuntimeError, /^slice needs a number, not string$/);
  fails('"ab".slice(0, "x")', ExpressionRuntimeError, /^slice needs a number, not string$/);
  fails('"ab".substring("x")', ExpressionRuntimeError, /^substring needs a number/);
  fails('"ab".substring(0, "x")', ExpressionRuntimeError, /^substring needs a number/);
  fails('"ab".charAt("x")', ExpressionRuntimeError, /^charAt needs a number/);
  fails('"ab".at("x")', ExpressionRuntimeError, /^at needs a number/);
  fails('"ab".padStart("x")', ExpressionRuntimeError, /^padStart needs a number/);
  fails('"ab".padEnd("x")', ExpressionRuntimeError, /^padEnd needs a number/);
  fails('"ab".repeat("x")', ExpressionRuntimeError, /^repeat needs a number/);
  fails('"ab".split("a", "x")', ExpressionRuntimeError, /^split needs a number/);
  // results count against the size limit
  for (const m of ['toUpperCase()', 'toLowerCase()', 'slice(0)', 'substring(0)', 'concat("")', 'replace("a", "b")', 'replaceAll("a", "b")']) {
    assert.throws(() => evaluate(`x.${m}`, { x: 'aaaa' }, { limits: { maxSize: 3 } }), ExpressionLimitError, m);
  }
  assert.throws(() => evaluate('x.split("")', { x: 'aaaa' }, { limits: { maxSize: 3 } }), ExpressionLimitError);
});

test('number and boolean methods', () => {
  assert.equal(ev('(3.14159).toFixed(2)'), '3.14');
  assert.equal(ev('(3.7).toFixed()'), '4');
  assert.equal(ev('(1).toFixed(0)'), '1');
  assert.equal(ev('(1).toFixed(20)'), (1).toFixed(20));
  fails('(1).toFixed(-1)', ExpressionRuntimeError, /^toFixed takes 0 to 20 digits$/);
  fails('(1).toFixed(21)', ExpressionRuntimeError, /^toFixed takes 0 to 20 digits$/);
  fails('(1).toFixed("x")', ExpressionRuntimeError, /^toFixed needs a number/);
  assert.equal(ev('(255).toString()'), '255');
  assert.equal(ev('(255).toString(16)'), 'ff');
  assert.equal(ev('(5).toString(2)'), '101');
  assert.equal(ev('(35).toString(36)'), 'z');
  fails('(5).toString(1)', ExpressionRuntimeError, /^radix must be 2 to 36$/);
  fails('(5).toString(37)', ExpressionRuntimeError, /^radix must be 2 to 36$/);
  fails('(5).toString("x")', ExpressionRuntimeError, /^toString needs a number/);
  assert.equal(ev('true.toString()'), 'true');
  assert.equal(ev('false.toString()'), 'false');
  assert.equal(ev('x.toString()', { x: true }), 'true');
});

test('array methods', () => {
  assert.equal(ev('[1, 2].includes(2)'), true);
  assert.equal(ev('[1, 2].includes(3)'), false);
  assert.equal(ev('[1, 2, 1].indexOf(1)'), 0);
  assert.equal(ev('[1, 2].indexOf(3)'), -1);
  assert.equal(ev('[1, 2, 3].join()'), '1,2,3');
  assert.equal(ev('[1, 2, 3].join("-")'), '1-2-3');
  assert.equal(ev('[1, null, undefined, "a", [2], { b: 1 }].join("|")'), '1|||a|[2]|{"b":1}');
  fails('[1].join(2)', ExpressionRuntimeError, /^join needs text$/);
  assert.deepEqual(ev('[1, 2, 3, 4].slice(1, 3)'), [2, 3]);
  assert.deepEqual(ev('[1, 2, 3, 4].slice(2)'), [3, 4]);
  assert.deepEqual(ev('[1, 2, 3, 4].slice()'), [1, 2, 3, 4]);
  assert.deepEqual(ev('[1, 2, 3, 4].slice(-2)'), [3, 4]);
  fails('[1].slice("x")', ExpressionRuntimeError, /^slice needs a number/);
  fails('[1].slice(0, "x")', ExpressionRuntimeError, /^slice needs a number/);
  assert.deepEqual(ev('[1].concat([2, 3], 4, [[5]])'), [1, 2, 3, 4, [5]]);
  assert.deepEqual(ev('[1].concat()'), [1]);
  assert.equal(ev('[1, 2, 3].at(-1)'), 3);
  assert.equal(ev('[1, 2, 3].at()'), 1);
  fails('[1].at("x")', ExpressionRuntimeError, /^at needs a number/);
  const ctx = { l: [1, 2, 3] };
  assert.deepEqual(ev('l.reverse()', ctx), [3, 2, 1]);
  assert.deepEqual(ctx.l, [1, 2, 3]);
  assert.equal(ev('[4, 5].first()'), 4);
  assert.equal(ev('[4, 5].last()'), 5);
  assert.equal(ev('[].first()'), undefined);
  assert.equal(ev('[].last()'), undefined);
  assert.deepEqual(ev('[3, 1, 3, 2, 1].unique()'), [3, 1, 2]);
  assert.deepEqual(ev('[1, [2, [3]]].flat()'), [1, 2, [3]]);
  assert.deepEqual(ev('[1, [2, [3]]].flat(0)'), [1, [2, [3]]]);
  assert.deepEqual(ev('[1, [2, [3]]].flat(2)'), [1, 2, 3]);
  const deep = '[' .repeat(12) + '1' + ']'.repeat(12);
  assert.deepEqual(ev(`${deep}.flat(100)`), [[1]]);
  assert.deepEqual(ev(`${deep}.flat(Infinity)`), [[1]]);
  assert.deepEqual(ev('[1, 2, 3].map((v, i) => v * 10 + i)'), [10, 21, 32]);
  assert.deepEqual(ev('[1, 2, 3].filter((v, i) => i > 0)'), [2, 3]);
  assert.deepEqual(ev('[1, 2].flatMap(v => [v, v])'), [1, 1, 2, 2]);
  assert.deepEqual(ev('[1, 2].flatMap(v => v)'), [1, 2]);
  assert.deepEqual(ev('[1, 2].flatMap((v, i) => [[i]])'), [[0], [1]]);
  assert.equal(ev('[1, 2, 3].find(v => v > 1)'), 2);
  assert.equal(ev('[1, 2, 3].find(v => v > 5)'), undefined);
  assert.equal(ev('[5, 6, 7].find((v, i) => i === 2)'), 7);
  assert.equal(ev('[1, 2, 3].findIndex(v => v > 1)'), 1);
  assert.equal(ev('[1, 2, 3].findIndex(v => v > 5)'), -1);
  assert.equal(ev('[5, 6].findIndex((v, i) => i === 1)'), 1);
  assert.equal(ev('[1, 2].some(v => v > 1)'), true);
  assert.equal(ev('[].some(v => true)'), false);
  assert.equal(ev('[1, 2].some((v, i) => i === 1)'), true);
  assert.equal(ev('[].every(v => false)'), true);
  assert.equal(ev('[1, 2].every((v, i) => i < 2)'), true);
  assert.equal(ev('[1, 2, 3].reduce((a, b) => a + b)'), 6);
  assert.equal(ev('[1, 2, 3].reduce((a, b) => a + b, 10)'), 16);
  assert.equal(ev('[1, 2, 3].reduce((a, b, i) => a + i, 0)'), 3);
  assert.equal(ev('[1, 2, 3].reduce((a, b, i) => a + i)'), 4);
  assert.equal(ev('[].reduce((a, b) => a + b, 7)'), 7);
  assert.equal(ev('[].reduce((a, b) => a + b, undefined)'), undefined);
  fails('[].reduce((a, b) => a + b)', ExpressionRuntimeError, /^reduce of an empty list needs a starting value$/);
  assert.equal(ev('[1, [2]].toString()'), '[1,[2]]');
  // each callback costs a step: a long list cannot be walked for free
  for (const m of ['map', 'filter', 'flatMap', 'find', 'findIndex', 'some', 'every']) {
    fails(`range(100).${m}(x => ${m === 'every' ? '1 === 1' : '0 === 1'})`, ExpressionLimitError, /more than 150 steps/, {}, { limits: { maxSteps: 150 } });
  }
  fails('range(100).reduce((a, b) => a, 0)', ExpressionLimitError, /more than 150 steps/, {}, { limits: { maxSteps: 150 } });
  for (const m of ['slice(0)', 'concat([])', 'reverse()', 'unique()', 'flat()', 'sort()']) {
    assert.throws(() => evaluate(`x.${m}`, { x: [1, 2, 3, 4] }, { limits: { maxSize: 3 } }), ExpressionLimitError, m);
  }
  assert.throws(() => evaluate('x.join()', { x: ['aa', 'bb'] }, { limits: { maxSize: 4 } }), ExpressionLimitError);
  assert.equal(evaluate('x.join("")', { x: ['aa', 'bb'] }, { limits: { maxSize: 6 } }), 'aabb');
});

test('builtin functions', () => {
  for (const f of ['abs', 'round', 'floor', 'ceil', 'trunc', 'sqrt', 'min', 'max', 'sign']) {
    fails(`Math.${f}("x")`, ExpressionRuntimeError, new RegExp(`^${f} needs a number, not string$`));
  }
  for (const f of ['abs', 'round', 'floor', 'ceil', 'sqrt', 'min', 'max']) fails(`${f}("x")`, ExpressionRuntimeError, new RegExp(`^${f} needs a number`));
  assert.equal(ev('Math.abs(-2)'), 2);
  assert.equal(ev('Math.round(2.5)'), 3);
  assert.equal(ev('Math.floor(2.9)'), 2);
  assert.equal(ev('Math.ceil(2.1)'), 3);
  assert.equal(ev('Math.trunc(-2.9)'), -2);
  assert.equal(ev('Math.sqrt(16)'), 4);
  assert.equal(ev('Math.min(3, 1, 2)'), 1);
  assert.equal(ev('Math.sign(-9)'), -1);
  assert.equal(ev('Math.PI'), Math.PI);
  assert.equal(ev('Math.E'), Math.E);
  assert.equal(ev('abs(-2) + round(1.5) + floor(1.9) + ceil(0.1) + sqrt(4) + min(1, 2) + max(1, 2) + pow(2, 2)'), 2 + 2 + 1 + 1 + 2 + 1 + 2 + 4);
  assert.equal(ev('sum([1, "2", true, null])'), 4);
  assert.equal(ev('sum([])'), 0);
  fails('sum(5)', ExpressionRuntimeError, /^sum needs a list$/);
  fails('sum(["x"])', ExpressionRuntimeError, /^sum needs a number, not string$/);
  assert.equal(ev('avg([1, 2, 3])'), 2);
  assert.equal(ev('avg([1, 2])'), 1.5);
  assert.equal(ev('avg([])'), undefined);
  fails('avg(5)', ExpressionRuntimeError, /^avg needs a list$/);
  fails('avg(["x"])', ExpressionRuntimeError, /^avg needs a number, not string$/);
  assert.equal(ev('len("héllo😀")'), 6);
  assert.equal(ev('len("")'), 0);
  assert.equal(ev('len([1, 2])'), 2);
  assert.equal(ev('len({ a: 1, b: 2 })'), 2);
  assert.equal(ev('len(null)'), 0);
  assert.equal(ev('len(undefined)'), 0);
  assert.equal(ev('len(5)'), 0);
  assert.equal(ev('len(0)'), 0);
  assert.equal(ev('len(true)'), 0);
  assert.deepEqual(ev('keys({ b: 1, a: 2 })'), ['b', 'a']);
  assert.deepEqual(ev('keys(null)'), []);
  assert.deepEqual(ev('keys([1, 2])'), []);
  assert.deepEqual(ev('keys("abc")'), []);
  assert.deepEqual(ev('keys(5)'), []);
  assert.deepEqual(ev('keys(undefined)'), []);
  assert.deepEqual(ev('values({ b: 1, a: 2 })'), [1, 2]);
  assert.deepEqual(ev('values(null)'), []);
  assert.deepEqual(ev('values([1, 2])'), []);
  assert.deepEqual(ev('values("abc")'), []);
  assert.deepEqual(ev('values(0)'), []);
  assert.deepEqual(ev('entries({ b: 1, a: 2 })'), [['b', 1], ['a', 2]]);
  assert.deepEqual(ev('entries(null)'), []);
  assert.deepEqual(ev('entries([1, 2])'), []);
  assert.deepEqual(ev('entries("abc")'), []);
  assert.deepEqual(ev('entries(7)'), []);
  assert.deepEqual(ev('range(3)'), [0, 1, 2]);
  assert.deepEqual(ev('range(1, 4)'), [1, 2, 3]);
  assert.deepEqual(ev('range(0, 10, 3)'), [0, 3, 6, 9]);
  assert.deepEqual(ev('range(0, 10, undefined)'), ev('range(0, 10)'));
  assert.deepEqual(ev('range(5, 0, -2)'), [5, 3, 1]);
  assert.deepEqual(ev('range(0)'), []);
  assert.deepEqual(ev('range(-3)'), []);
  assert.deepEqual(ev('range(1, 0)'), []);
  assert.deepEqual(ev('range(0, 1, 0.25)'), [0, 0.25, 0.5, 0.75]);
  fails('range(0, 5, 0)', ExpressionRuntimeError, /^range needs a step other than 0$/);
  fails('range("x")', ExpressionRuntimeError, /^range needs a number/);
  fails('range(0, "x")', ExpressionRuntimeError, /^range needs a number/);
  fails('range("x", 3)', ExpressionRuntimeError, /^range needs a number/);
  fails('range(0, 3, "x")', ExpressionRuntimeError, /^range needs a number/);
  assert.equal(ev('String(12)'), '12');
  assert.equal(ev('Number("12")'), 12);
  assert.equal(ev('Number("")'), 0);
  assert.equal(ev('Number("  ")'), 0);
  assert.equal(ev('Number(5)'), 5);
  assert.equal(ev('Number(true)'), 1);
  assert.equal(ev('Number(null)'), 0);
  assert.ok(Number.isNaN(ev('Number(undefined)')));
  assert.ok(Number.isNaN(ev('Number([])')));
  assert.ok(Number.isNaN(ev('Number("x")')));
  assert.ok(Number.isNaN(ev('Number({})')));
  assert.equal(ev('parseInt("42px")'), 42);
  assert.equal(ev('parseInt("ff", 16)'), 255);
  assert.equal(ev('parseInt("10")'), 10);
  assert.ok(Number.isNaN(ev('parseInt("z")')));
  fails('parseInt("1", "x")', ExpressionRuntimeError, /^parseInt needs a number/);
  assert.equal(ev('parseFloat("1.5abc")'), 1.5);
  assert.ok(Number.isNaN(ev('parseFloat("x")')));
  assert.equal(ev('isNaN(NaN)'), true);
  assert.equal(ev('isNaN("x")'), true);
  assert.equal(ev('isNaN("5")'), false);
  assert.equal(ev('isNaN(5)'), false);
  assert.equal(ev('isNaN(undefined)'), true);
  for (const [src, want] of [['undefined', true], ['null', true], ['""', true], ['[]', true], ['{}', true], ['0', false], ['false', false], ['"a"', false], ['[0]', false], ['{ a: 1 }', false], ['" "', false]] as const) {
    assert.equal(ev(`isEmpty(${src})`), want, src);
  }
  assert.equal(ev('isEmpty()'), true);
  assert.equal(ev('isEmpty(x)', { x: [] }), true);
});

test('now(): the injected clock, and the real one when none is injected', () => {
  assert.equal(evaluate('now()', {}, { now: () => 86_400_000 }), '1970-01-02T00:00:00.000Z');
  assert.match(String(ev('now()')), /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
  assert.equal(evaluate('now', { now: 'mine' }, { functions: {} }), 'mine');
});

test('caller functions: shape, sanitising and limits', () => {
  const f = (impl: (...a: unknown[]) => unknown) => ({ functions: { f: impl } });
  assert.equal(evaluate('f(1, 2)', {}, f((a, b) => (a as number) + (b as number))), 3);
  for (const v of [undefined, null, true, false, 's', 4]) assert.equal(evaluate('f()', {}, f(() => v)), v);
  assert.deepEqual(evaluate('f()', {}, f(() => [1, [2, 'x']])), [1, [2, 'x']]);
  const out = evaluate('f()', {}, f(() => ({ a: 1, b: { c: 2 } }))) as Record<string, unknown>;
  assert.deepEqual(out, { a: 1, b: { c: 2 } });
  assert.deepEqual(Object.getOwnPropertyDescriptor(out, 'a'), { value: 1, writable: true, enumerable: true, configurable: true });
  assert.equal(Object.getPrototypeOf(out), Object.prototype);
  const nest = (n: number): unknown => (n === 0 ? 1 : [nest(n - 1)]);
  assert.ok(Array.isArray(evaluate('f()', {}, f(() => nest(20)))));
  assert.throws(() => evaluate('f()', {}, f(() => nest(21))), (e) => e instanceof ExpressionLimitError && /^a function returned data nested too deeply$/.test((e as Error).message));
  assert.throws(() => evaluate('f()', {}, f(() => new Map())), (e) => e instanceof ExpressionForbidden && /^a function returned something that is not plain data$/.test((e as Error).message));
  assert.throws(() => evaluate('f()', {}, f(() => () => 1)), ExpressionForbidden);
  assert.throws(() => evaluate('f()', {}, f(() => 10n)), ExpressionForbidden);
  assert.throws(() => evaluate('f()', {}, f(() => [new Date(0)])), ExpressionForbidden);
  assert.throws(() => evaluate('f()', {}, { ...f(() => [1, 2, 3, 4]), limits: { maxSize: 3 } }), ExpressionLimitError);
  assert.throws(() => evaluate('f()', {}, { ...f(() => [1, 2, 3, 4]), limits: { maxMemory: 3 } }), ExpressionLimitError);
  assert.throws(() => evaluate('f()', {}, { ...f(() => ({ a: 1, b: 2, c: 3 })), limits: { maxMemory: 2 } }), ExpressionLimitError);
  assert.equal(evaluate('f() + 1', {}, f(() => 1)), 2);
  assert.throws(() => evaluate('g()', {}, { functions: { f: () => 1 } }), ExpressionRuntimeError);
  assert.equal(evaluate('g', {}, { functions: { f: () => 1 } }), undefined);
  assert.equal(evaluate('toString', {}, { functions: {} }), undefined);
  assert.throws(() => evaluate('f()', {}, { strict: true }), /f is not defined/);
});

test('result checking: only data leaves, and only data is shown', () => {
  fails('sum', ExpressionRuntimeError, /^the result is a function, not a value$/);
  fails('Math', ExpressionRuntimeError, /^the result is a function, not a value$/);
  fails('x => x', ExpressionRuntimeError, /^the result is a function, not a value$/);
  fails('[1, [2, [sum]]]', ExpressionRuntimeError, /^the result contains a function, not a value$/);
  fails('{ a: { b: x => x } }', ExpressionRuntimeError, /^the result contains a function, not a value$/);
  const deepList = (n: number): unknown => { let v: unknown = 1; for (let i = 0; i < n; i++) v = [v]; return v; };
  assert.ok(Array.isArray(ev('x', { x: deepList(90) })));
  fails('x', ExpressionLimitError, /^the result is nested too deeply$/, { x: deepList(150) });
  assert.deepEqual(ev('{ a: [1, { b: null }] }'), { a: [1, { b: null }] });
  assert.equal(resolve('{{ [1].length }}', {}), 1);
  fails('x', ExpressionLimitError, /nested too deeply/, { x: (() => { const c: unknown[] = []; c.push(c); return c; })() });
});

test('templates: segments, source and limits', () => {
  const t = compileTemplate('a {{  x + 1  }} b {{ y }}');
  assert.equal(t.source, 'a {{  x + 1  }} b {{ y }}');
  assert.equal(t.segments.length, 4);
  assert.deepEqual(t.segments[0], { text: 'a ' });
  const seg = t.segments[1] as { expr: { source: string }; at: number };
  assert.equal(seg.expr.source, 'x + 1');
  assert.equal(seg.at, 2);
  assert.equal((t.segments[3] as { expr: { source: string }; at: number }).at, 18);
  assert.deepEqual(t.segments[2], { text: ' b ' });
  assert.deepEqual(compileTemplate('plain').segments, [{ text: 'plain' }]);
  assert.deepEqual(compileTemplate('').segments, []);
  assert.equal(render('{{a}}{{b}}', { a: 1, b: 2 }), '12');
  assert.equal(render('x{{ 1 }}', {}), 'x1');
  assert.equal(render('{{ 1 }}x', {}), '1x');
  assert.equal(render('\\{{ a }} {{ 1 }}', {}), '{{ a }} 1');
  assert.equal(render('a\\{{b', {}), 'a{{b');
  assert.equal(render('{{ { a: { b: 1 } }.a.b }}', {}), '1');
  assert.equal(render('{{ "}}" }}', {}), '}}');
  assert.equal(render('{{ [1,2].map(x => ({ n: x }).n).join() }}', {}), '1,2');
  assert.equal(render('{{ x }}', { x: 'a' }, { escape: 'none' }), 'a');
  assert.equal(render('<{{ x }}>', { x: '<' }, { escape: 'html' }), '<&lt;>');
  assert.equal(render(compileTemplate('{{ 1 + 1 }}'), {}), '2');
  assert.throws(() => compile('1 }}'), (e) => e instanceof ExpressionSyntaxError && /^unexpected "}" /.test((e as Error).message));
  assert.throws(() => compileTemplate('{{ 1 + '), (e) => e instanceof ExpressionSyntaxError && /^a \{\{ without a closing \}\} \(at position 2\)$/.test((e as Error).message));
  assert.throws(() => compileTemplate('ab {{ 1'), (e) => e instanceof ExpressionSyntaxError && /^a \{\{ without a closing \}\} \(at position 5\)$/.test((e as Error).message));
  assert.throws(() => compileTemplate('{{ }}'), (e) => e instanceof ExpressionSyntaxError && /^an empty \{\{ \}\} \(at position 0\)$/.test((e as Error).message));
  assert.throws(() => compileTemplate('ab {{}}'), (e) => e instanceof ExpressionSyntaxError && /^an empty \{\{ \}\} \(at position 3\)$/.test((e as Error).message));
  assert.throws(() => compileTemplate('{{ 1 2 }}'), (e) => e instanceof ExpressionSyntaxError && /^unexpected "2" \(at position 5\)$/.test((e as Error).message));
  assert.throws(() => compileTemplate('{{ 1 + }}'), (e) => e instanceof ExpressionSyntaxError && /^the expression ends too soon \(at position 7\)$/.test((e as Error).message));
  // a template may be 16 times as long as an expression
  assert.equal(compileTemplate('x'.repeat(160), { maxSourceLength: 10 }).segments.length, 1);
  assert.throws(() => compileTemplate('x'.repeat(161), { maxSourceLength: 10 }), (e) => e instanceof ExpressionSyntaxError && /^a template may be at most 160 characters \(at position 0\)$/.test((e as Error).message));
  assert.equal(compileTemplate('x'.repeat(65536)).segments.length, 1);
  assert.throws(() => compileTemplate('x'.repeat(65537)), /a template may be at most 65536 characters/);
  // the expression count
  const many = (n: number) => '{{ 1 }}'.repeat(n);
  assert.equal(compileTemplate(many(200)).segments.length, 200);
  assert.throws(() => compileTemplate(many(201)), (e) => e instanceof ExpressionSyntaxError && /^more than 200 expressions in one template \(at position 1400\)$/.test((e as Error).message));
  assert.equal(compileTemplate('x' + many(200)).segments.length, 201);
  // output length, checked after each piece
  assert.equal(render('abcde', {}, { limits: { maxOutput: 5 } }), 'abcde');
  assert.throws(() => render('abcdef', {}, { limits: { maxOutput: 5 } }), (e) => e instanceof ExpressionLimitError && /^the output is longer than 5$/.test((e as Error).message));
  assert.equal(render('{{ "abc" }}{{ "de" }}', {}, { limits: { maxOutput: 5 } }), 'abcde');
  assert.throws(() => render('{{ "abc" }}{{ "def" }}', {}, { limits: { maxOutput: 5 } }), ExpressionLimitError);
  assert.equal(render('{{ x }}', { x: 'a' }, { limits: { maxOutput: 1 } }), 'a');
  assert.throws(() => render('{{ x }}', { x: '<' }, { escape: 'html', limits: { maxOutput: 3 } }), ExpressionLimitError);
});

test('resolve and resolveDeep', () => {
  assert.equal(resolve('plain text', {}), 'plain text');
  assert.equal(resolve('{{ 1 }} apples', {}), '1 apples');
  assert.equal(resolve('{{ 1 }}{{ 2 }}', {}), '12');
  assert.equal(resolve('', {}), '');
  assert.equal(resolve('{{ x }}', { x: null }), null);
  assert.equal(resolve('{{ x }}', { x: undefined }), undefined);
  assert.equal(resolve('\\{{ x }}', {}), '{{ x }}');
  assert.equal(resolve('{{ x }}', {}, { strict: false }), undefined);
  assert.throws(() => resolve('{{ sum }}', {}), ExpressionRuntimeError);
  assert.throws(() => resolve('{{ 1 }}', {}, { limits: { maxSteps: 0 } }), ExpressionLimitError);
  assert.equal(resolveDeep(null, {}), null);
  assert.equal(resolveDeep(5, {}), 5);
  assert.equal(resolveDeep(true, {}), true);
  assert.equal(resolveDeep(undefined, {}), undefined);
  const d = new Date(0);
  assert.equal(resolveDeep(d, {}), d);
  assert.equal(resolveDeep('a'.repeat(70000), {}), 'a'.repeat(70000));
  assert.equal(resolveDeep('plain', {}), 'plain');
  assert.equal(resolveDeep('x{{ n }}', { n: 1 }), 'x1');
  assert.equal(resolveDeep('{{ n }}', { n: 1 }), 1);
  assert.deepEqual(resolveDeep({ a: { b: ['{{ n }}', { c: '{{ n + 1 }}' }] }, 'k{{ n }}': 'v' }, { n: 1 }), { a: { b: [1, { c: 2 }] }, 'k{{ n }}': 'v' });
  const out = resolveDeep({ a: 1 }, {}) as object;
  assert.deepEqual(Object.getOwnPropertyDescriptor(out, 'a'), { value: 1, writable: true, enumerable: true, configurable: true });
  const nest = (n: number): unknown => { let v: unknown = 'leaf'; for (let i = 0; i < n; i++) v = [v]; return v; };
  assert.ok(Array.isArray(resolveDeep(nest(32), {})));
  assert.throws(() => resolveDeep(nest(33), {}), (e) => e instanceof ExpressionLimitError && /^data nested too deeply$/.test((e as Error).message));
  const nestObj = (n: number): unknown => { let v: unknown = 1; for (let i = 0; i < n; i++) v = { k: v }; return v; };
  assert.throws(() => resolveDeep(nestObj(40), {}), ExpressionLimitError);
  assert.throws(() => resolveDeep(5, {}, {}, 33), ExpressionLimitError);
});

test('templates: braces inside an expression do not end it early', () => {
  assert.equal(render('{{ {a:{b:1}}.a.b }}', {}), '1');
  assert.equal(render('{{ {a:{b:{c:2}}}.a.b.c }}{{ 1 }}', {}), '21');
  assert.equal(render('a{{ [{x:1}] .length }}}}', {}), 'a1}}');
  assert.throws(() => compile('1 }}'), (e) => e instanceof ExpressionSyntaxError && /^unexpected "}" /.test((e as Error).message));
});

test('arrow detection never accepts a malformed parameter list', () => {
  for (const src of ['(! => 1', '(")" => 1', '(a "," b) => 1', '(a b => 1', '(a ")" => 1', '(a + => 1', '(a) "=>" 1', '(a, ) => 1', '( => 1', '(a, b => 1']) {
    assert.throws(() => compile(src), ExpressionSyntaxError, src);
  }
  assert.equal(ev('((a, b) => a + b)(1, 2)'), 3);
  assert.equal(ev('(() => 7)()'), 7);
});

test('equality with null and undefined on either side', () => {
  assert.equal(ev('undefined == null'), true);
  assert.equal(ev('null == undefined'), true);
  assert.equal(ev('undefined != null'), false);
  assert.equal(ev('null != undefined'), false);
  assert.equal(ev('x == null', {}), true);
  assert.equal(ev('null == x', {}), true);
  assert.equal(ev('x != null', {}), false);
  assert.equal(ev('null != x', {}), false);
  assert.equal(ev('0 == null'), false);
  assert.equal(ev('null == 0'), false);
  assert.equal(ev('0 != null'), true);
  assert.equal(ev('"" == null'), false);
});

test('default sort is a consistent total order over text, whatever the input order', () => {
  let seed = 12345;
  const next = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed; };
  const words = Array.from({ length: 80 }, () => String.fromCharCode(97 + (next() % 6), 97 + (next() % 6), 97 + (next() % 6)));
  const want = [...words].sort();
  assert.deepEqual(ev('w.sort()', { w: words }), want);
  assert.deepEqual(ev('w.sort()', { w: [...words].reverse() }), want);
  assert.deepEqual(ev('w.sort()', { w: want }), want);
  assert.deepEqual(ev('w.sort()', { w: [...want].reverse() }), want);
  assert.deepEqual(ev('w.sort().length', { w: words }), 80);
});

test('data returned by caller functions: nested objects are depth limited too', () => {
  const nest = (n: number): unknown => { let v: unknown = 1; for (let i = 0; i < n; i++) v = { k: v }; return v; };
  const f = (n: number) => ({ functions: { f: () => nest(n) } });
  assert.deepEqual(Object.keys(evaluate('f()', {}, f(20)) as object), ['k']);
  assert.throws(() => evaluate('f()', {}, f(21)), (e) => e instanceof ExpressionLimitError && /^a function returned data nested too deeply$/.test((e as Error).message));
  assert.throws(() => evaluate('f()', {}, f(60)), ExpressionLimitError);
});

test('default sort merges long runs correctly (galloping merges use both signs of the comparison)', () => {
  const pad = (n: number) => String(n).padStart(3, '0');
  const run = (c: string, n = 120) => Array.from({ length: n }, (_, i) => c + pad(i));
  const a = run('a'), b = run('b'), c = run('c');
  for (const input of [[...a, ...c, ...b], [...b, ...a, ...c], [...c, ...b, ...a], [...c, ...a, ...b].reverse(), [...a, ...b, ...a, ...b, ...c, ...c]]) {
    assert.deepEqual(ev('w.sort()', { w: input }), [...input].sort());
  }
  assert.deepEqual(ev('w.sort()', { w: [...run('x', 70), ...run('m', 70), ...run('x', 70)] }), [...run('m', 70), ...run('x', 70), ...run('x', 70)].sort());
  const mixed = [...Array.from({ length: 60 }, (_, i) => i * 2 + 1), ...run('k', 60), ...Array.from({ length: 60 }, (_, i) => i * 2)];
  const shown = (v: unknown) => String(v);
  assert.deepEqual((ev('w.sort()', { w: mixed }) as unknown[]).map(shown), [...mixed].sort((p, q) => (typeof p === 'number' && typeof q === 'number' ? p - q : shown(p) < shown(q) ? -1 : shown(p) > shown(q) ? 1 : 0)).map(shown));
});

test('index zero is an index', () => {
  assert.equal(ev('"abc"[0]'), 'a');
  assert.equal(ev('"abc"["0"]'), 'a');
  assert.equal(ev('[7, 8][0]'), 7);
  assert.equal(ev('x[0]', { x: [5] }), 5);
  assert.equal(ev('x["0"]', { x: [5] }), 5);
  assert.equal(ev('[7, 8]["00"]'), undefined);
  assert.equal(ev('"abc"["00"]'), undefined);
});
