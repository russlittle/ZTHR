#!/usr/bin/env node
/**
 * The command line.
 *   intent readback  <files...> [--reading r.json]... [--answers a.json] [--budget n]   prints the read-back
 *   intent questions <files...> [--reading r.json]... [--answers a.json] [--budget n]   prints the questions page (HTML)
 *   intent release   <files...> --rev n --to dir [--prior dir] [--reason text] [--zip f] issues the release package
 *
 * With a workspace, the work is kept between sittings:
 *   intent init <files...> --workspace dir      start one, from the person's files
 *   intent reading r.json --workspace dir       add a reading from a model family
 *   intent answer a.json --workspace dir        add answers; later answers replace earlier ones
 *   intent status --workspace dir               where it is in the process
 *   intent readback|questions --workspace dir   as above, from the workspace
 *   intent release --workspace dir [--reason t] issue the next revision, with its zip
 *
 * A product's documentation, made from records and never written by hand:
 *   intent docs-product --workspace dir --product dir [--check]   write <product>/docs/, or exit 1 when it is stale
 *
 * For the agents that run the factory, see src/agents/cli.ts:
 *   intent agents serve|guide|tools|proposals|sign|decline|verify ...
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { release } from './release.ts';
import { zip } from './zip.ts';
import { addReading, answer as addAnswers, history, init, issue, load } from './workspace.ts';
import { STAGES, stageOf } from './progress.ts';
import { questionsPage } from './form.ts';
import { prepare } from './pipeline.ts';
import { readBack } from './readback.ts';
import { agentsCli } from './agents/cli.ts';

const [cmd, ...rest] = process.argv.slice(2);
if (cmd === 'agents') {
  const code = agentsCli(rest);
  // The server runs until its client closes standard input.
  if (code < 0) await new Promise<void>((done) => process.stdin.on('end', done));
  process.exit(Math.max(code, 0));
}
if (cmd === 'floor') {
  // The factory floor: work orders from a build package, then each order through a worker and its acceptance.
  const { planPackage, planWorkspace, run } = await import('./floor.ts');
  const arg = (k: string) => { const i = rest.indexOf(k); return i >= 0 ? rest[i + 1] : undefined; };
  const into = arg('--into');
  if (rest[0] === 'plan' && arg('--package') && into) {
    const orders = planPackage(arg('--package')!, into, rest.includes('--pilot'));
    process.stdout.write(`${orders.length} orders${orders[0]?.pilot ? ' (pilot: not signed and released, nothing ships)' : ''}, routing in ${into}/routing.md\n`);
    process.exit(0);
  }
  if (rest[0] === 'plan' && arg('--workspace') && into) {
    const orders = await planWorkspace(arg('--workspace')!, into);
    process.stdout.write(`${orders.length} orders (pilot from the workspace: nothing is issued, nothing ships), routing in ${into}/routing.md\n`);
    process.exit(0);
  }
  if (rest[0] === 'journey' && rest[1]) {
    const { journeyImplemented } = await import('./floor.ts');
    const ok = journeyImplemented(process.cwd(), rest[1]);
    process.stdout.write(`${ok ? 'implemented' : 'not implemented: a skeleton is reported unknown, never passed'}  ${rest[1]}\n`);
    process.exit(ok ? 0 : 1);
  }
  if (rest[0] === 'run' && arg('--orders') && into) {
    const only = (arg('--only') ?? '').split(',').filter(Boolean);
    // With the workspace, the product's docs are made again after every accepted order.
    const ws = arg('--workspace');
    const regenerate = ws ? (await import('./productdocs.ts')).regenerator(ws) : null;
    const results = run(arg('--orders')!, into, arg('--worker') ?? process.env['FLOOR_WORKER'] ?? null, () => new Date(), only, regenerate);
    for (const r of results) process.stdout.write(`${r.accepted ? 'accepted' : 'not accepted'}  ${r.order}${r.failed ? `  (${r.failed})` : ''}\n`);
    process.exit(results.some((r) => !r.accepted) ? 1 : 0);
  }
  process.stderr.write('usage: intent floor plan --package <release dir> --into <build dir> [--pilot]\n       intent floor plan --workspace <dir> --into <build dir>   (a pilot: nothing is issued)\n       intent floor run --orders <dir> --into <build dir> [--worker "<cmd>"] [--only <order,order>] [--workspace <dir>]\n');
  process.exit(2);
}
if (cmd === 'docs-product') {
  const arg = (k: string) => { const i = rest.indexOf(k); return i >= 0 ? rest[i + 1] : undefined; };
  const ws = arg('--workspace');
  const product = arg('--product');
  if (!ws || !product) {
    process.stderr.write('usage: intent docs-product --workspace <dir> --product <dir> [--check]\n');
    process.exit(2);
  }
  const { gather, productDocs, stale, writeDocs } = await import('./productdocs.ts');
  const want = productDocs(gather(ws, product));
  if (rest.includes('--check')) {
    const s = stale(product, want);
    process.stdout.write(s.length ? `stale: ${s.join(', ')}\nrun: intent docs-product --workspace ${ws} --product ${product}\n` : `fresh: ${Object.keys(want).length} files\n`);
    process.exit(s.length ? 1 : 0);
  }
  const changed = writeDocs(product, want);
  process.stdout.write(`${Object.keys(want).length} files in ${product}/docs, ${changed.length} changed\n`);
  process.exit(0);
}
if (cmd === 'walk') {
  // One round of the maturity loop on a workspace: take every default, then report stops, pedantic questions and friction edges.
  const { nextNextNext, pedantic } = await import('./defaults.ts');
  const { edges } = await import('./loop.ts');
  const i = rest.indexOf('--workspace');
  if (i < 0 || !rest[i + 1]) {
    process.stderr.write('usage: intent walk --workspace <dir>\n');
    process.exit(2);
  }
  const { readdirSync: rd, readFileSync: rf } = await import('node:fs');
  const { join: j } = await import('node:path');
  const dir = rest[i + 1]!;
  const inp = {
    files: rd(j(dir, 'sources')).sort().map((f) => ({ path: f, text: rf(j(dir, 'sources', f), 'utf8') })),
    readings: rd(j(dir, 'readings')).sort().map((f) => JSON.parse(rf(j(dir, 'readings', f), 'utf8')) as unknown),
    answers: JSON.parse(rf(j(dir, 'answers.json'), 'utf8')),
  };
  const w = nextNextNext(inp as never);
  const out = [
    `Next, next, next: overall ${w.review.overall}; ${w.review.panel.map((r) => `${r.name} ${r.grade}`).join(', ')}`,
    `People: ${w.review.people.map((x) => `${x.name} ${x.grade}`).join('; ')}`,
    `Stops (questions with nothing to take): ${w.stops.length}${w.stops.map((q) => `\n  - ${q.text}`).join('')}`,
    `Pedantic questions (no answer changes the build): ${pedantic(inp as never, w).map((q) => `\n  - ${q.text}`).join('') || 'none'}`,
    `Friction edges: ${edges(w.prepared, w.review).map((e) => `\n  - ${e.kind}: ${e.sides.join(' vs ') || e.id} (balloons ${e.balloons.join(', ') || 'none'})`).join('') || 'none'}`,
  ];
  process.stdout.write(`${out.join('\n')}\n`);
  process.exit(w.stops.length ? 1 : 0);
}
const files: { path: string; text: string }[] = [];
const readings: unknown[] = [];
let answers = {};
let rev = 1;
let to = '';
let priorDir = '';
let reason: string | undefined;
let zipTo = '';
let ws = '';
let budget = 5;
for (let i = 0; i < rest.length; i++) {
  const a = rest[i]!;
  if (a === '--reading') readings.push(JSON.parse(readFileSync(rest[++i]!, 'utf8')));
  else if (a === '--budget') budget = Number(rest[++i]);
  else if (a === '--answers') answers = JSON.parse(readFileSync(rest[++i]!, 'utf8'));
  else if (a === '--rev') rev = Number(rest[++i]);
  else if (a === '--to') to = rest[++i]!;
  else if (a === '--prior') priorDir = rest[++i]!;
  else if (a === '--reason') reason = rest[++i]!;
  else if (a === '--zip') zipTo = rest[++i]!;
  else if (a === '--workspace') ws = rest[++i]!;
  else files.push({ path: a, text: cmd === 'init' || cmd === 'reading' || cmd === 'answer' ? '' : readFileSync(a, 'utf8') });
}
if (ws) {
  const w = { dir: ws };
  const paths = files.map((f) => f.path);
  if (cmd === 'init') init(ws, paths);
  else if (cmd === 'reading') paths.forEach((f) => addReading(w, f));
  else if (cmd === 'answer') paths.forEach((f) => addAnswers(w, JSON.parse(readFileSync(f, 'utf8'))));
  else if (cmd === 'readback') process.stdout.write(readBack(load(w), budget));
  else if (cmd === 'questions') process.stdout.write(questionsPage(load(w), budget));
  else if (cmd === 'release') {
    try {
      const r = issue(w, reason);
      const m = JSON.parse(r.release.files['manifest.json']!);
      console.log(`revision ${r.revision} issued: ${r.path} and ${r.zipPath}, package ${m.package.slice(0, 12)}`);
      console.log(m.ready ? 'ready for a person to sign the gauges' : `not ready to sign: ${[...r.release.problems, `${m.openQuestions} open question(s)`].join('; ')}`);
    } catch (e) {
      console.error((e as Error).message);
      process.exit(1);
    }
  }
  if (cmd === 'status' || cmd === 'init' || cmd === 'reading' || cmd === 'answer') {
    const p = load(w);
    const h = history(w);
    const stage = stageOf(p, h.length > 0 && h.at(-1)!.ready);
    const i = STAGES.findIndex((s) => s.key === stage);
    console.log(`step ${i + 1} of ${STAGES.length}: ${STAGES[i]!.label}. ${STAGES[i]!.doing}`);
    console.log(`${p.questions.length} open question(s); ${h.length ? `last released revision ${h.at(-1)!.revision}` : 'nothing released yet'}`);
  }
  process.exit(0);
}
if (!['readback', 'questions', 'release'].includes(cmd ?? '') || files.length === 0 || (cmd === 'release' && !to)) {
  console.error('usage: intent readback|questions|release <files...> [--reading r.json]... [--answers a.json] [--budget n] [--rev n --to dir --prior dir --reason text]');
  process.exit(2);
}
const priorDatum = priorDir ? JSON.parse(readFileSync(join(priorDir, 'datum.json'), 'utf8')) : undefined;
const p = prepare({ files, readings, answers, ...(priorDir ? { prior: JSON.parse(readFileSync(join(priorDir, 'balloons.json'), 'utf8')) } : {}) });
if (cmd === 'readback') process.stdout.write(readBack(p, budget));
else if (cmd === 'questions') process.stdout.write(questionsPage(p, budget));
else {
  const r = release(p, { revision: rev, ...(priorDatum ? { prior: { revision: priorDatum.revision, datum: priorDatum } } : {}), ...(reason ? { reason } : {}) });
  if (r.problems.some((x) => /must say why|must come after/.test(x))) {
    console.error(r.problems.join('\n'));
    process.exit(1);
  }
  for (const [path, body] of Object.entries(r.files)) {
    mkdirSync(dirname(join(to, path)), { recursive: true });
    writeFileSync(join(to, path), body);
  }
  if (zipTo) writeFileSync(zipTo, zip(r.files, `${p.model.title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-rev-${rev}`));
  const m = JSON.parse(r.files['manifest.json']!);
  console.log(`revision ${rev} issued to ${to}: ${Object.keys(r.files).length} files, package ${m.package.slice(0, 12)}`);
  console.log(m.ready ? 'ready for a person to sign the gauges' : `not ready to sign: ${[...r.problems, `${m.openQuestions} open question(s)`].join('; ')}`);
}
