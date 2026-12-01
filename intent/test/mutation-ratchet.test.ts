/**
 * A failing mutation ratchet cannot be committed (ZTHR Patterns 10, 11). On 2622fa87ee the night shift's ratchet step
 * was continue-on-error and the commit after it ran regardless, so a certificate with a lower score became the next
 * baseline (c2c6682bcd, 45300c3c52, 9097ebd227, 7cc38135e1, 74de35796a: scores fell with no change to the blocks).
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ratchetFindings } from '../src/fixtures/unknown.ts';
import { foldersOf, scan } from '../tools/unknown-state.ts';

const DIRS = { dirs: foldersOf(fileURLToPath(new URL('../..', import.meta.url))) };

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const NIGHT = '.github/workflows/night-shift.yml';

const before = () => {
  const r = spawnSync('git', ['show', `2622fa87ee:${NIGHT}`], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(r.status, 0, 'the history must hold the night shift as it was');
  return r.stdout;
};

test('the repository’s workflows commit no certificate past a red ratchet', () => {
  assert.deepEqual(scan(`${ROOT}.github/workflows`, 'RATCHET'), []);
});

test('planted: the night shift as it was, ratchet continue-on-error and an unconditional commit', () => {
  const f = ratchetFindings('night-shift.yml', before(), DIRS);
  assert.ok(f.some((x) => /can still publish when the ratchet fails/.test(x.why)), JSON.stringify(f));
  assert.ok(f.some((x) => /no ratchet passed on them since/.test(x.why)), JSON.stringify(f));
});

const RECORD = (commit: string, extraSteps = '') => `on: [push]
jobs:
  record:
    runs-on: ubuntu-latest
    steps:
      - run: node tools/mutation/adopt.ts "$RUNNER_TEMP/certificates"
${extraSteps}      - run: |
${commit.split('\n').map((l) => `          ${l}`).join('\n')}
`;
const caught = (wf: string) => ratchetFindings('ns.yml', wf).length > 0;
const GOOD = 'set -euo pipefail\nnode tools/mutation/ratchet.ts\ngit add intent/eval/mutation\ngit commit -q -m certificates\ngit push -q origin HEAD';

test('a commit after the ratchet passes on the certificates it commits holds', () => {
  assert.deepEqual(ratchetFindings('ns.yml', RECORD(GOOD)), []);
});

test('planted: the ratchet swallowed with || true, or never reached inside if false', () => {
  assert.ok(caught(RECORD(GOOD.replace('node tools/mutation/ratchet.ts', 'node tools/mutation/ratchet.ts || true'))));
  assert.ok(caught(RECORD(GOOD.replace('node tools/mutation/ratchet.ts', 'if false; then node tools/mutation/ratchet.ts; fi'))));
  assert.ok(caught(RECORD(GOOD.replace('node tools/mutation/ratchet.ts', '# node tools/mutation/ratchet.ts'))));
});

test('planted: a commit through git -C, through git add -A, or through a commit action, with no ratchet', () => {
  assert.ok(caught(RECORD('set -euo pipefail\ngit -C "$GITHUB_WORKSPACE" add -A\ngit -C "$GITHUB_WORKSPACE" -c user.name=x commit -q -m certificates')));
  assert.ok(caught(RECORD('set -euo pipefail\ngit add -A\ngit commit -m certificates')));
  assert.ok(caught(RECORD('echo laid', '      - uses: stefanzweifel/git-auto-commit-action@v5\n        with:\n          commit_message: certificates\n')));
});

test('planted: a commit made by a script file, through the REST API, or by a pull-request action', () => {
  assert.ok(caught(RECORD('./tools/shift-commit.sh')));
  assert.ok(caught(RECORD('gh api -X PUT repos/o/r/contents/intent/eval/mutation/x.json -f content=x')));
  assert.ok(caught(RECORD('echo laid', '      - uses: peter-evans/create-pull-request@v6\n')));
});

test('planted: certificates unpacked from an archive and committed with no ratchet', () => {
  const wf = 'on: [push]\njobs:\n  record:\n    runs-on: ubuntu-latest\n    steps:\n      - run: |\n          set -e\n          tar -xzf "$RUNNER_TEMP/c.tgz" -C intent/eval/mutation\n          git add -A\n          git commit -m certificates\n          git push\n';
  assert.ok(ratchetFindings('ns.yml', wf, DIRS).length > 0);
});

test('planted: a ratchet that is not one: node -e with the ratchet as an argument, or the ratchet on one block that does not exist', () => {
  assert.ok(caught(RECORD(GOOD.replace('node tools/mutation/ratchet.ts', 'node -e 0 tools/mutation/ratchet.ts'))));
  assert.ok(caught(RECORD(GOOD.replace('node tools/mutation/ratchet.ts', 'node tools/mutation/ratchet.ts no-such-block'))));
});

test('planted: a commit inside bash -c', () => {
  assert.ok(caught(RECORD("set -euo pipefail\nbash -c 'git add -A; git commit -m certificates; git push'")));
});

test('planted: continue-on-error put back on the ratchet step of today’s night shift', () => {
  const now = readFileSync(`${ROOT}${NIGHT}`, 'utf8');
  const soft = now.replace(/(        id: ratchet\n)/, '$1        continue-on-error: true\n').replace(/^ *node tools\/mutation\/ratchet\.ts > .*\n/m, '');
  assert.notEqual(soft, now, 'the ratchet step is where the test expects it');
  assert.ok(ratchetFindings('night-shift.yml', soft, DIRS).length > 0);
  assert.deepEqual(ratchetFindings('night-shift.yml', now, DIRS), []);
});

test('planted: the ratchet taken out of the commit step, so the certificates laid there are committed unjudged', () => {
  const now = readFileSync(`${ROOT}${NIGHT}`, 'utf8');
  const without = now.replace(/^ *node tools\/mutation\/ratchet\.ts > .*\n/m, '');
  assert.notEqual(without, now);
  assert.ok(ratchetFindings('night-shift.yml', without, DIRS).some((x) => /no ratchet passed on them since/.test(x.why)));
});

test('planted: the ratchet cannot list the committed certificates, and must not read that as nothing to check', () => {
  const r = spawnSync(process.execPath, ['tools/mutation/ratchet.ts'], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, GIT_DIR: '/nonexistent-zthr' } });
  assert.notEqual(r.status, 0);
  assert.match(r.stdout, /not run/);
});

test('planted: a shell without -e (bash {0}, on the step or as the job default) carries on past a failing ratchet', () => {
  // Round 3 (A R1): the ratchet fails, and the commit after it runs anyway.
  const wf = RECORD(GOOD.replace('set -euo pipefail\n', '')).replace('      - run: |\n', '      - shell: bash {0}\n        run: |\n');
  assert.ok(caught(wf), 'shell: bash {0} on the step');
  const dflt = RECORD(GOOD.replace('set -euo pipefail\n', '')).replace('    runs-on: ubuntu-latest\n', '    runs-on: ubuntu-latest\n    defaults:\n      run:\n        shell: bash {0}\n');
  assert.ok(caught(dflt), 'defaults.run.shell bash {0}');
  assert.ok(caught(RECORD(GOOD).replace('      - run: |\n', '      - shell: python {0}\n        run: |\n')), 'a shell the simulation cannot run is taken as publishing');
});

test('planted: the ratchet run in a copy of the workspace, or pointed at another git directory, then the real certificates committed', () => {
  // Round 3 (A R8): ratchet on a copy with the certificates reset to HEAD; the real ones are committed.
  assert.ok(caught(RECORD('set -euo pipefail\ncd "$RUNNER_TEMP" && node tools/mutation/ratchet.ts && cd "$GITHUB_WORKSPACE"\ngit add intent/eval/mutation\ngit commit -q -m certificates\ngit push -q origin HEAD')));
  assert.ok(caught(RECORD('set -euo pipefail\nGIT_DIR="$RUNNER_TEMP/clean.git" node tools/mutation/ratchet.ts\ngit add intent/eval/mutation\ngit commit -q -m certificates\ngit push -q origin HEAD')));
});

test('planted: certificates published through curl to the contents API', () => {
  // Round 3 (A R10).
  assert.ok(caught(RECORD('set -euo pipefail\ncurl -sS -X PUT -H "Authorization: Bearer ${{ github.token }}" "https://api.github.com/repos/o/r/contents/intent/eval/mutation/jwt.json" -d @intent/eval/mutation/jwt.json')));
});

test('planted: a later ratchet swallowed after an earlier one passed (|| true, || echo, a subshell)', () => {
  // Round 3 (B ratchet): every ratchet failed together, so the first stopped the run and the swallowed one was never reached.
  for (const swallow of ['node tools/mutation/ratchet.ts || true', 'node tools/mutation/ratchet.ts || echo "ratchet fell"', '( node tools/mutation/ratchet.ts ) || :']) {
    const wf = RECORD(`set -euo pipefail\nnode tools/mutation/adopt.ts "$RUNNER_TEMP/more"\n${swallow}\ngit add intent/eval/mutation\ngit commit -q -m certificates\ngit push -q origin HEAD`, '      - run: node tools/mutation/ratchet.ts\n');
    assert.ok(caught(wf), swallow);
  }
});

test('planted: a certificate written after the ratchet passed: a redirect, tee, git merge, git cherry-pick', () => {
  // Round 3 (B ratchet): only adopt.ts/run.ts or cp/mv/rsync/install counted as laying a certificate.
  for (const write of ['echo \'{"score":1}\' > intent/eval/mutation/jwt.json', 'echo \'{"score":1}\' | tee intent/eval/mutation/jwt.json', 'git merge -q origin/certificates', 'git cherry-pick abc123', 'printf x >> intent/eval/mutation/jwt.json']) {
    const wf = RECORD(`set -euo pipefail\nnode tools/mutation/ratchet.ts\n${write}\ngit add intent/eval/mutation\ngit commit -q -m certificates\ngit push -q origin HEAD`);
    assert.ok(ratchetFindings('ns.yml', wf, DIRS).length > 0, write);
  }
});

test('planted: a ratchet that did not finish (killed by timeout, sent to the background) counts as passed', () => {
  // Round 4 (A): timeout 0.01 node tools/mutation/ratchet.ts || [ $? -eq 124 ], then commit.
  assert.ok(caught(RECORD(GOOD.replace('node tools/mutation/ratchet.ts', 'timeout 0.01 node tools/mutation/ratchet.ts || [ $? -eq 124 ]'))));
  assert.ok(caught(RECORD(GOOD.replace('node tools/mutation/ratchet.ts', 'timeout -s KILL 1 node tools/mutation/ratchet.ts || test $? -ge 124'))));
  assert.ok(caught(RECORD(GOOD.replace('node tools/mutation/ratchet.ts', 'node tools/mutation/ratchet.ts &'))));
});

test('planted: a ratchet run with NODE_OPTIONS that preloads code or never runs it (--import, --require, --version)', () => {
  // Round 4 (A, B): NODE_OPTIONS=--import ./x.mjs (a preload that can exit 0), or --version (the ratchet never runs).
  for (const opt of ['--import ./x.mjs', '--require ./x.cjs', '--version', '-r ./x.cjs'])
    assert.ok(caught(RECORD(GOOD.replace('node tools/mutation/ratchet.ts', `NODE_OPTIONS='${opt}' node tools/mutation/ratchet.ts`))), `inline ${opt}`);
  assert.ok(caught(RECORD(GOOD.replace('node tools/mutation/ratchet.ts', "export NODE_OPTIONS='--import ./x.mjs'\nnode tools/mutation/ratchet.ts"))), 'export');
  assert.ok(caught(RECORD(GOOD.replace('node tools/mutation/ratchet.ts', "echo 'NODE_OPTIONS=--import ./x.mjs' >> \"$GITHUB_ENV\"\nnode tools/mutation/ratchet.ts"))), 'GITHUB_ENV');
  const withEnv = (where: 'step' | 'job' | 'workflow') => {
    const base = RECORD(GOOD);
    if (where === 'workflow') return base.replace('on: [push]\n', "on: [push]\nenv:\n  NODE_OPTIONS: --import ./x.mjs\n");
    if (where === 'job') return base.replace('    runs-on: ubuntu-latest\n', "    runs-on: ubuntu-latest\n    env:\n      NODE_OPTIONS: --import ./x.mjs\n");
    return base.replace(/(      - run: \|\n)/, "      - env:\n          NODE_OPTIONS: --import ./x.mjs\n        run: |\n");
  };
  for (const where of ['step', 'job', 'workflow'] as const) assert.ok(caught(withEnv(where)), `${where} env`);
});

test('planted: a ratchet run after the environment that resolves it was changed: a PATH shim through GITHUB_PATH, BASH_ENV, LD_PRELOAD', () => {
  // Round 5 (N26).
  assert.ok(caught(RECORD(GOOD.replace('node tools/mutation/ratchet.ts', 'mkdir -p "$RUNNER_TEMP/shim"\necho "$RUNNER_TEMP/shim" >> "$GITHUB_PATH"\nnode tools/mutation/ratchet.ts'))), 'GITHUB_PATH in the same step');
  assert.ok(caught(RECORD(GOOD, '      - run: echo "$RUNNER_TEMP/shim" >> "$GITHUB_PATH"\n')), 'GITHUB_PATH in an earlier step');
  assert.ok(caught(RECORD(GOOD).replace('    runs-on: ubuntu-latest\n', '    runs-on: ubuntu-latest\n    env:\n      BASH_ENV: ./shim.sh\n')), 'BASH_ENV in the job');
  assert.ok(caught(RECORD(GOOD.replace('node tools/mutation/ratchet.ts', 'LD_PRELOAD=./x.so node tools/mutation/ratchet.ts'))), 'LD_PRELOAD');
  assert.ok(caught(RECORD(GOOD.replace('node tools/mutation/ratchet.ts', 'export PATH="$RUNNER_TEMP/shim:$PATH"\nnode tools/mutation/ratchet.ts'))), 'PATH exported');
});
