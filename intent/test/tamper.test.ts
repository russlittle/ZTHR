import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const root = join(new URL('..', import.meta.url).pathname, 'blocks');

/**
 * Replacing the last characters of a base64url signature with "AA" can leave its decoded bytes unchanged, because the
 * last character carries padding bits: with a random key such a test passes by chance. A block test that tampers that
 * way must also tamper inside the signature, where every change alters the bytes.
 */
test('gate: no tamper test leans only on changing a signature’s last characters', () => {
  const trailing = /\.slice\(0,\s*-[12]\)\s*\+\s*['"][A-Za-z0-9_-]{1,2}['"]/;
  const inside = /(lastIndexOf\('\.'\)\s*\+\s*\d+|\.slice\(0,\s*\d+\)\s*\+\s*\([^)]*===\s*'A'\s*\?\s*'B'\s*:\s*'A'\))/;
  const leaning = readdirSync(root, { recursive: true })
    .map(String)
    .filter((f) => f.endsWith('.test.ts'))
    .filter((f) => {
      const code = readFileSync(join(root, f), 'utf8');
      return trailing.test(code) && !inside.test(code);
    });
  assert.deepEqual(leaning, []);
});

test('planted: the gate tells the two kinds of tamper apart', () => {
  const trailing = /\.slice\(0,\s*-[12]\)\s*\+\s*['"][A-Za-z0-9_-]{1,2}['"]/;
  assert.ok(trailing.test("subs.confirm(token.slice(0, -2) + 'AA', T)"));
  assert.ok(!trailing.test("token.slice(0, i) + (token[i] === 'A' ? 'B' : 'A') + token.slice(i + 1)"));
});
