import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AutomationError, Engine, TemplateError, evaluate, render, renderData } from './index.ts';
import type { Automation } from './index.ts';

const flush = () => new Promise<void>((r) => setImmediate(r));

function rig(start = Date.UTC(2026, 0, 5, 12, 0, 0), offsetMinutes = 0) {
  const states = new Map<string, string>();
  const calls: { service: string; data: Record<string, unknown> }[] = [];
  const events: { type: string; data: unknown }[] = [];
  const clock = { now: start };
  let n = 0;
  const engine = new Engine({
    now: () => clock.now,
    state: (e) => states.get(e),
    call: async (service, data) => {
      calls.push({ service, data: { ...data } });
      return { ok: true, service };
    },
    fire: (type, data) => events.push({ type, data }),
    newId: () => `run${++n}`,
    zoneOffsetMinutes: () => offsetMinutes,
  });
  return { engine, states, calls, events, clock };
}

const lamp: Automation = {
  id: 'a1',
  alias: 'Lamp',
  triggers: [{ platform: 'state', entity: 'binary_sensor.door', to: 'on' }],
  actions: [{ service: 'light.turn_on', data: { entity_id: 'light.hall', brightness: '{{ 100 + 55 }}' } }],
};

// ------------------------------------------------------------ templates

test('templates keep the type of a single expression and make text of a mixed one', () => {
  const vars = { a: { b: [10, 20, { c: 'deep' }] }, n: 4, name: 'Ana' };
  assert.equal(render('{{ a.b[1] }}', vars), 20);
  assert.equal(render('{{ a.b[2].c }}', vars), 'deep');
  assert.equal(render('Hello {{ name | upper }}, {{ n * 2.5 }} left', vars), 'Hello ANA, 10 left');
  assert.equal(render('{{ n > 3 and name == "Ana" }}', vars), true);
  assert.equal(render('plain text', vars), 'plain text');
  assert.equal(render('{{ missing.x.y | default("none") }}', vars), 'none');
  assert.equal(render('[{{ missing }}]', vars), '[]');
  assert.equal(render('{{ 7 // 2 }} {{ 7 % 4 }} {{ 7 / 2 }}', {}), '3 3 3.5');
  assert.equal(render('{{ "a" ~ 1 ~ "b" }}', {}), 'a1b');
  assert.equal(render('{{ 2 in [1, 2] }}', {}), true);
  assert.equal(render('{{ 3 not in [1, 2] }}', {}), true);
  assert.equal(render('{{ ["a", "b"] | join("-") }}', {}), 'a-b');
});

test('templates read states with a few named functions and filters round and convert', () => {
  const env = { state: (e: string) => ({ 'sensor.t': '21.456', 'light.x': 'on' })[e], now: () => 99 };
  assert.equal(render('{{ states("sensor.t") | float | round(1) }}', {}, env), 21.5);
  assert.equal(render('{{ is_state("light.x", "on") }}', {}, env), true);
  assert.equal(render('{{ is_state("light.x", ["off","unavailable"]) }}', {}, env), false);
  assert.equal(render('{{ states("sensor.nope") }}', {}, env), 'unknown');
  assert.equal(render('{{ "abc" | length }}', {}), 3);
  assert.equal(render('{{ "x" | int(7) }}', {}), 7);
  assert.equal(render('{{ max(3, 9, 4) - min(3, 9) }}', {}), 6);
  assert.equal(render('{{ now() }}', {}, env), 99);
  assert.equal(render('{{ "yes" | bool }}', {}), true);
});

test('templates cannot reach the prototype, call unlisted things, or run away', () => {
  const vars = { o: { a: 1 }, arr: [1] };
  assert.equal(evaluate('o.constructor', vars), undefined);
  assert.equal(evaluate('o.__proto__', vars), undefined);
  assert.equal(evaluate('o["constructor"]["constructor"]', vars), undefined);
  assert.equal(evaluate('constructor', vars), undefined);
  assert.equal(evaluate('toString', vars), undefined);
  assert.throws(() => evaluate('o.a.toString()', vars), TemplateError);
  assert.throws(() => evaluate('eval("1")', vars), /no function "eval"/);
  assert.throws(() => evaluate('1 | system', vars), /no filter "system"/);
  assert.throws(() => evaluate('1 / 0'), /division by zero/);
  assert.throws(() => evaluate('1 +'), TemplateError);
  assert.throws(() => evaluate('"open'), /unterminated/);
  assert.throws(() => evaluate('a; b'), TemplateError);
  assert.throws(() => render('{{ 1 }}'.repeat(1000)), /too long/);
  assert.throws(() => evaluate('"a" + 1'), /not a number/);
});

test('renderData renders every string and keeps the shape, and refuses absurd nesting', () => {
  const out = renderData({ a: '{{ 1 + 1 }}', b: ['x{{ 2 }}', 5, { c: '{{ true }}' }] }, {}, {}) as Record<string, unknown>;
  assert.deepEqual(out, { a: 2, b: ['x2', 5, { c: true }] });
  let deep: unknown = 'x';
  for (let i = 0; i < 30; i++) deep = [deep];
  assert.throws(() => renderData(deep, {}, {}), /nested too deeply/);
});

// ------------------------------------------------------------ triggers

test('a state trigger runs the actions with templates filled and leaves a trace', async () => {
  const { engine, calls } = rig();
  engine.add(lamp);
  assert.equal(engine.handleState('binary_sensor.door', 'off', 'off').length, 0, 'no change, no run');
  assert.equal(engine.handleState('binary_sensor.door', 'on', 'off').length, 0, 'wrong direction');
  const runs = engine.handleState('binary_sensor.door', 'off', 'on');
  assert.equal(runs.length, 1);
  const trace = await runs[0]!.done;
  assert.equal(trace.status, 'finished');
  assert.deepEqual(calls, [{ service: 'light.turn_on', data: { entity_id: 'light.hall', brightness: 155 } }]);
  assert.equal(trace.steps[0]?.path, 'action/0');
  assert.equal(trace.trigger.platform, 'state');
  assert.equal(trace.trigger.entity_id, 'binary_sensor.door');
  assert.equal(engine.tracesOf('a1').length, 1);
});

test('a state trigger with a hold fires only if the state stays, and a change cancels it', async () => {
  const { engine, calls, clock } = rig();
  engine.add({ ...lamp, triggers: [{ platform: 'state', entity: 'binary_sensor.door', to: 'on', forSeconds: 60 }] });
  engine.handleState('binary_sensor.door', 'off', 'on');
  assert.equal(engine.nextDue(), clock.now + 60_000);
  clock.now += 59_000;
  assert.equal(engine.tick().length, 0);
  clock.now += 1_000;
  const runs = engine.tick();
  assert.equal(runs.length, 1);
  await runs[0]!.done;
  assert.equal(calls.length, 1);
  assert.equal(engine.nextDue(), undefined);
  engine.handleState('binary_sensor.door', 'on', 'off');
  engine.handleState('binary_sensor.door', 'off', 'on');
  clock.now += 30_000;
  engine.handleState('binary_sensor.door', 'on', 'off');
  clock.now += 60_000;
  assert.equal(engine.tick().length, 0, 'it went off before the minute was up');
  engine.handleState('binary_sensor.door', 'off', 'on');
  engine.handleState('binary_sensor.door', 'on', 'on', { attr: 1 });
  clock.now += 60_000;
  assert.equal(engine.tick().length, 1, 'an attribute-only change does not cancel the hold');
});

test('a numeric trigger fires once on entering the range, and again only after leaving', async () => {
  const { engine, calls } = rig();
  engine.add({ id: 'n', alias: 'Hot', triggers: [{ platform: 'numeric_state', entity: 'sensor.t', above: 30 }], actions: [{ service: 'notify.send', data: { v: '{{ trigger.to_state }}' } }] });
  assert.equal(engine.handleState('sensor.t', '20', '29').length, 0);
  const a = engine.handleState('sensor.t', '29', '31');
  assert.equal(a.length, 1);
  assert.equal(engine.handleState('sensor.t', '31', '35').length, 0, 'still above');
  assert.equal(engine.handleState('sensor.t', '35', 'unavailable').length, 0);
  assert.equal(engine.handleState('sensor.t', 'unavailable', '40').length, 1, 'left the range, then entered again');
  await Promise.all(a.map((r) => r.done));
  assert.equal(calls[0]?.data.v, '31');
});

test('an event trigger matches the event type and every listed data field', async () => {
  const { engine, calls } = rig();
  engine.add({ id: 'e', alias: 'Button', triggers: [{ platform: 'event', eventType: 'button', data: { which: 'left' } }], actions: [{ service: 'scene.turn_on', data: { id: '{{ trigger.event.data.which }}' } }] });
  assert.equal(engine.handleEvent('button', { which: 'right' }).length, 0);
  assert.equal(engine.handleEvent('other', { which: 'left' }).length, 0);
  assert.equal(engine.handleEvent('button', { constructor: 1 }).length, 0);
  await engine.handleEvent('button', { which: 'left', extra: 1 })[0]!.done;
  assert.equal(calls[0]?.data.id, 'left');
});

test('a time trigger fires once a day at local time, and a pattern fires on each slot', async () => {
  const { engine, calls, clock } = rig(Date.UTC(2026, 0, 5, 6, 59, 0), 120);
  engine.add({ id: 't', alias: 'Morning', triggers: [{ platform: 'time', at: '09:00' }], actions: [{ service: 'light.turn_on' }] });
  assert.equal(engine.tick().length, 0, '08:59 local');
  clock.now += 60_000;
  const r = engine.tick();
  assert.equal(r.length, 1);
  await r[0]!.done;
  clock.now += 30_000;
  assert.equal(engine.tick().length, 0, 'not twice in the same day');
  clock.now += 86_400_000;
  const next = engine.tick();
  assert.equal(next.length, 1, 'again the next day');
  await next[0]!.done;
  assert.equal(calls.length, 2);
  const p = rig(0);
  p.engine.add({ id: 'p', alias: 'Pulse', triggers: [{ platform: 'time_pattern', everySeconds: 30 }], actions: [{ service: 'x.y' }] });
  assert.equal(p.engine.tick().length, 0, 'the first tick only learns where it is');
  p.clock.now += 29_000;
  assert.equal(p.engine.tick().length, 0);
  p.clock.now += 1_000;
  assert.equal(p.engine.tick().length, 1);
});

test('a template trigger fires when it turns true, not while it stays true', () => {
  const { engine, states } = rig();
  states.set('sensor.t', '10');
  engine.add({ id: 'tt', alias: 'Warm', triggers: [{ platform: 'template', valueTemplate: 'states("sensor.t") | float > 20' }], actions: [{ service: 'x.y' }] });
  engine.tick();
  states.set('sensor.t', '25');
  assert.equal(engine.handleState('sensor.t', '10', '25').length, 1);
  states.set('sensor.t', '26');
  assert.equal(engine.handleState('sensor.t', '25', '26').length, 0);
  states.set('sensor.t', '5');
  engine.handleState('sensor.t', '26', '5');
  states.set('sensor.t', '30');
  assert.equal(engine.handleState('sensor.t', '5', '30').length, 1);
});

test('a webhook trigger passes the payload to the run', async () => {
  const { engine, calls } = rig();
  engine.add({ id: 'w', alias: 'Hook', triggers: [{ platform: 'webhook', webhookId: 'abc' }], actions: [{ service: 'notify.send', data: { m: '{{ trigger.json.msg }}' } }] });
  assert.equal(engine.handleWebhook('zzz', {}).length, 0);
  await engine.handleWebhook('abc', { msg: 'hi' })[0]!.done;
  assert.equal(calls[0]?.data.m, 'hi');
});

// ------------------------------------------------------------ conditions

test('conditions form a tree, and the trace says which one failed', async () => {
  const { engine, states, calls } = rig(Date.UTC(2026, 0, 5, 23, 30, 0));
  states.set('person.ana', 'home');
  states.set('sensor.lux', '12');
  engine.add({
    ...lamp,
    conditions: [
      { condition: 'or', conditions: [{ condition: 'state', entity: 'person.ana', state: ['home', 'work'] }, { condition: 'state', entity: 'person.bo', state: 'home' }] },
      { condition: 'numeric_state', entity: 'sensor.lux', below: 20 },
      { condition: 'time', after: '22:00', before: '06:00' },
      { condition: 'not', conditions: [{ condition: 'template', valueTemplate: 'is_state("person.ana", "away")' }] },
      { condition: 'trigger', id: '0' },
    ],
  });
  const ok = await engine.handleState('binary_sensor.door', 'off', 'on')[0]!.done;
  assert.equal(ok.status, 'finished');
  assert.equal(calls.length, 1);
  states.set('sensor.lux', '40');
  const bad = await engine.handleState('binary_sensor.door', 'off', 'on')[0]!.done;
  assert.equal(bad.status, 'condition-failed');
  assert.match(bad.reason ?? '', /condition\/1: sensor.lux is 40, not below 20/);
  assert.equal(calls.length, 1, 'actions did not run');
  assert.equal(bad.steps[0]?.result, false);
});

test('a time window that crosses midnight and a weekday list are honoured', async () => {
  const { engine, clock } = rig(Date.UTC(2026, 0, 5, 3, 0, 0)); // a Monday, 03:00
  engine.add({ ...lamp, conditions: [{ condition: 'time', after: '22:00', before: '06:00', weekday: [1] }] });
  assert.equal((await engine.handleState('binary_sensor.door', 'off', 'on')[0]!.done).status, 'finished');
  clock.now = Date.UTC(2026, 0, 5, 12, 0, 0);
  const noon = await engine.handleState('binary_sensor.door', 'off', 'on')[0]!.done;
  assert.equal(noon.status, 'condition-failed');
  assert.match(noon.reason ?? '', /outside the time window/);
  clock.now = Date.UTC(2026, 0, 6, 3, 0, 0); // Tuesday
  const tue = await engine.handleState('binary_sensor.door', 'off', 'on')[0]!.done;
  assert.equal(tue.status, 'condition-failed');
  assert.match(tue.reason ?? '', /weekday 2/);
});

// ------------------------------------------------------------ modes

const slow = (mode: Automation['mode'], max?: number): Automation => ({
  id: 'm',
  alias: 'Slow',
  ...(mode ? { mode } : {}),
  ...(max !== undefined ? { max } : {}),
  triggers: [{ platform: 'event', eventType: 'go' }],
  actions: [{ service: 'a.start', data: { n: '{{ trigger.event.data.n }}' } }, { delay: 10 }, { service: 'a.end', data: { n: '{{ trigger.event.data.n }}' } }],
});

test('single mode refuses a second run while one is going, and says so in a trace', async () => {
  const { engine, calls, clock } = rig();
  engine.add(slow('single'));
  const first = engine.handleEvent('go', { n: 1 })[0]!;
  await flush();
  const second = engine.handleEvent('go', { n: 2 })[0]!;
  const rejected = await second.done;
  assert.equal(rejected.status, 'rejected');
  assert.equal(rejected.reason, 'already running');
  clock.now += 10_000;
  engine.tick();
  assert.equal((await first.done).status, 'finished');
  assert.deepEqual(calls.map((c) => `${c.service}${c.data.n}`), ['a.start1', 'a.end1']);
  assert.equal(engine.runningCount('m'), 0);
});

test('restart mode stops the running copy and starts again', async () => {
  const { engine, calls, clock } = rig();
  engine.add(slow('restart'));
  const first = engine.handleEvent('go', { n: 1 })[0]!;
  await flush();
  const second = engine.handleEvent('go', { n: 2 })[0]!;
  assert.equal((await first.done).status, 'aborted');
  await flush();
  clock.now += 10_000;
  engine.tick();
  assert.equal((await second.done).status, 'finished');
  assert.deepEqual(calls.map((c) => `${c.service}${c.data.n}`), ['a.start1', 'a.start2', 'a.end2']);
});

test('queued mode runs one after another in order, and refuses past its limit', async () => {
  const { engine, calls, clock } = rig();
  engine.add(slow('queued', 3));
  const runs = [1, 2, 3, 4].map((n) => engine.handleEvent('go', { n })[0]!);
  const fourth = await runs[3]!.done;
  assert.equal(fourth.status, 'rejected');
  assert.equal(fourth.reason, 'the queue is full');
  await flush();
  assert.deepEqual(calls.map((c) => c.service + c.data.n), ['a.start1']);
  for (let i = 0; i < 3; i++) {
    clock.now += 10_000;
    engine.tick();
    await flush();
    await flush();
  }
  assert.deepEqual((await Promise.all(runs.slice(0, 3).map((r) => r.done))).map((t) => t.status), ['finished', 'finished', 'finished']);
  assert.deepEqual(calls.map((c) => c.service + c.data.n), ['a.start1', 'a.end1', 'a.start2', 'a.end2', 'a.start3', 'a.end3']);
});

test('parallel mode runs together up to its limit', async () => {
  const { engine, calls, clock } = rig();
  engine.add(slow('parallel', 2));
  const a = engine.handleEvent('go', { n: 1 })[0]!;
  const b = engine.handleEvent('go', { n: 2 })[0]!;
  const c = engine.handleEvent('go', { n: 3 })[0]!;
  assert.equal((await c.done).status, 'rejected');
  await flush();
  assert.equal(engine.runningCount('m'), 2);
  assert.equal(calls.filter((x) => x.service === 'a.start').length, 2);
  clock.now += 10_000;
  engine.tick();
  assert.deepEqual((await Promise.all([a.done, b.done])).map((t) => t.status), ['finished', 'finished']);
});

// ------------------------------------------------------------ actions

test('wait_template continues when the state changes, and times out with a clear failure', async () => {
  const { engine, states, calls, clock } = rig();
  const auto: Automation = {
    id: 'wt',
    alias: 'Wait',
    triggers: [{ platform: 'event', eventType: 'go' }],
    actions: [{ waitTemplate: 'is_state("binary_sensor.door", "off")', timeoutSeconds: 30 }, { service: 'light.turn_off' }],
  };
  engine.add(auto);
  states.set('binary_sensor.door', 'on');
  const r1 = engine.handleEvent('go')[0]!;
  await flush();
  assert.equal(calls.length, 0);
  states.set('binary_sensor.door', 'off');
  engine.handleState('binary_sensor.door', 'on', 'off');
  assert.equal((await r1.done).status, 'finished');
  assert.equal(calls.length, 1);
  states.set('binary_sensor.door', 'on');
  const r2 = engine.handleEvent('go')[0]!;
  await flush();
  clock.now += 31_000;
  engine.tick();
  const t2 = await r2.done;
  assert.equal(t2.status, 'error');
  assert.match(t2.reason ?? '', /timed out waiting/);
  engine.add({ ...auto, id: 'wt2', actions: [{ waitTemplate: 'false', timeoutSeconds: 1, continueOnTimeout: true }, { service: 'x.after', data: { done: '{{ wait.completed }}' } }] });
  engine.handleEvent('go');
  await flush();
  clock.now += 2_000;
  engine.tick();
  await flush();
  assert.equal(calls.at(-1)?.service, 'x.after');
  assert.equal(calls.at(-1)?.data.done, false);
});

test('if, choose, variables and response variables steer the run', async () => {
  const { engine, calls, states } = rig();
  states.set('sensor.mode', 'night');
  engine.add({
    id: 'c',
    alias: 'Control',
    variables: { level: '{{ 40 + 2 }}' },
    triggers: [{ platform: 'event', eventType: 'go' }],
    actions: [
      { variables: { double: '{{ level * 2 }}' } },
      { service: 'a.b', data: {}, responseVariable: 'res' },
      { if: [{ condition: 'template', valueTemplate: 'res.ok' }], then: [{ service: 'then.x', data: { d: '{{ double }}' } }], else: [{ service: 'else.x' }] },
      { choose: [{ conditions: [{ condition: 'state', entity: 'sensor.mode', state: 'day' }], sequence: [{ service: 'day.x' }] }, { conditions: [{ condition: 'state', entity: 'sensor.mode', state: 'night' }], sequence: [{ service: 'night.x' }] }], default: [{ service: 'none.x' }] },
    ],
  });
  const t = await engine.handleEvent('go')[0]!.done;
  assert.equal(t.status, 'finished');
  assert.deepEqual(calls.map((c) => c.service), ['a.b', 'then.x', 'night.x']);
  assert.equal(calls[1]?.data.d, 84);
  assert.ok(t.steps.some((s) => s.path === 'action/2/then/0'));
  assert.ok(t.steps.some((s) => s.path === 'action/3/choose/1/sequence/0'));
});

test('repeat by count, for each, while and until, with the loop variable', async () => {
  const { engine, calls } = rig();
  const run = async (actions: Automation['actions']) => {
    calls.length = 0;
    engine.add({ id: 'r', alias: 'Rep', triggers: [{ platform: 'event', eventType: 'go' }], actions });
    return engine.handleEvent('go')[0]!.done;
  };
  await run([{ repeat: { count: 3, sequence: [{ service: 'x.y', data: { i: '{{ repeat.index }}', last: '{{ repeat.last }}' } }] } }]);
  assert.deepEqual(calls.map((c) => [c.data.i, c.data.last]), [[1, false], [2, false], [3, true]]);
  await run([{ repeat: { forEach: ['a', 'b'], sequence: [{ service: 'x.y', data: { item: '{{ repeat.item }}' } }] } }]);
  assert.deepEqual(calls.map((c) => c.data.item), ['a', 'b']);
  await run([{ repeat: { until: [{ condition: 'template', valueTemplate: 'repeat.index >= 2' }], sequence: [{ service: 'x.y' }] } }]);
  assert.equal(calls.length, 2);
  await run([{ repeat: { while: [{ condition: 'template', valueTemplate: 'false' }], sequence: [{ service: 'x.y' }] } }]);
  assert.equal(calls.length, 0);
  await run([{ repeat: { count: 0, sequence: [{ service: 'x.y' }] } }]);
  assert.equal(calls.length, 0);
});

test('an endless repeat and a huge count are stopped', async () => {
  const { engine } = rig();
  engine.add({ id: 'r', alias: 'Rep', triggers: [{ platform: 'event', eventType: 'go' }], actions: [{ repeat: { while: [{ condition: 'template', valueTemplate: 'true' }], sequence: [{ variables: { x: '1' } }] } }] });
  const t = await engine.handleEvent('go')[0]!.done;
  assert.equal(t.status, 'error');
  assert.match(t.reason ?? '', /more than 1000 times/);
  engine.add({ id: 'r2', alias: 'Rep2', triggers: [{ platform: 'event', eventType: 'go2' }], actions: [{ repeat: { count: 5000, sequence: [{ variables: { x: '1' } }] } }] });
  assert.match((await engine.handleEvent('go2')[0]!.done).reason ?? '', /at most 1000/);
});

test('parallel branches run together and stop ends the run with its reason', async () => {
  const { engine, calls, events, clock } = rig();
  engine.add({
    id: 'p',
    alias: 'Par',
    triggers: [{ platform: 'event', eventType: 'go' }],
    actions: [
      { parallel: [[{ delay: 5 }, { service: 'a.late' }], [{ service: 'a.early' }]] },
      { event: 'done', eventData: { n: '{{ 1 + 1 }}' } },
      { stop: 'enough', error: false },
      { service: 'never.x' },
    ],
  });
  const r = engine.handleEvent('go')[0]!;
  await flush();
  assert.deepEqual(calls.map((c) => c.service), ['a.early']);
  clock.now += 5_000;
  engine.tick();
  const t = await r.done;
  assert.equal(t.status, 'stopped');
  assert.equal(t.reason, 'enough');
  assert.deepEqual(calls.map((c) => c.service), ['a.early', 'a.late']);
  assert.deepEqual(events, [{ type: 'done', data: { n: 2 } }]);
});

test('a failing action ends the run in error, unless told to continue, and a failed condition step stops quietly', async () => {
  const states = new Map<string, string>();
  const engine = new Engine({ now: () => 1, state: (e) => states.get(e), call: async (s) => { if (s === 'bad.call') throw new Error('device offline'); return null; }, newId: (() => { let n = 0; return () => `r${++n}`; })() });
  engine.add({ id: 'f', alias: 'Fail', triggers: [{ platform: 'event', eventType: 'go' }], actions: [{ service: 'bad.call' }, { service: 'next.x' }] });
  const t = await engine.handleEvent('go')[0]!.done;
  assert.equal(t.status, 'error');
  assert.match(t.reason ?? '', /action\/0: device offline/);
  assert.equal(t.steps.at(-1)?.error, 'device offline');
  engine.add({ id: 'g', alias: 'Go on', triggers: [{ platform: 'event', eventType: 'go' }], actions: [{ service: 'bad.call', continueOnError: true }, { enabled: false, service: 'skipped.x' }, { condition: { condition: 'state', entity: 'x.y', state: 'on' } }, { service: 'after.x' }] });
  const g = (await Promise.all(engine.handleEvent('go').map((r) => r.done))).find((x) => x.automationId === 'g')!;
  assert.equal(g.status, 'stopped');
  assert.deepEqual(g.steps.map((s) => s.type), ['error', 'skipped', 'condition']);
  const bad = new Engine({ now: () => 1, state: () => undefined, call: async () => null, newId: () => 'x' });
  bad.add({ id: 'h', alias: 'Hostile', triggers: [{ platform: 'event', eventType: 'go' }], actions: [{ service: '{{ evil }}' }] });
  assert.match((await bad.handleEvent('go')[0]!.done).reason ?? '', /not a service name/);
});

test('only the last five traces are kept, and disabling or removing stops new runs', async () => {
  const { engine } = rig();
  engine.add(lamp);
  for (let i = 0; i < 8; i++) {
    await engine.handleState('binary_sensor.door', 'off', 'on')[0]!.done;
  }
  assert.deepEqual(engine.tracesOf('a1').map((t) => t.runId), ['run4', 'run5', 'run6', 'run7', 'run8']);
  engine.setEnabled('a1', false);
  assert.equal(engine.handleState('binary_sensor.door', 'off', 'on').length, 0);
  engine.setEnabled('a1', true);
  engine.remove('a1');
  assert.equal(engine.handleState('binary_sensor.door', 'off', 'on').length, 0);
  assert.throws(() => engine.setEnabled('a1', true), AutomationError);
});

test('removing an automation stops a run that is waiting', async () => {
  const { engine } = rig();
  engine.add(slow('single'));
  const r = engine.handleEvent('go', { n: 1 })[0]!;
  await flush();
  engine.remove('m');
  assert.equal((await r.done).status, 'aborted');
});

test('a manual trigger can skip conditions', async () => {
  const { engine, calls } = rig();
  engine.add({ ...lamp, conditions: [{ condition: 'template', valueTemplate: 'false' }] });
  assert.equal((await engine.trigger('a1').done).status, 'condition-failed');
  assert.equal((await engine.trigger('a1', {}, true).done).status, 'finished');
  assert.equal(calls.length, 1);
  assert.throws(() => engine.trigger('nope'), /no automation/);
});

test('bad definitions are refused when added', () => {
  const { engine } = rig();
  const base = { id: 'x', alias: 'X', actions: [] };
  assert.throws(() => engine.add({ ...base, triggers: [] }), /at least one trigger/);
  assert.throws(() => engine.add({ ...base, triggers: [{ platform: 'time', at: '25:00' }] }), /not a time of day/);
  assert.throws(() => engine.add({ ...base, triggers: [{ platform: 'time_pattern', everySeconds: 0 }] }), /whole seconds/);
  assert.throws(() => engine.add({ ...base, triggers: [{ platform: 'numeric_state', entity: 'a.b' }] }), /above or below/);
  assert.throws(() => engine.add({ ...base, triggers: [{ platform: 'template', valueTemplate: '1 +' }] }), TemplateError);
  assert.throws(() => engine.add({ ...base, max: 0, triggers: [{ platform: 'event', eventType: 'a' }] }), /max must be/);
  assert.throws(() => engine.add({ ...base, mode: 'chaos' as 'single', triggers: [{ platform: 'event', eventType: 'a' }] }), /unknown mode/);
  assert.throws(() => engine.add({ ...base, triggers: [{ platform: 'event', eventType: 'a' }], actions: [{ delay: 'soon' }] }), /not a duration/);
  assert.throws(() => engine.add({ ...base, triggers: [{ platform: 'event', eventType: 'a' }], actions: [{ repeat: { sequence: [] } }] }), /needs count/);
});

// ------------------------------------------------------------ defects found by the survivors

test('when one parallel branch fails, the other branches stop and call nothing more', async () => {
  const { engine, calls, clock } = rig();
  engine.add({ id: 'pf', alias: 'pf', triggers: [{ platform: 'event', eventType: 'go' }], actions: [{ parallel: [[{ stop: 'boom', error: true }], [{ delay: 5 }, { service: 'late.call' }], [{ waitTemplate: 'false' }, { service: 'later.call' }]] }] });
  const t = await engine.handleEvent('go')[0]!.done;
  assert.equal(t.status, 'error');
  assert.equal(t.reason, 'boom');
  assert.equal(engine.runningCount('pf'), 0);
  clock.now += 6000;
  engine.tick();
  await flush();
  await flush();
  assert.equal(calls.length, 0);
  assert.equal(engine.nextDue(), undefined);
});

test('a parallel branch that stops the run quietly also stops the others, and a clean parallel still finishes', async () => {
  const { engine, calls, clock } = rig();
  engine.add({ id: 'ps', alias: 'ps', triggers: [{ platform: 'event', eventType: 'go' }], actions: [{ parallel: [[{ stop: 'enough' }], [{ delay: 5 }, { service: 'late.call' }]] }] });
  const t = await engine.handleEvent('go')[0]!.done;
  assert.deepEqual([t.status, t.reason], ['stopped', 'enough']);
  clock.now += 6000;
  engine.tick();
  await flush();
  assert.equal(calls.length, 0);
  engine.add({ id: 'pok', alias: 'pok', mode: 'parallel', triggers: [{ platform: 'event', eventType: 'ok' }], actions: [{ parallel: [[{ service: 'a.one' }], [{ service: 'b.two' }]] }, { service: 'c.after' }] });
  const ok = await engine.handleEvent('ok')[0]!.done;
  assert.equal(ok.status, 'finished');
  assert.deepEqual(calls.map((c) => c.service).sort(), ['a.one', 'b.two', 'c.after']);
});

test('removing an automation settles the runs waiting in its queue', async () => {
  const { engine } = rig();
  engine.add({ id: 'qr', alias: 'qr', mode: 'queued', triggers: [{ platform: 'event', eventType: 'go' }], actions: [{ delay: 100 }] });
  const first = engine.handleEvent('go')[0]!;
  const second = engine.handleEvent('go')[0]!;
  const third = engine.handleEvent('go')[0]!;
  engine.remove('qr');
  const t = await Promise.all([first.done, second.done, third.done]);
  assert.deepEqual(t.map((x) => x.status), ['aborted', 'aborted', 'aborted']);
  assert.ok(t[2]!.finishedAt !== undefined);
  assert.equal(t[2]!.reason, 'stopped by a newer run or by removal');
  assert.equal(engine.runningCount('qr'), 0);
});

test('an automation that fires the event it listens to in restart mode is cut off, not run until the stack ends', async () => {
  const r = rig();
  const seen: string[] = [];
  const engine = new Engine({ now: () => r.clock.now, state: () => undefined, call: async () => null, fire: (type, data) => (seen.push(type), engine.handleEvent(type, data)), newId: (() => { let n = 0; return () => `l${++n}`; })() });
  engine.add({ id: 'loop', alias: 'loop', mode: 'restart', triggers: [{ platform: 'event', eventType: 'again' }], actions: [{ event: 'again' }] });
  engine.handleEvent('again');
  await flush();
  assert.equal(seen.length, 8);
  const traces = engine.tracesOf('loop');
  assert.equal(traces.at(-1)!.status, 'rejected');
  assert.equal(traces.at(-1)!.reason, 'a run started runs in a loop');
  // a chain that ends is not a loop: an event that two automations pass on, once each, still runs
  const r2 = rig();
  const e2 = new Engine({ now: () => r2.clock.now, state: () => undefined, call: async () => null, fire: (type, data) => e2.handleEvent(type, data), newId: (() => { let n = 0; return () => `c${++n}`; })() });
  e2.add({ id: 'one', alias: 'one', triggers: [{ platform: 'event', eventType: 'a' }], actions: [{ event: 'b' }] });
  e2.add({ id: 'two', alias: 'two', triggers: [{ platform: 'event', eventType: 'b' }], actions: [{ event: 'c' }] });
  e2.handleEvent('a');
  await flush();
  assert.equal(e2.tracesOf('two')[0]!.status, 'finished');
  assert.equal(e2.tracesOf('one')[0]!.status, 'finished');
});

test('a text built inside an expression cannot outgrow the output cap', () => {
  const big = 'x'.repeat(40_000);
  assert.throws(() => render('{{ s ~ s }}', { s: big }), /result is too long/);
  assert.throws(() => render('{{ s + s }}', { s: big }), /result is too long/);
  assert.equal((render('{{ s ~ s }}', { s: 'x'.repeat(32_768) }) as string).length, 65_536);
  assert.throws(() => render('{{ s ~ s ~ "y" }}', { s: 'x'.repeat(32_768) }), /result is too long/);
  assert.equal(render('{{ 1 + 2 }}', {}), 3);
  assert.equal(render('{{ "a" + "b" }}', {}), 'ab');
});

test('a mixed template stops at the cap, and a deeply nested expression is refused with a template error', () => {
  const big = 'x'.repeat(40_000);
  assert.throws(() => render('{{ s }}{{ s }}', { s: big }), /result is too long/);
  assert.equal((render('{{ s }}', { s: 'x'.repeat(65_536) }) as string).length, 65_536);
  for (const src of ['('.repeat(2000) + '1' + ')'.repeat(2000), '['.repeat(2000) + ']'.repeat(2000), '-'.repeat(3999) + '1', 'not '.repeat(1000) + '1', '('.repeat(101) + '1' + ')'.repeat(101)]) assert.throws(() => evaluate(src), /nested too deeply/);
  assert.equal(evaluate('('.repeat(90) + '1' + ')'.repeat(90)), 1);
  assert.equal(evaluate('not '.repeat(90) + 'true'), true);
  assert.equal(evaluate('-'.repeat(90) + '1'), 1);
  assert.throws(() => evaluate('('.repeat(2100) + '1' + ')'.repeat(2100)), /too long/);
  assert.throws(() => evaluate('1'.repeat(4097)), /too long/);
  assert.equal(evaluate('1'.repeat(4096)), Number('1'.repeat(4096)));
});

// ------------------------------------------------------------ the template language, case by case

test('expressions give these values', () => {
  const vars = { l: [1, 2, 3], s: 'héllo', o: { a: 1, 'b c': 2 }, n: 5, t: true, none: null, e: '', z: 0, arr: [] as unknown[] };
  const cases: [string, unknown][] = [
    ['.5 + 1', 1.5],
    ['1.5e1', 15],
    ['2E+1 + 0', 20],
    ['1e-1 * 10', 1],
    ['3.', 3],
    ['12 // 5', 2],
    ['7 % 4', 3],
    ['"a\\nb"', 'a\nb'],
    ['"a\\tb"', 'a\tb'],
    ['"a\\"b"', 'a"b'],
    ["'it\\'s'", "it's"],
    ['"\\\\"', '\\'],
    ['"x\\y"', 'xy'],
    ["'a' ~ 1 ~ 'b'", 'a1b'],
    ['1 == 1', true], ['1 != 1', false], ['1 <= 1', true], ['1 >= 2', false], ['1 < 2', true], ['2 > 1', true],
    ['"a" < "b"', true], ['"b" <= "a"', false], ['"b" > "a"', true], ['"a" >= "b"', false], ['"10" < "9"', true], ['"10" < 9', false],
    ['1 in l', true], ['4 in l', false], ['4 not in l', true], ['1 not in l', false], ['"ll" in s', true], ['"a" in o', true], ['"zz" in o', false], ['"constructor" in o', false], ['1 in 5', false], ['1 in none', false],
    ['true and 5', 5], ['0 and 5', 0], ['0 or 5', 5], ['3 or 5', 3], ['not 0', true], ['not 1', false], ['not not 1', true],
    ['True', true], ['False', false], ['None', null], ['true', true], ['false', false], ['none', null],
    ['-n', -5], ['--n', 5], ['2 - -2', 4], ['-n + 1', -4], ['2 * 3 + 1', 7], ['1 + 2 * 3', 7], ['(1 + 2) * 3', 9], ['8 / 2 / 2', 2], ['10 - 2 - 3', 5],
    ['"2" + 3', 5], ['"a" + "b"', 'ab'],
    ['[1, 2 + 1][1]', 3], ['[]', []], ['[1,2][0]', 1], ['l[0]', 1], ['l. 1', 2], ['l.length', 3], ['l[5]', undefined], ['l["x"]', undefined], ['l[-1]', undefined],
    ['s.length', 5], ['s[1]', 'é'], ['s["x"]', undefined], ['s. 0', 'h'],
    ['o.a', 1], ['o["b c"]', 2], ['o.nope', undefined], ['o.toString', undefined], ['o.hasOwnProperty', undefined], ['n.x', undefined], ['none.x', undefined], ['missing.x', undefined], ['t.x', undefined],
    ['o.__proto__', undefined], ['o["constructor"]', undefined], ['l.constructor', undefined], ['s.constructor', undefined], ['o.prototype', undefined], ['constructor', undefined], ['__proto__', undefined], ['prototype', undefined],
    ['l | length', 3], ['o | length', 2], ['s | length', 5], ['5 | length', 0], ['none | length', 0], ['e | length', 0],
    ['"4.7" | int', 4], ['"x" | int', 0], ['"x" | int(7)', 7], ['(-4.7) | int', -4], ['4.9 | int', 4], ['"x" | float', 0], ['"x" | float(1.5)', 1.5], ['"2.5" | float', 2.5], ['e | float(9)', 9], ['none | float(9)', 9], ['0 | float(9)', 0], ['2.5 | float', 2.5],
    ['2.567 | round(1)', 2.6], ['2.5 | round', 3], ['-2.5 | round', -3], ['(-2.5) | round', -2], ['"2.567" | round(2)', 2.57], ['1234 | round(-2)', 1200],
    ['(-3) | abs', 3], ['3 | abs', 3], ['"-3" | abs', 3], ['5 | string', '5'], ['none | string', ''], ['"aBc" | upper', 'ABC'], ['"aBc" | lower', 'abc'], ['"  a " | trim', 'a'],
    ['none | default(4)', 4], ['e | default(4)', 4], ['0 | default(4)', 0], ['false | default(4)', false], ['5 | default(4)', 5], ['missing | default("d")', 'd'], ['none | default', undefined],
    ['"Yes" | bool', true], ['"on" | bool', true], ['"1" | bool', true], ['"enable" | bool', true], ['"true" | bool', true], ['"no" | bool', false], ['"off" | bool', false], ['"" | bool', false], ['0 | bool', false], ['2 | bool', true], ['arr | bool', false], ['l | bool', true],
    ['l | first', 1], ['l | last', 3], ['arr | first', undefined], ['arr | last', undefined], ['"ab" | first', undefined], ['"ab" | last', undefined],
    ['l | join', '123'], ['l | join("-")', '1-2-3'], ['l | join(1)', '11213'], ['"x" | join(",")', 'x'], ['5 | join', '5'], ['[1, "a", none] | join("|")', '1|a|'],
    ['min(3, 1, 2)', 1], ['max(3, 1, 2)', 3], ['abs(-2)', 2], ['int("3.9")', 3], ['int("x", 5)', 5], ['float("2.5")', 2.5], ['float("q", 8)', 8], ['length([1, 2])', 2], ['length("abc")', 3], ['now()', 0],
    ['o | length | string', '2'],
    ['[1,2,3] | join("") | int + 1', 124],
    ['1 if', undefined],
  ];
  for (const [src, want] of cases) {
    if (src === '1 if') continue;
    assert.deepEqual(evaluate(src, vars), want, src);
  }
});

test('states and functions read the environment', () => {
  const env = { state: (id: string) => ({ 'a.b': 'on', 'n.x': '12' }[id] as string | undefined), now: () => 777 };
  assert.equal(evaluate('is_state("a.b", "on")', {}, env), true);
  assert.equal(evaluate('is_state("a.b", "off")', {}, env), false);
  assert.equal(evaluate('is_state("a.b", ["off", "on"])', {}, env), true);
  assert.equal(evaluate('is_state("a.b", ["off"])', {}, env), false);
  assert.equal(evaluate('is_state("zz.q", "on")', {}, env), false);
  assert.equal(evaluate('is_state("zz.q", "unknown")', {}, env), false);
  assert.equal(evaluate('is_state("a.b", 1)', {}, env), false);
  assert.equal(evaluate('is_state("n.x", 12)', {}, env), true);
  assert.equal(evaluate('is_state("n.x", [12])', {}, env), true);
  assert.equal(evaluate('states("a.b")', {}, env), 'on');
  assert.equal(evaluate('states("zz.q")', {}, env), 'unknown');
  assert.equal(evaluate('states("zz.q")', {}), 'unknown');
  assert.equal(evaluate('is_state("a.b", "on")', {}), false);
  assert.equal(evaluate('now()', {}, env), 777);
  assert.equal(evaluate('now()', {}), 0);
  assert.equal(evaluate('states("n.x") | int * 2', {}, env), 24);
});

test('template errors say what went wrong', () => {
  const bad: [string, RegExp][] = [
    ['1 +', /^the expression ends too soon$/],
    ['(1', /^expected "\)"$/],
    ['[1', /^expected "\]"$/],
    ['l[1', /^expected "\]"$/],
    ['f(1', /^expected "\)"$/],
    ['1 2', /^unexpected "2"$/],
    ['1 )', /^unexpected "\)"$/],
    ['"abc', /^unterminated string$/],
    ["'abc\\", /^unterminated string$/],
    ['1 # 2', /^unexpected "#"$/],
    ['a = 1', /^unexpected "="$/],
    ['* 2', /^unexpected "\*"$/],
    ['1 | ', /^a filter name must follow "\|"$/],
    ['1 | 2', /^a filter name must follow "\|"$/],
    ['1 | "x"', /^a filter name must follow "\|"$/],
    ['o.', /^a name must follow "\."$/],
    ['o."x"', /^a name must follow "\."$/],
    ['o.(1)', /^a name must follow "\."$/],
    ['1 | nofilter', /^there is no filter "nofilter"$/],
    ['nofunc(1)', /^there is no function "nofunc"$/],
    ['"a" - 1', /^-: "a" is not a number$/],
    ['"a" * 1', /^\*: "a" is not a number$/],
    ['1 / 0', /^division by zero$/],
    ['1 // 0', /^division by zero$/],
    ['1 % 0', /^division by zero$/],
    ['1 / "x"', /^\/: "x" is not a number$/],
    ['"x" / 1', /^\/: "x" is not a number$/],
    ['"x" // 1', /^\/\/: "x" is not a number$/],
    ['"x" % 1', /^%: "x" is not a number$/],
    ['"x" + 1', /^\+: "x" is not a number$/],
    ['1 + "x"', /^\+: "x" is not a number$/],
    ['-"x"', /^minus: "x" is not a number$/],
    ['1 < "x"', /^<: "x" is not a number$/],
    ['"x" > 1', /^>: "x" is not a number$/],
    ['1 <= none', /^<=: "null" is not a number$/],
    ['1 >= l', /^>=: "1,2,3" is not a number$/],
    ['"x" | round', /^round: "x" is not a number$/],
    ['1 | round("q")', /^round: "q" is not a number$/],
    ['"x" | abs', /^abs: "x" is not a number$/],
    ['abs("x")', /^abs: "x" is not a number$/],
    ['min(1, "x")', /^min: "x" is not a number$/],
    ['max(1, "x")', /^max: "x" is not a number$/],
    ['[' + '1,'.repeat(100) + '1]', /^a list may hold at most 100 items$/],
  ];
  for (const [src, re] of bad) assert.throws(() => evaluate(src, { l: [1, 2, 3], o: {} }), (e: unknown) => e instanceof TemplateError && re.test(e.message), src);
  assert.equal((evaluate('[' + '1,'.repeat(99) + '1]') as unknown[]).length, 100);
  assert.throws(() => render('x'.repeat(4097) + '{{ 1 }}'), (e: unknown) => e instanceof TemplateError && e.message === 'the template is too long');
  assert.equal(render('x'.repeat(4089) + '{{ 1 }}'), 'x'.repeat(4089) + '1');
  assert.equal(render('{{ 1 }}', undefined as never), 1);
});

test('render: spacing, braces inside and text around single and several parts', () => {
  assert.equal(render('{{1}}', {}), 1);
  assert.equal(render('  {{ 1 }}  ', {}), 1);
  assert.equal(render('\n{{\n1\n}}\n', {}), 1);
  assert.equal(render('a{{ 1 }}b{{ 2 }}c', {}), 'a1b2c');
  assert.equal(render('{{ 1 }}{{ 2 }}', {}), '12');
  assert.equal(render('{{ "}" }}', {}), '}');
  assert.equal(render('plain', {}), 'plain');
  assert.equal(render('{ not }', {}), '{ not }');
  assert.equal(render('{{ 1 }} tail }}', {}), '1 tail }}');
  assert.equal(render('{{ none }}', {}), null);
  assert.equal(render('x {{ none }} y', {}), 'x  y');
  assert.equal(render('x {{ [1, 2] }} y', {}), 'x [1,2] y');
  assert.equal(render('{{ o }}!', { o: { a: 1 } }), '{"a":1}!');
  assert.equal(render('{{ 1 }', {}), '{{ 1 }');
  assert.equal(render('{{ a }}', { a: 'x', b: 1 }), 'x');
  assert.equal(render('{{ a }}', { a: undefined }), undefined);
});

test('renderData keeps numbers, nulls, dates and shapes, and renders keys\' values, not keys', () => {
  const d = new Date(5);
  const out = renderData({ a: ['{{ 1 + 1 }}', 3, null, true], '{{ k }}': 'v{{ 2 }}', n: { m: { x: '{{ q }}' } }, d }, { q: 'Q' }, {}) as Record<string, unknown>;
  assert.deepEqual(out.a, [2, 3, null, true]);
  assert.equal(out['{{ k }}'], 'v2');
  assert.deepEqual(out.n, { m: { x: 'Q' } });
  assert.equal(out.d instanceof Date ? out.d.getTime() : -1, 5);
  assert.equal(Object.getPrototypeOf(out), Object.prototype);
  const danger = JSON.parse('{"__proto__": "{{ 1 }}"}');
  const r = renderData(danger, {}, {}) as Record<string, unknown>;
  assert.equal(Object.getPrototypeOf(r), Object.prototype);
  assert.equal(Object.keys(r)[0], '__proto__');
  let deep: unknown = 'x';
  for (let i = 0; i < 20; i++) deep = [deep];
  assert.doesNotThrow(() => renderData(deep, {}, {}));
  assert.throws(() => renderData([deep], {}, {}), /nested too deeply/);
});

// ------------------------------------------------------------ definitions

const ev = (extra: Partial<Automation> = {}): Automation => ({ id: 'e', alias: 'E', triggers: [{ platform: 'event', eventType: 'go' }], actions: [{ service: 'a.b' }], ...extra });

test('definitions are refused with a message that names the automation and the problem', () => {
  const { engine } = rig();
  const bad: [Automation, RegExp][] = [
    [ev({ id: '' }), /^an automation needs an id and an alias$/],
    [ev({ alias: '' }), /^an automation needs an id and an alias$/],
    [ev({ triggers: [] }), /^E: it needs at least one trigger$/],
    [ev({ mode: 'weird' as never }), /^E: unknown mode weird$/],
    [ev({ max: 0 }), /^E: max must be between 1 and 1000$/],
    [ev({ max: 1001 }), /^E: max must be between 1 and 1000$/],
    [ev({ max: 1.5 }), /^E: max must be between 1 and 1000$/],
    [ev({ triggers: [{ platform: 'time', at: '25:00' }] }), /^"25:00" is not a time of day$/],
    [ev({ triggers: [{ platform: 'time', at: '12:60' }] }), /^"12:60" is not a time of day$/],
    [ev({ triggers: [{ platform: 'time', at: '12' }] }), /not a time of day/],
    [ev({ triggers: [{ platform: 'time', at: 'x12:30' }] }), /not a time of day/],
    [ev({ triggers: [{ platform: 'time', at: '12:30x' }] }), /not a time of day/],
    [ev({ triggers: [{ platform: 'time', at: '123:30' }] }), /not a time of day/],
    [ev({ triggers: [{ platform: 'time_pattern', everySeconds: 0 }] }), /^E: a time pattern needs whole seconds of 1 or more$/],
    [ev({ triggers: [{ platform: 'time_pattern', everySeconds: 1.5 }] }), /whole seconds/],
    [ev({ triggers: [{ platform: 'template', valueTemplate: '1 +' }] }), /ends too soon/],
    [ev({ triggers: [{ platform: 'numeric_state', entity: 'x.y' }] }), /^E: a numeric trigger needs above or below$/],
    [ev({ actions: [{ delay: 'soon' }] }), /^"soon" is not a duration$/],
    [ev({ actions: [{ repeat: { sequence: [] } }] }), /^E: a repeat needs count, while, until or for each$/],
    [ev({ actions: [{ waitTemplate: '1 +' }] }), /ends too soon/],
    [ev({ actions: [{ if: [], then: [{ delay: 'soon' }] }] }), /not a duration/],
    [ev({ actions: [{ if: [], then: [], else: [{ delay: 'soon' }] }] }), /not a duration/],
    [ev({ actions: [{ choose: [{ conditions: [], sequence: [{ delay: 'soon' }] }], default: [] }] }), /not a duration/],
    [ev({ actions: [{ choose: [], default: [{ delay: 'soon' }] }] }), /not a duration/],
    [ev({ actions: [{ repeat: { count: 1, sequence: [{ delay: 'soon' }] } }] }), /not a duration/],
    [ev({ actions: [{ parallel: [[{ delay: 'soon' }]] }] }), /not a duration/],
  ];
  for (const [a, re] of bad) assert.throws(() => engine.add(a), (e: unknown) => e instanceof Error && re.test(e.message), JSON.stringify(a).slice(0, 80));
  const ok: Automation[] = [
    ev({ mode: 'queued', max: 1000 }), ev({ max: 1 }), ev({ triggers: [{ platform: 'time', at: '23:59' }] }), ev({ triggers: [{ platform: 'time', at: '0:00' }] }), ev({ triggers: [{ platform: 'time', at: '07:05:09' }] }),
    ev({ triggers: [{ platform: 'time_pattern', everySeconds: 1 }] }), ev({ triggers: [{ platform: 'numeric_state', entity: 'x.y', above: 0 }] }), ev({ triggers: [{ platform: 'numeric_state', entity: 'x.y', below: 0 }] }),
    ev({ actions: [{ delay: '0:00:05' }, { delay: 3 }, { repeat: { while: [] , sequence: [] } }, { repeat: { until: [], sequence: [] } }, { repeat: { forEach: [], sequence: [] } }, { repeat: { count: 0, sequence: [] } }] }),
  ];
  for (const a of ok) engine.add(a);
  const nest = (n: number): Automation['actions'] => (n === 0 ? [{ service: 'a.b' }] : [{ if: [], then: nest(n - 1) }]);
  engine.add(ev({ actions: nest(10) }));
  assert.throws(() => engine.add(ev({ actions: nest(11) })), /E: actions are nested too deeply$/);
  const viaChoose = (n: number): Automation['actions'] => (n === 0 ? [{ service: 'a.b' }] : [{ choose: [{ conditions: [], sequence: viaChoose(n - 1) }] }]);
  assert.throws(() => engine.add(ev({ actions: viaChoose(11) })), /nested too deeply/);
  const viaElse = (n: number): Automation['actions'] => (n === 0 ? [{ service: 'a.b' }] : [{ if: [], then: [], else: viaElse(n - 1) }]);
  assert.throws(() => engine.add(ev({ actions: viaElse(11) })), /nested too deeply/);
  const viaDefault = (n: number): Automation['actions'] => (n === 0 ? [{ service: 'a.b' }] : [{ choose: [], default: viaDefault(n - 1) }]);
  assert.throws(() => engine.add(ev({ actions: viaDefault(11) })), /nested too deeply/);
  const viaRepeat = (n: number): Automation['actions'] => (n === 0 ? [{ service: 'a.b' }] : [{ repeat: { count: 1, sequence: viaRepeat(n - 1) } }]);
  assert.throws(() => engine.add(ev({ actions: viaRepeat(11) })), /nested too deeply/);
  const viaPar = (n: number): Automation['actions'] => (n === 0 ? [{ service: 'a.b' }] : [{ parallel: [viaPar(n - 1)] }]);
  assert.throws(() => engine.add(ev({ actions: viaPar(11) })), /nested too deeply/);
  assert.throws(() => engine.setEnabled('ghost', true), /no automation ghost$/);
  assert.throws(() => engine.trigger('ghost'), /no automation ghost$/);
  assert.deepEqual(engine.tracesOf('ghost'), []);
  assert.equal(engine.runningCount('ghost'), 0);
});

test('a time of day and a duration are read as clock arithmetic', async () => {
  const { engine, calls, clock } = rig(Date.UTC(2026, 0, 5, 7, 5, 0));
  engine.add(ev({ triggers: [{ platform: 'time', at: '07:05:30' }], actions: [{ service: 'a.b' }] }));
  assert.equal(engine.tick().length, 1);
  engine.add(ev({ id: 'd', actions: [{ delay: '1:02:03' }, { service: 'x.y' }] }));
  const r = engine.handleEvent('go').find((x) => x.runId !== undefined)!;
  await flush();
  assert.equal(engine.nextDue(), clock.now + 3_723_000);
  const tr = engine.tracesOf('d')[0]!;
  assert.deepEqual(tr.steps.map((s) => [s.path, s.type, s.result]), [['action/0', 'delay', 3723]]);
  void r;
  void calls;
  void clock;
});

// ------------------------------------------------------------ triggers

test('a state trigger needs the right entity, direction and change; "from" and "to" are exact', async () => {
  const { engine } = rig();
  engine.add(ev({ triggers: [{ platform: 'state', entity: 'x.y', from: 'a', to: 'b' }] }));
  assert.equal(engine.handleState('x.z', 'a', 'b').length, 0);
  assert.equal(engine.handleState('x.y', 'a', 'c').length, 0);
  assert.equal(engine.handleState('x.y', 'c', 'b').length, 0);
  assert.equal(engine.handleState('x.y', undefined, 'b').length, 0);
  assert.equal(engine.handleState('x.y', 'a', undefined).length, 0);
  const runs = engine.handleState('x.y', 'a', 'b', { extra: 7 });
  assert.equal(runs.length, 1);
  const t = await runs[0]!.done;
  assert.deepEqual(t.trigger, { platform: 'state', id: '0', idx: 0, entity_id: 'x.y', from_state: 'a', to_state: 'b', extra: 7 });
  engine.add(ev({ id: 'any', triggers: [{ platform: 'state', entity: 'q.q', id: 'mine' }] }));
  const a = await engine.handleState('q.q', undefined, 'on')[0]!.done;
  assert.equal(a.trigger.id, 'mine');
  const b = await engine.handleState('q.q', 'on', undefined)[0]!.done;
  assert.equal(b.trigger.to_state, undefined);
  assert.equal(engine.handleState('q.q', 'on', 'on').length, 0);
});

test('a hold of zero or less runs at once, a hold is replaced by a newer one, and a disabled automation drops its holds', async () => {
  const { engine, clock } = rig();
  engine.add(ev({ id: 'h0', triggers: [{ platform: 'state', entity: 'x.y', forSeconds: 0 }] }));
  assert.equal(engine.handleState('x.y', 'a', 'b').length, 1);
  assert.equal(engine.nextDue(), undefined);
  engine.add(ev({ id: 'hn', triggers: [{ platform: 'state', entity: 'x.n', forSeconds: -5 }] }));
  assert.equal(engine.handleState('x.n', 'a', 'b').length, 1);
  engine.add(ev({ id: 'h1', triggers: [{ platform: 'state', entity: 'x.h', forSeconds: 10 }] }));
  engine.handleState('x.h', 'a', 'b');
  clock.now += 5000;
  engine.handleState('x.h', 'b', 'c');
  assert.equal(engine.nextDue(), clock.now + 10_000, 'only the newer hold is kept');
  engine.setEnabled('h1', false);
  assert.equal(engine.nextDue(), undefined);
  clock.now += 60_000;
  assert.equal(engine.tick().length, 0);
  engine.setEnabled('h1', true);
  engine.handleState('x.h', 'c', 'd');
  engine.add(ev({ id: 'h2', triggers: [{ platform: 'state', entity: 'x.h', forSeconds: 10 }] }));
  engine.handleState('x.h', 'd', 'e');
  engine.setEnabled('h1', false);
  assert.equal(engine.nextDue(), clock.now + 10_000, 'the other automation keeps its hold');
  engine.remove('h2');
  assert.equal(engine.nextDue(), undefined);
  engine.setEnabled('h1', true);
  engine.handleState('x.h', 'e', 'f');
  assert.equal(engine.tick().length, 0);
  clock.now += 10_000;
  engine.setEnabled('h1', false);
  engine.setEnabled('h1', true);
  assert.equal(engine.tick().length, 0, 'switching off dropped the hold');
});

test('a hold due while its automation is disabled is not run', () => {
  const { engine, clock } = rig();
  engine.add(ev({ id: 'hd', triggers: [{ platform: 'state', entity: 'x.h', forSeconds: 10 }] }));
  engine.handleState('x.h', 'a', 'b');
  engine.add({ ...ev({ id: 'hd', triggers: [{ platform: 'state', entity: 'x.h', forSeconds: 10 }] }), enabled: false });
  clock.now += 20_000;
  assert.equal(engine.tick().length, 0);
});

test('a numeric trigger reads numbers strictly: blanks and text never count, the edges are outside', async () => {
  const { engine } = rig();
  engine.add(ev({ triggers: [{ platform: 'numeric_state', entity: 'x.t', above: 10, below: 20 }] }));
  const seq: [string | undefined, number][] = [['10', 0], ['11', 1], ['12', 0], ['20', 0], ['15', 1], ['', 0], ['16', 1], ['x', 0], ['19', 1], [undefined, 0], ['  ', 0], ['19.5', 1]];
  for (const [to, want] of seq) assert.equal(engine.handleState('x.t', 'p', to).length, want, String(to));
  assert.equal(engine.handleState('x.other', 'p', '15').length, 0);
  engine.add(ev({ id: 'nb', triggers: [{ platform: 'numeric_state', entity: 'x.b', below: 5 }] }));
  assert.equal(engine.handleState('x.b', 'p', '4').length, 1);
  assert.equal(engine.handleState('x.b', 'p', '5').length, 0);
  engine.add(ev({ id: 'na', triggers: [{ platform: 'numeric_state', entity: 'x.a', above: 5 }] }));
  assert.equal(engine.handleState('x.a', 'p', '6').length, 1);
  assert.equal(engine.handleState('x.a', 'p', '5').length, 0);
  assert.equal(engine.handleState('x.a', 'p', '8').length, 1, 'back inside after 5');
  assert.equal(engine.handleState('x.a', 'p', '9').length, 0, 'still inside, no second run');
  engine.add(ev({ id: 'ns', triggers: [{ platform: 'numeric_state', entity: 'x.s', above: 0 }, { platform: 'numeric_state', entity: 'x.s', below: 0 }] }));
  assert.equal(engine.handleState('x.s', 'p', '5').length, 1, 'each trigger remembers its own side');
  assert.equal(engine.handleState('x.s', 'p', '-5').length, 1);
});

test('event data must match exactly and the event is in the trace; disabled automations and other events are skipped', async () => {
  const { engine } = rig();
  engine.add(ev({ id: 'ed', triggers: [{ platform: 'event', eventType: 'go', data: { k: 1 } }] }));
  engine.add({ ...ev({ id: 'off' }), enabled: false });
  assert.equal(engine.handleEvent('go', {}).length, 0);
  assert.equal(engine.handleEvent('go', { k: 2 }).length, 0);
  assert.equal(engine.handleEvent('go', { k: '1' }).length, 0);
  assert.equal(engine.handleEvent('other', { k: 1 }).length, 0);
  assert.equal(engine.handleEvent('go', Object.create({ k: 1 })).length, 0, 'an inherited field does not count');
  const runs = engine.handleEvent('go', { k: 1, more: true });
  assert.equal(runs.length, 1);
  assert.deepEqual((await runs[0]!.done).trigger, { platform: 'event', id: '0', idx: 0, event: { event_type: 'go', data: { k: 1, more: true } } });
});

test('a webhook reaches only its own id, skips disabled automations and carries the payload', async () => {
  const { engine } = rig();
  engine.add(ev({ id: 'w1', triggers: [{ platform: 'webhook', webhookId: 'abc' }] }));
  engine.add({ ...ev({ id: 'w2', triggers: [{ platform: 'webhook', webhookId: 'abc' }] }), enabled: false });
  engine.add(ev({ id: 'w3', triggers: [{ platform: 'webhook', webhookId: 'xyz' }] }));
  const runs = engine.handleWebhook('abc', { n: 1 });
  assert.equal(runs.length, 1);
  assert.deepEqual((await runs[0]!.done).trigger, { platform: 'webhook', id: '0', idx: 0, webhook_id: 'abc', json: { n: 1 } });
  assert.equal((await engine.handleWebhook('xyz')[0]!.done).trigger.json, null);
});

test('time triggers fire within the hour after their minute, once a day, in the local zone, and not for disabled automations', async () => {
  const { engine, clock } = rig(Date.UTC(2026, 0, 5, 6, 59, 0), 60);
  engine.add(ev({ triggers: [{ platform: 'time', at: '08:00' }] }));
  engine.add({ ...ev({ id: 'dis', triggers: [{ platform: 'time', at: '08:00' }] }), enabled: false });
  assert.equal(engine.tick().length, 0, '07:59 local');
  clock.now += 60_000;
  const first = engine.tick();
  assert.equal(first.length, 1, '08:00 local');
  assert.equal((await first[0]!.done).trigger.now, clock.now);
  assert.equal(engine.tick().length, 0, 'once a day');
  clock.now += 24 * 3600_000;
  assert.equal(engine.tick().length, 1, 'again the next day');
  clock.now += 3600_000 - 60_000;
  assert.equal(engine.tick().length, 0);
  const late = rig(Date.UTC(2026, 0, 5, 9, 0, 0));
  late.engine.add(ev({ triggers: [{ platform: 'time', at: '08:00' }] }));
  assert.equal(late.engine.tick().length, 0, 'an hour late is too late');
  late.clock.now -= 60_000;
  assert.equal(late.engine.tick().length, 1, 'a minute short of an hour is still on time');
});

test('the day for "once a day" turns over at local midnight, not at UTC midnight', () => {
  const { engine, clock } = rig(Date.UTC(2026, 0, 5, 23, 30, 0), 60);
  engine.add(ev({ triggers: [{ platform: 'time', at: '00:10' }] }));
  assert.equal(engine.tick().length, 1, '00:30 local on the 6th');
  clock.now += 39 * 60_000;
  assert.equal(engine.tick().length, 0, '01:09 local is still the 6th, though it is the 6th in UTC too now');
  clock.now += 24 * 3600_000 + 60_000;
  assert.equal(engine.tick().length, 0, '01:10 local on the 7th is outside the hour');
  clock.now -= 59 * 60_000;
  assert.equal(engine.tick().length, 1, '00:11 local on the 7th');
});

test('a time pattern fires once per slot crossed and only after it has seen a first slot', () => {
  const { engine, clock } = rig(Date.UTC(2026, 0, 5, 12, 0, 5));
  engine.add(ev({ triggers: [{ platform: 'time_pattern', everySeconds: 10 }] }));
  engine.add({ ...ev({ id: 'dis', triggers: [{ platform: 'time_pattern', everySeconds: 10 }] }), enabled: false });
  assert.equal(engine.tick().length, 0, 'the first tick only learns the slot');
  clock.now += 4000;
  assert.equal(engine.tick().length, 0);
  clock.now += 1000;
  assert.equal(engine.tick().length, 1);
  clock.now += 35_000;
  assert.equal(engine.tick().length, 1, 'missed slots fire once');
  assert.equal(engine.tick().length, 0);
});

test('a template trigger starts false: a template that is already true does not fire, a throwing one counts as false', async () => {
  const { engine, states } = rig();
  states.set('x.y', 'on');
  engine.add(ev({ triggers: [{ platform: 'template', valueTemplate: 'is_state("x.y", "on")' }] }));
  engine.add({ ...ev({ id: 'dis', triggers: [{ platform: 'template', valueTemplate: 'true' }] }), enabled: false });
  engine.add(ev({ id: 'boom', triggers: [{ platform: 'template', valueTemplate: '1 / 0' }] }));
  assert.equal(engine.tick().length, 0, 'seen as true for the first time: no fire');
  states.set('x.y', 'off');
  assert.equal(engine.handleState('x.y', 'on', 'off').length, 0);
  states.set('x.y', 'on');
  const runs = engine.handleState('x.y', 'off', 'on');
  assert.equal(runs.length, 1);
  assert.deepEqual((await runs[0]!.done).trigger, { platform: 'template', id: '0', idx: 0 });
  assert.equal(engine.tracesOf('boom').length, 0);
});

test('a manual trigger names itself, carries variables, and respects conditions unless told otherwise', async () => {
  const { engine, calls } = rig();
  engine.add(ev({ conditions: [{ condition: 'template', valueTemplate: 'trigger.who == "me"' }], actions: [{ service: 'a.b', data: { w: '{{ trigger.who }}' } }] }));
  const no = await engine.trigger('e', { who: 'you' }).done;
  assert.equal(no.status, 'condition-failed');
  assert.deepEqual(no.trigger, { platform: 'manual', id: 'manual', idx: -1, who: 'you' });
  const yes = await engine.trigger('e', { who: 'me' }).done;
  assert.equal(yes.status, 'finished');
  const skip = await engine.trigger('e', { who: 'you' }, true).done;
  assert.equal(skip.status, 'finished');
  assert.deepEqual(calls.map((c) => c.data.w), ['me', 'you']);
});

// ------------------------------------------------------------ conditions

test('condition messages say which one failed and why', async () => {
  const { engine, states } = rig();
  states.set('x.on', 'on');
  states.set('x.num', '7');
  states.set('x.txt', 'abc');
  const failing = async (c: NonNullable<Automation['conditions']>): Promise<string | undefined> => {
    const e = new (engine.constructor as new (env: never) => typeof engine)(undefined as never);
    void e;
    engine.remove('c');
    engine.add(ev({ id: 'c', conditions: c }));
    const t = await engine.handleEvent('go').at(-1)!.done;
    return t.status === 'finished' ? 'passed' : (t.reason ?? t.status);
  };
  assert.equal(await failing([{ condition: 'state', entity: 'x.on', state: 'off' }]), 'condition/0: x.on is on, not off');
  assert.equal(await failing([{ condition: 'state', entity: 'x.on', state: ['off', 'idle'] }]), 'condition/0: x.on is on, not off or idle');
  assert.equal(await failing([{ condition: 'state', entity: 'x.gone', state: 'on' }]), 'condition/0: x.gone is missing, not on');
  assert.equal(await failing([{ condition: 'state', entity: 'x.on', state: ['x', 'on'] }]), 'passed');
  assert.equal(await failing([{ condition: 'state', entity: 'x.on', state: 'on' }, { condition: 'state', entity: 'x.on', state: 'no' }]), 'condition/1: x.on is on, not no');
  assert.equal(await failing([{ condition: 'numeric_state', entity: 'x.txt', above: 1 }]), 'condition/0: x.txt is not a number');
  assert.equal(await failing([{ condition: 'numeric_state', entity: 'x.gone', above: 1 }]), 'condition/0: x.gone is not a number');
  assert.equal(await failing([{ condition: 'numeric_state', entity: 'x.num', above: 7 }]), 'condition/0: x.num is 7, not above 7');
  assert.equal(await failing([{ condition: 'numeric_state', entity: 'x.num', below: 7 }]), 'condition/0: x.num is 7, not below 7');
  assert.equal(await failing([{ condition: 'numeric_state', entity: 'x.num', above: 6, below: 8 }]), 'passed');
  assert.equal(await failing([{ condition: 'numeric_state', entity: 'x.num', above: 6.5 }]), 'passed');
  assert.equal(await failing([{ condition: 'numeric_state', entity: 'x.num', below: 7.5 }]), 'passed');
  assert.equal(await failing([{ condition: 'numeric_state', entity: 'x.num', above: 8, below: 9 }]), 'condition/0: x.num is 7, not above 8');
  assert.equal(await failing([{ condition: 'template', valueTemplate: '0' }]), 'condition/0: the template was 0');
  assert.equal(await failing([{ condition: 'template', valueTemplate: '""' }]), 'condition/0: the template was empty');
  assert.equal(await failing([{ condition: 'template', valueTemplate: 'none' }]), 'condition/0: the template was empty');
  assert.equal(await failing([{ condition: 'template', valueTemplate: '1' }]), 'passed');
  assert.equal(await failing([{ condition: 'trigger', id: 'nope' }]), 'condition/0: the trigger was 0');
  assert.equal(await failing([{ condition: 'trigger', id: ['0', 'z'] }]), 'passed');
  assert.equal(await failing([{ condition: 'trigger', id: '0' }]), 'passed');
  assert.equal(await failing([{ condition: 'and', conditions: [{ condition: 'template', valueTemplate: '1' }, { condition: 'template', valueTemplate: '0' }] }]), 'condition/0/1: the template was 0');
  assert.equal(await failing([{ condition: 'and', conditions: [] }]), 'passed');
  assert.equal(await failing([{ condition: 'or', conditions: [{ condition: 'template', valueTemplate: '0' }, { condition: 'template', valueTemplate: '""' }] }]), 'condition/0: none of the alternatives held (condition/0/0: the template was 0; condition/0/1: the template was empty)');
  assert.equal(await failing([{ condition: 'or', conditions: [{ condition: 'template', valueTemplate: '0' }, { condition: 'template', valueTemplate: '1' }] }]), 'passed');
  assert.equal(await failing([{ condition: 'or', conditions: [] }]), 'condition/0: none of the alternatives held ()');
  assert.equal(await failing([{ condition: 'not', conditions: [{ condition: 'template', valueTemplate: '1' }] }]), 'condition/0: something that must not hold did hold');
  assert.equal(await failing([{ condition: 'not', conditions: [{ condition: 'template', valueTemplate: '0' }, { condition: 'template', valueTemplate: '1' }] }]), 'condition/0: something that must not hold did hold');
  assert.equal(await failing([{ condition: 'not', conditions: [{ condition: 'template', valueTemplate: '0' }] }]), 'passed');
  assert.equal(await failing([{ condition: 'not', conditions: [] }]), 'passed');
  assert.deepEqual(engine.tracesOf('c').at(-1)!.steps.map((s) => [s.path, s.type, s.result]), [['condition', 'condition', true], ['action/0', 'service', { service: 'a.b', data: {} }]]);
});

test('the trace of a failed condition keeps the reason in the step and the run', async () => {
  const { engine } = rig();
  engine.add(ev({ conditions: [{ condition: 'template', valueTemplate: '0' }] }));
  const t = await engine.handleEvent('go')[0]!.done;
  assert.deepEqual(t.steps.map((s) => [s.path, s.type, s.result, s.error]), [['condition', 'condition', false, 'condition/0: the template was 0']]);
  assert.equal(t.reason, 'condition/0: the template was 0');
  assert.equal(t.status, 'condition-failed');
  assert.ok(t.finishedAt !== undefined);
});

test('a time window is [after, before) in local time, a window over midnight wraps, and a weekday list filters', async () => {
  const at = (h: number, m: number, offset = 0) => Date.UTC(2026, 0, 5, h, m, 0) - offset * 60_000;
  const verdict = async (now: number, offset: number, cond: NonNullable<Automation['conditions']>): Promise<string> => {
    const { engine } = rig(now, offset);
    engine.add(ev({ conditions: cond }));
    const t = await engine.handleEvent('go')[0]!.done;
    return t.status === 'finished' ? 'ok' : t.reason!;
  };
  const w = [{ condition: 'time' as const, after: '08:00', before: '17:00' }];
  assert.equal(await verdict(at(7, 59), 0, w), 'condition/0: it is outside the time window');
  assert.equal(await verdict(at(8, 0), 0, w), 'ok');
  assert.equal(await verdict(at(16, 59), 0, w), 'ok');
  assert.equal(await verdict(at(17, 0), 0, w), 'condition/0: it is outside the time window');
  assert.equal(await verdict(at(12, 0), 0, [{ condition: 'time', after: '12:00', before: '12:00' }]), 'condition/0: it is outside the time window', 'an empty window');
  const wrap = [{ condition: 'time' as const, after: '22:00', before: '06:00' }];
  assert.equal(await verdict(at(21, 59), 0, wrap), 'condition/0: it is outside the time window');
  assert.equal(await verdict(at(22, 0), 0, wrap), 'ok');
  assert.equal(await verdict(at(5, 59), 0, wrap), 'ok');
  assert.equal(await verdict(at(6, 0), 0, wrap), 'condition/0: it is outside the time window');
  assert.equal(await verdict(at(12, 0), 0, wrap), 'condition/0: it is outside the time window');
  assert.equal(await verdict(at(8, 0), 0, [{ condition: 'time', after: '08:00' }]), 'ok');
  assert.equal(await verdict(at(7, 59), 0, [{ condition: 'time', after: '08:00' }]), 'condition/0: it is outside the time window');
  assert.equal(await verdict(at(7, 59), 0, [{ condition: 'time', before: '08:00' }]), 'ok');
  assert.equal(await verdict(at(8, 0), 0, [{ condition: 'time', before: '08:00' }]), 'condition/0: it is outside the time window');
  assert.equal(await verdict(at(23, 59), 0, [{ condition: 'time' }]), 'ok');
  assert.equal(await verdict(at(7, 30, 60), 60, w), 'condition/0: it is outside the time window', 'local 07:30 at +60');
  assert.equal(await verdict(at(7, 30, 60), 60, [{ condition: 'time', after: '07:00', before: '08:00' }]), 'ok');
  // 2026-01-05 is a Monday (1)
  assert.equal(await verdict(at(12, 0), 0, [{ condition: 'time', weekday: [1] }]), 'ok');
  assert.equal(await verdict(at(12, 0), 0, [{ condition: 'time', weekday: [0, 6] }]), 'condition/0: today is weekday 1');
  assert.equal(await verdict(at(23, 30), 60, [{ condition: 'time', weekday: [2] }]), 'ok', 'local time is already Tuesday');
  assert.equal(await verdict(at(12, 0), 0, [{ condition: 'time', weekday: [] }]), 'condition/0: today is weekday 1');
});

// ------------------------------------------------------------ actions and traces

const steps = (t: { steps: readonly { path: string; type: string; result?: unknown; error?: string }[] }) => t.steps.map((s) => [s.path, s.type, s.result ?? s.error ?? null]);

test('every kind of step leaves its path, type and result in the trace', async () => {
  const { engine, states } = rig();
  states.set('x.s', 'on');
  engine.add(
    ev({
      variables: { base: 2 },
      actions: [
        { service: 'a.b', data: { v: '{{ base + 1 }}' }, responseVariable: 'resp' },
        { variables: { k: '{{ resp.ok }}', j: 5 } },
        { event: 'done', eventData: { k: '{{ k }}' } },
        { condition: { condition: 'state', entity: 'x.s', state: 'on' } },
        { if: [{ condition: 'template', valueTemplate: 'j == 5' }], then: [{ delay: 0 }], else: [{ stop: 'no' }] },
        { if: [{ condition: 'template', valueTemplate: 'j == 6' }], then: [{ stop: 'no' }], else: [{ delay: 0 }] },
        { choose: [{ conditions: [{ condition: 'template', valueTemplate: 'j == 6' }], sequence: [] }, { conditions: [{ condition: 'template', valueTemplate: 'j == 5' }], sequence: [{ delay: 0 }] }] },
        { choose: [{ conditions: [{ condition: 'template', valueTemplate: 'j == 6' }], sequence: [] }], default: [{ delay: 0 }] },
        { repeat: { count: 2, sequence: [{ delay: 0 }] } },
        { parallel: [[{ delay: 0 }], [{ delay: 0 }]] },
        { enabled: false, service: 'never.run' },
        { delay: 0 },
      ],
    }),
  );
  const t = await engine.handleEvent('go')[0]!.done;
  assert.equal(t.status, 'finished');
  assert.deepEqual(steps(t), [
    ['action/0', 'service', { service: 'a.b', data: { v: 3 } }],
    ['action/1', 'variables', ['k', 'j']],
    ['action/2', 'event', 'done'],
    ['action/3', 'condition', true],
    ['action/4', 'if', true],
    ['action/4/then/0', 'delay', 0],
    ['action/5', 'if', false],
    ['action/5/else/0', 'delay', 0],
    ['action/6', 'choose', 1],
    ['action/6/choose/1/sequence/0', 'delay', 0],
    ['action/7', 'choose', 'default'],
    ['action/7/default/0', 'delay', 0],
    ['action/8', 'repeat', 2],
    ['action/8/repeat/sequence/0', 'delay', 0],
    ['action/8/repeat/sequence/0', 'delay', 0],
    ['action/9', 'parallel', 2],
    ['action/9/parallel/0/0', 'delay', 0],
    ['action/9/parallel/1/0', 'delay', 0],
    ['action/10', 'skipped', 'disabled'],
    ['action/11', 'delay', 0],
  ]);
  assert.deepEqual(t.steps.every((s) => s.at === t.startedAt), true);
  assert.equal(engine.runningCount('e'), 0);
});

test('events fire with their data rendered, and a missing fire hook is fine', async () => {
  const { engine, events } = rig();
  engine.add(ev({ variables: { who: 'ana' }, actions: [{ event: 'hello', eventData: { to: '{{ who }}', n: '{{ 1 + 1 }}' } }] }));
  await engine.handleEvent('go')[0]!.done;
  assert.deepEqual(events, [{ type: 'hello', data: { to: 'ana', n: 2 } }]);
  const bare = new Engine({ now: () => 0, state: () => undefined, call: async () => null, newId: () => 'r' });
  bare.add(ev({ actions: [{ event: 'x' }] }));
  assert.equal((await bare.handleEvent('go')[0]!.done).status, 'finished');
});

test('service names are checked before anything is called, and a response variable holds the answer', async () => {
  const { engine, calls } = rig();
  for (const s of ['light', 'Light.on', '1a.b', 'a.1b', 'a.b.c', 'a. b', 'a.b;', '.b', 'a.']) {
    engine.remove('e');
    engine.add(ev({ actions: [{ service: s }] }));
    const t = await engine.handleEvent('go')[0]!.done;
    assert.equal(t.status, 'error', s);
    assert.equal(t.reason, `action/0: "${s}" is not a service name`);
  }
  assert.equal(calls.length, 0);
  engine.remove('e');
  engine.add(ev({ actions: [{ service: 'a_1.b_2', responseVariable: 'r' }, { service: 'c.d', data: { got: '{{ r.service }}' } }, { service: 'e.f' }] }));
  await engine.handleEvent('go')[0]!.done;
  assert.deepEqual(calls.map((c) => [c.service, c.data]), [['a_1.b_2', {}], ['c.d', { got: 'a_1.b_2' }], ['e.f', {}]]);
});

test('delays accept numbers, h:mm:ss text, number text and templates, and refuse the rest', async () => {
  const { engine, clock } = rig();
  const run = async (delay: number | string) => {
    engine.remove('e');
    await flush();
    engine.add(ev({ variables: { d: 4, bad: 'soon' }, actions: [{ delay }] }));
    return engine.handleEvent('go')[0]!;
  };
  const due = async (delay: number | string): Promise<number | undefined> => {
    await run(delay);
    await flush();
    const d = engine.nextDue();
    return d === undefined ? undefined : d - clock.now;
  };
  assert.equal(await due(3), 3000);
  assert.equal(await due(1.5), 1500);
  assert.equal(await due('0:01:30'), 90_000);
  assert.equal(await due('12:00:00'), 43_200_000);
  assert.equal(await due('{{ "2.5" }}'), 2500);
  assert.equal(await due('{{ "7" }}'), 7000);
  assert.equal(await due('{{ d }}'), 4000);
  assert.equal(await due('{{ d * 2 }}'), 8000);
  assert.equal(await due('0:00:{{ 30 }}'), 30_000);
  assert.equal(await due(7 * 86_400), 7 * 86_400_000);
  const refused = async (delay: number | string, re: RegExp) => {
    const t = await (await run(delay)).done;
    assert.equal(t.status, 'error', String(delay));
    assert.match(t.reason!, re);
  };
  await refused(-1, /^action\/0: a delay must be between 0 seconds and 7 days$/);
  await refused(7 * 86_400 + 1, /between 0 seconds and 7 days/);
  await refused(Number.NaN, /between 0 seconds and 7 days/);
  await refused('{{ bad }}', /"soon" is not a duration/);
  await refused('{{ none }}', /not a duration|between 0 seconds/);
  await refused('{{ "-5" }}', /is not a duration/);
  await refused('{{ "1.5.2" }}', /is not a duration/);
  await refused('{{ "1:2:3" }}', /is not a duration/);
  await refused('200:00:00', /between 0 seconds and 7 days/);
  const t = await (await run(0)).done;
  assert.equal(t.status, 'finished', 'a delay of zero is allowed and does not wait');
  assert.equal(engine.nextDue(), undefined);
});

test('a delay lets time pass only when tick settles it, and a run that is removed during a delay ends aborted', async () => {
  const { engine, clock, calls } = rig();
  engine.add(ev({ actions: [{ delay: 10 }, { service: 'a.after' }] }));
  const r = engine.handleEvent('go')[0]!;
  await flush();
  assert.equal(engine.runningCount('e'), 1);
  clock.now += 9000;
  engine.tick();
  await flush();
  assert.equal(calls.length, 0);
  clock.now += 1000;
  engine.tick();
  const t = await r.done;
  assert.equal(t.status, 'finished');
  assert.equal(t.finishedAt, clock.now);
  assert.equal(calls.length, 1);
  assert.equal(engine.nextDue(), undefined);
});

test('wait_template: an already true template does not wait, no timeout waits for ever, the result lands in wait.completed', async () => {
  const { engine, states, clock } = rig();
  states.set('x.d', 'on');
  engine.add(ev({ actions: [{ waitTemplate: 'is_state("x.d", "on")' }, { variables: { c: '{{ wait.completed }}' } }, { service: 'a.b', data: { c: '{{ c }}' } }] }));
  const t = await engine.handleEvent('go')[0]!.done;
  assert.deepEqual(steps(t).slice(0, 1), [['action/0', 'wait_template', { completed: true }]]);
  engine.remove('e');
  states.set('x.d', 'off');
  engine.add(ev({ actions: [{ waitTemplate: 'is_state("x.d", "on")' }] }));
  const r = engine.handleEvent('go')[0]!;
  await flush();
  assert.equal(engine.nextDue(), undefined, 'no timeout, no deadline');
  clock.now += 10 * 86_400_000;
  engine.tick();
  await flush();
  assert.equal(engine.runningCount('e'), 1);
  states.set('x.d', 'on');
  engine.handleState('x.d', 'off', 'on');
  assert.equal((await r.done).status, 'finished');
  engine.remove('e');
  engine.add(ev({ actions: [{ waitTemplate: 'false', timeoutSeconds: 5 }] }));
  const r2 = engine.handleEvent('go')[0]!;
  await flush();
  assert.equal(engine.nextDue(), clock.now + 5000);
  clock.now += 4999;
  engine.tick();
  await flush();
  assert.equal(engine.runningCount('e'), 1);
  clock.now += 1;
  engine.tick();
  const t2 = await r2.done;
  assert.equal(t2.reason, 'action/0: timed out waiting for false');
  assert.deepEqual(steps(t2), [['action/0', 'wait_template', { completed: false }]]);
  engine.remove('e');
  engine.add(ev({ actions: [{ waitTemplate: 'false', timeoutSeconds: 0 }] }));
  const t3 = await engine.handleEvent('go')[0]!.done;
  assert.match(t3.reason!, /timed out waiting/);
  engine.remove('e');
  engine.add(ev({ actions: [{ waitTemplate: '1 / 0' }] }));
  assert.equal((await engine.handleEvent('go')[0]!.done).reason, 'action/0: division by zero');
  engine.remove('e');
  states.set('x.z', '1');
  engine.add(ev({ actions: [{ waitTemplate: '10 / (states("x.z") | float) > 100' }] }));
  const r4 = engine.handleEvent('go')[0]!;
  await flush();
  states.set('x.z', '0');
  engine.handleState('x.z', '1', '0');
  await flush();
  assert.equal(engine.runningCount('e'), 1, 'a template that throws while waiting is not true yet');
  states.set('x.z', '0.05');
  engine.handleState('x.z', '0', '0.05');
  assert.equal((await r4.done).status, 'finished');
});

test('stopping and failing: a stop gives its reason, errors are traced, and continueOnError carries on', async () => {
  const { engine, calls } = rig();
  engine.add(ev({ actions: [{ service: 'a.one' }, { stop: 'enough' }, { service: 'a.two' }] }));
  const t = await engine.handleEvent('go')[0]!.done;
  assert.deepEqual([t.status, t.reason], ['stopped', 'enough']);
  assert.deepEqual(steps(t), [['action/0', 'service', { service: 'a.one', data: {} }], ['action/1', 'stop', 'enough']]);
  engine.remove('e');
  engine.add(ev({ actions: [{ stop: 'bad', error: true }] }));
  assert.deepEqual((({ status, reason }) => [status, reason])(await engine.handleEvent('go')[0]!.done), ['error', 'bad']);
  engine.remove('e');
  engine.add(ev({ actions: [{ stop: 'fine', error: false }] }));
  assert.equal((await engine.handleEvent('go')[0]!.done).status, 'stopped');
  engine.remove('e');
  engine.add(ev({ actions: [{ variables: { x: '{{ 1 / 0 }}' }, continueOnError: true }, { service: 'a.three' }, { variables: { y: '{{ 1 / 0 }}' } }, { service: 'a.four' }] }));
  const t2 = await engine.handleEvent('go')[0]!.done;
  assert.equal(t2.status, 'error');
  assert.equal(t2.reason, 'action/2: division by zero');
  assert.deepEqual(steps(t2).map((x) => x.slice(0, 2).join(' ')), ['action/0 error', 'action/1 service', 'action/2 error']);
  assert.deepEqual(calls.map((c) => c.service), ['a.one', 'a.three']);
  engine.remove('e');
  engine.add(ev({ actions: [{ condition: { condition: 'template', valueTemplate: 'false' } }, { service: 'a.five' }] }));
  const t3 = await engine.handleEvent('go')[0]!.done;
  assert.deepEqual([t3.status, t3.reason], ['stopped', 'action/0: the template was false']);
  assert.deepEqual(steps(t3), [['action/0', 'condition', false]]);
  engine.remove('e');
  const boom = new Engine({ now: () => 0, state: () => undefined, call: async () => { throw 'plain'; }, newId: () => 'r' });
  boom.add(ev({ actions: [{ service: 'a.b' }] }));
  assert.equal((await boom.handleEvent('go')[0]!.done).reason, 'action/0: plain');
});

test('a step that fails inside a nested sequence carries on only if that step says so', async () => {
  const { engine } = rig();
  engine.add(ev({ actions: [{ if: [], then: [{ variables: { x: '{{ 1 / 0 }}' }, continueOnError: true }, { variables: { y: 1 } }] }, { variables: { z: 1 } }] }));
  const t = await engine.handleEvent('go')[0]!.done;
  assert.equal(t.status, 'finished');
  assert.deepEqual(steps(t).map((x) => x[0]), ['action/0', 'action/0/then/0', 'action/0/then/1', 'action/1']);
  assert.deepEqual(t.steps.map((x) => x.type), ['if', 'error', 'variables', 'variables']);
  engine.remove('e');
  engine.add(ev({ actions: [{ if: [], then: [{ variables: { x: '{{ 1 / 0 }}' } }] }, { variables: { z: 1 } }] }));
  const t2 = await engine.handleEvent('go')[0]!.done;
  assert.equal(t2.reason, 'action/0/then/0: division by zero');
});

test('repeat: count, templates, for each, while, until, the loop variable, and the limits', async () => {
  const { engine, calls } = rig();
  const loop = async (repeat: unknown, vars: Record<string, unknown> = {}) => {
    engine.remove('e');
    engine.add(ev({ variables: vars, actions: [{ repeat: repeat as never }] }));
    calls.length = 0;
    return engine.handleEvent('go')[0]!.done;
  };
  const body = [{ service: 'a.b', data: { i: '{{ repeat.index }}', f: '{{ repeat.first }}', l: '{{ repeat.last }}', it: '{{ repeat.item }}' } }];
  let t = await loop({ count: 3, sequence: body });
  assert.deepEqual(calls.map((c) => [c.data.i, c.data.f, c.data.l, c.data.it]), [[1, true, false, undefined], [2, false, false, undefined], [3, false, true, undefined]]);
  assert.deepEqual(steps(t)[0], ['action/0', 'repeat', 3]);
  t = await loop({ count: '{{ n }}', sequence: body }, { n: 2 });
  assert.equal(calls.length, 2);
  t = await loop({ count: 0, sequence: body });
  assert.equal(calls.length, 0);
  assert.equal(t.status, 'finished');
  t = await loop({ forEach: ['a', 'b'], sequence: body });
  assert.deepEqual(calls.map((c) => [c.data.i, c.data.l, c.data.it]), [[1, false, 'a'], [2, true, 'b']]);
  t = await loop({ forEach: '{{ xs }}', sequence: body }, { xs: [7, 8, 9] });
  assert.deepEqual(calls.map((c) => c.data.it), [7, 8, 9]);
  assert.deepEqual(steps(t)[0], ['action/0', 'repeat', 3]);
  t = await loop({ forEach: [], sequence: body });
  assert.equal(calls.length, 0);
  t = await loop({ forEach: 'nope', sequence: [] });
  assert.equal(t.reason, 'action/0: for each needs a list');
  t = await loop({ forEach: '{{ 5 }}', sequence: [] });
  assert.equal(t.reason, 'action/0: for each needs a list');
  t = await loop({ count: -1, sequence: [] });
  assert.equal(t.reason, 'action/0: a repeat count must be a whole number of 0 or more');
  t = await loop({ count: 1.5, sequence: [] });
  assert.equal(t.reason, 'action/0: a repeat count must be a whole number of 0 or more');
  t = await loop({ count: 'x', sequence: [] });
  assert.equal(t.reason, 'action/0: a repeat count must be a whole number of 0 or more');
  t = await loop({ count: 1000, sequence: [] });
  assert.equal(t.status, 'finished');
  t = await loop({ count: 1001, sequence: [] });
  assert.equal(t.reason, 'action/0: a repeat may run at most 1000 times');
  t = await loop({ forEach: Array.from({ length: 1001 }, (_, i) => i), sequence: [] });
  assert.equal(t.reason, 'action/0: a repeat may run at most 1000 times');
  t = await loop({ while: [{ condition: 'template', valueTemplate: 'repeat is none or repeat.index < 3' }], sequence: body });
  void t;
  t = await loop({ until: [{ condition: 'template', valueTemplate: 'repeat.index >= 2' }], sequence: body });
  assert.equal(calls.length, 2);
  t = await loop({ until: [{ condition: 'template', valueTemplate: 'true' }], sequence: body });
  assert.equal(calls.length, 1, 'until is checked after the body');
  t = await loop({ while: [{ condition: 'template', valueTemplate: 'false' }], sequence: body });
  assert.equal(calls.length, 0, 'while is checked before the body');
  t = await loop({ count: 5, while: [{ condition: 'template', valueTemplate: 'repeat is none or repeat.index < 3' }], sequence: body });
  t = await loop({ count: 5, until: [{ condition: 'template', valueTemplate: 'repeat.index == 2' }], sequence: body });
  assert.equal(calls.length, 2);
  t = await loop({ forEach: [1, 2, 3], until: [{ condition: 'template', valueTemplate: 'repeat.item == 2' }], sequence: body });
  assert.equal(calls.length, 2);
  t = await loop({ until: [{ condition: 'template', valueTemplate: 'false' }], sequence: [] });
  assert.equal(t.reason, 'action/0: a repeat ran more than 1000 times');
  t = await loop({ while: [{ condition: 'template', valueTemplate: 'true' }], sequence: [] });
  assert.equal(t.reason, 'action/0: a repeat ran more than 1000 times');
});

test('a run is limited to 10000 steps', async () => {
  const { engine } = rig();
  engine.add(ev({ actions: [{ repeat: { count: 1000, sequence: [{ repeat: { count: 1000, sequence: [{ variables: { a: 1 } }] } }] } }] }));
  const t = await engine.handleEvent('go')[0]!.done;
  assert.equal(t.status, 'error');
  assert.equal(t.reason, 'more than 10000 steps in one run');
  engine.remove('e');
  engine.add(ev({ actions: [{ repeat: { count: 1000, sequence: [{ variables: { a: 1 } }] } }, { repeat: { count: 1000, sequence: [{ variables: { a: 1 } }] } }] }));
  assert.equal((await engine.handleEvent('go')[0]!.done).status, 'finished');
});

// ------------------------------------------------------------ modes, queues, traces

test('a refused run leaves a trace that says why, and does not count as running', async () => {
  const { engine, clock } = rig();
  engine.add(ev({ mode: 'single', actions: [{ delay: 5 }] }));
  const first = engine.handleEvent('go')[0]!;
  clock.now += 7;
  const second = engine.handleEvent('go')[0]!;
  const t = await second.done;
  assert.deepEqual([t.status, t.reason, t.startedAt, t.finishedAt, t.steps.length], ['rejected', 'already running', clock.now, clock.now, 0]);
  assert.equal(engine.runningCount('e'), 1);
  assert.equal(engine.tracesOf('e').length, 2);
  engine.remove('e');
  await first.done;
});

test('parallel mode says how many runs it allows and the default is ten', async () => {
  const { engine } = rig();
  engine.add(ev({ mode: 'parallel', max: 2, actions: [{ waitTemplate: 'false' }] }));
  engine.handleEvent('go');
  engine.handleEvent('go');
  const t = await engine.handleEvent('go')[0]!.done;
  assert.deepEqual([t.status, t.reason], ['rejected', 'already 2 runs at once']);
  assert.equal(engine.runningCount('e'), 2);
  engine.remove('e');
  await flush();
  engine.add(ev({ mode: 'parallel', actions: [{ waitTemplate: 'false' }] }));
  const runs = Array.from({ length: 11 }, () => engine.handleEvent('go')[0]!);
  const last = await runs[10]!.done;
  assert.equal(last.reason, 'already 10 runs at once');
  assert.equal(engine.runningCount('e'), 10);
  engine.remove('e');
});

test('queued mode: the queue holds max minus one waiting, runs in order, and a queued run keeps its own trigger and skip', async () => {
  const { engine, clock, calls } = rig();
  engine.add(ev({ mode: 'queued', max: 3, conditions: [{ condition: 'template', valueTemplate: 'trigger.n != 2' }], actions: [{ delay: 1 }, { service: 'a.b', data: { n: '{{ trigger.n }}' } }] }));
  const r1 = engine.trigger('e', { n: 1 });
  const r2 = engine.trigger('e', { n: 2 }, true);
  const r3 = engine.trigger('e', { n: 3 });
  const r4 = engine.trigger('e', { n: 4 });
  const t4 = await r4.done;
  assert.deepEqual([t4.status, t4.reason], ['rejected', 'the queue is full']);
  assert.equal(engine.runningCount('e'), 1);
  for (let i = 0; i < 3; i++) {
    await flush();
    clock.now += 1000;
    engine.tick();
    await flush();
  }
  const ts = await Promise.all([r1.done, r2.done, r3.done]);
  assert.deepEqual(ts.map((t) => t.status), ['finished', 'finished', 'finished']);
  assert.deepEqual(calls.map((c) => c.data.n), [1, 2, 3]);
  assert.ok(ts[0]!.finishedAt! <= ts[1]!.startedAt + 3000);
  assert.equal(JSON.stringify(ts[1]!.trigger).includes('__skip'), false);
  engine.remove('e');
  engine.add(ev({ mode: 'queued', max: 1, actions: [{ delay: 5 }] }));
  engine.handleEvent('go');
  assert.equal((await engine.handleEvent('go')[0]!.done).reason, 'the queue is full');
  engine.remove('e');
});

test('queued runs honour conditions unless they were started by hand without them', async () => {
  const { engine, clock } = rig();
  engine.add(ev({ mode: 'queued', conditions: [{ condition: 'template', valueTemplate: 'trigger.ok' }], actions: [{ delay: 1 }] }));
  engine.trigger('e', { ok: true });
  const q = engine.trigger('e', { ok: false });
  await flush();
  clock.now += 1000;
  engine.tick();
  assert.equal((await q.done).status, 'condition-failed');
});

test('restart mode: the old run is stopped for good and records why', async () => {
  const { engine, clock, calls } = rig();
  engine.add(ev({ mode: 'restart', actions: [{ delay: 10 }, { service: 'a.b' }] }));
  const a = engine.handleEvent('go')[0]!;
  await flush();
  clock.now += 3;
  const b = engine.handleEvent('go')[0]!;
  const ta = await a.done;
  assert.deepEqual([ta.status, ta.reason], ['aborted', 'stopped by a newer run or by removal']);
  assert.equal(ta.finishedAt, clock.now);
  clock.now += 10_000;
  engine.tick();
  assert.equal((await b.done).status, 'finished');
  assert.equal(calls.length, 1);
  assert.equal(engine.runningCount('e'), 0);
});

test('a run that was stopped does not run its next action even when its service call was already in flight', async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const calls: string[] = [];
  const engine = new Engine({ now: () => 0, state: () => undefined, call: async (s) => (calls.push(s), s === 'slow.call' ? gate : null), newId: (() => { let n = 0; return () => `r${++n}`; })() });
  engine.add(ev({ actions: [{ service: 'slow.call', responseVariable: 'x' }, { service: 'never.call' }] }));
  const run = engine.handleEvent('go')[0]!;
  await flush();
  engine.remove('e');
  release();
  const t = await run.done;
  assert.equal(t.status, 'aborted');
  assert.deepEqual(calls, ['slow.call']);
  assert.deepEqual(t.steps, []);
});

test('only the last five traces are kept, newest last, and the step counter starts again each run', async () => {
  const { engine } = rig();
  engine.add(ev({ actions: [{ repeat: { count: 900, sequence: [{ variables: { a: 1 } }] } }] }));
  const ids: string[] = [];
  for (let i = 0; i < 7; i++) {
    const r = engine.handleEvent('go')[0]!;
    ids.push(r.runId);
    assert.equal((await r.done).status, 'finished');
  }
  assert.deepEqual(engine.tracesOf('e').map((t) => t.runId), ids.slice(2));
});

test('automation variables are rendered once from the trigger, and the trigger wins over a variable of the same name', async () => {
  const { engine, calls } = rig();
  engine.add(ev({ variables: { who: '{{ trigger.event.data.name }}', trigger: 'mine', n: 1 }, actions: [{ service: 'a.b', data: { who: '{{ who }}', t: '{{ trigger.platform }}', n: '{{ n }}' } }] }));
  await engine.handleEvent('go', { name: 'ana' })[0]!.done;
  assert.deepEqual(calls[0]!.data, { who: 'ana', t: 'event', n: 1 });
});

test('a service call sees data rendered from variables set by earlier steps, and parallel branches do not share variable writes', async () => {
  const { engine, calls } = rig();
  engine.add(ev({ actions: [{ variables: { n: 1 } }, { parallel: [[{ variables: { n: 2 } }, { service: 'a.b', data: { n: '{{ n }}' } }], [{ service: 'c.d', data: { n: '{{ n }}' } }]] }, { service: 'e.f', data: { n: '{{ n }}' } }] }));
  await engine.handleEvent('go')[0]!.done;
  const byService = Object.fromEntries(calls.map((c) => [c.service, c.data.n]));
  assert.deepEqual(byService, { 'a.b': 2, 'c.d': 1, 'e.f': 1 });
});

test('disabling an automation stops new runs from every input, enabling brings them back', async () => {
  const { engine, clock } = rig();
  engine.add(ev({ triggers: [{ platform: 'event', eventType: 'go' }, { platform: 'webhook', webhookId: 'w' }, { platform: 'state', entity: 'x.y' }, { platform: 'time_pattern', everySeconds: 1 }, { platform: 'template', valueTemplate: 'now() > 0' }] }));
  engine.setEnabled('e', false);
  assert.equal(engine.handleEvent('go').length + engine.handleWebhook('w').length + engine.handleState('x.y', 'a', 'b').length, 0);
  engine.tick();
  clock.now += 2000;
  assert.equal(engine.tick().length, 0);
  engine.setEnabled('e', true);
  assert.equal(engine.handleEvent('go').length, 1);
  assert.equal(engine.handleWebhook('w').length, 1);
});

test('removing an automation stops its runs and forgets it', async () => {
  const { engine } = rig();
  engine.add(ev({ actions: [{ waitTemplate: 'false' }] }));
  const r = engine.handleEvent('go')[0]!;
  await flush();
  engine.remove('e');
  assert.equal((await r.done).status, 'aborted');
  assert.equal(engine.handleEvent('go').length, 0);
  assert.equal(engine.nextDue(), undefined);
  engine.remove('never-added');
});

test('next due is the earliest of holds and wait deadlines', async () => {
  const { engine, clock } = rig();
  engine.add(ev({ id: 'h', triggers: [{ platform: 'state', entity: 'x.h', forSeconds: 100 }] }));
  engine.add(ev({ id: 'w', actions: [{ waitTemplate: 'false', timeoutSeconds: 50 }] }));
  engine.add(ev({ id: 'n', actions: [{ waitTemplate: 'false' }] }));
  engine.handleState('x.h', 'a', 'b');
  engine.handleEvent('go');
  await flush();
  assert.equal(engine.nextDue(), clock.now + 50_000);
  clock.now += 60_000;
  engine.tick();
  await flush();
  assert.equal(engine.nextDue(), clock.now - 60_000 + 100_000);
});

test('tick runs due holds in order and leaves the rest', async () => {
  const { engine, clock } = rig();
  engine.add(ev({ id: 'h1', triggers: [{ platform: 'state', entity: 'x.a', forSeconds: 10 }] }));
  engine.add(ev({ id: 'h2', triggers: [{ platform: 'state', entity: 'x.b', forSeconds: 20 }] }));
  engine.add(ev({ id: 'h3', triggers: [{ platform: 'state', entity: 'x.c', forSeconds: 30 }] }));
  for (const e of ['x.a', 'x.b', 'x.c']) engine.handleState(e, 'p', 'q');
  clock.now += 20_000;
  const runs = engine.tick();
  assert.equal(runs.length, 2);
  assert.deepEqual((await Promise.all(runs.map((r) => r.done))).map((t) => t.automationId), ['h1', 'h2']);
  assert.equal(engine.nextDue(), clock.now + 10_000);
});

test('the trace remembers the trigger that started the run and when', async () => {
  const { engine, clock } = rig();
  engine.add(ev());
  const r = engine.handleEvent('go', { a: 1 })[0]!;
  const t = await r.done;
  assert.equal(t.runId, r.runId);
  assert.equal(t.automationId, 'e');
  assert.equal(t.startedAt, clock.now);
  assert.equal(t.finishedAt, clock.now);
  assert.equal(t.status, 'finished');
  assert.equal(t.reason, undefined);
  assert.equal('reason' in t, false);
});

// ------------------------------------------------------------ the second pass over what the first left open

test('expressions: the edges of numbers, strings and comparisons', () => {
  const cases: [string, unknown][] = [
    ['.25 * 4', 1], ['0.25 * 4', 1], ['10 + .5', 10.5], ['1e2', 100], ['12e-1', 1.2],
    ['"b" < "a"', false], ['"a" < "a"', false], ['"a" > "b"', false], ['"a" > "a"', false], ['"a" <= "b"', true], ['"a" <= "a"', true], ['"b" <= "a"', false], ['"a" >= "a"', true], ['"a" >= "b"', false], ['"b" >= "a"', true],
    ['1 < 1', false], ['1 > 1', false], ['1 >= 1', true], ['2 <= 2', true], ['3 <= 2', false], ['1 > 2', false], ['2 < 1', false], ['2 >= 3', false], ['1 <= 2', true], ['2 > 1', true], ['"2" > 1', true],
    ['not missing', true], ['missing and 1', undefined], ['missing or 3', 3],
    ['l[10]', 11], ['l[11]', 12], ['l[12]', undefined], ['s[10]', 'k'], ['s.length', 11],
  ];
  const vars = { l: Array.from({ length: 12 }, (_, i) => i + 1), s: 'abcdefghijk' };
  for (const [src, want] of cases) assert.deepEqual(evaluate(src, vars), want, src);
  for (const src of ['1 "+" 2', '1 "==" 1', '2 "*" 3', '1 "and" 1', '1 not', '1 not 2', '"  " + 1', '"" * 2', '1 - "x"', '1 * "x"', '1 // "x"', '1 % "x"', '1 + "  "']) assert.throws(() => evaluate(src), TemplateError, src);
  assert.throws(() => evaluate('1 - "x"'), /-: "x" is not a number$/);
  assert.throws(() => evaluate('1 * "x"'), /\*: "x" is not a number$/);
  assert.throws(() => evaluate('1 // "x"'), /\/\/: "x" is not a number$/);
  assert.throws(() => evaluate('1 % "x"'), /%: "x" is not a number$/);
  assert.throws(() => evaluate('1 not 2'), /unexpected "not"$/);
  assert.throws(() => evaluate('1 not'), TemplateError);
});

test('names that reach the prototype stay out even when the data itself owns such a key', () => {
  const vars = JSON.parse('{"o": {"constructor": "x", "prototype": "y", "__proto__": "z", "ok": 1}, "constructor": 5, "prototype": 6}');
  for (const src of ['o.constructor', 'o.prototype', 'o.__proto__', 'o["constructor"]', 'constructor', 'prototype', '__proto__']) assert.equal(evaluate(src, vars), undefined, src);
  assert.equal(evaluate('o.ok', vars), 1);
  assert.equal(evaluate('"constructor" in o', vars), true, 'asking whether a key is there is not reading it');
});

test('render stops exactly at the cap and renderData counts depth through objects as well', () => {
  const half = 'x'.repeat(32_768);
  assert.equal((render('{{ a }}{{ b }}', { a: half, b: half }) as string).length, 65_536);
  assert.throws(() => render('{{ a }}{{ b }}{{ c }}', { a: half, b: half, c: 'y' }), /result is too long/);
  let deep: unknown = 'x';
  for (let i = 0; i < 21; i++) deep = { k: deep };
  assert.throws(() => renderData(deep, {}, {}), /nested too deeply/);
  let ok: unknown = 'x';
  for (let i = 0; i < 20; i++) ok = { k: ok };
  assert.doesNotThrow(() => renderData(ok, {}, {}));
});

test('a time of day counts its minutes, and a duration must be written whole', () => {
  const { engine, clock } = rig(Date.UTC(2026, 0, 5, 7, 4, 0));
  engine.add(ev({ triggers: [{ platform: 'time', at: '07:05' }] }));
  assert.equal(engine.tick().length, 0, '07:04 is before 07:05');
  clock.now += 60_000;
  assert.equal(engine.tick().length, 1);
  for (const d of ['1:02:03x', 'x1:02:03', '1:02', '1:2:03']) assert.throws(() => engine.add(ev({ id: 'bd', actions: [{ delay: d }] })), /is not a duration/, d);
  assert.throws(() => engine.add(ev({ id: 'bt', triggers: [{ platform: 'time', at: '7:5' }] })), /not a time of day/);
});

test('template functions read the engine clock and states', async () => {
  const { engine, calls, states, clock } = rig();
  states.set('x.s', '4');
  engine.add(ev({ actions: [{ service: 'a.b', data: { t: '{{ now() }}', s: '{{ states("x.s") }}' } }] }));
  await engine.handleEvent('go')[0]!.done;
  assert.deepEqual(calls[0]!.data, { t: clock.now, s: '4' });
});

test('removing, switching and re-adding touch only what belongs to that automation', async () => {
  const { engine, clock } = rig();
  const hold = (id: string, entity: string) => ev({ id, triggers: [{ platform: 'state', entity, to: 'on', forSeconds: 10 }] });
  engine.add(hold('a', 'x.a'));
  engine.add(hold('b', 'x.b'));
  engine.handleState('x.a', 'off', 'on');
  engine.handleState('x.b', 'off', 'on');
  engine.remove('a');
  assert.equal(engine.nextDue(), clock.now + 10_000, 'b keeps its hold');
  engine.setEnabled('b', true);
  assert.equal(engine.nextDue(), clock.now + 10_000, 'switching on does not drop a hold');
  engine.setEnabled('a' === 'a' ? 'b' : 'b', false);
  assert.equal(engine.nextDue(), undefined);
  engine.setEnabled('b', true);
  engine.handleState('x.b', 'off', 'on');
  engine.add(hold('b', 'x.b'));
  assert.equal(engine.nextDue(), undefined, 'a new definition does not inherit a hold made for the old one');
  clock.now += 20_000;
  assert.equal(engine.tick().length, 0);
});

test('with two state triggers on one automation, a change that cancels one hold leaves the other', async () => {
  const { engine, clock } = rig();
  engine.add(ev({ triggers: [{ platform: 'state', entity: 'x.a', to: 'on', forSeconds: 10 }, { platform: 'state', entity: 'x.b', to: 'on', forSeconds: 10 }], mode: 'parallel' }));
  engine.handleState('x.a', 'off', 'on');
  engine.handleState('x.b', 'off', 'on');
  engine.handleState('x.a', 'on', 'off');
  clock.now += 10_000;
  const runs = engine.tick();
  assert.equal(runs.length, 1);
  assert.equal((await runs[0]!.done).trigger.entity_id, 'x.b');
});

test('a plain state trigger starts one run, not one more for being a number', () => {
  const { engine } = rig();
  engine.add(ev({ mode: 'parallel', triggers: [{ platform: 'state', entity: 'x.t' }] }));
  assert.equal(engine.handleState('x.t', '1', '5').length, 1);
  engine.add(ev({ id: 'n', mode: 'parallel', triggers: [{ platform: 'numeric_state', entity: 'x.n', above: -5, below: 5 }] }));
  assert.equal(engine.handleState('x.n', '9', ' ').length, 0, 'blank is not zero');
  assert.equal(engine.handleState('x.n', '9', '').length, 0);
  assert.equal(engine.handleState('x.n', '9', '0').length, 1);
});

test('triggers of different automations do not share their memory of "once a day", "a slot" or "turned true"', async () => {
  const { engine, states, clock } = rig(Date.UTC(2026, 0, 5, 8, 0, 0));
  engine.add(ev({ id: 't1', triggers: [{ platform: 'time', at: '08:00' }] }));
  engine.add(ev({ id: 't2', triggers: [{ platform: 'time', at: '08:00' }] }));
  assert.equal(engine.tick().length, 2);
  engine.add(ev({ id: 'p1', triggers: [{ platform: 'time_pattern', everySeconds: 10 }] }));
  engine.add(ev({ id: 'p2', triggers: [{ platform: 'time_pattern', everySeconds: 10 }] }));
  engine.tick();
  clock.now += 10_000;
  const runs = engine.tick();
  assert.deepEqual(runs.map((r) => r.runId).length, 2);
  assert.equal((await runs[0]!.done).trigger.now, clock.now, 'a pattern run says when it fired');
  engine.add(ev({ id: 'q1', triggers: [{ platform: 'template', valueTemplate: 'states("x.q") == "on"' }] }));
  engine.add(ev({ id: 'q2', triggers: [{ platform: 'template', valueTemplate: 'states("x.q") == "on"' }] }));
  engine.tick();
  states.set('x.q', 'on');
  assert.equal(engine.handleState('x.q', 'off', 'on').length, 2);
});

test('a template trigger that throws does not count as true', () => {
  const { engine, states } = rig();
  states.set('x.z', '1');
  engine.add(ev({ triggers: [{ platform: 'template', valueTemplate: '10 / (states("x.z") | float) > 100' }] }));
  engine.tick();
  states.set('x.z', '0');
  assert.equal(engine.handleState('x.z', '1', '0').length, 0);
  states.set('x.z', '0.05');
  assert.equal(engine.handleState('x.z', '0', '0.05').length, 1);
});

test('the default mode is single and a trace says running while it runs', async () => {
  const { engine, clock } = rig();
  engine.add(ev({ actions: [{ delay: 5 }] }));
  const first = engine.handleEvent('go')[0]!;
  assert.equal(engine.tracesOf('e')[0]!.status, 'running');
  assert.equal(engine.tracesOf('e')[0]!.finishedAt, undefined);
  assert.equal((await engine.handleEvent('go')[0]!.done).reason, 'already running');
  clock.now += 5000;
  engine.tick();
  assert.equal((await first.done).status, 'finished');
});

test('removing one automation leaves the waits of another alone, and every branch of a parallel wait ends with its run', async () => {
  const { engine, clock } = rig();
  engine.add(ev({ id: 'x', triggers: [{ platform: 'event', eventType: 'ex' }], actions: [{ waitTemplate: 'false', timeoutSeconds: 100 }] }));
  engine.add(ev({ id: 'y', triggers: [{ platform: 'event', eventType: 'ey' }], actions: [{ parallel: [[{ delay: 100 }], [{ delay: 100 }], [{ waitTemplate: 'false' }]] }] }));
  const rx = engine.handleEvent('ex')[0]!;
  const ry = engine.handleEvent('ey')[0]!;
  await flush();
  assert.equal(engine.nextDue(), clock.now + 100_000);
  engine.remove('y');
  const ty = await ry.done;
  assert.equal(ty.status, 'aborted');
  assert.equal(engine.runningCount('x'), 1, 'x still waits');
  assert.equal(engine.runningCount('y'), 0);
  assert.equal(engine.nextDue(), clock.now + 100_000, 'and x keeps its deadline');
  engine.remove('x');
  assert.equal((await rx.done).status, 'aborted');
});

test('a run that is restarted from inside its own event does not go on to its next action', async () => {
  const calls: string[] = [];
  let once = true;
  const engine: Engine = new Engine({ now: () => 0, state: () => undefined, call: async (s) => (calls.push(s), null), fire: (t, d) => { if (once) { once = false; engine.handleEvent(t, d); } }, newId: (() => { let n = 0; return () => `r${++n}`; })() });
  engine.add(ev({ mode: 'restart', actions: [{ event: 'go' }, { service: 'a.after' }] }));
  const first = engine.handleEvent('go')[0]!;
  const t = await first.done;
  assert.equal(t.status, 'aborted');
  await flush();
  assert.deepEqual(calls, ['a.after'], 'only the newer run got there');
});

test('exactly 10000 steps are allowed in one run, the 10001st is not', async () => {
  const { engine } = rig();
  const rep = (n: number) => ({ repeat: { count: n, sequence: [{ variables: { a: 1 } }] } });
  engine.add(ev({ actions: [...Array.from({ length: 9 }, () => rep(1000)), rep(990)] }));
  assert.equal((await engine.handleEvent('go')[0]!.done).status, 'finished');
  engine.remove('e');
  engine.add(ev({ actions: [...Array.from({ length: 9 }, () => rep(1000)), rep(991)] }));
  const t = await engine.handleEvent('go')[0]!.done;
  assert.deepEqual([t.status, t.reason], ['error', 'more than 10000 steps in one run']);
});

test('a condition that cannot be evaluated ends the run in error with the reason', async () => {
  const { engine, calls } = rig();
  engine.add(ev({ conditions: [{ condition: 'template', valueTemplate: '1 / 0' }] }));
  const t = await engine.handleEvent('go')[0]!.done;
  assert.deepEqual([t.status, t.reason, calls.length], ['error', 'division by zero', 0]);
  engine.remove('e');
  engine.add(ev({ conditions: [{ condition: 'template', valueTemplate: '1 +' }] }));
  assert.throws(() => engine.add(ev({ id: 'tt', triggers: [{ platform: 'template', valueTemplate: '(' }] })), /expected|ends too soon/);
});

test('conditions: a blank state is not zero, and a list of trigger ids is exact, not a substring', async () => {
  const { engine, states } = rig();
  states.set('x.blank', '');
  states.set('x.space', '  ');
  const verdict = async (c: NonNullable<Automation['conditions']>) => {
    engine.remove('c');
    await flush();
    engine.add(ev({ id: 'c', conditions: c }));
    const t = await engine.handleEvent('go').at(-1)!.done;
    return t.status === 'finished' ? 'passed' : (t.reason ?? t.status);
  };
  assert.equal(await verdict([{ condition: 'numeric_state', entity: 'x.blank', below: 1 }]), 'condition/0: x.blank is not a number');
  assert.equal(await verdict([{ condition: 'numeric_state', entity: 'x.space', below: 1 }]), 'condition/0: x.space is not a number');
  assert.equal(await verdict([{ condition: 'trigger', id: '10' }]), 'condition/0: the trigger was 0');
  assert.equal(await verdict([{ condition: 'trigger', id: '01' }]), 'condition/0: the trigger was 0');
  assert.equal(await verdict([{ condition: 'trigger', id: '0' }]), 'passed');
  assert.equal(await verdict([{ condition: 'and', conditions: [] }]), 'passed');
  assert.equal(await verdict([{ condition: 'and', conditions: [{ condition: 'template', valueTemplate: '1' }] }]), 'passed');
  assert.equal(await verdict([{ condition: 'or', conditions: [] }]), 'condition/0: none of the alternatives held ()');
});

test('a response variable called undefined is not made by a call without one', async () => {
  const { engine, calls } = rig();
  engine.add(ev({ actions: [{ service: 'a.b' }, { service: 'c.d', data: { v: '{{ undefined }}' } }] }));
  await engine.handleEvent('go')[0]!.done;
  assert.equal(calls[1]!.data.v, undefined);
});

test('delays written as numbers in text accept several digits and decimals', async () => {
  const { engine, clock } = rig();
  const due = async (d: string) => {
    engine.remove('e');
    await flush();
    engine.add(ev({ actions: [{ delay: d }] }));
    engine.handleEvent('go');
    await flush();
    return engine.nextDue()! - clock.now;
  };
  assert.equal(await due('{{ "12" }}'), 12_000);
  assert.equal(await due('{{ "2.55" }}'), 2550);
  assert.equal(await due('{{ "120.5" }}'), 120_500);
});

test('an if without else, and a choose without a default, simply finish when nothing applies', async () => {
  const { engine } = rig();
  engine.add(ev({ actions: [{ if: [{ condition: 'template', valueTemplate: 'false' }], then: [{ stop: 'no' }] }, { choose: [{ conditions: [{ condition: 'template', valueTemplate: 'false' }], sequence: [{ stop: 'no' }] }] }] }));
  const t = await engine.handleEvent('go')[0]!.done;
  assert.equal(t.status, 'finished');
  assert.deepEqual(steps(t), [['action/0', 'if', false], ['action/1', 'choose', 'default']]);
});

test('repeat limits: an oversize count is an error, a loop of exactly 1000 is fine, and last is only true when the end is known', async () => {
  const { engine, calls } = rig();
  engine.add(ev({ actions: [{ repeat: { count: 1001, sequence: [] } }] }));
  const t = await engine.handleEvent('go')[0]!.done;
  assert.deepEqual([t.status, t.reason], ['error', 'action/0: a repeat may run at most 1000 times']);
  engine.remove('e');
  await flush();
  engine.add(ev({ actions: [{ repeat: { until: [{ condition: 'template', valueTemplate: 'repeat.index == 1000' }], sequence: [{ variables: { a: 1 } }] } }] }));
  assert.equal((await engine.handleEvent('go')[0]!.done).status, 'finished');
  engine.remove('e');
  await flush();
  engine.add(ev({ actions: [{ repeat: { while: [{ condition: 'template', valueTemplate: '(repeat.index | default(0)) < 3' }], sequence: [{ service: 'a.b', data: { l: '{{ repeat.last }}' } }] } }] }));
  await engine.handleEvent('go')[0]!.done;
  assert.deepEqual(calls.map((c) => c.data.l), [false, false, false]);
});

test('a time condition and tick work when the environment gives no zone', async () => {
  const bare = new Engine({ now: () => Date.UTC(2026, 0, 5, 9, 30, 0), state: () => undefined, call: async () => null, newId: () => 'r' });
  bare.add(ev({ conditions: [{ condition: 'time', after: '09:00', before: '10:00' }], triggers: [{ platform: 'event', eventType: 'go' }, { platform: 'time', at: '09:00' }] }));
  assert.equal((await bare.handleEvent('go')[0]!.done).status, 'finished');
  assert.equal(bare.tick().length, 1);
});
