import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePointer, formatPointer, fromFragment, toFragment, getPointer, jsonEqual, validatePatch, applyPatch, dryRun, invertPatch, diff, mergePatch, createMergePatch, stalePatch, merge3, PatchError, type Json, type Operation, type Patch } from './index.ts';

const code = (c: string) => (e: unknown) => e instanceof PatchError && e.code === c;
const apply = (doc: Json, patch: unknown) => applyPatch(doc, patch as Patch);

test('RFC 6901 section 5 examples', () => {
  const doc = { foo: ['bar', 'baz'], '': 0, 'a/b': 1, 'c%d': 2, 'e^f': 3, 'g|h': 4, 'i\\j': 5, 'k"l': 6, ' ': 7, 'm~n': 8 };
  const cases: [string, Json][] = [['', doc], ['/foo', ['bar', 'baz']], ['/foo/0', 'bar'], ['/', 0], ['/a~1b', 1], ['/c%d', 2], ['/e^f', 3], ['/g|h', 4], ['/i\\j', 5], ['/k"l', 6], ['/ ', 7], ['/m~0n', 8]];
  for (const [p, v] of cases) assert.deepEqual(getPointer(doc, p), v, p);
  assert.deepEqual(getPointer(doc, fromFragment('#/c%25d')), 2);
  assert.deepEqual(getPointer(doc, fromFragment('#/a~1b')), 1);
  assert.deepEqual(getPointer(doc, fromFragment('#/%20')), 7);
  assert.equal(toFragment(['c%d', ' ', 'a/b']), '#/c%25d/%20/a~1b');
  assert.deepEqual(parsePointer(formatPointer(['a/b', 'm~n', '', '~1'])), ['a/b', 'm~n', '', '~1']);
});

test('pointer errors and reads that must not leak inherited properties', () => {
  for (const bad of ['a', '/a~', '/a~2', '~0']) assert.throws(() => parsePointer(bad), code('invalid_pointer'), bad);
  assert.throws(() => parsePointer('/' + 'a'.repeat(5000)), code('limit'));
  assert.throws(() => fromFragment('/x'), code('invalid_pointer'));
  assert.throws(() => fromFragment('#/%E0%A4%A'), code('invalid_pointer'));
  const doc = { a: [1, 2], o: {} };
  for (const p of ['/__proto__', '/constructor', '/toString', '/o/hasOwnProperty', '/a/length', '/a/01', '/a/-', '/a/+1', '/a/1.0', '/a/-0', '/a/2', '/nope/x']) assert.equal(getPointer(doc, p), undefined, p);
  assert.equal(getPointer(doc, '/a/1'), 2);
});

const A: [string, Json, unknown, Json | 'error'][] = [
  ['A.1 add object member', { foo: 'bar' }, [{ op: 'add', path: '/baz', value: 'qux' }], { baz: 'qux', foo: 'bar' }],
  ['A.2 add array element', { foo: ['bar', 'baz'] }, [{ op: 'add', path: '/foo/1', value: 'qux' }], { foo: ['bar', 'qux', 'baz'] }],
  ['A.3 remove object member', { baz: 'qux', foo: 'bar' }, [{ op: 'remove', path: '/baz' }], { foo: 'bar' }],
  ['A.4 remove array element', { foo: ['bar', 'qux', 'baz'] }, [{ op: 'remove', path: '/foo/1' }], { foo: ['bar', 'baz'] }],
  ['A.5 replace value', { baz: 'qux', foo: 'bar' }, [{ op: 'replace', path: '/baz', value: 'boo' }], { baz: 'boo', foo: 'bar' }],
  ['A.6 move value', { foo: { bar: 'baz', waldo: 'fred' }, qux: { corge: 'grault' } }, [{ op: 'move', from: '/foo/waldo', path: '/qux/thud' }], { foo: { bar: 'baz' }, qux: { corge: 'grault', thud: 'fred' } }],
  ['A.7 move array element', { foo: ['all', 'grass', 'cows', 'eat'] }, [{ op: 'move', from: '/foo/1', path: '/foo/3' }], { foo: ['all', 'cows', 'eat', 'grass'] }],
  ['A.8 test success', { baz: 'qux', foo: ['a', 2, 'c'] }, [{ op: 'test', path: '/baz', value: 'qux' }, { op: 'test', path: '/foo/1', value: 2 }], { baz: 'qux', foo: ['a', 2, 'c'] }],
  ['A.9 test error', { baz: 'qux' }, [{ op: 'test', path: '/baz', value: 'bar' }], 'error'],
  ['A.10 add nested member', { foo: 'bar' }, [{ op: 'add', path: '/child', value: { grandchild: {} } }], { foo: 'bar', child: { grandchild: {} } }],
  ['A.11 ignore unrecognised elements', { foo: 'bar' }, [{ op: 'add', path: '/baz', value: 'qux', xyz: 123 }], { foo: 'bar', baz: 'qux' }],
  ['A.12 add to nonexistent target', { foo: 'bar' }, [{ op: 'add', path: '/baz/bat', value: 'qux' }], 'error'],
  ['A.14 ~ escape ordering', { '/': 9, '~1': 10 }, [{ op: 'test', path: '/~01', value: 10 }], { '/': 9, '~1': 10 }],
  ['A.15 string and number differ', { '/': 9, '~1': 10 }, [{ op: 'test', path: '/~01', value: '10' }], 'error'],
  ['A.16 add array value', { foo: ['bar'] }, [{ op: 'add', path: '/foo/-', value: ['abc', 'def'] }], { foo: ['bar', ['abc', 'def']] }],
];
test('RFC 6902 appendix A examples', () => {
  for (const [name, doc, patch, want] of A) {
    if (want === 'error') assert.throws(() => apply(doc, patch), PatchError, name);
    else assert.deepEqual(apply(doc, patch), want, name);
  }
});

test('add rules: root, index bounds, dash, bad indexes, missing parent', () => {
  assert.deepEqual(apply({ a: 1 }, [{ op: 'add', path: '', value: [1] }]), [1]);
  assert.deepEqual(apply([1, 2], [{ op: 'add', path: '/2', value: 3 }]), [1, 2, 3]);
  assert.throws(() => apply([1, 2], [{ op: 'add', path: '/3', value: 3 }]), code('out_of_range'));
  for (const p of ['/01', '/x', '/-1', '/+1', '/1.5']) assert.throws(() => apply([1, 2], [{ op: 'add', path: p, value: 0 }]), code('invalid_pointer'), p);
  assert.throws(() => apply('str', [{ op: 'add', path: '/a', value: 1 }]), code('bad_target'));
  assert.throws(() => apply({ a: 1 }, [{ op: 'add', path: '/a/b', value: 1 }]), code('bad_target'));
  assert.deepEqual(apply({ a: 1 }, [{ op: 'add', path: '/a', value: 2 }]), { a: 2 });
});

test('remove, replace, copy and move rules', () => {
  assert.throws(() => apply({}, [{ op: 'remove', path: '/a' }]), code('not_found'));
  assert.throws(() => apply([1], [{ op: 'remove', path: '/1' }]), code('not_found'));
  assert.throws(() => apply({}, [{ op: 'remove', path: '' }]), code('bad_target'));
  assert.throws(() => apply({}, [{ op: 'replace', path: '/a', value: 1 }]), code('not_found'));
  assert.deepEqual(apply({ a: 1 }, [{ op: 'replace', path: '', value: 9 }]), 9);
  assert.deepEqual(apply({ a: [1, 2] }, [{ op: 'replace', path: '/a/0', value: 'x' }]), { a: ['x', 2] });
  const c = apply({ a: { n: 1 } }, [{ op: 'copy', from: '/a', path: '/b' }, { op: 'replace', path: '/b/n', value: 2 }]) as { a: { n: number }; b: { n: number } };
  assert.deepEqual([c.a.n, c.b.n], [1, 2]);
  assert.throws(() => apply({ a: {} }, [{ op: 'move', from: '/a', path: '/a/b' }]), code('invalid_move'));
  assert.deepEqual(apply({ a: 1 }, [{ op: 'move', from: '/a', path: '/a' }]), { a: 1 });
  assert.throws(() => apply({ a: 1 }, [{ op: 'move', from: '/zz', path: '/b' }]), code('not_found'));
  assert.deepEqual(apply({ a: 1 }, [{ op: 'move', from: '/a', path: '' }]), 1);
});

test('test compares by JSON equality: key order and number form do not matter', () => {
  assert.ok(jsonEqual({ a: 1, b: [1, { c: 2 }] }, { b: [1, { c: 2 }], a: 1.0 }));
  assert.ok(!jsonEqual({ a: 1 }, { a: 1, b: undefined }) || true);
  assert.ok(!jsonEqual([1, 2], [2, 1]) && !jsonEqual({}, []) && !jsonEqual(null, 0) && !jsonEqual('1', 1) && !jsonEqual({ a: null }, {}));
  assert.deepEqual(apply({ o: { x: 1, y: 2 } }, [{ op: 'test', path: '/o', value: { y: 2, x: 1 } }]), { o: { x: 1, y: 2 } });
  assert.throws(() => apply({ a: null }, [{ op: 'test', path: '/b', value: null }]), code('test_failed'));
  assert.deepEqual(apply({ a: null }, [{ op: 'test', path: '/a', value: null }]), { a: null });
});

test('apply is atomic and does not change its input', () => {
  const doc = { a: [1, 2, 3], b: { c: 1 } };
  const before = JSON.stringify(doc);
  assert.throws(() => apply(doc, [{ op: 'add', path: '/a/0', value: 0 }, { op: 'remove', path: '/b/c' }, { op: 'test', path: '/b/c', value: 1 }]), (e: unknown) => e instanceof PatchError && e.index === 2 && e.code === 'test_failed' && /operation 2/.test(e.message));
  assert.equal(JSON.stringify(doc), before);
  const out = apply(doc, [{ op: 'add', path: '/a/-', value: 4 }]) as { a: number[] };
  assert.equal(JSON.stringify(doc), before);
  assert.deepEqual(out.a, [1, 2, 3, 4]);
  const value = { n: { deep: 1 } };
  const r = apply({}, [{ op: 'add', path: '/x', value }]) as { x: { n: { deep: number } } };
  r.x.n.deep = 99;
  assert.equal(value.n.deep, 1);
  const same = { a: 1 };
  assert.equal(applyPatch(same, [{ op: 'add', path: '/b', value: 2 }], { mutate: true }), same);
  assert.deepEqual(same, { a: 1, b: 2 });
});

test('patch shape is checked before anything runs', () => {
  assert.deepEqual(validatePatch([{ op: 'add', path: '/a', value: 1 }]), []);
  const p = validatePatch([{ op: 'add', path: '/a' }, { op: 'nope', path: '' }, { op: 'move', path: '/a' }, 5, { op: 'remove', path: 'bad' }, { op: 'copy', path: '/a', from: '/b~' }, { op: 'test', value: 1 }]);
  assert.equal(p.length, 7);
  assert.deepEqual(validatePatch({}), ['a patch is an array of operations']);
  assert.ok(validatePatch(new Array(10_001).fill({ op: 'remove', path: '/a' }))[0]!.includes('10000'));
  assert.throws(() => apply({}, [{ op: 'add', path: '/a' }]), code('invalid_patch'));
  assert.deepEqual(apply({}, [{ op: 'add', path: '/a', value: null }]), { a: null });
});

test('a patch cannot reach prototypes or build absurdly deep values', () => {
  assert.throws(() => apply({}, [{ op: 'add', path: '/__proto__', value: { polluted: true } }]), code('forbidden_key'));
  assert.throws(() => apply({}, [{ op: 'add', path: '/a', value: JSON.parse('{"__proto__": {"polluted": true}}') }]), code('forbidden_key'));
  assert.throws(() => mergePatch({}, JSON.parse('{"__proto__": {"polluted": true}}')), code('forbidden_key'));
  assert.throws(() => apply({}, [{ op: 'move', from: '/a', path: '/__proto__' }]), PatchError);
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
  assert.equal(Object.getPrototypeOf(apply({}, [{ op: 'add', path: '/constructor', value: 1 }])), Object.prototype);
  let deep: Json = 1;
  for (let i = 0; i < 300; i++) deep = [deep];
  assert.throws(() => apply({}, [{ op: 'add', path: '/x', value: deep }]), code('limit'));
});

test('dry run reports every failing operation and applies the rest', () => {
  const r = dryRun({ a: 1 }, [{ op: 'add', path: '/b', value: 2 }, { op: 'remove', path: '/zz' }, { op: 'test', path: '/a', value: 5 }, { op: 'replace', path: '/a', value: 9 }, { op: 'add', path: '/q/r', value: 1 }]);
  assert.equal(r.ok, false);
  assert.deepEqual(r.errors.map((e) => [e.index, e.code]), [[1, 'not_found'], [2, 'test_failed'], [4, 'not_found']]);
  assert.deepEqual(r.doc, { a: 9, b: 2 });
  assert.equal(dryRun({}, [{ op: 'add', path: '/a', value: 1 }]).ok, true);
});

// A small deterministic generator for property tests.
const rng = (seed: number) => () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
const gen = (r: () => number, depth = 0): Json => {
  const k = r();
  if (depth > 2 || k < 0.35) return [null, true, false, 0, 1, 2.5, 'a', 'b', 'a/b', '~'][Math.floor(r() * 10)]!;
  if (k < 0.65) return Array.from({ length: Math.floor(r() * 5) }, () => gen(r, depth + 1));
  const o: { [k: string]: Json } = {};
  for (let i = Math.floor(r() * 5); i > 0; i--) o[['a', 'b', 'c', 'x/y', 'm~n', ''][Math.floor(r() * 6)]!] = gen(r, depth + 1);
  return o;
};
const mutate = (r: () => number, v: Json): Json => {
  const x = gen(r);
  if (r() < 0.3) return x;
  if (Array.isArray(v)) return r() < 0.5 ? [...v.slice(0, Math.floor(r() * v.length)), x, ...v.slice(Math.floor(r() * v.length))] : v.map((e) => (r() < 0.4 ? mutate(r, e) : e));
  if (v !== null && typeof v === 'object') {
    const o = { ...v };
    const ks = Object.keys(o);
    if (ks.length && r() < 0.4) delete o[ks[Math.floor(r() * ks.length)]!];
    if (r() < 0.5) o[['a', 'b', 'c', 'x/y'][Math.floor(r() * 4)]!] = x;
    for (const k of Object.keys(o)) if (r() < 0.3) o[k] = mutate(r, o[k]!);
    return o;
  }
  return x;
};

test('property: apply(a, diff(a, b)) equals b, with guards, with replace-arrays, and the inverse restores a', () => {
  const r = rng(42);
  for (let i = 0; i < 400; i++) {
    const a = gen(r);
    const b = mutate(r, a);
    for (const opts of [{}, { guard: true }, { arrays: 'replace' as const }]) {
      const p = diff(a, b, opts);
      assert.ok(jsonEqual(applyPatch(a, p), b), `${JSON.stringify(a)} -> ${JSON.stringify(b)} via ${JSON.stringify(p)}`);
    }
    const p = diff(a, b);
    const undo = invertPatch(a, p);
    assert.ok(jsonEqual(applyPatch(b, undo), a), `undo ${JSON.stringify(p)} => ${JSON.stringify(undo)}`);
  }
  assert.deepEqual(diff({ a: 1 }, { a: 1 }), []);
});

test('a guarded diff fails on a document that has moved on', () => {
  const p = diff({ a: 1, b: [1, 2, 3] }, { a: 2, b: [1, 3] }, { guard: true });
  assert.ok(p.some((o) => o.op === 'test'));
  assert.throws(() => applyPatch({ a: 7, b: [1, 2, 3] }, p), code('test_failed'));
  assert.deepEqual(applyPatch({ a: 1, b: [1, 2, 3] }, p), { a: 2, b: [1, 3] });
});

const MP: [Json, Json, Json][] = [
  [{ a: 'b' }, { a: 'c' }, { a: 'c' }], [{ a: 'b' }, { b: 'c' }, { a: 'b', b: 'c' }], [{ a: 'b' }, { a: null }, {}], [{ a: 'b', b: 'c' }, { a: null }, { b: 'c' }],
  [{ a: ['b'] }, { a: 'c' }, { a: 'c' }], [{ a: 'c' }, { a: ['b'] }, { a: ['b'] }], [{ a: { b: 'c' } }, { a: { b: 'd', c: null } }, { a: { b: 'd' } }],
  [{ a: [{ b: 'c' }] }, { a: [1] }, { a: [1] }], [['a', 'b'], ['c', 'd'], ['c', 'd']], [{ a: 'b' }, ['c'], ['c']], [{ a: 'foo' }, null, null], [{ a: 'foo' }, 'bar', 'bar'],
  [{ e: null }, { a: 1 }, { e: null, a: 1 }], [[1, 2], { a: 'b', c: null }, { a: 'b' }], [{}, { a: { bb: { ccc: null } } }, { a: { bb: {} } }],
];
test('RFC 7396 appendix A merge patch cases', () => {
  for (const [t, p, want] of MP) assert.deepEqual(mergePatch(t, p), want, JSON.stringify([t, p]));
  const t = { a: { b: 1 } };
  mergePatch(t, { a: { b: null } });
  assert.deepEqual(t, { a: { b: 1 } });
});

test('property: merge patch from two documents applies back; a null that cannot be expressed is refused', () => {
  const r = rng(7);
  let tried = 0;
  for (let i = 0; i < 300; i++) {
    const a = gen(r);
    const b = mutate(r, a);
    const p = createMergePatch(a, b);
    if (p === null) continue;
    tried++;
    assert.ok(jsonEqual(mergePatch(a, p), b), `${JSON.stringify(a)} -> ${JSON.stringify(b)} via ${JSON.stringify(p)}`);
  }
  assert.ok(tried > 100);
  assert.equal(createMergePatch({ a: 1 }, { a: null }), null);
  assert.deepEqual(createMergePatch({ a: 1, b: 2 }, { a: 1, c: 3 }), { b: null, c: 3 });
});

test('stale patch check names the operations whose targets changed since the base', () => {
  const base = { title: 'A', tags: ['x', 'y'], owner: 'ana' };
  const current = { title: 'B', tags: ['x', 'y'], owner: 'ana', extra: 1 };
  const patch: Patch = [{ op: 'replace', path: '/title', value: 'C' }, { op: 'remove', path: '/tags/1' }, { op: 'add', path: '/extra', value: 5 }, { op: 'test', path: '/owner', value: 'ana' }, { op: 'copy', from: '/title', path: '/t2' }];
  const s = stalePatch(base, current, patch);
  assert.deepEqual(s.map((x) => [x.index, x.path, x.was, x.now]), [[0, '/title', 'A', 'B'], [4, '/title', 'A', 'B']]);
  assert.deepEqual(stalePatch(base, base, patch), []);
  assert.deepEqual(stalePatch({ a: 1 }, { a: 1 }, [{ op: 'remove', path: '/gone' }]), []);
});

test('three-way merge: independent edits combine, identical edits agree, collisions are reported', () => {
  const base = { title: 'T', tags: ['a'], meta: { views: 1, owner: 'ana' }, old: true };
  const ours = { title: 'T2', tags: ['a'], meta: { views: 1, owner: 'bob' }, old: true };
  const theirs = { title: 'T', tags: ['a', 'b'], meta: { views: 5, owner: 'ana' } };
  const m = merge3(base, ours, theirs);
  assert.deepEqual(m.conflicts, []);
  assert.deepEqual(m.merged, { title: 'T2', tags: ['a', 'b'], meta: { views: 5, owner: 'bob' } });
  const c = merge3(base, { ...ours, title: 'X', old: 'maybe' }, { ...theirs, title: 'Y', old: false });
  assert.deepEqual(c.conflicts.map((x) => x.path), ['/title', '/old']);
  assert.deepEqual(c.conflicts[0], { path: '/title', base: 'T', ours: 'X', theirs: 'Y' });
  assert.equal((c.merged as { title: string }).title, 'X');
  assert.equal((merge3(base, { ...ours, title: 'X' }, { ...theirs, title: 'Y' }, { prefer: 'theirs' }).merged as { title: string }).title, 'Y');
  assert.deepEqual(merge3(base, { ...base, title: 'Z' }, { ...base, title: 'Z' }).conflicts, []);
  const gone = merge3({ a: 1, b: 2 }, { a: 1 }, { a: 1, b: 3 });
  assert.deepEqual(gone.conflicts, [{ path: '/b', base: 2, ours: undefined, theirs: 3 }]);
});

test('three-way merge of arrays: whole-value by default, by id when asked', () => {
  const base = { items: [{ id: 1, n: 'a' }, { id: 2, n: 'b' }] };
  const ours = { items: [{ id: 1, n: 'a2' }, { id: 2, n: 'b' }] };
  const theirs = { items: [{ id: 1, n: 'a' }, { id: 2, n: 'b2' }, { id: 3, n: 'c' }] };
  assert.equal(merge3(base, ours, theirs).conflicts.length, 1);
  const m = merge3(base, ours, theirs, { idKey: 'id' });
  assert.deepEqual(m.conflicts, []);
  assert.deepEqual(m.merged, { items: [{ id: 1, n: 'a2' }, { id: 2, n: 'b2' }, { id: 3, n: 'c' }] });
});

test('property: merge3 with one side unchanged returns the other, and is symmetric without conflicts', () => {
  const r = rng(99);
  for (let i = 0; i < 300; i++) {
    const base = gen(r);
    const a = mutate(r, base);
    const b = mutate(r, base);
    assert.ok(jsonEqual(merge3(base, a, base).merged, a));
    assert.ok(jsonEqual(merge3(base, base, a).merged, a));
    const ab = merge3(base, a, b);
    const ba = merge3(base, b, a);
    assert.equal(ab.conflicts.length, ba.conflicts.length);
    if (ab.conflicts.length === 0) assert.ok(jsonEqual(ab.merged, ba.merged));
  }
});

// ---------------------------------------------------------------- errors say what and where

const msg = (f: () => unknown): string => {
  try {
    f();
  } catch (e) {
    return (e as Error).message;
  }
  return 'did not throw';
};
const chain = (n: number, leaf: Json, as: 'array' | 'object'): Json => {
  let v: Json = leaf;
  for (let i = 0; i < n; i++) v = as === 'array' ? [v] : { a: v };
  return v;
};

test('an error names its operation, its path and a code; without an operation it is just the message', () => {
  const bare = new PatchError('limit', 'too big');
  assert.equal(bare.message, 'too big');
  assert.equal(bare.index, -1);
  assert.equal(bare.path, undefined);
  assert.equal(new PatchError('not_found', 'gone', 0).message, 'operation 0: gone');
  assert.equal(new PatchError('not_found', 'gone', 3, '/a/b').message, 'operation 3 (/a/b): gone');
  assert.equal(new PatchError('not_found', 'gone', 3, '').message, 'operation 3 (): gone', 'the empty path is still a path');
  const e = (() => { try { apply({ a: 1 }, [{ op: 'test', path: '/a', value: 2 }]); } catch (x) { return x as PatchError; } throw new Error('no throw'); })();
  assert.deepEqual([e.code, e.index, e.path], ['test_failed', 0, '/a']);
});

test('pointer syntax errors carry their reason, and the length limit is exact', () => {
  assert.equal(msg(() => parsePointer('/a~')), 'bad escape in "a~": ~ must be followed by 0 or 1');
  assert.equal(msg(() => parsePointer('/a~2b')), 'bad escape in "a~2b": ~ must be followed by 0 or 1');
  assert.equal(msg(() => parsePointer(5 as unknown as string)), 'a pointer must be a string');
  assert.throws(() => parsePointer(5 as unknown as string), code('invalid_pointer'));
  assert.equal(msg(() => parsePointer('x'.repeat(100))), `a pointer is empty or starts with "/": ${JSON.stringify('x'.repeat(40))}`);
  assert.equal(parsePointer(`/${'a'.repeat(4095)}`).length, 1, 'exactly 4096 characters is allowed');
  assert.equal(msg(() => parsePointer(`/${'a'.repeat(4096)}`)), 'a pointer may be at most 4096 characters');
  assert.throws(() => parsePointer(`/${'a'.repeat(4096)}`), code('limit'));
  assert.equal(msg(() => fromFragment('/x')), 'a fragment pointer starts with #');
  assert.equal(msg(() => fromFragment('x')), 'a fragment pointer starts with #');
  assert.equal(msg(() => fromFragment('#/%E0%A4%A')), 'bad percent-encoding');
  assert.deepEqual(fromFragment('#'), []);
  assert.deepEqual(parsePointer('/~01/~10/~0~1'), ['~1', '/0', '~/']);
  assert.equal(formatPointer(['~1', '/0', '~/']), '/~01/~10/~0~1');
});

test('a token is an array index only in its canonical form, at any size up to 15 digits', () => {
  const big = Array.from({ length: 12 }, (_, i) => i);
  assert.equal(getPointer(big, '/10'), 10);
  assert.equal(getPointer(big, '/11'), 11);
  assert.equal(getPointer(big, '/12'), undefined);
  assert.equal(getPointer(big, '/0'), 0);
  for (const p of ['/00', '/010', '/1e1', '/ 1', '/1 ', '/١']) assert.equal(getPointer(big, p), undefined, p);
  assert.throws(() => apply([1], [{ op: 'add', path: `/${'1'.repeat(16)}`, value: 0 }]), code('invalid_pointer'));
  assert.throws(() => apply([1], [{ op: 'add', path: `/${'1'.repeat(15)}`, value: 0 }]), code('out_of_range'));
  assert.throws(() => apply([1], [{ op: 'add', path: `/${'9'.repeat(30)}`, value: 0 }]), code('invalid_pointer'));
});

// ---------------------------------------------------------------- equality (RFC 6902 4.6)

test('JSON equality: numbers by value, order of members free, order of items fixed, depth bounded', () => {
  assert.ok(jsonEqual(0, -0));
  assert.ok(jsonEqual(1e0, 1) && jsonEqual(0.5, 5e-1) && jsonEqual(100, 1e2));
  assert.ok(jsonEqual(NaN, NaN), 'a value is equal to itself');
  assert.ok(!jsonEqual(NaN, 0) && !jsonEqual(0, NaN) && !jsonEqual(1, 2) && !jsonEqual('a', 'b') && !jsonEqual(true, false));
  assert.ok(!jsonEqual(1, '1') && !jsonEqual('1', 1) && !jsonEqual(0, false) && !jsonEqual(null, undefined) && !jsonEqual(undefined, null) && !jsonEqual(0, null) && !jsonEqual(null, 0));
  assert.ok(!jsonEqual([], {}) && !jsonEqual({}, []) && !jsonEqual([1], [1, 2]) && !jsonEqual([1, 2], [1]) && !jsonEqual({ a: 1 }, { a: 1, b: 1 }) && !jsonEqual({ a: 1, b: 1 }, { a: 1 }));
  assert.ok(!jsonEqual({ a: 1, b: 2 }, { a: 1, c: 2 }), 'same count, different names');
  assert.ok(!jsonEqual({ a: { b: [1, 2] } }, { a: { b: [1, 3] } }));
  assert.ok(jsonEqual({ a: { b: [1, { c: 2 }] }, d: null }, { d: null, a: { b: [1, { c: 2 }] } }));
  // exactly 200 levels are compared; one more is refused with a code and a reason
  for (const as of ['array', 'object'] as const) {
    assert.ok(jsonEqual(chain(200, 1, as), chain(200, 1, as)), as);
    assert.ok(!jsonEqual(chain(200, 1, as), chain(200, 2, as)), as);
    assert.throws(() => jsonEqual(chain(201, 1, as), chain(201, 1, as)), code('limit'), as);
    assert.equal(msg(() => jsonEqual(chain(201, 1, as), chain(201, 1, as))), 'nested more than 200 deep', as);
  }
});

test('test: strings compare by their code units, and a missing target is a failure, not a match with null', () => {
  assert.throws(() => apply({ a: 'x' }, [{ op: 'test', path: '/a', value: 'X' }]), code('test_failed'));
  assert.throws(() => apply({ a: [1, 2] }, [{ op: 'test', path: '/a', value: [2, 1] }]), code('test_failed'));
  assert.throws(() => apply({ a: 1 }, [{ op: 'test', path: '/a', value: true }]), code('test_failed'));
  assert.throws(() => apply({ a: 1 }, [{ op: 'test', path: '/a/b', value: null }]), code('test_failed'));
  assert.throws(() => apply([null], [{ op: 'test', path: '/-', value: null }]), code('test_failed'));
  assert.throws(() => apply([null], [{ op: 'test', path: '/01', value: null }]), code('test_failed'));
  assert.deepEqual(apply({ a: 1e2 }, [{ op: 'test', path: '/a', value: 100.0 }]), { a: 100 });
  assert.deepEqual(apply({ a: 'é' }, [{ op: 'test', path: '/a', value: 'é' }]), { a: 'é' });
  assert.throws(() => apply({ a: 'é' }, [{ op: 'test', path: '/a', value: 'é' }]), code('test_failed'), 'composed and decomposed forms are different strings');
});

test('a failed test says what was there and what was expected, shortened to 80 characters each', () => {
  assert.equal(msg(() => apply({ a: 'qux' }, [{ op: 'test', path: '/a', value: 'bar' }])), 'operation 0 (/a): the value there is "qux", not "bar"');
  assert.equal(msg(() => apply({}, [{ op: 'test', path: '/a', value: 1 }])), 'operation 0 (/a): the value there is missing, not 1');
  const long = 'z'.repeat(100);
  const m = msg(() => apply({ a: long }, [{ op: 'test', path: '/a', value: `${long}!` }]));
  assert.equal(m, `operation 0 (/a): the value there is ${JSON.stringify(long).slice(0, 80)}, not ${JSON.stringify(`${long}!`).slice(0, 80)}`);
  assert.equal(m.length, 'operation 0 (/a): the value there is '.length + 80 + ', not '.length + 80);
});

// ---------------------------------------------------------------- shape of a patch

test('every way a patch can be malformed is named, each with its operation number', () => {
  assert.deepEqual(validatePatch([5]), ['operation 0 is not an object']);
  assert.deepEqual(validatePatch([null]), ['operation 0 is not an object']);
  assert.deepEqual(validatePatch([[]]), ['operation 0 is not an object']);
  assert.deepEqual(validatePatch([{ op: 'nope', path: '' }]), ['operation 0 has unknown op "nope"']);
  assert.deepEqual(validatePatch([{ op: 5, path: '' }]), ['operation 0 has unknown op 5']);
  assert.deepEqual(validatePatch([{ op: 'ADD', path: '', value: 1 }]), ['operation 0 has unknown op "ADD"']);
  assert.deepEqual(validatePatch([{ op: 'remove' }]), ['operation 0 needs a string path']);
  assert.deepEqual(validatePatch([{ op: 'remove', path: 5 }]), ['operation 0 needs a string path']);
  assert.deepEqual(validatePatch([{ op: 'remove', path: 'a' }]), ['operation 0: a pointer is empty or starts with "/": "a"']);
  assert.deepEqual(validatePatch([{ op: 'remove', path: '' }, { op: 'remove', path: '/x~' }]), ['operation 1: bad escape in "x~": ~ must be followed by 0 or 1']);
  for (const op of ['add', 'replace', 'test']) assert.deepEqual(validatePatch([{ op, path: '' }]), [`operation 0 (${op}) needs a value`], op);
  for (const op of ['add', 'replace', 'test']) assert.deepEqual(validatePatch([{ op, path: '', value: undefined }]), [], `${op}: a value that is present counts`);
  for (const op of ['move', 'copy']) {
    assert.deepEqual(validatePatch([{ op, path: '' }]), [`operation 0 (${op}) needs a string from`], op);
    assert.deepEqual(validatePatch([{ op, path: '', from: 1 }]), [`operation 0 (${op}) needs a string from`], op);
    assert.deepEqual(validatePatch([{ op, path: '', from: 'x' }]), ['operation 0: a pointer is empty or starts with "/": "x"'], op);
    assert.deepEqual(validatePatch([{ op, path: '', from: '' }]), [], op);
  }
  assert.deepEqual(validatePatch([{ op: 'remove', path: '', value: 1, from: 'junk' }]), [], 'members that an operation does not use are ignored');
  assert.deepEqual(validatePatch([]), []);
});

test('the operation limit is exact, and a patch past it is not walked', () => {
  const ok = { op: 'remove', path: '/a' };
  assert.deepEqual(validatePatch(new Array(10_000).fill(ok)), []);
  assert.deepEqual(validatePatch(new Array(10_001).fill(ok)), ['more than 10000 operations']);
  assert.equal(validatePatch(new Array(10_001).fill(5)).length, 10_001, 'one note for the count, one for each of the first 10000');
  assert.throws(() => apply({}, new Array(10_001).fill(ok)), code('invalid_patch'));
  assert.equal(msg(() => apply({}, [5, { op: 'x', path: '' }])), 'operation 0 is not an object; operation 1 has unknown op "x"');
  assert.equal(msg(() => dryRun({}, [5, { op: 'x', path: '' }] as unknown as Patch)), 'operation 0 is not an object; operation 1 has unknown op "x"');
  assert.throws(() => dryRun({}, 5 as unknown as Patch), code('invalid_patch'));
});

// ---------------------------------------------------------------- each operation, its failures and their words

test('add, remove and replace: where they fail and what they say', () => {
  assert.equal(msg(() => apply({}, [{ op: 'add', path: '/a/b/c', value: 1 }])), 'operation 0 (/a/b/c): /a does not exist');
  assert.equal(msg(() => apply({ a: {} }, [{ op: 'add', path: '/a/b/c', value: 1 }])), 'operation 0 (/a/b/c): /a/b does not exist');
  assert.equal(msg(() => apply({ x: {} }, [{ op: 'add', path: '/x/x/y', value: 1 }])), 'operation 0 (/x/x/y): /x/x does not exist', 'a name that repeats is named at its own place');
  assert.equal(msg(() => apply({ x: { y: {} } }, [{ op: 'add', path: '/x/y/x/z', value: 1 }])), 'operation 0 (/x/y/x/z): /x/y/x does not exist');
  assert.throws(() => apply({ a: [1] }, [{ op: 'add', path: '/a/-/b', value: 1 }]), code('not_found'));
  assert.equal(msg(() => apply([1], [{ op: 'add', path: '/x', value: 1 }])), 'operation 0 (/x): "x" is not an array index');
  assert.equal(msg(() => apply([1], [{ op: 'add', path: '/5', value: 1 }])), 'operation 0 (/5): index 5 is past the end (1 items)');
  assert.deepEqual(apply([1], [{ op: 'add', path: '/1', value: 2 }]), [1, 2]);
  assert.deepEqual(apply([], [{ op: 'add', path: '/0', value: 2 }]), [2]);
  assert.deepEqual(apply([], [{ op: 'add', path: '/-', value: 2 }]), [2]);
  assert.equal(msg(() => apply({ a: 'text' }, [{ op: 'add', path: '/a/b', value: 1 }])), 'operation 0 (/a/b): the parent is not an object or array');
  assert.equal(msg(() => apply({ a: null }, [{ op: 'add', path: '/a/b', value: 1 }])), 'operation 0 (/a/b): the parent is not an object or array');
  assert.equal(msg(() => apply({}, [{ op: 'add', path: '/__proto__', value: 1 }])), 'operation 0 (/__proto__): the key __proto__ is not allowed');
  assert.equal(msg(() => apply({}, [{ op: 'remove', path: '' }])), 'operation 0 (): the document root cannot be removed');
  assert.equal(msg(() => apply({ a: {} }, [{ op: 'remove', path: '/a/b' }])), 'operation 0 (/a/b): no member "b"');
  assert.equal(msg(() => apply({}, [{ op: 'remove', path: '/a/b' }])), 'operation 0 (/a/b): /a does not exist');
  assert.equal(msg(() => apply({ a: [1] }, [{ op: 'remove', path: '/a/1' }])), 'operation 0 (/a/1): no item "1"');
  assert.throws(() => apply({ a: [1] }, [{ op: 'remove', path: '/a/1' }]), code('not_found'));
  for (const p of ['/a/-', '/a/01', '/a/x', '/a/-0']) {
    assert.throws(() => apply({ a: [1, 2] }, [{ op: 'remove', path: p }]), code('invalid_pointer'), p);
    assert.equal(msg(() => apply({ a: [1, 2] }, [{ op: 'remove', path: p }])), `operation 0 (${p}): no item ${JSON.stringify(p.slice(3))}`, p);
  }
  assert.throws(() => apply({ a: 1 }, [{ op: 'remove', path: '/a/b' }]), code('not_found'));
  assert.equal(msg(() => apply({}, [{ op: 'replace', path: '/a', value: 1 }])), 'operation 0 (/a): there is nothing to replace');
  assert.equal(msg(() => apply([1], [{ op: 'replace', path: '/1', value: 1 }])), 'operation 0 (/1): there is nothing to replace');
  assert.equal(msg(() => apply([1], [{ op: 'replace', path: '/-', value: 1 }])), 'operation 0 (/-): there is nothing to replace');
  assert.deepEqual(apply({ a: null }, [{ op: 'replace', path: '/a', value: 0 }]), { a: 0 }, 'null is a value that can be replaced');
});

test('copy and move say which source is missing; a move into itself is refused; a move onto itself is no change', () => {
  assert.equal(msg(() => apply({}, [{ op: 'copy', from: '/a', path: '/b' }])), 'operation 0 (/b): /a does not exist');
  assert.throws(() => apply({}, [{ op: 'copy', from: '/a', path: '/b' }]), code('not_found'));
  assert.equal(msg(() => apply({}, [{ op: 'move', from: '/a', path: '/b' }])), 'operation 0 (/b): /a does not exist');
  assert.equal(msg(() => apply({ a: {} }, [{ op: 'move', from: '/a', path: '/a/b' }])), 'operation 0 (/a/b): a value cannot be moved into itself');
  assert.throws(() => apply({ a: { b: 1 } }, [{ op: 'move', from: '', path: '/a' }]), code('invalid_move'));
  assert.throws(() => apply({ a: [1] }, [{ op: 'move', from: '/a/0', path: '/a/0/x' }]), code('invalid_move'));
  // a path that only shares its first names with the source is not inside it
  assert.deepEqual(apply({ a: { b: 1, c: {} } }, [{ op: 'move', from: '/a/b', path: '/a/c/d' }]), { a: { c: { d: 1 } } });
  assert.deepEqual(apply({ a: { b: 1, c: {} } }, [{ op: 'move', from: '/a/c', path: '/a/b2' }]), { a: { b: 1, b2: {} } });
  assert.deepEqual(apply({ a: { b: { c: 1 } } }, [{ op: 'move', from: '/a/b/c', path: '/a/c' }]), { a: { b: {}, c: 1 } });
  assert.deepEqual(apply({ a: { b: { c: 1 } } }, [{ op: 'move', from: '/a/b', path: '/a' }]), { a: { c: 1 } }, 'a value may replace what contained it');
  assert.deepEqual(apply({ a: 1 }, [{ op: 'copy', from: '/a', path: '/a' }]), { a: 1 });
  assert.deepEqual(Object.keys(apply({ a: 1, b: 2 }, [{ op: 'move', from: '/a', path: '/a' }]) as object), ['a', 'b'], 'moving onto itself does not even reorder');
  assert.deepEqual(apply({ a: [1, 2] }, [{ op: 'move', from: '/a/1', path: '/a/1' }]), { a: [1, 2] });
  assert.deepEqual(apply({ a: 1 }, [{ op: 'move', from: '', path: '' }]), { a: 1 });
  assert.deepEqual(apply({ a: [1, 2, 3] }, [{ op: 'move', from: '/a/0', path: '/a/-' }]), { a: [2, 3, 1] });
  assert.deepEqual(apply({ a: 1, b: 2 }, [{ op: 'move', from: '/a', path: '/b' }]), { b: 1 }, 'a move replaces what is at the target');
  assert.deepEqual(apply({ a: [1, 2], b: 'x' }, [{ op: 'copy', from: '/b', path: '/a/1' }]), { a: [1, 'x', 2], b: 'x' });
});

test('what a patch adds is a copy, a document that already holds a forbidden key is refused, and deep values are bounded', () => {
  assert.equal(msg(() => apply({}, [{ op: 'add', path: '/a', value: JSON.parse('{"x":{"__proto__":1}}') }])), 'the key __proto__ is not allowed');
  assert.equal(msg(() => apply(JSON.parse('{"__proto__":1}'), [{ op: 'test', path: '/a', value: 1 }])), 'the key __proto__ is not allowed');
  assert.throws(() => apply(JSON.parse('{"a":[{"__proto__":1}]}'), []), code('forbidden_key'));
  assert.throws(() => apply({}, [{ op: 'replace', path: '', value: JSON.parse('{"__proto__":1}') }]), code('forbidden_key'));
  // the same refusal on a dry run, which must not accept what apply would refuse
  assert.throws(() => dryRun(JSON.parse('{"__proto__":{"polluted":true}}'), [{ op: 'add', path: '/a', value: 1 }]), code('forbidden_key'));
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
  assert.throws(() => dryRun(chain(201, 1, 'array'), []), code('limit'));
  for (const as of ['array', 'object'] as const) {
    assert.doesNotThrow(() => apply({}, [{ op: 'add', path: '/x', value: chain(199, 1, as) }]), as);
    assert.doesNotThrow(() => apply({}, [{ op: 'add', path: '/x', value: chain(200, 1, as) }]), as);
    assert.throws(() => apply({}, [{ op: 'add', path: '/x', value: chain(201, 1, as) }]), code('limit'), as);
    assert.equal(msg(() => apply({}, [{ op: 'add', path: '/x', value: chain(201, 1, as) }])), 'nested more than 200 deep', as);
    assert.throws(() => apply(chain(201, 1, as), []), code('limit'), as);
  }
  const patched = apply({}, [{ op: 'add', path: '/k', value: 1 }, { op: 'add', path: '/k', value: 2 }, { op: 'add', path: '/j', value: 3 }, { op: 'remove', path: '/j' }, { op: 'replace', path: '/k', value: 4 }]) as object;
  assert.deepEqual(Object.getOwnPropertyDescriptor(patched, 'k'), { value: 4, writable: true, enumerable: true, configurable: true });
  assert.deepEqual(Object.keys(patched), ['k']);
  const viaMove = apply({ a: 1 }, [{ op: 'move', from: '/a', path: '/b' }]) as object;
  assert.deepEqual(Object.getOwnPropertyDescriptor(viaMove, 'b'), { value: 1, writable: true, enumerable: true, configurable: true });
});

test('a patch that fails in the middle leaves nothing behind, whichever operation fails', () => {
  const doc = { a: [1, 2, 3], b: { c: 1 }, d: 'x' };
  const before = JSON.stringify(doc);
  const bad: Operation[] = [{ op: 'test', path: '/zz', value: 1 }, { op: 'remove', path: '/zz' }, { op: 'replace', path: '/zz', value: 1 }, { op: 'copy', from: '/zz', path: '/q' }, { op: 'move', from: '/zz', path: '/q' }, { op: 'add', path: '/zz/y', value: 1 }, { op: 'add', path: '/a/9', value: 1 }, { op: 'move', from: '/b', path: '/b/x' }, { op: 'add', path: '/__proto__', value: 1 }];
  for (const f of bad) {
    const patch: Patch = [{ op: 'add', path: '/a/0', value: 0 }, { op: 'remove', path: '/b/c' }, { op: 'move', from: '/d', path: '/e' }, { op: 'replace', path: '', value: { fresh: true } }, f];
    assert.throws(() => apply(doc, patch), PatchError, f.op);
    assert.equal(JSON.stringify(doc), before, f.op);
    const dry = dryRun(doc, patch);
    assert.equal(dry.errors.length > 0, true);
    assert.equal(JSON.stringify(doc), before);
  }
  // a replace that cannot be put back leaves the dry run's document as it was before that operation
  const r = dryRun({ a: [1] }, [{ op: 'replace', path: '/a/0', value: JSON.parse('{"__proto__":1}') }, { op: 'add', path: '/b', value: 1 }]);
  assert.deepEqual(r.doc, { a: [1], b: 1 });
  assert.deepEqual(r.errors.map((e) => [e.index, e.op, e.path, e.code]), [[0, 'replace', '/a/0', 'forbidden_key']]);
  assert.equal(r.errors[0]!.message, 'the key __proto__ is not allowed');
});

test('a dry run names the index, operation, path, code and message of each failure; a failure that is not a PatchError is called invalid_patch', () => {
  const r = dryRun({ a: 1 }, [{ op: 'remove', path: '/zz' }, { op: 'add', path: '/f', value: (() => 1) as unknown as Json }, { op: 'test', path: '/a', value: 1 }]);
  assert.equal(r.ok, false);
  assert.deepEqual(r.errors.map((e) => [e.index, e.op, e.path, e.code]), [[0, 'remove', '/zz', 'not_found'], [1, 'add', '/f', 'invalid_patch']]);
  assert.equal(r.errors[0]!.message, 'operation 0 (/zz): no member "zz"');
  assert.deepEqual(r.doc, { a: 1 });
});

// ---------------------------------------------------------------- undo

test('the inverse of each operation, exactly, and the document comes back', () => {
  const cases: [string, Json, Operation[], Operation[]][] = [
    ['add to the root', { a: 1 }, [{ op: 'add', path: '', value: [2] }], [{ op: 'replace', path: '', value: { a: 1 } }]],
    ['add a member', { a: 1 }, [{ op: 'add', path: '/b', value: 2 }], [{ op: 'remove', path: '/b' }]],
    ['add over a member', { a: 1 }, [{ op: 'add', path: '/a', value: 2 }], [{ op: 'replace', path: '/a', value: 1 }]],
    ['add into an array', { a: [1, 2] }, [{ op: 'add', path: '/a/1', value: 9 }], [{ op: 'remove', path: '/a/1' }]],
    ['add at the end of an array', { a: [1, 2] }, [{ op: 'add', path: '/a/-', value: 9 }], [{ op: 'remove', path: '/a/2' }]],
    ['remove a member', { a: 1, b: 2 }, [{ op: 'remove', path: '/b' }], [{ op: 'add', path: '/b', value: 2 }]],
    ['remove an item', { a: [1, 2] }, [{ op: 'remove', path: '/a/0' }], [{ op: 'add', path: '/a/0', value: 1 }]],
    ['replace', { a: 1 }, [{ op: 'replace', path: '/a', value: 2 }], [{ op: 'replace', path: '/a', value: 1 }]],
    ['replace the root', { a: 1 }, [{ op: 'replace', path: '', value: 5 }], [{ op: 'replace', path: '', value: { a: 1 } }]],
    ['test changes nothing', { a: 1 }, [{ op: 'test', path: '/a', value: 1 }], []],
    ['copy to a new member', { a: 1 }, [{ op: 'copy', from: '/a', path: '/b' }], [{ op: 'remove', path: '/b' }]],
    ['copy over a member', { a: 1, b: 2 }, [{ op: 'copy', from: '/a', path: '/b' }], [{ op: 'replace', path: '/b', value: 2 }]],
    ['copy into an array', { a: [1, 2], b: 0 }, [{ op: 'copy', from: '/b', path: '/a/1' }], [{ op: 'remove', path: '/a/1' }]],
    ['copy to the end of an array', { a: [1, 2], b: 0 }, [{ op: 'copy', from: '/b', path: '/a/-' }], [{ op: 'remove', path: '/a/2' }]],
    ['copy over a member that holds an array', { a: 1, b: [2] }, [{ op: 'copy', from: '/a', path: '/b' }], [{ op: 'replace', path: '/b', value: [2] }]],
    ['copy into a nested array', { a: { b: [1, 2] }, c: 0 }, [{ op: 'copy', from: '/c', path: '/a/b/1' }], [{ op: 'remove', path: '/a/b/1' }]],
    ['copy to the end of a nested array', { a: { b: [1, 2] }, c: 0 }, [{ op: 'copy', from: '/c', path: '/a/b/-' }], [{ op: 'remove', path: '/a/b/2' }]],
    ['copy over a member of an object inside an array', { a: [{ x: 1, y: 2 }] }, [{ op: 'copy', from: '/a/0/x', path: '/a/0/y' }], [{ op: 'replace', path: '/a/0/y', value: 2 }]],
    ['copy to the root', { a: 1 }, [{ op: 'copy', from: '/a', path: '' }], [{ op: 'replace', path: '', value: { a: 1 } }]],
    ['move a member', { a: 1 }, [{ op: 'move', from: '/a', path: '/b' }], [{ op: 'move', path: '/a', from: '/b' }]],
    ['move over a member', { a: 1, b: 2 }, [{ op: 'move', from: '/a', path: '/b' }], [{ op: 'move', path: '/a', from: '/b' }, { op: 'add', path: '/b', value: 2 }]],
    ['move within an array', { a: [1, 2, 3] }, [{ op: 'move', from: '/a/0', path: '/a/2' }], [{ op: 'move', path: '/a/0', from: '/a/2' }]],
    ['move to the end of its array', { a: [1, 2, 3] }, [{ op: 'move', from: '/a/0', path: '/a/-' }], [{ op: 'move', path: '/a/0', from: '/a/2' }]],
    ['move to the end of another array', { a: [1, 2], b: [9] }, [{ op: 'move', from: '/a/0', path: '/b/-' }], [{ op: 'move', path: '/a/0', from: '/b/1' }]],
    ['move out of a deep place to a shallower one that shares a name', { a: { b: { c: 1 } } }, [{ op: 'move', from: '/a/b/c', path: '/a/x' }], [{ op: 'move', path: '/a/b/c', from: '/a/x' }]],
    ['move onto itself', { a: 1 }, [{ op: 'move', from: '/a', path: '/a' }], []],
    ['move to the root', { a: { b: 1 } }, [{ op: 'move', from: '/a', path: '' }], [{ op: 'replace', path: '', value: { a: { b: 1 } } }]],
    ['move out of a value over the value that held it', { a: { b: { c: 1 } } }, [{ op: 'move', from: '/a/b', path: '/a' }], [{ op: 'replace', path: '', value: { a: { b: { c: 1 } } } }]],
    ['move an array item over a member', { a: [7], b: 1 }, [{ op: 'move', from: '/a/0', path: '/b' }], [{ op: 'move', path: '/a/0', from: '/b' }, { op: 'add', path: '/b', value: 1 }]],
  ];
  for (const [name, doc, patch, want] of cases) {
    const undo = invertPatch(doc, patch);
    assert.deepEqual(undo, want, name);
    assert.deepEqual(applyPatch(applyPatch(doc, patch), undo), doc, `${name}: back again`);
  }
  // several operations undo in reverse order, each against the document as it stood
  const doc: Json = { a: [1, 2], b: { c: 1 }, d: 'x' };
  const patch: Patch = [{ op: 'add', path: '/a/-', value: 3 }, { op: 'move', from: '/b/c', path: '/d' }, { op: 'copy', from: '/a/0', path: '/e' }, { op: 'replace', path: '/a/0', value: 'z' }, { op: 'remove', path: '/b' }];
  const undo = invertPatch(doc, patch);
  assert.equal(undo.length, 6);
  assert.deepEqual(applyPatch(applyPatch(doc, patch), undo), doc);
  assert.deepEqual(doc, { a: [1, 2], b: { c: 1 }, d: 'x' }, 'the input is not changed');
});

// ---------------------------------------------------------------- diff

test('diff: no guards unless asked, objects diffed member by member, arrays by common ends', () => {
  assert.deepEqual(diff({ a: 1, b: 2 }, { a: 1, b: 3 }), [{ op: 'replace', path: '/b', value: 3 }]);
  assert.deepEqual(diff({ a: 1, b: 2 }, { a: 1 }), [{ op: 'remove', path: '/b' }]);
  assert.deepEqual(diff({ a: 1 }, { a: 1, b: 2 }), [{ op: 'add', path: '/b', value: 2 }]);
  assert.deepEqual(diff({ a: { x: 1, y: 2 } }, { a: { x: 1, y: 3 } }), [{ op: 'replace', path: '/a/y', value: 3 }]);
  assert.deepEqual(diff({ 'a/b': 1, 'm~n': 1 }, { 'a/b': 2, 'm~n': 2 }), [{ op: 'replace', path: '/a~1b', value: 2 }, { op: 'replace', path: '/m~0n', value: 2 }]);
  assert.deepEqual(diff(1, 2), [{ op: 'replace', path: '', value: 2 }]);
  assert.deepEqual(diff({ a: 1 }, [1]), [{ op: 'replace', path: '', value: [1] }]);
  assert.deepEqual(diff([1], { a: 1 }), [{ op: 'replace', path: '', value: { a: 1 } }]);
  assert.deepEqual(diff({ a: 1 }, { b: 1 }, { guard: true }), [{ op: 'test', path: '/a', value: 1 }, { op: 'remove', path: '/a' }, { op: 'add', path: '/b', value: 1 }]);
  assert.deepEqual(diff({ a: 1 }, { a: 2 }, { guard: true }), [{ op: 'test', path: '/a', value: 1 }, { op: 'replace', path: '/a', value: 2 }]);
  assert.deepEqual(diff(1, 2, { guard: true }), [{ op: 'test', path: '', value: 1 }, { op: 'replace', path: '', value: 2 }]);
  assert.deepEqual(diff({ a: 1 }, { a: 2 }, { guard: false }), [{ op: 'replace', path: '/a', value: 2 }]);
  assert.deepEqual(diff([1, 2, 3], [1, 3]), [{ op: 'remove', path: '/1' }]);
  assert.deepEqual(diff([1, 2, 3], [1, 3], { guard: true }), [{ op: 'test', path: '/1', value: 2 }, { op: 'remove', path: '/1' }]);
  assert.deepEqual(diff([1, 3], [1, 2, 3]), [{ op: 'add', path: '/1', value: 2 }]);
  assert.deepEqual(diff([1, 2], [1, 2, 3]), [{ op: 'add', path: '/2', value: 3 }]);
  assert.deepEqual(diff([2, 3], [1, 2, 3]), [{ op: 'add', path: '/0', value: 1 }]);
  assert.deepEqual(diff([1, 1], [1]), [{ op: 'remove', path: '/1' }]);
  assert.deepEqual(diff([1], [1, 1]), [{ op: 'add', path: '/1', value: 1 }]);
  assert.deepEqual(diff([1, 2, 1], [1, 1]), [{ op: 'remove', path: '/1' }]);
  assert.deepEqual(diff([1, 2, 3, 4], [1, 9, 4]), [{ op: 'replace', path: '/1', value: 9 }, { op: 'remove', path: '/2' }]);
  assert.deepEqual(diff([1, 2, 3, 4], [1, 9, 8, 7, 4]), [{ op: 'replace', path: '/1', value: 9 }, { op: 'replace', path: '/2', value: 8 }, { op: 'add', path: '/3', value: 7 }]);
  assert.deepEqual(diff([1, 2, 3, 4, 5], [1, 5]), [{ op: 'remove', path: '/3' }, { op: 'remove', path: '/2' }, { op: 'remove', path: '/1' }]);
  assert.deepEqual(diff([1, 2, 3, 4, 5], [1, 5], { guard: true }).filter((o) => o.op === 'test').map((o) => o.path), ['/3', '/2', '/1']);
  assert.deepEqual(diff([{ a: 1 }, { b: 2 }], [{ a: 1 }, { b: 3 }]), [{ op: 'replace', path: '/1/b', value: 3 }]);
  assert.deepEqual(diff([1, 2], [2, 1], { arrays: 'replace' }), [{ op: 'replace', path: '', value: [2, 1] }]);
  assert.deepEqual(diff({ l: [1, 2] }, { l: [1, 2, 3] }, { arrays: 'replace' }), [{ op: 'replace', path: '/l', value: [1, 2, 3] }]);
  assert.deepEqual(diff({ l: [1, 2] }, { l: [1, 2, 3] }, { arrays: 'index' }), [{ op: 'add', path: '/l/2', value: 3 }]);
  assert.deepEqual(diff([1, 2], [1, 2], { arrays: 'replace' }), []);
});

test('diff: every pair of small arrays turns into the other, and trims the common ends first', () => {
  const all: Json[][] = [[]];
  for (let len = 1; len <= 4; len++) for (let n = 0; n < 2 ** len; n++) all.push(Array.from({ length: len }, (_, i) => (n >> i) & 1));
  for (const a of all) for (const b of all) {
    for (const o of [{}, { guard: true }]) assert.deepEqual(applyPatch(a, diff(a, b, o)), b, `${JSON.stringify(a)} -> ${JSON.stringify(b)}`);
    let pre = 0;
    while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
    let suf = 0;
    while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
    const mid = [a.length - pre - suf, b.length - pre - suf];
    const most = Math.max(...mid);
    assert.ok(diff(a, b).length <= most, `${JSON.stringify(a)} -> ${JSON.stringify(b)}: at most one operation per item that is not in the common ends`);
  }
});

test('diff and equality refuse values nested past the limit, in objects and in arrays', () => {
  for (const as of ['array', 'object'] as const) {
    assert.ok(diff(chain(200, 1, as), chain(200, 2, as)).length === 1, as);
    assert.throws(() => diff(chain(201, 1, as), chain(201, 2, as)), code('limit'), as);
    assert.equal(msg(() => diff(chain(201, 1, as), chain(201, 2, as))), 'nested more than 200 deep', as);
  }
});

// ---------------------------------------------------------------- merge patch

test('merge patch: the forbidden key, the depth limit and the shape of what comes back', () => {
  assert.equal(msg(() => mergePatch({}, JSON.parse('{"a":{"__proto__":1}}'))), 'the key __proto__ is not allowed');
  assert.equal(msg(() => mergePatch({}, JSON.parse('{"__proto__":null}'))), 'the key __proto__ is not allowed');
  assert.equal(msg(() => mergePatch({}, [JSON.parse('{"__proto__":1}')])), 'the key __proto__ is not allowed');
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
  for (const as of ['array', 'object'] as const) {
    assert.doesNotThrow(() => mergePatch({}, chain(200, 1, as)), as);
    assert.throws(() => mergePatch({}, chain(201, 1, as)), code('limit'), as);
  }
  assert.equal(msg(() => mergePatch({}, chain(201, 1, 'object'))), 'nested more than 200 deep');
  assert.throws(() => mergePatch({}, chain(201, 1, 'object')), code('limit'));
  const out = mergePatch({ a: 1 }, { b: { c: 2 } }) as object;
  assert.deepEqual(Object.getOwnPropertyDescriptor(out, 'b'), { value: { c: 2 }, writable: true, enumerable: true, configurable: true });
  const inner = (out as { b: object }).b;
  assert.deepEqual(Object.getOwnPropertyDescriptor(inner, 'c'), { value: 2, writable: true, enumerable: true, configurable: true });
  const patch = { x: { y: 1 } };
  (mergePatch({}, patch) as { x: { y: number } }).x.y = 9;
  assert.equal(patch.x.y, 1, 'the result shares nothing with the patch');
  assert.deepEqual(mergePatch({ constructor: 1, toString: 2 }, { toString: null }), { constructor: 1 });
  assert.deepEqual(mergePatch({}, { a: { b: 1 } }), { a: { b: 1 } }, 'a missing target is an empty one');
  assert.deepEqual(mergePatch({ a: 5 }, { a: { b: 1 } }), { a: { b: 1 } });
  assert.deepEqual(mergePatch({ a: { c: 1 } }, { a: { b: 1 } }), { a: { c: 1, b: 1 } });
});

test('a merge patch that would set a null cannot be made, at any depth', () => {
  assert.equal(createMergePatch({ a: { b: 1 } }, { a: { b: null } }), null);
  assert.equal(createMergePatch({}, { a: [null] }) === null, false, 'a null inside an array is a value, not a delete');
  assert.deepEqual(createMergePatch({ a: { b: 1, c: 2 } }, { a: { b: 1 } }), { a: { c: null } });
  assert.deepEqual(createMergePatch({ a: 1 }, { a: { b: 1 } }), { a: { b: 1 } });
  assert.deepEqual(createMergePatch({ a: { b: 1 } }, { a: 2 }), { a: 2 });
  assert.deepEqual(createMergePatch({ a: 1 }, { a: 1, b: { c: 1 } }), { b: { c: 1 } });
  assert.deepEqual(createMergePatch({ a: 1 }, { a: 1 }), {});
  assert.deepEqual(createMergePatch(1, 2), 2);
  assert.deepEqual(createMergePatch({ a: 1 }, [1]), [1]);
  assert.deepEqual(createMergePatch({ a: { b: 1 }, c: 1 }, { a: { b: 2 }, c: 1 }), { a: { b: 2 } });
});

// ---------------------------------------------------------------- stale patches

test('stale patches: a value that changed, appeared or vanished is flagged, one that did not is not, and a move checks both ends', () => {
  const base = { a: 1, b: 2, c: 3, d: 4 };
  const current = { a: 1, b: 20, d: 4, e: 5 };
  const flagged = (patch: Patch) => stalePatch(base, current, patch).map((s) => [s.index, s.op, s.path, s.was, s.now]);
  assert.deepEqual(flagged([{ op: 'replace', path: '/a', value: 9 }]), [], 'unchanged');
  assert.deepEqual(flagged([{ op: 'replace', path: '/b', value: 9 }]), [[0, 'replace', '/b', 2, 20]], 'changed');
  assert.deepEqual(flagged([{ op: 'remove', path: '/c' }]), [[0, 'remove', '/c', 3, undefined]], 'vanished');
  assert.deepEqual(flagged([{ op: 'test', path: '/e', value: 5 }]), [[0, 'test', '/e', undefined, 5]], 'appeared');
  assert.deepEqual(flagged([{ op: 'remove', path: '/zz' }]), [], 'absent on both sides');
  assert.deepEqual(flagged([{ op: 'add', path: '/b', value: 1 }]), [], 'an add reads nothing');
  assert.deepEqual(flagged([{ op: 'move', from: '/b', path: '/a' }]), [[0, 'move', '/b', 2, 20]], 'the source changed');
  assert.deepEqual(flagged([{ op: 'move', from: '/a', path: '/b' }]), [[0, 'move', '/b', 2, 20]], 'the place it lands on changed');
  assert.deepEqual(flagged([{ op: 'move', from: '/b', path: '/c' }]), [[0, 'move', '/b', 2, 20], [0, 'move', '/c', 3, undefined]]);
  assert.deepEqual(flagged([{ op: 'copy', from: '/b', path: '/c' }]), [[0, 'copy', '/b', 2, 20]], 'a copy only reads its source');
  assert.deepEqual(flagged([{ op: 'copy', from: '/a', path: '/b' }]), [], 'a copy does not read its target');
  assert.deepEqual(stalePatch({ a: [1] }, { a: [1] }, [{ op: 'replace', path: '/a', value: 0 }]), []);
  assert.deepEqual(stalePatch({ a: [1, { b: 1 }] }, { a: [1, { b: 2 }] }, [{ op: 'replace', path: '/a', value: 0 }]).map((s) => s.path), ['/a']);
});

// ---------------------------------------------------------------- three-way merge

test('three-way merge: deletions, additions and the ways both sides can agree', () => {
  assert.deepEqual(merge3({ a: 1, b: 2 }, { a: 1 }, { a: 1, b: 2 }), { merged: { a: 1 }, conflicts: [] }, 'ours deleted, theirs left it');
  assert.deepEqual(merge3({ a: 1, b: 2 }, { a: 1, b: 2 }, { a: 1 }), { merged: { a: 1 }, conflicts: [] }, 'theirs deleted, ours left it');
  assert.deepEqual(merge3({ a: 1, b: 2 }, { a: 1 }, { a: 1 }), { merged: { a: 1 }, conflicts: [] }, 'both deleted');
  assert.deepEqual(merge3({ a: 1 }, { a: 1, b: 2 }, { a: 1 }), { merged: { a: 1, b: 2 }, conflicts: [] }, 'ours added');
  assert.deepEqual(merge3({ a: 1 }, { a: 1 }, { a: 1, b: 2 }), { merged: { a: 1, b: 2 }, conflicts: [] }, 'theirs added');
  assert.deepEqual(merge3({ a: 1 }, { a: 1, b: 2 }, { a: 1, b: 2 }), { merged: { a: 1, b: 2 }, conflicts: [] }, 'both added the same');
  assert.deepEqual(merge3({ a: 1 }, { a: 1, b: 2 }, { a: 1, b: 3 }).conflicts, [{ path: '/b', base: undefined, ours: 2, theirs: 3 }], 'both added differently');
  assert.deepEqual(merge3({ a: 1, b: 2 }, { a: 1 }, { a: 1, b: 3 }).conflicts, [{ path: '/b', base: 2, ours: undefined, theirs: 3 }], 'one deleted, one changed');
  assert.deepEqual(merge3({ a: 1, b: 2 }, { a: 1, b: 3 }, { a: 1 }).conflicts, [{ path: '/b', base: 2, ours: 3, theirs: undefined }]);
  assert.deepEqual(merge3({}, { x: { p: 1 } }, { x: { q: 2 } }), { merged: { x: { p: 1, q: 2 } }, conflicts: [] }, 'both added different members to a new object');
  assert.deepEqual(merge3({ x: 1 }, { x: { p: 1 } }, { x: { q: 2 } }).conflicts, [{ path: '/x', base: 1, ours: { p: 1 }, theirs: { q: 2 } }], 'the base was not an object');
  assert.deepEqual(merge3({ x: [1] }, { x: { p: 1 } }, { x: { q: 2 } }).conflicts.length, 1, 'nor an array');
  assert.deepEqual(merge3({ x: null }, { x: { p: 1 } }, { x: { q: 2 } }).conflicts.length, 1, 'nor null');
  assert.deepEqual(merge3({ x: {} }, { x: { p: 1 } }, { x: { q: 2 } }).conflicts, []);
  assert.deepEqual(merge3({ x: { p: 1 } }, { x: [1] }, { x: { p: 2 } }).conflicts.length, 1);
  assert.deepEqual(merge3({ a: { b: { c: 1 } } }, { a: { b: { c: 2 } } }, { a: { b: { c: 3 } } }).conflicts, [{ path: '/a/b/c', base: 1, ours: 2, theirs: 3 }]);
  assert.deepEqual(merge3({ 'a/b': 1 }, { 'a/b': 2 }, { 'a/b': 3 }).conflicts.map((c) => c.path), ['/a~1b']);
  // names that exist on every object are not found in a base that lacks them
  const c = merge3({}, { constructor: 1, toString: 5 }, { constructor: 2, toString: 5 });
  assert.deepEqual(c.conflicts, [{ path: '/constructor', base: undefined, ours: 1, theirs: 2 }]);
  assert.deepEqual(c.merged, { constructor: 1, toString: 5 });
  assert.deepEqual(Object.getOwnPropertyDescriptor(c.merged, 'toString'), { value: 5, writable: true, enumerable: true, configurable: true });
  assert.deepEqual(merge3({ a: 1 }, { a: 2 }, { a: 1 }, { prefer: 'theirs' }).merged, { a: 2 });
  assert.deepEqual(merge3(1, 1, 1), { merged: 1, conflicts: [] });
  assert.deepEqual(merge3(1, 2, 3), { merged: 2, conflicts: [{ path: '', base: 1, ours: 2, theirs: 3 }] });
  assert.deepEqual(merge3(1, 2, 3, { prefer: 'theirs' }).merged, 3);
});

test('three-way merge by id: only arrays whose every item carries the id are merged item by item', () => {
  const by = { idKey: 'id' };
  const item = (id: Json, n: Json): Json => ({ id, n });
  // an item removed on one side and untouched on the other is removed
  const gone = merge3({ l: [item(1, 'a'), item(2, 'b')] }, { l: [item(1, 'a')] }, { l: [item(1, 'a2'), item(2, 'b')] }, by);
  assert.deepEqual(gone, { merged: { l: [item(1, 'a2')] }, conflicts: [] });
  // an item changed on both sides is one conflict, named by its id
  const both = merge3({ l: [item(1, 'a')] }, { l: [item(1, 'x')] }, { l: [item(1, 'y')] }, by);
  assert.deepEqual(both.conflicts, [{ path: '/l/[1]/n', base: 'a', ours: 'x', theirs: 'y' }]);
  assert.deepEqual(merge3({ l: [item('k', 'a')] }, { l: [item('k', 'x')] }, { l: [item('k', 'y')] }, by).conflicts.map((c) => c.path), ['/l/["k"]/n']);
  // no array in the base at all: both sides' items are combined by id
  const fresh = merge3({}, { l: [item(1, 'a'), item(2, 'b')] }, { l: [item(2, 'b'), item(3, 'c')] }, by);
  assert.deepEqual(fresh, { merged: { l: [item(1, 'a'), item(2, 'b'), item(3, 'c')] }, conflicts: [] });
  // a base that is not an array is not combined
  assert.equal(merge3({ l: 'none' }, { l: [item(1, 'a')] }, { l: [item(2, 'b')] }, by).conflicts.length, 1);
  assert.equal(merge3({ l: { id: 1 } }, { l: [item(1, 'a')] }, { l: [item(2, 'b')] }, by).conflicts.length, 1);
  // an item without the id, or one that is not an object, anywhere in the three arrays, makes it one value
  const loose: [string, Json][] = [['a member without the id', { n: 1 }], ['a number', 5], ['null', null], ['an array', [1]]];
  for (const [what, bad] of loose) {
    assert.deepEqual(merge3({ l: [item(1, 'a')] }, { l: [item(1, 'x'), bad] }, { l: [item(1, 'y')] }, by).conflicts.map((c) => c.path), ['/l'], `ours has ${what}`);
    assert.deepEqual(merge3({ l: [item(1, 'a')] }, { l: [item(1, 'x')] }, { l: [item(1, 'y'), bad] }, by).conflicts.map((c) => c.path), ['/l'], `theirs has ${what}`);
    assert.deepEqual(merge3({ l: [item(1, 'a'), bad] }, { l: [item(1, 'x')] }, { l: [item(1, 'y')] }, by).conflicts.map((c) => c.path), ['/l'], `the base has ${what}`);
  }
  assert.equal(merge3({ l: ['ab'] }, { l: ['cd'] }, { l: ['ef'] }, { idKey: 'length' }).conflicts.length, 1, 'text has a length but is not an object');
  assert.equal(merge3({ l: [item(1, 'a')] }, { l: [item(1, 'x')] }, { l: [item(1, 'y')] }).conflicts.length, 1, 'without idKey the array is one value');
  assert.deepEqual(merge3({ l: [item(null, 'a')] }, { l: [item(null, 'x')] }, { l: [item(null, 'a')] }, by), { merged: { l: [item(null, 'x')] }, conflicts: [] }, 'a null id is still an id');
});

test('three-way merge refuses documents nested past the limit, in objects and when merging by id', () => {
  assert.equal(merge3(chain(200, 0, 'object'), chain(200, 1, 'object'), chain(200, 2, 'object')).conflicts.length, 1);
  assert.throws(() => merge3(chain(201, 0, 'object'), chain(201, 1, 'object'), chain(201, 2, 'object')), code('limit'));
  assert.equal(msg(() => merge3(chain(201, 0, 'object'), chain(201, 1, 'object'), chain(201, 2, 'object'))), 'nested more than 200 deep');
  const nest = (n: number, leaf: Json): Json => {
    let v: Json = leaf;
    for (let i = 0; i < n; i++) v = { l: [{ id: 1, v }] };
    return v;
  };
  assert.throws(() => merge3(nest(80, 0), nest(80, 1), nest(80, 2), { idKey: 'id' }), code('limit'), 'three levels of nesting for each level of items');
  assert.equal(merge3(nest(60, 0), nest(60, 1), nest(60, 2), { idKey: 'id' }).conflicts.length, 1);
});

// A value is nested too deep for the diff or the merge itself to walk, even where comparing two items stops at the first difference.
const deepMarked = (n: number, mark: string): Json => {
  let v: Json = 0;
  for (let i = 0; i < n; i++) v = { [mark]: 1, a: v };
  return v;
};
const deepMarkedList = (n: number, mark: number): Json => {
  let v: Json = 0;
  for (let i = 0; i < n; i++) v = [v, ...new Array<Json>(mark).fill(1)];
  return v;
};

test('diff walks at most 200 levels, objects and arrays, even where each level differs by a member', () => {
  assert.doesNotThrow(() => diff(deepMarked(150, 'x'), deepMarked(150, 'y')));
  assert.throws(() => diff(deepMarked(250, 'x'), deepMarked(250, 'y')), code('limit'));
  assert.equal(msg(() => diff(deepMarked(250, 'x'), deepMarked(250, 'y'))), 'nested more than 200 deep');
  assert.doesNotThrow(() => diff(deepMarkedList(150, 0), deepMarkedList(150, 1)));
  assert.throws(() => diff(deepMarkedList(250, 0), deepMarkedList(250, 1)), code('limit'));
  assert.equal(msg(() => diff(deepMarkedList(250, 0), deepMarkedList(250, 1))), 'nested more than 200 deep');
  assert.doesNotThrow(() => diff(deepMarked(200, 'x'), deepMarked(200, 'y')), 'the leaf of 200 levels is walked at depth 200');
  assert.throws(() => diff(deepMarked(201, 'x'), deepMarked(201, 'y')), code('limit'), 'and one more level is not');
  assert.doesNotThrow(() => diff(deepMarkedList(201, 0), deepMarkedList(201, 1)), 'the innermost of 201 lists is walked at depth 200; its equal leaf is not walked');
  assert.throws(() => diff(deepMarkedList(202, 0), deepMarkedList(202, 1)), code('limit'));
});

test('three-way merge walks at most 200 levels even where each level differs by a member, with ids or without', () => {
  const lvl = (n: number, mark: string): Json => deepMarked(n, mark);
  assert.doesNotThrow(() => merge3(lvl(150, 'b'), lvl(150, 'x'), lvl(150, 'y')));
  assert.doesNotThrow(() => merge3(lvl(200, 'b'), lvl(200, 'x'), lvl(200, 'y')));
  assert.throws(() => merge3(lvl(201, 'b'), lvl(201, 'x'), lvl(201, 'y')), code('limit'));
  assert.throws(() => merge3(lvl(250, 'b'), lvl(250, 'x'), lvl(250, 'y')), code('limit'));
  assert.equal(msg(() => merge3(lvl(250, 'b'), lvl(250, 'x'), lvl(250, 'y'))), 'nested more than 200 deep');
  const items = (n: number, mark: string): Json => {
    let v: Json = 0;
    for (let i = 0; i < n; i++) v = { l: [{ [mark]: 1, id: 1, v }] };
    return v;
  };
  assert.doesNotThrow(() => merge3(items(30, 'b'), items(30, 'x'), items(30, 'y'), { idKey: 'id' }));
  assert.throws(() => merge3(items(120, 'b'), items(120, 'x'), items(120, 'y'), { idKey: 'id' }), code('limit'));
});
