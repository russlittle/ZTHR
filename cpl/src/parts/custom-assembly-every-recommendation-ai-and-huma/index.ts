/**
 * Every recommendation is kept: the AI's and each person's, every version, with the rubric and curricular map
 * version it used. A new version is appended; nothing is replaced or deleted. Two versions can be compared line by
 * line (the text-diff block).
 */
import { diffLines } from '../../../../intent/blocks/text-diff/index.ts';

export interface Recommendation {
  readonly by: string;
  readonly kind: 'ai' | 'evaluator' | 'synthesis' | 'committee';
  readonly credits: number;
  readonly level: string;
  readonly liberalArts: boolean;
  readonly title: string;
  readonly rubricVersion: string;
  readonly mapVersion: string;
  readonly note?: string;
}

export interface Version extends Recommendation {
  readonly version: number;
  readonly at: string;
}

/** The list with one more version on the end; the versions already there are kept as they were. */
export function addVersion(list: readonly Version[], r: Recommendation, at: Date): Version[] {
  return [...list, { ...r, version: list.length + 1, at: at.toISOString() }];
}

/** Refuses any change to the history but an append. */
export function assertKept(before: readonly Version[], after: readonly Version[]): void {
  if (after.length < before.length) throw new Error('a recommendation version was deleted: versions are kept');
  before.forEach((v, i) => {
    if (JSON.stringify(v) !== JSON.stringify(after[i])) throw new Error(`recommendation version ${v.version} was changed: versions are kept as they were`);
  });
}

const lines = (v: Version) => [`By: ${v.by} (${v.kind})`, `Title: ${v.title}`, `Credits: ${v.credits}`, `Level: ${v.level}`, `Liberal arts: ${v.liberalArts ? 'yes' : 'no'}`, `Rubric: ${v.rubricVersion}`, `Map: ${v.mapVersion}`, ...(v.note ? [`Note: ${v.note}`] : [])].join('\n');

/** What changed from one version to the next, line by line. */
export function compare(a: Version, b: Version): { op: 'same' | 'removed' | 'added'; text: string }[] {
  const d = diffLines(lines(a), lines(b));
  return d.segs.flatMap((s) =>
    Array.from({ length: s.len }, (_, i) =>
      s.type === 'equal' ? { op: 'same' as const, text: d.a.lines[s.aStart + i]! } : s.type === 'delete' ? { op: 'removed' as const, text: d.a.lines[s.aStart + i]! } : { op: 'added' as const, text: d.b.lines[s.bStart + i]! },
    ),
  );
}
