/**
 * Journey other-side-registrar-and-the-student-information-system. As registrar and the student information system: evaluators must be able to produce the forms for the next step, including a signed form for the registrar's office when Banner is not connected.
 */
import { checkForbids, evaluatorOf, expect, first, newStory, PEOPLE, refusal, studentOf, versions, type App, type JourneyContext } from './kit.ts';

export async function otherSideRegistrarAndTheStudentInformationSystem(app: App, ctx: JourneyContext): Promise<void> {
  const before = versions(app);
  const r = first(app, (x) => !!x.award && !x.keyed);
  const f = await ctx.act('open the registrar form', () => app.registrar(r.id));
  expect(f.form.fields.length >= 11 && f.form.signatures.length === 2 && f.banner.key.startsWith('cpl-award-'), 'every field, signatures, and the record Banner would get');
  await ctx.act('mark it keyed', () => app.markKeyed(PEOPLE.registrar, r.id));
  expect(!!app.req(r.id).keyed, 'confirmed back');
  checkForbids(app, ctx, before);
}
