/**
 * Journey returning-a-mapping-layer-lines-up-the-learning-against-. As someone who does this often, quickly: A mapping layer lines up the learning against different programs and courses side by side, showing the outcomes each piece of learning meets and the gaps it leaves
 */
import { checkForbids, evaluatorOf, expect, first, newStory, PEOPLE, refusal, studentOf, versions, type App, type JourneyContext } from './kit.ts';

export async function returningAMappingLayerLinesUpTheLearningAgainst(app: App, ctx: JourneyContext): Promise<void> {
  const before = versions(app);
  const r = first(app, (x) => !!x.passages && x.courses.length > 1);
  const l = await ctx.act('open the mapping', () => app.layers(r.id));
  expect(l.fits.length === r.courses.length, 'every chosen course is mapped');
  checkForbids(app, ctx, before);
}
