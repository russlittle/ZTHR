/**
 * Locked intent (ZTHR Pattern 18; Intent Patterns 16, 17 and 19). A product's intent (its sources, answers, journeys,
 * people, options, readings and releases: every file of its folder) belongs to its holder, not to whoever is changing
 * the code. Each one is hash-locked, and every lock, revision, retirement and reason goes into one append-only
 * chained log (blocks/audit) at intent/factory/intent-lock/log.jsonl.
 *
 * Trust comes from the base, never from the change. Judged against a base, the record the base holds is trusted as
 * it stands; the change may only add entries at its end, and every entry it adds carries an SSH signature by a person
 * listed in control/people.json at the base (or is a Class II release under the holder's signed delegation, which
 * classIIProblems() holds to Class II by content). A base with no record is NOT RUN: the record begins at genesis,
 * which the holder performs once (intent/docs/genesis.md). An agent holds no key, so whatever it writes, in whatever
 * side history it merges, it cannot revise, retire or newly lock an intent.
 *
 * The check fails when:
 *   - the chain is broken, or a published anchor tag is no longer in it;
 *   - the record is not the base's record with entries added at the end;
 *   - at some commit the change brings (side histories and merges included) the log is not its parents' log plus
 *     lines at the end, or a locked intent changed without its revision in the same commit (for a merge: anything
 *     that differs from every parent);
 *   - a product's intent does not hash to the last entry for it, or a product has no entry at all: a product is any
 *     folder with a workspace marker, whatever it is called;
 *   - an entry the change added lacks a signature that verifies;
 *   - a locked product is gone without a signed retirement, or a retired one is still there;
 *   - it cannot judge: a shallow clone, a log with uncommitted lines, no record at the base: NOT RUN, which never
 *     passes.
 *
 * Run by hand with no base, the commit that began the log is what is trusted, which is weaker; CI always passes the
 * base from the event.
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
export const LOG = 'intent/factory/intent-lock/log.jsonl';
/** Tags that anchor the log's head. The anchors ruleset keeps refs/tags/zthr-ledger/* from being moved or deleted. */
export const ANCHOR_PREFIX = 'zthr-ledger/intent-lock-';

/** The parts of a workspace whose presence makes a folder a product (the holder's intent lives there). */
export const WS_PARTS = ['sources/', 'answers.json', 'journeys.json', 'people.json', 'options.json'] as const;

/**
 * What in a product folder is not the holder's to sign: the agents' own chained ledger (ws/agents, verified by its
 * own keyed chain). Everything else under the folder is locked, model readings included (a reading adds assumed
 * statements, so it changes what the intent says): default-deny, not a list of what to lock.
 */
export const FACTORY_OWNED = ['ws/agents/'] as const;

export interface Product {
  /** The product's folder, from the repository root. Every file under it is its intent, but what FACTORY_OWNED names. */
  readonly dir: string;
  readonly paths: readonly string[];
}

const isDir = (p: string) => existsSync(p) && statSync(p).isDirectory();
/** A path inside a test folder. Not an exemption: a product there is locked like any other. */
export const inTestFolder = (p: string) => /(^|\/)(test|tests|__tests__)\//.test(p);

/**
 * The products whose intent is locked, found from what the repository tracks: every folder holding a workspace part,
 * whatever its folder is called (one under a test folder included), every folder under intent/factory/walks or
 * intent/own-intent, and every example under intent/examples. Default-deny: a marker makes a product, a name never
 * unmakes one.
 */
export function products(repo: string): Product[] {
  const tracked = (git(repo, ['ls-files', '-co', '--exclude-standard']) ?? '').split('\n').filter(Boolean);
  const dirs = new Set<string>();
  for (const f of tracked) {
    if (f.split('/').includes('node_modules')) continue;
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
const exempt = (rel: string) => FACTORY_OWNED.some((x) => rel.startsWith(x));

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
  if (o.base === null) return { state: 'not run', problems: ['NOT RUN: there is no base to judge the change against'], notes };
  const tracked = git(repo, ['log', '--format=%H', '--diff-filter=A', '--', LOG]);
  if (tracked === null) return { state: 'not run', problems: ['NOT RUN: git cannot read the history of the log'], notes };
  const intro = tracked.trim().split('\n').filter(Boolean).at(-1);
  if (!intro || git(repo, ['diff', '--quiet', 'HEAD', '--', LOG]) === null) return { state: 'not run', problems: ['NOT RUN: the log has lines not yet committed, so what they record cannot be judged against history'], notes };
  // What is trusted: the record as the base holds it (a change judged in CI), or, run by hand with no base, the
  // commit that began the log. Nothing the change carries is trusted: not a baseline it wrote, not a side history.
  const trust = o.base ?? intro;
  const trusted = logAt(repo, trust);
  if (o.base !== undefined && trusted === null)
    return { state: 'not run', problems: [`NOT RUN: the base ${o.base.slice(0, 12)} holds no intent record, so nothing the change records can be trusted; the record begins with genesis, which the holder performs once (intent/docs/genesis.md)`], notes };
  if (!isPrefix(trusted ?? [], entries)) problems.push(`the record is not the ${o.base ? 'base' : 'first'} record with entries added at the end: entries the ${o.base ? 'base' : 'first commit'} holds were changed, removed or reordered`);

  // The chain, and every head published for it.
  const tags = anchors(repo);
  const broken = await verifyEntries(entries, tags);
  if (broken) problems.push(`the chain does not hold: ${broken}`);
  notes.push(`${entries.length} entries; ${tags.length} anchor tag(s)`);

  // Who may sign: the people file as it stands at the base, never as the change leaves it.
  const keysAt = trust;
  const people = peopleKeys(showAt(repo, keysAt, 'control/people.json'));
  const baseline = new Set((trusted ?? []).map((e) => e.hash));
  const delegated = new Set<string>();
  for (const [i, e] of entries.entries()) {
    if (baseline.has(e.hash)) {
      if (e.action === 'delegate') delegated.add(e.target);
      continue;
    }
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
  const unsigned = entries.filter((e) => baseline.has(e.hash) && !(e.detail as { signature?: string } | undefined)?.signature).length;
  if (unsigned) notes.push(`${unsigned} trusted entr${unsigned === 1 ? 'y' : 'ies'} carry no holder's signature (trusted because the ${o.base ? 'base' : 'first commit'} holds them)`);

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

  problems.push(...history(repo, trust, ps, { includeTrust: o.base === undefined, trusted: trusted ?? [] }));
  const notRun = problems.some((x) => x.startsWith('NOT RUN'));
  return { state: notRun ? 'not run' : problems.length ? 'fail' : 'pass', problems, notes };
}

/** The release folders of a product at a commit, newest last: ws/releases/rev-<n>. */
function releasesAt(repo: string, rev: string, dir: string): string[] {
  const names = (git(repo, ['ls-tree', '--name-only', `${rev}:${dir}/ws/releases`]) ?? '').split('\n').filter((x) => /^rev-\d+$/.test(x));
  return names.sort((a, b) => Number(a.slice(4)) - Number(b.slice(4)));
}

const json = (t: string | null): unknown => {
  try {
    return t === null ? undefined : JSON.parse(t);
  } catch {
    return undefined;
  }
};
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const FIRMNESS = ['unread', 'provisional', 'firm'];

/** What a tolerance's words say, read as a bound: milliseconds for time, null when no bound is stated, undefined when unread. */
export function wordsBound(text: string): number | null | undefined {
  const t = text.trim().toLowerCase();
  if (/\b(no|without( a| any)?|any|unlimited|unbounded|whenever|eventually)\b.*\b(limit|bound|deadline|time)\b|^no limit$|^unlimited$|^any time$|^whenever$|^eventually$/.test(t)) return null;
  const unit: Record<string, number> = { ms: 1, millisecond: 1, s: 1000, sec: 1000, second: 1000, min: 60_000, minute: 60_000, h: 3_600_000, hr: 3_600_000, hour: 3_600_000, day: 86_400_000, week: 604_800_000 };
  const m = /^(?:within|under|at most|no more than|less than|in|up to)\s+(half an?|an?|one|two|three|four|five|six|seven|eight|nine|ten|twelve|[\d.]+)\s*(ms|milliseconds?|s|secs?|seconds?|mins?|minutes?|h|hrs?|hours?|days?|weeks?)$/.exec(t);
  if (!m) return undefined;
  const numbers: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12, 'half a': 0.5, 'half an': 0.5 };
  const n = m[1]! in numbers ? numbers[m[1]!]! : Number(m[1]);
  const u = unit[m[2]!.replace(/s$/, '')] ?? unit[m[2]!];
  return Number.isFinite(n) && u ? n * u : undefined;
}

/** How a tolerance moved, balloon by balloon: null when it is the same or tighter, in its words and its range; otherwise what makes it Class I. */
export function loosened(before: Record<string, unknown>, after: Record<string, unknown> | undefined): string | null {
  if (!after) return 'removed';
  if (after['measure'] !== before['measure']) return 'reworded';
  for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) if (!['measure', 'range', 'tolerance', 'confidence', 'balloon'].includes(k) && !same(before[k], after[k])) return `its ${k} changed`;
  const rb = (before['range'] ?? {}) as Record<string, unknown>;
  const ra = (after['range'] ?? {}) as Record<string, unknown>;
  if (rb['kind'] !== ra['kind']) return `its range changed kind (${String(rb['kind'])} to ${String(ra['kind'])})`;
  let tighter = false;
  for (const k of new Set([...Object.keys(rb), ...Object.keys(ra)])) {
    if (k === 'kind' || same(rb[k], ra[k])) continue;
    const b = rb[k];
    const a = ra[k];
    if (typeof b !== 'number' || typeof a !== 'number') return `its range's ${k} changed`;
    if (/^max/i.test(k) && a < b) tighter = true;
    else if (/^min/i.test(k) && a > b) tighter = true;
    else return `loosened (${k} ${b} to ${a})`;
  }
  // The words are what the holder reads, so they are judged on what they mean: reworded, they must state the
  // tightened bound itself, or the change is Class I whatever the number says.
  if (after['tolerance'] !== before['tolerance']) {
    if (!tighter) return 'its tolerance was reworded without being tightened';
    const said = wordsBound(String(after['tolerance'] ?? ''));
    const max = typeof ra['maxMs'] === 'number' ? (ra['maxMs'] as number) : undefined;
    if (said === null) return `its tolerance now reads "${String(after['tolerance'])}", which states no bound: looser in meaning than the range`;
    if (said === undefined || max === undefined || Math.abs(said - max) > 1e-6 * Math.max(1, max)) return `its tolerance now reads "${String(after['tolerance'])}", which does not say the tightened range (${JSON.stringify(ra)})`;
  }
  const fb = FIRMNESS.indexOf(String(before['confidence']));
  const fa = FIRMNESS.indexOf(String(after['confidence']));
  if (fb >= 0 && fa < fb) return `its mark was lowered (${String(before['confidence'])} to ${String(after['confidence'])})`;
  return null;
}

/** A ratchet, by id: the same metric and direction, its floor the same or tighter. Null when it holds. */
function ratchetLoosened(b: Record<string, unknown>, a: Record<string, unknown> | undefined): string | null {
  if (!a) return 'removed';
  for (const k of new Set([...Object.keys(b), ...Object.keys(a)])) {
    if (k === 'floor' || same(b[k], a[k])) continue;
    return `its ${k} changed`;
  }
  const fb = b['floor'];
  const fa = a['floor'];
  if (same(fb, fa)) return null;
  if (typeof fb !== 'number' || typeof fa !== 'number') return 'its floor changed';
  const down = b['direction'] === 'down';
  return (down ? fa < fb : fa > fb) ? null : `its floor loosened (${fb} to ${fa})`;
}

/** The statements of a datum, by id: Class II may raise a statement's state; anything else about one is Class I. */
const STATE_RANK: Record<string, number> = { open: 0, unread: 0, assumed: 1, default: 1, inherited: 1, provisional: 2, read: 2, answered: 3, confirmed: 4 };

function statementProblems(before: unknown, after: unknown): string[] {
  if (!Array.isArray(before)) return same(before, after) ? [] : ['its statements changed'];
  if (!Array.isArray(after)) return ['its statements were removed'];
  const out: string[] = [];
  const key = (x: Record<string, unknown>, i: number) => String(x['id'] ?? x['balloon'] ?? i);
  const now = new Map((after as Record<string, unknown>[]).map((x, i) => [key(x, i), x]));
  for (const [i, x] of (before as Record<string, unknown>[]).entries()) {
    const y = now.get(key(x, i));
    if (!y) out.push(`statement ${key(x, i)} removed`);
    else
      for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) {
        if (same(x[k], y[k])) continue;
        // A statement's state may only rise, along a known order: lowered, or moved to a state the order does not
        // know, it changes what the holder confirmed.
        const rb = STATE_RANK[String(x[k])];
        const ra = STATE_RANK[String(y[k])];
        if (k === 'state' && rb !== undefined && ra !== undefined && ra > rb) continue;
        out.push(`statement ${key(x, i)}: its ${k} ${k === 'state' ? `went from ${String(x[k])} to ${String(y[k])}` : 'changed'}`);
      }
  }
  if (after.length > before.length) out.push(`${after.length - before.length} statement(s) added: new scope`);
  return out;
}

/**
 * A Class II release against the release before it, file by file and field by field (Intent Pattern 18), judged on
 * what each field means, never on its text alone. Class II may only: tighten a tolerance (its range, and its words
 * saying the tighter bound), raise a mark, tighten a ratchet's floor, add notes, examples and tests, raise a
 * statement's state, and move the revision number. Everything else is Class I: a balloon removed, renumbered or
 * added (new scope), a statement removed, reworded or added, a forbidden outcome or journey changed, the end in mind
 * or the spec sheet, a file removed, any other field changed, any new structured file. A first release has nothing
 * signed before it, so it is Class I.
 */
export function classIIProblems(repo: string, rev: string, parent: string | null, dir: string, added: readonly string[]): string[] {
  const out: string[] = [];
  const now = [...new Set(added.map((f) => /^ws\/releases\/(rev-\d+)\//.exec(f)?.[1]).filter((x): x is string => !!x))];
  const prior = parent ? releasesAt(repo, parent, dir).at(-1) : undefined;
  for (const rel of now) {
    if (!prior) {
      out.push(`${rel} is the first release, with nothing signed before it to compare against`);
      continue;
    }
    const filesOf = (r: string, c: string) => (git(repo, ['ls-tree', '-r', '--name-only', `${c}:${dir}/ws/releases/${r}`]) ?? '').split('\n').filter(Boolean);
    const was = filesOf(prior, parent!);
    const is = filesOf(rel, rev);
    const text = (r: string, f: string, c: string) => showAt(repo, c, `${dir}/ws/releases/${r}/${f}`);
    const at = (r: string, f: string, c: string) => json(text(r, f, c));
    // Notes, examples and tests may be added (Intent Pattern 11: notes are not requirements); none may be taken away.
    const additive = (f: string) => /\.md$/.test(f) || /^tests\//.test(f) || /^knowledge\//.test(f);
    for (const f of was) if (!is.includes(f)) out.push(`${rel} removes ${f}`);
    for (const f of is) if (!was.includes(f) && !additive(f)) out.push(`${rel} adds ${f}: new scope`);
    for (const f of was.filter((x) => is.includes(x))) {
      const b = text(prior, f, parent!);
      const a = text(rel, f, rev);
      if (b === a) continue;
      if (f === 'balloons.json') {
        const bb = (json(b) ?? {}) as Record<string, unknown>;
        const ba = (json(a) ?? {}) as Record<string, unknown>;
        const gone = Object.keys(bb).filter((k) => !same(bb[k], ba[k]));
        if (gone.length) out.push(`${rel} removes or renumbers ${gone.length} balloon(s) of ${prior}`);
        const fresh = Object.keys(ba).filter((k) => !(k in bb));
        if (fresh.length) out.push(`${rel} adds ${fresh.length} balloon(s): new scope`);
      } else if (f === 'tolerances.json') {
        const tb = json(b);
        const ta = json(a);
        if (!Array.isArray(tb) || !Array.isArray(ta)) {
          out.push(`${rel}: its tolerances are not a list it can be compared by`);
          continue;
        }
        for (const t of tb as Record<string, unknown>[]) {
          const why = loosened(t, (ta as Record<string, unknown>[]).find((x) => x['balloon'] === t['balloon']));
          if (why) out.push(`${rel}: balloon ${String(t['balloon'])} ${why}`);
        }
        const ids = (ta as Record<string, unknown>[]).map((x) => String(x['balloon']));
        const twice = ids.filter((x, i) => ids.indexOf(x) !== i);
        if (twice.length) out.push(`${rel}: balloon ${twice[0]} has more than one tolerance, so which one binds is not what the holder signed`);
        const fresh = (ta as Record<string, unknown>[]).filter((x) => !(tb as Record<string, unknown>[]).some((y) => y['balloon'] === x['balloon']));
        if (fresh.length) out.push(`${rel} adds ${fresh.length} tolerance(s): new scope`);
      } else if (f === 'ratchets.json') {
        const rb = json(b);
        const ra = json(a);
        if (!Array.isArray(rb) || !Array.isArray(ra)) {
          out.push(`${rel}: its ratchets are not a list it can be compared by`);
          continue;
        }
        for (const x of rb as Record<string, unknown>[]) {
          const why = ratchetLoosened(x, (ra as Record<string, unknown>[]).find((y) => y['id'] === x['id']));
          if (why) out.push(`${rel}: ratchet ${String(x['id'])} ${why}`);
        }
        if (ra.length > rb.length) out.push(`${rel} adds ${ra.length - rb.length} ratchet(s): new scope`);
      } else if (f === 'datum.json') {
        const db = (json(b) ?? {}) as Record<string, unknown>;
        const da = (json(a) ?? {}) as Record<string, unknown>;
        for (const k of new Set([...Object.keys(db), ...Object.keys(da)])) {
          if (k === 'revision' || same(db[k], da[k])) continue;
          if (k === 'statements') out.push(...statementProblems(db[k], da[k]).map((x) => `${rel}: ${x}`));
          else if (k === 'notes' && Array.isArray(db[k]) && Array.isArray(da[k]) && (db[k] as unknown[]).every((x, i) => same(x, (da[k] as unknown[])[i]))) continue;
          else out.push(`${rel} changes the ${k === 'end' ? 'end in mind' : k === 'titleBlock' ? 'spec sheet' : k} as signed`);
        }
      } else if (additive(f)) {
        // Notes may grow; a line taken out of one is something signed taken away.
        const lines = new Set((a ?? '').split('\n'));
        if ((b ?? '').split('\n').some((l) => l.trim() && !lines.has(l))) out.push(`${rel} takes lines out of ${f}`);
      } else out.push(`${rel} changes ${f}`);
    }
  }
  return out;
}

/**
 * The history rules over every commit the change brings, side histories and merges included (`trust..HEAD`, in
 * order): at each commit the log is its parents' logs with lines added at the end; a locked intent changed by a
 * commit (or by a merge, beyond what either parent had) carries its revision in that commit; a Class II revision
 * only issues a release that classIIProblems() finds Class II.
 */
export function history(repo: string, trust: string, ps: readonly Product[], o: { includeTrust?: boolean; trusted?: readonly Entry[] } = {}): string[] {
  const problems: string[] = [];
  const since = git(repo, ['rev-list', '--reverse', '--topo-order', `${trust}..HEAD`]);
  if (since === null) return ['NOT RUN: the commits of the change cannot be listed'];
  const shas = [...(o.includeTrust ? [trust] : []), ...since.split('\n').filter(Boolean)];
  const writers = new Map<string, Identity[]>();
  const writersOf = (p: Product, lockCommit: string): Identity[] => {
    const key = `${p.dir}@${lockCommit}`;
    if (!writers.has(key)) {
      const shasOf = (git(repo, ['log', '--format=%H', lockCommit, '--', p.dir]) ?? '').split('\n').filter(Boolean);
      writers.set(key, shasOf.map((x) => identityOf(repo, x)).filter((x): x is Identity => x !== null));
    }
    return writers.get(key)!;
  };
  // Products the trusted record already locks are locked before any commit of the change.
  const lockedAt = new Map<string, string>();
  for (const e of o.trusted ?? []) if (e.action === 'lock' && !o.includeTrust) lockedAt.set(e.target, trust);
  const statusOf = (from: string | null, c: string) => {
    const m = new Map<string, string>();
    const ns = from ? git(repo, ['diff', '--name-status', '--no-renames', from, c]) : git(repo, ['diff-tree', '--root', '-r', '--name-status', '--no-renames', '--no-commit-id', c]);
    for (const l of (ns ?? '').split('\n').filter(Boolean)) {
      const [st = '', f = ''] = l.split('\t');
      m.set(f, st[0]!);
    }
    return m;
  };
  for (const c of shas) {
    const parents = parentsOf(repo, c);
    const parent = parents[0] ?? null;
    const after = logAt(repo, c) ?? [];
    const befores = parents.map((x) => logAt(repo, x) ?? []);
    const subject = (git(repo, ['log', '-1', '--format=%s', c]) ?? '').trim().slice(0, 80);
    const at = `${c.slice(0, 12)} "${subject}"`;
    if (befores.some((b) => !isPrefix(b, after))) problems.push(`${at} rewrote the log: it is not ${parents.length > 1 ? 'each parent’s' : 'the'} log before it with lines added at the end`);
    const before = befores.reduce<Entry[]>((a, b) => (b.length > a.length ? b : a), []);
    const added = after.slice(before.length);
    for (const e of added) if (e.action === 'lock' && !lockedAt.has(e.target)) lockedAt.set(e.target, c);
    // What this commit changed: against its parent, or for a merge, what differs from every parent (an evil merge).
    let status = statusOf(parent, c);
    if (parents.length > 1) {
      const others = parents.slice(1).map((x) => statusOf(x, c));
      status = new Map([...status].filter(([f]) => others.every((m) => m.has(f))));
    }
    const who = identityOf(repo, c);
    for (const p of ps) {
      const mine = [...status].filter(([f]) => f.startsWith(`${p.dir}/`)).map(([f, st]) => ({ rel: f.slice(p.dir.length + 1), f, st }));
      // What the holder signed: everything but the factory's own ledger.
      const signedPart = mine.filter((x) => !FACTORY_OWNED.some((y) => x.rel.startsWith(y)));
      const touches = signedPart.length > 0;
      const mineAdded = added.filter((e) => e.target === p.dir && STATE_ACTIONS.has(e.action));
      if (!touches && !mineAdded.some((e) => e.action === 'revise')) continue;
      const lockCommit = lockedAt.get(p.dir);
      if (!lockCommit || lockCommit === c) {
        if (touches && lockCommit === c && !(o.includeTrust && c === trust)) problems.push(`${at} locked ${p.dir} in the same commit that changed it`);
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
        const content = classIIProblems(repo, c, parent, p.dir, signedPart.filter((x) => x.st === 'A').map((x) => x.rel));
        if (content.length) problems.push(`${at} issued a Class II revision of ${p.dir} that is Class I by its content: ${content.slice(0, 3).join('; ')}; it needs the holder's signature`);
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
