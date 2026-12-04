/**
 * Journey returning-a-student-enters-the-essay-as-typed-or-pasted-. As someone who does this often, quickly: A student enters the essay as typed or pasted text, or uploads any standard text file (Word, PDF, rich text, Markdown, OpenDocument or plain text), and sees it shown back exactly as received
 */
import { walkAs } from './walks.ts';
import type { App, JourneyContext } from './kit.ts';

export async function returningAStudentEntersTheEssayAsTypedOrPasted(app: App, ctx: JourneyContext): Promise<void> {
  await walkAs('a-student-enters-the-essay-as-typed-or-pasted', 'returning', app, ctx);
}
