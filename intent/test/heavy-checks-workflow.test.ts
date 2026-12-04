import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';

const WORKFLOW = fileURLToPath(new URL('../../.github/workflows/heavy-checks.yml', import.meta.url));

test('heavy-checks.yml (#75): base-owned, shards suite, runs gates and Stryker, uploads verifier artifacts', () => {
  assert.equal(existsSync(WORKFLOW), true, '.github/workflows/heavy-checks.yml must exist');
  const raw = readFileSync(WORKFLOW, 'utf8');
  const doc = parseYaml(raw) as {
    on: Record<string, unknown>;
    env?: Record<string, string>;
    jobs: Record<string, { strategy?: { matrix?: Record<string, unknown> }; steps: { uses?: string; run?: string; with?: Record<string, unknown> }[] }>;
  };

  // Base-owned triggers only: never pull_request
  assert.ok('pull_request_target' in doc.on || 'workflow_dispatch' in doc.on);
  assert.equal('pull_request' in doc.on, false, 'must never run on pull_request (head-steered)');

  // Git/npm hardening
  assert.equal(doc.env?.GIT_NO_REPLACE_OBJECTS, '1');
  assert.equal(doc.env?.GIT_CONFIG_KEY_0, 'core.hooksPath');
  assert.equal(doc.env?.GIT_CONFIG_VALUE_0, '/dev/null');
  assert.equal(doc.env?.NPM_CONFIG_IGNORE_SCRIPTS, 'true');

  // Must have suite (sharded), gates, and stryker jobs, each using base lockfile --ignore-scripts and uploading artifacts
  assert.ok(doc.jobs.suite, 'must define sharded suite job');
  assert.ok(Array.isArray(doc.jobs.suite.strategy?.matrix?.shard) && doc.jobs.suite.strategy!.matrix!.shard.length >= 4, 'suite must be sharded across >=4 shards');
  assert.ok(doc.jobs.gates, 'must define gates job');
  assert.ok(doc.jobs.stryker, 'must define stryker job');

  for (const [name, job] of Object.entries(doc.jobs)) {
    const runs = job.steps.map((s) => s.run ?? '').join('\n');
    assert.match(runs, /npm ci --ignore-scripts/, `${name}: must install from base lockfile with --ignore-scripts`);
    assert.ok(job.steps.some((s) => (s.uses ?? '').startsWith('actions/upload-artifact@')), `${name}: must upload artifacts for verifiers`);
  }
});
