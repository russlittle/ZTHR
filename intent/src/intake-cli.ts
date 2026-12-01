/**
 * The factory intake from the command line, on a workspace:
 *
 *   intent intake form  --workspace <ws> --overlay <overlay.json> [--out <form.json>]
 *       walk the workspace (every default taken), draw the intake page from it and the overlay, and write it
 *   intent intake apply --workspace <ws> --from <dir> [--form <form.json>]
 *       read what the receiver kept (a copy of its bucket folder for the form: replies/ and files/), merge every reply
 *       it accepts in the order received, and write what the senders said as sources/intake-<form>.md, what nobody
 *       chose as sources/assumed-intake-<form>.md (the factory's assumptions), and the files under intake/<form>/files/
 *
 * The page, the receiver and this command share one definition, so a reply is checked the same way three times.
 */
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkSubmission, IDENTITY, toSources, type Ask, type IntakeDef, type Merged, type Person, type Submission } from '../blocks/factory-intake/index.ts';
import { makeRecord, readRecord, type Attributed } from '../blocks/factory-intake/record.ts';
import { nextNextNext, type Walked } from './defaults.ts';
import { askFromWalk, type Overlay } from './intake-ask.ts';

const json = <T>(p: string): T => JSON.parse(readFileSync(p, 'utf8')) as T;
const optional = <T>(p: string): T | undefined => (existsSync(p) ? json<T>(p) : undefined);

/** A workspace walked the way the studio would: its sources, readings, answers, and the choices kept beside them. */
export function walkWorkspace(dir: string, o: { withoutIntake?: boolean } = {}): Walked {
  const list = (d: string) => (existsSync(d) ? readdirSync(d).filter((f) => !f.startsWith('.')).sort() : []);
  const options = optional<object>(join(dir, 'options.json'));
  const people = optional<object>(join(dir, 'people.json'));
  const journeys = optional<object>(join(dir, 'journeys.json'));
  const files = list(join(dir, 'sources'))
    .filter((f) => !(o.withoutIntake && /^(assumed-)?intake-.*\.md$/.test(f)))
    .map((f) => ({ path: f, text: readFileSync(join(dir, 'sources', f), 'utf8') }));
  const { provenance, unrecorded } = records(dir, files);
  return nextNextNext({
    files,
    readings: list(join(dir, 'readings')).map((f) => json(join(dir, 'readings', f))),
    answers: optional(join(dir, 'answers.json')) ?? {},
    ...(options ? { options } : {}),
    ...(people ? { people } : {}),
    ...(journeys ? { journeys } : {}),
    ...(Object.keys(provenance).length ? { provenance } : {}),
    ...(Object.keys(unrecorded).length ? { unrecorded } : {}),
  } as never);
}

const SHA = (text: string) => createHash('sha256').update(text).digest('hex');
const INTAKE_SOURCE = /^intake-([a-z0-9][a-z0-9-]{0,63})\.md$/;

/**
 * Who said each line of what the intake wrote, from the one place each source's record can be: sources/intake-<form>.md
 * is read with intake/<form>/provenance.json and nothing else, checked against the source and the kept replies
 * (blocks/factory-intake/record.ts). A source with no usable record, and a copy of what the intake wrote under another
 * name, are named in `unrecorded` with why: the walk reads every line of them as an assumption.
 */
function records(dir: string, files: readonly { path: string; text: string }[]) {
  const provenance: Record<string, Readonly<Record<string, readonly Attributed[]>>> = {};
  const unrecorded: Record<string, string> = {};
  const text = (p: string) => (existsSync(p) ? readFileSync(p, 'utf8') : undefined);
  for (const f of files) {
    const id = INTAKE_SOURCE.exec(f.path)?.[1];
    if (!id) {
      if (!/^assumed-/.test(f.path) && f.text.includes(IDENTITY)) unrecorded[f.path] = 'it is what the intake wrote, under another name; only intake-<form>.md is read with its record';
      continue;
    }
    let raw: unknown;
    const kept = text(join(dir, 'intake', id, 'provenance.json'));
    try {
      raw = kept === undefined ? undefined : JSON.parse(kept);
    } catch {
      raw = {};
    }
    const r = readRecord(raw, f.path, f.text, text(join(dir, 'intake', id, 'submissions.json')), SHA);
    if ('lines' in r) provenance[f.path] = r.lines;
    else unrecorded[f.path] = r.refused;
  }
  return { provenance, unrecorded };
}

/** The intake page for a workspace. The intake's own reply is left out of the walk, so the page does not ask about itself. */
export function intakeForm(dir: string, overlay: Overlay): IntakeDef {
  return askFromWalk(walkWorkspace(dir, { withoutIntake: true }), overlay);
}

export interface Kept {
  readonly submission: Submission;
  readonly receivedAt: string;
}

/** A kept reply left out, and why: unreadable, not one the page makes, or a part of it that cannot be taken. */
export interface Refused {
  /** The reply's file name in the receiver's replies folder. */
  readonly reply: string;
  readonly why: string;
}

/** Each kept reply read and checked: the readable, valid ones in the order received, and every other one named with why. */
function readReplies(from: string, def: IntakeDef): { kept: (Kept & { readonly file: string })[]; refused: Refused[] } {
  const refused: Refused[] = [];
  const kept: (Kept & { readonly file: string })[] = [];
  const names = existsSync(join(from, 'replies')) ? readdirSync(join(from, 'replies')).filter((f) => !f.startsWith('.')).sort() : [];
  for (const file of names) {
    let k: unknown;
    try {
      k = JSON.parse(readFileSync(join(from, 'replies', file), 'utf8'));
    } catch {
      refused.push({ reply: file, why: 'it could not be read as a reply' });
      continue;
    }
    const o = (typeof k === 'object' && k !== null ? k : {}) as Record<string, unknown>;
    const sub = o['submission'];
    if (typeof sub !== 'object' || sub === null || Array.isArray(sub)) {
      refused.push({ reply: file, why: 'it holds no reply' });
      continue;
    }
    if (typeof o['receivedAt'] !== 'string' || !o['receivedAt']) {
      refused.push({ reply: file, why: 'it does not say when it was received' });
      continue;
    }
    const problems = checkSubmission(def, sub as Submission);
    if (problems.length) {
      refused.push({ reply: file, why: problems.map((p) => `${p.path}: ${p.message}`).join('; ') });
      continue;
    }
    kept.push({ file, submission: sub as Submission, receivedAt: o['receivedAt'] });
  }
  kept.sort((a, b) => a.receivedAt.localeCompare(b.receivedAt));
  return { kept, refused };
}

/**
 * Every reply the receiver kept that the definition accepts, merged in the order received. A later answer to an item
 * overrides the earlier one; a later reply that leaves the item at the recommendation keeps it; a later reply that
 * passes an answered item on keeps the answer and shows the ask beside it. A file belongs to the reply that first
 * listed it: a later reply from another sender listing the same key is refused for that file, and a file whose bytes do not match the checksum its reply recorded
 * is left out and named. Each answer, note and
 * file names the sender it came from: the name and email they typed, not an authenticated identity. A reply that
 * cannot be read or that the page would not make is left out and named in `refused`, never half-read.
 *
 * Writes what the senders said to sources/intake-<form>.md, which the walk reads as theirs, and every recommendation
 * nobody chose to sources/assumed-intake-<form>.md, which the walk reads as the factory's assumptions; the files of
 * every kept reply under intake/<form>/files/, every kept reply to intake/<form>/submissions.json, and who said each
 * line of the source to intake/<form>/provenance.json, which is where the walk takes attribution from.
 *
 * By design: a sender is only the name and email they typed; a later answer replaces an earlier one whoever sends it
 * (every reply stays in submissions.json); and a listed file with no bytes in the copy stops the apply, since the
 * receiver keeps a reply only once its files have arrived, so the copy is incomplete (see intake/README.md).
 */
export function applyReply(dir: string, from: string, def: IntakeDef): { source: string; assumed: string | null; files: number; kept: Kept; all: Kept[]; refused: Refused[] } {
  const { kept: read, refused } = readReplies(from, def);
  const all: Kept[] = read.map((k) => ({ submission: k.submission, receivedAt: k.receivedAt }));
  const kept = all.at(-1);
  if (!kept) throw new Error(`no accepted reply for "${def.id}" in ${from}${refused.length ? ` (left out: ${refused.map((r) => `${r.reply}: ${r.why}`).join('; ')})` : ''}`);
  const replies: Record<string, Submission['replies'][string]> = {};
  const who: Record<string, Person> = {};
  const asks: Record<string, (Ask & { by: Person })[]> = {};
  const fileFrom: Record<string, Person> = {};
  const fileRefs = new Map<string, Submission['files'][number]>();
  const fileReply: Record<string, string> = {};
  const same = (a: Person, b: Person) => a.email.trim().toLowerCase() === b.email.trim().toLowerCase();
  for (const k of read) {
    const sender = k.submission.from;
    for (const [id, r] of Object.entries(k.submission.replies)) {
      // "default" is no answer: it leaves whatever an earlier reply said.
      if (r.state === 'default') continue;
      if (r.state === 'ask' && replies[id]?.state === 'given') {
        // Passing on an answered item does not erase the answer: both stand until the person asked answers.
        (asks[id] ??= []).push({ name: r.name, email: r.email, ...(r.note ? { note: r.note } : {}), by: sender });
        continue;
      }
      replies[id] = r;
      who[id] = sender;
      delete asks[id];
    }
    for (const f of k.submission.files) {
      const owner = fileFrom[f.key];
      if (!owner) {
        fileRefs.set(f.key, f);
        fileFrom[f.key] = sender;
        fileReply[f.key] = k.file;
      } else if (!same(owner, sender)) refused.push({ reply: k.file, why: `it lists the file ${f.key}, which an earlier reply from another sender sent; the file stays with that reply` });
    }
  }
  // The receiver's copy of the bytes is the record: a file is kept only if its bytes are the ones its reply recorded.
  for (const f of [...fileRefs.values()]) {
    const bytes = join(from, 'files', f.key);
    if (!existsSync(bytes)) throw new Error(`the file "${f.name}" (${f.key}) is listed but was not copied from the receiver`);
    if (createHash('sha256').update(readFileSync(bytes)).digest('hex') !== f.sha256) {
      fileRefs.delete(f.key);
      delete fileFrom[f.key];
      refused.push({ reply: fileReply[f.key]!, why: `the bytes kept for the file ${f.key} do not match the checksum its reply recorded; the file is left out` });
    }
  }
  const merged: Merged = { who, files: fileFrom, asks, senders: all.map((k) => ({ from: k.submission.from, receivedAt: k.receivedAt, ...(k.submission.note?.trim() ? { note: k.submission.note } : {}) })) };
  const sub: Submission = { ...kept.submission, replies, files: [...fileRefs.values()] };
  const { said, assumed, provenance } = toSources(def, sub, kept.receivedAt, merged);
  const source = join(dir, 'sources', `intake-${def.id}.md`);
  const assumedPath = join(dir, 'sources', `assumed-intake-${def.id}.md`);
  writeFileSync(source, said);
  if (assumed) writeFileSync(assumedPath, assumed);
  else rmSync(assumedPath, { force: true });
  const out = join(dir, 'intake', def.id);
  mkdirSync(join(out, 'files'), { recursive: true });
  let files = 0;
  for (const f of sub.files) {
    const bytes = join(from, 'files', f.key);
    // Keys are the receiver's; the name is only a label after it, made safe for any file system.
    copyFileSync(bytes, join(out, 'files', `${f.key}-${f.name.replace(/[^\w.-]+/g, '_').slice(0, 120)}`));
    files++;
  }
  // Who said each line of the source, bound to the source and the kept replies: the walk takes attribution from this
  // record alone, never from the text, and only while it still matches both.
  const keptText = `${JSON.stringify(all, null, 1)}\n`;
  writeFileSync(join(out, 'submissions.json'), keptText);
  writeFileSync(join(out, 'provenance.json'), `${JSON.stringify(makeRecord(`intake-${def.id}.md`, said, keptText, provenance, SHA), null, 1)}\n`);
  writeFileSync(join(out, 'submission.json'), `${JSON.stringify(kept, null, 1)}\n`);
  return { source, assumed: assumed ? assumedPath : null, files, kept, all, refused };
}

export function intakeCli(args: readonly string[]): number {
  const arg = (k: string) => {
    const i = args.indexOf(k);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const ws = arg('--workspace');
  if (args[0] === 'form' && ws && arg('--overlay')) {
    const def = intakeForm(ws, json<Overlay>(arg('--overlay')!));
    const text = `${JSON.stringify(def, null, 1)}\n`;
    if (arg('--out')) writeFileSync(arg('--out')!, text);
    else process.stdout.write(text);
    return 0;
  }
  if (args[0] === 'apply' && ws && arg('--from') && arg('--form')) {
    const r = applyReply(ws, arg('--from')!, json<IntakeDef>(arg('--form')!));
    for (const x of r.refused) process.stderr.write(`left out ${x.reply}: ${x.why}\n`);
    process.stdout.write(`wrote ${r.source} and ${r.files} file(s), from ${r.all.length} repl${r.all.length === 1 ? 'y' : 'ies'}, the latest from ${r.kept.submission.from.name} received ${r.kept.receivedAt}${r.assumed ? `; what nobody chose is in ${r.assumed}` : ''}\n`);
    return 0;
  }
  process.stderr.write('usage: intent intake form --workspace <ws> --overlay <overlay.json> [--out <form.json>]\n       intent intake apply --workspace <ws> --from <receiver copy> --form <form.json>\n');
  return 2;
}
