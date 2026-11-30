/**
 * The audit log nobody can edit or delete: the audit block's hash chain over a store that only appends, with
 * compare-and-append (`appendIf`) so two tabs or instances never fork the chain. The store here keeps the chain in
 * any key-value storage with getItem and setItem (the browser's localStorage in the UAT). `check` walks the chain
 * and says where it breaks, if it does.
 */
import { Audit, AuditConflict, type AuditStore, type Entry } from '../../../../intent/blocks/audit/index.ts';

export { Audit, type Entry };

export interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const GENESIS = '0'.repeat(64);

export function storageAudit(storage: KeyValueStorage, key = 'cpl-audit'): AuditStore & { all(): Entry[] } {
  const all = (): Entry[] => JSON.parse(storage.getItem(key) ?? '[]') as Entry[];
  const put = (es: Entry[]) => storage.setItem(key, JSON.stringify(es));
  return {
    all,
    append: async (e) => put([...all(), e]),
    appendIf: async (e) => {
      const es = all();
      const head = es.at(-1);
      const found = { n: head?.n ?? 0, hash: head?.hash ?? GENESIS };
      if (found.hash !== e.prev || found.n !== e.n - 1) throw new AuditConflict({ n: e.n - 1, hash: e.prev }, found);
      put([...es, e]);
    },
    last: async () => all().at(-1),
    range: async (f, t) => all().filter((e) => e.n >= f && (t === undefined || e.n <= t)),
  };
}

/** Whether the chain is unbroken: the count checked, and where it breaks if it does. */
export async function check(audit: Audit, store: { all(): Entry[] }): Promise<{ ok: boolean; events: number; brokenAt?: number; why?: string }> {
  const bad = await audit.verify();
  const events = store.all().length;
  return bad ? { ok: false, events, brokenAt: bad.at, why: bad.why } : { ok: true, events };
}
