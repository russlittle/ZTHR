// A test that makes a temp directory and removes it: the gauge must pass it.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

test('makes a temp directory and removes it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'planted-clean-'));
  try {
    writeFileSync(join(dir, 'x'), 'x');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
