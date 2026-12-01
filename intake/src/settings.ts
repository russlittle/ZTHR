/**
 * Everything the receiver reads at start, declared once (the config block). A setting that is missing, malformed or
 * unsafe for production stops the receiver before it listens, naming the setting and why.
 */
import { load, Unsafe, type Setting } from '../../intent/blocks/config/index.ts';
import { Cors, CorsError } from '../../intent/blocks/cors-cookies/index.ts';

const wholeNumber = (v: string) => (Number.isInteger(Number(v)) && Number(v) >= 0 ? null : 'must be a whole number, 0 or more');

/** The cors-cookies block decides what an origin is; "*" would let any page send. */
const originList = (v: string) => {
  const list = v.split(',').map((x) => x.trim()).filter(Boolean);
  if (list.includes('*')) return "must list the pages' origins, not *";
  try {
    new Cors({ origins: list });
    return null;
  } catch (e) {
    return `is not a list of origins: ${(e as CorsError).message}`;
  }
};

export const SETTINGS: readonly Setting[] = [
  { name: 'PORT', kind: 'number', description: 'Where to listen; Cloud Run sets it', default: '8080', check: (v) => (Number.isInteger(Number(v)) && Number(v) >= 1 && Number(v) <= 65535 ? null : 'must be a port number') },
  {
    name: 'INTAKE_STORE',
    kind: 'text',
    description: 'Where files and replies are kept: gcs (a Cloud Storage bucket) or disk (a local folder, for trying it out)',
    default: 'disk',
    check: (v) => (v === 'gcs' || v === 'disk' ? null : `must be gcs or disk, not "${v}"`),
    unsafeInProduction: (v) => (v === 'disk' ? 'is disk: a local folder is for trying it out, and is lost when the instance stops' : null),
  },
  { name: 'INTAKE_BUCKET', kind: 'text', description: 'The Cloud Storage bucket, with INTAKE_STORE=gcs' },
  { name: 'INTAKE_DIR', kind: 'text', description: 'The local folder, with INTAKE_STORE=disk', default: '/tmp/intake' },
  {
    name: 'INTAKE_ORIGINS',
    kind: 'list',
    description: 'The origins of the pages that may send here, comma separated',
    default: 'https://zthr.ai',
    check: originList,
    unsafeInProduction: (v) => {
      const plain = v.split(',').map((x) => x.trim()).filter((x) => !x.startsWith('https://'));
      return plain.length ? `lists ${plain.join(', ')}: only https pages may send here in production` : null;
    },
  },
  { name: 'INTAKE_PROXY_HOPS', kind: 'number', description: 'Proxies in front whose X-Forwarded-For entry is trusted: 1 on Cloud Run', default: '1', check: wholeNumber },
  { name: 'K_REVISION', kind: 'text', description: 'The revision serving; Cloud Run sets it, and /health reports it', default: 'local' },
];

export interface Settings {
  readonly store: 'gcs' | 'disk';
  readonly bucket: string | undefined;
  readonly dir: string;
  readonly origins: readonly string[];
  readonly proxyHops: number;
  readonly port: number;
  readonly revision: string;
}

/** The settings, checked together, so one start shows everything wrong, the rule that joins two of them included. */
export async function settings(env: Readonly<Record<string, string | undefined>>, production: boolean): Promise<Settings> {
  const joined = env['INTAKE_STORE']?.trim() === 'gcs' && !env['INTAKE_BUCKET']?.trim() ? ['INTAKE_BUCKET is needed with INTAKE_STORE=gcs'] : [];
  const v = await load(SETTINGS, env, { get: async () => undefined }, { production }).catch((e: unknown) => {
    throw e instanceof Unsafe ? new Unsafe([...e.problems, ...joined]) : e;
  });
  if (joined.length) throw new Unsafe(joined);
  const store = v['INTAKE_STORE'] as Settings['store'];
  return { store, bucket: v['INTAKE_BUCKET'] as string | undefined, dir: String(v['INTAKE_DIR']), origins: v['INTAKE_ORIGINS'] as readonly string[], proxyHops: Number(v['INTAKE_PROXY_HOPS']), port: Number(v['PORT']), revision: String(v['K_REVISION']) };
}
