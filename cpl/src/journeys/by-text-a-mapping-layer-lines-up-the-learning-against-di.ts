/**
 * Journey by-text-a-mapping-layer-lines-up-the-learning-against-di. From the message alone: A mapping layer lines up the learning against different programs and courses side by side, showing the outcomes each piece of learning meets and the gaps it leaves
 */
import { byText } from './walks.ts';
import { returningAMappingLayerLinesUpTheLearningAgainst } from './returning-a-mapping-layer-lines-up-the-learning-against-.ts';
import type { App, JourneyContext } from './kit.ts';

export async function byTextAMappingLayerLinesUpTheLearningAgainstDi(app: App, ctx: JourneyContext): Promise<void> {
  await byText(app, ctx, returningAMappingLayerLinesUpTheLearningAgainst);
}
