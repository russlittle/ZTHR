import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULTS, validate, deepMerge, envOverrides, ConfigProblems, isSafePath, configVersion } from '../src/config.ts';

const demo = () => deepMerge(DEFAULTS, { demo: { enabled: true }, auth: { mode: 'demo' } });

test('the demo settings pass validation', () => {
  assert.equal(validate(demo()).auth.mode, 'demo');
});

test('sign-in for real needs a client id', () => {
  assert.throws(() => validate(DEFAULTS), (e: unknown) => e instanceof ConfigProblems && e.problems.some((p) => p.includes('clientId')));
});

test('demo sign-in is refused outside a demo copy', () => {
  assert.throws(() => validate(deepMerge(DEFAULTS, { auth: { mode: 'demo' } })), ConfigProblems);
});

test('a value of the wrong type is reported', () => {
  assert.throws(() => validate(deepMerge(demo(), { ai: { spread: 'wide' } })), ConfigProblems);
});

test('a seat naming an unknown provider is reported', () => {
  const c = structuredClone(demo());
  c.ai.seats.review[0]!.provider = 'nowhere';
  assert.throws(() => validate(c), (e: unknown) => e instanceof ConfigProblems && e.problems.some((p) => p.includes('nowhere')));
});

test('environment variables override the file by path', () => {
  const o = envOverrides({ CPL__store__kind: 'postgres', CPL__ai__spread: '1.5', CPL__: 'ignored', OTHER: 'x' });
  assert.deepEqual(o, { store: { kind: 'postgres' }, ai: { spread: 1.5 } });
});

test('only listed settings are safe to edit on screen', () => {
  assert.ok(isSafePath('ai.enabled'));
  assert.ok(isSafePath('ai.seats.review'));
  assert.ok(!isSafePath('store.kind'));
});

test('the configuration version changes with any setting', () => {
  assert.notEqual(configVersion(validate(demo())), configVersion(validate(deepMerge(demo(), { ai: { spread: 1 } }))));
});
