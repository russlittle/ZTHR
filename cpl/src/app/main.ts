/** Starts the product from its environment. Nothing starts while a setting is missing or unsafe. */
import { envSecrets } from '../../../intent/blocks/config/index.ts';
import { App } from './app.ts';
import { ethosTwinPart } from './ethos-twin.ts';
import { serve } from './server.ts';
import { settings } from './settings.ts';

const s = await settings(process.env, envSecrets(process.env), process.env['NODE_ENV'] === 'production');
const app = new App(process.env['CPL_VERSION'] ?? 'dev');
if (s.sis === 'ethos-twin') app.register(ethosTwinPart().part);
serve(app, s.port);
process.stdout.write(`${JSON.stringify({ msg: 'listening', port: s.port, cloud: s.cloud, identity: s.identity, sis: s.sis, aiTier: s.aiTier })}\n`);
