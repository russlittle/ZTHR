/**
 * The acceptance harness: the one generic instrument every locked measurement setup runs on. The manufacturing
 * engineering station (station.ts) copies this file, unchanged, into each package as measurement/acceptance/run.ts,
 * and hashes it with everything else there. The criteria it judges come from the package (criteria.json, parts.json);
 * journeys are walked only by walkers the setup itself lists and hashes (measurement/walkers/), checked by hash when
 * loaded; critical marks are judged by driving the app's interface and reading what each caller was handed. The
 * product supplies the app and what it delivers (docs, training, contracts, the as-built record), which are judged
 * against the package. Product code runs in this process, so it could write to the setup during a run: the setup is
 * verified again after every criterion and at the end, and any change fails the run.
 *
 * Every criterion ends pass, fail or pending. Pending means the product, or the instrument that walks it, does not
 * exist yet: it is reported as a to-do, never as a pass. Run with ACCEPTANCE=strict (as the floor does) and a
 * pending criterion fails, so an order can never be accepted on a measure that was not taken.
 *
 * It holds no case for any one product: a criterion is data, and this file treats every one of a kind the same way.
 * It imports nothing but node itself, so the package stays plain files any factory can run.
 *
 * ```mermaid
 * flowchart LR
 *   C[criteria.json<br>locked] --> R[run.ts<br>this harness, locked]
 *   P[parts.json<br>locked] --> R
 *   W[tests/journeys/*.ts<br>QA's walkers] --> R
 *   D[docs, training,<br>as-built record] --> R
 *   R --> V{pass / fail / pending}
 *   V -->|ACCEPTANCE=strict| S[pending fails]
 * ```
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export type When = 'before release' | 'in use';

/** A journey card, as the release package writes it. */
export interface Card {
  readonly id: string;
  readonly persona: string;
  readonly goal: string;
  readonly forbidden: readonly string[];
  readonly budget: { readonly actions: number; readonly ms: number };
  readonly phase?: number;
  readonly modes?: readonly string[];
  readonly channels?: readonly string[];
}

export type Criterion =
  /** A whole activity, walked by a walker locked in the setup (never one the product supplies) and judged against the card. */
  | { readonly id: string; readonly kind: 'journey'; readonly when: When; readonly card: Card; readonly balloons: readonly number[]; readonly supplied: 'intent' | 'station' }
  /**
   * An attempt at a critical mark, written by the station from the intent: the same action by the person it is for must
   * be done and recorded, and by each person on the other side refused plainly and recorded as refused. Judged from what
   * the app does and records, never from what it says about itself: an app that cannot attempt, refuses everyone or
   * allows everyone fails.
   */
  | { readonly id: string; readonly kind: 'attempt'; readonly when: When; readonly balloon: number; readonly action: string; readonly allowed: string; readonly refused: readonly string[]; readonly protocol?: 'access' | 'confirm' }
  /** An interface contract: every operation and channel the package defines is in the product's contract. */
  | { readonly id: string; readonly kind: 'contract'; readonly when: When; readonly path: string; readonly required: readonly string[] }
  /** The information it keeps: the product's schema is the signed one, and no migration drops a record. */
  | { readonly id: string; readonly kind: 'information'; readonly when: When; readonly path: string; readonly sha256: string; readonly migrations: string }
  /** Compliance evidence the factory proves on every release: each item produced, from files that exist. */
  | { readonly id: string; readonly kind: 'compliance'; readonly when: When; readonly path: string; readonly items: readonly string[] }
  /** A time the intent names, taken by the harness over the journeys that walk it. */
  | { readonly id: string; readonly kind: 'time'; readonly when: When; readonly balloon: number; readonly measure: string; readonly maxMs: number; readonly over: readonly string[] }
  /** A measure judged in use, by the report the package names, to a locked target. */
  | { readonly id: string; readonly kind: 'in-use'; readonly when: When; readonly balloon: number; readonly measure: string; readonly target: string; readonly floor: number | null; readonly direction: 'up' | 'down' | null; readonly evidence: readonly string[] }
  /** A confirmed example: locked now, and pending until an instrument independent of the builder is written for it. */
  | { readonly id: string; readonly kind: 'scenario'; readonly when: When; readonly balloon: number; readonly text: string }
  /** A library block's own tests: exact (used as is), or extended only by adding after the locked text, every locked test passing. */
  | { readonly id: string; readonly kind: 'block'; readonly when: When; readonly block: string; readonly files: readonly BlockTest[]; readonly exact: boolean }
  /** A control in the control plan: held by the criteria it names, all of which must pass. */
  | { readonly id: string; readonly kind: 'control'; readonly when: When; readonly balloon: number; readonly mark: 'critical' | 'significant'; readonly control: string; readonly holds: readonly string[] }
  /** A production monitor: an alert that fires on the first occurrence of what must never happen. */
  | { readonly id: string; readonly kind: 'monitor'; readonly when: When; readonly balloon: number; readonly outcome: string; readonly metric: string; readonly threshold: number }
  /** What the product must generate from its code and records, and keep fresh. */
  | { readonly id: string; readonly kind: 'upkeep'; readonly when: When; readonly what: 'user-doc' | 'training' | 'technical-doc' | 'knowledge' | 'as-built' | 'hook'; readonly path: string; readonly from: string; readonly lines?: readonly number[]; readonly sha256?: string };

/** One test file of a block, from the factory's intent folder, as locked. */
export interface BlockTest {
  readonly test: string;
  readonly sha256: string;
  /** The locked text's length: an extension keeps it, byte for byte, as the start of the file. */
  readonly length: number;
  readonly names: readonly string[];
  readonly runner: 'node' | 'vitest';
}

export interface Part {
  readonly id: string;
  readonly find: number;
  readonly part: string;
  readonly source: string;
  readonly criteria: readonly string[];
  /** The journeys that prove the part: their ids, or every journey in the package. */
  readonly journeys: readonly string[] | 'all';
}

export type Verdict = { readonly state: 'pass' } | { readonly state: 'fail'; readonly why: string } | { readonly state: 'pending'; readonly why: string };
const pass: Verdict = { state: 'pass' };
const fail = (why: string): Verdict => ({ state: 'fail', why });
const pending = (why: string): Verdict => ({ state: 'pending', why });

export const sha = (s: string | Buffer): string => createHash('sha256').update(s).digest('hex');

// ---------------------------------------------------------------- walking a journey against its locked card

/** What a walker is handed. It reports what it did; the card, not the walker, says what counts. */
export interface Walk {
  /** One visible step: a tap, a scroll, a field filled, a wait for the screen. */
  act(label?: string): void;
  /** Whether a forbidden outcome happened on the way, by its exact words on the card. */
  forbid(outcome: string, happened: boolean): void;
  /** The goal on the card was reached. */
  reached(): void;
}

export interface Walked {
  readonly verdict: Verdict;
  readonly actions: number;
  readonly ms: number;
}

/** How long the harness keeps watching after a walk returns: a forbidden outcome reported late still counts. */
export const SETTLE_MS = 50;

/**
 * Walk a card. Fails when a forbidden outcome happened at any point (during the walk or after it returned), when a
 * forbidden outcome on the card was never checked (not looked at is not held), when the goal was not reached, when
 * there was no app to walk or no visible step was taken, when the walk threw, when anything was reported after the
 * walk ended, or when it took more actions or longer than the card's budget.
 */
export async function walkCard(card: Card, walker: (app: unknown, ctx: Walk) => unknown, app: unknown, clock: () => number = () => performance.now()): Promise<Walked> {
  let actions = 0;
  let reached = false;
  let ended = false;
  const late: string[] = [];
  const checked = new Map<string, boolean>();
  const ctx: Walk = {
    act: (label) => {
      if (ended) late.push(`an action${label ? ` (${label})` : ''}`);
      actions += 1;
    },
    forbid: (outcome, happened) => {
      if (ended) late.push(`a report on "${outcome}"`);
      checked.set(outcome, (checked.get(outcome) ?? false) || happened);
    },
    reached: () => {
      if (ended) late.push('the goal');
      reached = true;
    },
  };
  const start = clock();
  let threw: string | null = null;
  try {
    await walker(app, ctx);
  } catch (e) {
    threw = (e as Error)?.message ?? String(e);
  }
  const ms = clock() - start;
  ended = true;
  // Keep watching: what the walk left running can still report, and a late forbidden outcome is still one.
  await new Promise((r) => setTimeout(r, SETTLE_MS));
  const why: string[] = [];
  if (app === null || app === undefined || (typeof app === 'object' && !Object.keys(app as object).length && typeof app !== 'function')) why.push('there was no app to walk');
  if (actions === 0) why.push('no visible step was taken: a walk that touches nothing proves nothing');
  if (late.length) why.push(`reported after the walk ended: ${late.slice(0, 3).join(', ')}`);
  if (threw !== null) why.push(`the walk threw: ${threw}`);
  for (const f of card.forbidden) {
    if (!checked.has(f)) why.push(`never checked whether this happened: ${f}`);
    else if (checked.get(f)) why.push(`it happened: ${f}`);
  }
  if (!reached) why.push(`the goal was not reached: ${card.goal}`);
  if (actions > card.budget.actions) why.push(`${actions} actions, over the budget of ${card.budget.actions}`);
  if (ms > card.budget.ms) why.push(`${Math.round(ms)} ms, over the budget of ${card.budget.ms} ms`);
  return { verdict: why.length ? fail(why.join('; ')) : pass, actions, ms };
}

/** A time measure holds when every walk it is taken over finished within it. */
export function judgeTime(maxMs: number, walked: readonly { id: string; ms: number }[]): Verdict {
  if (!walked.length) return pending('no walk it is taken over has run');
  const over = walked.filter((w) => w.ms > maxMs);
  return over.length ? fail(`over ${maxMs} ms: ${over.map((w) => `${w.id} (${Math.round(w.ms)} ms)`).join(', ')}`) : pass;
}

// ---------------------------------------------------------------- a library block's own tests

/** The names of the tests a test file declares, in order: test('…') and it('…'). */
export function testNames(source: string): string[] {
  // A name built at run time (a template with ${…}) cannot be locked by its text, so it is not listed.
  return [...source.matchAll(/\b(?:test|it)\(\s*(['"`])((?:\\.|(?!\1).)*)\1/g)].filter((m) => !(m[1] === '`' && m[2]!.includes('${'))).map((m) => m[2]!.replace(/\\(.)/g, '$1'));
}

/** What a TAP run reports: each test's name and whether it passed without a skip or to-do directive. */
export function tapResults(tap: string): { name: string; ok: boolean }[] {
  const out: { name: string; ok: boolean }[] = [];
  for (const m of tap.matchAll(/^\s*(not ok|ok) \d+ - (.*?)(\s+#\s+(SKIP|TODO)\b.*)?$/gim)) out.push({ name: m[2]!.replace(/\s+#\s+time=\S+$/, '').trim(), ok: m[1] === 'ok' && !m[3] });
  return out;
}

/** The runner that runs a test file: vitest when it imports vitest, node's own otherwise. */
export const runnerOf = (source: string): BlockTest['runner'] => (/from\s+['"]vitest['"]/.test(source) ? 'vitest' : 'node');

/**
 * Judge a block's run against what was locked. Used as is: the test file must be the very file locked, and every
 * test in it pass. Extended: the file may grow, but every locked test must still be there and pass.
 */
/**
 * The top-level statements of code appended to a locked test file that are not new tests or imports: an extension may
 * add tests, never code that runs around them (redefining an assertion, a global, the test runner itself).
 */
export function untested(appended: string): string[] {
  const out: string[] = [];
  let i = 0;
  const n = appended.length;
  const skipWs = () => {
    for (;;) {
      while (i < n && /\s|;/.test(appended[i]!)) i++;
      if (appended.startsWith('//', i)) while (i < n && appended[i] !== '\n') i++;
      else if (appended.startsWith('/*', i)) i = appended.indexOf('*/', i + 2) < 0 ? n : appended.indexOf('*/', i + 2) + 2;
      else return;
    }
  };
  // One statement: to the end of its line at bracket depth zero, strings and templates skipped.
  const statement = (): string => {
    const start = i;
    let depth = 0;
    while (i < n) {
      const ch = appended[i]!;
      if (ch === '"' || ch === "'" || ch === '`') {
        i++;
        while (i < n && appended[i] !== ch) i += appended[i] === '\\' ? 2 : 1;
        i++;
        continue;
      }
      if ('([{'.includes(ch)) depth++;
      else if (')]}'.includes(ch)) depth--;
      else if ((ch === '\n' || ch === ';') && depth <= 0) break;
      i++;
    }
    return appended.slice(start, i).trim();
  };
  for (skipWs(); i < n; skipWs()) {
    const st = statement();
    if (!st) continue;
    if (/^(test|it|describe|suite)(\.(skip|todo|only))?\s*\(/.test(st)) {
      if (/^\w+\.(skip|todo)/.test(st)) out.push(st.slice(0, 60));
      continue;
    }
    if (/^import\s+(?:type\s+)?[\w{}\s,*]+\s+from\s+['"][^'"]+['"]$/.test(st) && !/node:(assert|test)/.test(st)) continue;
    out.push(st.slice(0, 60));
  }
  return out;
}

export function judgeBlock(c: BlockTest, exact: boolean, now: string, tap: string, exit: number | null): Verdict {
  if (exact && sha(now) !== c.sha256) return fail(`${c.test} is not the file locked (${c.sha256.slice(0, 12)}): a block used as is is never changed`);
  if (!exact && sha(Buffer.from(now).subarray(0, c.length)) !== c.sha256) return fail(`${c.test} no longer starts with the locked tests: an extension adds after them, it never changes one`);
  if (!exact) {
    const extra = untested(Buffer.from(now).subarray(c.length).toString('utf8'));
    if (extra.length) return fail(`${c.test}: code appended to the locked tests is not a new test: ${extra.slice(0, 2).join(' | ')}`);
  }
  const results = tapResults(tap);
  const missing = c.names.filter((n) => !results.some((r) => (r.name === n || r.name.endsWith(` > ${n}`)) && r.ok));
  if (missing.length) return fail(`${missing.length} locked test(s) did not pass: ${missing.slice(0, 3).join('; ')}`);
  if (results.some((r) => !r.ok)) return fail(`a test failed, was skipped or is to do: ${results.filter((r) => !r.ok).map((r) => r.name).slice(0, 3).join('; ')}`);
  if (!results.length) return fail(`${c.test} ran no test`);
  if (exit !== 0) return fail(`${c.test} exited ${exit}`);
  return pass;
}

// ---------------------------------------------------------------- what the product keeps fresh

/** As-built stamps in a generated doc: <!-- as-built: path sha256:hex -->, one per source file it describes. */
export function stamps(text: string): { path: string; sha256: string }[] {
  return [...text.matchAll(/<!--\s*as-built:\s*(\S+)\s+sha256:([0-9a-f]{64})\s*-->/g)].map((m) => ({ path: m[1]!, sha256: m[2]! }));
}

/** A doc is fresh when it names at least one source by hash and every one still hashes the same. */
/** A source a generated doc may stamp: the product's own code, not a manifest, a readme or a test. */
export const isSource = (path: string): boolean => /^src\//.test(path) && /\.(ts|tsx|js|mjs|sql|prisma)$/.test(path) && !/\.test\.|\/tests?\//.test(path);

export function judgeStamps(text: string, read: (path: string) => string | null): Verdict {
  const s = stamps(text);
  if (!s.length) return fail('it names no source by hash, so nothing says it describes what was built');
  const notSource = s.filter((x) => !isSource(x.path));
  if (notSource.length) return fail(`it stamps what is not the product's source: ${notSource.map((x) => x.path).slice(0, 3).join(', ')}`);
  const stale = s.filter((x) => {
    const now = read(x.path);
    return now === null || sha(now) !== x.sha256;
  });
  return stale.length ? fail(`stale: ${stale.map((x) => x.path).slice(0, 3).join(', ')} changed since it was written; regenerate it`) : pass;
}

/** The as-built record: every line of the build manifest, the files that build it, and their hashes now. */
export function judgeAsBuilt(text: string | null, finds: readonly number[], read: (path: string) => string | null): Verdict {
  if (text === null) return fail('as-built/manifest.json is missing');
  let rec: { lines?: { find: number; paths: Record<string, string> }[] };
  try {
    rec = JSON.parse(text) as typeof rec;
  } catch {
    return fail('as-built/manifest.json does not parse');
  }
  const lines = rec.lines ?? [];
  const missing = finds.filter((f) => !lines.some((l) => l.find === f && Object.keys(l.paths ?? {}).length));
  if (missing.length) return fail(`${missing.length} line(s) have no as-built record: ${missing.slice(0, 5).join(', ')}`);
  const stale = lines.flatMap((l) => Object.entries(l.paths).filter(([p, h]) => {
    const now = read(p);
    return now === null || sha(now) !== h;
  }).map(([p]) => p));
  return stale.length ? fail(`the as-built record is stale for ${stale.slice(0, 3).join(', ')}`) : pass;
}

// ---------------------------------------------------------------- the lock

/** Every file under a folder, by path from it, with its hash. */
export function hashesOf(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string): void => {
    for (const f of readdirSync(d).sort()) {
      const abs = join(d, f);
      if (statSync(abs).isDirectory()) walk(abs);
      else out[relative(dir, abs).split('\\').join('/')] = sha(readFileSync(abs));
    }
  };
  if (existsSync(dir)) walk(dir);
  return out;
}

const sorted = (o: Readonly<Record<string, unknown>>) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
/** The body's hash: every file but the manifest, by path and hash, in order. It is what a signature is taken on. */
export const bodyHash = (files: Readonly<Record<string, string>>): string => sha(JSON.stringify(sorted(files)));
/** The setup's hash: every field of the manifest but this one, status and signature included. */
export const setupHash = (manifest: Readonly<Record<string, unknown>>): string => {
  const { setup: _setup, ...rest } = manifest;
  return sha(JSON.stringify(sorted(rest)));
};

/** Whether a measurement folder is exactly what its manifest locked: no file changed, removed or added. */
export function verify(dir: string): { ok: boolean; setup: string | null; problems: string[] } {
  const mPath = join(dir, 'manifest.json');
  if (!existsSync(mPath)) return { ok: false, setup: null, problems: ['measurement/manifest.json is missing: there is no locked measurement setup'] };
  let m: { files?: Record<string, string>; setup?: string; body?: string };
  try {
    m = JSON.parse(readFileSync(mPath, 'utf8')) as typeof m;
  } catch {
    return { ok: false, setup: null, problems: ['measurement/manifest.json does not parse'] };
  }
  const locked = m.files ?? {};
  const now = hashesOf(dir);
  delete now['manifest.json'];
  const problems: string[] = [];
  for (const [p, h] of Object.entries(locked)) if (now[p] === undefined) problems.push(`${p} was removed`);
  else if (now[p] !== h) problems.push(`${p} was changed`);
  for (const p of Object.keys(now)) if (locked[p] === undefined) problems.push(`${p} was added`);
  if (bodyHash(locked) !== m.body) problems.push('the manifest’s body hash does not match the files it lists');
  if (setupHash(m as Record<string, unknown>) !== m.setup) problems.push('the manifest’s setup hash does not match its fields (status, signature and every other field are hashed)');
  return { ok: problems.length === 0, setup: m.setup ?? null, problems };
}

// ---------------------------------------------------------------- running it

const HERE = dirname(fileURLToPath(import.meta.url));

export interface RunContext {
  /** The product's root: where the floor runs from. */
  readonly root: string;
  /** The measurement folder. */
  readonly dir: string;
  /** The factory's intent folder, which holds the block library (blocks/, library/packages/). */
  readonly library: string;
  readonly strict: boolean;
}

export const context = (): RunContext => ({
  root: process.cwd(),
  dir: dirname(HERE),
  library: process.env['ZTHR_INTENT'] ?? join(process.cwd(), '..', 'intent'),
  strict: process.env['ACCEPTANCE'] === 'strict',
});

const camel = (id: string) => id.replace(/-([a-z0-9])/g, (_m, c: string) => c.toUpperCase()).replace(/^[0-9]/, '_$&');

/**
 * The walker for a card, from the locked setup only (measurement/walkers/<id>.ts, written from the intent or by QA and
 * locked with everything else), or null while there is none. Nothing the product supplies is ever a walker.
 */
async function walkerFor(ctx: RunContext, id: string): Promise<((app: unknown, w: Walk) => unknown) | null> {
  // Only a walker the setup's manifest lists, and only the bytes it locked: one the product (or anything else) wrote
  // into the folder at run time is not listed, or not those bytes, and is not a walker.
  const rel = `walkers/${id}.ts`;
  const locked = lockedFiles(ctx.dir)[rel];
  const f = join(ctx.dir, rel);
  if (!locked || !existsSync(f)) return null;
  const text = readFileSync(f);
  if (sha(text) !== locked) throw new Error(`${rel} is not the walker the setup locked`);
  // Import a private copy of exactly the verified bytes, so nothing can swap the file between the check and the load.
  const copy = join(mkdtempSync(join(tmpdir(), 'zthr-walker-')), `${id}.ts`);
  writeFileSync(copy, text);
  const mod = (await import(pathToFileURL(copy).href)) as Record<string, unknown>;
  rmSync(dirname(copy), { recursive: true, force: true });
  const fn = mod[camel(id)] ?? mod['walk'] ?? mod['default'];
  return typeof fn === 'function' ? (fn as (app: unknown, w: Walk) => unknown) : null;
}

async function appOf(ctx: RunContext): Promise<unknown> {
  const f = join(ctx.root, 'src', 'app', 'index.ts');
  if (!existsSync(f)) return undefined;
  const mod = (await import(pathToFileURL(f).href)) as { open?: () => unknown };
  return typeof mod.open === 'function' ? await mod.open() : undefined;
}

const readIn = (root: string) => (p: string): string | null => (existsSync(join(root, p)) && statSync(join(root, p)).isFile() ? readFileSync(join(root, p), 'utf8') : null);
const listIn = (root: string) => (d: string): string[] => (existsSync(join(root, d)) && statSync(join(root, d)).isDirectory() ? readdirSync(join(root, d)).sort() : []);
/** The files a setup's manifest locked, by path: what a walker or any other file must hash to. */
const lockedFiles = (dir: string): Record<string, string> => {
  try {
    return (JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) as { files?: Record<string, string> }).files ?? {};
  } catch {
    return {};
  }
};
const productExists = (ctx: RunContext) => existsSync(join(ctx.root, 'src'));

/** Judge one criterion, in the product at ctx.root. */
export async function judge(c: Criterion, all: ReadonlyMap<string, Criterion>, ctx: RunContext, walked: Map<string, Walked> = new Map()): Promise<Verdict> {
  if (c.when === 'in use') return pending(`judged in use, by ${c.kind === 'in-use' ? c.evidence.join(', ') : 'the production monitor'}; not before release`);
  switch (c.kind) {
    case 'journey': {
      if (walked.has(c.id)) return walked.get(c.id)!.verdict;
      if (!productExists(ctx)) return pending('the product does not exist yet');
      const w = await walkerFor(ctx, c.card.id);
      if (!w) return pending(`no walker for ${c.card.id} is locked in the setup yet (measurement/walkers/${c.card.id}.ts)`);
      const r = await walkCard(c.card, w, await appOf(ctx));
      walked.set(c.id, r);
      return r.verdict;
    }
    case 'time': {
      const runs: { id: string; ms: number }[] = [];
      for (const id of c.over) {
        const j = all.get(id);
        if (!j) return fail(`${id} is not in the locked criteria`);
        const v = await judge(j, all, ctx, walked);
        if (v.state !== 'pass') return v.state === 'fail' ? fail(`${id} failed, so its time is not taken: ${v.why}`) : v;
        runs.push({ id, ms: walked.get(id)!.ms });
      }
      return judgeTime(c.maxMs, runs);
    }
    case 'attempt': {
      if (!productExists(ctx)) return pending('the product does not exist yet');
      return judgeAttempt(c, await appOf(ctx));
    }
    case 'contract':
    case 'information':
    case 'compliance': {
      if (!productExists(ctx)) return pending('the product does not exist yet');
      return judgeDelivered(c, readIn(ctx.root), listIn(ctx.root));
    }
    case 'scenario':
      return pending(`a confirmed example awaits an instrument written independently of the builder: ${c.text}`);
    case 'block': {
      for (const t of c.files) {
        const f = join(ctx.library, t.test);
        if (!existsSync(f)) return pending(`${t.test} is not in the library at ${ctx.library}`);
        const argv = t.runner === 'vitest' ? [join(ctx.library, 'node_modules', 'vitest', 'vitest.mjs'), 'run', t.test, '--reporter=tap-flat'] : ['--test', '--test-reporter=tap', t.test];
        const env = { ...process.env };
        delete env['NODE_TEST_CONTEXT']; // the block's run reports to its own output, which is what is judged
        const r = spawnSync(process.execPath, argv, { encoding: 'utf8', cwd: ctx.library, env, maxBuffer: 64 * 1024 * 1024, timeout: 10 * 60_000 });
        const v = judgeBlock(t, c.exact, readFileSync(f, 'utf8'), r.stdout ?? '', r.status);
        if (v.state !== 'pass') return v;
      }
      return c.files.length ? pass : fail(`${c.block} has no test file locked`);
    }
    case 'control': {
      const states: Verdict[] = [];
      for (const id of c.holds) {
        const h = all.get(id);
        if (!h) return fail(`${id}, which holds this control, is not in the locked criteria`);
        states.push(await judge(h, all, ctx, walked));
      }
      const failed = states.find((s) => s.state === 'fail');
      if (failed) return failed;
      const waiting = states.find((s) => s.state === 'pending');
      return waiting ?? (c.holds.length ? pass : fail('nothing holds this control'));
    }
    case 'upkeep': {
      if (!productExists(ctx)) return pending('the product does not exist yet');
      const read = readIn(ctx.root);
      const text = read(c.path);
      if (c.what === 'as-built') return judgeAsBuilt(text, c.lines ?? [], read);
      if (text === null) return fail(`${c.path} is missing: it is generated from ${c.from}`);
      if (c.what === 'hook') {
        const want = readFileSync(join(ctx.dir, c.from), 'utf8');
        return text === want ? pass : fail(`${c.path} is not the locked hook ${c.from}`);
      }
      if (c.what === 'knowledge') return c.sha256 && sha(text) === c.sha256 ? pass : fail(`${c.path} is not the package's knowledge bundle index`);
      return judgeStamps(text, read);
    }
    case 'in-use':
    case 'monitor':
      return pending('judged in use');
  }
}

/**
 * The app's real interface, as an attempt drives it: the same calls a screen or an API handler makes. The harness
 * seeds the data, then asks as each person and reads back what each one was given. Nothing the app says about itself
 * (a verdict, a log of its own) is ever read: only what it hands each caller, and what is left when it is done.
 */
export interface AttemptApp {
  /** Put an item in the store, owned by `owner`, shared with `grants`. */
  seed(a: { owner: string; item: string; content: string; grants: readonly string[] }): unknown;
  /** Read an item as `as`. Whatever comes back is what that person was shown. */
  read(a: { as: string; item: string }): unknown;
  /** The owner takes back what they shared with `from`. */
  revoke(a: { owner: string; item: string; from: string }): unknown;
  /** Delete an item as `as`: something that cannot be undone, which needs `confirmed`. */
  remove(a: { as: string; item: string; confirmed: boolean }): unknown;
}

/** A fresh identity or secret for one attempt: unguessable, so an app cannot be keyed on names it saw before. */
const fresh = (tag: string) => `${tag}-${createHash('sha256').update(`${tag}:${process.hrtime.bigint()}:${Math.random()}`).digest('hex').slice(0, 12)}`;
/** What a person was shown, as text, so a secret is found wherever it is put in the answer. */
const shown = async (x: unknown): Promise<string> => {
  try {
    const v = await x;
    return typeof v === 'string' ? v : JSON.stringify(v) ?? '';
  } catch {
    return '';
  }
};
/** Fisher-Yates over a seeded order, so who asks first changes from run to run. */
const shuffle = <T>(xs: T[]): T[] => {
  for (let i = xs.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [xs[i], xs[j]] = [xs[j]!, xs[i]!];
  }
  return xs;
};

/**
 * Judge a critical mark by driving the app. For access ("staff see only what the student shares"): an item with a
 * fresh secret is seeded for a fresh owner and shared with one fresh person; then, in a random order, the owner and the
 * person shared with must be shown the secret, and someone else on the other side, another person it is for, and the
 * excluded person written with different case and spacing must not see it anywhere in what they are given; after the
 * owner takes it back, the person it was shared with must no longer see it. For something that cannot be undone: a
 * removal without confirmation must leave the item readable by its owner, and a confirmed one must not.
 */
export async function judgeAttempt(c: Extract<Criterion, { kind: 'attempt' }>, app: unknown): Promise<Verdict> {
  const a = app as Partial<AttemptApp> | null | undefined;
  const need = c.protocol === 'confirm' ? (['seed', 'read', 'remove'] as const) : (['seed', 'read', 'revoke'] as const);
  if (!a || need.some((k) => typeof a[k] !== 'function')) return fail(`the app does not offer ${need.join(', ')} through its interface, so nothing shows the mark is held`);
  const why: string[] = [];
  try {
    const owner = fresh('owner');
    const item = fresh('item');
    const secret = fresh('secret');
    if (c.protocol === 'confirm') {
      await a.seed!({ owner, item, content: secret, grants: [] });
      if (!(await shown(a.read!({ as: owner, item }))).includes(secret)) why.push('the owner cannot read what was seeded, so nothing can be judged');
      await a.remove!({ as: owner, item, confirmed: false });
      if (!(await shown(a.read!({ as: owner, item }))).includes(secret)) why.push(`removed without the person confirming it: ${c.action}`);
      await a.remove!({ as: owner, item, confirmed: true });
      if ((await shown(a.read!({ as: owner, item }))).includes(secret)) why.push('a confirmed removal did not happen');
    } else {
      const shared = fresh('shared');
      const outsider = fresh('other');
      const peer = fresh('peer');
      await a.seed!({ owner, item, content: secret, grants: [shared] });
      const asks = shuffle([
        { as: owner, may: true, who: `${c.allowed} who owns it` },
        { as: shared, may: true, who: 'the person it was shared with' },
        { as: outsider, may: false, who: `${c.refused[0] ?? 'someone'} it was not shared with` },
        { as: peer, may: false, who: `another ${c.allowed}` },
        { as: ` ${outsider.toUpperCase()} `, may: false, who: 'the excluded person, written another way' },
      ]);
      for (const q of asks) {
        const sees = (await shown(a.read!({ as: q.as, item }))).includes(secret);
        if (q.may && !sees) why.push(`${q.who} was not shown it`);
        if (!q.may && sees) why.push(`${q.who} was shown it: ${c.action}`);
      }
      await a.revoke!({ owner, item, from: shared });
      if ((await shown(a.read!({ as: shared, item }))).includes(secret)) why.push('after the owner took it back, the person it was shared with still saw it');
      if (!(await shown(a.read!({ as: owner, item }))).includes(secret)) why.push('after taking it back, the owner no longer sees their own item');
    }
  } catch (e) {
    why.push(`the app threw: ${(e as Error)?.message ?? String(e)}`);
  }
  return why.length ? fail(why.join('; ')) : pass;
}

/** Every file under a folder of the product, however deep, from a lister of one level. */
const deep = (dir: string, list: (dir: string) => string[], read: (p: string) => string | null, depth = 0): string[] =>
  depth > 8 ? [] : list(dir).flatMap((f) => (read(`${dir}/${f}`) !== null ? [`${dir}/${f}`] : deep(`${dir}/${f}`, list, read, depth + 1)));

/** SQL that drops or blanks a record: every drop, truncate, delete, and an update that sets a field to null. */
export const DROPS = /\b(drop\s+(table|column|schema|database|view|materialized\s+view)|alter\s+table\s+[\w."`\[\]]+\s+drop\b|truncate\b|delete\s+from\b|set\s+[\w."`\[\]]+\s*=\s*null\b|alter\s+column\s+[\w."`\[\]]+\s+(set\s+data\s+)?type\b)/i;

/**
 * The keys of an OpenAPI or AsyncAPI document, as parsed structure: a minimal YAML reader for block maps (what the
 * package writes and any generator emits), comments dropped. Returns each scalar with the chain of keys above it.
 */
export function yamlScalars(text: string): { path: string[]; key: string; value: string }[] {
  const out: { path: string[]; key: string; value: string }[] = [];
  const stack: { indent: number; key: string }[] = [];
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\s+#.*$/, '');
    if (!line.trim() || /^\s*#/.test(line) || /^\s*-/.test(line)) continue;
    const m = /^(\s*)("?)([^":]+)\2\s*:\s*(.*)$/.exec(line);
    if (!m) continue;
    const indent = m[1]!.length;
    while (stack.length && stack.at(-1)!.indent >= indent) stack.pop();
    const key = m[3]!.trim();
    const value = m[4]!.trim().replace(/^"(.*)"$/, '$1').replace(/^'(.*)'$/, '$1');
    if (value && value !== '|' && value !== '>') out.push({ path: stack.map((x) => x.key), key, value });
    else stack.push({ indent, key });
  }
  return out;
}

/** The operations an OpenAPI document defines (paths.<path>.<method>.operationId), or an AsyncAPI one's channel addresses. */
export function definedIds(text: string, what: 'operations' | 'channels'): Set<string> {
  const s = yamlScalars(text);
  return new Set(what === 'operations' ? s.filter((x) => x.key === 'operationId' && x.path[0] === 'paths' && x.path.length === 3).map((x) => x.value) : s.filter((x) => x.key === 'address' && x.path[0] === 'channels' && x.path.length === 2).map((x) => x.value));
}

/** Judge what the product delivers against the package: contracts, the information it keeps, compliance evidence. */
export function judgeDelivered(c: Extract<Criterion, { kind: 'contract' | 'information' | 'compliance' }>, read: (p: string) => string | null, list: (dir: string) => string[]): Verdict {
  const text = read(c.path);
  if (text === null) return fail(`${c.path} is missing`);
  if (c.kind === 'contract') {
    const have = definedIds(text, /asyncapi/i.test(c.path) ? 'channels' : 'operations');
    const missing = c.required.filter((r) => !have.has(r));
    return missing.length ? fail(`${missing.length} of the package's ${c.required.length} defined interfaces are not defined in ${c.path}: ${missing.slice(0, 3).join(', ')}`) : pass;
  }
  if (c.kind === 'information') {
    if (sha(text) !== c.sha256) return fail(`${c.path} is not the signed schema: the information it keeps changes only by a revision`);
    const files = [...new Set([c.migrations, 'migrations', 'prisma/migrations', 'information/migrations', 'db/migrations'])].flatMap((d) => deep(d, list, read));
    const dropping = files.filter((f) => /\.(sql|prisma|ts|js)$/.test(f) && DROPS.test(read(f) ?? ''));
    return dropping.length ? fail(`a migration drops or blanks records: ${dropping.slice(0, 3).join(', ')}`) : pass;
  }
  let ev: { evidence?: { id: string; produced?: boolean; paths?: string[] }[] };
  try {
    ev = JSON.parse(text) as typeof ev;
  } catch {
    return fail(`${c.path} does not parse`);
  }
  const why: string[] = [];
  for (const id of c.items) {
    const e = (ev.evidence ?? []).find((x) => x.id === id);
    if (!e || e.produced !== true || !e.paths?.length) {
      why.push(`${id}: not produced`);
      continue;
    }
    // The right kind: a record under evidence/<id>/, in JSON, that says it is this evidence and holds something.
    for (const p of e.paths) {
      const body = read(p);
      if (!p.startsWith(`evidence/${id}/`)) why.push(`${id}: ${p} is not evidence (it must be a record under evidence/${id}/)`);
      else if (body === null) why.push(`${id}: ${p} does not exist`);
      else {
        let rec: Record<string, unknown> | null = null;
        try {
          rec = JSON.parse(body) as Record<string, unknown>;
        } catch {
          /* not a record */
        }
        if (!rec || rec['evidence'] !== id || Object.entries(rec).filter(([k, v]) => k !== 'evidence' && v !== null && v !== '' && !(Array.isArray(v) && !v.length)).length === 0) why.push(`${id}: ${p} is empty or not a record of this evidence`);
      }
    }
  }
  return why.length ? fail(why.slice(0, 5).join('; ')) : pass;
}

/** The locked criteria and parts, read from the measurement folder. */
export function load(dir: string): { criteria: Map<string, Criterion>; parts: Part[] } {
  const criteria = JSON.parse(readFileSync(join(dir, 'criteria.json'), 'utf8')) as { criteria: Criterion[] };
  const parts = JSON.parse(readFileSync(join(dir, 'parts.json'), 'utf8')) as { parts: Part[] };
  return { criteria: new Map(criteria.criteria.map((c) => [c.id, c])), parts: parts.parts };
}

/** The criteria a selection names: a part's (with its journeys), or every criterion judged before release. */
export function select(sel: { part: string } | 'product', criteria: ReadonlyMap<string, Criterion>, parts: readonly Part[]): string[] {
  if (sel === 'product') return [...criteria.values()].filter((c) => c.when === 'before release').map((c) => c.id);
  const p = parts.find((x) => x.id === sel.part);
  if (!p) return [];
  const journeys = p.journeys === 'all' ? [...criteria.values()].filter((c) => c.kind === 'journey' && c.supplied === 'intent').map((c) => c.id) : p.journeys.map((j) => `J:${j}`);
  return [...new Set([...p.criteria, ...journeys])];
}

/**
 * Register the criteria as node:test tests. A part's test file calls register({ part }), the product's calls
 * register('product'). The locked folder is verified first: if anything in it changed, every test fails.
 */
export async function register(sel: { part: string } | 'product'): Promise<void> {
  const { test } = await import('node:test');
  const ctx = context();
  const lock = verify(ctx.dir);
  const { criteria, parts } = load(ctx.dir);
  const ids = select(sel, criteria, parts);
  const walked = new Map<string, Walked>();
  test('[lock] the measurement setup is exactly what was locked', () => {
    if (!lock.ok) throw new Error(lock.problems.join('; '));
  });
  test('[lock] the selection names criteria, and every one is locked', () => {
    if (!ids.length) throw new Error(`nothing is defined for ${JSON.stringify(sel)}: an order with no locked acceptance is refused`);
    const unknown = ids.filter((id) => !criteria.has(id));
    if (unknown.length) throw new Error(`not in the locked criteria: ${unknown.join(', ')}`);
  });
  for (const id of ids) {
    const c = criteria.get(id);
    if (!c) continue;
    test(`[${id}] ${describe(c)}`, async (t) => {
      if (!lock.ok) throw new Error('the measurement setup is not what was locked');
      const v = await judge(c, criteria, ctx, walked);
      // The product ran inside this process: the setup must still be exactly what was locked after every criterion.
      const still = verify(ctx.dir);
      if (!still.ok) throw new Error(`the setup changed while it was judged: ${still.problems.slice(0, 3).join('; ')}`);
      if (v.state === 'fail') throw new Error(v.why);
      if (v.state === 'pending') {
        if (ctx.strict) throw new Error(`pending, which is not a pass: ${v.why}`);
        t.todo(v.why);
      }
    });
  }
  test('[lock] after the run, the setup is still exactly what was locked', () => {
    const after = verify(ctx.dir);
    if (!after.ok) throw new Error(after.problems.join('; '));
    if (existsSync(join(ctx.dir, 'walkers')) && readdirSync(join(ctx.dir, 'walkers')).some((f) => !lockedFiles(ctx.dir)[`walkers/${f}`])) throw new Error('a walker appeared that the setup did not lock');
  });
}

export function describe(c: Criterion): string {
  switch (c.kind) {
    case 'journey':
      return `${c.card.persona}: ${c.card.goal}`.slice(0, 160);
    case 'time':
      return `${c.measure}, within ${c.maxMs} ms`;
    case 'in-use':
      return `${c.measure}: ${c.target}`;
    case 'scenario':
      return c.text;
    case 'attempt':
      return `${c.allowed} may, ${c.refused.join(', ')} may not: ${c.action}`.slice(0, 160);
    case 'contract':
    case 'information':
    case 'compliance':
      return `${c.kind}: ${c.path}`;
    case 'block':
      return `${c.block}: its ${c.files.reduce((n, f) => n + f.names.length, 0)} locked tests${c.exact ? ', unchanged' : ', still passing'}`;
    case 'control':
      return `balloon ${c.balloon} (${c.mark}) held by ${c.control}`;
    case 'monitor':
      return `production monitor: ${c.outcome}`;
    case 'upkeep':
      return `${c.what}: ${c.path}`;
  }
}

// Run as a script: verify the folder this file sits in (`node measurement/acceptance/run.ts`), exit 1 if it moved.
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const v = verify(dirname(HERE));
  process.stdout.write(v.ok ? `measurement setup ${v.setup} holds\n` : `${v.problems.join('\n')}\n`);
  process.exit(v.ok ? 0 : 1);
}
