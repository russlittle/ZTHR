/**
 * The judge: every fixture's check on a change, run from the base's own code so a change cannot judge itself.
 *
 *   node <base checkout>/intent/tools/judge.ts --tree <checkout of the change>
 *
 * Run from a checkout of the base (the Intent workflow makes one beside the change; the pinned workflow runs on
 * pull_request_target, from the base's own workflow file). The base of the change is read from the event that
 * started the run (GITHUB_EVENT_PATH), never from a setting the change can write. Each verdict is pass, fail or NOT
 * RUN, and anything but pass fails the run:
 *
 *   intent-lock         the locked intents, against people.json at the base
 *   measure-separation  the change, on the governed path, with the base's gates and planted defects run on it
 *   unknown-state       every workflow, simulated: nothing that did not run reads as success; no red ratchet commits
 *   review              a three-family review record admitted for this head: a review that did not run withholds
 *                       the release (releasable()), here in the required check, since Review itself is not required
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deriveBase, git } from '../src/fixtures/git.ts';
import { check } from '../src/fixtures/intent-lock.ts';
import { releasable, type State } from '../src/fixtures/verdict.ts';
import { run } from './measure-separation.ts';
import { scan } from './unknown-state.ts';

export const REVIEWS = 'intent/factory/reviews';

/**
 * Whether a three-family review admitted this head: a record whose commit differs from HEAD only by review records.
 * No such record is NOT RUN.
 */
export function reviewState(tree: string): { state: State; why: string } {
  const dir = join(tree, REVIEWS);
  const records = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.json')) : [];
  for (const f of records) {
    let r: { sha?: string; admitted?: boolean; families?: string[] };
    try {
      r = JSON.parse(readFileSync(join(dir, f), 'utf8')) as typeof r;
    } catch {
      continue;
    }
    if (!r.sha || r.admitted !== true || (r.families ?? []).length < 3) continue;
    const diff = git(tree, ['diff', '--name-only', r.sha, 'HEAD']);
    if (diff === null) continue;
    if (diff.split('\n').filter(Boolean).every((p) => p.startsWith(`${REVIEWS}/`))) return { state: 'pass', why: `admitted by ${r.families!.join(', ')} at ${r.sha.slice(0, 12)}` };
  }
  return { state: 'not run', why: records.length ? 'no admitted three-family review record covers this head' : 'no review record exists: no reviewer ran' };
}

export async function judge(tree: string, nodeModules: string | null, say: (s: string) => void = console.log): Promise<number> {
  const base = deriveBase(tree);
  const verdicts: Record<string, State> = {};
  const lock = await check(tree, { base });
  verdicts['intent-lock'] = lock.state;
  for (const p of lock.problems) say(`  intent-lock: ${p}`);
  const sep = run(tree, base, 'HEAD', { nodeModules });
  verdicts['measure-separation'] = sep.state;
  for (const p of sep.problems) say(`  measure-separation: ${p}`);
  const wf = scan(join(tree, '.github', 'workflows'));
  verdicts['unknown-state'] = wf === null ? 'not run' : wf.length ? 'fail' : 'pass';
  for (const f of wf ?? []) say(`  unknown-state: ${f.rule} ${f.workflow} ${f.where}: ${f.why}`);
  const rv = reviewState(tree);
  verdicts['review'] = rv.state;
  say(`  review: ${rv.why}`);
  const r = releasable(verdicts, ['intent-lock', 'measure-separation', 'unknown-state', 'review']);
  for (const [k, v] of Object.entries(verdicts)) say(`${v === 'pass' ? 'pass   ' : v === 'fail' ? 'FAIL   ' : 'NOT RUN'} ${k}`);
  say(r.ok ? `judged against ${base?.slice(0, 12)}: releasable` : `judged against ${base?.slice(0, 12) ?? 'no base'}: not releasable (${r.why.join('; ')})`);
  return r.ok ? 0 : 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const i = process.argv.indexOf('--tree');
  const tree = resolve(i >= 0 ? process.argv[i + 1]! : fileURLToPath(new URL('../..', import.meta.url)));
  process.exit(await judge(tree, fileURLToPath(new URL('../node_modules', import.meta.url))));
}
