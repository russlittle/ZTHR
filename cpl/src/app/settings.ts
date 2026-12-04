/**
 * Everything the product reads at start, declared once. Sign-in, the student information system, the AI review
 * tier and where it runs are settings, not code, so the same build runs on Google Cloud for review and on Azure
 * at SUNY Empire. A setting that is missing or unsafe stops the service before it starts, naming the setting.
 */
import { load, type Setting, type SecretSource, type Values } from '../../../intent/blocks/config/index.ts';

const oneOf = (name: string, allowed: readonly string[]) => (v: string) => (allowed.includes(v) ? null : `${name} must be one of ${allowed.join(', ')}`);

export const SETTINGS: readonly Setting[] = [
  { name: 'PORT', kind: 'number', description: 'Where to listen; the platform sets it', default: '8080' },
  { name: 'CPL_ORIGIN', kind: 'url', description: 'The address people use, such as https://cpl.sunyempire.edu', required: true },
  { name: 'CPL_CLOUD', kind: 'text', description: 'Where it runs: gcp or azure', default: 'gcp' },
  { name: 'CPL_IDENTITY', kind: 'text', description: 'How people sign in: entra-id or google', default: 'entra-id' },
  { name: 'CPL_IDENTITY_TENANT', kind: 'text', description: 'The Entra ID tenant, for entra-id sign-in' },
  { name: 'CPL_IDENTITY_CLIENT_ID', kind: 'text', description: 'The app registration’s client id', required: true },
  { name: 'CPL_IDENTITY_CLIENT_SECRET', kind: 'text', description: 'The app registration’s client secret', secret: true, required: true, rotateDays: 365 },
  { name: 'CPL_SIS', kind: 'text', description: 'Where awarded credit goes: banner-ethos, ethos-twin (digital twin), form (a signed form for the registrar), or off', default: 'form' },
  { name: 'CPL_AI_TIER', kind: 'boolean', description: 'Whether the AI review tier is on; it is a choice the university makes, off until it does', default: 'false' },
  { name: 'CPL_AI_SPREAD', kind: 'number', description: 'How far apart the panel’s scores may be before it reruns', default: '1' },
  { name: 'CPL_DEMO', kind: 'boolean', description: 'Sample programs, students and essays for review; never in production', default: 'false', unsafeInProduction: (v) => (v === 'true' ? 'is on: sample data is for review copies only' : null) },
];

export interface Settings {
  readonly port: number;
  readonly origin: string;
  readonly cloud: 'gcp' | 'azure';
  readonly identity: 'entra-id' | 'google';
  readonly sis: 'banner-ethos' | 'ethos-twin' | 'form' | 'off';
  readonly aiTier: boolean;
  readonly aiSpread: number;
  readonly demo: boolean;
  readonly values: Values;
}

/** The settings, checked: an unknown choice is refused with the setting's name, never guessed. */
export async function settings(env: Readonly<Record<string, string | undefined>>, secrets: SecretSource, production: boolean): Promise<Settings> {
  const v = await load(SETTINGS, env, secrets, { production });
  const problems = [
    oneOf('CPL_CLOUD', ['gcp', 'azure'])(String(v['CPL_CLOUD'])),
    oneOf('CPL_IDENTITY', ['entra-id', 'google'])(String(v['CPL_IDENTITY'])),
    oneOf('CPL_SIS', ['banner-ethos', 'ethos-twin', 'form', 'off'])(String(v['CPL_SIS'])),
    v['CPL_IDENTITY'] === 'entra-id' && !v['CPL_IDENTITY_TENANT'] ? 'CPL_IDENTITY_TENANT is required for entra-id sign-in' : null,
  ].filter((x): x is string => !!x);
  if (problems.length) throw new Error(`the service will not start:\n- ${problems.join('\n- ')}`);
  return {
    port: Number(v['PORT']),
    origin: String(v['CPL_ORIGIN']),
    cloud: v['CPL_CLOUD'] as Settings['cloud'],
    identity: v['CPL_IDENTITY'] as Settings['identity'],
    sis: v['CPL_SIS'] as Settings['sis'],
    aiTier: v['CPL_AI_TIER'] === true,
    aiSpread: Number(v['CPL_AI_SPREAD']),
    demo: v['CPL_DEMO'] === true,
    values: v,
  };
}
