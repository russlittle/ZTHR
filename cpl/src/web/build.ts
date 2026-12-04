/**
 * Builds the CPL page into the site: the app bundled for the browser (the blocks run unchanged; what they take from
 * Node comes from shims/), its styles, and records.json, generated now from the records. The site's build
 * (intent/tools/build-site.ts) calls it with its own esbuild and puts the page behind the invitation gate.
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cplPage } from './page.ts';
import { records } from './records.ts';

const WEB = dirname(fileURLToPath(import.meta.url));
const PRODUCT = resolve(WEB, '../..');
const SHIMS = join(WEB, 'shims');

/** The Node modules the blocks import, and the browser shim each comes from. */
export const SHIMMED: Readonly<Record<string, string>> = {
  'node:crypto': 'crypto.ts',
  'node:zlib': 'zlib.ts',
  'node:buffer': 'buffer.ts',
  'node:net': 'net.ts',
  'node:dns/promises': 'dns.ts',
};

interface Esbuild {
  (o: Record<string, unknown>): Promise<unknown>;
}

function commit(): string {
  if (process.env['GITHUB_SHA']) return process.env['GITHUB_SHA'];
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: PRODUCT, encoding: 'utf8' }).trim();
  } catch {
    return 'unknown';
  }
}

/** Writes /cpl's files into `out` (the folder served at /cpl) and returns the page's HTML, for the caller to gate. */
export async function buildCpl(out: string, build: Esbuild, o: { barCss: string; intent: string; now?: Date }): Promise<string> {
  mkdirSync(out, { recursive: true });
  await build({
    entryPoints: [join(WEB, 'app.ts')],
    bundle: true,
    format: 'iife',
    target: 'es2022',
    minify: true,
    outfile: join(out, 'app.js'),
    logLevel: 'warning',
    legalComments: 'none',
    inject: [join(SHIMS, 'buffer-global.ts')],
    plugins: [
      {
        name: 'node-for-the-browser',
        setup(b: { onResolve(o: { filter: RegExp }, f: (a: { path: string }) => { path: string }): void }) {
          b.onResolve({ filter: /^node:(crypto|zlib|buffer|net|dns\/promises)$/ }, (a) => ({ path: join(SHIMS, SHIMMED[a.path]!) }));
        },
      },
    ],
  });
  copyFileSync(join(WEB, 'cpl.css'), join(out, 'cpl.css'));
  const rec = await records({ product: PRODUCT, intent: o.intent, commit: commit(), now: o.now ?? new Date() });
  writeFileSync(join(out, 'records.json'), JSON.stringify(rec));
  return cplPage({ script: '/cpl/app.js', css: '/cpl/cpl.css', barCss: o.barCss });
}
