/**
 * Whether the multi-model review ran, and what it may say. A reviewer that did not run has approved nothing: a review
 * that was not live reports NOT RUN, never success. A review that fewer than three model families returned is
 * INCOMPLETE, and an incomplete review cannot grade anything releasable. Only ADMITTED lets a release be called
 * releasable, and a release always records which of the four it had.
 *
 * Two records are read. A change to the repository is reviewed by the crew's panel (tools/crew/review.ts writes
 * intent/factory/reviews/<sha>.json with each seat's family, provider response id and the reviewed tree). A product's
 * intent is read by the seats (intent/tools/seats.sh): each family's reading in readings/<family>.json, and the
 * agents' log entry from the API call that made it. A reading made by hand counts for the comparison, never toward
 * the families that read through the seats.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export type ReviewStatus = 'NOT RUN' | 'INCOMPLETE' | 'BLOCKED' | 'ADMITTED';

/** Three model families, or the review is incomplete. */
export const FAMILIES_REQUIRED = 3;

export interface ReviewOutcome {
  readonly status: ReviewStatus;
  /** The families that returned a verdict or a reading through a live seat. */
  readonly families: readonly string[];
  readonly why: readonly string[];
}

export const NOT_RUN: ReviewOutcome = { status: 'NOT RUN', families: [], why: ['no multi-model review ran: nothing was reviewed, so nothing is approved'] };

/** Only an admitted review lets a product be graded releasable. */
export const admits = (r: ReviewOutcome | undefined): boolean => r?.status === 'ADMITTED';

interface Seat {
  readonly family?: unknown;
  readonly verdict?: unknown;
  readonly responseId?: unknown;
}

/**
 * The crew panel's record for one change, judged for the tree it claims to have reviewed. A missing record, or one
 * for another tree, is NOT RUN; fewer than three families with a provider response id is INCOMPLETE; any block is
 * BLOCKED. The record's own `admitted` flag is never trusted: it is recomputed from the seats.
 */
export function prReview(record: unknown, tree: string): ReviewOutcome {
  if (!record || typeof record !== 'object') return NOT_RUN;
  const r = record as { tree?: unknown; seats?: unknown };
  if (typeof r.tree !== 'string' || r.tree !== tree) return { status: 'NOT RUN', families: [], why: [`the review record is for tree ${String(r.tree).slice(0, 12)}, not the tree under review ${tree.slice(0, 12)}`] };
  const seats = (Array.isArray(r.seats) ? r.seats : []) as Seat[];
  const returned = seats.filter((s) => (s.verdict === 'pass' || s.verdict === 'block') && typeof s.responseId === 'string' && s.responseId && typeof s.family === 'string' && s.family);
  const families = [...new Set(returned.map((s) => s.family as string))];
  const blocks = returned.filter((s) => s.verdict === 'block');
  if (blocks.length) return { status: 'BLOCKED', families, why: blocks.map((s) => `${String(s.family)} blocks`) };
  if (!families.length) return { status: 'NOT RUN', families, why: ['no seat returned a verdict with a provider response id'] };
  if (families.length < FAMILIES_REQUIRED) return { status: 'INCOMPLETE', families, why: [`only ${families.length} model famil${families.length === 1 ? 'y' : 'ies'} (${families.join(', ')}) returned a verdict; ${FAMILIES_REQUIRED} are required`] };
  return { status: 'ADMITTED', families, why: [] };
}

/** The review record for a commit, if one was committed. */
export function recordFor(repo: string, sha: string): unknown {
  const f = join(repo, 'intent', 'factory', 'reviews', `${sha}.json`);
  return existsSync(f) ? (JSON.parse(readFileSync(f, 'utf8')) as unknown) : undefined;
}

/**
 * The families that read a workspace's intent through the seats: a reading in readings/ whose family also has a
 * successful reading_submit in the agents' log. Readings made by hand are listed apart and never counted.
 */
export function seatReadings(ws: string): { seats: string[]; byHand: string[] } {
  const dir = join(ws, 'readings');
  const read = existsSync(dir)
    ? readdirSync(dir)
        .filter((f) => f.endsWith('.json'))
        .map((f) => {
          try {
            return String((JSON.parse(readFileSync(join(dir, f), 'utf8')) as { family?: unknown }).family ?? '');
          } catch {
            return '';
          }
        })
        .filter(Boolean)
    : [];
  const log = join(ws, 'agents', 'log.jsonl');
  const submitted = new Set<string>();
  if (existsSync(log))
    for (const line of readFileSync(log, 'utf8').split('\n').filter(Boolean)) {
      try {
        const e = JSON.parse(line) as { tool?: string; outcome?: string; session?: { family?: string } };
        if (e.tool === 'reading_submit' && e.outcome === 'ok' && e.session?.family) submitted.add(e.session.family);
      } catch {
        /* a line that does not parse proves nothing */
      }
    }
  const families = [...new Set(read)];
  return { seats: families.filter((f) => submitted.has(f)), byHand: families.filter((f) => !submitted.has(f)) };
}

/** A workspace's multi-model reading as a review outcome: three families through the seats, or it is not complete. */
export function workspaceReview(ws: string): ReviewOutcome {
  const { seats, byHand } = seatReadings(ws);
  const hand = byHand.length ? [`read by hand, not counted: ${byHand.join(', ')}`] : [];
  if (!seats.length) return { status: 'NOT RUN', families: [], why: ['no model family read this intent through the seats', ...hand] };
  if (seats.length < FAMILIES_REQUIRED) return { status: 'INCOMPLETE', families: seats, why: [`only ${seats.length} model famil${seats.length === 1 ? 'y' : 'ies'} (${seats.join(', ')}) read it through the seats; ${FAMILIES_REQUIRED} are required`, ...hand] };
  return { status: 'ADMITTED', families: seats, why: hand };
}

/**
 * Problems with a review workflow: the path taken when the review is not live must fail and say NOT RUN, and the
 * review must run on pull requests to main. Read as text, so a planted workflow is judged the same way as the real one.
 */
export function workflowProblems(yaml: string): string[] {
  const out: string[] = [];
  const job = /\n  not-live:\n([\s\S]*?)(?=\n  [a-z][\w-]*:\n|$)/.exec(yaml);
  if (job) {
    if (!/\bexit 1\b/.test(job[1]!)) out.push('the not-live path succeeds: a review that did not run must fail');
    if (!/NOT RUN/.test(job[1]!)) out.push('the not-live path does not say NOT RUN');
  }
  const on = /\non:\n([\s\S]*?)\n(?=[a-z])/.exec(yaml)?.[1] ?? '';
  if (!/\n?\s+pull_request:\s*\n\s+branches:\s*\[[^\]]*\bmain\b/.test(on)) out.push('the review does not run on pull requests to main');
  return out;
}

/** Problems with the live rules: main must require the Review check. */
export function rulesProblems(rules: { branches?: Record<string, { required_checks?: readonly string[] }> }): string[] {
  const req = rules.branches?.['main']?.required_checks ?? [];
  return req.some((c) => /^Review\b/.test(c)) ? [] : ['main does not require the Review check: a change can merge with no multi-model review'];
}
