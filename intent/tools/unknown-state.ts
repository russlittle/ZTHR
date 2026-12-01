/**
 * Unknown is a state, and a failing ratchet cannot be committed: the workflow rules of src/fixtures/unknown.ts, run
 * on every workflow in the repository by simulating it (src/fixtures/actions-sim.ts).
 *
 *   node tools/unknown-state.ts [--only NOT RUN|RATCHET] [workflow-dir]
 *
 * Exits 1 on any finding, and when it cannot read the workflows (that is not a pass either).
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { notRunFindings, ratchetFindings, type Finding } from '../src/fixtures/unknown.ts';

/** The repository's folders, two deep, so a simulated `cd intent` finds what a checkout has. */
export function foldersOf(repo: string, depth = 5): string[] {
  const out: string[] = [];
  const skip = new Set(['.git', 'node_modules']);
  const walk = (rel: string, d: number): void => {
    if (d > depth) return;
    const abs = rel ? join(repo, rel) : repo;
    for (const a of existsSync(abs) ? readdirSync(abs) : []) {
      if (skip.has(a) || !statSync(join(abs, a)).isDirectory()) continue;
      const r = rel ? `${rel}/${a}` : a;
      out.push(r);
      walk(r, d + 1);
    }
  };
  walk('', 1);
  return out;
}

export function scan(dir: string, only?: Finding['rule']): Finding[] | null {
  if (!existsSync(dir)) return null;
  const out: Finding[] = [];
  const dirs = foldersOf(join(dir, '..', '..'));
  for (const f of readdirSync(dir).filter((x) => /\.ya?ml$/.test(x)).sort()) {
    const text = readFileSync(join(dir, f), 'utf8');
    if (only !== 'RATCHET') out.push(...notRunFindings(f, text, { dirs, repo: join(dir, '..', '..') }));
    if (only !== 'NOT RUN') out.push(...ratchetFindings(f, text, { dirs, repo: join(dir, '..', '..') }));
  }
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2);
  const i = argv.indexOf('--only');
  const only = i >= 0 ? (argv[i + 1] as Finding['rule']) : undefined;
  const dir = argv.find((a, k) => !a.startsWith('--') && argv[k - 1] !== '--only') ?? fileURLToPath(new URL('../../.github/workflows', import.meta.url));
  const f = scan(dir, only);
  if (!f) {
    console.log(`unknown-state: NOT RUN (no workflows at ${dir})`);
    process.exit(1);
  }
  for (const x of f) console.log(`FAIL ${x.rule} ${x.workflow} ${x.where}: ${x.why}`);
  console.log(`unknown-state${only ? ` (${only})` : ''}: ${f.length ? 'FAIL' : 'PASS'}`);
  process.exit(f.length ? 1 : 0);
}
