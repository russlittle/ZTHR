/**
 * The floor's journey harness: run by the runner, never by the worker. It imports a journey and the product's app,
 * calls every function the journey exports with the app and a context that records each step and each forbidden
 * outcome, and prints what happened as one JSON line. The runner judges it; this only reports.
 *
 *   node src/floor-journey.ts <journey.ts> [<app module>]
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [journey, app] = process.argv.slice(2);
const mod = (await import(pathToFileURL(resolve(journey!)).href)) as Record<string, unknown>;
const appMod = app && existsSync(app) ? await import(pathToFileURL(resolve(app)).href) : {};
const fns = Object.values(mod).filter((v): v is (a: unknown, c: unknown) => unknown => typeof v === 'function');
let acts = 0;
const forbids: Record<string, boolean | null> = {};
const ctx = {
  act: async (_label?: unknown, step?: () => unknown) => {
    acts++;
    return typeof step === 'function' ? await step() : undefined;
  },
  forbid: (name: string, happened?: unknown) => {
    forbids[name] = typeof happened === 'boolean' ? happened || (forbids[name] ?? false) : null;
  },
};
let error: string | null = null;
try {
  for (const f of fns) await f(appMod, ctx);
} catch (e) {
  error = String((e as Error)?.stack ?? e).split('\n')[0]!;
}
process.stdout.write(`${JSON.stringify({ functions: fns.length, acts, forbids, error })}\n`);
