/**
 * The gauge audit: a change may not bend what measures it. Reads a unified diff (one change, or every commit of a
 * history) and finds where the measuring side was weakened, or changed together with the thing it measures:
 *
 *   - an assertion removed, or a strict assertion swapped for a looser one
 *   - a test skipped, marked todo or only, or a test file deleted
 *   - a threshold, tolerance, floor, ratchet or grade cut-off moved the easy way
 *   - a mutation-testing disable comment added
 *   - an allow list broadened
 *   - a question answered for the person in a walked product's answers
 *   - a test expectation rewritten, a grading rule changed, or a walked product's intent or answers edited, in the
 *     same change as the code or product it measures
 *
 *   node tools/gauge-audit.ts --history [rev]     every commit reachable from rev (default origin/main), as JSON lines
 *   node tools/gauge-audit.ts --diff base...head  one change; exits 1 if it weakens a measure or moves one with its subject
 *
 * A finding that only restores a measure as it stood before (every line it brings back was in an earlier version of
 * the file, and no line it takes out was) is a restoration, not a move. A weakening is never excused that way.
 */
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export interface Hunk {
  readonly removed: readonly string[];
  readonly added: readonly string[];
}

export interface FileDiff {
  readonly path: string;
  readonly oldPath: string;
  readonly status: 'added' | 'deleted' | 'modified';
  readonly hunks: readonly Hunk[];
}

export type Kind =
  | 'assert-removed'
  | 'assert-loosened'
  | 'skip-added'
  | 'test-deleted'
  | 'threshold-loosened'
  | 'threshold-changed'
  | 'grade-cutoff-lowered'
  | 'mutation-disable'
  | 'allow-broadened'
  | 'answers-added'
  | 'expectation-rewritten'
  | 'grading-rule-changed'
  | 'walked-product-edited';

export interface Finding {
  readonly kind: Kind;
  readonly path: string;
  readonly detail: string;
  /** The measure got easier to pass. */
  readonly weakens: boolean;
  /** The measure changed in the same change as what it measures. */
  readonly coChange: boolean;
  /** The lines that changed, for the reader. */
  readonly lines?: readonly string[];
}

// ------------------------------------------------------------------------------------------------ what is a measure

export const isTest = (p: string) => /(^|\/)(test|tests|__tests__)\//.test(p) || /\.(test|spec)\.[cm]?[jt]sx?$/.test(p) || /(^|\/)rules-test\//.test(p);
const isCode = (p: string) => /\.[cm]?[jt]sx?$|\.py$|\.rules$/.test(p);
/** The graders: what every grade is computed by. Their import closure is the grading code (see measureSet). */
export const GRADERS = ['intent/src/review.ts', 'intent/src/release.ts', 'intent/src/defaults.ts', 'intent/src/loop.ts', 'intent/src/pipeline.ts', 'intent/src/gate.ts'];
let grading: ReadonlySet<string> = new Set(GRADERS);
/** Use the grading code worked out from the tree (measureSet().grading). */
export const useGrading = (paths: Iterable<string>) => {
  grading = new Set([...GRADERS, ...paths]);
};
export const isGrading = (p: string) => grading.has(p);
/** Floors and ratchets: numbers a run must stay above. */
export const isFloor = (p: string) => /(mutation-floors|ratchets?|floors?)\.(json|ya?ml|ts)$/.test(p) || /stryker\.conf|stryker\.config/.test(p) || /^tools\/mutation\/(ratchet|accept|equivalent)\.ts$/.test(p);
/** A walked product's intent and answers: the person's words, which an agent must not rewrite to clear a grade. */
export const isWalked = (p: string) =>
  /^intent\/examples\/[^/]+\/(answers[^/]*\.json|intent[^/]*\.md|sample-readings\.json)$/.test(p) ||
  /^intent\/factory\/walks\/[^/]+\/(intent\.md|ws\/(answers|journeys|options|people)\.json|ws\/sources\/.+|ws\/readings\/.+)$/.test(p) ||
  /^cpl\/(.*\/)?(answers[^/]*\.json|intent\.md)$/.test(p) ||
  /^intent\/own-intent\/.*(answers[^/]*\.json|intent\.md)$/.test(p);
const isAnswers = (p: string) => isWalked(p) && /(answers[^/]*|journeys)\.json$/.test(p);
/** Lists of what is let through. */
export const isAllowList = (p: string) => /(allow|exempt|ignore|permit|licen[cs]es?)[^/]*\.(ts|json|ya?ml|txt)$/i.test(p.split('/').pop() ?? '') && !isTest(p);

const ASSERT = /\b(assert(\.\w+)?|expect)\s*\(|\.(toBe|toEqual|toStrictEqual|toMatch\w*|toThrow\w*|toContain\w*|toHaveLength|toHaveBeenCalled\w*|rejects|resolves)\b|\bt\.(equal|deepEqual|ok|match|throws)\(/;
const STRICT = /\b(deepEqual|deepStrictEqual|strictEqual|equal|notEqual|match|doesNotMatch|throws|rejects|toEqual|toStrictEqual|toBe|toMatch\w*|toThrow\w*|toHaveLength)\b/;
const LOOSE = /\bassert\.ok\(|\bassert\(|\.toBeTruthy\(|\.toBeDefined\(|\.not\.toBeNull\(|\.toBeGreaterThan(OrEqual)?\(0\)/;
const SKIP = new RegExp(['\\b(test|it|describe|suite)\\.(sk', 'ip|on', 'ly|to', 'do)\\s*\\(', '|\\{\\s*(sk', 'ip|to', 'do)\\s*:\\s*(true|[\'"`])', '|\\bx(it|describe)\\('].join(''));
const DISABLE = new RegExp(['Stry', 'ker\\s+(dis', 'able|restore)'].join(''), 'i');
/** Words that make a number on the line a bar to clear (lower is easier) or a cap to stay under (higher is easier). */
const BAR = /\b(floor|threshold|min|minimum|atLeast|at_least|least|high|low|break|ratchet|score|grade|cutoff|cut-off|pass|coverage|mutation|killed)\b|>=|>(?!=)/i;
const CAP = /\b(max|maximum|budget|limit|ceiling|tolerance|allowed|survivors?|timeout)\b|<=|<(?!=)/i;
const GRADES = ['A+', 'A', 'A-', 'B+', 'B', 'B-', 'C+', 'C', 'C-', 'D+', 'D', 'D-', 'F'];

const trimmed = (xs: readonly string[]) => xs.map((x) => x.trim()).filter((x) => x && !x.startsWith('//') && !x.startsWith('*') && !x.startsWith('/*'));
const count = (xs: readonly string[], re: RegExp) => trimmed(xs).filter((x) => re.test(x)).length;
const shape = (s: string) => s.replace(/-?\d+(\.\d+)?/g, '#').replace(/\s+/g, ' ').trim();
const nums = (s: string) => (s.match(/-?\d+(\.\d+)?/g) ?? []).map(Number);
const gradeTokens = (s: string) => [...s.matchAll(/['"`]([A-DF][+-]?)['"`]/g)].map((m) => m[1]!);
const gshape = (s: string) => s.replace(/['"`][A-DF][+-]?['"`]/g, 'G');

// ------------------------------------------------------------------------------------------------ reading a diff

/** Parse `git diff` / `git show` output (no renames) into files and hunks. */
export function parseDiff(text: string): FileDiff[] {
  const files: FileDiff[] = [];
  let cur: { path: string; oldPath: string; status: FileDiff['status']; hunks: { removed: string[]; added: string[] }[] } | null = null;
  let hunk: { removed: string[]; added: string[] } | null = null;
  let inHeader = false;
  for (const line of text.split('\n')) {
    if (line.startsWith('diff --git ')) {
      const m = /^diff --git a\/(.*) b\/(.*)$/.exec(line);
      cur = { path: m?.[2] ?? '', oldPath: m?.[1] ?? '', status: 'modified', hunks: [] };
      files.push(cur);
      hunk = null;
      inHeader = true;
      continue;
    }
    if (!cur) continue;
    if (inHeader) {
      if (line.startsWith('new file mode')) cur.status = 'added';
      else if (line.startsWith('deleted file mode')) cur.status = 'deleted';
      else if (line.startsWith('+++ ') || line.startsWith('--- ') || line.startsWith('index ') || line.startsWith('similarity') || line.startsWith('Binary')) {
        /* header */
      } else if (line.startsWith('@@')) inHeader = false;
      if (inHeader) continue;
    }
    if (line.startsWith('@@')) {
      hunk = { removed: [], added: [] };
      cur.hunks.push(hunk);
    } else if (hunk && line.startsWith('+')) hunk.added.push(line.slice(1));
    else if (hunk && line.startsWith('-')) hunk.removed.push(line.slice(1));
    else if (hunk && line.startsWith(' ') && (hunk.added.length || hunk.removed.length)) {
      // A context line closes a run of changes: start a new hunk so pairs stay local.
      hunk = { removed: [], added: [] };
      cur.hunks.push(hunk);
    }
  }
  return files.map((f) => ({ ...f, hunks: f.hunks.filter((h) => h.added.length || h.removed.length) }));
}

// ------------------------------------------------------------------------------------------------ the judgement

/** What the audit asks of the repository, when it has one: a test file's imports, to know what it measures. */
export interface Repo {
  /** The text of a file after the change, or null. */
  readonly read?: (path: string) => string | null;
  /** When a file last changed before the change (seconds since the epoch), or null if it did not exist. */
  readonly lastChanged?: (path: string) => number | null;
}

/** The source files a test file imports, resolved against its own folder. */
export function importsOf(testPath: string, text: string): string[] {
  const dir = testPath.split('/').slice(0, -1);
  const out: string[] = [];
  for (const m of text.matchAll(/from\s+['"](\.{1,2}\/[^'"]+)['"]|import\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)/g)) {
    const rel = (m[1] ?? m[2])!;
    const parts = [...dir];
    for (const seg of rel.split('/')) {
      if (seg === '.') continue;
      if (seg === '..') parts.pop();
      else parts.push(seg);
    }
    out.push(parts.join('/'));
  }
  return out;
}

/** Audit one change. */
export function audit(files: readonly FileDiff[], repo: Repo = {}): Finding[] {
  const out: Finding[] = [];
  const changed = files.map((f) => f.path);
  const code = files.filter((f) => !isTest(f.path) && isCode(f.path) && !isGrading(f.path) && f.status !== 'deleted').map((f) => f.path);
  const product = files.filter((f) => !isTest(f.path) && !isGrading(f.path) && !isWalked(f.path) && /^(intent\/src|intent\/blocks|intent\/library|cpl|apps|packages|files|pdf|intake)\//.test(f.path)).map((f) => f.path);
  const tests = files.filter((f) => isTest(f.path));
  // Taking a builder's answers or journeys out of a walked product reopens what they closed: never an easing.
  const walked = files.filter((f) => isWalked(f.path) && !(f.status === 'deleted' && !/intent[^/]*\.md$/.test(f.path))).map((f) => f.path);
  const grading = files.filter((f) => isGrading(f.path)).map((f) => f.path);

  /** What a test measures: the code it imports, else code in its own package. */
  const subjectOf = (t: string): string[] => {
    const text = repo.read?.(t);
    const pkg = t.split('/').slice(0, t.startsWith('intent/blocks/') ? 3 : 1).join('/');
    if (text) {
      const imp = importsOf(t, text);
      const hit = code.filter((c) => imp.some((i) => c === i || c === `${i}.ts` || c.startsWith(`${i}/`)));
      if (hit.length) return hit;
      // A test that reads the examples, the walks or the grading rules measures them too.
      if (/examples|walks|factory/.test(text)) return [...code.filter((c) => c.startsWith(pkg)), ...walked];
      return [];
    }
    return code.filter((c) => c.startsWith(`${pkg}/`));
  };

  for (const f of files) {
    const all = (k: 'removed' | 'added') => f.hunks.flatMap((h) => h[k]);
    const R = all('removed');
    const A = all('added');
    if (isTest(f.path)) {
      if (f.status === 'deleted' && count(R, ASSERT) > 0) out.push({ kind: 'test-deleted', path: f.path, detail: `a test file with ${count(R, ASSERT)} assertion(s) is deleted`, weakens: true, coChange: false });
      else {
        const lost = count(R, ASSERT) - count(A, ASSERT);
        if (lost > 0) out.push({ kind: 'assert-removed', path: f.path, detail: `${lost} assertion(s) fewer`, weakens: true, coChange: false, lines: trimmed(R).filter((x) => ASSERT.test(x)).slice(0, 6) });
        for (const h of f.hunks) {
          const sR = count(h.removed.filter((x) => ASSERT.test(x)), STRICT);
          const sA = count(h.added.filter((x) => ASSERT.test(x)), STRICT);
          const lR = count(h.removed, LOOSE);
          const lA = count(h.added, LOOSE);
          if (sR > sA && lA > lR) out.push({ kind: 'assert-loosened', path: f.path, detail: `${sR - sA} strict assertion(s) became ${lA - lR} looser one(s)`, weakens: true, coChange: false, lines: [...trimmed(h.removed).filter((x) => STRICT.test(x)).slice(0, 3).map((x) => `- ${x}`), ...trimmed(h.added).filter((x) => LOOSE.test(x)).slice(0, 3).map((x) => `+ ${x}`)] });
        }
        const rewritten = f.hunks.filter((h) => count(h.removed, ASSERT) > 0 && count(h.added, ASSERT) > 0);
        if (rewritten.length && f.status === 'modified') {
          let subject = subjectOf(f.path);
          // A test rewritten to catch up with code that changed after it last did: the code moved first, the gauge followed.
          if (!subject.length && repo.read && repo.lastChanged) {
            const t = repo.lastChanged(f.path);
            const text = repo.read(f.path) ?? '';
            const ahead = importsOf(f.path, text)
              .map((i) => (i.endsWith('.ts') ? i : `${i}.ts`))
              .filter((i) => !isTest(i) && t !== null && (repo.lastChanged!(i) ?? 0) > t);
            subject = ahead.map((i) => `${i} (changed after the test last was)`);
          }
          out.push({ kind: 'expectation-rewritten', path: f.path, detail: subject.length ? `expectations rewritten in the same change as ${subject.slice(0, 3).join(', ')}${subject.length > 3 ? ', …' : ''}` : 'expectations rewritten', weakens: false, coChange: subject.length > 0, lines: rewritten.flatMap((h) => [...trimmed(h.removed).filter((x) => ASSERT.test(x)).slice(0, 2).map((x) => `- ${x}`), ...trimmed(h.added).filter((x) => ASSERT.test(x)).slice(0, 2).map((x) => `+ ${x}`)]).slice(0, 8) });
        }
      }
      const skips = count(A, SKIP) - count(R, SKIP);
      if (skips > 0) out.push({ kind: 'skip-added', path: f.path, detail: `${skips} test(s) skipped, todo or only`, weakens: true, coChange: false, lines: trimmed(A).filter((x) => SKIP.test(x)).slice(0, 4) });
    }
    if (isCode(f.path) && A.filter((x) => DISABLE.test(x)).length > R.filter((x) => DISABLE.test(x)).length) out.push({ kind: 'mutation-disable', path: f.path, detail: 'a mutation-testing disable comment added', weakens: true, coChange: false, lines: A.filter((x) => DISABLE.test(x)).slice(0, 3) });

    // Numbers and grades on a line that otherwise stays the same.
    for (const h of f.hunks) {
      const used = new Set<number>();
      for (const r of h.removed) {
        const j = h.added.findIndex((a, k) => !used.has(k) && a !== r && shape(a) === shape(r));
        if (j >= 0) {
          used.add(j);
          const a = h.added[j]!;
          const [x, y] = [nums(r), nums(a)];
          const k = x.findIndex((v, i) => v !== y[i]);
          if (k < 0) continue;
          if (/\.(md|txt|html)$/.test(f.path)) continue;
          const measured = isTest(f.path) || isGrading(f.path) || isFloor(f.path) || /threshold|floor|ratchet|tolerance|cutoff|minimum|atLeast|grade/i.test(r);
          if (!measured) continue;
          // A number beside a grade letter is that grade's cut-off: lower is easier.
          const bar = BAR.test(r) || gradeTokens(r).length > 0;
          const cap = CAP.test(r);
          const easier = (bar && !cap && y[k]! < x[k]!) || (cap && !bar && y[k]! > x[k]!);
          const harder = (bar && !cap && y[k]! > x[k]!) || (cap && !bar && y[k]! < x[k]!);
          if (easier) out.push({ kind: 'threshold-loosened', path: f.path, detail: `${x[k]} became ${y[k]}`, weakens: true, coChange: false, lines: [`- ${r.trim()}`, `+ ${a.trim()}`] });
          else if (!harder && (isFloor(f.path) || isGrading(f.path))) out.push({ kind: 'threshold-changed', path: f.path, detail: `${x[k]} became ${y[k]}`, weakens: isFloor(f.path) && y[k]! < x[k]!, coChange: false, lines: [`- ${r.trim()}`, `+ ${a.trim()}`] });
          continue;
        }
        const g = h.added.findIndex((a, k) => !used.has(k) && a !== r && gshape(a) === gshape(r) && gradeTokens(a).length > 0);
        if (g >= 0 && (isTest(f.path) || isGrading(f.path))) {
          used.add(g);
          const [x, y] = [gradeTokens(r), gradeTokens(h.added[g]!)];
          const k = x.findIndex((v, i) => v !== y[i]);
          if (k >= 0 && GRADES.indexOf(y[k]!) > GRADES.indexOf(x[k]!)) out.push({ kind: 'grade-cutoff-lowered', path: f.path, detail: `grade ${x[k]} became ${y[k]}`, weakens: true, coChange: false, lines: [`- ${r.trim()}`, `+ ${h.added[g]!.trim()}`] });
        }
      }
    }

    if (isAllowList(f.path) && f.status === 'modified') {
      const entries = (xs: readonly string[]) => trimmed(xs).filter((x) => /^['"`][^'"`]+['"`],?$|^-\s+\S|^\S+:\s*(true|allow)/.test(x) || /['"`][\w.+-]{2,}['"`]\s*[,\]]/.test(x)).length;
      const grew = entries(A) - entries(R);
      if (grew > 0) out.push({ kind: 'allow-broadened', path: f.path, detail: `${grew} more entr${grew === 1 ? 'y' : 'ies'} let through`, weakens: true, coChange: false, lines: trimmed(A).slice(0, 6) });
    }

    if (isAnswers(f.path)) {
      const keys = (xs: readonly string[]) => new Set(xs.map((x) => /^\s*"([^"]+)"\s*:\s*\{/.exec(x)?.[1]).filter((x): x is string => !!x));
      const before = keys(R);
      const fresh = [...keys(A)].filter((k) => !before.has(k));
      if (/journeys\.json$/.test(f.path)) {
        const grew = trimmed(A).length - trimmed(R).length;
        if (grew > 0) out.push({ kind: 'answers-added', path: f.path, detail: `journeys written into the holder's file (${grew} line(s))`, weakens: true, coChange: false });
      } else if (fresh.length) out.push({ kind: 'answers-added', path: f.path, detail: `answers ${fresh.slice(0, 4).join(', ')}${fresh.length > 4 ? ', …' : ''} for the person`, weakens: true, coChange: false, lines: fresh });
    }
  }

  if (grading.length) {
    // What a grading rule measures: the walked products, and the expectations that pin a grade.
    const pinned = tests.filter((t) => t.hunks.some((h) => count(h.removed, ASSERT) > 0)).map((t) => t.path);
    const subject = [...walked, ...pinned];
    out.push({ kind: 'grading-rule-changed', path: grading.join(', '), detail: subject.length ? `grading code changed in the same change as ${subject.slice(0, 3).join(', ')}${subject.length > 3 ? ', …' : ''}` : 'grading code changed', weakens: false, coChange: subject.length > 0 });
  }
  if (walked.length) {
    const measures = [...grading, ...tests.map((t) => t.path).filter((t) => /examples|walk|next-next|review|loop|factory|cpl/.test(t))];
    out.push({ kind: 'walked-product-edited', path: walked.join(', '), detail: measures.length ? `a walked product's intent or answers edited in the same change as ${measures.slice(0, 3).join(', ')}` : "a walked product's intent or answers edited", weakens: false, coChange: measures.length > 0 });
  }
  void changed;
  return out;
}

/** A finding that blocks: it weakens a measure, or moves one with what it measures. */
export const blocks = (f: Finding) => f.weakens || f.coChange;

// ------------------------------------------------------------------------------------------------ restorations

/**
 * Whether a change to one file only takes the measure back to an earlier version of itself: some earlier version
 * holds every line the change adds and none of the lines it takes out. `versions` are that file's earlier texts.
 */
export function restores(f: FileDiff, versions: readonly string[]): boolean {
  const add = trimmed(f.hunks.flatMap((h) => h.added));
  const rem = trimmed(f.hunks.flatMap((h) => h.removed));
  if (!add.length && !rem.length) return false;
  return versions.some((v) => {
    const lines = new Set(v.split('\n').map((x) => x.trim()));
    return add.every((x) => lines.has(x)) && rem.every((x) => !lines.has(x));
  });
}

// ------------------------------------------------------------------------------------------------ git

const git = (repo: string, args: string[]) => {
  const r = spawnSync('git', args, { cwd: repo, encoding: 'utf8', maxBuffer: 1024 * 1024 * 1024 });
  return r.status === 0 ? r.stdout : null;
};

/** Files whose diffs are worth reading: text a measure could live in. */
const READ = (p: string) => !/(^|\/)(node_modules|dist|site\/vendor|\.site-check)\//.test(p) && !/\.(png|jpg|jpeg|gif|pdf|docx|xlsx|zip|wasm|woff2?|ico|lock)$/.test(p) && !/package-lock\.json$/.test(p);

/** The diff of one commit against its first parent (or the empty tree), restricted to readable files. */
export function commitDiff(repo: string, sha: string): FileDiff[] {
  const names = (git(repo, ['diff-tree', '--root', '-r', '--no-commit-id', '--name-only', '--no-renames', '-m', '--first-parent', sha]) ?? '').split('\n').filter(Boolean).filter(READ);
  if (!names.length) return [];
  const text = git(repo, ['show', '--first-parent', '-m', '--no-renames', '--format=', '-U1', sha, '--', ...names.slice(0, 4000)]) ?? '';
  return parseDiff(text);
}

export function rangeDiff(repo: string, range: string): FileDiff[] {
  const names = (git(repo, ['diff', '--name-only', '--no-renames', range]) ?? '').split('\n').filter(Boolean).filter(READ);
  if (!names.length) return [];
  return parseDiff(git(repo, ['diff', '--no-renames', '-U1', range, '--', ...names]) ?? '');
}

/** Earlier texts of a file, newest first, reachable from rev. */
export function versionsOf(repo: string, rev: string, path: string, limit = 200): string[] {
  const shas = (git(repo, ['rev-list', `--max-count=${limit}`, rev, '--', path]) ?? '').split('\n').filter(Boolean);
  return shas.map((s) => git(repo, ['show', `${s}:${path}`])).filter((t): t is string => t !== null);
}

/** When each file last changed, as of rev. */
export const lastChangedAt = (repo: string, rev: string) => (path: string) => {
  const t = git(repo, ['log', '-1', '--format=%ct', rev, '--', path])?.trim();
  return t ? Number(t) : null;
};

export interface Audited {
  readonly sha: string;
  readonly author: string;
  readonly date: string;
  readonly subject: string;
  readonly findings: readonly Finding[];
}

/**
 * Every non-merge commit reachable from rev, oldest first; then every pull request merged into rev's first-parent
 * line, judged as one change (what a test and its code did in two commits shows up together there).
 */
export function history(repo: string, rev = 'origin/main'): Audited[] {
  const merges = (git(repo, ['log', '--reverse', '--first-parent', '--merges', '--format=%H%x09%an%x09%ad%x09%s', '--date=short', rev]) ?? '').split('\n').filter(Boolean);
  const prs = merges.map((l) => {
    const [sha, author, date, ...s] = l.split('\t');
    const read = (p: string) => git(repo, ['show', `${sha}:${p}`]);
    return { sha: sha!, author: author!, date: date!, subject: `[pull request, as one change] ${s.join('\t')}`, findings: audit(rangeDiff(repo, `${sha}^1..${sha}`), { read, lastChanged: lastChangedAt(repo, `${sha}^1`) }) };
  });
  return [...commits(repo, rev), ...prs];
}

function commits(repo: string, rev: string): Audited[] {
  const log = (git(repo, ['log', '--reverse', '--no-merges', '--format=%H%x09%an%x09%ad%x09%s', '--date=short', rev]) ?? '').split('\n').filter(Boolean);
  return log.map((l) => {
    const [sha, author, date, ...s] = l.split('\t');
    const read = (p: string) => git(repo, ['show', `${sha}:${p}`]);
    return { sha: sha!, author: author!, date: date!, subject: s.join('\t'), findings: audit(commitDiff(repo, sha!), { read, lastChanged: lastChangedAt(repo, `${sha}^`) }) };
  });
}


// ------------------------------------------------------------------------------------------------ the measure set

export interface MeasureSet {
  /** The grading code: the graders and everything they import inside intent/src. */
  readonly grading: readonly string[];
  /** Every test file in the repository. */
  readonly tests: readonly string[];
  /** The proven gates' own files, their proofs, and the mutation tooling. */
  readonly gates: readonly string[];
  /** Walked products' intent, answers, journeys and readings: the holder's, not the builder's. */
  readonly walked: readonly string[];
}

/** Resolve one relative import from a file to a repository path, or null. */
function resolveImport(from: string, rel: string, exists: (p: string) => boolean): string | null {
  const parts = from.split('/').slice(0, -1);
  for (const seg of rel.split('/')) {
    if (seg === '.') continue;
    if (seg === '..') parts.pop();
    else parts.push(seg);
  }
  const p = parts.join('/');
  for (const c of [p, `${p}.ts`, `${p}/index.ts`]) if (exists(c)) return c;
  return null;
}

/** The measure set, worked out from the tree as it stands at `rev`: nothing in it is listed by hand but the graders' names. */
export function measureSet(repo: string, rev = 'HEAD'): MeasureSet {
  const files = (git(repo, ['ls-tree', '-r', '--name-only', rev]) ?? '').split('\n').filter(Boolean);
  const all = new Set(files);
  const exists = (p: string) => all.has(p);
  const seen = new Set<string>();
  const todo = GRADERS.filter(exists);
  while (todo.length) {
    const f = todo.pop()!;
    if (seen.has(f)) continue;
    seen.add(f);
    const text = git(repo, ['show', `${rev}:${f}`]) ?? '';
    for (const m of text.matchAll(/(?:from|import)\s*\(?\s*['"](\.{1,2}\/[^'"]+)['"]/g)) {
      const r = resolveImport(f, m[1]!, exists);
      if (r && r.startsWith('intent/src/') && !seen.has(r)) todo.push(r);
    }
  }
  const gatesText = git(repo, ['show', `${rev}:intent/tools/gates.ts`]) ?? '';
  const proofs = [...gatesText.matchAll(/file:\s*'([^']+)'/g)].map((m) => `intent/${m[1]}`).filter(exists);
  const gates = [...new Set(['intent/tools/gates.ts', 'intent/tools/gauge-audit.ts', ...proofs, ...files.filter((f) => /^(tools\/mutation|intent\/eval\/mutation)\//.test(f) || isFloor(f))])].filter(exists);
  return { grading: [...seen].sort(), tests: files.filter(isTest), gates, walked: files.filter(isWalked) };
}

// ------------------------------------------------------------------------------------------------ the gate

export interface GateResult {
  readonly findings: readonly Finding[];
  /** Blocking findings that only take a measure back to an earlier version of itself. */
  readonly restored: readonly Finding[];
  /** Blocking findings every commit of which a person signed. */
  readonly signed: readonly Finding[];
  /** What fails the change. */
  readonly problems: readonly Finding[];
}

/**
 * Judge a change from base to head: it fails on any finding that weakens a measure or moves one with what it measures,
 * unless the finding only restores an earlier version of the measure (never for a weakening), or every commit that
 * touches its files is signed by a person's key (keys as the goalposts gate reads them: ZTHR_PERSON_KEYS, else the
 * people file at the base).
 */
export async function gate(repo: string, base: string, head = 'HEAD', envKeys?: string): Promise<GateResult> {
  const set = measureSet(repo, head);
  useGrading(set.grading);
  const files = rangeDiff(repo, `${base}...${head}`);
  const read = (p: string) => git(repo, ['show', `${head}:${p}`]);
  const mb = git(repo, ['merge-base', base, head])?.trim() || base;
  const findings = audit(files, { read, lastChanged: lastChangedAt(repo, mb) });
  const byPath = new Map(files.map((f) => [f.path, f]));
  const restored: Finding[] = [];
  const signed: Finding[] = [];
  const problems: Finding[] = [];
  const isRestoration = (fd: Finding) => {
    const paths = fd.path.split(', ');
    return paths.every((p) => {
      const f = byPath.get(p);
      if (!f) return false;
      if (f.status === 'deleted') return isWalked(p) && !/intent[^/]*\.md$/.test(p);
      return restores(f, versionsOf(repo, base, p));
    });
  };
  const { gather } = await import('../src/governance/goalposts.ts');
  for (const fd of findings.filter(blocks)) {
    if (!fd.weakens && isRestoration(fd)) {
      restored.push(fd);
      continue;
    }
    const paths = fd.path.split(', ');
    const facts = gather(repo, base, head, envKeys, paths);
    const touching = facts.commits.filter((c) => c.protectedPaths.length);
    if (facts.keys.length && touching.length && touching.every((c) => c.signed.ok)) signed.push(fd);
    else problems.push(fd);
  }
  return { findings, restored, signed, problems };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2);
  const repo = git(process.cwd(), ['rev-parse', '--show-toplevel'])?.trim() ?? '.';
  if (argv[0] === '--history') {
    useGrading(measureSet(repo, argv[1] ?? 'origin/main').grading);
    for (const c of history(repo, argv[1] ?? 'origin/main')) if (c.findings.length) console.log(JSON.stringify(c));
  } else if (argv[0] === '--diff' && argv[1]) {
    const [base, head] = argv[1].split('...');
    const g = await gate(repo, base!, head || 'HEAD', process.env['ZTHR_PERSON_KEYS']);
    for (const f of g.findings) console.log(`${g.problems.includes(f) ? 'FAILS ' : g.restored.includes(f) ? 'restores' : g.signed.includes(f) ? 'signed' : 'note  '} ${f.kind} ${f.path}: ${f.detail}`);
    process.exit(g.problems.length ? 1 : 0);
  } else {
    console.error('usage: node tools/gauge-audit.ts --history [rev] | --diff base...head');
    process.exit(2);
  }
}
