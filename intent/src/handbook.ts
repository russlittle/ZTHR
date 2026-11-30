/**
 * The handbook: training for each person the schematic names, a glossary, and an overview, all made from the build
 * package. A role is a person on the schematic. What they come to do, what protects them and the journeys walked as
 * them come from the review; each task is walked by journeys, and a task is shown as done only when the product
 * implements every journey that walks it. Anything else is planned, never described as done.
 *
 * ```mermaid
 * flowchart LR
 *   people["People on the schematic"] --> roles["One guide per role"]
 *   review["The review: comes to do, protected by"] --> roles
 *   journeys["Journeys, implemented or planned"] --> roles
 *   roles --> card["Quick reference card"]
 *   roles --> plan["60-minute train-the-trainer plan"]
 *   lexicon["Design lexicon"] --> glossary["Glossary"]
 *   words["The intent's own defined words"] --> glossary
 *   schema["The information it keeps"] --> overview["Overview: flow and ERD"]
 *   journeys --> overview
 * ```
 */
import { nameHead } from './names.ts';
import type { Ballooned } from './frame.ts';
import type { Gauge } from './release.ts';
import type { PersonaReview } from './review.ts';
import type { Schema } from './schema.ts';
import type { Records } from './productdocs.ts';

export interface DocEntry {
  readonly title: string;
  readonly role: string;
  readonly path: string;
}

export type Status = 'done' | 'partly built' | 'planned';

export interface Walk {
  readonly id: string;
  readonly way: string;
  readonly goal: string;
  readonly budget: Gauge['budget'];
  readonly implemented: boolean;
}

export interface Task {
  readonly text: string;
  /** Whether the text names this role, rather than being shared by everyone the product is for. */
  readonly named: boolean;
  readonly walks: readonly Walk[];
  readonly status: Status;
}

export interface Role {
  readonly id: string;
  readonly name: string;
  readonly side: PersonaReview['side'];
  readonly tune: Readonly<Record<string, string>> | null;
  readonly tasks: readonly Task[];
  readonly never: readonly { readonly text: string; readonly walks: readonly Walk[]; readonly status: Status }[];
  readonly connections: readonly { readonly name: string; readonly kind: string; readonly api: string }[];
}

export interface Term {
  readonly term: string;
  readonly meaning: string;
  readonly from: string;
}

export const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'x';
/** A label Mermaid draws as written: quotes and brackets taken out, and kept short. */
export const label = (s: string, words = 7) => {
  const w = s.replace(/["[\]{}()<>|#;`]/g, ' ').replace(/\s+/g, ' ').trim().split(' ');
  return w.length > words ? `${w.slice(0, words).join(' ')}…` : w.join(' ');
};
const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/\n/g, ' ');
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** How a journey walks its outcome, from the kind its id starts with. */
export function wayOf(id: string): string {
  const ways: [RegExp, string][] = [
    [/^first-time-/, 'for the first time, with no help'],
    [/^returning-/, 'again, quickly, as someone who does it often'],
    [/^small-phone-/, 'on a small phone'],
    [/^low-vision-/, 'with low vision mode and high contrast on'],
    [/^another-language-/, 'in another language'],
    [/^by-text-/, 'from the message alone'],
    [/^other-side-/, 'as this role, doing only their part'],
    [/^refusal-/, 'trying what must never happen, and being refused'],
    [/^take-back-/, 'taking permission back'],
    [/^missing-input-/, 'with an input missing'],
    [/^own-/, 'as the holder wrote it'],
  ];
  return ways.find(([r]) => r.test(id))?.[1] ?? 'as written in the intent';
}

const statusOf = (walks: readonly Walk[]): Status => (walks.length && walks.every((w) => w.implemented) ? 'done' : walks.some((w) => w.implemented) ? 'partly built' : 'planned');
const stripNever = (s: string) => s.replace(/^never:?\s*/i, '').replace(/\.$/, '').trim();

/** The words of a role's name no other role's name has: how a line that names this role is told from a shared one. */
export function ownWords(name: string, others: readonly string[]): string[] {
  const STOP = new Set(['the', 'and', 'who', 'see', 'this', 'that', 'with', 'for', 'its', 'their', 'including', 'at', 'of', 'on', 'in', 'a', 'an']);
  const words = (s: string) => new Set(s.toLowerCase().split(/[^a-z']+/).map((w) => w.replace(/'s$/, '').replace(/ies$/, 'y').replace(/(?<!s)s$/, '')).filter((w) => w.length > 2 && !STOP.has(w)));
  const theirs = new Set(others.flatMap((o) => [...words(o)]));
  return [...words(name)].filter((w) => !theirs.has(w));
}

const names = (s: string, ws: readonly string[]) => ws.some((w) => new RegExp(`\\b${w}`, 'i').test(s));
/** Whether a line names a role: by its whole name, by one of the names it joins with "and", or by a word only it has. */
export function namesRole(text: string, name: string, own: readonly string[]): boolean {
  const t = text.toLowerCase();
  const parts = name.toLowerCase().split(/,\s*|\s+and\s+/).map((x) => x.replace(/^the\s+/, '').trim()).filter((x) => x.length > 3);
  return t.includes(name.toLowerCase()) || parts.some((x) => t.includes(x)) || names(text, own);
}

/** Every role on the schematic, with its tasks and what protects it, each walked by journeys implemented or planned. */
export function roles(r: Records): Role[] {
  const walk = (g: Gauge): Walk => ({ id: g.id, way: wayOf(g.id), goal: g.goal, budget: g.budget, implemented: r.implemented.get(g.id) ?? false });
  const conns = (JSON.parse(r.package['connections.json'] ?? '{"chosen":[]}') as { chosen?: { name: string; kind: string; api: string }[] }).chosen ?? [];
  const all = r.review.people.map((p) => p.name);
  return r.review.people.map((p) => {
    const own = ownWords(p.name, all.filter((n) => n !== p.name));
    const tasks = p.comesTo.map((text) => {
      const walks = r.gauges.filter((g) => g.goal === text || g.goal.endsWith(`: ${text}`)).map(walk);
      return { text, named: namesRole(text, p.name, own), walks, status: statusOf(walks) };
    });
    // The lines that name this role first, then what they share with everyone the product is for.
    tasks.sort((a, b) => Number(b.named) - Number(a.named));
    const never = p.protectedBy.map((text) => {
      const t = stripNever(text).toLowerCase();
      const walks = r.gauges.filter((g) => /^refusal-/.test(g.id) && g.goal.toLowerCase().includes(t.slice(0, 48))).map(walk);
      return { text: stripNever(text), walks, status: statusOf(walks) };
    });
    const said = [p.name, ...p.comesTo, ...p.protectedBy].join(' ').toLowerCase();
    const connections = conns.filter((c) => c.kind === 'identity' || c.name.toLowerCase().split(/\s+/).some((w) => w.length > 3 && w !== 'microsoft' && said.includes(w)));
    const tune = r.prepared.people.tune?.[p.name] as Record<string, string> | undefined;
    return { id: slug(p.name), name: p.name, side: p.side, tune: tune ?? null, tasks, never, connections: connections.map((c) => ({ name: c.name, kind: c.kind, api: c.api })) };
  });
}

/** Synthetic records for rehearsal, from the package's fixtures: how many of each kind. */
export function sampleData(seed: string | undefined): { table: string; rows: number }[] {
  if (!seed) return [];
  const out: { table: string; rows: number }[] = [];
  for (const block of seed.split(/;\s*\n/)) {
    const m = /insert into "([^"]+)"/i.exec(block);
    if (m) out.push({ table: m[1]!, rows: (block.match(/\('syn-/g) ?? []).length });
  }
  return out;
}

const feelOf = (st: readonly Ballooned[]) => st.filter((s) => s.supplied.kind === 'lexicon' && s.slot === 'constraints').map((s) => ({ term: s.supplied.kind === 'lexicon' ? s.supplied.term : '', meaning: s.text.replace(/^"[^"]*", read as /, '') }));

function roleGuide(r: Records, role: Role): string {
  const st = r.prepared.statements;
  const o = r.prepared.options;
  const feel = feelOf(st);
  const nonGoals = st.filter((s) => s.slot === 'nonGoals');
  const heads = [nameHead(role.name), ...ownWords(role.name, r.review.people.map((p) => p.name).filter((n) => n !== role.name))];
  const measures = st.filter((s) => s.slot === 'measures' && names(s.text, heads));
  const checks = (measures.length ? measures : st.filter((s) => s.slot === 'measures')).slice(0, 5);
  const seed = sampleData(r.package['information/fixtures/seed.sql']);
  const done = role.tasks.filter((t) => t.status === 'done').length;
  const signIn = role.connections.find((c) => c.kind === 'identity');
  const mark = (s: Status) => (s === 'done' ? 'done' : s === 'partly built' ? 'partly built' : 'planned');

  const lines: string[] = [];
  lines.push(`# Training for ${role.name}`, '');
  lines.push(`> ${r.prepared.model.end ?? r.manifest.title}`, '');
  lines.push('## Who this is for', '');
  lines.push(`${role.name}: ${role.side === 'primary' ? 'one of the people this product is for' : 'on the other side of the work, doing their part of it'}.`);
  if (role.tune) lines.push('', '| How they use it | |', '| --- | --- |', ...Object.entries(role.tune).map(([k, v]) => `| ${cell(k)} | ${cell(String(v))} |`));
  lines.push('');
  lines.push('## What you come to do', '');
  lines.push(`${plural(role.tasks.length, 'task')}; ${done} done in the product today, the rest planned. Tasks that name you come first.`, '');
  if (role.tasks.length) {
    lines.push('```mermaid', 'flowchart TD', `  you(["${label(role.name, 6)}"])`);
    role.tasks.forEach((t, i) => lines.push(`  you --> t${i + 1}["${i + 1}. ${label(t.text)}"]:::${t.status === 'done' ? 'done' : t.status === 'planned' ? 'planned' : 'partly'}`));
    lines.push('  classDef done fill:#e6f4ea,stroke:#1e7d32', '  classDef partly fill:#fff4e0,stroke:#b26a00', '  classDef planned fill:#f1f1f1,stroke:#777,stroke-dasharray: 4 3', '```', '');
  }
  role.tasks.forEach((t, i) => {
    lines.push(`### Task ${i + 1}: ${t.text}`, '');
    lines.push(`Status: **${mark(t.status)}**${t.named ? '' : role.side === 'primary' ? ' (shared by everyone the product is for)' : ' (where your work touches it)'}.`, '');
    let n = 1;
    if (signIn) lines.push(`${n++}. Sign in with your ${signIn.name} account.`);
    lines.push(`${n++}. ${t.text}.`.replace(/\.\.$/, '.'));
    const forb = role.never.slice(0, 3);
    if (forb.length) lines.push(`${n++}. Check that nothing that must never happen did: ${forb.map((f) => f.text).join('; ')}.`);
    if (t.walks.length) {
      lines.push('', 'How it is walked, each way a journey the factory checks:', '', '| Way | Journey | Within | Status |', '| --- | --- | --- | --- |');
      for (const w of t.walks) lines.push(`| ${cell(w.way)} | \`${w.id}\` | ${w.budget.actions} actions, ${w.budget.ms / 1000} s | ${w.implemented ? 'implemented' : 'planned'} |`);
    } else lines.push('', 'No journey walks this task yet: it is planned.');
    lines.push('');
  });
  lines.push('## What will never happen to you or for you', '');
  if (role.never.length) {
    lines.push('| Never | Proved by | Status |', '| --- | --- | --- |');
    for (const x of role.never) lines.push(`| ${cell(x.text)} | ${x.walks.map((w) => `\`${w.id}\``).join(', ') || 'checked on every journey'} | ${mark(x.status)} |`);
  } else lines.push('Your limits come from the people you serve: everything their guides say must never happen holds for you too.');
  lines.push('');
  if (feel.length) {
    lines.push('## How it should feel', '', ...feel.map((f) => `- **${f.term}**: ${f.meaning}`), '');
  }
  lines.push('## Sign-in and connections', '');
  lines.push(`- Sign-in: ${signIn ? `${signIn.name} (${signIn.api})` : o.connect.identity === 'none' ? 'the product’s own accounts' : o.connect.identity}.`);
  for (const c of role.connections.filter((c) => c.kind !== 'identity')) lines.push(`- ${c.name} (${c.kind}): ${c.api}.`);
  lines.push(`- Feedback: ${o.feedback === 'everywhere' ? 'from every screen' : String(o.feedback)}.`, '');
  lines.push('## Questions people ask', '');
  for (const x of role.never) lines.push(`**Can this happen: ${x.text}?**`, '', `No. It must never happen. ${x.walks.length ? `A journey tries to make it happen and must be refused (${mark(x.status)}).` : 'Every journey checks it.'}`, '');
  for (const g of nonGoals) lines.push(`**Does it do this: ${g.text}?**`, '', 'No. It is left out on purpose.', '');
  lines.push('**How do I sign in?**', '', signIn ? `With your ${signIn.name} account.` : 'With the account the product gives you.', '');
  lines.push('## Quick reference card', '');
  lines.push('| | |', '| --- | --- |');
  lines.push(`| You are | ${cell(role.name)} |`);
  lines.push(`| Sign in | ${signIn ? cell(signIn.name) : 'the product’s own account'} |`);
  role.tasks.slice(0, 6).forEach((t, i) => lines.push(`| ${i === 0 ? 'You come to' : ''} | ${cell(label(t.text, 18))} (${mark(t.status)}) |`));
  role.never.slice(0, 4).forEach((x, i) => lines.push(`| ${i === 0 ? 'Never' : ''} | ${cell(x.text)} |`));
  lines.push(`| Help | feedback ${o.feedback === 'everywhere' ? 'from every screen' : String(o.feedback)} |`, '');
  lines.push('## Train the trainer: a 60-minute session', '');
  const exercises = role.tasks.slice(0, Math.min(5, Math.max(1, role.tasks.length)));
  const each = exercises.length ? Math.floor(35 / exercises.length) : 0;
  lines.push('**Objectives.** By the end, each person can:', '', ...exercises.map((t) => `- ${t.text}`), ...(role.never.length ? ['- say what the product will never do to or for them, and how that is checked'] : []), '');
  lines.push('| Minutes | Part | What happens |', '| --- | --- | --- |');
  lines.push(`| 5 | Welcome | What it is for: ${cell(r.prepared.model.end ?? r.manifest.title)} |`);
  lines.push(`| 10 | What never happens | Walk through ${role.never.length ? plural(role.never.length, 'thing') : 'the limits'} that must never happen, and the journeys that try them |`);
  exercises.forEach((t, i) => {
    const first = t.walks.find((w) => /first time/.test(w.way)) ?? t.walks[0];
    lines.push(`| ${i === exercises.length - 1 ? 35 - each * (exercises.length - 1) : each} | Exercise ${i + 1} | ${cell(label(t.text, 16))}: ${first ? `walk it ${first.way}, within ${first.budget.actions} actions` : 'walk it with the sample data'}${t.status === 'done' ? '' : ' (planned: rehearse from this guide until the product does it)'} |`);
  });
  if (!exercises.length) lines.push('| 35 | Exercises | Walk the journeys of the people you serve with the sample data |');
  lines.push(`| 10 | Check understanding | ${checks.map((m) => cell(label(m.text, 14))).join('; ') || 'Ask each person to say what they come to do'} |`, '');
  if (seed.length) lines.push(`**Sample data.** Every exercise uses the synthetic records in the package (\`information/fixtures/seed.sql\`): ${seed.map((s) => `${s.rows} ${s.table.replaceAll('_', ' ')}`).slice(0, 12).join(', ')}${seed.length > 12 ? ', and more' : ''}. Every id starts \`syn-\`, and production refuses them.`, '');
  return `${lines.join('\n')}\n`;
}

/** The glossary: the design lexicon's words the intent uses, the intent's own defined words, and the records it keeps. */
export function glossary(r: Records): Term[] {
  const out: Term[] = [];
  const add = (term: string, meaning: string, from: string) => {
    const t = term.trim().replace(/[.,;:]$/, '');
    if (t.length < 2 || t.length > 64 || !meaning.trim() || out.some((x) => x.term.toLowerCase() === t.toLowerCase())) return;
    out.push({ term: t, meaning: meaning.trim().replace(/\s+/g, ' '), from });
  };
  for (const f of feelOf(r.prepared.statements)) add(f.term, f.meaning, 'the design lexicon');
  // A labelled line: "Blind matching: each request is matched ..."
  for (const s of r.prepared.statements.filter((x) => x.slot === 'constraints' && !/^never\b/i.test(x.text))) {
    const m = /^([A-Z][^:.;]{1,60}?)(?:\s*\([^)]*\))?:\s+(.{12,})$/.exec(s.text);
    if (m && m[1]!.split(' ').length <= 8) add(m[1]!, m[2]!, `the intent, balloon ${s.balloon}`);
  }
  // A word defined where it is used: "learning (what the student knows ...)", "Middle States (SUNY Empire's accreditor)".
  const CONNECT = new Set(['for', 'of', 'and', 'the', 'on', 'in', 'to', 'by']);
  const DETERMINER = new Set(['the', 'a', 'an', 'any', 'their', 'its', 'our', 'each', 'every', 'this', 'that']);
  const FUNCTION = new Set(['the', 'and', 'for', 'with', 'are', 'its', 'their', 'our', 'this', 'that', 'any', 'every', 'each', 'one', 'from', 'into', 'onto', 'when', 'where', 'what', 'which', 'who', 'not', 'only', 'also', 'more', 'most', 'all', 'has', 'have', 'was', 'were', 'been', 'being', 'can', 'may', 'must', 'will', 'would', 'should', 'could']);
  for (const src of r.sources) {
    for (const m of src.text.matchAll(/([A-Za-z][\w'’-]*(?:\s+[A-Za-z][\w'’-]*){0,7})\s+\(([^()]{2,200})\)/g)) {
      const words = m[1]!.split(/\s+/);
      const inner = m[2]!.trim();
      if (/^[A-Za-z]{2,10}$/.test(inner) && /[A-Z]/.test(inner.slice(1))) {
        // An acronym after what it names: "How it works today (iCPL)".
        add(inner, `${words.join(' ')}`, src.path);
        continue;
      }
      // The term is the run of capitalised words before the bracket, or a short run of plain words ending in one.
      let i = words.length - 1;
      if (/^[A-Z]/.test(words[i]!)) {
        while (i > 0 && (/^[A-Z]/.test(words[i - 1]!) || (CONNECT.has(words[i - 1]!) && i > 1 && /^[A-Z]/.test(words[i - 2]!)))) i--;
      } else {
        while (i > 0 && i > words.length - 3 && /^(?:[a-z]{3,}|[A-Z]{2,})$/.test(words[i - 1]!) && !FUNCTION.has(words[i - 1]!)) i--;
        // A run of plain words is a name only when a determiner starts it ("the student information system").
        if (i < words.length - 1 && !(i > 0 && DETERMINER.has(words[i - 1]!.toLowerCase()))) i = words.length - 1;
      }
      const term = words.slice(i).join(' ');
      if ((/^[a-z]/.test(term) && term.length < 4) || /\b(?:it|them|they|this|that)$/i.test(term)) continue;
      // A bracket that repeats the word is a restatement, not a definition.
      if (new RegExp(`\\b${words[words.length - 1]!.replace(/[^\w]/g, '')}\\b`, 'i').test(inner)) continue;
      if (inner.split(/\s+/).length >= 2) add(term, inner, src.path);
    }
  }
  // The records it keeps, in the holder's own sentences.
  const schema = JSON.parse(r.package['information/schema.json'] ?? '{"entities":[]}') as Schema;
  for (const e of schema.entities.filter((x) => x.name.split(/\s+/).length <= 4)) {
    const words = (e as unknown as { words?: { text: string }[] }).words?.[0]?.text;
    add(e.name, words ?? e.what, 'the information it keeps');
  }
  return out.sort((a, b) => a.term.localeCompare(b.term, 'en', { sensitivity: 'base' }));
}

/** The records it keeps, as a Mermaid entity-relationship diagram. */
export function erd(schema: Schema): string {
  const ids = new Map<string, string>();
  const idOf = (key: string) => {
    if (!ids.has(key)) {
      let base = key.replace(/[^A-Za-z0-9_]/g, '_').slice(0, 40).replace(/_+$/, '');
      while ([...ids.values()].includes(base)) base = `${base}_`;
      ids.set(key, base);
    }
    return ids.get(key)!;
  };
  const out = ['```mermaid', 'erDiagram'];
  for (const e of schema.entities) {
    out.push(`  ${idOf(e.key)} {`);
    for (const f of e.fields) {
      const ref = f.type.startsWith('ref:');
      out.push(`    ${f.type.replace(/[^A-Za-z0-9_]/g, '_')} ${f.key.replace(/[^A-Za-z0-9_]/g, '_').slice(0, 40)}${f.key === 'id' ? ' PK' : ref ? ' FK' : ''}`);
    }
    out.push('  }');
  }
  for (const rel of schema.relations) out.push(`  ${idOf(rel.to)} ||--o{ ${idOf(rel.from)} : "${label(rel.meaning, 6).replace(/"/g, '')}"`);
  out.push('```');
  return out.join('\n');
}

function overview(r: Records, rs: readonly Role[], terms: number): string {
  const st = r.prepared.statements;
  const outcomes = st.filter((s) => s.slot === 'outcome');
  const g = (text: string) => r.gauges.find((x) => x.goal === text);
  const schema = JSON.parse(r.package['information/schema.json'] ?? '{"entities":[],"relations":[]}') as Schema;
  const lines: string[] = [];
  lines.push(`# ${r.manifest.title}: overview`, '');
  if (r.prepared.model.end) lines.push(`> ${r.prepared.model.end}`, '');
  lines.push('## Who it serves', '', '| Person | Side | Tasks | Done |', '| --- | --- | --- | --- |');
  for (const x of rs) lines.push(`| [${cell(x.name)}](training/${x.id}.md) | ${x.side === 'primary' ? 'who it is for' : 'the other side'} | ${x.tasks.length} | ${x.tasks.filter((t) => t.status === 'done').length} |`);
  lines.push('');
  lines.push('## From start to finish', '', 'Each step is an outcome the intent names, in its order, walked by a journey. Solid steps are implemented; dashed ones are planned.', '');
  lines.push('```mermaid', 'flowchart TD');
  outcomes.forEach((o, i) => {
    const done = r.implemented.get(g(o.text)?.id ?? '') ?? false;
    lines.push(`  o${i + 1}["${i + 1}. ${label(o.text, 9)}"]:::${done ? 'done' : 'planned'}`);
    if (i) lines.push(`  o${i} --> o${i + 1}`);
  });
  lines.push('  classDef done fill:#e6f4ea,stroke:#1e7d32', '  classDef planned fill:#f1f1f1,stroke:#777,stroke-dasharray: 4 3', '```', '');
  const others = rs.filter((x) => x.side !== 'primary' && x.tasks.length);
  if (others.length) {
    lines.push('## Who does their part', '', '```mermaid', 'flowchart LR');
    others.forEach((x, i) => {
      lines.push(`  p${i}(["${label(x.name, 6)}"])`);
      x.tasks.forEach((t, j) => lines.push(`  p${i} --> p${i}t${j}["${label(t.text, 8)}"]:::${t.status === 'done' ? 'done' : 'planned'}`));
    });
    lines.push('  classDef done fill:#e6f4ea,stroke:#1e7d32', '  classDef planned fill:#f1f1f1,stroke:#777,stroke-dasharray: 4 3', '```', '');
  }
  lines.push('## The information it keeps', '', `${plural(schema.entities.length, 'kind of record')} and ${plural(schema.relations.length, 'link')} between them, from \`information/schema.json\` in the build package.`, '');
  lines.push(erd(schema), '');
  lines.push('| Record | What it is | Kept |', '| --- | --- | --- |');
  for (const e of schema.entities) lines.push(`| ${cell(e.name)} | ${cell(e.what)} | ${cell(e.retention ?? '')} |`);
  lines.push('', `See the [glossary](glossary.md) for ${plural(terms, 'term')}, and the [as-built evidence](as-built.md).`);
  return `${lines.join('\n')}\n`;
}

/** Every handbook file, by path from the product directory, and its entries for the training library. */
export function handbook(r: Records): { files: Record<string, string>; index: DocEntry[]; roles: Role[] } {
  const rs = roles(r);
  const terms = glossary(r);
  const files: Record<string, string> = {};
  const index: DocEntry[] = [{ title: 'Overview', role: 'everyone', path: 'docs/overview.md' }];
  for (const x of rs) {
    files[`docs/training/${x.id}.md`] = roleGuide(r, x);
    index.push({ title: `Training for ${x.name}`, role: x.name, path: `docs/training/${x.id}.md` });
  }
  files['docs/glossary.md'] = `# Glossary\n\n| Term | Meaning | From |\n| --- | --- | --- |\n${terms.map((t) => `| **${cell(t.term)}** | ${cell(t.meaning)} | ${cell(t.from)} |`).join('\n')}\n`;
  index.push({ title: 'Glossary', role: 'everyone', path: 'docs/glossary.md' });
  files['docs/overview.md'] = overview(r, rs, terms.length);
  return { files, index, roles: rs };
}
