/**
 * The temp-directory gauge: runs the test suite with TMPDIR pointed at a private, empty directory, then fails if
 * anything is left in it. A test that makes a temp directory has to remove it.
 *
 *   npm run tmp-hygiene                  the whole suite
 *   npm run tmp-hygiene -- <test files>  only these files
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface Gauge {
  readonly status: number | null;
  /** The runner's own totals (tests, pass, fail, skipped, ...), read from its summary. */
  readonly counts: Readonly<Record<string, number>>;
  /** What the run left behind in its private temp directory, by name. */
  readonly leftovers: readonly string[];
}

export const SUITE = ['test/**/*.test.ts', 'blocks/**/*.test.ts'];

/** Run `node --test` on the files with a private, empty TMPDIR; report what is still in it afterwards. */
export function gauge(root: string, files: readonly string[] = SUITE, extra: readonly string[] = []): Gauge {
  const priv = mkdtempSync(join(tmpdir(), 'tmp-gauge-'));
  try {
    // A runner started from inside another test run reports to its parent instead of printing; this one must not.
    const { NODE_TEST_CONTEXT: _parent, ...env } = process.env;
    const r = spawnSync(process.execPath, ['--test', '--test-reporter=tap', ...extra, ...files], {
      cwd: root,
      encoding: 'utf8',
      timeout: 90 * 60_000,
      maxBuffer: 256 * 1024 * 1024,
      env: { ...env, TMPDIR: priv, TMP: priv, TEMP: priv },
    });
    if (r.status !== 0 && process.env.TMP_GAUGE_VERBOSE) process.stderr.write(`${r.stdout}\n${r.stderr}\n`);
    const counts = Object.fromEntries([...r.stdout.matchAll(/^# (\w+) (\d+)$/gm)].map((m) => [m[1]!, Number(m[2])]));
    return { status: r.status, counts, leftovers: readdirSync(priv).sort() };
  } finally {
    rmSync(priv, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const files = process.argv.slice(2);
  const g = gauge(root, files.length ? files : SUITE);
  if (g.status !== 0) console.error(`the run itself failed (exit ${g.status}); rerun with TMP_GAUGE_VERBOSE=1 to see why`);
  console.log(`tests ${g.counts.tests ?? '?'}, pass ${g.counts.pass ?? '?'}, fail ${g.counts.fail ?? '?'}, skipped ${g.counts.skipped ?? '?'}`);
  console.log(`left in the private temp directory: ${g.leftovers.length}`);
  const byPrefix = new Map<string, number>();
  for (const name of g.leftovers) byPrefix.set(name.replace(/-[A-Za-z0-9]{6}$/, '-*'), (byPrefix.get(name.replace(/-[A-Za-z0-9]{6}$/, '-*')) ?? 0) + 1);
  for (const [prefix, n] of [...byPrefix].sort((a, b) => b[1] - a[1])) console.log(`  ${String(n).padStart(4)}  ${prefix}`);
  process.exit(g.status === 0 && g.leftovers.length === 0 ? 0 : 1);
}
