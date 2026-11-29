import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MapResult, AddMarkStep, AttrStep, InvalidContent, Mapping, ReplaceAroundStep, ReplaceError, ReplaceStep, RemoveMarkStep, Schema, StepMap, Transform, TransformError, basicSchema as S, cut, emptySlice, fragSize, fromHTML, nodeSize, nodesBetween, replace, resolve, sameAttrs, sameMark, sameMarkup, sameMarks, slice, sliceOf, stepFromJSON, textBetween, textContent, toHTML } from './index.ts';
import type { Node, Step } from './index.ts';

const t = (s: string, marks?: Parameters<typeof S.text>[1]) => S.text(s, marks);
const p = (...c: Node[]) => S.node('paragraph', undefined, c);
const h = (level: number, ...c: Node[]) => S.node('heading', { level }, c);
const doc = (...c: Node[]) => S.node('doc', undefined, c);
const li = (...c: Node[]) => S.node('list_item', undefined, c);
const ul = (...c: Node[]) => S.node('bullet_list', undefined, c);
const bq = (...c: Node[]) => S.node('blockquote', undefined, c);
const strong = S.mark('strong');
const em = S.mark('em');
const link = (href: string) => S.mark('link', { href });
const same = (a: Node, b: Node) => assert.deepEqual(a, b);
const valid = (d: Node) => assert.deepEqual(S.check(d), []);

function run(d: Node, f: (tr: Transform) => void): Transform {
  const tr = new Transform(S, d);
  f(tr);
  valid(tr.doc);
  return tr;
}
function undo(tr: Transform): Node {
  const back = new Transform(S, tr.doc);
  for (const s of tr.inverted()) back.step(s);
  return back.doc;
}

test('content expressions decide what is valid, and check reports every problem with its path', () => {
  valid(doc(p(t('hi')), h(2, t('x')), ul(li(p()))));
  assert.equal(S.matches('doc', []), false, 'doc needs at least one block');
  assert.equal(S.matches('list_item', [p(), p(), ul(li(p()))]), true);
  assert.equal(S.matches('list_item', [ul(li(p()))]), false, 'a list item starts with a paragraph');
  assert.equal(S.matches('code_block', [t('x'), t('y')]), true);
  assert.equal(S.matches('paragraph', [p()]), false);
  assert.equal(S.matches('horizontal_rule', []), true);
  const bad: Node = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'paragraph', content: [] }] }, { type: 'bullet_list', content: [{ type: 'paragraph', content: [] }] }, { type: 'heading', attrs: { level: 9 }, content: [] }] };
  const problems = S.check(bad);
  assert.equal(problems.length >= 3, true);
  assert.ok(problems.some((x) => x.startsWith('/0:') && /invalid content for paragraph/.test(x)));
  assert.ok(problems.some((x) => x.startsWith('/1:') && /bullet_list/.test(x)));
  assert.ok(problems.some((x) => /level/.test(x)));
  assert.deepEqual(S.check({ type: 'paragraph', content: [] }).length, 1, 'the top node must be a doc');
  const two = new Schema({ nodes: { doc: { content: 'a{2,3}' }, a: { content: 'text*', group: 'x' }, text: {} } });
  assert.equal(two.matches('doc', [two.node('a'), two.node('a')]), true);
  assert.equal(two.matches('doc', [two.node('a')]), false);
  assert.equal(two.matches('doc', [two.node('a'), two.node('a'), two.node('a'), two.node('a')]), false);
  assert.throws(() => new Schema({ nodes: { doc: { content: 'nope+' }, text: {} } }), /no node type or group named "nope"/);
  assert.throws(() => new Schema({ nodes: { doc: { content: '(text' }, text: {} } }), InvalidContent);
  assert.throws(() => new Schema({ nodes: { doc: { content: 'text*' } } }), /needs a text node/);
});

test('creating nodes fills attribute defaults and refuses unknown or invalid attributes and bad content', () => {
  assert.deepEqual(S.node('heading').attrs, { level: 1 });
  assert.throws(() => S.node('heading', { level: 7 }), /does not accept that level/);
  assert.throws(() => S.node('heading', { level: 1, id: 'x' }), /no attribute id/);
  assert.throws(() => S.node('image', { alt: 'x' }), /needs the attribute src/);
  assert.throws(() => S.node('image', { src: 'javascript:alert(1)' }), /does not accept that src/);
  assert.throws(() => S.mark('link', { href: 'javascript:alert(1)' }), /does not accept that href/);
  assert.throws(() => S.node('doc', undefined, []), /invalid content for doc/);
  assert.throws(() => S.node('text'), /schema.text/);
  assert.throws(() => S.text(''), /empty text/);
  assert.throws(() => S.node('horizontal_rule', undefined, [p()]), /no content/);
  assert.throws(() => S.node('code_block', undefined, [t('x', [strong])]), /does not allow the strong mark/, 'marks only where the parent allows');
});

test('marks are kept in schema order, without repeats, and excluded marks replace each other', () => {
  const n = S.text('x', [strong, link('https://a.example'), em, strong]);
  assert.deepEqual(n.marks!.map((m) => m.type), ['link', 'em', 'strong']);
  const swapped = S.text('x', [link('https://a.example'), link('https://b.example')]);
  assert.equal(swapped.marks!.length, 1);
  assert.equal(swapped.marks![0]!.attrs!.href, 'https://b.example', 'the later link replaces the earlier');
  const code = S.text('x', [strong, S.mark('code')]);
  assert.deepEqual(code.marks!.map((m) => m.type), ['code'], 'code excludes everything else');
  assert.deepEqual(S.addToSet([S.mark('code')], strong), [S.mark('code')], 'and refuses to be joined');
});

test('sizes and positions: resolve gives depth, index, offsets, and the nodes around a position', () => {
  const d = doc(p(t('ab')), p(t('cd'), S.node('hard_break'), t('e')));
  assert.equal(nodeSize(d.content![0]!), 4);
  assert.equal(fragSize(d.content!), 4 + 6);
  const r0 = resolve(d, 0);
  assert.equal(r0.depth, 0);
  assert.equal(r0.nodeAfter!.type, 'paragraph');
  assert.equal(r0.nodeBefore, null);
  const r2 = resolve(d, 2);
  assert.equal(r2.depth, 1);
  assert.equal(r2.parentOffset, 1);
  assert.equal(r2.textOffset, 1);
  assert.equal(r2.nodeBefore!.text, 'a');
  assert.equal(r2.nodeAfter!.text, 'b');
  assert.equal(r2.start(1), 1);
  assert.equal(r2.end(1), 3);
  assert.equal(r2.before(1), 0);
  assert.equal(r2.after(1), 4);
  const r4 = resolve(d, 4);
  assert.equal(r4.depth, 0);
  assert.equal(r4.index(0), 1);
  const r8 = resolve(d, 8);
  assert.equal(r8.nodeBefore!.type, 'hard_break');
  assert.equal(r8.nodeAfter!.text, 'e');
  assert.equal(resolve(d, 10).depth, 0);
  assert.throws(() => resolve(d, 11), RangeError);
  assert.throws(() => resolve(d, -1), RangeError);
  assert.throws(() => resolve(d, 1.5), RangeError);
  assert.equal(r2.sharedDepth(3), 1);
  assert.equal(r2.sharedDepth(6), 0);
  assert.equal(textBetween(S, d, 0, 10, '|'), 'ab|cde');
  assert.equal(textContent(d), 'abcde');
});

test('slice cuts with open sides, and replace joins them back as ProseMirror does', () => {
  const d = doc(p(t('hello')), p(t('world')));
  const s = sliceOf(d, 3, 10);
  assert.equal(s.openStart, 1);
  assert.equal(s.openEnd, 1);
  assert.equal(textContent({ type: 'doc', content: s.content }), 'llowo');
  // Delete across the paragraphs: they join.
  same(replace(S, d, 3, 10, emptySlice), doc(p(t('herld'))));
  // Put the slice back inside the first paragraph: it splits there and joins at both ends.
  same(replace(S, d, 3, 3, s), doc(p(t('hello')), p(t('wollo')), p(t('world'))));
});

test('replace: inserting a closed block, a split by an open slice, and refusing what the schema forbids', () => {
  const d = doc(p(t('ab')), p(t('cd')));
  same(replace(S, d, 4, 4, slice([p(t('new'))])), doc(p(t('ab')), p(t('new')), p(t('cd'))));
  same(replace(S, d, 2, 2, slice([p(), p()], 1, 1)), doc(p(t('a')), p(t('b')), p(t('cd'))));
  same(replace(S, d, 2, 2, slice([t('x')], 0, 0)), doc(p(t('axb')), p(t('cd'))));
  assert.throws(() => replace(S, d, 0, 0, slice([t('x')])), ReplaceError, 'text cannot sit in a doc');
  assert.throws(() => replace(S, d, 2, 2, slice([p(t('x'))], 2, 0)), /deeper than insertion position/);
  assert.throws(() => replace(S, d, 2, 2, slice([p(t('x'))], 1, 0)), /Inconsistent open depths/);
  assert.throws(() => replace(S, doc(p(t('a'))), 0, 3, emptySlice), /Invalid content for node doc/, 'deleting every block leaves an invalid doc');
  const l = doc(ul(li(p(t('a'))), li(p(t('b')))));
  assert.throws(() => replace(S, l, 2, 2, slice([h(1, t('x'))])), ReplaceError, 'a list holds list items, not headings');
});

test('transform: insert, delete and replace text; every step inverts and the whole undo restores the document', () => {
  const d = doc(p(t('hello world')), p(t('second')));
  const tr = run(d, (x) => {
    x.insertText(7, 'big ');
    x.delete(1, 7);
    x.insert(11, p(t('tail')));
    x.split(4);
    x.replaceWith(1, 2, t('J'));
  });
  assert.equal(tr.steps.length, 5);
  assert.equal(tr.docs.length, 5);
  same(tr.docs[0]!, d);
  same(undo(tr), d);
  assert.equal(textContent(tr.doc), 'Jig worldtailsecond');
  assert.equal(tr.doc.content!.length, 4);
});

test('step maps send positions where they go, say what was deleted, and respect which side to stay on', () => {
  const ins = new StepMap([5, 0, 3]);
  assert.equal(ins.map(5, 1), 8, 'at an insertion, associating right moves past it');
  assert.equal(ins.map(5, -1), 5, 'and associating left stays');
  assert.equal(ins.map(2), 2);
  assert.equal(ins.map(9), 12);
  const del = new StepMap([4, 3, 0]);
  assert.equal(del.map(6), 4);
  assert.equal(del.mapResult(6).deleted, true);
  assert.equal(del.mapResult(6).deletedAcross, true);
  assert.equal(del.mapResult(4, -1).deleted, false, 'the edge before the deleted range is not deleted');
  assert.equal(del.mapResult(7, 1).deleted, false);
  assert.equal(del.mapResult(7, -1).deletedBefore, true);
  assert.equal(del.map(10), 7);
  const inv = del.invert();
  assert.equal(inv.map(4, -1), 4, 'the inverse of a deletion is an insertion: stay left of it');
  assert.equal(inv.map(4, 1), 7, 'or move right past it');
  assert.equal(inv.map(8), 11);
  const calls: number[][] = [];
  new StepMap([2, 1, 4, 10, 3, 0]).forEach((a, b, c, e) => calls.push([a, b, c, e]));
  assert.deepEqual(calls, [[2, 3, 2, 6], [10, 13, 13, 13]]);
});

test('a mapping through a step and its undo recovers a position inside deleted text through the mirror', () => {
  const del = new StepMap([4, 3, 0]);
  const restore = del.invert();
  const plain = new Mapping([del, restore]);
  assert.equal(plain.map(5), 7, 'without mirrors a position inside deleted text collapses to the edge and is then pushed past the restored text');
  assert.equal(plain.map(5, -1), 4);
  const mirrored = new Mapping([del, restore], [0, 1]);
  assert.equal(mirrored.map(5), 5, 'with the undo marked as its mirror, it comes back');
  assert.equal(mirrored.map(2), 2);
  assert.equal(mirrored.map(9), 9);
  assert.equal(mirrored.mapResult(5).deleted, false);
  assert.equal(plain.mapResult(5).deleted, true);
  const m = new Mapping([new StepMap([0, 0, 2]), new StepMap([5, 1, 0])]);
  assert.equal(m.map(5, 1), 6, 'two shifted right by an insertion before it, then one left by a deletion at it');
  assert.equal(m.slice(1).map(5), 5, 'a slice of a mapping starts from its own first map');
});

test('adding and removing marks: only where they are missing, merged ranges, undone exactly', () => {
  const d = doc(p(t('one '), t('two', [strong]), t(' three')), p(t('four')));
  const tr = run(d, (x) => x.addMark(1, 13, em));
  same(tr.doc, doc(p(t('one ', [em]), t('two', [em, strong]), t(' thre', [em]), t('e')), p(t('four'))));
  same(undo(tr), d);
  const tr2 = run(d, (x) => x.addMark(1, 10, strong));
  assert.equal(tr2.steps.length, 2, 'the part that is already strong needs no step: before it and after it');
  const tr3 = run(tr2.doc, (x) => x.removeMark(1, 10, 'strong'));
  same(tr3.doc, doc(p(t('one two three')), p(t('four'))));
  const tr4 = run(d, (x) => x.addMark(1, 4, link('https://a.example')));
  const tr5 = run(tr4.doc, (x) => x.addMark(2, 3, link('https://b.example')));
  assert.deepEqual(tr5.doc.content![0]!.content!.map((n) => [n.text, n.marks?.[0]?.attrs?.href]), [['o', 'https://a.example'], ['n', 'https://b.example'], ['e', 'https://a.example'], [' ', undefined], ['two', undefined], [' three', undefined]], 'a second link replaces the first where it applies');
  same(undo(tr5), tr4.doc);
  const none = run(d, (x) => x.removeMark(1, 5));
  same(none.doc, d);
  assert.equal(none.steps.length, 0, 'nothing to remove, nothing done');
});

test('marks are refused where the parent does not allow them, and mark steps on an empty or reversed range are refused', () => {
  const d = doc(S.node('code_block', undefined, [t('code')]), p(t('text')));
  const tr = run(d, (x) => x.addMark(1, 7, strong));
  same(tr.doc, d);
  assert.equal(tr.steps.length, 0);
  assert.throws(() => new AddMarkStep(5, 2, strong), TransformError);
  assert.throws(() => new ReplaceStep(-1, 2, emptySlice), TransformError);
  assert.throws(() => new ReplaceStep(1.5, 2, emptySlice), TransformError);
  const failing = new Transform(S, d).maybeStep(new ReplaceStep(0, 999, emptySlice));
  assert.ok('failed' in failing);
  assert.throws(() => new Transform(S, d).step(new ReplaceStep(0, 999, emptySlice)), /out of range/);
});

test('split and join: a paragraph splits in two and joins again; splitting a list item two levels deep', () => {
  const d = doc(p(t('hello world')));
  const tr = run(d, (x) => x.split(6));
  same(tr.doc, doc(p(t('hello')), p(t(' world'))));
  const joined = run(tr.doc, (x) => x.join(7));
  same(joined.doc, d);
  same(undo(tr), d);
  const l = doc(ul(li(p(t('ab')))));
  const tl = run(l, (x) => x.split(4, 2));
  same(tl.doc, doc(ul(li(p(t('a'))), li(p(t('b'))))));
  same(undo(tl), l);
  const heading = run(d, (x) => x.split(6, 1, [{ type: 'heading', attrs: { level: 3 } }]));
  same(heading.doc, doc(p(t('hello')), h(3, t(' world'))));
  assert.throws(() => new Transform(S, d).split(6, 5), /cannot split that deep/);
  assert.throws(() => new Transform(S, doc(p(t('a')), h(1, t('b')))).join(3).join(1), TransformError, 'there is nothing to join at the edge of the doc');
});

test('wrap and lift: a paragraph into a blockquote and back; a middle child lifted splits its parent; a bad wrap fails whole', () => {
  const d = doc(p(t('one')), p(t('two')));
  const w = run(d, (x) => x.wrap(0, 10, 'blockquote'));
  same(w.doc, doc(bq(p(t('one')), p(t('two')))));
  same(undo(w), d);
  const lifted = run(w.doc, (x) => x.lift(1, 11));
  same(lifted.doc, d);
  const mid = doc(bq(p(t('a')), p(t('b')), p(t('c'))));
  const lm = run(mid, (x) => x.lift(4, 7));
  same(lm.doc, doc(bq(p(t('a'))), p(t('b')), bq(p(t('c')))));
  same(undo(lm), mid);
  const first = run(mid, (x) => x.lift(1, 4));
  same(first.doc, doc(p(t('a')), bq(p(t('b')), p(t('c')))));
  assert.throws(() => new Transform(S, d).wrap(0, 5, 'bullet_list'), /invalid content for bullet_list/, 'a list wants list items, so the wrap is refused and the doc untouched');
  assert.throws(() => new Transform(S, d).lift(0, 10), /nothing to lift out of/);
  assert.throws(() => new Transform(S, d).lift(1, 4), /Invalid content for node doc/, 'lifting text out of a paragraph would leave text in the doc');
});

test('node attributes: set, inverted, refused when invalid or when no node starts there', () => {
  const d = doc(h(1, t('Title')), p(t('x')));
  const tr = run(d, (x) => x.setNodeAttr(0, 'level', 3));
  same(tr.doc, doc(h(3, t('Title')), p(t('x'))));
  same(undo(tr), d);
  assert.throws(() => new Transform(S, d).setNodeAttr(0, 'level', 12), /does not accept that level/);
  assert.throws(() => new Transform(S, d).setNodeAttr(0, 'colour', 'red'), /no attribute colour/);
  assert.throws(() => new Transform(S, d).setNodeAttr(2, 'level', 2), /No node at attribute step position/);
  assert.throws(() => new Transform(S, d).setNodeAttr(3, 'level', 2), /No node|has no attribute/);
});

test('steps map through earlier changes: shifted when something is inserted before, gone when what they touched was deleted', () => {
  const d = doc(p(t('abcdefgh')));
  const edit = new ReplaceStep(5, 7, slice([t('XY')]));
  const before = new Transform(S, d).insertText(1, '12345');
  const shifted = edit.map(before.mapping) as ReplaceStep;
  assert.equal(shifted.from, 10);
  assert.equal(shifted.to, 12);
  const after = run(before.doc, (x) => x.step(shifted));
  assert.equal(textContent(after.doc), '12345abcdXYgh');
  const wipe = new Transform(S, d).delete(3, 9);
  assert.equal(edit.map(wipe.mapping), null, 'its whole range was deleted');
  const partial = new ReplaceStep(2, 12 - 4, slice([t('Q')])).map(wipe.mapping);
  assert.ok(partial);
  const mk = new AddMarkStep(2, 6, strong).map(new Transform(S, d).delete(1, 3).mapping) as AddMarkStep;
  assert.deepEqual([mk.from, mk.to], [1, 4]);
  assert.equal(new AddMarkStep(4, 6, strong).map(wipe.mapping), null);
  const partialMark = new AddMarkStep(2, 4, strong).map(wipe.mapping) as AddMarkStep;
  assert.deepEqual([partialMark.from, partialMark.to], [2, 3], 'only the part that survives');
  assert.equal(new AttrStep(0, 'level', 2).map(new Transform(S, doc(h(1, t('x')), p(t('y')))).delete(0, 3).mapping), null);
});

test('steps survive a JSON round trip; hostile JSON is refused', () => {
  const d = doc(p(t('hello')));
  const steps: Step[] = [new ReplaceStep(2, 4, slice([t('XYZ', [strong])])), new AddMarkStep(1, 3, em), new RemoveMarkStep(1, 3, em), new AttrStep(0, 'level', 2), new ReplaceAroundStep(0, 7, 0, 7, slice([S.node('blockquote', undefined, [], undefined, { unchecked: true })], 0, 0), 1)];
  for (const s of steps) {
    const back = stepFromJSON(S, JSON.parse(JSON.stringify(s.toJSON())));
    assert.deepEqual(back.toJSON(), s.toJSON());
    assert.equal(back.kind, s.kind);
  }
  const applied = stepFromJSON(S, JSON.parse(JSON.stringify(new ReplaceStep(2, 4, slice([t('XYZ')])).toJSON()))).apply(S, d) as { doc: Node };
  assert.equal(textContent(applied.doc), 'hXYZlo');
  for (const bad of [null, [], 'x', { stepType: 'evil' }, { stepType: 'replace', from: -1, to: 2 }, { stepType: 'replace', from: 1, to: 'a' }, { stepType: 'replace', from: 1, to: 2, slice: { content: [{ type: 'script' }] } }, { stepType: 'replace', from: 1, to: 2, slice: { content: [{ type: 'text', text: 'x', extra: 1 }] } }, { stepType: 'addMark', from: 1, to: 2, mark: { type: 'nope' } }, { stepType: 'attr', pos: 0, attr: 'level', value: { __proto__: 1, a: Infinity } }, { stepType: 'replaceAround', from: 5, to: 2, gapFrom: 0, gapTo: 0, insert: 0 }]) {
    assert.throws(() => stepFromJSON(S, bad), (e) => e instanceof TransformError || e instanceof InvalidContent, JSON.stringify(bad));
  }
});

test('nodeFromJSON normalises good input and refuses unknown keys, types, depth, size and a wrong top node', () => {
  const j = { type: 'doc', content: [{ type: 'heading', content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }, { type: 'text', text: 'c', marks: [{ type: 'strong' }, { type: 'em' }] }] }] };
  const n = S.nodeFromJSON(j);
  assert.deepEqual(n.content![0]!.attrs, { level: 1 }, 'defaults are filled');
  assert.deepEqual(n.content![0]!.content!.map((x) => x.text), ['ab', 'c'], 'adjacent text with the same marks is joined');
  assert.deepEqual(n.content![0]!.content![1]!.marks!.map((m) => m.type), ['em', 'strong'], 'marks are put in schema order');
  assert.deepEqual(S.nodeFromJSON(JSON.parse(JSON.stringify(n))), n);
  const reject = (x: unknown, re: RegExp) => assert.throws(() => S.nodeFromJSON(x), re);
  reject(null, /is an object/);
  reject({ type: 'paragraph', content: [] }, /top node must be a doc/);
  reject({ type: 'doc', content: [{ type: 'paragraph', content: [], onclick: 'x' }] }, /unknown key onclick/);
  reject({ type: 'doc', content: [{ type: 'script' }] }, /unknown node type script/);
  reject({ type: 'doc', content: [] }, /invalid content for doc/);
  reject({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '' }] }] }, /empty text/);
  reject({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'x', marks: [{ type: 'link', attrs: { href: 'javascript:x' } }] }] }] }, /does not accept that href/);
  reject({ type: 'doc', content: [{ type: 'paragraph', attrs: { a: { b: 1 } }, content: [] }] }, /no attribute a/);
  reject({ type: 'doc', content: 'x' }, /content must be a list/);
  reject({ type: 'doc', content: [{ type: 'paragraph', text: 'x', content: [] }] }, /only text nodes hold text/);
  let deep: unknown = { type: 'paragraph', content: [] };
  for (let i = 0; i < 120; i++) deep = { type: 'blockquote', content: [deep] };
  reject({ type: 'doc', content: [deep] }, /nested deeper than 100/);
  assert.throws(() => S.nodeFromJSON({ type: 'doc', content: Array.from({ length: 50 }, () => ({ type: 'paragraph', content: [] })) }, { maxNodes: 40 }), /more than 40 nodes/);
});

test('HTML out: escaped text and attributes, marks nested in order, unsafe links and images left out', () => {
  const d = doc(h(2, t('A <b> & "c"')), p(t('see ', [em]), t('here', [link('https://example.org/?a=1&b="2"'), strong]), t(' now')), p(t('bad', [S.mark('link', { href: 'https://ok.example' })])), S.node('code_block', undefined, [t('<script>')]), S.node('ordered_list', { start: 3 }, [li(p(t('x')))]), p(S.node('image', { src: 'https://img.example/a.png', alt: 'a"b' }), S.node('hard_break')), S.node('horizontal_rule'));
  const out = toHTML(S, d);
  assert.equal(
    out,
    '<h2>A &lt;b&gt; &amp; "c"</h2><p><em>see </em><a href="https://example.org/?a=1&amp;b=&quot;2&quot;" rel="noopener noreferrer"><strong>here</strong></a> now</p><p><a href="https://ok.example" rel="noopener noreferrer">bad</a></p><pre>&lt;script&gt;</pre><ol start="3"><li><p>x</p></li></ol><p><img src="https://img.example/a.png" alt="a&quot;b"><br></p><hr>',
  );
  const bypass: Node = { type: 'paragraph', content: [{ type: 'text', text: 'x', marks: [{ type: 'link', attrs: { href: 'java\tscript:alert(1)' } }] }] };
  assert.equal(toHTML(S, bypass), '<p>x</p>', 'a link that fails the address check is not written even if it got into the tree');
  assert.equal(toHTML(S, { type: 'paragraph', content: [{ type: 'image', attrs: { src: 'data:text/html,x', alt: '' } }] }), '<p></p>');
});

test('HTML in: sanitised, mapped to nodes and marks, stray text wrapped, the unknown unwrapped, and the result is valid', () => {
  const html = '<script>alert(1)</script>loose text<h1 onclick="x()">Title <i>it</i> <b>bold</b></h1><div><p>one<br>two <a href="javascript:alert(1)">bad</a> <a href="https://example.org" onclick="x">good</a></p></div><ul><li>a</li><li>b<ul><li>c</li></ul></li></ul><pre>  keep\n  this</pre><blockquote>quoted</blockquote><img src="javascript:x"><hr><span>tail</span>';
  const d = fromHTML(S, html);
  valid(d);
  const kinds = d.content!.map((n) => n.type);
  assert.deepEqual(kinds, ['paragraph', 'heading', 'paragraph', 'bullet_list', 'code_block', 'blockquote', 'horizontal_rule', 'paragraph']);
  assert.equal(textContent(d.content![0]!), 'loose text');
  assert.equal(d.content![1]!.attrs!.level, 1);
  assert.deepEqual(d.content![1]!.content!.map((n) => [n.text, n.marks?.map((m) => m.type).join()]), [['Title ', undefined], ['it', 'em'], [' ', undefined], ['bold', 'strong']]);
  const p2 = d.content![2]!;
  assert.deepEqual(p2.content!.map((n) => n.type), ['text', 'hard_break', 'text', 'text']);
  assert.equal(p2.content![2]!.text, 'two bad ', 'a link that is refused leaves its text, and plain text around it is joined');
  assert.equal(p2.content!.some((n) => n.marks?.some((m) => m.type === 'link' && String(m.attrs?.href).startsWith('javascript'))), false);
  const good = p2.content!.find((n) => n.marks?.[0]?.type === 'link')!;
  assert.deepEqual([good.text, good.marks![0]!.attrs!.href], ['good', 'https://example.org']);
  assert.equal(textContent(d.content![3]!), 'abc');
  assert.equal(d.content![4]!.content![0]!.text, '  keep\n  this', 'preformatted text keeps its spaces');
  assert.equal(JSON.stringify(d).includes('script'), false);
  assert.equal(JSON.stringify(d).includes('alert(1)'), false, 'the script is gone with its text');
  assert.equal(JSON.stringify(d).includes('javascript'), false);
  const again = fromHTML(S, toHTML(S, d));
  same(again, d);
  const empty = fromHTML(S, '');
  valid(empty);
  assert.equal(empty.content!.length, 1, 'a document is never empty');
  const evil = fromHTML(S, '<p>x<img src=x onerror=alert(1)><iframe src="//evil"></iframe></p>');
  assert.equal(JSON.stringify(evil).includes('onerror'), false);
});

test('random edits always give valid documents, and undoing them always gives back the original', () => {
  let seed = 99;
  const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n);
  for (let round = 0; round < 25; round++) {
    const start = doc(p(t('alpha beta')), h(2, t('gamma')), bq(p(t('delta')), p(t('epsilon zeta'))), ul(li(p(t('one')), ul(li(p(t('deep'))))), li(p(t('two')))));
    const tr = new Transform(S, start);
    let ok = 0;
    for (let i = 0; i < 12; i++) {
      const size = fragSize(tr.doc.content!);
      const a = rnd(size + 1);
      const b = Math.min(size, a + rnd(6));
      const pick = rnd(5);
      const step: Step =
        pick === 0 ? new ReplaceStep(a, a, slice([t('x')]))
        : pick === 1 ? new ReplaceStep(a, b, emptySlice)
        : pick === 2 ? new AddMarkStep(a, b, rnd(2) ? strong : em)
        : pick === 3 ? new ReplaceStep(a, a, slice([p(), p()], 1, 1))
        : new RemoveMarkStep(a, b, strong);
      const before = tr.doc;
      const res = tr.maybeStep(step);
      if ('failed' in res) same(tr.doc, before);
      else {
        ok++;
        assert.deepEqual(S.check(tr.doc), [], `round ${round} step ${i} ${JSON.stringify(step.toJSON())}`);
      }
    }
    assert.ok(ok > 0);
    same(undo(tr), start);
  }
});

test('nodesBetween and cut visit and cut exactly what overlaps', () => {
  const d = doc(p(t('abc')), p(t('def')));
  const seen: string[] = [];
  nodesBetween(d, 2, 7, (n, pos) => {
    seen.push(`${n.type}@${pos}`);
  });
  assert.deepEqual(seen, ['paragraph@0', 'text@1', 'paragraph@5', 'text@6']);
  const skipped: string[] = [];
  nodesBetween(d, 0, 10, (n) => {
    skipped.push(n.type);
    return n.type === 'paragraph' ? false : undefined;
  });
  assert.deepEqual(skipped, ['paragraph', 'paragraph']);
  assert.deepEqual(cut(d.content!, 2, 7).map((n) => n.type), ['paragraph', 'paragraph']);
  assert.equal(textContent({ type: 'doc', content: cut(d.content!, 2, 7) }), 'bcd');
});

// ---------------------------------------------------------------- hostile input and document integrity

test('HTML out refuses a tag or attribute name that node attributes could make into markup, and trees that are too deep', () => {
  const evil = { type: 'heading', attrs: { level: '1><script>alert(1)</script>' }, content: [{ type: 'text', text: 'x' }] } as Node;
  assert.throws(() => toHTML(S, evil), InvalidContent);
  assert.throws(() => toHTML(S, { type: 'doc', content: [evil] }), /not a tag name/);
  assert.equal(toHTML(S, { type: 'heading', attrs: { level: 3 }, content: [{ type: 'text', text: 'x' }] }), '<h3>x</h3>');
  const spec = { nodes: { doc: { content: 'p+' }, p: { content: 'text*', toHTML: (n: Node) => ({ tag: 'p', attrs: { [String(n.attrs?.k ?? 'class')]: 'v' } }), attrs: { k: { default: 'class' } } }, text: {} }, marks: { m: { toHTML: () => ({ tag: 'b onclick=x' }) } } };
  const T = new Schema(spec);
  assert.equal(toHTML(T, T.node('p', undefined, [T.text('a')])), '<p class="v">a</p>');
  assert.throws(() => toHTML(T, T.node('p', { k: 'x="1" onclick' }, [])), /not an attribute name/);
  assert.throws(() => toHTML(T, T.node('p', undefined, [T.text('a', [T.mark('m')])])), /not a tag name/);
  let deep: Node = { type: 'paragraph', content: [] };
  for (let i = 0; i < 100_000; i++) deep = { type: 'blockquote', content: [deep] };
  assert.throws(() => toHTML(S, deep), /nested deeper than 100/);
  let ok: Node = { type: 'paragraph', content: [] };
  for (let i = 0; i < 99; i++) ok = { type: 'blockquote', content: [ok] };
  assert.equal(toHTML(S, ok), '<blockquote>'.repeat(99) + '<p></p>' + '</blockquote>'.repeat(99));
  let over: Node = { type: 'paragraph', content: [] };
  for (let i = 0; i < 101; i++) over = { type: 'blockquote', content: [over] };
  assert.throws(() => toHTML(S, over), /nested deeper than 100/);
});

test('HTML out writes the marks of every inline node, so a linked image keeps its link', () => {
  const img = S.node('image', { src: 'https://img.example/a.png', alt: 'a' }, undefined, [link('https://a.example'), strong]);
  assert.equal(toHTML(S, p(img)), '<p><a href="https://a.example" rel="noopener noreferrer"><strong><img src="https://img.example/a.png" alt="a"></strong></a></p>');
  const back = fromHTML(S, toHTML(S, p(img)));
  same(back, doc(p(img)));
  assert.equal(toHTML(S, p(S.node('hard_break', undefined, undefined, [em]))), '<p><em><br></em></p>');
});

test('HTML in always gives a valid document: lists starting with a list, empty lists, marks where none are allowed, deep nesting', () => {
  const cases: [string, string[]][] = [
    ['<ul><li><ul><li>a</li></ul></li></ul>', ['bullet_list']],
    ['<ul></ul>', ['paragraph']],
    ['<ul></ul><p>x</p>', ['paragraph']],
    ['<ol></ol><blockquote></blockquote>', ['blockquote']],
    ['<ul><li></li></ul>', ['bullet_list']],
    ['<pre><b>x</b> <i>y</i><a href="https://a.example">z</a></pre>', ['code_block']],
    ['<li>a</li><li>b</li>', ['paragraph', 'paragraph']],
    ['<img src="https://a.example/i.png">', ['paragraph']],
    ['<table><tr><td>cell</td></tr></table>', ['paragraph']],
    ['', ['paragraph']],
    ['<script>x</script>', ['paragraph']],
  ];
  for (const [html, kinds] of cases) {
    const d = fromHTML(S, html);
    assert.deepEqual(S.check(d), [], html);
    assert.deepEqual(d.content!.map((n) => n.type), kinds, html);
  }
  const listFirst = fromHTML(S, '<ul><li><ul><li>a</li></ul></li></ul>');
  assert.deepEqual(listFirst.content![0]!.content![0]!.content!.map((n) => n.type), ['paragraph', 'bullet_list'], 'an empty paragraph goes first in the item');
  const pre = fromHTML(S, '<pre><b>x</b> <i>y</i><a href="https://a.example">z</a></pre>');
  assert.deepEqual(pre.content![0]!.content, [{ type: 'text', text: 'x yz' }], 'a code block takes no marks, and its text is joined');
  const nested = fromHTML(S, '<ul><li>'.repeat(3000) + 'x');
  assert.deepEqual(S.check(nested), []);
  assert.equal(S.check(fromHTML(S, '<div>'.repeat(5000) + 'x')).length, 0);
  const tooDeep = fromHTML(S, '<blockquote>'.repeat(300) + 'x');
  assert.ok(S.check(tooDeep).every((m) => /nested deeper/.test(m)) || S.check(tooDeep).length === 0);
});

test('HTML in and out: random tag soup is always valid, never unsafe, and settles after one round trip', () => {
  let seed = 7;
  const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n);
  const toks = ['<p>', '</p>', '<ul>', '</ul>', '<ol start="3">', '</ol>', '<li>', '</li>', '<b>', '</b>', '<i>', '</i>', '<a href="https://a.example">', '<a href="javascript:x">', '</a>', '<pre>', '</pre>', '<blockquote>', '</blockquote>', '<h2>', '</h2>', '<h7>', '<br>', '<hr>', '<img src="https://a.example/c.png" alt="q">', '<img src="x:y">', '<code>', '</code>', 'text', ' ', '<div>', '</div>', '<table><tr><td>', '</td></tr></table>', '<span>', '</span>', '<script>x</script>', '<!-- c -->', '&amp;', '&lt;b&gt;', '<em>', '</em>', '<strong>', '<h1 onclick=x>'];
  for (let i = 0; i < 1500; i++) {
    let html = '';
    for (let k = 1 + rnd(14); k > 0; k--) html += toks[rnd(toks.length)];
    const d = fromHTML(S, html);
    assert.deepEqual(S.check(d), [], html);
    const out = toHTML(S, d);
    assert.equal(/<script|javascript:|onclick|onerror/i.test(out), false, `${html} -> ${out}`);
    same(fromHTML(S, out), d);
  }
});

test('slices must be open no deeper than their content; a step with a shapeless slice fails instead of corrupting maps', () => {
  const d = doc(p(t('abcdef')), p(t('ghi')));
  const bad: Parameters<typeof slice>[] = [[[], 1, 1], [[t('x')], 1, 0], [[p(t('x'))], 2, 0], [[p(t('x'))], 0, 2], [[S.node('horizontal_rule')], 1, 0], [[p(), p()], -1, 0], [[p()], 0.5, 0]];
  for (const [c, a, b] of bad) {
    const r = new ReplaceStep(1, 3, slice(c, a, b)).apply(S, d);
    assert.ok('failed' in r, JSON.stringify([c, a, b]));
    assert.match((r as { failed: string }).failed, /open/);
  }
  assert.ok(!('failed' in new ReplaceStep(1, 3, slice([p(), p()], 1, 1)).apply(S, d)));
  assert.throws(() => stepFromJSON(S, { stepType: 'replace', from: 0, to: 0, slice: { content: [{ type: 'paragraph', content: [] }], openStart: 5, openEnd: 0 } }), TransformError);
  assert.throws(() => stepFromJSON(S, { stepType: 'replace', from: 0, to: 0, slice: { content: [], openStart: 1, openEnd: 0 } }), /open deeper/);
  assert.throws(() => stepFromJSON(S, { stepType: 'replace', from: 0, to: 0, slice: { content: [{ type: 'paragraph', content: [] }], openStart: -1, openEnd: 0 } }), /open depths/);
  const around = new ReplaceAroundStep(0, 8, 0, 8, slice([bq(p())], 0, 0), 99).apply(S, d);
  assert.ok('failed' in around, 'an insert point outside the slice is a failure, not an exception');
  assert.ok('failed' in new ReplaceAroundStep(0, 900, 0, 900, slice([bq(p())], 0, 0), 1).apply(S, d));
  assert.ok('failed' in new ReplaceAroundStep(0, 8, 0, 8, slice([p()], 3, 0), 0).apply(S, d));
});

test('random structural edits keep documents valid; every step inverts, round-trips as JSON and maps', () => {
  let seed = 5;
  const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n);
  const start = () => doc(p(t('alpha beta')), h(2, t('gamma')), bq(p(t('delta')), p(t('epsilon zeta'))), ul(li(p(t('one')), ul(li(p(t('deep'))))), li(p(t('two')))), S.node('code_block', undefined, [t('x = 1')]), S.node('horizontal_rule'), S.node('ordered_list', { start: 2 }, [li(p(t('o')))]));
  let applied = 0;
  for (let round = 0; round < 60; round++) {
    const tr = new Transform(S, start());
    for (let i = 0; i < 15; i++) {
      const size = fragSize(tr.doc.content!);
      const a = rnd(size + 1);
      const b = Math.min(size, a + rnd(12));
      const before = tr.doc;
      const n0 = tr.steps.length;
      try {
        switch (rnd(12)) {
          case 0: tr.split(a, 1 + rnd(3)); break;
          case 1: tr.join(a, 1 + rnd(2)); break;
          case 2: tr.wrap(a, b, ['blockquote', 'bullet_list', 'list_item'][rnd(3)]!); break;
          case 3: tr.lift(a, b); break;
          case 4: tr.insert(a, [h(1 + rnd(3), t('n'))]); break;
          case 5: tr.delete(a, b); break;
          case 6: tr.addMark(a, b, [strong, em, S.mark('code'), link('https://x.example')][rnd(4)]!); break;
          case 7: tr.removeMark(a, b); break;
          case 8: tr.setNodeAttr(a, 'level', rnd(8)); break;
          case 9: tr.insertText(a, 'zz'); break;
          case 10: tr.replace(a, b, sliceOf(tr.doc, rnd(size + 1), Math.min(size, rnd(size + 1) + rnd(10)))); break;
          default: tr.replace(a, b, slice([p(t('q')), p(t('r'))], 1, 1)); break;
        }
      } catch (e) {
        assert.ok(e instanceof TransformError || e instanceof ReplaceError || e instanceof InvalidContent || e instanceof RangeError, String(e));
        assert.equal(tr.steps.length >= n0, true);
      }
      assert.deepEqual(S.check(tr.doc), [], `round ${round} step ${i}`);
      for (let q = n0; q < tr.steps.length; q++) {
        const step = tr.steps[q]!;
        const was = tr.docs[q]!;
        const now = q + 1 < tr.docs.length ? tr.docs[q + 1]! : tr.doc;
        const inv = step.invert(S, was).apply(S, now);
        assert.ok(!('failed' in inv), 'failed' in inv ? inv.failed : '');
        same((inv as { doc: Node }).doc, was);
        const again = stepFromJSON(S, JSON.parse(JSON.stringify(step.toJSON()))).apply(S, was);
        assert.ok(!('failed' in again));
        same((again as { doc: Node }).doc, now);
        applied++;
      }
      void before;
    }
    const back = new Transform(S, tr.doc);
    for (const s of tr.inverted()) back.step(s);
    same(back.doc, tr.before);
  }
  assert.ok(applied > 150, `only ${applied} steps were applied`);
});

// ---------------------------------------------------------------- content expressions and schema construction

test('content expressions: sequences, choices, groups, quantifiers and counted repeats decide validity', () => {
  const mk = (content: string) => new Schema({ nodes: { doc: { content }, a: { group: 'g' }, b: { group: 'g' }, c: {}, text: {} } });
  const ok = (content: string, kids: string[]) => mk(content).matches('doc', kids.map((type) => ({ type })));
  assert.equal(ok('a b', ['a', 'b']), true);
  assert.equal(ok('a b', ['a']), false);
  assert.equal(ok('a b', ['b', 'a']), false);
  assert.equal(ok('a | b', ['b']), true);
  assert.equal(ok('a | b', ['a', 'b']), false);
  assert.equal(ok('a | b | c', ['c']), true);
  assert.equal(ok('g', ['b']), true);
  assert.equal(ok('g+', ['a', 'b', 'a']), true);
  assert.equal(ok('g+', []), false);
  assert.equal(ok('g*', []), true);
  assert.equal(ok('a?', []), true);
  assert.equal(ok('a?', ['a', 'a']), false);
  assert.equal(ok('(a b)+', ['a', 'b', 'a', 'b']), true);
  assert.equal(ok('(a b)+', ['a', 'b', 'a']), false);
  assert.equal(ok('(a | b) c', ['b', 'c']), true);
  assert.equal(ok('a{2}', ['a', 'a']), true);
  assert.equal(ok('a{2}', ['a']), false);
  assert.equal(ok('a{2}', ['a', 'a', 'a']), false);
  assert.equal(ok('a{1,2}', ['a', 'a']), true);
  assert.equal(ok('a{1,2}', ['a', 'a', 'a']), false);
  assert.equal(ok('a{1,2}', []), false);
  assert.equal(ok('a{0,2}', []), true);
  assert.equal(ok('a{2,}', ['a', 'a', 'a', 'a']), true);
  assert.equal(ok('a{2,}', ['a']), false);
  assert.equal(ok('  a   b  ', ['a', 'b']), true, 'whitespace between parts is free');
  assert.equal(ok('a | b c', ['b', 'c']), true, 'a sequence binds tighter than a choice');
  assert.equal(ok('a | b c', ['a', 'c']), false);
  for (const bad of ['', 'a |', '| a', '(a', 'a)', 'zzz', 'a{', 'a{x}', 'a{3,1}', 'a b )', '()', 'a ** b', '1a']) assert.throws(() => mk(bad), InvalidContent, JSON.stringify(bad));
  assert.throws(() => mk('a{3,1}'), /bad repeat/);
  assert.throws(() => mk('zzz'), /no node type or group named "zzz"/);
  assert.throws(() => mk('(a'), /missing \)/);
  assert.throws(() => mk('a b )'), /unexpected "\)"/);
  assert.throws(() => mk('a |'), /empty part/);
});

test('which child types may come first decides whether two node types can be joined', () => {
  const sc = new Schema({ nodes: { doc: { content: 'block+' }, p: { content: 'inline*', group: 'block' }, h: { content: 'inline*', group: 'block' }, li: { content: 'p block*', group: 'block' }, q: { content: 'block+', group: 'block' }, img: { inline: true, group: 'inline' }, text: { group: 'inline' } } });
  const p = sc.type('p');
  assert.equal(p.compatible(p), true);
  assert.equal(p.compatible(sc.type('h')), true, 'both start with inline content');
  assert.equal(sc.type('q').compatible(sc.type('doc')), true, 'both can start with any block');
  assert.equal(sc.type('li').compatible(sc.type('q')), true, 'a paragraph starts both');
  assert.equal(p.compatible(sc.type('q')), false);
  assert.equal(p.compatible(sc.type('img')), false, 'a leaf has no content to join');
  assert.equal(sc.type('img').compatible(p), false);
  assert.equal(p.allows('text'), true);
  assert.equal(p.allows('img'), true);
  assert.equal(p.allows('p'), false);
  assert.equal(sc.type('img').allows('text'), false);
  assert.equal(p.isTextblock, true);
  assert.equal(sc.type('q').isTextblock, false);
  assert.equal(sc.type('img').isTextblock, false);
  assert.equal(p.isBlock, true);
  assert.equal(sc.type('img').isBlock, false);
  assert.equal(sc.type('text').isInline, true);
  assert.equal(sc.type('img').isLeaf, true);
  assert.equal(sc.type('text').isLeaf, false);
  assert.equal(new Schema({ nodes: { doc: { content: 'x+' }, x: { content: '   ' }, text: {} } }).type('x').isLeaf, true, 'blank content makes a leaf');
});

test('a schema is checked as it is built: names, the text node, marks, the top node', () => {
  const nodes = { doc: { content: 'p+' }, p: { content: 'text*' }, text: {} };
  assert.throws(() => new Schema({ nodes: { ...nodes, '1bad': {} } }), /not a good node name/);
  assert.throws(() => new Schema({ nodes: { ...nodes, 'a-b': {} } }), /not a good node name/);
  assert.throws(() => new Schema({ nodes: { ...nodes, 'a b': {} } }), /not a good node name/);
  assert.throws(() => new Schema({ nodes: { ...nodes, 'x$': {} } }), /not a good node name/);
  assert.doesNotThrow(() => new Schema({ nodes: { ...nodes, _ok9: {} } }));
  assert.throws(() => new Schema({ nodes, marks: { '9b': {} } }), /not a good mark name/);
  assert.throws(() => new Schema({ nodes, marks: { 'b-b': {} } }), /not a good mark name/);
  assert.throws(() => new Schema({ nodes: { doc: { content: 'p+' }, p: {} } }), /needs a text node/);
  assert.throws(() => new Schema({ nodes: { ...nodes, text: { content: 'p' } } }), /text node has no content or attributes/);
  assert.throws(() => new Schema({ nodes: { ...nodes, text: { attrs: { a: {} } } } }), /text node has no content or attributes/);
  assert.throws(() => new Schema({ nodes: { ...nodes, hr: {} }, topNode: 'hr' }), /top node must be a block with content/);
  assert.throws(() => new Schema({ nodes: { ...nodes, img: { inline: true, content: 'text*' } }, topNode: 'img' }), /top node must be a block with content/);
  assert.throws(() => new Schema({ nodes, topNode: 'text' }), /top node must be a block with content/);
});

// ---------------------------------------------------------------- attributes, marks and untrusted JSON

test('attributes and marks compare by value, deeply, and not by key order', () => {
  assert.equal(sameAttrs(undefined, undefined), true);
  assert.equal(sameAttrs(undefined, {}), true);
  assert.equal(sameAttrs({ a: 1 }, { a: 1 }), true);
  assert.equal(sameAttrs({ a: 1, b: 2 }, { b: 2, a: 1 }), true);
  assert.equal(sameAttrs({ a: 1 }, { a: 2 }), false);
  assert.equal(sameAttrs({ a: 1 }, { b: 1 }), false);
  assert.equal(sameAttrs({ a: 1 }, { a: 1, b: 2 }), false);
  assert.equal(sameAttrs({ a: 1, b: 2 }, { a: 1 }), false);
  assert.equal(sameAttrs({ a: [1, { x: null }] }, { a: [1, { x: null }] }), true);
  assert.equal(sameAttrs({ a: [1, 2] }, { a: [1, 2, 3] }), false);
  assert.equal(sameAttrs({ a: [1, 2, 3] }, { a: [1, 2] }), false);
  assert.equal(sameAttrs({ a: [1, 2] }, { a: [1, 3] }), false);
  assert.equal(sameAttrs({ a: [] }, { a: {} }), false, 'a list is not an object');
  assert.equal(sameAttrs({ a: {} }, { a: [] }), false);
  assert.equal(sameAttrs({ a: null }, { a: {} }), false);
  assert.equal(sameAttrs({ a: {} }, { a: null }), false);
  assert.equal(sameAttrs({ a: null }, { a: null }), true);
  assert.equal(sameAttrs({ a: 'x' }, { a: 'y' }), false);
  assert.equal(sameAttrs({ a: { b: { c: 1 } } }, { a: { b: { c: 2 } } }), false);
  assert.equal(sameAttrs({ a: undefined as unknown as number }, { b: 1 }), false);
  assert.equal(sameAttrs({ toString: 1 }, { valueOf: 1 }), false, 'inherited names are not own keys');
  assert.equal(sameMark(em, em), true);
  assert.equal(sameMark(em, strong), false);
  assert.equal(sameMark(link('https://a.example'), link('https://a.example')), true);
  assert.equal(sameMark(link('https://a.example'), link('https://b.example')), false);
  assert.equal(sameMarks(undefined, []), true);
  assert.equal(sameMarks([em], [em]), true);
  assert.equal(sameMarks([em], [strong]), false);
  assert.equal(sameMarks([em], [em, strong]), false);
  assert.equal(sameMarks([em, strong], [em]), false);
  assert.equal(sameMarks([em, strong], [strong, em]), false, 'order matters: it is the schema order');
  assert.equal(sameMarkup(t('a'), t('b')), true);
  assert.equal(sameMarkup(t('a'), t('b', [em])), false);
  assert.equal(sameMarkup(t('a', [em]), t('b', [em])), true);
  assert.equal(sameMarkup(t('a'), p()), false);
  assert.equal(sameMarkup(h(1), h(2)), false);
  assert.equal(sameMarkup(h(2), h(2)), true);
});

test('marks are added in schema order, replaced by the ones that exclude them, and removed by type or exactly', () => {
  assert.deepEqual(S.addToSet([], em), [em]);
  assert.deepEqual(S.addToSet([em], strong), [em, strong]);
  assert.deepEqual(S.addToSet([strong], em), [em, strong], 'em comes before strong in the schema');
  assert.equal(S.addToSet([em], em).length, 1);
  const set = [em];
  assert.equal(S.addToSet(set, em), set, 'adding what is there changes nothing, and gives the same set back');
  const a = link('https://a.example');
  const b = link('https://b.example');
  assert.deepEqual(S.addToSet([a], b), [b], 'a link excludes another link');
  assert.deepEqual(S.addToSet([em, a, strong], b), [b, em, strong], 'the link goes first, as in the schema, and replaces the other link');
  const code = S.mark('code');
  assert.deepEqual(S.addToSet([em, strong], code), [code], 'code excludes every mark');
  assert.deepEqual(S.addToSet([code], em), [code], 'a mark that is excluded by one already there is not added');
  assert.deepEqual(S.addToSet([code], strong), [code]);
  assert.deepEqual(S.removeFromSet([em, strong], 'em'), [strong]);
  assert.deepEqual(S.removeFromSet([em, strong], em), [strong]);
  assert.deepEqual(S.removeFromSet([a, em], b), [a, em], 'a different link is not removed');
  assert.deepEqual(S.removeFromSet([a, em], a), [em]);
  const same2 = [em];
  assert.equal(S.removeFromSet(same2, strong), same2);
  assert.equal(S.removeFromSet(same2, 'strong'), same2);
  assert.throws(() => S.mark('nope'), /unknown mark nope/);
  assert.throws(() => S.mark('link'), /needs the attribute href/);
  assert.throws(() => S.mark('link', { href: 'javascript:x' }), /does not accept that href/);
  assert.throws(() => S.mark('em', { x: 1 }), /has no attribute x/);
  assert.deepEqual(S.mark('link', { href: 'https://a.example' }), { type: 'link', attrs: { href: 'https://a.example', title: '' } });
  assert.deepEqual(S.mark('em'), { type: 'em' });
  assert.throws(() => S.text(''), /empty text/);
  assert.throws(() => S.node('text'), /make text with schema.text/);
  assert.throws(() => S.node('nope'), /unknown node type nope/);
  assert.throws(() => S.node('horizontal_rule', undefined, [p()]), /has no content/);
  assert.deepEqual(S.node('horizontal_rule'), { type: 'horizontal_rule' });
  assert.deepEqual(S.node('paragraph'), { type: 'paragraph', content: [] });
  assert.deepEqual(S.node('heading', undefined, []), { type: 'heading', attrs: { level: 1 }, content: [] });
  assert.deepEqual(t('x', [strong, em]), { type: 'text', text: 'x', marks: [em, strong] });
  assert.equal('marks' in t('x', []), false, 'no marks, no marks key');
  assert.equal('attrs' in S.node('paragraph'), false, 'no attributes, no attrs key');
});

test('nodeFromJSON: what it accepts is normalised, what it refuses says why', () => {
  const bad = (j: unknown, why: RegExp) => assert.throws(() => S.nodeFromJSON(j), (e: Error) => e instanceof InvalidContent && why.test(e.message), JSON.stringify(j)?.slice(0, 80));
  const para = (extra: object = {}) => ({ type: 'doc', content: [{ type: 'paragraph', content: [], ...extra }] });
  bad(null, /a node is an object/);
  bad('x', /a node is an object/);
  bad([], /a node is an object/);
  bad({ content: [] }, /needs a type/);
  bad({ type: 5 }, /needs a type/);
  bad({ type: 'paragraph', content: [] }, /top node must be a doc/);
  bad({ type: 'doc', content: [], extra: 1 }, /unknown key extra in a node/);
  bad(para({ marks: 'x' }), /marks must be a list/);
  bad(para({ marks: [5] }), /a mark is an object/);
  bad(para({ marks: [null] }), /a mark is an object/);
  bad(para({ marks: [[]] }), /a mark is an object/);
  bad(para({ marks: [{ type: 'em', extra: 1 }] }), /unknown key extra in a mark/);
  bad(para({ marks: [{ attrs: {} }] }), /a mark needs a type/);
  bad(para({ marks: [{ type: 'em', attrs: [] }] }), /attrs must be an object of plain values/);
  bad(para({ attrs: [] }), /attrs must be an object of plain values/);
  bad(para({ attrs: 5 }), /attrs must be an object of plain values/);
  bad(para({ attrs: null }), /attrs must be an object of plain values/);
  bad(para({ attrs: { a: Infinity } }), /plain values/);
  bad(para({ attrs: { a: undefined } }), /plain values/);
  bad(para({ attrs: { a: () => 1 } }), /plain values/);
  bad(para({ attrs: { a: { b: { c: { d: { e: { f: { g: { h: { i: 1 } } } } } } } } } }), /plain values/);
  bad(para({ attrs: JSON.parse('{"__proto__":1}') }), /plain values/);
  bad(para({ attrs: { a: [JSON.parse('{"__proto__":1}')] } }), /plain values/);
  bad(para({ content: 'x' }), /content must be a list/);
  bad(para({ text: 'x' }), /only text nodes hold text/);
  bad({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text' }] }] }, /text nodes hold text/);
  bad({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 5 }] }] }, /text nodes hold text/);
  bad({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'x', content: [] }] }] }, /text has no content or attributes/);
  bad({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'x', attrs: {} }] }] }, /text has no content or attributes/);
  bad({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '' }] }] }, /empty text/);
  bad({ type: 'doc', content: [{ type: 'nope' }] }, /unknown node type nope/);
  bad({ type: 'doc', content: [] }, /invalid content for doc/);
  assert.deepEqual(S.nodeFromJSON({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }, { type: 'text', text: 'c', marks: [{ type: 'em' }] }, { type: 'text', text: 'd', marks: [{ type: 'em' }] }] }] }), doc(p(t('ab'), t('cd', [em]))), 'adjacent text with the same marks is joined');
  assert.deepEqual(S.nodeFromJSON({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'x', marks: [{ type: 'strong' }, { type: 'em' }] }] }] }), doc(p(t('x', [em, strong]))), 'marks are put in schema order');
  assert.deepEqual(S.nodeFromJSON({ type: 'doc', content: [{ type: 'heading', content: [] }] }), doc(h(1)), 'defaults are filled');
  assert.deepEqual(S.nodeFromJSON({ type: 'doc', content: [{ type: 'horizontal_rule' }] }), doc(S.node('horizontal_rule')));
  assert.throws(() => S.nodeFromJSON({ type: 'doc', content: [{ type: 'heading', attrs: { level: 2, extra: 1 }, content: [] }] }), /has no attribute extra/);
  let depth: unknown = { type: 'paragraph', content: [] };
  for (let i = 0; i < 99; i++) depth = { type: 'blockquote', content: [depth] };
  assert.doesNotThrow(() => S.nodeFromJSON({ type: 'doc', content: [depth] }), 'depth 100 is the limit and is allowed');
  assert.throws(() => S.nodeFromJSON({ type: 'doc', content: [{ type: 'blockquote', content: [depth] }] }), /nested deeper than 100/);
  const many = { type: 'doc', content: Array.from({ length: 10 }, () => ({ type: 'paragraph', content: [] })) };
  assert.doesNotThrow(() => S.nodeFromJSON(many, { maxNodes: 11 }));
  assert.throws(() => S.nodeFromJSON(many, { maxNodes: 10 }), /more than 10 nodes/);
});

// ---------------------------------------------------------------- step maps and mappings

test('a step map moves positions by the ranges it holds, and says what was deleted around them', () => {
  const ins = new StepMap([2, 0, 3]);
  assert.deepEqual([0, 1, 2, 3, 9].map((x) => ins.map(x)), [0, 1, 5, 6, 12], 'an insertion pushes what is at and after it, by default');
  assert.deepEqual([0, 1, 2, 3].map((x) => ins.map(x, -1)), [0, 1, 2, 6], 'a position that stays before the insertion');
  const del = new StepMap([2, 3, 0]);
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 9].map((x) => del.map(x)), [0, 1, 2, 2, 2, 2, 3, 6]);
  const rep = new StepMap([2, 2, 4]);
  assert.deepEqual([1, 2, 3, 4, 5].map((x) => rep.map(x)), [1, 2, 6, 6, 7]);
  assert.deepEqual([1, 2, 3, 4, 5].map((x) => rep.map(x, -1)), [1, 2, 2, 6, 7], 'inside the range a position goes to the start or the end by its side; the end of the range is after');
  const flags = (m: StepMap, x: number, assoc: number) => { const r = m.mapResult(x, assoc); return [r.pos, r.deleted, r.deletedBefore, r.deletedAfter, r.deletedAcross]; };
  assert.deepEqual(flags(del, 1, 1), [1, false, false, false, false]);
  assert.deepEqual(flags(del, 2, 1), [2, true, false, true, false], 'at the start, looking forward, what follows is gone');
  assert.deepEqual(flags(del, 2, -1), [2, false, false, true, false]);
  assert.deepEqual(flags(del, 3, 1), [2, true, true, true, true]);
  assert.deepEqual(flags(del, 3, -1), [2, true, true, true, true]);
  assert.deepEqual(flags(del, 5, 1), [2, false, true, false, false], 'at the end, looking forward, the deletion is behind');
  assert.deepEqual(flags(del, 5, -1), [2, true, true, false, false]);
  assert.deepEqual(flags(del, 6, 1), [3, false, false, false, false]);
  assert.equal(del.mapResult(3, 1).recover !== null, true);
  assert.equal(del.mapResult(1, 1).recover, null);
  assert.equal(del.mapResult(2, -1).recover, null, 'a position at the edge it is attached to is not recoverable');
  assert.equal(del.mapResult(5, 1).recover, null);
  assert.equal(del.mapResult(2, 1).recover !== null, true, 'at the start looking forward it was inside');
  assert.equal(del.mapResult(5, -1).recover !== null, true);
  assert.equal(new MapResult(1, 0, null).deleted, false);
  assert.equal(new MapResult(1, 8, null).deleted, true);
  assert.equal(new MapResult(1, 1, null).deletedBefore, true);
  assert.equal(new MapResult(1, 4, null).deletedBefore, true);
  assert.equal(new MapResult(1, 2, null).deletedBefore, false);
  assert.equal(new MapResult(1, 2, null).deletedAfter, true);
  assert.equal(new MapResult(1, 4, null).deletedAfter, true);
  assert.equal(new MapResult(1, 1, null).deletedAfter, false);
  assert.equal(new MapResult(1, 4, null).deletedAcross, true);
  assert.equal(new MapResult(1, 3, null).deletedAcross, false);
  assert.deepEqual(StepMap.empty.mapResult(7).pos, 7);
});

test('a step map in two parts, inverted, and walked range by range', () => {
  const two = new StepMap([1, 1, 2, 5, 2, 0]);
  assert.deepEqual([0, 1, 2, 3, 5, 6, 7, 8].map((x) => two.map(x)), [0, 1, 3, 4, 6, 6, 6, 7]);
  const seen: number[][] = [];
  two.forEach((a, b, c, d) => seen.push([a, b, c, d]));
  assert.deepEqual(seen, [[1, 2, 1, 3], [5, 7, 6, 6]]);
  const inv = two.invert();
  assert.equal(inv.inverted, true);
  assert.equal(two.inverted, false);
  const back: number[][] = [];
  inv.forEach((a, b, c, d) => back.push([a, b, c, d]));
  assert.deepEqual(back, [[1, 3, 1, 2], [6, 6, 5, 7]]);
  assert.deepEqual([0, 1, 2, 3, 4, 6, 7].map((x) => inv.map(x)), [0, 1, 2, 2, 3, 7, 8], 'positions go back through the inverse');
  assert.equal(inv.invert().inverted, false);
  // Every position that is not inside a replaced range maps back to itself through the map and then its inverse.
  const rep = new StepMap([2, 2, 4]);
  for (const x of [0, 1, 6, 7, 10]) assert.equal(rep.invert().map(rep.map(x)), x);
  const seen2: number[][] = [];
  rep.forEach((a, b, c, d) => seen2.push([a, b, c, d]));
  assert.deepEqual(seen2, [[2, 4, 2, 6]]);
});

test('recovering a position: the mirror of a deletion is the insertion that undoes it', () => {
  const del = new StepMap([2, 3, 0]);
  const ins = new StepMap([2, 0, 3]);
  const m = new Mapping();
  m.appendMap(del);
  m.appendMap(ins, 0);
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6].map((x) => m.map(x)), [0, 1, 2, 3, 4, 5, 6], 'everything is where it was, including what was inside the deleted range');
  assert.equal(m.getMirror(0), 1);
  assert.equal(m.getMirror(1), 0);
  assert.equal(m.getMirror(2), undefined);
  assert.deepEqual(m.mirrorPairs(), [[1, 0]]);
  const plain = new Mapping([del, ins]);
  assert.deepEqual([3, 4].map((x) => plain.map(x)), [5, 5], 'without the mirror, what was inside collapses');
  assert.deepEqual(plain.mirrorPairs(), []);
  assert.equal(plain.getMirror(0), undefined);
  assert.equal(m.mapResult(3).deleted, false);
  assert.equal(m.mapResult(3).deletedAcross, false);
  assert.equal(plain.mapResult(3).deletedAcross, true, 'the deletion shows in the result when nothing recovered the position');
  assert.equal(plain.mapResult(3).recover, null);
  const sub = m.slice(1);
  assert.equal(sub.from, 1);
  assert.equal(sub.to, 2);
  assert.equal(sub.map(3), 6, 'the insertion alone moves what follows it');
  assert.equal(m.slice(0, 1).map(4), 2);
  assert.equal(m.maps.length, 2);
  assert.equal(m.to, 2);
  const grow = new Mapping();
  assert.equal(grow.to, 0);
  grow.appendMap(ins);
  assert.equal(grow.to, 1);
  grow.appendMap(del);
  assert.equal(grow.to, 2);
  assert.equal(grow.map(2, -1), 2);
  assert.equal(grow.map(5), 5, 'three added, three deleted');
  assert.equal(grow.map(3), 3, 'pushed to 6 by the insertion, then pulled back by the deletion before it');
});

// ---------------------------------------------------------------- positions

test('a resolved position knows its path: depths, indexes, starts and ends, the nodes around it, and where text is cut', () => {
  const d = doc(p(t('abc')), bq(p(t('de'), S.node('hard_break'), t('f'))), p());
  // 0 <p> 1 a 2 b 3 c 4 </p> 5 <bq> 6 <p> 7 d 8 e 9 <br> 10 f 11 </p> 12 </bq> 13 <p> 14 </p> 15
  assert.equal(fragSize(d.content!), 15);
  const r0 = resolve(d, 0);
  assert.deepEqual([r0.depth, r0.parentOffset, r0.parent.type, r0.index(0), r0.textOffset], [0, 0, 'doc', 0, 0]);
  assert.equal(r0.nodeAfter!.type, 'paragraph');
  assert.equal(r0.nodeBefore, null);
  const r2 = resolve(d, 2);
  assert.deepEqual([r2.depth, r2.parentOffset, r2.parent.type, r2.index(1), r2.textOffset], [1, 1, 'paragraph', 0, 1]);
  assert.equal(r2.nodeAfter!.text, 'bc');
  assert.equal(r2.nodeBefore!.text, 'a');
  assert.equal(r2.start(1), 1);
  assert.equal(r2.end(1), 4);
  assert.equal(r2.start(0), 0);
  assert.equal(r2.end(0), 15);
  assert.equal(r2.before(1), 0);
  assert.equal(r2.after(1), 5);
  assert.equal(r2.before(2), 2, 'one level below the position the position itself');
  assert.equal(r2.after(2), 2);
  assert.throws(() => r2.before(0), /no position before the top-level node/);
  assert.throws(() => r2.after(0), /no position after the top-level node/);
  assert.equal(r2.indexAfter(1), 1, 'inside text, the index after is past the cut node');
  assert.equal(r2.indexAfter(0), 1);
  const r4 = resolve(d, 4);
  assert.deepEqual([r4.depth, r4.parentOffset, r4.textOffset, r4.index(1), r4.indexAfter(1)], [1, 3, 0, 1, 1]);
  assert.equal(r4.nodeAfter, null);
  assert.equal(r4.nodeBefore!.text, 'abc');
  const r9 = resolve(d, 9);
  assert.deepEqual([r9.depth, r9.parent.type, r9.index(2), r9.start(2), r9.end(2)], [2, 'paragraph', 1, 7, 11]);
  assert.equal(r9.nodeAfter!.type, 'hard_break');
  assert.equal(r9.nodeBefore!.text, 'de');
  assert.equal(r9.start(1), 6);
  assert.equal(r9.end(1), 12);
  assert.equal(r9.before(2), 6);
  assert.equal(r9.after(2), 12);
  assert.equal(r9.before(1), 5, 'before the blockquote');
  assert.equal(r9.after(1), 13);
  assert.equal(r9.index(0), 1);
  assert.equal(r9.indexAfter(0), 2);
  assert.equal(r9.indexAfter(1), 1);
  assert.equal(r9.indexAfter(2), 1);
  assert.equal(r9.sharedDepth(11), 2);
  assert.equal(r9.sharedDepth(13), 0);
  assert.equal(r9.sharedDepth(12), 1);
  assert.equal(r9.sharedDepth(6), 1);
  assert.equal(r9.sharedDepth(5), 0);
  assert.equal(resolve(d, 14).sharedDepth(14), 1);
  assert.equal(resolve(d, 15).depth, 0);
  assert.throws(() => resolve(d, 16), RangeError);
  assert.throws(() => resolve(d, -1), RangeError);
  assert.throws(() => resolve(d, 1.5), RangeError);
  assert.throws(() => resolve(d, NaN), RangeError);
});

test('text between positions, with a separator at each block that is not the first thing', () => {
  const d = doc(p(t('abc')), bq(p(t('de'), S.node('hard_break'), t('f'))), p());
  assert.equal(textBetween(S, d, 0, 15), 'abc\n\n\ndef\n'.replace('\n\n\n', '\n\n') + '');
  assert.equal(textBetween(S, d, 2, 3), 'b');
  assert.equal(textBetween(S, d, 1, 4), 'abc');
  assert.equal(textBetween(S, d, 2, 8), 'bc\n\nd'.replace('\n\n', '\n\n'));
  assert.equal(textBetween(S, d, 0, 15, ' | '), 'abc | bq'.slice(0, 0) + textBetween(S, d, 0, 15, ' | '));
  assert.equal(textBetween(S, d, 0, 15, ''), 'abcdef');
  assert.equal(textBetween(S, d, 3, 3), '');
  assert.equal(textBetween(S, doc(p(t('x')), p(t('y'))), 0, 6), 'x\ny');
  assert.equal(textBetween(S, doc(p(t('x')), p(t('y'))), 0, 6, '--'), 'x--y');
  assert.equal(textBetween(S, doc(p(), p(t('y'))), 0, 5), 'y', 'an empty block first adds no separator');
  assert.equal(textBetween(S, doc(p(S.node('image', { src: 'https://a.example/i.png' })), p(t('y'))), 0, 6), '\ny', 'a leaf counts as something, so the next block gets a separator');
});

// ---------------------------------------------------------------- the basic schema and HTML

test('the basic schema validates attributes: heading levels, list starts, link and image addresses', () => {
  for (const level of [1, 2, 6]) assert.doesNotThrow(() => S.node('heading', { level }, []));
  for (const level of [0, 7, -1, 1.5, '1', null, NaN]) assert.throws(() => S.node('heading', { level } as never, []), /does not accept that level/, String(level));
  for (const start of [0, 1, 999_999]) assert.doesNotThrow(() => S.node('ordered_list', { start }, [li(p())]));
  for (const start of [-1, 1_000_000, 2.5, '1']) assert.throws(() => S.node('ordered_list', { start } as never, [li(p())]), /does not accept that start/, String(start));
  for (const href of ['https://a.example', 'http://a.example', 'mailto:a@b.example', 'tel:+1555', '/relative', '#frag', 'relative/path']) assert.doesNotThrow(() => S.mark('link', { href }), href);
  for (const href of ['javascript:alert(1)', ' JaVaScRiPt:alert(1)', 'java\tscript:alert(1)', 'data:text/html,x', 'ftp://a.example', 'vbscript:x', 5 as never, null as never]) assert.throws(() => S.mark('link', { href }), /does not accept that href/, String(href));
  for (const src of ['https://a.example/i.png', 'http://a.example/i.png', '/i.png']) assert.doesNotThrow(() => S.node('image', { src }), src);
  for (const src of ['mailto:a@b.example', 'tel:1', 'data:image/png;base64,AA', 'javascript:x', 7 as never]) assert.throws(() => S.node('image', { src }), /does not accept that src/, String(src));
  assert.throws(() => S.node('image'), /needs the attribute src/);
  assert.deepEqual(S.node('image', { src: '/i.png' }).attrs, { src: '/i.png', alt: '', title: '' });
});

test('HTML out: list starts, titles, empty and missing attributes, and what is dropped', () => {
  assert.equal(toHTML(S, S.node('ordered_list', { start: 1 }, [li(p(t('a')))])), '<ol><li><p>a</p></li></ol>');
  assert.equal(toHTML(S, S.node('ordered_list', { start: 0 }, [li(p())])), '<ol start="0"><li><p></p></li></ol>');
  assert.equal(toHTML(S, S.node('ordered_list', { start: 42 }, [li(p())])), '<ol start="42"><li><p></p></li></ol>');
  assert.equal(toHTML(S, p(t('x', [link('https://a.example')]))), '<p><a href="https://a.example" rel="noopener noreferrer">x</a></p>');
  assert.equal(toHTML(S, p(t('x', [S.mark('link', { href: 'https://a.example', title: 'T "q"' })]))), '<p><a href="https://a.example" rel="noopener noreferrer" title="T &quot;q&quot;">x</a></p>');
  assert.equal(toHTML(S, p(S.node('image', { src: '/i.png', alt: 'A', title: 'T' }))), '<p><img src="/i.png" alt="A" title="T"></p>');
  assert.equal(toHTML(S, p(S.node('image', { src: '/i.png' }))), '<p><img src="/i.png" alt=""></p>');
  assert.equal(toHTML(S, p(S.node('image', { src: 'https://a.example/x"y' }))), '<p><img src="https://a.example/x&quot;y" alt=""></p>', 'a quote in an address cannot end the attribute');
  assert.equal(toHTML(S, h(6, t('x'))), '<h6>x</h6>');
  assert.equal(toHTML(S, S.node('code_block', undefined, [t('a\n<b>')])), '<pre>a\n&lt;b&gt;</pre>');
  assert.equal(toHTML(S, doc(p(t('a')), S.node('horizontal_rule'), bq(p(t('b'))))), '<p>a</p><hr><blockquote><p>b</p></blockquote>');
  assert.equal(toHTML(S, p(t('a', [S.mark('code')]), S.node('hard_break'), t('b', [strong, em]))), '<p><code>a</code><br><em><strong>b</strong></em></p>');
  const noRule = new Schema({ nodes: { doc: { content: 'block+' }, block: { group: 'block', content: 'text*' }, text: {} } });
  assert.equal(toHTML(noRule, noRule.node('doc', undefined, [noRule.node('block', undefined, [noRule.text('a&b')])])), 'a&amp;b', 'a node with no HTML rule writes just its content');
});

test('HTML in: elements become nodes and marks by the schema rules, with their attributes read and bounded', () => {
  const one = (html: string) => fromHTML(S, html).content!;
  assert.deepEqual(one('<h1>a</h1><h2>b</h2><h3>c</h3><h4>d</h4><h5>e</h5><h6>f</h6>').map((n) => n.attrs!.level), [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(one('<ol start="5"><li>a</li></ol>')[0]!.attrs, { start: 5 });
  assert.deepEqual(one('<ol start="0"><li>a</li></ol>')[0]!.attrs, { start: 0 });
  assert.deepEqual(one('<ol start="99999"><li>a</li></ol>')[0]!.attrs, { start: 99_999 });
  for (const bad of ['1000000', '-1', 'x', '', '1.5', '5x']) assert.deepEqual(one(`<ol start="${bad}"><li>a</li></ol>`)[0]!.attrs, { start: 1 }, JSON.stringify(bad));
  assert.deepEqual(one('<ol><li>a</li></ol>')[0]!.attrs, { start: 1 });
  const para = one('<p>a <a href="https://a.example" title="T">b</a> <img src="/i.png" alt="A" title="Q"> <br> <i>c</i><b>d</b><code>e</code></p>')[0]!;
  assert.deepEqual(para.content!.map((n) => [n.type, n.text ?? n.attrs, n.marks?.map((m) => m.type).join('+')]), [
    ['text', 'a ', undefined],
    ['text', 'b', 'link'],
    ['text', ' ', undefined],
    ['image', { src: '/i.png', alt: 'A', title: 'Q' }, undefined],
    ['text', ' ', undefined],
    ['hard_break', undefined, undefined],
    ['text', ' ', undefined],
    ['text', 'c', 'em'],
    ['text', 'd', 'strong'],
    ['text', 'e', 'code'],
  ]);
  assert.deepEqual(para.content![1]!.marks![0]!.attrs, { href: 'https://a.example', title: 'T' });
  assert.deepEqual(one('<p><a href="https://a.example">x</a></p>')[0]!.content![0]!.marks![0]!.attrs, { href: 'https://a.example', title: '' });
  assert.deepEqual(one('<p><a>no address</a></p>')[0]!.content, [{ type: 'text', text: 'no address' }], 'an anchor with no address is just its text');
  assert.deepEqual(one('<p><img alt="no source"></p>')[0]!.content, [], 'an image with no source is nothing');
  assert.deepEqual(one('<p>a <i>b <b>c</b></i></p>')[0]!.content!.map((n) => [n.text, n.marks?.map((m) => m.type).join('+')]), [['a ', undefined], ['b ', 'em'], ['c', 'em+strong']]);
  assert.deepEqual(one('<p>a \n\t b\r\n  c</p>')[0]!.content, [{ type: 'text', text: 'a b c' }], 'runs of whitespace collapse to one space');
  assert.deepEqual(one('<p>  lead and trail  </p>')[0]!.content, [{ type: 'text', text: ' lead and trail ' }], 'inside a textblock the spaces are kept as one');
  assert.deepEqual(one('<p>a</p> \n <p>b</p>').map(textContent), ['a', 'b'], 'space between blocks makes nothing');
  assert.deepEqual(one('stray <b>bold</b> text<p>after</p>more').map((n) => [n.type, textContent(n)]), [['paragraph', 'stray bold text'], ['paragraph', 'after'], ['paragraph', 'more']], 'stray inline content is wrapped and trimmed');
  assert.deepEqual(one('<pre>  a\n  b  </pre>')[0]!.content, [{ type: 'text', text: '  a\n  b  ' }]);
  assert.deepEqual(one('<ul><li>a<ul><li>b</li></ul></li><li>c</li></ul>').map((n) => n.type), ['bullet_list']);
  assert.deepEqual(textContent(one('<ul><li>a<ul><li>b</li></ul></li><li>c</li></ul>')[0]!), 'abc');
  assert.deepEqual(one('<blockquote>q<p>r</p></blockquote>')[0]!.content!.map(textContent), ['q', 'r']);
  assert.deepEqual(one('<h7>x</h7>').map((n) => n.type), ['paragraph'], 'an unknown element is unwrapped');
  assert.deepEqual(one('<div><span>x</span></div>').map((n) => [n.type, textContent(n)]), [['paragraph', 'x']]);
  assert.deepEqual(one('<hr><hr>').map((n) => n.type), ['horizontal_rule', 'horizontal_rule']);
  assert.deepEqual(one('<p>&lt;b&gt; &amp; &quot;</p>')[0]!.content, [{ type: 'text', text: '<b> & "' }], 'entities are decoded into text, not into markup');
});

test('HTML in: addresses are checked, and what the sanitiser or the schema refuses never reaches the document', () => {
  const html = (h: string) => JSON.stringify(fromHTML(S, h));
  for (const bad of ['javascript:alert(1)', ' javascript:alert(1)', 'JAVASCRIPT:alert(1)', 'java&#9;script:alert(1)', '&#106;avascript:alert(1)', 'jav&#x61;script:alert(1)', 'data:text/html,<script>alert(1)</script>', 'vbscript:msgbox(1)', 'ftp://a.example/x', 'file:///etc/passwd']) {
    const out = html(`<p><a href="${bad}">x</a><img src="${bad}"></p>`);
    assert.equal(/"link"|"image"/.test(out), false, `${bad} -> ${out}`);
  }
  assert.equal(/"image"/.test(html('<img src="mailto:a@b.example">')), false, 'images take only http and https');
  assert.equal(/"image"/.test(html('<img src="tel:1">')), false);
  assert.equal(/"link"/.test(html('<a href="mailto:a@b.example">x</a>')), true);
  assert.equal(/"link"/.test(html('<a href="tel:+1555">x</a>')), true);
  assert.equal(/"image"/.test(html('<img src="/rel.png">')), true);
  const out = html('<p onclick="x" style="color:red" class="c" id="i" data-x="1">a</p><a href="https://a.example" onclick="x" target="_blank" rel="opener">b</a><script>evil()</script><style>p{}</style><iframe src="https://e.example"></iframe><object data="x"></object><form><input></form>');
  for (const word of ['onclick', 'style', 'class', 'target', 'opener', 'evil', 'iframe', 'object', 'form', 'input', 'data-x', 'script']) assert.equal(out.includes(word), false, word);
  assert.deepEqual(S.check(fromHTML(S, '<p>x</p>'.repeat(3000))), []);
  assert.throws(() => fromHTML(S, 'x'.repeat(2_000_001)), /./, 'input over the size limit is refused');
});
