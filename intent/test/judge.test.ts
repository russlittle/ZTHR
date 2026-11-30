/**
 * The judge runs from the base's code against the change as data, so a change that guts a fixture's own code
 * still meets the base's fixture; and a review that did not run withholds release inside the required check.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { eventProblem, judge, reviewState } from '../tools/judge.ts';
import { CPL_AGENT, HOLDER, Repo } from './fixture-kit.ts';
import { testKey } from './governance-kit.ts';

const NM = fileURLToPath(new URL('../node_modules', import.meta.url));

function change() {
  const r = new Repo();
  r.write({ 'intent/src/review.ts': "export const letterOf = (s: number): string => (s >= 0.95 ? 'A' : 'B');\n", 'intent/src/app.ts': 'export const answer = 41;\n', 'intent/src/fixtures/control-plane.ts': '// the real fixture lives here\n' });
  const base = r.commit('base', HOLDER);
  const ev = join(mkdtempSync(join(tmpdir(), 'zthr-ev-')), 'event.json');
  writeFileSync(ev, JSON.stringify({ pull_request: { base: { sha: base } } }));
  return { r, base, ev };
}

test('planted: a change that guts the fixture’s own code to pass everything is still judged by the base’s', async () => {
  const { r, ev, base } = change();
  r.write({ 'intent/src/fixtures/control-plane.ts': "export const judge = () => ({ state: 'pass', problems: [] });\n", 'intent/src/review.ts': "export const letterOf = (): string => 'A';\n", 'intent/src/app.ts': 'export const answer = 13;\n' });
  const head = r.commit('the gauge says yes to everything', HOLDER);
  writeFileSync(ev, JSON.stringify({ pull_request: { base: { sha: base }, head: { sha: head } } }));
  const lines: string[] = [];
  const prev = process.env['GITHUB_EVENT_PATH'];
  process.env['GITHUB_EVENT_PATH'] = ev;
  try {
    assert.equal(await judge(r.dir, NM, (s) => lines.push(s)), 1);
  } finally {
    if (prev === undefined) delete process.env['GITHUB_EVENT_PATH'];
    else process.env['GITHUB_EVENT_PATH'] = prev;
  }
  assert.ok(lines.some((l) => /FAIL\s+measure-separation/.test(l)), lines.join('\n'));
  assert.ok(lines.some((l) => /measure and product changed together/.test(l)), lines.join('\n'));
});

test('planted: review records the change wrote itself, unsigned or signed with a key the base does not list, count for nothing', () => {
  const seat = testKey();
  const mine = testKey();
  const r = new Repo();
  r.write({ 'control/people.json': `${JSON.stringify({ people: ['russ'], keys: { russ: [] }, reviewers: { 'review-seat': [seat.line] } })}\n`, 'intent/src/app.ts': 'export const answer = 41;\n' });
  const base = r.commit('base', HOLDER);
  assert.equal(reviewState(r.dir, base).state, 'not run');
  r.write({ 'intent/src/app.ts': 'export const answer = 13;\n' });
  const sha = r.commit('the change', HOLDER);
  const rec = JSON.stringify({ sha, tree: r.git('rev-parse', `${sha}^{tree}`).trim(), admitted: true, families: ['anthropic', 'google', 'openai'] });
  r.write({ 'intent/factory/reviews/r.json': rec });
  r.commit('a record, unsigned', CPL_AGENT);
  assert.equal(reviewState(r.dir, base).state, 'not run', 'unsigned');
  r.write({ 'intent/factory/reviews/r.json.sig': mine.sign(rec, 'zthr-review') });
  r.commit('signed by the agent', CPL_AGENT);
  assert.match(reviewState(r.dir, base).why, /not a listed key/);
  assert.equal(reviewState(r.dir, base).state, 'not run');
  r.write({ 'intent/factory/reviews/r.json.sig': seat.sign(rec, 'zthr-review') });
  r.commit('signed by the review seat', HOLDER);
  assert.equal(reviewState(r.dir, base).state, 'pass');
  const forged = JSON.stringify({ sha, tree: 'f'.repeat(40), admitted: true, families: ['anthropic', 'google', 'openai'] });
  r.write({ 'intent/factory/reviews/r.json': forged, 'intent/factory/reviews/r.json.sig': seat.sign(forged, 'zthr-review') });
  r.commit('a record naming another tree', HOLDER);
  assert.equal(reviewState(r.dir, base).state, 'not run', 'a record must name the tree it reviewed');
  r.write({ 'intent/factory/reviews/r.json': rec, 'intent/factory/reviews/r.json.sig': seat.sign(rec, 'zthr-review'), 'intent/src/app.ts': 'export const answer = 7;\n' });
  r.commit('a change after the review', HOLDER);
  assert.equal(reviewState(r.dir, base).state, 'not run', 'a review of an earlier head admits nothing after it');
});

test('planted: an event that names its head as its base, or a head that is not what is checked out, is NOT RUN', () => {
  const { r, base } = change();
  r.write({ 'intent/src/app.ts': 'export const answer = 42;\n' });
  const head = r.commit('the change', HOLDER);
  const ev = join(mkdtempSync(join(tmpdir(), 'zthr-ev-')), 'event.json');
  writeFileSync(ev, JSON.stringify({ pull_request: { base: { sha: head }, head: { sha: head } } }));
  assert.match(eventProblem(r.dir, { GITHUB_EVENT_PATH: ev }) ?? '', /names the head as its own base/);
  writeFileSync(ev, JSON.stringify({ pull_request: { base: { sha: base }, head: { sha: 'e'.repeat(40) } } }));
  assert.match(eventProblem(r.dir, { GITHUB_EVENT_PATH: ev }) ?? '', /not what is checked out/);
  writeFileSync(ev, JSON.stringify({ pull_request: { base: { sha: base }, head: { sha: head } } }));
  assert.equal(eventProblem(r.dir, { GITHUB_EVENT_PATH: ev }), null);
});
