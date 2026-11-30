/**
 * Journey returning-the-tool-produces-every-form-needed-to-process. As someone who does this often, quickly: The tool produces every form needed to process an award: the student request, the evaluator report, the committee decision, the award notice with the transfer notice, the fee notice, the appeal form and the registrar record
 */
import { walkAs } from './walks.ts';
import type { App, JourneyContext } from './kit.ts';

export async function returningTheToolProducesEveryFormNeededToProcess(app: App, ctx: JourneyContext): Promise<void> {
  await walkAs('the-tool-produces-every-form-needed-to-proce', 'returning', app, ctx);
}
