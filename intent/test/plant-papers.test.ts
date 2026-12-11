import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { PAPERS, renderPapersPage } from '../tools/papers-page.ts';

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
  assert.match(buildSite, /renderPapersPage/);
  const home = readFileSync(join(ROOT, 'docs', 'index.html'), 'utf8');
  assert.match(home, /href="\/papers\/"/);
  assert.match(home, /https:\/\/zthr-factory-567326777025\.us-central1\.run\.app\/plant\//);
});

test('interactive /papers/ page has all 14 areas, 3 depth levels (TL;DR/ELI5, Dev Level, Full Patterns), flow SVG, and no horizontal overflow', () => {
  assert.equal(PAPERS.length, 14);
  const html = renderPapersPage();
  assert.equal(html, readFileSync(join(ROOT, 'docs', 'papers', 'index.html'), 'utf8'), 'docs/papers/index.html must match renderPapersPage()');
  assert.match(html, /overflow-x:\s*clip/);
  assert.match(html, /prefers-reduced-motion:\s*reduce/);
  assert.match(html, /<svg viewBox=/);
  assert.match(html, /data-global-depth="tldr"/);
  assert.match(html, /data-global-depth="dev"/);
  assert.match(html, /data-global-depth="patterns"/);
  assert.match(html, /src="\/papers\/app\.js"/);
  for (const p of PAPERS) {
    assert.match(html, new RegExp(`id="${p.id}"`));
    assert.match(html, new RegExp(`href="/papers/${p.pdf}"`));
    assert.ok(p.tldr.length > 20 && p.dev.length > 20 && p.patterns.length > 20, `${p.id} depths must be non-empty`);
  }
});
