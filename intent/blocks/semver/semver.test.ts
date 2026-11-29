import assert from 'node:assert/strict';
import { test } from 'node:test';
import { calver, compare, diff, eq, format, gt, inc, InvalidRange, InvalidVersion, isValid, lt, maxSatisfying, minSatisfying, parse, parseRange, rsort, satisfies, solve, sort, TooComplex, validRange } from './index.ts';

test('the SemVer 2.0.0 precedence example sorts exactly as the specification lists it', () => {
  const ordered = ['1.0.0-alpha', '1.0.0-alpha.1', '1.0.0-alpha.beta', '1.0.0-beta', '1.0.0-beta.2', '1.0.0-beta.11', '1.0.0-rc.1', '1.0.0'];
  assert.deepEqual(sort([...ordered].reverse()), ordered);
  assert.deepEqual(rsort(ordered), [...ordered].reverse());
  assert.equal(compare('1.0.0-beta.2', '1.0.0-beta.11'), -1, 'numeric identifiers compare as numbers');
  assert.equal(compare('2.1.1', '2.0.9'), 1);
  assert.equal(compare('1.9.0', '1.10.0'), -1, 'not as text');
});

test('build metadata is ignored in precedence but kept in the parse', () => {
  assert.equal(compare('1.0.0+20130313144700', '1.0.0+other'), 0);
  const v = parse('1.2.3-rc.1+build.5');
  assert.deepEqual(v, { major: 1, minor: 2, patch: 3, prerelease: ['rc', 1], build: ['build', '5'] });
  assert.equal(format(v), '1.2.3-rc.1+build.5');
});

test('strict parsing refuses what the specification refuses', () => {
  for (const bad of ['1.2', '1', '01.1.1', '1.01.1', '1.1.01', '1.1.1-01', '1.1.1-', '1.1.1+', 'v1.2.3', ' 1.2.3', '1.2.3.4', '1.2.3-a..b', '1.2.3-a_b', '', '9007199254740993.0.0'])
    assert.throws(() => parse(bad), InvalidVersion, bad);
  assert.equal(isValid('0.0.0'), true);
  assert.equal(isValid('1.0.0-0A.is.legal'), true);
  assert.equal(isValid('1.0.0-x-y-z.--'), true);
  assert.throws(() => parse('1.0.0-' + 'a'.repeat(300)), /longer than 256/);
});

test('inc and diff', () => {
  assert.equal(inc('1.2.3', 'patch'), '1.2.4');
  assert.equal(inc('1.2.3', 'minor'), '1.3.0');
  assert.equal(inc('1.2.3', 'major'), '2.0.0');
  assert.equal(inc('1.2.3-rc.1', 'patch'), '1.2.3', 'a prerelease patch bump releases it');
  assert.equal(inc('1.2.3', 'prerelease', 'beta'), '1.2.4-beta.0');
  assert.equal(inc('1.2.4-beta.0', 'prerelease'), '1.2.4-beta.1');
  assert.equal(inc('1.2.4-beta', 'prerelease'), '1.2.4-beta.0');
  assert.throws(() => inc('1.0.0', 'prerelease', 'a b'), InvalidVersion);
  assert.equal(diff('1.2.3', '2.0.0'), 'major');
  assert.equal(diff('1.2.3', '1.3.0'), 'minor');
  assert.equal(diff('1.2.3', '1.2.4'), 'patch');
  assert.equal(diff('1.2.3-a', '1.2.3-b'), 'prerelease');
  assert.equal(diff('1.2.3+a', '1.2.3+b'), null);
});

test('caret, tilde and x-ranges match the npm table', () => {
  const rows: [string, string[], string[]][] = [
    ['^1.2.3', ['1.2.3', '1.9.9'], ['1.2.2', '2.0.0']],
    ['^0.2.3', ['0.2.3', '0.2.9'], ['0.3.0', '0.2.2']],
    ['^0.0.3', ['0.0.3'], ['0.0.4', '0.0.2']],
    ['^1.2.x', ['1.2.0', '1.8.0'], ['2.0.0', '1.1.9']],
    ['^0.0.x', ['0.0.0', '0.0.9'], ['0.1.0']],
    ['^0.x', ['0.0.0', '0.9.9'], ['1.0.0']],
    ['~1.2.3', ['1.2.3', '1.2.99'], ['1.3.0', '1.2.2']],
    ['~1.2', ['1.2.0', '1.2.7'], ['1.3.0']],
    ['~1', ['1.0.0', '1.9.9'], ['2.0.0', '0.9.9']],
    ['1.2.x', ['1.2.0', '1.2.9'], ['1.3.0']],
    ['1.x', ['1.0.0', '1.99.0'], ['2.0.0']],
    ['*', ['0.0.0', '99.1.1'], []],
    ['', ['3.4.5'], []],
    ['1.2.3', ['1.2.3'], ['1.2.4']],
    ['=1.2.3', ['1.2.3'], ['1.2.4']],
  ];
  for (const [r, yes, no] of rows) {
    for (const v of yes) assert.equal(satisfies(v, r), true, `${v} in ${r}`);
    for (const v of no) assert.equal(satisfies(v, r), false, `${v} not in ${r}`);
  }
});

test('comparators, partial bounds, hyphen ranges and alternatives', () => {
  assert.equal(satisfies('1.3.0', '>1.2'), true);
  assert.equal(satisfies('1.2.9', '>1.2'), false, '>1.2 means >=1.3.0');
  assert.equal(satisfies('1.2.9', '<=1.2'), true);
  assert.equal(satisfies('1.3.0', '<=1.2'), false);
  assert.equal(satisfies('1.1.9', '<1.2'), true);
  assert.equal(satisfies('1.2.0', '<1.2'), false);
  assert.equal(satisfies('1.5.0', '>=1.2.3 <2'), true);
  assert.equal(satisfies('2.0.0', '>=1.2.3 <2'), false);
  assert.equal(satisfies('1.5.0', '>= 1.2.3 < 2'), true, 'spaces after an operator');
  assert.equal(satisfies('2.3.4', '1.2.3 - 2.3.4'), true);
  assert.equal(satisfies('2.3.5', '1.2.3 - 2.3.4'), false);
  assert.equal(satisfies('2.9.9', '1.2.3 - 2.3'), false);
  assert.equal(satisfies('2.3.9', '1.2.3 - 2.3'), true, 'partial upper bound covers its whole minor');
  assert.equal(satisfies('0.9.0', '1.0.0 || 0.9.x'), true);
  assert.equal(satisfies('1.5.0', '1.0.0 || 0.9.x'), false);
});

test('a prerelease only satisfies a range that names a prerelease of the same version', () => {
  assert.equal(satisfies('1.2.3-beta.2', '^1.2.3-beta.1'), true);
  assert.equal(satisfies('1.2.4-beta.2', '^1.2.3-beta.1'), false, 'other patch, other prerelease');
  assert.equal(satisfies('1.3.0-beta', '^1.2.3'), false);
  assert.equal(satisfies('2.0.0-alpha', '^1.2.3'), false, '<2.0.0-0 keeps 2.0.0 prereleases out');
  assert.equal(satisfies('1.3.0-beta', '^1.2.3', { includePrerelease: true }), true);
  assert.equal(satisfies('1.0.0-rc.1', '*'), false);
  assert.equal(maxSatisfying(['1.0.0', '1.5.0-rc.1', '1.4.0'], '^1.0.0'), '1.4.0');
});

test('maxSatisfying and minSatisfying pick by precedence, not text', () => {
  const all = ['1.2.0', '1.10.0', '1.9.0', '2.0.0', '0.9.0'];
  assert.equal(maxSatisfying(all, '^1.0.0'), '1.10.0');
  assert.equal(minSatisfying(all, '^1.0.0'), '1.2.0');
  assert.equal(maxSatisfying(all, '>=3'), null);
});

test('bad ranges are refused with the offending text', () => {
  for (const bad of ['>=', '1.2.3.4', '^a.b.c', '~', 'latest', '1.2.3 - ', '>>1', '1.2.3-', '99999999999999999999.0.0'])
    assert.throws(() => parseRange(bad), InvalidRange, bad);
  assert.equal(validRange('^1.2.3 || >=4'), true);
  assert.equal(validRange('not a range'), false);
  assert.throws(() => parseRange('1'.repeat(2000)), /too long/);
});

const universe = {
  app: [{ version: '1.0.0', dependencies: { web: '^2.0.0', db: '^1.0.0' } }],
  web: [
    { version: '2.1.0', dependencies: { util: '^3.0.0' } },
    { version: '2.0.0', dependencies: { util: '^2.0.0' } },
    { version: '1.0.0' },
  ],
  db: [{ version: '1.2.0', dependencies: { util: '^2.0.0' } }, { version: '1.1.0', dependencies: { util: '^2.0.0' } }],
  util: [{ version: '3.1.0' }, { version: '2.5.0' }, { version: '2.4.0' }, { version: '3.0.0-rc.1' }],
};

test('the solver backs up from the newest web to the one that agrees with db on util', () => {
  const r = solve(universe, { app: '*' });
  assert.deepEqual(r, { ok: true, chosen: { app: '1.0.0', db: '1.2.0', util: '2.5.0', web: '2.0.0' } });
});

test('the solver prefers the newest of everything when nothing clashes', () => {
  const r = solve(universe, { web: '^2', util: '^3' });
  assert.deepEqual(r, { ok: true, chosen: { util: '3.1.0', web: '2.1.0' } });
});

test('a conflict names the package and every requirement on it', () => {
  const r = solve(universe, { web: '^1.0.0', db: '^1', app: '^9' });
  assert.equal(r.ok, false);
  if (!r.ok) {
    assert.equal(r.package, 'app');
    assert.match(r.message, /no version of app satisfies \^9 \(from the application\)/);
  }
  const missing = solve(universe, { nothing: '*' });
  assert.equal(missing.ok === false && missing.message, 'nothing is not available');
  const clash = solve({ a: [{ version: '1.0.0', dependencies: { c: '^1' } }], b: [{ version: '1.0.0', dependencies: { c: '^2' } }], c: [{ version: '1.0.0' }, { version: '2.0.0' }] }, { a: '*', b: '*' });
  assert.equal(clash.ok, false);
  if (!clash.ok) {
    assert.equal(clash.package, 'c');
    assert.deepEqual(clash.requirements.map((q) => q.by).sort(), ['a@1.0.0', 'b@1.0.0']);
  }
});

test('the solver stops, with a plain error, rather than run forever', () => {
  const u: Record<string, { version: string; dependencies?: Record<string, string> }[]> = {};
  for (let i = 0; i < 12; i++) u[`p${i}`] = [{ version: '1.0.0', dependencies: { [`p${i + 1}`]: '^1' } }, { version: '1.1.0', dependencies: { [`p${i + 1}`]: '^1' } }];
  u.p12 = [{ version: '1.0.0' }];
  assert.throws(() => solve(u, { p0: '*' }, { maxSteps: 5 }), TooComplex);
});

test('calendar versions parse, validate and compare per segment', () => {
  const c = calver('YYYY.0M.MICRO');
  assert.deepEqual(c.parse('2026.11.3').parts.length, 3, 'MICRO has no padding rule');
  assert.throws(() => c.parse('2026.1.3'), /two digits/);
  assert.throws(() => c.parse('2026.13.0'), /not a month/);
  assert.throws(() => c.parse('26.11.3'), /four digits/);
  assert.throws(() => c.parse('2026.11'), /expected 3 parts/);
  assert.equal(c.compare('2026.11.10', '2026.11.9'), 1, 'micro compares as a number');
  assert.equal(c.compare('2025.12.9', '2026.01.0'), -1);
  assert.equal(c.forDate(new Date('2026-11-28T12:00:00Z'), 4), '2026.11.4');
  const d = calver('YY.MM.DD');
  assert.throws(() => d.parse('26.2.30'), /does not exist/);
  assert.equal(d.parse('24.2.29').parts[2], 29, 'leap day');
  assert.throws(() => calver('YYYY.QQ'), InvalidRange);
});

// ---------------------------------------------------------------- behaviour pinned down further

const show = (r: string) => parseRange(r).sets.map((s) => s.map((c) => `${c.op === '=' ? '=' : c.op}${format(c.version)}`).join(' ')).join(' || ');

test('errors carry their name, the input and the reason', () => {
  const v = new InvalidVersion('x', 'why');
  assert.deepEqual([v.name, v.input, v.message], ['InvalidVersion', 'x', '"x" is not a valid version: why']);
  const r = new InvalidRange('y', 'because');
  assert.deepEqual([r.name, r.input, r.message], ['InvalidRange', 'y', '"y" is not a valid range: because']);
  const t = new TooComplex(7);
  assert.deepEqual([t.name, t.message], ['TooComplex', 'the constraint search was stopped after 7 steps; narrow the ranges']);
  assert.throws(() => parse(5 as unknown as string), (e: Error) => e instanceof InvalidVersion && e.name === 'InvalidVersion' && e.message === '"5" is not a valid version: not text');
  assert.throws(() => parseRange(5 as unknown as string), (e: Error) => e instanceof InvalidRange && e.name === 'InvalidRange' && e.message === '"5" is not a valid range: not text');
  assert.throws(() => parse('1.2'), (e: Error) => e instanceof InvalidVersion && /expected MAJOR\.MINOR\.PATCH with optional -prerelease and \+build, no leading zeros/.test(e.message));
  assert.throws(() => parse('1.0.0-' + 'a'.repeat(300)), (e: InvalidVersion) => e.input === '1.0.0-aaaaaaaaaaaaaa...' && /longer than 256 characters/.test(e.message));
  assert.throws(() => parseRange('1'.repeat(2000)), (e: InvalidRange) => e.input === '11111111111111111111...' && /too long/.test(e.message));
});

test('length limits are inclusive', () => {
  assert.equal(parse('1.0.0-' + 'a'.repeat(250)).prerelease.length, 1);
  assert.equal(isValid('1.0.0-' + 'a'.repeat(251)), false);
  assert.equal(parseRange('*' + '||*'.repeat(341)).sets.length, 342);
  assert.throws(() => parseRange('*' + '||*'.repeat(341) + ' '.repeat(0) + '*'), /too long/);
  assert.throws(() => parseRange('*' + '||*'.repeat(341) + '|'), /too long/);
});

test('parse: parts, identifiers as numbers or text, and the largest safe numbers', () => {
  assert.deepEqual(parse('1.2.3'), { major: 1, minor: 2, patch: 3, prerelease: [], build: [] });
  assert.deepEqual(parse('0.0.0'), { major: 0, minor: 0, patch: 0, prerelease: [], build: [] });
  assert.deepEqual(parse('1.2.3+a.01').build, ['a', '01'], 'build identifiers may have leading zeros');
  assert.deepEqual(parse('1.0.0-12.a1.1a.abc12.1-1.0.-.0a-').prerelease, [12, 'a1', '1a', 'abc12', '1-1', 0, '-', '0a-']);
  assert.equal(parse('9007199254740991.0.0').major, 9007199254740991);
  assert.deepEqual(parse('1.0.0-9007199254740991').prerelease, [9007199254740991]);
  assert.throws(() => parse('9007199254740992.0.0'), /a number is too large/);
  assert.throws(() => parse('1.9007199254740992.0'), /a number is too large/);
  assert.throws(() => parse('1.0.9007199254740992'), /a number is too large/);
  assert.throws(() => parse('1.0.0-9007199254740992'), /a prerelease number is too large/);
  assert.throws(() => parse('1.0.0-a.9007199254740993'), /a prerelease number is too large/);
  for (const bad of ['1.2.3\n', '1.2.3-a.01', '1.2.3-a.', '1.2.3-.a', '1.2.3+a..b', '1.2.3+.a', '1.2.3+a_b', '1.2.3-+b', '١.٢.٣', '1.2.3-é'])
    assert.equal(isValid(bad), false, JSON.stringify(bad));
  assert.equal(isValid('x'), false);
  assert.equal(isValid('1.2.3'), true);
});

test('format: prerelease and build only when there are some', () => {
  const mkv = (prerelease: (string | number)[], build: string[]) => format({ major: 1, minor: 2, patch: 3, prerelease, build });
  assert.equal(mkv([], []), '1.2.3');
  assert.equal(mkv(['a', 0], []), '1.2.3-a.0');
  assert.equal(mkv([], ['b', '1']), '1.2.3+b.1');
  assert.equal(mkv(['a'], ['b']), '1.2.3-a+b');
});

test('precedence: each field, each kind of identifier, and equal means zero', () => {
  assert.equal(compare('1.2.0', '1.1.9'), 1);
  assert.equal(compare('1.1.9', '1.2.0'), -1);
  assert.equal(compare('1.1.2', '1.1.1'), 1);
  assert.equal(compare('1.1.1', '1.1.2'), -1);
  assert.equal(compare('2.0.0', '1.9.9'), 1);
  assert.equal(compare('1.9.9', '2.0.0'), -1);
  assert.equal(compare('1.0.0', '1.0.0'), 0);
  assert.equal(compare('1.0.0-a.b', '1.0.0-a.b'), 0);
  assert.equal(compare('1.0.0-1', '1.0.0-2'), -1);
  assert.equal(compare('1.0.0-2', '1.0.0-1'), 1);
  assert.equal(compare('1.0.0-2', '1.0.0-2'), 0);
  assert.equal(compare('1.0.0-a', '1.0.0-b'), -1);
  assert.equal(compare('1.0.0-b', '1.0.0-a'), 1);
  assert.equal(compare('1.0.0-a', '1.0.0-a'), 0);
  assert.equal(compare('1.0.0-1', '1.0.0-a'), -1);
  assert.equal(compare('1.0.0-a', '1.0.0-1'), 1);
  assert.equal(compare('1.0.0-a', '1.0.0-a.b'), -1);
  assert.equal(compare('1.0.0-a.b', '1.0.0-a'), 1);
  assert.equal(compare('1.0.0-alpha.1', '1.0.0-alpha.beta'), -1);
  assert.equal(compare('1.0.0-Z', '1.0.0-a'), -1, 'upper case sorts before lower case, as in ASCII');
  assert.equal(compare('1.0.0-a-b', '1.0.0-a'), 1);
  assert.equal(compare('1.0.0-rc.1', '1.0.0'), -1);
  assert.equal(compare('1.0.0', '1.0.0-rc.1'), 1);
  assert.equal(compare('1.0.0-9', '1.0.0-10'), -1);
  assert.equal(compare(parse('1.0.0'), parse('1.0.1')), -1);
  assert.equal(gt('2.0.0', '1.0.0'), true);
  assert.equal(gt('1.0.0', '1.0.0'), false);
  assert.equal(gt('1.0.0', '2.0.0'), false);
  assert.equal(lt('1.0.0', '2.0.0'), true);
  assert.equal(lt('1.0.0', '1.0.0'), false);
  assert.equal(lt('2.0.0', '1.0.0'), false);
  assert.equal(eq('1.0.0+a', '1.0.0+b'), true);
  assert.equal(eq('1.0.0', '1.0.1'), false);
  assert.equal(eq('1.0.0', '1.0.0-a'), false);
});

test('sort puts equal precedence in text order and leaves its input alone', () => {
  const input = ['1.0.0+b', '1.0.0+a', '0.9.0', '1.0.0+c'];
  assert.deepEqual(sort(input), ['0.9.0', '1.0.0+a', '1.0.0+b', '1.0.0+c']);
  assert.deepEqual(sort([...input].reverse()), ['0.9.0', '1.0.0+a', '1.0.0+b', '1.0.0+c']);
  assert.deepEqual(input, ['1.0.0+b', '1.0.0+a', '0.9.0', '1.0.0+c']);
  assert.deepEqual(rsort(input), ['1.0.0+c', '1.0.0+b', '1.0.0+a', '0.9.0']);
  assert.deepEqual(sort([]), []);
});

test('inc: the default label, numbers inside labels, bad labels', () => {
  assert.equal(inc('1.2.3', 'prerelease'), '1.2.4-rc.0');
  assert.equal(inc('1.0.0-a.1.b', 'prerelease'), '1.0.0-a.1.b.0');
  assert.equal(inc('1.0.0-a.1', 'prerelease', 'zzz'), '1.0.0-a.2', 'the label only matters when there is no prerelease yet');
  assert.equal(inc('1.2.3+build', 'patch'), '1.2.4');
  assert.equal(inc('1.2.3-rc.1', 'minor'), '1.3.0');
  assert.equal(inc(parse('1.2.3'), 'minor'), '1.3.0');
  assert.throws(() => inc('1.0.0', 'prerelease', 'a b'), (e: Error) => e instanceof InvalidVersion && /a prerelease label is letters, digits and hyphens/.test(e.message));
  assert.throws(() => inc('1.0.0', 'prerelease', ''), InvalidVersion);
  assert.equal(inc('1.0.0', 'prerelease', 'Beta-1'), '1.0.1-Beta-1.0');
  assert.equal(diff(parse('1.0.0'), parse('1.0.0-a')), 'prerelease');
});

test('ranges expand exactly as the npm documentation says', () => {
  const rows: [string, string][] = [
    ['^1.2.3', '>=1.2.3 <2.0.0-0'], ['^0.2.3', '>=0.2.3 <0.3.0-0'], ['^0.0.3', '>=0.0.3 <0.0.4-0'], ['^1.2.3-beta.2', '>=1.2.3-beta.2 <2.0.0-0'], ['^0.0.3-beta', '>=0.0.3-beta <0.0.4-0'],
    ['^1.2.x', '>=1.2.0 <2.0.0-0'], ['^0.0.x', '>=0.0.0 <0.1.0-0'], ['^0.0', '>=0.0.0 <0.1.0-0'], ['^1.x', '>=1.0.0 <2.0.0-0'], ['^0.x', '>=0.0.0 <1.0.0-0'], ['^0', '>=0.0.0 <1.0.0-0'], ['^1', '>=1.0.0 <2.0.0-0'],
    ['^0.1', '>=0.1.0 <0.2.0-0'], ['^*', '>=0.0.0'], ['^x', '>=0.0.0'], ['^v1.2.3', '>=1.2.3 <2.0.0-0'],
    ['~1.2.3', '>=1.2.3 <1.3.0-0'], ['~1.2', '>=1.2.0 <1.3.0-0'], ['~1', '>=1.0.0 <2.0.0-0'], ['~0.2.3', '>=0.2.3 <0.3.0-0'], ['~0.2', '>=0.2.0 <0.3.0-0'], ['~0', '>=0.0.0 <1.0.0-0'], ['~1.2.3-beta.2', '>=1.2.3-beta.2 <1.3.0-0'],
    ['~>1.2.3', '>=1.2.3 <1.3.0-0'], ['~>1', '>=1.0.0 <2.0.0-0'], ['~*', '>=0.0.0'], ['~x', '>=0.0.0'], ['~1.x', '>=1.0.0 <2.0.0-0'],
    ['1.2.x', '>=1.2.0 <1.3.0-0'], ['1.x', '>=1.0.0 <2.0.0-0'], ['1.x.x', '>=1.0.0 <2.0.0-0'], ['1.*.*', '>=1.0.0 <2.0.0-0'], ['1.2.*', '>=1.2.0 <1.3.0-0'], ['1.2', '>=1.2.0 <1.3.0-0'], ['1', '>=1.0.0 <2.0.0-0'], ['1.X', '>=1.0.0 <2.0.0-0'],
    ['*', '>=0.0.0'], ['', '>=0.0.0'], ['x', '>=0.0.0'], ['X', '>=0.0.0'], ['   ', '>=0.0.0'], ['=*', '>=0.0.0'], ['=1.2', '>=1.2.0 <1.3.0-0'], ['=1.x', '>=1.0.0 <2.0.0-0'],
    ['1.2.3', '=1.2.3'], ['=1.2.3', '=1.2.3'], ['v1.2.3', '=1.2.3'], ['V1.2.3', '=1.2.3'], ['=v1.2.3', '=1.2.3'], ['1.2.3-beta', '=1.2.3-beta'], ['1.2.3-1.a.22', '=1.2.3-1.a.22'], ['1.2.3+build.5', '=1.2.3'], ['1.2.3-beta.1+b', '=1.2.3-beta.1'],
    ['1.2.x-beta', '>=1.2.0 <1.3.0-0'], ['1.x.x-beta', '>=1.0.0 <2.0.0-0'], ['*.2.3', '>=0.0.0'], ['1.*.3', '>=1.0.0 <2.0.0-0'], ['0.0.0', '=0.0.0'], ['10.20.30', '=10.20.30'],
    ['>1.2.3', '>1.2.3'], ['>1.2', '>=1.3.0'], ['>1', '>=2.0.0'], ['>1.2.x', '>=1.3.0'], ['>1.x', '>=2.0.0'], ['>1.2.3-beta', '>1.2.3-beta'],
    ['>=1.2.3', '>=1.2.3'], ['>=1.2', '>=1.2.0'], ['>=1', '>=1.0.0'], ['>=1.2.x', '>=1.2.0'], ['>=1.2.3-beta', '>=1.2.3-beta'],
    ['<1.2.3', '<1.2.3'], ['<1.2', '<1.2.0-0'], ['<1', '<1.0.0-0'], ['<1.2.x', '<1.2.0-0'], ['<1.x', '<1.0.0-0'], ['<1.2.3-beta', '<1.2.3-beta'],
    ['<=1.2.3', '<=1.2.3'], ['<=1.2', '<1.3.0-0'], ['<=1', '<2.0.0-0'], ['<=1.2.x', '<1.3.0-0'], ['<=1.2.3-beta', '<=1.2.3-beta'],
    ['>*', '<0.0.0-0'], ['<*', '<0.0.0-0'], ['>=*', '>=0.0.0'], ['<=*', '>=0.0.0'], ['>x', '<0.0.0-0'], ['<=x', '>=0.0.0'],
    ['1.2.3 - 2.3.4', '>=1.2.3 <=2.3.4'], ['1.2 - 2.3.4', '>=1.2.0 <=2.3.4'], ['1.2.3 - 2.3', '>=1.2.3 <2.4.0-0'], ['1.2.3 - 2', '>=1.2.3 <3.0.0-0'], ['1.2.3  -  2.3.4', '>=1.2.3 <=2.3.4'], ['1.2.3 - *', '>=1.2.3'],
    ['* - 2', '>=0.0.0 <3.0.0-0'], ['1.x - 2.x', '>=1.0.0 <3.0.0-0'], ['1.2.3-beta - 2.3.4-rc', '>=1.2.3-beta <=2.3.4-rc'], ['v1.2.3 - v2.3.4', '>=1.2.3 <=2.3.4'],
    ['>=1.2.3 <2', '>=1.2.3 <2.0.0-0'], ['>=1.2.3  <2', '>=1.2.3 <2.0.0-0'], ['>=1.2.3\t<2', '>=1.2.3 <2.0.0-0'], ['  >=1.2.3 <2  ', '>=1.2.3 <2.0.0-0'], ['>= 1.2.3 < 2', '>=1.2.3 <2.0.0-0'], ['>=  1.2.3', '>=1.2.3'], ['<=\t1.2.3', '<=1.2.3'],
    ['^ 1.2.3', '>=1.2.3 <2.0.0-0'], ['~ 1.2', '>=1.2.0 <1.3.0-0'], ['~> 1.2', '>=1.2.0 <1.3.0-0'], ['~>  1.2', '>=1.2.0 <1.3.0-0'], ['= 1.2.3', '=1.2.3'], ['> 1.2', '>=1.3.0'], ['< 1.2', '<1.2.0-0'],
    ['1.2.3 || 2.x', '=1.2.3 || >=2.0.0 <3.0.0-0'], ['1.2.3||2.x', '=1.2.3 || >=2.0.0 <3.0.0-0'], ['1.2.3 ||', '=1.2.3 || >=0.0.0'], ['|| 1.2.3', '>=0.0.0 || =1.2.3'], ['^1 || ~2.3 || >=4 <5', '>=1.0.0 <2.0.0-0 || >=2.3.0 <2.4.0-0 || >=4.0.0 <5.0.0-0'],
    ['1.2.3 - 2.3.4 || >5', '>=1.2.3 <=2.3.4 || >=6.0.0'], ['>=1 <3 1.5', '>=1.0.0 <3.0.0-0 >=1.5.0 <1.6.0-0'],
  ];
  for (const [r, want] of rows) assert.equal(show(r), want, JSON.stringify(r));
  assert.deepEqual(parseRange('1.2.3-1.a.22').sets[0]![0]!.version.prerelease, [1, 'a', 22]);
  assert.deepEqual(parseRange('1.2.3-abc12.12x').sets[0]![0]!.version.prerelease, ['abc12', '12x']);
  assert.equal(parseRange('^1.2').raw, '^1.2');
});

test('what is not a range is refused, and says so', () => {
  const bad: [string, RegExp][] = [
    ['^a.b.c', /"a\.b\.c" is not a version or partial version/], ['1.2.3.4', /"1\.2\.3\.4" is not a version or partial version/], ['>>1', /">1" is not a version/], ['>', /">" is not a version/], ['>=1.2.3 <', /"<" is not a version/],
    ['1.2.3 -', /"-" is not a version/], ['1.2.3-01', /"01" is not a prerelease/], ['1.2.3-a..b', /"a\.\.b" is not a prerelease/], ['1.2.3-a_b', /is not a version or partial version/], ['01.2.3', /is not a version/], ['1.02.3', /is not a version/], ['1.2.03', /is not a version/],
    ['99999999999999999999.0.0', /99999999999999999999 is too large/], ['1.99999999999999999999', /99999999999999999999 is too large/], ['1.2.99999999999999999999', /99999999999999999999 is too large/], ['>=1.2.3 <2 foo', /"foo" is not a version/],
    ['1.2.3 - 2.3.4 - 3', /is not a version/], ['>=1 1.2.3 - 2.3.4', /is not a version/], ['1.2.3 - 2.3.4 foo', /is not a version/], ['1.2.3 -2.3.4', /is not a version/], ['1.2.3- 2.3.4', /is not a version/], ['~>', /is not a version/], ['1.2.3+', /is not a version/], ['1.2.3-', /is not a version/], ['==1.2.3', /is not a version/], ['1.x-2', /is not a version/], ['1.2-beta', /is not a version/], ['a', /is not a version/],
  ];
  for (const [r, why] of bad) assert.throws(() => parseRange(r), (e: Error) => e instanceof InvalidRange && why.test(e.message), r);
  assert.equal(validRange('>=1.2.3 <2'), true);
  assert.equal(validRange('nope'), false);
});

test('comparators decide at their edges', () => {
  const rows: [string, string, boolean][] = [
    ['1.2.3', '<1.2.3', false], ['1.2.2', '<1.2.3', true], ['1.2.3', '<=1.2.3', true], ['1.2.4', '<=1.2.3', false], ['1.2.2', '<=1.2.3', true],
    ['1.2.3', '>1.2.3', false], ['1.2.4', '>1.2.3', true], ['1.2.2', '>1.2.3', false], ['1.2.3', '>=1.2.3', true], ['1.2.2', '>=1.2.3', false], ['1.2.4', '>=1.2.3', true],
    ['1.2.3', '=1.2.3', true], ['1.2.4', '=1.2.3', false], ['1.2.2', '=1.2.3', false], ['1.2.3+build', '1.2.3', true],
  ];
  for (const [v, r, want] of rows) assert.equal(satisfies(v, r), want, `${v} in ${r}`);
  assert.equal(satisfies(parse('1.2.3'), parseRange('^1')), true);
  assert.equal(satisfies('1.2.3', parseRange('^2')), false);
});

test('a prerelease needs a comparator for a prerelease of its own major, minor and patch', () => {
  const rows: [string, string, boolean][] = [
    ['1.2.3-beta', '>=1.2.3-alpha', true], ['1.2.4-beta', '>=1.2.3-alpha', false], ['1.3.3-beta', '>=1.2.3-alpha <2', false], ['2.2.3-beta', '>=1.2.3-alpha <3', false],
    ['1.2.3-beta', '>=1.2.3-alpha || *', true], ['1.2.3-beta', '>=1.2.0 <1.3.0-0', false], ['1.2.3-beta', '<1.2.3', false],
    ['1.2.4-beta', '>1.2.3 <=1.2.4', false], ['1.2.4-beta', '>1.2.3 <1.2.4', false], ['1.2.3-rc.1', '1.2.3-rc.1', true], ['1.2.3-rc.2', '1.2.3-rc.1', false],
    ['1.2.3-rc.2', '^1.2.3-rc.1', true], ['1.2.3-rc.2', '<1.2.3-rc.3 >1.2.3-rc.1', true], ['1.2.3-rc.2', '<1.2.3-rc.3 || >5', true], ['1.2.3-rc.2', '>5 || <1.2.3-rc.3', true], ['1.2.3-rc.2', '<1.2.3-rc.3 >=1.2.3-rc.2 <9', true],
    ['1.0.0-0', '<1.0.0-1 >=0.0.0', true],
  ];
  for (const [v, r, want] of rows) assert.equal(satisfies(v, r), want, `${v} in ${r}`);
  assert.equal(satisfies('1.2.3-beta', '>=1.2.0 <1.3.0-0', { includePrerelease: true }), true);
  assert.equal(satisfies('1.3.0-alpha', '>=1.2.0 <1.3.0-0', { includePrerelease: true }), false);
  assert.equal(satisfies('2.0.0-alpha', '^1', { includePrerelease: true }), false);
});

test('maxSatisfying and minSatisfying: first of equals, any order', () => {
  assert.equal(maxSatisfying(['1.0.0+a', '1.0.0+b'], '1.x'), '1.0.0+a');
  assert.equal(minSatisfying(['1.0.0+a', '1.0.0+b'], '1.x'), '1.0.0+a');
  assert.equal(minSatisfying(['1.10.0', '1.9.0', '1.2.0', '2.0.0'], '^1'), '1.2.0');
  assert.equal(minSatisfying(['1.2.0', '1.9.0', '1.10.0'], '^1'), '1.2.0');
  assert.equal(maxSatisfying(['1.2.0', '1.9.0', '1.10.0'], '^1'), '1.10.0');
  assert.equal(maxSatisfying(['1.10.0', '1.9.0'], '^1'), '1.10.0');
  assert.equal(minSatisfying([], '*'), null);
  assert.equal(maxSatisfying(['1.0.0-rc.1'], '*'), null);
  assert.equal(maxSatisfying(['1.0.0-rc.1'], '*', { includePrerelease: true }), '1.0.0-rc.1');
  assert.equal(minSatisfying(['1.1.0-rc.1', '1.0.0-rc.1'], '*', { includePrerelease: true }), '1.0.0-rc.1');
  assert.equal(minSatisfying(['3.0.0'], '<3'), null);
});

test('solver: newest first whatever the order given, honest messages, no prereleases, sorted answer', () => {
  const up = solve({ a: [{ version: '1.0.0' }, { version: '2.0.0' }, { version: '1.5.0' }] }, { a: '*' });
  assert.deepEqual(up, { ok: true, chosen: { a: '2.0.0' } });
  const pre = solve({ a: [{ version: '2.0.0-rc.1' }] }, { a: '*' });
  assert.equal(pre.ok, false);
  assert.equal(!pre.ok && pre.message, 'no version of a satisfies * (from the application)');
  assert.deepEqual(solve({ a: [{ version: '1.0.0', dependencies: { b: '*' } }], b: [{ version: '1.0.0-rc.1' }] }, { a: '*' }).ok, false);
  const order = solve({ zeta: [{ version: '1.0.0' }], alpha: [{ version: '1.0.0' }], mid: [{ version: '1.0.0' }] }, { zeta: '*', alpha: '*', mid: '*' });
  assert.deepEqual(order.ok && Object.keys(order.chosen), ['alpha', 'mid', 'zeta']);
  assert.deepEqual(solve({}, {}), { ok: true, chosen: {} });
  const both = solve({ a: [{ version: '1.0.0', dependencies: { c: '^1' } }], b: [{ version: '1.0.0', dependencies: { c: '^2' } }], c: [{ version: '1.0.0' }, { version: '2.0.0' }] }, { a: '*', b: '*' });
  assert.equal(!both.ok && both.message, 'no version of c satisfies ^1 (from a@1.0.0) and ^2 (from b@1.0.0)');
  const late = solve({ c: [{ version: '2.0.0' }], a: [{ version: '1.0.0', dependencies: { c: '^1' } }] }, { c: '*', a: '*' });
  assert.equal(late.ok, false);
  if (!late.ok) {
    assert.equal(late.package, 'c');
    assert.equal(late.message, 'a@1.0.0 needs c ^1 but c@2.0.0 is already chosen');
    assert.deepEqual(late.requirements, [{ by: 'the application', range: '*' }, { by: 'a@1.0.0', range: '^1' }]);
  }
  const fallback = solve({ c: [{ version: '2.0.0' }, { version: '1.0.0' }], a: [{ version: '1.0.0', dependencies: { c: '^1' } }] }, { c: '*', a: '*' });
  assert.deepEqual(fallback, { ok: true, chosen: { a: '1.0.0', c: '1.0.0' } });
  const shared = solve({ a: [{ version: '1.0.0', dependencies: { c: '^1', d: '*' } }], d: [{ version: '1.0.0', dependencies: { c: '^1' } }], c: [{ version: '1.2.0' }] }, { a: '*' });
  assert.deepEqual(shared, { ok: true, chosen: { a: '1.0.0', c: '1.2.0', d: '1.0.0' } });
  assert.throws(() => solve({ a: [{ version: '1.0.0' }] }, { a: 'nope' }), InvalidRange);
});

test('the step limit is inclusive: a search of two steps runs with a limit of two', () => {
  const u = { a: [{ version: '1.0.0' }] };
  assert.deepEqual(solve(u, { a: '*' }, { maxSteps: 2 }), { ok: true, chosen: { a: '1.0.0' } });
  assert.throws(() => solve(u, { a: '*' }, { maxSteps: 1 }), (e: Error) => e instanceof TooComplex && /after 1 steps/.test(e.message));
});

test('calendar versions: every token, every limit, real dates only', () => {
  assert.doesNotThrow(() => calver('0Y.0M.0D.MAJOR.MINOR.MICRO'));
  assert.doesNotThrow(() => calver('YY.WW.MICRO'));
  assert.doesNotThrow(() => calver('YYYY.0W.MINOR'));
  assert.doesNotThrow(() => calver('YYYY.MM.DD'));
  assert.throws(() => calver('YYYY.QQ'), (e: Error) => e instanceof InvalidRange && /"QQ" is not a calendar token \(YYYY, YY, 0Y, MM, 0M, WW, 0W, DD, 0D, MAJOR, MINOR, MICRO\)/.test(e.message));
  assert.throws(() => calver('yyyy'), InvalidRange);
  const c = calver('YYYY.MM.DD.MICRO');
  assert.deepEqual(c.parse('2026.12.31.0').parts, [2026, 12, 31, 0]);
  assert.deepEqual(c.parse('2026.1.1.10').parts, [2026, 1, 1, 10]);
  assert.throws(() => c.parse('2026.0.1.0'), /0 is not a month/);
  assert.throws(() => c.parse('2026.13.1.0'), /13 is not a month/);
  assert.throws(() => c.parse('2026.1.0.0'), /0 is not a day/);
  assert.throws(() => c.parse('2026.1.32.0'), /32 is not a day/);
  assert.throws(() => c.parse('2026.1.1.01'), /MICRO has a leading zero/);
  assert.throws(() => c.parse('2026.1.1.x'), /MICRO must be digits/);
  assert.throws(() => c.parse('2026.1.1.1x'), /MICRO must be digits/);
  assert.throws(() => c.parse('2026.1.1.x1'), /MICRO must be digits/);
  assert.throws(() => c.parse('2026.1.1.'), /MICRO must be digits/);
  assert.throws(() => c.parse('2026.1.1.99999999999999999999'), /MICRO is too large/);
  assert.throws(() => c.parse('20260.1.1.0'), /YYYY is four digits/);
  assert.throws(() => c.parse('2026.1.1.0.0'), /expected 4 parts like YYYY\.MM\.DD\.MICRO/);
  assert.throws(() => c.parse('2026.1.31.0') && c.parse('2026.2.31.0'), /that date does not exist/);
  assert.throws(() => c.parse('2026.2.29.0'), /that date does not exist/);
  assert.doesNotThrow(() => c.parse('2024.2.29.0'));
  assert.throws(() => c.parse('1900.2.29.0'), /does not exist/);
  assert.doesNotThrow(() => c.parse('2000.2.29.0'));
  assert.throws(() => c.parse('2026.4.31.0'), /does not exist/);
  assert.doesNotThrow(() => c.parse('2026.4.30.0'));
  const two = calver('0Y.0M.0D');
  assert.deepEqual(two.parse('00.02.29').parts, [0, 2, 29], '2000 was a leap year');
  assert.throws(() => two.parse('26.02.30'), /does not exist/);
  assert.throws(() => two.parse('26.2.03'), /0M is two digits/);
  assert.throws(() => two.parse('26.02.3'), /0D is two digits/);
  assert.throws(() => two.parse('6.02.03'), /0Y is two digits/);
  assert.throws(() => two.parse('260.02.03'), /0Y is two digits/);
  const reversed = calver('MM.DD.YYYY');
  assert.throws(() => reversed.parse('2.30.2026'), /does not exist/);
  assert.deepEqual(reversed.parse('2.28.2026').parts, [2, 28, 2026]);
  const dmy = calver('DD.MM.YYYY');
  assert.throws(() => dmy.parse('30.2.2026'), /does not exist/);
  assert.deepEqual(dmy.parse('31.1.2026').parts, [31, 1, 2026]);
  const ym = calver('YYYY.MM.MICRO');
  assert.deepEqual(ym.parse('2026.2.40').parts, [2026, 2, 40], 'no day token, no date to check');
  const yd = calver('YYYY.DD.MICRO');
  assert.deepEqual(yd.parse('2026.31.40').parts, [2026, 31, 40]);
  const md = calver('MM.DD.MICRO');
  assert.deepEqual(md.parse('2.30.40').parts, [2, 30, 40], 'no year token, no date to check');
  const week = calver('YYYY.WW.MICRO');
  assert.deepEqual(week.parse('2026.0.1').parts, [2026, 0, 1]);
  assert.deepEqual(week.parse('2026.53.1').parts, [2026, 53, 1]);
  assert.throws(() => week.parse('2026.54.1'), /54 is not a week/);
  const zw = calver('YYYY.0W.MICRO');
  assert.deepEqual(zw.parse('2026.00.1').parts, [2026, 0, 1]);
  assert.throws(() => zw.parse('2026.54.1'), /54 is not a week/);
  assert.throws(() => zw.parse('2026.5.1'), /0W is two digits/);
  assert.equal(calver('MAJOR').parse('0').parts[0], 0);
  assert.throws(() => calver('MAJOR').parse('00'), /leading zero/);
  assert.deepEqual(calver('MINOR.MICRO').parse('10.20').parts, [10, 20]);
});

test('calendar versions compare per segment and print from a date', () => {
  const c = calver('YYYY.0M.MICRO');
  assert.equal(c.compare('2026.11.3', '2026.11.3'), 0);
  assert.equal(c.compare('2026.11.3', '2026.11.4'), -1);
  assert.equal(c.compare('2026.11.4', '2026.11.3'), 1);
  assert.equal(c.compare('2026.12.0', '2026.11.9'), 1);
  assert.equal(c.compare('2027.01.0', '2026.12.9'), 1);
  const all = calver('YYYY.YY.0Y.MM.0M.DD.0D.MAJOR.MINOR.MICRO');
  assert.equal(all.forDate(new Date('2026-03-05T12:00:00Z'), 7), '2026.26.26.3.03.5.05.7.7.7');
  assert.equal(all.forDate(new Date('2105-12-25T12:00:00Z')), '2105.105.05.12.12.25.25.0.0.0');
  assert.equal(calver('YY.MM.DD').forDate(new Date('2026-11-28T00:00:00Z')), '26.11.28');
  assert.equal(calver('0Y.0M.0D').forDate(new Date('2009-01-02T00:00:00Z')), '09.01.02');
  assert.throws(() => calver('YYYY.WW').forDate(new Date()), (e: Error) => e instanceof InvalidVersion && /week tokens cannot be filled from a date here/.test(e.message));
  assert.throws(() => calver('YYYY.0W').forDate(new Date()), InvalidVersion);
  const day = calver('YYYY.0M.0D');
  assert.deepEqual(day.parse(day.forDate(new Date('2026-01-09T00:00:00Z'))).parts, [2026, 1, 9]);
});

test('defect: a range cannot hold a number that is not exact, or a build with an empty identifier', () => {
  const MAX = '9007199254740991';
  assert.throws(() => parseRange('1.2.3-99999999999999999999'), (e: Error) => e instanceof InvalidRange && /is too large/.test(e.message));
  assert.throws(() => parseRange('1.2.3-a.9007199254740992'), InvalidRange);
  assert.deepEqual(parseRange(`1.2.3-${MAX}`).sets[0]![0]!.version.prerelease, [9007199254740991]);
  for (const bad of ['1.2.3+a..b', '1.2.3+.a', '1.2.3+a.', '1.2.3+', '1.2.3+a_b']) assert.equal(validRange(bad), false, bad);
  assert.equal(show('1.2.3+a.b-c.01'), '=1.2.3');
  assert.equal(show(`=${MAX}.0.0`), `=${MAX}.0.0`);
  assert.equal(show(`>=${MAX}.${MAX}.${MAX}`), `>=${MAX}.${MAX}.${MAX}`);
  assert.equal(show(`<=${MAX}.${MAX}.${MAX}`), `<=${MAX}.${MAX}.${MAX}`);
  for (const bad of [`^${MAX}`, `^0.${MAX}`, `^0.0.${MAX}`, `~${MAX}`, `~1.${MAX}`, `>${MAX}`, `>1.${MAX}`, `<=${MAX}`, `<=1.${MAX}`, `${MAX}`, `1.${MAX}`, `1 - ${MAX}`])
    assert.throws(() => parseRange(bad), (e: Error) => e instanceof InvalidRange && /too large to have a next version/.test(e.message), bad);
  assert.equal(show('^9007199254740990'), '>=9007199254740990.0.0 <9007199254740991.0.0-0');
});

test('defect: inc never writes a number that parse would refuse', () => {
  const MAX = '9007199254740991';
  assert.throws(() => inc(`${MAX}.0.0`, 'major'), (e: Error) => e instanceof InvalidVersion && /too large to increase/.test(e.message));
  assert.throws(() => inc(`1.${MAX}.0`, 'minor'), InvalidVersion);
  assert.throws(() => inc(`1.0.${MAX}`, 'patch'), InvalidVersion);
  assert.throws(() => inc(`1.0.${MAX}`, 'prerelease'), InvalidVersion);
  assert.throws(() => inc(`1.0.0-a.${MAX}`, 'prerelease'), InvalidVersion);
  assert.equal(inc(`1.0.${MAX}-rc.0`, 'patch'), `1.0.${MAX}`, 'releasing a prerelease needs no bump');
  assert.equal(inc('9007199254740990.0.0', 'major'), `${MAX}.0.0`);
  assert.equal(isValid(inc('1.0.0-a.9007199254740990', 'prerelease')), true);
});

test('more: a wildcard major hides what follows it; zero-padded days have limits too; many equal versions sort by text', () => {
  assert.equal(show('*.99999999999999999999'), '>=0.0.0');
  assert.equal(show('*.2.99999999999999999999'), '>=0.0.0');
  assert.equal(show('x.x.99999999999999999999'), '>=0.0.0');
  assert.equal(show('1.*.99999999999999999999'), '>=1.0.0 <2.0.0-0');
  const c = calver('YYYY.0M.0D');
  assert.deepEqual(c.parse('2026.01.31').parts, [2026, 1, 31]);
  assert.throws(() => c.parse('2026.01.00'), /0 is not a day/);
  assert.throws(() => c.parse('2026.01.32'), /32 is not a day/);
  assert.throws(() => c.parse('2026.00.01'), /0 is not a month/);
  assert.throws(() => c.parse('2026.13.01'), /13 is not a month/);
  const builds = Array.from({ length: 200 }, (_, i) => `1.0.0+${String((i * 73) % 200).padStart(3, '0')}`);
  const sorted = sort(builds);
  assert.deepEqual(sorted, [...builds].sort());
  assert.deepEqual(sort([...builds].reverse()), sorted);
  assert.deepEqual(rsort(builds), [...sorted].reverse());
  const mixed = Array.from({ length: 150 }, (_, i) => `${(i * 7) % 5}.0.0+${String((i * 31) % 150).padStart(3, '0')}`);
  assert.deepEqual(sort(mixed), [...mixed].sort());
});
