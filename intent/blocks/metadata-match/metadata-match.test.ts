import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MatchBook, MatchError, ProviderDown, RateLimited, TwinProvider, comparable, rank, score, DEFAULT_THRESHOLDS, type Candidate, type Query, type TwinRecord } from './index.ts';

const CATALOGUE: TwinRecord[] = [
  { provider: 'x', id: 'm1', kind: 'movie', title: 'The Matrix', year: 1999, creators: ['Lana Wachowski', 'Lilly Wachowski'], runtimeMin: 136, popularity: 0.9, externalIds: { imdb: 'tt0133093' }, fields: { overview: 'A hacker learns the truth.' } },
  { provider: 'x', id: 'm2', kind: 'movie', title: 'The Matrix Reloaded', year: 2003, creators: ['Lana Wachowski'], runtimeMin: 138 },
  { provider: 'x', id: 'm3', kind: 'movie', title: 'The Matrix Revolutions', year: 2003, runtimeMin: 129 },
  { provider: 'x', id: 'm4', kind: 'movie', title: 'Matrix', year: 1993 },
  { provider: 'x', id: 'a1', kind: 'movie', title: 'Alien', year: 1979, creators: ['Ridley Scott'] },
  { provider: 'x', id: 'a2', kind: 'movie', title: 'Aliens', year: 1986, creators: ['James Cameron'] },
  { provider: 'x', id: 'a3', kind: 'movie', title: 'Alien 3', year: 1992, creators: ['David Fincher'] },
  { provider: 'x', id: 'a4', kind: 'movie', title: 'Alien: Resurrection', year: 1997 },
  { provider: 'x', id: 'h1', kind: 'movie', title: 'Heat', year: 1995, creators: ['Michael Mann'] },
  { provider: 'x', id: 'h2', kind: 'movie', title: 'Heat', year: 1986, creators: ['Dick Richards'] },
  { provider: 'x', id: 'am', kind: 'movie', title: 'Amélie', aliases: ["Le Fabuleux Destin d'Amélie Poulain"], year: 2001 },
  { provider: 'x', id: 'b1', kind: 'album', title: 'Kind of Blue', year: 1959, creators: ['Miles Davis'] },
  { provider: 'x', id: 'b2', kind: 'album', title: 'Blue', year: 1971, creators: ['Joni Mitchell'] },
];
const twin = () => new TwinProvider('x', CATALOGUE);
const movie = (title: string, o: Partial<Query> = {}): Query => ({ kind: 'movie', title, ...o });
const cand = (id: string): Candidate => CATALOGUE.find((c) => c.id === id)!;
const book = () => new MatchBook({ now: () => 5000 });

test('titles compare without case, accents, punctuation or a leading article', () => {
  assert.equal(comparable('The Matrix'), 'matrix');
  assert.equal(comparable('  AMÉLIE!! '), 'amelie');
  assert.equal(comparable('Der Untergang'), 'untergang');
  assert.equal(score(movie('matrix'), cand('m1')).parts.title, 1);
  assert.equal(score(movie('THE MATRIX!'), cand('m1')).parts.title, 1);
});

test('a clear match is automatic and says why', () => {
  const { ranked, decision } = rank(movie('The Matrix', { year: 1999 }), CATALOGUE.filter((c) => c.kind === 'movie'));
  assert.equal(decision.kind, 'auto');
  assert.equal(ranked[0]!.candidate.id, 'm1');
  assert.ok(ranked[0]!.score >= 0.98, String(ranked[0]!.score));
  assert.deepEqual(ranked[0]!.reasons, ['title is the same', 'same year']);
  assert.ok(ranked[1]!.score < 0.8, 'the sequels are well behind');
});

test('two films with the same title go to a person, until the year or a creator settles it', () => {
  const movies = CATALOGUE.filter((c) => c.kind === 'movie');
  const bare = rank(movie('Heat'), movies);
  assert.equal(bare.decision.kind, 'review');
  assert.deepEqual(bare.decision.kind === 'review' ? bare.decision.options.map((o) => o.candidate.id) : [], ['h1', 'h2']);
  const withYear = rank(movie('Heat', { year: 1995 }), movies);
  assert.equal(withYear.decision.kind, 'auto');
  assert.equal(withYear.decision.kind === 'auto' && withYear.decision.best.candidate.id, 'h1');
  const withDirector = rank(movie('Heat', { creators: ['Michael Mann'] }), movies);
  assert.equal(withDirector.decision.kind, 'auto');
  assert.equal(withDirector.decision.kind === 'auto' && withDirector.decision.best.candidate.id, 'h1');
  assert.equal(rank(movie('Matrix'), movies).decision.kind, 'review', '"Matrix" is exactly two titles once the article is ignored');
});

test('a different sequel number counts against a match', () => {
  const movies = CATALOGUE.filter((c) => c.kind === 'movie');
  const a3 = rank(movie('Alien 3', { year: 1992 }), movies);
  assert.equal(a3.decision.kind === 'auto' && a3.decision.best.candidate.id, 'a3');
  const a1 = rank(movie('Alien', { year: 1979 }), movies);
  assert.equal(a1.decision.kind === 'auto' && a1.decision.best.candidate.id, 'a1');
  assert.ok(score(movie('Alien'), cand('a3')).score < score(movie('Alien'), cand('a1')).score);
  assert.ok(score(movie('Alien 3'), cand('a1')).reasons.some((r) => r.includes('the number differs')));
});

test('aliases, a missing subtitle and reordered words still match', () => {
  const movies = CATALOGUE.filter((c) => c.kind === 'movie');
  const alias = rank(movie("Le Fabuleux Destin d'Amelie Poulain", { year: 2001 }), movies);
  assert.equal(alias.decision.kind === 'auto' && alias.decision.best.candidate.id, 'am');
  assert.ok(alias.ranked[0]!.reasons[0]!.startsWith('matches the alias'));
  const part = score(movie('Resurrection', { year: 1997 }), cand('a4'));
  assert.equal(part.parts.title, 0.9);
  assert.ok(part.reasons[0]!.includes('part of the title'));
  assert.ok(score(movie('Reloaded Matrix'), cand('m2')).parts.title! >= 0.95, 'words in another order');
});

test('year tolerance: one year off still matches, three off never matches without a person', () => {
  const movies = CATALOGUE.filter((c) => c.kind === 'movie');
  assert.equal(rank(movie('The Matrix', { year: 2000 }), movies).decision.kind, 'auto');
  const far = rank(movie('The Matrix', { year: 2002 }), movies);
  assert.equal(far.decision.kind, 'review');
  assert.ok(far.ranked.find((r) => r.candidate.id === 'm1')!.score <= 0.7, 'three years off is capped');
  assert.equal(score(movie('The Matrix', { year: 2001 }), cand('m1')).parts.year, 0.3);
});

test('an outside id that matches is certain; another kind never matches; nothing plausible is none', () => {
  const s = score({ kind: 'movie', title: 'zzz unrelated', externalIds: { imdb: 'TT0133093' } }, cand('m1'));
  assert.deepEqual([s.score, s.reasons], [1, ['the imdb id TT0133093 matches']]);
  const r = rank({ kind: 'movie', title: 'whatever', externalIds: { imdb: 'tt0133093' } }, CATALOGUE.filter((c) => c.kind === 'movie'));
  assert.equal(r.decision.kind === 'auto' && r.decision.best.candidate.id, 'm1');
  assert.equal(score({ kind: 'album', title: 'The Matrix' }, cand('m1')).score, 0);
  assert.equal(rank(movie('Zzzzzz'), CATALOGUE).decision.kind, 'none');
  assert.equal(rank(movie('The Matrix'), []).decision.kind, 'none');
  const wrongId = score({ kind: 'movie', title: 'The Matrix', externalIds: { imdb: 'tt9999999' } }, cand('m1'));
  assert.ok(wrongId.score > 0.9 && !wrongId.reasons.some((r) => r.includes(' id ')), 'a different id does not rule it out, the file may be tagged wrongly');
});

test('creators and runtime add evidence only when both sides have them', () => {
  assert.equal(score(movie('Heat', { creators: ['michael mann'] }), cand('h1')).parts.creators, 1);
  assert.ok(score(movie('Heat', { creators: ['Dick Richards'] }), cand('h1')).parts.creators! < 0.5);
  assert.equal(score(movie('The Matrix', { runtimeMin: 138 }), cand('m1')).parts.runtime, 1, 'within 5%');
  assert.equal(score(movie('The Matrix', { runtimeMin: 120 }), cand('m1')).parts.runtime, 0.6);
  assert.equal(score(movie('The Matrix', { runtimeMin: 60 }), cand('m1')).parts.runtime, 0);
  assert.equal(score(movie('The Matrix'), cand('m1')).parts.year, undefined);
  assert.equal(score(movie('Matrix', { year: 1999 }), cand('m4')).parts.year, 0, 'a year both sides have is compared even when far apart');
});

test('searching records an automatic match, asks for review, or leaves it unmatched', async () => {
  const b = book();
  const p = twin();
  const a = await b.match('/movies/matrix.mkv', movie('The Matrix', { year: 1999 }), p);
  assert.deepEqual([a.status, a.status === 'matched' && a.match.state, a.status === 'matched' && a.match.id], ['matched', 'auto', 'm1']);
  const r = await b.match('/movies/heat.mkv', movie('Heat'), p);
  assert.equal(r.status, 'review');
  assert.deepEqual(r.status === 'review' && r.match.options!.map((o) => o.candidate.id), ['h1', 'h2']);
  const n = await b.match('/movies/zz.mkv', movie('Qqqq'), p);
  assert.equal(n.status, 'unmatched');
  assert.equal(b.get('/movies/heat.mkv')!.state, 'review');
  assert.deepEqual(b.history('/movies/matrix.mkv').map((h) => h.what.split(' ')[0]), ['auto']);
});

test('a person’s choice is final: it is never searched again, and rejecting a candidate keeps it out', async () => {
  const b = book();
  const p = twin();
  await b.match('heat', movie('Heat'), p);
  b.choose('heat', { provider: 'x', id: 'h2' }, 'ann');
  const kept = await b.match('heat', movie('Heat', { year: 1995 }), p);
  assert.equal(kept.status, 'kept');
  assert.equal(kept.status === 'kept' && kept.match.id, 'h2');
  assert.equal(p.searches.length, 1, 'no second search');
  assert.throws(() => b.reject('heat', { provider: 'x', id: 'h2' }, 'ann'), /choose another first/);
  b.clear('heat');
  const again = await b.match('heat', movie('Heat', { year: 1995 }), p);
  assert.equal(again.status, 'matched');
  b.reject('heat', { provider: 'x', id: 'h1' }, 'ann');
  assert.equal(b.get('heat')!.state, 'unmatched', 'the automatic match is withdrawn');
  const noH1 = await b.match('heat', movie('Heat', { year: 1995 }), p);
  assert.notEqual(noH1.status === 'matched' && noH1.match.id, 'h1', 'a rejected candidate is not picked again');
  b.choose('heat', { provider: 'x', id: 'h1' }, 'ann');
  assert.equal(b.get('heat')!.id, 'h1', 'a person can still choose it');
});

test('rate limits and outages come back as outcomes, and change nothing', async () => {
  const b = book();
  const p = twin();
  p.failNext(new RateLimited(5000), new ProviderDown('503'));
  assert.deepEqual(await b.match('m', movie('The Matrix', { year: 1999 }), p), { status: 'retry', afterMs: 5000 });
  assert.deepEqual(await b.match('m', movie('The Matrix', { year: 1999 }), p), { status: 'down', why: '503' });
  assert.equal(b.get('m')!.state, 'unmatched');
  assert.equal((await b.match('m', movie('The Matrix', { year: 1999 }), p)).status, 'matched');
  p.failNext(new RateLimited(1));
  await assert.rejects(() => b.match('x', movie('Q'), { ...p, name: 'x', search: () => Promise.reject(new TypeError('bug')), get: p.get.bind(p) }), TypeError, 'a bug is not hidden as an outage');
});

test('a refresh changes only what is not locked and not edited here', async () => {
  const b = book();
  const p = twin();
  await b.match('m', movie('The Matrix', { year: 1999 }), p);
  const first = await b.refreshFrom('m', p);
  assert.deepEqual(first, { applied: ['overview', 'title', 'year'], keptLocked: [], keptLocal: [] });
  assert.equal(b.fields('m').overview, 'A hacker learns the truth.');
  b.edit('m', 'overview', 'My own summary');
  p.correct('m1', { overview: 'Reworded by the provider', title: 'The Matrix (1999)' });
  const second = await b.refreshFrom('m', p);
  assert.deepEqual(second, { applied: ['title'], keptLocked: ['overview'], keptLocal: [] });
  assert.deepEqual([b.fields('m').overview, b.fields('m').title], ['My own summary', 'The Matrix (1999)']);
  assert.deepEqual(b.locks('m'), { all: false, fields: ['overview'] });
  b.unlock('m', 'overview');
  p.correct('m1', { overview: 'Reworded again' });
  const third = await b.refreshFrom('m', p);
  assert.deepEqual(third, { applied: [], keptLocked: [], keptLocal: ['overview'] }, 'a local change since the last refresh is kept');
  assert.equal(await b.refreshFrom('nothing', p), undefined);
});

test('a manual choice locks everything against refresh until it is unlocked', async () => {
  const b = book();
  const p = twin();
  b.choose('m', { provider: 'x', id: 'm1' }, 'ann');
  assert.deepEqual(b.locks('m'), { all: true, fields: [] });
  const r = await b.refreshFrom('m', p);
  assert.deepEqual(r, { applied: [], keptLocked: ['overview', 'title', 'year'], keptLocal: [] });
  assert.deepEqual(b.fields('m'), {});
  assert.throws(() => b.unlock('m', 'title'), /unlock all/);
  b.unlock('m');
  assert.deepEqual((await b.refreshFrom('m', p))!.applied, ['overview', 'title', 'year']);
  const c = book();
  c.choose('n', { provider: 'x', id: 'm1' }, 'ann', { lock: ['title'] });
  assert.deepEqual((await c.refreshFrom('n', p))!.applied, ['overview', 'year'], 'only the named field is locked');
});

test('hostile input is refused', async () => {
  const b = book();
  assert.throws(() => b.edit('', 'f', 1), MatchError);
  assert.throws(() => b.edit('m', '__proto__', 1), /not a field/);
  assert.throws(() => b.choose('x'.repeat(501), { provider: 'x', id: 'm1' }, 'ann'), /1 to 500/);
  b.choose('m', { provider: 'x', id: 'm1' }, 'ann');
  assert.throws(() => b.refresh('m', { id: 'other', updated: '', fields: {} }), /matched to m1/);
  assert.doesNotThrow(() => b.refresh('m', { id: 'm1', updated: '', fields: JSON.parse('{"__proto__": 1}') as Record<string, unknown> }));
  assert.deepEqual(b.fields('m'), {});
  assert.throws(() => comparable('x'.repeat(10_001)), /10,000/);
});

// ---------------------------------------------------------------- scoring details

const mk = (o: Partial<Candidate> & { id?: string } = {}): Candidate => ({ provider: 'x', id: 'c1', kind: 'movie', title: 'Zeta', ...o });
const why = (q: Query, c: Candidate) => score(q, c).reasons;

test('only a leading article is dropped, never one inside a title or the end of a word', () => {
  assert.equal(comparable('Banana Split'), 'banana split');
  assert.equal(comparable('Cat in the Hat'), 'cat in the hat');
  assert.equal(comparable('Escape a la carte'), 'escape a la carte');
  assert.equal(comparable('Il Postino'), 'postino');
  assert.equal(comparable('Los Olvidados'), 'olvidados');
  assert.equal(comparable('An  Education'), 'education');
});

test('a title of only punctuation is no evidence, and two such titles are not the same', () => {
  const s = score(movie('???'), mk({ title: '!!!' }));
  assert.equal(s.parts.title, 0);
  assert.ok(s.score < 0.5);
  assert.equal(rank(movie('...'), [mk({ title: '---' })]).decision.kind, 'none');
  assert.equal(score(movie('Zeta'), mk({ title: '!!!' })).parts.title, 0);
});

test('a part of a title is found after a colon, a spaced hyphen, or a dash, and the front part too', () => {
  for (const t of ['Alien: Resurrection', 'Alien :  Resurrection', 'Alien - Resurrection', 'Alien – Resurrection', 'Alien — Resurrection']) {
    assert.equal(score(movie('Resurrection'), mk({ title: t })).parts.title, 0.9, t);
    assert.equal(score(movie('Alien'), mk({ title: t })).parts.title, 0.9, t);
    assert.deepEqual(why(movie('Alien'), mk({ title: t }))[0], 'matches part of the title');
  }
  assert.ok(score(movie('Man'), mk({ title: 'Spider-Man' })).parts.title! < 0.9, 'an unspaced hyphen is not a subtitle break');
  assert.ok(score(movie('Resurrection'), mk({ title: 'Alien:Resurrection' })).parts.title! < 0.9, 'a colon with no space after is not a break');
});

test('why a title scored as it did: the whole title first, then part of it, and the first of equal names', () => {
  assert.deepEqual(why(movie('Matrix Revolution'), cand('m3'))[0], 'title is close');
  assert.deepEqual(why(movie('Zzzz'), mk({ title: 'Qqqq' }))[0], 'title differs');
  assert.deepEqual(why(movie('The Matrix'), mk({ title: 'Matrix', aliases: ['The Matrix'] }))[0], 'title is the same', 'the title, not an equal alias, is named');
  const withAlias = mk({ title: 'Heat', aliases: ['Zzzzz', 'Qqqqq'] });
  assert.equal(score(movie('Heat'), withAlias).parts.title, 1);
  assert.deepEqual(why(movie('Heat'), withAlias)[0], 'title is the same', 'a worse alias after a better name does not replace it');
  assert.deepEqual(why(movie('Zzzzz'), withAlias)[0], 'matches the alias "Zzzzz"');
  assert.ok(score(movie('Stryker was here'), mk({ title: 'Heat' })).parts.title! < 0.5, 'no hidden alias');
});

test('a number or numeral in the title that differs counts against it, whatever order, size or form', () => {
  const differs = (a: string, b: string) => why(movie(a), mk({ title: b })).some((r) => r.includes('the number differs'));
  for (const n of ['ii', 'iii', 'iv', 'v', 'vi', 'vii', 'viii', 'ix', 'x']) {
    assert.equal(differs(`Rocky ${n}`, 'Rocky'), true, n);
    assert.equal(differs('Rocky', `Rocky ${n}`), true, n);
    assert.equal(differs(`Rocky ${n}`, `Rocky ${n} Returns`), false, n);
  }
  assert.equal(differs('Rocky II', 'Rocky III'), true);
  assert.equal(differs('Rocky 12', 'Rocky 21'), true, 'a number is read whole, not digit by digit');
  assert.equal(differs('Apollo 1 2', 'Apollo 12'), true, 'two numbers are not one');
  assert.equal(differs('Part 2 Chapter 3', 'Chapter 3 Part 2'), false, 'the same numbers in another order');
  assert.equal(differs('Area51', 'Area52'), false, 'digits inside a word are not a number');
  assert.equal(differs('3d Max', '4d Max'), false);
  assert.equal(differs('Max', 'Mac'), false, 'a letter that is a numeral inside a word is not one');
  assert.equal(differs('Alien 3', 'Alien 3 Special'), false);
  assert.ok(score(movie('Rocky 2'), mk({ title: 'Rocky 3' })).parts.title! < score(movie('Rocky 2'), mk({ title: 'Rocky 2x' })).parts.title!);
});

test('a title longer than the comparer accepts scores zero for that candidate and does not stop the others', () => {
  const huge = mk({ id: 'big', title: 'a'.repeat(10_001) });
  const wide = mk({ id: 'wide', title: 'a'.repeat(6000) });
  const q = movie('b'.repeat(6000));
  assert.deepEqual([score(q, huge).score, score(q, wide).score], [0, 0]);
  assert.deepEqual(score(q, huge).reasons, ['the title is too long to compare']);
  const r = rank(movie('Zeta', { year: 1999 }), [huge, wide, mk({ id: 'ok', year: 1999 })]);
  assert.equal(r.decision.kind === 'auto' && r.decision.best.candidate.id, 'ok');
});

test('an outside id of another kind or an unrelated candidate scores zero with a reason', () => {
  const s = score({ kind: 'album', title: 'Zeta' }, mk());
  assert.deepEqual([s.score, s.reasons, s.parts], [0, ['it is a movie, not a album'], {}]);
  const byId = score({ kind: 'movie', title: 'Q', externalIds: { tmdb: '1', imdb: 'tt1' } }, mk({ externalIds: { imdb: 'TT1' } }));
  assert.deepEqual(byId.parts, { id: 1 });
  assert.equal(score({ kind: 'movie', title: 'Q', externalIds: { imdb: 'tt1' } }, mk({ externalIds: {} })).parts.id, undefined);
});

test('years: a missing year on either side is no evidence, and the reason counts the years', () => {
  assert.equal(score(movie('Zeta', { year: 1999 }), mk()).parts.year, undefined);
  assert.equal(score(movie('Zeta'), mk({ year: 1999 })).parts.year, undefined);
  assert.equal(score(movie('Zeta', { year: 1999 }), mk()).score, 1, 'no year on the candidate is not a penalty');
  assert.equal(score(movie('Zeta', { year: Number.NaN }), mk({ year: 1999 })).parts.year, undefined);
  assert.equal(score(movie('Zeta', { year: 1999 }), mk({ year: Number.POSITIVE_INFINITY })).parts.year, undefined);
  assert.deepEqual(why(movie('Zeta', { year: 1999 }), mk({ year: 1999 })), ['title is the same', 'same year']);
  assert.deepEqual(why(movie('Zeta', { year: 1999 }), mk({ year: 2000 })), ['title is the same', '1 year apart']);
  assert.deepEqual(why(movie('Zeta', { year: 2001 }), mk({ year: 1999 })), ['title is the same', '2 years apart']);
  assert.deepEqual(why(movie('Zeta', { year: 1990 }), mk({ year: 1999 })), ['title is the same', '9 years apart']);
  assert.equal(score(movie('Zeta', { year: 1999 }), mk({ year: 2000 })).score, Math.round(((0.6 + 0.25 * 0.75) / 0.85) * 1000) / 1000);
});

test('creators: the best pairing counts, in any word order, and a mismatch is said so', () => {
  const c = mk({ title: 'Heat', creators: ['Michael Mann', 'Someone Else'] });
  assert.equal(score(movie('Heat', { creators: ['Nobody Atall', 'michael mann'] }), c).parts.creators, 1);
  assert.equal(score(movie('Heat', { creators: ['Mann Michael'] }), mk({ title: 'Heat', creators: ['Michael Mann'] })).parts.creators, 1, 'reordered names');
  assert.deepEqual(why(movie('Heat', { creators: ['Michael Mann'] }), c), ['title is the same', 'creator matches']);
  assert.deepEqual(why(movie('Heat', { creators: ['Zed Zzzz'] }), c), ['title is the same', 'creator differs']);
  const a = 'abcdefghijklmnopqrst';
  const edge = score(movie('Zeta', { creators: [a] }), mk({ creators: ['abcdefghijklmnopqxyz'] }));
  assert.equal(edge.parts.creators, 0.85);
  assert.deepEqual(edge.reasons, ['title is the same', 'creator matches'], '0.85 is a match');
  assert.equal(score(movie('Zeta', { creators: ['  '] }), mk({ creators: ['!!'] })).parts.creators, undefined, 'blank names are no evidence');
  assert.equal(score(movie('Zeta', { creators: [] }), mk({ creators: ['A B'] })).parts.creators, undefined);
});

test('a creator that is someone else never gets an automatic match, however well the rest agrees', () => {
  const wrong = mk({ id: 'h2', title: 'Heat', year: 1995, creators: ['Dick Richards'] });
  const s = score(movie('Heat', { year: 1995, creators: ['Michael Mann'] }), wrong);
  assert.ok(s.score <= 0.8, String(s.score));
  assert.equal(rank(movie('Heat', { year: 1995, creators: ['Michael Mann'] }), [wrong]).decision.kind, 'review');
  const right = score(movie('Heat', { year: 1995, creators: ['Michael Mann'] }), mk({ title: 'Heat', year: 1995, creators: ['Michael Mann'] }));
  assert.ok(right.score > 0.95);
});

test('the creator cap starts below half a match, not at it', () => {
  const at = (a: string, b: string) => score(movie('Zeta', { year: 1999, creators: [a] }), mk({ year: 1999, creators: [b] }));
  const half = at('abcdefghij', 'abcdexxxxx');
  assert.equal(half.parts.creators, 0.5);
  assert.ok(half.score > 0.9, String(half.score));
  const under = at('abcdefghijklmnopqrst', 'abcdefghixxxxxxxxxxx');
  assert.ok(under.parts.creators! > 0.4 && under.parts.creators! < 0.5, String(under.parts.creators));
  assert.equal(under.score, 0.8);
});

test('many creators on both sides are compared in bounded time', () => {
  const many = Array.from({ length: 5000 }, (_, i) => `Person Number ${i}`);
  const t0 = performance.now();
  const s = score(movie('Zeta', { creators: many }), mk({ creators: many }));
  assert.ok(performance.now() - t0 < 500);
  assert.equal(s.parts.creators, 1);
});

test('runtime: needs a real length on both sides, and is read against the longer one', () => {
  const rt = (q: number | undefined, c: number | undefined) => score(movie('Zeta', q === undefined ? {} : { runtimeMin: q }), mk(c === undefined ? {} : { runtimeMin: c })).parts.runtime;
  assert.equal(rt(undefined, 100), undefined);
  assert.equal(rt(100, undefined), undefined);
  assert.equal(rt(0, 100), undefined);
  assert.equal(rt(100, 0), undefined);
  assert.equal(rt(-5, 100), undefined);
  assert.equal(rt(100, -5), undefined);
  assert.equal(rt(Number.NaN, 100), undefined);
  assert.equal(rt(100, Number.POSITIVE_INFINITY), undefined);
  assert.equal(rt(95, 100), 1, 'exactly 5% is still the same');
  assert.equal(rt(100, 117), 0.6, 'a fraction of the longer, not of the shorter');
  assert.equal(rt(85, 100), 0.6, 'exactly 15%');
  assert.equal(rt(80, 100), 0);
  assert.equal(rt(100, 118), 0);
  assert.equal(score(movie('Zeta', { runtimeMin: 100 }), mk({ runtimeMin: 100 })).score, 1);
  const half = score(movie('Zeta', { year: 2000, runtimeMin: 100 }), mk({ year: 1999, runtimeMin: 100 }));
  assert.equal(half.score, Math.round(((0.6 + 0.25 * 0.75 + 0.03) / 0.88) * 1000) / 1000);
  const off = score(movie('Zeta', { year: 2000, runtimeMin: 100 }), mk({ year: 1999, runtimeMin: 10 }));
  assert.equal(off.score, Math.round(((0.6 + 0.25 * 0.75) / 0.88) * 1000) / 1000);
});

test('popularity breaks ties only between candidates that are already plausible, and is bounded', () => {
  const q = movie('abcde');
  const at = (title: string, popularity?: number) => score(q, mk({ title, ...(popularity === undefined ? {} : { popularity }) })).score;
  assert.equal(at('abcxx'), 0.6);
  assert.equal(at('abcxx', 1), 0.63, 'a score of exactly 0.6 is plausible');
  assert.equal(at('abxxx', 1), at('abxxx'), 'a poor title gets no help');
  assert.equal(at('abcde', 1), 1, 'never above 1');
  assert.equal(at('abcdx', 1), Math.round((0.8 + 0.03) * 1000) / 1000);
  assert.equal(at('abcdx', -50), at('abcdx'), 'a negative popularity cannot lower a score');
  assert.equal(at('abcdx', 50), Math.round((0.8 + 0.03) * 1000) / 1000, 'a large one is capped at 1');
  assert.equal(at('abcdx', Number.NaN), at('abcdx'));
  for (const pop of [Number.NaN, -1, 5, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    const v = score(movie('Zeta', { year: 1999 }), mk({ year: 1998, popularity: pop })).score;
    assert.ok(v >= 0 && v <= 1, `${pop} gives ${v}`);
  }
});

// ---------------------------------------------------------------- deciding

test('the decision thresholds are inclusive where they say "at least"', () => {
  const q = movie('abcde');
  const half = mk({ title: 'abcxx' });
  assert.equal(score(q, half).score, 0.6);
  assert.equal(rank(q, [half], new Set(), { auto: 0.6, margin: 0.1, review: 0.5 }).decision.kind, 'auto', 'exactly the auto score');
  assert.equal(rank(q, [half], new Set(), { auto: 0.61, margin: 0.1, review: 0.5 }).decision.kind, 'review');
  const edge = rank(q, [half], new Set(), { auto: 0.9, margin: 0.1, review: 0.6 });
  assert.equal(edge.decision.kind, 'review', 'exactly the review score is shown');
  assert.deepEqual(edge.decision.kind === 'review' && edge.decision.options.map((o) => o.candidate.id), ['c1']);
  assert.equal(rank(q, [half], new Set(), { auto: 0.9, margin: 0.1, review: 0.61 }).decision.kind, 'none');
});

test('the lead over the runner-up must be at least the margin', () => {
  const q = movie('abcde');
  const two = [mk({ id: 'a', title: 'abcdx' }), mk({ id: 'b', title: 'abcxx' })];
  const lead = (() => {
    const r = rank(q, two).ranked;
    return r[0]!.score - r[1]!.score;
  })();
  assert.equal(rank(q, two, new Set(), { auto: 0.5, margin: lead, review: 0.3 }).decision.kind, 'auto', 'exactly the margin');
  assert.equal(rank(q, two, new Set(), { auto: 0.5, margin: lead + 0.01, review: 0.3 }).decision.kind, 'review');
  assert.equal(rank(q, [two[0]!], new Set(), { auto: 0.5, margin: 5, review: 0.3 }).decision.kind, 'auto', 'alone, there is no runner-up');
});

test('two records carrying the same outside id are a certain match, not a coin toss', () => {
  const ids = { imdb: 'tt1' };
  const r = rank({ kind: 'movie', title: 'Whatever', externalIds: ids }, [mk({ id: 'b', externalIds: ids }), mk({ id: 'a', externalIds: ids })]);
  assert.deepEqual(r.ranked.map((x) => x.candidate.id), ['a', 'b'], 'ties go by id');
  assert.equal(r.decision.kind === 'auto' && r.decision.best.candidate.id, 'a');
  const plain = rank(movie('Zeta'), [mk({ id: 'b' }), mk({ id: 'a' })]);
  assert.equal(plain.decision.kind, 'review', 'equal titles with no id are for a person');
});

test('a score that agrees well, but whose year is two off, waits for a person when the bar is low', () => {
  const low = { auto: 0.5, margin: 0.1, review: 0.3 };
  const kind = (year: number) => rank(movie('The Matrix', { year }), [cand('m1')], new Set(), low).decision.kind;
  assert.equal(kind(1999), 'auto');
  assert.equal(kind(2000), 'auto', 'one off is clear (0.75)');
  assert.equal(kind(2001), 'review', 'two off (0.3) is not');
  assert.equal(rank(movie('Zeta', { year: 1999 }), [mk()], new Set(), low).decision.kind, 'auto', 'a candidate with no year cannot contradict');
  assert.equal(rank(movie('Zeta'), [mk({ year: 1999 })], new Set(), low).decision.kind, 'auto', 'neither can a query with none');
});

test('review shows at most five options, best first, each plausible', () => {
  const many = Array.from({ length: 8 }, (_, i) => mk({ id: `h${i}`, title: 'Heat' }));
  const r = rank(movie('Heat'), [...many, mk({ id: 'zz', title: 'Qqqqqqq' })]);
  assert.equal(r.decision.kind, 'review');
  assert.deepEqual(r.decision.kind === 'review' && r.decision.options.map((o) => o.candidate.id), ['h0', 'h1', 'h2', 'h3', 'h4']);
  assert.equal(r.ranked.length, 9);
});

test('a large candidate list is ranked quickly and rejected ones are skipped', () => {
  const list = Array.from({ length: 600 }, (_, i) => mk({ id: `n${i}`, title: `Movie number ${i}`, year: 1900 + (i % 120) }));
  const t0 = performance.now();
  const r = rank(movie('Movie number 77', { year: 1977 }), list, new Set(['x:n77']));
  assert.ok(performance.now() - t0 < 700, `${performance.now() - t0} ms`);
  assert.equal(r.ranked.length, 599);
  assert.ok(r.ranked.every((x) => x.candidate.id !== 'n77'));
  assert.ok(r.ranked.every((x, i, a) => i === 0 || a[i - 1]!.score >= x.score));
  assert.ok(r.ranked.every((x) => x.score >= 0 && x.score <= 1));
  assert.deepEqual(DEFAULT_THRESHOLDS, { auto: 0.85, margin: 0.1, review: 0.55 });
});

// ---------------------------------------------------------------- the match book

test('the book remembers what it did, and says nothing about items it never saw', async () => {
  const b = new MatchBook({ now: () => 7 });
  assert.deepEqual(b.history('nope'), []);
  assert.deepEqual(b.fields('nope'), {});
  assert.deepEqual(b.locks('nope'), { all: false, fields: [] });
  assert.equal(b.get('nope'), undefined);
  const p = twin();
  await b.match('heat', movie('Heat'), p);
  assert.deepEqual(b.history('heat'), [{ at: 7, what: '2 candidates need a person' }]);
  const none = await b.match('zz', movie('Qqqq'), p);
  assert.deepEqual(none, { status: 'unmatched', match: { item: 'zz', state: 'unmatched', at: 7 } });
  assert.deepEqual(b.history('zz'), [{ at: 7, what: 'no plausible candidate' }]);
  await b.match('m', movie('The Matrix', { year: 1999 }), p);
  assert.deepEqual(b.history('m').map((h) => h.what), [`auto matched x:m1 (${b.get('m')!.score})`]);
  b.choose('c', { provider: 'x', id: 'h1' }, 'ann');
  assert.deepEqual(b.history('c'), [{ at: 7, what: 'ann chose x:h1' }]);
  b.reject('c', { provider: 'x', id: 'h2' }, 'bob');
  assert.deepEqual(b.history('c').map((h) => h.what), ['ann chose x:h1', 'bob rejected x:h2']);
  b.edit('c', 'overview', 'mine');
  b.clear('c');
  assert.deepEqual(b.history('c').map((h) => h.what), ['ann chose x:h1', 'bob rejected x:h2', 'edited overview', 'match cleared']);
});

test('the item key may be 500 characters but not more or none', () => {
  const b = book();
  assert.doesNotThrow(() => b.edit('k'.repeat(500), 'f', 1));
  assert.throws(() => b.edit('k'.repeat(501), 'f', 1), MatchError);
});

test('custom thresholds given to the book are used', async () => {
  const strict = new MatchBook({ now: () => 1, thresholds: { auto: 0.999, margin: 0.9, review: 0.55 } });
  assert.equal((await strict.match('m', movie('The Matrix', { year: 1999 }), twin())).status, 'review');
  assert.equal((await book().match('m', movie('The Matrix', { year: 1999 }), twin())).status, 'matched');
});

test('rejecting a candidate withdraws only a match to exactly that candidate', async () => {
  const p = twin();
  const auto = book();
  await auto.match('m', movie('The Matrix', { year: 1999 }), p);
  auto.reject('m', { provider: 'x', id: 'm2' }, 'ann');
  assert.equal(auto.get('m')!.state, 'auto', 'another record of the same provider');
  auto.reject('m', { provider: 'y', id: 'm1' }, 'ann');
  assert.equal(auto.get('m')!.state, 'auto', 'the same id at another provider');
  auto.reject('m', { provider: 'x', id: 'm1' }, 'ann');
  assert.equal(auto.get('m')!.state, 'unmatched');
  const manual = book();
  manual.choose('m', { provider: 'x', id: 'm1' }, 'ann');
  assert.doesNotThrow(() => manual.reject('m', { provider: 'x', id: 'm2' }, 'ann'));
  assert.doesNotThrow(() => manual.reject('m', { provider: 'y', id: 'm1' }, 'ann'));
  assert.throws(() => manual.reject('m', { provider: 'x', id: 'm1' }, 'ann'), MatchError);
  assert.equal(manual.get('m')!.state, 'manual');
  const review = book();
  await review.match('h', movie('Heat'), p);
  review.reject('h', { provider: 'x', id: 'h1' }, 'ann');
  assert.equal(review.get('h')!.state, 'review', 'a review is not an automatic match to withdraw');
});

test('choosing a candidate again after rejecting it makes it available to the search', async () => {
  const b = book();
  const p = twin();
  b.reject('h', { provider: 'x', id: 'h1' }, 'ann');
  assert.equal(((await b.match('h', movie('Heat', { year: 1995 }), p)) as { match: { id?: string } }).match.id, undefined, 'rejected stays out');
  b.choose('h', { provider: 'x', id: 'h1' }, 'ann');
  b.clear('h');
  const again = await b.match('h', movie('Heat', { year: 1995 }), p);
  assert.equal(again.status === 'matched' && again.match.id, 'h1');
});

test('clearing forgets the match, keeps locks unless asked, and leaves no time stamp or option behind', () => {
  const b = book();
  b.choose('m', { provider: 'x', id: 'm1' }, 'ann');
  b.edit('m', 'overview', 'mine');
  b.clear('m');
  assert.deepEqual(b.get('m'), { item: 'm', state: 'unmatched' });
  assert.deepEqual(b.locks('m'), { all: true, fields: ['overview'] });
  b.clear('m', { locks: false });
  assert.deepEqual(b.locks('m'), { all: true, fields: ['overview'] });
  b.clear('m', { locks: true });
  assert.deepEqual(b.locks('m'), { all: false, fields: [] });
});

test('locks are listed in order', () => {
  const b = book();
  b.edit('m', 'year', 1);
  b.edit('m', 'overview', 1);
  b.edit('m', 'title', 1);
  assert.deepEqual(b.locks('m').fields, ['overview', 'title', 'year']);
});

test('refresh: an unmatched item takes any record, equal values are not reported, and results are in order', () => {
  const b = book();
  assert.deepEqual(b.refresh('u', { id: 'whatever', updated: '', fields: { b: 1, a: 2 } }), { applied: ['a', 'b'], keptLocked: [], keptLocal: [] });
  assert.deepEqual(b.history('u').map((h) => h.what), ['refreshed b, a'], 'in the order the provider gave them');
  assert.deepEqual(b.refresh('u', { id: 'whatever', updated: '', fields: { b: 1, a: 2 } }), { applied: [], keptLocked: [], keptLocal: [] });
  assert.equal(b.history('u').length, 1, 'nothing applied, nothing logged');
  b.edit('u', 'c', 'mine');
  b.edit('u', 'b', 'mine');
  b.edit('u', 'a', 'mine');
  assert.deepEqual(b.refresh('u', { id: 'x', updated: '', fields: { c: 'mine', b: 'theirs', a: 'also theirs' } }), { applied: [], keptLocked: ['a', 'b'], keptLocal: [] }, 'a locked field with the same value is not news');
  const c = book();
  c.refresh('l', { id: 'x', updated: '', fields: { z: 1, y: 1, x: 1 } });
  c.unlock('l');
  c.refresh('l', { id: 'x', updated: '', fields: { z: 1, y: 1, x: 1 } });
  const d = book();
  d.refresh('k', { id: 'x', updated: '', fields: { z: 1, y: 1, x: 1 } });
  (d as unknown as { items: Map<string, { fields: Record<string, unknown> }> }).items.get('k')!.fields.z = 9;
  (d as unknown as { items: Map<string, { fields: Record<string, unknown> }> }).items.get('k')!.fields.y = 9;
  (d as unknown as { items: Map<string, { fields: Record<string, unknown> }> }).items.get('k')!.fields.x = 9;
  assert.deepEqual(d.refresh('k', { id: 'x', updated: '', fields: { z: 1, y: 1, x: 1 } }), { applied: [], keptLocked: [], keptLocal: ['x', 'y', 'z'] });
  assert.deepEqual(d.refresh('k', { id: 'x', updated: '', fields: { z: 9, y: 9, x: 9 } }), { applied: [], keptLocked: [], keptLocal: [] }, 'agreeing values are not reported');
});

test('a field named __proto__ from a provider is ignored entirely', () => {
  const b = book();
  const evil = JSON.parse('{"__proto__": {"polluted": true}, "ok": 1}') as Record<string, unknown>;
  assert.deepEqual(b.refresh('m', { id: 'x', updated: '', fields: evil }), { applied: ['ok'], keptLocked: [], keptLocal: [] });
  assert.deepEqual(b.refresh('m', { id: 'x', updated: '', fields: evil }), { applied: [], keptLocked: [], keptLocal: [] });
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
});

test('refreshing from a provider needs a match made at that provider', async () => {
  const b = book();
  const p = twin();
  const other = new TwinProvider('y', CATALOGUE);
  b.choose('m', { provider: 'x', id: 'm1' }, 'ann', { lock: [] });
  assert.equal(await b.refreshFrom('m', other), undefined);
  assert.equal(other.gets.length, 0, 'the other provider is never asked');
  assert.ok(await b.refreshFrom('m', p));
  assert.deepEqual(p.gets, ['m1']);
  const empty = book();
  assert.equal(await empty.refreshFrom('m', p), undefined);
  empty.choose('n', { provider: 'x', id: 'gone' }, 'ann', { lock: [] });
  assert.equal(await empty.refreshFrom('n', p), undefined, 'the provider no longer has the record');
});

// ---------------------------------------------------------------- the twin

test('the twin answers loosely, by kind, in id order, up to the limit, and fails on demand', async () => {
  const p = twin();
  const ids = async (q: Query, n = 10) => (await p.search(q, n)).map((c) => c.id);
  assert.deepEqual(await ids(movie('Matrix')), ['m1', 'm2', 'm3', 'm4']);
  assert.deepEqual(await ids(movie('Matrix'), 2), ['m1', 'm2']);
  assert.deepEqual(await ids(movie('Revolutions of the Matrix')), ['m1', 'm2', 'm3', 'm4'], 'any shared word');
  assert.deepEqual(await ids(movie('Alien Matrix')), ['a1', 'a3', 'a4', 'm1', 'm2', 'm3', 'm4'], 'sorted by id across words');
  assert.deepEqual(await ids({ kind: 'album', title: 'Blue' }), ['b1', 'b2'], 'only the asked kind');
  assert.deepEqual(await ids(movie('Kind of Blue')), [], 'an album is not a movie');
  assert.deepEqual(await ids(movie('Destin')), ['am'], 'an alias is searched');
  assert.deepEqual(await ids(movie('Poulain')), ['am']);
  assert.deepEqual(await ids(movie('a b')), [], 'one-letter words are not searched');
  assert.deepEqual(await ids(movie('')), []);
  assert.deepEqual(await ids(movie('Zzzz')), []);
  const found = (await p.search(movie('Heat'), 5))[0]!;
  assert.equal(found.provider, 'x');
  assert.equal('fields' in found || 'updated' in found, false, 'the extras are not part of a search result');
  assert.equal(p.searches.length, 12, 'every search is counted');
  p.failNext(new ProviderDown('x'));
  await assert.rejects(() => p.search(movie('Heat'), 5), ProviderDown);
  assert.equal((await p.search(movie('Heat'), 5)).length, 2, 'then it works again');
});

test('the twin gives a record as the sync block sees it', async () => {
  const p = new TwinProvider('x', [{ ...CATALOGUE[0]!, updated: '2026-05-05T00:00:00Z' }, CATALOGUE[4]!]);
  assert.deepEqual(await p.get('m1'), { id: 'm1', updated: '2026-05-05T00:00:00Z', fields: { title: 'The Matrix', year: 1999, overview: 'A hacker learns the truth.' } });
  assert.deepEqual((await p.get('a1'))!.updated, '2026-01-01T00:00:00Z');
  assert.equal(await p.get('nope'), undefined);
  assert.deepEqual(p.gets, ['m1', 'a1', 'nope']);
  p.correct('m1', { year: 2000 });
  p.correct('m1', { rating: 5 });
  assert.deepEqual((await p.get('m1'))!.fields, { title: 'The Matrix', year: 2000, overview: 'A hacker learns the truth.', rating: 5 });
  p.failNext(new RateLimited(9));
  await assert.rejects(() => p.get('m1'), RateLimited);
  assert.ok(await p.get('m1'));
});

test('a rate limit says how long to wait', () => {
  const e = new RateLimited(1500);
  assert.equal(e.message, 'rate limited: retry in 1500 ms');
  assert.equal(e.retryAfterMs, 1500);
});
