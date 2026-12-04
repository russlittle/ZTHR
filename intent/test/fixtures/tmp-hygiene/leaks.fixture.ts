// A test that leaves its temp directory behind: the gauge's own test runs it and must see it fail.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

test('makes a temp directory and forgets it', () => {
  writeFileSync(join(mkdtempSync(join(tmpdir(), 'planted-leak-')), 'x'), 'x');
});
