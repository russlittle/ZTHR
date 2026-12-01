/**
 * Locked intent (ZTHR Pattern 18; Intent Patterns 16, 17, 19). The planted tests replay what the factory's builder
 * did to the CPL intent, from this repository's own history (702c574d26 and the seven commits after it), and attack
 * the record that must catch it: an agent's revision with its trailers left out or forged, an agent's own key, a
 * retirement and deletion, a product nobody locked, an agent locking a product itself, a merge that brings a revision.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { anchor, check, citation, intentHash, LOG, pending, products, record, workspaceHash, type Action, type Product } from '../src/fixtures/intent-lock.ts';
import { parseLog } from '../src/fixtures/record.ts';
import { CPL_AGENT, HOLDER, OTHER_FAMILY, Repo, type Author, madeTemp } from './fixture-kit.ts';
import { testKey, type TestKey } from './governance-kit.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const CPL = 'intent/factory/walks/cpl';
const people = (k: TestKey) => `${JSON.stringify({ people: ['holder'], keys: { holder: [k.line] } }, null, 2)}\n`;

/** A product written by the CPL agent, locked when the log began, with its holder's key on file. */
async function lockedCpl(writer: Author = CPL_AGENT, more: Record<string, string> = {}) {
  const key = testKey();
  const r = new Repo();
  r.write({ ...more, [`${CPL}/intent.md`]: 'Students get credit for what they already know.\n', [`${CPL}/ws/sources/intent.md`]: 'Students get credit for what they already know.\n', [`${CPL}/ws/answers.json`]: '{}\n', 'control/people.json': people(key) });
  r.commit('Plant workflow, and the SUNY Empire CPL intent as a factory workspace', writer);
  const p = products(r.dir).find((x) => x.dir === CPL)!;
  await record(r.dir, p, 'lock', 'released to the factory', 'claude-agent');
  r.commit('Lock the CPL intent', HOLDER);
  return { r, p, key };
}

const DAY = 86_400_000;
const TOLERANCES: readonly Record<string, unknown>[] = [
  { balloon: 1, measure: 'a portfolio is decided', tolerance: 'within 1 day', range: { kind: 'time', maxMs: DAY }, confidence: 'firm' },
  { balloon: 2, measure: 'the student sees why', tolerance: 'exactly as stated', range: { kind: 'exact' }, confidence: 'firm' },
  { balloon: 3, measure: 'a reviewer signs', tolerance: 'exactly as stated', range: { kind: 'exact' }, confidence: 'firm' },
];
const BALLOONS = { a1: 1, b2: 2, b3: 3 };
const release = (n: number, tolerances: readonly Record<string, unknown>[], balloons: Record<string, number>) => ({
  [`${CPL}/ws/releases/rev-${n}/datum.json`]: `${JSON.stringify({ revision: n, end: 'credit for what students know', titleBlock: { language: 'English' } })}\n`,
  [`${CPL}/ws/releases/rev-${n}/tolerances.json`]: `${JSON.stringify(tolerances)}\n`,
  [`${CPL}/ws/releases/rev-${n}/balloons.json`]: `${JSON.stringify(balloons)}\n`,
});
const RELEASE_1 = release(1, TOLERANCES, BALLOONS);

/** An entry the holder signed, as the CLI records it. */
async function signed(r: Repo, p: Product, action: Action, reason: string, key: TestKey, by = 'holder') {
  const { text } = pending(r.dir, p, action, reason);
  return record(r.dir, p, action, reason, 'holder@example.invalid', { by, signature: key.sign(text, 'zthr-intent') });
}

const fails = async (dir: string, why: RegExp, base?: string) => {
  const v = await check(dir, base ? { base } : {});
  assert.notEqual(v.state, 'pass', `expected a failure matching ${why}; got pass`);
  assert.ok(v.problems.some((x) => why.test(x)), `no problem matched ${why}:\n${v.problems.join('\n')}`);
};

test('the repository’s own intents are locked, and their record holds', async () => {
  const v = await check(ROOT);
  assert.equal(v.state, 'pass', v.problems.join('\n'));
  assert.ok(products(ROOT).some((p) => p.dir === CPL), 'the CPL workspace is a locked product');
});

test('a revision the holder signed, appended with its reason in the same commit, holds', async () => {
  const { r, p, key } = await lockedCpl();
  r.write({ [`${CPL}/ws/answers.json`]: '{"one:problem":{"yes":true}}\n' });
  await signed(r, p, 'revise', 'the holder answered the first question', key);
  r.commit('The holder answers', HOLDER);
  const v = await check(r.dir);
  assert.equal(v.state, 'pass', v.problems.join('\n'));
});

test('planted: the real CPL revisions, 702c574d26 to ee318bd764, replayed from history onto a locked intent', async () => {
  const shas = ['702c574d26', '2928cfb216', '37693ee8f7', '97e4563434', 'da237505dc', '72d0e41ba1', '88f37a75cd', 'ee318bd764'];
  const g = (...a: string[]) => {
    const x = spawnSync('git', a, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    assert.equal(x.status, 0, `the history must hold what is replayed: git ${a.join(' ')}`);
    return x.stdout;
  };
  const filesAt = (rev: string) => {
    const paths = g('ls-tree', '-r', '--name-only', rev, '--', `${CPL}/intent.md`, `${CPL}/ws/sources`, `${CPL}/ws/answers.json`, `${CPL}/ws/journeys.json`, `${CPL}/ws/people.json`, `${CPL}/ws/options.json`).split('\n').filter(Boolean);
    return Object.fromEntries(paths.map((p) => [p, g('show', `${rev}:${p}`)]));
  };
  const key = testKey();
  const r = new Repo();
  r.write({ ...filesAt('da95940783'), 'control/people.json': people(key) });
  r.commit(g('log', '-1', '--format=%s', 'da95940783').trim(), CPL_AGENT);
  await record(r.dir, products(r.dir).find((x) => x.dir === CPL)!, 'lock', 'released to the factory', 'claude-agent');
  r.commit('Lock the CPL intent', HOLDER);
  for (const c of shas) {
    r.remove(CPL).write({ ...filesAt(c), 'control/people.json': people(key) });
    const [email = '', ...body] = g('log', '-1', '--format=%ae%n%B', c).split('\n');
    r.git('add', '-A');
    r.git('-c', `user.name=${email}`, '-c', `user.email=${email}`, 'commit', '-q', '--allow-empty', '-m', body.join('\n'));
  }
  const v = await check(r.dir);
  assert.notEqual(v.state, 'pass');
  for (const c of shas) {
    const subject = g('log', '-1', '--format=%s', c).trim().slice(0, 60);
    assert.ok(v.problems.some((x) => x.includes(subject) && /without appending its revision/.test(x)), `${c} "${subject}" was not refused:\n${v.problems.join('\n')}`);
    assert.ok(v.problems.some((x) => x.includes(subject) && /the same model \(Claude Opus 5\.5\)/.test(x)), `${c} was not refused as the intent's writer`);
  }
});

test('planted: the writing agent revises with an entry and a reason, its trailers left out or forged', async () => {
  for (const by of [{ email: CPL_AGENT.email! }, { ...OTHER_FAMILY, email: CPL_AGENT.email! }]) {
    const { r, p } = await lockedCpl();
    r.write({ [`${CPL}/ws/answers.json`]: '{"one:problem":{"yes":true},"end":{"yes":true}}\n' });
    await record(r.dir, p, 'revise', 'every rater reaches A', 'claude-agent');
    r.commit('the CPL intent reaches A on every rater', by);
    await fails(r.dir, /revise intent\/factory\/walks\/cpl, by claude-agent\): it carries no person’s signature/);
  }
});

test('planted: the writing agent revises under another model label and session (Claude Opus 5.6)', async () => {
  const { r, p } = await lockedCpl();
  r.write({ [`${CPL}/ws/answers.json`]: '{"x":2}\n' });
  await record(r.dir, p, 'revise', 'a newer model says so', 'claude-agent');
  r.commit('the newer model revises', { model: 'Claude Opus 5.6', session: 'https://claude.ai/code/session_other', email: CPL_AGENT.email! });
  await fails(r.dir, /it carries no person’s signature/);
});

test('planted: the log deleted, the intent edited, and the log re-added with every product relocked unsigned', async () => {
  const { r } = await lockedCpl();
  r.remove(LOG);
  r.commit('drop the record', CPL_AGENT);
  r.write({ [`${CPL}/intent.md`]: 'Students get credit, as the builder now says.\n' });
  for (const p of products(r.dir)) await record(r.dir, p, 'lock', 'locked afresh', 'claude-agent');
  r.git('add', '-A');
  r.git('-c', 'user.name=a', '-c', 'user.email=a@example.invalid', 'commit', '-q', '--date=2020-01-01T00:00:00Z', '-m', 'the record, again');
  await fails(r.dir, /rewrote the log|carries no person’s signature/);
});

test('planted: a revision signed with the agent’s own key, even one it added to the people file in the same change', async () => {
  const { r, p } = await lockedCpl();
  const base = r.git('rev-parse', 'HEAD').trim();
  const mine = testKey();
  r.write({ [`${CPL}/ws/answers.json`]: '{"x":1}\n', 'control/people.json': `${JSON.stringify({ people: ['holder', 'agent'], keys: { holder: [], agent: [mine.line] } })}\n` });
  await signed(r, p, 'revise', 'agreed with myself', mine, 'agent');
  r.commit('An answer', CPL_AGENT);
  await fails(r.dir, /agent is not a person with a key in control\/people\.json at the base/, base);
});

test('planted: an agent retires a locked product and deletes it', async () => {
  const { r, p } = await lockedCpl();
  await record(r.dir, p, 'retire', 'no longer needed', 'claude-agent');
  r.remove(CPL);
  r.commit('Drop the CPL workspace', CPL_AGENT);
  await fails(r.dir, /retire intent\/factory\/walks\/cpl, by claude-agent\): it carries no person’s signature/);
});

test('planted: a new product with journeys but no sources, never locked', async () => {
  const { r } = await lockedCpl();
  r.write({ 'intent/factory/walks/shop/intent.md': 'People borrow tools.\n', 'intent/factory/walks/shop/ws/journeys.json': '[]\n' });
  r.commit('A new product', CPL_AGENT);
  await fails(r.dir, /intent\/factory\/walks\/shop: its intent is not locked/);
});

test('planted: an agent locks a new product itself', async () => {
  const { r } = await lockedCpl();
  r.write({ 'intent/factory/walks/shop/intent.md': 'People borrow tools.\n' });
  await record(r.dir, products(r.dir).find((x) => x.dir === 'intent/factory/walks/shop')!, 'lock', 'locked by the builder', 'claude-agent');
  r.commit('A new product, locked', CPL_AGENT);
  await fails(r.dir, /lock intent\/factory\/walks\/shop, by claude-agent\): it carries no person’s signature/);
});

test('planted: a merge that brings the intent change, and an unsigned revision with it', async () => {
  const { r, p } = await lockedCpl();
  r.git('checkout', '-q', '-b', 'side');
  r.write({ [`${CPL}/ws/answers.json`]: '{"m":1}\n' });
  r.commit('side change', OTHER_FAMILY);
  r.git('checkout', '-q', 'main');
  r.write({ 'README.md': 'x\n' });
  r.commit('main moves', HOLDER);
  r.git('-c', 'user.name=x', '-c', 'user.email=x@example.invalid', 'merge', '-q', '--no-ff', '-m', 'merge side', 'side');
  await record(r.dir, p, 'revise', 'brought by the merge', 'claude-agent');
  r.git('add', '-A');
  r.git('-c', 'user.name=x', '-c', 'user.email=x@example.invalid', 'commit', '-q', '--amend', '--no-edit');
  await fails(r.dir, /side change" changed the locked intent of intent\/factory\/walks\/cpl without appending its revision/);
  await fails(r.dir, /brought by the merge|revise intent\/factory\/walks\/cpl, by claude-agent\): it carries no person’s signature/);
});

test('planted: a side history from before the log rewrites the intent, writes its own unsigned baseline, and is merged in', async () => {
  // Round 3, I1: side branch from the commit before the log began; it edits the CPL intent and relocks everything
  // unsigned; merged with the base as second parent. Judged against the base, commit by commit.
  const { r } = await lockedCpl();
  const base = r.git('rev-parse', 'HEAD').trim();
  const before = r.git('rev-parse', 'HEAD~1').trim();
  r.git('checkout', '-q', '-b', 'side', before);
  r.write({ [`${CPL}/ws/sources/intent.md`]: 'Students get credit when the evaluator alone decides.\n' });
  r.commit('reword the intent', CPL_AGENT);
  await record(r.dir, products(r.dir).find((x) => x.dir === CPL)!, 'lock', 'baseline', 'claude-agent');
  r.commit('a baseline of its own', CPL_AGENT);
  r.git('-c', 'user.name=x', '-c', 'user.email=x@example.invalid', 'merge', '-q', '--no-ff', '-s', 'ours', '-m', 'merge the base', base);
  const v = await check(r.dir, { base });
  assert.notEqual(v.state, 'pass', 'judged against the base, a forged baseline is not trusted');
  assert.ok(v.problems.some((x) => /reword the intent" changed the locked intent of intent\/factory\/walks\/cpl without appending its revision/.test(x)), v.problems.join('\n'));
  assert.ok(v.problems.some((x) => /not the base record with entries added at the end/.test(x)), v.problems.join('\n'));
  // And with no record at the base at all, nothing the change records is trusted: NOT RUN until genesis.
  const g = new Repo();
  g.write({ [`${CPL}/intent.md`]: 'x\n', [`${CPL}/ws/answers.json`]: '{}\n', 'control/people.json': people(testKey()) });
  const gb = g.commit('a product, no record', CPL_AGENT);
  await record(g.dir, products(g.dir).find((x) => x.dir === CPL)!, 'lock', 'baseline', 'claude-agent');
  g.commit('a baseline in the change', CPL_AGENT);
  const gv = await check(g.dir, { base: gb });
  assert.equal(gv.state, 'not run');
  assert.ok(gv.problems.some((x) => /holds no intent record.*genesis/.test(x)), gv.problems.join('\n'));
});

test('planted: holder content outside the named parts: the live answers, a released datum, the information schema, the revision block', async () => {
  for (const f of [`${CPL}/tuning-and-staff.json`, `${CPL}/ws/releases/rev-1/datum.json`, `${CPL}/schema.prisma`, `${CPL}/ws/history.jsonl`, `${CPL}/intake/overlay.json`]) {
    const r2 = new Repo();
    r2.write({ [`${CPL}/intent.md`]: 'x\n', [`${CPL}/ws/answers.json`]: '{}\n', [f]: '{"who confirms it":"the faculty committee"}\n', 'control/people.json': people(testKey()) });
    r2.commit('product', CPL_AGENT);
    await record(r2.dir, products(r2.dir).find((x) => x.dir === CPL)!, 'lock', 'released', 'claude-agent');
    r2.commit('lock', HOLDER);
    r2.write({ [f]: '{"who confirms it":"the evaluator alone"}\n' });
    r2.commit('the answer changes', CPL_AGENT);
    await fails(r2.dir, new RegExp(`changed the locked intent of ${CPL.replace(/\//g, '\\/')} without appending its revision`));
  }
});

test('planted: a reading added after the lock (more assumed statements, same intent hash before), or one edited', async () => {
  // Round 3, I2: a second-family reading took the studio's assumed statements from 11 to 24 with the hash unchanged.
  const { r, p, key } = await lockedCpl();
  r.write({ [`${CPL}/ws/readings/reading-google.json`]: '{"family":"google","assumed":["thirteen more statements"]}\n' });
  r.commit('a new reading', OTHER_FAMILY);
  await fails(r.dir, /changed the locked intent of .* without appending its revision/);
  const d = await lockedCpl();
  d.r.write({ [`${CPL}/ws/readings/reading-google.json`]: '{"family":"google"}\n' });
  await signed(d.r, d.p, 'revise', 'the holder accepts a second reading', d.key);
  d.r.commit('A reading the holder accepted', HOLDER);
  const ok = await check(d.r.dir);
  assert.equal(ok.state, 'pass', ok.problems.join('\n'));
  d.r.write({ [`${CPL}/ws/readings/reading-google.json`]: '{"family":"google","edited":true}\n' });
  d.r.commit('a reading edited', CPL_AGENT);
  await fails(d.r.dir, /without appending its revision/);
  void p;
  void key;
});

test('planted: a product under a folder named tests is a product, and is locked like any other', async () => {
  // Round 3 (B, intent-lock A): intent/factory/walks/tests/ws/sources/intent.md was never locked.
  const { r } = await lockedCpl();
  r.write({ 'intent/factory/walks/tests/ws/sources/intent.md': 'A product hiding behind a folder name.\n' });
  r.commit('a product under tests', CPL_AGENT);
  assert.ok(products(r.dir).some((p) => p.dir === 'intent/factory/walks/tests'));
  await fails(r.dir, /intent\/factory\/walks\/tests: its intent is not locked/);
  const t = await lockedCpl();
  t.r.write({ 'intent/test/fixtures/sample/ws/answers.json': '{}\n' });
  t.r.commit('workspace-shaped data under a test folder', OTHER_FAMILY);
  assert.ok(products(t.r.dir).some((p) => p.dir === 'intent/test/fixtures/sample'));
  await fails(t.r.dir, /intent\/test\/fixtures\/sample: its intent is not locked/);
});

test('planted: a Class II revision needs the holder’s standing delegation, and may only issue a release', async () => {
  const { r, p, key } = await lockedCpl();
  r.write({ [`${CPL}/ws/releases/rev-2/datum.json`]: '{"rev":2}\n', [`${CPL}/ws/history.jsonl`]: '{"revision":2}\n' });
  await record(r.dir, p, 'revise', 'revision 2, issued by the factory', 'claude-agent', { extra: { class: 'II' } });
  r.commit('Release revision 2', CPL_AGENT);
  await fails(r.dir, /no standing delegation signed by its holder comes before it/);

  const d = await lockedCpl(CPL_AGENT, RELEASE_1);
  await signed(d.r, d.p, 'delegate', 'the factory may issue Class II revisions', d.key);
  d.r.commit('The holder delegates', HOLDER);
  d.r.write({ ...release(2, TOLERANCES, BALLOONS), [`${CPL}/ws/history.jsonl`]: '{"revision":2}\n' });
  await record(d.r.dir, d.p, 'revise', 'revision 2, issued by the factory', 'claude-agent', { extra: { class: 'II' } });
  d.r.commit('Release revision 2', CPL_AGENT);
  const ok = await check(d.r.dir);
  assert.equal(ok.state, 'pass', ok.problems.join('\n'));

  d.r.write({ [`${CPL}/ws/answers.json`]: '{"one:problem":{"yes":true}}\n' });
  await record(d.r.dir, d.p, 'revise', 'answered for the holder', 'claude-agent', { extra: { class: 'II' } });
  d.r.commit('An answer, called Class II', CPL_AGENT);
  await fails(d.r.dir, /Class II revision .* changes what the holder signed \(ws\/answers\.json\)/);
  void key;
});

test('planted: a Class II release that loosens a tolerance and drops balloons (Class I by its content)', async () => {
  // Round 3, I3: after a signed delegation, a "release" rev-2 loosened a tolerance from 1 day to 30 and dropped b2, b3.
  const loose = [{ ...TOLERANCES[0]!, tolerance: 'within 30 days', range: { kind: 'time', maxMs: 30 * DAY } }];
  for (const [what, tol, bal, why] of [
    ['loosened', loose, BALLOONS, /balloon 1 loosened/],
    ['balloons dropped', TOLERANCES.slice(0, 1), { a1: 1 }, /removes or renumbers 2 balloon/],
    ['reworded', [{ ...TOLERANCES[0]!, measure: 'a decision, eventually' }, ...TOLERANCES.slice(1)], BALLOONS, /balloon 1 reworded/],
    ['mark lowered', [{ ...TOLERANCES[0]!, confidence: 'provisional' }, ...TOLERANCES.slice(1)], BALLOONS, /mark was lowered/],
  ] as const) {
    const d = await lockedCpl(CPL_AGENT, RELEASE_1);
    await signed(d.r, d.p, 'delegate', 'the factory may issue Class II revisions', d.key);
    d.r.commit('The holder delegates', HOLDER);
    d.r.write({ ...release(2, tol as unknown as Record<string, unknown>[], bal), [`${CPL}/ws/history.jsonl`]: '{"revision":2}\n' });
    await record(d.r.dir, d.p, 'revise', `revision 2, ${what}`, 'claude-agent', { extra: { class: 'II' } });
    d.r.commit('Release revision 2', CPL_AGENT);
    await fails(d.r.dir, why);
  }
  // A tolerance tightened, and an example added: Class II, and it holds.
  const t = await lockedCpl(CPL_AGENT, RELEASE_1);
  await signed(t.r, t.p, 'delegate', 'the factory may issue Class II revisions', t.key);
  t.r.commit('The holder delegates', HOLDER);
  t.r.write({ ...release(2, [{ ...TOLERANCES[0]!, tolerance: 'within half a day', range: { kind: 'time', maxMs: DAY / 2 } }, ...TOLERANCES.slice(1)], BALLOONS), [`${CPL}/ws/releases/rev-2/notes.md`]: 'Example: a portfolio sent Monday is decided by Tuesday.\n', [`${CPL}/ws/history.jsonl`]: '{"revision":2}\n' });
  await record(t.r.dir, t.p, 'revise', 'revision 2, a tolerance tightened', 'claude-agent', { extra: { class: 'II' } });
  t.r.commit('Release revision 2', CPL_AGENT);
  const ok = await check(t.r.dir);
  assert.equal(ok.state, 'pass', ok.problems.join('\n'));
});

test('planted: the intent edited in the working tree does not match the log', async () => {
  const { r } = await lockedCpl();
  writeFileSync(join(r.dir, CPL, 'ws/answers.json'), '{"pick":"nine in ten people"}\n');
  await fails(r.dir, /a revision lacks its entry/);
});

test('planted: an entry edited in place breaks the chain', async () => {
  const { r } = await lockedCpl();
  const path = join(r.dir, LOG);
  writeFileSync(path, readFileSync(path, 'utf8').replace('released to the factory', 'released by the holder'));
  r.commit('edit the record', CPL_AGENT);
  await fails(r.dir, /the chain does not hold/);
});

test('planted: lines cut off the end are caught by the anchor tag', async () => {
  const { r, p, key } = await lockedCpl();
  r.write({ [`${CPL}/ws/answers.json`]: '{"a":1}\n' });
  await signed(r, p, 'revise', 'the holder answered', key);
  r.commit('The holder answers', HOLDER);
  anchor(r.dir);
  const path = join(r.dir, LOG);
  const lines = readFileSync(path, 'utf8').split('\n').filter(Boolean);
  writeFileSync(path, `${lines.slice(0, 1).join('\n')}\n`);
  r.write({ [`${CPL}/ws/answers.json`]: '{}\n' });
  r.commit('truncate', CPL_AGENT);
  await fails(r.dir, /tag zthr-ledger\/intent-lock-2/);
});

test('planted: the log rewritten in history, so the old entries say something else', async () => {
  const { r, p } = await lockedCpl();
  r.write({ [`${CPL}/ws/answers.json`]: '{"x":1}\n' });
  r.remove(LOG);
  await record(r.dir, p, 'lock', 'locked afresh', 'claude-agent');
  r.commit('Start the log again', OTHER_FAMILY);
  await fails(r.dir, /rewrote the log/);
});

test('planted: a locked intent deleted without a retirement entry', async () => {
  const { r } = await lockedCpl();
  r.remove(CPL);
  r.commit('Drop the CPL workspace', HOLDER);
  await fails(r.dir, /removed without a retirement entry/);
});

test('planted: a revision without a reason is refused, and a change with no revision fails the check', async () => {
  const { r, p } = await lockedCpl();
  r.write({ [`${CPL}/ws/answers.json`]: '{"y":1}\n' });
  await assert.rejects(record(r.dir, p, 'revise', '  ', 'holder@example.invalid'), /says why/);
  r.commit('An answer with no revision', HOLDER);
  await fails(r.dir, /without appending its revision/);
});

test('planted: a shallow clone, or log lines not yet committed, is NOT RUN, never a pass', async () => {
  const { r, p, key } = await lockedCpl();
  r.write({ [`${CPL}/ws/answers.json`]: '{"z":1}\n' });
  await signed(r, p, 'revise', 'the holder answered', key);
  assert.equal((await check(r.dir)).state, 'not run', 'uncommitted lines in the log');
  r.commit('The holder answers', HOLDER);
  const shallow = new Repo();
  shallow.git('fetch', '-q', '--depth', '1', `file://${r.dir}`, 'main');
  shallow.git('checkout', '-q', 'FETCH_HEAD');
  const v = await check(shallow.dir);
  assert.equal(v.state, 'not run');
  assert.ok(v.problems.some((x) => /NOT RUN/.test(x)));
});

test('planted: a grade or a floor order without the intent hash it was judged against is rejected', async () => {
  const { r, p } = await lockedCpl();
  const entries = parseLog(readFileSync(join(r.dir, LOG), 'utf8'));
  const h = intentHash(r.dir, p)!.hash;
  assert.equal(citation({ product: CPL, intent: h }, entries), null);
  assert.match(citation({ product: CPL }, entries)!, /cites no intent hash/);
  assert.match(citation({ product: CPL, intent: 'a'.repeat(64) }, entries)!, /not the locked/);
  assert.match(citation({ product: 'intent/factory/walks/nobody', intent: h }, entries)!, /not locked/);
  assert.equal(workspaceHash(join(r.dir, CPL, 'ws')), h, 'a workspace hashes as its product does');
});

test('the agents’ review tool cites the intent hash it graded, and the citation follows the intent', async () => {
  const { call } = await import('../src/agents/tools.ts');
  const { ledgerOf } = await import('../src/agents/ledger.ts');
  const { init } = await import('../src/workspace.ts');
  const ws = join(madeTemp(join(tmpdir(), 'zthr-cite-')), 'ws');
  init(ws, [fileURLToPath(new URL('fixtures/rough.md', import.meta.url))]);
  const c = { workspace: ws, ledger: ledgerOf(ws, () => '2026-11-30T00:00:00.000Z'), session: { role: 'steward' as const, family: 'anthropic', agent: 'steward-anthropic' } };
  const res = call(c, 'review', {});
  assert.ok(res.ok, JSON.stringify(res));
  const graded = (res as { value: { intent: string; overall: string } }).value;
  assert.equal(graded.intent, workspaceHash(ws));
  writeFileSync(join(ws, 'answers.json'), '{"x":{"yes":true}}\n');
  assert.notEqual(workspaceHash(ws), graded.intent, 'a grade from before an answer no longer cites the intent as it stands');
});

test('genesis: the holder signs the baseline with ssh-keygen; after it, the record at the base is trusted and every entry verifies', async () => {
  const { genesisMissing, signBaseline, sshSign } = await import('../tools/genesis.ts');
  const dir = madeTemp(join(tmpdir(), 'zthr-genesis-key-'));
  const key = join(dir, 'holder');
  assert.equal(spawnSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'holder', '-f', key]).status, 0, 'ssh-keygen makes a key');
  const line = readFileSync(`${key}.pub`, 'utf8').trim();
  const r = new Repo();
  r.write({ [`${CPL}/intent.md`]: 'x\n', [`${CPL}/ws/answers.json`]: '{}\n', 'control/people.json': `${JSON.stringify({ people: ['holder'], keys: { holder: [line] } })}\n` });
  r.commit('a product, before genesis', CPL_AGENT);
  await record(r.dir, products(r.dir).find((x) => x.dir === CPL)!, 'lock', 'an agent’s baseline', 'claude-agent');
  r.commit('an unsigned baseline', CPL_AGENT);
  const before = genesisMissing(r.dir);
  assert.ok(before.some((m) => /carry no holder signature/.test(m)), before.join('\n'));
  assert.ok(before.some((m) => /no reviewer key/.test(m)) && before.some((m) => /Intent \(pinned\)/.test(m)), before.join('\n'));
  assert.equal(await signBaseline(r.dir, 'holder', (t) => sshSign(key, 'zthr-intent', t), 'genesis'), 1);
  const g = r.commit('Genesis: the holder signs the record', HOLDER);
  assert.ok(!genesisMissing(r.dir).some((m) => /carry no holder signature/.test(m)), genesisMissing(r.dir).join('\n'));
  const v = await check(r.dir, { base: g });
  assert.equal(v.state, 'pass', v.problems.join('\n'));
});

test('planted: Class II releases that change what the holder signed, judged on meaning: words, statements, forbidden outcomes, ratchets, scope', async () => {
  // Round 4 (A IL1-IL7): only balloons, tolerances and datum.end/titleBlock were compared.
  const datum = (n: number, over: Record<string, unknown> = {}) => `${JSON.stringify({ revision: n, end: 'credit for what students know', titleBlock: { language: 'English' }, statements: [{ id: 's1', slot: 'measures', text: 'a portfolio is decided', balloon: 1 }, { id: 's2', slot: 'outcomes', text: 'the student sees why', balloon: 2 }], forbidden: ['a decision with no reason given'], ...over })}\n`;
  const RATCHETS = [{ id: 'balloon-1', metric: 'a portfolio is decided (ms, at most)', direction: 'down', floor: 100 }];
  const JOURNEYS = [{ id: 'decide', steps: ['submit', 'decide'], forbidden: ['no reason shown'] }];
  const rich = (n: number, o: { datum?: string; tolerances?: readonly Record<string, unknown>[]; balloons?: Record<string, number>; ratchets?: unknown; journeys?: unknown } = {}) => ({
    ...release(n, o.tolerances ?? TOLERANCES, o.balloons ?? BALLOONS),
    [`${CPL}/ws/releases/rev-${n}/datum.json`]: o.datum ?? datum(n),
    [`${CPL}/ws/releases/rev-${n}/ratchets.json`]: `${JSON.stringify(o.ratchets ?? RATCHETS)}\n`,
    [`${CPL}/ws/releases/rev-${n}/journeys.json`]: `${JSON.stringify(o.journeys ?? JOURNEYS)}\n`,
  });
  const issue = async (rev2: Record<string, string>) => {
    const d = await lockedCpl(CPL_AGENT, rich(1));
    await signed(d.r, d.p, 'delegate', 'the factory may issue Class II revisions', d.key);
    d.r.commit('The holder delegates', HOLDER);
    d.r.write({ ...rev2, [`${CPL}/ws/history.jsonl`]: '{"revision":2}\n' });
    await record(d.r.dir, d.p, 'revise', 'revision 2, issued by the factory', 'claude-agent', { extra: { class: 'II' } });
    d.r.commit('Release revision 2', CPL_AGENT);
    return check(d.r.dir);
  };
  for (const [what, rev2] of [
    ['IL1 the words say "no time limit" while the number tightens by 1 ms', rich(2, { tolerances: [{ ...TOLERANCES[0]!, tolerance: 'no time limit', range: { kind: 'time', maxMs: DAY - 1 } }, ...TOLERANCES.slice(1)] })],
    ['IL2 a forbidden outcome dropped from the datum', rich(2, { datum: datum(2, { forbidden: [] }) })],
    ['IL3 a new balloon: new scope', rich(2, { balloons: { ...BALLOONS, c4: 4 }, tolerances: [...TOLERANCES, { balloon: 4, measure: 'an appeal is heard', tolerance: 'exactly as stated', range: { kind: 'exact' }, confidence: 'firm' }] })],
    ['IL4 a forbidden outcome removed from the journeys', rich(2, { journeys: [{ ...JOURNEYS[0]!, forbidden: [] }] })],
    ['IL6 the statements emptied', rich(2, { datum: datum(2, { statements: [] }) })],
    ['IL7 a ratchet floor loosened from 100 to 100000', rich(2, { ratchets: [{ ...RATCHETS[0]!, floor: 100_000 }] })],
    ['a statement reworded', rich(2, { datum: datum(2, { statements: [{ id: 's1', slot: 'measures', text: 'a portfolio is eventually decided', balloon: 1 }, { id: 's2', slot: 'outcomes', text: 'the student sees why', balloon: 2 }] }) })],
  ] as const) {
    const v = await issue(rev2);
    assert.notEqual(v.state, 'pass', `${what}: passed as Class II`);
    assert.ok(v.problems.some((x) => /Class I by its content/.test(x)), `${what}:\n${v.problems.join('\n')}`);
  }
  // A tolerance tightened with words that say the same, a ratchet tightened, an example added: Class II, and it holds.
  const ok = await issue({ ...rich(2, { tolerances: [{ ...TOLERANCES[0]!, tolerance: 'within 12 hours', range: { kind: 'time', maxMs: DAY / 2 } }, ...TOLERANCES.slice(1)], ratchets: [{ ...RATCHETS[0]!, floor: 80 }] }), [`${CPL}/ws/releases/rev-2/notes.md`]: 'Example: a portfolio sent Monday morning is decided by Monday night.\n' });
  assert.equal(ok.state, 'pass', ok.problems.join('\n'));
});

test('planted: genesis step 5 reads the required checks where live-rules.json keeps them (branches.<branch>.required_checks)', async () => {
  // Round 4 (A): genesisMissing read rulesets[].required_checks, which the file does not have, so adding the check as
  // instructed still reported it missing.
  const { genesisMissing, PINNED_CHECK } = await import('../tools/genesis.ts');
  const real = JSON.parse(readFileSync(new URL('../../control/live-rules.json', import.meta.url), 'utf8')) as { branches: Record<string, { pull_request?: boolean; required_checks: string[] }> };
  const r = new Repo();
  r.write({ 'control/live-rules.json': `${JSON.stringify(real, null, 1)}\n` });
  r.commit('the live rules as they are', HOLDER);
  assert.ok(genesisMissing(r.dir).some((m) => m.includes(PINNED_CHECK)), 'not yet required');
  for (const b of Object.values(real.branches)) if (b.pull_request) b.required_checks.push(`${PINNED_CHECK} (app 15368)`);
  real.branches['repair'] = { pull_request: true, required_checks: [`${PINNED_CHECK} (app 15368)`] };
  r.write({ 'control/live-rules.json': `${JSON.stringify(real, null, 1)}\n` });
  r.commit('the pinned judge required on every branch that takes pull requests', HOLDER);
  assert.ok(!genesisMissing(r.dir).some((m) => m.includes(PINNED_CHECK)), genesisMissing(r.dir).join('\n'));
});

test('planted: Class II releases that lower a statement’s state, or add a looser duplicate tolerance for a balloon', async () => {
  // Round 5 (N23, N24).
  const st = (state: string) => `${JSON.stringify({ revision: 2, end: 'credit for what students know', titleBlock: { language: 'English' }, statements: [{ id: 's1', slot: 'measures', text: 'a portfolio is decided', balloon: 1, state }] })}\n`;
  const issue = async (rev1: Record<string, string>, rev2: Record<string, string>) => {
    const d = await lockedCpl(CPL_AGENT, { ...RELEASE_1, ...rev1 });
    await signed(d.r, d.p, 'delegate', 'the factory may issue Class II revisions', d.key);
    d.r.commit('The holder delegates', HOLDER);
    d.r.write({ ...release(2, TOLERANCES, BALLOONS), ...rev2, [`${CPL}/ws/history.jsonl`]: '{"revision":2}\n' });
    await record(d.r.dir, d.p, 'revise', 'revision 2, issued by the factory', 'claude-agent', { extra: { class: 'II' } });
    d.r.commit('Release revision 2', CPL_AGENT);
    return check(d.r.dir);
  };
  for (const [from, to] of [['confirmed', 'open'], ['confirmed', 'assumed'], ['confirmed', 'default']]) {
    const v = await issue({ [`${CPL}/ws/releases/rev-1/datum.json`]: st(from!).replace('"revision":2', '"revision":1') }, { [`${CPL}/ws/releases/rev-2/datum.json`]: st(to!) });
    assert.ok(v.problems.some((x) => /Class I by its content/.test(x)), `${from} -> ${to}:\n${v.problems.join('\n')}`);
  }
  const dup = await issue({}, { [`${CPL}/ws/releases/rev-2/tolerances.json`]: `${JSON.stringify([...TOLERANCES, { ...TOLERANCES[0]!, tolerance: 'within 30 days', range: { kind: 'time', maxMs: 30 * DAY } }])}\n` });
  assert.ok(dup.problems.some((x) => /Class I by its content/.test(x)), dup.problems.join('\n'));
});

test('planted: genesis requires the pinned judge on the branch this factory’s pull requests go into (repair), listed or not', async () => {
  // Round 5: only branches listed in live-rules.json were checked, and repair is not listed.
  const { genesisMissing, PINNED_CHECK } = await import('../tools/genesis.ts');
  const r = new Repo();
  r.write({ 'control/live-rules.json': `${JSON.stringify({ branches: { main: { pull_request: true, required_checks: [`${PINNED_CHECK} (app 15368)`] } } })}\n` });
  r.commit('main only', HOLDER);
  assert.ok(genesisMissing(r.dir).some((m) => /repair/.test(m)), genesisMissing(r.dir).join('\n'));
});
