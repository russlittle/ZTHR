/**
 * One round of the maturity loop on a workspace: take every default, then report the review's grades, the stops
 * (questions with nothing to take), the pedantic questions and the friction edges. `intent walk` prints it; mission
 * control runs the same walk at build time.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { nextNextNext, pedantic } from './defaults.ts';
import { edges } from './loop.ts';

export function walkWorkspace(dir: string, rounds: number) {
  const inp = {
    files: readdirSync(join(dir, 'sources')).sort().map((f) => ({ path: f, text: readFileSync(join(dir, 'sources', f), 'utf8') })),
    readings: readdirSync(join(dir, 'readings')).sort().map((f) => JSON.parse(readFileSync(join(dir, 'readings', f), 'utf8')) as unknown),
    answers: JSON.parse(readFileSync(join(dir, 'answers.json'), 'utf8')) as unknown,
  };
  const w = nextNextNext(inp as never, rounds);
  return { walked: w, pedantic: pedantic(inp as never, w), edges: edges(w.prepared, w.review) };
}
