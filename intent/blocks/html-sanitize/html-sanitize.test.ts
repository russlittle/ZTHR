import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BASIC, PLAIN, RICH, TooLarge, cleanStyle, cleanUrl, decodeEntities, escapeAttr, sanitize, toText, type Policy } from './index.ts';

const clean = (html: string, p: Policy = RICH) => sanitize(html, p);
/** Nothing in the output may let script run: no script tag, no handler, no javascript: scheme. */
const inert = (out: string) => !/<script|<iframe|<object|<embed|<svg|<math|<style|\son\w+\s*=|javascript:|vbscript:|data:text/i.test(out);

test('allowed markup passes through unchanged and is canonical', () => {
  assert.equal(clean('<p>Hello <b>world</b> and <em>you</em>.</p>'), '<p>Hello <b>world</b> and <em>you</em>.</p>');
  assert.equal(clean('<ul><li>one</li><li>two</li></ul>'), '<ul><li>one</li><li>two</li></ul>');
  assert.equal(clean('<P CLASS=x><B>Loud</B></P>'), '<p><b>Loud</b></p>', 'tags are lower-cased and class is dropped by default');
  assert.equal(clean('line<br/>two<hr>'), 'line<br>two<hr>');
  assert.equal(clean('<h1 title="T">x</h1>'), '<h1 title="T">x</h1>');
});

test('text is escaped, entities are normalised, and a stray < is just a character', () => {
  assert.equal(clean('1 < 2 && 3 > 2'), '1 &lt; 2 &amp;&amp; 3 &gt; 2');
  assert.equal(clean('a &amp; b &lt;script&gt; &copy; &#x41; &#66; &bogus;'), 'a &amp; b &lt;script&gt; © A B &amp;bogus;');
  assert.equal(clean('<<b>x</b>'), '&lt;<b>x</b>');
  assert.equal(clean('a<3 b'), 'a&lt;3 b');
  assert.equal(clean('&lt;img src=x onerror=alert(1)&gt;'), '&lt;img src=x onerror=alert(1)&gt;', 'escaped markup stays text');
  assert.equal(decodeEntities('&#0; &#xD800; &#x110000;'), '� � �');
  assert.equal(escapeAttr(`"'<>&\``), '&quot;&#39;&lt;&gt;&amp;&#96;');
});

test('script, style, iframe and the other containers are removed with their content', () => {
  assert.equal(clean('a<script>alert(1)</script>b'), 'ab');
  assert.equal(clean('a<SCRIPT SRC=//evil/x.js></SCRIPT>b'), 'ab');
  assert.equal(clean('a<style>@import "x"; body{}</style>b'), 'ab');
  assert.equal(clean('a<iframe src="https://evil"></iframe>b'), 'ab');
  assert.equal(clean('a<object data=x><param name=a></object>b<embed src=x>c'), 'abc');
  assert.equal(clean('a<form action=/x><input name=q><button>go</button></form>b'), 'ab');
  assert.equal(clean('a<template><img src=x onerror=alert(1)></template>b'), 'ab');
  assert.equal(clean('a<svg onload=alert(1)><script>alert(2)</script><circle/></svg>b'), 'ab');
  assert.equal(clean('a<math><mi xlink:href="javascript:alert(1)">x</mi></math>b'), 'ab');
  assert.equal(clean('a<meta http-equiv=refresh content="0;url=javascript:alert(1)"><link rel=stylesheet href=x><base href=//evil/>b'), 'ab');
  assert.equal(clean('a<textarea><img src=x onerror=1></textarea>b<title><b>t</b></title>c'), 'abc');
});

test('unknown tags are unwrapped, their text kept', () => {
  assert.equal(clean('<blink>hi</blink> <marquee>there</marquee> <custom-el a=b>x</custom-el>'), 'hi there x');
  assert.equal(clean('<section><article><p>kept</p></article></section>', BASIC), '<p>kept</p>');
  assert.equal(clean('<b>a</b><i>b</i>', PLAIN), 'ab');
});

test('event handlers and dangerous attributes never survive, whatever the spelling', () => {
  for (const html of ['<img src=x onerror=alert(1)>', '<img/src=x/onerror=alert(1)>', '<IMG SRC=x ONERROR=alert(1)>', '<img src="x" onerror = "alert(1)">', '<img src=x onerror=alert(1)//', '<img src=x\nonerror\n=\nalert(1)>', '<img src=x onload=1 onclick=2 onmouseover=3>', '<details open ontoggle=alert(1)>x</details>', '<a href=/ onclick=alert(1)>x</a>', '<p onmouseover=alert(1) style="x">hi</p>', '<img src=x srcset="javascript:alert(1) 1x">', '<a href=/ formaction=javascript:alert(1)>x</a>', '<iframe srcdoc="<script>alert(1)</script>"></iframe>']) {
    const out = clean(html);
    assert.ok(inert(out), `${html} => ${out}`);
  }
  assert.equal(clean('<img src=x onerror=alert(1)>'), '<img src="x" loading="lazy" referrerpolicy="no-referrer">');
  assert.equal(clean('<img src=x onerror=alert(1)//'), '', 'an unfinished tag at the end is discarded whole');
  assert.equal(clean('<a href="/ok" id="x" name="y" tabindex=1 data-evil=1 contenteditable>t</a>'), '<a href="/ok" rel="noopener noreferrer">t</a>');
});

test('URLs: schemes are checked after a browser\'s cleaning, so disguises do not work', () => {
  for (const href of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', '  javascript:alert(1)', 'java\tscript:alert(1)', 'java\nscript:alert(1)', 'jav&#x61;script:alert(1)', '&#106;avascript:alert(1)', 'javascript&colon;alert(1)', '&#x6A;&#x61;&#x76;&#x61;&#x73;&#x63;&#x72;&#x69;&#x70;&#x74;&#x3A;alert(1)', '\u0001javascript:alert(1)', 'vbscript:msgbox(1)', 'data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==', 'file:///etc/passwd', 'blob:https://x/1', 'about:blank', 'http:///evil', 'https:evil.com']) {
    const out = clean(`<a href="${href.replace(/"/g, '&quot;')}">x</a>`);
    assert.equal(out, '<a>x</a>'.replace('<a>', '<a>'), `${JSON.stringify(href)} => ${out}`);
  }
  assert.equal(clean('<a href="https://example.org/a?b=1&c=2#d">x</a>'), '<a href="https://example.org/a?b=1&amp;c=2#d" rel="noopener noreferrer">x</a>');
  assert.equal(clean('<a href="MAILTO:a@b.example">x</a>'), '<a href="MAILTO:a@b.example" rel="noopener noreferrer">x</a>');
  assert.equal(clean('<a href="tel:+15550100">x</a>'), '<a href="tel:+15550100" rel="noopener noreferrer">x</a>');
  assert.equal(clean('<a href="tel:+15550100">x</a>', BASIC), '<a>x</a>', 'the basic policy has no tel:');
});

test('relative URLs are fine; protocol-relative ones (even with backslashes) are not unless allowed', () => {
  for (const href of ['/path/x', './x', '../x', 'x/y', '?q=1', '#top', 'a:b'.replace('a:b', 'page.html')]) assert.match(clean(`<a href="${href}">x</a>`), /^<a href="[^"]+" rel/, href);
  for (const href of ['//evil.example/x', '/\\evil.example', '\\\\evil.example', '/\t/evil.example', '\n//evil.example']) assert.equal(clean(`<a href="${href}">x</a>`), '<a>x</a>', JSON.stringify(href));
  assert.match(clean('<a href="//cdn.example/x">x</a>', { ...RICH, allowProtocolRelative: true }), /href="\/\/cdn.example\/x"/);
  assert.equal(clean('<a href="/x">x</a>', { ...RICH, allowRelative: false }), '<a>x</a>');
});

test('links get rel=noopener noreferrer, target is limited to _blank, nofollow on request', () => {
  assert.equal(clean('<a href="https://x.example" target="_blank" rel="opener">x</a>'), '<a href="https://x.example" rel="noopener noreferrer" target="_blank">x</a>');
  assert.equal(clean('<a href="https://x.example" target="_top">x</a>'), '<a href="https://x.example" rel="noopener noreferrer">x</a>');
  assert.equal(clean('<a href="https://x.example" target="_blank">x</a>', BASIC), '<a href="https://x.example" rel="noopener noreferrer nofollow">x</a>', 'BASIC does not allow target at all, and adds nofollow');
  assert.equal(clean('<a name="anchor">x</a>'), '<a>x</a>');
});

test('images: http(s) sources only, no source no image, small base64 images only when allowed', () => {
  assert.equal(clean('<img src="https://x.example/a.png" alt="A &quot;pic&quot;" width="10" height="abc">'), '<img src="https://x.example/a.png" alt="A &quot;pic&quot;" width="10" loading="lazy" referrerpolicy="no-referrer">');
  assert.equal(clean('<img alt="nothing">'), '');
  assert.equal(clean('<img src="javascript:alert(1)">'), '');
  const png = 'data:image/png;base64,iVBORw0KGgo=';
  assert.equal(clean(`<img src="${png}">`), '', 'data images are off by default');
  assert.match(clean(`<img src="${png}">`, { ...RICH, allowDataImages: true }), /src="data:image\/png;base64,iVBORw0KGgo="/);
  for (const bad of ['data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=', 'data:text/html;base64,PHNjcmlwdD4=', 'data:image/png;base64,@@@', 'data:image/png,<script>']) assert.equal(clean(`<img src="${bad}">`, { ...RICH, allowDataImages: true }), '', bad);
  assert.equal(clean(`<img src="data:image/png;base64,${'A'.repeat(400)}">`, { ...RICH, allowDataImages: true, maxDataImageBytes: 100 }), '', 'too big');
});

test('style: dropped by default; with an allow-list only plain values of listed properties survive', () => {
  assert.equal(clean('<p style="color:red">x</p>'), '<p>x</p>');
  const pol: Policy = { ...RICH, tags: { ...RICH.tags, p: ['style'], span: ['style'] }, styleProperties: ['color', 'text-align', 'font-weight'] };
  assert.equal(clean('<p style="color: red; text-align:center; position:fixed; font-weight: 700">x</p>', pol), '<p style="color: red; text-align: center; font-weight: 700">x</p>');
  assert.equal(clean('<span style="color:red;background:url(javascript:alert(1))">x</span>', pol), '<span style="color: red">x</span>');
  for (const v of ['color:expression(alert(1))', 'color:\\72 ed', 'color:red/*x*/', 'color:url(x)', 'color:javascript:x', 'color:red !important', 'color:red;;;', 'color:' + 'a'.repeat(200)]) {
    const out = cleanStyle(v, ['color']);
    assert.ok(out === null || out === 'color: red', `${v} => ${out}`);
    if (v !== 'color:red;;;') assert.equal(out, null, v);
  }
  assert.equal(cleanStyle('color:&#x72;ed', ['color']), 'color: red', 'entities are decoded first, then judged');
  assert.equal(cleanStyle('color:red;color:blue', ['color']), 'color: red; color: blue');
});

test('class names: allowed only from a list', () => {
  const pol: Policy = { ...RICH, tags: { ...RICH.tags, div: ['class'], span: ['class'] }, classes: ['note', 'hl-*'] };
  assert.equal(clean('<div class="note evil hl-yellow x y">x</div>', pol), '<div class="note hl-yellow">x</div>');
  assert.equal(clean('<span class="evil">x</span>', pol), '<span>x</span>');
  assert.equal(clean('<span class="note&quot; onmouseover=&quot;x">x</span>', pol), '<span>x</span>');
});

test('mutation XSS and parser-confusion vectors come out inert', () => {
  const vectors = [
    '<math><mtext><table><mglyph><style><!--</style><img title="--&gt;&lt;/mglyph&gt;&lt;img src=1 onerror=alert(1)&gt;">',
    '<svg><p><style><a title="</style><img src onerror=alert(1)>">',
    '<noscript><p title="</noscript><img src=x onerror=alert(1)>">',
    '<form><math><mtext></form><form><mglyph><style></math><img src onerror=alert(1)>',
    '<<script>script>alert(1)<</script>/script>',
    '<scr<script>ipt>alert(1)</scr</script>ipt>',
    '<a href="x"><!--</a><img src=x onerror=alert(1)>-->',
    '<!--><img src=x onerror=alert(1)>-->',
    '<!---><img src=x onerror=alert(1)>',
    '<!-- --!><img src=x onerror=alert(1)>',
    '<![CDATA[<img src=x onerror=alert(1)>]]>',
    '<?xml ><img src=x onerror=alert(1)>',
    '</ img src=x onerror=alert(1)>',
    '<img src=x onerror=alert(1) <b>',
    '<xmp><img src=x onerror=alert(1)></xmp>',
    '<plaintext><img src=x onerror=alert(1)>',
    '<img src="x" alt="`onerror=alert(1)">',
    '<p title="a" title="b" onclick=1>x</p>',
    '<scr\u0000ipt>alert(1)</scr\u0000ipt>',
    '<img src=x onerror=&#97;lert(1)>',
    '<a href="x" style=x:expression(alert(1))>y</a>',
    '<div style="background:url(\'javascript:alert(1)\')">x</div>',
    '<select><template><style></select><img src=x onerror=alert(1)>',
  ];
  for (const v of vectors) {
    for (const p of [BASIC, RICH]) {
      const out = clean(v, p);
      assert.ok(inert(out), `${JSON.stringify(v)} => ${out}`);
      // Sanitising again changes nothing: the output is already canonical and safe.
      assert.equal(clean(out, p), out, `not stable: ${out}`);
    }
  }
  assert.equal(clean('<!--><img src=x onerror=alert(1)>-->'), '<img src="x" loading="lazy" referrerpolicy="no-referrer">--&gt;', 'the empty comment ends at once, as in a browser; the image stays but its handler is gone');
  assert.equal(clean('<p title="a" title="b" onclick=1>x</p>'), '<p title="a">x</p>', 'the first of two equal attributes wins');
  assert.equal(clean('<scr\u0000ipt>alert(1)</scr\u0000ipt>'), 'alert(1)', 'a NUL does not hide the tag; it is no script element, only text');
});

test('the output is balanced: open elements are closed, stray end tags ignored, depth and size limited', () => {
  assert.equal(clean('<p><b>one<i>two'), '<p><b>one<i>two</i></b></p>');
  assert.equal(clean('x</p></b></div>y'), 'xy');
  assert.equal(clean('<b><i>x</b>y</i>'), '<b><i>x</i></b>y');
  assert.equal(clean('<div>'.repeat(100) + 'deep' + '</div>'.repeat(100), { ...RICH, maxDepth: 5 }), '<div>'.repeat(5) + 'deep' + '</div>'.repeat(5));
  assert.throws(() => clean('x'.repeat(2000), { ...RICH, maxInput: 1000 }), TooLarge);
  assert.throws(() => clean('<b>x</b>'.repeat(100), { ...RICH, maxNodes: 50 }), /more than 50 nodes/);
  assert.equal(clean('<div>a</div>'.repeat(3) + '<br>'.repeat(3)).length > 0, true);
  assert.equal(clean(''), '');
});

test('cleanUrl directly: the cleaned URL is returned, or null', () => {
  const o = { schemes: ['http', 'https'] };
  assert.equal(cleanUrl('https://a.example/x', o), 'https://a.example/x');
  assert.equal(cleanUrl(' \thttps://a.example/x\n ', o), 'https://a.example/x');
  assert.equal(cleanUrl('ftp://a.example', o), null);
  assert.equal(cleanUrl('/x', { ...o, allowRelative: false }), null);
  assert.equal(cleanUrl('x'.repeat(9000), o), null);
  assert.equal(cleanUrl('https://a.example/\u0007x', o), null);
  assert.equal(cleanUrl('https://a.example/\u0007', o), 'https://a.example/', 'control characters at the ends are trimmed, as a browser does');
});

test('text extraction: blocks become lines, scripts vanish, entities decode, links can be shown', () => {
  const html = '<h1>Title</h1><p>Hello&nbsp;<b>wor</b>ld &amp; <a href="https://x.example/a">friends</a></p><script>alert(1)</script><style>p{}</style><ul><li>one</li><li>two</li></ul><p>last<br>line</p>';
  assert.equal(toText(html), 'Title\nHello world & friends\n- one\n- two\nlast\nline'.replace('Hello world', 'Hello world'));
  assert.equal(toText(html, { links: true }).split('\n')[1], 'Hello world & friends (https://x.example/a)');
  assert.equal(toText('<a href="javascript:alert(1)">bad</a>', { links: true }), 'bad');
  assert.equal(toText('a<div>b</div>c'), 'a\nb\nc');
  assert.equal(toText('<p>one</p><p></p><p></p><p></p><p>two</p>'), 'one\n\ntwo'.replace('\n\n', '\n'));
  assert.equal(toText('x'.repeat(50), { maxLength: 10 }), 'xxxxxxxxx…');
  assert.equal(toText('<!-- hidden --><p>shown</p><svg><text>no</text></svg>'), 'shown');
  assert.throws(() => toText('x'.repeat(1_000_001)), TooLarge);
});

// ---------------------------------------------------------------- presets: which attributes each tag may keep

test('RICH keeps, tag by tag, the attributes listed for it and the global title, lang and dir', () => {
  assert.equal(clean('<a href="/x" title="T" target="_blank" lang="en" dir="LTR">x</a>'), '<a href="/x" title="T" lang="en" dir="ltr" rel="noopener noreferrer" target="_blank">x</a>');
  assert.equal(clean('<img src="https://x.example/a.png" alt="A" title="T" width="10" height="20" lang="en" dir="rtl">'), '<img src="https://x.example/a.png" alt="A" title="T" width="10" height="20" lang="en" dir="rtl" loading="lazy" referrerpolicy="no-referrer">');
  assert.equal(clean('<abbr title="Hypertext">HTML</abbr>'), '<abbr title="Hypertext">HTML</abbr>');
  assert.equal(clean('<blockquote cite="https://x.example/q">q</blockquote>'), '<blockquote cite="https://x.example/q">q</blockquote>');
  assert.equal(clean('<q cite="http://x.example/q">q</q>'), '<q cite="http://x.example/q">q</q>');
  assert.equal(clean('<ol start="3" reversed type="a"><li value="5">x</li></ol>'), '<ol start="3" reversed type="a"><li value="5">x</li></ol>');
  assert.equal(clean('<table><tr><th colspan="2" rowspan="3" scope="col">h</th><td colspan="4" rowspan="5" scope="row">d</td></tr></table>'), '<table><tr><th colspan="2" rowspan="3" scope="col">h</th><td colspan="4" rowspan="5">d</td></tr></table>');
  assert.equal(clean('<details open><summary>s</summary>d</details>'), '<details open><summary>s</summary>d</details>');
  assert.equal(clean('<time datetime="2020-01-02">d</time>'), '<time datetime="2020-01-02">d</time>');
  assert.equal(clean('<div title="T" lang="fr" dir="auto">x</div>'), '<div title="T" lang="fr" dir="auto">x</div>');
  assert.equal(clean('<span lang="de">x</span>'), '<span lang="de">x</span>');
});

test('RICH drops attributes that are not listed for the tag', () => {
  assert.equal(clean('<p colspan="2" rowspan="2" start="1" value="1" open type="a" scope="row" datetime="x" cite="https://x.example" href="/x" src="https://x.example/a.png" alt="a">x</p>'), '<p>x</p>');
  assert.equal(clean('<a start="1" src="https://x.example/a.png" cite="https://x.example" alt="x" width="1" href="/x">x</a>'), '<a href="/x" rel="noopener noreferrer">x</a>');
  assert.equal(clean('<img href="/x" src="https://x.example/a.png" cite="https://x.example" target="_blank">'), '<img src="https://x.example/a.png" loading="lazy" referrerpolicy="no-referrer">');
  assert.equal(clean('<ol colspan="2" value="3">x</ol>'), '<ol>x</ol>');
  assert.equal(clean('<li start="3" reversed>x</li>'), '<li>x</li>');
  assert.equal(clean('<td scope="row" open>x</td>'), '<td>x</td>');
});

test('BASIC keeps href and title on links, cite on quotes, start on ordered lists, and no global attributes', () => {
  assert.equal(clean('<a href="https://x.example" title="T" lang="en" dir="rtl" target="_blank">x</a>', BASIC), '<a href="https://x.example" title="T" rel="noopener noreferrer nofollow">x</a>');
  assert.equal(clean('<blockquote cite="https://x.example/q" title="t">q</blockquote>', BASIC), '<blockquote cite="https://x.example/q">q</blockquote>');
  assert.equal(clean('<ol start="4" reversed type="a" title="t"><li value="2">x</li></ol>', BASIC), '<ol start="4"><li>x</li></ol>');
  assert.equal(clean('<p title="x" lang="en" dir="rtl">x</p>', BASIC), '<p>x</p>');
  assert.equal(clean('<b title="x">x</b><div title="y">z</div>', BASIC), '<b>x</b>z');
  assert.equal(clean('<img src="https://x.example/a.png"><h1>h</h1><table><tr><td>c</td></tr></table>', BASIC), 'hc');
});

test('the schemes each preset allows, by attribute', () => {
  const link = (href: string, p: Policy) => clean(`<a href="${href}">x</a>`, p);
  for (const [p, name] of [[BASIC, 'BASIC'], [RICH, 'RICH']] as const) {
    assert.match(link('http://x.example/', p), /^<a href="http:\/\/x.example\/" rel/, name);
    assert.match(link('https://x.example/', p), /^<a href="https:\/\/x.example\/" rel/, name);
    assert.match(link('mailto:a@b.example', p), /^<a href="mailto:a@b.example" rel/, name);
    assert.equal(link('ftp://x.example/', p), '<a>x</a>', name);
    assert.equal(link('sms:+1555', p), '<a>x</a>', name);
  }
  assert.match(link('tel:+15550100', RICH), /^<a href="tel:\+15550100" rel/);
  assert.equal(link('tel:+15550100', BASIC), '<a>x</a>');
  const cite = (v: string, p: Policy) => clean(`<blockquote cite="${v}">x</blockquote>`, p);
  for (const p of [BASIC, RICH]) {
    assert.equal(cite('https://x.example/q', p), '<blockquote cite="https://x.example/q">x</blockquote>');
    assert.equal(cite('http://x.example/q', p), '<blockquote cite="http://x.example/q">x</blockquote>');
    assert.equal(cite('/relative', p), '<blockquote cite="/relative">x</blockquote>');
    assert.equal(cite('mailto:a@b.example', p), '<blockquote>x</blockquote>');
    assert.equal(cite('javascript:alert(1)', p), '<blockquote>x</blockquote>');
    assert.equal(cite('tel:+1555', p), '<blockquote>x</blockquote>');
  }
  assert.equal(clean('<img src="http://x.example/a.png">'), '<img src="http://x.example/a.png" loading="lazy" referrerpolicy="no-referrer">');
  assert.equal(clean('<img src="mailto:a@b.example">'), '');
  assert.equal(clean('<img src="tel:+1555">'), '');
  assert.equal(clean('<img src="/a.png">'), '<img src="/a.png" loading="lazy" referrerpolicy="no-referrer">');
});

test('a policy with no schemes admits relative addresses only; a policy that lists no attributes keeps none', () => {
  const bare: Policy = { tags: { a: ['href'], x: ['src', 'href'] } };
  assert.equal(clean('<a href="https://x.example">x</a>', bare), '<a>x</a>');
  assert.equal(clean('<a href="/x">x</a>', bare), '<a href="/x" rel="noopener noreferrer">x</a>');
  assert.equal(clean('<a href="/x">x</a>', { tags: { a: [] } }), '<a>x</a>');
  assert.equal(clean('<a href="/x" title="t">x</a>', { tags: { a: ['href'] }, globalAttrs: ['title'] }), '<a href="/x" title="t" rel="noopener noreferrer">x</a>');
});

test('data images are for img src only, never on other attributes or tags', () => {
  const png = 'data:image/png;base64,iVBORw0KGgo=';
  const pol: Policy = { tags: { a: ['href', 'src'], img: ['src'], x: ['src'] }, allowDataImages: true, schemes: { href: ['http'] } };
  assert.equal(clean(`<a href="${png}">x</a>`, pol), '<a>x</a>');
  assert.equal(clean(`<a src="${png}">x</a>`, pol), '<a>x</a>');
  assert.equal(clean(`<x src="${png}">x</x>`, pol), '<x>x</x>');
  assert.equal(clean(`<img src="${png}">`, pol), `<img src="${png}" loading="lazy" referrerpolicy="no-referrer">`);
  assert.equal(clean(`<img src="${png}">`, { ...pol, allowDataImages: false }), '');
});

test('a data image may be as large as the limit and no larger', () => {
  const o = { schemes: ['http'], dataImages: true, maxDataBytes: 100 };
  const img = (chars: number) => `data:image/png;base64,${'A'.repeat(chars)}`;
  assert.equal(cleanUrl(img(133), o), img(133), '99 bytes');
  assert.equal(cleanUrl(img(134), o), img(134), 'exactly 100 bytes');
  assert.equal(cleanUrl(img(135), o), null, '101 bytes');
  assert.equal(cleanUrl(img(40), o), img(40), '30 bytes');
  const d = { schemes: ['http'], dataImages: true };
  assert.equal(cleanUrl(img(134), { ...d }), img(134));
  assert.equal(cleanUrl('data:image/png;base64,AAAA', { schemes: ['http'] }), null, 'data images are off unless asked for');
  for (const kind of ['png', 'jpeg', 'gif', 'webp', 'PNG']) assert.equal(cleanUrl(`data:image/${kind};base64,AAAA`, d), `data:image/${kind};base64,AAAA`, kind);
  assert.equal(cleanUrl('data:image/png;base64,AAA=', d), 'data:image/png;base64,AAA=');
  assert.equal(cleanUrl('data:image/png;base64,AA==', d), 'data:image/png;base64,AA==');
  assert.equal(cleanUrl('data:image/png;base64,AAAA===', d), null);
  assert.equal(cleanUrl('data:text/html,data:image/png;base64,AAAA', d), null, 'a data URL inside another is still the outer one');
  assert.equal(cleanUrl('data:image/png;base64,AAAA!x', d), null, 'nothing may follow the base64');
  assert.equal(cleanUrl('data:image/png;base64,AAAA\u00e9', d), null);
});

// ---------------------------------------------------------------- cleanUrl in detail

test('cleanUrl: a URL of 8192 characters is fine, one more is refused', () => {
  const o = { schemes: ['http', 'https'] };
  assert.equal(cleanUrl('/' + 'x'.repeat(8191), o)?.length, 8192);
  assert.equal(cleanUrl('/' + 'x'.repeat(8192), o), null);
  assert.equal(cleanUrl('https://a.example/' + 'x'.repeat(8192 - 18), o)?.length, 8192);
  assert.equal(cleanUrl('https://a.example/' + 'x'.repeat(8193 - 18), o), null);
});

test('cleanUrl trims spaces, controls and Unicode spaces at both ends, and only at the ends', () => {
  const o = { schemes: ['https'] };
  for (const ch of ['\u0000', '\u0001', ' ', '\u007f', '\u0085', '\u009f', '\u00a0', '\u1680', '\u2000', '\u200b', '\u200f', '\u2028', '\u2029', '\u202f', '\u205f', '\u3000', '\ufeff']) {
    assert.equal(cleanUrl(`${ch}https://a.example/x`, o), 'https://a.example/x', `leading ${JSON.stringify(ch)}`);
    assert.equal(cleanUrl(`https://a.example/x${ch}`, o), 'https://a.example/x', `trailing ${JSON.stringify(ch)}`);
    assert.equal(cleanUrl(`${ch}${ch}https://a.example/x${ch}${ch}`, o), 'https://a.example/x', `both ${JSON.stringify(ch)}`);
  }
  assert.equal(cleanUrl('https://a.example/x\u3000y', o), 'https://a.example/x\u3000y', 'inside is left alone');
  assert.equal(cleanUrl('\u2010https://a.example/x', o), null, 'a hyphen is not trimmed');
  assert.equal(cleanUrl('https://a.example/x\u2010', o), 'https://a.example/x\u2010');
});

test('cleanUrl: a name before a colon that is not a scheme makes the address ambiguous, one after a slash does not', () => {
  const o = { schemes: ['http', 'https'] };
  for (const bad of ['1a:b', 'a b:c', '-x:y', '+x:y', 'a%3Ab:c', '.x:y']) assert.equal(cleanUrl(bad, o), null, bad);
  for (const ok of ['/a:b', '/a/b:c', 'a/b:c', 'a?b:c', 'a#b:c', '?a:b', '#a:b', './a:b', '../a:b', 'x.html', '']) assert.equal(cleanUrl(ok, o), ok, ok);
  assert.equal(cleanUrl('x:y', o), null, 'a scheme that is not allowed');
  assert.equal(cleanUrl('HTTP://a.example/', o), 'HTTP://a.example/', 'scheme case does not matter');
  assert.equal(cleanUrl('a+b.c-d://x/', { schemes: ['a+b.c-d'] }), 'a+b.c-d://x/');
});

test('cleanUrl: http and https need a host straight after two slashes, and a backslash counts as a slash', () => {
  const o = { schemes: ['http', 'https'] };
  assert.equal(cleanUrl('https://a.example', o), 'https://a.example');
  assert.equal(cleanUrl('https:\\\\a.example/x', o), 'https:\\\\a.example/x', 'a browser reads backslashes as slashes');
  assert.equal(cleanUrl('https:/\\a.example', o), 'https:/\\a.example');
  for (const bad of ['https://', 'https:///x', 'https://?x', 'https://#x', 'https:// x', 'https:/x', 'https:x', 'https:/a/b://x', 'http:/a/b://x', 'https:\\x', 'https:?//x']) assert.equal(cleanUrl(bad, o), null, bad);
  assert.equal(cleanUrl('mailto:', { schemes: ['mailto'] }), 'mailto:', 'only http and https need a host');
  assert.equal(cleanUrl('tel:+1555', { schemes: ['tel'] }), 'tel:+1555');
});

test('cleanUrl: protocol-relative addresses, however written, need allowProtocolRelative', () => {
  const o = { schemes: ['https'] };
  for (const u of ['//a.example', '\\\\a.example', '/\\a.example', '\\/a.example', '/\t/a.example', '/&#x2f;a.example']) assert.equal(cleanUrl(u, o), null, u);
  for (const u of ['//a.example', '\\\\a.example']) assert.equal(cleanUrl(u, { ...o, allowProtocolRelative: true }), u, u);
  assert.equal(cleanUrl('/a/b', o), '/a/b');
  assert.equal(cleanUrl('/\\', { ...o, allowProtocolRelative: true }), '/\\');
  assert.equal(cleanUrl('x', { ...o, allowRelative: false }), null);
  assert.equal(cleanUrl('//a.example', { ...o, allowRelative: false, allowProtocolRelative: true }), '//a.example', 'protocol-relative is its own switch');
  assert.equal(cleanUrl('https://a.example', { ...o, allowRelative: false }), 'https://a.example');
});

test('cleanUrl decodes entities before it looks at the scheme', () => {
  const o = { schemes: ['https'] };
  assert.equal(cleanUrl('https&colon;//a.example', o), 'https://a.example');
  assert.equal(cleanUrl('&#104;ttps://a.example', o), 'https://a.example');
  assert.equal(cleanUrl('&#x6a;avascript:alert(1)', { schemes: ['https'] }), null);
  assert.equal(cleanUrl('java&Tab;script:alert(1)', { schemes: ['https'] }), null);
  assert.equal(cleanUrl('java&NewLine;script:alert(1)', { schemes: ['https'] }), null);
  assert.equal(cleanUrl('https://a.example/\u0000', o), 'https://a.example/', 'trailing NUL is trimmed');
  assert.equal(cleanUrl('https://a.example/&#0;x', o), 'https://a.example/\ufffdx', 'a NUL reference is the replacement character');
  assert.equal(cleanUrl('https://a.example/&#x7f;x', o), null);
  assert.equal(cleanUrl('https://a.example/&#x1f;x', o), null);
});

// ---------------------------------------------------------------- entities

test('decodeEntities: every named reference, with and without the semicolon', () => {
  const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', copy: '\u00a9', reg: '\u00ae', trade: '\u2122', hellip: '\u2026', mdash: '\u2014', ndash: '\u2013', lsquo: '\u2018', rsquo: '\u2019', ldquo: '\u201c', rdquo: '\u201d', bull: '\u2022', middot: '\u00b7', euro: '\u20ac', pound: '\u00a3', yen: '\u00a5', cent: '\u00a2', deg: '\u00b0', plusmn: '\u00b1', times: '\u00d7', divide: '\u00f7', laquo: '\u00ab', raquo: '\u00bb', sect: '\u00a7', para: '\u00b6', colon: ':', Tab: '\t', NewLine: '\n', lpar: '(', rpar: ')', sol: '/', bsol: '\\', num: '#', excl: '!', quest: '?', semi: ';', comma: ',', period: '.', equals: '=', percnt: '%', lbrack: '[', rbrack: ']', lowbar: '_', grave: '`', commat: '@', dollar: '$', ast: '*', plus: '+' };
  for (const [name, ch] of Object.entries(named)) assert.equal(decodeEntities(`&${name};`), ch, `&${name};`);
  for (const name of ['amp', 'lt', 'gt', 'quot', 'nbsp', 'copy', 'reg']) assert.equal(decodeEntities(`&${name} x`), `${named[name]} x`, `&${name} without a semicolon`);
  for (const name of Object.keys(named).filter((n) => !['amp', 'lt', 'gt', 'quot', 'nbsp', 'copy', 'reg'].includes(n))) assert.equal(decodeEntities(`&${name} x`), `&${name} x`, `&${name} needs its semicolon`);
  assert.equal(decodeEntities('&AMP; &Amp; &LT;'), '&AMP; &Amp; &LT;', 'names are case-sensitive');
  assert.equal(decodeEntities('&nosuchname; &x; &#; &#x; &'), '&nosuchname; &x; &#; &#x; &');
  assert.equal(decodeEntities('&amp;amp;'), '&amp;', 'one level only');
  assert.equal(decodeEntities('&#38;lt;'), '&lt;');
});

test('decodeEntities: numeric references, their limits, and the replacement character', () => {
  assert.equal(decodeEntities('&#65;&#x41;&#X41;&#065;&#x0041;'), 'AAAAA');
  assert.equal(decodeEntities('&#65 &#x41 end'), 'A A end', 'the semicolon is optional');
  assert.equal(decodeEntities('&#x10FFFF;'), '\u{10ffff}');
  assert.equal(decodeEntities('&#1114111;'), '\u{10ffff}');
  assert.equal(decodeEntities('&#x110000;'), '\ufffd');
  assert.equal(decodeEntities('&#1114112;'), '\ufffd');
  assert.equal(decodeEntities('&#xD7FF;'), '\ud7ff');
  assert.equal(decodeEntities('&#xD800;&#xDBFF;&#xDC00;&#xDFFF;'), '\ufffd\ufffd\ufffd\ufffd');
  assert.equal(decodeEntities('&#xE000;'), '\ue000');
  assert.equal(decodeEntities('&#0;'), '\ufffd');
  assert.equal(decodeEntities('&#x1F600;'), '\u{1f600}');
  assert.equal(decodeEntities('&#128512;'), '\u{1f600}');
  assert.equal(decodeEntities('&#12345678;'), '\ufffd');
});

// ---------------------------------------------------------------- dangerous containers, in any policy

test('a policy cannot allow the dangerous containers: they go with their content however the policy is written', () => {
  const containers = ['script', 'style', 'iframe', 'frame', 'frameset', 'object', 'applet', 'template', 'svg', 'math', 'noscript', 'noembed', 'noframes', 'xmp', 'plaintext', 'textarea', 'title', 'select', 'option', 'head', 'audio', 'video', 'canvas', 'button', 'form', 'fieldset', 'datalist', 'dialog', 'portal'];
  for (const name of containers) {
    const pol: Policy = { tags: { [name]: ['src', 'href'], b: [] } };
    assert.equal(sanitize(`a<${name} src=x>X<b>Y</b></${name}>b`, pol), name === 'plaintext' ? 'a' : 'ab', name);
    assert.equal(sanitize(`a<${name.toUpperCase()}>X</${name}>b`, pol), name === 'plaintext' ? 'a' : 'ab', `${name} in capitals`);
    assert.equal(sanitize(`a<${name}>X`, pol), 'a', `${name} left open takes the rest of the text`);
  }
  for (const name of ['embed', 'input', 'meta', 'link', 'base']) {
    const pol: Policy = { tags: { [name]: ['src', 'href'], b: [] } };
    assert.equal(sanitize(`a<${name} src=x href=y>b<b>c</b>`, pol), 'ab<b>c</b>', `${name} has no content and is dropped alone`);
    assert.equal(sanitize(`a<${name}/>b`, pol), 'ab', name);
  }
  assert.equal(sanitize('a<input>b', { tags: {} }), 'ab', 'a bare input does not swallow the text after it');
  assert.equal(sanitize('a<input name=q>b<input>c', RICH), 'abc');
  assert.equal(sanitize('a<link rel=x>b<meta charset=x>c<base href=x>d<embed src=x>e', RICH), 'abcde');
});

test('dangerous containers take their content with them when unlisted too', () => {
  for (const name of ['frame', 'frameset', 'applet', 'template', 'select', 'option', 'head', 'audio', 'video', 'canvas', 'button', 'form', 'fieldset', 'datalist', 'dialog', 'portal', 'object', 'math', 'svg']) {
    assert.equal(clean(`a<${name}>X<b>Y</b></${name}>b`), 'ab', name);
    assert.equal(clean(`a<${name}>X<${name}>Z</${name}>W</${name}>b`), 'ab', `${name} nested`);
  }
});

test('script, style, textarea, title, xmp, iframe, noembed, noframes and noscript hold raw text up to their own end tag', () => {
  for (const name of ['script', 'style', 'textarea', 'title', 'xmp', 'iframe', 'noembed', 'noframes', 'noscript']) {
    assert.equal(clean(`x<${name}><a title="</${name}>">Y`), 'x"&gt;Y', `${name}: the first end tag closes it, even inside what looks like an attribute`);
    assert.equal(clean(`x<${name}>a</b>c</${name}>y`), 'xy', name);
    assert.equal(clean(`x<${name}>a</${name}`), 'x', `${name}: an end tag that never finishes ends the input`);
    assert.equal(clean(`x<${name}>a</${name}x>b</${name}>c`), 'xc', `${name}: a longer name is not its end tag`);
    assert.equal(clean(`x<${name}>a</${name}/>b`), 'xb', `${name}: a slash ends the name`);
    assert.equal(clean(`x<${name}>a</${name}\t>b`), 'xb', `${name}: a tab ends the name`);
    assert.equal(clean(`x<${name}>a</${name}\f>b`), 'xb', `${name}: a form feed ends the name`);
    assert.equal(clean(`x<${name}>a</${name}\n>b`), 'xb', `${name}: a newline ends the name`);
    assert.equal(clean(`x<${name}>a</${name}\r>b`), 'xb', `${name}: a carriage return ends the name`);
    assert.equal(clean(`x<${name}>a</${name} >b`), 'xb', `${name}: a space ends the name`);
    assert.equal(clean(`x<${name}>a</${name.toUpperCase()}>b`), 'xb', `${name}: end tags are not case-sensitive`);
  }
  assert.equal(clean('x<plaintext>a</plaintext>b'), 'x', 'plaintext never ends');
  assert.equal(clean('<plaintext>'), '');
  assert.equal(clean('<b>x</b><plaintext>y</plaintext><i>z</i>'), '<b>x</b>');
  assert.equal(clean('a<script>x</script>b<script>y</script>c'), 'abc');
  assert.equal(clean('a<style>x</style><b>b</b>'), 'a<b>b</b>');
});

test('nested containers of the same name end where the matching end tag is, and self-closing ones do not nest', () => {
  assert.equal(clean('<svg><svg></svg>x</svg>y'), 'y');
  assert.equal(clean('<svg><svg><svg></svg></svg>x</svg>y'), 'y');
  assert.equal(clean('<svg><svg/>x</svg>y'), 'y');
  assert.equal(clean('<svg><b></b>x</svg>y'), 'y');
  assert.equal(clean('<svg><b>x</b>y</svg>z'), 'z');
  assert.equal(clean('<svg><p><i>x</i></p>y</svg>z'), 'z');
  assert.equal(clean('<math><math></math>x</math>y'), 'y');
  assert.equal(clean('<form><b>x</b><form>y</form>z</form>w'), 'w');
  assert.equal(clean('<svg>x</math>y</svg>z'), 'z', 'only the same name closes it');
  assert.equal(clean('<svg><svg>x</svg>'), '', 'one end tag cannot close two');
  assert.equal(clean('<svg></svg></svg>x'), 'x');
  assert.equal(clean('<svg><b>x'), '');
});

test('a self-closing container ends at once, with or without space, and a lone slash elsewhere does not', () => {
  assert.equal(clean('<svg/>x'), 'x');
  assert.equal(clean('<svg />x'), 'x');
  assert.equal(clean('<svg a=b/>x'), '', 'a slash that is part of an unquoted value does not close the tag');
  assert.equal(clean('<svg a="b"/>x'), 'x');
  assert.equal(clean('<math/>x'), 'x');
  assert.equal(clean('<svg >x'), '');
  assert.equal(clean('<svg a>x'), '');
  assert.equal(clean('<svg/ >x'), '');
  assert.equal(clean('<svg/x>y'), '');
  assert.equal(clean('<svg\t/>x'), 'x');
  assert.equal(clean('<svg//>x'), 'x');
  assert.equal(clean('<svg / / >x'), '');
  assert.equal(clean('<br/>x'), '<br>x');
});

// ---------------------------------------------------------------- tokenizer: comments, tags, attributes, unfinished input

test('comments end at --> or --!>, the shortest ways of writing an empty one end at once, and what follows is read as markup', () => {
  assert.equal(clean('a<!-- c -->b'), 'ab');
  assert.equal(clean('a<!-- c --!>b'), 'ab');
  assert.equal(clean('a<!---->b'), 'ab');
  assert.equal(clean('a<!--->b'), 'ab');
  assert.equal(clean('a<!-->b'), 'ab');
  assert.equal(clean('a<!--->b<i>c</i>-->d'), 'ab<i>c</i>--&gt;d');
  assert.equal(clean('a<!-->b<i>c</i>-->d'), 'ab<i>c</i>--&gt;d');
  assert.equal(clean('a-->b<!-- c -->d'), 'a--&gt;bd', 'an earlier --> is only text');
  assert.equal(clean('a--!>b<!-- c -->d'), 'a--!&gt;bd');
  assert.equal(clean('a-->b<!-- c --!>d'), 'a--&gt;bd');
  assert.equal(clean('<!-- a --!> b -->c'), ' b --&gt;c', 'the earlier of the two endings wins');
  assert.equal(clean('<!-- a --> b --!>c'), ' b --!&gt;c');
  assert.equal(clean('<!-- a --!>b'), 'b');
  assert.equal(clean('<!-- a -- > b -->c'), 'c');
  assert.equal(clean('a<!-- never ends <b>x</b>'), 'a');
  assert.equal(clean('a<!--'), 'a');
  assert.equal(clean('a<!-'), 'a');
  assert.equal(clean('<!--a--><!--b-->c'), 'c');
  assert.equal(clean('<!-- <b>x</b> -->y'), 'y');
});

test('doctypes, CDATA and processing instructions are bogus comments that end at the first >', () => {
  assert.equal(clean('<!DOCTYPE html>x'), 'x');
  assert.equal(clean('<!x>y'), 'y');
  assert.equal(clean('<?xml version="1.0"?>x'), 'x');
  assert.equal(clean('<?x>y<?z>w'), 'yw');
  assert.equal(clean('a>b<!x>c'), 'a&gt;bc', 'an earlier > is only text');
  assert.equal(clean('a>b<?x>c'), 'a&gt;bc');
  assert.equal(clean('a<!x'), 'a');
  assert.equal(clean('a<!'), 'a');
  assert.equal(clean('a<?'), 'a');
  assert.equal(clean('a<?x'), 'a');
  assert.equal(clean('<![CDATA[x]]>y'), 'y');
  assert.equal(clean('<![CDATA[<b>x</b>]]>y'), 'x]]&gt;y', 'CDATA ends at the first >, which is inside the markup it holds');
});

test('a < or </ that starts nothing: text, or a bogus comment', () => {
  assert.equal(clean('a<'), 'a&lt;');
  assert.equal(clean('a< b'), 'a&lt; b');
  assert.equal(clean('a<3'), 'a&lt;3');
  assert.equal(clean('a<<b>x</b>'), 'a&lt;<b>x</b>');
  assert.equal(clean('a<>b'), 'a&lt;&gt;b');
  assert.equal(clean('a</ b>x'), 'ax');
  assert.equal(clean('a</3>x'), 'ax');
  assert.equal(clean('a</>x'), 'ax');
  assert.equal(clean('a</3 a=">">x'), 'a"&gt;x', 'a bogus comment ends at the first >');
  assert.equal(clean('a>b</ c>d'), 'a&gt;bd');
  assert.equal(clean('a</'), 'a');
  assert.equal(clean('a</3'), 'a');
  assert.equal(clean('a</ b'), 'a');
});

test('tags that never finish are discarded whole', () => {
  for (const html of ['<a', '<a ', '<a/', '<a href', '<a href ', '<a href=', '<a href= ', '<a href=x', '<a href="x', "<a href='x", '<a href="x"', '<a href="x" ', '<a href="x>y', '</a', '</a ', '</a/', '</a b', '</a b="c', '<b', '<img src=x', '<img src="x" alt', '<p title="x']) assert.equal(clean(`x${html}`), 'x', JSON.stringify(html));
  assert.equal(clean('x<a'), 'x');
  assert.equal(clean('x<a href'), 'x');
  assert.equal(clean('x<a href='), 'x');
  assert.equal(clean('x<a href=x'), 'x');
  assert.equal(clean('x<a href="x'), 'x');
  assert.equal(clean("x<a href='x"), 'x');
  assert.equal(clean('x<a href="x>y</a>'), 'x', 'an open quote swallows to the end');
  assert.equal(clean('x<a href="x"'), 'x');
  assert.equal(clean('x</a'), 'x');
  assert.equal(clean('x</a '), 'x');
  assert.equal(clean('<p>x</p'), '<p>x</p>');
  assert.equal(clean('<p><b>x</p'), '<p><b>x</b></p>');
  assert.equal(clean('<p>x</p y="'), '<p>x</p>');
});

test('end tags: the name stops at a slash, space or >, attributes on them are ignored, and unmatched ones do nothing', () => {
  assert.equal(clean('<p>x</p/>y'), '<p>x</p>y');
  assert.equal(clean('<p>x</p >y'), '<p>x</p>y');
  assert.equal(clean('<p>x</p\t>y'), '<p>x</p>y');
  assert.equal(clean('<p>x</p a="b">y'), '<p>x</p>y');
  assert.equal(clean('<p>x</p a=">">y'), '<p>x</p>y');
  assert.equal(clean('<p>x</P>y'), '<p>x</p>y');
  assert.equal(clean('<b>x</i>y'), '<b>xy</b>');
  assert.equal(clean('<b>x</b></b>y'), '<b>x</b>y');
  assert.equal(clean('<b><i>x</b>y</i>z'), '<b><i>x</i></b>yz');
  assert.equal(clean('<p>x</br>y'), '<p>xy</p>');
  assert.equal(clean('</p>x'), 'x');
  assert.equal(clean('<b>x</u>y</b>'), '<b>xy</b>');
});

test('start tags: names end at space, slash or >, attribute syntax is read like a browser reads it', () => {
  assert.equal(clean('<a/href="/x">y</a>'), '<a href="/x" rel="noopener noreferrer">y</a>');
  assert.equal(clean('<a\thref="/x">y</a>'), '<a href="/x" rel="noopener noreferrer">y</a>');
  assert.equal(clean('<a\nhref="/x">y</a>'), '<a href="/x" rel="noopener noreferrer">y</a>');
  assert.equal(clean('<a\fhref="/x">y</a>'), '<a href="/x" rel="noopener noreferrer">y</a>');
  assert.equal(clean('<a\rhref="/x">y</a>'), '<a href="/x" rel="noopener noreferrer">y</a>');
  assert.equal(clean('<a href ="/x">y</a>'), '<a href="/x" rel="noopener noreferrer">y</a>');
  assert.equal(clean('<a href= "/x">y</a>'), '<a href="/x" rel="noopener noreferrer">y</a>');
  assert.equal(clean('<a href\t=\n"/x">y</a>'), '<a href="/x" rel="noopener noreferrer">y</a>');
  assert.equal(clean('<a href = /x >y</a>'), '<a href="/x" rel="noopener noreferrer">y</a>');
  assert.equal(clean("<a href='/x'>y</a>"), '<a href="/x" rel="noopener noreferrer">y</a>');
  assert.equal(clean("<a title='a\"b'>y</a>"), '<a title="a&quot;b">y</a>');
  assert.equal(clean('<a title="a\'b">y</a>'), '<a title="a&#39;b">y</a>');
  assert.equal(clean('<a title=a\'b>y</a>'), '<a title="a&#39;b">y</a>');
  assert.equal(clean('<a title=>y</a>'), '<a title="">y</a>');
  assert.equal(clean('<a title="">y</a>'), '<a title="">y</a>');
  assert.equal(clean('<a title>y</a>'), '<a title="">y</a>');
  assert.equal(clean('<a title=x title=y>z</a>'), '<a title="x">z</a>');
  assert.equal(clean('<a TITLE=x>z</a>'), '<a title="x">z</a>');
  assert.equal(clean('<a title="x"lang="en">z</a>'), '<a title="x" lang="en">z</a>');
  assert.equal(clean('<a title=x/>z'), '<a title="x/">z</a>');
  assert.equal(clean('<a title="x"/>z'), '<a title="x">z</a>');
  assert.equal(clean('<a title=x >z</a>'), '<a title="x">z</a>');
  assert.equal(clean('<a title = " x ">z</a>'), '<a title=" x ">z</a>');
  assert.equal(clean('<a "b"=c title=x>z</a>'), '<a title="x">z</a>');
  assert.equal(clean('<a =title=x>z</a>'), '<a>z</a>');
  assert.equal(clean('<p lang=en dir=ltr>z</p>'), '<p lang="en" dir="ltr">z</p>');
  assert.equal(clean('<img/src=https://x.example/a.png/>'), '<img src="https://x.example/a.png/" loading="lazy" referrerpolicy="no-referrer">');
  assert.equal(clean('<img/alt=a/src=/x.png>'), '', 'the value runs to the next space or >, so no src is left');
});

test('attribute names a policy lists but a browser could not write are still refused', () => {
  const pol: Policy = { tags: { p: ['a.b', '1x', 'a!', 'ok-name_1:x', 'UPPER'] } };
  assert.equal(clean('<p a.b="1" 1x="2" a!="3" ok-name_1:x="4" UPPER="5">x</p>', pol), '<p ok-name_1:x="4">x</p>');
});

test('attributes that are never kept, whatever the policy says', () => {
  const never = ['onclick', 'onerror', 'on', 'oN', 'xmlns', 'xmlns:xlink', 'formaction', 'srcdoc', 'srcset', 'ping', 'id', 'name', 'style', 'class', 'http-equiv', 'data-x', 'data-', 'xlink:href', 'autofocus', 'contenteditable', 'draggable', 'accesskey', 'tabindex', 'is', 'slot', 'popover', 'popovertarget', 'popovertargetaction', 'nonce'];
  const pol: Policy = { tags: { p: never.map((n) => n.toLowerCase()) } };
  const html = `<p ${never.map((n) => `${n}="x"`).join(' ')}>t</p>`;
  assert.equal(clean(html, pol), '<p>t</p>');
  for (const n of never) assert.equal(clean(`<p ${n}="x">t</p>`, pol), '<p>t</p>', n);
  const near = ['son', 'paid', 'hxmlns', 'myformaction', 'formactions', 'xformaction', 'xsrcdoc', 'srcdocs', 'xsrcset', 'srcsets', 'xping', 'pings', 'idx', 'nid', 'named', 'username', 'mystyle', 'styled', 'classy', 'subclass', 'xhttp-equiv', 'http-equiv-x', 'xdata-x', 'mydata-', 'zxlink:href', 'xautofocus', 'autofocused', 'xcontenteditable', 'contenteditables', 'draggables', 'xdraggable', 'xaccesskey', 'accesskeys', 'xtabindex', 'tabindexes', 'island', 'xis', 'slots', 'xslot', 'xpopover', 'xnonce', 'nonces'];
  const polNear: Policy = { tags: { p: near } };
  for (const n of near) assert.equal(clean(`<p ${n}="x">t</p>`, polNear), `<p ${n}="x">t</p>`, `${n} is not one of the banned names`);
});

// ---------------------------------------------------------------- numeric and keyword attributes

test('numeric attributes keep digits only: one to five of them, trimmed', () => {
  for (const [tag, attr] of [['img', 'width'], ['img', 'height'], ['td', 'colspan'], ['td', 'rowspan'], ['ol', 'start'], ['li', 'value']] as const) {
    const out = (v: string) => clean(`<${tag} src="https://x.example/a.png" ${attr}="${v}">t</${tag}>`);
    const has = (v: string) => out(v).includes(`${attr}="`);
    assert.ok(has('7'), `${attr} 7`);
    assert.ok(has('12345'), `${attr} 12345`);
    assert.ok(has('00007'), `${attr} 00007`);
    assert.ok(has(' 7 '), `${attr} trimmed`);
    assert.ok(!has('123456'), `${attr} six digits`);
    assert.ok(!has('abc'), `${attr} abc`);
    assert.ok(!has('5abc'), `${attr} 5abc`);
    assert.ok(!has('abc5'), `${attr} abc5`);
    assert.ok(!has('-5'), `${attr} -5`);
    assert.ok(!has('5.5'), `${attr} 5.5`);
    assert.ok(!has(''), `${attr} empty`);
    assert.ok(!has('5 6'), `${attr} 5 6`);
  }
  assert.equal(clean('<ol start=" 7 ">x</ol>'), '<ol start="7">x</ol>');
  assert.equal(clean('<td colspan="12345">x</td>'), '<td colspan="12345">x</td>');
  assert.equal(clean('<td colspan="123456">x</td>'), '<td>x</td>');
  assert.equal(clean('<td rowspan="abc5">x</td>'), '<td>x</td>');
  assert.equal(clean('<td rowspan="5abc">x</td>'), '<td>x</td>');
  assert.equal(clean('<li value="x">x</li>'), '<li>x</li>');
  assert.equal(clean('<img src="/a.png" width="5abc" height="abc5">'), '<img src="/a.png" loading="lazy" referrerpolicy="no-referrer">');
});

test('dir is ltr, rtl or auto in any case, written in lower case; anything else is dropped', () => {
  for (const v of ['ltr', 'rtl', 'auto', 'LTR', 'Rtl', 'AUTO']) assert.equal(clean(`<p dir="${v}">x</p>`), `<p dir="${v.toLowerCase()}">x</p>`);
  for (const v of ['', 'up', 'ltr;x', ' ltr', 'ltrx', 'xltr', 'rtl rtl']) assert.equal(clean(`<p dir="${v}">x</p>`), '<p>x</p>', JSON.stringify(v));
});

test('open and reversed are bare flags whatever they are set to; type and scope are short words', () => {
  assert.equal(clean('<details open="anything">x</details>'), '<details open>x</details>');
  assert.equal(clean('<details open="">x</details>'), '<details open>x</details>');
  assert.equal(clean('<ol reversed="x">x</ol>'), '<ol reversed>x</ol>');
  assert.equal(clean('<ol type="1">x</ol>'), '<ol type="1">x</ol>');
  assert.equal(clean('<ol type="disc">x</ol>'), '<ol type="disc">x</ol>');
  assert.equal(clean('<ol type="abcdefghij">x</ol>'), '<ol type="abcdefghij">x</ol>');
  assert.equal(clean('<ol type="abcdefghijk">x</ol>'), '<ol>x</ol>');
  assert.equal(clean('<ol type="a b">x</ol>'), '<ol>x</ol>');
  assert.equal(clean('<ol type="">x</ol>'), '<ol>x</ol>');
  assert.equal(clean('<ol type="a&quot;">x</ol>'), '<ol>x</ol>');
  assert.equal(clean('<ol type=" a">x</ol>'), '<ol>x</ol>');
  assert.equal(clean('<ol type="a ">x</ol>'), '<ol>x</ol>');
  assert.equal(clean('<th scope="row">x</th>'), '<th scope="row">x</th>');
  assert.equal(clean('<th scope="row;">x</th>'), '<th>x</th>');
  assert.equal(clean('<th scope="a-b">x</th>'), '<th>x</th>');
  assert.equal(clean('<th scope="">x</th>'), '<th>x</th>');
});

test('other attribute values are kept escaped and cut at 2000 characters', () => {
  assert.equal(clean(`<a title="${'x'.repeat(2000)}">y</a>`), `<a title="${'x'.repeat(2000)}">y</a>`);
  assert.equal(clean(`<a title="${'x'.repeat(2001)}">y</a>`), `<a title="${'x'.repeat(2000)}">y</a>`);
  assert.equal(clean(`<a title="${'x'.repeat(5000)}">y</a>`), `<a title="${'x'.repeat(2000)}">y</a>`);
  assert.equal(clean('<a title="&lt;b&gt; &amp; &quot;q&quot; &#39;s&#39; `t`">y</a>'), '<a title="&lt;b&gt; &amp; &quot;q&quot; &#39;s&#39; &#96;t&#96;">y</a>');
});

test('rel is added to links that have an address, never to other tags, and never replaces what the policy says about nofollow', () => {
  assert.equal(clean('<a title="T">x</a>'), '<a title="T">x</a>');
  assert.equal(clean('<a>x</a>'), '<a>x</a>');
  assert.equal(clean('<a href="javascript:1" title="T">x</a>'), '<a title="T">x</a>');
  const odd: Policy = { tags: { a: ['src'], p: ['href'] }, schemes: { src: ['https'], href: ['https'] } };
  assert.equal(clean('<a src="https://x.example/">x</a>', odd), '<a src="https://x.example/">x</a>', 'a link with no href gets no rel');
  assert.equal(clean('<p href="https://x.example/">x</p>', odd), '<p href="https://x.example/">x</p>', 'only a gets rel');
  assert.equal(clean('<a href="/x">x</a>', { ...RICH, nofollow: true }), '<a href="/x" rel="noopener noreferrer nofollow">x</a>');
  assert.equal(clean('<a href="/x" target="_blank">x</a>', { ...RICH, allowBlank: false }), '<a href="/x" rel="noopener noreferrer">x</a>');
  assert.equal(clean('<a href="/x" target="_blank">x</a>', { ...RICH, allowBlank: true }), '<a href="/x" rel="noopener noreferrer" target="_blank">x</a>');
  assert.equal(clean('<a target="_blank">x</a>', RICH), '<a>x</a>', 'target without an address is dropped');
  assert.equal(clean('<a href="/x" target="_BLANK">x</a>', RICH), '<a href="/x" rel="noopener noreferrer" target="_blank">x</a>');
  assert.equal(clean('<a href="/x" target="_blank ">x</a>', RICH), '<a href="/x" rel="noopener noreferrer">x</a>');
  assert.equal(clean('<a href="/x" target="blank">x</a>', RICH), '<a href="/x" rel="noopener noreferrer">x</a>');
});

test('an image needs a source that passes; lazy loading and no-referrer are always added', () => {
  assert.equal(clean('<img cite="https://x.example" alt="x">', { tags: { img: ['src', 'alt', 'cite'] }, schemes: { cite: ['https'], src: ['https'] } }), '', 'a cite is not a src');
  assert.equal(clean('<img src="/a.png" alt="x">'), '<img src="/a.png" alt="x" loading="lazy" referrerpolicy="no-referrer">');
  assert.equal(clean('<b>a</b><img><b>b</b>'), '<b>a</b><b>b</b>');
  assert.equal(clean('<a href="https://x.example"><img src="https://x.example/i.png"></a>'), '<a href="https://x.example" rel="noopener noreferrer"><img src="https://x.example/i.png" loading="lazy" referrerpolicy="no-referrer"></a>');
});

test('void elements a policy allows are written once, with no end tag, and never count toward depth', () => {
  const pol: Policy = { tags: { wbr: [], br: [], hr: [], img: ['src'], b: [], i: [] }, maxDepth: 2 };
  assert.equal(sanitize('a<wbr>b', pol), 'a<wbr>b');
  assert.equal(sanitize('a<wbr/>b</wbr>c', pol), 'a<wbr>bc');
  assert.equal(sanitize('<b><br><i>x</i></b>', pol), '<b><br><i>x</i></b>');
  assert.equal(sanitize('<b><hr><i>x</i></b>', pol), '<b><hr><i>x</i></b>');
  assert.equal(sanitize('<b><wbr><i>x</i></b>', pol), '<b><wbr><i>x</i></b>');
  assert.equal(sanitize('<b><img src=x><i>x</i></b>', pol), '<b><img src="x" loading="lazy" referrerpolicy="no-referrer"><i>x</i></b>');
  assert.equal(sanitize('<b><br></br></b>', pol), '<b><br></b>');
});

// ---------------------------------------------------------------- limits and cleaning of the raw input

test('the input limit is inclusive and the node limit counts text and elements', () => {
  assert.equal(sanitize('x'.repeat(1000), { ...RICH, maxInput: 1000 }), 'x'.repeat(1000));
  assert.throws(() => sanitize('x'.repeat(1001), { ...RICH, maxInput: 1000 }), { name: 'Error', message: 'the input is 1001 characters; the limit is 1000' });
  assert.equal(sanitize('<b>a</b>', { ...RICH, maxNodes: 2 }), '<b>a</b>');
  assert.throws(() => sanitize('<b>a</b>', { ...RICH, maxNodes: 1 }), { message: 'more than 1 nodes' });
  assert.throws(() => sanitize('a<b>', { ...RICH, maxNodes: 1 }), { message: 'more than 1 nodes' });
  assert.throws(() => sanitize('<b>a', { ...RICH, maxNodes: 1 }), { message: 'more than 1 nodes' });
  assert.equal(sanitize('a', { ...RICH, maxNodes: 1 }), 'a');
  assert.equal(sanitize('<script>x</script><b>y</b>', { ...RICH, maxNodes: 2 }), '<b>y</b>', 'removed content is not counted');
  assert.equal(sanitize('<b>'.repeat(3) + 'x', { ...RICH, maxDepth: 3 }), '<b><b><b>x</b></b></b>');
  assert.equal(sanitize('<b>'.repeat(4) + 'x', { ...RICH, maxDepth: 3 }), '<b><b><b>x</b></b></b>');
  assert.ok(new TooLarge('x') instanceof Error);
});

test('control characters are removed from the input, NUL becomes the replacement character, and tabs and newlines stay', () => {
  assert.equal(clean('a\u0001b\u0002c\u0008d\u000be\u000ef\u001fg\u007fh'), 'abcdefgh');
  assert.equal(clean('a\tb\nc\fd\re'), 'a\tb\nc\fd\re');
  assert.equal(clean('a\u0000b'), 'a\ufffdb');
  assert.equal(clean('<b\u0001>x</b>'), '<b>x</b>');
  assert.equal(clean('<scr\u0001ipt>x</scr\u0001ipt>y'), 'y', 'a removed control character cannot hide a tag name');
  assert.equal(clean('<a href="java\u0001script:alert(1)">x</a>'), '<a>x</a>');
});

test('a closing tag that is allowed but was never opened is ignored, a void one most of all', () => {
  assert.equal(clean('x</i>y'), 'xy');
  assert.equal(clean('<b>x</i>y</b>z'), '<b>xy</b>z');
  assert.equal(clean('<b><u>x</i>y</u></b>'), '<b><u>xy</u></b>');
  assert.equal(clean('x</hr>y</br>z'), 'xyz');
  assert.equal(clean('x</script>y'), 'xy');
  assert.equal(clean('x</svg>y'), 'xy');
});

// ---------------------------------------------------------------- style and class

test('style values: plain words and numbers only, each banned word refused in any case and spacing', () => {
  const s = (v: string) => cleanStyle(`color:${v}`, ['color']);
  assert.equal(s('red'), 'color: red');
  assert.equal(s('rgb(1, 2, 3)'), 'color: rgb(1, 2, 3)');
  assert.equal(s('#fff'), 'color: #fff');
  assert.equal(s('50%'), 'color: 50%');
  assert.equal(s('1.5em'), 'color: 1.5em');
  assert.equal(s('"Times New Roman", \'serif\''), 'color: "Times New Roman", \'serif\'');
  assert.equal(s('+1 -1'), 'color: +1 -1');
  assert.equal(s('a'.repeat(100)), `color: ${'a'.repeat(100)}`);
  assert.equal(s('a'.repeat(101)), null);
  for (const bad of ['url (x)', 'URL(x)', 'uRl\t(x)', 'ur\\6c(x)', 'expression(1)', 'EXPRESSION(1)', 'x expression', 'javascript', 'JavaScript', 'vbscript', 'VBScript', 'behavior', 'behaviour', 'Behaviour', '-moz-binding', 'BINDING', '@import', '\\', 'a/*b*/c', '/', 'red !important', 'red!', '!', 'red<', '<red', 'red>', 'red{', '}red', 'red:blue', 'red=blue', 'red@', 'red\u00e9', 'a\nb', '', ' ']) assert.equal(s(bad), null, JSON.stringify(bad));
  assert.equal(s('re d'), 'color: re d');
  assert.equal(cleanStyle(':red', ['']), null, 'no property name');
  assert.equal(cleanStyle('a:red', ['a']), 'a: red', 'one-letter property');
  assert.equal(cleanStyle('red', ['red']), null, 'no colon');
  assert.equal(cleanStyle('', ['color']), null);
  assert.equal(cleanStyle(';;', ['color']), null);
  assert.equal(cleanStyle('COLOR: Red', ['color']), 'color: Red', 'property names are lower-cased, values are kept');
  assert.equal(cleanStyle('color:red', []), null);
  assert.equal(cleanStyle('color:red;margin:0;width:1px', ['color', 'width']), 'color: red; width: 1px');
});

test('class names: only the listed ones, exact or by prefix, and only plain characters', () => {
  const pol: Policy = { ...RICH, tags: { ...RICH.tags, div: ['class', 'title'], a: ['href', 'class'] }, classes: ['note', 'hl-*'] };
  assert.equal(clean('<div class="note2">x</div>', pol), '<div>x</div>', 'an exact entry is not a prefix');
  assert.equal(clean('<div class="not">x</div>', pol), '<div>x</div>');
  assert.equal(clean('<div class="hxyz hl">x</div>', pol), '<div>x</div>', 'a prefix needs its whole text');
  assert.equal(clean('<div class="hl-a.b hl-c">x</div>', pol), '<div class="hl-c">x</div>');
  assert.equal(clean('<div class="hl-ok hl-a b!">x</div>', pol), '<div class="hl-ok hl-a">x</div>');
  assert.equal(clean('<div class="  note   hl-x  ">x</div>', pol), '<div class="note hl-x">x</div>');
  assert.equal(clean('<div class="note\tnote\nhl-1">x</div>', pol), '<div class="note note hl-1">x</div>');
  assert.equal(clean('<div title="T" class="note" id="x">x</div>', pol), '<div title="T" class="note">x</div>', 'other attributes are not swallowed by the class rule');
  assert.equal(clean('<a href="/x" class="note">x</a>', pol), '<a href="/x" class="note" rel="noopener noreferrer">x</a>');
  assert.equal(clean('<div class="hl-">x</div>', pol), '<div class="hl-">x</div>');
  assert.equal(clean('<div class="hl-a_b-9">x</div>', pol), '<div class="hl-a_b-9">x</div>');
});

test('style attribute: kept only where the tag lists it and the policy has properties, and never when nothing survives', () => {
  const pol: Policy = { ...RICH, tags: { ...RICH.tags, p: ['style', 'title'], b: [] }, styleProperties: ['color'] };
  assert.equal(clean('<b style="color:red">x</b>', pol), '<b>x</b>', 'b does not list style');
  assert.equal(clean('<p style="position:fixed">x</p>', pol), '<p>x</p>', 'nothing survives');
  assert.equal(clean('<p style="color:red" title="T">x</p>', pol), '<p style="color: red" title="T">x</p>');
  assert.equal(clean('<p title="T" style="color:red">x</p>', pol), '<p title="T" style="color: red">x</p>');
  assert.equal(clean('<p style="color:red">x</p>', { ...pol, styleProperties: undefined as never }), '<p>x</p>');
  assert.equal(clean('<p style="color:&quot;a&quot;">x</p>', pol), '<p style="color: &quot;a&quot;">x</p>');
  assert.equal(clean('<p STYLE="color:red">x</p>', pol), '<p style="color: red">x</p>');
});

// ---------------------------------------------------------------- text extraction

test('toText: limit is inclusive and refuses with its reason', () => {
  assert.equal(toText('x'.repeat(1_000_000)).length, 1_000_000);
  assert.throws(() => toText('x'.repeat(1_000_001)), { message: 'the input is 1000001 characters; the limit is 1000000' });
});

test('toText: control characters are removed and a NUL leaves nothing behind', () => {
  assert.equal(toText('a\u0000b\u0001c\u0008d\u000be\u000ef\u001fg\u007fh'), 'abcdefgh');
  assert.equal(toText('a\u0000b'), 'ab');
});

test('toText: removed containers take their content, nested ones included', () => {
  assert.equal(toText('a<svg><svg>x</svg>y</svg>b'), 'ab');
  assert.equal(toText('a<svg><b>x</b>y</svg>b'), 'ab');
  assert.equal(toText('a<svg><p>x</p></svg>b'), 'ab');
  assert.equal(toText('a<math><i></i>x</math>b'), 'ab');
  assert.equal(toText('a<style>x</style>b<script>y</script>c'), 'abc');
  assert.equal(toText('a<script>x<b>y</b></script>b'), 'ab');
  assert.equal(toText('a<head><title>t</title></head>b'), 'ab');
  assert.equal(toText('a<iframe>x</iframe>b<object>y</object>c<template>z</template>d'), 'abcd');
  assert.equal(toText('a<textarea>x</textarea>b<noscript>y</noscript>c'), 'abc');
  assert.equal(toText('a<svg>x</math>y</svg>b'), 'ab');
});

test('toText keeps the words of form controls and media fallbacks, which are not removed', () => {
  assert.equal(toText('<button>Go</button>'), 'Go');
  assert.equal(toText('<form>a<input>b</form>'), 'ab');
  assert.equal(toText('<select><option>X</option></select>'), 'X');
  assert.equal(toText('<fieldset>f</fieldset>'), 'f');
  assert.equal(toText('<datalist><option>d</option></datalist>'), 'd');
  assert.equal(toText('<dialog>dd</dialog>'), 'dd');
  assert.equal(toText('<audio>au</audio>'), 'au');
  assert.equal(toText('<video>vi</video>'), 'vi');
  assert.equal(toText('<canvas>ca</canvas>'), 'ca');
  assert.equal(toText('a<meta>b<link>c<base>d<input>e'), 'abcde');
});

test('toText: links are shown after their text, only with an allowed scheme, and only when asked', () => {
  const l = { links: true };
  assert.equal(toText('<a href="https://x.example/">y</a>'), 'y');
  assert.equal(toText('<a href="https://x.example/">y</a>', l), 'y (https://x.example/)');
  assert.equal(toText('<a href="http://x.example/">y</a>', l), 'y (http://x.example/)');
  assert.equal(toText('<a href="mailto:a@b.example">y</a>', l), 'y (mailto:a@b.example)');
  assert.equal(toText('<a href="tel:+1555">y</a>', l), 'y (tel:+1555)');
  assert.equal(toText('<a href="ftp://x.example/">y</a>', l), 'y');
  assert.equal(toText('<a href="/rel">y</a>', l), 'y (/rel)');
  assert.equal(toText('<a>y</a>', l), 'y');
  assert.equal(toText('<a title="T" href="https://x.example/">y</a>', l), 'y (https://x.example/)');
  assert.equal(toText('<a title="T">y</a>', l), 'y');
  assert.equal(toText('<a href="https://x.example/"><b>z</b>w</a>', l), 'zw (https://x.example/)');
  assert.equal(toText('x</a>y', l), 'xy');
  assert.equal(toText('<a href="https://a.example/">1</a> <a href="https://b.example/">2</a>', l), '1 (https://a.example/) 2 (https://b.example/)');
  assert.equal(toText('<a href="https://x.example/">y</a>', { links: false }), 'y');
});

test('toText: spaces collapse, lines are trimmed, three blank lines become one, blocks break lines', () => {
  assert.equal(toText('a <i> b</i>'), 'a b');
  assert.equal(toText('<p> a </p>'), 'a');
  assert.equal(toText('a  \t\n  b'), 'a b');
  assert.equal(toText('<p>a</p> <p> </p> <p>b</p>'), 'a\n\nb');
  assert.equal(toText('<p>a</p><p> </p><p> </p><p> </p><p>b</p>'), 'a\n\nb');
  assert.equal(toText('<div>a</div><div>b</div>'), 'a\nb');
  assert.equal(toText('x<br>y<br><br>z'), 'x\ny\nz');
  assert.equal(toText('<ul><li>a</li><li>b</li></ul>'), '- a\n- b');
  assert.equal(toText('<ol><li>a<ul><li>b</li></ul></li></ol>'), '- a\n- b');
  assert.equal(toText('  lead and trail  '), 'lead and trail');
  assert.equal(toText(''), '');
  for (const tag of ['p', 'div', 'hr', 'li', 'ul', 'ol', 'dl', 'dt', 'dd', 'blockquote', 'pre', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'table', 'tr', 'caption', 'figure', 'figcaption', 'details', 'summary', 'section', 'article', 'header', 'footer', 'nav', 'aside']) {
    assert.ok(toText(`a<${tag}>b</${tag}>c`).includes('\n'), `${tag} breaks the line`);
    assert.match(toText(`a<${tag}>b</${tag}>c`), /^a\n(- )?b\nc$/, tag);
  }
  assert.equal(toText('a<span>b</span>c'), 'abc');
  assert.equal(toText('a<td>b</td>c'), 'abc', 'cells do not break lines');
});

test('toText: a length limit counts the ellipsis, is inclusive, and trims what it cuts', () => {
  assert.equal(toText('abcde', { maxLength: 5 }), 'abcde');
  assert.equal(toText('abcdef', { maxLength: 5 }), 'abcd\u2026');
  assert.equal(toText('abc', { maxLength: 10 }), 'abc');
  assert.equal(toText('ab cd ef', { maxLength: 4 }), 'ab\u2026');
  assert.equal(toText('abc def', { maxLength: 5 }), 'abc\u2026');
  assert.equal(toText('abcdefghij'), 'abcdefghij');
  assert.equal(toText('x'.repeat(5000)).length, 5000);
  assert.equal(toText('abc', { maxLength: 1 }), '\u2026');
  assert.equal(toText('abc', { maxLength: 0 }), '\u2026');
});

test('toText: entities decode once, in text, and a named one needs its semicolon unless legacy', () => {
  assert.equal(toText('a&amp;b &lt;i&gt; &hellip;x'), 'a&b <i> \u2026x');
  assert.equal(toText('&amp;lt;'), '&lt;');
  assert.equal(toText('&#65;&#x42;'), 'AB');
});

// ---------------------------------------------------------------- defects found while measuring (written failing first)

test('a reference in an address is decoded once: query strings that look like references survive (regression)', () => {
  assert.equal(clean('<a href="/s?a=1&amp;copy=2">x</a>'), '<a href="/s?a=1&amp;copy=2" rel="noopener noreferrer">x</a>');
  assert.equal(clean('<a href="/s?a=1&copy=2&reg=3&lt=4&amp=5&gt=6&quot=7&nbsp=8">x</a>'), '<a href="/s?a=1&amp;copy=2&amp;reg=3&amp;lt=4&amp;amp=5&amp;gt=6&amp;quot=7&amp;nbsp=8" rel="noopener noreferrer">x</a>', 'unescaped ampersands in a query string, as people write them');
  assert.equal(clean('<a href="/s?q=a&amp;amp;b">x</a>'), '<a href="/s?q=a&amp;amp;b" rel="noopener noreferrer">x</a>', '&amp;amp; in the source is &amp; in the address');
  assert.equal(clean('<a href="/s?q=%26&amp;lt;b">x</a>'), '<a href="/s?q=%26&amp;lt;b" rel="noopener noreferrer">x</a>');
  assert.equal(clean('<a href="/s?a=1&amp;b=2">x</a>'), '<a href="/s?a=1&amp;b=2" rel="noopener noreferrer">x</a>');
  assert.equal(clean('<a href="/s?a=1&b=2&c=3">x</a>'), '<a href="/s?a=1&amp;b=2&amp;c=3" rel="noopener noreferrer">x</a>');
  assert.equal(clean('<a href="/a&#38;copy=2">x</a>'), '<a href="/a&amp;copy=2" rel="noopener noreferrer">x</a>', 'a numeric reference never starts a second one');
  assert.equal(clean('<img src="https://x.example/i?w=1&amp;lt=2">'), '<img src="https://x.example/i?w=1&amp;lt=2" loading="lazy" referrerpolicy="no-referrer">');
  assert.equal(clean('<blockquote cite="https://x.example/q?a=1&amp;gt=2">x</blockquote>'), '<blockquote cite="https://x.example/q?a=1&amp;gt=2">x</blockquote>');
  assert.equal(toText('<a href="https://x.example/?a=1&amp;lt=2">x</a>', { links: true }), 'x (https://x.example/?a=1&lt=2)');
  // still decoded where a browser decodes them
  assert.equal(clean('<a href="/s?a=1&amp;copy;=2">x</a>'), '<a href="/s?a=1&amp;copy;=2" rel="noopener noreferrer">x</a>');
  assert.equal(clean('<a href="/a&semi;b&num;c&sol;d">x</a>'), '<a href="/a;b#c/d" rel="noopener noreferrer">x</a>');
  assert.equal(clean('<a href="/a&copy">x</a>'), '<a href="/a©" rel="noopener noreferrer">x</a>', 'at the end of the value there is nothing after it');
  assert.equal(clean('<a href="/a&copy b">x</a>'), '<a href="/a© b" rel="noopener noreferrer">x</a>');
  assert.equal(clean('<a title="&copy=1 &copy2 &copy; &copy">x</a>'), '<a title="&amp;copy=1 &amp;copy2 © ©">x</a>', 'in any attribute');
  assert.equal(clean('&copy=1 &copy2 &copy; &copy'), '©=1 &amp;copy2 © ©', 'in text a reference without a semicolon is decoded whatever follows');
  assert.equal(decodeEntities('a=1&copy=2'), 'a=1©=2');
  assert.equal(decodeEntities('a=1&copy=2', true), 'a=1&copy=2');
  assert.equal(decodeEntities('&copy;=2&copy', true), '©=2©');
  assert.equal(decodeEntities('&amp&lt', true), '&<');
  assert.equal(decodeEntities('&amp-&lt.', true), '&-<.');
  assert.equal(decodeEntities('&ampA&lt0', true), '&ampA&lt0');
  assert.equal(cleanUrl('/a&amp;copy=2', { schemes: [] }), '/a&copy=2', 'direct callers hand in source text, and it is decoded once');
  assert.equal(cleanUrl('/a&amp;copy=2', { schemes: [], decoded: true }), '/a&amp;copy=2', 'a value that was decoded already is not decoded again');
  assert.equal(cleanUrl('&#x6a;avascript:alert(1)', { schemes: ['https'], decoded: true }), '&#x6a;avascript:alert(1)', 'text that was decoded already is a relative address with a fragment, and the output escapes the ampersand');
});

test('references of any length decode as a browser decodes them, and one that is too big is one replacement character (regression)', () => {
  assert.equal(decodeEntities('&#x0000006a;&#0000000106;'), 'jj');
  assert.equal(decodeEntities('&#x0001F600;&#0000128512;'), '\u{1f600}\u{1f600}');
  assert.equal(decodeEntities('&#9999999999;'), '�');
  assert.equal(decodeEntities('&#x1FFFFFFFFF;'), '�');
  assert.equal(decodeEntities('&#' + '9'.repeat(400) + ';x'), '�x');
  assert.equal(decodeEntities('&#x' + 'f'.repeat(400) + ';x'), '�x');
  assert.equal(decodeEntities('&#x00000000000000000;'), '�');
  assert.equal(cleanUrl('&#x0000006a;avascript:alert(1)', { schemes: ['https'] }), null, 'a padded reference cannot hide the scheme');
  assert.equal(cleanUrl('&#000000106;avascript:alert(1)', { schemes: ['https'] }), null);
  assert.equal(clean('<a href="&#x0000006a;avascript:alert(1)">x</a>'), '<a>x</a>');
  assert.equal(clean('<a href="&#x0000003a;//evil.example">x</a>'), '<a>x</a>');
});

test('&hyphen; is the Unicode hyphen, not a hyphen-minus (regression)', () => {
  assert.equal(decodeEntities('a&hyphen;b'), 'a‐b');
});

test('a class is kept only on a tag whose list names class (regression)', () => {
  const pol: Policy = { tags: { p: [], span: ['class'], div: ['class'] }, classes: ['note'] };
  assert.equal(clean('<p class="note">x</p>', pol), '<p>x</p>');
  assert.equal(clean('<span class="note">x</span>', pol), '<span class="note">x</span>');
  assert.equal(clean('<div class="note">x</div>', { ...pol, classes: undefined as never }), '<div>x</div>');
  assert.equal(clean('<p class="note">x</p>', { ...pol, globalAttrs: ['class'] }), '<p class="note">x</p>', 'a global attribute list counts');
});

test('text of a self-closing or contentless removed element does not swallow what follows it (regression)', () => {
  assert.equal(toText('<svg/>after'), 'after');
  assert.equal(toText('<svg />after'), 'after');
  assert.equal(toText('<math/>after'), 'after');
  assert.equal(toText('a<svg a="b"/>c'), 'ac');
  assert.equal(toText('<svg><svg/></svg>after'), 'after');
  assert.equal(toText('<svg><svg/>x</svg>after'), 'after');
  assert.equal(toText('a<embed src=x>b'), 'ab');
  assert.equal(toText('<p>a</p><embed><p>b</p>'), 'a\nb');
  assert.equal(toText('<svg>x</svg>after'), 'after');
  assert.equal(toText('<svg>x'), '');
  assert.equal(toText('x<svg>y'), 'x');
});

test('style values that load a resource by other means than url() are refused (regression)', () => {
  const bg = (v: string) => cleanStyle(`background:${v}`, ['background']);
  for (const bad of ['image-set("a.png" 1x)', '-webkit-image-set("a.png" 1x)', 'IMAGE-SET("a.png" 1x)', 'cross-fade("a.png", "b.png", 50%)', '-webkit-cross-fade("a.png", "b.png", 50%)', 'image("a.png")', '-webkit-image("a.png")', 'src("a.png")', 'element(#x)', '-moz-element(#x)', 'paint(x)', 'attr(x)', 'image ("a.png")', 'red image("a.png")']) assert.equal(bg(bad), null, bad);
  for (const ok of ['red', 'linear-gradient(red, blue)', 'rgb(1, 2, 3)', 'image-x', 'imagery', 'x-src', 'resource', 'mattr', 'elements']) assert.equal(bg(ok), `background: ${ok}`, ok);
  const pol: Policy = { ...RICH, tags: { ...RICH.tags, p: ['style'] }, styleProperties: ['background', 'color'] };
  assert.equal(clean('<p style="background:image-set(\'x.png\' 1x);color:red">x</p>', pol), '<p style="color: red">x</p>');
});

test('a value cut at a length limit never ends in half of a character (regression)', () => {
  const wellFormed = (t: string) => !/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(t);
  const out = clean(`<a title="${'x'.repeat(1999)}\u{1f600}">y</a>`);
  assert.equal(out, `<a title="${'x'.repeat(1999)}">y</a>`);
  assert.ok(wellFormed(out));
  assert.equal(clean(`<a title="${'x'.repeat(1998)}\u{1f600}">y</a>`), `<a title="${'x'.repeat(1998)}\u{1f600}">y</a>`);
  assert.equal(clean(`<a title="${'x'.repeat(2000)}\u{1f600}">y</a>`), `<a title="${'x'.repeat(2000)}">y</a>`);
  assert.equal(toText('ab\u{1f600}cd', { maxLength: 4 }), 'ab…');
  assert.ok(wellFormed(toText('ab\u{1f600}cd', { maxLength: 4 })));
  assert.equal(toText('ab\u{1f600}cd', { maxLength: 5 }), 'ab\u{1f600}…');
  assert.equal(toText('abc\u{1f600}', { maxLength: 4 }), 'abc…');
  assert.equal(toText('\u{1f600}\u{1f600}', { maxLength: 2 }), '…');
});

test('a data image may be as big as the policy says, not just as big as an ordinary address (regression)', () => {
  const img = (chars: number) => `data:image/png;base64,${'A'.repeat(chars)}`;
  const d = { schemes: ['http'], dataImages: true };
  assert.equal(cleanUrl(img(133332), d), img(133332), '99999 bytes is under the default limit of 100000');
  assert.equal(cleanUrl(img(133333), d), img(133333), '99999 bytes');
  assert.equal(cleanUrl(img(133336), d), null, '100002 bytes');
  assert.equal(cleanUrl(img(20000), { ...d, maxDataBytes: 20000 }), img(20000), '15000 bytes');
  assert.equal(cleanUrl(img(30000), { ...d, maxDataBytes: 20000 }), null, '22500 bytes');
  assert.equal(cleanUrl(img(8200), { ...d, maxDataBytes: 100 }), null);
  assert.equal(cleanUrl(img(20000), { schemes: ['http'] }), null, 'data images are off unless asked for');
  assert.equal(cleanUrl(`http://a.example/${'x'.repeat(9000)}`, { ...d, maxDataBytes: 1_000_000 }), null, 'a long address that is not a data image is still refused');
  const big = img(40000);
  assert.equal(clean(`<img src="${big}">`, { ...RICH, allowDataImages: true, maxDataImageBytes: 40000 }), `<img src="${big}" loading="lazy" referrerpolicy="no-referrer">`);
  assert.equal(clean(`<img src="${big}">`, { ...RICH, allowDataImages: true, maxDataImageBytes: 20000 }), '');
});

test('more tokenizer corners: a bare comment end just before a comment, a slash inside a name, node limits at the start tag', () => {
  assert.equal(clean('a--!><!-- c -->d'), 'a--!&gt;d');
  assert.equal(clean('a--><!-- c -->d'), 'a--&gt;d');
  assert.equal(clean('<a title/href="/x">y</a>'), '<a title="" href="/x" rel="noopener noreferrer">y</a>');
  assert.equal(clean('<a title/>y'), '<a title="">y</a>');
  assert.equal(clean('<a href/>y'), '<a href="" rel="noopener noreferrer">y</a>', 'an empty address is the same page');
  assert.equal(sanitize('a<b></b>', { ...RICH, maxNodes: 2 }), 'a<b></b>');
  assert.throws(() => sanitize('a<b></b>', { ...RICH, maxNodes: 1 }), { message: 'more than 1 nodes' });
  assert.equal(sanitize('<b></b>', { ...RICH, maxNodes: 1 }), '<b></b>');
  const pol: Policy = { tags: { img: ['src', 'cite'] }, allowDataImages: true, schemes: { src: ['https'], cite: ['https'] } };
  const png = 'data:image/png;base64,iVBORw0KGgo=';
  assert.equal(clean(`<img src="${png}" cite="${png}">`, pol), `<img src="${png}" loading="lazy" referrerpolicy="no-referrer">`, 'only src may hold a data image');
  assert.equal(clean(`<img src="https://x.example/a.png" cite="${png}">`, pol), '<img src="https://x.example/a.png" loading="lazy" referrerpolicy="no-referrer">');
  assert.equal(toText('<a href="https://x.example/">y</a', { links: true }), 'y', 'an end tag that never finishes is not an end tag');
});
