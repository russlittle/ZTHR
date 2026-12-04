import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Meter } from '../costmeter/index.ts';
import { BreakerOpen, TimedOut } from '../resilience/index.ts';
import {
  LlmClient, TwinProvider, ProviderError, InvalidRequest, StructuredOutputError, openAiAdapter, anthropicAdapter,
  toOpenAiBody, fromOpenAiResponse, toAnthropicBody, fromAnthropicResponse, parseSse, checkRequest, costOf, meterRates, httpError,
  redact, safeJson, extractJson, firstJsonObject, estimateTokens, STRUCTURED_TOOL, type LlmRequest, type HttpRequest, type HttpResponse, type StreamEvent, type Transport,
} from './index.ts';

const user = (text: string) => ({ role: 'user' as const, content: [{ type: 'text' as const, text }] });
const req = (o: Partial<LlmRequest> = {}): LlmRequest => ({ model: 'm', messages: [user('hi')], ...o });
const MODELS = [{ provider: 'a', id: 'big', inputPerMTok: 3, outputPerMTok: 15, cacheReadMultiple: 0.1 }, { provider: 'b', id: 'small', inputPerMTok: 1, outputPerMTok: 2 }];
const code = async (f: () => unknown): Promise<string | undefined> => { try { await f(); return undefined; } catch (e) { return e instanceof ProviderError ? e.kind : e instanceof Error ? `other:${e.constructor.name}` : 'other'; } };
const ok = (body: unknown, headers: Record<string, string> = {}): HttpResponse => ({ status: 200, headers, body: typeof body === 'string' ? body : JSON.stringify(body) });
async function* chunks(s: string, n: number): AsyncGenerator<Uint8Array> { const b = new TextEncoder().encode(s); for (let i = 0; i < b.length; i += n) yield b.subarray(i, i + n); }
async function all<T>(g: AsyncIterable<T>): Promise<T[]> { const o: T[] = []; for await (const x of g) o.push(x); return o; }

function clientFor(providers: TwinProvider[], o: Record<string, unknown> = {}) {
  let t = Date.parse('2024-05-01T00:00:00Z');
  const sleeps: number[] = [];
  const c = new LlmClient({
    providers, models: MODELS, now: () => new Date(t), sleep: async (ms) => { sleeps.push(ms); t += ms; }, random: () => 0.5,
    routes: { m: [{ provider: providers[0]!.name, model: 'big' }, ...providers.slice(1).map((p) => ({ provider: p.name, model: 'small' }))] },
    ...o,
  });
  return { c, sleeps, advance: (ms: number) => { t += ms; } };
}

test('OpenAI request body: system, tools, tool calls and results, structured output, stream options', () => {
  const body = toOpenAiBody({
    model: 'x', system: 'be brief', maxTokens: 100, temperature: 0.2, stop: ['END'], toolChoice: { name: 'get_weather' },
    tools: [{ name: 'get_weather', description: 'weather', parameters: { type: 'object', properties: { city: { type: 'string' } } } }],
    responseSchema: { name: 'out', schema: { type: 'object' } },
    messages: [user('weather in Paris?'), { role: 'assistant', content: [{ type: 'tool_call', id: 'c1', name: 'get_weather', arguments: { city: 'Paris' } }] }, { role: 'user', content: [{ type: 'tool_result', id: 'c1', content: '21C' }, { type: 'text', text: 'thanks' }] }],
  }, 'gpt-x', {}, true);
  assert.deepEqual(body.messages, [
    { role: 'system', content: 'be brief' }, { role: 'user', content: 'weather in Paris?' },
    { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'get_weather', arguments: '{"city":"Paris"}' } }] },
    { role: 'tool', tool_call_id: 'c1', content: '21C' }, { role: 'user', content: 'thanks' },
  ]);
  assert.deepEqual(body.tool_choice, { type: 'function', function: { name: 'get_weather' } });
  assert.deepEqual(body.response_format, { type: 'json_schema', json_schema: { name: 'out', schema: { type: 'object' }, strict: false } });
  assert.deepEqual(body.stream_options, { include_usage: true });
  assert.equal(body.max_tokens, 100);
  assert.deepEqual(body.stop, ['END']);
});

test('OpenAI response: text, usage with cached tokens, finish reasons, tool calls', () => {
  const r = fromOpenAiResponse({ id: 'chatcmpl-1', model: 'gpt-x', choices: [{ index: 0, message: { role: 'assistant', content: 'Hello!' }, finish_reason: 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 40 } } }, 'openai', 'gpt-x', [{ id: 'gpt-x', inputPerMTok: 10, outputPerMTok: 30, cacheReadMultiple: 0.5 }]);
  assert.equal(r.text, 'Hello!');
  assert.deepEqual(r.usage, { inputTokens: 60, outputTokens: 20, cacheReadTokens: 40 });
  assert.equal(r.costUsd, (60 * 10 + 40 * 5 + 20 * 30) / 1e6);
  assert.equal(r.finish, 'stop');
  const t = fromOpenAiResponse({ id: 'x', choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'f', arguments: '{"a":1}' } }, { id: 'c2', type: 'function', function: { name: 'g', arguments: '{oops' } }, { id: 'c3', type: 'function', function: { name: 'h', arguments: '[1]' } }] }, finish_reason: 'tool_calls' }] }, 'openai', 'm');
  assert.equal(t.finish, 'tool_calls');
  assert.deepEqual(t.toolCalls[0], { id: 'c1', name: 'f', arguments: { a: 1 } });
  assert.deepEqual(t.toolCalls[1], { id: 'c2', name: 'g', arguments: {}, invalid: 'the arguments are not valid JSON' });
  assert.equal(t.toolCalls[2]!.invalid, 'the arguments are JSON but not an object');
  assert.equal(fromOpenAiResponse({ choices: [{ message: { content: 'x' }, finish_reason: 'length' }] }, 'o', 'm').finish, 'length');
  assert.equal(fromOpenAiResponse({ choices: [{ message: { content: '' }, finish_reason: 'content_filter' }] }, 'o', 'm').finish, 'content_filter');
  assert.throws(() => fromOpenAiResponse({ choices: [] }, 'o', 'm'), (e) => e instanceof ProviderError && e.kind === 'invalid_response');
  assert.throws(() => fromOpenAiResponse({ choices: [{ message: { content: 5 } }] }, 'o', 'm'), ProviderError);
});

test('tool arguments cannot poison objects through __proto__', () => {
  const r = fromOpenAiResponse({ choices: [{ message: { tool_calls: [{ id: 'c', function: { name: 'f', arguments: '{"__proto__":{"admin":true},"x":1}' } }] }, finish_reason: 'tool_calls' }] }, 'o', 'm');
  const a = r.toolCalls[0]!.arguments;
  assert.deepEqual(Object.keys(a), ['x']);
  assert.equal(({} as Record<string, unknown>).admin, undefined);
  assert.equal((Object.assign({}, a) as Record<string, unknown>).admin, undefined);
  assert.deepEqual(safeJson('{"a":{"__proto__":1,"b":2}}'), { a: { b: 2 } });
});

test('OpenAI adapter: request on the wire, key only in headers, errors mapped and scrubbed', async () => {
  const seen: HttpRequest[] = [];
  const transport: Transport = async (r) => { seen.push(r); return ok({ id: 'r1', model: 'gpt-x', choices: [{ message: { role: 'assistant', content: 'pong' }, finish_reason: 'stop' }], usage: { prompt_tokens: 3, completion_tokens: 1 } }); };
  const p = openAiAdapter({ apiKey: 'sk-secretsecret123', transport, baseUrl: 'https://example.test/v1/' });
  const r = await p.complete(req(), 'gpt-x', {});
  assert.equal(r.text, 'pong');
  assert.equal(seen[0]!.url, 'https://example.test/v1/chat/completions');
  assert.equal(seen[0]!.headers.authorization, 'Bearer sk-secretsecret123');
  assert.ok(!seen[0]!.body.includes('secretsecret'));
  const fail = (status: number, body: string, headers: Record<string, string> = {}) => openAiAdapter({ apiKey: 'sk-secretsecret123', transport: async () => ({ status, headers, body }) }).complete(req(), 'x', {});
  await assert.rejects(fail(429, '{"error":{"message":"slow down"}}', { 'retry-after': '2' }), (e) => e instanceof ProviderError && e.kind === 'rate_limit' && e.retryAfterMs === 2000 && e.retryable);
  await assert.rejects(fail(401, '{"error":{"message":"bad key sk-secretsecret123 given"}}'), (e) => e instanceof ProviderError && e.kind === 'auth' && !e.message.includes('secretsecret') && !e.retryable);
  await assert.rejects(fail(503, 'upstream down'), (e) => e instanceof ProviderError && e.kind === 'server' && e.retryable);
  await assert.rejects(fail(400, '{"error":{"message":"too long"}}'), (e) => e instanceof ProviderError && e.kind === 'bad_request' && !e.retryable);
  await assert.rejects(fail(200, 'not json'), (e) => e instanceof ProviderError && e.kind === 'invalid_response');
  const net = openAiAdapter({ apiKey: 'sk-secretsecret123', transport: async () => { throw new Error('connect ECONNREFUSED with key sk-secretsecret123'); } });
  await assert.rejects(net.complete(req(), 'x', {}), (e) => e instanceof ProviderError && e.kind === 'network' && !e.message.includes('secretsecret'));
});

test('httpError status mapping and retry-after forms', () => {
  assert.equal(httpError(529, {}, '').kind, 'overloaded');
  assert.equal(httpError(504, {}, '').kind, 'timeout');
  assert.equal(httpError(403, {}, '').kind, 'auth');
  assert.equal(httpError(404, {}, '').kind, 'bad_request');
  assert.equal(httpError(429, { 'retry-after-ms': '1500' }, '').retryAfterMs, 1500);
  assert.equal(httpError(429, { 'retry-after': '99999' }, '').retryAfterMs, 600_000);
  assert.equal(httpError(429, { 'retry-after': 'Wed, 21 Oct 2015 07:28:00 GMT' }, '').retryAfterMs, undefined);
  assert.equal(httpError(500, {}, '').message, 'the provider failed (500): HTTP 500');
});

const OPENAI_STREAM = [
  'data: {"id":"c1","model":"gpt-x","choices":[{"index":0,"delta":{"role":"assistant","content":"Hel"},"finish_reason":null}]}\n\n',
  ': keep-alive\n\n',
  'data: {"id":"c1","choices":[{"index":0,"delta":{"content":"lo"},"finish_reason":null}]}\n\n',
  'data: {"id":"c1","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"lookup","arguments":""}}]},"finish_reason":null}]}\n\n',
  'data: {"id":"c1","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{\\"q\\":"}}]},"finish_reason":null}]}\n\n',
  'data: {"id":"c1","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"cats\\"}"}}]},"finish_reason":null}]}\n\n',
  'data: {"id":"c1","choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}\n\n',
  'data: {"id":"c1","choices":[],"usage":{"prompt_tokens":10,"completion_tokens":5}}\n\n',
  'data: [DONE]\n\n',
].join('');

test('OpenAI streaming: same events however the bytes are chunked', async () => {
  for (const n of [1, 3, 17, 10_000]) {
    const p = openAiAdapter({ apiKey: 'k-123456', transport: async () => ({ status: 200, headers: {}, body: chunks(OPENAI_STREAM, n) }) });
    const ev = await all(p.stream(req(), 'gpt-x', {}));
    const types = ev.map((e) => e.type);
    assert.deepEqual(types, ['text', 'text', 'tool_call_start', 'tool_call_delta', 'tool_call_delta', 'usage', 'tool_call_end', 'done'], `chunk size ${n}`);
    const done = ev.at(-1) as Extract<StreamEvent, { type: 'done' }>;
    assert.equal(done.response.text, 'Hello');
    assert.deepEqual(done.response.toolCalls, [{ id: 'call_1', name: 'lookup', arguments: { q: 'cats' } }]);
    assert.equal(done.response.finish, 'tool_calls');
    assert.deepEqual(done.response.usage, { inputTokens: 10, outputTokens: 5 });
  }
});

test('Anthropic request body: blocks, tool choice, structured output through a forced tool', () => {
  const b = toAnthropicBody({
    model: 'x', system: 'sys', toolChoice: 'required', stop: ['STOP'],
    tools: [{ name: 'f', description: 'd', parameters: { type: 'object' } }],
    messages: [user('go'), { role: 'assistant', content: [{ type: 'text', text: 'ok' }, { type: 'tool_call', id: 't1', name: 'f', arguments: { a: 1 } }] }, { role: 'user', content: [{ type: 'tool_result', id: 't1', content: 'boom', isError: true }] }],
  }, 'claude-x');
  assert.equal(b.system, 'sys');
  assert.deepEqual(b.tool_choice, { type: 'any' });
  assert.deepEqual(b.stop_sequences, ['STOP']);
  assert.deepEqual((b.messages as unknown[])[1], { role: 'assistant', content: [{ type: 'text', text: 'ok' }, { type: 'tool_use', id: 't1', name: 'f', input: { a: 1 } }] });
  assert.deepEqual((b.messages as unknown[])[2], { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'boom', is_error: true }] });
  const s = toAnthropicBody(req({ responseSchema: { name: 'out', schema: { type: 'object', properties: { n: { type: 'integer' } } } } }), 'claude-x');
  assert.deepEqual(s.tool_choice, { type: 'tool', name: STRUCTURED_TOOL });
  assert.equal((s.tools as { name: string }[])[0]!.name, STRUCTURED_TOOL);
  assert.throws(() => toAnthropicBody(req({ responseSchema: { name: 'o', schema: true }, tools: [{ name: STRUCTURED_TOOL, description: '', parameters: true }] }), 'x'), InvalidRequest);
  assert.equal(toAnthropicBody(req({ maxTokens: 5 }), 'x').max_tokens, 5);
  assert.equal(toAnthropicBody(req(), 'x', { defaultMaxTokens: 777 }).max_tokens, 777);
});

test('Anthropic response: blocks, stop reasons, cache usage, structured tool unwrapped', () => {
  const r = fromAnthropicResponse({ id: 'msg_1', model: 'claude-x', type: 'message', role: 'assistant', content: [{ type: 'text', text: 'Let me check.' }, { type: 'tool_use', id: 'tu_1', name: 'get_time', input: { tz: 'UTC' } }], stop_reason: 'tool_use', usage: { input_tokens: 50, output_tokens: 12, cache_read_input_tokens: 200, cache_creation_input_tokens: 30 } }, 'anthropic', 'claude-x', [{ id: 'claude-x', inputPerMTok: 3, outputPerMTok: 15, cacheReadMultiple: 0.1, cacheWriteMultiple: 1.25 }]);
  assert.equal(r.text, 'Let me check.');
  assert.equal(r.finish, 'tool_calls');
  assert.deepEqual(r.toolCalls, [{ id: 'tu_1', name: 'get_time', arguments: { tz: 'UTC' } }]);
  assert.deepEqual(r.usage, { inputTokens: 50, outputTokens: 12, cacheReadTokens: 200, cacheWriteTokens: 30 });
  assert.equal(r.costUsd, (50 * 3 + 200 * 0.3 + 30 * 3.75 + 12 * 15) / 1e6);
  const s = fromAnthropicResponse({ id: 'm', content: [{ type: 'tool_use', id: 'x', name: STRUCTURED_TOOL, input: { n: 1 } }], stop_reason: 'tool_use' }, 'a', 'm', [], true);
  assert.equal(s.text, '{"n":1}');
  assert.deepEqual(s.toolCalls, []);
  assert.equal(s.finish, 'stop');
  assert.equal(fromAnthropicResponse({ content: [], stop_reason: 'max_tokens' }, 'a', 'm').finish, 'length');
  assert.throws(() => fromAnthropicResponse({ content: [{ type: 'tool_use', id: 'x', name: 'f', input: 'no' }] }, 'a', 'm'), ProviderError);
  assert.throws(() => fromAnthropicResponse({ nope: 1 }, 'a', 'm'), ProviderError);
});

const ANTHROPIC_STREAM = [
  'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_1","model":"claude-x","role":"assistant","content":[],"usage":{"input_tokens":25,"output_tokens":1}}}\n\n',
  'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
  'event: ping\ndata: {"type":"ping"}\n\n',
  'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Checking"}}\n\n',
  'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"..."}}\n\n',
  'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
  'event: content_block_start\ndata: {"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"tu_9","name":"search","input":{}}}\n\n',
  'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\\"query\\": \\"ca"}}\n\n',
  'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"ts\\"}"}}\n\n',
  'event: content_block_stop\ndata: {"type":"content_block_stop","index":1}\n\n',
  'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":40}}\n\n',
  'event: message_stop\ndata: {"type":"message_stop"}\n\n',
].join('');

test('Anthropic streaming: text, tool input assembled from partial JSON, usage', async () => {
  for (const n of [1, 7, 4096]) {
    const p = anthropicAdapter({ apiKey: 'k-123456', transport: async () => ({ status: 200, headers: {}, body: chunks(ANTHROPIC_STREAM, n) }) });
    const ev = await all(p.stream(req(), 'claude-x', {}));
    assert.deepEqual(ev.filter((e) => e.type === 'text').map((e) => (e as { delta: string }).delta), ['Checking', '...']);
    const done = ev.at(-1) as Extract<StreamEvent, { type: 'done' }>;
    assert.equal(done.response.text, 'Checking...');
    assert.deepEqual(done.response.toolCalls, [{ id: 'tu_9', name: 'search', arguments: { query: 'cats' } }]);
    assert.equal(done.response.finish, 'tool_calls');
    assert.deepEqual(done.response.usage, { inputTokens: 25, outputTokens: 40 });
    assert.equal(done.response.id, 'msg_1');
  }
});

test('Anthropic stream error events become typed errors', async () => {
  const body = 'event: error\ndata: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}\n\n';
  const p = anthropicAdapter({ apiKey: 'k-123456', transport: async () => ({ status: 200, headers: {}, body: chunks(body, 5) }) });
  await assert.rejects(all(p.stream(req(), 'x', {})), (e) => e instanceof ProviderError && e.kind === 'overloaded');
  const refused = anthropicAdapter({ apiKey: 'k-123456', transport: async () => ({ status: 529, headers: {}, body: '{"error":{"message":"busy"}}' }) });
  await assert.rejects(all(refused.stream(req(), 'x', {})), (e) => e instanceof ProviderError && e.kind === 'overloaded');
});

test('parseSse handles comments, CRLF, multi-line data, BOM, split lines and a missing final blank line', async () => {
  const text = '\ufeff: hi\r\nevent: a\r\ndata: one\r\ndata: two\r\n\r\ndata:three\n\nretry: 5\n\ndata: last';
  for (const n of [1, 4, 100]) {
    const ev = await all(parseSse(chunks(text, n)));
    assert.deepEqual(ev, [{ event: 'a', data: 'one\ntwo' }, { event: undefined, data: 'three' }, { event: undefined, data: 'last' }], `size ${n}`);
  }
  await assert.rejects(all(parseSse(['data: ' + 'x'.repeat(2000) + '\n\n'], 1000)), (e) => e instanceof ProviderError);
  await assert.rejects(all(parseSse(['x'.repeat(50_000)], 1000)), ProviderError);
  assert.deepEqual(await all(parseSse(['data: a\r', '\n\r\n'])), [{ event: undefined, data: 'a' }]);
});

test('request validation', () => {
  const bad = (r: Partial<LlmRequest>) => assert.throws(() => checkRequest(req(r)), InvalidRequest);
  bad({ messages: [] });
  bad({ messages: [{ role: 'system' as never, content: [{ type: 'text', text: 'x' }] }] });
  bad({ messages: [{ role: 'user', content: [] }] });
  bad({ messages: [{ role: 'user', content: [{ type: 'tool_result', id: 'nope', content: 'x' }] }] });
  bad({ messages: [{ role: 'user', content: [{ type: 'tool_call', id: 'a', name: 'f', arguments: {} }] }] });
  bad({ messages: [{ role: 'assistant', content: [{ type: 'tool_call', id: 'a', name: 'bad name!', arguments: {} }] }] });
  bad({ messages: [{ role: 'assistant', content: [{ type: 'tool_call', id: 'a', name: 'f', arguments: {} }, { type: 'tool_call', id: 'a', name: 'f', arguments: {} }] }] });
  bad({ tools: [{ name: 'a b', description: '', parameters: true }] });
  bad({ tools: [{ name: 'a', description: '', parameters: true }, { name: 'a', description: '', parameters: true }] });
  bad({ toolChoice: { name: 'missing' }, tools: [{ name: 'a', description: '', parameters: true }] });
  bad({ toolChoice: 'required' });
  bad({ maxTokens: 0 });
  bad({ maxTokens: 1.5 });
  bad({ temperature: 3 });
  bad({ stop: ['', 'x'] });
  bad({ responseSchema: { name: 'bad name', schema: true } });
  checkRequest(req({ messages: [user('a'), { role: 'assistant', content: [{ type: 'tool_call', id: 'a', name: 'f', arguments: {} }] }, { role: 'user', content: [{ type: 'tool_result', id: 'a', content: 'r' }] }] }));
});

test('cost, token estimates, meter rates, redaction and JSON extraction', () => {
  assert.equal(costOf(MODELS[0]!, { inputTokens: 1000, outputTokens: 500 }), 0.0105);
  assert.equal(costOf(MODELS[0]!, { inputTokens: 0, outputTokens: 0, cacheReadTokens: 1000 }), 0.0003);
  assert.throws(() => costOf(MODELS[0]!, { inputTokens: -1, outputTokens: 0 }), InvalidRequest);
  assert.throws(() => costOf(MODELS[0]!, { inputTokens: NaN, outputTokens: 0 }), InvalidRequest);
  assert.equal(estimateTokens('abcdefgh'), 2);
  assert.equal(estimateTokens(''), 0);
  assert.deepEqual(meterRates([MODELS[0]!]).map((r) => [r.meter, r.microCentsPerUnit]), [['llm.big.input', 300], ['llm.big.output', 1500]]);
  assert.equal(redact('key=abc12345 and Bearer tok_abcdefghij and sk-abcdefgh12', ['abc12345']), 'key=[redacted] and [redacted] and [redacted]');
  assert.deepEqual(extractJson('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(extractJson('  [1,2] '), [1, 2]);
  assert.throws(() => extractJson('sure! {"a":1}'), SyntaxError);
});

test('the twin: script order, repeatLast, exhaustion, errors, structured json, streaming chunks', async () => {
  const t = new TwinProvider('t', ['one', { text: 'two', usage: { inputTokens: 7, outputTokens: 9 } }, new ProviderError('overloaded', 'busy'), { json: { a: 1 } }, { toolCalls: [{ name: 'f', arguments: { x: 1 } }] }]);
  assert.equal((await t.complete(req(), 'm', {})).text, 'one');
  const two = await t.complete(req(), 'm', {});
  assert.deepEqual(two.usage, { inputTokens: 7, outputTokens: 9 });
  assert.equal(await code(() => t.complete(req(), 'm', {})), 'overloaded');
  assert.equal((await t.complete(req(), 'm', {})).text, '{"a":1}');
  const tc = await t.complete(req(), 'm', {});
  assert.equal(tc.finish, 'tool_calls');
  assert.deepEqual(tc.toolCalls[0]!.arguments, { x: 1 });
  assert.equal(await code(() => t.complete(req(), 'm', {})), 'server');
  assert.equal(t.calls.length, 6);
  const rep = new TwinProvider('r', ['x'], { repeatLast: true });
  assert.equal((await rep.complete(req(), 'm', {})).text, 'x');
  assert.equal((await rep.complete(req(), 'm', {})).text, 'x');
  const s = new TwinProvider('s', ['abcdefghij'], { chunkSize: 4 });
  const ev = await all(s.stream(req(), 'm', {}));
  assert.deepEqual(ev.filter((e) => e.type === 'text').map((e) => (e as { delta: string }).delta), ['abcd', 'efgh', 'ij']);
  assert.equal((ev.at(-1) as Extract<StreamEvent, { type: 'done' }>).response.text, 'abcdefghij');
  const ac = new AbortController();
  ac.abort();
  assert.equal(await code(() => s.complete(req(), 'm', { signal: ac.signal })), 'aborted');
});

test('client: usage records with cost, spend total and the key never in records', async () => {
  const a = new TwinProvider('a', [{ text: 'hi', usage: { inputTokens: 1000, outputTokens: 500 } }], { repeatLast: true });
  const { c } = clientFor([a], { secrets: ['k-secret'] });
  const r = await c.complete(req({ feature: 'chat', tenant: 't1' }));
  assert.equal(r.costUsd, 0.0105);
  assert.equal(r.provider, 'a');
  const [u] = c.usage();
  assert.deepEqual({ ...u, latencyMs: 0 }, { at: '2024-05-01T00:00:00.000Z', provider: 'a', model: 'big', route: 'm', inputTokens: 1000, outputTokens: 500, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0.0105, latencyMs: 0, attempts: 1, fellBackFrom: [], feature: 'chat', tenant: 't1' });
  assert.equal(c.spentUsd, 0.0105);
  assert.equal(await code(() => c.complete(req({ model: 'nope' }))), 'other:InvalidRequest');
  assert.equal((await new LlmClient({ providers: [a], now: () => new Date(0) }).complete(req({ model: 'a/anything' }))).provider, 'a');
});

test('client: retries a retryable error with jittered backoff, then succeeds', async () => {
  const a = new TwinProvider('a', [new ProviderError('server', 'boom'), new ProviderError('rate_limit', 'slow', { retryAfterMs: 4000 }), 'finally']);
  const { c, sleeps } = clientFor([a], { baseMs: 100, maxMs: 1000 });
  const r = await c.complete(req());
  assert.equal(r.text, 'finally');
  assert.deepEqual(sleeps, [50, 4000]);
  assert.equal(c.usage()[0]!.attempts, 3);
  assert.deepEqual(c.errors().map((e) => e.kind), ['server', 'rate_limit']);
});

test('client: falls back to the next model and records where it came from', async () => {
  const a = new TwinProvider('a', [new ProviderError('overloaded', 'busy')], { repeatLast: true });
  const b = new TwinProvider('b', [{ text: 'from b', usage: { inputTokens: 1000, outputTokens: 1000 } }]);
  const { c, sleeps } = clientFor([a, b]);
  const r = await c.complete(req());
  assert.equal(r.text, 'from b');
  assert.equal(a.calls.length, 3);
  assert.equal(sleeps.length, 2);
  assert.deepEqual(c.usage()[0]!.fellBackFrom, ['a/big']);
  assert.equal(c.usage()[0]!.costUsd, 0.003);
  assert.equal(r.costUsd, 0.003);
});

test('client: a bad request is not retried or sent to another model; a bad key is not retried but falls back', async () => {
  const a = new TwinProvider('a', [new ProviderError('bad_request', 'too long')], { repeatLast: true });
  const b = new TwinProvider('b', ['ok']);
  const x = clientFor([a, b]);
  assert.equal(await code(() => x.c.complete(req())), 'bad_request');
  assert.equal(a.calls.length, 1);
  assert.equal(b.calls.length, 0);
  const a2 = new TwinProvider('a', [new ProviderError('auth', 'bad key')], { repeatLast: true });
  const b2 = new TwinProvider('b', ['ok']);
  const y = clientFor([a2, b2]);
  assert.equal((await y.c.complete(req())).text, 'ok');
  assert.equal(a2.calls.length, 1);
});

test('client: when every model fails the last error is thrown', async () => {
  const a = new TwinProvider('a', [new ProviderError('server', 'a down')], { repeatLast: true });
  const b = new TwinProvider('b', [new ProviderError('overloaded', 'b busy')], { repeatLast: true });
  const { c } = clientFor([a, b], { attempts: 2 });
  await assert.rejects(c.complete(req()), (e) => e instanceof ProviderError && e.kind === 'overloaded' && e.message === 'b busy');
  assert.equal(a.calls.length + b.calls.length, 4);
});

test('client: a Retry-After longer than the limit falls back instead of waiting', async () => {
  const a = new TwinProvider('a', [new ProviderError('rate_limit', 'later', { retryAfterMs: 120_000 })], { repeatLast: true });
  const b = new TwinProvider('b', ['ok']);
  const { c, sleeps } = clientFor([a, b]);
  assert.equal((await c.complete(req())).text, 'ok');
  assert.deepEqual(sleeps, []);
  assert.equal(a.calls.length, 1);
});

test('client: the breaker stops calling a failing model, then lets a trial through after the cool-down', async () => {
  const a = new TwinProvider('a', (_r, i) => (i < 3 ? new ProviderError('server', 'down') : 'recovered'));
  const b = new TwinProvider('b', ['b-answer'], { repeatLast: true });
  const { c, advance } = clientFor([a, b], { attempts: 1, breaker: { threshold: 3, coolDownMs: 10_000 } });
  for (let i = 0; i < 3; i++) assert.equal((await c.complete(req())).text, 'b-answer');
  assert.equal(a.calls.length, 3);
  assert.equal((await c.complete(req())).text, 'b-answer');
  assert.equal(a.calls.length, 3, 'the open breaker did not call a');
  advance(10_001);
  assert.equal((await c.complete(req())).text, 'recovered');
  assert.equal(a.calls.length, 4);
});

test('client: a hanging model times out and the next model answers', async () => {
  const hang: TwinProvider = new TwinProvider('a', ['never']);
  hang.complete = (_r, _m, ctx) => new Promise((_res, rej) => ctx.signal?.addEventListener('abort', () => rej(new ProviderError('aborted', 'stopped'))));
  const b = new TwinProvider('b', ['ok']);
  const { c } = clientFor([hang, b], { timeoutMs: 20, attempts: 1 });
  assert.equal((await c.complete(req())).text, 'ok');
  assert.deepEqual(c.errors().map((e) => e.kind), ['timeout']);
});

test('client: a cancelled call is not retried and does not fall back', async () => {
  const a = new TwinProvider('a', ['x']);
  const { c } = clientFor([a, new TwinProvider('b', ['y'])]);
  const ac = new AbortController();
  ac.abort();
  assert.equal(await code(() => c.complete(req(), { signal: ac.signal })), 'aborted');
  assert.equal(a.calls.length, 0);
});

test('client: spend ceiling and meter budgets stop further calls', async () => {
  const a = new TwinProvider('a', [{ text: 'x', usage: { inputTokens: 1000, outputTokens: 500 } }], { repeatLast: true });
  const { c } = clientFor([a], { budgetUsd: 0.02 });
  await c.complete(req());
  await c.complete(req());
  assert.equal(await code(() => c.complete(req())), 'budget');
  assert.equal(a.calls.length, 2);
  const meter = new Meter(meterRates(MODELS), [{ name: 'chat', cents: 1, feature: 'chat', hard: true }]);
  const m = clientFor([new TwinProvider('a', [{ text: 'x', usage: { inputTokens: 1000, outputTokens: 500 } }], { repeatLast: true })], { meter });
  await m.c.complete(req({ feature: 'chat', tenant: 't' }));
  assert.equal(meter.spent('2024-05', { feature: 'chat' }), 1.05);
  assert.equal(await code(() => m.c.complete(req({ feature: 'chat', tenant: 't' }))), 'budget');
  assert.equal((await m.c.complete(req({ feature: 'other' }))).text, 'x');
  assert.equal(m.c.meterFailures, 0);
});

test('client: a meter without rates is counted, not fatal', async () => {
  const x = clientFor([new TwinProvider('a', ['x'])], { meter: new Meter([]) });
  assert.equal((await x.c.complete(req())).text, 'x');
  assert.equal(x.c.meterFailures, 1);
});

test('client streaming: fallback before the first event, errors after it propagate, usage recorded once', async () => {
  const a = new TwinProvider('a', [new ProviderError('overloaded', 'busy')], { repeatLast: true });
  const b = new TwinProvider('b', [{ text: 'streamed text', usage: { inputTokens: 10, outputTokens: 4 } }], { chunkSize: 5 });
  const { c } = clientFor([a, b], { attempts: 1 });
  const ev = await all(c.stream(req()));
  assert.equal(ev.filter((e) => e.type === 'text').map((e) => (e as { delta: string }).delta).join(''), 'streamed text');
  assert.equal(c.usage().length, 1);
  assert.deepEqual(c.usage()[0]!.fellBackFrom, ['a/big']);
  const mid = new TwinProvider('a', [{ text: 'abcdefghijkl', failAfterEvents: 2, failWith: new ProviderError('network', 'dropped') }], { chunkSize: 3 });
  const other = new TwinProvider('b', ['fallback']);
  const z = clientFor([mid, other], { attempts: 1 });
  const got: string[] = [];
  await assert.rejects((async () => { for await (const e of z.c.stream(req())) if (e.type === 'text') got.push(e.delta); })(), (e) => e instanceof ProviderError && e.kind === 'network');
  assert.deepEqual(got, ['abc', 'def']);
  assert.equal(other.calls.length, 0);
  assert.equal(z.c.usage().length, 0);
  assert.equal((await new TwinProvider('s', ['hello']).complete(req(), 'm', {})).text, 'hello');
});

test('client streaming: collect returns the final response; idle timeout ends a stalled stream', async () => {
  const t = new TwinProvider('a', [{ text: 'whole', usage: { inputTokens: 1, outputTokens: 1 } }]);
  const x = clientFor([t]);
  assert.equal((await x.c.collect(req())).text, 'whole');
  const stall = new TwinProvider('a', ['x']);
  stall.stream = async function* () { yield { type: 'text', delta: 'a' }; await new Promise((r) => setTimeout(r, 200)); yield { type: 'text', delta: 'b' }; };
  const y = clientFor([stall], { timeoutMs: 1000, idleTimeoutMs: 20 });
  const got: string[] = [];
  await assert.rejects((async () => { for await (const e of y.c.stream(req())) if (e.type === 'text') got.push(e.delta); })(), (e) => e instanceof ProviderError && e.kind === 'timeout');
  assert.deepEqual(got, ['a']);
});

const SCHEMA = { name: 'person', schema: { type: 'object', required: ['name', 'age'], properties: { name: { type: 'string' }, age: { type: 'integer', minimum: 0 } }, additionalProperties: false } };

test('structured output: valid reply, fenced JSON, and repair with the errors shown to the model', async () => {
  const a = new TwinProvider('a', [{ json: { name: 'Ada', age: 36 } }]);
  const first = await clientFor([a]).c.structured(req({ responseSchema: SCHEMA }));
  assert.deepEqual(first.value, { name: 'Ada', age: 36 });
  assert.equal(first.repairs, 0);
  assert.deepEqual(first.response.structured, { name: 'Ada', age: 36 });
  const b = new TwinProvider('a', ['not json at all', '```json\n{"name":"Bob","age":-1}\n```', '{"name":"Bob","age":41}']);
  const r = await clientFor([b]).c.structured(req({ responseSchema: SCHEMA }));
  assert.deepEqual(r.value, { name: 'Bob', age: 41 });
  assert.equal(r.repairs, 3 - 1);
  assert.equal(b.calls.length, 3);
  const last = b.calls[2]!.req.messages;
  assert.equal(last.length, 5);
  const msg = (last[4]!.content[0] as { text: string }).text;
  assert.ok(msg.includes('age: must be at least 0'), msg);
  assert.ok((b.calls[1]!.req.messages[2]!.content[0] as { text: string }).text.includes('the reply was not valid JSON'));
});

test('structured output: gives up with the problems, and refuses a missing or unusable schema', async () => {
  const a = new TwinProvider('a', [{ json: { name: 'x', age: 'old' } }], { repeatLast: true });
  await assert.rejects(clientFor([a], { maxRepairs: 1 }).c.structured(req({ responseSchema: SCHEMA })), (e) => e instanceof StructuredOutputError && e.problems.includes('age: expected integer, got string') && e.lastText.includes('old'));
  assert.equal(a.calls.length, 2);
  await assert.rejects(clientFor([a]).c.structured(req()), InvalidRequest);
  await assert.rejects(clientFor([a]).c.structured(req({ responseSchema: { name: 'bad', schema: { $ref: '#/nope' } } })), InvalidRequest);
});

test('structured output through the Anthropic adapter, end to end', async () => {
  let sent: HttpRequest | undefined;
  const transport: Transport = async (r) => { sent = r; return ok({ id: 'm1', model: 'claude-x', content: [{ type: 'tool_use', id: 't', name: STRUCTURED_TOOL, input: { name: 'Eve', age: 30 } }], stop_reason: 'tool_use', usage: { input_tokens: 5, output_tokens: 6 } }); };
  const c = new LlmClient({ providers: [anthropicAdapter({ apiKey: 'sk-ant-secret', transport })], now: () => new Date(0) });
  const r = await c.structured(req({ model: 'anthropic/claude-x', responseSchema: SCHEMA }));
  assert.deepEqual(r.value, { name: 'Eve', age: 30 });
  assert.equal(sent!.headers['x-api-key'], 'sk-ant-secret');
  assert.equal(sent!.headers['anthropic-version'], '2023-06-01');
  assert.equal(sent!.url, 'https://api.anthropic.com/v1/messages');
  assert.equal(JSON.parse(sent!.body).tool_choice.name, STRUCTURED_TOOL);
});

// ---------------------------------------------------------------------------------------------------------------
// Secrets, bounds, tool-call checks and streams that are cut or spliced
// ---------------------------------------------------------------------------------------------------------------

const KEY = `sk-${'q7Zr'.repeat(6)}`;

test('an error body never shows any part of the key, even when the key sits across the length cut', () => {
  for (const pad of [280, 290, 294, 295, 296, 297, 299, 300]) {
    const body = `${'x'.repeat(pad)}${KEY} and more text after it`;
    const e = httpError(401, {}, body, [KEY]);
    assert.ok(!e.message.includes(KEY.slice(0, 6)), `pad ${pad}: ${e.message}`);
    const j = httpError(500, {}, JSON.stringify({ error: { message: `${'y '.repeat(pad / 2)}${KEY}` } }), [KEY]);
    assert.ok(!j.message.includes(KEY.slice(0, 6)), `json pad ${pad}`);
    const bearer = httpError(500, {}, `${'z'.repeat(pad)} Bearer abcdefghijklmnop12345`, []);
    assert.ok(!/Bearer\s+abcdef/.test(bearer.message), `bearer pad ${pad}`);
  }
  assert.ok(httpError(500, {}, 'x'.repeat(5000), []).message.length < 340);
});

test('a provider that puts the key in its error text does not get it into the caller\'s error or the error records', async () => {
  const leaky = new TwinProvider('a', [new ProviderError('bad_request', `rejected the key ${KEY}`, { status: 400 })]);
  const { c } = clientFor([leaky], { secrets: [KEY] });
  await assert.rejects(c.complete(req()), (e) => e instanceof ProviderError && e.kind === 'bad_request' && e.status === 400 && !e.message.includes(KEY) && e.message.includes('[redacted]'));
  assert.ok(c.errors().every((r) => !r.message.includes(KEY)));
  const slow = new TwinProvider('a', [new ProviderError('rate_limit', `key ${KEY}`, { retryAfterMs: 5 }), 'fine']);
  const w = clientFor([slow], { secrets: [KEY] });
  assert.equal((await w.c.complete(req())).text, 'fine');
  assert.deepEqual(w.sleeps, [100], 'the error is still retried, after the jittered wait');
  const long = new TwinProvider('a', [new ProviderError('rate_limit', `key ${KEY}`, { retryAfterMs: 5000 }), 'fine']);
  const l = clientFor([long], { secrets: [KEY] });
  await l.c.complete(req());
  assert.deepEqual(l.sleeps, [5000], 'a retry-after survives the scrub');
  const plain = new TwinProvider('a', [new ProviderError('bad_request', 'nothing secret here')]);
  const p = clientFor([plain], { secrets: [KEY] });
  const err = await p.c.complete(req()).catch((e: unknown) => e);
  assert.equal((err as ProviderError).message, 'nothing secret here');
  assert.equal(plain.calls.length, 1);
});

test('a client refuses settings that would remove a bound: no tries, endless repairs, a spend limit that is not a number', () => {
  const t = new TwinProvider('a', ['x']);
  const build = (o: Record<string, unknown>) => () => new LlmClient({ providers: [t], now: () => new Date(0), ...o });
  for (const bad of [{ attempts: 0 }, { attempts: -1 }, { attempts: 1.5 }, { attempts: Number.NaN }, { attempts: 21 }, { attempts: Infinity },
    { maxRepairs: -1 }, { maxRepairs: Infinity }, { maxRepairs: 11 }, { maxRepairs: 0.5 }, { budgetUsd: Number.NaN }, { budgetUsd: -1 }, { budgetUsd: 'x' },
    { timeoutMs: 0 }, { timeoutMs: Number.NaN }, { idleTimeoutMs: -5 }, { baseMs: -1 }, { maxMs: Number.NaN }, { maxRetryAfterMs: -1 }, { keep: 0 }, { keep: 1.5 },
    { breaker: { threshold: 0, coolDownMs: 10 } }, { breaker: { threshold: 2, coolDownMs: -1 } }]) {
    assert.throws(build(bad), InvalidRequest, JSON.stringify(bad));
  }
  assert.doesNotThrow(build({ attempts: 1, maxRepairs: 0, budgetUsd: 0, timeoutMs: 1, idleTimeoutMs: 1, baseMs: 0, maxMs: 0, maxRetryAfterMs: 0, keep: 1, breaker: { threshold: 1, coolDownMs: 0 } }));
  assert.doesNotThrow(build({ attempts: 20, maxRepairs: 10 }));
  assert.doesNotThrow(build({}));
  for (const bad of [0, -1, 1.5, 1_000_001, Number.NaN]) {
    assert.throws(() => openAiAdapter({ apiKey: 'k', transport: async () => ok({}), defaultMaxTokens: bad }), InvalidRequest, String(bad));
    assert.throws(() => anthropicAdapter({ apiKey: 'k', transport: async () => ok({}), defaultMaxTokens: bad }), InvalidRequest, String(bad));
  }
  assert.throws(() => openAiAdapter({ apiKey: 'k', transport: async () => ok({}), maxBodyBytes: 0 }), InvalidRequest);
  assert.throws(() => anthropicAdapter({ apiKey: 'k', transport: async () => ok({}), maxBodyBytes: Number.NaN }), InvalidRequest);
});

test('the retry loop ends: a model that always fails is tried exactly `attempts` times, however large the setting', async () => {
  const t = new TwinProvider('a', [new ProviderError('server', 'down')], { repeatLast: true });
  const { c } = clientFor([t], { attempts: 20 });
  await assert.rejects(c.complete(req()), ProviderError);
  assert.equal(t.calls.length, 20);
});

const LOOKUP = { name: 'lookup', description: 'find', parameters: { type: 'object', required: ['q'], properties: { q: { type: 'string', minLength: 2 }, n: { type: 'integer', maximum: 5 } }, additionalProperties: false } };

test('tool-call arguments are checked against the schema of the tool they name; a call to a tool that was not offered is invalid', async () => {
  const t = new TwinProvider('a', [
    { toolCalls: [{ name: 'lookup', arguments: { q: 'cats', n: 2 } }] },
    { toolCalls: [{ name: 'lookup', arguments: { q: 5, n: 9, extra: true } }] },
    { toolCalls: [{ name: 'delete_everything', arguments: { q: 'x' } }] },
    { toolCalls: [{ name: 'lookup', arguments: { q: 'ok' } }, { name: 'lookup', arguments: {} }] },
  ]);
  const { c } = clientFor([t]);
  const call = (tools = [LOOKUP]) => c.complete(req({ tools }));
  const good = await call();
  assert.deepEqual(good.toolCalls[0], { id: 'twin_0_0', name: 'lookup', arguments: { q: 'cats', n: 2 } });
  const bad = await call();
  const b = bad.toolCalls[0]!;
  assert.equal(b.invalid, undefined);
  assert.deepEqual(b.arguments, { q: 5, n: 9, extra: true }, 'the arguments are kept so they can be shown');
  assert.ok(b.schemaProblems && b.schemaProblems.length >= 2, JSON.stringify(b.schemaProblems));
  assert.ok(b.schemaProblems!.every((p) => typeof p === 'string' && p.includes(':')));
  const unknown = await call();
  assert.match(unknown.toolCalls[0]!.invalid!, /^the tool delete_everything was not offered/);
  assert.deepEqual(unknown.toolCalls[0]!.arguments, {});
  const mixed = await call();
  assert.equal(mixed.toolCalls[0]!.schemaProblems, undefined);
  assert.ok(mixed.toolCalls[1]!.schemaProblems!.some((p) => /q/.test(p)));
  assert.equal(mixed.message.content.filter((p) => p.type === 'tool_call').length, 2);
});

test('tool calls from a model that was offered no tools at all are invalid', async () => {
  const t = new TwinProvider('a', [{ toolCalls: [{ name: 'lookup', arguments: { q: 'cats' } }] }]);
  const { c } = clientFor([t]);
  const r = await c.complete(req());
  assert.match(r.toolCalls[0]!.invalid!, /not offered/);
});

test('streamed tool calls are checked too: the end event and the final response agree', async () => {
  const t = new TwinProvider('a', [{ toolCalls: [{ name: 'lookup', arguments: { q: 1 } }] }]);
  const { c } = clientFor([t]);
  const ev = await all(c.stream(req({ tools: [LOOKUP] })));
  const end = ev.find((e) => e.type === 'tool_call_end') as Extract<StreamEvent, { type: 'tool_call_end' }>;
  const done = ev.at(-1) as Extract<StreamEvent, { type: 'done' }>;
  assert.ok(end.call.schemaProblems!.length > 0);
  assert.deepEqual(done.response.toolCalls[0]!.schemaProblems, end.call.schemaProblems);
  const un = await all(new LlmClient({ providers: [new TwinProvider('a', [{ toolCalls: [{ name: 'zzz', arguments: {} }] }])], now: () => new Date(0), routes: { m: [{ provider: 'a', model: 'x' }] } }).stream(req({ tools: [LOOKUP] })));
  assert.match((un.find((e) => e.type === 'tool_call_end') as Extract<StreamEvent, { type: 'tool_call_end' }>).call.invalid!, /not offered/);
});

test('a tool whose schema cannot be compiled is refused before any model is called', async () => {
  const t = new TwinProvider('a', ['x']);
  const { c } = clientFor([t]);
  await assert.rejects(c.complete(req({ tools: [{ name: 'broken', description: 'd', parameters: { type: 'string', pattern: '(' } }] })), (e) => e instanceof InvalidRequest && /broken/.test(e.message));
  assert.equal(t.calls.length, 0);
});

const sse = (...events: unknown[]) => events.map((e) => (e === '[DONE]' ? 'data: [DONE]\n\n' : `data: ${JSON.stringify(e)}\n\n`)).join('');
const oa = (adapterBody: string) => openAiAdapter({ apiKey: 'k-123456', transport: async () => ({ status: 200, headers: {}, body: chunks(adapterBody, 11) }) });
const an = (adapterBody: string) => anthropicAdapter({ apiKey: 'k-123456', transport: async () => ({ status: 200, headers: {}, body: chunks(adapterBody, 11) }) });
const kindOf = async (p: ReturnType<typeof oa>) => code(() => all(p.stream(req(), 'm', {})));
const chunk = (delta: unknown, finish: string | null = null, id = 'c1') => ({ id, choices: [{ index: 0, delta, finish_reason: finish }] });

test('an OpenAI stream that stops before the reply is complete is an error, not a short answer', async () => {
  assert.equal(await kindOf(oa(sse(chunk({ content: 'Hel' })))), 'network');
  assert.equal(await kindOf(oa(sse(chunk({ content: 'Hel' }), chunk({ content: 'lo' })))), 'network');
  assert.equal(await kindOf(oa('')), 'network');
  assert.equal(await kindOf(oa(sse(chunk({ tool_calls: [{ index: 0, id: 'c', function: { name: 'f', arguments: '{"a":' } }] })))), 'network');
  assert.equal(await kindOf(oa(sse(chunk({ content: 'Hello' }), chunk({}, 'stop')))), undefined, 'a finish reason without [DONE] is complete');
  assert.equal(await kindOf(oa(sse(chunk({ content: 'Hello' }), '[DONE]'))), undefined, '[DONE] alone is complete');
  const ev = await all(oa(sse(chunk({ content: 'Hel' }), chunk({}, 'length'), '[DONE]')).stream(req(), 'm', {}));
  assert.equal((ev.at(-1) as Extract<StreamEvent, { type: 'done' }>).response.finish, 'length');
});

test('an OpenAI stream that switches to another reply or another tool call part way is refused', async () => {
  assert.equal(await kindOf(oa(sse(chunk({ content: 'one ' }, null, 'a'), chunk({ content: 'two' }, null, 'b'), chunk({}, 'stop', 'b')))), 'invalid_response');
  const tc = (id: string | undefined, args: string) => chunk({ tool_calls: [{ index: 0, ...(id ? { id } : {}), function: { arguments: args, name: id ? 'f' : undefined } }] });
  assert.equal(await kindOf(oa(sse(tc('call_1', '{"a":'), tc('call_2', '1}'), chunk({}, 'tool_calls')))), 'invalid_response');
  assert.equal(await kindOf(oa(sse(tc('call_1', '{"a":'), tc('call_1', '1}'), tc(undefined, ''), chunk({}, 'tool_calls')))), undefined);
});

const ANT = {
  start: { type: 'message_start', message: { id: 'm1', model: 'x', usage: { input_tokens: 5, output_tokens: 1 } } },
  text: (i: number) => ({ type: 'content_block_start', index: i, content_block: { type: 'text', text: '' } }),
  tool: (i: number) => ({ type: 'content_block_start', index: i, content_block: { type: 'tool_use', id: `t${i}`, name: 'f', input: {} } }),
  td: (i: number, text: string) => ({ type: 'content_block_delta', index: i, delta: { type: 'text_delta', text } }),
  jd: (i: number, partial_json: string) => ({ type: 'content_block_delta', index: i, delta: { type: 'input_json_delta', partial_json } }),
  end: { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 7 } },
  stop: { type: 'message_stop' },
};
const asse = (...events: unknown[]) => events.map((e) => `event: x\ndata: ${JSON.stringify(e)}\n\n`).join('');

test('an Anthropic stream with no message_stop is an error, so a cut reply cannot pass for a whole one', async () => {
  assert.equal(await kindOf(an(asse(ANT.start, ANT.text(0), ANT.td(0, 'partial')))), 'network');
  assert.equal(await kindOf(an(asse(ANT.start, ANT.text(0), ANT.td(0, 'whole'), ANT.end))), 'network');
  assert.equal(await kindOf(an(asse(ANT.start, ANT.tool(0), ANT.jd(0, '{"a":')))), 'network');
  assert.equal(await kindOf(an('')), 'network');
  assert.equal(await kindOf(an(asse(ANT.start, ANT.text(0), ANT.td(0, 'whole'), ANT.end, ANT.stop))), undefined);
  const ev = await all(an(asse(ANT.start, ANT.text(0), ANT.td(0, 'whole'), ANT.end, ANT.stop, ANT.td(0, ' smuggled after the end'))).stream(req(), 'm', {}));
  assert.equal((ev.at(-1) as Extract<StreamEvent, { type: 'done' }>).response.text, 'whole', 'nothing after message_stop is read');
});

test('an Anthropic stream that restarts, reuses a block or sends to the wrong kind of block is refused', async () => {
  const bad = (...events: unknown[]) => kindOf(an(asse(...events, ANT.end, ANT.stop)));
  assert.equal(await bad(ANT.start, ANT.text(0), ANT.td(0, 'a'), ANT.start, ANT.td(0, 'b')), 'invalid_response', 'a second message_start');
  assert.equal(await bad(ANT.start, ANT.text(0), ANT.td(0, 'a'), ANT.text(0)), 'invalid_response', 'a block started twice');
  assert.equal(await bad(ANT.start, ANT.tool(0), ANT.jd(0, '{"a":'), ANT.tool(0)), 'invalid_response', 'a tool block started twice');
  assert.equal(await bad(ANT.start, ANT.text(0), ANT.td(3, 'stray')), 'invalid_response', 'a delta for a block never started');
  assert.equal(await bad(ANT.start, ANT.jd(0, '{}')), 'invalid_response', 'tool input for a block never started');
  assert.equal(await bad(ANT.start, ANT.tool(0), ANT.td(0, 'text in a tool')), 'invalid_response');
  assert.equal(await bad(ANT.start, ANT.text(0), ANT.jd(0, '{"a":1}')), 'invalid_response');
  assert.equal(await bad(ANT.start, { type: 'content_block_start', content_block: { type: 'text', text: '' } }), 'invalid_response', 'a block with no index');
  assert.equal(await bad(ANT.start, { type: 'content_block_delta', index: -1, delta: { type: 'text_delta', text: 'x' } }), 'invalid_response');
  assert.equal(await bad(ANT.start, ANT.text(0), ANT.td(0, 'a'), ANT.text(1), ANT.td(1, 'b'), ANT.tool(2), ANT.jd(2, '{}')), undefined, 'a well-formed reply with three blocks');
});

test('the client reports a provider stream that ends without its final response', async () => {
  const cut = new TwinProvider('a', ['x']);
  cut.stream = async function* () { yield { type: 'text', delta: 'half an ans' }; };
  const { c } = clientFor([cut]);
  const got: string[] = [];
  await assert.rejects((async () => { for await (const e of c.stream(req())) if (e.type === 'text') got.push(e.delta); })(), (e) => e instanceof ProviderError && e.kind === 'invalid_response' && /cut short/.test(e.message));
  assert.deepEqual(got, ['half an ans']);
  assert.equal(c.errors().at(-1)!.kind, 'invalid_response');
  assert.equal(c.usage().length, 0);
  await assert.rejects(c.collect(req()), (e) => e instanceof ProviderError && e.kind === 'invalid_response');
  const empty = new TwinProvider('a', ['x']);
  empty.stream = async function* () { /* nothing at all */ };
  await assert.rejects(clientFor([empty]).c.collect(req()), (e) => e instanceof ProviderError);
});

// ---------------------------------------------------------------------------------------------------------------
// Request checks, helpers, wire formats and the twin, pinned in detail
// ---------------------------------------------------------------------------------------------------------------

const bad = (r: LlmRequest, re: RegExp) => assert.throws(() => checkRequest(r), (e) => e instanceof InvalidRequest && re.test(e.message), String(re));
const A = (parts: unknown[]) => ({ role: 'assistant' as const, content: parts as never });
const U = (parts: unknown[]) => ({ role: 'user' as const, content: parts as never });
const TC = (id: string, name = 'f') => ({ type: 'tool_call', id, name, arguments: {} });
const TR = (id: string) => ({ type: 'tool_result', id, content: 'r' });
const TOOL = { name: 'f', description: 'd', parameters: { type: 'object' } };

test('checkRequest: each rule refuses with its own message, and accepts what is exactly at its limit', () => {
  bad(req({ messages: [] }), /at least one message/);
  bad(req({ messages: 'x' as never }), /at least one message/);
  assert.doesNotThrow(() => checkRequest(req({ messages: Array.from({ length: 5000 }, () => user('x')) })));
  bad(req({ messages: Array.from({ length: 5001 }, () => user('x')) }), /at most 5000 messages/);
  bad(req({ messages: [{ role: 'system', content: [] } as never] }), /message 0 has the role "system"; use user or assistant/);
  bad(req({ messages: [{ role: 'user', content: [] }] }), /message 0 has no content/);
  bad(req({ messages: [{ role: 'user', content: 'hi' as never }] }), /message 0 has no content/);
  bad(req({ messages: [U([{ type: 'text', text: 5 }])] }), /message 0 has a text part with no text/);
  assert.doesNotThrow(() => checkRequest(req({ messages: [U([{ type: 'text', text: '' }])] })));
  bad(req({ messages: [U([TC('a')])] }), /message 0: only the assistant makes tool calls/);
  bad(req({ messages: [user('x'), A([TC('a', 'bad name!')])] }), /message 1: "bad name!" is not a valid tool name/);
  bad(req({ messages: [A([TC('a', 'x'.repeat(100) + '!')])] }), new RegExp(`"${'x'.repeat(40)}" is not`));
  assert.doesNotThrow(() => checkRequest(req({ messages: [A([TC('a', 'a'.repeat(64))])] })));
  bad(req({ messages: [A([TC('a', 'a'.repeat(65))])] }), /not a valid tool name/);
  bad(req({ messages: [A([{ type: 'tool_call', id: '', name: 'f', arguments: {} }])] }), /message 0: a tool call needs an id/);
  bad(req({ messages: [A([{ type: 'tool_call', id: 7, name: 'f', arguments: {} }])] }), /a tool call needs an id/);
  bad(req({ messages: [A([TC('a'), TC('a')])] }), /message 0: the tool call id a is used twice/);
  bad(req({ messages: [A([TC('a')]), U([TR('a')]), A([TC('a')])] }), /the tool call id a is used twice/);
  bad(req({ messages: [A([TC('a')]), A([TR('a')])] }), /message 1: tool results are sent as the user/);
  bad(req({ messages: [U([TR('zzz')])] }), /message 0: the tool result zzz answers a call that was never made/);
  bad(req({ messages: [U([{ type: 'tool_result', id: 'q'.repeat(100), content: '' }])] }), new RegExp(`the tool result ${'q'.repeat(40)} answers`));
  bad(req({ messages: [A([TC('a')]), U([TR('a'), TR('a')])] }), /message 1: the tool call a is answered twice/);
  bad(req({ messages: [U([{ type: 'image' }])] }), /message 0 has a part of an unknown type/);
  assert.doesNotThrow(() => checkRequest(req({ messages: [user('q'), A([TC('a'), TC('b')]), U([TR('b'), TR('a')])] })));
  bad(req({ tools: [{ ...TOOL, name: 'no good' }] }), /"no good" is not a valid tool name \(letters, digits, _ and -, up to 64\)/);
  bad(req({ tools: [{ ...TOOL, name: 'y'.repeat(70) + '!' }] }), new RegExp(`"${'y'.repeat(40)}" is not a valid tool name`));
  bad(req({ tools: [TOOL, TOOL] }), /the tool f is listed twice/);
  assert.doesNotThrow(() => checkRequest(req({ tools: [TOOL, { ...TOOL, name: 'g' }] })));
  bad(req({ tools: [TOOL], toolChoice: { name: 'g' } }), /toolChoice names g, which is not in tools/);
  assert.doesNotThrow(() => checkRequest(req({ tools: [TOOL], toolChoice: { name: 'f' } })));
  bad(req({ toolChoice: 'required' }), /toolChoice needs tools/);
  bad(req({ toolChoice: { name: 'f' } }), /which is not in tools/);
  assert.doesNotThrow(() => checkRequest(req({ toolChoice: 'auto' })));
  assert.doesNotThrow(() => checkRequest(req({ toolChoice: 'none' })));
  assert.doesNotThrow(() => checkRequest(req({ tools: [TOOL], toolChoice: 'required' })));
});

test('checkRequest: numeric and list limits are inclusive where they say so', () => {
  for (const ok1 of [1, 1_000_000]) assert.doesNotThrow(() => checkRequest(req({ maxTokens: ok1 })), String(ok1));
  for (const no of [0, 1_000_001, 1.5, Number.NaN, -1, Infinity]) bad(req({ maxTokens: no }), /maxTokens must be a whole number from 1 to 1,000,000/);
  for (const ok1 of [0, 1, 2, 0.5]) assert.doesNotThrow(() => checkRequest(req({ temperature: ok1 })), String(ok1));
  for (const no of [-0.1, 2.0001, Number.NaN, Infinity]) bad(req({ temperature: no }), /temperature must be from 0 to 2/);
  const stop = (s: unknown) => req({ stop: s as string[] });
  assert.doesNotThrow(() => checkRequest(stop(Array.from({ length: 8 }, (_, i) => `s${i}`))));
  assert.doesNotThrow(() => checkRequest(stop(['x'.repeat(100)])));
  assert.doesNotThrow(() => checkRequest(stop([])));
  for (const no of [Array.from({ length: 9 }, (_, i) => `s${i}`), ['x'.repeat(101)], [''], [5], ['ok', '']]) bad(stop(no), /stop is at most 8 non-empty strings of at most 100 characters/);
  assert.doesNotThrow(() => checkRequest(req({ responseSchema: { name: 'ok_name-1', schema: {} } })));
  bad(req({ responseSchema: { name: 'no good', schema: {} } }), /the response schema name must be letters, digits, _ and -/);
  bad(req({ responseSchema: { name: '', schema: {} } }), /response schema name/);
});

test('redact: keys of six characters or more, bearer tokens and sk- keys; short or empty secrets are left alone', () => {
  assert.equal(redact('a abcdef b', ['abcdef']), 'a [redacted] b');
  assert.equal(redact('a abcde b', ['abcde']), 'a abcde b');
  assert.equal(redact('abcdef abcdef', ['abcdef']), '[redacted] [redacted]');
  assert.equal(redact('nothing here'), 'nothing here');
  assert.equal(redact('x sk-12345678 y'), 'x [redacted] y');
  assert.equal(redact('x sk-1234567 y'), 'x sk-1234567 y');
  assert.equal(redact('x Bearer abcdefgh y'), 'x [redacted] y');
  assert.equal(redact('x Bearer   abcdefgh y'), 'x [redacted] y');
  assert.equal(redact('x Bearer abcdefg y'), 'x Bearer abcdefg y');
  assert.equal(redact('x Bearer a.b-c_d~e+f/g=h y'), 'x [redacted] y');
  assert.equal(redact('xsk-12345678'), 'xsk-12345678', 'a word boundary is needed');
  assert.equal(redact('sk-ab_cd-efgh1234'), '[redacted]');
});

test('extractJson: the whole text, trimmed, or the first fenced block, with or without the json tag', () => {
  assert.deepEqual(extractJson('\n\t {"a":1} \n'), { a: 1 });
  assert.deepEqual(extractJson('Here:\n```json\n{"a":1}\n```\nDone'), { a: 1 });
  assert.deepEqual(extractJson('Here:\n```\n{"a":2}\n```'), { a: 2 });
  assert.deepEqual(extractJson('```JSON\n[1]\n```'), [1]);
  assert.deepEqual(extractJson('```json {"a":3}\n```'.replace(' {', '\n{')), { a: 3 });
  assert.deepEqual(extractJson('```json\n{"a":4}```'), { a: 4 });
  assert.deepEqual(extractJson('```json  \n{"a":5}\n```'), { a: 5 });
  assert.deepEqual(extractJson('```json\n{"a":\n6}\n```'), { a: 6 });
  assert.deepEqual(extractJson('```json\n{"a":1}\n``` and later ```json\n{"a":2}\n```'), { a: 1 });
  assert.deepEqual(extractJson('```\n\n{"a":7}\n```'), { a: 7 });
  assert.throws(() => extractJson('no json here'), /the reply is not JSON/);
  assert.throws(() => extractJson('```json\nnot json\n```'), SyntaxError);
  assert.throws(() => extractJson('```json{"a":1}```'), /not JSON/);
});

test('costOf and meterRates: the messages and units are exact', () => {
  assert.throws(() => costOf(MODELS[0]!, { inputTokens: 1, outputTokens: -1 }), /token counts must be finite and zero or more/);
  assert.throws(() => costOf(MODELS[0]!, { inputTokens: 1, outputTokens: 1, cacheWriteTokens: Infinity }), /finite/);
  assert.throws(() => costOf(MODELS[0]!, { inputTokens: 1, outputTokens: 1, cacheReadTokens: Number.NaN }), /finite/);
  assert.equal(costOf({ id: 'x', inputPerMTok: 10, outputPerMTok: 0, cacheWriteMultiple: 1.25, cacheReadMultiple: 0.1 }, { inputTokens: 1e6, outputTokens: 0, cacheWriteTokens: 1e6, cacheReadTokens: 1e6 }), 10 + 12.5 + 1);
  assert.equal(costOf({ id: 'x', inputPerMTok: 10, outputPerMTok: 0 }, { inputTokens: 0, outputTokens: 0, cacheWriteTokens: 1e6, cacheReadTokens: 1e6 }), 20);
  assert.deepEqual(meterRates([MODELS[0]!, MODELS[1]!]), [
    { meter: 'llm.big.input', unit: 'token', microCentsPerUnit: 300 }, { meter: 'llm.big.output', unit: 'token', microCentsPerUnit: 1500 },
    { meter: 'llm.small.input', unit: 'token', microCentsPerUnit: 100 }, { meter: 'llm.small.output', unit: 'token', microCentsPerUnit: 200 },
  ]);
});

test('parseSse: fields, comments, value spacing, size limits, byte-order mark and bytes split inside a character', async () => {
  const parse = async (chunksIn: (string | Uint8Array)[], max?: number) => all(parseSse(chunksIn, max));
  assert.deepEqual(await parse(['event: a\ndata: 1\n\n']), [{ event: 'a', data: '1' }]);
  assert.deepEqual(await parse(['data:1\n\n', 'data:  2\n\n']), [{ event: undefined, data: '1' }, { event: undefined, data: ' 2' }]);
  assert.deepEqual(await parse(['data\n\n']), [{ event: undefined, data: '' }]);
  assert.deepEqual(await parse(['data: a\ndata: b\n\n']), [{ event: undefined, data: 'a\nb' }]);
  assert.deepEqual(await parse([': comment\ndata: x\n\n']), [{ event: undefined, data: 'x' }]);
  assert.deepEqual(await parse(['dat: ignored\nretry: 5\nid: 9\nevent: e\n\ndata: y\n\n']), [{ event: undefined, data: 'y' }], 'an event with no data is dropped and does not leak its name');
  assert.deepEqual(await parse(['event: one\ndata: 1\n\ndata: 2\n\n']), [{ event: 'one', data: '1' }, { event: undefined, data: '2' }]);
  assert.deepEqual(await parse(['data: a:b\n\n']), [{ event: undefined, data: 'a:b' }]);
  assert.deepEqual(await parse(['event\ndata: a\n\n']), [{ event: '', data: 'a' }]);
  assert.deepEqual(await parse(['data: a\r\n\r\ndata: b\r\rdata: c\n\n']), [{ event: undefined, data: 'a' }, { event: undefined, data: 'b' }, { event: undefined, data: 'c' }]);
  assert.deepEqual(await parse(['data: a\r', '\n\r', '\n']), [{ event: undefined, data: 'a' }]);
  assert.deepEqual(await parse(['data: a\n\ndata: tail']), [{ event: undefined, data: 'a' }, { event: undefined, data: 'tail' }]);
  assert.deepEqual(await parse(['data: tail\r']), [{ event: undefined, data: 'tail' }]);
  assert.deepEqual(await parse(['data: tail\n']), [{ event: undefined, data: 'tail' }]);
  assert.deepEqual(await parse(['﻿data: a\n\n']), [{ event: undefined, data: 'a' }]);
  assert.deepEqual(await parse(['data: a\n\n', '﻿data: b\n\n']), [{ event: undefined, data: 'a' }, { event: '﻿data'.length ? undefined : undefined, data: 'b' }].slice(0, 1), 'a mark later in the stream is data, so no event comes from it');
  const bytes = new TextEncoder().encode('data: héllo ☃\n\n');
  for (let cut = 1; cut < bytes.length; cut++) assert.deepEqual(await parse([bytes.subarray(0, cut), bytes.subarray(cut)]), [{ event: undefined, data: 'héllo ☃' }], `cut ${cut}`);
  assert.deepEqual(await parse([new TextEncoder().encode('data: x\n\n')]), [{ event: undefined, data: 'x' }]);
  assert.deepEqual(await parse(['data: ' + 'x'.repeat(10) + '\n\n'], 10), [{ event: undefined, data: 'x'.repeat(10) }], 'exactly the limit is allowed');
  await assert.rejects(parse(['data: ' + 'x'.repeat(11) + '\n\n'], 10), (e) => e instanceof ProviderError && e.kind === 'invalid_response' && /a stream event is larger than 10 bytes/.test(e.message));
  await assert.rejects(parse(['data: abcdef\ndata: ghijkl\n\n'], 10), /larger than 10 bytes/);
  assert.deepEqual(await parse(['data: abcde\n\ndata: fghij\n\n'], 5).then((r) => r.length), 2, 'the size is per event');
  await assert.rejects(parse(['x'.repeat(10_011)], 10), (e) => e instanceof ProviderError && e.kind === 'invalid_response' && /a stream line is too long/.test(e.message));
  assert.deepEqual(await parse(['x'.repeat(10_010)], 10), [], 'a long unterminated line at the limit is waited for');
  assert.deepEqual(await parse(['data: ' + 'z'.repeat(3), '\n\n']), [{ event: undefined, data: 'zzz' }]);
});

test('httpError: the message is taken from the body, tidied and cut, and each status has its own kind and wording', () => {
  const e = (status: number, body: string, h: Record<string, string> = {}, secrets: string[] = []) => httpError(status, h, body, secrets);
  assert.equal(e(429, '{"error":{"message":"slow  down\\n now"}}').message, 'rate limited: slow down now');
  assert.equal(e(429, '{"error":"plain string"}').message, 'rate limited: plain string');
  assert.equal(e(429, '{"message":"top level"}').message, 'rate limited: top level');
  assert.equal(e(429, '{"error":{"message":7},"message":"fallback"}').message, 'rate limited: {"error":{"message":7},"message":"fallback"}', 'a non-text message is not used');
  assert.equal(e(429, '{"error":{"code":1},"message":"top"}').message, 'rate limited: top');
  assert.equal(e(429, '{"error":{"message":"inner"},"message":"outer"}').message, 'rate limited: inner');
  assert.equal(e(500, 'plain  text\n\tbody ').message, 'the provider failed (500): plain text body');
  assert.equal(e(500, '').message, 'the provider failed (500): HTTP 500');
  assert.equal(e(500, '   ').message, 'the provider failed (500): HTTP 500');
  assert.equal(e(502, '{"error":{"message":""}}').message, 'the provider failed (502): {"error":{"message":""}}');
  assert.equal(e(500, '[1,2]').message, 'the provider failed (500): [1,2]');
  assert.equal(e(500, 'null').message, 'the provider failed (500): null');
  assert.equal(e(500, 'x'.repeat(400)).message, `the provider failed (500): ${'x'.repeat(300)}`);
  assert.equal(e(400, 'x'.repeat(300)).message, `the provider rejected the request (400): ${'x'.repeat(300)}`);
  assert.equal(e(401, 'no').message, 'the provider refused the key: no');
  assert.equal(e(403, 'no').kind, 'auth');
  assert.equal(e(529, 'busy').message, 'the provider is overloaded: busy');
  assert.equal(e(529, 'busy').kind, 'overloaded');
  assert.deepEqual([e(408, 'slow').kind, e(408, 'slow').message], ['timeout', 'the provider timed out: slow']);
  assert.deepEqual([e(504, 'slow').kind, e(504, 'slow').message], ['timeout', 'the provider timed out: slow']);
  assert.deepEqual([e(404, 'gone').kind, e(404, 'gone').message], ['bad_request', 'the provider rejected the request (404): gone']);
  assert.deepEqual([e(499, 'x').kind, e(500, 'x').kind, e(503, 'x').kind], ['bad_request', 'server', 'server']);
  assert.equal(e(500, 'x').status, 500);
  assert.equal(e(500, 'x').retryAfterMs, undefined);
  assert.equal(e(500, 'secret=abcdef12 here', {}, ['abcdef12']).message, 'the provider failed (500): secret=[redacted] here');
});

test('retry-after headers: milliseconds first, then seconds, plain numbers only, capped at ten minutes', () => {
  const ra = (h: Record<string, string>) => httpError(429, h, 'x', []).retryAfterMs;
  assert.equal(ra({ 'retry-after-ms': '250' }), 250);
  assert.equal(ra({ 'retry-after-ms': '1.5' }), 1.5);
  assert.equal(ra({ 'retry-after-ms': '250', 'retry-after': '9' }), 250);
  assert.equal(ra({ 'retry-after': '9' }), 9000);
  assert.equal(ra({ 'retry-after': '1.5' }), 1500);
  assert.equal(ra({ 'retry-after': '0' }), 0);
  assert.equal(ra({ 'retry-after': '9999' }), 600_000);
  assert.equal(ra({ 'retry-after-ms': '9999999' }), 600_000);
  assert.equal(ra({ 'retry-after-ms': 'x', 'retry-after': '3' }), 3000);
  for (const no of ['abc', '5s', ' 5', '5 ', '.5', '5.', '-5', '', '1e3', 'Wed, 21 Oct 2015 07:28:00 GMT', '5.x', '1.5.2', '5\n']) {
    assert.equal(ra({ 'retry-after': no }), undefined, JSON.stringify(no));
    assert.equal(ra({ 'retry-after-ms': no }), undefined, JSON.stringify(no));
  }
  assert.equal(ra({}), undefined);
});

test('the reply body is read up to the limit and no further, whether it comes as text or as pieces', async () => {
  const mk = (body: HttpResponse['body'], max: number) => openAiAdapter({ apiKey: 'k-123456', maxBodyBytes: max, transport: async () => ({ status: 200, headers: {}, body }) });
  const reply = JSON.stringify({ choices: [{ message: { content: 'x' }, finish_reason: 'stop' }] });
  const n = reply.length;
  assert.equal((await mk(reply, n).complete(req(), 'm', {})).text, 'x');
  await assert.rejects(mk(reply, n - 1).complete(req(), 'm', {}), (e) => e instanceof ProviderError && e.kind === 'invalid_response' && e.message === 'the reply is too large');
  assert.equal((await mk(chunks(reply, 7), n).complete(req(), 'm', {})).text, 'x');
  await assert.rejects(mk(chunks(reply, 7), n - 1).complete(req(), 'm', {}), (e) => e instanceof ProviderError && e.message === 'the reply is too large');
  async function* strings() { yield reply.slice(0, 10); yield reply.slice(10); }
  assert.equal((await mk(strings(), n).complete(req(), 'm', {})).text, 'x');
  await assert.rejects(mk(strings(), n - 1).complete(req(), 'm', {}), /too large/);
  const euro = JSON.stringify({ choices: [{ message: { content: '€€' }, finish_reason: 'stop' }] });
  const bytes = new TextEncoder().encode(euro);
  async function* split() { yield bytes.subarray(0, 40); yield bytes.subarray(40); }
  assert.equal((await mk(split(), 10_000).complete(req(), 'm', {})).text, '€€');
  await assert.rejects(mk('not json at all', 100).complete(req(), 'm', {}), (e) => e instanceof ProviderError && e.kind === 'invalid_response' && /the provider's reply was not understood: the body is not JSON/.test(e.message));
  await assert.rejects(anthropicAdapter({ apiKey: 'k-123456', transport: async () => ok('nope') }).complete(req(), 'm', {}), /the body is not JSON/);
  await assert.rejects(anthropicAdapter({ apiKey: 'k-123456', maxBodyBytes: 5, transport: async () => ok('{"content":[]}') }).complete(req(), 'm', {}), /the reply is too large/);
  assert.equal((await openAiAdapter({ apiKey: 'k-123456', transport: async () => ok(reply) }).complete(req(), 'm', {})).text, 'x', 'the default limit is generous');
});

test('transport: what is sent, how failures are classified, and that no key is ever in an error', async () => {
  const seen: HttpRequest[] = [];
  const reply = ok({ choices: [{ message: { content: 'x' }, finish_reason: 'stop' }] });
  const p = openAiAdapter({ apiKey: KEY, transport: async (r) => { seen.push(r); return reply; } });
  const ctl = new AbortController();
  await p.complete(req(), 'gpt', { signal: ctl.signal });
  await p.complete(req(), 'gpt', {});
  assert.equal(seen[0]!.method, 'POST');
  assert.equal(seen[0]!.headers['content-type'], 'application/json');
  assert.equal(seen[0]!.headers['authorization'], `Bearer ${KEY}`);
  assert.equal(seen[0]!.stream, false);
  assert.equal(seen[0]!.signal, ctl.signal);
  assert.ok(!('signal' in seen[1]!));
  assert.equal(JSON.parse(seen[0]!.body).model, 'gpt');
  assert.ok(!seen[0]!.body.includes(KEY));
  const dead = new AbortController();
  dead.abort();
  const neverCalled = openAiAdapter({ apiKey: KEY, transport: async () => { throw new Error('should not be called'); } });
  await assert.rejects(neverCalled.complete(req(), 'm', { signal: dead.signal }), (e) => e instanceof ProviderError && e.kind === 'aborted' && e.message === 'the call was cancelled');
  const throwsError = (m: string) => openAiAdapter({ apiKey: KEY, transport: async () => { throw new Error(m); } });
  await assert.rejects(throwsError(`connect failed with ${KEY} and more`).complete(req(), 'm', {}), (e) => e instanceof ProviderError && e.kind === 'network' && !e.message.includes(KEY) && e.message.includes('[redacted]'));
  await assert.rejects(throwsError('x'.repeat(500)).complete(req(), 'm', {}), (e) => e instanceof ProviderError && e.message.length === 300);
  await assert.rejects(openAiAdapter({ apiKey: KEY, transport: async () => { throw 'a string'; } }).complete(req(), 'm', {}), (e) => e instanceof ProviderError && e.kind === 'network' && e.message === 'a string');
  await assert.rejects(openAiAdapter({ apiKey: KEY, transport: async () => { throw new ProviderError('timeout', 'mine'); } }).complete(req(), 'm', {}), (e) => e instanceof ProviderError && e.kind === 'timeout' && e.message === 'mine');
  const late = new AbortController();
  await assert.rejects(openAiAdapter({ apiKey: KEY, transport: async () => { late.abort(); throw new Error('socket closed'); } }).complete(req(), 'm', { signal: late.signal }), (e) => e instanceof ProviderError && e.kind === 'aborted' && e.message === 'the call was cancelled');
  for (const status of [199, 300, 301, 404, 500]) await assert.rejects(openAiAdapter({ apiKey: KEY, transport: async () => ({ status, headers: {}, body: '' }) }).complete(req(), 'm', {}), (e) => e instanceof ProviderError && e.status === status, String(status));
  for (const status of [200, 201, 299]) assert.equal((await openAiAdapter({ apiKey: KEY, transport: async () => ({ ...reply, status }) }).complete(req(), 'm', {})).text, 'x');
  const withKey = openAiAdapter({ apiKey: KEY, transport: async () => ({ status: 401, headers: {}, body: `bad key ${KEY}` }) });
  await assert.rejects(withKey.complete(req(), 'm', {}), (e) => e instanceof ProviderError && e.kind === 'auth' && !e.message.includes(KEY.slice(0, 8)));
  const huge = openAiAdapter({ apiKey: KEY, transport: async () => ({ status: 500, headers: {}, body: 'x'.repeat(200_000) }) });
  await assert.rejects(huge.complete(req(), 'm', {}), (e) => e instanceof ProviderError && e.kind === 'server' && e.message === 'the provider failed (500): HTTP 500', 'a body over 100 kB is not read');
  const unreadable = openAiAdapter({ apiKey: KEY, transport: async () => ({ status: 500, headers: {}, body: (async function* () { throw new Error('reset'); })() }) });
  await assert.rejects(unreadable.complete(req(), 'm', {}), (e) => e instanceof ProviderError && e.message === 'the provider failed (500): HTTP 500');
});

test('OpenAI request body: each field only when it applies', () => {
  const b = (r: Partial<LlmRequest>, o = {}, stream = false) => toOpenAiBody(req(r), 'm', o, stream);
  assert.deepEqual(b({}), { model: 'm', messages: [{ role: 'user', content: 'hi' }], max_tokens: 4096 });
  assert.equal(b({}, { defaultMaxTokens: 77 }).max_tokens, 77);
  assert.equal(b({ maxTokens: 5 }, { defaultMaxTokens: 77 }).max_tokens, 5);
  assert.ok(!('temperature' in b({})));
  assert.equal(b({ temperature: 0 }).temperature, 0);
  assert.ok(!('stop' in b({ stop: [] })));
  assert.ok(!('system' in b({})) && (b({}).messages as unknown[]).length === 1);
  assert.ok(!('tools' in b({ tools: [] })) && !('tool_choice' in b({ tools: [], toolChoice: 'auto' })));
  assert.ok(!('tool_choice' in b({ tools: [TOOL] })));
  assert.equal(b({ tools: [TOOL], toolChoice: 'required' }).tool_choice, 'required');
  assert.deepEqual(b({ tools: [TOOL] }).tools, [{ type: 'function', function: { name: 'f', description: 'd', parameters: { type: 'object' } } }]);
  assert.ok(!('response_format' in b({})));
  assert.equal(((b({ responseSchema: { name: 'o', schema: {} } }, { strict: true }).response_format as { json_schema: { strict: boolean } }).json_schema.strict), true);
  assert.equal(((b({ responseSchema: { name: 'o', schema: {} } }).response_format as { json_schema: { strict: boolean } }).json_schema.strict), false);
  assert.ok(!('stream' in b({})) && !('stream_options' in b({})));
  const s = b({}, {}, true);
  assert.equal(s.stream, true);
  assert.deepEqual(s.stream_options, { include_usage: true });
  const history = b({ messages: [user('q'), A([{ type: 'text', text: 'let me look' }, TC('c1', 'f')]), U([{ type: 'tool_result', id: 'c1', content: 'boom', isError: true }]), A([{ type: 'text', text: 'done' }])] });
  assert.deepEqual(history.messages, [
    { role: 'user', content: 'q' },
    { role: 'assistant', content: 'let me look', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'f', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'c1', content: 'Error: boom' },
    { role: 'assistant', content: 'done' },
  ]);
  const both = b({ messages: [A([TC('c1')]), U([{ type: 'tool_result', id: 'c1', content: 'ok' }]), U([{ type: 'text', text: '' }])] });
  assert.deepEqual(both.messages, [{ role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'f', arguments: '{}' } }] }, { role: 'tool', tool_call_id: 'c1', content: 'ok' }, { role: 'user', content: '' }]);
  const textOnlyEmpty = b({ messages: [A([{ type: 'text', text: '' }])] });
  assert.deepEqual(textOnlyEmpty.messages, [{ role: 'assistant', content: '' }]);
});

test('OpenAI reply parsing: what is refused, and the defaults for what is missing', () => {
  const parse = (j: unknown, models: never[] = []) => fromOpenAiResponse(j, 'p', 'asked', models);
  const refuses = (j: unknown, re: RegExp) => assert.throws(() => parse(j), (e) => e instanceof ProviderError && e.kind === 'invalid_response' && re.test(e.message), JSON.stringify(j));
  refuses(null, /^the provider's reply was not understood: no choices$/);
  refuses({}, /no choices/);
  refuses({ choices: 'x' }, /no choices/);
  refuses({ choices: [null] }, /no choices/);
  refuses({ choices: [{}] }, /^the provider's reply was not understood: no message$/);
  refuses({ choices: [{ message: 5 }] }, /no message/);
  refuses({ choices: [{ message: { content: 5 } }] }, /content is not text/);
  refuses({ choices: [{ message: { tool_calls: [5] } }] }, /a tool call has no function/);
  refuses({ choices: [{ message: { tool_calls: [{ id: 'a' }] } }] }, /a tool call has no function/);
  refuses({ choices: [{ message: { tool_calls: [{ id: 5, function: { name: 'f' } }] } }] }, /a tool call id is not text/);
  refuses({ choices: [{ message: { tool_calls: [{ id: 'a', function: { name: 5 } }] } }] }, /a tool name is not text/);
  refuses({ choices: [{ message: { tool_calls: [{ id: 'a', function: { name: 'f', arguments: 5 } }] } }] }, /tool arguments is not text/);
  const empty = parse({ choices: [{ message: {} }] });
  assert.deepEqual([empty.id, empty.model, empty.text, empty.finish, empty.message.content, empty.costUsd], ['', 'asked', '', 'stop', [{ type: 'text', text: '' }], 0]);
  assert.deepEqual(parse({ choices: [{ message: { content: null } }] }).text, '');
  const noArgs = parse({ choices: [{ message: { tool_calls: [{ id: 'a', function: { name: 'f' } }] } }] });
  assert.deepEqual([noArgs.toolCalls, noArgs.finish], [[{ id: 'a', name: 'f', arguments: {} }], 'tool_calls']);
  assert.equal(parse({ choices: [{ message: { content: 'x' }, finish_reason: 'weird' }] }).finish, 'stop');
  assert.equal(parse({ choices: [{ message: { tool_calls: [{ id: 'a', function: { name: 'f' } }] }, finish_reason: 'weird' }] }).finish, 'tool_calls');
  assert.equal(parse({ choices: [{ message: { content: 'x' }, finish_reason: 'function_call' }] }).finish, 'tool_calls');
  assert.equal(parse({ choices: [{ message: { content: 'x' }, finish_reason: 7 }] }).finish, 'stop');
  const named = parse({ id: 'r', model: 'actual', choices: [{ message: { content: 'x' } }] });
  assert.deepEqual([named.id, named.model, named.provider], ['r', 'actual', 'p']);
  assert.equal(parse({ id: 5, model: 5, choices: [{ message: { content: 'x' } }] }).id, '');
  assert.equal(parse({ id: 5, model: 5, choices: [{ message: { content: 'x' } }] }).model, 'asked');
  const rich = fromOpenAiResponse({ choices: [{ message: { content: 'hello', tool_calls: [{ id: 'a', function: { name: 'f', arguments: '{"k":1}' } }] } }] }, 'p', 'm');
  assert.deepEqual(rich.message, { role: 'assistant', content: [{ type: 'text', text: 'hello' }, { type: 'tool_call', id: 'a', name: 'f', arguments: { k: 1 } }] });
  const usage = (u: unknown) => parse({ choices: [{ message: { content: 'x' } }], usage: u }).usage;
  assert.deepEqual(usage(undefined), { inputTokens: 0, outputTokens: 0 });
  assert.deepEqual(usage('x'), { inputTokens: 0, outputTokens: 0 });
  assert.deepEqual(usage({ prompt_tokens: -5, completion_tokens: 'x' }), { inputTokens: 0, outputTokens: 0 });
  assert.deepEqual(usage({ prompt_tokens: Infinity, completion_tokens: Number.NaN }), { inputTokens: 0, outputTokens: 0 });
  assert.deepEqual(usage({ prompt_tokens: 0, completion_tokens: 0 }), { inputTokens: 0, outputTokens: 0 });
  assert.deepEqual(usage({ prompt_tokens: 3, completion_tokens: 4, prompt_tokens_details: { cached_tokens: 9 } }), { inputTokens: 0, outputTokens: 4, cacheReadTokens: 9 });
  assert.deepEqual(usage({ prompt_tokens: 10, completion_tokens: 4, prompt_tokens_details: 'x' }), { inputTokens: 10, outputTokens: 4 });
  const priced = fromOpenAiResponse({ model: 'm1', choices: [{ message: { content: 'x' } }], usage: { prompt_tokens: 1000, completion_tokens: 1000 } }, 'p', 'asked', [{ id: 'm1', inputPerMTok: 1, outputPerMTok: 2 }]);
  assert.equal(priced.costUsd, 0.003);
  const other = fromOpenAiResponse({ model: 'm2', choices: [{ message: { content: 'x' } }], usage: { prompt_tokens: 1000, completion_tokens: 1000 } }, 'p', 'asked', [{ id: 'm1', inputPerMTok: 1, outputPerMTok: 2 }]);
  assert.equal(other.costUsd, 0);
});

test('Anthropic request body: each field only when it applies, tool choices, and the reserved structured-output tool', () => {
  const b = (r: Partial<LlmRequest>, o = {}, stream = false) => toAnthropicBody(req(r), 'm', o, stream);
  assert.deepEqual(b({}), { model: 'm', max_tokens: 4096, messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] });
  assert.equal(b({}, { defaultMaxTokens: 9 }).max_tokens, 9);
  assert.equal(b({ maxTokens: 3 }, { defaultMaxTokens: 9 }).max_tokens, 3);
  assert.equal(b({ system: 'sys' }).system, 'sys');
  assert.ok(!('system' in b({})) && !('system' in b({ system: '' })));
  assert.equal(b({ temperature: 0 }).temperature, 0);
  assert.ok(!('temperature' in b({})));
  assert.deepEqual(b({ stop: ['a', 'b'] }).stop_sequences, ['a', 'b']);
  assert.ok(!('stop_sequences' in b({ stop: [] })) && !('stop_sequences' in b({})));
  assert.ok(!('tools' in b({})) && !('tool_choice' in b({})) && !('tools' in b({ tools: [] })));
  assert.deepEqual(b({ tools: [TOOL] }).tools, [{ name: 'f', description: 'd', input_schema: { type: 'object' } }]);
  assert.ok(!('tool_choice' in b({ tools: [TOOL] })));
  assert.deepEqual(b({ tools: [TOOL], toolChoice: 'auto' }).tool_choice, { type: 'auto' });
  assert.deepEqual(b({ tools: [TOOL], toolChoice: 'none' }).tool_choice, { type: 'none' });
  assert.deepEqual(b({ tools: [TOOL], toolChoice: 'required' }).tool_choice, { type: 'any' });
  assert.deepEqual(b({ tools: [TOOL], toolChoice: { name: 'f' } }).tool_choice, { type: 'tool', name: 'f' });
  assert.ok(!('stream' in b({})));
  assert.equal(b({}, {}, true).stream, true);
  const schema = { type: 'object' };
  const forced = b({ responseSchema: { name: 'out', schema } });
  assert.deepEqual(forced.tools, [{ name: STRUCTURED_TOOL, description: 'Reply with a JSON value that matches the out schema.', input_schema: schema }]);
  assert.deepEqual(forced.tool_choice, { type: 'tool', name: STRUCTURED_TOOL });
  const mixed = b({ responseSchema: { name: 'out', schema }, tools: [TOOL] });
  assert.deepEqual((mixed.tools as { name: string }[]).map((t) => t.name), ['f', STRUCTURED_TOOL]);
  assert.ok(!('tool_choice' in mixed), 'the model may call the tools or answer');
  assert.deepEqual(b({ responseSchema: { name: 'out', schema }, tools: [TOOL], toolChoice: 'required' }).tool_choice, { type: 'any' });
  assert.throws(() => b({ responseSchema: { name: 'out', schema }, tools: [{ ...TOOL, name: STRUCTURED_TOOL }] }), (e) => e instanceof InvalidRequest && e.message === `${STRUCTURED_TOOL} is reserved for structured output`);
  assert.equal(STRUCTURED_TOOL, 'respond_with_json');
  const history = b({ messages: [user('q'), A([TC('t1')]), U([{ type: 'tool_result', id: 't1', content: 'bad', isError: true }, TR('zz')].slice(0, 1))] });
  assert.deepEqual(history.messages, [
    { role: 'user', content: [{ type: 'text', text: 'q' }] },
    { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'f', input: {} }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'bad', is_error: true }] },
  ]);
  assert.deepEqual((b({ messages: [A([TC('t1')]), U([TR('t1')])] }).messages as { content: unknown[] }[])[1]!.content, [{ type: 'tool_result', tool_use_id: 't1', content: 'r' }]);
});

test('Anthropic reply parsing: blocks, refusals, defaults and what is refused', () => {
  const parse = (j: unknown, structured = false) => fromAnthropicResponse(j, 'p', 'asked', [], structured);
  const refuses = (j: unknown, re: RegExp) => assert.throws(() => parse(j), (e) => e instanceof ProviderError && e.kind === 'invalid_response' && re.test(e.message), JSON.stringify(j));
  refuses(null, /^the provider's reply was not understood: no content$/);
  refuses({ content: 'x' }, /no content/);
  refuses({ content: [3] }, /^the provider's reply was not understood: a content block is not an object$/);
  refuses({ content: [{ type: 'text', text: 5 }] }, /text is not text/);
  refuses({ content: [{ type: 'tool_use', id: 'a', name: 'f', input: 'x' }] }, /^the provider's reply was not understood: tool input is not an object$/);
  refuses({ content: [{ type: 'tool_use', id: 'a', name: 'f', input: [1] }] }, /tool input is not an object/);
  refuses({ content: [{ type: 'tool_use', id: 5, name: 'f', input: {} }] }, /a tool id is not text/);
  refuses({ content: [{ type: 'tool_use', id: 'a', name: 5, input: {} }] }, /a tool name is not text/);
  const empty = parse({ content: [] });
  assert.deepEqual([empty.id, empty.model, empty.text, empty.finish, empty.usage], ['', 'asked', '', 'stop', { inputTokens: 0, outputTokens: 0 }]);
  assert.equal(parse({ content: [{ type: 'thinking', thinking: 'hm' }, { type: 'text', text: 'a' }, { type: 'text', text: 'b' }] }).text, 'ab');
  for (const [reason, finish] of [['end_turn', 'stop'], ['stop_sequence', 'stop'], ['max_tokens', 'length'], ['tool_use', 'tool_calls'], ['refusal', 'content_filter'], ['pause_turn', 'stop'], ['other', 'stop']] as const) assert.equal(parse({ content: [], stop_reason: reason }).finish, finish, reason);
  assert.equal(parse({ content: [], stop_reason: 5 }).finish, 'stop');
  const named = parse({ id: 'i', model: 'm2', content: [] });
  assert.deepEqual([named.id, named.model], ['i', 'm2']);
  assert.deepEqual([parse({ id: 4, model: 4, content: [] }).id, parse({ id: 4, model: 4, content: [] }).model], ['', 'asked']);
  const tool = { type: 'tool_use', id: 'a', name: STRUCTURED_TOOL, input: { v: 1 } };
  const other = { type: 'tool_use', id: 'b', name: 'f', input: {} };
  const plain = parse({ content: [tool], stop_reason: 'tool_use' });
  assert.equal(plain.toolCalls.length, 1);
  assert.equal(plain.finish, 'tool_calls');
  const s1 = parse({ content: [tool], stop_reason: 'tool_use' }, true);
  assert.deepEqual([s1.text, s1.toolCalls, s1.finish], ['{"v":1}', [], 'stop']);
  const s2 = parse({ content: [tool, other], stop_reason: 'tool_use' }, true);
  assert.deepEqual([s2.text, s2.toolCalls.map((c) => c.name), s2.finish], ['{"v":1}', ['f'], 'tool_calls']);
  const s3 = parse({ content: [{ type: 'text', text: 'x' }, other], stop_reason: 'tool_use' }, true);
  assert.deepEqual([s3.text, s3.toolCalls.length], ['x', 1]);
  assert.equal(parse({ content: [{ type: 'tool_use', id: 'a', name: 'f', input: { __proto__: 1, ok: 2 } }] }).toolCalls[0]!.arguments['ok'], 2);
  const usage = (u: unknown) => parse({ content: [], usage: u }).usage;
  assert.deepEqual(usage({ input_tokens: 5, output_tokens: 6, cache_read_input_tokens: 7, cache_creation_input_tokens: 8 }), { inputTokens: 5, outputTokens: 6, cacheReadTokens: 7, cacheWriteTokens: 8 });
  assert.deepEqual(usage({ input_tokens: 5, output_tokens: 6, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }), { inputTokens: 5, outputTokens: 6 });
  assert.deepEqual(usage({ input_tokens: -5, output_tokens: 'x', cache_read_input_tokens: -1 }), { inputTokens: 0, outputTokens: 0 });
  assert.deepEqual(usage('x'), { inputTokens: 0, outputTokens: 0 });
  assert.deepEqual(usage({ input_tokens: 0, output_tokens: 0 }), { inputTokens: 0, outputTokens: 0 });
});

test('adapters: names, URLs and options', async () => {
  const seen: HttpRequest[] = [];
  const tp: Transport = async (r) => { seen.push(r); return ok({ choices: [{ message: { content: 'x' } }], content: [{ type: 'text', text: 'x' }] }); };
  const o1 = openAiAdapter({ apiKey: 'k-123456', transport: tp });
  assert.equal(o1.name, 'openai');
  await o1.complete(req(), 'm', {});
  assert.equal(seen[0]!.url, 'https://api.openai.com/v1/chat/completions');
  const o2 = openAiAdapter({ apiKey: 'k-123456', transport: tp, name: 'gw', baseUrl: 'https://gw.test/x/', strict: true, defaultMaxTokens: 11, models: [{ id: 'm', inputPerMTok: 1, outputPerMTok: 1 }] });
  assert.equal(o2.name, 'gw');
  const r = await o2.complete(req({ responseSchema: { name: 'o', schema: {} } }), 'm', {});
  assert.equal(r.provider, 'gw');
  assert.equal(seen[1]!.url, 'https://gw.test/x/chat/completions');
  const body = JSON.parse(seen[1]!.body);
  assert.equal(body.max_tokens, 11);
  assert.equal(body.response_format.json_schema.strict, true);
  const a1 = anthropicAdapter({ apiKey: 'k-123456', transport: tp });
  assert.equal(a1.name, 'anthropic');
  await a1.complete(req(), 'm', {});
  assert.equal(seen[2]!.url, 'https://api.anthropic.com/v1/messages');
  assert.equal(seen[2]!.headers['anthropic-version'], '2023-06-01');
  const a2 = anthropicAdapter({ apiKey: 'k-123456', transport: tp, name: 'claude', baseUrl: 'https://c.test/', version: '2024-01-01', defaultMaxTokens: 13 });
  assert.equal(a2.name, 'claude');
  await a2.complete(req(), 'm', {});
  assert.equal(seen[3]!.url, 'https://c.test/v1/messages');
  assert.equal(seen[3]!.headers['anthropic-version'], '2024-01-01');
  assert.equal(seen[3]!.headers['x-api-key'], 'k-123456');
  assert.equal(JSON.parse(seen[3]!.body).max_tokens, 13);
  await o1.complete(req(), 'm', {});
  assert.equal(JSON.parse(seen[4]!.body).max_tokens, 4096);
  assert.equal(seen[4]!.stream, false);
  await all(o1.stream(req(), 'm', {})).catch(() => undefined);
  assert.equal(seen[5]!.stream, true);
  await all(a1.stream(req(), 'm', {})).catch(() => undefined);
  assert.equal(seen[6]!.stream, true);
  assert.equal(JSON.parse(seen[6]!.body).stream, true);
  assert.ok(!('stream' in JSON.parse(seen[2]!.body)));
});

test('adapters: a streamed reply that comes back as one body is refused', async () => {
  await assert.rejects(all(openAiAdapter({ apiKey: 'k-123456', transport: async () => ok('data: {}') }).stream(req(), 'm', {})), (e) => e instanceof ProviderError && e.kind === 'invalid_response' && /expected a stream/.test(e.message));
  await assert.rejects(all(anthropicAdapter({ apiKey: 'k-123456', transport: async () => ok('data: {}') }).stream(req(), 'm', {})), /expected a stream/);
});

test('OpenAI streaming: the details of each event', async () => {
  const run = async (body: string, r: Partial<LlmRequest> = {}, models: never[] = []) => all(openAiAdapter({ apiKey: KEY, models, transport: async () => ({ status: 200, headers: {}, body: chunks(body, 13) }) }).stream(req(r), 'asked', {}));
  const done = (ev: StreamEvent[]) => (ev.at(-1) as Extract<StreamEvent, { type: 'done' }>).response;
  const ev = await run(sse(chunk({ content: 'a' }, null, 'id1'), 5, { id: 'id1', model: 'real', choices: [{ delta: { content: '' } }] }, chunk({ content: 'b' }, 'stop', 'id1'), { id: 'id1', choices: [], usage: { prompt_tokens: 9, completion_tokens: 3, prompt_tokens_details: { cached_tokens: 4 } } }, '[DONE]'));
  assert.deepEqual(ev.map((e) => e.type), ['text', 'text', 'usage', 'done']);
  assert.deepEqual(ev.filter((e) => e.type === 'usage')[0], { type: 'usage', usage: { inputTokens: 5, outputTokens: 3, cacheReadTokens: 4 } });
  const d = done(ev);
  assert.deepEqual([d.id, d.model, d.text, d.finish, d.provider], ['id1', 'real', 'ab', 'stop', 'openai']);
  assert.deepEqual(d.usage, { inputTokens: 5, outputTokens: 3, cacheReadTokens: 4 });
  const noModel = done(await run(sse(chunk({ content: 'a' }, 'stop'), '[DONE]')));
  assert.deepEqual([noModel.model, noModel.id], ['asked', 'c1']);
  const priced = done(await run(sse(chunk({ content: 'a' }, 'stop'), { model: 'm1', choices: [], usage: { prompt_tokens: 1000, completion_tokens: 1000 } }, '[DONE]'), {}, [{ id: 'm1', inputPerMTok: 1, outputPerMTok: 2 }] as never));
  assert.equal(priced.costUsd, 0.003);
  assert.equal(await code(() => run('data: not json\n\n')), 'invalid_response');
  await assert.rejects(run('data: not json\n\n'), /a stream event is not JSON/);
  assert.equal(done(await run(sse(5, 'x', null, chunk({ content: 'z' }, 'stop'), '[DONE]'))).text, 'z', 'events that are not objects are skipped');
  assert.equal(done(await run(sse({ choices: [], x: 1 }, { choices: [null] }, { choices: 'x' }, chunk({ content: 'z' }, 'stop'), '[DONE]'))).text, 'z');
  await assert.rejects(run(sse({ error: { message: `bad ${KEY} here` } })), (e) => e instanceof ProviderError && e.kind === 'server' && !e.message.includes(KEY.slice(0, 8)) && /bad \[redacted\] here/.test(e.message));
  await assert.rejects(run(sse({ error: {} })), (e) => e instanceof ProviderError && e.message === 'the stream failed');
  await assert.rejects(run(sse({ error: { message: 'x'.repeat(500) } })), (e) => e instanceof ProviderError && e.message.length === 300);
  assert.equal(done(await run(sse(chunk({}, 'stop'), '[DONE]'))).finish, 'stop');
  assert.equal(done(await run(sse(chunk({}, 'length'), '[DONE]'))).finish, 'length');
  assert.equal(done(await run(sse(chunk({}, 'strange'), '[DONE]'))).finish, 'stop');
  assert.equal(done(await run(sse({ id: 'c1', choices: [{ delta: 'text' }] }, chunk({ content: 'q' }, 'stop'), '[DONE]'))).text, 'q');
  assert.equal(done(await run(sse(chunk({ content: 'q' }, 'stop'), { usage: null, choices: [] }, '[DONE]'))).usage.inputTokens, 0);
  const tools = await run(sse(
    chunk({ tool_calls: [{ index: 1, function: { name: 'g', arguments: '{"b":' } }, { id: 'fixed', index: 0, function: { name: 'f' } }, 'junk', { function: { name: 'ignored' } }, { index: 'x' }] }),
    chunk({ tool_calls: [{ index: 0, function: { name: 'x', arguments: '{"a":1}' } }, { index: 1, function: { arguments: '2}' } }, { index: 1, function: { name: '', arguments: '' } }] }),
    chunk({}, 'stop'), '[DONE]'));
  const starts = tools.filter((e) => e.type === 'tool_call_start') as Extract<StreamEvent, { type: 'tool_call_start' }>[];
  assert.deepEqual(starts.map((s) => [s.id, s.name]), [['call_1', 'g'], ['fixed', 'f']], 'one start per call, with a default id');
  const deltas = tools.filter((e) => e.type === 'tool_call_delta') as Extract<StreamEvent, { type: 'tool_call_delta' }>[];
  assert.deepEqual(deltas.map((x) => [x.id, x.argumentsDelta]), [['call_1', '{"b":'], ['fixed', '{"a":1}'], ['call_1', '2}']]);
  const end = tools.filter((e) => e.type === 'tool_call_end') as Extract<StreamEvent, { type: 'tool_call_end' }>[];
  assert.deepEqual(end.map((x) => x.call), [{ id: 'call_1', name: 'g', arguments: { b: 2 } }, { id: 'fixed', name: 'fx', arguments: { a: 1 } }]);
  const final = done(tools);
  assert.equal(final.finish, 'tool_calls', 'a stop with tool calls means tool_calls');
  assert.equal(final.toolCalls.length, 2);
  assert.equal(done(await run(sse(chunk({ tool_calls: [{ index: 0, id: 'a', function: { name: 'f', arguments: '{}' } }] }, 'length'), '[DONE]'))).finish, 'length');
  assert.equal(done(await run(sse(chunk({ tool_calls: [{ index: 0, id: 'a', function: { name: 'f', arguments: '{}' } }] }, 'content_filter'), '[DONE]'))).finish, 'content_filter');
  assert.equal(done(await run(sse(chunk({ content: 'x' }, 'stop'), '[DONE]'))).finish, 'stop');
  const big = openAiAdapter({ apiKey: KEY, maxBodyBytes: 20, transport: async () => ({ status: 200, headers: {}, body: chunks(sse(chunk({ tool_calls: [{ index: 0, id: 'a', function: { name: 'f', arguments: 'x'.repeat(21) } }] })), 50) }) });
  await assert.rejects(all(big.stream(req(), 'm', {})), (e) => e instanceof ProviderError && e.kind === 'invalid_response' && /tool arguments are too large/.test(e.message));
  const exact = openAiAdapter({ apiKey: KEY, maxBodyBytes: 20, transport: async () => ({ status: 200, headers: {}, body: chunks(sse(chunk({ tool_calls: [{ index: 0, id: 'a', function: { name: 'f', arguments: 'x'.repeat(20) } }] }, 'stop')), 50) }) });
  assert.equal(done(await all(exact.stream(req(), 'm', {}))).toolCalls[0]!.invalid, 'the arguments are not valid JSON');
});

test('Anthropic streaming: the details of each event', async () => {
  const run = async (events: unknown[], r: Partial<LlmRequest> = {}, models: never[] = []) => all(anthropicAdapter({ apiKey: KEY, models, transport: async () => ({ status: 200, headers: {}, body: chunks(asse(...events), 17) }) }).stream(req(r), 'asked', {}));
  const done = (ev: StreamEvent[]) => (ev.at(-1) as Extract<StreamEvent, { type: 'done' }>).response;
  const full = await run([ANT.start, { type: 'content_block_start', index: 0, content_block: { type: 'text', text: 'start ' } }, ANT.td(0, 'more'), { type: 'ping' }, ANT.end, ANT.stop], {}, [{ id: 'x', inputPerMTok: 1000, outputPerMTok: 1000 }] as never);
  assert.deepEqual(full.filter((e) => e.type === 'text').map((e) => (e as { delta: string }).delta), ['start ', 'more']);
  const d = done(full);
  assert.deepEqual([d.id, d.model, d.text, d.finish, d.provider], ['m1', 'x', 'start more', 'stop', 'anthropic']);
  assert.deepEqual(d.usage, { inputTokens: 5, outputTokens: 7 });
  assert.equal(d.costUsd, 0.012);
  assert.deepEqual(full.filter((e) => e.type === 'usage'), [{ type: 'usage', usage: { inputTokens: 5, outputTokens: 7 } }]);
  const noOut = done(await run([ANT.start, { type: 'message_delta', delta: {} , usage: {} }, ANT.stop]));
  assert.deepEqual(noOut.usage, { inputTokens: 5, outputTokens: 1 }, 'the output count from the start stays when the delta has none');
  assert.equal(noOut.finish, 'stop');
  const cache = done(await run([{ type: 'message_start', message: { id: 'a', usage: { input_tokens: 3, cache_read_input_tokens: 4, cache_creation_input_tokens: 5, output_tokens: 1 } } }, ANT.end, ANT.stop]));
  assert.deepEqual(cache.usage, { inputTokens: 3, outputTokens: 7, cacheReadTokens: 4, cacheWriteTokens: 5 });
  assert.deepEqual([cache.id, cache.model], ['a', 'asked']);
  assert.deepEqual([done(await run([{ type: 'message_start', message: { id: 4, model: 4 } }, ANT.stop])).id, done(await run([{ type: 'message_start', message: 'x' }, ANT.stop])).model], ['', 'asked']);
  for (const [reason, finish] of [['max_tokens', 'length'], ['tool_use', 'tool_calls'], ['refusal', 'content_filter'], ['odd', 'stop']] as const) assert.equal(done(await run([ANT.start, { type: 'message_delta', delta: { stop_reason: reason }, usage: { output_tokens: 1 } }, ANT.stop])).finish, finish, reason);
  assert.equal(done(await run([ANT.start, { type: 'message_delta', delta: { stop_reason: 5 }, usage: {} }, ANT.stop])).finish, 'stop');
  const tools = await run([ANT.start, ANT.text(0), ANT.td(0, 'hi'), ANT.tool(1), ANT.jd(1, '{"a":'), ANT.jd(1, '1}'), { type: 'content_block_delta', index: 1, delta: { type: 'other' } }, { type: 'content_block_delta', index: 0, delta: { type: 'text_delta' } }, ANT.end, ANT.stop]);
  assert.deepEqual(tools.map((e) => e.type), ['text', 'tool_call_start', 'tool_call_delta', 'tool_call_delta', 'usage', 'tool_call_end', 'done']);
  assert.deepEqual(tools[1], { type: 'tool_call_start', id: 't1', name: 'f' });
  assert.deepEqual(tools[2], { type: 'tool_call_delta', id: 't1', argumentsDelta: '{"a":' });
  assert.deepEqual(tools[5], { type: 'tool_call_end', call: { id: 't1', name: 'f', arguments: { a: 1 } } });
  assert.deepEqual(done(tools).message.content, [{ type: 'text', text: 'hi' }, { type: 'tool_call', id: 't1', name: 'f', arguments: { a: 1 } }]);
  assert.equal(await code(() => run([ANT.start, { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 5, name: 'f' } }])), 'invalid_response');
  await assert.rejects(run([ANT.start, { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 5, name: 'f' } }]), /a tool id is not text/);
  await assert.rejects(run([ANT.start, { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'a', name: 5 } }]), /a tool name is not text/);
  await assert.rejects(run([ANT.start, { type: 'content_block_start', index: 0, content_block: 'x' }, ANT.td(0, 'x')].slice(0, 2).concat([{ type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{}' } } as never])), /tool input arrived inside a text block/);
  await assert.rejects(all(anthropicAdapter({ apiKey: KEY, transport: async () => ({ status: 200, headers: {}, body: chunks('data: oops\n\n', 5) }) }).stream(req(), 'm', {})), /a stream event is not JSON/);
  assert.equal(done(await run([5, 'x', ANT.start, ANT.stop])).id, 'm1', 'events that are not objects are skipped');
  const big = anthropicAdapter({ apiKey: KEY, maxBodyBytes: 10, transport: async () => ({ status: 200, headers: {}, body: chunks(asse(ANT.start, ANT.tool(0), ANT.jd(0, 'x'.repeat(11)), ANT.stop), 30) }) });
  await assert.rejects(all(big.stream(req(), 'm', {})), /tool arguments are too large/);
  const exact = anthropicAdapter({ apiKey: KEY, maxBodyBytes: 10, transport: async () => ({ status: 200, headers: {}, body: chunks(asse(ANT.start, ANT.tool(0), ANT.jd(0, 'x'.repeat(10)), ANT.stop), 30) }) });
  assert.equal(done(await all(exact.stream(req(), 'm', {}))).toolCalls[0]!.invalid, 'the arguments are not valid JSON');
});

test('Anthropic streaming with a response schema: the forced tool shows up as text and as the final text, other tools stay tools', async () => {
  const schema = { name: 'out', schema: { type: 'object' } };
  const events = [ANT.start, { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 's', name: STRUCTURED_TOOL, input: {} } }, ANT.jd(0, '{"a":'), ANT.jd(0, '1}'), ANT.tool(1), ANT.jd(1, '{}'), ANT.end, ANT.stop];
  const ev = await all(anthropicAdapter({ apiKey: KEY, transport: async () => ({ status: 200, headers: {}, body: chunks(asse(...events), 19) }) }).stream(req({ responseSchema: schema, tools: [TOOL] }), 'm', {}));
  assert.deepEqual(ev.map((e) => e.type), ['text', 'text', 'tool_call_start', 'tool_call_delta', 'usage', 'tool_call_end', 'done']);
  assert.deepEqual(ev.filter((e) => e.type === 'text').map((e) => (e as { delta: string }).delta), ['{"a":', '1}']);
  assert.deepEqual((ev.find((e) => e.type === 'tool_call_start') as { id: string }).id, 't1');
  const d = (ev.at(-1) as Extract<StreamEvent, { type: 'done' }>).response;
  assert.equal(d.text, '{"a":1}');
  assert.deepEqual(d.toolCalls.map((c) => c.name), ['f']);
  const alone = await all(anthropicAdapter({ apiKey: KEY, transport: async () => ({ status: 200, headers: {}, body: chunks(asse(...events.slice(0, 4), ANT.end, ANT.stop), 19) }) }).stream(req({ responseSchema: schema }), 'm', {}));
  const d2 = (alone.at(-1) as Extract<StreamEvent, { type: 'done' }>).response;
  assert.deepEqual([d2.text, d2.toolCalls, d2.finish], ['{"a":1}', [], 'stop']);
  assert.ok(!alone.some((e) => e.type === 'tool_call_start' || e.type === 'tool_call_end'));
  const plain = await all(anthropicAdapter({ apiKey: KEY, transport: async () => ({ status: 200, headers: {}, body: chunks(asse(...events.slice(0, 4), ANT.end, ANT.stop), 19) }) }).stream(req({ tools: [TOOL] }), 'm', {}));
  assert.ok(plain.some((e) => e.type === 'tool_call_start'), 'without a response schema it is an ordinary tool');
});

test('Anthropic stream errors: every type has its kind, and the key is scrubbed', async () => {
  const kind = async (type: unknown, message?: unknown) => {
    const err = await all(anthropicAdapter({ apiKey: KEY, transport: async () => ({ status: 200, headers: {}, body: chunks(asse(ANT.start, { type: 'error', error: { type, message } }), 9) }) }).stream(req(), 'm', {})).catch((e: unknown) => e);
    return err as ProviderError;
  };
  assert.deepEqual([(await kind('overloaded_error', 'x')).kind, (await kind('rate_limit_error', 'x')).kind, (await kind('authentication_error', 'x')).kind, (await kind('invalid_request_error', 'x')).kind, (await kind('api_error', 'x')).kind, (await kind(undefined, 'x')).kind], ['overloaded', 'rate_limit', 'auth', 'bad_request', 'server', 'server']);
  assert.equal((await kind('api_error', undefined)).message, 'the stream failed');
  assert.equal((await kind('api_error', `leak ${KEY} end`)).message, 'leak [redacted] end');
  assert.equal((await kind('api_error', 'x'.repeat(400))).message.length, 300);
  const noObj = await all(anthropicAdapter({ apiKey: KEY, transport: async () => ({ status: 200, headers: {}, body: chunks(asse(ANT.start, { type: 'error', error: 'bad' }), 9) }) }).stream(req(), 'm', {})).catch((e: unknown) => e);
  assert.ok(noObj instanceof ProviderError && noObj.kind === 'server' && noObj.message === 'the stream failed');
});

test('the twin: construction, scripts, usage estimates and the exact events of a stream', async () => {
  assert.throws(() => new TwinProvider('t', ['x'], { chunkSize: 0 }), (e) => e instanceof RangeError && e.message === 'chunkSize must be at least 1');
  assert.doesNotThrow(() => new TwinProvider('t', ['x'], { chunkSize: 1 }));
  const t = new TwinProvider('t', ['one']);
  await t.complete(req(), 'm', {});
  await assert.rejects(t.complete(req(), 'm', {}), (e) => e instanceof ProviderError && e.kind === 'server' && e.message === 'the twin has no reply for call 2');
  const ac = new AbortController();
  ac.abort();
  const calls = new TwinProvider('t', ['one', 'two']);
  await assert.rejects(calls.complete(req(), 'm', { signal: ac.signal }), (e) => e instanceof ProviderError && e.kind === 'aborted' && e.message === 'the call was cancelled');
  assert.equal(calls.calls.length, 0, 'a cancelled call is not recorded');
  assert.deepEqual(await new TwinProvider('t', (r, i) => `call ${i} of ${r.messages.length}`).complete(req(), 'm', {}).then((r) => r.text), 'call 0 of 1');
  const f = new TwinProvider('t', (_r, i) => (i === 0 ? new ProviderError('timeout', 'slow') : i === 1 ? { failWith: new ProviderError('overloaded', 'x') } : 'ok'));
  assert.equal(await code(() => f.complete(req(), 'm', {})), 'timeout');
  assert.equal(await code(() => f.complete(req(), 'm', {})), 'overloaded');
  assert.equal((await f.complete(req(), 'm', {})).text, 'ok');
  const est = await new TwinProvider('t', [{ text: 'abcdefgh', toolCalls: [{ name: 'f', arguments: { k: 'v' } }] }]).complete(req({ system: 'sysx', messages: [user('abcdefgh'), A([{ type: 'text', text: 'abcd' }, TC('c', 'f')]), U([TR('c')])] }), 'm', {});
  const inText = ['sysx', 'abcdefgh', 'abcd', '{}', 'r'].join('\n');
  assert.equal(est.usage.inputTokens, estimateTokens(inText));
  assert.equal(est.usage.outputTokens, estimateTokens('abcdefgh{"k":"v"}'));
  assert.deepEqual(est.toolCalls[0], { id: 'twin_0_0', name: 'f', arguments: { k: 'v' } });
  assert.equal(est.id, 'twin_0');
  assert.equal(est.finish, 'tool_calls');
  const nosys = await new TwinProvider('t', ['x']).complete(req({ messages: [user('abcdefgh')] }), 'm', {});
  assert.equal(nosys.usage.inputTokens, estimateTokens('\nabcdefgh'));
  const given = await new TwinProvider('t', [{ text: 'x', usage: { cacheReadTokens: 3, inputTokens: 0, outputTokens: 0 }, finish: 'length', toolCalls: [{ name: 'f', arguments: {}, id: 'mine' }] }]).complete(req(), 'm', {});
  assert.deepEqual([given.usage, given.finish, given.toolCalls[0]!.id], [{ inputTokens: 0, outputTokens: 0, cacheReadTokens: 3 }, 'length', 'mine']);
  assert.ok(!('cacheReadTokens' in (await new TwinProvider('t', [{ text: 'x', usage: { cacheReadTokens: 0 } }]).complete(req(), 'm', {})).usage));
  assert.equal((await new TwinProvider('t', [{}]).complete(req(), 'm', {})).text, '');
  assert.deepEqual((await new TwinProvider('t', [{}]).complete(req(), 'm', {})).message.content, [{ type: 'text', text: '' }]);
  const priced = await new TwinProvider('t', [{ text: 'x', usage: { inputTokens: 1e6, outputTokens: 0 } }], { models: [{ id: 'm', inputPerMTok: 2, outputPerMTok: 1 }] }).complete(req(), 'm', {});
  assert.equal(priced.costUsd, 2);
  const ev = await all(new TwinProvider('t', [{ text: 'abcde', toolCalls: [{ name: 'f', arguments: { a: 1 } }], usage: { inputTokens: 1, outputTokens: 2 } }], { chunkSize: 4 }).stream(req(), 'm', {}));
  assert.deepEqual(ev.slice(0, 7), [
    { type: 'text', delta: 'abcd' }, { type: 'text', delta: 'e' }, { type: 'tool_call_start', id: 'twin_0_0', name: 'f' },
    { type: 'tool_call_delta', id: 'twin_0_0', argumentsDelta: '{"a"' }, { type: 'tool_call_delta', id: 'twin_0_0', argumentsDelta: ':1}' },
    { type: 'tool_call_end', call: { id: 'twin_0_0', name: 'f', arguments: { a: 1 } } }, { type: 'usage', usage: { inputTokens: 1, outputTokens: 2 } },
  ]);
  assert.equal(ev.length, 8);
  assert.equal(ev[7]!.type, 'done');
  const exact = await all(new TwinProvider('t', [{ text: 'abcd', toolCalls: [{ name: 'f', arguments: { a: 1 } }] }], { chunkSize: 4 }).stream(req(), 'm', {}));
  assert.deepEqual(exact.map((e) => e.type), ['text', 'tool_call_start', 'tool_call_delta', 'tool_call_delta', 'tool_call_end', 'usage', 'done']);
  assert.deepEqual(exact.filter((e) => e.type === 'tool_call_delta').map((e) => (e as { argumentsDelta: string }).argumentsDelta), ['{"a"', ':1}']);
});

test('the twin: a stream that fails after a number of events, and a stream that is cancelled', async () => {
  const collect = async (r: ConstructorParameters<typeof TwinProvider>[1], o: ConstructorParameters<typeof TwinProvider>[2], signal?: AbortSignal) => {
    const got: StreamEvent[] = [];
    let err: unknown;
    try { for await (const e of new TwinProvider('t', r, o).stream(req(), 'm', signal ? { signal } : {})) got.push(e); } catch (e) { err = e; }
    return { got, err };
  };
  for (const n of [0, 1, 2, 3]) {
    const r = await collect([{ text: 'abcdefgh', failAfterEvents: n }], { chunkSize: 4 });
    assert.equal(r.got.length, n, `n=${n}`);
    assert.ok(r.err instanceof ProviderError && r.err.kind === 'network' && r.err.message === 'the twin dropped the stream', `n=${n}`);
  }
  const tools = await collect([{ text: '', toolCalls: [{ name: 'f', arguments: { a: 1 } }], failAfterEvents: 1 }], { chunkSize: 4 });
  assert.deepEqual(tools.got.map((e) => e.type), ['tool_call_start']);
  const mid = await collect([{ text: '', toolCalls: [{ name: 'f', arguments: { a: 1 } }], failAfterEvents: 3 }], { chunkSize: 4 });
  assert.deepEqual(mid.got.map((e) => e.type), ['tool_call_start', 'tool_call_delta', 'tool_call_delta']);
  const own = await collect([{ text: 'abcd', failAfterEvents: 1, failWith: new ProviderError('overloaded', 'mine') }], { chunkSize: 4 });
  assert.ok(own.err instanceof ProviderError && own.err.kind === 'overloaded' && own.err.message === 'mine');
  const atEnd = await collect([{ text: 'abcd', failAfterEvents: 2 }], { chunkSize: 4 });
  assert.deepEqual(atEnd.got.map((e) => e.type), ['text', 'usage']);
  const lastGap = await collect([{ text: 'abcd', failAfterEvents: 3 }], { chunkSize: 4 });
  assert.deepEqual([lastGap.got.length, lastGap.err], [3, undefined], 'a limit past the last event never fires');
  assert.ok(atEnd.err instanceof ProviderError && atEnd.err.kind === 'network', 'the drop comes before the final response');
  const never = await collect([{ text: 'abcd', failAfterEvents: 50 }], { chunkSize: 4 });
  assert.deepEqual([never.got.length, never.err], [3, undefined]);
  const overflow = await collect([{ text: 'abcdefgh', failAfterEvents: 3 }], { chunkSize: 4 });
  assert.deepEqual([overflow.got.length, overflow.err instanceof ProviderError], [3, true]);
  const ac = new AbortController();
  const t = new TwinProvider('t', [{ text: 'abcdefgh' }], { chunkSize: 4 });
  const got: string[] = [];
  await assert.rejects((async () => { for await (const e of t.stream(req(), 'm', { signal: ac.signal })) { got.push(e.type); ac.abort(); } })(), (e) => e instanceof ProviderError && e.kind === 'aborted' && e.message === 'the call was cancelled');
  assert.deepEqual(got, ['text']);
  const pre = new AbortController();
  pre.abort();
  await assert.rejects(all(new TwinProvider('t', ['x']).stream(req(), 'm', { signal: pre.signal })), (e) => e instanceof ProviderError && e.kind === 'aborted');
  assert.equal((await collect([{ text: '' }], {})).got.length, 2, 'no text means a usage event and the end');
});

test('client: setup mistakes are named', () => {
  const t = new TwinProvider('a', ['x']);
  const mk = (o: Record<string, unknown>) => () => new LlmClient({ providers: [t], now: () => new Date(0), ...o });
  assert.throws(() => new LlmClient({ providers: [t, new TwinProvider('a', ['y'])], now: () => new Date(0) }), (e) => e instanceof InvalidRequest && e.message === 'two providers are named a');
  assert.throws(mk({ routes: { r: [] } }), (e) => e instanceof InvalidRequest && e.message === 'the route r has no targets');
  assert.throws(mk({ routes: { r: [{ provider: 'a', model: 'x' }, { provider: 'zzz', model: 'x' }] } }), (e) => e instanceof InvalidRequest && e.message === 'the route r names the unknown provider zzz');
  assert.doesNotThrow(mk({ routes: { r: [{ provider: 'a', model: 'x' }] }, models: [{ provider: 'a', id: 'x', inputPerMTok: 1, outputPerMTok: 1 }] }));
});

test('client: a model name is a route, or provider/model; anything else is refused with its name', async () => {
  const a = new TwinProvider('a', ['x'], { repeatLast: true });
  const b = new TwinProvider('b', ['y'], { repeatLast: true });
  const c = new LlmClient({ providers: [a, b], now: () => new Date(0), routes: { fast: [{ provider: 'b', model: 'small' }], 'a/odd': [{ provider: 'a', model: 'routed' }] } });
  await c.complete(req({ model: 'fast' }));
  assert.deepEqual([b.calls[0]!.model, a.calls.length], ['small', 0]);
  await c.complete(req({ model: 'a/some/model:v1' }));
  assert.equal(a.calls[0]!.model, 'some/model:v1', 'only the first slash splits');
  await c.complete(req({ model: 'a/odd' }));
  assert.equal(a.calls[1]!.model, 'routed', 'a route wins over provider/model');
  await c.complete(req({ model: 'a/' }));
  assert.equal(a.calls[2]!.model, '');
  const err = (m: string) => c.complete(req({ model: m })).catch((e: unknown) => e);
  for (const m of ['nope', '/a', 'zzz/model', 'toString', '__proto__', 'constructor']) {
    const e = await err(m);
    assert.ok(e instanceof InvalidRequest && e.message === `there is no model or route called "${m}"`, `${m}: ${(e as Error).message}`);
  }
  assert.equal(((await err('q'.repeat(200))) as Error).message, `there is no model or route called "${'q'.repeat(80)}"`);
  assert.equal(await code(() => new LlmClient({ providers: [a], now: () => new Date(0) }).complete(req({ model: 'toString' }))), 'other:InvalidRequest');
});

test('client: the spend limit and the meter budget are checked before each call, with their messages', async () => {
  const a = new TwinProvider('a', [{ text: 'x', usage: { inputTokens: 1000, outputTokens: 500 } }], { repeatLast: true });
  const { c } = clientFor([a], { budgetUsd: 0.0105 });
  await c.complete(req());
  await assert.rejects(c.complete(req()), (e) => e instanceof ProviderError && e.kind === 'budget' && e.message === 'the spend limit of $0.0105 has been reached', 'spending exactly the limit stops further calls');
  const zero = clientFor([new TwinProvider('a', ['x'])], { budgetUsd: 0 });
  await assert.rejects(zero.c.complete(req()), (e) => e instanceof ProviderError && e.kind === 'budget');
  const under = clientFor([a], { budgetUsd: 0.0106 });
  await under.c.complete(req());
  assert.equal((await under.c.complete(req())).text, 'x', 'just under the limit still allows one more');
  const meter = new Meter(meterRates(MODELS), [{ name: 'chat', cents: 1, feature: 'chat', tenant: 'acme', hard: true }]);
  const m = clientFor([new TwinProvider('a', [{ text: 'x', usage: { inputTokens: 1000, outputTokens: 500 } }], { repeatLast: true })], { meter });
  await m.c.complete(req({ feature: 'chat', tenant: 'acme' }));
  await assert.rejects(m.c.complete(req({ feature: 'chat', tenant: 'acme' })), (e) => e instanceof ProviderError && e.kind === 'budget' && e.message === 'the budget for chat is spent');
  assert.equal((await m.c.complete(req({ feature: 'chat', tenant: 'other' }))).text, 'x', 'another tenant has its own budget');
  assert.equal((await m.c.complete(req({ feature: 'chat' }))).text, 'x', 'no tenant means the default one');
  const dm = new Meter(meterRates(MODELS), [{ name: 'd', cents: 1, feature: 'chat', tenant: 'default', hard: true }]);
  const d = clientFor([new TwinProvider('a', [{ text: 'x', usage: { inputTokens: 1000, outputTokens: 500 } }], { repeatLast: true })], { meter: dm });
  await d.c.complete(req({ feature: 'chat' }));
  assert.equal(await code(() => d.c.complete(req({ feature: 'chat' }))), 'budget');
  assert.equal(dm.spent('2024-05', { feature: 'chat', tenant: 'default' }), 1.05);
  const none = clientFor([new TwinProvider('a', ['x'], { repeatLast: true })], { meter: dm });
  await none.c.complete(req());
  assert.equal(dm.spent('2024-05', { feature: 'llm', tenant: 'default' }), 0, 'a call with no feature is metered under "llm" without cost rates for the twin model');
});

test('client: the meter is fed input (with cache tokens) and output units under the model the call used', async () => {
  const seen: { meter: string; units: number; feature: string; tenant: string }[] = [];
  const meter = { allowed: () => true, record: (u: { meter: string; units: number; feature: string; tenant: string }) => { seen.push(u); } } as unknown as Meter;
  const a = new TwinProvider('a', [{ text: 'x', usage: { inputTokens: 100, outputTokens: 40, cacheReadTokens: 10 } }]);
  const { c } = clientFor([a], { meter });
  await c.complete(req({ feature: 'f', tenant: 't' }));
  assert.deepEqual(seen.map((s) => [s.meter, s.units, s.feature, s.tenant]), [['llm.big.input', 110, 'f', 't'], ['llm.big.output', 40, 'f', 't']]);
  seen.length = 0;
  await clientFor([new TwinProvider('a', ['x'])], { meter }).c.complete(req());
  assert.deepEqual(seen.map((s) => [s.feature, s.tenant]), [['llm', 'default'], ['llm', 'default']]);
  const failing = { allowed: () => true, record: () => { throw new Error('meter down'); } } as unknown as Meter;
  const f = clientFor([new TwinProvider('a', ['x'])], { meter: failing });
  assert.equal((await f.c.complete(req())).text, 'x');
  assert.equal(f.c.meterFailures, 1);
  const noMeter = clientFor([new TwinProvider('a', ['x'])]);
  assert.equal((await noMeter.c.complete(req())).text, 'x');
  assert.equal(noMeter.c.meterFailures, 0);
});

test('client: errors thrown by providers are classified, scrubbed and recorded; records are kept up to a limit', async () => {
  const raising = (e: unknown) => { const t = new TwinProvider('a', ['x']); t.complete = async () => { throw e; }; return t; };
  const run = (e: unknown, o: Record<string, unknown> = {}) => clientFor([raising(e)], { attempts: 1, ...o }).c.complete(req()).then(() => { throw new Error('expected a failure'); }, (x: unknown) => x as ProviderError);
  const plain = await run(new Error(`oops ${KEY} ${'z'.repeat(400)}`), { secrets: [KEY] });
  assert.ok(plain.kind === 'network' && plain.message.length === 300 && !plain.message.includes(KEY.slice(0, 6)));
  assert.equal((await run('just text')).message, 'just text');
  assert.equal((await run(new Error(`k ${KEY}`))).message, `k ${KEY}`.replace(KEY, '[redacted]'), 'sk- keys are scrubbed even when not configured');
  assert.equal((await run(7)).message, '7');
  const slow = await run(new TimedOut(1234));
  assert.deepEqual([slow.kind, slow.message], ['timeout', 'no answer within 1234 ms']);
  const open = await run(new BreakerOpen(0));
  assert.deepEqual([open.kind, open.message], ['overloaded', 'this model keeps failing; it is not being called for now']);
  const keep = clientFor([new TwinProvider('a', [new ProviderError('server', 'x')], { repeatLast: true })], { attempts: 5, keep: 3 });
  await keep.c.complete(req()).catch(() => undefined);
  assert.equal(keep.c.errors().length, 3);
  const two = clientFor([new TwinProvider('a', [new ProviderError('server', 'x')], { repeatLast: true })], { attempts: 2, keep: 2 });
  await two.c.complete(req()).catch(() => undefined);
  assert.equal(two.c.errors().length, 2, 'exactly the limit is kept');
  const longMsg = clientFor([new TwinProvider('a', [new ProviderError('bad_request', 'm'.repeat(500))])], { attempts: 1 });
  await longMsg.c.complete(req()).catch(() => undefined);
  assert.equal(longMsg.c.errors()[0]!.message.length, 300);
  assert.deepEqual(Object.keys(longMsg.c.errors()[0]!).sort(), ['at', 'kind', 'message', 'model', 'provider']);
  const rec = clientFor([new TwinProvider('a', ['x'], { repeatLast: true })], { keep: 2 });
  for (let i = 0; i < 4; i++) await rec.c.complete(req());
  assert.equal(rec.c.usage().length, 2);
  const one = clientFor([new TwinProvider('a', ['x'], { repeatLast: true })], { keep: 1 });
  await one.c.complete(req());
  assert.equal(one.c.usage().length, 1);
  await one.c.complete(req());
  assert.equal(one.c.usage().length, 1);
  assert.equal(one.c.spentUsd >= 0, true);
});

test('client: retry timing, attempt limits and the Retry-After ceiling', async () => {
  const mk = (err: ProviderError, o: Record<string, unknown> = {}) => { const t = new TwinProvider('a', [err], { repeatLast: true }); return { t, ...clientFor([t], { baseMs: 100, maxMs: 1000, ...o }) }; };
  const a = mk(new ProviderError('server', 'x'), { attempts: 4 });
  await a.c.complete(req()).catch(() => undefined);
  assert.equal(a.t.calls.length, 4);
  assert.deepEqual(a.sleeps, [50, 100, 200], 'full jitter at half: base * 2^attempt, no sleep after the last try');
  const capped = mk(new ProviderError('server', 'x'), { attempts: 6, baseMs: 1000, maxMs: 1500 });
  await capped.c.complete(req()).catch(() => undefined);
  assert.deepEqual(capped.sleeps, [500, 750, 750, 750, 750]);
  const exact = mk(new ProviderError('rate_limit', 'x', { retryAfterMs: 30_000 }), { attempts: 2 });
  await exact.c.complete(req()).catch(() => undefined);
  assert.equal(exact.t.calls.length, 2, 'a Retry-After equal to the ceiling is waited for');
  assert.deepEqual(exact.sleeps, [30_000]);
  const over = mk(new ProviderError('rate_limit', 'x', { retryAfterMs: 30_001 }), { attempts: 3 });
  await over.c.complete(req()).catch(() => undefined);
  assert.equal(over.t.calls.length, 1, 'a longer one is not waited for');
  assert.deepEqual(over.sleeps, []);
  const custom = mk(new ProviderError('rate_limit', 'x', { retryAfterMs: 500 }), { attempts: 2, maxRetryAfterMs: 499 });
  await custom.c.complete(req()).catch(() => undefined);
  assert.equal(custom.t.calls.length, 1);
  const shorter = mk(new ProviderError('rate_limit', 'x', { retryAfterMs: 10 }), { attempts: 2 });
  await shorter.c.complete(req()).catch(() => undefined);
  assert.deepEqual(shorter.sleeps, [50], 'the longer of the jitter and the Retry-After');
  const once = mk(new ProviderError('server', 'x'), { attempts: 1 });
  await once.c.complete(req()).catch(() => undefined);
  assert.equal(once.t.calls.length, 1);
  for (const kind of ['auth', 'bad_request', 'content_filter', 'invalid_response', 'budget', 'aborted'] as const) {
    const n = mk(new ProviderError(kind, 'x'), { attempts: 3 });
    await n.c.complete(req()).catch(() => undefined);
    assert.equal(n.t.calls.length, 1, `${kind} is not retried`);
  }
  for (const kind of ['rate_limit', 'overloaded', 'timeout', 'server', 'network'] as const) {
    const n = mk(new ProviderError(kind, 'x'), { attempts: 2 });
    await n.c.complete(req()).catch(() => undefined);
    assert.equal(n.t.calls.length, 2, `${kind} is retried`);
    assert.equal(new ProviderError(kind, 'x').retryable, true);
  }
  for (const kind of ['auth', 'bad_request', 'content_filter', 'invalid_response', 'budget', 'aborted'] as const) assert.equal(new ProviderError(kind, 'x').retryable, false);
  assert.equal(new ProviderError('server', 'x').retryAfterMs, undefined);
});

test('client: which failures move on to the next model, and what is thrown when every model fails', async () => {
  const outcome = async (kind: ProviderError['kind']) => {
    const a = new TwinProvider('a', [new ProviderError(kind, 'first')], { repeatLast: true });
    const b = new TwinProvider('b', ['second']);
    const { c } = clientFor([a, b], { attempts: 1 });
    const r = await c.complete(req()).catch((e: unknown) => e as ProviderError);
    return r instanceof ProviderError ? `${r.kind}:${r.message}` : r.text;
  };
  for (const kind of ['rate_limit', 'overloaded', 'timeout', 'server', 'network', 'auth', 'invalid_response'] as const) assert.equal(await outcome(kind), 'second', kind);
  for (const kind of ['bad_request', 'content_filter', 'budget', 'aborted'] as const) assert.equal(await outcome(kind), `${kind}:first`, kind);
  const a = new TwinProvider('a', [new ProviderError('server', 'A failed')], { repeatLast: true });
  const b = new TwinProvider('b', [new ProviderError('overloaded', 'B failed')], { repeatLast: true });
  const { c } = clientFor([a, b], { attempts: 2 });
  await assert.rejects(c.complete(req()), (e) => e instanceof ProviderError && e.kind === 'overloaded' && e.message === 'B failed');
  assert.deepEqual([a.calls.length, b.calls.length], [2, 2]);
  const rec = clientFor([new TwinProvider('a', ['ok']), new TwinProvider('b', ['ok'])], {});
  const r = await rec.c.complete(req());
  assert.deepEqual(rec.c.usage()[0]!.fellBackFrom, []);
  assert.equal(r.provider, 'a');
});

test('client: usage records carry the model that answered, the latency, and the route', async () => {
  let now = Date.parse('2024-05-01T00:00:00Z');
  const t = new TwinProvider('a', ['x']);
  t.complete = async (rq, model) => { now += 250; return { ...(await new TwinProvider('a', ['x']).complete(rq, model, {})), model: 'actual-model' }; };
  const c = new LlmClient({ providers: [t], now: () => new Date(now), routes: { m: [{ provider: 'a', model: 'asked' }] } });
  await c.complete(req());
  assert.deepEqual([c.usage()[0]!.model, c.usage()[0]!.latencyMs, c.usage()[0]!.route, c.usage()[0]!.provider], ['actual-model', 250, 'm', 'a']);
  const blank = new TwinProvider('a', ['x']);
  const orig = blank.complete.bind(blank);
  blank.complete = async (rq, model, ctx) => ({ ...(await orig(rq, model, ctx)), model: '' });
  const c2 = new LlmClient({ providers: [blank], now: () => new Date(0), routes: { m: [{ provider: 'a', model: 'asked' }] } });
  await c2.complete(req());
  assert.equal(c2.usage()[0]!.model, 'asked');
  let clock = 1000;
  const back = new TwinProvider('a', ['x']);
  const o2 = back.complete.bind(back);
  back.complete = async (rq, model, ctx) => { clock -= 500; return o2(rq, model, ctx); };
  const c3 = new LlmClient({ providers: [back], now: () => new Date(clock) });
  await c3.complete(req({ model: 'a/x' }));
  assert.equal(c3.usage()[0]!.latencyMs, 0, 'a clock that runs backwards gives 0, not a negative');
  const prices = new LlmClient({ providers: [new TwinProvider('a', [{ text: 'x', usage: { inputTokens: 1e6, outputTokens: 0 } }])], now: () => new Date(0), models: [{ provider: 'a', id: 'x', inputPerMTok: 4, outputPerMTok: 1 }] });
  const r = await prices.complete(req({ model: 'a/x' }));
  assert.deepEqual([r.costUsd, prices.spentUsd, prices.usage()[0]!.costUsd], [4, 4, 4]);
  const unpriced = new LlmClient({ providers: [new TwinProvider('a', [{ text: 'x', usage: { inputTokens: 1e6, outputTokens: 0 } }], { models: [{ id: 'x', inputPerMTok: 3, outputPerMTok: 0 }] })], now: () => new Date(0) });
  assert.equal((await unpriced.complete(req({ model: 'a/x' }))).costUsd, 3, 'with no client price the provider\'s own cost stands');
});

test('client: the caller\'s signal reaches the provider and ends the call without a retry', async () => {
  const seen: (AbortSignal | undefined)[] = [];
  const t = new TwinProvider('a', ['x']);
  t.complete = async (_r, _m, ctx) => { seen.push(ctx.signal); return new TwinProvider('a', ['x']).complete(req(), 'm', {}); };
  const c = new LlmClient({ providers: [t], now: () => new Date(0) });
  const ac = new AbortController();
  await c.complete(req({ model: 'a/x' }), { signal: ac.signal });
  assert.ok(seen[0] !== undefined && seen[0] !== ac.signal && !seen[0].aborted);
  const hang = new TwinProvider('a', ['x']);
  const seenSignals: AbortSignal[] = [];
  hang.complete = (_r, _m, ctx) => new Promise((_res, rej) => { seenSignals.push(ctx.signal!); ctx.signal!.addEventListener('abort', () => rej(new Error('stopped'))); });
  const c2 = new LlmClient({ providers: [hang], now: () => new Date(0), timeoutMs: 5000 });
  const ctl = new AbortController();
  const p = c2.complete(req({ model: 'a/x' }), { signal: ctl.signal });
  setTimeout(() => ctl.abort(), 10);
  await assert.rejects(p, (e) => e instanceof ProviderError && e.kind === 'aborted' && e.message === 'the call was cancelled');
  assert.equal(seenSignals.length, 1);
  assert.equal(seenSignals[0]!.aborted, true, 'the outer cancel reached the provider');
  const pre = new AbortController();
  pre.abort();
  await assert.rejects(c2.complete(req({ model: 'a/x' }), { signal: pre.signal }), (e) => e instanceof ProviderError && e.kind === 'aborted' && e.message === 'the call was cancelled');
  assert.equal(seenSignals.length, 1, 'a call cancelled before it starts never reaches the provider');
  await assert.rejects(all(c2.stream(req({ model: 'a/x' }), { signal: pre.signal })), (e) => e instanceof ProviderError && e.kind === 'aborted' && e.message === 'the call was cancelled');
});

test('client: a call that gets no answer in time times out with the limit named, and the provider is told to stop', async () => {
  let told = false;
  const hang = new TwinProvider('a', ['x']);
  hang.complete = (_r, _m, ctx) => new Promise((_res, rej) => { ctx.signal!.addEventListener('abort', () => { told = true; rej(new Error('late failure')); }); });
  const c = new LlmClient({ providers: [hang], now: () => new Date(0), timeoutMs: 15, attempts: 1 });
  await assert.rejects(c.complete(req({ model: 'a/x' })), (e) => e instanceof ProviderError && e.kind === 'timeout' && e.message === 'no answer within 15 ms');
  assert.equal(told, true);
  const defaults = new LlmClient({ providers: [new TwinProvider('a', ['ok'])], now: () => new Date(0) });
  assert.equal((await defaults.complete(req({ model: 'a/x' }))).text, 'ok');
  const t0 = Date.now();
  const real = new LlmClient({ providers: [Object.assign(new TwinProvider('a', [new ProviderError('server', 'x'), 'fine']), {})], now: () => new Date(), baseMs: 40, maxMs: 40, random: () => 0.99 });
  assert.equal((await real.complete(req({ model: 'a/x' }))).text, 'fine');
  assert.ok(Date.now() - t0 >= 30, 'with no sleep given it really waits');
});

test('client: a failing model trips its own breaker, not another model\'s', async () => {
  const a = new TwinProvider('a', [new ProviderError('server', 'down')], { repeatLast: true });
  const b = new TwinProvider('b', ['fine'], { repeatLast: true });
  const { c } = clientFor([a, b], { attempts: 1, breaker: { threshold: 2, coolDownMs: 60_000 } });
  await c.complete(req());
  await c.complete(req());
  const before = a.calls.length;
  await c.complete(req());
  assert.equal(a.calls.length, before, 'the open breaker keeps a from being called');
  assert.equal(b.calls.length, 3);
  assert.equal(c.errors().filter((e) => e.provider === 'a').length, 2, 'a skipped call is not an error of the provider');
  assert.equal(c.usage().at(-1)!.fellBackFrom.join(), 'a/big');
  const only = clientFor([a], { attempts: 3, breaker: { threshold: 1, coolDownMs: 1000 } });
  const e = await only.c.complete(req()).catch((x: unknown) => x as ProviderError);
  assert.equal(only.c ? a.calls.length - before : 0, 1, 'an open breaker is not retried');
  assert.ok(e instanceof ProviderError);
});

test('firstJsonObject: the first object in prose, preferring a fenced block, the widest span that parses, never a list', () => {
  assert.deepEqual(firstJsonObject('text {"a": {"b": 1}} trailing } brace'), { a: { b: 1 } });
  assert.deepEqual(firstJsonObject('{"a":1}'), { a: 1 });
  assert.deepEqual(firstJsonObject('first {"a":1} then ```json\n{"b":2}\n```'), { b: 2 }, 'a fenced block comes first');
  assert.deepEqual(firstJsonObject('first {"a":1} then ```{"b":2}```'), { b: 2 }, 'with no tag and no space');
  assert.deepEqual(firstJsonObject('```json\n[1]\n``` but {"c":3}'), { c: 3 }, 'a fence with no object falls back to the text');
  assert.deepEqual(firstJsonObject('{"a":1} and {"b":2}'), { a: 1 }, 'the first object, not a span across both');
  assert.deepEqual(firstJsonObject('{"a":{"b":1}}'), { a: { b: 1 } }, 'the widest span: the outer object, not the inner');
  assert.equal(firstJsonObject('[1,2]'), undefined);
  assert.equal(firstJsonObject('no braces'), undefined);
  assert.equal(firstJsonObject('} only {'), undefined);
  assert.equal(firstJsonObject('x}'), undefined);
  assert.equal(firstJsonObject('{"a":}'), undefined);
  assert.equal(firstJsonObject(''), undefined);
  assert.deepEqual(firstJsonObject('[{"a":1}]'), { a: 1 }, 'an object inside a list is still the first object');
  assert.deepEqual(firstJsonObject(`{"a":1}${'x'.repeat(200_000)}}`), { a: 1 }, 'only the places a "}" stands are tried, so a long reply stays quick');
  const safe = firstJsonObject('{"__proto__":{"polluted":1},"a":1}')!;
  assert.deepEqual(Object.keys(safe), ['a']);
  assert.equal(({} as Record<string, unknown>)['polluted'], undefined);
});

test('firstJsonObject stays linear on adversarial braces (many } or many {)', () => {
  const t0 = performance.now();
  assert.equal(firstJsonObject(`{"a":${'}'.repeat(40_000)}`), undefined);
  assert.deepEqual(firstJsonObject(`${'{'.repeat(20_000)}{"b":2}`), { b: 2 });
  const ms = performance.now() - t0;
  assert.ok(ms < 250, `expected linear time (< 250 ms), took ${ms.toFixed(1)} ms`);
});
