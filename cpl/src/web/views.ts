/**
 * Every screen of the UAT copy, drawn as HTML from the composed service's state and the page's state. Screens only
 * show; every button names an action in state.ts (data-act), and every form sends its fields with it. Each screen
 * opens with the intent it serves, and says plainly where the copy differs from SUNY Empire's own: sample people,
 * recorded model readings, Banner off.
 */
import { Cpl, PEOPLE, ROLES, SAMPLE_NOTE, type Request, type Role } from '../parts/custom-assembly-a-fully-working-copy-with-sample/index.ts';
import { PROVIDER_AGREEMENTS } from '../parts/custom-assembly-a-fully-working-copy-with-sample/samples.ts';
import { courseOf, LEVELS, programOf } from '../parts/custom-assembly-the-curricular-map-is-the-source/index.ts';
import { missing as missingIn, PROMPTS, EVIDENCE_KINDS } from '../parts/custom-assembly-a-student-tells-their-story-in-t/index.ts';
import { track, AI_NOTICE } from '../parts/custom-assembly-the-student-can-see-where-the-re/index.ts';
import { disclosures, modelCalls, reprove } from '../parts/custom-assembly-a-ferpa-view-for-the-auditor-and/index.ts';
import { fairnessView, SWAP_TO } from '../parts/custom-assembly-an-ai-fairness-view-the-same-ess/index.ts';
import { measures, why } from '../parts/custom-assembly-a-fit-for-purpose-view-why-the-t/index.ts';
import { explain, history, plain, search } from '../parts/custom-assembly-auditors-must-be-able-to-explain/index.ts';
import { agrees, allReports } from '../parts/custom-assembly-the-provost-s-office-must-be-abl/index.ts';
import { wordCount } from '../parts/custom-assembly-the-essay-as-received-is-kept-un/index.ts';
import { DEMO, INTENTS, VIEW_LABEL, VIEW_ROLE, type View } from './intents.ts';
import { actor, DEMO_ESSAY, opened, reportDraft, SAMPLE_REASON, suggestedScores, type Ui } from './state.ts';
import type { Records } from './records.ts';

export const esc = (s: unknown): string => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const btn = (label: string, act: string, args: Record<string, string> = {}, cls = '') => `<button type="button" class="b ${cls}" data-act="${esc(act)}"${Object.entries(args).map(([k, v]) => ` data-${k}="${esc(v)}"`).join('')}>${esc(label)}</button>`;
const submit = (label: string, cls = '') => `<button type="submit" class="b ${cls}">${esc(label)}</button>`;
const form = (act: string, body: string, args: Record<string, string> = {}) => `<form data-act="${esc(act)}"${Object.entries(args).map(([k, v]) => ` data-${k}="${esc(v)}"`).join('')}>${body}</form>`;
const table = (head: readonly string[], rows: readonly (readonly unknown[])[], caption = '') => `<div class="tw"><table>${caption ? `<caption>${esc(caption)}</caption>` : ''}<thead><tr>${head.map((h) => `<th scope="col">${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${typeof c === 'object' && c && 'html' in c ? (c as { html: string }).html : esc(c)}</td>`).join('')}</tr>`).join('') || `<tr><td colspan="${head.length}">Nothing here yet.</td></tr>`}</tbody></table></div>`;
const raw = (html: string) => ({ html });
const card = (title: string, body: string, cls = '') => `<section class="card ${cls}"><h2>${esc(title)}</h2>${body}</section>`;
const pill = (text: string, cls = '') => `<span class="pill ${cls}">${esc(text)}</span>`;
const dl = (pairs: readonly (readonly [string, unknown])[]) => `<dl class="kv">${pairs.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>`;
const credits = (n: number) => `${n} credit${n === 1 ? '' : 's'}`;
const when = (iso?: string) => (iso ? new Date(iso).toISOString().slice(0, 10) : '');

/** The intent a screen serves, as its first words. */
export function intentBanner(view: View): string {
  return `<aside class="intent" aria-label="The intent this screen serves"><span class="intent-k">Intent</span><ul>${INTENTS[view].map((t) => `<li>${esc(t)}</li>`).join('')}</ul></aside>`;
}

function picker(cpl: Cpl, ui: Ui, role: Role): string {
  if (role === 'student') {
    const mine = new Set(cpl.db.requests.map((r) => r.student));
    const opts = cpl.db.students.filter((s) => mine.has(s.id) || s.id === PEOPLE.student.id).slice(0, 20);
    return form('as', `<label>Acting as <select name="who" data-autosubmit>${opts.map((s) => `<option value="${esc(s.id)}"${s.id === ui.as.student ? ' selected' : ''}>${esc(s.name)} (sample)</option>`).join('')}</select></label>`, { role });
  }
  if (role === 'evaluator') {
    const holding = new Set(cpl.db.requests.map((r) => r.assignment?.evaluator).filter(Boolean));
    return form('as', `<label>Acting as <select name="who" data-autosubmit>${cpl.db.evaluators.filter((e) => holding.has(e.id) || e.id === PEOPLE.evaluator.id).map((e) => `<option value="${esc(e.id)}"${e.id === ui.as.evaluator ? ' selected' : ''}>${esc(e.name)}</option>`).join('')}</select></label>`, { role });
  }
  return `<p class="as">Acting as ${esc(PEOPLE[role].name)}</p>`;
}

function reqList(cpl: Cpl, rs: readonly Request[], view: View, current?: string): string {
  if (!rs.length) return '<p class="muted">Nothing waiting.</p>';
  return `<ul class="reqs">${rs
    .map((r) => `<li${r.id === current ? ' aria-current="true"' : ''}><button type="button" class="link" data-act="go" data-view="${view}" data-req="${esc(r.id)}"><strong>${esc(r.id)}</strong> ${esc(r.title || 'Untitled')}</button> ${pill(r.status, r.status.replace(/\s+/g, '-'))}</li>`)
    .join('')}</ul>`;
}

function passagesHtml(ps: readonly { n: number; text: string; tag?: string }[], highlight: readonly number[] = []): string {
  return `<ol class="passages">${ps.map((p) => `<li id="p-${p.n}" value="${p.n}" class="${p.tag ?? ''}${highlight.includes(p.n) ? ' hl' : ''}"><span class="pn">${p.n}</span> ${esc(p.text)} ${p.tag ? pill(p.tag, p.tag) : ''}</li>`).join('')}</ol>`;
}

const cites = (ns: readonly number[]) => (ns.length ? ns.map((n) => `<a class="cite" href="#p-${n}">¶${n}</a>`).join(' ') : '<span class="muted">none</span>');

// ---------------------------------------------------------------- student

function trackerHtml(r: Request): string {
  const t = track(r.status, !!r.keyed);
  return `<ol class="tracker">${t.steps.map((s) => `<li class="${s.state.replace(' ', '-')}"><span>${esc(s.label)}</span><small>${esc(s.state)}</small></li>`).join('')}</ol><p><strong>Now:</strong> ${esc(t.now)} <strong>Next:</strong> ${esc(t.next)}</p>`;
}

function layersHtml(cpl: Cpl, r: Request): string {
  if (!r.essay) return '';
  const l = cpl.layers(r.id);
  const removed = Object.entries(l.removed).filter(([, n]) => n > 0);
  return `${card('1. Your essay, exactly as received', `<p class="muted">${esc(r.essay.source === 'file' ? `From ${r.essay.fileName}` : 'Typed or pasted')}, ${wordCount(r.essay.text)} words, ${when(r.essay.at)}. Fingerprint ${esc(r.essay.sha256.slice(0, 16))}…</p><div class="received">${r.essay.received}</div>`)}
${card('2. Passage by passage: learning and experience', `<p>Learning (what you know and can do) can earn credit; experience (what you did, where, for how long) is context. ${removed.length ? `Removed before anyone else reads it: ${removed.map(([k, n]) => `${n} ${k}`).join(', ')}.` : ''}</p>${passagesHtml(l.passages)}`)}
${card('3. How it could count, course by course', l.fits.length ? `<div class="fits">${l.fits.map((f) => `<div class="fit"><h3>${esc(f.code)} ${esc(f.title)}</h3><p class="muted">${credits(f.credits)}</p><h4>Outcomes met</h4><ul>${f.met.map((m) => `<li>${esc(m.text)} ${cites(m.passages)}</li>`).join('') || '<li class="muted">none yet</li>'}</ul><h4>Gaps</h4><ul>${f.gaps.map((g) => `<li>${esc(g.text)}</li>`).join('') || '<li class="muted">none</li>'}</ul></div>`).join('')}</div>` : '<p class="muted">Pick a course to see how your learning lines up.</p>')}
${card('4. One package, nothing credited twice', table(['Course', 'Credits', 'Passages', 'Included'], l.pkg.parts.map((p) => [`${p.code} ${p.title}`, p.credits, p.passages.join(', '), p.included ? 'yes' : 'no'])) + `<p>Package: ${credits(l.pkg.credits)}. Passages credited nowhere: ${l.pkg.unused.join(', ') || 'none'}.</p>`)}`;
}

function studentView(cpl: Cpl, ui: Ui): string {
  const me = actor(cpl, ui, 'student');
  const mine = cpl.visible(me);
  const r = mine.find((x) => x.id === ui.req) ?? mine[0];
  const programs = cpl.db.map.programs;
  const start = form('student.new', `<label>Program you want to start <select name="program">${programs.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('')}</select></label> ${submit('Start a new request')}`);
  let body = '';
  if (r) {
    const st = cpl.student(r.student);
    if (r.status === 'draft') {
      const pre = opened(ui, r.id).prefill;
      const prog = programOf(cpl.db.map, r.program);
      const gaps = missingIn({ words: wordCount(r.essay?.text ?? ''), evidence: r.evidence.length, courses: r.courses.length, title: r.title, credits: r.credits }, ui.lang);
      body += card(
        ui.lang === 'es' ? 'Cuente su historia' : 'Tell your story',
        `<p>${ui.lang === 'es' ? 'Diga lo que aprendió, no solo lo que hizo.' : 'Say what you learned, not only what you did.'} ${btn(ui.lang === 'es' ? 'English' : 'En español', 'lang')}</p><ul class="prompts">${PROMPTS[ui.lang].map((p) => `<li>${esc(p)}</li>`).join('')}</ul>
${form(
  'student.save',
  `<label for="essay">Your learning description</label><textarea id="essay" name="essay" rows="12">${esc(pre ? DEMO_ESSAY : (r.essay?.text ?? ''))}</textarea>
<p>${btn('Use the sample essay', 'student.sample', { req: r.id }, 'quiet')} <label class="file">Or upload a file (Word, PDF, rich text, Markdown, OpenDocument, text) <input type="file" data-upload="${esc(r.id)}" accept=".docx,.pdf,.rtf,.md,.odt,.txt,.html"></label></p>
<fieldset><legend>Where it could count (${esc(prog?.name ?? r.program)})</legend><select name="courses" multiple size="6" aria-label="Courses">${(prog?.courses ?? []).map((c) => `<option value="${esc(c.code)}"${(pre ? ['BUSN 3122', 'MGMT 4030'] : r.courses).includes(c.code) ? ' selected' : ''}>${esc(c.code)} ${esc(c.title)} (${c.credits} cr, ${c.level})</option>`).join('')}</select></fieldset>
<div class="row"><label>Title <input name="title" value="${esc(pre ? 'Management Information Systems and Organizational Change' : r.title)}"></label><label>Credits <input name="credits" type="number" min="0" max="16" value="${esc(pre ? 8 : r.credits || '')}"></label><label>Level <select name="level">${['introductory', 'advanced'].map((l) => `<option${(pre ? 'advanced' : r.level) === l ? ' selected' : ''}>${l}</option>`).join('')}</select></label><label>Liberal arts <select name="liberalArts"><option value="no">no</option><option value="yes"${r.liberalArts ? ' selected' : ''}>yes</option></select></label></div>
<fieldset><legend>Evidence (${r.evidence.length} attached${r.evidence.length ? `: ${r.evidence.map((e) => esc(e.name)).join(', ')}` : ''})</legend><div class="row"><label>Name <input name="evidenceName" value="${pre && !r.evidence.length ? 'Records migration plan and training guide' : ''}"></label><label>Kind <select name="evidenceKind">${EVIDENCE_KINDS.map((k) => `<option${pre && k === 'work sample' ? ' selected' : ''}>${k}</option>`).join('')}</select></label><label>What it shows <input name="evidenceDescription" value="${pre && !r.evidence.length ? 'The plan, schedule and guide I wrote' : ''}"></label></div></fieldset>
${submit('Save my story')}`,
  { req: r.id },
)}`,
      );
      body += gaps.length ? card(ui.lang === 'es' ? 'Lo que falta' : 'Still missing before your mentor sees it', `<ul>${gaps.map((g) => `<li>${esc(g)}</li>`).join('')}</ul>`, 'warn') : card('Ready', `<p>Everything your mentor needs is here. Before anyone else reads it, your name and details are removed by plain code.</p>${btn('Send to my mentor', 'student.submit', { req: r.id }, 'go')}`);
      body += layersHtml(cpl, r);
    } else {
      body += card(`Where ${r.id} stands`, `${trackerHtml(r)}${r.ai ? `<p class="note">${esc(AI_NOTICE)}</p>${r.peopleOnly ? '<p>You asked for a review by people only.</p>' : btn('Ask for a review by people only', 'student.peopleOnly', { req: r.id }, 'quiet')}` : ''}`);
      if (r.award) body += card('Awarded', `${dl([['Title', r.award.title], ['Credits', r.award.credits], ['Level', r.award.level], ['Liberal arts', r.award.liberalArts ? 'yes' : 'no'], ['Where it sits', r.award.placement], ['Term', r.award.term], ['On your record', r.keyed ? `yes, ${when(r.keyed.at)}` : 'with the registrar']])}<p class="note">No grade, not counted in your GPA. Credit awarded here may not transfer to other institutions. You can appeal through the Student Academic Appeals policy.</p>`);
      if (r.decision?.kind === 'decline') body += card('Declined', `<p>${esc(r.decision.reason)}</p><p>You can appeal through the Student Academic Appeals policy.</p>`);
      if (!['awarded', 'declined', 'withdrawn'].includes(r.status)) body += card('Withdraw', form('student.withdraw', `<label>Why (optional) <input name="reason"></label><label class="check"><input type="checkbox" name="confirm" value="yes"> I understand this cannot be undone, and staff will stop seeing it at once.</label>${submit('Withdraw my request', 'danger')}`, { req: r.id }));
      body += layersHtml(cpl, r);
    }
    body = `<p class="muted">${esc(st.name)} · ${esc(st.universityId)} · sample student</p>` + body;
  }
  return `<div class="cols"><nav class="side" aria-label="My requests">${picker(cpl, ui, 'student')}<h2>My requests</h2>${reqList(cpl, mine, 'student', r?.id)}${start}</nav><div class="main">${body || '<p>Start a request to tell your story.</p>'}</div></div>`;
}

// ---------------------------------------------------------------- mentor

function mentorView(cpl: Cpl, ui: Ui): string {
  const waiting = cpl.db.requests.filter((r) => r.status === 'with the mentor');
  const r = waiting.find((x) => x.id === ui.req) ?? waiting[0];
  const body = r
    ? card(`${r.id} · ${r.title}`, `${dl([['Student', cpl.student(r.student).name], ['Program', programOf(cpl.db.map, r.program)?.name ?? r.program], ['Courses', r.courses.join(', ')], ['Asked', `${credits(r.credits)}, ${r.level}, liberal arts ${r.liberalArts ? 'yes' : 'no'}`], ['Evidence', r.evidence.map((e) => e.name).join('; ')]])}<p>Does it fit the degree program plan?</p>${btn('Approve and send to the Office', 'mentor.approve', { req: r.id }, 'go')}`) + layersHtml(cpl, r)
    : '<p>No requests are waiting for you.</p>';
  return `<div class="cols"><nav class="side">${picker(cpl, ui, 'mentor')}<h2>Waiting for me</h2>${reqList(cpl, waiting, 'mentor', r?.id)}</nav><div class="main">${body}</div></div>`;
}

// ---------------------------------------------------------------- office

function officeView(cpl: Cpl, ui: Ui): string {
  const waiting = cpl.db.requests.filter((r) => r.status === 'with the Office of Prior Learning');
  const r = waiting.find((x) => x.id === ui.req) ?? waiting[0];
  let body = '<p>No requests are waiting for the Office.</p>';
  if (r) {
    const c = cpl.completeness(r.id);
    const cand = cpl.candidates(r.id);
    body =
      card(`${r.id} · ${r.title}`, `<h3>Is it complete?</h3><ul class="checks">${c.items.map((i) => `<li class="${i.ok ? 'ok' : 'bad'}">${i.ok ? '✓' : '✗'} ${esc(i.label)}</li>`).join('')}</ul>`) +
      card('The assessment fee', r.fee ? `<p>Posted ${when(r.fee.postedAt)}: $${r.fee.amount}, for the service, never per credit. ${r.fee.paid ? `Paid ${when(r.fee.paidAt)}.` : btn('Record as paid', 'office.paid', { req: r.id })}</p>` : `<p>${btn('Post the fee', 'office.fee', { req: r.id }, 'go')}</p>`) +
      card(
        'Assign a qualified evaluator',
        `<p class="muted">Ranked by subject, qualified level, training, load and conflicts. The evaluator sees only the de-identified learning until their blind score is recorded.</p>${table(
          ['Evaluator', 'Disciplines', 'Holds', 'Why', ''],
          cand.map((x) => [x.evaluator.name + (x.recommended ? ' (recommended)' : ''), x.evaluator.disciplines.join(', '), x.load, x.reasons.join('; '), raw(x.eligible ? btn('Assign', 'office.assign', { req: r.id, evaluator: x.evaluator.id }, x.recommended ? 'go' : '') : '<span class="muted">not eligible</span>')]),
        )}`,
      );
  }
  return `<div class="cols"><nav class="side">${picker(cpl, ui, 'opl')}<h2>Waiting for the Office</h2>${reqList(cpl, waiting, 'office', r?.id)}<p>${btn('Admin lookup', 'go', { view: 'lookup' }, 'quiet')}</p></nav><div class="main">${body}</div></div>`;
}

function lookupView(cpl: Cpl, ui: Ui): string {
  const items = cpl.visible(actor(cpl, ui, 'opl')).map((r) => ({ id: r.id, title: r.title, status: r.status, program: r.program, ...(r.decision ? { decision: r.decision.kind } : {}), ...(r.award ? { award: r.award.id } : {}), student: cpl.student(r.student).name, evaluator: cpl.evaluator(r.assignment?.evaluator ?? '')?.name ?? '' }));
  const q = ui.query.toLowerCase();
  const hits = q ? items.filter((i) => [i.id, i.title, i.status, i.program, i.student, i.evaluator, i.decision ?? '', i.award ?? ''].some((v) => v.toLowerCase().includes(q))) : items;
  const r = ui.req ? cpl.db.requests.find((x) => x.id === ui.req) : undefined;
  const detail = r && opened(ui, r.id).explain ? card(`${r.id}: the full record`, `${dl([['Student', `${cpl.student(r.student).name} (${cpl.student(r.student).universityId})`], ['Status', r.status], ['Evaluator', cpl.evaluator(r.assignment?.evaluator ?? '')?.name ?? 'not assigned'], ['Fee', r.fee ? `$${r.fee.amount}, ${r.fee.paid ? 'paid' : 'not paid'}` : 'not posted']])}${table(['When', 'Stage'], r.stages.map((s) => [when(s.at), s.status]))}`) : '';
  return `<div class="main wide">${card('Find a request, student, evaluator or award', `${form('search', `<label>Search <input name="q" type="search" value="${esc(ui.query)}" placeholder="CPL-2026-0418, a name, a status"></label> ${submit('Search')}`)}${table(['Request', 'Student', 'Title', 'Status', 'Evaluator', ''], hits.slice(0, 40).map((i) => [i.id, i.student, i.title, i.status, i.evaluator, raw(form('office.record', `<input name="why" aria-label="Why you are opening it" placeholder="why (recorded)" value="Student called the Office"> ${submit('Open the record', 'quiet')}`, { req: i.id }))]))}<p class="muted">${hits.length} of ${items.length}. Opening a record is recorded with your reason (FERPA).</p>`)}${detail}</div>`;
}

// ---------------------------------------------------------------- evaluator

function blindForm(cpl: Cpl, ui: Ui, r: Request): string {
  const o = opened(ui, r.id);
  const v = o.blind!;
  const pre = o.prefill ? suggestedScores(cpl, r.id) : null;
  const crit = v.rubric.criteria
    .map((c) => {
      const target = v.targets.find((t) => t.id === c.id);
      return `<fieldset class="crit"><legend>${esc(c.label)}</legend>${target ? `<p class="muted">${esc(target.text)}</p>` : ''}<div class="levels">${LEVELS.map((l, i) => `<label><input type="radio" name="score-${esc(c.id)}" value="${i}"${pre?.scores[c.id] === i ? ' checked' : ''}> ${esc(l)}</label>`).join('')}</div><div class="citepick">Rests on ${v.passages.map((p) => `<label><input type="checkbox" name="cite-${esc(c.id)}" value="${p.n}"${pre?.cites[c.id]?.includes(p.n) ? ' checked' : ''}>¶${p.n}</label>`).join('')}</div></fieldset>`;
    })
    .join('');
  return card(
    'Blind: score first',
    `<p class="note">You see the learning, not the person. The student's name, employer and details are removed. Identity is shown only for the interview, after your score is recorded. The AI review opens after this.</p>
<h3>The learning, passage by passage</h3>${passagesHtml(v.passages)}
<p class="muted">Evidence (details removed): ${v.evidence.map((e) => `${esc(e.name)} (${esc(e.description)})`).join('; ')}</p>
<h3>Rubric ${esc(v.rubric.id)} · version ${esc(v.rubric.version)}</h3><p class="muted">The same rubric the AI review uses, built from the curricular map.</p>
${form('eval.score', `${crit}<div class="row"><label>Credits <input name="credits" type="number" min="0" max="16" value="${esc(pre ? r.credits : '')}" required></label><label>Level <select name="level">${['introductory', 'advanced'].map((l) => `<option${pre && r.level === l ? ' selected' : ''}>${l}</option>`).join('')}</select></label><label>Liberal arts <select name="liberalArts"><option value="no">no</option><option value="yes"${pre && r.liberalArts ? ' selected' : ''}>yes</option></select></label></div>${submit('Record my blind score', 'go')} ${btn('Fill sample answers (demo)', 'eval.fill', { req: r.id }, 'quiet')}`, { req: r.id })}`,
  );
}

function aiHtml(cpl: Cpl, r: Request): string {
  const ai = r.ai!;
  const crit = cpl.rubric(r.id).criteria;
  const syn = ai.synthesis;
  return card(
    'AI review: three families, side by side',
    `<p class="note recorded">${esc(SAMPLE_NOTE)} These readings are recorded fixtures for the UAT; the live model seats are configured separately. The AI recommends; it never awards.</p>
<p>${pill(ai.status, ai.status)} after ${ai.rounds} round(s). ${ai.why.map(esc).join(' ')} Only ${ai.sentPassages} de-identified passages were sent; leak check ${ai.leakOk ? 'passed' : 'FAILED'}. Prompt ${esc(ai.promptHash.slice(0, 12))}…, rubric ${esc(ai.rubricVersion)}.</p>
${table(['Criterion', ...ai.rows.map((x) => `${x.model} (${x.family})`)], [...crit.map((c) => [c.label, ...ai.rows.map((x) => LEVELS[x.scores[c.id] ?? 0] ?? '')]), ['Recommends', ...ai.rows.map((x) => (x.credits !== undefined ? `${credits(x.credits)}, ${x.level}` : 'no valid answer'))], ['Cites', ...ai.rows.map((x) => raw(cites(x.cites)))], ['Checks', ...ai.rows.map((x) => (x.valid ? 'every citation, outcome and score real' : x.problems.join('; ')))]])}`,
    'ai',
  ) + card(
    'Synthesis: one more reading, in the context of the curricular map',
    `<p class="note recorded">${esc(syn.seat)}. Every point cites the student's passages; every course comes from the curricular map; plain code rejects any that do not exist${ai.synthesisProblems.length ? `: ${esc(ai.synthesisProblems.join('; '))}` : ' (none rejected)'}.</p><p><strong>Where the three agree:</strong> ${esc(syn.agreement)}</p>${syn.differences.length ? `<p><strong>Where they differ:</strong></p><ul>${syn.differences.map((d) => `<li>${esc(d)}</li>`).join('')}</ul>` : ''}
${table(['Course (curricular map)', 'Credits', 'Level', 'Liberal arts', 'Rests on', 'Why'], syn.courses.map((c) => [`${c.course} ${courseOf(cpl.db.map, c.course)?.title ?? ''}`, c.credits, c.level, c.liberalArts ? 'yes' : 'no', raw(cites(c.cites)), c.why]))}<p class="muted">Awards: never. A person decides.</p>`,
    'ai',
  ) + card('Every claim, with the passages it rests on', `<ul class="claims">${ai.claims.slice(0, 24).map((c) => `<li>${pill(c.kind, c.kind)} ${esc(c.text)} ${cites(c.passages)} <span class="muted">${esc(c.seat)}${c.targets.length ? ` → ${esc(c.targets.join(', '))}` : ''}</span></li>`).join('')}</ul>`);
}

function versionsHtml(r: Request): string {
  return table(['#', 'By', 'Kind', 'Credits', 'Level', 'Liberal arts', 'Rubric', 'Map', 'When', 'Note'], r.recommendations.map((v) => [v.version, v.by, v.kind, v.credits, v.level, v.liberalArts ? 'yes' : 'no', v.rubricVersion, v.mapVersion, when(v.at), v.note ?? '']), 'Every recommendation, every version, kept');
}

function interviewHtml(cpl: Cpl, ui: Ui, r: Request): string {
  const s = cpl.student(r.student);
  const fits = cpl.layers(r.id).fits;
  const b = r.assignment!.blind!;
  const rubric = cpl.rubric(r.id);
  const d = reportDraft(cpl, r.id, !!opened(ui, r.id).prefill);
  const sent = !!r.report;
  return card(
    `Interview workspace: ${s.name}`,
    `<p class="note">Identity is shown now, after your blind score, only to you as the assigned evaluator. This view is recorded (FERPA).</p>
<div class="two"><div>${dl([['Student', `${s.name} (sample)`], ['University ID', s.universityId], ['Email', s.email], ['Program', programOf(cpl.db.map, r.program)?.name ?? r.program], ['Asked', `${r.title}: ${credits(r.credits)}, ${r.level}`]])}
<h3>Suggested questions, from the gaps</h3><ul>${fits.flatMap((f) => f.gaps.slice(0, 2).map((g) => `<li>Tell me how you learned to ${esc(g.text.replace(/^[A-Z]/, (x) => x.toLowerCase()))}</li>`)).join('') || '<li>Ask for a second example of the strongest learning.</li>'}</ul>
<h3>Your blind score (${esc(b.rubricVersion)})</h3>${table(['Criterion', 'Level', 'Passages'], rubric.criteria.map((c) => [c.label, LEVELS[b.scores[c.id] ?? 0] ?? '', raw(cites(b.cites[c.id] ?? []))]))}
<p>Your proposal: ${credits(b.proposal.credits)}, ${esc(b.proposal.level)}. AI review: ${r.ai?.recommendation ? `${credits(r.ai.recommendation.credits)}, ${esc(r.ai.recommendation.level)} (${esc(r.ai.status)})` : 'not run'}.</p>
<p class="muted">Evidence: ${r.evidence.map((e) => `${esc(e.name)} (${esc(e.kind)})`).join('; ')}</p></div>
<div><h3>The essay</h3>${passagesHtml(r.passages ?? [])}</div></div>
<h3>Recommendations so far</h3>${versionsHtml(r)}
${
  sent
    ? `<p class="ok">The report was sent ${when(r.report!.sentAt)}: ${credits(r.report!.credits)}, ${esc(r.report!.level)}.</p>${btn('Download the recommendation report (Word)', 'eval.reportDocx', { req: r.id }, 'quiet')}`
    : `<h3>Credit recommendation report</h3><p class="muted">Pre-filled from the request, the rubric and your blind score. It cannot be sent with a required section empty.</p>${form(
        'eval.report',
        `<label>Interview notes <textarea name="interview" rows="4">${esc(d.interview)}</textarea></label>
<div class="row"><label>Title <input name="title" value="${esc(d.title)}"></label><label>Credits <input name="credits" type="number" min="0" max="16" value="${esc(d.credits)}"></label><label>Level <select name="level">${['introductory', 'advanced'].map((l) => `<option${d.level === l ? ' selected' : ''}>${l}</option>`).join('')}</select></label><label>Liberal arts <select name="liberalArts"><option value="no">no</option><option value="yes"${d.liberalArts ? ' selected' : ''}>yes</option></select></label></div>
<label>Why these credits <textarea name="creditsWhy" rows="2">${esc(d.creditsWhy)}</textarea></label>
<label>Why this level (required for advanced) <textarea name="levelWhy" rows="2">${esc(d.levelWhy)}</textarea></label>
<label>Why liberal arts (required when yes) <textarea name="liberalArtsWhy" rows="2">${esc(d.liberalArtsWhy)}</textarea></label>
<label>General Education${d.genEd ? ` (${esc(d.genEd)})` : ''} <textarea name="genEdWhy" rows="1">${esc(d.genEdWhy)}</textarea></label>
<p class="muted">Elements of learning: ${esc(d.elements.join('; ') || 'none scored Shown or above')}</p>
${submit('Send the report to the committee', 'go')} ${btn('Fill sample justifications (demo)', 'eval.fillReport', { req: r.id }, 'quiet')} ${btn('Download the draft (Word)', 'eval.reportDocx', { req: r.id }, 'quiet')}`,
        { req: r.id },
      )}`
}`,
  );
}

function evaluatorView(cpl: Cpl, ui: Ui): string {
  const me = actor(cpl, ui, 'evaluator');
  const mine = cpl.visible(me);
  const r = mine.find((x) => x.id === ui.req) ?? mine.find((x) => x.status === 'with an evaluator') ?? mine[0];
  let body = '<p>No requests are assigned to you.</p>';
  if (r) {
    const o = opened(ui, r.id);
    const blind = r.assignment?.blind;
    body = `<h2 class="rq">${esc(r.id)} · ${esc(r.title)} ${pill(r.status, r.status.replace(/\s+/g, '-'))}</h2>`;
    if (!blind) body += o.blind ? blindForm(cpl, ui, r) : card('Blind: score first', `<p>Open the de-identified learning, the decomposition, the target outcomes and the rubric. Nothing else.</p>${btn('Open the blind view', 'eval.blind', { req: r.id }, 'go')}`);
    else {
      body += card('Your blind score is recorded', `<p>${when(blind.at)}: ${credits(blind.proposal.credits)}, ${esc(blind.proposal.level)}, rubric ${esc(blind.rubricVersion)}. It stays as recorded.</p><p>${r.ai ? (o.ai ? '' : btn('Open the AI review', 'eval.ai', { req: r.id }, 'go')) : r.peopleOnly ? 'The student asked for a review by people only.' : 'No AI review was run.'} ${o.interview ? '' : btn('Open the interview workspace', 'eval.interview', { req: r.id }, r.ai && !o.ai ? 'quiet' : 'go')}</p>`);
      if (o.ai && r.ai) body += aiHtml(cpl, r);
      if (o.interview) body += interviewHtml(cpl, ui, r);
    }
  }
  return `<div class="cols"><nav class="side">${picker(cpl, ui, 'evaluator')}<h2>Assigned to me</h2>${reqList(cpl, mine, 'evaluator', r?.id)}</nav><div class="main">${body}</div></div>`;
}

// ---------------------------------------------------------------- committee

function committeeView(cpl: Cpl, ui: Ui): string {
  const q = cpl.queue();
  const r = (ui.req ? q.find((x) => x.summary.request === ui.req) : undefined) ?? q[0];
  let body = '<p>The queue is empty.</p>';
  if (r) {
    const full = cpl.req(r.summary.request);
    const s = r.summary;
    const pre = opened(ui, s.request).prefill;
    body =
      card(
        `${s.request} · ${s.title}`,
        `${dl([['Evaluator recommends', `${credits(s.credits)}, ${s.level}, liberal arts ${s.liberalArts ? 'yes' : 'no'}`], ['General Education', s.genEd ?? 'none'], ['Where it sits', s.placement], ['AI review', s.ai ? `${credits(s.ai.credits)}, ${s.ai.level} (${s.ai.status})` : 'not run'], ['Report complete', s.complete ? 'yes' : 'no']])}${r.differs ? `<p class="warn-t">${esc(r.differs)}</p>` : ''}
<h3>Report</h3>${dl([['Methods', full.report?.methods ?? ''], ['Why these credits', full.report?.creditsWhy ?? ''], ['Why this level', full.report?.levelWhy ?? ''], ['Interview', full.report?.interview ?? '']])}
${versionsHtml(full)}
${form('committee.decide', `<label>Reason (kept with the decision) <textarea name="reason" rows="2" required>${pre ? esc(SAMPLE_REASON) : ''}</textarea></label><div class="row"><label>Change credits to <input name="credits" type="number" min="0" max="16"></label><label>Change level to <select name="level"><option value="">no change</option><option>introductory</option><option>advanced</option></select></label></div><button type="submit" class="b go" data-kind="approve">Approve</button> <button type="submit" class="b" data-kind="change">Change and award</button> <button type="submit" class="b danger" data-kind="decline">Decline</button> ${btn('Fill a sample reason (demo)', 'committee.fill', { req: s.request }, 'quiet')}`, { req: s.request })}`,
      );
  }
  const rows = q.map((x) => [raw(`<button type="button" class="link" data-act="go" data-view="committee" data-req="${esc(x.summary.request)}">${esc(x.summary.request)}</button>`), x.summary.title, credits(x.summary.credits), x.summary.level, x.summary.ai ? `${x.summary.ai.credits} cr (${x.summary.ai.status})` : 'no AI', x.differs ?? 'agree']);
  return `<div class="main wide">${picker(cpl, ui, 'committee')}${card(`The queue (${q.length})`, `${table(['Request', 'Title', 'Credits', 'Level', 'AI review', 'AI and evaluator'], rows)}${form('committee.batch', `<label>Reason for approving every complete report where the AI and the evaluator agree <input name="reason" value="Approved as recommended; reports complete (batch)"></label> ${submit('Approve these at once')}`)}`)}${body}</div>`;
}

// ---------------------------------------------------------------- registrar

function registrarView(cpl: Cpl, ui: Ui): string {
  const awards = cpl.visible(actor(cpl, ui, 'registrar'));
  const r = awards.find((x) => x.id === ui.req) ?? awards.find((x) => !x.keyed) ?? awards[0];
  let body = '<p>No awards yet.</p>';
  if (r) {
    const { form: f, banner } = cpl.registrar(r.id);
    body = card(
      `${f.title}: ${r.id}`,
      `<p class="note">The Banner connection is off in this copy, so the award comes as a form with every field the registrar keys in. With it on, the same record goes to Banner once, under one key, and is confirmed back.</p>${dl(f.fields.map((x) => [x.label, x.value]))}<p>Signatures: ${f.signatures.map((s) => esc(s.role)).join(', ')}</p>${f.notice ? `<p class="muted">${esc(f.notice)}</p>` : ''}
<p>${btn('Download the form (Word)', 'registrar.docx', { req: r.id }, 'quiet')} ${r.keyed ? `<span class="ok">Keyed ${when(r.keyed.at)}; confirmation key ${esc(r.keyed.key)}</span>` : btn('Mark keyed into Banner', 'registrar.keyed', { req: r.id }, 'go')}</p>
<details><summary>The record Banner would receive (idempotency key ${esc(banner.key)})</summary><pre>${esc(JSON.stringify(banner.body, null, 2))}</pre></details>`,
    );
  }
  return `<div class="cols"><nav class="side">${picker(cpl, ui, 'registrar')}<h2>Awards</h2>${reqList(cpl, awards, 'registrar', r?.id)}</nav><div class="main">${body}</div></div>`;
}

// ---------------------------------------------------------------- auditor

function auditTabs(view: View): string {
  return `<nav class="tabs" aria-label="Audit tools">${(['audit', 'ferpa', 'fairness', 'fit', 'reports'] as View[]).map((v) => `<button type="button" class="tab" data-act="go" data-view="${v}"${v === view ? ' aria-current="page"' : ''}>${esc(VIEW_LABEL[v])}</button>`).join('')}</nav>`;
}

function auditView(cpl: Cpl, ui: Ui): string {
  const items = cpl.visible(actor(cpl, ui, 'auditor')).map((r) => ({ id: r.id, title: r.title, status: r.status, program: r.program, ...(r.decision ? { decision: `${r.decision.kind}: ${r.decision.reason}` } : {}), ...(r.award ? { award: `${r.award.id} ${r.award.credits} cr` } : {}) }));
  const hits = search(items, ui.query);
  const r = ui.req ? cpl.db.requests.find((x) => x.id === ui.req) : undefined;
  const ex = r && opened(ui, r.id).explain;
  return `${auditTabs('audit')}<div class="main wide">${card('Search every request, award and decision', `${form('search', `<label>Search <input name="q" type="search" value="${esc(ui.query)}" placeholder="a request, a decision, an award"></label> ${submit('Search')}`)} ${btn('Check the log', 'audit.check', {}, 'go')} ${btn(cpl.db.settings.aiPaused ? 'Turn the AI tier back on' : 'Pause the AI tier at once', 'audit.pause', {}, 'quiet')}
${table(['Request', 'Title', 'Status', 'Decision', 'Award', ''], hits.slice(0, 30).map((i) => [i.id, i.title, i.status, i.decision ?? '', i.award ?? '', raw(btn('Explain', 'audit.explain', { req: i.id }, 'quiet'))]))}<p class="muted">${hits.length} found. Auditors read; nothing here changes a record.</p>`)}
${
  ex
    ? card(`How ${r.id} came to be`, `<p class="muted">Rubric ${esc(r.assignment?.blind?.rubricVersion ?? cpl.rubric(r.id).version)}, curricular map ${esc(cpl.db.map.version)}.</p><ol class="story">${explain(cpl.entries(), r.id).map((s) => `<li><strong>${esc(s.what)}</strong> · ${esc(s.who)} · ${when(s.at)}${s.why ? ` · <em>${esc(s.why)}</em>` : ''} <span class="muted">#${s.n}</span></li>`).join('')}</ol>${versionsHtml(r)}${table(['#', 'When', 'Who', 'What', 'Why', 'Hash'], history(cpl.entries(), r.id).map((e) => [e.n, e.at, e.actor, plain(e.action), e.reason ?? '', `${String(e.hash).slice(0, 10)}… ← ${String(e.prev).slice(0, 10)}…`]), 'The audit log behind it')}<p>${btn('Try to change this record (it will be refused)', 'audit.try', { req: r.id }, 'quiet')}</p>`)
    : ''
}</div>`;
}

function ferpaView(cpl: Cpl): string {
  const es = cpl.entries();
  const d = disclosures(es);
  const m = modelCalls(es);
  const re = reprove(cpl.db);
  return `${auditTabs('ferpa')}<div class="main wide">${card('Every disclosure of a student record', table(['#', 'When', 'Who', 'Request', 'What', 'Why'], d.slice(-60).reverse().map((x) => [x.n, when(x.at), x.who, x.request, x.what, x.why])) + `<p class="muted">${d.length} disclosures, newest first.</p>`)}
${card('Every model call, with its leak check', `<p class="note recorded">${esc(SAMPLE_NOTE)}</p>${table(['Request', 'When', 'Seats', 'Passages sent', 'Identity fields sent', 'Leak check', 'Same score with identity swapped'], m.map((x) => [x.request, when(x.at), x.seats.join(', '), x.passagesSent, x.identityFieldsSent, x.leakOk ? 'passed' : 'FAILED', x.counterfactualSteady === undefined ? '' : x.counterfactualSteady ? 'yes' : 'NO']))}<p>Re-proved now from the stored passages: ${re.filter((x) => x.ok).length} of ${re.length} requests carry no identifying detail.</p>`)}
${card('Model provider agreements on file', table(['Provider', 'Agreement', 'Never trains on the data', 'Deletes on request'], PROVIDER_AGREEMENTS.map((p) => [p.provider, p.agreement, p.noTraining ? 'yes' : 'no', p.deleteOnRequest ? 'yes' : 'no'])))}</div>`;
}

function fairnessViewHtml(cpl: Cpl): string {
  const cases = cpl.db.requests
    .filter((r) => r.status !== 'draft')
    .map((r) => ({ group: cpl.student(r.student).group, program: r.program, ...(['awarded', 'declined'].includes(r.status) ? { awarded: r.status === 'awarded' } : {}), ...(agrees(r) !== undefined ? { agreed: agrees(r)! } : {}), ...(r.counterfactual ? { steady: r.counterfactual.steady } : {}) }));
  const v = fairnessView(cases, { minGroup: cpl.db.settings.minGroup, tolerance: cpl.db.settings.tolerance });
  const rates = (x: typeof v.awardRates, label: string) => `${table(['Group', 'Requests', label, 'Rate', 'Gap from overall', ''], x.groups.map((g) => [g.group, g.n, g.yes, `${Math.round(g.rate * 100)}%`, `${g.gap >= 0 ? '+' : ''}${Math.round(g.gap * 100)} pts`, g.flagged ? 'FLAGGED' : '']))}<p class="muted">Overall ${Math.round(x.overall.rate * 100)}% of ${x.overall.n}. ${x.suppressed} group(s) under ${x.minGroup} hidden; their numbers are never shown.</p>`;
  const sample = cpl.db.requests.find((r) => r.counterfactual);
  return `${auditTabs('fairness')}<div class="main wide">${card('Same essay, only identity changed', `<p>On every request plain code re-scores the same essay with another name, employer and place (${esc(SWAP_TO.name)}, ${esc(SWAP_TO.employer)}, ${esc(SWAP_TO.city)}) through the same de-identification and the same seat. ${v.counterfactual.steady} of ${v.counterfactual.checked} stayed the same.</p>${sample?.counterfactual ? table(['Criterion', 'Before', 'Identity swapped'], Object.keys(sample.counterfactual.before).map((k) => [k, sample.counterfactual!.before[k], sample.counterfactual!.after[k]]), `Example: ${sample.id}`) : ''}`)}
${card('Award rates across groups of students', rates(v.awardRates, 'Awarded'))}${card('AI and evaluator agreement across groups', rates(v.agreement, 'Agreed'))}
${card('Flagged to the Office of Prior Learning', v.flags.length ? `<ul>${v.flags.map((f) => `<li>${esc(f)}</li>`).join('')}</ul>` : '<p>Nothing outside the agreed tolerance.</p>')}<p class="muted">Groups are sample groups on sample students.</p></div>`;
}

function fitView(cpl: Cpl, rec: Records | null): string {
  const w = why(rec ? { findings: rec.research } : null);
  return `${auditTabs('fit')}<div class="main wide">${card('How it is doing against the measures the intent names', table(['Measure', 'Now', 'How it is measured'], measures(cpl.db).map((m) => [m.measure, m.value, m.how])))}
${card('Why it is built this way', `${rec ? `<p>Follows: ${rec.about.standards.map(esc).join('; ')}.</p>` : ''}<ul class="research">${w.items.map((i) => `<li>${esc(i.claim)}${i.source ? ` <span class="muted">(${esc(i.source)})</span>` : ''}</li>`).join('')}</ul>`)}</div>`;
}

function reportsView(cpl: Cpl): string {
  return `${auditTabs('reports')}<div class="main wide"><p>${btn('Print or save as PDF', 'print', {}, 'quiet')}</p>${allReports(cpl.db, new Date())
    .map((r) => card(r.title, `${r.note ? `<p class="muted">${esc(r.note)}</p>` : ''}${table(r.rows[0]!.map(String), r.rows.slice(1))}<p>${btn('Download CSV (Excel)', 'reports.csv', { report: r.id }, 'quiet')}</p>`))
    .join('')}</div>`;
}

// ---------------------------------------------------------------- generated pages

function aboutView(rec: Records | null): string {
  if (!rec) return '<p>The records are loading.</p>';
  const a = rec.about;
  return `<div class="main wide prose">${card(a.title, `<p class="lede">${esc(a.endInMind)}</p><p><strong>The job it is hired for:</strong> ${esc(a.job)}</p><p><strong>Who it is for:</strong> ${esc(a.whoFor)}</p><p><strong>How it works today:</strong> ${esc(a.today)}</p><p><strong>Why now:</strong> ${esc(a.whyNow)}</p>`)}
${card('What each person comes to do', `<ul>${a.comesToDo.map((c) => `<li>${esc(c)}</li>`).join('')}</ul>`)}${card('What no one may ever do', `<ul>${a.never.map((c) => `<li>${esc(c)}</li>`).join('')}</ul><p class="muted">Each is checked on every journey the factory walks, and refused on screen with the reason.</p>`)}
${card('The standards it sits in', `<ul>${a.standards.map((c) => `<li>${esc(c)}</li>`).join('')}</ul>`)}
${card('About this copy', `<p>This is the user acceptance copy: sample programs from SUNY Empire's public catalog, synthetic students and essays, model readings recorded as fixtures (labelled on every AI screen), and Banner off (the registrar receives a form). Everything is kept in this browser only; "Reset the sample copy" starts again.</p><p class="muted">Generated from the signed intent at ${esc(rec.generatedAt.slice(0, 16).replace('T', ' '))} UTC, commit ${esc(rec.commit.slice(0, 10))}.</p>`)}</div>`;
}

function trainingView(ui: Ui, rec: Records | null): string {
  if (!rec) return '<p>The records are loading.</p>';
  const role = ui.train;
  const t = rec.training.find((x) => x.role === role) ?? rec.training[0]!;
  return `<div class="main wide prose"><nav class="tabs" aria-label="Roles">${rec.training.map((x) => `<button type="button" class="tab" data-act="train" data-role="${x.role}"${x.role === role ? ' aria-current="page"' : ''}>${esc(x.label)}</button>`).join('')}</nav>
${card(`Training: ${t.label}`, `${t.comesToDo.length ? `<h3>What you come to do</h3><ul>${t.comesToDo.map((c) => `<li>${esc(c)}</li>`).join('')}</ul>` : ''}<h3>Step by step</h3>${t.steps.length ? `<ol>${t.steps.map((s) => `<li><strong>${esc(s.title)}.</strong> ${esc(s.does)}</li>`).join('')}</ol>` : '<p>Follow the guided demo from the start.</p>'}<p>${btn('Practise it in the guided demo', 'demo.start', {}, 'quiet')}</p>`)}
${card('What you can never do, and what the screen says if you try', t.never.length ? `<ul>${t.never.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>` : '<p>Nothing is held back from you beyond your own requests.</p>')}
${card('Journeys the factory walked for this role, step by step', t.journeys.length ? t.journeys.map((j) => `<details><summary>${esc(j.name)} · ${j.steps.length} of ${j.budget.actions} actions, ${j.ms} ms${j.forbidden.length ? ' · FORBIDDEN THING HAPPENED' : ''}${j.error ? ' · FAILED' : ''}</summary><ol>${j.steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>${j.error ? `<p class="warn-t">${esc(j.error)}</p>` : ''}</details>`).join('') : '<p class="muted">None walked as this role yet.</p>')}</div>`;
}

function asBuiltView(rec: Records | null): string {
  if (!rec) return '<p>The records are loading.</p>';
  const b = rec.asBuilt;
  const ok = b.journeys.filter((j) => !j.error && !j.forbidden.length && j.steps.length <= j.budget.actions);
  const accepted = b.floor.filter((f) => f.accepted);
  return `<div class="main wide prose">${card('The glass box', `<p>Everything on this page is generated from the records at build time (commit ${esc(rec.commit.slice(0, 10))}, ${esc(rec.generatedAt.slice(0, 16).replace('T', ' '))} UTC): the intent, the parts and their tests, the journeys walked, the factory floor's log and the gaps the crews logged.</p>${dl([['Parts built', b.parts.length], ['Tests in the parts', b.parts.reduce((n, p) => n + p.tests, 0)], ['Factory blocks used', b.blocks.length], ['Journeys walked', `${ok.length} of ${b.journeys.length} within budget, nothing forbidden`], ['Work orders', `${b.orders.total} (${Object.entries(b.orders.byKind).map(([k, n]) => `${n} ${k}`).join(', ')})`], ['Orders accepted on the floor', `${new Set(accepted.map((a) => a.order)).size} of ${b.orders.total}`], ['Floor gaps', `${b.gaps.open} open, ${b.gaps.fixed} fixed in the factory`]])}`)}
${card('Every screen, with the intent it serves', table(['Screen', 'Intent'], b.screens.map((s) => [VIEW_LABEL[s.view], s.intents.join(' / ')])))}
${card('The parts, each from one statement of the intent', table(['Part', 'What it does', 'Tests', 'Why it holds code of its own', 'Block to move onto'], b.parts.map((p) => [p.dir.replace(/^custom-assembly-/, ''), p.statement, p.tests, p.custom, p.moveOnto.join(', ')])))}
${card('Factory blocks it stands on', table(['Block', 'Parts and screens using it'], b.blocks.map((x) => [x.block, x.parts])))}
${card('Journeys walked on a fresh sample copy', table(['Journey', 'Steps', 'Budget', 'ms', 'Forbidden things'], b.journeys.map((j) => [j.name, j.steps.length, j.budget.actions, j.ms, j.error ? `failed: ${j.error}` : j.forbidden.length ? j.forbidden.join('; ') : 'none'])))}
${card('The factory floor log', table(['Order', 'Accepted', 'First failing check', 'When'], b.floor.map((f) => [f.order, f.accepted ? 'yes' : 'no', f.failed ?? '', f.at.slice(0, 16)])))}
${card('Where the factory fell short (floor gaps)', `<ul>${b.gaps.items.map((g) => `<li>${esc(g)}</li>`).join('')}</ul>`)}</div>`;
}

// ---------------------------------------------------------------- guide

function guideView(cpl: Cpl, ui: Ui): string {
  const counts = ROLES.map((r) => [r.label, cpl.visible(actor(cpl, ui, r.role)).length]);
  return `<div class="main wide">${card('A guided walk through credit for prior learning', `<p class="lede">Follow one student's request from her first word to the auditor's explanation, as each person sees it. Every step names the intent it shows. You can do each step yourself, or press "Do this step for me".</p><p>${btn(ui.demo.req ? 'Continue the guided demo' : 'Start the guided demo', ui.demo.req ? 'demo.step' : 'demo.start', ui.demo.req ? { step: String(ui.demo.step) } : {}, 'go big')}</p>
<ol class="steps">${DEMO.map((s, i) => `<li${i < ui.demo.step ? ' class="done"' : ''}><button type="button" class="link" data-act="demo.step" data-step="${i}">${esc(s.title)}</button> <span class="muted">· ${esc(VIEW_LABEL[s.view])}</span></li>`).join('')}</ol>`)}
${card('What is sample here', `<ul><li>Sample programs and courses from SUNY Empire's public catalog (curricular map ${esc(cpl.db.map.version)}).</li><li>${cpl.db.students.length} synthetic students and ${cpl.db.requests.length} sample requests at every stage, each walked through the real steps.</li><li>Model readings are recorded fixtures from three sample seats of different families, plus a synthesis seat. The live model seats are configured separately.</li><li>Banner is off: the registrar receives a signed form.</li><li>Sign-in for this copy is the ZTHR invitation; SUNY Empire's copy signs in with Microsoft Entra ID.</li></ul>`)}
${card('Or look around as anyone', table(['Role', 'Requests they can see'], counts) + `<p>${btn('Reset the sample copy', 'reset', {}, 'quiet')}</p>`)}</div>`;
}

// ---------------------------------------------------------------- the page

const NAV: readonly View[] = ['guide', 'student', 'mentor', 'office', 'evaluator', 'committee', 'registrar', 'audit', 'about', 'training', 'asbuilt'];

function demoBar(ui: Ui): string {
  if (!ui.demo.req && ui.demo.step === 0 && ui.view === 'guide') return '';
  const s = DEMO[ui.demo.step]!;
  if (s.view !== ui.view) return `<div class="demobar quiet-bar">Guided demo: step ${ui.demo.step + 1} of ${DEMO.length}. ${btn('Back to the step', 'demo.step', { step: String(ui.demo.step) }, 'quiet')}</div>`;
  return `<div class="demobar" role="region" aria-label="Guided demo"><div><span class="k">Step ${ui.demo.step + 1} of ${DEMO.length}</span> <strong>${esc(s.title)}</strong><p>${esc(s.does)}</p></div><div class="demo-actions">${ui.demo.step > 0 ? btn('Back', 'demo.step', { step: String(ui.demo.step - 1) }, 'quiet') : ''}${s.auto ? btn('Do this step for me', 'demo.do', {}, '') : ''}${ui.demo.step < DEMO.length - 1 ? btn('Next step', 'demo.step', { step: String(ui.demo.step + 1) }, 'go') : btn('Finish', 'go', { view: 'guide' }, 'go')}</div></div>`;
}

/** The whole page body below the site's bar. */
export function render(cpl: Cpl, ui: Ui, rec: Records | null = null): string {
  const view = ui.view;
  const content: Record<View, () => string> = {
    guide: () => guideView(cpl, ui),
    student: () => studentView(cpl, ui),
    mentor: () => mentorView(cpl, ui),
    office: () => officeView(cpl, ui),
    lookup: () => lookupView(cpl, ui),
    evaluator: () => evaluatorView(cpl, ui),
    committee: () => committeeView(cpl, ui),
    registrar: () => registrarView(cpl, ui),
    audit: () => auditView(cpl, ui),
    ferpa: () => ferpaView(cpl),
    fairness: () => fairnessViewHtml(cpl),
    fit: () => fitView(cpl, rec),
    reports: () => reportsView(cpl),
    about: () => aboutView(rec),
    training: () => trainingView(ui, rec),
    asbuilt: () => asBuiltView(rec),
  };
  const role = VIEW_ROLE[view];
  return `<header class="cpl-h"><div><p class="eyebrow">SUNY Empire State University · user acceptance copy · sample data</p><h1>Credit for prior learning</h1></div><nav class="views" aria-label="Screens">${NAV.map((v) => `<button type="button" data-act="go" data-view="${v}"${v === view || (v === 'audit' && ['ferpa', 'fairness', 'fit', 'reports'].includes(view)) || (v === 'office' && view === 'lookup') ? ' aria-current="page"' : ''}>${esc(VIEW_LABEL[v])}</button>`).join('')}</nav></header>
${demoBar(ui)}
<main id="main" class="cpl-main" data-view="${view}"${role ? ` data-role="${role}"` : ''}>
<h1 class="vt">${esc(VIEW_LABEL[view])}</h1>
${intentBanner(view)}
${ui.flash ? `<p class="flash ${ui.flash.kind}" role="${ui.flash.kind === 'no' ? 'alert' : 'status'}">${ui.flash.kind === 'no' ? 'Not done: ' : ''}${esc(ui.flash.text)}</p>` : ''}
${content[view]()}
</main>`;
}
