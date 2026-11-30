/**
 * The factory intake from the command line, on a workspace:
 *
 *   intent intake form  --workspace <ws> --overlay <overlay.json> [--out <form.json>]
 *       walk the workspace (every default taken), draw the intake page from it and the overlay, and write it
 *   intent intake apply --workspace <ws> --from <dir> [--form <form.json>]
 *       read what the receiver kept (a copy of its bucket folder for the form: replies/ and files/), and write the latest
 *       reply into the workspace as sources/intake-<form>.md, with its files under intake/<form>/files/
 *
 * The page, the receiver and this command share one definition, so a reply is checked the same way three times.
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkSubmission, toSource, type IntakeDef, type Person, type Submission } from '../blocks/factory-intake/index.ts';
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
  return nextNextNext({
    files: list(join(dir, 'sources'))
      .filter((f) => !(o.withoutIntake && /^intake-.*\.md$/.test(f)))
      .map((f) => ({ path: f, text: readFileSync(join(dir, 'sources', f), 'utf8') })),
    readings: list(join(dir, 'readings')).map((f) => json(join(dir, 'readings', f))),
    answers: optional(join(dir, 'answers.json')) ?? {},
    ...(options ? { options } : {}),
    ...(people ? { people } : {}),
    ...(journeys ? { journeys } : {}),
  } as never);
}

/** The intake page for a workspace. The intake's own reply is left out of the walk, so the page does not ask about itself. */
export function intakeForm(dir: string, overlay: Overlay): IntakeDef {
  return askFromWalk(walkWorkspace(dir, { withoutIntake: true }), overlay);
}

export interface Kept {
  readonly submission: Submission;
  readonly receivedAt: string;
}

/**
 * Every reply the receiver kept that the definition accepts, merged in the order received: a later reply changes only
 * the items it answered, so a reply on one section never erases another's corrections. Each answer names who gave it.
 */
export function applyReply(dir: string, from: string, def: IntakeDef): { source: string; files: number; kept: Kept; all: Kept[] } {
  const subs = existsSync(join(from, 'replies')) ? readdirSync(join(from, 'replies')).filter((f) => !f.startsWith('.')) : [];
  const all = subs
    .map((f) => json<Kept>(join(from, 'replies', f)))
    .filter((k) => k.submission?.form === def.id && checkSubmission(def, k.submission).length === 0)
    .sort((a, b) => a.receivedAt.localeCompare(b.receivedAt));
  const kept = all.at(-1);
  if (!kept) throw new Error(`no accepted reply for "${def.id}" in ${from}`);
  const replies: Record<string, Submission['replies'][string]> = {};
  const who: Record<string, Person> = {};
  const fileRefs = new Map<string, Submission['files'][number]>();
  for (const k of all) {
    for (const [id, r] of Object.entries(k.submission.replies)) {
      replies[id] = r;
      who[id] = k.submission.from;
    }
    for (const f of k.submission.files) fileRefs.set(f.key, f);
  }
  const notes = all.map((k) => k.submission.note?.trim()).filter(Boolean);
  const merged: Submission = { ...kept.submission, replies, files: [...fileRefs.values()], ...(notes.length ? { note: notes.join('\n') } : {}) };
  const source = join(dir, 'sources', `intake-${def.id}.md`);
  writeFileSync(source, toSource(def, merged, kept.receivedAt, who, all.map((k) => ({ from: k.submission.from, receivedAt: k.receivedAt }))));
  const out = join(dir, 'intake', def.id);
  mkdirSync(join(out, 'files'), { recursive: true });
  let files = 0;
  for (const f of merged.files) {
    const bytes = join(from, 'files', f.key);
    if (!existsSync(bytes)) throw new Error(`the file "${f.name}" (${f.key}) is listed but was not copied from the receiver`);
    // Keys are the receiver's; the name is only a label after it, made safe for any file system.
    copyFileSync(bytes, join(out, 'files', `${f.key}-${f.name.replace(/[^\w.-]+/g, '_').slice(0, 120)}`));
    files++;
  }
  writeFileSync(join(out, 'submissions.json'), `${JSON.stringify(all, null, 1)}\n`);
  writeFileSync(join(out, 'submission.json'), `${JSON.stringify(kept, null, 1)}\n`);
  return { source, files, kept, all };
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
    process.stdout.write(`wrote ${r.source} and ${r.files} file(s), from the reply of ${r.kept.submission.from.name} received ${r.kept.receivedAt}\n`);
    return 0;
  }
  process.stderr.write('usage: intent intake form --workspace <ws> --overlay <overlay.json> [--out <form.json>]\n       intent intake apply --workspace <ws> --from <receiver copy> --form <form.json>\n');
  return 2;
}
