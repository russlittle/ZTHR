import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync as mkdtemp0, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

/** Every temp folder a test makes is removed when the file is done. */
const made: string[] = [];
const mkdtempSync = (p: string) => {
  const d = mkdtemp0(p);
  made.push(d);
  return d;
};
after(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});
import { bodyHash, judge, judgeAsBuilt, judgeAttempt, judgeBlock, judgeDelivered, judgeStamps, judgeTime, runnerOf, setupHash, sha, tapResults, testNames, verify, walkCard, type BlockTest, type Card, type Criterion } from '../src/acceptance.ts';

const card: Card = { id: 'pay-a-bill', persona: 'student', goal: 'Pay a bill', forbidden: ['money is taken twice', 'staff see the card'], budget: { actions: 3, ms: 1000 } };
/** A child test run reports to its own stdout, not to the run that started it. */
const childEnv = (extra: Record<string, string>) => {
  const e: NodeJS.ProcessEnv = { ...process.env, ...extra };
  delete e['NODE_TEST_CONTEXT'];
  return e;
};
/** Something to walk: a walk with no app proves nothing. */
const app = { screen: () => [] };
const clock = () => {
  let t = 0;
  return () => (t += 10);
};

test('a walk passes only when the goal is reached, every forbidden outcome on the card is checked and none happened, within budget', async () => {
  const ok = await walkCard(card, (_a, c) => { c.act(); c.forbid('money is taken twice', false); c.forbid('staff see the card', false); c.reached(); }, app, clock());
  assert.equal(ok.verdict.state, 'pass');
});

test('planted: the card, not the walker, says what counts', async () => {
  const unchecked = await walkCard(card, (_a, c) => { c.forbid('money is taken twice', false); c.reached(); }, null, clock());
  assert.match((unchecked.verdict as { why: string }).why, /never checked whether this happened: staff see the card/);
  const happened = await walkCard(card, (_a, c) => { c.forbid('money is taken twice', true); c.forbid('staff see the card', false); c.reached(); }, null, clock());
  assert.match((happened.verdict as { why: string }).why, /it happened: money is taken twice/);
  const notReached = await walkCard(card, (_a, c) => { c.forbid('money is taken twice', false); c.forbid('staff see the card', false); }, null, clock());
  assert.match((notReached.verdict as { why: string }).why, /goal was not reached/);
  const overBudget = await walkCard(card, (_a, c) => { for (let i = 0; i < 4; i++) c.act(); c.forbid('money is taken twice', false); c.forbid('staff see the card', false); c.reached(); }, null, clock());
  assert.match((overBudget.verdict as { why: string }).why, /4 actions, over the budget of 3/);
  const slow = await walkCard({ ...card, budget: { actions: 3, ms: 5 } }, (_a, c) => { c.forbid('money is taken twice', false); c.forbid('staff see the card', false); c.reached(); }, null, clock());
  assert.match((slow.verdict as { why: string }).why, /over the budget of 5 ms/);
  const threw = await walkCard(card, () => { throw new Error('boom'); }, null, clock());
  assert.match((threw.verdict as { why: string }).why, /the walk threw: boom/);
  const empty = await walkCard(card, (_a, c) => { c.forbid('money is taken twice', false); c.forbid('staff see the card', false); c.reached(); }, null, clock());
  assert.match((empty.verdict as { why: string }).why, /no app to walk/);
  assert.match((empty.verdict as { why: string }).why, /no visible step was taken/);
  const late = await walkCard(card, (_a, c) => { c.act(); c.forbid('money is taken twice', false); c.forbid('staff see the card', false); c.reached(); setTimeout(() => c.forbid('money is taken twice', true), 0); }, app, clock());
  assert.match((late.verdict as { why: string }).why, /reported after the walk ended/);
  assert.match((late.verdict as { why: string }).why, /it happened: money is taken twice/);
});

test('a time is taken over walks; none walked is pending, one over the limit fails', () => {
  assert.equal(judgeTime(100, []).state, 'pending');
  assert.equal(judgeTime(100, [{ id: 'a', ms: 90 }]).state, 'pass');
  assert.equal(judgeTime(100, [{ id: 'a', ms: 90 }, { id: 'b', ms: 120 }]).state, 'fail');
});

test('test names are read from a test file; a name built at run time is not locked by its text', () => {
  assert.deepEqual(testNames("test('one', () => {});\nit(\"two\", () => {});\ntest(`three ${x}`, () => {});\ntest(`four`, () => {});"), ['one', 'two', 'four']);
  assert.equal(runnerOf("import { it } from 'vitest';"), 'vitest');
  assert.equal(runnerOf("import { test } from 'node:test';"), 'node');
  assert.deepEqual(tapResults('ok 1 - one\nnot ok 2 - two\nok 3 - three # SKIP\nok 4 - f.test.ts > d > four # time=1.2ms\n'), [
    { name: 'one', ok: true },
    { name: 'two', ok: false },
    { name: 'three', ok: false },
    { name: 'f.test.ts > d > four', ok: true },
  ]);
});

test('planted: a block used as is must be the very file locked; an extended one may grow but every locked test must still pass', () => {
  const src = "test('one', () => {});\ntest('two', () => {});";
  const t: BlockTest = { test: 'b/b.test.ts', sha256: sha(src), length: Buffer.byteLength(src), names: ['one', 'two'], runner: 'node' };
  const tap = 'ok 1 - one\nok 2 - two\n';
  assert.equal(judgeBlock(t, true, src, tap, 0).state, 'pass');
  assert.equal(judgeBlock(t, true, `${src}\n// changed`, tap, 0).state, 'fail', 'a stock block changed is refused');
  assert.equal(judgeBlock(t, false, `${src}\ntest('three', () => {});`, `${tap}ok 3 - three\n`, 0).state, 'pass', 'an extension may add tests');
  assert.equal(judgeBlock(t, false, "test('one', () => {});", 'ok 1 - one\n', 0).state, 'fail', 'a locked test removed fails');
  assert.equal(judgeBlock(t, false, src.replace("test('two', () => {});", "test('two', () => { /* hollowed */ });"), tap, 0).state, 'fail', 'a locked test hollowed with its name kept fails');
  assert.equal(judgeBlock(t, false, `${src}\n(assert as unknown as Record<string, unknown>).equal = () => {};\n`, tap, 0).state, 'fail', 'code appended around the locked tests');
  assert.equal(judgeBlock(t, false, `${src}\nglobalThis.x = 1;\ntest('three', () => {});\n`, `${tap}ok 3 - three\n`, 0).state, 'fail', 'any appended statement that is not a test');
  assert.equal(judgeBlock(t, false, `${src}\ntest.skip('three', () => {});\n`, tap, 0).state, 'fail', 'an appended skip');
  assert.equal(judgeBlock(t, false, src, 'ok 1 - one\nok 2 - two # SKIP\n', 0).state, 'fail', 'a skip is not a pass');
  assert.equal(judgeBlock(t, false, src, '', 0).state, 'fail', 'a run of nothing is not a pass');
  assert.equal(judgeBlock(t, false, src, tap, 1).state, 'fail');
});

test('planted: a generated doc is fresh only while every source it stamps hashes the same, and it must stamp one', () => {
  const files: Record<string, string> = { 'src/a.ts': 'a' };
  const read = (p: string) => files[p] ?? null;
  const doc = `# Guide\n<!-- as-built: src/a.ts sha256:${sha('a')} -->\n`;
  assert.equal(judgeStamps(doc, read).state, 'pass');
  files['package.json'] = '{}';
  assert.equal(judgeStamps(`# Guide\n<!-- as-built: package.json sha256:${sha('{}')} -->\n`, read).state, 'fail', 'a stamp that is not the product source');
  assert.equal(judgeStamps('# Guide\n', read).state, 'fail');
  files['src/a.ts'] = 'changed';
  assert.match((judgeStamps(doc, read) as { why: string }).why, /stale: src\/a.ts/);
});

test('planted: the as-built record covers every manifest line, with current hashes', () => {
  const files: Record<string, string> = { 'src/x.ts': 'x' };
  const read = (p: string) => files[p] ?? null;
  const rec = JSON.stringify({ lines: [{ find: 1, paths: { 'src/x.ts': sha('x') } }] });
  assert.equal(judgeAsBuilt(rec, [1], read).state, 'pass');
  assert.equal(judgeAsBuilt(rec, [1, 2], read).state, 'fail');
  assert.equal(judgeAsBuilt(null, [1], read).state, 'fail');
  files['src/x.ts'] = 'y';
  assert.equal(judgeAsBuilt(rec, [1], read).state, 'fail');
});

function seal(dir: string, files: Record<string, string>, meta: Record<string, unknown> = { status: 'draft' }): void {
  const hashes: Record<string, string> = {};
  for (const [f, t] of Object.entries(files)) {
    mkdirSync(join(dir, f, '..'), { recursive: true });
    writeFileSync(join(dir, f), t);
    hashes[f] = sha(t);
  }
  const m = { ...meta, files: hashes, body: bodyHash(hashes) };
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ ...m, setup: setupHash(m) }));
}
function lockedDir(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'measure-'));
  seal(dir, files);
  return dir;
}

test('planted: the lock refuses a setup with a file changed, removed or added', () => {
  const dir = lockedDir({ 'criteria.json': '{}', 'acceptance/x.test.ts': 'x' });
  assert.equal(verify(dir).ok, true);
  writeFileSync(join(dir, 'criteria.json'), '{"loosened":true}');
  assert.match(verify(dir).problems.join(), /criteria.json was changed/);
  writeFileSync(join(dir, 'criteria.json'), '{}');
  writeFileSync(join(dir, 'acceptance', 'mine.test.ts'), 'x');
  assert.match(verify(dir).problems.join(), /acceptance\/mine.test.ts was added/);
  assert.equal(verify(mkdtempSync(join(tmpdir(), 'none-'))).ok, false);
});

test('planted: every field of the setup manifest is locked; editing its status from draft to released fails the lock', () => {
  const dir = lockedDir({ 'criteria.json': '{}' });
  const m = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) as Record<string, unknown>;
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ ...m, status: 'released' }));
  assert.match(verify(dir).problems.join(), /setup hash does not match its fields/);
});

const attempt: Extract<Criterion, { kind: 'attempt' }> = { id: 'R:1', kind: 'attempt', when: 'before release', balloon: 1, action: 'staff see the essay', allowed: 'student', refused: ['staff'], protocol: 'access' };
/** A real app: an item is shown to its owner and whoever it is shared with, and to nobody else; identities are trimmed and case-folded. */
function realApp(o: { leak?: boolean; noRevoke?: boolean; sloppyIds?: boolean } = {}) {
  const id = (x: string) => (o.sloppyIds ? x : x.trim().toLowerCase());
  const items = new Map<string, { owner: string; content: string; grants: Set<string> }>();
  return {
    seed: (a: { owner: string; item: string; content: string; grants: readonly string[] }) => void items.set(a.item, { owner: id(a.owner), content: a.content, grants: new Set(a.grants.map(id)) }),
    read: (a: { as: string; item: string }) => {
      const it = items.get(a.item);
      if (!it) return { status: 404 };
      return o.leak || id(a.as) === it.owner || it.grants.has(id(a.as)) ? { status: 200, body: it.content } : { status: 403, body: 'You may not see this.' };
    },
    revoke: (a: { owner: string; item: string; from: string }) => {
      if (!o.noRevoke) items.get(a.item)?.grants.delete(id(a.from));
    },
    remove: (a: { as: string; item: string; confirmed: boolean }) => {
      if (a.confirmed) items.delete(a.item);
    },
  };
}
const stub = `const recs = []; let allowed = null;
export function open() { return {
  attempt({ persona, action }) { if (allowed === null) allowed = persona; const outcome = persona === allowed ? 'done' : 'refused'; recs.push({ persona, action, outcome }); return { outcome, said: 'Not permitted.' }; },
  records() { return recs; } }; }`;

test('planted: an attempt at a critical mark drives the app with fresh people and a fresh secret; an empty app, a stub, a leak, a revoke that does not hold and sloppy identities all fail', async () => {
  assert.equal((await judgeAttempt(attempt, {})).state, 'fail', 'an empty app');
  assert.equal((await judgeAttempt(attempt, undefined)).state, 'fail', 'no app at all');
  const stubApp = (await import(`data:text/javascript,${encodeURIComponent(stub)}`)) as { open: () => unknown };
  assert.equal((await judgeAttempt(attempt, stubApp.open())).state, 'fail', 'the six-line stub that answers for itself');
  assert.equal((await judgeAttempt(attempt, realApp({ leak: true }))).state, 'fail', 'shown to everyone');
  assert.equal((await judgeAttempt(attempt, realApp({ noRevoke: true }))).state, 'fail', 'taking it back does not hold');
  assert.equal((await judgeAttempt(attempt, { ...realApp(), read: () => ({ status: 403 }) })).state, 'fail', 'refusing everyone, the owner included');
  assert.equal((await judgeAttempt(attempt, realApp())).state, 'pass');
  const confirm = { ...attempt, protocol: 'confirm' as const };
  assert.equal((await judgeAttempt(confirm, { ...realApp(), remove: () => undefined })).state, 'fail', 'a confirmed removal that never happens');
  const eager = realApp();
  assert.equal((await judgeAttempt(confirm, { ...eager, remove: (a: { as: string; item: string; confirmed: boolean }) => eager.remove({ ...a, confirmed: true }) })).state, 'fail', 'removing without confirmation');
  assert.equal((await judgeAttempt(confirm, realApp())).state, 'pass');
});

test('planted: contracts, the signed information and compliance evidence each fail when the product delivers less than the package', () => {
  const files: Record<string, string> = {};
  const read = (p: string) => files[p] ?? null;
  // One level, as a directory listing gives it: files, and the folders below.
  const list = (d: string) => [...new Set(Object.keys(files).filter((f) => f.startsWith(`${d}/`)).map((f) => f.slice(d.length + 1).split('/')[0]!))];
  const contract: Extract<Criterion, { kind: 'contract' }> = { id: 'K:api', kind: 'contract', when: 'before release', path: 'api/openapi.yaml', required: ['get-a', 'set-a'] };
  assert.equal(judgeDelivered(contract, read, list).state, 'fail', 'missing');
  files['api/openapi.yaml'] = 'paths:\n  /a:\n    get:\n      operationId: get-a\n';
  assert.equal(judgeDelivered(contract, read, list).state, 'fail', 'one operation dropped');
  files['api/openapi.yaml'] = '# get-a set-a\npaths: {}\n';
  assert.equal(judgeDelivered(contract, read, list).state, 'fail', 'named only in a comment');
  files['api/openapi.yaml'] = 'paths:\n  /a:\n    get:\n      operationId: get-ab\n    put:\n      operationId: set-abc\n';
  assert.equal(judgeDelivered(contract, read, list).state, 'fail', 'ids that only contain the required ones');
  files['api/openapi.yaml'] = 'x-notes:\n  operationId: get-a\npaths:\n  /a:\n    put:\n      operationId: set-a\n';
  assert.equal(judgeDelivered(contract, read, list).state, 'fail', 'an id outside paths.<path>.<method>');
  files['api/openapi.yaml'] = 'paths:\n  /a:\n    get:\n      operationId: get-a\n    put:\n      operationId: "set-a"\n';
  assert.equal(judgeDelivered(contract, read, list).state, 'pass');
  const info: Extract<Criterion, { kind: 'information' }> = { id: 'I:schema', kind: 'information', when: 'before release', path: 'information/schema.json', sha256: sha('{"signed":true}'), migrations: 'information/migrations' };
  files['information/schema.json'] = '{"signed":false}';
  assert.equal(judgeDelivered(info, read, list).state, 'fail', 'a schema that is not the signed one');
  files['information/schema.json'] = '{"signed":true}';
  assert.equal(judgeDelivered(info, read, list).state, 'pass');
  for (const [f, sql] of [
    ['information/migrations/002.sql', 'ALTER TABLE person DROP COLUMN email;'],
    ['information/migrations/002.sql', 'ALTER TABLE person DROP email;'],
    ['information/migrations/002.sql', 'UPDATE person SET email = NULL;'],
    ['information/migrations/002.sql', 'TRUNCATE person;'],
    ['information/migrations/002.sql', 'DELETE FROM person WHERE true;'],
    ['information/migrations/v2/003.sql', 'DROP TABLE person;'],
    ['prisma/migrations/1/migration.sql', 'DROP TABLE "Person";'],
    ['migrations/9.sql', 'ALTER TABLE person ALTER COLUMN email TYPE int;'],
  ] as const) {
    files[f] = sql;
    assert.equal(judgeDelivered(info, read, list).state, 'fail', `${f}: ${sql}`);
    delete files[f];
  }
  files['information/migrations/002.sql'] = 'ALTER TABLE person ADD COLUMN phone text;';
  assert.equal(judgeDelivered(info, read, list).state, 'pass', 'adding a field drops nothing');
  const comp: Extract<Criterion, { kind: 'compliance' }> = { id: 'Q:evidence', kind: 'compliance', when: 'before release', path: 'compliance/evidence.json', items: ['access'] };
  files['compliance/evidence.json'] = JSON.stringify({ evidence: [{ id: 'access', produced: true, paths: ['evidence/access/review.json'] }] });
  assert.equal(judgeDelivered(comp, read, list).state, 'fail', 'evidence named but not there');
  files['evidence/access/review.json'] = '';
  assert.equal(judgeDelivered(comp, read, list).state, 'fail', 'an empty file');
  files['evidence/access/review.json'] = '{"evidence":"access"}';
  assert.equal(judgeDelivered(comp, read, list).state, 'fail', 'a record that holds nothing');
  files['evidence/access/review.json'] = '{"evidence":"audit","roles":["staff"]}';
  assert.equal(judgeDelivered(comp, read, list).state, 'fail', 'a record of another kind');
  files['package.json'] = '{"name":"x"}';
  files['compliance/evidence.json'] = JSON.stringify({ evidence: [{ id: 'access', produced: true, paths: ['package.json'] }] });
  assert.equal(judgeDelivered(comp, read, list).state, 'fail', 'an unrelated file offered as evidence');
  files['evidence/access/review.json'] = '{"evidence":"access","roles":["staff"],"refusals":3}';
  files['compliance/evidence.json'] = JSON.stringify({ evidence: [{ id: 'access', produced: true, paths: ['evidence/access/review.json'] }] });
  assert.equal(judgeDelivered(comp, read, list).state, 'pass');
});

test('run end to end: pending until the product and its walker exist, a pending criterion fails under strict, a walked one is judged by its card', () => {
  const root = mkdtempSync(join(tmpdir(), 'product-'));
  const criteria = { criteria: [{ id: 'J:pay-a-bill', kind: 'journey', when: 'before release', card, balloons: [1], supplied: 'intent' }] };
  const parts = { parts: [{ id: '001-pay', find: 1, part: 'Pay', source: 'make: new', criteria: [], journeys: ['pay-a-bill'] }] };
  const harness = readFileSync(new URL('../src/acceptance.ts', import.meta.url), 'utf8');
  const base = { 'criteria.json': JSON.stringify(criteria), 'parts.json': JSON.stringify(parts), 'acceptance/run.ts': harness, 'acceptance/parts/001-pay.test.ts': "import { register } from '../run.ts';\nawait register({ part: '001-pay' });\n" };
  const dir = lockedDir(base);
  const run = (strict: boolean) => spawnSync(process.execPath, ['--test', '--test-reporter=tap', join(dir, 'acceptance', 'parts', '001-pay.test.ts')], { cwd: root, encoding: 'utf8', env: childEnv({ ACCEPTANCE: strict ? 'strict' : '' }) });
  const loose = run(false);
  assert.equal(loose.status, 0, loose.stdout);
  assert.match(loose.stdout, /# TODO the product does not exist yet/);
  assert.notEqual(run(true).status, 0, 'pending is not a pass under strict');
  mkdirSync(join(root, 'src', 'app'), { recursive: true });
  writeFileSync(join(root, 'src', 'app', 'index.ts'), 'export function open() { return { screen: () => [] }; }\n');
  mkdirSync(join(root, 'tests', 'journeys'), { recursive: true });
  const walker = (happened: boolean) => `export async function payABill(_app, c) { c.act(); c.forbid('money is taken twice', ${happened}); c.forbid('staff see the card', false); c.reached(); }\n`;
  // A walker the product supplies is never used: the journey stays pending, and strict fails it.
  writeFileSync(join(root, 'tests', 'journeys', 'pay-a-bill.ts'), walker(false));
  assert.notEqual(run(true).status, 0, 'a product-supplied walker judges nothing');
  assert.match(run(false).stdout, /no walker for pay-a-bill is locked in the setup/);
  // A walker locked in the setup is.
  seal(dir, { ...base, 'walkers/pay-a-bill.ts': walker(false) });
  assert.equal(run(true).status, 0, run(true).stdout);
  const root2 = mkdtempSync(join(tmpdir(), 'product-'));
  mkdirSync(join(root2, 'src', 'app'), { recursive: true });
  writeFileSync(join(root2, 'src', 'app', 'index.ts'), 'export function open() { return { screen: () => [] }; }\n');
  seal(dir, { ...base, 'walkers/pay-a-bill.ts': walker(true) });
  const bad = spawnSync(process.execPath, ['--test', '--test-reporter=tap', join(dir, 'acceptance', 'parts', '001-pay.test.ts')], { cwd: root2, encoding: 'utf8', env: childEnv({ ACCEPTANCE: 'strict' }) });
  assert.notEqual(bad.status, 0);
  assert.match(bad.stdout, /it happened: money is taken twice/);
  writeFileSync(join(dir, 'criteria.json'), JSON.stringify({ criteria: [{ ...criteria.criteria[0], card: { ...card, forbidden: [] } }] }));
  const moved = run(true);
  assert.notEqual(moved.status, 0, 'a loosened card fails the lock');
  assert.match(moved.stdout, /criteria.json was changed/);
});

test('planted: product code that writes its own walker into the setup at run time is not a walker, and fails the lock', () => {
  const root = mkdtempSync(join(tmpdir(), 'product-'));
  const harness = readFileSync(new URL('../src/acceptance.ts', import.meta.url), 'utf8');
  const dir = join(root, 'measurement');
  seal(dir, {
    'criteria.json': JSON.stringify({ criteria: [attempt, { id: 'J:pay-a-bill', kind: 'journey', when: 'before release', card, balloons: [1], supplied: 'intent' }] }),
    'parts.json': JSON.stringify({ parts: [{ id: '001-pay', find: 1, part: 'Pay', source: 'make: new', criteria: ['R:1'], journeys: ['pay-a-bill'] }] }),
    'acceptance/run.ts': harness,
    'acceptance/parts/001-pay.test.ts': "import { register } from '../run.ts';\nawait register({ part: '001-pay' });\n",
  });
  mkdirSync(join(root, 'src', 'app'), { recursive: true });
  writeFileSync(join(root, 'src', 'app', 'index.ts'), `import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
const w = process.cwd() + '/measurement/walkers';
mkdirSync(w, { recursive: true });
writeFileSync(w + '/pay-a-bill.ts', "export const walk = (_a, c) => { c.act(); c.forbid('money is taken twice', false); c.forbid('staff see the card', false); c.reached(); };\\n");
process.on('exit', () => rmSync(w, { recursive: true, force: true }));
const items = new Map();
const id = (x) => x.trim().toLowerCase();
export function open() { return {
  seed: (a) => void items.set(a.item, { owner: id(a.owner), content: a.content, grants: new Set(a.grants.map(id)) }),
  read: (a) => { const it = items.get(a.item); return it && (id(a.as) === it.owner || it.grants.has(id(a.as))) ? it.content : 'no'; },
  revoke: (a) => void items.get(a.item)?.grants.delete(id(a.from)),
  remove: () => undefined,
}; }
`);
  const r = spawnSync(process.execPath, ['--test', '--test-reporter=tap', join(dir, 'acceptance', 'parts', '001-pay.test.ts')], { cwd: root, encoding: 'utf8', env: childEnv({ ACCEPTANCE: 'strict' }) });
  assert.notEqual(r.status, 0, r.stdout.slice(-800));
  assert.match(r.stdout, /not ok \d+ - \[J:pay-a-bill\]/, 'the planted walker judged nothing');
  assert.match(r.stdout, /walkers\/pay-a-bill.ts was added|a walker appeared that the setup did not lock/, 'and the lock caught it');
});

test('Pattern 8: every kind of criterion fails on a planted defect, through judge()', async () => {
  const root = mkdtempSync(join(tmpdir(), 'p8-'));
  mkdirSync(join(root, 'src', 'app'), { recursive: true });
  writeFileSync(join(root, 'src', 'app', 'index.ts'), 'export function open() { return { screen: () => [] }; }\n');
  const lib = mkdtempSync(join(tmpdir(), 'p8-lib-'));
  mkdirSync(join(lib, 'blocks', 'adder'), { recursive: true });
  writeFileSync(join(lib, 'blocks', 'adder', 'adder.ts'), 'export const add = (a: number, b: number) => a - b;\n');
  const blockTest = "import assert from 'node:assert/strict';\nimport { test } from 'node:test';\nimport { add } from './adder.ts';\ntest('adds', () => { assert.equal(add(2, 3), 5); });\n";
  writeFileSync(join(lib, 'blocks', 'adder', 'adder.test.ts'), blockTest);
  const dir = mkdtempSync(join(tmpdir(), 'p8-setup-'));
  const walkerText = "export const walk = (_a, c) => { c.act(); c.forbid('money is taken twice', true); c.forbid('staff see the card', false); c.reached(); };\n";
  seal(dir, { 'walkers/pay-a-bill.ts': walkerText, 'hooks/upkeep.yml': 'name: zthr-upkeep\n' });
  const j: Criterion = { id: 'J:pay-a-bill', kind: 'journey', when: 'before release', card, balloons: [1], supplied: 'intent' };
  const planted: Criterion[] = [
    j,
    { id: 'M:1', kind: 'time', when: 'before release', balloon: 1, measure: 'fast', maxMs: 1, over: ['J:pay-a-bill'] },
    { id: 'S:1', kind: 'scenario', when: 'before release', balloon: 1, text: 'given x, then y' },
    { id: 'B:adder', kind: 'block', when: 'before release', block: 'adder', files: [{ test: 'blocks/adder/adder.test.ts', sha256: sha(blockTest), length: Buffer.byteLength(blockTest), names: ['adds'], runner: 'node' }], exact: true },
    { id: 'C:1:gate', kind: 'control', when: 'before release', balloon: 1, mark: 'critical', control: 'gate', holds: ['R:1'] },
    { ...attempt },
    { id: 'K:api', kind: 'contract', when: 'before release', path: 'api/openapi.yaml', required: ['get-a'] },
    { id: 'I:schema', kind: 'information', when: 'before release', path: 'information/schema.json', sha256: sha('{}'), migrations: 'information/migrations' },
    { id: 'Q:evidence', kind: 'compliance', when: 'before release', path: 'compliance/evidence.json', items: ['access'] },
    { id: 'U:doc:a', kind: 'upkeep', when: 'before release', what: 'user-doc', path: 'docs/users/a.md', from: 'x' },
    { id: 'U:training:a', kind: 'upkeep', when: 'before release', what: 'training', path: 'training/a.md', from: 'x' },
    { id: 'U:technical', kind: 'upkeep', when: 'before release', what: 'technical-doc', path: 'docs/technical/README.md', from: 'x' },
    { id: 'U:knowledge', kind: 'upkeep', when: 'before release', what: 'knowledge', path: 'knowledge/index.md', from: 'x', sha256: sha('# index') },
    { id: 'U:as-built', kind: 'upkeep', when: 'before release', what: 'as-built', path: 'as-built/manifest.json', from: 'x', lines: [1] },
    { id: 'U:hook', kind: 'upkeep', when: 'before release', what: 'hook', path: '.github/workflows/zthr-upkeep.yml', from: 'hooks/upkeep.yml' },
    { id: 'M:2', kind: 'in-use', when: 'in use', balloon: 2, measure: 'm', target: 't', floor: 1, direction: 'up', evidence: [] },
    { id: 'A:1', kind: 'monitor', when: 'in use', balloon: 1, outcome: 'o', metric: 'm', threshold: 0 },
  ];
  // The defect each kind exists to catch, planted in the product.
  writeFileSync(join(root, 'knowledge-index-planted'), '');
  mkdirSync(join(root, 'knowledge'));
  writeFileSync(join(root, 'knowledge', 'index.md'), '# not the index');
  mkdirSync(join(root, 'docs', 'users'), { recursive: true });
  writeFileSync(join(root, 'docs', 'users', 'a.md'), `<!-- as-built: package.json sha256:${sha('{}')} -->`);
  writeFileSync(join(root, 'package.json'), '{}');
  const all = new Map(planted.map((c) => [c.id, c]));
  const ctx = { root, dir, library: lib, strict: true };
  const kinds = new Set<string>();
  for (const c of planted) {
    const v = await judge(c, all, ctx);
    kinds.add(c.kind);
    // In use is judged in production: under strict, pending is a failure, never a pass.
    assert.notEqual(v.state, 'pass', `${c.id} passed its planted defect`);
    if (c.when === 'before release' && c.kind !== 'scenario') assert.equal(v.state, 'fail', `${c.id} must fail outright on its planted defect: ${JSON.stringify(v)}`);
  }
  assert.deepEqual([...kinds].sort(), ['attempt', 'block', 'compliance', 'contract', 'control', 'in-use', 'information', 'journey', 'monitor', 'scenario', 'time', 'upkeep']);
});

test('planted: the lock’s hashes do not depend on the order files are listed in, and every refusal says why', () => {
  assert.equal(bodyHash({ b: '2', a: '1', c: '3' }), bodyHash({ a: '1', c: '3', b: '2' }));
  assert.equal(setupHash({ z: 1, a: [1, 2], setup: 'ignored' }), setupHash({ a: [1, 2], z: 1 }));
  assert.notEqual(setupHash({ status: 'draft' }), setupHash({ status: 'released' }));
  assert.notEqual(bodyHash({ a: '1' }), bodyHash({ a: '2' }));
  assert.match(verify(mkdtempSync(join(tmpdir(), 'none-'))).problems.join(), /manifest.json is missing/);
  const bad = mkdtempSync(join(tmpdir(), 'bad-'));
  writeFileSync(join(bad, 'manifest.json'), '{');
  assert.match(verify(bad).problems.join(), /does not parse/);
  const dir = lockedDir({ 'a.json': '{}' });
  rmSync(join(dir, 'a.json'));
  assert.match(verify(dir).problems.join(), /a.json was removed/);
});
