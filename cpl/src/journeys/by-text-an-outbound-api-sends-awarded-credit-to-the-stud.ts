/**
 * Journey by-text-an-outbound-api-sends-awarded-credit-to-the-stud. From the message alone: An outbound API sends awarded credit to the student information system (Banner today): title, credits, level, liberal arts status, General Education category, placement, term and SUNY source and method, sent once, retried safely, confirmed back and logged
 */
import { walkAs } from './walks.ts';
import type { App, JourneyContext } from './kit.ts';

export async function byTextAnOutboundApiSendsAwardedCreditToTheStud(app: App, ctx: JourneyContext): Promise<void> {
  await walkAs('an-outbound-api-sends-awarded-credit-to-the-s', 'by-text', app, ctx);
}
