/**
 * Journey first-time-a-mapping-layer-lines-up-the-learning-against. For the first time, with no help: A mapping layer lines up the learning against different programs and courses side by side, showing the outcomes each piece of learning meets and the gaps it leaves
 */
import { checkForbids, evaluatorOf, expect, first, newStory, PEOPLE, refusal, studentOf, versions, type App, type JourneyContext } from './kit.ts';

export async function firstTimeAMappingLayerLinesUpTheLearningAgainst(app: App, ctx: JourneyContext): Promise<void> {
  const before = versions(app);
  const r = await newStory(app, ctx);
  const l = await ctx.act('see where the learning fits, side by side', () => app.layers(r.id));
  expect(l.fits.length === 2, 'two courses side by side');
  expect(l.fits.every((f) => f.met.length + f.gaps.length > 0), 'each course shows outcomes met and gaps');
  expect(l.fits.some((f) => f.met.length > 0), 'some outcome is met');
  expect(l.fits.flatMap((f) => f.met).every((m) => m.passages.every((n) => l.passages.find((p) => p.n === n)?.tag !== 'experience')), 'only learning meets an outcome');
  checkForbids(app, ctx, before);
}
