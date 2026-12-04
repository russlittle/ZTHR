import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { docxWrite } from '../../../../intent/blocks/docx-write/index.ts';
import { fromFile, fromText, Refused, wordCount } from './index.ts';

const at = new Date('2026-10-02T10:00:00Z');

test('a typed essay is kept exactly, its hash is of the bytes, and it is shown back escaped', () => {
  const text = 'I learned <three> things.\n\n  Indented & kept.';
  const d = fromText(text, at);
  assert.equal(d.text, text);
  assert.equal(d.sha256, createHash('sha256').update(text).digest('hex'));
  assert.match(d.received, /&lt;three&gt;/);
  assert.match(d.received, /  Indented &amp; kept\./);
  assert.equal(wordCount(text), 7);
});

test('a Word file is read from its bytes whatever its name says, and the name is kept', () => {
  const bytes = docxWrite([{ h: 'My learning' }, { p: 'I learned to plan a cutover.' }], { title: 't', language: 'en-US', created: at });
  const d = fromFile(bytes, 'essay.txt', at);
  assert.equal(d.kind, 'docx');
  assert.equal(d.fileName, 'essay.txt');
  assert.match(d.text, /plan a cutover/);
});

test('a file that cannot be read is refused plainly', () => {
  assert.throws(() => fromFile(Uint8Array.from([0xd0, 0xcf, 0x11, 0xe0, 0, 0, 0, 0]), 'old.doc', at), Refused);
});
