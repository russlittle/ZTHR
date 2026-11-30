/**
 * Catalogue certification: a block the catalogue offers is tested library only when it has a mutation result on its
 * current code (the result's fingerprint matches the block as it is) and that result scores at or above its floor.
 * The floor is the catalogue's own mutationFloor for the block, and the factory floor where the catalogue names none.
 * Nothing here lowers a floor or forgives a block: what is not certified is listed, and the check fails.
 *
 *   node tools/catalog-certified.ts            every catalogued block; exits 1 if any is not certified
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fingerprint } from '../../tools/mutation/lib.ts';

/** The floor for a block whose catalogue entry names none: the line the library was audited against. */
export const FACTORY_FLOOR = 72;

export interface CatalogBlock {
  readonly name: string;
  readonly mutationFloor?: number | null;
}
export interface MutationResult {
  readonly score: number;
  readonly fingerprint?: string;
}
export type Verdict =
  | { readonly block: string; readonly ok: true; readonly score: number; readonly floor: number }
  | { readonly block: string; readonly ok: false; readonly why: 'no source' | 'no result' | 'stale result' | 'under floor'; readonly score: number | null; readonly floor: number };

/**
 * Judge every catalogued block. `source` says whether the block's code is where the mutation tools can measure it,
 * `result` gives its last mutation result, `current` its fingerprint now.
 */
export function certify(blocks: readonly CatalogBlock[], io: { source: (b: string) => boolean; result: (b: string) => MutationResult | undefined; current: (b: string) => string }): Verdict[] {
  // A block catalogued twice is held to the higher of its floors.
  const floors = new Map<string, number>();
  for (const b of blocks) floors.set(b.name, Math.max(floors.get(b.name) ?? 0, b.mutationFloor ?? FACTORY_FLOOR));
  return [...floors].map(([block, floor]): Verdict => {
    if (!io.source(block)) return { block, ok: false, why: 'no source', score: null, floor };
    const r = io.result(block);
    if (!r) return { block, ok: false, why: 'no result', score: null, floor };
    if (r.fingerprint !== io.current(block)) return { block, ok: false, why: 'stale result', score: r.score, floor };
    if (!(r.score >= floor)) return { block, ok: false, why: 'under floor', score: r.score, floor };
    return { block, ok: true, score: r.score, floor };
  });
}

const INTENT = fileURLToPath(new URL('..', import.meta.url));

/** This tree: the catalogue, the blocks under intent/blocks, and their results under intent/eval/mutation. */
export function certifyTree(root: string = INTENT): Verdict[] {
  const cat = JSON.parse(readFileSync(join(root, 'catalog', 'catalog.json'), 'utf8')) as { blocks: CatalogBlock[] };
  return certify(cat.blocks, {
    source: (b) => existsSync(join(root, 'blocks', b, 'index.ts')),
    result: (b) => {
      const p = join(root, 'eval', 'mutation', `${b}.json`);
      return existsSync(p) ? (JSON.parse(readFileSync(p, 'utf8')) as MutationResult) : undefined;
    },
    current: (b) => fingerprint(b, join(root, 'blocks')),
  });
}

export function report(v: readonly Verdict[]): string {
  const bad = v.filter((x): x is Extract<Verdict, { ok: false }> => !x.ok);
  const lines = bad.map((x) => `  ${x.block.padEnd(22)} ${x.why.padEnd(13)} ${x.score === null ? '   -' : x.score.toFixed(1).padStart(5)} / ${x.floor}`);
  return `${v.length - bad.length} of ${v.length} catalogued blocks certified${bad.length ? `; not certified:\n${lines.join('\n')}` : ''}`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const v = certifyTree();
  console.log(report(v));
  process.exitCode = v.every((x) => x.ok) ? 0 : 1;
}
