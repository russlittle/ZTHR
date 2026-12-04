/**
 * Journey missing-input-access-to-the-outside-service-under-its-ow. Without this, or with it out of date, be told plainly and come to no harm: access to the outside service, under its own credentials, never in the app
 */
import { envSecrets } from '../../../intent/blocks/config/index.ts';
import { settings, SETTINGS } from '../app/settings.ts';
import { checkForbids, expect, refusal, type App, type JourneyContext } from './kit.ts';

export async function missingInputAccessToTheOutsideServiceUnderItsOw(app: App, ctx: JourneyContext): Promise<void> {
  const secret = await ctx.act('see which settings are credentials', () => SETTINGS.filter((s) => s.secret));
  expect(secret.length > 0 && secret.every((s) => !s.default), 'credentials are held by the secret store, never written in the app');
  const env = { CPL_ORIGIN: 'https://cpl.sunyempire.edu', CPL_IDENTITY_TENANT: 'sunyempire', CPL_IDENTITY_CLIENT_ID: 'cpl' };
  const why = await ctx.act('start it with no credential', () => refusal(() => settings(env, envSecrets(env), true)));
  expect(!!why && /CPL_IDENTITY_CLIENT_SECRET is required/.test(why), 'told plainly which credential is missing; it does not start');
  expect(!app.entries().some((e) => e.action === 'ai.review' && e.detail?.['identityFieldsSent'] !== 0), 'and the outside service never gets a student record');
  checkForbids(app, ctx);
}
