/**
 * Journey by-text-three-models-from-different-families-deconstruct. From the message alone: Three models from different families deconstruct the essay and three review it, cheap by default and upgradeable seat by seat
 */
import { walkAs } from './walks.ts';
import type { App, JourneyContext } from './kit.ts';

export async function byTextThreeModelsFromDifferentFamiliesDeconstruct(app: App, ctx: JourneyContext): Promise<void> {
  await walkAs('three-models-from-different-families-deconstr', 'by-text', app, ctx);
}
