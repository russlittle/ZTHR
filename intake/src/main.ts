/**
 * Starts the intake receiver. Every form under intent/factory/walks/<product>/intake/form.json is served; its
 * files and replies go to the bucket under <form>/files/ and <form>/replies/.
 *
 *   INTAKE_STORE=gcs INTAKE_BUCKET=<bucket>    Cloud Storage, with the service account Cloud Run gives it
 *   INTAKE_STORE=disk INTAKE_DIR=<dir>          a local folder, for trying it out
 *   INTAKE_ORIGINS=https://zthr.ai              pages allowed to send here, comma separated
 *   FIREBASE_PROJECT=zthr-ai                    whose sign-ins and invitations open the model reader (default zthr-ai)
 *
 * The settings are declared in settings.ts (the config block): a missing, malformed or, with NODE_ENV=production,
 * unsafe setting stops it before it listens, naming the setting.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { checkIntake, type IntakeDef } from '../../intent/blocks/factory-intake/index.ts';
import { diskObjects, type ObjectStore } from '../../intent/blocks/objects/index.ts';
import { Drain } from '../../intent/blocks/health/index.ts';
import { Logger } from '../../intent/blocks/observe/index.ts';
import { gcsObjects } from '../../files/src/gcs.ts';
import { handler, type FormStores } from './server.ts';
import { InviteGate } from './invite.ts';
import { settings } from './settings.ts';

const s = await settings(process.env, process.env['NODE_ENV'] === 'production');
const log = new Logger();
const walks = resolve(import.meta.dirname, '../../intent/factory/walks');
const store = (prefix: string): ObjectStore => (s.store === 'gcs' ? gcsObjects({ bucket: s.bucket!, prefix }) : diskObjects(join(s.dir, prefix)));

const forms = new Map<string, FormStores>();
for (const p of readdirSync(walks)) {
  const f = join(walks, p, 'intake', 'form.json');
  if (!existsSync(f)) continue;
  const def = JSON.parse(readFileSync(f, 'utf8')) as IntakeDef;
  const problems = checkIntake(def);
  if (problems.length) throw new Error(`${f} is not ready: ${problems.join('; ')}`);
  forms.set(def.id, { def, files: store(`${def.id}/files/`), replies: store(`${def.id}/replies/`) });
}
const drain = new Drain();
// The model reader opens only to invited people: the same invitations, in the same Firestore, as the studio's door.
const gate = new InviteGate({ project: process.env['FIREBASE_PROJECT'] || 'zthr-ai' });
const server = createServer(handler({ forms, origins: s.origins, proxyHops: s.proxyHops, log, drain, revision: s.revision, gate }));
server.listen(s.port, () => log.info(`intake receiving ${[...forms.keys()].join(', ')} on ${s.port} for ${s.origins.join(', ')}`, { forms: [...forms.keys()], store: s.store, revision: s.revision }));
// Cloud Run sends SIGTERM and allows ten seconds: stop taking work, let what is in flight finish, then stop.
process.once('SIGTERM', () => {
  void drain.stop(8000).then((cut) => {
    log.info('intake stopping', { cutOff: cut });
    server.close();
    process.exit(0);
  });
});
