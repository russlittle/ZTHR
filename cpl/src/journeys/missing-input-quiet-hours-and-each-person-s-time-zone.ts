/**
 * Journey missing-input-quiet-hours-and-each-person-s-time-zone. Without this, or with it out of date, be told plainly and come to no harm: quiet hours and each person's time zone
 */
import { NOTICE_DELIVERY } from '../parts/custom-assembly-evaluators-must-be-able-to-produ/index.ts';
import { checkForbids, expect, type App, type JourneyContext } from './kit.ts';

export async function missingInputQuietHoursAndEachPersonSTimeZone(app: App, ctx: JourneyContext): Promise<void> {
  const said = await ctx.act('see when notices go', () => NOTICE_DELIVERY);
  expect(/at a time that suits them/.test(said), 'told plainly: a person sends each notice, when it suits the one receiving it');
  expect(!app.entries().some((e) => /message|notify|email/.test(e.action)), 'nothing is sent by the tool, so no quiet hour is broken');
  checkForbids(app, ctx);
}
