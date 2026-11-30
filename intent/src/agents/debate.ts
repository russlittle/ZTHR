/**
 * The advocates' debate, at the friction edges only. Each family argues one side of an edge, independently, with a
 * concrete proposal: cut what nobody needs, merge, simplify, or change the solution. A proposal never touches the
 * person's words. The gauge applies it to a copy, walks both as a person who takes every default would, and keeps
 * it only when no one is worse off and something is removed or someone raised. Kept proposals go to the holder as
 * recommended redlines.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { nextNextNext } from '../defaults.ts';
import { edges, keep, type Edge } from '../loop.ts';

export type ProposalKind = 'cut' | 'merge' | 'simplify' | 'change';

export interface Proposal {
  readonly kind: ProposalKind;
  /** The balloons the proposal changes; all must be on the edge. */
  readonly balloons: readonly number[];
  /** The words that replace the lines those balloons come from; none for a cut. */
  readonly words?: string;
}

export interface Argument {
  readonly edge: string;
  readonly side: string;
  readonly family: string;
  readonly argument: string;
  readonly proposal: Proposal;
  readonly kept: boolean;
  readonly why: string;
  readonly at: string;
}

type Input = Parameters<typeof nextNextNext>[0];

/** A workspace as the engine reads it. */
export function wsInput(dir: string): Input {
  const list = (d: string) => readdirSync(join(dir, d)).filter((f) => !f.startsWith('.')).sort();
  return {
    files: list('sources').map((f) => ({ path: f, text: readFileSync(join(dir, 'sources', f), 'utf8') })),
    readings: list('readings').map((f) => JSON.parse(readFileSync(join(dir, 'readings', f), 'utf8')) as unknown),
    answers: JSON.parse(readFileSync(join(dir, 'answers.json'), 'utf8')),
  } as Input;
}

export function edgesOf(input: Input): Edge[] {
  const w = nextNextNext(input);
  return edges(w.prepared, w.review);
}

/**
 * The proposal applied to a copy of the person's words: the lines its balloons come from are cut, or replaced by
 * the proposed words. A balloon read from rough words has no line of its own; then the words are added as a line.
 */
export function apply(input: Input, p: Proposal): Input {
  const w = nextNextNext(input);
  const lines = new Map<string, Set<number>>();
  for (const s of w.prepared.statements.filter((x) => p.balloons.includes(x.balloon))) {
    const o = s.supplied.kind === 'person' ? s.supplied.origin : undefined;
    if (o) lines.set(o.path, (lines.get(o.path) ?? new Set()).add(o.line));
  }
  const words = (p.words ?? '').trim();
  let placed = false;
  const files = input.files.map((f) => {
    const cut = lines.get(f.path);
    if (!cut) return f;
    const out: string[] = [];
    f.text.split('\n').forEach((l, i) => {
      if (!cut.has(i + 1)) return void out.push(l);
      if (p.kind !== 'cut' && words && !placed) {
        out.push(/^\s*-\s/.test(l) ? `- ${words}` : words);
        placed = true;
      }
    });
    return { ...f, text: out.join('\n') };
  });
  if (p.kind !== 'cut' && words && !placed && files[0]) files[0] = { ...files[0], text: `${files[0].text.replace(/\s*$/, '')}\n\n${words}\n` };
  return { ...input, files };
}

/** The gauge's verdict on one proposal. */
export function judge(input: Input, p: Proposal): { kept: boolean; why: string } {
  const before = nextNextNext(input);
  const after = nextNextNext(apply(input, p));
  if (after.stops.length > before.stops.length) return { kept: false, why: 'it leaves the person a question with nothing to take' };
  const v = keep({ p: before.prepared, r: before.review }, { p: after.prepared, r: after.review });
  return { kept: v.keep, why: v.why };
}

/** Why an argument may not be made, or null when it may. */
export function refusal(edge: Edge | undefined, side: string, family: string, p: Proposal, made: readonly Argument[]): string | null {
  if (!edge) return 'no such edge in this round';
  if (edge.sides.length && !edge.sides.includes(side)) return `argue one of this edge's sides: ${edge.sides.join(' or ')}`;
  if (made.some((a) => a.edge === edge.id && a.family === family)) return `${family} has already argued this edge: one side, once`;
  if (!p.balloons.length || p.balloons.some((b) => !edge.balloons.includes(b))) return `a proposal changes balloons on this edge: ${edge.balloons.join(', ')}`;
  if (p.kind !== 'cut' && !(p.words ?? '').trim()) return 'say the words the proposal puts in their place';
  return null;
}
