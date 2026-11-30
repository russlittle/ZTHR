/**
 * Git, as the fixtures read it: a command that either answers or says it could not. A fixture that cannot read the
 * history it judges reports NOT RUN, never a pass (Pattern 9), so every helper here returns null on failure instead of
 * an empty answer that would read as "nothing found".
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';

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
