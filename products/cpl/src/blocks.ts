/**
 * The shared building blocks this product uses, imported from the ZTHR block library (intent/blocks) unchanged.
 * Every import of a block goes through this file, so the product's dependency on the library is in one place.
 */
export { Audit, canonical, type AuditStore, type Entry as AuditEntry } from '../../../intent/blocks/audit/index.ts';
export { pdf, type Block as PdfBlock, winAnsi } from '../../../intent/blocks/pdf/index.ts';
export { docx as readDocx, unzip, Refused as ZipRefused } from '../../../intent/blocks/docparse/index.ts';
export { Idempotent, KeyReused, fingerprint, type Store as IdemStore, type Stored as IdemStored } from '../../../intent/blocks/idempotency/index.ts';
export {
  LlmClient,
  openAiAdapter,
  anthropicAdapter,
  toAnthropicBody,
  fromAnthropicResponse,
  TwinProvider,
  ProviderError,
  StructuredOutputError,
  extractJson,
  costOf,
  type Provider as LlmProvider,
  type LlmRequest,
  type LlmResponse,
  type ModelInfo,
  type Transport,
  type HttpRequest,
  type HttpResponse,
} from '../../../intent/blocks/llm-provider/index.ts';
export { start as oidcStart, callback as oidcCallback, Keys as OidcKeys, SignInFailed, type Provider as OidcProvider, type Claims as OidcClaims, type Started as OidcStarted } from '../../../intent/blocks/oidc/index.ts';
export { zipBuffer, listZip, readZipEntry } from '../../../intent/blocks/zip-write/index.ts';
export { compile as compileSchema, type SchemaValue } from '../../../intent/blocks/json-schema/index.ts';
export { escapeText, escapeAttr } from '../../../intent/blocks/html-sanitize/index.ts';
