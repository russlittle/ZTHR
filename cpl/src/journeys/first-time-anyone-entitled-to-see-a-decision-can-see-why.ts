/**
 * Journey first-time-anyone-entitled-to-see-a-decision-can-see-why. For the first time, with no help: Anyone entitled to see a decision can see why every number is what it is
 */
import { walkAs } from './walks.ts';
import type { App, JourneyContext } from './kit.ts';

export async function firstTimeAnyoneEntitledToSeeADecisionCanSeeWhy(app: App, ctx: JourneyContext): Promise<void> {
  await walkAs('anyone-entitled-to-see-a-decision-can-see-why', 'first-time', app, ctx);
}
