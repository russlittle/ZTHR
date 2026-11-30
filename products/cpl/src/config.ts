/**
 * Configuration: one file (YAML or JSON) named by CPL_CONFIG, then environment variables, then the safe edits an
 * administrator makes on the settings screen. The result is checked against SCHEMA before the server starts; a
 * setting that does not fit stops the start with every problem listed. Secrets are never in the file: the file
 * names the environment variable (filled from Secret Manager or Key Vault) that holds each one.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import YAML from 'yaml';
import { compileSchema, canonical, type SchemaValue } from './blocks.ts';

export type ProviderKind = 'openai-compatible' | 'azure-openai' | 'azure-ai-inference' | 'vertex-gemini' | 'vertex-openai' | 'vertex-anthropic' | 'anthropic' | 'gemini' | 'fixture';

export interface ProviderConfig {
  kind: ProviderKind;
  baseUrl?: string;
  endpoint?: string;
  apiVersion?: string;
  apiKeyEnv?: string;
  /** azure-openai and azure-ai-inference: use the app's managed identity instead of a key. */
  managedIdentity?: boolean;
  project?: string;
  location?: string;
  /** fixture only: which deterministic reader this seat imitates. */
  variant?: number;
  label?: string;
}

export interface SeatConfig {
  id: string;
  provider: string;
  model: string;
  family: string;
  params: { temperature?: number; maxTokens?: number };
  price: { inputPerMTok: number; outputPerMTok: number };
}

export interface NoticeTemplate {
  subject: string;
  body: string;
  to: string[];
  teams?: boolean;
}

export interface Config {
  institution: { name: string; shortName: string; office: string; supportEmail: string; timezone: string; appealsPolicyUrl: string };
  server: { port: number; baseUrl: string; sessionSecretEnv: string; sessionHours: number };
  demo: { enabled: boolean; seed: boolean; banner: string };
  auth: {
    mode: 'demo' | 'oidc';
    oidc: { preset: 'entra' | 'google' | 'generic'; issuer: string; tenantId: string; clientId: string; clientSecretEnv: string; redirectPath: string; scopes: string[]; roleClaim: string; roleMap: Record<string, string[]>; defaultRoles: string[]; allowedDomains: string[] };
  };
  store: { kind: 'memory' | 'file' | 'firestore' | 'postgres'; file: { path: string }; firestore: { projectId: string; databaseId: string; prefix: string }; postgres: { connectionStringEnv: string; ssl: boolean; tablePrefix: string } };
  files: { kind: 'local' | 'gcs' | 'azure'; local: { dir: string }; gcs: { bucket: string; prefix: string }; azure: { account: string; container: string; prefix: string }; maxBytes: number; allowedTypes: string[] };
  notices: {
    email: 'console' | 'smtp' | 'graph' | 'none';
    teams: boolean;
    from: string;
    smtp: { host: string; port: number; secure: boolean; userEnv: string; passEnv: string };
    graph: { tenantId: string; clientId: string; clientSecretEnv: string; sender: string };
    teamsWebhookEnv: string;
    templates: Record<string, NoticeTemplate>;
  };
  ai: {
    enabled: boolean;
    spread: number;
    creditSpread: number;
    reruns: number;
    maxRepairs: number;
    timeoutMs: number;
    budgetPerRunUsd: number;
    promptVersion: string;
    instructionsApprovedBy: string;
    instructions: { deconstruct: string; review: string };
    providers: Record<string, ProviderConfig>;
    seats: { deconstruct: SeatConfig[]; review: SeatConfig[] };
  };
  workflow: {
    steps: { mentorReview: boolean; interview: boolean; committeeBatch: boolean; fee: boolean; aiTier: boolean };
    scoreBeforeAi: 'evaluator choice' | 'always' | 'never';
    autoSendToSis: boolean;
    maxCreditsPerRequest: number;
    maxCreditsPerEvaluatorPerStudent: number;
    maxPartsPerPackage: number;
    fee: { amount: number; service: string; currency: string };
    currentTerm: string;
    terms: string[];
    placements: string[];
    oplChecklist: string[];
    reportRequired: string[];
    defaultMethods: string;
  };
  matching: { requireTrained: boolean; requireLevel: boolean; excludeMentor: boolean; expertiseWeight: number; loadWeight: number };
  curriculum: { version: string; programsFile: string; coursesFile: string; rubricFile: string };
  sis: {
    kind: 'mock' | 'ethos' | 'webhook' | 'file';
    retries: number;
    backoffMs: number;
    sourceCode: string;
    methodCode: string;
    ethos: { baseUrl: string; apiKeyEnv: string; resource: string; mediaType: string; mappingConfirmed: boolean; mapping: Record<string, string> };
    webhook: { url: string; secretEnv: string };
    file: { dir: string };
  };
  reports: { minCellSize: number; groupFields: string[] };
  deid: { extraTerms: string[] };
}

// ------------------------------------------------------------------ defaults

const DECONSTRUCT_INSTRUCTIONS = `You read a learning description written by an adult student who is asking for college credit for prior learning.
Identifying details were removed before you saw it and replaced with tokens such as [NAME] or [EMPLOYER]; do not guess them.
The essay is split into numbered passages (P1, P2, ...). For every passage decide one kind:
- "learning": states knowledge, a skill or an ability the student has now (what they know or can do, theory, principles, methods, judgement).
- "experience": tells what they did, where, when or for how long, without stating what they learned.
- "context": neither (introductions, transitions, feelings).
Then list the learning claims: each a short statement of one piece of knowledge, skill or ability, its type, the passage ids it rests on, and an exact quote copied from those passages.
Credit is for learning, not experience or time spent. Cite only passages that exist. Quote exactly.`;

const REVIEW_INSTRUCTIONS = `You review a learning description for college credit against course learning outcomes and a rubric, as a faculty evaluator would.
Identifying details were removed and replaced with tokens; do not guess them. Judge only the learning shown, never who the student might be.
You are given the numbered passages, the kind of each passage (learning, experience or context), the learning claims, the target courses with their outcomes, and the rubric.
For each target outcome say whether the learning described meets it, partly meets it or does not, cite the passage ids it rests on and quote them exactly. Cite learning passages only: experience alone earns no credit.
Score every rubric criterion with a whole number inside the rubric's range, citing passages.
Recommend credits (no more than the course allows), a level (introductory or advanced) and whether the learning is liberal arts and sciences.`;

export const DEFAULTS: Config = {
  institution: { name: 'Empire State University', shortName: 'SUNY Empire', office: 'Office of Prior Learning', supportEmail: 'priorlearning@example.edu', timezone: 'America/New_York', appealsPolicyUrl: 'https://www.sunyempire.edu/policies/' },
  server: { port: 8080, baseUrl: 'http://localhost:8080', sessionSecretEnv: 'CPL_SESSION_SECRET', sessionHours: 10 },
  demo: { enabled: false, seed: false, banner: 'Demonstration copy. Every person and essay here is fictional.' },
  auth: {
    mode: 'oidc',
    oidc: { preset: 'entra', issuer: '', tenantId: '', clientId: '', clientSecretEnv: 'CPL_OIDC_CLIENT_SECRET', redirectPath: '/auth/callback', scopes: ['openid', 'email', 'profile'], roleClaim: 'roles', roleMap: {}, defaultRoles: ['student'], allowedDomains: [] },
  },
  store: { kind: 'memory', file: { path: './data/cpl.json' }, firestore: { projectId: '', databaseId: '(default)', prefix: 'cpl_' }, postgres: { connectionStringEnv: 'CPL_DATABASE_URL', ssl: true, tablePrefix: 'cpl_' } },
  files: { kind: 'local', local: { dir: './data/files' }, gcs: { bucket: '', prefix: 'cpl/' }, azure: { account: '', container: 'cpl-evidence', prefix: '' }, maxBytes: 15_000_000, allowedTypes: ['.docx', '.pdf', '.rtf', '.md', '.odt', '.txt', '.png', '.jpg', '.jpeg'] },
  notices: {
    email: 'console',
    teams: false,
    from: 'Office of Prior Learning <priorlearning@example.edu>',
    smtp: { host: '', port: 587, secure: false, userEnv: 'CPL_SMTP_USER', passEnv: 'CPL_SMTP_PASS' },
    graph: { tenantId: '', clientId: '', clientSecretEnv: 'CPL_GRAPH_CLIENT_SECRET', sender: '' },
    teamsWebhookEnv: 'CPL_TEAMS_WEBHOOK_URL',
    templates: {
      'submitted.mentor': { subject: 'Credit request {{code}} is ready for your review', body: '{{studentName}} has submitted the learning description "{{title}}" for your review as mentor. Open it here: {{link}}', to: ['mentor'] },
      'returned.student': { subject: 'Your mentor returned your credit request', body: 'Your mentor returned "{{title}}" with comments: {{note}}. Open it here: {{link}}', to: ['student'] },
      'submitted.opl': { subject: 'New credit request {{code}} for the Office of Prior Learning', body: 'A mentor submitted "{{title}}" ({{credits}} credits). Open the queue: {{link}}', to: ['opl'], teams: true },
      'fee.posted': { subject: 'Assessment fee for your credit request', body: 'The assessment fee of {{fee}} for "{{title}}" has been posted to your account. The fee is for the assessment service and does not depend on how much credit is awarded. Fee notice: {{link}}', to: ['student'] },
      'assigned.evaluator': { subject: 'A credit request has been assigned to you', body: 'Request {{code}} in {{discipline}} has been assigned to you for evaluation. Open your workspace: {{link}}', to: ['evaluator'], teams: true },
      'ready.committee': { subject: 'Evaluator report {{code}} is ready for committee', body: 'The evaluator report for {{code}} is in the committee queue: {{link}}', to: ['committee'], teams: true },
      'returned.evaluator': { subject: 'The committee returned report {{code}}', body: 'The committee returned your report for {{code}}: {{note}}. Open it: {{link}}', to: ['evaluator'] },
      'decision.student': { subject: 'A decision on your credit request', body: 'The faculty committee has made a decision on "{{title}}": {{outcome}}. Your notice and next steps: {{link}}. Credit awarded here may not transfer to other institutions. You may appeal under the Student Academic Appeals policy.', to: ['student', 'mentor'] },
      'recorded.student': { subject: 'Your awarded credit has been recorded', body: 'The registrar has recorded {{credits}} credits for "{{title}}" on your record. {{link}}', to: ['student'] },
      'appeal.filed': { subject: 'Appeal filed for {{code}}', body: 'An appeal has been filed for {{code}}. {{link}}', to: ['opl'], teams: true },
    },
  },
  ai: {
    enabled: false,
    spread: 0.75,
    creditSpread: 1,
    reruns: 1,
    maxRepairs: 1,
    timeoutMs: 90_000,
    budgetPerRunUsd: 0.5,
    promptVersion: 'cpl-prompts-2026.1',
    instructionsApprovedBy: 'Sample: to be approved by the faculty committee on prior learning',
    instructions: { deconstruct: DECONSTRUCT_INSTRUCTIONS, review: REVIEW_INSTRUCTIONS },
    providers: { fixture: { kind: 'fixture', label: 'Test fixture (not a real model)' } },
    seats: {
      deconstruct: [
        { id: 'D1', provider: 'fixture', model: 'fixture-a', family: 'fixture', params: { temperature: 0 }, price: { inputPerMTok: 0, outputPerMTok: 0 } },
        { id: 'D2', provider: 'fixture', model: 'fixture-b', family: 'fixture', params: { temperature: 0 }, price: { inputPerMTok: 0, outputPerMTok: 0 } },
        { id: 'D3', provider: 'fixture', model: 'fixture-c', family: 'fixture', params: { temperature: 0 }, price: { inputPerMTok: 0, outputPerMTok: 0 } },
      ],
      review: [
        { id: 'R1', provider: 'fixture', model: 'fixture-a', family: 'fixture', params: { temperature: 0 }, price: { inputPerMTok: 0, outputPerMTok: 0 } },
        { id: 'R2', provider: 'fixture', model: 'fixture-b', family: 'fixture', params: { temperature: 0 }, price: { inputPerMTok: 0, outputPerMTok: 0 } },
        { id: 'R3', provider: 'fixture', model: 'fixture-c', family: 'fixture', params: { temperature: 0 }, price: { inputPerMTok: 0, outputPerMTok: 0 } },
      ],
    },
  },
  workflow: {
    steps: { mentorReview: true, interview: true, committeeBatch: true, fee: true, aiTier: true },
    scoreBeforeAi: 'evaluator choice',
    autoSendToSis: true,
    maxCreditsPerRequest: 16,
    maxCreditsPerEvaluatorPerStudent: 24,
    maxPartsPerPackage: 6,
    fee: { amount: 300, service: 'Individualized prior learning assessment (one learning description)', currency: 'USD' },
    currentTerm: '2027 Spring',
    terms: ['2025 Fall', '2026 Spring', '2026 Summer', '2026 Fall', '2027 Spring'],
    placements: ['Concentration', 'General learning', 'Elective', 'General Education'],
    oplChecklist: ['Learning description is complete and signed by the student', 'Degree program plan is on file', 'Requested credits fit the degree plan and are not already earned', 'Supporting materials are attached or explained', 'Student was told credit may not transfer'],
    reportRequired: ['methods', 'elements', 'credits', 'level', 'levelJustification', 'liberalArts', 'liberalArtsJustification', 'title', 'scores', 'interview'],
    defaultMethods: 'Read the learning description and supporting materials; reviewed the degree program plan; held a real-time interview with the student; compared the learning with the course learning outcomes using the faculty rubric.',
  },
  matching: { requireTrained: true, requireLevel: true, excludeMentor: true, expertiseWeight: 1, loadWeight: 1 },
  curriculum: { version: 'sample-catalog-2026.1', programsFile: '', coursesFile: '', rubricFile: '' },
  sis: {
    kind: 'mock',
    retries: 3,
    backoffMs: 500,
    sourceCode: 'CPL',
    methodCode: 'ICPL',
    ethos: {
      baseUrl: 'https://integrate.elluciancloud.com',
      apiKeyEnv: 'CPL_ETHOS_API_KEY',
      resource: 'student-transcript-grades',
      mediaType: 'application/vnd.hedtech.integration.v1+json',
      mappingConfirmed: false,
      mapping: { student: 'student.id', title: 'course.title', credits: 'credit.earned', level: 'course.level', liberalArts: 'attributes.liberalArts', genEd: 'attributes.genEd', placement: 'degreeArea', term: 'academicPeriod.code', source: 'transferSource.code', method: 'creditCategory.code' },
    },
    webhook: { url: '', secretEnv: 'CPL_SIS_WEBHOOK_SECRET' },
    file: { dir: './data/sis-out' },
  },
  reports: { minCellSize: 5, groupFields: ['ageBand', 'gender', 'raceEthnicity', 'firstGeneration', 'pellEligible', 'veteran'] },
  deid: { extraTerms: [] },
};

// ------------------------------------------------------------------ schema

const str = { type: 'string' };
const bool = { type: 'boolean' };
const num = (min = 0) => ({ type: 'number', minimum: min });
const int = (min = 0) => ({ type: 'integer', minimum: min });
const strs = { type: 'array', items: str };
const obj = (properties: Record<string, unknown>, required: string[] = Object.keys(properties)) => ({ type: 'object', additionalProperties: false, properties, required });
const seat = obj({ id: str, provider: str, model: { type: 'string', minLength: 1 }, family: str, params: obj({ temperature: { type: 'number', minimum: 0, maximum: 2 }, maxTokens: int(1) }, []), price: obj({ inputPerMTok: num(), outputPerMTok: num() }) });
const template = obj({ subject: str, body: str, to: strs, teams: bool }, ['subject', 'body', 'to']);

export const SCHEMA: SchemaValue = obj({
  institution: obj({ name: str, shortName: str, office: str, supportEmail: str, timezone: str, appealsPolicyUrl: str }),
  server: obj({ port: int(1), baseUrl: str, sessionSecretEnv: str, sessionHours: num(1) }),
  demo: obj({ enabled: bool, seed: bool, banner: str }),
  auth: obj({
    mode: { enum: ['demo', 'oidc'] },
    oidc: obj({ preset: { enum: ['entra', 'google', 'generic'] }, issuer: str, tenantId: str, clientId: str, clientSecretEnv: str, redirectPath: str, scopes: strs, roleClaim: str, roleMap: { type: 'object', additionalProperties: strs }, defaultRoles: strs, allowedDomains: strs }),
  }),
  store: obj({ kind: { enum: ['memory', 'file', 'firestore', 'postgres'] }, file: obj({ path: str }), firestore: obj({ projectId: str, databaseId: str, prefix: { type: 'string', pattern: '^[a-z][a-z0-9_]*$' } }), postgres: obj({ connectionStringEnv: str, ssl: bool, tablePrefix: { type: 'string', pattern: '^[a-z][a-z0-9_]*$' } }) }),
  files: obj({ kind: { enum: ['local', 'gcs', 'azure'] }, local: obj({ dir: str }), gcs: obj({ bucket: str, prefix: str }), azure: obj({ account: str, container: str, prefix: str }), maxBytes: int(1), allowedTypes: strs }),
  notices: obj({ email: { enum: ['console', 'smtp', 'graph', 'none'] }, teams: bool, from: str, smtp: obj({ host: str, port: int(1), secure: bool, userEnv: str, passEnv: str }), graph: obj({ tenantId: str, clientId: str, clientSecretEnv: str, sender: str }), teamsWebhookEnv: str, templates: { type: 'object', additionalProperties: template } }),
  ai: obj({
    enabled: bool,
    spread: num(),
    creditSpread: num(),
    reruns: { type: 'integer', minimum: 0, maximum: 3 },
    maxRepairs: { type: 'integer', minimum: 0, maximum: 3 },
    timeoutMs: int(1000),
    budgetPerRunUsd: num(),
    promptVersion: str,
    instructionsApprovedBy: str,
    instructions: obj({ deconstruct: { type: 'string', minLength: 20 }, review: { type: 'string', minLength: 20 } }),
    providers: { type: 'object', additionalProperties: obj({ kind: { enum: ['openai-compatible', 'azure-openai', 'azure-ai-inference', 'vertex-gemini', 'vertex-openai', 'vertex-anthropic', 'anthropic', 'gemini', 'fixture'] }, baseUrl: str, endpoint: str, apiVersion: str, apiKeyEnv: str, managedIdentity: bool, project: str, location: str, variant: int(), label: str }, ['kind']) },
    seats: obj({ deconstruct: { type: 'array', items: seat, minItems: 3, maxItems: 3 }, review: { type: 'array', items: seat, minItems: 3, maxItems: 3 } }),
  }),
  workflow: obj({
    steps: obj({ mentorReview: bool, interview: bool, committeeBatch: bool, fee: bool, aiTier: bool }),
    scoreBeforeAi: { enum: ['evaluator choice', 'always', 'never'] },
    autoSendToSis: bool,
    maxCreditsPerRequest: int(1),
    maxCreditsPerEvaluatorPerStudent: int(1),
    maxPartsPerPackage: int(1),
    fee: obj({ amount: num(), service: str, currency: str }),
    currentTerm: str,
    terms: strs,
    placements: strs,
    oplChecklist: strs,
    reportRequired: { type: 'array', items: { enum: ['methods', 'elements', 'credits', 'level', 'levelJustification', 'liberalArts', 'liberalArtsJustification', 'title', 'scores', 'interview'] } },
    defaultMethods: str,
  }),
  matching: obj({ requireTrained: bool, requireLevel: bool, excludeMentor: bool, expertiseWeight: num(), loadWeight: num() }),
  curriculum: obj({ version: str, programsFile: str, coursesFile: str, rubricFile: str }),
  sis: obj({
    kind: { enum: ['mock', 'ethos', 'webhook', 'file'] },
    retries: { type: 'integer', minimum: 0, maximum: 10 },
    backoffMs: int(),
    sourceCode: str,
    methodCode: str,
    ethos: obj({ baseUrl: str, apiKeyEnv: str, resource: str, mediaType: str, mappingConfirmed: bool, mapping: { type: 'object', additionalProperties: str } }),
    webhook: obj({ url: str, secretEnv: str }),
    file: obj({ dir: str }),
  }),
  reports: obj({ minCellSize: int(1), groupFields: strs }),
  deid: obj({ extraTerms: strs }),
});

const validator = compileSchema(SCHEMA);

// ------------------------------------------------------------------ loading

export class ConfigProblems extends Error {
  readonly problems: string[];
  constructor(problems: string[]) {
    super(`the configuration has ${problems.length} problem${problems.length === 1 ? '' : 's'}:\n  ${problems.join('\n  ')}`);
    this.problems = problems;
  }
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Objects merge key by key; arrays and values replace. */
export function deepMerge<T>(base: T, over: unknown): T {
  if (!isObj(base) || !isObj(over)) return (over === undefined ? base : over) as T;
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(over)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    out[k] = isObj(out[k]) && isObj(v) ? deepMerge(out[k], v) : v;
  }
  return out as T;
}

/** Reads a YAML or JSON file; `extends: other.yaml` (relative to the file) is read first and this file laid over it. */
export function readConfigFile(path: string, seen = new Set<string>()): Record<string, unknown> {
  const full = resolve(path);
  if (seen.has(full)) throw new ConfigProblems([`${path} extends itself`]);
  seen.add(full);
  const text = readFileSync(full, 'utf8');
  const parsed: unknown = full.endsWith('.json') ? JSON.parse(text) : YAML.parse(text);
  if (!isObj(parsed)) throw new ConfigProblems([`${path} is not a settings object`]);
  const { extends: ext, ...rest } = parsed;
  if (typeof ext === 'string') return deepMerge(readConfigFile(resolve(dirname(full), ext), seen), rest);
  return rest;
}

/** CPL__store__kind=postgres sets store.kind; values that parse as JSON are taken as JSON. */
export function envOverrides(env: NodeJS.ProcessEnv): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, raw] of Object.entries(env)) {
    if (!k.startsWith('CPL__') || raw === undefined) continue;
    const path = k.slice(5).split('__').filter(Boolean);
    if (!path.length || path.some((p) => p === '__proto__' || p === 'constructor' || p === 'prototype')) continue;
    let v: unknown = raw;
    try { v = JSON.parse(raw); } catch { /* a plain string */ }
    let cur = out;
    for (const p of path.slice(0, -1)) cur = (cur[p] = isObj(cur[p]) ? cur[p] : {}) as Record<string, unknown>;
    cur[path.at(-1)!] = v;
  }
  return out;
}

/** Rules a schema cannot say. */
function crossChecks(c: Config): string[] {
  const p: string[] = [];
  for (const panel of ['deconstruct', 'review'] as const) {
    const seats = c.ai.seats[panel];
    for (const s of seats) if (!c.ai.providers[s.provider]) p.push(`ai.seats.${panel}: seat ${s.id} uses the provider "${s.provider}", which is not in ai.providers`);
    const ids = new Set(seats.map((s) => s.id));
    if (ids.size !== seats.length) p.push(`ai.seats.${panel}: seat ids must differ`);
    const real = seats.filter((s) => c.ai.providers[s.provider]?.kind !== 'fixture');
    if (real.length && new Set(real.map((s) => s.family)).size < real.length) p.push(`ai.seats.${panel}: the three seats must be models from three different families`);
  }
  const fixtureSeats = [...c.ai.seats.deconstruct, ...c.ai.seats.review].filter((s) => c.ai.providers[s.provider]?.kind === 'fixture');
  if (c.ai.enabled && c.demo.enabled && fixtureSeats.length && c.auth.mode === 'oidc') p.push('the fixture model is for tests only and may not score requests when people sign in for real');
  if (c.auth.mode === 'demo' && !c.demo.enabled) p.push('auth.mode is demo, but demo.enabled is false: demo sign-in is only allowed in a demo copy');
  if (c.auth.mode === 'oidc') {
    const o = c.auth.oidc;
    if (!o.clientId) p.push('auth.oidc.clientId is required for sign-in');
    if (o.preset === 'entra' && !o.tenantId && !o.issuer) p.push('auth.oidc.tenantId is required for Microsoft Entra ID');
    if (o.preset === 'generic' && !o.issuer) p.push('auth.oidc.issuer is required for a generic OIDC provider');
  }
  if (c.store.kind === 'firestore' && !c.store.firestore.projectId) p.push('store.firestore.projectId is required');
  if (c.files.kind === 'gcs' && !c.files.gcs.bucket) p.push('files.gcs.bucket is required');
  if (c.files.kind === 'azure' && !c.files.azure.account) p.push('files.azure.account is required');
  if (c.notices.email === 'smtp' && !c.notices.smtp.host) p.push('notices.smtp.host is required');
  if (c.notices.email === 'graph' && (!c.notices.graph.tenantId || !c.notices.graph.sender)) p.push('notices.graph.tenantId and notices.graph.sender are required');
  if (c.sis.kind === 'webhook' && !/^https:\/\//.test(c.sis.webhook.url)) p.push('sis.webhook.url must be an https address');
  if (c.workflow.fee.amount < 0) p.push('workflow.fee.amount cannot be negative');
  if (!c.workflow.terms.includes(c.workflow.currentTerm)) p.push('workflow.currentTerm must be one of workflow.terms');
  if (/(sk-|AIza|-----BEGIN)/.test(JSON.stringify(c))) p.push('the configuration appears to hold a secret: put secrets in environment variables and name the variable here');
  return p;
}

export function validate(c: unknown): Config {
  const r = validator.validate(c);
  const problems = r.valid ? [] : r.problems.map((x) => `${(x as { path?: string; instancePath?: string }).path ?? (x as { instancePath?: string }).instancePath ?? ''}: ${x.message}`);
  if (!problems.length) problems.push(...crossChecks(c as Config));
  if (problems.length) throw new ConfigProblems(problems);
  return c as Config;
}

export function loadConfig(o: { file?: string; env?: NodeJS.ProcessEnv; overrides?: unknown } = {}): Config {
  const env = o.env ?? process.env;
  const file = o.file ?? env.CPL_CONFIG;
  let c: unknown = DEFAULTS;
  if (file) c = deepMerge(c, readConfigFile(file));
  c = deepMerge(c, envOverrides(env));
  if (o.overrides) c = deepMerge(c, o.overrides);
  return validate(c);
}

export const configVersion = (c: Config): string => createHash('sha256').update(canonical(c)).digest('hex').slice(0, 12);

/** Settings an administrator may change on the settings screen (dotted paths, prefixes allowed). */
export const SAFE_EDITS: readonly string[] = ['ai.enabled', 'ai.spread', 'ai.creditSpread', 'ai.reruns', 'ai.seats', 'workflow.steps', 'workflow.scoreBeforeAi', 'workflow.autoSendToSis', 'workflow.fee.amount', 'workflow.maxCreditsPerRequest', 'workflow.maxCreditsPerEvaluatorPerStudent', 'workflow.currentTerm', 'matching', 'notices.templates', 'demo.banner'];

export const isSafePath = (path: string) => SAFE_EDITS.some((s) => path === s || path.startsWith(`${s}.`));

/** The configuration for display: every value whose name suggests a secret is hidden (only env var names are kept anyway). */
export function redacted(c: Config): unknown {
  const walk = (v: unknown, k = ''): unknown => (isObj(v) ? Object.fromEntries(Object.entries(v).map(([kk, vv]) => [kk, walk(vv, kk)])) : Array.isArray(v) ? v.map((x) => walk(x)) : /secret|password|token|key$/i.test(k) && !/Env$/.test(k) ? '••••' : v);
  return walk(c);
}

/** Sets one dotted path in a nested object, returning a new object. */
export function setPath(o: Record<string, unknown>, path: string, value: unknown): Record<string, unknown> {
  const parts = path.split('.');
  if (parts.some((p) => p === '__proto__' || p === 'constructor' || p === 'prototype')) throw new Error('bad path');
  const out = structuredClone(o);
  let cur: Record<string, unknown> = out;
  for (const p of parts.slice(0, -1)) cur = (cur[p] = isObj(cur[p]) ? cur[p] : {}) as Record<string, unknown>;
  cur[parts.at(-1)!] = value;
  return out;
}
