import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openWorkspace, suggestedQuestions } from './index.ts';

test('only the assigned evaluator, only after the blind score', () => {
  const blind = { evaluator: 'ev1', rubricId: 'r', rubricVersion: 'v', scores: {}, cites: {}, proposal: { credits: 4, level: 'introductory' as const, liberalArts: false }, at: '' };
  assert.throws(() => openWorkspace({ evaluator: 'ev1' }, 'ev1', () => 1), /blind score first/);
  assert.throws(() => openWorkspace({ evaluator: 'ev1', blind }, 'ev2', () => 1), /not assigned/);
  assert.equal(openWorkspace({ evaluator: 'ev1', blind }, 'ev1', () => 'open'), 'open');
});

test('questions come from the gaps', () => {
  const q = suggestedQuestions([{ outcome: 'x', text: 'Builds and defends an IT budget' }]);
  assert.match(q[0]!, /builds and defends an IT budget/);
});
