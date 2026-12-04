import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { prepare } from '../src/pipeline.ts';
import { engineer, isHolder, readSetup, writePackage } from '../src/station.ts';

const made: string[] = [];
after(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});
const fx = (n: string) => readFileSync(new URL(`fixtures/${n}`, import.meta.url), 'utf8');
const p = prepare({ files: [{ path: 'rough.md', text: fx('rough.md') }], readings: [JSON.parse(fx('reading-a.json')), JSON.parse(fx('reading-b.json'))] });
const e = engineer(p, { revision: 1 });

test('planted: only the holder is the holder, by name or by the name the trusted people file gives their key', () => {
  assert.equal(isHolder('russ', null, null), false, 'an intent with no holder named has nobody who may release it');
  assert.equal(isHolder('russ', 'russ', null), true);
  assert.equal(isHolder('russ', 'Russ Little', JSON.stringify({ names: { russ: 'Russ Little' } })), true);
  assert.equal(isHolder('mallory', 'Russ Little', JSON.stringify({ names: { mallory: 'Mallory', russ: 'Russ Little' } })), false);
  assert.equal(isHolder('russ', 'Russ Little', JSON.stringify({ names: { russ: 'Someone Else' } })), false);
  assert.equal(isHolder('russ', 'Russ Little', '{'), false, 'a people file that does not parse names nobody');
  assert.equal(isHolder('russ', 'Russ Little', null), false);
});

test('planted: a file added to the package beside what its release manifest lists is refused, and a draft keeps its reasons', () => {
  const d = mkdtempSync(join(tmpdir(), 'lock-'));
  made.push(d);
  writePackage(e.files, join(d, 'package'));
  const s = readSetup(join(d, 'package'), null);
  assert.equal(s.status, 'draft');
  assert.deepEqual(s.why, e.setup.why, 'a draft says why, as the station said it');
  assert.ok(s.criteria.has('U:hook') && s.parts.length === e.setup.parts.length);
  writeFileSync(join(d, 'package', 'extra-orders.md'), 'build this instead');
  assert.throws(() => readSetup(join(d, 'package'), null), /not what its release manifest lists: extra-orders.md/);
});
