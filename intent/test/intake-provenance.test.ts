/**
 * Who said what, once the intake's replies reach the factory (Patterns 7 and 19 of intent/PAPER.md): only what a
 * person chose is theirs and confirmed, with their name on it; a recommendation nobody touched stays the factory's
 * assumption all the way through the walk; every kept reply counts, a later one overrides only what it answers, and
 * every note and file names the sender who sent it.
 */
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { items, type IntakeDef, type Item } from '../blocks/factory-intake/index.ts';
import { applyReply, walkWorkspace } from '../src/intake-cli.ts';

const CPL = resolve(import.meta.dirname, '../factory/walks/cpl');
const committed = JSON.parse(readFileSync(join(CPL, 'intake/form.json'), 'utf8')) as IntakeDef;
const item = (id: string): Item => items(committed).find((x) => x.item.id === id)!.item;
const CHERYL = { name: 'Cheryl', email: 'cheryl@example.edu' };
const PAT = { name: 'Pat', email: 'pat@example.edu' };
const fee = item('fee-when');
const key = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const fileRef = (n: number, on: string, name: string) => ({ key: key(n), item: on, name, size: 6, sha256: String(n).repeat(64).slice(0, 64), type: 'text/plain' });

interface Reply {
  readonly file: string;
  readonly from: { name: string; email: string };
  readonly receivedAt: string;
  readonly replies?: Record<string, unknown>;
  readonly files?: ReturnType<typeof fileRef>[];
  readonly note?: string;
}

/** A workspace copy and a receiver copy holding the given replies; the callback gets both. */
function withReplies(replies: readonly Reply[], body: (ws: string, from: string, written: unknown[]) => void) {
  const dir = mkdtempSync(join(tmpdir(), 'intake-prov-'));
  try {
    const ws = join(dir, 'ws');
    cpSync(join(CPL, 'ws'), ws, { recursive: true });
    const from = join(dir, 'copy');
    mkdirSync(join(from, 'replies'), { recursive: true });
    mkdirSync(join(from, 'files'));
    const written: unknown[] = [];
    for (const r of replies) {
      for (const f of r.files ?? []) writeFileSync(join(from, 'files', f.key), 'a,b,c\n');
      const kept = { submission: { form: committed.id, version: committed.version, from: r.from, replies: r.replies ?? {}, files: r.files ?? [], ...(r.note ? { note: r.note } : {}) }, receivedAt: r.receivedAt };
      written.push(kept);
      writeFileSync(join(from, 'replies', r.file), JSON.stringify(kept));
    }
    body(ws, from, written);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The walk's statements that came from what the intake wrote into the workspace. */
const fromIntake = (ws: string) => walkWorkspace(ws).prepared.statements.filter((s) => JSON.stringify(s.supplied).includes(`intake-${committed.id}`));
/** Everything the intake wrote under sources/, in one text. */
const written = (ws: string, before: readonly string[]) =>
  readdirSync(join(ws, 'sources'))
    .filter((f) => !before.includes(f))
    .map((f) => readFileSync(join(ws, 'sources', f), 'utf8'))
    .join('\n');
const before = readdirSync(join(CPL, 'ws', 'sources'));
const lineOf = (md: string, start: string) => md.split('\n').find((l) => l.startsWith(`- ${start}`)) ?? '';

test('the walk reads an untouched recommendation as the factory’s assumption, and only a chosen answer as the person’s, with their name', () => {
  // Cheryl corrects the fee; Pat later chooses two recommendations himself, one listed and one summarised by id.
  const levels = item('levels');
  const signIn = item('sign-in');
  assert.ok(signIn.from !== undefined && levels.from === undefined, 'the fixture still has one summarised and one listed recommendation');
  const r: Reply[] = [
    { file: 'a', from: CHERYL, receivedAt: '2026-12-01T10:00:00Z', replies: { 'fee-when': { state: 'given', value: fee.options![1] } } },
    { file: 'b', from: PAT, receivedAt: '2026-12-02T10:00:00Z', replies: { levels: { state: 'given', value: true }, 'sign-in': { state: 'given', value: true } } },
  ];
  withReplies(r, (ws, from) => {
    applyReply(ws, from, committed);
    const st = fromIntake(ws);
    assert.ok(st.length > 0, 'the walk reads what the intake wrote');
    const chosen = new Set(['fee-when', 'levels', 'sign-in']);
    for (const { item: i } of items(committed)) {
      if (chosen.has(i.id)) continue;
      const about = st.filter((s) => (i.from === undefined ? s.text.startsWith(`${i.label}:`) : /stand as assumptions/.test(s.text) && s.text.split(/[:,.]\s*/).map((x) => x.trim()).includes(i.id)));
      assert.ok(about.length > 0, `the untouched "${i.id}" is still recorded, as an assumption with its source`);
      for (const s of about) {
        assert.equal(s.state, 'assumed', `"${i.id}" was never chosen by anyone: ${s.text}`);
        assert.notEqual(s.supplied.kind, 'person', `"${i.id}" is not anyone’s words: ${s.text}`);
      }
    }
    // Nothing that says it is an assumption is read as a person's confirmed words.
    for (const s of st.filter((s) => /assumption/.test(s.text))) assert.ok(s.state === 'assumed' && s.supplied.kind !== 'person', s.text);
    const said = (pred: (t: string) => boolean, who: string) => {
      const s = st.filter((x) => pred(x.text));
      assert.equal(s.length, 1, `one statement for what ${who} chose`);
      assert.equal(s[0]!.state, 'confirmed', s[0]!.text);
      assert.equal(s[0]!.supplied.kind, 'person', s[0]!.text);
      assert.ok(s[0]!.text.includes(who), `${who} is named: ${s[0]!.text}`);
    };
    said((t) => t.startsWith(`${fee.label}:`), 'Cheryl');
    said((t) => t.startsWith(`${levels.label}:`), 'Pat');
    said((t) => /^Confirmed as the factory proposed/.test(t) && t.includes('sign-in'), 'Pat');
  });
});

test('each note is attributed to the sender who wrote it', () => {
  const r: Reply[] = [
    { file: 'a', from: CHERYL, receivedAt: '2026-12-01T10:00:00Z', note: 'NOTE-BY-CHERYL' },
    { file: 'b', from: PAT, receivedAt: '2026-12-02T10:00:00Z', note: 'NOTE-BY-PAT', replies: { 'fee-when': { state: 'given', value: fee.options![1] } } },
    { file: 'c', from: { name: 'Lee', email: 'lee@example.edu' }, receivedAt: '2026-12-03T10:00:00Z', replies: { levels: { state: 'given', value: false } } },
  ];
  withReplies(r, (ws, from) => {
    applyReply(ws, from, committed);
    const md = written(ws, before);
    const notes = md.split('\n').filter((l) => /^Note from /.test(l));
    assert.deepEqual(notes.filter((l) => l.includes('NOTE-BY-CHERYL')), ['Note from Cheryl: NOTE-BY-CHERYL'], md);
    assert.deepEqual(notes.filter((l) => l.includes('NOTE-BY-PAT')), ['Note from Pat: NOTE-BY-PAT'], md);
    assert.ok(!notes.some((l) => l.startsWith('Note from Lee')), 'no note is put in the mouth of a sender who wrote none');
  });
});

test('a later reply that leaves an item at the recommendation never erases an earlier correction', () => {
  const r: Reply[] = [
    { file: 'a', from: CHERYL, receivedAt: '2026-12-01T10:00:00Z', replies: { 'fee-when': { state: 'given', value: fee.options![1] } } },
    { file: 'b', from: PAT, receivedAt: '2026-12-02T10:00:00Z', replies: { 'fee-when': { state: 'default' } } },
  ];
  withReplies(r, (ws, from) => {
    applyReply(ws, from, committed);
    const line = lineOf(written(ws, before), `${fee.label}:`);
    assert.ok(line.includes(`${fee.options![1]} (corrected`), line);
    assert.ok(line.includes('Cheryl <cheryl@example.edu>') && !line.includes('Pat'), line);
  });
});

test('a later reply that answers the same item overrides it, in the order received, and names the later sender', () => {
  // File names sort the other way from the times received: the order is the receiver's clock, not the file name.
  const r: Reply[] = [
    { file: 'z', from: CHERYL, receivedAt: '2026-12-01T10:00:00Z', replies: { 'fee-when': { state: 'given', value: fee.options![1] } } },
    { file: 'a', from: PAT, receivedAt: '2026-12-02T10:00:00Z', replies: { 'fee-when': { state: 'given', value: fee.options![2] } } },
  ];
  withReplies(r, (ws, from) => {
    applyReply(ws, from, committed);
    const line = lineOf(written(ws, before), `${fee.label}:`);
    assert.ok(line.startsWith(`- ${fee.label}: ${fee.options![2]} (corrected`), line);
    assert.ok(line.includes('Pat <pat@example.edu>') && !line.includes('Cheryl'), line);
  });
});

test('every kept reply is written beside the source, in the order received, and only those', () => {
  const r: Reply[] = [
    { file: 'z', from: CHERYL, receivedAt: '2026-12-01T10:00:00Z', replies: { 'fee-when': { state: 'given', value: fee.options![1] } } },
    { file: 'a', from: PAT, receivedAt: '2026-12-02T10:00:00Z', note: 'later' },
    { file: 'm', from: { name: '', email: '' }, receivedAt: '2026-12-03T10:00:00Z' },
  ];
  withReplies(r, (ws, from, kept) => {
    applyReply(ws, from, committed);
    const path = join(ws, 'intake', committed.id, 'submissions.json');
    assert.ok(existsSync(path), 'submissions.json is written');
    assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), [kept[0], kept[1]]);
  });
});

test('files from every kept reply are kept, and each file line names its sender', () => {
  const k1 = fileRef(1, 'banner-fields', 'fields.csv');
  const k2 = fileRef(2, 'banner-fields', 'more fields.csv');
  const k3 = fileRef(3, 'access-policy', 'policy.txt');
  const r: Reply[] = [
    { file: 'a', from: CHERYL, receivedAt: '2026-12-01T10:00:00Z', files: [k1] },
    { file: 'b', from: PAT, receivedAt: '2026-12-02T10:00:00Z', files: [k2, k3] },
  ];
  withReplies(r, (ws, from) => {
    const out = applyReply(ws, from, committed);
    assert.equal(out.files, 3);
    assert.deepEqual(readdirSync(join(ws, 'intake', committed.id, 'files')).sort(), [`${k1.key}-fields.csv`, `${k2.key}-more_fields.csv`, `${k3.key}-policy.txt`]);
    const md = written(ws, before);
    const fileLine = (k: string) => md.split('\n').filter((l) => l.includes(`key ${k}`));
    assert.equal(fileLine(k1.key).length, 1, md);
    assert.ok(fileLine(k1.key)[0]!.includes('Cheryl <cheryl@example.edu>'), fileLine(k1.key)[0]);
    for (const k of [k2.key, k3.key]) {
      assert.equal(fileLine(k).length, 1, md);
      assert.ok(fileLine(k)[0]!.includes('Pat <pat@example.edu>') && !fileLine(k)[0]!.includes('Cheryl'), fileLine(k)[0]);
    }
    assert.ok(lineOf(md, `${item('banner-fields').label}:`).includes('2 files sent'), md);
  });
});

test('“Not confirmed by” names every sender, not only the latest', () => {
  const r: Reply[] = [
    { file: 'a', from: CHERYL, receivedAt: '2026-12-01T10:00:00Z', replies: { 'fee-when': { state: 'given', value: fee.options![1] } } },
    { file: 'b', from: PAT, receivedAt: '2026-12-02T10:00:00Z', replies: { levels: { state: 'given', value: false } } },
    { file: 'c', from: CHERYL, receivedAt: '2026-12-03T10:00:00Z', note: 'again' },
  ];
  withReplies(r, (ws, from) => {
    applyReply(ws, from, committed);
    const md = written(ws, before);
    const lines = md.split('\n').filter((l) => /[Nn]ot confirmed by/.test(l));
    assert.ok(lines.length > 0, md);
    for (const l of lines) {
      assert.ok(l.includes('Cheryl') && l.includes('Pat'), l);
      assert.ok(!/Cheryl[^\n]*Cheryl/.test(l.replace(/\(from [^)]*\)/g, '')), `each sender named once: ${l}`);
    }
    // The same holds where the walk reads it: the statement that lists the factory's proposals names everyone.
    for (const s of fromIntake(ws).filter((s) => /stand as assumptions/.test(s.text))) {
      assert.ok(s.text.includes('Cheryl') && s.text.includes('Pat'), s.text);
      assert.equal(s.state, 'assumed', s.text);
    }
  });
});
