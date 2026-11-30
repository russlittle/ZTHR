/**
 * Journey first-time-the-faculty-committee-approves-changes-or-dec. For the first time, with no help: The faculty committee approves, changes or declines recommendations and packages, one or many at a time, sets level, liberal arts status, General Education status and placement in the degree, and the reasons are kept
 */
import { checkForbids, evaluatorOf, expect, first, newStory, PEOPLE, refusal, studentOf, versions, type App, type JourneyContext } from './kit.ts';

export async function firstTimeTheFacultyCommitteeApprovesChangesOrDec(app: App, ctx: JourneyContext): Promise<void> {
  const before = versions(app);
  const q = await ctx.act('open the committee queue', () => app.queue());
  expect(q.length > 0, 'reports are waiting');
  const [a, ...rest] = q;
  await ctx.act('change one: level and liberal arts, with the reason', () => app.decide(PEOPLE.committee, a!.summary.request, 'change', 'Advanced learning shown in the cited passages (sample).', { level: 'advanced', liberalArts: false, placement: 'Concentration' }));
  if (rest.length) await ctx.act('approve the rest at once', () => app.batchApprove(PEOPLE.committee, rest.map((x) => x.summary.request), 'Meets the outcomes (sample).'));
  const d = app.req(a!.summary.request).decision!;
  expect(d.reason && d.by === PEOPLE.committee.id && d.level === 'advanced', 'the decision keeps the reason and who decided');
  checkForbids(app, ctx, before);
}
