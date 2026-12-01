/**
 * The record of who said each line of an intake source, bound to what it describes. The apply step writes it beside
 * the source; the walk takes a person's name for a statement from it alone, and only after checking that it still
 * describes the source and the replies it was written from:
 *
 * - the hash of the source's exact text (kept as evidence), of its content, and of the content of every line it
 *   attributes, so an edited or inserted line is caught. Content is the text with each kept sender's "Name <email>" where it names who said
 *   something, and "confirmed by Name", masked: those words are never read as attribution, so rewriting them changes
 *   nothing the walk reads, and who said what still comes from the record. A person asked stays part of the content;
 * - the hash of the kept replies (submissions.json), and for every name, the kept reply it came from, so a name can
 *   only be one a reply was sent under;
 * - the name check (nameCheck) each name carries, so a flag cannot be dropped;
 * - a seal over all of it, so an edit to the record that does not also redo every hash is caught.
 *
 * Any mismatch refuses the whole record: every line of the source is then read as an assumption, never re-attributed.
 * The hash is passed in, so the same record is made and checked anywhere.
 */
import { nameCheck, oneLine, type Person } from './index.ts';

export type Hash = (text: string) => string;

/** A person on record: the name and email a reply was sent under, and why a person must confirm who it is, if so. */
export interface Attributed {
  readonly name: string;
  readonly email: string;
  readonly check?: string;
}

export interface RecordLine {
  /** Hash of the line's content. */
  readonly sha256: string;
  readonly by: readonly Attributed[];
  /** For each name in `by`, the position of the kept reply it came from in submissions.json. */
  readonly replies: readonly number[];
}

export interface ProvenanceRecord {
  readonly version: 2;
  /** The source it describes: always intake-<form>.md, beside which nothing else is read. */
  readonly source: string;
  /** Hash of the source's exact text. */
  readonly sha256: string;
  /** Hash of the source's content: its text with the kept senders' names masked where they say who said something. */
  readonly content: string;
  /** Hash of submissions.json's exact text. */
  readonly replies: string;
  /** By line number in the source, counting from 1. */
  readonly lines: Readonly<Record<string, RecordLine>>;
  readonly seal: string;
}

type Unsealed = Omit<ProvenanceRecord, 'seal'>;

const sealed = (r: Unsealed): string =>
  JSON.stringify({
    version: r.version,
    source: r.source,
    sha256: r.sha256,
    content: r.content,
    replies: r.replies,
    lines: Object.fromEntries(Object.entries(r.lines).map(([n, l]) => [n, { sha256: l.sha256, by: l.by.map((p) => ({ name: p.name, email: p.email, ...(p.check ? { check: p.check } : {}) })), replies: [...l.replies] }])),
  });

/** The senders of the kept replies, in order, from submissions.json's text; null when it is not a list of replies. */
function senders(kept: string): Person[] | null {
  let list: unknown;
  try {
    list = JSON.parse(kept);
  } catch {
    // Not JSON: not a list of replies.
  }
  if (!Array.isArray(list)) return null;
  const out: Person[] = [];
  for (const k of list) {
    const from = (k as { submission?: { from?: Partial<Person> } } | null)?.submission?.from;
    if (typeof from?.name !== 'string' || typeof from.email !== 'string') return null;
    out.push({ name: from.name, email: from.email });
  }
  return out;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The text with each sender's name masked where it says who said something (see the module comment). */
export function content(text: string, from: readonly Person[]): string {
  // Longest name first, so a name inside a longer one is never masked in place of it.
  const people = [...from].sort((a, b) => b.name.length - a.name.length);
  let out = text;
  for (const p of people) out = out.replace(new RegExp(`(?<!asked of |To be sent by )${escape(oneLine(p.name))} <${escape(oneLine(p.email))}>`, 'g'), '\u0000');
  for (const p of people) out = out.replaceAll(`confirmed by ${oneLine(p.name)}`, 'confirmed by \u0000');
  return out;
}

const lineOf = (text: string, n: string): string | undefined => (/^[1-9]\d*$/.test(n) ? text.split('\n')[Number(n) - 1] : undefined);

/**
 * The record for `source`, whose exact text is `text`, written from the kept replies `kept` (submissions.json's text):
 * `said` is who said each attributed line, by line number. A name that matches no kept reply cannot be recorded.
 */
export function makeRecord(source: string, text: string, kept: string, said: Readonly<Record<string, readonly Person[]>>, hash: Hash): ProvenanceRecord {
  const from = senders(kept);
  if (!from) throw new Error('the kept replies are not a list of replies');
  const names = from.map((p) => p.name);
  const lines: Record<string, RecordLine> = {};
  for (const [n, by] of Object.entries(said)) {
    const line = lineOf(text, n);
    if (line === undefined) throw new Error(`line ${n} is not in ${source}`);
    const replies = by.map((p) => from.findIndex((q) => q.name === p.name && q.email === p.email));
    if (!by.length || replies.includes(-1)) throw new Error(`line ${n} of ${source} names no one who sent a kept reply`);
    lines[n] = { sha256: hash(content(line, from)), by: by.map((p) => ({ name: p.name, email: p.email, ...withCheck(p.name, names) })), replies };
  }
  const r: Unsealed = { version: 2, source, sha256: hash(text), content: hash(content(text, from)), replies: hash(kept), lines };
  return { ...r, seal: hash(sealed(r)) };
}

const withCheck = (name: string, names: readonly string[]) => {
  const check = nameCheck(name, names);
  return check ? { check } : {};
};

const isText = (v: unknown): v is string => typeof v === 'string';
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Who said each line of `source`, from its record, or why the record cannot be used: missing, not one the apply step
 * writes, for another source, changed, or no longer matching the source's text or the kept replies. `text` and `kept`
 * are the source's and submissions.json's exact text, or undefined when there is none.
 */
export function readRecord(raw: unknown, source: string, text: string | undefined, kept: string | undefined, hash: Hash): { readonly lines: Readonly<Record<string, readonly Attributed[]>> } | { readonly refused: string } {
  if (raw === undefined || raw === null) return { refused: 'no record of who said it is kept beside it' };
  if (!isObject(raw) || raw['version'] !== 2 || !isText(raw['source']) || !isText(raw['sha256']) || !isText(raw['content']) || !isText(raw['replies']) || !isText(raw['seal']) || !isObject(raw['lines']))
    return { refused: 'the record of who said it is not one the apply step writes' };
  if (raw['source'] !== source) return { refused: `the record kept beside it is for ${JSON.stringify(raw['source'])}` };
  const lines: Record<string, RecordLine> = {};
  for (const [n, l] of Object.entries(raw['lines'])) {
    if (!isObject(l) || !isText(l['sha256']) || !Array.isArray(l['by']) || !Array.isArray(l['replies'])) return { refused: `the record of line ${n} is not one the apply step writes` };
    const by = l['by'] as unknown[];
    if (!by.every((p) => isObject(p) && isText(p['name']) && isText(p['email']) && (p['check'] === undefined || isText(p['check'])))) return { refused: `the record of line ${n} is not one the apply step writes` };
    lines[n] = { sha256: l['sha256'], by: by as Attributed[], replies: l['replies'] as number[] };
  }
  const r: Unsealed = { version: 2, source, sha256: raw['sha256'], content: raw['content'], replies: raw['replies'], lines };
  if (hash(sealed(r)) !== raw['seal']) return { refused: 'its record of who said it has been changed since the apply step wrote it' };
  const from = kept === undefined || hash(kept) !== r.replies ? null : senders(kept);
  if (!from) return { refused: 'the replies its record was written from are not the ones kept beside it' };
  // The exact text may differ only in the names masked from its content, which the walk never reads as attribution.
  if (text === undefined || hash(content(text, from)) !== r.content) return { refused: 'it has been changed since the apply step wrote it and its record' };
  const names = from.map((p) => p.name);
  const out: Record<string, readonly Attributed[]> = {};
  for (const [n, l] of Object.entries(lines)) {
    const line = lineOf(text, n);
    if (line === undefined || hash(content(line, from)) !== l.sha256) return { refused: `line ${n} is not the line its record describes` };
    if (!l.by.length || l.by.length !== l.replies.length) return { refused: `the record of line ${n} names no one, or names someone without their reply` };
    for (const [i, p] of l.by.entries()) {
      const at = l.replies[i]!;
      const sent = Number.isInteger(at) ? from[at] : undefined;
      if (!sent || sent.name !== p.name || sent.email !== p.email) return { refused: `the record of line ${n} names someone no kept reply was sent under` };
      if ((p.check ?? null) !== nameCheck(p.name, names)) return { refused: `the record of line ${n} does not carry the check its name needs` };
    }
    out[n] = l.by.map((p) => ({ name: p.name, email: p.email, ...(p.check ? { check: p.check } : {}) }));
  }
  return { lines: out };
}
