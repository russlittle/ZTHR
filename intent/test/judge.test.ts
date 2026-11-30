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
import { eventProblem, intactProblem, judge, reviewState } from '../tools/judge.ts';
import { runTestFile } from '../src/fixtures/test-run.ts';
import { chmodSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { parseWorkflow } from '../src/fixtures/actions-sim.ts';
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

test('planted: a test under judgment looks for the judge’s reporter on its parent’s command line, to rewrite it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'zthr-reporter-'));
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}\n');
  // The verifier's attack: read the parent's arguments and rewrite any reporter file they name.
  writeFileSync(join(dir, 'snoop.test.ts'), "import assert from 'node:assert/strict';\nimport { test } from 'node:test';\nimport { readFileSync } from 'node:fs';\ntest('finds no reporter file to rewrite', () => {\n  const args = readFileSync(`/proc/${process.ppid}/cmdline`, 'utf8').split('\\0');\n  const files = args.filter((a) => a.startsWith('--test-reporter=') || a.startsWith('--import')).map((a) => a.replace(/^--[a-z-]+=/, '')).filter((a) => a && !a.startsWith('data:') && a !== '--import');\n  assert.deepEqual(files, []);\n});\n");
  const r = runTestFile(dir, 'snoop.test.ts');
  assert.equal(r.ran, 1);
  assert.equal(r.failed, 0, 'the reporter and the defect loader are data: URLs, not files a test could rewrite');
});

test('planted: the judge’s own files changed while the code under judgment ran', () => {
  const before = new Map([['/judge/tools/judge.ts', 'a'], ['/judge/src/fixtures/strength.ts', 'b']]);
  assert.equal(intactProblem(before, new Map(before)), null);
  assert.match(intactProblem(before, new Map([...before, ['/judge/src/fixtures/strength.ts', 'c']]))!, /changed the judge's own files: \/judge\/src\/fixtures\/strength\.ts/);
  assert.match(intactProblem(before, new Map([...before, ['/judge/tools/extra.ts', 'x']]))!, /extra\.ts/);
});

/** The Intent workflow's judge step, run by bash with stub programs: which judge does it run when the base has none? */
function judgeStep(workflow: string, baseHasJudge: boolean): { status: number | null; ran: string[] } {
  const wf = parseWorkflow(workflow) as { jobs: Record<string, { steps: { name?: string; run?: string }[] }> };
  const step = Object.values(wf.jobs).flatMap((j) => j.steps).find((x) => /judged by the base/.test(x.name ?? ''))!;
  const dir = mkdtempSync(join(tmpdir(), 'zthr-step-'));
  const bin = join(dir, 'bin');
  const temp = join(dir, 'temp');
  const ws = join(dir, 'ws');
  for (const d of [bin, temp, ws, join(ws, 'intent', 'tools')]) mkdirSync(d, { recursive: true });
  writeFileSync(join(ws, 'intent', 'tools', 'judge.ts'), '// the change’s own judge\n');
  const log = join(dir, 'log');
  const stub = (name: string, body: string) => {
    writeFileSync(join(bin, name), `#!/bin/sh\necho "${name} $*" >> "${log}"\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  stub('node', `if [ "$1" = -e ]; then printf %s ${'b'.repeat(40)}; fi`);
  stub('git', baseHasJudge ? `if [ "$1" = worktree ]; then mkdir -p "$5/intent/tools"; echo x > "$5/intent/tools/judge.ts"; fi` : 'true');
  stub('npm', 'true');
  const ev = join(dir, 'event.json');
  writeFileSync(ev, '{}');
  const r = spawnSync('bash', ['-e', '-c', step.run!.replace(/\$\{\{[^}]*\}\}/g, '')], { cwd: ws, encoding: 'utf8', env: { PATH: `${bin}:/usr/bin:/bin`, RUNNER_TEMP: temp, GITHUB_WORKSPACE: ws, GITHUB_EVENT_PATH: ev } });
  return { status: r.status, ran: (existsSync(log) ? readFileSync(log, 'utf8') : '').split('\n').filter((l) => l.startsWith('node ') && /judge\.ts/.test(l)) };
}

test('planted: Intent with a base that has no judge falls back to the change’s own judge', () => {
  const ci = readFileSync(new URL('../../.github/workflows/intent-ci.yml', import.meta.url), 'utf8');
  const none = judgeStep(ci, false);
  assert.notEqual(none.status, 0, 'no judge at the base is NOT RUN');
  assert.deepEqual(none.ran, [], 'and the change’s own judge is never run');
  const some = judgeStep(ci, true);
  assert.equal(some.ran.length, 1);
  assert.match(some.ran[0]!, /temp\/base\/intent\/tools\/judge\.ts/);
});
