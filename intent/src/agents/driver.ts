/**
 * The supervisor: wakes each seat only when its agenda has work, on the cheapest model the plan gives that seat,
 * and meters every token against the person's ceiling. Vertex and Ollama both serve the OpenAI chat-completions
 * shape, so one adapter (the llm-provider block, with its deadline, retries and breaker) and one bounded tool loop
 * (the agent-loop block) drive every model. What is here is the factory's: which seat wakes, on which model, and
 * the ceiling.
 *
 *   intent agents drive --workspace d [--factory checkout] [--rounds n]
 *
 * Every shortcut here is a first-principles one: the fixture judges the work, so a model is only ever asked what a
 * machine cannot answer.
 *   - An empty agenda wakes nobody: an idle seat costs nothing.
 *   - The system prompt is the role's guide, the same bytes every call, first: the provider caches it.
 *   - Tool results are capped, and the conversation is short: each wake does the agenda and stops.
 *   - Reviewers see a packet, not the repository, and only once every check is green.
 *   - Reviews run one family at a time; once two pass the change is admitted and the third seat sleeps.
 *   - Output tokens are capped per seat; temperature is 0.
 *
 * Building needs a coding agent that edits files, which this loop does not do. The builder seat runs the command in
 * ZTHR_BUILDER_CMD (any coding agent that speaks MCP, pointed at a local Ollama model), with the agent API attached.
 */
import { spawnSync } from 'node:child_process';
import { Agent, type Status } from '../../blocks/agent-loop/index.ts';
import { LlmClient, openAiAdapter, ProviderError, type HttpResponse, type LlmResponse, type Transport } from '../../blocks/llm-provider/index.ts';
import type { Tool as McpTool } from '../../blocks/mcp/index.ts';
import type { Role } from './duties.ts';
import { guide } from './guide.ts';
import { budgetState, meter, modelInfo, PLAN, seatModels, type ModelSpec } from './cost.ts';
import { ledgerOf, type Ledger } from './ledger.ts';
import { mcpTools } from './mcp.ts';
import { call, toolDefinitions, type Context } from './tools.ts';
import { certSignerFromEnv, type Run } from './cert-signer.ts';

/** gcloud, where the API runs: the transport the certifier-review key signs through. */
const gcloudRun: Run = (args) => {
  const r = spawnSync('gcloud', [...args], { encoding: 'utf8' });
  return { status: r.status, stderr: r.stderr ?? '' };
};

export type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown>; text: () => Promise<string> }>;

export interface Env {
  readonly project?: string;
  readonly ollama?: string;
  /** A Vertex access token for this run. In Cloud Shell it is read from gcloud each run; it is never stored. */
  readonly token?: () => string;
}

export function endpoint(m: ModelSpec, env: Env): { url: string; headers: Record<string, string> } {
  if (m.provider === 'ollama') return { url: `${env.ollama ?? 'http://localhost:11434'}/v1/chat/completions`, headers: { 'Content-Type': 'application/json' } };
  if (!env.project) throw new Error('set GOOGLE_CLOUD_PROJECT to call Vertex');
  const loc = m.region ?? 'global';
  const host = loc === 'global' ? 'aiplatform.googleapis.com' : `${loc}-aiplatform.googleapis.com`;
  const token = (env.token ?? (() => spawnSync('gcloud', ['auth', 'print-access-token'], { encoding: 'utf8' }).stdout.trim()))();
  return { url: `https://${host}/v1/projects/${env.project}/locations/${loc}/endpoints/openapi/chat/completions`, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` } };
}

/**
 * The HTTP client llm-provider calls through: the request goes to `f` with the endpoint's own headers (Ollama gets
 * no credential), and the reply comes back as llm-provider reads it.
 */
const transport = (f: Fetch, headers: Record<string, string>): Transport => async (r) => {
  const res = await f(r.url, { method: r.method, headers, body: r.body, ...(r.signal ? { signal: r.signal } : {}) });
  const out: HttpResponse = { status: res.status, headers: {}, body: res.ok ? JSON.stringify(await res.json()) : await res.text() };
  return out;
};

/** Tool results shown to the model are cut to this many characters. */
const CAP = 8000;
/** Tool calls in one wake: well above what an agenda needs, so a model that loops is stopped. */
const MAX_TOOL_CALLS = 100;

/** The day's ceiling was reached part way through a wake. */
class BudgetReached extends Error {}

const STOPPED: Partial<Record<Status, string>> = { done: 'done', 'step-limit': 'turn limit' };

/**
 * One seat, one wake: the agenda, then the agent-loop block runs the model (through llm-provider, with its deadline,
 * retries and fallbacks) and the tools it asks for (the agent API, as MCP tools) until the model stops or a limit is
 * reached. Every call is metered against the ceiling before the next is made.
 */
export async function wake(c: Context, key: string, f: Fetch, env: Env): Promise<{ turns: number; usd: number; stopped: string }> {
  const spec = PLAN.models[key]!;
  const role = c.session.role;
  const first = call(c, 'agenda', {});
  const agenda = first.ok ? (first.value as { items: unknown[]; paused: boolean }) : { items: [], paused: false };
  if (agenda.paused) return { turns: 0, usd: 0, stopped: 'budget reached' };
  if (!agenda.items.length) return { turns: 0, usd: 0, stopped: 'nothing to do' };
  let turns = 0;
  let usd = 0;
  let last: LlmResponse | undefined;
  let client: LlmClient;
  try {
    const e = endpoint(spec, env);
    client = new LlmClient({
      providers: [openAiAdapter({ name: spec.provider, apiKey: '', baseUrl: e.url.replace(/\/chat\/completions$/, ''), transport: transport(f, e.headers) })],
      models: [{ provider: spec.provider, ...modelInfo(spec.model, spec) }],
      now: () => new Date(),
      timeoutMs: 120_000,
    });
  } catch (err) {
    return { turns: 0, usd, stopped: `unreachable: ${(err as Error).message}` };
  }
  // The model the agent loop calls: the ceiling first, then the call, then the meter.
  const model = {
    complete: async (req: Parameters<LlmClient['complete']>[0], ctx?: Parameters<LlmClient['complete']>[1]) => {
      if (budgetState(c.ledger).paused) throw new BudgetReached();
      const res = await client.complete(req, ctx);
      turns++;
      last = res;
      const u = res.usage;
      const cached = u.cacheReadTokens ?? 0;
      const cacheWrite = u.cacheWriteTokens ?? 0;
      if (u.inputTokens + cached + cacheWrite + u.outputTokens > 0) usd += meter(c.ledger, role, key, { in: u.inputTokens + cached + cacheWrite, cachedIn: cached, cacheWrite, out: u.outputTokens }).usd;
      return res;
    },
  };
  // The API records the model call a verdict came from: the provider, the model it was asked for, and its response id.
  const answered = (): Context => ({ ...c, answer: { provider: spec.provider, model: spec.model, ...(last?.id ? { response: last.id } : {}) } });
  const tools: McpTool[] = mcpTools(c).filter((t) => t.listed !== false).map((t) => ({
    ...t,
    run: async (args) => {
      const r = call(answered(), t.name, args);
      return JSON.stringify(r.ok ? r.value : r.refused ? { refused: r.why, instead: r.instead } : { error: r.why });
    },
  }));
  const agent = new Agent({
    model,
    modelName: `${spec.provider}/${spec.model}`,
    system: guide(role),
    tools,
    actor: { who: c.session.agent, can: () => true },
    // The API is the gate: what only a person does has no tool, so no call waits for one here.
    needsApproval: () => false,
    now: () => new Date(),
    id: () => `${c.session.agent}-${Date.now()}`,
    budgets: { maxSteps: PLAN.limits.maxTurns, maxToolCalls: MAX_TOOL_CALLS, maxToolOutputChars: CAP },
    maxTokens: PLAN.limits.maxOutputTokens[role] ?? 1000,
    temperature: 0,
  });
  try {
    const r = await agent.run(`Your agenda, most urgent first:\n${JSON.stringify(agenda.items)}\n\nWork through it with your tools. When it is done, or nothing more can be done in your role, reply with one line saying what you did.`);
    return { turns: r.steps, usd, stopped: STOPPED[r.status] ?? `${r.status}: ${r.detail}` };
  } catch (err) {
    if (err instanceof BudgetReached) return { turns, usd, stopped: 'budget reached' };
    // An Ollama box that is off is not an error in the work: the next seat in the plan takes it.
    if (err instanceof ProviderError && (err.kind === 'network' || err.kind === 'timeout')) return { turns, usd, stopped: `unreachable: ${err.message}` };
    if (err instanceof ProviderError) return { turns: turns + 1, usd, stopped: `model answered ${err.status ?? err.kind}: ${err.message.slice(0, 200)}` };
    throw err;
  }
}

/** Seats in the order work flows. The pipeline is the build service itself, never a model. */
const ORDER: readonly Role[] = ['reader', 'steward', 'reviewer', 'operator', 'triager'];

/** Rounds of wakes until no seat has work, the budget is reached, or the rounds run out. */
export async function supervise(opts: { workspace: string; factory?: string; rounds?: number; fetch?: Fetch; env?: Env; log?: (s: string) => void; gcloud?: Run }): Promise<{ rounds: number; usd: number; why: string }> {
  const l: Ledger = ledgerOf(opts.workspace);
  const f = opts.fetch ?? (globalThis.fetch as unknown as Fetch);
  const env = opts.env ?? { ...(process.env['GOOGLE_CLOUD_PROJECT'] ? { project: process.env['GOOGLE_CLOUD_PROJECT'] } : {}), ...(process.env['OLLAMA_HOST'] ? { ollama: process.env['OLLAMA_HOST'] } : {}) };
  const say = opts.log ?? (() => {});
  let usd = 0;
  for (let round = 1; round <= (opts.rounds ?? 5); round++) {
    let worked = false;
    for (const role of ORDER) {
      for (const { key, spec } of seatModels(role)) {
        if (budgetState(l).paused) return { rounds: round, usd, why: 'budget reached' };
        const c: Context = { workspace: opts.workspace, ledger: l, session: { role, family: spec.family, agent: `${role}-${key}` }, ...(opts.factory ? { factory: opts.factory } : {}), ...certSignerFromEnv(process.env, opts.gcloud ?? gcloudRun) };
        const r = await wake(c, key, f, env);
        usd += r.usd;
        if (r.turns) worked = true;
        if (r.turns || r.stopped.startsWith('unreachable')) say(`${role} on ${key}: ${r.stopped}, ${r.turns} turn(s), $${r.usd.toFixed(4)}`);
        // One seat model per role does the role's work, except where independence needs a second family.
        if (role !== 'reader' && role !== 'reviewer' && r.turns) break;
      }
    }
    const builder = process.env['ZTHR_BUILDER_CMD'];
    const bc: Context = { workspace: opts.workspace, ledger: l, session: { role: 'builder', family: 'qwen', agent: 'builder' } };
    const ba = call(bc, 'agenda', {});
    if (builder && ba.ok && (ba.value as { items: unknown[] }).items.length) {
      say('builder: running ZTHR_BUILDER_CMD');
      spawnSync('bash', ['-c', builder], { stdio: 'inherit', env: { ...process.env, ZTHR_WORKSPACE: opts.workspace } });
      worked = true;
    }
    if (!worked) return { rounds: round, usd, why: 'nothing waiting on any seat' };
  }
  return { rounds: opts.rounds ?? 5, usd, why: 'round limit' };
}
