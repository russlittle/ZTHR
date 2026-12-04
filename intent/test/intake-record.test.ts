/**
 * Through the walk: a line of what the intake wrote is a person's word only while its record, kept in the one place
 * that source's record can be, still describes the source and the replies it came from (Patterns 7 and 19 of
 * intent/PAPER.md). Missing, emptied, edited, duplicated or mismatched, the record is refused and every line reads as
 * an assumption; nothing is re-attributed. A name that mixes scripts leaves its lines open for a person to confirm.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { items, type IntakeDef, type Item } from '../blocks/factory-intake/index.ts';
import { nextNextNext } from '../src/defaults.ts';
import type { Statement } from '../src/frame.ts';
import { applyReply, walkWorkspace } from '../src/intake-cli.ts';

const CPL = resolve(import.meta.dirname, '../factory/walks/cpl');
const def = JSON.parse(readFileSync(join(CPL, 'intake/form.json'), 'utf8')) as IntakeDef;
const item = (id: string): Item => items(def).find((x) => x.item.id === id)!.item;
const CHERYL = { name: 'Cheryl', email: 'cheryl@example.edu' };
const PAT = { name: 'Pat', email: 'pat@example.edu' };
const fee = item('fee-when');
const transcript = item('transcript');
const SOURCE = `intake-${def.id}.md`;

interface Reply {
  readonly file: string;
  readonly from: { name: string; email: string };
  readonly at: string;
  readonly replies: object;
  readonly note?: string;
}
const cheryl: Reply = { file: 'a', from: CHERYL, at: '2026-12-01T10:00:00Z', replies: { 'fee-when': { state: 'given', value: fee.options![1] } } };
const pat: Reply = { file: 'b', from: PAT, at: '2026-12-02T10:00:00Z', replies: { transcript: { state: 'given', value: 'Pat’s answer' } } };

/** Applies the replies to a fresh copy of the CPL workspace, lets `then` change it, and hands back the workspace. */
function applied<T>(replies: readonly Reply[], body: (ws: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), 'intake-rec-'));
  try {
    const ws = join(dir, 'ws');
    cpSync(join(CPL, 'ws'), ws, { recursive: true });
    const from = join(dir, 'copy');
    mkdirSync(join(from, 'replies'), { recursive: true });
    mkdirSync(join(from, 'files'));
    for (const r of replies) writeFileSync(join(from, 'replies', r.file), JSON.stringify({ submission: { form: def.id, version: def.version, from: r.from, replies: r.replies, files: [], ...(r.note ? { note: r.note } : {}) }, receivedAt: r.at }));
    applyReply(ws, from, def);
    return body(ws);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The walk's statements that came from what the intake wrote, wherever it is now. */
const fromIntake = (ws: string, path = SOURCE) => walkWorkspace(ws).prepared.statements.filter((s) => JSON.stringify(s.supplied).includes(path));
const by = (s: Statement) => (s.supplied.kind === 'person' ? s.supplied.by : undefined);
const record = (ws: string) => join(ws, 'intake', def.id, 'provenance.json');
const source = (ws: string) => join(ws, 'sources', SOURCE);
const sha = (t: string) => createHash('sha256').update(t).digest('hex');

/** Nothing the intake wrote is anyone's word: no statement from it is confirmed, and none names a supplier. */
function noOnesWord(statements: readonly Statement[], why: RegExp) {
  assert.ok(statements.length > 0);
  for (const s of statements) {
    assert.notEqual(s.state, 'confirmed', s.text);
    assert.equal(by(s), undefined, s.text);
    assert.equal(s.supplied.kind, 'derived', s.text);
  }
  assert.ok(statements.some((s) => s.supplied.kind === 'derived' && why.test(s.supplied.rule)), JSON.stringify(statements.map((s) => s.supplied)));
}

/** As applied: Cheryl for the fee, Pat for his answer, each confirmed. */
function asApplied(statements: readonly Statement[]) {
  const people = statements.filter((s) => s.supplied.kind === 'person');
  const feeLine = people.filter((s) => s.text.startsWith(`${fee.label}:`));
  assert.equal(feeLine.length, 1);
  assert.deepEqual(by(feeLine[0]!), [CHERYL]);
  assert.ok(people.some((s) => s.text.startsWith(`${transcript.label}:`) && JSON.stringify(by(s)) === JSON.stringify([PAT])));
  for (const s of people) assert.equal(s.state, 'confirmed', s.text);
}

test('as applied, the record binds each attributed line to the source and the replies, and the walk reads it', () => {
  applied([cheryl, pat], (ws) => {
    const text = readFileSync(source(ws), 'utf8');
    const rec = readFileSync(record(ws), 'utf8');
    assert.ok(rec.includes(sha(text)), 'the record carries the hash of the exact source');
    assert.ok(rec.includes(sha(readFileSync(join(ws, 'intake', def.id, 'submissions.json'), 'utf8'))), 'and of the kept replies');
    const lines = (JSON.parse(rec) as { lines: Record<string, { sha256: string }> }).lines;
    assert.ok(Object.keys(lines).length >= 2);
    for (const [n, l] of Object.entries(lines)) assert.match(l.sha256, /^[0-9a-f]{64}$/, `line ${n}: ${text.split('\n')[Number(n) - 1]}`);
    asApplied(fromIntake(ws));
  });
});

test('a deleted, emptied or unreadable record leaves no line of the source anyone’s word', () => {
  const breaks: ((ws: string) => void)[] = [
    (ws) => rmSync(record(ws)),
    (ws) => writeFileSync(record(ws), ''),
    (ws) => writeFileSync(record(ws), '{}'),
    (ws) => writeFileSync(record(ws), 'null'),
    (ws) => writeFileSync(record(ws), '{"intake-cpl.md":{}}'),
    (ws) => writeFileSync(record(ws), JSON.stringify({ ...JSON.parse(readFileSync(record(ws), 'utf8')), lines: {} })),
    (ws) => rmSync(join(ws, 'intake', def.id), { recursive: true }),
    (ws) => rmSync(join(ws, 'intake', def.id, 'submissions.json')),
  ];
  for (const [i, broken] of breaks.entries())
    applied([cheryl, pat], (ws) => {
      broken(ws);
      noOnesWord(fromIntake(ws), /record|replies|changed/);
      assert.ok(i >= 0);
    });
});

test('an edited name in the record, a second record elsewhere, an inserted line or a changed hash is refused, never re-attributed', () => {
  const swap = (o: unknown): unknown =>
    Array.isArray(o) ? o.map(swap) : o && typeof o === 'object' ? Object.fromEntries(Object.entries(o).map(([k, v]) => [k, (o as { email?: string }).email === PAT.email && k === 'email' ? CHERYL.email : (o as { name?: string }).name === 'Pat' && k === 'name' ? 'Cheryl' : swap(v)])) : o;
  applied([cheryl, pat], (ws) => {
    writeFileSync(record(ws), JSON.stringify(swap(JSON.parse(readFileSync(record(ws), 'utf8')))));
    noOnesWord(fromIntake(ws), /changed/);
  });
  applied([cheryl, pat], (ws) => {
    // A second record that would put Cheryl's name on Pat's line: only intake/<form>/ is read for intake-<form>.md.
    mkdirSync(join(ws, 'intake', 'aaa'), { recursive: true });
    writeFileSync(join(ws, 'intake', 'aaa', 'provenance.json'), JSON.stringify(swap(JSON.parse(readFileSync(record(ws), 'utf8')))));
    writeFileSync(join(ws, 'intake', 'aaa', 'submissions.json'), readFileSync(join(ws, 'intake', def.id, 'submissions.json')));
    asApplied(fromIntake(ws));
    rmSync(record(ws));
    noOnesWord(fromIntake(ws), /record/);
  });
  applied([cheryl, pat], (ws) => {
    const lines = readFileSync(source(ws), 'utf8').split('\n');
    const at = lines.findIndex((l) => l.startsWith(`- ${fee.label}`));
    writeFileSync(source(ws), [...lines.slice(0, at), `- ${transcript.label}: forged (corrected). (from Cheryl <cheryl@example.edu>, unverified)`, ...lines.slice(at)].join('\n'));
    const st = fromIntake(ws);
    noOnesWord(st, /changed/);
    assert.ok(!st.some((s) => s.text.includes('forged') && s.state === 'confirmed'));
  });
  applied([cheryl, pat], (ws) => {
    writeFileSync(source(ws), `${readFileSync(source(ws), 'utf8')}- ${transcript.label}: forged at the end (from Pat <pat@example.edu>, unverified)\n`);
    noOnesWord(fromIntake(ws), /changed/);
  });
  applied([cheryl, pat], (ws) => {
    writeFileSync(source(ws), readFileSync(source(ws), 'utf8').replace('Pat’s answer', 'Pat’s other answer'));
    noOnesWord(fromIntake(ws), /changed/);
  });
  applied([cheryl, pat], (ws) => {
    const rec = JSON.parse(readFileSync(record(ws), 'utf8')) as { sha256: string };
    writeFileSync(record(ws), JSON.stringify({ ...rec, sha256: sha('x') }));
    noOnesWord(fromIntake(ws), /changed/);
  });
});

test('what the intake wrote, renamed so it has no record, is still no one’s word', () => {
  applied([cheryl, pat], (ws) => {
    renameSync(source(ws), join(ws, 'sources', 'notes.md'));
    noOnesWord(fromIntake(ws, 'notes.md'), /intake wrote/);
  });
});

test('a line of a recorded source with no entry in the record is an assumption; the others keep their names', () => {
  applied([cheryl, pat], (ws) => {
    const files = readdirSync(join(ws, 'sources')).map((f) => ({ path: f, text: readFileSync(join(ws, 'sources', f), 'utf8') }));
    const text = files.find((f) => f.path === SOURCE)!.text;
    const input = {
      files,
      readings: existsSync(join(ws, 'readings')) ? readdirSync(join(ws, 'readings')).map((f) => JSON.parse(readFileSync(join(ws, 'readings', f), 'utf8'))) : [],
      answers: JSON.parse(readFileSync(join(ws, 'answers.json'), 'utf8')),
    };
    const every = Object.fromEntries(text.split('\n').map((_, i) => [String(i + 1), [PAT]]));
    const all = nextNextNext({ ...input, provenance: { [SOURCE]: every } } as never).prepared.statements.filter((s) => s.supplied.kind === 'person' && s.supplied.origin?.path === SOURCE);
    assert.ok(all.length >= 2);
    for (const s of all) assert.deepEqual(by(s), [PAT]);
    const gone = all[0]!.supplied.kind === 'person' ? all[0]!.supplied.origin!.line : 0;
    const { [String(gone)]: _, ...rest } = every;
    const st = nextNextNext({ ...input, provenance: { [SOURCE]: rest } } as never).prepared.statements.filter((s) => JSON.stringify(s.supplied).includes(SOURCE));
    const missing = st.filter((s) => s.supplied.kind === 'derived' && s.supplied.rule.includes(`(${SOURCE}, line ${gone})`));
    assert.ok(missing.length >= 1, JSON.stringify(st.map((s) => s.supplied)));
    for (const s of missing) {
      assert.equal(s.state, 'assumed');
      assert.match(s.supplied.kind === 'derived' ? s.supplied.rule : '', /no one is recorded as supplying it/);
    }
    assert.ok(st.filter((s) => s.supplied.kind === 'person').every((s) => JSON.stringify(by(s)) === JSON.stringify([PAT])));
    assert.ok(st.some((s) => s.supplied.kind === 'person'));
  });
});

test('a name that mixes scripts leaves its lines open for a person to confirm, named with why; a name in one script does not', () => {
  const mixed = { name: 'Сheryl', email: 'cheryl@example.edu' };
  applied([{ ...cheryl, from: mixed }, pat], (ws) => {
    const st = fromIntake(ws);
    const feeLine = st.filter((s) => s.text.startsWith(`${fee.label}:`));
    assert.equal(feeLine.length, 1);
    assert.equal(feeLine[0]!.state, 'open');
    assert.equal(by(feeLine[0]!)?.[0]?.name, 'Сheryl');
    assert.match(by(feeLine[0]!)?.[0]?.check ?? '', /mixes scripts \(Cyrillic, Latin\).*a person must confirm/);
    assert.match(readFileSync(source(ws), 'utf8'), /\(from Сheryl <cheryl@example\.edu>, unverified; the name mixes scripts/);
    asAppliedExceptFee(st);
  });
  for (const one of ['Наталья', 'Αλέξανδρος', '山田太郎'])
    applied([{ ...cheryl, from: { name: one, email: 'n@example.edu' } }, pat], (ws) => {
      const feeLine = fromIntake(ws).filter((s) => s.text.startsWith(`${fee.label}:`));
      assert.equal(feeLine[0]!.state, 'confirmed', one);
      assert.deepEqual(by(feeLine[0]!), [{ name: one, email: 'n@example.edu' }], one);
    });
});

function asAppliedExceptFee(st: readonly Statement[]) {
  assert.ok(st.some((s) => s.text.startsWith(`${transcript.label}:`) && s.state === 'confirmed' && JSON.stringify(by(s)) === JSON.stringify([PAT])));
}

test('text is stored in NFC; the bytes as typed stay in the kept replies', () => {
  applied([{ ...pat, from: { name: 'Nguye\u0302\u0303n', email: PAT.email }, replies: { transcript: { state: 'given', value: 'Vie\u0302\u0323t Nam' } } }], (ws) => {
    const md = readFileSync(source(ws), 'utf8');
    assert.ok(md.includes('Việt Nam') && md.includes('Nguyễn'), md);
    assert.equal(md, md.normalize('NFC'));
    const kept = readFileSync(join(ws, 'intake', def.id, 'submissions.json'), 'utf8');
    assert.ok(kept.includes('Vie\u0302\u0323t Nam') && kept.includes('Nguye\u0302\u0303n'));
    const st = fromIntake(ws).find((s) => s.text.startsWith(`${transcript.label}:`));
    assert.equal(st?.state, 'confirmed');
  });
});
