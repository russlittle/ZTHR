import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ALL, Grants, memoryGrants } from '../grants/index.ts';
import { CREATE, DELETE, FILE_MAX, OcsShares, READ, SHARE, UPDATE, parseParams, permissionNames, toXml } from './index.ts';

// A link's password is sent as the literal 'redacted' in share_with and password, or null when there is none:
// Nextcloud 32.0.15 apps/files_sharing/lib/Controller/ShareAPIController.php, formatPasswordField (lines 362-363),
// used at lines 274 and 277. The tests pin that wire value as a literal.
import type { Env, Reply, Target } from './index.ts';

const NOW = Date.UTC(2026, 2, 10, 15, 30);
const BASEPATH = '/ocs/v2.php/apps/files_sharing/api/v1/shares';

interface Node extends Target {
  parent?: number;
}
function world() {
  const nodes: Node[] = [
    { id: 1, kind: 'folder', path: '/Docs', owner: 'ana', size: 120, mtime: 1_700_000_000 },
    { id: 2, kind: 'file', path: '/Docs/plan.txt', owner: 'ana', mimetype: 'text/plain', parent: 1, size: 100, mtime: 1_700_000_100 },
    { id: 3, kind: 'file', path: '/notes.md', owner: 'ana', mimetype: 'text/markdown' },
    { id: 4, kind: 'folder', path: '/Docs/Sub', owner: 'ana', parent: 1 },
  ];
  const groups: Record<string, string[]> = { bo: ['team'], cy: ['team'], ana: [] };
  const grants = new Grants(memoryGrants(), { now: () => NOW });
  const chainOf = (n: Node) => {
    const c: { id: number; kind: 'file' | 'folder' }[] = [];
    for (let x: Node | undefined = n; x; x = nodes.find((y) => y.id === x!.parent)) c.push({ id: x.id, kind: x.kind });
    return c;
  };
  const env: Env = {
    find: async (user, path) => {
      const n = nodes.find((x) => x.path === path);
      if (!n) return undefined;
      return (await env.permissionsOf(user, n.id)) ? n : undefined;
    },
    // Whoever the item is shared with sees it at the top of their own files, under its name.
    byId: async (id, viewer) => {
      const n = nodes.find((x) => x.id === id);
      return n && viewer !== undefined && viewer !== n.owner ? { ...n, path: `/${n.path.split('/').at(-1)}` } : n;
    },
    permissionsOf: async (user, id) => {
      const n = nodes.find((x) => x.id === id)!;
      if (n.owner === user) return n.kind === 'file' ? FILE_MAX : ALL;
      return grants.effective(user, groups[user] ?? [], chainOf(n), { owner: n.owner, groupsOf: (p) => groups[p] });
    },
    children: async (id) => nodes.filter((n) => n.parent === id).map((n) => n.id),
    userExists: async (u) => u in groups,
    groupExists: async (g) => g === 'team',
    groupsOf: async (u) => groups[u] ?? [],
    displayName: async (u) => u.toUpperCase(),
  };
  const ocs = new OcsShares(grants, env, { baseUrl: 'https://cloud.example.org/', now: () => NOW, maxLinkDays: 30 });
  const call = async (user: string, method: string, path: string, params: Record<string, string> = {}, o: { v?: 1 | 2; headers?: Record<string, string>; json?: boolean } = {}): Promise<Reply> =>
    ocs.handle({ method, path: `/ocs/v${o.v ?? 2}.php/apps/files_sharing/api/v1/shares${path}`, user, body: new URLSearchParams(params).toString(), headers: { 'ocs-apirequest': 'true', accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded', ...o.headers } });
  return { ocs, grants, call };
}
const data = (r: Reply) => JSON.parse(r.body).ocs.data;
const meta = (r: Reply) => JSON.parse(r.body).ocs.meta;

test('sharing a folder with a person: the share has the shape Nextcloud clients read', async () => {
  const { call } = world();
  const r = await call('ana', 'POST', '', { path: '/Docs', shareType: '0', shareWith: 'bo' });
  assert.equal(r.status, 200);
  assert.deepEqual(meta(r), { status: 'ok', statuscode: 200, message: 'OK' });
  const s = data(r);
  assert.equal(s.id, '1');
  assert.equal(s.share_type, 0);
  assert.equal(s.share_with, 'bo');
  assert.equal(s.share_with_displayname, 'BO');
  assert.equal(s.uid_owner, 'ana');
  assert.equal(s.permissions, 31, 'a folder share defaults to everything');
  assert.equal(s.can_edit, true);
  assert.equal(s.item_type, 'folder');
  assert.equal(s.mimetype, 'httpd/unix-directory');
  assert.equal(s.file_target, '/Docs');
  assert.equal(s.stime, Math.floor(NOW / 1000));
  assert.equal(s.expiration, null);
  assert.equal(s.token, null);
});

test('a file share defaults to read, update and share; create and delete are never granted on a file', async () => {
  const { call } = world();
  const a = data(await call('ana', 'POST', '', { path: '/notes.md', shareType: '0', shareWith: 'bo' }));
  assert.equal(a.permissions, READ | UPDATE | SHARE);
  assert.equal(a.mimetype, 'text/markdown');
  const b = data(await call('ana', 'POST', '', { path: '/notes.md', shareType: '1', shareWith: 'team', permissions: '31' }));
  assert.equal(b.permissions, FILE_MAX, 'asking for create and delete on a file gets what a file can hold');
  assert.deepEqual(permissionNames(31), ['read', 'update', 'create', 'delete', 'share']);
  assert.deepEqual(permissionNames(READ | DELETE), ['read', 'delete']);
});

test('a public link: token, url, read-only by default, upload on request, never with the right to share', async () => {
  const { call } = world();
  const a = data(await call('ana', 'POST', '', { path: '/Docs', shareType: '3' }));
  assert.match(a.token, /^[abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789]{15}$/);
  assert.equal(a.url, `https://cloud.example.org/s/${a.token}`);
  assert.equal(a.permissions, READ);
  const b = data(await call('ana', 'POST', '', { path: '/Docs', shareType: '3', publicUpload: 'true' }));
  assert.equal(b.permissions, READ | UPDATE | CREATE | DELETE);
  const c = data(await call('ana', 'POST', '', { path: '/Docs', shareType: '3', permissions: '31' }));
  assert.equal(c.permissions, 15, 'share is stripped from a link');
  const bad = await call('ana', 'POST', '', { path: '/notes.md', shareType: '3', publicUpload: 'true' });
  assert.equal(bad.status, 403);
  assert.match(meta(bad).message, /only possible for publicly shared folders/);
  assert.notEqual(a.token, b.token);
});

test('link passwords are hashed, never returned, and too-short ones are refused', async () => {
  const { call, grants } = world();
  const r = await call('ana', 'POST', '', { path: '/Docs', shareType: '3', password: 'correct horse battery' });
  const s = data(r);
  assert.equal(s.password, 'redacted');
  assert.equal(JSON.stringify(s).includes('correct horse'), false);
  assert.equal(s.share_with, 'redacted');
  const opened = await grants.open(s.token, 'correct horse battery');
  assert.equal(opened.id, 1);
  await assert.rejects(grants.open(s.token, 'wrong'), /password is wrong/);
  const short = await call('ana', 'POST', '', { path: '/Docs', shareType: '3', password: 'abc' });
  assert.equal(short.status, 400);
  assert.match(meta(short).message, /at least 8 characters/);
  const onUser = await call('ana', 'POST', '', { path: '/Docs', shareType: '0', shareWith: 'bo', password: 'correct horse battery' });
  assert.equal(onUser.status, 400);
});

test('expiry: a day, shown as midnight, valid through that whole day; the past and too far ahead are refused', async () => {
  const { call, grants } = world();
  const s = data(await call('ana', 'POST', '', { path: '/Docs', shareType: '3', expireDate: '2026-03-12' }));
  assert.equal(s.expiration, '2026-03-12 00:00:00');
  const g = (await grants.get(1))!;
  assert.equal(g.expires, Date.UTC(2026, 2, 13), 'it stops at the start of the next day');
  const today = data(await call('ana', 'POST', '', { path: '/Docs', shareType: '3', expireDate: '2026-03-10' }));
  assert.equal(today.expiration, '2026-03-10 00:00:00', 'today is allowed, it is still running');
  const past = await call('ana', 'POST', '', { path: '/Docs', shareType: '3', expireDate: '2026-03-09' });
  assert.equal(past.status, 400);
  assert.match(meta(past).message, /in the past/);
  const far = await call('ana', 'POST', '', { path: '/Docs', shareType: '3', expireDate: '2026-12-01' });
  assert.equal(far.status, 400);
  assert.match(meta(far).message, /more than 30 days/);
  for (const bad of ['2026-02-30', '12/03/2026', 'tomorrow', '2026-3-1']) assert.equal((await call('ana', 'POST', '', { path: '/Docs', shareType: '3', expireDate: bad })).status, 400, bad);
  assert.equal(data(await call('ana', 'GET', '/1')).length, 1);
});

test('a share cannot give more than the giver has, and only people who may share can share', async () => {
  const { call } = world();
  await call('ana', 'POST', '', { path: '/Docs', shareType: '0', shareWith: 'bo', permissions: String(READ | SHARE) });
  const over = await call('bo', 'POST', '', { path: '/Docs', shareType: '0', shareWith: 'cy', permissions: String(READ | UPDATE) });
  assert.equal(over.status, 403);
  assert.match(meta(over).message, /more than the giver has/);
  const ok = await call('bo', 'POST', '', { path: '/Docs', shareType: '0', shareWith: 'cy', permissions: String(READ) });
  assert.equal(ok.status, 200);
  const nobody = await call('cy', 'POST', '', { path: '/Docs', shareType: '3' });
  assert.equal(nobody.status, 403, 'cy has read only, no share right');
  assert.match(meta(nobody).message, /not allowed to share/);
  const unseen = await call('bo', 'POST', '', { path: '/notes.md', shareType: '3' });
  assert.equal(unseen.status, 404, 'a file bo cannot see is not confirmed to exist');
});

test('wrong input gets the status Nextcloud uses', async () => {
  const { call } = world();
  const cases: [Record<string, string>, number, RegExp][] = [
    [{ shareType: '0', shareWith: 'bo' }, 400, /specify a file or folder path/],
    [{ path: '/Docs' }, 400, /specify a share type/],
    [{ path: '/Docs', shareType: '9', shareWith: 'bo' }, 400, /Unknown share type/],
    [{ path: '/Docs', shareType: '4', shareWith: 'a@b.c' }, 400, /Unknown share type/],
    [{ path: '/Nope', shareType: '0', shareWith: 'bo' }, 404, /does not exist/],
    [{ path: '/Docs', shareType: '0' }, 400, /who to share with/],
    [{ path: '/Docs', shareType: '0', shareWith: 'zed' }, 404, /user zed does not exist/],
    [{ path: '/Docs', shareType: '1', shareWith: 'ghosts' }, 404, /group ghosts does not exist/],
    [{ path: '/Docs', shareType: '0', shareWith: 'ana' }, 403, /themselves/],
    [{ path: '/Docs', shareType: '0', shareWith: 'bo', permissions: '2' }, 400, /invalid permissions/],
    [{ path: '/Docs', shareType: '0', shareWith: 'bo', permissions: '99' }, 400, /invalid permissions/],
    [{ path: '/Docs', shareType: 'x', shareWith: 'bo' }, 400, /whole number/],
    [{ path: '/Docs/../../etc', shareType: '3' }, 400, /not a path/],
    [{ path: '/Docs', shareType: '3', shareWith: 'bo' }, 400, /not shared with anyone/],
  ];
  for (const [p, status, msg] of cases) {
    const r = await call('ana', 'POST', '', p);
    assert.equal(r.status, status, JSON.stringify(p));
    assert.match(meta(r).message, msg, JSON.stringify(p));
    assert.equal(meta(r).status, 'failure');
  }
});

test('listing: my shares, those on a path, those shared with me through a person or a group, and inside a folder', async () => {
  const { call } = world();
  await call('ana', 'POST', '', { path: '/Docs', shareType: '0', shareWith: 'bo' });
  await call('ana', 'POST', '', { path: '/notes.md', shareType: '1', shareWith: 'team' });
  await call('ana', 'POST', '', { path: '/Docs/plan.txt', shareType: '3' });
  await call('ana', 'POST', '', { path: '/Docs/Sub', shareType: '3' });
  assert.deepEqual(data(await call('ana', 'GET', '')).map((s: { id: string }) => s.id), ['1', '2', '3', '4']);
  assert.deepEqual(data(await call('ana', 'GET', '', { path: '/Docs' })).map((s: { id: string }) => s.id), ['1']);
  assert.deepEqual(data(await call('ana', 'GET', '', { path: '/Docs', subfiles: 'true' })).map((s: { id: string }) => s.id), ['3', '4']);
  assert.deepEqual(data(await call('bo', 'GET', '', { shared_with_me: 'true' })).map((s: { id: string }) => s.id), ['1', '2'], 'one through bo, one through team');
  assert.deepEqual(data(await call('cy', 'GET', '', { shared_with_me: 'true' })).map((s: { id: string }) => s.id), ['2']);
  assert.deepEqual(data(await call('bo', 'GET', '')), [], 'bo made none');
  assert.equal((await call('ana', 'GET', '', { subfiles: 'true', path: '/notes.md' })).status, 400);
  assert.equal((await call('ana', 'GET', '', { path: '/Nope' })).status, 404);
  const reshares = await call('ana', 'GET', '', { path: '/Docs', reshares: 'true' });
  assert.equal(data(reshares).length, 1);
  assert.equal((await call('cy', 'GET', '', { path: '/Docs', reshares: 'true' })).status, 404, 'cy cannot even see /Docs');
});

test('reading one share: the giver and the receiver may; anyone else is told it does not exist', async () => {
  const { call } = world();
  await call('ana', 'POST', '', { path: '/Docs', shareType: '0', shareWith: 'bo' });
  assert.equal(data(await call('ana', 'GET', '/1'))[0].id, '1');
  assert.equal(data(await call('bo', 'GET', '/1'))[0].id, '1');
  const other = await call('cy', 'GET', '/1');
  assert.equal(other.status, 404);
  assert.match(meta(other).message, /Wrong share ID/);
  for (const bad of ['/99', '/abc', '/1e3', '/-1', '/0x1', '/1%20OR%201']) assert.equal((await call('ana', 'GET', bad)).status, 404, bad);
});

test('updating: permissions, expiry, note, label, password; clearing with empty values; only the giver may', async () => {
  const { call } = world();
  await call('ana', 'POST', '', { path: '/Docs', shareType: '3', label: 'for press' });
  let s = data(await call('ana', 'PUT', '/1', { permissions: '31', note: 'hello', expireDate: '2026-03-20', password: 'a long password' }));
  assert.equal(s.permissions, 15);
  assert.equal(s.note, 'hello');
  assert.equal(s.label, 'for press', 'untouched');
  assert.equal(s.expiration, '2026-03-20 00:00:00');
  assert.equal(s.password, 'redacted');
  s = data(await call('ana', 'PUT', '/1', { expireDate: '', password: '' }));
  assert.equal(s.expiration, null);
  assert.equal(s.password, null);
  s = data(await call('ana', 'PUT', '/1', { publicUpload: 'true' }));
  assert.equal(s.permissions, 15);
  s = data(await call('ana', 'PUT', '/1', { publicUpload: 'false' }));
  assert.equal(s.permissions, 1);
  assert.equal((await call('bo', 'PUT', '/1', { note: 'mine now' })).status, 404);
  assert.equal((await call('ana', 'PUT', '/1', { permissions: '0' })).status, 400);
  assert.equal((await call('ana', 'PUT', '/1', { expireDate: '2020-01-01' })).status, 400);
  assert.equal((await call('ana', 'PUT', '', { note: 'x' })).status, 405);
  await call('ana', 'POST', '', { path: '/Docs', shareType: '0', shareWith: 'bo' });
  assert.equal((await call('ana', 'PUT', '/2', { password: 'a long password' })).status, 400, 'a person share has no password');
});

test('lowering a share lowers the reshares made from it; deleting ends them', async () => {
  const { call, grants } = world();
  await call('ana', 'POST', '', { path: '/Docs', shareType: '0', shareWith: 'bo' });
  await call('bo', 'POST', '', { path: '/Docs', shareType: '0', shareWith: 'cy', permissions: '17' });
  assert.equal(data(await call('cy', 'GET', '/2'))[0].permissions, 17);
  await call('ana', 'PUT', '/1', { permissions: '1' });
  const cyDocs = await call('cy', 'POST', '', { path: '/Docs', shareType: '3' });
  assert.equal(cyDocs.status, 403, 'cy now holds only read through bo, who holds only read');
  assert.equal((await call('cy', 'DELETE', '/1')).status, 404, 'cy neither made share 1 nor was it made with her');
  const del = await call('ana', 'DELETE', '/1');
  assert.equal(del.status, 200);
  assert.deepEqual(data(del), []);
  assert.equal((await call('ana', 'GET', '/1')).status, 404);
  assert.equal(await grants.get(1), undefined);
  assert.equal((await call('cy', 'GET', '', { shared_with_me: 'true' })).status, 200);
});

test('v1 answers HTTP 200 with status 100 in the meta; v2 uses the real status', async () => {
  const { call } = world();
  const ok = await call('ana', 'POST', '', { path: '/Docs', shareType: '3' }, { v: 1 });
  assert.equal(ok.status, 200);
  assert.deepEqual(meta(ok), { status: 'ok', statuscode: 100, message: 'OK', totalitems: '', itemsperpage: '' });
  const missing = await call('ana', 'GET', '/77', {}, { v: 1 });
  assert.equal(missing.status, 200);
  assert.equal(meta(missing).statuscode, 404);
  assert.equal(meta(missing).status, 'failure');
  assert.equal((await call('ana', 'GET', '/77')).status, 404);
});

test('the OCS-APIRequest header is required, and unknown paths and methods are refused', async () => {
  const { call, ocs } = world();
  const r = await call('ana', 'GET', '', {}, { headers: { 'ocs-apirequest': 'false' } });
  assert.equal(r.status, 412);
  assert.equal((await ocs.handle({ method: 'GET', path: BASEPATH, user: 'ana', headers: { accept: 'application/json' } })).status, 412);
  assert.equal((await call('ana', 'PATCH', '/1')).status, 405);
  assert.equal((await call('ana', 'POST', '/1', { path: '/Docs', shareType: '3' })).status, 405);
  assert.equal((await ocs.handle({ method: 'GET', path: '/ocs/v2.php/apps/files_sharing/api/v1/other', user: 'ana', headers: { 'ocs-apirequest': 'true' } })).status, 404);
  assert.equal((await ocs.handle({ method: 'GET', path: '/ocs/v3.php/apps/files_sharing/api/v1/shares', user: 'ana', headers: { 'ocs-apirequest': 'true' } })).status, 404);
});

test('XML is the default answer, JSON when asked; XML is escaped and has no control characters', async () => {
  const { ocs, call } = world();
  const r = await ocs.handle({ method: 'POST', path: BASEPATH, user: 'ana', headers: { 'ocs-apirequest': 'true', 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ path: '/Docs', shareType: '3', note: '<b>&"hi"\u0001</b>' }).toString() });
  assert.match(r.headers['content-type']!, /xml/);
  assert.match(r.body, /^<\?xml version="1\.0"\?>\n<ocs><meta><status>ok<\/status><statuscode>200<\/statuscode>/);
  assert.match(r.body, /<note>&lt;b&gt;&amp;&quot;hi&quot;&lt;\/b&gt;<\/note>/);
  assert.equal(r.body.includes('\u0001'), false);
  assert.match(r.body, /<can_edit>1<\/can_edit>/);
  assert.match(r.body, /<send_password_by_talk>0<\/send_password_by_talk>/);
  const list = await call('ana', 'GET', '', { format: 'json' }, { headers: { accept: '*/*' } });
  assert.match(list.headers['content-type']!, /json/);
  assert.equal(toXml({ ocs: { meta: { status: 'ok' }, data: [] } }), '<?xml version="1.0"?>\n<ocs><meta><status>ok</status></meta><data/></ocs>');
  assert.equal(toXml({ ocs: { data: ['a', 'b'] } }), '<?xml version="1.0"?>\n<ocs><data><element>a</element><element>b</element></data></ocs>');
});

test('request parameters: urlencoded or JSON, with hostile keys ignored and wrong types refused', async () => {
  assert.deepEqual({ ...parseParams('a=1&b=x%20y', 'application/x-www-form-urlencoded') }, { a: '1', b: 'x y' });
  assert.deepEqual({ ...parseParams('{"a":1,"b":true,"c":null}', 'application/json') }, { a: '1', b: 'true' });
  assert.equal(Object.keys(parseParams('__proto__=x&a=1', undefined)).join(), 'a');
  assert.equal(({} as Record<string, string>).polluted, undefined);
  assert.throws(() => parseParams('{"a":{"b":1}}', 'application/json'), /must be text/);
  assert.throws(() => parseParams('[1]', 'application/json'), /must be an object/);
  assert.throws(() => parseParams('{nope', 'application/json'), /not valid JSON/);
  const { ocs } = world();
  const r = await ocs.handle({ method: 'POST', path: BASEPATH, user: 'ana', headers: { 'ocs-apirequest': 'true', 'content-type': 'application/json' }, body: JSON.stringify({ path: '/Docs', shareType: 0, shareWith: 'bo', permissions: 17 }) });
  assert.equal(r.status, 200);
  assert.equal(JSON.parse(r.body).ocs.data.permissions, 17);
});

test('shares to a group reach its members; a share to a person is not visible to the group', async () => {
  const { call } = world();
  const g = data(await call('ana', 'POST', '', { path: '/Docs', shareType: '1', shareWith: 'team', permissions: '1' }));
  assert.equal(g.share_with, 'team');
  assert.equal(g.share_with_displayname, 'team');
  assert.equal(data(await call('cy', 'GET', `/${g.id}`))[0].share_type, 1);
  await call('ana', 'POST', '', { path: '/notes.md', shareType: '0', shareWith: 'bo' });
  assert.equal((await call('cy', 'GET', '/2')).status, 404);
});

test('a share as its maker sees it: every field Nextcloud apps read, the password hidden', async () => {
  const { call } = world();
  const s = data(await call('ana', 'POST', '', { path: '/Docs/plan.txt', shareType: '3', password: 'correct horse battery', expireDate: '2026-03-12', note: 'n', label: 'l' }));
  assert.deepEqual(s, {
    id: '1',
    share_type: 3,
    uid_owner: 'ana',
    displayname_owner: 'ANA',
    permissions: READ,
    can_edit: true,
    can_delete: true,
    stime: Math.floor(NOW / 1000),
    parent: null,
    expiration: '2026-03-12 00:00:00',
    token: s.token,
    uid_file_owner: 'ana',
    note: 'n',
    label: 'l',
    displayname_file_owner: 'ANA',
    path: '/Docs/plan.txt',
    item_type: 'file',
    mimetype: 'text/plain',
    has_preview: false,
    item_size: 100,
    item_mtime: 1_700_000_100,
    item_permissions: FILE_MAX,
    'is-mount-root': false,
    'mount-type': '',
    storage_id: 'home::ana',
    storage: 1,
    item_source: 2,
    file_source: 2,
    file_parent: 1,
    file_target: '/plan.txt',
    share_with: 'redacted',
    share_with_displayname: '(Shared link)',
    password: 'redacted',
    send_password_by_talk: false,
    url: `https://cloud.example.org/s/${s.token}`,
    mail_send: 0,
    hide_download: 0,
    attributes: null,
  });
  const open = data(await call('ana', 'POST', '', { path: '/notes.md', shareType: '3' }));
  assert.equal(open.share_with, null, 'a link without a password shares with nobody');
  assert.equal(open.password, null);
  assert.equal(open.share_with_displayname, '(Shared link)');
  assert.equal(open.file_parent, null, 'an item at the top has no parent');
  assert.equal(open.item_size, 0, 'a size not known is 0');
  assert.equal(open.item_mtime, 0);
});

test('a share as the person it was made with sees it: their own path, a mounted root, what they may do', async () => {
  const { call } = world();
  await call('ana', 'POST', '', { path: '/Docs', shareType: '0', shareWith: 'bo', permissions: String(READ | CREATE | SHARE) });
  const s = data(await call('bo', 'GET', '/1'))[0];
  assert.equal(s.path, '/Docs', 'in his view, at the top');
  assert.equal(s['is-mount-root'], true);
  assert.equal(s['mount-type'], 'shared');
  assert.equal(s.item_permissions, READ | CREATE | SHARE, 'what he may do on it');
  assert.equal(s.can_edit, false, 'he did not make it and does not own it');
  assert.equal(s.can_delete, true, 'he may leave it');
  assert.equal(s.uid_file_owner, 'ana');
  assert.equal(s.storage_id, 'home::ana');
  const file = data(await call('bo', 'POST', '', { path: '/Docs/plan.txt', shareType: '3' }));
  assert.equal(file.item_permissions, READ | SHARE, 'a file inside never has create, even when the folder does');
  assert.equal(file.can_edit, true, 'he made this one');
  const owner = data(await call('ana', 'GET', `/${file.id}`))[0];
  assert.equal(owner.can_edit, true, 'the owner manages a reshare of her file');
  assert.equal(owner.can_delete, true);
  assert.equal(owner.path, '/Docs/plan.txt');
  assert.equal(owner['is-mount-root'], false);
  const group = data(await call('ana', 'POST', '', { path: '/notes.md', shareType: '1', shareWith: 'team', permissions: '1' }));
  const cy = data(await call('cy', 'GET', `/${group.id}`))[0];
  assert.equal(cy.can_delete, true, 'a group member may leave a group share, as in Nextcloud');
  assert.equal(cy.can_edit, false);
});

test('the owner of an item manages the shares others made of it, held to what their maker has', async () => {
  const { call } = world();
  await call('ana', 'POST', '', { path: '/Docs', shareType: '0', shareWith: 'bo', permissions: String(READ | UPDATE | SHARE) });
  const re = data(await call('bo', 'POST', '', { path: '/Docs', shareType: '0', shareWith: 'cy', permissions: String(READ) }));
  const raised = await call('ana', 'PUT', `/${re.id}`, { permissions: String(READ | UPDATE) });
  assert.equal(raised.status, 200, 'the owner may change it');
  assert.equal(data(raised).permissions, READ | UPDATE);
  assert.equal(data(raised).uid_owner, 'bo', 'it is still bo’s share');
  const over = await call('ana', 'PUT', `/${re.id}`, { permissions: String(READ | DELETE) });
  assert.equal(over.status, 403, 'not beyond what bo has, though the owner has everything');
  assert.match(meta(over).message, /more than the giver has/);
  const cyPut = await call('cy', 'PUT', `/${re.id}`, { note: 'mine' });
  assert.equal(cyPut.status, 403, 'the person it was made with may not change it');
  assert.match(meta(cyPut).message, /Only whoever shared it, or the owner/);
  assert.equal((await call('ana', 'DELETE', `/${re.id}`)).status, 200, 'the owner may end it');
  assert.equal((await call('cy', 'GET', `/${re.id}`)).status, 404);
});

test('the person a share was made with may leave it; a member leaves a group share for herself alone', async () => {
  const { call, grants } = world();
  await call('ana', 'POST', '', { path: '/Docs', shareType: '0', shareWith: 'bo' });
  await call('ana', 'POST', '', { path: '/notes.md', shareType: '1', shareWith: 'team' });
  assert.equal((await call('cy', 'DELETE', '/2')).status, 200, 'cy leaves the group share');
  assert.ok(await grants.get(2), 'the group share stays for the rest of the group');
  assert.deepEqual(data(await call('cy', 'GET', '', { shared_with_me: 'true' })), [], 'cy no longer has it');
  assert.equal((await call('cy', 'GET', '/2')).status, 404, 'nor can she read it');
  assert.deepEqual(data(await call('bo', 'GET', '', { shared_with_me: 'true' })).map((s: { id: string }) => s.id), ['1', '2'], 'bo, also in the group, still has it, beside his own');
  assert.equal(data(await call('ana', 'GET', '/2'))[0].share_with, 'team', 'and its maker still sees it');
  assert.equal((await call('bo', 'DELETE', '/1')).status, 200);
  assert.equal(await grants.get(1), undefined, 'he left it');
  assert.equal((await call('cy', 'GET', '/1')).status, 404);
});

test('a share whose item is gone is not found, and is left out of lists', async () => {
  const { call, grants } = world();
  await call('ana', 'POST', '', { path: '/Docs', shareType: '0', shareWith: 'bo' });
  const ghost = await grants.create({ resource: 99, resourceKind: 'file', by: 'ana', giverHas: ALL, kind: 'person', to: 'bo' });
  for (const [m, p] of [['GET', {}], ['PUT', { note: 'x' }], ['DELETE', {}]] as const) {
    const r = await call('ana', m, `/${ghost.id}`, p);
    assert.equal(r.status, 404, m);
    assert.equal(meta(r).message, 'Wrong share ID, share does not exist', m);
  }
  assert.deepEqual(data(await call('bo', 'GET', '', { shared_with_me: 'true' })).map((s: { id: string }) => s.id), ['1']);
});

test('listing the shares on an item: everyone’s for its owner and for whoever may reshare it, only their own for others', async () => {
  const { call } = world();
  await call('ana', 'POST', '', { path: '/Docs', shareType: '0', shareWith: 'bo', permissions: String(READ | SHARE) });
  await call('ana', 'POST', '', { path: '/Docs', shareType: '0', shareWith: 'cy', permissions: String(READ) });
  await call('ana', 'POST', '', { path: '/Docs', shareType: '3' });
  const ids = async (u: string, p: Record<string, string>) => data(await call(u, 'GET', '', p)).map((s: { id: string }) => s.id);
  assert.deepEqual(await ids('ana', { path: '/Docs', reshares: 'true' }), ['1', '2', '3']);
  assert.deepEqual(await ids('bo', { path: '/Docs', reshares: 'true' }), ['1', '2', '3'], 'bo may reshare it');
  const cy = await call('cy', 'GET', '', { path: '/Docs', reshares: 'true' });
  assert.equal(cy.status, 200);
  assert.deepEqual(data(cy), [], 'cy may only read: she sees her own, which are none, and not the link');
  assert.deepEqual(await ids('bo', { path: '/Docs' }), [], 'without reshares, only his own');
  assert.deepEqual(await ids('ana', { reshares: 'true' }), ['1', '2', '3'], 'reshares without a path changes nothing');
  assert.deepEqual(await ids('bo', { reshares: 'true' }), []);
});

test('your whole folder cannot be shared', async () => {
  const { call } = world();
  for (const path of ['/', '//']) {
    const r = await call('ana', 'POST', '', { path, shareType: '3' });
    assert.equal(r.status, 400, path);
    assert.match(meta(r).message, /cannot share your root folder/);
  }
});

test('an expiry kept as the last second of a day is shown as that day', async () => {
  const { grants, ocs } = world();
  const g = await grants.create({ resource: 1, resourceKind: 'folder', by: 'ana', giverHas: ALL, kind: 'link', expires: Date.UTC(2026, 2, 12, 23, 59, 59) });
  assert.equal((await ocs.get('ana', String(g.id))).expiration, '2026-03-12 00:00:00');
  const h = await grants.create({ resource: 1, resourceKind: 'folder', by: 'ana', giverHas: ALL, kind: 'link', expires: Date.UTC(2026, 2, 13) });
  assert.equal((await ocs.get('ana', String(h.id))).expiration, '2026-03-12 00:00:00', 'one that stops at midnight last works the day before');
});

test('v1 failures carry the paging fields too; v2 never does', async () => {
  const { call } = world();
  assert.deepEqual(meta(await call('ana', 'GET', '/77', {}, { v: 1 })), { status: 'failure', statuscode: 404, message: 'Wrong share ID, share does not exist', totalitems: '', itemsperpage: '' });
  assert.deepEqual(meta(await call('ana', 'GET', '/77')), { status: 'failure', statuscode: 404, message: 'Wrong share ID, share does not exist' });
});

// --- edges --------------------------------------------------------------------------------------------------------

/** world() with its environment or options changed for one test. */
function variant(env: Partial<Env> = {}, o: Partial<ConstructorParameters<typeof OcsShares>[2]> = {}) {
  const w = world();
  const base = (w.ocs as unknown as { env: Env }).env;
  const ocs = new OcsShares(w.grants, { ...base, ...env }, { baseUrl: 'https://cloud.example.org/', now: () => NOW, maxLinkDays: 30, ...o });
  const call = (user: string, method: string, path: string, params: Record<string, string> = {}) =>
    ocs.handle({ method, path: `${BASEPATH}${path}`, user, body: new URLSearchParams(params).toString(), headers: { 'ocs-apirequest': 'true', accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' } });
  return { ...w, ocs, call };
}

test('every refusal says why, in Nextcloud’s words', async () => {
  const { call } = world();
  const msg = async (user: string, method: string, path: string, p: Record<string, string> = {}) => meta(await call(user, method, path, p)).message;
  assert.equal(await msg('ana', 'POST', '', { path: '/Docs', shareType: 'x' }), 'shareType must be a whole number');
  assert.equal(await msg('ana', 'POST', '', { path: '/Docs', shareType: '0', shareWith: 'bo', permissions: 'x' }), 'permissions must be a whole number');
  assert.equal(await msg('ana', 'POST', '', { path: '/Docs', shareType: '0', shareWith: 'bo', password: 'a long password' }), 'Passwords are only for public links');
  assert.equal(await msg('ana', 'POST', '', { path: '/Docs', shareType: '0', shareWith: 'bo', publicUpload: 'true' }), 'publicUpload is only for public links');
  assert.equal(await msg('ana', 'POST', '', { path: '', shareType: '3' }), 'Please specify a file or folder path');
  assert.equal(await msg('ana', 'POST', '', { path: '/Docs/./plan.txt', shareType: '3' }), 'that is not a path');
  assert.equal(await msg('ana', 'POST', '', { path: `/${'a'.repeat(4096)}`, shareType: '3' }), 'that is not a path');
  assert.equal(await msg('ana', 'POST', '', { path: '/Docs\u0007', shareType: '3' }), 'that is not a path');
  assert.equal(await msg('ana', 'POST', '', { path: '/Docs', shareType: '3', note: 'n'.repeat(1001) }), 'the note is too long');
  assert.equal(await msg('ana', 'POST', '', { path: '/Docs', shareType: '3', label: 'l'.repeat(256) }), 'the label is too long');
  assert.equal(await msg('ana', 'GET', '', { path: '/Nope' }), 'Wrong path, file/folder does not exist');
  assert.equal(await msg('ana', 'GET', '', { path: '/notes.md', subfiles: 'true' }), 'subfiles needs the path of a folder');
  assert.equal(await msg('ana', 'GET', '/1'), 'Wrong share ID, share does not exist');
  assert.equal(await msg('ana', 'PUT', '/1', { note: 'x' }), 'Wrong share ID, share does not exist');
  assert.equal(await msg('ana', 'PATCH', '/1'), 'method not allowed');
  assert.equal(await msg('ana', 'POST', '/1'), 'POST is for creating a share');
  assert.equal(await msg('ana', 'PUT', ''), 'PUT needs a share id');
  assert.equal(await msg('ana', 'DELETE', ''), 'DELETE needs a share id');
  assert.equal((await call('ana', 'DELETE', '')).status, 405);
  const { ocs } = world();
  assert.equal(JSON.parse((await ocs.handle({ method: 'GET', path: '/elsewhere', user: 'ana', headers: { 'ocs-apirequest': 'true', accept: 'application/json' } })).body).ocs.meta.message, 'not found');
  assert.equal(JSON.parse((await ocs.handle({ method: 'GET', path: BASEPATH, user: 'ana', headers: { accept: 'application/json' } })).body).ocs.meta.message, 'The OCS-APIRequest header is required');
  const bad = await ocs.handle({ method: 'POST', path: BASEPATH, user: 'ana', body: '{nope', headers: { 'ocs-apirequest': 'true', 'content-type': 'application/json' } });
  assert.equal(bad.status, 400);
  assert.deepEqual(JSON.parse(bad.body).ocs, { meta: { status: 'failure', statuscode: 400, message: 'the body could not be read' }, data: [] }, 'a body that is JSON by its type answers in JSON');
});

test('limits are inclusive: the longest note, label and name allowed are allowed', async () => {
  const { call } = world();
  assert.equal((await call('ana', 'POST', '', { path: '/Docs', shareType: '3', note: 'n'.repeat(1000), label: 'l'.repeat(255) })).status, 200);
  const long = 'z'.repeat(255);
  const v = variant({ userExists: async (u) => u === long || u === 'bo' });
  assert.equal((await v.call('ana', 'POST', '', { path: '/Docs', shareType: '0', shareWith: long })).status, 200, 'a 255-character name');
  const over = await v.call('ana', 'POST', '', { path: '/Docs', shareType: '0', shareWith: `${long}z` });
  assert.equal(over.status, 400);
  assert.match(meta(over).message, /who to share with/);
  assert.equal((await call('ana', 'POST', '', { path: `/${'a'.repeat(4094)}`, shareType: '3' })).status, 404, 'a path of 4096 characters is a path');
  const s = data(await call('ana', 'POST', '', { path: '/Docs', shareType: '3' }));
  assert.equal((await call('ana', 'PUT', `/${s.id}`, { note: 'n'.repeat(1000), label: 'l'.repeat(255) })).status, 200);
  const longNote = await call('ana', 'PUT', `/${s.id}`, { note: 'n'.repeat(1001) });
  assert.equal(longNote.status, 400);
  assert.equal(meta(longNote).message, 'the note is too long');
  const longLabel = await call('ana', 'PUT', `/${s.id}`, { label: 'l'.repeat(256) });
  assert.equal(longLabel.status, 400);
  assert.equal(meta(longLabel).message, 'the label is too long');
  const relabelled = data(await call('ana', 'PUT', `/${s.id}`, { label: 'press' }));
  assert.equal(relabelled.label, 'press');
  assert.equal(relabelled.note, 'n'.repeat(1000), 'what is not sent is kept');
});

test('public upload and permissions as spelled by different clients', async () => {
  const { call } = world();
  for (const yes of ['true', '1', 'yes', 'on']) assert.equal(data(await call('ana', 'POST', '', { path: '/Docs', shareType: '3', publicUpload: yes })).permissions, READ | UPDATE | CREATE | DELETE, yes);
  for (const no of ['false', '0', '']) assert.equal(data(await call('ana', 'POST', '', { path: '/Docs', shareType: '3', publicUpload: no })).permissions, READ, JSON.stringify(no));
  const empty = data(await call('ana', 'POST', '', { path: '/Docs', shareType: '0', shareWith: 'bo', permissions: '' }));
  assert.equal(empty.permissions, ALL, 'an empty permissions field is the default');
  for (const bad of ['12x', 'x12', '1234567']) assert.equal((await call('ana', 'POST', '', { path: '/Docs', shareType: '0', shareWith: 'bo', permissions: bad })).status, 400, bad);
  assert.equal((await call('ana', 'POST', '', { path: '/Docs', shareType: '0', shareWith: 'bo', permissions: '33' })).status, 400, 'beyond every bit there is');
  assert.equal((await call('ana', 'POST', '', { path: '/Docs', shareType: '00', shareWith: 'bo' })).status, 200, 'a share type with a leading zero is still 0');
});

test('changing a share: what applies to links, files and people', async () => {
  const { call } = world();
  const link = data(await call('ana', 'POST', '', { path: '/Docs', shareType: '3' }));
  assert.equal(data(await call('ana', 'PUT', `/${link.id}`, { permissions: String(READ | SHARE) })).permissions, READ, 'a link never shares on');
  assert.equal(data(await call('ana', 'PUT', `/${link.id}`, { permissions: '' })).permissions, READ, 'an empty field changes nothing');
  for (const bad of ['33', '2']) assert.equal(meta(await call('ana', 'PUT', `/${link.id}`, { permissions: bad })).message, 'invalid permissions', bad);
  assert.equal(data(await call('ana', 'PUT', `/${link.id}`, { publicUpload: 'true', permissions: '1' })).permissions, READ | UPDATE | CREATE | DELETE, 'publicUpload wins');
  assert.equal(data(await call('ana', 'PUT', `/${link.id}`, { publicUpload: 'false', permissions: String(READ | UPDATE) })).permissions, READ | UPDATE, 'turning upload off with permissions keeps them');
  assert.equal(data(await call('ana', 'PUT', `/${link.id}`, { publicUpload: 'false' })).permissions, READ);
  assert.equal(data(await call('ana', 'PUT', `/${link.id}`, { password: 'a long password' })).password, 'redacted');
  assert.equal(data(await call('ana', 'PUT', `/${link.id}`, { note: 'kept' })).password, 'redacted', 'a change that does not name the password keeps it');
  const fileLink = data(await call('ana', 'POST', '', { path: '/notes.md', shareType: '3' }));
  const up = await call('ana', 'PUT', `/${fileLink.id}`, { publicUpload: 'true' });
  assert.equal(up.status, 403);
  assert.equal(meta(up).message, 'Public upload is only possible for publicly shared folders');
  assert.equal(data(await call('ana', 'PUT', `/${fileLink.id}`, { permissions: '31' })).permissions, READ | UPDATE, 'a file link holds no more than a file can, and never share');
  const person = data(await call('ana', 'POST', '', { path: '/notes.md', shareType: '0', shareWith: 'bo', permissions: '1' }));
  assert.equal(data(await call('ana', 'PUT', `/${person.id}`, { permissions: '31' })).permissions, FILE_MAX, 'a file share holds no more than a file can');
  const pUp = await call('ana', 'PUT', `/${person.id}`, { publicUpload: 'true' });
  assert.equal(pUp.status, 403);
  assert.equal(data(await call('ana', 'PUT', `/${person.id}`, { publicUpload: 'false' })).permissions, FILE_MAX, 'publicUpload means nothing to a person share');
  const pw = await call('ana', 'PUT', `/${person.id}`, { password: '' });
  assert.equal(pw.status, 400);
  assert.equal(meta(pw).message, 'Passwords are only for public links');
  assert.equal(data(await call('ana', 'PUT', `/${person.id}`, { expireDate: '2026-12-01' })).expiration, '2026-12-01 00:00:00', 'the link limit does not apply to people');
  assert.equal(data(await call('ana', 'PUT', `/${person.id}`, { expireDate: '' })).expiration, null);
});

test('a share with a person: its own defaults, expiry beyond the link limit, and a note', async () => {
  const { call } = world();
  const s = data(await call('ana', 'POST', '', { path: '/Docs', shareType: '0', shareWith: 'bo', expireDate: '2026-12-01', note: 'for you' }));
  assert.equal(s.permissions, ALL);
  assert.equal(s.expiration, '2026-12-01 00:00:00');
  assert.equal(s.note, 'for you');
  assert.equal(s.url, undefined, 'only a link has an address');
  assert.equal(s.token, null);
  const g = data(await call('ana', 'POST', '', { path: '/notes.md', shareType: '1', shareWith: 'team', expireDate: '2026-03-11' }));
  assert.equal(g.expiration, '2026-03-11 00:00:00');
  assert.equal(g.note, '', 'no note is an empty one');
  assert.equal(g.label, '');
});

test('expiry boundaries: the last allowed day, a day that has just ended, and required expiry', async () => {
  const midnight = Date.UTC(2026, 2, 10);
  const v = variant({}, { now: () => midnight });
  assert.equal((await v.call('ana', 'POST', '', { path: '/Docs', shareType: '3', expireDate: '2026-04-09' })).status, 200, '30 days ahead is allowed');
  assert.equal((await v.call('ana', 'POST', '', { path: '/Docs', shareType: '3', expireDate: '2026-04-10' })).status, 400);
  const ended = await v.call('ana', 'POST', '', { path: '/Docs', shareType: '3', expireDate: '2026-03-09' });
  assert.equal(ended.status, 400, 'a day that ended at this very moment is past');
  assert.equal(meta(ended).message, 'Expiration date is in the past');
  for (const bad of ['2026-03-12x', 'x2026-03-12', '2026-03-12T10:00']) assert.equal(meta(await v.call('ana', 'POST', '', { path: '/Docs', shareType: '3', expireDate: bad })).message, 'Invalid date. Format must be YYYY-MM-DD', bad);
  const must = variant({}, { enforceLinkExpiry: true });
  const none = await must.call('ana', 'POST', '', { path: '/Docs', shareType: '3' });
  assert.equal(none.status, 400);
  assert.equal(meta(none).message, 'An expiration date is required for links');
  assert.equal((await must.call('ana', 'POST', '', { path: '/Docs', shareType: '0', shareWith: 'bo' })).status, 200, 'people need no expiry');
  const l = data(await must.call('ana', 'POST', '', { path: '/Docs', shareType: '3', expireDate: '2026-03-20' }));
  const cleared = await must.call('ana', 'PUT', `/${l.id}`, { expireDate: '' });
  assert.equal(cleared.status, 400);
  assert.equal(meta(cleared).message, 'An expiration date is required for links');
  assert.equal((await must.call('ana', 'PUT', `/${l.id}`, { note: 'x' })).status, 200, 'a change that leaves the expiry alone is fine');
  const p = data(await must.call('ana', 'POST', '', { path: '/notes.md', shareType: '0', shareWith: 'bo', expireDate: '2026-03-20' }));
  assert.equal((await must.call('ana', 'PUT', `/${p.id}`, { expireDate: '' })).status, 200, 'a person share may lose its expiry');
  const unlimited = variant({}, { enforceLinkExpiry: true, maxLinkDays: undefined as unknown as number });
  assert.equal((await unlimited.call('ana', 'POST', '', { path: '/Docs', shareType: '3' })).status, 200, 'without a longest life there is nothing to require');
  assert.equal((await unlimited.call('ana', 'POST', '', { path: '/Docs', shareType: '3', expireDate: '2027-01-01' })).status, 200);
});

test('ids: many digits are an id; anything else is not', async () => {
  const { call } = world();
  for (let i = 0; i < 12; i++) await call('ana', 'POST', '', { path: '/Docs', shareType: '3' });
  assert.equal(data(await call('ana', 'GET', '/12'))[0].id, '12');
});

test('who sees which shares in the lists', async () => {
  const v = variant({ groupsOf: async (u) => (u === 'cy' ? ['team', 'bo'] : u === 'bo' ? ['team'] : []) });
  await v.call('ana', 'POST', '', { path: '/Docs', shareType: '0', shareWith: 'bo', permissions: String(READ | SHARE) });
  await v.call('ana', 'POST', '', { path: '/notes.md', shareType: '0', shareWith: 'bo' });
  await v.call('ana', 'POST', '', { path: '/Docs/plan.txt', shareType: '3' });
  const ids = async (u: string, p: Record<string, string> = {}) => data(await v.call(u, 'GET', '', p)).map((s: { id: string }) => s.id);
  assert.deepEqual(await ids('cy', { shared_with_me: 'true' }), [], 'a person share to bo is not cy’s, though cy is in a group called bo');
  assert.equal((await v.call('cy', 'GET', '/1')).status, 404);
  assert.deepEqual(await ids('bo', { shared_with_me: 'true' }), ['1', '2']);
  assert.deepEqual(await ids('bo', { shared_with_me: 'true', path: '/Docs' }), ['1']);
  assert.deepEqual(await ids('bo', { shared_with_me: 'true', path: '/Docs/plan.txt' }), [], 'only shares on that very item');
  assert.deepEqual(await ids('ana', { path: '' }), ['1', '2', '3'], 'an empty path is no path');
  await v.call('bo', 'POST', '', { path: '/Docs/plan.txt', shareType: '3' });
  assert.deepEqual(await ids('ana', { path: '/Docs', subfiles: 'true' }), ['3'], 'only the caller’s own shares inside');
  assert.deepEqual(await ids('bo', { path: '/Docs', subfiles: 'true' }), ['4']);
});

test('can_delete is only for those who may: a person share seen by someone else is not theirs to remove', async () => {
  const { call } = world();
  await call('ana', 'POST', '', { path: '/Docs', shareType: '0', shareWith: 'bo', permissions: String(READ | SHARE) });
  await call('ana', 'POST', '', { path: '/Docs', shareType: '0', shareWith: 'cy', permissions: String(READ) });
  const seen = data(await call('bo', 'GET', '', { path: '/Docs', reshares: 'true' }));
  assert.deepEqual(seen.map((s: { can_delete: boolean }) => s.can_delete), [true, false], 'his own to leave; cy’s is not his');
  assert.deepEqual(seen.map((s: { can_edit: boolean }) => s.can_edit), [false, false]);
});

test('the owner who may not reshare still sees every share on what they own; others who may not see their own', async () => {
  const v = variant({ permissionsOf: async (user, id) => (user === 'ana' ? READ : id === 1 && user === 'bo' ? READ | SHARE : 0) });
  await v.grants.create({ resource: 1, resourceKind: 'folder', by: 'bo', giverHas: ALL, kind: 'link' });
  assert.equal(data(await v.call('ana', 'GET', '', { path: '/Docs', reshares: 'true' })).length, 1);
});

test('what an item holds for the asker: a file never create, whatever the store says', async () => {
  const v = variant({ permissionsOf: async () => ALL });
  const s = data(await v.call('ana', 'POST', '', { path: '/notes.md', shareType: '3' }));
  assert.equal(s.item_permissions, ALL & ~CREATE);
  const f = data(await v.call('ana', 'POST', '', { path: '/Docs', shareType: '3' }));
  assert.equal(f.item_permissions, ALL, 'a folder keeps create');
});

test('the type of an item the store does not name: a folder is a folder, anything else is bytes', async () => {
  const v = variant({ byId: async (id) => (id === 1 ? { id: 1, kind: 'folder', path: '/Docs', owner: 'ana' } : { id, kind: 'file', path: '/x', owner: 'ana' }) });
  assert.equal(data(await v.call('ana', 'POST', '', { path: '/Docs', shareType: '3' })).mimetype, 'httpd/unix-directory');
  assert.equal(data(await v.call('ana', 'POST', '', { path: '/notes.md', shareType: '3' })).mimetype, 'application/octet-stream');
});

test('the address of a link: the base without any trailing slashes', async () => {
  const v = variant({}, { baseUrl: 'https://cloud.example.org//' });
  const s = data(await v.call('ana', 'POST', '', { path: '/Docs', shareType: '3' }));
  assert.equal(s.url, `https://cloud.example.org/s/${s.token}`);
  const top = variant({ byId: async (id) => ({ id, kind: 'folder', path: '/', owner: 'ana' }) });
  assert.equal(data(await top.call('ana', 'POST', '', { path: '/Docs', shareType: '3' })).file_target, '/', 'the top has no name');
});

test('the header check can be turned off for a caller that does its own; errors that are not refusals are not swallowed', async () => {
  const off = variant({}, { requireHeader: false });
  assert.equal((await off.ocs.handle({ method: 'GET', path: BASEPATH, user: 'ana' })).status, 200, 'no headers at all');
  const { ocs } = world();
  const none = await ocs.handle({ method: 'GET', path: BASEPATH, user: 'ana' });
  assert.equal(none.status, 412, 'no headers at all is no header');
  assert.equal(none.headers['cache-control'], 'no-store');
  assert.match(none.headers['content-type']!, /^text\/xml/);
  const broken = variant({ find: async () => { throw new RangeError('the store is down'); } });
  await assert.rejects(broken.call('ana', 'POST', '', { path: '/Docs', shareType: '3' }), RangeError);
});

test('JSON is answered when the query says format=json', async () => {
  const { ocs } = world();
  const r = await ocs.handle({ method: 'GET', path: BASEPATH, user: 'ana', query: { format: 'json' }, headers: { 'ocs-apirequest': 'true' } });
  assert.match(r.headers['content-type']!, /json/);
  assert.equal(JSON.parse(r.body).ocs.meta.status, 'ok');
  const x = await ocs.handle({ method: 'GET', path: BASEPATH, user: 'ana', headers: { 'ocs-apirequest': 'true', 'content-type': 'text/plain' } });
  assert.match(x.headers['content-type']!, /xml/);
  const asked = await ocs.handle({ method: 'GET', path: BASEPATH, user: 'ana', headers: { 'ocs-apirequest': 'true', accept: 'text/xml' } });
  assert.match(asked.headers['content-type']!, /xml/, 'an app that accepts XML gets XML');
});

test('request parameters: edge cases of the body', () => {
  assert.deepEqual({ ...parseParams('', 'application/json', { a: '1' }) }, { a: '1' }, 'an empty JSON body is no parameters');
  assert.deepEqual({ ...parseParams('{"b":"2"}', 'Application/JSON; charset=utf-8', { a: '1' }) }, { a: '1', b: '2' });
  for (const b of ['null', '5', '"x"']) assert.throws(() => parseParams(b, 'application/json'), /must be an object/, b);
  assert.deepEqual(Object.keys(parseParams('{"__proto__":"x","a":"1"}', 'application/json')), ['a']);
  assert.deepEqual({ ...parseParams('a=1', 'text/plain') }, { a: '1' }, 'anything not JSON is read as a form');
});

test('XML: apostrophes escaped, nothing for undefined, odd keys become items, empty objects are empty', () => {
  assert.equal(toXml({ ocs: { a: "it's", b: undefined, '1x': 'n', 'x y': 'm', c: {}, d: { e: null } } }), '<?xml version="1.0"?>\n<ocs><a>it&apos;s</a><b/><item>n</item><item>m</item><c/><d><e/></d></ocs>');
  assert.equal(toXml({ ocs: { 'ok-1.x_y': 'v' } }), '<?xml version="1.0"?>\n<ocs><ok-1.x_y>v</ok-1.x_y></ocs>');
});

test('only the shares path itself is answered', async () => {
  const { ocs } = world();
  for (const path of [`/x${BASEPATH}`, `${BASEPATH}/1/extra`, `${BASEPATH}x`, `${BASEPATH}/`]) {
    const r = await ocs.handle({ method: 'GET', path, user: 'ana', headers: { 'ocs-apirequest': 'true', accept: 'application/json' } });
    assert.equal(r.status, path === `${BASEPATH}/` ? 200 : 404, path);
  }
});

test('numbers, paths and days at their edges', async () => {
  const { call } = world();
  assert.equal((await call('ana', 'POST', '', { path: `/${'a'.repeat(4095)}`, shareType: '3' })).status, 404, 'a path of 4096 characters is still a path');
  for (const bad of ['x12', '12x']) {
    assert.equal(meta(await call('ana', 'POST', '', { path: '/Docs', shareType: '0', shareWith: 'bo', permissions: bad })).message, 'permissions must be a whole number', bad);
    assert.equal(meta(await call('ana', 'POST', '', { path: '/Docs', shareType: bad, shareWith: 'bo' })).message, 'shareType must be a whole number', bad);
  }
  const s = data(await call('ana', 'POST', '', { path: '/Docs', shareType: '3', publicUpload: 'true' }));
  assert.equal(meta(await call('ana', 'PUT', `/${s.id}`, { permissions: 'x' })).message, 'permissions must be a whole number');
  for (const bad of ['2026-04-31', '+002026-03-12']) assert.equal(meta(await call('ana', 'POST', '', { path: '/Docs', shareType: '3', expireDate: bad })).message, 'Invalid date. Format must be YYYY-MM-DD', bad);
  assert.equal(data(await call('ana', 'PUT', `/${s.id}`, { note: 'x' })).permissions, READ | UPDATE | CREATE | DELETE, 'a change that does not mention upload keeps it');
  const far = await call('ana', 'PUT', `/${s.id}`, { expireDate: '2026-12-01' });
  assert.equal(far.status, 400);
  assert.equal(meta(far).message, 'Cannot set expiration date more than 30 days in the future');
});

test('a share to a group named like a person is a group share all the same', async () => {
  const member = variant({ groupExists: async (g) => g === 'cy' || g === 'team', groupsOf: async (u) => (u === 'cy' ? ['team', 'cy'] : []) });
  const g = data(await member.call('ana', 'POST', '', { path: '/Docs', shareType: '1', shareWith: 'cy' }));
  const seen = data(await member.call('cy', 'GET', `/${g.id}`))[0];
  assert.equal(seen.can_delete, true, 'a member may leave it, whatever the group is called');
  const outsider = variant({ groupExists: async (g) => g === 'cy', groupsOf: async () => ['team'] });
  await outsider.call('ana', 'POST', '', { path: '/Docs', shareType: '1', shareWith: 'cy' });
  assert.deepEqual(data(await outsider.call('cy', 'GET', '', { shared_with_me: 'true' })), [], 'cy is not in the group called cy');
  assert.equal((await outsider.call('cy', 'GET', '/1')).status, 404, 'so the share is not hers to read');
  assert.equal((await outsider.call('cy', 'DELETE', '/1')).status, 404, 'nor to leave');
});

test('the maker of a reshare changes it; a person share’s folder takes no public upload', async () => {
  const { call } = world();
  await call('ana', 'POST', '', { path: '/Docs', shareType: '0', shareWith: 'bo', permissions: String(READ | UPDATE | SHARE) });
  const re = data(await call('bo', 'POST', '', { path: '/Docs', shareType: '0', shareWith: 'cy', permissions: String(READ) }));
  assert.equal(data(await call('bo', 'PUT', `/${re.id}`, { permissions: String(READ | UPDATE) })).permissions, READ | UPDATE);
  const up = await call('ana', 'PUT', '/1', { publicUpload: 'true' });
  assert.equal(up.status, 403);
  assert.equal(meta(up).message, 'Public upload is only possible for publicly shared folders');
});

test('without a longest life for links, a link may lose its expiry even where expiry is required', async () => {
  const v = variant({}, { enforceLinkExpiry: true, maxLinkDays: undefined as unknown as number });
  const l = data(await v.call('ana', 'POST', '', { path: '/Docs', shareType: '3', expireDate: '2026-03-20' }));
  assert.equal((await v.call('ana', 'PUT', `/${l.id}`, { expireDate: '' })).status, 200);
});
