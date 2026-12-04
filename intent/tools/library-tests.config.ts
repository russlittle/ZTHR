/**
 * Runs the reference-library packages' own tests from the intent folder: each `@zthr/<name>` resolves to the package's
 * `main`, as a workspace install would make it. The mutation runner and the certification gauge use it for blocks whose
 * home is under library/packages.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

const packages = resolve(import.meta.dirname, '..', 'library', 'packages');
const alias: Record<string, string> = {};
for (const name of readdirSync(packages).sort()) {
  let pkg: { name?: string; main?: string };
  try {
    pkg = JSON.parse(readFileSync(join(packages, name, 'package.json'), 'utf8')) as { name?: string; main?: string };
  } catch {
    continue;
  }
  if (!pkg.name || !pkg.main) continue;
  // Two packages claiming one name would let either stand in for the other: refuse to run at all.
  if (alias[pkg.name]) throw new Error(`${pkg.name} is claimed by more than one package under library/packages`);
  alias[pkg.name] = join(packages, name, pkg.main);
}

export default defineConfig({ resolve: { alias }, test: { include: ['library/packages/*/test/**/*.test.ts'], watch: false } });
