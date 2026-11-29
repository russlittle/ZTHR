import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { isLicenseExpression, parsePurl, formatPurl, parseCycloneDx, writeCycloneDx, parseSpdx, writeSpdx, matchAdvisories, applyVex, parseVex, writeVex, diffSboms, failing, fromUpkeep, inRanges, SbomError } from './index.ts';
import type { Vuln } from './index.ts';

const sha = createHash('sha256').update('lodash').digest('hex');
const cdx = () => ({
  bomFormat: 'CycloneDX',
  specVersion: '1.5',
  serialNumber: 'urn:uuid:3e671687-395b-41f5-a30f-a58921a69b79',
  metadata: { timestamp: '2026-01-02T03:04:05Z', tools: { components: [{ type: 'application', name: 'scanner' }] }, component: { type: 'application', 'bom-ref': 'app', name: 'shop', version: '1.0.0' } },
  components: [
    { type: 'library', 'bom-ref': 'lodash', name: 'lodash', version: '4.17.20', purl: 'pkg:npm/lodash@4.17.20', licenses: [{ license: { id: 'MIT' } }], hashes: [{ alg: 'SHA-256', content: sha.toUpperCase() }], components: [{ type: 'library', 'bom-ref': 'nested', name: 'inner', version: '1.0.0', purl: 'pkg:npm/%40scope/inner@1.0.0' }] },
    { type: 'library', 'bom-ref': 'express', name: 'express', version: '4.18.0', purl: 'pkg:npm/express@4.18.0', licenses: [{ expression: 'MIT OR Apache-2.0' }] },
  ],
  dependencies: [{ ref: 'app', dependsOn: ['express'] }, { ref: 'express', dependsOn: ['lodash'] }, { ref: 'lodash', dependsOn: ['nested'] }],
});

test('purl parse and format round trip with encoding and normalisation', () => {
  const p = parsePurl('pkg:npm/%40Scope/Name@1.2.3?Arch=x86&os=linux#src/a b');
  assert.deepEqual(p, { type: 'npm', namespace: '@scope', name: 'name', version: '1.2.3', qualifiers: { arch: 'x86', os: 'linux' }, subpath: 'src/a b' });
  assert.equal(formatPurl(p), 'pkg:npm/%40scope/name@1.2.3?arch=x86&os=linux#src/a%20b');
  assert.equal(formatPurl(parsePurl(formatPurl(p))), formatPurl(p));
});

test('purl tolerates an unencoded npm scope and lower-cases pypi names', () => {
  assert.equal(formatPurl(parsePurl('pkg:npm/@angular/core@16.0.0')), 'pkg:npm/%40angular/core@16.0.0');
  assert.equal(parsePurl('pkg:pypi/Django_Rest@3.0').name, 'django-rest');
  assert.equal(parsePurl('pkg:maven/org.apache/commons-lang3@3.12.0').namespace, 'org.apache');
  assert.equal(parsePurl('pkg:golang/github.com/gorilla/mux@v1.8.0').namespace, 'github.com/gorilla');
});

test('bad purls are refused', () => {
  for (const bad of ['npm/lodash', 'pkg:lodash', 'pkg:/', 'pkg:NPM$/x', 'pkg:npm/%zz', 'pkg:npm/a?b', 'pkg:npm/a%00b', `pkg:npm/${'x'.repeat(3000)}`]) assert.throws(() => parsePurl(bad), SbomError, bad.slice(0, 30));
  assert.throws(() => formatPurl({ type: 'Bad Type', name: 'x' }), SbomError);
});

test('CycloneDX parse: nested components, licenses, hashes, graph, root', () => {
  const s = parseCycloneDx(cdx());
  assert.equal(s.format, 'cyclonedx');
  assert.equal(s.root, 'app');
  assert.equal(s.tool, 'scanner');
  assert.deepEqual(s.components.map((c) => c.ref), ['lodash', 'nested', 'express']);
  assert.deepEqual(s.components[0]!.licenses, ['MIT']);
  assert.deepEqual(s.components[0]!.hashes, [{ alg: 'SHA-256', value: sha }]);
  assert.deepEqual(s.components[2]!.licenses, ['MIT OR Apache-2.0']);
  assert.deepEqual(s.dependencies['express'], ['lodash']);
  assert.equal(s.components[1]!.purl, 'pkg:npm/%40scope/inner@1.0.0');
});

test('CycloneDX parse accepts a JSON string and refuses wrong formats, versions, duplicates and junk', () => {
  assert.equal(parseCycloneDx(JSON.stringify(cdx())).components.length, 3);
  assert.throws(() => parseCycloneDx('{not json'), SbomError);
  assert.throws(() => parseCycloneDx({ ...cdx(), bomFormat: 'SPDX' }), /not a CycloneDX/);
  assert.throws(() => parseCycloneDx({ ...cdx(), specVersion: '1.2' }), /not supported/);
  assert.throws(() => parseCycloneDx([]), SbomError);
  const dup = cdx();
  dup.components.push({ ...dup.components[1]! });
  assert.throws(() => parseCycloneDx(dup), /two components/);
  assert.throws(() => parseCycloneDx({ ...cdx(), components: [{ type: 'library' }] }), /no name/);
});

test('CycloneDX parse refuses absurd nesting', () => {
  let c: Record<string, unknown> = { name: 'leaf' };
  for (let i = 0; i < 60; i++) c = { name: `n${i}`, components: [c] };
  assert.throws(() => parseCycloneDx({ ...cdx(), components: [c] }), /nested too deeply/);
});

test('CycloneDX write then parse keeps the model, with injected clock and serial', () => {
  const s = parseCycloneDx(cdx());
  const out = writeCycloneDx({ ...s, created: undefined, serial: undefined } as never, { now: () => new Date('2026-05-06T07:08:09Z'), serial: () => 'fixed-serial' });
  assert.equal(out.serialNumber, 'urn:uuid:fixed-serial');
  assert.equal((out.metadata as { timestamp: string }).timestamp, '2026-05-06T07:08:09.000Z');
  const back = parseCycloneDx(out);
  assert.deepEqual(back.components.map((c) => [c.ref, c.version, c.purl, c.licenses]), s.components.map((c) => [c.ref, c.version, c.purl, c.licenses]));
  assert.deepEqual(back.dependencies, Object.fromEntries(Object.entries(s.dependencies).sort()));
  assert.equal(back.root, 'app');
});

const spdx = () => ({
  spdxVersion: 'SPDX-2.3',
  dataLicense: 'CC0-1.0',
  SPDXID: 'SPDXRef-DOCUMENT',
  name: 'shop',
  documentNamespace: 'https://example.invalid/spdx/abc',
  creationInfo: { created: '2026-01-02T03:04:05Z', creators: ['Tool: scanner-1'] },
  packages: [
    { SPDXID: 'SPDXRef-app', name: 'shop', versionInfo: '1.0.0', licenseConcluded: 'NOASSERTION' },
    { SPDXID: 'SPDXRef-lodash', name: 'lodash', versionInfo: '4.17.20', licenseConcluded: 'MIT', supplier: 'Organization: Lodash Team', checksums: [{ algorithm: 'SHA256', checksumValue: sha }], externalRefs: [{ referenceCategory: 'PACKAGE-MANAGER', referenceType: 'purl', referenceLocator: 'pkg:npm/lodash@4.17.20' }] },
  ],
  relationships: [{ spdxElementId: 'SPDXRef-DOCUMENT', relationshipType: 'DESCRIBES', relatedSpdxElement: 'SPDXRef-app' }, { spdxElementId: 'SPDXRef-app', relationshipType: 'DEPENDS_ON', relatedSpdxElement: 'SPDXRef-lodash' }],
});

test('SPDX parse: purl refs, licenses, checksums, describes and depends-on', () => {
  const s = parseSpdx(spdx());
  assert.equal(s.root, 'SPDXRef-app');
  assert.equal(s.tool, 'scanner-1');
  assert.deepEqual(s.dependencies, { 'SPDXRef-app': ['SPDXRef-lodash'] });
  const l = s.components[1]!;
  assert.equal(l.purl, 'pkg:npm/lodash@4.17.20');
  assert.deepEqual(l.licenses, ['MIT']);
  assert.equal(l.supplier, 'Lodash Team');
  assert.deepEqual(s.components[0]!.licenses, []);
});

test('SPDX parse refuses wrong versions, missing ids and duplicates', () => {
  assert.throws(() => parseSpdx({ ...spdx(), spdxVersion: 'SPDX-3.0' }), SbomError);
  assert.throws(() => parseSpdx({ ...spdx(), packages: [{ name: 'x' }] }), /SPDXID/);
  assert.throws(() => parseSpdx({ ...spdx(), packages: [spdx().packages[0], spdx().packages[0]] }), /two packages/);
});

test('SPDX write then parse round-trips, and CycloneDX converts to SPDX and back', () => {
  const s = parseSpdx(spdx());
  const back = parseSpdx(writeSpdx(s, { now: () => new Date('2026-01-01T00:00:00Z'), namespace: () => 'https://example.invalid/x' }));
  assert.deepEqual(back.components.map((c) => [c.name, c.version, c.purl, c.licenses, c.hashes]), s.components.map((c) => [c.name, c.version, c.purl, c.licenses, c.hashes]));
  assert.deepEqual(back.dependencies, s.dependencies);
  const viaSpdx = parseSpdx(writeSpdx(parseCycloneDx(cdx())));
  assert.equal(viaSpdx.components.length, 4);
  assert.equal(viaSpdx.components.find((c) => c.name === 'express')!.purl, 'pkg:npm/express@4.18.0');
  assert.equal(viaSpdx.components.find((c) => c.ref === viaSpdx.root)!.name, 'shop');
});

const vulns: Vuln[] = [
  { id: 'GHSA-lodash-1', aliases: ['CVE-2021-23337'], severity: 'high', package: { type: 'npm', name: 'lodash' }, ranges: [{ introduced: '0', fixed: '4.17.21' }], summary: 'command injection' },
  { id: 'GHSA-inner-1', severity: 'low', package: { type: 'npm', namespace: '@scope', name: 'inner' }, ranges: [{ introduced: '1.0.0', lastAffected: '1.0.5' }] },
  { id: 'GHSA-express-9', severity: 'critical', package: { type: 'npm', name: 'express' }, ranges: [{ introduced: '5.0.0', fixed: '5.0.2' }] },
  { id: 'GHSA-listed', severity: 'moderate', package: { type: 'npm', name: 'express' }, versions: ['4.18.0'] },
];

test('matching uses ranges, lastAffected and listed versions, ordered by severity', () => {
  const f = matchAdvisories(parseCycloneDx(cdx()), vulns);
  assert.deepEqual(f.map((x) => x.vuln), ['GHSA-lodash-1', 'GHSA-listed', 'GHSA-inner-1']);
  assert.equal(f[0]!.fixedIn, '4.17.21');
  assert.deepEqual(f[0]!.aliases, ['CVE-2021-23337']);
});

test('findings say direct or transitive with a shortest path from the root', () => {
  const f = matchAdvisories(parseCycloneDx(cdx()), vulns);
  const byId = Object.fromEntries(f.map((x) => [x.vuln, x]));
  assert.equal(byId['GHSA-listed']!.via, 'direct');
  assert.equal(byId['GHSA-lodash-1']!.via, 'transitive');
  assert.deepEqual(byId['GHSA-lodash-1']!.path, ['app', 'express', 'lodash']);
  assert.deepEqual(byId['GHSA-inner-1']!.path, ['app', 'express', 'lodash', 'nested']);
  const noGraph = matchAdvisories({ ...parseCycloneDx(cdx()), root: undefined, dependencies: {} } as never, vulns);
  assert.ok(noGraph.every((x) => x.via === 'unknown'));
});

test('version range edges and the upkeep adapter', () => {
  assert.equal(inRanges('4.17.21', { ranges: [{ fixed: '4.17.21' }] }), false);
  assert.equal(inRanges('4.17.20', { ranges: [{ fixed: '4.17.21' }] }), true);
  assert.equal(inRanges('1.0.0-rc.1', { ranges: [{ introduced: '1.0.0', fixed: '2.0.0' }] }), false);
  assert.equal(inRanges('3.0.0', { ranges: [{ introduced: '1.0.0' }] }), true);
  const v = fromUpkeep({ package: '@scope/inner', id: 'ADV-1', severity: 'critical', fixedIn: '1.0.9', introducedIn: '1.0.0' });
  assert.deepEqual(v.package, { type: 'npm', namespace: '@scope', name: 'inner' });
  assert.equal(matchAdvisories(parseCycloneDx(cdx()), [v]).length, 1);
  assert.equal(failing(matchAdvisories(parseCycloneDx(cdx()), [...vulns, v]), 'high').length, 2);
});

test('VEX not_affected and fixed remove findings, affected keeps them, a later statement wins', () => {
  const f = matchAdvisories(parseCycloneDx(cdx()), vulns);
  const r = applyVex(f, [
    { vuln: 'CVE-2021-23337', product: 'pkg:npm/lodash', status: 'not_affected', justification: 'code_not_reachable' },
    { vuln: 'GHSA-listed', product: 'express', status: 'affected' },
    { vuln: 'GHSA-inner-1', product: 'pkg:npm/%40scope/inner@9.9.9', status: 'fixed' },
  ]);
  assert.deepEqual(r.active.map((x) => x.vuln), ['GHSA-listed', 'GHSA-inner-1']);
  assert.equal(r.suppressed[0]!.statement.justification, 'code_not_reachable');
  const later = applyVex(f, [{ vuln: 'GHSA-listed', product: 'express', status: 'not_affected' }, { vuln: 'GHSA-listed', product: 'express', status: 'under_investigation' }]);
  assert.ok(later.active.some((x) => x.vuln === 'GHSA-listed'));
});

test('VEX writes and parses CycloneDX vulnerabilities with analysis', () => {
  const st = [{ vuln: 'CVE-1', product: 'lodash', status: 'not_affected' as const, justification: 'code_not_reachable', detail: 'never called' }, { vuln: 'CVE-1', product: 'nested', status: 'not_affected' as const, justification: 'code_not_reachable', detail: 'never called' }];
  const doc = writeVex(st);
  const v = (doc.vulnerabilities as { affects: unknown[]; analysis: { state: string } }[])[0]!;
  assert.equal(v.analysis.state, 'not_affected');
  assert.equal(v.affects.length, 2);
  assert.deepEqual(parseVex(doc), st);
  assert.deepEqual(parseVex({ vulnerabilities: [{ id: 'X', analysis: { state: 'resolved' }, affects: [{ ref: 'a' }] }, { id: 'Y', analysis: { state: 'weird' }, affects: [{ ref: 'a' }] }] }), [{ vuln: 'X', product: 'a', status: 'fixed' }]);
});

test('diffSboms reports added, removed and version changes by package identity', () => {
  const a = parseCycloneDx(cdx());
  const b = parseCycloneDx({ ...cdx(), components: [{ type: 'library', 'bom-ref': 'l2', name: 'lodash', version: '4.17.21', purl: 'pkg:npm/lodash@4.17.21' }, { type: 'library', 'bom-ref': 'new', name: 'zod', version: '3.0.0', purl: 'pkg:npm/zod@3.0.0' }] });
  const d = diffSboms(a, b);
  assert.deepEqual(d.added.map((c) => c.name), ['zod']);
  assert.deepEqual(d.removed.map((c) => c.name).sort(), ['express', 'inner']);
  assert.deepEqual(d.changed, [{ name: 'lodash', from: '4.17.20', to: '4.17.21' }]);
});

test('invalid purls inside a document are dropped rather than trusted', () => {
  const s = parseCycloneDx({ ...cdx(), components: [{ type: 'library', name: 'weird', version: '1', purl: 'not-a-purl' }] });
  assert.equal(s.components[0]!.purl, undefined);
  assert.deepEqual(matchAdvisories(s, vulns), []);
});

// ---------------------------------------------------------------------------------------------------------------
// Package URLs

test('purl: qualifiers are decoded, keys lower-cased, empty values dropped, and a bare ? adds nothing', () => {
  assert.deepEqual(parsePurl('pkg:maven/org.apache.commons/io@1.3.4?classifier=sources&Repository_Url=repo.spring.io%2Frelease'), { type: 'maven', namespace: 'org.apache.commons', name: 'io', version: '1.3.4', qualifiers: { classifier: 'sources', repository_url: 'repo.spring.io/release' } });
  assert.deepEqual(parsePurl('pkg:npm/a?x=&y=1&&'), { type: 'npm', name: 'a', qualifiers: { y: '1' } });
  assert.deepEqual(parsePurl('pkg:npm/a?'), { type: 'npm', name: 'a' });
  assert.deepEqual(parsePurl('pkg:npm/a?x='), { type: 'npm', name: 'a' });
  assert.deepEqual(parsePurl('pkg:npm/a?k=v=w'), { type: 'npm', name: 'a', qualifiers: { k: 'v=w' } });
});

test('purl: the scheme and type are case-insensitive, leading slashes after pkg: are ignored, and a subpath loses empty and dot segments', () => {
  assert.deepEqual(parsePurl('PKG:NPM/x'), { type: 'npm', name: 'x' });
  assert.deepEqual(parsePurl('pkg://npm/x'), { type: 'npm', name: 'x' });
  assert.equal(parsePurl('pkg:npm/a#/./b//c/../d/').subpath, 'b/c/d');
  assert.equal(parsePurl('pkg:npm/a#').subpath, undefined);
  assert.equal(parsePurl('pkg:npm/a#.').subpath, undefined);
  assert.equal(parsePurl('pkg:npm/a#x%2Fy/z').subpath, 'x/y/z');
  assert.deepEqual(parsePurl('pkg:generic/a.b+c-d@1'), { type: 'generic', name: 'a.b+c-d', version: '1' });
});

test('purl: names are normalised per type, and only the parts the type folds are folded', () => {
  assert.deepEqual(parsePurl('pkg:pypi/Foo_Bar.Baz@1'), { type: 'pypi', name: 'foo-bar.baz', version: '1' });
  assert.deepEqual(parsePurl('pkg:github/Owner/Repo@V1'), { type: 'github', namespace: 'owner', name: 'repo', version: 'V1' });
  assert.deepEqual(parsePurl('pkg:deb/Debian/Curl@7.0'), { type: 'deb', namespace: 'debian', name: 'Curl', version: '7.0' });
  assert.deepEqual(parsePurl('pkg:rpm/Fedora/Curl'), { type: 'rpm', namespace: 'fedora', name: 'Curl' });
  assert.deepEqual(parsePurl('pkg:maven/Org.Foo/Bar-Baz@1'), { type: 'maven', namespace: 'Org.Foo', name: 'Bar-Baz', version: '1' });
  assert.deepEqual(parsePurl('pkg:npm/@Angular/Core'), { type: 'npm', namespace: '@angular', name: 'core' });
  assert.deepEqual(parsePurl('pkg:npm/%40Angular/Core'), { type: 'npm', namespace: '@angular', name: 'core' });
  assert.deepEqual(parsePurl('pkg:nuget/Newtonsoft.Json@13.0.1'), { type: 'nuget', name: 'Newtonsoft.Json', version: '13.0.1' });
});

test('purl: percent escapes decode in every part, and a package name may hold an encoded slash', () => {
  assert.deepEqual(parsePurl('pkg:generic/a%2Fb@1%2B2?q=%26%3D#s%20p'), { type: 'generic', name: 'a/b', version: '1+2', qualifiers: { q: '&=' }, subpath: 's p' });
  assert.equal(parsePurl('pkg:generic/%E2%82%AC@1').name, '€');
  assert.equal(formatPurl(parsePurl('pkg:generic/a%2Fb')), 'pkg:generic/a%2Fb');
});

test('purl: a text of exactly 2048 characters is read and one more is refused', () => {
  const ok = `pkg:npm/${'x'.repeat(2040)}`;
  assert.equal(ok.length, 2048);
  assert.equal(parsePurl(ok).name.length, 2040);
  assert.throws(() => parsePurl(`${ok}x`), /at most 2048/);
  assert.throws(() => parsePurl(5 as never), /at most 2048/);
});

test('purl: malformed text is refused with a reason that names the problem', () => {
  const cases: [string, RegExp][] = [
    ['npm/lodash', /starts with pkg:/],
    ['pkg:lodash', /needs a type and a name/],
    ['pkg:/lodash', /needs a type and a name/],
    ['pkg:npm', /needs a type and a name/],
    ['pkg:npm/', /needs a name/],
    ['pkg:npm//', /needs a name/],
    ['pkg:1npm/x', /bad package type/],
    ['pkg:np m/x', /bad package type/],
    ['pkg:np_m/x', /bad package type/],
    ['pkg:npm/a?=x', /key=value/],
    ['pkg:npm/a?b', /key=value/],
    ['pkg:npm/a?B$=1', /bad qualifier key/],
    ['pkg:npm/a?1k=1', /bad qualifier key/],
    ['pkg:npm/a?k=1&K=2', /appears twice/],
    ['pkg:npm/a?k=&k=2', /appears twice/],
    ['pkg:npm/a@', /empty version/],
    ['pkg:npm/a@%00', /control characters/],
    ['pkg:npm/a%0Ab', /control characters/],
    ['pkg:npm/a?k=%1F', /control characters/],
    ['pkg:npm/a#%0D', /control characters/],
    ['pkg:npm/a@1@2', /%40/],
    ['pkg:npm/a@b/c@1', /%40/],
    ['pkg:npm/@x', /%40/],
    ['pkg:npm/%zz', /percent escape/],
    ['pkg:npm/a@%e0%a4%a', /percent escape/],
    ['pkg:npm/a?k=%', /percent escape/],
    ['pkg:npm/a#%', /percent escape/],
  ];
  for (const [bad, why] of cases) assert.throws(() => parsePurl(bad), (e: unknown) => e instanceof SbomError && why.test(e.message), bad);
});

test('purl: the encoded form is canonical, with the characters encodeURIComponent leaves bare encoded', () => {
  assert.equal(formatPurl({ type: 'npm', name: "a!'()*", version: '1.0.0+build' }), 'pkg:npm/a%21%27%28%29%2A@1.0.0%2Bbuild');
  assert.equal(formatPurl({ type: 'generic', name: 'a', version: 'x:y' }), 'pkg:generic/a@x:y');
  assert.equal(formatPurl({ type: 'generic', name: 'a b/c', version: '1 2', qualifiers: { k: 'v w&x' }, subpath: 'p q/r' }), 'pkg:generic/a%20b%2Fc@1%202?k=v%20w%26x#p%20q/r');
  assert.equal(formatPurl({ type: 'generic', namespace: 'a b/c', name: 'n' }), 'pkg:generic/a%20b/c/n');
  assert.equal(formatPurl({ type: 'generic', name: 'a', qualifiers: { B: '1', a: '2', c: '3' } }), 'pkg:generic/a?a=2&b=1&c=3');
  assert.equal(formatPurl({ type: 'generic', name: 'a', qualifiers: { k: '' } }), 'pkg:generic/a');
  assert.equal(formatPurl({ type: 'generic', name: 'a', qualifiers: {} }), 'pkg:generic/a');
  assert.equal(formatPurl({ type: 'generic', name: 'a', subpath: '' }), 'pkg:generic/a');
  assert.equal(formatPurl({ type: 'generic', name: 'a', version: '' }), 'pkg:generic/a');
  assert.equal(formatPurl({ type: 'generic', namespace: '', name: 'a' }), 'pkg:generic/a');
});

test('purl: formatting refuses what could not be read back', () => {
  const bad: [Parameters<typeof formatPurl>[0], RegExp][] = [
    [{ type: 'npm', name: '' }, /needs a name/],
    [{ type: '', name: 'a' }, /bad package type/],
    [{ type: 'Bad Type', name: 'a' }, /bad package type/],
    [{ type: 'npm', name: 'a', qualifiers: { 'bad key': '1' } }, /bad qualifier key/],
    [{ type: 'npm', name: 'a', qualifiers: { K: '1', k: '2' } }, /appears twice/],
    [{ type: 'npm', name: 'a\nb' }, /control characters/],
    [{ type: 'npm', name: 'a', version: '1\u0000' }, /control characters/],
    [{ type: 'npm', name: 'a', namespace: 'x\u001f' }, /control characters/],
    [{ type: 'npm', name: 'a', subpath: 'x\ty' }, /control characters/],
    [{ type: 'npm', name: 'a', qualifiers: { k: 'v\r' } }, /control characters/],
    [{ type: 'npm', name: 'a', namespace: 'x//y' }, /empty part/],
    [{ type: 'npm', name: 'a', namespace: '/x' }, /empty part/],
    [{ type: 'npm', name: 'a', subpath: 'x//y' }, /subpath/],
    [{ type: 'npm', name: 'a', subpath: 'x/../y' }, /subpath/],
    [{ type: 'npm', name: 'a', subpath: './y' }, /subpath/],
  ];
  for (const [p, why] of bad) assert.throws(() => formatPurl(p), (e: unknown) => e instanceof SbomError && why.test(e.message), JSON.stringify(p));
});

test('purl: what is formatted reads back to the same package, whatever the characters', () => {
  const samples = [
    { type: 'generic', name: 'a#b?c@d/e f', version: '1@2#3?4', qualifiers: { k: '#?&=@/ ' }, subpath: 'a#b/c?d' },
    { type: 'maven', namespace: 'org.example/x', name: 'ünï', version: '€' },
    { type: 'npm', namespace: '@scope', name: 'n!\'()*~' },
  ];
  for (const p of samples) {
    const text = formatPurl(p);
    assert.deepEqual(parsePurl(text), parsePurl(formatPurl(parsePurl(text))));
    assert.equal(formatPurl(parsePurl(text)), text);
  }
  assert.deepEqual(parsePurl(formatPurl(samples[0]!)), samples[0]);
});

// ---------------------------------------------------------------------------------------------------------------
// License expressions

test('license expressions: the SPDX grammar is accepted', () => {
  for (const ok of ['MIT', 'Apache-2.0+', 'MIT OR Apache-2.0', 'MIT AND Apache-2.0', 'GPL-2.0-only WITH Classpath-exception-2.0', 'GPL-2.0+ WITH Classpath-exception-2.0', '(MIT OR Apache-2.0) AND BSD-3-Clause', 'MIT AND (Apache-2.0 OR (GPL-2.0+ WITH Foo-exception))', 'MIT OR Apache-2.0 AND BSD-2-Clause', 'LicenseRef-custom.1', 'DocumentRef-other:LicenseRef-x', 'GPL-2.0 WITH DocumentRef-d:AdditionRef-a', 'GPL-2.0 WITH AdditionRef-a', '(MIT)', '((MIT))', 'MIT\tOR\nApache-2.0', '(MIT)AND(Apache-2.0)', 'a', 'LicenseRef', '0BSD', 'MIT OR MIT OR MIT']) assert.equal(isLicenseExpression(ok), true, ok);
});

test('license expressions: anything that is not the grammar is refused', () => {
  const bad = ['', ' ', 'MIT OR', 'OR MIT', 'MIT AND OR Apache-2.0', 'MIT AND', 'AND', '(MIT', 'MIT)', '()', '(', ')', '(MIT OR)', 'MIT Apache-2.0', 'mit or apache-2.0', 'MIT and Apache-2.0', 'MIT WITH', 'WITH MIT', 'MIT WITH AND', 'MIT WITH Foo WITH Bar', 'MIT WITH (Foo)', 'MIT WITH Foo+', 'NONE', 'NOASSERTION', 'MIT OR NONE', 'NOASSERTION AND MIT', 'MIT++', '+MIT', 'MIT+ +', 'LicenseRef-x+', 'DocumentRef-d:MIT', 'DocumentRef-:LicenseRef-x', 'A_B', 'MIT, Apache-2.0', 'MIT/Apache-2.0', 'MIT;OR', 'MIT OR (Apache-2.0', '(MIT OR Apache-2.0) WITH x', 'a'.repeat(1001), `${'('.repeat(50)}MIT${')'.repeat(50)}`];
  for (const b of bad) assert.equal(isLicenseExpression(b), false, b);
  assert.equal(isLicenseExpression(5 as never), false);
  assert.equal(isLicenseExpression(undefined as never), false);
  assert.equal(isLicenseExpression(`${'('.repeat(5)}MIT${')'.repeat(5)}`), true);
  assert.equal(isLicenseExpression('a'.repeat(1000)), true);
});

// ---------------------------------------------------------------------------------------------------------------
// CycloneDX

const bom = (extra: Record<string, unknown> = {}) => ({ bomFormat: 'CycloneDX', specVersion: '1.5', ...extra });
const one = (c: Record<string, unknown>) => parseCycloneDx(bom({ components: [c] })).components[0]!;

test('CycloneDX parse: every supported spec version is read and the others are refused by name', () => {
  for (const v of ['1.4', '1.5', '1.6']) assert.equal(parseCycloneDx(bom({ specVersion: v })).specVersion, v);
  for (const v of ['1.3', '1.7', '2.0', '1.55', '1.', 1.5, undefined]) assert.throws(() => parseCycloneDx(bom({ specVersion: v })), (e: unknown) => e instanceof SbomError && /not supported/.test(e.message), String(v));
  assert.throws(() => parseCycloneDx(bom({ specVersion: 'x'.repeat(11) })), /not supported/);
  assert.throws(() => parseCycloneDx({ specVersion: '1.5' }), /not a CycloneDX/);
  assert.throws(() => parseCycloneDx('[1]'), /not a JSON object/);
  assert.throws(() => parseCycloneDx(null), /not a JSON object/);
  assert.throws(() => parseCycloneDx('{'), /not valid JSON/);
  assert.throws(() => parseCycloneDx('x'.repeat(50_000_001)), /too large/);
});

test('CycloneDX parse: component fields are kept only when they are well formed', () => {
  assert.deepEqual(one({ name: 'a' }), { ref: 'a@', name: 'a', type: 'library', licenses: [], hashes: [] });
  assert.deepEqual(one({ name: 'a', version: '1' }), { ref: 'a@1', name: 'a', version: '1', type: 'library', licenses: [], hashes: [] });
  assert.equal(one({ name: 'a', 'bom-ref': 'r1', version: '1' }).ref, 'r1');
  assert.equal(one({ name: 'a', purl: 'pkg:npm/%40Scope/A@1' }).ref, 'pkg:npm/%40scope/a@1');
  assert.equal(one({ name: 'a', purl: 'pkg:npm/%40Scope/A@1' }).purl, 'pkg:npm/%40scope/a@1');
  assert.equal(one({ name: 'a', purl: 'nonsense', version: '2' }).ref, 'a@2');
  assert.equal(one({ name: 'a', purl: 'x'.repeat(2049) }).purl, undefined);
  assert.equal(one({ name: 'a', version: 'v'.repeat(201) }).version, undefined);
  assert.equal(one({ name: 'a', version: 'v'.repeat(200) }).version?.length, 200);
  assert.equal(one({ name: 'a', version: '' }).version, undefined);
  assert.equal(one({ name: 'a', version: 5 }).version, undefined);
  assert.equal(one({ name: 'a', supplier: { name: 'Acme' } }).supplier, 'Acme');
  assert.equal(one({ name: 'a', supplier: { name: 's'.repeat(301) } }).supplier, undefined);
  assert.equal(one({ name: 'a', supplier: 'Acme' }).supplier, undefined);
  assert.equal(one({ name: 'n'.repeat(500) }).name.length, 500);
  assert.throws(() => one({ name: 'n'.repeat(501) }), /no name/);
  assert.throws(() => one({ name: '' }), /no name/);
  assert.throws(() => one({ name: 5 }), /no name/);
  assert.equal(one({ name: 'a', 'bom-ref': 'r'.repeat(1001) }).ref, 'a@');
  assert.equal(one({ name: 'a', 'bom-ref': 'r'.repeat(1000) }).ref.length, 1000);
});

test('CycloneDX parse: the component type is one the spec names, else library', () => {
  for (const t of ['application', 'framework', 'library', 'container', 'platform', 'operating-system', 'device', 'device-driver', 'firmware', 'file', 'machine-learning-model', 'data', 'cryptographic-asset']) assert.equal(one({ name: 'a', type: t }).type, t);
  for (const t of ['weird', '', 5, 'Library']) assert.equal(one({ name: 'a', type: t }).type, 'library');
});

test('CycloneDX parse: licenses keep ids, names and valid expressions and drop the rest', () => {
  const lic = (licenses: unknown[]) => one({ name: 'a', licenses }).licenses;
  assert.deepEqual(lic([{ license: { id: 'MIT' } }, { license: { id: 'Apache-2.0' } }]), ['MIT', 'Apache-2.0']);
  assert.deepEqual(lic([{ license: { name: 'Custom Terms' } }]), ['Custom Terms']);
  assert.deepEqual(lic([{ license: { id: 'MIT', name: 'ignored' } }]), ['MIT']);
  assert.deepEqual(lic([{ license: { id: 'not an id', name: 'Fallback' } }]), ['Fallback']);
  assert.deepEqual(lic([{ license: { id: 'not an id' } }]), []);
  assert.deepEqual(lic([{ expression: 'MIT OR Apache-2.0' }]), ['MIT OR Apache-2.0']);
  assert.deepEqual(lic([{ expression: 'MIT OR' }]), []);
  assert.deepEqual(lic([{ expression: '(MIT' }, { license: { id: 'ISC' } }]), ['ISC']);
  assert.deepEqual(lic([{ expression: 'x'.repeat(501) }]), []);
  assert.deepEqual(lic([{ license: { id: 'i'.repeat(201) } }]), []);
  assert.deepEqual(lic([{ license: { name: 'n'.repeat(201) } }]), []);
  assert.deepEqual(lic([null, 5, 'MIT', {}, { license: 5 }]), []);
  assert.deepEqual(one({ name: 'a', licenses: 'MIT' }).licenses, []);
  assert.deepEqual(lic([{ license: { id: 'GPL-2.0+' } }]), ['GPL-2.0+']);
});

test('CycloneDX parse: hashes are named in the CycloneDX spelling, have the length of their algorithm and are lower-case', () => {
  const h = (hashes: unknown[]) => one({ name: 'a', hashes }).hashes;
  const hex = (n: number, c = 'a') => c.repeat(n);
  assert.deepEqual(h([{ alg: 'MD5', content: hex(32, 'A') }, { alg: 'SHA-1', content: hex(40) }, { alg: 'SHA-256', content: hex(64) }, { alg: 'SHA-384', content: hex(96) }, { alg: 'SHA-512', content: hex(128) }]), [{ alg: 'MD5', value: hex(32) }, { alg: 'SHA-1', value: hex(40) }, { alg: 'SHA-256', value: hex(64) }, { alg: 'SHA-384', value: hex(96) }, { alg: 'SHA-512', value: hex(128) }]);
  assert.deepEqual(h([{ alg: 'SHA3-256', content: hex(64) }, { alg: 'SHA3-384', content: hex(96) }, { alg: 'SHA3-512', content: hex(128) }, { alg: 'BLAKE2b-256', content: hex(64) }, { alg: 'BLAKE2b-384', content: hex(96) }, { alg: 'BLAKE2b-512', content: hex(128) }, { alg: 'BLAKE3', content: hex(64) }]).map((x) => x.alg), ['SHA3-256', 'SHA3-384', 'SHA3-512', 'BLAKE2b-256', 'BLAKE2b-384', 'BLAKE2b-512', 'BLAKE3']);
  assert.deepEqual(h([{ alg: 'sha256', content: hex(64) }, { alg: 'Sha-1', content: hex(40) }, { alg: 'blake2B-256', content: hex(64) }]).map((x) => x.alg), ['SHA-256', 'SHA-1', 'BLAKE2b-256']);
  assert.deepEqual(h([{ alg: 'SHA-256', content: hex(63) }, { alg: 'SHA-256', content: hex(65) }, { alg: 'SHA-1', content: hex(64) }, { alg: 'MD5', content: hex(40) }, { alg: 'SHA-256', content: `${hex(63)}g` }, { alg: 'SHA-224', content: hex(56) }, { alg: 'CRC32', content: hex(8) }, { alg: 'constructor', content: hex(64) }, { alg: '', content: hex(64) }, { alg: 'SHA-256', content: '' }, { alg: 'SHA-256' }, null, 'x']), []);
});

test('CycloneDX parse: the document facts are kept when valid', () => {
  const s = parseCycloneDx(bom({ serialNumber: 'urn:uuid:3e671687-395b-41f5-a30f-a58921a69b79', metadata: { timestamp: '2026-01-02T03:04:05Z', component: { name: 'shop', version: '2.0.0', 'bom-ref': 'shop-ref' } } }));
  assert.equal(s.serial, 'urn:uuid:3e671687-395b-41f5-a30f-a58921a69b79');
  assert.equal(s.created, '2026-01-02T03:04:05Z');
  assert.equal(s.name, 'shop');
  assert.equal(s.root, 'shop-ref');
  assert.equal(s.rootVersion, '2.0.0');
  assert.equal(s.format, 'cyclonedx');
  for (const bad of ['http://example.com/x', 'urn:uuid:XYZ', 'urn:uuid:3E671687-395B-41F5-A30F-A58921A69B79', 5]) assert.equal(parseCycloneDx(bom({ serialNumber: bad })).serial, undefined, String(bad));
  const bare = parseCycloneDx(bom());
  assert.deepEqual(bare, { format: 'cyclonedx', specVersion: '1.5', components: [], dependencies: {} });
  assert.equal(parseCycloneDx(bom({ metadata: { timestamp: 't'.repeat(41) } })).created, undefined);
});

test('CycloneDX parse: the root is the metadata component, named by its bom-ref or else its name and version', () => {
  assert.equal(parseCycloneDx(bom({ metadata: { component: { name: 'shop', version: '1.0' } } })).root, 'shop@1.0');
  assert.equal(parseCycloneDx(bom({ metadata: { component: { name: 'shop' } } })).root, 'shop@');
  assert.equal(parseCycloneDx(bom({ metadata: { component: { 'bom-ref': 'x' } } })).root, 'x');
  assert.equal(parseCycloneDx(bom({ metadata: { component: {} } })).root, undefined);
  assert.equal(parseCycloneDx(bom({ metadata: {} })).root, undefined);
  // The version of a root that is also a listed component belongs to that component.
  const listed = parseCycloneDx(bom({ metadata: { component: { name: 'shop', version: '1.0', 'bom-ref': 'r' } }, components: [{ name: 'shop', version: '1.0', 'bom-ref': 'r' }] }));
  assert.equal(listed.rootVersion, undefined);
  assert.equal(parseCycloneDx(bom({ metadata: { component: { name: 'shop', 'bom-ref': 'r' } } })).rootVersion, undefined);
  assert.equal(parseCycloneDx(bom({ metadata: { component: { name: 'shop', version: 'v'.repeat(201) } } })).rootVersion, undefined);
});

test('CycloneDX parse: the tool is the first named one in either layout', () => {
  const tool = (tools: unknown) => parseCycloneDx(bom({ metadata: { tools } })).tool;
  assert.equal(tool({ components: [{ name: 'a' }, { name: 'b' }] }), 'a');
  assert.equal(tool([{ vendor: 'v', name: 'legacy' }]), 'legacy');
  assert.equal(tool([{ vendor: 'v' }, { name: 'second' }]), 'second');
  assert.equal(tool({ components: [{ name: 5 }, { name: 'ok' }] }), 'ok');
  assert.equal(tool({ components: [{ name: 'n'.repeat(201) }] }), undefined);
  assert.equal(tool({ components: [{ name: 'n'.repeat(200) }] })?.length, 200);
  assert.equal(tool({ components: [] }), undefined);
  assert.equal(tool('x'), undefined);
  assert.equal(tool(undefined), undefined);
});

test('CycloneDX parse: nesting up to the limit is read and one level more is refused', () => {
  const nest = (levels: number) => {
    let c: Record<string, unknown> = { name: `n${levels - 1}` };
    for (let i = levels - 2; i >= 0; i--) c = { name: `n${i}`, components: [c] };
    return c;
  };
  assert.equal(parseCycloneDx(bom({ components: [nest(40)] })).components.length, 40);
  assert.throws(() => parseCycloneDx(bom({ components: [nest(41)] })), /nested too deeply/);
});

test('CycloneDX parse: component and edge counts are capped', () => {
  const many = (n: number) => Array.from({ length: n }, (_, i) => ({ name: `c${i}` }));
  assert.equal(parseCycloneDx(bom({ components: many(100_000) })).components.length, 100_000);
  assert.throws(() => parseCycloneDx(bom({ components: many(100_001) })), /too many components/);
  const edges = (n: number) => bom({ dependencies: [{ ref: 'a', dependsOn: Array.from({ length: n }, (_, i) => `d${i}`) }] });
  assert.equal(parseCycloneDx(edges(1_000_000)).dependencies['a']!.length, 1_000_000);
  assert.throws(() => parseCycloneDx(edges(1_000_001)), /too many dependency edges/);
});

test('CycloneDX parse: junk entries are skipped and the dependency graph is kept as a set per ref', () => {
  const s = parseCycloneDx(bom({ components: [null, 5, 'x', { name: 'a', 'bom-ref': 'a' }], dependencies: [null, { dependsOn: ['a'] }, { ref: '' }, { ref: 'a', dependsOn: ['b', 5, 'b', 'c', null] }, { ref: 'z' }] }));
  assert.deepEqual(s.components.map((c) => c.ref), ['a']);
  assert.deepEqual(s.dependencies, { a: ['b', 'c'], z: [] });
  assert.deepEqual(parseCycloneDx(bom({ dependencies: 'x', components: 'y' })).components, []);
  assert.throws(() => parseCycloneDx(bom({ components: [{ name: 'a', 'bom-ref': 'dup' }, { name: 'b', 'bom-ref': 'dup' }] })), (e: unknown) => e instanceof SbomError && /two components have the ref "dup"/.test(e.message));
  assert.throws(() => parseCycloneDx(bom({ components: [{ name: 'a' }, { name: 'a' }] })), /two components/);
});

test('CycloneDX parse: refs named like Object.prototype members are ordinary refs', () => {
  const s = parseCycloneDx(bom({
    metadata: { component: { name: 'app', 'bom-ref': 'app' } },
    components: ['constructor', 'toString', '__proto__', 'hasOwnProperty'].map((r) => ({ name: r, 'bom-ref': r, version: '1.0.0', purl: `pkg:npm/${r.replace(/_/g, '')}@1.0.0` })),
    dependencies: [{ ref: 'app', dependsOn: ['constructor'] }, { ref: 'constructor', dependsOn: ['toString'] }, { ref: 'toString', dependsOn: ['__proto__'] }, { ref: '__proto__', dependsOn: ['hasOwnProperty'] }],
  }));
  assert.equal(Object.getPrototypeOf(s.dependencies), Object.prototype);
  assert.deepEqual(Object.keys(s.dependencies).sort(), ['__proto__', 'app', 'constructor', 'toString']);
  assert.deepEqual(Object.getOwnPropertyDescriptor(s.dependencies, '__proto__')?.value, ['hasOwnProperty']);
  const f = matchAdvisories(s, [{ id: 'V', severity: 'low', package: { type: 'npm', name: 'hasownproperty' }, ranges: [{ introduced: '0' }] }, { id: 'W', severity: 'low', package: { type: 'npm', name: 'proto' }, ranges: [{ introduced: '0' }] }]);
  assert.deepEqual(f.map((x) => [x.vuln, x.path]), [['V', ['app', 'constructor', 'toString', '__proto__', 'hasOwnProperty']], ['W', ['app', 'constructor', 'toString', '__proto__']]]);
  // A component the graph does not mention is not reached through Object.prototype either.
  const lone = parseCycloneDx(bom({ metadata: { component: { name: 'app', 'bom-ref': 'app' } }, components: [{ name: 'constructor', 'bom-ref': 'constructor', version: '1', purl: 'pkg:npm/constructor@1' }], dependencies: [{ ref: 'app', dependsOn: ['constructor'] }] }));
  const g = matchAdvisories(lone, [{ id: 'C', severity: 'low', package: { type: 'npm', name: 'constructor' }, ranges: [{ introduced: '0' }] }]);
  assert.deepEqual(g.map((x) => [x.via, x.path]), [['direct', ['app', 'constructor']]]);
});

const comp = (ref: string, extra: Record<string, unknown> = {}) => ({ ref, name: ref, type: 'library', licenses: [] as string[], hashes: [] as { alg: string; value: string }[], ...extra });
const model = (extra: Record<string, unknown> = {}) => ({ format: 'cyclonedx' as const, specVersion: '1.5', components: [comp('a')], dependencies: {}, ...extra }) as never;
const fixedNow = () => new Date('2026-05-06T07:08:09.123Z');
type Out = { components: Record<string, unknown>[]; metadata: Record<string, unknown>; dependencies: { ref: string; dependsOn: string[] }[]; [k: string]: unknown };
const cdxOut = (m: unknown, o: Parameters<typeof writeCycloneDx>[1] = {}) => writeCycloneDx(m as never, { now: fixedNow, serial: () => '11111111-1111-4111-8111-111111111111', ...o }) as Out;

test('CycloneDX write: the document frame, with the defaults and the injected clock and serial', () => {
  const out = cdxOut(model());
  assert.deepEqual(Object.keys(out), ['bomFormat', 'specVersion', 'serialNumber', 'version', 'metadata', 'components', 'dependencies']);
  assert.equal(out['bomFormat'], 'CycloneDX');
  assert.equal(out['specVersion'], '1.5');
  assert.equal(out['version'], 1);
  assert.equal(out['serialNumber'], 'urn:uuid:11111111-1111-4111-8111-111111111111');
  assert.deepEqual(out.metadata, { timestamp: '2026-05-06T07:08:09.123Z' });
  for (const v of ['1.4', '1.5', '1.6'] as const) assert.equal(cdxOut(model(), { specVersion: v })['specVersion'], v);
  const real = writeCycloneDx(model());
  assert.match(String(real['serialNumber']), /^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.match(String((real['metadata'] as { timestamp: string }).timestamp), /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
});

test('CycloneDX write: a serial number that is not a lower-case uuid URN is replaced, a good one kept', () => {
  assert.equal(cdxOut(model({ serial: 'urn:uuid:3e671687-395b-41f5-a30f-a58921a69b79' }))['serialNumber'], 'urn:uuid:3e671687-395b-41f5-a30f-a58921a69b79');
  for (const bad of ['https://example.invalid/spdx/abc', 'urn:uuid:3E671687-395B-41F5-A30F-A58921A69B79', 'urn:uuid:nope', 'urn:uuid:3e671687-395b-41f5-a30f-a58921a69b79x', 'xurn:uuid:3e671687-395b-41f5-a30f-a58921a69b79']) assert.equal(cdxOut(model({ serial: bad }))['serialNumber'], 'urn:uuid:11111111-1111-4111-8111-111111111111', bad);
});

test('CycloneDX write: a timestamp the model carries is kept', () => {
  assert.equal(cdxOut(model({ created: '2026-01-02T03:04:05Z' })).metadata['timestamp'], '2026-01-02T03:04:05Z');
});

test('CycloneDX write: tools are an array in 1.4 and an object with components from 1.5', () => {
  assert.deepEqual(cdxOut(model({ tool: 't' }), { specVersion: '1.4' }).metadata['tools'], [{ name: 't' }]);
  assert.deepEqual(cdxOut(model({ tool: 't' }), { specVersion: '1.5' }).metadata['tools'], { components: [{ type: 'application', name: 't' }] });
  assert.deepEqual(cdxOut(model({ tool: 't' }), { specVersion: '1.6' }).metadata['tools'], { components: [{ type: 'application', name: 't' }] });
  assert.deepEqual(cdxOut(model({ tool: 't' })).metadata['tools'], { components: [{ type: 'application', name: 't' }] });
  assert.equal('tools' in cdxOut(model()).metadata, false);
});

test('CycloneDX write: component fields appear only when the component has them', () => {
  const full = cdxOut(model({ components: [comp('a', { version: '1', purl: 'pkg:npm/a@1', supplier: 'Acme', licenses: ['MIT'], hashes: [{ alg: 'SHA-1', value: 'a'.repeat(40) }] })] })).components[0];
  assert.deepEqual(full, { type: 'library', 'bom-ref': 'a', name: 'a', version: '1', purl: 'pkg:npm/a@1', supplier: { name: 'Acme' }, licenses: [{ expression: 'MIT' }], hashes: [{ alg: 'SHA-1', content: 'a'.repeat(40) }] });
  assert.deepEqual(cdxOut(model()).components[0], { type: 'library', 'bom-ref': 'a', name: 'a' });
});

test('CycloneDX write: the component type is one the chosen spec version has, else library', () => {
  const type = (t: string, v: '1.4' | '1.5' | '1.6') => cdxOut(model({ components: [comp('a', { type: t })] }), { specVersion: v }).components[0]!['type'];
  assert.equal(type('application', '1.4'), 'application');
  assert.equal(type('platform', '1.4'), 'library');
  assert.equal(type('platform', '1.5'), 'platform');
  assert.equal(type('data', '1.4'), 'library');
  assert.equal(type('machine-learning-model', '1.5'), 'machine-learning-model');
  assert.equal(type('cryptographic-asset', '1.5'), 'library');
  assert.equal(type('cryptographic-asset', '1.6'), 'cryptographic-asset');
  assert.equal(type('nonsense', '1.6'), 'library');
  assert.equal(type('file', '1.4'), 'file');
});

test('CycloneDX write: licenses are one expression or a list of named licenses, never a mixture', () => {
  const lic = (licenses: string[]) => cdxOut(model({ components: [comp('a', { licenses })] })).components[0]!['licenses'];
  assert.deepEqual(lic(['MIT']), [{ expression: 'MIT' }]);
  assert.deepEqual(lic(['MIT OR Apache-2.0']), [{ expression: 'MIT OR Apache-2.0' }]);
  assert.deepEqual(lic(['MIT', 'Apache-2.0']), [{ expression: 'MIT AND Apache-2.0' }]);
  assert.deepEqual(lic(['MIT', 'Apache-2.0 OR GPL-2.0']), [{ expression: 'MIT AND (Apache-2.0 OR GPL-2.0)' }]);
  assert.deepEqual(lic(['A OR B', 'C AND D']), [{ expression: '(A OR B) AND (C AND D)' }]);
  assert.deepEqual(lic(['Custom Terms']), [{ license: { name: 'Custom Terms' } }]);
  assert.deepEqual(lic(['MIT', 'Custom Terms']), [{ license: { name: 'MIT' } }, { license: { name: 'Custom Terms' } }]);
  assert.deepEqual(lic(['MIT OR', 'ISC']), [{ license: { name: 'MIT OR' } }, { license: { name: 'ISC' } }]);
  assert.equal('licenses' in cdxOut(model()).components[0]!, false);
});

test('CycloneDX write: hashes are written under CycloneDX names whichever spelling the model holds, and bad ones are left out', () => {
  const hashes = (h: { alg: string; value: string }[]) => cdxOut(model({ components: [comp('a', { hashes: h })] })).components[0]!['hashes'];
  assert.deepEqual(hashes([{ alg: 'SHA256', value: 'B'.repeat(64) }, { alg: 'sha-512', value: 'c'.repeat(128) }]), [{ alg: 'SHA-256', content: 'b'.repeat(64) }, { alg: 'SHA-512', content: 'c'.repeat(128) }]);
  assert.equal(hashes([{ alg: 'SHA-256', value: 'b'.repeat(63) }, { alg: 'NOPE', value: 'b'.repeat(64) }]), undefined);
});

test('CycloneDX write: the root is the metadata component and not a listed one', () => {
  const m = model({ root: 'app', name: 'shop', rootVersion: '1.0', components: [comp('a')], dependencies: { app: ['a'] } });
  const out = cdxOut(m);
  assert.deepEqual(out.metadata['component'], { type: 'application', 'bom-ref': 'app', name: 'shop', version: '1.0' });
  assert.deepEqual(out.components.map((c) => c['bom-ref']), ['a']);
  assert.deepEqual(out.dependencies, [{ ref: 'app', dependsOn: ['a'] }]);
  const listed = cdxOut(model({ root: 'app', components: [comp('app', { version: '2', type: 'application' }), comp('a')], dependencies: { app: ['a'] } }));
  assert.deepEqual(listed.metadata['component'], { type: 'application', 'bom-ref': 'app', name: 'app', version: '2' });
  assert.deepEqual(listed.components.map((c) => c['bom-ref']), ['a']);
  assert.deepEqual(cdxOut(model({ name: 'only-name' })).metadata['component'], { type: 'application', name: 'only-name' });
  assert.equal('component' in cdxOut(model({ root: 'ghost' })).metadata, false);
});

test('CycloneDX write: the dependency list is sorted, free of repeats, and names only refs the document defines', () => {
  const out = cdxOut(model({ root: 'app', name: 'shop', components: [comp('b'), comp('a'), comp('c')], dependencies: { c: ['a'], b: ['c', 'a', 'c', 'ghost'], ghost: ['a'], app: ['b'] } }));
  assert.deepEqual(out.dependencies, [{ ref: 'app', dependsOn: ['b'] }, { ref: 'b', dependsOn: ['a', 'c'] }, { ref: 'c', dependsOn: ['a'] }]);
  const noRoot = cdxOut(model({ root: 'app', components: [comp('a')], dependencies: { app: ['a'], a: ['app'] } }));
  assert.deepEqual(noRoot.dependencies, [{ ref: 'a', dependsOn: [] }]);
});

test('CycloneDX write: a cycle in the graph is written as it is', () => {
  const out = cdxOut(model({ components: [comp('a'), comp('b')], dependencies: { a: ['b'], b: ['a'] } }));
  assert.deepEqual(out.dependencies, [{ ref: 'a', dependsOn: ['b'] }, { ref: 'b', dependsOn: ['a'] }]);
  assert.deepEqual(parseCycloneDx(out).dependencies, { a: ['b'], b: ['a'] });
});

test('CycloneDX write: two components with one ref are refused', () => {
  assert.throws(() => cdxOut(model({ components: [comp('a'), comp('a')] })), /share a ref/);
});

test('CycloneDX: SPDX-style data written to CycloneDX reads back as itself', () => {
  const s = parseSpdx(spdx());
  const out = writeCycloneDx(s, { now: fixedNow });
  assert.match(String(out['serialNumber']), /^urn:uuid:/);
  const back = parseCycloneDx(out);
  assert.deepEqual(back.components.find((c) => c.name === 'lodash')!.hashes, [{ alg: 'SHA-256', value: sha }]);
  assert.deepEqual(back.components.find((c) => c.name === 'lodash')!.licenses, ['MIT']);
});

// ---------------------------------------------------------------------------------------------------------------
// SPDX

const spdxDoc = (extra: Record<string, unknown> = {}, packages: unknown[] = [{ SPDXID: 'SPDXRef-a', name: 'a' }]) => ({ ...spdx(), packages, relationships: [], ...extra });
const spkg = (extra: Record<string, unknown> = {}) => parseSpdx(spdxDoc({}, [{ SPDXID: 'SPDXRef-a', name: 'a', ...extra }])).components[0]!;

test('SPDX parse: 2.2 and 2.3 are read and everything else is refused', () => {
  assert.equal(parseSpdx({ ...spdx(), spdxVersion: 'SPDX-2.2' }).specVersion, '2.2');
  assert.equal(parseSpdx(spdx()).specVersion, '2.3');
  assert.equal(parseSpdx(JSON.stringify(spdx())).format, 'spdx');
  for (const v of ['SPDX-2.1', 'SPDX-2.4', 'SPDX-2.30', 'SPDX-3.0', 'spdx-2.3', '2.3', 'xSPDX-2.3', 'SPDX-2.3x']) assert.throws(() => parseSpdx({ ...spdx(), spdxVersion: v }), /is not SPDX 2.2 or 2.3 JSON/, v);
  assert.throws(() => parseSpdx({ ...spdx(), spdxVersion: undefined }), /this document is not SPDX/);
  assert.throws(() => parseSpdx('nope'), /not valid JSON/);
});

test('SPDX parse: the document facts are read', () => {
  const s = parseSpdx(spdx());
  assert.equal(s.serial, 'https://example.invalid/spdx/abc');
  assert.equal(s.created, '2026-01-02T03:04:05Z');
  assert.equal(s.name, 'shop');
  assert.equal(s.tool, 'scanner-1');
  assert.deepEqual(parseSpdx(spdxDoc({ creationInfo: { creators: ['Person: x', 5, 'Tool: first', 'Tool: second'] } })).tool, 'first');
  assert.equal(parseSpdx(spdxDoc({ creationInfo: undefined })).tool, undefined);
  assert.equal(parseSpdx(spdxDoc({ creationInfo: { created: 'c'.repeat(41) } })).created, undefined);
  assert.equal(parseSpdx(spdxDoc({ documentNamespace: 'n'.repeat(501) })).serial, undefined);
  assert.equal(parseSpdx(spdxDoc({ name: 'n'.repeat(501) })).name, undefined);
});

test('SPDX parse: a package needs a plain SPDXID and a name, once', () => {
  for (const id of ['x', 'SPDXRef-', 'SPDXRef-a b', 'SPDXRef-a_b', 'spdxref-a', 'SPDXRef-a/b', '']) assert.throws(() => parseSpdx(spdxDoc({}, [{ SPDXID: id, name: 'a' }])), /SPDXID/, id);
  assert.throws(() => parseSpdx(spdxDoc({}, [{ SPDXID: 'SPDXRef-a', name: '' }])), /SPDXID/);
  assert.throws(() => parseSpdx(spdxDoc({}, [{ SPDXID: 'SPDXRef-a', name: 'n'.repeat(501) }])), /SPDXID/);
  assert.throws(() => parseSpdx(spdxDoc({}, [{ SPDXID: `SPDXRef-${'a'.repeat(500)}`, name: 'a' }])), /SPDXID/);
  assert.equal(parseSpdx(spdxDoc({}, [{ SPDXID: `SPDXRef-${'a'.repeat(492)}`, name: 'a' }])).components.length, 1);
  assert.throws(() => parseSpdx(spdxDoc({}, [{ SPDXID: 'SPDXRef-a', name: 'a' }, { SPDXID: 'SPDXRef-a', name: 'b' }])), (e: unknown) => e instanceof SbomError && /two packages have the id SPDXRef-a/.test(e.message));
  assert.deepEqual(parseSpdx(spdxDoc({}, [null, 5, { SPDXID: 'SPDXRef-ok.1-x', name: 'a' }])).components.map((c) => c.ref), ['SPDXRef-ok.1-x']);
  assert.deepEqual(parseSpdx(spdxDoc({ packages: 'x' })).components, []);
});

test('SPDX parse: the package count is capped', () => {
  const many = (n: number) => Array.from({ length: n }, (_, i) => ({ SPDXID: `SPDXRef-p${i}`, name: 'p' }));
  assert.equal(parseSpdx(spdxDoc({}, many(100_000))).components.length, 100_000);
  assert.throws(() => parseSpdx(spdxDoc({}, many(100_001))), /too many packages/);
});

test('SPDX parse: fields are kept when well formed', () => {
  assert.deepEqual(spkg(), { ref: 'SPDXRef-a', name: 'a', type: 'library', licenses: [], hashes: [] });
  assert.equal(spkg({ versionInfo: '1.2' }).version, '1.2');
  assert.equal(spkg({ versionInfo: 'v'.repeat(201) }).version, undefined);
  assert.equal(spkg({ supplier: 'Organization: Acme' }).supplier, 'Acme');
  assert.equal(spkg({ supplier: 'Person: Ann (ann@example.com)' }).supplier, 'Ann (ann@example.com)');
  assert.equal(spkg({ supplier: 'NOASSERTION' }).supplier, undefined);
  assert.equal(spkg({ supplier: 'Plain Name' }).supplier, 'Plain Name');
  assert.equal(spkg({ supplier: 's'.repeat(301) }).supplier, undefined);
});

test('SPDX parse: purl references are read when valid, the last valid one winning, and other reference types are ignored', () => {
  const ref = (referenceType: string, referenceLocator: unknown) => ({ referenceCategory: 'PACKAGE-MANAGER', referenceType, referenceLocator });
  assert.equal(spkg({ externalRefs: [ref('purl', 'pkg:npm/A@1')] }).purl, 'pkg:npm/a@1');
  assert.equal(spkg({ externalRefs: [ref('purl', 'pkg:npm/a@1'), ref('purl', 'pkg:npm/b@2')] }).purl, 'pkg:npm/b@2');
  assert.equal(spkg({ externalRefs: [ref('purl', 'pkg:npm/a@1'), ref('purl', 'garbage')] }).purl, 'pkg:npm/a@1');
  assert.equal(spkg({ externalRefs: [ref('cpe23Type', 'pkg:npm/a@1')] }).purl, undefined);
  assert.equal(spkg({ externalRefs: [ref('purl', 5)] }).purl, undefined);
  assert.equal(spkg({ externalRefs: [null, 'x'] }).purl, undefined);
});

test('SPDX parse: the license is the concluded one, else the declared one, when it is a valid expression', () => {
  const lic = (c?: unknown, d?: unknown) => spkg({ licenseConcluded: c, licenseDeclared: d }).licenses;
  assert.deepEqual(lic('MIT', 'Apache-2.0'), ['MIT']);
  assert.deepEqual(lic('NOASSERTION', 'Apache-2.0'), ['Apache-2.0']);
  assert.deepEqual(lic('NONE', 'Apache-2.0'), ['Apache-2.0']);
  assert.deepEqual(lic(undefined, 'Apache-2.0'), ['Apache-2.0']);
  assert.deepEqual(lic('NOASSERTION', 'NONE'), []);
  assert.deepEqual(lic('MIT OR', 'ISC'), ['ISC']);
  assert.deepEqual(lic('MIT OR'), []);
  assert.deepEqual(lic('GPL-2.0 WITH Classpath-exception-2.0'), ['GPL-2.0 WITH Classpath-exception-2.0']);
  assert.deepEqual(lic('x'.repeat(501)), []);
  assert.deepEqual(lic(5, ''), []);
});

test('SPDX parse: checksums use the SPDX algorithm names, and the value must be the algorithm\'s length of hex', () => {
  const sums = (checksums: unknown[]) => spkg({ checksums }).hashes;
  assert.deepEqual(sums([{ algorithm: 'SHA1', checksumValue: 'A'.repeat(40) }, { algorithm: 'SHA256', checksumValue: 'b'.repeat(64) }, { algorithm: 'SHA512', checksumValue: 'c'.repeat(128) }, { algorithm: 'MD5', checksumValue: 'd'.repeat(32) }]), [{ alg: 'SHA-1', value: 'a'.repeat(40) }, { alg: 'SHA-256', value: 'b'.repeat(64) }, { alg: 'SHA-512', value: 'c'.repeat(128) }, { alg: 'MD5', value: 'd'.repeat(32) }]);
  assert.deepEqual(sums([{ algorithm: 'SHA256', checksumValue: 'b'.repeat(63) }, { algorithm: 'SHA224', checksumValue: 'b'.repeat(56) }, { algorithm: 'ADLER32', checksumValue: 'b'.repeat(8) }, { algorithm: 'SHA256', checksumValue: 'z'.repeat(64) }, {}, null]), []);
});

test('SPDX parse: relationships give the root and the dependency edges', () => {
  const rels = (relationships: unknown[]) => parseSpdx({ ...spdx(), packages: [{ SPDXID: 'SPDXRef-a', name: 'a' }, { SPDXID: 'SPDXRef-b', name: 'b' }, { SPDXID: 'SPDXRef-c', name: 'c' }], relationships });
  const r = (a: string, t: string, b: string) => ({ spdxElementId: a, relationshipType: t, relatedSpdxElement: b });
  const s = rels([r('SPDXRef-DOCUMENT', 'DESCRIBES', 'SPDXRef-a'), r('SPDXRef-DOCUMENT', 'DESCRIBES', 'SPDXRef-b'), r('SPDXRef-a', 'DEPENDS_ON', 'SPDXRef-b'), r('SPDXRef-a', 'DEPENDS_ON', 'SPDXRef-b'), r('SPDXRef-c', 'DEPENDENCY_OF', 'SPDXRef-a'), r('SPDXRef-a', 'DEPENDS_ON', 'SPDXRef-ghost'), r('SPDXRef-ghost', 'DEPENDS_ON', 'SPDXRef-a'), r('SPDXRef-ghost', 'DEPENDENCY_OF', 'SPDXRef-a'), r('SPDXRef-a', 'DEPENDENCY_OF', 'SPDXRef-ghost'), r('SPDXRef-a', 'CONTAINS', 'SPDXRef-c')]);
  assert.equal(s.root, 'SPDXRef-a');
  assert.deepEqual(s.dependencies, { 'SPDXRef-a': ['SPDXRef-b', 'SPDXRef-c'] });
  assert.equal(rels([r('SPDXRef-a', 'DESCRIBES', 'SPDXRef-b'), r('SPDXRef-DOCUMENT', 'DESCRIBES', 'SPDXRef-ghost')]).root, undefined);
  assert.deepEqual(rels([null, 5, { spdxElementId: 'SPDXRef-a' }, r('', 'DEPENDS_ON', 'SPDXRef-b'), r('SPDXRef-a', '', 'SPDXRef-b')]).dependencies, {});
  assert.deepEqual(rels('x' as never).dependencies, {});
});

type SOut = { spdxVersion: string; dataLicense: string; SPDXID: string; name: string; documentNamespace: string; creationInfo: { created: string; creators: string[] }; packages: Record<string, unknown>[]; relationships: { spdxElementId: string; relationshipType: string; relatedSpdxElement: string }[]; hasExtractedLicensingInfos?: { licenseId: string; extractedText: string; name: string }[] };
const spdxOut = (m: unknown, o: Parameters<typeof writeSpdx>[1] = {}) => writeSpdx(m as never, { now: fixedNow, namespace: () => 'https://example.invalid/ns', ...o }) as unknown as SOut;

test('SPDX write: the document frame and its defaults', () => {
  const out = spdxOut(model());
  assert.equal(out.spdxVersion, 'SPDX-2.3');
  assert.equal(out.dataLicense, 'CC0-1.0');
  assert.equal(out.SPDXID, 'SPDXRef-DOCUMENT');
  assert.equal(out.name, 'sbom');
  assert.equal(out.documentNamespace, 'https://example.invalid/ns');
  assert.deepEqual(out.creationInfo, { created: '2026-05-06T07:08:09Z', creators: ['Tool: sbom-block'] });
  assert.deepEqual(out.relationships, []);
  assert.equal('hasExtractedLicensingInfos' in out, false);
  assert.equal(spdxOut(model({ format: 'spdx', specVersion: '2.2' })).spdxVersion, 'SPDX-2.2');
  assert.equal(spdxOut(model({ format: 'spdx', specVersion: '2.3' })).spdxVersion, 'SPDX-2.3');
  assert.equal(spdxOut(model({ format: 'cyclonedx', specVersion: '1.6' })).spdxVersion, 'SPDX-2.3');
  assert.match(writeSpdx(model()).documentNamespace as string, /^https:\/\/example\.invalid\/spdx\/[0-9a-f-]{36}$/);
  const named = spdxOut(model({ name: 'shop', tool: 'scanner', serial: 'https://example.invalid/own' }));
  assert.deepEqual([named.name, named.documentNamespace, named.creationInfo.creators], ['shop', 'https://example.invalid/own', ['Tool: scanner']]);
  assert.equal(spdxOut(model({ serial: 'urn:uuid:3e671687-395b-41f5-a30f-a58921a69b79' })).documentNamespace, 'https://example.invalid/ns');
});

test('SPDX write: the creation time is UTC to the second whatever the model holds', () => {
  const at = (created: unknown) => spdxOut(model({ created })).creationInfo.created;
  assert.equal(at('2026-01-02T03:04:05Z'), '2026-01-02T03:04:05Z');
  assert.equal(at('2026-01-02T03:04:05.678Z'), '2026-01-02T03:04:05Z');
  assert.equal(at('2026-01-02T03:04:05+01:00'), '2026-01-02T02:04:05Z');
  assert.equal(at('not a date'), '2026-05-06T07:08:09Z');
  assert.equal(at(undefined), '2026-05-06T07:08:09Z');
});

test('SPDX write: element ids are made valid and kept unique, and never take the document id', () => {
  const out = spdxOut(model({ components: [comp('pkg:npm/foo@1'), comp('SPDXRef-ok'), comp('a b'), comp('a-b'), comp('SPDXRef-DOCUMENT'), comp('///'), comp('é'), comp('x'.repeat(200))] }));
  const ids = out.packages.map((p) => p['SPDXID']);
  assert.deepEqual(ids.slice(0, 7), ['SPDXRef-pkg-npm-foo-1', 'SPDXRef-ok', 'SPDXRef-a-b', 'SPDXRef-a-b-2', 'SPDXRef-DOCUMENT-2', 'SPDXRef-x', 'SPDXRef-x-2']);
  assert.equal((ids[7] as string).length, 'SPDXRef-'.length + 100);
  assert.equal(new Set(ids).size, ids.length);
  for (const id of ids) assert.match(id as string, /^SPDXRef-[A-Za-z0-9.-]+$/);
});

test('SPDX write: packages carry what the format requires and what the component has', () => {
  const full = spdxOut(model({ components: [comp('a', { version: '1', supplier: 'Acme', purl: 'pkg:npm/a@1', licenses: ['MIT'], hashes: [{ alg: 'SHA-256', value: 'b'.repeat(64) }, { alg: 'SHA-1', value: 'zz' }] })] })).packages[0];
  assert.deepEqual(full, { SPDXID: 'SPDXRef-a', name: 'a', versionInfo: '1', downloadLocation: 'NOASSERTION', filesAnalyzed: false, licenseConcluded: 'MIT', licenseDeclared: 'MIT', copyrightText: 'NOASSERTION', supplier: 'Organization: Acme', checksums: [{ algorithm: 'SHA256', checksumValue: 'b'.repeat(64) }], externalRefs: [{ referenceCategory: 'PACKAGE-MANAGER', referenceType: 'purl', referenceLocator: 'pkg:npm/a@1' }] });
  assert.deepEqual(spdxOut(model()).packages[0], { SPDXID: 'SPDXRef-a', name: 'a', downloadLocation: 'NOASSERTION', filesAnalyzed: false, licenseConcluded: 'NOASSERTION', licenseDeclared: 'NOASSERTION', copyrightText: 'NOASSERTION' });
  const algs = (alg: string, n: number) => (spdxOut(model({ components: [comp('a', { hashes: [{ alg, value: 'a'.repeat(n) }] })] })).packages[0]!['checksums'] as { algorithm: string }[] | undefined)?.[0]?.algorithm;
  assert.deepEqual([algs('MD5', 32), algs('SHA-1', 40), algs('SHA-384', 96), algs('SHA-512', 128), algs('SHA3-256', 64), algs('BLAKE2b-256', 64), algs('BLAKE3', 64), algs('SHA-224', 56)], ['MD5', 'SHA1', 'SHA384', 'SHA512', 'SHA3-256', 'BLAKE2b-256', 'BLAKE3', undefined]);
});

test('SPDX write: a license that is not an SPDX expression is declared as a LicenseRef with its text', () => {
  const out = spdxOut(model({ components: [comp('a', { licenses: ['Custom Terms v1'] }), comp('b', { licenses: ['MIT', 'Custom Terms v1'] }), comp('c', { licenses: ['Other / Terms'] }), comp('d', { licenses: ['MIT OR Apache-2.0', 'ISC'] }), comp('e', { licenses: ['(((', '!!!'] }), comp('f', { licenses: ['Custom Terms v1'] })] }));
  const lic = out.packages.map((p) => p['licenseConcluded']);
  assert.deepEqual(lic, ['LicenseRef-Custom-Terms-v1', 'MIT AND LicenseRef-Custom-Terms-v1', 'LicenseRef-Other-Terms', '(MIT OR Apache-2.0) AND ISC', 'LicenseRef-x AND LicenseRef-x-2', 'LicenseRef-Custom-Terms-v1']);
  assert.deepEqual(out.packages.map((p) => p['licenseDeclared']), lic);
  assert.deepEqual(out.hasExtractedLicensingInfos, [
    { licenseId: 'LicenseRef-Custom-Terms-v1', extractedText: 'Custom Terms v1', name: 'Custom Terms v1' },
    { licenseId: 'LicenseRef-Other-Terms', extractedText: 'Other / Terms', name: 'Other / Terms' },
    { licenseId: 'LicenseRef-x', extractedText: '(((', name: '(((' },
    { licenseId: 'LicenseRef-x-2', extractedText: '!!!', name: '!!!' },
  ]);
  for (const l of lic) assert.equal(isLicenseExpression(l as string), true, String(l));
});

test('SPDX write: the root is described by the document, and dependencies are sorted and limited to known packages', () => {
  const out = spdxOut(model({ root: 'app', name: 'shop', rootVersion: '1.0', components: [comp('b'), comp('a')], dependencies: { app: ['b', 'a', 'ghost'], b: ['a'], ghost: ['a'] } }));
  assert.deepEqual(out.packages.map((p) => [p['SPDXID'], p['name'], p['versionInfo']]), [['SPDXRef-app', 'shop', '1.0'], ['SPDXRef-b', 'b', undefined], ['SPDXRef-a', 'a', undefined]]);
  assert.deepEqual(out.relationships, [
    { spdxElementId: 'SPDXRef-DOCUMENT', relationshipType: 'DESCRIBES', relatedSpdxElement: 'SPDXRef-app' },
    { spdxElementId: 'SPDXRef-app', relationshipType: 'DEPENDS_ON', relatedSpdxElement: 'SPDXRef-a' },
    { spdxElementId: 'SPDXRef-app', relationshipType: 'DEPENDS_ON', relatedSpdxElement: 'SPDXRef-b' },
    { spdxElementId: 'SPDXRef-b', relationshipType: 'DEPENDS_ON', relatedSpdxElement: 'SPDXRef-a' },
  ]);
  const listed = spdxOut(model({ root: 'a', components: [comp('a')] }));
  assert.equal(listed.packages.length, 1);
  assert.equal(listed.relationships[0]!.relatedSpdxElement, 'SPDXRef-a');
  assert.deepEqual(spdxOut(model({ root: 'ghost' })).relationships, []);
  assert.equal(spdxOut(model({ root: 'ghost' })).packages.length, 1);
  const noVersion = spdxOut(model({ root: 'app', name: 'shop', components: [] }));
  assert.equal('versionInfo' in noVersion.packages[0]!, false);
  assert.equal(spdxOut(model({ root: 'app', components: [] })).packages.length, 0);
});

test('SPDX write: what is written reads back, including free-text licenses as their LicenseRef', () => {
  const s = parseCycloneDx(bom({ metadata: { component: { name: 'app', 'bom-ref': 'app', version: '1' } }, components: [{ name: 'a', 'bom-ref': 'a', version: '1', purl: 'pkg:npm/a@1', licenses: [{ license: { name: 'Custom Terms' } }], hashes: [{ alg: 'SHA-256', content: sha }] }], dependencies: [{ ref: 'app', dependsOn: ['a'] }] }));
  const back = parseSpdx(writeSpdx(s, { now: fixedNow }));
  assert.equal(back.root, 'SPDXRef-app');
  assert.deepEqual(back.components.map((c) => [c.name, c.version, c.purl, c.licenses, c.hashes]), [['app', '1', undefined, [], []], ['a', '1', 'pkg:npm/a@1', ['LicenseRef-Custom-Terms'], [{ alg: 'SHA-256', value: sha }]]]);
  assert.deepEqual(back.dependencies, { 'SPDXRef-app': ['SPDXRef-a'] });
});

// ---------------------------------------------------------------------------------------------------------------
// Advisories

const withComps = (components: Record<string, unknown>[], dependencies: Record<string, string[]> = {}, root?: string) => ({ format: 'cyclonedx', specVersion: '1.5', ...(root ? { root } : {}), components: components.map((c) => ({ type: 'library', licenses: [], hashes: [], ...c })), dependencies }) as never;
const npm = (name: string, version?: string, extra: Record<string, unknown> = {}) => ({ ref: name, name, ...(version ? { version } : {}), purl: `pkg:npm/${name}${version ? `@${version}` : ''}`, ...extra });
const v = (id: string, name: string, extra: Partial<Vuln> = {}): Vuln => ({ id, severity: 'low', package: { type: 'npm', name }, ranges: [{ introduced: '0' }], ...extra });

test('version ranges: introduced is inclusive, fixed is exclusive, lastAffected is inclusive, and 0 means from the start', () => {
  const r = (version: string, range: { introduced?: string; fixed?: string; lastAffected?: string }) => inRanges(version, { ranges: [range] });
  assert.equal(r('1.0.0', { introduced: '1.0.0' }), true);
  assert.equal(r('0.9.9', { introduced: '1.0.0' }), false);
  assert.equal(r('0.0.1', { introduced: '0' }), true);
  assert.equal(r('0.0.1', { introduced: '0', fixed: '0.0.1' }), false);
  assert.equal(r('1.5.0', { introduced: '1.0.0', fixed: '2.0.0' }), true);
  assert.equal(r('2.0.0', { introduced: '1.0.0', fixed: '2.0.0' }), false);
  assert.equal(r('1.9.9', { fixed: '2.0.0' }), true);
  assert.equal(r('1.0.5', { introduced: '1.0.0', lastAffected: '1.0.5' }), true);
  assert.equal(r('1.0.6', { introduced: '1.0.0', lastAffected: '1.0.5' }), false);
  assert.equal(r('0.5.0', { introduced: '1.0.0', lastAffected: '1.0.5' }), false);
  assert.equal(r('9.9.9', { introduced: '1.0.0' }), true);
  assert.equal(r('9.9.9', {}), true);
  // fixed wins when both an end and a last affected are given
  assert.equal(r('1.0.5', { fixed: '1.0.5', lastAffected: '2.0.0' }), false);
  assert.equal(r('1.0.4', { fixed: '1.0.5', lastAffected: '1.0.0' }), true);
  assert.equal(r('1.0.0-rc.1', { fixed: '1.0.0' }), true);
  assert.equal(r('1.0.0', { fixed: '1.0.0-rc.1' }), false);
});

test('version ranges: any one of several ranges, or a listed version, is enough; no ranges and no versions match nothing', () => {
  const two = { ranges: [{ introduced: '1.0.0', fixed: '1.2.0' }, { introduced: '2.0.0', fixed: '2.1.0' }] };
  assert.deepEqual(['0.5.0', '1.1.0', '1.5.0', '2.0.5', '2.1.0'].map((x) => inRanges(x, two)), [false, true, false, true, false]);
  assert.equal(inRanges('3.0.0', { versions: ['3.0.0'], ranges: [{ fixed: '1.0.0' }] }), true);
  assert.equal(inRanges('3.0.1', { versions: ['3.0.0'] }), false);
  assert.equal(inRanges('1.0.0', {}), false);
  assert.equal(inRanges('1.0.0', { ranges: [] }), false);
  assert.equal(inRanges('1.0.0', { versions: [] }), false);
});

test('upkeep advisories become vulnerabilities, with scopes split off and the type chosen by the caller', () => {
  assert.deepEqual(fromUpkeep({ package: 'lodash', id: 'A', severity: 'high', fixedIn: '2.0.0' }), { id: 'A', severity: 'high', package: { type: 'npm', name: 'lodash' }, ranges: [{ fixed: '2.0.0' }] });
  assert.deepEqual(fromUpkeep({ package: '@s/p', id: 'A', severity: 'low', fixedIn: '2.0.0', introducedIn: '1.0.0' }), { id: 'A', severity: 'low', package: { type: 'npm', namespace: '@s', name: 'p' }, ranges: [{ introduced: '1.0.0', fixed: '2.0.0' }] });
  assert.deepEqual(fromUpkeep({ package: 'django', id: 'A', severity: 'low', fixedIn: '2' }, 'pypi').package, { type: 'pypi', name: 'django' });
  assert.deepEqual(fromUpkeep({ package: '@s/p/q', id: 'A', severity: 'low', fixedIn: '2' }).package, { type: 'npm', name: '@s/p/q' });
  assert.deepEqual(fromUpkeep({ package: '@s', id: 'A', severity: 'low', fixedIn: '2' }).package, { type: 'npm', name: '@s' });
});

test('matching: only components with a purl and a version are checked, against the package the purl names', () => {
  const s = withComps([npm('a', '1.0.0'), npm('b'), { ref: 'c', name: 'c', version: '1.0.0' }, npm('@s/d', '1.0.0', { ref: 'd', purl: 'pkg:npm/%40s/d@1.0.0' })]);
  const f = matchAdvisories(s, [v('A', 'a'), v('B', 'b'), v('C', 'c'), v('D', 'd', { package: { type: 'npm', namespace: '@s', name: 'd' } }), v('E', 'd'), v('F', 'a', { package: { type: 'pypi', name: 'a' } })]);
  assert.deepEqual(f.map((x) => [x.vuln, x.component, x.purl, x.version]), [['A', 'a', 'pkg:npm/a@1.0.0', '1.0.0'], ['D', 'd', 'pkg:npm/%40s/d@1.0.0', '1.0.0']]);
});

test('matching: advisory package names are compared the way purls are, so case and a pypi underscore do not hide a finding', () => {
  const s = withComps([npm('lodash', '1.0.0'), { ref: 'dj', name: 'dj', version: '1', purl: 'pkg:pypi/Django_Rest@1' }]);
  const f = matchAdvisories(s, [v('A', 'LODASH'), { ...v('B', 'Django_Rest'), package: { type: 'pypi', name: 'Django_Rest' } }, { ...v('C', 'x'), package: { type: 'npm', namespace: '@S', name: 'lodash' } }]);
  assert.deepEqual(f.map((x) => x.vuln), ['A', 'B']);
});

test('matching: findings carry the advisory facts, a fix that is above the version, and are ordered by severity, id and component', () => {
  const s = withComps([npm('a', '1.5.0'), npm('b', '1.5.0')]);
  const f = matchAdvisories(s, [
    { id: 'Z', severity: 'critical', package: { type: 'npm', name: 'a' }, ranges: [{ introduced: '1.0.0', fixed: '1.4.0' }, { introduced: '1.0.0', fixed: '3.0.0' }, { introduced: '1.0.0', fixed: '2.0.0' }], aliases: ['CVE-1'], summary: 'bad' },
    { id: 'Y', severity: 'critical', package: { type: 'npm', name: 'a' }, ranges: [{ introduced: '1.0.0' }] },
    { id: 'Y', severity: 'critical', package: { type: 'npm', name: 'b' }, ranges: [{ introduced: '1.0.0' }] },
    { id: 'M', severity: 'moderate', package: { type: 'npm', name: 'a' }, ranges: [{ introduced: '1.0.0' }] },
    { id: 'L', severity: 'low', package: { type: 'npm', name: 'a' }, ranges: [{ introduced: '1.0.0' }] },
    { id: 'H', severity: 'high', package: { type: 'npm', name: 'a' }, ranges: [{ introduced: '1.0.0' }] },
  ]);
  assert.deepEqual(f.map((x) => `${x.severity}:${x.vuln}:${x.component}`), ['critical:Y:a', 'critical:Y:b', 'critical:Z:a', 'high:H:a', 'moderate:M:a', 'low:L:a']);
  const z = f.find((x) => x.vuln === 'Z')!;
  assert.equal(z.fixedIn, '2.0.0');
  assert.deepEqual(z.aliases, ['CVE-1']);
  assert.equal(z.summary, 'bad');
  const y = f.find((x) => x.vuln === 'Y')!;
  assert.deepEqual([y.aliases, 'fixedIn' in y, 'summary' in y], [[], false, false]);
});

test('matching: a listed version has no fix to name, and an advisory that lists two ranges names the nearer fix', () => {
  const s = withComps([npm('a', '1.5.0')]);
  const [f] = matchAdvisories(s, [{ id: 'A', severity: 'low', package: { type: 'npm', name: 'a' }, versions: ['1.5.0'] }]);
  assert.equal('fixedIn' in f!, false);
  const [g] = matchAdvisories(s, [{ id: 'A', severity: 'low', package: { type: 'npm', name: 'a' }, ranges: [{ introduced: '1.0.0', fixed: '9.0.0' }, { introduced: '1.0.0', fixed: '1.6.0' }, { introduced: '1.0.0', lastAffected: '2.0.0' }] }]);
  assert.equal(g!.fixedIn, '1.6.0');
  assert.equal(matchAdvisories(s, [v('A', 'a'), v('A', 'a')]).length, 2);
});

test('matching: direct means a dependency of the root, transitive means further, unknown means the graph does not reach it', () => {
  const s = withComps([npm('a', '1.0.0'), npm('b', '1.0.0'), npm('c', '1.0.0'), npm('d', '1.0.0'), npm('e', '1.0.0')], { app: ['a', 'b'], a: ['c'], b: ['c', 'd'], c: ['d'] }, 'app');
  const by = Object.fromEntries(matchAdvisories(s, ['a', 'b', 'c', 'd', 'e'].map((n) => v(`V-${n}`, n))).map((x) => [x.component, x]));
  assert.deepEqual([by['a']!.via, by['a']!.path], ['direct', ['app', 'a']]);
  assert.deepEqual([by['c']!.via, by['c']!.path], ['transitive', ['app', 'a', 'c']]);
  assert.deepEqual([by['d']!.via, by['d']!.path], ['transitive', ['app', 'b', 'd']]);
  assert.deepEqual([by['e']!.via, by['e']!.path], ['unknown', []]);
  const noRoot = matchAdvisories(withComps([npm('a', '1.0.0')], { app: ['a'] }), [v('A', 'a')]);
  assert.deepEqual([noRoot[0]!.via, noRoot[0]!.path], ['unknown', []]);
});

test('matching: a graph with cycles and self-references still gives shortest paths and ends', () => {
  const s = withComps([npm('a', '1.0.0'), npm('b', '1.0.0'), npm('c', '1.0.0')], { app: ['a', 'app'], a: ['a', 'b', 'app'], b: ['a', 'c'], c: ['b', 'c'] }, 'app');
  const f = matchAdvisories(s, [v('A', 'a'), v('B', 'b'), v('C', 'c')]);
  assert.deepEqual(f.map((x) => [x.component, x.via, x.path]), [['a', 'direct', ['app', 'a']], ['b', 'transitive', ['app', 'a', 'b']], ['c', 'transitive', ['app', 'a', 'b', 'c']]]);
  const rootItself = matchAdvisories(withComps([npm('r', '1.0.0')], { r: ['r'] }, 'r'), [v('R', 'r')]);
  assert.deepEqual(rootItself.map((x) => [x.via, x.path]), [['direct', ['r']]]);
});

test('matching and failing: severity thresholds include the level named and everything above it', () => {
  const s = withComps([npm('a', '1.0.0')]);
  const f = matchAdvisories(s, (['low', 'moderate', 'high', 'critical'] as const).map((sev) => v(sev, 'a', { severity: sev })));
  assert.deepEqual(f.map((x) => x.vuln), ['critical', 'high', 'moderate', 'low']);
  assert.deepEqual(failing(f, 'low').map((x) => x.vuln), ['critical', 'high', 'moderate', 'low']);
  assert.deepEqual(failing(f, 'moderate').map((x) => x.vuln), ['critical', 'high', 'moderate']);
  assert.deepEqual(failing(f, 'high').map((x) => x.vuln), ['critical', 'high']);
  assert.deepEqual(failing(f, 'critical').map((x) => x.vuln), ['critical']);
  assert.deepEqual(failing([], 'low'), []);
});

// ---------------------------------------------------------------------------------------------------------------
// VEX

const finding = (extra: Record<string, unknown> = {}) => ({ vuln: 'GHSA-1', aliases: ['CVE-1'], severity: 'high', component: 'lodash', purl: 'pkg:npm/lodash@4.17.20', version: '4.17.20', via: 'direct', path: ['app', 'lodash'], ...extra }) as never;
const statement = (extra: Record<string, unknown> = {}) => ({ vuln: 'CVE-1', product: 'lodash', status: 'not_affected', ...extra }) as never;
const suppressedBy = (st: unknown, f = finding()) => applyVex([f], [st as never]).suppressed.length === 1;

test('VEX apply: a statement applies by the vulnerability id or an alias, to the component ref, the purl, or the purl without a version', () => {
  assert.equal(suppressedBy(statement({ vuln: 'GHSA-1' })), true);
  assert.equal(suppressedBy(statement({ vuln: 'CVE-1' })), true);
  assert.equal(suppressedBy(statement({ vuln: 'CVE-2' })), false);
  assert.equal(suppressedBy(statement({ product: 'lodash' })), true);
  assert.equal(suppressedBy(statement({ product: 'other' })), false);
  assert.equal(suppressedBy(statement({ product: 'pkg:npm/lodash@4.17.20' })), true);
  assert.equal(suppressedBy(statement({ product: 'pkg:npm/lodash' })), true);
  assert.equal(suppressedBy(statement({ product: 'pkg:npm/Lodash@4.17.20' })), true);
  assert.equal(suppressedBy(statement({ product: 'pkg:npm/lodash@4.17.21' })), false);
  assert.equal(suppressedBy(statement({ product: 'pkg:npm/other@4.17.20' })), false);
  assert.equal(suppressedBy(statement({ product: 'pkg:pypi/lodash@4.17.20' })), false);
  assert.equal(suppressedBy(statement({ product: 'pkg:npm/%40s/lodash' })), false);
  assert.equal(suppressedBy(statement({ product: 'pkg:garbage' })), false);
  assert.equal(suppressedBy(statement({ product: 'pkg:' })), false);
  assert.equal(suppressedBy(statement({ product: 'npm/lodash' })), false);
});

test('VEX apply: only not_affected and fixed take a finding out, each keeping the statement and its reason', () => {
  for (const [status, out] of [['not_affected', true], ['fixed', true], ['affected', false], ['under_investigation', false]] as const) {
    const r = applyVex([finding()], [statement({ status, justification: 'code_not_present', detail: 'why' })]);
    assert.equal(r.suppressed.length, out ? 1 : 0, status);
    assert.equal(r.active.length, out ? 0 : 1, status);
    if (out) assert.deepEqual(r.suppressed[0]!.statement, { vuln: 'CVE-1', product: 'lodash', status, justification: 'code_not_present', detail: 'why' });
  }
  assert.deepEqual(applyVex([], [statement()]), { active: [], suppressed: [] });
  assert.deepEqual(applyVex([finding()], []).active.length, 1);
});

test('VEX apply: the last statement that applies decides, and statements for other findings do not interfere', () => {
  const other = finding({ vuln: 'GHSA-2', aliases: [], component: 'express', purl: 'pkg:npm/express@4.18.0' });
  const r = applyVex([finding(), other], [statement({ status: 'not_affected' }), statement({ vuln: 'GHSA-2', product: 'express', status: 'affected' }), statement({ status: 'affected' }), statement({ vuln: 'GHSA-2', product: 'express', status: 'fixed' }), statement({ vuln: 'CVE-9', product: 'express', status: 'affected' })]);
  assert.deepEqual(r.active.map((x) => x.vuln), ['GHSA-1']);
  assert.deepEqual(r.suppressed.map((x) => x.finding.vuln), ['GHSA-2']);
  const given = [statement({ status: 'affected' }), statement({ status: 'not_affected' })];
  assert.equal(applyVex([finding()], given).suppressed.length, 1);
  assert.deepEqual(given.map((g: { status: string }) => g.status), ['affected', 'not_affected']);
});

test('VEX parse: each CycloneDX analysis state maps to a status, and entries missing a part are skipped', () => {
  const doc = (state: unknown, extra: Record<string, unknown> = {}) => ({ vulnerabilities: [{ id: 'X', analysis: { state, ...extra }, affects: [{ ref: 'a' }] }] });
  const status = (state: unknown) => parseVex(doc(state))[0]?.status;
  assert.deepEqual(['not_affected', 'false_positive', 'resolved', 'resolved_with_pedigree', 'exploitable', 'in_triage'].map(status), ['not_affected', 'not_affected', 'fixed', 'fixed', 'affected', 'under_investigation']);
  for (const bad of ['constructor', 'toString', '__proto__', 'hasOwnProperty', 'weird', '', 5, undefined]) assert.deepEqual(parseVex(doc(bad)), [], String(bad));
  assert.deepEqual(parseVex({ vulnerabilities: [{ analysis: { state: 'resolved' }, affects: [{ ref: 'a' }] }, { id: 'X', affects: [{ ref: 'a' }] }, { id: 'X', analysis: { state: 'resolved' } }, { id: 'X', analysis: { state: 'resolved' }, affects: [{ ref: '' }, {}, null, { ref: 'r'.repeat(2049) }] }, null, 5, { id: 'i'.repeat(201), analysis: { state: 'resolved' }, affects: [{ ref: 'a' }] }] }), []);
  assert.deepEqual(parseVex({ vulnerabilities: [{ id: 'X', analysis: { state: 'resolved' }, affects: [{ ref: 'a' }, { ref: 'b' }] }] }), [{ vuln: 'X', product: 'a', status: 'fixed' }, { vuln: 'X', product: 'b', status: 'fixed' }]);
  assert.deepEqual(parseVex({}), []);
  assert.deepEqual(parseVex({ vulnerabilities: 'x' }), []);
  assert.deepEqual(parseVex('{"vulnerabilities":[]}'), []);
  assert.throws(() => parseVex('nope'), SbomError);
});

test('VEX parse: a justification is kept when the spec names it, and a detail when it is short enough', () => {
  const doc = (analysis: Record<string, unknown>) => parseVex({ vulnerabilities: [{ id: 'X', analysis: { state: 'not_affected', ...analysis }, affects: [{ ref: 'a' }] }] })[0]!;
  for (const j of ['code_not_present', 'code_not_reachable', 'requires_configuration', 'requires_dependency', 'requires_environment', 'protected_by_compiler', 'protected_at_runtime', 'protected_at_perimeter', 'protected_by_mitigating_control']) assert.equal(doc({ justification: j }).justification, j);
  assert.equal('justification' in doc({ justification: 'because I said so' }), false);
  assert.equal('justification' in doc({ justification: 5 }), false);
  assert.equal(doc({ detail: 'd'.repeat(2000) }).detail?.length, 2000);
  assert.equal('detail' in doc({ detail: 'd'.repeat(2001) }), false);
  assert.equal('detail' in doc({ detail: '' }), false);
});

test('VEX write: statements that say the same thing about different products share one entry, in the CycloneDX 1.5 form', () => {
  const st = [
    { vuln: 'CVE-1', product: 'a', status: 'not_affected' as const, justification: 'code_not_present' },
    { vuln: 'CVE-1', product: 'b', status: 'not_affected' as const, justification: 'code_not_present' },
    { vuln: 'CVE-1', product: 'c', status: 'not_affected' as const, justification: 'code_not_reachable' },
    { vuln: 'CVE-1', product: 'd', status: 'fixed' as const },
    { vuln: 'CVE-1', product: 'e', status: 'not_affected' as const, justification: 'code_not_present', detail: 'x' },
    { vuln: 'CVE-2', product: 'a', status: 'affected' as const },
    { vuln: 'CVE-3', product: 'a', status: 'under_investigation' as const, detail: 'looking' },
  ];
  const doc = writeVex(st);
  assert.equal(doc['bomFormat'], 'CycloneDX');
  assert.equal(doc['specVersion'], '1.5');
  assert.equal(doc['version'], 1);
  assert.deepEqual(doc['vulnerabilities'], [
    { id: 'CVE-1', analysis: { state: 'not_affected', justification: 'code_not_present' }, affects: [{ ref: 'a' }, { ref: 'b' }] },
    { id: 'CVE-1', analysis: { state: 'not_affected', justification: 'code_not_reachable' }, affects: [{ ref: 'c' }] },
    { id: 'CVE-1', analysis: { state: 'resolved' }, affects: [{ ref: 'd' }] },
    { id: 'CVE-1', analysis: { state: 'not_affected', justification: 'code_not_present', detail: 'x' }, affects: [{ ref: 'e' }] },
    { id: 'CVE-2', analysis: { state: 'exploitable' }, affects: [{ ref: 'a' }] },
    { id: 'CVE-3', analysis: { state: 'in_triage', detail: 'looking' }, affects: [{ ref: 'a' }] },
  ]);
  assert.deepEqual(parseVex(doc), st);
  assert.deepEqual(writeVex([])['vulnerabilities'], []);
});

test('VEX write: a status or a justification the format does not have is refused', () => {
  assert.throws(() => writeVex([{ vuln: 'X', product: 'a', status: 'bogus' as never }]), /not a VEX status/);
  assert.throws(() => writeVex([{ vuln: 'X', product: 'a', status: 'constructor' as never }]), /not a VEX status/);
  assert.throws(() => writeVex([{ vuln: 'X', product: 'a', status: 'not_affected', justification: 'free text' }]), /not a CycloneDX justification/);
});

// ---------------------------------------------------------------------------------------------------------------
// Diff

test('diff: packages are matched by purl identity (not version) and by name when there is no purl', () => {
  const a = withComps([npm('keep', '1.0.0'), npm('gone', '1.0.0'), npm('up', '1.0.0'), { ref: 'n1', name: 'plain', version: '1' }, { ref: 'n2', name: 'plain-gone', version: '1' }, npm('same-name', '1.0.0')]);
  const b = withComps([npm('keep', '1.0.0'), npm('up', '2.0.0'), npm('new', '1.0.0'), { ref: 'n1', name: 'plain', version: '2' }, { ref: 'n3', name: 'plain-new', version: '1' }, { ref: 'x', name: 'same-name', version: '1', purl: 'pkg:pypi/same-name@1' }]);
  const d = diffSboms(a, b);
  assert.deepEqual(d.added.map((c) => c.name).sort(), ['new', 'plain-new', 'same-name']);
  assert.deepEqual(d.removed.map((c) => c.name).sort(), ['gone', 'plain-gone', 'same-name']);
  assert.deepEqual(d.changed, [{ name: 'up', from: '1.0.0', to: '2.0.0' }, { name: 'plain', from: '1', to: '2' }]);
  assert.deepEqual(diffSboms(a, a), { added: [], removed: [], changed: [] });
  assert.deepEqual(diffSboms(withComps([]), withComps([])), { added: [], removed: [], changed: [] });
});

test('diff: the same package at several versions is compared as a set of versions', () => {
  const at = (...versions: string[]) => withComps(versions.map((x, i) => npm('lodash', x, { ref: `l${i}` })));
  assert.deepEqual(diffSboms(at('1.0.0', '2.0.0'), at('2.0.0', '1.0.0')), { added: [], removed: [], changed: [] });
  assert.deepEqual(diffSboms(at('1.0.0', '2.0.0'), at('2.0.0', '3.0.0')).changed, [{ name: 'lodash', from: '1.0.0', to: '3.0.0' }]);
  assert.deepEqual(diffSboms(at('1.0.0'), at('1.0.0', '2.0.0')).changed, [{ name: 'lodash', from: undefined, to: '2.0.0' }]);
  assert.deepEqual(diffSboms(at('1.0.0', '2.0.0'), at('2.0.0')).changed, [{ name: 'lodash', from: '1.0.0', to: undefined }]);
  assert.deepEqual(diffSboms(at('1.0.0', '2.0.0'), at('3.0.0', '4.0.0')).changed, [{ name: 'lodash', from: '1.0.0', to: '3.0.0' }, { name: 'lodash', from: '2.0.0', to: '4.0.0' }]);
  const unversioned = withComps([npm('lodash', undefined, { ref: 'u' })]);
  assert.deepEqual(diffSboms(unversioned, at('1.0.0')).changed, [{ name: 'lodash', from: undefined, to: '1.0.0' }]);
});
