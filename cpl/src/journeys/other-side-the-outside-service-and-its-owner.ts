/**
 * Journey other-side-the-outside-service-and-its-owner. As the outside service and its owner: An AI fairness view: the same essay with only its identifying details changed must score the same, checked by plain code on every request and shown; award rates and AI–evaluator agreement across groups of students, with small groups hidden; anything outside the agreed tolerance is flagged to the Office of Prior Learning.
 */
import { disclosures, modelCalls, reprove } from '../parts/custom-assembly-a-ferpa-view-for-the-auditor-and/index.ts';
import { checkForbids, evaluatorOf, expect, first, newStory, PEOPLE, refusal, studentOf, versions, type App, type JourneyContext } from './kit.ts';

export async function otherSideTheOutsideServiceAndItsOwner(app: App, ctx: JourneyContext): Promise<void> {
  const before = versions(app);
  const done = await ctx.act('see the counterfactual checks', () => app.db.requests.filter((r) => r.counterfactual));
  expect(done.length > 0 && done.every((r) => r.counterfactual!.steady), 'the same essay with only identity changed scores the same');
  const calls = modelCalls(app.entries());
  expect(calls.every((c) => c.identityFieldsSent === 0), 'the outside service received only de-identified passages');
  checkForbids(app, ctx, before);
}
