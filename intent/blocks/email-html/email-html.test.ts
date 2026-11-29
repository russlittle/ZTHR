import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sanitize, inlineCss, rewriteLinks, toText, darkModeHints, supportReport, parseHtml, serialize, safeUrl, parseCss, parseDeclarations, parseSelector, specificity, misleadingLinks, decodeEntities, wrapText, prepareEmail, EmailHtmlError } from './index.ts';

test('sanitize removes scripts, handlers, frames and forms with their content', () => {
  const out = sanitize('<p onclick="x()">hi</p><script>alert(1)</script><iframe src="http://e"></iframe><form><input></form><object data="x"></object>');
  assert.equal(out, '<p>hi</p>');
});

test('sanitize refuses javascript: URLs even when disguised', () => {
  for (const u of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'java\tscript:alert(1)', ' \u0001javascript:x', 'jav&#x09;ascript:x', 'vbscript:x', 'data:text/html;base64,AAAA']) {
    const out = sanitize(`<a href="${u}">x</a>`);
    assert.ok(!/href/.test(out), u);
  }
  assert.match(sanitize('<a href="https://ok.example/p?a=1&amp;b=2">x</a>'), /href="https:\/\/ok.example\/p\?a=1&amp;b=2"/);
  assert.match(sanitize('<a href="mailto:a@b.example">x</a>'), /mailto:a@b.example/);
});

test('safeUrl rules for images', () => {
  assert.equal(safeUrl('cid:logo', { image: true }), true);
  assert.equal(safeUrl('data:image/png;base64,AAAA', { image: true }), false);
  assert.equal(safeUrl('data:image/png;base64,AAAA', { image: true, allowDataImage: true }), true);
  assert.equal(safeUrl('data:image/svg+xml;base64,AAAA', { image: true, allowDataImage: true }), false);
  assert.equal(safeUrl('//evil.example/x'), false);
});

test('sanitize filters styles: unknown properties, expression and non-http url() go', () => {
  const out = sanitize('<div style="color: red; position: fixed; background: url(javascript:x); width: expression(alert(1)); margin: 0">a</div>');
  assert.equal(out, '<div style="color: red; margin: 0">a</div>');
});

test('sanitize unwraps unknown tags, keeps text, and hardens target=_blank', () => {
  assert.equal(sanitize('<blink>hi <b>there</b></blink>'), 'hi <b>there</b>');
  assert.match(sanitize('<a href="https://x.example" target="_top">a</a>'), /target="_blank" rel="noopener noreferrer"/);
});

test('sanitize keeps media and font-face in a style block but drops @import and bad urls', () => {
  const out = sanitize('<html><head><style>@import url(http://e/x.css); p{color:red} @media (max-width:600px){p{color:blue}} a{background:url(javascript:x)}</style></head><body><p>x</p></body></html>');
  assert.match(out, /p \{ color: red \}/);
  assert.match(out, /@media/);
  assert.ok(!/@import|javascript/.test(out));
});

test('sanitize drops conditional comments that carry active content, keeps harmless ones', () => {
  assert.match(sanitize('<!--[if mso]><table><tr><td>x</td></tr></table><![endif]-->'), /\[if mso\]/);
  assert.ok(!/if mso/.test(sanitize('<!--[if mso]><script>x</script><![endif]-->')));
  assert.ok(!/ordinary/.test(sanitize('<!-- ordinary -->')));
});

test('parser tolerates broken markup, decodes entities, caps depth', () => {
  assert.equal(serialize(parseHtml('<p>one<p>two')), '<p>one</p><p>two</p>');
  assert.equal(serialize(parseHtml('<ul><li>a<li>b</ul>')), '<ul><li>a</li><li>b</li></ul>');
  assert.equal(decodeEntities('&lt;&#65;&#x42;&amp;&nbsp;&bogus;&#0;'), '<AB& &bogus;�');
  assert.throws(() => parseHtml('<div>'.repeat(300)), EmailHtmlError);
  assert.throws(() => parseHtml('x'.repeat(2 * 1024 * 1024 + 1)), EmailHtmlError);
});

test('inlineCss applies specificity, order and important', () => {
  const html = '<style>p{color:red} .a{color:green} #i{color:blue} p{margin:1px} p.b{color:black !important} .a{color:pink}</style><p class="a" id="i">x</p><p class="b a">y</p>';
  const out = inlineCss(html).html;
  assert.match(out, /<p class="a" id="i" style="color: blue; margin: 1px">x<\/p>/);
  assert.match(out, /<p class="b a" style="color: black !important; margin: 1px">y<\/p>/);
  assert.ok(!/<style/.test(out));
});

test('inlineCss: own style attribute beats rules unless the rule is important', () => {
  const out = inlineCss('<style>p{color:red;margin:0} p{width:10px !important}</style><p style="color:blue;width:5px">x</p>').html;
  assert.match(out, /color: blue/);
  assert.match(out, /width: 10px !important/);
  assert.match(out, /margin: 0/);
});

test('inlineCss handles combinators and attribute selectors', () => {
  const html = '<style>div > p{color:red} table td{padding:2px} h1 + p{margin:0} a[href^="https"]{color:green} li:first-child{font-weight:bold}</style><div><p>a</p></div><table><tr><td>c</td></tr></table><h1>t</h1><p>after</p><a href="https://x">l</a><ul><li>1</li><li>2</li></ul>';
  const out = inlineCss(html).html;
  assert.match(out, /<div><p style="color: red">a<\/p><\/div>/);
  assert.match(out, /<td style="padding: 2px">/);
  assert.match(out, /<h1>t<\/h1><p style="margin: 0">after/);
  assert.match(out, /<a href="https:\/\/x" style="color: green">/);
  assert.match(out, /<li style="font-weight: bold">1<\/li><li>2/);
});

test('inlineCss retains media queries, hover rules and font-face; drops @import with a warning', () => {
  const r = inlineCss('<html><head><style>@import url(a.css); a:hover{color:red} @media (max-width:600px){.x{width:100%}} @font-face{font-family:F;src:url(f.woff)} p{color:red}</style></head><body><p>x</p></body></html>');
  assert.match(r.retainedCss, /@media/);
  assert.match(r.retainedCss, /a:hover/);
  assert.match(r.retainedCss, /@font-face/);
  assert.equal(r.warnings.length, 1);
  assert.match(r.html, /<head><style>.*@media.*<\/style><\/head>/s);
  assert.match(r.html, /<p style="color: red">/);
});

test('selector parsing and specificity', () => {
  assert.deepEqual(specificity(parseSelector('#a .b p')!), [1, 1, 1]);
  assert.deepEqual(specificity(parseSelector('a[href].x:first-child')!), [0, 3, 1]);
  assert.equal(parseSelector('a:hover'), undefined);
  assert.equal(parseSelector('p::before'), undefined);
  assert.equal(parseCss('p{color:red;;bad} a{}').rules.length, 1);
});

test('rewriteLinks rewrites http links only and honours data-no-track', () => {
  const html = '<a href="https://a.example/x">A</a><a href="mailto:x@y.example">M</a><a href="#top">T</a><a href="tel:+1">P</a><a data-no-track href="https://b.example">N</a>';
  const seen: string[] = [];
  const out = rewriteLinks(html, (u, c) => {
    seen.push(`${u}|${c.text}`);
    return `https://t.example/c?u=${encodeURIComponent(u)}`;
  });
  assert.deepEqual(seen, ['https://a.example/x|A']);
  assert.match(out, /href="https:\/\/t.example\/c\?u=https%3A%2F%2Fa.example%2Fx"/);
  assert.match(out, /href="mailto:x@y.example"/);
  assert.match(out, /href="https:\/\/b.example"/);
  assert.throws(() => rewriteLinks('<a href="https://a.example">x</a>', () => 'javascript:alert(1)'), EmailHtmlError);
});

test('misleadingLinks flags text that shows a different host', () => {
  const m = misleadingLinks('<a href="https://evil.example/x">www.bank.example</a><a href="https://www.bank.example/x">bank.example</a><a href="https://x.example">click</a>');
  assert.equal(m.length, 1);
  assert.equal(m[0]!.href, 'https://evil.example/x');
});

test('toText: headings, lists, links, images, breaks, hidden preheader', () => {
  const html = '<div style="display:none">preheader</div><h1>Hello</h1><p>Visit <a href="https://x.example/p">our site</a> now.<br>Bye</p><ul><li>one</li><li>two</li></ul><ol start="3"><li>c</li></ol><img src="a.png" alt="Logo"><hr><p><a href="https://y.example">https://y.example</a></p>';
  const t = toText(html);
  assert.ok(!t.includes('preheader'));
  assert.match(t, /^HELLO\n=====\n\nVisit our site \(https:\/\/x.example\/p\) now\.\nBye\n\n- one\n- two\n\n3\. c\n/);
  assert.match(t, /\[Logo\]/);
  assert.match(t, /----------------------------------------\n\nhttps:\/\/y.example\n$/);
});

test('toText: tables as rows, layout tables as paragraphs, wrapping at 78', () => {
  const data = toText('<table><tr><th>Item</th><th>Qty</th></tr><tr><td>Pen</td><td>2</td></tr></table>');
  assert.equal(data, 'Item | Qty\nPen | 2\n');
  const layout = toText('<table><tr><td>First</td></tr><tr><td>Second</td></tr></table>');
  assert.equal(layout, 'First\n\nSecond\n');
  const long = toText(`<p>${'word '.repeat(40)}</p>`);
  for (const l of long.split('\n')) assert.ok(l.length <= 78);
  assert.equal(wrapText('- ' + 'aa '.repeat(40).trim(), 30).split('\n')[1]!.startsWith('  '), true);
});

test('darkModeHints adds meta, color-scheme and an Outlook twin', () => {
  const out = darkModeHints('<html><head><title>t</title></head><body><p class="t">x</p></body></html>', { '.t': 'color: #eee; background-color: #111' });
  assert.match(out, /<meta name="color-scheme" content="light dark">/);
  assert.match(out, /@media \(prefers-color-scheme: dark\) \{ \.t \{ color: #eee !important; background-color: #111 !important \} \}/);
  assert.match(out, /\[data-ogsc\] \.t \{ color: #eee !important \}/);
  assert.match(out, /\[data-ogsb\] \.t \{ background-color: #111 !important \}/);
  assert.throws(() => darkModeHints('<p>x</p>', { 'a{}<script>': 'color:red' }), EmailHtmlError);
});

test('supportReport finds problems and orders by severity', () => {
  const html = '<html><head><style>.a{display:flex;color:var(--x)} .b{border-radius:4px}</style></head><body><div class="a"><img src="x.png"></div><form><input></form></body></html>';
  const r = supportReport(html);
  const names = r.map((f) => f.feature);
  assert.ok(names.includes('display: flex / grid'));
  assert.ok(names.includes('CSS variables (var())'));
  assert.ok(names.includes('<form> and form controls'));
  assert.ok(names.includes('image without alt text'));
  assert.ok(names.includes('no lang attribute on <html>'));
  assert.equal(r[0]!.severity, 'error');
  assert.deepEqual(r.map((f) => f.severity), [...r.map((f) => f.severity)].sort((a, b) => ['error', 'warning', 'info'].indexOf(a) - ['error', 'warning', 'info'].indexOf(b)));
});

test('supportReport warns before Gmail clips at 102 KB', () => {
  const big = `<table><tr><td>${'x'.repeat(103 * 1024)}</td></tr></table>`;
  assert.ok(supportReport(big).some((f) => f.severity === 'error' && /KB/.test(f.feature)));
  const near = `<table><tr><td>${'x'.repeat(95 * 1024)}</td></tr></table>`;
  assert.ok(supportReport(near).some((f) => f.severity === 'warning' && /KB/.test(f.feature)));
});

test('prepareEmail runs the whole pipeline and cannot be talked into script by the input', () => {
  const r = prepareEmail('<html lang="en"><head><style>p{color:red}</style><script>x()</script></head><body><table><tr><td><p onmouseover="x()">Hi <a href="https://a.example">link</a></p></td></tr></table></body></html>', {
    dark: { p: 'color:#fff' },
    rewrite: (u) => `https://t.example/?u=${encodeURIComponent(u)}`,
  });
  assert.ok(!/script|onmouseover/.test(r.html));
  assert.match(r.html, /<p style="color: red">/);
  assert.match(r.html, /prefers-color-scheme/);
  assert.match(r.html, /t\.example/);
  assert.match(r.text, /Hi link \(https:\/\/t\.example/);
});

// ---------------------------------------------------------------- hostile input: what must not survive

const ACTIVE = /<script|<\/style [^>]*>|javascript:|expression\s*\(|onerror|onload|http-equiv="refresh"/i;

test('sanitize: a style block cannot be closed early by a malformed end tag in a selector, value or at-rule', () => {
  for (const css of ['</style x><script>alert(1)</script>p{color:red}', 'p{color:red</style x><script>alert(1)</script>}', '@media x{ </style x><script>alert(1)</script> }', 'a[x="</style/><script>alert(1)</script>"]{color:red}']) {
    const out = sanitize(`<style>${css}</style><p>ok</p>`);
    assert.ok(!/<script|<\/style [^>]*>|<\/style\/>/i.test(out), out);
    assert.match(out, /<p>ok<\/p>/);
  }
  // legitimate rules beside the hostile one survive
  assert.match(sanitize('<style>p{color:red} q{width:1px</style x>}</style>'), /p \{ color: red \}/);
});

test('sanitize: CSS escapes cannot hide expression(), url() or javascript:', () => {
  for (const v of ['expr\\65 ssion(alert(1))', 'ex\\pression(alert(1))', 'u\\72l(//evil.example/x)', 'url(java\\73 cript:x)', '\\6a avascript:x', 'image-set("https://t.example/x.png" 1x)', 'src("https://t.example/x")']) {
    const out = sanitize(`<p style='width: ${v}; color: red'>x</p>`);
    assert.equal(out, '<p style="color: red">x</p>', v);
  }
  assert.equal(sanitize('<p style="background: url(https://ok.example/a.png); color:\\72ed">x</p>'), '<p style="background: url(https://ok.example/a.png); color: \\72ed">x</p>');
  assert.equal(sanitize('<p style="color: red}p{color:blue; margin: 0">x</p>'), '<p style="margin: 0">x</p>');
});

test('sanitize: meta may declare viewport, schemes and charset, never refresh or other headers', () => {
  assert.equal(sanitize('<meta name="viewport" http-equiv="refresh" content="0;url=https://evil.example">'), '<meta name="viewport" content="0;url=https://evil.example">');
  assert.equal(sanitize('<meta http-equiv="refresh" content="0;url=https://evil.example">'), '');
  assert.equal(sanitize('<meta http-equiv="Content-Type" content="text/html; charset=utf-8">'), '<meta http-equiv="Content-Type" content="text/html; charset=utf-8">');
  assert.equal(sanitize('<meta charset="utf-8">'), '<meta charset="utf-8">');
  assert.equal(sanitize('<meta name="description" content="x">'), '');
});

test('sanitize: conditional comments are kept only when harmless in every reading a browser has', () => {
  const bad = [
    '<div style="width:expression(alert(1))">x</div>',
    ' --!> <a href="&#106;avascript:alert(1)">x</a>',
    '<a href="java\tscript:alert(1)">x</a>',
    '<a href="jav&Tab;ascript:x">x</a>',
    '<a href="vbscript:x">x</a>',
    '<img src=x onerror\t=alert(1)>',
    '<svg><a href="https://x">x</a></svg>',
    '<base href="https://evil.example/">',
    '<meta http-equiv="refresh" content="0;url=https://evil.example">',
    '<style>@import url(https://evil.example/x.css);</style>',
    '<div style="behavior:url(x.htc)">x</div>',
    '<div style="width:expr\\65 ssion(1)">x</div>',
  ];
  for (const b of bad) assert.equal(sanitize(`<!--[if mso]>${b}<![endif]-->`), '', b);
  assert.equal(sanitize('<!--[if mso]><table><tr><td>x</td></tr></table><![endif]-->'), '<!--[if mso]><table><tr><td>x</td></tr></table><![endif]-->');
  assert.equal(sanitize('<!--[if !mso]><!--><p>x</p><!--<![endif]-->'), '<!--[if !mso]><!--><p>x</p>');
  assert.equal(sanitize('<!--[if mso]><b>unclosed'), '<!--[if mso]><b>unclosed-->');
});

test('safeUrl: protocol-relative forms with backslashes are refused, paths and anchors are not', () => {
  for (const u of ['//e.example', '/\\e.example', '\\\\e.example', '\\/e.example', '/\t/e.example', ' //e.example']) assert.equal(safeUrl(u), false, JSON.stringify(u));
  for (const u of ['/path', '/a/b?c=1', '?q=1', '#top', 'page.html', 'https://a.example', 'HTTP://a.example', 'mailto:a@b.example', 'tel:+1', 'cid:x']) assert.equal(safeUrl(u), true, u);
  for (const u of ['', ' ', 'ftp://x', 'file:///etc/passwd', 'javascript:x', 'data:text/html,x', 'sms:1']) assert.equal(safeUrl(u), false, u);
  assert.equal(safeUrl('cid:logo'), true);
  assert.equal(safeUrl('data:image/png;base64,AAAA', { allowDataImage: true }), false);
  assert.equal(safeUrl('data:image/png;base64,AAAA', { image: true, allowDataImage: true }), true);
  assert.equal(safeUrl('data:image/jpeg;base64,AA==', { image: true, allowDataImage: true }), true);
  assert.equal(safeUrl('data:image/png;base64,AAAA!', { image: true, allowDataImage: true }), false);
});

test('darkModeHints: nothing in a selector or declaration can leave the style block or add a rule', () => {
  for (const sel of ['a[x="</style><script>alert(1)</script>"]', 'p{}', 'p}', 'p\\3c']) assert.throws(() => darkModeHints('<p>x</p>', { [sel]: 'color:red' }), EmailHtmlError, sel);
  const out = darkModeHints('<p>x</p>', { p: 'color: red</style><script>alert(1)</script>', a: 'color: red} @import url(//e.example/x.css); b{color:blue', q: 'color: #fff; position: fixed; width: expression(1); background-color: #000' });
  assert.ok(!/<script|@import|expression|position|<\/style>.*<\/style>/s.test(out), out);
  assert.match(out, /q \{ color: #fff !important; background-color: #000 !important \}/);
  assert.equal((out.match(/<style>/g) ?? []).length, 1);
});

test('prepareEmail: hostile input stays inert end to end', () => {
  const r = prepareEmail('<html><head><meta http-equiv="refresh" content="0;url=https://e.example"><style></style x><script>alert(1)</script>p{color:red}</style></head><body><p style="width:expr\\65 ssion(1)" onclick="x()">Hi <a href="/\\e.example">l</a></p></body></html>', { dark: { p: 'color:#fff' } });
  assert.ok(!ACTIVE.test(r.html), r.html);
  assert.ok(!/href/.test(r.html));
});

// ---------------------------------------------------------------- parser and serialiser

test('decodeEntities: every named entity, numeric forms, and what stays as written', () => {
  const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', copy: '©', reg: '®', trade: '™', mdash: '—', ndash: '–', hellip: '…', euro: '€', pound: '£', yen: '¥', cent: '¢', laquo: '«', raquo: '»', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', bull: '•', middot: '·', deg: '°', times: '×', divide: '÷', eacute: 'é', egrave: 'è', agrave: 'à', aacute: 'á', uuml: 'ü', ouml: 'ö', auml: 'ä', szlig: 'ß', ntilde: 'ñ', ccedil: 'ç', zwnj: '‌', shy: '­' };
  for (const [k, v] of Object.entries(named)) assert.equal(decodeEntities(`&${k};`), v, k);
  assert.equal(decodeEntities('plain'), 'plain');
  assert.equal(decodeEntities('&#65;&#x41;&#X41;&#97;'), 'AAAa');
  assert.equal(decodeEntities('&#1114111;'), '\u{10ffff}');
  assert.equal(decodeEntities('&#1114112;'), '�');
  assert.equal(decodeEntities('&#xD800;&#xDFFF;'), '��');
  assert.equal(decodeEntities('&#xD7FF;&#xE000;'), '퟿');
  assert.equal(decodeEntities('&#0;'), '�');
  assert.equal(decodeEntities('&#1;'), '\u0001');
  assert.equal(decodeEntities('&#x1F600;'), '😀');
  assert.equal(decodeEntities('&#12345678;'), '&#12345678;');
  assert.equal(decodeEntities('&#x1234567;'), '&#x1234567;');
  assert.equal(decodeEntities('&AMP;'), '&AMP;');
  assert.equal(decodeEntities('&amp'), '&amp');
  assert.equal(decodeEntities('& amp;'), '& amp;');
  assert.equal(decodeEntities('&a;'), '&a;');
  assert.equal(decodeEntities('&abcdefghijkl;'), '&abcdefghijkl;');
  assert.equal(decodeEntities('&#xZZ;'), '&#xZZ;');
  assert.equal(decodeEntities('&amp;lt;'), '&lt;');
  assert.equal(decodeEntities('a &amp; b &lt; c'), 'a & b < c');
});

test('parseHtml and serialize: void and raw elements, attributes, comments, doctype, stray < and implied ends', () => {
  const rt = (h: string) => serialize(parseHtml(h));
  for (const v of ['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']) assert.equal(rt(`<${v} a="1">x`), `<${v} a="1">x`, v);
  assert.equal(rt('<br/><br />'), '<br><br>');
  assert.equal(rt('<div/>x'), '<div></div>x');
  assert.equal(rt('<p a=1 b=\'2\' c="3" d e= f>'), '<p a="1" b="2" c="3" d="" e="f"></p>');
  assert.equal(rt('<p A="1" a="2">'), '<p a="1"></p>');
  assert.equal(rt('<P CLASS="x">y</P>'), '<p class="x">y</p>');
  assert.equal(rt('<p title="a &amp; &quot;b&quot; &lt;c&gt;">'), '<p title="a &amp; &quot;b&quot; &lt;c&gt;"></p>');
  assert.equal(rt('<a href=x/y>l</a>'), '<a href="x/y">l</a>');
  assert.equal(rt('<a href=x>l</a>'), '<a href="x">l</a>');
  assert.equal(rt('<img src=a.png/>'), '<img src="a.png/">');
  assert.equal(rt('<p a = "1" >'), '<p a="1"></p>');
  assert.equal(rt('<p a="unterminated>text'), '<p a="unterminated&gt;text"></p>');
  assert.equal(rt('<p /a="1">'), '<p a="1"></p>');
  assert.equal(rt('<p "x>t'), '<p x="">t</p>');
  assert.equal(rt('1 < 2 and 3 > 2'), '1 &lt; 2 and 3 &gt; 2');
  assert.equal(rt('a <3 b'), 'a &lt;3 b');
  assert.equal(rt('a < b'), 'a &lt; b');
  assert.equal(rt('<!DOCTYPE html><p>x</p>'), '<p>x</p>');
  assert.equal(rt('<?xml version="1.0"?><p>x</p>'), '<p>x</p>');
  assert.equal(rt('<!DOCTYPE html'), '');
  assert.equal(rt('<!-- c --><p>x</p>'), '<!-- c --><p>x</p>');
  assert.equal(rt('<!-- unterminated'), '<!-- unterminated-->');
  assert.equal(rt('<!---->x'), '<!---->x');
  assert.equal(rt('a<!--b-->c<!--d-->e'), 'a<!--b-->c<!--d-->e');
  assert.equal(rt('</nothing>x'), 'x');
  assert.equal(rt('</p >x'), 'x');
  assert.equal(rt('<div><b>x</div>y'), '<div><b>x</b></div>y');
  assert.equal(rt('<div><b><i>x</b>y'), '<div><b><i>x</i></b>y</div>');
  assert.equal(rt('<b>x</i>y'), '<b>xy</b>');
  assert.equal(rt('<b>x</B>y'), '<b>x</b>y');
  assert.equal(rt('a&amp;b'), 'a&amp;b');
  assert.equal(rt('a&lt;b'), 'a&lt;b');
  assert.equal(rt('x&nbsp;y').replace(' ', ' '), 'x y');
  assert.equal(rt('<script>if (a<b && c>d) {}</script>'), '<script>if (a<b && c>d) {}</script>');
  assert.equal(rt('<STYLE>p>a{}</STYLE>'), '<style>p>a{}</style>');
  assert.equal(rt('<script>x</script >y'), '<script>x</script>y');
  assert.equal(rt('<script>unterminated <b>'), '<script>unterminated <b></script>');
  assert.equal(rt('<script></script>x'), '<script></script>x');
  assert.equal(rt('<script src=a />x'), '<script src="a"></script>x');
  assert.equal(rt('<style/>x'), '<style></style>x');
});

test('parseHtml: implied end tags for p, li, dt, dd, tr, td, th, option, thead, tbody, and block starts closing p', () => {
  const rt = (h: string) => serialize(parseHtml(h));
  assert.equal(rt('<p>a<div>b</div>'), '<p>a</p><div>b</div>');
  for (const b of ['table', 'ul', 'ol', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'pre', 'form', 'section']) assert.equal(rt(`<p>a<${b}>b`), `<p>a</p><${b}>b</${b}>`, b);
  assert.equal(rt('<p>a<hr>b'), '<p>a</p><hr>b');
  assert.equal(rt('<p>a<span>b<div>c'), '<p>a<span>b<div>c</div></span></p>');
  assert.equal(rt('<ul><li>a<li>b<li>c</ul>'), '<ul><li>a</li><li>b</li><li>c</li></ul>');
  assert.equal(rt('<dl><dt>a<dd>b<dt>c<dd>d</dl>'), '<dl><dt>a</dt><dd>b</dd><dt>c</dt><dd>d</dd></dl>');
  assert.equal(rt('<table><tr><td>a<td>b<tr><td>c</table>'), '<table><tr><td>a</td><td>b</td></tr><tr><td>c</td></tr></table>');
  assert.equal(rt('<table><tr><th>a<th>b<td>c</table>'), '<table><tr><th>a</th><th>b</th><td>c</td></tr></table>');
  assert.equal(rt('<table><thead><tr><td>a<tbody><tr><td>b<tfoot><tr><td>c</table>'), '<table><thead><tr><td>a</td></tr></thead><tbody><tr><td>b</td></tr></tbody><tfoot><tr><td>c</td></tr></tfoot></table>');
  assert.equal(rt('<select><option>a<option>b</select>'), '<select><option>a</option><option>b</option></select>');
  // a nested list's li does not close the outer li; a nested table's td does not close the outer td
  assert.equal(rt('<ul><li>a<ul><li>b</ul><li>c</ul>'), '<ul><li>a<ul><li>b</li></ul></li><li>c</li></ul>');
  assert.equal(rt('<table><tr><td>a<table><tr><td>b</table><td>c</table>'), '<table><tr><td>a<table><tr><td>b</td></tr></table></td><td>c</td></tr></table>');
  assert.equal(rt('<div><p>a<p>b</div>'), '<div><p>a</p><p>b</p></div>');
  assert.equal(rt('<p>a<p>b<p>c'), '<p>a</p><p>b</p><p>c</p>');
});

test('parseHtml limits: depth 200 allowed, 201 not; nodes capped; the tree knows its parents', () => {
  assert.doesNotThrow(() => parseHtml('<div>'.repeat(199)));
  assert.throws(() => parseHtml('<div>'.repeat(201)), /nested too deeply/);
  assert.doesNotThrow(() => parseHtml(`${'<div>'.repeat(150)}${'</div>'.repeat(150)}${'<div>'.repeat(150)}`));
  assert.doesNotThrow(() => parseHtml('x'.repeat(2 * 1024 * 1024)));
  assert.throws(() => parseHtml('<br>'.repeat(200_001)), /too many nodes/);
  assert.doesNotThrow(() => parseHtml('<br>'.repeat(50_000)));
  const root = parseHtml('<div id="a"><p>t</p><!--c--></div>');
  assert.equal(root.tag, '#root');
  assert.equal(root.parent, undefined);
  const div = root.children[0]!;
  assert.equal(div.kind, 'el');
  assert.equal(div.parent, root);
  if (div.kind === 'el') {
    assert.equal(div.attrs.get('id'), 'a');
    assert.equal(div.children.length, 2);
    assert.equal(div.children[1]!.kind, 'comment');
    assert.equal(div.children[1]!.parent, div);
    const p = div.children[0]!;
    if (p.kind === 'el') assert.equal(p.children[0]!.parent, p);
  }
  assert.equal(serialize(parseHtml('a<b>c</b>d')), 'a<b>c</b>d');
  assert.equal(parseHtml('ab').children.length, 1);
  assert.equal(parseHtml('a&amp;b<br>c').children.length, 3);
  assert.equal(parseHtml('').children.length, 0);
});

// ---------------------------------------------------------------- CSS

test('parseCss and parseDeclarations: shapes, quotes, comments, important, at-rules', () => {
  const d = (s: string) => parseDeclarations(s).map((x) => `${x.prop}=${x.value}${x.important ? '!' : ''}`);
  assert.deepEqual(d('color: red; margin:0 auto'), ['color=red', 'margin=0 auto']);
  assert.deepEqual(d('COLOR: Red'), ['color=Red']);
  assert.deepEqual(d('color:red !important'), ['color=red!']);
  assert.deepEqual(d('color:red!IMPORTANT'), ['color=red!']);
  assert.deepEqual(d('color:red ! important ;'), ['color=red!']);
  assert.deepEqual(d('color:red; ; ;'), ['color=red']);
  assert.deepEqual(d(': red; color'), []);
  assert.deepEqual(d('color:; width: 1px'), ['width=1px']);
  assert.deepEqual(d('/* c */ color: /* x */ red'), ['color=red']);
  assert.deepEqual(d('background: url(data:image/png;base64,AAA=); color: red'), ['background=url(data:image/png;base64,AAA=)', 'color=red']);
  assert.deepEqual(d('font-family: "a;b", c; color: red'), ['font-family="a;b", c', 'color=red']);
  assert.deepEqual(d("content: 'a;b'; color: red"), ["content='a;b'", 'color=red']);
  assert.deepEqual(d('content: "a\\";b"; color: red'), ['content="a\\";b"', 'color=red']);
  assert.deepEqual(d('--my-var: 1; color: red'), ['--my-var=1', 'color=red']);
  assert.deepEqual(d('-webkit-text-size-adjust: 100%'), ['-webkit-text-size-adjust=100%']);
  assert.deepEqual(d('a b: c; d1: e; color: red'), ['color=red']);
  assert.deepEqual(d('color:a:b'), ['color=a:b']);
  assert.deepEqual(d('width: calc(1px + (2px; 3px)); color: red'), ['width=calc(1px + (2px; 3px))', 'color=red']);
  const s = parseCss('/* c */ p, q { color: red } @import url(a.css); @media (x) { p { color: blue } } @font-face { font-family: F } @charset "x"; a { }');
  assert.deepEqual(s.rules.map((r) => [r.selector, r.order, r.decls.length]), [['p', 0, 1], ['q', 1, 1]]);
  assert.deepEqual(s.dropped, ['@import url(a.css);']);
  assert.deepEqual(s.kept, ['@media (x) { p { color: blue } }', '@font-face { font-family: F }', '@charset "x";']);
  assert.deepEqual(parseCss('p{color:red} q{width:1px}').rules.map((r) => r.order), [0, 1]);
  assert.deepEqual(parseCss('a[href="x,y"], b { color: red }').rules.map((r) => r.selector), ['a[href="x,y"]', 'b']);
  assert.deepEqual(parseCss('p { content: "}" ; color: red }').rules[0]!.decls.map((x) => x.prop), ['content', 'color']);
  assert.deepEqual(parseCss('@media a { p { x: "}" } } q { color: red }').rules.map((r) => r.selector), ['q']);
  assert.deepEqual(parseCss('p { color: red').rules.length, 1);
  assert.deepEqual(parseCss('garbage with no braces').rules, []);
  assert.deepEqual(parseCss('@media x { p { color: red } ').kept.length, 1);
  assert.deepEqual(parseCss('@import url(a)').dropped, ['@import url(a)']);
  assert.deepEqual(parseCss('@IMPORT url(a);').dropped, ['@IMPORT url(a);']);
  assert.deepEqual(parseCss('@namespace x; p { color: red }').kept, ['@namespace x;']);
  assert.throws(() => parseCss('p{color:red}'.repeat(20_001)), /too many CSS rules/);
  assert.doesNotThrow(() => parseCss('p{color:red}'.repeat(20_000)));
});

test('parseSelector: structure, combinators, attribute operators, pseudos, refusals', () => {
  const shape = (s: string) => parseSelector(s)!.map((c) => `${c.comb || '^'}${c.sel.tag ?? '*'}${c.sel.id ? `#${c.sel.id}` : ''}${c.sel.classes.map((x) => `.${x}`).join('')}${c.sel.attrs.map((a) => `[${a.name}${a.op}${a.value}]`).join('')}${c.sel.pseudos.map((x) => `:${x}`).join('')}`);
  assert.deepEqual(shape('P'), ['^p']);
  assert.deepEqual(shape('*'), ['^*']);
  assert.deepEqual(shape('.a.b#c'), ['^*#c.a.b']);
  assert.deepEqual(shape('div p'), ['^div', ' p']);
  assert.deepEqual(shape('div>p'), ['^div', '>p']);
  assert.deepEqual(shape('div > p'), ['^div', '>p']);
  assert.deepEqual(shape('a + b ~ c'), ['^a', '+b', '~c']);
  assert.deepEqual(shape('  p  '), ['^p']);
  assert.deepEqual(shape('a[href]'), ['^a[href]']);
  assert.deepEqual(shape('a[href="x y"]'), ['^a[href=x y]']);
  assert.deepEqual(shape("a[href='x']"), ['^a[href=x]']);
  assert.deepEqual(shape('a[href=x]'), ['^a[href=x]']);
  for (const op of ['=', '~=', '|=', '^=', '$=', '*=']) assert.deepEqual(shape(`a[data-x${op}"v"]`), [`^a[data-x${op}v]`], op);
  assert.deepEqual(shape('A[HREF]'), ['^a[href]']);
  assert.deepEqual(shape('li:first-child'), ['^li:first-child']);
  assert.deepEqual(shape('li:LAST-CHILD'), ['^li:last-child']);
  assert.deepEqual(shape('li:first-child:last-child'), ['^li:first-child:last-child']);
  for (const bad of ['', '   ', 'a:hover', 'a:focus', 'a:active', 'a:visited', 'a:link', 'p::before', 'p:before', 'p:after', 'input:checked', 'input:disabled', 'p:target', 'li:nth-child(2)', 'p:not(.a)', 'p:is(a)', 'p:where(a)', 'p:has(a)', 'p:unknown', 'a >', '> a', 'a +', 'p[', 'p[x=', '!', 'a, b', '1a', 'a$b'])
    assert.equal(parseSelector(bad), undefined, JSON.stringify(bad));
  assert.deepEqual(specificity(parseSelector('*')!), [0, 0, 0]);
  assert.deepEqual(specificity(parseSelector('ul li.a#b[x]:first-child')!), [1, 3, 2]);
  assert.deepEqual(specificity(parseSelector('#a #b')!), [2, 0, 0]);
});

test('inlineCss: attribute operators, sibling and child combinators, pseudos, first/last, removeClasses, extraCss, keep', () => {
  const run = (css: string, body: string, o = {}) => inlineCss(`<style>${css}</style>${body}`, o).html;
  assert.equal(run('a[x="1"]{c:d}', '<a x="1">1</a><a x="2">2</a><a>3</a>').replace(/c: d/g, 'C'), '<a x="1" style="C">1</a><a x="2">2</a><a>3</a>');
  const ops: [string, string, boolean][] = [['=', 'abc', true], ['=', 'abcd', false], ['~=', 'x abc y', true], ['~=', 'xabc', false], ['^=', 'abcd', true], ['^=', 'xabc', false], ['$=', 'xabc', true], ['$=', 'abcx', false], ['*=', 'xabcx', true], ['*=', 'xyz', false], ['|=', 'abc-d', true], ['|=', 'abc', true], ['|=', 'abcd', false]];
  for (const [op, val, hit] of ops) assert.equal(run(`a[x${op}"abc"]{color:red}`, `<a x="${val}">t</a>`).includes('style="color: red"'), hit, `${op} ${val}`);
  assert.equal(run('a[x]{color:red}', '<a x="">t</a>').includes('color: red'), true);
  assert.equal(run('a[y]{color:red}', '<a x="">t</a>').includes('color: red'), false);
  assert.equal(run('p{color:red}', '<div><p>a</p></div>'), '<div><p style="color: red">a</p></div>');
  assert.equal(run('div p{color:red}', '<div><span><p>a</p></span></div><p>b</p>'), '<div><span><p style="color: red">a</p></span></div><p>b</p>');
  assert.equal(run('div > p{color:red}', '<div><span><p>a</p></span><p>b</p></div><p>c</p>'), '<div><span><p>a</p></span><p style="color: red">b</p></div><p>c</p>');
  assert.equal(run('h1 + p{color:red}', '<h1>t</h1><p>a</p><p>b</p>'), '<h1>t</h1><p style="color: red">a</p><p>b</p>');
  assert.equal(run('h1 + p{color:red}', '<p>a</p><h1>t</h1>'), '<p>a</p><h1>t</h1>');
  assert.equal(run('h1 ~ p{color:red}', '<p>a</p><h1>t</h1><b>x</b><p>b</p><p>c</p>'), '<p>a</p><h1>t</h1><b>x</b><p style="color: red">b</p><p style="color: red">c</p>');
  assert.equal(run('li:first-child{color:red}', '<ul><li>a</li><li>b</li></ul>'), '<ul><li style="color: red">a</li><li>b</li></ul>');
  assert.equal(run('li:last-child{color:red}', '<ul><li>a</li><li>b</li></ul>'), '<ul><li>a</li><li style="color: red">b</li></ul>');
  assert.equal(run('li:first-child:last-child{color:red}', '<ul><li>a</li></ul><ol><li>a</li><li>b</li></ol>'), '<ul><li style="color: red">a</li></ul><ol><li>a</li><li>b</li></ol>');
  assert.equal(run('li:first-child{color:red}', '<ul>text<li>a</li></ul>'), '<ul>text<li style="color: red">a</li></ul>');
  assert.equal(run('*{margin:0}', '<p>a</p>'), '<p style="margin: 0">a</p>');
  assert.equal(run('.a.b{color:red}', '<p class="a">1</p><p class="a b">2</p><p class="b  a">3</p>'), '<p class="a">1</p><p class="a b" style="color: red">2</p><p class="b  a" style="color: red">3</p>');
  assert.equal(run('.a{color:red}', '<p class="ab">1</p><p class="b a">2</p><p>3</p>'), '<p class="ab">1</p><p class="b a" style="color: red">2</p><p>3</p>');
  assert.equal(run('#a{color:red}', '<p id="a">1</p><p id="ab">2</p>'), '<p id="a" style="color: red">1</p><p id="ab">2</p>');
  assert.equal(run('p.a{color:red}', '<p class="a">1</p><div class="a">2</div>'), '<p class="a" style="color: red">1</p><div class="a">2</div>');
  assert.equal(run('p{color:red}', '<p class="a">1</p>', { removeClasses: true }), '<p style="color: red">1</p>');
  assert.equal(run('p{color:red}', '<p class="a">1</p>', { removeClasses: false }), '<p class="a" style="color: red">1</p>');
  assert.equal(run('p{color:red}', '<div class="a"><p>1</p></div>', { removeClasses: true }), '<div class="a"><p style="color: red">1</p></div>');
  assert.equal(inlineCss('<p>x</p>', { extraCss: 'p{color:red}' }).html, '<p style="color: red">x</p>');
  assert.equal(inlineCss('<style>p{color:blue}</style><p>x</p>', { extraCss: 'p{color:red}' }).html, '<p style="color: blue">x</p>');
  assert.equal(inlineCss('<p style="color:red">x</p>').html, '<p style="color: red">x</p>');
  assert.equal(inlineCss('<p>x</p>').html, '<p>x</p>');
  assert.equal(inlineCss('<head><title>t</title><meta charset="utf-8"></head><p>x</p>', { extraCss: 'p, title, meta{color:red}' }).html, '<head><title>t</title><meta charset="utf-8"></head><p style="color: red">x</p>');
  const kept = inlineCss('<html><head><style>a:hover{color:red}</style></head><body><a>x</a></body></html>', { keep: false });
  assert.equal(kept.html, '<html><head></head><body><a>x</a></body></html>');
  assert.equal(kept.retainedCss, 'a:hover { color: red }');
  assert.equal(inlineCss('<html><head><style>a:hover{color:red}</style></head><body><a>x</a></body></html>').html, '<html><head><style>a:hover { color: red }</style></head><body><a>x</a></body></html>');
  assert.equal(inlineCss('<html><head></head><p>x</p><style>a:hover{color:red}</style></html>').html, '<html><head><style>a:hover { color: red }</style></head><p>x</p></html>');
  assert.equal(inlineCss('<html><head lang="en"><style>a:hover{color:red}</style></head></html>', { }).html, '<html><head lang="en"><style>a:hover { color: red }</style></head></html>');
  assert.equal(inlineCss('<html><body><style>a:hover{color:red}</style></body></html>').html, '<html><head><style>a:hover { color: red }</style></head><body></body></html>');
  assert.equal(inlineCss('<style>a:hover{color:red}</style><p>x</p>').html, '<style>a:hover { color: red }</style><p>x</p>');
  assert.equal(inlineCss('<style>@media (x){a{color:red}}</style><p>x</p>').retainedCss, '@media (x){a{color:red}}');
  assert.equal(inlineCss('<style>a:hover{color:red}</style><style>p::before{x:y} @font-face{font-family:F}</style>').retainedCss, '@font-face{font-family:F}\na:hover { color: red }\np::before { x: y }');
  assert.equal(inlineCss('<style>@import "x.css"; p{color:red}</style><p>a</p>').warnings[0], '@import "x.css"; was dropped: email clients do not fetch stylesheets');
  assert.deepEqual(inlineCss('<style>p{color:red}</style><p>a</p>').warnings, []);
});

test('inlineCss precedence in detail', () => {
  const run = (css: string, body: string) => inlineCss(`<style>${css}</style>${body}`).html;
  assert.equal(run('p{color:red} p{color:blue}', '<p>x</p>'), '<p style="color: blue">x</p>');
  assert.equal(run('p{color:red !important} p{color:blue}', '<p>x</p>'), '<p style="color: red !important">x</p>');
  assert.equal(run('p{color:red} .a{color:blue}', '<p class="a">x</p>'), '<p class="a" style="color: blue">x</p>');
  assert.equal(run('.a{color:red} p{color:blue}', '<p class="a">x</p>'), '<p class="a" style="color: red">x</p>');
  assert.equal(run('#i{color:red} .a.b.c{color:blue}', '<p id="i" class="a b c">x</p>'), '<p id="i" class="a b c" style="color: red">x</p>');
  assert.equal(run('div p{color:red} p{color:blue}', '<div><p>x</p></div>'), '<div><p style="color: red">x</p></div>');
  assert.equal(run('p{color:red}', '<p style="color:blue">x</p>'), '<p style="color: blue">x</p>');
  assert.equal(run('p{color:red !important}', '<p style="color:blue">x</p>'), '<p style="color: red !important">x</p>');
  assert.equal(run('p{color:red}', '<p style="color:blue !important">x</p>'), '<p style="color: blue !important">x</p>');
  assert.equal(run('p{color:red !important}', '<p style="color:blue !important">x</p>'), '<p style="color: blue !important">x</p>');
  assert.equal(run('p{color:red}', '<p style="margin:0;color:blue;margin:1px">x</p>'), '<p style="color: blue; margin: 1px">x</p>');
  assert.equal(run('a{x:1} b{y:2}', '<a>1</a><b>2</b><i>3</i>'), '<a style="x: 1">1</a><b style="y: 2">2</b><i>3</i>');
  assert.equal(run('p{color:red;color:blue}', '<p>x</p>'), '<p style="color: blue">x</p>');
  assert.equal(run('p{color:red}', '<script>var a</script><p>x</p>'), '<script>var a</script><p style="color: red">x</p>');
  assert.equal(run('p, q{color:red}', '<p>1</p><q>2</q>'), '<p style="color: red">1</p><q style="color: red">2</q>');
});

// ---------------------------------------------------------------- sanitiser tables

test('sanitize: every allowed tag survives, every dropped container loses its content, unknown tags unwrap', () => {
  const allowed = 'a abbr b blockquote body br caption center code col colgroup dd div dl dt em font h1 h2 h3 h4 h5 h6 head hr html i img li meta ol p pre s small span strike strong style sub sup table tbody td tfoot th thead title tr u ul'.split(' ');
  for (const t of allowed) {
    if (t === 'style' || t === 'meta') continue;
    const out = sanitize(`<${t}>x</${t}>`);
    assert.ok(out.startsWith(`<${t}>`), `${t}: ${out}`);
  }
  for (const t of ['script', 'iframe', 'object', 'applet', 'noscript', 'template', 'frame', 'frameset', 'svg', 'math', 'audio', 'video', 'canvas', 'form', 'select', 'textarea', 'button']) assert.equal(sanitize(`a<${t}>secret<b>x</b></${t}>z`), 'az', t);
  assert.equal(sanitize('a<embed src="x">secret</embed>z'), 'asecretz');
  assert.equal(sanitize('a<link rel="stylesheet" href="https://e.example/x.css">z'), 'az');
  assert.equal(sanitize('a<base href="https://e.example/">z'), 'az');
  assert.equal(sanitize('a<input name="x">z'), 'az');
  for (const t of ['section', 'nav', 'article', 'figure', 'label', 'marquee', 'blink', 'xmp', 'big', 'tt', 'del', 'ins', 'mark', 'header', 'footer', 'main', 'aside', 'details', 'summary', 'dialog', 'picture', 'source', 'o:p', 'center2', 'h7'])
    assert.equal(sanitize(`<${t}>in <b>x</b></${t}>`), 'in <b>x</b>', t);
  assert.equal(sanitize('<blink><marquee>a<b>b</b></marquee>c</blink>d'), 'a<b>b</b>cd');
  assert.equal(sanitize('<custom-el onclick="x()" style="color:red">t</custom-el>'), 't');
  assert.equal(sanitize('<x>1<script>bad</script>2</x>'), '12');
  assert.equal(sanitize('<p>a</p><x><p>b</p></x><p>c</p>'), '<p>a</p><p>b</p><p>c</p>');
  assert.equal(sanitize('<blink>t</blink>', { extraTags: ['blink'] }), '<blink>t</blink>');
  assert.equal(sanitize('<script>x</script>', { extraTags: ['script'] }), '');
  assert.equal(sanitize('<iframe></iframe>', { extraTags: ['iframe'] }), '');
  assert.equal(sanitize('<form>x</form>', { extraTags: ['form'] }), '');
  assert.equal(sanitize('<link href="x">', { extraTags: ['link'] }), '');
  assert.equal(sanitize('<base href="x">', { extraTags: ['base'] }), '');
});

test('sanitize: attribute allow-list per tag, and the URL, style and target rules', () => {
  const g = ['style="color: red"', 'class="c"', 'id="i"', 'title="t"', 'lang="en"', 'dir="ltr"', 'align="left"', 'valign="top"', 'bgcolor="#fff"', 'width="1"', 'height="2"', 'role="r"', 'aria-label="l"', 'aria-hidden="true"', 'data-no-track="x"'];
  assert.equal(sanitize(`<span ${g.join(' ')}>x</span>`), `<span ${g.join(' ')}>x</span>`);
  const bad = ['onclick="x"', 'onerror="x"', 'ONLOAD="x"', 'onmouseover="x"', 'formaction="x"', 'srcdoc="x"', 'href="https://a.example"', 'src="a.png"', 'xlink:href="x"', 'data-x="1"', 'contenteditable="true"', 'tabindex="0"', 'name="n"', 'target="_blank"', 'colspan="2"', 'background="a.png"', 'border="1"', 'size="3"', 'color="red"'];
  assert.equal(sanitize(`<span ${bad.join(' ')}>x</span>`), '<span>x</span>');
  const per: [string, string][] = [['a', 'href="https://a.example" target="_blank" name="n" rel="nofollow"'], ['img', 'src="a.png" alt="a" width="1" height="2" border="0"'], ['table', 'border="1" cellpadding="2" cellspacing="3" background="https://a.example/b.png"'], ['td', 'colspan="2" rowspan="3" background="https://a.example/b.png" nowrap="nowrap"'], ['th', 'colspan="2" rowspan="3" nowrap="nowrap"'], ['col', 'span="2"'], ['colgroup', 'span="2"'], ['font', 'color="red" face="Arial" size="3"'], ['ol', 'start="3" type="a"']];
  for (const [t, attrs] of per) {
    const out = sanitize(`<${t} ${attrs}>x</${t}>`);
    for (const a of attrs.match(/[a-z]+(?==)/g)!) assert.ok(new RegExp(`\\b${a}=`).test(out), `${t} keeps ${a}: ${out}`);
  }
  assert.equal(sanitize('<td href="https://a.example" span="2" start="1" color="red">x</td>'), '<td>x</td>');
  assert.equal(sanitize('<th background="https://a.example/b.png">x</th>'), '<th>x</th>');
  assert.equal(sanitize('<p background="https://a.example/b.png" colspan="1">x</p>'), '<p>x</p>');
  assert.equal(sanitize('<img href="https://a.example" alt="x">'), '<img alt="x">');
  assert.equal(sanitize('<a src="a.png" alt="x" href="#t">x</a>'), '<a href="#t">x</a>');
  assert.equal(sanitize('<a href="https://a.example" target="_self">x</a>'), '<a href="https://a.example" target="_blank" rel="noopener noreferrer">x</a>');
  assert.equal(sanitize('<a href="https://a.example" rel="nofollow">x</a>'), '<a href="https://a.example" rel="nofollow">x</a>');
  assert.equal(sanitize('<a href="https://a.example" target="_blank" rel="opener">x</a>'), '<a href="https://a.example" target="_blank" rel="noopener noreferrer">x</a>');
  assert.equal(sanitize('<a href="javascript:x" target="_blank">x</a>'), '<a target="_blank" rel="noopener noreferrer">x</a>');
  assert.equal(sanitize('<img src="javascript:x" alt="a">'), '<img alt="a">');
  assert.equal(sanitize('<img src="https://a.example/p.png">'), '<img src="https://a.example/p.png">');
  assert.equal(sanitize('<img src="cid:logo">'), '<img src="cid:logo">');
  assert.equal(sanitize('<img src="data:image/png;base64,AAAA">'), '<img>');
  assert.equal(sanitize('<img src="data:image/png;base64,AAAA">', { allowDataImages: true }), '<img src="data:image/png;base64,AAAA">');
  assert.equal(sanitize('<img src="data:image/png;base64,AAAA">', { allowDataImages: false }), '<img>');
  assert.equal(sanitize('<a href="data:image/png;base64,AAAA">x</a>', { allowDataImages: true }), '<a>x</a>');
  assert.equal(sanitize('<table background="javascript:x"></table>'), '<table></table>');
  assert.equal(sanitize('<td background="https://a.example/b.png">x</td>'), '<td background="https://a.example/b.png">x</td>');
  assert.equal(sanitize('<p style="">x</p>'), '<p>x</p>');
  assert.equal(sanitize('<p style="position:fixed">x</p>'), '<p>x</p>');
  assert.equal(sanitize('<p style="color:red">x</p>'), '<p style="color: red">x</p>');
  assert.equal(sanitize('<p style="color:red !important">x</p>'), '<p style="color: red !important">x</p>');
});

test('sanitize: every safe CSS property passes and common unsafe ones do not', () => {
  const safe = 'azimuth background background-color background-image background-position background-repeat background-size border border-bottom border-collapse border-color border-left border-radius border-right border-spacing border-style border-top border-width box-sizing clear color direction display float font font-family font-size font-style font-variant font-weight height letter-spacing line-height list-style list-style-type margin margin-bottom margin-left margin-right margin-top max-height max-width min-height min-width mso-hide mso-line-height-rule mso-table-lspace mso-table-rspace opacity outline overflow padding padding-bottom padding-left padding-right padding-top table-layout text-align text-decoration text-indent text-overflow text-shadow text-transform vertical-align visibility white-space width word-break word-spacing word-wrap -webkit-text-size-adjust -ms-text-size-adjust'.split(' ');
  for (const p of safe) assert.equal(sanitize(`<p style="${p}: 1">x</p>`), `<p style="${p}: 1">x</p>`, p);
  for (const p of ['position', 'z-index', 'top', 'left', 'right', 'bottom', 'behavior', '-moz-binding', 'content', 'cursor', 'transform', 'animation', 'filter', 'pointer-events', 'zoom', 'expression', '--x']) assert.equal(sanitize(`<p style="${p}: 1">x</p>`), '<p>x</p>', p);
  assert.equal(sanitize('<p style="background: url(https://a.example/x.png)">x</p>'), '<p style="background: url(https://a.example/x.png)">x</p>');
  assert.equal(sanitize('<p style="background: url(\'https://a.example/x.png\')">x</p>'), '<p style="background: url(\'https://a.example/x.png\')">x</p>');
  assert.equal(sanitize('<p style="background: url( cid:x )">x</p>'), '<p style="background: url( cid:x )">x</p>');
  assert.equal(sanitize('<p style="background: URL(HTTPS://a.example/x.png)">x</p>'), '<p style="background: URL(HTTPS://a.example/x.png)">x</p>');
  assert.equal(sanitize('<p style="background: url(https://a.example/x.png), url(http://b.example/y.png)">x</p>'), '<p style="background: url(https://a.example/x.png), url(http://b.example/y.png)">x</p>');
  for (const u of ['data:image/png;base64,AAAA', 'ftp://a.example/x', '//a.example/x', '/x.png', 'x.png', 'javascript:x', 'vbscript:x', 'file:///x']) assert.equal(sanitize(`<p style="background: url(${u})">x</p>`), '<p>x</p>', u);
  assert.equal(sanitize('<p style="background: url(https://a.example/x.png), url(x.png)">x</p>'), '<p>x</p>');
  for (const v of ['expression(1)', 'EXPRESSION (1)', 'javascript:x', 'JAVASCRIPT:x', 'vbscript:x', 'behavior: url(x)', '-moz-binding: x', '@import x']) assert.equal(sanitize(`<p style="color: ${v}">x</p>`), '<p>x</p>', v);
  assert.equal(sanitize('<p style="color:red;position:fixed;margin:0">x</p>'), '<p style="color: red; margin: 0">x</p>');
});

test('sanitize: style blocks keep clean rules, media and font-face, and nothing else', () => {
  assert.equal(sanitize('<style>p{color:red}</style>'), '<style>p { color: red }</style>');
  assert.equal(sanitize('<style>p{color:red} q{position:fixed}</style>'), '<style>p { color: red }</style>');
  assert.equal(sanitize('<style>q{position:fixed}</style>'), '');
  assert.equal(sanitize('<style></style>'), '');
  assert.equal(sanitize('<style>p{color:red} q{width:1px}</style>'), '<style>p { color: red }\nq { width: 1px }</style>');
  assert.equal(sanitize('<style>@media (max-width:600px){p{color:red}}</style>'), '<style>@media (max-width:600px){p{color:red}}</style>');
  assert.equal(sanitize('<style>@MEDIA screen{p{color:red}}</style>'), '<style>@MEDIA screen{p{color:red}}</style>');
  assert.equal(sanitize('<style>@font-face{font-family:F;src:url(https://a.example/f.woff)}</style>'), '<style>@font-face{font-family:F;src:url(https://a.example/f.woff)}</style>');
  assert.equal(sanitize('<style>@font-face{font-family:F;src:url(cid:f)}</style>'), '<style>@font-face{font-family:F;src:url(cid:f)}</style>');
  for (const k of ['@font-face{src:url(//a.example/f.woff)}', '@font-face{src:url("data:x")}', "@font-face{src:url('/f')}", '@media x{p{width:expression(1)}}', '@media x{p{background:url(javascript:x)}}', '@media x{@import "a"}', '@keyframes a{from{x:y}}', '@charset "x";', '@namespace x;', '@page{x:y}', '@supports (a:b){p{c:d}}', '@media x{p{background:url(x.png)}}'])
    assert.equal(sanitize(`<style>${k}</style>`), '', k);
  assert.equal(sanitize('<style>@import url(a.css); p{color:red}</style>'), '<style>p { color: red }</style>');
  assert.equal(sanitize('<style>p{color:red}</style><p>x</p>'), '<style>p { color: red }</style><p>x</p>');
  assert.equal(sanitize('<head><style>p{color:red}</style></head><body><style>q{color:blue}</style></body>'), '<head><style>p { color: red }</style></head><body><style>q { color: blue }</style></body>');
  assert.equal(sanitize('<style>a:hover{color:red}</style>'), '<style>a:hover { color: red }</style>');
  assert.equal(sanitize('<style>a, b{color:red}</style>'), '<style>a { color: red }\nb { color: red }</style>');
});

test('sanitize: comments, whitespace, html/head/body structure and meta rules', () => {
  assert.equal(sanitize('<!-- plain -->x'), 'x');
  assert.equal(sanitize('<!--[if mso]><p>x</p><![endif]-->'), '<!--[if mso]><p>x</p><![endif]-->');
  assert.equal(sanitize('<!--[if (gte mso 9)|(IE)]><p>x</p><![endif]-->'), '<!--[if (gte mso 9)|(IE)]><p>x</p><![endif]-->');
  assert.equal(sanitize('<!--[ifmso]>x'), '');
  assert.equal(sanitize('<!-- [if mso]>x-->'), '');
  assert.equal(sanitize('<!--[if mso>x-->'), '');
  for (const body of ['<script>x</script>', '<SCRIPT>x</SCRIPT>', '<iframe src="x">', '<object data="x">', '<embed src="x">', '<form>', '<link href="x">', '<img onerror=x>', '<p onclick = "x">', '<a href="javascript:x">', '<a href="JavaScript:x">'])
    assert.equal(sanitize(`<!--[if mso]>${body}<![endif]-->`), '', body);
  assert.equal(sanitize('<!--[if mso]><p style="color:red">x</p><![endif]-->'), '<!--[if mso]><p style="color:red">x</p><![endif]-->');
  assert.equal(sanitize('<!--[if mso]>online<![endif]-->'), '<!--[if mso]>online<![endif]-->');
  assert.equal(sanitize('<!--[if mso]>a journal on mso<![endif]-->'), '<!--[if mso]>a journal on mso<![endif]-->');
  assert.equal(sanitize('<html lang="en"><head><title>T</title></head><body bgcolor="#fff" onload="x()"><p>x</p></body></html>'), '<html lang="en"><head><title>T</title></head><body bgcolor="#fff"><p>x</p></body></html>');
  assert.equal(sanitize('<meta name="viewport" content="width=device-width">'), '<meta name="viewport" content="width=device-width">');
  for (const n of ['viewport', 'color-scheme', 'supported-color-schemes', 'x-apple-disable-message-reformatting', 'format-detection', 'VIEWPORT']) assert.equal(sanitize(`<meta name="${n}" content="c">`), `<meta name="${n}" content="c">`, n);
  for (const n of ['description', 'keywords', 'refresh', 'robots', 'author']) assert.equal(sanitize(`<meta name="${n}" content="c">`), '', n);
  assert.equal(sanitize('<meta content="c">'), '');
  assert.equal(sanitize('<meta charset="utf-8">'), '<meta charset="utf-8">');
  assert.equal(sanitize('<meta http-equiv="Content-Type" content="text/html">'), '<meta http-equiv="Content-Type" content="text/html">');
  assert.equal(sanitize('<meta http-equiv="content-type" content="text/html">'), '<meta http-equiv="content-type" content="text/html">');
  assert.equal(sanitize('<meta http-equiv="X-UA-Compatible" content="IE=edge">'), '');
  assert.equal(sanitize('<meta name="viewport" onload="x" content="c">'), '<meta name="viewport" content="c">');
  assert.equal(sanitize('text &amp; <b>bold</b> &lt;tag&gt; "q"'), 'text &amp; <b>bold</b> &lt;tag&gt; "q"');
  assert.equal(sanitize('<p>a<p>b'), '<p>a</p><p>b</p>');
  assert.equal(sanitize(''), '');
  assert.equal(sanitize('plain'), 'plain');
});

// ---------------------------------------------------------------- links

test('rewriteLinks: which links are passed on, how the visible text is given, and what is refused', () => {
  const seen: string[] = [];
  const out = rewriteLinks('<a href=" https://a.example/x ">  Two\n words <b>bold</b> </a><a href="HTTP://b.example">B</a><a href="ftp://c.example">F</a><a>none</a><a href="/rel">R</a><a href="#x">H</a><a href="https://a.example" data-no-track>N</a><a href="https://d.example"></a><p href="https://e.example">p</p>', (u, c) => { seen.push(`${u}|${c.text}`); return undefined; });
  assert.deepEqual(seen, ['https://a.example/x|Two words bold', 'HTTP://b.example|B', 'https://d.example|']);
  assert.match(out, /href=" https:\/\/a.example\/x "/);
  assert.equal(rewriteLinks('<a href="https://a.example">x</a>', () => 'https://t.example/?u=1'), '<a href="https://t.example/?u=1">x</a>');
  assert.equal(rewriteLinks('<a href="https://a.example">x</a>', () => undefined), '<a href="https://a.example">x</a>');
  assert.equal(rewriteLinks('<a href="https://a.example">x</a>', () => '/relative'), '<a href="/relative">x</a>');
  assert.equal(rewriteLinks('<a href="https://a.example">x</a>', () => '#frag'), '<a href="#frag">x</a>');
  assert.throws(() => rewriteLinks('<a href="https://a.example">x</a>', () => ''), /not a safe address/);
  assert.throws(() => rewriteLinks('<a href="https://a.example">x</a>', () => '//evil.example'), /not a safe address/);
  assert.throws(() => rewriteLinks('<a href="https://a.example">x</a>', () => 'data:text/html,x'), EmailHtmlError);
  assert.throws(() => rewriteLinks('<a href="https://a.example">x</a>', () => `javascript:${'x'.repeat(100)}`), (e: Error) => e.message.includes('"javascript:xxxxxxxxxxxxxxxxxxxxxxxxxxxxx') && !e.message.includes('x'.repeat(40)));
  assert.equal(rewriteLinks('<p>no links</p>', () => { throw new Error('called'); }), '<p>no links</p>');
});

test('misleadingLinks: host comparison, subdomains, ports, unparsable and non-http', () => {
  const m = (h: string) => misleadingLinks(h).length;
  assert.equal(m('<a href="https://evil.example">bank.example</a>'), 1);
  assert.equal(m('<a href="https://evil.example">http://bank.example/login</a>'), 1);
  assert.equal(m('<a href="https://evil.example">https://bank.example:8080/x</a>'), 1);
  assert.equal(m('<a href="https://evil.example">bank.example?x=1</a>'), 1);
  assert.equal(m('<a href="https://evil.example">bank.example#top</a>'), 1);
  assert.equal(m('<a href="https://bank.example/x">bank.example</a>'), 0);
  assert.equal(m('<a href="https://BANK.example/x">Bank.Example</a>'), 0);
  assert.equal(m('<a href="https://www.bank.example/x">bank.example</a>'), 0);
  assert.equal(m('<a href="https://bank.example/x">www.bank.example</a>'), 0);
  assert.equal(m('<a href="https://notbank.example">bank.example</a>'), 1);
  assert.equal(m('<a href="https://bank.example.evil.example">bank.example</a>'), 1);
  assert.equal(m('<a href="https://evil.example">Click here</a>'), 0);
  assert.equal(m('<a href="https://evil.example">localhost</a>'), 0);
  assert.equal(m('<a href="https://evil.example">see bank.example now</a>'), 0);
  assert.equal(m('<a href="mailto:a@evil.example">bank.example</a>'), 0);
  assert.equal(m('<a href="/rel">bank.example</a>'), 0);
  assert.equal(m('<a>bank.example</a>'), 0);
  assert.equal(m('<a href="http://">bank.example</a>'), 0);
  assert.equal(m('<a href="https://evil.example"> bank.example </a>'), 1);
  assert.deepEqual(misleadingLinks('<a href="https://evil.example/x">bank.example</a>'), [{ text: 'bank.example', href: 'https://evil.example/x' }]);
  assert.equal(m('<a href="https://evil.example"><b>bank.example</b></a>'), 1);
  assert.equal(m('<p href="https://evil.example">bank.example</p>'), 0);
});

// ---------------------------------------------------------------- plain text

test('toText: headings by level', () => {
  assert.equal(toText('<h1>Title</h1>'), 'TITLE\n=====\n');
  assert.equal(toText('<h2>Sub title</h2>'), 'Sub title\n---------\n');
  assert.equal(toText('<h3>Three</h3><h4>Four</h4><h5>Five</h5><h6>Six</h6>'), 'Three\n\nFour\n\nFive\n\nSix\n');
  assert.equal(toText('<p>a</p><h2>H</h2><p>b</p>'), 'a\n\nH\n-\n\nb\n');
  assert.equal(toText(`<h1>${'w'.repeat(90)}</h1>`), `${'W'.repeat(90)}\n${'='.repeat(78)}\n`);
  assert.equal(toText('<h1>  spaced  <b>bold</b> </h1>'), 'SPACED BOLD\n===========\n');
});

test('toText: lists, nesting, ordered numbering and start', () => {
  assert.equal(toText('<ul><li>a</li><li>b</li></ul>'), '- a\n- b\n');
  assert.equal(toText('<ol><li>a</li><li>b</li></ol>'), '1. a\n2. b\n');
  assert.equal(toText('<ol start="5"><li>a</li><li>b</li></ol>'), '5. a\n6. b\n');
  assert.equal(toText('<p>x</p><ul><li>a</li></ul><p>y</p>'), 'x\n\n- a\n\ny\n');
  assert.equal(toText('<ul><li>a<ul><li>b</li><li>c</li></ul></li><li>d</li></ul>'), '- a\n  - b\n  - c\n- d\n');
  assert.equal(toText('<ol><li>a<ol><li>b</li></ol></li></ol>'), '1. a\n  1. b\n');
  assert.equal(toText('<ol><li>a<ol start="4"><li>b</li></ol></li></ol>'), '1. a\n  4. b\n');
  assert.equal(toText('<ul><li>a<ul><li>b</li></ul><ul><li>c</li></ul></li></ul>'), '- a\n  - b\n  - c\n');
  assert.equal(toText('<ul><li>a<ul><li>b<ul><li>c</li></ul></li></ul></li></ul>'), '- a\n  - b\n    - c\n');
  assert.equal(toText('<ul><li>  spaced   words  </li></ul>'), '- spaced words\n');
  assert.equal(toText('<ul><li>a <b>b</b> <a href="https://x.example">l</a></li></ul>'), '- a b l (https://x.example)\n');
  assert.equal(toText('<ul><li style="display:none">hidden</li><li>shown</li></ul>'), '- shown\n');
  assert.equal(toText('<ul><li>a<br>b</li></ul>'), '- a\nb\n');
});

test('toText: links in inline and block position', () => {
  assert.equal(toText('<p><a href="https://x.example">Site</a></p>'), 'Site (https://x.example)\n');
  assert.equal(toText('<p><a href="https://x.example">https://x.example</a></p>'), 'https://x.example\n');
  assert.equal(toText('<p><a href="mailto:a@b.example">a@b.example</a></p>'), 'a@b.example\n');
  assert.equal(toText('<p><a href="mailto:a@b.example">Mail me</a></p>'), 'Mail me (mailto:a@b.example)\n');
  assert.equal(toText('<p><a href="#top">Top</a></p>'), 'Top\n');
  assert.equal(toText('<p><a>No href</a></p>'), 'No href\n');
  assert.equal(toText('<p><a href="">Empty</a></p>'), 'Empty\n');
  assert.equal(toText('<p><a href="https://x.example"></a></p>'), 'https://x.example\n');
  assert.equal(toText('<p><a href=" https://x.example ">  Site  </a></p>'), 'Site (https://x.example)\n');
  assert.equal(toText('<p>See <a href="https://x.example">Site</a>, ok</p>'), 'See Site (https://x.example), ok\n');
  assert.equal(toText('<a href="https://x.example">Bare</a>'), 'Bare (https://x.example)\n');
  assert.equal(toText('<a href="#t">Bare anchor</a>'), 'Bare anchor\n');
  assert.equal(toText('<a href="https://x.example"></a>'), 'https://x.example\n');
  assert.equal(toText('<div>a <a href="https://x.example">b</a> c</div>'), 'a b (https://x.example) c\n');
});

test('toText: images, breaks, rules, pre, blockquote, hidden, script and style', () => {
  assert.equal(toText('<p>a<img src="x.png" alt="Logo">b</p>'), 'aLogob\n');
  assert.equal(toText('<p>a<img src="x.png">b</p>'), 'ab\n');
  assert.equal(toText('<p>a<img src="x.png" alt="">b</p>'), 'ab\n');
  assert.equal(toText('<img src="x.png" alt="Logo">'), '[Logo]\n');
  assert.equal(toText('<img src="x.png">'), '\n');
  assert.equal(toText('<p>a<br>b<br><br>c</p>'), 'a\nb\n\nc\n');
  assert.equal(toText('a<br>b'), 'a\nb\n');
  assert.equal(toText('<p>a</p><hr><p>b</p>'), `a\n\n${'-'.repeat(40)}\n\nb\n`);
  assert.equal(toText('<p>x</p><pre>  a\n  b\n</pre>'), 'x\n\n  a\n  b\n');
  assert.equal(toText('<pre>x</pre><p>y</p>'), 'x\n\ny\n');
  assert.equal(toText('<blockquote>quoted text</blockquote>'), '> quoted text\n');
  assert.equal(toText('<blockquote><p>one</p><p>two</p></blockquote>'), '> one\n>\n> two\n');
  assert.equal(toText('<p>a</p><blockquote>q</blockquote><p>b</p>'), 'a\n\n> q\n\nb\n');
  for (const st of ['display:none', 'display: none', 'visibility:hidden', 'mso-hide:all', 'font-size:0', 'font-size:0px', 'font-size: 0;', 'max-height:0']) assert.equal(toText(`<div style="${st}">hidden</div><p>shown</p>`), 'shown\n', st);
  assert.equal(toText('<div style="font-size:0.5em">visible</div>'), 'visible\n');
  assert.equal(toText('<div style="font-size:10px">visible</div>'), 'visible\n');
  assert.equal(toText('<div style="max-height:100px">visible</div>'), 'visible\n');
  assert.equal(toText('<div hidden>hidden</div><p>shown</p>'), 'shown\n');
  assert.equal(toText('<div aria-hidden="true">visible</div>'), 'visible\n');
  assert.equal(toText('<div aria-hidden="true" style="opacity:0">hidden</div><p>shown</p>'), 'shown\n');
  assert.equal(toText('<div aria-hidden="false" style="opacity:0">visible</div>'), 'visible\n');
  assert.equal(toText('<p>a<span style="display:none">h</span>b</p>'), 'ab\n');
  assert.equal(toText('<head><title>T</title><style>p{}</style></head><script>x()</script><p>body</p>'), 'body\n');
  assert.equal(toText('<p>a<script>x()</script>b<style>p{}</style>c</p>'), 'abc\n');
  assert.equal(toText('<p>a&amp;b &lt;c&gt; &nbsp;d</p>'), 'a&b <c> d\n');
  assert.equal(toText('<p>  lots   of\n\n  space\t here </p>'), 'lots of space here\n');
  assert.equal(toText('   '), '\n');
  assert.equal(toText(''), '\n');
  assert.equal(toText('just text'), 'just text\n');
  assert.equal(toText('<p>a</p><p>b</p>'), 'a\n\nb\n');
  assert.equal(toText('<div>a</div><div>b</div>'), 'a\n\nb\n');
  assert.equal(toText('<section>a</section><section>b</section>'), 'a\n\nb\n');
  assert.equal(toText('<div><p>a</p><p>b</p></div>'), 'a\n\nb\n');
  assert.equal(toText('<div>a<div>b</div>c</div>'), 'a\n\nb\n\nc\n');
  assert.equal(toText('<p>a</p>\n\n\n\n<p>b</p>'), 'a\n\nb\n');
  assert.equal(toText('<span>a</span><span>b</span>'), 'ab\n');
  assert.equal(toText('<p>trailing   </p>'), 'trailing\n');
});

test('toText: tables, layout tables, nested content, hidden cells', () => {
  assert.equal(toText('<table><tr><td>a</td><td>b</td></tr><tr><td>c</td><td>d</td></tr></table>'), 'a | b\nc | d\n');
  assert.equal(toText('<table><thead><tr><th>H1</th><th>H2</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody><tfoot><tr><td>t</td><td>u</td></tr></tfoot></table>'), 'H1 | H2\n1 | 2\nt | u\n');
  assert.equal(toText('<table><tr><td>a</td><td></td><td>c</td></tr></table>'), 'a | c\n');
  assert.equal(toText('<table><tr><td>a</td></tr><tr><td></td></tr><tr><td>b</td></tr></table>'), 'a\n\nb\n');
  assert.equal(toText('<table><tr><td style="display:none">h</td><td>a</td><td>b</td></tr></table>'), 'a | b\n');
  assert.equal(toText('<table><tr><td> a   b </td><td><b>c</b></td></tr></table>'), 'a b | c\n');
  assert.equal(toText('<table><tr><td><p>a</p><p>b</p></td><td>c</td></tr></table>'), 'a b | c\n');
  assert.equal(toText('<table><tr><td><ul><li>x</li><li>y</li></ul></td><td>c</td></tr></table>'), '- x - y | c\n');
  assert.equal(toText('<table><tr><td><table><tr><td>in1</td><td>in2</td></tr></table></td><td>c</td></tr></table>'), 'in1 | in2 | c\n');
  assert.equal(toText('<table><tr><td><div>a</div></td></tr></table>'), 'a\n');
  assert.equal(toText('<table><tr><td><a href="https://x.example">l</a></td><td>c</td></tr></table>'), 'l (https://x.example) | c\n');
  assert.equal(toText('<p>before</p><table><tr><td>a</td><td>b</td></tr></table><p>after</p>'), 'before\n\na | b\n\nafter\n');
  assert.equal(toText('<table></table><p>x</p>'), 'x\n');
  assert.equal(toText('<table><tr></tr></table>'), '\n');
  assert.equal(toText('<table><caption>cap</caption><tr><td>a</td><td>b</td></tr></table>'), 'a | b\n');
  assert.equal(toText('<table><tr><td>a<br>b</td><td>c</td></tr></table>'), 'a b | c\n');
  assert.equal(toText('<table><tr><td>x</td></tr></table>'), 'x\n');
});

test('wrapText: width, indentation of list items, tables and rules left alone', () => {
  assert.equal(wrapText('short'), 'short');
  assert.equal(wrapText('a'.repeat(78)), 'a'.repeat(78));
  assert.equal(wrapText(`${'a'.repeat(39)} ${'b'.repeat(38)}`), `${'a'.repeat(39)} ${'b'.repeat(38)}`);
  assert.equal(wrapText(`${'a'.repeat(39)} ${'b'.repeat(39)}`), `${'a'.repeat(39)}\n${'b'.repeat(39)}`);
  assert.equal(wrapText(`${'a'.repeat(40)} ${'b'.repeat(40)}`), `${'a'.repeat(40)}\n${'b'.repeat(40)}`);
  assert.equal(wrapText('aaa bbb ccc ddd', 7), 'aaa bbb\nccc ddd');
  assert.equal(wrapText('aaa bbb ccc ddd', 8), 'aaa bbb\nccc ddd');
  assert.equal(wrapText('aaa bbb ccc ddd', 11), 'aaa bbb ccc\nddd');
  assert.equal(wrapText('aaa bbb ccc ddd', 3), 'aaa\nbbb\nccc\nddd');
  assert.equal(wrapText('- aaa bbb ccc ddd', 9), '- aaa bbb\n  ccc ddd');
  assert.equal(wrapText('* aaa bbb ccc', 8), '* aaa\n  bbb\n  ccc');
  assert.equal(wrapText('12. aaa bbb ccc', 9), '12. aaa\n    bbb\n    ccc');
  assert.equal(wrapText('1. aaa bbb ccc ddd', 10), '1. aaa bbb\n   ccc ddd');
  assert.equal(wrapText('| a | b | c | d | e | f |', 10), '| a | b | c | d | e | f |');
  assert.equal(wrapText('-----------------------------', 10), '-----------------------------');
  assert.equal(wrapText('==============================', 10), '==============================');
  assert.equal(wrapText('--- long long long long', 10), '--- long long long long');
  assert.equal(wrapText('-- aaa bbb ccc ddd', 10), '-- aaa bbb\nccc ddd');
  assert.equal(wrapText('line one\nline two is quite long indeed', 20), 'line one\nline two is quite\nlong indeed');
  assert.equal(wrapText('', 5), '');
  assert.equal(wrapText('a\n\nb', 5), 'a\n\nb');
  assert.equal(wrapText(`  ${'word '.repeat(10).trim()}`, 20).split('\n').every((l) => l.length <= 20 || !l.includes(' ')), true);
  assert.equal(toText(`<p>${'word '.repeat(30)}</p>`, { width: 20 }).split('\n').every((l) => l.length <= 20), true);
  assert.equal(toText(`<p>${'word '.repeat(30)}</p>`).split('\n')[0]!.length, 74);
});

// ---------------------------------------------------------------- dark mode

test('darkModeHints: head placement, meta, root block, rule shapes, skipped declarations', () => {
  const metas = '<meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark">';
  const root = ':root { color-scheme: light dark; supported-color-schemes: light dark; }';
  assert.equal(darkModeHints('<html><head></head><body>x</body></html>', {}), `<html><head>${metas}<style>${root}</style></head><body>x</body></html>`);
  assert.equal(darkModeHints('<html><head><title>t</title></head><body>x</body></html>', {}), `<html><head><title>t</title>${metas}<style>${root}</style></head><body>x</body></html>`);
  assert.equal(darkModeHints('<html><body>x</body></html>', {}), `<html><head>${metas}<style>${root}</style></head><body>x</body></html>`);
  assert.equal(darkModeHints('<p>x</p>', {}), `${metas}<style>${root}</style><p>x</p>`);
  assert.equal(darkModeHints('<head><title>t</title></head><p>x</p>', {}), `<head><title>t</title>${metas}<style>${root}</style></head><p>x</p>`);
  const out = darkModeHints('<p>x</p>', { 'p': 'color:#eee', 'a.b > i': 'background-color:#111; color:#fff', '.bg': 'background:#000' });
  assert.equal(out, `${metas}<style>${root}\n@media (prefers-color-scheme: dark) { p { color: #eee !important } a.b > i { background-color: #111 !important; color: #fff !important } .bg { background: #000 !important } }\n[data-ogsc] p { color: #eee !important }\n[data-ogsc] a.b > i { color: #fff !important }\n[data-ogsb] a.b > i { background-color: #111 !important }\n[data-ogsb] .bg { background: #000 !important }</style><p>x</p>`);
  assert.equal(darkModeHints('<p>x</p>', { p: 'position:fixed' }), `${metas}<style>${root}</style><p>x</p>`);
  assert.equal(darkModeHints('<p>x</p>', { p: '' }), `${metas}<style>${root}</style><p>x</p>`);
  assert.equal(darkModeHints('<p>x</p>', { p: 'color:red !important' }).includes('p { color: red !important }'), true);
  assert.equal(darkModeHints('<p>x</p>', { p: 'background-image:url(https://a.example/d.png)' }).includes('[data-ogsb] p { background-image: url(https://a.example/d.png) !important }'), true);
  assert.equal(darkModeHints('<p>x</p>', { p: 'background-image:url(https://a.example/d.png)' }).includes('[data-ogsc]'), false);
  assert.equal(darkModeHints('<p>x</p>', { p: 'color:#fff' }).includes('[data-ogsb]'), false);
  for (const sel of ['p:hover', 'a:focus', 'td.x', '#id', 'a[href="x"]', 'div p, span', '.a.b']) assert.doesNotThrow(() => darkModeHints('<p>x</p>', { [sel]: 'color:red' }), sel);
  for (const sel of ['p!', 'a@b', '', '{', 'p;q', '(x)']) assert.throws(() => darkModeHints('<p>x</p>', { [sel]: 'color:red' }), /is not a selector/, JSON.stringify(sel));
  assert.throws(() => darkModeHints('<p>x</p>', { 'bad!': 'color:red' }), (e: Error) => e instanceof EmailHtmlError && e.message === '"bad!" is not a selector');
});

// ---------------------------------------------------------------- support report

test('supportReport: each check fires on what it names, with count, severity and clients', () => {
  const f = (html: string) => supportReport(html).map((x) => `${x.severity}|${x.feature}|${x.count}`);
  const has = (html: string, line: string) => assert.ok(f(html).includes(line), `${line} in ${JSON.stringify(f(html))}`);
  const lacks = (html: string, feature: string) => assert.ok(!f(html).some((l) => l.includes(`|${feature}|`)), `${feature} not expected in ${JSON.stringify(f(html))}`);
  const styled = (css: string) => `<html lang="en"><head><style>${css}</style></head><body><table><tr><td>x</td></tr></table></body></html>`;
  const inline = (st: string) => `<html lang="en"><body><table><tr><td style="${st}">x</td></tr></table></body></html>`;
  has(styled('.a{display:flex}'), 'error|display: flex / grid|1');
  has(styled('.a{display:inline-flex} .b{display : grid}'), 'error|display: flex / grid|2');
  has(inline('display:grid'), 'error|display: flex / grid|1');
  lacks(styled('.a{display:block}'), 'display: flex / grid');
  has(styled('.a{position:absolute} .b{position:fixed} .c{position:sticky}'), 'error|position: absolute / fixed|3');
  lacks(styled('.a{position:relative}'), 'position: absolute / fixed');
  has(styled('.a{color:var(--x)}'), 'error|CSS variables (var())|1');
  has(styled('.a{color:var( --x)}'), 'error|CSS variables (var())|1');
  lacks(styled('.a{color:var(x)}'), 'CSS variables (var())');
  has(styled('.a{width:calc(1px+2px)}'), 'warning|calc()|1');
  has(styled('.a{float:left} .b{float:right}'), 'warning|float|2');
  lacks(styled('.a{float:none}'), 'float');
  has(styled('.a{background:url(x.png)}'), 'warning|background-image|1');
  has(styled('.a{background-image: url(x.png)}'), 'warning|background-image|1');
  lacks(styled('.a{background:red}'), 'background-image');
  has(styled('.a{max-width:600px}'), 'warning|margin: auto / max-width|1');
  has(styled('.a{margin:0 auto}'), 'warning|margin: auto / max-width|1');
  has(styled('.a{margin-left:auto}'), 'warning|margin: auto / max-width|1');
  lacks(styled('.a{margin:0 10px}'), 'margin: auto / max-width');
  lacks(styled('.a{margin:0 automatic}'), 'margin: auto / max-width');
  has(styled('.a{border-radius:4px}'), 'info|border-radius|1');
  has(styled('@font-face{font-family:F}'), 'info|@font-face web fonts|1');
  has(styled('.a{color:rgba(0,0,0,.5)} .b{color:hsl(1,2%,3%)} .c{color:hsla(1,2%,3%,.5)}'), 'info|rgba() / hsl() colours|3');
  lacks(styled('.a{color:#fff}'), 'rgba() / hsl() colours');
  has(styled('a:hover{color:red} a:focus{color:red} a:active{color:red}'), 'info|:hover and other interactive pseudo-classes|3');
  for (const p of ['object-fit:cover', 'filter:blur(1px)', 'transform:none', 'animation:x 1s', 'transition:all 1s']) has(styled(`.a{${p}}`), 'warning|object-fit, filters, transforms, animation|1');
  has('<html lang="en"><body><table><tr><td><svg></svg><canvas></canvas><video></video><audio></audio></td></tr></table></body></html>', 'error|<svg> / <canvas> / <video> / <audio>|4');
  has('<html lang="en"><body><table><tr><td><form><input><select></select><textarea></textarea><button></button></form></td></tr></table></body></html>', 'error|<form> and form controls|5');
  has('<html lang="en"><body><table><tr><td><script></script><iframe></iframe><object></object><embed></td></tr></table></body></html>', 'error|<script>, <iframe>, <object>, <embed>|4');
  has('<html lang="en"><head><link rel="stylesheet" href="a.css"><link rel="stylesheet" href="b.css"></head><body><table><tr><td>x</td></tr></table></body></html>', 'error|<link> stylesheets|2');
  has('<html lang="en"><head></head><body><table><tr><td><style>p{color:red}</style></td></tr></table></body></html>', 'warning|<style> inside <body>|1');
  lacks('<html lang="en"><head><style>p{color:red}</style></head><body><table><tr><td>x</td></tr></table></body></html>', '<style> inside <body>');
  lacks('<style>p{color:red}</style><table><tr><td>x</td></tr></table>', '<style> inside <body>');
  lacks('<html lang="en"><style>p{color:red}</style><body><table><tr><td>x</td></tr></table></body></html>', '<style> inside <body>');
  has('<table><tr><td><img src="a.png"><img src="b.png" alt=""><img src="c.png" alt="c"></td></tr></table>', 'warning|image without alt text|1');
  has('<table><tr><td><img src="a.png" alt="a"><img src="b.png" alt="b" width="1"></td></tr></table>', 'info|image without width|1');
  lacks('<table><tr><td><img src="a.png" alt="a" width="5"></td></tr></table>', 'image without width');
  has('<table><tr><td><img src="DATA:image/png;base64,AA" alt="a" width="1"><img src="data:image/gif;base64,AA" alt="a" width="1"><img src="x.png" alt="a" width="1"></td></tr></table>', 'warning|data: URI images|2');
  has('<div>x</div>', 'info|no table layout|1');
  lacks('<table><tr><td><div>x</div></td></tr></table>', 'no table layout');
  lacks('<p>x</p>', 'no table layout');
  has('<html><body><table><tr><td>x</td></tr></table></body></html>', 'info|no lang attribute on <html>|1');
  lacks('<html lang="en"><body><table><tr><td>x</td></tr></table></body></html>', 'no lang attribute on <html>');
  lacks('<table><tr><td>x</td></tr></table>', 'no lang attribute on <html>');
  assert.deepEqual(supportReport('<html lang="en"><body><table><tr><td style="color:#fff">x</td></tr></table></body></html>'), []);
  const flex = supportReport(styled('.a{display:flex}'))[0]!;
  assert.deepEqual(flex.clients, ['outlook-windows']);
  assert.equal(typeof flex.advice, 'string');
  assert.ok(flex.advice.length > 10);
  assert.deepEqual(supportReport(styled('.a{position:absolute}'))[0]!.clients, ['gmail', 'outlook-windows', 'yahoo']);
  assert.deepEqual(supportReport(styled('.a{color:var(--x)}'))[0]!.clients, ['gmail', 'outlook-windows', 'outlook.com', 'yahoo']);
  assert.deepEqual(supportReport('<html lang="en"><body><form></form></body></html>').find((x) => x.feature.startsWith('<form>'))!.clients, ['gmail', 'outlook-windows', 'outlook.com', 'yahoo', 'apple-mail']);
  assert.deepEqual(supportReport('<html lang="en"><body><script></script></body></html>').find((x) => x.feature.startsWith('<script>'))!.clients, ['gmail', 'outlook-windows', 'outlook.com', 'yahoo', 'apple-mail', 'samsung']);
  assert.deepEqual(supportReport('<html><body><table></table></body></html>').find((x) => x.feature.startsWith('no lang'))!.clients, ['apple-mail', 'gmail']);
});

test('supportReport: ordering by severity then name, and the Gmail size thresholds', () => {
  const r = supportReport('<html><head><style>.a{border-radius:1px;display:flex;float:left;calc:1;width:calc(1px)} a:hover{x:y}</style></head><body><div><img src="a.png"></div></body></html>');
  const order = ['error', 'warning', 'info'];
  assert.deepEqual(r.map((x) => order.indexOf(x.severity)), [...r.map((x) => order.indexOf(x.severity))].sort((a, b) => a - b));
  for (let i = 1; i < r.length; i++) if (r[i - 1]!.severity === r[i]!.severity) assert.ok(r[i - 1]!.feature.localeCompare(r[i]!.feature) <= 0, `${r[i - 1]!.feature} before ${r[i]!.feature}`);
  const table = (kb: number) => `<html lang="en"><body><table><tr><td>${'x'.repeat(kb * 1024)}</td></tr></table></body></html>`;
  const kb = (html: string) => supportReport(html).filter((x) => /^message is/.test(x.feature));
  assert.deepEqual(kb(table(80)), []);
  assert.deepEqual(kb(table(89)), []);
  const near = kb(table(91));
  assert.equal(near.length, 1);
  assert.equal(near[0]!.severity, 'warning');
  assert.match(near[0]!.feature, /^message is 91 KB$/);
  assert.deepEqual(near[0]!.clients, ['gmail']);
  assert.equal(near[0]!.count, 1);
  assert.equal(kb(table(101)).length, 1);
  assert.equal(kb(table(101))[0]!.severity, 'warning');
  const big = kb(table(103));
  assert.equal(big.length, 1);
  assert.equal(big[0]!.severity, 'error');
  assert.match(big[0]!.feature, /^message is 103 KB$/);
  assert.equal(big[0]!.count, 1);
  // multi-byte characters count as bytes, not characters
  assert.equal(kb(`<html lang="en"><body><table><tr><td>${'é'.repeat(48 * 1024)}</td></tr></table></body></html>`).length, 1);
  // the byte limit is exact: 102 KB is not yet an error, one byte over is
  const pad = (n: number) => `<html lang="en"><body><table><tr><td>${'x'.repeat(n)}</td></tr></table></body></html>`;
  const head = pad(0).length;
  assert.equal(kb(pad(102 * 1024 - head))[0]!.severity, 'warning');
  assert.equal(kb(pad(102 * 1024 - head + 1))[0]!.severity, 'error');
  assert.equal(kb(pad(90 * 1024 - head)).length, 0);
  assert.equal(kb(pad(90 * 1024 - head + 1)).length, 1);
});

test('prepareEmail: options, order of steps and what each returns', () => {
  const r0 = prepareEmail('<table><tr><td><p>Hi</p></td></tr></table>');
  assert.equal(r0.html, '<table><tr><td><p>Hi</p></td></tr></table>');
  assert.equal(r0.text, 'Hi\n');
  assert.deepEqual(r0.warnings, []);
  assert.ok(Array.isArray(r0.report));
  const r1 = prepareEmail('<table><tr><td><p>Hi</p></td></tr></table>', { extraCss: 'p{color:red}' });
  assert.match(r1.html, /<p style="color: red">Hi<\/p>/);
  const r2 = prepareEmail('<style>@import url(a.css); p{color:red}</style><table><tr><td><p>Hi</p></td></tr></table>');
  assert.deepEqual(r2.warnings, []);
  const r3 = prepareEmail('<table><tr><td><a href="https://a.example">l</a></td></tr></table>', { rewrite: () => undefined });
  assert.match(r3.html, /href="https:\/\/a.example"/);
  const r4 = prepareEmail('<table><tr><td><a href="https://a.example">l</a></td></tr></table>', { rewrite: (u) => `${u}?t=1` });
  assert.match(r4.html, /href="https:\/\/a.example\?t=1"/);
  assert.equal(r4.text, 'l (https://a.example?t=1)\n');
  const r5 = prepareEmail('<table><tr><td>x</td></tr></table>', { dark: { td: 'color:#fff' } });
  assert.match(r5.html, /prefers-color-scheme: dark/);
  assert.ok(!/prefers-color-scheme/.test(r0.html));
  assert.ok(r1.report.every((f) => f.feature !== 'no table layout'));
});
