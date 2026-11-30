import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { release } from '../src/release.ts';
import { init, load } from '../src/workspace.ts';

const INTENT = '# Bill help\n\nThe job I am hiring this for: keep students from losing power\nIt is for: students\n';

test('a workspace keeps the spec sheet, the chosen journeys and the tuning, so the package is the one the holder chose', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ws-'));
  const src = join(dir, 'intent.md');
  writeFileSync(src, INTENT);
  const ws = init(join(dir, 'ws'), [src]);
  assert.equal(JSON.parse(release(load(ws), { revision: 1 }).files['spec-sheet.json']!).connect.identity, 'google', 'with nothing chosen, the default');
  writeFileSync(join(ws.dir, 'options.json'), JSON.stringify({ connect: { identity: 'entra-id', chat: 'teams' } }));
  writeFileSync(join(ws.dir, 'people.json'), JSON.stringify({ holder: { name: 'Russ Little', role: 'Holder' } }));
  writeFileSync(join(ws.dir, 'journeys.json'), JSON.stringify({ accepted: [], own: [{ goal: 'students keep their power on', persona: 'students' }] }));
  const p = load(ws);
  const sheet = JSON.parse(release(p, { revision: 1 }).files['spec-sheet.json']!);
  assert.equal(sheet.connect.identity, 'entra-id');
  assert.equal(sheet.connect.chat, 'teams');
  assert.equal(p.people.holder?.name, 'Russ Little');
  assert.equal(p.journeys.own.length, 1);
});
