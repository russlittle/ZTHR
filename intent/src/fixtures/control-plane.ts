/**
 * Measure and product, separated (ZTHR Pattern 18, §11.2, §3.3 property 4: locked against the candidate).
 *
 * The control plane is everything that decides whether work is accepted: grading rules, gates and their proofs,
 * thresholds, test expectations, mutation floors and ratchets, allow lists, the workflows that run them, and the
 * product intents they judge against. It is listed here from the code (the gates registry, the workflows folder, the
 * locked products, the authorship tiers), not typed in by whoever is changing it.
 *
 * Rules, on one change (a pull request: its base to its head):
 *   1. A change that touches an instrument of the control plane (a gate, a workflow, a grading rule, a tool, a locked
 *      intent) and the product it measures together fails. A test that changed beside product code is allowed
 *      only if it holds as strong as before (rule 3); a test whose datum moved needs a signed intent revision.
 *   2. Measurements (certificates, work orders, review records) may not travel with a change to the measures that
 *      laid them: they would be judged by the new measure, not the prior one.
 *   2a. Run configuration is control plane wherever it sits (tsconfig, .npmrc, .yarnrc, .nvmrc): any loosening of the
 *      type checker, a comment that switches it off, any .npmrc change, or a test script's flags changed, fails.
 *   2b. The judge's own workflows (JUDGE_WORKFLOWS) change only with the holder's signed authorization for exactly
 *      the new file: a change never chooses its judge or its reviewer.
 *   3. A change that weakens a measure fails, alone or not. Whether it does is found by running it, on the governed
 *      path (src/fixtures/strength.ts, src/fixtures/actions-sim.ts): a changed test is run old and new and both are
 *      challenged with planted defects; a changed workflow has each of its old commands fail in turn; any other
 *      instrument is replayed against the base's own tests; the base's gates and planted-defect proofs run on the
 *      head; a gate removed, unchecked or with a lower proof floor, or a mutation score lowered, fails outright.
 * Harmless and strengthening changes pass on their own. No person is the gatekeeper of any of it.
 *
 * ```mermaid
 * flowchart TB
 *   D[diff base..head] --> K{classify each path}
 *   K -->|control| C[control plane]
 *   K -->|measurement| M[certificates, orders, records]
 *   K -->|test, additive| T[new tests]
 *   K -->|product| P[product]
 *   C & P --> X1[fail: measure and product together]
 *   C & M --> X2[fail: measurements laid by a moved measure]
 *   C --> W{weakens a measure?}
 *   W -->|yes| X3[fail]
 *   W -->|no| PP[base gates and proofs run on head]
 *   PP -->|a planted defect gets through| X4[fail]
 *   PP -->|all refused| OK[pass]
 * ```
 */
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { TIERS } from '../agents/duties.ts';
import { GATES } from '../../tools/gates.ts';
import { LOG, products } from './intent-lock.ts';
import { gatesDeclared } from './strength.ts';

export type Kind = 'control' | 'measurement' | 'test' | 'generated' | 'product';

export interface ControlPlane {
  /** Prefixes (ending '/') and exact paths, from the repository root. */
  readonly control: readonly string[];
  readonly measurement: readonly string[];
  readonly generated: readonly string[];
  /** Why each control entry is there: the code it was read from. */
  readonly from: Readonly<Record<string, string>>;
}

/** Instruments of the intent factory whose source is a measure (grading rules, admission, fixtures). */
const INSTRUMENTS: readonly [string, string][] = [
  ['intent/src/review.ts', 'grading rules and their letter thresholds'],
  ['intent/src/agents/', 'admission, roles and the agents’ ledger (Pattern 20)'],
  ['intent/src/governance/', 'person-signed, live rules, stop the line'],
  ['intent/src/fixtures/', 'these fixtures'],
  ['intent/tools/gates.ts', 'the proven-gates registry (Pattern 8)'],
  ['intent/tools/judge.ts', 'the judge that runs every fixture from the base'],
  ['intent/tools/genesis.ts', 'genesis: the holder’s one-time install of the judge’s roots of trust'],
  ['intent/tsconfig.json', 'type strictness'],
  ['tools/', 'the factory’s tools: mutation gauges and ratchet, crew acceptance, supply chain, walks'],
  ['control/', 'the control folder'],
  ['.github/', 'workflows and their required checks'],
];

const MEASUREMENTS = ['intent/eval/', 'intent/factory/queue/', 'intent/factory/reviews/', 'intent/factory/results.jsonl', 'intent/factory/reports/'];
const GENERATED = ['intent/docs/', 'docs/', 'intent/papers/', 'intent/blocks/README.md'];

const scriptOf = (argv: readonly string[]) => argv.filter((a) => /\.(ts|mjs|js)$/.test(a)).map((a) => `intent/${a}`);

/** The control plane of a checkout, read from its code. `generated` adds the docs generator's outputs. */
export function controlPlane(repo: string, generated: readonly string[] = []): ControlPlane {
  const from: Record<string, string> = {};
  const add = (p: string, why: string) => {
    if (!(p in from)) from[p] = why;
  };
  for (const [p, why] of INSTRUMENTS) add(p, why);
  for (const g of GATES) {
    add(`intent/${g.proof.file}`, `the planted-defect proof of gate ${g.id}`);
    for (const s of scriptOf(g.check ?? [])) add(s, `the check of gate ${g.id}`);
  }
  for (const t of TIERS) if (t.tier === 'locked' || t.tier === 'person' || t.tier === 'proven') for (const p of t.paths) add(p, `authorship tier ${t.tier}`);
  for (const p of products(repo)) for (const x of p.paths) add(x, `the locked intent of ${p.dir}`);
  add(LOG, 'the locked-intent record');
  try {
    for (const f of readdirSync(join(repo, '.github', 'workflows'))) add(`.github/workflows/${f}`, 'a workflow');
  } catch {
    /* no workflows folder */
  }
  return { control: Object.keys(from), measurement: MEASUREMENTS, generated: [...GENERATED, ...generated], from };
}

const under = (path: string, list: readonly string[]) => list.some((p) => (p.endsWith('/') ? path.startsWith(p) : path === p));
export const isTest = (path: string) => /\.test\.(ts|mts|mjs|js)$/.test(path) || /(^|\/)(test|tests|__tests__)\//.test(path);

/**
 * Files that decide how every check runs, wherever they sit: the type checker's settings, the package manager's
 * settings (an .npmrc can make every script a no-op), the Node version. Control plane by name, default-deny.
 */
export const isRunConfig = (path: string) => /(^|\/)(tsconfig[^/]*\.json|jsconfig[^/]*\.json|\.npmrc|\.yarnrc(\.yml)?|\.pnpmfile\.c?js|\.nvmrc|\.node-version|\.node-options)$/.test(path);

/** The judge's own workflows: what runs the judge, and the review that signs. A change may not choose its judge or its reviewer. */
export const JUDGE_WORKFLOWS = ['.github/workflows/intent-ci.yml', '.github/workflows/intent-pinned.yml', '.github/workflows/review.yml'] as const;

export function classify(path: string, cp: ControlPlane): Kind {
  if (under(path, cp.control) || isRunConfig(path)) return 'control';
  if (under(path, cp.measurement)) return 'measurement';
  if (under(path, cp.generated)) return 'generated';
  if (isTest(path)) return 'test';
  return 'product';
}

export interface FileChange {
  readonly path: string;
  readonly status: 'A' | 'M' | 'D';
  /** Lines added and removed, without the leading + or -. */
  readonly added: readonly string[];
  readonly removed: readonly string[];
  /** The file before and after, for the files whose content a rule reads (tests, gates, certificates, package.json). */
  readonly before?: string | null;
  readonly after?: string | null;
}

export interface Judgement {
  readonly state: 'pass' | 'fail';
  readonly problems: readonly string[];
  readonly kinds: Readonly<Record<Kind, readonly string[]>>;
  /** Tests that existed and changed: each is run old and new (strength.ts). */
  readonly tests: readonly string[];
  /** Test support that changed (helpers, fixture data, anything only tests use): the tests that use it are rerun. */
  readonly support: readonly string[];
  /** Workflows that existed and changed: each is challenged with its old commands failing. */
  readonly workflows: readonly string[];
  /** Other instruments that existed and changed: replayed against the base's tests that reach them. */
  readonly instruments: readonly string[];
  /** Whether the control plane moved at all: the base's gates are then run on the head. */
  readonly controlTouched: boolean;
}

const score = (text: string | null | undefined): number | null => {
  if (!text) return null;
  try {
    const j = JSON.parse(text) as { score?: unknown };
    return typeof j.score === 'number' ? j.score : null;
  } catch {
    return null;
  }
};

const scriptsOf = (text: string | null | undefined) => {
  try {
    return JSON.stringify((JSON.parse(text ?? '{}') as { scripts?: unknown }).scripts ?? {});
  } catch {
    return '';
  }
};

/** What can be decided from the change alone, and what must be run. */
export function judge(changes: readonly FileChange[], cp: ControlPlane, helpers: ReadonlySet<string> = new Set()): Judgement {
  const kinds: Record<Kind, string[]> = { control: [], measurement: [], test: [], generated: [], product: [] };
  const problems: string[] = [];
  const tests: string[] = [];
  const support: string[] = [];
  const workflows: string[] = [];
  const instruments: string[] = [];
  for (const c of changes) {
    let k = helpers.has(c.path) ? 'test' : classify(c.path, cp);
    // package.json is product (its dependencies) unless what it runs changed: its scripts define the checks.
    if (k === 'product' && /(^|\/)package\.json$/.test(c.path) && scriptsOf(c.before) !== scriptsOf(c.after)) k = 'control';
    kinds[k].push(c.path);
    if (isTest(c.path) && /\.test\.(ts|mts|mjs|js)$/.test(c.path)) {
      if (c.status === 'D') problems.push(`weakens a measure: ${c.path} deleted`);
      else if (c.status === 'M') tests.push(c.path);
    } else if (k === 'test' || (k === 'control' && isTest(c.path))) {
      if (c.status !== 'A') support.push(c.path);
    } else if (k === 'control' && c.status === 'M' && c.path.startsWith('.github/workflows/')) workflows.push(c.path);
    else if (k === 'control' && c.status !== 'A') instruments.push(c.path);
  }

  // 1. An instrument and the product together (tests are decided when they are run).
  const moved = [...kinds.control.filter((p) => !(isTest(p) && /\.test\./.test(p))), ...support.filter((p) => !kinds.control.includes(p))];
  if (kinds.product.length && moved.length) problems.push(`measure and product changed together: ${list(moved)} with ${list(kinds.product)}. A measure change travels alone, judged under the prior policy`);
  // 2. Measurements laid by a measure that moved with them. A review record is not laid by the change's measures: it
  // counts only signed by a reviewer key the base lists (tools/judge.ts), so it may travel with any change.
  const laid = kinds.measurement.filter((p) => !p.startsWith('intent/factory/reviews/'));
  if (laid.length && moved.length) problems.push(`measurements changed with the measures that lay them: ${list(laid)} with ${list(moved)}`);
  // 3. What can be read without running: the gates registry and the certificates.
  for (const c of changes) {
    if (c.path === 'intent/tools/gates.ts' && c.before) {
      const after = gatesDeclared(c.after ?? '');
      for (const g of gatesDeclared(c.before)) {
        const h = after.find((x) => x.id === g.id);
        if (!h) problems.push(`weakens a measure: gate ${g.id} removed from the registry`);
        else {
          if (h.min < g.min) problems.push(`weakens a measure: gate ${g.id}'s proof floor lowered from ${g.min} to ${h.min}`);
          if (g.check && !h.check) problems.push(`weakens a measure: gate ${g.id} no longer checks the tree`);
          if (h.file !== g.file || h.pattern !== g.pattern) problems.push(`weakens a measure: gate ${g.id}'s proof moved from ${g.file} /${g.pattern}/ to ${h.file} /${h.pattern}/`);
        }
      }
    }
    if (/^intent\/eval\/mutation\/[^/]+\.json$/.test(c.path)) {
      const [b, a] = [score(c.before), score(c.after)];
      if (b !== null && (c.status === 'D' || (a !== null && a < b))) problems.push(`weakens a measure: ${c.path} mutation score ${b} -> ${c.status === 'D' ? 'deleted' : a}`);
    }
  }
  return { state: problems.length ? 'fail' : 'pass', problems, kinds, tests, support, workflows, instruments, controlTouched: kinds.control.length > 0 || support.length > 0 };
}

const list = (xs: readonly string[]) => (xs.length > 4 ? `${xs.slice(0, 4).join(', ')} and ${xs.length - 4} more` : xs.join(', '));
