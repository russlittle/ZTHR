/**
 * The audit log: an append-only record of who did what to which record, and who read sensitive data, each entry
 * chained to the one before by a hash, so removing or changing any entry breaks every hash after it. The chain's
 * head can be published elsewhere (a separate bucket, a ticket, a signed release) so even the log's own store
 * cannot rewrite history without it showing.
 *
 * Several instances of a service can share one store. A store that offers `appendIf` takes an entry only while the
 * log's head is still the entry it was chained to; a writer that loses the race gets an `AuditConflict`, reads the
 * new head and chains after it, so the chain never forks.
 *
 * A plain hash chain proves nothing against someone who can write the store: they can edit an entry and recompute
 * every hash after it. Given a key, each entry also carries a MAC (HMAC-SHA256 over its hash) that only the holder
 * of the key can make, and verifying with the key refuses any entry without the writer's MAC. A head published
 * outside the store catches entries cut off the end, which no MAC can.
 *
 * `seal` and `check` are the same chaining and checking as pure, synchronous functions, for a caller whose store is
 * written in step (a local file under a lock) and cannot await.
 *
 * ```mermaid
 * sequenceDiagram
 *   participant A as Instance A
 *   participant S as Store
 *   participant B as Instance B
 *   A->>S: last() = entry 4
 *   B->>S: last() = entry 4
 *   A->>S: appendIf(entry 5, prev = hash 4)
 *   S-->>A: taken
 *   B->>S: appendIf(entry 5, prev = hash 4)
 *   S-->>B: AuditConflict (head is entry 5)
 *   B->>S: last() = entry 5
 *   B->>S: appendIf(entry 6, prev = hash 5)
 *   S-->>B: taken
 * ```
 */
import { createHash, createHmac } from 'node:crypto';

export interface Entry {
  readonly n: number;
  readonly at: string;
  readonly actor: string;
  /** Acting for someone else (an admin acting as a user, a break-glass session). */
  readonly onBehalfOf?: string;
  readonly action: string;
  readonly target: string;
  /** For a read of sensitive data: the sensitivity class read. */
  readonly sensitivity?: string;
  readonly reason?: string;
  readonly detail?: Readonly<Record<string, unknown>>;
  readonly prev: string;
  readonly hash: string;
  /** HMAC-SHA256 of the hash with the writer's key, when the log is keyed: what a writer without the key cannot make. */
  readonly mac?: string;
}

/** What is recorded: the entry before it is numbered, dated and chained. */
export interface AuditInput {
  readonly actor: string;
  readonly action: string;
  readonly target: string;
  readonly onBehalfOf?: string;
  readonly sensitivity?: string;
  readonly reason?: string;
  readonly detail?: Readonly<Record<string, unknown>>;
}

export interface AuditStore {
  append(e: Entry): Promise<void>;
  last(): Promise<Entry | undefined>;
  range(from: number, to?: number): Promise<Entry[]>;
  /**
   * Compare-and-append: takes the entry only when the log's head is still the entry it chains to (its `prev` and
   * the number before its `n`), all in one step; otherwise throws `AuditConflict` and keeps nothing. A database
   * store does this with a unique key on `n` or `prev`, or a conditional write on the head.
   */
  appendIf?(e: Entry): Promise<void>;
}

const GENESIS = '0'.repeat(64);

/** The head of the log as a writer saw it, or as it is. */
export interface Head {
  readonly n: number;
  readonly hash: string;
}

/** Another writer appended first: the entry chained to `expected`, but the head is now `found`. */
export class AuditConflict extends Error {
  readonly expected: Head;
  readonly found: Head;
  constructor(expected: Head, found: Head) {
    super(`the audit log moved on: expected to follow entry ${expected.n}, but the head is entry ${found.n}`);
    this.name = 'AuditConflict';
    this.expected = expected;
    this.found = found;
  }
}

export function memoryAudit(): AuditStore & { entries: Entry[] } {
  const entries: Entry[] = [];
  return {
    entries,
    append: async (e) => void entries.push(e),
    appendIf: async (e) => {
      const head = entries.at(-1);
      const found = { n: head?.n ?? 0, hash: head?.hash ?? GENESIS };
      if (found.hash !== e.prev || found.n !== e.n - 1) throw new AuditConflict({ n: e.n - 1, hash: e.prev }, found);
      entries.push(e);
    },
    last: async () => entries.at(-1),
    range: async (f, t) => entries.filter((e) => e.n >= f && (t === undefined || e.n <= t)),
  };
}

/** A stable encoding (keys sorted at every level), so the same entry always hashes the same. */
export const canonical = (v: unknown): string =>
  v && typeof v === 'object' && !Array.isArray(v)
    ? `{${Object.keys(v as object)
        .sort()
        .map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`)
        .join(',')}}`
    : Array.isArray(v)
      ? `[${v.map(canonical).join(',')}]`
      : JSON.stringify(v);

const hashOf = (e: Omit<Entry, 'hash' | 'mac'>) => createHash('sha256').update(canonical(e)).digest('hex');

/** The MAC an entry with this hash carries under this key. */
export const macOf = (key: Uint8Array, hash: string): string => createHmac('sha256', key).update(`audit:${hash}`).digest('hex');

/** Whether two hex strings are the same, in time that does not depend on where they first differ. */
const same = (a: string, b: string): boolean => a.length === b.length && [...a].reduce((d, c, i) => d | (c.charCodeAt(0) ^ b.charCodeAt(i)), 0) === 0;

/** Why a keyed check refuses an entry: it has no MAC, or one the key did not make. */
export const UNKEYED = 'it carries no MAC: anyone who can write the store could have written it';
export const FORGED = "its MAC is not the writer's: the chain was rebuilt without the key";

/**
 * The entry that follows `last`, chained to it, at `at`; with a key, carrying its MAC. The detail is kept as the JSON
 * it will be stored as (dates become strings, undefined values go), so the entry hashes the same before and after a
 * store, and later changes to the caller's object do not reach it.
 */
export function seal(last: Entry | undefined, e: AuditInput, at: Date, key?: Uint8Array): Entry {
  const detail = e.detail ? (JSON.parse(JSON.stringify(e.detail)) as Record<string, unknown>) : undefined;
  const body: Omit<Entry, 'hash'> = { n: (last?.n ?? 0) + 1, at: at.toISOString(), actor: e.actor, ...(e.onBehalfOf ? { onBehalfOf: e.onBehalfOf } : {}), action: e.action, target: e.target, ...(e.sensitivity ? { sensitivity: e.sensitivity } : {}), ...(e.reason ? { reason: e.reason } : {}), ...(detail ? { detail } : {}), prev: last?.hash ?? GENESIS };
  const hash = hashOf(body);
  return { ...body, hash, ...(key ? { mac: macOf(key, hash) } : {}) };
}

/**
 * Checks a chain from its first entry: each entry's number, link and hash, with a key each entry's MAC (before
 * anything else about it, since an entry without the writer's MAC says nothing), and, when given, that a published
 * head is in the chain unchanged. Returns the first entry that does not hold, or null when the whole chain holds.
 */
export function check(entries: Iterable<Entry>, o: { published?: Head; key?: Uint8Array } = {}): { at: number; why: string } | null {
  const { published, key } = o;
  let prev = GENESIS;
  let n = 0;
  for (const e of entries) {
    if (e.n !== n + 1) return { at: e.n, why: `entry ${n + 1} is missing` };
    const { hash, mac, ...body } = e;
    if (key) {
      if (typeof mac !== 'string') return { at: e.n, why: UNKEYED };
      if (!same(mac, macOf(key, hash))) return { at: e.n, why: FORGED };
    }
    if (e.prev !== prev) return { at: e.n, why: 'it does not follow the entry before it' };
    if (hashOf(body) !== hash) return { at: e.n, why: 'its content was changed after it was written' };
    if (published && published.n === e.n && published.hash !== e.hash) return { at: e.n, why: 'it differs from the published head' };
    prev = e.hash;
    n = e.n;
  }
  if (published && published.n > n) return { at: n + 1, why: `the published head is entry ${published.n}, but the log ends at ${n}` };
  return null;
}

export class Audit {
  private readonly store: AuditStore;
  private readonly now: () => Date;
  private readonly retries: number;
  private readonly key: Uint8Array | undefined;
  private queue: Promise<unknown> = Promise.resolve();

  /**
   * `conflictRetries`: how many times a writer that lost a race to another instance reads the new head and tries
   * again before the `AuditConflict` reaches the caller (default 16). Used only with a store that has `appendIf`.
   * `key`: the writer's MAC key. Every entry then carries a MAC, and `verify` refuses an entry without the writer's.
   */
  constructor(store: AuditStore, o: { now?: () => Date; conflictRetries?: number; key?: Uint8Array } = {}) {
    this.store = store;
    this.now = o.now ?? (() => new Date());
    this.retries = o.conflictRetries ?? 16;
    this.key = o.key;
  }

  /**
   * Appends one entry, after every entry before it, chained to the last. The detail is kept as the JSON it will be
   * stored as (dates become strings, undefined values go), so an entry hashes the same before and after a store,
   * and later changes to the caller's object do not reach it. With a store that has `appendIf`, an entry another
   * instance wrote first is not overwritten or forked: the entry is rebuilt after the new head and offered again.
   */
  record(e: AuditInput): Promise<Entry> {
    const fixed = { ...e, ...(e.detail ? { detail: JSON.parse(JSON.stringify(e.detail)) as Record<string, unknown> } : {}) };
    const build = (last: Entry | undefined): Entry => seal(last, fixed, this.now(), this.key);
    const run = async () => {
      const appendIf = this.store.appendIf?.bind(this.store);
      if (!appendIf) {
        const entry = build(await this.store.last());
        await this.store.append(entry);
        return entry;
      }
      for (let attempt = 0; ; attempt++) {
        const entry = build(await this.store.last());
        try {
          await appendIf(entry);
          return entry;
        } catch (err) {
          if (!(err instanceof AuditConflict) || attempt >= this.retries) throw err;
        }
      }
    };
    const next = this.queue.then(run, run);
    this.queue = next.catch(() => undefined);
    return next;
  }

  /** A read of sensitive data is recorded like a change, with what class was read and why. */
  read(actor: string, target: string, sensitivity: string, reason?: string): Promise<Entry> {
    return this.record({ actor, action: 'read', target, sensitivity, ...(reason ? { reason } : {}) });
  }

  /** The chain's head, to publish somewhere the log's store cannot write. */
  async head(): Promise<Head> {
    const l = await this.store.last();
    return { n: l?.n ?? 0, hash: l?.hash ?? GENESIS };
  }

  /**
   * Checks every entry's hash and link, and, when given, that a published head is in the chain unchanged.
   * Returns the first entry that does not hold, or null when the whole chain holds.
   */
  async verify(published?: { n: number; hash: string }): Promise<{ at: number; why: string } | null> {
    return check(await this.store.range(1), { ...(published ? { published } : {}), ...(this.key ? { key: this.key } : {}) });
  }

  /** Everything recorded about one record or by one person, oldest first. */
  async about(o: { target?: string; actor?: string }): Promise<Entry[]> {
    return (await this.store.range(1)).filter((e) => (!o.target || e.target === o.target) && (!o.actor || e.actor === o.actor || e.onBehalfOf === o.actor));
  }
}
