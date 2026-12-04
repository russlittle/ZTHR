/**
 * One-shot completions from any catalogue model, for judges and reviewers: Claude through the Messages API on Vertex
 * (rawPredict), everything else through Vertex's OpenAI-compatible endpoint. Returns the text, the provider's
 * response id and the token counts the cost is worked out from.
 *
 * The call itself is the llm-provider block's: its Messages and Chat Completions adapters, and its client's
 * deadline, retries with backoff (rate limits and server errors) and breaker; the sending is the outbound block's
 * door, whose allow-list holds the Vertex AI hosts and nothing else. What is here is Vertex's: the run's access
 * token, and a Messages call moved to rawPredict with the model in the URL and Vertex's anthropic_version in the body.
 */
import type { Model } from '../../intent/blocks/router/index.ts';
import { anthropicAdapter, firstJsonObject, LlmClient, openAiAdapter, ProviderError, type Transport } from '../../intent/blocks/llm-provider/index.ts';
import { door, EgressRefused } from '../../intent/blocks/outbound/index.ts';
import { anthropicUrl, openapiBase, VERTEX_HOSTS } from './lib.ts';

export interface Completion {
  text: string;
  provider: 'vertex-anthropic' | 'vertex-openapi';
  responseId: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
}

export type Complete = (m: Model, system: string, user: string, maxTokens?: number) => Promise<Completion>;

/** Vertex's Messages API: the model in the rawPredict URL, not in the body; Vertex's version instead of the header. */
const VERTEX_ANTHROPIC_VERSION = 'vertex-2023-10-16';

/** The outbound door the crew's model calls go through: POST to Vertex AI hosts only, https, no internal names. */
export const vertexDoor = (f: typeof fetch) => door({ allow: Object.fromEntries(VERTEX_HOSTS.map((h) => [h, { purposes: ['model.call'], methods: ['POST'] }])), fetch: f, defaultMaxBytes: 50_000_000, defaultTimeoutMs: 300_000 });

/**
 * Sends llm-provider's requests to Vertex through the outbound block's door. A Messages request is moved to the
 * model's rawPredict URL. Anything the door refuses never leaves, and the refusal is not retried.
 */
function vertexTransport(f: typeof fetch, project: string, location: string, token: () => Promise<string>): Transport {
  const egress = vertexDoor(f);
  return async (r) => {
    let url = r.url;
    let body = r.body;
    if (url.endsWith('/v1/messages')) {
      const j = JSON.parse(body) as Record<string, unknown>;
      url = anthropicUrl(project, String(j['model']), location);
      delete j['model'];
      body = JSON.stringify({ anthropic_version: VERTEX_ANTHROPIC_VERSION, ...j });
    }
    let res;
    try {
      res = await egress.request({ purpose: 'model.call', url, method: 'POST', headers: { authorization: `Bearer ${await token()}`, 'content-type': 'application/json' }, body });
    } catch (e) {
      if (e instanceof EgressRefused) throw new ProviderError('bad_request', `refusing an endpoint outside Vertex AI: ${url} (${e.reason})`);
      throw e;
    }
    return { status: res.status, headers: res.headers, body: res.text() };
  };
}

/** Four tries in all, waiting up to 16 s between them, and five minutes for an answer: a judge's reply can be long. */
const RETRY = { attempts: 4, baseMs: 2000, maxMs: 16_000, timeoutMs: 300_000 } as const;

export function vertexComplete(project: string, token: () => Promise<string>, f: typeof fetch = fetch): Complete {
  return async (m, system, user, maxTokens = 4000) => {
    const transport = vertexTransport(f, project, m.location, token);
    const claude = m.runner === 'claude-code';
    const provider = claude ? anthropicAdapter({ name: 'vertex-anthropic', apiKey: '', baseUrl: 'https://aiplatform.googleapis.com', transport }) : openAiAdapter({ name: 'vertex-openapi', apiKey: '', baseUrl: openapiBase(project, m.location), transport });
    const client = new LlmClient({ providers: [provider], now: () => new Date(), ...RETRY });
    const r = await client.complete({ model: `${provider.name}/${m.vertexId}`, system, messages: [{ role: 'user', content: [{ type: 'text', text: user }] }], maxTokens, temperature: 0 });
    // Cache writes are billed as input; cache reads are counted apart.
    return { text: r.text, provider: claude ? 'vertex-anthropic' : 'vertex-openapi', responseId: r.id, inputTokens: r.usage.inputTokens + (r.usage.cacheWriteTokens ?? 0), outputTokens: r.usage.outputTokens, cacheReadTokens: r.usage.cacheReadTokens ?? 0 };
  };
}

/** The first JSON object in a model's reply, fenced or not: llm-provider's firstJsonObject. */
export const firstJson = firstJsonObject;
