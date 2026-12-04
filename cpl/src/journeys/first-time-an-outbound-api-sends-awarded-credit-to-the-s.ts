/**
 * Journey first-time-an-outbound-api-sends-awarded-credit-to-the-s. For the first time, with no help: An outbound API sends awarded credit to the student information system (Banner today): title, credits, level, liberal arts status, General Education category, placement, term and SUNY source and method, sent once, retried safely, confirmed back and logged
 */
import { walkAs } from './walks.ts';
import type { App, JourneyContext } from './kit.ts';

export async function firstTimeAnOutboundApiSendsAwardedCreditToTheS(app: App, ctx: JourneyContext): Promise<void> {
  await walkAs('an-outbound-api-sends-awarded-credit-to-the-s', 'first-time', app, ctx);
}
