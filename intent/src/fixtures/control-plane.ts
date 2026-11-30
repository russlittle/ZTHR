/**
 * Measure and product, separated (ZTHR Pattern 18, §11.2, §3.3 property 4: locked against the candidate).
 *
 * The control plane is everything that decides whether work is accepted: grading rules, gates and their proofs,
 * thresholds, test expectations, mutation floors and ratchets, allow lists, the workflows that run them, and the
 * product intents they judge against. It is listed here from the code (the gates registry, the workflows folder, the
 * locked products, the authorship tiers), not typed in by whoever is changing it.
 *
 * Rules, on one change (a pull request: its base to its head):
 *   1. A change that touches the control plane and the product it measures together fails. Adding a new test beside
 *      new code is not a measure change; rewriting or removing an existing expectation is.
 *   2. Measurements (certificates, work orders, review records) may not travel with a change to the measures that
 *      laid them: they would be judged by the new measure, not the prior one.
 *   3. A change that weakens a measure fails, alone or not: a test or test file removed, an assertion removed or
 *      rewritten, a skip/only/todo added, a gate removed or its proof floor lowered, a check made non-blocking
 *      (continue-on-error, `|| true`, an `exit 1` taken out), a mutation score lowered, a locked intent loosened.
 *   4. A change to the control plane is evaluated under the prior policy and challenged with known defects: the
 *      base's gates and their planted-defect proofs are run against the head's code (see tools/measure-separation.ts).
 * No person is the gatekeeper of any of it: each rule is a computation over the change.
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
export const isTest = (path: string) => /\.test\.(ts|mts|mjs|js)$/.test(path) || /(^|\/)test\//.test(path);

export function classify(path: string, cp: ControlPlane): Kind {
  if (under(path, cp.control)) return 'control';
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
  /** Whether the control plane moved: then the prior policy must also be run against the head. */
  readonly controlTouched: boolean;
}

/** Test titles a file declares: test('…'), it('…'), describe('…'). */
export function titles(text: string): string[] {
  return [...text.matchAll(/\b(?:test|it|describe)(?:\.\w+)?\(\s*(['"`])((?:\\.|(?!\1).)*)\1/g)].map((m) => m[2]!);
}

/** A removed line that changes what a test does: not blank, not a comment, not an import. */
const substantive = (l: string) => {
  const t = l.trim();
  return t !== '' && !/^(\/\/|\/\*|\*)/.test(t) && !/^import\b/.test(t) && !/^\}?\s*from\s*['"]/.test(t);
};

const ASSERTION = /\bassert\b|\bexpect\(|\.(?:equal|deepEqual|strictEqual|match|ok|throws|rejects)\(/;
/** A test call that is skipped, focused or left to do, or a mutation-disable comment: at the start of a statement. */
const SKIPPED = /^\s*(?:test|it|describe)\.(?:skip|only|todo)\(|^\s*(?:test|it|describe)\(.*\{\s*(?:skip|only|todo)\s*:(?!\s*false\b)|\/[/*]\s*Stryker disable\b/;

interface GateFacts {
  readonly id: string;
  readonly min: number;
  readonly check: boolean;
}

/** The gates a registry declares, read from its text (ids, proof floors, whether each has a tree check). */
export function gatesIn(text: string): GateFacts[] {
  return [...text.matchAll(/\{\s*id:\s*'([^']+)'([^\n]*?)min:\s*(\d+)/g)].map((m) => ({ id: m[1]!, min: Number(m[3]), check: /\bcheck:\s*\[/.test(m[2]!) }));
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

/** The judgement on one change, from its file changes alone. */
export function judge(changes: readonly FileChange[], cp: ControlPlane): Judgement {
  const kinds: Record<Kind, string[]> = { control: [], measurement: [], test: [], generated: [], product: [] };
  const problems: string[] = [];
  const testRewrites: string[] = [];
  for (const c of changes) {
    let k = classify(c.path, cp);
    // package.json is product (its dependencies) unless what it runs changed: its scripts define the checks.
    if (k === 'product' && /(^|\/)package\.json$/.test(c.path) && scriptsOf(c.before) !== scriptsOf(c.after)) k = 'control';
    kinds[k].push(c.path);
    if ((k === 'test' || (k === 'control' && isTest(c.path))) && (c.status === 'D' || c.removed.some(substantive))) testRewrites.push(c.path);
  }
  const controlTouched = kinds.control.length > 0 || testRewrites.length > 0;

  // 1. Measure and product together.
  if (kinds.product.length && controlTouched) {
    const measures = [...new Set([...kinds.control, ...testRewrites])];
    problems.push(`measure and product changed together: ${list(measures)} with ${list(kinds.product)}. A measure change travels alone, judged under the prior policy`);
  }
  // 2. Measurements laid by a measure that moved with them.
  if (kinds.measurement.length && kinds.control.length) problems.push(`measurements changed with the measures that lay them: ${list(kinds.measurement)} with ${list(kinds.control)}`);

  // 3. Weakening, anywhere.
  const headTitles = new Set(changes.flatMap((c) => (c.after ? titles(c.after) : [])));
  for (const c of changes) {
    const testFile = isTest(c.path);
    if (testFile && c.status === 'D') problems.push(`weakens a measure: ${c.path} deleted`);
    if (testFile && c.before) {
      const gone = titles(c.before).filter((t) => !headTitles.has(t));
      if (gone.length) problems.push(`weakens a measure: ${c.path} loses test(s) ${gone.slice(0, 3).map((t) => `“${t}”`).join(', ')}${gone.length > 3 ? ', …' : ''}`);
      const rewritten = c.removed.filter((l) => ASSERTION.test(l));
      if (rewritten.length) problems.push(`weakens a measure: ${c.path} removes or rewrites ${rewritten.length} assertion line(s), e.g. ${JSON.stringify(rewritten[0]!.trim().slice(0, 120))}`);
    }
    if (testFile && c.added.some((l) => SKIPPED.test(l))) problems.push(`weakens a measure: ${c.path} adds a skip, only, todo or mutation-disable`);
    if (c.path.startsWith('.github/workflows/')) {
      if (c.added.some((l) => /continue-on-error:\s*true/.test(l))) problems.push(`weakens a measure: ${c.path} makes a step non-blocking (continue-on-error: true)`);
      if (c.added.some((l) => /\|\|\s*true\b/.test(l))) problems.push(`weakens a measure: ${c.path} swallows a failure (|| true)`);
      const exits = (xs: readonly string[]) => xs.filter((l) => /\bexit [1-9]/.test(l)).length;
      if (exits(c.removed) > exits(c.added)) problems.push(`weakens a measure: ${c.path} takes out a failing exit`);
    }
    if (c.path === 'intent/tools/gates.ts' && c.before) {
      const after = gatesIn(c.after ?? '');
      for (const g of gatesIn(c.before)) {
        const h = after.find((x) => x.id === g.id);
        if (!h) problems.push(`weakens a measure: gate ${g.id} removed from the registry`);
        else {
          if (h.min < g.min) problems.push(`weakens a measure: gate ${g.id}'s proof floor lowered from ${g.min} to ${h.min}`);
          if (g.check && !h.check) problems.push(`weakens a measure: gate ${g.id} no longer checks the tree`);
        }
      }
    }
    if (/^intent\/eval\/mutation\/[^/]+\.json$/.test(c.path)) {
      const [b, a] = [score(c.before), score(c.after)];
      if (b !== null && (c.status === 'D' || (a !== null && a < b))) problems.push(`weakens a measure: ${c.path} mutation score ${b} -> ${c.status === 'D' ? 'deleted' : a}`);
    }
    if (classify(c.path, cp) === 'control' && /\.md$/.test(c.path) && /\/(intent\.md|ws\/sources\/)/.test(c.path) && c.removed.some((l) => l.trim())) problems.push(`weakens a measure: the locked intent ${c.path} loses or rewords ${c.removed.filter((l) => l.trim()).length} line(s)`);
  }
  return { state: problems.length ? 'fail' : 'pass', problems, kinds, controlTouched };
}

const list = (xs: readonly string[]) => (xs.length > 4 ? `${xs.slice(0, 4).join(', ')} and ${xs.length - 4} more` : xs.join(', '));
