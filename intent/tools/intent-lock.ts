/**
 * Locked intent: the check, and the acts that write the log.
 *
 *   node tools/intent-lock.ts                                              check (exit 1 on fail or NOT RUN)
 *   node tools/intent-lock.ts --revise <product-dir> --reason R            print what the holder signs
 *   node tools/intent-lock.ts --revise <product-dir> --reason R --by NAME --signature FILE
 *                                                                          record it, in the commit that makes it
 *   (--lock and --retire work the same way)
 *   node tools/intent-lock.ts --anchor                                     tag the head as zthr-ledger/intent-lock-<n>
 *
 * The holder signs the printed text with `ssh-keygen -Y sign -n zthr-intent -f <key> text.txt`. Who may sign is
 * control/people.json as it stands at the base of the change. The base is read from the event that started the run,
 * never from a setting the change can write.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { deriveBase } from '../src/fixtures/git.ts';
import { anchor, check, pending, products, record, type Action } from '../src/fixtures/intent-lock.ts';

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
    const reason = flag('reason') ?? '';
    const by = flag('by');
    const sigFile = flag('signature');
    if (!by || !sigFile) {
      process.stdout.write(pending(repo, p, act, reason).text);
      console.error(`\nthat is what the holder signs (ssh-keygen -Y sign -n zthr-intent); then pass --by NAME --signature FILE`);
      return 2;
    }
    const actor = spawnSync('git', ['config', 'user.email'], { cwd: repo, encoding: 'utf8' }).stdout.trim() || 'unknown';
    const e = await record(repo, p, act, reason, actor, { by, signature: readFileSync(sigFile, 'utf8') });
    console.log(`${act} ${p.dir}: entry ${e.n}, intent ${(e.detail as { hash: string }).hash.slice(0, 12)}, signed by ${by}`);
    return 0;
  }
  const v = await check(repo, { base: deriveBase(repo) });
  for (const n of v.notes) console.log(`  ${n}`);
  for (const p of v.problems) console.log(`FAIL ${p}`);
  console.log(`intent-lock: ${v.state.toUpperCase()}`);
  return v.state === 'pass' ? 0 : 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const repo = spawnSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8', cwd: fileURLToPath(new URL('..', import.meta.url)) }).stdout.trim();
  process.exit(await main(process.argv.slice(2), repo));
}
