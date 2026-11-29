import assert from 'node:assert/strict';
import { test } from 'node:test';
import { InvalidSlug, isValidSlug, NotFound, reserved, reservedReason, SlugRegistry, SlugTaken, slugify, transliterate, uniqueSlug } from './index.ts';

test('plain titles become lower-case words joined by hyphens', () => {
  assert.equal(slugify('Hello, World!'), 'hello-world');
  assert.equal(slugify('  --Foo__Bar--  '), 'foo-bar');
  assert.equal(slugify('One   two\tthree\nfour'), 'one-two-three-four');
  assert.equal(slugify('Version 2.0 (final)'), 'version-2-0-final');
  assert.equal(slugify("It's Bob’s book"), 'its-bobs-book', 'apostrophes vanish instead of splitting words');
  assert.equal(slugify('50% off & more'), '50-percent-off-and-more');
  assert.equal(slugify('Mix_of.separators/and\\slashes'), 'mix-of-separators-and-slashes');
  assert.equal(slugify('Hello World', { separator: '_' }), 'hello_world');
});

test('accents and special letters fold to ASCII', () => {
  assert.equal(slugify('Crème Brûlée à la Mode'), 'creme-brulee-a-la-mode');
  assert.equal(slugify('Straße'), 'strasse');
  assert.equal(slugify('København Ærø Œuvre'), 'kobenhavn-aero-oeuvre');
  assert.equal(slugify('Łódź Đà Nẵng'), 'lodz-da-nang');
  assert.equal(slugify('Þórr and Ðe'), 'thorr-and-de');
  assert.equal(slugify('Ｆｕｌｌｗｉｄｔｈ ①'), 'fullwidth-1', 'compatibility forms are folded');
  assert.equal(slugify('école'), 'ecole', 'combining accents too');
});

test('German umlauts are spelled out only when the locale asks', () => {
  assert.equal(slugify('Müller Böhm Äpfel'), 'muller-bohm-apfel');
  assert.equal(slugify('Müller Böhm Äpfel', { locale: 'de' }), 'mueller-boehm-aepfel');
  assert.equal(slugify('Müller', { locale: 'de-AT' }), 'mueller');
  assert.equal(slugify('Müller', { locale: 'sv' }), 'muller');
});

test('Cyrillic and Greek are romanised; other scripts are dropped or kept on request', () => {
  assert.equal(slugify('Москва — столица России'), 'moskva-stolitsa-rossii');
  assert.equal(slugify('Щука и Ёжик'), 'shchuka-i-yozhik');
  assert.equal(slugify('Ελληνικά'), 'ellinika');
  assert.equal(slugify('Άθηνα'), 'athina', 'Greek tonos is folded');
  assert.equal(slugify('日本語のタイトル'), 'n-a', 'nothing left, so the fallback');
  assert.equal(slugify('日本語のタイトル', { fallback: 'untitled' }), 'untitled');
  assert.equal(slugify('Tokyo 東京 2026'), 'tokyo-2026');
  assert.equal(slugify('Tokyo 東京 2026', { allowUnicode: true }), 'tokyo-東京-2026');
  assert.equal(slugify('Ελληνικά', { allowUnicode: true }), 'ellinika', 'a table beats keeping');
  assert.equal(slugify('Hello 😀 World 🎉'), 'hello-world', 'emoji are dropped');
  assert.equal(transliterate('Ж'), 'Zh');
});

test('long slugs are cut at a word boundary, and never leave a dangling separator', () => {
  assert.equal(slugify('alpha beta gamma delta', { maxLength: 12 }), 'alpha-beta');
  assert.equal(slugify('alpha beta gamma delta', { maxLength: 10 }), 'alpha-beta');
  assert.equal(slugify('alpha beta gamma delta', { maxLength: 11 }), 'alpha-beta', 'cut inside "gamma" falls back to the word before');
  assert.equal(slugify('alpha beta gamma', { maxLength: 16 }), 'alpha-beta-gamma');
  assert.equal(slugify('supercalifragilisticexpialidocious', { maxLength: 10 }), 'supercalif', 'one long word is cut inside it');
  assert.equal(slugify('x'.repeat(500)).length, 80);
  assert.throws(() => slugify('a', { separator: '/' }), InvalidSlug);
  assert.throws(() => slugify('a', { maxLength: 0 }), InvalidSlug);
  assert.equal(slugify('a'.repeat(20_000) + ' b', { maxLength: 5 }), 'aaaaa', 'huge titles are handled');
});

test('well-formed slugs are recognised', () => {
  for (const s of ['a', 'abc-def', 'a1-2b', '2026']) assert.equal(isValidSlug(s), true, s);
  for (const s of ['', 'A', '-a', 'a-', 'a--b', 'a b', 'a_b', 'é']) assert.equal(isValidSlug(s), false, s);
  assert.equal(isValidSlug('東京-2026', { allowUnicode: true }), true);
  assert.equal(isValidSlug('Tokyo', { allowUnicode: true }), false);
});

test('reserved words, device names and bare numbers are refused', () => {
  const r = reserved(['admin', 'API', 'new']);
  assert.match(reservedReason('admin', r)!, /reserved word/);
  assert.match(reservedReason('Api', r)!, /reserved word/, 'case does not matter');
  assert.match(reservedReason('con', r)!, /reserved word/, 'Windows device names');
  assert.match(reservedReason('2026', r)!, /only digits/);
  assert.equal(reservedReason('2026', reserved([], { numeric: false })), null);
  assert.match(reservedReason('_private', r)!, /dot or underscore/);
  assert.equal(reservedReason('administrator', r), null, 'a longer word is fine');
});

test('unique slugs count up, skip reserved names, and keep the suffix inside the length limit', async () => {
  const used = new Set(['hello', 'hello-2', 'hello-3']);
  assert.equal(await uniqueSlug('hello', (s) => used.has(s)), 'hello-4');
  assert.equal(await uniqueSlug('fresh', (s) => used.has(s)), 'fresh');
  assert.equal(await uniqueSlug('admin', () => false, { reserved: reserved(['admin']) }), 'admin-2');
  assert.equal(await uniqueSlug('2026', () => false, { reserved: reserved([]) }), '2026-2');
  const long = 'abcdefghij';
  const taken = new Set([long, 'abcdefgh-2']);
  assert.equal(await uniqueSlug(long, (s) => taken.has(s), { maxLength: 10 }), 'abcdefgh-3', 'the base is cut so the suffixed slug still fits');
  assert.equal(await uniqueSlug('abc-', () => false, { maxLength: 80 }), 'abc-', 'a base is used as given');
  assert.equal(await uniqueSlug('ab', async (s) => s === 'ab', { maxLength: 80 }), 'ab-2', 'the taken check may be asynchronous');
});

test('after the numbered tries a random suffix from the injected randomness is used', async () => {
  const taken = (s: string) => /^x(-\d+)?$/.test(s);
  const slug = await uniqueSlug('x', taken, { attempts: 5, random: () => 0.5 });
  assert.match(slug, /^x-[0-9a-z]{6}$/);
  assert.equal(slug, 'x-' + Math.floor(0.5 * 36 ** 6).toString(36).padStart(6, '0'));
  await assert.rejects(uniqueSlug('x', taken, { attempts: 5 }), /no randomness/);
  await assert.rejects(uniqueSlug('x', () => true, { attempts: 2, random: () => 0.1 }), SlugTaken);
});

test('a record keeps its slug when its title changes; two titles never share a slug in one scope', async () => {
  const reg = new SlugRegistry({ reserved: reserved(['admin']) });
  assert.equal(await reg.assign('p1', 'post', 'Hello World'), 'hello-world');
  assert.equal(await reg.assign('p2', 'post', 'Hello World'), 'hello-world-2');
  assert.equal(await reg.assign('c1', 'category', 'Hello World'), 'hello-world', 'other scopes are separate');
  assert.equal(await reg.assign('p3', 'post', 'Admin'), 'admin-2');
  await assert.rejects(reg.assign('p1', 'post', 'Again'), SlugTaken, 'a record gets one slug');
  assert.equal(reg.get('p1')!.slug, 'hello-world');
  assert.deepEqual(reg.resolve('post', 'HELLO-WORLD'), { kind: 'current', id: 'p1', slug: 'hello-world' }, 'case-insensitive lookup');
  assert.equal(reg.resolve('post', 'nothing'), null);
});

test('renaming leaves a redirect from the old slug, and nobody else can take the old name', async () => {
  const reg = new SlugRegistry();
  await reg.assign('p1', 'post', 'Hello World');
  await reg.assign('p2', 'post', 'Other');
  const r = reg.rename('p1', 'Greetings Earth');
  assert.deepEqual(r, { slug: 'greetings-earth', redirect: { from: 'hello-world', to: 'greetings-earth' } });
  assert.deepEqual(reg.resolve('post', 'hello-world'), { kind: 'redirect', id: 'p1', from: 'hello-world', to: 'greetings-earth' });
  assert.throws(() => reg.rename('p2', 'hello-world'), SlugTaken, 'the old name still belongs to p1');
  assert.equal(await reg.assign('p3', 'post', 'Hello World'), 'hello-world-2', 'a new record does not take it either');
  reg.rename('p1', 'third-name');
  assert.deepEqual(reg.resolve('post', 'hello-world'), { kind: 'redirect', id: 'p1', from: 'hello-world', to: 'third-name' }, 'no chain: the old name points at the newest slug');
  assert.deepEqual(reg.resolve('post', 'greetings-earth'), { kind: 'redirect', id: 'p1', from: 'greetings-earth', to: 'third-name' });
  assert.deepEqual(reg.rename('p1', 'third-name'), { slug: 'third-name', redirect: null });
});

test('renaming back reclaims an old slug; releasing frees it; removing frees everything', async () => {
  const reg = new SlugRegistry();
  await reg.assign('p1', 'post', 'First');
  reg.rename('p1', 'second');
  reg.rename('p1', 'first');
  assert.deepEqual(reg.get('p1')!.history, ['first', 'second'].slice(1), 'first is current again and is no longer an old name');
  assert.deepEqual(reg.resolve('post', 'first'), { kind: 'current', id: 'p1', slug: 'first' });
  assert.equal(reg.release('post', 'second'), true);
  assert.equal(reg.release('post', 'second'), false);
  assert.equal(reg.resolve('post', 'second'), null);
  await reg.assign('p2', 'post', 'Second');
  assert.equal(reg.get('p2')!.slug, 'second', 'a released name can be used');
  assert.equal(reg.remove('p1'), true);
  assert.equal(reg.resolve('post', 'first'), null);
  assert.equal(reg.remove('p1'), false);
  assert.throws(() => reg.rename('nope', 'x'), NotFound);
});

test('renaming to a reserved word is refused; the old-name list is capped', async () => {
  const reg = new SlugRegistry({ reserved: reserved(['admin']), historyLimit: 2 });
  await reg.assign('p1', 'post', 'a1');
  assert.throws(() => reg.rename('p1', 'Admin'), InvalidSlug);
  for (const n of ['a2', 'a3', 'a4']) reg.rename('p1', n);
  assert.deepEqual(reg.get('p1')!.history, ['a2', 'a3']);
  assert.equal(reg.resolve('post', 'a1'), null, 'the oldest fell off the list and is free');
  assert.equal(reg.resolve('post', 'a3')?.kind, 'redirect');
});

test('the registry saves and restores exactly, and a bad snapshot is refused', async () => {
  const reg = new SlugRegistry();
  await reg.assign('p1', 'post', 'One');
  await reg.assign('p2', 'post', 'Two');
  reg.rename('p1', 'uno');
  const snap = reg.snapshot();
  const back = SlugRegistry.restore(snap);
  assert.deepEqual(back.snapshot(), snap);
  assert.deepEqual(back.resolve('post', 'one'), { kind: 'redirect', id: 'p1', from: 'one', to: 'uno' });
  assert.throws(() => SlugRegistry.restore([...snap, { id: 'p9', scope: 'post', slug: 'two', history: [] }]), SlugTaken);
  assert.throws(() => SlugRegistry.restore([{ id: 'a', scope: 's', slug: 'x', history: ['y'] }, { id: 'b', scope: 's', slug: 'y', history: [] }]), SlugTaken);
});

test('errors carry their name and a message that says what went wrong', async () => {
  const invalid = new InvalidSlug('a/b', 'because');
  assert.equal(invalid.name, 'InvalidSlug');
  assert.equal(invalid.message, '"a/b" cannot be used as a slug: because');
  const taken = new SlugTaken('x', 'post');
  assert.equal(taken.name, 'SlugTaken');
  assert.equal(taken.message, 'the slug "x" is already used in post');
  const missing = new NotFound('p9');
  assert.equal(missing.name, 'NotFound');
  assert.equal(missing.message, 'there is no record p9 in the slug registry');
  const reg = new SlugRegistry();
  await reg.assign('p1', 'post', 'One');
  await assert.rejects(reg.assign('p1', 'post', 'Two'), { name: 'SlugTaken', message: 'the slug "one" is already used in record p1' });
});

test('every letter in the folding table has its spelling', () => {
  assert.equal(transliterate('ßẞæÆœŒøØđĐðÐþÞłŁħĦıİĳĲŋŊŧŦſ'), 'ssSSaeAEoeOEoOdDdDthTHlLhHiIijIJngNGtTs');
  assert.equal(transliterate('äöüÄÖÜ', { locale: 'de' }), 'aeoeueAeOeUe');
  assert.equal(transliterate('äöüÄÖÜ'), 'aouAOU');
});

test('symbols are given words, and the copyright marks vanish into a space', () => {
  for (const [symbol, word] of [['&', 'and'], ['@', 'at'], ['%', 'percent'], ['+', 'plus'], ['€', 'euro'], ['£', 'pound'], ['$', 'dollar'], ['¥', 'yen']] as const) {
    assert.equal(slugify(`a${symbol}b`), `a-${word}-b`, symbol);
    assert.equal(transliterate(symbol), ` ${word} `, symbol);
  }
  assert.equal(slugify('a©b®c™d'), 'a-b-c-d');
  assert.equal(transliterate('©®™'), '   ');
});

test('the whole Cyrillic alphabet is romanised, capitals keep a capital first letter, the signs vanish', () => {
  const table: [string, string][] = [
    ['а', 'a'], ['б', 'b'], ['в', 'v'], ['г', 'g'], ['д', 'd'], ['е', 'e'], ['ё', 'yo'], ['ж', 'zh'], ['з', 'z'], ['и', 'i'], ['й', 'y'], ['к', 'k'], ['л', 'l'], ['м', 'm'], ['н', 'n'],
    ['о', 'o'], ['п', 'p'], ['р', 'r'], ['с', 's'], ['т', 't'], ['у', 'u'], ['ф', 'f'], ['х', 'kh'], ['ц', 'ts'], ['ч', 'ch'], ['ш', 'sh'], ['щ', 'shch'], ['ъ', ''], ['ы', 'y'], ['ь', ''],
    ['э', 'e'], ['ю', 'yu'], ['я', 'ya'], ['і', 'i'], ['ї', 'yi'], ['є', 'ye'], ['ґ', 'g'], ['ў', 'u'], ['ј', 'j'], ['љ', 'lj'], ['њ', 'nj'], ['ћ', 'c'], ['џ', 'dz'],
  ];
  for (const [cyr, latin] of table) {
    assert.equal(transliterate(cyr), latin, cyr);
    assert.equal(transliterate(cyr.toUpperCase()), latin ? latin[0]!.toUpperCase() + latin.slice(1) : '', cyr.toUpperCase());
  }
});

test('the whole Greek alphabet is romanised, with or without accents and capitals', () => {
  const table: [string, string][] = [
    ['α', 'a'], ['β', 'v'], ['γ', 'g'], ['δ', 'd'], ['ε', 'e'], ['ζ', 'z'], ['η', 'i'], ['θ', 'th'], ['ι', 'i'], ['κ', 'k'], ['λ', 'l'], ['μ', 'm'], ['ν', 'n'], ['ξ', 'x'], ['ο', 'o'],
    ['π', 'p'], ['ρ', 'r'], ['σ', 's'], ['ς', 's'], ['τ', 't'], ['υ', 'y'], ['φ', 'f'], ['χ', 'ch'], ['ψ', 'ps'], ['ω', 'o'],
  ];
  for (const [grk, latin] of table) {
    assert.equal(transliterate(grk), latin, grk);
    assert.equal(transliterate(grk.toUpperCase()), latin[0]!.toUpperCase() + latin.slice(1), grk.toUpperCase());
  }
  assert.equal(transliterate('Ά'), 'A');
  assert.equal(transliterate('ά'), 'a');
});

test('what the tables do not cover is dropped, or kept only when asked, whole characters at a time', () => {
  assert.equal(transliterate('a😀b'), 'a b', 'emoji become a space');
  assert.equal(transliterate('😀', { keepUnicode: true }), ' ', 'not a letter or digit, so not kept');
  assert.equal(transliterate('東京'), '  ');
  assert.equal(transliterate('東京', { keepUnicode: true }), '東京');
  assert.equal(transliterate('٣', { keepUnicode: true }), '٣', 'digits of other scripts');
  assert.equal(transliterate('٣'), ' ');
  assert.equal(transliterate('㈱', { keepUnicode: true }), '(株)', 'a character that unfolds to several is folded piece by piece');
  assert.equal(transliterate('㈱'), '( )');
  assert.equal(slugify('㈱ x', { allowUnicode: true }), '株-x');
  assert.equal(transliterate('한', { keepUnicode: true }).normalize('NFC'), '한');
  assert.equal(transliterate('ﬁne ǆ'), 'fine dz', 'a character may fold to several letters');
  assert.equal(transliterate('\u0301'), '', 'a lone accent is nothing');
  assert.equal(transliterate('\u0301', { keepUnicode: true }), '');
});

test('with allowUnicode the vowel signs of Indic scripts stay with their letters, accents on Latin letters still fold', () => {
  assert.equal(slugify('हिन्दी भाषा', { allowUnicode: true }), 'हिन्दी-भाषा');
  assert.equal(transliterate('कि', { keepUnicode: true }), 'कि');
  assert.equal(slugify('x\u0301y Café', { allowUnicode: true }), 'xy-cafe');
  assert.equal(slugify('हé', { allowUnicode: true }), 'हe', 'a letter after a kept letter is folded like any other');
  assert.equal(slugify('हx\u0301', { allowUnicode: true }), 'हx', 'an accent belongs to the letter just before it, which here is Latin');
  assert.equal(slugify('हिन्दी'), 'n-a', 'without it the script is dropped');
});

test('slugging a slug gives the same slug, for every script mode', () => {
  for (const title of ['Hello World', 'Tokyo 東京 2026', 'İstanbul', 'ŉ', 'Ǣ µ', 'ﬁne ﬂow', 'Ａ１', 'हिन्दी भाषा', 'ΑΒΓ Ὀδυσσεύς', "It's ʼn", 'ʹ', 'カー', 'x\u0301y', 'ǅ', '한국어']) {
    for (const allowUnicode of [false, true]) {
      const once = slugify(title, { allowUnicode });
      assert.equal(slugify(once, { allowUnicode }), once, `${title} / ${allowUnicode}`);
      assert.equal(slugify(title, { allowUnicode, maxLength: 5 }), slugify(slugify(title, { allowUnicode, maxLength: 5 }), { allowUnicode, maxLength: 5 }), `${title} cut`);
    }
  }
  assert.equal(slugify('Ǣ µ'), 'ae-m');
  assert.equal(slugify('Ǣ µ', { allowUnicode: true }), 'ae-m', 'letters that fold to a table letter are folded');
  assert.equal(slugify('ŉ', { allowUnicode: true }), 'n', 'an apostrophe that appears only after folding is removed too');
});

test('everything slugify returns with allowUnicode is a well-formed slug', () => {
  for (const title of ['ʹ', 'カー', 'ʰ x', 'ᴬ', 'ǅ', 'Ω', 'हिन्दी', '東京', '٣']) {
    const slug = slugify(title, { allowUnicode: true });
    assert.equal(slug === 'n-a' || isValidSlug(slug, { allowUnicode: true }), true, `${title} -> ${slug}`);
  }
});

test('slug options are checked, and the fallback cannot smuggle in a path', () => {
  assert.throws(() => slugify('a', { separator: '--' }), /separator must be one of/);
  assert.throws(() => slugify('a', { separator: '' }), InvalidSlug);
  assert.throws(() => slugify('a', { separator: 'A' }), InvalidSlug);
  assert.throws(() => slugify('a', { separator: ' ' }), InvalidSlug);
  assert.throws(() => slugify('a', { separator: '\n' }), InvalidSlug);
  assert.throws(() => slugify('a', { maxLength: 0 }), { name: 'InvalidSlug', message: '"" cannot be used as a slug: maxLength must be at least 1' });
  assert.throws(() => slugify('a', { maxLength: Number.NaN }), InvalidSlug);
  assert.equal(slugify('abc', { maxLength: 1 }), 'a');
  for (const separator of ['_', '.', '~', '-', '0', 'x']) assert.equal(slugify('a b', { separator }), `a${separator}b`);
  for (const fallback of ['../etc', 'a/b', 'a\\b', '', '..', '.', '.hidden', 'a\u202eb', 'a\u0000b', 'a b', 'A', '-x', 'é']) {
    assert.throws(() => slugify('!!!', { fallback }), InvalidSlug, JSON.stringify(fallback));
  }
  assert.equal(slugify('!!!', { fallback: 'page_1.draft~2' }), 'page_1.draft~2');
  assert.throws(() => slugify('real', { fallback: '../etc' }), InvalidSlug, 'a bad fallback is refused even when it would not be used');
});

test('a title longer than 10,000 characters is cut before anything else, whatever maxLength allows', () => {
  assert.equal(slugify('a'.repeat(20_000) + ' b', { maxLength: 50_000 }).length, 10_000);
  assert.equal(slugify('a'.repeat(10_000) + 'b', { maxLength: 50_000 }), 'a'.repeat(10_000));
  assert.equal(slugify('a'.repeat(9_998) + ' b', { maxLength: 50_000 }), 'a'.repeat(9_998) + '-b');
  assert.equal(slugify('a'.repeat(9_999) + ' b', { maxLength: 50_000 }), 'a'.repeat(9_999), 'the 10,001st character is the first one lost');
  assert.equal(slugify('a'.repeat(10_000), { maxLength: 50_000 }).length, 10_000);
});

test('cutting at a word boundary also works for separators that are letters or digits', () => {
  assert.equal(slugify('x x x x', { separator: 'x', maxLength: 3 }), 'xxx', 'nothing but separators: the first characters are kept');
  assert.equal(slugify('a x b', { separator: 'x', maxLength: 2 }), 'a', 'the cut ends on the separator and the next character is one too: the separator is dropped');
  assert.equal(slugify('abc def ghi', { separator: '.', maxLength: 8 }), 'abc.def');
  assert.equal(slugify('abc def ghi', { separator: '~', maxLength: 8 }), 'abc~def');
  assert.equal(slugify('abc def ghi', { separator: '_', maxLength: 7 }), 'abc_def');
});

test('which slugs are well-formed holds for every script class', () => {
  const u = { allowUnicode: true };
  for (const s of ['é', 'é-ü', '東京', '東京-東京', '٣', 'a-٣', 'हिन्दी', 'a-हि', 'ab-東京-2026', 'カー', 'a-カー', 'ʰ', 'x-ʰ']) assert.equal(isValidSlug(s, u), true, s);
  for (const s of ['', '-', 'É', 'a-É', 'a-B', 'Aa', 'aB', 'a--b', '-a', 'a-', 'a b', 'a_b', 'a-b-', 'a/b', 'a\u202eb', 'a\u200bb', 'a.b', '東京 ']) assert.equal(isValidSlug(s, u), false, JSON.stringify(s));
  assert.equal(isValidSlug('a-b-c'), true);
  assert.equal(isValidSlug('東京'), false, 'without allowUnicode only ASCII');
});

test('every Windows device name and the other built-in reserved names are refused', () => {
  const r = reserved([]);
  for (const w of ['con', 'prn', 'aux', 'nul', 'com1', 'com2', 'com3', 'com4', 'lpt1', 'lpt2', 'lpt3', 'index', 'null', 'undefined', 'favicon-ico', 'robots-txt']) {
    assert.match(reservedReason(w, r)!, /reserved word/, w);
    assert.match(reservedReason(w.toUpperCase(), r)!, /reserved word/, w.toUpperCase());
  }
  assert.match(reservedReason('.hidden', r)!, /dot or underscore/);
  assert.match(reservedReason('..', r)!, /dot or underscore/);
  assert.equal(reservedReason('trailing.', r), null, 'only a leading dot matters');
  assert.equal(reservedReason('trailing_', r), null);
});

test('unsafe bases are refused: separators, dot segments, control and invisible characters', async () => {
  for (const base of ['', '.', '..', 'a/b', '../x', 'a\\b', 'a\u0000b', 'a\u202eb', 'a\u200bb', 'a b', 'a\u2028b', 'a\u2029b', 'a\ue000b', 'a\ud800b', 'a\uffffb']) {
    await assert.rejects(uniqueSlug(base, () => false), InvalidSlug, JSON.stringify(base));
  }
  assert.equal(await uniqueSlug('fine.name', () => false), 'fine.name');
});

test('a base longer than the limit is cut, a suffix always fits, and no cut leaves a dangling or doubled separator', async () => {
  assert.equal(await uniqueSlug('abcdefghij', () => false, { maxLength: 5 }), 'abcde');
  assert.equal(await uniqueSlug('abcdefg.hij', (s) => s === 'abcdefg.hi', { maxLength: 10, separator: '.' }), 'abcdefg.2', 'cut at the dot, the dot dropped, then the suffix');
  assert.equal(await uniqueSlug('abcdefg-hij', (s) => s === 'abcdefg-hi', { maxLength: 10 }), 'abcdefg-2');
  assert.equal(await uniqueSlug('abc', (s) => s === 'abc', { maxLength: 3 }), 'a-2');
  const tooSmall = () => true;
  await assert.rejects(uniqueSlug('abc', tooSmall, { maxLength: 2, random: () => 0.1 }), SlugTaken, 'no suffix fits in two characters');
  await assert.rejects(uniqueSlug('abc', tooSmall, { maxLength: 1, random: () => 0.1 }), SlugTaken);
  await assert.rejects(uniqueSlug('abc', (s) => s === 'ab', { maxLength: 2, random: () => 0.1 }), SlugTaken, 'an empty slug is never made from a base that is too long for any suffix');
  const seen: string[] = [];
  await uniqueSlug('abcdefgh', (s) => { seen.push(s); return s === 'abcdefgh'; }, { maxLength: 3 }).catch(() => {});
  assert.equal(seen.every((s) => [...s].length <= 3), true, 'no candidate is ever longer than the limit');
  const random = await uniqueSlug('a-bcdef', (s) => s === 'a-bcdef', { maxLength: 9, attempts: 0, random: () => 0.5 });
  assert.equal(random, 'a-' + Math.floor(0.5 * 36 ** 6).toString(36).padStart(6, '0'), 'the random suffix fits the limit and follows one separator');
  assert.equal(await uniqueSlug('ab', (s) => s === 'ab', { attempts: 0, random: () => 0 }), 'ab-000000', 'the random part is zero-padded to six');
  assert.equal(await uniqueSlug('ab', (s) => s === 'ab', { attempts: 0, random: () => 0.00001 }), 'ab-000gsn');
});

test('the separator and length limit of uniqueSlug are checked like those of slugify', async () => {
  for (const separator of ['/', '\\', '', '--', ' ', 'A', '\u202e']) await assert.rejects(uniqueSlug('a', () => true, { separator }), /separator must be one of/, JSON.stringify(separator));
  for (const maxLength of [0, -1, Number.NaN]) await assert.rejects(uniqueSlug('a', () => false, { maxLength }), InvalidSlug);
  assert.equal(await uniqueSlug('a', (s) => s === 'a', { separator: '_' }), 'a_2');
  assert.equal(await uniqueSlug('a', (s) => s === 'a', { separator: '0' }), 'a02');
  assert.equal(await uniqueSlug('a', () => false, { maxLength: 1 }), 'a');
});

test('exactly `attempts` numbered tries are made, then exactly twenty random ones', async () => {
  const numbered = new Set(['x', 'x-2', 'x-3', 'x-4', 'x-5', 'x-6']);
  const slug = await uniqueSlug('x', (s) => numbered.has(s), { attempts: 5, random: () => 0.25 });
  assert.equal(slug, 'x-' + Math.floor(0.25 * 36 ** 6).toString(36).padStart(6, '0'), 'x-7 is the sixth try and is not made');
  const tried: string[] = [];
  await assert.rejects(uniqueSlug('x', (s) => { tried.push(s); return true; }, { attempts: 3, random: () => 0.1 }), { name: 'SlugTaken', message: 'the slug "x" is already used in every attempt' });
  assert.equal(tried.length, 1 + 3 + 20);
  let calls = 0;
  await assert.rejects(uniqueSlug('x', () => true, { attempts: 1, random: () => { calls += 1; return 0.1; } }), SlugTaken);
  assert.equal(calls, 20);
});

test('isTaken can leave one record out, for its own name and for its old names', async () => {
  const reg = new SlugRegistry();
  await reg.assign('p1', 'post', 'Alpha');
  reg.rename('p1', 'beta');
  await reg.assign('p2', 'post', 'Gamma');
  assert.equal(reg.isTaken('post', 'beta'), true);
  assert.equal(reg.isTaken('post', 'beta', 'p1'), false, 'p1 may keep its own slug');
  assert.equal(reg.isTaken('post', 'beta', 'p2'), true);
  assert.equal(reg.isTaken('post', 'alpha'), true, 'an old name is still held');
  assert.equal(reg.isTaken('post', 'alpha', 'p1'), false);
  assert.equal(reg.isTaken('post', 'alpha', 'p2'), true);
  assert.equal(reg.isTaken('post', 'ALPHA'), true, 'case does not matter');
  assert.equal(reg.isTaken('category', 'alpha'), false);
});

test('taking an old name back drops only that name from the history; releasing drops only the one named', async () => {
  const reg = new SlugRegistry();
  await reg.assign('p1', 'post', 'a');
  reg.rename('p1', 'b');
  reg.rename('p1', 'c');
  assert.deepEqual(reg.get('p1')!.history, ['a', 'b']);
  reg.rename('p1', 'a');
  assert.deepEqual(reg.get('p1')!.history, ['b', 'c'], 'a is current again; b and c stay as old names');
  assert.equal(reg.resolve('post', 'b')?.kind, 'redirect');
  assert.equal(reg.resolve('post', 'c')?.kind, 'redirect');
  reg.rename('p1', 'd');
  assert.deepEqual(reg.get('p1')!.history, ['b', 'c', 'a']);
  assert.equal(reg.release('post', 'C'), true, 'release ignores case');
  assert.deepEqual(reg.get('p1')!.history, ['b', 'a']);
  assert.equal(reg.resolve('post', 'b')?.kind, 'redirect');
  assert.equal(reg.resolve('post', 'a')?.kind, 'redirect');
  assert.equal(reg.resolve('post', 'c'), null);
  assert.equal(reg.release('post', 'd'), false, 'a current slug is not an old name');
  assert.equal(reg.release('category', 'b'), false, 'other scopes are separate');
});

test('a saved registry with an unsafe slug or old slug is refused', () => {
  for (const bad of ['../x', 'a/b', 'a\\b', '..', '', 'a\u202eb', 'a\u0000b']) {
    assert.throws(() => SlugRegistry.restore([{ id: 'a', scope: 's', slug: bad, history: [] }]), InvalidSlug, JSON.stringify(bad));
    assert.throws(() => SlugRegistry.restore([{ id: 'a', scope: 's', slug: 'ok', history: [bad] }]), InvalidSlug, `history ${JSON.stringify(bad)}`);
  }
  assert.deepEqual(SlugRegistry.restore([{ id: 'a', scope: 's', slug: 'ok', history: ['old'] }]).resolve('s', 'old'), { kind: 'redirect', id: 'a', from: 'old', to: 'ok' });
});

test('every precomposed Greek letter folds like its bare base letter, in every case, locale and mode', () => {
  const modes = [{}, { allowUnicode: true }, { locale: 'de' }, { locale: 'de-AT', allowUnicode: true }];
  let accented = 0;
  for (const [lo, hi] of [[0x370, 0x3ff], [0x1f00, 0x1fff]] as const) {
    for (let cp = lo; cp <= hi; cp++) {
      const ch = String.fromCodePoint(cp);
      const base = ch.normalize('NFD').replace(/\p{M}/gu, '');
      if (base === ch || !/^\p{Script=Greek}+$/u.test(base) || /[^\p{L}]/u.test(base)) continue;
      accented++;
      for (const o of modes) {
        assert.equal(transliterate(ch, o), transliterate(base, o), `U+${cp.toString(16)} ${JSON.stringify(o)}`);
        assert.equal(slugify(`x ${ch} y`, o), slugify(`x ${base} y`, o), `U+${cp.toString(16)} slug ${JSON.stringify(o)}`);
      }
    }
  }
  assert.ok(accented > 200, `only ${accented} accented Greek letters were checked`);
  assert.equal(transliterate('Άέήίόύώ'), 'Aeiioyo');
  assert.equal(transliterate('ΐΰ ϊϋ ΪΫ'), 'iy iy IY');
  assert.equal(transliterate('Ὰ ᾼ ᾳ ῼ'), 'A A a O');
  assert.equal(slugify('Ὀδυσσεύς ΟΔΟΣ ὁδός', { locale: 'de' }), 'odysseys-odos-odos');
});
