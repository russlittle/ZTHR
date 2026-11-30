/**
 * Measure and product, separated: the check on one change (src/fixtures/control-plane.ts says what it enforces).
 *
 *   node tools/measure-separation.ts [--base rev] [--head rev] [--no-prior]
 *
 * The base is --base, else ZTHR_CHANGE_BASE (the Intent workflow sets the pull request's base, or the commit a push
 * started from), else origin/$GITHUB_BASE_REF. With none, or a base it cannot read, the change is NOT RUN, which
 * fails: a separation nobody could judge has not been shown.
 *
 * When the change touches the control plane, the prior policy is run too: the head is checked out beside this one,
 * the base's gates registry and every proof file it names are put back as they were at the base, and the base's
 * gates run there. A change that lets one of the base's planted defects through has weakened a measure, however
 * it reads.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { controlPlane, gatesIn, isTest, judge, type ControlPlane, type FileChange, type Judgement } from '../src/fixtures/control-plane.ts';
import { git, isShallow, revParse, showAt } from '../src/fixtures/git.ts';

const needsText = (p: string) => isTest(p) || p === 'intent/tools/gates.ts' || /^intent\/eval\/mutation\/[^/]+\.json$/.test(p) || /(^|\/)package\.json$/.test(p);

/** The change from base to head, file by file, with the text the rules read. One diff, parsed per file. */
export function gather(repo: string, base: string, head: string): FileChange[] | null {
  const ns = git(repo, ['diff', '--name-status', '--no-renames', '-z', base, head]);
  const patch = git(repo, ['diff', '--no-renames', '--no-ext-diff', '-U0', '--src-prefix=a/', '--dst-prefix=b/', base, head]);
  if (ns === null || patch === null) return null;
  const lines = new Map<string, { added: string[]; removed: string[] }>();
  let cur: { added: string[]; removed: string[] } | undefined;
  for (const l of patch.split('\n')) {
    const m = /^diff --git a\/(.*) b\/(.*)$/.exec(l);
    if (m) {
      cur = { added: [], removed: [] };
      lines.set(m[2]!, cur);
      lines.set(m[1]!, cur);
      continue;
    }
    if (!cur || l.startsWith('+++ ') || l.startsWith('--- ')) continue;
    if (l.startsWith('+')) cur.added.push(l.slice(1));
    else if (l.startsWith('-')) cur.removed.push(l.slice(1));
  }
  const parts = ns.split('\0').filter(Boolean);
  const out: FileChange[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const status = parts[i]![0] as 'A' | 'M' | 'D';
    const path = parts[i + 1]!;
    const d = lines.get(path) ?? { added: [], removed: [] };
    out.push({
      path,
      status: status === 'A' || status === 'D' ? status : 'M',
      added: d.added,
      removed: d.removed,
      ...(needsText(path) ? { before: status === 'A' ? null : showAt(repo, base, path), after: status === 'D' ? null : showAt(repo, head, path) } : {}),
    });
  }
  return out;
}

export interface Outcome {
  readonly state: 'pass' | 'fail' | 'not run';
  readonly problems: readonly string[];
  readonly judgement?: Judgement;
}

/** The base's gates and proofs, run against the head's code, in a separate checkout. */
export function priorPolicy(repo: string, base: string, head: string, nodeModules: string | null): string[] {
  const reg = showAt(repo, base, 'intent/tools/gates.ts');
  if (reg === null) return [];
  const dir = mkdtempSync(join(tmpdir(), 'zthr-prior-'));
  const wt = join(dir, 'head');
  if (git(repo, ['worktree', 'add', '-q', '--detach', wt, head]) === null) return ['NOT RUN: the head could not be checked out to run the prior policy on it'];
  try {
    if (nodeModules && existsSync(nodeModules) && !existsSync(join(wt, 'intent', 'node_modules'))) symlinkSync(nodeModules, join(wt, 'intent', 'node_modules'));
    writeFileSync(join(wt, 'intent', 'tools', 'gates.ts'), reg);
    const files = [...reg.matchAll(/file:\s*'([^']+)'/g)].map((m) => m[1]!);
    for (const f of files) {
      const t = showAt(repo, base, `intent/${f}`);
      if (t === null) continue;
      mkdirSync(dirname(join(wt, 'intent', f)), { recursive: true });
      writeFileSync(join(wt, 'intent', f), t);
    }
    const r = spawnSync(process.execPath, ['tools/gates.ts'], { cwd: join(wt, 'intent'), encoding: 'utf8', timeout: 30 * 60_000, env: { ...process.env, ZTHR_PRIOR_POLICY: '1', ZTHR_CHANGE_BASE: base } });
    if (r.status === 0) return [];
    const failed = `${r.stdout}\n${r.stderr}`.split('\n').filter((l) => l.startsWith('FAILED'));
    return [`under the prior policy (the base's ${gatesIn(reg).length} gates and their planted defects, run on the head) a gate fails: ${failed.join(' / ') || `exit ${r.status}`}`];
  } finally {
    git(repo, ['worktree', 'remove', '--force', wt]);
    rmSync(dir, { recursive: true, force: true });
  }
}

export function run(repo: string, base: string | null, head = 'HEAD', o: { prior?: boolean; cp?: ControlPlane; nodeModules?: string | null } = {}): Outcome {
  if (!base) return { state: 'not run', problems: ['NOT RUN: no base to judge the change from (set ZTHR_CHANGE_BASE, or pass --base)'] };
  if (isShallow(repo)) return { state: 'not run', problems: ['NOT RUN: the clone is shallow, so the change cannot be read whole'] };
  const b = revParse(repo, base);
  const h = revParse(repo, head);
  if (!b || !h) return { state: 'not run', problems: [`NOT RUN: cannot read ${!b ? `the base ${base}` : `the head ${head}`}`] };
  const mb = git(repo, ['merge-base', b, h])?.trim();
  if (!mb) return { state: 'not run', problems: [`NOT RUN: ${base} and ${head} share no history`] };
  const changes = gather(repo, mb, h);
  if (!changes) return { state: 'not run', problems: ['NOT RUN: git could not diff the change'] };
  const j = judge(changes, o.cp ?? controlPlane(repo));
  const problems = [...j.problems];
  if (j.controlTouched && o.prior !== false && !process.env['ZTHR_PRIOR_POLICY']) problems.push(...priorPolicy(repo, mb, h, o.nodeModules ?? null));
  return { state: problems.some((p) => p.startsWith('NOT RUN')) ? 'not run' : problems.length ? 'fail' : 'pass', problems, judgement: j };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2);
  const flag = (n: string) => (argv.includes(`--${n}`) ? argv[argv.indexOf(`--${n}`) + 1] : undefined);
  const here = fileURLToPath(new URL('..', import.meta.url));
  const repo = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: here, encoding: 'utf8' }).stdout.trim();
  const ghBase = process.env['GITHUB_BASE_REF'] ? `origin/${process.env['GITHUB_BASE_REF']}` : undefined;
  const base = flag('base') ?? (process.env['ZTHR_CHANGE_BASE'] && !/^0+$/.test(process.env['ZTHR_CHANGE_BASE']) ? process.env['ZTHR_CHANGE_BASE'] : undefined) ?? ghBase ?? null;
  const o = run(repo, base, flag('head') ?? 'HEAD', { prior: !argv.includes('--no-prior'), nodeModules: join(here, 'node_modules') });
  const k = o.judgement?.kinds;
  if (k) console.log(`  control ${k.control.length}, measurement ${k.measurement.length}, tests ${k.test.length}, generated ${k.generated.length}, product ${k.product.length}`);
  for (const p of o.problems) console.log(`FAIL ${p}`);
  console.log(`measure-separation: ${o.state.toUpperCase()} (base ${base ?? 'none'})`);
  process.exit(o.state === 'pass' ? 0 : 1);
}
