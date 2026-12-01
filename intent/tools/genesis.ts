/**
 * Genesis: the one act that installs the judge's roots of trust, performed once by the holder (intent/docs/genesis.md).
 *
 *   node tools/genesis.ts --check [REV]                         what genesis still lacks at REV (default HEAD)
 *   node tools/genesis.ts --sign-baseline --key FILE --by NAME  rewrite the intent record as locks the holder signs
 *
 * Before genesis, the base of every change has no judge, no intent record and no reviewer key, so every change is
 * NOT RUN: nothing it carries can be trusted, its own baseline least of all. After it, the base holds all three, and
 * every later change, a change to the fixtures included, is judged by the base's code against the base's record and
 * keys, and released when it passes and three families have reviewed it. No owner bypass is needed again.
 *
 * Signing happens on the holder's machine: this tool calls `ssh-keygen -Y sign -n zthr-intent` with the holder's key
 * file, one lock at a time (each entry's text names the hash of the one before, which includes its signature).
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { keysFrom } from '../src/governance/goalposts.ts';
import { showAt } from '../src/fixtures/git.ts';
import { LOG, peopleKeys, pending, products, record, signatureProblem } from '../src/fixtures/intent-lock.ts';
import { parseLog } from '../src/fixtures/record.ts';

/** The required check that runs the judge from the base, by the name GitHub gives it. */
export const PINNED_CHECK = 'Intent (pinned)';

/** The branches the factory's pull requests go into: each must require the pinned judge. */
export const FACTORY_BRANCHES = ['main', 'repair'];

/** What genesis still lacks at a commit: each item a sentence; none means genesis is complete there. */
export function genesisMissing(repo: string, rev = 'HEAD'): string[] {
  const missing: string[] = [];
  if (showAt(repo, rev, 'intent/tools/judge.ts') === null) missing.push('the judge (intent/tools/judge.ts) is not on the branch');
  const peopleText = showAt(repo, rev, 'control/people.json');
  const people = peopleKeys(peopleText);
  if (!people.size) missing.push('control/people.json lists no holder key');
  let j: { reviewers?: Record<string, string[]>; floor?: Record<string, string[]> } = {};
  try {
    j = JSON.parse(peopleText ?? '{}') as typeof j;
  } catch {
    missing.push('control/people.json cannot be read');
  }
  if (!Object.values(j.reviewers ?? {}).some((lines) => keysFrom(lines.join('\n')).length)) missing.push('control/people.json lists no reviewer key ("reviewers"): no review record can count');
  if (!Object.values(j.floor ?? {}).some((lines) => keysFrom(lines.join('\n')).length)) missing.push('control/people.json lists no floor key ("floor"): no floor acceptance can be verified');
  const log = showAt(repo, rev, LOG);
  if (log === null) missing.push(`there is no intent record (${LOG})`);
  else {
    const entries = parseLog(log);
    const unsigned = entries.filter((e, i) => signatureProblem(e, i ? entries[i - 1]!.hash : '0'.repeat(64), people) !== null);
    if (unsigned.length) missing.push(`${unsigned.length} of ${entries.length} intent record entries carry no holder signature that verifies`);
  }
  // The rules as control/live-rules.json keeps them: branches.<branch>.required_checks. Every branch that takes pull
  // requests must require the pinned judge, or a change can still edit the workflow that runs its judge.
  let rules: { branches?: Record<string, { pull_request?: boolean; required_checks?: string[] }> } = {};
  try {
    rules = JSON.parse(showAt(repo, rev, 'control/live-rules.json') ?? '{}') as typeof rules;
  } catch {
    /* reported below */
  }
  // The branches this factory's pull requests go into must be listed, whether or not the file lists them yet.
  for (const b of FACTORY_BRANCHES) if (!(rules.branches ?? {})[b]) missing.push(`control/live-rules.json does not list ${b}, a branch this factory's pull requests go into, so nothing requires "${PINNED_CHECK}" there`);
  const taking = Object.entries(rules.branches ?? {}).filter(([n, b]) => b.pull_request || FACTORY_BRANCHES.includes(n));
  const lacking = taking.filter(([, b]) => !(b.required_checks ?? []).some((c) => c.startsWith(PINNED_CHECK))).map(([n]) => n);
  if (!taking.length) missing.push(`control/live-rules.json names no branch that takes pull requests, so nothing requires "${PINNED_CHECK}"`);
  else if (lacking.length) missing.push(`control/live-rules.json does not require "${PINNED_CHECK}" on ${lacking.join(', ')}, so a change there can still edit the workflow that runs its judge`);
  return missing;
}

/** Sign with an SSH key file: what `ssh-keygen -Y sign -n <ns> -f <key>` prints for the text. */
export function sshSign(keyFile: string, namespace: string, text: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'zthr-genesis-'));
  try {
    const f = join(dir, 'text');
    writeFileSync(f, text);
    const r = spawnSync('ssh-keygen', ['-Y', 'sign', '-n', namespace, '-f', keyFile, f], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`ssh-keygen could not sign: ${r.stderr.trim()}`);
    return readFileSync(`${f}.sig`, 'utf8');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Rewrite the intent record as one lock per product, each signed by the holder, in order. */
export async function signBaseline(repo: string, by: string, sign: (text: string) => string, reason: string): Promise<number> {
  rmSync(join(repo, LOG), { force: true });
  const ps = products(repo);
  for (const p of ps) {
    const { text } = pending(repo, p, 'lock', reason);
    await record(repo, p, 'lock', reason, by, { by, signature: sign(text) });
  }
  return ps.length;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2);
  const flag = (n: string) => {
    const i = argv.indexOf(`--${n}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const repo = spawnSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).stdout.trim();
  if (argv.includes('--sign-baseline')) {
    const key = flag('key');
    const by = flag('by');
    if (!key || !by || !existsSync(key)) {
      console.error('usage: node tools/genesis.ts --sign-baseline --key <your SSH key file> --by <your name in control/people.json>');
      process.exit(2);
    }
    const n = await signBaseline(repo, by, (t) => sshSign(key, 'zthr-intent', t), flag('reason') ?? 'Genesis: the holder locks every product as it stands, read and signed.');
    console.log(`signed ${n} lock(s) into ${LOG}; commit it with your signature (git commit -S)`);
  } else {
    const rev = argv[argv.indexOf('--check') + 1] ?? 'HEAD';
    const missing = genesisMissing(repo, argv.includes('--check') && argv[argv.indexOf('--check') + 1] ? rev : 'HEAD');
    for (const m of missing) console.log(`missing: ${m}`);
    console.log(missing.length ? `genesis is not complete (${missing.length} missing)` : 'genesis is complete');
    process.exit(missing.length ? 1 : 0);
  }
}
