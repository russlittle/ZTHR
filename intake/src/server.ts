/**
 * The receiving end of a factory intake page: it takes files and replies from people outside, upload only, and
 * keeps them for the factory. It never lists, serves or returns anything it has kept, so a public page can point
 * at it and expose nothing.
 *
 *   POST /v1/<form>/files?item=<id>&name=<file name>   the bytes as the body; answers the key and what it found
 *   POST /v1/<form>/submit                             the reply as JSON; answers when it was received
 *   GET  /healthz
 *
 * Every file is checked before a byte is kept: the name (uploadsafe), the kind the item asks for, the size, what
 * its first bytes really are (a program is refused whatever it is called), and, where its text can be read
 * (textfile), signs of student details. A file with signs is not kept unless the sender has looked and confirms
 * it holds none. A reply is checked against the same definition the page used (factory-intake), and each file it
 * lists must be one this receiver kept, at the size it kept.
 */
import { createHash } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { checkSubmission, delegations, type IntakeDef, type Submission } from '../../intent/blocks/factory-intake/index.ts';
import type { ObjectStore } from '../../intent/blocks/objects/index.ts';
import { Limited, Limiter } from '../../intent/blocks/ratelimit/index.ts';
import { read as readText } from '../../intent/blocks/textfile/index.ts';
import { checkName, checkSize, inspect, screen, Unsafe } from '../../intent/blocks/uploadsafe/index.ts';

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
}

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
  const used = new Map<string, number>();
  const formBytes = o.formBytes ?? 2 * 1024 ** 3;
  const hops = o.proxyHops ?? 1;

  const address = (req: IncomingMessage) => {
    const xff = String(req.headers['x-forwarded-for'] ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    return (hops > 0 ? xff[xff.length - hops] : undefined) ?? req.socket.remoteAddress ?? 'unknown';
  };

  return async (req, res) => {
    const origin = String(req.headers.origin ?? '');
    const allowed = o.origins.includes(origin);
    const send = (status: number, value: unknown) => {
      const headers: Record<string, string> = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'cross-origin-resource-policy': 'cross-origin' };
      if (allowed) Object.assign(headers, { 'access-control-allow-origin': origin, vary: 'Origin' });
      res.writeHead(status, headers).end(JSON.stringify(value));
    };
    try {
      const url = new URL(req.url ?? '/', 'http://intake');
      if (req.method === 'GET' && url.pathname === '/healthz') return send(200, { ok: true });
      if (req.method === 'OPTIONS') {
        if (!allowed) return send(403, { error: 'this page may not send here' });
        res.writeHead(204, { 'access-control-allow-origin': origin, 'access-control-allow-methods': 'POST', 'access-control-allow-headers': 'content-type, x-confirm-no-student-details', 'access-control-max-age': '600', vary: 'Origin' }).end();
        return;
      }
      const m = /^\/v1\/([a-z0-9-]{1,64})\/(files|submit)$/.exec(url.pathname);
      if (req.method !== 'POST' || !m) throw new Refused(404, 'nothing here');
      if (!allowed) throw new Refused(403, 'this page may not send here');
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
        const total = (used.get(def.id) ?? 0) + bytes.length;
        if (total > formBytes) throw new Refused(507, 'this page has received all it can hold; please email the rest');
        const kept = await form.files.put(bytes, { maxBytes: def.limits.fileBytes });
        used.set(def.id, total);
        return send(201, { key: kept.key, item: item.id, name, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), type: f.actual ?? 'text/plain', checked: text !== null, ...(signs?.flagged ? { signs: signs.signs, confirmed: true } : {}) });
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
      if (e instanceof Unsafe) return send(400, { error: e.why });
      if (e instanceof Limited) {
        res.setHeader('retry-after', String(Math.ceil(e.retryAfterMs / 1000)));
        return send(429, { error: 'too many requests; please wait a moment and try again' });
      }
      console.error(JSON.stringify({ severity: 'ERROR', message: (e as Error).message }));
      return send(500, { error: 'something went wrong on our side; please try again' });
    }
  };
}
