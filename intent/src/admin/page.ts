/**
 * The admin surface's page, for any product the factory makes: the same page, the same blocks, the product's own
 * name and areas. The page's script (src/admin/app.ts) fills it in once the sign-in gate opens for an admin.
 */
export interface AdminProduct {
  /** The product's name, as its people know it. */
  readonly name: string;
  /** The areas (and products) a person may be given, each a path segment, with the label people read. */
  readonly areas: readonly { readonly key: string; readonly label: string }[];
  /** Where the page's script is served, absolute. */
  readonly script: string;
  /** Stylesheets, absolute, the product's own theme first. */
  readonly styles: readonly string[];
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function adminPage(p: AdminProduct): string {
  if (!p.areas.length) throw new Error('a product has at least one area');
  for (const a of p.areas) if (!/^[a-z0-9-]+$/.test(a.key)) throw new Error(`"${a.key}" is not an area key`);
  const areas = p.areas.map((a) => `<label class="adm-check"><input type="checkbox" name="areas" value="${esc(a.key)}"> ${esc(a.label)}</label>`).join('');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
${p.styles.map((s) => `<link rel="stylesheet" href="${esc(s)}">`).join('\n')}
<title>People · ${esc(p.name)}</title>
<meta name="description" content="Who may use ${esc(p.name)}: invite, pause, resume and make admins, see who signed in last, and switch Report a problem on or off.">
</head>
<body data-dept="admin" data-areas="${esc(p.areas.map((a) => a.key).join(','))}">
<a class="skip" href="#main">Skip to content</a>
<header class="zbar"></header>
<div class="page-h"><div><h1>People</h1><p>Who may use ${esc(p.name)}, and what each person may open. Invite someone by the Google address they sign in with; pause them to close the door without losing anything; make them an admin to let them do what this page does. Every change is checked by the database's rules and kept in a chained record.</p></div></div>
<main id="main" class="adm">
<p id="adm-status" class="adm-status" role="status" aria-live="polite"></p>
<section class="sheet adm-sheet" aria-labelledby="h-invite">
<h2 id="h-invite">Invite someone</h2>
<form id="adm-invite" novalidate>
<div class="adm-row">
<label for="adm-email">Google address</label><input id="adm-email" name="email" type="email" autocomplete="off" required maxlength="320" aria-describedby="adm-email-hint">
<p id="adm-email-hint" class="small muted">The address they sign in with. It is the key to their invitation.</p>
</div>
<div class="adm-row"><label for="adm-name">Name</label><input id="adm-name" name="name" autocomplete="off" maxlength="320"></div>
<fieldset class="adm-row"><legend>Role</legend><label class="adm-check"><input type="radio" name="role" value="member" checked> Member</label><label class="adm-check"><input type="radio" name="role" value="admin"> Admin: may use this page</label></fieldset>
<fieldset class="adm-row"><legend>What they may open</legend><label class="adm-check"><input type="radio" name="scope" value="all" checked> Everything</label><label class="adm-check"><input type="radio" name="scope" value="some"> Only these:</label><div class="adm-areas" id="adm-areas">${areas}</div></fieldset>
<p id="adm-invite-error" class="adm-error" role="alert"></p>
<button type="submit" class="btn primary">Invite</button>
</form>
</section>
<section class="sheet adm-sheet" aria-labelledby="h-people">
<h2 id="h-people">Everyone</h2>
<div id="adm-people"><p class="muted">Reading who is invited…</p></div>
</section>
<section class="sheet adm-sheet" aria-labelledby="h-report">
<h2 id="h-report">Report a problem</h2>
<div id="adm-report"><p class="muted">Reading the switch…</p></div>
</section>
<section class="sheet adm-sheet" aria-labelledby="h-intake" id="adm-intake">
<h2 id="h-intake">Intake submissions</h2>
<p class="muted">Submissions waiting for a person are listed here when the product takes them.</p>
</section>
<section class="sheet adm-sheet" aria-labelledby="h-record">
<h2 id="h-record">The record of changes</h2>
<div id="adm-record"><p class="muted">Reading the record…</p></div>
</section>
</main>
<footer class="foot"><p>Nothing here is decided by this page alone: the accounts, access-policy and audit blocks decide each change, and the database's rules enforce the same decisions where no page can reach.</p></footer>
<script src="${esc(p.script)}"></script>
</body>
</html>
`;
}
