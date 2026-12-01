import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Unsafe, drift, envSecrets, inventory, load, redacted, type Setting } from './index.ts';

const DECL: Setting[] = [
  { name: 'PUBLIC_URL', kind: 'url', description: 'the address people use', required: true, usedBy: ['links', 'email'] },
  { name: 'WORKERS', kind: 'number', description: 'background workers', default: '2' },
  { name: 'DEBUG', kind: 'boolean', description: 'verbose errors', default: 'false', unsafeInProduction: (v) => (/^(true|1|yes|on)$/i.test(v) ? 'must be off in production' : null) },
  { name: 'SESSION_TTL', kind: 'duration', description: 'how long a session lasts', default: '12h' },
  { name: 'ADMINS', kind: 'list', description: 'admin emails', default: '' },
  { name: 'PAYMENTS_KEY', kind: 'text', description: 'payments API key', secret: true, required: true, rotateDays: 90, unsafeInProduction: (v) => (v.startsWith('sk_test_') ? 'is a test key' : null) },
];

test('settings are read and typed, secrets come from the secret source, and defaults apply', async () => {
  const v = await load(DECL, { PUBLIC_URL: 'https://files.example.org', WORKERS: '4' }, envSecrets({ PAYMENTS_KEY: 'sk_live_x' }), { production: true });
  assert.deepEqual(v, { PUBLIC_URL: 'https://files.example.org', WORKERS: 4, DEBUG: false, SESSION_TTL: 43_200_000, PAYMENTS_KEY: 'sk_live_x' });
  assert.equal(redacted(DECL, v)['PAYMENTS_KEY'], '[secret]');
});

test('the service refuses to start, listing every problem at once, and never echoes a secret', async () => {
  await assert.rejects(
    load(DECL, { PUBLIC_URL: 'ftp://x', WORKERS: 'many', DEBUG: 'yes', SESSION_TTL: 'soon' }, envSecrets({ PAYMENTS_KEY: 'sk_test_abc' }), { production: true }),
    (e: Unsafe) => {
      assert.equal(e.problems.length, 5);
      assert.ok(e.problems.some((p) => p.includes('DEBUG must be off in production')));
      assert.ok(e.problems.some((p) => p.includes('PAYMENTS_KEY is a test key')));
      assert.ok(!e.message.includes('sk_test_abc'));
      return true;
    },
  );
  await assert.rejects(load(DECL, {}, envSecrets({}), { production: false }), /PUBLIC_URL is required/);
});

test('the inventory names everything and each secret’s rotation, never a value', async () => {
  const v = await load(DECL, { PUBLIC_URL: 'https://a.org' }, envSecrets({ PAYMENTS_KEY: 'sk_live_x' }), { production: false });
  const inv = inventory(DECL, v, { PAYMENTS_KEY: '2026-07-01' }, new Date('2026-11-26'));
  const key = inv.find((x) => x.name === 'PAYMENTS_KEY')!;
  assert.equal(key.rotationDue, '2026-09-29');
  assert.equal(key.overdue, true);
  assert.ok(!JSON.stringify(inv).includes('sk_live_x'));
  assert.deepEqual(inv.find((x) => x.name === 'PUBLIC_URL')!.usedBy, ['links', 'email']);
});

test('drift lists every setting whose live value differs from what was signed', () => {
  assert.deepEqual(drift({ WORKERS: 2, DEBUG: false }, { WORKERS: 2, DEBUG: true, EXTRA: 'x' }), [
    { name: 'DEBUG', declared: false, live: true },
    { name: 'EXTRA', declared: undefined, live: 'x' },
  ]);
});

test('a variable set to nothing gets its default, as one left out does', async () => {
  const v = await load(DECL, { PUBLIC_URL: 'https://a.org', WORKERS: '', SESSION_TTL: '' }, envSecrets({ PAYMENTS_KEY: 'sk_live_x' }), { production: false });
  assert.equal(v['WORKERS'], 2);
  assert.equal(v['SESSION_TTL'], 43_200_000);
});

test('a duration too large to be a number of milliseconds is refused, not read as Infinity', async () => {
  const decl: Setting[] = [{ name: 'T', kind: 'duration', description: 't' }];
  await assert.rejects(load(decl, { T: `${'9'.repeat(400)}d` }, envSecrets({}), { production: false }), /T must be a duration/);
});

test('an unreadable rotation date marks the secret overdue instead of breaking the inventory', () => {
  const inv = inventory(DECL, {}, { PAYMENTS_KEY: 'last spring' }, new Date('2026-11-26'));
  const key = inv.find((x) => x.name === 'PAYMENTS_KEY')!;
  assert.equal(key.overdue, true);
  assert.equal(key.lastRotated, 'last spring');
});

const one = (s: Partial<Omit<Setting, 'name'>> & Pick<Setting, 'kind'>, raw: string, name = 'X') => load([{ name, description: 'd', ...s }], { [name]: raw }, envSecrets({ [name]: raw }), { production: false });
const problemsOf = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return (e as Unsafe).problems;
  }
  return [];
};

test('durations must be the whole value: a number and a unit, nothing around them', async () => {
  assert.equal((await one({ kind: 'duration' }, ' 5 m '))['X'], 300_000);
  assert.equal((await one({ kind: 'duration' }, '250ms'))['X'], 250);
  for (const [raw, ms] of [['2s', 2000], ['3m', 180_000], ['1h', 3_600_000], ['1d', 86_400_000]] as const) assert.equal((await one({ kind: 'duration' }, raw))['X'], ms);
  for (const bad of ['x5m', '5mx', '5 x m', '5m 6m', '-5m']) assert.deepEqual(await problemsOf(one({ kind: 'duration' }, bad)), ['X must be a duration like 30s, 5m or 2h'], bad);
});

test('numbers: blank and whitespace are not zero', async () => {
  assert.equal((await one({ kind: 'number' }, ' 7 '))['X'], 7);
  assert.deepEqual(await one({ kind: 'number' }, '   '), {}, 'blank is unset, never zero');
  assert.deepEqual(await problemsOf(one({ kind: 'number' }, 'Infinity')), ['X must be a number, not "Infinity"']);
});

test('booleans accept only whole recognised words, and say so otherwise', async () => {
  for (const t of ['true', 'TRUE', '1', 'yes', 'On']) assert.equal((await one({ kind: 'boolean' }, t))['X'], true, t);
  for (const f of ['false', 'False', '0', 'no', 'OFF']) assert.equal((await one({ kind: 'boolean' }, f))['X'], false, f);
  for (const bad of ['nottrue', 'trueish', 'xfalse', 'falsey', 'maybe', '10', '2']) assert.deepEqual(await problemsOf(one({ kind: 'boolean' }, bad)), ['X must be true or false'], bad);
});

test('urls: http and https only, whole scheme, and a clear message for what is not an address', async () => {
  assert.equal((await one({ kind: 'url' }, 'http://a.org'))['X'], 'http://a.org');
  assert.equal((await one({ kind: 'url' }, 'https://a.org'))['X'], 'https://a.org');
  assert.deepEqual(await problemsOf(one({ kind: 'url' }, 'not a url')), ['X must be an address, like https://example.org']);
  for (const bad of ['xhttps://a.org', 'javascript:alert(1)', 'ftp://a.org']) assert.deepEqual(await problemsOf(one({ kind: 'url' }, bad)), ['X must be an http or https address'], bad);
});

test('lists are split on commas, trimmed, and drop empty entries', async () => {
  assert.deepEqual((await one({ kind: 'list' }, ' a , b,,c ,'))['X'], ['a', 'b', 'c']);
  assert.deepEqual((await one({ kind: 'list' }, ' ; , '))['X'], [';']);
});

test('a setting declared twice, or a secret that is malformed, is reported without its value', async () => {
  const d: Setting = { name: 'X', kind: 'text', description: 'd' };
  assert.ok((await problemsOf(load([d, d], { X: 'a' }, envSecrets({}), { production: false }))).includes('X is declared twice'));
  const secretNum: Setting = { name: 'S', kind: 'number', description: 'd', secret: true };
  assert.deepEqual(await problemsOf(load([secretNum], {}, envSecrets({ S: 'hunter2' }), { production: false })), ['S is not in the expected form']);
  const e = await load([d], {}, envSecrets({}), { production: false });
  assert.deepEqual(e, {});
});

test('the error lists problems one per line', async () => {
  const d: Setting[] = [{ name: 'A', kind: 'number', description: 'd' }, { name: 'B', kind: 'number', description: 'd' }];
  await assert.rejects(load(d, { A: 'x', B: 'y' }, envSecrets({}), { production: false }), (e: Error) => e.message === 'the service will not start:\n- A must be a number, not "x"\n- B must be a number, not "y"');
});

test('only secrets are redacted', () => {
  assert.deepEqual(redacted(DECL, { WORKERS: 2, PAYMENTS_KEY: 'k' }), { WORKERS: 2, PAYMENTS_KEY: '[secret]' });
});

test('inventory: secrets with and without rotation, due dates, and never-rotated secrets', () => {
  const now = new Date('2026-11-26');
  const decl: Setting[] = [
    { name: 'PLAIN', kind: 'text', description: 'd', rotateDays: 5 },
    { name: 'NOROT', kind: 'text', description: 'd', secret: true },
    { name: 'S', kind: 'text', description: 'd', secret: true, rotateDays: 10 },
  ];
  const [plain, norot, s] = inventory(decl, { PLAIN: 'x' }, { PLAIN: '2020-01-01' }, now);
  assert.deepEqual(plain, { name: 'PLAIN', kind: 'text', secret: false, set: true, usedBy: [] });
  assert.deepEqual(norot, { name: 'NOROT', kind: 'text', secret: true, set: false, usedBy: [] });
  assert.deepEqual(s, { name: 'S', kind: 'text', secret: true, set: false, usedBy: [], overdue: true }, 'never rotated is overdue');
  assert.equal(inventory(decl, {}, { S: '2026-11-16' }, now)[2]!.overdue, false, 'due today is not yet overdue');
  assert.equal(inventory(decl, {}, { S: '2026-11-15' }, now)[2]!.overdue, true);
  assert.equal(inventory(decl, {}, { S: '2026-11-20' }, now)[2]!.overdue, false);
  assert.deepEqual(inventory(decl, {}, { S: 'junk' }, now)[2], { name: 'S', kind: 'text', secret: true, set: false, usedBy: [], lastRotated: 'junk', overdue: true });
});

test('drift is sorted by name', () => {
  assert.deepEqual(drift({ B: 1, A: 1 }, { B: 2, A: 2 }).map((d) => d.name), ['A', 'B']);
});

test('names that exist on every object cannot be read from the environment or smuggled into the result', async () => {
  const decl: Setting[] = [{ name: 'constructor', kind: 'text', description: 'd' }, { name: 'toString', kind: 'text', description: 'd', required: true }, { name: '__proto__', kind: 'list', description: 'd', default: 'a' }];
  const problems = await problemsOf(load(decl, {}, envSecrets({}), { production: false }));
  assert.deepEqual(problems, ['toString is required: d']);
  const v = await load(decl.slice(2), {}, envSecrets({}), { production: false });
  assert.equal(Object.getPrototypeOf(v), Object.prototype);
  assert.deepEqual(Object.keys(v), ['__proto__']);
  assert.deepEqual(drift({}, JSON.parse('{"__proto__":1}')).map((d) => d.name), ['__proto__']);
  assert.deepEqual(drift({}, {}), []);
  assert.deepEqual(await load([{ name: 'S', kind: 'text', description: 'd', secret: true }], {}, envSecrets({}), { production: false }), {});
  assert.equal(await envSecrets({}).get('hasOwnProperty'), undefined);
});

test('an unsafe-value message that quotes a secret does not reach the error', async () => {
  const decl: Setting[] = [{ name: 'K', kind: 'text', description: 'd', secret: true, unsafeInProduction: (v) => `looks like a test key (${v})` }];
  const problems = await problemsOf(load(decl, {}, envSecrets({ K: 'sk_zzz_value' }), { production: true }));
  assert.equal(problems.length, 1);
  assert.ok(!problems[0]!.includes('sk_zzz_value'));
  assert.equal(problems[0], 'K is not safe for production', 'it still names the setting and says why');
});

test('a required setting that is only spaces is missing', async () => {
  assert.deepEqual(await problemsOf(one({ kind: 'text', required: true, description: 'must be there' }, '   ')), ['X is required: must be there']);
});

test('a check every value must meet, in every environment, after its kind is read', async () => {
  const calls: string[] = [];
  const decl: Setting[] = [
    { name: 'MODE', kind: 'text', description: 'd', default: 'fast', check: (v) => (calls.push(v), ['fast', 'safe'].includes(v) ? null : `must be fast or safe, not "${v}"`) },
    { name: 'HOPS', kind: 'number', description: 'd', default: '1', check: (v) => (Number.isInteger(Number(v)) && Number(v) >= 0 ? null : 'must be a whole number, 0 or more'), unsafeInProduction: () => 'is never safe' },
  ];
  assert.deepEqual(await load(decl, { MODE: 'safe' }, envSecrets({}), { production: false }), { MODE: 'safe', HOPS: 1 });
  await assert.rejects(load(decl, { MODE: 'slow', HOPS: '-1' }, envSecrets({}), { production: false }), (e: Unsafe) => {
    assert.deepEqual(e.problems, ['MODE must be fast or safe, not "slow"', 'HOPS must be a whole number, 0 or more']);
    return true;
  });
  await assert.rejects(load(decl, { HOPS: '1.5' }, envSecrets({}), { production: true }), (e: Unsafe) => {
    assert.deepEqual(e.problems, ['HOPS must be a whole number, 0 or more'], 'a value that fails its check is not also judged for production');
    return true;
  });
  calls.length = 0;
  await assert.rejects(load(decl, { MODE: 'safe', HOPS: 'one' }, envSecrets({}), { production: false }), (e: Unsafe) => {
    assert.deepEqual(e.problems, ['HOPS must be a number, not "one"'], 'the kind is read first');
    return true;
  });
  assert.deepEqual(calls, ['safe']);
});

test('a check message that quotes a secret does not reach the error', async () => {
  const decl: Setting[] = [
    { name: 'K', kind: 'text', description: 'd', secret: true, check: (v) => `is too short (${v})` },
    { name: 'L', kind: 'text', description: 'd', secret: true, check: () => 'is too short' },
  ];
  await assert.rejects(load(decl, {}, envSecrets({ K: 'abc', L: 'xyz' }), { production: false }), (e: Unsafe) => {
    assert.deepEqual(e.problems, ['K is not in the expected form', 'L is too short']);
    return true;
  });
});
