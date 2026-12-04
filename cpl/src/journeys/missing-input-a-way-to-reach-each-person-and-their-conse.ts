/**
 * Journey missing-input-a-way-to-reach-each-person-and-their-conse. Without this, or with it out of date, be told plainly and come to no harm: a way to reach each person, and their consent to be contacted
 */
import { NOTICE_DELIVERY, noticeDocx } from '../parts/custom-assembly-evaluators-must-be-able-to-produ/index.ts';
import { checkForbids, expect, first, versions, type App, type JourneyContext } from './kit.ts';

export async function missingInputAWayToReachEachPersonAndTheirConse(app: App, ctx: JourneyContext): Promise<void> {
  const before = versions(app);
  const r = first(app, (x) => !!x.award);
  const said = await ctx.act('see how notices reach people', () => NOTICE_DELIVERY);
  expect(/sends no messages/.test(said) && /agreed to be contacted/.test(said), 'told plainly: no message goes out without a person and consent');
  const doc = await ctx.act('produce the award notice for a person to send', () => noticeDocx({ kind: 'award', request: r.id, to: app.student(r.student).name, lines: [], body: [] }, new Date()));
  expect(doc[0] === 0x50 && !app.entries().some((e) => /message|notify|email/.test(e.action)), 'a document, and nothing sent');
  checkForbids(app, ctx, before);
}
