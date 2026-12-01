import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ALLOWED, OWN_LICENCES, check, parseSpdx, satisfies, table } from './licences.ts';
import { readProject } from './sbom.ts';

const FIXTURE = fileURLToPath(new URL('./fixtures/demo/', import.meta.url));
const ok = (expr: string): boolean => satisfies(parseSpdx(expr));

test('SPDX expressions: OR needs one allowed branch, AND needs all, WITH is judged by its licence', () => {
  assert.equal(ok('MIT'), true);
  assert.equal(ok('(MIT OR GPL-3.0-only)'), true);
  assert.equal(ok('GPL-3.0-only OR LGPL-2.1-only'), false);
  assert.equal(ok('MIT AND BSD-3-Clause'), true);
  assert.equal(ok('MIT AND GPL-2.0-only'), false);
  assert.equal(ok('Apache-2.0 WITH LLVM-exception'), true);
  assert.equal(ok('(MIT AND (ISC OR GPL-2.0-only))'), true);
  assert.equal(ok('mit'), true);
  assert.equal(ok('BlueOak-1.0.0'), true);
  assert.equal(ok('CC-BY-4.0'), false);
  assert.equal(ok('UNLICENSED'), false);
  assert.throws(() => parseSpdx('SEE LICENSE IN LICENSE.md'));
  assert.throws(() => parseSpdx('(MIT'));
});

test('the fixture: production packages checked, dev packages left out, failures named with their reason', () => {
  const rows = check(readProject(FIXTURE), 'demo');
  const by = Object.fromEntries(rows.map((r) => [`${r.name}@${r.version}`, r]));
  assert.equal(by['demo (this project)@1.2.3']?.ok, true);
  assert.equal(by['@scope/a@1.0.0']?.ok, true);
  assert.equal(by['b@1.5.0']?.ok, true, 'MIT OR GPL: the MIT branch is allowed');
  assert.equal(by['b@2.0.0']?.ok, true);
  assert.equal(by['c@1.0.0']?.ok, false, 'an optional production dependency is still shipped');
  assert.equal(by['c@1.0.0']?.reason, 'not on the allow list');
  assert.equal(by['nolic@1.0.0']?.ok, false);
  assert.equal(by['nolic@1.0.0']?.reason, 'no licence');
  assert.equal(by['devtool@3.0.0'], undefined, 'dev dependencies are not shipped and not checked');
  const t = table(rows);
  assert.match(t, /c\s+1\.0\.0\s+GPL-3\.0-only\s+lockfile\s+FAIL: not on the allow list/);
  assert.match(t, /nolic\s+1\.0\.0\s+-\s+none\s+FAIL: no licence/);
});

test('the command exits non-zero and names each failing package', () => {
  const r = spawnSync(process.execPath, [fileURLToPath(new URL('./licences.ts', import.meta.url)), FIXTURE], { encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /FAIL .*: c@1\.0\.0 licence GPL-3\.0-only/);
  assert.match(r.stderr, /FAIL .*: nolic@1\.0\.0 licence -: no licence/);
  assert.match(r.stdout, /5 production dependencies checked .* 2 failing/);
});

/**
 * The repository's own packages are released under FSL-1.1-ALv2 (LICENSING.md) and are accepted under it. Own is
 * decided by where the package sits, inside this repository and outside any node_modules, never by its name or by
 * what it claims; every third-party package is still held to the permissive allow list.
 */
function plantedRepo(): { root: string; outside: string; mono: string } {
  const base = mkdtempSync(join(tmpdir(), 'licences-'));
  const root = join(base, 'repo');
  const outside = join(base, 'outside');
  const mono = join(root, 'mono');
  const write = (path: string, value: unknown) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
  };
  const fsl = 'FSL-1.1-ALv2';
  write(join(mono, 'app', 'package.json'), { name: 'zthr-app', version: '1.0.0', license: fsl });
  write(join(outside, 'escape', 'package.json'), { name: 'escape-ws', version: '1.0.0', license: fsl });
  symlinkSync(join(outside, 'escape'), join(mono, 'escape'), 'dir');
  write(join(mono, 'package.json'), { name: 'mono', version: '1.0.0', license: fsl, workspaces: ['app', 'escape'] });
  write(join(mono, 'package-lock.json'), {
    name: 'mono', version: '1.0.0', lockfileVersion: 3, requires: true,
    packages: {
      '': { name: 'mono', version: '1.0.0', license: fsl, workspaces: ['app', 'escape'], dependencies: { 'claims-fsl': '^2.0.0' } },
      app: { name: 'zthr-app', version: '1.0.0', license: fsl },
      escape: { name: 'escape-ws', version: '1.0.0', license: fsl },
      'node_modules/zthr-app': { resolved: 'app', link: true },
      'node_modules/escape-ws': { resolved: 'escape', link: true },
      'node_modules/claims-fsl': { version: '2.0.0', resolved: 'https://registry.npmjs.org/claims-fsl/-/claims-fsl-2.0.0.tgz', license: fsl, dependencies: { 'zthr-app': '1.0.0' } },
      'node_modules/claims-fsl/node_modules/zthr-app': { version: '1.0.0', resolved: 'https://registry.npmjs.org/zthr-app/-/zthr-app-1.0.0.tgz', license: fsl },
    },
  });
  write(join(mono, 'node_modules', 'claims-fsl', 'package.json'), { name: 'claims-fsl', version: '2.0.0', license: fsl });
  write(join(root, 'own', 'package.json'), { name: 'own', version: '0.1.0', license: fsl });
  write(join(outside, 'proj', 'package.json'), { name: 'own', version: '0.1.0', license: fsl });
  symlinkSync(join(outside, 'proj'), join(root, 'linked'), 'dir');
  return { root, outside, mono };
}

test('own packages: a project or workspace inside this repository is accepted under FSL-1.1-ALv2', () => {
  const { root, mono } = plantedRepo();
  const own = check(readProject(join(root, 'own')), 'own', ALLOWED, root);
  assert.equal(own[0]?.ok, true);
  assert.match(own[0]!.reason, /own package/);
  const rows = check(readProject(mono), 'mono', ALLOWED, root);
  assert.equal(rows[0]?.ok, true, 'the project itself sits inside the repository');
  const app = rows.filter((r) => r.name === 'zthr-app' && r.ok);
  assert.equal(app.length, 1, 'the workspace at app/ is an own package');
  assert.match(app[0]!.reason, /own package/);
  assert.deepEqual(OWN_LICENCES, ['FSL-1.1-ALv2']);
  assert.equal(ALLOWED.includes('FSL-1.1-ALv2'), false, 'the allow list for everyone else is unchanged');
});

test('planted: an outside package that claims FSL is refused', () => {
  const { root, mono } = plantedRepo();
  const rows = check(readProject(mono), 'mono', ALLOWED, root);
  const claims = rows.find((r) => r.name === 'claims-fsl');
  assert.equal(claims?.ok, false);
  assert.equal(claims?.reason, 'not on the allow list');
  const installed = check(readProject(join(mono, 'node_modules', 'claims-fsl')), 'installed', ALLOWED, root);
  assert.equal(installed[0]?.ok, false, 'a package under node_modules is not ours, even inside the repository');
});

test('planted: an outside package whose name collides with ours is refused, and the collision is not hidden', () => {
  const { root, mono } = plantedRepo();
  const rows = check(readProject(mono), 'mono', ALLOWED, root);
  const same = rows.filter((r) => r.name === 'zthr-app' && r.version === '1.0.0');
  assert.equal(same.length, 2, 'the workspace and the installed copy are separate rows');
  assert.equal(same.filter((r) => !r.ok).length, 1, 'the installed copy, from outside, fails');
  assert.equal(same.find((r) => !r.ok)?.reason, 'not on the allow list');
});

test('planted: a symlink out of the workspace is refused', () => {
  const { root, outside, mono } = plantedRepo();
  const rows = check(readProject(mono), 'mono', ALLOWED, root);
  const escape = rows.find((r) => r.name === 'escape-ws');
  assert.equal(escape?.ok, false, 'a workspace entry that resolves outside the repository is not ours');
  assert.equal(escape?.reason, 'not on the allow list');
  const linked = check(readProject(join(root, 'linked')), 'linked', ALLOWED, root);
  assert.equal(linked[0]?.ok, false, 'a project directory that is a symlink out of the repository is not ours');
  const away = check(readProject(join(outside, 'proj')), 'away', ALLOWED, root);
  assert.equal(away[0]?.ok, false, 'a project outside the repository is not ours');
});

test('this repository passes: files/ is accepted as an own package, every dependency against the allow list', () => {
  const r = spawnSync(process.execPath, [fileURLToPath(new URL('./licences.ts', import.meta.url))], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /files\s+zthr-files \(this project\)\s+\S+\s+FSL-1\.1-ALv2\s+package\.json\s+ok \(own package\)/);
});
