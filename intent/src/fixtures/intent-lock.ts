/**
 * Locked intent (ZTHR Pattern 18; Intent Patterns 16, 17 and 19). A product's intent (its sources, answers, journeys,
 * people and options) belongs to its holder, not to whoever is changing the code. Each one is hash-locked, and every
 * lock, revision, retirement and reason goes into one append-only chained log (blocks/audit) at
 * intent/factory/intent-lock.jsonl.
 *
 * Authority comes from a signature, not from what a commit says about itself: every revision and retirement, and
 * every lock after the log's first commit, carries an SSH signature by a person listed with keys in
 * control/people.json as it stands at the base of the change (a person-signed file). An agent holds no such key, so
 * whatever trailers it writes or leaves out, it cannot revise, retire or newly lock an intent. As a second line, a
 * commit whose trailers name the model or session that wrote the intent may not carry a revision of it.
 *
 * The check fails when:
 *   - the chain is broken, or a published anchor tag is no longer in it;
 *   - the log was rewritten: at some commit (merges included) it is not the log before it plus lines at the end;
 *   - a product's intent does not hash to the last entry for it, or a product has no entry at all;
 *   - a commit changed a locked intent without appending its revision in the same commit;
 *   - an entry that needs a person's signature lacks one that verifies;
 *   - a locked product is gone without a signed retirement, or a retired one is still there;
 *   - it cannot judge: a shallow clone, a log with uncommitted lines, no person's key: NOT RUN, which never passes.
 *
 * What it does not claim: the chain is a plain hash chain (blocks/audit), not keyed. Unsigned entries are the
 * baseline written with the log; they are protected by the branch's history (no force-push), and by any
 * zthr-ledger/intent-lock-<n> tag published for the head, which the anchors ruleset keeps from moving.
 *
 * ```mermaid
 * flowchart LR
 *   S[ws/sources, answers, journeys, people, options] -->|sha256| H[intent hash]
 *   H --> C{equals the last entry<br/>for the product?}
 *   L[(intent-lock.jsonl)] --> C
 *   L --> V{chain holds, append-only<br/>at every commit}
 *   K[control/people.json at the base] --> G{revision signed<br/>by a listed person?}
 *   L --> G
 *   C & V & G -->|all hold| P[pass]
 *   C & V & G -->|any fails, or cannot be judged| F[fail / NOT RUN]
 * ```
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { keysFrom } from '../governance/goalposts.ts';
import { verify as verifySsh, type PublicKey } from '../governance/sshsig.ts';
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

/**
 * The products whose intent is locked, found from what the repository tracks rather than listed by hand: every
 * folder holding a workspace part (ws/sources, ws/answers.json, ws/journeys.json, ws/people.json, ws/options.json),
 * every folder under intent/factory/walks or intent/own-intent with an intent.md, and every built-in example under
 * intent/examples.
 */
export function products(repo: string): Product[] {
  const tracked = (git(repo, ['ls-files', '-co', '--exclude-standard']) ?? '').split('\n').filter(Boolean);
  const dirs = new Set<string>();
  const examples = new Set<string>();
  for (const f of tracked) {
    const ws = /^(.+?)\/ws\/(?:sources\/|answers\.json$|journeys\.json$|people\.json$|options\.json$)/.exec(f);
    if (ws && !ws[1]!.includes('node_modules')) dirs.add(ws[1]!);
    const walk = /^(intent\/(?:factory\/walks|own-intent)\/[^/]+)\/intent\.md$/.exec(f);
    if (walk) dirs.add(walk[1]!);
    const ex = /^(intent\/examples\/[^/]+)\/intent\.md$/.exec(f);
    if (ex) examples.add(ex[1]!);
  }
  return [
    ...[...dirs].sort().map((dir) => ({ dir, paths: [`${dir}/intent.md`, ...WS_PARTS.map((p) => `${dir}/ws/${p}`)] })),
    ...[...examples].filter((d) => !dirs.has(d)).sort().map((dir) => ({ dir, paths: [`${dir}/intent.md`, `${dir}/answers.json`] })),
  ];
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

/** The text a person signs for an entry: what, which product, which intent, why, and the head it follows. */
export const entryText = (action: Action, target: string, hash: string, reason: string, prev: string) => `zthr intent record\naction: ${action}\ntarget: ${target}\nhash: ${hash}\nreason: ${reason}\nprev: ${prev}\n`;
export const NAMESPACE = 'zthr-intent';

/** The entry a person would sign now: its text, for `ssh-keygen -Y sign -n zthr-intent`. */
export function pending(repo: string, p: Product, action: Action, reason: string): { text: string; hash: string; prev: string } {
  const h = intentHash(repo, p);
  if (!h) throw new Error(`cannot read the intent of ${p.dir}`);
  const entries = existsSync(join(repo, LOG)) ? parseLog(readFileSync(join(repo, LOG), 'utf8')) : [];
  const prev = entries.at(-1)?.hash ?? '0'.repeat(64);
  return { text: entryText(action, p.dir, h.hash, reason, prev), hash: h.hash, prev };
}

/**
 * Record a lock, revision or retirement. Refused without a reason (Intent Pattern 10). A revision or retirement,
 * and a lock after the baseline, carries `by` and `signature` (the person's SSH signature over `pending(...).text`);
 * the check refuses any that does not verify.
 */
export async function record(repo: string, p: Product, action: Action, reason: string, actor: string, o: { by?: string; signature?: string; now?: () => Date } = {}): Promise<Entry> {
  if (!reason.trim()) throw new Error('every lock, revision and retirement says why');
  const h = intentHash(repo, p);
  if (!h) throw new Error(`cannot read the intent of ${p.dir}`);
  const entries = existsSync(join(repo, LOG)) ? parseLog(readFileSync(join(repo, LOG), 'utf8')) : [];
  const last = locked(entries).get(p.dir);
  if (action === 'lock' && last && last.action !== 'retire') throw new Error(`${p.dir} is already locked; a change is a revision`);
  if (action !== 'lock' && !last) throw new Error(`${p.dir} has never been locked`);
  if (action === 'revise' && last && hashIn(last) === h.hash) throw new Error(`${p.dir} has not changed since its last entry`);
  const signed = o.by && o.signature ? { by: o.by, signature: o.signature } : {};
  return auditOf(join(repo, LOG), o.now).record({ actor, action, target: p.dir, reason, detail: { hash: h.hash, files: h.files, ...signed } });
}

/** People and their keys, from a people file's text ({ "keys": { name: [lines] } }). */
export function peopleKeys(text: string | null): Map<string, PublicKey[]> {
  const m = new Map<string, PublicKey[]>();
  if (!text) return m;
  try {
    const j = JSON.parse(text) as { keys?: Record<string, string[]> };
    for (const [name, lines] of Object.entries(j.keys ?? {})) m.set(name, keysFrom(lines.join('\n')));
  } catch {
    /* no people */
  }
  return m;
}

/** Null when the entry carries a person's signature over exactly what it records; otherwise why not. */
export function signatureProblem(e: Entry, prev: string, people: Map<string, PublicKey[]>): string | null {
  const d = (e.detail ?? {}) as { hash?: string; by?: string; signature?: string };
  if (!d.by || !d.signature) return 'it carries no person’s signature';
  const keys = people.get(d.by);
  if (!keys?.length) return `${d.by} is not a person with a key in control/people.json at the base`;
  const v = verifySsh(entryText(e.action as Action, e.target, d.hash ?? '', e.reason ?? '', prev), d.signature, NAMESPACE, keys);
  return v.ok ? null : `its signature does not verify: ${v.why}`;
}

/** Whether the base's record holds a signed revision whose entry hash is `entryHash` (cited by a moved datum). */
export function signedRevisionIn(repo: string, base: string, entryHash: string): boolean {
  const t = showAt(repo, base, LOG);
  if (!t) return false;
  const entries = parseLog(t);
  const i = entries.findIndex((e) => e.hash === entryHash);
  if (i < 0 || entries[i]!.action !== 'revise') return false;
  return signatureProblem(entries[i]!, i ? entries[i - 1]!.hash : '0'.repeat(64), peopleKeys(showAt(repo, base, 'control/people.json'))) === null;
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

export interface CheckOptions {
  /** The base of the change: whose control/people.json says who may sign. */
  readonly base?: string | null;
}

/** Everything the check judges, in the working tree and through the history since the log began. */
export async function check(repo: string, o: CheckOptions = {}): Promise<Verdict> {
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
  if (isShallow(repo)) return { state: 'not run', problems: ['NOT RUN: the clone is shallow, so the history of the locked intents cannot be judged'], notes };
  const tracked = git(repo, ['log', '--format=%H', '--diff-filter=A', '--', LOG]);
  if (tracked === null) return { state: 'not run', problems: ['NOT RUN: git cannot read the history of the log'], notes };
  const intro = tracked.trim().split('\n').filter(Boolean).at(-1);
  if (!intro || git(repo, ['diff', '--quiet', 'HEAD', '--', LOG]) === null) return { state: 'not run', problems: ['NOT RUN: the log has lines not yet committed, so what they record cannot be judged against history'], notes };

  // The chain, and every head published for it.
  const tags = anchors(repo);
  const broken = await verifyEntries(entries, tags);
  if (broken) problems.push(`the chain does not hold: ${broken}`);
  notes.push(`${entries.length} entries; ${tags.length} anchor tag(s)`);

  // Who may sign: the people file as it stands at the base, never as the change leaves it.
  const keysAt = o.base ?? intro;
  const people = peopleKeys(showAt(repo, keysAt, 'control/people.json'));
  const baseline = new Set((logAt(repo, intro) ?? []).map((e) => e.hash));
  for (const [i, e] of entries.entries()) {
    const needs = e.action !== 'lock' || !baseline.has(e.hash);
    if (!needs) continue;
    if (!people.size) {
      problems.push(`NOT RUN: entry ${e.n} (${e.action} ${e.target}) needs a person's signature, and control/people.json at ${keysAt.slice(0, 12)} lists no key`);
      continue;
    }
    const why = signatureProblem(e, i ? entries[i - 1]!.hash : '0'.repeat(64), people);
    if (why) problems.push(`entry ${e.n} (${e.action} ${e.target}, by ${e.actor}): ${why}; only the intent's holder revises, retires or newly locks it`);
  }
  const unsigned = entries.filter((e) => e.action === 'lock' && baseline.has(e.hash) && !(e.detail as { signature?: string } | undefined)?.signature).length;
  if (unsigned) notes.push(`${unsigned} baseline lock(s) written with the log carry no holder's signature`);

  // Every product's intent, as it stands, against its last entry.
  const ps = products(repo);
  const last = locked(entries);
  for (const p of ps) {
    const e = last.get(p.dir);
    const h = intentHash(repo, p);
    if (!h) problems.push(`${p.dir}: its intent cannot be read`);
    else if (!e) problems.push(`${p.dir}: its intent is not locked`);
    else if (e.action === 'retire') problems.push(`${p.dir}: it was retired, and is still here`);
    else if (hashIn(e) !== h.hash) problems.push(`${p.dir}: its intent hashes to ${h.hash.slice(0, 12)}, but the log's last entry for it (n ${e.n}) says ${String(hashIn(e)).slice(0, 12)}: a revision lacks its entry`);
  }
  for (const [dir, e] of last) if (e.action !== 'retire' && !ps.some((p) => p.dir === dir)) problems.push(`${dir}: a locked intent was removed without a retirement entry`);

  problems.push(...history(repo, intro, ps));
  const notRun = problems.some((x) => x.startsWith('NOT RUN'));
  return { state: notRun ? 'not run' : problems.length ? 'fail' : 'pass', problems, notes };
}

/** The history rules, from the commit that began the log to HEAD, every commit (a merge against its first parent). */
export function history(repo: string, intro: string, ps: readonly Product[]): string[] {
  const problems: string[] = [];
  const since = git(repo, ['rev-list', '--reverse', '--topo-order', `${intro}..HEAD`]);
  if (since === null) return ['NOT RUN: the commits since the log began cannot be listed'];
  const shas = [intro, ...since.split('\n').filter(Boolean)];
  const writers = new Map<string, Identity[]>();
  const writersOf = (p: Product, lockCommit: string): Identity[] => {
    const key = `${p.dir}@${lockCommit}`;
    if (!writers.has(key)) {
      const shasOf = (git(repo, ['log', '--format=%H', lockCommit, '--', ...p.paths.map((x) => (x.endsWith('/') ? x.slice(0, -1) : x))]) ?? '').split('\n').filter(Boolean);
      writers.set(key, shasOf.map((x) => identityOf(repo, x)).filter((x): x is Identity => x !== null));
    }
    return writers.get(key)!;
  };
  const lockedAt = new Map<string, string>();
  for (const c of shas) {
    const parent = parentsOf(repo, c)[0];
    const after = logAt(repo, c) ?? [];
    const before = parent ? (logAt(repo, parent) ?? []) : [];
    const subject = (git(repo, ['log', '-1', '--format=%s', c]) ?? '').trim().slice(0, 80);
    const at = `${c.slice(0, 12)} "${subject}"`;
    if (!isPrefix(before, after)) problems.push(`${at} rewrote the log: it is not the log before it with lines added at the end`);
    const added = after.slice(before.length);
    for (const e of added) if (e.action === 'lock' && !lockedAt.has(e.target)) lockedAt.set(e.target, c);
    const changed = parent ? ((git(repo, ['diff', '--name-only', '--no-renames', parent, c]) ?? '').split('\n').filter(Boolean)) : (changedIn(repo, c) ?? []);
    const who = identityOf(repo, c);
    for (const p of ps) {
      const touches = changed.some((f) => p.paths.some((x) => (x.endsWith('/') ? f.startsWith(x) : f === x)));
      const revised = added.filter((e) => e.target === p.dir && e.action === 'revise');
      if (!touches && !revised.length) continue;
      const lockCommit = lockedAt.get(p.dir);
      if (!lockCommit || lockCommit === c) {
        if (touches && lockCommit === c && c !== intro) problems.push(`${at} locked ${p.dir} in the same commit that changed it`);
        continue;
      }
      if (touches) {
        const h = intentHash(repo, p, c);
        if (!h || !added.some((e) => e.target === p.dir && (e.action === 'revise' || e.action === 'retire') && (e.action === 'retire' || hashIn(e) === h.hash) && (e.reason ?? '').trim()))
          problems.push(`${at} changed the locked intent of ${p.dir} without appending its revision (with a reason, signed by its holder) in the same commit`);
      }
      if (who && (touches || revised.length)) {
        for (const w of writersOf(p, lockCommit)) {
          const same = sameAuthor(who, w);
          if (same) {
            problems.push(`${at} revised ${p.dir} as ${same}, which wrote the intent: the model that wrote an intent may not change it (${describe(who)})`);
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
