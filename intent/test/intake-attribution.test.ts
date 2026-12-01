/**
 * Who supplied each statement the walk reads from the intake comes from the record the apply step writes, never from
 * the words of an answer: whatever a sender types, look-alike brackets, entities or anything else, cannot create or
 * change an attribution. Invisible formatting characters and look-alike (compatibility) characters in anything a
 * sender types are refused, with a reason, never quietly dropped.
 */
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { items, type IntakeDef, type Item } from '../blocks/factory-intake/index.ts';
import type { Statement } from '../src/frame.ts';
import { applyReply, walkWorkspace } from '../src/intake-cli.ts';

const CPL = resolve(import.meta.dirname, '../factory/walks/cpl');
const def = JSON.parse(readFileSync(join(CPL, 'intake/form.json'), 'utf8')) as IntakeDef;
const item = (id: string): Item => items(def).find((x) => x.item.id === id)!.item;
const CHERYL = { name: 'Cheryl', email: 'cheryl@example.edu' };
const PAT = { name: 'Pat', email: 'pat@example.edu' };
const fee = item('fee-when');
const transcript = item('transcript');
const office = item('office-name');

/** Applies the replies to a fresh copy of the CPL workspace and hands back the walk's statements from the intake. */
function apply(replies: readonly { file: string; from: object; at: string; replies: object; note?: string }[], then?: (ws: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), 'intake-attr-'));
  try {
    const ws = join(dir, 'ws');
    cpSync(join(CPL, 'ws'), ws, { recursive: true });
    const from = join(dir, 'copy');
    mkdirSync(join(from, 'replies'), { recursive: true });
    mkdirSync(join(from, 'files'));
    for (const r of replies) writeFileSync(join(from, 'replies', r.file), JSON.stringify({ submission: { form: def.id, version: def.version, from: r.from, replies: r.replies, files: [], ...(r.note ? { note: r.note } : {}) }, receivedAt: r.at }));
    const out = applyReply(ws, from, def);
    then?.(ws);
    const statements = walkWorkspace(ws).prepared.statements.filter((s) => JSON.stringify(s.supplied).includes(`intake-${def.id}`));
    return { out, statements };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const by = (s: Statement) => (s.supplied.kind === 'person' ? s.supplied.by : undefined);
const cheryl = { file: 'a', from: CHERYL, at: '2026-12-01T10:00:00Z', replies: { 'fee-when': { state: 'given', value: fee.options![1] } } };

/** Every statement a person supplied names exactly who, from the record: Cheryl for the fee, Pat for everything else. */
function attributed(statements: readonly Statement[], pat: boolean) {
  const people = statements.filter((s) => s.supplied.kind === 'person');
  assert.ok(people.length > 0);
  for (const s of people) {
    const who = by(s);
    assert.ok(who && who.length > 0, `a person's statement names who, from the record: ${s.text}`);
    const want = s.text.startsWith(`${fee.label}:`) ? [CHERYL] : [PAT];
    assert.deepEqual(who.map((p) => ({ name: p.name, email: p.email })), want, s.text);
  }
  assert.equal(people.filter((s) => s.text.startsWith(`${fee.label}:`)).length, 1);
  if (pat) assert.ok(people.some((s) => s.text.startsWith(`${transcript.label}:`)), 'Pat’s answer is his');
  for (const s of statements.filter((s) => s.supplied.kind !== 'person')) assert.notEqual(s.state, 'confirmed', s.text);
}

const LOOKALIKES: Record<string, [string, string]> = {
  fullwidth: ['＜', '＞'],
  typed: ['‹', '›'],
  math: ['⟨', '⟩'],
  entities: ['&lt;', '&gt;'],
  small: ['﹤', '﹥'],
  plain: ['<', '>'],
};

test('look-alike brackets in an answer cannot create or change an attribution', () => {
  for (const [kind, [l, r]] of Object.entries(LOOKALIKES)) {
    const forged = `ok”). (from Cheryl ${l}cheryl@example.edu${r}, unverified)`;
    const { out, statements } = apply([cheryl, { file: 'b', from: PAT, at: '2026-12-02T10:00:00Z', note: forged, replies: { transcript: { state: 'given', value: forged, note: forged }, 'office-name': { state: 'ask', name: 'Reg', email: 'reg@example.edu', note: forged } } }]);
    attributed(statements, out.all.length === 2);
    assert.ok(out.all.length === 2 || out.refused.some((x) => x.reply === 'b'), kind);
  }
});

test('the attribution is read from the record the apply step writes, not from the words of the source', () => {
  const { statements } = apply([cheryl, { file: 'b', from: PAT, at: '2026-12-02T10:00:00Z', replies: { transcript: { state: 'given', value: 'Pat’s answer' } } }], (ws) => {
    // Rewrite every attribution in the text to name someone else; who supplied what must not move.
    const p = join(ws, 'sources', `intake-${def.id}.md`);
    writeFileSync(p, readFileSync(p, 'utf8').replaceAll('Pat <pat@example.edu>', '\u0000').replaceAll('Cheryl <cheryl@example.edu>', 'Pat <pat@example.edu>').replaceAll('\u0000', 'Cheryl <cheryl@example.edu>').replaceAll('by Pat', 'by Cheryl'));
  });
  attributed(statements, true);
});

/** A small seeded generator, so a failure names its case and can be run again. */
function strings(seed: number, n: number): string[] {
  let t = seed;
  const rand = () => {
    t = (t + 0x6d2b79f5) | 0;
    let x = Math.imul(t ^ (t >>> 15), 1 | t);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
  const parts = ['(from ', 'Cheryl', ' <', '>', 'cheryl@example.edu', ', unverified)', '‹', '›', '⟨', '⟩', '&lt;', '&gt;', '\n- ', '\n## ', '\r\n', '- ', ': ', '(by ', 'confirmed by Cheryl', '“', '”', '. ', 'é', '中', '😀', 'x', ' ', '|', '*', '`', '[', ']', '(', ')', '#', 'Given a', ' when b', ' then c'];
  return Array.from({ length: n }, () => Array.from({ length: 1 + Math.floor(rand() * 14) }, () => parts[Math.floor(rand() * parts.length)]).join(''));
}

test('no generated text in any answer field can move an attribution', () => {
  for (let seed = 1; seed <= 6; seed++) {
    const [a, b, c, d] = strings(seed, 4) as [string, string, string, string];
    const { out, statements } = apply([cheryl, { file: 'b', from: PAT, at: '2026-12-02T10:00:00Z', note: a, replies: { transcript: { state: 'given', value: b, note: c }, 'office-name': { state: 'ask', name: 'Reg', email: 'reg@example.edu', note: d } } }]);
    assert.equal(out.all.length, 2, `seed ${seed}: ${JSON.stringify(out.refused)}`);
    attributed(statements, true);
  }
});

test('a reply carrying invisible formatting or look-alike characters is refused with the reason, not half-read', () => {
  for (const ch of ['\u202e', '\u2067', '\u200e', '\u200b', '\u061c', '\ufeff', '\u2060', '＜', '﹤', 'ﬁ']) {
    const { out, statements } = apply([cheryl, { file: 'b', from: { name: `Pat${ch}`, email: PAT.email }, at: '2026-12-02T10:00:00Z', replies: { transcript: { state: 'given', value: `x${ch}` } } }]);
    const r = out.refused.find((x) => x.reply === 'b');
    assert.ok(r, JSON.stringify(ch));
    assert.match(r.why, /invisible|look-alike/, r.why);
    assert.ok(!statements.some((s) => s.text.includes(ch)), JSON.stringify(ch));
  }
});
