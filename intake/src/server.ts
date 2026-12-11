/**
 * The receiving end of a factory intake page: it takes files and replies from people outside, upload only, and
 * keeps them for the factory. It never lists, serves or returns anything it has kept, so a public page can point
 * at it and expose nothing.
 *
 *   POST /v1/<form>/files?item=<id>&name=<file name>   the bytes as the body; answers the key and what it found
 *   POST /v1/<form>/submit                             the reply as JSON; answers when it was received
 *   POST /v1/read                                      a model reading of the studio's words, for invited people only:
 *                                                      a Firebase ID token whose invitation opens the studio (invite.ts)
 *   GET  /health                                       readiness of every store, and the revision (not /healthz, which
 *                                                      Cloud Run keeps for itself); 503 when a store does not answer,
 *                                                      naming the store, with the reason in the log; limited per address
 *
 * Every file is checked before a byte is kept: the name (uploadsafe), the kind the item asks for, the size, what
 * its first bytes really are (a program is refused whatever it is called), and, where its text can be read
 * (textfile), signs of student details. A file with signs is not kept unless the sender has looked and confirms
 * it holds none. A reply is checked against the same definition the page used (factory-intake), and each file it
 * lists must be one this receiver kept, at the size it kept.
 *
 * Only the listed pages may send (cors-cookies, to the Fetch standard); every answer carries the security headers
 * for an API (secheaders); an unexpected failure is logged as one structured, redacted line with the request's
 * trace (observe), and the sender is told nothing more than that it failed.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { clientIpByHops } from '../../intent/blocks/access-policy/index.ts';
import { Cors } from '../../intent/blocks/cors-cookies/index.ts';
import { Drain, readiness, ShuttingDown, type Check } from '../../intent/blocks/health/index.ts';
import { checkSubmission, delegations, type IntakeDef, type Submission } from '../../intent/blocks/factory-intake/index.ts';
import type { ObjectStore } from '../../intent/blocks/objects/index.ts';
import { Logger, withTrace } from '../../intent/blocks/observe/index.ts';
import { Limited, Limiter } from '../../intent/blocks/ratelimit/index.ts';
import { headers as securityHeaders } from '../../intent/blocks/secheaders/index.ts';
import { QuotaExceeded, Quotas } from '../../intent/blocks/tenant-model/index.ts';
import { read as readText } from '../../intent/blocks/textfile/index.ts';
import { checkName, checkSize, inspect, screen, Unsafe } from '../../intent/blocks/uploadsafe/index.ts';
import { NotInvited, NotSignedIn, type Gate } from './invite.ts';

export interface FormStores {
  readonly def: IntakeDef;
  /** Where file bytes go. */
  readonly files: ObjectStore;
  /** Where replies go, one object each. */
  readonly replies: ObjectStore;
}

export interface Options {
  readonly forms: ReadonlyMap<string, FormStores>;
  /** Origins whose pages may send here (https://zthr.ai). */
  readonly origins: readonly string[];
  /** Bytes all files of one form may add up to, while this instance runs. */
  readonly formBytes?: number;
  /** Requests per address: a burst, then this many per second. */
  readonly rate?: { readonly burst: number; readonly perSecond: number };
  /** Proxies in front whose X-Forwarded-For entry is trusted: 1 on Cloud Run. */
  readonly proxyHops?: number;
  readonly now?: () => number;
  /** Where unexpected failures are written; one JSON line each, to standard output by default. */
  readonly log?: Logger;
  /** Tracks requests in flight, so a shutdown stops taking work and lets them finish (the health block). */
  readonly drain?: Drain;
  /** The revision serving, reported by /health. */
  readonly revision?: string;
  /**
   * The invitation door for /v1/read. Without one the reader is closed: it is never open to whoever asks.
   */
  readonly gate?: Gate;
  /** Readings per invited person: a burst, then this many per second. Default 10, then one a minute. */
  readonly readRate?: { readonly burst: number; readonly perSecond: number };
  /** Optional LLM reader override for tests. */
  readonly readFn?: (family: string, prompt: string) => Promise<{ text: string; model: string }>;
}

async function vertexAccessToken(): Promise<string> {
  const res = await fetch('http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token', {
    headers: { 'Metadata-Flavor': 'Google' },
  });
  if (!res.ok) throw new Refused(503, 'model reader credentials unavailable');
  const data = (await res.json()) as { access_token?: string };
  if (!data.access_token) throw new Refused(503, 'model reader token missing');
  return data.access_token;
}

async function readWithDeepSeek(prompt: string): Promise<{ text: string; model: string }> {
  const project = process.env['VERTEX_PROJECT'] || 'zthr-ai';
  const model = 'deepseek-ai/deepseek-v4.1-flash-maas';
  const token = await vertexAccessToken();
  const res = await fetch(
    `https://aiplatform.googleapis.com/v1/projects/${encodeURIComponent(project)}/locations/global/endpoints/openapi/chat/completions`,
    {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model,
        temperature: 0,
        max_tokens: 2048,
        messages: [{ role: 'user', content: prompt }],
      }),
    },
  );
  if (!res.ok) throw new Refused(502, `DeepSeek reader returned ${res.status}`);
  const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
  const text = data.choices?.[0]?.message?.content ?? '';
  if (!text.trim()) throw new Refused(502, 'DeepSeek reader returned an empty response');
  return { text, model };
}

/**
 * The API set from secheaders, with three settings this receiver needs: the page on zthr.ai reads the answer from
 * another origin (cross-origin resource policy), nothing kept here is a link to follow (no referrer at all), and no
 * answer may be cached.
 */
const SECURITY: Readonly<Record<string, string>> = { ...securityHeaders({ api: true }), 'cross-origin-resource-policy': 'cross-origin', 'referrer-policy': 'no-referrer', 'cache-control': 'no-store' };

class Refused extends Error {
  readonly status: number;
  readonly extra: Record<string, unknown>;
  constructor(status: number, message: string, extra: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

/** Reads a body, refusing it as soon as it passes the limit. */
async function body(req: IncomingMessage, max: number): Promise<Buffer> {
  const declared = Number(req.headers['content-length'] ?? NaN);
  if (declared > max) throw new Refused(413, `this file is larger than ${Math.floor(max / 1024 / 1024)} MB`);
  const parts: Buffer[] = [];
  let n = 0;
  for await (const c of req as AsyncIterable<Buffer>) {
    n += c.length;
    if (n > max) throw new Refused(413, `this file is larger than ${Math.floor(max / 1024 / 1024)} MB`);
    parts.push(c);
  }
  return Buffer.concat(parts);
}

/** What text a file holds, when it can be read: Word, OpenDocument, rich text, PDF with text, plain text. */
function textOf(bytes: Uint8Array): string | null {
  try {
    return readText(bytes, { maxBytes: bytes.length + 1 }).text;
  } catch {
    return null;
  }
}

export function handler(o: Options): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  const now = o.now ?? Date.now;
  const limiter = new Limiter(o.rate ?? { burst: 60, perSecond: 1 }, { now, what: 'too many requests from this address' });
  const formBytes = o.formBytes ?? 2 * 1024 ** 3;
  const hops = o.proxyHops ?? 1;
  const log = o.log ?? new Logger();
  const drain = o.drain ?? new Drain();
  // Ready when every store this receiver keeps things in answers: asking the size of an object it never wrote does.
  const checks: Check[] = [...o.forms.values()].flatMap((f) =>
    (['files', 'replies'] as const).map((k) => ({ name: `${f.def.id} ${k}`, critical: true, run: async () => void (await f[k].size('ready-check')) })),
  );
  const cors = new Cors({ origins: o.origins, allowedHeaders: ['content-type', 'x-confirm-no-student-details'] });
  // The reader carries the person's sign-in; the forms never do, so only it may send Authorization.
  const readCors = new Cors({ origins: o.origins, allowedHeaders: ['content-type', 'authorization'] });
  const perPerson = new Limiter(o.readRate ?? { burst: 10, perSecond: 1 / 60 }, { now, what: 'too many readings for this person' });

  // The client is the entry the proxies in front vouch for, when it is an address (access-policy).
  const address = (req: IncomingMessage) => clientIpByHops(String(req.headers['x-forwarded-for'] ?? ''), req.socket.remoteAddress ?? 'unknown', hops);
  // Each form's byte allowance, reserved before a file is kept and given back if keeping it fails (tenant-model).
  const quotas = new Quotas([{ name: 'intake-form', limits: { bytes: formBytes } }]);
  for (const id of o.forms.keys()) quotas.assign(id, 'intake-form');

  const answer = async (req: IncomingMessage, res: ServerResponse) => {
    const isRead = (req.url ?? '').split('?')[0] === '/v1/read';
    const asked = (isRead ? readCors : cors).check({ method: req.method ?? 'GET', headers: Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k, Array.isArray(v) ? v.join(', ') : v])) });
    const send = (status: number, value: unknown) => {
      res.writeHead(status, { ...SECURITY, 'content-type': 'application/json; charset=utf-8', ...asked.headers }).end(JSON.stringify(value));
    };
    try {
      const url = new URL(req.url ?? '/', 'http://intake');
      if (req.method === 'GET' && url.pathname === '/health') {
        limiter.take(address(req));
        const r = await readiness(checks);
        const failed = r.checks.filter((c) => !c.ok);
        if (failed.length) log.warn('intake: a store is not ready', { checks: failed });
        // Which store, and whether it answered; why it did not is for the log, not for anyone who asks.
        return send(r.status === 'down' ? 503 : 200, { status: r.status, checks: r.checks.map((c) => ({ name: c.name, ok: c.ok, ms: c.ms })), revision: o.revision ?? 'unknown' });
      }
      if (req.method === 'OPTIONS') {
        if (asked.action !== 'preflight') return send(403, { error: 'this page may not send here' });
        res.writeHead(204, { ...SECURITY, ...asked.headers }).end();
        return;
      }
      if (req.method === 'POST' && url.pathname === '/v1/read') {
        if (asked.action !== 'allow') throw new Refused(403, 'this page may not send here');
        limiter.take(address(req));
        // An Origin header is only a browser's word, and anyone can write one: the invitation is what opens this.
        if (!o.gate) throw new Refused(503, 'the model reader is not open on this receiver');
        const who = await o.gate.check(typeof req.headers.authorization === 'string' ? req.headers.authorization : undefined, 'intent');
        perPerson.take(who);
        const raw = await body(req, 64 * 1024);
        let reqBody: { family?: unknown; prompt?: unknown };
        try {
          reqBody = JSON.parse(raw.toString('utf8')) as { family?: unknown; prompt?: unknown };
        } catch {
          throw new Refused(400, 'the read request could not be parsed');
        }
        const family = typeof reqBody.family === 'string' ? reqBody.family.trim().toLowerCase() : '';
        const prompt = typeof reqBody.prompt === 'string' ? reqBody.prompt.trim() : '';
        if (!prompt) throw new Refused(400, 'prompt is required');
        if (family !== 'deepseek') throw new Refused(403, 'You need to setup production keys for this model family');
        const result = o.readFn ? await o.readFn(family, prompt) : await readWithDeepSeek(prompt);
        // Who spent a reading, and how big it was: the record the inference bill is checked against.
        log.info('intake: model reading', { who, family, model: result.model, promptChars: prompt.length, textChars: result.text.length });
        return send(200, { family, model: result.model, text: result.text });
      }
      const m = /^\/v1\/([a-z0-9-]{1,64})\/(files|submit)$/.exec(url.pathname);
      if (req.method !== 'POST' || !m) throw new Refused(404, 'nothing here');
      if (asked.action !== 'allow') throw new Refused(403, 'this page may not send here');
      const form = o.forms.get(m[1]!);
      if (!form) throw new Refused(404, 'there is no such form');
      limiter.take(address(req));
      const def = form.def;

      if (m[2] === 'files') {
        const item = def.sections.flatMap((s) => s.items).find((i) => i.id === url.searchParams.get('item'));
        if (!item || item.kind !== 'files') throw new Refused(400, 'this page does not ask for files here');
        const name = (url.searchParams.get('name') ?? '').normalize('NFC');
        if (!name || name.length > 255) throw new Refused(400, 'a file needs a name');
        checkName(name, { names: ['.htaccess'], endings: ['.part', '.filepart', '.tmp'], characters: '\\/\0:*?"<>|', windowsReserved: true, windowsTrailing: true, maxBytes: def.limits.fileBytes });
        const dot = name.lastIndexOf('.');
        if (dot <= 0 || !item.accept!.includes(name.slice(dot + 1).toLowerCase())) throw new Refused(415, `this kind of file is not asked for here; send ${item.accept!.join(', ')}`);
        const bytes = await body(req, def.limits.fileBytes);
        checkSize(bytes.length, { names: [], endings: [], characters: '', windowsReserved: false, windowsTrailing: false, maxBytes: def.limits.fileBytes });
        const f = inspect(name, bytes.subarray(0, 64));
        if (f.executable) throw new Refused(415, 'this file is a program, and programs are not accepted');
        if (f.mismatch) throw new Refused(415, `this file is not what its name says (it looks like ${f.actual})`);
        const text = textOf(bytes);
        const signs = text === null ? null : screen(text);
        const confirmed = String(req.headers['x-confirm-no-student-details'] ?? '') === 'yes';
        if (signs?.flagged && !confirmed) throw new Refused(422, 'this file may hold student details', { signs: signs.signs });
        try {
          if (bytes.length) quotas.reserve(def.id, 'bytes', bytes.length);
        } catch (e) {
          throw e instanceof QuotaExceeded ? new Refused(507, 'this page has received all it can hold; please email the rest') : e;
        }
        const kept = await form.files.put(bytes, { algos: ['SHA256'], maxBytes: def.limits.fileBytes }).catch((e: unknown) => {
          if (bytes.length) quotas.release(def.id, 'bytes', bytes.length);
          throw e;
        });
        return send(201, { key: kept.key, item: item.id, name, size: bytes.length, sha256: kept.checksums.find((c) => c.startsWith('SHA256:'))!.slice('SHA256:'.length), type: f.actual ?? 'text/plain', checked: text !== null, ...(signs?.flagged ? { signs: signs.signs, confirmed: true } : {}) });
      }

      const raw = await body(req, 1024 * 1024);
      let sub: Submission;
      try {
        sub = JSON.parse(raw.toString('utf8')) as Submission;
      } catch {
        throw new Refused(400, 'the reply could not be read');
      }
      if (typeof sub !== 'object' || sub === null) throw new Refused(400, 'the reply could not be read');
      const problems = checkSubmission(def, sub);
      if (problems.length) throw new Refused(422, 'the reply has problems', { problems });
      for (const f of sub.files) if ((await form.files.size(f.key)) !== f.size) throw new Refused(422, `the file "${f.name}" was not received; please add it again`);
      const receivedAt = new Date(now()).toISOString();
      await form.replies.put(Buffer.from(JSON.stringify({ submission: sub, receivedAt })));
      return send(201, { ok: true, receivedAt, asked: delegations(def, sub).map((d) => d.name) });
    } catch (e) {
      if (e instanceof Refused) return send(e.status, { error: e.message, ...e.extra });
      if (e instanceof NotSignedIn) {
        res.setHeader('www-authenticate', 'Bearer realm="zthr.ai"');
        return send(401, { error: e.message });
      }
      if (e instanceof NotInvited) return send(403, { error: 'your invitation does not include the model reader' });
      if (e instanceof Unsafe) return send(400, { error: e.why });
      if (e instanceof Limited) {
        res.setHeader('retry-after', String(Math.ceil(e.retryAfterMs / 1000)));
        return send(429, { error: 'too many requests; please wait a moment and try again' });
      }
      log.error('intake: an unexpected failure', { error: e, path: req.url?.split('?')[0] });
      return send(500, { error: 'something went wrong on our side; please try again' });
    }
  };

  return async (req, res) => {
    const parent = req.headers.traceparent;
    try {
      await drain.track(() => withTrace({ name: 'intake', ...(typeof parent === 'string' ? { traceparent: parent } : {}) }, () => answer(req, res)));
    } catch (e) {
      if (!(e instanceof ShuttingDown)) throw e;
      res.writeHead(503, { ...SECURITY, 'content-type': 'application/json; charset=utf-8', 'retry-after': '5' }).end(JSON.stringify({ error: e.message }));
    }
  };
}
