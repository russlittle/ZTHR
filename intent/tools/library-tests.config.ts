/**
 * Runs the reference-library packages' own tests from the intent folder: each `@zthr/<name>` resolves to the package's
 * `main`, as a workspace install would make it. The mutation runner and the certification gauge use it for blocks whose
 * home is under library/packages.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

const packages = resolve(import.meta.dirname, '..', 'library', 'packages');
const alias = Object.fromEntries(
  readdirSync(packages).flatMap((name) => {
    try {
      const pkg = JSON.parse(readFileSync(join(packages, name, 'package.json'), 'utf8')) as { name?: string; main?: string };
      return pkg.name && pkg.main ? [[pkg.name, join(packages, name, pkg.main)]] : [];
    } catch {
      return [];
    }
  }),
);

export default defineConfig({ resolve: { alias }, test: { include: ['library/packages/*/test/**/*.test.ts'], watch: false } });
