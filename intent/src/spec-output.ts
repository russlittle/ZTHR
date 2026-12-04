import { createHash } from 'node:crypto';
import type { Prepared } from './pipeline.ts';
import type { Criterion, Part } from './acceptance.ts';
import { zip } from './zip.ts';

export interface StatementChain {
  readonly balloon: number;
  readonly slot: string;
  readonly statement: string;
  readonly outcome: string;
  readonly testDefinition: string;
  readonly criterion: string;
  readonly evidence: string;
}

export interface SpecOutputs {
  readonly specMd: string;
  readonly chainsJson: string;
  readonly specZip: { readonly bytes: Uint8Array; readonly sha256: string };
}

export interface SpecInput {
  readonly title: string;
  readonly revision: number;
  readonly status: 'released' | 'draft';
  readonly datumSha: string;
  readonly specHash: string;
  readonly setupHash: string;
  readonly prepared: Prepared;
  readonly outcomeMap: readonly {
    readonly balloon: number;
    readonly outcome: string;
    readonly criteria: readonly string[];
  }[];
  readonly criteria: readonly Criterion[];
  readonly byBalloon: ReadonlyMap<number, readonly string[]>;
  readonly parts: readonly Part[];
  readonly files: Readonly<Record<string, string>>;
}

const escMd = (s: string) => s.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim();

export function buildSpecOutputs(input: SpecInput): SpecOutputs {
  const { title, revision, status, datumSha, specHash, setupHash, prepared, outcomeMap, criteria, byBalloon, parts, files } = input;
  const critById = new Map(criteria.map((c) => [c.id, c]));
  const firstOutcome = outcomeMap[0]?.outcome ?? 'Product specification';
  const defaultCrit = criteria[0]?.id ?? 'measurement/criteria.json';

  const chains: StatementChain[] = prepared.statements.map((s) => {
    const linkedOutcome =
      outcomeMap.find((o) => o.balloon === s.balloon)?.outcome ??
      (s.slot === 'outcome' ? s.text : firstOutcome);

    const directCrits = byBalloon.get(s.balloon) ?? [];
    const matchingParts = parts.filter((p) => p.criteria.some((c) => directCrits.includes(c)));
    const critIds = directCrits.length
      ? directCrits
      : matchingParts.flatMap((p) => p.criteria).filter((id, i, a) => a.indexOf(id) === i);
    const critList = critIds.length ? critIds : [defaultCrit];

    const testDefs = [
      ...matchingParts.map((p) => `measurement/acceptance/parts/${p.id}.test.ts`),
      ...(critList.some((id) => id.startsWith('J:') || id.startsWith('M:') || id.startsWith('S:'))
        ? ['measurement/acceptance/product.test.ts']
        : []),
    ];
    const testDefinition = [...new Set(testDefs)].join(', ') || 'measurement/acceptance/product.test.ts';

    const ev = new Set<string>();
    const kb = `knowledge/balloons/${s.balloon}.md`;
    if (kb in files) ev.add(kb);
    for (const id of critList) {
      const c = critById.get(id);
      if (c && 'evidence' in c && Array.isArray(c.evidence)) {
        for (const e of c.evidence) ev.add(String(e));
      }
    }
    ev.add('measurement/criteria.json');

    return {
      balloon: s.balloon,
      slot: s.slot,
      statement: s.text,
      outcome: linkedOutcome,
      testDefinition,
      criterion: critList.join(', '),
      evidence: [...ev].join(', '),
    };
  });

  const chainsJson = `${JSON.stringify({ schema: 'zthr-spec-chains/1', datum: datumSha, chains }, null, 2)}\n`;

  const outcomeRows = outcomeMap
    .map((o) => `| #${o.balloon} | ${escMd(o.outcome)} | ${escMd(o.criteria.join(', ') || '—')} |`)
    .join('\n');

  const partRows = parts
    .map((p) => `| ${p.find} | ${escMd(p.part)} | ${escMd(p.source)} | ${escMd(p.criteria.join(', '))} |`)
    .join('\n');

  const chainRows = chains
    .map(
      (c) =>
        `| #${c.balloon} | ${escMd(c.statement)} | ${escMd(c.outcome)} | ${escMd(c.testDefinition)} | ${escMd(c.criterion)} | ${escMd(c.evidence)} |`,
    )
    .join('\n');

  const specMd = [
    `# ${title} — Formal Specification (Revision ${revision})`,
    '',
    '> Generated from the locked datum. Usable standalone without the factory.',
    '',
    '## Seal & Provenance',
    '',
    '| Field | Value |',
    '| --- | --- |',
    `| Status | \`${status}\` |`,
    `| Revision | ${revision} |`,
    `| Datum SHA-256 | \`${datumSha}\` |`,
    `| Spec Package | \`${specHash}\` |`,
    `| Setup Hash | \`${setupHash}\` |`,
    `| Statements | ${prepared.statements.length} |`,
    `| Criteria | ${criteria.length} |`,
    '',
    '## Architecture & Traceability Overview',
    '',
    '```mermaid',
    'flowchart LR',
    '  D["Locked Datum"] --> S["Statements"]',
    '  S --> O["Outcomes"]',
    '  O --> T["Test Definitions"]',
    '  T --> C["Locked Criteria"]',
    '  C --> E["Evidence"]',
    '```',
    '',
    '```mermaid',
    'erDiagram',
    '  STATEMENT ||--o{ OUTCOME : "serves"',
    '  OUTCOME ||--o{ TEST_DEF : "verified by"',
    '  TEST_DEF ||--|| CRITERION : "judged by"',
    '  CRITERION ||--o{ EVIDENCE : "proven with"',
    '```',
    '',
    '## Outcomes',
    '',
    '| Balloon | Outcome | Criteria |',
    '| --- | --- | --- |',
    outcomeRows || '| — | No outcomes declared | — |',
    '',
    '## Parts & Build Manifest',
    '',
    '| Find | Part | Source | Acceptance |',
    '| --- | --- | --- | --- |',
    partRows || '| — | No parts | — | — |',
    '',
    '## Statement Traceability Chains',
    '',
    '| Balloon | Statement | Outcome | Test definition | Criterion | Evidence |',
    '| --- | --- | --- | --- | --- | --- |',
    chainRows || '| — | No statements | — | — | — | — |',
    '',
  ].join('\n');

  const zipInputs: Record<string, string> = {
    'SPEC.md': specMd,
    'docs/spec/chains.json': chainsJson,
  };
  for (const [k, v] of Object.entries(files)) {
    if (k === 'datum.json' || k === 'schematic.md' || k.startsWith('measurement/')) {
      zipInputs[k] = v;
    }
  }
  const bytes = zip(zipInputs, 'spec');
  const zipHash = createHash('sha256').update(bytes).digest('hex');

  return {
    specMd,
    chainsJson,
    specZip: { bytes, sha256: zipHash },
  };
}
