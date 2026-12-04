/**
 * Calibrated Ellucian Ethos digital twin part for CPL (`sis-connector` `ethosAdapter` + `MockSis`).
 * Lets SUNY Empire test idempotent award delivery, retries, and registrar confirmations offline
 * before cutting over to live Ellucian Ethos / Banner.
 */
import { routedEgress } from '../../../intent/blocks/outbound/index.ts';
import { ethosAdapter, MockSis, SisConnector, type Award, type SendLog } from '../../../intent/blocks/sis-connector/index.ts';
import type { Part } from './app.ts';

export interface EthosTwinOptions {
  readonly url?: string;
  readonly now?: () => number;
}

export function ethosTwinPart(o: EthosTwinOptions = {}): { part: Part; twin: MockSis; logs: SendLog[] } {
  const now = o.now ?? (() => Date.now());
  const url = o.url ?? 'https://ethos-twin.example.edu/api/credit-awards';
  const host = new URL(url).host;
  const twin = new MockSis({ now });
  const logs: SendLog[] = [];
  const egress = routedEgress({ [host]: { purposes: ['sis.award'] } }, { [host]: twin.handler }, { now });
  const connector = new SisConnector({
    adapter: ethosAdapter({ egress, url }),
    now,
    sleep: async () => undefined,
    random: () => 0,
    onLog: (entry) => logs.push(entry),
  });

  const part: Part = {
    name: 'ethos-twin',
    routes: [
      {
        method: 'GET',
        path: '/api/ethos/sends',
        handle: () => ({
          status: 200,
          headers: { 'content-type': 'application/json; charset=utf-8' },
          body: JSON.stringify({ records: [...twin.records.entries()].map(([key, v]) => ({ key, ...v })), logs }),
        }),
      },
      {
        method: 'POST',
        path: '/api/ethos/award',
        handle: async (req) => {
          let award: Award;
          try {
            award = JSON.parse(req.body || '{}') as Award;
          } catch {
            return { status: 400, body: JSON.stringify({ error: 'invalid json' }) };
          }
          try {
            const receipt = await connector.send(award);
            return {
              status: 201,
              headers: { 'content-type': 'application/json; charset=utf-8' },
              body: JSON.stringify({ ok: true, receipt, twin: 'ethos-digital-twin' }),
            };
          } catch (e) {
            return { status: 400, body: JSON.stringify({ ok: false, error: (e as Error).message }) };
          }
        },
      },
    ],
  };

  return { part, twin, logs };
}
