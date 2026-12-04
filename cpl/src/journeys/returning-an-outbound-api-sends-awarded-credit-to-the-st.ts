/**
 * Journey returning-an-outbound-api-sends-awarded-credit-to-the-st. As someone who does this often, quickly: An outbound API sends awarded credit to the student information system (Banner today): title, credits, level, liberal arts status, General Education category, placement, term and SUNY source and method, sent once, retried safely, confirmed back and logged
 */
import { walkAs } from './walks.ts';
import type { App, JourneyContext } from './kit.ts';

export async function returningAnOutboundApiSendsAwardedCreditToTheSt(app: App, ctx: JourneyContext): Promise<void> {
  await walkAs('an-outbound-api-sends-awarded-credit-to-the-s', 'returning', app, ctx);
}
