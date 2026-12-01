/**
 * The supervisor's model calls go through llm-provider (deadline, retries) and its tool loop through agent-loop
 * (bounded steps, tool calls and repeats): a server error is retried, a box that is off is reported, a model that
 * loops is stopped, and the ceiling is checked before every call.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { wake, type Fetch } from '../src/agents/driver.ts';
import { ledgerOf, logEntries } from '../src/agents/ledger.ts';
import { call, type Context } from '../src/agents/tools.ts';
import { init } from '../src/workspace.ts';

const fixture = (n: string) => new URL(`fixtures/${n}`, import.meta.url).pathname;
const env = { project: 'p', token: () => 'tok' };

function reader(): Context {
  const ws = mkdtempSync(join(tmpdir(), 'zthr-driver-'));
  init(ws, [fixture('rough.md')]);
  return { workspace: ws, ledger: ledgerOf(ws), session: { role: 'reader', family: 'deepseek', agent: 'reader-deepseek-flash' } };
}

const reply = (message: object, usage = { prompt_tokens: 1000, completion_tokens: 100 }) => ({ ok: true, status: 200, text: async () => '', json: async () => ({ id: 'r', choices: [{ message, finish_reason: 'stop' }], usage }) });
const failing = (status: number, text: string) => ({ ok: false, status, text: async () => text, json: async () => ({}) });

test('a server error is retried before the wake gives up on the model', async () => {
  let calls = 0;
  const f: Fetch = async () => (++calls === 1 ? failing(503, '{"error":{"message":"busy"}}') : reply({ role: 'assistant', content: 'nothing more' }));
  const r = await wake(reader(), 'deepseek-flash', f, env);
  assert.equal(r.stopped, 'done');
  assert.equal(calls, 2);
});

test('a box that is off is reported as unreachable; a request the model refuses says what it answered', async () => {
  const off = await wake(reader(), 'ollama-llama', async () => { throw new Error('connect ECONNREFUSED'); }, env);
  assert.equal(off.turns, 0);
  assert.match(off.stopped, /^unreachable: .*ECONNREFUSED/);
  const bad = await wake(reader(), 'deepseek-flash', async () => failing(400, '{"error":{"message":"no such model"}}'), env);
  assert.match(bad.stopped, /^model answered 400: .*no such model/);
});

test('a model that calls the same tool with the same arguments over and over is stopped, not run to the turn limit', async () => {
  let calls = 0;
  const f: Fetch = async () => (calls++, reply({ role: 'assistant', content: null, tool_calls: [{ id: `t${calls}`, type: 'function', function: { name: 'status', arguments: '{}' } }] }));
  const r = await wake(reader(), 'deepseek-flash', f, env);
  assert.match(r.stopped, /^loop: status was called with the same arguments/);
  assert.ok(calls < 10, `stopped after ${calls} calls`);
});

test('the ceiling is checked before every model call, not only before the wake', async () => {
  const c = reader();
  let calls = 0;
  const f: Fetch = async () => {
    calls++;
    if (calls === 1) writeFileSync(join(c.ledger.dir, 'budget.json'), JSON.stringify({ dailyUSD: 0.000001 }));
    return reply({ role: 'assistant', content: null, tool_calls: [{ id: `t${calls}`, type: 'function', function: { name: 'status', arguments: JSON.stringify({ n: calls }) } }] });
  };
  const r = await wake(c, 'deepseek-flash', f, env);
  assert.deepEqual([r.stopped, r.turns, calls], ['budget reached', 1, 1]);
  assert.ok(r.usd > 0);
});

test('arguments that are not JSON go back to the model to fix; tool results reach it cut to size, and every call is in the ledger', async () => {
  const c = reader();
  const seen: string[] = [];
  let calls = 0;
  const f: Fetch = async (_u, init) => {
    calls++;
    const body = JSON.parse(init.body) as { messages: { role: string; content: string | null }[] };
    const last = body.messages.at(-1)!;
    if (last.role === 'tool') seen.push(last.content ?? '');
    if (calls === 1) return reply({ role: 'assistant', content: null, tool_calls: [{ id: 'a', type: 'function', function: { name: 'status', arguments: '{not json' } }] });
    if (calls === 2) return reply({ role: 'assistant', content: null, tool_calls: [{ id: 'b', type: 'function', function: { name: 'reading_context', arguments: '{}' } }] });
    return reply({ role: 'assistant', content: 'read it' });
  };
  const r = await wake(c, 'deepseek-flash', f, env);
  assert.equal(r.stopped, 'done');
  assert.match(seen[0]!, /could not be read/);
  assert.ok(seen[1]!.length <= 8000 + 200, 'a tool result is cut to the cap');
  assert.deepEqual(logEntries(c.ledger).map((e) => e.tool), ['agenda', 'reading_context']);
});

test('a tool result longer than 8000 characters reaches the model cut to 8000, with a notice', async () => {
  const c = reader();
  for (let i = 0; i < 60; i++) call(c, 'status', {});
  const full = JSON.stringify((call(c, 'log', { last: 60 }) as { value: unknown }).value);
  assert.ok(full.length > 9000, `the log is long enough to be cut: ${full.length}`);
  const seen: string[] = [];
  let calls = 0;
  const f: Fetch = async (_u, init) => {
    calls++;
    const last = (JSON.parse(init.body) as { messages: { role: string; content: string | null }[] }).messages.at(-1)!;
    if (last.role === 'tool') seen.push(last.content ?? '');
    return calls === 1 ? reply({ role: 'assistant', content: null, tool_calls: [{ id: 'a', type: 'function', function: { name: 'log', arguments: '{"last":60}' } }] }) : reply({ role: 'assistant', content: 'seen' });
  };
  assert.equal((await wake(c, 'deepseek-flash', f, env)).stopped, 'done');
  assert.equal(seen.length, 1);
  assert.ok(seen[0]!.startsWith('{"entries":[{'), 'the start of the result');
  const cut = seen[0]!.indexOf('\n[output cut:');
  assert.equal(cut, 8000, 'the first 8000 characters, then the notice');
});
