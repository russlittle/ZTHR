/**
 * The maturity loop. A design gets better in rounds: walk it as a person who takes every default would, find
 * where the people it serves pull against each other, argue those trade-offs from each side, and keep only the
 * changes the gauge says made it better for everyone. A round that keeps nothing is the fixed point: as mature as
 * this revision gets.
 *
 * The edges are found in code, never by impression, and the debate happens only at them. Each side is argued by a
 * seat from a different model family, independently. Neither seat decides: a proposal is kept only if no person's
 * grade drops and it either removes something or raises someone. Kept proposals go to the holder as recommended
 * redlines; nothing changes their words without them.
 */
import { nameHead } from './names.ts';
import type { Ballooned } from './frame.ts';
import { manifest } from './manifest.ts';
import type { Prepared } from './pipeline.ts';
import type { Review } from './review.ts';
import { words } from './diff.ts';

export type EdgeKind = 'reach' | 'unneeded' | 'strictness' | 'behind';

/** A place the people it serves pull against each other, or the design carries something no one needs. */
export interface Edge {
  readonly id: string;
  readonly kind: EdgeKind;
  /** The people on each side; one side for a part nobody needs. */
  readonly sides: readonly string[];
  readonly balloons: readonly number[];
  /** What the advocates are asked to settle. */
  readonly ask: string;
}

const ASK: Record<EdgeKind, string> = {
  reach: 'One person needs this to do their part; another is protected from it. Argue for the narrowest reach that still lets the work be done, or a different way to do the work.',
  unneeded: 'No person comes to do this. Argue whether it is needed at all, or what person and outcome it serves that the schematic does not say.',
  strictness: 'This measure is held to the strictest tolerance, and the people who must meet it are not the people it serves. Argue whether the strictness is worth what it costs them, or how to make it cheap to meet.',
  behind: 'This person is served less well than the others. Argue what would bring them up without taking from anyone else.',
};

/** The most reach edges one round takes on. */
export const MAX_REACH = 5;

const ORDER = ['A', 'A-', 'B+', 'B', 'B-', 'C+', 'C', 'C-', 'D', 'F'];
const rank = (g: string) => (ORDER.includes(g) ? ORDER.indexOf(g) : ORDER.length);
const head = nameHead;
const mentions = (text: string, who: string) => head(who).length > 2 && new RegExp(`\\b${head(who)}`).test(text.toLowerCase());
const overlap = (a: string, b: string) => {
  const x = words(a);
  return [...words(b)].filter((w) => x.has(w)).length;
};

/** The friction edges of one walked design. */
export function edges(p: Prepared, r: Review): Edge[] {
  const out: Edge[] = [];
  const st = p.statements;
  const nevers = st.filter((s) => s.slot === 'constraints' && /^never\b/i.test(s.text));
  const does = st.filter((s) => s.slot === 'constraints' && !/^never\b/i.test(s.text));
  const people = r.people.filter((x) => x.side !== 'variant');
  const primary = people.find((x) => x.side === 'primary');

  // Reach: what one person comes to do touches what protects another. A name is matched on its own first word, and
  // a generic one ("staff", "people") names no one in particular, so it is not matched at all. One edge per pair.
  const GENERIC = new Set(['staff', 'people', 'user', 'person', 'team', 'member', 'other', 'anyone']);
  const named = (who: string) => !GENERIC.has(head(who)) && head(who).length > 2;
  const reach = new Map<string, { a: string; b: string; balloons: Set<number>; score: number }>();
  for (const a of people.filter((x) => named(x.name)))
    for (const d of does.filter((s) => mentions(s.text, a.name)))
      for (const b of people.filter((x) => x !== a && head(x.name) !== head(a.name))) {
        const protects = (n: Ballooned) => (named(b.name) && mentions(n.text, b.name)) || (b === primary && !people.some((x) => x !== b && named(x.name) && mentions(n.text, x.name)));
        for (const g of nevers.filter((n) => protects(n))) {
          // How much of the protecting rule the other person's work touches: half its meaning words, at least two.
          const rule = words(g.text.replace(/^never:?\s*/i, ''));
          const hit = overlap(d.text, g.text.replace(/^never:?\s*/i, ''));
          if (hit < 2 || hit / Math.max(1, rule.size) < 0.5) continue;
          const k = [a.name, b.name].sort().join('|');
          const e = reach.get(k) ?? { a: a.name, b: b.name, balloons: new Set<number>(), score: 0 };
          e.balloons.add(d.balloon).add(g.balloon);
          e.score = Math.max(e.score, hit / rule.size);
          reach.set(k, e);
        }
      }
  // A round argues the sharpest edges, not every brush: a debate per pair is noise, and people stop listening.
  for (const [k, e] of [...reach].sort((x, y) => y[1].score - x[1].score).slice(0, MAX_REACH)) out.push({ id: `reach:${k}`, kind: 'reach', sides: [e.a, e.b], balloons: [...e.balloons].sort((x, y) => x - y), ask: ASK.reach });

  // Unneeded: a part made new for this product that no journey walks.
  for (const l of manifest(p).lines.filter((x) => x.source === 'make: new' && !x.journeys.length))
    out.push({ id: `unneeded:${l.part}`, kind: 'unneeded', sides: [], balloons: [...l.balloons], ask: ASK.unneeded });

  // Strictness: a measure held to every time, that names someone other than the people it serves.
  for (const m of st.filter((s): s is Ballooned => s.slot === 'measures' && /^(every time|always|every one)$/i.test(s.tolerance ?? '')))
    for (const o of people.filter((x) => x.side === 'other' && mentions(m.text, x.name)))
      out.push({ id: `strictness:${m.balloon}:${head(o.name)}`, kind: 'strictness', sides: [o.name, primary?.name ?? 'the people it serves'], balloons: [m.balloon], ask: ASK.strictness });

  // Behind: anyone graded below the best-served person.
  const best = Math.min(...people.map((x) => rank(x.grade)));
  for (const x of people.filter((y) => rank(y.grade) > best)) out.push({ id: `behind:${head(x.name)}`, kind: 'behind', sides: [x.name], balloons: x.balloon ? [x.balloon] : [], ask: ASK.behind });

  return [...new Map(out.map((e) => [e.id, e])).values()];
}

/** The gauge: a proposal is kept only if no one is worse off and it removes something or raises someone. */
export function keep(before: { p: Prepared; r: Review }, after: { p: Prepared; r: Review }): { keep: boolean; why: string } {
  const grades = (r: Review) => new Map(r.people.map((x) => [x.name, x.grade]));
  const b = grades(before.r);
  const a = grades(after.r);
  const dropped = [...b].filter(([n, g]) => a.has(n) && rank(a.get(n)!) > rank(g)).map(([n]) => n);
  if (dropped.length) return { keep: false, why: `worse for ${dropped.join(', ')}` };
  // Losing something a person comes to do is worse off, whatever it saves: a cut never takes the point of the product.
  const goals = new Map(after.r.people.map((x) => [x.name, new Set(x.comesTo)]));
  const lost = before.r.people.flatMap((x) => (goals.has(x.name) ? x.comesTo.filter((g) => !goals.get(x.name)!.has(g)).map((g) => `${x.name}: ${g}`) : []));
  if (lost.length) return { keep: false, why: `takes away what people come to do (${lost.slice(0, 3).join('; ')}${lost.length > 3 ? '; …' : ''})` };
  const gone = before.r.people.filter((x) => !after.r.people.some((y) => y.name === x.name) && x.comesTo.length).map((x) => x.name);
  if (gone.length) return { keep: false, why: `leaves out ${gone.join(', ')}, who came to do something` };
  if (rank(after.r.overall) > rank(before.r.overall)) return { keep: false, why: `the review fell from ${before.r.overall} to ${after.r.overall}` };
  const raised = [...b].filter(([n, g]) => a.has(n) && rank(a.get(n)!) < rank(g)).map(([n]) => n);
  // Scope is what has to be built and proven: parts made new for it, and outcomes each walked by journeys.
  const parts = (p: Prepared) => manifest(p).lines.filter((l) => l.source === 'make: new').length;
  const outcomes = (p: Prepared) => p.statements.filter((s) => s.slot === 'outcome').length;
  const fewer = parts(after.p) < parts(before.p);
  const less = !fewer && parts(after.p) <= parts(before.p) && outcomes(after.p) < outcomes(before.p);
  const calmer = edges(after.p, after.r).length < edges(before.p, before.r).length;
  if (raised.length) return { keep: true, why: `better for ${raised.join(', ')}, and no one worse off` };
  if (fewer) return { keep: true, why: `${parts(before.p) - parts(after.p)} fewer parts to make, and no one worse off` };
  if (less) return { keep: true, why: `${outcomes(before.p) - outcomes(after.p)} fewer outcome${outcomes(before.p) - outcomes(after.p) === 1 ? '' : 's'} to build and prove, and no one worse off` };
  if (calmer) return { keep: true, why: 'fewer places where the people it serves pull against each other, and no one worse off' };
  return { keep: false, why: 'changes nothing the gauge can see: kept as it was' };
}
