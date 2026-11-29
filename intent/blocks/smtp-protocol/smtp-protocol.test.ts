import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BadCommand, ClientSession, ProtocolError, ReplyParser, ServerSession, classify, endsGroup, formatReply, parseCommand, parsePath, parsePlain, parseXoauth2, pipelineGroups, plainInitial, prepareBody, xoauth2Initial, type ClientOptions, type ClientResult, type Envelope, type ServerOptions } from './index.ts';

const mkServer = (o: Partial<ServerOptions> = {}) => {
  const got: { env: Envelope; body: string }[] = [];
  const s = new ServerSession({ hostname: 'mx.example.org', onMessage: (env, body) => void got.push({ env, body: body.toString('latin1') }), ...o });
  return { s, got };
};
const talk = (s: ServerSession, ...lines: string[]) => s.feed(lines.join(''));
const replies = (text: string) => new ReplyParser().push(text);
const codes = (text: string | { write: string }) => replies(typeof text === 'string' ? text : text.write).map((r) => r.code);

/** Runs a client against a server in memory, answering STARTTLS when asked. */
function run(server: ServerSession, opts: ClientOptions) {
  const client = new ClientSession(opts);
  const parser = new ReplyParser();
  const wire: string[] = [];
  let inbox = server.greeting();
  let result: ClientResult | undefined;
  for (let guard = 0; guard < 200 && !result; guard++) {
    wire.push(`S: ${inbox}`);
    let outgoing = '';
    let tls = false;
    for (const r of parser.push(inbox)) {
      const step = client.receive(r);
      outgoing += step.send;
      if (step.startTls) tls = true;
      if (step.done) result = step.done;
    }
    if (result) break;
    if (tls) {
      server.tlsStarted();
      const step = client.tlsStarted();
      outgoing = step.send;
    }
    wire.push(`C: ${outgoing}`);
    const out = server.feed(outgoing);
    inbox = out.write;
    if (out.close && !inbox) break;
  }
  return { result, wire };
}

test('replies are written with hyphens until the last line, and refuse injection', () => {
  assert.equal(formatReply(250, ['mx greets you', 'PIPELINING', 'SIZE 100']), '250-mx greets you\r\n250-PIPELINING\r\n250 SIZE 100\r\n');
  assert.equal(formatReply(550, 'no such user', '5.1.1'), '550 5.1.1 no such user\r\n');
  assert.throws(() => formatReply(250, ['ok\r\n500 injected']), /line breaks/);
  assert.throws(() => formatReply(99, 'x'), ProtocolError);
  assert.throws(() => formatReply(250, 'x', 'bad'), /enhanced/);
  assert.deepEqual([200, 354, 450, 550].map(classify), ['positive', 'intermediate', 'transient', 'permanent']);
});

test('the reply parser reads multi-line replies cut at any byte and pulls out enhanced codes', () => {
  const text = '250-mx.example.org hello\r\n250-SIZE 35882577\r\n250 8BITMIME\r\n550 5.7.1 Relay denied\r\n';
  for (let cut = 1; cut < text.length; cut += 7) {
    const p = new ReplyParser();
    const out = [...p.push(text.slice(0, cut)), ...p.push(text.slice(cut))];
    assert.equal(out.length, 2, `cut at ${cut}`);
    assert.deepEqual(out[0]!.lines, ['mx.example.org hello', 'SIZE 35882577', '8BITMIME']);
    assert.deepEqual([out[1]!.code, out[1]!.enhanced, out[1]!.lines], [550, '5.7.1', ['Relay denied']]);
  }
  assert.deepEqual(replies('354\r\n'), [{ code: 354, lines: [''] }]);
});

test('malformed replies are refused', () => {
  assert.throws(() => replies('hello\r\n'), /not a reply line/);
  assert.throws(() => replies('250-a\r\n251 b\r\n'), /disagree on the code/);
  assert.throws(() => replies('1000 x\r\n'), ProtocolError);
  assert.throws(() => new ReplyParser().push('250 ' + 'x'.repeat(1100)), /longer than 1000/);
  assert.throws(() => new ReplyParser(3).push('250-a\r\n250-b\r\n250-c\r\n250-d\r\n'), /too many lines/);
});

test('paths: null sender, quoted local parts, literals, obsolete routes and limits', () => {
  assert.equal(parsePath('<>', { allowNull: true }), null);
  assert.throws(() => parsePath('<>'), /only as the sender/);
  assert.deepEqual(parsePath('<ana@example.org>'), { local: 'ana', domain: 'example.org', address: 'ana@example.org' });
  assert.equal(parsePath('<"a b"@example.org>')!.local, '"a b"');
  assert.equal(parsePath('<"a\\"b@c"@example.org>')!.domain, 'example.org');
  assert.equal(parsePath('<@relay1,@relay2:ana@example.org>')!.address, 'ana@example.org', 'the route is dropped');
  assert.equal(parsePath('<ana@[192.0.2.1]>')!.domain, '[192.0.2.1]');
  assert.equal(parsePath('<ana@[IPv6:2001:db8::1]>')!.domain, '[IPv6:2001:db8::1]');
  for (const bad of ['ana@example.org', '<ana>', '<@example.org>', '<ana@>', '<ana@-bad.org>', '<a b@example.org>', '<ana@exa mple.org>', '<ana@example..org>', '<ana@[999]>', '<a..b@example.org>', '<ana@example.org\x00>', `<${'a'.repeat(65)}@example.org>`, `<a@${'b'.repeat(64)}.org>`, `<a@${'b'.repeat(250)}.org>`, '<ana@example.org>>', '<<ana@example.org>']) assert.throws(() => parsePath(bad), ProtocolError, bad);
  assert.throws(() => parsePath('<josé@example.org>'), /needs SMTPUTF8/);
  assert.equal(parsePath('<josé@example.org>', { utf8: true })!.local, 'josé');
});

test('commands parse with parameters, and bad ones say which reply to give', () => {
  assert.deepEqual(parseCommand('EHLO client.example.org'), { verb: 'EHLO', domain: 'client.example.org' });
  assert.deepEqual(parseCommand('ehlo [192.0.2.7]'), { verb: 'EHLO', domain: '[192.0.2.7]' });
  const m = parseCommand('MAIL FROM:<a@example.org> SIZE=1000 BODY=8BITMIME SMTPUTF8');
  assert.deepEqual(m.verb === 'MAIL' && m.params, { SIZE: '1000', BODY: '8BITMIME', SMTPUTF8: '' });
  assert.equal(parseCommand('MAIL FROM:<>').verb === 'MAIL' && (parseCommand('MAIL FROM:<>') as { from: unknown }).from, null);
  assert.equal(parseCommand('RCPT TO: <b@example.org>').verb, 'RCPT', 'a space after the colon is tolerated');
  assert.deepEqual(parseCommand('AUTH plain AGEAYg=='), { verb: 'AUTH', mechanism: 'PLAIN', initial: 'AGEAYg==' });
  assert.equal(parseCommand('quit').verb, 'QUIT');
  const code = (l: string) => {
    try {
      parseCommand(l);
    } catch (e) {
      return e instanceof BadCommand ? e.code : -1;
    }
    return 0;
  };
  assert.equal(code('FROB'), 500);
  assert.equal(code('FROBNICATE x'), 500);
  assert.equal(code('QUIT now'), 501);
  assert.equal(code('EHLO'), 501);
  assert.equal(code('EHLO a b'), 501);
  assert.equal(code('MAIL FROM:ana@example.org'), 501);
  assert.equal(code('MAIL TO:<a@example.org>'), 501);
  assert.equal(code('RCPT TO:<>'), 501);
  assert.equal(code('MAIL FROM:<a@example.org> SIZE=1 SIZE=2'), 501);
  assert.equal(code('MAIL FROM:<a@example.org> bad!param'), 501);
  assert.equal(code('NOOP\x00'), 501);
  assert.equal(code('EHLO ' + 'a'.repeat(600)), 500);
});

test('a server runs a whole transaction and removes the dot-stuffing', () => {
  const { s, got } = mkServer();
  assert.equal(s.greeting(), '220 mx.example.org ESMTP ready\r\n');
  const hello = s.feed('EHLO client.example.org\r\n').write;
  assert.deepEqual(replies(hello)[0]!.lines.slice(1), ['PIPELINING', 'SIZE 10485760', '8BITMIME', 'SMTPUTF8', 'ENHANCEDSTATUSCODES']);
  assert.deepEqual(codes(talk(s, 'MAIL FROM:<a@example.org> SIZE=50\r\n', 'RCPT TO:<b@example.org>\r\n', 'RCPT TO:<c@example.org>\r\n', 'DATA\r\n').write), [250, 250, 250, 354]);
  assert.deepEqual(codes(s.feed('Subject: hi\r\n\r\n..leading dot\r\nmiddle\r\n.\r\n').write), [250]);
  assert.equal(got.length, 1);
  assert.equal(got[0]!.body, 'Subject: hi\r\n\r\n.leading dot\r\nmiddle\r\n');
  assert.deepEqual([got[0]!.env.from, got[0]!.env.to, got[0]!.env.client, got[0]!.env.size, got[0]!.env.tls], ['a@example.org', ['b@example.org', 'c@example.org'], 'client.example.org', 50, false]);
  assert.deepEqual(codes(s.feed('QUIT\r\n').write), [221]);
});

test('message data may arrive in any pieces, and an empty message is allowed', () => {
  const { s, got } = mkServer();
  s.greeting();
  talk(s, 'EHLO c.example.org\r\n', 'MAIL FROM:<a@example.org>\r\n', 'RCPT TO:<b@example.org>\r\n', 'DATA\r\n');
  let out = '';
  for (const ch of `line one\r\nline two\r\n.\r\n`) out += s.feed(ch).write;
  assert.deepEqual(codes(out), [250]);
  assert.equal(got[0]!.body, 'line one\r\nline two\r\n');
  talk(s, 'MAIL FROM:<a@example.org>\r\n', 'RCPT TO:<b@example.org>\r\n', 'DATA\r\n');
  assert.deepEqual(codes(s.feed('.\r\n').write), [250]);
  assert.equal(got[1]!.body, '', 'a message of nothing but the end marker is empty');
  talk(s, 'MAIL FROM:<a@example.org>\r\n', 'RCPT TO:<b@example.org>\r\n', 'DATA\r\n');
  assert.deepEqual(codes(s.feed('\r\n.\r\n').write), [250]);
  assert.equal(got[2]!.body, '\r\n', 'a blank first line is kept');
});

test('commands out of order are refused with 503 and nothing is half-done', () => {
  const { s } = mkServer();
  s.greeting();
  assert.deepEqual(codes(s.feed('MAIL FROM:<a@example.org>\r\n').write), [503]);
  talk(s, 'EHLO c.example.org\r\n');
  assert.deepEqual(codes(s.feed('RCPT TO:<b@example.org>\r\n').write), [503]);
  assert.deepEqual(codes(s.feed('DATA\r\n').write), [503]);
  s.feed('MAIL FROM:<a@example.org>\r\n');
  assert.deepEqual(codes(s.feed('MAIL FROM:<a@example.org>\r\n').write), [503], 'a second MAIL inside a transaction');
  assert.deepEqual(codes(s.feed('DATA\r\n').write), [554], 'no recipients');
  s.feed('RCPT TO:<b@example.org>\r\n');
  assert.deepEqual(codes(s.feed('RSET\r\n').write), [250]);
  assert.deepEqual(codes(s.feed('DATA\r\n').write), [503], 'RSET forgot the sender and recipients');
});

test('size limits: refused at MAIL by the declared size, and at the end by the real size', () => {
  const { s, got } = mkServer({ maxSize: 100 });
  s.greeting();
  s.feed('EHLO c.example.org\r\n');
  const r = replies(s.feed('MAIL FROM:<a@example.org> SIZE=101\r\n').write)[0]!;
  assert.deepEqual([r.code, r.enhanced], [552, '5.3.4']);
  talk(s, 'MAIL FROM:<a@example.org> SIZE=10\r\n', 'RCPT TO:<b@example.org>\r\n', 'DATA\r\n');
  // The declared size lied: the real message is far bigger, and it is not kept.
  let out = s.feed('x'.repeat(60) + '\r\n').write;
  out += s.feed('y'.repeat(60) + '\r\n.\r\n').write;
  assert.deepEqual(codes(out), [552]);
  assert.equal(got.length, 0);
  assert.deepEqual(codes(talk(s, 'MAIL FROM:<a@example.org>\r\n', 'RCPT TO:<b@example.org>\r\n', 'DATA\r\n', 'ok\r\n.\r\n').write), [250, 250, 354, 250], 'the session carries on');
  assert.equal(got.length, 1);
  assert.deepEqual(codes(s.feed('MAIL FROM:<a@example.org> SIZE=abc\r\n').write), [501]);
});

test('SMTP smuggling: a bare line feed in the data is refused, and what follows is never run as commands', () => {
  const { s, got } = mkServer();
  s.greeting();
  talk(s, 'EHLO c.example.org\r\n', 'MAIL FROM:<a@example.org>\r\n', 'RCPT TO:<b@example.org>\r\n', 'DATA\r\n');
  const out = s.feed('innocent\n.\r\nMAIL FROM:<boss@example.org>\r\nRCPT TO:<victim@example.org>\r\nDATA\r\nforged\r\n.\r\n').write;
  assert.deepEqual(codes(out), [554]);
  assert.equal(got.length, 0, 'nothing was delivered, forged or otherwise');
  const lenient = mkServer({ allowBareNewlines: true });
  lenient.s.greeting();
  talk(lenient.s, 'EHLO c.example.org\r\n', 'MAIL FROM:<a@example.org>\r\n', 'RCPT TO:<b@example.org>\r\n', 'DATA\r\n');
  assert.deepEqual(codes(lenient.s.feed('a\nb\r\n.\r\n').write), [250], 'unless the operator allows it');
  talk(s, 'MAIL FROM:<a@example.org>\r\n', 'RCPT TO:<b@example.org>\r\n', 'DATA\r\n');
  assert.deepEqual(codes(s.feed('cr\rhere\r\n.\r\n').write), [554], 'a bare carriage return too');
});

test('pipelined commands in one packet are answered in order', () => {
  const { s, got } = mkServer();
  s.greeting();
  s.feed('EHLO c.example.org\r\n');
  const out = s.feed('MAIL FROM:<a@example.org>\r\nRCPT TO:<b@example.org>\r\nRCPT TO:<bad address>\r\nRCPT TO:<c@example.org>\r\nDATA\r\nbody\r\n.\r\nQUIT\r\n');
  assert.deepEqual(codes(out.write), [250, 250, 501, 250, 354, 250, 221]);
  assert.equal(out.close, true);
  assert.deepEqual(got[0]!.env.to, ['b@example.org', 'c@example.org']);
  assert.equal(s.feed('NOOP\r\n').close, true, 'nothing is read after the session closes');
});

test('STARTTLS: offered once, upgrades, forgets the hello, and commands pushed behind it are refused', () => {
  const { s } = mkServer({ tls: true, auth: { mechanisms: ['PLAIN'], verify: () => true } });
  s.greeting();
  const before = replies(s.feed('EHLO c.example.org\r\n').write)[0]!.lines;
  assert.ok(before.includes('STARTTLS'));
  assert.ok(!before.some((l) => l.startsWith('AUTH')), 'AUTH is not offered in the clear');
  const st = s.feed('STARTTLS\r\n');
  assert.deepEqual([codes(st.write), st.startTls], [[220], true]);
  s.tlsStarted();
  assert.deepEqual(codes(s.feed('MAIL FROM:<a@example.org>\r\n').write), [503], 'a new EHLO is needed after TLS');
  const after = replies(s.feed('EHLO c.example.org\r\n').write)[0]!.lines;
  assert.ok(!after.includes('STARTTLS'));
  assert.ok(after.includes('AUTH PLAIN'));
  assert.deepEqual(codes(s.feed('STARTTLS\r\n').write), [503]);

  const t2 = mkServer({ tls: true });
  t2.s.greeting();
  t2.s.feed('EHLO c.example.org\r\n');
  const inj = t2.s.feed('STARTTLS\r\nMAIL FROM:<evil@example.org>\r\n');
  assert.deepEqual([codes(inj.write), inj.close, inj.startTls], [[554], true, false], 'plaintext after STARTTLS is never carried into the encrypted session');
  assert.deepEqual(codes(mkServer().s.feed('STARTTLS\r\n').write), [502]);
});

test('AUTH PLAIN, LOGIN and XOAUTH2 succeed with good credentials', () => {
  const verify = (m: string, u: string, secret: string) => (m === 'XOAUTH2' ? u === 'ana@example.org' && secret === 'ya29.token' : u === 'ana' && secret === 'pw');
  const mk = () => {
    const { s } = mkServer({ auth: { mechanisms: ['PLAIN', 'LOGIN', 'XOAUTH2'], verify, allowInsecure: true } });
    s.greeting();
    s.feed('EHLO c.example.org\r\n');
    return s;
  };
  let s = mk();
  assert.deepEqual(codes(s.feed(`AUTH PLAIN ${plainInitial('ana', 'pw')}\r\n`).write), [235]);
  assert.equal(s.authenticatedAs, 'ana');
  assert.deepEqual(codes(s.feed(`AUTH PLAIN ${plainInitial('ana', 'pw')}\r\n`).write), [503], 'once is enough');
  s = mk();
  assert.deepEqual(replies(s.feed('AUTH PLAIN\r\n').write)[0]!.code, 334);
  assert.deepEqual(codes(s.feed(`${plainInitial('ana', 'pw')}\r\n`).write), [235]);
  s = mk();
  const u = replies(s.feed('AUTH LOGIN\r\n').write)[0]!;
  assert.equal(Buffer.from(u.lines[0]!, 'base64').toString(), 'Username:');
  const p = replies(s.feed(`${Buffer.from('ana').toString('base64')}\r\n`).write)[0]!;
  assert.equal(Buffer.from(p.lines[0]!, 'base64').toString(), 'Password:');
  assert.deepEqual(codes(s.feed(`${Buffer.from('pw').toString('base64')}\r\n`).write), [235]);
  s = mk();
  assert.deepEqual(codes(s.feed(`AUTH XOAUTH2 ${xoauth2Initial('ana@example.org', 'ya29.token')}\r\n`).write), [235]);
  s = mk();
  assert.deepEqual(codes(s.feed(`AUTH PLAIN =\r\n`).write), [501], 'an empty PLAIN response is not a login');
});

test('failed AUTH: wrong password, bad base64, cancel, XOAUTH2 error round trip, lockout after repeated failures', () => {
  const mk = () => {
    const { s } = mkServer({ auth: { mechanisms: ['PLAIN', 'LOGIN', 'XOAUTH2'], verify: (m, u, p) => u === 'ana' && p === 'pw', allowInsecure: true } });
    s.greeting();
    s.feed('EHLO c.example.org\r\n');
    return s;
  };
  let s = mk();
  const f = replies(s.feed(`AUTH PLAIN ${plainInitial('ana', 'nope')}\r\n`).write)[0]!;
  assert.deepEqual([f.code, f.enhanced], [535, '5.7.8']);
  assert.equal(s.authenticatedAs, undefined);
  assert.deepEqual(codes(s.feed('AUTH PLAIN !!!notbase64\r\n').write), [501]);
  s.feed('AUTH PLAIN\r\n');
  assert.deepEqual(codes(s.feed('*\r\n').write), [501], 'cancelled');
  assert.deepEqual(codes(s.feed('AUTH CRAM-MD5\r\n').write), [504]);
  assert.deepEqual(codes(s.feed(`AUTH PLAIN ${plainInitial('ana', 'pw', 'root')}\r\n`).write), [535], 'acting as someone else is refused');
  s = mk();
  const x = replies(s.feed(`AUTH XOAUTH2 ${xoauth2Initial('ana', 'bad')}\r\n`).write)[0]!;
  assert.equal(x.code, 334);
  assert.deepEqual(JSON.parse(Buffer.from(x.lines[0]!, 'base64').toString()), { status: '401', schemes: 'Bearer', scope: 'mail' });
  assert.deepEqual(codes(s.feed('\r\n').write), [535]);
  s = mk();
  const out = [1, 2, 3].map(() => s.feed(`AUTH PLAIN ${plainInitial('ana', 'guess')}\r\n`));
  assert.deepEqual([out[0]!.close, out[1]!.close, out[2]!.close, codes(out[2]!.write)], [false, false, true, [421]]);
});

test('AUTH needs encryption by default; mail can require TLS or a login', () => {
  const { s } = mkServer({ tls: true, requireTls: true, auth: { mechanisms: ['PLAIN'], verify: () => true } });
  s.greeting();
  s.feed('EHLO c.example.org\r\n');
  const r = replies(s.feed(`AUTH PLAIN ${plainInitial('a', 'b')}\r\n`).write)[0]!;
  assert.deepEqual([r.code, r.enhanced], [538, '5.7.11']);
  const m = replies(s.feed('MAIL FROM:<a@example.org>\r\n').write)[0]!;
  assert.deepEqual([m.code, m.enhanced], [530, '5.7.0']);
  s.feed('STARTTLS\r\n');
  s.tlsStarted();
  s.feed('EHLO c.example.org\r\n');
  assert.deepEqual(codes(s.feed('MAIL FROM:<a@example.org>\r\n').write), [250]);
  const need = mkServer({ requireAuth: true });
  need.s.greeting();
  need.s.feed('EHLO c.example.org\r\n');
  assert.deepEqual(codes(need.s.feed('MAIL FROM:<a@example.org>\r\n').write), [530]);
});

test('hostile input: too many errors, overlong lines, NUL bytes and recipient floods', () => {
  const { s } = mkServer({ maxErrors: 3, maxRecipients: 2 });
  s.greeting();
  s.feed('EHLO c.example.org\r\n');
  assert.deepEqual(codes(talk(s, 'MAIL FROM:<a@example.org>\r\n', 'RCPT TO:<b@example.org>\r\n', 'RCPT TO:<c@example.org>\r\n', 'RCPT TO:<d@example.org>\r\n').write), [250, 250, 250, 452]);
  const out = s.feed('BOGUS\r\nBOGUS\r\nBOGUS\r\nBOGUS\r\nNOOP\r\n');
  assert.deepEqual([codes(out.write), out.close], [[500, 500, 421], true], 'it hangs up on a client that keeps sending nonsense');
  const t = mkServer();
  t.s.greeting();
  const long = t.s.feed('A'.repeat(5000));
  assert.deepEqual([codes(long.write), long.close], [[500], true]);
  const n = mkServer();
  n.s.greeting();
  assert.deepEqual(codes(n.s.feed('NOOP\x00x\r\n').write), [501]);
});

test('callbacks can refuse a sender, a recipient or a message with their own reply', () => {
  const { s, got } = mkServer({
    onSender: (f) => (f === 'spam@bad.example' ? { code: 550, text: 'sender blocked', enhanced: '5.7.1' } : undefined),
    onRecipient: (t) => (t.startsWith('nobody@') ? { code: 550, text: 'no such user', enhanced: '5.1.1' } : t.startsWith('full@') ? { code: 452, text: 'mailbox full', enhanced: '4.2.2' } : undefined),
    onMessage: (env, body) => (body.toString().includes('VIRUS') ? { code: 554, text: 'content rejected', enhanced: '5.7.1' } : undefined),
  });
  s.greeting();
  s.feed('EHLO c.example.org\r\n');
  const a = replies(s.feed('MAIL FROM:<spam@bad.example>\r\n').write)[0]!;
  assert.deepEqual([a.code, a.enhanced, a.lines], [550, '5.7.1', ['sender blocked']]);
  s.feed('MAIL FROM:<ok@example.org>\r\n');
  assert.deepEqual(replies(s.feed('RCPT TO:<nobody@example.org>\r\n').write)[0]!.enhanced, '5.1.1');
  assert.deepEqual(codes(s.feed('RCPT TO:<full@example.org>\r\n').write), [452]);
  assert.deepEqual(codes(talk(s, 'RCPT TO:<real@example.org>\r\n', 'DATA\r\n', 'a VIRUS\r\n.\r\n').write), [250, 354, 554]);
  void got;
});

test('the pipelining rules: which commands must end a group', () => {
  assert.deepEqual(['MAIL', 'RCPT', 'RSET'].map(endsGroup), [false, false, false]);
  assert.deepEqual(['EHLO', 'DATA', 'QUIT', 'NOOP', 'VRFY', 'STARTTLS', 'AUTH', 'ehlo'].map(endsGroup), [true, true, true, true, true, true, true, true]);
  const cmds = ['EHLO x', 'MAIL FROM:<a@b.c>', 'RCPT TO:<d@e.f>', 'RCPT TO:<g@h.i>', 'DATA', 'QUIT'];
  assert.deepEqual(pipelineGroups(cmds, true), [['EHLO x'], ['MAIL FROM:<a@b.c>', 'RCPT TO:<d@e.f>', 'RCPT TO:<g@h.i>', 'DATA'], ['QUIT']]);
  assert.deepEqual(pipelineGroups(cmds, false).length, 6);
  assert.deepEqual(pipelineGroups(['MAIL FROM:<a@b.c>', 'RCPT TO:<d@e.f>'], true), [['MAIL FROM:<a@b.c>', 'RCPT TO:<d@e.f>']]);
});

test('SASL strings: PLAIN and XOAUTH2 round trip, and damage is refused', () => {
  assert.deepEqual(parsePlain(plainInitial('ana', 'päss', 'zed')), { authzid: 'zed', user: 'ana', pass: 'päss' });
  assert.equal(plainInitial('tim', 'tanstaaftanstaaf'), Buffer.from('\0tim\0tanstaaftanstaaf').toString('base64'), 'RFC 4616 example');
  assert.deepEqual(parseXoauth2(xoauth2Initial('someuser@example.com', 'ya29.vF9')), { user: 'someuser@example.com', token: 'ya29.vF9' });
  assert.equal(xoauth2Initial('someuser@example.com', 'ya29.vF9'), Buffer.from('user=someuser@example.com\x01auth=Bearer ya29.vF9\x01\x01').toString('base64'));
  assert.throws(() => parsePlain(Buffer.from('only\0two').toString('base64')), /NUL/);
  assert.throws(() => parsePlain('@@@'), /base64/);
  assert.throws(() => parseXoauth2(Buffer.from('user=a').toString('base64')), /XOAUTH2/);
});

test('prepareBody: CRLF everywhere, dots protected, end marker added', () => {
  assert.equal(prepareBody('a\nb\r\n.c\n.\n').toString(), 'a\r\nb\r\n..c\r\n..\r\n.\r\n');
  assert.equal(prepareBody('no newline at end').toString(), 'no newline at end\r\n.\r\n');
  assert.equal(prepareBody('.start').toString(), '..start\r\n.\r\n');
  assert.equal(prepareBody('').toString(), '.\r\n');
  assert.deepEqual([...prepareBody(Buffer.from([0x68, 0xe9, 0x0a]))], [0x68, 0xe9, 0x0d, 0x0a, 0x2e, 0x0d, 0x0a], 'bytes above 127 pass through unchanged');
});

const MSG = { from: 'ana@example.org', to: ['ben@example.net', 'cy@example.net'], body: 'Subject: Hi\r\n\r\n.dot first\r\nBye\r\n' };

test('client and server together: STARTTLS, PLAIN login, pipelined send, and the message arrives intact', () => {
  const { s, got } = mkServer({ tls: true, auth: { mechanisms: ['PLAIN', 'LOGIN'], verify: (m, u, p) => u === 'ana' && p === 'pw' } });
  const { result, wire } = run(s, { ehlo: 'client.example.org', message: MSG, auth: { user: 'ana', pass: 'pw' } });
  assert.equal(result?.ok, true);
  assert.deepEqual(result!.ok && result.accepted, ['ben@example.net', 'cy@example.net']);
  assert.equal(got.length, 1);
  assert.equal(got[0]!.body, MSG.body);
  assert.deepEqual([got[0]!.env.tls, got[0]!.env.authenticatedAs, got[0]!.env.from], [true, 'ana', 'ana@example.org']);
  const sent = wire.filter((w) => w.startsWith('C:')).join('');
  assert.match(sent, /MAIL FROM:<ana@example.org> SIZE=\d+\r\nRCPT TO:<ben@example.net>\r\nRCPT TO:<cy@example.net>\r\n/, 'MAIL and the RCPTs went in one packet');
  assert.ok(sent.indexOf('STARTTLS') < sent.indexOf('AUTH PLAIN'), 'the password is sent only after TLS');
});

test('client: without pipelining, with LOGIN, and with XOAUTH2 chosen when a token is given', () => {
  const verify = (m: string, u: string, p: string) => (m === 'XOAUTH2' ? p === 'tok' : p === 'pw');
  let a = mkServer({ tls: true, auth: { mechanisms: ['LOGIN'], verify } });
  let r = run(a.s, { ehlo: 'c.example.org', message: MSG, auth: { user: 'ana', pass: 'pw' }, pipelining: false });
  assert.equal(r.result?.ok, true);
  assert.equal(r.wire.filter((w) => w.startsWith('C:') && /MAIL FROM/.test(w) && /RCPT/.test(w)).length, 0, 'one command at a time');
  assert.equal(a.got.length, 1);
  a = mkServer({ tls: true, auth: { mechanisms: ['PLAIN', 'XOAUTH2'], verify } });
  r = run(a.s, { ehlo: 'c.example.org', message: MSG, auth: { user: 'ana', pass: 'pw', token: 'tok' } });
  assert.equal(r.result?.ok, true);
  assert.match(r.wire.join(''), /AUTH XOAUTH2 /);
});

test('client: a bad token ends in a failure after the error round trip; a bad password too', () => {
  const a = mkServer({ tls: true, auth: { mechanisms: ['XOAUTH2'], verify: () => false } });
  const r = run(a.s, { ehlo: 'c.example.org', message: MSG, auth: { user: 'ana', token: 'expired' } });
  assert.deepEqual(r.result, { ok: false, stage: 'auth', code: 535, text: 'authentication failed', temporary: false });
  assert.equal(a.got.length, 0);
  const b = mkServer({ tls: true, auth: { mechanisms: ['PLAIN'], verify: () => false } });
  assert.equal((run(b.s, { ehlo: 'c.example.org', message: MSG, auth: { user: 'ana', pass: 'x' } }).result as { code: number }).code, 535);
});

test('client: encryption is required by default, and credentials never go out in the clear', () => {
  const plain = mkServer({ auth: { mechanisms: ['PLAIN'], verify: () => true, allowInsecure: true } });
  const r = run(plain.s, { ehlo: 'c.example.org', message: MSG });
  assert.deepEqual(r.result, { ok: false, stage: 'starttls', code: 0, text: 'the server does not offer STARTTLS and encryption is required', temporary: false });
  const o = run(mkServer({ auth: { mechanisms: ['PLAIN'], verify: () => true, allowInsecure: true } }).s, { ehlo: 'c.example.org', message: MSG, tls: 'opportunistic', auth: { user: 'a', pass: 'b' } });
  assert.equal((o.result as { stage: string }).stage, 'auth');
  assert.match((o.result as { text: string }).text, /not sent over an unencrypted/);
  assert.ok(!o.wire.filter((w) => w.startsWith('C:')).join('').includes('AUTH'), 'no AUTH command was sent');
  const ok = mkServer();
  assert.equal(run(ok.s, { ehlo: 'c.example.org', message: MSG, tls: 'none' }).result?.ok, true);
  assert.equal(ok.got.length, 1);
  const implicit = mkServer({ auth: { mechanisms: ['PLAIN'], verify: () => true, allowInsecure: true } });
  implicit.s.tlsStarted();
  assert.equal(run(implicit.s, { ehlo: 'c.example.org', message: MSG, alreadyTls: true, auth: { user: 'a', pass: 'b' } }).result?.ok, true);
});

test('client: some recipients refused, all refused, sender refused, and message refused after DATA', () => {
  const partial = mkServer({ tls: false, onRecipient: (t) => (t.startsWith('ben@') ? { code: 550, text: 'no such user', enhanced: '5.1.1' } : undefined) });
  const r = run(partial.s, { ehlo: 'c.example.org', message: MSG, tls: 'none' });
  assert.deepEqual(r.result?.ok && [r.result.accepted, r.result.rejected], [['cy@example.net'], [{ to: 'ben@example.net', code: 550, text: 'no such user' }]]);
  assert.deepEqual(partial.got[0]!.env.to, ['cy@example.net']);
  const none = mkServer({ onRecipient: () => ({ code: 550, text: 'no', enhanced: '5.1.1' }) });
  assert.deepEqual(run(none.s, { ehlo: 'c.example.org', message: MSG, tls: 'none', pipelining: false }).result, { ok: false, stage: 'rcpt', code: 550, text: 'no', temporary: false });
  assert.deepEqual(run(mkServer({ onRecipient: () => ({ code: 550, text: 'no', enhanced: '5.1.1' }) }).s, { ehlo: 'c.example.org', message: MSG, tls: 'none' }).result, { ok: false, stage: 'rcpt', code: 550, text: 'no', temporary: false });
  const sender = mkServer({ onSender: () => ({ code: 451, text: 'try later', enhanced: '4.3.0' }) });
  assert.deepEqual(run(sender.s, { ehlo: 'c.example.org', message: MSG, tls: 'none' }).result, { ok: false, stage: 'mail', code: 451, text: 'try later', temporary: true });
  const content = mkServer({ onMessage: () => ({ code: 554, text: 'rejected', enhanced: '5.7.1' }) });
  assert.deepEqual(run(content.s, { ehlo: 'c.example.org', message: MSG, tls: 'none' }).result, { ok: false, stage: 'body', code: 554, text: 'rejected', temporary: false });
});

test('client checks the server\'s limits before sending: SIZE, 8BITMIME, SMTPUTF8, and bad addresses', () => {
  const small = run(mkServer({ maxSize: 20 }).s, { ehlo: 'c.example.org', message: MSG, tls: 'none' });
  assert.match((small.result as { text: string }).text, /the message is \d+ bytes; the server accepts 20/);
  const eight = { ...MSG, body: Buffer.from([0x68, 0xe9, 0x0a]) };
  const srv = mkServer();
  const ok = run(srv.s, { ehlo: 'c.example.org', message: eight, tls: 'none' });
  assert.equal(ok.result?.ok, true);
  assert.match(ok.wire.join(''), /BODY=8BITMIME/);
  assert.deepEqual([...Buffer.from(srv.got[0]!.body, 'latin1')], [0x68, 0xe9, 0x0d, 0x0a]);
  assert.equal(srv.got[0]!.env.body7bit, false);
  const bad = run(mkServer().s, { ehlo: 'c.example.org', message: { ...MSG, to: ['a@b.c>\r\nRCPT TO:<evil@x.y'] }, tls: 'none' });
  assert.match((bad.result as { text: string }).text, /cannot be sent/);
  assert.match((run(mkServer().s, { ehlo: 'c.example.org', message: { ...MSG, to: [] }, tls: 'none' }).result as { text: string }).text, /no recipient/);
  const utf8 = mkServer();
  const u = run(utf8.s, { ehlo: 'c.example.org', message: { ...MSG, to: ['josé@example.net'] }, tls: 'none' });
  assert.equal(u.result?.ok, true);
  assert.match(u.wire.join(''), /SMTPUTF8/);
  assert.equal(utf8.got[0]!.env.smtputf8, true);
});

test('client: a server that refuses the greeting ends the session with its reply', () => {
  const c = new ClientSession({ ehlo: 'c.example.org', message: MSG });
  const step = c.receive({ code: 554, lines: ['no service here'] });
  assert.deepEqual(step.done, { ok: false, stage: 'greeting', code: 554, text: 'no service here', temporary: false });
  const busy = new ClientSession({ ehlo: 'c.example.org', message: MSG });
  assert.equal(busy.receive({ code: 421, lines: ['busy'] }).done?.ok === false && busy.final?.ok === false ? 'temporary' : '', 'temporary');
  assert.equal((busy.final as { temporary: boolean }).temporary, true);
});

// ---------------------------------------------------------------- exact dialogues

const b64 = (t: string) => Buffer.from(t).toString('base64');
const dialogues: [string, Partial<ServerOptions>, [string, string][]][] = [
  [
    "before the hello",
    {},
    [
      ["MAIL FROM:<a@b.c>", "503 5.5.1 send EHLO or HELO first\r\n"],
      ["RCPT TO:<a@b.c>", "503 5.5.1 send EHLO or HELO first\r\n"],
      ["DATA", "503 5.5.1 send EHLO or HELO first\r\n"],
      ["AUTH PLAIN", "503 5.5.1 send EHLO first\r\n"],
      ["RSET", "250 2.0.0 OK\r\n"],
      ["NOOP", "250 2.0.0 OK\r\n"],
      ["HELP", "214 2.0.0 see RFC 5321\r\n"],
      ["VRFY a", "252 2.5.0 cannot verify, will accept and attempt delivery\r\n"],
      ["EXPN l", "252 2.5.0 cannot verify, will accept and attempt delivery\r\n"],
      ["FROB", "500 5.5.2 command \"FROB\" not recognised\r\n"],
      ["QUIT x", "501 5.5.4 QUIT takes no argument\r\n"],
      ["QUIT", "221 2.0.0 bye\r\n<CLOSE>"],
      ["NOOP", "<CLOSE>"],
    ],
  ],
  [
    "hello and order",
    {},
    [
      ["HELO c.example", "250 mx.example.org\r\n"],
      ["EHLO c.example", "250-mx.example.org greets c.example\r\n250-PIPELINING\r\n250-SIZE 10485760\r\n250-8BITMIME\r\n250-SMTPUTF8\r\n250 ENHANCEDSTATUSCODES\r\n"],
      ["RCPT TO:<x@y.z>", "503 5.5.1 send MAIL first\r\n"],
      ["DATA", "503 5.5.1 send MAIL and RCPT first\r\n"],
      ["MAIL FROM:<a@b.c>", "250 2.1.0 sender OK\r\n"],
      ["MAIL FROM:<a@b.c>", "503 5.5.1 a mail transaction is already open\r\n"],
      ["DATA", "554 5.5.1 no valid recipients\r\n"],
      ["RCPT TO:<x@y.z>", "250 2.1.5 recipient OK\r\n"],
      ["AUTH PLAIN", "502 5.5.1 AUTH is not available\r\n"],
      ["RSET", "250 2.0.0 OK\r\n"],
      ["DATA", "503 5.5.1 send MAIL and RCPT first\r\n"],
    ],
  ],
  [
    "MAIL and RCPT parameters",
    { maxSize: 1000 },
    [
      ["EHLO c.example", "250-mx.example.org greets c.example\r\n250-PIPELINING\r\n250-SIZE 1000\r\n250-8BITMIME\r\n250-SMTPUTF8\r\n250 ENHANCEDSTATUSCODES\r\n"],
      ["MAIL FROM:<a@b.c> FOO=1", "555 5.5.4 FOO is not supported\r\n"],
      ["MAIL FROM:<a@b.c> SIZE=abc", "501 5.5.4 SIZE must be a number\r\n"],
      ["MAIL FROM:<a@b.c> SIZE=1001", "552 5.3.4 message size exceeds the limit of 1000\r\n"],
      ["MAIL FROM:<a@b.c> SIZE=1000", "250 2.1.0 sender OK\r\n"],
      ["RSET", "250 2.0.0 OK\r\n"],
      ["MAIL FROM:<a@b.c> BODY=9BIT", "501 5.5.4 BODY must be 7BIT or 8BITMIME\r\n"],
      ["MAIL FROM:<a@b.c> BODY=7bit", "250 2.1.0 sender OK\r\n"],
      ["RSET", "250 2.0.0 OK\r\n"],
      ["MAIL FROM:<a@b.c> SMTPUTF8=1", "501 5.5.4 SMTPUTF8 takes no value\r\n"],
      ["MAIL FROM:<a@b.c> SMTPUTF8", "250 2.1.0 sender OK\r\n"],
      ["RCPT TO:<x@y.z> FOO=1", "555 5.5.4 FOO is not supported\r\n"],
      ["RCPT TO:<x@y.z> NOTIFY=NEVER", "250 2.1.5 recipient OK\r\n"],
      ["RCPT TO:<x@y.z> ORCPT=rfc822;x@y.z", "250 2.1.5 recipient OK\r\n"],
      ["MAIL FROM:<a@b.c> SIZE=1234567890123", "503 5.5.1 a mail transaction is already open\r\n"],
    ],
  ],
  [
    "callbacks answer with their own words",
    { maxRecipients: 2, onSender: (f) => (f === 'bad@b.c' ? { code: 550, text: 'no way', enhanced: '5.7.1' } : f === 'later@b.c' ? { code: 451, text: 'later' } : f === 'hard@b.c' ? { code: 550, text: 'hard' } : f === 'ok@b.c' ? { code: 250, text: 'fine' } : undefined), onRecipient: (t) => (t === 'no@y.z' ? { code: 550, text: 'no such' } : t === 'ok@y.z' ? { code: 250, text: 'fine' } : undefined) },
    [
      ["EHLO c.example", "250-mx.example.org greets c.example\r\n250-PIPELINING\r\n250-SIZE 10485760\r\n250-8BITMIME\r\n250-SMTPUTF8\r\n250 ENHANCEDSTATUSCODES\r\n"],
      ["MAIL FROM:<bad@b.c>", "550 5.7.1 no way\r\n"],
      ["MAIL FROM:<later@b.c>", "451 4.0.0 later\r\n"],
      ["MAIL FROM:<hard@b.c>", "550 5.0.0 hard\r\n"],
      ["MAIL FROM:<ok@b.c>", "250 2.1.0 sender OK\r\n"],
      ["RCPT TO:<no@y.z>", "550 5.0.0 no such\r\n"],
      ["RCPT TO:<ok@y.z>", "250 2.1.5 recipient OK\r\n"],
      ["RCPT TO:<b@y.z>", "250 2.1.5 recipient OK\r\n"],
      ["RCPT TO:<c@y.z>", "452 4.5.3 too many recipients\r\n"],
    ],
  ],
  [
    "TLS and login requirements",
    { requireTls: true, requireAuth: true, tls: true },
    [
      ["EHLO c.example", "250-mx.example.org greets c.example\r\n250-PIPELINING\r\n250-SIZE 10485760\r\n250-8BITMIME\r\n250-SMTPUTF8\r\n250-ENHANCEDSTATUSCODES\r\n250 STARTTLS\r\n"],
      ["MAIL FROM:<a@b.c>", "530 5.7.0 must issue STARTTLS first\r\n"],
      ["STARTTLS x", "501 5.5.4 STARTTLS takes no argument\r\n"],
      ["STARTTLS", "220 2.0.0 ready to start TLS\r\n<TLS>"],
    ],
  ],
  [
    "login requirement without TLS requirement",
    { requireAuth: true },
    [
      ["EHLO c.example", "250-mx.example.org greets c.example\r\n250-PIPELINING\r\n250-SIZE 10485760\r\n250-8BITMIME\r\n250-SMTPUTF8\r\n250 ENHANCEDSTATUSCODES\r\n"],
      ["MAIL FROM:<a@b.c>", "530 5.7.0 authentication required\r\n"],
    ],
  ],
  [
    "no STARTTLS, no AUTH configured",
    {},
    [
      ["EHLO c.example", "250-mx.example.org greets c.example\r\n250-PIPELINING\r\n250-SIZE 10485760\r\n250-8BITMIME\r\n250-SMTPUTF8\r\n250 ENHANCEDSTATUSCODES\r\n"],
      ["STARTTLS", "502 5.5.1 STARTTLS is not available\r\n"],
      ["AUTH PLAIN", "502 5.5.1 AUTH is not available\r\n"],
    ],
  ],
  [
    "AUTH is refused in the clear by default",
    { auth: { mechanisms: ['PLAIN'], verify: () => true } },
    [
      ["EHLO c.example", "250-mx.example.org greets c.example\r\n250-PIPELINING\r\n250-SIZE 10485760\r\n250-8BITMIME\r\n250-SMTPUTF8\r\n250 ENHANCEDSTATUSCODES\r\n"],
      ["AUTH PLAIN AGEAYg==", "538 5.7.11 encryption required for requested authentication mechanism\r\n"],
    ],
  ],
  [
    "AUTH mechanism not offered",
    { auth: { allowInsecure: true, mechanisms: ['PLAIN'], verify: () => true } },
    [
      ["EHLO c.example", "250-mx.example.org greets c.example\r\n250-PIPELINING\r\n250-SIZE 10485760\r\n250-8BITMIME\r\n250-SMTPUTF8\r\n250-ENHANCEDSTATUSCODES\r\n250 AUTH PLAIN\r\n"],
      ["AUTH CRAM-MD5", "504 5.5.4 unrecognized authentication type\r\n"],
      ["AUTH", "501 5.5.4 AUTH is written AUTH mechanism [initial-response]\r\n"],
      ["AUTH A B C", "501 5.5.4 AUTH is written AUTH mechanism [initial-response]\r\n"],
    ],
  ],
  [
    "PLAIN with an initial response, then everything else is refused",
    { auth: { allowInsecure: true, mechanisms: ['PLAIN', 'LOGIN', 'XOAUTH2'], verify: (m, u, p) => u === 'ana' && (m === 'XOAUTH2' ? p === 'tok' : p === 'pw') } },
    [
      ["EHLO c.example", "250-mx.example.org greets c.example\r\n250-PIPELINING\r\n250-SIZE 10485760\r\n250-8BITMIME\r\n250-SMTPUTF8\r\n250-ENHANCEDSTATUSCODES\r\n250 AUTH PLAIN LOGIN XOAUTH2\r\n"],
      ["AUTH PLAIN AGFuYQBwdw==", "235 2.7.0 authentication successful\r\n"],
      ["AUTH PLAIN =", "503 5.5.1 already authenticated\r\n"],
      ["MAIL FROM:<a@b.c>", "250 2.1.0 sender OK\r\n"],
      ["AUTH LOGIN", "503 5.5.1 already authenticated\r\n"],
      ["RSET", "250 2.0.0 OK\r\n"],
      ["EHLO c.example", "250-mx.example.org greets c.example\r\n250-PIPELINING\r\n250-SIZE 10485760\r\n250-8BITMIME\r\n250-SMTPUTF8\r\n250 ENHANCEDSTATUSCODES\r\n"],
    ],
  ],
  [
    "PLAIN asked for step by step",
    { auth: { allowInsecure: true, mechanisms: ['PLAIN', 'LOGIN', 'XOAUTH2'], verify: (m, u, p) => u === 'ana' && (m === 'XOAUTH2' ? p === 'tok' : p === 'pw') } },
    [
      ["EHLO c.example", "250-mx.example.org greets c.example\r\n250-PIPELINING\r\n250-SIZE 10485760\r\n250-8BITMIME\r\n250-SMTPUTF8\r\n250-ENHANCEDSTATUSCODES\r\n250 AUTH PLAIN LOGIN XOAUTH2\r\n"],
      ["AUTH PLAIN", "334 \r\n"],
      ["AGFuYQBwdw==", "235 2.7.0 authentication successful\r\n"],
    ],
  ],
  [
    "PLAIN cancelled and garbled",
    { auth: { allowInsecure: true, mechanisms: ['PLAIN', 'LOGIN', 'XOAUTH2'], verify: (m, u, p) => u === 'ana' && (m === 'XOAUTH2' ? p === 'tok' : p === 'pw') } },
    [
      ["EHLO c.example", "250-mx.example.org greets c.example\r\n250-PIPELINING\r\n250-SIZE 10485760\r\n250-8BITMIME\r\n250-SMTPUTF8\r\n250-ENHANCEDSTATUSCODES\r\n250 AUTH PLAIN LOGIN XOAUTH2\r\n"],
      ["AUTH PLAIN", "334 \r\n"],
      ["*", "501 5.0.0 authentication cancelled\r\n"],
      ["AUTH PLAIN", "334 \r\n"],
      ["xx", "501 5.5.2 cannot decode the response\r\n"],
      ["AUTH PLAIN *", "501 5.0.0 authentication cancelled\r\n"],
      ["AUTH PLAIN b25seS1vbmUtcGFydA==", "501 5.5.2 cannot decode the response\r\n"],
      ["AUTH PLAIN AABwdw==", "501 5.5.2 cannot decode the response\r\n"],
    ],
  ],
  [
    "PLAIN with a wrong password or another authorisation identity",
    { auth: { allowInsecure: true, mechanisms: ['PLAIN', 'LOGIN', 'XOAUTH2'], verify: (m, u, p) => u === 'ana' && (m === 'XOAUTH2' ? p === 'tok' : p === 'pw') } },
    [
      ["EHLO c.example", "250-mx.example.org greets c.example\r\n250-PIPELINING\r\n250-SIZE 10485760\r\n250-8BITMIME\r\n250-SMTPUTF8\r\n250-ENHANCEDSTATUSCODES\r\n250 AUTH PLAIN LOGIN XOAUTH2\r\n"],
      ["AUTH PLAIN AGFuYQBiYWQ=", "535 5.7.8 authentication credentials invalid\r\n"],
      ["AUTH PLAIN cm9vdABhbmEAcHc=", "535 5.7.8 authorization identity not permitted\r\n"],
      ["AUTH PLAIN YW5hAGFuYQBwdw==", "235 2.7.0 authentication successful\r\n"],
    ],
  ],
  [
    "LOGIN in steps",
    { auth: { allowInsecure: true, mechanisms: ['PLAIN', 'LOGIN', 'XOAUTH2'], verify: (m, u, p) => u === 'ana' && (m === 'XOAUTH2' ? p === 'tok' : p === 'pw') } },
    [
      ["EHLO c.example", "250-mx.example.org greets c.example\r\n250-PIPELINING\r\n250-SIZE 10485760\r\n250-8BITMIME\r\n250-SMTPUTF8\r\n250-ENHANCEDSTATUSCODES\r\n250 AUTH PLAIN LOGIN XOAUTH2\r\n"],
      ["AUTH LOGIN", "334 VXNlcm5hbWU6\r\n"],
      ["YW5h", "334 UGFzc3dvcmQ6\r\n"],
      ["cHc=", "235 2.7.0 authentication successful\r\n"],
    ],
  ],
  [
    "LOGIN with an initial response",
    { auth: { allowInsecure: true, mechanisms: ['PLAIN', 'LOGIN', 'XOAUTH2'], verify: (m, u, p) => u === 'ana' && (m === 'XOAUTH2' ? p === 'tok' : p === 'pw') } },
    [
      ["EHLO c.example", "250-mx.example.org greets c.example\r\n250-PIPELINING\r\n250-SIZE 10485760\r\n250-8BITMIME\r\n250-SMTPUTF8\r\n250-ENHANCEDSTATUSCODES\r\n250 AUTH PLAIN LOGIN XOAUTH2\r\n"],
      ["AUTH LOGIN YW5h", "334 UGFzc3dvcmQ6\r\n"],
      ["YmFk", "535 5.7.8 authentication credentials invalid\r\n"],
      ["AUTH LOGIN YW5h", "334 UGFzc3dvcmQ6\r\n"],
      ["cHc=", "235 2.7.0 authentication successful\r\n"],
    ],
  ],
  [
    "LOGIN cancelled or garbled at each step",
    { auth: { allowInsecure: true, mechanisms: ['PLAIN', 'LOGIN', 'XOAUTH2'], verify: (m, u, p) => u === 'ana' && (m === 'XOAUTH2' ? p === 'tok' : p === 'pw') } },
    [
      ["EHLO c.example", "250-mx.example.org greets c.example\r\n250-PIPELINING\r\n250-SIZE 10485760\r\n250-8BITMIME\r\n250-SMTPUTF8\r\n250-ENHANCEDSTATUSCODES\r\n250 AUTH PLAIN LOGIN XOAUTH2\r\n"],
      ["AUTH LOGIN", "334 VXNlcm5hbWU6\r\n"],
      ["*", "501 5.0.0 authentication cancelled\r\n"],
      ["AUTH LOGIN", "334 VXNlcm5hbWU6\r\n"],
      ["!!", "501 5.5.2 cannot decode the response\r\n"],
      ["AUTH LOGIN", "334 VXNlcm5hbWU6\r\n"],
      ["YW5h", "334 UGFzc3dvcmQ6\r\n"],
      ["*", "501 5.0.0 authentication cancelled\r\n"],
      ["AUTH LOGIN", "334 VXNlcm5hbWU6\r\n"],
      ["YW5h", "334 UGFzc3dvcmQ6\r\n"],
      ["!!", "501 5.5.2 cannot decode the response\r\n"],
      ["AUTH LOGIN *", "501 5.0.0 authentication cancelled\r\n"],
      ["AUTH LOGIN !!", "501 5.5.2 cannot decode the response\r\n"],
    ],
  ],
  [
    "XOAUTH2 failure runs the error round trip",
    { maxAuthFailures: 5, auth: { allowInsecure: true, mechanisms: ['PLAIN', 'LOGIN', 'XOAUTH2'], verify: (m, u, p) => u === 'ana' && (m === 'XOAUTH2' ? p === 'tok' : p === 'pw') } },
    [
      ["EHLO c.example", "250-mx.example.org greets c.example\r\n250-PIPELINING\r\n250-SIZE 10485760\r\n250-8BITMIME\r\n250-SMTPUTF8\r\n250-ENHANCEDSTATUSCODES\r\n250 AUTH PLAIN LOGIN XOAUTH2\r\n"],
      ["AUTH XOAUTH2 dXNlcj1hbmEBYXV0aD1CZWFyZXIgYmFkAQE=", "334 eyJzdGF0dXMiOiI0MDEiLCJzY2hlbWVzIjoiQmVhcmVyIiwic2NvcGUiOiJtYWlsIn0=\r\n"],
      ["", "535 5.7.8 authentication failed\r\n"],
      ["AUTH XOAUTH2", "334 \r\n"],
      ["dXNlcj1hbmEBYXV0aD1CZWFyZXIgdG9rAQE=", "235 2.7.0 authentication successful\r\n"],
    ],
  ],
  [
    "XOAUTH2 garbled",
    { auth: { allowInsecure: true, mechanisms: ['PLAIN', 'LOGIN', 'XOAUTH2'], verify: (m, u, p) => u === 'ana' && (m === 'XOAUTH2' ? p === 'tok' : p === 'pw') } },
    [
      ["EHLO c.example", "250-mx.example.org greets c.example\r\n250-PIPELINING\r\n250-SIZE 10485760\r\n250-8BITMIME\r\n250-SMTPUTF8\r\n250-ENHANCEDSTATUSCODES\r\n250 AUTH PLAIN LOGIN XOAUTH2\r\n"],
      ["AUTH XOAUTH2 bm9uc2Vuc2U=", "501 5.5.2 cannot decode the response\r\n"],
    ],
  ],
  [
    "too many errors closes",
    { maxErrors: 2 },
    [
      ["FROB", "500 5.5.2 command \"FROB\" not recognised\r\n"],
      ["FROB", "500 5.5.2 command \"FROB\" not recognised\r\n"],
      ["FROB", "421 4.7.0 too many errors, closing\r\n<CLOSE>"],
      ["FROB", "<CLOSE>"],
    ],
  ],
  [
    "too many failed logins closes",
    { maxAuthFailures: 2, auth: { allowInsecure: true, mechanisms: ['PLAIN', 'LOGIN', 'XOAUTH2'], verify: (m, u, p) => u === 'ana' && (m === 'XOAUTH2' ? p === 'tok' : p === 'pw') } },
    [
      ["EHLO c.example", "250-mx.example.org greets c.example\r\n250-PIPELINING\r\n250-SIZE 10485760\r\n250-8BITMIME\r\n250-SMTPUTF8\r\n250-ENHANCEDSTATUSCODES\r\n250 AUTH PLAIN LOGIN XOAUTH2\r\n"],
      ["AUTH PLAIN AGEAYg==", "535 5.7.8 authentication credentials invalid\r\n"],
      ["AUTH PLAIN AGEAYg==", "421 4.7.0 too many failed logins, closing\r\n<CLOSE>"],
      ["AUTH PLAIN AGFuYQBwdw==", "<CLOSE>"],
    ],
  ],
  [
    "a good login resets the count",
    { maxAuthFailures: 2, auth: { allowInsecure: true, mechanisms: ['PLAIN', 'LOGIN', 'XOAUTH2'], verify: (m, u, p) => u === 'ana' && (m === 'XOAUTH2' ? p === 'tok' : p === 'pw') } },
    [
      ["EHLO c.example", "250-mx.example.org greets c.example\r\n250-PIPELINING\r\n250-SIZE 10485760\r\n250-8BITMIME\r\n250-SMTPUTF8\r\n250-ENHANCEDSTATUSCODES\r\n250 AUTH PLAIN LOGIN XOAUTH2\r\n"],
      ["AUTH PLAIN AGEAYg==", "535 5.7.8 authentication credentials invalid\r\n"],
      ["AUTH PLAIN AGFuYQBwdw==", "235 2.7.0 authentication successful\r\n"],
    ],
  ],
];

for (const [name, options, script] of dialogues) {
  test(`dialogue: ${name}`, () => {
    const s = new ServerSession({ hostname: 'mx.example.org', onMessage: () => {}, ...options });
    assert.equal(s.greeting(), '220 mx.example.org ESMTP ready\r\n');
    for (const [line, expected] of script) {
      const out = s.feed(`${line}\r\n`);
      assert.equal(out.write + (out.close ? '<CLOSE>' : '') + (out.startTls ? '<TLS>' : ''), expected, `after ${JSON.stringify(line)}`);
    }
  });
}

// ---------------------------------------------------------------- replies, in detail

test('reply codes are classified at their exact boundaries', () => {
  assert.deepEqual([299, 300, 399, 400, 499, 500, 599].map(classify), ['positive', 'intermediate', 'intermediate', 'transient', 'transient', 'permanent', 'permanent']);
});

test('formatReply: only 200 to 599, an enhanced code only in its three-part form, and no line break or NUL in any line', () => {
  assert.equal(formatReply(200, 'x'), '200 x\r\n');
  assert.equal(formatReply(599, 'x'), '599 x\r\n');
  assert.throws(() => formatReply(199, 'x'), /^ProtocolError: 199 is not a reply code$|199 is not a reply code/);
  assert.throws(() => formatReply(600, 'x'), /600 is not a reply code/);
  assert.throws(() => formatReply(250.5, 'x'), /is not a reply code/);
  assert.equal(formatReply(250, 'x', '2.10.100'), '250 2.10.100 x\r\n');
  for (const e of ['3.1.1', '2.1', '2.1.1.1', 'x2.1.1', '2.1.1x', '2.1234.1', '2.1.1234', '2.a.1', '']) assert.throws(() => formatReply(250, 'x', e), new RegExp(`${e.replace(/\./g, '\\.')} is not an enhanced status code`), e);
  assert.equal(formatReply(250, 'a\nb'), '250-a\r\n250 b\r\n', 'a string with a newline is several lines');
  assert.equal(formatReply(250, ['a', 'b'], '2.0.0'), '250-2.0.0 a\r\n250 b\r\n', 'the enhanced code leads the first line only');
  for (const bad of [['ok', 'bad\r'], ['ok', 'bad\n'], ['ok', 'bad\0'], ['bad\0', 'ok'], ['a\rb']]) assert.throws(() => formatReply(250, bad), /reply text may not hold line breaks or NUL/);
});

test('ReplyParser: enhanced codes are read only at the start of the first line and only in their proper form', () => {
  const one = (t: string) => new ReplyParser().push(t)[0]!;
  assert.deepEqual(one('250 2.1.5 ok\r\n'), { code: 250, enhanced: '2.1.5', lines: ['ok'] });
  assert.deepEqual(one('250 2.1.5\r\n'), { code: 250, enhanced: '2.1.5', lines: [''] }, 'a code with no text after it');
  assert.deepEqual(one('250 2.10.100 ok\r\n'), { code: 250, enhanced: '2.10.100', lines: ['ok'] });
  assert.deepEqual(one('550 5.7.1 a\r\n'), { code: 550, enhanced: '5.7.1', lines: ['a'] });
  assert.deepEqual(one('450 4.2.2 a\r\n'), { code: 450, enhanced: '4.2.2', lines: ['a'] });
  assert.deepEqual(one('250 see 5.7.1 here\r\n'), { code: 250, lines: ['see 5.7.1 here'] });
  assert.deepEqual(one('250 x2.1.5 ok\r\n'), { code: 250, lines: ['x2.1.5 ok'] });
  assert.deepEqual(one('250 3.1.1 ok\r\n'), { code: 250, lines: ['3.1.1 ok'] }, 'only 2, 4 and 5 are class digits');
  assert.deepEqual(one('250 2.1.5ok\r\n'), { code: 250, lines: ['2.1.5ok'] });
  assert.deepEqual(one('250 2.1234.5 ok\r\n'), { code: 250, lines: ['2.1234.5 ok'] });
  assert.deepEqual(one('250-2.0.0 first\r\n250 second\r\n'), { code: 250, enhanced: '2.0.0', lines: ['first', 'second'] });
});

test('ReplyParser: Buffers are read as latin1, bare LF ends a line, CR must be at the end, and the limits are exact', () => {
  assert.deepEqual(new ReplyParser().push(Buffer.from([0x32, 0x35, 0x30, 0x20, 0xe9, 0x0d, 0x0a])), [{ code: 250, lines: ['é'] }]);
  assert.deepEqual(new ReplyParser().push('250 bare\n'), [{ code: 250, lines: ['bare'] }]);
  assert.deepEqual(new ReplyParser().push('250 a\r\n')[0]!.lines, ['a'], 'the CR is not part of the text');
  assert.throws(() => new ReplyParser().push('250 a\rb\r\n'), /not a reply line/);
  assert.throws(() => new ReplyParser().push(' 250 a\r\n'), /not a reply line: " 250 a"/);
  assert.throws(() => new ReplyParser().push('150 a\r\n'), /not a reply line/);
  assert.throws(() => new ReplyParser().push('650 a\r\n'), /not a reply line/);
  assert.throws(() => new ReplyParser().push('250x\r\n'), /not a reply line/);
  assert.throws(() => new ReplyParser().push('25\r\n'), /not a reply line/);
  assert.throws(() => new ReplyParser().push('250' + 'y'.repeat(100) + '\r\n'), /not a reply line: "250y+"/);
  assert.deepEqual(new ReplyParser().push('250\r\n'), [{ code: 250, lines: [''] }], 'a bare code is a reply with no text');
  assert.deepEqual(new ReplyParser().push('250-\r\n250 \r\n'), [{ code: 250, lines: ['', ''] }]);
  const p = new ReplyParser();
  assert.deepEqual(p.push('x'.repeat(1000)), [], 'exactly 1000 unfinished characters wait for more');
  assert.throws(() => new ReplyParser().push('y'.repeat(1001)), /a reply line is longer than 1000 characters/);
  assert.equal(new ReplyParser(3).push('250-a\r\n250-b\r\n250 c\r\n').length, 1, 'exactly the limit is fine');
  assert.throws(() => new ReplyParser(3).push('250-a\r\n250-b\r\n250-c\r\n250 d\r\n'), /a reply has too many lines/);
  assert.throws(() => new ReplyParser().push('250-a\r\n251 b\r\n'), /reply lines disagree on the code \(250 then 251\)/);
  const q = new ReplyParser();
  assert.deepEqual(q.push('250 a\r\n').length + q.push('251 b\r\n').length, 2, 'the state is reset after each reply');
  assert.deepEqual(new ReplyParser(1).push('250 a\r\n250 b\r\n').length, 2, 'the line count restarts too');
});

// ---------------------------------------------------------------- paths

test('parsePath: the two brackets are each required, with the exact reasons', () => {
  for (const bad of ['<a@b.c', 'a@b.c>', 'a@b.c', '', '<']) assert.throws(() => parsePath(bad), /an address must be inside < and >/, bad);
  assert.throws(() => parsePath('<>'), /an empty address is allowed only as the sender/);
  assert.equal(parsePath('<>', { allowNull: true }), null);
});

test('parsePath: lengths are exact (path 256, local 64, label 63) and domains need 1 or more characters', () => {
  const dom252 = [62, 63, 63, 61].map((n) => 'd'.repeat(n)).join('.');
  assert.equal(dom252.length, 252);
  assert.equal(parsePath(`<a@${dom252}>`)!.domain, dom252, 'a path of exactly 256 characters');
  assert.throws(() => parsePath(`<a@${dom252}d>`), /a path is longer than 256/);
  assert.equal(parsePath(`<${'l'.repeat(64)}@example.org>`)!.local.length, 64);
  assert.throws(() => parsePath(`<${'l'.repeat(65)}@example.org>`), /the name before the @ is longer than 64/);
  assert.equal(parsePath(`<"${'l'.repeat(62)}"@example.org>`)!.local.length, 64, 'a quoted name counts its quotes');
  assert.throws(() => parsePath(`<"${'l'.repeat(63)}"@example.org>`), /longer than 64/);
  assert.equal(parsePath(`<a@${'m'.repeat(63)}.org>`)!.domain.length, 67);
  assert.throws(() => parsePath(`<a@${'m'.repeat(64)}.org>`), /is not a valid domain/);
  assert.equal(parsePath('<a@b>')!.domain, 'b', 'a one-character domain');
  assert.throws(() => parsePath('<a@>'), /a domain is 1 to 255 long/);
  assert.throws(() => parsePath('<a@b.>'), /"b\." is not a valid domain/);
  assert.throws(() => parsePath('<a@.b>'), /is not a valid domain/);
});

test('parsePath: domain labels are letters, digits and inner hyphens (letters of any script only with SMTPUTF8)', () => {
  for (const ok of ['a', '1', 'a-b', 'a--b', 'a1', '1a', 'A-Z9', 'x.y.z']) assert.equal(parsePath(`<u@${ok}>`)!.domain, ok, ok);
  for (const bad of ['-a', 'a-', '-', 'a_b', 'a b', 'a!', 'é', 'a.é', 'a..b']) assert.throws(() => parsePath(`<u@${bad}>`), ProtocolError, bad);
  const u = { utf8: true };
  for (const ok of ['é', 'münchen.de', '日本語.jp', '1é', 'é1', 'a-é', 'a1b', 'é-1', 'x.y']) assert.equal(parsePath(`<u@${ok}>`, u)!.domain, ok, ok);
  for (const bad of ['-é', 'é-', 'a_b', 'a b', 'a!', 'é..x', '-', '.', 'é.', '!é', 'é!']) assert.throws(() => parsePath(`<u@${bad}>`, u), ProtocolError, bad);
});

test('parsePath: address literals have octets of at most 255 and well-formed IPv6 groups', () => {
  for (const ok of ['[1.2.3.4]', '[255.255.255.255]', '[0.0.0.0]', '[IPv6:::1]', '[IPv6:2001:db8::1]', '[IPv6:1:2:3:4:5:6:7:8]', '[IPv6:::]', '[IPv6:::ffff:1.2.3.4]', '[IPv6:1:2:3:4:5:6:1.2.3.4]', '[IPv6:fe80::]']) assert.equal(parsePath(`<a@${ok}>`)!.domain, ok, ok);
  for (const bad of ['[256.1.1.1]', '[1.1.1.999]', '[1.2.3]', '[1.2.3.4.5]', '[1.2.3.]', '[]', '[x]', '[IPv6:]', '[IPv6:12345::1]', '[IPv6:1:2:3:4:5:6:7:8:9]', '[IPv6:1::2::3]', '[IPv6:1:2:3:4:5:6:7]', '[IPv6:1.2.3.4]', '[IPv6:::1.2.3.999]', '[IPv6:g::1]', '[IPv6:1:]', '[ipv6:::1]', '1.2.3.4]', '[1.2.3.4', '[1.2.3.4]x']) assert.throws(() => parsePath(`<a@${bad}>`), /not a valid (address literal|domain)|ProtocolError/, bad);
});

test('parsePath: unquoted names are dot-separated atoms of the RFC 5322 atext characters', () => {
  for (const ok of ["a", "a.b", "a.b.c", "!#$%&'*+/=?^_`{|}~-", 'A1', 'x-y', "a+b", 'first.last']) assert.equal(parsePath(`<${ok}@e.org>`)!.local, ok, ok);
  for (const bad of ['.a', 'a.', 'a..b', 'a b', 'a(b', 'a)b', 'a"b', 'a,b', 'a;b', 'a:b', 'a<b', 'a>b', 'a\\b', 'a[b', 'a]b', 'a@b', '.', '']) assert.throws(() => parsePath(`<${bad}@e.org>`), ProtocolError, JSON.stringify(bad));
  assert.throws(() => parsePath('<a..b@e.org>'), /"a\.\.b" is not a valid name before the @/);
  assert.throws(() => parsePath('<@e.org>'), /needs a name, @, and a domain|source route/);
  assert.throws(() => parsePath('<noat>'), /an address needs a name, @, and a domain/);
  assert.throws(() => parsePath('<a@b@c.org>'), /"a@b" is not a valid name before the @/, 'the last @ separates the domain, so an @ in the name is refused');
});

test('parsePath: with SMTPUTF8 the name may hold any letters, but never a separator or control character', () => {
  const u = { utf8: true };
  for (const ok of ['josé', 'jo.sé', '日本', 'é.é', 'a.é', 'é.a']) assert.equal(parsePath(`<${ok}@e.org>`, u)!.local, ok, ok);
  for (const bad of ['.é', 'é.', 'é..a', 'é(', 'é)', 'é<', 'é>', 'é[', 'é]', 'é\\', 'é,', 'é;', 'é:', 'é"', 'é a', '.', 'é a']) assert.throws(() => parsePath(`<${bad}@e.org>`, u), ProtocolError, JSON.stringify(bad));
  assert.throws(() => parsePath('<a..b@e.org>', u), ProtocolError, 'plain bad names stay bad');
  assert.throws(() => parsePath('<.a@e.org>', u), ProtocolError);
  assert.throws(() => parsePath('<josé@e.org>'), /a non-ASCII address needs SMTPUTF8/);
  assert.throws(() => parsePath('<a@é.org>'), /needs SMTPUTF8/);
  assert.throws(() => parsePath('<a\x01b@e.org>', u), /an address may not hold control characters/);
  assert.throws(() => parsePath('<a\x7fb@e.org>', u), /an address may not hold control characters/);
  assert.throws(() => parsePath('<a\x1fb@e.org>'), /control characters/);
  assert.throws(() => parsePath('<"a\x01b"@e.org>'), /control characters/);
  assert.equal(parsePath('<a~b@e.org>')!.local, 'a~b', 'DEL is refused but the tilde before it is not');
});

test('parsePath: quoted names end at the first unescaped quote, which must be followed by @', () => {
  assert.equal(parsePath('<"a"@e.org>')!.local, '"a"');
  assert.equal(parsePath('<"a b"@e.org>')!.address, '"a b"@e.org');
  assert.equal(parsePath('<"a\\"b"@e.org>')!.local, '"a\\"b"');
  assert.equal(parsePath('<"a\\\\"@e.org>')!.local, '"a\\\\"', 'an escaped backslash does not escape the quote');
  assert.equal(parsePath('<"a>b"@e.org>')!.local, '"a>b"');
  assert.equal(parsePath('<"a@b"@e.org>')!.domain, 'e.org');
  assert.equal(parsePath('<""@e.org>')!.local, '""');
  for (const bad of ['<"a"x@e.org>', '<"a"@>', '<"a">', '<"a', '<"a\\"@e.org>', '<"a\\>', '<"a"b"@e.org>']) assert.throws(() => parsePath(bad), ProtocolError, bad);
  assert.throws(() => parsePath('<"abc>'), /a quoted local part must end with "@ after it/);
  assert.throws(() => parsePath('<"a"x@e.org>'), /a quoted local part must end with "@ after it/);
  assert.throws(() => parsePath('<"a"'), /inside < and >/);
});

test('parsePath: an obsolete source route is dropped but must be well formed', () => {
  assert.equal(parsePath('<@a:u@e.org>')!.address, 'u@e.org');
  assert.equal(parsePath('<@a,@b,@c:u@e.org>')!.address, 'u@e.org');
  for (const bad of ['<@a>', '<@a,@b>', '<@:u@e.org>', '<@a,b:u@e.org>', '<@a,x@b:u@e.org>', '<@a b:u@e.org>', '<@a,@b c:u@e.org>', '<@a,:u@e.org>', '<@a,,@b:u@e.org>', '<@a::u@e.org>']) assert.throws(() => parsePath(bad), ProtocolError, bad);
  assert.throws(() => parsePath('<@a>'), /a source route must be @host,@host:/);
  assert.throws(() => parsePath('<@a b:u@e.org>'), /a source route must be @host,@host:/);
  assert.throws(() => parsePath('<@a,x@b:u@e.org>'), /a source route must be @host,@host:/);
});

// ---------------------------------------------------------------- commands, in detail

const bad = (line: string, o?: { utf8?: boolean }) => {
  try {
    parseCommand(line, o);
  } catch (e) {
    if (e instanceof BadCommand) return `${e.code} ${e.message}`;
    throw e;
  }
  return 'ok';
};

test('parseCommand: line length limits are exact, and MAIL and RCPT alone get the longer limit', () => {
  assert.equal(bad('NOOP ' + 'x'.repeat(505)), 'ok', '510 characters plus CRLF is 512');
  assert.equal(bad('NOOP ' + 'x'.repeat(506)), '500 a command line is longer than 510');
  assert.equal(bad('VRFY ' + 'x'.repeat(2000)), '500 a command line is longer than 510');
  assert.equal(bad('NOOP MAIL' + 'x'.repeat(600)), '500 a command line is longer than 510', 'MAIL must be the first word to count');
  assert.equal(bad(' MAIL FROM:<a@b.c>' + ' '.repeat(600)), '500 a command line is longer than 510');
  assert.equal(bad(' MAIL FROM:<a@b.c>'), '500 command not recognised');
  const pad = (n: number) => { let s = 'MAIL FROM:<a@b.c>'; for (let i = 0; s.length < n; i++) s += ` P${i}=1`; return s.slice(0, n); };
  const at = (n: number) => { let s = 'MAIL FROM:<a@b.c>'; const parts: string[] = []; for (let i = 0; s.length + parts.join('').length < n - 8; i++) parts.push(` P${i}=1`); s += parts.join(''); while (s.length < n) s += 'x'; return s; };
  void pad;
  assert.equal(bad('MAIL FROM:<a@b.c> ' + 'X'.repeat(600)), 'ok', 'a MAIL line may be longer than 510 (parameters)');
  assert.equal(bad('RCPT TO:<a@b.c> ' + 'X'.repeat(600)), 'ok');
  assert.equal(bad('mail from:<a@b.c> ' + 'X'.repeat(600)), 'ok');
  assert.equal(bad('MAIL FROM:<a@b.c> ' + 'X'.repeat(2010 - 18)), 'ok', 'exactly 2010 characters');
  assert.equal(bad('MAIL FROM:<a@b.c> ' + 'X'.repeat(2011 - 18)), '500 the command line is too long');
  void at;
});

test('parseCommand: verbs, arguments and the exact reasons for refusing them', () => {
  assert.equal(bad('FROB'), '500 command "FROB" not recognised');
  assert.equal(bad('abcdefghi'), '500 command not recognised');
  assert.equal(bad('abc'), '500 command not recognised');
  assert.equal(bad(' NOOP'), '500 command not recognised');
  assert.equal(bad('QUIT!'), '500 command not recognised');
  assert.equal(bad('NOOP\tx'), '500 command not recognised');
  assert.equal(bad(''), '500 command not recognised');
  for (const l of ['NOOP\x00', 'NOOP\rx', 'NOOP\nx', 'NOOP x\x00']) assert.equal(bad(l), '501 a command may not hold NUL or line breaks', JSON.stringify(l));
  for (const v of ['DATA', 'RSET', 'QUIT', 'STARTTLS']) {
    assert.equal(bad(v), 'ok');
    assert.equal(bad(`${v} x`), `501 ${v} takes no argument`);
    assert.deepEqual(parseCommand(v.toLowerCase()), { verb: v });
  }
  assert.deepEqual(parseCommand('NOOP'), { verb: 'NOOP', arg: '' });
  assert.deepEqual(parseCommand('noop hello there'), { verb: 'NOOP', arg: 'hello there' });
  assert.deepEqual(parseCommand('HELP topic'), { verb: 'HELP', arg: 'topic' });
  assert.deepEqual(parseCommand('HELP'), { verb: 'HELP', arg: '' });
  assert.deepEqual(parseCommand('VRFY ana'), { verb: 'VRFY', arg: 'ana' });
  assert.deepEqual(parseCommand('EXPN list'), { verb: 'EXPN', arg: 'list' });
  assert.equal(bad('VRFY'), '501 VRFY needs an argument');
  assert.equal(bad('EXPN'), '501 EXPN needs an argument');
  assert.equal(bad('EXPN '), '501 EXPN needs an argument');
});

test('parseCommand: HELO and EHLO take one name, without spaces or control characters, of at most 255 characters', () => {
  assert.equal(bad('EHLO'), '501 EHLO needs one domain or address literal');
  assert.equal(bad('HELO'), '501 HELO needs one domain or address literal');
  assert.equal(bad('EHLO '), '501 EHLO needs one domain or address literal');
  assert.equal(bad('EHLO a b'), '501 EHLO needs one domain or address literal');
  assert.equal(bad('EHLO a\x01b'), '501 "a\x01b" is not a domain');
  assert.equal(bad('EHLO \x01abc'), '501 "\x01abc" is not a domain');
  assert.equal(bad('EHLO abc\x01'), '501 "abc\x01" is not a domain');
  assert.equal(bad('EHLO a\x7fb'), 'ok', 'DEL is not in the excluded range');
  assert.equal(bad('EHLO ' + 'a'.repeat(255)), 'ok');
  assert.equal(bad('EHLO ' + 'a'.repeat(256)), `501 "${'a'.repeat(40)}" is not a domain`);
  for (const n of ['a', 'a-b.c', '[1.2.3.4]', '[IPv6:::1]', 'münchen.de', 'a_b']) assert.deepEqual(parseCommand(`EHLO ${n}`), { verb: 'EHLO', domain: n });
});

test('parseCommand: MAIL and RCPT forms, and the exact reasons', () => {
  assert.equal(bad('MAIL'), '501 MAIL is written MAIL FROM:<address>');
  assert.equal(bad('RCPT'), '501 RCPT is written RCPT TO:<address>');
  for (const l of ['MAIL FROM:a@b.c', 'MAIL TO:<a@b.c>', 'MAIL XFROM:<a@b.c>', 'MAIL FROM:x<a@b.c>', 'MAIL FROM:  <a@b.c>', 'MAIL FROM:<a@b.c>x', 'MAIL FROM:<a@b.c', 'MAIL FROM <a@b.c>']) assert.equal(bad(l), '501 MAIL is written MAIL FROM:<address>', l);
  for (const l of ['RCPT FROM:<a@b.c>', 'RCPT XTO:<a@b.c>', 'RCPT TO:x<a@b.c>', 'RCPT TO:<a@b.c>x', 'RCPT TO:  <a@b.c>']) assert.equal(bad(l), '501 RCPT is written RCPT TO:<address>', l);
  assert.deepEqual(parseCommand('mail from:<a@b.c>'), { verb: 'MAIL', from: { local: 'a', domain: 'b.c', address: 'a@b.c' }, params: {} });
  assert.deepEqual(parseCommand('MAIL FROM:<a@b.c> NOTE=<x>'), { verb: 'MAIL', from: { local: 'a', domain: 'b.c', address: 'a@b.c' }, params: { NOTE: '<x>' } }, 'a > inside a parameter value does not end the address');
  assert.equal((parseCommand('MAIL FROM:<"a>b"@e.org>') as { from: { address: string } }).from.address, '"a>b"@e.org');
  assert.equal((parseCommand('RCPT TO:<"a>b"@e.org> X=1') as { to: { address: string } }).to.address, '"a>b"@e.org');
  assert.equal((parseCommand('RCPT TO:<a@b.c>') as { params: object }).params instanceof Object, true);
  assert.equal(bad('RCPT TO:<>'), '501 an empty address is allowed only as the sender');
  assert.equal(bad('MAIL FROM:<a b@c.d>'), '501 "a b" is not a valid name before the @');
  assert.equal(bad('RCPT TO:<a@c d>'), '501 "c d" is not a valid domain');
});

test('parseCommand: non-ASCII addresses need SMTPUTF8, announced by the option or by the MAIL parameter (and RCPT only by the option)', () => {
  assert.equal(bad('MAIL FROM:<josé@e.org>'), '501 a non-ASCII address needs SMTPUTF8');
  assert.equal(bad('MAIL FROM:<josé@e.org>', { utf8: false }), '501 a non-ASCII address needs SMTPUTF8');
  assert.equal(bad('MAIL FROM:<josé@e.org> SMTPUTF8'), 'ok');
  assert.equal(bad('MAIL FROM:<josé@e.org>', { utf8: true }), 'ok');
  assert.equal(bad('RCPT TO:<josé@e.org>'), '501 a non-ASCII address needs SMTPUTF8');
  assert.equal(bad('RCPT TO:<josé@e.org>', { utf8: true }), 'ok');
  assert.equal(bad('RCPT TO:<josé@e.org> SMTPUTF8'), '501 a non-ASCII address needs SMTPUTF8', 'RCPT cannot declare it');
  assert.equal(bad('MAIL FROM:<a@e.org> X=é'), '501 "X=é" is not a valid parameter');
  assert.equal(bad('MAIL FROM:<a@e.org> X=é', { utf8: true }), 'ok');
});

test('parseCommand: parameters are KEYWORD or KEYWORD=value, upper-cased, never repeated', () => {
  const p = (l: string, o?: { utf8?: boolean }) => (parseCommand(l, o) as { params: Record<string, string> }).params;
  assert.deepEqual(p('MAIL FROM:<a@b.c> size=5 Body=8BITMIME SMTPUTF8'), { SIZE: '5', BODY: '8BITMIME', SMTPUTF8: '' });
  assert.deepEqual(p('MAIL FROM:<a@b.c>   SIZE=5'), { SIZE: '5' }, 'extra spaces are skipped');
  assert.deepEqual(p('RCPT TO:<a@b.c> ORCPT=rfc822;x@y.z'), { ORCPT: 'rfc822;x@y.z' });
  assert.deepEqual(p('MAIL FROM:<a@b.c> A=b=c'.replace('b=c', 'bc')), { A: 'bc' });
  assert.deepEqual(p('MAIL FROM:<a@b.c> 1A-b=<>'), { '1A-B': '<>' });
  assert.equal(bad('MAIL FROM:<a@b.c> SIZE=1 size=2'), '501 SIZE is given twice');
  for (const x of ['-a', 'a=', '=a', 'a=b=c', 'a_b', 'a!', 'a b=1'.split(' ')[0] + '!', 'é']) assert.match(bad(`MAIL FROM:<a@b.c> ${x}`), /^501 "/, x);
  assert.equal(bad('MAIL FROM:<a@b.c> bad!param'), '501 "bad!param" is not a valid parameter');
  assert.equal(bad('MAIL FROM:<a@b.c> ' + 'x!'.repeat(30)), `501 "${'x!'.repeat(15)}" is not a valid parameter`);
  assert.deepEqual(p('MAIL FROM:<a@b.c> X=é', { utf8: true }), { X: 'é' });
  assert.deepEqual(p('MAIL FROM:<a@b.c> X=é=y', { utf8: true }), { X: 'é=y' }, 'with SMTPUTF8 a value may hold more');
  for (const x of ['X=\x01', 'X=a\x1fb', 'X=a\x7f', '=é', 'X=', '!=é', 'é=é']) assert.match(bad(`MAIL FROM:<a@b.c> ${x}`, { utf8: true }), /^501 "/, JSON.stringify(x));
  assert.deepEqual(Object.keys(p('MAIL FROM:<a@b.c> constructor=2 toString')), ['CONSTRUCTOR', 'TOSTRING']);
});

test('parseCommand: AUTH takes a mechanism and at most one initial response', () => {
  assert.deepEqual(parseCommand('AUTH plain'), { verb: 'AUTH', mechanism: 'PLAIN' });
  assert.equal('initial' in parseCommand('AUTH plain'), false);
  assert.deepEqual(parseCommand('AUTH  X-MECH_1   abc'), { verb: 'AUTH', mechanism: 'X-MECH_1', initial: 'abc' });
  assert.deepEqual(parseCommand('AUTH ' + 'A'.repeat(20)), { verb: 'AUTH', mechanism: 'A'.repeat(20) });
  for (const l of ['AUTH', 'AUTH ', 'AUTH a b c', 'AUTH ' + 'A'.repeat(21), 'AUTH PLAIN!', 'AUTH !PLAIN', 'AUTH PL.AIN']) assert.equal(bad(l), '501 AUTH is written AUTH mechanism [initial-response]', l);
});

// ---------------------------------------------------------------- SASL and bodies

test('SASL: base64 must be whole and well formed; PLAIN needs three parts and a user; XOAUTH2 its exact shape', () => {
  assert.throws(() => parsePlain('abc'), /not base64/);
  assert.throws(() => parsePlain('ab=c'), /not base64/);
  assert.throws(() => parsePlain('a!bc'), /not base64/);
  assert.throws(() => parsePlain('!abc'), /not base64/);
  assert.throws(() => parsePlain('abc!'), /not base64/);
  assert.throws(() => parsePlain('YWJjZA==='), /not base64/);
  assert.throws(() => parsePlain(''), /PLAIN needs authzid, user and password separated by NUL/);
  assert.throws(() => parsePlain(b64('\0\0pw')), /PLAIN needs/);
  assert.throws(() => parsePlain(b64('\0a\0b\0c')), /PLAIN needs/);
  assert.deepEqual(parsePlain(b64('\0a\0')), { authzid: '', user: 'a', pass: '' }, 'an empty password is still three parts');
  assert.throws(() => parseXoauth2(''), /not an XOAUTH2 response/);
  assert.throws(() => parseXoauth2(b64('xuser=a\x01auth=Bearer t\x01\x01')), /not an XOAUTH2 response/);
  assert.throws(() => parseXoauth2(b64('user=a\x01auth=Bearer t\x01\x01x')), /not an XOAUTH2 response/);
  assert.throws(() => parseXoauth2(b64('user=\x01auth=Bearer t\x01\x01')), /not an XOAUTH2 response/);
  assert.throws(() => parseXoauth2(b64('user=a\x01auth=Bearer \x01\x01')), /not an XOAUTH2 response/);
  assert.throws(() => parseXoauth2(b64('user=a\x01auth=Bearer t\x01')), /not an XOAUTH2 response/);
  assert.throws(() => parseXoauth2(b64('user=a\x01auth=Basic t\x01\x01')), /not an XOAUTH2 response/);
  assert.deepEqual(parseXoauth2(b64('user=a@b\x01auth=Bearer t.k-n\x01\x01')), { user: 'a@b', token: 't.k-n' });
});

test('prepareBody: every kind of line ending becomes CRLF, a final CRLF is never doubled', () => {
  assert.equal(prepareBody('a\rb').toString(), 'a\r\nb\r\n.\r\n');
  assert.equal(prepareBody('a\r\nb\r\n').toString(), 'a\r\nb\r\n.\r\n');
  assert.equal(prepareBody('a\n\n').toString(), 'a\r\n\r\n.\r\n');
  assert.equal(prepareBody('a\r\r\nb').toString(), 'a\r\n\r\nb\r\n.\r\n');
  assert.equal(prepareBody('.').toString(), '..\r\n.\r\n');
  assert.equal(prepareBody('a.b\r\n.').toString(), 'a.b\r\n..\r\n.\r\n');
  assert.equal(prepareBody('\n').toString(), '\r\n.\r\n');
  assert.deepEqual([...prepareBody('é')], [0xc3, 0xa9, 0x0d, 0x0a, 0x2e, 0x0d, 0x0a], 'a string is sent as UTF-8');
});

// ---------------------------------------------------------------- hostile input at the session level

const open = (o: Partial<ServerOptions> = {}) => {
  const m = mkServer(o);
  m.s.greeting();
  m.s.feed('EHLO c.example\r\n');
  return m;
};
const toData = (s: ServerSession, from = 'a@b.c') => talk(s, `MAIL FROM:<${from}>\r\n`, 'RCPT TO:<x@y.z>\r\n', 'DATA\r\n');

test('commands pushed behind STARTTLS in any later read are never run: nothing is read until the handshake is done', () => {
  const { s, got } = mkServer({ tls: true });
  s.greeting();
  s.feed('EHLO c.example\r\n');
  const st = s.feed('STARTTLS\r\n');
  assert.equal(st.startTls, true);
  const sneaky = s.feed('MAIL FROM:<evil@x.y>\r\nRCPT TO:<z@y.x>\r\nDATA\r\nforged\r\n.\r\n');
  assert.deepEqual([sneaky.write, sneaky.close, sneaky.startTls], ['', true, false], 'bytes read in the clear before the switch end the session');
  assert.equal(got.length, 0);
  assert.equal(s.feed('NOOP\r\n').close, true);
  const ok = mkServer({ tls: true });
  ok.s.greeting();
  ok.s.feed('EHLO c.example\r\n');
  assert.equal(ok.s.feed('STARTTLS\r\n').startTls, true);
  ok.s.tlsStarted();
  assert.equal(ok.s.encrypted, true);
  assert.deepEqual(codes(ok.s.feed('NOOP\r\n').write), [250], 'after tlsStarted the session reads again');
  const split = mkServer({ tls: true });
  split.s.greeting();
  split.s.feed('EHLO c.example\r\n');
  const a = split.s.feed('STARTTLS\r\n');
  assert.equal(a.startTls, true);
  assert.equal(split.s.feed('M').close, true, 'even a fragment of a command');
});

test('a non-ASCII address needs SMTPUTF8 declared on MAIL, and RCPT follows the declaration', () => {
  const a = open();
  assert.deepEqual(codes(a.s.feed('MAIL FROM:<josé@example.org>\r\n').write), [501]);
  assert.match(a.s.feed('MAIL FROM:<a@example.org>\r\nRCPT TO:<josé@example.org>\r\n').write, /^250 2\.1\.0 sender OK\r\n501 5\.5\.4 a non-ASCII address needs SMTPUTF8\r\n$/);
  const b = open();
  assert.deepEqual(codes(talk(b.s, 'MAIL FROM:<josé@example.org> SMTPUTF8\r\n', 'RCPT TO:<ben@example.org>\r\n', 'RCPT TO:<josé@example.org>\r\n')), [250, 250, 250]);
  b.s.feed('DATA\r\nx\r\n.\r\n');
  assert.equal(b.got[0]!.env.smtputf8, true);
  assert.equal(b.got[0]!.env.from, 'josé@example.org');
  assert.deepEqual(codes(talk(b.s, 'MAIL FROM:<a@example.org>\r\n', 'RCPT TO:<josé@example.org>\r\n')), [250, 501], 'the declaration ends with its transaction');
});

test('address literals with impossible octets are refused by the server', () => {
  const a = open();
  assert.deepEqual(codes(talk(a.s, 'MAIL FROM:<a@[999.1.1.1]>\r\n', 'MAIL FROM:<a@[255.1.1.1]>\r\n')), [501, 250]);
  assert.deepEqual(codes(a.s.feed('RCPT TO:<a@[IPv6:12345::1]>\r\nRCPT TO:<a@[IPv6:::1]>\r\n').write), [501, 250]);
});

test('the client refuses an EHLO name that could carry a second command', () => {
  for (const ehlo of ['c.example\r\nMAIL FROM:<evil@x.y>', 'c.example\nQUIT', 'a b', '', 'a\x00b', 'a\tb', 'x'.repeat(256), 'a\x7fb']) assert.throws(() => new ClientSession({ ehlo, message: MSG }), /the EHLO name must be one domain or address literal/, JSON.stringify(ehlo).slice(0, 30));
  for (const ehlo of ['c.example', '[192.0.2.1]', 'x'.repeat(255), 'münchen.de']) assert.doesNotThrow(() => new ClientSession({ ehlo, message: MSG }));
});

test('message data: exact size limit, terminator only as CRLF.CRLF, dot transparency, and what the message callback sees', () => {
  const put = (max: number, body: string) => {
    const m = open({ maxSize: max });
    toData(m.s);
    return { out: m.s.feed(body).write, got: m.got };
  };
  assert.deepEqual(codes(put(20, 'x'.repeat(15) + '\r\n.\r\n').out), [250], 'exactly at the limit');
  assert.deepEqual(codes(put(20, 'x'.repeat(16) + '\r\n.\r\n').out), [552], 'one over');
  const chunked = open({ maxSize: 20 });
  toData(chunked.s);
  assert.deepEqual([chunked.s.feed('x'.repeat(15)).write, codes(chunked.s.feed('\r\n.\r\n').write)], ['', [250]], 'in two reads, at the limit');
  const over = open({ maxSize: 20 });
  toData(over.s);
  assert.equal(over.s.feed('y'.repeat(30)).write, '', 'refusal waits for the end of the data');
  assert.deepEqual(codes(over.s.feed('\r\n.\r\n').write), [552]);
  assert.match(over.s.feed('NOOP\r\n').write, /^250/, 'the session carries on after a refusal');
  assert.equal(over.got.length, 0);
  assert.equal(replies(put(20, 'x'.repeat(30) + '\r\n.\r\n').out)[0]!.enhanced, '5.3.4');
  assert.equal(replies(put(20, 'x'.repeat(30) + '\r\n.\r\n').out)[0]!.lines[0], 'message too large');

  const m = open();
  toData(m.s);
  assert.deepEqual(codes(m.s.feed('a\r\n.\n.\r\nb\n.\r\n\n.\r\nstill data\r\n').write), [], 'a dot after a bare LF, or a bare LF after a dot, does not end the data');
  assert.deepEqual(codes(m.s.feed('.\r\n').write), [554], 'and the bare line feeds in what came before are refused');
  assert.equal(m.got.length, 0);
  const lax = open({ allowBareNewlines: true });
  toData(lax.s);
  assert.deepEqual(codes(lax.s.feed('a\r\n.\n.\r\nb\n.\r\nstill\r\n.\r\n').write), [250]);
  assert.equal(lax.got[0]!.body, 'a\r\n\n.\r\nb\n.\r\nstill\r\n', 'only a dot that starts a line (after CR LF) is removed');
});

test('message data: the same message arrives the same however the bytes are cut', () => {
  const wire = 'Subject: x\r\n\r\n..dot\r\nline\r\n...\r\n.hidden\r\n\r\nend\r\n.\r\n';
  const expect = 'Subject: x\r\n\r\n.dot\r\nline\r\n..\r\nhidden\r\n\r\nend\r\n';
  for (let cut = 0; cut <= wire.length; cut++) {
    const m = open();
    toData(m.s);
    const first = m.s.feed(wire.slice(0, cut)).write;
    const second = m.s.feed(wire.slice(cut)).write;
    assert.deepEqual(codes(first + second), [250], `cut ${cut}`);
    assert.equal(m.got.length, 1, `cut ${cut}`);
    assert.equal(m.got[0]!.body, expect, `cut ${cut}`);
  }
  for (let size = 1; size <= 4; size++) {
    const m = open();
    toData(m.s);
    let w = '';
    for (let i = 0; i < wire.length; i += size) w += m.s.feed(wire.slice(i, i + size)).write;
    assert.deepEqual(codes(w), [250], `pieces of ${size}`);
    assert.equal(m.got[0]!.body, expect);
  }
});

test('message data: an empty message, a message of one dot line, and what follows the end are all handled', () => {
  const a = open();
  toData(a.s);
  assert.deepEqual(codes(a.s.feed('.\r\n').write), [250]);
  assert.equal(a.got[0]!.body, '');
  const b = open();
  toData(b.s);
  assert.deepEqual(codes(b.s.feed('..\r\n.\r\n').write), [250]);
  assert.equal(b.got[0]!.body, '.\r\n');
  const c = open();
  toData(c.s);
  const out = c.s.feed('x\r\n.\r\nNOOP\r\nQUIT\r\n');
  assert.deepEqual(codes(out.write), [250, 250, 221]);
  assert.equal(out.close, true);
});

test('message data: the envelope tells what was declared, and a second message starts clean', () => {
  const m = open({ auth: { mechanisms: ['PLAIN'], allowInsecure: true, verify: () => true }, maxSize: 5000 });
  m.s.feed(`AUTH PLAIN ${plainInitial('ana', 'pw')}\r\n`);
  talk(m.s, 'MAIL FROM:<a@b.c> SIZE=123 BODY=8BITMIME SMTPUTF8\r\n', 'RCPT TO:<x@y.z>\r\n', 'DATA\r\n');
  m.s.feed('hi\r\n.\r\n');
  const e = m.got[0]!.env;
  assert.deepEqual({ ...e }, { from: 'a@b.c', to: ['x@y.z'], body7bit: false, smtputf8: true, tls: false, client: 'c.example', size: 123, authenticatedAs: 'ana' });
  talk(m.s, 'MAIL FROM:<>\r\n', 'RCPT TO:<q@y.z>\r\n', 'DATA\r\n');
  m.s.feed('again\r\n.\r\n');
  const f = m.got[1]!.env;
  assert.deepEqual({ ...f }, { from: '', to: ['q@y.z'], body7bit: true, smtputf8: false, tls: false, client: 'c.example', authenticatedAs: 'ana' }, 'no size, no 8BITMIME, no SMTPUTF8, an empty sender: nothing carried over');
  const plain = open();
  toData(plain.s);
  plain.s.feed('x\r\n.\r\n');
  assert.equal('authenticatedAs' in plain.got[0]!.env, false);
  assert.equal('size' in plain.got[0]!.env, false);
  assert.equal(plain.got[0]!.env.body7bit, true);
  assert.deepEqual(codes(talk(plain.s, 'DATA\r\n')), [503], 'the transaction is over');
});

test('message data: the callback decides the final reply, and the envelope callbacks see what is known so far', () => {
  const seen: unknown[] = [];
  const { s } = mkServer({
    onSender: (f, e) => void seen.push(['sender', f, { ...e }]),
    onRecipient: (t, e) => void seen.push(['rcpt', t, { ...e }]),
    onMessage: () => ({ code: 451, text: 'greylisted', enhanced: '4.7.1' }),
  });
  s.greeting();
  s.feed('EHLO c.example\r\n');
  talk(s, 'MAIL FROM:<a@b.c>\r\n', 'RCPT TO:<x@y.z>\r\n', 'RCPT TO:<w@y.z>\r\n', 'DATA\r\n');
  assert.equal(s.feed('x\r\n.\r\n').write, '451 4.7.1 greylisted\r\n');
  assert.deepEqual(seen, [
    ['sender', 'a@b.c', { from: '', to: [], tls: false, client: 'c.example' }],
    ['rcpt', 'x@y.z', { from: 'a@b.c', to: [], tls: false, client: 'c.example' }],
    ['rcpt', 'w@y.z', { from: 'a@b.c', to: ['x@y.z'], tls: false, client: 'c.example' }],
  ]);
});

test('message data: bare CR and bare LF are refused anywhere in the message, but CR LF pairs are fine', () => {
  for (const body of ['a\nb\r\n.\r\n', 'a\rb\r\n.\r\n', '\nx\r\n.\r\n', 'x\r\r\n.\r\n', 'x\n\r\n.\r\n']) {
    const m = open();
    toData(m.s);
    const r = replies(m.s.feed(body).write);
    assert.deepEqual([r[0]!.code, r[0]!.enhanced, r[0]!.lines[0]], [554, '5.6.0', 'bare line feed or carriage return in message data is not allowed'], JSON.stringify(body));
    assert.equal(m.got.length, 0);
  }
  const ok = open();
  toData(ok.s);
  assert.deepEqual(codes(ok.s.feed('a\r\nb\r\n\r\n.\r\n').write), [250]);
});

test('hostile input: oversize lines close the session, errors and recipients are capped, and a verdict below 400 is not an error', () => {
  const a = open();
  const big = a.s.feed('x'.repeat(2013));
  assert.deepEqual([big.write, big.close], ['500 5.5.2 line too long\r\n', true]);
  const b = open();
  assert.deepEqual([b.s.feed('x'.repeat(2012)).close, b.s.feed('x').close], [false, true], 'the longest unfinished line is 2012 characters');
  const c = open();
  assert.deepEqual([c.s.feed('NOOP ' + 'x'.repeat(600) + '\r\n').write.slice(0, 3), c.s.feed('x'.repeat(100) + '\r\n').write.slice(0, 3)], ['500', '500']);
  const d = open({ maxErrors: 1 });
  assert.equal(codes(d.s.feed('FROB\r\n').write)[0], 500);
  const closing = d.s.feed('FROB\r\n');
  assert.deepEqual([closing.write, closing.close], ['421 4.7.0 too many errors, closing\r\n', true]);
  const e = open({ maxRecipients: 1 });
  assert.deepEqual(codes(talk(e.s, 'MAIL FROM:<a@b.c>\r\n', 'RCPT TO:<x@y.z>\r\n', 'RCPT TO:<w@y.z>\r\n')), [250, 250, 452]);
  const f = open({ onRecipient: () => ({ code: 250, text: 'noted' }), maxErrors: 1 });
  assert.deepEqual(codes(talk(f.s, 'MAIL FROM:<a@b.c>\r\n', 'RCPT TO:<x@y.z>\r\n', 'RCPT TO:<w@y.z>\r\n', 'RCPT TO:<v@y.z>\r\n')), [250, 250, 250, 250], 'a 2xx verdict from a callback does not count as an error');
  const g = open({ onSender: () => ({ code: 399, text: 'huh' }) });
  assert.deepEqual(codes(g.s.feed('MAIL FROM:<a@b.c>\r\n').write), [250]);
  const h = open({ onSender: () => ({ code: 400, text: 'busy' }), maxErrors: 1 });
  assert.equal(h.s.feed('MAIL FROM:<a@b.c>\r\n').write, '400 4.0.0 busy\r\n');
  assert.equal(h.s.feed('MAIL FROM:<a@b.c>\r\n').write.startsWith('421'), true, 'a refusal is an error and counts');
  const i = open({ onSender: () => ({ code: 499, text: 'busy' }) });
  assert.equal(i.s.feed('MAIL FROM:<a@b.c>\r\n').write, '499 4.0.0 busy\r\n');
  const k = open({ onSender: () => ({ code: 500, text: 'no' }) });
  assert.equal(k.s.feed('MAIL FROM:<a@b.c>\r\n').write, '500 5.0.0 no\r\n');
});

test('RSET and a new EHLO cancel a transaction; TLS and login prerequisites are checked in order', () => {
  const a = open();
  talk(a.s, 'MAIL FROM:<a@b.c>\r\n', 'RCPT TO:<x@y.z>\r\n');
  assert.deepEqual(codes(talk(a.s, 'RSET\r\n', 'RCPT TO:<x@y.z>\r\n')), [250, 503]);
  talk(a.s, 'MAIL FROM:<a@b.c>\r\n');
  assert.deepEqual(codes(talk(a.s, 'EHLO other.example\r\n', 'RCPT TO:<x@y.z>\r\n')), [250, 503]);
  assert.deepEqual(codes(talk(a.s, 'MAIL FROM:<a@b.c>\r\n')), [250], 'a fresh transaction can start');
  const t = open({ requireTls: true, requireAuth: true });
  assert.match(t.s.feed('MAIL FROM:<a@b.c>\r\n').write, /^530 5\.7\.0 must issue STARTTLS first/);
  const l = open({ requireAuth: true });
  assert.match(l.s.feed('MAIL FROM:<a@b.c>\r\n').write, /^530 5\.7\.0 authentication required/);
});

test('AUTH is never offered or accepted in the clear unless the operator says so, and a TLS switch forgets the login', () => {
  const v = () => true;
  const a = mkServer({ tls: true, auth: { mechanisms: ['PLAIN'], verify: v } });
  a.s.greeting();
  assert.ok(!a.s.feed('EHLO c.example\r\n').write.includes('AUTH'));
  assert.match(a.s.feed(`AUTH PLAIN ${plainInitial('ana', 'pw')}\r\n`).write, /^538 5\.7\.11/);
  assert.equal(a.s.authenticatedAs, undefined);
  a.s.feed('STARTTLS\r\n');
  a.s.tlsStarted();
  assert.ok(replies(a.s.feed('EHLO c.example\r\n').write)[0]!.lines.includes('AUTH PLAIN'));
  assert.match(a.s.feed(`AUTH PLAIN ${plainInitial('ana', 'pw')}\r\n`).write, /^235/);
  assert.equal(a.s.authenticatedAs, 'ana');
  assert.ok(!replies(a.s.feed('EHLO c.example\r\n').write)[0]!.lines.some((l) => l.startsWith('AUTH')), 'not offered again once logged in');
  const b = mkServer({ tls: true, auth: { mechanisms: ['PLAIN'], verify: v, allowInsecure: true } });
  b.s.greeting();
  b.s.feed('EHLO c.example\r\n');
  b.s.feed(`AUTH PLAIN ${plainInitial('ana', 'pw')}\r\n`);
  assert.equal(b.s.authenticatedAs, 'ana');
  b.s.feed('STARTTLS\r\n');
  b.s.tlsStarted();
  assert.equal(b.s.authenticatedAs, undefined, 'a login from before the switch is forgotten (RFC 3207)');
  assert.equal(b.s.encrypted, true);
});

// ---------------------------------------------------------------- the client, step by step

type Rep = { code: number; lines: string[]; enhanced?: string };
const R = (code: number, ...lines: string[]): Rep => ({ code, lines });
const EH = (...ext: string[]) => R(250, 'srv', ...ext);
const play = (o: ClientOptions, ...rs: Rep[]) => {
  const c = new ClientSession(o);
  return { c, steps: rs.map((r) => c.receive(r)) };
};
const sends = (o: ClientOptions, ...rs: Rep[]) => play(o, ...rs).steps.map((s) => s.send);
const BODY = 'Hi\r\n.dot\r\n';
const M1 = { from: 'a@b.c', to: ['x@y.z'], body: BODY };
const BODY_WIRE = 'Hi\r\n..dot\r\n.\r\n';

test('client, not pipelined: every command waits for its reply, in order, with the exact commands', () => {
  const o: ClientOptions = { ehlo: 'me.example', message: { ...M1, to: ['x@y.z', 'w@y.z'] }, tls: 'none' };
  const s = sends(o, R(220, 'hi'), EH('SIZE 1000'), R(250, 'ok'), R(250), R(250), R(354), R(250, 'queued'), R(221));
  assert.deepEqual(s, ['EHLO me.example\r\n', 'MAIL FROM:<a@b.c> SIZE=' + BODY_WIRE.length + '\r\n', 'RCPT TO:<x@y.z>\r\n', 'RCPT TO:<w@y.z>\r\n', 'DATA\r\n', BODY_WIRE, 'QUIT\r\n', '']);
  const done = play(o, R(220), EH(), R(250), R(250), R(250), R(354), R(250, 'queued'), R(221)).steps.at(-1)!.done;
  assert.deepEqual(done, { ok: true, accepted: ['x@y.z', 'w@y.z'], rejected: [], reply: { code: 250, lines: ['queued'] } });
});

test('client, pipelined: MAIL and RCPT go together and the replies are matched in order', () => {
  const o: ClientOptions = { ehlo: 'me.example', message: { ...M1, to: ['x@y.z', 'w@y.z', 'v@y.z'] }, tls: 'none' };
  const { steps, c } = play(o, R(220), EH('PIPELINING', 'SIZE 0'), R(250), R(250), R(550, 'no'), R(450, 'later'), R(354), R(250, 'queued'), R(221));
  assert.deepEqual(steps.map((s) => s.send), ['EHLO me.example\r\n', 'MAIL FROM:<a@b.c> SIZE=14\r\nRCPT TO:<x@y.z>\r\nRCPT TO:<w@y.z>\r\nRCPT TO:<v@y.z>\r\n', '', '', '', 'DATA\r\n', BODY_WIRE, 'QUIT\r\n', '']);
  assert.deepEqual(steps.at(-1)!.done, { ok: true, accepted: ['x@y.z'], rejected: [{ to: 'w@y.z', code: 550, text: 'no' }, { to: 'v@y.z', code: 450, text: 'later' }], reply: { code: 250, lines: ['queued'] } });
  assert.equal(c.final?.ok, true);
  const off = sends({ ...o, pipelining: false }, R(220), EH('PIPELINING'));
  assert.equal(off[1], 'MAIL FROM:<a@b.c>\r\n', 'switched off by the caller');
  const noExt = sends(o, R(220), EH());
  assert.equal(noExt[1], 'MAIL FROM:<a@b.c>\r\n', 'not offered by the server');
});

test('client: the MAIL line carries SIZE only when offered, BODY=8BITMIME only for 8-bit data, SMTPUTF8 only for non-ASCII addresses', () => {
  const mail = (message: ClientOptions['message'], ...ext: string[]) => sends({ ehlo: 'me', message, tls: 'none' }, R(220), EH(...ext))[1]!;
  assert.equal(mail(M1), 'MAIL FROM:<a@b.c>\r\n');
  assert.equal(mail(M1, 'SIZE 99999'), `MAIL FROM:<a@b.c> SIZE=${BODY_WIRE.length}\r\n`);
  assert.equal(mail(M1, 'SIZE'), 'MAIL FROM:<a@b.c> SIZE=14\r\n', 'SIZE with no number: still declared');
  assert.equal(mail({ ...M1, body: Buffer.from([0x68, 0xe9]) }, '8BITMIME'), 'MAIL FROM:<a@b.c> BODY=8BITMIME\r\n');
  assert.equal(mail({ ...M1, body: Buffer.from([0x68, 0x7f]) }, '8BITMIME'), 'MAIL FROM:<a@b.c>\r\n', '127 is still 7-bit');
  assert.equal(mail({ ...M1, body: Buffer.from([0x68, 0x80]) }, '8BITMIME'), 'MAIL FROM:<a@b.c> BODY=8BITMIME\r\n', '128 is not');
  assert.equal(mail({ ...M1, from: 'josé@b.c' }, 'SMTPUTF8'), 'MAIL FROM:<josé@b.c> SMTPUTF8\r\n');
  assert.equal(mail({ ...M1, to: ['josé@y.z'] }, 'SMTPUTF8'), 'MAIL FROM:<a@b.c> SMTPUTF8\r\n');
  assert.equal(mail({ ...M1, from: 'a~b@b.c' }, 'SMTPUTF8'), 'MAIL FROM:<a~b@b.c>\r\n', '~ (126) is ASCII');
  assert.equal(mail({ ...M1, from: 'a b@b.c' }, 'SMTPUTF8'), 'MAIL FROM:<a b@b.c>\r\n', 'space (32) is ASCII');
  assert.equal(mail({ ...M1, from: 'a\x1fb@b.c' }, 'SMTPUTF8'), 'MAIL FROM:<a\x1fb@b.c> SMTPUTF8\r\n', 'a control character is not printable ASCII');
  assert.equal(mail({ ...M1, from: '' }), 'MAIL FROM:<>\r\n');
  assert.equal(mail({ ...M1, body: Buffer.from([0x68, 0xe9]), from: 'josé@b.c' }, 'SIZE 9999', '8BITMIME', 'SMTPUTF8'), `MAIL FROM:<josé@b.c> SIZE=${Buffer.from([0x68, 0xe9, 13, 10, 0x2e, 13, 10]).length} BODY=8BITMIME SMTPUTF8\r\n`);
});

test('client: it refuses locally, with the reason, what the server would not take', () => {
  const fail = (message: ClientOptions['message'], ...ext: string[]) => play({ ehlo: 'me', message, tls: 'none' }, R(220), EH(...ext)).steps[1]!;
  const r = (s: { send: string; done?: ClientResult }, c: string) => {
    assert.equal(s.send, 'QUIT\r\n', c);
    return s;
  };
  for (const a of ['a<b@c.d', 'a>b@c.d', 'a\rb@c.d', 'a\nb@c.d', 'a\0b@c.d']) {
    r(fail({ ...M1, from: a }), a);
    r(fail({ ...M1, to: [a] }), a);
    const c = new ClientSession({ ehlo: 'me', message: { ...M1, to: ['x@y.z', a] }, tls: 'none' });
    c.receive(R(220));
    c.receive(EH());
    assert.deepEqual([c.final?.ok, (c.final as { stage: string }).stage, (c.final as { text: string }).text], [false, 'mail', `the address ${JSON.stringify(a)} holds characters that cannot be sent`]);
  }
  const text = (message: ClientOptions['message'], ...ext: string[]) => {
    const c = new ClientSession({ ehlo: 'me', message, tls: 'none' });
    c.receive(R(220));
    c.receive(EH(...ext));
    assert.deepEqual([c.final?.ok === false && c.final.stage, c.final?.ok === false && c.final.code, c.final?.ok === false && c.final.temporary], ['mail', 0, false]);
    return (c.final as { text: string }).text;
  };
  assert.equal(text({ ...M1, to: [] }), 'there is no recipient');
  assert.equal(text({ ...M1, from: 'x'.repeat(50) + '>' }), `the address ${JSON.stringify('x'.repeat(40))} holds characters that cannot be sent`);
  assert.equal(text(M1, `SIZE ${BODY_WIRE.length - 1}`), `the message is ${BODY_WIRE.length} bytes; the server accepts ${BODY_WIRE.length - 1}`);
  assert.equal(play({ ehlo: 'me', message: M1, tls: 'none' }, R(220), EH(`SIZE ${BODY_WIRE.length}`)).steps[1]!.send, `MAIL FROM:<a@b.c> SIZE=${BODY_WIRE.length}\r\n`, 'a message exactly at the limit is sent');
  assert.equal(play({ ehlo: 'me', message: M1, tls: 'none' }, R(220), EH('SIZE 0')).steps[1]!.send, `MAIL FROM:<a@b.c> SIZE=${BODY_WIRE.length}\r\n`, 'SIZE 0 means no stated limit');
  assert.equal(text({ ...M1, body: Buffer.from([0xe9]) }), 'the message has 8-bit bytes and the server does not offer 8BITMIME; encode it as 7-bit first');
  assert.equal(text({ ...M1, from: 'josé@b.c' }), 'an address is not ASCII and the server does not offer SMTPUTF8');
  assert.equal(text({ ...M1, to: ['josé@b.c'] }), 'an address is not ASCII and the server does not offer SMTPUTF8');
});

test('client: STARTTLS modes, and the session continues over TLS from a fresh EHLO', () => {
  const base = { ehlo: 'me', message: M1 };
  assert.deepEqual(sends({ ...base }, R(220), EH('STARTTLS')), ['EHLO me\r\n', 'STARTTLS\r\n']);
  assert.deepEqual(sends({ ...base, tls: 'opportunistic' }, R(220), EH('STARTTLS')), ['EHLO me\r\n', 'STARTTLS\r\n']);
  assert.equal(sends({ ...base, tls: 'none' }, R(220), EH('STARTTLS'))[1], 'MAIL FROM:<a@b.c>\r\n', 'never when told not to');
  assert.equal(sends({ ...base, tls: 'opportunistic' }, R(220), EH())[1], 'MAIL FROM:<a@b.c>\r\n', 'carries on without it');
  const req = play({ ...base }, R(220), EH());
  assert.deepEqual(req.steps[1], { send: 'QUIT\r\n' });
  assert.deepEqual(req.c.final, { ok: false, stage: 'starttls', code: 0, text: 'the server does not offer STARTTLS and encryption is required', temporary: false });
  const st = play({ ...base }, R(220), EH('STARTTLS'), R(220, 'go'));
  assert.deepEqual(st.steps[2], { send: '', startTls: true });
  const after = st.c.tlsStarted();
  assert.deepEqual(after, { send: 'EHLO me\r\n' });
  assert.deepEqual(st.c.receive(EH('STARTTLS', 'SIZE 100')), { send: 'MAIL FROM:<a@b.c> SIZE=' + BODY_WIRE.length + '\r\n' }, 'STARTTLS offered again over TLS is not used again');
  const refused = play({ ...base }, R(220), EH('STARTTLS'), R(454, 'TLS not available', ));
  assert.deepEqual(refused.steps[2], { send: 'QUIT\r\n' });
  assert.deepEqual(refused.c.final, { ok: false, stage: 'starttls', code: 454, text: 'TLS not available', temporary: true });
  const soft = play({ ...base, tls: 'opportunistic' }, R(220), EH('STARTTLS'), R(454, 'no'));
  assert.equal(soft.steps[2]!.send, 'MAIL FROM:<a@b.c>\r\n', 'opportunistic: carries on in the clear');
  const implicit = sends({ ...base, alreadyTls: true }, R(220), EH('STARTTLS'));
  assert.equal(implicit[1], 'MAIL FROM:<a@b.c>\r\n', 'already encrypted');
  const lower = sends({ ...base, tls: 'none' }, R(220), EH('size 5000', '8bitmime'));
  assert.equal(lower[1], `MAIL FROM:<a@b.c> SIZE=${BODY_WIRE.length}\r\n`, 'extension names are case-insensitive');
});

test('client: it picks XOAUTH2 with a token, else PLAIN, else LOGIN, and never sends a credential in the clear', () => {
  const o = (auth: ClientOptions['auth'], extra: Partial<ClientOptions> = {}): ClientOptions => ({ ehlo: 'me', message: M1, tls: 'none', allowInsecureAuth: true, ...extra, ...(auth ? { auth } : {}) });
  const first = (a: ClientOptions['auth'], ...ext: string[]) => play(o(a), R(220), EH(...ext)).steps[1]!.send;
  assert.equal(first({ user: 'ana', pass: 'pw', token: 'tk' }, 'AUTH PLAIN XOAUTH2'), `AUTH XOAUTH2 ${xoauth2Initial('ana', 'tk')}\r\n`);
  assert.equal(first({ user: 'ana', pass: 'pw', token: 'tk' }, 'AUTH PLAIN LOGIN'), `AUTH PLAIN ${plainInitial('ana', 'pw')}\r\n`);
  assert.equal(first({ user: 'ana', pass: 'pw' }, 'AUTH LOGIN PLAIN'), `AUTH PLAIN ${plainInitial('ana', 'pw')}\r\n`);
  assert.equal(first({ user: 'ana', pass: '' }, 'AUTH PLAIN'), `AUTH PLAIN ${plainInitial('ana', '')}\r\n`, 'an empty password is still a password');
  assert.equal(first({ user: 'ana', pass: 'pw' }, 'AUTH login'), 'AUTH LOGIN\r\n');
  assert.equal(first({ user: 'ana', pass: 'pw' }, 'auth plain'), `AUTH PLAIN ${plainInitial('ana', 'pw')}\r\n`, 'case does not matter');
  const none = play(o({ user: 'ana', token: 'tk' }), R(220), EH('AUTH PLAIN LOGIN'));
  assert.deepEqual(none.c.final, { ok: false, stage: 'auth', code: 0, text: 'the server offers PLAIN, LOGIN, none usable with these credentials', temporary: false });
  assert.equal(none.steps[1]!.send, 'QUIT\r\n');
  assert.match((play(o({ user: 'ana', pass: 'pw' }), R(220), EH()).c.final as { text: string }).text, /the server offers no AUTH, none usable/);
  assert.match((play(o({ user: 'ana', pass: 'pw' }), R(220), EH('AUTH XOAUTH2')).c.final as { text: string }).text, /offers XOAUTH2, none usable/);
  assert.match((play(o({ user: 'ana', token: '' }), R(220), EH('AUTH XOAUTH2')).c.final as { text: string }).text, /none usable/, 'an empty token is no token');
  const clear = play(o({ user: 'ana', pass: 'pw' }, { allowInsecureAuth: false }), R(220), EH('AUTH PLAIN'));
  assert.deepEqual(clear.c.final, { ok: false, stage: 'auth', code: 0, text: 'credentials are not sent over an unencrypted connection', temporary: false });
  assert.equal(clear.steps[1]!.send, 'QUIT\r\n');
  const dflt = play({ ehlo: 'me', message: M1, tls: 'none', auth: { user: 'ana', pass: 'pw' } }, R(220), EH('AUTH PLAIN'));
  assert.equal((dflt.c.final as { stage: string }).stage, 'auth', 'refusal is the default');
  const tlsOk = play({ ehlo: 'me', message: M1, alreadyTls: true, auth: { user: 'ana', pass: 'pw' } }, R(220), EH('AUTH PLAIN'));
  assert.equal(tlsOk.steps[1]!.send, `AUTH PLAIN ${plainInitial('ana', 'pw')}\r\n`);
});

test('client: AUTH dialogues, each step and each failure', () => {
  const o = (auth: ClientOptions['auth']): ClientOptions => ({ ehlo: 'me', message: M1, tls: 'none', allowInsecureAuth: true, ...(auth ? { auth } : {}) });
  const L = play(o({ user: 'ana', pass: 'pw' }), R(220), EH('AUTH LOGIN'), R(334, 'VXNlcm5hbWU6'), R(334, 'UGFzc3dvcmQ6'), R(235));
  assert.deepEqual(L.steps.map((s) => s.send), ['EHLO me\r\n', 'AUTH LOGIN\r\n', `${b64('ana')}\r\n`, `${b64('pw')}\r\n`, 'MAIL FROM:<a@b.c>\r\n']);
  const L1 = play(o({ user: 'ana', pass: 'pw' }), R(220), EH('AUTH LOGIN'), R(504, 'no'));
  assert.deepEqual([L1.steps[2]!.send, L1.c.final], ['QUIT\r\n', { ok: false, stage: 'auth', code: 504, text: 'no', temporary: false }]);
  const L2 = play(o({ user: 'ana', pass: 'pw' }), R(220), EH('AUTH LOGIN'), R(334), R(535, 'bad', 'really'));
  assert.deepEqual([L2.steps[3]!.send, L2.c.final], ['QUIT\r\n', { ok: false, stage: 'auth', code: 535, text: 'bad really', temporary: false }]);
  const L3 = play(o({ user: 'ana', pass: 'pw' }), R(220), EH('AUTH LOGIN'), R(334), R(334), R(535, 'no'));
  assert.equal(L3.c.final?.ok, false, 'a login rejected after the password');
  const P = play(o({ user: 'ana', pass: 'pw' }), R(220), EH('AUTH PLAIN'), R(235), R(250));
  assert.equal(P.steps[3]!.send, 'RCPT TO:<x@y.z>\r\n', 'authenticated: mail begins, and a pipelined client has nothing offered here');
  const P2 = play(o({ user: 'ana', pass: 'pw' }), R(220), EH('AUTH PLAIN'), R(535, '5.7.8 bad'));
  assert.deepEqual(P2.c.final, { ok: false, stage: 'auth', code: 535, text: '5.7.8 bad', temporary: false });
  const P3 = play(o({ user: 'ana', pass: 'pw' }), R(220), EH('AUTH PLAIN'), R(334));
  assert.equal(P3.c.final?.ok === false && P3.c.final.stage, 'auth', 'a continuation for PLAIN is a failure, only XOAUTH2 has one');
  const X = play(o({ user: 'ana', token: 'tk' }), R(220), EH('AUTH XOAUTH2'), R(334, 'eyJ9'), R(535, 'denied'));
  assert.deepEqual(X.steps.map((s) => s.send).slice(2), ['\r\n', 'QUIT\r\n']);
  assert.deepEqual(X.c.final, { ok: false, stage: 'auth', code: 535, text: 'denied', temporary: false });
  const X2 = play(o({ user: 'ana', token: 'tk' }), R(220), EH('AUTH XOAUTH2'), R(334, 'eyJ9'), R(235));
  assert.equal(X2.c.final?.ok === false && X2.c.final.stage, 'auth', 'success after the error step is still a failure of the login');
  const X3 = play(o({ user: 'ana', token: 'tk' }), R(220), EH('AUTH XOAUTH2'), R(235));
  assert.equal(X3.steps[2]!.send, 'MAIL FROM:<a@b.c>\r\n');
  const X4 = play(o({ user: 'ana', token: 'tk' }), R(220), EH('AUTH XOAUTH2'), R(454, 'later'));
  assert.deepEqual(X4.c.final, { ok: false, stage: 'auth', code: 454, text: 'later', temporary: true });
  const noAuth = play({ ehlo: 'me', message: M1, tls: 'none' }, R(220), EH('AUTH PLAIN'));
  assert.equal(noAuth.steps[1]!.send, 'MAIL FROM:<a@b.c>\r\n', 'no credentials given: no login attempted');
});

test('client: each stage failing ends the session with that stage, code, text and whether to try again', () => {
  const o: ClientOptions = { ehlo: 'me', message: M1, tls: 'none', pipelining: false };
  const end = (...rs: Rep[]) => {
    const { c, steps } = play(o, ...rs);
    return { final: c.final, last: steps.at(-1)! };
  };
  const g = end(R(554, 'go away'));
  assert.deepEqual(g.last, { send: '', done: { ok: false, stage: 'greeting', code: 554, text: 'go away', temporary: false } }, 'a refused greeting: nothing to say goodbye to');
  assert.deepEqual(end(R(421, 'busy', 'later')).last.done, { ok: false, stage: 'greeting', code: 421, text: 'busy later', temporary: true });
  assert.deepEqual(end(R(250)).last.done?.ok, false, 'only 220 is a greeting');
  const e = end(R(220), R(550, 'no ehlo'));
  assert.deepEqual(e.last, { send: '', done: { ok: false, stage: 'ehlo', code: 550, text: 'no ehlo', temporary: false } });
  assert.deepEqual(end(R(220), R(421, 'x')).last.done, { ok: false, stage: 'ehlo', code: 421, text: 'x', temporary: true });
  assert.deepEqual(end(R(220), R(354)).last.done?.ok, false, 'EHLO answered with an intermediate code');
  const m = end(R(220), EH(), R(552, 'full'));
  assert.deepEqual(m.last.send, 'QUIT\r\n');
  assert.deepEqual(m.final, { ok: false, stage: 'mail', code: 552, text: 'full', temporary: false });
  assert.deepEqual(end(R(220), EH(), R(451, 'busy')).final, { ok: false, stage: 'mail', code: 451, text: 'busy', temporary: true });
  assert.deepEqual(end(R(220), EH(), R(354)).final?.ok, false, 'intermediate is not positive');
  const r = end(R(220), EH(), R(250), R(550, 'no such'));
  assert.deepEqual(r.final, { ok: false, stage: 'rcpt', code: 550, text: 'no such', temporary: false });
  assert.deepEqual(end(R(220), EH(), R(250), R(452, 'full')).final, { ok: false, stage: 'rcpt', code: 452, text: 'full', temporary: true });
  const d = end(R(220), EH(), R(250), R(250), R(554, 'no data'));
  assert.deepEqual(d.final, { ok: false, stage: 'data', code: 554, text: 'no data', temporary: false });
  assert.deepEqual(end(R(220), EH(), R(250), R(250), R(250)).final?.ok === false && true, true, '250 is not 354');
  const b = end(R(220), EH(), R(250), R(250), R(354), R(554, 'spam'));
  assert.deepEqual(b.final, { ok: false, stage: 'body', code: 554, text: 'spam', temporary: false });
  assert.deepEqual(end(R(220), EH(), R(250), R(250), R(354), R(451, 'later')).final, { ok: false, stage: 'body', code: 451, text: 'later', temporary: true });
  const q = play(o, R(220), EH(), R(552, 'full'), R(221), R(250));
  assert.deepEqual(q.steps[3], { send: '', done: q.c.final }, 'after QUIT the final result is handed back');
  assert.deepEqual(q.steps[4], { send: '', done: q.c.final }, 'and stays');
  assert.equal(new ClientSession(o).final, undefined);
});

test('client, pipelined: a refused MAIL is reported after all the replies are in, and all recipients refused fails with the first refusal', () => {
  const o: ClientOptions = { ehlo: 'me', message: { ...M1, to: ['x@y.z', 'w@y.z'] }, tls: 'none' };
  const a = play(o, R(220), EH('PIPELINING'), R(552, 'size'), R(250), R(250));
  assert.deepEqual(a.steps.map((s) => s.send), ['EHLO me\r\n', 'MAIL FROM:<a@b.c>\r\nRCPT TO:<x@y.z>\r\nRCPT TO:<w@y.z>\r\n', '', '', 'QUIT\r\n']);
  assert.deepEqual(a.c.final, { ok: false, stage: 'mail', code: 552, text: 'size', temporary: false });
  const t = play(o, R(220), EH('PIPELINING'), R(451, 'busy'), R(250), R(250));
  assert.deepEqual(t.c.final, { ok: false, stage: 'mail', code: 451, text: 'busy', temporary: true });
  const all = play(o, R(220), EH('PIPELINING'), R(250), R(550, 'no x'), R(551, 'no w'));
  assert.deepEqual(all.steps.at(-1), { send: 'QUIT\r\n' });
  assert.deepEqual(all.c.final, { ok: false, stage: 'rcpt', code: 550, text: 'no x', temporary: false });
  const one = play({ ...o, message: M1 }, R(220), EH('PIPELINING'), R(250), R(250));
  assert.equal(one.steps.at(-1)!.send, 'DATA\r\n', 'with one recipient, the second reply is the last');
});

test('client: the body goes out dot-stuffed and the accepted/rejected lists name each recipient', () => {
  const c = new ClientSession({ ehlo: 'me', message: { from: 'a@b.c', to: ['x@y.z', 'w@y.z'], body: '.a\n.\nb' }, tls: 'none', pipelining: false });
  const feed = [R(220), EH(), R(250), R(550, 'no x'), R(250), R(354)].map((r) => c.receive(r));
  assert.equal(feed.at(-1)!.send, '..a\r\n..\r\nb\r\n.\r\n');
  const done = [R(250, 'ok')].map((r) => c.receive(r))[0]!;
  assert.deepEqual(done, { send: 'QUIT\r\n' });
  assert.deepEqual(c.receive(R(221)).done, { ok: true, accepted: ['w@y.z'], rejected: [{ to: 'x@y.z', code: 550, text: 'no x' }], reply: { code: 250, lines: ['ok'] } });
});

// ---------------------------------------------------------------- remaining edges

test('ReplyParser: an empty line, a CR inside a line, and long garbage are refused, quoting at most 40 characters', () => {
  assert.throws(() => new ReplyParser().push('\n'), /not a reply line: ""/);
  assert.throws(() => new ReplyParser().push('250\r x\n'), /not a reply line/);
  assert.throws(() => new ReplyParser().push('250 a\r\r\n'), /not a reply line/);
  assert.throws(() => new ReplyParser().push(`${'y'.repeat(60)}\r\n`), (e: Error) => e.message === `not a reply line: "${'y'.repeat(40)}"`);
});

test('error messages quote only the first 30 characters of a bad name and 40 of a bad domain', () => {
  const name = `${'a'.repeat(29)}..${'b'.repeat(20)}`;
  assert.throws(() => parsePath(`<${name}@e.org>`), (e: Error) => e.message === `"${name.slice(0, 30)}" is not a valid name before the @`);
  const dom = `-${'x'.repeat(60)}`;
  assert.throws(() => parsePath(`<a@${dom}>`), (e: Error) => e.message === `"${dom.slice(0, 40)}" is not a valid domain`);
});

test('RCPT parameters may hold ">" like MAIL parameters do', () => {
  assert.deepEqual((parseCommand('RCPT TO:<a@b.c> NOTE=<x>') as { to: { address: string }; params: object }).params, { NOTE: '<x>' });
  assert.equal((parseCommand('RCPT TO:<a@b.c> NOTE=<x>') as { to: { address: string } }).to.address, 'a@b.c');
});

test('pipelining groups: every verb that must end a group does, MAIL, RCPT and RSET do not, and without pipelining every command is alone', () => {
  for (const v of ['EHLO', 'HELO', 'DATA', 'VRFY', 'EXPN', 'TURN', 'QUIT', 'NOOP', 'STARTTLS', 'AUTH', 'HELP']) {
    assert.equal(endsGroup(v), true, v);
    assert.equal(endsGroup(v.toLowerCase()), true, v.toLowerCase());
    assert.deepEqual(pipelineGroups(['MAIL FROM:<a@b.c>', `${v} x`, 'RCPT TO:<d@e.f>'], true), [['MAIL FROM:<a@b.c>', `${v} x`], ['RCPT TO:<d@e.f>']], v);
  }
  for (const v of ['MAIL', 'RCPT', 'RSET', 'X', '']) assert.equal(endsGroup(v), false, v);
  assert.deepEqual(pipelineGroups(['A x', 'B y'], false), [['A x'], ['B y']]);
  assert.deepEqual(pipelineGroups([], true), []);
  assert.deepEqual(pipelineGroups([], false), []);
});

test('a session that never greeted is still before the hello, and RSET changes nothing there', () => {
  const s = new ServerSession({ hostname: 'mx', onMessage: () => {} });
  assert.equal(s.feed('MAIL FROM:<a@b.c>\r\n').write, '503 5.5.1 send EHLO or HELO first\r\n');
  assert.equal(s.feed('RSET\r\n').write, '250 2.0.0 OK\r\n');
  assert.equal(s.feed('MAIL FROM:<a@b.c>\r\n').write, '503 5.5.1 send EHLO or HELO first\r\n');
  assert.equal(s.feed('RCPT TO:<a@b.c>\r\n').write, '503 5.5.1 send EHLO or HELO first\r\n');
  assert.equal(s.feed('DATA\r\n').write, '503 5.5.1 send EHLO or HELO first\r\n');
  const a = new ServerSession({ hostname: 'mx', onMessage: () => {}, auth: { mechanisms: ['PLAIN'], verify: () => true, allowInsecure: true } });
  assert.equal(a.feed('AUTH PLAIN\r\n').write, '503 5.5.1 send EHLO first\r\n');
  const g = mkServer().s;
  g.greeting();
  g.feed('RSET\r\n');
  assert.equal(g.feed('MAIL FROM:<a@b.c>\r\n').write, '503 5.5.1 send EHLO or HELO first\r\n', 'RSET does not count as a hello');
});

test('line handling: an empty line is an unknown command, a CR inside a line is refused, an oversized line closes for good', () => {
  const a = open();
  assert.equal(a.s.feed('\n').write, '500 5.5.2 command not recognised\r\n');
  assert.equal(a.s.feed('\r\n').write, '500 5.5.2 command not recognised\r\n');
  assert.equal(a.s.feed('NOOP\rQUIT\r\n').write, '501 5.5.4 a command may not hold NUL or line breaks\r\n');
  assert.equal(a.s.feed('NOOP\rX\n').write, '501 5.5.4 a command may not hold NUL or line breaks\r\n', 'only a CR at the very end belongs to the line ending');
  const b = open();
  assert.equal(b.s.feed('x'.repeat(2013)).close, true);
  assert.deepEqual(b.s.feed('NOOP\r\n'), { write: '', close: true, startTls: false }, 'closed for good');
});

test('server replies word for word: STARTTLS twice, STARTTLS with company, DATA, the accepted message, AUTH mid-transaction, a 400 verdict on RCPT, AUTH= and SIZE= forms', () => {
  const t = mkServer({ tls: true, auth: { mechanisms: ['PLAIN'], verify: () => true } });
  t.s.greeting();
  t.s.feed('EHLO c.example\r\n');
  assert.equal(t.s.feed('STARTTLS\r\nNOOP\r\n').write, '554 5.5.0 commands may not follow STARTTLS in the same packet\r\n');
  const u = mkServer({ tls: true });
  u.s.greeting();
  u.s.feed('EHLO c.example\r\n');
  u.s.feed('STARTTLS\r\n');
  u.s.tlsStarted();
  u.s.feed('EHLO c.example\r\n');
  assert.equal(u.s.feed('STARTTLS\r\n').write, '503 5.5.1 already using TLS\r\n');
  const d = open({ onRecipient: (to) => (to === 'busy@y.z' ? { code: 400, text: 'busy' } : undefined), auth: { mechanisms: ['PLAIN'], verify: () => true, allowInsecure: true } });
  assert.equal(d.s.feed('MAIL FROM:<a@b.c> AUTH=<>\r\n').write, '250 2.1.0 sender OK\r\n', 'the AUTH parameter is accepted');
  assert.equal(d.s.feed(`AUTH PLAIN ${plainInitial('a', 'b')}\r\n`).write, '503 5.5.1 AUTH is not allowed during a mail transaction\r\n');
  assert.equal(d.s.feed('RCPT TO:<busy@y.z>\r\n').write, '400 4.0.0 busy\r\n', 'a verdict of exactly 400 refuses');
  assert.equal(d.s.feed('RCPT TO:<ok@y.z>\r\n').write, '250 2.1.5 recipient OK\r\n');
  assert.equal(d.s.feed('DATA\r\n').write, '354 end data with <CR><LF>.<CR><LF>\r\n');
  assert.equal(d.s.feed('x\r\n.\r\n').write, '250 2.0.0 message accepted for delivery\r\n');
  const s = open();
  for (const bad of ['12abc', 'abc12', '1x2', '-5', '1234567890123']) assert.equal(s.s.feed(`MAIL FROM:<a@b.c> SIZE=${bad}\r\n`).write.slice(0, 3), '501', bad);
  assert.equal(s.s.feed('MAIL FROM:<a@b.c> SIZE=123456789012\r\n').write.slice(0, 3), '552', 'twelve digits is a number');
});

test('the verifier is told which mechanism is being used', () => {
  const seen: string[] = [];
  const verify = (m: string) => {
    seen.push(m);
    return true;
  };
  const s = open({ auth: { mechanisms: ['PLAIN', 'LOGIN', 'XOAUTH2'], verify, allowInsecure: true } });
  s.s.feed(`AUTH PLAIN ${plainInitial('a', 'b')}\r\n`);
  const l = open({ auth: { mechanisms: ['PLAIN', 'LOGIN', 'XOAUTH2'], verify, allowInsecure: true } });
  l.s.feed(`AUTH LOGIN ${b64('a')}\r\n`);
  l.s.feed(`${b64('b')}\r\n`);
  const x = open({ auth: { mechanisms: ['PLAIN', 'LOGIN', 'XOAUTH2'], verify, allowInsecure: true } });
  x.s.feed(`AUTH XOAUTH2 ${xoauth2Initial('a', 'tok')}\r\n`);
  assert.deepEqual(seen, ['PLAIN', 'LOGIN', 'XOAUTH2']);
});

test('client: odd EHLO answers, multi-line refusals, and an XOAUTH2 error step that is answered with a continuation', () => {
  const o = (extra: Partial<ClientOptions> = {}): ClientOptions => ({ ehlo: 'me', message: M1, tls: 'none', allowInsecureAuth: true, ...extra });
  assert.match((play(o({ auth: { user: 'a', pass: 'b' } }), R(220), EH('AUTH')).c.final as { text: string }).text, /^the server offers no AUTH, none usable/);
  assert.equal(play(o({ auth: { user: 'a', pass: 'b' } }), R(220), EH('AUTH  PLAIN')).steps[1]!.send.startsWith('AUTH PLAIN '), true, 'double spaces in the list are skipped');
  const first = play({ ehlo: 'me', message: M1 }, R(220), R(250, 'STARTTLS', 'SIZE 100'));
  assert.deepEqual(first.c.final, { ok: false, stage: 'starttls', code: 0, text: 'the server does not offer STARTTLS and encryption is required', temporary: false }, 'the first line names the server; it is not an extension');
  const mail = play(o({ pipelining: true }), R(220), EH('PIPELINING'), R(552, 'size', 'limit'), R(250), R(250));
  assert.deepEqual(mail.c.final, { ok: false, stage: 'mail', code: 552, text: 'size limit', temporary: false });
  const rc = play(o(), R(220), EH(), R(250), R(550, 'no', 'such', 'user'));
  assert.deepEqual(rc.c.final, { ok: false, stage: 'rcpt', code: 550, text: 'no such user', temporary: false });
  const part = play(o({ message: { ...M1, to: ['x@y.z', 'w@y.z'] } }), R(220), EH(), R(250), R(550, 'no', 'such'), R(250), R(354), R(250, 'ok'), R(221));
  assert.deepEqual(part.steps.at(-1)!.done, { ok: true, accepted: ['w@y.z'], rejected: [{ to: 'x@y.z', code: 550, text: 'no such' }], reply: { code: 250, lines: ['ok'] } });
  const x = play(o({ auth: { user: 'a', token: 't' } }), R(220), EH('AUTH XOAUTH2'), R(334, 'err'), R(334, 'more'));
  assert.equal(x.steps[3]!.send, 'QUIT\r\n');
  assert.equal(x.c.final?.ok, false);
  const pipelinedAuth = play(o({ auth: { user: 'a', pass: 'b' } }), R(220), EH('AUTH PLAIN', 'PIPELINING'), R(235));
  assert.equal(pipelinedAuth.steps[2]!.send.startsWith('MAIL FROM:<a@b.c>'), true);
});

test('after the TLS switch the session is back before the hello, the client treats byte 127 as 7-bit, and a double space in the AUTH list is skipped', () => {
  const a = mkServer({ tls: true });
  a.s.greeting();
  a.s.feed('EHLO c.example\r\n');
  a.s.feed('STARTTLS\r\n');
  a.s.tlsStarted();
  assert.equal(a.s.feed('MAIL FROM:<a@b.c>\r\n').write, '503 5.5.1 send EHLO or HELO first\r\n');
  assert.equal(a.s.feed('RCPT TO:<a@b.c>\r\n').write, '503 5.5.1 send EHLO or HELO first\r\n');
  const o: ClientOptions = { ehlo: 'me', message: { ...M1, body: Buffer.from([0x68, 0x7f]) }, tls: 'none' };
  assert.equal(play(o, R(220), EH()).steps[1]!.send, 'MAIL FROM:<a@b.c>\r\n', 'byte 127 needs no 8BITMIME');
  assert.equal(play({ ...o, message: { ...M1, body: Buffer.from([0x68, 0x80]) } }, R(220), EH()).c.final?.ok, false, 'byte 128 does');
  const c = play({ ehlo: 'me', message: M1, tls: 'none', allowInsecureAuth: true, auth: { user: 'a', token: 't' } }, R(220), EH('AUTH  PLAIN   LOGIN'));
  assert.deepEqual(c.c.final, { ok: false, stage: 'auth', code: 0, text: 'the server offers PLAIN, LOGIN, none usable with these credentials', temporary: false });
});
