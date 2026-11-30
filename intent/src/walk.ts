/**
 * One round of the maturity loop on a workspace: take every default, then report the review's grades, the stops
 * (questions with nothing to take), the pedantic questions and the friction edges. `intent walk` prints it; mission
 * control runs the same walk at build time.
 */
import { nextNextNext, pedantic } from './defaults.ts';
import { edges } from './loop.ts';
import { input } from './workspace.ts';

export function walkWorkspace(dir: string, rounds: number) {
  const inp = input(dir);
  const w = nextNextNext(inp as never, rounds);
  return { walked: w, pedantic: pedantic(inp as never, w), edges: edges(w.prepared, w.review) };
}
