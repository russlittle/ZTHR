/**
 * Journey missing-input-where-the-amounts-and-due-dates-come-from-. Without this, or with it out of date, be told plainly and come to no harm: where the amounts and due dates come from, and how current they are
 */
import { FEE, EVALUATOR_DAYS, RETRIEVED, daysLeft } from '../parts/custom-assembly-follows-suny-policy-2023-8-cael-/index.ts';
import { checkForbids, evaluatorOf, expect, first, newStory, PEOPLE, refusal, studentOf, versions, type App, type JourneyContext } from './kit.ts';

export async function missingInputWhereTheAmountsAndDueDatesComeFrom(app: App, ctx: JourneyContext): Promise<void> {
  const before = versions(app);
  const fee = await ctx.act('see where the fee comes from', () => FEE);
  expect(fee.value === 700 && fee.sources.length > 0 && !!fee.unconfirmed, 'the amount, its source, and that its trigger is unconfirmed');
  const clock = await ctx.act('see the evaluator\'s clock and its source', () => EVALUATOR_DAYS);
  expect(clock.value === 45 && clock.sources.length > 0 && RETRIEVED === '2026-11-30', 'the 45 days, with source and how current');
  const r = first(app, (x) => x.status === 'with an evaluator');
  expect(Number.isFinite(daysLeft(r.assignment!.at, new Date())), 'days left are shown from the assignment');
  checkForbids(app, ctx, before);
}
