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
  assert.match(textProblems('a͸')[0]!.message, /does not assign/);
  assert.match(textProblems('a')[0]!.message, /private-use/);
});

test('characters that draw nothing or stand for something absent are refused as invisible', () => {
  for (const s of ['͏', '︀', '︍', 'x️', 'x︎', '\u{e0100}', '\u{e01ef}', '᠋', '᠌', '᠍', 'ᅟ', 'ᅠ', 'ㅤ', 'ﾠ', '⠀', '￼', '឴', '឵', 'x⃣', '⃣', 'a b', '\u{e0041}', '\u{e007f}'])
    assert.deepEqual(codes(s), ['invisible'], JSON.stringify(s));
});

test('a joiner outside the contexts UAX #31 gives it is refused', () => {
  for (const s of ['Pat‍', '‍Pat', 'P‌a', 'P‍a', 'क‍', 'क्‍ा', 'क‌ष', 'م‌', '‌م', 'á‌b', 'ا‌ا', '1‍2', '्‌क'])
    assert.deepEqual(codes(s), ['invisible'], JSON.stringify(s));
});

test('text people really type passes, in every script, with the joiners it needs', () => {
  const fine = [
    'می‌خواهم', // Persian, ZWNJ between joining letters (A1)
    'گفت‌وگو',
    'بَ‌ب', // a transparent mark before the ZWNJ
    'क्‍ष', // Hindi half form (B)
    'क्‌ष', // Hindi explicit virama (A2)
    'ന്‍', // Malayalam chillu (B, at the end)
    'ශ්‍රී', // Sinhala (B)
    'န်‌တ', // Myanmar (A2)
    'ক্‍', // Bengali
    '👩‍💻', '👨‍👩‍👧‍👦', '🏳️‍🌈', '❤️', '1️⃣', '#️⃣', '🇺🇸', '🏴󠁧󠁢󠁥󠁮󠁧󠁿', '👍🏽', '☺︎',
    'ＡＢＣ１２３（株）', 'ｶﾀｶﾅ', '田中　太郎', '①②Ⅻⅳ', 'ㄱㄴㄷ', '각', 'Việt Nam', 'Nguyễn',
    '…', 'a b', 'a b', '²³™℃№', '½', 'ª', 'Señora O’Brien — “café” 中文 العربية 😀 (half off? no: 50%)', 'ﷺ', 'क़', 'a < b > c', 'Ελληνικά', 'Наталья', 'עִבְרִית',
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
  const p = textProblems('😀a​bﬁ');
  assert.deepEqual(p.map((x) => [x.code, x.at]), [['invisible', 3], ['private-use', 5], ['look-alike', 6]]);
  assert.deepEqual(textProblems(''), []);
});
