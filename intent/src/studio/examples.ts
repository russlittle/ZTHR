/**
 * The studio's built-in examples: a handful of made-up products, each shown at a different point on the way from
 * rough words to a released package. They ship with the code (examples/<slug>/, gathered by tools/examples.ts) and
 * are never written to anyone's workspace.
 *
 * Nothing about where an example stands is stored. Opening one runs its words, its sample readings and its answers
 * through the same engine the studio uses, signs it and issues its revisions the way the studio does, so a released
 * example's package is computed, deterministically, every time. Every open is a fresh copy, and a copy nobody has
 * touched is not kept as one of the person's products.
 */
import bundle from '../../examples/examples.json' with { type: 'json' };
import { checkReading } from '../frame.ts';
import type { OwnJourney } from '../journeys.ts';
import type { Options } from '../interfaces.ts';
import { prepare, type Given, type Prepared, type Tune } from '../pipeline.ts';
import { STAGES, type Stage } from '../progress.ts';
import { datumHash, isSignedFor, nextRelease, studioStage, type Issued } from './stage.ts';

/** The states an example can be shown in. */
export type ExampleState = Extract<Stage, 'questions' | 'readback' | 'signed' | 'released'>;

export interface ExampleMeta {
  readonly order: number;
  /** Always ends "(example)", so it can never pass for the person's own product or the factory's. */
  readonly product: string;
  /** What this example shows, in a sentence. */
  readonly summary: string;
  readonly state: ExampleState;
  readonly line: { readonly name: string; readonly serves: string; readonly end: string };
  readonly holder: { readonly name: string; readonly role: string };
  readonly options?: Options;
  readonly signedAt?: string;
}

export interface ExampleSource {
  readonly slug: string;
  readonly meta: ExampleMeta;
  readonly words: string;
  readonly readings: readonly unknown[];
  readonly answers: Readonly<Record<string, Given>>;
  readonly schema?: { readonly path: string; readonly text: string };
  /** The research brief R&D gathered for it, as a workspace keeps research.json; checked by the engine like any other. */
  readonly research?: unknown;
  readonly revisions: readonly { readonly words?: string; readonly answers?: Readonly<Record<string, Given>>; readonly reason: string | null }[];
}

export const EXAMPLES: readonly ExampleSource[] = (bundle as unknown as { examples: ExampleSource[] }).examples;

export const exampleBySlug = (slug: string): ExampleSource | undefined => EXAMPLES.find((e) => e.slug === slug);

/** An issued revision with what it was built from, as the studio keeps it. */
export interface ExampleIssued extends Issued {
  readonly inputs: { path: string; words: string; readings: unknown[]; answers: Record<string, Given>; journeys: { accepted: string[]; own: OwnJourney[] }; options: Options; provided?: { path: string; text: string }; people: { holder?: { name: string; role: string }; tune: Record<string, Tune> } };
}

/** The studio state an example opens in: every field the studio keeps for its work. */
export interface ExampleCopy {
  readonly example: string;
  path: string;
  words: string;
  readings: unknown[];
  answers: Record<string, Given>;
  asked: Record<string, string>;
  releases: ExampleIssued[];
  signed: { datum: string; at: string; by?: string } | null;
  holder: { name: string; role: string };
  product: string;
  tune: Record<string, Tune>;
  options: Options;
  journeys: { accepted: string[]; own: OwnJourney[] };
  provided: { path: string; text: string } | null;
  /** The research brief the example carries, or null. */
  research: unknown;
}

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const SIGNED_AT = '2026-11-01T12:00:00.000Z';

interface Fixed {
  path: string;
  readings: unknown[];
  holder: { name: string; role: string };
  options: Options;
  provided: { path: string; text: string } | null;
  research: unknown;
}

/** Exactly as the studio prepares its work on every change. */
function prep(f: Fixed, words: string, answers: Record<string, Given>, releases: readonly Issued[]): Prepared {
  const last = releases.at(-1);
  return prepare({
    files: [{ path: f.path, text: words }, ...(f.provided ? [f.provided] : [])],
    readings: f.readings,
    answers,
    journeys: { accepted: [], own: [] },
    people: { holder: f.holder, tune: {} },
    options: f.options,
    ...(f.research === null ? {} : { research: f.research }),
    ...(last ? { prior: last.balloons } : {}),
  });
}

/** The question each answer was given to, so the studio's "Your answers" can show it. */
function askedFor(f: Fixed, words: string, answers: Record<string, Given>, releases: readonly Issued[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const id of Object.keys(answers)) {
    const rest = { ...answers };
    delete rest[id];
    const q = prep(f, words, rest, releases).questions.find((x) => x.id === id) ?? prep(f, words, {}, releases).questions.find((x) => x.id === id);
    out[id] = q?.text ?? id;
  }
  return out;
}

class ExampleError extends Error {}

/**
 * Open an example as a fresh copy of its studio state, worked out through the engine. Throws when the example does
 * not reach the state it declares, so a broken example fails its test rather than showing something untrue.
 */
export function exampleCopy(slug: string): ExampleCopy {
  const ex = exampleBySlug(slug);
  if (!ex) throw new ExampleError(`no example called ${slug}`);
  const m = ex.meta;
  const f: Fixed = { path: `${slug}.md`, readings: clone([...ex.readings]), holder: { ...m.holder }, options: clone(m.options ?? {}), provided: ex.schema ? { ...ex.schema } : null, research: ex.research === undefined ? null : clone(ex.research) };
  const at = m.signedAt ?? SIGNED_AT;
  const sign = (p: Prepared, releases: readonly Issued[]) => ({ datum: datumHash(p, releases), at, by: m.holder.name });
  const releases: ExampleIssued[] = [];
  let signed: ExampleCopy['signed'] = null;
  if (m.state === 'released') {
    if (!ex.revisions.length) throw new ExampleError(`${slug} is released but lists no revisions`);
    for (const rev of ex.revisions) {
      const words = rev.words ?? ex.words;
      const answers = clone({ ...(rev.answers ?? ex.answers) });
      const p = prep(f, words, answers, releases);
      signed = sign(p, releases);
      if (!isSignedFor(p, { words, releases, signed })) throw new ExampleError(`${slug} revision ${releases.length + 1} cannot be signed: ${p.questions.length} redlines, ${p.unread.length} unread`);
      const r = nextRelease(p, releases, rev.reason ?? undefined);
      const man = JSON.parse(r.files['manifest.json']!) as { package: string; ready: boolean; revision: number };
      if (!man.ready) throw new ExampleError(`${slug} revision ${man.revision} is not ready: ${r.problems.join('; ')}`);
      releases.push({
        revision: man.revision,
        reason: rev.reason,
        package: man.package,
        ready: true,
        datum: JSON.parse(r.files['datum.json']!),
        balloons: JSON.parse(r.files['balloons.json']!),
        inputs: { path: f.path, words, readings: clone(f.readings), answers: clone(answers), journeys: { accepted: [], own: [] }, options: clone(f.options), ...(f.provided ? { provided: { ...f.provided } } : {}), ...(f.research === null ? {} : { research: clone(f.research) }), people: { holder: { ...f.holder }, tune: {} } },
      });
    }
  }
  const answers = clone({ ...ex.answers });
  const p = prep(f, ex.words, answers, releases);
  if (m.state === 'signed') {
    signed = sign(p, releases);
    if (!isSignedFor(p, { words: ex.words, releases, signed })) throw new ExampleError(`${slug} cannot be signed: ${p.questions.length} redlines, ${p.unread.length} unread`);
  }
  const copy: ExampleCopy = {
    example: slug,
    path: f.path,
    words: ex.words,
    readings: f.readings,
    answers,
    asked: askedFor(f, ex.words, answers, releases),
    releases,
    signed,
    holder: f.holder,
    product: m.product,
    tune: {},
    options: f.options,
    journeys: { accepted: [], own: [] },
    provided: f.provided,
    research: f.research,
  };
  const reached = studioStage(p, copy);
  if (reached !== m.state) throw new ExampleError(`${slug} declares ${m.state} but the engine puts it at ${reached}`);
  return copy;
}

/** Where an example copy stands, by the studio's own rule. */
export function exampleStage(c: ExampleCopy): Stage {
  return studioStage(prep(c, c.words, c.answers, c.releases), c);
}

/** A plain-language line for the state an example opens in. */
export function stateLabel(e: ExampleSource): string {
  const n = e.revisions.length;
  switch (e.meta.state) {
    case 'questions':
      return 'Questions still open';
    case 'readback':
      return 'Ready to sign';
    case 'signed':
      return 'Signed';
    case 'released':
      return n > 1 ? `Released, revision ${n}` : 'Released, revision 1';
  }
}

const STAGE_LABEL = Object.fromEntries(STAGES.map((s) => [s.key, s.label])) as Record<Stage, string>;
export const stageName = (s: Stage): string => STAGE_LABEL[s];

// ---------------------------------------------------------------- telling an untouched copy from the person's own work

interface Shape {
  words?: string;
  path?: string;
  readings?: readonly unknown[];
  answers?: Record<string, unknown>;
  releases?: readonly unknown[];
  signed?: unknown;
  journeys?: { accepted?: readonly unknown[]; own?: readonly unknown[] };
  options?: unknown;
  provided?: unknown;
  research?: unknown;
  tune?: Record<string, unknown>;
}

const copies = new Map<string, ExampleCopy>();
const cached = (slug: string): ExampleCopy => {
  const hit = copies.get(slug);
  if (hit) return hit;
  const c = exampleCopy(slug);
  copies.set(slug, c);
  return c;
};
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const packagesOf = (rs: readonly unknown[] | undefined) => (rs ?? []).map((r) => (r as { package?: unknown }).package ?? null);

/**
 * The example this state is an untouched copy of, or null when the person has written, answered, read, signed,
 * released or chosen anything the example did not come with.
 */
export function untouchedCopyOf(s: Shape): string | null {
  if (typeof s.words !== 'string' || !s.words.trim()) return null;
  for (const e of EXAMPLES) {
    if (e.words !== s.words) continue;
    let c: ExampleCopy;
    try {
      c = cached(e.slug);
    } catch {
      continue;
    }
    if (
      same(s.readings ?? [], c.readings) &&
      same(s.answers ?? {}, c.answers) &&
      same(packagesOf(s.releases), packagesOf(c.releases)) &&
      same(s.signed ?? null, c.signed) &&
      (s.journeys?.accepted ?? []).length === 0 &&
      (s.journeys?.own ?? []).length === 0 &&
      same(s.options ?? {}, c.options) &&
      same(s.provided ?? null, c.provided) &&
      same(s.research ?? null, c.research) &&
      Object.keys(s.tune ?? {}).length === 0
    )
      return e.slug;
  }
  return null;
}

/** Only readings that pass the schema count: an example's samples always do. */
export const sampleFamilies = (e: ExampleSource): string[] => e.readings.filter((r) => checkReading(r).ok).map((r) => (r as { family: string }).family);

// ---------------------------------------------------------------- the picker

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/** The studio's list of examples: each opens as a fresh copy. */
export function examplePicker(): string {
  return `<p class="ex-h" id="ex-h">Pick an example. Each one opens as a fresh copy, so you can change anything; your own work is kept in Product lines.</p><ul class="ex-list" aria-labelledby="ex-h">${EXAMPLES.map(
    (e) => `<li><button type="button" class="ex-pick" data-example="${esc(e.slug)}"><span class="ex-name">${esc(e.meta.product.replace(/\s*\(example\)$/, ''))}</span><span class="ex-state">${esc(stateLabel(e))}</span><span class="ex-what">${esc(e.meta.summary)}</span></button></li>`,
  ).join('')}</ul>`;
}

/** What the studio says when an example has opened. */
export function openedMessage(e: ExampleSource): string {
  const fams = sampleFamilies(e);
  const readings = fams.length ? ` Its readings, ${fams.join(' and ')}, are samples written by hand for this example to stand in for two model families, so you can see agreement and redlines without calling a model.` : '';
  return `Opened a copy of the ${e.meta.product.replace(/\s*\(example\)$/, '').toLowerCase()} example: ${stateLabel(e).toLowerCase()}.${readings}`;
}
