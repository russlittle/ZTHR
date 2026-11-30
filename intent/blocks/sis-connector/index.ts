/**
 * Credit awards sent to a student information system once, retried safely, confirmed back and logged.
 *
 * One canonical award record (title, credits, level, liberal arts flag, general education category, degree
 * placement, term, and source and method codes) goes out through an adapter:
 *
 * - `ethosAdapter`: JSON in the style of an Ellucian Ethos integration API. Field names, code values, constants,
 *   media type, idempotency header and where the record id is read from are all configuration, because each
 *   institution's resource and its version differ. The defaults are neutral names chosen here, not a published
 *   schema. Assumed: an answer of 2xx means the record was taken; 409 means it already holds this key (taken
 *   earlier); a record id in the answer means it was written, which counts as confirmed.
 * - `webhookAdapter`: a JSON event signed with HMAC-SHA-256 in the webhooks block's format, the idempotency key as
 *   its delivery id. Confirmation comes back later, signed the same way.
 * - `FileExport`: rows for a CSV file and a printable form model with every field the registrar's office keys in,
 *   for when no connection is turned on. Confirmation is a person recording that it was keyed.
 * - `MockSis`: an in-process receiver for tests that deduplicates by key, checks signatures, fails or loses replies
 *   on request, and writes confirmations.
 *
 * Exactly once: the `idempotency` block gives one result per key (repeats replay it, different content under the
 * same key is refused, a repeat arriving mid-send waits), and the same key travels with every attempt so the
 * receiving system can recognise a retry whose first reply was lost. Retries use the `resilience` block's bounded
 * full-jitter backoff, only for failures worth retrying (no answer, 408, 425, 429, 5xx). Network calls go through the
 * `outbound` door. Every attempt, replay, refusal and confirmation is logged.
 *
 * ```mermaid
 * sequenceDiagram
 *   participant App
 *   participant C as SisConnector
 *   participant I as Idempotent (key)
 *   participant A as Adapter
 *   participant S as SIS
 *   App->>C: send(award)
 *   C->>C: checkAward
 *   C->>I: once(key, award)
 *   I->>A: attempt 1 (key)
 *   A->>S: POST, Idempotency-Key
 *   S--xA: 503 or no reply
 *   I->>A: attempt 2 after backoff (same key)
 *   A->>S: POST, same key
 *   S-->>A: 201 id / 409 already held
 *   A-->>C: receipt
 *   C-->>App: receipt (a repeat replays it)
 *   S-->>C: signed confirmation (recorded or rejected)
 * ```
 *
 * ```mermaid
 * erDiagram
 *   AWARD ||--o| RECEIPT : "sent once as"
 *   RECEIPT ||--o| CONFIRMATION : "confirmed by"
 *   AWARD ||--o{ SEND_LOG : "logged"
 *   AWARD { string id string student string title number credits string level boolean liberalArts string genEd string placement string term string source string method }
 *   RECEIPT { string key string adapter string reference int attempts number sentAt }
 *   CONFIRMATION { string key string outcome string reference string reason number at string by }
 *   SEND_LOG { number at string key string award string adapter string event int attempt int status string error }
 * ```
 */
import { Idempotent, type Store, memoryStore } from '../idempotency/index.ts';
import { type Egress, EgressRefused } from '../outbound/index.ts';
import { retry } from '../resilience/index.ts';
import { toCsv } from '../tabular/index.ts';
import type { Problem } from '../validate/index.ts';
import { Inbound, signature } from '../webhooks/index.ts';

export interface Award {
  /** The award's id in the sending system. */
  readonly id: string;
  /** The student's id in the student information system. */
  readonly student: string;
  readonly title: string;
  readonly credits: number;
  readonly level: string;
  readonly liberalArts: boolean;
  /** General education category; absent when it meets none. */
  readonly genEd?: string;
  /** Where the credit sits in the degree. */
  readonly placement: string;
  readonly term: string;
  /** Source code for how the credit arose (for SUNY, the credit for prior learning source). */
  readonly source: string;
  /** Method code for how the learning was assessed. */
  readonly method: string;
}

export type AwardField = keyof Award;
export const AWARD_FIELDS: readonly AwardField[] = ['id', 'student', 'title', 'credits', 'level', 'liberalArts', 'genEd', 'placement', 'term', 'source', 'method'];

/** Every problem with an award, none when it can be sent. */
export function checkAward(a: Award): Problem[] {
  const out: Problem[] = [];
  for (const f of ['id', 'student', 'title', 'level', 'placement', 'term', 'source', 'method'] as const) if (typeof a[f] !== 'string' || !a[f].trim()) out.push({ path: f, code: 'required', message: `${f} is required` });
  if (!Number.isFinite(a.credits) || a.credits <= 0) out.push({ path: 'credits', code: 'credits', message: 'credits must be a number above zero' });
  if (typeof a.liberalArts !== 'boolean') out.push({ path: 'liberalArts', code: 'required', message: 'liberalArts must be true or false' });
  if (a.genEd !== undefined && (typeof a.genEd !== 'string' || !a.genEd.trim())) out.push({ path: 'genEd', code: 'genEd', message: 'genEd is a category code, or left out' });
  return out;
}

export class AwardInvalid extends Error {
  readonly problems: readonly Problem[];
  constructor(problems: readonly Problem[]) {
    super(`the award cannot be sent: ${problems.map((p) => p.message).join('; ')}`);
    this.name = 'AwardInvalid';
    this.problems = problems;
  }
}

/** An attempt that failed; `retryable` when trying again with the same key may succeed. */
export class SendFailed extends Error {
  readonly retryable: boolean;
  readonly status: number | undefined;
  constructor(message: string, retryable: boolean, status?: number) {
    super(message);
    this.name = 'SendFailed';
    this.retryable = retryable;
    this.status = status;
  }
}

export interface Sent {
  readonly reference?: string;
  /** The receiving system wrote the record and said so in its answer. */
  readonly confirmed: boolean;
}

export interface Adapter {
  readonly name: string;
  send(a: Award, key: string, attempt: number): Promise<Sent>;
}

/** Statuses worth another attempt with the same key. */
export const retryableStatus = (s: number): boolean => s === 408 || s === 425 || s === 429 || s >= 500;

/** Sends a request through the door and sorts the outcome into taken, worth retrying, or refused. */
async function post(egress: Egress, purpose: string, url: string, headers: Record<string, string>, body: string, duplicates: readonly number[]): Promise<{ status: number; json: unknown }> {
  let res;
  try {
    res = await egress.request({ purpose, url, method: 'POST', headers, body });
  } catch (e) {
    if (e instanceof EgressRefused) throw new SendFailed(e.message, false);
    throw new SendFailed(e instanceof Error ? e.message : String(e), true);
  }
  // fetch never hands back a 1xx answer, so below 300 is success.
  if (res.status < 300 || duplicates.includes(res.status)) {
    let json: unknown;
    try {
      json = res.json();
    } catch {
      // An answer that is not JSON carries no record id.
    }
    return { status: res.status, json };
  }
  throw new SendFailed(`the system answered ${res.status}: ${res.text().slice(0, 200)}`, retryableStatus(res.status), res.status);
}

/** A value at a dot path ("data.id"), or undefined. */
export function getPath(o: unknown, path: string): unknown {
  let cur = o;
  for (const k of path.split('.')) cur = cur !== null && typeof cur === 'object' ? (cur as Record<string, unknown>)[k] : undefined;
  return cur;
}

function setPath(o: Record<string, unknown>, path: string, v: unknown): void {
  const ks = path.split('.');
  let cur = o;
  for (const k of ks.slice(0, -1)) cur = (cur[k] ??= {}) as Record<string, unknown>;
  cur[ks.at(-1)!] = v;
}

/** Neutral field names used when none are configured: an assumption to replace with the institution's resource. */
export const DEFAULT_FIELDS: Readonly<Record<AwardField, string>> = {
  id: 'sourceId',
  student: 'student.id',
  title: 'title',
  credits: 'credit.amount',
  level: 'level',
  liberalArts: 'liberalArts',
  genEd: 'generalEducation',
  placement: 'degreePlacement',
  term: 'term',
  source: 'source',
  method: 'method',
};

export interface MappingOptions {
  /** Where each field goes, as a dot path; null leaves it out. Fields not given use `DEFAULT_FIELDS`. */
  readonly fields?: Partial<Record<AwardField, string | null>>;
  /** Code translations per field, keyed by the canonical value as text (`"true"`, `"advanced"`). */
  readonly codes?: Partial<Record<AwardField, Readonly<Record<string, unknown>>>>;
  /** Fixed values at dot paths, written before the fields. */
  readonly constants?: Readonly<Record<string, unknown>>;
}

/** The JSON body for an award under a mapping. A code with no translation is refused rather than sent as is. */
export function mapAward(a: Award, o: MappingOptions = {}): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [p, v] of Object.entries(o.constants ?? {})) setPath(out, p, v);
  for (const f of AWARD_FIELDS) {
    const path = o.fields?.[f] === undefined ? DEFAULT_FIELDS[f] : o.fields[f];
    const v = a[f];
    if (path === null || v === undefined) continue;
    const table = o.codes?.[f];
    if (table && !Object.hasOwn(table, String(v))) throw new AwardInvalid([{ path: f, code: 'unmapped', message: `${f} ${String(v)} has no code in the mapping` }]);
    setPath(out, path, table ? table[String(v)] : v);
  }
  return out;
}

export interface EthosOptions extends MappingOptions {
  readonly egress: Egress;
  readonly url: string;
  /** The purpose the door knows the call by. Default "sis.award". */
  readonly purpose?: string;
  /** A bearer token for each attempt (fetched fresh, so it can be refreshed between retries). */
  readonly token?: () => Promise<string>;
  /** Default "application/json"; an Ethos resource names its own versioned media type. */
  readonly mediaType?: string;
  /** Default "Idempotency-Key". */
  readonly keyHeader?: string;
  /** Where the record id is in the answer. Default "id". */
  readonly referencePath?: string;
  /** Statuses that mean the system already holds this key. Default [409]. */
  readonly duplicateStatuses?: readonly number[];
}

export function ethosAdapter(o: EthosOptions): Adapter {
  return {
    name: 'ethos',
    async send(a, key) {
      const body = JSON.stringify(mapAward(a, o));
      const type = o.mediaType ?? 'application/json';
      const headers: Record<string, string> = { 'content-type': type, accept: type, [o.keyHeader ?? 'Idempotency-Key']: key };
      if (o.token) headers['authorization'] = `Bearer ${await o.token()}`;
      const r = await post(o.egress, o.purpose ?? 'sis.award', o.url, headers, body, o.duplicateStatuses ?? [409]);
      const ref = getPath(r.json, o.referencePath ?? 'id');
      return typeof ref === 'string' && ref ? { reference: ref, confirmed: true } : { confirmed: false };
    },
  };
}

export interface WebhookOptions {
  readonly egress: Egress;
  readonly url: string;
  readonly secret: string;
  readonly now: () => number;
  /** Default "sis.award". */
  readonly purpose?: string;
  /** The event type. Default "credit.awarded". */
  readonly type?: string;
}

export function webhookAdapter(o: WebhookOptions): Adapter {
  return {
    name: 'webhook',
    async send(a, key) {
      const body = JSON.stringify({ type: o.type ?? 'credit.awarded', key, award: a });
      const headers = { 'content-type': 'application/json', 'webhook-id': key, 'webhook-signature': signature(o.secret, body, Math.floor(o.now() / 1000)) };
      const r = await post(o.egress, o.purpose ?? 'sis.award', o.url, headers, body, [409]);
      const ref = getPath(r.json, 'reference');
      return typeof ref === 'string' && ref ? { reference: ref, confirmed: false } : { confirmed: false };
    },
  };
}

export const DEFAULT_LABELS: Readonly<Record<AwardField, string>> = {
  id: 'Award number',
  student: 'Student ID',
  title: 'Title',
  credits: 'Credits',
  level: 'Level',
  liberalArts: 'Liberal arts and sciences',
  genEd: 'General education category',
  placement: 'Degree placement',
  term: 'Term',
  source: 'Source code',
  method: 'Method code',
};

export interface FormField {
  readonly field: AwardField | 'key';
  readonly label: string;
  readonly value: string;
}

export interface RegistrarForm {
  readonly title: string;
  readonly key: string;
  readonly fields: readonly FormField[];
  readonly signatures: readonly { readonly role: string; readonly name: string; readonly date: string }[];
  readonly notice?: string;
}

export interface FormOptions {
  /** Default "Credit award for the registrar". */
  readonly title?: string;
  readonly labels?: Partial<Record<AwardField, string>>;
  /** Roles that sign, each with a blank name and date. */
  readonly signers?: readonly string[];
  readonly notice?: string;
}

/** A value as the registrar's office keys it: credits as written, yes or no, "None" for no category. */
const shown = (f: AwardField, v: unknown): string => (f === 'liberalArts' ? (v ? 'Yes' : 'No') : v === undefined ? 'None' : String(v));

/** The printable form for one award: every field with its label, the key to quote back, and signature lines. */
export function registrarForm(a: Award, key: string, o: FormOptions = {}): RegistrarForm {
  const fields: FormField[] = AWARD_FIELDS.map((f) => ({ field: f, label: o.labels?.[f] ?? DEFAULT_LABELS[f], value: shown(f, a[f]) }));
  fields.push({ field: 'key', label: 'Confirmation key', value: key });
  return { title: o.title ?? 'Credit award for the registrar', key, fields, signatures: (o.signers ?? []).map((role) => ({ role, name: '', date: '' })), ...(o.notice ? { notice: o.notice } : {}) };
}

/** Awards kept for a file and a form instead of a connection; each key is taken once. */
export class FileExport implements Adapter {
  readonly name = 'file';
  readonly rows: { readonly key: string; readonly award: Award }[] = [];

  async send(a: Award, key: string): Promise<Sent> {
    if (!this.rows.some((r) => r.key === key)) this.rows.push({ key, award: a });
    return { confirmed: false };
  }

  /** CSV with a header row (labels, or field names), cells that a spreadsheet would run defused. */
  csv(o: { labels?: boolean } = {}): string {
    const head = [...AWARD_FIELDS.map((f) => (o.labels ? DEFAULT_LABELS[f] : f)), o.labels ? 'Confirmation key' : 'key'];
    return toCsv([head, ...this.rows.map((r) => [...AWARD_FIELDS.map((f) => (f === 'liberalArts' ? (r.award[f] ? 'Y' : 'N') : r.award[f])), r.key])]);
  }

  forms(o: FormOptions = {}): RegistrarForm[] {
    return this.rows.map((r) => registrarForm(r.award, r.key, o));
  }
}

export interface Receipt {
  readonly key: string;
  readonly award: string;
  readonly adapter: string;
  readonly reference?: string;
  readonly attempts: number;
  readonly sentAt: number;
}

export interface Confirmation {
  readonly key: string;
  readonly outcome: 'recorded' | 'rejected';
  readonly reference?: string;
  readonly reason?: string;
  readonly at: number;
  /** "adapter" when the send's own answer confirmed it, otherwise who or what confirmed it. */
  readonly by: string;
}

export interface SendLog {
  readonly at: number;
  readonly key: string;
  readonly award: string;
  readonly adapter: string;
  readonly event: 'refused' | 'attempt-failed' | 'sent' | 'gave-up' | 'replayed' | 'confirmed' | 'rejected';
  readonly attempt?: number;
  readonly status?: number;
  readonly reference?: string;
  readonly error?: string;
}

export interface KeyValue<T> {
  get(key: string): Promise<T | undefined>;
  set(key: string, v: T): Promise<void>;
}

export function memoryKeyValue<T>(): KeyValue<T> {
  const m = new Map<string, T>();
  return { get: async (k) => m.get(k), set: async (k, v) => void m.set(k, v) };
}

export class ConfirmRefused extends Error {
  constructor(why: string) {
    super(why);
    this.name = 'ConfirmRefused';
  }
}

export interface ConnectorOptions {
  readonly adapter: Adapter;
  readonly now: () => number;
  readonly sleep: (ms: number) => Promise<void>;
  readonly random: () => number;
  /** Results per key, shared by every instance. Default in memory. */
  readonly sends?: Store<Receipt>;
  readonly confirmations?: KeyValue<Confirmation>;
  /** Attempts in all, the first included. Default 5. */
  readonly attempts?: number;
  readonly baseMs?: number;
  readonly maxMs?: number;
  /** Secrets that sign confirmations sent back (more than one while rotating). */
  readonly confirmSecrets?: readonly string[];
  readonly onLog?: (e: SendLog) => void;
}

export type SendState = { readonly state: 'unsent' } | { readonly state: 'sent'; readonly receipt: Receipt } | { readonly state: 'recorded' | 'rejected'; readonly receipt: Receipt; readonly confirmation: Confirmation };

export class SisConnector {
  readonly log: SendLog[] = [];
  private readonly o: ConnectorOptions;
  private readonly sends: Store<Receipt>;
  private readonly confirmations: KeyValue<Confirmation>;
  private readonly once: Idempotent<Receipt>;
  private readonly inbound?: Inbound;

  constructor(o: ConnectorOptions) {
    this.o = o;
    this.sends = o.sends ?? memoryStore<Receipt>();
    this.confirmations = o.confirmations ?? memoryKeyValue<Confirmation>();
    this.once = new Idempotent<Receipt>(this.sends, Number.POSITIVE_INFINITY, o.now);
    if (o.confirmSecrets?.length) this.inbound = new Inbound(o.confirmSecrets, { now: o.now });
  }

  private note(e: Omit<SendLog, 'at' | 'adapter'>): void {
    const entry: SendLog = { at: this.o.now(), adapter: this.o.adapter.name, ...e };
    this.log.push(entry);
    this.o.onLog?.(entry);
  }

  /** The key an award is sent under unless the caller gives one. */
  static keyFor(a: Award): string {
    return `award:${a.id}`;
  }

  /**
   * Sends an award once per key. A repeat replays the first receipt without sending; the same key with different
   * content is refused (`KeyReused`); a failure is not kept, so a later call tries again under the same key.
   */
  async send(a: Award, key = SisConnector.keyFor(a)): Promise<{ receipt: Receipt; replayed: boolean }> {
    const problems = checkAward(a);
    if (problems.length) {
      this.note({ key, award: String(a.id), event: 'refused', error: problems.map((p) => p.message).join('; ') });
      throw new AwardInvalid(problems);
    }
    let out: { result: Receipt; replayed: boolean };
    try {
      out = await this.once.once(key, a, () => this.attempt(a, key));
    } catch (e) {
      if (!(e instanceof SendFailed)) this.note({ key, award: a.id, event: 'refused', error: e instanceof Error ? e.message : String(e) });
      throw e;
    }
    if (out.replayed) this.note({ key, award: a.id, event: 'replayed', ...(out.result.reference ? { reference: out.result.reference } : {}) });
    return { receipt: out.result, replayed: out.replayed };
  }

  private async attempt(a: Award, key: string): Promise<Receipt> {
    let attempts = 0;
    try {
      const sent = await retry(
        async (i) => {
          attempts = i + 1;
          try {
            return await this.o.adapter.send(a, key, attempts);
          } catch (e) {
            if (e instanceof AwardInvalid) throw e;
            const f = e instanceof SendFailed ? e : new SendFailed(e instanceof Error ? e.message : String(e), false);
            this.note({ key, award: a.id, event: 'attempt-failed', attempt: attempts, error: f.message, ...(f.status !== undefined ? { status: f.status } : {}) });
            throw f;
          }
        },
        { attempts: this.o.attempts ?? 5, baseMs: this.o.baseMs ?? 1000, maxMs: this.o.maxMs ?? 60_000, retryable: (e) => (e as SendFailed).retryable },
        this.o.sleep,
        this.o.random,
      );
      const receipt: Receipt = { key, award: a.id, adapter: this.o.adapter.name, attempts, sentAt: this.o.now(), ...(sent.reference ? { reference: sent.reference } : {}) };
      this.note({ key, award: a.id, event: 'sent', attempt: attempts, ...(sent.reference ? { reference: sent.reference } : {}) });
      if (sent.confirmed) await this.record(a.id, { key, outcome: 'recorded', ...(sent.reference ? { reference: sent.reference } : {}) }, 'adapter');
      return receipt;
    } catch (e) {
      if (e instanceof SendFailed) this.note({ key, award: a.id, event: 'gave-up', attempt: attempts, error: e.message });
      throw e;
    }
  }

  private async record(award: string, c: { key: string; outcome: 'recorded' | 'rejected'; reference?: string; reason?: string }, by: string): Promise<Confirmation> {
    const conf: Confirmation = { key: c.key, outcome: c.outcome, at: this.o.now(), by, ...(c.reference ? { reference: c.reference } : {}), ...(c.reason ? { reason: c.reason } : {}) };
    await this.confirmations.set(c.key, conf);
    this.note({ key: c.key, award, event: c.outcome === 'recorded' ? 'confirmed' : 'rejected', ...(c.reference ? { reference: c.reference } : {}), ...(c.reason ? { error: c.reason } : {}) });
    return conf;
  }

  /**
   * Records the receiving system's (or the registrar's office's) answer for a sent award. The same answer again
   * changes nothing; a different answer for a key already answered, or an answer for a key never sent, is refused.
   */
  async confirm(c: { key: string; outcome: 'recorded' | 'rejected'; reference?: string; reason?: string }, by: string): Promise<{ confirmation: Confirmation; replayed: boolean }> {
    if (c.outcome !== 'recorded' && c.outcome !== 'rejected') throw new ConfirmRefused(`${String(c.outcome)} is not an outcome`);
    const sent = await this.sends.get(c.key);
    if (!sent?.result) throw new ConfirmRefused(`nothing was sent under ${c.key}`);
    const had = await this.confirmations.get(c.key);
    if (had) {
      if (had.outcome === c.outcome && (c.reference === undefined || c.reference === had.reference)) return { confirmation: had, replayed: true };
      throw new ConfirmRefused(`${c.key} was already confirmed as ${had.outcome}`);
    }
    return { confirmation: await this.record(sent.result.award, c, by), replayed: false };
  }

  /** A confirmation sent back signed (webhooks block format): believed only when signed, recent and new. */
  async confirmSigned(body: string, header: string | undefined, id: string | undefined): Promise<{ confirmation: Confirmation; replayed: boolean }> {
    if (!this.inbound) throw new ConfirmRefused('no secret is set for signed confirmations');
    return this.inbound.receive(body, header, id, () => {
      const c = JSON.parse(body) as { key: string; outcome: 'recorded' | 'rejected'; reference?: string; reason?: string };
      return this.confirm(c, 'signed');
    });
  }

  async status(key: string): Promise<SendState> {
    const sent = await this.sends.get(key);
    if (!sent?.result) return { state: 'unsent' };
    const c = await this.confirmations.get(key);
    return c ? { state: c.outcome, receipt: sent.result, confirmation: c } : { state: 'sent', receipt: sent.result };
  }
}

export interface MockOptions {
  /** When set, webhook deliveries must be signed with it. */
  readonly secret?: string;
  readonly now: () => number;
  /** Header the idempotency key arrives in. Default "idempotency-key", then "webhook-id". */
  readonly keyHeader?: string;
}

/** A student information system for tests: an in-process handler to put behind `routedEgress`. */
export class MockSis {
  readonly received: { readonly key: string; readonly body: unknown; readonly headers: Readonly<Record<string, string>> }[] = [];
  readonly records = new Map<string, { readonly reference: string; readonly body: unknown }>();
  private readonly o: MockOptions;
  private readonly inbound?: Inbound;
  private failures: number[] = [];
  private lose = 0;

  constructor(o: MockOptions) {
    this.o = o;
    if (o.secret) this.inbound = new Inbound([o.secret], { now: o.now });
  }

  /** The next calls answer with these statuses, in order, before anything is recorded. */
  fail(...statuses: number[]): this {
    this.failures.push(...statuses);
    return this;
  }

  /** The next `n` calls are recorded but their replies are lost on the way back. */
  loseReplies(n = 1): this {
    this.lose += n;
    return this;
  }

  readonly handler = async (req: Request): Promise<Response> => {
    const headers: Record<string, string> = {};
    req.headers.forEach((v, k) => (headers[k] = v));
    const text = await req.text();
    const body = text ? (JSON.parse(text) as unknown) : undefined;
    const key = headers[(this.o.keyHeader ?? 'idempotency-key').toLowerCase()] ?? headers['webhook-id'] ?? '';
    this.received.push({ key, body, headers });
    const status = this.failures.shift();
    if (status !== undefined) return new Response(`failing with ${status}`, { status });
    if (!key) return new Response('no idempotency key', { status: 400 });
    const had = this.records.get(key);
    if (had) return this.reply(409, had.reference);
    if (this.inbound) {
      try {
        this.inbound.verify(text, headers['webhook-signature'], key);
      } catch (e) {
        return new Response((e as Error).message, { status: 401 });
      }
    }
    const reference = `SIS-${this.records.size + 1}`;
    this.records.set(key, { reference, body });
    if (this.lose > 0) {
      this.lose--;
      throw new Error('the connection dropped before the reply');
    }
    return this.reply(201, reference);
  };

  private reply(status: number, reference: string): Response {
    return new Response(JSON.stringify({ id: reference, reference }), { status, headers: { 'content-type': 'application/json' } });
  }

  /** A signed confirmation for a recorded key, as the system would send it back. */
  confirmation(key: string, secret: string, o: { outcome?: 'recorded' | 'rejected'; reason?: string } = {}): { body: string; header: string; id: string } {
    const r = this.records.get(key);
    if (!r) throw new Error(`the mock holds nothing under ${key}`);
    const body = JSON.stringify({ key, outcome: o.outcome ?? 'recorded', reference: r.reference, ...(o.reason ? { reason: o.reason } : {}) });
    return { body, header: signature(secret, body, Math.floor(this.o.now() / 1000)), id: `confirm:${key}` };
  }
}
