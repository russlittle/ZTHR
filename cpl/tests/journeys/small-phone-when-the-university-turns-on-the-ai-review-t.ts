// Skeleton for the gauge "small-phone-when-the-university-turns-on-the-ai-review-t". It exports nothing on purpose: a gauge with no implementation is
// reported unknown by the factory, never passed. Build it, then export it from the journeys index.
//
// import type { JourneyContext } from '@zthr/intent';
//
// export async function smallPhoneWhenTheUniversityTurnsOnTheAiReviewT(app: App, ctx: JourneyContext) {
//   // Goal: One-handed, on a small phone, on a slow connection: When the university turns on the AI review tier, the essay is stripped of identifying details by plain code, decomposed by three models from different families, aligned with program and course outcomes, and scored against the rubric
//   // Walk it as the student on a small phone would, calling ctx.act() for every visible step (budget 5 actions, 3000 ms).
//   ctx.forbid("a message is sent during quiet hours", /* did it happen? */);
//   ctx.forbid("a message is sent to someone who has not agreed to be contacted", /* did it happen? */);
//   ctx.forbid("financial details are shown to anyone the student has not allowed", /* did it happen? */);
//   ctx.forbid("staff see anything the student has not chosen to share", /* did it happen? */);
//   ctx.forbid("something that cannot be undone happens without the student confirming it", /* did it happen? */);
//   ctx.forbid("the AI review awards credit, or any award is made without a person deciding it.", /* did it happen? */);
//   ctx.forbid("evaluators pull up a student they are not assigned to.", /* did it happen? */);
//   ctx.forbid("Office of Prior Learning staff change an evaluator's scores or a committee decision.", /* did it happen? */);
//   ctx.forbid("continuing education program staff see an essay outside their own program.", /* did it happen? */);
//   ctx.forbid("the registrar records credit the committee has not awarded.", /* did it happen? */);
//   ctx.forbid("auditors change any record they review.", /* did it happen? */);
//   ctx.forbid("information technology staff read essays or evidence while moving records.", /* did it happen? */);
//   ctx.forbid("staff who see this information see a request they are not assigned to.", /* did it happen? */);
//   ctx.forbid("faculty staff see a student's identity before their blind score is recorded.", /* did it happen? */);
//   ctx.forbid("a recommendation, or any version of one, is deleted", /* did it happen? */);
// }
