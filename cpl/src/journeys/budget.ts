/** A journey's budget, as its package skeleton states it: most visible actions and most milliseconds. */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export function budget(name: string): { actions: number; ms: number } {
  const src = readFileSync(fileURLToPath(new URL(`../../tests/journeys/${name}.ts`, import.meta.url)), 'utf8');
  const m = /budget (\d+) actions?, (\d+) ms/.exec(src);
  return m ? { actions: Number(m[1]), ms: Number(m[2]) } : { actions: 8, ms: 3000 };
}
