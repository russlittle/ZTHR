import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Catalogue, Hub } from '../events/index.ts';
import type { CloudEvent } from '../events/index.ts';
import { Failures } from '../ratelimit/index.ts';
import { sign, verify } from '../crypto/index.ts';
import { Connection, RpcClient, RpcError, RpcFailed } from './index.ts';
import type { ConnectionOptions, Principal } from './index.ts';

const cat = new Catalogue([
  { type: 'files.file.created', version: 1, owner: 'files', description: 'a file was made', fields: { id: 'string', owner: 'string' } },
  { type: 'files.file.deleted', version: 1, owner: 'files', description: 'a file was removed', fields: { id: 'string', owner: 'string' } },
  { type: 'chat.message.sent', version: 1, owner: 'chat', description: 'a message', fields: { id: 'string', owner: 'string' } },
]);
const ev = (type: string, id: string, owner = 'ana') => cat.make('urn:test', type, { id, owner }, { now: new Date(0) });

const people: Record<string, Principal> = { 'tok-ana': { id: 'ana' }, 'tok-bo': { id: 'bo' } };

interface Rig {
  hub: Hub;
  t: { now: number };
  toClient: string[];
  toServer: string[];
  closed: { code: number; reason: string }[];
  conn: () => Connection;
  client: RpcClient;
  server: Connection;
  pump: () => Promise<void>;
  newServer: (o?: Partial<ConnectionOptions>) => Connection;
  resyncs: string[];
}

const rig = (token = 'tok-ana', hubKeep = 1000): Rig => {
  const hub = new Hub(hubKeep);
  const t = { now: 1_000_000 };
  const toClient: string[] = [];
  const toServer: string[] = [];
  const closed: { code: number; reason: string }[] = [];
  const resyncs: string[] = [];
  const base = (extra: Partial<ConnectionOptions> = {}): ConnectionOptions => ({
    send: (x) => void toClient.push(x),
    close: (code, reason) => void closed.push({ code, reason }),
    hub,
    authenticate: (tok) => people[tok] ?? null,
    secret: 'resume-secret',
    now: () => t.now,
    methods: {
      echo: (p) => p,
      whoami: (_p, who) => ({ id: who.id }),
      fail: () => {
        throw new RpcError('conflict', 'that name is taken');
      },
      crash: () => {
        throw new Error('db password is hunter2');
      },
      slow: () => new Promise((r) => setTimeout(() => r('late'), 20)),
    },
    topics: {
      files: { types: ['files.*'], allow: (who, params) => (params['owner'] === who.id ? (e) => e.data['owner'] === who.id : null) },
      chat: { types: ['chat.message.sent'], allow: () => () => true },
    },
    ...extra,
  });
  let server = new Connection(base());
  const state = { server };
  const r: Rig = {
    hub, t, toClient, toServer, closed, resyncs,
    conn: () => state.server,
    get server() { return state.server; },
    newServer: (o = {}) => (state.server = new Connection(base(o))),
    client: new RpcClient({ send: (x) => void toServer.push(x), token: () => token, now: () => t.now, onResync: (s) => void resyncs.push(s) }),
    pump: async () => {
      for (let i = 0; i < 20; i++) {
        const a = toServer.splice(0);
        const b = toClient.splice(0);
        if (!a.length && !b.length) return;
        for (const x of a) await state.server.receive(x);
        for (const x of b) r.client.onMessage(x);
        await new Promise((res) => setImmediate(res));
      }
    },
  };
  server = state.server;
  return r;
};

test('a request is matched to its response by id, whatever order answers arrive in', async () => {
  const r = rig();
  r.client.onOpen();
  await r.pump();
  assert.equal(r.client.state, 'ready');
  const slow = r.client.request('slow');
  const fast = r.client.request('echo', { n: 2 });
  await r.pump();
  assert.deepEqual(await fast, { n: 2 });
  await new Promise((res) => setTimeout(res, 40));
  await r.pump();
  assert.equal(await slow, 'late');
  const me = r.client.request('whoami');
  await r.pump();
  assert.deepEqual(await me, { id: 'ana' });
});

test('nothing but auth is accepted first: other messages, junk and silence all close the socket', async () => {
  const a = rig();
  await a.server.receive(JSON.stringify({ t: 'req', id: '1', method: 'echo' }));
  assert.deepEqual(a.closed, [{ code: 4401, reason: 'authenticate first' }]);
  const b = rig();
  await b.server.receive('not json{');
  assert.deepEqual(b.closed, [{ code: 4400, reason: 'not JSON' }]);
  const c = rig();
  await c.server.receive('[1,2]');
  assert.equal(c.closed[0]!.code, 4400);
  const d = rig();
  d.t.now += 9_999;
  d.server.tick();
  assert.equal(d.closed.length, 0);
  d.t.now += 1;
  d.server.tick();
  assert.deepEqual(d.closed, [{ code: 4401, reason: 'authentication timed out' }]);
});

test('a bad credential gets one error and a close, and repeated failures from an address are cut off', async () => {
  const failures = new Failures(2, 60_000, { now: () => 0 });
  const r = rig();
  const s1 = r.newServer({ failures, remote: '10.0.0.9' });
  await s1.receive(JSON.stringify({ t: 'auth', token: 'wrong' }));
  assert.deepEqual(JSON.parse(r.toClient[0]!), { t: 'err', error: { code: 'unauthorized', message: 'that credential was not accepted' } });
  assert.deepEqual(r.closed, [{ code: 4401, reason: 'unauthorized' }]);
  const s2 = r.newServer({ failures, remote: '10.0.0.9' });
  await s2.receive(JSON.stringify({ t: 'auth', token: 'wrong' }));
  const s3 = r.newServer({ failures, remote: '10.0.0.9' });
  await s3.receive(JSON.stringify({ t: 'auth', token: 'tok-ana' }));
  assert.deepEqual(r.closed.at(-1), { code: 4429, reason: 'too many failed attempts' }, 'even a right credential waits out the lockout');
  assert.equal(s3.principal, undefined);
  const s4 = r.newServer({ failures, remote: '10.0.0.10' });
  await s4.receive(JSON.stringify({ t: 'auth', token: 'tok-ana' }));
  assert.equal(s4.principal?.id, 'ana', 'another address is unaffected');
});

test('nothing may be sent while authentication is still being decided, or after it', async () => {
  const r = rig();
  let release!: (p: Principal) => void;
  const s = r.newServer({ authenticate: () => new Promise<Principal>((res) => (release = res)) });
  const first = s.receive(JSON.stringify({ t: 'auth', token: 'x' }));
  await s.receive(JSON.stringify({ t: 'req', id: '1', method: 'echo' }));
  assert.deepEqual(r.closed, [{ code: 4401, reason: 'nothing is sent before auth_ok' }]);
  release({ id: 'ana' });
  await first;
  assert.equal(r.toClient.length, 0, 'no auth_ok for a connection already closed');
  const r2 = rig();
  r2.client.onOpen();
  await r2.pump();
  await r2.server.receive(JSON.stringify({ t: 'auth', token: 'tok-ana' }));
  assert.equal(r2.closed[0]!.code, 4400);
});

test('method errors: only an RpcError speaks; anything else is "something went wrong"', async () => {
  const r = rig();
  r.client.onOpen();
  await r.pump();
  const a = r.client.request('fail');
  const b = r.client.request('crash');
  const c = r.client.request('nope');
  const d = r.client.request('constructor');
  const checks = [
    assert.rejects(a, (e: RpcFailed) => e.code === 'conflict' && e.message === 'that name is taken'),
    assert.rejects(b, (e: RpcFailed) => e.code === 'internal' && e.message === 'something went wrong' && !/hunter2/.test(e.message)),
    assert.rejects(c, (e: RpcFailed) => e.code === 'method_not_found'),
    assert.rejects(d, (e: RpcFailed) => e.code === 'method_not_found'),
  ];
  await r.pump();
  await Promise.all(checks);
});

test('too many requests at once, and a reused id, are refused', async () => {
  const r = rig();
  const s = r.newServer({ maxInFlight: 2 });
  await s.receive(JSON.stringify({ t: 'auth', token: 'tok-ana' }));
  r.toClient.length = 0;
  const p1 = s.receive(JSON.stringify({ t: 'req', id: 'a', method: 'slow' }));
  await s.receive(JSON.stringify({ t: 'req', id: 'a', method: 'slow' }));
  const p2 = s.receive(JSON.stringify({ t: 'req', id: 'b', method: 'slow' }));
  await s.receive(JSON.stringify({ t: 'req', id: 'c', method: 'slow' }));
  const errs = r.toClient.map((x) => JSON.parse(x)).filter((m) => m.t === 'err');
  assert.deepEqual(errs.map((e) => [e.id, e.error.code]), [['a', 'bad_request'], ['c', 'too_many']]);
  await Promise.all([p1, p2]);
});

test('subscribing needs a topic that exists and permission; every event is filtered per person', async () => {
  const r = rig();
  r.client.onOpen();
  await r.pump();
  const got: string[] = [];
  const sub = r.client.subscribe('files', { owner: 'ana' }, (e) => got.push(String(e.data['id'])));
  await r.pump();
  await sub;
  r.hub.publish(ev('files.file.created', 'f1'));
  r.hub.publish(ev('files.file.created', 'f2', 'bo'));
  r.hub.publish(ev('chat.message.sent', 'm1'));
  r.hub.publish(ev('files.file.deleted', 'f1'));
  await r.pump();
  assert.deepEqual(got, ['f1', 'f1'], 'bo\'s file and the chat message are not delivered');
  const nope = r.client.subscribe('files', { owner: 'bo' }, () => {});
  const missing = r.client.subscribe('nowhere', {}, () => {});
  const checks = [assert.rejects(nope, (e: RpcFailed) => e.code === 'forbidden'), assert.rejects(missing, (e: RpcFailed) => e.code === 'not_found')];
  await r.pump();
  await Promise.all(checks);
  assert.deepEqual(r.server.subscriptions, ['s1']);
});

test('unsubscribe stops delivery; an unknown subscription is not found; the limit holds', async () => {
  const r = rig();
  r.client.onOpen();
  await r.pump();
  const got: string[] = [];
  const p = r.client.subscribe('chat', {}, (e) => got.push(String(e.data['id'])));
  await r.pump();
  const h = await p;
  r.hub.publish(ev('chat.message.sent', 'm1'));
  await r.pump();
  const stopped = h.stop();
  await r.pump();
  await stopped;
  r.hub.publish(ev('chat.message.sent', 'm2'));
  await r.pump();
  assert.deepEqual(got, ['m1']);
  assert.deepEqual(r.server.subscriptions, []);
  await r.server.receive(JSON.stringify({ t: 'unsub', id: 'x', sub: 'ghost' }));
  assert.equal(JSON.parse(r.toClient.at(-1)!).error.code, 'not_found');
  const s = r.newServer({ maxSubscriptions: 2 });
  await s.receive(JSON.stringify({ t: 'auth', token: 'tok-ana' }));
  for (const n of [1, 2, 3]) await s.receive(JSON.stringify({ t: 'sub', id: `q${n}`, sub: `s${n}`, topic: 'chat', params: {} }));
  assert.equal(JSON.parse(r.toClient.at(-1)!).error.code, 'too_many');
  await s.receive(JSON.stringify({ t: 'sub', id: 'q9', sub: 'bad id!', topic: 'chat', params: {} }));
  assert.equal(JSON.parse(r.toClient.at(-1)!).error.code, 'bad_request');
});

test('after a reconnect the resume token restores subscriptions and replays exactly what was missed', async () => {
  const r = rig();
  r.client.onOpen();
  await r.pump();
  const got: string[] = [];
  const p = r.client.subscribe('files', { owner: 'ana' }, (e) => got.push(String(e.data['id'])));
  await r.pump();
  await p;
  r.hub.publish(ev('files.file.created', 'a'));
  r.hub.publish(ev('files.file.created', 'b'));
  await r.pump();
  assert.deepEqual(got, ['a', 'b']);
  // the socket drops
  r.server.closedByPeer();
  r.client.onClose();
  r.hub.publish(ev('files.file.created', 'c'));
  r.hub.publish(ev('chat.message.sent', 'noise'));
  r.hub.publish(ev('files.file.created', 'd'));
  // a new socket
  r.newServer();
  r.client.onOpen();
  await r.pump();
  assert.deepEqual(got, ['a', 'b', 'c', 'd'], 'each event once, in order, none missed');
  assert.deepEqual(r.server.subscriptions, ['s1']);
  assert.deepEqual(r.resyncs, []);
  r.hub.publish(ev('files.file.created', 'e'));
  await r.pump();
  assert.deepEqual(got.at(-1), 'e');
});

test('when the replay buffer no longer reaches back, the client is told to refetch', async () => {
  const r = rig('tok-ana', 3);
  r.client.onOpen();
  await r.pump();
  const got: string[] = [];
  const p = r.client.subscribe('files', { owner: 'ana' }, (e) => got.push(String(e.data['id'])));
  await r.pump();
  await p;
  r.hub.publish(ev('files.file.created', 'a'));
  await r.pump();
  r.server.closedByPeer();
  r.client.onClose();
  for (const id of ['b', 'c', 'd', 'e', 'f']) r.hub.publish(ev('files.file.created', id));
  r.newServer();
  r.client.onOpen();
  await r.pump();
  assert.deepEqual(r.resyncs, ['s1']);
  assert.deepEqual(got, ['a', 'd', 'e', 'f'], 'what is still buffered is replayed');
});

test('a resume token is useless to anyone else, expired, or forged; the client then simply subscribes again', async () => {
  const r = rig();
  r.client.onOpen();
  await r.pump();
  const p = r.client.subscribe('files', { owner: 'ana' }, () => {});
  await r.pump();
  await p;
  await r.server.receive(JSON.stringify({ t: 'sub', id: 'q2', sub: 's1', topic: 'files', params: { owner: 'ana' } }));
  const resume = JSON.parse(r.toClient.at(-1)!).resume as string;
  const as = async (token: string, resumeToken: string, t = r.t.now) => {
    r.t.now = t;
    const s = r.newServer();
    await s.receive(JSON.stringify({ t: 'auth', token, resume: { token: resumeToken, seqs: {} } }));
    return JSON.parse(r.toClient.at(-1)!);
  };
  assert.deepEqual((await as('tok-bo', resume)).dropped, ['*'], 'another person cannot use it');
  assert.deepEqual((await as('tok-ana', resume + 'x')).dropped, ['*'], 'a forged one is dropped');
  assert.deepEqual((await as('tok-ana', resume, 1_000_000 + 5 * 60_000 + 1)).dropped, ['*'], 'an expired one is dropped');
  const ok = await as('tok-ana', resume, 1_000_000 + 1000);
  assert.deepEqual(ok.restored, ['s1']);
});

test('a token cannot be used to subscribe to something the person may no longer see', async () => {
  const r = rig();
  const a = r.newServer();
  await a.receive(JSON.stringify({ t: 'auth', token: 'tok-ana' }));
  await a.receive(JSON.stringify({ t: 'sub', id: 'q1', sub: 's1', topic: 'files', params: { owner: 'ana' } }));
  const resume = JSON.parse(r.toClient.at(-1)!).resume as string;
  const b = r.newServer({ topics: { files: { types: ['files.*'], allow: () => null } } });
  await b.receive(JSON.stringify({ t: 'auth', token: 'tok-ana', resume: { token: resume, seqs: {} } }));
  const ok = JSON.parse(r.toClient.at(-1)!);
  assert.deepEqual([ok.restored, ok.dropped], [[], ['s1']]);
  assert.deepEqual(b.subscriptions, []);
});

test('a client that cannot keep up is closed rather than buffered, and can resume', async () => {
  const r = rig();
  let slow = false;
  const s = r.newServer({ backedUp: () => slow });
  await s.receive(JSON.stringify({ t: 'auth', token: 'tok-ana' }));
  await s.receive(JSON.stringify({ t: 'sub', id: 'q', sub: 's1', topic: 'chat', params: {} }));
  r.toClient.length = 0;
  r.hub.publish(ev('chat.message.sent', 'm1'));
  assert.equal(r.toClient.length, 1);
  slow = true;
  r.hub.publish(ev('chat.message.sent', 'm2'));
  assert.deepEqual(r.closed, [{ code: 4429, reason: 'too slow: reconnect and resume' }]);
  assert.equal(r.toClient.length, 1, 'nothing more was written');
  assert.equal(s.closed, true);
  assert.deepEqual(s.subscriptions, []);
});

test('requests made while offline wait for the connection, go out in order, and are failed if it drops mid-flight', async () => {
  const r = rig();
  const a = r.client.request('echo', 1);
  const b = r.client.request('echo', 2);
  assert.equal(r.toServer.length, 0);
  r.client.onOpen();
  await r.pump();
  assert.deepEqual([await a, await b], [1, 2]);
  const lost = r.client.request('slow');
  r.client.onClose();
  await assert.rejects(lost, (e: RpcFailed) => e.code === 'connection_lost');
});

test('requests time out without an answer, and the offline queue is bounded', async () => {
  const r = rig();
  r.client.onOpen();
  await r.pump();
  const p = r.client.request('slow');
  r.t.now += 29_999;
  r.client.tick();
  r.t.now += 1;
  r.client.tick();
  await assert.rejects(p, (e: RpcFailed) => e.code === 'timeout');
  const c = new RpcClient({ send: () => {}, token: () => 't', maxQueued: 2 });
  c.request('a').catch(() => {});
  c.request('b').catch(() => {});
  await assert.rejects(c.request('c'), (e: RpcFailed) => e.code === 'queue_full');
});

test('a duplicate or older event number is ignored by the client, and unknown messages are harmless', async () => {
  const c = new RpcClient({ send: () => {}, token: () => 't' });
  const got: CloudEvent[] = [];
  c.onOpen();
  c.onMessage(JSON.stringify({ t: 'auth_ok', resume: 'r', restored: [], missed: [] }));
  const sub = c.subscribe('x', {}, (e) => got.push(e));
  c.onMessage(JSON.stringify({ t: 'res', id: 'r2', result: { sub: 's1' } }));
  const h = await sub;
  const e = ev('chat.message.sent', 'm');
  for (const seq of [5, 5, 4, 6]) c.onMessage(JSON.stringify({ t: 'evt', sub: h.sub, seq, event: e }));
  c.onMessage('garbage');
  c.onMessage(JSON.stringify({ t: 'evt', sub: 'unknown', seq: 1, event: e }));
  c.onMessage(JSON.stringify({ t: 'what' }));
  assert.equal(got.length, 2);
});

// ---------------------------------------------------------------- hardening and exact behaviour

const AUTH = JSON.stringify({ t: 'auth', token: 'tok-ana' });
const login = async (o: Partial<ConnectionOptions> = {}) => {
  const r = rig();
  const s = r.newServer(o);
  await s.receive(AUTH);
  r.toClient.length = 0;
  r.closed.length = 0;
  const last = () => JSON.parse(r.toClient.at(-1)!);
  return { r, s, last };
};
const j = (o: unknown) => JSON.stringify(o);

test('request ids are matched whole: only 1 to 64 of letters, digits and _ . : -; anything else closes the socket', async () => {
  for (const id of ['', 'a b', 'a!', '!a', 'a\nb', 'x'.repeat(65), 5, null, undefined]) {
    const { r, s } = await login();
    await s.receive(j({ t: 'req', id, method: 'echo' }));
    assert.deepEqual(r.closed, [{ code: 4400, reason: 'a message needs an id' }], `id ${JSON.stringify(id)}`);
    assert.equal(s.closed, true);
  }
  for (const id of ['x'.repeat(64), 'a:b_c.d-E9', '1']) {
    const { r, s, last } = await login();
    await s.receive(j({ t: 'req', id, method: 'echo', params: 7 }));
    assert.deepEqual(last(), { t: 'res', id, result: 7 });
    assert.equal(r.closed.length, 0);
  }
});

test('subscription ids are matched whole: 1 to 40 of letters, digits and _ . - (no colon)', async () => {
  for (const sub of ['', 'a b', 's!', '!s', 's:1', 'x'.repeat(41), 7, undefined]) {
    const { r, s, last } = await login();
    await s.receive(j({ t: 'sub', id: 'q', sub, topic: 'chat', params: {} }));
    assert.deepEqual(last(), { t: 'err', id: 'q', error: { code: 'bad_request', message: 'a subscription needs a sub id, a topic and object params' } }, `sub ${JSON.stringify(sub)}`);
    assert.equal(r.closed.length, 0);
    assert.deepEqual(s.subscriptions, []);
  }
  const { s } = await login();
  for (const sub of ['x'.repeat(40), 'A_b.c-9']) await s.receive(j({ t: 'sub', id: 'q', sub, topic: 'chat', params: {} }));
  assert.deepEqual(s.subscriptions, ['A_b.c-9', 'x'.repeat(40)]);
});

test('a subscription needs a string topic and object params (arrays are not objects)', async () => {
  const { s, last } = await login();
  const bad = async (m: Record<string, unknown>) => {
    await s.receive(j({ t: 'sub', id: 'q', sub: 's1', ...m }));
    assert.equal(last().error.code, 'bad_request', JSON.stringify(m));
  };
  await bad({ topic: 5, params: {} });
  await bad({ params: {} });
  await bad({ topic: 'chat', params: [] });
  await bad({ topic: 'chat', params: 'x' });
  await s.receive(j({ t: 'sub', id: 'q', sub: 's1', topic: 'chat' }));
  assert.equal(last().t, 'res', 'params default to an empty object');
});

test('message that is not an object with a string t closes with 4400 "not a message"', async () => {
  for (const text of ['null', '5', '"auth"', '[]', '{}', '{"t":5}', '{"t":null}']) {
    const r = rig();
    await r.server.receive(text);
    assert.deepEqual(r.closed, [{ code: 4400, reason: 'not a message' }], text);
  }
  const { r, s } = await login();
  await s.receive('null');
  assert.deepEqual(r.closed, [{ code: 4400, reason: 'not a message' }]);
});

test('a message over the size limit closes the socket before it is parsed', async () => {
  const { r, s } = await login({ maxMessageChars: 200 });
  await s.receive(j({ t: 'req', id: 'a', method: 'echo', params: 'x'.repeat(60) }));
  assert.equal(r.closed.length, 0, 'under the limit');
  assert.equal(JSON.parse(r.toClient.at(-1)!).t, 'res');
  await s.receive(j({ t: 'req', id: 'b', method: 'echo', params: 'x'.repeat(200) }));
  assert.deepEqual(r.closed, [{ code: 4400, reason: 'message too large' }]);
  const big = rig();
  await big.server.receive(j({ t: 'auth', token: 'x'.repeat(1_048_577) }));
  assert.deepEqual(big.closed, [{ code: 4400, reason: 'message too large' }], 'the default limit is 1 MiB');
  const exact = rig();
  const m = j({ t: 'auth', token: 'tok-ana' });
  const e = exact.newServer({ maxMessageChars: m.length });
  await e.receive(m);
  assert.equal(e.principal?.id, 'ana', 'a message exactly at the limit is accepted');
});

test('an unknown message type is answered, with a short echo of it, and the socket stays open', async () => {
  const { r, s, last } = await login();
  await s.receive(j({ t: 'zzz', id: 'q1' }));
  assert.deepEqual(last(), { t: 'err', id: 'q1', error: { code: 'bad_request', message: 'unknown message type "zzz"' } });
  await s.receive(j({ t: 'y'.repeat(50), id: 'q2' }));
  assert.equal(last().error.message, `unknown message type "${'y'.repeat(20)}"`);
  assert.equal(r.closed.length, 0);
});

test('the connection is closed for a message that is not JSON, only by "closed" state, and nothing more is read after', async () => {
  const { r, s } = await login();
  assert.equal(s.closed, false);
  await s.receive('{');
  assert.equal(s.closed, true);
  r.toClient.length = 0;
  await s.receive(j({ t: 'req', id: 'a', method: 'echo' }));
  assert.deepEqual(r.toClient, []);
  assert.equal(r.closed.length, 1, 'closed once');
});

test('a second auth is refused with its own reason', async () => {
  const { r, s } = await login();
  await s.receive(AUTH);
  assert.deepEqual(r.closed, [{ code: 4400, reason: 'already authenticated' }]);
  assert.equal(s.closed, true);
});

test('the auth timeout applies while waiting and while deciding, never once ready, and can be set', async () => {
  const r = rig();
  const a = r.newServer({ authTimeoutMs: 50 });
  r.t.now += 49;
  a.tick();
  assert.equal(r.closed.length, 0);
  r.t.now += 1;
  a.tick();
  assert.deepEqual(r.closed, [{ code: 4401, reason: 'authentication timed out' }]);
  r.closed.length = 0;
  let release!: (p: Principal | null) => void;
  const b = r.newServer({ authenticate: () => new Promise<Principal | null>((res) => (release = res)) });
  const pending = b.receive(AUTH);
  r.t.now += 10_000;
  b.tick();
  assert.deepEqual(r.closed, [{ code: 4401, reason: 'authentication timed out' }], 'still deciding: closed');
  release({ id: 'ana' });
  await pending;
  assert.equal(r.toClient.length, 0);
  r.closed.length = 0;
  const c = r.newServer();
  await c.receive(AUTH);
  r.t.now += 10_000_000;
  c.tick();
  assert.equal(r.closed.length, 0, 'a ready connection is not timed out');
  assert.equal(c.closed, false);
});

test('credentials: a token must be a non-empty string of at most 4096 characters; a throwing or null authenticator is a failure', async () => {
  const seen: string[] = [];
  const authenticate = (t: string) => {
    seen.push(t);
    return t === 'boom' ? (() => { throw new Error('db down'); })() : { id: 'u' };
  };
  for (const token of ['', 'x'.repeat(4097), 5, null, undefined, 'boom']) {
    const r = rig();
    const s = r.newServer({ authenticate });
    await s.receive(j({ t: 'auth', token }));
    assert.deepEqual(r.closed, [{ code: 4401, reason: 'unauthorized' }], JSON.stringify(token)?.slice(0, 20));
    assert.deepEqual(JSON.parse(r.toClient[0]!), { t: 'err', error: { code: 'unauthorized', message: 'that credential was not accepted' } });
    assert.equal(s.principal, undefined);
  }
  assert.deepEqual(seen, ['boom'], 'the authenticator is never asked about a malformed token');
  for (const token of ['x', 'x'.repeat(4096)]) {
    const r = rig();
    const s = r.newServer({ authenticate });
    await s.receive(j({ t: 'auth', token }));
    assert.equal(s.principal?.id, 'u');
  }
});

test('the failed-attempt counter is optional and keyed by the remote address (default: one shared key)', async () => {
  const f = new Failures(1, 60_000, { now: () => 0 });
  const r = rig();
  const a = r.newServer({ failures: f });
  await a.receive(j({ t: 'auth', token: 'wrong' }));
  const b = r.newServer({ failures: f });
  await b.receive(AUTH);
  assert.deepEqual(r.closed.at(-1), { code: 4429, reason: 'too many failed attempts' }, 'no remote given: the same key');
  const c = r.newServer({ failures: f, remote: '1.2.3.4' });
  await c.receive(AUTH);
  assert.equal(c.principal?.id, 'ana');
  const d = rig().newServer();
  await d.receive(j({ t: 'auth', token: 'wrong' }));
  assert.equal(d.closed, true, 'no counter configured: still a clean failure');
});

test('auth_ok carries a resume token, and the token is a signed record of the person and their subscriptions', async () => {
  const { r, s } = await login();
  await s.receive(j({ t: 'sub', id: 'q1', sub: 's1', topic: 'files', params: { owner: 'ana' } }));
  await s.receive(j({ t: 'sub', id: 'q2', sub: 's2', topic: 'chat', params: {} }));
  const token = JSON.parse(r.toClient.at(-1)!).resume as string;
  const d = verify('resume-secret', 'ws-rpc-resume', token, r.t.now);
  assert.equal(d['who'], 'ana');
  assert.deepEqual(d['subs'], [{ id: 's1', topic: 'files', params: { owner: 'ana' } }, { id: 's2', topic: 'chat', params: {} }]);
  assert.throws(() => verify('resume-secret', 'something-else', token, r.t.now));
  assert.throws(() => verify('resume-secret', 'ws-rpc-resume', token, r.t.now + 5 * 60_000 + 1), 'it lapses after five minutes by default');
  const short = rig().newServer({ resumeTtlMs: 1000 });
  const r2 = rig();
  const s2 = r2.newServer({ resumeTtlMs: 1000 });
  void short;
  await s2.receive(AUTH);
  const t2 = JSON.parse(r2.toClient.at(-1)!);
  assert.deepEqual([t2.t, t2.restored, t2.missed, t2.dropped], ['auth_ok', [], [], []]);
  assert.doesNotThrow(() => verify('resume-secret', 'ws-rpc-resume', t2.resume, r2.t.now + 1000));
  assert.throws(() => verify('resume-secret', 'ws-rpc-resume', t2.resume, r2.t.now + 1001));
});

const tokenFor = (subs: unknown, who = 'ana', now = 1_000_000) => sign('resume-secret', 'ws-rpc-resume', { who, subs }, 60_000, now);

test('resuming drops, one by one, what cannot be attached: bad id, unknown topic, non-object params, refused by the topic', async () => {
  const subs = [
    { id: 'bad id', topic: 'chat', params: {} },
    { id: 'no-topic', topic: 'nowhere', params: {} },
    { id: 'proto', topic: 'constructor', params: {} },
    { id: 'str-params', topic: 'chat', params: 'x' },
    { id: 'arr-params', topic: 'chat', params: [] },
    { id: 'null-params', topic: 'chat', params: null },
    { id: 'refused', topic: 'files', params: { owner: 'bo' } },
    { id: 'good', topic: 'chat', params: {} },
    { id: 'good2', topic: 'files', params: { owner: 'ana' } },
  ];
  const r = rig();
  const s = r.newServer();
  await s.receive(j({ t: 'auth', token: 'tok-ana', resume: { token: tokenFor(subs), seqs: {} } }));
  const ok = JSON.parse(r.toClient.at(-1)!);
  assert.deepEqual(ok.restored, ['good', 'good2']);
  assert.deepEqual(ok.dropped, ['bad id', 'no-topic', 'proto', 'str-params', 'arr-params', 'null-params', 'refused']);
  assert.deepEqual(s.subscriptions, ['good', 'good2']);
});

test('resuming is bounded by the subscription limit, and a token whose list is not a list is dropped', async () => {
  const subs = [1, 2, 3, 4].map((n) => ({ id: `s${n}`, topic: 'chat', params: {} }));
  const r = rig();
  const s = r.newServer({ maxSubscriptions: 2 });
  await s.receive(j({ t: 'auth', token: 'tok-ana', resume: { token: tokenFor(subs), seqs: {} } }));
  assert.deepEqual(JSON.parse(r.toClient.at(-1)!).restored, ['s1', 's2']);
  const many = Array.from({ length: 150 }, (_, n) => ({ id: `m${n}`, topic: 'chat', params: {} }));
  const s2 = r.newServer();
  await s2.receive(j({ t: 'auth', token: 'tok-ana', resume: { token: tokenFor(many), seqs: {} } }));
  assert.equal(s2.subscriptions.length, 100, 'the default limit is 100');
  const s3 = r.newServer();
  await s3.receive(j({ t: 'auth', token: 'tok-ana', resume: { token: tokenFor('not a list'), seqs: {} } }));
  const ok = JSON.parse(r.toClient.at(-1)!);
  assert.deepEqual([ok.restored, ok.dropped], [[], ['*']]);
});

test('a resume offer that is not a token object is ignored, and seqs that are not numbers replay nothing', async () => {
  for (const resume of ['junk', 5, null, [], {}, { token: 5 }, { token: null, seqs: {} }]) {
    const r = rig();
    const s = r.newServer();
    await s.receive(j({ t: 'auth', token: 'tok-ana', resume }));
    const ok = JSON.parse(r.toClient.at(-1)!);
    assert.deepEqual([ok.t, ok.restored, ok.missed, ok.dropped], ['auth_ok', [], [], []], JSON.stringify(resume));
  }
  const r = rig();
  r.hub.publish(ev('chat.message.sent', 'old1'));
  r.hub.publish(ev('chat.message.sent', 'old2'));
  const subs = [{ id: 's1', topic: 'chat', params: {} }];
  for (const seqs of ['x', [1], { s1: 'one' }, { s1: null }, undefined, { other: 1 }]) {
    r.toClient.length = 0;
    const s = r.newServer();
    await s.receive(j({ t: 'auth', token: 'tok-ana', resume: { token: tokenFor(subs), seqs } }));
    const ok = JSON.parse(r.toClient[0]!);
    assert.deepEqual([ok.restored, ok.missed], [['s1'], []], JSON.stringify(seqs));
    assert.equal(r.toClient.length, 1, `no replay for seqs ${JSON.stringify(seqs)}`);
  }
  r.toClient.length = 0;
  const s = r.newServer();
  await s.receive(j({ t: 'auth', token: 'tok-ana', resume: { token: tokenFor(subs), seqs: { s1: 1 } } }));
  const msgs = r.toClient.map((x) => JSON.parse(x));
  assert.deepEqual(msgs.map((m) => m.t), ['evt', 'auth_ok'], 'a number replays what came after it, before auth_ok');
  assert.equal(msgs[0].seq, 2);
});

test('the server tells the client which subscriptions it could not fully replay', async () => {
  const r = rig('tok-ana', 2);
  for (const id of ['a', 'b', 'c', 'd']) r.hub.publish(ev('chat.message.sent', id));
  const s = r.newServer();
  const subs = [{ id: 's1', topic: 'chat', params: {} }, { id: 's2', topic: 'chat', params: {} }];
  await s.receive(j({ t: 'auth', token: 'tok-ana', resume: { token: tokenFor(subs), seqs: { s1: 0, s2: 3 } } }));
  const ok = JSON.parse(r.toClient.filter((x) => JSON.parse(x).t === 'auth_ok')[0]!);
  assert.deepEqual([ok.restored, ok.missed], [['s1', 's2'], ['s1']]);
});

test('subscribe: the reply names the sub, whether replay was missed, and a fresh resume token; after must be a number', async () => {
  const { r, s, last } = await login();
  for (const id of ['a', 'b', 'c']) r.hub.publish(ev('chat.message.sent', id));
  await s.receive(j({ t: 'sub', id: 'q1', sub: 's1', topic: 'chat', params: {}, after: 1 }));
  const res = r.toClient.map((x) => JSON.parse(x));
  assert.deepEqual(res.filter((m) => m.t === 'evt').map((m) => m.seq), [2, 3], 'replayed after seq 1, before the reply');
  assert.equal(res.at(-1).t, 'res');
  assert.deepEqual(res.at(-1).result, { sub: 's1', missed: false });
  assert.equal(verify('resume-secret', 'ws-rpc-resume', res.at(-1).resume, r.t.now)['who'], 'ana');
  r.toClient.length = 0;
  await s.receive(j({ t: 'sub', id: 'q2', sub: 's2', topic: 'chat', params: {}, after: '1' }));
  assert.deepEqual(r.toClient.map((x) => JSON.parse(x).t), ['res'], 'a string is not a position: no replay');
  await s.receive(j({ t: 'sub', id: 'q3', sub: 's3', topic: 'chat', params: {}, after: 0 }));
  assert.equal(r.toClient.filter((x) => JSON.parse(x).t === 'evt').length, 3 + 0, 'after 0 replays everything held (after:0 is a number)');
  await s.receive(j({ t: 'sub', id: 'q4', sub: 's4', topic: 'chat', params: {}, after: 99 }));
  assert.equal(last().result.missed, true, 'a position this hub never issued cannot be vouched for');
  const small = rig('tok-ana', 2);
  for (const id of ['a', 'b', 'c', 'd']) small.hub.publish(ev('chat.message.sent', id));
  const s2 = small.newServer();
  await s2.receive(AUTH);
  await s2.receive(j({ t: 'sub', id: 'q', sub: 's', topic: 'chat', params: {}, after: 0 }));
  assert.equal(JSON.parse(small.toClient.at(-1)!).result.missed, true);
});

test('subscribe error replies: too many, no such topic (including inherited names), forbidden; the limit does not stop a re-subscribe', async () => {
  const { s, last } = await login({ maxSubscriptions: 2 });
  const sub = (id: string, topic: string, params: unknown = {}) => s.receive(j({ t: 'sub', id: 'q', sub: id, topic, params }));
  await sub('a', 'chat');
  await sub('b', 'chat');
  await sub('c', 'chat');
  assert.deepEqual(last(), { t: 'err', id: 'q', error: { code: 'too_many', message: 'too many subscriptions on this connection' } });
  await sub('b', 'chat');
  assert.equal(last().t, 'res', 'replacing an existing sub id is not a new subscription');
  assert.deepEqual(s.subscriptions, ['a', 'b']);
  await sub('a', 'nowhere');
  assert.deepEqual(last(), { t: 'err', id: 'q', error: { code: 'not_found', message: 'no such topic' } });
  await sub('a', 'constructor');
  assert.equal(last().error.code, 'not_found');
  await sub('a', 'toString');
  assert.equal(last().error.code, 'not_found');
  assert.deepEqual(s.subscriptions, ['a', 'b'], 'a failed subscribe leaves the old one alone');
  await sub('a', 'files', { owner: 'bo' });
  assert.deepEqual(last(), { t: 'err', id: 'q', error: { code: 'forbidden', message: 'you may not subscribe to that' } });
  const d = await login();
  for (let n = 0; n < 100; n++) await d.s.receive(j({ t: 'sub', id: 'q', sub: `s${n}`, topic: 'chat', params: {} }));
  await d.s.receive(j({ t: 'sub', id: 'q', sub: 'one-more', topic: 'chat', params: {} }));
  assert.equal(d.last().error.code, 'too_many', 'the default limit is 100');
});

test('subscriptions are listed in order, and unsubscribe answers with the sub and a fresh token', async () => {
  const { r, s, last } = await login();
  for (const id of ['b', 'c', 'a']) await s.receive(j({ t: 'sub', id: 'q', sub: id, topic: 'chat', params: {} }));
  assert.deepEqual(s.subscriptions, ['a', 'b', 'c']);
  await s.receive(j({ t: 'unsub', id: 'u1', sub: 'b' }));
  const m = last();
  assert.deepEqual([m.t, m.id, m.result], ['res', 'u1', { sub: 'b' }]);
  const d = verify('resume-secret', 'ws-rpc-resume', m.resume, r.t.now);
  assert.deepEqual((d['subs'] as { id: string }[]).map((x) => x.id), ['c', 'a'], 'the token no longer holds the one just removed');
  await s.receive(j({ t: 'unsub', id: 'u2', sub: 'b' }));
  assert.deepEqual(last(), { t: 'err', id: 'u2', error: { code: 'not_found', message: 'no such subscription' } });
  await s.receive(j({ t: 'unsub', id: 'u3', sub: 7 }));
  assert.equal(last().error.code, 'not_found');
  await s.receive(j({ t: 'unsub', id: 'u4' }));
  assert.equal(last().error.code, 'not_found');
  await s.receive(j({ t: 'unsub', id: 'u5', sub: 'constructor' }));
  assert.equal(last().error.code, 'not_found');
});

test('a topic carries what its types say: exact names match only themselves, "x.*" matches by prefix, a list matches any', async () => {
  const cat2 = new Catalogue(['a.b.c', 'a.b.cd', 'a.x.y', 'ab.x.y', 'q.r.s', 'f.file.created', 'f.file.deleted'].map((type) => ({ type, version: 1, owner: 'x', description: 'd', fields: {} })));
  const e2 = (type: string) => cat2.make('urn:t', type, {});
  const { r, s } = await login({
    topics: {
      exact: { types: ['a.b.c'], allow: () => () => true },
      prefix: { types: ['a.*'], allow: () => () => true },
      either: { types: ['q.r.s', 'f.*'], allow: () => () => true },
      none: { types: [], allow: () => () => true },
    },
  });
  for (const t of ['exact', 'prefix', 'either', 'none']) await s.receive(j({ t: 'sub', id: 'q', sub: t, topic: t, params: {} }));
  r.toClient.length = 0;
  for (const t of ['a.b.c', 'a.b.cd', 'a.x.y', 'ab.x.y', 'q.r.s', 'f.file.created']) r.hub.publish(e2(t));
  const got: Record<string, string[]> = {};
  for (const m of r.toClient.map((x) => JSON.parse(x))) (got[m.sub] ??= []).push(m.event.type);
  assert.deepEqual(got['exact'], ['a.b.c']);
  assert.deepEqual(got['prefix'], ['a.b.c', 'a.b.cd', 'a.x.y'], 'a.* is a prefix on the dot: ab.x.y is not included');
  assert.deepEqual(got['either'], ['q.r.s', 'f.file.created']);
  assert.equal(got['none'], undefined);
});

test('events go out as {t:"evt",sub,seq,event}; a backed-up client is closed once, and only a ready connection receives', async () => {
  const { r, s } = await login();
  await s.receive(j({ t: 'sub', id: 'q', sub: 's1', topic: 'chat', params: {} }));
  r.toClient.length = 0;
  const e = ev('chat.message.sent', 'm1');
  const seq = r.hub.publish(e);
  assert.deepEqual(JSON.parse(r.toClient[0]!), { t: 'evt', sub: 's1', seq, event: e });
  s.closedByPeer();
  r.hub.publish(ev('chat.message.sent', 'm2'));
  assert.equal(r.toClient.length, 1, 'nothing after the close');
  assert.equal(r.closed.length, 0, 'closedByPeer does not close the socket again');
  const b = rig();
  let up = false;
  const s2 = b.newServer({ backedUp: () => up });
  await s2.receive(AUTH);
  await s2.receive(j({ t: 'sub', id: 'q', sub: 's1', topic: 'chat', params: {} }));
  up = true;
  b.hub.publish(ev('chat.message.sent', 'x'));
  b.hub.publish(ev('chat.message.sent', 'y'));
  assert.equal(b.closed.length, 1, 'closed once, not per event');
});

test('requests: method and params arrive as sent, undefined becomes null, ids are freed, errors are exact', async () => {
  const calls: unknown[][] = [];
  const { r, s, last } = await login({
    methods: {
      nothing: (p, who) => void calls.push([p, who.id]),
      boom: () => { throw new Error('secret'); },
      bad: () => { throw new RpcError('nope', 'not allowed'); },
      zero: () => 0,
    },
  });
  await s.receive(j({ t: 'req', id: 'a', method: 'nothing' }));
  assert.deepEqual(last(), { t: 'res', id: 'a', result: null });
  assert.deepEqual(calls, [[undefined, 'ana']]);
  await s.receive(j({ t: 'req', id: 'a', method: 'zero' }));
  assert.deepEqual(last(), { t: 'res', id: 'a', result: 0 }, 'a finished id may be reused; 0 is a result, not nothing');
  await s.receive(j({ t: 'req', id: 'a', method: 'boom' }));
  assert.deepEqual(last(), { t: 'err', id: 'a', error: { code: 'internal', message: 'something went wrong' } });
  await s.receive(j({ t: 'req', id: 'a', method: 'bad' }));
  assert.deepEqual(last(), { t: 'err', id: 'a', error: { code: 'nope', message: 'not allowed' } });
  await s.receive(j({ t: 'req', id: 'a', method: 'zero' }));
  assert.equal(last().t, 'res', 'ids are freed after an error too');
  await s.receive(j({ t: 'req', id: 'b' }));
  assert.deepEqual(last(), { t: 'err', id: 'b', error: { code: 'bad_request', message: 'a request needs a method' } });
  await s.receive(j({ t: 'req', id: 'b', method: 5 }));
  assert.equal(last().error.message, 'a request needs a method');
  await s.receive(j({ t: 'req', id: 'b', method: 'x'.repeat(100) }));
  assert.deepEqual(last(), { t: 'err', id: 'b', error: { code: 'method_not_found', message: `no method "${'x'.repeat(60)}"` } });
  for (const m of ['__proto__', 'toString', 'hasOwnProperty', 'constructor']) {
    await s.receive(j({ t: 'req', id: 'b', method: m }));
    assert.equal(last().error.code, 'method_not_found', m);
  }
  assert.equal(r.closed.length, 0);
});

test('request errors say why: id in use, too many at once (default 32), and an answer is dropped once the connection is closed', async () => {
  const gate: (() => void)[] = [];
  const { r, s, last } = await login({ methods: { hold: () => new Promise((res) => gate.push(() => res('done'))) } });
  const first = s.receive(j({ t: 'req', id: 'a', method: 'hold' }));
  await s.receive(j({ t: 'req', id: 'a', method: 'hold' }));
  assert.deepEqual(last(), { t: 'err', id: 'a', error: { code: 'bad_request', message: 'that id is still in use' } });
  const rest: Promise<void>[] = [first];
  for (let n = 0; n < 31; n++) rest.push(s.receive(j({ t: 'req', id: `x${n}`, method: 'hold' })));
  await s.receive(j({ t: 'req', id: 'over', method: 'hold' }));
  assert.deepEqual(last(), { t: 'err', id: 'over', error: { code: 'too_many', message: 'too many requests at once' } });
  s.closedByPeer();
  r.toClient.length = 0;
  for (const g of gate) g();
  await Promise.all(rest);
  assert.deepEqual(r.toClient, [], 'nothing is sent to a closed connection');
});

test('a method name from the client never reaches an inherited property, even one that looks callable', async () => {
  const { s, last } = await login({ methods: Object.create({ inherited: () => 'leak' }) as Record<string, never> });
  await s.receive(j({ t: 'req', id: 'a', method: 'inherited' }));
  assert.equal(last().error.code, 'method_not_found');
  const t = await login({ topics: Object.create({ inherited: { types: ['chat.*'], allow: () => () => true } }) as Record<string, never> });
  await t.s.receive(j({ t: 'sub', id: 'q', sub: 's', topic: 'inherited', params: {} }));
  assert.equal(t.last().error.code, 'not_found');
});

// ---- client

const bare = (o: Partial<ConstructorParameters<typeof RpcClient>[0]> = {}) => {
  const sent: string[] = [];
  const states: string[] = [];
  const resyncs: string[] = [];
  const t = { now: 5_000 };
  const c = new RpcClient({ send: (x) => void sent.push(x), token: () => 'tok', now: () => t.now, onState: (s) => void states.push(s), onResync: (s) => void resyncs.push(s), ...o });
  const up = (extra: Record<string, unknown> = {}) => {
    c.onOpen();
    c.onMessage(j({ t: 'auth_ok', resume: 'R1', restored: [], missed: [], ...extra }));
  };
  const last = () => JSON.parse(sent.at(-1)!);
  return { c, sent, states, resyncs, t, up, last };
};

test('client: states are reported once each, and open sends auth with the current token and, when known, the resume offer', async () => {
  const { c, sent, states, up, last } = bare();
  assert.equal(c.state, 'closed');
  c.onOpen();
  assert.deepEqual(last(), { t: 'auth', token: 'tok' });
  assert.equal(c.state, 'authenticating');
  c.onOpen();
  assert.deepEqual(states, ['authenticating'], 'no repeat for the same state');
  c.onMessage(j({ t: 'auth_ok', resume: 'R1', restored: [], missed: [] }));
  assert.deepEqual(states, ['authenticating', 'ready']);
  c.onClose();
  c.onClose();
  assert.deepEqual(states, ['authenticating', 'ready', 'closed']);
  const sp = c.subscribe('chat', { a: 1 }, () => {});
  void sp.catch(() => {});
  c.onOpen();
  assert.deepEqual(last(), { t: 'auth', token: 'tok', resume: { token: 'R1', seqs: {} } }, 'a sub with no events yet has no position');
  assert.equal(sent.filter((x) => JSON.parse(x).t === 'auth').length, 3);
  void up;
});

test('client: request messages carry an id, method and params (null when none), and answers are matched by id', async () => {
  const { c, sent, up, last } = bare();
  up();
  const a = c.request('m1');
  assert.deepEqual(last(), { t: 'req', id: 'r1', method: 'm1', params: null });
  const b = c.request('m2', { x: 1 });
  assert.deepEqual(last(), { t: 'req', id: 'r2', method: 'm2', params: { x: 1 } });
  const z = c.request('m3', 0);
  assert.equal(last().params, 0);
  void sent;
  c.onMessage(j({ t: 'res', id: 'r2', result: 'two' }));
  c.onMessage(j({ t: 'res', id: 'r2', result: 'again' }));
  c.onMessage(j({ t: 'res', id: 'nope', result: 'x' }));
  c.onMessage(j({ t: 'res', id: 5, result: 'x' }));
  c.onMessage(j({ t: 'res', result: 'x' }));
  c.onMessage(j({ t: 'res', id: 'r1', result: 'one' }));
  assert.equal(await b, 'two');
  assert.equal(await a, 'one');
  const settled = await Promise.race([z.then(() => 'resolved'), new Promise((res) => setImmediate(() => res('pending')))]);
  assert.equal(settled, 'pending', 'an answer for another id never reaches this caller');
});

test('client: error answers become RpcFailed with the code and message, with defaults, and only for the matching id', async () => {
  const { c, up } = bare();
  up();
  const a = c.request('a');
  const b = c.request('b');
  const d = c.request('c');
  const e = c.request('d');
  c.onMessage(j({ t: 'err', id: 'r1', error: { code: 'conflict', message: 'taken' } }));
  c.onMessage(j({ t: 'err', id: 'r2' }));
  c.onMessage(j({ t: 'err', id: 'r3', error: [] }));
  c.onMessage(j({ t: 'err', id: 'r4', error: { code: 7, message: 8 } }));
  c.onMessage(j({ t: 'err', id: 'other', error: { code: 'x', message: 'y' } }));
  c.onMessage(j({ t: 'err', error: { code: 'x', message: 'y' } }));
  await assert.rejects(a, (x: RpcFailed) => x instanceof RpcFailed && x.code === 'conflict' && x.message === 'taken');
  await assert.rejects(b, (x: RpcFailed) => x.code === 'error' && x.message === 'failed');
  await assert.rejects(d, (x: RpcFailed) => x.code === 'error' && x.message === 'failed');
  await assert.rejects(e, (x: RpcFailed) => x.code === '7' && x.message === '8');
});

test('client: a res that carries a resume token keeps it for the next connection, even with no waiting caller', async () => {
  const { c, up, last } = bare();
  up();
  c.onMessage(j({ t: 'res', id: 'zzz', result: 1, resume: 'R2' }));
  c.onMessage(j({ t: 'res', id: 'zzz', result: 1, resume: 5 }));
  c.onClose();
  c.onOpen();
  assert.equal(last().resume.token, 'R2');
  c.onMessage(j({ t: 'auth_ok', resume: 'R3', restored: [], missed: [] }));
  c.onClose();
  c.onOpen();
  assert.equal(last().resume.token, 'R3');
  c.onMessage(j({ t: 'auth_ok', resume: 7, restored: [], missed: [] }));
  c.onClose();
  c.onOpen();
  assert.equal(last().resume.token, 'R3', 'a non-string resume is not taken');
});

test('client: hostile or odd server text never throws and never reaches a handler', async () => {
  const { c, up } = bare();
  up();
  const got: unknown[] = [];
  const p = c.subscribe('chat', {}, (e) => got.push(e));
  c.onMessage(j({ t: 'res', id: 'r2', result: { sub: 's1' } }));
  const h = await p;
  const e = ev('chat.message.sent', 'm');
  for (const text of ['null', '5', '"x"', '[]', '{', '{}', j({ t: 5 }), j({ t: 'evt', sub: 5, seq: 1, event: e }), j({ t: 'evt', sub: h.sub, seq: '1', event: e }), j({ t: 'evt', sub: h.sub, seq: 1, event: 'no' }), j({ t: 'evt', sub: h.sub, seq: 1, event: null }), j({ t: 'evt', sub: h.sub, seq: 1, event: [] }), j({ t: 'evt', sub: 'ghost', seq: 1, event: e })]) {
    assert.doesNotThrow(() => c.onMessage(text), text);
  }
  assert.deepEqual(got, []);
  c.onMessage(j({ t: 'evt', sub: h.sub, seq: 0, event: e }));
  assert.equal(got.length, 1, 'the first event is accepted whatever its number, including 0');
  c.onMessage(j({ t: 'evt', sub: h.sub, seq: 0, event: e }));
  assert.equal(got.length, 1);
});

test('client: the connection dropping fails what was sent, keeps what was waiting, and marks subscriptions not live', async () => {
  const { c, sent, up } = bare();
  up();
  const a = c.request('a');
  c.onClose();
  await assert.rejects(a, (x: RpcFailed) => x.code === 'connection_lost' && x.message === 'the connection closed before an answer');
  const queued = c.request('later');
  c.onClose();
  sent.length = 0;
  up();
  assert.equal(sent.filter((x) => JSON.parse(x).t === 'req').length, 1, 'the queued request goes out once, after auth');
  c.onMessage(j({ t: 'res', id: JSON.parse(sent.at(-1)!).id, result: 'ok' }));
  assert.equal(await queued, 'ok');
});

test('client: queued requests are sent in order, once, and the queue counts only requests not yet sent', async () => {
  const { c, sent, up } = bare({ maxQueued: 2 });
  c.request('a').catch(() => {});
  c.request('b').catch(() => {});
  await assert.rejects(c.request('c'), (x: RpcFailed) => x.code === 'queue_full' && x.message === 'too many requests waiting for the connection');
  up();
  assert.deepEqual(sent.map((x) => JSON.parse(x)).filter((m) => m.t === 'req').map((m) => m.method), ['a', 'b']);
  c.onMessage(j({ t: 'auth_ok', resume: 'R', restored: [], missed: [] }));
  assert.equal(sent.filter((x) => JSON.parse(x).t === 'req').length, 2, 'not sent again on a repeated auth_ok');
  const d = bare({ maxQueued: 2 });
  d.up();
  d.c.request('x').catch(() => {});
  d.c.request('y').catch(() => {});
  d.c.onOpen();
  const pq = [d.c.request('p'), d.c.request('q')];
  await assert.rejects(d.c.request('over'), (x: RpcFailed) => x.code === 'queue_full');
  d.c.onMessage(j({ t: 'auth_ok', resume: 'R', restored: [], missed: [] }));
  assert.deepEqual(d.sent.map((x) => JSON.parse(x)).filter((m) => m.t === 'req').slice(-2).map((m) => m.method), ['p', 'q'], 'the two that fit were kept and sent');
  d.c.onMessage(j({ t: 'res', id: 'r3', result: 'P' }));
  d.c.onMessage(j({ t: 'res', id: 'r4', result: 'Q' }));
  assert.deepEqual(await Promise.all(pq), ['P', 'Q']);
  const def = new RpcClient({ send: () => {}, token: () => 't' });
  for (let n = 0; n < 100; n++) def.request('m').catch(() => {});
  await assert.rejects(def.request('m'), (x: RpcFailed) => x.code === 'queue_full', 'the default queue is 100');
});

test('client: unanswered requests are bounded, so a stalled server cannot grow the table without end', async () => {
  const { c, sent, up } = bare({ maxPending: 3 });
  up();
  const ps = [c.request('a'), c.request('b'), c.request('c')];
  await assert.rejects(c.request('d'), (x: RpcFailed) => x.code === 'too_many' && x.message === 'too many requests are waiting for an answer');
  assert.equal(sent.filter((x) => JSON.parse(x).t === 'req').length, 3, 'the refused one was never sent');
  c.onMessage(j({ t: 'res', id: 'r1', result: 1 }));
  const e = c.request('e');
  c.onMessage(j({ t: 'res', id: 'r5', result: 5 }));
  assert.equal(await e, 5, 'room is freed by an answer');
  assert.equal(await ps[0], 1);
  const def = new RpcClient({ send: () => {}, token: () => 't' });
  def.onOpen();
  def.onMessage(j({ t: 'auth_ok', resume: 'R', restored: [], missed: [] }));
  for (let n = 0; n < 1000; n++) def.request('m').catch(() => {});
  await assert.rejects(def.request('m'), (x: RpcFailed) => x.code === 'too_many', 'the default is 1000');
});

test('client: timeouts fail only what has waited long enough, using the configured limit', async () => {
  const { c, t, up } = bare({ requestTimeoutMs: 100 });
  up();
  const old = c.request('old');
  t.now += 60;
  const fresh = c.request('fresh');
  t.now += 39;
  c.tick();
  c.onMessage(j({ t: 'res', id: 'r2', result: 'fresh ok' }));
  assert.equal(await fresh, 'fresh ok', 'a request is not failed early');
  t.now += 1;
  c.tick();
  await assert.rejects(old, (x: RpcFailed) => x.code === 'timeout' && x.message === 'no answer in time');
  const p = c.request('p');
  t.now += 100;
  c.tick();
  await assert.rejects(p, (x: RpcFailed) => x.code === 'timeout');
  c.onMessage(j({ t: 'res', id: 'r3', result: 'late' }));
});

test('client: queued requests time out too, and a request sent after the timeout is not resent', async () => {
  const { c, t, sent, up } = bare({ requestTimeoutMs: 10 });
  const a = c.request('a');
  t.now += 10;
  c.tick();
  await assert.rejects(a, (x: RpcFailed) => x.code === 'timeout');
  up();
  assert.equal(sent.filter((x) => JSON.parse(x).t === 'req').length, 0);
});

test('client: subscribing sends sub with topic and params, each event once and in order, stop sends unsub, failure forgets the sub', async () => {
  const { c, sent, up, last } = bare();
  up();
  const got: string[] = [];
  const p = c.subscribe('files', { owner: 'ana' }, (e) => got.push(String(e.data['id'])));
  assert.deepEqual(last(), { t: 'sub', id: 'r2', sub: 's1', topic: 'files', params: { owner: 'ana' } });
  c.onMessage(j({ t: 'res', id: 'r2', result: { sub: 's1', missed: false } }));
  const h = await p;
  assert.equal(h.sub, 's1');
  c.onMessage(j({ t: 'evt', sub: 's1', seq: 1, event: ev('files.file.created', 'a') }));
  c.onMessage(j({ t: 'evt', sub: 's1', seq: 2, event: ev('files.file.created', 'b') }));
  c.onMessage(j({ t: 'evt', sub: 's1', seq: 2, event: ev('files.file.created', 'dup') }));
  assert.deepEqual(got, ['a', 'b']);
  const stopping = h.stop();
  assert.deepEqual(last(), { t: 'unsub', id: 'r3', sub: 's1' });
  c.onMessage(j({ t: 'res', id: 'r3', result: { sub: 's1' } }));
  await stopping;
  await h.stop();
  assert.equal(sent.filter((x) => JSON.parse(x).t === 'unsub').length, 1, 'stopping twice sends one unsub');
  c.onMessage(j({ t: 'evt', sub: 's1', seq: 3, event: ev('files.file.created', 'c') }));
  assert.deepEqual(got, ['a', 'b'], 'nothing after stop');
  const bad = c.subscribe('files', { owner: 'bo' }, () => {});
  c.onMessage(j({ t: 'err', id: 'r5', error: { code: 'forbidden', message: 'no' } }));
  await assert.rejects(bad, (x: RpcFailed) => x.code === 'forbidden');
  c.onClose();
  sent.length = 0;
  up();
  assert.equal(sent.filter((x) => JSON.parse(x).t === 'sub').length, 0, 'a refused subscription is not asked for again');
  assert.deepEqual(JSON.parse(sent[0]!), { t: 'auth', token: 'tok', resume: { token: 'R1', seqs: {} } });
});

test('client: stopping while offline or before the server confirmed sends no unsub', async () => {
  const { c, sent, up } = bare();
  up();
  const p = c.subscribe('chat', {}, () => {});
  c.onMessage(j({ t: 'res', id: 'r2', result: { sub: 's1' } }));
  const h = await p;
  c.onClose();
  sent.length = 0;
  await h.stop();
  assert.deepEqual(sent, []);
  const q = bare();
  q.up();
  const p2 = q.c.subscribe('chat', {}, () => {});
  p2.catch(() => {});
  q.c.onClose();
  q.sent.length = 0;
  q.c.onOpen();
  assert.equal(JSON.parse(q.sent[0]!).t, 'auth');
});

test('client: after a reconnect, what the server kept is live again and the rest is asked for again from the last event seen', async () => {
  const { c, sent, resyncs, up } = bare();
  up();
  const p1 = c.subscribe('files', { owner: 'ana' }, () => {});
  c.onMessage(j({ t: 'res', id: 'r2', result: { sub: 's1' } }));
  await p1;
  const p2 = c.subscribe('chat', { z: 1 }, () => {});
  c.onMessage(j({ t: 'res', id: 'r4', result: { sub: 's3' } }));
  await p2;
  c.onMessage(j({ t: 'evt', sub: 's3', seq: 9, event: ev('chat.message.sent', 'm') }));
  c.onClose();
  sent.length = 0;
  c.onOpen();
  assert.deepEqual(JSON.parse(sent[0]!).resume, { token: 'R1', seqs: { s3: 9 } });
  sent.length = 0;
  c.onMessage(j({ t: 'auth_ok', resume: 'R9', restored: ['s1'], missed: [] }));
  const subs = sent.map((x) => JSON.parse(x));
  assert.deepEqual(subs, [{ t: 'sub', id: 'r5', sub: 's3', topic: 'chat', params: { z: 1 }, after: 9 }], 'only the one not restored, with its position');
  c.onMessage(j({ t: 'res', id: 'r5', result: { sub: 's3', missed: true } }));
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(resyncs, ['s3'], 'the server says its replay fell short');
  c.onClose();
  sent.length = 0;
  c.onOpen();
  c.onMessage(j({ t: 'auth_ok', resume: 'R10', restored: ['s1', 's3'], missed: ['s1'] }));
  assert.deepEqual(sent, [JSON.parse(JSON.stringify(sent))[0]].slice(0, 0).concat(sent.filter((x) => JSON.parse(x).t === 'auth')), 'both restored: nothing asked again');
  assert.deepEqual(resyncs, ['s3', 's1']);
});

test('client: a subscription asked for again without a known position has no "after", and a clean replay does not call resync', async () => {
  const { c, sent, resyncs, up } = bare();
  up();
  const p = c.subscribe('chat', {}, () => {});
  c.onMessage(j({ t: 'res', id: 'r2', result: { sub: 's1' } }));
  await p;
  c.onClose();
  sent.length = 0;
  c.onOpen();
  c.onMessage(j({ t: 'auth_ok', resume: 'R', restored: [] }));
  const again = JSON.parse(sent.at(-1)!);
  assert.deepEqual(again, { t: 'sub', id: 'r3', sub: 's1', topic: 'chat', params: {} });
  assert.equal('after' in again, false);
  c.onMessage(j({ t: 'res', id: 'r3', result: { sub: 's1', missed: false } }));
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(resyncs, []);
  c.onClose();
  c.onOpen();
  c.onMessage(j({ t: 'auth_ok', resume: 'R', restored: 'junk', missed: 'junk' }));
  assert.deepEqual(resyncs, [], 'a malformed restored/missed list is read as empty');
});

test('client: a subscription made while offline is sent once, by the queue, not a second time by the reconnect', async () => {
  const { c, sent, up } = bare();
  const p = c.subscribe('chat', {}, () => {});
  p.catch(() => {});
  up();
  const subs = sent.map((x) => JSON.parse(x)).filter((m) => m.t === 'sub');
  assert.equal(subs.length, 1);
  c.onMessage(j({ t: 'res', id: subs[0].id, result: { sub: 's1' } }));
  const h = await p;
  assert.equal(h.sub, 's1');
  const q = bare();
  const a = q.c.subscribe('chat', {}, () => {});
  const b = q.c.subscribe('files', { o: 1 }, () => {});
  a.catch(() => {});
  b.catch(() => {});
  q.up();
  assert.deepEqual(q.sent.map((x) => JSON.parse(x)).filter((m) => m.t === 'sub').map((m) => m.sub), ['s1', 's3'], 'each queued subscription is sent exactly once');
});

test('a closed connection does not run what it is sent', async () => {
  let ran = 0;
  const { s } = await login({ methods: { spy: () => void ran++ } });
  s.closedByPeer();
  await s.receive(j({ t: 'req', id: 'a', method: 'spy' }));
  await s.receive(j({ t: 'sub', id: 'b', sub: 's', topic: 'chat', params: {} }));
  assert.equal(ran, 0);
  assert.deepEqual(s.subscriptions, []);
});

test('an "after" that JSON can write but is not a finite number is not a position', async () => {
  const { r, s, last } = await login();
  r.hub.publish(ev('chat.message.sent', 'a'));
  await s.receive('{"t":"sub","id":"q","sub":"s1","topic":"chat","params":{},"after":1e999}');
  assert.deepEqual(last().result, { sub: 's1', missed: false });
  await s.receive('{"t":"sub","id":"q","sub":"s2","topic":"chat","params":{},"after":-1e999}');
  assert.equal(last().t, 'res');
});

test('client: what the server restored can be stopped with an unsub; what is asked for again too; what is not yet live cannot', async () => {
  const { c, sent, up } = bare();
  up();
  const p = c.subscribe('chat', {}, () => {});
  c.onMessage(j({ t: 'res', id: 'r2', result: { sub: 's1' } }));
  const h = await p;
  c.onClose();
  c.onOpen();
  c.onMessage(j({ t: 'auth_ok', resume: 'R', restored: ['s1'], missed: [] }));
  sent.length = 0;
  const done = h.stop();
  assert.deepEqual(sent.map((x) => JSON.parse(x).t), ['unsub'], 'restored by the server: live');
  c.onMessage(j({ t: 'res', id: JSON.parse(sent[0]!).id, result: {} }));
  await done;

  const b = bare();
  b.up();
  const p2 = b.c.subscribe('chat', {}, () => {});
  b.c.onMessage(j({ t: 'res', id: 'r2', result: { sub: 's1' } }));
  const h2 = await p2;
  b.c.onClose();
  b.c.onOpen();
  b.c.onMessage(j({ t: 'auth_ok', resume: 'R', restored: [], missed: [] }));
  const again = JSON.parse(b.sent.at(-1)!);
  assert.equal(again.t, 'sub');
  b.sent.length = 0;
  await h2.stop();
  assert.deepEqual(b.sent, [], 'asked for again but not yet confirmed: nothing to cancel (and not ready is no different)');

  const c3 = bare();
  c3.up();
  const p3 = c3.c.subscribe('chat', {}, () => {});
  c3.c.onMessage(j({ t: 'res', id: 'r2', result: { sub: 's1' } }));
  const h3 = await p3;
  c3.c.onClose();
  c3.c.onOpen();
  c3.c.onMessage(j({ t: 'auth_ok', resume: 'R', restored: [], missed: [] }));
  c3.c.onMessage(j({ t: 'res', id: JSON.parse(c3.sent.at(-1)!).id, result: { sub: 's1', missed: false } }));
  await new Promise((r) => setImmediate(r));
  c3.sent.length = 0;
  const d3 = h3.stop();
  assert.deepEqual(c3.sent.map((x) => JSON.parse(x).t), ['unsub'], 'confirmed after being asked for again: live');
  c3.c.onMessage(j({ t: 'res', id: JSON.parse(c3.sent[0]!).id, result: {} }));
  await d3;

  const e = bare();
  e.up();
  const p4 = e.c.subscribe('chat', {}, () => {});
  e.c.onMessage(j({ t: 'res', id: 'r2', result: { sub: 's1' } }));
  const h4 = await p4;
  e.c.onOpen();
  e.sent.length = 0;
  await h4.stop();
  assert.deepEqual(e.sent, [], 'not ready (authenticating) even though the sub was live before');
});

test('client: an auth_ok that names missed subscriptions needs no onResync callback to be handled', async () => {
  const c = new RpcClient({ send: () => {}, token: () => 't' });
  c.onOpen();
  assert.doesNotThrow(() => c.onMessage(j({ t: 'auth_ok', resume: 'R', restored: [], missed: ['s1'] })));
  assert.equal(c.state, 'ready');
});

test('client: a subscription is asked for again whatever else is waiting, unless its own sub message is the one waiting', async () => {
  const { c, sent, up } = bare();
  up();
  const p = c.subscribe('chat', {}, () => {});
  c.onMessage(j({ t: 'res', id: 'r2', result: { sub: 's1' } }));
  await p;
  c.onClose();
  // queued while offline: an unrelated request, one that merely mentions the sub, and a subscription to something else
  const other = c.request('other');
  const mention = c.request('mention', { sub: 's1', t: 'sub' });
  const s9 = c.subscribe('files', {}, () => {});
  s9.catch(() => {});
  sent.length = 0;
  c.onOpen();
  c.onMessage(j({ t: 'auth_ok', resume: 'R', restored: [], missed: [] }));
  const subs = sent.map((x) => JSON.parse(x)).filter((m) => m.t === 'sub');
  assert.deepEqual(subs.map((m) => m.sub).sort(), ['s1', 's5'], 'each sub once: s1 re-asked, s5 sent from the queue');
  void other;
  void mention;
});

test('client: a subscribe that was already sent on an earlier connection is asked for again, only one still waiting to go out is not', async () => {
  const { c, sent } = bare();
  c.onOpen();
  c.onMessage(j({ t: 'auth_ok', resume: 'R', restored: [], missed: [] }));
  const p = c.subscribe('chat', {}, () => {});
  p.catch(() => {});
  assert.equal(sent.filter((x) => JSON.parse(x).t === 'sub').length, 1);
  c.onOpen();
  c.onMessage(j({ t: 'auth_ok', resume: 'R', restored: [], missed: [] }));
  assert.equal(sent.filter((x) => JSON.parse(x).t === 'sub').length, 2, 'the first went to a connection that is gone');
});
