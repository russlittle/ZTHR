import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { prepare } from '../src/pipeline.ts';
import { engineer } from '../src/station.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');

test('#67 spec outputs: hashed spec zip, formal illustrated spec document, and statement chains', async () => {
  const mod = await import('../src/station.ts') as Record<string, unknown>;
  const p = prepare({ files: [{ path: 'intent.md', text: readFileSync(join(ROOT, 'test/fixtures/rough.md'), 'utf8') }] });
  const eng = engineer(p, { revision: 1 }) as unknown as {
    files: Record<string, string>;
    spec?: { md: string; chainsJson: string };
    specZip?: { bytes: Uint8Array; sha256: string };
  };

  // 1. Hashed spec zip
  assert.ok(eng.specZip, 'engineer() must return specZip');
  assert.ok(eng.specZip.bytes instanceof Uint8Array && eng.specZip.bytes.length > 0, 'specZip.bytes must be non-empty');
  assert.match(eng.specZip.sha256, /^[0-9a-f]{64}$/, 'specZip.sha256 must be a 64-hex SHA-256');

  // 2. Formal spec document, generated and fully illustrated, usable without the factory
  const specMd = eng.spec?.md;
  assert.ok(specMd && specMd.length > 200, 'spec.md must be generated');
  assert.match(specMd, /```mermaid/, 'spec.md must be illustrated with Mermaid diagrams');
  assert.match(specMd, /Statement Traceability Chains/, 'spec.md must include Statement Traceability Chains');

  // 3. For every statement, a visible chain: outcome -> test definition -> criterion -> evidence
  const chainsRaw = eng.spec?.chainsJson;
  assert.ok(chainsRaw, 'spec.chainsJson must be generated');
  const chains = JSON.parse(chainsRaw) as { chains: { balloon: number; statement: string; outcome: string; testDefinition: string; criterion: string; evidence: string }[] };
  assert.equal(chains.chains.length, p.statements.length, 'every statement must have a chain');
  for (const ch of chains.chains) {
    assert.ok(ch.outcome.length > 0, `balloon ${ch.balloon} missing outcome`);
    assert.ok(ch.testDefinition.length > 0, `balloon ${ch.balloon} missing testDefinition`);
    assert.ok(ch.criterion.length > 0, `balloon ${ch.balloon} missing criterion`);
    assert.ok(ch.evidence.length > 0, `balloon ${ch.balloon} missing evidence`);
    assert.ok(specMd.includes(`#${ch.balloon}`), `SPEC.md must show chain for balloon #${ch.balloon}`);
  }
  assert.ok(mod);
});
