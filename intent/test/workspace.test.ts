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

test('every reader of a workspace sees the same input: the walk, the debate and the package read the spec sheet, journeys and people', async () => {
  const { input } = await import('../src/workspace.ts');
  const { wsInput } = await import('../src/agents/debate.ts');
  const dir = mkdtempSync(join(tmpdir(), 'ws-'));
  const src = join(dir, 'intent.md');
  writeFileSync(src, INTENT);
  const ws = init(join(dir, 'ws'), [src]);
  assert.equal(input(ws.dir).options, undefined, 'nothing kept beside the words, nothing read');
  writeFileSync(join(ws.dir, 'options.json'), JSON.stringify({ connect: { identity: 'entra-id' } }));
  writeFileSync(join(ws.dir, 'journeys.json'), JSON.stringify({ accepted: ['a'], own: [] }));
  writeFileSync(join(ws.dir, 'people.json'), JSON.stringify({ holder: { name: 'Russ Little', role: 'Holder' } }));
  const i = input(ws.dir);
  assert.deepEqual(i.options, { connect: { identity: 'entra-id' } });
  assert.deepEqual(i.journeys, { accepted: ['a'], own: [] });
  assert.equal((i.people as { holder: { name: string } }).holder.name, 'Russ Little');
  assert.deepEqual(wsInput(ws.dir), i, 'the debate reads the workspace the same way');
});

test("an own journey proves the parts whose statements it walks, and nothing it does not", async () => {
  const { walks } = await import('../src/journeys.ts');
  const st = [
    { balloon: 1, text: 'Every screen and generated form meets WCAG 2.1 AA', slot: 'constraints' },
    { balloon: 2, text: 'The registrar receives a form for each award', slot: 'outcome' },
    { balloon: 3, text: 'Short one', slot: 'outcome' },
  ] as never;
  assert.deepEqual(walks('With a screen reader, a student finishes, and every screen and generated form meets WCAG 2.1 AA', st), [1]);
  assert.deepEqual(walks('short one only', st), [], 'a statement under three words is never walked by accident');
  assert.deepEqual(walks('nothing in common here at all', st), []);
});
