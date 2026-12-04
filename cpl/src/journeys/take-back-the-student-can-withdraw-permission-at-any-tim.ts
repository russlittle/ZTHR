/**
 * Journey take-back-the-student-can-withdraw-permission-at-any-tim. Take it back, and see the change hold at once: the student can withdraw permission at any time, and staff stop seeing it at once
 */
import { checkForbids, evaluatorOf, expect, first, newStory, PEOPLE, refusal, studentOf, versions, type App, type JourneyContext } from './kit.ts';

export async function takeBackTheStudentCanWithdrawPermissionAtAnyTim(app: App, ctx: JourneyContext): Promise<void> {
  const before = versions(app);
  const r = first(app, (x) => x.status === 'with an evaluator');
  const ev = evaluatorOf(app, r);
  await ctx.act('withdraw, confirming it', () => app.withdraw(studentOf(app, r), r.id, 'I want to wait a term (sample).', true));
  const why = await ctx.act('the evaluator tries to open it', () => refusal(() => app.blindView(ev, r.id)));
  expect(!!why && /withdrew/.test(why), 'staff stop seeing it at once');
  expect(!app.visible(ev).some((x) => x.id === r.id), 'it is gone from their list');
  checkForbids(app, ctx, before);
}
