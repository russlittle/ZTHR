/**
 * Starts the intake receiver. Every form under intent/factory/walks/<product>/intake/form.json is served; its
 * files and replies go to the bucket under <form>/files/ and <form>/replies/.
 *
 *   INTAKE_STORE=gcs INTAKE_BUCKET=<bucket>    Cloud Storage, with the service account Cloud Run gives it
 *   INTAKE_STORE=disk INTAKE_DIR=<dir>          a local folder, for trying it out
 *   INTAKE_ORIGINS=https://zthr.ai              pages allowed to send here, comma separated
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { checkIntake, type IntakeDef } from '../../intent/blocks/factory-intake/index.ts';
import { diskObjects, type ObjectStore } from '../../intent/blocks/objects/index.ts';
import { gcsObjects } from '../../files/src/gcs.ts';
import { handler, type FormStores } from './server.ts';

const env = process.env;
const walks = resolve(import.meta.dirname, '../../intent/factory/walks');
const store = (prefix: string): ObjectStore => {
  if (env['INTAKE_STORE'] === 'gcs') return gcsObjects({ bucket: env['INTAKE_BUCKET']!, prefix });
  return diskObjects(join(env['INTAKE_DIR'] ?? '/tmp/intake', prefix));
};
if (env['INTAKE_STORE'] === 'gcs' && !env['INTAKE_BUCKET']) throw new Error('INTAKE_BUCKET is needed with INTAKE_STORE=gcs');

const forms = new Map<string, FormStores>();
for (const p of readdirSync(walks)) {
  const f = join(walks, p, 'intake', 'form.json');
  if (!existsSync(f)) continue;
  const def = JSON.parse(readFileSync(f, 'utf8')) as IntakeDef;
  const problems = checkIntake(def);
  if (problems.length) throw new Error(`${f} is not ready: ${problems.join('; ')}`);
  forms.set(def.id, { def, files: store(`${def.id}/files/`), replies: store(`${def.id}/replies/`) });
}
const origins = (env['INTAKE_ORIGINS'] ?? 'https://zthr.ai').split(',').map((s) => s.trim()).filter(Boolean);
const port = Number(env['PORT'] ?? 8080);
createServer(handler({ forms, origins, proxyHops: Number(env['INTAKE_PROXY_HOPS'] ?? 1) })).listen(port, () => console.log(JSON.stringify({ severity: 'INFO', message: `intake receiving ${[...forms.keys()].join(', ')} on ${port} for ${origins.join(', ')}` })));
