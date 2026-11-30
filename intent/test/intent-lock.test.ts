/**
 * Locked intent (ZTHR Pattern 18; Intent Patterns 16, 17, 19). Each planted test replays what the factory's builder
 * actually did to the CPL intent (702c574d26, 2928cfb216, 37693ee8f7: the holder's words rewritten by the model and
 * session that wrote them, with no revision recorded) or attacks the record that must catch it.
 */
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { anchor, check, citation, intentHash, LOG, products, record, workspaceHash } from '../src/fixtures/intent-lock.ts';
import { parseLog } from '../src/fixtures/record.ts';
import { CPL_AGENT, HOLDER, OTHER_FAMILY, Repo } from './fixture-kit.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const CPL = 'intent/factory/walks/cpl';

/** A product written by the CPL agent and locked, as the factory stands after the fixture is installed. */
async function lockedCpl(writer = CPL_AGENT) {
  const r = new Repo();
  r.write({ [`${CPL}/intent.md`]: 'Students get credit for what they already know.\n', [`${CPL}/ws/sources/intent.md`]: 'Students get credit for what they already know.\n', [`${CPL}/ws/answers.json`]: '{}\n' });
  r.commit('Plant workflow, and the SUNY Empire CPL intent as a factory workspace', writer);
  const p = products(r.dir).find((x) => x.dir === CPL)!;
  await record(r.dir, p, 'lock', 'released to the factory', 'holder@example.invalid');
  r.commit('Lock the CPL intent', HOLDER);
  return { r, p };
}

const fails = async (dir: string, why: RegExp) => {
  const v = await check(dir);
  assert.notEqual(v.state, 'pass', `expected a failure matching ${why}; got pass`);
  assert.ok(v.problems.some((p) => why.test(p)), `no problem matched ${why}:\n${v.problems.join('\n')}`);
};

test('the repository’s own intents are locked, and their record holds', async () => {
  const v = await check(ROOT);
  assert.equal(v.state, 'pass', v.problems.join('\n'));
  assert.ok(products(ROOT).some((p) => p.dir === CPL), 'the CPL workspace is a locked product');
});

test('a revision by another author, appended with its reason in the same commit, holds', async () => {
  const { r, p } = await lockedCpl();
  r.write({ [`${CPL}/ws/answers.json`]: '{"one:problem":{"yes":true}}\n' });
  await record(r.dir, p, 'revise', 'the holder answered the first question', 'holder@example.invalid');
  r.commit('The holder answers', HOLDER);
  const v = await check(r.dir);
  assert.equal(v.state, 'pass', v.problems.join('\n'));
});

test('planted: 702c574d26, the holder’s intent rewritten after its lock with no revision recorded', async () => {
  const { r } = await lockedCpl();
  r.write({ [`${CPL}/intent.md`]: 'Students get credit for what they already know.\n## What each person may never do\n- Never: a version is deleted\n' });
  r.commit('Outcomes find their journeys at any length; the CPL intent reaches A on every rater', CPL_AGENT);
  await fails(r.dir, /without appending its revision/);
  await fails(r.dir, /a revision lacks its entry/);
});

test('planted: 702c574d26 answers.json filled in by the builder, recorded as a revision by the model and session that wrote the intent', async () => {
  const { r, p } = await lockedCpl();
  r.write({ [`${CPL}/ws/answers.json`]: '{"one:problem":{"yes":true},"end":{"yes":true}}\n' });
  await record(r.dir, p, 'revise', 'every rater reaches A', 'claude-agent');
  r.commit('the CPL intent reaches A on every rater', CPL_AGENT);
  await fails(r.dir, /which wrote the intent/);
});

test('planted: 37693ee8f7, research written into the holder’s words by the same model in another session', async () => {
  const { r, p } = await lockedCpl();
  r.write({ [`${CPL}/ws/sources/intent.md`]: 'Students get credit (Middle States fifteenth edition, in effect from 1 July 2026).\n' });
  await record(r.dir, p, 'revise', 'from R&D’s reading of the sources', 'claude-agent');
  r.commit('CPL: Middle States fifteenth edition', { ...CPL_AGENT, session: 'https://claude.ai/code/session_another' });
  await fails(r.dir, /the same model \(Claude Opus 5\.5\)/);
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
  await fails(r.dir, /the chain does not hold/);
});

test('planted: lines cut off the end are caught by the anchor tag', async () => {
  const { r, p } = await lockedCpl();
  r.write({ [`${CPL}/ws/answers.json`]: '{"a":1}\n' });
  await record(r.dir, p, 'revise', 'the holder answered', 'holder@example.invalid');
  r.commit('The holder answers', HOLDER);
  anchor(r.dir);
  const path = join(r.dir, LOG);
  const lines = readFileSync(path, 'utf8').split('\n').filter(Boolean);
  writeFileSync(path, `${lines.slice(0, 1).join('\n')}\n`);
  r.write({ [`${CPL}/ws/answers.json`]: '{}\n' });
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

test('planted: a revision without a reason is refused, and a hand-written one fails the check', async () => {
  const { r, p } = await lockedCpl();
  r.write({ [`${CPL}/ws/answers.json`]: '{"y":1}\n' });
  await assert.rejects(record(r.dir, p, 'revise', '  ', 'holder@example.invalid'), /says why/);
  r.commit('An answer with no revision', HOLDER);
  await fails(r.dir, /without appending its revision \(with a reason\)/);
});

test('planted: a shallow clone is NOT RUN, never a pass', async () => {
  const { r } = await lockedCpl();
  r.write({ [`${CPL}/ws/answers.json`]: '{"z":1}\n' });
  const p = products(r.dir).find((x) => x.dir === CPL)!;
  await record(r.dir, p, 'revise', 'the holder answered', 'holder@example.invalid');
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
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const ws = join(mkdtempSync(join(tmpdir(), 'zthr-cite-')), 'ws');
  init(ws, [fileURLToPath(new URL('fixtures/rough.md', import.meta.url))]);
  const c = { workspace: ws, ledger: ledgerOf(ws, () => '2026-11-30T00:00:00.000Z'), session: { role: 'steward' as const, family: 'anthropic', agent: 'steward-anthropic' } };
  const r = call(c, 'review', {});
  assert.ok(r.ok, JSON.stringify(r));
  const graded = (r as { value: { intent: string; overall: string } }).value;
  assert.equal(graded.intent, workspaceHash(ws));
  writeFileSync(join(ws, 'answers.json'), '{"x":{"yes":true}}\n');
  assert.notEqual(workspaceHash(ws), graded.intent, 'a grade from before an answer no longer cites the intent as it stands');
});
