import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CMI5_CATEGORY, MOVEON_CATEGORY, Session, VERBS, launchUrl, sameActor, satisfied, type Actor, type Statement, type Unit } from './index.ts';

const unit: Unit = { id: 'https://learn.example.org/au/sharing-101', title: 'Sharing files safely', url: 'https://learn.example.org/sharing-101/index.html', moveOn: 'CompletedAndPassed', masteryScore: 0.8 };
const actor = { objectType: 'Agent' as const, account: { homePage: 'https://files.example.org', name: 'u-42' } };

test('the launch URL carries the cmi5 parameters', () => {
  const u = new URL(launchUrl(unit, { endpoint: 'https://lrs.example.org/xapi/', fetch: 'https://lms.example.org/fetch/abc', actor, registration: 'reg-1' }));
  assert.deepEqual([...u.searchParams.keys()].sort(), ['activityId', 'actor', 'endpoint', 'fetch', 'registration']);
  assert.deepEqual(JSON.parse(u.searchParams.get('actor')!), actor);
});

test('a session follows the cmi5 rules and the unit is satisfied only per its moveOn', () => {
  let t = Date.parse('2026-11-26T10:00:00Z');
  const s = new Session(unit, actor, 'reg-1', () => new Date(t));
  assert.throws(() => s.completed(), /initialized first/);
  s.initialized();
  assert.throws(() => s.initialized(), /once per session/);
  t += 90_000;
  const failed = s.judged(0.6);
  assert.equal(failed.verb.id, VERBS.failed);
  assert.deepEqual(failed.result, { score: { scaled: 0.6 }, success: false, duration: 'PT90S' });
  assert.throws(() => s.judged(0.9), /sent once/);
  s.completed();
  s.terminated();
  assert.throws(() => s.completed(), /ended/);
  assert.equal(satisfied(unit, s.statements, { actor, registration: 'reg-1' }), false, 'completed but not passed');
  const again = new Session(unit, actor, 'reg-1', () => new Date(t));
  again.initialized();
  const passed = again.judged(0.85);
  assert.deepEqual(passed.context.contextActivities.category.map((c) => c.id), [CMI5_CATEGORY, MOVEON_CATEGORY]);
  again.terminated();
  assert.equal(satisfied(unit, [...s.statements, ...again.statements], { actor, registration: 'reg-1' }), true);
  assert.throws(() => again.judged(2), /ended/);
  assert.equal(new Session(unit, actor, 'r', () => new Date(t)).abandoned().verb.id, VERBS.abandoned);
});

test('every statement with success or completion carries the moveOn category, whatever the unit’s moveOn (cmi5 9.6.2.2)', () => {
  const t = Date.parse('2026-11-26T10:00:00Z');
  const passedOnly: Unit = { ...unit, moveOn: 'Passed' };
  const s = new Session(passedOnly, actor, 'reg-2', () => new Date(t));
  s.initialized();
  const cats = (x: { context: { contextActivities: { category: readonly { id: string }[] } } }) => x.context.contextActivities.category.map((c) => c.id);
  assert.deepEqual(cats(s.judged(0.2)), [CMI5_CATEGORY, MOVEON_CATEGORY], 'failed has success: false');
  assert.deepEqual(cats(s.completed()), [CMI5_CATEGORY, MOVEON_CATEGORY]);
  assert.deepEqual(cats(s.terminated()), [CMI5_CATEGORY], 'other statements must not');
});

test('passed and completed are sent at most once per registration, and failed never follows passed (cmi5 9.3)', () => {
  const t = Date.parse('2026-11-26T10:00:00Z');
  const first = new Session(unit, actor, 'reg-3', () => new Date(t));
  first.initialized();
  first.judged(0.9);
  first.completed();
  first.terminated();
  const second = new Session(unit, actor, 'reg-3', () => new Date(t), first.statements);
  second.initialized();
  assert.throws(() => second.judged(0.95), /once per registration/);
  assert.throws(() => second.judged(0.1), /after passed/);
  assert.throws(() => second.completed(), /once per registration/);
  const other = new Session(unit, actor, 'reg-4', () => new Date(t), first.statements);
  other.initialized();
  assert.equal(other.judged(0.9).verb.id, VERBS.passed, 'another registration starts afresh');
});

test('only this learner’s statements in this registration satisfy a unit, whatever else the record store returns', () => {
  const t = Date.parse('2026-11-26T10:00:00Z');
  const other = { objectType: 'Agent' as const, account: { homePage: 'https://files.example.org', name: 'u-99' } };
  const elsewhere = { objectType: 'Agent' as const, account: { homePage: 'https://other.example.org', name: 'u-42' } };
  const run = (who: typeof actor, reg: string) => {
    const s = new Session(unit, who, reg, () => new Date(t));
    s.initialized();
    s.judged(0.9);
    s.completed();
    s.terminated();
    return s.statements;
  };
  const mine = { actor, registration: 'reg-5' };
  assert.equal(satisfied(unit, run(other, 'reg-5'), mine), false, 'another learner’s results never count');
  assert.equal(satisfied(unit, run(elsewhere, 'reg-5'), mine), false, 'the same name on another home page is another learner');
  assert.equal(satisfied(unit, run(actor, 'reg-6'), mine), false, 'another registration’s results never count');
  const passedOnly = new Session(unit, actor, 'reg-5', () => new Date(t));
  passedOnly.initialized();
  passedOnly.judged(0.9);
  const completedByOther = run(other, 'reg-5').filter((s) => s.verb.id === VERBS.completed);
  assert.equal(satisfied(unit, [...passedOnly.statements, ...completedByOther], mine), false, 'a mixed set cannot borrow another learner’s completion');
  assert.equal(satisfied(unit, [...run(other, 'reg-5'), ...run(actor, 'reg-5')], mine), true);
  const relabelled = run(actor, 'reg-5').map((s) => (s.verb.id === VERBS.failed || s.verb.id === VERBS.completed ? s : { ...s, verb: { id: VERBS.failed, display: { 'en-US': 'passed' as const } } }));
  assert.equal(satisfied(unit, relabelled, mine), false, 'a verb is its id, not its display text');
});

const T0 = Date.parse('2026-11-26T10:00:00Z');
const clock = (get: () => number) => () => new Date(get());

test('the category identifiers are the cmi5 ones', () => {
  assert.equal(CMI5_CATEGORY, 'https://w3id.org/xapi/cmi5/context/categories/cmi5');
  assert.equal(MOVEON_CATEGORY, 'https://w3id.org/xapi/cmi5/context/categories/moveon');
});

test('a launch URL cannot send the learner or the token to a non-http(s) target or carry credentials', () => {
  const o = { endpoint: 'https://lrs.example.org/xapi/', fetch: 'https://lms.example.org/fetch/abc', actor, registration: 'reg-1' };
  assert.throws(() => launchUrl({ ...unit, url: 'javascript:alert(1)' }, o), /unit url must be an http/);
  assert.throws(() => launchUrl({ ...unit, url: 'data:text/html,x' }, o), /unit url must be an http/);
  assert.throws(() => launchUrl(unit, { ...o, endpoint: 'ftp://lrs.example.org/' }), /endpoint must be an http/);
  assert.throws(() => launchUrl(unit, { ...o, fetch: 'file:///etc/passwd' }), /fetch must be an http/);
  assert.throws(() => launchUrl({ ...unit, url: 'https://evil.example@learn.example.org/x' }, o), /credentials/);
  assert.throws(() => launchUrl({ ...unit, url: 'https://user:pw@learn.example.org/x' }, o), /credentials/);
  const href = launchUrl({ ...unit, url: 'https://learn.example.org/a.html?endpoint=https://evil.example/&x=1' }, o);
  const u = new URL(href);
  assert.equal(u.host, 'learn.example.org');
  assert.equal(u.searchParams.get('endpoint'), o.endpoint, 'a pre-set endpoint is overwritten, not honoured');
  assert.equal(u.searchParams.get('x'), '1');
  assert.equal(u.searchParams.get('activityId'), unit.id);
  assert.equal(u.searchParams.get('registration'), 'reg-1');
  assert.equal(u.searchParams.get('fetch'), o.fetch);
  assert.equal(new URL(launchUrl({ ...unit, url: 'http://learn.example.org/a' }, o)).protocol, 'http:');
});

test('statements carry the activity, the session id and a timestamp from the clock', () => {
  let t = T0;
  const s = new Session(unit, actor, 'reg-7', clock(() => t));
  const a = s.initialized();
  t += 1000;
  const b = s.completed();
  const ext = 'https://w3id.org/xapi/cmi5/context/extensions/sessionid';
  assert.deepEqual(a.object, { id: unit.id, objectType: 'Activity' });
  assert.equal(typeof a.context.extensions[ext], 'string');
  assert.ok(a.context.extensions[ext]!.length > 8);
  assert.equal(b.context.extensions[ext], a.context.extensions[ext], 'one session id per session');
  const other = new Session(unit, actor, 'reg-7', clock(() => t));
  assert.notEqual(other.initialized().context.extensions[ext], a.context.extensions[ext]);
  assert.equal(a.timestamp, new Date(T0).toISOString());
  assert.equal(b.timestamp, new Date(T0 + 1000).toISOString());
  assert.notEqual(a.id, b.id);
});

test('the default clock is the real one', () => {
  const before = Date.now();
  const s = new Session(unit, actor, 'reg-8');
  const st = s.initialized();
  const at = Date.parse(st.timestamp);
  assert.ok(at >= before - 5 && at <= Date.now() + 5);
});

test('completed is sent once per session, with completion and the elapsed time', () => {
  let t = T0;
  const s = new Session(unit, actor, 'reg-9', clock(() => t));
  s.initialized();
  t += 12_340;
  const c = s.completed();
  assert.deepEqual(c.result, { completion: true, duration: 'PT12.34S' });
  assert.throws(() => s.completed(), { message: 'completed is sent once' });
});

test('after a judgement in the same session, a second one is refused whichever it was', () => {
  const s = new Session(unit, actor, 'reg-10', () => new Date(T0));
  s.initialized();
  const p = s.judged(0.8);
  assert.equal(p.verb.id, VERBS.passed, 'a score equal to the mastery score passes');
  assert.deepEqual(p.result, { score: { scaled: 0.8 }, success: true, duration: 'PT0S' });
  assert.throws(() => s.judged(0.1), { message: 'passed or failed is sent once' });
  const f = new Session(unit, actor, 'reg-10', () => new Date(T0));
  f.initialized();
  assert.equal(f.judged(0.79).verb.id, VERBS.failed);
  assert.throws(() => f.judged(0.9), { message: 'passed or failed is sent once' });
});

test('a scaled score must be a number from 0 to 1 inclusive', () => {
  const mk = () => {
    const s = new Session({ ...unit, masteryScore: 0 }, actor, 'reg-11', () => new Date(T0));
    s.initialized();
    return s;
  };
  for (const bad of [-0.01, -5, 1.01, 7, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    assert.throws(() => mk().judged(bad), { message: 'a scaled score is between 0 and 1' }, String(bad));
  }
  assert.equal(mk().judged(0).result?.score?.scaled, 0);
  assert.equal(mk().judged(1).result?.score?.scaled, 1);
});

test('without a mastery score a judged statement passes; with one, only a score at or above it passes', () => {
  const { masteryScore: _m, ...noMastery } = unit;
  const s = new Session(noMastery, actor, 'reg-12', () => new Date(T0));
  s.initialized();
  const p = s.judged(0);
  assert.equal(p.verb.id, VERBS.passed);
  assert.equal(p.result?.success, true);
  const f = new Session(unit, actor, 'reg-12', () => new Date(T0));
  f.initialized();
  const r = f.judged(0.5);
  assert.equal(r.result?.success, false);
  assert.equal(r.verb.id, VERBS.failed);
});

test('terminated carries the duration; once the session has ended nothing more is accepted', () => {
  let t = T0;
  const s = new Session(unit, actor, 'reg-13', clock(() => t));
  s.initialized();
  t += 5000;
  assert.deepEqual(s.terminated().result, { duration: 'PT5S' });
  for (const f of [() => s.terminated(), () => s.completed(), () => s.judged(1), () => s.abandoned()]) assert.throws(f, { message: /ended/ });
});

test('abandoned ends the session, from any state, and blocks every later statement', () => {
  let t = T0;
  const s = new Session(unit, actor, 'reg-14', clock(() => t));
  s.initialized();
  t += 2500;
  const a = s.abandoned();
  assert.deepEqual(a.result, { duration: 'PT2.5S' });
  for (const f of [() => s.terminated(), () => s.completed(), () => s.judged(1), () => s.abandoned()]) assert.throws(f, { message: 'this session has ended' });
  const never = new Session(unit, actor, 'reg-14', clock(() => t));
  assert.deepEqual(never.abandoned().result, { duration: 'PT0S' }, 'abandoned before initialized has zero duration');
  const t2 = new Session(unit, actor, 'reg-14', clock(() => t));
  t2.initialized();
  t2.terminated();
  assert.throws(() => t2.abandoned(), { message: 'this session has ended' });
});

test('history only counts for the same learner, unit and registration, and by verb id', () => {
  const run = (u: Unit, who: Actor, reg: string, score: number) => {
    const s = new Session(u, who, reg, () => new Date(T0));
    s.initialized();
    s.judged(score);
    s.completed();
    return s.statements;
  };
  const other: Actor = { objectType: 'Agent', account: { homePage: 'https://files.example.org', name: 'u-99' } };
  const otherUnit: Unit = { ...unit, id: 'https://learn.example.org/au/other' };
  const mk = (h: readonly Statement[]) => {
    const s = new Session(unit, actor, 'reg-15', () => new Date(T0), h);
    s.initialized();
    return s;
  };
  assert.equal(mk(run(otherUnit, actor, 'reg-15', 0.9)).judged(0.9).verb.id, VERBS.passed, 'another unit');
  assert.equal(mk(run(unit, other, 'reg-15', 0.9)).judged(0.9).verb.id, VERBS.passed, 'another learner');
  assert.doesNotThrow(() => mk(run(unit, other, 'reg-15', 0.9)).completed());
  const mine = run(unit, actor, 'reg-15', 0.9);
  assert.throws(() => mk(mine).judged(0.9), /once per registration/);
  const failedOnly = run(unit, actor, 'reg-15', 0.1).filter((s) => s.verb.id !== VERBS.completed);
  const s2 = mk(failedOnly);
  assert.equal(s2.judged(0.95).verb.id, VERBS.passed, 'an earlier failed never blocks passed');
  assert.equal(mk(failedOnly).completed().verb.id, VERBS.completed, 'an earlier failed does not block completed');
  const passedOnly = mine.filter((s) => s.verb.id === VERBS.passed);
  assert.equal(mk(passedOnly).completed().verb.id, VERBS.completed, 'an earlier passed does not block completed');
  const completedOnly = mine.filter((s) => s.verb.id === VERBS.completed);
  assert.equal(mk(completedOnly).judged(0.9).verb.id, VERBS.passed, 'an earlier completed does not block passed');
  assert.equal(mk([{} as Statement, { ...mine[0]!, actor: undefined } as unknown as Statement]).judged(0.9).verb.id, VERBS.passed, 'malformed history is ignored');
});

test('actors are the same only on the same account, and an actor without an account is nobody', () => {
  const a: Actor = actor;
  assert.equal(sameActor(a, { ...a, account: { ...a.account } }), true);
  assert.equal(sameActor(a, { ...a, account: { homePage: a.account.homePage, name: 'x' } }), false);
  assert.equal(sameActor(a, { ...a, account: { homePage: 'https://x.example', name: a.account.name } }), false);
  const mbox = { objectType: 'Agent', mbox: 'mailto:a@example.org' } as unknown as Actor;
  const mbox2 = { objectType: 'Agent', mbox: 'mailto:b@example.org' } as unknown as Actor;
  assert.equal(sameActor(mbox, mbox2), false, 'two account-less actors are not the same learner');
  assert.equal(sameActor(mbox, mbox), false);
  assert.equal(sameActor(a, mbox), false);
  assert.equal(sameActor(mbox, a), false);
});

test('satisfied follows each moveOn setting, with waived satisfying any of them, and ignores malformed statements', () => {
  const st = (verb: keyof typeof VERBS, over: Partial<Record<'object' | 'context' | 'verb' | 'actor', unknown>> = {}) =>
    ({ id: 'x', actor, verb: { id: VERBS[verb], display: { 'en-US': verb } }, object: { id: unit.id, objectType: 'Activity' }, context: { registration: 'r' }, ...over }) as unknown as Statement;
  const who = { actor, registration: 'r' };
  const ok = (moveOn: Unit['moveOn'], ...verbs: (keyof typeof VERBS)[]) => satisfied({ ...unit, moveOn }, verbs.map((v) => st(v)), who);
  assert.equal(ok('Passed', 'passed'), true);
  assert.equal(ok('Passed', 'completed'), false);
  assert.equal(ok('Passed', 'waived'), true);
  assert.equal(ok('Completed', 'completed'), true);
  assert.equal(ok('Completed', 'passed'), false);
  assert.equal(ok('Completed', 'waived'), true);
  assert.equal(ok('CompletedAndPassed', 'passed'), false);
  assert.equal(ok('CompletedAndPassed', 'completed'), false);
  assert.equal(ok('CompletedAndPassed', 'passed', 'completed'), true);
  assert.equal(ok('CompletedAndPassed', 'waived'), true);
  assert.equal(ok('CompletedOrPassed'), false);
  assert.equal(ok('CompletedOrPassed', 'passed'), true);
  assert.equal(ok('CompletedOrPassed', 'completed'), true);
  assert.equal(ok('CompletedOrPassed', 'failed'), false);
  assert.equal(ok('NotApplicable'), true);
  assert.equal(ok('Passed', 'failed', 'launched', 'initialized', 'terminated', 'abandoned'), false);
  const bad = [st('passed', { object: undefined }), st('passed', { context: undefined }), st('passed', { verb: undefined }), st('passed', { actor: undefined }), st('passed', { actor: { objectType: 'Agent' } }), st('passed', { object: { id: 'other' } }), st('passed', { context: { registration: 'zz' } })];
  assert.equal(satisfied({ ...unit, moveOn: 'Passed' }, bad, who), false);
  assert.equal(satisfied({ ...unit, moveOn: 'Passed' }, [...bad, st('passed')], who), true);
});
