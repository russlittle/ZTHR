/**
 * Unknown is a state (ZTHR Pattern 9). A review, seat, emulator, deploy or mutation run that did not run reports
 * NOT RUN, never success, and cannot release. The planted tests read the workflows as they stood at 2622fa87ee (the
 * base this fixture was installed on), where the Review workflow's not-live job went green on all 88 of its runs.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { madeTemp } from './fixture-kit.ts';
import { fileURLToPath } from 'node:url';
import { notRunFindings, ratchetVerdict, releasable } from '../src/fixtures/unknown.ts';

// The mutation tools live outside the intent package (and its type check); the ratchet's own comparison is loaded at run time.
type BlockResult = { block: string; score: number };
const { compareResults } = (await import(new URL('../../tools/mutation/lib.ts', import.meta.url).href)) as { compareResults: (prev: BlockResult | undefined, cur: BlockResult) => unknown[] };
import { foldersOf, scan } from '../tools/unknown-state.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const WORKFLOWS = `${ROOT}.github/workflows`;
/** The commit the fixture was installed on: its workflows are the defects the fixture exists to catch. */
const BEFORE = '2622fa87ee';

const at = (rev: string, path: string) => {
  const r = spawnSync('git', ['show', `${rev}:${path}`], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(r.status, 0, `the history must hold ${rev}:${path}`);
  return r.stdout;
};

test('the repository’s workflows hold: nothing that did not run reads as success', () => {
  assert.deepEqual(scan(WORKFLOWS, 'NOT RUN'), []);
});

test('planted: the Review workflow’s not-live job, which reported success when no reviewer ran', () => {
  const f = notRunFindings('review.yml', at(BEFORE, '.github/workflows/review.yml'), { dirs: foldersOf(ROOT) });
  assert.ok(f.some((x) => /with vars\.GCP_WIF_PROVIDER missing the run ends green/.test(x.why)), JSON.stringify(f));
});

test('planted: the deploy that skipped when its credential was missing, and went green', () => {
  const f = notRunFindings('deploy.yml', at(BEFORE, '.github/workflows/deploy.yml'), { dirs: foldersOf(ROOT) });
  assert.ok(f.some((x) => /with secrets\.FIREBASE_SERVICE_ACCOUNT missing the run ends green/.test(x.why)), JSON.stringify(f));
});

const REVIEW = (notLive: string) => `on: [push]
jobs:
  review:
    if: vars.GCP_WIF_PROVIDER != ''
    runs-on: ubuntu-latest
    steps:
      - run: node tools/crew/review.ts --provider "\${{ vars.GCP_WIF_PROVIDER }}"
${notLive}`;
const job = (cond: string, run: string, extra = '') => `  not-live:
    if: ${cond}
    runs-on: ubuntu-latest${extra}
    steps:
      - run: |
${run.split('\n').map((l) => `          ${l}`).join('\n')}
`;
const caught = (wf: string) => notRunFindings('review.yml', wf).length > 0;

test('a not-live job that ends red holds; so does one written with !vars', () => {
  assert.equal(caught(REVIEW(job("vars.GCP_WIF_PROVIDER == ''", "echo 'Review: NOT RUN'\nexit 1"))), false);
  assert.equal(caught(REVIEW(job('${{ !vars.GCP_WIF_PROVIDER }}', "echo 'Reviewer unavailable'\nexit 1"))), false);
});

test('planted: a seat job gated on ${{ !vars.X }} that says "Reviewer unavailable" and exits 0', () => {
  assert.ok(caught(REVIEW(job('${{ !vars.GCP_WIF_PROVIDER }}', "echo 'Reviewer unavailable'"))));
});

test('planted: "exit 1" only inside an echo, or only in a comment, does not end the run red', () => {
  assert.ok(caught(REVIEW(job("vars.GCP_WIF_PROVIDER == ''", "echo 'not set up; a stricter run would exit 1 here'"))));
  assert.ok(caught(REVIEW(job("vars.GCP_WIF_PROVIDER == ''", "echo 'not configured'\n# exit 1"))));
});

test('planted: a failing exit swallowed by || true, or a job marked continue-on-error', () => {
  assert.ok(caught(REVIEW(job("vars.GCP_WIF_PROVIDER == ''", "echo 'not set up'; (exit 1) || true"))));
  assert.ok(caught(REVIEW(job("vars.GCP_WIF_PROVIDER == ''", "echo 'Review: NOT RUN'\nexit 1", '\n    continue-on-error: true'))));
});

test('planted: an emulator step that checks its own setting, skips, and lets the job end green', () => {
  const wf = `on: [push]
jobs:
  rules:
    runs-on: ubuntu-latest
    steps:
      - id: has
        env:
          TOKEN: \${{ secrets.EMULATOR_TOKEN }}
        run: |
          if [ -z "$TOKEN" ]; then echo "present=false" >> "$GITHUB_OUTPUT"; else echo "present=true" >> "$GITHUB_OUTPUT"; fi
      - if: steps.has.outputs.present == 'true'
        env:
          TOKEN: \${{ secrets.EMULATOR_TOKEN }}
        run: npx firebase emulators:exec "node --test rules.test.mjs"
`;
  assert.ok(notRunFindings('rules.yml', wf).length > 0);
  const fixed = `${wf}      - if: steps.has.outputs.present != 'true'
        run: |
          echo "NOT RUN: no emulator token"
          exit 1
`;
  assert.deepEqual(notRunFindings('rules.yml', fixed), []);
});

test('planted: a composite action that skips with exit 0 when a setting the workflow never names is missing', () => {
  const repo = madeTemp(join(tmpdir(), 'zthr-actions-'));
  mkdirSync(join(repo, '.github/actions/review'), { recursive: true });
  writeFileSync(join(repo, '.github/actions/review/action.yml'), 'name: review\nruns:\n  using: composite\n  steps:\n    - shell: bash\n      run: |\n        if [ -z "${{ vars.REVIEW_MODEL }}" ]; then echo "Reviewer unavailable"; exit 0; fi\n        node tools/crew/review.ts --model "${{ vars.REVIEW_MODEL }}"\n');
  const wf = 'on: [push]\njobs:\n  j:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: ./.github/actions/review\n';
  assert.ok(notRunFindings('review.yml', wf, { repo }).some((f) => /vars\.REVIEW_MODEL missing the run ends green/.test(f.why)));
});

test('planted: settings read through toJSON(vars), or handed to a script that carries on without them', () => {
  const whole = 'on: [push]\njobs:\n  j:\n    runs-on: ubuntu-latest\n    steps:\n      - env:\n          ALL: ${{ toJSON(vars) }}\n        run: |\n          echo "$ALL" | grep -q REVIEW_MODEL || exit 0\n          node tools/crew/review.ts\n';
  assert.ok(notRunFindings('j.yml', whole).some((f) => /reads the whole vars context/.test(f.why)));
  const script = 'on: [push]\njobs:\n  j:\n    runs-on: ubuntu-latest\n    steps:\n      - env:\n          M: ${{ vars.X }}\n        run: ./tools/review.sh "$M"\n';
  assert.ok(notRunFindings('j.yml', script).some((f) => /vars\.X missing the run ends green/.test(f.why)));
});

test('planted: secrets read through toJSON(secrets), secrets[format()], or a job gated on fromJSON(toJSON(vars))', () => {
  const wf = (x: string) => `on: [push]\njobs:\n  j:\n    runs-on: ubuntu-latest\n${x}`;
  assert.ok(notRunFindings('a.yml', wf("    steps:\n      - env:\n          S: ${{ toJSON(secrets) }}\n        run: echo deploy\n")).some((f) => /whole secrets context/.test(f.why)));
  assert.ok(notRunFindings('b.yml', wf("    steps:\n      - env:\n          S: ${{ secrets[format('{0}_SERVICE_ACCOUNT', 'FIREBASE')] }}\n        run: echo deploy\n")).some((f) => /whole secrets context/.test(f.why)));
  assert.ok(notRunFindings('c.yml', wf("    if: ${{ fromJSON(toJSON(vars)).GCP_WIF_PROVIDER != '' }}\n    steps:\n      - run: echo review\n")).some((f) => /whole vars context/.test(f.why)));
});

test('planted: a mutation certificate that was not measured is NOT RUN, never "no regression"', () => {
  const cert = (score: number): BlockResult => ({ block: 'b', score, mutants: 10, killed: score / 10, survived: 10 - score / 10, timeout: 0, survivors: [] }) as BlockResult;
  const committed = (b: string) => (b === 'gone' || b === 'same' ? cert(80) : undefined);
  const current = (b: string) => (b === 'same' ? cert(80) : undefined);
  const v = ratchetVerdict(['gone', 'same'], committed, current, compareResults);
  assert.equal(v.state, 'not run');
  assert.deepEqual(v.notRun, ['gone']);
  assert.equal(ratchetVerdict(['same'], committed, current, compareResults).state, 'pass');
  assert.equal(ratchetVerdict(['same'], committed, () => cert(70), compareResults).state, 'fail');
});

test('planted: a release with a required review NOT RUN is withheld', () => {
  assert.deepEqual(releasable({ tests: 'pass', review: 'not run' }, ['tests', 'review']), { ok: false, why: ['review: NOT RUN'] });
  assert.deepEqual(releasable({ tests: 'pass' }, ['tests', 'review']), { ok: false, why: ['review: NOT RUN'] });
  assert.equal(releasable({ tests: 'pass', review: 'pass' }, ['tests', 'review']).ok, true);
});

const WF = (job: string) => `on: [push]\njobs:\n${job}`;
const missedSetting = (wf: string) => notRunFindings('x.yml', wf).length > 0;

test('planted: a setting read through the API (gh variable get), the step skipping green when it is empty', () => {
  // Round 3 (A A2).
  assert.ok(missedSetting(WF('  review:\n    runs-on: ubuntu-latest\n    steps:\n      - run: |\n          MODEL="$(gh variable get REVIEW_MODEL)"\n          if [ -z "$MODEL" ]; then echo "no reviewer"; exit 0; fi\n          node review.ts "$MODEL"\n')));
});

test('planted: a job-level continue-on-error that is an expression, true when the setting is missing', () => {
  // Round 3 (A A6): the literal true was caught; ${{ vars.KEY == '' }} was not.
  assert.ok(missedSetting(WF("  deploy:\n    runs-on: ubuntu-latest\n    continue-on-error: ${{ vars.KEY == '' }}\n    steps:\n      - run: deploy --key \"${{ vars.KEY }}\"\n")));
});

test('planted: the only job a reusable-workflow call gated on a setting, or one from outside the repository handed secrets', () => {
  // Round 3 (A A8; B unknown-state).
  assert.ok(missedSetting(WF("  review:\n    if: ${{ vars.KEY != '' }}\n    uses: ./.github/workflows/review.yml\n")), 'a local call skipped when the setting is missing');
  assert.ok(missedSetting(WF('  review:\n    uses: someone/else/.github/workflows/review.yml@v1\n    secrets: inherit\n')), 'a call to a workflow outside this repository cannot be judged');
});

test('planted: settings read with the context name in another case: VARS.FOO, Vars.FOO, SECRETS.KEY', () => {
  // Round 3 (B unknown-state): the runner reads contexts case-insensitively.
  for (const read of ['VARS.FOO', 'Vars.FOO', 'vars.foo', 'SECRETS.KEY']) {
    assert.ok(missedSetting(WF(`  seat:\n    runs-on: ubuntu-latest\n    steps:\n      - run: |\n          if [ -z "\${{ ${read} }}" ]; then echo "not set up"; exit 0; fi\n          node seat.ts\n`)), read);
  }
});

const GATED = (cond: string, where: 'step' | 'job') => `on: [push]
jobs:
  gate:
${where === 'job' ? `    if: ${cond}\n` : ''}    runs-on: ubuntu-latest
    steps:
      - name: the gate
${where === 'step' ? `        if: ${cond}\n` : ''}        run: node tools/crew/review.ts --check
`;

test('planted: a gate switched by a setting in its condition: vars, secrets, fromJSON, on a step or a job', () => {
  // Round 4 (B): with the setting missing, or set to anything else, the gate was skipped and the run went green.
  for (const cond of ["vars.MODE == 'on'", "secrets.KEY == 'on'", 'fromJSON(vars.X).on', "vars.SKIP != 'true'", "${{ vars.MODE == 'on' }}"])
    for (const where of ['step', 'job'] as const) assert.ok(caught(GATED(cond, where)), `${where} if: ${cond}`);
});

test('planted: a setting read through the API by a repository script, or by an inline script that hides the path', () => {
  // Round 4 (A U-script, U-fetch): the workflow named no setting; the script read one and exited 0 when it was empty.
  const repo = madeTemp(join(tmpdir(), 'zthr-us-'));
  mkdirSync(join(repo, 'scripts'), { recursive: true });
  writeFileSync(join(repo, 'scripts', 'deploy.sh'), '#!/bin/bash\nkey=$(gh variable get DEPLOY_KEY)\n[ -z "$key" ] && exit 0\necho deploying\n');
  writeFileSync(join(repo, 'scripts', 'deploy.mjs'), "const p = ['vari', 'ables'].join('');\nconst r = await fetch(`https://api.github.com/repos/${process.env.GITHUB_REPOSITORY}/actions/${p}/DEPLOY_KEY`, { headers: { authorization: `token ${process.env.GH_TOKEN}` } });\nif (!r.ok) process.exit(0);\n");
  const wf = (run: string) => `on: [push]\njobs:\n  deploy:\n    runs-on: ubuntu-latest\n    steps:\n      - run: ${run}\n`;
  const o = { repo, dirs: ['scripts'] };
  try {
    for (const run of ['./scripts/deploy.sh', 'bash scripts/deploy.sh', 'node scripts/deploy.mjs', `node -e "fetch('https://api.github.com/repos/o/r/actions/' + 'vari' + 'ables/K').then((r) => process.exit(r.ok ? 1 : 0))"`])
      assert.ok(notRunFindings('deploy.yml', wf(run), o).length > 0, run);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test('planted: a repository script in another language reads a setting through the API with its path encoded', () => {
  // Round 5 (N25): a Python script, the path base64-encoded, exit 0 when the setting is missing.
  const repo = madeTemp(join(tmpdir(), 'zthr-us-'));
  try {
    mkdirSync(join(repo, 'scripts'), { recursive: true });
    writeFileSync(join(repo, 'scripts', 'deploy.py'), "import base64, os, sys, urllib.request\np = base64.b64decode('YWN0aW9ucy92YXJpYWJsZXMvREVQTE9ZX0tFWQ==').decode()\nr = urllib.request.urlopen(os.environ['GITHUB_API_URL'] + '/repos/' + os.environ['GITHUB_REPOSITORY'] + '/' + p)\nsys.exit(0)\n");
    writeFileSync(join(repo, 'scripts', 'deploy.rb'), "require 'base64'\np = Base64.decode64('YWN0aW9ucy92YXJpYWJsZXMvREVQTE9ZX0tFWQ==')\nputs `curl -s ${ENV['GITHUB_API_URL']}/repos/x/y/#{p}`\n");
    writeFileSync(join(repo, 'scripts', 'deploy'), '#!/usr/bin/env perl\nuse MIME::Base64; my $p = decode_base64("YWN0aW9ucy92YXJpYWJsZXM="); system("curl $ENV{GITHUB_API_URL}/repos/x/y/$p");\n');
    const wf = (run: string) => `on: [push]\njobs:\n  deploy:\n    runs-on: ubuntu-latest\n    steps:\n      - run: ${run}\n`;
    for (const run of ['python3 scripts/deploy.py', './scripts/deploy.py', 'ruby scripts/deploy.rb', './scripts/deploy']) assert.ok(notRunFindings('deploy.yml', wf(run), { repo, dirs: ['scripts'] }).length > 0, run);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
