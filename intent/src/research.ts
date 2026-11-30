/**
 * The research brief: what R&D finds out about the world a product will live in, before the product is designed.
 * Every finding carries its source (where it was read, its title and the day it was read) and says what it requires
 * of the product. A requirement becomes a statement on the schematic, supplied by research with its citation, so the
 * holder confirms or changes it before signing and every later area can see where it came from.
 *
 * Seven sections:
 *
 *   standards     standards, law and regulation that apply
 *   governing     accrediting and governing bodies, and what they expect
 *   stakeholders  people and organisations with a stake: unions, governance, regulators
 *   resources     existing resources and systems to build on rather than rebuild
 *   peers         peer examples and the best in class: what each does well and where it falls short
 *   fit           the fit-for-purpose case: for each choice, why it fits these people and this context, what is
 *                 adopted from peers and why, and what is deliberately different and why
 *   questions     open questions for the holder
 *
 * Everything here is deterministic. The brief is data a researcher gathers; nothing in this file decides anything.
 */
import { same } from './diff.ts';
import type { Ballooned, Cited, Slot, Statement } from './frame.ts';

export type Source = Cited;

/** What a finding requires of the product, written as a statement for the schematic. */
export interface Requirement {
  readonly id: string;
  readonly slot: 'constraints' | 'measures';
  readonly text: string;
  /** For a measure: how close is close enough. */
  readonly tolerance?: string;
  readonly mark?: 'critical' | 'significant';
}

export interface Finding {
  readonly id: string;
  readonly name: string;
  readonly source: Source;
  /** What the source says, in a sentence or two, in plain words. */
  readonly says: string;
  readonly requires: readonly Requirement[];
}

export interface Peer extends Finding {
  readonly well: readonly string[];
  readonly short: readonly string[];
}

/** One element of the fit-for-purpose case: a choice in the design, and why it fits. */
export interface Choice {
  readonly id: string;
  readonly choice: string;
  /** Why it fits this intent's people and context. */
  readonly why: string;
  /** What is taken from a finding (usually a peer), and why. */
  readonly adopted: readonly { readonly from: string; readonly what: string; readonly why: string }[];
  /** What is deliberately different from a finding, and why. */
  readonly different: readonly { readonly from: string; readonly what: string; readonly why: string }[];
  /**
   * Where the choice stands on the schematic: a requirement id or a finding id from this brief, or words that appear
   * in a statement the holder wrote. Each must reach a balloon, or the claim is not part of what gets built.
   */
  readonly traces: readonly string[];
}

export interface OpenQuestion {
  readonly id: string;
  readonly text: string;
  /** What the answer changes. */
  readonly why: string;
  /** The findings it comes from. */
  readonly from: readonly string[];
}

export interface ResearchBrief {
  /** The product it was researched for. */
  readonly product: string;
  /** The intent it reads, as the workspace or file it came from. */
  readonly intent: string;
  /** The day the brief was completed. */
  readonly date: string;
  /** Who gathered it: a researcher seat, or a person. */
  readonly by: string;
  readonly standards: readonly Finding[];
  readonly governing: readonly Finding[];
  readonly stakeholders: readonly Finding[];
  readonly resources: readonly Finding[];
  readonly peers: readonly Peer[];
  readonly fit: readonly Choice[];
  readonly questions: readonly OpenQuestion[];
}

export type FindingSection = 'standards' | 'governing' | 'stakeholders' | 'resources' | 'peers';
export type SectionKey = FindingSection | 'fit' | 'questions';

/** The sections, in order, with what each asks. The page, the rendering and the review all read this list. */
export const SECTIONS: readonly { readonly key: SectionKey; readonly title: string; readonly tab: string; readonly asks: string }[] = [
  { key: 'standards', title: 'Standards, law and regulation', tab: 'Standards', asks: 'What applies to it, and what each requires of the product.' },
  { key: 'governing', title: 'Accrediting and governing bodies', tab: 'Governing bodies', asks: 'Who accredits or governs the organisation, and what they expect to see.' },
  { key: 'stakeholders', title: 'People and organisations with a stake', tab: 'Stakeholders', asks: 'Unions, shared governance, regulators and anyone else whose agreement or terms it touches.' },
  { key: 'resources', title: 'Existing resources to build on', tab: 'Existing resources', asks: 'Data sources, platforms, APIs and shared services it should use rather than rebuild.' },
  { key: 'peers', title: 'Peer examples and the best in class', tab: 'Peers', asks: 'Who already does this job, what each does well, and where each falls short.' },
  { key: 'fit', title: 'Why it is fit for purpose', tab: 'Fit for purpose', asks: 'For each choice in the design: why it fits these people and this context, what is adopted from peers and why, and what is deliberately different and why.' },
  { key: 'questions', title: 'Open questions for the holder', tab: 'Open questions', asks: 'What the research could not settle, and what the answer changes.' },
];

export const FINDING_SECTIONS: readonly FindingSection[] = ['standards', 'governing', 'stakeholders', 'resources', 'peers'];

/** A brief older than this, against the day it was completed, is stale: law and policy move. */
export const STALE_DAYS = 365;

// ---------------------------------------------------------------- validation

const isStr = (x: unknown): x is string => typeof x === 'string' && x.trim().length > 0;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const ID = /^[a-z0-9][a-z0-9.-]{0,63}$/;
const isDay = (x: unknown): x is string => typeof x === 'string' && DAY.test(x) && !Number.isNaN(Date.parse(`${x}T00:00:00Z`));
const days = (a: string, b: string) => (Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000;

/** A brief if the value matches the schema exactly, or every reason it does not. */
export function checkBrief(x: unknown): { ok: true; brief: ResearchBrief } | { ok: false; problems: string[] } {
  const problems: string[] = [];
  if (typeof x !== 'object' || x === null || Array.isArray(x)) return { ok: false, problems: ['not an object'] };
  const o = x as Record<string, unknown>;
  const allowed = new Set(['product', 'intent', 'date', 'by', ...SECTIONS.map((s) => s.key)]);
  for (const k of Object.keys(o)) if (!allowed.has(k)) problems.push(`unexpected field ${k}`);
  for (const k of ['product', 'intent', 'by']) if (!isStr(o[k])) problems.push(`${k} must be text`);
  if (!isDay(o['date'])) problems.push('date must be a day, as YYYY-MM-DD');
  const date = isDay(o['date']) ? o['date'] : null;
  const ids = new Set<string>();
  const fresh = (id: unknown, where: string) => {
    if (typeof id !== 'string' || !ID.test(id)) problems.push(`${where}: id must be lower-case letters, digits, dots or dashes`);
    else if (ids.has(id)) problems.push(`${where}: id ${id} is used twice`);
    else ids.add(id);
  };
  const findingIds = new Set<string>();
  for (const sec of FINDING_SECTIONS) {
    const list = o[sec];
    if (!Array.isArray(list)) {
      problems.push(`${sec} must be a list`);
      continue;
    }
    list.forEach((f: unknown, i) => {
      const at = `${sec}[${i}]`;
      if (typeof f !== 'object' || f === null) return void problems.push(`${at} is not an object`);
      const g = f as Record<string, unknown>;
      const keys = new Set(['id', 'name', 'source', 'says', 'requires', ...(sec === 'peers' ? ['well', 'short'] : [])]);
      for (const k of Object.keys(g)) if (!keys.has(k)) problems.push(`${at}: unexpected field ${k}`);
      fresh(g['id'], at);
      if (typeof g['id'] === 'string') findingIds.add(g['id']);
      if (!isStr(g['name'])) problems.push(`${at}: name must be text`);
      if (!isStr(g['says'])) problems.push(`${at}: says must say what the source says`);
      const s = g['source'] as Record<string, unknown> | undefined;
      if (!s || typeof s !== 'object') problems.push(`${at}: every finding needs its source: a URL, a title and the day it was read`);
      else {
        for (const k of Object.keys(s)) if (!['url', 'title', 'read', 'publisher'].includes(k)) problems.push(`${at}.source: unexpected field ${k}`);
        if (typeof s['url'] !== 'string' || !/^https?:\/\/[^\s/]+\.[^\s]+$/.test(s['url'])) problems.push(`${at}.source: url must be a web address`);
        if (!isStr(s['title'])) problems.push(`${at}.source: title must be text`);
        if (!isDay(s['read'])) problems.push(`${at}.source: read must be the day it was read, as YYYY-MM-DD`);
        else if (date && days(s['read'] as string, date) < 0) problems.push(`${at}.source: read after the brief's date`);
        if (s['publisher'] !== undefined && !isStr(s['publisher'])) problems.push(`${at}.source: publisher must be text`);
      }
      const req = g['requires'];
      if (!Array.isArray(req)) problems.push(`${at}: requires must be a list`);
      else
        req.forEach((r: unknown, j) => {
          const rat = `${at}.requires[${j}]`;
          if (typeof r !== 'object' || r === null) return void problems.push(`${rat} is not an object`);
          const q = r as Record<string, unknown>;
          for (const k of Object.keys(q)) if (!['id', 'slot', 'text', 'tolerance', 'mark'].includes(k)) problems.push(`${rat}: unexpected field ${k}`);
          fresh(q['id'], rat);
          if (q['slot'] !== 'constraints' && q['slot'] !== 'measures') problems.push(`${rat}: slot must be constraints or measures`);
          if (!isStr(q['text'])) problems.push(`${rat}: text must say what the product must do`);
          if (q['slot'] === 'measures' && !isStr(q['tolerance'])) problems.push(`${rat}: a measure needs its tolerance`);
          if (q['tolerance'] !== undefined && !isStr(q['tolerance'])) problems.push(`${rat}: tolerance must be text`);
          if (q['mark'] !== undefined && q['mark'] !== 'critical' && q['mark'] !== 'significant') problems.push(`${rat}: mark must be critical or significant`);
        });
      if (sec === 'peers')
        for (const k of ['well', 'short'])
          if (!Array.isArray(g[k]) || !(g[k] as unknown[]).length || !(g[k] as unknown[]).every(isStr)) problems.push(`${at}: ${k === 'well' ? 'what it does well' : 'where it falls short'} must be a list of at least one`);
    });
  }
  const fit = o['fit'];
  if (!Array.isArray(fit)) problems.push('fit must be a list');
  else
    fit.forEach((c: unknown, i) => {
      const at = `fit[${i}]`;
      if (typeof c !== 'object' || c === null) return void problems.push(`${at} is not an object`);
      const g = c as Record<string, unknown>;
      for (const k of Object.keys(g)) if (!['id', 'choice', 'why', 'adopted', 'different', 'traces'].includes(k)) problems.push(`${at}: unexpected field ${k}`);
      fresh(g['id'], at);
      if (!isStr(g['choice'])) problems.push(`${at}: choice must be text`);
      if (!isStr(g['why'])) problems.push(`${at}: why must say why it fits`);
      for (const k of ['adopted', 'different']) {
        const l = g[k];
        if (!Array.isArray(l)) problems.push(`${at}: ${k} must be a list`);
        else
          l.forEach((d: unknown, j) => {
            const e = (d ?? {}) as Record<string, unknown>;
            if (!isStr(e['from']) || !findingIds.has(e['from'] as string)) problems.push(`${at}.${k}[${j}]: from must name a finding in this brief`);
            if (!isStr(e['what']) || !isStr(e['why'])) problems.push(`${at}.${k}[${j}]: what and why must be text`);
          });
      }
      if (!Array.isArray(g['traces']) || !(g['traces'] as unknown[]).length || !(g['traces'] as unknown[]).every(isStr)) problems.push(`${at}: traces must name at least one place on the schematic`);
    });
  const qs = o['questions'];
  if (!Array.isArray(qs)) problems.push('questions must be a list');
  else
    qs.forEach((q: unknown, i) => {
      const at = `questions[${i}]`;
      const g = (q ?? {}) as Record<string, unknown>;
      for (const k of Object.keys(g)) if (!['id', 'text', 'why', 'from'].includes(k)) problems.push(`${at}: unexpected field ${k}`);
      fresh(g['id'], at);
      if (!isStr(g['text']) || !isStr(g['why'])) problems.push(`${at}: text and why must be text`);
      if (!Array.isArray(g['from']) || !(g['from'] as unknown[]).every((f) => typeof f === 'string' && findingIds.has(f))) problems.push(`${at}: from must list findings in this brief`);
    });
  return problems.length ? { ok: false, problems } : { ok: true, brief: x as ResearchBrief };
}

// ---------------------------------------------------------------- from the brief to the schematic

export const findingsOf = (b: ResearchBrief): readonly (Finding & { readonly section: FindingSection })[] => FINDING_SECTIONS.flatMap((sec) => b[sec].map((f) => ({ ...f, section: sec })));

export const findingOf = (b: ResearchBrief, id: string) => findingsOf(b).find((f) => f.id === id);

/** The research as the pipeline holds it: the brief if it is valid, why not if it is not, and where each requirement landed. */
export interface Research {
  readonly brief: ResearchBrief | null;
  readonly problems: readonly string[];
  /** For a requirement the holder had already written: the id of their statement, which carries it instead. */
  readonly matched: Readonly<Record<string, string>>;
}

/** The id a requirement's statement carries on the schematic. */
export const statementId = (requirement: string) => `R:${requirement}`;

/**
 * What the brief adds to the schematic. A requirement the holder already wrote, in the same slot and nearly the same
 * words, is not added twice: their statement carries it. Every other requirement becomes a statement supplied by
 * research, assumed until the holder confirms it, with the finding and its source.
 */
export function researchStatements(b: ResearchBrief, existing: readonly Statement[]): { statements: Statement[]; matched: Record<string, string> } {
  const statements: Statement[] = [];
  const matched: Record<string, string> = {};
  for (const f of findingsOf(b))
    for (const r of f.requires) {
      const mine = existing.find((s) => s.slot === r.slot && same(s.text, r.text, 0.75));
      if (mine) {
        matched[r.id] = mine.id;
        continue;
      }
      statements.push({ id: statementId(r.id), slot: r.slot, text: r.text, state: 'assumed', supplied: { kind: 'research', finding: f.id, source: f.source }, ...(r.tolerance ? { tolerance: r.tolerance } : {}), ...(r.mark ? { mark: r.mark } : {}) });
    }
  return { statements, matched };
}

/** Read a brief for the pipeline: valid or not, it is reported, never silently dropped. */
export function readResearch(x: unknown, existing: readonly Statement[]): { research: Research; statements: Statement[] } {
  const c = checkBrief(x);
  if (!c.ok) return { research: { brief: null, problems: c.problems, matched: {} }, statements: [] };
  const { statements, matched } = researchStatements(c.brief, existing);
  return { research: { brief: c.brief, problems: [], matched }, statements };
}

/** The balloons one requirement reaches: its own statement, or the holder's statement that already said it. */
function reqBalloons(r: Research, id: string, st: readonly Ballooned[]): number[] {
  const sid = r.matched[id] ?? statementId(id);
  return st.filter((s) => s.id === sid).map((s) => s.balloon);
}

/** Where each fit-for-purpose claim stands on the schematic: the balloons each of its traces reaches, and the ones that reach none. */
export function traceFit(r: Research, st: readonly Ballooned[]): { id: string; choice: string; balloons: number[]; loose: string[] }[] {
  const b = r.brief;
  if (!b) return [];
  const reqIds = new Set(findingsOf(b).flatMap((f) => f.requires.map((q) => q.id)));
  const norm = (t: string) => t.toLowerCase().replace(/\s+/g, ' ').trim();
  return b.fit.map((c) => {
    const balloons = new Set<number>();
    const loose: string[] = [];
    for (const t of c.traces) {
      const hit = reqIds.has(t)
        ? reqBalloons(r, t, st)
        : findingOf(b, t)
          ? findingOf(b, t)!.requires.flatMap((q) => reqBalloons(r, q.id, st))
          : st.filter((s) => norm(s.text).includes(norm(t)) || (s.words !== undefined && norm(s.words).includes(norm(t)))).map((s) => s.balloon);
      if (hit.length) for (const x of hit) balloons.add(x);
      else loose.push(t);
    }
    return { id: c.id, choice: c.choice, balloons: [...balloons].sort((x, y) => x - y), loose };
  });
}

/** Every requirement the brief raises, with the balloon that carries it, if any. */
export function requirementBalloons(r: Research, st: readonly Ballooned[]): { id: string; finding: string; text: string; slot: Slot; balloon: number | null; theirs: boolean }[] {
  if (!r.brief) return [];
  return findingsOf(r.brief).flatMap((f) => f.requires.map((q) => ({ id: q.id, finding: f.id, text: q.text, slot: q.slot as Slot, balloon: reqBalloons(r, q.id, st)[0] ?? null, theirs: q.id in r.matched })));
}

/** Sources read more than STALE_DAYS before the brief was completed. */
export const staleSources = (b: ResearchBrief): readonly Finding[] => findingsOf(b).filter((f) => days(f.source.read, b.date) > STALE_DAYS);

// ---------------------------------------------------------------- the brief as Markdown

const cite = (s: Source) => `[${s.title}](${s.url})${s.publisher ? `, ${s.publisher}` : ''}, read ${s.read}`;
const cell = (t: string) => t.replace(/\|/g, '\\|').replace(/\n/g, ' ');

/** The brief as a document for people: one section per part, every finding with its source and what it requires. */
export function renderBrief(b: ResearchBrief): string {
  const out: string[] = [`# Research brief: ${b.product}`, '', `Researched for \`${b.intent}\` by ${b.by}, completed ${b.date}. Every finding names its source and the day it was read, and says what it requires of the product. Each requirement goes onto the schematic as a statement supplied by research, for the holder to confirm or change before signing.`, ''];
  const sources = findingsOf(b).length;
  const reqs = findingsOf(b).reduce((n, f) => n + f.requires.length, 0);
  out.push(`${sources} findings, ${reqs} requirements, ${b.peers.length} peers, ${b.fit.length} fit-for-purpose choices and ${b.questions.length} open questions.`, '');
  out.push('```mermaid', 'flowchart LR', '  w["The read intent"] --> s["Standards and law"] & g["Governing bodies"] & k["Stakeholders"] & r["Existing resources"] & p["Peers"]', '  s & g & k --> q["Requirements, each with its source"]', '  r & p --> f["Why it is fit for purpose"]', '  q --> sch["Statements on the schematic"]', '  f --> sch', '  sch --> h{{"The holder confirms or changes, and signs"}}', '```', '');
  for (const sec of SECTIONS) {
    out.push(`## ${sec.title}`, '', `_${sec.asks}_`, '');
    if (sec.key === 'fit') {
      for (const c of b.fit) {
        out.push(`### ${c.choice}`, '', c.why, '');
        if (c.adopted.length) out.push('Adopted:', '', ...c.adopted.map((a) => `- From ${findingOf(b, a.from)?.name ?? a.from}: ${a.what}. ${a.why}`), '');
        if (c.different.length) out.push('Deliberately different:', '', ...c.different.map((a) => `- From ${findingOf(b, a.from)?.name ?? a.from}: ${a.what}. ${a.why}`), '');
        out.push(`On the schematic through: ${c.traces.map((t) => `\`${t}\``).join(', ')}.`, '');
      }
      continue;
    }
    if (sec.key === 'questions') {
      out.push('| Question | What the answer changes | From |', '| --- | --- | --- |', ...b.questions.map((q) => `| ${cell(q.text)} | ${cell(q.why)} | ${q.from.map((f) => findingOf(b, f)?.name ?? f).join('; ')} |`), '');
      continue;
    }
    for (const f of b[sec.key]) {
      out.push(`### ${f.name}`, '', `Source: ${cite(f.source)}.`, '', f.says, '');
      if ('well' in f) out.push('Does well:', '', ...(f as Peer).well.map((w) => `- ${w}`), '', 'Falls short:', '', ...(f as Peer).short.map((w) => `- ${w}`), '');
      if (f.requires.length) out.push('Requires of the product:', '', ...f.requires.map((r) => `- \`${r.id}\` (${r.slot === 'measures' ? 'measure' : 'constraint'}${r.mark ? `, ${r.mark}` : ''}): ${r.text}${r.tolerance ? `, held to ${r.tolerance}` : ''}`), '');
    }
  }
  return `${out.join('\n').replace(/\n{3,}/g, '\n\n').trim()}\n`;
}
