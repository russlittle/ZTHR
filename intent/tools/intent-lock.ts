/**
 * Locked intent: the check, and the acts that write the log.
 *
 *   node tools/intent-lock.ts                                  check (exit 1 on fail or NOT RUN)
 *   node tools/intent-lock.ts --lock <product-dir> --reason R  lock a product's intent as it stands
 *   node tools/intent-lock.ts --revise <product-dir> --reason R  record a revision, in the commit that makes it
 *   node tools/intent-lock.ts --retire <product-dir> --reason R
 *   node tools/intent-lock.ts --anchor                         tag the head as zthr-ledger/intent-lock-<n>
 *
 * The actor written into an entry is ZTHR_ACTOR, else git's user.email. Authorship is judged from the commits that
 * carry the entries, not from this field.
 */
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { anchor, check, products, record, type Action } from '../src/fixtures/intent-lock.ts';

export async function main(argv: readonly string[], repo: string): Promise<number> {
  const flag = (n: string) => {
    const i = argv.indexOf(`--${n}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  if (argv.includes('--anchor')) {
    const a = anchor(repo);
    console.log(`tagged ${a.tag} at entry ${a.n} (${a.hash.slice(0, 12)}); push it with: git push origin refs/tags/${a.tag}`);
    return 0;
  }
  const act = (['lock', 'revise', 'retire'] as const).find((a) => flag(a) !== undefined) as Action | undefined;
  if (act) {
    const dir = flag(act)!.replace(/\/$/, '');
    const p = products(repo).find((x) => x.dir === dir);
    if (!p) {
      console.error(`${dir} is not a product with an intent; the products are:\n  ${products(repo).map((x) => x.dir).join('\n  ')}`);
      return 2;
    }
    const actor = process.env['ZTHR_ACTOR'] || spawnSync('git', ['config', 'user.email'], { cwd: repo, encoding: 'utf8' }).stdout.trim() || 'unknown';
    const e = await record(repo, p, act, flag('reason') ?? '', actor);
    console.log(`${act} ${p.dir}: entry ${e.n}, intent ${(e.detail as { hash: string }).hash.slice(0, 12)}`);
    return 0;
  }
  const v = await check(repo);
  for (const n of v.notes) console.log(`  ${n}`);
  for (const p of v.problems) console.log(`FAIL ${p}`);
  console.log(`intent-lock: ${v.state.toUpperCase()}`);
  return v.state === 'pass' ? 0 : 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const repo = spawnSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8', cwd: fileURLToPath(new URL('..', import.meta.url)) }).stdout.trim();
  process.exit(await main(process.argv.slice(2), repo));
}
