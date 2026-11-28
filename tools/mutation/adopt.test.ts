import { strict as assert } from 'node:assert';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { adopt } from './adopt.ts';
import { fingerprint } from './lib.ts';

function plant() {
  const root = mkdtempSync(join(tmpdir(), 'adopt-'));
  const blocks = join(root, 'blocks');
  const certs = join(root, 'certs');
  mkdirSync(certs);
  for (const b of ['alpha', 'beta', 'gamma']) {
    mkdirSync(join(blocks, b), { recursive: true });
    writeFileSync(join(blocks, b, 'index.ts'), `export const ${b} = 1;\n`);
    writeFileSync(join(blocks, b, `${b}.test.ts`), `// ${b}\n`);
  }
  return { blocks, certs };
}

test('a certificate is adopted only while its block is unchanged since it was gauged', () => {
  const { blocks, certs } = plant();
  for (const b of ['alpha', 'beta', 'gamma']) writeFileSync(join(certs, `${b}.json`), JSON.stringify({ block: b, fingerprint: fingerprint(b, blocks) }));
  writeFileSync(join(blocks, 'beta', 'index.ts'), 'export const beta = 2;\n');
  writeFileSync(join(blocks, 'gamma', 'gamma.test.ts'), '// a new test\n');
  assert.deepEqual(adopt(certs, blocks), { adopted: ['alpha'], stale: ['beta', 'gamma'] });
});

test('a certificate with no fingerprint, or for a block that no longer exists, is stale', () => {
  const { blocks, certs } = plant();
  writeFileSync(join(certs, 'alpha.json'), JSON.stringify({ block: 'alpha' }));
  writeFileSync(join(certs, 'gone.json'), JSON.stringify({ block: 'gone', fingerprint: 'x' }));
  writeFileSync(join(certs, 'beta.json'), JSON.stringify({ block: 'gamma', fingerprint: fingerprint('gamma', blocks) }));
  assert.deepEqual(adopt(certs, blocks), { adopted: [], stale: ['alpha', 'gone'] });
});

test('the fingerprint covers file names as well as contents', () => {
  const { blocks } = plant();
  const before = fingerprint('alpha', blocks);
  writeFileSync(join(blocks, 'alpha', 'fixture.txt'), '');
  assert.notEqual(fingerprint('alpha', blocks), before);
});
