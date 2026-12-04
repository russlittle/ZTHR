import assert from 'node:assert/strict';
import { test } from 'node:test';
import { budget } from './budget.ts';
import { journeys } from './index.ts';
import { walk } from './kit.ts';

/** Walks the named journeys: each must finish, with nothing forbidden happening, within its package budget. */
export function walkAll(names: readonly string[]): void {
  for (const name of names)
    test(`journey ${name}: done, nothing forbidden happened, within budget`, async () => {
      const j = journeys[name];
      assert.ok(j, `${name} is implemented and exported`);
      const w = await walk(j);
      const b = budget(name);
      assert.deepEqual(w.forbidden, []);
      assert.ok(w.steps.length <= b.actions, `${w.steps.length} actions, budget ${b.actions}`);
      assert.ok(w.ms <= b.ms, `${Math.round(w.ms)} ms, budget ${b.ms}`);
    });
}

walkAll(Object.keys(journeys));
