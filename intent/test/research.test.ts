import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { suggestJourneys } from '../src/journeys.ts';
import { prepare } from '../src/pipeline.ts';
import { checkBrief, readResearch, renderBrief, SECTIONS, statementId, traceFit, type ResearchBrief } from '../src/research.ts';
import { researchRater, review } from '../src/review.ts';
import { addResearch, load, RESEARCH } from '../src/workspace.ts';
import type { Statement } from '../src/frame.ts';

const CPL = new URL('../factory/walks/cpl/', import.meta.url);
const cplBrief = (): ResearchBrief => JSON.parse(readFileSync(new URL('ws/research.json', CPL), 'utf8'));
const fx = (n: string) => readFileSync(new URL(`fixtures/${n}`, import.meta.url), 'utf8');
const files = [{ path: 'rough.md', text: fx('rough.md') }];
const readings = [JSON.parse(fx('reading-a.json')), JSON.parse(fx('reading-b.json'))];

/** A small brief that holds on every R&D check, for the planted defects to break one at a time. */
function small(): ResearchBrief {
  const src = (u: string) => ({ url: `https://example.org/${u}`, title: u, read: '2026-11-01' });
  return {
    product: 'Bills',
    intent: 'rough.md',
    date: '2026-11-29',
    by: 'a test',
    standards: [{ id: 'law', name: 'A law', source: src('law'), says: 'Says a thing.', requires: [{ id: 'law.1', slot: 'constraints', text: 'Every notice names the law it is sent under' }] }],
    governing: [{ id: 'body', name: 'A body', source: src('body'), says: 'Expects a thing.', requires: [{ id: 'body.1', slot: 'measures', text: 'Reports sent to the body on time', tolerance: 'every quarter' }] }],
    stakeholders: [{ id: 'union', name: 'A union', source: src('union'), says: 'Bargains.', requires: [] }],
    resources: [{ id: 'api', name: 'An API', source: src('api'), says: 'Exists.', requires: [] }],
    peers: [
      { id: 'p1', name: 'Peer one', source: src('p1'), says: 'Does it.', well: ['fast'], short: ['closed'], requires: [] },
      { id: 'p2', name: 'Peer two', source: src('p2'), says: 'Also does it.', well: ['open'], short: ['slow'], requires: [] },
    ],
    fit: [{ id: 'fit.1', choice: 'Name the law', why: 'Because people ask.', adopted: [{ from: 'p1', what: 'speed', why: 'people wait' }], different: [{ from: 'p2', what: 'not slow', why: 'people wait' }], traces: ['law.1'] }],
    questions: [{ id: 'q.1', text: 'Which law?', why: 'It names it.', from: ['law'] }],
  };
}

test('a brief is read by schema: the walk’s brief is valid, and every finding must carry its source and what it requires', () => {
  assert.equal(checkBrief(cplBrief()).ok, true, 'the CPL brief matches the schema');
  assert.equal(checkBrief(small()).ok, true);
  const bad = (f: (b: ResearchBrief & Record<string, unknown>) => unknown, why: RegExp) => {
    const b = structuredClone(small()) as ResearchBrief & Record<string, unknown>;
    f(b);
    const c = checkBrief(b);
    assert.equal(c.ok, false);
    assert.match(c.ok ? '' : c.problems.join('; '), why);
  };
  bad((b) => delete (b.standards[0] as unknown as Record<string, unknown>)['source'], /needs its source/);
  bad((b) => ((b.standards[0]!.source as { url: string }).url = 'somewhere'), /url must be a web address/);
  bad((b) => ((b.standards[0]!.source as { read: string }).read = '2026-12-31'), /read after the brief's date/);
  bad((b) => delete (b.governing[0]!.requires[0] as { tolerance?: string }).tolerance, /a measure needs its tolerance/);
  bad((b) => ((b.resources[0] as { id: string }).id = 'law'), /used twice/);
  bad((b) => ((b.fit[0]!.adopted[0] as { from: string }).from = 'nobody'), /must name a finding/);
  bad((b) => ((b.peers[0] as unknown as { short: string[] }).short = []), /where it falls short/);
  bad((b) => (b['extra'] = 1), /unexpected field extra/);
  assert.deepEqual(SECTIONS.map((s) => s.key), ['standards', 'governing', 'stakeholders', 'resources', 'peers', 'fit', 'questions']);
});

test('each requirement goes on the schematic supplied by research with its citation, unless the holder already said it', () => {
  const b = small();
  const holder: Statement = { id: 'mine', slot: 'constraints', text: 'Every notice names the law it is sent under', state: 'confirmed', supplied: { kind: 'person' } };
  const { research, statements } = readResearch(b, [holder]);
  assert.deepEqual(research.matched, { 'law.1': 'mine' }, 'the holder’s own statement carries it');
  assert.equal(statements.length, 1);
  const s = statements[0]!;
  assert.equal(s.id, statementId('body.1'));
  assert.equal(s.state, 'assumed', 'research is never the holder’s word until they confirm it');
  assert.deepEqual(s.supplied, { kind: 'research', finding: 'body', source: b.governing[0]!.source });
  assert.equal(s.tolerance, 'every quarter');
  const invalid = readResearch({ ...b, date: 'soon' }, []);
  assert.equal(invalid.research.brief, null);
  assert.equal(invalid.statements.length, 0, 'an invalid brief adds nothing');
  assert.match(invalid.research.problems.join(';'), /date must be a day/);
});

test('the pipeline and the workspace read the brief, and the read-back cites the source', () => {
  const p = prepare({ files, readings, research: small() });
  const st = p.statements.filter((s) => s.supplied.kind === 'research');
  assert.equal(st.length, 2);
  assert.ok(p.research?.brief);
  const dir = mkdtempSync(join(tmpdir(), 'zthr-rnd-'));
  try {
    cpSync(new URL('ws', CPL), dir, { recursive: true });
    const before = load({ dir });
    assert.ok(before.research?.brief, 'the walk’s workspace holds its brief');
    rmSync(join(dir, RESEARCH));
    assert.equal(load({ dir }).research, undefined, 'without research.json there is no research');
    writeFileSync(join(dir, 'bad.json'), JSON.stringify({ ...small(), peers: 'none' }));
    assert.throws(() => addResearch({ dir }, join(dir, 'bad.json')), /not a research brief: peers must be a list/);
    writeFileSync(join(dir, 'good.json'), JSON.stringify(small()));
    assert.equal(addResearch({ dir }, join(dir, 'good.json')).product, 'Bills');
    assert.equal(load({ dir }).research?.brief?.product, 'Bills');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('R&D grades the brief by rule: each part it must cover, and every fit-for-purpose claim reaching a balloon', () => {
  const none = researchRater(undefined, []);
  assert.equal(none.id, 'research');
  assert.ok(none.checks.every((c) => !c.holds && c.fix?.kind === 'research'), 'with no brief nothing holds, and every check points to R&D');
  const p = prepare({ files, readings, research: small() });
  const ok = researchRater(p.research, p.statements);
  assert.deepEqual(ok.checks.filter((c) => !c.holds).map((c) => c.id), []);
  const broken = (f: (b: ResearchBrief) => ResearchBrief, id: string) => {
    const q = prepare({ files, readings, research: f(structuredClone(small())) });
    const r = researchRater(q.research, q.statements);
    assert.deepEqual(r.checks.filter((c) => !c.holds).map((c) => c.id), [id], `planted: ${id}`);
  };
  broken((b) => ({ ...b, fit: [{ ...b.fit[0]!, traces: ['words nobody wrote'] }] }), 'traced');
  broken((b) => ({ ...b, peers: b.peers.slice(0, 1), fit: [{ ...b.fit[0]!, different: [{ ...b.fit[0]!.different[0]!, from: 'p1' }] }] }), 'peers');
  broken((b) => ({ ...b, standards: [{ ...b.standards[0]!, requires: [] }], fit: [{ ...b.fit[0]!, traces: ['body.1'] }] }), 'requires');
  broken((b) => ({ ...b, fit: [{ ...b.fit[0]!, different: [] }] }), 'fit');
  broken((b) => ({ ...b, resources: [] }), 'resources');
  broken((b) => ({ ...b, stakeholders: [] }), 'stakeholders');
  broken((b) => ({ ...b, resources: [{ ...b.resources[0]!, source: { ...b.resources[0]!.source, read: '2024-01-01' } }] }), 'current');
  const t = traceFit(p.research!, p.statements);
  assert.equal(t[0]!.balloons.length, 1, 'a requirement id reaches the balloon of its statement');
});

test('the review carries R&D in its panel; the walk’s brief brings the CPL intent to A on R&D and on every rater', () => {
  const p0 = load({ dir: new URL('ws', CPL).pathname });
  const tune = JSON.parse(readFileSync(new URL('tuning-and-staff.json', CPL), 'utf8')) as { people: never };
  const p1 = { ...p0, people: tune.people };
  const p = { ...p1, journeys: { accepted: suggestJourneys(p1).map((s) => s.id).sort(), own: [] } };
  const r = review(p);
  assert.equal(r.panel.find((x) => x.id === 'research')?.grade, 'A');
  assert.deepEqual(r.panel.map((x) => [x.id, x.grade]), [['product', 'A'], ['research', 'A'], ['engineering', 'A'], ['qa', 'A'], ['design', 'A'], ['security', 'A']]);
  assert.equal(r.overall, 'A');
  const without = review({ ...p, research: undefined } as never);
  assert.equal(without.panel.find((x) => x.id === 'research')?.grade, 'F', 'the same intent with no brief fails R&D');
});

test('the walk’s brief document is the brief rendered, and cites every source with the day it was read', () => {
  const b = cplBrief();
  const md = readFileSync(new URL('research-brief.md', CPL), 'utf8');
  assert.equal(md, renderBrief(b), 'run: node -e "import(\'./src/research.ts\').then(m=>process.stdout.write(m.renderBrief(JSON.parse(require(\'fs\').readFileSync(\'factory/walks/cpl/ws/research.json\',\'utf8\')))))" > factory/walks/cpl/research-brief.md');
  for (const s of SECTIONS) assert.ok(md.includes(`## ${s.title}`), s.title);
  for (const f of [...b.standards, ...b.governing, ...b.stakeholders, ...b.resources, ...b.peers]) assert.ok(md.includes(`](${f.source.url})`) && md.includes(`read ${f.source.read}`), f.id);
});

test('the R&D page draws the brief for the product in focus: a tab for each part, where each requirement landed, and the check', async () => {
  const { researchEntries } = await import('../tools/area-pages.ts');
  const { briefBody, pickBrief } = await import('../src/console/rnd.ts');
  const entries = researchEntries();
  const cpl = entries.find((e) => /SUNY Empire/.test(e.product));
  assert.ok(cpl, 'the CPL workspace’s brief is found');
  assert.equal(cpl.grade, 'A');
  assert.equal(cpl.workspace, 'intent/factory/walks/cpl/ws');
  assert.ok(cpl.requirements.every((r) => r.balloon !== null), 'every requirement reaches a balloon');
  const flow = { product: 'Credit for Prior Learning at Empire State University (SUNY Empire)', title: 'x' } as never;
  assert.deepEqual(pickBrief(entries, flow), { entry: cpl, matched: true });
  const other = pickBrief(entries, { product: 'Bills', title: 'Bills' } as never);
  assert.equal(other.matched, false);
  const html = briefBody(cpl, true, cpl.product, entries);
  for (const s of SECTIONS) assert.match(html, new RegExp(`data-tab="${s.tab}" data-slug="${s.key}"`), `a tab for ${s.title}`);
  assert.match(html, /data-tab="The R&amp;D check" data-slug="check" data-count="10 of 10" data-state="ok"/);
  assert.match(html, /on the schematic as balloon <a class="balloon-ref" href="\/intent#b\d+"/);
  assert.match(html, /https:\/\/www\.govinfo\.gov\/content\/pkg\/FR-2026-04-20\/html\/2026-07663\.htm/, 'sources are linked');
  assert.match(briefBody(cpl, false, 'Bills', entries), /Bills has no research brief yet/);
  assert.match(briefBody(null, false, null), /No research brief is on record yet/);
});
