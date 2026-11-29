import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Surfaces, check, errorPage, type Surface } from './index.ts';

const s = (id: string, path: string, extra: Partial<Surface> = {}): Surface => ({ id, path, title: id, purpose: `Shows the ${id} for the people who use it.`, audience: ['everyone'], help: 'How to use it.', states: { loading: 'Loading…', empty: { text: 'Nothing here yet.', action: 'Upload a file' }, error: 'We could not load this. Try again.' }, owner: 'files', ...extra });

test('a screen without words for every state, or with a developer error message, is refused', () => {
  assert.deepEqual(check([s('a', '/a'), s('b', '/a', { help: '', states: { loading: '', empty: { text: 'x' }, error: 'NullPointerException' } })]), ['b: /a is also a', 'b: no help text', 'b: every state needs words: loading, empty and error', 'b: the error state reads like a developer message']);
  assert.throws(() => new Surfaces([s('a', '/a', { purpose: 'files' })]), /in a sentence/);
});

test('paths, explain, what’s new once per person, and the first-run checklist', () => {
  const done = new Set<string>();
  const reg = new Surfaces([s('files', '/apps/files'), s('file', '/apps/files/:id'), s('admin', '/admin', { audience: ['admin'] })], {
    news: [{ id: 'n1', date: '2026-11-01', title: 'Trash', body: '', surfaces: ['files'] }, { id: 'n2', date: '2026-11-20', title: 'Shortcuts', body: '' }, { id: 'n3', date: '2026-11-21', title: 'Audit', body: '', audience: ['admin'] }],
    steps: [{ id: 'upload', title: 'Upload a file', surface: 'files', done: (w) => done.has(`${w}:upload`) }],
  });
  assert.equal(reg.forPath('/apps/files/42')!.id, 'file');
  assert.equal(reg.forPath('/nope'), undefined);
  assert.equal(reg.explain('admin', ['member'])!.forYou, false);
  assert.deepEqual(reg.whatsNew('ana', ['member'], 'files').map((n) => n.id), ['n2', 'n1'], 'general news shows anywhere; screen news only on its screen');
  assert.deepEqual(reg.whatsNew('ana', ['member']).map((n) => n.id), ['n2']);
  assert.deepEqual(reg.whatsNew('ana', ['admin']).map((n) => n.id), ['n3', 'n2']);
  reg.markSeen('ana', ['n2']);
  assert.deepEqual(reg.whatsNew('ana', ['member']), []);
  assert.equal(reg.firstRun('ana').complete, false);
  done.add('ana:upload');
  assert.deepEqual(reg.firstRun('ana'), { steps: [{ id: 'upload', title: 'Upload a file', path: '/apps/files', done: true }], complete: true });
  assert.throws(() => new Surfaces([s('a', '/a')], { steps: [{ id: 'x', title: 'x', surface: 'zz', done: () => true }] }), /unknown surface/);
});

test('error pages say what happened and what to do, never blame the person for our faults, and carry a reference', () => {
  const p = errorPage(500, 'r-7f3a', { statusPage: '/status' });
  assert.equal(p.title, 'Something went wrong on our side');
  assert.match(p.body, /not something you did.*Reference: r-7f3a\./);
  assert.deepEqual(p.actions.map((a) => a.href), ['/status', '/']);
  assert.equal(errorPage(404, 'r').title, 'We cannot find that page');
  assert.equal(errorPage(418, 'r').title, 'That request did not make sense');
});

test('a fixed path wins over a pattern, whatever order the screens were registered in', () => {
  const reg = new Surfaces([s('file', '/apps/files/:id'), s('upload', '/apps/files/new')]);
  assert.equal(reg.forPath('/apps/files/new')!.id, 'upload');
  assert.equal(reg.forPath('/apps/files/42')!.id, 'file');
});

test('two screens cannot share an id', () => {
  assert.deepEqual(check([s('a', '/a'), s('a', '/b')]), ['a: the id is used twice']);
});

test('news for everyone reaches everyone, as it does in explain', () => {
  const reg = new Surfaces([s('a', '/a')], { news: [{ id: 'n', date: '2026-11-01', title: 'Hi', body: '', audience: ['everyone'] }] });
  assert.deepEqual(reg.whatsNew('ana', ['member']).map((n) => n.id), ['n']);
});

test('every error status has its own words and one clear next step', () => {
  const home = { label: 'Go to the home page', href: '/' };
  const want: Record<number, [string, string, { label: string; href: string }[]]> = {
    400: ['That request did not make sense', 'Something in the link or form was not in the form we expect. Go back and try again.', [home]],
    401: ['Sign in to continue', 'This page needs you to be signed in.', [{ label: 'Sign in', href: '/login' }]],
    403: ['You do not have access to this', 'If you think you should, ask the person who shared it or your administrator.', [home]],
    404: ['We cannot find that page', 'It may have moved or been deleted. Check the link, or start from the home page.', [home]],
    409: ['Someone else changed this', 'Reload to see the latest version. Your changes are kept as a draft.', [home]],
    413: ['That is too large', 'Try a smaller file, or upload it in parts.', [home]],
    429: ['Too many requests at once', 'Wait a moment and try again.', [home]],
    503: ['We are down for maintenance', 'We will be back shortly.', [{ label: 'Check service status', href: '/status' }, home]],
    500: ['Something went wrong on our side', 'It is not something you did. Try again in a moment; if it keeps happening, tell us and quote the reference below.', [{ label: 'Check service status', href: '/status' }, home]],
  };
  for (const [status, [title, body, actions]] of Object.entries(want)) {
    assert.deepEqual(errorPage(Number(status), 'r1', { statusPage: '/status' }), { title, body: `${body} Reference: r1.`, actions }, String(status));
  }
  assert.deepEqual(errorPage(503, 'r1').actions, [home], 'no status page, no status link');
  assert.deepEqual(errorPage(404, 'r1', { home: '/start' }).actions, [{ label: 'Go to the home page', href: '/start' }]);
});

test('an error page never lets a reference or a link carry markup, script or another site into the page', () => {
  assert.match(errorPage(500, 'r-1<script>alert(1)</script>').body, /Reference: r-1scriptalert1script\.$/);
  assert.match(errorPage(500, 'x'.repeat(500)).body, /Reference: x{64}\.$/);
  for (const bad of ['javascript:alert(1)', '//evil.example/x', ' /x', '/x\ny', '/a\\b', 'data:text/html,hi', 'ftp://h/x', 'https://', '/' + 'a'.repeat(2100)]) {
    const p = errorPage(503, 'r', { home: bad, statusPage: bad });
    assert.deepEqual(p.actions, [{ label: 'Go to the home page', href: '/' }], JSON.stringify(bad.slice(0, 30)));
  }
  assert.equal(errorPage(503, 'r', { statusPage: 'https://status.example.org/' }).actions[0]!.href, 'https://status.example.org/');
});

test('marking news seen only remembers news that exists, so a caller cannot grow the list without bound', () => {
  const reg = new Surfaces([s('a', '/a')], { news: [{ id: 'n', date: '2026-11-01', title: 'Hi', body: '' }] });
  reg.markSeen('ana', Array.from({ length: 1000 }, (_, i) => `junk${i}`));
  assert.equal((reg as unknown as { seen: Map<string, Set<string>> }).seen.get('ana')!.size, 0);
  assert.deepEqual(reg.whatsNew('ana', []).map((n) => n.id), ['n']);
  reg.markSeen('ana', ['n']);
  assert.deepEqual(reg.whatsNew('ana', []), []);
  assert.deepEqual(reg.whatsNew('bo', []).map((n) => n.id), ['n'], 'seen is per person');
});

test('check: boundaries, whitespace, params of any length, and every problem reported', () => {
  const ok = 'x'.repeat(20);
  assert.deepEqual(check([s('a', '/a', { purpose: ok })]), []);
  assert.deepEqual(check([s('a', '/a', { purpose: 'x'.repeat(19) })]), ['a: say what the screen is for in a sentence']);
  assert.deepEqual(check([s('a', '/a', { purpose: ' '.repeat(10) + 'x'.repeat(10) })]), ['a: say what the screen is for in a sentence'], 'spaces do not count');
  assert.deepEqual(check([s('a', '/a', { help: '   ' })]), ['a: no help text']);
  for (const states of [
    { loading: ' ', empty: { text: 'x' }, error: 'Try again.' },
    { loading: 'x', empty: { text: ' ' }, error: 'Try again.' },
    { loading: 'x', empty: { text: 'x' }, error: ' ' },
  ]) assert.deepEqual(check([s('a', '/a', { states })]), ['a: every state needs words: loading, empty and error']);
  assert.deepEqual(check([s('a', '/a', { audience: [] })]), ['a: who is it for?']);
  assert.deepEqual(check([s('a', '/files/:id'), s('b', '/files/:name')]), ['b: /files/:name is also a'], 'params of any name are the same shape');
  assert.deepEqual(check([s('a', '/f/:ab'), s('b', '/f/:cd')]), ['b: /f/:cd is also a'], 'a long param name is one param');
  assert.deepEqual(check([s('a', '/f/:id'), s('b', '/f/')]), [], 'a param is not an empty segment');
  assert.throws(() => new Surfaces([s('a', '/a', { help: '' }), s('b', '/b', { audience: [] })]), (e: Error) => e.message === 'a: no help text; b: who is it for?');
  assert.equal(new Surfaces([s('a', '/a')]).get('a')!.path, '/a');
  assert.equal(new Surfaces([s('a', '/a')]).get('b'), undefined);
  assert.deepEqual(new Surfaces([s('a', '/a')]).whatsNew('w', ['admin']), [], 'no news given, none shown');
  assert.equal(new Surfaces([s('a', '/a')]).firstRun('w').steps.length, 0);
});

test('paths: params match one segment of any length, escapes hold, the most fixed screen wins, and tied screens keep the first', () => {
  const reg = new Surfaces([s('a', '/a/:id'), s('b', '/a/:id/:sub'), s('c', '/a.b'), s('d', '/p/:x/:y'), s('e', '/p/:x/fixed'), s('f', '/q/:x'), s('g', '/q/:y')].slice(0, 5));
  assert.equal(reg.forPath('/a/12345')!.id, 'a');
  assert.equal(reg.forPath('/a/1/22')!.id, 'b');
  assert.equal(reg.forPath('/a/1/22/3'), undefined);
  assert.equal(reg.forPath('/a/'), undefined, 'a param needs at least one character');
  assert.equal(reg.forPath('/a.b')!.id, 'c');
  assert.equal(reg.forPath('/axb'), undefined, 'a dot in a path is a dot, not any character');
  assert.equal(reg.forPath('/p/1/fixed')!.id, 'e');
  assert.equal(reg.forPath('/p/1/other')!.id, 'd');
  const tied = new Surfaces([s('first', '/p/:x/a'), s('second', '/p/a/:y')]);
  assert.equal(tied.forPath('/p/a/a')!.id, 'first', 'screens with as many params as the best so far do not replace it');
  assert.equal(new Surfaces([s('param', '/k/:id'), s('fixed', '/k/new')]).forPath('/k/new')!.id, 'fixed');
  assert.equal(new Surfaces([s('fixed', '/k/new'), s('param', '/k/:id')]).forPath('/k/new')!.id, 'fixed', 'registration order does not matter, fixed first');
  assert.equal(new Surfaces([s('a', '/a\\:id')]).forPath('/a\\x')?.id, 'a', 'a backslash in a path is literal');
  const odd = new Surfaces([s('r', '/r(1)+/$/:id')]);
  assert.equal(odd.forPath('/r(1)+/$/7')!.id, 'r', 'regex characters in a path are literal');
  assert.equal(odd.forPath('/r1/$/7'), undefined);
});

test('explain: for you when any audience matches, or it is for everyone', () => {
  const reg = new Surfaces([s('m', '/m', { audience: ['member', 'admin'] }), s('e', '/e', { audience: ['x', 'everyone'] }), s('n', '/n', { audience: ['x'] })]);
  assert.equal(reg.explain('m', ['admin'])!.forYou, true, 'one matching role is enough');
  assert.equal(reg.explain('m', [])!.forYou, false);
  assert.equal(reg.explain('e', [])!.forYou, true, 'everyone, even with no roles');
  assert.equal(reg.explain('n', ['y'])!.forYou, false);
  assert.deepEqual(reg.explain('m', []), { title: 'm', purpose: 'Shows the m for the people who use it.', help: 'How to use it.', forYou: false });
  assert.equal(reg.explain('zz', []), undefined);
});

test('what’s new: audience and screen filters combine, and the checklist is complete only when every step is', () => {
  const reg = new Surfaces([s('a', '/a'), s('b', '/b')], {
    news: [
      { id: 'n1', date: '2026-11-01', title: '', body: '', audience: ['x', 'admin'] },
      { id: 'n2', date: '2026-11-02', title: '', body: '', audience: ['everyone', 'x'] },
      { id: 'n3', date: '2026-11-03', title: '', body: '', surfaces: ['a'] },
      { id: 'n4', date: '2026-11-04', title: '', body: '', surfaces: ['b'], audience: ['admin'] },
    ],
    steps: [{ id: 's1', title: 'One', surface: 'a', done: () => true }, { id: 's2', title: 'Two', surface: 'b', done: () => false }],
  });
  assert.deepEqual(reg.whatsNew('w', ['admin']).map((n) => n.id), ['n2', 'n1']);
  assert.deepEqual(reg.whatsNew('w', ['member']).map((n) => n.id), ['n2']);
  assert.deepEqual(reg.whatsNew('w', ['admin'], 'b').map((n) => n.id), ['n4', 'n2', 'n1']);
  assert.deepEqual(reg.whatsNew('w', ['member'], 'a').map((n) => n.id), ['n3', 'n2']);
  assert.equal(reg.firstRun('w').complete, false, 'one step done is not complete');
  assert.deepEqual(reg.firstRun('w').steps.map((x) => x.done), [true, false]);
  assert.throws(() => new Surfaces([s('a', '/a'), s('a', '/b')]), /the id is used twice/);
});
