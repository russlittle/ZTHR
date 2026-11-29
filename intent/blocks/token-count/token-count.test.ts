import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BpeTokenizer, DEFAULT_SPLIT, TokenCountError, VENDORS, countMessages, estimate, estimator, fitMessages, parseTiktokenRanks, promptBudget, truncate, upperBound } from './index.ts';

const bytesKey = (s: string) => String.fromCharCode(...new TextEncoder().encode(s));
const vocabText = (merges: string[]) => {
  const lines: string[] = [];
  for (let b = 0; b < 256; b++) lines.push(`${Buffer.from([b]).toString('base64')} ${b}`);
  merges.forEach((m, i) => lines.push(`${Buffer.from(m).toString('base64')} ${256 + i}`));
  return lines.join('\n');
};
const ranks = (merges: string[]) => parseTiktokenRanks(vocabText(merges));

test('the byte bound is the UTF-8 length and no estimate exceeds it', () => {
  assert.equal(upperBound(''), 0);
  assert.equal(upperBound('abc'), 3);
  assert.equal(upperBound('é'), 2);
  assert.equal(upperBound('日本'), 6);
  assert.equal(upperBound('😀'), 4);
  for (const t of ['a', 'hello world', '日本語のテキスト', '😀😀😀', '12345678901234567890', '\n\n\n']) {
    for (const v of Object.keys(VENDORS)) assert.ok(estimate(t, v) <= upperBound(t), `${v} on ${JSON.stringify(t)}`);
  }
});

test('estimates for plain English land near four characters a token and grow with the text', () => {
  const sentence = 'The quick brown fox jumps over the lazy dog while the rain keeps falling on the quiet town.';
  const n = estimate(sentence, 'openai-o200k');
  assert.ok(n >= 15 && n <= 25, `got ${n}`);
  assert.equal(estimate('', 'anthropic'), 0);
  assert.equal(estimate('a', 'anthropic'), 1);
  assert.ok(estimate(sentence.repeat(3), 'anthropic') > estimate(sentence, 'anthropic') * 2.9);
  assert.equal(estimate('hello', 'generic'), 2, 'five letters at four a token round up to two');
});

test('vendor tables differ, digits and CJK cost what the table says, and a margin pads', () => {
  assert.equal(estimate('1234567890', 'openai-o200k'), 4, 'ten digits in groups of three');
  assert.equal(estimate('1234567890', 'gemini'), 10, 'one token a digit');
  assert.equal(estimate('日本語', 'anthropic'), 4, 'three CJK characters at 1.3 each, rounded up');
  assert.equal(estimate('日本語', 'openai-o200k'), 3, '2.4 rounds up to 3');
  const base = estimate('a longer sentence with several words in it', 'llama3');
  assert.equal(estimate('a longer sentence with several words in it', 'llama3', { safetyMargin: 0.5 }), Math.ceil(base * 1.5) > base ? Math.ceil(base * 1.5) : base);
  assert.throws(() => estimate('x', 'nope'), (e: unknown) => e instanceof TokenCountError && /known: openai-o200k/.test(e.message));
  assert.equal(estimator('anthropic')('hello world'), estimate('hello world', 'anthropic'));
});

test('tiktoken vocabulary text parses to byte keys and refuses bad lines', () => {
  const r = ranks(['th']);
  assert.equal(r.get(bytesKey('th')), 256);
  assert.equal(r.get('A'), 65);
  assert.equal(r.size, 257);
  assert.throws(() => parseTiktokenRanks('not base64 ranks'), /line 1/);
  assert.throws(() => parseTiktokenRanks('QQ== 1\nQQ== 2'), /repeats/);
});

test('BPE merges by lowest rank: "the the" is [the, space, the]; swapping ranks changes the split', () => {
  const t = new BpeTokenizer(ranks(['th', 'he', 'the']));
  assert.deepEqual(t.encode('the'), [258]);
  assert.deepEqual(t.encode('the the'), [258, 32, 258]);
  assert.deepEqual(new BpeTokenizer(ranks(['th', 'he'])).encode('the'), [256, 101], 'th has the lower rank, so it merges first');
  assert.deepEqual(new BpeTokenizer(ranks(['he', 'th'])).encode('the'), [116, 256], 'he has the lower rank, so th can no longer form');
  assert.equal(t.count('the the'), 3);
});

test('BPE round-trips text, including multi-byte characters split across tokens', () => {
  const t = new BpeTokenizer(ranks(['th', 'he', 'the']));
  for (const s of ['', 'the', ' the  the\n', 'héllo wörld', '日本語 😀', 'a\r\nb']) assert.equal(t.decode(t.encode(s)), s, JSON.stringify(s));
  assert.deepEqual(t.encode('é'), [195, 169]);
  assert.equal(t.decode([195]), '�', 'half a character decodes to the replacement mark rather than throwing');
  assert.throws(() => t.decode([9999]), /not a token/);
});

test('special tokens: refused in user text unless allowed, then counted as one', () => {
  const t = new BpeTokenizer(ranks(['th']), { special: { '<|end|>': 1000 } });
  assert.throws(() => t.encode('hi <|end|> there'), /special token/);
  assert.deepEqual(t.encode('a<|end|>b', { allowSpecial: ['<|end|>'] }), [97, 1000, 98]);
  assert.equal(t.decode([97, 1000, 98]), 'a<|end|>b');
  assert.throws(() => new BpeTokenizer(ranks([]), { special: { '<|x|>': 65 } }), /reuses rank/);
});

test('a vocabulary without every single byte is refused', () => {
  const m = new Map<string, number>([['a', 0]]);
  assert.throws(() => new BpeTokenizer(m), /lacks the single byte 0/);
  assert.throws(() => new BpeTokenizer(ranks([]), { split: /x/u }), /g flag/);
});

const words = (n: number) => Array.from({ length: n }, (_, i) => `word${i}`).join(' ');
const count = estimator('generic');

test('truncate keeps a head, tail or both ends within the budget, and says when it did nothing', () => {
  const text = words(200);
  assert.deepEqual(truncate('short', 50, { count }), { text: 'short', tokens: count('short'), truncated: false });
  for (const strategy of ['head', 'tail', 'middle'] as const) {
    const r = truncate(text, 40, { count, strategy, marker: ' ... ' });
    assert.ok(r.tokens <= 40, `${strategy} fits: ${r.tokens}`);
    assert.equal(r.tokens, count(r.text));
    assert.equal(r.truncated, true);
  }
  assert.ok(truncate(text, 40, { count, strategy: 'head' }).text.startsWith('word0 word1'));
  assert.ok(truncate(text, 40, { count, strategy: 'tail' }).text.endsWith('word199'));
  const mid = truncate(text, 40, { count, strategy: 'middle', marker: ' ... ' }).text;
  assert.ok(mid.startsWith('word0') && mid.endsWith('word199') && mid.includes(' ... '));
});

test('truncate snaps to a word, sentence or paragraph and never ends mid-word when asked not to', () => {
  const text = 'One fish two fish. Red fish blue fish. Black fish blue fish. Old fish new fish.';
  const sent = truncate(text, 20, { count: upperBound, boundary: 'sentence' });
  assert.equal(sent.text, 'One fish two fish.');
  assert.equal(truncate(text, 14, { count: upperBound, boundary: 'sentence' }).text, 'One fish two', 'no whole sentence fits, so it falls back to a word');
  const word = truncate('alpha beta gamma delta', 13, { count: upperBound, boundary: 'word' });
  assert.equal(word.text, 'alpha beta');
  const para = truncate('First paragraph here.\n\nSecond paragraph is here.\n\nThird.', 50, { count: upperBound, boundary: 'paragraph' });
  assert.equal(para.text, 'First paragraph here.\n\nSecond paragraph is here.');
  assert.equal(truncate('alpha beta gamma', 12, { count: upperBound, strategy: 'tail', boundary: 'word' }).text, 'beta gamma');
});

test('truncate never splits a surrogate pair, and a zero budget or a huge marker gives empty text', () => {
  const r = truncate('😀😀😀😀', 8, { count: upperBound });
  assert.equal(r.text, '😀😀');
  assert.doesNotMatch(r.text, /[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
  assert.equal(truncate('abc', 0, { count: upperBound }).text, '');
  assert.equal(truncate('a'.repeat(100), 3, { count: upperBound, marker: ' [cut here] ' }).text, '');
  assert.throws(() => truncate('x', -1, { count: upperBound }), TokenCountError);
  assert.throws(() => truncate('x', Number.NaN, { count: upperBound }), TokenCountError);
});

test('fitMessages drops the oldest turns, keeps system and the last message, and counts the chat overhead', () => {
  const msgs = [
    { role: 'system', content: 'You are helpful.' },
    { role: 'user', content: 'a'.repeat(40) },
    { role: 'assistant', content: 'b'.repeat(40) },
    { role: 'user', content: 'c'.repeat(40) },
    { role: 'assistant', content: 'd'.repeat(40) },
    { role: 'user', content: 'latest question' },
  ];
  const o = { count: upperBound, perMessage: 4, perReply: 3 };
  assert.equal(countMessages(msgs, o), 16 + 40 * 4 + 15 + 6 * 4 + 3);
  const r = fitMessages(msgs, 100, o);
  assert.deepEqual(r.messages.map((m) => m.content[0]), ['Y', 'd', 'l'], 'room for one middle message: the newest');
  assert.equal(r.dropped, 3);
  assert.equal(r.shortened, false);
  assert.ok(r.tokens <= 100);
  assert.equal(fitMessages(msgs, 10_000, o).dropped, 0);
});

test('fitMessages shortens the last message from the middle only when nothing else can go', () => {
  const msgs = [{ role: 'system', content: 'sys' }, { role: 'user', content: words(100) }];
  const o = { count: upperBound, perMessage: 2, perReply: 1 };
  const r = fitMessages(msgs, 80, o);
  assert.equal(r.shortened, true);
  assert.equal(r.messages[0]!.content, 'sys');
  assert.ok(r.tokens <= 80, `fits: ${r.tokens}`);
  assert.ok(r.messages[1]!.content.startsWith('word0') && r.messages[1]!.content.endsWith('word99') && r.messages[1]!.content.includes('[...]'));
  assert.deepEqual(fitMessages([], 5, o), { messages: [], tokens: 1, dropped: 0, shortened: false });
});

test('promptBudget leaves room for the answer and refuses nonsense', () => {
  assert.equal(promptBudget(8000, 1000), 7000);
  assert.throws(() => promptBudget(1000, 1000), /no room/);
  assert.throws(() => promptBudget(0, 0), TokenCountError);
  assert.throws(() => promptBudget(1000.5, 1), TokenCountError);
  assert.ok(VENDORS['gemini']!.contextWindow > VENDORS['anthropic']!.contextWindow);
});

// ------------------------------------------------------------------ defects found while killing mutants

const ISOLATED = { id: 't', wordChars: 4, digitGroup: 2, cjk: 10, otherBytesPerToken: 1000, perMessage: 0, perReply: 0, contextWindow: 1 };

test('a NaN, negative or infinite safety margin or a zero divisor in a vendor table is refused, never returned as a count', () => {
  for (const safetyMargin of [Number.NaN, -0.5, Number.POSITIVE_INFINITY]) assert.throws(() => estimate('hello', 'generic', { safetyMargin }), /safety margin/);
  assert.throws(() => estimate('', 'generic', { safetyMargin: Number.NaN }), TokenCountError);
  for (const k of ['wordChars', 'digitGroup', 'cjk', 'otherBytesPerToken'] as const) {
    assert.throws(() => estimate('x', { ...ISOLATED, [k]: 0 }), new RegExp(k));
    assert.throws(() => estimator({ ...ISOLATED, [k]: Number.NaN }), TokenCountError);
    assert.throws(() => estimator({ ...ISOLATED, [k]: -1 }), TokenCountError);
  }
});

test('whitespace that is not a space, tab or line break still costs tokens (no-break space, lone carriage return)', () => {
  assert.equal(estimate('    ', 'generic'), 6, 'four 2-byte characters at 1.5 bytes a token');
  assert.equal(estimate('\r\r\r', 'generic'), 2);
  assert.ok(estimate('　'.repeat(100), 'generic') >= 100);
});

test('a vocabulary that gives two tokens one rank is refused', () => {
  assert.throws(() => parseTiktokenRanks('QQ== 1\nQg== 1'), /line 2 reuses rank 1/);
});

test('byte-pair merging stays fast on a long run of one repeated character', () => {
  const lines: string[] = [];
  for (let b = 0; b < 256; b++) lines.push(`${Buffer.from([b]).toString('base64')} ${b}`);
  let cur = 'a';
  for (let k = 0; k < 6; k++) {
    cur += cur;
    lines.push(`${Buffer.from(cur).toString('base64')} ${256 + k}`);
  }
  const t = new BpeTokenizer(parseTiktokenRanks(lines.join('\n')));
  const ids = t.encode('a'.repeat(20_000));
  assert.equal(t.decode(ids), 'a'.repeat(20_000));
  assert.equal(ids.length, Math.ceil(20_000 / 64));
});

test('truncate does not split a base letter from its combining mark, a joined emoji sequence or a flag', () => {
  const marks = truncate('e\u0301e\u0301e\u0301', 3, { count: upperBound });
  assert.equal(marks.text, 'e\u0301');
  const family = truncate('ab👨\u200d👩\u200d👧', 8, { count: upperBound });
  assert.equal(family.text, 'ab');
  const flags = truncate('🇩🇪🇫🇷🇮🇹', 12, { count: upperBound });
  assert.equal(flags.text, '🇩🇪', 'a third regional indicator would cut the second flag in half');
  const skin = truncate('a👍🏽b', 5, { count: upperBound });
  assert.equal(skin.text, 'a');
  const tail = truncate('a\u0301bc\u0301d', 4, { count: upperBound, strategy: 'tail' });
  assert.equal(tail.text, 'c\u0301d');
  for (const t of [marks, family, flags, skin, tail]) assert.ok(t.tokens <= 12 && t.tokens === upperBound(t.text));
});

test('trimming a text whose first character is a surrogate pair never leaves half of it (tail strategy with a marker)', () => {
  const r = truncate('x😀😀😀', 9, { count: upperBound, strategy: 'tail', marker: '😀' });
  assert.doesNotMatch(r.text, /^[\uDC00-\uDFFF]/);
  assert.doesNotMatch(r.text, /[\uD800-\uDBFF]$/);
  assert.ok(r.tokens <= 9);
});

test('fitMessages refuses a NaN or negative budget and negative overheads instead of keeping everything', () => {
  const msgs = [{ role: 'user', content: 'hello there' }];
  for (const budget of [Number.NaN, -1, Number.POSITIVE_INFINITY]) assert.throws(() => fitMessages(msgs, budget, { count: upperBound }), /budget/);
  assert.throws(() => fitMessages([], Number.NaN, { count: upperBound }), TokenCountError);
  assert.throws(() => fitMessages(msgs, 50, { count: upperBound, perMessage: -4 }), /perMessage/);
  assert.throws(() => countMessages(msgs, { count: upperBound, perReply: Number.NaN }), /perReply/);
});

// ------------------------------------------------------------------ estimates, one cost class at a time

test('the error names itself and the vendor list reads as a list; each vendor table knows its own id', () => {
  assert.equal(new TokenCountError('x').name, 'TokenCountError');
  assert.throws(() => estimate('x', 'nope'), (e: unknown) => e instanceof TokenCountError && e.message.endsWith('known: openai-o200k, openai-cl100k, anthropic, gemini, llama3, generic'));
  for (const [k, v] of Object.entries(VENDORS)) assert.equal(v.id, k);
  assert.deepEqual(Object.keys(VENDORS), ['openai-o200k', 'openai-cl100k', 'anthropic', 'gemini', 'llama3', 'generic']);
});

test('the default vendor is "generic", for estimate and for estimator; empty text costs nothing whatever the vendor', () => {
  assert.equal(estimate('hello world, again 123'), estimate('hello world, again 123', 'generic'));
  assert.equal(estimator()('hello world, again 123'), estimate('hello world, again 123', 'generic'));
  assert.equal(estimate('', 'nope'), 0);
  assert.equal(estimate('x'.repeat(10), 'generic'), 3, 'ten letters at four a token');
});

test('words by letters, other scripts by bytes, mixed words by both', () => {
  assert.equal(estimate('привет', 'anthropic'), 6, 'twelve bytes at two a token');
  assert.equal(estimate('abпривет', 'anthropic'), 7, 'one token for the two Latin letters and six for the rest');
  assert.equal(estimate('ab日本', 'anthropic'), 4, 'one token for the Latin letters and 2.6 for the CJK pair, rounded up');
  assert.equal(estimate('ab\u2019', ISOLATED), 1, 'a curly apostrophe belongs to the word and is not an "other" byte');
  assert.equal(estimate("don't", ISOLATED), 2);
  assert.equal(estimate('naïve', ISOLATED), 2, 'ï is Latin, not other');
  assert.equal(estimate('e\u0301', ISOLATED), 2, 'a combining mark is not Latin, so it is priced as other bytes on top of the letter');
});

test('spaces, line breaks, punctuation and symbols each have their own price', () => {
  assert.equal(estimate('a b c d', ISOLATED), 4, 'one space between words is free');
  assert.equal(estimate('a  b  c  d', ISOLATED), 6, 'a run of spaces is half a token');
  assert.equal(estimate('a\tb', ISOLATED), 2);
  assert.equal(estimate('x\n\ny\n\n\nz', ISOLATED), 5, 'a line-break run (with its blank lines) is one token');
  assert.equal(estimate('x\r\n  \ny', ISOLATED), 3);
  assert.equal(estimate('a...', 'generic'), 3, 'one for the letter, two for a run of three');
  assert.equal(estimate('x...y', ISOLATED), 4);
  assert.equal(estimate('x$y', ISOLATED), 3, 'a symbol counts like punctuation');
  assert.equal(estimate('😀', 'generic'), 3, 'four bytes at 1.5');
  assert.equal(estimate('a😀', 'generic'), 4);
  assert.equal(estimate('12 3', ISOLATED), 2);
});

test('the safety margin pads a count and the byte bound still caps it', () => {
  assert.equal(estimate('a b c d', ISOLATED, { safetyMargin: 1 }), 7, 'the cap is the seven bytes');
  assert.equal(estimate('hello hello hello hello', 'generic', { safetyMargin: 1 }), 2 * estimate('hello hello hello hello', 'generic'));
  assert.equal(estimate('a', 'generic', { safetyMargin: 100 }), 1);
});

test('parsing a vocabulary: blank and padded lines are fine, junk around a token is not, and errors name the line', () => {
  const r = parseTiktokenRanks('  QQ== 1  \n   \r\nQg== 2\r\n\n');
  assert.deepEqual([...r], [['A', 1], ['B', 2]]);
  assert.throws(() => parseTiktokenRanks('junk! QQ== 1'), /line 1/);
  assert.throws(() => parseTiktokenRanks('QQ== 1 junk'), /line 1/);
  assert.throws(() => parseTiktokenRanks('QQ== 1\nQg== x'), /line 2 is not/);
  assert.throws(() => parseTiktokenRanks('QQ== 1\nA 2'), /line 2 repeats or empties/);
  assert.throws(() => parseTiktokenRanks('QQ== 1\nQQ== 2'), /line 2 repeats or empties/);
});

test('the default pre-tokenising pattern splits like GPT-2: contractions, words with their space, numbers, punctuation, whitespace', () => {
  assert.deepEqual("It's 2 cool!!  ok\n\nz  y 12  ..x".match(DEFAULT_SPLIT), ['It', "'s", ' 2', ' cool', '!!', ' ', ' ok', '\n', '\n', 'z', ' ', ' y', ' 12', ' ', ' ..', 'x']);
  assert.deepEqual("don't we'll I've they're I'm I'd it's 'x 'S".match(DEFAULT_SPLIT), ['don', "'t", ' we', "'ll", ' I', "'ve", ' they', "'re", ' I', "'m", ' I', "'d", ' it', "'s", " '", 'x', " '", 'S']);
  assert.deepEqual('héllo 123 ab12 12ab $$ \t\n x   '.match(DEFAULT_SPLIT), ['héllo', ' 123', ' ab', '12', ' 12', 'ab', ' $$', ' \t\n', ' x', '   ']);
});

test('special tokens: several at once, only listed ones are split out, counts treat them as one token', () => {
  const t = new BpeTokenizer(ranks(['th']), { special: { '<|a|>': 1000, '<|b|>': 1001 } });
  assert.deepEqual(t.encode('<|a|>x<|b|>', { allowSpecial: ['<|a|>', '<|b|>'] }), [1000, 120, 1001]);
  assert.deepEqual(t.encode('x Hello y', { allowSpecial: ['Hello'] }), t.encode('x Hello y'), 'a name that is not special is ordinary text');
  assert.equal(t.count('a<|a|>b<|b|>'), 4);
  assert.throws(() => t.encode('<|b|>', { allowSpecial: ['<|a|>'] }), /<\|b\|>/);
  assert.equal(t.decode([1001, 1000]), '<|b|><|a|>');
});

// ------------------------------------------------------------------ truncation, boundary by boundary

const cut = (text: string, n: number, boundary: 'char' | 'word' | 'sentence' | 'paragraph' | undefined, strategy: 'head' | 'tail' | 'middle' = 'head') => truncate(text, n, { count: upperBound, ...(boundary ? { boundary } : {}), strategy }).text;

test('the default boundary is the character: nothing snaps unless asked', () => {
  assert.equal(cut('abcd\n\nefghij', 8, undefined), 'abcd\n\nef');
  assert.equal(cut('abcd\n\nefghij', 8, 'char'), 'abcd\n\nef');
  assert.equal(truncate('abc', 3, { count: upperBound }).truncated, false, 'a text exactly as long as the budget is left alone');
  assert.throws(() => truncate('x', -1, { count: upperBound }), /zero or more tokens/);
});

test('sentence boundaries: ! ? . and CJK stops, closing quotes and brackets, blank lines, end of text; else back to a word', () => {
  assert.equal(cut('He said "Go." Then left the room now', 20, 'sentence'), 'He said "Go."');
  assert.equal(cut('Hello world! This is great stuff', 20, 'sentence'), 'Hello world!');
  assert.equal(cut('Hello world? Yes this is great stuff', 20, 'sentence'), 'Hello world?');
  assert.equal(cut('Hello world.) This is great stuff', 20, 'sentence'), 'Hello world.)');
  assert.equal(cut('Hello world.\n\nThis is great stuff', 20, 'sentence'), 'Hello world.');
  assert.equal(cut('Hello world.   This is great stuff', 20, 'sentence'), 'Hello world.');
  assert.equal(cut('Hello wor\n\nld This is great stuff', 16, 'sentence'), 'Hello wor');
  assert.equal(cut('Hello wor\n\n\nld This is great stuff', 16, 'sentence'), 'Hello wor');
  assert.equal(cut('What?! Yes. This is great', 20, 'sentence'), 'What?! Yes.');
  assert.equal(cut('Hello there my friend. Big dog runs far', 30, 'sentence'), 'Hello there my friend.');
  assert.equal(cut('Hello world.x This is great stuff', 20, 'sentence'), 'Hello world.x This', 'a stop inside a word is not a sentence end');
  assert.equal(cut('Hello world. This is great stuff', 14, 'sentence'), 'Hello world.');
  assert.equal(cut('a b. c d e f g h i j', 14, 'sentence'), 'a b. c d e f', 'a sentence shorter than half the cut is not worth it, so snap to a word');
});

test('paragraph boundaries need a blank line, which may hold spaces; otherwise they fall back to a word', () => {
  assert.equal(cut('One two three\n  \nfour five six', 25, 'paragraph'), 'One two three');
  assert.equal(cut('One two three\n\n\nfour five six', 25, 'paragraph'), 'One two three');
  assert.equal(cut('One two three\nfour five six', 25, 'paragraph'), 'One two three\nfour five');
});

test('word boundaries: head keeps whole words, tail keeps whole words, a snap that loses over half is refused', () => {
  assert.equal(cut('alpha  beta   gamma delta', 18, 'word'), 'alpha  beta');
  assert.equal(cut('alpha beta', 8, 'word'), 'alpha');
  assert.equal(cut('abc defghijklmnop', 10, 'word'), 'abc defghi', 'only "abc" would be left, under half');
  assert.equal(cut('abcdefghij klm', 11, 'word'), 'abcdefghij');
  assert.equal(cut('alpha beta gamma delta', 16, 'word', 'tail'), 'gamma delta');
  assert.equal(cut('xx yyyyyyyyyy zz', 12, 'word', 'tail'), 'yyyyyyyyy zz', 'the tail is cut mid-word because "zz" alone is under half');
  assert.equal(cut('alpha  \n beta gamma', 14, 'word', 'tail'), '  \n beta gamma', 'a leading gap is not a word boundary');
  assert.equal(cut('alpha beta gamma delta', 13, 'word', 'head'), 'alpha beta');
  assert.equal(cut('Hello wor\n\nld This is great stuff here', 24, 'paragraph', 'tail'), 'is great stuff here');
  assert.equal(cut('One fish two fish. Red fish blue fish. Black fish', 30, 'sentence', 'tail'), 'fish blue fish. Black fish');
});

test('middle truncation snaps both ends to words and the marker is counted', () => {
  const r = truncate('alpha beta gamma delta epsilon zeta eta', 20, { count: upperBound, boundary: 'word', strategy: 'middle', marker: ' … ' });
  assert.equal(r.text, 'alpha … zeta eta');
  assert.ok(r.tokens <= 20 && r.tokens === upperBound(r.text));
});

test('a marker as big as the whole budget is returned alone; a bigger one gives empty text; empty markers are free', () => {
  assert.deepEqual(truncate('a'.repeat(100), 5, { count: upperBound, marker: '12345' }), { text: '12345', tokens: 5, truncated: true });
  assert.deepEqual(truncate('a'.repeat(100), 4, { count: upperBound, marker: '12345' }), { text: '', tokens: 0, truncated: true });
  const plusOne: (t: string) => number = (t) => t.length + 1;
  assert.equal(truncate('a'.repeat(100), 10, { count: plusOne }).text.length, 9, 'an empty marker is not charged the constant');
  assert.deepEqual(truncate('abc', 3, { count: () => 5 }), { text: '', tokens: 5, truncated: true }, 'a counter that cannot be satisfied ends with empty text, not a loop');
});

test('the trim loop takes characters from the end for head and middle, and from the start for tail, and keeps pairs whole', () => {
  const merged: (t: string) => number = (t) => Math.ceil(t.length / 4) + (t.includes('[') ? 3 : 0);
  const head = truncate('x'.repeat(40), 8, { count: merged, marker: '[', strategy: 'head' });
  assert.ok(head.tokens <= 8 && head.text.endsWith('['));
  const tail = truncate('x'.repeat(40), 8, { count: merged, marker: '[', strategy: 'tail' });
  assert.ok(tail.tokens <= 8);
  const emoji = truncate('😀'.repeat(6), 9, { count: (t) => t.length, strategy: 'head' });
  assert.equal(emoji.text, '😀😀😀😀');
  const emojiTail = truncate('😀'.repeat(6), 9, { count: (t) => t.length, strategy: 'tail' });
  assert.equal(emojiTail.text, '😀😀😀😀');
});

// ------------------------------------------------------------------ fitting a conversation

test('fitMessages: an exact fit drops nothing, a conversation with no system message drops its first turn, an empty one is returned as is', () => {
  const o = { count: upperBound, perMessage: 1, perReply: 1 };
  const msgs = [{ role: 'user', content: 'aaaa' }, { role: 'assistant', content: 'bbbb' }, { role: 'user', content: 'cc' }];
  assert.equal(countMessages(msgs, o), 4 + 4 + 2 + 3 + 1);
  assert.equal(fitMessages(msgs, 14, o).dropped, 0, 'exactly the budget');
  const r = fitMessages(msgs, 13, o);
  assert.equal(r.dropped, 1);
  assert.deepEqual(r.messages.map((m) => m.content), ['bbbb', 'cc']);
  assert.equal(r.shortened, false);
  assert.deepEqual(fitMessages([], 0, { count: upperBound, perReply: 3 }), { messages: [], tokens: 3, dropped: 0, shortened: false });
  const exactLast = fitMessages([{ role: 'user', content: 'abcd' }], 6, o);
  assert.equal(exactLast.shortened, false, 'a last message that exactly fits is not shortened');
  assert.equal(exactLast.messages[0]!.content, 'abcd');
});

test('fitMessages shortens the last message to exactly the room that is left, counting the overhead of every message', () => {
  const o = { count: upperBound, perMessage: 3, perReply: 2 };
  const msgs = [{ role: 'system', content: 'sys' }, { role: 'user', content: 'x'.repeat(200) }];
  const r = fitMessages(msgs, 50, o);
  assert.equal(r.shortened, true);
  assert.equal(r.tokens, 50, 'the budget is used to the last token');
  assert.match(r.messages[1]!.content, /^x+ \[\.\.\.\] x+$/);
  assert.equal(r.messages[1]!.role, 'user');
  const custom = fitMessages(msgs, 50, { ...o, marker: '~' });
  assert.match(custom.messages[1]!.content, /^x+~x+$/);
  const w = fitMessages([{ role: 'user', content: words(100) }], 60, { count: upperBound });
  const [h, t] = w.messages[0]!.content.split(' [...] ');
  assert.match(h!, /^word0( word\d+)*$/);
  assert.match(t!, /^(word\d+ )*word99$/);
  assert.ok(h!.split(' ').every((x) => /^word\d+$/.test(x)) && t!.split(' ').every((x) => /^word\d+$/.test(x)), 'cut at word edges');
  const only = fitMessages([{ role: 'system', content: 'x'.repeat(50) }, { role: 'user', content: 'y'.repeat(50) }], 10, { count: upperBound });
  assert.equal(only.messages[0]!.content.length, 50, 'system messages are never touched');
  assert.equal(only.messages[1]!.content, '');
});

test('promptBudget: a window of 1 and a reserve of 0 are allowed; anything else odd is refused with the whole-number message', () => {
  assert.equal(promptBudget(1, 0), 1);
  assert.equal(promptBudget(10, 0), 10);
  for (const [w, r] of [[0, 0], [-5, 0], [10, -1], [10.5, 1], [10, 0.5], [Number.NaN, 1]] as const) assert.throws(() => promptBudget(w, r), /whole numbers, the window at least 1/, `${w},${r}`);
  assert.throws(() => promptBudget(5, 6), /no room/);
});

test('a cut that already ends on a sentence end keeps the sentence; a snap that keeps exactly half is allowed', () => {
  assert.equal(cut('Hello there my friend. Big dog. And more', 31, 'sentence'), 'Hello there my friend. Big dog.');
  assert.equal(cut('aaaa bbb', 8, 'word'), 'aaaa bbb', 'it fits whole');
  assert.equal(cut('aaaa bbbbb', 8, 'word'), 'aaaa', 'the kept half is exactly half the cut text');
  assert.equal(cut('bbbbb aaaa', 8, 'word', 'tail'), 'aaaa');
});

test('tail snapping drops the gap after the boundary, all of it, and leaves a lone leading gap alone', () => {
  assert.equal(cut('Ok fish. Two fish.   Red fish blue fish go', 30, 'sentence', 'tail'), 'Red fish blue fish go');
  assert.equal(cut('aaaa  bbbb', 8, 'word', 'tail'), 'bbbb');
  assert.equal(cut('xxx yyyyyyy', 8, 'word', 'tail'), ' yyyyyyy');
  assert.equal(cut('a b\n\nc d e f g h i', 16, 'paragraph', 'tail'), 'c d e f g h i');
  assert.equal(cut('aaaaaaaa\n\nbb cc dd', 15, 'paragraph', 'tail'), 'bb cc dd');
});

// ------------------------------------------------------------------ characters that must stay together

const chars: (t: string) => number = (t) => t.length;

test('a cut never separates what belongs together: marks, variation selectors, skin tones, tags, joined emoji, flags, surrogate halves', () => {
  const head = (text: string, n: number) => truncate(text, n, { count: chars }).text;
  const tail = (text: string, n: number) => truncate(text, n, { count: chars, strategy: 'tail' }).text;
  assert.equal(head('e\u0301e\u0301', 3), 'e\u0301', 'combining acute');
  assert.equal(head('a\uFE0Fb', 2), 'a\uFE0F', 'a variation selector stays with its base');
  assert.equal(head('xa\uFE0Fb', 2), 'x');
  assert.equal(head('a👍🏽b', 3), 'a', 'skin tone');
  assert.equal(head('a🏴\u{E0067}\u{E0062}\u{E007F}b', 3), 'a', 'tag characters');
  assert.equal(head('a🏴\u{E0067}\u{E0062}\u{E007F}b', 9), 'a🏴\u{E0067}\u{E0062}\u{E007F}', 'the whole tag sequence when it fits');
  assert.equal(head('a👨\u200d👩b', 5), 'a', 'zero-width joiner on both sides');
  assert.equal(head('x🇩🇪🇫🇷', 7), 'x🇩🇪', 'a flag is two regional indicators');
  assert.equal(head('x🇩b', 3), 'x🇩', 'a single indicator before a letter may be cut off from it');
  assert.equal(head('x🇦🇿', 3), 'x', 'A and Z are indicators too');
  assert.equal(head('🇦🇦x', 2), '');
  assert.equal(head('ab\uDC00cd', 2), 'ab', 'a lone low surrogate after a letter is not half a pair');
  assert.equal(head('a\uD800bc', 2), 'a\uD800', 'a lone high surrogate before a letter is not half a pair');
  assert.equal(tail('ab\u0301cd', 3), 'cd');
  assert.equal(tail('xe\u0301a', 2), 'a');
  assert.equal(tail('a👨\u200d👩', 3), '');
  assert.equal(tail('x🇩🇪🇫🇷', 6), '🇫🇷');
  assert.equal(tail('x🇩🇪🇫🇷', 5), '🇫🇷');
});

test('trimming after a cut that was too long removes whole characters from the right end', () => {
  const headCount: (t: string) => number = (t) => t.length + (t.endsWith('x😀') ? 4 : 0);
  const h = truncate('x'.repeat(40), 10, { count: headCount, marker: '😀' });
  assert.equal(h.text, 'x'.repeat(8));
  assert.doesNotMatch(h.text, /[\uD800-\uDFFF]/);
  const tailCount: (t: string) => number = (t) => t.length + (t.startsWith('😀x') ? 4 : 0);
  const r = truncate('x'.repeat(40), 10, { count: tailCount, marker: '😀', strategy: 'tail' });
  assert.equal(r.text, 'x'.repeat(8));
  assert.equal(r.tokens, 8);
});

test('token weights: a run of symbols is priced by its length, a mark inside a word does not split the word', () => {
  assert.equal(estimate('a$$$$b', ISOLATED), 4);
  assert.equal(estimate('ab\u0301c', ISOLATED), 2);
});

// A plain reference implementation of byte-pair merging, used to check the fast one against.
function reference(vocab: Map<string, number>, bytes: number[]): number[] {
  let parts = bytes.map((b) => String.fromCharCode(b));
  for (;;) {
    let best = Infinity;
    let at = -1;
    for (let i = 0; i + 1 < parts.length; i++) {
      const r = vocab.get(parts[i]! + parts[i + 1]!);
      if (r !== undefined && r < best) {
        best = r;
        at = i;
      }
    }
    if (at < 0) break;
    parts = [...parts.slice(0, at), parts[at]! + parts[at + 1]!, ...parts.slice(at + 2)];
  }
  return parts.map((p) => vocab.get(p)!);
}

test('byte-pair merging agrees with a plain implementation on many random vocabularies, ranks and texts, ties going left', () => {
  let seed = 12345;
  const rnd = (n: number) => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed % n;
  };
  assert.deepEqual(new BpeTokenizer(ranks(['aa'])).encode('aaa'), [256, 97]);
  assert.deepEqual(new BpeTokenizer(ranks(['aa'])).encode('aaaaaaa'), [256, 256, 256, 97]);
  for (let round = 0; round < 60; round++) {
    // random merges over a small alphabet, ranks interleaved with the single bytes (as in real vocabularies)
    const merges = new Set<string>();
    while (merges.size < 12) {
      const a = 'abc'[rnd(3)]! + 'abc'[rnd(3)]!;
      merges.add(rnd(3) === 0 ? a + 'abc'[rnd(3)]! : a);
    }
    const order = [...Array.from({ length: 256 }, (_, b) => String.fromCharCode(b)), ...merges].map((k) => ({ k, r: rnd(10_000) }));
    const vocab = new Map<string, number>();
    const used = new Set<number>();
    for (const { k, r } of order) {
      let rank = r;
      while (used.has(rank)) rank++;
      used.add(rank);
      vocab.set(k, rank);
    }
    const tok = new BpeTokenizer(vocab, { split: /[^]+/gu });
    for (let i = 0; i < 12; i++) {
      const text = Array.from({ length: 1 + rnd(40) }, () => 'abcd'[rnd(4)]).join('');
      assert.deepEqual(tok.encode(text), reference(vocab, [...new TextEncoder().encode(text)]), `${round}/${i} ${text}`);
    }
  }
});

test('a merged token may have the lowest rank of all, as in vocabularies whose single bytes are not first', () => {
  const lines: string[] = [`${Buffer.from('ab').toString('base64')} 0`];
  for (let b = 0; b < 256; b++) lines.push(`${Buffer.from([b]).toString('base64')} ${b + 1}`);
  const t = new BpeTokenizer(parseTiktokenRanks(lines.join('\n')));
  assert.deepEqual(t.encode('ab'), [0]);
  assert.deepEqual(t.encode('xab'), [121, 0]);
  assert.equal(t.decode([0, 121]), 'abx');
});

test('a single line break is not a sentence end', () => {
  assert.equal(cut('Hello world\nthis is great stuff', 24, 'sentence'), 'Hello world\nthis is');
});
