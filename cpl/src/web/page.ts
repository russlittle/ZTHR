/**
 * The CPL page's HTML shell, served at /cpl on zthr.ai behind the invitation gate: the site's bar, a place for the
 * app, and the app's script and styles as files (the site's content security policy allows no inline script).
 */
export interface PageOptions {
  readonly script: string;
  readonly css: string;
  readonly barCss: string;
}

export function cplPage(o: PageOptions): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Credit for prior learning · SUNY Empire · UAT</title>
<meta name="description" content="Credit for prior learning for SUNY Empire State University: the user acceptance copy, with sample programs, synthetic students and a guided demo.">
<meta name="robots" content="noindex">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Public+Sans:wght@400;500;600;700&amp;display=swap">
<link rel="stylesheet" href="${o.barCss}">
<link rel="stylesheet" href="${o.css}">
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
<header class="zbar"><a class="brand" href="/">ZTHR</a><span class="zl-product-name">Credit for prior learning · SUNY Empire · user acceptance copy</span></header>
<div id="cpl" aria-live="polite"><noscript><p>This copy runs in the browser; turn JavaScript on to use it.</p></noscript></div>
<script src="${o.script}"></script>
</body>
</html>
`;
}
