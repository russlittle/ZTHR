/**
 * Temp directories for tests: tempDir() makes one under the OS temp directory, and every one it made is removed when
 * the importing test file finishes (or the process exits), pass or fail.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after } from 'node:test';

const made = new Set<string>();

const sweep = () => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
  made.clear();
};

after(sweep);
process.on('exit', sweep);

/** A new empty directory named `<prefix>XXXXXX`, removed at the end of the test file. */
export function tempDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  made.add(d);
  return d;
}
