import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { datumStructure, entities } from '../src/studio/views.ts';
import { prepare } from '../src/pipeline.ts';
import { graph } from '../src/graph.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');

test('#66 CSS: one vertical scroll per view and no horizontal scroll at any width', () => {
  const html = readFileSync(join(ROOT, 'studio/index.html'), 'utf8');
  assert.match(html, /body\s*\{[^}]*overflow-x:\s*clip/);
  assert.doesNotMatch(html, /\.col-work\s*\{[^}]*overflow-y:\s*auto/);
  assert.doesNotMatch(html, /(?:^|\n)\.canvas\s*\{[^}]*max-height:\s*78vh/);
  assert.match(html, /\.canvas\s*\{[^}]*overflow-x:\s*clip/);
});

test('#66 relationship chart: tiny drawing footer, 3 swappable views, and full-screen modal', async () => {
  const views = await import('../src/studio/views.ts') as Record<string, unknown>;
  const p = prepare({ files: [{ path: 'intent.md', text: 'My app\n\nPeople:\n- Members\n\nOutcome:\n- Sign in\n' }] });
  const g = graph(p);
  const es = entities(g, {
    sources: 1, readings: 0, families: [], revisions: 0, files: 1,
    defaults: 0, notes: 0, variants: 0, questions: 0, suggested: 0,
  });

  const erd = datumStructure(es, null);
  assert.match(erd, /drawing-footer/);

  assert.equal(typeof views['relationshipView'], 'function', 'relationshipView must be exported');
  const relationshipView = views['relationshipView'] as (es: ReturnType<typeof entities>, mode: string, focus: string | null) => string;
  const v1 = relationshipView(es, 'diagram', null);
  const v2 = relationshipView(es, 'matrix', null);
  const v3 = relationshipView(es, 'list', null);
  assert.notEqual(v1, v2);
  assert.notEqual(v2, v3);
  assert.notEqual(v1, v3);
  for (const v of [v1, v2, v3]) {
    assert.match(v, /drawing-footer/);
    assert.match(v, /data-rel-fullscreen/);
  }
});

test('#66 Sign tab: Take it marks assumption and Sign tab has confirm-or-reject list', () => {
  const app = readFileSync(join(ROOT, 'src/studio/app.ts'), 'utf8');
  // Take it and Take it for all must mark state.unsure as true
  assert.match(app, /t\.dataset\['take'\][\s\S]{0,400}state\.unsure\[[^\]]+\]\s*=\s*true/);
  assert.match(app, /takeAll[\s\S]{0,400}state\.unsure\[q\.id\]\s*=\s*true/);
  // Sign tab must render confirm-or-reject buttons for assumptions
  assert.match(app, /data-confirm-assumption/);
  assert.match(app, /data-reject-assumption/);
});

test('#66 Intent map: top-down default, layout switcher, full-screen modal, and demo-text banner cleanup', () => {
  const app = readFileSync(join(ROOT, 'src/studio/app.ts'), 'utf8');
  assert.match(app, /data-map-layout/);
  assert.match(app, /data-map-fullscreen/);
  assert.match(app, /map-modal/);
  assert.match(app, /data-clear-demo/);
});
