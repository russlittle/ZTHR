/**
 * Journey returning-the-yearly-suny-credit-for-prior-learning-inve. As someone who does this often, quickly: The yearly SUNY credit for prior learning inventory is produced from the system
 */
import { walkAs } from './walks.ts';
import type { App, JourneyContext } from './kit.ts';

export async function returningTheYearlySunyCreditForPriorLearningInve(app: App, ctx: JourneyContext): Promise<void> {
  await walkAs('the-yearly-suny-credit-for-prior-learning-inv', 'returning', app, ctx);
}
