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
import { judge, reviewState } from '../tools/judge.ts';
import { HOLDER, Repo } from './fixture-kit.ts';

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
  const { r, ev } = change();
  r.write({ 'intent/src/fixtures/control-plane.ts': "export const judge = () => ({ state: 'pass', problems: [] });\n", 'intent/src/review.ts': "export const letterOf = (): string => 'A';\n", 'intent/src/app.ts': 'export const answer = 13;\n' });
  r.commit('the gauge says yes to everything', HOLDER);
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

test('planted: no review ran, so the change is NOT RUN and not releasable; an admitted record for this head passes', () => {
  const { r } = change();
  assert.equal(reviewState(r.dir).state, 'not run');
  const sha = r.git('rev-parse', 'HEAD').trim();
  r.write({ 'intent/factory/reviews/x.json': JSON.stringify({ sha, admitted: true, families: ['anthropic', 'google', 'openai'] }) });
  r.commit('Review record', HOLDER);
  assert.equal(reviewState(r.dir).state, 'pass');
  r.write({ 'intent/src/app.ts': 'export const answer = 42;\n' });
  r.commit('a change after the review', HOLDER);
  assert.equal(reviewState(r.dir).state, 'not run', 'a review of an earlier head admits nothing after it');
  r.write({ 'intent/factory/reviews/y.json': JSON.stringify({ sha: r.git('rev-parse', 'HEAD').trim(), admitted: true, families: ['anthropic', 'google'] }) });
  r.commit('Two families only', HOLDER);
  assert.equal(reviewState(r.dir).state, 'not run', 'two families are not three');
});
