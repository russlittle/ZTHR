/**
 * The agent API served through the mcp block: the role's tools listed with their hints, the guide as a resource,
 * refusals as structured error results, and every call recorded in the ledger, even one the server turns away.
 */
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { PROTOCOLS, server } from '../src/agents/mcp.ts';
import { ledgerOf, logEntries } from '../src/agents/ledger.ts';
import type { Context } from '../src/agents/tools.ts';
import { init } from '../src/workspace.ts';

const fixture = (n: string) => new URL(`fixtures/${n}`, import.meta.url).pathname;
const me = { who: 'b1', can: () => true };

function session(): Context {
  const ws = mkdtempSync(join(tmpdir(), 'zthr-mcp-'));
  init(ws, [fixture('rough.md')]);
  return { workspace: ws, ledger: ledgerOf(ws, () => '2026-11-30T12:00:00.000Z', undefined), session: { role: 'builder', family: 'anthropic', agent: 'b1' } };
}

test('initialize: the protocol the client asked for when spoken, the session in the instructions, tools and resources', async () => {
  const c = session();
  const s = server(c);
  const r = (await s.handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } }, me))!.result as Record<string, unknown>;
  assert.equal(r['protocolVersion'], '2025-11-25');
  assert.deepEqual(r['capabilities'], { tools: { listChanged: false }, resources: { listChanged: false } });
  assert.deepEqual(r['serverInfo'], { name: 'zthr-factory', title: 'ZTHR factory', version: '1.0.0' });
  assert.match(String(r['instructions']), /^You are the builder \(anthropic, b1\)\. .* Read zthr:\/\/guide, or call guide, before anything else\./);
  const old = (await s.handle({ jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '2024-01-01' } }, me))!.result as Record<string, unknown>;
  assert.equal(old['protocolVersion'], PROTOCOLS[0]);
});

test('tools/list offers the role’s tools only, each with its next step and the hints a client reads', async () => {
  const s = server(session());
  const tools = ((await s.handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, me))!.result as { tools: { name: string; title: string; description: string; annotations: Record<string, boolean> }[] }).tools;
  const names = tools.map((t) => t.name);
  assert.ok(names.includes('change_open') && names.includes('checks_run') && !names.includes('review_submit'));
  const status = tools.find((t) => t.name === 'status')!;
  assert.equal(status.title, 'status');
  assert.match(status.description, / Next: /);
  assert.deepEqual(status.annotations, { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });
  assert.deepEqual(tools.find((t) => t.name === 'checks_run')!.annotations, { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true });
  assert.equal(tools.find((t) => t.name === 'change_open')!.title, 'change open');
});

test('a refusal is an error result with the reason and what to do instead, as text and as structure', async () => {
  const c = session();
  const s = server(c);
  const r = (await s.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'review_submit', arguments: {} } }, me))!.result as { isError: boolean; structuredContent: { refused: string; instead: string }; content: { text: string }[] };
  assert.equal(r.isError, true);
  assert.equal(r.structuredContent.refused, 'a builder does not review_submit');
  assert.match(r.structuredContent.instead, /^It belongs to: /);
  assert.deepEqual(JSON.parse(r.content[0]!.text), r.structuredContent);
  const ok = (await s.handle({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'status', arguments: {} } }, me))!.result as { isError: boolean; structuredContent: object };
  assert.equal(ok.isError, false);
  assert.equal(typeof ok.structuredContent, 'object');
});

test('every call is in the ledger: those the API answered, and those the server turned away before it', async () => {
  const c = session();
  const s = server(c);
  await s.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'status', arguments: {} } }, me);
  const bad = await s.handle({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'change_open', arguments: { title: 5 } } }, me);
  assert.equal(bad!.error!.code, -32602);
  await s.handle({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'no_such_tool', arguments: {} } }, me);
  const log = logEntries(c.ledger).map((e) => [e.tool, e.outcome, e.why ?? '', e.session.agent]);
  assert.deepEqual(log[0], ['status', 'ok', '', 'b1']);
  assert.equal(log[1]![0], 'change_open');
  assert.equal(log[1]![1], 'refused');
  assert.match(String(log[1]![2]), /title must be a string/);
  assert.deepEqual(log[2], ['no_such_tool', 'refused', 'no such tool', 'b1']);
  assert.equal(log.length, 3);
});

test('the guide, the reference and the roles are resources, read fresh', async () => {
  const s = server(session());
  const list = ((await s.handle({ jsonrpc: '2.0', id: 1, method: 'resources/list' }, me))!.result as { resources: { uri: string; mimeType: string }[] }).resources;
  assert.deepEqual(list.map((r) => [r.uri, r.mimeType]), [['zthr://guide', 'text/markdown'], ['zthr://reference', 'text/markdown'], ['zthr://roles', 'application/json']]);
  const read = async (uri: string) => ((await s.handle({ jsonrpc: '2.0', id: 2, method: 'resources/read', params: { uri } }, me))!.result as { contents: { text: string }[] }).contents[0]!.text;
  assert.match(await read('zthr://guide'), /# Working in the ZTHR factory: builder/);
  assert.ok(Array.isArray(JSON.parse(await read('zthr://roles'))));
  assert.equal((await s.handle({ jsonrpc: '2.0', id: 3, method: 'resources/read', params: { uri: 'zthr://nope' } }, me))!.error!.code, -32002);
});
