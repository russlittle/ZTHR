import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BadText, checkIdentifier, collator, confusable, equalFolded, fold, graphemeLength, graphemes, isMixedScript, isNormalised, lookalikes, normalise, reverse, scriptsOf, skeleton, sortedFor, truncate } from './index.ts';

const cps = (s: string) => [...s].map((c) => c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')).join(' ');
const from = (hex: string) => String.fromCodePoint(...hex.split(' ').map((h) => parseInt(h, 16)));

test('UCD NormalizationTest: U+1E9B U+0323 in all four forms', () => {
  const s = from('1E9B 0323');
  assert.equal(cps(normalise(s, 'NFC')), '1E9B 0323');
  assert.equal(cps(normalise(s, 'NFD')), '017F 0323 0307');
  assert.equal(cps(normalise(s, 'NFKC')), '1E69');
  assert.equal(cps(normalise(s, 'NFKD')), '0073 0323 0307');
});

test('NFC composes and NFD decomposes; a precomposed and a combined e-acute differ until normalised', () => {
  assert.notEqual('é', 'é');
  assert.equal(normalise('é'), 'é');
  assert.equal(normalise('é', 'NFD'), 'é');
  assert.equal(isNormalised('é'), false);
  assert.equal(isNormalised('é'), true);
  assert.equal(normalise('Ａﬁ', 'NFKC'), 'Afi', 'full-width A and the fi ligature');
  assert.equal(cps(normalise('한', 'NFD')), '1112 1161 11AB', 'Hangul syllable to jamo');
});

test('ill-formed and oversized text is refused', () => {
  assert.throws(() => normalise('a\uD800b'), /lone surrogate/);
  assert.throws(() => graphemes('\uDC00'), BadText);
  assert.throws(() => fold('x'.repeat(1_000_001)), /million/);
  assert.throws(() => normalise(5 as never), /not text/);
});

test('case folding: sharp s, long s, final sigma, ligatures and full-width forms meet in one form', () => {
  assert.equal(fold('Straße'), 'strasse');
  assert.equal(fold('STRASSE'), 'strasse');
  assert.equal(fold('ſ'), 's');
  assert.equal(fold('ΟΔΥΣΣΕΥΣ'), fold('Οδυσσεύς'.replace('ύ', 'υ')));
  assert.equal(fold('ΜΑΪΟΣ'), fold('μαϊος'));
  assert.equal(fold('ＡＢＣ'), 'abc');
  assert.equal(fold('ﬁnd'), 'find');
  assert.ok(equalFolded('Éclair', 'éCLAIR'));
  assert.ok(!equalFolded('resume', 'résumé'));
});

test('final sigma: a word ending in sigma folds the same as its capitals', () => {
  assert.equal(fold('ΟΔΟΣ'), fold('οδος'));
  assert.equal(fold('οδός'), fold('ΟΔΌΣ'));
});

test('graphemes: combining marks, CRLF, emoji with zero-width joiners, flags, skin tones and Hangul', () => {
  assert.deepEqual(graphemes('äb'), ['ä', 'b']);
  assert.deepEqual(graphemes('\r\n'), ['\r\n']);
  assert.equal(graphemeLength('👨‍👩‍👧‍👦'), 1, 'a family is one character');
  assert.equal([...'👨‍👩‍👧‍👦'].length, 7, 'but seven code points');
  assert.equal(graphemeLength('🇺🇸🇫🇷'), 2, 'regional indicators pair up');
  assert.equal(graphemeLength('👍🏽'), 1);
  assert.equal(graphemeLength('한'), 1, 'conjoining Hangul jamo make one syllable');
  assert.equal(graphemeLength('é́́'), 1);
  assert.deepEqual(graphemes(''), []);
});

test('UAX #29 GraphemeBreakTest samples: control and extend behaviour', () => {
  assert.deepEqual(graphemes(from('0020 0020')), [' ', ' '], '÷ 0020 ÷ 0020 ÷');
  assert.deepEqual(graphemes(from('0020 0308 0020')), [from('0020 0308'), ' '], '÷ 0020 × 0308 ÷ 0020 ÷');
  assert.deepEqual(graphemes(from('000D 0308')), ['\r', '̈'], 'a control is never joined to a mark');
  assert.deepEqual(graphemes(from('0061 200D 0062')), [from('0061 200D'), 'b'], 'ZWJ extends the cluster before it');
});

test('truncate never cuts a cluster and counts the ellipsis', () => {
  assert.equal(truncate('hello', 10), 'hello');
  assert.equal(truncate('hello world', 6), 'hello…');
  assert.equal(truncate('👨‍👩‍👧‍👦👨‍👩‍👧‍👦👨‍👩‍👧‍👦', 2), '👨‍👩‍👧‍👦…');
  assert.equal(truncate('ééé', 2), 'é…');
  assert.throws(() => truncate('x', 0), /at least 1/);
  assert.equal(reverse('a👍🏽é'), 'é👍🏽a');
});

test('collation is by locale: German sorts a-umlaut with a, Swedish after z', () => {
  const list = ['z', 'ä', 'a'];
  assert.deepEqual(sortedFor('de', list), ['a', 'ä', 'z']);
  assert.deepEqual(sortedFor('sv', list), ['a', 'z', 'ä']);
  assert.deepEqual(sortedFor('en', ['b', 'A', 'a', 'B']), ['a', 'A', 'b', 'B']);
  assert.deepEqual(sortedFor('en', ['b', 'A', 'a', 'B'], { upperFirst: true }), ['A', 'a', 'B', 'b']);
});

test('collation options: natural numbers and sensitivity', () => {
  assert.deepEqual(sortedFor('en', ['file10', 'file2', 'file1'], { numeric: true }), ['file1', 'file2', 'file10']);
  assert.deepEqual(sortedFor('en', ['file10', 'file2', 'file1']), ['file1', 'file10', 'file2']);
  assert.equal(collator('en', { sensitivity: 'base' })('résumé', 'RESUME'), 0);
  assert.equal(collator('en', { sensitivity: 'accent' })('a', 'A'), 0);
  assert.notEqual(collator('en', { sensitivity: 'accent' })('a', 'á'), 0);
  assert.throws(() => collator('not a locale!'), /not a valid locale/);
});

test('scripts: single, mixed, and the allowed CJK combinations', () => {
  assert.deepEqual(scriptsOf('paypal-123'), ['Latin']);
  assert.deepEqual(scriptsOf('pаypal'), ['Cyrillic', 'Latin']);
  assert.equal(isMixedScript('pаypal'), true);
  assert.equal(isMixedScript('привет'), false);
  assert.equal(isMixedScript('東京タワーtokyo'), false, 'Japanese with Latin is normal');
  assert.equal(isMixedScript('東京한국'), false);
  assert.equal(isMixedScript('東京привет'), true);
  assert.equal(isMixedScript('abc-123_'), false, 'digits and punctuation are common');
  assert.deepEqual(scriptsOf('é'), ['Latin']);
});

test('skeletons: the classic look-alike attacks share the real name\'s skeleton', () => {
  const latin = 'paypal';
  const cyr = 'раураl';
  assert.notEqual(cyr, latin);
  assert.equal(skeleton(cyr), skeleton(latin));
  assert.ok(confusable('аpple', 'apple'));
  assert.ok(confusable('PAYPAL', 'paypal'));
  assert.ok(confusable('paypa1', 'paypal'), 'digit one for l');
  assert.ok(confusable('paypaI', 'paypal'), 'capital i for l');
  assert.ok(confusable('rnicrosoft', 'microsoft'), 'rn for m');
  assert.ok(confusable('ΑΒΕ', 'ABE'), 'Greek capitals');
  assert.ok(confusable('ｐａｙｐａｌ', 'paypal'), 'full-width');
  assert.ok(confusable('pay​pal', 'paypal'), 'zero-width space');
  assert.ok(!confusable('paypal', 'paypall'));
  assert.ok(!confusable('google', 'goggle'));
});

test('look-alike search finds the names a new one could impersonate, and not itself', () => {
  const existing = ['paypal', 'Alice', 'apple', 'bob'];
  assert.deepEqual(lookalikes('раураl', existing), ['paypal']);
  assert.deepEqual(lookalikes('paypal', existing), [], 'the same name is a duplicate, not a look-alike');
  assert.deepEqual(lookalikes('A1ice', existing), ['Alice']);
  assert.deepEqual(lookalikes('carol', existing), []);
});

test('identifier checks list every problem: invisible, direction controls, mixed scripts, spaces, length, marks', () => {
  assert.deepEqual(checkIdentifier('ana_silva'), []);
  assert.deepEqual(checkIdentifier('Ana', {}).length, 0);
  assert.deepEqual(checkIdentifier('').map((p) => p.code), ['empty']);
  assert.deepEqual(checkIdentifier('an​a').map((p) => p.code), ['invisible']);
  assert.deepEqual(checkIdentifier('an‮a').map((p) => p.code), ['bidi-control']);
  assert.deepEqual(checkIdentifier('pаypal').map((p) => p.code), ['mixed-script']);
  assert.deepEqual(checkIdentifier('éa').map((p) => p.code), ['not-normalised']);
  assert.deepEqual(checkIdentifier('a b').map((p) => p.code), ['whitespace']);
  assert.deepEqual(checkIdentifier('́a').map((p) => p.code), ['starts-with-mark']);
  assert.deepEqual(checkIdentifier('x'.repeat(65)).map((p) => p.code), ['too-long']);
  assert.deepEqual(checkIdentifier('x'.repeat(65), { maxGraphemes: 70 }), []);
  assert.deepEqual(checkIdentifier('\uE000').map((p) => p.code), ['unassigned-or-private']);
  assert.match(checkIdentifier('pаypal')[0]!.message, /Cyrillic, Latin/);
});

test('text of exactly a million code units is accepted, one more is refused', () => {
  assert.equal(normalise('x'.repeat(1_000_000)).length, 1_000_000);
  assert.throws(() => normalise('x'.repeat(1_000_001)), BadText);
});

test('truncate: a limit of one leaves only the ellipsis, and text that exactly fits is returned whole', () => {
  assert.equal(truncate('abc', 1), '…');
  assert.equal(truncate('abc', 3), 'abc');
  assert.equal(truncate('abc', 2), 'a…');
  assert.equal(truncate('abcd', 3, '...'), 'ab...');
  assert.throws(() => truncate('x', 1.5), /whole number/);
  assert.throws(() => truncate('x', Number.NaN), BadText);
});

test('an invalid locale is named in the message, but only its first forty characters', () => {
  assert.throws(() => collator('x'.repeat(100) + '!'), { message: `${JSON.stringify('x'.repeat(40))} is not a valid locale` });
  assert.throws(() => collator('not a locale!'), { message: '"not a locale!" is not a valid locale' });
});

test('characters of scripts nobody listed, and unassigned code points, are Other and still count as a script', () => {
  assert.deepEqual(scriptsOf('a͸'), ['Latin', 'Other']);
  assert.equal(isMixedScript('a͸'), true);
  assert.deepEqual(scriptsOf('͸'), ['Other']);
  assert.deepEqual(scriptsOf('12 -_'), [], 'digits and punctuation belong to no script');
});

test('UTS #39 highly restrictive: only the Japanese, Chinese and Korean combinations may mix with Han and Latin', () => {
  assert.equal(isMixedScript('ひらがなカタカナ'), false, 'Hiragana with Katakana');
  assert.equal(isMixedScript('日本ひらがなカタカナabc'), false, 'Japanese with Han and Latin');
  assert.equal(isMixedScript('ひらがな'), false);
  assert.equal(isMixedScript('ㄅㄆ漢'), false, 'Bopomofo with Han is Chinese');
  assert.equal(isMixedScript('abcㄅㄆ'), false, 'Bopomofo with Latin');
  assert.equal(isMixedScript('ㄅ漢abc'), false);
  assert.equal(isMixedScript('abc한국'), false, 'Hangul with Latin');
  assert.equal(isMixedScript('漢字abc한국'), false, 'Korean with Han and Latin');
  assert.equal(isMixedScript('ひらがな한국'), true, 'Hiragana with Hangul');
  assert.equal(isMixedScript('ㄅ한국'), true, 'Bopomofo with Hangul');
  assert.equal(isMixedScript('ㄅひらがな'), true, 'Bopomofo with Hiragana');
  assert.equal(isMixedScript('漢字привет'), true);
  assert.equal(isMixedScript('abcприvет'), true);
});

test('skeleton of plain text is that text, lower-cased, and the empty string stays empty', () => {
  assert.equal(skeleton(''), '');
  assert.equal(skeleton('abc'), 'abc');
  assert.equal(skeleton('AbC-9'), 'abc-9');
});

test('every listed look-alike letter has the skeleton of the Latin letter it imitates', () => {
  const cyrillicLower: [string, string][] = [['а', 'a'], ['с', 'c'], ['е', 'e'], ['о', 'o'], ['р', 'p'], ['х', 'x'], ['у', 'y'], ['і', 'i'], ['ј', 'j'], ['ѕ', 's'], ['ԁ', 'd'], ['һ', 'h'], ['ԛ', 'q'], ['ԝ', 'w'], ['ӏ', 'l']];
  const cyrillicCapital: [string, string][] = [['А', 'A'], ['В', 'B'], ['Е', 'E'], ['К', 'K'], ['М', 'M'], ['Н', 'H'], ['Р', 'P'], ['С', 'C'], ['Т', 'T'], ['Х', 'X'], ['У', 'Y'], ['Ј', 'J'], ['Ѕ', 'S']];
  const greek: [string, string][] = [['ο', 'o'], ['ν', 'v'], ['α', 'a'], ['ρ', 'p'], ['Α', 'A'], ['Β', 'B'], ['Ε', 'E'], ['Ζ', 'Z'], ['Η', 'H'], ['Κ', 'K'], ['Μ', 'M'], ['Ν', 'N'], ['Ρ', 'P'], ['Τ', 'T'], ['Χ', 'X'], ['Υ', 'Y']];
  const latin: [string, string][] = [['ı', 'i'], ['ɡ', 'g'], ['ǀ', 'l'], ['ᴏ', 'o'], ['ƅ', 'b'], ['ɑ', 'a']];
  for (const [fake, real] of [...cyrillicLower, ...cyrillicCapital, ...greek, ...latin]) {
    assert.notEqual(fake, real);
    assert.equal(skeleton(fake), skeleton(real), `${cps(fake)} should look like ${real}`);
    assert.ok(confusable(`my${fake}name`, `my${real}name`), `${cps(fake)} inside a name`);
  }
});

test('digits and bars that look like l, and the letter-pairs that imitate one letter', () => {
  assert.ok(confusable('a|ice', 'alice'), 'a bar for l');
  assert.ok(confusable('a1ice', 'alice'), 'one for l');
  assert.ok(confusable('aIice', 'alice'), 'capital i for l');
  assert.ok(confusable('O', '0'), 'letter O and zero');
  assert.ok(confusable('vvord', 'word'), 'vv for w');
  assert.ok(confusable('clog', 'dog'), 'cl for d');
  assert.ok(confusable('rnap', 'map'), 'rn for m');
  assert.equal(skeleton('vvclrn'), 'wdm');
  assert.ok(!confusable('vord', 'word'));
  assert.ok(!confusable('log', 'dog'));
  assert.ok(!confusable('rap', 'map'));
});

test('look-alike letters survive accents being split off: the mark stays, so a base letter alone is not the accented one', () => {
  assert.ok(!confusable('é', 'e'));
  assert.ok(confusable('é', 'é'), 'precomposed and combining are the same');
  assert.ok(confusable('аé', 'aé'), 'Cyrillic a before an accented e');
});

test('identifier problems come with a plain-language message', () => {
  assert.deepEqual(checkIdentifier(''), [{ code: 'empty', message: 'it is empty' }]);
  assert.deepEqual(checkIdentifier('x'.repeat(65)), [{ code: 'too-long', message: 'it is longer than 64 characters' }]);
  assert.deepEqual(checkIdentifier('x'.repeat(6), { maxGraphemes: 5 }), [{ code: 'too-long', message: 'it is longer than 5 characters' }]);
  assert.deepEqual(checkIdentifier('x'.repeat(64)), [], 'exactly the limit is fine');
  assert.deepEqual(checkIdentifier('x'.repeat(5), { maxGraphemes: 5 }), []);
  assert.deepEqual(checkIdentifier('e\u0301a'), [{ code: 'not-normalised', message: 'it is not in normalised form (NFC)' }]);
  assert.deepEqual(checkIdentifier('an\u202ea'), [{ code: 'bidi-control', message: 'it has text-direction controls' }]);
  assert.deepEqual(checkIdentifier('an\u200ba'), [{ code: 'invisible', message: 'it has characters that do not show' }]);
  assert.deepEqual(checkIdentifier('a b'), [{ code: 'whitespace', message: 'it has spaces or control characters' }]);
  assert.deepEqual(checkIdentifier('a\u0007b'), [{ code: 'whitespace', message: 'it has spaces or control characters' }]);
  assert.deepEqual(checkIdentifier('\uE000'), [{ code: 'unassigned-or-private', message: 'it has unassigned or private-use characters' }]);
  assert.deepEqual(checkIdentifier('\u0301a'), [{ code: 'starts-with-mark', message: 'it starts with a combining mark' }]);
  assert.deepEqual(checkIdentifier('p\u0430ypal').map((p) => p.message), ['it mixes scripts (Cyrillic, Latin), which is how look-alike names are made']);
});

test('a name with several problems lists them all, in a fixed order', () => {
  assert.deepEqual(checkIdentifier('\u0301e\u0301 a').map((p) => p.code), ['not-normalised', 'whitespace', 'starts-with-mark']);
  assert.deepEqual(checkIdentifier('\u0301\u200e a').map((p) => p.code), ['not-normalised', 'bidi-control', 'whitespace', 'starts-with-mark'].filter((c) => c !== 'not-normalised'));
  assert.deepEqual(checkIdentifier('p\u0430y\u200bpal ').map((p) => p.code), ['invisible', 'whitespace', 'mixed-script']);
});

test('case folding is per character: sigma folds to sigma wherever it stands, and capital sharp s folds to ss (regression)', () => {
  assert.equal(fold('ς'), 'σ', 'final sigma has the same fold as sigma, as in CaseFolding.txt');
  assert.equal(fold('ΟΔΟΣ'), 'οδοσ');
  assert.equal(fold('\u03bf\u03b4\u03cc\u03c2'), '\u03bf\u03b4\u03cc\u03c3');
  assert.equal(fold('ẞ'), 'ss', 'U+1E9E has the full fold ss');
  assert.equal(fold('Straẞe'), 'strasse');
  assert.ok(equalFolded('ẞ', 'ß'));
  assert.ok(equalFolded('ẞ', 'SS'));
  for (const [a, b] of [['ΟΣ', 'Α'], ['ΑΣ', ' ΑΣ'], ['Σ', 'Σ'], ['ΣΑΣ', 'Σ.']] as [string, string][]) assert.equal(fold(a + b), fold(a) + fold(b), `folding ${a}|${b} does not depend on what follows`);
  for (const s of ['ΟΣ', 'ẞ', 'İ', 'ǅ', 'ᾼ', 'ŉ', 'ﬃ', 'ς', 'Σ', 'ſ', 'ı']) assert.equal(fold(fold(s)), fold(s), `fold is idempotent on ${cps(s)}`);
});

test('case folding leaves the Turkic dotless i alone and splits dotted capital I into i and a combining dot (regression)', () => {
  assert.equal(cps(fold('ı')), '0131', 'the default fold has no entry for dotless i');
  assert.ok(!equalFolded('ı', 'i'));
  assert.equal(cps(fold('İ')), '0069 0307');
  assert.equal(fold('I'), 'i');
});

test('look-alike capitals O and I are the same as the Latin ones, and zero is the letter o (regression)', () => {
  const cyrillicO = '\u041e';
  const greekO = '\u039f';
  const cyrillicI = '\u0406';
  const greekIota = '\u0399';
  assert.ok(confusable(`G${cyrillicO}${cyrillicO}GLE`, 'GOOGLE'), 'Cyrillic capital O');
  assert.ok(confusable(`G${greekO}${greekO}GLE`, 'GOOGLE'), 'Greek capital omicron');
  assert.ok(confusable(`${cyrillicI}van`, 'Ivan'), 'Cyrillic capital I');
  assert.ok(confusable(`${greekIota}van`, 'Ivan'), 'Greek capital iota');
  assert.ok(confusable('g00gle', 'google'), 'zero for o');
  assert.ok(confusable('G00GLE', 'google'));
  assert.ok(confusable('GOOGLE', 'google'), 'case alone does not make names different');
  assert.ok(confusable('r00t', 'root'));
  assert.ok(confusable('0', 'o'));
  assert.ok(confusable('0', 'о'), 'zero and Cyrillic o');
  assert.ok(confusable('\u0456van', 'ivan'), 'Cyrillic small i is only an i');
  assert.ok(!confusable('Ivan', 'ivan'), 'capital i is an l-shape; small i is not');
  assert.deepEqual(lookalikes('g00gle', ['google', 'goggle']), ['google']);
  assert.equal(skeleton('G00GLE'), 'google');
});

test('every script with letters has its own name, so mixing two unlisted scripts is caught (regression)', () => {
  const table = 'Adlam:1E900 Ahom:11700 Anatolian_Hieroglyphs:14400 Arabic:0620 Armenian:0531 Avestan:10B00 Balinese:1B05 Bamum:A6A0 Bassa_Vah:16AD0 Batak:1BC0 Bengali:0980 Bhaiksuki:11C00 Bopomofo:3105 Brahmi:11003 Braille:2800 Buginese:1A00 Buhid:1740 Canadian_Aboriginal:1401 Carian:102A0 Caucasian_Albanian:10530 Chakma:11103 Cham:AA00 Cherokee:13A0 Chorasmian:10FB0 Coptic:03E2 Cuneiform:12000 Cypriot:10800 Cypro_Minoan:12F90 Cyrillic:0400 Deseret:10400 Devanagari:0904 Dives_Akuru:11900 Dogra:11800 Duployan:1BC00 Egyptian_Hieroglyphs:13000 Elbasan:10500 Elymaic:10FE0 Ethiopic:1200 Georgian:10A0 Glagolitic:2C00 Gothic:10330 Grantha:11305 Greek:0370 Gujarati:0A85 Gunjala_Gondi:11D60 Gurmukhi:0A05 Han:3005 Hangul:1100 Hanifi_Rohingya:10D00 Hanunoo:1720 Hatran:108E0 Hebrew:05D0 Hiragana:3041 Imperial_Aramaic:10840 Inscriptional_Pahlavi:10B60 Inscriptional_Parthian:10B40 Javanese:A984 Kaithi:11083 Kannada:0C80 Katakana:30A1 Kayah_Li:A90A Kharoshthi:10A00 Khitan_Small_Script:18B00 Khmer:1780 Khojki:11200 Khudawadi:112B0 Lao:0E81 Latin:00AA Lepcha:1C00 Limbu:1900 Linear_A:10600 Linear_B:10000 Lisu:A4D0 Lycian:10280 Lydian:10920 Mahajani:11150 Makasar:11EE0 Malayalam:0D04 Mandaic:0840 Manichaean:10AC0 Marchen:11C72 Masaram_Gondi:11D00 Medefaidrin:16E40 Meetei_Mayek:AAE0 Mende_Kikakui:1E800 Meroitic_Cursive:109A0 Meroitic_Hieroglyphs:10980 Miao:16F00 Modi:11600 Mongolian:1820 Mro:16A40 Multani:11280 Myanmar:1000 Nabataean:10880 Nandinagari:119A0 New_Tai_Lue:1980 Newa:11400 Nko:07CA Nushu:16FE1 Nyiakeng_Puachue_Hmong:1E100 Ogham:1681 Ol_Chiki:1C5A Old_Hungarian:10C80 Old_Italic:10300 Old_North_Arabian:10A80 Old_Permic:10350 Old_Persian:103A0 Old_Sogdian:10F00 Old_South_Arabian:10A60 Old_Turkic:10C00 Old_Uyghur:10F70 Oriya:0B05 Osage:104B0 Osmanya:10480 Pahawh_Hmong:16B00 Palmyrene:10860 Pau_Cin_Hau:11AC0 Phags_Pa:A840 Phoenician:10900 Psalter_Pahlavi:10B80 Rejang:A930 Runic:16A0 Samaritan:0800 Saurashtra:A882 Sharada:11183 Shavian:10450 Siddham:11580 SignWriting:1D800 Sinhala:0D85 Sogdian:10F30 Sora_Sompeng:110D0 Soyombo:11A50 Sundanese:1B83 Syloti_Nagri:A800 Syriac:0710 Tagalog:1700 Tagbanwa:1760 Tai_Le:1950 Tai_Tham:1A20 Tai_Viet:AA80 Takri:11680 Tamil:0B83 Tangsa:16A70 Tangut:16FE0 Telugu:0C05 Thaana:0780 Thai:0E01 Tibetan:0F00 Tifinagh:2D30 Tirhuta:11480 Toto:1E290 Ugaritic:10380 Vai:A500 Vithkuqi:10570 Wancho:1E2C0 Warang_Citi:118A0 Yezidi:10E80 Yi:A000 Zanabazar_Square:11A00';
  for (const entry of table.split(' ')) {
    const [name, hex] = entry.split(':') as [string, string];
    assert.deepEqual(scriptsOf(from(hex)), [name], `${hex} is ${name}`);
  }
  assert.equal(isMixedScript('தமிழ்বাংলা'), true, 'Tamil with Bengali');
  assert.equal(isMixedScript('தமிழ்'), false);
  assert.equal(isMixedScript('ꭰᎠ'), false, 'Cherokee alone');
  assert.deepEqual(scriptsOf('Ꭺa'), ['Cherokee', 'Latin']);
  assert.equal(isMixedScript('\u0378\u0379'), false, 'unassigned code points only');
});

test('a name with direction controls and invisible characters lists both problems (regression)', () => {
  assert.deepEqual(checkIdentifier('a\u202eb\u200bc').map((p) => p.code), ['bidi-control', 'invisible']);
  assert.deepEqual(checkIdentifier('a\u200eb').map((p) => p.code), ['bidi-control']);
  assert.deepEqual(checkIdentifier('a\u2066b').map((p) => p.code), ['bidi-control']);
  assert.deepEqual(checkIdentifier('a\u200db').map((p) => p.code), ['invisible']);
});

test('full UTS #39 confusables: mathematical bold/italic, Cherokee, and Armenian look-alikes', () => {
  assert.ok(confusable('\u{1D41A}pple', 'apple'), 'math bold a');
  assert.ok(confusable('\u13AApple', 'Apple'), 'Cherokee A');
  assert.ok(confusable('g\u0585ogle', 'google'), 'Armenian o');
});

test('Script_Extensions: Katakana prolonged sound mark and mixed-script detection', () => {
  assert.equal(isMixedScript('\u30AB\u30FC'), false, 'Katakana with prolonged sound mark');
  assert.equal(isMixedScript('\u30FC\u0430'), true, 'Script_Extensions catches Hira/Kana-only mark mixed with Cyrillic');
});
