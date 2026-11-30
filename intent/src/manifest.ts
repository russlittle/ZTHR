/**
 * The build manifest: the bill of materials the factory starts from. Every line is a part, with where it comes from
 * (make or buy, in a manufacturing engineer's terms), why the schematic calls for it, which balloons it builds, and the
 * journeys that will prove it. Parts come from the part library: the built blocks, and the catalogue of parts every
 * app needs. What neither holds is made new for this intent, and shown as such, before the factory is asked to build.
 *
 * Every line is worked out by rule from the datum, so the same schematic always gives the same manifest, and a part
 * nobody can trace to a balloon or a default is never on it.
 */
import catalogData from '../catalog/catalog.json' with { type: 'json' };
import commonData from '../catalog/top50.json' with { type: 'json' };
import delightData from '../catalog/delight.json' with { type: 'json' };
import adminData from '../catalog/admin.json' with { type: 'json' };
import intentData from '../catalog/intent.json' with { type: 'json' };
import housekeepingData from '../catalog/housekeeping.json' with { type: 'json' };
import groupsData from '../catalog/groups.json' with { type: 'json' };
import baselineData from '../catalog/baseline.json' with { type: 'json' };
import type { Ballooned } from './frame.ts';
import { chosenJourneys } from './journeys.ts';
import type { Prepared } from './pipeline.ts';
import { outcomeGauges } from './release.ts';
import { anyApi, anyTraining, apiOn, featureId } from './interfaces.ts';
import { connector } from './connectors.ts';
import { RULES } from './derive.ts';
import { answering, expand, sentences, weigh, CANDIDATE, MODIFY, STOCK, type Match, type Weighed } from './answers.ts';
const toolName = (id: string) => connector(id)?.name ?? id;

/** Make or buy: where a part on the manifest will come from. */
export type Source = 'stock' | 'modify' | 'make: catalogued' | 'make: new';
export const SOURCE_LABEL: Record<Source, string> = {
  stock: 'Standard assembly, as is',
  modify: 'Standard assembly, extended',
  'make: catalogued': 'Catalogued part, to make',
  'make: new': 'Custom assembly, new',
};
export const SOURCE_WHAT: Record<Source, string> = {
  stock: 'A standard assembly in the library: built, tested and held to a mutation floor. Used as it is.',
  modify: 'A standard assembly covers part of it. The factory extends that assembly, and the extension is merged back into the library.',
  'make: catalogued': 'On the standard parts list but not built yet. The factory makes it to the catalogue’s spec, once, and it joins the library for every app after.',
  'make: new': 'Nothing in the library or the catalogue does this. The factory makes a custom assembly for this intent, from the balloons below, out of standard assemblies and parts.',
};

/** Who keeps a line working after it ships. */
export type Maintainer = 'fleet' | 'local';
export const MAINTAINER_LABEL: Record<Maintainer, string> = { fleet: 'The fleet', local: 'Your team' };
export const MAINTAINER_WHAT: Record<Source, string> = {
  stock: 'The fleet maintains it. Every fix and update to the assembly is pushed to every app that uses it.',
  modify: 'The fleet maintains it once the extension is merged into the library; from then on every app that uses it gets each update.',
  'make: catalogued': 'The fleet maintains it once it is made and in the library; every app that uses it after gets each update.',
  'make: new': 'Your team maintains it: it exists only in this app, held by this intent’s journeys.',
};
export const BASELINE = baselineData as { name: string; what: string; parts: { part: string; why: string }[] };

export interface Reason {
  readonly text: string;
  readonly balloons: readonly number[];
}

export interface Line {
  /** Find number, as on a bill of materials: the order the factory builds in. */
  readonly find: number;
  readonly part: string;
  readonly group: string;
  readonly gives: string;
  readonly source: Source;
  /** The library block it comes from or extends. */
  readonly from: string | null;
  readonly library: readonly { name: string; tests: number; mutationFloor: number | null; requires: readonly string[] }[];
  readonly why: readonly Reason[];
  readonly balloons: readonly number[];
  readonly journeys: readonly string[];
  /** Who keeps it working after it ships. */
  readonly maintainedBy: Maintainer;
  /** For a custom assembly: the find numbers of the parts and assemblies it is made from. */
  readonly uses: readonly number[];
  /** Inherited from the team's minimum starting point, whatever the intent says. */
  readonly floor: boolean;
  /**
   * Library blocks that answer part of this line, below the line where one is added as it is, and what the factory
   * decided for each: extend the block (it is then a line of its own) or make the part, with the measures and reason.
   */
  readonly weighed: readonly Weighed[];
}

export interface Manifest {
  readonly lines: readonly Line[];
  /** Balloons, and what builds each. A balloon nothing builds is a gap to close before the factory starts. */
  readonly trace: readonly { balloon: number; text: string; slot: string; by: readonly number[]; note: string | null; weighed: readonly Weighed[] }[];
  readonly counts: Record<Source, number>;
  readonly maintained: Record<Maintainer, number>;
  readonly baseline: { readonly name: string; readonly what: string; readonly count: number };
  readonly gaps: readonly { balloon: number; text: string; why: string }[];
  /**
   * Statements the person wrote that are not made as custom assemblies, each with why: a rule, content or standard
   * held by the lines that enforce or show it, or a part the library answers in full, built by the blocks that answer it.
   */
  readonly held: readonly { balloon: number; text: string; kind: Kind | 'answered'; by: readonly number[]; blocks: readonly string[] }[];
  /** What the intent says is not done here, and the parts and blocks that therefore stay off the manifest. */
  readonly denied: readonly (Denial & { parts: readonly string[]; blocks: readonly string[]; rules: readonly string[] })[];
}

interface Part {
  name: string;
  gives: string;
  group: string;
  coverage: 'yes' | 'partial' | 'none';
  from: string | null;
}

const LIB = (catalogData as { blocks: { name: string; purpose: string; requires: string[]; tests: number; mutationFloor?: number }[] }).blocks;
const PARTS = (() => {
  const groups = (groupsData as { groups: Record<string, string[]> }).groups;
  const groupOf = new Map(Object.entries(groups).flatMap(([g, ns]) => ns.map((n) => [n, g] as const)));
  type E = { name: string; gives: string; studentAdvocate?: { coverage: 'yes' | 'partial' | 'none'; from?: string } };
  const all: E[] = [
    ...(commonData as { blocks: E[] }).blocks,
    ...(delightData as { delighters: E[]; visual: E[] }).delighters,
    ...(delightData as { delighters: E[]; visual: E[] }).visual,
    ...(adminData as { blocks: E[] }).blocks,
    ...(intentData as { parts: E[] }).parts,
    ...(housekeepingData as { parts: E[] }).parts,
  ];
  return new Map<string, Part>(all.map((e) => [e.name, { name: e.name, gives: e.gives, group: groupOf.get(e.name) ?? 'Other', coverage: e.studentAdvocate?.coverage ?? 'none', from: e.studentAdvocate?.from ?? null }]));
})();

/** The order foundations are laid: what records and decides first, what people see last, this intent's features on top. */
export const BUILD_ORDER = ['Trust and evidence', 'Identity and access', 'Data', 'Work and integrations', 'Content', 'Experience', 'Appearance', 'Data movement and reporting', 'Library', 'Intent', 'This intent'] as const;

/** The library blocks a catalogue line names in its coverage note ("store and runtime: …"). */
export function blocksIn(from: string | null): string[] {
  if (!from) return [];
  const head = from.split(':')[0]!;
  return LIB.map((b) => b.name).filter((n) => new RegExp(`(^|[ ,]|and )${n.replace('-', '\\-')}($|[ ,])`).test(head));
}

interface Ctx {
  readonly p: Prepared;
  readonly st: readonly Ballooned[];
  readonly kinds: ReadonlySet<string>;
  /** Balloons whose whole statement rules something out: never a reason to call for a part by its words. */
  readonly ruledOut: ReadonlySet<number>;
}

/** A rule that calls for parts; a keyword rule carries its words, a derived rule its id, so a denial can find them. */
type When = ((c: Ctx) => Reason | null) & { re?: RegExp; rule?: string };

/**
 * Whether words a rule matched sit in a clause that says the thing is not there: "no payments", "never takes a
 * card", "payment details are never kept here". A rule fires on what the intent asks for, never on what it rules out.
 */
export function negated(text: string, at: number, length: number): boolean {
  const stops = /[,;.:!?]/g;
  let start = 0;
  let end = text.length;
  for (const m of text.matchAll(stops)) {
    if (m.index < at) start = m.index + 1;
    else if (m.index >= at + length) {
      end = m.index;
      break;
    }
  }
  const before = text.slice(start, at);
  const after = text.slice(at + length, end);
  return /\b(no|never|not|without|nor)\s+((takes?|taking|handles?|accepts?|keeps?|stores?|process(es)?|collects?|any)\s+)?(\S+\s+)?$/i.test(before) || /^\W*(\S+\s+){0,2}(are|is|be)\s+(never|not)\s+(kept|stored|held|taken|handled|processed|collected|accepted)\b/i.test(after);
}
/** Whether a rule's words appear in a text other than where the text rules them out. */
export function asks(re: RegExp, text: string): boolean {
  const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);
  return [...text.matchAll(g)].some((m) => !negated(text, m.index, m[0].length));
}
const said = (re: RegExp, text: string): When =>
  Object.assign(
    (c: Ctx) => {
      const hits = c.st.filter((s) => !c.ruledOut.has(s.balloon) && (asks(re, s.text) || (s.words ? asks(re, s.words) : false)));
      return hits.length ? { text, balloons: hits.map((s) => s.balloon) } : null;
    },
    { re },
  );
const rule = (id: string, text: string): When =>
  Object.assign(
    (c: Ctx) => {
      const hits = c.st.filter((s) => s.supplied.kind === 'derived' && s.supplied.rule === id && !c.ruledOut.has(s.balloon));
      return hits.length ? { text, balloons: hits.map((s) => s.balloon) } : null;
    },
    { rule: id },
  );
const feel = (term: string, text: string): When => (c) => {
  const hits = c.st.filter((s) => s.supplied.kind === 'lexicon' && s.supplied.term === term);
  return hits.length ? { text, balloons: hits.map((s) => s.balloon) } : null;
};
const journey = (kind: string, text: string): When => (c) => (c.kinds.has(kind) ? { text, balloons: [] } : null);
const slot = (sl: string, text: string): When => (c) => {
  const hits = c.st.filter((s) => s.slot === sl);
  return hits.length ? { text, balloons: hits.map((s) => s.balloon) } : null;
};
const other = (text: string): When => (c) => {
  const hits = c.st.filter((s) => s.slot === 'people' && /other side/.test(s.text));
  return hits.length ? { text, balloons: hits.map((s) => s.balloon) } : null;
};
const always = (text: string): When => () => ({ text, balloons: [] });
const sheet = (on: (c: Ctx) => boolean, text: (c: Ctx) => string): When => (c) => (on(c) ? { text: text(c), balloons: [] } : null);
const reachText = (c: Ctx, what: string) => (c.p.options.api.reach === 'all' ? `${what} for every feature` : `${what} for ${c.p.options.api.features.length} feature${c.p.options.api.features.length === 1 ? '' : 's'}`);

/**
 * What the intent rules out, derived from its own words, never from a hand list. Two kinds:
 *
 * - Elsewhere: a thing the intent puts outside the app ("payment details are never kept here", "never takes card
 *   numbers", "a separate payment system", "payments are handled elsewhere"). Every rule that would call for it is
 *   refused, by its words or by the derived rule its words trigger, and so is every rule that asks only for parts those
 *   refused rules named: the same thing reached by another word. The library blocks those parts come from, and the
 *   blocks that answer the thing itself, stay off the manifest.
 * - Scope: a non-goal, or an item the intent lists under "It will not:". Its words never call for a part, so a thing
 *   left out on purpose cannot reach the manifest by keyword; a part the intent asks for elsewhere, in words of its
 *   own, still comes.
 *
 * A "Never:" guard ("never: a message is sent during quiet hours") forbids a behaviour the app must prevent, so it
 * calls for the parts that prevent it, and is not a ruling-out.
 */
export interface Denial {
  readonly id: string;
  readonly kind: 'elsewhere' | 'scope';
  /** What is ruled out, in the intent's words. */
  readonly what: string;
  readonly text: string;
  readonly balloons: readonly number[];
}

const HANDLE = '(?:takes?|taking|handles?|handling|process(?:es)?|processing|keeps?|keeping|stores?|storing|collects?|collecting|accepts?|accepting|holds?|holding)';
const DONE = '(?:kept|stored|held|taken|handled|processed|collected|accepted)';
const PHRASE = "([a-z][a-z' -]{1,40}?)";
const ELSEWHERE: readonly RegExp[] = [
  new RegExp(`\\b${PHRASE}\\s+(?:are|is)\\s+(?:never|not)\\s+${DONE}\\b`, 'gi'),
  new RegExp(`\\b(?:never|not|no|does not|do not|will not|won't|cannot)\\s+${HANDLE}\\s+(?:any\\s+)?${PHRASE}(?=[,;.:]|\\s+(?:here|in|by|on|at|for|from|elsewhere|outside)\\b|$)`, 'gi'),
  new RegExp(`\\b(?:a|the|their|its|our|university's|college's)?\\s*separate\\s+([a-z][a-z-]{2,30})\\s+(?:system|service|provider)\\b`, 'gi'),
  new RegExp(`\\b${PHRASE}\\s+(?:are|is)\\s+(?:taken|handled|processed|kept)\\s+(?:elsewhere|outside)\\b`, 'gi'),
];
const LEAD = /^(?:the|a|an|any|all|their|its|our|your|this|that|these|those)\s+/i;
const slugOf = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/** The things a text puts outside the app, each as the phrase the text uses for it. */
export function elsewhere(text: string): string[] {
  const out = new Set<string>();
  for (const clause of text.split(/[.;]\s+|,\s+(?=only|but|except|so)\b/i)) {
    for (const re of ELSEWHERE) for (const m of clause.matchAll(re)) {
      const what = m[1]!.trim().replace(LEAD, '').replace(/\s+(here|there)$/i, '').trim();
      if (what.length >= 3 && !/^(it|this|that|they|them|anything|something|nothing|one)$/i.test(what)) out.add(what.toLowerCase());
    }
  }
  return [...out];
}

/** The items a text lists under "It will not:" (or "will not:", "won't:"). */
export function willNot(text: string): string[] {
  const m = /\b(?:it\s+)?(?:will not|won't|does not|shall not)\s*:\s*(.+)$/is.exec(text);
  if (!m) return [];
  return m[1]!
    .split(/\s*(?:;|\n|,\s*(?:or|and)?\s*|\s+or\s+)\s*/)
    .map((x) => x.replace(/^[-*\s]+|[.\s]+$/g, '').trim())
    .filter((x) => x.length >= 3);
}

export function ruledOut(p: Pick<Prepared, 'statements' | 'model'>): Denial[] {
  const out = new Map<string, { kind: Denial['kind']; what: string; balloons: Set<number> }>();
  const note = (kind: Denial['kind'], what: string, balloon: number | null) => {
    const id = `${kind}:${slugOf(what)}`;
    const e = out.get(id) ?? { kind, what, balloons: new Set<number>() };
    if (balloon !== null) e.balloons.add(balloon);
    out.set(id, e);
  };
  for (const s of p.statements) {
    if (s.slot === 'nonGoals') note('scope', s.text, s.balloon);
    if (s.supplied.kind === 'lexicon') continue;
    for (const w of willNot(s.text)) note('scope', w, s.balloon);
    for (const w of elsewhere(s.text)) note('elsewhere', w, s.balloon);
  }
  for (const t of p.model.context) {
    for (const w of willNot(t)) note('scope', w, null);
    for (const w of elsewhere(t)) note('elsewhere', w, null);
  }
  // One thing said two ways ("payment", "payment details") is one ruling, under the shorter phrase.
  const all = [...out.entries()];
  const within = (a: string, b: string) => a !== b && new RegExp(`\\b${b.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(a);
  for (const [id, e] of all) {
    const general = all.find(([, o]) => o.kind === e.kind && e.kind === 'elsewhere' && within(e.what, o.what));
    if (!general) continue;
    for (const b of e.balloons) general[1].balloons.add(b);
    out.delete(id);
  }
  return [...out.entries()]
    .map(([id, e]) => ({
      id,
      kind: e.kind,
      what: e.what,
      text: e.kind === 'elsewhere' ? `The intent puts ${e.what} outside this app, so no part takes or keeps ${e.what}` : `The intent leaves out ${e.what}: its words call for no part`,
      balloons: [...e.balloons].sort((a, b) => a - b),
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
}

/**
 * What calls for each part. The floor is on every app's manifest: what the title block's defaults and the
 * factory's own evidence need. Everything else is called for by something on the schematic.
 */
const CALLS: readonly { parts: readonly string[]; when: When }[] = [
  // People and who may see what.
  { parts: ['Authentication', 'User accounts'], when: slot('people', 'People use it, so each signs in to their own') },
  { parts: ['Authorization', 'Roles and permissions (RBAC)', 'Row-level security controls', 'Permission explainer'], when: other('More than one kind of person uses it, and each may see only their part') },
  { parts: ['Authorization', 'Roles and permissions (RBAC)', 'Row-level security controls', 'Permission explainer'], when: rule('staff-view', 'Staff see records that belong to someone else') },
  { parts: ['Organizations and teams'], when: said(/\b(college|office|organi[sz]ation|team|department|school|clinic)\b/i, 'People belong to an organisation and an office within it') },
  { parts: ['Privacy: consent, export, erasure', 'Your whole record'], when: said(/\b(permission|consent|grant|share|shared|withdraw|revoke|take back)\b/i, 'Access is granted by the person and can be taken back') },
  { parts: ['Tamper-evident audit chain', 'Field provenance'], when: rule('staff-view', 'Someone else reads a person’s records, so every read is recorded') },
  // Reaching people.
  { parts: ['Notifications', 'Email', 'Background jobs and scheduling'], when: rule('contacts-people', 'It contacts people') },
  { parts: ['Reminders that stop'], when: said(/\bremind/i, 'Reminders, which must stop the moment the thing is done') },
  { parts: ['Dates and time zones'], when: said(/\b(due|deadline|quiet hours|time zone|date|weekday|weekend|overnight)\b/i, 'Dates, deadlines, quiet hours and time zones') },
  { parts: ['Calendar and booking', 'Find a time'], when: said(/\b(appointment|booking|book|meeting|calendar|schedule a)\b/i, 'People book time') },
  { parts: ['Notifications'], when: journey('by text', 'A journey is walked from the message alone') },
  // Money, irreversible acts and outside services.
  { parts: ['Receipts', 'Independent second implementation', 'Decision tables'], when: rule('money', 'Money is involved: every amount is a critical calculation, written twice and compared') },
  { parts: ['Payments'], when: said(/\b(pay online|(?<!\b(in|of|free of) )charges?|payments?|refunds?|checkout)\b/i, 'People pay in the app') },
  { parts: ['Undo anything', 'Receipts'], when: rule('irreversible', 'Something cannot be undone once done, so everything else can be') },
  { parts: ['Outbound HTTP', 'Runs', 'Webhooks'], when: rule('outside-service', 'It calls a service outside the app') },
  // Data in and out.
  { parts: ['Ingest connectors', 'Mapping studio', 'Quarantine and repair'], when: said(/\b(already in place|existing system|records system|import|spreadsheet)\b/i, 'Data comes from a system already in place') },
  { parts: ['Ingest connectors', 'Quarantine and repair', 'Is it me or is it down?'], when: slot('prerequisites', 'It depends on inputs that will sometimes be missing or late') },
  { parts: ['Report builder', 'Why am I seeing this?'], when: said(/\b(see who|struggling|at risk|flag|dashboard|report|overview)\b/i, 'People see a view across others, flagged by a rule that must explain itself') },
  { parts: ['Search'], when: said(/\b(find|search|look up)\b/i, 'People find things') },
  { parts: ['File upload and storage', 'Document parsing'], when: said(/\b(upload|document|scan|photo|attach|file)\b/i, 'People bring documents') },
  { parts: ['Chat', 'Model guard', 'AI model gateway', 'Safety router'], when: said(/\b(chat|assistant|ai|ask (a|any|their) questions?|answers? (their )?questions)\b/i, 'People ask in their own words') },
  { parts: ['Safety router'], when: said(/\b(student|patient|crisis|housed|homeless|food|shut-?off|evict)/i, 'People it serves may be in crisis; a crisis message is routed to a safety reply first') },
  // Measures.
  { parts: ['Product analytics'], when: slot('measures', 'Measures are counted from what people do, with their consent') },
  { parts: ['Metrics and tracing'], when: (c) => {
    const hits = c.st.filter((s) => s.slot === 'measures' && /\b(second|minute|ms|fast|within)\b/i.test(`${s.text} ${s.tolerance ?? ''}`));
    return hits.length ? { text: 'A measure is held to a time', balloons: hits.map((s) => s.balloon) } : null;
  } },
  // How it should feel.
  { parts: ['Density budget', 'Palettes'], when: feel('calm', 'You said calm: one primary action, quiet colour') },
  { parts: ['Caching', 'Metrics and tracing'], when: feel('snappy', 'You said snappy: answers inside the feedback budget, measured on every walk') },
  { parts: ['Density budget', 'Progress you can feel'], when: feel('at a glance', 'You said at a glance') },
  { parts: ['Teaching empty states'], when: feel('friendly', 'You said friendly') },
  { parts: ['Brand themes'], when: feel('professional', 'You said professional') },
  { parts: ['Progressive web features'], when: feel('on a phone', 'You said on a phone') },
  { parts: ['Progressive web features'], when: rule('phone', 'It is used on a phone') },
  { parts: ['Reading comfort'], when: feel('easy to read', 'You said easy to read') },
  // Journeys the person added.
  { parts: ['Internationalization', 'Your language'], when: journey('another language', 'A journey is walked with the app in another language') },
  { parts: ['Teaching empty states', 'Contextual help'], when: journey('first time', 'A journey is walked by someone new') },
  { parts: ['Pick up where you left off', 'Smart defaults'], when: journey('returning', 'A journey is walked by someone who does this often') },
  { parts: ['Permission explainer'], when: journey('refusal', 'Refusal journeys need a plain reason for every no') },
  // The factory spec sheet: what is switched on beyond the screens.
  { parts: ['API keys and tokens', 'Rate limiting and abuse protection', 'Roles and permissions (RBAC)', 'Row-level security controls', 'Tamper-evident audit chain'], when: sheet((c) => anyApi(c.p.options), (c) => `Spec sheet: the API is switched on ${reachText(c, '').trim()}, held to the same roles, row-level rules and audit as the screens`) },
  { parts: ['Event catalogue', 'Webhooks'], when: sheet((c) => anyApi(c.p.options) && c.p.options.api.events, () => 'Spec sheet: switched-on features send events') },
  { parts: ['Agent tools (MCP)', 'Model guard'], when: sheet((c) => anyApi(c.p.options) && c.p.options.api.agents, () => 'Spec sheet: agents may use the switched-on features, each acting for one person') },
  { parts: ['Event catalogue', 'Webhooks', 'Scheduled exports', 'Warehouse sync'], when: sheet((c) => c.p.options.connect.feed, () => 'Spec sheet: systems already in place take a feed of data') },
  { parts: ['Ticket sync', 'Outbound HTTP'], when: sheet((c) => c.p.options.connect.tickets !== 'none', (c) => `Spec sheet: factory progress goes to ${toolName(c.p.options.connect.tickets)}`) },
  { parts: ['Wiki publishing', 'Outbound HTTP'], when: sheet((c) => c.p.options.connect.wiki !== 'none', (c) => `Spec sheet: the docs are published to ${toolName(c.p.options.connect.wiki)}`) },
  { parts: ['Outbound HTTP'], when: sheet((c) => c.p.options.connect.chat !== 'none', (c) => `Spec sheet: a note goes to ${toolName(c.p.options.connect.chat)} as each station finishes`) },
  { parts: ['Single sign-on'], when: (c) => {
    const hits = c.st.filter((s) => s.slot === 'people');
    return hits.length ? { text: `People sign in with ${toolName(c.p.options.connect.identity)}, as the spec sheet sets`, balloons: hits.map((s) => s.balloon) } : null;
  } },
  { parts: ['Training modules'], when: sheet((c) => anyTraining(c.p.options), () => 'Spec sheet: training is published as a cmi5 course') },
  { parts: ['Report a problem', 'Triage board', 'Defect from ticket', 'Feature flags', 'Notifications'], when: sheet((c) => c.p.options.feedback !== 'off', (c) => `Spec sheet: people can report a problem ${c.p.options.feedback === 'everywhere' ? 'in every environment' : 'in development, test and UAT'}, switchable at any time`) },
  { parts: ['Privacy: consent, export, erasure'], when: journey('take back', 'A journey takes permission back') },
  // Housekeeping that only some apps need, called for by what the schematic says.
  { parts: ['Money and rounding'], when: rule('money', 'Money is involved: whole minor units, one rounding rule, splits that add back to the total') },
  { parts: ['Money and rounding'], when: said(/\b(bill|fee|price|cost|balance|amount|dollars?|\$\d)/i, 'Amounts of money appear on screen and in records') },
  { parts: ['Names, addresses and phone numbers', 'Terms and consent versions'], when: slot('people', 'People give their names and contact details, and agree to terms') },
  { parts: ['Bounces and unsubscribes', 'Notification preferences and digests'], when: rule('contacts-people', 'It contacts people, who choose how often and can always stop it') },
  { parts: ['Notification preferences and digests'], when: said(/\b(remind|notify|alert|message|text|email)/i, 'It sends messages, so each person chooses how and how often') },
  { parts: ['API versioning and deprecation'], when: sheet((c) => anyApi(c.p.options), () => 'Spec sheet: the API is open, so its versions are kept and retired on notice') },
  { parts: ['Upload safety'], when: said(/\b(upload|document|scan|photo|attach|file)\b/i, 'People bring files, which are checked before they are used') },
  { parts: ['Trash and restore', 'Data retention sweeper'], when: said(/\b(trash|deleted|restored?|undelete|recycle)\b/i, 'Deleted things go to a trash and can be restored, and the trash is swept on a schedule') },
  { parts: ['Edit conflicts'], when: said(/\b(conflicts?|two places|both (edits|copies)|at the same time)\b/i, 'The same thing can be changed in two places, and neither change is lost') },
  { parts: ['Admin console', 'Account lifecycle'], when: said(/\badmin(istrator)?s?\b/i, 'An admin manages the people who use it') },
  { parts: ['API keys and tokens', 'Account lifecycle'], when: said(/\b(app passwords?|tokens?|devices?|remote(ly)? wipe)\b/i, 'Each device signs in with its own credential, which can be revoked') },
  { parts: ['Idempotent requests', 'Timeouts, retries and circuit breakers'], when: said(/\b(resumes?|dropped connection|retr(y|ies)|in pieces)\b/i, 'Work that is interrupted picks up where it stopped, and a repeat does nothing twice') },
  { parts: ['Long tasks with progress'], when: said(/\b(thumbnails?|previews?|transcod\w*|convert\w*)\b/i, 'Slow work runs in the background and shows its progress') },
  { parts: ['Authorization', 'Roles and permissions (RBAC)', 'Permission explainer', 'Rate limiting and abuse protection'], when: said(/\b(share|shares|shared|sharing|by a link)\b/i, 'People share with others, so each grant says exactly what it allows, and public links are rate limited') },
  { parts: ['Load and soak checks'], when: said(/\b(\d{1,3}(,\d{3})+|thousands?|millions?|at scale)\b/i, 'It is held to work at volume, so volume is tested') },
  { parts: ['Folders and paths'], when: said(/\b(folders?|directories|sync(s|ed|ing)?)\b/i, 'Things nest in folders, and whatever syncs them needs to see what changed without a rescan') },
  { parts: ['Locks and leases'], when: said(/\b(locks?|locked|two places|at the same time|save over)\b/i, 'Two people can change the same thing, so one holds it while saving and the hold ends on its own') },
  { parts: ['Public pages: metadata and sitemap'], when: said(/\b(public|website|landing page|anyone can see|search engines?)\b/i, 'Some pages are public') },
  { parts: ['Is it me or is it down?'], when: journey('missing input', 'A journey is walked with an input missing or late') },
];

/**
 * What the intent's rulings-out refuse: the rules that would call for a thing put elsewhere, by its words or by the
 * derived rule its words trigger; then every rule that asks only for parts those rules named; then the library blocks
 * those parts come from and the blocks that answer the thing itself.
 */
export function refusals(rulings: readonly Denial[]): {
  calls: Set<(typeof CALLS)[number]>;
  parts: Set<string>;
  blocks: Set<string>;
  by: Map<string, { parts: string[]; blocks: string[]; rules: string[] }>;
} {
  const calls = new Set<(typeof CALLS)[number]>();
  const parts = new Set<string>();
  const blocks = new Set<string>();
  const by = new Map<string, { parts: string[]; blocks: string[]; rules: string[] }>();
  for (const d of rulings.filter((x) => x.kind === 'elsewhere')) {
    // The thing in the intent's words, and in the words people use for the same thing (the needs lexicon).
    const said = [d.what, ...expand(d.what).words].join(' ');
    const rules = new Set(RULES.filter((r) => r.when.test(said)).map((r) => r.id));
    const direct = CALLS.filter((c) => (c.when.re && new RegExp(c.when.re.source, c.when.re.flags.replace('g', '')).test(said)) || (c.when.rule && rules.has(c.when.rule)));
    const named = new Set(direct.flatMap((c) => c.parts));
    const mine = CALLS.filter((c) => direct.includes(c) || c.parts.every((x) => named.has(x)));
    // A part another rule still calls for is not ruled out with it: only parts no other rule names go, with their blocks.
    const gone = [...named].filter((x) => !CALLS.some((c) => !mine.includes(c) && c.parts.includes(x)));
    const own = new Set<string>(gone.flatMap((x) => blocksIn(PARTS.get(x)?.from ?? null)));
    for (const m of answering(d.what)) if (m.confidence >= MODIFY) own.add(m.block);
    for (const c of mine) calls.add(c);
    for (const x of gone) parts.add(x);
    for (const b of own) blocks.add(b);
    by.set(d.id, { parts: gone.sort(), blocks: [...own].sort(), rules: [...rules].sort() });
  }
  return { calls, parts, blocks, by };
}

/**
 * What kind of thing a statement the person wrote is, decided by rule before anything is made for it. Only a part
 * becomes an assembly. A rule ("only the faculty committee awards credit", "fees are for the service, never per
 * credit") is enforced by the blocks that do the work and proved by a refusal journey; content ("students are told
 * credit may not transfer") is copy a part shows; a standard ("follows CAEL's Ten Standards and SUNY Policy 2023-8")
 * is a checklist the evidence must satisfy.
 */
export type Kind = 'part' | 'rule' | 'content' | 'standard';
const STANDARD_NAMES = /\b(CAEL|Middle States|NYSED|FERPA|GDPR|HIPAA|PCI DSS|WCAG|Section 508|ADA Title|Title (?:II|IV|IX)|NIST|CMMC|SOC 2|ISO \d{4,5}|[A-Z]{2,} Policy|Policy \d{4}-\d+|Standards? for)\b/g;
const CAPABILITY = /\b(can (?:see|run|pause|withdraw|attach|enter|upload|produce|pull|check|score|export|find|search|switch|choose|follow|sign)|must be able to|(?:is|are) shown|shows?\b|produces?\b|sends?\b|runs?\b|enters?\b|uploads?\b|attach(?:es)?\b|view:|screen|front end|a list for|reports?\b|exports?\b|matched to|lines up|picks?\b|interviews?\b|cites?\b|rejects?\b|reruns?\b)/i;
export function classify(text: string): Kind {
  const t = text.trim();
  const named = t.match(STANDARD_NAMES)?.length ?? 0;
  if (/^(follows|meets|complies with|federal law|suny:|middle states|cael|nysed|accreditation)\b/i.test(t) || (named >= 2 && !CAPABILITY.test(t.replace(/\([^)]*\)/g, '')))) return 'standard';
  if (/\b(?:are|is|get|gets) (?:told|informed)\b|\bcan appeal\b|\bare given notice\b/i.test(t)) return 'content';
  // A rule limits what happens, in a sentence or two; a named feature ("A precedent library: …") or a long
  // description of what the app does is a part, whatever limits it also carries.
  const named2 = /^[^:]{3,60}:\s/.test(t);
  if (!named2 && t.split(/\s+/).length <= 30 && /\b(never|only|no|not|nothing|nobody|none)\b/i.test(t) && !CAPABILITY.test(t)) return 'rule';
  return 'part';
}

/** Balloons nothing builds on purpose, or that every part serves: never searched for. */
const NOT_BUILT = new Set(['nonGoals', 'assumptions', 'why', 'problem', 'people']);

export function manifest(p: Prepared): Manifest {
  const st = p.statements;
  const chosen = chosenJourneys(p);
  const kinds = new Set(chosen.flatMap((j) => (j.from ? [j.from.kind] : [])));
  const rulings = ruledOut(p);
  const ruled = new Set(rulings.filter((d) => d.kind === 'scope').flatMap((d) => d.balloons));
  // What follows from words said only where the intent rules them out is ruled out with them.
  const own = st.filter((s) => s.supplied.kind !== 'derived' && s.supplied.kind !== 'lexicon');
  for (const s of st) {
    if (s.supplied.kind !== 'derived' || !s.words) continue;
    const w = s.words.toLowerCase();
    const said = own.filter((o) => o.text.toLowerCase().includes(w));
    if (said.length && said.every((o) => ruled.has(o.balloon)) && !p.model.context.some((t) => t.toLowerCase().includes(w))) ruled.add(s.balloon);
  }
  const ctx: Ctx = { p, st, kinds, ruledOut: ruled };
  const by = new Map<string, { why: Reason[]; floor: boolean }>();
  const { calls: refusedCalls, parts: refusedParts, blocks: deniedBlocks, by: refusedBy } = refusals(rulings);
  const denied = rulings.map((d) => ({ ...d, parts: refusedBy.get(d.id)?.parts ?? [], blocks: refusedBy.get(d.id)?.blocks ?? [], rules: refusedBy.get(d.id)?.rules ?? [] }));
  // The team's minimum starting point comes first: every app inherits it, whatever the intent says.
  const calls: { parts: readonly string[]; when: When; floor?: true }[] = [
    ...BASELINE.parts.map((b) => ({ parts: [b.part], when: always(`${b.why} (inherited from the ${BASELINE.name})`), floor: true as const })),
    ...CALLS,
  ];
  for (const c of calls) {
    if (!c.floor && refusedCalls.has(c as (typeof CALLS)[number])) continue;
    const r = c.when(ctx);
    if (!r) continue;
    for (const name of c.parts) {
      if (!PARTS.has(name)) throw new Error(`the manifest calls for "${name}", which is not in the catalogue`);
      const e = by.get(name) ?? { why: [], floor: false };
      if (!e.why.some((w) => w.text === r.text)) e.why.push(r);
      // Inherited from the team minimum stays inherited, even when the intent also calls for it.
      e.floor = e.floor || !!c.floor;
      by.set(name, e);
    }
  }
  // Journeys prove parts through the balloons they walk: an outcome's gauge proves the parts that build that outcome.
  const gaugeIds = [...outcomeGauges(p).map((g) => g.id), ...chosen.map((j) => j.card.id)];
  const outcomes = st.filter((s) => s.slot === 'outcome');
  const slug = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'item';

  const journeysOf = (balloons: readonly number[], floor: boolean) =>
    floor ? gaugeIds : chosen.filter((j) => j.from && j.from.balloons.some((b) => balloons.includes(b))).map((j) => j.card.id).concat(outcomeGauges(p).filter(() => balloons.length > 0).map((g) => g.id)).filter((v, i, a) => a.indexOf(v) === i);
  const libraryOf = (names: readonly string[]) =>
    names.map((b) => {
      const l = LIB.find((x) => x.name === b)!;
      return { name: l.name, tests: l.tests, mutationFloor: l.mutationFloor ?? null, requires: l.requires };
    });

  const known: Omit<Line, 'find'>[] = [...by.entries()].map(([name, e]) => {
    const part = PARTS.get(name)!;
    const source: Source = part.coverage === 'yes' ? 'stock' : part.coverage === 'partial' ? 'modify' : 'make: catalogued';
    const blocks = blocksIn(part.from);
    const balloons = [...new Set(e.why.flatMap((w) => w.balloons))].sort((a, b) => a - b);
    return {
      part: name,
      group: part.group,
      gives: part.gives,
      source,
      from: part.from,
      library: libraryOf(blocks),
      why: e.why,
      balloons,
      uses: [],
      maintainedBy: 'fleet' as const,
      journeys: journeysOf(balloons, e.floor),
      floor: e.floor,
      weighed: [],
    };
  });

  // What no part does is made new: every outcome, and every behaviour the person asked for in their own words.
  // Each is an assembly of the parts that build its balloons, as a bill of materials nests parts under assemblies.
  const children = (s: Ballooned) => st.filter((x) => x !== s && (x.supplied.kind === 'derived' || x.supplied.kind === 'lexicon') && !!x.words && s.text.toLowerCase().includes(x.words.toLowerCase()));
  const STOP = new Set(['should', 'must', 'will', 'when', 'then', 'with', 'that', 'this', 'every', 'each', 'them', 'they', 'their', 'from', 'have', 'been', 'only', 'more', 'what', 'into', 'once', 'there', 'about', 'after', 'before']);
  const words = (t: string) => new Set((t.toLowerCase().match(/[a-z]{4,}/g) ?? []).filter((w) => !STOP.has(w)));
  const holds = (o: Ballooned) => {
    const w = words(o.text);
    return st.filter((s) => s !== o && (s.slot === 'measures' || (s.slot === 'constraints' && s.supplied.kind !== 'lexicon')) && [...words(s.text)].some((x) => w.has(x)));
  };
  const said = st.filter((s) => s.slot === 'constraints' && s.supplied.kind === 'person' && !/^(never|must not)\b/i.test(s.text) && !children(s).some((c) => c.supplied.kind === 'lexicon'));
  // Each statement is classified first: only a part is made. A part every sentence of which a library block answers
  // is built by those blocks, and is not made again.
  const kindOf = new Map(said.map((s) => [s.balloon, classify(s.text)] as const));
  const answeredBy = (text: string): string[] | null => {
    const out: string[] = [];
    for (const x of sentences(text)) {
      const m = answering(x).find((a) => a.confidence >= MODIFY && !deniedBlocks.has(a.block));
      if (!m) return null;
      if (!out.includes(m.block)) out.push(m.block);
    }
    return out.length ? out : null;
  };
  const libraryFor = new Map<number, string[]>();
  for (const s of [...outcomes, ...said]) {
    const b = answeredBy(s.text);
    if (b) libraryFor.set(s.balloon, b);
  }
  const asked = said.filter((s) => kindOf.get(s.balloon) === 'part' && !libraryFor.has(s.balloon));
  const madeOutcomes = outcomes.filter((o) => !libraryFor.has(o.balloon));
  const unansweredOf = (text: string) => sentences(text).filter((x) => !answering(x).some((a) => a.confidence >= MODIFY && !deniedBlocks.has(a.block)));
  const features: Omit<Line, 'find'>[] = [...madeOutcomes, ...asked].map((o) => {
    const held = holds(o);
    const kids = children(o);
    const gid = slug(o.text);
    const balloons = [...new Set([o.balloon, ...held.map((h) => h.balloon), ...kids.map((k) => k.balloon)])].sort((a, b) => a - b);
    return {
      maintainedBy: 'local' as const,
      part: `Custom assembly: ${o.text}`,
      group: 'This intent',
      gives: o.text,
      source: 'make: new' as const,
      from: null,
      library: [],
      why: [
        ...(apiOn(ctx.p.options, featureId(o.text)) ? [{ text: 'Spec sheet: its API is switched on', balloons: [] as number[] }] : []),
        { text: `${o.slot === 'outcome' ? 'An outcome on the schematic' : 'You asked for it in your own words'}; no library block answers ${unansweredOf(o.text).length === sentences(o.text).length ? 'it' : `"${unansweredOf(o.text).map((x) => x.replace(/[.;]$/, '')).join('"; "')}"`}`, balloons: [o.balloon] },
        ...(held.length ? [{ text: 'Held to these measures and rules', balloons: held.map((h) => h.balloon) }] : []),
        ...(kids.length ? [{ text: 'With what follows from it', balloons: kids.map((k) => k.balloon) }] : []),
      ],
      balloons,
      journeys: [gid, ...chosen.filter((j) => j.from?.balloons.some((b) => balloons.includes(b))).map((j) => j.card.id)].filter((v, i, a) => gaugeIds.includes(v) && a.indexOf(v) === i),
      uses: [],
      floor: false,
      weighed: [],
    };
  });
  const sources = new Map([...madeOutcomes, ...asked].map((o, i) => [o.balloon, i]));

  // The library, searched by meaning for everything the rules left to be made: every balloon no standard assembly
  // builds yet, and every custom assembly. A block that answers the need joins the manifest with the answer as its
  // reason. One that answers part of it is weighed by what it has earned against what is left to make: extended when
  // that is cheaper, so it joins as a block to extend, or else the part is made, and the decision is kept on the line.
  const standard = (l: Omit<Line, 'find'>) => l.source === 'stock' || l.source === 'modify';
  const builtByStandard = new Set(known.filter(standard).flatMap((l) => l.balloons));
  const unbuilt = (s: Ballooned) => !NOT_BUILT.has(s.slot) && s.supplied.kind !== 'lexicon';
  const refusedBlocks = deniedBlocks;
  void refusedParts;
  const carried = new Map<string, number>();
  known.forEach((l, i) => {
    if (standard(l)) for (const b of l.library) if (!carried.has(b.name)) carried.set(b.name, i);
  });
  const added = new Map<string, { source: 'stock' | 'modify'; why: Reason[] }>();
  const noted = new Map<number, Weighed[]>();
  const because = (why: Reason[], m: Match, balloon: number, w?: Weighed) => {
    const text = w ? `The library answers part of this: ${m.answer}. ${w.reason}` : `The library answers this: ${m.answer}`;
    const r = why.find((w) => w.text === text);
    if (r) {
      if (!r.balloons.includes(balloon)) why[why.indexOf(r)] = { text, balloons: [...r.balloons, balloon].sort((a, b) => a - b) };
    } else why.push({ text, balloons: [balloon] });
  };
  const extra = new Map<number, Reason[]>();
  for (const s of st.filter(unbuilt)) {
    const best = new Map<string, { m: Match; need: string }>();
    for (const x of sentences(s.text)) for (const m of answering(x)) if (!refusedBlocks.has(m.block) && (best.get(m.block)?.m.confidence ?? -1) < m.confidence) best.set(m.block, { m, need: x });
    for (const { m, need } of [...best.values()].sort((a, b) => b.m.confidence - a.m.confidence || a.m.block.localeCompare(b.m.block))) {
      let w: Weighed | undefined;
      if (m.confidence < MODIFY) {
        if (m.confidence < CANDIDATE) continue;
        w = weigh(need, m);
        if (!w.take) {
          noted.set(s.balloon, [...(noted.get(s.balloon) ?? []), w]);
          continue;
        }
      }
      const at = carried.get(m.block);
      if (at !== undefined) {
        const why = extra.get(at) ?? [];
        because(why, m, s.balloon, w);
        extra.set(at, why);
        continue;
      }
      const a = added.get(m.block) ?? { source: 'modify' as const, why: [] };
      because(a.why, m, s.balloon, w);
      added.set(m.block, { source: a.source === 'stock' || m.confidence >= STOCK ? 'stock' : 'modify', why: a.why });
    }
  }
  // A block already on the manifest is not one to make the part instead of: it is there.
  for (const [k, v] of noted) {
    const left = v.filter((m) => !added.has(m.block) && !carried.has(m.block));
    if (left.length) noted.set(k, left);
    else noted.delete(k);
  }
  const widened = known.map((l, i) => {
    const more = extra.get(i);
    if (!more) return l;
    const why = [...l.why, ...more];
    const balloons = [...new Set(why.flatMap((w) => w.balloons))].sort((a, b) => a - b);
    return { ...l, why, balloons, journeys: journeysOf(balloons, l.floor) };
  });
  const answered: Omit<Line, 'find'>[] = [...added.entries()].map(([name, a]) => {
    const block = LIB.find((x) => x.name === name)!;
    const balloons = [...new Set(a.why.flatMap((w) => w.balloons))].sort((x, y) => x - y);
    return { part: `Library block: ${name}`, group: 'Library', gives: block.purpose, source: a.source, from: name, library: libraryOf([name]), why: a.why, balloons, uses: [], maintainedBy: 'fleet' as const, journeys: journeysOf(balloons, false), floor: false, weighed: [] };
  });
  const onFeature = new Set<number>();
  const made = features.map((f, i) => {
    const o = [...sources.entries()].find(([, j]) => j === i)![0];
    const c = noted.get(o);
    if (!c) return f;
    onFeature.add(o);
    return { ...f, weighed: c };
  });

  const rank = (g: string) => {
    const i = (BUILD_ORDER as readonly string[]).indexOf(g);
    return i < 0 ? BUILD_ORDER.length : i;
  };
  const order: Record<Source, number> = { stock: 0, modify: 1, 'make: catalogued': 2, 'make: new': 3 };
  const lines: Line[] = [...widened, ...answered, ...made]
    .sort((a, b) => rank(a.group) - rank(b.group) || order[a.source] - order[b.source] || a.part.localeCompare(b.part))
    .map((l, i) => ({ ...l, find: i + 1 }));
  // An assembly uses every part, below the floor, that builds one of its balloons.
  const assembled: Line[] = lines.map((l) =>
    l.source === 'make: new' ? { ...l, uses: lines.filter((x) => x.source !== 'make: new' && !x.floor && x.balloons.some((b) => l.balloons.includes(b))).map((x) => x.find) } : l,
  );

  // The schematic, balloon by balloon, against what builds it.
  const note = (s: Ballooned): string | null =>
    heldOf.has(s.balloon) ? HELD_NOTE[heldOf.get(s.balloon)!.kind] : s.slot === 'nonGoals' ? 'Left out on purpose: nothing builds it, and a journey checks it stays out' : s.slot === 'assumptions' ? 'Taken as given: nothing builds it; it is checked when it stops being true' : s.slot === 'why' || s.slot === 'problem' ? 'Served by every part; measured through the outcomes' : null;
  const builders = (s: Ballooned) => assembled.filter((l) => l.balloons.includes(s.balloon)).map((l) => l.find);
  // A rule, content or standard is held by the lines that carry the blocks its words call on; a part the library
  // answers in full, by the lines of the blocks that answer it.
  const carrying = (blocks: readonly string[]) => assembled.filter((l) => l.library.some((b) => blocks.includes(b.name))).map((l) => l.find);
  const held = [...outcomes, ...said]
    .filter((s) => libraryFor.has(s.balloon) || (kindOf.get(s.balloon) ?? 'part') !== 'part')
    .map((s) => {
      const lib = libraryFor.get(s.balloon);
      const kind: Kind | 'answered' = lib && (s.slot === 'outcome' || kindOf.get(s.balloon) === 'part') ? 'answered' : (kindOf.get(s.balloon) ?? 'part');
      const blocks = lib ?? [...new Set(sentences(s.text).flatMap((x) => answering(x).filter((a) => a.confidence >= CANDIDATE && !deniedBlocks.has(a.block)).map((a) => a.block)))].sort();
      const by = [...new Set([...builders(s), ...carrying(blocks)])].sort((a, b) => a - b);
      return { balloon: s.balloon, text: s.text, kind, by, blocks };
    });
  const heldOf = new Map(held.map((h) => [h.balloon, h]));
  const HELD_NOTE: Record<Kind | 'answered', string> = {
    answered: 'A part the library answers in full: built by the blocks that answer it, not made again',
    rule: 'A rule: enforced by the lines that do the work, and proved by a refusal journey',
    content: 'Content: copy a part shows, checked on the journey that shows it',
    standard: 'A standard: a checklist the release evidence must satisfy',
    part: '',
  };
  // A line of the person's that only says how it should feel is built by whatever builds the feel it names.
  const trace = st.map((s) => {
    const by = builders(s);
    // What follows from a held statement's words is built by what holds that statement.
    const parents = () => [...new Set(held.filter((h) => children(st.find((x) => x.balloon === h.balloon)!).includes(s)).flatMap((h) => h.by))].sort((a, b) => a - b);
    const kids = [...new Set(children(s).flatMap(builders))].sort((a, b) => a - b);
    const via = by.length ? by : heldOf.get(s.balloon)?.by.length ? [...heldOf.get(s.balloon)!.by] : kids.length ? kids : parents();
    return { balloon: s.balloon, text: s.text, slot: s.slot, by: via, note: note(s), weighed: onFeature.has(s.balloon) || heldOf.get(s.balloon)?.kind === 'answered' ? [] : (noted.get(s.balloon) ?? []) };
  });
  const gaps = trace.filter((t) => !t.by.length && !t.note).map((t) => ({ balloon: t.balloon, text: t.text, why: t.slot === 'people' ? 'nobody signs in as this person yet' : t.slot === 'prerequisites' ? 'no part supplies this input' : 'no part on the manifest builds it' }));
  const counts: Record<Source, number> = { stock: 0, modify: 0, 'make: catalogued': 0, 'make: new': 0 };
  for (const l of assembled) counts[l.source]++;
  const maintained: Record<Maintainer, number> = { fleet: 0, local: 0 };
  for (const l of assembled) maintained[l.maintainedBy]++;
  return { lines: assembled, trace, counts, maintained, baseline: { name: BASELINE.name, what: BASELINE.what, count: assembled.filter((l) => l.floor).length }, gaps, held, denied };
}

/**
 * Custom assemblies the library already answers: a block answers the need a custom line was made for, and no
 * standard line carrying that block builds the custom line's balloons. Each is a part the factory would make by hand
 * where the library holds one built, tested and held to a mutation floor.
 */
export function unanswered(m: Pick<Manifest, 'lines' | 'denied'>): { find: number; part: string; block: string; answer: string }[] {
  const refusedBlocks = new Set(m.denied.flatMap((d) => d.blocks));
  return m.lines
    .filter((l) => l.source === 'make: new')
    .flatMap((l) => {
      const best = new Map<string, Match>();
      for (const x of sentences(l.gives).flatMap((t) => answering(t))) if (x.confidence >= MODIFY && !refusedBlocks.has(x.block) && !best.has(x.block)) best.set(x.block, x);
      return [...best.values()]
        .filter((x) => !m.lines.some((o) => (o.source === 'stock' || o.source === 'modify') && o.library.some((b) => b.name === x.block) && o.balloons.some((b) => l.balloons.includes(b))))
        .map((x) => ({ find: l.find, part: l.part, block: x.block, answer: x.answer }));
    });
}

/** The manifest as the factory reads it, and as a person reads it, for the release package. */
export function manifestFiles(m: Manifest): Record<string, string> {
  const json = {
    schema: 'zthr-build-manifest/1',
    counts: m.counts,
    maintained: m.maintained,
    baseline: m.baseline,
    lines: m.lines.map((l) => ({ find: l.find, part: l.part, group: l.group, source: l.source, maintainedBy: l.maintainedBy, inherited: l.floor, uses: l.uses, from: l.from, library: l.library.map((b) => b.name), balloons: l.balloons, journeys: l.journeys, why: l.why.map((w) => w.text), floor: l.floor, weighed: l.weighed.map((c) => ({ block: c.block, answer: c.answer, confidence: c.confidence, reused: c.reused, earned: c.earned, custom: c.custom, decision: c.take ? 'extend' : 'make', reason: c.reason })) })),
    gaps: m.gaps,
    denied: m.denied,
  };
  const row = (l: Line) => `| ${l.find} | ${l.part.replace(/\|/g, '\\|')} | ${l.group} | ${SOURCE_LABEL[l.source]} | ${MAINTAINER_LABEL[l.maintainedBy]}${l.floor ? ' (inherited)' : ''} | ${l.library.map((b) => b.name).join(', ') || '–'} | ${l.balloons.join(', ') || 'team minimum'} | ${l.journeys.length} |`;
  const md = `# Build manifest

What the factory starts from: ${m.lines.length} lines. ${m.counts.stock} standard assemblies used as they are, ${m.counts.modify} standard assemblies extended, ${m.counts['make: catalogued']} catalogued parts to make, and ${m.counts['make: new']} custom assemblies made new for this intent.

**Who maintains it:** the fleet maintains ${m.maintained.fleet}, and pushes every update to each app that uses them; this app's team maintains ${m.maintained.local}. ${m.baseline.count} lines are inherited from the ${m.baseline.name}.

\`\`\`mermaid
pie showData title Where each line comes from
  "Standard assembly, as is" : ${m.counts.stock}
  "Standard assembly, extended" : ${m.counts.modify}
  "Catalogued part, to make" : ${m.counts['make: catalogued']}
  "Custom assembly, new" : ${m.counts['make: new']}
\`\`\`

| Find | Line | Group | Source | Maintained by | Standard assembly | Balloons | Journeys |
| --- | --- | --- | --- | --- | --- | --- | --- |
${m.lines.map(row).join('\n')}

${m.gaps.length ? `## Balloons nothing on the manifest builds\n\n${m.gaps.map((g) => `- ${g.balloon}: ${g.text} (${g.why})`).join('\n')}\n` : 'Every balloon on the schematic is built by a line on this manifest, or is left out or taken as given on purpose.\n'}`;
  const looks = [...m.lines.filter((l) => l.weighed.length).map((l) => ({ at: `Line ${l.find}, ${l.part}`, c: l.weighed })), ...m.trace.filter((t) => t.weighed.length).map((t) => ({ at: `Balloon ${t.balloon}, ${t.text}`, c: t.weighed }))];
  const tail = [
    m.denied.length ? `## Ruled out by the intent\n\n${m.denied.map((d) => `- ${d.text}.`).join('\n')}\n` : '',
    looks.length ? `## Partial answers, weighed\n\nA library block answers part of each of these. The factory weighed the lines it gives already held by tests and mutation against the lines left to make, and made the part where that was cheaper; blocks it extended instead are lines above.\n\n${looks.map((x) => `- ${x.at.replace(/\|/g, '\\|')}: ${x.c.map((c) => c.reason.replace(/\|/g, '\\|')).join('; ')}`).join('\n')}\n` : '',
  ].filter(Boolean);
  return { 'build-manifest.json': `${JSON.stringify(json, null, 1)}\n`, 'build-manifest.md': tail.length ? `${md}\n${tail.join('\n')}` : md };
}
