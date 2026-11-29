import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MarkdownError, collect, escapeHtml, frontMatter, headingIds, parse, parseWithFrontMatter, render, safeUrl, slugify, textContent, toHtml, walk } from './index.ts';

const cases = (title: string, rows: [string, string][], o: Parameters<typeof toHtml>[1] = {}) =>
  test(title, () => {
    for (const [md, html] of rows) assert.equal(toHtml(md, o), html, JSON.stringify(md));
  });

cases('CommonMark spec: headings, thematic breaks and code', [
  ['# foo\n## foo\n### foo', '<h1>foo</h1>\n<h2>foo</h2>\n<h3>foo</h3>\n'],
  ['####### foo', '<p>####### foo</p>\n'],
  ['#5 bolt', '<p>#5 bolt</p>\n'],
  ['# foo ##\n## foo #####   \n### foo ### b', '<h1>foo</h1>\n<h2>foo</h2>\n<h3>foo ### b</h3>\n'],
  ['## \n#\n### ###', '<h2></h2>\n<h1></h1>\n<h3></h3>\n'],
  ['Foo *bar*\n=========\n\nFoo *bar*\n---------', '<h1>Foo <em>bar</em></h1>\n<h2>Foo <em>bar</em></h2>\n'],
  ['***\n---\n___', '<hr />\n<hr />\n<hr />\n'],
  ['--\n**\n__', '<p>--\n**\n__</p>\n'],
  ['    a simple\n      indented code block', '<pre><code>a simple\n  indented code block\n</code></pre>\n'],
  ['```\n<\n >\n```', '<pre><code>&lt;\n &gt;\n</code></pre>\n'],
  ['~~~\naaa\n```\n~~~', '<pre><code>aaa\n```\n</code></pre>\n'],
  ['```ruby\ndef foo(x)\n  return 3\nend\n```', '<pre><code class="language-ruby">def foo(x)\n  return 3\nend\n</code></pre>\n'],
  ['```\naaa', '<pre><code>aaa\n</code></pre>\n'],
  ['```\n```', '<pre><code></code></pre>\n'],
  ['``` aa ```\nfoo', '<p><code>aa</code>\nfoo</p>\n'],
]);

cases('CommonMark spec: paragraphs, quotes and lists', [
  ['aaa\n\nbbb', '<p>aaa</p>\n<p>bbb</p>\n'],
  ['aaa\n bbb\n    ccc', '<p>aaa\nbbb\nccc</p>\n'],
  ['> # Foo\n> bar\n> baz', '<blockquote>\n<h1>Foo</h1>\n<p>bar\nbaz</p>\n</blockquote>\n'],
  ['> bar\nbaz\n> foo', '<blockquote>\n<p>bar\nbaz\nfoo</p>\n</blockquote>\n'],
  ['> foo\n\n> bar', '<blockquote>\n<p>foo</p>\n</blockquote>\n<blockquote>\n<p>bar</p>\n</blockquote>\n'],
  ['> > > foo\nbar', '<blockquote>\n<blockquote>\n<blockquote>\n<p>foo\nbar</p>\n</blockquote>\n</blockquote>\n</blockquote>\n'],
  ['- foo\n- bar\n- baz', '<ul>\n<li>foo</li>\n<li>bar</li>\n<li>baz</li>\n</ul>\n'],
  ['1. a\n2. b', '<ol>\n<li>a</li>\n<li>b</li>\n</ol>\n'],
  ['3. a\n4. b', '<ol start="3">\n<li>a</li>\n<li>b</li>\n</ol>\n'],
  ['- foo\n\n- bar', '<ul>\n<li>\n<p>foo</p>\n</li>\n<li>\n<p>bar</p>\n</li>\n</ul>\n'],
  ['- a\n  - b\n  - c\n- d', '<ul>\n<li>a\n<ul>\n<li>b</li>\n<li>c</li>\n</ul>\n</li>\n<li>d</li>\n</ul>\n'],
  ['- foo\n- bar\n+ baz', '<ul>\n<li>foo</li>\n<li>bar</li>\n</ul>\n<ul>\n<li>baz</li>\n</ul>\n'],
  ['1. foo\n2. bar\n3) baz', '<ol>\n<li>foo</li>\n<li>bar</li>\n</ol>\n<ol start="3">\n<li>baz</li>\n</ol>\n'],
  ['The number of windows in my house is\n14.  The number of doors is 6.', '<p>The number of windows in my house is\n14.  The number of doors is 6.</p>\n'],
  ['- a\n- ```\n  b\n  ```\n- c', '<ul>\n<li>a</li>\n<li>\n<pre><code>b\n</code></pre>\n</li>\n<li>c</li>\n</ul>\n'],
  ['-\n  foo\n-\n  ```\n  bar\n  ```', '<ul>\n<li>foo</li>\n<li>\n<pre><code>bar\n</code></pre>\n</li>\n</ul>\n'],
  ['- foo\n  bar', '<ul>\n<li>foo\nbar</li>\n</ul>\n'],
]);

cases('CommonMark spec: inlines', [
  ['`foo`', '<p><code>foo</code></p>\n'],
  ['`` foo ` bar ``', '<p><code>foo ` bar</code></p>\n'],
  ['`foo   bar \nbaz`', '<p><code>foo   bar  baz</code></p>\n'],
  ['`foo', '<p>`foo</p>\n'],
  ['*foo bar*', '<p><em>foo bar</em></p>\n'],
  ['a * foo bar*', '<p>a * foo bar*</p>\n'],
  ['_foo bar_', '<p><em>foo bar</em></p>\n'],
  ['foo_bar_', '<p>foo_bar_</p>\n'],
  ['5*6*78', '<p>5<em>6</em>78</p>\n'],
  ['**foo bar**', '<p><strong>foo bar</strong></p>\n'],
  ['foo**bar**', '<p>foo<strong>bar</strong></p>\n'],
  ['***strong emph***', '<p><em><strong>strong emph</strong></em></p>\n'],
  ['*foo **bar** baz*', '<p><em>foo <strong>bar</strong> baz</em></p>\n'],
  ['**foo*', '<p>*<em>foo</em></p>\n'],
  ['*foo**', '<p><em>foo</em>*</p>\n'],
  ['[link](/uri "title")', '<p><a href="/uri" title="title">link</a></p>\n'],
  ['[link](/uri)', '<p><a href="/uri">link</a></p>\n'],
  ['[link]()', '<p><a href="">link</a></p>\n'],
  ['[link](</my uri>)', '<p><a href="/my%20uri">link</a></p>\n'],
  ['[a](<b)c>)', '<p><a href="b)c">a</a></p>\n'],
  ['[link](foo(and(bar)))', '<p><a href="foo(and(bar))">link</a></p>\n'],
  ['[foo [bar](/uri)](/uri)', '<p>[foo <a href="/uri">bar</a>](/uri)</p>\n'],
  ['[foo]: /url "title"\n\n[foo]', '<p><a href="/url" title="title">foo</a></p>\n'],
  ['[foo][bar]\n\n[bar]: /url', '<p><a href="/url">foo</a></p>\n'],
  ['[Foo]\n\n[foo]: /url', '<p><a href="/url">Foo</a></p>\n'],
  ['[foo]: /a\n[foo]: /b\n\n[foo]', '<p><a href="/a">foo</a></p>\n'],
  ['[nope]', '<p>[nope]</p>\n'],
  ['![foo](/url "title")', '<p><img src="/url" alt="foo" title="title" /></p>\n'],
  ['![foo *bar*]\n\n[foo *bar*]: train.jpg "train"', '<p><img src="train.jpg" alt="foo bar" title="train" /></p>\n'],
  ['<http://foo.bar.baz>', '<p><a href="http://foo.bar.baz">http://foo.bar.baz</a></p>\n'],
  ['<foo@bar.example.com>', '<p><a href="mailto:foo@bar.example.com">foo@bar.example.com</a></p>\n'],
  ['foo  \nbaz', '<p>foo<br />\nbaz</p>\n'],
  ['foo\\\nbaz', '<p>foo<br />\nbaz</p>\n'],
  ['foo\nbaz', '<p>foo\nbaz</p>\n'],
  ['\\*not emphasized*', '<p>*not emphasized*</p>\n'],
  ['&copy; &amp; &#35; &#X22; &nosuchentity;', '<p>© &amp; # &quot; &amp;nosuchentity;</p>\n'],
]);

cases('GitHub extensions: tables, task lists, strikethrough, autolinks, footnotes', [
  ['| a | b |\n| - | - |\n| 1 | 2 |', '<table>\n<thead>\n<tr>\n<th>a</th>\n<th>b</th>\n</tr>\n</thead>\n<tbody>\n<tr>\n<td>1</td>\n<td>2</td>\n</tr>\n</tbody>\n</table>\n'],
  ['| a | b | c |\n|:--|:-:|--:|\n| x |', '<table>\n<thead>\n<tr>\n<th align="left">a</th>\n<th align="center">b</th>\n<th align="right">c</th>\n</tr>\n</thead>\n<tbody>\n<tr>\n<td align="left">x</td>\n<td align="center"></td>\n<td align="right"></td>\n</tr>\n</tbody>\n</table>\n'],
  ['| a |\n| - |\n| x \\| y |', '<table>\n<thead>\n<tr>\n<th>a</th>\n</tr>\n</thead>\n<tbody>\n<tr>\n<td>x | y</td>\n</tr>\n</tbody>\n</table>\n'],
  ['| a | b |\n| - |\n| 1 | 2 |', '<p>| a | b |\n| - |\n| 1 | 2 |</p>\n'],
  ['- [ ] foo\n- [x] bar', '<ul>\n<li><input disabled="" type="checkbox"> foo</li>\n<li><input checked="" disabled="" type="checkbox"> bar</li>\n</ul>\n'],
  ['- [x]no space', '<ul>\n<li>[x]no space</li>\n</ul>\n'],
  ['~~Hi~~ Hello, ~there~ world!', '<p><del>Hi</del> Hello, <del>there</del> world!</p>\n'],
  ['a ~~~three~~~', '<p>a ~~~three~~~</p>\n'],
  ['www.commonmark.org and https://example.com/a?b=1.', '<p><a href="http://www.commonmark.org">www.commonmark.org</a> and <a href="https://example.com/a?b=1">https://example.com/a?b=1</a>.</p>\n'],
  ['(see https://example.com/a_(b))', '<p>(see <a href="https://example.com/a_(b)">https://example.com/a_(b)</a>)</p>\n'],
  ['Here[^1] and again[^1].\n\n[^1]: The note.', '<p>Here<sup class="footnote-ref"><a href="#fn-1" id="fnref-1">1</a></sup> and again<sup class="footnote-ref"><a href="#fn-1" id="fnref-1">1</a></sup>.</p>\n<section class="footnotes">\n<ol>\n<li id="fn-1">\n<p>The note. <a href="#fnref-1" class="footnote-backref">↩</a></p>\n</li>\n</ol>\n</section>\n'],
  ['No ref[^missing].', '<p>No ref[^missing].</p>\n'],
]);

test('raw HTML is shown as text by default, can be dropped, or sent through a sanitiser you supply', () => {
  assert.equal(toHtml('<script>alert(1)</script>'), '<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>\n');
  assert.equal(toHtml('hi <img src=x onerror=alert(1)> there'), '<p>hi &lt;img src=x onerror=alert(1)&gt; there</p>\n');
  assert.equal(toHtml('<div>\nraw\n</div>\n\nafter', { rawHtml: 'omit' }), '<p>after</p>\n');
  assert.equal(toHtml('a <b>bold</b>', { rawHtml: (h) => (h === '<b>' || h === '</b>' ? h : '') }), '<p>a <b>bold</b></p>\n');
  assert.equal(toHtml('<!-- note -->\ntext'), '<p>&lt;!-- note --&gt;</p>\n<p>text</p>\n');
});

test('dangerous link and image schemes are never written; relative and safe ones are', () => {
  for (const bad of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', ' javascript:alert(1)', 'java\tscript:alert(1)', 'vbscript:x', 'data:text/html;base64,PHNjcmlwdD4=', 'file:///etc/passwd']) {
    const html = toHtml(`[x](<${bad}>) ![i](<${bad}>)`);
    assert.ok(!/href=|src=/.test(html), `${bad} -> ${html}`);
  }
  assert.equal(safeUrl('https://a.example/x?y=1#z'), 'https://a.example/x?y=1#z');
  assert.equal(safeUrl('mailto:a@b.example'), 'mailto:a@b.example');
  assert.equal(safeUrl('/relative/path'), '/relative/path');
  assert.equal(safeUrl('#frag'), '#frag');
  assert.equal(safeUrl('a b"c'), 'a%20b%22c');
  assert.equal(safeUrl('100%'), '100%25');
  assert.equal(toHtml('[x](https://a.example/"onmouseover="alert(1))'), '<p><a href="https://a.example/%22onmouseover=%22alert(1)">x</a></p>\n');
  assert.equal(toHtml('[a "b" <c>](/u "t\\"<")'), '<p><a href="/u" title="t&quot;&lt;">a &quot;b&quot; <c></a></p>\n'.replace('<c>', '&lt;c&gt;'));
});

test('external links can be marked, and attribute values are escaped', () => {
  assert.equal(toHtml('[x](https://e.example)', { externalLinks: true }), '<p><a href="https://e.example" target="_blank" rel="nofollow noopener">x</a></p>\n');
  assert.equal(toHtml('[x](/local)', { externalLinks: true }), '<p><a href="/local">x</a></p>\n');
  assert.equal(escapeHtml('<a href="x">&'), '&lt;a href=&quot;x&quot;&gt;&amp;');
});

test('positions: every block says where it came from, even nested', () => {
  const t = parse('# Title\n\nSome *text*\nmore\n\n> quoted\n\n- a\n- b\n\n```js\ncode\n```\n');
  const [h, p, q, l, c] = t.children!;
  assert.deepEqual(h!.position, { start: { line: 1, column: 1 }, end: { line: 1, column: 8 } });
  assert.deepEqual(p!.position, { start: { line: 3, column: 1 }, end: { line: 4, column: 5 } });
  assert.deepEqual(q!.position!.start, { line: 6, column: 1 });
  assert.deepEqual(q!.children![0]!.position, { start: { line: 6, column: 3 }, end: { line: 6, column: 9 } });
  assert.deepEqual([l!.position!.start.line, l!.position!.end.line], [8, 9]);
  assert.deepEqual(l!.children![1]!.position!.start, { line: 9, column: 1 });
  assert.deepEqual([c!.position!.start.line, c!.position!.end.line], [11, 13]);
  assert.equal(c!.lang, 'js');
});

test('lists know whether they are tight, and positions decide it', () => {
  const tight = parse('- a\n- b\n  - c\n').children![0]!;
  assert.equal(tight.tight, true);
  const loose = parse('- a\n\n- b\n').children![0]!;
  assert.equal(loose.tight, false);
  const looseInner = parse('- a\n\n  b\n- c\n').children![0]!;
  assert.equal(looseInner.tight, false);
  const blankInCode = parse('- ```\n  a\n\n  b\n  ```\n- c\n').children![0]!;
  assert.equal(blankInCode.tight, true, 'a blank line inside a code block does not loosen the list');
});

test('the walker visits in order, can skip subtrees, and collect and textContent work', () => {
  const t = parse('# Hi *there*\n\n- one\n- two **bold**\n');
  const seen: string[] = [];
  walk(t, { enter: (n) => { seen.push(n.type); return n.type === 'list' ? false : undefined; } });
  assert.deepEqual(seen, ['document', 'heading', 'text', 'emphasis', 'text', 'list']);
  assert.equal(collect(t, 'strong').length, 1);
  assert.equal(textContent(t.children![0]!), 'Hi there');
  assert.equal(textContent(t.children![1]!), 'one\ntwo bold');
});

test('heading ids are stable, unique, and unicode-aware', () => {
  assert.equal(slugify('Hello, World! 2'), 'hello-world-2');
  assert.equal(slugify('Café au lait'), 'café-au-lait');
  assert.equal(slugify('日本語 の 見出し'), '日本語-の-見出し');
  assert.equal(slugify('!!!'), 'section');
  const t = parse('# Intro\n## Intro\n## Intro\n### Intro 1\n# Intro 2\n');
  assert.deepEqual(headingIds(t).map((h) => h.id), ['intro', 'intro-1', 'intro-2', 'intro-1-1', 'intro-2-1']);
  assert.equal(render(parse('# A b\n'), { headingIds: true }), '<h1 id="a-b">A b</h1>\n');
});

test('front matter: scalars, lists and quoting; garbage and prototype keys are refused; body lines are mapped back', () => {
  const src = '---\ntitle: "Hello: world"\ndraft: true\nweight: 3\ntags: [a, b, 4]\nauthors:\n  - Ana\n  - Bo\nsummary:\n---\n# Body\n';
  const fm = frontMatter(src);
  assert.deepEqual({ ...fm.data }, { title: 'Hello: world', draft: true, weight: 3, tags: ['a', 'b', 4], authors: ['Ana', 'Bo'], summary: null });
  assert.equal(fm.body, '# Body\n');
  assert.equal(fm.lines, 10);
  const r = parseWithFrontMatter(src);
  assert.equal(r.tree.children![0]!.position!.start.line, 11);
  assert.deepEqual(frontMatter('no front matter\n').data, {});
  assert.equal(frontMatter('---\nnot closed\n').body, '---\nnot closed\n');
  assert.throws(() => frontMatter('---\n???\n---\n'), MarkdownError);
  assert.throws(() => frontMatter('---\n__proto__: x\n---\n'), /not allowed/);
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
});

test('hostile input: deep nesting, huge input, unclosed constructs and delimiter floods stay bounded', () => {
  assert.throws(() => parse('>'.repeat(40) + ' x'), (e: Error) => e instanceof MarkdownError && /nesting/.test(e.message));
  assert.throws(() => parse('x'.repeat(100), { maxLength: 50 }), /limit/);
  const t0 = Date.now();
  toHtml('*a '.repeat(20000));
  toHtml('['.repeat(20000));
  toHtml('`'.repeat(20000) + 'x');
  toHtml('- '.repeat(20) + 'x');
  toHtml('![a](' + '('.repeat(5000));
  assert.ok(Date.now() - t0 < 5000, 'finished quickly');
  assert.equal(toHtml('\u0000'), '<p>�</p>\n');
  assert.equal(toHtml(''), '');
  assert.equal(toHtml('a\r\nb\rc'), '<p>a\nb\nc</p>\n');
});

test('tabs in indentation work as four-column stops', () => {
  assert.equal(toHtml('\tfoo\tbaz'), '<pre><code>foo\tbaz\n</code></pre>\n');
  assert.equal(toHtml('-\tfoo'), '<ul>\n<li>foo</li>\n</ul>\n');
});

// ---------------------------------------------------------------- CommonMark conformance (examples from the specification)

cases("CommonMark spec: emphasis and strong emphasis", [
  ["a*\"foo\"*", "<p>a*&quot;foo&quot;*</p>\n"],
  ["* a *", "<ul>\n<li>a *</li>\n</ul>\n"],
  ["foo*bar*", "<p>foo<em>bar</em></p>\n"],
  ["_ foo bar_", "<p>_ foo bar_</p>\n"],
  ["a_\"foo\"_", "<p>a_&quot;foo&quot;_</p>\n"],
  ["5_6_78", "<p>5_6_78</p>\n"],
  ["пристаням_стремятся_", "<p>пристаням_стремятся_</p>\n"],
  ["aa_\"bb\"_cc", "<p>aa_&quot;bb&quot;_cc</p>\n"],
  ["foo-_(bar)_", "<p>foo-<em>(bar)</em></p>\n"],
  ["_foo*", "<p>_foo*</p>\n"],
  ["*foo bar *", "<p>*foo bar *</p>\n"],
  ["*foo bar\n*", "<p>*foo bar\n*</p>\n"],
  ["*(*foo)", "<p>*(*foo)</p>\n"],
  ["*(*foo*)*", "<p><em>(<em>foo</em>)</em></p>\n"],
  ["*foo*bar", "<p><em>foo</em>bar</p>\n"],
  ["_foo bar _", "<p>_foo bar _</p>\n"],
  ["_(_foo)", "<p>_(_foo)</p>\n"],
  ["_(_foo_)_", "<p><em>(<em>foo</em>)</em></p>\n"],
  ["_foo_bar", "<p>_foo_bar</p>\n"],
  ["_пристаням_стремятся", "<p>_пристаням_стремятся</p>\n"],
  ["_foo_bar_baz_", "<p><em>foo_bar_baz</em></p>\n"],
  ["_(bar)_.", "<p><em>(bar)</em>.</p>\n"],
  ["** foo bar**", "<p>** foo bar**</p>\n"],
  ["a**\"foo\"**", "<p>a**&quot;foo&quot;**</p>\n"],
  ["__foo bar__", "<p><strong>foo bar</strong></p>\n"],
  ["__ foo bar__", "<p>__ foo bar__</p>\n"],
  ["__\nfoo bar__", "<p>__\nfoo bar__</p>\n"],
  ["a__\"foo\"__", "<p>a__&quot;foo&quot;__</p>\n"],
  ["foo__bar__", "<p>foo__bar__</p>\n"],
  ["5__6__78", "<p>5__6__78</p>\n"],
  ["__foo, __bar__, baz__", "<p><strong>foo, <strong>bar</strong>, baz</strong></p>\n"],
  ["foo-__(bar)__", "<p>foo-<strong>(bar)</strong></p>\n"],
  ["**foo bar **", "<p>**foo bar **</p>\n"],
  ["**(**foo)", "<p>**(**foo)</p>\n"],
  ["*(**foo**)*", "<p><em>(<strong>foo</strong>)</em></p>\n"],
  ["**Gomphocarpus (*Gomphocarpus physocarpus*, syn.\n*Asclepias physocarpa*)**", "<p><strong>Gomphocarpus (<em>Gomphocarpus physocarpus</em>, syn.\n<em>Asclepias physocarpa</em>)</strong></p>\n"],
  ["**foo \"*bar*\" foo**", "<p><strong>foo &quot;<em>bar</em>&quot; foo</strong></p>\n"],
  ["**foo**bar", "<p><strong>foo</strong>bar</p>\n"],
  ["__foo bar __", "<p>__foo bar __</p>\n"],
  ["__(__foo)", "<p>__(__foo)</p>\n"],
  ["_(__foo__)_", "<p><em>(<strong>foo</strong>)</em></p>\n"],
  ["__foo__bar", "<p>__foo__bar</p>\n"],
  ["__foo__bar__baz__", "<p><strong>foo__bar__baz</strong></p>\n"],
  ["__(bar)__.", "<p><strong>(bar)</strong>.</p>\n"],
  ["*foo [bar](/url)*", "<p><em>foo <a href=\"/url\">bar</a></em></p>\n"],
  ["_foo __bar__ baz_", "<p><em>foo <strong>bar</strong> baz</em></p>\n"],
  ["_foo _bar_ baz_", "<p><em>foo <em>bar</em> baz</em></p>\n"],
  ["__foo_ bar_", "<p><em><em>foo</em> bar</em></p>\n"],
  ["*foo *bar**", "<p><em>foo <em>bar</em></em></p>\n"],
  ["*foo**bar**baz*", "<p><em>foo<strong>bar</strong>baz</em></p>\n"],
  ["*foo**bar*", "<p><em>foo**bar</em></p>\n"],
  ["***foo** bar*", "<p><em><strong>foo</strong> bar</em></p>\n"],
  ["*foo **bar***", "<p><em>foo <strong>bar</strong></em></p>\n"],
  ["*foo**bar***", "<p><em>foo<strong>bar</strong></em></p>\n"],
  ["foo***bar***baz", "<p>foo<em><strong>bar</strong></em>baz</p>\n"],
  ["foo******bar*********baz", "<p>foo<strong><strong><strong>bar</strong></strong></strong>***baz</p>\n"],
  ["*foo **bar *baz* bim** bop*", "<p><em>foo <strong>bar <em>baz</em> bim</strong> bop</em></p>\n"],
  ["*foo [*bar*](/url)*", "<p><em>foo <a href=\"/url\"><em>bar</em></a></em></p>\n"],
  ["** is not an empty emphasis", "<p>** is not an empty emphasis</p>\n"],
  ["**** is not an empty strong emphasis", "<p>**** is not an empty strong emphasis</p>\n"],
  ["**foo [bar](/url)**", "<p><strong>foo <a href=\"/url\">bar</a></strong></p>\n"],
  ["**foo\nbar**", "<p><strong>foo\nbar</strong></p>\n"],
  ["__foo _bar_ baz__", "<p><strong>foo <em>bar</em> baz</strong></p>\n"],
  ["__foo __bar__ baz__", "<p><strong>foo <strong>bar</strong> baz</strong></p>\n"],
  ["____foo__ bar__", "<p><strong><strong>foo</strong> bar</strong></p>\n"],
  ["**foo **bar****", "<p><strong>foo <strong>bar</strong></strong></p>\n"],
  ["**foo *bar* baz**", "<p><strong>foo <em>bar</em> baz</strong></p>\n"],
  ["**foo*bar*baz**", "<p><strong>foo<em>bar</em>baz</strong></p>\n"],
  ["***foo* bar**", "<p><strong><em>foo</em> bar</strong></p>\n"],
  ["**foo *bar***", "<p><strong>foo <em>bar</em></strong></p>\n"],
  ["**foo *bar **baz**\nbim* bop**", "<p><strong>foo <em>bar <strong>baz</strong>\nbim</em> bop</strong></p>\n"],
  ["**foo [*bar*](/url)**", "<p><strong>foo <a href=\"/url\"><em>bar</em></a></strong></p>\n"],
  ["__ is not an empty emphasis", "<p>__ is not an empty emphasis</p>\n"],
  ["foo ***", "<p>foo ***</p>\n"],
  ["foo *\\**", "<p>foo <em>*</em></p>\n"],
  ["foo *_*", "<p>foo <em>_</em></p>\n"],
  ["foo *****", "<p>foo *****</p>\n"],
  ["foo **\\***", "<p>foo <strong>*</strong></p>\n"],
  ["foo **_**", "<p>foo <strong>_</strong></p>\n"],
  ["**foo*", "<p>*<em>foo</em></p>\n"],
  ["*foo**", "<p><em>foo</em>*</p>\n"],
  ["***foo**", "<p>*<strong>foo</strong></p>\n"],
  ["****foo*", "<p>***<em>foo</em></p>\n"],
  ["**foo***", "<p><strong>foo</strong>*</p>\n"],
  ["*foo****", "<p><em>foo</em>***</p>\n"],
  ["foo ___", "<p>foo ___</p>\n"],
  ["foo _\\__", "<p>foo <em>_</em></p>\n"],
  ["foo _*_", "<p>foo <em>*</em></p>\n"],
  ["foo _____", "<p>foo _____</p>\n"],
  ["foo __\\___", "<p>foo <strong>_</strong></p>\n"],
  ["foo __*__", "<p>foo <strong>*</strong></p>\n"],
  ["__foo_", "<p>_<em>foo</em></p>\n"],
  ["_foo__", "<p><em>foo</em>_</p>\n"],
  ["___foo__", "<p>_<strong>foo</strong></p>\n"],
  ["____foo_", "<p>___<em>foo</em></p>\n"],
  ["__foo___", "<p><strong>foo</strong>_</p>\n"],
  ["_foo____", "<p><em>foo</em>___</p>\n"],
  ["*_foo_*", "<p><em><em>foo</em></em></p>\n"],
  ["_*foo*_", "<p><em><em>foo</em></em></p>\n"],
  ["****foo****", "<p><strong><strong>foo</strong></strong></p>\n"],
  ["______foo______", "<p><strong><strong><strong>foo</strong></strong></strong></p>\n"],
  ["***foo***", "<p><em><strong>foo</strong></em></p>\n"],
  ["_____foo_____", "<p><em><strong><strong>foo</strong></strong></em></p>\n"],
  ["*foo _bar* baz_", "<p><em>foo _bar</em> baz_</p>\n"],
  ["*foo __bar *baz bim__ bam*", "<p><em>foo <strong>bar *baz bim</strong> bam</em></p>\n"],
  ["**foo **bar baz**", "<p>**foo <strong>bar baz</strong></p>\n"],
  ["*foo *bar baz*", "<p>*foo <em>bar baz</em></p>\n"],
  ["*[bar*](/url)", "<p>*<a href=\"/url\">bar*</a></p>\n"],
  ["_foo [bar_](/url)", "<p>_foo <a href=\"/url\">bar_</a></p>\n"],
  ["**a<http://foo.bar/?q=**>", "<p>**a<a href=\"http://foo.bar/?q=**\">http://foo.bar/?q=**</a></p>\n"],
]);

cases("CommonMark spec: code spans", [
  ["` `` `", "<p><code>``</code></p>\n"],
  ["`  ``  `", "<p><code> `` </code></p>\n"],
  ["` a`", "<p><code> a</code></p>\n"],
  ["` `\n`  `", "<p><code> </code>\n<code>  </code></p>\n"],
  ["``\nfoo\nbar  \nbaz\n``", "<p><code>foo bar   baz</code></p>\n"],
  ["``\nfoo \n``", "<p><code>foo </code></p>\n"],
  ["`foo\\`bar`", "<p><code>foo\\</code>bar`</p>\n"],
  ["``foo`bar``", "<p><code>foo`bar</code></p>\n"],
  ["` foo `` bar `", "<p><code>foo `` bar</code></p>\n"],
  ["*foo`*`", "<p>*foo<code>*</code></p>\n"],
  ["[not a `link](/foo`)", "<p>[not a <code>link](/foo</code>)</p>\n"],
  ["`<a href=\"`\">`", "<p><code>&lt;a href=&quot;</code>&quot;&gt;`</p>\n"],
  ["```foo``", "<p>```foo``</p>\n"],
  ["`foo", "<p>`foo</p>\n"],
  ["`foo``bar``", "<p>`foo<code>bar</code></p>\n"],
  ["`<http://foo.bar.`baz>`", "<p><code>&lt;http://foo.bar.</code>baz&gt;`</p>\n"],
  ["<http://foo.bar.`baz>`", "<p><a href=\"http://foo.bar.%60baz\">http://foo.bar.`baz</a>`</p>\n"],
]);

cases("CommonMark spec: links and reference links", [
  ["[link](/uri \"title\")", "<p><a href=\"/uri\" title=\"title\">link</a></p>\n"],
  ["[link](/my uri)", "<p>[link](/my uri)</p>\n"],
  ["[link](</my uri>)", "<p><a href=\"/my%20uri\">link</a></p>\n"],
  ["[link](foo\nbar)", "<p>[link](foo\nbar)</p>\n"],
  ["[a](<b)c>)", "<p><a href=\"b)c\">a</a></p>\n"],
  ["[link](<foo\\>)", "<p>[link](&lt;foo&gt;)</p>\n"],
  ["[a](<b)c\n[a](<b)c>\n[a](<b>c)", "<p>[a](&lt;b)c\n[a](&lt;b)c&gt;\n[a](&lt;b&gt;c)</p>\n"],
  ["[link](\\(foo\\))", "<p><a href=\"(foo)\">link</a></p>\n"],
  ["[link](foo(and(bar)))", "<p><a href=\"foo(and(bar))\">link</a></p>\n"],
  ["[link](foo\\(and\\(bar\\))", "<p><a href=\"foo(and(bar)\">link</a></p>\n"],
  ["[link](<foo(and(bar)>)", "<p><a href=\"foo(and(bar)\">link</a></p>\n"],
  ["[link](#fragment)\n\n[link](http://example.com#fragment)\n\n[link](http://example.com?foo=3#frag)", "<p><a href=\"#fragment\">link</a></p>\n<p><a href=\"http://example.com#fragment\">link</a></p>\n<p><a href=\"http://example.com?foo=3#frag\">link</a></p>\n"],
  ["[link](foo\\bar)", "<p><a href=\"foo%5Cbar\">link</a></p>\n"],
  ["[link](foo%20b&auml;)", "<p><a href=\"foo%20b%C3%A4\">link</a></p>\n"],
  ["[link](\"title\")", "<p><a href=\"%22title%22\">link</a></p>\n"],
  ["[link](/url \"title\")\n[link](/url 'title')\n[link](/url (title))", "<p><a href=\"/url\" title=\"title\">link</a>\n<a href=\"/url\" title=\"title\">link</a>\n<a href=\"/url\" title=\"title\">link</a></p>\n"],
  ["[link](/url \"title \\\"&quot;\")", "<p><a href=\"/url\" title=\"title &quot;&quot;\">link</a></p>\n"],
  ["[link](/url \"title \"and\" title\")", "<p>[link](/url &quot;title &quot;and&quot; title&quot;)</p>\n"],
  ["[link](/url 'title \"and\" title')", "<p><a href=\"/url\" title=\"title &quot;and&quot; title\">link</a></p>\n"],
  ["[link](   /uri\n  \"title\"  )", "<p><a href=\"/uri\" title=\"title\">link</a></p>\n"],
  ["[link] (/uri)", "<p>[link] (/uri)</p>\n"],
  ["[link [foo [bar]]](/uri)", "<p><a href=\"/uri\">link [foo [bar]]</a></p>\n"],
  ["[link] bar](/uri)", "<p>[link] bar](/uri)</p>\n"],
  ["[link [bar](/uri)", "<p>[link <a href=\"/uri\">bar</a></p>\n"],
  ["[link \\[bar](/uri)", "<p><a href=\"/uri\">link [bar</a></p>\n"],
  ["[link *foo **bar** `#`*](/uri)", "<p><a href=\"/uri\">link <em>foo <strong>bar</strong> <code>#</code></em></a></p>\n"],
  ["[![moon](moon.jpg)](/uri)", "<p><a href=\"/uri\"><img src=\"moon.jpg\" alt=\"moon\" /></a></p>\n"],
  ["[foo [bar](/uri)](/uri)", "<p>[foo <a href=\"/uri\">bar</a>](/uri)</p>\n"],
  ["[foo *[bar [baz](/uri)](/uri)*](/uri)", "<p>[foo <em>[bar <a href=\"/uri\">baz</a>](/uri)</em>](/uri)</p>\n"],
  ["![[[foo](uri1)](uri2)](uri3)", "<p><img src=\"uri3\" alt=\"[foo](uri2)\" /></p>\n"],
  ["*[foo*](/uri)", "<p>*<a href=\"/uri\">foo*</a></p>\n"],
  ["[foo *bar](baz*)", "<p><a href=\"baz*\">foo *bar</a></p>\n"],
  ["*foo [bar* baz]", "<p><em>foo [bar</em> baz]</p>\n"],
  ["[foo`](/uri)`", "<p>[foo<code>](/uri)</code></p>\n"],
  ["[foo][bar]\n\n[bar]: /url \"title\"", "<p><a href=\"/url\" title=\"title\">foo</a></p>\n"],
  ["[link [foo [bar]]][ref]\n\n[ref]: /uri", "<p><a href=\"/uri\">link [foo [bar]]</a></p>\n"],
  ["[link \\[bar][ref]\n\n[ref]: /uri", "<p><a href=\"/uri\">link [bar</a></p>\n"],
  ["[foo][BaR]\n\n[bar]: /url \"title\"", "<p><a href=\"/url\" title=\"title\">foo</a></p>\n"],
  ["[Толпой][Толпой] is a Russian word.\n\n[ТОЛПОЙ]: /url", "<p><a href=\"/url\">Толпой</a> is a Russian word.</p>\n"],
  ["[Foo\n  bar]: /url\n\n[Baz][Foo bar]", "<p><a href=\"/url\">Baz</a></p>\n"],
  ["[foo] [bar]\n\n[bar]: /url \"title\"", "<p>[foo] <a href=\"/url\" title=\"title\">bar</a></p>\n"],
  ["[foo]\n[bar]\n\n[bar]: /url \"title\"", "<p>[foo]\n<a href=\"/url\" title=\"title\">bar</a></p>\n"],
  ["[foo]: /url1\n\n[foo]: /url2\n\n[bar][foo]", "<p><a href=\"/url1\">bar</a></p>\n"],
  ["[bar][foo\\!]\n\n[foo!]: /url", "<p>[bar][foo!]</p>\n"],
  ["[foo][ref[]\n\n[ref[]: /uri", "<p>[foo][ref[]</p>\n<p>[ref[]: /uri</p>\n"],
  ["[foo][ref[bar]]\n\n[ref[bar]]: /uri", "<p>[foo][ref[bar]]</p>\n<p>[ref[bar]]: /uri</p>\n"],
  ["[[[foo]]]\n\n[[[foo]]]: /url", "<p>[[[foo]]]</p>\n<p>[[[foo]]]: /url</p>\n"],
  ["[foo][ref\\[]\n\n[ref\\[]: /uri", "<p><a href=\"/uri\">foo</a></p>\n"],
  ["[bar\\\\]: /uri\n\n[bar\\\\]", "<p><a href=\"/uri\">bar\\</a></p>\n"],
  ["[]\n\n[]: /uri", "<p>[]</p>\n<p>[]: /uri</p>\n"],
  ["[\n ]\n\n[\n ]: /uri", "<p>[\n]</p>\n<p>[\n]: /uri</p>\n"],
  ["[foo][]\n\n[foo]: /url \"title\"", "<p><a href=\"/url\" title=\"title\">foo</a></p>\n"],
  ["[*foo* bar][]\n\n[*foo* bar]: /url \"title\"", "<p><a href=\"/url\" title=\"title\"><em>foo</em> bar</a></p>\n"],
  ["[Foo][]\n\n[foo]: /url \"title\"", "<p><a href=\"/url\" title=\"title\">Foo</a></p>\n"],
  ["[foo] \n[]\n\n[foo]: /url \"title\"", "<p><a href=\"/url\" title=\"title\">foo</a>\n[]</p>\n"],
  ["[foo]\n\n[foo]: /url \"title\"", "<p><a href=\"/url\" title=\"title\">foo</a></p>\n"],
  ["[*foo* bar]\n\n[*foo* bar]: /url \"title\"", "<p><a href=\"/url\" title=\"title\"><em>foo</em> bar</a></p>\n"],
  ["[[*foo* bar]]\n\n[*foo* bar]: /url \"title\"", "<p>[<a href=\"/url\" title=\"title\"><em>foo</em> bar</a>]</p>\n"],
  ["[[bar [foo]\n\n[foo]: /url", "<p>[[bar <a href=\"/url\">foo</a></p>\n"],
  ["[Foo]\n\n[foo]: /url \"title\"", "<p><a href=\"/url\" title=\"title\">Foo</a></p>\n"],
  ["[foo] bar\n\n[foo]: /url", "<p><a href=\"/url\">foo</a> bar</p>\n"],
  ["\\[foo]\n\n[foo]: /url \"title\"", "<p>[foo]</p>\n"],
  ["[foo*]: /url\n\n*[foo*]", "<p>*<a href=\"/url\">foo*</a></p>\n"],
  ["[foo][bar]\n\n[foo]: /url1\n[bar]: /url2", "<p><a href=\"/url2\">foo</a></p>\n"],
  ["[foo][]\n\n[foo]: /url1", "<p><a href=\"/url1\">foo</a></p>\n"],
  ["[foo]()\n\n[foo]: /url1", "<p><a href=\"\">foo</a></p>\n"],
  ["[foo](not a link)\n\n[foo]: /url1", "<p><a href=\"/url1\">foo</a>(not a link)</p>\n"],
  ["[foo][bar][baz]\n\n[baz]: /url", "<p>[foo]<a href=\"/url\">bar</a></p>\n"],
  ["[foo][bar][baz]\n\n[baz]: /url1\n[bar]: /url2", "<p><a href=\"/url2\">foo</a><a href=\"/url1\">baz</a></p>\n"],
  ["[foo][bar][baz]\n\n[baz]: /url1\n[foo]: /url2", "<p>[foo]<a href=\"/url1\">bar</a></p>\n"],
]);

cases("CommonMark spec: images", [
  ["![foo](/url \"title\")", "<p><img src=\"/url\" alt=\"foo\" title=\"title\" /></p>\n"],
  ["![foo *bar*][]\n\n[foo *bar*]: train.jpg \"train & tracks\"", "<p><img src=\"train.jpg\" alt=\"foo bar\" title=\"train &amp; tracks\" /></p>\n"],
  ["![foo ![bar](/url)](/url2)", "<p><img src=\"/url2\" alt=\"foo bar\" /></p>\n"],
  ["![foo [bar](/url)](/url2)", "<p><img src=\"/url2\" alt=\"foo bar\" /></p>\n"],
  ["![foo](train.jpg)", "<p><img src=\"train.jpg\" alt=\"foo\" /></p>\n"],
  ["My ![foo bar](/path/to/train.jpg  \"title\"   )", "<p>My <img src=\"/path/to/train.jpg\" alt=\"foo bar\" title=\"title\" /></p>\n"],
  ["![foo](<url>)", "<p><img src=\"url\" alt=\"foo\" /></p>\n"],
  ["![](/url)", "<p><img src=\"/url\" alt=\"\" /></p>\n"],
  ["![foo][bar]\n\n[bar]: /url", "<p><img src=\"/url\" alt=\"foo\" /></p>\n"],
  ["![foo]\n\n[foo]: /url \"title\"", "<p><img src=\"/url\" alt=\"foo\" title=\"title\" /></p>\n"],
  ["!\\[foo]\n\n[foo]: /url \"title\"", "<p>![foo]</p>\n"],
  ["\\![foo]\n\n[foo]: /url \"title\"", "<p>!<a href=\"/url\" title=\"title\">foo</a></p>\n"],
]);

cases("CommonMark spec: autolinks", [
  ["<http://foo.bar.baz/test?q=hello&id=22&boolean>", "<p><a href=\"http://foo.bar.baz/test?q=hello&amp;id=22&amp;boolean\">http://foo.bar.baz/test?q=hello&amp;id=22&amp;boolean</a></p>\n"],
  ["<MAILTO:FOO@BAR.BAZ>", "<p><a href=\"MAILTO:FOO@BAR.BAZ\">MAILTO:FOO@BAR.BAZ</a></p>\n"],
  ["<http://../>", "<p><a href=\"http://../\">http://../</a></p>\n"],
  ["<http://foo.bar/baz bim>", "<p>&lt;http://foo.bar/baz bim&gt;</p>\n"],
  ["<foo\\+@bar.example.com>", "<p>&lt;foo+@bar.example.com&gt;</p>\n"],
  ["<>", "<p>&lt;&gt;</p>\n"],
  ["<m:abc>", "<p>&lt;m:abc&gt;</p>\n"],
  ["<foo.bar.baz>", "<p>&lt;foo.bar.baz&gt;</p>\n"],
  ["http://example.com", "<p><a href=\"http://example.com\">http://example.com</a></p>\n"],
]);

cases("CommonMark spec: backslash escapes and entities", [
  ["\\!\\\"\\#\\$\\%\\&\\'\\(\\)\\*\\+\\,\\-\\.\\/\\:;\\<\\=\\>\\?\\@\\[\\\\\\]\\^\\_\\`\\{\\|\\}\\~", "<p>!&quot;#$%&amp;'()*+,-./:;&lt;=&gt;?@[\\]^_`{|}~</p>\n"],
  ["\\\t\\A\\a\\ \\3\\φ\\«", "<p>\\\t\\A\\a\\ \\3\\φ\\«</p>\n"],
  ["\\*not emphasized*\n\\<br/> not a tag\n\\[not a link](/foo)\n\\`not code`\n1\\. not a list\n\\* not a list\n\\# not a heading\n\\[foo]: /url \"not a reference\"\n\\&ouml; not a character entity", "<p>*not emphasized*\n&lt;br/&gt; not a tag\n[not a link](/foo)\n`not code`\n1. not a list\n* not a list\n# not a heading\n[foo]: /url &quot;not a reference&quot;\n&amp;ouml; not a character entity</p>\n"],
  ["\\\\*emphasis*", "<p>\\<em>emphasis</em></p>\n"],
  ["foo\\\nbar", "<p>foo<br />\nbar</p>\n"],
  ["`` \\[\\` ``", "<p><code>\\[\\`</code></p>\n"],
  ["    \\[\\]", "<pre><code>\\[\\]\n</code></pre>\n"],
  ["<http://example.com?find=\\*>", "<p><a href=\"http://example.com?find=%5C*\">http://example.com?find=\\*</a></p>\n"],
  ["<a href=\"/bar\\/)\">", "<p>&lt;a href=&quot;/bar\\/)&quot;&gt;</p>\n"],
  ["[foo](/bar\\* \"ti\\*tle\")", "<p><a href=\"/bar*\" title=\"ti*tle\">foo</a></p>\n"],
  ["[foo]\n\n[foo]: /bar\\* \"ti\\*tle\"", "<p><a href=\"/bar*\" title=\"ti*tle\">foo</a></p>\n"],
  ["``` foo\\+bar\nfoo\n```", "<pre><code class=\"language-foo+bar\">foo\n</code></pre>\n"],
  ["&#35; &#1234; &#992; &#0;", "<p># Ӓ Ϡ �</p>\n"],
  ["&#X22; &#XD06; &#xcab;", "<p>&quot; ആ ಫ</p>\n"],
  ["&nbsp &x; &#; &#x;\n&#87654321;\n&#abcdef0;\n&ThisIsNotDefined; &hi?;", "<p>&amp;nbsp &amp;x; &amp;#; &amp;#x;\n&amp;#87654321;\n&amp;#abcdef0;\n&amp;ThisIsNotDefined; &amp;hi?;</p>\n"],
  ["&copy", "<p>&amp;copy</p>\n"],
  ["&MadeUpEntity;", "<p>&amp;MadeUpEntity;</p>\n"],
  ["[foo](/f&ouml;&ouml; \"f&ouml;&ouml;\")", "<p><a href=\"/f%C3%B6%C3%B6\" title=\"föö\">foo</a></p>\n"],
  ["``` f&ouml;&ouml;\nfoo\n```", "<pre><code class=\"language-föö\">foo\n</code></pre>\n"],
  ["`f&ouml;&ouml;`", "<p><code>f&amp;ouml;&amp;ouml;</code></p>\n"],
  ["    f&ouml;f&ouml;", "<pre><code>f&amp;ouml;f&amp;ouml;\n</code></pre>\n"],
  ["&#42;foo&#42;\n*foo*", "<p>*foo*\n<em>foo</em></p>\n"],
  ["&#42; foo\n\n* foo", "<p>* foo</p>\n<ul>\n<li>foo</li>\n</ul>\n"],
  ["foo&#10;&#10;bar", "<p>foo\n\nbar</p>\n"],
  ["&#9;foo", "<p>\tfoo</p>\n"],
  ["[a](url &quot;tit&quot;)", "<p>[a](url &quot;tit&quot;)</p>\n"],
]);

cases("CommonMark spec: hard and soft line breaks", [
  ["foo  \nbaz", "<p>foo<br />\nbaz</p>\n"],
  ["foo       \nbaz", "<p>foo<br />\nbaz</p>\n"],
  ["foo \nbaz", "<p>foo\nbaz</p>\n"],
  ["foo  \n     bar", "<p>foo<br />\nbar</p>\n"],
  ["foo\\\n     bar", "<p>foo<br />\nbar</p>\n"],
  ["*foo  \nbar*", "<p><em>foo<br />\nbar</em></p>\n"],
  ["*foo\\\nbar*", "<p><em>foo<br />\nbar</em></p>\n"],
  ["`code  \nspan`", "<p><code>code   span</code></p>\n"],
  ["`code\\\nspan`", "<p><code>code\\ span</code></p>\n"],
  ["<a href=\"foo  \nbar\">", "<p>&lt;a href=&quot;foo  \nbar&quot;&gt;</p>\n"],
  ["foo\\", "<p>foo\\</p>\n"],
  ["foo  ", "<p>foo</p>\n"],
  ["### foo\\", "<h3>foo\\</h3>\n"],
  ["### foo  ", "<h3>foo</h3>\n"],
  ["foo\nbaz", "<p>foo\nbaz</p>\n"],
  ["foo \n baz", "<p>foo\nbaz</p>\n"],
  ["hello $.;'there", "<p>hello $.;'there</p>\n"],
  ["Foo χρῆν", "<p>Foo χρῆν</p>\n"],
  ["Multiple     spaces", "<p>Multiple     spaces</p>\n"],
]);

cases("CommonMark spec: GitHub extensions: strikethrough, bare URL autolinks, task lists", [
  ["~~Hi~~ Hello, ~there~ world!", "<p><del>Hi</del> Hello, <del>there</del> world!</p>\n"],
  ["This ~~has a\n\nnew paragraph~~.", "<p>This ~~has a</p>\n<p>new paragraph~~.</p>\n"],
  ["www.commonmark.org", "<p><a href=\"http://www.commonmark.org\">www.commonmark.org</a></p>\n"],
  ["Visit www.commonmark.org/help for more information.", "<p>Visit <a href=\"http://www.commonmark.org/help\">www.commonmark.org/help</a> for more information.</p>\n"],
  ["Visit www.commonmark.org.\n\nVisit www.commonmark.org/a.b.", "<p>Visit <a href=\"http://www.commonmark.org\">www.commonmark.org</a>.</p>\n<p>Visit <a href=\"http://www.commonmark.org/a.b\">www.commonmark.org/a.b</a>.</p>\n"],
  ["www.google.com/search?q=Markup+(business)\n\nwww.google.com/search?q=Markup+(business)))\n\n(www.google.com/search?q=Markup+(business))\n\n(www.google.com/search?q=Markup+(business)", "<p><a href=\"http://www.google.com/search?q=Markup+(business)\">www.google.com/search?q=Markup+(business)</a></p>\n<p><a href=\"http://www.google.com/search?q=Markup+(business)\">www.google.com/search?q=Markup+(business)</a>))</p>\n<p>(<a href=\"http://www.google.com/search?q=Markup+(business)\">www.google.com/search?q=Markup+(business)</a>)</p>\n<p>(<a href=\"http://www.google.com/search?q=Markup+(business)\">www.google.com/search?q=Markup+(business)</a></p>\n"],
  ["- [ ] foo\n- [x] bar", "<ul>\n<li><input disabled=\"\" type=\"checkbox\"> foo</li>\n<li><input checked=\"\" disabled=\"\" type=\"checkbox\"> bar</li>\n</ul>\n"],
]);

cases("CommonMark spec: list items and lists", [
  ["- foo\n\n      bar\n", "<ul>\n<li>\n<p>foo</p>\n<pre><code>bar\n</code></pre>\n</li>\n</ul>\n"],
  ["1.  A paragraph\n    with two lines.\n\n        indented code\n\n    > A block quote.", "<ol>\n<li>\n<p>A paragraph\nwith two lines.</p>\n<pre><code>indented code\n</code></pre>\n<blockquote>\n<p>A block quote.</p>\n</blockquote>\n</li>\n</ol>\n"],
  ["- one\n\n two", "<ul>\n<li>one</li>\n</ul>\n<p>two</p>\n"],
  ["> 1. > Blockquote\ncontinued here.", "<blockquote>\n<ol>\n<li>\n<blockquote>\n<p>Blockquote\ncontinued here.</p>\n</blockquote>\n</li>\n</ol>\n</blockquote>\n"],
  ["- foo\n  - bar\n    - baz\n      - boo", "<ul>\n<li>foo\n<ul>\n<li>bar\n<ul>\n<li>baz\n<ul>\n<li>boo</li>\n</ul>\n</li>\n</ul>\n</li>\n</ul>\n</li>\n</ul>\n"],
  ["10) foo\n    - bar", "<ol start=\"10\">\n<li>foo\n<ul>\n<li>bar</li>\n</ul>\n</li>\n</ol>\n"],
  ["- # Foo\n- Bar\n  ---\n  baz", "<ul>\n<li>\n<h1>Foo</h1>\n</li>\n<li>\n<h2>Bar</h2>\nbaz</li>\n</ul>\n"],
  ["- foo\n-\n- bar", "<ul>\n<li>foo</li>\n<li></li>\n<li>bar</li>\n</ul>\n"],
  ["1. foo\n2.\n3. bar", "<ol>\n<li>foo</li>\n<li></li>\n<li>bar</li>\n</ol>\n"],
  ["*", "<ul>\n<li></li>\n</ul>\n"],
  ["foo\n*\n\nfoo\n1.", "<p>foo\n*</p>\n<p>foo\n1.</p>\n"],
  ["- a\n - b\n  - c\n   - d\n    - e", "<ul>\n<li>a</li>\n<li>b</li>\n<li>c</li>\n<li>d\n- e</li>\n</ul>\n"],
  ["1. a\n\n  2. b\n\n    3. c", "<ol>\n<li>\n<p>a</p>\n</li>\n<li>\n<p>b</p>\n</li>\n</ol>\n<pre><code>3. c\n</code></pre>\n"],
  ["- a\n- b\n\n- c", "<ul>\n<li>\n<p>a</p>\n</li>\n<li>\n<p>b</p>\n</li>\n<li>\n<p>c</p>\n</li>\n</ul>\n"],
  ["* a\n*\n\n* c", "<ul>\n<li>\n<p>a</p>\n</li>\n<li></li>\n<li>\n<p>c</p>\n</li>\n</ul>\n"],
  ["- a\n- b\n\n  c\n- d", "<ul>\n<li>\n<p>a</p>\n</li>\n<li>\n<p>b</p>\n<p>c</p>\n</li>\n<li>\n<p>d</p>\n</li>\n</ul>\n"],
  ["- a\n  > b\n  ```\n  c\n  ```\n- d", "<ul>\n<li>a\n<blockquote>\n<p>b</p>\n</blockquote>\n<pre><code>c\n</code></pre>\n</li>\n<li>d</li>\n</ul>\n"],
  ["- a", "<ul>\n<li>a</li>\n</ul>\n"],
  ["- a\n  - b", "<ul>\n<li>a\n<ul>\n<li>b</li>\n</ul>\n</li>\n</ul>\n"],
  ["1. ```\n   foo\n   ```\n\n   bar", "<ol>\n<li>\n<pre><code>foo\n</code></pre>\n<p>bar</p>\n</li>\n</ol>\n"],
  ["* foo\n  * bar\n\n  baz", "<ul>\n<li>\n<p>foo</p>\n<ul>\n<li>bar</li>\n</ul>\n<p>baz</p>\n</li>\n</ul>\n"],
  ["- a\n  - b\n  - c\n\n- d\n  - e\n  - f", "<ul>\n<li>\n<p>a</p>\n<ul>\n<li>b</li>\n<li>c</li>\n</ul>\n</li>\n<li>\n<p>d</p>\n<ul>\n<li>e</li>\n<li>f</li>\n</ul>\n</li>\n</ul>\n"],
]);

cases("CommonMark spec: block quotes", [
  ["> # Foo\n> bar\n> baz", "<blockquote>\n<h1>Foo</h1>\n<p>bar\nbaz</p>\n</blockquote>\n"],
  ["># Foo\n>bar\n> baz", "<blockquote>\n<h1>Foo</h1>\n<p>bar\nbaz</p>\n</blockquote>\n"],
  ["    > # Foo\n    > bar\n    > baz", "<pre><code>&gt; # Foo\n&gt; bar\n&gt; baz\n</code></pre>\n"],
  ["> - foo\n- bar", "<blockquote>\n<ul>\n<li>foo</li>\n</ul>\n</blockquote>\n<ul>\n<li>bar</li>\n</ul>\n"],
  ["> ```\nfoo\n```", "<blockquote>\n<pre><code></code></pre>\n</blockquote>\n<p>foo</p>\n<pre><code></code></pre>\n"],
  ["> foo\n    - bar", "<blockquote>\n<p>foo\n- bar</p>\n</blockquote>\n"],
  [">", "<blockquote>\n</blockquote>\n"],
  [">\n>  \n> ", "<blockquote>\n</blockquote>\n"],
  ["> foo\n---", "<blockquote>\n<p>foo</p>\n</blockquote>\n<hr />\n"],
  ["> foo\n\n> bar", "<blockquote>\n<p>foo</p>\n</blockquote>\n<blockquote>\n<p>bar</p>\n</blockquote>\n"],
  ["> foo\n> bar", "<blockquote>\n<p>foo\nbar</p>\n</blockquote>\n"],
  ["> foo\n>\n> bar", "<blockquote>\n<p>foo</p>\n<p>bar</p>\n</blockquote>\n"],
  ["foo\n> bar", "<p>foo</p>\n<blockquote>\n<p>bar</p>\n</blockquote>\n"],
  ["> aaa\n***\n> bbb", "<blockquote>\n<p>aaa</p>\n</blockquote>\n<hr />\n<blockquote>\n<p>bbb</p>\n</blockquote>\n"],
  ["> bar\n\nbaz", "<blockquote>\n<p>bar</p>\n</blockquote>\n<p>baz</p>\n"],
  ["> bar\n>\nbaz", "<blockquote>\n<p>bar</p>\n</blockquote>\n<p>baz</p>\n"],
  ["> > > foo\nbar", "<blockquote>\n<blockquote>\n<blockquote>\n<p>foo\nbar</p>\n</blockquote>\n</blockquote>\n</blockquote>\n"],
  [">>> foo\n> bar\n>>baz", "<blockquote>\n<blockquote>\n<blockquote>\n<p>foo\nbar\nbaz</p>\n</blockquote>\n</blockquote>\n</blockquote>\n"],
  [">     code\n\n>    not code", "<blockquote>\n<pre><code>code\n</code></pre>\n</blockquote>\n<blockquote>\n<p>not code</p>\n</blockquote>\n"],
]);

cases("CommonMark spec: setext headings and thematic breaks", [
  ["Foo\n---\nBar\n---\nBaz\n===", "<h2>Foo</h2>\n<h2>Bar</h2>\n<h1>Baz</h1>\n"],
  ["\n====", "<p>====</p>\n"],
  ["---\n---", "<hr />\n<hr />\n"],
  ["- foo\n-----", "<ul>\n<li>foo</li>\n</ul>\n<hr />\n"],
  ["    foo\n---", "<pre><code>foo\n</code></pre>\n<hr />\n"],
  ["> Foo\n---", "<blockquote>\n<p>Foo</p>\n</blockquote>\n<hr />\n"],
  ["Foo\n\nbar\n---\nbaz", "<p>Foo</p>\n<h2>bar</h2>\n<p>baz</p>\n"],
  ["Foo\n    ---", "<p>Foo\n---</p>\n"],
  ["Foo\\\n----", "<h2>Foo\\</h2>\n"],
  ["`Foo\n----\n`\n\n<a title=\"a lot\n---\nof dashes\"/>", "<h2>`Foo</h2>\n<p>`</p>\n<h2>&lt;a title=&quot;a lot</h2>\n<p>of dashes&quot;/&gt;</p>\n"],
  ["Foo  \n-----", "<h2>Foo</h2>\n"],
  ["Foo\n= =\n\nFoo\n--- -", "<p>Foo\n= =</p>\n<p>Foo</p>\n<hr />\n"],
  ["Foo\n   ----      ", "<h2>Foo</h2>\n"],
  ["Foo\n\\---", "<p>Foo\n---</p>\n"],
  ["- Foo\n---", "<ul>\n<li>Foo</li>\n</ul>\n<hr />\n"],
  ["+++", "<p>+++</p>\n"],
  ["===", "<p>===</p>\n"],
  ["***\n***\n***", "<hr />\n<hr />\n<hr />\n"],
  ["- foo\n***\n- bar", "<ul>\n<li>foo</li>\n</ul>\n<hr />\n<ul>\n<li>bar</li>\n</ul>\n"],
  ["Foo\n***\nbar", "<p>Foo</p>\n<hr />\n<p>bar</p>\n"],
  ["* Foo\n* * *\n* Bar", "<ul>\n<li>Foo</li>\n</ul>\n<hr />\n<ul>\n<li>Bar</li>\n</ul>\n"],
  [" ***\n  ***\n   ***", "<hr />\n<hr />\n<hr />\n"],
  ["    ***", "<pre><code>***\n</code></pre>\n"],
  ["Foo\n    ***", "<p>Foo\n***</p>\n"],
  [" - - -", "<hr />\n"],
  ["_ _ _ _ a\n\na------\n\n---a---", "<p>_ _ _ _ a</p>\n<p>a------</p>\n<p>---a---</p>\n"],
  ["- foo\n\n\tbar", "<ul>\n<li>\n<p>foo</p>\n<p>bar</p>\n</li>\n</ul>\n"],
  ["  - foo\n\n\tbar", "<ul>\n<li>\n<p>foo</p>\n<p>bar</p>\n</li>\n</ul>\n"],
  ["#\tFoo", "<h1>Foo</h1>\n"],
  ["*\t*\t*\t", "<hr />\n"],
]);

cases("CommonMark spec: indented code", [
  ["    chunk1\n\n    chunk2\n  \n \n \n    chunk3", "<pre><code>chunk1\n\nchunk2\n\n\n\nchunk3\n</code></pre>\n"],
  ["    chunk1\n      \n      chunk2", "<pre><code>chunk1\n  \n  chunk2\n</code></pre>\n"],
  ["Foo\n    bar", "<p>Foo\nbar</p>\n"],
  ["    foo\nbar", "<pre><code>foo\n</code></pre>\n<p>bar</p>\n"],
  ["# Foo\n    bar\n* * *\n    baz", "<h1>Foo</h1>\n<pre><code>bar\n</code></pre>\n<hr />\n<pre><code>baz\n</code></pre>\n"],
  ["\n    \n    foo\n    \n\n", "<pre><code>foo\n</code></pre>\n"],
  ["    foo  ", "<pre><code>foo  \n</code></pre>\n"],
]);

cases("CommonMark spec: fenced code", [
  ["```\n<\n >\n```", "<pre><code>&lt;\n &gt;\n</code></pre>\n"],
  ["~~~\n<\n >\n~~~", "<pre><code>&lt;\n &gt;\n</code></pre>\n"],
  ["```\naaa\n~~~\n```", "<pre><code>aaa\n~~~\n</code></pre>\n"],
  ["````\naaa\n```\n``````", "<pre><code>aaa\n```\n</code></pre>\n"],
  ["~~~~\naaa\n~~~\n~~~~", "<pre><code>aaa\n~~~\n</code></pre>\n"],
  ["`````\n\n```\naaa", "<pre><code>\n```\naaa\n</code></pre>\n"],
  ["> ```\n> aaa\n\nbbb", "<blockquote>\n<pre><code>aaa\n</code></pre>\n</blockquote>\n<p>bbb</p>\n"],
  ["```\n\n  \n```", "<pre><code>\n  \n</code></pre>\n"],
  [" ```\n aaa\naaa\n```", "<pre><code>aaa\naaa\n</code></pre>\n"],
  ["  ```\naaa\n  aaa\naaa\n  ```", "<pre><code>aaa\naaa\naaa\n</code></pre>\n"],
  ["   ```\n   aaa\n    aaa\n  aaa\n   ```", "<pre><code>aaa\n aaa\naaa\n</code></pre>\n"],
  ["    ```\n    aaa\n    ```", "<pre><code>```\naaa\n```\n</code></pre>\n"],
  ["```\naaa\n  ```", "<pre><code>aaa\n</code></pre>\n"],
  ["   ```\naaa\n  ```", "<pre><code>aaa\n</code></pre>\n"],
  ["```\naaa\n    ```", "<pre><code>aaa\n    ```\n</code></pre>\n"],
  ["``` ```\naaa", "<p><code> </code>\naaa</p>\n"],
  ["~~~~~~\naaa\n~~~ ~~", "<pre><code>aaa\n~~~ ~~\n</code></pre>\n"],
  ["foo\n```\nbar\n```\nbaz", "<p>foo</p>\n<pre><code>bar\n</code></pre>\n<p>baz</p>\n"],
  ["foo\n---\n~~~\nbar\n~~~\n# baz", "<h2>foo</h2>\n<pre><code>bar\n</code></pre>\n<h1>baz</h1>\n"],
  ["```ruby\ndef foo(x)\n  return 3\nend\n```", "<pre><code class=\"language-ruby\">def foo(x)\n  return 3\nend\n</code></pre>\n"],
  ["~~~~    ruby startline=3 $%@#$\ndef foo(x)\n  return 3\nend\n~~~~~~~", "<pre><code class=\"language-ruby\">def foo(x)\n  return 3\nend\n</code></pre>\n"],
  ["````;\n````", "<pre><code class=\"language-;\"></code></pre>\n"],
  ["``` aa ```\nfoo", "<p><code>aa</code>\nfoo</p>\n"],
  ["~~~ aa ``` ~~~\nfoo\n~~~", "<pre><code class=\"language-aa\">foo\n</code></pre>\n"],
  ["```\n``` aaa\n```", "<pre><code>``` aaa\n</code></pre>\n"],
]);

cases("CommonMark spec: ATX headings", [
  ["# foo\n## foo\n### foo\n#### foo\n##### foo\n###### foo", "<h1>foo</h1>\n<h2>foo</h2>\n<h3>foo</h3>\n<h4>foo</h4>\n<h5>foo</h5>\n<h6>foo</h6>\n"],
  ["#\tfoo", "<h1>foo</h1>\n"],
  ["\\## foo", "<p>## foo</p>\n"],
  ["# foo *bar* \\*baz\\*", "<h1>foo <em>bar</em> *baz*</h1>\n"],
  ["#                  foo                     ", "<h1>foo</h1>\n"],
  [" ### foo\n  ## foo\n   # foo", "<h3>foo</h3>\n<h2>foo</h2>\n<h1>foo</h1>\n"],
  ["    # foo", "<pre><code># foo\n</code></pre>\n"],
  ["foo\n    # bar", "<p>foo\n# bar</p>\n"],
  ["## foo ##\n  ###   bar    ###", "<h2>foo</h2>\n<h3>bar</h3>\n"],
  ["# foo ##################################\n##### foo ##", "<h1>foo</h1>\n<h5>foo</h5>\n"],
  ["### foo ###     ", "<h3>foo</h3>\n"],
  ["### foo ### b", "<h3>foo ### b</h3>\n"],
  ["# foo#", "<h1>foo#</h1>\n"],
  ["### foo \\###", "<h3>foo ###</h3>\n"],
  ["## foo #\\##", "<h2>foo ###</h2>\n"],
  ["# foo \\#", "<h1>foo #</h1>\n"],
  ["****\n## foo\n****", "<hr />\n<h2>foo</h2>\n<hr />\n"],
  ["Foo bar\n# baz\nBar foo", "<p>Foo bar</p>\n<h1>baz</h1>\n<p>Bar foo</p>\n"],
  ["## \n#\n### ###", "<h2></h2>\n<h1></h1>\n<h3></h3>\n"],
]);

cases("CommonMark spec: link reference definitions", [
  ["[foo]: /url \"title\"\n\n[foo]", "<p><a href=\"/url\" title=\"title\">foo</a></p>\n"],
  ["   [foo]: \n      /url  \n           'the title'  \n\n[foo]", "<p><a href=\"/url\" title=\"the title\">foo</a></p>\n"],
  ["[Foo*bar\\]]:my_(url) 'title (with parens)'\n\n[Foo*bar\\]]", "<p><a href=\"my_(url)\" title=\"title (with parens)\">Foo*bar]</a></p>\n"],
  ["[Foo bar]:\n<my url>\n'title'\n\n[Foo bar]", "<p><a href=\"my%20url\" title=\"title\">Foo bar</a></p>\n"],
  ["[foo]: /url '\ntitle\nline1\nline2\n'\n\n[foo]", "<p><a href=\"/url\" title=\"\ntitle\nline1\nline2\n\">foo</a></p>\n"],
  ["[foo]: /url 'title\n\nwith blank line'\n\n[foo]", "<p>[foo]: /url 'title</p>\n<p>with blank line'</p>\n<p>[foo]</p>\n"],
  ["[foo]:\n/url\n\n[foo]", "<p><a href=\"/url\">foo</a></p>\n"],
  ["[foo]:\n\n[foo]", "<p>[foo]:</p>\n<p>[foo]</p>\n"],
  ["[foo]: <>\n\n[foo]", "<p><a href=\"\">foo</a></p>\n"],
  ["[foo]: /url\\bar\\*baz \"foo\\\"bar\\baz\"\n\n[foo]", "<p><a href=\"/url%5Cbar*baz\" title=\"foo&quot;bar\\baz\">foo</a></p>\n"],
  ["[foo]\n\n[foo]: url", "<p><a href=\"url\">foo</a></p>\n"],
  ["[foo]: /url \"title\" ok", "<p>[foo]: /url &quot;title&quot; ok</p>\n"],
  ["[foo]: /url\n\"title\" ok", "<p>&quot;title&quot; ok</p>\n"],
  ["    [foo]: /url \"title\"\n\n[foo]", "<pre><code>[foo]: /url &quot;title&quot;\n</code></pre>\n<p>[foo]</p>\n"],
  ["[foo]: /foo-url \"foo\"\n[bar]: /bar-url\n  \"bar\"\n[baz]: /baz-url\n\n[foo],\n[bar],\n[baz]", "<p><a href=\"/foo-url\" title=\"foo\">foo</a>,\n<a href=\"/bar-url\" title=\"bar\">bar</a>,\n<a href=\"/baz-url\">baz</a></p>\n"],
  ["[foo]\n\n> [foo]: /url", "<p><a href=\"/url\">foo</a></p>\n<blockquote>\n</blockquote>\n"],
]);

cases("CommonMark spec: paragraphs and blank lines", [
  ["aaa\n\n\nbbb", "<p>aaa</p>\n<p>bbb</p>\n"],
  ["  aaa\n bbb", "<p>aaa\nbbb</p>\n"],
  ["aaa\n             bbb\n                                       ccc", "<p>aaa\nbbb\nccc</p>\n"],
  ["   aaa\nbbb", "<p>aaa\nbbb</p>\n"],
  ["    aaa\nbbb", "<pre><code>aaa\n</code></pre>\n<p>bbb</p>\n"],
  ["aaa     \nbbb     ", "<p>aaa<br />\nbbb</p>\n"],
  ["  \n\naaa\n  \n\n# aaa\n\n  ", "<p>aaa</p>\n<h1>aaa</h1>\n"],
]);

// ---------------------------------------------------------------- hostile input: time, stack and scheme safety

/** Milliseconds `f` takes, best of three, so that a loaded machine does not fail a linear parser. */
const timed = (f: () => void): number => {
  let best = Infinity;
  for (let k = 0; k < 3; k++) {
    const t0 = performance.now();
    f();
    best = Math.min(best, performance.now() - t0);
  }
  return best;
};

/** Parsing must stay near-linear: ten times the input may not take anywhere near a hundred times the time (the slack covers a loaded machine). */
const linear = (name: string, make: (n: number) => string, small = 4000) => {
  test(`linear time: ${name}`, () => {
    const a = make(small);
    const b = make(small * 10);
    toHtml(a);
    const t1 = Math.max(timed(() => toHtml(a)), 20);
    const t2 = timed(() => toHtml(b));
    assert.ok(t2 < t1 * 30 + 1000, `${name}: ${small} chars took ${t1.toFixed(1)}ms, ${small * 10} took ${t2.toFixed(1)}ms`);
  });
};

linear('a long URL ending in unbalanced parentheses', (n) => 'www.a.b' + ')'.repeat(n));
linear('a long URL ending in punctuation', (n) => 'https://a.b' + '.'.repeat(n));
linear('a long run of spaces inside a paragraph', (n) => 'a' + ' '.repeat(n) + 'b');
linear('a long run of spaces inside a heading', (n) => '# a' + ' '.repeat(n) + 'b');
linear('a long run of spaces before a line break', (n) => ('a' + ' '.repeat(n / 10) + 'b\n').repeat(10));
linear('heading closing sequences', (n) => '# a' + ' #'.repeat(n / 2) + 'b');
linear('open brackets closed without a destination', (n) => '['.repeat(n / 2) + ']'.repeat(n / 2));
linear('repeated link openers with unbalanced parentheses', (n) => '[a]('.repeat(n / 4));
linear('repeated angle-bracket destinations', (n) => '[a](<'.repeat(n / 5));
linear('repeated parenthesised titles', (n) => '[a](b ('.repeat(n / 7));
linear('repeated inline HTML comments that never close', (n) => 'a ' + '<!--'.repeat(n / 4));
linear('repeated processing instructions that never close', (n) => 'a ' + '<?'.repeat(n / 2));
linear('repeated declarations that never close', (n) => 'a ' + '<!A'.repeat(n / 3));
linear('repeated unmatched code span openers', (n) => '`a``b'.repeat(n / 5));
linear('emphasis delimiter floods', (n) => '*a_'.repeat(n / 3));
linear('strikethrough floods', (n) => '~a'.repeat(n / 2));
linear('reference links', (n) => '[a][b]'.repeat(n / 6));
linear('many list items', (n) => '- a\n'.repeat(n / 4));
linear('long lazy block quotes', (n) => '> a\n'.repeat(n / 4));
linear('table rows', (n) => '|a|b|\n|-|-|\n' + '|1|2|\n'.repeat(n / 6));
linear('many link reference definitions', (n) => '[a]: /u\n'.repeat(n / 8) + 'x');

test('images and brackets cannot nest without bound: no stack overflow, and the output stays well formed', () => {
  const deep = 5000;
  const html = toHtml('!['.repeat(deep) + 'a' + '](b)'.repeat(deep));
  assert.ok(html.startsWith('<p>') && html.endsWith('</p>\n'));
  assert.ok((html.match(/<img /g) ?? []).length <= 64, 'image nesting is capped');
  assert.doesNotThrow(() => toHtml('['.repeat(100000) + 'a' + ']'.repeat(100000)));
  // Below the cap nothing changes.
  assert.equal(toHtml('![a ![b ![c](/3)](/2)](/1)'), '<p><img src="/1" alt="a b c" /></p>\n');
  const t = parse('![' .repeat(40) + 'x' + '](/u)'.repeat(40));
  assert.equal(collect(t, 'image').length, 40);
});

test('deeply nested emphasis, quotes and lists stay inside the limits', () => {
  assert.doesNotThrow(() => toHtml('*a '.repeat(1400) + 'b' + ' a*'.repeat(1400)));
  assert.doesNotThrow(() => toHtml('**a*'.repeat(700) + 'b' + '*a**'.repeat(700)));
  assert.doesNotThrow(() => toHtml('- '.repeat(32) + 'x'));
  assert.throws(() => parse('- '.repeat(40) + 'x'), MarkdownError);
  assert.throws(() => parse('> '.repeat(40) + 'x'), /nesting deeper than 32/);
  assert.doesNotThrow(() => parse('> '.repeat(40) + 'x', { maxDepth: 64 }));
  assert.throws(() => parse('> > x', { maxDepth: 1 }), MarkdownError);
});

test('link destinations: escaped angle brackets, nested parentheses and the title forms', () => {
  assert.equal(toHtml('[link](<foo\\>)'), '<p>[link](&lt;foo&gt;)</p>\n');
  assert.equal(toHtml('[a](<b\\>c>)'), '<p><a href="b%3Ec">a</a></p>\n');
  assert.equal(toHtml('[a](<b<c>)'), '<p>[a](&lt;b&lt;c&gt;)</p>\n');
  assert.equal(toHtml('[a](<b\nc>)'), '<p>[a](&lt;b\nc&gt;)</p>\n');
  assert.equal(toHtml('[a](<b'), '<p>[a](&lt;b</p>\n');
  assert.equal(toHtml('[a](' + '('.repeat(32) + 'x' + ')'.repeat(32) + ')'), `<p><a href="${'('.repeat(32)}x${')'.repeat(32)}">a</a></p>\n`);
  assert.equal(toHtml('[a](' + '('.repeat(33) + 'x' + ')'.repeat(33) + ')'), `<p>[a](${'('.repeat(33)}x${')'.repeat(33)})</p>\n`);
  assert.equal(toHtml('[a](b (c (d))'), '<p>[a](b (c (d))</p>\n');
  assert.equal(toHtml('[a](b (c\\(d))'), '<p><a href="b" title="c(d">a</a></p>\n');
  assert.equal(toHtml('[a](b "c)'), '<p>[a](b &quot;c)</p>\n');
  assert.equal(toHtml('[a](b"c")'), '<p><a href="b%22c%22">a</a></p>\n');
  assert.equal(toHtml('[a](b "c"d)'), '<p>[a](b &quot;c&quot;d)</p>\n');
});

test('raw HTML in inlines: comments, processing instructions and declarations are found, unterminated ones are text', () => {
  const pass = (h: string) => h;
  assert.equal(toHtml('a <!-- x --> b', { rawHtml: pass }), '<p>a <!-- x --> b</p>\n');
  assert.equal(toHtml('a <!----> b', { rawHtml: pass }), '<p>a <!----> b</p>\n');
  assert.equal(toHtml('a <!--> b', { rawHtml: pass }), '<p>a &lt;!--&gt; b</p>\n');
  assert.equal(toHtml('a <!---> b', { rawHtml: pass }), '<p>a &lt;!---&gt; b</p>\n');
  assert.equal(toHtml('a <? x ?> b', { rawHtml: pass }), '<p>a <? x ?> b</p>\n');
  assert.equal(toHtml('a <??> b', { rawHtml: pass }), '<p>a <??> b</p>\n');
  assert.equal(toHtml('a <?> b', { rawHtml: pass }), '<p>a &lt;?&gt; b</p>\n');
  assert.equal(toHtml('a <!DOCTYPE html> b', { rawHtml: pass }), '<p>a <!DOCTYPE html> b</p>\n');
  assert.equal(toHtml('a <!doctype html> b', { rawHtml: pass }), '<p>a &lt;!doctype html&gt; b</p>\n');
  assert.equal(toHtml('a <!-- x b', { rawHtml: pass }), '<p>a &lt;!-- x b</p>\n');
  assert.equal(toHtml('a <? x b', { rawHtml: pass }), '<p>a &lt;? x b</p>\n');
  assert.equal(toHtml('a <!A b', { rawHtml: pass }), '<p>a &lt;!A b</p>\n');
  // An unterminated comment does not hide a terminated one of another kind that follows.
  assert.equal(toHtml('x <!-- a <? b ?> c', { rawHtml: pass }), '<p>x &lt;!-- a <? b ?> c</p>\n');
  assert.equal(toHtml('x <a href="u" b>y</a> <br/> <i>', { rawHtml: pass }), '<p>x <a href="u" b>y</a> <br/> <i></p>\n');
  assert.equal(toHtml("x <a b='1' c=2 d=\"3\">", { rawHtml: pass }), "<p>x <a b='1' c=2 d=\"3\"></p>\n");
  assert.equal(toHtml('x <a b=">', { rawHtml: pass }), '<p>x &lt;a b=&quot;&gt;</p>\n');
  assert.equal(toHtml('<33>', { rawHtml: pass }), '<p>&lt;33&gt;</p>\n');
});

test('bare URL autolinks: trailing punctuation and parentheses come off one at a time', () => {
  assert.equal(toHtml('see www.a.b)).'), '<p>see <a href="http://www.a.b">www.a.b</a>)).</p>\n');
  assert.equal(toHtml('www.a.b/x_(y)).'), '<p><a href="http://www.a.b/x_(y)">www.a.b/x_(y)</a>).</p>\n');
  assert.equal(toHtml('www.a.b/(('), '<p><a href="http://www.a.b/((">www.a.b/((</a></p>\n');
  assert.equal(toHtml('https://a.b/c?d=e!?.'), '<p><a href="https://a.b/c?d=e">https://a.b/c?d=e</a>!?.</p>\n');
  assert.equal(toHtml('https://a.b/c*_~\'",:'), '<p><a href="https://a.b/c">https://a.b/c</a>*_~\'&quot;,:</p>\n');
  assert.equal(toHtml('(www.a.b/c)'), '<p>(<a href="http://www.a.b/c">www.a.b/c</a>)</p>\n');
  assert.equal(toHtml('x www.a.b'), '<p>x <a href="http://www.a.b">www.a.b</a></p>\n');
  assert.equal(toHtml('xwww.a.b'), '<p>xwww.a.b</p>\n');
  assert.equal(toHtml('*www.a.b*'), '<p><em><a href="http://www.a.b">www.a.b</a></em></p>\n');
  assert.equal(toHtml('http://a'), '<p>http://a</p>\n');
  assert.equal(toHtml('www.a'), '<p>www.a</p>\n');
  assert.equal(toHtml('https://a.b/c', { gfm: false }), '<p>https://a.b/c</p>\n');
});

test('line breaks, trailing spaces and tabs are trimmed without regular expressions that go quadratic', () => {
  assert.equal(toHtml('a  \nb'), '<p>a<br />\nb</p>\n');
  assert.equal(toHtml('a \nb'), '<p>a\nb</p>\n');
  assert.equal(toHtml('a\t\nb'), '<p>a\t\nb</p>\n');
  assert.equal(toHtml('a   b  \nc'), '<p>a   b<br />\nc</p>\n');
  assert.equal(toHtml('# a \t '), '<h1>a</h1>\n');
  assert.equal(toHtml('# a #\t'), '<h1>a</h1>\n');
  assert.equal(toHtml('# a#'), '<h1>a#</h1>\n');
  assert.equal(toHtml('# a \\#'), '<h1>a #</h1>\n');
  assert.equal(toHtml('# #'), '<h1></h1>\n');
  assert.equal(toHtml('# ##  ##'), '<h1>##</h1>\n');
  assert.equal(toHtml('x  \t\ny'), '<p>x  \t\ny</p>\n');
});
