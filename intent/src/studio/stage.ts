/**
 * Where a piece of studio work stands, worked out from the work itself the same way every time: by the studio as the
 * person works, and by the built-in examples when they are opened, so an example shown as signed or released is
 * signed or released by the same rule the studio applies.
 */
import { sha256 } from '../hash.ts';
import type { Prepared } from '../pipeline.ts';
import { stageOf, type Stage } from '../progress.ts';
import { release } from '../release.ts';
import type { Ballooned } from '../frame.ts';

export interface Issued {
  readonly revision: number;
  readonly reason: string | null;
  readonly package: string;
  readonly ready: boolean;
  readonly datum: { revision: number; statements: Ballooned[] };
  readonly balloons: Record<string, number>;
}

export interface Work {
  readonly words: string;
  readonly releases: readonly Issued[];
  readonly signed: { readonly datum: string } | null;
}

/** The next revision, as the studio would build it: after the last one issued, with its reason. */
export function nextRelease(p: Prepared, releases: readonly Issued[], reason?: string) {
  const last = releases.at(-1);
  return release(p, { revision: (last?.revision ?? 0) + 1, ...(last ? { prior: { revision: last.revision, datum: last.datum } } : {}), ...(reason ? { reason } : {}) });
}

/** What a signature is taken on: the datum of the next revision. Change a word and it changes. */
export const datumHash = (p: Prepared, releases: readonly Issued[]): string => sha256(nextRelease(p, releases, 'check').files['datum.json']!);

export const isSignedFor = (p: Prepared, w: Work, hash = datumHash(p, w.releases)): boolean => !!w.signed && !p.questions.length && !p.unread.length && w.signed.datum === hash;

/** True when the last revision issued is ready and rebuilding it gives the same package. */
export function releasedNow(p: Prepared, releases: readonly Issued[]): boolean {
  const last = releases.at(-1);
  if (!last || !last.ready) return false;
  const before = releases.at(-2);
  const again = release(p, { revision: last.revision, ...(before ? { prior: { revision: before.revision, datum: before.datum }, reason: last.reason ?? '' } : {}) });
  return (JSON.parse(again.files['manifest.json']!) as { package: string }).package === last.package;
}

export function studioStage(p: Prepared, w: Work, hash?: string): Stage {
  if (releasedNow(p, w.releases)) return 'released';
  if (!w.words.trim()) return 'rough';
  return stageOf(p, false, isSignedFor(p, w, hash));
}
