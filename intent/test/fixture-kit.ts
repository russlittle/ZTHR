/**
 * A throwaway git repository for the fixtures' planted tests: commits carry the trailers the fixtures read, so a
 * test can replay what a real commit did (the files it touched, the model and session that wrote it).
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after } from 'node:test';

export interface Author {
  readonly model?: string;
  readonly session?: string;
  readonly email?: string;
}

/** The author of the real CPL commits 702c574d26, 2928cfb216, 37693ee8f7 and the rest, as their trailers say. */
export const CPL_AGENT: Author = { model: 'Claude Opus 5.5', session: 'https://claude.ai/code/session_0135dXy1RkiuyPUUd3dbrzvQ', email: 'noreply@anthropic.com' };
export const OTHER_FAMILY: Author = { model: 'Gemini 3 Pro', session: 'https://example.invalid/session/other', email: 'reviewer@example.invalid' };
export const HOLDER: Author = { email: 'holder@example.invalid' };

const made: string[] = [];

/** A temporary folder that is removed when the test file's tests are done. */
export function madeTemp(prefix: string): string {
  const d = mkdtempSync(prefix);
  made.push(d);
  return d;
}
after(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});

export class Repo {
  readonly dir: string;
  constructor() {
    this.dir = mkdtempSync(join(tmpdir(), 'zthr-fixture-'));
    made.push(this.dir);
    this.git('init', '-q', '-b', 'main');
  }
  git(...args: string[]): string {
    const r = spawnSync('git', [...args], { cwd: this.dir, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: 'commit.gpgsign', GIT_CONFIG_VALUE_0: 'false', GIT_CONFIG_KEY_1: 'tag.gpgsign', GIT_CONFIG_VALUE_1: 'false' } });
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout;
  }
  write(files: Readonly<Record<string, string>>): this {
    for (const [p, t] of Object.entries(files)) {
      mkdirSync(dirname(join(this.dir, p)), { recursive: true });
      writeFileSync(join(this.dir, p), t);
    }
    return this;
  }
  remove(...paths: string[]): this {
    for (const p of paths) rmSync(join(this.dir, p), { force: true, recursive: true });
    return this;
  }
  commit(subject: string, by: Author = HOLDER): string {
    this.git('add', '-A');
    const trailers = [by.model ? `Co-Authored-By: ${by.model} <noreply@anthropic.com>` : '', by.session ? `Claude-Session: ${by.session}` : ''].filter(Boolean).join('\n');
    const msg = trailers ? `${subject}\n\n${trailers}\n` : `${subject}\n`;
    const email = by.email ?? 'someone@example.invalid';
    this.git('-c', `user.name=${email}`, '-c', `user.email=${email}`, 'commit', '-q', '--allow-empty', '-m', msg);
    return this.git('rev-parse', 'HEAD').trim();
  }
}
