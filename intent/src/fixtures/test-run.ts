/**
 * Running tests as a fixture reads them: from node:test's own events, never from text. A test counts only if it was
 * declared, ran, and was neither skipped nor left to do; a file that declares nothing, or fails to load, is
 * reported as such.
 *
 * The code under judgment runs in its own process, and nothing it can write reaches the judge: the reporter that
 * turns events into verdicts, and the loader that plants a defect, are handed to Node as data: URLs, held in the
 * judge's memory, not as files on a disk the tests could rewrite. A planted defect is substituted when the module
 * is loaded, so the file on disk is untouched and a test that reads the source (a hash of the part) sees nothing.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { isAbsolute, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/** The reporter: each finished test as one JSON line. */
const REPORTER_SOURCE = `export default async function* events(source) {
  for await (const e of source) {
    if (e.type !== 'test:pass' && e.type !== 'test:fail') continue;
    const d = e.data;
    const details = d.details ?? {};
    yield JSON.stringify({ pass: e.type === 'test:pass', name: d.name, nesting: d.nesting, file: d.file, kind: details.type ?? 'test', skip: d.skip !== undefined && d.skip !== false, todo: d.todo !== undefined && d.todo !== false, error: e.type === 'test:fail' ? String(details.error?.message ?? '').slice(0, 300) : undefined }) + '\\n';
  }
}`;
const REPORTER = `data:text/javascript,${encodeURIComponent(REPORTER_SOURCE)}`;

/** A loader that serves a planted defect's source for one module, by URL, without touching the file. */
const HOOKS = `let t; export function initialize(d) { t = d; } export async function load(url, ctx, next) { if (t && url === t.target) return { format: t.format, source: t.source, shortCircuit: true }; return next(url, ctx); }`;
const LOADER = `data:text/javascript,${encodeURIComponent(`import { register } from 'node:module'; const d = process.env.ZTHR_PLANTED ? JSON.parse(process.env.ZTHR_PLANTED) : null; if (d) register('data:text/javascript,' + encodeURIComponent(${JSON.stringify(HOOKS)}), import.meta.url, { data: d });`)}`;

/** A defect to plant: this file's source replaced, in memory, while the tests run. */
export interface Planted {
  readonly file: string;
  readonly source: string;
}

export interface TestEvent {
  readonly pass: boolean;
  readonly name: string;
  readonly nesting: number;
  readonly file?: string;
  readonly kind: string;
  readonly skip: boolean;
  readonly todo: boolean;
  readonly error?: string;
}

export interface FileRun {
  readonly file: string;
  /** Declared tests that ran (not skipped, not to do). */
  readonly ran: number;
  readonly passed: number;
  readonly failed: number;
  readonly skipped: number;
  /** The file failed before any test it declares could run (it did not load). */
  readonly crashed: boolean;
  readonly exit: number | null;
  /** sha256 of everything the run printed. */
  readonly digest: string;
  /** Names of the declared tests that failed. */
  readonly failures: readonly string[];
  readonly timedOut: boolean;
}

/** Run one test file with node:test, from `cwd`, and read what happened from its events. */
export function runTestFile(cwd: string, file: string, o: { env?: NodeJS.ProcessEnv; timeoutMs?: number; args?: readonly string[]; planted?: Planted } = {}): FileRun {
  const { NODE_TEST_CONTEXT: _parent, ZTHR_PLANTED: _p, ...inherited } = o.env ?? process.env;
  const env: NodeJS.ProcessEnv = { ...inherited };
  if (o.planted) {
    const abs = isAbsolute(o.planted.file) ? o.planted.file : resolve(cwd, o.planted.file);
    env['ZTHR_PLANTED'] = JSON.stringify({ target: pathToFileURL(abs).href, source: o.planted.source, format: /\.(ts|mts)$/.test(abs) ? 'module-typescript' : 'module' });
  }
  const r = spawnSync(process.execPath, ['--import', LOADER, '--test', `--test-reporter=${REPORTER}`, '--test-reporter-destination=stdout', ...(o.args ?? []), file], { cwd, encoding: 'utf8', env, timeout: o.timeoutMs ?? 5 * 60_000, maxBuffer: 256 * 1024 * 1024 });
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
  const events: TestEvent[] = (r.stdout ?? '')
    .split('\n')
    .filter((l) => l.startsWith('{'))
    .flatMap((l) => {
      try {
        return [JSON.parse(l) as TestEvent];
      } catch {
        return [];
      }
    });
  const abs = isAbsolute(file) ? file : resolve(cwd, file);
  // Node reports a file that declares nothing, or that fails to load, as a "test" named after the file itself.
  const isFileItself = (e: TestEvent) => e.nesting === 0 && (e.name === file || resolve(cwd, e.name) === abs || relative(cwd, abs) === e.name);
  const own = events.filter((e) => !isFileItself(e) && e.kind !== 'suite');
  const fileEvents = events.filter(isFileItself);
  const counted = own.filter((e) => !e.skip && !e.todo);
  const failed = counted.filter((e) => !e.pass);
  return {
    file,
    ran: counted.length,
    passed: counted.length - failed.length,
    failed: failed.length,
    skipped: own.length - counted.length,
    crashed: fileEvents.some((e) => !e.pass) || (r.status !== 0 && counted.length === 0),
    exit: r.status,
    digest: createHash('sha256').update(out).digest('hex'),
    failures: failed.map((e) => e.name),
    timedOut: Boolean(r.error) || r.signal !== null,
  };
}

/** A run that shows a defect: a declared test failed, or the file no longer loads. */
export const detects = (r: FileRun) => r.failed > 0 || r.crashed || r.timedOut;
