/**
 * The About page, the training for each role and the as-built glass box, generated from the records at build time:
 * the signed intent, the research brief, the product's parts and their tests, the journeys walked on a fresh sample
 * copy (with the steps each took and any refusal it met), the factory floor's log and work orders, and the floor
 * gaps the crews logged. Nothing here is written by hand; a test fails when a record it reads is missing.
 *
 * ```mermaid
 * flowchart LR
 *   I[intent.md] --> R[records.json]
 *   P[data/process.json] --> R
 *   S[src/parts/*] --> R
 *   J[journeys walked now] --> R
 *   F[floor.log.jsonl + orders] --> R
 *   G[FLOOR-GAPS.md] --> R
 *   R --> A[About] & T[Training per role] & B[As built]
 * ```
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { journeys } from '../journeys/index.ts';
import { walk } from '../journeys/kit.ts';
import { budget } from '../journeys/budget.ts';
import { ROLES, type Role } from '../parts/custom-assembly-a-fully-working-copy-with-sample/index.ts';
import { DEMO, INTENTS, VIEW_ROLE, type View } from './intents.ts';
import { PARTS, WEB_BLOCKS } from '../custom.ts';

export interface Walked {
  readonly name: string;
  readonly steps: readonly string[];
  readonly ms: number;
  readonly budget: { readonly actions: number; readonly ms: number };
  readonly forbidden: readonly string[];
  readonly error?: string;
}

export interface RoleTraining {
  readonly role: Role;
  readonly label: string;
  readonly comesToDo: readonly string[];
  readonly steps: readonly { readonly title: string; readonly does: string }[];
  readonly never: readonly string[];
  readonly journeys: readonly Walked[];
}

export interface Records {
  readonly generatedAt: string;
  readonly commit: string;
  readonly about: {
    readonly title: string;
    readonly endInMind: string;
    readonly job: string;
    readonly today: string;
    readonly whyNow: string;
    readonly whoFor: string;
    readonly comesToDo: readonly string[];
    readonly never: readonly string[];
    readonly standards: readonly string[];
  };
  readonly research: readonly { readonly claim: string; readonly source?: string }[];
  readonly training: readonly RoleTraining[];
  readonly asBuilt: {
    readonly parts: readonly { readonly dir: string; readonly statement: string; readonly tests: number; readonly custom: string; readonly moveOnto: readonly string[] }[];
    readonly blocks: readonly { readonly block: string; readonly parts: number }[];
    readonly journeys: readonly Walked[];
    readonly orders: { readonly total: number; readonly byKind: Readonly<Record<string, number>> };
    readonly floor: readonly { readonly order: string; readonly accepted: boolean; readonly failed: string | null; readonly at: string }[];
    readonly gaps: { readonly open: number; readonly fixed: number; readonly items: readonly string[] };
    readonly screens: readonly { readonly view: View; readonly intents: readonly string[] }[];
  };
}

/** The sentence after a "Label:" opening in the intent, up to the end of its paragraph. */
export function paragraph(md: string, label: string): string {
  const line = md.split('\n').find((l) => l.startsWith(`${label}:`));
  if (!line) throw new Error(`the intent has no "${label}:" paragraph`);
  return line.slice(label.length + 1).trim();
}

/** The bullets under a "## heading" of the intent. */
export function bullets(md: string, heading: string): string[] {
  const at = md.indexOf(`## ${heading}`);
  if (at < 0) throw new Error(`the intent has no "${heading}" section`);
  const rest = md.slice(at).split('\n').slice(1);
  const out: string[] = [];
  for (const l of rest) {
    if (l.startsWith('## ')) break;
    if (l.startsWith('- ')) out.push(l.slice(2).replace(/^Never: /, '').trim());
  }
  return out;
}

/** The statement a part's own comment opens with. */
export function statementOf(src: string): string {
  const m = /\/\*\*([\s\S]*?)\*\//.exec(src);
  const text = (m?.[1] ?? '').split('\n').map((l) => l.replace(/^\s*\*\s?/, '').trim()).filter(Boolean).join(' ');
  return (/^(.+?\.)(\s|$)/.exec(text)?.[1] ?? text).trim();
}

/** Which role a journey walks as, from its name. */
export function roleOf(name: string): Role {
  const rules: [RegExp, Role][] = [
    [/office-of-prior-learning|opl/, 'opl'],
    [/registrar/, 'registrar'],
    [/auditor|provost|information-technology|outside-service/, 'auditor'],
    [/committee|award/, 'committee'],
    [/faculty-staff|evaluator|staff-who-see|ai-scores|ai-claim|recommendation|continuing-education/, 'evaluator'],
    [/mentor/, 'mentor'],
  ];
  return rules.find(([re]) => re.test(name))?.[1] ?? 'student';
}

/** Which of the intent's "never" lines a role is held to, by the words each line names. */
export function neverFor(role: Role, never: readonly string[]): string[] {
  const words: Record<Role, RegExp> = {
    student: /student/i,
    mentor: /staff|student/i,
    opl: /Office of Prior Learning|staff who see|financial/i,
    evaluator: /evaluators|faculty staff|staff who see|AI review/i,
    committee: /award|AI review/i,
    registrar: /registrar/i,
    auditor: /auditors|information technology/i,
  };
  return never.filter((n) => words[role].test(n));
}

export async function walkAll(): Promise<Walked[]> {
  const out: Walked[] = [];
  for (const [name, j] of Object.entries(journeys)) {
    try {
      const w = await walk(j);
      out.push({ name, steps: w.steps, ms: Math.round(w.ms), budget: budget(name), forbidden: w.forbidden });
    } catch (e) {
      out.push({ name, steps: [], ms: 0, budget: budget(name), forbidden: [], error: (e as Error).message });
    }
  }
  return out;
}

export interface Sources {
  /** The product's folder (cpl/). */
  readonly product: string;
  /** The signed intent. */
  readonly intent: string;
  readonly commit: string;
  readonly now: Date;
}

export async function records(s: Sources): Promise<Records> {
  const md = readFileSync(s.intent, 'utf8');
  const never = bullets(md, 'What each person may never do');
  const comesToDo = bullets(md, 'What each person comes to do');
  const standards = md
    .split('\n')
    .filter((l) => /^- (CAEL|Middle States|SUNY|New York State|UUP|Federal law)/.test(l))
    .map((l) => l.slice(2).split(':')[0]!.trim());
  const process = JSON.parse(readFileSync(join(s.product, 'data/process.json'), 'utf8')) as Record<string, { items?: unknown[] } | string>;
  const research: { claim: string; source?: string }[] = [];
  for (const key of ['principles', 'limits', 'timelines', 'fees', 'evaluators', 'interview', 'appeals']) {
    const v = process[key];
    if (!v || typeof v === 'string') continue;
    for (const it of v.items ?? []) {
      if (typeof it === 'string') research.push({ claim: it, source: 'SUNY Empire Credit for Prior Learning Policy (100.101) and catalog, read ' + String(process['retrieved']) });
      else {
        const o = it as { rule?: string; fee?: string; amount?: string; sources?: { title: string; url: string }[] };
        const claim = o.rule ?? (o.fee ? `${o.fee}: ${o.amount ?? ''}` : '');
        if (claim) research.push({ claim, ...(o.sources?.[0] ? { source: `${o.sources[0].title} (${o.sources[0].url})` } : {}) });
      }
    }
  }
  const walked = await walkAll();
  const training: RoleTraining[] = ROLES.map(({ role, label }) => ({
    role,
    label,
    comesToDo: comesToDo.filter((c) => (role === 'opl' ? /Office of Prior Learning/.test(c) : role === 'evaluator' ? /^evaluators|staff who see/.test(c) : role === 'registrar' ? /registrar/.test(c) : role === 'auditor' ? /auditors|provost|information technology|outside service/.test(c) : role === 'committee' ? false : false)),
    steps: DEMO.filter((d) => VIEW_ROLE[d.view] === role).map((d) => ({ title: d.title, does: d.does })),
    never: neverFor(role, never),
    journeys: walked.filter((w) => roleOf(w.name) === role),
  }));
  const partsDir = join(s.product, 'src/parts');
  const parts = readdirSync(partsDir)
    .sort()
    .map((dir) => {
      const files = readdirSync(join(partsDir, dir));
      const src = readFileSync(join(partsDir, dir, 'index.ts'), 'utf8');
      const tests = files.filter((f) => f.endsWith('.test.ts')).reduce((n, f) => n + (readFileSync(join(partsDir, dir, f), 'utf8').match(/^test\(/gm) ?? []).length, 0);
      return { dir, statement: statementOf(src), tests, src };
    });
  const blockUse: Record<string, number> = {};
  for (const p of parts) for (const b of PARTS[p.dir]?.blocks ?? []) blockUse[b] = (blockUse[b] ?? 0) + 1;
  for (const b of WEB_BLOCKS) blockUse[b] = (blockUse[b] ?? 0) + 1;
  const ordersDir = join(s.product, 'orders');
  const kinds: Record<string, number> = {};
  const orderFiles = existsSync(ordersDir) ? readdirSync(ordersDir).filter((f) => f.endsWith('.json')) : [];
  for (const f of orderFiles) {
    const k = (JSON.parse(readFileSync(join(ordersDir, f), 'utf8')) as { kind?: string }).kind ?? 'other';
    kinds[k] = (kinds[k] ?? 0) + 1;
  }
  const logFile = join(s.product, 'floor.log.jsonl');
  const floor = existsSync(logFile) ? readFileSync(logFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Records['asBuilt']['floor'][number]) : [];
  const gapsMd = readFileSync(join(s.product, 'FLOOR-GAPS.md'), 'utf8');
  const section = (h: string) => {
    const at = gapsMd.indexOf(h);
    if (at < 0) return '';
    const rest = gapsMd.slice(at + h.length);
    const end = rest.search(/\n## /);
    return end < 0 ? rest : rest.slice(0, end);
  };
  const rows = (t: string) => t.split('\n').filter((l) => l.startsWith('| ') && !l.startsWith('| ---') && !l.startsWith('| Order |'));
  const openRows = rows(section('## Open'));
  const fixedRows = rows(section('## Fixed'));
  const wide = section('## Factory-wide').split('\n').filter((l) => l.startsWith('- '));
  return {
    generatedAt: s.now.toISOString(),
    commit: s.commit,
    about: {
      title: md.split('\n')[0]!.replace(/^# /, ''),
      endInMind: paragraph(md, 'End in mind'),
      job: paragraph(md, 'What job is it hired for'),
      today: paragraph(md, 'How it works today (iCPL)'),
      whyNow: paragraph(md, 'Why now'),
      whoFor: paragraph(md, 'Who it is for'),
      comesToDo,
      never,
      standards,
    },
    research,
    training,
    asBuilt: {
      parts: parts.map(({ dir, statement, tests }) => ({ dir, statement, tests, custom: PARTS[dir]?.custom ?? '', moveOnto: PARTS[dir]?.moveOnto ?? [] })),
      blocks: Object.entries(blockUse)
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .map(([block, n]) => ({ block, parts: n })),
      journeys: walked,
      orders: { total: orderFiles.length, byKind: kinds },
      floor,
      gaps: { open: openRows.length + wide.length, fixed: fixedRows.length, items: [...openRows.map((r) => r.split('|').slice(1, 3).map((c) => c.trim()).join(': ')), ...wide.map((w) => w.slice(2))] },
      screens: (Object.keys(INTENTS) as View[]).map((view) => ({ view, intents: INTENTS[view] })),
    },
  };
}
