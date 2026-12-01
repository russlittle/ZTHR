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
 *   tests               every test file the head tracks, run sealed by the base's runner (src/fixtures/test-run.ts),
 *                       none running fewer tests or assertions than the base's run of it
 *   unknown-state       every workflow, simulated: nothing that did not run reads as success; no red ratchet commits
 *   review              a three-family review record admitted for this head: a review that did not run withholds
 *                       the release (releasable()), here in the required check, since Review itself is not required
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deriveBase, git } from '../src/fixtures/git.ts';
import { reviewState } from '../src/fixtures/reviews.ts';
import { check } from '../src/fixtures/intent-lock.ts';
import { judgeSuite } from '../src/fixtures/suite.ts';
import { releasable, type State } from '../src/fixtures/verdict.ts';
import { run } from './measure-separation.ts';
import { scan } from './unknown-state.ts';

export { REVIEWS, reviewerKeys, reviewState } from '../src/fixtures/reviews.ts';

/** The judge's own files, by content: what the code it runs must not be able to change. */
export function ownFiles(): Map<string, string> {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const out = new Map<string, string>();
  const walk = (d: string): void => {
    for (const f of existsSync(d) ? readdirSync(d) : []) {
      const abs = join(d, f);
      if (statSync(abs).isDirectory()) walk(abs);
      else out.set(abs, createHash('sha256').update(readFileSync(abs)).digest('hex'));
    }
  };
  for (const d of ['src', 'tools', 'blocks/audit']) walk(join(root, d));
  return out;
}

/** Null when the judge's files are as they were before the run; otherwise which changed, appeared or went. */
export function intactProblem(before: ReadonlyMap<string, string>, after: ReadonlyMap<string, string>): string | null {
  const changed = [...new Set([...before.keys(), ...after.keys()])].filter((f) => before.get(f) !== after.get(f));
  return changed.length ? `the code under judgment changed the judge's own files: ${changed.slice(0, 3).join(', ')}` : null;
}

/**
 * The event, read as data and checked against what is checked out: a pull request's head must be the commit judged
 * (or a parent of it, for the merge commit a pull_request run checks out), and its base must not be its head. An
 * event that names nothing to judge, or something other than what is here, is NOT RUN.
 */
export function eventProblem(tree: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const ev = env['GITHUB_EVENT_PATH'];
  if (!ev || !existsSync(ev)) return null;
  let j: { pull_request?: { base?: { sha?: string }; head?: { sha?: string } } };
  try {
    j = JSON.parse(readFileSync(ev, 'utf8')) as typeof j;
  } catch {
    return 'the event cannot be read';
  }
  if (!j.pull_request) return null;
  const head = git(tree, ['rev-parse', 'HEAD'])?.trim();
  const parents = (git(tree, ['rev-list', '--parents', '-n', '1', 'HEAD']) ?? '').trim().split(' ').slice(1);
  const want = j.pull_request.head?.sha;
  if (!want || (head !== want && !parents.includes(want))) return `the event names head ${String(want).slice(0, 12)}, which is not what is checked out`;
  if (j.pull_request.base?.sha === want) return 'the event names the head as its own base: there would be nothing to judge';
  return null;
}

export async function judge(tree: string, nodeModules: string | null, say: (s: string) => void = console.log): Promise<number> {
  const own = ownFiles();
  const bad = eventProblem(tree);
  if (bad) {
    say(`NOT RUN event: ${bad}`);
    return 1;
  }
  const base = deriveBase(tree);
  const verdicts: Record<string, State> = {};
  const lock = await check(tree, { base });
  verdicts['intent-lock'] = lock.state;
  for (const p of lock.problems) say(`  intent-lock: ${p}`);
  // The product's tests are run below, every one, sealed: the governed path need not run them twice.
  const sep = run(tree, base, 'HEAD', { nodeModules, replayProduct: false });
  verdicts['measure-separation'] = sep.state;
  for (const p of sep.problems) say(`  measure-separation: ${p}`);
  const suite = await judgeSuite(tree, base, 'HEAD', { nodeModules });
  verdicts['tests'] = suite.state;
  for (const p of suite.problems) say(`  tests: ${p}`);
  if (suite.notes[0]) say(`  tests: ${suite.notes[0]}`);
  const wf = scan(join(tree, '.github', 'workflows'));
  verdicts['unknown-state'] = wf === null ? 'not run' : wf.length ? 'fail' : 'pass';
  for (const f of wf ?? []) say(`  unknown-state: ${f.rule} ${f.workflow} ${f.where}: ${f.why}`);
  const rv = reviewState(tree, base);
  verdicts['review'] = rv.state;
  say(`  review: ${rv.why}`);
  const tampered = intactProblem(own, ownFiles());
  verdicts['judge-intact'] = tampered ? 'not run' : 'pass';
  if (tampered) say(`  judge-intact: ${tampered}`);
  const r = releasable(verdicts, ['intent-lock', 'measure-separation', 'tests', 'unknown-state', 'review', 'judge-intact']);
  for (const [k, v] of Object.entries(verdicts)) say(`${v === 'pass' ? 'pass   ' : v === 'fail' ? 'FAIL   ' : 'NOT RUN'} ${k}`);
  say(r.ok ? `judged against ${base?.slice(0, 12)}: releasable` : `judged against ${base?.slice(0, 12) ?? 'no base'}: not releasable (${r.why.join('; ')})`);
  return r.ok ? 0 : 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const i = process.argv.indexOf('--tree');
  const tree = resolve(i >= 0 ? process.argv[i + 1]! : fileURLToPath(new URL('../..', import.meta.url)));
  process.exit(await judge(tree, fileURLToPath(new URL('../node_modules', import.meta.url))));
}
