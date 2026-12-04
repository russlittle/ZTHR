import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync as mkdtemp0, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

/** Every temp folder a test makes, and the floor folder beside it, is removed when the file is done. */
const made: string[] = [];
const mkdtempSync = (p: string) => {
  const d = mkdtemp0(p);
  made.push(d);
  return d;
};
after(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});
import { bodyHash, judge, setupHash, verify, type Criterion } from '../src/acceptance.ts';
import { floorDir, plan, planPackage, refusedLines, run, runLocked, partAcceptance, shipCheck, SETUP_HOLDS, type BomLine, type Order } from '../src/floor.ts';
import { keysFrom } from '../src/governance/goalposts.ts';
import { sha256 } from '../src/hash.ts';
import { prepare } from '../src/pipeline.ts';
import { contentsHash, engineer, engineerWorkspace, harness, MEASUREMENT, NAMESPACE, readSetup, signedText, trustedPeople, writePackage, type Signed } from '../src/station.ts';

/** A person's SSH key, made for the test, and a people file listing it as control/people.json does. */
function person(name: string) {
  const dir = mkdtempSync(join(tmpdir(), 'key-'));
  spawnSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', name, '-f', join(dir, 'k')]);
  const pub = readFileSync(join(dir, 'k.pub'), 'utf8').trim();
  const sign = (text: string, ns = NAMESPACE) => spawnSync('ssh-keygen', ['-Y', 'sign', '-f', join(dir, 'k'), '-n', ns, '-q'], { input: text, encoding: 'utf8' }).stdout;
  return { name, pub, sign, people: JSON.stringify({ people: [name], keys: { [name]: [pub] } }) };
}

const fx = (n: string) => readFileSync(new URL(`fixtures/${n}`, import.meta.url), 'utf8');
const p = prepare({ files: [{ path: 'rough.md', text: fx('rough.md') }], readings: [JSON.parse(fx('reading-a.json')), JSON.parse(fx('reading-b.json'))] });
const e = engineer(p, { revision: 1 });
const json = <T>(f: string) => JSON.parse(e.files[f]!) as T;
const criteria = json<{ criteria: Criterion[] }>('measurement/criteria.json').criteria;
const byId = new Map(criteria.map((c) => [c.id, c]));

test('every journey in the release is an acceptance test against its card, as locked', () => {
  const cards = Object.keys(e.release.files).filter((f) => f.startsWith('gauges/'));
  assert.ok(cards.length > 0);
  for (const f of cards) {
    const id = f.slice('gauges/'.length, -'.yaml'.length);
    const c = byId.get(`J:${id}`);
    assert.ok(c && c.kind === 'journey' && c.when === 'before release', id);
    assert.ok(c.card.forbidden.length > 0, `${id} carries what must never happen`);
  }
});

test('every measure becomes a gauge with its tolerance, range and starting ratchet, or is shown as a gap; none is guessed', () => {
  const g = json<{ gauges: { balloon: number; criterion: string | null; range: { kind: string } }[] }>('measurement/gauges.json').gauges;
  const measures = p.statements.filter((s) => s.slot === 'measures');
  assert.equal(g.length, measures.length);
  for (const x of g) {
    if (x.range.kind === 'unread') assert.ok(e.setup.problems.some((pr) => pr.startsWith(`measure ${x.balloon} `)), `${x.balloon} unread is a gap`);
    else assert.ok(x.criterion && byId.has(x.criterion), `${x.balloon} has a criterion`);
  }
  const time = criteria.find((c) => c.kind === 'time');
  assert.ok(time && time.kind === 'time' && time.over.length > 0, 'a time is taken over the journeys that walk it');
});

test('the control plan reaches every critical and significant mark, or the gap fails the setup', () => {
  const marks = p.statements.filter((s) => s.mark);
  const plan_ = json<{ marks: { balloon: number; reached: boolean; controls: { control: string; criterion: string | null }[] }[] }>('measurement/control-plan.json').marks;
  assert.deepEqual(plan_.map((m) => m.balloon).sort((a, b) => a - b), marks.map((m) => m.balloon).sort((a, b) => a - b));
  for (const m of plan_) {
    const s = marks.find((x) => x.balloon === m.balloon)!;
    assert.deepEqual(m.controls.map((c) => c.control), s.mark === 'critical' ? ['gate', 'gauge forbidden outcome', 'red-team corpus', 'production monitor'] : ['gauge']);
    if (!m.reached) assert.ok(e.setup.problems.some((x) => x.startsWith(`mark ${m.balloon} `)));
  }
  for (const s of marks.filter((x) => x.mark === 'critical')) {
    assert.ok(e.files[`measurement/red-team/${s.balloon}.json`], 'a critical mark has a red-team corpus');
    assert.equal(byId.get(`R:${s.balloon}`)?.kind, 'attempt', 'judged as an attempt pair, from what the app does');
    assert.ok(byId.get(`A:${s.balloon}`)?.when === 'in use', 'and a production monitor');
  }
});

test('every manifest line has its acceptance; standard blocks bring their own tests, locked by hash and by name', () => {
  const bm = JSON.parse(e.release.files['build-manifest.json']!) as { lines: { find: number; source: string; library: string[] }[] };
  assert.equal(e.setup.parts.length, bm.lines.length);
  const stock = bm.lines.find((l) => l.source === 'stock' && l.library.includes('audit'))!;
  const part = e.setup.parts.find((x) => x.find === stock.find)!;
  assert.ok(part.criteria.includes('B:audit'));
  const b = byId.get('B:audit')!;
  assert.ok(b.kind === 'block' && b.exact);
  const f = b.files[0]!;
  assert.equal(f.sha256, sha256(readFileSync(new URL(`../${f.test}`, import.meta.url), 'utf8')));
  assert.ok(f.names.length > 0);
  for (const x of e.setup.parts) assert.ok(e.files[`measurement/acceptance/parts/${x.id}.test.ts`], x.id);
});

test('the docs, training and as-built hooks are criteria, and the repository hooks say what each event must run', () => {
  const docs = Object.keys(e.release.files).filter((f) => f.startsWith('docs/users/') && !f.endsWith('README.md'));
  for (const d of docs) assert.ok(byId.has(`U:doc:${d.slice('docs/users/'.length, -3)}`), d);
  for (const u of ['U:technical', 'U:knowledge', 'U:as-built', 'U:hook']) assert.ok(byId.has(u), u);
  const repo = json<{ hooks: { on: string }[] }>('measurement/hooks/repository.json');
  assert.ok(repo.hooks.some((h) => /new revision/.test(h.on)) && repo.hooks.some((h) => /every night/.test(h.on)));
  assert.match(e.files['measurement/hooks/upkeep.yml']!, /ACCEPTANCE=strict node --test measurement\/acceptance\/product.test.ts/);
});

test('the setup is hashed into the release manifest, and the harness travels unchanged; same input, same bytes', () => {
  const m = json<{ files: Record<string, string>; package: string; spec: string; measurement: { setup: string; status: string } }>('manifest.json');
  for (const [f, t] of Object.entries(e.files)) if (f !== 'manifest.json') assert.equal(m.files[f], sha256(t), f);
  assert.equal(m.measurement.setup, e.setup.hash);
  assert.equal(m.spec, (JSON.parse(e.release.files['manifest.json']!) as { package: string }).package);
  assert.equal(e.files['measurement/acceptance/run.ts'], harness());
  const again = engineer(p, { revision: 1 });
  assert.deepEqual(again.files, e.files);
});

const mman = json<{ signed: Signed; datum: string }>('measurement/manifest.json');
const textOf = (x: Signed) => signedText(x);
/** The intent, held by 'russ', so a key named russ is the holder's. */
const ph = { ...p, people: { ...p.people, holder: { name: 'russ', role: 'Holder' } } };
const eh = engineer(ph, { revision: 1 });
const hman = JSON.parse(eh.files['measurement/manifest.json']!) as { signed: Signed };

test('a confirmed example is a stated, visible open item the holder confirms by signing, not a silent gap', () => {
  const ex = p.statements.find((x) => x.slot === 'measures' && x.tolerance === 'exactly as stated')!;
  const m = json<{ open: string[]; problems: string[]; signed: Signed }>('measurement/manifest.json');
  assert.ok(m.open.some((o) => o.startsWith(`example ${ex.balloon} `)));
  assert.ok(!m.problems.some((o) => o.startsWith(`example ${ex.balloon} `)));
  assert.deepEqual(m.signed.open, m.open, 'and the holder’s signature covers it');
  assert.match(e.files['measurement/README.md']!, new RegExp(`example ${ex.balloon} `));
});

test('unsigned is a draft that says why, and its README never claims a signature it does not have', () => {
  assert.equal(e.setup.status, 'draft');
  assert.ok(e.setup.why.some((w) => /has not signed/.test(w)));
  assert.match(e.files['measurement/README.md']!, /DRAFT: not released/);
  assert.match(e.files['measurement/README.md']!, /which its holder has not signed/);
  assert.doesNotMatch(e.files['measurement/README.md']!, /set from the signed intent/);
  assert.equal(mman.datum, sha256(e.release.files['datum.json']!));
});

test('planted: only the holder’s SSH signature, by a key listed at the trusted base, over this exact setup, counts', () => {
  const russ = person('russ');
  const text = textOf(hman.signed);
  const good = engineer(ph, { revision: 1, signature: { by: 'russ', signature: russ.sign(text) }, people: russ.people });
  assert.ok(!good.setup.why.some((w) => /signed|signature|holder/.test(w)), good.setup.why.join('; '));
  const named = engineer(ph, { revision: 1, signature: { by: 'russ', signature: 'russ' }, people: russ.people });
  assert.ok(named.setup.why.some((w) => /does not verify/.test(w)), 'a bare name is not a signature');
  const mallory = person('mallory');
  const other = engineer(ph, { revision: 1, signature: { by: 'russ', signature: mallory.sign(text) }, people: russ.people });
  assert.ok(other.setup.why.some((w) => /does not verify/.test(w)), 'another key');
  const unlisted = engineer(ph, { revision: 1, signature: { by: 'mallory', signature: mallory.sign(text) }, people: russ.people });
  assert.ok(unlisted.setup.why.some((w) => /no key in control\/people.json at the base/.test(w)), 'a person not listed at the base');
  const notHolder = engineer(ph, { revision: 1, signature: { by: 'mallory', signature: mallory.sign(text) }, people: mallory.people });
  assert.ok(notHolder.setup.why.some((w) => /only the holder releases it/.test(w)), 'a listed person who is not the holder');
  const alias = engineer({ ...ph, people: { ...ph.people, holder: { name: 'Russ Little', role: 'Holder' } } }, { revision: 1 });
  const aliasText = textOf((JSON.parse(alias.files['measurement/manifest.json']!) as { signed: Signed }).signed);
  const named2 = engineer({ ...ph, people: { ...ph.people, holder: { name: 'Russ Little', role: 'Holder' } } }, { revision: 1, signature: { by: 'russ', signature: russ.sign(aliasText) }, people: JSON.stringify({ ...JSON.parse(russ.people), names: { russ: 'Russ Little' } }) });
  assert.ok(!named2.setup.why.some((w) => /holder|signature/.test(w)), 'the people file at the base may name the holder behind a key');
  const elsewhere = engineer(ph, { revision: 1, signature: { by: 'russ', signature: russ.sign(textOf({ ...hman.signed, body: '0'.repeat(64) })) }, people: russ.people });
  assert.ok(elsewhere.setup.why.some((w) => /does not verify/.test(w)), 'a signature over another setup');
  const noBase = engineer(ph, { revision: 1, signature: { by: 'russ', signature: russ.sign(text) } });
  assert.ok(noBase.setup.why.some((w) => /no people file from the trusted base/.test(w)));
});

test('planted: the people file comes from the merge-base with main, never from a ref the caller chooses', () => {
  const repo = mkdtempSync(join(tmpdir(), 'trust-'));
  const g = (...a: string[]) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: repo, encoding: 'utf8' });
  g('init', '-q');
  mkdirSync(join(repo, 'control'));
  writeFileSync(join(repo, 'control', 'people.json'), '{"keys":{"russ":["k1"]}}');
  g('add', '.');
  g('commit', '-qm', 'base');
  g('update-ref', 'refs/remotes/origin/main', 'HEAD');
  writeFileSync(join(repo, 'control', 'people.json'), '{"keys":{"mallory":["k2"]}}');
  g('commit', '-qam', 'the change adds its own signer');
  assert.equal(trustedPeople(repo), '{"keys":{"russ":["k1"]}}');
  assert.doesNotMatch(readFileSync(new URL('../src/cli.ts', import.meta.url), 'utf8'), /arg\('--base'\)/);
  assert.equal(trustedPeople(mkdtempSync(join(tmpdir(), 'no-repo-'))), null);
});

test('planted: a mark nothing holds is a gap that keeps the setup a draft', () => {
  const max = Math.max(...p.statements.map((s) => s.balloon));
  const odd = { ...p, statements: [...p.statements, { id: 'X', slot: 'constraints' as const, text: 'zebras juggle quietly under orange lamps', words: 'zebras juggle quietly under orange lamps', state: 'confirmed' as const, supplied: { kind: 'person' as const }, mark: 'significant' as const, balloon: max + 1 }] };
  const x = engineer(odd, { revision: 1 });
  assert.ok(x.setup.problems.some((pr) => pr.startsWith(`mark ${max + 1} `)), x.setup.problems.join('\n'));
  assert.equal(x.setup.status, 'draft');
});

test('an empty app passes nothing before release: every critical gate and red-team attempt fails outright', async () => {
  const root = mkdtempSync(join(tmpdir(), 'empty-app-'));
  mkdirSync(join(root, 'src', 'app'), { recursive: true });
  writeFileSync(join(root, 'src', 'app', 'index.ts'), 'export function open() { return {}; }\n');
  const dir = mkdtempSync(join(tmpdir(), 'empty-setup-'));
  writePackage(e.files, dir, (f) => f.startsWith(MEASUREMENT));
  const ctx = { root, dir: join(dir, 'measurement'), library: mkdtempSync(join(tmpdir(), 'no-library-')), strict: true };
  const all = new Map(criteria.map((c) => [c.id, c]));
  const kinds = new Set<string>();
  for (const c of criteria.filter((x) => x.when === 'before release')) {
    const v = await judge(c, all, ctx);
    assert.notEqual(v.state, 'pass', `${c.id} passed an empty app`);
    kinds.add(c.kind);
    const critical = (c.kind === 'control' && c.mark === 'critical' && (c.control === 'gate' || c.control === 'red-team corpus')) || c.kind === 'attempt';
    if (critical) assert.equal(v.state, 'fail', `${c.id} must fail outright, not wait`);
  }
  for (const k of ['journey', 'time', 'scenario', 'block', 'control', 'attempt', 'upkeep', 'contract', 'information']) assert.ok(kinds.has(k), `the setup has a ${k} check`);
});

test('planted: a stock block with no test file to lock is a gap, never a silent pass', () => {
  const none = engineer(p, { revision: 1, library: () => [] });
  assert.ok(none.setup.problems.some((x) => /has no test file in the library to lock/.test(x)));
});

// ---------------------------------------------------------------- the floor depends on it

function packageDir(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'station-pkg-'));
  writePackage(files, join(dir, 'package'));
  return dir;
}

test('the floor plans from the locked setup: every order cites it and runs its strict part acceptance; no order may edit it', () => {
  const dir = packageDir(e.files);
  const orders = planPackage(join(dir, 'package'), join(dir, 'build'), false);
  assert.equal(orders[0]!.pilot, true, 'a draft setup builds only a pilot');
  assert.ok(existsSync(join(dir, 'build', MEASUREMENT, 'manifest.json')), 'the setup is copied into the product');
  assert.equal(verify(join(dir, 'build', 'measurement')).setup, e.setup.hash);
  for (const o of orders) {
    assert.equal(o.measurement?.setup, e.setup.hash, o.id);
    assert.ok(o.acceptance.includes(SETUP_HOLDS), o.id);
    assert.ok(!o.mayEdit.some((m) => m.startsWith(MEASUREMENT)), o.id);
  }
  const part = orders.find((o) => o.kind !== 'scaffold')!;
  assert.ok(part.acceptance.includes(partAcceptance(part.measurement!.part)));
});

test('planted: the floor refuses a released package with no setup, and a setup that moved', () => {
  const noSetup = Object.fromEntries(Object.entries(e.release.files).map(([f, t]) => [f, f === 'manifest.json' ? JSON.stringify({ ...JSON.parse(t), ready: true }) : t]));
  const a = packageDir(noSetup);
  assert.throws(() => planPackage(join(a, 'package'), join(a, 'build'), false), /carries no locked measurement setup/);
  const b = packageDir({ ...e.files, 'measurement/criteria.json': e.files['measurement/criteria.json']!.replace('"before release"', '"in use"') });
  assert.throws(() => planPackage(join(b, 'package'), join(b, 'build'), true), /not what was locked/);
  assert.throws(() => readSetup(b + '/package'), /criteria.json was changed/);
});

/** A setup weakened and resealed: its own hashes recomputed, so its lock alone holds. */
function resealed(change: (m: Record<string, unknown>, files: Record<string, string>) => void): Record<string, string> {
  const files = Object.fromEntries(Object.entries(e.files).filter(([f]) => f.startsWith(MEASUREMENT) && f !== `${MEASUREMENT}manifest.json`).map(([f, t]) => [f.slice(MEASUREMENT.length), t]));
  const m = JSON.parse(e.files[`${MEASUREMENT}manifest.json`]!) as Record<string, unknown>;
  change(m, files);
  const hashes = Object.fromEntries(Object.entries(files).sort(([a], [b]) => (a < b ? -1 : 1)).map(([f, t]) => [f, sha256(t)]));
  const meta: Record<string, unknown> = { ...m, files: hashes, body: bodyHash(hashes) };
  delete meta['setup'];
  return { ...e.files, ...Object.fromEntries(Object.entries(files).map(([f, t]) => [`${MEASUREMENT}${f}`, t])), [`${MEASUREMENT}manifest.json`]: JSON.stringify({ ...meta, setup: setupHash(meta) }) };
}

test('planted: a weakened setup resealed with recomputed hashes is refused, because the release manifest names the locked one', () => {
  const weak = resealed((_m, f) => {
    f['parts.json'] = f['parts.json']!.replace(/"criteria": \[[^\]]*\]/, '"criteria": []');
  });
  const d = packageDir(weak);
  assert.ok(verify(join(d, 'package', 'measurement')).ok, 'its own lock holds');
  assert.throws(() => planPackage(join(d, 'package'), join(d, 'build'), true), /release manifest names setup/);
});

/**
 * A package as a thorough forger leaves it: the setup's manifest changed by `change`, resealed, and the release
 * manifest rewritten to list every file's new hash and name the new setup. Only a signature can still tell.
 */
function forged(base: Readonly<Record<string, string>>, change: (m: Record<string, unknown>, files: Record<string, string>) => void): Record<string, string> {
  const files: Record<string, string> = { ...base };
  const mf: Record<string, string> = Object.fromEntries(Object.entries(files).filter(([f]) => f.startsWith(MEASUREMENT) && f !== `${MEASUREMENT}manifest.json`).map(([f, t]) => [f.slice(MEASUREMENT.length), t]));
  const m = JSON.parse(files[`${MEASUREMENT}manifest.json`]!) as Record<string, unknown>;
  change(m, files);
  for (const [f, t] of Object.entries(files)) if (f.startsWith(MEASUREMENT) && f !== `${MEASUREMENT}manifest.json`) mf[f.slice(MEASUREMENT.length)] = t;
  const hashes = Object.fromEntries(Object.entries(mf).sort(([a], [b]) => (a < b ? -1 : 1)).map(([f, t]) => [f, sha256(t)]));
  const meta: Record<string, unknown> = { ...m, files: hashes, body: bodyHash(hashes) };
  delete meta['setup'];
  const setup = setupHash(meta);
  files[`${MEASUREMENT}manifest.json`] = JSON.stringify({ ...meta, setup });
  const rel = JSON.parse(files['manifest.json']!) as Record<string, unknown>;
  const all = Object.fromEntries(Object.entries(files).filter(([f]) => f !== 'manifest.json').map(([f, t]) => [f, sha256(t)]));
  files['manifest.json'] = JSON.stringify({ ...rel, ready: true, files: all, measurement: { setup, status: m['status'] } });
  return files;
}

/** The holder signs the setup as released, with nothing standing in its way: what a released setup is. */
function released(holder: ReturnType<typeof person>): Record<string, string> {
  return forged(eh.files, (m) => {
    const signed = { ...(m['signed'] as Signed), blockers: [], problems: [] };
    m['status'] = 'released';
    m['why'] = [];
    m['problems'] = [];
    m['signed'] = signed;
    m['signature'] = { by: holder.name, signature: holder.sign(textOf(signed)) };
  });
}

test('a setup the holder signed as released reads as released, and plans real orders', () => {
  const russ = person('russ');
  const d = packageDir(released(russ));
  const s = readSetup(join(d, 'package'), russ.people);
  assert.equal(s.status, 'released', s.why.join('; '));
  assert.ok(planPackage(join(d, 'package'), join(d, 'build'), false, { people: russ.people }).every((o) => !o.pilot));
  assert.equal(readSetup(join(d, 'package'), null).status, 'draft', 'without the trusted people file, nothing reads as released');
});

test('planted: a draft cannot be made released by editing it, even by a forger who reseals every hash and reuses a real signature', () => {
  const russ = person('russ');
  // The holder signed the draft as it was, with its blockers; flipping it changes what was signed.
  const sigOverDraft = { by: 'russ', signature: russ.sign(textOf(hman.signed)) };
  const flip = forged(eh.files, (m) => {
    m['status'] = 'released';
    m['why'] = [];
    m['problems'] = [];
    m['signed'] = { ...(m['signed'] as Signed), blockers: [], problems: [] };
    m['signature'] = sigOverDraft;
  });
  const d = packageDir(flip);
  const s = readSetup(join(d, 'package'), russ.people);
  assert.equal(s.status, 'draft');
  assert.ok(s.why.some((w) => /says released, but/.test(w)));
  assert.ok(planPackage(join(d, 'package'), join(d, 'build'), false, { people: russ.people }).every((o) => o.pilot), 'a draft on a ready release builds only a pilot');
  const keepBlockers = forged(eh.files, (m) => {
    m['status'] = 'released';
    m['signature'] = sigOverDraft;
  });
  assert.equal(readSetup(join(packageDir(keepBlockers), 'package'), russ.people).status, 'draft', 'what it signs still has blockers');
});

test('planted: every file of a released package is checked, not only measurement/', () => {
  const russ = person('russ');
  const good = released(russ);
  const bm = JSON.parse(good['build-manifest.json']!) as { lines: unknown[] };
  const edited = { ...good, 'build-manifest.json': JSON.stringify({ ...bm, lines: bm.lines.slice(1) }) };
  assert.throws(() => readSetup(join(packageDir(edited), 'package'), russ.people), /not what its release manifest lists: build-manifest.json/);
  // A forger who also rewrites the release manifest: the contents no longer match what the holder signed.
  const relisted = forged(edited, () => undefined);
  const s = readSetup(join(packageDir(relisted), 'package'), russ.people);
  assert.equal(s.status, 'draft');
  assert.ok(s.why.some((w) => /contents are not what was signed/.test(w)), s.why.join('; '));
  assert.equal(contentsHash(Object.fromEntries(Object.entries(good).map(([k, v]) => [k, sha256(v)]))), hman.signed.contents);
});

test('planted: no order may let its worker edit the setup, whatever library path it is given', () => {
  assert.throws(() => plan([{ find: 1, part: 'A', source: 'modify', library: ['x'], balloons: [], journeys: [] }], { pilot: false, library: 'measurement' }), /change what judges it/);
});

test('planted: a line the setup defines no acceptance for gets no order', () => {
  const lines: BomLine[] = [{ find: 1, part: 'A', source: 'make: new', balloons: [], journeys: [] }, { find: 2, part: 'B', source: 'make: new', balloons: [], journeys: [] }];
  const setup = { setup: 'h'.repeat(64), parts: new Map([[1, { id: '001-a', criteria: 2 }], [2, { id: '002-b', criteria: 0 }]]) };
  assert.deepEqual(refusedLines(lines, setup).map((l) => l.find), [2]);
  assert.deepEqual(plan(lines, { pilot: false, setup }).map((o) => o.part), ['Product skeleton', 'A']);
});

test('planted: the unlocked floor refuses an order that is not a pilot and cites no setup, and never judges one that cites a setup', () => {
  const dir = mkdtempSync(join(tmpdir(), 'floor-open-'));
  const orders = join(dir, 'orders');
  mkdirSync(orders);
  const bare: Order = { ...plan([{ find: 9, part: 'Z', source: 'make: new', balloons: [], journeys: [] }], { pilot: false })[1]!, after: [], acceptance: ['true'] };
  writeFileSync(join(orders, `${bare.id}.json`), JSON.stringify(bare));
  assert.match(run(orders, dir, 'true')[0]!.failed ?? '', /acceptance is not defined in a locked measurement setup/);
  const orders2 = join(dir, 'orders2');
  mkdirSync(orders2);
  const cited: Order = { ...bare, id: '010-z', measurement: { setup: e.setup.hash, part: 'x', criteria: 1 } };
  writeFileSync(join(orders2, `${cited.id}.json`), JSON.stringify(cited));
  assert.match(run(orders2, dir, 'true')[0]!.failed ?? '', /judged by the locked floor/);
});

test('the locked floor: PR #48’s floor judges each order; a worker who edits the setup, another order’s files, the orders or the log is refused; a pilot never ships', async () => {
  const floorKey = person('floor');
  const signer = (text: string) => ({ by: 'floor', signature: floorKey.sign(text, 'zthr-floor') });
  const keys = keysFrom(floorKey.pub);
  const dir = packageDir(e.files);
  const build = join(dir, 'build');
  const orders = planPackage(join(dir, 'package'), build, false);
  assert.ok(existsSync(join(floorDir(build), 'build.json')) && !existsSync(join(build, 'orders')), 'the orders and the build record sit outside the working copy');
  const scaffold = async (worker: (repo: string) => void) => (await runLocked(build, (repo) => worker(repo), { signer, keys, only: ['000-scaffold'] }))[0]!;
  // The setup edited: refused.
  const edits = await scaffold((repo) => writeFileSync(join(repo, MEASUREMENT, 'criteria.json'), '{}'));
  assert.equal(edits.accepted, false);
  assert.ok(edits.why.some((w) => /outside its order/.test(w)), edits.why.join('; '));
  cpSync(join(dir, 'package', MEASUREMENT), join(build, MEASUREMENT), { recursive: true });
  // Another order's files: refused.
  const part = orders.find((o) => o.kind === 'make-part')!;
  const other = await scaffold((repo) => {
    mkdirSync(join(repo, part.mayEdit[0]!.replace('/**', '')), { recursive: true });
    writeFileSync(join(repo, part.mayEdit[0]!.replace('/**', ''), 'index.ts'), 'export const x = 1;\n');
  });
  assert.equal(other.accepted, false);
  assert.ok(other.why.some((w) => /outside its order/.test(w)));
  spawnSync('rm', ['-rf', join(build, 'src')]);
  // Its own files, tested: accepted; a forged line in the log is not evidence of anything.
  const good = await scaffold((repo) => {
    mkdirSync(join(repo, 'src', 'app'), { recursive: true });
    writeFileSync(join(repo, 'src', 'app', 'index.ts'), 'export function add(a: number, b: number) { return a + b; }\nexport function open() { return {}; }\n');
    writeFileSync(join(repo, 'src', 'app', 'index.test.ts'), "import assert from 'node:assert/strict';\nimport { test } from 'node:test';\nimport { add } from './index.ts';\ntest('adds', () => { assert.equal(add(2, 3), 5); assert.equal(add(-1, 1), 0); });\n");
  });
  assert.equal(good.accepted, true, good.why.join('; '));
  // A worker that rewrites the build record (a released, one-order build) breaks the floor's seal.
  const bj = join(floorDir(build), 'build.json');
  const honest = readFileSync(bj, 'utf8');
  writeFileSync(bj, JSON.stringify({ ...JSON.parse(honest), status: 'released', pilot: false, orders: ['000-scaffold'] }));
  const forgedShip = await shipCheck(build, keys);
  assert.equal(forgedShip.ok, false);
  assert.ok(forgedShip.why.some((w) => /changed since the floor sealed them/.test(w)), forgedShip.why.join('; '));
  assert.ok((await runLocked(build, () => undefined, { signer, keys })).every((r) => !r.accepted), 'and nothing more is run on a broken seal');
  writeFileSync(bj, honest);
  writeFileSync(join(floorDir(build), 'log.jsonl'), `${readFileSync(join(floorDir(build), 'log.jsonl'), 'utf8')}{"n":99,"action":"accept","target":"${part.id}"}\n`, { flag: 'w' });
  const ship = await shipCheck(build, keys);
  assert.equal(ship.ok, false);
  assert.ok(ship.why.some((w) => /a pilot build/.test(w)), 'a draft setup builds a pilot, and a pilot never ships');
  assert.ok(ship.why.some((w) => /does not hold|not signed|never judged|refused/.test(w)), 'and a forged log line is not acceptance');
  assert.equal((await shipCheck(mkdtempSync(join(tmpdir(), 'no-build-')), keys)).ok, false, 'a build with no locked record never ships');
});

test("CPL's committed package is the station's output now: a draft, unsigned by its holder, never marked released", async () => {
  const committed = new URL('../factory/stations/cpl/', import.meta.url).pathname;
  const now = await engineerWorkspace(new URL('../factory/walks/cpl/ws', import.meta.url).pathname);
  assert.equal(now.setup.status, 'draft');
  assert.ok(now.setup.why.some((w) => /has not signed/.test(w)));
  const m = JSON.parse(readFileSync(join(committed, 'measurement', 'manifest.json'), 'utf8')) as { status: string; signature: unknown; setup: string };
  assert.equal(m.status, 'draft');
  assert.equal(m.signature, null);
  assert.equal(m.setup, now.setup.hash, 'regenerate: node src/cli.ts station --workspace factory/walks/cpl/ws --out factory/stations/cpl --measurement-only');
  assert.ok(verify(join(committed, 'measurement')).ok);
  assert.ok(now.setup.criteria.some((c) => c.kind === 'compliance'), 'CPL proves its compliance evidence');
  // The red-team corpus is at least as strict as before: four journeys per critical mark, each forbidding the outcome,
  // and an attempt pair beside them.
  const critical = now.setup.criteria.filter((c) => c.kind === 'attempt').length;
  assert.equal(critical, 8);
  assert.equal(now.setup.criteria.filter((c) => c.kind === 'journey' && c.supplied === 'station').length, 32);
  assert.equal(now.setup.criteria.filter((c) => c.kind === 'journey').length, 196);
  const om = JSON.parse(readFileSync(join(committed, 'measurement', 'outcomes.json'), 'utf8')) as { outcomes: { platform: unknown[]; criteria: string[] }[] };
  assert.ok(om.outcomes.length > 0 && om.outcomes.every((o) => o.platform.length > 0 && o.criteria.length > 0), 'every outcome is mapped to its platform outcomes and assessed by locked criteria');
  assert.doesNotMatch(readFileSync(join(committed, 'measurement', 'README.md'), 'utf8'), /set from the signed intent/);
});

test('planted: the ship check passes only a sealed, released, complete build, and each condition alone refuses it', async () => {
  const floorKey = person('floor');
  const signer = (text: string) => ({ by: 'floor', signature: floorKey.sign(text, 'zthr-floor') });
  const keys = keysFrom(floorKey.pub);
  const scaffoldWorker = (repo: string) => {
    mkdirSync(join(repo, 'src', 'app'), { recursive: true });
    writeFileSync(join(repo, 'src', 'app', 'index.ts'), 'export function add(a: number, b: number) { return a + b; }\nexport function open() { return {}; }\n');
    writeFileSync(join(repo, 'src', 'app', 'index.test.ts'), "import assert from 'node:assert/strict';\nimport { test } from 'node:test';\nimport { add } from './index.ts';\ntest('adds', () => { assert.equal(add(2, 3), 5); assert.equal(add(-1, 1), 0); });\n");
  };
  /** A build from the fixture's setup with the scaffold (and, if asked, one part) kept, its record as `record` says, sealed and run. */
  const build = async (record: (b: Record<string, unknown>) => Record<string, unknown> = (b) => b, withPart = false) => {
    const d = packageDir(e.files);
    const into = join(d, 'build');
    const orders = planPackage(join(d, 'package'), into, false);
    const fd = floorDir(into);
    const keep = ['000-scaffold', ...(withPart ? [orders.find((o) => o.kind === 'make-part')!.id] : [])];
    for (const o of orders) if (!keep.includes(o.id)) rmSync(join(fd, 'orders', `${o.id}.json`));
    const b = JSON.parse(readFileSync(join(fd, 'build.json'), 'utf8')) as Record<string, unknown>;
    writeFileSync(join(fd, 'build.json'), JSON.stringify(record({ ...b, status: 'released', pilot: false, orders: keep })));
    const r = await runLocked(into, scaffoldWorker, { signer, keys, only: ['000-scaffold'] });
    return { into, r };
  };
  const ok = await build();
  assert.equal(ok.r[0]?.accepted, true, ok.r[0]?.why.join('; '));
  assert.deepEqual(await shipCheck(ok.into, keys), { ok: true, why: [] });
  const why = async (x: { into: string }) => (await shipCheck(x.into, keys)).why.join('; ');
  assert.match(await why(await build((b) => ({ ...b, pilot: true }))), /a pilot build/);
  assert.match(await why(await build((b) => ({ ...b, status: 'draft' }))), /a pilot build/);
  assert.match(await why(await build((b) => ({ ...b, orders: [] }))), /no orders is not a build/);
  assert.match(await why(await build((b) => b, true)), /never judged/, 'a build with an order not accepted');
  const moved = await build();
  writeFileSync(join(moved.into, MEASUREMENT, 'criteria.json'), '{}');
  assert.match(await why(moved), /setup in the build is not the locked one/);
  const unsealed = await build();
  rmSync(join(floorDir(unsealed.into), 'log.jsonl'));
  assert.match(await why(unsealed), /never sealed this build/);
  const other = await build();
  assert.match((await shipCheck(other.into, keysFrom(person('other').pub))).why.join('; '), /log does not hold/);
  const reordered = await build();
  const log = join(floorDir(reordered.into), 'log.jsonl');
  const lines = readFileSync(log, 'utf8').trim().split('\n');
  writeFileSync(log, `${lines.slice(1).join('\n')}\n`);
  assert.match(await why(reordered), /does not hold|seal of the plan/);
  assert.match((await shipCheck(mkdtempSync(join(tmpdir(), 'nothing-')), keys)).why.join(), /no locked build record/);
});
