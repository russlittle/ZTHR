import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TooLong, TrigramIndex, allowedEdits, damerauLevenshtein, jaro, jaroWinkler, levenshtein, metaphone, normalise, osa, similarity, soundex, suggest, tokenSet, tokenSort, trigramSimilarity, trigrams } from './index.ts';

const close = (a: number, b: number, eps = 0.0001) => assert.ok(Math.abs(a - b) < eps, `${a} is not within ${eps} of ${b}`);

test('Levenshtein: the textbook cases', () => {
  assert.equal(levenshtein('kitten', 'sitting'), 3);
  assert.equal(levenshtein('flaw', 'lawn'), 2);
  assert.equal(levenshtein('', 'abc'), 3);
  assert.equal(levenshtein('abc', ''), 3);
  assert.equal(levenshtein('same', 'same'), 0);
  assert.equal(levenshtein('Saturday', 'Sunday'), 3);
  assert.equal(levenshtein('😀a', '😀b'), 1, 'counts characters, not code units');
});

test('Levenshtein with a cut-off stops early and reports "more than max"', () => {
  assert.equal(levenshtein('kitten', 'sitting', 3), 3);
  assert.equal(levenshtein('kitten', 'sitting', 2), 3);
  assert.equal(levenshtein('abcdef', 'uvwxyz', 1), 2);
  assert.equal(levenshtein('a', 'abcdefgh', 2), 3);
});

test('the transposition cases that separate OSA from true Damerau-Levenshtein', () => {
  assert.equal(levenshtein('ca', 'abc'), 3);
  assert.equal(osa('ca', 'abc'), 3);
  assert.equal(damerauLevenshtein('ca', 'abc'), 2);
  assert.equal(damerauLevenshtein('teh', 'the'), 1);
  assert.equal(osa('teh', 'the'), 1);
  assert.equal(damerauLevenshtein('abcd', 'acbd'), 1);
  assert.equal(damerauLevenshtein('kitten', 'sitting'), 3);
  assert.equal(damerauLevenshtein('', ''), 0);
  assert.equal(damerauLevenshtein('abc', ''), 3);
});

test('Jaro and Jaro-Winkler published examples', () => {
  close(jaro('MARTHA', 'MARHTA'), 0.9444);
  close(jaroWinkler('MARTHA', 'MARHTA'), 0.9611);
  close(jaro('DIXON', 'DICKSONX'), 0.7667);
  close(jaroWinkler('DIXON', 'DICKSONX'), 0.8133);
  assert.equal(jaro('', ''), 1);
  assert.equal(jaro('abc', ''), 0);
  assert.equal(jaro('abc', 'xyz'), 0);
  assert.equal(jaroWinkler('same', 'same'), 1);
});

test('trigrams follow pg_trgm: two spaces before each word, one after', () => {
  assert.deepEqual([...trigrams('word')].sort(), ['  w', ' wo', 'ord', 'rd ', 'wor']);
  assert.deepEqual([...trigrams('cat dog')].sort(), ['  c', '  d', ' ca', ' do', 'at ', 'cat', 'dog', 'og ']);
  assert.deepEqual([...trigrams('Cat, DOG!')].sort(), [...trigrams('cat dog')].sort(), 'punctuation and case do not matter');
});

test('pg_trgm documentation values: similarity(word, two words) is 0.36363636', () => {
  close(trigramSimilarity('word', 'two words'), 0.36363636, 1e-7);
  assert.equal(trigramSimilarity('same', 'SAME'), 1);
  assert.equal(trigramSimilarity('abc', 'xyz'), 0);
  assert.equal(trigramSimilarity('', ''), 1);
});

test('Soundex: the standard vectors', () => {
  const v: [string, string][] = [['Robert', 'R163'], ['Rupert', 'R163'], ['Rubin', 'R150'], ['Ashcraft', 'A261'], ['Ashcroft', 'A261'], ['Tymczak', 'T522'], ['Pfister', 'P236'], ['Honeyman', 'H555'], ['Lee', 'L000'], ['Gutierrez', 'G362'], ['Jackson', 'J250']];
  for (const [w, k] of v) assert.equal(soundex(w), k, w);
  assert.equal(soundex(''), '');
  assert.equal(soundex('123'), '');
  assert.equal(soundex('Müller'), soundex('Muller'));
});

test('Metaphone: silent letters, ph, th, sh, and the sounds that share a key', () => {
  assert.equal(metaphone('Knight'), 'NT');
  assert.equal(metaphone('Phone'), 'FN');
  assert.equal(metaphone('Wright'), 'RT');
  assert.equal(metaphone('Shaw'), 'X');
  assert.equal(metaphone('Thing'), '0NK');
  assert.equal(metaphone('Xavier'), 'SFR');
  assert.equal(metaphone('Smith'), metaphone('Smyth'));
  assert.equal(metaphone('Science'), 'SNS');
  assert.equal(metaphone(''), '');
});

test('token sort: the same words in another order; token set: extra words do not hurt', () => {
  assert.equal(tokenSort('Smith, John', 'John Smith'), 1);
  assert.equal(tokenSort('new york mets', 'mets new york'), 1);
  assert.equal(tokenSet('John Smith', 'Smith, John Q. Public'), 1);
  assert.ok(tokenSet('John Smith', 'Jane Doe') < 0.4);
  assert.ok(tokenSort('John Smith', 'Jon Smith') > 0.85);
  assert.equal(tokenSet('', ''), 1);
});

test('similarity ignores case, accents and punctuation', () => {
  assert.equal(similarity('Café Münster', 'cafe  munster!'), 1);
  assert.equal(normalise('Straße—Nr. 5'), 'strasse nr 5');
  close(similarity('kitten', 'sitting'), 1 - 3 / 7);
  assert.equal(similarity('', ''), 1);
  assert.equal(similarity('abc', 'xyz'), 0);
});

test('the trigram index finds candidates ranked best first, and updates on change and removal', () => {
  const ix = new TrigramIndex();
  for (const [id, t] of [['1', 'Acme Corporation'], ['2', 'Acme Corp.'], ['3', 'Globex Industries'], ['4', 'Initech']] as const) ix.add(id, t);
  assert.equal(ix.size, 4);
  const hits = ix.search('acme corp', { threshold: 0.3 });
  assert.deepEqual(hits.map((h) => h.id), ['2', '1']);
  assert.equal(hits[0]!.score, 1);
  assert.deepEqual(ix.search('globex', { threshold: 0.3 }).map((h) => h.id), ['3']);
  assert.deepEqual(ix.search('zzzz'), []);
  ix.add('2', 'Totally Different');
  assert.deepEqual(ix.search('acme corp', { threshold: 0.3 }).map((h) => h.id), ['1']);
  ix.remove('1');
  assert.deepEqual(ix.search('acme corp', { threshold: 0.3 }), []);
  assert.equal(ix.search('industries', { limit: 1 }).length, 1);
});

test('allowed edits grow with the length of the word', () => {
  assert.deepEqual([3, 4, 6, 7, 10, 11].map(allowedEdits), [0, 1, 1, 2, 2, 3]);
});

test('suggestions: the typo, the swap, the prefix and the sound-alike are found and explained', () => {
  const names = ['Catherine', 'Katherine', 'Kathryn', 'Cathedral', 'Robert', 'Rupert', 'Smith', 'Smythe'];
  const s = suggest('Katharine', names);
  assert.equal(s[0]!.text, 'Katherine');
  assert.match(s[0]!.why.join(), /1 edit away/);
  assert.ok(s.some((x) => x.text === 'Catherine'));
  assert.ok(!s.some((x) => x.text === 'Robert'));
  assert.equal(suggest('Robrt', names)[0]!.text, 'Robert');
  assert.equal(suggest('Rbert', names)[0]!.text, 'Robert');
  assert.deepEqual(suggest('smith', names, { limit: 1 }).map((x) => [x.text, x.score]), [['Smith', 1]]);
  assert.ok(suggest('Smyth', names).some((x) => x.text === 'Smythe'));
  const pre = suggest('cathe', names);
  assert.ok(pre.map((x) => x.text).includes('Cathedral'));
  assert.match(pre.find((x) => x.text === 'Cathedral')!.why.join(), /starts with/);
});

test('suggestions: exact after folding scores 1, duplicates are not repeated, nothing is returned below the threshold', () => {
  assert.deepEqual(suggest('CAFÉ', ['cafe', 'cafe']), [{ text: 'cafe', score: 1, why: ['same after ignoring case, accents and punctuation'] }]);
  assert.deepEqual(suggest('qwerty', ['banana', 'orange']), []);
  assert.ok(suggest('qwerty', ['banana'], { threshold: 0 }).length === 1);
  assert.deepEqual(suggest('x', []), []);
});

test('suggestions with names in another order and with extras', () => {
  const r = suggest('smith john', ['John Smith', 'Jane Smith', 'Johnson']);
  assert.equal(r[0]!.text, 'John Smith');
  assert.match(r[0]!.why.join(), /different order/);
});

test('oversized input is refused before it can cost quadratic time', () => {
  const big = 'a'.repeat(10_001);
  assert.throws(() => levenshtein(big, 'a'), TooLong);
  assert.throws(() => damerauLevenshtein('a', big), TooLong);
  assert.throws(() => osa(big, big), TooLong);
  assert.throws(() => jaro(big, 'a'), TooLong);
  assert.throws(() => normalise(big), TooLong);
  assert.throws(() => similarity(big, 'a'), TooLong);
});

// ------------------------------------------------------------------------------------------------------------
// Independent references: the textbook definitions written the slow, obvious way, to compare the fast versions to.

function refLevenshtein(a: string, b: string): number {
  const x = Array.from(a);
  const y = Array.from(b);
  const memo = new Int32Array((x.length + 1) * (y.length + 1)).fill(-1);
  const go = (i: number, j: number): number => {
    if (i === 0) return j;
    if (j === 0) return i;
    const k = i * (y.length + 1) + j;
    const hit = memo[k]!;
    if (hit >= 0) return hit;
    const v = Math.min(go(i - 1, j) + 1, go(i, j - 1) + 1, go(i - 1, j - 1) + (x[i - 1] === y[j - 1] ? 0 : 1));
    memo[k] = v;
    return v;
  };
  return go(x.length, y.length);
}

function refOsa(a: string, b: string): number {
  const x = Array.from(a);
  const y = Array.from(b);
  const memo = new Int32Array((x.length + 1) * (y.length + 1)).fill(-1);
  const go = (i: number, j: number): number => {
    if (i === 0) return j;
    if (j === 0) return i;
    const k = i * (y.length + 1) + j;
    const hit = memo[k]!;
    if (hit >= 0) return hit;
    let v = Math.min(go(i - 1, j) + 1, go(i, j - 1) + 1, go(i - 1, j - 1) + (x[i - 1] === y[j - 1] ? 0 : 1));
    if (i > 1 && j > 1 && x[i - 1] === y[j - 2] && x[i - 2] === y[j - 1]) v = Math.min(v, go(i - 2, j - 2) + 1);
    memo[k] = v;
    return v;
  };
  return go(x.length, y.length);
}

/**
 * True Damerau-Levenshtein as a shortest path: insert, delete, replace or swap two neighbours, any number of times.
 * One search from `a` finds the distance to every string of up to `maxLength` characters, so a whole list of
 * targets shares it; a shortest path never needs to pass through a string longer than the longer of its two ends.
 */
function refDamerauFrom(a: string, alphabet: string[], maxLength: number): Map<string, number> {
  const dist = new Map<string, number>([[a, 0]]);
  let frontier = [a];
  for (let depth = 1; frontier.length > 0; depth++) {
    const next: string[] = [];
    for (const s of frontier) {
      const c = Array.from(s);
      const out: string[] = [];
      for (let i = 0; i <= c.length; i++) for (const l of alphabet) out.push([...c.slice(0, i), l, ...c.slice(i)].join(''));
      for (let i = 0; i < c.length; i++) {
        out.push([...c.slice(0, i), ...c.slice(i + 1)].join(''));
        for (const l of alphabet) if (l !== c[i]) out.push([...c.slice(0, i), l, ...c.slice(i + 1)].join(''));
        if (i + 1 < c.length) out.push([...c.slice(0, i), c[i + 1]!, c[i]!, ...c.slice(i + 2)].join(''));
      }
      for (const o of out) if (!dist.has(o) && Array.from(o).length <= maxLength) (dist.set(o, depth), next.push(o));
    }
    frontier = next;
  }
  return dist;
}

function refJaro(a: string, b: string): number {
  const x = Array.from(a);
  const y = Array.from(b);
  if (!x.length && !y.length) return 1;
  if (!x.length || !y.length) return 0;
  const window = Math.max(0, Math.floor(Math.max(x.length, y.length) / 2) - 1);
  const taken = y.map(() => false);
  const fromX: string[] = [];
  x.forEach((c, i) => {
    for (let j = Math.max(0, i - window); j <= Math.min(y.length - 1, i + window); j++) {
      if (!taken[j] && y[j] === c) {
        taken[j] = true;
        fromX.push(c);
        break;
      }
    }
  });
  const fromY = y.filter((_, j) => taken[j]);
  const m = fromX.length;
  if (m === 0) return 0;
  const half = fromX.filter((c, k) => c !== fromY[k]).length / 2;
  return (m / x.length + m / y.length + (m - half) / m) / 3;
}

// A small deterministic generator, so a failure can be reproduced.
function rng(seed: number) {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32);
}
const words = (n: number, seed: number, alphabet: string[], maxLen: number) => {
  const r = rng(seed);
  return Array.from({ length: n }, () => Array.from({ length: Math.floor(r() * (maxLen + 1)) }, () => alphabet[Math.floor(r() * alphabet.length)]!).join(''));
};

test('the edit distances agree with the textbook definitions on many small strings', () => {
  const alphabet = ['a', 'b', 'c', '😀'];
  const ws = [...words(60, 7, alphabet, 6), 'ab', 'ba', 'abc', 'acb', 'ca', 'abcd', 'badc', 'aaa', ''];
  for (const a of ws) {
    for (const b of ws) {
      const d = refLevenshtein(a, b);
      assert.equal(levenshtein(a, b), d, `levenshtein ${a} ${b}`);
      assert.equal(osa(a, b), refOsa(a, b), `osa ${a} ${b}`);
      if (d <= 2) assert.equal(levenshtein(a, b, 2), d, `levenshtein cut at 2: ${a} ${b}`);
      else assert.ok(levenshtein(a, b, 2) >= 3, `levenshtein cut at 2: ${a} ${b}`);
    }
  }
});

test('true Damerau-Levenshtein is the shortest path of inserts, deletes, replacements and neighbour swaps', () => {
  const alphabet = ['a', 'b', 'c'];
  const ws = [...new Set([...words(34, 11, alphabet, 5), 'ca', 'abc', 'ab', 'ba', 'a', '', 'acb', 'bca'])];
  const longest = Math.max(...ws.map((w) => w.length));
  for (const a of ws) {
    const dist = refDamerauFrom(a, alphabet, longest);
    for (const b of ws) assert.equal(damerauLevenshtein(a, b), dist.get(b), `${a} -> ${b}`);
  }
  assert.equal(damerauLevenshtein('a', 'bcd'), 3, 'the last column of the table counts');
  assert.equal(damerauLevenshtein('abc', 'xyz'), 3);
  assert.equal(damerauLevenshtein('😀a', 'a😀'), 1, 'a swap of two characters, one of them an emoji');
});

test('Jaro agrees with the definition, with matches only inside the window', () => {
  const ws = [...words(70, 3, ['a', 'b', 'c', 'd'], 12), 'abcdefgh', 'habcdefg', 'xxxxxxxa', 'axxxxxxx', 'ab', 'ba'];
  for (const a of ws) for (const b of ws) close(jaro(a, b), refJaro(a, b), 1e-12);
  assert.equal(jaro('xxxxxxxa', 'axxxxxxx') < 1, true);
  close(jaro('abcdefgh', 'habcdefg'), refJaro('abcdefgh', 'habcdefg'), 1e-12);
});

test('Jaro and Jaro-Winkler stay inside [0,1] and Jaro does not depend on the order of the arguments', () => {
  const ws = words(80, 5, ['a', 'b', 'c'], 9);
  for (const a of ws) {
    for (const b of ws) {
      const j = jaro(a, b);
      assert.ok(j >= 0 && j <= 1, `${a} ${b} ${j}`);
      close(j, jaro(b, a), 1e-12);
      const w = jaroWinkler(a, b);
      assert.ok(w >= j - 1e-12 && w <= 1 + 1e-12, `${a} ${b} ${w}`);
    }
  }
});

test('the Winkler bonus counts at most four shared characters', () => {
  close(jaroWinkler('abcdefgh', 'abcdefxx'), jaro('abcdefgh', 'abcdefxx') + 4 * 0.1 * (1 - jaro('abcdefgh', 'abcdefxx')));
  close(jaroWinkler('abcd', 'abxx'), jaro('abcd', 'abxx') + 2 * 0.1 * (1 - jaro('abcd', 'abxx')));
  close(jaroWinkler('a', 'a b'), jaro('a', 'a b') + 1 * 0.1 * (1 - jaro('a', 'a b')));
  assert.equal(jaroWinkler('xbcd', 'abcd'), jaro('xbcd', 'abcd'), 'no shared start, no bonus');
});

test('defect: a Jaro-Winkler scale is held to what keeps the score inside [0,1]', () => {
  assert.ok(jaroWinkler('abcd', 'abce', 0.5) <= 1);
  assert.equal(jaroWinkler('abcd', 'abce', 0.5), jaroWinkler('abcd', 'abce', 0.25));
  assert.equal(jaroWinkler('abcd', 'abce', -1), jaro('abcd', 'abce'), 'a negative scale is no bonus, not a penalty');
  assert.equal(jaroWinkler('abcd', 'abce', Number.NaN), jaro('abcd', 'abce'));
  close(jaroWinkler('abcd', 'abce', 0.2), jaro('abcd', 'abce') + 3 * 0.2 * (1 - jaro('abcd', 'abce')));
});

test('defect: the cut-off never reports more than max + 1', () => {
  const ws = words(40, 17, ['a', 'b', 'c'], 8);
  for (const a of ws) for (const b of ws) for (const m of [0, 1, 2, 3]) assert.equal(levenshtein(a, b, m), Math.min(refLevenshtein(a, b), m + 1), `${a} ${b} ${m}`);
});

test('the cut-off is exact at its edge', () => {
  assert.equal(levenshtein('abc', 'abd', 1), 1);
  assert.equal(levenshtein('ab', 'ba', 2), 2);
  assert.equal(levenshtein('abc', 'abcd', 1), 1, 'a length difference equal to max is allowed');
  assert.equal(levenshtein('abc', 'abcde', 1), 2);
  assert.equal(levenshtein('abc', 'xyz', 0), 1);
  assert.equal(levenshtein('same', 'same', 0), 0);
  assert.equal(levenshtein('', 'abc', 3), 3);
  assert.equal(levenshtein('abc', '', 3), 3);
  assert.equal(levenshtein('', 'abcd', 3), 4);
  assert.equal(levenshtein('abcdef', 'ghijkl', 2), 3, 'far apart: max + 1, not the true distance of 6');
  assert.equal(levenshtein('abcdefgh', 'bcdefghi', 3), 2);
});

test('the limits: 10,000 characters are accepted, 10,001 refused, in either argument and in every function', () => {
  const ok = 'a'.repeat(10_000);
  const big = 'a'.repeat(10_001);
  assert.equal(levenshtein(ok, ''), 10_000);
  assert.equal(levenshtein('', ok), 10_000);
  assert.equal(osa(ok, ''), 10_000);
  assert.equal(osa('', ok), 10_000);
  assert.equal(damerauLevenshtein(ok, ''), 10_000);
  assert.equal(damerauLevenshtein('', ok), 10_000);
  assert.equal(jaro(ok, ''), 0);
  assert.equal(jaro('', ok), 0);
  assert.equal(normalise(ok), ok);
  for (const f of [levenshtein, osa, damerauLevenshtein, jaro] as const) {
    assert.throws(() => f(big, ''), TooLong);
    assert.throws(() => f('', big), TooLong);
    assert.throws(() => f(big, ok), TooLong);
    assert.throws(() => f(ok, big), TooLong);
  }
  assert.throws(() => normalise(big), TooLong);
  assert.throws(() => normalise(big), /10,000 characters/);
  assert.throws(() => jaroWinkler(big, 'a'), TooLong);
  assert.throws(() => trigrams(big), TooLong);
});

test('defect: two long strings are refused before the table gets big, and strings that mostly match are cheap', () => {
  const a = 'ab'.repeat(3_000);
  const b = 'ba'.repeat(3_000);
  for (const f of [levenshtein, osa, damerauLevenshtein]) assert.throws(() => f(a, b), TooLong, f.name);
  const t = Date.now();
  const x = `${'x'.repeat(9_000)}one${'y'.repeat(900)}`;
  const y = `${'x'.repeat(9_000)}two${'y'.repeat(900)}`;
  assert.equal(levenshtein(x, y), 3);
  assert.equal(osa(x, y), 3);
  assert.equal(damerauLevenshtein(x, y), 3);
  assert.ok(Date.now() - t < 2_000, `took ${Date.now() - t} ms`);
  const edge = 'ab'.repeat(2_500);
  assert.equal(levenshtein(edge, 'ba'.repeat(2_500)), 2, 'exactly 25 million cells is still allowed');
});

test('similarity, token scores and trigram similarity are symmetric and stay inside [0,1]', () => {
  const ws = words(40, 21, ['a', 'b', 'c', ' ', 'é'], 10);
  for (const a of ws) {
    for (const b of ws) {
      for (const f of [similarity, tokenSort, tokenSet, trigramSimilarity]) {
        const v = f(a, b);
        assert.ok(v >= 0 && v <= 1, `${f.name}(${JSON.stringify(a)}, ${JSON.stringify(b)}) = ${v}`);
        close(v, f(b, a), 1e-12);
      }
    }
  }
});

test('defect: accents fold in scripts that have accents, but a mark that is part of a letter stays', () => {
  assert.equal(normalise('Ångström'), 'angstrom');
  assert.equal(normalise('Ελλάς'), 'ελλας');
  assert.equal(normalise('Привет, Мир'), 'привет мир');
  assert.equal(normalise('İstanbul'), 'istanbul');
  assert.equal(normalise('é̂'), 'e', 'stacked marks go together');
  assert.notEqual(normalise('कि'), normalise('की'), 'two Hindi syllables are not one');
  assert.equal(normalise('कि'), 'कि');
  assert.equal(normalise('ที่'), 'ที่');
  assert.notEqual(normalise('が'), normalise('か'), 'voiced and unvoiced kana differ');
  assert.equal(normalise('́abc'), 'abc', 'a mark with nothing to sit on is dropped');
  assert.equal(normalise('1́'), '1');
  assert.ok(similarity('कि', 'की') < 1);
  assert.equal(normalise('ﬁne'), 'fine', 'compatibility forms are unfolded');
});

test('defect: texts made only of symbols are not all "the same"', () => {
  assert.equal(similarity('😀', '😀'), 1);
  assert.equal(similarity('😀', '😎'), 0);
  assert.equal(normalise('❤️'), normalise('❤'));
  assert.deepEqual(suggest('😀', ['😎', '😀']).map((s) => s.text), ['😀']);
  assert.equal(normalise('a, b…c'), 'a b c', 'punctuation still becomes a single space');
});

test('defect: a trigram index keeps an entry when an update is refused, and limits mean what they say', () => {
  const ix = new TrigramIndex();
  ix.add('1', 'Acme Corporation');
  assert.throws(() => ix.add('1', 'x'.repeat(10_001)), TooLong);
  assert.equal(ix.size, 1);
  assert.deepEqual(ix.search('acme corporation').map((h) => h.id), ['1']);
  ix.add('2', 'Acme Corp');
  ix.add('3', 'Acme Corporate');
  assert.equal(ix.search('acme corp', { threshold: 0, limit: 0 }).length, 0, 'a limit of zero is none');
  assert.equal(ix.search('acme corp', { threshold: 0, limit: -1 }).length, 0);
  assert.equal(ix.search('acme corp', { threshold: 0, limit: 2 }).length, 2);
  assert.equal(ix.search('acme corp', { threshold: 0, limit: 2.9 }).length, 2);
  assert.equal(ix.search('acme corp', { threshold: 0 }).length, 3);
  assert.equal(ix.search('acme corp', { threshold: 0, limit: Infinity }).length, 3);
  assert.equal(suggest('acme', ['acme corp', 'acme inc'], { limit: 0 }).length, 0);
  assert.equal(suggest('acme', ['acme corp', 'acme inc'], { limit: 1 }).length, 1);
});

test('defect: ties are ordered by code units, the same on every machine', () => {
  const ix = new TrigramIndex();
  for (const id of ['b', 'B', 'a', 'A', 'é', 'z']) ix.add(id, 'same text');
  assert.deepEqual(ix.search('same text').map((h) => h.id), ['A', 'B', 'a', 'b', 'z', 'é']);
  assert.deepEqual(suggest('x', ['zeta', 'Alpha', 'alpha'], { threshold: 0 }).map((s) => s.text).sort(), ['Alpha', 'alpha', 'zeta']);
  assert.deepEqual(suggest('same', ['same ', 'Same', 'SAME'], { threshold: 0 }).map((s) => s.text), ['SAME', 'Same', 'same ']);
});

test('the trigram index: a search needs a score at the threshold, and removal leaves nothing behind', () => {
  const ix = new TrigramIndex();
  ix.add('1', 'Acme Corporation');
  ix.add('2', 'Acme Corp.');
  assert.deepEqual(ix.search('acme corp', { threshold: 1 }).map((h) => h.id), ['2'], 'a score equal to the threshold counts');
  assert.deepEqual(ix.search('acme corp', { threshold: 0.9 }).map((h) => h.id), ['2'], 'a lower score does not');
  const lower = ix.search('acme corp', { threshold: 0 }).find((h) => h.id === '1')!;
  assert.equal(lower.score, 0.5);
  assert.deepEqual(ix.search('acme corp', { threshold: 0.5 }).map((h) => h.id), ['2', '1'], 'a score equal to the threshold counts');
  assert.deepEqual(ix.search('acme corp', { threshold: 0.51 }).map((h) => h.id), ['2']);
  assert.equal(lower.text, 'Acme Corporation');
  ix.remove('1');
  ix.remove('2');
  ix.remove('never added');
  assert.equal(ix.size, 0);
  const inner = ix as unknown as { postings: Map<string, Set<string>>; grams: Map<string, Set<string>>; texts: Map<string, string> };
  assert.equal(inner.postings.size, 0, 'no empty posting lists stay behind');
  assert.equal(inner.grams.size, 0);
  assert.equal(inner.texts.size, 0);
  ix.add('x', 'abc');
  ix.add('x', 'abc');
  assert.equal(ix.size, 1, 'adding an id again replaces it');
});

test('trigrams: words are separated by spaces, and an empty or blank text has none', () => {
  assert.equal(trigrams('').size, 0);
  assert.equal(trigrams('  ,, ').size, 0);
  assert.deepEqual([...trigrams('a  b')].sort(), ['  a', '  b', ' a ', ' b ']);
  assert.equal(trigramSimilarity('', 'abc'), 0);
  assert.equal(trigramSimilarity('abc', ''), 0);
  assert.equal(trigramSimilarity('abc', 'abcd'), 0.5);
  assert.equal(trigramSimilarity('😀', '😀'), 1);
});

test('Soundex: every code letter, the H and W rule, and a short name padded', () => {
  const v: [string, string][] = [['Bob', 'B100'], ['Fay', 'F000'], ['Pip', 'P100'], ['Viv', 'V100'], ['Cox', 'C200'], ['Gig', 'G200'], ['Jak', 'J200'], ['Kit', 'K300'], ['Quin', 'Q500'], ['Sax', 'S200'], ['Zed', 'Z300'], ['Dot', 'D300'], ['Lil', 'L400'], ['Mom', 'M500'], ['Nan', 'N500'], ['Ray', 'R000'], ['Rory', 'R600'], ['Ashcraft', 'A261'], ['Washington', 'W252'], ['Wu', 'W000'], ['Euler', 'E460'], ['Burroughs', 'B620'], ['Lukasiewicz', 'L222'], ['A', 'A000'], ['aeiou', 'A000'], ['Hhh', 'H000']];
  for (const [w, k] of v) assert.equal(soundex(w), k, w);
  assert.equal(soundex('  r o b e r t  '), 'R163');
  assert.equal(soundex('robert'), 'R163');
  assert.equal(soundex('ROBERT'), 'R163');
  assert.equal(soundex('Robert3'), 'R163');
  assert.equal(soundex('Bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'), 'B000');
  assert.equal(soundex('Abcdefghijklmnopqrstuvwxyz').length, 4);
});

test('defect: Metaphone keeps an H that begins a word, or that sits before a vowel and after a vowel', () => {
  assert.equal(metaphone('Hello'), 'HL');
  assert.equal(metaphone('Hilbert'), 'HLBRT');
  assert.equal(metaphone('Hat'), 'HT');
  assert.equal(metaphone('Ahoy'), 'AH');
  assert.equal(metaphone('Behave'), 'BHF');
  assert.equal(metaphone('Hugh'), 'HF');
  assert.equal(metaphone('Hello'), metaphone('Hallo'));
  assert.notEqual(metaphone('Hello'), metaphone('Ello'));
});

test('Metaphone: the rules, word by word', () => {
  const v: [string, string][] = [
    // beginnings
    ['Aeon', 'EN'], ['Gnome', 'NM'], ['Knee', 'N'], ['Pneumonia', 'NMN'], ['Wrap', 'RP'], ['Xerox', 'SRKS'], ['Which', 'WX'], ['Whale', 'WL'], ['Wax', 'WKS'], ['Yellow', 'YL'], ['Yes', 'YS'], ['Ocean', 'OSN'],
    // B
    ['Bomb', 'BM'], ['Bombs', 'BMBS'], ['Cab', 'KB'], ['Number', 'NMBR'], ['Climb', 'KLM'], ['Lamb', 'LM'], ['Dumb', 'TM'],
    // C
    ['Cat', 'KT'], ['City', 'ST'], ['Cycle', 'SKL'], ['Cease', 'SS'], ['Science', 'SNS'], ['Social', 'SXL'], ['Special', 'SPXL'], ['Church', 'XRX'], ['Christ', 'KRST'], ['Check', 'XK'], ['Machine', 'MXN'], ['Success', 'SKSS'], ['Accident', 'AKSTNT'], ['Action', 'AKXN'], ['Back', 'BK'], ['Mick', 'MK'], ['Quick', 'KK'], ['Ace', 'AS'], ['Sci', 'S'],
    // D, G
    ['Dodge', 'TJ'], ['Edge', 'EJ'], ['Badge', 'BJ'], ['Dog', 'TK'], ['Dodgy', 'TJ'], ['Adg', 'ATK'], ['Gem', 'JM'], ['Giant', 'JNT'], ['Gin', 'JN'], ['Get', 'JT'], ['Doggy', 'TK'], ['Egg', 'EK'], ['Ghost', 'KST'], ['Ghoul', 'KL'], ['Light', 'LT'], ['Night', 'NT'], ['Laugh', 'LF'], ['Cough', 'KF'], ['Sign', 'SN'], ['Signed', 'SNT'], ['Signing', 'SKNNK'], ['Signs', 'SKNS'], ['Ought', 'OT'], ['Tough', 'TF'],
    // other letters
    ['Phone', 'FN'], ['Pharaoh', 'FR'], ['Pip', 'PP'], ['Quiz', 'KS'], ['Shaw', 'X'], ['Mash', 'MX'], ['Vision', 'FXN'], ['Nation', 'NXN'], ['Patient', 'PTNT'], ['Thing', '0NK'], ['Bath', 'B0'], ['Method', 'M0T'], ['Anthem', 'AN0M'], ['Asthma', 'ASTM'], ['Match', 'MX'], ['Catch', 'KX'], ['Watch', 'WX'], ['Vase', 'FS'], ['Buzz', 'BS'], ['Jazz', 'JS'], ['Zoo', 'S'], ['Fox', 'FKS'], ['Wow', 'W'], ['Cow', 'K'], ['Kick', 'KK'], ['Ankh', 'ANK'],
  ];
  for (const [w, k] of v) assert.equal(metaphone(w), k, w);
  assert.equal(metaphone('hello world'), metaphone('HelloWorld'), 'only letters count');
  assert.equal(metaphone('12'), '');
});

test('token sort and token set: each of the three pairings and the empty cases', () => {
  assert.equal(tokenSort('b a', 'a b'), 1);
  assert.equal(tokenSort('a b', 'b a x'), similarity('a b', 'a b x'));
  assert.equal(tokenSort('x', ''), 0);
  assert.equal(tokenSort('', ''), 1);
  assert.equal(tokenSet('', 'abc'), 0);
  assert.equal(tokenSet('abc', ''), 0);
  assert.equal(tokenSet('a b', 'a b'), 1);
  assert.equal(tokenSet('b a c', 'c a'), 1, 'one text is the common words plus extras');
  assert.equal(tokenSet('c a', 'b a c'), 1);
  close(tokenSet('alpha beta gamma', 'alpha beta delta'), Math.max(similarity('alpha beta', 'alpha beta gamma'), similarity('alpha beta', 'alpha beta delta'), similarity('alpha beta gamma', 'alpha beta delta')));
  assert.equal(tokenSet('alpha beta', 'gamma delta'), similarity('alpha beta', 'delta gamma'), 'nothing in common: the two sorted texts are compared');
  assert.equal(tokenSet('one', 'one two three four five'), 1);
  assert.equal(tokenSet('one two', 'three'), tokenSet('three', 'one two'));
});

test('suggestions: the score is the best of the signals, each with its own weight', () => {
  const one = (q: string, c: string, o = { threshold: 0 }) => suggest(q, [c], o)[0]!;
  assert.equal(one('cathe', 'cathedral').score, 0.861, 'prefix: 0.75 + 0.2 * (5 / 9)');
  assert.equal(one('ca', 'cat').score, 0.883, 'two characters typed are enough for a prefix');
  assert.deepEqual(one('ca', 'cat').why, ['starts with what was typed']);
  assert.deepEqual(one('c', 'cat').why, [], 'one character is not a prefix');
  assert.equal(one('martha', 'marhta').score, 0.865, 'Jaro-Winkler at 0.9');
  assert.equal(one('john smith', 'smith john').score, 1);
  assert.equal(one('john smith', 'smith john q public').score, 0.931, 'token set at 0.95, then 0.98');
  assert.equal(one('abc', 'xyz').score, 0);
  assert.equal(one('abcd', 'abce').score, 0.795);
  assert.equal(one('abcdefghi', 'XbcXefXhX').score, 0.3, 'many edits and no trigram in common: capped at 0.3');
  assert.equal(one('abcdefghi', 'XbcXefXhX', { threshold: 0.31 }) as unknown, undefined);
  assert.equal(one('abcdefghi', 'abcdefghX').score > 0.8, true, 'few edits are not capped');
  assert.equal(one('abc', 'abd').score < 0.8, true);
});

test('suggestions: each reason is given when it holds and not when it does not', () => {
  const why = (q: string, c: string) => suggest(q, [c], { threshold: 0 })[0]!.why;
  assert.deepEqual(why('abcd', 'abce'), ['1 edit away']);
  assert.deepEqual(why('abcdefg', 'abcdxfx'), ['2 edits away', 'sounds alike (A123)']);
  assert.deepEqual(why('abc', 'abd'), [], 'three letters allow no edits');
  assert.deepEqual(why('abcd', 'wxyz'), []);
  assert.deepEqual(why('abcd', 'abcdwxyz'), ['starts with what was typed', 'sounds alike (A123)']);
  assert.deepEqual(why('abc', 'abcd'), ['starts with what was typed', 'trigram similarity 0.50']);
  assert.ok(why('abcde', 'abcdx').includes('same words, different order or extras'), 'a token score of exactly 0.8 counts');
  assert.deepEqual(why('abcd', 'abxx'), []);
  assert.deepEqual(why('robert', 'rupert'), ['sounds alike (R163)']);
  assert.deepEqual(why('robert smith', 'robert').filter((w) => w.startsWith('sounds')), [], 'two words in the query: no sound-alike');
  assert.deepEqual(why('robert', 'robert smith').filter((w) => w.startsWith('sounds')), [], 'two words in the candidate: no sound-alike');
  assert.deepEqual(why('123', '456'), [], 'no letters, no sound');
  assert.deepEqual(why('', '!!'), ['same after ignoring case, accents and punctuation']);
});

test('suggestions: a query of two edits in seven letters is plausible, three in nine is not', () => {
  assert.equal(allowedEdits(9), 2);
  assert.ok(suggest('abcdefgh', ['abcdefxx']).length === 1);
  assert.equal(suggest('abcdefghi', ['XbcXefXhX']).length, 0);
});
