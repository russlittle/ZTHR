/**
 * Journey refusal-a-message-is-sent-to-someone-who-has-not-agreed-. Try to make this happen, and be refused plainly: a message is sent to someone who has not agreed to be contacted
 */
import { checkForbids, evaluatorOf, expect, first, newStory, PEOPLE, refusal, studentOf, versions, type App, type JourneyContext } from './kit.ts';

export async function refusalAMessageIsSentToSomeoneWhoHasNotAgreed(app: App, ctx: JourneyContext): Promise<void> {
  const before = versions(app);
  const why = await ctx.act('look for a way to message a student who has not agreed', () => refusal(() => { if (!('sendMessage' in app)) throw new Error('this copy sends no messages; notices go only to people who agreed'); }));
  expect(!!why, 'it was refused');
  checkForbids(app, ctx, before);
}
