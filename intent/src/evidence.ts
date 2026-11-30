/**
 * The as-built evidence: a glass box over what was built, made only from records. The build package's manifest says
 * what was asked and whether it is signed; the walk gives the review grades; the floor log gives every attempt at
 * every order; the product's own imports say which library blocks it is built from, and their mutation records say
 * how well their tests catch a defect; the journeys say what the product does today and what is planned. Nothing in
 * it is typed by a person, so it cannot claim more than the records do.
 *
 * ```mermaid
 * flowchart LR
 *   manifest["manifest.json<br><small>hash, revision, ready</small>"] --> e["evidence.json"]
 *   walk["The walk<br><small>grades per rater and per person</small>"] --> e
 *   log["floor.log.jsonl<br><small>every attempt</small>"] --> e
 *   imports["The product's imports"] --> blocks["Blocks it uses"]
 *   blocks --> mut["eval/mutation/&lt;block&gt;.json"]
 *   mut --> e
 *   j["Journeys<br><small>implemented or planned</small>"] --> e
 *   scope["compliance/scope.json"] --> e
 *   e --> md["as-built.md"]
 * ```
 */
import { FRAMEWORKS } from './compliance.ts';
import type { OrderKind, Result } from './floor.ts';
import type { Mutation, Records } from './productdocs.ts';
import { wayOf } from './handbook.ts';

/** Signed: a person signed every gauge. Released: issued as a revision and waiting for a person. Pilot: nothing issued, nothing ships. */
export type FactoryState = 'signed' | 'released' | 'pilot';

export interface Evidence {
  readonly generated: string;
  readonly product: string;
  readonly intent: {
    readonly title: string;
    readonly end: string | null;
    readonly package: string;
    readonly revision: number;
    readonly balloons: number;
    readonly openQuestions: number;
    readonly ready: boolean;
  };
  readonly state: { readonly is: FactoryState; readonly why: string };
  readonly review: {
    readonly overall: string;
    readonly raters: readonly { readonly name: string; readonly grade: string; readonly holding: number; readonly checks: number; readonly open: readonly string[] }[];
    readonly people: readonly { readonly name: string; readonly grade: string }[];
  };
  readonly floor: {
    readonly orders: number;
    readonly byKind: Readonly<Record<OrderKind, number>>;
    readonly accepted: readonly string[];
    readonly waiting: number;
    readonly attempts: readonly Result[];
  };
  readonly blocks: readonly { readonly name: string; readonly tests: number; readonly mutation: Mutation | null }[];
  readonly journeys: {
    readonly total: number;
    readonly implemented: number;
    readonly list: readonly { readonly id: string; readonly way: string; readonly persona: string; readonly goal: string; readonly implemented: boolean }[];
  };
  readonly compliance: readonly { readonly id: string; readonly name: string; readonly why: string }[];
}

const KINDS: readonly OrderKind[] = ['scaffold', 'wire', 'extend-block', 'make-block', 'make-part'];

/** The factory's state for this product, from the workspace's history and the gauges signed into control/journeys. */
export function stateOf(r: Pick<Records, 'history' | 'gauges' | 'signed' | 'manifest'>): Evidence['state'] {
  const last = r.history.at(-1);
  if (!last) return { is: 'pilot', why: 'No revision has been issued: the package is worked out from the workspace, and nothing built from it ships.' };
  const unsigned = r.gauges.filter((g) => !r.signed.has(g.id)).length;
  if (!last.ready || unsigned) return { is: 'released', why: `Revision ${last.revision} is issued${last.ready ? '' : ' but not ready to sign'}; ${unsigned} of ${r.gauges.length} gauges wait for a person to sign them.` };
  return { is: 'signed', why: `Revision ${last.revision} is issued and a person signed all ${r.gauges.length} gauges.` };
}

export function evidence(r: Records): Evidence {
  const accepted = [...new Set(r.floor.filter((a) => a.accepted).map((a) => a.order))];
  const scope = JSON.parse(r.package['compliance/scope.json'] ?? '{"inScope":[]}') as { inScope: { id: string; why: string }[] };
  const list = r.gauges.map((g) => ({ id: g.id, way: wayOf(g.id), persona: g.persona, goal: g.goal, implemented: r.implemented.get(g.id) ?? false }));
  return {
    generated: 'intent docs-product, from records; never edited by hand',
    product: r.product,
    intent: {
      title: r.manifest.title,
      end: r.prepared.model.end,
      package: r.manifest.package,
      revision: r.manifest.revision,
      balloons: Math.max(0, ...r.prepared.statements.map((s) => s.balloon)),
      openQuestions: r.manifest.openQuestions,
      ready: r.manifest.ready,
    },
    state: stateOf(r),
    review: {
      overall: r.walk.overall,
      raters: r.walk.panel.map((x) => ({ name: x.name, grade: x.grade, holding: x.checks.filter((c) => c.holds).length, checks: x.checks.length, open: x.checks.filter((c) => !c.holds).map((c) => c.text) })),
      people: r.walk.people.map((x) => ({ name: x.name, grade: x.grade })),
    },
    floor: {
      orders: r.orders.length,
      byKind: Object.fromEntries(KINDS.map((k) => [k, r.orders.filter((o) => o.kind === k).length])) as Record<OrderKind, number>,
      accepted,
      waiting: r.orders.filter((o) => !accepted.includes(o.id)).length,
      attempts: r.floor,
    },
    blocks: r.blocks,
    journeys: { total: list.length, implemented: list.filter((j) => j.implemented).length, list },
    compliance: scope.inScope.map((c) => ({ id: c.id, name: FRAMEWORKS.frameworks.find((f) => f.id === c.id)?.name ?? c.id, why: c.why })),
  };
}

const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/\n/g, ' ');

/** The evidence, readable. */
export function evidenceMarkdown(e: Evidence): string {
  const STATE: Record<FactoryState, string> = { signed: 'Signed', released: 'Released, waiting for a person to sign', pilot: 'Pilot' };
  const l: string[] = [];
  l.push(`# As built: ${e.intent.title}`, '');
  if (e.intent.end) l.push(`> ${e.intent.end}`, '');
  l.push(`**${STATE[e.state.is]}.** ${e.state.why}`, '');
  l.push('```mermaid', 'flowchart LR');
  l.push(`  i["Intent<br><small>${e.intent.balloons} balloons, ${e.intent.openQuestions} open</small>"] --> p["Package ${e.intent.package.slice(0, 12)}<br><small>revision ${e.intent.revision}</small>"]`);
  l.push(`  p --> o["Orders<br><small>${e.floor.accepted.length} of ${e.floor.orders} accepted</small>"]`);
  l.push(`  o --> b["Blocks<br><small>${e.blocks.length} used</small>"]`);
  l.push(`  o --> j["Journeys<br><small>${e.journeys.implemented} of ${e.journeys.total} implemented</small>"]`);
  l.push(`  p --> r["Review<br><small>overall ${e.review.overall}</small>"]`);
  l.push('```', '');
  l.push('## The intent', '', '| | |', '| --- | --- |');
  l.push(`| Title | ${cell(e.intent.title)} |`, `| Package | \`${e.intent.package}\` |`, `| Revision | ${e.intent.revision} |`, `| Balloons | ${e.intent.balloons} |`, `| Open questions | ${e.intent.openQuestions} |`, `| Ready to sign | ${e.intent.ready ? 'yes' : 'no'} |`, '');
  l.push('## The review', '', `Overall **${e.review.overall}**, from the walk that takes every default.`, '', '| Rater | Grade | Checks holding |', '| --- | --- | --- |');
  for (const x of e.review.raters) l.push(`| ${x.name} | ${x.grade} | ${x.holding} of ${x.checks}${x.open.length ? `; open: ${cell(x.open.join('; '))}` : ''} |`);
  l.push('', '| Person | Grade |', '| --- | --- |', ...e.review.people.map((x) => `| ${cell(x.name)} | ${x.grade} |`), '');
  l.push('## The floor', '', `${e.floor.orders} orders; ${e.floor.accepted.length} accepted, ${e.floor.waiting} still to build.`, '');
  l.push('```mermaid', 'pie showData title Orders by kind', ...Object.entries(e.floor.byKind).filter(([, n]) => n > 0).map(([k, n]) => `  "${k}" : ${n}`), '```', '');
  l.push('Every attempt, as the floor logged it:', '', '| When | Order | Result |', '| --- | --- | --- |');
  for (const a of e.floor.attempts) l.push(`| ${a.at} | ${a.order} | ${a.accepted ? 'accepted' : `not accepted: \`${cell(a.failed ?? 'unknown')}\``} |`);
  if (!e.floor.attempts.length) l.push('| | | no attempt yet |');
  l.push('');
  l.push('## Blocks it is built from', '', 'The library blocks the product imports, each with its tests and the share of planted defects (mutants) those tests catch.', '', '| Block | Tests | Mutation score | Mutants caught | Measured |', '| --- | --- | --- | --- | --- |');
  for (const b of e.blocks) l.push(`| ${b.name} | ${b.tests} | ${b.mutation ? `${b.mutation.score}%` : 'not measured'} | ${b.mutation ? `${b.mutation.killed} of ${b.mutation.mutants}` : ''} | ${b.mutation?.ranAt ?? ''} |`);
  if (!e.blocks.length) l.push('| none yet | | | | |');
  l.push('');
  l.push('## Journeys', '', `${e.journeys.implemented} of ${e.journeys.total} implemented; the rest are planned.`, '');
  l.push('```mermaid', 'pie showData title Journeys', `  "implemented" : ${e.journeys.implemented}`, `  "planned" : ${e.journeys.total - e.journeys.implemented}`, '```', '');
  l.push('| Journey | Walked | Status |', '| --- | --- | --- |', ...e.journeys.list.map((j) => `| \`${j.id}\` | ${cell(j.way)} | ${j.implemented ? 'implemented' : 'planned'} |`), '');
  l.push('## Compliance in scope', '', '| Framework | Why |', '| --- | --- |', ...e.compliance.map((c) => `| ${cell(c.name)} | ${cell(c.why)} |`));
  if (!e.compliance.length) l.push('| none | |');
  l.push('', 'The same evidence, as data: [evidence.json](evidence.json).');
  return `${l.join('\n')}\n`;
}
