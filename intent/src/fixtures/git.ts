/**
 * Git, as the fixtures read it: a command that either answers or says it could not. A fixture that cannot read the
 * history it judges reports NOT RUN, never a pass (Pattern 9), so every helper here returns null on failure instead of
 * an empty answer that would read as "nothing found".
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export function git(repo: string, args: readonly string[], env: NodeJS.ProcessEnv = {}): string | null {
  const r = spawnSync('git', args, { cwd: repo, encoding: 'utf8', maxBuffer: 512 * 1024 * 1024, env: { ...process.env, ...env } });
  return r.status === 0 ? r.stdout : null;
}

export const gitOk = (repo: string, args: readonly string[]) => git(repo, args) !== null;

/** The file at a revision, or null when it is not there. */
export const showAt = (repo: string, rev: string, path: string): string | null => git(repo, ['show', `${rev}:${path}`]);

/** Whether the clone holds only part of its history: a judgement over history is then not possible. */
export const isShallow = (repo: string) => (git(repo, ['rev-parse', '--is-shallow-repository']) ?? 'true').trim() === 'true';

export const revParse = (repo: string, rev: string): string | null => git(repo, ['rev-parse', '-q', '--verify', `${rev}^{commit}`])?.trim() || null;

/**
 * Who wrote a commit, as far as the commit says: the model(s) named in Co-Authored-By trailers, the session named in a
 * Claude-Session trailer, and the author's address. A commit with no model trailer is a person's, by address.
 */
export interface Identity {
  readonly models: readonly string[];
  readonly sessions: readonly string[];
  readonly email: string;
}

const MODEL = /\b(claude|gpt|gemini|llama|qwen|deepseek|mistral|grok|opus|sonnet|haiku|o\d)\b/i;

export function identityOf(repo: string, sha: string): Identity | null {
  const raw = git(repo, ['log', '-1', '--format=%ae%x00%(trailers:key=Co-Authored-By,valueonly,separator=%x01)%x00%(trailers:key=Claude-Session,valueonly,separator=%x01)', sha]);
  if (raw === null) return null;
  const [email = '', co = '', sess = ''] = raw.replace(/\n$/, '').split('\0');
  const models = co
    .split('\x01')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => s.replace(/\s*<[^>]*>\s*$/, '').trim())
    .filter((name) => MODEL.test(name));
  const sessions = sess
    .split('\x01')
    .map((s) => s.trim())
    .filter(Boolean);
  return { models, sessions, email: email.trim() };
}

/** Whether two identities are the same author: any model or session in common, or the same person when neither names a model. */
export function sameAuthor(a: Identity, b: Identity): string | null {
  const m = a.models.find((x) => b.models.some((y) => y.toLowerCase() === x.toLowerCase()));
  if (m) return `the same model (${m})`;
  const s = a.sessions.find((x) => b.sessions.includes(x));
  if (s) return `the same session (${s})`;
  return null;
}

export const describe = (i: Identity) => (i.models.length || i.sessions.length ? [...i.models, ...i.sessions].join(', ') : `person ${i.email}`);

/** Paths changed by a commit against its first parent (the root commit against nothing). */
export function changedIn(repo: string, sha: string): string[] | null {
  const parents = (git(repo, ['rev-list', '--parents', '-n', '1', sha]) ?? '').trim().split(' ').slice(1);
  const out = parents.length ? git(repo, ['diff', '--name-only', '--no-renames', parents[0]!, sha]) : git(repo, ['diff-tree', '--root', '-r', '--name-only', '--no-commit-id', sha]);
  return out === null ? null : out.split('\n').filter(Boolean);
}

export const parentsOf = (repo: string, sha: string): string[] => (git(repo, ['rev-list', '--parents', '-n', '1', sha]) ?? '').trim().split(' ').slice(1);

/** The content of every file under the given paths at a revision (or the working tree when rev is null). */
export function filesAt(repo: string, rev: string | null, paths: readonly string[]): Map<string, string> | null {
  const out = new Map<string, string>();
  if (rev === null) {
    const listed = git(repo, ['ls-files', '-co', '--exclude-standard', '-z', '--', ...paths]);
    if (listed === null) return null;
    for (const p of listed.split('\0').filter(Boolean)) if (existsSync(`${repo}/${p}`)) out.set(p, readFileSync(`${repo}/${p}`, 'utf8'));
    return out;
  }
  const listed = git(repo, ['ls-tree', '-r', '-z', '--name-only', rev, '--', ...paths]);
  if (listed === null) return null;
  for (const p of listed.split('\0').filter(Boolean)) {
    const t = showAt(repo, rev, p);
    if (t !== null) out.set(p, t);
  }
  return out;
}

/**
 * The base of the change, from what started the run and never from a setting the change can write: the pull
 * request's base in the event payload, or the commit a push started from; outside CI, the nearest merge-base with a
 * branch on the remote that does not already contain the head.
 */
export function deriveBase(repo: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const ev = env['GITHUB_EVENT_PATH'];
  if (ev && existsSync(ev)) {
    try {
      const j = JSON.parse(readFileSync(ev, 'utf8')) as { pull_request?: { base?: { sha?: string } }; before?: string };
      const b = j.pull_request?.base?.sha ?? j.before;
      return b && !/^0+$/.test(b) ? b : null;
    } catch {
      return null;
    }
  }
  if (env['GITHUB_ACTIONS']) return null;
  const head = revParse(repo, 'HEAD');
  if (!head) return null;
  const remotes = (git(repo, ['for-each-ref', '--format=%(refname)', 'refs/remotes/']) ?? '').split('\n').filter((r) => r && !r.endsWith('/HEAD'));
  let best: { base: string; distance: number } | null = null;
  for (const r of remotes) {
    if (git(repo, ['merge-base', '--is-ancestor', head, r]) !== null) continue;
    const mb = git(repo, ['merge-base', head, r])?.trim();
    if (!mb) continue;
    const distance = Number((git(repo, ['rev-list', '--count', `${mb}..${head}`]) ?? '').trim());
    if (!best || distance < best.distance) best = { base: mb, distance };
  }
  return best?.base ?? null;
}


/** Removes a checkout when the process that made it is gone, however it ended (a timeout's SIGTERM or SIGKILL). */
const REAPER = String.raw`
const [ppid, repo, dir, tmp] = process.argv.slice(1);
const { existsSync, rmSync } = await import('node:fs');
const { spawnSync } = await import('node:child_process');
const alive = () => { try { process.kill(Number(ppid), 0); return true; } catch { return false; } };
for (;;) {
  if (!existsSync(dir)) process.exit(0);
  if (!alive()) {
    spawnSync('git', ['worktree', 'remove', '--force', dir], { cwd: repo });
    rmSync(tmp, { recursive: true, force: true });
    spawnSync('git', ['worktree', 'prune'], { cwd: repo });
    process.exit(0);
  }
  await new Promise((r) => setTimeout(r, 500));
}`;

/**
 * A checkout of `rev` beside the repository, with the intent's dependencies linked in, that never outlives its
 * maker: done() removes it, and a watcher removes it if the maker is killed first.
 */
export function tempWorktree(repo: string, rev: string, nodeModules: string | null, prefix: string): { dir: string; done: () => void } | null {
  const tmp = mkdtempSync(join(tmpdir(), prefix));
  const dir = join(tmp, 'tree');
  if (git(repo, ['worktree', 'add', '-q', '--detach', dir, rev]) === null) {
    rmSync(tmp, { recursive: true, force: true });
    return null;
  }
  spawn(process.execPath, ['--input-type=module', '-e', REAPER, String(process.pid), repo, dir, tmp], { detached: true, stdio: 'ignore' }).unref();
  if (nodeModules && existsSync(nodeModules) && existsSync(join(dir, 'intent')) && !existsSync(join(dir, 'intent', 'node_modules'))) symlinkSync(nodeModules, join(dir, 'intent', 'node_modules'));
  return {
    dir,
    done: () => {
      git(repo, ['worktree', 'remove', '--force', dir]);
      rmSync(tmp, { recursive: true, force: true });
    },
  };
}
