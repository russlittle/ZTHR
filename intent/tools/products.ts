/**
 * Products from the floor: every product directory at the top of the repository (a package.json beside a src/ folder,
 * other than the factory itself) must carry the floor's record of how it was made. That is its orders, a record from
 * the floor runner for each, an accepted order whose allowed files cover every file under src/, no import from
 * another product (shared code is a block), and a CI workflow that runs its tests.
 *
 *   node tools/products.ts         every product; exits 1 if any did not come off the floor
 *
 * The runner's seal is checked where its key is; here the records are read for what they claim, and the product's
 * CI re-runs every order's acceptance (intent floor check --committed), so acceptance is recomputed, never trusted.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, posix, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mayChange, type Order } from '../src/floor.ts';

export interface ProductFacts {
  readonly name: string;
  /** Every product directory at the top, by name. */
  readonly products: readonly string[];
  readonly orders: readonly Order[] | null;
  /** The runner's latest verdict per order, from its log. */
  readonly verdicts: ReadonlyMap<string, boolean>;
  /** Files under src/, relative to the product. */
  readonly src: readonly string[];
  /** Each src file's import specifiers. */
  readonly imports: ReadonlyMap<string, readonly string[]>;
  /** Whether a workflow runs this product's tests. */
  readonly ci: boolean;
}

/** What is wrong with how a product was made; empty when it came off the floor. */
export function judge(f: ProductFacts): string[] {
  const why: string[] = [];
  if (!f.orders || f.orders.length === 0) why.push(`${f.name}: no floor record (no orders under ${f.name}/orders)`);
  const orders = f.orders ?? [];
  for (const o of orders) if (!f.verdicts.has(o.id)) why.push(`${f.name}: order ${o.id} has no record from the floor runner`);
  const accepted = orders.filter((o) => f.verdicts.get(o.id) === true);
  for (const s of f.src) {
    const by = orders.filter((o) => mayChange(s, o.mayEdit));
    if (!by.length) why.push(`${f.name}: ${s} was produced by no order`);
    else if (!by.some((o) => accepted.includes(o))) why.push(`${f.name}: ${s} was produced by no accepted order (${by.map((o) => o.id).join(', ')} not accepted)`);
  }
  for (const [file, specs] of f.imports)
    for (const spec of specs) {
      const target = posix.normalize(posix.join(posix.dirname(`${f.name}/${file}`), spec));
      const other = f.products.find((p) => p !== f.name && target.startsWith(`${p}/`));
      if (other) why.push(`${f.name}: ${file} imports ${spec} from the product ${other}; shared code must be a block`);
    }
  if (!f.ci) why.push(`${f.name}: no CI workflow runs its tests`);
  return why;
}

const ROOT = fileURLToPath(new URL('../..', import.meta.url));

const filesUnder = (dir: string): string[] => {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  const walk = (d: string) => {
    for (const n of readdirSync(d)) {
      const p = join(d, n);
      if (statSync(p).isDirectory()) walk(p);
      else out.push(p);
    }
  };
  walk(dir);
  return out;
};

/** The facts for every product in a repository. */
export function facts(root: string = ROOT): ProductFacts[] {
  const products = readdirSync(root).filter((d) => d !== 'intent' && d !== 'node_modules' && !d.startsWith('.') && existsSync(join(root, d, 'package.json')) && existsSync(join(root, d, 'src')));
  const workflows = filesUnder(join(root, '.github', 'workflows')).map((p) => readFileSync(p, 'utf8'));
  return products.map((name) => {
    const dir = join(root, name);
    const od = join(dir, 'orders');
    const orders = existsSync(od) ? readdirSync(od).filter((f) => f.endsWith('.json') && f !== 'index.json').sort().map((f) => JSON.parse(readFileSync(join(od, f), 'utf8')) as Order) : null;
    const log = join(root, 'intent', 'factory', 'floor', `${name}.log.jsonl`);
    const verdicts = new Map<string, boolean>();
    if (existsSync(log))
      for (const l of readFileSync(log, 'utf8').split('\n').filter(Boolean)) {
        const r = JSON.parse(l) as { order: string; product: string; accepted: boolean; refused: string[] };
        if (r.product === name) verdicts.set(r.order, r.accepted === true && Array.isArray(r.refused) && r.refused.length === 0);
      }
    const src = filesUnder(join(dir, 'src')).map((p) => relative(dir, p).split('\\').join('/'));
    const imports = new Map(src.filter((s) => /\.[cm]?[jt]s$/.test(s)).map((s) => [s, [...readFileSync(join(dir, s), 'utf8').matchAll(/(?:^|\n)\s*(?:import|export)[^'"]*?from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]!).filter((x) => x.startsWith('.'))] as const));
    const ci = workflows.some((w) => new RegExp(`working-directory:\\s*${name}\\s*\\n\\s*run:[^\\n]*node --test`).test(w));
    return { name, products, orders, verdicts, src, imports, ci };
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const why = facts().flatMap(judge);
  console.log(why.length ? why.join('\n') : 'every product came off the floor');
  process.exitCode = why.length ? 1 : 0;
}
