/**
 * The factory remediates its own gaps. Every walk runs the whole maturity loop on a workspace: next, next, next, the
 * pedantry gauge on its questions, the friction edges, the advocates' debate at each edge, and the provenance of its
 * grade. Each finding becomes a gap record in the shape maintenance accepts a tag (what, where, how it is known, and
 * the command that will prove it fixed), and the floor works the open ones as remediation orders.
 *
 * The loop's fail-safes hold the remediation as they hold the design rounds:
 *   - a round orders at most MAX_ORDERS gaps, sharpest first, as a round argues at most MAX_REACH edges;
 *   - a gap tried MAX_ATTEMPTS times, or that comes back after it was closed that often, is escalated to a person and
 *     never ordered again by the loop;
 *   - a remediation order may never edit a measure (the review, its tests, the gates, a workspace's words or answers):
 *     the gauge is never changed to pass the part;
 *   - a gap closes only on evidence the worker does not control: the walk itself, run by the factory, no longer finds
 *     it, on a named tree. A worker's say-so closes nothing.
 *   - a debate's verdict is recomputed by the gauge; a seat's claim that its proposal was kept counts for nothing.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sha256 } from './hash.ts';
import { nextNextNext, pedantic } from './defaults.ts';
import { edges, MAX_REACH } from './loop.ts';
import { provisional } from './provenance.ts';
import { workspaceReview } from './admission.ts';
import { judge, refusal, type Argument } from './agents/debate.ts';
import { unsupported, type Evidence } from './agents/pedantry.ts';
import type { Order } from './floor.ts';

type Input = Parameters<typeof nextNextNext>[0];

export type GapKind = 'stop' | 'pedantic' | 'edge' | 'debate' | 'redline' | 'provisional' | 'review';

/** Who works a gap: the floor's agents, the seats (model families, which need the plant live), or the holder. */
export type Worker = 'floor' | 'seats' | 'holder';

export interface Finding {
  readonly kind: GapKind;
  readonly what: string;
  readonly where: string;
  /** How it is known. */
  readonly evidence: string;
  readonly worker: Worker;
  /** Sharpness, for the round's cap: higher first. */
  readonly weight: number;
}

export interface Gap extends Finding {
  readonly id: string;
  readonly workspace: string;
  readonly status: 'open' | 'ordered' | 'closed' | 'escalated';
  readonly attempts: number;
  /** Times it came back after it was closed. */
  readonly reopened: number;
  /** The command that proves it fixed: the walk no longer finds it. */
  readonly proves: string;
  readonly closedBy?: Evidence;
}

export const MAX_ATTEMPTS = 3;
export const MAX_ORDERS = MAX_REACH;

/** The measures: no remediation order may edit any of these. */
export const MEASURES: readonly string[] = [
  'intent/src/review.ts',
  'intent/src/provenance.ts',
  'intent/src/admission.ts',
  'intent/src/loop.ts',
  'intent/src/agents/pedantry.ts',
  'intent/src/defaults.ts',
  'intent/test/**',
  'intent/tools/gates.ts',
  'intent/eval/mutation/**',
  'tools/mutation/**',
  'intent/examples/**',
  'intent/factory/walks/**',
  'intent/factory/self/**',
  'intent/own-intent/**',
  'control/**',
];

const glob = (g: string) => new RegExp(`^${g.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*/g, '\u0000').replace(/\*/g, '[^/]*').replace(/\u0000/g, '.*')}$`);
export const isMeasure = (path: string): boolean => MEASURES.some((m) => glob(m).test(path) || (m.endsWith('/**') && path === m.slice(0, -3)));

/** Debate arguments the seats made, as the agent API records them. */
export function argumentsOf(ws: string): Argument[] {
  const f = join(ws, 'agents', 'arguments.jsonl');
  return existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Argument) : [];
}

/** One walk with every gauge on the loop, as findings. `ws` is where the seats' readings and arguments are kept. */
export function walk(input: Input, ws?: string, made: readonly Argument[] = ws ? argumentsOf(ws) : []): Finding[] {
  const w = nextNextNext(input);
  const out: Finding[] = [];
  for (const q of w.stops) out.push({ kind: 'stop', what: `a question offers nothing to take: ${q.text}`, where: `question ${q.id}`, evidence: 'next, next, next stopped here', worker: 'floor', weight: 3 });
  for (const q of pedantic(input, w)) out.push({ kind: 'pedantic', what: `a question no answer changes: ${q.text}`, where: `question ${q.id}`, evidence: 'every option leaves the schematic the same', worker: 'floor', weight: 1 });
  for (const e of edges(w.prepared, w.review)) {
    out.push({ kind: 'edge', what: `${e.kind}: ${e.sides.join(' vs ') || e.id}`, where: `balloons ${e.balloons.join(', ') || 'none'}`, evidence: e.ask, worker: 'floor', weight: e.kind === 'reach' ? 2 : 1 });
    // The debate at the edge: two families, each a side, independently. The gauge, not the seat, decides.
    const here = made.filter((a) => a.edge === e.id && !refusal(e, a.side, a.family, a.proposal, made.filter((b) => b !== a && b.at < a.at)));
    const families = new Set(here.map((a) => a.family));
    if (families.size < 2) out.push({ kind: 'debate', what: `the advocates' debate has not run at ${e.id}: ${families.size} of 2 families argued`, where: `edge ${e.id}`, evidence: 'no argument from a live seat is recorded', worker: 'seats', weight: 2 });
    for (const a of here) {
      const v = judge(input, a.proposal);
      if (v.kept) out.push({ kind: 'redline', what: `${a.family} proposes to ${a.proposal.kind} balloons ${a.proposal.balloons.join(', ')}: ${v.why}`, where: `edge ${e.id}`, evidence: 'the gauge kept it on a walked copy', worker: 'holder', weight: 2 });
    }
  }
  const g = provisional(w.prepared, w.review);
  if (g.provisional) out.push({ kind: 'provisional', what: `grade ${g.overall} is provisional: ${g.resting.length} checks hold only on defaults nobody confirmed (confirmed alone: ${g.confirmedOverall})`, where: g.resting.slice(0, 5).join(', '), evidence: `${g.unconfirmed} statements the factory filled in are unconfirmed`, worker: 'holder', weight: 1 });
  if (ws) {
    const r = workspaceReview(ws);
    if (r.status !== 'ADMITTED') out.push({ kind: 'review', what: `multi-model reading ${r.status}`, where: 'readings/', evidence: r.why.join('; '), worker: 'seats', weight: 3 });
  }
  return out;
}

/** A finding's stable identity: the same finding in the same workspace is the same gap. */
export const gapId = (workspace: string, f: Pick<Finding, 'kind' | 'what' | 'where'>) => sha256(`${workspace}\n${f.kind}\n${f.what}\n${f.where}`).slice(0, 16);

/**
 * The queue after a walk. New findings open gaps. A gap still found stays as it is. A gap no longer found closes only
 * with the walk's own evidence. A closed gap found again reopens, and one reopened MAX_ATTEMPTS times is escalated.
 */
export function reconcile(workspace: string, before: readonly Gap[], found: readonly Finding[], evidence: Evidence, proves: (id: string) => string): Gap[] {
  const now = new Map(found.map((f) => [gapId(workspace, f), f]));
  const out: Gap[] = [];
  const seen = new Set<string>();
  for (const g of before) {
    seen.add(g.id);
    const f = now.get(g.id);
    if (g.status === 'escalated' && f) out.push(g);
    else if (f && g.status === 'closed') {
      const reopened = g.reopened + 1;
      const { closedBy: _closed, ...rest } = g;
      out.push({ ...rest, status: reopened >= MAX_ATTEMPTS ? 'escalated' : 'open', reopened });
    } else if (f) out.push(g);
    else if (g.status !== 'closed') {
      const why = unsupported({ claim: `gap ${g.id} closed`, evidence });
      out.push(why ? g : { ...g, status: 'closed', closedBy: evidence });
    } else out.push(g);
  }
  for (const [id, f] of now) if (!seen.has(id)) out.push({ ...f, id, workspace, status: f.worker === 'floor' ? 'open' : 'escalated', attempts: 0, reopened: 0, proves: proves(id) });
  return out;
}

/** Where a floor remediation may work, by what it is. Never a measure. */
const WHERE: Record<GapKind, readonly string[]> = {
  stop: ['intent/src/questions.ts', 'intent/src/pipeline.ts', 'intent/lexicon/**', 'intent/catalog/**'],
  pedantic: ['intent/src/questions.ts', 'intent/src/pipeline.ts'],
  edge: ['intent/src/manifest.ts', 'intent/catalog/**', 'intent/blocks/**', 'intent/lexicon/**'],
  debate: [],
  redline: [],
  provisional: [],
  review: [],
};

/** The floor's remediation orders for one round: open floor gaps, sharpest first, at most MAX_ORDERS. */
export function remediationOrders(gaps: readonly Gap[], pilot = true): { orders: Order[]; escalated: Gap[]; queue: Gap[] } {
  const queue: Gap[] = [];
  const escalated: Gap[] = [];
  for (const g of gaps) {
    if (g.status === 'escalated') escalated.push(g);
    else if ((g.status === 'open' || g.status === 'ordered') && g.attempts >= MAX_ATTEMPTS) {
      const e = { ...g, status: 'escalated' as const };
      escalated.push(e);
      queue.push(e);
    } else queue.push(g);
  }
  const work = queue.filter((g) => (g.status === 'open' || g.status === 'ordered') && g.worker === 'floor').sort((a, b) => b.weight - a.weight || a.id.localeCompare(b.id)).slice(0, MAX_ORDERS);
  const ids = new Set(work.map((g) => g.id));
  const orders: Order[] = work.map((g, i) => {
    const mayEdit = WHERE[g.kind].filter((p) => !isMeasure(p));
    return {
      id: `gap-${g.id}`,
      seq: i + 1,
      kind: 'remediate',
      part: g.what.slice(0, 80),
      balloons: [],
      blocks: [],
      after: [],
      mayEdit,
      journeys: [],
      acceptance: [g.proves],
      pilot,
      prompt: [`Remediate gap ${g.id} in ${g.workspace} (attempt ${g.attempts + 1} of ${MAX_ATTEMPTS}).`, `What: ${g.what}`, `Where: ${g.where}`, `How it is known: ${g.evidence}`, `You may change only: ${mayEdit.join(', ')}. Never a measure: the review, its tests, the gates or the workspace's words.`, `It is done when this exits 0, run by the factory: ${g.proves}`].join('\n\n'),
    };
  });
  return { orders, escalated, queue: queue.map((g) => (ids.has(g.id) ? { ...g, status: 'ordered' as const, attempts: g.attempts + 1 } : g)) };
}
