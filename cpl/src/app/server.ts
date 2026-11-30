/** The app on node:http: the request read whole, up to a limit, and the app's answer written back. */
import { createServer, type Server } from 'node:http';
import type { App } from './app.ts';

export const MAX_BODY = 25 * 1024 * 1024;

export function serve(app: App, port: number): Server {
  return createServer((req, res) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) {
        res.writeHead(413, { 'content-type': 'text/plain' }).end('too large');
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', async () => {
      const url = new URL(req.url ?? '/', 'http://local');
      const headers = Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k, Array.isArray(v) ? v.join(', ') : (v ?? '')]));
      const out = await app.handle({ method: req.method ?? 'GET', path: url.pathname, headers, body: Buffer.concat(chunks).toString('utf8') });
      res.writeHead(out.status, out.headers ?? {}).end(out.body);
    });
  }).listen(port);
}
