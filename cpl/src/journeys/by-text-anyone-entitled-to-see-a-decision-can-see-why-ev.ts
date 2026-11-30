/**
 * Journey by-text-anyone-entitled-to-see-a-decision-can-see-why-ev. From the message alone: Anyone entitled to see a decision can see why every number is what it is
 */
import { walkAs } from './walks.ts';
import type { App, JourneyContext } from './kit.ts';

export async function byTextAnyoneEntitledToSeeADecisionCanSeeWhyEv(app: App, ctx: JourneyContext): Promise<void> {
  await walkAs('anyone-entitled-to-see-a-decision-can-see-why', 'by-text', app, ctx);
}
