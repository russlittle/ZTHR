import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import Ajv2020 from 'ajv/dist/2020.js';
import { scanTopology } from '../tools/topology-scan.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const INTENT = join(HERE, '..');
const ROOT = join(INTENT, '..');

test('docs/registry/ecosystem.json stays single-source synced with registry/ecosystem.json (B4)', () => {
  const src = readFileSync(join(ROOT, 'registry', 'ecosystem.json'), 'utf8');
  const pub = readFileSync(join(ROOT, 'docs', 'registry', 'ecosystem.json'), 'utf8');
  assert.equal(pub, src, 'docs/registry/ecosystem.json must match registry/ecosystem.json');
  const eco = JSON.parse(src) as { patterns: unknown[]; volumes: unknown[]; closed_loops: unknown[]; seams: unknown[] };
  assert.equal(eco.patterns.length, 114);
  assert.equal(eco.volumes.length, 4);
  assert.equal(eco.closed_loops.length, 8);
  assert.equal(eco.seams.length, 4);
});

test('greenfield docs/index.html enforces CSP external JS, Advocate proof, and legacy v1 archive', () => {
  const html = readFileSync(join(ROOT, 'docs', 'index.html'), 'utf8');
  assert.match(html, /src="\/assets\/zthr-v2\.js"/);
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/, 'greenfield index.html must not contain inline scripts');
  assert.match(html, /href="\/reference\.html"/);
  assert.match(html, /href="\/advocate\.html"/);
  assert.match(html, /href="\/legacy\/home-v1"/);
  assert.ok(existsSync(join(ROOT, 'docs', 'assets', 'zthr-v2.js')));
  assert.ok(existsSync(join(ROOT, 'docs', 'legacy', 'home-v1', 'index.html')));
});

test('economics-estimator + brownfield-advisor consumer contract (B3)', () => {
  const manifest = JSON.parse(readFileSync(join(ROOT, 'blocks', 'economics-estimator', 'block.manifest.json'), 'utf8')) as {
    block_id: string;
    network_access: string;
  };
  assert.equal(manifest.block_id, 'economics-estimator');
  assert.match(manifest.network_access, /^DENIED/);

  const schema = JSON.parse(readFileSync(join(ROOT, 'tools', 'brownfield-advisor', 'topology_schema.json'), 'utf8')) as {
    required: string[];
  };
  const sample = JSON.parse(readFileSync(join(ROOT, 'tools', 'brownfield-advisor', 'sample_topology.json'), 'utf8')) as Record<
    string,
    unknown
  >;
  for (const key of schema.required) {
    assert.ok(key in sample, `sample_topology.json missing required key ${key}`);
  }

  const py = process.platform === 'win32' ? 'python' : 'python3';
  const out = execFileSync(py, [join(ROOT, 'tools', 'brownfield-advisor', 'adapter.py'), join(ROOT, 'tools', 'brownfield-advisor', 'sample_topology.json')], {
    encoding: 'utf8',
  });
  assert.match(out, /ZTHR Brownfield Rebuild & Factory Economics Report/);
  assert.match(out, /C16/);
});

test('AST topology-scan.ts emits schema-valid JSON and pipes cleanly into adapter.py', () => {
  const schema = JSON.parse(readFileSync(join(ROOT, 'tools', 'brownfield-advisor', 'topology_schema.json'), 'utf8'));
  const AjvCtor = (Ajv2020 as unknown as { default: new () => { compile: (s: unknown) => ((d: unknown) => boolean) & { errors?: unknown } } }).default ?? Ajv2020;
  const ajv = new AjvCtor();
  const validate = ajv.compile(schema);
  const topo = scanTopology(join(INTENT, 'src'), 'zthr-intent');
  assert.ok(validate(topo), `topology-scan output failed schema: ${JSON.stringify(validate.errors)}`);
  assert.ok(topo.prod_loc > 1000);

  const dir = mkdtempSync(join(tmpdir(), 'zthr-topo-'));
  try {
    const tmpJson = join(dir, 'topo.json');
    writeFileSync(tmpJson, JSON.stringify(topo), 'utf8');
    const py = process.platform === 'win32' ? 'python' : 'python3';
    const report = execFileSync(py, [join(ROOT, 'tools', 'brownfield-advisor', 'adapter.py'), tmpJson], { encoding: 'utf8' });
    assert.match(report, /zthr-intent/);
    assert.match(report, /Total One-Time Factory Compute/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
