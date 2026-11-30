import assert from 'node:assert/strict';
import { test } from 'node:test';
import { KeyReused, memoryStore } from '../idempotency/index.ts';
import { EgressTwin, routedEgress } from '../outbound/index.ts';
import { signature } from '../webhooks/index.ts';
import { type Adapter, type Award, type Confirmation, memoryKeyValue, type Receipt, AWARD_FIELDS, AwardInvalid, ConfirmRefused, checkAward, DEFAULT_FIELDS, ethosAdapter, FileExport, getPath, mapAward, MockSis, registrarForm, retryableStatus, SendFailed, type SendLog, SisConnector, webhookAdapter } from './index.ts';

const award: Award = { id: 'A-17', student: 'S0001', title: 'Managerial Accounting', credits: 4, level: 'advanced', liberalArts: false, genEd: 'MATH', placement: 'concentration', term: '2026FA', source: 'CPL-IND', method: 'ESSAY-INT' };
const T0 = 1_780_000_000_000;
const HOST = 'sis.example.edu';
const URL_ = `https://${HOST}/api/credit-awards`;
const allow = { [HOST]: { purposes: ['sis.award'] } };

function rig(o: { secret?: string; adapter?: (egress: ReturnType<typeof routedEgress>, now: () => number) => Adapter; connector?: object } = {}) {
  let t = T0;
  const now = () => t;
  const sleeps: number[] = [];
  const mock = new MockSis({ now, ...(o.secret ? { secret: o.secret } : {}) });
  const egress = routedEgress(allow, { [HOST]: mock.handler }, { now });
  const adapter = o.adapter ? o.adapter(egress, now) : ethosAdapter({ egress, url: URL_ });
  const logs: SendLog[] = [];
  const c = new SisConnector({ adapter, now, sleep: async (ms) => void sleeps.push(ms), random: () => 0.5, onLog: (e) => logs.push(e), ...o.connector });
  return { c, mock, egress, sleeps, logs, tick: (ms: number) => (t += ms) };
}

test('an award goes out once as mapped JSON with its idempotency key, and the record id confirms it', async () => {
  const { c, mock, logs } = rig();
  const { receipt, replayed } = await c.send(award);
  assert.equal(replayed, false);
  assert.deepEqual(receipt, { key: 'award:A-17', award: 'A-17', adapter: 'ethos', reference: 'SIS-1', attempts: 1, sentAt: T0 });
  assert.equal(mock.received.length, 1);
  assert.equal(mock.received[0]!.key, 'award:A-17');
  assert.equal(mock.received[0]!.headers['content-type'], 'application/json');
  assert.equal(mock.received[0]!.headers['accept'], 'application/json');
  assert.equal(mock.received[0]!.headers['authorization'], undefined);
  assert.deepEqual(mock.received[0]!.body, { sourceId: 'A-17', student: { id: 'S0001' }, title: 'Managerial Accounting', credit: { amount: 4 }, level: 'advanced', liberalArts: false, generalEducation: 'MATH', degreePlacement: 'concentration', term: '2026FA', source: 'CPL-IND', method: 'ESSAY-INT' });
  const s = await c.status('award:A-17');
  assert.equal(s.state, 'recorded');
  assert.deepEqual(s.state === 'recorded' && s.confirmation, { key: 'award:A-17', outcome: 'recorded', reference: 'SIS-1', at: T0, by: 'adapter' });
  assert.deepEqual(logs.map((l) => l.event), ['sent', 'confirmed']);
  assert.deepEqual(logs[0], { at: T0, adapter: 'ethos', key: 'award:A-17', award: 'A-17', event: 'sent', attempt: 1, reference: 'SIS-1' });
  assert.deepEqual(logs[1], { at: T0, adapter: 'ethos', key: 'award:A-17', award: 'A-17', event: 'confirmed', reference: 'SIS-1' });
  assert.deepEqual(c.log, logs, 'kept on the connector too');
});

test('sending the same award again replays the receipt without a second call; different content under the key is refused', async () => {
  const { c, mock, logs } = rig();
  const first = await c.send(award);
  const again = await c.send({ ...award });
  assert.equal(again.replayed, true);
  assert.deepEqual(again.receipt, first.receipt);
  assert.equal(mock.received.length, 1);
  assert.deepEqual(logs.at(-1), { at: T0, adapter: 'ethos', key: 'award:A-17', award: 'A-17', event: 'replayed', reference: 'SIS-1' });
  await assert.rejects(c.send({ ...award, credits: 8 }), KeyReused);
  assert.equal(logs.at(-1)!.event, 'refused');
  assert.match(logs.at(-1)!.error!, /used before for different content/);
  assert.equal(mock.received.length, 1);
  await c.send({ ...award, credits: 8 }, 'award:A-17:corrected');
  assert.equal(mock.received.length, 2, 'a corrected award goes under a new key');
});

test('two sends of one award at the same moment make one call', async () => {
  const { c, mock } = rig();
  const [a, b] = await Promise.all([c.send(award), c.send(award)]);
  assert.equal(mock.received.length, 1);
  assert.deepEqual(a.receipt, b.receipt);
  assert.deepEqual([a.replayed, b.replayed].sort(), [false, true]);
});

test('failures worth retrying are retried with backoff under the same key, and every attempt is logged', async () => {
  const { c, mock, sleeps, logs } = rig({ connector: { baseMs: 100, maxMs: 1000 } });
  mock.fail(503, 429);
  const { receipt } = await c.send(award);
  assert.equal(receipt.attempts, 3);
  assert.deepEqual(mock.received.map((r) => r.key), ['award:A-17', 'award:A-17', 'award:A-17']);
  assert.deepEqual(sleeps, [50, 100], 'full jitter at half of 100 then 200');
  assert.deepEqual(logs.map((l) => [l.event, l.attempt, l.status]), [['attempt-failed', 1, 503], ['attempt-failed', 2, 429], ['sent', 3, undefined], ['confirmed', undefined, undefined]]);
  assert.match(logs[0]!.error!, /^the system answered 503: failing with 503$/);
});

test('a reply lost after the system recorded the award is retried, and the system recognises the key: recorded once', async () => {
  const { c, mock } = rig();
  mock.loseReplies();
  const { receipt } = await c.send(award);
  assert.equal(mock.records.size, 1);
  assert.equal(mock.received.length, 2);
  assert.equal(receipt.reference, 'SIS-1', 'the 409 answer carries the record already held');
  assert.equal(receipt.attempts, 2);
});

test('a refusal is not retried, is not kept, and a later send tries again', async () => {
  const { c, mock, logs } = rig();
  mock.fail(422);
  await assert.rejects(c.send(award), (e: unknown) => e instanceof SendFailed && e.status === 422 && !e.retryable && e.name === 'SendFailed');
  assert.equal(mock.received.length, 1);
  assert.deepEqual(logs.map((l) => l.event), ['attempt-failed', 'gave-up']);
  assert.deepEqual(logs[1], { at: T0, adapter: 'ethos', key: 'award:A-17', award: 'A-17', event: 'gave-up', attempt: 1, error: 'the system answered 422: failing with 422' });
  assert.deepEqual(await c.status('award:A-17'), { state: 'unsent' });
  const { receipt } = await c.send(award);
  assert.equal(receipt.reference, 'SIS-1');
});

test('retries stop at the configured attempts, five by default', async () => {
  const three = rig({ connector: { attempts: 3 } });
  three.mock.fail(500, 502, 503, 504);
  await assert.rejects(three.c.send(award), (e: unknown) => e instanceof SendFailed && e.status === 503 && e.retryable);
  assert.equal(three.mock.received.length, 3);
  assert.equal(three.logs.at(-1)!.event, 'gave-up');
  assert.equal(three.logs.at(-1)!.attempt, 3);
  const five = rig();
  five.mock.fail(500, 500, 500, 500, 500, 500);
  await assert.rejects(five.c.send(award), SendFailed);
  assert.equal(five.mock.received.length, 5);
  assert.deepEqual(five.sleeps, [500, 1000, 2000, 4000], 'defaults: base one second, halved by the jitter');
  const capped = rig({ connector: { baseMs: 1000, maxMs: 1500 } });
  capped.mock.fail(500, 500, 500);
  await capped.c.send(award);
  assert.deepEqual(capped.sleeps, [500, 750, 750]);
  const long = rig();
  long.mock.fail(500, 500, 500, 500);
  await long.c.send(award);
  assert.deepEqual(long.sleeps, [500, 1000, 2000, 4000]);
  const huge = rig({ connector: { baseMs: 100_000 } });
  huge.mock.fail(500);
  await huge.c.send(award);
  assert.deepEqual(huge.sleeps, [30_000], 'the default cap is a minute');
});

test('which statuses are worth retrying', () => {
  for (const s of [408, 425, 429, 500, 502, 503, 599]) assert.equal(retryableStatus(s), true, String(s));
  for (const s of [400, 401, 403, 404, 409, 422, 499, 407, 426, 428]) assert.equal(retryableStatus(s), false, String(s));
});

test('an invalid award is refused before anything is sent, with every problem', async () => {
  const { c, mock, logs } = rig();
  const bad = { ...award, title: ' ', credits: 0, liberalArts: 'yes' as unknown as boolean, genEd: '' };
  await assert.rejects(c.send(bad), (e: unknown) => {
    assert.ok(e instanceof AwardInvalid);
    assert.equal(e.name, 'AwardInvalid');
    assert.deepEqual(e.problems.map((p) => p.path), ['title', 'credits', 'liberalArts', 'genEd']);
    assert.deepEqual(e.problems.map((p) => p.code), ['required', 'credits', 'required', 'genEd']);
    assert.equal(e.message, 'the award cannot be sent: title is required; credits must be a number above zero; liberalArts must be true or false; genEd is a category code, or left out');
    return true;
  });
  assert.equal(mock.received.length, 0);
  assert.deepEqual(logs, [{ at: T0, adapter: 'ethos', key: 'award:A-17', award: 'A-17', event: 'refused', error: 'title is required; credits must be a number above zero; liberalArts must be true or false; genEd is a category code, or left out' }]);
});

test('checkAward: each required field, credits above zero and finite, genEd optional', () => {
  assert.deepEqual(checkAward(award), []);
  const { genEd: _g, ...noGenEd } = award;
  assert.deepEqual(checkAward(noGenEd), []);
  for (const f of ['id', 'student', 'title', 'level', 'placement', 'term', 'source', 'method'] as const) {
    assert.deepEqual(checkAward({ ...award, [f]: '' }), [{ path: f, code: 'required', message: `${f} is required` }], f);
    assert.equal(checkAward({ ...award, [f]: 7 as unknown as string }).length, 1, `${f} as a number`);
  }
  assert.deepEqual(checkAward({ ...award, credits: -1 }).map((p) => p.code), ['credits']);
  assert.deepEqual(checkAward({ ...award, credits: Number.POSITIVE_INFINITY }).map((p) => p.code), ['credits']);
  assert.deepEqual(checkAward({ ...award, credits: Number.NaN }).map((p) => p.code), ['credits']);
  assert.deepEqual(checkAward({ ...award, credits: '4' as unknown as number }).map((p) => p.code), ['credits']);
  assert.deepEqual(checkAward({ ...award, credits: 0.5 }), []);
  assert.deepEqual(checkAward({ ...award, liberalArts: true }), []);
  assert.deepEqual(checkAward({ ...award, genEd: 3 as unknown as string }).map((p) => p.code), ['genEd']);
  assert.deepEqual(checkAward({ ...award, genEd: '  ' }).map((p) => p.code), ['genEd']);
});

test('mapAward: field paths, left-out fields, code tables and constants', () => {
  const body = mapAward(award, {
    fields: { id: null, student: 'person.id', credits: 'credit.creditHours', liberalArts: 'flags.liberalArts' },
    codes: { level: { advanced: 'UG-ADV', introductory: 'UG-INT' }, liberalArts: { true: 'Y', false: 'N' } },
    constants: { 'metadata.origin': 'cpl', 'credit.type': 'institution' },
  });
  assert.deepEqual(body, { metadata: { origin: 'cpl' }, credit: { type: 'institution', creditHours: 4 }, person: { id: 'S0001' }, title: 'Managerial Accounting', level: 'UG-ADV', flags: { liberalArts: 'N' }, generalEducation: 'MATH', degreePlacement: 'concentration', term: '2026FA', source: 'CPL-IND', method: 'ESSAY-INT' });
  assert.equal('sourceId' in body, false);
  const { genEd: _g, ...noGenEd } = award;
  assert.equal('generalEducation' in mapAward(noGenEd), false, 'a field the award does not have is left out');
  assert.throws(() => mapAward({ ...award, level: 'graduate' }, { codes: { level: { advanced: 'UG-ADV' } } }), (e: unknown) => e instanceof AwardInvalid && e.problems[0]!.path === 'level' && e.message === 'the award cannot be sent: level graduate has no code in the mapping');
  assert.throws(() => mapAward(award, { codes: { level: {} } }), (e: unknown) => e instanceof AwardInvalid && e.problems[0]!.code === 'unmapped');
  assert.throws(() => mapAward({ ...award, level: 'toString' }, { codes: { level: { advanced: 'x' } } }), AwardInvalid, 'inherited properties are not codes');
  assert.deepEqual(mapAward(award, { codes: { credits: { '4': 4.0 } } })['credit'], { amount: 4 });
  assert.deepEqual(Object.keys(DEFAULT_FIELDS), [...AWARD_FIELDS]);
  assert.deepEqual(AWARD_FIELDS, ['id', 'student', 'title', 'credits', 'level', 'liberalArts', 'genEd', 'placement', 'term', 'source', 'method']);
});

test('getPath reads dot paths and gives undefined past anything that is not an object', () => {
  assert.equal(getPath({ a: { b: 'x' } }, 'a.b'), 'x');
  assert.equal(getPath({ a: 'x' }, 'a.b'), undefined);
  assert.equal(getPath({ a: null }, 'a.b'), undefined);
  assert.equal(getPath(undefined, 'a'), undefined);
  assert.equal(getPath({ a: 1 }, 'a'), 1);
});

test('the Ethos-style adapter: media type, bearer token per attempt, key header, reference path, duplicate statuses', async () => {
  const twin = new EgressTwin(allow);
  twin.reply('POST', URL_, 200, JSON.stringify({ data: { guid: 'G-9' } }));
  let n = 0;
  const a = ethosAdapter({ egress: twin.egress, url: URL_, mediaType: 'application/vnd.example.credit-award.v1+json', token: async () => `tok-${++n}`, keyHeader: 'X-Request-Key', referencePath: 'data.guid', fields: { genEd: null } });
  assert.equal(a.name, 'ethos');
  assert.deepEqual(await a.send(award, 'k1', 1), { reference: 'G-9', confirmed: true });
  const call = twin.calls[0]!;
  assert.equal(call.method, 'POST');
  assert.equal(call.headers['content-type'], 'application/vnd.example.credit-award.v1+json');
  assert.equal(call.headers['accept'], 'application/vnd.example.credit-award.v1+json');
  assert.equal(call.headers['authorization'], 'Bearer tok-1');
  assert.equal(call.headers['X-Request-Key'], 'k1');
  assert.equal('Idempotency-Key' in call.headers, false);
  assert.equal('generalEducation' in JSON.parse(call.body), false);
  await a.send(award, 'k1', 2);
  assert.equal(twin.calls[1]!.headers['authorization'], 'Bearer tok-2', 'a fresh token for each attempt');
  assert.equal(twin.egress.records[0]!.purpose, 'sis.award');

  const empty = new EgressTwin(allow).reply('POST', URL_, 202, '');
  assert.deepEqual(await ethosAdapter({ egress: empty.egress, url: URL_ }).send(award, 'k', 1), { confirmed: false }, 'taken, but no record id yet');
  const noId = new EgressTwin(allow).reply('POST', URL_, 201, JSON.stringify({ id: '' }));
  assert.deepEqual(await ethosAdapter({ egress: noId.egress, url: URL_ }).send(award, 'k', 1), { confirmed: false });
  const numId = new EgressTwin(allow).reply('POST', URL_, 201, JSON.stringify({ id: 5 }));
  assert.deepEqual(await ethosAdapter({ egress: numId.egress, url: URL_ }).send(award, 'k', 1), { confirmed: false });
  const dup = new EgressTwin(allow).reply('POST', URL_, 409, JSON.stringify({ id: 'OLD' }));
  assert.deepEqual(await ethosAdapter({ egress: dup.egress, url: URL_ }).send(award, 'k', 1), { reference: 'OLD', confirmed: true });
  await assert.rejects(ethosAdapter({ egress: dup.egress, url: URL_, duplicateStatuses: [] }).send(award, 'k', 1), (e: unknown) => e instanceof SendFailed && e.status === 409 && !e.retryable);
  const other = new EgressTwin(allow).reply('POST', URL_, 303, '');
  await assert.rejects(ethosAdapter({ egress: other.egress, url: URL_ }).send(award, 'k', 1), (e: unknown) => e instanceof SendFailed && e.status === 303, 'a 3xx without a location is not success');
  const low = new EgressTwin(allow).reply('POST', URL_, 199, '');
  await assert.rejects(ethosAdapter({ egress: low.egress, url: URL_ }).send(award, 'k', 1), SendFailed);
  const long = new EgressTwin(allow).reply('POST', URL_, 400, 'x'.repeat(500));
  await assert.rejects(ethosAdapter({ egress: long.egress, url: URL_ }).send(award, 'k', 1), (e: unknown) => e instanceof Error && e.message === `the system answered 400: ${'x'.repeat(200)}`);
  const ok299 = new EgressTwin(allow).reply('POST', URL_, 299, '{"id":"Z"}');
  assert.deepEqual(await ethosAdapter({ egress: ok299.egress, url: URL_ }).send(award, 'k', 1), { reference: 'Z', confirmed: true });
  const ok300 = new EgressTwin(allow).reply('POST', URL_, 300, '{"id":"Z"}');
  await assert.rejects(ethosAdapter({ egress: ok300.egress, url: URL_ }).send(award, 'k', 1), SendFailed);
});

test('a door refusal is not retried; a network failure is', async () => {
  const twin = new EgressTwin({});
  const a = ethosAdapter({ egress: twin.egress, url: URL_ });
  await assert.rejects(a.send(award, 'k', 1), (e: unknown) => e instanceof SendFailed && !e.retryable && /not on the allow-list/.test(e.message));
  const down = routedEgress(allow, {});
  await assert.rejects(ethosAdapter({ egress: down, url: URL_ }).send(award, 'k', 1), (e: unknown) => e instanceof SendFailed && e.retryable && e.status === undefined && /egress failed/.test(e.message));
  const logs: SendLog[] = [];
  await assert.rejects(new SisConnector({ adapter: ethosAdapter({ egress: down, url: URL_ }), now: () => T0, sleep: async () => {}, random: () => 0, attempts: 1, onLog: (e) => logs.push(e) }).send(award), SendFailed);
  assert.deepEqual(Object.keys(logs[0]!).sort(), ['adapter', 'at', 'attempt', 'award', 'error', 'event', 'key'], 'no status when nothing answered');
  const custom = new EgressTwin({ [HOST]: { purposes: ['registrar'] } }).reply('POST', URL_, 201, '{"id":"R"}');
  await assert.rejects(ethosAdapter({ egress: custom.egress, url: URL_ }).send(award, 'k', 1), /not allowed for sis.award/);
  assert.deepEqual(await ethosAdapter({ egress: custom.egress, url: URL_, purpose: 'registrar' }).send(award, 'k', 1), { reference: 'R', confirmed: true });
});

test('an adapter that throws something other than a send failure is not retried; a mapping problem stays an AwardInvalid', async () => {
  let calls = 0;
  const odd: Adapter = { name: 'odd', send: async () => { calls++; throw new TypeError('bug'); } };
  const logs: SendLog[] = [];
  const c = new SisConnector({ adapter: odd, now: () => T0, sleep: async () => {}, random: () => 0, onLog: (e) => logs.push(e) });
  await assert.rejects(c.send(award), (e: unknown) => e instanceof SendFailed && !e.retryable && e.message === 'bug');
  assert.equal(calls, 1);
  assert.deepEqual(logs.map((l) => l.event), ['attempt-failed', 'gave-up']);
  const str: Adapter = { name: 'str', send: async () => { throw 'plain'; } };
  await assert.rejects(new SisConnector({ adapter: str, now: () => T0, sleep: async () => {}, random: () => 0 }).send(award), (e: unknown) => e instanceof SendFailed && e.message === 'plain');
  const { egress } = rig();
  const mapped = new SisConnector({ adapter: ethosAdapter({ egress, url: URL_, codes: { level: {} } }), now: () => T0, sleep: async () => {}, random: () => 0 });
  await assert.rejects(mapped.send(award), AwardInvalid);
  assert.deepEqual(mapped.log.map((l) => l.event), ['refused']);
  const refuses = new SisConnector({ adapter: odd, now: () => T0, sleep: async () => {}, random: () => 0, attempts: 0 });
  await assert.rejects(refuses.send(award), RangeError);
  assert.deepEqual(refuses.log.map((l) => [l.event, l.error]), [['refused', 'at least one attempt']]);
});

test('the signed webhook adapter signs the body with the time and carries the key as the delivery id', async () => {
  const secret = 'whsec-test';
  const { c, mock, tick } = rig({ secret, adapter: (egress, now) => webhookAdapter({ egress, url: URL_, secret, now }) });
  tick(1500);
  const { receipt } = await c.send(award);
  assert.equal(receipt.adapter, 'webhook');
  assert.equal(receipt.reference, 'SIS-1');
  const got = mock.received[0]!;
  assert.equal(got.headers['webhook-id'], 'award:A-17');
  assert.equal(got.headers['content-type'], 'application/json');
  assert.deepEqual(got.body, { type: 'credit.awarded', key: 'award:A-17', award });
  assert.equal(got.headers['webhook-signature'], signature(secret, JSON.stringify(got.body), Math.floor((T0 + 1500) / 1000)));
  assert.equal((await c.status('award:A-17')).state, 'sent', 'a webhook is confirmed only when the system answers back');
});

test('a webhook signed with the wrong secret is refused by the receiver and not retried', async () => {
  const { c, mock } = rig({ secret: 'right', adapter: (egress, now) => webhookAdapter({ egress, url: URL_, secret: 'wrong', now, type: 'cpl.award', purpose: 'sis.award' }) });
  await assert.rejects(c.send(award), (e: unknown) => e instanceof SendFailed && e.status === 401);
  assert.equal(mock.records.size, 0);
  assert.equal((mock.received[0]!.body as { type: string }).type, 'cpl.award');
});

test('the webhook adapter: no reference without one in the answer, a 409 is taken, other answers fail', async () => {
  const now = () => T0;
  const blank = new EgressTwin(allow).reply('POST', URL_, 200, '');
  assert.deepEqual(await webhookAdapter({ egress: blank.egress, url: URL_, secret: 's', now }).send(award, 'k', 1), { confirmed: false });
  const dup = new EgressTwin(allow).reply('POST', URL_, 409, '{"reference":"R1"}');
  assert.deepEqual(await webhookAdapter({ egress: dup.egress, url: URL_, secret: 's', now }).send(award, 'k', 1), { reference: 'R1', confirmed: false });
  const num = new EgressTwin(allow).reply('POST', URL_, 200, '{"reference":5}');
  assert.deepEqual(await webhookAdapter({ egress: num.egress, url: URL_, secret: 's', now }).send(award, 'k', 1), { confirmed: false });
  const empty = new EgressTwin(allow).reply('POST', URL_, 200, '{"reference":""}');
  assert.deepEqual(await webhookAdapter({ egress: empty.egress, url: URL_, secret: 's', now }).send(award, 'k', 1), { confirmed: false });
  const down = new EgressTwin(allow).reply('POST', URL_, 503, '');
  await assert.rejects(webhookAdapter({ egress: down.egress, url: URL_, secret: 's', now }).send(award, 'k', 1), (e: unknown) => e instanceof SendFailed && e.retryable);
  const other = new EgressTwin({ [HOST]: { purposes: ['hooks'] } }).reply('POST', URL_, 200, '');
  await assert.rejects(webhookAdapter({ egress: other.egress, url: URL_, secret: 's', now }).send(award, 'k', 1), /not allowed for sis.award/);
  assert.deepEqual(await webhookAdapter({ egress: other.egress, url: URL_, secret: 's', now, purpose: 'hooks' }).send(award, 'k', 1), { confirmed: false });
});

test('a signed confirmation back is believed once, and records the outcome and reference', async () => {
  const secret = 'confirm-secret';
  const { c, mock, logs } = rig({ secret: 'hook', adapter: (egress, now) => webhookAdapter({ egress, url: URL_, secret: 'hook', now }), connector: { confirmSecrets: [secret] } });
  await c.send(award);
  const back = mock.confirmation('award:A-17', secret);
  const r = await c.confirmSigned(back.body, back.header, back.id);
  assert.deepEqual(r, { confirmation: { key: 'award:A-17', outcome: 'recorded', reference: 'SIS-1', at: T0, by: 'signed' }, replayed: false });
  assert.equal((await c.status('award:A-17')).state, 'recorded');
  assert.deepEqual(logs.at(-1), { at: T0, adapter: 'webhook', key: 'award:A-17', award: 'A-17', event: 'confirmed', reference: 'SIS-1' });
  await assert.rejects(c.confirmSigned(back.body, back.header, back.id), /already received/);
  const forged = mock.confirmation('award:A-17', 'not-the-secret', { outcome: 'rejected' });
  await assert.rejects(c.confirmSigned(forged.body, forged.header, 'other-id'), /does not match/);
  assert.throws(() => mock.confirmation('award:nope', secret), /the mock holds nothing under award:nope/);
  assert.deepEqual(JSON.parse(mock.confirmation('award:A-17', secret, { outcome: 'rejected', reason: 'hold on account' }).body), { key: 'award:A-17', outcome: 'rejected', reference: 'SIS-1', reason: 'hold on account' });
});

test('without a confirmation secret, signed confirmations are refused', async () => {
  const { c } = rig();
  await assert.rejects(c.confirmSigned('{}', 't=1,v1=00', 'x'), (e: unknown) => e instanceof ConfirmRefused && e.name === 'ConfirmRefused' && e.message === 'no secret is set for signed confirmations');
  const empty = rig({ connector: { confirmSecrets: [] } });
  await assert.rejects(empty.c.confirmSigned('{}', 't=1,v1=00', 'x'), /no secret is set/);
});

test('a confirmation that fails to record frees its delivery id for the sender to retry', async () => {
  const secret = 's';
  const { c } = rig({ connector: { confirmSecrets: [secret] } });
  const body = JSON.stringify({ key: 'award:never', outcome: 'recorded' });
  const header = signature(secret, body, Math.floor(T0 / 1000));
  await assert.rejects(c.confirmSigned(body, header, 'id-1'), /nothing was sent under award:never/);
  await c.send(award, 'award:never');
  const again = await c.confirmSigned(body, header, 'id-1');
  assert.equal(again.replayed, true, 'the send itself already confirmed it, so this agrees and changes nothing');
});

test('confirm: rejected outcomes with reasons, repeats that agree, and answers that conflict or have nothing sent', async () => {
  const file = new FileExport();
  const logs: SendLog[] = [];
  const c = new SisConnector({ adapter: file, now: () => T0, sleep: async () => {}, random: () => 0, onLog: (e) => logs.push(e) });
  await assert.rejects(c.confirm({ key: 'award:A-17', outcome: 'recorded' }, 'registrar'), /nothing was sent under award:A-17/);
  await c.send(award);
  assert.equal((await c.status('award:A-17')).state, 'sent');
  const r = await c.confirm({ key: 'award:A-17', outcome: 'rejected', reason: 'term closed' }, 'registrar:pat');
  assert.deepEqual(r, { confirmation: { key: 'award:A-17', outcome: 'rejected', reason: 'term closed', at: T0, by: 'registrar:pat' }, replayed: false });
  assert.deepEqual(logs.at(-1), { at: T0, adapter: 'file', key: 'award:A-17', award: 'A-17', event: 'rejected', error: 'term closed' });
  const s = await c.status('award:A-17');
  assert.equal(s.state, 'rejected');
  assert.deepEqual(s.state === 'rejected' && s.receipt, { key: 'award:A-17', award: 'A-17', adapter: 'file', attempts: 1, sentAt: T0 });
  assert.equal((await c.confirm({ key: 'award:A-17', outcome: 'rejected' }, 'x')).replayed, true);
  await assert.rejects(c.confirm({ key: 'award:A-17', outcome: 'recorded' }, 'x'), /award:A-17 was already confirmed as rejected/);
  await assert.rejects(c.confirm({ key: 'award:A-17', outcome: 'maybe' as 'recorded' }, 'x'), /maybe is not an outcome/);
  await c.send({ ...award, id: 'A-18' });
  await c.confirm({ key: 'award:A-18', outcome: 'recorded', reference: 'BAN-1' }, 'registrar');
  assert.equal((await c.confirm({ key: 'award:A-18', outcome: 'recorded', reference: 'BAN-1' }, 'x')).replayed, true);
  assert.equal((await c.confirm({ key: 'award:A-18', outcome: 'recorded' }, 'x')).replayed, true, 'no reference given agrees with any');
  await assert.rejects(c.confirm({ key: 'award:A-18', outcome: 'recorded', reference: 'BAN-2' }, 'x'), /already confirmed as recorded/);
  assert.deepEqual(logs.filter((l) => l.event === 'confirmed').map((l) => l.reference), ['BAN-1']);
  const plain = await c.confirm({ key: 'award:A-18', outcome: 'recorded' }, 'x');
  assert.equal(plain.confirmation.by, 'registrar');
});

test('a confirmation with neither reference nor reason keeps neither field', async () => {
  const c = new SisConnector({ adapter: new FileExport(), now: () => T0, sleep: async () => {}, random: () => 0 });
  await c.send(award);
  const r = await c.confirm({ key: 'award:A-17', outcome: 'recorded' }, 'registrar');
  assert.deepEqual(r.confirmation, { key: 'award:A-17', outcome: 'recorded', at: T0, by: 'registrar' });
  assert.deepEqual(c.log.at(-1), { at: T0, adapter: 'file', key: 'award:A-17', award: 'A-17', event: 'confirmed' });
  assert.deepEqual(c.log[0], { at: T0, adapter: 'file', key: 'award:A-17', award: 'A-17', event: 'sent', attempt: 1 });
  await c.send(award);
  assert.deepEqual(c.log.at(-1), { at: T0, adapter: 'file', key: 'award:A-17', award: 'A-17', event: 'replayed' });
});

test('stores passed in are shared, so a second instance replays instead of sending again', async () => {
  const sends = memoryStore<Receipt>();
  const confirmations = memoryKeyValue<Confirmation>();
  const { c: first, mock, egress } = rig({ connector: { sends, confirmations } });
  await first.send(award);
  const second = new SisConnector({ adapter: ethosAdapter({ egress, url: URL_ }), now: () => T0, sleep: async () => {}, random: () => 0, sends, confirmations });
  const r = await second.send(award);
  assert.equal(r.replayed, true);
  assert.equal(mock.received.length, 1);
  assert.equal((await second.status('award:A-17')).state, 'recorded');
});

test('the file export keeps each key once and writes CSV with formulas defused', async () => {
  const file = new FileExport();
  assert.equal(file.name, 'file');
  assert.deepEqual(await file.send(award, 'k1'), { confirmed: false });
  await file.send(award, 'k1');
  const { genEd: _g, ...noGenEd } = award;
  await file.send({ ...noGenEd, id: 'A-18', title: '=HYPERLINK("x")', liberalArts: true }, 'k2');
  assert.equal(file.rows.length, 2);
  const lines = file.csv().split('\r\n');
  assert.equal(lines[0], 'id,student,title,credits,level,liberalArts,genEd,placement,term,source,method,key');
  assert.equal(lines[1], 'A-17,S0001,Managerial Accounting,4,advanced,N,MATH,concentration,2026FA,CPL-IND,ESSAY-INT,k1');
  assert.equal(lines[2], `A-18,S0001,"'=HYPERLINK(""x"")",4,advanced,Y,,concentration,2026FA,CPL-IND,ESSAY-INT,k2`);
  assert.equal(file.csv({ labels: true }).split('\r\n')[0], 'Award number,Student ID,Title,Credits,Level,Liberal arts and sciences,General education category,Degree placement,Term,Source code,Method code,Confirmation key');
  assert.equal(file.forms().length, 2);
  assert.equal(file.forms({ title: 'T' })[1]!.title, 'T');
  assert.equal(new FileExport().csv(), 'id,student,title,credits,level,liberalArts,genEd,placement,term,source,method,key');
});

test('the registrar form holds every field with its label, the key, signature lines and the notice', () => {
  const f = registrarForm(award, 'award:A-17', { signers: ['Evaluator', 'Committee chair'], notice: 'Credit may not transfer to other institutions.', labels: { placement: 'Where it counts' } });
  assert.equal(f.title, 'Credit award for the registrar');
  assert.equal(f.key, 'award:A-17');
  assert.deepEqual(f.fields.map((x) => [x.field, x.label, x.value]), [
    ['id', 'Award number', 'A-17'],
    ['student', 'Student ID', 'S0001'],
    ['title', 'Title', 'Managerial Accounting'],
    ['credits', 'Credits', '4'],
    ['level', 'Level', 'advanced'],
    ['liberalArts', 'Liberal arts and sciences', 'No'],
    ['genEd', 'General education category', 'MATH'],
    ['placement', 'Where it counts', 'concentration'],
    ['term', 'Term', '2026FA'],
    ['source', 'Source code', 'CPL-IND'],
    ['method', 'Method code', 'ESSAY-INT'],
    ['key', 'Confirmation key', 'award:A-17'],
  ]);
  assert.deepEqual(f.signatures, [{ role: 'Evaluator', name: '', date: '' }, { role: 'Committee chair', name: '', date: '' }]);
  assert.equal(f.notice, 'Credit may not transfer to other institutions.');
  const { genEd: _g, ...noGenEd } = award;
  const bare = registrarForm({ ...noGenEd, liberalArts: true }, 'k');
  assert.equal(bare.fields.find((x) => x.field === 'genEd')!.value, 'None');
  assert.equal(bare.fields.find((x) => x.field === 'liberalArts')!.value, 'Yes');
  assert.deepEqual(bare.signatures, []);
  assert.equal('notice' in bare, false);
});

test('the mock: a call without a key is refused, and the key header can be named', async () => {
  const mock = new MockSis({ now: () => T0 });
  const res = await mock.handler(new Request(URL_, { method: 'POST', body: '{"a":1}' }));
  assert.equal(res.status, 400);
  assert.equal(await res.text(), 'no idempotency key');
  assert.equal(mock.records.size, 0);
  const named = new MockSis({ now: () => T0, keyHeader: 'X-Request-Key' });
  const ok = await named.handler(new Request(URL_, { method: 'POST', headers: { 'x-request-key': 'k9' }, body: '{"a":1}' }));
  assert.equal(ok.status, 201);
  assert.deepEqual(await ok.json(), { id: 'SIS-1', reference: 'SIS-1' });
  assert.equal(ok.headers.get('content-type'), 'application/json');
  assert.deepEqual(named.records.get('k9'), { reference: 'SIS-1', body: { a: 1 } });
  const twice = await named.handler(new Request(URL_, { method: 'POST', headers: { 'x-request-key': 'k9' }, body: '{"a":1}' }));
  assert.equal(twice.status, 409);
  assert.equal(named.records.size, 1);
  const empty = await named.handler(new Request(URL_, { method: 'POST', headers: { 'x-request-key': 'k10' } }).clone());
  assert.equal(named.received.at(-1)!.body, undefined);
  assert.equal(empty.status, 201, 'an empty body is recorded as nothing');
  assert.equal(named.records.get('k10')!.body, undefined);
  assert.equal(new MockSis({ now: () => T0 }).fail(500).loseReplies(2) instanceof MockSis, true);
});

test('the mock loses as many replies as asked, then answers', async () => {
  const mock = new MockSis({ now: () => T0 }).loseReplies(2);
  const post = (k: string) => mock.handler(new Request(URL_, { method: 'POST', headers: { 'idempotency-key': k }, body: '{}' }));
  await assert.rejects(post('a'), /the connection dropped before the reply/);
  await assert.rejects(post('b'), /dropped/);
  assert.equal((await post('c')).status, 201);
  assert.equal(mock.records.size, 3);
  assert.equal(mock.records.get('c')!.reference, 'SIS-3');
});

test('keyFor names the award', () => {
  assert.equal(SisConnector.keyFor(award), 'award:A-17');
});
