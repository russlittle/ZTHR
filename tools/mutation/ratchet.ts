/**
 * Backstop: compare current results with the last committed ones. Fails if a block's score dropped or a previously
 * killed mutant survives again. Also writes a floors proposal for a person to sign (never into control/).
 *   node tools/mutation/ratchet.ts [block...]     (default: every block with a result file)
 */
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { RESULTS, ROOT, compareResults, floorsProposal, git, loadResult, loadRulings, rel, remaining, rulingsPath, type BlockResult } from './lib.ts';
import { mkdirSync, writeFileSync } from 'node:fs';
import { ratchetVerdict } from '../../intent/src/fixtures/verdict.ts';

/** Blocks with a certificate in the last commit. */
export function committedBlocks(): string[] | null {
  const r = git(['ls-tree', '--name-only', 'HEAD', 'intent/eval/mutation/']);
  return r.ok ? r.out.split('\n').filter((f) => f.endsWith('.json')).map((f) => f.split('/').pop()!.replace(/\.json$/, '')) : null;
}

export function committed(block: string): BlockResult | undefined {
  const r = git(['show', `HEAD:intent/eval/mutation/${block}.json`]);
  return r.ok ? (JSON.parse(r.out) as BlockResult) : undefined;
}

if (import.meta.main) {
  let blocks = process.argv.slice(2).filter((a) => !a.startsWith('--'));
  // Every block measured now, and every block with a committed certificate: a certificate that is gone was not
  // measured, which is not the same as not having fallen.
  if (!blocks.length) {
    const committedList = committedBlocks();
    // A list of committed certificates that cannot be read is not an empty list: nothing can be shown to hold.
    if (committedList === null) {
      console.log(JSON.stringify({ ok: false, state: 'not run', why: 'the committed certificates cannot be listed' }));
      process.exit(1);
    }
    blocks = [...new Set([...readdirSync(RESULTS).filter((f) => f.endsWith('.json')).map((f) => f.replace(/\.json$/, '')), ...committedList])].sort();
  }
  const verdict = ratchetVerdict(blocks, committed, loadResult, compareResults);
  const regressions = verdict.regressions;
  const rows = blocks.flatMap((b) => {
    const cur = loadResult(b);
    if (!cur) return [];
    const left = remaining(cur, loadRulings(b)).length;
    return [{ block: b, score: cur.score, survivors: cur.survivors.length, equivalents: cur.survivors.length - left }];
  });
  const date = new Date().toISOString().slice(0, 10);
  const dir = join(ROOT, 'tools', 'mutation', 'proposals');
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `mutation-floors-${date}.md`);
  writeFileSync(path, floorsProposal(date, rows));
  console.log(JSON.stringify({ ok: verdict.state === 'pass', state: verdict.state, checked: blocks.length, regressions, notRun: verdict.notRun, proposal: rel(path), note: 'control/ is person-only; a person moves and signs the proposal' }, null, 2));
  // exitCode, not exit(): exit() ends the process before a piped stdout drains, cutting the report at 64 KiB.
  // A block with no current measurement is NOT RUN, and fails like a fall: it has not been shown to hold.
  process.exitCode = verdict.state === 'pass' ? 0 : 1;
}
