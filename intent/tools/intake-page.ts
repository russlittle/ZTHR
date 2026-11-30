/**
 * The factory intake page as HTML, drawn from its definition (blocks/factory-intake). Every question is on the
 * page with its recommended answer already chosen, so it reads and works before any script runs; the script
 * (src/intake-page.ts) adds saving as you go, uploads, handing a question to someone else, and sending.
 *
 * Built by tools/build-site.ts for every product with an intake: intent/factory/walks/<product>/intake/form.json
 * becomes zthr.ai/<product>/intake. The page carries no sign-in and links to nothing but the site's front page.
 */
import type { IntakeDef, Item, Section } from '../blocks/factory-intake/index.ts';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const human = (n: number) => `${Math.round(n / 1024 / 1024)} MB`;

function control(i: Item, def: IntakeDef): string {
  const n = `q-${i.id}`;
  const rec = '<span class="rec">recommended</span>';
  switch (i.kind) {
    case 'confirm':
      return `<div class="opts" role="radiogroup" aria-labelledby="${n}-l">
<label class="opt"><input type="radio" name="${n}" value="yes"${i.default === true ? ' checked' : ''}> <span>Yes, that’s right${i.default === true ? ` ${rec}` : ''}</span></label>
<label class="opt"><input type="radio" name="${n}" value="no"${i.default === false ? ' checked' : ''}> <span>Not quite</span></label>
</div>
<div class="note" data-when-no><label for="${n}-note">What is right? <span class="hint">(optional, a line is plenty)</span></label><textarea id="${n}-note" name="${n}-note" rows="2" maxlength="2000"></textarea></div>`;
    case 'choice':
      return `<div class="opts" role="radiogroup" aria-labelledby="${n}-l">
${i.options!.map((o, k) => `<label class="opt"><input type="radio" name="${n}" value="${k}"${o === i.default ? ' checked' : ''}> <span>${esc(o)}${o === i.default ? ` ${rec}` : ''}</span></label>`).join('\n')}
</div>
<div class="note"><label for="${n}-note">Anything to add? <span class="hint">(optional)</span></label><textarea id="${n}-note" name="${n}-note" rows="2" maxlength="2000"></textarea></div>`;
    case 'choices':
      return `<div class="opts" role="group" aria-labelledby="${n}-l">
${i.options!.map((o, k) => `<label class="opt"><input type="checkbox" name="${n}" value="${k}"${(i.default as readonly string[]).includes(o) ? ' checked' : ''}> <span>${esc(o)}</span></label>`).join('\n')}
</div>`;
    case 'text':
      return `<label class="sr" for="${n}">${esc(i.label)}</label><input type="text" id="${n}" name="${n}" value="${esc(String(i.default ?? ''))}" maxlength="500" autocomplete="off">`;
    case 'longtext':
      return `<label class="sr" for="${n}">${esc(i.label)}</label><textarea id="${n}" name="${n}" rows="3" maxlength="${def.limits.text}">${esc(String(i.default ?? ''))}</textarea>`;
    case 'files':
      return `<div class="drop">
<label for="${n}">Add files</label>
<input class="file" type="file" id="${n}" name="${n}" multiple accept="${i.accept!.map((a) => `.${a}`).join(',')}" aria-describedby="${n}-w ${n}-k">
<p class="hint" id="${n}-k">${esc(i.accept!.map((a) => a.toUpperCase()).join(', '))}, up to ${human(def.limits.fileBytes)} each. Nothing to send? Leave it, or ask someone below.</p>
</div>
<ul class="files" id="${n}-list" aria-live="polite"></ul>`;
  }
}

function item(i: Item, def: IntakeDef): string {
  const n = `q-${i.id}`;
  const found = i.found?.length ? `<details class="found" open><summary>What we already have</summary><ul>${i.found.map((f) => `<li>${esc(f)}</li>`).join('')}</ul></details>` : '';
  return `<fieldset class="item" id="${n}-f" data-item="${esc(i.id)}" data-kind="${i.kind}" aria-describedby="${n}-w">
<legend id="${n}-l">${esc(i.label)}</legend>
<p class="why" id="${n}-w">${esc(i.why)}</p>
${found}
${control(i, def)}
<details class="ask"><summary>I don’t know: ask someone else</summary>
<div class="ask-in"><p class="hint">We will ask them directly and leave this one open until they answer.</p>
<div class="pair"><div><label for="${n}-an">Their name</label><input type="text" id="${n}-an" name="${n}-an" autocomplete="off" maxlength="200"></div>
<div><label for="${n}-ae">Their email</label><input type="email" id="${n}-ae" name="${n}-ae" autocomplete="off" maxlength="254"></div></div>
<label for="${n}-ao">A note for them <span class="hint">(optional)</span></label><input type="text" id="${n}-ao" name="${n}-ao" maxlength="2000" autocomplete="off"></div>
</details>
<p class="err" id="${n}-e" role="alert" hidden></p>
</fieldset>`;
}

function section(s: Section, def: IntakeDef, k: number): string {
  return `<section class="sec" id="s-${esc(s.id)}" aria-labelledby="s-${esc(s.id)}-h" data-section="${esc(s.id)}">
<header class="sec-h"><p class="step">Part ${k + 1} of ${def.sections.length}</p><h2 id="s-${esc(s.id)}-h">${esc(s.title)}</h2>
<p class="who">Best answered by: <strong>${esc(s.who)}</strong></p><p>${esc(s.intro)}</p>
<p><a class="forward" href="#s-${esc(s.id)}" data-forward="${esc(s.id)}">Send this part to someone</a></p></header>
${s.items.map((i) => item(i, def)).join('\n')}
</section>`;
}

export function intakePage(def: IntakeDef, o: { readonly script: string; readonly css: string; readonly path: string }): string {
  const total = def.sections.reduce((n, s) => n + s.items.length, 0);
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(def.title)} · ZTHR</title>
<meta name="description" content="${esc(`${def.for}: ${def.title}`)}">
<meta name="robots" content="noindex">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Archivo:wdth,wght@112..125,500..800&family=IBM+Plex+Mono:wght@400;500;600&family=Source+Serif+4:ital,opsz,wght@0,8..60,400;0,8..60,600;1,8..60,400&display=swap">
<link rel="stylesheet" href="${o.css}">
</head>
<body>
<a class="skip" href="#main">Skip to the questions</a>
<header class="top"><div class="top-in">
<a class="brand" href="/" aria-label="ZTHR home"><svg viewBox="0 0 64 64" aria-hidden="true"><rect width="64" height="64" rx="13" fill="var(--layout)"/><circle cx="32" cy="32" r="14.5" fill="none" stroke="var(--sheet)" stroke-width="5.5"/><path d="M32 9v46M9 32h46" stroke="var(--sheet)" stroke-width="5.5"/></svg>ZTHR</a>
<p class="saved" id="saved" role="status" aria-live="polite"></p>
</div></header>
<main id="main">
<div class="hero">
<p class="eyebrow">For ${esc(def.for)}</p>
<h1>${esc(def.title)}</h1>
<p class="lede">${esc(def.intro)}</p>
<div class="privacy" role="note" aria-labelledby="privacy-h"><h2 id="privacy-h">Please keep student details out</h2><p>${esc(def.privacy)}</p></div>
<nav class="parts" aria-label="Parts of this page"><ol>${def.sections.map((s) => `<li><a href="#s-${esc(s.id)}">${esc(s.title)}</a> <span class="who-s">${esc(s.who)}</span> <span class="count" data-count="${esc(s.id)}">${s.items.length} questions</span></li>`).join('')}</ol>
<p class="hint">${total} questions in all, every one already answered with our recommendation. Change only what is wrong.</p></nav>
</div>
<form id="intake" novalidate data-endpoint="${esc(def.endpoint ?? '')}" data-path="${esc(o.path)}">
<section class="sec about" aria-labelledby="about-h"><h2 id="about-h">About you</h2>
<p>So we know who to thank, and who to ask if something is unclear.</p>
<div class="pair"><div><label for="from-name">Your name</label><input type="text" id="from-name" name="from-name" autocomplete="name" required maxlength="200" aria-describedby="from-name-e"><p class="err" id="from-name-e" role="alert" hidden></p></div>
<div><label for="from-email">Your email</label><input type="email" id="from-email" name="from-email" autocomplete="email" required maxlength="254" aria-describedby="from-email-e"><p class="err" id="from-email-e" role="alert" hidden></p></div></div>
</section>
${def.sections.map((s, k) => section(s, def, k)).join('\n')}
<section class="sec send" aria-labelledby="send-h"><h2 id="send-h">Send it to us</h2>
<label for="note">Anything else we should know? <span class="hint">(optional)</span></label>
<textarea id="note" name="note" rows="3" maxlength="${def.limits.text}"></textarea>
<div class="problems" id="problems" tabindex="-1" hidden></div>
<div class="actions"><button type="submit" class="btn" id="send">Send to the factory</button>
<button type="button" class="btn ghost" id="copy">Download a copy</button>
<button type="button" class="btn quiet" id="reset">Start over</button></div>
<p class="hint">You can send now and send more later: each reply adds to what we have. Your answers stay saved in this browser until you start over.</p>
<div class="done" id="done" tabindex="-1" hidden></div>
</section>
</form>
<noscript><p class="privacy">This page needs JavaScript to save your answers and send files. Without it you can still read every question.</p></noscript>
</main>
<footer class="foot"><p>Made by the <a href="/">ZTHR</a> factory. Nothing you send here is shown to anyone outside the team building your tool.</p></footer>
<script type="application/json" id="intake-def">${JSON.stringify(def).replace(/</g, '\\u003c')}</script>
<script src="${o.script}"></script>
</body>
</html>
`;
}
