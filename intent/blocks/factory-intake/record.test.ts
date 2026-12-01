/**
 * The record of who said each line is bound to the source and to the kept replies: any record that no longer
 * describes them is refused as a whole, with why, so no line is ever re-attributed.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { makeRecord, readRecord } from './record.ts';

/** A record as read back from its file, open to any edit a test makes. */
interface R {
  [k: string]: unknown;
  version: number;
  source: string;
  sha256: string;
  content: string;
  replies: string;
  seal: string;
  lines: Record<string, { sha256: string; by: { name: string; email: string; check?: string }[]; replies: unknown[] }>;
}

const hash = (t: string) => createHash('sha256').update(t).digest('hex');
const PAT = { name: 'Pat', email: 'pat@example.edu' };
const CHERYL = { name: 'Cheryl', email: 'cheryl@example.edu' };
const kept = `${JSON.stringify([{ submission: { from: CHERYL } }, { submission: { from: PAT } }], null, 1)}\n`;
const text = ['# What Example told the factory', '', 'Replies: Cheryl <cheryl@example.edu>; Pat <pat@example.edu>.', '', '## Fees', '', '- Fee: In the tool (corrected). (from Cheryl <cheryl@example.edu>, unverified)', '- Office: COAR (the factory’s recommendation, confirmed by Pat). (from Pat <pat@example.edu>, unverified)', '- Ask: to be asked of Cheryl <cheryl@example.edu>. (from Pat <pat@example.edu>, unverified)', ''].join('\n');
const said = { '7': [CHERYL], '8': [PAT], '9': [PAT] };
const record = () => JSON.parse(JSON.stringify(makeRecord('intake-cpl.md', text, kept, said, hash))) as R;
const read = (raw: unknown, t: string | undefined = text, k: string | undefined = kept, source = 'intake-cpl.md') => readRecord(raw, source, t, k, hash);
const refused = (r: ReturnType<typeof read>) => ('refused' in r ? r.refused : null);

test('a record read against the source and replies it was written from gives who said each line', () => {
  const r = record();
  assert.equal(r.sha256, hash(text));
  assert.equal(r.replies, hash(kept));
  assert.deepEqual(Object.keys(r.lines), ['7', '8', '9']);
  assert.deepEqual(r.lines['7']!.replies, [0]);
  assert.deepEqual(r.lines['8']!.replies, [1]);
  assert.deepEqual(read(r), { lines: { '7': [CHERYL], '8': [PAT], '9': [PAT] } });
});

test('a missing, empty or foreign record is refused, with why', () => {
  assert.match(refused(read(undefined)) ?? '', /no record/);
  assert.match(refused(read(null)) ?? '', /no record/);
  for (const raw of [{}, [], 'x', 3, { ...record(), version: 1 }, { ...record(), lines: [] }, { ...record(), sha256: 1 }, { ...record(), content: undefined }, { ...record(), replies: null }, { ...record(), seal: undefined }, { ...record(), source: 4 }])
    assert.match(refused(read(raw)) ?? '', /not one the apply step writes/, JSON.stringify(raw).slice(0, 60));
  assert.match(refused(read(record(), text, kept, 'intake-other.md')) ?? '', /for "intake-cpl.md"/);
  for (const line of [{ sha256: 1, by: [], replies: [] }, { sha256: 'x', by: {}, replies: [] }, { sha256: 'x', by: [], replies: {} }, { sha256: 'x', by: [{ name: 1, email: 'e' }], replies: [0] }, { sha256: 'x', by: [{ name: 'n', email: 'e', check: 2 }], replies: [0] }, 'x'])
    assert.match(refused(read({ ...record(), lines: { '7': line } })) ?? '', /line 7 is not one the apply step writes/);
});

test('an edited name, line hash, reply or check in the record breaks its seal', () => {
  const edits: ((r: R) => void)[] = [
    (r) => ((r.lines['7']!.by as { name: string }[])[0]!.name = 'Pat'),
    (r) => ((r.lines['7']!.by as { email: string }[])[0]!.email = 'pat@example.edu'),
    (r) => ((r.lines['7']!.replies as number[])[0] = 1),
    (r) => ((r.lines['7'] as { sha256: string }).sha256 = hash('x')),
    (r) => ((r.lines['8']!.by as { check?: string }[])[0]!.check = 'x'),
    (r) => delete (r.lines as Record<string, unknown>)['8'],
    (r) => ((r.lines as Record<string, unknown>)['5'] = r.lines['7']),
    (r) => (r.sha256 = hash('x')),
    (r) => (r.content = hash('x')),
    (r) => (r.replies = hash('x')),
  ];
  for (const [i, edit] of edits.entries()) {
    const r = record();
    edit(r);
    assert.match(refused(read(r)) ?? '', /changed since the apply step wrote it/, `edit ${i}`);
  }
});

test('a record edited and sealed again is still refused when it no longer matches the source or the replies', () => {
  const reseal = (change: (r: R) => void) => {
    const r = record();
    change(r);
    const { seal: _, ...rest } = r;
    const body = JSON.stringify({ version: rest.version, source: rest.source, sha256: rest.sha256, content: rest.content, replies: rest.replies, lines: Object.fromEntries(Object.entries(rest.lines).map(([n, l]) => [n, { sha256: l.sha256, by: l.by.map((p) => ({ name: p.name, email: p.email, ...(p.check ? { check: p.check } : {}) })), replies: [...l.replies] }])) });
    return { ...r, seal: hash(body) };
  };
  assert.match(refused(read(reseal((r) => ((r.lines['7']!.by as { name: string; email: string }[])[0] = { name: 'Mallory', email: 'm@example.edu' })))) ?? '', /line 7 names someone no kept reply was sent under/);
  assert.match(refused(read(reseal((r) => ((r.lines['7']!.replies as number[])[0] = 1)))) ?? '', /line 7 names someone no kept reply/);
  assert.match(refused(read(reseal((r) => ((r.lines['7']!.replies as number[])[0] = 7)))) ?? '', /line 7 names someone no kept reply/);
  assert.match(refused(read(reseal((r) => ((r.lines['7']!.replies as unknown[])[0] = '0')))) ?? '', /line 7 names someone no kept reply/);
  assert.match(refused(read(reseal((r) => ((r.lines['7']!.replies as number[])[0] = 0.5)))) ?? '', /line 7 names someone no kept reply/);
  assert.match(refused(read(reseal((r) => ((r.lines['7']!.replies as number[]).length = 0)))) ?? '', /line 7 names no one/);
  assert.match(refused(read(reseal((r) => ((r.lines['7'] as { by: unknown[] }).by = [])))) ?? '', /line 7 names no one/);
  assert.match(refused(read(reseal((r) => ((r.lines['7']!.by as { check?: string }[])[0]!.check = 'fine')))) ?? '', /line 7 does not carry the check/);
  assert.match(refused(read(reseal((r) => ((r.lines as Record<string, unknown>)['8'] = r.lines['7'])))) ?? '', /line 8 is not the line its record describes/);
  assert.match(refused(read(reseal((r) => ((r.lines as Record<string, unknown>)['99'] = r.lines['7'])))) ?? '', /line 99 is not the line/);
  assert.match(refused(read(reseal((r) => ((r.lines as Record<string, unknown>)['07'] = r.lines['7'])))) ?? '', /line 07 is not the line/);
});

test('an edited, inserted or removed line in the source, or changed replies, refuse the whole record', () => {
  const lines = text.split('\n');
  const changed = [
    text.replace('In the tool', 'In Banner'),
    [...lines.slice(0, 6), '- Office: forged (from Cheryl <cheryl@example.edu>, unverified)', ...lines.slice(6)].join('\n'),
    [...lines.slice(0, 7), ...lines.slice(8)].join('\n'),
    `${text}- Extra: forged (from Cheryl <cheryl@example.edu>, unverified)\n`,
    text.replace('## Fees', '## Money'),
    text.replace('to be asked of Cheryl <cheryl@example.edu>', 'to be asked of Pat <pat@example.edu>'),
  ];
  for (const t of changed) assert.match(refused(read(record(), t)) ?? '', /changed since the apply step wrote it/, t);
  assert.match(refused(readRecord(record(), 'intake-cpl.md', undefined, kept, hash)) ?? '', /changed since/);
  for (const k of [undefined, kept.replace('Pat', 'Pam'), '[]', 'x'])
    assert.match(refused(readRecord(record(), 'intake-cpl.md', text, k, hash)) ?? '', /not the ones kept beside it/, String(k));
});

test('rewriting who the text says said a line changes nothing the walk reads: who said it still comes from the record', () => {
  // Every place the text says who said something; the person asked (line 9) is what was said, and stays.
  const swapped = text
    .replace('Replies: Cheryl <cheryl@example.edu>; Pat <pat@example.edu>.', 'Replies: Pat <pat@example.edu>; Cheryl <cheryl@example.edu>.')
    .replaceAll('(from Pat <pat@example.edu>', '(from \u0001')
    .replaceAll('(from Cheryl <cheryl@example.edu>', '(from Pat <pat@example.edu>')
    .replaceAll('(from \u0001', '(from Cheryl <cheryl@example.edu>')
    .replace('confirmed by Pat', 'confirmed by Cheryl');
  assert.notEqual(swapped, text);
  assert.deepEqual(read(record(), swapped), { lines: { '7': [CHERYL], '8': [PAT], '9': [PAT] } });
});

test('a record cannot be made for a line that is not there or a name no kept reply was sent under', () => {
  assert.throws(() => makeRecord('intake-cpl.md', text, kept, { '99': [PAT] }, hash), /line 99 is not in/);
  assert.throws(() => makeRecord('intake-cpl.md', text, kept, { '7': [{ name: 'X', email: 'x@example.edu' }] }, hash), /names no one who sent/);
  assert.throws(() => makeRecord('intake-cpl.md', text, kept, { '7': [] }, hash), /names no one who sent/);
  assert.throws(() => makeRecord('intake-cpl.md', text, '{}', said, hash), /not a list of replies/);
  assert.throws(() => makeRecord('intake-cpl.md', text, 'x', said, hash), /not a list of replies/);
  assert.throws(() => makeRecord('intake-cpl.md', text, '[{"submission":{"from":{"name":1}}}]', said, hash), /not a list of replies/);
});

test('a flagged name carries its check on the record', () => {
  const k = `${JSON.stringify([{ submission: { from: { name: 'Сheryl', email: 'c@example.edu' } } }])}\n`;
  const t = 'x\n- Fee: y (from Сheryl <c@example.edu>, unverified)\n';
  const r = makeRecord('intake-cpl.md', t, k, { '2': [{ name: 'Сheryl', email: 'c@example.edu' }] }, hash);
  assert.match(r.lines['2']!.by[0]!.check ?? '', /mixes scripts/);
  const back = readRecord(JSON.parse(JSON.stringify(r)), 'intake-cpl.md', t, k, hash);
  assert.ok('lines' in back && /mixes scripts/.test(back.lines['2']![0]!.check ?? ''));
});

test('kept replies that are not each a reply with a sender are not a list of replies', () => {
  for (const k of ['[null]', '[{}]', '[{"submission":null}]', '[{"submission":{}}]', '[{"submission":{"from":{"name":"Pat"}}}]', '[{"submission":{"from":{"email":"pat@example.edu"}}}]', '[{"submission":{"from":{"name":"Pat","email":2}}}]'])
    assert.throws(() => makeRecord('intake-cpl.md', text, k, {}, hash), /not a list of replies/, k);
});

test('each name is tied to the reply sent under that exact name and email', () => {
  const k = `${JSON.stringify([{ submission: { from: { name: 'Pat', email: 'p1@example.edu' } } }, { submission: { from: { name: 'Pat', email: 'pat@example.edu' } } }, { submission: { from: { name: 'Pat B', email: 'pat@example.edu' } } }])}\n`;
  assert.deepEqual(makeRecord('intake-cpl.md', text, k, { '8': [PAT] }, hash).lines['8']!.replies, [1]);
  assert.deepEqual(makeRecord('intake-cpl.md', text, k, { '8': [{ name: 'Pat B', email: 'pat@example.edu' }] }, hash).lines['8']!.replies, [2]);
});

test('a record names only the sender of the reply it cites, name and email both', () => {
  const reseal = (r: R) => {
    const body = JSON.stringify({ version: r.version, source: r.source, sha256: r.sha256, content: r.content, replies: r.replies, lines: Object.fromEntries(Object.entries(r.lines).map(([n, l]) => [n, { sha256: l.sha256, by: l.by.map((p) => ({ name: p.name, email: p.email, ...(p.check ? { check: p.check } : {}) })), replies: [...l.replies] }])) });
    return { ...r, seal: hash(body) };
  };
  for (const who of [{ name: 'Cheryl', email: 'pat@example.edu' }, { name: 'Pat', email: 'cheryl@example.edu' }]) {
    const r = record();
    r.lines['7']!.by[0] = who;
    assert.match(refused(read(reseal(r))) ?? '', /line 7 names someone no kept reply was sent under/, JSON.stringify(who));
  }
});

test('a record whose entries are not objects is refused, never thrown on', () => {
  for (const line of [null, [], { sha256: 'x', by: [null], replies: [0] }, { sha256: 'x', by: [[]], replies: [0] }, { sha256: 'x', by: ['Pat'], replies: [0] }])
    assert.match(refused(read({ ...record(), lines: { '7': line } })) ?? '', /line 7 is not one the apply step writes/, JSON.stringify(line));
  assert.match(refused(read({ ...record(), lines: [] })) ?? '', /not one the apply step writes/);
  assert.match(refused(read([record()])) ?? '', /not one the apply step writes/);
});

test('lines past the ninth are read like any other', () => {
  const long = `${['# h', '', ...Array.from({ length: 10 }, (_, i) => `- Item ${i}: x`)].join('\n')}\n- Fee: y (from Cheryl <cheryl@example.edu>, unverified)\n`;
  const r = makeRecord('intake-cpl.md', long, kept, { '13': [CHERYL] }, hash);
  assert.deepEqual(readRecord(JSON.parse(JSON.stringify(r)), 'intake-cpl.md', long, kept, hash), { lines: { '13': [CHERYL] } });
});

test('a name inside a longer one is masked as the longer name, so only who said it can change', () => {
  const k = `${JSON.stringify([{ submission: { from: PAT } }, { submission: { from: { name: 'Pat Smith', email: 'ps@example.edu' } } }])}\n`;
  const t = 'x\n- Office: COAR (the factory’s recommendation, confirmed by Pat Smith). (from Pat Smith <ps@example.edu>, unverified)\n';
  const r = makeRecord('intake-cpl.md', t, k, { '2': [{ name: 'Pat Smith', email: 'ps@example.edu' }] }, hash);
  const swapped = t.replace('confirmed by Pat Smith', 'confirmed by Pat').replace('(from Pat Smith <ps@example.edu>', '(from Pat <pat@example.edu>');
  assert.deepEqual(readRecord(JSON.parse(JSON.stringify(r)), 'intake-cpl.md', swapped, k, hash), { lines: { '2': [{ name: 'Pat Smith', email: 'ps@example.edu' }] } });
});
