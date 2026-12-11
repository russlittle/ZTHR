/**
 * Fast deterministic preflight for ZTHR Intent & Site CI.
 * Fails immediately (<15s) on type errors, broken links, stale gathered examples,
 * stale /papers/ output, or QMS contract mismatches before running the full 9,594-test suite.
 *
 *   node tools/preflight.ts          # Fail-fast deterministic check
 *   node tools/preflight.ts --fix    # Auto-regenerate deterministic artifacts & re-check
 */
import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const INTENT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = resolve(INTENT, '..');

interface Step {
  readonly name: string;
  readonly cmd: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly fix?: { readonly cmd: string; readonly args: readonly string[]; readonly cwd: string };
}

const STEPS: readonly Step[] = [
  { name: 'TypeScript (tsc --noEmit)', cmd: 'npx', args: ['tsc', '--noEmit'], cwd: INTENT },
  {
    name: 'Docs & Papers contracts (plant-papers, zthr-v2-qms)',
    cmd: 'node',
    args: ['--test', 'test/plant-papers.test.ts', 'test/zthr-v2-qms.test.ts'],
    cwd: INTENT,
    fix: { cmd: 'node', args: ['tools/papers-page.ts', '--write'], cwd: INTENT },
  },
  {
    name: 'Examples freshness & buildability (examples.test.ts)',
    cmd: 'node',
    args: ['--test', 'test/examples.test.ts'],
    cwd: INTENT,
    fix: { cmd: 'node', args: ['tools/examples.ts', '--write'], cwd: INTENT },
  },
  ...(process.env['GITHUB_ACTIONS'] === 'true'
    ? []
    : [{ name: 'Live-rules contract (live-rules.ts)', cmd: 'node', args: ['tools/live-rules.ts', '--expect', '../control/live-rules.json'], cwd: INTENT }]),
  { name: 'Site link & CSP check (tools/linkcheck.py)', cmd: process.platform === 'win32' ? 'python' : 'python3', args: ['-I', 'tools/linkcheck.py', '.'], cwd: ROOT },
];

const fixMode = process.argv.includes('--fix');
const t0 = Date.now();

for (const step of STEPS) {
  const s0 = Date.now();
  let r = spawnSync(step.cmd, step.args, { cwd: step.cwd, stdio: 'inherit', shell: process.platform === 'win32' });
  if (r.status !== 0 && fixMode && step.fix) {
    console.log(`[preflight] Applying deterministic fix for: ${step.name}`);
    spawnSync(step.fix.cmd, step.fix.args, { cwd: step.fix.cwd, stdio: 'inherit', shell: process.platform === 'win32' });
    r = spawnSync(step.cmd, step.args, { cwd: step.cwd, stdio: 'inherit', shell: process.platform === 'win32' });
  }
  if (r.status !== 0) {
    console.error(`[preflight] FAILED at "${step.name}" in ${((Date.now() - s0) / 1000).toFixed(1)}s. Run "node tools/preflight.ts --fix" or dispatch crew repair (tools/crew/dispatch.ts).`);
    process.exit(r.status ?? 1);
  }
  console.log(`[preflight] PASS ${step.name} (${((Date.now() - s0) / 1000).toFixed(1)}s)`);
}

console.log(`[preflight] All ${STEPS.length} deterministic preflight checks passed in ${((Date.now() - t0) / 1000).toFixed(1)}s.`);
