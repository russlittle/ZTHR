/**
 * Running tests as a fixture reads them: from node:test's own events (events-reporter.ts), never from text. A test
 * counts only if it was declared, ran, and was neither skipped nor left to do; a file that declares nothing, or
 * fails to load, is reported as such.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPORTER = fileURLToPath(new URL('./events-reporter.ts', import.meta.url));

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
export function runTestFile(cwd: string, file: string, o: { env?: NodeJS.ProcessEnv; timeoutMs?: number; args?: readonly string[] } = {}): FileRun {
  const { NODE_TEST_CONTEXT: _parent, ...inherited } = o.env ?? process.env;
  const r = spawnSync(process.execPath, ['--test', `--test-reporter=${REPORTER}`, '--test-reporter-destination=stdout', ...(o.args ?? []), file], { cwd, encoding: 'utf8', env: inherited, timeout: o.timeoutMs ?? 5 * 60_000, maxBuffer: 256 * 1024 * 1024 });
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
