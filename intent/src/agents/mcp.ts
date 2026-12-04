/**
 * The agent API over the Model Context Protocol, on standard input and output: one JSON-RPC message per line.
 * The session's role, family and name are set by whoever starts the server, never by the agent, and the role's
 * tools are the only ones listed. The guide and the reference are resources, so an agent can read them before
 * it calls anything. The protocol is the mcp block's (blocks/mcp); what is here is the factory's: which tools a role
 * has, the resources, and the ledger record of every call.
 *
 *   intent agents serve --workspace dir --role builder --family anthropic --agent builder-1 [--factory checkout]
 */
import { createInterface } from 'node:readline';
import { Server, ToolError, type CallLog, type Resource, type Schema, type Tool as McpTool } from '../../blocks/mcp/index.ts';
import { DUTIES, type Role } from './duties.ts';
import { guide, reference } from './guide.ts';
import { ledgerOf, log, type Session } from './ledger.ts';
import { call, TOOLS, toolsFor, type Context, type ModelCall } from './tools.ts';
import { certSignerFromEnv, type Run } from './cert-signer.ts';
import { spawnSync } from 'node:child_process';

/** gcloud, where the API runs: the transport the certifier-review key signs through. */
const gcloud: Run = (args) => {
  const r = spawnSync('gcloud', [...args], { encoding: 'utf8' });
  return { status: r.status, stderr: r.stderr ?? '' };
};

export const PROTOCOLS = ['2026-07-28', '2025-11-25', '2025-06-18', '2025-03-26'] as const;

const RESOURCES = (role: Role): Resource[] => [
  { uri: 'zthr://guide', name: 'guide', title: `Working in the ZTHR factory: ${role}`, mimeType: 'text/markdown', description: 'The house rules, your role’s limits, your tools and how the work goes. Read it first.', read: () => guide(role) },
  { uri: 'zthr://reference', name: 'reference', title: 'Agent API: tool reference', mimeType: 'text/markdown', description: 'Every tool, every role, every input.', read: () => reference() },
  { uri: 'zthr://roles', name: 'roles', title: 'Roles and what each is denied', mimeType: 'application/json', description: 'Each role, what it does, and the limits the API holds for it.', read: () => JSON.stringify(DUTIES, null, 2) },
];

/**
 * The agent API's tools as MCP tools. Each runs through the agent API, which checks and records the call; a refusal
 * or an error comes back to the agent as an error result, with the reason and what to do instead. Only the role's
 * tools are listed, with their schemas; another role's tool is not offered, but calling it by name reaches the API,
 * which says whose it is.
 */
export function mcpTools(c: Context): McpTool[] {
  const mine = new Set(toolsFor(c.session.role).map((t) => t.name));
  return TOOLS.map((t) => ({
    name: t.name,
    title: t.name.replace(/_/g, ' '),
    description: `${t.description} Next: ${t.next}`,
    inputSchema: mine.has(t.name) ? (t.input as unknown as Schema) : { type: 'object', properties: {} },
    ...(mine.has(t.name) ? {} : { listed: false }),
    readOnly: t.kind === 'read',
    destructive: false,
    idempotent: t.kind === 'read',
    openWorld: t.name === 'checks_run',
    run: async (args) => {
      const r = call(c, t.name, args);
      if (r.ok) return r.value;
      const body = r.refused ? { refused: r.why, instead: r.instead } : { error: r.why };
      throw new ToolError(JSON.stringify(body, null, 2), body);
    },
  }));
}

/**
 * The agent API as an MCP server (the mcp block) for one session. A call the server turns away before it reaches the
 * API (a tool the role does not have, or arguments that break the tool's schema) is still recorded in the ledger as
 * refused, so the log holds every call an agent made.
 */
export function server(c: Context): Server {
  const role = c.session.role;
  const refused = (e: CallLog) => {
    if (e.outcome === 'denied' || e.outcome === 'invalid') log(c.ledger, { session: c.session, tool: e.tool, input: 'not read', outcome: 'refused', why: e.problems?.join('; ') ?? e.error ?? e.outcome });
  };
  return new Server({ name: 'zthr-factory', title: 'ZTHR factory', version: '1.0.0' }, mcpTools(c), () => new Date(), { sink: refused }, {
    protocols: PROTOCOLS,
    resources: RESOURCES(role),
    instructions: `You are the ${role} (${c.session.family}, ${c.session.agent}). ${DUTIES.find((d) => d.role === role)!.does} Read zthr://guide, or call guide, before anything else. What only a person does has no tool: propose it.`,
  });
}

export function serve(opts: { workspace: string; factory?: string; session: Session; answer?: ModelCall }): void {
  // A server started for a model records which model it serves; it has no provider response id, so its reviews are
  // recorded but do not count toward admission. Counted reviews come from a driver that made the call itself.
  const c: Context = { workspace: opts.workspace, session: opts.session, ledger: ledgerOf(opts.workspace), ...certSignerFromEnv(process.env, gcloud), ...(opts.factory ? { factory: opts.factory } : {}), ...(opts.answer ? { answer: { provider: opts.answer.provider, model: opts.answer.model } } : {}) };
  const s = server(c);
  const as = { who: c.session.agent, can: () => true };
  // Replies go out in the order the messages came in.
  let queue: Promise<unknown> = Promise.resolve();
  const rl = createInterface({ input: process.stdin });
  rl.on('line', (line) => {
    if (!line.trim()) return;
    let m: unknown;
    try {
      m = JSON.parse(line);
    } catch {
      process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'not JSON' } })}\n`);
      return;
    }
    queue = queue.then(async () => {
      const out = await s.handle(m, as);
      if (out) process.stdout.write(`${JSON.stringify(out)}\n`);
    });
  });
}
