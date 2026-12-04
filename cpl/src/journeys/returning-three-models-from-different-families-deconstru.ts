/**
 * Journey returning-three-models-from-different-families-deconstru. As someone who does this often, quickly: Three models from different families deconstruct the essay and three review it, cheap by default and upgradeable seat by seat
 */
import { walkAs } from './walks.ts';
import type { App, JourneyContext } from './kit.ts';

export async function returningThreeModelsFromDifferentFamiliesDeconstru(app: App, ctx: JourneyContext): Promise<void> {
  await walkAs('three-models-from-different-families-deconstr', 'returning', app, ctx);
}
