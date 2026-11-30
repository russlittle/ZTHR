/**
 * The app every part plugs into. A part declares the routes it answers; the app finds the one that matches,
 * and answers anything else with a plain not-found. Health is the app's own, so the platform can tell it is up.
 */
export interface Request {
  readonly method: string;
  readonly path: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

export interface Response {
  readonly status: number;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body: string;
}

export interface Route {
  readonly method: string;
  /** A path, or a pattern with :name segments. */
  readonly path: string;
  readonly handle: (req: Request, params: Readonly<Record<string, string>>) => Promise<Response> | Response;
}

export interface Part {
  readonly name: string;
  readonly routes: readonly Route[];
}

const json = (status: number, body: unknown): Response => ({ status, headers: { 'content-type': 'application/json; charset=utf-8' }, body: JSON.stringify(body) });

function match(pattern: string, path: string): Record<string, string> | null {
  const p = pattern.split('/');
  const q = path.split('/');
  if (p.length !== q.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < p.length; i++) {
    const seg = p[i]!;
    if (seg.startsWith(':')) params[seg.slice(1)] = decodeURIComponent(q[i]!);
    else if (seg !== q[i]) return null;
  }
  return params;
}

export class App {
  readonly parts: Part[] = [];
  readonly version: string;
  constructor(version: string) {
    this.version = version;
  }

  /** Plug a part in. Two parts may not answer the same route. */
  register(part: Part): this {
    for (const r of part.routes)
      for (const other of this.parts)
        if (other.routes.some((x) => x.method === r.method && x.path === r.path)) throw new Error(`${part.name} and ${other.name} both answer ${r.method} ${r.path}`);
    this.parts.push(part);
    return this;
  }

  async handle(req: Request): Promise<Response> {
    if (req.method === 'GET' && req.path === '/health') return json(200, { ok: true, version: this.version, parts: this.parts.map((p) => p.name) });
    for (const part of this.parts)
      for (const r of part.routes) {
        if (r.method !== req.method) continue;
        const params = match(r.path, req.path);
        if (params) return r.handle(req, params);
      }
    return json(404, { error: 'not found', path: req.path });
  }
}
