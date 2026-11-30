import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EXAMPLE, EXAMPLE_PRODUCT, exampleReadings, untouchedExample } from '../src/studio/example.ts';
import { pickCopy } from '../src/studio/sync.ts';
import { flowInFocus } from '../src/console/line.ts';
import { factoryFlows, studioFlow, type Flow } from '../src/console/pipeline.ts';
import type { Feed } from '../src/console/feed.ts';

// ---------------------------------------------------------------- the example

test('every load of the example is a fresh copy: changing one does not change the next', () => {
  const a = exampleReadings();
  (a as unknown[]).push({ family: 'pasted' });
  (a[0] as { problem: string }).problem = 'changed';
  const b = exampleReadings();
  assert.equal(b.length, 2);
  assert.equal((b[0] as { problem: string }).problem, 'students get their power shut off after missing bills');
  assert.deepEqual(b.map((r) => (r as { family: string }).family), ['sample-a', 'sample-b']);
});

test('the example is not named for the reference line, so it cannot pass for the factory product', () => {
  assert.notEqual(EXAMPLE_PRODUCT, 'Student success');
  assert.match(EXAMPLE_PRODUCT, /example/i);
});

test('an example nobody touched is told apart from one the person worked on', () => {
  const loaded = { words: EXAMPLE, readings: exampleReadings(), answers: {}, releases: [], signed: null, journeys: { accepted: [], own: [] } };
  assert.equal(untouchedExample(loaded), true);
  assert.equal(untouchedExample({ ...loaded, words: `${EXAMPLE}- And text them\n` }), false);
  assert.equal(untouchedExample({ ...loaded, answers: { q1: { pick: 'a' } } }), false);
  assert.equal(untouchedExample({ ...loaded, readings: [...exampleReadings(), { family: 'claude' }] }), false);
  assert.equal(untouchedExample({ ...loaded, readings: exampleReadings().slice(1) }), false);
  assert.equal(untouchedExample({ ...loaded, releases: [{ revision: 1 }] }), false);
  assert.equal(untouchedExample({ ...loaded, signed: { datum: 'x', at: 'now' } }), false);
  assert.equal(untouchedExample({ ...loaded, journeys: { accepted: ['j1'], own: [] } }), false);
  assert.equal(untouchedExample({ ...loaded, journeys: { accepted: [], own: [{ id: 'mine' }] } }), false);
  assert.equal(untouchedExample({ words: '# Garden swap\n' }), false);
  assert.equal(untouchedExample({ words: '' }), false);
});

// ---------------------------------------------------------------- this browser's copy or the workspace's

const s = (words: string, savedAt?: string) => JSON.stringify({ v: 1, words, ...(savedAt ? { savedAt } : {}) });

test('a new intent, blank on purpose and saved after the workspace, is not filled back in with the one before', () => {
  assert.equal(pickCopy({ json: s('', '2026-11-29T10:00:05Z'), at: '2026-11-29T10:00:05Z' }, { json: s('# Old', '2026-11-29T10:00:00Z'), at: '2026-11-29T10:00:00Z' }), 'local');
});

test('a browser holding older work takes the workspace copy instead of overwriting it', () => {
  assert.equal(pickCopy({ json: s('# Last week', '2026-11-20T09:00:00Z'), at: '2026-11-20T09:00:00Z' }, { json: s('# This morning', '2026-11-29T08:00:00Z'), at: '2026-11-29T08:00:00Z' }), 'remote');
  assert.equal(pickCopy({ json: s('# Newer here', '2026-11-29T09:00:00Z'), at: '2026-11-29T09:00:00Z' }, { json: s('# Older there', '2026-11-29T08:00:00Z'), at: '2026-11-29T08:00:00Z' }), 'local');
});

test('a tie keeps what is on screen; the same copy moves nothing', () => {
  const at = '2026-11-29T08:00:00Z';
  assert.equal(pickCopy({ json: s('# A', at), at }, { json: s('# B', at), at }), 'local');
  assert.equal(pickCopy({ json: s('# A', at), at }, { json: s('# A', at), at }), 'same');
});

test('an empty or missing workspace takes this browser\'s work, and two blanks move nothing', () => {
  assert.equal(pickCopy({ json: s('# Mine'), at: null }, { json: null, at: null }), 'local');
  assert.equal(pickCopy({ json: s('# Mine'), at: null }, { json: s(''), at: '2026-11-29T08:00:00Z' }), 'local');
  assert.equal(pickCopy({ json: s(''), at: null }, { json: null, at: null }), 'same');
});

test('copies saved before saves were dated keep the old rule: written words here win, a blank browser takes the workspace', () => {
  assert.equal(pickCopy({ json: s('# Here'), at: null }, { json: s('# There'), at: '2026-11-29T08:00:00Z' }), 'local');
  assert.equal(pickCopy({ json: s(''), at: null }, { json: s('# There'), at: '2026-11-29T08:00:00Z' }), 'remote');
  assert.equal(pickCopy({ json: s('# Here', 'not a date'), at: 'not a date' }, { json: s('# There'), at: '2026-11-29T08:00:00Z' }), 'local');
});

// ---------------------------------------------------------------- the product in focus

const feed: Feed = {
  schema: 'zthr-factory/1',
  app: { name: 'Student Advocate', href: '/studentadvocate', evidence: '/reference/factory/index.html' },
  commit: 'abc1234def',
  builtAt: '2026-11-25T00:00:00Z',
  readings: [],
  journeys: [{ id: 'a', persona: 'maria', goal: 'Maria gets to class on time', phase: 1, modes: ['standard'], channels: ['app'], status: 'pass' }],
  phases: [{ n: 1, name: 'Run my day', certified: null, certifiedAt: null, features: [{ name: 'Today', what: 'w', status: 'built', journeys: ['a'] }] }],
  gates: [],
  ratchets: [],
};

const withFocus = (focus: string | null, run: () => Flow | null): Flow | null => {
  const g = globalThis as { localStorage?: unknown };
  const before = g.localStorage;
  g.localStorage = { getItem: (k: string) => (k === 'zthr-product' ? focus : null), setItem: () => undefined };
  try {
    return run();
  } finally {
    if (before === undefined) delete g.localStorage;
    else g.localStorage = before;
  }
};

test('a new, still blank intent shows no product in focus, never the reference product in its place', () => {
  const flows = factoryFlows(feed);
  assert.equal(studioFlow(JSON.stringify({ words: '' }), feed), null);
  assert.equal(withFocus('Untitled intent', () => flowInFocus(flows)), null);
});

test('someone who has worked on nothing yet sees the reference product; a focused product is shown as itself', () => {
  const flows = factoryFlows(feed);
  assert.equal(withFocus(null, () => flowInFocus(flows))?.product, 'Student Advocate');
  assert.equal(withFocus('Student Advocate', () => flowInFocus(flows))?.product, 'Student Advocate');
  const mine = studioFlow(JSON.stringify({ path: 'g.md', words: '# Garden swap\n\n- Neighbours list plants they can give away\n', product: 'Garden swap' }), feed)!;
  assert.equal(withFocus('Garden swap', () => flowInFocus([...flows, mine]))?.product, 'Garden swap');
  // A focus that names nothing any more falls to the studio's own product, not the reference.
  assert.equal(withFocus('Gone', () => flowInFocus([...flows, mine]))?.product, 'Garden swap');
});
