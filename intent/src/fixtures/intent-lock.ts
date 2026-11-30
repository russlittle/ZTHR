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
export const LOG = 'intent/factory/intent-lock/record.jsonl';
/** Tags that anchor the log's head. The anchors ruleset keeps refs/tags/zthr-ledger/* from being moved or deleted. */
export const ANCHOR_PREFIX = 'zthr-ledger/intent-lock-';

/** The parts of a workspace whose presence makes a folder a product (the holder's intent lives there). */
export const WS_PARTS = ['sources/', 'answers.json', 'journeys.json', 'people.json', 'options.json'] as const;

/**
 * What in a product folder is not the holder's to sign: the agents' own chained ledger (ws/agents, verified by its
 * own keyed chain), and new model readings (ws/readings: a reading may be added, never changed or removed).
 * Everything else under the folder is locked: default-deny, not a list of what to lock.
 */
export const FACTORY_OWNED = ['ws/agents/'] as const;
export const ADD_ONLY = ['ws/readings/'] as const;

export interface Product {
  /** The product's folder, from the repository root. Every file under it is its intent, but what FACTORY_OWNED and ADD_ONLY name. */
  readonly dir: string;
  readonly paths: readonly string[];
}

const isDir = (p: string) => existsSync(p) && statSync(p).isDirectory();
/** A path inside a test folder: test data, not a product, however it is laid out. */
export const inTestFolder = (p: string) => /(^|\/)(test|tests|__tests__)\//.test(p);

/**
 * The products whose intent is locked, found from what the repository tracks: every folder holding a workspace part,
 * every folder under intent/factory/walks or intent/own-intent, and every example under intent/examples. Test data
 * (anything inside a test folder) is not a product.
 */
export function products(repo: string): Product[] {
  const tracked = (git(repo, ['ls-files', '-co', '--exclude-standard']) ?? '').split('\n').filter(Boolean);
  const dirs = new Set<string>();
  for (const f of tracked) {
    if (inTestFolder(f) || f.includes('node_modules')) continue;
    const ws = /^(.+?)\/ws\/(?:sources\/|answers\.json$|journeys\.json$|people\.json$|options\.json$)/.exec(f);
    if (ws) dirs.add(ws[1]!);
    const walk = /^(intent\/(?:factory\/walks|own-intent|examples)\/[^/]+)\/./.exec(f);
    if (walk) dirs.add(walk[1]!);
  }
  const sorted = [...dirs].sort();
  // A product inside another product's folder is part of it.
  return sorted.filter((d) => !sorted.some((o) => o !== d && d.startsWith(`${o}/`))).map((dir) => ({ dir, paths: [`${dir}/`] }));
}

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const exempt = (rel: string) => FACTORY_OWNED.some((x) => rel.startsWith(x)) || ADD_ONLY.some((x) => rel.startsWith(x));

/** The intent hash: every file under the product folder (but the factory's own), by path and content hash, in order. */
export function hashOf(files: ReadonlyMap<string, string>, p: Product): { hash: string; files: Record<string, string> } {
  const picked = [...files.keys()].filter((f) => f.startsWith(`${p.dir}/`) && !exempt(f.slice(p.dir.length + 1))).sort();
  const listed: Record<string, string> = {};
  for (const f of picked) listed[f.slice(p.dir.length + 1)] = sha(files.get(f)!);
  return { hash: sha(JSON.stringify(listed)), files: listed };
}

/** The product's intent hash now, in the working tree (rev null) or at a commit. */
export function intentHash(repo: string, p: Product, rev: string | null = null): { hash: string; files: Record<string, string> } | null {
  const files = filesAt(repo, rev, [p.dir]);
  return files ? hashOf(files, p) : null;
}

/** The intent hash of an agent workspace folder (ws): its product is the folder around it. */
export function workspaceHash(ws: string): string {
  const root = join(ws, '..');
  const name = relative(join(root, '..'), root);
  const files = new Map<string, string>();
  const walk = (d: string): void => {
    for (const f of isDir(d) ? readdirSync(d) : []) {
      const abs = join(d, f);
      if (isDir(abs)) walk(abs);
      else files.set(`${name}/${relative(root, abs).split('\\').join('/')}`, readFileSync(abs, 'utf8'));
    }
  };
  walk(root);
  return hashOf(files, { dir: name, paths: [`${name}/`] }).hash;
}

/**
 * lock, revise, retire: the intent itself. delegate: the holder's standing delegation, under which the factory issues
 * Class II revisions (Intent Pattern 18) unsigned. authorize: the holder's leave for one moved expectation in one
 * test that encodes the intent, by the test's path and its exact new content, used once.
 */
export type Action = 'lock' | 'revise' | 'retire' | 'delegate' | 'authorize';
const STATE_ACTIONS: ReadonlySet<string> = new Set(['lock', 'revise', 'retire']);

/** The last lock, revision or retirement of each product: what its intent must hash to now. */
export function locked(entries: readonly Entry[]): Map<string, Entry> {
  const m = new Map<string, Entry>();
  for (const e of entries) if (STATE_ACTIONS.has(e.action)) m.set(e.target, e);
  return m;
}

const hashIn = (e: Entry) => (e.detail as { hash?: string } | undefined)?.hash;

export interface Extra {
  readonly test?: string;
  readonly blob?: string;
  readonly class?: 'I' | 'II';
}

/** The text a person signs for an entry: what, which product, which intent, why, the head it follows, and for an authorization the test and its content. */
export const entryText = (action: Action, target: string, hash: string, reason: string, prev: string, x: Extra = {}) =>
  `zthr intent record\naction: ${action}\ntarget: ${target}\nhash: ${hash}\nreason: ${reason}\nprev: ${prev}\n${x.test !== undefined ? `test: ${x.test}\nblob: ${x.blob ?? ''}\n` : ''}`;
export const NAMESPACE = 'zthr-intent';

/** The entry a person would sign now: its text, for `ssh-keygen -Y sign -n zthr-intent`. */
export function pending(repo: string, p: Product, action: Action, reason: string, x: Extra = {}): { text: string; hash: string; prev: string } {
  const h = intentHash(repo, p);
  if (!h) throw new Error(`cannot read the intent of ${p.dir}`);
  const entries = existsSync(join(repo, LOG)) ? parseLog(readFileSync(join(repo, LOG), 'utf8')) : [];
  const prev = entries.at(-1)?.hash ?? '0'.repeat(64);
  return { text: entryText(action, p.dir, h.hash, reason, prev, x), hash: h.hash, prev };
}

/**
 * Record an entry. Refused without a reason (Intent Pattern 10). A revision, retirement, delegation, authorization,
 * or a lock after the baseline, carries `by` and `signature` (the person's SSH signature over `pending(...).text`),
 * except a Class II revision issued under the holder's delegation; the check refuses any that does not verify.
 */
export async function record(repo: string, p: Product, action: Action, reason: string, actor: string, o: { by?: string; signature?: string; now?: () => Date; extra?: Extra } = {}): Promise<Entry> {
  if (!reason.trim()) throw new Error('every lock, revision and retirement says why');
  const h = intentHash(repo, p);
  if (!h) throw new Error(`cannot read the intent of ${p.dir}`);
  const entries = existsSync(join(repo, LOG)) ? parseLog(readFileSync(join(repo, LOG), 'utf8')) : [];
  const last = locked(entries).get(p.dir);
  if (action === 'lock' && last && last.action !== 'retire') throw new Error(`${p.dir} is already locked; a change is a revision`);
  if (action !== 'lock' && !last) throw new Error(`${p.dir} has never been locked`);
  if (action === 'revise' && last && hashIn(last) === h.hash) throw new Error(`${p.dir} has not changed since its last entry`);
  const signed = o.by && o.signature ? { by: o.by, signature: o.signature } : {};
  return auditOf(join(repo, LOG), o.now).record({ actor, action, target: p.dir, reason, detail: { hash: h.hash, files: h.files, ...(o.extra ?? {}), ...signed } });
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
  const d = (e.detail ?? {}) as { hash?: string; by?: string; signature?: string; test?: string; blob?: string };
  if (!d.by || !d.signature) return 'it carries no person’s signature';
  const keys = people.get(d.by);
  if (!keys?.length) return `${d.by} is not a person with a key in control/people.json at the base`;
  const v = verifySsh(entryText(e.action as Action, e.target, d.hash ?? '', e.reason ?? '', prev, d.test !== undefined ? { test: d.test, ...(d.blob !== undefined ? { blob: d.blob } : {}) } : {}), d.signature, NAMESPACE, keys);
  return v.ok ? null : `its signature does not verify: ${v.why}`;
}

/**
 * Whether the base's record holds the holder's signed authorization `entryHash` for exactly this test and exactly
 * this content (git's blob id), not yet used by any commit before the change.
 */
export function authorizationIn(repo: string, base: string, entryHash: string, test: string, blob: string): string | null {
  const t = showAt(repo, base, LOG);
  if (!t) return 'there is no intent record at the base';
  const entries = parseLog(t);
  const i = entries.findIndex((e) => e.hash === entryHash);
  if (i < 0) return `${entryHash.slice(0, 12)} is not an entry of the record at the base`;
  const e = entries[i]!;
  const d = (e.detail ?? {}) as { test?: string; blob?: string };
  if (e.action !== 'authorize') return `${entryHash.slice(0, 12)} is a ${e.action}, not an authorization`;
  if (d.test !== test || d.blob !== blob) return `${entryHash.slice(0, 12)} authorizes ${d.test} at ${String(d.blob).slice(0, 12)}, not ${test} at ${blob.slice(0, 12)}`;
  const why = signatureProblem(e, i ? entries[i - 1]!.hash : '0'.repeat(64), peopleKeys(showAt(repo, base, 'control/people.json')));
  if (why) return why;
  const used = (git(repo, ['log', base, '--format=%(trailers:key=Datum-authorized,valueonly)']) ?? '').split('\n').map((x) => x.trim());
  if (used.includes(entryHash)) return `${entryHash.slice(0, 12)} was already used by an earlier change`;
  return null;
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
  const delegated = new Set<string>();
  for (const [i, e] of entries.entries()) {
    if (e.action === 'lock' && baseline.has(e.hash)) continue;
    const prev = i ? entries[i - 1]!.hash : '0'.repeat(64);
    // A Class II revision is the factory's, under the holder's standing delegation (Intent Pattern 18): no signature,
    // but a delegation the holder signed must come before it, and history() holds it to Class II.
    if (e.action === 'revise' && (e.detail as Extra | undefined)?.class === 'II') {
      if (!delegated.has(e.target)) problems.push(`entry ${e.n} (Class II revision of ${e.target}, by ${e.actor}): no standing delegation signed by its holder comes before it`);
      continue;
    }
    if (!people.size) {
      problems.push(`NOT RUN: entry ${e.n} (${e.action} ${e.target}) needs a person's signature, and control/people.json at ${keysAt.slice(0, 12)} lists no key`);
      continue;
    }
    const why = signatureProblem(e, prev, people);
    if (why) problems.push(`entry ${e.n} (${e.action} ${e.target}, by ${e.actor}): ${why}; only the intent's holder revises, retires, delegates, authorizes or newly locks it`);
    else if (e.action === 'delegate') delegated.add(e.target);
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
      const shasOf = (git(repo, ['log', '--format=%H', lockCommit, '--', p.dir]) ?? '').split('\n').filter(Boolean);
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
    const status = new Map<string, string>();
    const ns = parent ? git(repo, ['diff', '--name-status', '--no-renames', parent, c]) : git(repo, ['diff-tree', '--root', '-r', '--name-status', '--no-renames', '--no-commit-id', c]);
    for (const l of (ns ?? '').split('\n').filter(Boolean)) {
      const [st = '', f = ''] = l.split('\t');
      status.set(f, st[0]!);
    }
    const who = identityOf(repo, c);
    for (const p of ps) {
      const mine = [...status].filter(([f]) => f.startsWith(`${p.dir}/`)).map(([f, st]) => ({ rel: f.slice(p.dir.length + 1), f, st }));
      // What the holder signed: everything but the factory's own ledger, and readings only when one is changed or removed.
      const signedPart = mine.filter((x) => !FACTORY_OWNED.some((y) => x.rel.startsWith(y)) && !(ADD_ONLY.some((y) => x.rel.startsWith(y)) && x.st === 'A'));
      const touches = signedPart.length > 0;
      const mineAdded = added.filter((e) => e.target === p.dir && STATE_ACTIONS.has(e.action));
      if (!touches && !mineAdded.some((e) => e.action === 'revise')) continue;
      const lockCommit = lockedAt.get(p.dir);
      if (!lockCommit || lockCommit === c) {
        if (touches && lockCommit === c && c !== intro) problems.push(`${at} locked ${p.dir} in the same commit that changed it`);
        continue;
      }
      if (touches) {
        const h = intentHash(repo, p, c);
        if (!h || !mineAdded.some((e) => (e.action === 'revise' || e.action === 'retire') && (e.action === 'retire' || hashIn(e) === h.hash) && (e.reason ?? '').trim()))
          problems.push(`${at} changed the locked intent of ${p.dir} without appending its revision (with a reason, signed by its holder or issued as Class II under its delegation) in the same commit`);
      }
      const classII = mineAdded.filter((e) => (e.detail as Extra | undefined)?.class === 'II');
      if (classII.length) {
        // Class II leaves what was signed as signed: a new release issued, its history line appended. Nothing else.
        const beyond = signedPart.filter((x) => !(x.rel.startsWith('ws/releases/') && x.st === 'A') && !(x.rel === 'ws/history.jsonl' && (x.st === 'A' || (x.st === 'M' && (showAt(repo, c, x.f) ?? '').startsWith(showAt(repo, parent ?? c, x.f) ?? '\u0000')))));
        if (beyond.length) problems.push(`${at} issued a Class II revision of ${p.dir} that changes what the holder signed (${beyond.slice(0, 3).map((x) => x.rel).join(', ')}): that is Class I, and needs the holder's signature`);
      }
      const authorized = mineAdded.length > 0 && mineAdded.every((e) => (e.detail as { signature?: string; class?: string } | undefined)?.signature || (e.detail as Extra | undefined)?.class === 'II');
      if (who && touches && !authorized) {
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
