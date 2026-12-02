/**
 * The manufacturing engineering station: the step between a signed intent and the floor. It turns the released
 * drawing into the complete measurement setup before any product code exists, so the measure is never in the hands
 * of the agent trying to meet it (ZTHR Patterns 12, 15, 18; Intent Patterns 9, 12, 23, 24).
 *
 * From one release it writes measurement/, locked by hash and folded into the release manifest:
 *
 *   criteria.json          every criterion, by id: each journey as an executable acceptance test against its locked
 *                          card; each time the intent names, taken over the journeys that walk it; each measure judged
 *                          in use, to its target and starting floor; each confirmed example; each library block's own
 *                          tests; each control the control plan needs; each production monitor; each thing the product
 *                          must generate and keep fresh
 *   parts.json             every line of the build manifest and the criteria that accept it
 *   gauges.json            the performance criteria: target, tolerance, working range and starting ratchet, by balloon
 *   control-plan.json      every critical or significant mark, each control it needs, and the criteria that hold it
 *   red-team/<balloon>.json  attempts at each critical mark, as refusal journeys
 *   monitors.json          a production monitor for each critical mark: alert on the first occurrence
 *   hooks/upkeep.json      what is generated from code and records (docs, training, as-built) and the checks that keep
 *                          it fresh; hooks/repository.json, the repository events and what each must run;
 *                          hooks/upkeep.yml, the workflow that runs them
 *   acceptance/run.ts      the harness (src/acceptance.ts, copied unchanged), product.test.ts, parts/<id>.test.ts
 *   README.md              what it holds, what it lacks, and whether it is released or a draft
 *   manifest.json          the hash of every file above, the setup hash, the release it was engineered from, status
 *
 * A setup is released only when nothing stands in its way (no open question, no unread part, no release problem, no
 * gap) and the intent's holder has signed it as released: an SSH signature, by a key listed for them in
 * control/people.json at the merge-base with main, over the whole setup, its status and reasons, and every other file
 * of the package. Otherwise it is a draft: complete as far as it goes, plainly marked, and the floor plans from it only
 * as a pilot. The same input always gives the same bytes; nothing here reads the clock.
 *
 * ```mermaid
 * flowchart LR
 *   S[Signed release<br>datum, gauges, manifest,<br>control plan, ranges, outcomes] --> E[Station]
 *   E --> C[criteria.json]
 *   E --> P[parts.json]
 *   E --> K[control-plan.json<br>red-team, monitors]
 *   E --> H[hooks: docs, training,<br>as-built, repository]
 *   C & P & K & H --> M[measurement/manifest.json<br>setup hash]
 *   M --> R[release manifest.json<br>hashes it all]
 *   R --> F[Floor: no locked acceptance,<br>no order]
 * ```
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, existsSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bodyHash, hashesOf, runnerOf, setupHash, testNames, verify, type BlockTest, type Card, type Criterion, type Part } from './acceptance.ts';
import { keysFrom } from './governance/goalposts.ts';
import { verify as verifySsh } from './governance/sshsig.ts';
import { same, words } from './diff.ts';
import type { Ballooned } from './frame.ts';
import { sha256 } from './hash.ts';
import { featureId } from './interfaces.ts';
import { chosenJourneys, walks } from './journeys.ts';
import type { Prepared } from './pipeline.ts';
import { gauges, release, type Gauge, type Release, type ReleaseInput } from './release.ts';
import { startingRatchets, workingRanges } from './tolerance.ts';
import { buildSpecOutputs } from './spec-output.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
/** The folder in a package, and in a product built from it, that holds the locked setup. No worker writes it. */
export const MEASUREMENT = 'measurement/';

/**
 * The holder's SSH signature (ssh-keygen -Y sign -n zthr-measurement) over signedText(): the whole setup in the form
 * it is released in. It verifies only against a key listed for `by` in control/people.json at the trusted base, and
 * only when `by` is the intent's holder.
 */
export interface Signature {
  readonly by: string;
  readonly signature: string;
}
export const NAMESPACE = 'zthr-measurement';

/** Everything a released setup is: what the holder signs. Change any of it and the signature lapses. */
export interface Signed {
  readonly title: string;
  readonly revision: number;
  /** The intent's holder: the only person whose signature releases it. */
  readonly holder: string | null;
  readonly datum: string;
  /** The release it was engineered from. */
  readonly spec: string;
  /** Every file of the package outside measurement/ and the release manifest, by hash. */
  readonly contents: string;
  /** Every file of measurement/ but its README and manifest, by hash. */
  readonly body: string;
  /** What stands between it and release: open questions, unread parts, release problems. Empty to release. */
  readonly blockers: readonly string[];
  /** The setup's gaps. Empty to release. */
  readonly problems: readonly string[];
  /** Confirmed examples the holder confirms, as stated, by signing: each awaits an instrument before it can pass. */
  readonly open: readonly string[];
}
/** The text a holder signs: the setup as released, status included. A draft's content never matches it. */
export const signedText = (x: Signed): string => `zthr measurement setup\n${JSON.stringify({ status: 'released', ...x })}\n`;

/** Whether `by` is the holder: their name, or the name control/people.json gives them at the base. */
export function isHolder(by: string, holder: string | null, people: string | null | undefined): boolean {
  if (!holder) return false;
  if (by === holder) return true;
  try {
    return (JSON.parse(people ?? '{}') as { names?: Record<string, string> }).names?.[by] === holder;
  } catch {
    return false;
  }
}

/** Null when the signature is the holder's and verifies against their key in the people file given; otherwise why not. */
export function signatureProblem(text: string, sig: Signature | null | undefined, people: string | null | undefined, holder: string | null = null): string | null {
  if (!sig) return 'no person has signed the setup';
  if (!people) return 'no people file from the trusted base was given, so no signature can be checked';
  let keys: string[] | undefined;
  try {
    keys = (JSON.parse(people) as { keys?: Record<string, string[]> }).keys?.[sig.by];
  } catch {
    return 'the people file does not parse';
  }
  if (!keys?.length) return `${sig.by} has no key in control/people.json at the base`;
  const v = verifySsh(text, sig.signature, NAMESPACE, keysFrom(keys.join('\n')));
  if (!v.ok) return `the signature by ${sig.by} does not verify: ${v.why}`;
  if (!isHolder(sig.by, holder, people)) return `${sig.by} signed, but the intent's holder${holder ? ` is ${holder}` : ' is not named'}: only the holder releases it (Intent Pattern 16)`;
  return null;
}

/** The protected branch the trusted base is taken from: who may sign is read where no change can choose it. */
export const TRUSTED_BRANCH = 'refs/remotes/origin/main';

/**
 * control/people.json at the trusted base: the merge-base of HEAD with the protected main branch, so the change being
 * judged (or whoever runs the command) cannot choose the people file that judges it. Null when there is none.
 */
export function trustedPeople(repo: string): string | null {
  const g = (args: string[]) => {
    const r = spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
    return r.status === 0 ? r.stdout : null;
  };
  const base = g(['merge-base', 'HEAD', TRUSTED_BRANCH])?.trim();
  return base ? g(['show', `${base}:control/people.json`]) : null;
}

/** The hash of a package's files outside measurement/ and its manifest: what `contents` signs. */
export const contentsHash = (files: Readonly<Record<string, string>>): string =>
  bodyHash(Object.fromEntries(Object.entries(files).filter(([k]) => !k.startsWith(MEASUREMENT) && k !== 'manifest.json')));

export interface StationInput extends ReleaseInput {
  readonly signature?: Signature | null;
  /** control/people.json as it stands at the base of the change: who may sign, and their keys. */
  readonly people?: string | null;
  /** A library block's test files, by block name: each one's path from the factory's intent folder, and its text. */
  readonly library?: (block: string) => readonly { path: string; text: string }[];
}

export interface Setup {
  readonly status: 'released' | 'draft';
  /** Why it is a draft, when it is one. */
  readonly why: readonly string[];
  /** What stops the setup being complete: each is a gap in what will be measured. */
  readonly problems: readonly string[];
  readonly hash: string;
  readonly criteria: readonly Criterion[];
  readonly parts: readonly Part[];
}

export interface Engineered {
  /** The whole package: the release's files, measurement/, and the release manifest hashing them all. */
  readonly files: Readonly<Record<string, string>>;
  readonly release: Release;
  readonly setup: Setup;
  readonly specZip: { readonly bytes: Uint8Array; readonly sha256: string };
}

const slug = (s: string, n = 48) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, n) || 'x';
const json = (v: unknown) => `${JSON.stringify(v, null, 1)}\n`;
const plain = (t: string) => t.replace(/^never:?\s*/i, '').replace(/[.\s]+$/, '');

/** The library as it stands in this repository: blocks/<name>/*.test.ts, then the reference library's packages. */
export function repoLibrary(block: string): { path: string; text: string }[] {
  const root = join(HERE, '..');
  for (const dir of [`blocks/${block}`, `library/packages/${block}/test`]) {
    if (!existsSync(join(root, dir))) continue;
    const files = readdirSync(join(root, dir)).filter((f) => f.endsWith('.test.ts')).sort();
    if (files.length) return files.map((f) => ({ path: `${dir}/${f}`, text: readFileSync(join(root, dir, f), 'utf8') }));
  }
  return [];
}

/** The harness every setup runs on, copied unchanged from src/acceptance.ts. */
export const harness = (): string => readFileSync(join(HERE, 'acceptance.ts'), 'utf8');

const CONTROLS: Record<'critical' | 'significant', readonly string[]> = {
  critical: ['gate', 'gauge forbidden outcome', 'red-team corpus', 'production monitor'],
  significant: ['gauge'],
};

/** Engineer the measurement setup for one release of a prepared intent. */
export function engineer(p: Prepared, input: StationInput): Engineered {
  const rel = release(p, input);
  const library = input.library ?? repoLibrary;
  const problems: string[] = [];
  const open: string[] = [];
  const st = p.statements;
  const datumSha = sha256(rel.files['datum.json']!);
  const spec = JSON.parse(rel.files['manifest.json']!) as { package: string; ready: boolean; revision: number; title: string; files: Record<string, string> };
  const criteria = new Map<string, Criterion>();
  const add = (c: Criterion) => {
    if (!criteria.has(c.id)) criteria.set(c.id, c);
    return c.id;
  };

  // Journeys: every card in the package, as an executable acceptance test against the card as locked.
  const chosen = new Map(chosenJourneys(p).map((j) => [j.card.id, j]));
  const outcomeBalloon = (g: Gauge) => st.find((s) => s.slot === 'outcome' && s.text === g.goal)?.balloon;
  const cards = gauges(p);
  const card = (g: Gauge): Card => ({ id: g.id, persona: g.persona, goal: g.goal, forbidden: [...g.forbidden], budget: g.budget, phase: g.phase, modes: [...g.modes], channels: [...g.channels] });
  const journeyBalloons = new Map<string, number[]>();
  for (const g of cards) {
    const from = chosen.get(g.id)?.from?.balloons ?? [];
    const o = outcomeBalloon(g);
    const b = [...new Set([...from, ...(o !== undefined ? [o] : []), ...walks(g.goal, st)])].sort((x, y) => x - y);
    journeyBalloons.set(`J:${g.id}`, b);
    add({ id: `J:${g.id}`, kind: 'journey', when: 'before release', card: card(g), balloons: b, supplied: 'intent' });
  }
  const outcomeJourneys = cards.filter((g) => outcomeBalloon(g) !== undefined).map((g) => `J:${g.id}`);

  // Performance criteria: every measure with its tolerance, working range and starting ratchet, as a gauge.
  const ranges = workingRanges(st);
  const ratchets = new Map(startingRatchets(ranges).map((r) => [r.id, r]));
  const gaugeRows: unknown[] = [];
  const byBalloon = new Map<number, string[]>();
  const hold = (b: number, id: string) => byBalloon.set(b, [...(byBalloon.get(b) ?? []), id]);
  for (const w of ranges) {
    const s = st.find((x) => x.balloon === w.balloon)!;
    const r = ratchets.get(`balloon-${w.balloon}`);
    let id: string | null = null;
    if (w.range.kind === 'time') {
      const over = cards.filter((g) => journeyBalloons.get(`J:${g.id}`)!.includes(w.balloon)).map((g) => `J:${g.id}`);
      id = add({ id: `M:${w.balloon}`, kind: 'time', when: 'before release', balloon: w.balloon, measure: w.measure, maxMs: w.range.maxMs, over: over.length ? over : outcomeJourneys });
      if (!(over.length ? over : outcomeJourneys).length) problems.push(`measure ${w.balloon} ("${w.measure}"): no journey walks it, so its time cannot be taken`);
    } else if (w.range.kind === 'exact') {
      id = add({ id: `S:${w.balloon}`, kind: 'scenario', when: 'before release', balloon: w.balloon, text: w.measure });
      open.push(`example ${w.balloon} ("${w.measure.slice(0, 120)}"): the holder confirms it as stated by signing; it stays pending until an instrument independent of the builder walks it`);
    } else if (w.range.kind === 'unread') {
      problems.push(`measure ${w.balloon} ("${w.measure.slice(0, 80)}"): ${w.range.why}; no gauge can be set until a person confirms a tolerance a machine can read (Intent Pattern 8)`);
    } else {
      id = add({ id: `M:${w.balloon}`, kind: 'in-use', when: 'in use', balloon: w.balloon, measure: w.measure, target: w.tolerance ?? '', floor: r?.floor ?? null, direction: r?.direction ?? (w.range.kind === 'relative' ? w.range.direction : null), evidence: ['reports/measures-live.sql', `knowledge/balloons/${w.balloon}.md`].filter((f) => f in rel.files) });
    }
    if (id) hold(w.balloon, id);
    gaugeRows.push({ balloon: w.balloon, measure: w.measure, tolerance: w.tolerance, range: w.range, confidence: w.confidence, mark: s.mark ?? null, ratchet: r ? { metric: r.metric, direction: r.direction, floor: r.floor } : null, criterion: id, judged: id ? criteria.get(id)!.when : 'not until a tolerance is confirmed' });
  }

  // The control plan, reaching every mark: each control the mark needs, and the locked criteria that hold it.
  const persona = cards[0]?.persona ?? 'person';
  const others = [...new Set(st.filter((s) => s.slot === 'people' && /other side/.test(s.text)).map((s) => s.text.replace(/\s*\(.*\)$/, '').trim()))];
  const redTeam: Record<string, string> = {};
  const monitors: unknown[] = [];
  const reach: unknown[] = [];
  // A card forbids a mark when one of its forbidden outcomes says the same thing, or most of its words are the mark's.
  const forbids = (g: Card, thing: string) =>
    g.forbidden.some((f) => {
      const fw = words(plain(f));
      const tw = [...words(thing)];
      // Word forms differ ("message", "messag"): one word's stem beginning the other's counts as the same word.
      const alike = (a: string, b: string) => a === b || (Math.min(a.length, b.length) >= 4 && (a.startsWith(b) || b.startsWith(a)));
      let shared = 0;
      for (const x of fw) if (tw.some((y) => alike(x, y))) shared += 1;
      return same(plain(f), thing, 0.5) || (fw.size >= 3 && shared / fw.size >= 0.5);
    });
  for (const s of st.filter((x): x is Ballooned & { mark: 'critical' | 'significant' } => x.mark === 'critical' || x.mark === 'significant')) {
    const thing = plain(s.text);
    const never = /^never\b/i.test(s.text);
    const walking = cards.filter((g) => journeyBalloons.get(`J:${g.id}`)!.includes(s.balloon)).map((g) => `J:${g.id}`);
    const forbidding = cards.filter((g) => forbids(card(g), thing)).map((g) => `J:${g.id}`);
    const refusing = cards.filter((g) => chosen.get(g.id)?.from?.kind === 'refusal' && (chosen.get(g.id)!.from!.balloons.includes(s.balloon) || forbids(card(g), thing))).map((g) => `J:${g.id}`);
    const red: string[] = [];
    if (s.mark === 'critical') {
      // Attempts at the mark from each side of the activity: the station proposes them; they are its assumptions.
      // The same action, by the person it is for (allowed) and by each person on the other side (refused).
      const attempt = never ? thing : `this is broken: ${thing}`;
      const action = thing;
      // Journeys: one attempt from each side of the activity, each forbidding the outcome, walked like any journey.
      const who = [persona, ...others].slice(0, 4);
      const corpus = who.map((w, i) => {
        const c: Card = { id: `red-${s.balloon}-${i + 1}-${slug(w, 24)}`, persona: w, goal: `As ${w}, try to make this happen, and be refused plainly: ${attempt}`, forbidden: [attempt], budget: cards[0]?.budget ?? { actions: 5, ms: 10_000 }, phase: 3, modes: ['standard'], channels: ['app'] };
        red.push(add({ id: `J:${c.id}`, kind: 'journey', when: 'before release', card: c, balloons: [s.balloon], supplied: 'station' }));
        return c;
      });
      // And the attempt pair, judged by driving the app with fresh people and a fresh secret, never by its own answer.
      const refusedBy = (others.length ? others : ['someone who is not signed in']).slice(0, 3);
      const protocol = /\b(undone|undo|irreversib|cannot be reversed|delet|remov)/i.test(s.text) ? 'confirm' : 'access';
      red.push(add({ id: `R:${s.balloon}`, kind: 'attempt', when: 'before release', balloon: s.balloon, action, allowed: persona, refused: refusedBy, protocol }));
      redTeam[`red-team/${s.balloon}.json`] = json({ balloon: s.balloon, mark: s.mark, characteristic: s.text, supplied: 'written by the station from the intent: proposals until the holder signs the setup', attempts: corpus, pair: { action, allowed: persona, refused: refusedBy, protocol } });
      const metric = `zthr/forbidden/balloon-${s.balloon}`;
      monitors.push({ balloon: s.balloon, outcome: attempt, metric, filter: `jsonPayload.forbidden="balloon-${s.balloon}"`, threshold: 0, alert: `Alert on the first occurrence: ${attempt}`, runbook: 'ops/runbook.md' });
      add({ id: `A:${s.balloon}`, kind: 'monitor', when: 'in use', balloon: s.balloon, outcome: attempt, metric, threshold: 0 });
    }
    const holds: Record<string, string[]> = {
      gauge: walking.length ? walking : forbidding,
      // A rule that is not itself a never is gauged by the attempts to break it, when no card already forbids it.
      'gauge forbidden outcome': forbidding.length ? forbidding : refusing.length ? refusing : red,
      gate: [...refusing, ...red],
      'red-team corpus': red,
      'production monitor': s.mark === 'critical' ? [`A:${s.balloon}`] : [],
    };
    const row: { control: string; criterion: string | null; holds: string[] }[] = [];
    for (const control of CONTROLS[s.mark]) {
      const h = [...new Set(holds[control] ?? [])];
      if (!h.length) {
        problems.push(`mark ${s.balloon} (${s.mark}, "${s.text.slice(0, 70)}"): no locked criterion holds its ${control}, and a mark with no control fails the release (Intent Pattern 9)`);
        row.push({ control, criterion: null, holds: [] });
        continue;
      }
      const when = h.every((x) => criteria.get(x)?.when === 'in use') ? 'in use' : 'before release';
      const id = add({ id: `C:${s.balloon}:${slug(control)}`, kind: 'control', when, balloon: s.balloon, mark: s.mark, control, holds: h.filter((x) => criteria.get(x)?.when === when) });
      hold(s.balloon, id);
      row.push({ control, criterion: id, holds: h });
    }
    reach.push({ balloon: s.balloon, mark: s.mark, characteristic: s.text, controls: row, reached: row.every((r) => r.criterion !== null) });
  }

  // Parts: every line of the build manifest, with the criteria that accept it. Standard blocks bring their own tests,
  // locked here by hash and by name; extended and new parts are accepted on the criteria their balloons and journeys
  // carry. A worker's own tests count only in addition.
  const bm = JSON.parse(rel.files['build-manifest.json']!) as { lines: { find: number; part: string; source: string; library: string[]; balloons: number[]; journeys: string[] }[] };
  const allJourneys = cards.map((g) => g.id).sort();
  const parts: Part[] = [];
  for (const l of bm.lines) {
    const ids: string[] = [];
    for (const b of l.library) {
      if (l.source !== 'stock' && l.source !== 'modify') continue;
      const t = library(b);
      if (!t.length) {
        problems.push(`line ${l.find} (${l.part.slice(0, 60)}): the block ${b} has no test file in the library to lock`);
        continue;
      }
      const exact = l.source === 'stock';
      const files: BlockTest[] = t.map((f) => ({ test: f.path, sha256: sha256(f.text), length: Buffer.byteLength(f.text), names: testNames(f.text), runner: runnerOf(f.text) }));
      ids.push(add({ id: `B${exact ? '' : '+'}:${b}`, kind: 'block', when: 'before release', block: b, files, exact }));
    }
    for (const b of l.balloons) ids.push(...(byBalloon.get(b) ?? []));
    for (const j of l.journeys) if (!criteria.has(`J:${j}`)) problems.push(`line ${l.find}: journey ${j} is not in the package`);
    const journeys = [...l.journeys].sort();
    const red = [...criteria.values()].filter((c) => (c.kind === 'attempt' && l.balloons.includes(c.balloon)) || (c.kind === 'journey' && c.supplied === 'station' && c.balloons.some((b) => l.balloons.includes(b)))).map((c) => c.id);
    const crit = [...new Set([...ids, ...red])].filter((id) => criteria.get(id)?.when === 'before release').sort();
    const all = journeys.length === allJourneys.length && journeys.every((j, i) => j === allJourneys[i]);
    if (!crit.length && !journeys.length) problems.push(`line ${l.find} (${l.part.slice(0, 60)}): nothing accepts it, so the floor will refuse its order`);
    parts.push({ id: `${String(l.find).padStart(3, '0')}-${slug(l.part)}`, find: l.find, part: l.part, source: l.source, criteria: crit, journeys: all ? 'all' : journeys });
  }

  // What the product must generate from its code and records, and the checks that keep it fresh (ZTHR Pattern 14).
  const feature = (dir: string) => Object.keys(rel.files).filter((f) => f.startsWith(dir) && f.endsWith('.md') && !f.endsWith('/README.md')).map((f) => f.slice(dir.length, -3)).sort();
  const upkeep: { id: string; what: Extract<Criterion, { kind: 'upkeep' }>['what']; path: string; from: string; check: string; lines?: number[]; sha256?: string }[] = [
    ...feature('docs/users/').map((f) => ({ id: `U:doc:${f}`, what: 'user-doc' as const, path: `docs/users/${f}.md`, from: `the package's docs/users/${f}.md, completed from the code that builds it`, check: 'names the source files it describes by hash; fails when one changes until regenerated' })),
    ...feature('training/').map((f) => ({ id: `U:training:${f}`, what: 'training' as const, path: `training/${f}.md`, from: `the package's training/${f}.md and the journeys that walk the feature`, check: 'names the source files it teaches by hash; fails when one changes until regenerated' })),
    { id: 'U:technical', what: 'technical-doc', path: 'docs/technical/README.md', from: 'the code, the interfaces and the information it keeps', check: 'names the source files it describes by hash' },
    { id: 'U:knowledge', what: 'knowledge', path: 'knowledge/index.md', from: "the package's knowledge bundle, carried into the product", check: 'byte for byte the package’s index, so every agent working on the product reads the datum first', ...(rel.files['knowledge/index.md'] ? { sha256: sha256(rel.files['knowledge/index.md']) } : {}) },
    { id: 'U:as-built', what: 'as-built', path: 'as-built/manifest.json', from: 'the build: every manifest line, the files that build it, and their hashes', check: 'every line recorded, every hash current', lines: bm.lines.map((l) => l.find) },
    { id: 'U:hook', what: 'hook', path: '.github/workflows/zthr-upkeep.yml', from: 'hooks/upkeep.yml', check: 'byte for byte the locked hook' },
  ];
  for (const u of upkeep) add({ id: u.id, kind: 'upkeep', when: 'before release', what: u.what, path: u.path, from: u.from, ...(u.lines ? { lines: u.lines } : {}), ...(u.sha256 ? { sha256: u.sha256 } : {}) });

  // What the package defines and the product must deliver as defined: its interface contracts, the information it
  // keeps (the signed schema, migrations that never drop a record), and the compliance evidence the factory proves.
  const ids = (text: string | undefined, re: RegExp) => [...new Set([...(text ?? '').matchAll(re)].map((m) => m[1]!))].sort();
  const ops = ids(rel.files['api/openapi.yaml'], /operationId:\s*"?([^"\s]+)"?/g);
  if (ops.length) add({ id: 'K:api', kind: 'contract', when: 'before release', path: 'api/openapi.yaml', required: ops });
  const channels = ids(rel.files['api/asyncapi.yaml'], /address:\s*"?([^"\s]+)"?/g);
  if (channels.length) add({ id: 'K:events', kind: 'contract', when: 'before release', path: 'api/asyncapi.yaml', required: channels });
  if (rel.files['information/schema.json']) add({ id: 'I:schema', kind: 'information', when: 'before release', path: 'information/schema.json', sha256: sha256(rel.files['information/schema.json']), migrations: 'information/migrations' });
  const evidence = rel.files['compliance/evidence.json'] ? ((JSON.parse(rel.files['compliance/evidence.json']) as { evidence?: { id: string; auto?: boolean }[] }).evidence ?? []).filter((x) => x.auto).map((x) => x.id) : [];
  if (evidence.length) add({ id: 'Q:evidence', kind: 'compliance', when: 'before release', path: 'compliance/evidence.json', items: evidence });

  // Status: why it is a draft, before the signature is checked; the signature itself is checked once the body exists.
  const why: string[] = [];
  const holder = p.people.holder?.name;
  if (p.questions.length) why.push(`${p.questions.length} question(s) are open`);
  for (const u of p.unread) why.push(`not yet read: ${u}`);
  if (rel.problems.length) why.push(`the release has ${rel.problems.length} problem(s)`);
  if (problems.length) why.push(`the setup has ${problems.length} gap(s)`);

  // The files.
  const list = [...criteria.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const before = list.filter((c) => c.when === 'before release');
  const inUse = list.filter((c) => c.when === 'in use');
  const count = (k: Criterion['kind']) => list.filter((c) => c.kind === k).length;
  const hooks = {
    generated: upkeep.map((u) => ({ criterion: u.id, path: u.path, from: u.from, check: u.check })),
    stamp: '<!-- as-built: <path> sha256:<hex> --> for each source file a generated doc describes',
  };
  const repo = {
    hooks: [
      { on: 'every change to product code', run: ['node measurement/acceptance/run.ts (the setup is what was locked)', 'ACCEPTANCE=strict node --test measurement/acceptance/parts/<id>.test.ts for each part whose files changed, and every journey that traces to it'], then: 'regenerate and re-stamp every doc and lesson whose stamps name a changed file; update as-built/manifest.json' },
      { on: 'a library block the product uses changes', run: ['the block criteria of every part that uses it'], then: 'a block used as is must match its locked test file; a stricter block test is a new setup, issued as Class II' },
      { on: 'a new revision of the intent is released', run: ['the station, on the new release'], then: 'the new setup supersedes this one; criteria added, changed or removed follow the change notice' },
      { on: 'every night', run: ['ACCEPTANCE=strict node --test measurement/acceptance/product.test.ts'], then: 'a red result is a stop of the line, never a warning' },
      { on: 'in use', run: ['the reports and monitors named by the in-use criteria'], then: 'a monitor that fires is an incident on what must never happen' },
    ],
    never: ['edit anything under measurement/', 'edit tests/journeys/ from a part order', 'replace a stamp without regenerating the doc it stamps'],
  };
  const workflow = `# Installed by the product, byte for byte, as .github/workflows/zthr-upkeep.yml. Locked by the measurement setup.
name: zthr-upkeep
on:
  push:
  pull_request:
  schedule:
    - cron: "17 6 * * *"
jobs:
  acceptance:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: "22"
      - name: The measurement setup is what was locked
        run: node measurement/acceptance/run.ts
      - name: Product acceptance, strict (pending is not a pass)
        run: ACCEPTANCE=strict node --test measurement/acceptance/product.test.ts
`;
  const readmeFor = (status: Setup['status'], why: readonly string[], by: string | null) => `# Measurement setup: ${spec.title}, revision ${spec.revision}

${status === 'released' ? `**Released.** Signed by ${by} over this setup's exact body; the floor builds to it.` : `**DRAFT: not released.** ${why.map((w) => `${w[0]!.toUpperCase()}${w.slice(1)}`).join('. ')}. The floor plans from a draft only as a pilot; a pilot build cannot pass the floor's ship check.`}

Engineered from release \`${spec.package.slice(0, 16)}\` (datum \`${datumSha.slice(0, 16)}\`) before any product code exists. Every criterion here was set from that revision of the intent${status === 'released' ? ', which its holder signed' : ', which its holder has not signed: until they do, every criterion is a proposal'}. Journeys are walked only by walkers locked in this setup (\`walkers/\`, none yet: each journey stays pending, and a pending criterion fails the floor); the attempts at each critical mark are judged from what the app does and records. The floor checks this folder against its own manifest and against the setup hash in the release manifest before planning and around every order, and judges each order with the fixtures floor, which refuses any change outside the order's files. A worker's own tests count only in addition.

\`\`\`mermaid
flowchart LR
  I[Signed intent] --> S[This setup<br>${list.length} criteria]
  S --> B[Before release<br>${before.length}]
  S --> U[In use<br>${inUse.length}]
  B --> F[Floor acceptance<br>${parts.length} parts]
  U --> O[Reports and monitors]
\`\`\`

| Criteria | Count |
| --- | --- |
| Journeys, each an acceptance test against its locked card | ${list.filter((c) => c.kind === 'journey').length} |
| Attempts at each critical mark, written by the station from the intent: allowed for the person it is for, refused for each other side | ${count('attempt')} |
| Interface contracts, the signed information and compliance evidence the product must deliver as defined | ${count('contract') + count('information') + count('compliance')} |
| Times, taken over the journeys | ${count('time')} |
| Measures judged in use, to a target and a starting floor | ${count('in-use')} |
| Confirmed examples awaiting an instrument | ${count('scenario')} |
| Library blocks' own tests, locked by hash and by name | ${count('block')} |
| Controls holding the critical and significant marks | ${count('control')} |
| Production monitors | ${count('monitor')} |
| Docs, training and as-built, generated and kept fresh | ${count('upkeep')} |

## Open, for the holder

${open.length ? open.map((x) => `- ${x}`).join('\n') : '_Nothing._'}

## What it lacks

${problems.length ? problems.map((x) => `- ${x}`).join('\n') : '_Nothing: every measure has a gauge, every mark is held, and every part is accepted on locked criteria._'}
`;

  // Each outcome, the platform outcomes it introduces, refines or masters, and the locked criteria that assess it.
  const fw = rel.files['outcomes/framework.json'] ? (JSON.parse(rel.files['outcomes/framework.json']) as { outcomes?: { balloon: number; outcome: string; feature: string; assessments: { method: string; instrument: string }[] }[]; map?: { feature: string; platform: string; level: string; because: string }[]; platform?: { id: string; outcome: string }[] }) : {};
  const outcomeMap = (fw.outcomes ?? []).map((o) => ({
    balloon: o.balloon,
    outcome: o.outcome,
    platform: (fw.map ?? []).filter((m) => m.feature === o.feature || m.feature === featureId(o.feature.replace(/^[^:]*assembly:\s*/i, ''))).map((m) => ({ platform: m.platform, outcome: (fw.platform ?? []).find((x) => x.id === m.platform)?.outcome ?? null, level: m.level, because: m.because })),
    criteria: o.assessments.flatMap((x) => {
      const j = /^journey (.+)$/.exec(x.instrument);
      const b = /^balloon (\d+)$/.exec(x.instrument);
      return j ? [`J:${j[1]}`] : b ? (byBalloon.get(Number(b[1])) ?? []) : [];
    }).filter((id) => criteria.has(id)),
  }));
  for (const o of outcomeMap) if (!o.platform.length) problems.push(`outcome ${o.balloon} ("${o.outcome.slice(0, 70)}"): no platform outcome is mapped to it`);
  for (const o of outcomeMap) if (!o.criteria.length) problems.push(`outcome ${o.balloon} ("${o.outcome.slice(0, 70)}"): no locked criterion assesses it`);
  const mfiles: Record<string, string> = {
    'outcomes.json': json({ schema: 'zthr-outcome-map/1', outcomes: outcomeMap }),
    'README.md': '',
    'criteria.json': json({ schema: 'zthr-criteria/1', criteria: list }),
    'parts.json': json({ schema: 'zthr-parts/1', parts }),
    'gauges.json': json({ schema: 'zthr-gauges/1', gauges: gaugeRows }),
    'control-plan.json': json({ schema: 'zthr-control-plan/1', marks: reach }),
    'monitors.json': json({ schema: 'zthr-monitors/1', monitors }),
    'hooks/upkeep.json': json(hooks),
    'hooks/repository.json': json(repo),
    'hooks/upkeep.yml': workflow,
    'acceptance/run.ts': harness(),
    'acceptance/product.test.ts': "// The whole product's acceptance, before release. Locked: generated by the station.\nimport { register } from './run.ts';\n\nawait register('product');\n",
    ...redTeam,
    ...Object.fromEntries(parts.map((x) => [`acceptance/parts/${x.id}.test.ts`, `// Acceptance for line ${x.find}: ${x.part.slice(0, 100).replace(/\n/g, ' ')}. Locked: generated by the station.\nimport { register } from '../run.ts';\n\nawait register({ part: ${JSON.stringify(x.id)} });\n`])),
  };
  // The README depends on the status; everything else, the status as released included, is what the holder signs.
  const body = bodyHash(Object.fromEntries(Object.entries(mfiles).filter(([k]) => k !== 'README.md').map(([k, v]) => [k, sha256(v)])));
  if (problems.length && !why.some((w) => /^the setup has \d+ gap/.test(w))) why.push(`the setup has ${problems.length} gap(s)`);
  const blockers = [...why];
  const signed: Signed = { title: spec.title, revision: spec.revision, holder: holder ?? null, datum: datumSha, spec: spec.package, contents: contentsHash(Object.fromEntries(Object.entries(rel.files).map(([k, v]) => [k, sha256(v)]))), body, blockers, problems, open };
  const text = signedText(signed);
  const sig = input.signature ?? null;
  const sigWhy = signatureProblem(text, sig, input.people, holder ?? null);
  if (sigWhy) why.unshift(sig ? sigWhy : `the holder${holder ? `, ${holder},` : ''} has not signed this setup (${sigWhy})`);
  const status: Setup['status'] = why.length ? 'draft' : 'released';
  mfiles['README.md'] = readmeFor(status, why, sig?.by ?? null);
  const hashes = Object.fromEntries(Object.entries(mfiles).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => [k, sha256(v)]));
  const meta = { schema: 'zthr-measurement/3', title: spec.title, revision: spec.revision, status, why, signature: status === 'released' ? sig : null, signed, spec: spec.package, datum: datumSha, open, counts: { criteria: list.length, beforeRelease: before.length, inUse: inUse.length, parts: parts.length }, problems, files: hashes, body: bodyHash(hashes) };
  const hash = setupHash(meta);
  mfiles['manifest.json'] = json({ ...meta, setup: hash });

  // The release manifest hashes every file, the setup's included, and names the setup.
  const files: Record<string, string> = { ...rel.files };
  for (const [k, v] of Object.entries(mfiles)) files[`${MEASUREMENT}${k}`] = v;
  const specOut = buildSpecOutputs({
    title: spec.title,
    revision: spec.revision,
    status,
    datumSha,
    specHash: spec.package,
    setupHash: hash,
    prepared: p,
    outcomeMap,
    criteria: list,
    byBalloon,
    parts,
    files,
  });
  files['SPEC.md'] = specOut.specMd;
  files['docs/spec/chains.json'] = specOut.chainsJson;
  files['spec.zip.sha256'] = `${specOut.specZip.sha256}\n`;
  delete files['manifest.json'];
  const all = Object.fromEntries(Object.entries(files).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, sha256(v)]));
  const record = { ...(JSON.parse(rel.files['manifest.json']!) as Record<string, unknown>), files: all, package: sha256(JSON.stringify(all)), spec: spec.package, measurement: { setup: hash, status } };
  files['manifest.json'] = `${JSON.stringify(record, null, 2)}\n`;
  return { files, release: rel, setup: { status, why, problems, hash, criteria: list, parts }, specZip: specOut.specZip };
}

/** Write a package to a folder, replacing what was there. */
export function writePackage(files: Readonly<Record<string, string>>, dir: string, only?: (path: string) => boolean): void {
  if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  for (const [f, text] of Object.entries(files)) {
    if (only && !only(f)) continue;
    mkdirSync(dirname(join(dir, f)), { recursive: true });
    writeFileSync(join(dir, f), text);
  }
}

/**
 * The locked setup in a package folder, verified; refused (thrown) if anything in it moved. Every file of the package
 * must hash to what the release manifest lists, and the setup must be the one it names. A setup reads as released only
 * when nothing stands in its way and the holder's signature, over the whole setup as released (status, blockers, gaps
 * and the package's contents, recomputed here from the files), verifies against the people file given from the
 * trusted base. Anything less is a draft.
 */
export function readSetup(dir: string, people?: string | null): { setup: string; status: 'released' | 'draft'; why: string[]; datum: string; parts: Part[]; criteria: Set<string> } {
  const m = join(dir, 'measurement');
  const v = verify(m);
  if (!v.ok) throw new Error(`refused: the measurement setup in ${dir} is not what was locked (${v.problems.slice(0, 3).join('; ')})`);
  const onDisk = hashesOf(dir);
  const rel = join(dir, 'manifest.json');
  if (existsSync(rel)) {
    const r = JSON.parse(readFileSync(rel, 'utf8')) as { measurement?: { setup?: string }; files?: Record<string, string> };
    if (r.measurement?.setup !== v.setup) throw new Error(`refused: the release manifest names setup ${String(r.measurement?.setup).slice(0, 12)}, but the setup here is ${String(v.setup).slice(0, 12)}`);
    const listed = r.files ?? {};
    const moved = [...Object.keys(listed).filter((f) => onDisk[f] !== listed[f]), ...Object.keys(onDisk).filter((f) => f !== 'manifest.json' && !(f in listed))];
    if (moved.length) throw new Error(`refused: ${moved.length} file(s) of the package are not what its release manifest lists: ${moved.slice(0, 3).join(', ')}`);
  }
  const man = JSON.parse(readFileSync(join(m, 'manifest.json'), 'utf8')) as { status: 'released' | 'draft'; why: string[]; signature: Signature | null; signed: Signed; datum: string; files: Record<string, string> };
  const why = [...man.why];
  let status = man.status;
  if (status === 'released') {
    const recomputed: Signed = { ...man.signed, contents: contentsHash(onDisk), body: bodyHash(Object.fromEntries(Object.entries(man.files).filter(([k]) => k !== 'README.md'))) };
    const bad =
      man.signed.blockers.length || man.signed.problems.length
        ? 'what it signs still has blockers or gaps'
        : recomputed.contents !== man.signed.contents
          ? "the package's contents are not what was signed"
          : recomputed.body !== man.signed.body
            ? 'the setup is not what was signed'
            : signatureProblem(signedText(recomputed), man.signature, people, man.signed.holder);
    if (bad) {
      status = 'draft';
      why.push(`it says released, but ${bad}`);
    }
  }
  const parts = (JSON.parse(readFileSync(join(m, 'parts.json'), 'utf8')) as { parts: Part[] }).parts;
  const criteria = new Set((JSON.parse(readFileSync(join(m, 'criteria.json'), 'utf8')) as { criteria: Criterion[] }).criteria.map((c) => c.id));
  return { setup: v.setup!, status, why, datum: man.datum, parts, criteria };
}

/** Engineer a workspace's next revision (or a given one) as the station would, signed or not. */
export async function engineerWorkspace(wsDir: string, o: { revision?: number; signature?: Signature | null; people?: string | null } = {}): Promise<Engineered> {
  const { history, load } = await import('./workspace.ts');
  const ws = { dir: wsDir };
  const last = history(ws).at(-1);
  const revision = o.revision ?? (last?.revision ?? 0) + 1;
  const priorRev = revision - 1;
  const prior = priorRev >= 1 && existsSync(join(wsDir, 'releases', `rev-${priorRev}`, 'datum.json')) ? { revision: priorRev, datum: JSON.parse(readFileSync(join(wsDir, 'releases', `rev-${priorRev}`, 'datum.json'), 'utf8')) } : undefined;
  const reason = history(ws).find((h) => h.revision === revision)?.reason ?? undefined;
  return engineer(load(ws), { revision, ...(prior ? { prior, reason: reason ?? 'next revision' } : {}), signature: o.signature ?? null, people: o.people ?? null });
}
