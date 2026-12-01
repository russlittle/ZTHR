/**
 * The proven gates: every structural gate the intent factory relies on, run on this tree, with its proof. A gate
 * counts only while its planted defects still make it fail, so each gate names the tests that plant them, and how
 * many there must be at least: a proof that matches no test, or fewer than it did, fails the run instead of passing
 * quietly. Gates with a check of their own (the secret scan) run it on the tree as well.
 *
 *   npm run gates                    every gate, its check and its proof; exits 1 on any failure
 *   npm run gates -- --only ledger   one gate
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface Gate {
  readonly id: string;
  readonly what: string;
  /** A command run on the tree from the intent folder; it must exit 0. */
  readonly check?: readonly string[];
  /** The tests that plant this gate's defects, by file and test-name pattern, and how many there must be at least. */
  readonly proof: { readonly file: string; readonly pattern: string; readonly min: number };
  /** How long its check may take on a GitHub runner before it is NOT RUN (default ten minutes). */
  readonly budgetMinutes?: number;
}

export const GATES: readonly Gate[] = [
  { id: 'secrets', what: 'No credential in the files or the history; the history is read from git without writing it to disk, and a shallow clone, or a history that cannot be read, is NOT RUN, never a pass', check: ['node', 'tools/secret-scan.ts'], proof: { file: 'test/secret-scan.test.ts', pattern: 'caught', min: 3 } },
  { id: 'person-only', what: 'What only a person does has no agent tool', proof: { file: 'test/agents.test.ts', pattern: 'what only a person does has no tool', min: 1 } },
  { id: 'person-acts', what: 'A person’s act is that person’s SSH signature over the exact act; a name is not enough', proof: { file: 'test/person-acts.test.ts', pattern: '^planted', min: 5 } },
  { id: 'admission', what: 'Admission counts two families bound to the model calls their verdicts came from', proof: { file: 'test/admission-evidence.test.ts', pattern: '^planted', min: 4 } },
  { id: 'ledger', what: 'The ledger is keyed, and checked against its published anchors', proof: { file: 'test/ledger-anchors.test.ts', pattern: '^planted', min: 3 } },
  { id: 'goalposts', what: 'Locked intent, people and floors change only in a commit a person signed; fails closed', proof: { file: 'test/goalposts.test.ts', pattern: '^planted', min: 5 } },
  { id: 'live-rules', what: 'GitHub’s live branch rules match the committed expectation', proof: { file: 'test/live-rules.test.ts', pattern: '^planted', min: 3 } },
  { id: 'stop-the-line', what: 'A red required check stops new work on its branch until the fix names it', proof: { file: 'test/stop-line.test.ts', pattern: '^planted', min: 1 } },
  { id: 'intent-lock', what: 'Every file of every product folder (any folder with a workspace marker, whatever it is called; readings and releases included) is hash-locked in a chained log; judged against the base, the base’s record is trusted and every entry the change adds carries its holder’s SSH signature (keys from control/people.json at the base), or is a Class II release under the holder’s signed delegation that is Class II on meaning: file by file and field by field, only a tolerance tightened (its range, and its words stating the tighter bound), a mark raised, a ratchet floor tightened, notes, examples and tests added; a statement, balloon, forbidden outcome, journey, file or other field removed, reworded, loosened or added is Class I; every commit the change brings, side histories and merges included, is judged; a base with no record is NOT RUN until genesis', check: ['node', 'tools/intent-lock.ts'], proof: { file: 'test/intent-lock.test.ts', pattern: '^planted', min: 27 } },
  { id: 'measure-separation', what: 'A measure never changes with the product it measures, and never weakens: a changed test is run old against new with defects planted at random in everything either version imports (a timed-out or unbelievable planted run is unknown, never a catch), random decoys, assertions newly put under a condition are weaker; a new test must catch a planted defect and fail on no decoy; defects planted in the changed lines of the product must each be caught; the product’s base tests run on every product change; type-checker suppressions found by TypeScript’s own scanner; the capability allow-list on what the product and its tests add; a moved expectation of a test that encodes a locked intent needs the holder’s signature (Class I), any other the admitted three-family review (Class II); the judge’s own workflows need the holder’s signature', check: ['node', 'tools/measure-separation.ts'], proof: { file: 'test/measure-separation.test.ts', pattern: '^planted', min: 38 }, budgetMinutes: 45 },
  { id: 'floor', what: 'The floor library (no production caller on this branch; the crew dispatcher is the live path): every file a worker touches, ignored ones too, inside its order, looked at again after judging; the part and its tests may add no reach into the process they are tested in; tests run sealed; every declaration of the part has a planted defect caught, random decoys from the real operators caught by none; a chained log whose entries carry the floor runner’s signature, verified against its key', proof: { file: 'test/floor.test.ts', pattern: '^planted', min: 22 } },
  { id: 'unknown-state', what: 'Every workflow, simulated, local composite actions inlined: with any setting it reads missing (any case of the context name, through the API, gated jobs and reusable calls included), the run ends red unless the setting is listed as optional; a setting a condition reads (vars, secrets, fromJSON, env), missing or set to any value the condition compares, may not skip everything that reads it while the run ends green; a script the workflow runs, from the repository or inline, that reads a setting through the API (its path split or encoded included) cannot be judged; a job-level continue-on-error that is not plainly false is soft; a workflow that reads the whole vars or secrets context, or calls one from outside the repository, cannot be judged and fails', check: ['node', 'tools/unknown-state.ts', '--only', 'NOT RUN'], proof: { file: 'test/unknown-state.test.ts', pattern: '^planted', min: 18 } },
  { id: 'mutation-ratchet', what: 'Every workflow, simulated: in a job that touches certificates, anything written to the workspace counts as laid, and anything that can publish waits for the workspace’s own ratchet, started plainly (no option before it; no NODE_OPTIONS, PATH, GITHUB_PATH, BASH_ENV, ENV, LD_PRELOAD, LD_LIBRARY_PATH or NODE_PATH touched before it), to pass since; each ratchet run in turn is made to fail, ending 124 under timeout, and no publish may follow; a ratchet sent to the background is never a pass', check: ['node', 'tools/unknown-state.ts', '--only', 'RATCHET'], proof: { file: 'test/mutation-ratchet.test.ts', pattern: '^planted', min: 18 } },
  { id: 'capability', what: 'An allow-list over what a change adds to the product and its tests: relative modules with no query or fragment, a fixed list of Node modules and the package’s dependencies, re-exports judged alike, no URL modules; a fixed list of built-ins, only called, constructed or read through a member not on the banned list, never aliased, assigned or Object.assign’d; no constructor, prototype or other banned member, plainly, as a string or folded from strings; no computed member of a built-in, an import, the process or a function in place; process only for read-only facts outside the canonical entry-point guard, read by its AST; children only plain git with a listed subcommand, ssh-keygen or Node given a file, keeping the run’s environment; in a test, never the source of what it imports', proof: { file: 'test/capability.test.ts', pattern: '^planted', min: 16 } },
  { id: 'judge', what: 'The change is judged by the base’s own judge: the event checked against what is checked out; every test file run sealed under Node’s permission model, events on their own pipe, written and HMAC-signed in the loader with built-ins taken before any test or product loads, the exit code read and never trusted, URL modules refused, a defect planted in the file whatever names it, V8 flags and code-given workers refused, children through shims (git with no hooks or unlisted configuration, no npm, Node under the permission model); no fewer tests or assertion sites than the base; a review counts only signed with a reviewer key the base lists, for this change’s base, by a reviewer on the base, read from the review-records branch; review starts on every pull request', proof: { file: 'test/judge.test.ts', pattern: '^planted', min: 19 } },
];

export interface GateResult {
  readonly id: string;
  readonly ok: boolean;
  readonly passed: number;
  readonly why: string;
}

/** The proof's tests, by title, read from the file: what the pattern must still match. */
export const proofTitles = (root: string, g: Gate): string[] => {
  const p = join(root, g.proof.file);
  if (!existsSync(p)) return [];
  const re = new RegExp(g.proof.pattern);
  return [...readFileSync(p, 'utf8').matchAll(/^test\(\s*'((?:[^'\\]|\\.)*)'/gm)].map((m) => m[1]!).filter((t) => re.test(t));
};

/** Run one gate: its check, then its proof. */
export function runGate(root: string, g: Gate): GateResult {
  if (g.check) {
    const budget = g.budgetMinutes ?? 10;
    const c = spawnSync(g.check[0]!, g.check.slice(1), { cwd: root, encoding: 'utf8', timeout: budget * 60_000 });
    if (c.error || c.signal) return { id: g.id, ok: false, passed: 0, why: `its check did not finish within its ${budget}-minute budget: NOT RUN` };
    if (c.status !== 0) return { id: g.id, ok: false, passed: 0, why: `its check failed: ${`${c.stdout}\n${c.stderr}`.trim().split('\n').slice(-3).join(' / ')}` };
  }
  const titles = proofTitles(root, g);
  if (titles.length < g.proof.min) return { id: g.id, ok: false, passed: 0, why: `its proof has ${titles.length} planted test(s) in ${g.proof.file}, fewer than the ${g.proof.min} it must keep` };
  // A runner started from inside another test run reports to its parent instead of printing; this one must print.
  const { NODE_TEST_CONTEXT: _parent, ...env } = process.env;
  const r = spawnSync(process.execPath, ['--test', '--test-reporter=tap', `--test-name-pattern=${g.proof.pattern}`, g.proof.file], { cwd: root, encoding: 'utf8', timeout: 10 * 60_000, env });
  const count = (k: string) => Number(new RegExp(`^# ${k} (\\d+)$`, 'm').exec(r.stdout)?.[1] ?? 'NaN');
  const [pass, fail] = [count('pass'), count('fail')];
  if (r.status !== 0 || fail !== 0) return { id: g.id, ok: false, passed: Number.isNaN(pass) ? 0 : pass, why: `its proof failed: ${Number.isNaN(fail) ? 'the test run did not report' : `${fail} planted test(s) failed`}` };
  if (!(pass >= g.proof.min)) return { id: g.id, ok: false, passed: Number.isNaN(pass) ? 0 : pass, why: `its proof ran ${Number.isNaN(pass) ? 'no' : pass} planted test(s), fewer than ${g.proof.min}` };
  return { id: g.id, ok: true, passed: pass, why: `${pass} planted defect test(s) refused` };
}

export function runGates(root: string, gates: readonly Gate[] = GATES, say: (s: string) => void = console.log): number {
  let failed = 0;
  for (const g of gates) {
    const r = runGate(root, g);
    if (!r.ok) failed++;
    say(`${r.ok ? 'proven ' : 'FAILED '} ${g.id.padEnd(14)} ${g.what}: ${r.why}`);
  }
  say(failed ? `${failed} of ${gates.length} gate(s) failed` : `all ${gates.length} gates proven`);
  return failed ? 1 : 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const i = process.argv.indexOf('--only');
  const only = i >= 0 ? process.argv[i + 1] : undefined;
  const gates = only ? GATES.filter((g) => g.id === only) : GATES;
  if (!gates.length) {
    console.error(`no gate ${only ?? ''}; the gates are ${GATES.map((g) => g.id).join(', ')}`);
    process.exit(2);
  }
  process.exit(runGates(fileURLToPath(new URL('..', import.meta.url)), gates));
}
