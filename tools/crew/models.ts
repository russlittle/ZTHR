/**
 * One-shot completions from any catalogue model, for judges and reviewers: Claude through the Messages API on Vertex
 * (rawPredict), everything else through Vertex's OpenAI-compatible endpoint. Returns the text, the provider's
 * response id and the token counts the cost is worked out from.
 *
 * The call itself is the llm-provider block's: its Messages and Chat Completions adapters, and its client's
 * deadline, retries with backoff (rate limits and server errors) and breaker. What is here is Vertex's: the
 * transport sends only to Vertex AI hosts, with the run's access token, and a Messages call goes to rawPredict with
 * the model in the URL and Vertex's anthropic_version in the body.
 */
import type { Model } from '../../intent/blocks/router/index.ts';
import { anthropicAdapter, LlmClient, openAiAdapter, ProviderError, type Transport } from '../../intent/blocks/llm-provider/index.ts';
import { anthropicUrl, openapiBase, vertexHostAllowed } from './lib.ts';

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

/**
 * Sends llm-provider's requests to Vertex. A Messages request is moved to the model's rawPredict URL. Anything bound
 * for a host outside Vertex AI is refused before it leaves, and the refusal is not retried.
 */
function vertexTransport(f: typeof fetch, project: string, location: string, token: () => Promise<string>): Transport {
  return async (r) => {
    let url = r.url;
    let body = r.body;
    if (url.endsWith('/v1/messages')) {
      const j = JSON.parse(body) as Record<string, unknown>;
      url = anthropicUrl(project, String(j['model']), location);
      delete j['model'];
      body = JSON.stringify({ anthropic_version: VERTEX_ANTHROPIC_VERSION, ...j });
    }
    if (!vertexHostAllowed(url)) throw new ProviderError('bad_request', `refusing an endpoint outside Vertex AI: ${url}`);
    const res = await f(url, { method: 'POST', headers: { authorization: `Bearer ${await token()}`, 'content-type': 'application/json' }, body, ...(r.signal ? { signal: r.signal } : {}) });
    return { status: res.status, headers: Object.fromEntries([...res.headers].map(([k, v]) => [k.toLowerCase(), v])), body: await res.text() };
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

/**
 * The first JSON object in a model's reply, fenced or not; undefined if there is none that parses. Kept beside
 * llm-provider's extractJson, which reads only a reply that is all JSON or a fenced block: reviewers and judges
 * answer in prose with the object somewhere inside, and their verdicts are read from it as they are.
 */
export function firstJson(text: string): Record<string, unknown> | undefined {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(text)?.[1];
  for (const candidate of [fenced, text]) {
    if (!candidate) continue;
    const start = candidate.indexOf('{');
    for (let end = candidate.lastIndexOf('}'); start >= 0 && end > start; end = candidate.lastIndexOf('}', end - 1)) {
      try {
        const v = JSON.parse(candidate.slice(start, end + 1)) as unknown;
        if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>;
      } catch {
        // try a shorter span
      }
    }
  }
  return undefined;
}
