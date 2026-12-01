/**
 * Fails when any file, or any commit in the history, contains an API key, token or private key. Secrets live in
 * Google Cloud Secret Manager and are only ever named in code, never written.
 *
 *   node tools/secret-scan.ts            the working tree and the whole git history
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { StringDecoder } from 'node:string_decoder';

/** Shapes of real credentials. Each is specific enough that ordinary text does not match it. */
export const SHAPES: readonly { name: string; re: RegExp }[] = [
  { name: 'Google API key', re: /AIza[0-9A-Za-z_-]{35}/ },
  { name: 'Google OAuth client secret', re: /GOCSPX-[0-9A-Za-z_-]{28}/ },
  { name: 'Google service account private key', re: /"private_key"\s*:\s*"-----BEGIN/ },
  { name: 'private key', re: /-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY-----/ },
  { name: 'AWS access key', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { name: 'GitHub token', re: /\b(?:ghp|gho|ghu|ghs|ghr)_[0-9A-Za-z]{36}\b|\bgithub_pat_[0-9A-Za-z_]{40,}\b/ },
  { name: 'Slack token', re: /\bxox[abposr]-[0-9A-Za-z-]{10,}\b/ },
  { name: 'Stripe key', re: /\b(?:sk|rk)_(?:live|test)_[0-9A-Za-z]{16,}\b/ },
  { name: 'Anthropic key', re: /\bsk-ant-[0-9A-Za-z_-]{20,}\b/ },
  { name: 'OpenAI key', re: /\bsk-(?:proj-)?[0-9A-Za-z_-]{32,}\b/ },
  { name: 'JSON web token', re: /\beyJ[0-9A-Za-z_-]{10,}\.eyJ[0-9A-Za-z_-]{10,}\.[0-9A-Za-z_-]{10,}\b/ },
  { name: 'key assigned in code', re: /\b(?:api[_-]?key|secret|token|password|passwd|client[_-]?secret)\b\s*[:=]\s*["'][0-9A-Za-z_\-+/=]{20,}["']/i },
];

export interface Finding {
  readonly where: string;
  readonly line: number;
  readonly shape: string;
}

/** Every credential-shaped value in a text, by line. The value itself is never returned or printed. */
export function scan(text: string, where: string): Finding[] {
  const out: Finding[] = [];
  text.split('\n').forEach((line, i) => {
    for (const s of SHAPES) if (s.re.test(line)) out.push({ where, line: i + 1, shape: s.name });
  });
  return out;
}

const SKIP = new Set(['node_modules', '.git', '.stryker-tmp', 'reports']);

function* files(dir: string): Generator<string> {
  for (const name of readdirSync(dir).sort()) {
    if (SKIP.has(name)) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) yield* files(p);
    else if (statSync(p).size < 2_000_000) yield p;
  }
}

/** The working tree and every commit's changes. A secret removed in a later commit is still a finding. */
/** Removes history folders left by scans that were killed before they could clean up, once they are an hour old. */
export function sweepStale(dir = tmpdir(), now = Date.now(), maxAgeMs = 3_600_000): string[] {
  const gone: string[] = [];
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return gone;
  }
  for (const name of names) {
    if (!name.startsWith('secret-scan-')) continue;
    const p = join(dir, name);
    try {
      if (now - statSync(p).mtimeMs < maxAgeMs) continue;
      rmSync(p, { recursive: true, force: true });
      gone.push(p);
    } catch {
      // Another scan may be removing it at the same moment.
    }
  }
  return gone;
}

export function scanRepo(root: string): Finding[] {
  sweepStale();
  const out: Finding[] = [];
  for (const f of files(root)) out.push(...scan(readFileSync(f, 'utf8'), relative(root, f)));
  // A history that is not all here cannot be cleared: NOT RUN, never a pass.
  const shallow = spawnSync('git', ['-C', root, 'rev-parse', '--is-shallow-repository'], { encoding: 'utf8' });
  if (shallow.status !== 0) return [...out, { where: 'git history', line: 0, shape: 'NOT RUN: the history could not be read, so it was not checked' }];
  if (shallow.stdout.trim() === 'true') return [...out, { where: 'git history', line: 0, shape: 'NOT RUN: the clone is shallow, so the history before it was not checked' }];
  // The history is read straight from git, a few hundred commits at a time, and nothing of it is written to disk: its
  // patch text outgrows any buffer, and a machine low on disk must still be able to check it.
  const all = spawnSync('git', ['-C', root, 'rev-list', '--all'], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  if (all.status !== 0) return [...out, { where: 'git history', line: 0, shape: 'NOT RUN: the history could not be listed, so it was not checked' }];
  const shas = all.stdout.split('\n').filter(Boolean);
  for (let i = 0; i < shas.length; i += 200) {
    const r = spawnSync('git', ['-C', root, 'show', '-p', '--no-color', '--no-renames', '--no-ext-diff', '--format=commit %H', ...shas.slice(i, i + 200)], { maxBuffer: 1024 * 1024 * 1024 });
    if (r.status !== 0) return [...out, { where: 'git history', line: 0, shape: 'NOT RUN: part of the history could not be read, so it was not checked' }];
    const text = new StringDecoder('utf8').end(r.stdout as Buffer);
    let commit = '';
    for (const line of text.split('\n')) {
      if (line.startsWith('commit ')) commit = line.slice(7, 19);
      else if (line.startsWith('+') && !line.startsWith('+++')) for (const f of scan(line.slice(1), `history ${commit}`)) out.push({ ...f, line: 0 });
    }
  }
  return out;
}

if (import.meta.main) {
  const found = scanRepo(process.cwd());
  for (const f of found) console.error(`${f.shape.startsWith('NOT RUN') ? '' : 'FAIL '}${f.where}${f.line ? `:${f.line}` : ''}: ${f.shape}`);
  const notRun = found.some((f) => f.shape.startsWith('NOT RUN'));
  console.log(notRun ? 'secrets: NOT RUN (the history was not all checked)' : found.length ? `${found.length} secret-shaped values found; secrets belong in Secret Manager` : 'no secret-shaped values in the files or the history');
  process.exit(found.length ? 1 : 0);
}
