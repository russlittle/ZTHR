/**
 * Journey first-time-three-models-from-different-families-deconstr. For the first time, with no help: Three models from different families deconstruct the essay and three review it, cheap by default and upgradeable seat by seat
 */
import { walkAs } from './walks.ts';
import type { App, JourneyContext } from './kit.ts';

export async function firstTimeThreeModelsFromDifferentFamiliesDeconstr(app: App, ctx: JourneyContext): Promise<void> {
  await walkAs('three-models-from-different-families-deconstr', 'first-time', app, ctx);
}
