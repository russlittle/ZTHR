/**
 * The About page: what the product is for, who it serves and what it never does, from the intent; how it was built
 * and proved, from the evidence; and the training library, linked. Every figure on it is a record's, so the page
 * says pilot until a person has signed, and planned until the product does a thing.
 */
import type { DocEntry } from './handbook.ts';
import type { Evidence } from './evidence.ts';
import type { Records } from './productdocs.ts';

const link = (path: string) => path.replace(/^docs\//, '');

export function about(r: Records, e: Evidence, training: readonly DocEntry[]): string {
  const st = r.prepared.statements;
  const job = st.find((s) => s.slot === 'why');
  const nevers = st.filter((s) => s.slot === 'constraints' && /^never\b/i.test(s.text)).map((s) => s.text.replace(/^never:?\s*/i, ''));
  const left = st.filter((s) => s.slot === 'nonGoals').map((s) => s.text);
  const forWhom = r.review.people.filter((p) => p.side === 'primary');
  const others = r.review.people.filter((p) => p.side !== 'primary');
  const scored = e.blocks.filter((b) => b.mutation);
  const state =
    e.state.is === 'signed'
      ? 'from an intent its holder signed'
      : e.state.is === 'released'
        ? 'from an issued revision of the intent that is waiting for its holder to sign'
        : 'as a pilot, from an intent that is not yet signed: nothing built from it ships until a person signs it';
  const l: string[] = [];
  l.push(`# About ${r.manifest.title}`, '');
  if (r.prepared.model.end) l.push(`> ${r.prepared.model.end}`, '');
  l.push('## What it is for', '', job?.text ?? r.prepared.model.end ?? r.manifest.title, '');
  l.push('## Who it serves', '');
  for (const p of forWhom) l.push(`- **${p.name}**: [training](${link(training.find((t) => t.role === p.name)?.path ?? 'docs/overview.md')})`);
  if (others.length) {
    l.push('', 'And the people on the other side of the work:', '');
    for (const p of others) l.push(`- **${p.name}**: [training](${link(training.find((t) => t.role === p.name)?.path ?? 'docs/overview.md')})`);
  }
  l.push('');
  if (nevers.length || left.length) {
    l.push('## What it never does', '', ...nevers.map((n) => `- ${n}`), ...left.map((n) => `- ${n} (left out on purpose)`), '');
  }
  l.push('## How it was built', '');
  l.push(`The ZTHR factory built it ${state}. The intent became a build package (\`${e.intent.package.slice(0, 12)}\`, ${e.intent.balloons} balloons, ${e.intent.openQuestions} open questions), and the package became ${e.floor.orders} work orders. A worker's word is never evidence: an order counts only when its acceptance commands pass.`, '');
  l.push('## How it was proved', '');
  l.push(`- **Reviewed:** overall ${e.review.overall}; ${e.review.raters.map((x) => `${x.name} ${x.grade}`).join(', ')}.`);
  l.push(`- **Built:** ${e.floor.accepted.length} of ${e.floor.orders} orders accepted, in ${e.floor.attempts.length} attempts logged by the floor.`);
  l.push(`- **Tested:** ${e.blocks.length} library blocks${scored.length ? `, with mutation scores ${scored.map((b) => `${b.name} ${b.mutation!.score}%`).join(', ')}` : ''}.`);
  l.push(`- **Walked:** ${e.journeys.implemented} of ${e.journeys.total} journeys implemented; the rest are planned.`);
  if (e.compliance.length) l.push(`- **In scope:** ${e.compliance.map((c) => c.name).join(', ')}.`);
  l.push('', 'The full record is in [the as-built evidence](as-built.md) and [as data](evidence.json).', '');
  l.push('## The training library', '', '| Guide | For |', '| --- | --- |');
  for (const t of training) l.push(`| [${t.title}](${link(t.path)}) | ${t.role} |`);
  l.push('| [As built: the evidence](as-built.md) | auditors and reviewers |', '| [Code reference](code.md) | engineers |');
  return `${l.join('\n')}\n`;
}
