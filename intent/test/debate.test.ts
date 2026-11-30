import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { apply, edgesOf, judge, refusal, type Argument } from '../src/agents/debate.ts';

const DIR = join(import.meta.dirname, '..', 'examples');
const inputOf = (slug: string) => ({ files: [{ path: 'intent.md', text: readFileSync(join(DIR, slug, 'intent.md'), 'utf8') }], readings: JSON.parse(readFileSync(join(DIR, slug, 'sample-readings.json'), 'utf8')) }) as never;

test("a proposal is applied to a copy of the person's words: the lines its balloons come from are cut or replaced, and nothing else", () => {
  const input = inputOf('garden-tool-swap') as { files: { text: string }[] };
  const cut = apply(input as never, { kind: 'cut', balloons: [5] }) as unknown as { files: { text: string }[] };
  assert.doesNotMatch(cut.files[0]!.text, /Neighbours list tools and plants/);
  assert.match(cut.files[0]!.text, /A neighbour can ask to borrow a listed tool/);
  const changed = apply(input as never, { kind: 'change', balloons: [5], words: 'Neighbours list what they can lend, with a photo' }) as unknown as { files: { text: string }[] };
  assert.match(changed.files[0]!.text, /^- Neighbours list what they can lend, with a photo$/m);
  assert.match(input.files[0]!.text, /Neighbours list tools and plants/, "the person's own words are untouched");
});

test('the gauge decides: cutting the point of the product is refused, whatever it saves', () => {
  const input = inputOf('garden-tool-swap');
  const e = edgesOf(input).find((x) => x.kind === 'unneeded')!;
  const v = judge(input, { kind: 'cut', balloons: e.balloons });
  assert.equal(v.kept, false);
  assert.match(v.why, /takes away what people come to do/);
});

test('planted: an advocate argues one side of one edge, once for its family, with balloons from that edge and the words it proposes', () => {
  const edge = { id: 'reach:a|b', kind: 'reach' as const, sides: ['patients', 'front desk staff'], balloons: [12, 21], ask: '' };
  const made: Argument[] = [{ edge: edge.id, side: 'patients', family: 'deepseek', argument: 'x', proposal: { kind: 'cut', balloons: [12] }, kept: false, why: '', at: '' }];
  assert.match(refusal(undefined, 'patients', 'google', { kind: 'cut', balloons: [12] }, [])!, /no such edge/);
  assert.match(refusal(edge, 'the clinic', 'google', { kind: 'cut', balloons: [12] }, [])!, /one of this edge's sides/);
  assert.match(refusal(edge, 'front desk staff', 'deepseek', { kind: 'cut', balloons: [12] }, made)!, /already argued this edge/);
  assert.match(refusal(edge, 'patients', 'google', { kind: 'cut', balloons: [99] }, made)!, /balloons on this edge/);
  assert.match(refusal(edge, 'patients', 'google', { kind: 'change', balloons: [12] }, made)!, /say the words/);
  assert.equal(refusal(edge, 'front desk staff', 'google', { kind: 'simplify', balloons: [21], words: 'Front desk staff see only today’s list' }, made), null);
});
