/**
 * The fixtures' tamper-evident record: the library's audit block (blocks/audit) over an append-only JSON-lines file.
 * Each line is one audit entry, chained to the one before by hash; the file only grows. Appending is conditional on
 * the head the writer read, so two writers cannot fork the chain.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { Audit, AuditConflict, type AuditStore, type Entry } from '../../blocks/audit/index.ts';

export type { Entry };

export const parseLog = (text: string): Entry[] =>
  text
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as Entry);

export function fileStore(path: string): AuditStore {
  const read = () => (existsSync(path) ? parseLog(readFileSync(path, 'utf8')) : []);
  const GENESIS = '0'.repeat(64);
  return {
    append: async (e) => {
      mkdirSync(dirname(path), { recursive: true });
      appendFileSync(path, `${JSON.stringify(e)}\n`);
    },
    appendIf: async (e) => {
      const head = read().at(-1);
      const found = { n: head?.n ?? 0, hash: head?.hash ?? GENESIS };
      if (found.hash !== e.prev || found.n !== e.n - 1) throw new AuditConflict({ n: e.n - 1, hash: e.prev }, found);
      mkdirSync(dirname(path), { recursive: true });
      appendFileSync(path, `${JSON.stringify(e)}\n`);
    },
    last: async () => read().at(-1),
    range: async (f, t) => read().filter((e) => e.n >= f && (t === undefined || e.n <= t)),
  };
}

/** A store over entries already read (a log as it stood at some commit), for verifying without touching a file. */
export function memoryStore(entries: readonly Entry[]): AuditStore {
  return {
    append: async () => {
      throw new Error('read-only');
    },
    last: async () => entries.at(-1),
    range: async (f, t) => entries.filter((e) => e.n >= f && (t === undefined || e.n <= t)),
  };
}

export const auditOf = (path: string, now?: () => Date) => new Audit(fileStore(path), now ? { now } : {});

/** Whether the chain holds, and every published head is in it unchanged. Null when it holds. */
export async function verifyEntries(entries: readonly Entry[], anchors: readonly { n: number; hash: string; from: string }[] = []): Promise<string | null> {
  const a = new Audit(memoryStore(entries));
  const bad = await a.verify();
  if (bad) return `entry ${bad.at}: ${bad.why}`;
  for (const p of anchors) {
    const v = await a.verify({ n: p.n, hash: p.hash });
    if (v) return `${p.from}: entry ${v.at}: ${v.why}`;
  }
  return null;
}

/** Whether `older` is the start of `newer`, entry for entry: an append-only log only ever grows at its end. */
export function isPrefix(older: readonly Entry[], newer: readonly Entry[]): boolean {
  return older.length <= newer.length && older.every((e, i) => newer[i]!.hash === e.hash && JSON.stringify(newer[i]) === JSON.stringify(e));
}
