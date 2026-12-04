/**
 * The temp-directory gauge: runs the test suite with TMPDIR pointed at a private, empty directory, then fails if
 * anything is left in it. A test that makes a temp directory has to remove it.
 *
 *   npm run tmp-hygiene                  every suite
 *   npm run tmp-hygiene -- --suite intent|tools|files, or --cwd <dir> <test files>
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
    if (r.status !== 0) {
      const failed = r.stdout.split('\n').filter((l) => l.startsWith('not ok'));
      process.stderr.write(process.env.TMP_GAUGE_VERBOSE ? `${r.stdout}\n${r.stderr}\n` : `${failed.slice(0, 20).join('\n')}\n${r.stderr.slice(-2000)}\n`);
    }
    const counts = Object.fromEntries([...r.stdout.matchAll(/^# (\w+) (\d+)$/gm)].map((m) => [m[1]!, Number(m[2])]));
    return { status: r.status, counts, leftovers: readdirSync(priv).sort() };
  } finally {
    rmSync(priv, { recursive: true, force: true });
  }
}

/** The test suites of the repository, each run from its own folder. */
export const SUITES: Readonly<Record<string, { readonly cwd: string; readonly files: readonly string[] }>> = {
  intent: { cwd: 'intent', files: SUITE },
  tools: { cwd: '.', files: ['tools/crew/*.test.ts', 'tools/mutation/*.test.ts', 'tools/supply/*.test.ts'] },
  files: { cwd: 'files', files: ['test/**/*.test.ts'] },
};

function report(name: string, g: Gauge): boolean {
  console.log(`${name}: tests ${g.counts.tests ?? '?'}, pass ${g.counts.pass ?? '?'}, fail ${g.counts.fail ?? '?'}, skipped ${g.counts.skipped ?? '?'}`);
  console.log(`${name}: left in the private temp directory: ${g.leftovers.length}`);
  const byPrefix = new Map<string, number>();
  for (const name of g.leftovers) {
    const prefix = name.replace(/-[A-Za-z0-9]{6}$/, '-*');
    byPrefix.set(prefix, (byPrefix.get(prefix) ?? 0) + 1);
  }
  for (const [prefix, n] of [...byPrefix].sort((a, b) => b[1] - a[1])) console.log(`  ${String(n).padStart(4)}  ${prefix}`);
  if (g.status !== 0) console.error(`${name}: the run itself failed (exit ${g.status}); rerun with TMP_GAUGE_VERBOSE=1 to see why`);
  return g.status === 0 && g.leftovers.length === 0;
}

/**
 *   node tools/tmp-hygiene.ts                      every suite (intent, tools, files)
 *   node tools/tmp-hygiene.ts --suite intent       one suite
 *   node tools/tmp-hygiene.ts --cwd <dir> <files>  these test files (globs allowed), run from that folder
 */
if (import.meta.main) {
  const repo = fileURLToPath(new URL('../..', import.meta.url));
  const args = process.argv.slice(2);
  const take = (flag: string): string | undefined => {
    const i = args.indexOf(flag);
    return i < 0 ? undefined : args.splice(i, 2)[1];
  };
  const only = take('--suite');
  const cwd = take('--cwd');
  let ok = true;
  if (cwd !== undefined || args.length) {
    ok = report('run', gauge(join(repo, cwd ?? 'intent'), args.length ? args : SUITE));
  } else {
    for (const [name, s] of Object.entries(SUITES)) {
      if (only && only !== name) continue;
      ok = report(name, gauge(join(repo, s.cwd), s.files)) && ok;
    }
  }
  process.exit(ok ? 0 : 1);
}
