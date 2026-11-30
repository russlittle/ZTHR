/**
 * Locked intent (ZTHR Pattern 18; Intent Patterns 16, 17 and 19). A product's intent (its sources, answers, journeys,
 * people and options) belongs to its holder, not to whoever is changing the code. Each one is hash-locked, and every
 * lock, revision and reason goes into one append-only chained log (blocks/audit) at intent/factory/intent-lock.jsonl.
 *
 * The check fails when:
 *   - the chain is broken, or an anchor published for it is no longer in it;
 *   - the log was rewritten: at some commit it is not the log of the commit before, plus new lines at the end;
 *   - a product's intent does not hash to the last entry for it (an edit with no revision entry);
 *   - a commit changed a locked intent without appending that revision, with its reason, in the same commit;
 *   - a revision was authored by the author (model or session, read from the commit's trailers) that wrote the intent;
 *   - it cannot read the history it judges (a shallow clone): that is NOT RUN, which never passes.
 *
 * Every grade and every floor order cites the intent hash it was judged against; `citation` rejects one without it,
 * or with a hash that is not the product's locked intent.
 *
 * ```mermaid
 * flowchart LR
 *   S[ws/sources, answers, journeys, people, options] -->|sha256| H[intent hash]
 *   H --> C{equals the last entry<br/>for the product?}
 *   L[(intent-lock.jsonl<br/>chained by blocks/audit)] --> C
 *   L --> V{chain holds, every anchor in it,<br/>append-only at every commit}
 *   G[git history since the lock] --> R{every revision appended<br/>in its own commit, by<br/>another author than the writer}
 *   C & V & R -->|all hold| P[pass]
 *   C & V & R -->|any fails, or history unreadable| F[fail / NOT RUN]
 * ```
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { changedIn, describe, filesAt, git, identityOf, isShallow, parentsOf, sameAuthor, showAt, type Identity } from './git.ts';
import { auditOf, isPrefix, parseLog, verifyEntries, type Entry } from './record.ts';

/** The log, from the repository root. */
export const LOG = 'intent/factory/intent-lock.jsonl';
/** Tags that anchor the log's head. The anchors ruleset keeps refs/tags/zthr-ledger/* from being moved or deleted. */
export const ANCHOR_PREFIX = 'zthr-ledger/intent-lock-';

/** The parts of a workspace that are the holder's intent (Intent Pattern 16), beside the product's own intent.md. */
export const WS_PARTS = ['sources/', 'answers.json', 'journeys.json', 'people.json', 'options.json'] as const;

export interface Product {
  /** The product's folder, from the repository root. */
  readonly dir: string;
  /** Every path that is its intent, from the repository root; a directory ends in '/'. */
  readonly paths: readonly string[];
}

const isDir = (p: string) => existsSync(p) && statSync(p).isDirectory();
const subdirs = (p: string) => (isDir(p) ? readdirSync(p).filter((d) => !d.startsWith('.') && isDir(join(p, d))).sort() : []);

/**
 * The products whose intent is locked, found from the tree rather than listed by hand: every workspace (a folder with
 * ws/sources) under intent/factory/walks and intent/own-intent, and every built-in example under intent/examples.
 */
export function products(repo: string): Product[] {
  const out: Product[] = [];
  for (const base of ['intent/factory/walks', 'intent/own-intent'])
    for (const d of subdirs(join(repo, base))) {
      const dir = `${base}/${d}`;
      if (isDir(join(repo, dir, 'ws', 'sources'))) out.push({ dir, paths: [`${dir}/intent.md`, ...WS_PARTS.map((p) => `${dir}/ws/${p}`)] });
    }
  for (const d of subdirs(join(repo, 'intent/examples'))) {
    const dir = `intent/examples/${d}`;
    if (existsSync(join(repo, dir, 'intent.md'))) out.push({ dir, paths: [`${dir}/intent.md`, `${dir}/answers.json`] });
  }
  return out;
}

const sha = (s: string) => createHash('sha256').update(s).digest('hex');

/** The intent hash: every file of the intent, by path and content hash, in path order. */
export function hashOf(files: ReadonlyMap<string, string>, p: Product): { hash: string; files: Record<string, string> } {
  const inside = (f: string) => p.paths.some((x) => (x.endsWith('/') ? f.startsWith(x) : f === x));
  const picked = [...files.keys()].filter(inside).sort();
  const listed: Record<string, string> = {};
  for (const f of picked) listed[f.slice(p.dir.length + 1)] = sha(files.get(f)!);
  return { hash: sha(JSON.stringify(listed)), files: listed };
}

/** The product's intent hash now, in the working tree (rev null) or at a commit. */
export function intentHash(repo: string, p: Product, rev: string | null = null): { hash: string; files: Record<string, string> } | null {
  const files = filesAt(repo, rev, p.paths.map((x) => (x.endsWith('/') ? x.slice(0, -1) : x)));
  return files ? hashOf(files, p) : null;
}

/** The intent hash of an agent workspace folder (ws), with the product's intent.md beside it when there is one. */
export function workspaceHash(ws: string): string {
  const files = new Map<string, string>();
  const root = join(ws, '..');
  const add = (abs: string) => {
    if (existsSync(abs) && !isDir(abs)) files.set(relative(root, abs).split('\\').join('/'), readFileSync(abs, 'utf8'));
  };
  add(join(root, 'intent.md'));
  for (const part of WS_PARTS) {
    const abs = join(ws, part);
    if (part.endsWith('/')) {
      const walk = (d: string): void => {
        for (const f of isDir(d) ? readdirSync(d) : []) isDir(join(d, f)) ? walk(join(d, f)) : add(join(d, f));
      };
      walk(abs);
    } else add(abs);
  }
  const name = relative(join(root, '..'), root);
  return hashOf(
    new Map([...files].map(([k, v]) => [`${name}/${k}`, v])),
    { dir: name, paths: [`${name}/intent.md`, ...WS_PARTS.map((p) => `${name}/ws/${p}`)] },
  ).hash;
}

export type Action = 'lock' | 'revise' | 'retire';

/** The last entry for each product: what its intent must hash to now. */
export function locked(entries: readonly Entry[]): Map<string, Entry> {
  const m = new Map<string, Entry>();
  for (const e of entries) m.set(e.target, e);
  return m;
}

const hashIn = (e: Entry) => (e.detail as { hash?: string } | undefined)?.hash;

/** Record a lock, revision or retirement. Refused without a reason: every revision says why (Intent Pattern 10). */
export async function record(repo: string, p: Product, action: Action, reason: string, actor: string, now?: () => Date): Promise<Entry> {
  if (!reason.trim()) throw new Error('every lock, revision and retirement says why');
  const h = intentHash(repo, p);
  if (!h) throw new Error(`cannot read the intent of ${p.dir}`);
  const entries = existsSync(join(repo, LOG)) ? parseLog(readFileSync(join(repo, LOG), 'utf8')) : [];
  const last = locked(entries).get(p.dir);
  if (action === 'lock' && last && last.action !== 'retire') throw new Error(`${p.dir} is already locked; a change is a revision`);
  if (action !== 'lock' && !last) throw new Error(`${p.dir} has never been locked`);
  if (action === 'revise' && last && hashIn(last) === h.hash) throw new Error(`${p.dir} has not changed since its last entry`);
  return auditOf(join(repo, LOG), now).record({ actor, action, target: p.dir, reason, detail: { hash: h.hash, files: h.files } });
}

export interface Verdict {
  /** pass, fail, or not run: a check that could not read what it judges has not passed. */
  readonly state: 'pass' | 'fail' | 'not run';
  readonly problems: readonly string[];
  readonly notes: readonly string[];
}

/** The anchors published as tags: refs/tags/zthr-ledger/intent-lock-<n>, each message {"n":…, "hash":…}. */
export function anchors(repo: string): { n: number; hash: string; from: string }[] {
  const out = git(repo, ['for-each-ref', `refs/tags/${ANCHOR_PREFIX}*`, '--format=%(refname:short)%00%(contents)%00%00']) ?? '';
  return out
    .split('\0\0')
    .map((x) => x.replace(/^\n/, ''))
    .filter(Boolean)
    .map((x) => {
      const [name = '', msg = ''] = x.split('\0');
      try {
        const a = JSON.parse(msg.trim()) as { n: number; hash: string };
        return Number.isInteger(a.n) && typeof a.hash === 'string' ? { n: a.n, hash: a.hash, from: `tag ${name}` } : { n: Number.MAX_SAFE_INTEGER, hash: '', from: `tag ${name} (unreadable)` };
      } catch {
        return { n: Number.MAX_SAFE_INTEGER, hash: '', from: `tag ${name} (unreadable)` };
      }
    });
}

/** Publish the head as an annotated tag. Pushing it is the owner's or the pipeline's job; the ruleset keeps it. */
export function anchor(repo: string): { tag: string; n: number; hash: string } {
  const entries = parseLog(readFileSync(join(repo, LOG), 'utf8'));
  const last = entries.at(-1);
  if (!last) throw new Error('the log is empty');
  const tag = `${ANCHOR_PREFIX}${last.n}`;
  if (git(repo, ['-c', 'user.name=zthr intent lock', '-c', 'user.email=intent-lock@zthr.invalid', '-c', 'tag.gpgsign=false', 'tag', '-a', tag, '-m', JSON.stringify({ n: last.n, hash: last.hash })]) === null) throw new Error(`could not tag ${tag}`);
  return { tag, n: last.n, hash: last.hash };
}

const logAt = (repo: string, rev: string): Entry[] | null => {
  const t = showAt(repo, rev, LOG);
  if (t === null) return null;
  try {
    return parseLog(t);
  } catch {
    return [];
  }
};

/** Everything the check judges, in the working tree and through the history since the log began. */
export async function check(repo: string): Promise<Verdict> {
  const problems: string[] = [];
  const notes: string[] = [];
  const logPath = join(repo, LOG);
  if (!existsSync(logPath)) return { state: 'fail', problems: [`${LOG} is missing: no product's intent is locked`], notes };
  let entries: Entry[];
  try {
    entries = parseLog(readFileSync(logPath, 'utf8'));
  } catch (e) {
    return { state: 'fail', problems: [`${LOG} cannot be read: ${(e as Error).message}`], notes };
  }

  // The chain, and every head published for it.
  const tags = anchors(repo);
  const broken = await verifyEntries(entries, tags);
  if (broken) problems.push(`the chain does not hold: ${broken}`);
  notes.push(`${entries.length} entries; ${tags.length} anchor tag(s)`);

  // Every product's intent, as it stands, against its last entry.
  const ps = products(repo);
  const last = locked(entries);
  for (const p of ps) {
    const e = last.get(p.dir);
    const h = intentHash(repo, p);
    if (!h) problems.push(`${p.dir}: its intent cannot be read`);
    else if (!e || e.action === 'retire') problems.push(`${p.dir}: its intent is not locked`);
    else if (hashIn(e) !== h.hash) problems.push(`${p.dir}: its intent hashes to ${h.hash.slice(0, 12)}, but the log's last entry for it (n ${e.n}) says ${String(hashIn(e)).slice(0, 12)}: a revision lacks its entry`);
  }
  for (const [dir, e] of last) if (e.action !== 'retire' && !ps.some((p) => p.dir === dir)) problems.push(`${dir}: a locked intent was removed without a retirement entry`);

  // The history since the log began: append-only, every revision in its own commit, never by the intent's writer.
  if (isShallow(repo)) return { state: 'not run', problems: [...problems, 'NOT RUN: the clone is shallow, so the history of the locked intents cannot be judged'], notes };
  const tracked = git(repo, ['log', '--format=%H', '--diff-filter=A', '--', LOG]);
  if (tracked === null) return { state: 'not run', problems: [...problems, 'NOT RUN: git cannot read the history of the log'], notes };
  const intro = tracked.trim().split('\n').filter(Boolean).at(-1);
  if (!intro) notes.push('the log is not committed yet: its history is judged once it is');
  else problems.push(...history(repo, intro, ps));

  return { state: problems.length ? 'fail' : 'pass', problems, notes };
}

/** The history rules, from the commit that began the log to HEAD. */
export function history(repo: string, intro: string, ps: readonly Product[]): string[] {
  const problems: string[] = [];
  const since = git(repo, ['rev-list', '--reverse', `${intro}..HEAD`]);
  if (since === null) return ['NOT RUN: the commits since the log began cannot be listed'];
  const shas = [intro, ...since.split('\n').filter(Boolean)];
  const writers = new Map<string, Identity[]>();
  const writersOf = (p: Product, lockCommit: string): Identity[] => {
    const key = `${p.dir}@${lockCommit}`;
    if (!writers.has(key)) {
      const shasOf = (git(repo, ['log', '--format=%H', lockCommit, '--', ...p.paths.map((x) => (x.endsWith('/') ? x.slice(0, -1) : x))]) ?? '').split('\n').filter(Boolean);
      writers.set(key, [lockCommit, ...shasOf].map((s) => identityOf(repo, s)).filter((x): x is Identity => x !== null));
    }
    return writers.get(key)!;
  };
  const lockedAt = new Map<string, string>();
  for (const c of shas) {
    const parent = parentsOf(repo, c)[0];
    const after = logAt(repo, c) ?? [];
    const before = parent ? (logAt(repo, parent) ?? []) : [];
    if (!isPrefix(before, after)) problems.push(`${c.slice(0, 12)} rewrote the log: it is not the log before it with lines added at the end`);
    const added = after.slice(before.length);
    if (parentsOf(repo, c).length > 1) continue; // a merge is judged by its log above; its sides' commits by the rest
    for (const e of added) if (e.action === 'lock' && !lockedAt.has(e.target)) lockedAt.set(e.target, c);
    const changed = changedIn(repo, c) ?? [];
    const who = identityOf(repo, c);
    for (const p of ps) {
      const touches = changed.some((f) => p.paths.some((x) => (x.endsWith('/') ? f.startsWith(x) : f === x)));
      const revised = added.filter((e) => e.target === p.dir && e.action === 'revise');
      if (!touches && !revised.length) continue;
      const lockCommit = lockedAt.get(p.dir);
      if (!lockCommit || lockCommit === c) {
        if (touches && lockCommit === c) problems.push(`${c.slice(0, 12)} locked ${p.dir} in the same commit that changed it`);
        continue;
      }
      if (touches) {
        const h = intentHash(repo, p, c);
        if (!h || !added.some((e) => e.target === p.dir && e.action === 'revise' && hashIn(e) === h.hash && (e.reason ?? '').trim()))
          problems.push(`${c.slice(0, 12)} changed the locked intent of ${p.dir} without appending its revision (with a reason) in the same commit`);
      }
      if (who) {
        for (const w of writersOf(p, lockCommit)) {
          const same = sameAuthor(who, w);
          if (same) {
            problems.push(`${c.slice(0, 12)} revised ${p.dir} as ${same}, which wrote the intent: the model that wrote an intent may not change it (${describe(who)})`);
            break;
          }
        }
      }
    }
  }
  return problems;
}

/** A grade or floor order, as it must cite its intent. */
export interface Cited {
  readonly product: string;
  readonly intent?: string;
}

/** Null when the record cites the product's locked intent hash; otherwise why it is rejected. */
export function citation(r: Cited, entries: readonly Entry[]): string | null {
  if (!r.intent || !/^[0-9a-f]{64}$/.test(r.intent)) return `${r.product}: it cites no intent hash, so nothing says what it was judged against`;
  const e = locked(entries).get(r.product);
  if (!e || e.action === 'retire') return `${r.product}: its intent is not locked`;
  if (hashIn(e) !== r.intent) return `${r.product}: it was judged against intent ${r.intent.slice(0, 12)}, not the locked ${String(hashIn(e)).slice(0, 12)}`;
  return null;
}
