/**
 * The gauge gate on this change: nothing in it weakens a measure, or moves one with what it measures, unless a
 * person signed it. In a pull request the base is the branch it merges into; on a push to main, the commit before.
 * In CI it fails closed: with no base to judge from, nothing passes.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { test } from 'node:test';
import { gate } from '../tools/gauge-audit.ts';

const root = join(import.meta.dirname, '..', '..');
const git = (...args: string[]) => {
  const r = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : '';
};
const has = (rev: string) => !!git('rev-parse', '-q', '--verify', `${rev}^{commit}`);

function base(): string | null {
  const env = process.env;
  if (env['ZTHR_GAUGE_BASE']) return has(env['ZTHR_GAUGE_BASE']) ? env['ZTHR_GAUGE_BASE'] : null;
  if (env['GITHUB_BASE_REF']) return has(`origin/${env['GITHUB_BASE_REF']}`) ? `origin/${env['GITHUB_BASE_REF']}` : null;
  if (env['GITHUB_EVENT_NAME'] === 'push') return has('HEAD^1') ? 'HEAD^1' : null;
  if (has('origin/main') && git('rev-parse', 'HEAD') !== git('rev-parse', 'origin/main')) return 'origin/main';
  return null;
}

test('this change weakens no measure, and moves none with what it measures, unless a person signed it', async (t) => {
  const b = base();
  if (!b) {
    assert.ok(!process.env['CI'], 'in CI there must be a base to judge from: check out with history (fetch-depth: 0)');
    t.skip('no base here: nothing to judge outside CI');
    return;
  }
  const g = await gate(root, b, 'HEAD', process.env['ZTHR_PERSON_KEYS']);
  const say = g.problems.map((f) => `${f.kind} ${f.path}: ${f.detail}${f.lines?.length ? `\n      ${f.lines.join('\n      ')}` : ''}`);
  assert.deepEqual(say, [], `run node tools/gauge-audit.ts --diff ${b}...HEAD to see each finding`);
});
