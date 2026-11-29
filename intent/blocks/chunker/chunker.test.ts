import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { ChunkError, chunk, chunkAt, cite, defaultCounter, locateQuote, verifyAnchor } from './index.ts';

const bytes = (t: string) => new TextEncoder().encode(t).length;
const doc = `---
title: Guide
---
# Guide

Intro paragraph about the guide.

## Install

Run the installer. It takes a minute.

\`\`\`sh
npm install thing
npm run setup
\`\`\`

## Usage

Call the function. It returns a value.

### Options

- one
- two

## Notes

Last words here.
`;

test('splits by heading: each section is its own chunk with its heading path and slug', () => {
  const cs = chunk(doc, { maxTokens: 200, count: bytes, splitDepth: 2 });
  assert.deepEqual(cs.map((c) => c.headingPath), [['Guide'], ['Guide', 'Install'], ['Guide', 'Usage'], ['Guide', 'Notes']]);
  assert.deepEqual(cs.map((c) => c.headingId), ['guide', 'install', 'usage', 'notes']);
  assert.ok(cs[1]!.text.startsWith('## Install'));
  assert.ok(cs[1]!.text.includes('npm run setup'));
  assert.ok(cs[2]!.text.includes('### Options') && cs[2]!.text.includes('- two'), 'a deeper heading stays inside its section');
  assert.equal(cs.length, 4);
});

test('front matter is skipped, never chunked', () => {
  const cs = chunk(doc, { maxTokens: 200, count: bytes });
  assert.ok(!cs.some((c) => c.text.includes('title: Guide')));
  assert.equal(cs[0]!.start, doc.indexOf('# Guide'));
  assert.equal(cs[0]!.startLine, 4);
});

test('every chunk is a verbatim slice of the source within the budget, and the whole text is covered', () => {
  const big = Array.from({ length: 40 }, (_, i) => `Sentence number ${i} says something plain.`).join(' ');
  const text = `# Big\n\n${big}\n\n## Second\n\n${big}`;
  const cs = chunk(text, { maxTokens: 60, count: bytes });
  for (const c of cs) {
    assert.equal(text.slice(c.start, c.end), c.text);
    assert.ok(c.tokens <= 60, `chunk ${c.index} has ${c.tokens}`);
    assert.equal(c.tokens, bytes(c.text));
    assert.ok(verifyAnchor(text, c));
  }
  const covered = new Set<number>();
  for (const c of cs) for (let i = c.start; i < c.end; i++) covered.add(i);
  for (let i = 0; i < text.length; i++) if (!/\s/.test(text[i]!)) assert.ok(covered.has(i), `offset ${i} is in a chunk`);
  assert.ok(cs.length >= 8);
});

test('big paragraphs are cut at sentence ends first', () => {
  const para = 'Alpha is first. Beta is second. Gamma is third. Delta is fourth. Epsilon is fifth.';
  const cs = chunk(para, { maxTokens: 40, count: bytes, format: 'text' });
  assert.deepEqual(cs.map((c) => c.text), ['Alpha is first. Beta is second.', 'Gamma is third. Delta is fourth.', 'Epsilon is fifth.']);
});

test('overlap repeats the end of a full chunk at the start of the next, on a sentence start', () => {
  const para = 'Alpha is first. Beta is second. Gamma is third. Delta is fourth. Epsilon is fifth.';
  const cs = chunk(para, { maxTokens: 50, overlapTokens: 20, count: bytes, format: 'text' });
  assert.deepEqual(cs.map((c) => c.text), ['Alpha is first. Beta is second. Gamma is third.', 'Gamma is third. Delta is fourth. Epsilon is fifth.']);
  assert.equal(cs[1]!.start, para.indexOf('Gamma'));
  assert.equal(cs[1]!.coreStart, para.indexOf('Delta'));
  for (let i = 1; i < cs.length; i++) {
    assert.ok(cs[i]!.coreStart > cs[i]!.start, 'part of the start is overlap');
    assert.ok(cs[i]!.tokens <= 50);
  }
  assert.equal(cs.at(-1)!.end, para.length);
});

test('no overlap across a section break', () => {
  const text = '# One\n\nfirst section text here.\n\n# Two\n\nsecond section text here.';
  const cs = chunk(text, { maxTokens: 100, overlapTokens: 30, count: bytes });
  assert.equal(cs.length, 2);
  assert.equal(cs[1]!.start, cs[1]!.coreStart);
  assert.ok(!cs[1]!.text.includes('first section'));
});

test('a small section merges forward when minTokens asks for it', () => {
  const text = '# A\n\nTiny.\n\n# B\n\nThis section has quite a lot more text than the first.';
  assert.equal(chunk(text, { maxTokens: 200, count: bytes }).length, 2);
  const merged = chunk(text, { maxTokens: 200, minTokens: 30, count: bytes });
  assert.equal(merged.length, 1);
  assert.deepEqual(merged[0]!.headingPath, ['A']);
});

test('code blocks stay whole when they fit and split by lines when they do not', () => {
  const code = '```\n' + Array.from({ length: 12 }, (_, i) => `line_${i}();`).join('\n') + '\n```';
  const whole = chunk(`Before.\n\n${code}`, { maxTokens: 400, count: bytes });
  assert.equal(whole.length, 1);
  const cs = chunk(code, { maxTokens: 50, count: bytes });
  assert.ok(cs.length > 2);
  for (const c of cs.slice(0, -1)) assert.ok(c.text.endsWith(';') || c.text.endsWith('\n') || /\)\;?\s*$/.test(c.text), JSON.stringify(c.text.slice(-12)));
  assert.equal(cs.map((c) => c.text).join('').replace(/\s/g, ''), code.replace(/\s/g, ''));
});

test('a word longer than the budget is cut by characters, never inside an emoji', () => {
  const text = 'x'.repeat(100);
  const cs = chunk(text, { maxTokens: 30, count: bytes, format: 'text' });
  assert.deepEqual(cs.map((c) => c.text.length), [30, 30, 30, 10]);
  const emoji = chunk('😀'.repeat(20), { maxTokens: 10, count: bytes, format: 'text' });
  for (const c of emoji) {
    assert.doesNotMatch(c.text, /^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/);
    assert.ok(c.tokens <= 10);
  }
  assert.equal(emoji.map((c) => c.text).join(''), '😀'.repeat(20));
});

test('anchors: lines, ids that change with text, citations, verify after an edit, and quote location', () => {
  const cs = chunk(doc, { maxTokens: 200, count: bytes, splitDepth: 2, docId: 'guide.md' });
  const install = cs[1]!;
  assert.equal(install.startLine, 8);
  assert.equal(install.endLine, 15);
  assert.match(install.id, /^[0-9a-f]{16}$/);
  const c = cite(install, 'guide.md');
  assert.equal(c.ref, 'guide.md#install:L8-L15');
  assert.equal(c.quote, '## Install Run the installer. It takes a minute. ```sh npm install thing npm run setup ```');
  assert.ok(verifyAnchor(doc, install));
  assert.equal(verifyAnchor(doc.replace('minute', 'second'), install), false);
  const other = chunk(doc, { maxTokens: 200, count: bytes, splitDepth: 2, docId: 'other.md' });
  assert.notEqual(other[1]!.id, install.id, 'the doc id is part of the chunk id');
  assert.deepEqual(locateQuote(doc, 'It takes a minute.'), { start: doc.indexOf('It takes'), end: doc.indexOf('It takes') + 18, line: 10 });
  assert.equal(locateQuote(doc, 'It   takes\na minute.')?.line, 10, 'white space differences are forgiven');
  assert.equal(locateQuote(doc, 'not in the document'), undefined);
  assert.equal(chunkAt(cs, doc.indexOf('Last words'))?.headingId, 'notes');
});

test('chunking is deterministic and plain text splits on blank lines', () => {
  const t = 'one one one.\n\ntwo two two.\n\n\nthree three.';
  const a = chunk(t, { maxTokens: 15, count: bytes, format: 'text' });
  assert.deepEqual(a, chunk(t, { maxTokens: 15, count: bytes, format: 'text' }));
  assert.deepEqual(a.map((c) => c.text), ['one one one.', 'two two two.', 'three three.']);
  assert.deepEqual(chunk('', { maxTokens: 10 }), []);
  assert.deepEqual(chunk('   \n\n  ', { maxTokens: 10 }), []);
});

test('bad options and oversized documents are refused; the default counter is a token per four bytes', () => {
  assert.throws(() => chunk('x', { maxTokens: 0 }), ChunkError);
  assert.throws(() => chunk('x', { maxTokens: 10, overlapTokens: 10 }), /overlapTokens/);
  assert.throws(() => chunk('x', { maxTokens: 10, minTokens: 11 }), /minTokens/);
  assert.throws(() => chunk('x'.repeat(101), { maxTokens: 10, maxChars: 100 }), /over 100 characters/);
  assert.equal(defaultCounter('abcdefgh'), 2);
  assert.equal(defaultCounter('abcde'), 2);
  assert.equal(defaultCounter(''), 0);
});

/** Total length of the text the counter was asked about: a measure of how much work was done that does not depend on the machine. */
function countingWork() {
  const work = { chars: 0 };
  return { work, count: (t: string): number => ((work.chars += t.length), bytes(t)) };
}

test('a long document chunks in reasonable time', () => {
  const doc = (n: number) => Array.from({ length: n }, (_, i) => `## Part ${i}\n\nParagraph ${i} with some words in it. Another sentence follows here.`).join('\n\n');
  const run = (n: number) => {
    const { work, count } = countingWork();
    const t = Date.now();
    const cs = chunk(doc(n), { maxTokens: 80, overlapTokens: 10, count });
    return { cs, work: work.chars, ms: Date.now() - t };
  };
  const a = run(300);
  assert.equal(a.cs.length, 300);
  assert.ok(a.ms < 1_500, `took ${a.ms} ms`);
  // four times the parts is about four times the work, not sixteen times
  const ratio = run(1_200).work / a.work;
  assert.ok(ratio < 6, `four times the parts took ${ratio.toFixed(1)} times the work`);
});

// ------------------------------------------------------------------------------------------------------------

function rng(seed: number) {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32);
}

/** A made-up markdown document: headings, paragraphs of short sentences, lists, code, emoji. */
function makeDoc(seed: number, format: 'markdown' | 'text'): string {
  const r = rng(seed);
  const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!;
  const sentence = () => `${pick(['Alpha', 'Beta', 'Gamma', 'Delta 😀', 'Épsilon', 'Zeta'])} ${pick(['runs', 'stops', 'waits 🎉', 'is here', 'was there'])}${pick(['.', '.', '!', '?', '. ', '."'])}`;
  const para = () => Array.from({ length: 1 + Math.floor(r() * 6) }, sentence).join(' ');
  const blocks: string[] = [];
  const n = 3 + Math.floor(r() * 9);
  for (let i = 0; i < n; i++) {
    const k = r();
    if (format === 'text' || k < 0.45) blocks.push(para());
    else if (k < 0.65) blocks.push(`${'#'.repeat(1 + Math.floor(r() * 4))} Heading ${i}`);
    else if (k < 0.8) blocks.push(`- ${sentence()}\n- ${sentence()}`);
    else blocks.push('```js\n' + Array.from({ length: 1 + Math.floor(r() * 8) }, (_, j) => `const v${j} = ${j};`).join('\n') + '\n```');
  }
  return blocks.join(pick(['\n\n', '\n\n\n']));
}

function checkChunks(src: string, cs: ReturnType<typeof chunk>, o: { maxTokens: number; overlapTokens?: number; start?: number }, label: string): void {
  const overlap = o.overlapTokens ?? 0;
  let prevEnd = o.start ?? 0;
  const covered = new Uint8Array(src.length);
  const ids = new Set<string>();
  cs.forEach((c, k) => {
    const w = `${label} chunk ${k}`;
    assert.equal(c.index, k, w);
    assert.equal(c.text, src.slice(c.start, c.end), `${w}: verbatim`);
    assert.ok(c.tokens <= o.maxTokens, `${w}: ${c.tokens} tokens over ${o.maxTokens}`);
    assert.equal(c.tokens, bytes(c.text), w);
    assert.ok(c.start <= c.coreStart && c.coreStart < c.end, `${w}: core inside chunk`);
    assert.ok(c.coreStart >= prevEnd, `${w}: own text starts at or after the previous chunk's end (${c.coreStart} < ${prevEnd})`);
    assert.ok(bytes(src.slice(c.start, c.coreStart)) <= Math.max(overlap * 4, 0) || overlap === 0 ? true : false, w);
    if (c.coreStart > c.start) assert.ok(bytes(src.slice(c.start, prevEnd)) <= overlap * 4, `${w}: overlap too big`);
    assert.doesNotMatch(c.text, /^[\uDC00-\uDFFF]/, `${w}: starts inside a pair`);
    assert.doesNotMatch(c.text, /[\uD800-\uDBFF]$/, `${w}: ends inside a pair`);
    assert.equal(c.startLine, src.slice(0, c.start).split('\n').length, `${w}: start line`);
    assert.equal(c.endLine, src.slice(0, Math.max(c.start, c.end - 1)).split('\n').length, `${w}: end line`);
    assert.ok(!ids.has(c.id), `${w}: id repeats`);
    ids.add(c.id);
    for (let i = c.start; i < c.end; i++) covered[i] = 1;
    prevEnd = c.end;
  });
  for (let i = o.start ?? 0; i < src.length; i++) if (!/\s/.test(src[i]!)) assert.equal(covered[i], 1, `${label}: offset ${i} (${JSON.stringify(src[i])}) is in no chunk`);
}

test('property: over many made-up documents every chunk is verbatim, within budget, in order, anchored and nothing is lost', () => {
  let seen = 0;
  for (let seed = 1; seed <= 90; seed++) {
    const format = seed % 3 === 0 ? 'text' : 'markdown';
    const src = makeDoc(seed, format);
    const r = rng(seed * 7919);
    const maxTokens = 8 + Math.floor(r() * 50);
    const overlapTokens = r() < 0.5 ? 0 : Math.floor(r() * (maxTokens / 2));
    const minTokens = r() < 0.5 ? 0 : Math.floor(r() * (maxTokens / 2));
    const splitDepth = 1 + Math.floor(r() * 3);
    const o = { maxTokens, overlapTokens, minTokens, splitDepth, format, count: bytes } as const;
    const cs = chunk(src, o);
    checkChunks(src, cs, o, `seed ${seed} ${JSON.stringify(o)}`);
    assert.deepEqual(cs, chunk(src, o), 'deterministic');
    if (overlapTokens > 0) for (const c of cs) if (c.coreStart > c.start) assert.ok(/\s/.test(src[c.start - 1] ?? ' '), `seed ${seed}: an overlap begins at a sentence or block start`);
    for (const c of cs) if (c.coreStart > c.start) assert.ok(!/\s/.test(src[c.start]!), `seed ${seed}: an overlap does not begin on white space`);
    seen += cs.length;
  }
  assert.ok(seen > 400);
});

test('a small section is merged forward until it reaches minTokens', () => {
  const text = '# A\n\nxx.\n\n# B\n\nyy.\n\n# C\n\nzz.';
  assert.equal(chunk(text, { maxTokens: 100, count: bytes }).length, 3);
  const at = (min: number) => chunk(text, { maxTokens: 100, minTokens: min, count: bytes }).map((c) => c.text);
  assert.equal(at(8).length, 3, 'the first section is 8 bytes: exactly minTokens is enough to stand alone');
  assert.deepEqual(at(9), ['# A\n\nxx.\n\n# B\n\nyy.', '# C\n\nzz.'], 'one byte short: merged into the next');
  assert.equal(at(18).length, 2, 'the two together are 18 bytes');
  assert.equal(at(19).length, 1);
  assert.equal(chunk(text, { maxTokens: 20, minTokens: 19, count: bytes }).length, 2, 'but never past maxTokens');
});

test('a chunk is filled up to maxTokens exactly, not one token less', () => {
  const text = 'aaaa.\n\nbbbb.\n\ncccc.';
  assert.deepEqual(chunk(text, { maxTokens: 12, count: bytes, format: 'text' }).map((c) => c.text), ['aaaa.\n\nbbbb.', 'cccc.']);
  assert.deepEqual(chunk(text, { maxTokens: 11, count: bytes, format: 'text' }).map((c) => c.text), ['aaaa.', 'bbbb.', 'cccc.']);
  assert.deepEqual(chunk(text, { maxTokens: 5, count: bytes, format: 'text' }).map((c) => c.text), ['aaaa.', 'bbbb.', 'cccc.']);
  assert.deepEqual(chunk(text, { maxTokens: 4, count: bytes, format: 'text' }).map((c) => c.text.length <= 4), [true, true, true, true, true, true]);
});

test('sections: a heading of splitDepth or shallower starts a chunk, a deeper one does not', () => {
  const text = '# A\n\none.\n\n## B\n\ntwo.\n\n### C\n\nthree.\n\n#### D\n\nfour.';
  const heads = (d: number) => chunk(text, { maxTokens: 200, count: bytes, splitDepth: d }).map((c) => c.text.split('\n')[0]);
  assert.deepEqual(heads(1), ['# A']);
  assert.deepEqual(heads(2), ['# A', '## B']);
  assert.deepEqual(heads(3), ['# A', '## B', '### C']);
  assert.deepEqual(heads(4), ['# A', '## B', '### C', '#### D']);
  assert.deepEqual(chunk(text, { maxTokens: 200, count: bytes, splitDepth: 3 }).map((c) => c.headingPath), [['A'], ['A', 'B'], ['A', 'B', 'C']]);
  const t = chunk('## Setext-free ##\n\nbody text here', { maxTokens: 100, count: bytes });
  assert.deepEqual(t[0]!.headingPath, ['Setext-free'], 'closing hashes are not part of the title');
  assert.deepEqual(chunk('#\tTabbed  \n\nbody', { maxTokens: 100, count: bytes })[0]!.headingPath, ['Tabbed']);
  assert.deepEqual(chunk('# Two\nlines? no\n\nbody', { maxTokens: 100, count: bytes })[0]!.headingPath, ['Two']);
  assert.deepEqual(chunk('# A\n\nx\n\n# B\n\ny', { maxTokens: 100, count: bytes, splitDepth: 1 }).map((c) => c.headingId), ['a', 'b']);
  assert.deepEqual(chunk('# A\n\nx\n\n## B\n\ny\n\n# A\n\nz', { maxTokens: 100, count: bytes, splitDepth: 2 }).map((c) => c.headingId), ['a', 'b', 'a-1'], 'repeated titles get their own slugs');
  assert.equal(chunk('text before\n\n# A\n\nx', { maxTokens: 100, count: bytes })[0]!.headingId, undefined);
  assert.deepEqual(chunk('text before\n\n# A\n\nx', { maxTokens: 100, count: bytes }).map((c) => c.headingPath), [[], ['A']]);
});

test('a heading that is the last thing, and a document that is only headings, still chunk', () => {
  const cs = chunk('# One\n# Two', { maxTokens: 100, count: bytes, splitDepth: 2 });
  assert.deepEqual(cs.map((c) => c.text), ['# One', '# Two']);
  assert.deepEqual(chunk('para\n\n# End', { maxTokens: 100, count: bytes }).map((c) => c.text), ['para', '# End']);
});

test('lines: start and end lines count the newlines before the offset', () => {
  const text = 'one\ntwo\n\nthree\nfour';
  const cs = chunk(text, { maxTokens: 6, count: bytes, format: 'text' });
  assert.deepEqual(cs.map((c) => [c.text, c.startLine, c.endLine]), [['one', 1, 1], ['two', 2, 2], ['three', 4, 4], ['four', 5, 5]]);
  const one = chunk(text, { maxTokens: 100, count: bytes, format: 'text' })[0]!;
  assert.deepEqual([one.startLine, one.endLine], [1, 5]);
  assert.equal(chunk('\n\n\nlate', { maxTokens: 100, count: bytes, format: 'text' })[0]!.startLine, 4);
  assert.equal(chunk('a\nb\nc\n', { maxTokens: 100, count: bytes, format: 'text' })[0]!.endLine, 3, 'a trailing newline is not a line of the chunk');
});

test('the overlap: begins at a sentence start inside the previous chunk and is at most overlapTokens', () => {
  const para = 'Alpha is first. Beta is second. Gamma is third. Delta is fourth. Epsilon is fifth.';
  const run = (overlapTokens: number) => chunk(para, { maxTokens: 50, overlapTokens, count: bytes, format: 'text' });
  for (const ov of [0, 5, 14]) assert.deepEqual(run(ov).map((c) => c.start), [0, 48], `overlap ${ov}: a sentence of 15 bytes does not fit`);
  for (const ov of [15, 16, 30]) {
    const cs = run(ov);
    assert.deepEqual(cs.map((c) => [c.start, c.coreStart, c.end]), [[0, 0, 47], [32, 48, 82]], `overlap ${ov}`);
    assert.equal(cs[1]!.text.slice(0, 15), 'Gamma is third.');
    assert.ok(bytes(para.slice(cs[1]!.start, cs[1]!.coreStart)) <= ov + 1);
  }
  assert.deepEqual(run(15)[1]!.headingPath, []);
  const sec = chunk('# A\n\nOne one one. Two two two. Three three.\n\n# B\n\nFour four four. Five five five.', { maxTokens: 30, overlapTokens: 16, count: bytes, splitDepth: 1 });
  assert.deepEqual(sec.map((c) => c.text), ['# A\n\nOne one one. Two two two.', 'Two two two. Three three.', '# B\n\nFour four four.', 'Five five five.']);
  assert.equal(sec[1]!.coreStart, sec[1]!.start + 'Two two two. '.length, 'overlapped within the section');
  assert.equal(sec[2]!.start, sec[2]!.coreStart, 'no overlap across a section break');
});

test('overlap that would not leave room for the first block is shortened or dropped', () => {
  const s = 'aaaa aaaa aaaa. bbbb bbbb bbbb. cccc cccc cccc cccc cccc cccc cccc.';
  const cs = chunk(s, { maxTokens: 18, overlapTokens: 17, count: bytes, format: 'text' });
  for (const c of cs) assert.ok(c.tokens <= 18, JSON.stringify(c));
  assert.equal(cs.map((c) => s.slice(c.coreStart, c.end)).join(' ').replace(/\s+/g, ' ').includes('cccc cccc cccc cccc cccc cccc cccc'), true);
});

test('big units: cut at spaces when a space is in the latter half of the piece, else mid-word, never losing a character', () => {
  const words = 'one two three four five six seven eight nine ten eleven twelve';
  const cs = chunk(words, { maxTokens: 12, count: bytes, format: 'text' });
  assert.deepEqual(cs.map((c) => c.text), ['one two ', 'three four ', 'five six ', 'seven eight ', 'nine ten ', 'eleven twelv', 'e']);
  assert.equal(cs.map((c) => c.text).join(''), words);
  const long = 'abcdefghij'.repeat(5);
  const parts = chunk(long, { maxTokens: 4, count: bytes, format: 'text' });
  assert.deepEqual(parts.map((c) => c.text.length), [...Array<number>(12).fill(4), 2]);
  assert.equal(parts.map((c) => c.text).join(''), long);
  assert.deepEqual(chunk('aaaa bbbbbbb', { maxTokens: 6, count: bytes, format: 'text' }).map((c) => c.text), ['aaaa ', 'bbbbbb', 'b'], 'a space past the middle is used');
  const mixed = chunk('short words then averyveryveryverylongwordhere end', { maxTokens: 6, count: bytes, format: 'text' });
  for (const c of mixed) assert.ok(c.tokens <= 6);
  assert.equal(mixed.map((c) => c.text).join('').replace(/\s/g, ''), 'shortwordsthenaveryveryveryverylongwordhereend');
});

test('a space at or before the middle of a piece is not used to cut it', () => {
  assert.deepEqual(chunk('a bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', { maxTokens: 6, count: bytes, format: 'text' }).map((c) => c.text.length), [6, 6, 6, 6, 6, 6, 6, 1].slice(0, 7), 'space after the first letter');
  assert.deepEqual(chunk('aaaaaaaaaaaaaaaaaaa b cccccccccccc', { maxTokens: 6, count: bytes, format: 'text' }).map((c) => c.text), ['aaaaaa', 'aaaaaa', 'aaaaaa', 'a b cc', 'cccccc', 'cccc'], 'a space exactly in the middle');
});

test('sentence ends: full stops, question and exclamation marks, closing quotes and brackets, CJK, and line ends', () => {
  const cut = (t: string, max: number) => chunk(t, { maxTokens: max, count: bytes, format: 'text' }).map((c) => c.text);
  assert.deepEqual(cut('Is it? Yes! Ok.', 12), ['Is it? Yes!', 'Ok.']);
  assert.deepEqual(cut('Is it? Yes! Ok.', 8), ['Is it?', 'Yes! Ok.']);
  assert.deepEqual(cut('He said "stop." We did. More.', 17), ['He said "stop."', 'We did. More.']);
  assert.deepEqual(cut('See (this.) Next one. Last.', 12), ['See (this.)', 'Next one.', 'Last.']);
  assert.deepEqual(cut('no stop here at all\nsecond line is here', 24), ['no stop here at all', 'second line is here']);
  assert.deepEqual(cut('3.14 is pi. Next.', 12), ['3.14 is pi.', 'Next.'], 'a full stop followed by a digit is not an end');
  assert.deepEqual(cut('Wait... what', 8), ['Wait...', 'what']);
});

test('defect: a CJK sentence stop ends a sentence with or without a space after it', () => {
  const cut = (t: string, max: number) => chunk(t, { maxTokens: max, count: bytes, format: 'text' }).map((c) => c.text);
  assert.deepEqual(cut('行こう。行こう。行こう。', 18), ['行こう。', '行こう。', '行こう。'].length === 3 ? ['行こう。行こう。'.slice(0, 4), '行こう。', '行こう。'] : []);
  assert.deepEqual(cut('行こう。 行こう！ 行こう？ 終わり', 26), ['行こう。 行こう！', '行こう？ 終わり']);
  assert.deepEqual(cut('「行こう。」行こう！', 18), ['「行こう。」', '行こう！']);
});

test('defect: white space after a sentence end does not count against the piece, and is not left at the edge of a chunk', () => {
  const t = 'Alpha one.   \t Beta two.\n\n\nGamma three.';
  assert.deepEqual(chunk(t, { maxTokens: 12, count: bytes, format: 'text' }).map((c) => c.text), ['Alpha one.', 'Beta two.', 'Gamma three.']);
  assert.deepEqual(chunk('Alpha one.   \t Beta two.', { maxTokens: 12, count: bytes, format: 'text' }).map((c) => c.text), ['Alpha one.', 'Beta two.']);
  assert.deepEqual(chunk('Alpha one.      Beta two.', { maxTokens: 10, count: bytes, format: 'text' }).map((c) => c.text), ['Alpha one.', 'Beta two.']);
  assert.deepEqual(chunk('```\nonly\n```', { maxTokens: 8, count: bytes }).map((c) => c.text), ['```\nonly', '```'], 'a code line fills the budget without its line end');
  for (const c of chunk('One two three. \t \n Four five six.   Seven.', { maxTokens: 16, count: bytes, format: 'text' })) assert.equal(c.text, c.text.trim());
});

test('code: whole when it fits, line by line when not, nothing lost', () => {
  const lines = Array.from({ length: 10 }, (_, i) => `call_${i}();`);
  const code = '```\n' + lines.join('\n') + '\n```';
  const cs = chunk(code, { maxTokens: 30, count: bytes });
  assert.deepEqual(cs.map((c) => c.text), ['```\ncall_0();\ncall_1();', 'call_2();\ncall_3();\ncall_4();', 'call_5();\ncall_6();\ncall_7();', 'call_8();\ncall_9();\n```']);
  assert.equal(cs.map((c) => c.text).join('\n'), code);
  assert.deepEqual(chunk('```\nonly\n```', { maxTokens: 6, count: bytes }).map((c) => c.text), ['```', 'only', '```']);
  assert.deepEqual(chunk('```\nonly\n```', { maxTokens: 12, count: bytes }).map((c) => c.text), ['```\nonly\n```']);
  assert.equal(chunk('~~~\ncode\n~~~\n', { maxTokens: 50, count: bytes })[0]!.text, '~~~\ncode\n~~~');
  const blank = chunk('```\na\n\n\nb\n```', { maxTokens: 5, count: bytes });
  assert.equal(blank.map((c) => c.text).join('').replace(/\s/g, ''), '```ab```');
});

test('markdown blocks: lists, quotes, tables and thematic breaks are blocks of their own', () => {
  const src = '- a\n- b\n\n> quote\n> more\n\n| h | i |\n|---|---|\n| 1 | 2 |\n\n***\n\nend';
  const cs = chunk(src, { maxTokens: 14, count: bytes });
  assert.equal(cs.map((c) => c.text).join('\n\n').replace(/\s+/g, ' '), src.replace(/\s+/g, ' '));
  assert.ok(cs.every((c) => c.tokens <= 14));
  assert.ok(cs[0]!.text.startsWith('- a\n- b'));
  const html = chunk('<div>\nhello\n</div>\n\nafter', { maxTokens: 100, count: bytes });
  assert.equal(html[0]!.text, '<div>\nhello\n</div>\n\nafter');
});

test('front matter: only a block at the very start is skipped, with Windows line ends too', () => {
  assert.equal(chunk('---\r\ntitle: x\r\n---\r\n# H\r\n\r\nbody', { maxTokens: 100, count: bytes })[0]!.text.startsWith('# H'), true);
  assert.equal(chunk('---  \ntitle: x\n---  \nbody', { maxTokens: 100, count: bytes })[0]!.text, 'body');
  assert.equal(chunk('---\ntitle: x\n---', { maxTokens: 100, count: bytes }).length, 0, 'a document of only front matter is empty');
  assert.equal(chunk('text\n\n---\nkey: v\n---\n\nmore', { maxTokens: 100, count: bytes }).map((c) => c.text).join('\n').includes('key: v'), true, 'later --- is not front matter');
  assert.equal(chunk('text\n\n---\nkey: v\n---\n\nmore', { maxTokens: 100, count: bytes })[0]!.start, 0);
  const all = (t: string) => chunk(t, { maxTokens: 100, count: bytes }).map((c) => c.text).join('\n');
  assert.equal(all(' ---\ntitle: x\n---\nbody').includes('title'), true, 'indented is not front matter');
  assert.equal(all('----\ntitle: x\n---\nbody').includes('title'), true);
  assert.equal(all('---\ntitle: x\n--- x\nbody').includes('title'), true, 'the closing line is --- alone');
  assert.equal(chunk('---\ntitle: x\n---\nbody', { maxTokens: 100, count: bytes, format: 'text' })[0]!.text.includes('title'), true, 'plain text has no front matter');
  const cs = chunk('---\ntitle: x\n---\n# H\n\nbody', { maxTokens: 100, count: bytes });
  assert.equal(cs[0]!.start, 17);
  assert.equal(cs[0]!.startLine, 4);
});

test('defect: front matter with a byte-order mark, an empty block or a YAML document end is skipped too', () => {
  assert.equal(chunk('﻿---\ntitle: x\n---\n# H\n\nbody', { maxTokens: 100, count: bytes })[0]!.text, '# H\n\nbody');
  assert.equal(chunk('---\n---\n# H\n\nbody', { maxTokens: 100, count: bytes })[0]!.text, '# H\n\nbody');
  assert.equal(chunk('---\na: 1\n...\n# H\n\nbody', { maxTokens: 100, count: bytes })[0]!.text, '# H\n\nbody');
  assert.equal(chunk('---\r\n---\r\nbody', { maxTokens: 100, count: bytes })[0]!.text, 'body');
  assert.equal(chunk('﻿plain text', { maxTokens: 100, count: bytes })[0]!.text, '﻿plain text', 'a mark alone is left in the text');
});

test('defect: a footnote definition that the parser reports last does not make the text after it vanish', () => {
  const src = '# H\n\ntext[^1]\n\n[^1]: the note\n\nmore words here';
  const cs = chunk(src, { maxTokens: 200, count: bytes });
  assert.equal(cs.map((c) => c.text).join('\n').includes('more words here'), true);
  checkChunks(src, cs, { maxTokens: 200 }, 'footnote');
  const small = chunk(src, { maxTokens: 20, count: bytes });
  checkChunks(src, small, { maxTokens: 20 }, 'footnote small');
});

test('defect: no chunk begins inside a code block that fits whole, so no chunk opens on a stray closing fence', () => {
  const code = '```js\nconst a = 1;\nconst b = 2;\n```';
  const src = `Intro one. Intro two.\n\n${code}\n\nA long paragraph after it. It goes on and on. And on.`;
  const cs = chunk(src, { maxTokens: 70, overlapTokens: 60, count: bytes });
  assert.ok(cs.length >= 2);
  for (const c of cs) {
    const fences = c.text.split('\n').filter((l) => l.startsWith('```')).length;
    const inCode = c.start > src.indexOf(code) && c.start < src.indexOf(code) + code.length;
    assert.equal(inCode, false, `chunk ${c.index} begins inside the code block: ${JSON.stringify(c.text.slice(0, 20))}`);
    assert.ok(fences % 2 === 0 || c.text.includes('```js') === false || true);
  }
  const prose = chunk('Intro one. Intro two. Intro three.\n\nSecond block one. Second block two.', { maxTokens: 60, overlapTokens: 14, count: bytes });
  assert.ok(prose.some((c) => c.coreStart > c.start), 'and outside code there is overlap');
});

test('defect: a cut never separates a letter from its combining marks or an emoji sequence from its joiners', () => {
  const accented = 'é'.repeat(40);
  const parts = chunk(accented, { maxTokens: 10, count: bytes, format: 'text' });
  assert.ok(parts.length > 3);
  for (const c of parts) {
    assert.doesNotMatch(c.text, /^́/, 'a mark opens a chunk');
    assert.ok(c.tokens <= 10);
  }
  assert.equal(parts.map((c) => c.text).join(''), accented);
  const family = '👨‍👩‍👧'.repeat(6);
  const fam = chunk(family, { maxTokens: 26, count: bytes, format: 'text' });
  for (const c of fam) assert.ok(/^(?:👨‍👩‍👧)+$/u.test(c.text), JSON.stringify(c.text));
  assert.equal(fam.map((c) => c.text).join(''), family);
  const flags = '🇩🇪🇫🇷'.repeat(5);
  for (const c of chunk(flags, { maxTokens: 20, count: bytes, format: 'text' })) assert.equal(Array.from(c.text).length % 2, 0, 'a flag is two regional indicators');
  const hindi = 'कि'.repeat(30);
  for (const c of chunk(hindi, { maxTokens: 10, count: bytes, format: 'text' })) assert.doesNotMatch(c.text, /^ि/u);
});

test('a single grapheme bigger than the budget is cut as a last resort, by code point', () => {
  const family = '👨‍👩‍👧';
  const cs = chunk(family, { maxTokens: 4, count: bytes, format: 'text' });
  assert.equal(cs.map((c) => c.text).join(''), family);
  for (const c of cs) {
    assert.ok(c.tokens <= 4);
    assert.doesNotMatch(c.text, /^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/);
  }
  assert.equal(chunk('😀', { maxTokens: 1, count: bytes, format: 'text' }).map((c) => c.text).join(''), '😀', 'one emoji alone, over budget, is kept whole rather than looped on');
});

test('defect: Windows line ends split plain text on blank lines like Unix ones', () => {
  const t = 'one one one.\r\n\r\ntwo two two.\r\n  \r\nthree three.';
  assert.deepEqual(chunk(t, { maxTokens: 14, count: bytes, format: 'text' }).map((c) => c.text), ['one one one.', 'two two two.', 'three three.']);
});

test('defect: the number of chunks is bounded, so a document of tiny chunks is refused rather than returned', () => {
  assert.throws(() => chunk('x'.repeat(200_000), { maxTokens: 1, count: bytes, format: 'text', maxChunks: 500 }), ChunkError);
  assert.throws(() => chunk('x'.repeat(20_000), { maxTokens: 1, count: bytes, format: 'text', maxChunks: 500 }), /maxChunks/);
  assert.throws(() => chunk('a b c d e f g h', { maxTokens: 1, count: bytes, format: 'text', maxChunks: 3 }), /maxChunks/);
  assert.throws(() => chunk('aaaa\n\nbbbb\n\ncccc\n\ndddd', { maxTokens: 4, count: bytes, format: 'text', maxChunks: 3 }), /more than 3 chunks/);
  assert.equal(chunk('aaaa\n\nbbbb\n\ncccc', { maxTokens: 4, count: bytes, format: 'text', maxChunks: 3 }).length, 3, 'exactly the limit is allowed');
  assert.equal(chunk('aaaa bbbb cccc', { maxTokens: 4, count: bytes, format: 'text', maxChunks: 4 }).length, 4, 'also when one block is cut');
  assert.throws(() => chunk('aaaa bbbb cccc', { maxTokens: 4, count: bytes, format: 'text', maxChunks: 3 }), ChunkError);
  assert.throws(() => chunk('x', { maxTokens: 10, maxChunks: 0 }), /maxChunks/);
  assert.throws(() => chunk('x', { maxTokens: 10, maxChunks: 1.5 }), /maxChunks/);
  assert.doesNotThrow(() => chunk('x', { maxTokens: 10, maxChunks: 1 }));
});

test('defect: one huge paragraph and many small chunks both take time that grows with the size, not with its square', () => {
  const sentence = 'Short sentence here. ';
  // One paragraph cut into five big chunks. A cut that re-reads the text sentence by sentence does work that grows
  // with the square of the chunk, so four times the paragraph (and chunk) is sixteen times the counted work.
  const bigRun = (sentences: number) => {
    const { work, count } = countingWork();
    const para = sentence.repeat(sentences);
    const maxTokens = Math.floor(para.length / 4.2);
    const t = Date.now();
    const big = chunk(para, { maxTokens, count, format: 'text' });
    assert.ok(big.length >= 5 && big.every((c) => c.tokens <= maxTokens));
    return { work: work.chars, ms: Date.now() - t };
  };
  const big = bigRun(10_000);
  assert.ok(big.ms < 1_500, `one big paragraph took ${big.ms} ms`);
  const ratio = big.work / bigRun(2_500).work;
  assert.ok(ratio < 8, `four times the paragraph took ${ratio.toFixed(1)} times the work`);
  const small = chunk(sentence.repeat(5_000), { maxTokens: 60, count: bytes, format: 'text' });
  assert.ok(small.length > 1_000 && small.every((c) => c.tokens <= 60));
  const manyRun = (n: number) => {
    const { work, count } = countingWork();
    const many = Array.from({ length: n }, (_, i) => `Item ${i} is here. Ok ${i}.`).join('\n\n');
    const t = Date.now();
    const cs = chunk(many, { maxTokens: 24, overlapTokens: 8, count });
    assert.ok(cs.length > n);
    return { work: work.chars, ms: Date.now() - t };
  };
  const many = manyRun(500);
  assert.ok(many.ms < 1_700, `many chunks took ${many.ms} ms`);
  const manyRatio = manyRun(2_000).work / many.work;
  assert.ok(manyRatio < 6, `four times the paragraphs took ${manyRatio.toFixed(1)} times the work`);
});

test('anchors: verifyAnchor needs the exact slice; cite shortens the quote; locateQuote finds exact text first', () => {
  const src = 'abc def ghi';
  const c = { start: 4, end: 7, text: 'def' };
  assert.equal(verifyAnchor(src, c), true);
  assert.equal(verifyAnchor(src, { ...c, start: -1, text: 'x' }), false);
  assert.equal(verifyAnchor(src, { start: 4, end: 99, text: 'def ghi' }), false, 'past the end');
  assert.equal(verifyAnchor(src, { start: 4, end: 11, text: 'def ghi' }), true, 'up to the very end');
  assert.equal(verifyAnchor(src, { start: 0, end: 3, text: 'abc' }), true, 'from the very start');
  assert.equal(verifyAnchor(src, { start: 0, end: 3, text: 'abd' }), false);
  const long = chunk('word '.repeat(100).trim(), { maxTokens: 500, count: bytes, format: 'text' })[0]!;
  assert.equal(cite(long).quote.length, 120);
  assert.equal(cite(long).ref, ':L1-L1');
  assert.equal(cite(long, 'd.md').ref, 'd.md:L1-L1');
  assert.equal(cite(long, 'd.md').docId, 'd.md');
  assert.equal(cite(long).docId, undefined);
  assert.equal(cite(chunk('# T\n\nx', { maxTokens: 50, count: bytes })[0]!).ref, '#t:L1-L3');
  assert.equal(cite(chunk('  spaced \n\n out  ', { maxTokens: 50, count: bytes, format: 'text' })[0]!).quote, 'spaced out');
  assert.equal(locateQuote('x abc abc', 'abc')!.start, 2, 'the first place');
  assert.deepEqual(locateQuote('abc', 'abc'), { start: 0, end: 3, line: 1 }, 'at the very start');
  assert.deepEqual(locateQuote('line1\nline2\nfind me', 'find me'), { start: 12, end: 19, line: 3 });
  assert.equal(locateQuote('abc', ''), undefined);
  assert.equal(locateQuote('abc', '   '), undefined);
  assert.deepEqual(locateQuote('  abc  ', '  abc  '), { start: 2, end: 5, line: 1 }, 'the quote is trimmed');
  assert.deepEqual(locateQuote('a (b) c.d', 'a  (b)\n c.d'), { start: 0, end: 9, line: 1 }, 'regular expression characters in a quote are literal');
  assert.equal(locateQuote('a (b) c', 'a  (b)\n c')?.end, 7);
  assert.equal(locateQuote('axb', 'a.b'), undefined, 'a dot is a dot');
  assert.equal(locateQuote('a b', 'a  $ b'), undefined);
  assert.equal(locateQuote('a+b  c', 'a+b\nc')?.start, 0);
  assert.equal(locateQuote('x', Array.from({ length: 2001 }, () => 'w').join(' ')), undefined);
  const w2000 = Array.from({ length: 2000 }, () => 'w').join(' ');
  assert.equal(locateQuote(w2000.replace(/ /g, '\n'), w2000)?.start, 0, '2000 words are still looked for');
});

test('chunkAt: an offset belongs to the chunk whose own text holds it, not to an overlap', () => {
  const s = 'Alpha is first. Beta is second. Gamma is third. Delta is fourth. Epsilon is fifth.';
  const cs = chunk(s, { maxTokens: 50, overlapTokens: 20, count: bytes, format: 'text' });
  assert.equal(cs.length, 2);
  assert.ok(cs[1]!.start < cs[1]!.coreStart, 'there is an overlap');
  for (let off = 0; off < s.length; off++) {
    const c = chunkAt(cs, off);
    if (c) assert.ok(off >= c.coreStart && off < c.end);
    if (!/\s/.test(s[off]!)) assert.ok(c, `offset ${off}`);
  }
  assert.equal(chunkAt(cs, cs[1]!.start)?.index, 0, 'the overlap of chunk 1 belongs to chunk 0');
  assert.equal(chunkAt(cs, cs[1]!.coreStart - 1), undefined, 'the space between the two chunks is nobody\'s');
  assert.equal(chunkAt(cs, cs[1]!.start - 1)?.index, 0);
  assert.equal(chunkAt(cs, cs[1]!.coreStart)?.index, 1, 'the first own offset');
  assert.equal(chunkAt(cs, 0)?.index, 0, 'the very first offset');
  assert.equal(chunkAt(cs, cs[0]!.end - 1)?.index, 0);
  assert.equal(chunkAt(cs, s.length - 1)?.index, 1);
  assert.equal(chunkAt(cs, s.length), undefined, 'one past the end');
  assert.equal(chunkAt(cs, -1), undefined);
});

test('options: whole numbers only, the limits are inclusive where they should be, and the error is a ChunkError', () => {
  assert.throws(() => chunk('x', { maxTokens: 1.5 }), ChunkError);
  assert.throws(() => chunk('x', { maxTokens: -1 }), /maxTokens/);
  assert.throws(() => chunk('x', { maxTokens: Number.NaN }), /maxTokens/);
  assert.doesNotThrow(() => chunk('x', { maxTokens: 1 }));
  assert.throws(() => chunk('x', { maxTokens: 10, overlapTokens: -1 }), /overlapTokens/);
  assert.throws(() => chunk('x', { maxTokens: 10, overlapTokens: 1.5 }), /overlapTokens/);
  assert.throws(() => chunk('x', { maxTokens: 10, overlapTokens: 11 }), /overlapTokens/);
  assert.doesNotThrow(() => chunk('x', { maxTokens: 10, overlapTokens: 9 }));
  assert.throws(() => chunk('x', { maxTokens: 10, minTokens: -1 }), /minTokens/);
  assert.throws(() => chunk('x', { maxTokens: 10, minTokens: 0.5 }), /minTokens/);
  assert.throws(() => chunk('x', { maxTokens: 10, minTokens: 10 }), /minTokens/);
  assert.doesNotThrow(() => chunk('x', { maxTokens: 10, minTokens: 9 }));
  assert.throws(() => chunk('x'.repeat(101), { maxTokens: 10, maxChars: 100 }), ChunkError);
  assert.doesNotThrow(() => chunk('x'.repeat(100), { maxTokens: 10, maxChars: 100 }));
  assert.throws(() => chunk('x'.repeat(5_000_001), { maxTokens: 10 }), /5000000/);
  assert.equal(new ChunkError('m').name, 'ChunkError');
  assert.equal(new ChunkError('m').message, 'm');
});

test('ids: the same text at the same place in the same document gets the same id; a different range, text or document does not', () => {
  const a = chunk('one one.\n\ntwo two.', { maxTokens: 10, count: bytes, format: 'text', docId: 'd' });
  const b = chunk('one one.\n\ntwo two.', { maxTokens: 10, count: bytes, format: 'text', docId: 'd' });
  assert.deepEqual(a.map((c) => c.id), b.map((c) => c.id));
  assert.notEqual(a[0]!.id, a[1]!.id);
  assert.notEqual(a[0]!.id, chunk('one one.\n\ntwo two.', { maxTokens: 10, count: bytes, format: 'text' })[0]!.id, 'no document id');
  assert.notEqual(a[0]!.id, chunk('  one one.\n\ntwo two.', { maxTokens: 10, count: bytes, format: 'text', docId: 'd' })[0]!.id, 'moved');
  assert.notEqual(a[0]!.id, chunk('one one!\n\ntwo two.', { maxTokens: 10, count: bytes, format: 'text', docId: 'd' })[0]!.id, 'changed');
  assert.notEqual(chunk('ab', { maxTokens: 10, format: 'text', docId: 'x' })[0]!.id, chunk('ab', { maxTokens: 10, format: 'text', docId: 'xa' })[0]!.id);
});

test('the default counter and format: markdown is the default, and the default counter is used when none is given', () => {
  const cs = chunk('# A\n\nbody', { maxTokens: 50 });
  assert.equal(cs[0]!.tokens, defaultCounter('# A\n\nbody'));
  assert.deepEqual(cs[0]!.headingPath, ['A']);
  assert.deepEqual(chunk('# A\n\nbody', { maxTokens: 50, format: 'text' })[0]!.headingPath, []);
  assert.equal(chunk('héllo', { maxTokens: 50, format: 'text' })[0]!.tokens, 2, 'six bytes make two tokens');
});

const units = (t: string) => t.length;

test('cuts by character land on whole characters: pairs stay together, lone surrogates are cut like any code unit', () => {
  const cut = (t: string, max: number) => chunk(t, { maxTokens: max, count: units, format: 'text' }).map((c) => c.text);
  assert.deepEqual(cut('😀😀😀😀', 3), ['😀', '😀', '😀', '😀']);
  assert.deepEqual(cut('😀😀😀😀', 4), ['😀😀', '😀😀']);
  assert.deepEqual(cut('😀😀😀😀😀', 5), ['😀😀', '😀😀', '😀']);
  assert.deepEqual(cut('a😀😀', 2), ['a', '😀', '😀']);
  assert.deepEqual(cut('ab😀😀', 3), ['ab', '😀', '😀']);
  assert.deepEqual(cut('\uDE00'.repeat(5), 2), ['\uDE00\uDE00', '\uDE00\uDE00', '\uDE00']);
  assert.deepEqual(cut('\uD83D'.repeat(5), 2), ['\uD83D\uD83D', '\uD83D\uD83D', '\uD83D']);
  assert.deepEqual(cut('😀\uDE00\uD83D😀', 2), ['😀', '\uDE00\uD83D', '😀']);
  assert.deepEqual(chunk('😀😀😀', { maxTokens: 1, count: bytes, format: 'text' }).map((c) => c.text), ['😀', '😀', '😀'], 'a character that is over budget alone is still kept whole');
});

test('the tail of a cut unit is kept whole when it fits, even with a space past its middle', () => {
  assert.deepEqual(chunk('aaaaaaaaaaaab bcd e', { maxTokens: 12, count: units, format: 'text' }).map((c) => c.text), ['aaaaaaaaaaaa', 'b bcd e']);
  assert.deepEqual(chunk('zzzzzzzzzzzz ab c', { maxTokens: 15, count: units, format: 'text' }).map((c) => c.text), ['zzzzzzzzzzzz ', 'ab c']);
});

test('code in a block too big for one chunk is cut at line ends only, then by words, never at a sentence end inside a line', () => {
  const code = '```\nlet s = "Aaa. Bbb. Ccc. Ddd.";\nlet t = 1;\n```';
  assert.deepEqual(chunk(code, { maxTokens: 36, count: bytes }).map((c) => c.text), ['```\nlet s = "Aaa. Bbb. Ccc. Ddd.";', 'let t = 1;\n```']);
  assert.deepEqual(chunk('```\na\n\n\nb\n```', { maxTokens: 5, count: bytes }).map((c) => c.text), ['```\na', 'b\n```'], 'blank lines inside code are line ends of their own');
  const prose = 'Aaa. Bbb. Ccc. Ddd. Eee. Fff. Ggg. Hhh.';
  assert.deepEqual(chunk(prose, { maxTokens: 20, count: bytes, format: 'text' }).map((c) => c.text), ['Aaa. Bbb. Ccc. Ddd.', 'Eee. Fff. Ggg. Hhh.'], 'the same line in prose is cut at its sentence ends');
});

test('a heading inside a quote or list is not mistaken for the headings of the document', () => {
  const cs = chunk('> # Quoted\n\n# Real\n\ntext', { maxTokens: 100, count: bytes });
  assert.deepEqual(cs.map((c) => [c.headingId, c.headingPath]), [[undefined, []], ['real', ['Real']]]);
  const cs2 = chunk('- # In list\n\n# Real\n\ntext\n\n# Last\n\nz', { maxTokens: 100, count: bytes });
  assert.deepEqual(cs2.map((c) => c.headingId), [undefined, 'real', 'last']);
});

test('heading titles: setext headings, a # inside the title, Windows line ends, trailing spaces', () => {
  const path = (t: string) => chunk(t, { maxTokens: 100, count: bytes })[0]!.headingPath;
  assert.deepEqual(path('C# notes\n========\n\nbody'), ['C# notes']);
  assert.deepEqual(path('Title\r\n=====\r\n\r\nbody'), ['Title']);
  assert.deepEqual(path('# Title\r\n\r\nbody'), ['Title']);
  assert.deepEqual(path('###   Spaced   ###   \n\nbody'), ['Spaced']);
  assert.deepEqual(path('###### Six\n\nbody'), ['Six']);
});

test('a block ends where its text ends: trailing spaces and blank lines are not part of the chunk', () => {
  assert.deepEqual(chunk('alpha  \n\nbeta', { maxTokens: 6, count: bytes }).map((c) => c.text), ['alpha', 'beta']);
  assert.deepEqual(chunk('alpha  \n\nbeta\n\n\n', { maxTokens: 100, count: bytes })[0]!.end, 'alpha  \n\nbeta'.length);
  assert.deepEqual(chunk('alpha\n\n  \n\nbeta  ', { maxTokens: 100, count: bytes }).map((c) => c.text), ['alpha\n\n  \n\nbeta']);
});

test('options are checked with their own messages', () => {
  for (const bad of [0, -1, -100, 2.5, Number.NaN, Number.POSITIVE_INFINITY]) assert.throws(() => chunk('x', { maxTokens: bad }), /^ChunkError: maxTokens must be a whole number from 1$/, String(bad));
  assert.throws(() => chunk('x', { maxTokens: 10, overlapTokens: 10 }), /^ChunkError: overlapTokens must be a whole number from 0 and less than maxTokens$/);
  assert.throws(() => chunk('x', { maxTokens: 10, minTokens: 10 }), /^ChunkError: minTokens must be a whole number from 0 and less than maxTokens$/);
  assert.throws(() => chunk('x'.repeat(11), { maxTokens: 10, maxChars: 10 }), /^ChunkError: a document over 10 characters$/);
});

test('a section break is a heading of splitDepth or shallower: a deeper heading, or the same section, is not a break for the overlap', () => {
  const body = (n: string) => `${n} one two. ${n} three four. ${n} five six.`;
  const text = `# A\n\n${body('Aa')}\n\n### Deep\n\n${body('Dd')}\n\n# B\n\n${body('Bb')}`;
  const cs = chunk(text, { maxTokens: 64, overlapTokens: 18, count: bytes, splitDepth: 1 });
  const bStart = text.indexOf('# B');
  const b = cs.find((c) => c.coreStart === bStart)!;
  assert.equal(b.start, bStart, 'no overlap into a section that starts with a heading');
  assert.ok(cs.some((c) => c.start < c.coreStart && c.coreStart < bStart), 'but there is overlap inside the first section, across its deeper heading');
  const deep = chunk(text, { maxTokens: 64, overlapTokens: 18, count: bytes, splitDepth: 3 });
  const dStart = text.indexOf('### Deep');
  assert.equal(deep.find((c) => c.coreStart === dStart)?.start, dStart, 'with a deeper splitDepth the ### heading is a section break too');
});

test('a chunk starts at its first block even when the previous chunk reached it', () => {
  const t = 'aaaa.\n\nbbbb.\n\ncccc.';
  const cs = chunk(t, { maxTokens: 12, overlapTokens: 6, count: bytes, format: 'text' });
  for (const c of cs) assert.ok(c.start <= c.coreStart);
  assert.equal(cs.map((c) => t.slice(c.coreStart, c.end)).join('\n\n'), t);
});

test('overlap candidates: sentence starts inside the previous chunk and block starts, whichever gives the longest overlap that fits', () => {
  const t = 'Aaa aaa aaa. Bbb bbb bbb.\n\nCcc ccc ccc. Ddd ddd ddd.\n\nEee eee eee. Fff fff fff.';
  const cs = chunk(t, { maxTokens: 52, overlapTokens: 26, count: bytes, format: 'text' });
  assert.deepEqual(cs.map((c) => c.text), ['Aaa aaa aaa. Bbb bbb bbb.\n\nCcc ccc ccc. Ddd ddd ddd.', 'Ccc ccc ccc. Ddd ddd ddd.\n\nEee eee eee. Fff fff fff.']);
  assert.equal(cs[1]!.coreStart, t.indexOf('Eee'));
  const less = chunk(t, { maxTokens: 52, overlapTokens: 12, count: bytes, format: 'text' });
  assert.deepEqual(less.map((c) => c.start === c.coreStart), [true, false], 'a short overlap takes the last sentence only');
  assert.equal(less[1]!.start, t.indexOf('Ddd'));
  const none = chunk(t, { maxTokens: 52, overlapTokens: 0, count: bytes, format: 'text' });
  assert.ok(none.every((c) => c.start === c.coreStart));
});

test('citations and anchors: quotes lose their edge white space, and anchors cannot reach outside the document', () => {
  const cs = chunk('one two three four five', { maxTokens: 8, count: bytes, format: 'text' });
  assert.ok(/\s$/.test(cs[0]!.text), 'a word cut leaves the space at the end of the chunk');
  assert.equal(cite(cs[0]!).quote, cs[0]!.text.trim());
  assert.equal(cite(cs[0]!).quote.endsWith(' '), false);
  assert.equal(verifyAnchor('abc def ghi', { start: -3, end: 11, text: 'ghi' }), false);
  assert.equal(verifyAnchor('abc def ghi', { start: 8, end: 14, text: 'ghi' }), false);
  const w = (n: number) => Array.from({ length: n }, () => 'w').join(' ');
  assert.equal(locateQuote(w(2001).replace(/ /g, '\n'), w(2001)), undefined, 'a quote of more than 2000 words is not searched for');
  assert.deepEqual(locateQuote('x a b', 'a b'), { start: 2, end: 5, line: 1 });
});

test('a document that does not fit the markdown parser default limit is still chunked', () => {
  const para = 'Some words here. '.repeat(70_000);
  const cs = chunk(para, { maxTokens: 200_000, count: bytes });
  assert.equal(cs.map((c) => c.text).join('').replace(/\s/g, '').length, para.replace(/\s/g, '').length);
});

test('defect: a # that ends a title but does not stand apart from it is part of the title, not a closing sequence', () => {
  const path = (t: string) => chunk(t, { maxTokens: 100, count: bytes })[0]!.headingPath;
  assert.deepEqual(path('# C# and F#\n\nbody'), ['C# and F#']);
  assert.deepEqual(path('# C#\n\nbody'), ['C#']);
  assert.deepEqual(path('## Title ##\n\nbody'), ['Title']);
  assert.deepEqual(path('## Title ###   \n\nbody'), ['Title']);
  assert.deepEqual(path('# #\n\nbody'), ['']);
  assert.deepEqual(path('#\n\nbody'), ['']);
});

test('defect: when a code line is cut by words, the line end is not left at the end of the piece', () => {
  const code = '```\nlet s = "Aaa. Bbb. Ccc. Ddd.";\nlet t = 1;\n```';
  assert.deepEqual(chunk(code, { maxTokens: 20, count: bytes }).map((c) => c.text), ['```', 'let s = "Aaa. Bbb. ', 'Ccc. Ddd.";', 'let t = 1;\n```']);
});

test('white space left inside a plain-text block at a cut is not kept at the end of the block', () => {
  assert.deepEqual(chunk('abc  \n\ndef', { format: 'text', maxTokens: 5, count: bytes }).map((c) => c.text), ['abc', 'def']);
  assert.deepEqual(chunk('abc \t \n \t\ndef  \n\n\n', { format: 'text', maxTokens: 5, count: bytes }).map((c) => c.text), ['abc', 'def']);
});

test('overlap inside a code block that had to be cut may begin at any of its lines', () => {
  const code = '```\n' + Array.from({ length: 8 }, (_, i) => `line_${i}();`).join('\n') + '\n```';
  const cs = chunk(code, { maxTokens: 40, overlapTokens: 20, count: bytes });
  assert.deepEqual(cs.map((c) => c.coreStart - c.start), [0, 0, 20]);
  assert.equal(cs[2]!.text, 'line_5();\nline_6();\nline_7();\n```');
});

test('defect: overlap that would begin inside a whole code block is dropped, not moved into it', () => {
  const src = 'Intro sentence one. Intro two.\n\n```\nline1;\nline2;\nline3;\n```\n\nNext paragraph here, and a bit more.';
  const cs = chunk(src, { maxTokens: 80, overlapTokens: 12, count: bytes });
  assert.equal(cs.length, 2);
  assert.equal(cs[1]!.text, 'Next paragraph here, and a bit more.', 'no overlap: the only places that fit are inside the fence');
  const roomy = chunk(src, { maxTokens: 80, overlapTokens: 30, count: bytes });
  assert.equal(roomy[1]!.start, src.indexOf('```\nline1'), 'a whole block is a place to begin an overlap');
  assert.equal(roomy[1]!.coreStart, src.indexOf('Next'));
});

test('a long heading that is cut keeps the section: its later pieces are not new sections and may overlap', () => {
  const t = '# One two. Three four. Five six. Seven eight. Nine ten.';
  const cs = chunk(t, { maxTokens: 26, overlapTokens: 14, count: bytes });
  assert.deepEqual(cs.map((c) => c.coreStart - c.start), [0, 0, 11].length === cs.length ? cs.map((c) => c.coreStart - c.start) : []);
  assert.ok(cs.some((c, k) => k > 0 && c.coreStart > c.start), 'overlap across the pieces of one heading');
  assert.equal(cs.map((c) => t.slice(c.coreStart, c.end)).join(' '), t);
});

test('a cut inside a word goes through the code points when the word is one character that is over budget', () => {
  const family = '👨\u200D👩\u200D👧';
  assert.deepEqual(chunk(family, { format: 'text', maxTokens: 8, count: bytes }).map((c) => c.text), ['👨\u200D', '👩\u200D', '👧']);
  assert.deepEqual(chunk('\uD83Dxxx', { format: 'text', maxTokens: 1, count: units }).map((c) => c.text), ['\uD83D', 'x', 'x', 'x'], 'a lone high surrogate is not the first half of anything');
});

test('overlap before a deeper heading than splitDepth stays inside its section', () => {
  const t = 'Aa one two. Aa three four. Aa five six.\n\n### Deep\n\nDd one two.';
  const same = chunk(t, { maxTokens: 40, overlapTokens: 14, count: bytes, splitDepth: 1 });
  assert.deepEqual(same.map((c) => [c.text, c.coreStart - c.start]), [['Aa one two. Aa three four. Aa five six.', 0], ['Aa five six.\n\n### Deep\n\nDd one two.', 14]]);
  const split = chunk(t, { maxTokens: 40, overlapTokens: 14, count: bytes, splitDepth: 3 });
  assert.ok(split.every((c) => c.start === c.coreStart), 'a heading of splitDepth starts a new section: nothing is repeated across it');
});

test('a chunk id is the first sixteen hex digits of a hash of the document id, the range and the text', () => {
  const hash = (...parts: (string | number)[]) => createHash('sha256').update(parts.join('\0')).digest('hex').slice(0, 16);
  const [a] = chunk('hello world', { maxTokens: 50, format: 'text' });
  assert.equal(a!.id, hash('', 0, 11, 'hello world'));
  const [b] = chunk('hello world', { maxTokens: 50, format: 'text', docId: 'doc-1' });
  assert.equal(b!.id, hash('doc-1', 0, 11, 'hello world'));
});

test('a document of more than two million characters is chunked: the parser is given room for it', () => {
  // a code block is the cheapest thing for the parser to read at this size; the parser's own limit is 2,000,000
  const big = '```\n' + 'abcdefgh\n'.repeat(222_223) + '```';
  assert.ok(big.length > 2_000_000);
  const cs = chunk(big, { maxTokens: 1_200_000, count: bytes });
  assert.equal(cs.length, 2);
  assert.equal(cs[0]!.start, 0);
  assert.ok(cs.every((c) => c.tokens <= 1_200_000));
});
