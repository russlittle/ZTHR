/**
 * Journey refusal-something-that-cannot-be-undone-happens-without-. Try to make this happen, and be refused plainly: something that cannot be undone happens without the person confirming it
 */
import { checkForbids, evaluatorOf, expect, first, newStory, PEOPLE, refusal, studentOf, versions, type App, type JourneyContext } from './kit.ts';

export async function refusalSomethingThatCannotBeUndoneHappensWithout(app: App, ctx: JourneyContext): Promise<void> {
  const before = versions(app);
  const why = await ctx.act('withdraw without confirming', () => refusal(() => (() => { const r = first(app, (x) => x.status === 'with the mentor'); return app.withdraw(studentOf(app, r), r.id, 'x', false); })()));
  expect(!!why, 'it was refused');
  checkForbids(app, ctx, before);
}
