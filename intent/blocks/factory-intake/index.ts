/**
 * Factory intake: one page that asks the people a product is for everything the factory still needs, with the
 * factory's recommended answer already filled in, so pressing on through every section is a complete and useful
 * reply and the person only corrects what is wrong. The page is data: sections a person can forward to whoever
 * knows (registrar, faculty, IT), each item a yes, a choice, some text or some files, each saying why it helps. Any
 * item can be handed to someone else by name and email instead of answered. What comes back is checked here, on the
 * page and again where it is received, and written as a source file the factory reads like any other.
 *
 * Nothing here touches a browser, a network or a clock: the caller passes the time and stores the text.
 *
 * Who sent a reply is the name and email they typed on the page, checked for form only. Nothing here authenticates it:
 * an answer "from Cheryl" means a reply that said it was from Cheryl.
 */
import { isMixedScript, lookalikes, scriptsOf, textProblems } from '../unicode-text/index.ts';
import { isTenantId } from '../tenant-model/index.ts';
import { email as emailSchema, text as textSchema } from '../validate/index.ts';

export type Kind = 'confirm' | 'choice' | 'choices' | 'text' | 'longtext' | 'files';
export type Value = boolean | string | readonly string[];

export interface Item {
  readonly id: string;
  readonly kind: Kind;
  /** The question or statement, in the reader's words. */
  readonly label: string;
  /** Why it helps, in one plain sentence. */
  readonly why: string;
  /** The recommended answer: true for a statement to confirm, an option for a choice, options for choices, text. */
  readonly default?: Value;
  readonly options?: readonly string[];
  /** What the factory already found, shown so the person only corrects it. */
  readonly found?: readonly string[];
  /** File extensions accepted, lower case without the dot; files only. */
  readonly accept?: readonly string[];
  /** Where in the factory the item came from: written into the source file, never shown on the page. */
  readonly from?: string;
}

export interface Section {
  readonly id: string;
  readonly title: string;
  /** Who could answer it, so it can be forwarded: "Registrar's office". */
  readonly who: string;
  readonly intro: string;
  readonly items: readonly Item[];
}

export interface Limits {
  /** Bytes one file may have. */
  readonly fileBytes: number;
  /** Files in one reply. */
  readonly files: number;
  /** Characters in one text answer. */
  readonly text: number;
}

export interface IntakeDef {
  readonly id: string;
  readonly version: number;
  readonly title: string;
  /** Who it is for: "SUNY Empire State University". */
  readonly for: string;
  readonly intro: string;
  /** What not to send, said plainly. */
  readonly privacy: string;
  /** Where replies are sent; absent while there is nowhere to send them. */
  readonly endpoint?: string;
  readonly limits: Limits;
  readonly sections: readonly Section[];
}

/** Each item's reply: the recommendation taken, an answer given, or a person to ask instead. */
export type Reply = { readonly state: 'default' } | { readonly state: 'given'; readonly value: Value; readonly note?: string } | { readonly state: 'ask'; readonly name: string; readonly email: string; readonly note?: string };

export interface FileRef {
  /** The receiver's key for the bytes. */
  readonly key: string;
  /** The files item it answers. */
  readonly item: string;
  readonly name: string;
  readonly size: number;
  readonly sha256: string;
  readonly type: string;
  /** Signs of student details the receiver found, by kind, when it found any. */
  readonly signs?: Readonly<Record<string, number>>;
  /** The person looked and says the file holds no student details. Needed for any file with signs. */
  readonly confirmed?: boolean;
}

export interface Person {
  readonly name: string;
  readonly email: string;
}

export interface Submission {
  readonly form: string;
  readonly version: number;
  readonly from: Person;
  readonly replies: Readonly<Record<string, Reply>>;
  readonly files: readonly FileRef[];
  readonly note?: string;
}

export interface Problem {
  readonly path: string;
  readonly message: string;
}

export const DEFAULT_LIMITS: Limits = { fileBytes: 30 * 1024 * 1024, files: 200, text: 20_000 };

const ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const KINDS: readonly Kind[] = ['confirm', 'choice', 'choices', 'text', 'longtext', 'files'];

/** Every item with its section, in page order. */
export const items = (def: IntakeDef): { readonly item: Item; readonly section: Section }[] => def.sections.flatMap((section) => section.items.map((item) => ({ item, section })));

/** Mistakes in a definition, before anyone sees it: each one a sentence. None means it is ready. */
export function checkIntake(def: IntakeDef): string[] {
  const out: string[] = [];
  // A form's id also names what its receiver keeps for it (a quota holder): one rule for both (tenant-model).
  if (!isTenantId(def.id)) out.push(`the form id "${def.id}" must be lower case letters, digits and dashes`);
  if (!Number.isInteger(def.version) || def.version < 1) out.push('the version must be a whole number from 1');
  if (!def.sections.length) out.push('there are no sections');
  const seen = new Set<string>();
  const id = (what: string, v: string) => {
    if (!ID.test(v)) out.push(`the ${what} id "${v}" must be lower case letters, digits and dashes`);
    if (seen.has(v)) out.push(`the id "${v}" is used twice`);
    seen.add(v);
  };
  for (const s of def.sections) {
    id('section', s.id);
    if (!s.items.length) out.push(`section "${s.id}" has no items`);
    if (!s.who.trim()) out.push(`section "${s.id}" does not say who could answer it`);
    for (const i of s.items) {
      id('item', i.id);
      if (!KINDS.includes(i.kind)) out.push(`item "${i.id}" has an unknown kind "${i.kind}"`);
      if (!i.why.trim()) out.push(`item "${i.id}" does not say why it helps`);
      const opts = i.options ?? [];
      const choosing = i.kind === 'choice' || i.kind === 'choices';
      if (choosing && opts.length < 2) out.push(`item "${i.id}" offers fewer than two options`);
      if (!choosing && opts.length) out.push(`item "${i.id}" has options but is not a choice`);
      if (new Set(opts).size !== opts.length) out.push(`item "${i.id}" offers an option twice`);
      if (i.kind === 'files' ? i.default !== undefined || !i.accept?.length : i.accept !== undefined) out.push(i.kind === 'files' ? `files item "${i.id}" needs accepted types and no default` : `item "${i.id}" accepts files but is not a files item`);
      if (i.kind !== 'files') {
        // Every question leads somewhere by default: pressing on must always be a complete answer.
        const d = i.default;
        if (d === undefined) out.push(`item "${i.id}" has no recommended answer`);
        else if (!fits(i, d, def.limits)) out.push(`item "${i.id}" recommends an answer it would not accept`);
      }
    }
  }
  return out;
}

/** Whether a value is an answer the item accepts. */
function fits(i: Item, v: unknown, limits: Limits): boolean {
  switch (i.kind) {
    case 'confirm':
      return typeof v === 'boolean';
    case 'choice':
      return i.options?.includes(v as string) === true;
    case 'choices':
      return Array.isArray(v) && v.every((x) => i.options?.includes(x) === true) && new Set(v).size === v.length;
    case 'text':
    case 'longtext':
      return typeof v === 'string' && [...v].length <= (i.kind === 'text' ? Math.min(500, limits.text) : limits.text);
  }
  return false;
}

const same = (a: Value, b: Value | undefined): boolean =>
  Array.isArray(a) && Array.isArray(b) ? a.length === b.length && a.every((x) => b.includes(x)) : typeof a === 'string' && typeof b === 'string' ? a.trim().normalize('NFC') === b.trim().normalize('NFC') : a === b;

/** What the page shows for one item: the answer on screen, the note, the person it is passed to, and whether the person chose it. */
export interface Shown {
  readonly value?: Value | undefined;
  readonly note?: string;
  readonly ask?: { readonly name: string; readonly email: string; readonly note?: string };
  /** The person changed or picked this item themselves on the page (or in an earlier visit kept as a draft). */
  readonly chosen?: boolean;
}

/**
 * What the page sends for one item. An answer the person chose is sent as theirs, even when it is the recommendation:
 * that is how they confirm it, or take back an earlier correction (a later answer to the same item overrides). A
 * recommendation nobody touched is sent as "default", whatever its value, so it stays the factory's assumption.
 */
export function pageReply(i: Item, shown: Shown): Reply {
  const a = shown.ask;
  if (a && (a.name.trim() || a.email.trim())) {
    const n = a.note?.trim();
    return { state: 'ask', name: a.name.trim(), email: a.email.trim(), ...(n ? { note: n } : {}) };
  }
  if (i.kind === 'files' || shown.value === undefined) return { state: 'default' };
  const note = shown.note?.trim();
  // An item with no recommendation that the person never touched is unanswered, whatever the page shows for it.
  if (i.default === undefined && !shown.chosen && !note) return { state: 'default' };
  if (note || shown.chosen || !same(shown.value, i.default)) return { state: 'given', value: shown.value, ...(note ? { note } : {}) };
  return { state: 'default' };
}

export interface Settled {
  readonly item: Item;
  readonly section: Section;
  /** taken: the recommendation stands; changed: the person answered otherwise; ask: someone else will answer. */
  readonly state: 'taken' | 'changed' | 'ask';
  readonly value: Value | null;
  readonly ask?: { readonly name: string; readonly email: string; readonly note?: string };
  /** What the person added to an answer, such as what is right when a statement is not. */
  readonly note?: string;
  /** Whether the person chose this answer themselves; an untouched recommendation is an assumption, never their answer. */
  readonly touched: boolean;
}

/** What each item comes to: no reply is the recommendation taken, so an untouched page is a whole answer. */
export function settle(def: IntakeDef, replies: Readonly<Record<string, Reply>>): Settled[] {
  return items(def).map(({ item, section }) => {
    const r = replies[item.id];
    const d = item.default ?? null;
    if (r?.state === 'ask') return { item, section, state: 'ask', value: null, touched: true, ask: { name: r.name, email: r.email, ...(r.note ? { note: r.note } : {}) } };
    const note = r?.state === 'given' && r.note?.trim() ? { note: r.note.trim() } : {};
    if (r?.state === 'given' && !same(r.value, d ?? undefined)) return { item, section, state: 'changed', value: r.value, touched: true, ...note };
    return { item, section, state: 'taken', value: d, touched: r?.state === 'given', ...note };
  });
}

/** How far along a reply is, for the page's own progress line. */
export function progress(def: IntakeDef, replies: Readonly<Record<string, Reply>>): { total: number; taken: number; changed: number; asked: number } {
  const s = settle(def, replies);
  const n = (st: Settled['state']) => s.filter((x) => x.state === st).length;
  return { total: s.length, taken: n('taken'), changed: n('changed'), asked: n('ask') };
}

/** Line breaks and other control characters: never part of a name, a file's name or its type. */
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

/**
 * Why text a sender typed cannot be kept as it is, or null when it can: the first of unicode-text's textProblems
 * (invisible, unassigned, private-use, broken or look-alike characters), with where it is. Refused, never quietly
 * removed; every script passes, with the joiners it needs.
 */
const typed = (s: string): string | null => textProblems(s)[0]?.message ?? null;

/**
 * Why a sender's or a person asked's name needs a person to confirm who it is, or null: a name that mixes scripts
 * (UTS #39 mixed-script detection, as "Сheryl" with a Cyrillic С does), or one that looks like another name in the
 * same replies without being it (the UTS #39 skeleton). Such a name is kept and flagged, never refused: a name in one
 * script, any script, is a name.
 */
export function nameCheck(name: string, others: readonly string[] = []): string | null {
  if (typed(name)) return null;
  if (isMixedScript(name)) return `the name mixes scripts (${scriptsOf(name).join(', ')}), as look-alike names do: a person must confirm who it is`;
  const like = lookalikes(name, others.filter((o) => !typed(o)));
  return like.length ? `the name looks like “${oneLine(like[0]!)}” without being it: a person must confirm who it is` : null;
}

const personProblems = (path: string, p: unknown): Problem[] => {
  const o = (p ?? {}) as Record<string, unknown>;
  const out: Problem[] = [];
  if (!textSchema({ max: 200 }).check(o['name'], path).ok) out.push({ path: `${path}.name`, message: 'a name is needed' });
  else if (CONTROL.test(o['name'] as string)) out.push({ path: `${path}.name`, message: 'a name is one line, without control characters' });
  else if (typed(o['name'] as string)) out.push({ path: `${path}.name`, message: typed(o['name'] as string)! });
  if (!emailSchema().check(o['email'], path).ok) out.push({ path: `${path}.email`, message: 'that does not look like an email address' });
  else if (typed(o['email'] as string)) out.push({ path: `${path}.email`, message: typed(o['email'] as string)! });
  return out;
};

/** Every problem with a reply at once, each with where it is and what to do; none means it can be kept. */
export function checkSubmission(def: IntakeDef, sub: Submission): Problem[] {
  const out: Problem[] = [];
  if (sub.form !== def.id) out.push({ path: 'form', message: `this reply is for "${sub.form}", not "${def.id}"` });
  if (sub.version !== def.version) out.push({ path: 'version', message: 'the page has changed since this reply was started; reload it to carry on' });
  out.push(...personProblems('from', sub.from));
  if (sub.note !== undefined && (typeof sub.note !== 'string' || [...sub.note].length > def.limits.text)) out.push({ path: 'note', message: `a note can have at most ${def.limits.text} characters` });
  else if (typeof sub.note === 'string' && typed(sub.note)) out.push({ path: 'note', message: typed(sub.note)! });
  const byId = new Map(items(def).map((x) => [x.item.id, x.item]));
  const record = (v: unknown) => typeof v === 'object' && v !== null && !Array.isArray(v);
  if (!record(sub.replies)) out.push({ path: 'replies', message: 'the answers could not be read; reload the page and send again' });
  for (const [id, r] of Object.entries(record(sub.replies) ? sub.replies : {})) {
    const item = byId.get(id);
    const path = `replies.${id}`;
    if (!item) out.push({ path, message: 'there is no such question' });
    else if (r?.state === 'ask') out.push(...personProblems(path, r));
    else if (r?.state === 'given') {
      if (item.kind === 'files') out.push({ path, message: 'files are sent as files, not as an answer' });
      else if (!fits(item, r.value, def.limits)) out.push({ path, message: item.kind === 'text' || item.kind === 'longtext' ? 'that answer is too long' : 'that is not one of the answers offered' });
      else if (typeof r.value === 'string' && (item.kind === 'text' || item.kind === 'longtext') && typed(r.value)) out.push({ path, message: typed(r.value)! });
    } else if (r?.state !== 'default') out.push({ path, message: 'the reply is not one the page makes' });
    const note = (r as { note?: unknown } | null)?.note;
    if (note !== undefined && (typeof note !== 'string' || [...note].length > 2000)) out.push({ path: `${path}.note`, message: 'a note can have at most 2000 characters' });
    else if (typeof note === 'string' && typed(note)) out.push({ path: `${path}.note`, message: typed(note)! });
  }
  if (!Array.isArray(sub.files)) out.push({ path: 'files', message: 'the list of files could not be read; reload the page and send again' });
  const files: readonly FileRef[] = Array.isArray(sub.files) ? sub.files : [];
  if (files.length > def.limits.files) out.push({ path: 'files', message: `at most ${def.limits.files} files can be sent at once` });
  const keys = new Set<string>();
  files.forEach((f, n) => {
    const path = `files[${n}]`;
    if (!record(f) || typeof f.name !== 'string' || typeof f.type !== 'string' || typeof f.key !== 'string') return void out.push({ path, message: 'this file could not be read; add it again' });
    if (CONTROL.test(f.name) || CONTROL.test(f.type)) out.push({ path, message: 'a file’s name and type are one line, without control characters' });
    if (typed(f.name)) out.push({ path: `${path}.name`, message: typed(f.name)! });
    if (typed(f.type)) out.push({ path: `${path}.type`, message: typed(f.type)! });
    const item = byId.get(f.item);
    if (!item || item.kind !== 'files') out.push({ path, message: 'this file does not answer a request for files' });
    else {
      const dot = f.name.lastIndexOf('.');
      // A name with no extension, or one that is only an extension, is no kind of file asked for.
      if (dot <= 0 || !item.accept!.includes(f.name.slice(dot + 1).toLowerCase())) out.push({ path, message: `this kind of file is not asked for here; send ${item.accept!.join(', ')}` });
    }
    if (!/^[0-9a-f-]{36}$/.test(f.key) || keys.has(f.key)) out.push({ path, message: 'this file was not received, or is listed twice' });
    keys.add(f.key);
    if (!Number.isInteger(f.size) || f.size < 0 || f.size > def.limits.fileBytes) out.push({ path, message: 'this file is larger than the page allows' });
    if (!/^[0-9a-f]{64}$/.test(f.sha256)) out.push({ path, message: 'this file has no checksum' });
    if (f.signs && Object.keys(f.signs).length && f.confirmed !== true) out.push({ path, message: 'this file may hold student details: remove them and send it again, or confirm it holds none' });
  });
  return out;
}

export interface Draft {
  readonly from: Partial<Person>;
  readonly replies: Readonly<Record<string, Reply>>;
  readonly files: readonly FileRef[];
  readonly note?: string;
}

/** A draft as text, to keep in the browser; it records which form and version it belongs to, and when. */
export const saveDraft = (def: IntakeDef, d: Draft, now: number): string => JSON.stringify({ form: def.id, version: def.version, savedAt: now, ...d });

/**
 * A kept draft brought back: answers to questions that are gone or no longer valid are dropped and named, so the
 * page never shows an answer it would refuse. A draft for another form, unreadable, or older than the limit is none.
 */
export function loadDraft(def: IntakeDef, raw: string | null, now: number, maxAgeMs = 60 * 24 * 3600_000): (Draft & { readonly dropped: readonly string[]; readonly savedAt: number }) | null {
  let d: Record<string, unknown> | null | undefined;
  try {
    d = JSON.parse(raw ?? 'null') as typeof d;
  } catch {
    // Not a draft: treated as none.
  }
  if (d?.['form'] !== def.id) return null;
  const savedAt = d['savedAt'];
  if (typeof savedAt !== 'number' || now - savedAt > maxAgeMs) return null;
  const byId = new Map(items(def).map((x) => [x.item.id, x.item]));
  const dropped: string[] = [];
  const replies: Record<string, Reply> = {};
  for (const [id, r] of Object.entries((d['replies'] ?? {}) as Record<string, Reply>)) {
    const item = byId.get(id);
    const ok = item && (r?.state === 'default' || (r?.state === 'ask' && typeof r.name === 'string' && typeof r.email === 'string') || (r?.state === 'given' && fits(item, r.value, def.limits)));
    if (ok) replies[id] = r;
    else dropped.push(id);
  }
  const files = ((d['files'] ?? []) as FileRef[]).filter((f) => {
    const keep = byId.get(f?.item)?.kind === 'files';
    if (!keep) dropped.push(`file ${String(f?.name)}`);
    return keep;
  });
  const from = (d['from'] ?? {}) as Partial<Person>;
  return { from: { ...(typeof from.name === 'string' ? { name: from.name } : {}), ...(typeof from.email === 'string' ? { email: from.email } : {}) }, replies, files, ...(typeof d['note'] === 'string' ? { note: d['note'] } : {}), dropped, savedAt };
}

const show = (v: Value | null): string => (v === null ? '' : typeof v === 'boolean' ? (v ? 'yes' : 'no') : Array.isArray(v) ? v.join('; ') : String(v));
const kb = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
/**
 * Any text written into a source, made one line and safe: every kind of line break becomes " / ", other control
 * characters a space, and angle brackets look-alikes, so no one's text can start a line of its own or spell a
 * "Name <email>" attribution; only the factory writes those. Stored in NFC (never NFKC, which can change what was meant);
 * the bytes as typed stay in the kept replies.
 */
export const oneLine = (s: string): string =>
  String(s)
    .normalize('NFC')
    .replace(/\s*(?:\r\n|[\r\n\v\f\u2028\u2029\u0085])\s*/g, ' / ')
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
    .replace(/</g, '‹')
    .replace(/>/g, '›')
    .trim();

/** Who a sender or a person asked said they are: the name and email typed on the page, never authenticated. */
export const IDENTITY = 'A sender is only the name and email they typed on the page, not authenticated: every “from”, “by” and “sent by” below names who a reply said it came from, and is marked unverified. The factory reads who said each line from its own record of the replies, never from these words. A later answer to an item replaces an earlier one, whoever sent it; every reply is kept as received.';

export interface Ask {
  readonly name: string;
  readonly email: string;
  readonly note?: string;
}

/** Replies from several people merged into one: who answered each item, who sent each file, and every sender with their own note. */
export interface Merged {
  /** The sender of each item's answer, by item id. */
  readonly who: Readonly<Record<string, Person>>;
  /** The sender of each file, by the receiver's key: the reply that first listed it. */
  readonly files: Readonly<Record<string, Person>>;
  readonly senders: readonly { readonly from: Person; readonly receivedAt: string; readonly note?: string }[];
  /** Items passed on to someone after they were answered, by item id: the answer stands, and the ask is shown beside it. */
  readonly asks?: Readonly<Record<string, readonly (Ask & { readonly by: Person })[]>>;
}

/** One line of a source: its text, whether a sender said it, and who (empty for what nobody said). */
interface Line {
  readonly text: string;
  readonly said: boolean;
  readonly by: readonly Person[];
}

interface Drawn {
  readonly head: readonly string[];
  /** Everyone who replied, for the lines nobody confirmed. */
  readonly nobody: string;
  readonly sections: readonly { readonly title: string; readonly lines: readonly Line[] }[];
}

/**
 * The reply, line by line, each line marked as said (a sender chose it, corrected it, passed it on or sent files) or
 * not (a recommendation nobody touched, a request nobody answered). An untouched recommendation is written as an
 * assumption, never as anyone's answer. With `merged`, every answer, note and file names the sender it came from, as
 * the last thing on its line, marked unverified. Everything a sender typed is made one line by oneLine.
 */
function draw(def: IntakeDef, sub: Submission, receivedAt: string, merged?: Merged): Drawn {
  const s = settle(def, sub.replies);
  const person = (p: Person) => `${oneLine(p.name)} <${oneLine(p.email)}>`;
  const who = merged?.who;
  const all = merged?.senders ?? [{ from: sub.from, receivedAt, ...(sub.note ? { note: sub.note } : {}) }];
  const nobody = all.map((x) => oneLine(x.from.name)).filter((n, i, a) => a.indexOf(n) === i).join(' or ');
  const names = all.map((x) => x.from.name);
  const unverified = (p: Person) => {
    const check = nameCheck(p.name, names);
    return `unverified${check ? `; ${oneLine(check)}` : ''}`;
  };
  const from = (p: Person | undefined) => (p ? ` (from ${person(p)}, ${unverified(p)})` : '');
  const by = (id: string) => from(who?.[id]);
  const name = (id: string) => oneLine(who?.[id]?.name ?? sub.from.name);
  const asked = (a: Ask) => `${oneLine(a.name)} <${oneLine(a.email)}>${a.note ? ` (${oneLine(a.note)})` : ''}`;
  const head = [`# What ${oneLine(def.for)} told the factory`, ''];
  if (merged) head.push(`Replies to "${oneLine(def.title)}" (form ${def.id}, version ${def.version}): ${merged.senders.map((x) => `${person(x.from)}, received ${oneLine(x.receivedAt)}`).join('; ')}.`, '', IDENTITY, '');
  else head.push(`Reply to "${oneLine(def.title)}" (form ${def.id}, version ${def.version}) from ${person(sub.from)}, received ${oneLine(receivedAt)}.`, '');
  const notes = all.filter((x) => x.note?.trim()).map((x) => `Note from ${oneLine(x.from.name)}: ${oneLine(x.note!)}`);
  if (notes.length) head.push(...notes, '');
  const sender = (id: string): Person => who?.[id] ?? sub.from;
  const later = (x: Settled): Line[] => (merged?.asks?.[x.item.id] ?? []).map((a) => ({ text: `- ${oneLine(x.item.label)}: answered above; also to be asked of ${asked(a)}.${from(a.by)}`, said: true, by: [a.by] }));
  const sections = def.sections.map((sec) => {
    const lines: Line[] = [];
    const here = s.filter((x) => x.section.id === sec.id);
    // What the factory itself proposed is listed by id, so the walk does not read its own words back as the
    // institution's. Only what a sender chose is confirmed; what nobody touched stays an assumption.
    const proposed = here.filter((x) => x.item.from !== undefined && x.state === 'taken' && !x.note);
    const confirmed = proposed.filter((x) => x.touched);
    const assumed = proposed.filter((x) => !x.touched);
    // Confirmations are grouped by sender, so each such line has one supplier on record (a files line names every
    // sender of its files).
    const groups = new Map<string, Settled[]>();
    for (const x of confirmed) groups.set(sender(x.item.id).email.trim().toLowerCase(), [...(groups.get(sender(x.item.id).email.trim().toLowerCase()) ?? []), x]);
    for (const g of groups.values()) lines.push({ text: `- Confirmed as the factory proposed: ${g.map((x) => `${x.item.id} (by ${who?.[x.item.id] ? `${person(who[x.item.id]!)}, ${unverified(who[x.item.id]!)}` : name(x.item.id)})`).join(', ')}.`, said: true, by: [sender(g[0]!.item.id)] });
    if (assumed.length) lines.push({ text: `- Not confirmed by ${nobody}; the factory's proposals stand as assumptions: ${assumed.map((x) => x.item.id).join(', ')}.`, said: false, by: [] });
    for (const x of proposed) lines.push(...later(x));
    for (const x of here.filter((x) => !proposed.includes(x))) {
      const label = oneLine(x.item.label);
      if (x.item.kind === 'files') {
        const fs = sub.files.filter((f) => f.item === x.item.id);
        const ask = x.state === 'ask' ? ` To be sent by ${asked(x.ask!)}.${by(x.item.id)}` : '';
        const senders = [...fs.map((f) => merged?.files[f.key] ?? sub.from), ...(x.state === 'ask' ? [sender(x.item.id)] : [])];
        const unique = senders.filter((p, i) => senders.findIndex((q) => q.email.trim().toLowerCase() === p.email.trim().toLowerCase()) === i);
        lines.push({ text: `- ${label}: ${fs.length ? `${fs.length} file${fs.length === 1 ? '' : 's'} sent.` : 'none sent.'}${ask}`, said: fs.length > 0 || x.state === 'ask', by: unique });
        for (const f of fs) {
          const sentBy = merged?.files[f.key];
          lines.push({ text: `  - ${oneLine(f.name)} (${oneLine(f.type)}, ${kb(f.size)}, sha256 ${oneLine(String(f.sha256).slice(0, 16))}, key ${oneLine(f.key)})${f.confirmed ? ', checked by the sender for student details' : ''}${sentBy ? `, sent by ${person(sentBy)}, ${unverified(sentBy)}` : ''}`, said: true, by: [sentBy ?? sub.from] });
        }
      } else if (x.state === 'ask') lines.push({ text: `- ${label}: not answered yet; to be asked of ${asked(x.ask!)}.${by(x.item.id)}`, said: true, by: [sender(x.item.id)] });
      else {
        const how =
          x.state === 'changed'
            ? `corrected; the factory had recommended “${oneLine(show(x.item.default ?? null))}”`
            : x.touched
              ? `the factory’s recommendation, confirmed by ${name(x.item.id)}`
              : `the factory’s recommendation; not confirmed by ${nobody}: an assumption`;
        lines.push({ text: `- ${label}: ${oneLine(show(x.value)) || '(left blank)'} (${how}).${x.note ? ` Note: ${oneLine(x.note)}` : ''}${by(x.item.id)}`, said: x.touched, by: x.touched ? [sender(x.item.id)] : [] });
      }
      lines.push(...later(x));
    }
    return { title: oneLine(sec.title), lines };
  });
  return { head, nobody, sections };
}

const plain = (text: string): Line => ({ text, said: false, by: [] });
const body = (sections: Drawn['sections'], keep: (said: boolean) => boolean): Line[] =>
  sections.flatMap((sec) => {
    const ls = sec.lines.filter((l) => keep(l.said));
    return ls.length ? [plain(`## ${sec.title}`), plain(''), ...ls, plain('')] : [];
  });
const text = (lines: readonly Line[]) => `${lines.map((l) => l.text).join('\n').trimEnd()}\n`;

/**
 * The reply as one source file, for the person to keep: what the institution said, section by section, each line
 * saying whether it is a correction, a recommendation a sender confirmed, one nobody touched (an assumption), or a
 * question still to be asked of a named person, and the files sent, each tied to its bytes by checksum.
 */
export function toSource(def: IntakeDef, sub: Submission, receivedAt: string, merged?: Merged): string {
  const d = draw(def, sub, receivedAt, merged);
  return text([...d.head.map(plain), ...body(d.sections, () => true)]);
}

/**
 * The reply as the factory reads it, in two sources: `said`, only what a sender chose, corrected, passed on or sent,
 * which the walk reads as theirs; and `assumed`, every recommendation nobody touched and every request nobody
 * answered, which the walk reads as the factory's own assumptions (empty when there are none); and `provenance`, who
 * said each line of `said`, by line number, which the walk takes attribution from (never from the words). Both
 * sources say that a sender is who they said they are: the name and email they typed, not authenticated.
 */
export function toSources(def: IntakeDef, sub: Submission, receivedAt: string, merged?: Merged): { readonly said: string; readonly assumed: string; readonly provenance: Readonly<Record<string, readonly Person[]>> } {
  const d = draw(def, sub, receivedAt, merged);
  const head = merged ? d.head : [...d.head.slice(0, 4), IDENTITY, '', ...d.head.slice(4)];
  const lines = [...head.map(plain), ...body(d.sections, (x) => x)];
  // Who said each line, by its number in `said`: the record the walk reads who supplied a statement from.
  const provenance: Record<string, readonly Person[]> = {};
  lines.forEach((l, i) => {
    if (l.said) provenance[String(i + 1)] = l.by.map((p) => ({ name: p.name, email: p.email }));
  });
  const rest = body(d.sections, (x) => !x);
  const assumed = rest.length
    ? text([plain(`# What the factory assumes for ${oneLine(def.for)}`), plain(''), plain(`These were not chosen by ${d.nobody} in reply to "${oneLine(def.title)}" (form ${def.id}, version ${def.version}): each is the factory's recommendation or request, standing as its assumption until a person answers it.`), plain(''), plain(IDENTITY), plain(''), ...rest])
    : '';
  return { said: text(lines), assumed, provenance };
}

/** Everyone the reply hands questions to, with the items each was given, for the follow-up. */
export function delegations(def: IntakeDef, sub: Submission): { readonly name: string; readonly email: string; readonly items: readonly string[] }[] {
  const by = new Map<string, { name: string; email: string; items: string[] }>();
  for (const x of settle(def, sub.replies)) {
    if (x.state !== 'ask') continue;
    const k = x.ask!.email.trim().toLowerCase();
    const e = by.get(k) ?? { name: x.ask!.name, email: k, items: [] };
    e.items.push(x.item.id);
    by.set(k, e);
  }
  return [...by.values()];
}
