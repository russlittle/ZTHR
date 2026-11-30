/**
 * Journey refusal-the-registrar-records-credit-the-committee-has-n. Try to make this happen, and be refused plainly: the registrar records credit the committee has not awarded.
 */
import { checkForbids, evaluatorOf, expect, first, newStory, PEOPLE, refusal, studentOf, versions, type App, type JourneyContext } from './kit.ts';

export async function refusalTheRegistrarRecordsCreditTheCommitteeHasN(app: App, ctx: JourneyContext): Promise<void> {
  const before = versions(app);
  const why = await ctx.act('key in credit not awarded', () => refusal(() => app.markKeyed(PEOPLE.registrar, first(app, (x) => x.status === 'with the committee').id)));
  expect(!!why, 'it was refused');
  checkForbids(app, ctx, before);
}
