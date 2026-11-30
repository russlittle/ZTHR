import assert from 'node:assert/strict';
import { test } from 'node:test';
import { intentTitle, shorten } from '../src/title.ts';

test('every intent has a title: the heading, then the product, then the end in mind, then its first line', () => {
  assert.equal(intentTitle({ heading: 'Credit for prior learning', product: 'CPL' }), 'Credit for prior learning');
  assert.equal(intentTitle({ heading: 'intent.md', path: 'intent.md', product: 'Bill help' }), 'Bill help', 'a file name is never a title');
  assert.equal(intentTitle({ end: 'students start their program with the credit their learning has earned, and finish sooner' }), 'Students start their program with the credit');
  assert.equal(intentTitle({ words: '## What it should do\nremind patients before an appointment. Then more.' }), 'Remind patients before an appointment');
  assert.equal(intentTitle({}), 'New intent', 'only an intent with no words at all is new');
});

test('planted: a shortened title stops at a natural break and never ends on punctuation', () => {
  assert.equal(shorten('- keep students housed, fed and enrolled'), 'Keep students housed');
  assert.equal(shorten('   '), '');
  assert.equal(shorten('one two three four five six seven eight nine'), 'One two three four five six seven');
});
