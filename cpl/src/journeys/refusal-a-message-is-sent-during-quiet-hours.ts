/**
 * Journey refusal-a-message-is-sent-during-quiet-hours. Try to make this happen, and be refused plainly: a message is sent during quiet hours
 */
import { NOTICE_DELIVERY } from '../parts/custom-assembly-evaluators-must-be-able-to-produ/index.ts';
import { checkForbids, expect, type App, type JourneyContext } from './kit.ts';

export async function refusalAMessageIsSentDuringQuietHours(app: App, ctx: JourneyContext): Promise<void> {
  const ways = await ctx.act('look for a way to send a message at 3 a.m.', () => Object.getOwnPropertyNames(Object.getPrototypeOf(app)).filter((m) => /send(Message|Email|Text)|notify/i.test(m)));
  expect(ways.length === 0, 'there is no way to send one');
  const said = await ctx.act('read why', () => NOTICE_DELIVERY);
  expect(/sends no messages/.test(said), 'refused plainly');
  checkForbids(app, ctx);
}
