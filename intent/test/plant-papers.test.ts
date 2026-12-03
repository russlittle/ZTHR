import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const HERE = dirname(fileURLToPath(import.meta.url));
const INTENT = join(HERE, '..');
const ROOT = join(INTENT, '..');

const EXPECTED_PDFS = [
  'the-line.pdf',
  'intent-as-the-datum.pdf',
  'mission-control.pdf',
  'product-lines.pdf',
  'engineering.pdf',
  'manufacturing-engineering.pdf',
  'factory.pdf',
  'qa.pdf',
  'rework.pdf',
  'shipping.pdf',
  'fleet.pdf',
  'maintenance.pdf',
  'metrology.pdf',
  'deployment-engineering.pdf',
];

test('plant papers PDF package is present in intent/papers/pdf and docs/papers and wired into build-site', () => {
  for (const name of [...EXPECTED_PDFS, 'index.html']) {
    assert.ok(existsSync(join(INTENT, 'papers', 'pdf', name)), `missing intent/papers/pdf/${name}`);
    assert.ok(existsSync(join(ROOT, 'docs', 'papers', name)), `missing docs/papers/${name}`);
  }
  const buildSite = readFileSync(join(INTENT, 'tools', 'build-site.ts'), 'utf8');
  assert.match(buildSite, /papers\/pdf/);
  const home = readFileSync(join(ROOT, 'docs', 'index.html'), 'utf8');
  assert.match(home, /href="\/papers\/"/);
  assert.match(home, /href="\/plant"/);
});
