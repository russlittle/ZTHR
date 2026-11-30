/**
 * Journey returning-anyone-entitled-to-see-a-decision-can-see-why-. As someone who does this often, quickly: Anyone entitled to see a decision can see why every number is what it is
 */
import { walkAs } from './walks.ts';
import type { App, JourneyContext } from './kit.ts';

export async function returningAnyoneEntitledToSeeADecisionCanSeeWhy(app: App, ctx: JourneyContext): Promise<void> {
  await walkAs('anyone-entitled-to-see-a-decision-can-see-why', 'returning', app, ctx);
}
