/**
 * Three-valued verdicts (ZTHR Pattern 9): pass, fail, or not run. Nothing here converts "not run" into a pass. Kept
 * free of dependencies so any tool (the mutation ratchet among them) can use it.
 */
export type State = 'pass' | 'fail' | 'not run';

/** The only way to release: every required verdict ran and passed. Anything not run withholds the release. */
export function releasable(verdicts: Readonly<Record<string, State | undefined>>, required: readonly string[]): { ok: boolean; why: string[] } {
  const why: string[] = [];
  for (const r of required) {
    const v = verdicts[r];
    if (v === undefined || v === 'not run') why.push(`${r}: NOT RUN`);
    else if (v === 'fail') why.push(`${r}: failed`);
  }
  return { ok: why.length === 0, why };
}

/**
 * The ratchet's verdict over blocks, three-valued: a block whose committed certificate has no current measurement was
 * not measured, which is NOT RUN, never "no regression".
 */
export function ratchetVerdict<R>(blocks: readonly string[], committed: (b: string) => R | undefined, current: (b: string) => R | undefined, compare: (prev: R | undefined, cur: R) => readonly unknown[]): { state: State; regressions: unknown[]; notRun: string[] } {
  const regressions: unknown[] = [];
  const notRun: string[] = [];
  for (const b of blocks) {
    const cur = current(b);
    const prev = committed(b);
    if (!cur) {
      if (prev) notRun.push(b);
      continue;
    }
    regressions.push(...compare(prev, cur));
  }
  return { state: regressions.length ? 'fail' : notRun.length ? 'not run' : 'pass', regressions, notRun };
}
