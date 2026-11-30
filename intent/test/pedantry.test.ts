import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pedantic, restates } from '../src/agents/pedantry.ts';

test('a block stands on the harm it names here: who is hurt and how, beyond the rule it rests on', () => {
  assert.equal(pedantic({ rule: 'never send a message during quiet hours', harm: 'patients in Arizona get a reminder at 3am, because the scheduler reads every time as Eastern' }), null);
});

test('planted: no rule, no harm, a harm too thin to weigh, or a harm that says the rule again, is pedantic', () => {
  assert.match(pedantic({ harm: 'patients get woken at night' })!, /names the rule/);
  assert.match(pedantic({ rule: 'quiet hours' })!, /names the harm/);
  assert.match(pedantic({ rule: 'quiet hours', harm: 'it breaks' })!, /names the harm/);
  assert.match(pedantic({ rule: 'every exported function has a docstring', harm: 'this exported function has no docstring' })!, /restates/);
  assert.equal(restates({ rule: 'a', harm: '' }), true);
});
