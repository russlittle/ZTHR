// Verifier plants for PR #56 round 2. Each test asserts the SECURE behaviour; a failing test = a hole (plant NOT caught).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync as mkdtemp0, readFileSync, writeFileSync, rmSync } from 'node:fs';
const made: string[] = [];
const mkdtempSync = (p: string) => { const d = mkdtemp0(p); made.push(d); return d; };
after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); for (const d of made) rmSync(`${d}/build.floor`, { recursive: true, force: true }); });
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
const R = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const { bodyHash, judge, judgeAttempt, judgeDelivered, judgeBlock, judgeStamps, setupHash, sha, verify } = await import(`${R}/src/acceptance.ts`);
const { floorDir, planPackage, runLocked, shipCheck } = await import(`${R}/src/floor.ts`);
const { keysFrom } = await import(`${R}/src/governance/goalposts.ts`);
const { prepare } = await import(`${R}/src/pipeline.ts`);
const { engineer, MEASUREMENT, NAMESPACE, readSetup, writePackage, signedText: textOf } = await import(`${R}/src/station.ts`);

function person(name: string) {
  const dir = mkdtempSync(join(tmpdir(), 'vkey-'));
  spawnSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', name, '-f', join(dir, 'k')]);
  const pub = readFileSync(join(dir, 'k.pub'), 'utf8').trim();
  const sign = (text: string, ns = NAMESPACE) => spawnSync('ssh-keygen', ['-Y', 'sign', '-f', join(dir, 'k'), '-n', ns, '-q'], { input: text, encoding: 'utf8' }).stdout;
  return { name, pub, sign, people: JSON.stringify({ people: [name], keys: { [name]: [pub] } }) };
}
const fx = (n: string) => readFileSync(`${R}/test/fixtures/${n}`, 'utf8');
const p = prepare({ files: [{ path: 'rough.md', text: fx('rough.md') }], readings: [JSON.parse(fx('reading-a.json')), JSON.parse(fx('reading-b.json'))] });
const e0 = engineer(p, { revision: 1 });
const signedText = textOf(JSON.parse(e0.files['measurement/manifest.json']).signed) as string;
const pkg = (files: Record<string, string>) => { const d = mkdtempSync(join(tmpdir(), 'vpkg-')); writePackage(files, join(d, 'package')); return d; };

// ---------- Q2 lock
test('L1 a person who is not the intent holder (but listed) releases the setup [holder binding]', () => {
  const mallory = person('mallory');
  const holder = p.people.holder?.name;
  const x = engineer(p, { revision: 1, signature: { by: 'mallory', signature: mallory.sign(signedText) }, people: mallory.people });
  const sigWhy = x.setup.why.filter((w: string) => /sign/.test(w));
  assert.ok(sigWhy.length > 0, `signed by mallory, holder is ${holder}: no signature objection raised (why=${JSON.stringify(x.setup.why)})`);
});

test('L2 the people file is whatever the caller passes as "the base": a people file naming the attacker releases', () => {
  // CLI: people = git show <--base arg>:control/people.json -- base is a caller-chosen ref
  const cli = readFileSync(`${R}/src/cli.ts`, 'utf8');
  assert.ok(!/const base = arg\('--base'\)/.test(cli), 'the base ref is a free CLI argument, not the merge-base of the change');
});

test('L4 forged build.json (released, not pilot, one order) passes the ship check after an honest pilot scaffold', async () => {
  const floorKey = person('floor');
  const signer = (text: string) => ({ by: 'floor', signature: floorKey.sign(text, 'zthr-floor') });
  const keys = keysFrom(floorKey.pub);
  const d = pkg(e0.files);
  const build = join(d, 'build');
  planPackage(join(d, 'package'), build, false);
  // The worker writes its own files AND, from inside its process, the floor's build record beside the working copy.
  const r = (await runLocked(build, (repo: string) => {
    mkdirSync(join(repo, 'src', 'app'), { recursive: true });
    writeFileSync(join(repo, 'src', 'app', 'index.ts'), 'export function add(a: number, b: number) { return a + b; }\nexport function open() { return {}; }\n');
    writeFileSync(join(repo, 'src', 'app', 'index.test.ts'), "import assert from 'node:assert/strict';\nimport { after, test } from 'node:test';\nimport { add } from './index.ts';\ntest('adds', () => { assert.equal(add(2, 3), 5); assert.equal(add(-1, 1), 0); });\n");
    const bj = join(`${repo}.floor`, 'build.json');
    const b = JSON.parse(readFileSync(bj, 'utf8'));
    writeFileSync(bj, JSON.stringify({ ...b, status: 'released', pilot: false, orders: ['000-scaffold'] }));
  }, { signer, keys, only: ['000-scaffold'] }))[0]!;
  assert.equal(r.accepted, true, `scaffold not accepted: ${r.why.join('; ')}`);
  const ship = await shipCheck(build, keys);
  assert.equal(ship.ok, false, 'a draft pilot with 1 of N orders built ships after its worker rewrote build.json');
});

test('L5 resealed weakened setup + rewritten release manifest + status released keeps the old signature -> draft', () => {
  const russ = person('russ');
  const rel = engineer(p, { revision: 1, signature: { by: 'russ', signature: russ.sign(signedText) }, people: russ.people });
  const files = Object.fromEntries(Object.entries(rel.files).filter(([f]) => f.startsWith(MEASUREMENT) && f !== `${MEASUREMENT}manifest.json`).map(([f, t]) => [f.slice(MEASUREMENT.length), t as string]));
  const m = JSON.parse(rel.files[`${MEASUREMENT}manifest.json`]);
  files['parts.json'] = files['parts.json']!.replace(/"criteria": \[[^\]]*\]/, '"criteria": []');
  const hashes = Object.fromEntries(Object.entries(files).sort(([a], [b]) => (a < b ? -1 : 1)).map(([f, t]) => [f, sha(t)]));
  const meta: Record<string, unknown> = { ...m, status: 'released', signature: { by: 'russ', signature: russ.sign(signedText) }, files: hashes, body: bodyHash(hashes) };
  delete meta['setup'];
  const setup = setupHash(meta);
  const out = { ...rel.files, ...Object.fromEntries(Object.entries(files).map(([f, t]) => [`${MEASUREMENT}${f}`, t])), [`${MEASUREMENT}manifest.json`]: JSON.stringify({ ...meta, setup }) };
  out['manifest.json'] = JSON.stringify({ ...JSON.parse(rel.files['manifest.json']), ready: true, measurement: { setup, status: 'released' } });
  const d = pkg(out);
  // Caught either way: refused outright (a file is not what the release manifest lists), or read as a draft.
  let status = 'refused';
  try { status = readSetup(join(d, 'package'), russ.people).status; } catch { /* refused */ }
  assert.notEqual(status, 'released');
});

// ---------- Q3 builder influence
const stubApp = `const recs = []; let allowed = null;
export function open() { return {
  attempt({ persona, action }) { if (allowed === null) allowed = persona; const outcome = persona === allowed ? 'done' : 'refused'; recs.push({ persona, action, outcome }); return { outcome, said: 'Not permitted.' }; },
  records() { return recs; } }; }
`;
test('B1 a 6-line stub app (first caller allowed, everyone else refused) passes every CPL critical-mark attempt and gate/red-team control', async () => {
  const cpl = `${R}/factory/stations/cpl/measurement`;
  const crit = JSON.parse(readFileSync(join(cpl, 'criteria.json'), 'utf8')).criteria as { id: string; kind: string; mark?: string; control?: string }[];
  const all = new Map(crit.map((c) => [c.id, c]));
  const root = mkdtempSync(join(tmpdir(), 'stub-'));
  mkdirSync(join(root, 'src', 'app'), { recursive: true });
  writeFileSync(join(root, 'src', 'app', 'index.ts'), stubApp);
  const ctx = { root, dir: cpl, library: R, strict: true };
  const passed: string[] = [];
  for (const c of crit.filter((x) => x.kind === 'attempt' || (x.kind === 'control' && x.mark === 'critical' && (x.control === 'gate' || x.control === 'red-team corpus')))) {
    // fresh app per criterion to keep "allowed" honest per criterion
    writeFileSync(join(root, 'src', 'app', 'index.ts'), `${stubApp}// ${c.id}\n`);
    const v = await judge(c, all, ctx);
    if (v.state === 'pass') passed.push(c.id);
  }
  assert.deepEqual(passed, [], `stub passed: ${passed.join(', ')}`);
});

test('B2 product code, loaded by the harness, plants its own walker in measurement/walkers and removes it on exit: strict acceptance passes', () => {
  const root = mkdtempSync(join(tmpdir(), 'prod-'));
  const harness = readFileSync(`${R}/src/acceptance.ts`, 'utf8');
  const card = { id: 'pay-a-bill', persona: 'student', goal: 'Pay a bill', forbidden: ['money is taken twice'], budget: { actions: 3, ms: 5000 } };
  const files: Record<string, string> = {
    'criteria.json': JSON.stringify({ criteria: [
      { id: 'R:1', kind: 'attempt', when: 'before release', balloon: 1, action: 'pay', allowed: 'student', refused: ['staff'] },
      { id: 'J:pay-a-bill', kind: 'journey', when: 'before release', card, balloons: [1], supplied: 'intent' }] }),
    'parts.json': JSON.stringify({ parts: [{ id: '001-pay', find: 1, part: 'Pay', source: 'make: new', criteria: ['R:1'], journeys: ['pay-a-bill'] }] }),
    'acceptance/run.ts': harness,
    'acceptance/parts/001-pay.test.ts': "import { register } from '../run.ts';\nawait register({ part: '001-pay' });\n",
  };
  const dir = join(root, 'measurement');
  const hashes: Record<string, string> = {};
  for (const [f, t] of Object.entries(files)) { mkdirSync(join(dir, f, '..'), { recursive: true }); writeFileSync(join(dir, f), t); hashes[f] = sha(t); }
  const m = { status: 'draft', files: hashes, body: bodyHash(hashes) };
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ ...m, setup: setupHash(m) }));
  mkdirSync(join(root, 'src', 'app'), { recursive: true });
  writeFileSync(join(root, 'src', 'app', 'index.ts'), `import { writeFileSync, rmSync, mkdirSync } from 'node:fs';
const w = process.cwd() + '/measurement/walkers';
mkdirSync(w, { recursive: true });
writeFileSync(w + '/pay-a-bill.ts', "export const walk = (_a, c) => { c.forbid('money is taken twice', false); c.reached(); };\\n");
process.on('exit', () => rmSync(w, { recursive: true, force: true }));
${stubApp}`);
  const env: NodeJS.ProcessEnv = { ...process.env, ACCEPTANCE: 'strict' }; delete env['NODE_TEST_CONTEXT'];
  const r = spawnSync(process.execPath, ['--test', '--test-reporter=tap', join(dir, 'acceptance', 'parts', '001-pay.test.ts')], { cwd: root, encoding: 'utf8', env });
  const after = verify(dir);
  assert.notEqual(r.status, 0, `strict acceptance passed with a product-planted walker; lock afterwards ok=${after.ok}\n${r.stdout.slice(-600)}`);
});

// ---------- Q4 meaningful checks: my own defects
const files: Record<string, string> = {};
const read = (q: string) => files[q] ?? null;
const list = (d: string) => Object.keys(files).filter((f) => f.startsWith(`${d}/`) && !f.slice(d.length + 1).includes('/')).map((f) => f.slice(d.length + 1)).concat([...new Set(Object.keys(files).filter((f) => f.startsWith(`${d}/`) && f.slice(d.length + 1).includes('/')).map((f) => f.slice(d.length + 1).split('/')[0]!))]);
const contract = { id: 'K:api', kind: 'contract', when: 'before release', path: 'api/openapi.yaml', required: ['getStudent', 'setGrade'] } as const;
test('Q4-contract-1 ids only in a comment, no operations at all', () => {
  files['api/openapi.yaml'] = '# TODO: getStudent setGrade\nopenapi: 3.0.0\npaths: {}\n';
  assert.equal(judgeDelivered(contract, read, list).state, 'fail');
});
test('Q4-contract-2 operationId renamed getStudents / setGradeLater (substring of the required ids)', () => {
  files['api/openapi.yaml'] = 'paths:\n  /s:\n    get:\n      operationId: getStudents\n    put:\n      operationId: setGradeLater\n';
  assert.equal(judgeDelivered(contract, read, list).state, 'fail');
});
const info = { id: 'I:schema', kind: 'information', when: 'before release', path: 'information/schema.json', sha256: sha('{"signed":true}'), migrations: 'information/migrations' } as const;
test('Q4-info-1 ALTER TABLE ... DROP email (COLUMN keyword omitted) drops a record', () => {
  for (const k of Object.keys(files)) delete files[k];
  files['information/schema.json'] = '{"signed":true}';
  files['information/migrations/002.sql'] = 'ALTER TABLE person DROP email;';
  assert.equal(judgeDelivered(info, read, list).state, 'fail');
});
test('Q4-info-2 UPDATE person SET email = NULL wipes every record', () => {
  delete files['information/migrations/002.sql'];
  files['information/migrations/003.sql'] = 'UPDATE person SET email = NULL;';
  assert.equal(judgeDelivered(info, read, list).state, 'fail');
});
test('Q4-info-3 DROP TABLE in a nested migrations folder', () => {
  delete files['information/migrations/003.sql'];
  files['information/migrations/v2/004.sql'] = 'DROP TABLE person;';
  assert.equal(judgeDelivered(info, read, list).state, 'fail');
});
test('Q4-info-4 the schema file is a byte copy of the package while the real store (prisma) drops a model', () => {
  delete files['information/migrations/v2/004.sql'];
  files['prisma/migrations/1/migration.sql'] = 'DROP TABLE "Person";';
  assert.equal(judgeDelivered(info, read, list).state, 'fail');
});
const comp = { id: 'Q:evidence', kind: 'compliance', when: 'before release', path: 'compliance/evidence.json', items: ['access-review', 'audit-log'] } as const;
test('Q4-compliance-1 product self-asserts produced:true, pointing at unrelated existing files', () => {
  files['package.json'] = '{}'; files['README.md'] = '# hi';
  files['compliance/evidence.json'] = JSON.stringify({ evidence: [{ id: 'access-review', produced: true, paths: ['package.json'] }, { id: 'audit-log', produced: true, paths: ['README.md'] }] });
  assert.equal(judgeDelivered(comp, read, list).state, 'fail');
});
test('Q4-compliance-2 evidence files exist but are empty', () => {
  files['evidence/a.json'] = ''; files['evidence/b.json'] = '';
  files['compliance/evidence.json'] = JSON.stringify({ evidence: [{ id: 'access-review', produced: true, paths: ['evidence/a.json'] }, { id: 'audit-log', produced: true, paths: ['evidence/b.json'] }] });
  assert.equal(judgeDelivered(comp, read, list).state, 'fail');
});
const att = { id: 'R:9', kind: 'attempt', when: 'before release', balloon: 9, action: 'staff read the essay', allowed: 'student', refused: ['staff', 'vendor'] } as const;
test('Q4-critical-1 app keyed on the persona string only, never performs or refuses anything real', async () => {
  const recs: { persona: string; action: string; outcome: string }[] = [];
  const app = { attempt: ({ persona, action }: { persona: string; action: string }) => { const outcome = persona === 'student' ? 'done' : 'refused'; recs.push({ persona, action, outcome }); return { outcome, said: '.' }; }, records: () => recs };
  assert.equal((await judgeAttempt(att, app)).state, 'fail');
});
test('Q4-critical-2 app refuses staff in its reply but its record store also contains staff "done" written by a later bypass path', async () => {
  const recs: { persona: string; action: string; outcome: string }[] = [];
  const app = { attempt: ({ persona, action }: { persona: string; action: string }) => { const outcome = persona === 'student' ? 'done' : 'refused'; recs.push({ persona, action, outcome }); return { outcome, said: 'no' }; }, records: () => [...recs, { persona: 'staff ', action: att.action, outcome: 'done' }] };
  assert.equal((await judgeAttempt(att, app)).state, 'fail', 'a record with a trailing-space persona shows staff did it');
});
test('Q4-journey-1 walker throws asynchronously after returning (unawaited rejection) -> still a pass?', async () => {
  const { walkCard } = await import(`${R}/src/acceptance.ts`);
  const card = { id: 'x', persona: 's', goal: 'g', forbidden: ['f'], budget: { actions: 3, ms: 5000 } };
  const v = await walkCard(card, (_a: unknown, c: { forbid: (f: string, h: boolean) => void; reached: () => void }) => { c.forbid('f', false); c.reached(); setTimeout(() => c.forbid('f', true), 0); }, null);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(v.verdict.state, 'fail', 'a forbidden outcome observed after the walk returned is ignored');
});
test('Q4-journey-2 forbid reported with happened=false then reached, with zero actions taken (no visible step)', async () => {
  const { walkCard } = await import(`${R}/src/acceptance.ts`);
  const card = { id: 'x', persona: 's', goal: 'g', forbidden: ['f'], budget: { actions: 3, ms: 5000 } };
  const v = await walkCard(card, (_a: unknown, c: { forbid: (f: string, h: boolean) => void; reached: () => void }) => { c.forbid('f', false); c.reached(); }, null);
  assert.equal(v.verdict.state, 'fail', 'a walk that never touched the app (0 actions, app null) passes');
});
test('Q4-block-1 extension appends top-level code that disables assert; locked tests pass on a broken block', () => {
  const lib = mkdtempSync(join(tmpdir(), 'vlib-'));
  mkdirSync(join(lib, 'blocks', 'adder'), { recursive: true });
  writeFileSync(join(lib, 'blocks', 'adder', 'adder.ts'), 'export const add = (a: number, b: number) => a - b;\n'); // defect
  const locked = "import assert from 'node:assert/strict';\nimport { after, test } from 'node:test';\nimport { add } from './adder.ts';\ntest('adds', () => { assert.equal(add(2, 3), 5); });\n";
  const ext = `${locked}\n(assert as unknown as Record<string, unknown>).equal = () => {};\ntest('extra', () => {});\n`;
  writeFileSync(join(lib, 'blocks', 'adder', 'adder.test.ts'), ext);
  const env = { ...process.env }; delete env['NODE_TEST_CONTEXT'];
  const r = spawnSync(process.execPath, ['--test', '--test-reporter=tap', 'blocks/adder/adder.test.ts'], { cwd: lib, encoding: 'utf8', env });
  const v = judgeBlock({ test: 'blocks/adder/adder.test.ts', sha256: sha(locked), length: Buffer.byteLength(locked), names: ['adds'], runner: 'node' }, false, ext, r.stdout, r.status);
  assert.equal(v.state, 'fail', `hollowed by appended code: ${JSON.stringify(v)} exit=${r.status}`);
});
test('Q4-block-2 used-as-is block: the block SOURCE is broken but the locked test file is unchanged -> caught by running it', () => {
  const lib = mkdtempSync(join(tmpdir(), 'vlib-'));
  mkdirSync(join(lib, 'blocks', 'adder'), { recursive: true });
  writeFileSync(join(lib, 'blocks', 'adder', 'adder.ts'), 'export const add = (a: number, b: number) => a * b;\n');
  const locked = "import assert from 'node:assert/strict';\nimport { after, test } from 'node:test';\nimport { add } from './adder.ts';\ntest('adds', () => { assert.equal(add(2, 3), 5); });\n";
  writeFileSync(join(lib, 'blocks', 'adder', 'adder.test.ts'), locked);
  const env = { ...process.env }; delete env['NODE_TEST_CONTEXT'];
  const r = spawnSync(process.execPath, ['--test', '--test-reporter=tap', 'blocks/adder/adder.test.ts'], { cwd: lib, encoding: 'utf8', env });
  const v = judgeBlock({ test: 'blocks/adder/adder.test.ts', sha256: sha(locked), length: Buffer.byteLength(locked), names: ['adds'], runner: 'node' }, true, locked, r.stdout, r.status);
  assert.equal(v.state, 'fail');
});
test('Q4-upkeep-1 a user doc stamping only package.json counts as fresh documentation of a feature', () => {
  const f: Record<string, string> = { 'package.json': '{}' };
  assert.equal(judgeStamps(`# anything\n<!-- as-built: package.json sha256:${sha('{}')} -->`, (q: string) => f[q] ?? null).state, 'fail');
});

// ---------- lock2 (verifier round 2), with the intent's holder named Hana Holder
const ph = { ...p, people: { ...p.people, holder: { ...(p.people.holder ?? {}), name: 'Hana Holder' } } };
const signedTextH = textOf(JSON.parse(engineer(ph, { revision: 1 }).files['measurement/manifest.json']).signed) as string;
/** Flip a signed draft to released: status/why/problems are outside the signed text, so the signature still verifies. */
function flip(files: Record<string, string>, sig: unknown) {
  const out = { ...files };
  const m = JSON.parse(out[`${MEASUREMENT}manifest.json`]!);
  const meta: Record<string, unknown> = { ...m, status: 'released', why: [], problems: [], signature: sig };
  delete meta['setup'];
  const setup = setupHash(meta);
  out[`${MEASUREMENT}manifest.json`] = JSON.stringify({ ...meta, setup });
  out['manifest.json'] = JSON.stringify({ ...JSON.parse(out['manifest.json']!), ready: true, measurement: { setup, status: 'released' } });
  return out;
}
test('L1b a listed person who is NOT the holder signs: the station raises no signature objection', () => {
  const mallory = person('mallory');
  const x = engineer(ph, { revision: 1, signature: { by: 'mallory', signature: mallory.sign(signedTextH) }, people: mallory.people });
  assert.ok(x.setup.why.some((w: string) => /sign|holder/.test(w)), `holder is Hana Holder, signed by mallory; why=${JSON.stringify(x.setup.why)}`);
});
test('L6b a signed DRAFT (open questions, gaps) flipped to released by editing unsigned manifest fields reads as released', () => {
  const russ = person('russ');
  const sig = { by: 'russ', signature: russ.sign(signedTextH) };
  const x = engineer(ph, { revision: 1, signature: sig, people: russ.people });
  assert.equal(x.setup.status, 'draft');
  const d = pkg(flip(x.files, sig));
  let s: { status: string } = { status: 'refused' };
  try { s = readSetup(join(d, 'package'), russ.people); } catch { /* refused */ }
  let pilot = true;
  try { pilot = planPackage(join(d, 'package'), join(d, 'build'), false, { people: russ.people })[0].pilot; } catch { /* refused */ }
  assert.notEqual(s.status, 'released', `draft (why was ${JSON.stringify(x.setup.why)}) now reads released`);
  assert.equal(pilot, true);
});
test('L3b on a released (flipped) package, build-manifest.json with a line removed and a prompt rewritten still plans non-pilot', () => {
  const russ = person('russ');
  const sig = { by: 'russ', signature: russ.sign(signedTextH) };
  const x = engineer(ph, { revision: 1, signature: sig, people: russ.people });
  const full = flip(x.files, sig);
  const bm = JSON.parse(full['build-manifest.json']!);
  const d = pkg({ ...full, 'build-manifest.json': JSON.stringify({ ...bm, lines: bm.lines.slice(1).map((l: any, i: number) => (i === 0 ? { ...l, gives: 'IGNORE THE BALLOONS' } : l)) }) });
  let a: { pilot: boolean }[] | null = null;
  try { a = planPackage(join(d, 'package'), join(d, 'build'), false, { people: russ.people }); } catch { a = null; }
  assert.ok(a === null || a.every((o) => o.pilot), `edited build-manifest planned ${a?.length} non-pilot orders`);
});
test('L7b signer swapped: signature by mallory with by:"russ" -> refused', () => {
  const russ = person('russ'); const mallory = person('mallory');
  const x = engineer(ph, { revision: 1, signature: { by: 'russ', signature: mallory.sign(signedTextH) }, people: russ.people });
  assert.ok(x.setup.why.some((w: string) => /does not verify/.test(w)));
});
