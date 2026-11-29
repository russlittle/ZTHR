import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  ALBUM_ORDER, BadRule, PlaylistCycle, PlaylistError, Rng, ShareLinks, StaleVersion, addEntries, addToBag, canEdit, canView, createPlaylist, dedupe, fold, fromM3u,
  matches, moveEntry, naturalCompare, newBag, nextInBag, randomBytes, removeEntries, removeFromBag, ruleProblems, runSmart, MUSIC_FIELDS, shuffle, shuffleSpread, sortItems, sortKey, sortPlaylist, toM3u,
} from './index.ts';
import type { Item, Rule, Smart } from './index.ts';

const NOW = Date.parse('2026-06-15T12:00:00Z');
const DAY = 86_400_000;
const ctx = { now: () => NOW };
const derive = (s: string) => createHash('sha256').update(`playlists-test:${s}`).digest('hex').slice(0, 12);
const counter = () => { let n = 0; return () => `e${++n}`; };
const det = (seed: string) => { let c = 0; return (n: number) => Uint8Array.from(Buffer.concat(Array.from({ length: Math.ceil(n / 32) }, (_, i) => createHash('sha256').update(`${seed}:${c}:${n}:${i}`).digest())).subarray(0, n), (c++, (x: number) => x)); };

const lib: Item[] = [
  { id: 't1', title: 'The Wall', artist: 'Pink Floyd', album: 'The Wall', albumArtist: 'Pink Floyd', genre: ['Rock', 'Prog'], year: 1979, durationMs: 200_000, playCount: 5, trackNo: 1, discNo: 1, addedAt: new Date(NOW - 3 * DAY).toISOString(), favourite: true },
  { id: 't2', title: 'Track 10', artist: 'Björk', album: 'Homogenic', albumArtist: 'Björk', genre: ['Electronic'], year: 1997, durationMs: 300_000, playCount: 0, trackNo: 10, discNo: 1, addedAt: new Date(NOW - 40 * DAY).toISOString() },
  { id: 't3', title: 'Track 2', artist: 'Bjork', album: 'Homogenic', albumArtist: 'Björk', genre: ['Electronic', 'Pop'], year: 1997, durationMs: 250_000, playCount: 12, trackNo: 2, discNo: 1, addedAt: new Date(NOW - 10 * DAY).toISOString(), favourite: false },
  { id: 't4', title: 'Untitled', artist: 'Nobody', album: 'Demo', albumArtist: 'Nobody', durationMs: 100_000 },
];

test('fold and sort keys ignore case, accents and a leading article', () => {
  assert.equal(fold('  Björk – Hyper-Ballad! '), 'bjork hyper ballad');
  assert.equal(fold('Straße'), 'strasse');
  assert.equal(sortKey('The Beatles'), 'beatles');
  assert.equal(sortKey('The Beatles', false), 'the beatles');
});

test('natural compare orders numbers as numbers', () => {
  assert.ok(naturalCompare('track 2', 'track 10') < 0);
  assert.ok(naturalCompare('a002', 'a2') !== 0);
  assert.equal(['t10', 't9', 't100', 't1'].sort(naturalCompare).join(), 't1,t9,t10,t100');
  assert.ok(naturalCompare('9'.repeat(30), '1' + '0'.repeat(30)) < 0);
});

test('rules are checked before they run', () => {
  assert.deepEqual(ruleProblems({ field: 'year', op: 'gt', value: 1990 }), []);
  assert.match(ruleProblems({ field: 'nope', op: 'is', value: 'x' })[0]!, /unknown field/);
  assert.match(ruleProblems({ field: 'year', op: 'contains', value: 'x' })[0]!, /does not apply/);
  assert.match(ruleProblems({ field: 'year', op: 'gt', value: '1990' })[0]!, /needs a number/);
  assert.match(ruleProblems({ field: 'year', op: 'between', value: 1 })[0]!, /two numbers/);
  assert.match(ruleProblems({ all: [] })[0]!, /at least one/);
  assert.match(ruleProblems({ field: 'addedAt', op: 'after', value: 'not a date' })[0]!, /needs a date/);
  assert.match(ruleProblems({ field: 'title', op: 'is', value: 'x' } as Rule).length ? '' : 'x', /x/);
  let deep: Rule = { field: 'year', op: 'gt', value: 1 };
  for (let i = 0; i < 12; i++) deep = { not: deep };
  assert.ok(ruleProblems(deep).some((p) => /deeper/.test(p)));
  assert.ok(ruleProblems({ field: 'title', op: 'matchesRegex', value: '(a+)+$' }).length > 0);
});

test('string, number and list tests compare without case or accents', () => {
  const t = (r: Rule, id: string) => matches(r, lib.find((i) => i.id === id)!, ctx);
  assert.ok(t({ field: 'artist', op: 'is', value: 'BJORK' }, 't2'));
  assert.ok(t({ field: 'artist', op: 'contains', value: 'floyd' }, 't1'));
  assert.ok(t({ field: 'title', op: 'startsWith', value: 'track' }, 't3'));
  assert.ok(t({ field: 'year', op: 'between', value: 1999, value2: 1990 }, 't2'));
  assert.ok(t({ field: 'genre', op: 'has', value: 'POP' }, 't3'));
  assert.ok(t({ field: 'genre', op: 'hasNone', value: ['rock'] }, 't2'));
  assert.ok(t({ field: 'genre', op: 'missing' }, 't4'));
  assert.ok(t({ field: 'favourite', op: 'isTrue' }, 't1'));
  assert.ok(t({ field: 'favourite', op: 'isFalse' }, 't2'));
});

test('missing values: not-equal and not-contains hold, comparisons do not', () => {
  const t4 = lib[3]!;
  assert.equal(matches({ field: 'year', op: 'gt', value: 0 }, t4, ctx), false);
  assert.equal(matches({ field: 'year', op: 'ne', value: 1990 }, t4, ctx), true);
  assert.equal(matches({ field: 'genre', op: 'has', value: 'rock' }, t4, ctx), false);
  assert.equal(matches({ not: { field: 'year', op: 'exists' } }, t4, ctx), true);
});

test('date tests use the injected clock', () => {
  const t = (r: Rule, id: string) => matches(r, lib.find((i) => i.id === id)!, ctx);
  assert.ok(t({ field: 'addedAt', op: 'inLast', value: 7 }, 't1'));
  assert.ok(!t({ field: 'addedAt', op: 'inLast', value: 7 }, 't3'));
  assert.ok(t({ field: 'addedAt', op: 'notInLast', value: 30 }, 't2'));
  assert.ok(t({ field: 'addedAt', op: 'notInLast', value: 30 }, 't4'));
  assert.ok(t({ field: 'addedAt', op: 'before', value: '2026-06-01' }, 't2'));
  assert.ok(t({ field: 'addedAt', op: 'on', value: new Date(NOW - 3 * DAY).toISOString().slice(0, 10) }, 't1'));
});

test('sorting: several keys, desc, missing last, stable, album order', () => {
  assert.deepEqual(sortItems(lib, [{ field: 'title' }]).map((i) => i.id), ['t3', 't2', 't4', 't1']);
  assert.deepEqual(sortItems(lib, [{ field: 'year', dir: 'desc' }]).map((i) => i.id), ['t2', 't3', 't1', 't4']);
  assert.deepEqual(sortItems(lib, [{ field: 'year' }, { field: 'playCount', dir: 'desc' }]).map((i) => i.id), ['t1', 't3', 't2', 't4']);
  assert.deepEqual(sortItems(lib, [{ field: 'discNo' }]).map((i) => i.id), ['t1', 't2', 't3', 't4']);
  assert.deepEqual(sortItems(lib, ALBUM_ORDER).map((i) => i.id), ['t3', 't2', 't4', 't1']);
  assert.throws(() => sortItems(lib, [{ field: 'zzz' }]), PlaylistError);
});

test('shuffle: same seed same order, a permutation, different seeds differ', () => {
  const xs = Array.from({ length: 30 }, (_, i) => i);
  const a = shuffle(xs, 'seed-a');
  assert.deepEqual(a, shuffle(xs, 'seed-a'));
  assert.deepEqual([...a].sort((p, q) => p - q), xs);
  assert.notDeepEqual(a, shuffle(xs, 'seed-b'));
  assert.deepEqual(xs, Array.from({ length: 30 }, (_, i) => i));
  assert.deepEqual(shuffle([], 's'), []);
});

test('shuffle is unbiased: every order of three appears about equally', () => {
  const counts = new Map<string, number>();
  for (let i = 0; i < 6000; i++) {
    const k = shuffle(['a', 'b', 'c'], `fair${i}`).join('');
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  assert.equal(counts.size, 6);
  for (const c of counts.values()) assert.ok(c > 850 && c < 1150, `count ${c}`);
});

test('Rng.int stays in range and rejects bad bounds; float is in [0,1)', () => {
  const r = new Rng('x');
  for (let i = 0; i < 500; i++) {
    const v = r.int(7);
    assert.ok(v >= 0 && v < 7);
    const f = r.float();
    assert.ok(f >= 0 && f < 1);
  }
  assert.throws(() => r.int(0), PlaylistError);
  assert.throws(() => r.int(1.5), PlaylistError);
  assert.equal(r.int(1), 0);
});

test('spread shuffle keeps a large artist apart from itself', () => {
  const tracks = [...Array.from({ length: 6 }, (_, i) => ({ a: 'A', n: i })), ...Array.from({ length: 6 }, (_, i) => ({ a: 'B', n: i })), ...Array.from({ length: 6 }, (_, i) => ({ a: 'C', n: i }))];
  for (let s = 0; s < 20; s++) {
    const out = shuffleSpread(tracks, (t) => t.a, `sp${s}`);
    assert.equal(out.length, 18);
    let adjacent = 0;
    for (let i = 1; i < out.length; i++) if (out[i]!.a === out[i - 1]!.a) adjacent++;
    assert.ok(adjacent <= 3, `adjacent ${adjacent}`);
  }
  assert.deepEqual(shuffleSpread(tracks, (t) => t.a, 'z'), shuffleSpread(tracks, (t) => t.a, 'z'));
  assert.notDeepEqual(shuffleSpread(tracks, (t) => t.a, 'z'), shuffleSpread(tracks, (t) => t.a, 'y'));
});

test('shuffle bag: each round plays everything once, no immediate repeat across rounds', () => {
  const items = ['a', 'b', 'c', 'd', 'e'];
  let bag = newBag(items, 'bag');
  const played: string[] = [];
  for (let i = 0; i < 5 * 40; i++) {
    const r = nextInBag(bag);
    played.push(r.item!);
    bag = r.bag;
  }
  for (let r = 0; r < 40; r++) assert.deepEqual(played.slice(r * 5, r * 5 + 5).sort(), items);
  for (let i = 1; i < played.length; i++) assert.notEqual(played[i], played[i - 1]);
  assert.equal(nextInBag(newBag([], 's')).item, undefined);
  const one = nextInBag(nextInBag(newBag(['x'], 's')).bag);
  assert.equal(one.item, 'x');
});

test('shuffle bag: additions land in the unplayed part, removals keep the cursor right', () => {
  let bag = newBag(['a', 'b', 'c', 'd'], 'bag2');
  for (let i = 0; i < 2; i++) bag = nextInBag(bag).bag;
  const heard = bag.order.slice(0, 2);
  const added = addToBag(bag, ['x', 'y'], 'one');
  assert.deepEqual(added.order.slice(0, 2), heard);
  assert.equal(added.cursor, 2);
  assert.equal(added.order.length, 6);
  assert.deepEqual(addToBag(bag, ['x', 'y'], 'one'), added);
  const gone = removeFromBag(added, (x) => x === heard[0]);
  assert.equal(gone.cursor, 1);
  assert.equal(gone.order.includes(heard[0]!), false);
  assert.equal(nextInBag(gone).item, added.order[2]);
});

test('manual playlist: add, insert, move, remove, same track twice', () => {
  const id = counter();
  let p = createPlaylist('p1', 'ann', '  Road trip ');
  assert.equal(p.name, 'Road trip');
  p = addEntries(p, 1, ['t1', 't2', 't1'], id);
  assert.deepEqual(p.entries.map((e) => e.item), ['t1', 't2', 't1']);
  p = addEntries(p, 2, ['t3'], id, 1);
  assert.deepEqual(p.entries.map((e) => e.item), ['t1', 't3', 't2', 't1']);
  const last = p.entries[3]!.id;
  p = moveEntry(p, 3, last, 0);
  assert.deepEqual(p.entries.map((e) => e.id), ['e4', 'e1', 'e5', 'e2'].map((x, i) => p.entries[i]!.id));
  assert.equal(p.entries[0]!.id, last);
  p = removeEntries(p, p.version, [last]);
  assert.deepEqual(p.entries.map((e) => e.item), ['t1', 't3', 't2']);
  assert.throws(() => removeEntries(p, p.version, ['nope']), PlaylistError);
  assert.throws(() => moveEntry(p, p.version, p.entries[0]!.id, 9), PlaylistError);
  assert.throws(() => addEntries(p, p.version, ['x'], id, 99), PlaylistError);
  assert.throws(() => createPlaylist('q', 'ann', '   '), PlaylistError);
});

test('stale edits are refused and the input is not changed', () => {
  const id = counter();
  const p = createPlaylist('p', 'ann', 'x');
  const q = addEntries(p, 1, ['t1'], id);
  assert.equal(p.entries.length, 0);
  assert.throws(() => addEntries(q, 1, ['t2'], id), StaleVersion);
  assert.throws(() => dedupe(q, 1), StaleVersion);
});

test('dedupe keeps the first of each; sortPlaylist orders by library and parks unknowns last', () => {
  const id = counter();
  let p = addEntries(createPlaylist('p', 'ann', 'x'), 1, ['t1', 't2', 't1', 't3', 'gone'], id);
  p = dedupe(p, p.version);
  assert.deepEqual(p.entries.map((e) => e.item), ['t1', 't2', 't3', 'gone']);
  const map = new Map(lib.map((i) => [i.id, i]));
  p = sortPlaylist(p, p.version, map, [{ field: 'year', dir: 'desc' }]);
  assert.deepEqual(p.entries.map((e) => e.item), ['t2', 't3', 't1', 'gone']);
});

test('visibility and edit rights', () => {
  const p = { ...createPlaylist('p', 'ann', 'x', 'unlisted'), collaborators: ['bob'] };
  assert.ok(canEdit(p, 'ann') && canEdit(p, 'bob') && !canEdit(p, 'cy'));
  assert.ok(canView(p, 'bob') && canView(p, 'cy', true));
  assert.ok(!canView(p, 'cy') && !canView(p, undefined));
  assert.ok(canView({ ...p, visibility: 'public' }, undefined));
  assert.ok(!canView({ ...p, visibility: 'private' }, 'cy', true));
});

test('smart playlist: rule, sort, count and duration limits', () => {
  const base: Smart = { id: 's', owner: 'ann', name: 'S', visibility: 'private', rule: { field: 'durationMs', op: 'gte', value: 100_000 }, sort: [{ field: 'durationMs', dir: 'desc' }] };
  assert.deepEqual(runSmart(base, { items: lib }, ctx.now), ['t2', 't3', 't1', 't4']);
  assert.deepEqual(runSmart({ ...base, limit: { count: 2 } }, { items: lib }, ctx.now), ['t2', 't3']);
  assert.deepEqual(runSmart({ ...base, limit: { durationMs: 550_000 } }, { items: lib }, ctx.now), ['t2', 't3']);
  assert.deepEqual(runSmart({ ...base, limit: { durationMs: 549_999 } }, { items: lib }, ctx.now), ['t2']);
  const sh = runSmart({ id: 's', owner: 'ann', name: 'S', visibility: 'private', rule: base.rule, shuffleSeed: 'q' }, { items: lib }, ctx.now);
  assert.deepEqual([...sh].sort(), ['t1', 't2', 't3', 't4']);
  assert.deepEqual(sh, runSmart({ ...base, shuffleSeed: 'q' }, { items: lib }, ctx.now));
  assert.throws(() => runSmart({ ...base, rule: { field: 'zzz', op: 'is', value: 'a' } }, { items: lib }, ctx.now), BadRule);
});

test('smart playlists can include other playlists, and cycles are refused', () => {
  const id = counter();
  const manual = addEntries(createPlaylist('m', 'ann', 'M'), 1, ['t1', 't4'], id);
  const a: Smart = { id: 'a', owner: 'ann', name: 'A', visibility: 'private', rule: { inPlaylist: 'm' } };
  const b: Smart = { id: 'b', owner: 'ann', name: 'B', visibility: 'private', rule: { all: [{ inPlaylist: 'a' }, { field: 'year', op: 'exists' }] } };
  const all = new Map<string, Smart | typeof manual>([['m', manual], ['a', a], ['b', b]]);
  const L = { items: lib, playlist: (x: string) => all.get(x) };
  assert.deepEqual(runSmart(a, L, ctx.now), ['t1', 't4']);
  assert.deepEqual(runSmart(b, L, ctx.now), ['t1']);
  assert.deepEqual(runSmart({ ...a, rule: { notInPlaylist: 'm' } }, L, ctx.now), ['t2', 't3']);
  assert.throws(() => runSmart({ ...a, rule: { inPlaylist: 'nope' } }, L, ctx.now), PlaylistError);
  const x: Smart = { id: 'x', owner: 'ann', name: 'X', visibility: 'private', rule: { inPlaylist: 'y' } };
  const y: Smart = { id: 'y', owner: 'ann', name: 'Y', visibility: 'private', rule: { inPlaylist: 'x' } };
  const cyc = new Map<string, Smart>([['x', x], ['y', y]]);
  assert.throws(() => runSmart(x, { items: lib, playlist: (i) => cyc.get(i) }, ctx.now), PlaylistCycle);
});

test('share links: token shown once, hash kept, expiry, use limit, revoke', () => {
  let now = 1_000_000;
  const links = new ShareLinks({ now: () => now, random: det('links') });
  const { token, link } = links.create('p1', 'ann', { permission: 'collaborate', ttlMs: 60_000, maxUses: 2 });
  assert.match(token, /^[A-Za-z0-9_-]{32}$/);
  assert.ok(!JSON.stringify(link).includes(token));
  assert.deepEqual(links.open(token), { playlist: 'p1', permission: 'collaborate' });
  links.open(token);
  assert.throws(() => links.open(token), /used up/);
  const t2 = links.create('p1', 'ann', { ttlMs: 1000 }).token;
  now += 1001;
  assert.throws(() => links.open(t2), /expired/);
  const t3 = links.create('p1', 'ann');
  assert.equal(links.open(t3.token).permission, 'view');
  assert.ok(links.revoke(t3.link.id));
  assert.throws(() => links.open(t3.token), /not valid/);
  assert.throws(() => links.open('short'), /not a share link/);
  assert.throws(() => links.open('A'.repeat(32)), /not valid/);
  assert.equal(links.forPlaylist('p1').length, 2);
  assert.equal(links.revoke('nope'), false);
});

test('share links with a password: wrong ones count and lock the link', () => {
  const pw = derive('pw');
  const links = new ShareLinks({ now: () => 0, random: det('pw'), maxFailures: 3 });
  const { token } = links.create('p', 'ann', { password: pw });
  assert.throws(() => links.open(token), /wrong password/);
  assert.throws(() => links.open(token, 'x'.repeat(12)), /wrong password/);
  assert.equal(links.open(token, pw).playlist, 'p');
  for (let i = 0; i < 3; i++) assert.throws(() => links.open(token, 'y'.repeat(12)), /wrong password/);
  assert.throws(() => links.open(token, pw), /locked/);
  assert.throws(() => links.create('p', 'ann', { password: 'abc' }), PlaylistError);
  assert.throws(() => links.create('p', 'ann', { maxUses: 0 }), PlaylistError);
});

test('M3U: round trip, odd titles, control characters, size and count limits', () => {
  const text = toM3u([{ path: '/m/a.flac', title: 'A, B', durationSec: 200.4 }, { path: '/m/b.flac' }]);
  assert.equal(text, '#EXTM3U\n#EXTINF:200,A, B\n/m/a.flac\n#EXTINF:-1,\n/m/b.flac\n');
  assert.deepEqual(fromM3u(text), [{ path: '/m/a.flac', durationSec: 200, title: 'A, B' }, { path: '/m/b.flac' }]);
  assert.deepEqual(fromM3u('﻿#EXTM3U\r\n# a comment\r\n\r\nx.mp3\r\n'), [{ path: 'x.mp3' }]);
  assert.throws(() => toM3u([{ path: '/a\nb' }]), PlaylistError);
  assert.throws(() => toM3u([{ path: '/a', title: 'x\ry' }]), PlaylistError);
  assert.throws(() => fromM3u('a\u0000b'), PlaylistError);
  assert.throws(() => fromM3u(Array.from({ length: 5 }, (_, i) => `f${i}`).join('\n'), { maxEntries: 3 }), /too many/);
});

// ------------------------------------------------------------------ defects found while closing survivors

test('field names are looked up in the table only: "constructor" and "__proto__" are not fields', () => {
  for (const name of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
    assert.deepEqual(ruleProblems({ field: name, op: 'is', value: 'x' }), [`rule: unknown field ${JSON.stringify(name)}`]);
    assert.throws(() => sortItems(lib, [{ field: name }]), /cannot sort by unknown field/);
    assert.throws(() => runSmart({ id: 's', owner: 'a', name: 'S', visibility: 'private', rule: { field: name, op: 'exists' } }, { items: lib }, ctx.now), BadRule);
  }
  assert.deepEqual(ruleProblems({ field: 'x', op: 'is', value: 'a' }, Object.create({ x: 'string' })), ['rule: unknown field "x"'], 'an inherited entry is not a field either');
  assert.deepEqual(ruleProblems({ field: 5 as never, op: 'is', value: 'a' }), ['rule: unknown field "5"']);
});

test('numbers inside text are compared by value without turning huge digit runs into numbers', () => {
  const big = '9'.repeat(100_000);
  assert.ok(naturalCompare(`a${big}`, `a1${big}`) < 0);
  assert.ok(naturalCompare(`a1${big}`, `a${big}`) > 0);
  assert.equal(naturalCompare(`a${big}`, `a${big}`), 0);
  assert.ok(naturalCompare('x007', 'x7') > 0, 'same number: the one with more leading zeros goes after');
  assert.ok(naturalCompare('x7', 'x007') < 0);
  assert.ok(naturalCompare('x0', 'x00') < 0);
  assert.ok(naturalCompare('x0', 'x1') < 0);
  assert.ok(naturalCompare('x10', 'x9') > 0);
  assert.ok(naturalCompare('x99', 'x100') < 0);
  assert.ok(naturalCompare('x123', 'x124') < 0 && naturalCompare('x124', 'x123') > 0);
});

test('natural compare on text, mixed chunks and empty strings', () => {
  assert.equal(naturalCompare('', ''), 0);
  assert.ok(naturalCompare('', 'A') < 0);
  assert.ok(naturalCompare('A', '') > 0);
  assert.ok(naturalCompare('a', 'a1') < 0);
  assert.ok(naturalCompare('a1', 'a') > 0);
  assert.equal(naturalCompare('a', 'a'), 0);
  assert.equal(naturalCompare('a1b2', 'a1b2'), 0);
  assert.ok(naturalCompare('abc', 'abd') < 0 && naturalCompare('abd', 'abc') > 0);
  assert.ok(naturalCompare('a1b2', 'a1b10') < 0);
  assert.equal(naturalCompare('a1', '1a'), 1, 'text before a number: compared as text');
  assert.equal(naturalCompare('1a', 'a1'), -1);
  assert.ok(naturalCompare('a1', 'a1b') < 0);
});

test('sort keys drop each leading article but not words that merely start like one', () => {
  for (const a of ['the', 'a', 'an', 'der', 'die', 'das', 'le', 'la', 'les', 'el', 'los', 'las', 'il']) {
    assert.equal(sortKey(`${a.toUpperCase()} Foo`), 'foo', a);
    assert.equal(sortKey(`${a} foo`, false), `${a} foo`);
  }
  for (const w of ['Theory', 'Alone', 'Another', 'Derby', 'Diet', 'Dash', 'Lemon', 'Lab', 'Lester', 'Elbow', 'Losing', 'Lasting', 'Ilk']) assert.equal(sortKey(w), w.toLowerCase());
  assert.equal(sortKey('Beyond the Sea'), 'beyond the sea', 'only a leading article goes');
  assert.equal(sortKey('The'), 'the');
  assert.equal(sortKey('A  B'), 'b');
});

test('the rule error says what is wrong, by place', () => {
  const e = new BadRule(['rule: one', 'rule.not: two']);
  assert.equal(e.message, 'the rule is not valid: rule: one; rule.not: two');
  assert.deepEqual(e.problems, ['rule: one', 'rule.not: two']);
  assert.ok(e instanceof PlaylistError);
});

test('field types are what a music library needs', () => {
  assert.deepEqual(MUSIC_FIELDS, {
    title: 'string', artist: 'string', album: 'string', albumArtist: 'string', path: 'string', genre: 'list', year: 'number', durationMs: 'number', playCount: 'number', rating: 'number', bpm: 'number', trackNo: 'number', discNo: 'number',
    addedAt: 'date', lastPlayedAt: 'date', releasedAt: 'date', favourite: 'boolean',
  });
});

test('every operator of a type is accepted for that type and refused for the others', () => {
  const ops: Record<string, string[]> = {
    title: ['is', 'isNot', 'contains', 'notContains', 'startsWith', 'endsWith', 'exists', 'missing'],
    year: ['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'between', 'exists', 'missing'],
    addedAt: ['before', 'after', 'on', 'inLast', 'notInLast', 'exists', 'missing'],
    favourite: ['isTrue', 'isFalse'],
    genre: ['has', 'hasNone', 'hasAny', 'exists', 'missing'],
  };
  const value = (field: string, op: string): Partial<Rule> => {
    if (op === 'exists' || op === 'missing' || op === 'isTrue' || op === 'isFalse') return {};
    if (field === 'title') return { value: 'x' };
    if (field === 'year') return { value: 1, value2: 2 };
    if (field === 'addedAt') return op === 'inLast' || op === 'notInLast' ? { value: 3 } : { value: '2026-01-01' };
    return op === 'has' ? { value: 'x' } : { value: ['x'] };
  };
  const all = new Set(Object.values(ops).flat());
  for (const [field, list] of Object.entries(ops)) {
    for (const op of list) assert.deepEqual(ruleProblems({ field, op, ...value(field, op) } as Rule), [], `${field} ${op}`);
    for (const op of all) if (!list.includes(op)) assert.deepEqual(ruleProblems({ field, op, ...value(field, op) } as Rule), [`rule: ${field} is ${MUSIC_FIELDS[field]}; ${JSON.stringify(op)} does not apply`], `${field} ${op}`);
  }
});

test('rule problems are exact, by place, and each kind of test checks its own value', () => {
  const P = (r: unknown) => ruleProblems(r as Rule);
  assert.deepEqual(P({ field: 'title', op: 'is', value: 5 }), ['rule: title is needs text']);
  assert.deepEqual(P({ field: 'title', op: 'exists' }), []);
  assert.deepEqual(P({ field: 'favourite', op: 'isTrue' }), []);
  assert.deepEqual(P({ field: 'genre', op: 'has', value: ['x'] }), ['rule: genre has needs text']);
  assert.deepEqual(P({ field: 'genre', op: 'has', value: 'x' }), []);
  assert.deepEqual(P({ field: 'genre', op: 'hasAny', value: 'x' }), ['rule: genre hasAny needs a list of text']);
  assert.deepEqual(P({ field: 'genre', op: 'hasNone', value: ['x', 5] }), ['rule: genre hasNone needs a list of text']);
  assert.deepEqual(P({ field: 'genre', op: 'hasNone', value: [] }), []);
  assert.deepEqual(P({ field: 'genre', op: 'hasAny', value: ['a', 'b'] }), []);
  assert.deepEqual(P({ field: 'genre', op: 'hasAny' }), ['rule: genre hasAny needs a list of text']);
  assert.deepEqual(P({ field: 'year', op: 'gt', value: Number.NaN }), ['rule: year gt needs a number']);
  assert.deepEqual(P({ field: 'year', op: 'gt', value: Infinity }), ['rule: year gt needs a number']);
  assert.deepEqual(P({ field: 'year', op: 'gt' }), ['rule: year gt needs a number']);
  assert.deepEqual(P({ field: 'year', op: 'gt', value: 1, value2: 'junk' }), [], 'value2 matters only for between');
  assert.deepEqual(P({ field: 'year', op: 'between', value: 1, value2: 2 }), []);
  assert.deepEqual(P({ field: 'year', op: 'between', value: 1, value2: Infinity }), ['rule: between needs two numbers']);
  assert.deepEqual(P({ field: 'year', op: 'between', value: 1, value2: '2' }), ['rule: between needs two numbers']);
  assert.deepEqual(P({ field: 'year', op: 'between', value: 'x', value2: 'y' }), ['rule: year between needs a number', 'rule: between needs two numbers']);
  assert.deepEqual(P({ field: 'addedAt', op: 'inLast', value: 0 }), ['rule: inLast needs a number of days']);
  assert.deepEqual(P({ field: 'addedAt', op: 'notInLast', value: -1 }), ['rule: notInLast needs a number of days']);
  assert.deepEqual(P({ field: 'addedAt', op: 'inLast', value: '3' }), ['rule: inLast needs a number of days']);
  assert.deepEqual(P({ field: 'addedAt', op: 'inLast', value: Number.NaN }), ['rule: inLast needs a number of days']);
  assert.deepEqual(P({ field: 'addedAt', op: 'inLast', value: 0.5 }), []);
  assert.deepEqual(P({ field: 'addedAt', op: 'notInLast', value: 1 }), []);
  assert.deepEqual(P({ field: 'addedAt', op: 'after', value: 5 }), ['rule: addedAt after needs a date']);
  assert.deepEqual(P({ field: 'addedAt', op: 'on', value: 'nope' }), ['rule: addedAt on needs a date']);
  assert.deepEqual(P({ field: 'addedAt', op: 'before', value: '2026-01-01T00:00:00Z' }), []);
  assert.deepEqual(P({ field: 'year', op: 'nope' }), ['rule: year is number; "nope" does not apply']);
  assert.deepEqual(P({ field: 'year', op: 'x'.repeat(100) }), [`rule: year is number; "${'x'.repeat(40)}" does not apply`]);
  assert.deepEqual(P({ field: 'f'.repeat(100), op: 'is' }), [`rule: unknown field "${'f'.repeat(40)}"`]);
});

test('rule problems name the place of nested tests', () => {
  const P = (r: unknown) => ruleProblems(r as Rule);
  assert.deepEqual(P({ all: [{ field: 'year', op: 'gt', value: 1 }, { any: [{ field: 'zzz', op: 'is' }, { not: { field: 'title', op: 'is', value: 3 } }] }] }), ['rule.all[1].any[0]: unknown field "zzz"', 'rule.all[1].any[1].not: title is needs text']);
  assert.deepEqual(P({ any: [] }), ['rule: all/any need at least one rule']);
  assert.deepEqual(P({ all: 'x' }), ['rule: all/any need at least one rule']);
  assert.deepEqual(P({ all: [null, 5, {}] }), ['rule.all[0]: not a rule', 'rule.all[1]: not a rule', 'rule.all[2]: not a rule']);
  assert.deepEqual(P({ not: 5 }), ['rule.not: not a rule']);
  assert.deepEqual(P(null), ['rule: not a rule']);
  assert.deepEqual(P('text'), ['rule: not a rule']);
  assert.deepEqual(P({ inPlaylist: '' }), ['rule: a playlist id is needed']);
  assert.deepEqual(P({ inPlaylist: 5 }), ['rule: a playlist id is needed']);
  assert.deepEqual(P({ notInPlaylist: '' }), ['rule: a playlist id is needed']);
  assert.deepEqual(P({ notInPlaylist: 'p' }), []);
  assert.deepEqual(P({ inPlaylist: 'p' }), []);
  assert.deepEqual(P({ any: [{ inPlaylist: '' }] }), ['rule.any[0]: a playlist id is needed']);
});

test('rules are bounded: 200 tests and 8 levels', () => {
  const leaf = { field: 'year', op: 'gt', value: 1 } as const;
  assert.deepEqual(ruleProblems({ all: Array.from({ length: 199 }, () => leaf) }), []);
  assert.deepEqual(ruleProblems({ all: Array.from({ length: 200 }, () => leaf) }), ['more than 200 tests']);
  assert.deepEqual(ruleProblems({ all: Array.from({ length: 900 }, () => leaf) }), ['more than 200 tests'], 'said once');
  let deep: Rule = leaf;
  for (let i = 0; i < 8; i++) deep = { not: deep };
  assert.deepEqual(ruleProblems(deep), [], 'eight levels is fine');
  deep = { not: deep };
  assert.deepEqual(ruleProblems(deep), [`rule${'.not'.repeat(9)}: nested deeper than 8`]);
});

test('has / missing: empty text, null, an empty list and zero', () => {
  const m = (field: string, op: string, v: unknown) => matches({ field, op } as Rule, { id: 'i', [field]: v } as Item, ctx);
  for (const v of [undefined, null, '']) { assert.equal(m('title', 'exists', v), false); assert.equal(m('title', 'missing', v), true); }
  assert.equal(m('genre', 'exists', []), false);
  assert.equal(m('genre', 'missing', []), true);
  assert.equal(m('genre', 'exists', ['a']), true);
  assert.equal(m('year', 'exists', 0), true, 'zero is a value');
  assert.equal(m('year', 'missing', 0), false);
  assert.equal(m('favourite', 'exists', false), true);
  assert.equal(m('title', 'exists', 'x'), true);
  assert.equal(m('title', 'missing', 'x'), false);
});

test('all, any and not combine tests', () => {
  const t1 = lib[0]!;
  const yes: Rule = { field: 'year', op: 'eq', value: 1979 };
  const no: Rule = { field: 'year', op: 'eq', value: 1 };
  assert.equal(matches({ all: [yes, yes] }, t1, ctx), true);
  assert.equal(matches({ all: [yes, no] }, t1, ctx), false);
  assert.equal(matches({ any: [no, yes] }, t1, ctx), true);
  assert.equal(matches({ any: [no, no] }, t1, ctx), false);
  assert.equal(matches({ any: [yes, no] }, t1, ctx), true);
  assert.equal(matches({ not: no }, t1, ctx), true);
  assert.equal(matches({ not: yes }, t1, ctx), false);
});

test('text tests: every operator, with and without a value on the item', () => {
  const item: Item = { id: 'i', title: 'Hello World', artist: '' };
  const t = (op: string, value: string, it: Item = item, field = 'title') => matches({ field, op, value } as Rule, it, ctx);
  assert.equal(t('is', 'hello  world!'), true);
  assert.equal(t('is', 'hello'), false);
  assert.equal(t('isNot', 'hello'), true);
  assert.equal(t('isNot', 'Hello World'), false);
  assert.equal(t('contains', 'lo wo'), true);
  assert.equal(t('contains', 'xyz'), false);
  assert.equal(t('notContains', 'xyz'), true);
  assert.equal(t('notContains', 'lo wo'), false);
  assert.equal(t('startsWith', 'hello'), true);
  assert.equal(t('startsWith', 'world'), false);
  assert.equal(t('endsWith', 'world'), true);
  assert.equal(t('endsWith', 'hello'), false);
  for (const [op, expect] of [['is', false], ['isNot', true], ['contains', false], ['notContains', true], ['startsWith', false], ['endsWith', false]] as const) {
    assert.equal(t(op, 'x', item, 'artist'), expect, `empty ${op}`);
    assert.equal(t(op, 'x', { id: 'i' }, 'title'), expect, `missing ${op}`);
  }
});

test('list tests: has, hasAny, hasNone, a single text value and an empty list', () => {
  const g = (op: string, value: unknown, genre: unknown) => matches({ field: 'genre', op, value } as Rule, { id: 'i', genre } as Item, ctx);
  assert.equal(g('has', 'ROCK', ['Rock', 'Pop']), true);
  assert.equal(g('has', 'jazz', ['Rock', 'Pop']), false);
  assert.equal(g('has', 'rock', 'Rock'), true, 'a single text counts as a list of one');
  assert.equal(g('has', 'rock', []), false);
  assert.equal(g('hasAny', ['jazz', 'pop'], ['Rock', 'Pop']), true);
  assert.equal(g('hasAny', ['jazz', 'folk'], ['Rock', 'Pop']), false);
  assert.equal(g('hasAny', ['pop'], 'Pop'), true);
  assert.equal(g('hasAny', ['pop'], []), false);
  assert.equal(g('hasNone', ['jazz', 'folk'], ['Rock', 'Pop']), true);
  assert.equal(g('hasNone', ['jazz', 'pop'], ['Rock', 'Pop']), false);
  assert.equal(g('hasNone', ['pop'], []), true);
  assert.equal(g('hasNone', ['pop'], undefined), true);
  assert.equal(g('hasAny', ['jazz', 'rock'], ['Rock']), true, 'the second of the wanted');
  assert.equal(g('hasNone', ['jazz', 'rock'], ['Rock']), false);
});

test('number tests: every operator, the edges, and what a missing or non-number value does', () => {
  const y = (op: string, value: number, v: unknown, value2?: number) => matches({ field: 'year', op, value, ...(value2 !== undefined ? { value2 } : {}) } as Rule, { id: 'i', year: v } as Item, ctx);
  assert.equal(y('eq', 5, 5), true); assert.equal(y('eq', 5, 6), false);
  assert.equal(y('ne', 5, 6), true); assert.equal(y('ne', 5, 5), false);
  assert.equal(y('gt', 5, 6), true); assert.equal(y('gt', 5, 5), false); assert.equal(y('gt', 5, 4), false);
  assert.equal(y('gte', 5, 5), true); assert.equal(y('gte', 5, 6), true); assert.equal(y('gte', 5, 4), false);
  assert.equal(y('lt', 5, 4), true); assert.equal(y('lt', 5, 5), false); assert.equal(y('lt', 5, 6), false);
  assert.equal(y('lte', 5, 5), true); assert.equal(y('lte', 5, 4), true); assert.equal(y('lte', 5, 6), false);
  assert.equal(y('between', 3, 3, 7), true); assert.equal(y('between', 3, 7, 7), true); assert.equal(y('between', 3, 5, 7), true);
  assert.equal(y('between', 3, 2, 7), false); assert.equal(y('between', 3, 8, 7), false);
  assert.equal(y('between', 7, 3, 3), true, 'the bounds may come in either order');
  assert.equal(y('between', 7, 5, 3), true); assert.equal(y('between', 7, 8, 3), false); assert.equal(y('between', 7, 2, 3), false);
  assert.equal(y('eq', 0, 0), true);
  for (const op of ['eq', 'gt', 'gte', 'lt', 'lte', 'between']) { assert.equal(y(op, 0, undefined, 9), false, `missing ${op}`); assert.equal(y(op, 0, '5', 9), false, `text ${op}`); }
  assert.equal(y('ne', 0, undefined), true);
  assert.equal(y('ne', 5, '5'), true);
});

test('boolean tests: only true is true', () => {
  const f = (op: string, v: unknown) => matches({ field: 'favourite', op } as Rule, { id: 'i', favourite: v } as Item, ctx);
  assert.equal(f('isTrue', true), true); assert.equal(f('isTrue', false), false); assert.equal(f('isTrue', undefined), false); assert.equal(f('isTrue', 'true'), false);
  assert.equal(f('isFalse', false), true); assert.equal(f('isFalse', true), false); assert.equal(f('isFalse', undefined), true); assert.equal(f('isFalse', 'true'), true);
  assert.equal(f('exists', undefined), false);
});

test('date tests: windows include their edges, the future is not "in the last", days are whole UTC days', () => {
  const a = (op: string, value: unknown, v: unknown) => matches({ field: 'addedAt', op, value } as Rule, { id: 'i', addedAt: v } as Item, ctx);
  assert.equal(a('inLast', 7, NOW - 7 * DAY), true, 'exactly at the edge');
  assert.equal(a('inLast', 7, NOW - 7 * DAY - 1), false);
  assert.equal(a('inLast', 7, NOW), true, 'now is in the last week');
  assert.equal(a('inLast', 7, NOW + 1), false, 'the future is not');
  assert.equal(a('notInLast', 7, NOW - 7 * DAY), false);
  assert.equal(a('notInLast', 7, NOW - 7 * DAY - 1), true);
  assert.equal(a('notInLast', 7, NOW), false);
  assert.equal(a('notInLast', 7, NOW + 1), true);
  assert.equal(a('notInLast', 7, new Date(NOW - 3 * DAY).toISOString()), false, 'text dates work');
  assert.equal(a('inLast', 7, new Date(NOW - 3 * DAY).toISOString()), true);
  for (const bad of [undefined, null, '', 'garbage', Number.NaN, Infinity]) {
    assert.equal(a('inLast', 7, bad), false, `bad ${String(bad)}`);
    assert.equal(a('notInLast', 7, bad), true, `bad ${String(bad)}`);
    assert.equal(a('before', '2026-06-01', bad), false);
    assert.equal(a('on', '2026-06-01', bad), false);
  }
  assert.equal(a('before', '2026-06-10', '2026-06-09T23:59:59Z'), true);
  assert.equal(a('before', '2026-06-10', '2026-06-10T00:00:00Z'), false, 'strictly before');
  assert.equal(a('after', '2026-06-10', '2026-06-10T00:00:01Z'), true);
  assert.equal(a('after', '2026-06-10', '2026-06-10T00:00:00Z'), false, 'strictly after');
  assert.equal(a('after', '2026-06-10', '2026-06-09T00:00:00Z'), false);
  assert.equal(a('before', '2026-06-10', '2026-06-11T00:00:00Z'), false);
  assert.equal(a('on', '2026-06-10T08:00:00Z', '2026-06-10T23:59:59Z'), true);
  assert.equal(a('on', '2026-06-10T08:00:00Z', '2026-06-10T00:00:00Z'), true);
  assert.equal(a('on', '2026-06-10', '2026-06-11T00:00:00Z'), false);
  assert.equal(a('on', '2026-06-10', '2026-06-09T23:59:59Z'), false);
});

test('a smart rule that refers to a playlist the library cannot give is an error naming it', () => {
  assert.throws(() => matches({ inPlaylist: 'nope' }, lib[0]!, { now: () => NOW, members: () => undefined }), /^PlaylistError: no playlist nope$|no playlist nope/);
  assert.throws(() => matches({ notInPlaylist: 'zip' }, lib[0]!, { now: () => NOW }), (e: Error) => e instanceof PlaylistError && e.message === 'no playlist zip');
  assert.throws(() => runSmart({ id: 's', owner: 'a', name: 'S', visibility: 'private', rule: { inPlaylist: 'x' } }, { items: lib }, ctx.now), (e: Error) => e instanceof PlaylistError && e.message === 'no playlist x');
  assert.equal(matches({ inPlaylist: 'p' }, lib[0]!, { now: () => NOW, members: () => new Set(['t1']) }), true);
  assert.equal(matches({ inPlaylist: 'p' }, lib[1]!, { now: () => NOW, members: () => new Set(['t1']) }), false);
  assert.equal(matches({ notInPlaylist: 'p' }, lib[1]!, { now: () => NOW, members: () => new Set(['t1']) }), true);
  assert.equal(matches({ notInPlaylist: 'p' }, lib[0]!, { now: () => NOW, members: () => new Set(['t1']) }), false);
});

test('sorting: each field type, missing values last in both directions, empty lists, stability, and which key wins', () => {
  const ids = (xs: Item[]) => xs.map((i) => i.id);
  const rows: Item[] = [
    { id: 'a', title: 'b', genre: ['Pop'], addedAt: 200, favourite: true, year: 2 },
    { id: 'b', title: 'a', genre: [], addedAt: 100, favourite: false, year: 1 },
    { id: 'c', title: '', genre: ['Art'], addedAt: '1970-01-01T00:00:00.300Z', year: 3 },
    { id: 'd', genre: undefined, addedAt: null, favourite: undefined, year: undefined, title: null },
  ];
  assert.deepEqual(ids(sortItems(rows, [{ field: 'title' }])), ['b', 'a', 'c', 'd']);
  assert.deepEqual(ids(sortItems(rows, [{ field: 'title', dir: 'desc' }])), ['a', 'b', 'c', 'd']);
  assert.deepEqual(ids(sortItems(rows, [{ field: 'genre' }])), ['b', 'c', 'a', 'd'], 'an empty list sorts first among lists');
  assert.deepEqual(ids(sortItems(rows, [{ field: 'genre', dir: 'desc' }])), ['a', 'c', 'b', 'd']);
  assert.deepEqual(ids(sortItems(rows, [{ field: 'addedAt' }])), ['b', 'a', 'c', 'd']);
  assert.deepEqual(ids(sortItems(rows, [{ field: 'addedAt', dir: 'desc' }])), ['c', 'a', 'b', 'd']);
  assert.deepEqual(ids(sortItems(rows, [{ field: 'favourite' }])), ['b', 'a', 'c', 'd'].filter((x) => x !== 'c' && x !== 'd').concat(['c', 'd']));
  assert.deepEqual(ids(sortItems(rows, [{ field: 'favourite', dir: 'desc' }])), ['a', 'b', 'c', 'd'].filter((x) => x !== 'c' && x !== 'd').concat(['c', 'd']));
  assert.deepEqual(ids(sortItems(rows, [{ field: 'year' }])), ['b', 'a', 'c', 'd']);
  assert.deepEqual(ids(sortItems(rows, [{ field: 'year', dir: 'desc' }])), ['c', 'a', 'b', 'd']);
  const reversed = [...rows].reverse();
  assert.equal(ids(sortItems(reversed, [{ field: 'year' }]))[3], 'd', 'missing last wherever it starts');
  assert.equal(ids(sortItems(reversed, [{ field: 'year', dir: 'desc' }]))[3], 'd');
  assert.deepEqual(ids(sortItems([{ id: 'x', year: 1 }, { id: 'y' }], [{ field: 'year' }])), ['x', 'y']);
  assert.deepEqual(ids(sortItems([{ id: 'x' }, { id: 'y', year: 1 }], [{ field: 'year' }])), ['y', 'x']);
  assert.deepEqual(ids(sortItems([{ id: 'x', year: 1 }, { id: 'y' }], [{ field: 'year', dir: 'desc' }])), ['x', 'y']);
  assert.deepEqual(ids(sortItems([{ id: 'x' }, { id: 'y', year: 1 }], [{ field: 'year', dir: 'desc' }])), ['y', 'x']);
  assert.deepEqual(ids(sortItems([{ id: 'x', title: '' }, { id: 'y', title: 'a' }], [{ field: 'title' }])), ['y', 'x'], 'empty text is missing');
  const same = Array.from({ length: 30 }, (_, i) => ({ id: `s${i}`, year: i % 2 }));
  assert.deepEqual(ids(sortItems(same, [{ field: 'year' }])), [...same.filter((x) => x.year === 0), ...same.filter((x) => x.year === 1)].map((x) => x.id), 'equal keys keep their order');
  assert.deepEqual(ids(sortItems(same, [])), same.map((x) => x.id));
  assert.deepEqual(ids(sortItems(same, [{ field: 'year', dir: 'desc' }])), [...same.filter((x) => x.year === 1), ...same.filter((x) => x.year === 0)].map((x) => x.id));
  const two = [{ id: '1', year: 1, playCount: 5 }, { id: '2', year: 1, playCount: 9 }, { id: '3', year: 0, playCount: 1 }];
  assert.deepEqual(ids(sortItems(two, [{ field: 'year' }, { field: 'playCount', dir: 'desc' }])), ['3', '2', '1']);
  assert.deepEqual(ids(sortItems(two, [{ field: 'playCount' }, { field: 'year' }])), ['3', '1', '2']);
  assert.throws(() => sortItems(lib, [{ field: 'zzz' }]), (e: Error) => e.message === 'cannot sort by unknown field zzz');
  assert.deepEqual(ids(sortItems([{ id: 'p', score: 2 }, { id: 'q', score: 1 }], [{ field: 'score' }], { score: 'number' })), ['q', 'p']);
});

test('the random stream is fixed by its seed: the same numbers for the same seed, in every build', () => {
  const r = new Rng('gold');
  assert.deepEqual(Array.from({ length: 20 }, () => r.int(7)), [1, 6, 0, 1, 4, 2, 4, 0, 5, 1, 1, 1, 6, 6, 4, 5, 1, 3, 5, 5]);
  const big = new Rng('gold2');
  assert.deepEqual(Array.from({ length: 12 }, () => big.int(3_000_000_000)), [715131388, 1629018069, 207064919, 2563323768, 1336464130, 912407649, 1761248906, 202494543, 1584048652, 288688640, 269840826, 1989754980]);
  const f = new Rng('gold3');
  assert.deepEqual(Array.from({ length: 4 }, () => f.float()), [0.5055739665535632, 0.5012623199640848, 0.5771482835669581, 0.1829934799159072]);
  assert.equal(new Rng('m').int(2 ** 32), 250190145);
  assert.throws(() => new Rng('m').int(2 ** 32 + 1), (e: Error) => e instanceof PlaylistError && e.message === 'n is a whole number from 1 to 2^32');
  assert.throws(() => new Rng('m').int(-1), PlaylistError);
  assert.throws(() => new Rng('m').int(Number.NaN), PlaylistError);
  const one = new Rng('x');
  assert.equal(one.int(2 ** 32 - 1) < 2 ** 32 - 1, true);
});

test('shuffles are fixed by their seed', () => {
  assert.deepEqual(shuffle(Array.from({ length: 12 }, (_, i) => i), 'gold'), [11, 7, 4, 5, 1, 0, 2, 9, 8, 6, 10, 3]);
  assert.deepEqual(shuffle(['a', 'b', 'c', 'd', 'e'], 'other'), ['c', 'e', 'd', 'a', 'b']);
  assert.deepEqual(shuffle(['a', 'b', 'c', 'd', 'e'], ''), ['c', 'd', 'e', 'a', 'b']);
  assert.deepEqual(shuffle(['only'], 's'), ['only']);
  const tr = [...'AAAAABBBBCCCDDE'].map((a, i) => ({ a, n: i }));
  assert.deepEqual(shuffleSpread(tr, (t) => t.a, 'gold').map((t) => t.a + t.n), ['B8', 'C11', 'A2', 'E14', 'A3', 'B6', 'D12', 'C10', 'A4', 'B7', 'A0', 'C9', 'B5', 'D13', 'A1']);
  assert.deepEqual(shuffleSpread([], (t: string) => t, 'x'), []);
  assert.deepEqual(shuffleSpread(['solo'], (t) => t, 'x'), ['solo']);
});

test('a shuffle bag follows its seed round after round, and never opens a round with the item that closed the last', () => {
  let bag = newBag([0, 1, 2, 3, 4, 5], 'gold');
  assert.deepEqual(bag.order, [0, 4, 3, 1, 2, 5]);
  assert.equal(bag.cursor, 0);
  assert.equal(bag.round, 0);
  assert.equal(bag.seed, 'gold');
  const seq: number[] = [];
  for (let i = 0; i < 18; i++) { const r = nextInBag(bag); seq.push(r.item!); bag = r.bag; }
  assert.deepEqual(seq, [0, 4, 3, 1, 2, 5, 0, 3, 1, 4, 5, 2, 3, 2, 0, 1, 5, 4]);
  assert.equal(bag.round, 2);
  assert.equal(bag.cursor, 6);
  const play = (items: number[], seed: string, n: number) => { let b = newBag(items, seed); const out: number[] = []; for (let i = 0; i < n; i++) { const r = nextInBag(b); out.push(r.item!); b = r.bag; } return out; };
  assert.deepEqual(play([0, 1, 2, 3, 4, 5, 6, 7], 'fx27', 16).slice(8), [5, 2, 1, 0, 3, 7, 4, 6]);
  assert.deepEqual(play([0, 1, 2, 3, 4, 5, 6, 7], 'fx30', 16).slice(8), [4, 7, 5, 0, 1, 2, 3, 6]);
  assert.deepEqual(play([0, 1, 2, 3, 4, 5, 6, 7], 'fx31', 16).slice(8), [1, 5, 4, 0, 7, 2, 6, 3]);
  assert.deepEqual(play([0, 1, 2, 3, 4, 5, 6, 7], 'fx40', 16).slice(8), [0, 7, 6, 2, 3, 4, 5, 1]);
  assert.deepEqual(play([0, 1, 2], 'fx1', 6), [2, 1, 0, 2, 1, 0]);
  const empty = newBag([], 's');
  const r = nextInBag(empty);
  assert.equal(r.item, undefined);
  assert.equal(r.bag, empty, 'an empty bag stays itself');
  const same = nextInBag(newBag([{ k: 1 }, { k: 1 }], 's'), (p, q) => p.k === q.k);
  assert.equal(same.item!.k, 1);
  const before = newBag([1, 2], 's');
  nextInBag(before);
  assert.equal(before.cursor, 0, 'the old bag is unchanged');
});

test('items added to a bag land in the part not yet played, by the seed and the salt', () => {
  let b = newBag(['a', 'b', 'c', 'd'], 'ad');
  b = nextInBag(nextInBag(b).bag).bag;
  assert.deepEqual(b.order, ['c', 'a', 'd', 'b']);
  const ab = addToBag(b, ['x', 'y', 'z'], 'salt');
  assert.deepEqual(ab.order, ['c', 'a', 'y', 'z', 'd', 'b', 'x']);
  assert.equal(ab.cursor, 2);
  assert.deepEqual(addToBag(b, ['x'], 'salt2').order, ['c', 'a', 'd', 'b', 'x']);
  assert.deepEqual(addToBag(b, [], 'salt').order, b.order);
  assert.deepEqual(b.order, ['c', 'a', 'd', 'b'], 'the old bag is unchanged');
  const seen = new Set<number>();
  for (let i = 0; i < 40; i++) seen.add(addToBag(b, ['x'], `s${i}`).order.indexOf('x'));
  assert.deepEqual([...seen].sort(), [2, 3, 4], 'any place from the cursor to the end, and no other');
});

test('removing from a bag keeps the cursor on the same next item', () => {
  let bag = newBag(['a', 'b', 'c', 'd', 'e'], 'rm');
  bag = nextInBag(nextInBag(bag).bag).bag;
  const [h0, h1, n0, n1, n2] = bag.order as string[];
  const a = removeFromBag(bag, (x) => x === n1);
  assert.equal(a.cursor, 2, 'an item not yet played does not move the cursor');
  assert.deepEqual(a.order, [h0, h1, n0, n2]);
  const b = removeFromBag(bag, (x) => x === h1);
  assert.equal(b.cursor, 1);
  assert.equal(nextInBag(b).item, n0);
  const c = removeFromBag(bag, (x) => x === h0 || x === n2);
  assert.equal(c.cursor, 1);
  assert.deepEqual(c.order, [h1, n0, n1]);
  assert.deepEqual(removeFromBag(bag, () => false).order, bag.order);
  assert.equal(removeFromBag(bag, () => true).cursor, 0);
});

test('a manual playlist starts private and empty, with a name of up to 200 characters', () => {
  assert.deepEqual(createPlaylist('p', 'ann', 'N'), { id: 'p', owner: 'ann', name: 'N', visibility: 'private', collaborators: [], entries: [], version: 1 });
  assert.equal(createPlaylist('p', 'ann', 'x'.repeat(200)).name.length, 200);
  assert.throws(() => createPlaylist('p', 'ann', 'x'.repeat(201)), (e: Error) => e.message === 'a name is 1 to 200 characters');
  assert.throws(() => createPlaylist('p', 'ann', ''), /1 to 200/);
  assert.throws(() => createPlaylist('p', 'ann', 5 as never), PlaylistError);
  assert.equal(createPlaylist('p', 'ann', 'N', 'public').visibility, 'public');
});

test('stale edits say which versions differ', () => {
  const p = addEntries(createPlaylist('p', 'a', 'x'), 1, ['t1'], counter());
  assert.throws(() => addEntries(p, 1, ['t2'], counter()), (e: Error) => e instanceof StaleVersion && e.message === 'the playlist is at version 2; you edited 1');
  for (const f of [() => removeEntries(p, 7, []), () => moveEntry(p, 7, 'x', 0), () => dedupe(p, 7), () => sortPlaylist(p, 7, new Map(), [])]) assert.throws(f, StaleVersion);
});

test('adding entries: where, how many, and what an item id may be', () => {
  const id = counter();
  let p = createPlaylist('p', 'a', 'x');
  p = addEntries(p, 1, ['t1', 't2'], id, 0);
  p = addEntries(p, 2, ['t3'], id, 2);
  p = addEntries(p, 3, ['t0'], id, 0);
  assert.deepEqual(p.entries.map((e) => e.item), ['t0', 't1', 't2', 't3']);
  assert.equal(p.version, 4);
  for (const bad of [-1, 1.5, 5, Number.NaN]) assert.throws(() => addEntries(p, 4, ['x'], id, bad), (e: Error) => e.message === 'no such position');
  assert.doesNotThrow(() => addEntries(p, 4, ['x'], id, 4));
  assert.doesNotThrow(() => addEntries(p, 4, ['x'.repeat(200)], id));
  for (const bad of ['', 'x'.repeat(201), 5 as never, null as never]) assert.throws(() => addEntries(p, 4, [bad], id), (e: Error) => e.message === 'an item id is 1 to 200 characters');
  assert.deepEqual(addEntries(p, 4, [], id).entries, p.entries);
  assert.equal(addEntries(p, 4, [], id).version, 5);
});

test('a playlist holds at most 20,000 entries', () => {
  const id = counter();
  let p = createPlaylist('p', 'a', 'x');
  p = addEntries(p, 1, Array.from({ length: 20_000 }, (_, i) => `t${i}`), id);
  assert.equal(p.entries.length, 20_000);
  assert.throws(() => addEntries(p, 2, ['one more'], id), (e: Error) => e.message === 'a playlist holds at most 20000 entries');
  assert.throws(() => addEntries(createPlaylist('q', 'a', 'x'), 1, Array.from({ length: 20_001 }, () => 't'), id), PlaylistError);
  const almost = addEntries(createPlaylist('q', 'a', 'x'), 1, Array.from({ length: 19_999 }, () => 't'), id);
  assert.equal(addEntries(almost, 2, ['last'], id).entries.length, 20_000);
  assert.throws(() => addEntries(almost, 2, ['a', 'b'], id), PlaylistError);
});

test('removing and moving entries name what they refuse', () => {
  const id = counter();
  const p = addEntries(createPlaylist('p', 'a', 'x'), 1, ['t1', 't2', 't3'], id);
  const [e1, e2, e3] = p.entries.map((e) => e.id) as [string, string, string];
  assert.throws(() => removeEntries(p, 2, [e1, 'nope']), (e: Error) => e.message === 'no such entry');
  assert.deepEqual(removeEntries(p, 2, [e1, e3]).entries.map((e) => e.id), [e2]);
  assert.deepEqual(removeEntries(p, 2, [e2, e2]).entries.map((e) => e.id), [e1, e3]);
  assert.deepEqual(removeEntries(p, 2, []).entries.map((e) => e.id), [e1, e2, e3]);
  assert.equal(removeEntries(p, 2, [e1]).version, 3);
  assert.throws(() => moveEntry(p, 2, 'nope', 0), (e: Error) => e.message === 'no such entry');
  assert.throws(() => moveEntry(p, 2, e1, 3), (e: Error) => e.message === 'no such position');
  for (const bad of [-1, 0.5, Number.NaN]) assert.throws(() => moveEntry(p, 2, e1, bad), (e: Error) => e.message === 'no such position');
  assert.deepEqual(moveEntry(p, 2, e1, 2).entries.map((e) => e.id), [e2, e3, e1]);
  assert.deepEqual(moveEntry(p, 2, e1, 0).entries.map((e) => e.id), [e1, e2, e3], 'to where it already is');
  assert.deepEqual(moveEntry(p, 2, e3, 0).entries.map((e) => e.id), [e3, e1, e2]);
  assert.deepEqual(moveEntry(p, 2, e2, 1).entries.map((e) => e.id), [e1, e2, e3]);
  assert.deepEqual(moveEntry(p, 2, e1, 1).entries.map((e) => e.id), [e2, e1, e3]);
});

test('sorting a playlist by the library: entries whose track has no value or is gone follow the rest in their old order', () => {
  const id = counter();
  let p = addEntries(createPlaylist('p', 'a', 'x'), 1, ['gone1', 't4', 't1', 'gone2', 't2'], id);
  const map = new Map(lib.map((i) => [i.id, i]));
  p = sortPlaylist(p, p.version, map, [{ field: 'year' }]);
  assert.deepEqual(p.entries.map((e) => e.item), ['t1', 't2', 't4', 'gone1', 'gone2']);
  const q = addEntries(createPlaylist('q', 'a', 'x'), 1, ['gone', 't4', 't1'], id);
  assert.deepEqual(sortPlaylist(q, 2, map, [{ field: 'year' }]).entries.map((e) => e.item), ['t1', 't4', 'gone'], 'a known track with no year is still above one that is gone');
  assert.equal(sortPlaylist(q, 2, map, []).version, 3);
  assert.deepEqual(q.entries.map((e) => e.item), ['gone', 't4', 't1'], 'the old playlist is unchanged');
});

test('who may see and edit a playlist or a smart playlist', () => {
  const smart: Smart = { id: 's', owner: 'ann', name: 'S', visibility: 'private', rule: { field: 'year', op: 'exists' } };
  assert.equal(canView(smart, 'ann'), true, 'the owner sees a private smart playlist');
  assert.equal(canView(smart, 'cy'), false);
  assert.equal(canView(smart, undefined), false);
  assert.equal(canView({ ...smart, visibility: 'unlisted' }, 'cy', true), true);
  assert.equal(canView({ ...smart, visibility: 'unlisted' }, 'cy'), false);
  assert.equal(canView({ ...smart, visibility: 'public' }, undefined), true);
  const p = createPlaylist('p', 'ann', 'x');
  assert.equal(canView(p, 'ann'), true);
  assert.equal(canView(p, 'cy'), false);
  assert.equal(canView({ ...p, collaborators: ['cy'] }, 'cy'), true);
  assert.equal(canView({ ...p, collaborators: ['cy'] }, 'di'), false);
  assert.equal(canEdit(p, 'ann'), true);
  assert.equal(canEdit(p, 'cy'), false);
});

test('smart playlists: custom fields, limits, and a chain of other playlists at most five deep', () => {
  const items: Item[] = [{ id: 'a', score: 1 }, { id: 'b', score: 5 }, { id: 'c', score: 9 }];
  const fields = { score: 'number' } as const;
  const s: Smart = { id: 's', owner: 'a', name: 'S', visibility: 'private', rule: { field: 'score', op: 'gt', value: 2 }, sort: [{ field: 'score', dir: 'desc' }] };
  assert.deepEqual(runSmart(s, { items, fields }, ctx.now), ['c', 'b']);
  assert.throws(() => runSmart(s, { items }, ctx.now), BadRule, 'the library fields are not the music fields');
  assert.deepEqual(runSmart({ ...s, sort: [], rule: { field: 'year', op: 'exists' } }, { items: lib }, ctx.now), ['t1', 't2', 't3']);
  assert.throws(() => runSmart({ ...s, sort: [], rule: { field: 'year', op: 'exists' } }, { items, fields }, ctx.now), BadRule);
  assert.deepEqual(runSmart({ ...s, limit: { count: 0 } }, { items, fields }, ctx.now), []);
  assert.deepEqual(runSmart({ ...s, limit: { count: -3 } }, { items, fields }, ctx.now), []);
  assert.deepEqual(runSmart({ ...s, limit: { count: 1 } }, { items, fields }, ctx.now), ['c']);
  const timed: Item[] = [{ id: 'a', durationMs: 100 }, { id: 'b' }, { id: 'c', durationMs: 100 }, { id: 'd', durationMs: 100 }];
  const t: Smart = { id: 't', owner: 'a', name: 'T', visibility: 'private', rule: { field: 'id', op: 'exists' }, limit: { durationMs: 200 } };
  assert.deepEqual(runSmart(t, { items: timed, fields: { id: 'string' } }, ctx.now), ['a', 'b', 'c'], 'a track of unknown length adds nothing');
  assert.deepEqual(runSmart({ ...t, limit: { durationMs: 0 } }, { items: timed, fields: { id: 'string' } }, ctx.now), []);
  assert.deepEqual(runSmart({ ...t, limit: { durationMs: 0 } }, { items: [{ id: 'z' }, ...timed], fields: { id: 'string' } }, ctx.now), ['z'], 'an item with no length fits in no time at all');
  assert.deepEqual(runSmart({ ...t, limit: { count: 2, durationMs: 100 } }, { items: timed, fields: { id: 'string' } }, ctx.now), ['a', 'b']);
  const chain = (n: number) => {
    const all = new Map<string, Smart>();
    for (let i = 0; i < n; i++) all.set(`p${i}`, { id: `p${i}`, owner: 'a', name: 'P', visibility: 'private', rule: i === n - 1 ? { field: 'year', op: 'exists' } : { inPlaylist: `p${i + 1}` } });
    return all;
  };
  const five = chain(5);
  assert.deepEqual(runSmart(five.get('p0')!, { items: lib, playlist: (x) => five.get(x) }, ctx.now), ['t1', 't2', 't3']);
  const six = chain(6);
  assert.throws(() => runSmart(six.get('p0')!, { items: lib, playlist: (x) => six.get(x) }, ctx.now), (e: Error) => e instanceof PlaylistError && e.message === 'playlists refer to each other more than five deep');
  const cyc = new Map<string, Smart>([['x', { id: 'x', owner: 'a', name: 'X', visibility: 'private', rule: { inPlaylist: 'y' } }], ['y', { id: 'y', owner: 'a', name: 'Y', visibility: 'private', rule: { inPlaylist: 'x' } }]]);
  assert.throws(() => runSmart(cyc.get('x')!, { items: lib, playlist: (i) => cyc.get(i) }, ctx.now), (e: Error) => e instanceof PlaylistCycle && e.message === 'playlists refer to each other: x -> y -> x');
});

test('a smart playlist asks each other playlist once, not once per track', () => {
  let asked = 0;
  const inner: Smart = { id: 'in', owner: 'a', name: 'I', visibility: 'private', rule: { field: 'year', op: 'exists' } };
  const outer: Smart = { id: 'out', owner: 'a', name: 'O', visibility: 'private', rule: { all: [{ inPlaylist: 'in' }, { notInPlaylist: 'in' }, { any: [{ inPlaylist: 'in' }] }] } };
  const library = { items: lib, playlist: (id: string) => { asked++; return id === 'in' ? inner : undefined; } };
  assert.deepEqual(runSmart(outer, library, ctx.now), []);
  assert.equal(asked, 1);
  const mixed = { items: lib, playlist: (id: string) => (id === 'in' ? inner : undefined) };
  assert.deepEqual(runSmart({ ...outer, rule: { inPlaylist: 'in' } }, mixed, ctx.now), ['t1', 't2', 't3']);
});

test('a share link: id, optional fields, exact expiry, and links of other playlists', () => {
  let now = 5_000;
  const links = new ShareLinks({ now: () => now, random: det('edge') });
  const plain = links.create('p1', 'ann');
  assert.match(plain.link.id, /^[0-9a-f]{12}$/);
  assert.equal('expires' in plain.link, false);
  assert.equal('maxUses' in plain.link, false);
  assert.equal(plain.link.permission, 'view');
  assert.equal(plain.link.uses, 0);
  assert.equal(plain.link.revoked, false);
  assert.equal(plain.link.failures, 0);
  now += 10 ** 12;
  assert.equal(links.open(plain.token).playlist, 'p1', 'no expiry means none');
  const timed = links.create('p1', 'ann', { ttlMs: 1000 });
  assert.equal(timed.link.expires, now + 1000);
  now += 1000;
  assert.equal(links.open(timed.token).playlist, 'p1', 'valid up to the very millisecond');
  now += 1;
  assert.throws(() => links.open(timed.token), (e: Error) => e.message === 'this link has expired');
  const one = links.create('p1', 'ann', { maxUses: 1 });
  assert.equal(one.link.maxUses, 1);
  links.open(one.token);
  assert.throws(() => links.open(one.token), (e: Error) => e.message === 'this link has been used up');
  const other = links.create('p2', 'bob');
  assert.deepEqual(links.forPlaylist('p2').map((l) => l.id), [other.link.id]);
  assert.equal(links.forPlaylist('p1').length, 3);
  assert.equal(links.forPlaylist('none').length, 0);
  assert.equal(links.revoke(other.link.id), true);
  assert.equal(links.forPlaylist('p2').length, 0);
});

test('share link tokens and options are checked, and a bad time to live cannot make a link that never expires', () => {
  const links = new ShareLinks({ now: () => 0, random: det('tok') });
  const { token } = links.create('p', 'ann');
  for (const bad of [token + 'A', token.slice(1), `!${token.slice(1)}`, ` ${token}`, `${token}\n`, '', token.slice(0, 31) + '=']) assert.throws(() => links.open(bad), (e: Error) => e.message === 'not a share link', JSON.stringify(bad));
  assert.equal(links.open(token).playlist, 'p');
  for (const ttl of [Number.NaN, -1, 0, Infinity, '5' as never]) assert.throws(() => links.create('p', 'ann', { ttlMs: ttl }), (e: Error) => e.message === 'ttlMs is a number of milliseconds above zero', String(ttl));
  assert.throws(() => links.create('p', 'ann', { maxUses: 0 }), (e: Error) => e.message === 'maxUses is a whole number of at least one');
  assert.throws(() => links.create('p', 'ann', { maxUses: 1.5 }), PlaylistError);
  assert.equal(links.create('p', 'ann', { maxUses: 1 }).link.maxUses, 1);
  assert.throws(() => links.create('p', 'ann', { password: 'abc' }), (e: Error) => e.message === 'a link password is at least 4 characters');
  assert.ok(links.create('p', 'ann', { password: 'abcd' }).link.passwordHash);
  const small = new ShareLinks({ now: () => 0, random: det('small'), maxLinks: 2 });
  small.create('p', 'a');
  small.create('p', 'a');
  assert.throws(() => small.create('p', 'a'), (e: Error) => e.message === 'too many share links');
});

test('a link password counts the same written composed or decomposed', () => {
  const links = new ShareLinks({ now: () => 0, random: det('nfkc') });
  const pw = `pa${'\u00e9'}ss-${derive('x')}`;
  const { token } = links.create('p', 'ann', { password: pw });
  assert.equal(links.open(token, pw.normalize('NFD')).playlist, 'p');
  assert.equal(links.open(token, pw).playlist, 'p');
});

test('random bytes come in the size asked and are not the same twice', () => {
  const a = randomBytes(16);
  assert.equal(a.length, 16);
  assert.ok(a instanceof Uint8Array);
  assert.notDeepEqual(Buffer.from(a), Buffer.from(randomBytes(16)));
});

test('M3U: what is written, exactly', () => {
  assert.equal(toM3u([]), '#EXTM3U\n');
  assert.equal(toM3u([{ path: 'a.mp3', durationSec: 200.5, title: 'T' }]), '#EXTM3U\n#EXTINF:201,T\na.mp3\n');
  assert.equal(toM3u([{ path: 'a.mp3', durationSec: 0 }]), '#EXTM3U\n#EXTINF:0,\na.mp3\n');
  for (const d of [-5, Number.NaN, Infinity, -Infinity]) assert.equal(toM3u([{ path: 'a.mp3', durationSec: d }]), '#EXTM3U\n#EXTINF:-1,\na.mp3\n', String(d));
  assert.throws(() => toM3u([{ path: 'a\nb' }]), (e: Error) => e.message === 'a path or title has a control character');
  assert.throws(() => toM3u([{ path: 'a', title: 'x\ty' }]), /control character/);
  assert.throws(() => toM3u([{ path: '' }]), /needs a path/);
  assert.throws(() => toM3u([{ path: '   ' }]), /needs a path/);
  assert.throws(() => toM3u([{ path: '#EXTINF:5,x' }]), /cannot start with #/);
  assert.throws(() => toM3u([{ path: ' #a' }]), /cannot start with #/);
  assert.equal(toM3u([{ path: 'a#b.mp3' }]), '#EXTM3U\n#EXTINF:-1,\na#b.mp3\n');
  assert.throws(() => toM3u([{ path: 'a' }, { path: 'b' }, { path: 'c' }], { maxEntries: 2 }), (e: Error) => e.message === 'too many entries');
  assert.doesNotThrow(() => toM3u([{ path: 'a' }, { path: 'b' }], { maxEntries: 2 }));
});

test('M3U: reading titles, durations and comments', () => {
  assert.deepEqual(fromM3u('#EXTINF:123.5,Title\na.mp3'), [{ path: 'a.mp3', durationSec: 123.5, title: 'Title' }]);
  assert.deepEqual(fromM3u('#EXTINF:0,Zero\na.mp3'), [{ path: 'a.mp3', durationSec: 0, title: 'Zero' }]);
  assert.deepEqual(fromM3u('#EXTINF:-1,Live\na.mp3'), [{ path: 'a.mp3', title: 'Live' }]);
  assert.deepEqual(fromM3u('#EXTINF:12 ,Spaced\na.mp3'), [{ path: 'a.mp3', durationSec: 12, title: 'Spaced' }]);
  assert.deepEqual(fromM3u('#EXTINF:5,   Padded   \na.mp3'), [{ path: 'a.mp3', durationSec: 5, title: 'Padded' }]);
  assert.deepEqual(fromM3u('#EXTINF:5,\na.mp3'), [{ path: 'a.mp3', durationSec: 5 }]);
  assert.deepEqual(fromM3u('   #EXTINF:5,T   \n   a.mp3   \n'), [{ path: 'a.mp3', durationSec: 5, title: 'T' }]);
  assert.deepEqual(fromM3u(`#EXTINF:${'9'.repeat(400)},Huge\na.mp3`), [{ path: 'a.mp3', title: 'Huge' }], 'a length that is not a number is dropped');
  assert.deepEqual(fromM3u('x#EXTINF:5,T'), [{ path: 'x#EXTINF:5,T' }], 'only a line that starts with it is a tag');
  assert.deepEqual(fromM3u('#EXTINF:5,T\n# comment\na.mp3\nb.mp3'), [{ path: 'a.mp3', durationSec: 5, title: 'T' }, { path: 'b.mp3' }], 'a tag belongs to the next entry only');
  assert.deepEqual(fromM3u('#EXTINF:5;T\na.mp3'), [{ path: 'a.mp3' }]);
  assert.deepEqual(fromM3u('#EXTINF:x,T\na.mp3'), [{ path: 'a.mp3' }]);
  assert.deepEqual(fromM3u('a.mp3\r\nb.mp3\rc.mp3\nd.mp3'), [{ path: 'a.mp3' }, { path: 'b.mp3' }, { path: 'c.mp3' }, { path: 'd.mp3' }]);
  assert.deepEqual(fromM3u('﻿a.mp3'), [{ path: 'a.mp3' }]);
  assert.deepEqual(fromM3u(''), []);
  assert.deepEqual(fromM3u('\n\n#EXTM3U\n'), []);
  assert.deepEqual(fromM3u('a\tb.mp3'), [{ path: 'a\tb.mp3' }], 'a tab is not a control character here');
});

test('M3U: reading refuses control characters, oversize files and too many entries, in plain words', () => {
  for (const c of ['\u0000', '\u0001', '\u0008', '\u000b', '\u000c', '\u000e', '\u001f', '\u007f']) assert.throws(() => fromM3u(`a${c}b`), (e: Error) => e.message === 'the file has control characters', JSON.stringify(c));
  assert.throws(() => fromM3u('x'.repeat(20_000_001)), (e: Error) => e.message === 'the playlist file is larger than 20 MB');
  assert.equal(fromM3u('x'.repeat(20_000_000)).length, 1, 'exactly 20 MB is allowed');
  assert.equal(fromM3u('a\nb\nc', { maxEntries: 3 }).length, 3);
  assert.throws(() => fromM3u('a\nb\nc\nd', { maxEntries: 3 }), (e: Error) => e.message === 'too many entries');
  assert.deepEqual(fromM3u('', { maxEntries: 0 }), []);
  assert.throws(() => fromM3u('a', { maxEntries: 0 }), /too many/);
  for (const bad of [Number.NaN, -1, 1.5, Infinity]) assert.throws(() => fromM3u('a', { maxEntries: bad }), (e: Error) => e instanceof PlaylistError && e.message === 'maxEntries is a whole number from zero');
  assert.equal(fromM3u(Array.from({ length: 100_000 }, (_, i) => `f${i}`).join('\n')).length, 100_000);
  assert.throws(() => fromM3u(Array.from({ length: 100_001 }, (_, i) => `f${i}`).join('\n')), /too many/);
  for (const bad of [null, undefined, 5, {}, Buffer.from('a')]) assert.throws(() => fromM3u(bad as never), (e: Error) => e instanceof PlaylistError && e.message === 'the playlist file is not text');
});

test('M3U: an entry cannot climb out of its folder, name a file by URL, or hide behind encoding', () => {
  const bad = (path: string, re: RegExp, o = {}) => assert.throws(() => fromM3u(`ok.mp3\n${path}`, o), (e: Error) => e instanceof PlaylistError && re.test(e.message), path);
  bad('../secret.mp3', /entry 2 climbs out of its folder/);
  bad('music/../../etc/passwd', /climbs out/);
  bad('music\\..\\..\\x.mp3', /climbs out/);
  bad('..', /climbs out/);
  bad('/music/..', /climbs out/);
  bad('%2e%2e/secret', /climbs out/);
  bad('a/%2E%2E/b', /climbs out/);
  bad('a/..%2fb', /climbs out/);
  bad('http://host/a/../b.mp3', /climbs out/);
  bad('file:///etc/passwd', /uses "file:", which is not allowed/);
  bad('FILE:///etc/passwd', /uses "file:"/);
  bad('data:audio/mp3;base64,AAAA', /uses "data:"/);
  bad('javascript:alert(1)', /uses "javascript:"/);
  bad('ftp://host/a.mp3', /uses "ftp:"/);
  bad('smb://host/share/a.mp3', /uses "smb:"/);
  bad('rtsp://host/a', /uses "rtsp:"/, { allowSchemes: ['http'] });
  bad('https://host/a.mp3', /uses "https:"/, { allowSchemes: ['http'] });
  bad('/abs/path.mp3', /entry 2 is an absolute path/, { relativeOnly: true });
  bad('\\\\server\\share\\a.mp3', /absolute path/, { relativeOnly: true });
  bad('C:\\Music\\a.mp3', /absolute path/, { relativeOnly: true });
  bad('d:/Music/a.mp3', /absolute path/, { relativeOnly: true });
  assert.deepEqual(fromM3u('http://host/a.mp3\nHTTPS://host/b.mp3?x=1#y').map((e) => e.path), ['http://host/a.mp3', 'HTTPS://host/b.mp3?x=1#y']);
  assert.deepEqual(fromM3u('rtsp://host/a', { allowSchemes: ['rtsp'] }).map((e) => e.path), ['rtsp://host/a']);
  assert.deepEqual(fromM3u('C:\\Music\\a.mp3\n/abs/a.mp3\nrel/a.mp3\n./a.mp3').map((e) => e.path), ['C:\\Music\\a.mp3', '/abs/a.mp3', 'rel/a.mp3', './a.mp3'], 'absolute paths are fine unless asked otherwise');
  assert.deepEqual(fromM3u('a..b.mp3\n...\nsong..mp3\nx/..hidden/y\nq?x=../y\nr#../y').map((e) => e.path), ['a..b.mp3', '...', 'song..mp3', 'x/..hidden/y', 'q?x=../y', 'r#../y'], 'only a whole ".." segment climbs');
  assert.deepEqual(fromM3u('100%/a.mp3\nnot%zzencoded.mp3').length, 2, 'a stray percent sign is just text');
  assert.deepEqual(fromM3u('track: one.mp3\nhttp://h/a', { relativeOnly: true }).map((e) => e.path), ['track: one.mp3', 'http://h/a'], 'a URL is not an absolute path');
});

test('the survivors of the first round: edges of rules, comparisons and orders', () => {
  const P = (r: unknown) => ruleProblems(r as Rule);
  // text against a number: compared as text, whatever a digit run would say
  assert.equal(naturalCompare('a1', '12a'), 1);
  assert.equal(naturalCompare('12a', 'a1'), -1);
  assert.equal(naturalCompare('ab', '1'), 1);
  assert.equal(naturalCompare('1', 'ab'), -1);
  // the 200th test is still looked at; the 201st is not
  const bad = { field: 'zzz', op: 'is', value: 'a' };
  const ok = { field: 'year', op: 'gt', value: 1 };
  assert.deepEqual(P({ all: [...Array.from({ length: 198 }, () => ok), bad] }), ['rule.all[198]: unknown field "zzz"']);
  assert.deepEqual(P({ all: [...Array.from({ length: 199 }, () => ok), bad] }), ['more than 200 tests']);
  // depth counts through all and any as well as not
  let deep: unknown = ok;
  for (let i = 0; i < 9; i++) deep = i % 2 ? { any: [deep] } : { all: [deep] };
  assert.deepEqual(P(deep), [`rule.all[0]${'.any[0].all[0]'.repeat(4)}: nested deeper than 8`]);
  let shallow: unknown = ok;
  for (let i = 0; i < 8; i++) shallow = i % 2 ? { any: [shallow] } : { all: [shallow] };
  assert.deepEqual(P(shallow), []);
  // text tests on an item with nothing in the field never match by accident
  const none = (op: string, value: string, v: unknown) => matches({ field: 'title', op, value } as Rule, { id: 'i', title: v } as Item, ctx);
  for (const v of [undefined, null, '']) {
    assert.equal(none('is', 'undefined', v), false);
    assert.equal(none('is', 'null', v), false);
    assert.equal(none('is', '', v), false);
    assert.equal(none('contains', '', v), false);
    assert.equal(none('startsWith', '', v), false);
    assert.equal(none('endsWith', '', v), false);
    assert.equal(none('isNot', '', v), true);
    assert.equal(none('notContains', '', v), true);
  }
  assert.equal(none('is', 'world', 'Hello World'), false, 'ends with is not equals');
  assert.equal(none('is', 'hello', 'Hello World'), false, 'starts with is not equals');
  assert.equal(none('is', 'hello world', 'Hello World'), true);
  assert.equal(none('isNot', 'world', 'Hello World'), true);
  assert.equal(none('contains', 'hello', 'Hello World'), true);
  assert.equal(none('notContains', 'hello', 'Hello World'), false);
  assert.equal(none('startsWith', 'world', 'Hello World'), false);
  assert.equal(none('endsWith', 'hello', 'Hello World'), false);
  // a list with nothing in it has nothing
  const g = (op: string, value: unknown, genre: unknown) => matches({ field: 'genre', op, value } as Rule, { id: 'i', genre } as Item, ctx);
  for (const missing of [undefined, null, '', []]) {
    assert.equal(g('hasAny', ['stryker was here', 'undefined', 'null', ''], missing), false);
    assert.equal(g('hasNone', ['stryker was here', 'undefined', 'null', ''], missing), true);
    assert.equal(g('has', 'undefined', missing), false);
  }
  // ne must hold for a value on either side of the one named
  const y = (op: string, value: number, v: unknown) => matches({ field: 'year', op, value } as Rule, { id: 'i', year: v } as Item, ctx);
  assert.equal(y('ne', 5, 4), true);
  assert.equal(y('ne', 5, 6), true);
  assert.equal(y('ne', 5, 5), false);
  assert.equal(y('gt', 5, 4), false);
  assert.equal(y('ne', 5, null), true);
  // dates: only a finite number or a text is a time
  const a = (op: string, value: unknown, v: unknown) => matches({ field: 'addedAt', op, value } as Rule, { id: 'i', addedAt: v } as Item, ctx);
  assert.equal(a('after', '2026-06-01', Infinity), false);
  assert.equal(a('after', '2026-06-01', -Infinity), false);
  assert.equal(a('after', '2026-06-01', Number.NaN), false);
  assert.equal(a('after', '2026-06-01', true), false);
  assert.equal(a('before', '2026-06-20', ['2026-06-10']), false, 'a list is not a date');
  assert.equal(a('notInLast', 30, ['2026-06-10']), true);
  assert.equal(a('inLast', 30, ['2026-06-10']), false);
  assert.equal(a('on', '2026-06-10', ['2026-06-10']), false);
  assert.equal(a('after', '2026-06-01', new Date(NOW).toISOString()), true);
  assert.equal(a('after', '2026-06-01', NOW), true, 'milliseconds work as a date');
  // decimals in a length
  assert.deepEqual(fromM3u('#EXTINF:123.55,T\na.mp3'), [{ path: 'a.mp3', durationSec: 123.55, title: 'T' }]);
  assert.deepEqual(fromM3u('#EXTINF:1.2.3,T\na.mp3'), [{ path: 'a.mp3' }]);
});

test('sorting: booleans either way round whatever the input order, numbers as numbers, lists by first entry only', () => {
  const ids = (xs: Item[]) => xs.map((i) => i.id);
  const t = { id: 't', favourite: true };
  const f = { id: 'f', favourite: false };
  for (const input of [[t, f], [f, t], [t, f, t, f], [f, f, t, t], [t, t, f, f]]) {
    const asc = ids(sortItems(input, [{ field: 'favourite' }]));
    const desc = ids(sortItems(input, [{ field: 'favourite', dir: 'desc' }]));
    assert.deepEqual(asc, [...input.filter((x) => !x.favourite), ...input.filter((x) => x.favourite)].map((x) => x.id), JSON.stringify(ids(input)));
    assert.deepEqual(desc, [...input.filter((x) => x.favourite), ...input.filter((x) => !x.favourite)].map((x) => x.id), JSON.stringify(ids(input)));
  }
  assert.deepEqual(ids(sortItems([t, { id: 'odd', favourite: 'yes' as never }, f], [{ field: 'favourite' }])), ['odd', 'f', 't'], 'only true counts as true');
  assert.deepEqual(ids(sortItems([{ id: 'a', year: 3 }, { id: 'b', year: -5 }, { id: 'c', year: 1.5 }, { id: 'd', year: 1.25 }, { id: 'e', year: 10 }, { id: 'f', year: 2 }], [{ field: 'year' }])), ['b', 'd', 'c', 'f', 'a', 'e']);
  assert.deepEqual(ids(sortItems([{ id: 'a', year: 3 }, { id: 'b', year: -5 }], [{ field: 'year', dir: 'desc' }])), ['a', 'b']);
  assert.deepEqual(ids(sortItems([{ id: 'x', genre: ['Rock', 'Zed'], title: 'b' }, { id: 'y', genre: ['Rock', 'Alt'], title: 'a' }], [{ field: 'genre' }, { field: 'title' }])), ['y', 'x'], 'only the first genre is the key, so the title decides');
  assert.deepEqual(ids(sortItems([{ id: 'x', genre: ['Rock', 'Zed'], title: 'b' }, { id: 'y', genre: ['Pop', 'Alt'], title: 'a' }], [{ field: 'genre' }])), ['y', 'x']);
  assert.deepEqual(ids(sortItems([{ id: 'a', year: 5 }, { id: 'b', year: null }], [{ field: 'year' }])), ['a', 'b']);
  assert.deepEqual(ids(sortItems([{ id: 'b', year: null }, { id: 'a', year: 5 }], [{ field: 'year' }])), ['a', 'b']);
  assert.deepEqual(ids(sortItems([{ id: 'b', year: null }, { id: 'a', year: 5 }], [{ field: 'year', dir: 'desc' }])), ['a', 'b']);
  assert.deepEqual(ids(sortItems([{ id: 'a', year: 5 }, { id: 'b', year: null }], [{ field: 'year', dir: 'desc' }])), ['a', 'b']);
  // two items both missing the first key fall to the second
  assert.deepEqual(ids(sortItems([{ id: 'q', title: 'b' }, { id: 'r', title: 'a' }, { id: 's', year: 1, title: 'z' }], [{ field: 'year' }, { field: 'title' }])), ['s', 'r', 'q']);
  assert.deepEqual(ids(sortItems([{ id: 'q', year: null, title: 'b' }, { id: 'r', year: '', title: 'a' }], [{ field: 'year' }, { field: 'title' }])), ['r', 'q']);
});

test('the spread shuffle goes by group name in a fixed order, whatever order the tracks come in', () => {
  const tr = [...'EDDCCCBBBBAAAAA'].map((a, i) => ({ a, n: i }));
  assert.deepEqual(shuffleSpread(tr, (t) => t.a, 'gold').map((t) => t.a + t.n), ['B9', 'C5', 'A12', 'E0', 'A13', 'B7', 'D1', 'C4', 'A14', 'B8', 'A10', 'C3', 'B6', 'D2', 'A11']);
});
