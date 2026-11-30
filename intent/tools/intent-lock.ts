/**
 * Locked intent: the check, and the acts that write the log.
 *
 *   node tools/intent-lock.ts                                        check (exit 1 on fail or NOT RUN)
 *   node tools/intent-lock.ts --baseline --reason R                  lock every product as it stands; only while
 *                                                                    the log does not yet exist (its first commit)
 *   node tools/intent-lock.ts --revise <dir> --reason R              print what the holder signs
 *   node tools/intent-lock.ts --revise <dir> --reason R --by NAME --signature FILE
 *   node tools/intent-lock.ts --revise <dir> --reason R --class II   a Class II revision under the holder's delegation
 *   (--lock, --retire and --delegate work as --revise does)
 *   node tools/intent-lock.ts --authorize <dir> --test PATH --reason R [--by NAME --signature FILE]
 *                                                                    leave for one moved expectation in one test
 *   node tools/intent-lock.ts --anchor                               tag the head as zthr-ledger/intent-lock-<n>
 *
 * The holder signs the printed text with `ssh-keygen -Y sign -n zthr-intent -f <key> text.txt`. Who may sign is
 * control/people.json as it stands at the base of the change. The base is read from the event that started the run,
 * never from a setting the change can write.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deriveBase } from '../src/fixtures/git.ts';
import { anchor, check, LOG, pending, products, record, type Action, type Extra } from '../src/fixtures/intent-lock.ts';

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
  const actor = spawnSync('git', ['config', 'user.email'], { cwd: repo, encoding: 'utf8' }).stdout.trim() || 'unknown';
  if (argv.includes('--baseline')) {
    if (existsSync(join(repo, LOG))) {
      console.error(`${LOG} exists: a baseline is written only once, with the log; after it every lock is signed`);
      return 2;
    }
    for (const p of products(repo)) await record(repo, p, 'lock', flag('reason') ?? 'baseline', actor);
    console.log(`locked ${products(repo).length} products as they stand, unsigned: the baseline`);
    return 0;
  }
  const act = (['lock', 'revise', 'retire', 'delegate', 'authorize'] as const).find((a) => flag(a) !== undefined) as Action | undefined;
  if (act) {
    const dir = flag(act)!.replace(/\/$/, '');
    const p = products(repo).find((x) => x.dir === dir);
    if (!p) {
      console.error(`${dir} is not a product with an intent; the products are:\n  ${products(repo).map((x) => x.dir).join('\n  ')}`);
      return 2;
    }
    const reason = flag('reason') ?? '';
    const test = flag('test');
    const extra: Extra = act === 'authorize' && test ? { test, blob: spawnSync('git', ['hash-object', test], { cwd: repo, encoding: 'utf8' }).stdout.trim() } : act === 'revise' && flag('class') === 'II' ? { class: 'II' } : {};
    const by = flag('by');
    const sigFile = flag('signature');
    if (extra.class !== 'II' && (!by || !sigFile)) {
      process.stdout.write(pending(repo, p, act, reason, extra).text);
      console.error('\nthat is what the holder signs (ssh-keygen -Y sign -n zthr-intent); then pass --by NAME --signature FILE');
      return 2;
    }
    const e = await record(repo, p, act, reason, actor, { ...(by && sigFile ? { by, signature: readFileSync(sigFile, 'utf8') } : {}), extra });
    console.log(`${act} ${p.dir}: entry ${e.n} (${e.hash.slice(0, 12)})${by ? `, signed by ${by}` : ', Class II under delegation'}`);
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
