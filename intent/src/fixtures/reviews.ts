/**
 * Review records as evidence (ZTHR Pattern 21): a three-family review counts only signed with a reviewer key the base
 * lists, for this change's base, by reviewer code already on the base. Records are read from where the review
 * workflow writes them (the review-records branch) and from the change's own tree; where a record sits does not
 * matter, since only its signature makes it evidence.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { keysFrom } from '../governance/goalposts.ts';
import { verify as verifySsh, type PublicKey } from '../governance/sshsig.ts';
import { git, showAt } from './git.ts';
import type { State } from './verdict.ts';

export const REVIEWS = 'intent/factory/reviews';

/** Where the review workflow commits its records: a branch of their own, fetched beside the change. */
export const RECORD_REFS = ['refs/remotes/origin/review-records', 'refs/heads/review-records'] as const;

/** Every review record the judge can see: in the change's tree, and on the records branch, each with its signature. */
export function reviewRecords(tree: string): { name: string; text: string; sig: string | null }[] {
  const out: { name: string; text: string; sig: string | null }[] = [];
  const dir = join(tree, REVIEWS);
  for (const f of existsSync(dir) ? readdirSync(dir).filter((x) => x.endsWith('.json')) : []) out.push({ name: f, text: readFileSync(join(dir, f), 'utf8'), sig: existsSync(join(dir, `${f}.sig`)) ? readFileSync(join(dir, `${f}.sig`), 'utf8') : null });
  for (const ref of RECORD_REFS) {
    if (git(tree, ['rev-parse', '-q', '--verify', `${ref}^{commit}`]) === null) continue;
    const names = (git(tree, ['ls-tree', '--name-only', `${ref}:${REVIEWS}`]) ?? '').split('\n').filter((x) => x.endsWith('.json'));
    for (const f of names) {
      const text = showAt(tree, ref, `${REVIEWS}/${f}`);
      if (text !== null) out.push({ name: `${ref.replace(/^refs\/(remotes\/origin|heads)\//, '')}:${f}`, text, sig: showAt(tree, ref, `${REVIEWS}/${f}.sig`) });
    }
  }
  return out;
}

/** The keys whose signature makes a review record evidence: control/people.json at the base, "reviewers". */
export function reviewerKeys(tree: string, base: string | null): PublicKey[] {
  const text = base ? showAt(tree, base, 'control/people.json') : null;
  if (!text) return [];
  try {
    const j = JSON.parse(text) as { reviewers?: Record<string, string[]> };
    return Object.values(j.reviewers ?? {}).flatMap((lines) => keysFrom(lines.join('\n')));
  } catch {
    return [];
  }
}

/**
 * Whether a three-family review admitted this head. A record counts only when it is signed (namespace zthr-review)
 * by a reviewer key listed at the base, names the tree of the commit it reviewed, and nothing but review records has
 * changed since that commit; and when, inside what was signed, it names this change's base (the merge-base the judge
 * works out) and a reviewer commit that is already on the base, so a change can choose neither what it was compared
 * against nor the code that reviewed it. A record the change wrote itself, unsigned or signed by any other key, is
 * ignored. No counting record is NOT RUN.
 */
export function reviewState(tree: string, base: string | null): { state: State; why: string } {
  const keys = reviewerKeys(tree, base);
  if (!keys.length) return { state: 'not run', why: 'no reviewer key is listed in control/people.json ("reviewers") at the base, so no review record can count' };
  const ignored: string[] = [];
  for (const { name: f, text, sig } of reviewRecords(tree)) {
    if (sig === null) {
      ignored.push(`${f}: unsigned`);
      continue;
    }
    const v = verifySsh(text, sig, 'zthr-review', keys);
    if (!v.ok) {
      ignored.push(`${f}: ${v.why}`);
      continue;
    }
    let r: { sha?: string; tree?: string; admitted?: boolean; families?: string[]; base?: string; reviewer?: string };
    try {
      r = JSON.parse(text) as typeof r;
    } catch {
      continue;
    }
    if (!r.sha || r.admitted !== true || new Set(r.families ?? []).size < 3) continue;
    const mb = base ? git(tree, ['merge-base', base, 'HEAD'])?.trim() : undefined;
    if (!r.base || !mb || r.base !== mb) {
      ignored.push(`${f}: reviewed against ${String(r.base ?? 'no base').slice(0, 12)}, not this change's base ${String(mb).slice(0, 12)}`);
      continue;
    }
    if (!r.reviewer || git(tree, ['merge-base', '--is-ancestor', r.reviewer, base!]) === null) {
      ignored.push(`${f}: its reviewer ${String(r.reviewer ?? 'unnamed').slice(0, 12)} is not code already on the base, so the change may have chosen it`);
      continue;
    }
    if (git(tree, ['rev-parse', `${r.sha}^{tree}`])?.trim() !== r.tree) {
      ignored.push(`${f}: names a tree that is not its commit's`);
      continue;
    }
    const diff = git(tree, ['diff', '--name-only', r.sha, 'HEAD']);
    if (diff === null) continue;
    if (diff.split('\n').filter(Boolean).every((p) => p.startsWith(`${REVIEWS}/`))) return { state: 'pass', why: `admitted by ${r.families!.join(', ')} at ${r.sha.slice(0, 12)}, signed by ${v.key.fingerprint}` };
  }
  return { state: 'not run', why: `no signed, admitted three-family review record covers this head${ignored.length ? ` (ignored: ${ignored.slice(0, 3).join('; ')})` : ''}` };
}

