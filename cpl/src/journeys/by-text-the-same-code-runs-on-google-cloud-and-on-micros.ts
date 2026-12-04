/**
 * Journey by-text-the-same-code-runs-on-google-cloud-and-on-micros. From the message alone: The same code runs on Google Cloud and on Microsoft Azure, with Entra ID sign-in, Outlook and Teams notices, Word and PDF forms, Azure or Google model seats, and Banner as the student information system
 */
import { walkAs } from './walks.ts';
import type { App, JourneyContext } from './kit.ts';

export async function byTextTheSameCodeRunsOnGoogleCloudAndOnMicros(app: App, ctx: JourneyContext): Promise<void> {
  await walkAs('the-same-code-runs-on-google-cloud-and-on-mic', 'by-text', app, ctx);
}
