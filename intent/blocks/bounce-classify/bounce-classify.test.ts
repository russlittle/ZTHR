import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Notify } from '../notify/index.ts';
import { NotAReport, SoftBounceTracker, classifyMessage, classifyRecipient, feedSuppression, isAutoReply, params, parseFeedbackReport, parseMime, parseStatus, statusFromReply } from './index.ts';

const dsn = (fields: string, extra = '') => [
  'From: MAILER-DAEMON@mx.example.org',
  'To: sender@example.com',
  'Subject: Undelivered Mail Returned to Sender',
  'Content-Type: multipart/report; report-type=delivery-status; boundary="BND"',
  '',
  '--BND',
  'Content-Type: text/plain',
  '',
  'This is the mail system. Delivery failed.',
  '--BND',
  'Content-Type: message/delivery-status',
  '',
  'Reporting-MTA: dns; mx.example.org',
  'Arrival-Date: Mon, 3 Mar 2025 10:00:00 +0000',
  '',
  fields,
  extra,
  '--BND',
  'Content-Type: text/rfc822-headers',
  '',
  'From: sender@example.com',
  'To: ana@example.net',
  '--BND--',
  '',
].join('\r\n');

test('RFC 3463 status codes parse into class, subject and detail', () => {
  const s = parseStatus('5.1.1');
  assert.deepEqual([s.cls, s.subject, s.detail, s.text], [5, 1, 1, 'the mailbox does not exist']);
  assert.equal(parseStatus('4.2.2').text, 'the mailbox is full');
  assert.match(parseStatus('5.4.9').text, /network and routing/);
  assert.equal(parseStatus('2.0.0').cls, 2);
});

test('malformed or out-of-range status codes are refused', () => {
  for (const bad of ['3.1.1', '5.1', '5.1.1.1', 'five', '', '5.1.1; DROP', '5.1.1234', '6.0.0']) assert.throws(() => parseStatus(bad), NotAReport, bad);
});

test('plain SMTP replies map to an enhanced code only where RFC 5321 defines it', () => {
  assert.equal(statusFromReply(550), '5.1.1');
  assert.equal(statusFromReply(452), '4.2.2');
  assert.equal(statusFromReply(999), undefined);
});

test('a hard bounce from an RFC 3464 report is read per recipient', () => {
  const c = classifyMessage(dsn(['Final-Recipient: rfc822; Ana@Example.NET', 'Original-Recipient: rfc822;ana@example.net', 'Action: failed', 'Status: 5.1.1', 'Remote-MTA: dns; mx.example.net', 'Diagnostic-Code: smtp; 550 5.1.1 <ana@example.net>: Recipient address rejected: User unknown'].join('\r\n')));
  assert.equal(c.kind, 'bounce');
  if (c.kind !== 'bounce') return;
  assert.equal(c.reportingMta, 'mx.example.org');
  assert.equal(c.recipients.length, 1);
  const r = c.recipients[0]!;
  assert.equal(r.address, 'ana@example.net');
  assert.equal(r.class, 'hard');
  assert.equal(r.status?.text, 'the mailbox does not exist');
  assert.match(r.diagnostic!, /^550 5\.1\.1 <ana@example\.net>/);
});

test('one report with several recipients is classed one by one', () => {
  const f = ['Final-Recipient: rfc822; a@example.net', 'Action: failed', 'Status: 5.1.1', '', 'Final-Recipient: rfc822; b@example.net', 'Action: failed', 'Status: 4.2.2', '', 'Final-Recipient: rfc822; c@example.net', 'Action: delivered', 'Status: 2.0.0'].join('\r\n');
  const c = classifyMessage(dsn(f));
  assert.equal(c.kind, 'bounce');
  if (c.kind !== 'bounce') return;
  assert.deepEqual(c.recipients.map((r) => [r.address, r.class]), [['a@example.net', 'hard'], ['b@example.net', 'soft'], ['c@example.net', 'delivered']]);
});

test('a full mailbox, a too-big message and a policy block are soft even when permanent', () => {
  assert.equal(classifyRecipient('failed', parseStatus('5.2.2'), undefined).class, 'soft');
  assert.equal(classifyRecipient('failed', parseStatus('5.3.4'), undefined).class, 'soft');
  assert.equal(classifyRecipient('failed', parseStatus('5.7.1'), 'blocked by policy').class, 'soft');
  assert.equal(classifyRecipient('failed', undefined, '552 Mailbox is full').class, 'soft');
  assert.equal(classifyRecipient('delayed', undefined, undefined).class, 'soft');
  assert.equal(classifyRecipient('failed', parseStatus('4.4.1'), undefined).class, 'soft');
});

test('without a status, the diagnostic text and the plain reply code decide', () => {
  const c = classifyMessage(dsn(['Final-Recipient: rfc822; a@example.net', 'Action: failed', 'Diagnostic-Code: smtp; 550 No such user here'].join('\r\n')));
  assert.equal(c.kind, 'bounce');
  if (c.kind !== 'bounce') return;
  assert.equal(c.recipients[0]!.class, 'hard');
  assert.equal(c.recipients[0]!.status?.cls, 5);
  assert.equal(classifyRecipient('failed', undefined, 'we do not know why').class, 'hard');
  assert.equal(classifyRecipient('', undefined, undefined).class, 'unknown');
});

test('a message with a bad address in Final-Recipient is not trusted to name anyone', () => {
  const f = ['Final-Recipient: rfc822; <x@y.z>, victim@example.org', 'Action: failed', 'Status: 5.1.1', '', 'Final-Recipient: rfc822; ok@example.net', 'Action: failed', 'Status: 5.1.1'].join('\r\n');
  const c = classifyMessage(dsn(f));
  assert.equal(c.kind, 'bounce');
  if (c.kind !== 'bounce') return;
  assert.deepEqual(c.recipients.map((r) => r.address), ['ok@example.net']);
});

test('a delivery report that names no recipient is refused', () => {
  assert.throws(() => classifyMessage(dsn('Action: failed')), /names no recipient/);
});

const arf = (type: string, extra = '') => [
  'From: <feedback@isp.example>',
  'Subject: FW: Earn money',
  'Content-Type: multipart/report; report-type=feedback-report; boundary="FB"',
  '',
  '--FB',
  'Content-Type: text/plain',
  '',
  'This is an email abuse report.',
  '--FB',
  'Content-Type: message/feedback-report',
  '',
  'Feedback-Type: ' + type,
  'User-Agent: SomeISP/1.0',
  'Version: 1',
  'Source-IP: 192.0.2.1',
  extra,
  '',
  '--FB',
  'Content-Type: message/rfc822',
  '',
  'From: news@example.com',
  'To: <Reader@Example.Net>',
  'Subject: Earn money',
  '',
  'body',
  '--FB--',
  '',
].join('\r\n');

test('an RFC 5965 abuse report is a complaint, with the recipient taken from the original message', () => {
  const c = classifyMessage(arf('abuse'));
  assert.equal(c.kind, 'complaint');
  if (c.kind !== 'complaint') return;
  assert.equal(c.address, 'reader@example.net');
  assert.equal(c.complaint.feedbackType, 'abuse');
  assert.equal(c.complaint.sourceIp, '192.0.2.1');
  assert.equal(c.complaint.userAgent, 'SomeISP/1.0');
});

test('Original-Rcpt-To wins over the copy of the message, and opt-out (RFC 6650) counts as a complaint', () => {
  const c = classifyMessage(arf('opt-out', 'Original-Rcpt-To: <other@example.org>'));
  assert.equal(c.kind, 'complaint');
  if (c.kind !== 'complaint') return;
  assert.equal(c.address, 'other@example.org');
  assert.equal(c.complaint.feedbackType, 'opt-out');
});

test('"not-spam" feedback is not a complaint, and a report with no Feedback-Type is refused', () => {
  assert.deepEqual(classifyMessage(arf('not-spam')), { kind: 'other' });
  assert.throws(() => classifyMessage(arf('abuse').replace('Feedback-Type: abuse', 'X-Other: 1')), /no Feedback-Type/);
});

test('automatic replies are recognised by header and subject and are never bounces', () => {
  const ooo = ['From: ana@example.net', 'To: news@example.com', 'Subject: Out of Office: back Monday', 'Auto-Submitted: auto-replied', '', 'I am away.'].join('\r\n');
  const c = classifyMessage(ooo);
  assert.deepEqual(c, { kind: 'auto-reply', why: 'Auto-Submitted: auto-replied' });
  assert.equal(isAutoReply(new Map([['auto-submitted', 'no']])), false);
  assert.equal(isAutoReply(new Map([['x-autoreply', 'yes']])), true);
  assert.equal(isAutoReply(new Map([['subject', 'Automatic reply: hello']])), true);
  assert.equal(isAutoReply(new Map([['subject', 'Re: lunch']])), false);
  assert.deepEqual(classifyMessage('From: a@b.c\r\nSubject: hi\r\n\r\nhello'), { kind: 'other' });
});

test('hostile input: no boundary, too deep, too many parts, too large', () => {
  assert.throws(() => parseMime('Content-Type: multipart/report\r\n\r\nx'), /no boundary/);
  const nest = (n: number): string => (n === 0 ? 'Content-Type: text/plain\r\n\r\nx' : `Content-Type: multipart/mixed; boundary="b${n}"\r\n\r\n--b${n}\r\n${nest(n - 1)}\r\n--b${n}--\r\n`);
  assert.throws(() => parseMime(nest(10)), /nested too deeply/);
  const many = `Content-Type: multipart/mixed; boundary="b"\r\n\r\n` + Array.from({ length: 80 }, () => '--b\r\nContent-Type: text/plain\r\n\r\nx\r\n').join('') + '--b--\r\n';
  assert.throws(() => parseMime(many), /too many parts/);
  assert.throws(() => parseMime('x'.repeat(5_000_001)), /larger than 5 MB/);
  assert.equal(parseMime(nest(3)).parts.length, 1);
});

test('folded headers are unfolded and parameters read', () => {
  const p = parseMime('Subject: a\r\n b\r\n\tc\r\nContent-Type: text/plain;\r\n charset="utf-8"\r\n\r\nbody');
  assert.equal(p.headers.get('subject'), 'a b c');
  assert.equal(p.body, 'body');
});

test('feeding suppression: hard bounces and complaints reach the notify block and stop mail', async () => {
  const sent: string[] = [];
  const n = new Notify({ send: async (_c: unknown, to: string) => void sent.push(to) } as never);
  const c = classifyMessage(dsn(['Final-Recipient: rfc822; gone@example.net', 'Action: failed', 'Status: 5.1.1'].join('\r\n')));
  assert.deepEqual(feedSuppression(n, c), ['gone@example.net']);
  const r = await n.notify('p1', 'gone@example.net', { key: 't', category: 'c', subject: 's', body: 'b' }, {});
  assert.equal(r[0]!.outcome, 'suppressed');
  const comp = classifyMessage(arf('abuse'));
  assert.deepEqual(feedSuppression(n, comp), ['reader@example.net']);
  const r2 = await n.notify('p2', 'Reader@example.net', { key: 't', category: 'c', subject: 's', body: 'b' }, {});
  assert.equal(r2[0]!.outcome, 'suppressed');
});

test('soft bounces repeat into a hard one inside the window, and a delivery clears the count', () => {
  const calls: [string, string][] = [];
  const t = { now: 0 };
  const tracker = new SoftBounceTracker({ threshold: 3, windowMs: 1000, now: () => t.now });
  const target = { bounce: (a: string, k: 'hard' | 'soft' | 'complaint') => void calls.push([a, k]) };
  const soft = classifyMessage(dsn(['Final-Recipient: rfc822; full@example.net', 'Action: failed', 'Status: 4.2.2'].join('\r\n')));
  assert.deepEqual(feedSuppression(target, soft, tracker), []);
  t.now = 500;
  assert.deepEqual(feedSuppression(target, soft, tracker), []);
  t.now = 900;
  assert.deepEqual(feedSuppression(target, soft, tracker), ['full@example.net']);
  assert.deepEqual(calls.map((x) => x[1]), ['soft', 'soft', 'hard']);
  t.now = 5000;
  assert.deepEqual(feedSuppression(target, soft, tracker), [], 'old ones fell out of the window');
});

// ------------------------------------------------------------------ survivors: MIME reader

const recipients = (fields: string[], mod: (m: string) => string = (m) => m) => {
  const c = classifyMessage(mod(dsn(fields.join('\r\n'))));
  assert.equal(c.kind, 'bounce');
  return c.kind === 'bounce' ? c.recipients : [];
};

test('headers: only well-formed names are headers, a stray folded line never becomes one, the first of a repeat wins', () => {
  const p = parseMime(' orphan continuation\r\ngarbage line\r\n folded after garbage\r\njunkline\r\n folded after junk\r\nBad Name: v\r\nbad: first\r\nBad: second\r\nSubject: s\r\nSubject: t\r\n\r\nSubject: in the body\r\nX: y');
  assert.deepEqual([...p.headers.keys()].sort(), ['bad', 'subject']);
  assert.equal(p.headers.get('bad'), 'first');
  assert.equal(p.headers.get('subject'), 's');
  assert.equal(p.body, 'Subject: in the body\r\nX: y');
});

test('headers and body split on bare LF as well as CRLF, and a message with no blank line is all headers', () => {
  const lf = parseMime('Subject: a\nX-B: b\n\nbody\n');
  assert.equal(lf.headers.get('x-b'), 'b');
  assert.equal(lf.body, 'body\n');
  const mixed = parseMime('Subject: a\r\n\nbody');
  assert.equal(mixed.body, 'body');
  const mixed2 = parseMime('Subject: a\n\r\nbody');
  assert.equal(mixed2.body, 'body');
  const bare = parseMime('Subject: only');
  assert.equal(bare.headers.get('subject'), 'only');
  assert.equal(bare.body, '');
  assert.deepEqual(bare.parts, []);
});

test('structured header parameters: no type means empty, spacing around the equals sign and the semicolon is free, junk is skipped', () => {
  assert.equal(params(undefined).value, '');
  assert.deepEqual(params(undefined).params, {});
  assert.equal(params('  Text/Plain  ; a=b').value, 'text/plain');
  assert.deepEqual(params('text/plain;charset=utf-8').params, { charset: 'utf-8' });
  assert.deepEqual(params('text/plain;   charset=utf-8').params, { charset: 'utf-8' });
  assert.deepEqual(params('text/plain; charset = "utf-8"').params, { charset: 'utf-8' });
  assert.deepEqual(params('text/plain; flag; Boundary=x').params, { boundary: 'x' });
  assert.deepEqual(params('text/plain; foo bar=baz').params, {});
  assert.deepEqual(params('text/plain; a=""; b=').params, { a: '', b: '' });
});

test('MIME limits sit exactly where they are documented', () => {
  assert.doesNotThrow(() => parseMime('x'.repeat(5_000_000)));
  const nest = (n: number): string => (n === 0 ? 'Content-Type: text/plain\r\n\r\nx' : `Content-Type: multipart/mixed; boundary="b${n}"\r\n\r\n--b${n}\r\n${nest(n - 1)}\r\n--b${n}--\r\n`);
  assert.doesNotThrow(() => parseMime(nest(6)));
  assert.throws(() => parseMime(nest(7)), /nested too deeply/);
  const flat = (n: number) => `Content-Type: multipart/mixed; boundary="b"\r\n\r\n` + Array.from({ length: n }, () => '--b\r\nContent-Type: text/plain\r\n\r\nx\r\n').join('') + '--b--\r\n';
  assert.equal(parseMime(flat(49)).parts.length, 49);
  assert.throws(() => parseMime(flat(50)), /too many parts/);
});

test('multipart: the boundary is literal text, LF-only bodies split, the container has no body, a cut-off last part is kept', () => {
  const m = parseMime('Content-Type: multipart/mixed; boundary="a.b+c(1)"\n\n--a.b+c(1)\nContent-Type: text/plain\n\none\n--a.b+c(1)\nContent-Type: text/html\n\ntwo\n--a.b+c(1)--\n');
  assert.equal(m.body, '');
  assert.deepEqual(m.parts.map((x) => x.body), ['one', 'two']);
  const cut = parseMime('Content-Type: multipart/mixed; boundary="b"\r\n\r\n--b\r\nContent-Type: text/plain\r\n\r\none\r\n--b\r\nContent-Type: text/plain\r\n\r\ntwo');
  assert.deepEqual(cut.parts.map((x) => x.body), ['one', 'two']);
  const closed = parseMime('Content-Type: multipart/mixed; boundary="b"\r\n\r\n--b\r\nContent-Type: text/plain\r\n\r\none\r\n--b--\r\nepilogue');
  assert.deepEqual(closed.parts.map((x) => x.body), ['one']);
});

test('a part with no headers keeps its body, in CRLF and LF form', () => {
  for (const nl of ['\r\n', '\n']) {
    const m = parseMime(['Content-Type: multipart/mixed; boundary="b"', '', '--b', '', 'plain words', '--b', 'Content-Type: text/plain', '', 'two', '--b--', ''].join(nl));
    assert.deepEqual(m.parts.map((x) => x.body), ['plain words', 'two']);
    assert.deepEqual([...m.parts[0]!.headers.keys()], []);
  }
  assert.equal(parseMime('\r\nsubject: not a header').body, 'subject: not a header');
});

test('a delivery report cut off before its closing boundary still names its recipients', () => {
  const full = dsn(['Final-Recipient: rfc822; a@example.net', 'Action: failed', 'Status: 5.1.1'].join('\r\n'));
  const cut = full.slice(0, full.indexOf('--BND\r\nContent-Type: text/rfc822-headers')).replace(/\r\n$/, '');
  const c = classifyMessage(cut);
  assert.equal(c.kind, 'bounce');
});

// ------------------------------------------------------------------ survivors: status codes

test('every known enhanced code, subject and class has its own plain-language text', () => {
  const known: Record<string, string> = {
    '5.1.1': 'the mailbox does not exist', '5.1.2': 'the domain does not exist', '5.1.3': 'the address is badly formed', '5.1.6': 'the mailbox has moved',
    '5.2.1': 'the mailbox is disabled', '5.2.2': 'the mailbox is full', '4.2.2': 'the mailbox is full', '5.3.4': 'the message is too big for the system',
    '5.4.4': 'no route to the host', '5.5.0': 'the receiving server did not understand the command', '5.6.1': 'the content type is not supported',
    '5.7.1': 'delivery is not authorised, or blocked by policy', '5.7.26': 'the message failed sender authentication', '4.4.1': 'the remote server did not answer',
    '4.7.0': 'delivery is temporarily deferred by policy',
  };
  for (const [code, text] of Object.entries(known)) assert.equal(parseStatus(code).text, text, code);
  const subjects = ['other or undefined', 'addressing', 'mailbox', 'mail system', 'network and routing', 'mail delivery protocol', 'message content or media', 'security or policy', 'unknown subject'];
  subjects.forEach((name, i) => {
    assert.equal(parseStatus(`5.${i}.99`).text, `${name}: permanent failure`);
    assert.equal(parseStatus(`4.${i}.99`).text, `${name}: temporary failure`);
  });
  assert.equal(parseStatus('2.0.9').text, 'other or undefined: success failure');
});

test('status code syntax: anchored, up to three digits, spaces around are fine, the refusal is short', () => {
  for (const bad of ['x5.1.1', '5.1.1x', ' 5.1.1.']) assert.throws(() => parseStatus(bad), NotAReport, bad);
  assert.deepEqual([parseStatus('5.12.1').subject, parseStatus('5.1.12').detail, parseStatus(' 4.2.2 ').cls], [12, 12, 4]);
  assert.deepEqual([parseStatus('5.012.7').subject, parseStatus('5.1.007').detail], [12, 7]);
  const long = 'q'.repeat(100);
  assert.throws(() => parseStatus(long), (e: Error) => e instanceof NotAReport && e.message.includes('is not an enhanced status code') && e.message.includes('"' + 'q'.repeat(20) + '"') && !e.message.includes('q'.repeat(21)));
});

test('every plain reply code RFC 5321 knows maps to its enhanced code', () => {
  const t: Record<number, string> = { 421: '4.4.2', 450: '4.2.0', 451: '4.3.0', 452: '4.2.2', 550: '5.1.1', 551: '5.1.6', 552: '5.2.2', 553: '5.1.3', 554: '5.0.0', 250: '2.0.0' };
  for (const [k, v] of Object.entries(t)) assert.equal(statusFromReply(Number(k)), v, k);
  assert.equal(statusFromReply(511), undefined);
});

// ------------------------------------------------------------------ survivors: classification

test('delivered, relayed and expanded are all delivered; delayed is soft and says why', () => {
  for (const a of ['delivered', 'relayed', 'expanded', 'RELAYED']) assert.deepEqual(classifyRecipient(a, undefined, undefined), { class: 'delivered', reason: `reported ${a.toLowerCase()}` });
  assert.deepEqual(classifyRecipient('delayed', parseStatus('5.1.1'), undefined), { class: 'soft', reason: 'delivery is delayed and the server is still trying' });
});

test('a failure is hard or soft by status, and the reason says which rule decided', () => {
  const r = (code: string | undefined, diag?: string, action = 'failed') => classifyRecipient(action, code ? parseStatus(code) : undefined, diag);
  assert.deepEqual(r('5.1.1'), { class: 'hard', reason: 'the mailbox does not exist' });
  assert.deepEqual(r('5.1.2'), { class: 'hard', reason: 'the domain does not exist' });
  assert.deepEqual(r('5.2.1'), { class: 'hard', reason: 'the mailbox is disabled' });
  assert.deepEqual(r('5.1.4'), { class: 'hard', reason: 'addressing: permanent failure' });
  assert.deepEqual(r('5.3.1'), { class: 'hard', reason: 'mail system: permanent failure' });
  assert.deepEqual(r('5.2.2'), { class: 'soft', reason: 'the mailbox is full' });
  assert.deepEqual(r('4.2.2'), { class: 'soft', reason: 'the mailbox is full' });
  assert.deepEqual(r('5.2.2', undefined, 'delayed'), { class: 'soft', reason: 'delivery is delayed and the server is still trying' });
  assert.deepEqual(r(undefined, 'Mailbox FULL, try later'), { class: 'soft', reason: 'the mailbox is full' });
  assert.deepEqual(r('5.1.1', 'over quota'), { class: 'soft', reason: 'the mailbox is full' });
  assert.deepEqual(r('5.3.4'), { class: 'soft', reason: 'the message was too big; the address is fine' });
  assert.deepEqual(r('4.3.4'), { class: 'soft', reason: 'mail system: temporary failure' });
  assert.deepEqual(r('5.7.1'), { class: 'soft', reason: 'blocked by the remote server policy; the address may be fine' });
  assert.deepEqual(r('4.7.0'), { class: 'soft', reason: 'delivery is temporarily deferred by policy' });
  assert.deepEqual(r('5.4.4'), { class: 'soft', reason: 'a routing problem' });
  assert.deepEqual(r('4.4.1'), { class: 'soft', reason: 'the remote server did not answer' });
  assert.equal(r('2.2.2').reason === 'the mailbox is full', false);
  assert.equal(r('2.0.0').reason === 'other or undefined: success failure', false);
});

test('without a status the words decide, and each outcome says so', () => {
  const r = (diag: string | undefined, action = 'failed') => classifyRecipient(action, undefined, diag);
  for (const d of ['user unknown', 'Unknown user', 'no such user here', "it doesn't exist", 'does not exist', 'Invalid recipient', 'recipient rejected', 'Mailbox unavailable', 'account disabled', 'account has been closed', 'address rejected']) {
    assert.deepEqual(r(d, ''), { class: 'hard', reason: 'the remote server said the recipient is unknown' }, d);
    assert.equal(r(d).class, 'hard', d);
  }
  assert.deepEqual(r('whatever'), { class: 'hard', reason: 'delivery failed with no further detail' });
  assert.deepEqual(r(undefined, 'failed'), { class: 'hard', reason: 'delivery failed with no further detail' });
  assert.deepEqual(r('whatever', ''), { class: 'unknown', reason: 'no usable action or status' });
  assert.deepEqual(r(undefined, 'weird'), { class: 'unknown', reason: 'no usable action or status' });
});

// ------------------------------------------------------------------ survivors: reading a delivery report

test('a recipient line is read whatever the spacing, and an address that only looks right after surgery is refused', () => {
  const f = (v: string) => recipients([`Final-Recipient: ${v}`, 'Action: failed', 'Status: 5.1.1', '', 'Final-Recipient: rfc822; ok@example.net', 'Action: failed', 'Status: 5.1.1']).map((r) => r.address);
  assert.deepEqual(f('rfc822;a@example.net'), ['a@example.net', 'ok@example.net']);
  assert.deepEqual(f('rfc822;   a@example.net'), ['a@example.net', 'ok@example.net']);
  assert.deepEqual(f('rfc822 ; A@Example.Net'), ['a@example.net', 'ok@example.net']);
  assert.deepEqual(f('X-Type-1; a@example.net'), ['a@example.net', 'ok@example.net']);
  assert.deepEqual(f('a@example.net'), ['a@example.net', 'ok@example.net']);
  assert.deepEqual(f('<a@example.net>'), ['a@example.net', 'ok@example.net']);
  for (const bad of ['evil x; a@example.net', 'x.y; a@example.net', 'a<b@example.net', 'a>b@example.net', '<<a@example.net>>', 'a@@example.net', 'a@b@example.net']) assert.deepEqual(f(bad), ['ok@example.net'], bad);
});

test('Original-Recipient names the address when Final-Recipient is absent, and the per-message group never names anyone', () => {
  const r = recipients(['Original-Recipient: rfc822; orig@example.net', 'Action: failed', 'Status: 5.1.1']);
  assert.deepEqual(r.map((x) => x.address), ['orig@example.net']);
  const f = ['Final-Recipient: rfc822; victim@example.org', 'Action: failed', 'Status: 5.1.1', '', 'Final-Recipient: rfc822; real@example.net', 'Action: failed', 'Status: 5.1.1'];
  const withBogusHead = dsn(f.join('\r\n')).replace('Reporting-MTA: dns; mx.example.org', 'Reporting-MTA: dns; mx.example.org\r\nFinal-Recipient: rfc822; victim@example.org');
  const c = classifyMessage(withBogusHead);
  assert.equal(c.kind, 'bounce');
  if (c.kind === 'bounce') assert.deepEqual(c.recipients.map((x) => x.address), ['victim@example.org', 'real@example.net']);
});

test('report fields without spaces, and LF-only reports, are read the same as the CRLF form', () => {
  const tight = ['Final-Recipient:rfc822;a@example.net', 'Action:failed', 'Status:5.1.1', '', 'Final-Recipient:rfc822;b@example.net', 'Action:failed', 'Status:4.2.2'];
  const r = recipients(tight);
  assert.deepEqual(r.map((x) => [x.address, x.action, x.class]), [['a@example.net', 'failed', 'hard'], ['b@example.net', 'failed', 'soft']]);
  const lf = recipients(tight, (m) => m.replace(/\r\n/g, '\n'));
  assert.deepEqual(lf.map((x) => [x.address, x.class]), [['a@example.net', 'hard'], ['b@example.net', 'soft']]);
  const blanks = recipients(['Final-Recipient: rfc822; a@example.net', 'Action: failed', 'Status: 5.1.1', '', '', '', '', 'Final-Recipient: rfc822; b@example.net', 'Action: failed', 'Status: 5.1.1', ' ', 'Final-Recipient: rfc822; c@example.net', 'Action: failed', 'Status: 5.1.1']);
  assert.deepEqual(blanks.map((x) => x.address), ['a@example.net', 'b@example.net', 'c@example.net']);
});

test('the action is read in lower case, and a missing action stays empty', () => {
  const r = recipients(['Final-Recipient: rfc822; a@example.net', 'Action: FAILED (permanent)', 'Status: 5.1.1']);
  assert.equal(r[0]!.action, 'failed');
  const none = recipients(['Final-Recipient: rfc822; a@example.net', 'Status: 5.1.1']);
  assert.equal(none[0]!.action, '');
  assert.equal(none[0]!.class, 'hard');
});

test('a recipient with nothing but an action is classed, without a status or diagnostic to read', () => {
  const r = recipients(['Final-Recipient: rfc822; a@example.net', 'Action: failed']);
  assert.deepEqual([r[0]!.class, r[0]!.status, r[0]!.diagnostic], ['hard', undefined, undefined]);
  assert.equal(r[0]!.reason, 'delivery failed with no further detail');
});

test('the diagnostic supplies the status when the Status field is absent or unreadable', () => {
  const one = (diag: string, status?: string) => recipients(['Final-Recipient: rfc822; a@example.net', 'Action: failed', ...(status ? [`Status: ${status}`] : []), `Diagnostic-Code: ${diag}`])[0]!;
  const e = one('smtp; 550 5.7.1 blocked by policy');
  assert.deepEqual([e.status?.cls, e.status?.subject, e.status?.detail, e.class], [5, 7, 1, 'soft']);
  assert.equal(one('smtp; 450 4.2.22 try later').status?.detail, 22);
  assert.equal(one('smtp; 450 5.12.3 odd').status?.subject, 12);
  assert.equal(one('smtp; mailbox 4.4.12 odd').status?.detail, 12);
  const bad = one('smtp; 550 5.1.1 gone', 'garbage');
  assert.equal(bad.status?.text, 'the mailbox does not exist');
  assert.equal(one('smtp; 550 gone').status?.text, 'the mailbox does not exist');
  assert.equal(one('smtp; 552 gone').status?.text, 'the mailbox is full');
  assert.equal(one('smtp; 511 gone').status?.text, 'other or undefined: permanent failure');
  assert.equal(one('smtp; 499 later').status?.text, 'other or undefined: temporary failure');
  assert.equal(one('smtp; 250 queued').status?.cls, 2);
  assert.equal(one('smtp; smtp;550 gone').status?.detail, 1);
  assert.equal(one('smtp; smtp; 550 gone').status?.detail, 1);
  assert.equal(one('smtp; smtp ; 550 gone').status?.detail, 1);
  assert.equal(one('smtp; 550').diagnostic, '550');
});

test('numbers inside a diagnostic that are not a status code are not read as one', () => {
  const one = (diag: string) => recipients(['Final-Recipient: rfc822; a@example.net', 'Action: failed', `Diagnostic-Code: ${diag}`])[0]!;
  for (const d of ['connect to 10.5.1.1[10.5.1.1]:25: timed out', 'host 10.4.4.4 refused', 'version 5.1.1.9 of the server', 'reported by 2.0.0.5', 'odd rejected for the user 1.5.1.1.']) {
    const r = one(d);
    assert.equal(r.status, undefined, d);
    assert.equal(r.reason, 'delivery failed with no further detail', d);
  }
  for (const d of ['code 5.1.1234 bad', 'rev 5.1.1x', 'rev 5.1234.1 bad']) assert.equal(one(d).status, undefined, d);
  assert.equal(one('error 5.1.1.').status?.detail, 1);
  assert.equal(one('(5.1.1)').status?.detail, 1);
  assert.equal(one('x5.1.1').status, undefined);
  assert.equal(one('a reply code of 550 later on').status, undefined);
  assert.equal(one('user unknown (code 550)').reason, 'the remote server said the recipient is unknown');
});

test('the diagnostic is kept without its type prefix and is cut at 500 characters', () => {
  const one = (diag: string) => recipients(['Final-Recipient: rfc822; a@example.net', 'Action: failed', `Diagnostic-Code: ${diag}`])[0]!;
  assert.equal(one('smtp; 550 5.1.1 user unknown; see policy').diagnostic, '550 5.1.1 user unknown; see policy');
  assert.equal(one('smtp ; 550 5.1.1 gone').diagnostic, '550 5.1.1 gone');
  assert.equal(one('smtp;550 5.1.1 gone').diagnostic, '550 5.1.1 gone');
  assert.equal(one('550 5.1.1 user unknown; see policy').diagnostic, '550 5.1.1 user unknown; see policy');
  assert.equal(one('550 5.1.1 ' + 'z'.repeat(600)).diagnostic!.length, 500);
});

test('the reporting MTA is read without its type, and its absence is fine', () => {
  const mta = (v: string | undefined) => {
    const m = dsn(['Final-Recipient: rfc822; a@example.net', 'Action: failed', 'Status: 5.1.1'].join('\r\n')).replace('Reporting-MTA: dns; mx.example.org', v === undefined ? 'X-Other: 1' : `Reporting-MTA: ${v}`);
    const c = classifyMessage(m);
    return c.kind === 'bounce' ? c.reportingMta : 'not a bounce';
  };
  assert.equal(mta('dns;mx.example.org'), 'mx.example.org');
  assert.equal(mta('dns ; mx.example.org'), 'mx.example.org');
  assert.equal(mta('mx1.example.org; backup'), 'mx1.example.org; backup');
  assert.equal(mta(undefined), undefined);
});

test('a status that cannot be read falls back on the diagnostic and never throws', () => {
  const r = recipients(['Final-Recipient: rfc822; a@example.net', 'Action: failed', 'Status: 9.9.9', 'Diagnostic-Code: smtp; 452 mailbox busy']);
  assert.equal(r[0]!.status?.text, 'the mailbox is full');
  assert.equal(r[0]!.class, 'soft');
});

test('reports with the wrong or missing parts are refused with a reason, not a crash', () => {
  const noDs = ['Content-Type: multipart/report; report-type=delivery-status; boundary="B"', '', '--B', 'Content-Type: text/plain', '', 'hi', '--B--', ''].join('\r\n');
  assert.throws(() => classifyMessage(noDs), (e: Error) => e instanceof NotAReport && /no message\/delivery-status part/.test(e.message));
  const noFb = noDs.replace('delivery-status;', 'feedback-report;');
  assert.throws(() => classifyMessage(noFb), (e: Error) => e instanceof NotAReport && /no message\/feedback-report part/.test(e.message));
  const other = noDs.replace('delivery-status;', 'disposition-notification;');
  assert.deepEqual(classifyMessage(other), { kind: 'other' });
  assert.deepEqual(classifyMessage(noDs.replace('report-type=delivery-status; ', '')), { kind: 'other' });
  assert.throws(() => parseFeedbackReport(''), (e: Error) => e instanceof NotAReport && /no fields/.test(e.message));
});

// ------------------------------------------------------------------ survivors: complaints

const arfWith = (reportBody: string, original: string, origType = 'message/rfc822') => [
  'Content-Type: multipart/report; report-type=feedback-report; boundary="FB"', '', '--FB', 'Content-Type: message/feedback-report', '', reportBody, '--FB', `Content-Type: ${origType}`, '', original, '--FB--', '',
].join('\r\n');

test('a feedback report is found even after blank lines; the complainant comes from a lone To address in any common form', () => {
  const c = classifyMessage(arfWith('\r\n\r\nFeedback-Type: abuse', 'To: plain@example.net\r\n\r\nbody'));
  assert.equal(c.kind, 'complaint');
  if (c.kind === 'complaint') assert.equal(c.address, 'plain@example.net');
  for (const to of ['Reader <named@example.net>', '"Doe, J" <quoted@example.net>', '<angle@example.net>']) {
    const r = classifyMessage(arfWith('Feedback-Type: abuse', `To: ${to}\r\n\r\nbody`));
    assert.equal(r.kind === 'complaint' ? r.address : 'x', to.match(/[a-z]+@example\.net/)![0], to);
  }
});

test('a copy that names several recipients, or none, does not say who complained', () => {
  for (const to of ['a@example.net, b@example.net', 'a@example.net b@example.net', 'undisclosed-recipients:;', '@example.net', 'x@ y']) {
    const r = classifyMessage(arfWith('Feedback-Type: abuse', `To: ${to}\r\n\r\nbody`));
    assert.equal(r.kind, 'complaint', to);
    if (r.kind === 'complaint') assert.equal(r.address, undefined, to);
  }
  const none = classifyMessage(arfWith('Feedback-Type: abuse', 'Subject: no to\r\n\r\nbody'));
  assert.equal(none.kind === 'complaint' ? none.address : 'x', undefined);
  const sent: string[] = [];
  const multi = classifyMessage(arfWith('Feedback-Type: abuse', 'To: a@example.net, b@example.net\r\n\r\nbody'));
  assert.deepEqual(feedSuppression({ bounce: (a) => void sent.push(a) }, multi), []);
  assert.deepEqual(sent, []);
});

test('the original may come as a bare header block', () => {
  const c = classifyMessage(arfWith('Feedback-Type: abuse', 'To: <hdr@example.net>', 'text/rfc822-headers'));
  assert.equal(c.kind === 'complaint' ? c.address : 'x', 'hdr@example.net');
});

// ------------------------------------------------------------------ survivors: automatic replies

test('automatic reply headers: each form counts, "no" does not, bulk mail is not an automatic reply', () => {
  const is = (k: string, v: string) => isAutoReply(new Map([[k, v]]));
  assert.equal(is('auto-submitted', 'auto-generated'), true);
  assert.equal(is('auto-submitted', 'auto-replied'), true);
  assert.equal(is('auto-submitted', ' No '), false);
  assert.equal(is('auto-submitted', ''), false);
  assert.equal(is('x-autorespond', ''), true);
  assert.equal(is('x-autoreply', ''), true);
  for (const p of ['auto_reply', 'Auto-Reply', ' auto_reply ']) assert.equal(is('precedence', p), true, p);
  for (const p of ['bulk', 'junk', 'list', 'xauto_reply', 'auto_replyish', 'auto_reply bulk', '']) assert.equal(is('precedence', p), false, p);
  for (const s of ['Out of Office', 'Automatic reply: x', 'Auto-reply: x', 'Autoreply x', 'Auto reply x', 'automaticreply: x', 'Re: vacation', 'AutoReply']) assert.equal(is('subject', s), true, s);
  for (const s of ['Re: lunch', 'autopilot report', 'automatically yours', 'reply to all']) assert.equal(is('subject', s), false, s);
  assert.equal(isAutoReply(new Map()), false);
});

test('the reason an automatic reply was recognised names the header that did it', () => {
  const m = (h: string) => classifyMessage(`From: a@b.c\r\n${h}\r\n\r\nhi`);
  assert.deepEqual(m('Subject: Out of office'), { kind: 'auto-reply', why: 'automatic reply headers or subject' });
  assert.deepEqual(m('Auto-Submitted: no\r\nSubject: Automatic reply: away'), { kind: 'auto-reply', why: 'automatic reply headers or subject' });
  assert.deepEqual(m('Auto-Submitted: auto-generated'), { kind: 'auto-reply', why: 'Auto-Submitted: auto-generated' });
  assert.deepEqual(m('X-Autoreply: yes'), { kind: 'auto-reply', why: 'automatic reply headers or subject' });
});

// ------------------------------------------------------------------ survivors: suppression

test('the soft-bounce window is open at its start and closed exactly at its width; clear forgets the address in any case', () => {
  const t = { now: 0 };
  const tr = new SoftBounceTracker({ threshold: 2, windowMs: 1000, now: () => t.now });
  assert.equal(tr.record('A@x.net'), false);
  t.now = 999;
  assert.equal(tr.record('a@x.net'), true);
  t.now = 1999;
  assert.equal(tr.record('a@x.net'), false, 'a soft bounce exactly one window old no longer counts');
  t.now = 5000;
  assert.equal(tr.record('b@x.net'), false);
  t.now = 6000;
  assert.equal(tr.record('b@x.net'), false, 'a soft bounce exactly one window old no longer counts');
  const tr3 = new SoftBounceTracker({ threshold: 3, windowMs: 1000, now: () => 0 });
  tr3.record('Full@X.net');
  tr3.record('full@x.net');
  tr3.clear('FULL@x.net');
  assert.equal(tr3.record('full@x.net'), false);
  assert.equal(tr3.record('full@x.net'), false);
  assert.equal(tr3.record('full@x.net'), true);
});

test('suppression passes each class on as itself and ignores what is not a failure', () => {
  const calls: [string, string][] = [];
  const target = { bounce: (a: string, k: 'hard' | 'soft' | 'complaint') => void calls.push([a, k]) };
  const mixed = classifyMessage(dsn(['Final-Recipient: rfc822; hard@example.net', 'Action: failed', 'Status: 5.1.1', '', 'Final-Recipient: rfc822; soft@example.net', 'Action: failed', 'Status: 4.2.2', '', 'Final-Recipient: rfc822; ok@example.net', 'Action: delivered', 'Status: 2.0.0', '', 'Final-Recipient: rfc822; odd@example.net', 'Action: mystery'].join('\r\n')));
  assert.deepEqual(feedSuppression(target, mixed), ['hard@example.net']);
  assert.deepEqual(calls, [['hard@example.net', 'hard'], ['soft@example.net', 'soft']]);
  calls.length = 0;
  const comp = classifyMessage(arf('abuse'));
  assert.deepEqual(feedSuppression(target, comp), ['reader@example.net']);
  assert.deepEqual(calls, [['reader@example.net', 'complaint']]);
  calls.length = 0;
  const noAddr = classifyMessage(arfWith('Feedback-Type: abuse', 'Subject: x\r\n\r\nb'));
  assert.equal(noAddr.kind, 'complaint');
  assert.deepEqual(feedSuppression(target, noAddr), []);
  assert.deepEqual(feedSuppression(target, { kind: 'other' }), []);
  assert.deepEqual(feedSuppression(target, { kind: 'auto-reply', why: 'x' }), []);
  assert.deepEqual(calls, []);
});

test('only a delivery clears the soft count; an unknown outcome does not, and no tracker is needed', () => {
  const calls: [string, string][] = [];
  const target = { bounce: (a: string, k: 'hard' | 'soft' | 'complaint') => void calls.push([a, k]) };
  const rep = (fields: string[]) => classifyMessage(dsn(fields.join('\r\n')));
  const soft = rep(['Final-Recipient: rfc822; s@example.net', 'Action: failed', 'Status: 4.2.2']);
  const unknown = rep(['Final-Recipient: rfc822; s@example.net', 'Action: mystery']);
  const delivered = rep(['Final-Recipient: rfc822; s@example.net', 'Action: delivered']);
  assert.deepEqual(feedSuppression(target, soft), []);
  assert.deepEqual(feedSuppression(target, delivered), []);
  assert.deepEqual(feedSuppression(target, unknown), []);
  assert.deepEqual(calls, [['s@example.net', 'soft']]);
  const tr = new SoftBounceTracker({ threshold: 2, windowMs: 1000, now: () => 0 });
  feedSuppression(target, soft, tr);
  feedSuppression(target, unknown, tr);
  assert.deepEqual(feedSuppression(target, soft, tr), ['s@example.net'], 'an unknown outcome in between does not reset the count');
  const tr2 = new SoftBounceTracker({ threshold: 2, windowMs: 1000, now: () => 0 });
  feedSuppression(target, soft, tr2);
  feedSuppression(target, delivered, tr2);
  assert.deepEqual(feedSuppression(target, soft, tr2), [], 'a delivery in between resets it');
});
