/**
 * Free text a person typed: every character that cannot be kept as it is, found from Unicode's own properties
 * (Default_Ignorable_Code_Point, General_Category, Emoji_Component, normalisation), and everything a person really
 * types in any script let through, joiners included where UAX #31 says a script needs them.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { textProblems } from './index.ts';

const cp = (c: number) => String.fromCodePoint(c);
const codes = (s: string) => textProblems(s).map((p) => p.code);

test('every Default_Ignorable_Code_Point and every format character is refused as invisible, between letters', () => {
  let n = 0;
  for (let c = 0; c <= 0x10ffff; c++) {
    if (c >= 0xd800 && c <= 0xdfff) continue;
    const ch = cp(c);
    if (!/[\p{Default_Ignorable_Code_Point}\p{Cf}]/u.test(ch) || /\p{Cn}/u.test(ch)) continue;
    n++;
    const p = textProblems(`ab${ch}cd`);
    assert.equal(p.length, 1, `U+${c.toString(16)}: ${JSON.stringify(p)}`);
    assert.equal(p[0]!.code, 'invisible', `U+${c.toString(16)}`);
    assert.equal(p[0]!.at, 3);
    assert.equal(p[0]!.char, `U+${c.toString(16).toUpperCase().padStart(4, '0')}`);
    assert.match(p[0]!.message, /invisible/);
    assert.match(p[0]!.message, /at position 3/);
  }
  assert.ok(n > 400, `${n} characters checked`);
});

test('unassigned, noncharacters, private use and lone surrogates are refused, each with its own reason', () => {
  for (let c = 0; c <= 0x10ffff; c += 4093) {
    const ch = cp(c);
    if (/\p{Cn}/u.test(ch)) assert.deepEqual(codes(`a${ch}`), ['unassigned'], `U+${c.toString(16)}`);
    if (/\p{Co}/u.test(ch)) assert.deepEqual(codes(`a${ch}`), ['private-use'], `U+${c.toString(16)}`);
  }
  for (const c of [0x0378, 0xfdd0, 0xfdef, 0xfffe, 0xffff, 0x1fffe, 0x10ffff]) assert.deepEqual(codes(`a${cp(c)}`), ['unassigned'], c.toString(16));
  for (const c of [0xe000, 0xf8ff, 0xf0000, 0x100000]) assert.deepEqual(codes(`a${cp(c)}`), ['private-use'], c.toString(16));
  for (const s of ['a\ud800', '\udc00a', 'a\udbffA', '\ud83d']) {
    assert.deepEqual(codes(s), ['broken'], JSON.stringify(s));
    assert.match(textProblems(s)[0]!.message, /broken/);
  }
  assert.match(textProblems('a\u0378')[0]!.message, /does not assign/);
  assert.match(textProblems('a\ue000')[0]!.message, /private-use/);
});

test('characters that draw nothing or stand for something absent are refused as invisible', () => {
  for (const s of ['\u034f', '\ufe00', '\ufe0d', 'x\ufe0f', 'x\ufe0e', '\u{e0100}', '\u{e01ef}', '\u180b', '\u180c', '\u180d', '\u115f', '\u1160', '\u3164', '\uffa0', '\u2800', '\ufffc', '\u17b4', '\u17b5', 'x\u20e3', '\u20e3', 'a\u1680b', '\u{e0041}', '\u{e007f}'])
    assert.deepEqual(codes(s), ['invisible'], JSON.stringify(s));
});

test('a joiner outside the contexts UAX #31 gives it is refused', () => {
  for (const s of ['Pat\u200d', '\u200dPat', 'P\u200ca', 'P\u200da', 'क\u200d', 'क\u094d\u200dा', 'क\u200cष', 'م\u200c', '\u200cم', 'a\u0301\u200cb', 'ا\u200cا', '1\u200d2', '\u094d\u200cक'])
    assert.deepEqual(codes(s), ['invisible'], JSON.stringify(s));
});

test('text people really type passes, in every script, with the joiners it needs', () => {
  const fine = [
    'می\u200cخواهم', // Persian, ZWNJ between joining letters (A1)
    'گفت\u200cوگو',
    'ب\u064e\u200cب', // a transparent mark before the ZWNJ
    'क\u094d\u200dष', // Hindi half form (B)
    'क\u094d\u200cष', // Hindi explicit virama (A2)
    'ന\u0d4d\u200d', // Malayalam chillu (B, at the end)
    'ශ\u0dca\u200dර\u0dd3', // Sinhala (B)
    'န\u103a\u200cတ', // Myanmar (A2)
    'ক\u09cd\u200d', // Bengali
    '👩\u200d💻', '👨\u200d👩\u200d👧\u200d👦', '🏳\ufe0f\u200d🌈', '❤\ufe0f', '1\ufe0f\u20e3', '#\ufe0f\u20e3', '🇺🇸', '🏴\u{e0067}\u{e0062}\u{e0065}\u{e006e}\u{e0067}\u{e007f}', '👍🏽', '☺\ufe0e',
    'ＡＢＣ１２３（株）', 'ｶﾀｶﾅ', '田中\u3000太郎', '①②Ⅻⅳ', 'ㄱㄴㄷ', '각', 'Vie\u0302\u0323t Nam', 'Nguye\u0302\u0303n',
    '…', 'a\u00a0b', 'a\u202fb', '²³™℃№', '½', 'ª', 'Señora O’Brien — “café” 中文 العربية 😀 (half off? no: 50%)', 'ﷺ', 'क़', 'a < b > c', 'Ελληνικά', 'Наталья', 'ע\u05b4ב\u05b0ר\u05b4ית',
  ];
  for (const s of fine) assert.deepEqual(textProblems(s), [], JSON.stringify(s));
});

test('characters that pass for others are refused as look-alikes, with what they pass for', () => {
  const cases: [string, RegExp][] = [
    ['＜', /stands for “<”/], ['﹤', /stands for “<”/], ['＞', /stands for “>”/], ['﹥', /stands for “>”/],
    ['Ω', /reads it as “Ω” \(U\+03A9\)/], ['K', /“K”/], ['Å', /“Å”/], [';', /“;”/], ['豈', /U\+8C48/],
    ['ﬁ', /joins the letters “fi”/], ['ﬀ', /“ff”/], ['ĳ', /“ij”/], ['ǆ', /joins the letters/],
  ];
  for (const [ch, why] of cases) {
    const p = textProblems(`x${ch}y`);
    assert.equal(p.length, 1, ch);
    assert.equal(p[0]!.code, 'look-alike', ch);
    assert.equal(p[0]!.at, 2, ch);
    assert.match(p[0]!.message, /look-alike/, ch);
    assert.match(p[0]!.message, why, ch);
  }
});

test('every problem in a text is named, in order, with its position counted in characters', () => {
  const p = textProblems('😀a\u200bb\ue000ﬁ');
  assert.deepEqual(p.map((x) => [x.code, x.at]), [['invisible', 3], ['private-use', 5], ['look-alike', 6]]);
  assert.deepEqual(textProblems(''), []);
});

test('joiner contexts look past marks exactly as UAX #31 says, and nowhere else', () => {
  for (const s of [
    'क\u093c\u094d\u200d', // a nukta between the letter and the virama ($M*)
    'क\u094d\u0951\u200d', // a reordering mark between the virama and the ZWJ ($M₁*)
    'क\u094d\u200c\u0951ष', // and between the ZWNJ and the letter
    'م\u200c\u064eب', // a transparent mark after the ZWNJ ($T*)
    '☺\ufe0e', '❤\ufe0e', '#\ufe0f',
  ])
    assert.deepEqual(textProblems(s), [], JSON.stringify(s));
  for (const s of ['م\u200c😀', 'क\u094dक\u200d', 'م\u200bم', '😀\u200b', '\ufe0fa', '\u064e\u200cب', 'क\u0951\u200cष'])
    assert.ok(textProblems(s).length > 0, JSON.stringify(s));
  assert.deepEqual(codes('a\udfff'), ['broken']);
  assert.deepEqual(codes('a\uffff\u200b'), ['unassigned', 'invisible']);
  assert.deepEqual(textProblems('😀\u200b').map((p) => p.at), [2]);
});

test('legitimate IVS, Mongolian FVS, CJK compatibility via NFC, and non-RGI emoji ZWJ pass', () => {
  assert.deepEqual(textProblems('\u845b\u{E0100}'), [], 'IVS on Han ideograph passes');
  assert.deepEqual(textProblems('\u1820\u180b'), [], 'Mongolian FVS1 passes');
  assert.deepEqual(textProblems('\uF900'.normalize('NFC')), [], 'CJK compatibility ideograph passes via NFC');
  assert.deepEqual(textProblems('\u{1F469}\u200D\u{1F9B0}'), [], 'RGI emoji ZWJ passes');
  assert.deepEqual(textProblems('\u{1F431}\u200D\u{1F453}'), [], 'non-RGI well-formed emoji ZWJ passes');
});
