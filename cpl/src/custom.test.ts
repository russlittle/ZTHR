import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { PARTS, WEB_BLOCKS } from './custom.ts';

const here = new URL('.', import.meta.url);
const blocksOf = (src: string) => [...new Set([...src.matchAll(/intent\/blocks\/([a-z0-9-]+)\//g)].map((m) => m[1]!))].sort();

test('every part on disk is listed, with the blocks it really imports and a reason for its own code', () => {
  const dirs = readdirSync(new URL('parts/', here)).sort();
  assert.deepEqual(Object.keys(PARTS).sort(), dirs);
  for (const d of dirs) {
    const src = readdirSync(new URL(`parts/${d}/`, here)).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts')).map((f) => readFileSync(new URL(`parts/${d}/${f}`, here), 'utf8')).join('\n');
    assert.deepEqual([...PARTS[d]!.blocks].sort(), blocksOf(src), d);
    assert.ok(PARTS[d]!.custom && PARTS[d]!.custom!.length > 20, `${d} says why it holds code of its own`);
  }
});

test('every block named exists in the library', () => {
  for (const b of [...Object.values(PARTS).flatMap((p) => [...p.blocks, ...(p.moveOnto ?? [])]), ...WEB_BLOCKS]) assert.ok(existsSync(new URL(`../../intent/blocks/${b}/index.ts`, here)), b);
});
