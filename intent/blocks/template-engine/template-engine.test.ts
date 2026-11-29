import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Engine, FilterError, LimitExceeded, SafeString, TemplateSyntaxError, UndefinedVariable, render, strftime } from './index.ts';

const NOW = () => new Date('2026-03-05T14:07:09Z');

test('output tags are HTML-escaped by default; safe lets markup through', () => {
  const d = { name: `<b>"Tom" & 'Jerry'</b>`, html: '<i>ok</i>' };
  assert.equal(render('{{ name }}', d), '&lt;b&gt;&quot;Tom&quot; &amp; &#39;Jerry&#39;&lt;/b&gt;');
  assert.equal(render('{{ html | safe }}', d), '<i>ok</i>');
  assert.equal(render('{{ html | escape }}', d), '&lt;i&gt;ok&lt;/i&gt;', 'escape is not applied twice');
  assert.equal(render('{{ html | upcase }}', d), '&lt;I&gt;OK&lt;/I&gt;');
  assert.equal(render('{{ html | safe | upcase }}', d), '&lt;I&gt;OK&lt;/I&gt;', 'a filter that rebuilds the text loses the safe mark');
  assert.equal(render('{{ x }}', { x: new SafeString('<u>') }), '<u>');
});

test('paths read nested data, arrays, negative indexes and bracket keys', () => {
  const d = { user: { name: 'Ana', tags: ['a', 'b', 'c'], 'full name': 'Ana L' }, key: 'name' };
  assert.equal(render('{{ user.name }}|{{ user.tags[1] }}|{{ user.tags[-1] }}|{{ user.tags.size }}|{{ user.tags.first }}|{{ user.tags.last }}', d), 'Ana|b|c|3|a|c');
  assert.equal(render('{{ user["full name"] }}|{{ user[key] }}|{{ user.missing }}|{{ nothing.at.all }}', d), 'Ana L|Ana||');
  assert.equal(render('{{ "hello" | size }} {{ user.name.size }}', d), '5 3');
});

test('the program is out of reach: prototypes, constructors, methods and functions read as empty', () => {
  const data = { s: 'text', fn: () => 'x', o: { own: 1 }, inherited: Object.create({ secret: 'hidden' }) };
  assert.equal(render('{{ s.length }}|{{ s.constructor }}|{{ o.__proto__ }}|{{ o.constructor.name }}|{{ o.toString }}|{{ fn }}|{{ inherited.secret }}|{{ __proto__ }}|{{ constructor }}', data), '||||||||');
  assert.equal(render('{{ o["__proto__"] }}{{ o["constructor"] }}{{ o.hasOwnProperty }}', data), '');
  assert.equal(render('{{ own }}', Object.create({ own: 'inherited' })), '', 'top-level data is read as own properties only');
  assert.equal(render('{{ o.own }}', data), '1');
});

test('if, elsif, else and unless follow the rule that only false and nil are false', () => {
  const t = '{% if n > 10 %}big{% elsif n > 5 %}mid{% elsif n == 5 %}five{% else %}small{% endif %}';
  assert.deepEqual([11, 7, 5, 1].map((n) => render(t, { n })), ['big', 'mid', 'five', 'small']);
  assert.equal(render('{% unless ok %}no{% else %}yes{% endunless %}', { ok: false }), 'no');
  assert.deepEqual(['', 0, [], null, false].map((v) => render('{% if v %}T{% else %}F{% endif %}', { v })), ['T', 'T', 'T', 'F', 'F']);
  assert.equal(render('{% if a and b or c %}y{% else %}n{% endif %}', { a: true, b: false, c: true }), 'y');
  assert.equal(render('{% if tags contains "x" and name contains "na" %}y{% endif %}', { tags: ['x'], name: 'ana' }), 'y');
  assert.equal(render('{% if a != "q" %}y{% endif %}{% if 3 <= 3 %}z{% endif %}{% if "a" < "b" %}w{% endif %}', { a: 'p' }), 'yzw');
  assert.equal(render('{% if 1 < "a" %}y{% else %}n{% endif %}', {}), 'n', 'mixed types never compare true');
});

test('for loops: forloop values, limit, offset, reversed, ranges, else, break and continue', () => {
  const d = { xs: ['a', 'b', 'c', 'd'] };
  assert.equal(render('{% for x in xs %}{{ forloop.index }}{{ x }}{% if forloop.last %}.{% else %},{% endif %}{% endfor %}', d), '1a,2b,3c,4d.');
  assert.equal(render('{% for x in xs limit:2 offset:1 %}{{ x }}{% endfor %}', d), 'bc');
  assert.equal(render('{% for x in xs reversed %}{{ x }}{% endfor %}', d), 'dcba');
  assert.equal(render('{% for i in (2..5) %}{{ i }}{% endfor %}', {}), '2345');
  assert.equal(render('{% for i in (1..n) %}{{ i }}{% endfor %}', { n: 3 }), '123');
  assert.equal(render('{% for x in none %}x{% else %}empty{% endfor %}', {}), 'empty');
  assert.equal(render('{% for x in xs %}{% if x == "b" %}{% continue %}{% endif %}{% if x == "d" %}{% break %}{% endif %}{{ x }}{% endfor %}', d), 'ac');
  assert.equal(render('before{% for x in xs %}{{ x }}{% if x == "b" %}{% break %}{% endif %}{% endfor %}after', d), 'beforeabafter', 'output before a break is kept');
  assert.equal(render('{% for r in rows %}{% for c in r %}{{ c }}{% endfor %}|{% endfor %}', { rows: [[1, 2], [3]] }), '12|3|');
});

test('assign, capture and case', () => {
  assert.equal(render('{% assign n = price | times: 2 | plus: 1 %}{{ n }}', { price: 10 }), '21');
  assert.equal(render('{% capture g %}Hi {{ name }}{% endcapture %}[{{ g }}]', { name: '<A>' }), '[Hi &lt;A&gt;]', 'captured text is escaped once, not twice');
  const c = '{% case k %}{% when "a", "b" %}AB{% when 1 %}one{% else %}other{% endcase %}';
  assert.deepEqual(['a', 'b', 1, 'z'].map((k) => render(c, { k })), ['AB', 'AB', 'one', 'other']);
});

test('filters: text, list, math and default', () => {
  const r = (t: string, d: unknown = {}) => render(t, d, { now: NOW });
  assert.equal(r('{{ "  Hi  " | strip | upcase }}|{{ "hELLO" | capitalize }}|{{ "a-b" | replace: "-", "+" }}|{{ "x" | append: "y" | prepend: "w" }}|{{ "abc" | remove: "b" }}'), 'HI|Hello|a+b|wxy|ac');
  assert.equal(r('{{ "The quick brown fox" | truncate: 10 }}|{{ "The quick brown fox" | truncatewords: 2 }}|{{ "short" | truncate: 10 }}|{{ "abcdef" | truncate: 4, "~" }}'), 'The qui...|The quick...|short|abc~');
  assert.equal(r('{{ "a,b,c" | split: "," | reverse | join: "-" }}|{{ xs | sort | join: "" }}|{{ ps | map: "n" | join: "," }}|{{ ps | where: "ok", true | size }}', { xs: ['c', 'a', 'b'], ps: [{ n: 'x', ok: true }, { n: 'y', ok: false }] }), 'c-b-a|abc|x,y|1');
  assert.equal(r('{{ 7 | divided_by: 2 }}|{{ 7.5 | divided_by: 2 }}|{{ 7 | modulo: 4 }}|{{ 3.14159 | round: 2 }}|{{ -3 | abs }}|{{ 2.1 | ceil }}|{{ 2.9 | floor }}|{{ "x" | plus: 2 }}'), '3|3.75|3|3.14|3|3|2|2');
  assert.equal(r('{{ nothing | default: "n/a" }}|{{ "" | default: "e" }}|{{ 0 | default: "z" }}|{{ false | default: "f" }}'), 'n/a|e|0|f');
  assert.equal(r('{{ "a b&c" | url_encode }}|{{ "a\\nb" | newline_to_br }}'.replace('\\n', '\n')), 'a%20b%26c|a<br>\nb');
  assert.throws(() => r('{{ 1 | divided_by: 0 }}'), FilterError);
});

test('date uses the injected clock and strftime codes in UTC', () => {
  const r = (t: string) => render(t, { when: '2026-12-25T23:30:00Z', epoch: 0 }, { now: NOW });
  assert.equal(r('{{ "now" | date: "%Y-%m-%d %H:%M:%S" }}'), '2026-03-05 14:07:09');
  assert.equal(r('{{ when | date: "%A, %B %e %Y %I:%M %p" }}'), 'Friday, December 25 2026 11:30 PM');
  assert.equal(r('{{ epoch | date }}'), '1970-01-01');
  assert.equal(r('{{ when | date: "%a %b %j %y %% %Z" }}'), 'Fri Dec 359 26 % UTC');
  assert.throws(() => r('{{ "not a date" | date }}'), /not a date/);
  assert.equal(strftime(new Date('2024-02-29T00:00:00Z'), '%j'), '060');
});

test('whitespace control trims on either side; raw and comment emit as told', () => {
  assert.equal(render('a  {{- "b" -}}  c', {}), 'abc');
  assert.equal(render('x\n  {%- if true -%}\n  y\n  {%- endif -%}\n  z', {}), 'xyz');
  assert.equal(render('{% raw %}{{ not }} {% if %}{% endraw %}!', {}), '{{ not }} {% if %}!');
  assert.equal(render('a{% comment %}{{ hidden }} {% bogus %}{% endcomment %}b', {}), 'ab');
});

test('include shares variables; render sees only what it is passed', () => {
  const e = new Engine({ partials: { greet: 'Hello {{ who }}{% assign seen = "yes" %}', card: '[{{ title }}|{{ outer }}]', 'mail/footer': '-- {{ org }}' } });
  assert.equal(e.render('{% include "greet" %}!{{ seen }}', { who: 'Ana' }), 'Hello Ana!yes');
  assert.equal(e.render('{% include "greet", who: "Bo" %}', { who: 'Ana' }), 'Hello Bo');
  assert.equal(e.render('{% render "card", title: t %}', { t: 'T', outer: 'secret' }), '[T|]', 'render is isolated');
  assert.equal(e.render("{% include 'mail/footer' %}", { org: 'Acme' }), '-- Acme');
  assert.throws(() => e.render('{% include "nope" %}', {}), /no partial named "nope"/);
  for (const bad of ['../etc/passwd', '/abs', 'a//b', 'a b', 'x.html']) assert.throws(() => e.parse(`{% include "${bad}" %}`), TemplateSyntaxError, bad);
});

test('sandbox: runaway recursion, loops, output and templates are refused', () => {
  const rec = new Engine({ partials: { loop: '{% include "loop" %}' } });
  assert.throws(() => rec.render('{% include "loop" %}', {}), /nested more than 8 deep/);
  const e = new Engine({ limits: { maxIterations: 100, maxSteps: 5000, maxOutput: 200, maxTemplate: 100 } });
  assert.throws(() => e.render('{% for i in (1..1000) %}x{% endfor %}', {}), LimitExceeded);
  assert.throws(() => e.render('{% for i in (1..99) %}{% for j in (1..99) %}{% endfor %}{% endfor %}', {}), /loops ran more than 100 passes/);
  assert.throws(() => e.render('{% for i in (1..50) %}0123456789{% endfor %}', {}), /output is longer than 200/);
  assert.throws(() => e.render('{% assign s = "0123456789" %}{% for i in (1..30) %}{% assign s = s | append: s %}{% endfor %}', {}), /longer than 200/);
  assert.throws(() => e.render('x'.repeat(101), {}), /limit is 100/);
  const steps = new Engine({ limits: { maxSteps: 50 } });
  assert.throws(() => steps.render('{% for i in (1..40) %}{{ i | plus: 1 | plus: 1 }}{% endfor %}', {}), /more than 50 steps/);
  assert.throws(() => new Engine({ limits: { maxDepth: 5 } }).parse('{% if a %}'.repeat(10) + '{% endif %}'.repeat(10)), /nested too deeply/);
});

test('syntax errors name the line and say what is wrong', () => {
  const bad = (t: string, re: RegExp) => assert.throws(() => render(t, {}), (e: Error) => e instanceof TemplateSyntaxError && re.test(e.message), t);
  bad('{% if x %}never closed', /line 1: \{% if %\} is never closed/);
  bad('ok\n\n{{ name', /line 3: "\{\{" is never closed/);
  bad('{% endif %}', /no matching opening tag/);
  bad('{% frobnicate %}', /unknown tag "frobnicate"/);
  bad('{{ x | nosuchfilter }}', /unknown filter "nosuchfilter"/);
  bad('{% for x xs %}{% endfor %}', /a loop is written/);
  bad('{{ "open }}', /string is not closed/);
  bad('{{ a b }}', /does not belong/);
  bad('a\nb\n{% if %}{% endif %}', /line 3/);
  bad('{% case x %}junk{% when 1 %}{% endcase %}', /nothing may come between/);
  bad('{{ a ; b }}', /unexpected character ";"/);
});

test('strict mode names what is missing; the default is empty', () => {
  const strict = new Engine({ strict: true });
  assert.throws(() => strict.render('Hi {{ name }}', {}), (e: Error) => e instanceof UndefinedVariable && /line 1: "name" is not defined/.test(e.message));
  assert.throws(() => strict.render('{{ user.email }}', { user: { name: 'a' } }), /"user.email" is not defined/);
  assert.equal(strict.render('{{ user.name }}', { user: { name: 'Ana' } }), 'Ana');
  assert.equal(strict.render('{% assign x = 1 %}{{ x }}', {}), '1');
  assert.equal(render('Hi {{ name }}!', {}), 'Hi !');
});

test('custom filters are added; the filter set is the template author\'s only reach', () => {
  const e = new Engine({ filters: { shout: (v) => `${String(v).toUpperCase()}!` } });
  assert.equal(e.render('{{ "hey" | shout }}', {}), 'HEY!');
  assert.equal(e.render('{{ x | json }}', { x: { a: '</script>', b: [1, null] } }), '{"a":"\\u003c/script\\u003e","b":[1,null]}');
});

test('variables lists what a template needs from outside, leaving out its own', () => {
  const e = new Engine();
  assert.deepEqual(e.variables('Hi {{ user.name }}{% assign t = total | times: rate %}{% for i in items %}{{ i.n }}{{ forloop.index }}{{ t }}{% endfor %}{% if flag %}{{ other[idx] }}{% endif %}'), ['flag', 'idx', 'items', 'other', 'rate', 'total', 'user']);
});

test('validate reports syntax problems without rendering, partials included', () => {
  assert.deepEqual(new Engine().validate('{{ ok }}'), []);
  const errs = new Engine({ partials: { broken: '{% if %}' } }).validate('{{ ok }}');
  assert.equal(errs.length, 1);
  assert.match(errs[0]!.message, /line 1/);
});

test('a template parsed once renders many times with different data', () => {
  const e = new Engine();
  const t = e.parse('{{ a }}-{{ b }}');
  assert.equal(e.render(t, { a: 1, b: 2 }), '1-2');
  assert.equal(e.render(t, { a: 'x', b: 'y' }), 'x-y');
});

test('hostile data in loops and attributes stays escaped', () => {
  const out = render('<a href="/u/{{ id | url_encode }}" title="{{ t }}">{% for x in xs %}<li>{{ x }}</li>{% endfor %}</a>', { id: '1"><script>', t: '" onmouseover="x', xs: ['<img src=x onerror=1>'] });
  assert.equal(out, '<a href="/u/1%22%3E%3Cscript%3E" title="&quot; onmouseover=&quot;x"><li>&lt;img src=x onerror=1&gt;</li></a>');
});

// ---------------------------------------------------------------- survivors: lexer and expression parser

const syntaxError = (t: string, re: RegExp, e: Engine = new Engine()) => assert.throws(() => e.render(t, {}), (x: Error) => x instanceof TemplateSyntaxError && re.test(x.message), t);

test('strings may use either quote; numbers may be negative or decimal', () => {
  assert.equal(render(`{{ 'it' }}|{{ 'say "hi"' }}|{{ "it's" }}`, {}), `it|say &quot;hi&quot;|it&#39;s`);
  syntaxError(`{{ 'open }}`, /string is not closed/);
  assert.equal(render('{{ 5 | minus: -3 }}|{{ -2 | abs }}|{{ 1.5 | plus: 1 }}|{{ xs[-1] }}', { xs: [1, 2, 3] }), '8|2|2.5|3');
  assert.equal(render('{% for i in (-2..1) %}{{ i }},{% endfor %}', {}), '-2,-1,0,1,');
  assert.equal(render('{% assign r = (1..3) %}{{ r | join: "," }}', {}), '1,2,3');
});

test('a minus sign after a value is not a number', () => {
  syntaxError('{{ 1 -1 }}', /unexpected character "-"/);
  syntaxError('{{ a -1 }}', /unexpected character "-"/);
  syntaxError('{{ a[0] -1 }}', /unexpected character "-"/);
  syntaxError('{{ (1..2) -1 }}', /unexpected character "-"/);
  syntaxError('{{ x | plus: - }}', /unexpected character "-"/);
  syntaxError('{{ -x }}', /unexpected character "-"/);
});

test('comparison operators: <> is !=, and every comparison has its boundary', () => {
  const t = (c: string, d: unknown = {}) => render(`{% if ${c} %}Y{% else %}N{% endif %}`, d);
  assert.deepEqual([t('1 <> 2'), t('1 <> 1'), t('1 != 1')], ['Y', 'N', 'N']);
  assert.deepEqual([t('2 >= 2'), t('3 >= 2'), t('1 >= 2'), t('2 <= 2'), t('1 <= 2'), t('3 <= 2')], ['Y', 'Y', 'N', 'Y', 'Y', 'N']);
  assert.deepEqual([t('2 < 2'), t('1 < 2'), t('3 < 2'), t('2 > 2'), t('3 > 2'), t('1 > 2')], ['N', 'Y', 'N', 'N', 'Y', 'N']);
  assert.deepEqual([t('"b" >= "b"'), t('"b" <= "b"'), t('"b" < "b"'), t('"b" > "b"'), t('"c" > "b"'), t('"a" > "b"'), t('"a" < "b"'), t('"c" < "b"')], ['Y', 'Y', 'N', 'N', 'Y', 'N', 'Y', 'N']);
  assert.deepEqual([t('1 >= "a"'), t('1 <= "a"'), t('1 > "a"'), t('1 < "a"'), t('"a" >= 1'), t('nil <= 1'), t('nil >= 1')], ['N', 'N', 'N', 'N', 'N', 'N', 'N'], 'values of different kinds are never ordered');
  assert.deepEqual([t('1 < 2 and 3 > 2'), t('1 < 2 and 3 < 2'), t('1 > 2 and 3 > 2'), t('1 > 2 or 3 > 2'), t('1 > 2 or 3 < 2'), t('1 < 2 or 3 < 2')], ['Y', 'N', 'N', 'Y', 'N', 'Y']);
});

test('and / or short-circuit, so the right side is not read when the left decides', () => {
  const strict = new Engine({ strict: true });
  assert.equal(strict.render('{% if false and missing %}Y{% else %}N{% endif %}', {}), 'N');
  assert.equal(strict.render('{% if true or missing %}Y{% else %}N{% endif %}', {}), 'Y');
  assert.throws(() => strict.render('{% if true and missing %}Y{% endif %}', {}), UndefinedVariable);
  assert.throws(() => strict.render('{% if false or missing %}Y{% endif %}', {}), UndefinedVariable);
});

test('contains: list membership, substring, and never on nothing or on numbers', () => {
  const t = (c: string, d: unknown = {}) => render(`{% if ${c} %}Y{% else %}N{% endif %}`, d);
  const d = { xs: [1, 2, 3], s: 'abc', n: 123, no: null };
  assert.deepEqual([t('xs contains 1', d), t('xs contains 3', d), t('xs contains 9', d)], ['Y', 'Y', 'N']);
  assert.deepEqual([t('s contains "b"', d), t('s contains "z"', d), t('s contains nil', d), t('s contains missing', d), t('s contains no', d)], ['Y', 'N', 'N', 'N', 'N']);
  assert.deepEqual([t('n contains 2', d), t('n contains "2"', d), t('no contains "a"', d), t('missing contains "a"', d)], ['N', 'N', 'N', 'N']);
  assert.equal(t('s contains 2', { s: 'a2' }), 'Y', 'the right side is read as text');
  assert.equal(t('xs contains 1 and s contains "a"', d), 'Y');
  assert.equal(t('xs contains 1 and xs contains 2', { xs: [1, 1] }), 'N');
});

test('false, true, nil and null are literals, not variables', () => {
  const strict = new Engine({ strict: true });
  assert.equal(strict.render('{{ false }}|{{ true }}|{{ nil }}|{{ null }}', {}), 'false|true||');
  assert.equal(render('{% if nil == null %}Y{% endif %}{% if false == nil %}N{% endif %}{% if x == nil %}Z{% endif %}', {}), 'YZ');
});

test('filter arguments: positional, named, and both', () => {
  const show: Record<string, (v: unknown, a: readonly unknown[]) => unknown> = { show: (v, a) => `${JSON.stringify(v)}${JSON.stringify(a)}` };
  const e = new Engine({ filters: show as never });
  assert.equal(e.render('{{ 1 | show }}', {}), '1[]');
  assert.equal(e.render('{{ 1 | show: 2, 3 }}', {}), '1[2,3]');
  assert.equal(e.render('{{ 1 | show: a: 2 }}', {}).replace(/&quot;/g, '"'), '1[{"a":2}]');
  assert.equal(e.render('{{ 1 | show: 5, a: 2, b: x }}', { x: 'v' }).replace(/&quot;/g, '"'), '1[5,{"a":2,"b":"v"}]');
  assert.equal(e.render('{{ 1 | show: x, y }}', { x: 'p', y: 'q' }).replace(/&quot;/g, '"'), '1["p","q"]', 'a name not followed by a colon is a value');
  assert.equal(e.render('{{ 1 | show: 2 | show: 3 }}', {}).replace(/&quot;/g, '"'), '"1[2]"[3]');
  syntaxError('{{ x | }}', /expected a filter name after "\|"/);
  syntaxError('{{ x | 5 }}', /expected a filter name after "\|"/);
  syntaxError('{{ x | "upcase" }}', /expected a filter name after "\|"/);
});

test('what follows a value in a condition must be an operator', () => {
  syntaxError('{% if a b %}x{% endif %}', /something follows the condition/);
  syntaxError('{% if a ) %}x{% endif %}', /something follows the condition/);
  syntaxError('{% if a , b %}x{% endif %}', /something follows the condition/);
  syntaxError('{% if a "q" %}x{% endif %}', /something follows the condition/);
  syntaxError('{% if a == %}x{% endif %}', /the expression ended too soon/);
  syntaxError('{{ }}', /the expression ended too soon/);
  syntaxError('{{ x | plus: }}', /the expression ended too soon/);
});

test('ranges as values; expected-token messages say what was found', () => {
  assert.equal(render('{{ (1..4) | size }}|{{ (a..b) | join: "" }}', { a: 3, b: 5 }), '4|345');
  syntaxError('{{ (1 2) }}', /expected "\.\." but found "2"/);
  syntaxError('{{ (1..2 }}', /expected "\)" but the expression ended/);
  syntaxError('{{ (1..2 3) }}', /expected "\)" but found "3"/);
  syntaxError('{{ a. }}', /expected a name after "\."/);
  syntaxError('{{ a.5 }}', /expected a name after "\."/);
  syntaxError('{{ a.[0] }}', /expected a name after "\."/);
  syntaxError('{{ ) }}', /unexpected "\)"/);
  syntaxError('{{ , }}', /unexpected ","/);
  syntaxError('{{ a[0 }}', /expected "\]" but the expression ended/);
});

// ---------------------------------------------------------------- survivors: tokenizer

test('the first text keeps its leading space; only a - trims', () => {
  assert.equal(render('  x {{ a }} y', { a: 1 }), '  x 1 y');
  assert.equal(render('{{ a }} {{ a }}', { a: 1 }), '1 1');
  assert.equal(render('{% assign q = 1 %} {{ q }}', {}), ' 1');
  assert.equal(render('{{ a -}} b  c ', { a: 1 }), '1b  c ', 'only the whitespace right after the tag goes');
  assert.equal(render('a  {{- "b" }}  c', {}), 'ab  c');
  assert.equal(render('a  {{ "b" -}}  c', {}), 'a  bc');
  assert.equal(render('a {%- if true %} b {% endif -%} c', {}), 'a b c');
  assert.equal(render('a  {% if true -%}  b  {%- endif %}  c', {}), 'a  b  c');
});

test('tags and outputs need no inner spaces', () => {
  assert.equal(render('{{x}}|{%if x%}y{%endif%}|{%assign q=2%}{{q}}', { x: 'v' }), 'v|y|2');
  assert.equal(render('{% for i in (1..3) %}{%if i==2%}{%break%}{%endif%}{{i}}{% endfor %}', {}), '1');
  assert.equal(render('{% for i in (1..3) %}{%continue%}{{i}}{% endfor %}', {}), '');
  assert.equal(render('{% for i in (1..2) %}{{i}}{%endfor%}', {}), '12');
  assert.equal(new Engine({ partials: { p: 'P' } }).render('{% include"p" %}{% render"p" %}', {}), 'PP');
});

test('unreadable and unclosed tags are named', () => {
  syntaxError('{% %}', /an empty or unreadable tag/);
  syntaxError('{% 5 %}', /an empty or unreadable tag/);
  syntaxError('{% 1 if x %}y{% endif %}', /an empty or unreadable tag/);
  syntaxError('{% if x', /"\{%" is never closed/);
  syntaxError('{{ x', /"\{\{" is never closed/);
  syntaxError('a {% raw %}never ends', /\{% raw %\} is never closed/);
  syntaxError('a {% comment %}never ends', /\{% comment %\} is never closed/);
  syntaxError('a\n\n{% comment %}never ends', /line 3: \{% comment %\} is never closed/);
});

test('raw and comment: trimming, and the text after them', () => {
  assert.equal(render('{% raw -%}   a  b  {% endraw %}!', {}), 'a  b  !');
  assert.equal(render('{% raw %}  a  {% endraw -%}   b', {}), '  a  b');
  assert.equal(render('{% raw %}x{% endraw %}  y', {}), 'x  y');
  assert.equal(render('{% raw %}x{% endraw %} {{ a }}', { a: 1 }), 'x 1');
  assert.equal(render('a{% comment %}x{% endcomment %}  b', {}), 'a  b');
  assert.equal(render('a{% comment %}x{% endcomment -%}   b', {}), 'ab');
  assert.equal(render('a  {%- comment %}x{% endcomment %}  b', {}), 'a  b');
  assert.equal(render('{% raw %}{% endraw %}x', {}), 'x');
  assert.equal(render('{% raw -%}{% endraw %}  x', {}), '  x');
  assert.equal(render('{%- raw %}  {{ a }}  {%- endraw %}', {}), '  {{ a }}  ', 'raw text is kept exactly, tags inside it are not read');
});

test('syntax errors carry the line of the tag, wherever it falls', () => {
  syntaxError('one\n{{ a }}\n\ntwo\n{{ x | bad }}\nthree\n\n\n', /^line 5: unknown filter "bad"/);
  syntaxError('{% assign a = 1\n\n%}\n{{ x | bad }}', /^line 4: unknown filter/);
  syntaxError('{{ a\n}}\n{{ b | bad }}', /^line 3: unknown filter/);
  syntaxError('{% raw %}\n\n{% endraw %}\n{{ x | bad }}', /^line 4: unknown filter/);
  syntaxError('{% comment %}\n\n{% endcomment %}\n{{ x | bad }}', /^line 4: unknown filter/);
  syntaxError('{% comment %}\n\n{%- endcomment -%}\n{{ x | bad }}', /^line 4: unknown filter/);
  syntaxError('a\n{{ a }}\n{% if x', /^line 3: "\{%" is never closed/);
  syntaxError('a\n\n\n{{ x', /^line 4: "\{\{" is never closed/);
  syntaxError('a\n{% if x %}\n{% for y in z %}\nb', /^line 3: \{% for %\} is never closed/);
});

// ---------------------------------------------------------------- survivors: block parsing

test('unclosed blocks name themselves, in every branch', () => {
  syntaxError('{% if a %}x{% else %}y', /line 1: \{% if %\} is never closed/);
  syntaxError('{% if a %}x{% elsif b %}y', /line 1: \{% if %\} is never closed/);
  syntaxError('{% unless a %}x{% else %}y', /line 1: \{% unless %\} is never closed/);
  syntaxError('\n{% for x in xs %}x', /line 2: \{% for %\} is never closed/);
  syntaxError('\n{% for x in xs %}x{% else %}y', /line 2: \{% for %\} is never closed/);
  syntaxError('{% case a %}{% when 1 %}x', /line 1: \{% case %\} is never closed/);
  syntaxError('{% case a %}{% when 1 %}x{% else %}y', /line 1: \{% case %\} is never closed/);
  syntaxError('{% case a %}', /line 1: \{% case %\} is never closed/);
  syntaxError('\n\n{% capture c %}x', /line 3: \{% capture %\} is never closed/);
});

test('blocks are nested to maxDepth and no deeper, in every kind of branch', () => {
  const e = new Engine({ limits: { maxDepth: 4 } });
  const nest = (n: number) => '{% if a %}'.repeat(n) + 'x' + '{% endif %}'.repeat(n);
  const sites: Record<string, (inner: string) => string> = {
    if: (x) => `{% if a %}${x}{% endif %}`,
    elsif: (x) => `{% if a %}{% elsif b %}${x}{% endif %}`,
    else: (x) => `{% if a %}{% else %}${x}{% endif %}`,
    unless: (x) => `{% unless a %}${x}{% endunless %}`,
    for: (x) => `{% for i in xs %}${x}{% endfor %}`,
    forElse: (x) => `{% for i in xs %}{% else %}${x}{% endfor %}`,
    caseWhen: (x) => `{% case a %}{% when 1 %}${x}{% endcase %}`,
    caseSecondWhen: (x) => `{% case a %}{% when 1 %}{% when 2 %}${x}{% endcase %}`,
    caseElse: (x) => `{% case a %}{% when 1 %}{% else %}${x}{% endcase %}`,
    capture: (x) => `{% capture c %}${x}{% endcapture %}`,
  };
  for (const [name, wrap] of Object.entries(sites)) {
    assert.doesNotThrow(() => e.parse(wrap(nest(3))), name);
    assert.throws(() => e.parse(wrap(nest(4))), /nested too deeply/, name);
  }
  assert.doesNotThrow(() => e.parse(nest(4)));
  assert.throws(() => e.parse(nest(5)), /nested too deeply/);
});

test('the nesting error names the line where the block opens', () => {
  const e = new Engine({ limits: { maxDepth: 2 } });
  assert.throws(() => e.parse('{% if a %}\n{% if a %}\n{% if a %}\nx\n{% endif %}{% endif %}{% endif %}'), /line 3: blocks are nested too deeply/);
  assert.throws(() => e.parse('{% if a %}\n{% if a %}\n{% for x in xs %}{% endfor %}{% endif %}{% endif %}'), /line 3: blocks are nested too deeply/);
});

test('case: when lists split on commas and "or"; a bare value must follow; else is last', () => {
  const c = '{% case k %}{% when "a" or "b" %}AB{% when "c", "d" %}CD{% when 1 %}one{% else %}other{% endcase %}';
  assert.deepEqual(['a', 'b', 'c', 'd', 1, 'z'].map((k) => render(c, { k })), ['AB', 'AB', 'CD', 'CD', 'one', 'other']);
  assert.equal(render('{% case k %}{% when x ,y %}hit{% endcase %}', { k: 2, x: 1, y: 2 }), 'hit');
  assert.equal(render('{% case k %}{% when 1 %}a{% when 1 %}b{% endcase %}', { k: 1 }), 'a', 'the first match only');
  assert.equal(render('{% case a.b %}{% when 1 %}one{% endcase %}', { a: { b: 1 } }), 'one');
  assert.equal(render('{% case k %}{% when "o r" %}x{% endcase %}', { k: 'o r' }), 'x', 'or inside a name or a string is not a separator');
  assert.equal(render('{% case k %}{% when order %}x{% endcase %}', { k: 5, order: 5 }), 'x');
  syntaxError('{% case a b %}{% endcase %}', /something follows the value/);
  syntaxError('{% case %}{% endcase %}', /the expression ended too soon/);
  syntaxError('{% case k %}{% when 1 2 %}{% endcase %}', /something follows the value/);
});

test('assign: forms and errors', () => {
  assert.equal(render('{% assign x=1 %}{% assign y   =   2 %}{% assign z-w = 3 %}{{ x }}{{ y }}{{ z-w }}', {}), '123');
  assert.equal(render('{% assign a = b | default: "d" %}{{ a }}', {}), 'd');
  assert.equal(render('{% assign\nq = 5 %}{{ q }}', {}), '5');
  syntaxError('{% assign 1x = 5 %}', /an assignment is written/);
  syntaxError('{% assign x 5 %}', /an assignment is written/);
  syntaxError('{% assign x = %}', /an assignment is written/);
  syntaxError('{% assign x = 1 2 %}', /something follows the value/);
  syntaxError('{% assign = 1 %}', /an assignment is written/);
});

test('capture: names', () => {
  assert.equal(render('{% capture my-var %}a{% endcapture %}{{ my-var }}', {}), 'a');
  assert.equal(render('{% capture v2 %}a{% endcapture %}{{ v2 }}', {}), 'a');
  assert.equal(render('{% capture _v %}a{% endcapture %}{{ _v }}', {}), 'a');
  syntaxError('{% capture %}x{% endcapture %}', /a capture is written/);
  syntaxError('{% capture 2x %}x{% endcapture %}', /a capture is written/);
  syntaxError('{% capture a b %}x{% endcapture %}', /a capture is written/);
  syntaxError('{% capture a.b %}x{% endcapture %}', /a capture is written/);
  syntaxError('{% capture a! %}x{% endcapture %}', /a capture is written/);
});

test('for: the loop header', () => {
  const d = { xs: ['a', 'b', 'c', 'd'], a: { items: [1, 2] }, big: Array.from({ length: 12 }, (_x, i) => i), lo: 10, hi: 12 };
  const r = (t: string) => render(t, d);
  assert.equal(r('{% for my-item in xs %}{{ my-item }}{% endfor %}'), 'abcd');
  assert.equal(r('{% for item_2 in xs %}{{ item_2 }}{% endfor %}'), 'abcd');
  assert.equal(r('{% for x    in    xs %}{{ x }}{% endfor %}'), 'abcd');
  assert.equal(r('{% for x in a.items %}{{ x }}{% endfor %}'), '12');
  assert.equal(r('{% for x in a . items %}{{ x }}{% endfor %}'), '12');
  assert.equal(r('{% for x in xs limit: 2 offset: 1 %}{{ x }}{% endfor %}'), 'bc');
  assert.equal(r('{% for x in xs limit : 2 %}{{ x }}{% endfor %}'), 'ab');
  assert.equal(r('{% for x in xs offset:2 limit:1 %}{{ x }}{% endfor %}'), 'c');
  assert.equal(r('{% for x in xs limit:10 %}{{ x }}{% endfor %}'), 'abcd');
  assert.equal(r('{% for x in big limit:10 offset:1 %}{{ x }},{% endfor %}'), '1,2,3,4,5,6,7,8,9,10,');
  assert.equal(r('{% for x in big offset:10 %}{{ x }},{% endfor %}'), '10,11,');
  assert.equal(r('{% for x in xs limit:0 %}{{ x }}{% else %}none{% endfor %}'), 'none');
  assert.equal(r('{% for x in xs offset:9 %}{{ x }}{% else %}none{% endfor %}'), 'none');
  assert.equal(r('{% for x in xs limit:n %}{{ x }}{% endfor %}'), '', 'a missing limit is zero');
  assert.equal(render('{% for x in xs limit:n offset:m %}{{ x }}{% endfor %}', { ...d, n: 2, m: 2 }), 'cd');
  assert.equal(r('{% for x in xs limit:2 reversed %}{{ x }}{% endfor %}'), 'dc');
  assert.equal(r('{% for x in xs   reversed %}{{ x }}{% endfor %}'), 'dcba');
  assert.equal(r('{% for i in (  1  ..  3  ) %}{{ i }}{% endfor %}'), '123');
  assert.equal(r('{% for i in (lo..hi) %}{{ i }},{% endfor %}'), '10,11,12,');
  assert.equal(r('{% for i in ( lo .. hi ) reversed %}{{ i }},{% endfor %}'), '12,11,10,');
  assert.equal(r('{% for i in (10..12) %}{{ i }},{% endfor %}'), '10,11,12,');
  assert.equal(r('{% for i in (1..3) limit:2 %}{{ i }}{% endfor %}'), '12');
  assert.equal(r('{% for i in (3..1) %}{{ i }}{% else %}none{% endfor %}'), 'none');
  assert.equal(render('{% for x in reversed %}{{ x }}{% endfor %}', { reversed: [1, 2] }), '12', 'a list may be named reversed');
  syntaxError('{% for 1x in xs %}{% endfor %}', /a loop is written/);
  syntaxError('{% for x in %}{% endfor %}', /a loop is written/);
  syntaxError('{% for x of xs %}{% endfor %}', /a loop is written/);
  syntaxError('{% for x in xs\nys %}{% endfor %}', /a loop is written/);
  syntaxError('{% for x in xs ys %}{% endfor %}', /something follows the value/);
  syntaxError('{% for x in xs reversed limit:2 %}{% endfor %}', /something follows the value/);
  syntaxError('{% for x in y (1..3) %}{% endfor %}', /something follows the value/);
  syntaxError('{% for x in (1..3) y %}{% endfor %}', /something follows the value/);
  syntaxError('{% for x in xs limitx:2 %}{% endfor %}', /something follows the value/);
});

test('include and render arguments', () => {
  const e = new Engine({ partials: { p: '[{{ a }}|{{ b }}|{{ c }}]', q: '{{ r | join: "," }}|{{ b }}' } });
  assert.equal(e.render('{% include "p", a: 1, b: 2, c: 3 %}', {}), '[1|2|3]');
  assert.equal(e.render('{% include "p", a: "x,y", b: 2 %}', {}), '[x,y|2|]');
  assert.equal(e.render('{% include "p", a: xs[0], b: xs[1] %}', { xs: ['A', 'B'] }), '[A|B|]');
  assert.equal(e.render('{% render "p", a: u.n, b: u["m"] %}', { u: { n: 'N', m: 'M' } }), '[N|M|]');
  assert.equal(e.render('{% include "q", r: (1..3), b: 2 %}', {}), '1,2,3|2');
  assert.equal(e.render('{% include "p",a:1,b:2 %}', {}), '[1|2|]');
  assert.equal(e.render('{% include "p" , a : 1 %}', {}), '[1||]');
  assert.equal(e.render('{% include \'p\', a: 1 %}', {}), '[1||]');
  assert.equal(e.render('{% include "p",\n a: 1,\n b: 2 %}', {}), '[1|2|]');
  assert.throws(() => e.parse('{% include "p", 5 %}'), /arguments are written name: value/);
  assert.throws(() => e.parse('{% include "p", a %}'), /arguments are written name: value/);
  assert.throws(() => e.parse('{% include "p", a: 1 b %}'), TemplateSyntaxError);
  assert.throws(() => e.parse('{% include p %}'), /include takes the name of a partial in quotes/);
  assert.throws(() => e.parse('{% render p %}'), /render takes the name of a partial in quotes/);
  assert.throws(() => e.parse('{% include "p" x %}'), /include takes the name of a partial in quotes/);
  assert.throws(() => e.parse('{% include "../x" %}'), /"\.\.\/x" is not a partial name/);
  assert.throws(() => e.parse('{% include "" %}'), /"" is not a partial name/);
  assert.throws(() => e.parse('{% include "a/" %}'), /is not a partial name/);
});

test('an include defines only the names it is given', () => {
  const strict = new Engine({ strict: true, partials: { p: '{{ S }}{{ a }}', q: '{{ S }}' } });
  assert.throws(() => strict.render('{% include "p" %}', {}), UndefinedVariable);
  assert.throws(() => strict.render('{% include "q" %}', {}), UndefinedVariable);
  assert.throws(() => strict.render('{% include "q", a: 1 %}', {}), UndefinedVariable);
  assert.equal(strict.render('{% include "p", a: 1, S: "s" %}', {}), 's1');
  const steps = new Engine({ partials: { p: '' }, limits: { maxSteps: 1 } });
  assert.equal(steps.render('{% include "p" %}', {}), '', 'a bare include is one step');
});

test('unknown tags and stray end tags', () => {
  syntaxError('{% else %}', /\{% else %\} has no matching opening tag/);
  syntaxError('{% elsif a %}', /\{% elsif %\} has no matching opening tag/);
  syntaxError('{% when 1 %}', /\{% when %\} has no matching opening tag/);
  syntaxError('{% endfor %}', /\{% endfor %\} has no matching opening tag/);
  syntaxError('{% endcase %}', /\{% endcase %\} has no matching opening tag/);
  syntaxError('{% bogus %}', /unknown tag "bogus"/);
  syntaxError('{% elseif a %}', /unknown tag "elseif"/);
  syntaxError('{% ending %}', /has no matching opening tag/);
  syntaxError('{% if a %}{% when 1 %}{% endif %}', /\{% when %\} has no matching opening tag/);
  syntaxError('{% if a %}{% endfor %}', /\{% endfor %\} has no matching opening tag/);
});

test('if: the condition is checked as a whole', () => {
  syntaxError('{% if %}{% endif %}', /the expression ended too soon/);
  syntaxError('{% if a == %}{% endif %}', /the expression ended too soon/);
  syntaxError('{% if a b %}{% endif %}', /something follows the condition/);
  syntaxError('{% if a %}{% elsif b c %}{% endif %}', /something follows the condition/);
  assert.equal(render('{% if a %}1{% elsif b %}2{% elsif c %}3{% else %}4{% endif %}', { c: 1 }), '3');
});

// ---------------------------------------------------------------- survivors: values, reach and filters

test('data keys named like prototype members never read, even when they are own keys', () => {
  const hostile = JSON.parse('{"__proto__":{"a":"A"},"constructor":"C","prototype":"P","ok":"O","nested":{"__proto__":{"a":"A"},"constructor":{"name":"N"},"ok":"K"}}');
  assert.equal(render('{{ __proto__.a }}|{{ constructor }}|{{ prototype }}|{{ ok }}', hostile), '|||O');
  assert.equal(render('{{ nested.__proto__.a }}|{{ nested.constructor.name }}|{{ nested["constructor"] }}|{{ nested.ok }}', hostile), '|||K');
  assert.equal(render('{% for x in nested %}{{ x }}{% endfor %}{% assign c = "constructor" %}{{ nested[c] }}{{ nested["__proto__"] }}', hostile), '');
  const strict = new Engine({ strict: true });
  assert.throws(() => strict.render('{{ constructor }}', hostile), UndefinedVariable);
  assert.throws(() => strict.render('{{ __proto__ }}', hostile), UndefinedVariable);
});

test('a path key must be a name or a whole number: lists and objects as keys read nothing', () => {
  const d = { o: { k: 'K', 1: 'one' }, a: ['k'], n: 1, xs: ['x', 'y'], f: 1.5 };
  assert.equal(render('{{ o[a] }}|{{ o[n] }}|{{ o["k"] }}|{{ o[1] }}', d), '|one|K|one');
  assert.equal(render('{{ xs[n] }}|{{ xs[f] }}|{{ xs[a] }}|{{ xs[-1] }}|{{ xs[-2] }}|{{ xs[-3] }}|{{ xs[2] }}', d), 'y|||y|x||');
  assert.equal(render('{{ xs[0] }}{{ xs["0"] }}', d), 'x');
});

test('functions, symbols and bigints in data read as empty, wherever they sit', () => {
  const f = function secret() { return 1; };
  const d = { s: Symbol('x'), b: 5n, fns: [f, () => 2], o: { s: Symbol('y'), b: 7n, f }, arr: [Symbol('z'), 3n, 'ok'] };
  assert.equal(render('{{ s }}|{{ b }}|{{ o.s }}|{{ o.b }}|{{ o.f }}', d), '||||');
  assert.equal(render('{{ fns[0] }}|{{ fns[1] }}|{{ fns[0].name }}|{{ fns.first }}|{{ fns.last }}', d), '||||');
  assert.equal(render('{{ arr[0] }}|{{ arr[1] }}|{{ arr[2] }}|{{ arr | join: "," }}', d), '||ok|,,ok');
  assert.equal(render('{% for x in fns %}[{{ x }}]{% endfor %}', d), '[][]');
  assert.equal(render('{{ fns | map: "name" | join: "," }}', d), ',');
  assert.equal(render('{{ fns | first }}|{{ fns | last }}|{{ fns | join: "" }}', d), '||');
  assert.equal(render('{{ fns | size }}', d), '2', 'the list itself is data');
});

test('undefined and null are empty and false', () => {
  assert.equal(render('{% if v %}T{% else %}F{% endif %}|{{ v }}|{% if n %}T{% else %}F{% endif %}|{{ n }}', { v: undefined, n: null }), 'F||F|');
  assert.equal(render('{{ xs[0] }}|{{ xs[1] }}', { xs: [undefined, null] }), '|');
  assert.equal(render('{% if v == nil %}Y{% endif %}', { v: undefined }), 'Y');
  assert.equal(render('{{ v | default: "d" }}|{{ v | size }}', { v: undefined }), 'd|0');
});

test('values print as text: lists join, objects become JSON, safe strings are unwrapped', () => {
  const d = { xs: ['a', 1, null, ['b']], o: { a: 1, b: [true] }, n: 12.5, t: true, s: new SafeString('<b>') };
  assert.equal(render('{{ xs }}', d), 'a1b');
  assert.equal(render('{{ o }}', d), '{&quot;a&quot;:1,&quot;b&quot;:[true]}');
  assert.equal(render('{{ n }}|{{ t }}|{{ s }}|{{ s | size }}|{{ s | upcase }}', d), '12.5|true|<b>|3|&lt;B&gt;');
  assert.equal(render('{{ 0 }}|{{ "" }}|{{ false }}', {}), '0||false');
});

test('equality: strings, numbers, nothing, lists and objects, safe strings', () => {
  const t = (c: string, d: unknown = {}) => render(`{% if ${c} %}Y{% else %}N{% endif %}`, d);
  const d = { a: [1, 2], b: [1, 2], c: [2, 1], o: { k: 1 }, p: { k: 1 }, q: { k: 2 }, s: new SafeString('x'), u: undefined, z: null };
  assert.deepEqual([t('a == b', d), t('a == c', d), t('a != c', d), t('o == p', d), t('o == q', d), t('a == o', d)], ['Y', 'N', 'Y', 'Y', 'N', 'N']);
  assert.deepEqual([t('s == "x"', d), t('"x" == s', d), t('s == s', d), t('s != "y"', d)], ['Y', 'Y', 'Y', 'Y']);
  assert.deepEqual([t('u == nil', d), t('z == nil', d), t('u == z', d), t('nil == nil', d), t('missing == nil', d), t('a == nil', d), t('nil == a', d), t('o == nil', d)], ['Y', 'Y', 'Y', 'Y', 'Y', 'N', 'N', 'N']);
  assert.deepEqual([t('1 == "1"', d), t('0 == false', d), t('"" == nil', d), t('1 == 1', d)], ['N', 'N', 'N', 'Y']);
  assert.deepEqual([t('s < "y"', d), t('"w" < s', d), t('s >= "x"', d), t('"x" >= s', d)], ['Y', 'Y', 'Y', 'Y']);
  assert.deepEqual([t('s contains "x"', d), t('a contains 2', d), t('a contains s', d)], ['Y', 'Y', 'N']);
});

test('a missing name reads as nothing to a filter; present data reads through', () => {
  const e = new Engine({ filters: { kind: (v) => (v === null ? 'null' : v === undefined ? 'undef' : typeof v) } });
  assert.equal(e.render('{{ nope | kind }}|{{ x | kind }}|{{ a.b | kind }}|{{ xs[3] | kind }}', { x: 1, a: {}, xs: [] }), 'null|number|null|null');
  assert.equal(e.render('{% assign y = nope %}{{ y | kind }}', {}), 'null');
  assert.equal(e.render('{{ x | kind }}', null), 'null');
  assert.equal(render('{{ a }}', null), '');
  assert.equal(render('{{ a }}', 5), '');
  assert.equal(render('{{ a }}', 'text'), '');
  assert.equal(render('{{ a }}', [1, 2]), '');
  assert.equal(render('{{ size }}|{{ length }}|{{ first }}', ['x', 'y']), '||');
  const strict = new Engine({ strict: true });
  assert.throws(() => strict.render('{{ length }}', 'abc'), UndefinedVariable);
  assert.throws(() => strict.render('{{ a }}', null), UndefinedVariable);
  assert.throws(() => strict.render('{{ a }}', 5), UndefinedVariable);
});

test('strict mode names the path that fails, and lets first/last of an empty list be empty', () => {
  const strict = new Engine({ strict: true });
  const msg = (t: string, d: unknown) => {
    try {
      strict.render(t, d);
    } catch (e) {
      return (e as Error).message;
    }
    return 'no error';
  };
  assert.equal(strict.render('{{ e.first }}|{{ e.last }}|{{ e.size }}', { e: [] }), '||0');
  assert.equal(msg('{{ a.b.c }}', { a: {} }), 'line 1: "a.b" is not defined');
  assert.equal(msg('{{ a.b.c }}', { a: { b: {} } }), 'line 1: "a.b.c" is not defined');
  assert.equal(msg('{{ xs.nope }}', { xs: [1] }), 'line 1: "xs.nope" is not defined');
  assert.equal(msg('{{ xs.length }}', { xs: [1] }), 'line 1: "xs.length" is not defined');
  assert.equal(msg('{{ u[k] }}', { u: { a: 1 }, k: 'zz' }), 'line 1: "u.[…]" is not defined');
  assert.equal(msg('{{ u[k].x }}', { u: { a: 1 }, k: 'zz' }), 'line 1: "u.[…]" is not defined');
  assert.equal(msg('\n{{ u.a[k] }}', { u: { a: { b: 1 } }, k: 'zz' }), 'line 2: "u.a.[…]" is not defined');
  assert.equal(msg('{{ xs[5] }}', { xs: [1] }), 'line 1: "xs.[…]" is not defined');
  assert.equal(msg('{{ s.nope }}', { s: 'str' }), 'line 1: "s.nope" is not defined');
  assert.equal(strict.render('{{ s.size }}', { s: 'str' }), '3');
});

test('safe-string wrappers survive the paths and comparisons that should keep them', () => {
  const d = { m: { inner: new SafeString('<i>') }, l: [new SafeString('<a>'), new SafeString('<b>')] };
  assert.equal(render('{{ m.inner }}|{{ l[1] }}|{{ l.first }}|{{ l | join: "," }}', d), '<i>|<b>|<a>|&lt;a&gt;,&lt;b&gt;');
  assert.equal(render('{{ x.size }}', { x: new SafeString('abcd') }), '4');
  assert.equal(render('{{ x[0] }}|{{ x.first }}|{{ x.nope }}', { x: new SafeString('abcd') }), '||');
  assert.equal(render('{{ x.k }}|{{ x["k"] }}', { x: new SafeString('abcd') }), '|');
});

test('text filters', () => {
  const r = (t: string, d: unknown = {}) => render(t, d);
  assert.equal(r('{{ "ABC" | downcase }}|{{ "abc" | upcase }}|{{ "  a b  " | lstrip }}|{{ "  a b  " | rstrip }}|{{ "  a b  " | strip }}', {}).replace(/ /g, '_'), 'abc|ABC|a_b__|__a_b|a_b');
  assert.equal(r('{{ "\n a\n" | lstrip }}|{{ "a \n" | rstrip }}', {}), 'a\n|a');
  assert.equal(r('{{ "a b" | rstrip }}|{{ "a b" | lstrip }}|{{ "a  " | rstrip | append: "|" }}'), 'a b|a b|a|');
  assert.equal(r('{{ s | strip_newlines }}', { s: 'a\nb\r\nc\rd' }), 'ab' + 'c\rd'.replace('\r', '&#13;').replace('&#13;', '\r'));
  assert.equal(r('{{ "x" | raw }}|{{ "<b>" | raw }}|{{ "<b>" | safe }}'), 'x|<b>|<b>');
  assert.equal(r('{{ "abc" | truncate: 3 }}|{{ "abcd" | truncate: 3 }}|{{ "abcdef" | truncate: 5 }}|{{ "abcdef" | truncate: 5, "" }}|{{ "abcdef" | truncate: 0 }}'), 'abc|...|ab...|abcde|...');
  assert.equal(r('{{ "a b c" | truncatewords: 3 }}|{{ "a b c d" | truncatewords: 3 }}|{{ "a b c d" | truncatewords: 2, "!" }}|{{ "  a   b  c " | truncatewords: 2 }}|{{ "" | truncatewords: 2 }}|{{ "a" | truncatewords: 0 }}'), 'a b c|a b c...|a b!|a b...||a');
  assert.equal(r('{{ "a b c d e f g h i j k l m n o p q" | truncatewords }}'), 'a b c d e f g h i j k l m n o...');
  assert.equal(r('{{ "a-b-c" | replace_first: "-", "+" }}|{{ "a-b-c" | replace_first: "-", "$&" }}|{{ "abc" | replace_first: "x", "y" }}'), 'a+b-c|a$&amp;b-c|abc');
  assert.equal(r('{{ "abc" | split: "" | join: "-" }}|{{ "a,b" | split: "," | size }}|{{ "ab" | split: "z" | size }}'), 'a-b-c|2|1');
  assert.equal(r('{{ xs | join }}|{{ xs | join: ", " }}|{{ one | join: "-" }}|{{ nope | join: "-" }}', { xs: ['a', 'b'], one: 'x' }), 'a b|a, b|x|');
  assert.equal(r('{{ "a" | newline_to_br }}|{{ s | newline_to_br }}', { s: 'a\r\nb\nc<' }), 'a|a<br>\nb<br>\nc&lt;');
  assert.equal(r('{{ "Hello" | capitalize }}|{{ "hELLO wORLD" | capitalize }}|{{ "" | capitalize }}'), 'Hello|Hello world|');
  assert.equal(r('{{ "<a>" | escape }}|{{ "<a>" | escape | size }}'), '&lt;a&gt;|9');
});

test('list filters', () => {
  const r = (t: string, d: unknown = {}) => render(t, d);
  assert.equal(r('{{ xs | first }}|{{ xs | last }}|{{ e | first }}|{{ e | last }}|{{ "str" | first }}|{{ "str" | last }}|{{ nope | first }}', { xs: ['a', 'b', 'c'], e: [] }), 'a|c|||||');
  assert.equal(r('{{ xs | first }}|{{ xs | last }}', { xs: [0, 5] }), '0|5');
  assert.equal(r('{{ xs | reverse | join: "" }}|{{ "ab" | reverse | join: "" }}|{{ nope | reverse | size }}', { xs: [1, 2, 3] }), '321|ab|0');
  assert.equal(r('{{ xs | size }}|{{ "abc" | size }}|{{ n | size }}|{{ nope | size }}', { xs: [1, 2], n: 12345 }), '2|3|5|0');
  assert.equal(r('{{ xs | sort | join: "," }}', { xs: [10, 9, 100, 1] }), '1,9,10,100');
  assert.equal(r('{{ xs | sort | join: "," }}', { xs: ['b', 'B', 'a', 'c', 'a'] }), 'B,a,a,b,c');
  assert.equal(r('{{ xs | sort: "n" | map: "id" | join: "," }}', { xs: [{ id: 'x', n: 3 }, { id: 'y', n: 1 }, { id: 'z', n: 2 }] }), 'y,z,x');
  assert.equal(r('{{ xs | sort: "n" | map: "id" | join: "," }}', { xs: [{ id: 'x', n: 'b' }, { id: 'y', n: 'a' }, { id: 'z', n: 'c' }] }), 'y,x,z');
  assert.equal(r('{{ xs | sort | join: "," }}', { xs: [2, 'b', 1, 'a'] }).split(',').sort().join(','), '1,2,a,b', 'mixed kinds still sort without error');
  assert.equal(r('{{ one | sort | join: "," }}|{{ nope | sort | size }}', { one: 5 }), '5|0');
  assert.equal(r('{{ xs | where: "ok" | map: "n" | join: "," }}', { xs: [{ n: 1, ok: true }, { n: 2, ok: false }, { n: 3 }, { n: 4, ok: 0 }, { n: 5, ok: '' }] }), '1,4,5', 'only false and nil are false');
  assert.equal(r('{{ xs | where: "ok", true | map: "n" | join: "," }}|{{ xs | where: "ok", false | map: "n" | join: "," }}|{{ xs | where: "k", "v" | map: "n" | join: "," }}', { xs: [{ n: 1, ok: true, k: 'v' }, { n: 2, ok: false }, { n: 3, k: 'w' }] }), '1|2|1');
  assert.equal(r('{{ xs | uniq | join: "," }}|{{ ys | uniq | size }}', { xs: [1, 2, 1, 3, 2], ys: [{ a: 1 }, { a: 1 }, { a: 2 }] }), '1,2,3|2');
  assert.equal(r('{{ xs | compact | size }}|{{ xs | compact | join: "," }}', { xs: [1, null, 0, undefined, '', false] }), '4|1,0,,false');
  assert.equal(r('{{ a | concat: b | join: "," }}|{{ a | concat: 3 | join: "," }}|{{ a | concat: nope | join: "," }}|{{ nope | concat: b | join: "," }}', { a: [1], b: [2, 3] }), '1,2,3|1,3|1|2,3');
  assert.equal(r('{{ xs | map: "a" | join: "," }}|{{ ys | map: "a" | size }}', { xs: [{ a: 1 }, { a: 2 }, { b: 3 }], ys: 'str' }), '1,2,|1');
});

test('default: only nothing, false, empty text and empty lists give way', () => {
  const r = (t: string, d: unknown = {}) => render(t, d);
  assert.equal(r('{{ a | default: "d" }}|{{ b | default: "d" }}|{{ c | default: "d" }}|{{ d | default: "d" }}|{{ e | default: "d" }}|{{ f | default: "d" }}|{{ g | default: "d" }}', { a: null, b: false, c: '', d: [], e: 0, f: [0], g: 'x' }), 'd|d|d|d|0|0|x');
  assert.equal(r('{{ a | default }}|{{ a | default: nope }}|{{ a | default: 5 }}', { a: '' }), '||5');
  assert.equal(r('{{ u | default: "d" }}', { u: undefined }), 'd');
  assert.equal(r('{{ n | default: "d" }}|{{ s | default: "d" }}', { n: null, s: new SafeString('') }), 'd|d');
});

test('math filters', () => {
  const r = (t: string, d: unknown = {}) => render(t, d);
  assert.equal(r('{{ 5 | plus: 3 }}|{{ 5 | minus: 3 }}|{{ 5 | times: 3 }}|{{ 10 | divided_by: 4 }}|{{ 10.5 | divided_by: 2 }}|{{ -7 | divided_by: 2 }}|{{ 10 | modulo: 4 }}|{{ -7 | modulo: 3 }}'), '8|2|15|2|5.25|-4|2|-1');
  assert.equal(r('{{ "5" | plus: "3" }}|{{ "a" | minus: 3 }}|{{ nope | times: 3 }}|{{ 1 | minus: nope }}|{{ "2.5" | plus: 1 }}'), '8|-3|0|1|3.5');
  assert.equal(r('{{ 3.14159 | round }}|{{ 3.5 | round }}|{{ 3.14159 | round: 3 }}|{{ 3.14159 | round: 20 }}|{{ 3.14159 | round: -2 }}|{{ 2.5 | round: 0 }}'), '3|4|3.142|3.14159|3|3');
  assert.equal(r('{{ -2.5 | abs }}|{{ 2.1 | ceil }}|{{ -2.1 | ceil }}|{{ 2.9 | floor }}|{{ -2.1 | floor }}'), '2.5|3|-2|2|-3');
  assert.throws(() => r('{{ 1 | modulo: 0 }}'), (e: Error) => e instanceof FilterError && /^line 1: cannot divide by zero$/.test(e.message));
  assert.throws(() => r('\n{{ 1 | divided_by: 0 }}'), (e: Error) => e instanceof FilterError && /^line 2: cannot divide by zero$/.test(e.message));
  assert.throws(() => r('{{ 1 | divided_by: "x" }}'), FilterError);
  assert.throws(() => r('{{ 1 | modulo: nope }}'), FilterError);
});

test('json: safe in a script block, and never wrong about what it holds', () => {
  const j = (v: unknown) => render('{{ v | json }}', { v });
  assert.equal(j('a b c'), '"a\\u2028b\\u2029c"');
  assert.equal(j('a&b'), '"a\\u0026b"');
  assert.equal(j('<!--'), '"\\u003c!--"');
  assert.equal(j(null), 'null');
  assert.equal(render('{{ nope | json }}', {}), 'null');
  assert.equal(j(new SafeString('<b>')), '"\\u003cb\\u003e"');
  assert.equal(j({ a: [1, 'x'] }), '{"a":[1,"x"]}');
  assert.equal(j(1.5), '1.5');
  assert.equal(j(true), 'true');
});

test('date: now and today, epochs in seconds, strings and the codes', () => {
  const r = (t: string, d: unknown = {}) => render(t, d, { now: NOW });
  assert.equal(r('{{ "today" | date: "%Y-%m-%d" }}|{{ "now" | date: "%H" }}'), '2026-03-05|14');
  assert.equal(r('{{ n | date: "%Y-%m-%d %H:%M:%S" }}', { n: 86400 * 365 + 61 }), '1971-01-01 00:01:01');
  assert.equal(r('{{ n | date: "%Y" }}', { n: 1e9 }), '2001');
  assert.equal(r('{{ s | date }}', { s: '2024-02-29' }), '2024-02-29');
  assert.equal(r('{{ s | date: "%B %d" }}', { s: new SafeString('2024-07-04T00:00:00Z') }), 'July 04');
  assert.equal(r('{{ s | date: "%e|%d" }}', { s: '2024-07-04T00:00:00Z' }), ' 4|04');
  assert.equal(r('{{ s | date: "%I %p|%H %p|%I %p|%I" }}', { s: '2024-07-04T00:00:00Z' }), '12 AM|00 AM|12 AM|12');
  assert.equal(strftime(new Date('2024-07-04T12:00:00Z'), '%I %p'), '12 PM');
  assert.equal(strftime(new Date('2024-07-04T11:59:59Z'), '%I %p'), '11 AM');
  assert.equal(strftime(new Date('2024-07-04T13:00:00Z'), '%I %p %% %Q'), '01 PM % %Q');
  assert.deepEqual(['2024-01-15', '2024-02-15', '2024-03-15', '2024-04-15', '2024-05-15', '2024-06-15', '2024-07-15', '2024-08-15', '2024-09-15', '2024-10-15', '2024-11-15', '2024-12-15'].map((s) => strftime(new Date(s), '%B %b')), ['January Jan', 'February Feb', 'March Mar', 'April Apr', 'May May', 'June Jun', 'July Jul', 'August Aug', 'September Sep', 'October Oct', 'November Nov', 'December Dec']);
  assert.deepEqual(['2024-07-07', '2024-07-08', '2024-07-09', '2024-07-10', '2024-07-11', '2024-07-12', '2024-07-13'].map((s) => strftime(new Date(s), '%A %a')), ['Sunday Sun', 'Monday Mon', 'Tuesday Tue', 'Wednesday Wed', 'Thursday Thu', 'Friday Fri', 'Saturday Sat']);
  assert.equal(strftime(new Date('2024-12-31T00:00:00Z'), '%j'), '366');
  assert.equal(strftime(new Date('2023-12-31T00:00:00Z'), '%j'), '365');
  assert.equal(strftime(new Date('2024-01-01T00:00:00Z'), '%j'), '001');
  assert.equal(strftime(new Date('2009-05-06T07:08:09Z'), '%y%m%d%H%M%S'), '090506070809');
  const before = new Date().getUTCFullYear();
  assert.ok(Number(render('{{ "now" | date: "%Y" }}', {})) >= before, 'without a clock, now is the real time');
});

test('variables names every outside name in every kind of expression', () => {
  const e = new Engine();
  assert.deepEqual(e.variables('{{ "lit" }}{{ 5 }}'), []);
  assert.deepEqual(e.variables('{% assign r = (lo..hi) %}{{ r }}'), ['hi', 'lo']);
  assert.deepEqual(e.variables('{% if a == b and c or d contains e %}{% endif %}'), ['a', 'b', 'c', 'd', 'e']);
  assert.deepEqual(e.variables('{{ q | plus: w | f2: key: v }}'.replace('f2', 'default')), ['q', 'v', 'w']);
  assert.deepEqual(e.variables('{% for i in xs limit: n offset: m %}{{ i }}{% else %}{{ z }}{% endfor %}'), ['m', 'n', 'xs', 'z']);
  assert.deepEqual(e.variables('{% case k %}{% when w1, w2 %}{{ inside }}{% else %}{{ other }}{% endcase %}'), ['inside', 'k', 'other', 'w1', 'w2']);
  assert.deepEqual(e.variables('{% capture c %}{{ p }}{% endcapture %}{{ c }}'), ['p']);
  assert.deepEqual(e.variables('{% include "x", a: av, b: bv %}'), ['av', 'bv']);
  assert.deepEqual(e.variables('{% render "x", a: u.n %}'), ['u']);
  assert.deepEqual(e.variables('{% if a %}{{ b }}{% elsif c %}{{ d }}{% else %}{{ f }}{% endif %}'), ['a', 'b', 'c', 'd', 'f']);
  assert.deepEqual(e.variables('{{ a[b[c]] }}'), ['a', 'b', 'c']);
});

test('validate checks partials, and passes anything that is not a template mistake through', () => {
  const e = new Engine({ partials: { ok: '{{ a }}', bad: '{{ a | nofilter }}' } });
  const errs = e.validate('{{ fine }}');
  assert.equal(errs.length, 1);
  assert.match(errs[0]!.message, /unknown filter "nofilter"/);
  assert.ok(errs[0] instanceof TemplateSyntaxError);
  const own = new Engine({ partials: {}, limits: { maxTemplate: 5 } }).validate('123456');
  assert.ok(own[0] instanceof LimitExceeded);
  const boom = new Engine({ partials: { p: 'x' } }) as unknown as { parse: (s: string) => unknown };
  boom.parse = () => {
    throw new RangeError('not a template error');
  };
  assert.throws(() => (boom as unknown as Engine).validate('x'), RangeError);
});

// ---------------------------------------------------------------- survivors: the sandbox

test('limits are exact: one more is refused, the limit itself is allowed', () => {
  const lim = (limits: Record<string, number>, partials: Record<string, string> = {}) => new Engine({ limits, partials });
  // template size
  assert.equal(lim({ maxTemplate: 10 }).render('x'.repeat(10), {}), 'x'.repeat(10));
  assert.throws(() => lim({ maxTemplate: 10 }).render('x'.repeat(11), {}), /the template is 11 characters; the limit is 10/);
  // output
  assert.equal(lim({ maxOutput: 5 }).render('abcde', {}), 'abcde');
  assert.throws(() => lim({ maxOutput: 5 }).render('abcdef', {}), /the output is longer than 5 characters/);
  assert.equal(lim({ maxOutput: 5 }).render('{{ x }}', { x: '12345' }), '12345');
  assert.throws(() => lim({ maxOutput: 5 }).render('{{ x }}', { x: '123456' }), LimitExceeded);
  // steps: a text node is one, an output is two (the node and its value)
  assert.equal(lim({ maxSteps: 4 }).render('{{ a }}{{ b }}', {}), '');
  assert.throws(() => lim({ maxSteps: 3 }).render('{{ a }}{{ b }}', {}), /took more than 3 steps/);
  assert.equal(lim({ maxSteps: 1 }).render('ab', {}), 'ab');
  assert.throws(() => lim({ maxSteps: 1 }).render('a{% if true %}{% endif %}', {}), /took more than 1 steps/);
  // iterations
  const six = { xs: [1, 2, 3, 4, 5, 6] };
  assert.equal(lim({ maxIterations: 5 }).render('{% for x in xs limit:5 %}{{ x }}{% endfor %}', six), '12345');
  assert.throws(() => lim({ maxIterations: 5 }).render('{% for x in xs %}{{ x }}{% endfor %}', six), /loops ran more than 5 passes/);
  assert.throws(() => lim({ maxIterations: 5 }).render('{% for x in xs limit:3 %}{% endfor %}{% for x in xs limit:3 %}{% endfor %}', six), /loops ran more than 5 passes/);
  // ranges
  assert.equal(lim({ maxIterations: 100 }).render('{% for i in (5..104) %}{% endfor %}x', {}), 'x');
  assert.throws(() => lim({ maxIterations: 100 }).render('{% for i in (5..105) %}{% endfor %}', {}), /a range of 101 items is over the loop limit of 100/);
  assert.throws(() => lim({ maxIterations: 100 }).render('{% assign r = (1..500) %}', {}), /a range of 500 items is over the loop limit of 100/);
  assert.equal(lim({ maxIterations: 5 }).render('{% for i in (5..1) %}{{ i }}{% else %}none{% endfor %}', {}), 'none');
  assert.equal(lim({ maxIterations: 5 }).render('{{ (7..3) | size }}', {}), '0');
  assert.equal(lim({ maxIterations: 5 }).render('{{ (1..5) | size }}', {}), '5');
});

test('built values: the filter and assign limits are exact and name what went wrong', () => {
  const e = new Engine({ limits: { maxOutput: 200, maxTemplate: 10_000 } });
  const s100 = 'x'.repeat(100);
  assert.equal(e.render('{{ a | append: b | size }}', { a: s100, b: s100 }), '200');
  assert.throws(() => e.render('{{ a | append: b | size }}', { a: s100 + 'x', b: s100 }), /a value built by "append" is longer than 200/);
  assert.throws(() => e.render('{{ a | safe | append: b | safe | size }}', { a: s100 + 'x', b: s100 }), /a value built by "append"/);
  assert.throws(() => e.render('{{ a | concat: a | size }}', { a: Array.from({ length: 101 }, () => 1) }), /a value built by "concat" is longer than 200/);
  assert.equal(e.render('{{ a | concat: a | size }}', { a: Array.from({ length: 100 }, () => 1) }), '200');
  assert.throws(() => e.render('{{ a | raw | size }}', { a: 'x'.repeat(201) }), /a value built by "raw" is longer than 200/);
  assert.equal(e.render(`{% assign s = "${'y'.repeat(200)}" %}{{ s | size }}`, {}), '200');
  assert.throws(() => e.render(`{% assign s = "${'y'.repeat(201)}" %}`, {}), /a value assigned is longer than 200/);
  assert.equal(e.render('{% assign s = big %}{{ s.size }}', { big: Array.from({ length: 300 }, () => 1) }), '300', 'only text is bounded on assignment');
  assert.equal(e.render('{% assign s = n %}{{ s }}', { n: 12345678 }), '12345678');
});

test('includes nest to maxIncludeDepth and no deeper', () => {
  const chain = (n: number) => Object.fromEntries(Array.from({ length: n }, (_x, i) => [`p${i}`, i === n - 1 ? 'end' : `{% include "p${i + 1}" %}`]));
  const run = (max: number, n: number) => new Engine({ limits: { maxIncludeDepth: max }, partials: chain(n) }).render('{% include "p0" %}', {});
  assert.equal(run(3, 3), 'end', 'three deep is allowed');
  assert.throws(() => run(3, 4), /partials are nested more than 3 deep/);
  assert.equal(run(1, 1), 'end');
  assert.throws(() => run(1, 2), /partials are nested more than 1 deep/);
  assert.throws(() => run(0, 1), /partials are nested more than 0 deep/);
  const r = new Engine({ limits: { maxIncludeDepth: 2 }, partials: { a: '{% render "b" %}', b: '{% render "c" %}', c: 'x' } });
  assert.throws(() => r.render('{% render "a" %}', {}), /nested more than 2 deep/);
});

test('break and continue outside a loop end the template where they stand', () => {
  assert.equal(render('a{% break %}b', {}), 'a');
  assert.equal(render('a{% continue %}b', {}), 'a');
  assert.equal(render('a{% if true %}b{% break %}c{% endif %}d', {}), 'ab');
  assert.equal(render('a{% for x in xs %}{% break %}{% endfor %}b', { xs: [1] }), 'ab');
  assert.equal(render('{% for x in xs %}{{ x }}{% if x == 2 %}{% continue %}{% endif %}.{% endfor %}', { xs: [1, 2, 3] }), '1.23.');
  assert.equal(render('{% for x in xs %}[{% for y in ys %}{{ y }}{% if y == 2 %}{% break %}{% endif %}{% endfor %}]{% endfor %}', { xs: [1, 2], ys: [1, 2, 3] }), '[12][12]');
  assert.equal(new Engine({ partials: { p: 'a{% break %}b' } }).render('{% for x in xs %}{% include "p" %}|{% endfor %}', { xs: [1, 2] }), 'a');
});

test('forloop: every field', () => {
  assert.equal(render('{% for x in xs %}{{ forloop.index }}{{ forloop.index0 }}{{ forloop.rindex }}{{ forloop.rindex0 }}{{ forloop.first }}{{ forloop.last }}{{ forloop.length }}|{% endfor %}', { xs: ['a', 'b', 'c'] }), '1032truefalse3|2121falsefalse3|3210falsetrue3|');
  assert.equal(render('{% for x in xs %}{{ forloop.length }}{{ forloop.first }}{{ forloop.last }}{% endfor %}', { xs: ['a'] }), '1truetrue');
  assert.equal(render('{% for x in xs limit:2 %}{{ forloop.length }}{{ forloop.rindex }}{% endfor %}', { xs: [1, 2, 3, 4] }), '2221');
  assert.equal(render('{% for x in xs reversed %}{{ forloop.index }}{{ x }}{% endfor %}', { xs: ['a', 'b'] }), '1b2a');
  assert.equal(render('{% for i in xs %}{% for j in xs %}{{ forloop.index }}{% endfor %}{{ forloop.index }}{% endfor %}', { xs: [1, 2] }), '121122', 'the inner loop has its own forloop');
});

test('forloop is gone after the loop, and loop variables do not leak', () => {
  assert.equal(render('{% for x in xs %}{{ x }}{% endfor %}[{{ x }}][{{ forloop.index }}]', { xs: [1] }), '1[][]');
  assert.equal(render('{% for x in xs %}{% assign last = x %}{% endfor %}{{ last }}', { xs: [1, 2] }), '2', 'assign inside a loop is for the whole template');
  assert.equal(render('{% for x in xs %}{% capture c %}{{ x }}{% endcapture %}{% endfor %}{{ c }}', { xs: [1, 2] }), '2');
});

test('a partial parsed once is not read again', () => {
  let reads = 0;
  const partials = { get p() { reads++; return 'P'; } };
  const e = new Engine({ partials });
  assert.equal(e.render('{% include "p" %}{% include "p" %}{% render "p" %}', {}), 'PPP');
  assert.equal(reads, 1, 'one read, then the parsed copy is reused');
  assert.equal(e.render('{% include "p" %}', {}), 'P');
  assert.equal(reads, 1);
});

test('assign and capture inside an include are the includer\'s; inside a render they are the partial\'s', () => {
  const e = new Engine({ partials: { inc: '{% assign made = "m" %}{% capture cap %}c{% endcapture %}', inner: '{% for i in (1..2) %}{% assign loopmade = i %}{% endfor %}' } });
  assert.equal(e.render('{% include "inc" %}[{{ made }}{{ cap }}]', {}), '[mc]');
  assert.equal(e.render('{% render "inc" %}[{{ made }}{{ cap }}]', {}), '[]');
  assert.equal(e.render('{% include "inner" %}[{{ loopmade }}]', {}), '[2]');
  assert.equal(e.render('{% for x in xs %}{% include "inc" %}{% endfor %}[{{ made }}]', { xs: [1] }), '[m]');
  assert.equal(e.render('{% for x in xs %}{% render "inc" %}{% endfor %}[{{ made }}]', { xs: [1] }), '[]');
  assert.equal(new Engine({ partials: { p: '{{ outer }}|{{ x }}' } }).render('{% for x in xs %}{% include "p" %};{% endfor %}', { xs: [1, 2], outer: 'o' }), 'o|1;o|2;');
  assert.equal(new Engine({ partials: { p: '[{{ outer }}|{{ x }}|{{ y }}]' } }).render('{% for x in xs %}{% render "p", y: x %}{% endfor %}', { xs: [1, 2], outer: 'o' }), '[||1][||2]');
});

test('output tags escape only what is not already safe; captures are safe once', () => {
  assert.equal(render('{% capture c %}<{{ x }}>{% endcapture %}{{ c }}|{{ c | upcase }}|{{ c | safe }}', { x: '&' }), '<&amp;>|&lt;&amp;AMP;&gt;|<&amp;>');
  assert.equal(render('{{ x | escape | safe }}|{{ x | safe | escape }}', { x: '<' }), '&lt;|&lt;');
  assert.equal(render('{{ x | default: "<d>" }}|{{ x | default: y }}', { y: new SafeString('<y>') }), '&lt;d&gt;|<y>');
  assert.equal(render('{{ x | json }}', { x: '"' }), '"\\""');
});

// ---------------------------------------------------------------- survivors: hostile size and shape

test('a template cannot be made slow by the shape of its whitespace or its tags', () => {
  const ws = ' '.repeat(100_000);
  const e = new Engine({ limits: { maxTemplate: 1_000_000 } });
  const quick = (what: string, f: () => unknown) => {
    const t = Date.now();
    try {
      f();
    } catch {
      // a refusal is fine; taking long over it is not
    }
    const took = Date.now() - t;
    assert.ok(took < 5000, `${what} took ${took} ms`);
  };
  quick('whitespace before a trimming tag', () => e.parse(`${ws}x{{- 1 }}`));
  quick('whitespace in a for header', () => e.parse(`{% for x in a${ws}b %}{% endfor %}`));
  quick('whitespace and a limit in a for header', () => e.parse(`{% for x in a${ws}limit:1 b %}{% endfor %}`));
  quick('whitespace in a when list', () => e.parse(`{% case a %}{% when a${ws}b %}{% endcase %}`));
  quick('whitespace in a case subject', () => e.parse(`{% case a${ws}b %}{% endcase %}`));
  quick('very many outputs and no tags', () => e.parse('{{ a }}'.repeat(100_000)));
  quick('very many for options', () => e.parse(`{% for x in a ${'limit:1 '.repeat(50_000)}y %}{% endfor %}`));
  quick('a range that never closes', () => e.parse(`{% for x in (${'1..'.repeat(100_000)} %}{% endfor %}`));
  quick('rstrip of whitespace', () => e.render('{{ s | rstrip }}', { s: `${ws}x` }));
});

test('the for header is read the same when written with odd spacing or quoted keys', () => {
  const d = { 'two  spaces': [1, 2], "it's": [3], xs: [1, 2, 3, 4], n: 2 };
  const r = (t: string) => render(t, d);
  assert.equal(r('{% for x in xs   limit:2   offset:1   reversed %}{{ x }}{% endfor %}'), '32', 'the list is reversed, then offset, then limited');
  assert.equal(r('{% for x in xs\tlimit:n %}{{ x }}{% endfor %}'), '12');
  assert.equal(render('{% for x in data["two  spaces"] %}{{ x }}{% endfor %}', { data: d }), '12', 'the key keeps its two spaces');
  assert.equal(render(`{% for x in data["it's"] %}{{ x }}{% endfor %}`, { data: d }), '3');
  assert.equal(render('{% for x in data[\'two  spaces\'] limit:1 %}{{ x }}{% endfor %}', { data: d }), '1');
  assert.equal(render('{% for x in data["limit: 1"] %}{{ x }}{% endfor %}', { data: { 'limit: 1': [7] } }), '7', 'text that looks like an option, inside a string, is not one');
  assert.equal(render('{% for x in data["a reversed"] reversed %}{{ x }}{% endfor %}', { data: { 'a reversed': [1, 2] } }), '21');
  assert.equal(render('{% for x in data["a reversed"] %}{{ x }}{% endfor %}', { data: { 'a reversed': [1, 2] } }), '12');
});

test('filters refuse to build a huge value, and do not work in quadratic time to build a long list', () => {
  const e = new Engine({ limits: { maxOutput: 1000 } });
  const s500 = 'x'.repeat(500);
  const refuses = (t: string, d: unknown, re: RegExp) => assert.throws(() => e.render(t, d), (x: Error) => x instanceof LimitExceeded && re.test(x.message), t);
  assert.equal(e.render('{{ s | replace: "x", "yy" | size }}', { s: s500 }), '1000', 'exactly the limit');
  refuses('{{ s | replace: "x", "yyy" | size }}', { s: s500 }, /a value built by "replace" is longer than 1000/);
  refuses('{{ s | replace: "", "yyy" | size }}', { s: s500 }, /a value built by "replace" is longer than 1000/);
  assert.equal(e.render('{{ s | replace: "", "y" | size }}', { s: s500 }), '999', 'between the letters only');
  assert.equal(e.render('{{ s | replace: "xx", "y" | size }}', { s: s500 }), '250');
  assert.equal(e.render('{{ s | replace: "q", "yyy" | size }}', { s: s500 }), '500', 'nothing found, nothing grows');
  const big = { s: 'x'.repeat(1000), b: 'y'.repeat(1000) };
  refuses('{{ s | replace: "", b | size }}', big, /a value built by "replace"/);
  assert.equal(e.render('{{ xs | join: "," | size }}', { xs: Array.from({ length: 250 }, () => 'abc') }), '999', 'exactly the limit is 250 items of 3 and 249 commas');
  assert.equal(e.render('{{ xs | join: "," | size }}', { xs: Array.from({ length: 250 }, () => 'abc') }), '999');
  assert.equal(e.render('{{ xs | join: "," | size }}', { xs: Array.from({ length: 251 }, () => 'a') }), '501');
  refuses('{{ xs | join: s | size }}', { xs: ['a', 'b'], s: 'x'.repeat(1000) }, /a value built by "join" is longer than 1000/);
  assert.equal(e.render('{{ xs | join: s | size }}', { xs: ['a', 'b'], s: 'x'.repeat(998) }), '1000');
  assert.equal(e.render('{{ xs | join: s | size }}', { xs: ['abc'], s: 'x'.repeat(5000) }), '3', 'a separator is only counted between items');
  assert.equal(e.render('{{ xs | join: s | size }}', { xs: [], s: 'x'.repeat(5000) }), '0');
  const many = Array.from({ length: 200_000 }, (_x, i) => i % 7);
  const t0 = Date.now();
  assert.equal(new Engine({ limits: { maxOutput: 10_000_000 } }).render('{{ xs | uniq | join: "," }}', { xs: many }), '0,1,2,3,4,5,6');
  assert.ok(Date.now() - t0 < 5000, 'uniq is one pass');
});

test('uniq keeps the first of each, by what == calls equal', () => {
  const nan = Number.NaN;
  const d = { xs: [1, '1', 1, 'a', 'a', true, 'true', true, null, undefined, null, false, 0, '', [1], [1], [2], { a: 1 }, { a: 1 }, { a: 2 }, new SafeString('a'), new SafeString('a'), nan, nan] };
  const out = render('{% assign u = xs | uniq %}{{ u | size }}|{{ u | json }}', d);
  assert.equal(out, '15|[1,"1","a",true,"true",null,false,0,"",[1],[2],{"a":1},{"a":2},null,null]', 'a safe string equals the same text; each NaN stands alone (and prints as null)');
});

test('a backtick is escaped, since it can end an attribute or open a script template', () => {
  assert.equal(render('{{ s }}', { s: '`${x}`' }), '&#96;${x}&#96;');
  assert.equal(render('{{ s | escape }}', { s: '`' }), '&#96;');
  assert.equal(render('{{ s | newline_to_br }}', { s: '`\n' }), '&#96;<br>\n');
});

// ---------------------------------------------------------------- survivors: second pass

test('a safe string prints as its text', () => {
  assert.equal(String(new SafeString('<b>')), '<b>');
  assert.equal(`${new SafeString('x')}`, 'x');
  assert.equal(new SafeString('y').toString(), 'y');
});

test('a word that only looks like punctuation or a name is not one', () => {
  syntaxError('{{ x | upcase: 1: 2 }}', /something follows the expression/);
  syntaxError('{{ x | upcase: "a": 2 }}', /something follows the expression/);
  syntaxError('{{ x | upcase: a ":" 2 }}', /something follows the expression/);
  syntaxError('{{ x | upcase: a "x" }}', /something follows the expression/);
  syntaxError('{% if a "==" b %}x{% endif %}', /something follows the condition/);
  syntaxError('{% if a "contains" b %}x{% endif %}', /something follows the condition/);
  syntaxError('{% if a "<" b %}x{% endif %}', /something follows the condition/);
  assert.equal(render('{{ "(" }}{{ ")" }}{{ "==" }}{{ "contains" }}', {}), '()==contains');
});

test('include arguments: only name: value pairs, split at commas that are not inside a value', () => {
  const e = new Engine({ partials: { p: '[{{ a }}|{{ b }}]' } });
  assert.equal(e.render('{% include "p", a: ",", b: 2 %}', {}), '[,|2]');
  assert.equal(e.render('{% include "p", a: "(", b: 2 %}', {}), '[(|2]');
  assert.equal(e.render('{% include "p", a: ")", b: 2 %}', {}), '[)|2]');
  assert.equal(e.render('{% include "p", a: "[", b: 2 %}', {}), '[[|2]');
  assert.equal(e.render('{% include "p", a: "]", b: 2 %}', {}), '[]|2]');
  assert.equal(e.render('{% include "p", a: "x, y", b: "p, q" %}', {}), '[x, y|p, q]');
  assert.throws(() => e.parse('{% include "p", ",": 1 %}'), /arguments are written name: value/);
  assert.throws(() => e.parse('{% include "p", ",", a: 1 %}'), /arguments are written name: value/);
  assert.throws(() => e.parse('{% include "p", 5: 1 %}'), /arguments are written name: value/);
  assert.throws(() => e.parse('{% include "p", "a": 1 %}'), /arguments are written name: value/);
  assert.throws(() => e.parse('{% include "p", : 1 %}'), /arguments are written name: value/);
  assert.throws(() => e.parse('{% include "p", a: 1 2 %}'), /something follows the value/);
  assert.throws(() => e.parse('{% include "p", a: b c %}'), /something follows the value/);
  assert.throws(() => e.parse('{% include "p", a: xs[1, 2] %}'), /expected "\]" but found ","/);
  assert.throws(() => e.parse('{% include "p", a: (1, 2) %}'), /expected "\.\." but found ","/);
  assert.throws(() => e.parse('{% include foo "p" %}'), /include takes the name of a partial in quotes/);
  assert.throws(() => e.parse('{% render x "p", a: 1 %}'), /render takes the name of a partial in quotes/);
});

test('case: a whitespace-only gap before the first when is fine, anything else is not', () => {
  assert.equal(render('{% case k %}\n  {% when 1 %}one{% endcase %}', { k: 1 }), 'one');
  assert.equal(render('{% case k %} \t\n{% when 1 %}one{% else %}other{% endcase %}', { k: 2 }), 'other');
  assert.equal(render('{% case k %}{% else %}e{% endcase %}', { k: 1 }), 'e');
  assert.equal(render('{% case k %}{% endcase %}x', { k: 1 }), 'x');
  assert.equal(render('{% case k %}\n{% endcase %}x', { k: 1 }), 'x');
  syntaxError('{% case k %}{{ x }}{% when 1 %}{% endcase %}', /nothing may come between/);
  syntaxError('{% case k %}{% assign a = 1 %}{% when 1 %}{% endcase %}', /nothing may come between/);
  syntaxError('{% case k %}{% if a %}{% endif %}{% when 1 %}{% endcase %}', /nothing may come between/);
  syntaxError('{% case k %} x {% when 1 %}{% endcase %}', /nothing may come between/);
  syntaxError('{% case k %}{{ x }}{% else %}{% endcase %}', /nothing may come between/);
  const e = new Engine({ limits: { maxDepth: 4 } });
  const inside = (n: number) => '{% if a %}'.repeat(n) + '{% case a %}{% endcase %}' + '{% endif %}'.repeat(n);
  assert.doesNotThrow(() => e.parse(inside(3)));
  assert.throws(() => e.parse(inside(4)), /nested too deeply/);
});

test('a raw block that is empty adds nothing, and trimming only takes from the start of what follows', () => {
  assert.equal(new Engine({ limits: { maxSteps: 0 } }).render('{% raw %}{% endraw %}', {}), '');
  assert.equal(new Engine({ limits: { maxSteps: 0 } }).render('{% comment %}x{% endcomment %}', {}), '');
  assert.equal(render('{{ a -}}b c', { a: 1 }), '1b c');
  assert.equal(render('{{ a -}}  b  c', { a: 1 }), '1b  c');
  assert.equal(render('{% raw -%}a b{% endraw %}', {}), 'a b');
  assert.equal(render('{% raw -%}  a  b{% endraw %}', {}), 'a  b');
  assert.equal(render('{% if true -%}x y{% endif %}', {}), 'x y');
});

test('ordering needs the same kind on both sides, numbers or text', () => {
  const t = (c: string, d: unknown = {}) => render(`{% if ${c} %}Y{% else %}N{% endif %}`, d);
  assert.deepEqual([t('1 < "5"'), t('"5" > 1'), t('"5" < 9'), t('9 > "5"'), t('1 <= "5"'), t('5 >= "5"'), t('a < 3', { a: '2' }), t('a > 1', { a: '2' })], ['N', 'N', 'N', 'N', 'N', 'N', 'N', 'N']);
});

test('lists made from nothing, text split into characters, and sorting of mixed lists', () => {
  assert.equal(render('{{ u | reverse | size }}|{{ u | sort | size }}|{{ u | uniq | size }}|{{ u | compact | size }}|{{ u | join: "," }}', { u: undefined }), '0|0|0|0|');
  assert.equal(render('{{ "a😀b" | split: "" | size }}|{{ "a😀b" | split: "" | join: "," }}', {}), '3|a,😀,b');
  const mixed = (xs: unknown[]) => render('{{ xs | sort | join: "," }}', { xs });
  assert.equal(mixed([2, 'b', 1, 'a']), '1,2,a,b');
  assert.equal(mixed(['b', 2, 'a', 1]), '1,2,a,b');
  assert.equal(mixed(['y', 3, 'x', 1, 2]), '1,2,3,x,y');
  assert.equal(mixed([10, 'a', 9, 'B']), '9,10,B,a');
  assert.equal(mixed(['a', 1]), '1,a');
  assert.equal(mixed([1, 'a']), '1,a');
  assert.equal(mixed(['b', 'a', 'b', 'a']), 'a,a,b,b');
  assert.equal(mixed([true, false]).split(',').sort().join(','), 'false,true');
});

test('sorting keeps the order of items that tie, whatever kind they are', () => {
  const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l', 'm', 'n', 'o', 'p', 'q', 'r', 's', 't', 'u', 'v', 'w', 'x', 'y', 'z'];
  const rows = (k: unknown) => names.map((n) => ({ n, k }));
  const order = (k: unknown) => render('{{ xs | sort: "k" | map: "n" | join: "" }}', { xs: rows(k) });
  assert.equal(order(null), names.join(''));
  assert.equal(order(true), names.join(''));
  assert.equal(order(false), names.join(''));
  assert.equal(order({ x: 1 }), names.join(''));
  assert.equal(order(5), names.join(''));
  assert.equal(order('same'), names.join(''));
  assert.equal(render('{{ xs | sort | json }}', { xs: [1, '1'] }), '[1,"1"]');
  assert.equal(render('{{ xs | sort | json }}', { xs: ['1', 1] }), '["1",1]');
  assert.equal(render('{{ xs | sort: "k" | map: "n" | join: "" }}', { xs: [{ n: 1, k: 2 }, { n: 2, k: 1 }, { n: 3, k: 1 }, { n: 4, k: 2 }] }), '2314');
});

test('include arguments cannot start with punctuation', () => {
  const e = new Engine({ partials: { p: '{{ a }}' } });
  for (const lead of [')', ']', '(', '[', ':', '.', '|', '<', '>', '==', '..']) assert.throws(() => e.parse(`{% include "p", ${lead} a: 1 %}`), /arguments are written name: value|expected/, lead);
  assert.equal(e.render('{% include "p",, a: 1 %}', {}), '1', 'a stray comma between arguments is skipped');
  assert.equal(e.render('{% include "p", , a: 1, , %}', {}), '1');
});
