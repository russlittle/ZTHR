import assert from 'node:assert/strict';
import { test } from 'node:test';
import { accessibleName, check, composite, contrastRatio, focusOrder, formatReport, luminance, parseColor } from './index.ts';
import { parse, query } from '../html-parse/index.ts';

const rules = (html: string, o = {}) => check(html, o).findings.map((f) => f.rule);
const only = (html: string, rule: string, o = {}) => check(html, o).findings.filter((f) => f.rule === rule);

test('contrast ratios match the WCAG definition at its known points', () => {
  const white = { r: 255, g: 255, b: 255 };
  assert.equal(contrastRatio({ r: 0, g: 0, b: 0 }, white), 21);
  assert.equal(contrastRatio(white, white), 1);
  assert.equal(contrastRatio(parseColor('#767676')!, white).toFixed(2), '4.54');
  assert.equal(contrastRatio(parseColor('#777777')!, white).toFixed(2), '4.48');
  assert.equal(contrastRatio(parseColor('#ff0000')!, white).toFixed(2), '4.00');
  assert.equal(contrastRatio(parseColor('#595959')!, white).toFixed(2), '7.00');
  assert.equal(luminance({ r: 255, g: 255, b: 255 }), 1);
  assert.equal(luminance({ r: 0, g: 0, b: 0 }), 0);
  assert.equal(contrastRatio(white, parseColor('#767676')!), contrastRatio(parseColor('#767676')!, white), 'order does not matter');
});

test('colours read in every common form, and unknown ones are not guessed', () => {
  assert.deepEqual(parseColor('#fff'), { r: 255, g: 255, b: 255, a: 1 });
  assert.deepEqual(parseColor('#336699'), { r: 51, g: 102, b: 153, a: 1 });
  assert.deepEqual(parseColor('#33669980'), { r: 51, g: 102, b: 153, a: 128 / 255 });
  assert.deepEqual(parseColor('rgb(10, 20, 30)'), { r: 10, g: 20, b: 30, a: 1 });
  assert.deepEqual(parseColor('rgba(10 20 30 / 50%)'), { r: 10, g: 20, b: 30, a: 0.5 });
  assert.deepEqual(parseColor('rgb(100%, 0%, 0%)'), { r: 255, g: 0, b: 0, a: 1 });
  assert.deepEqual(parseColor('hsl(0, 100%, 50%)'), { r: 255, g: 0, b: 0, a: 1 });
  assert.deepEqual(parseColor('hsl(120 100% 25%)'), { r: 0, g: 128, b: 0, a: 1 });
  assert.deepEqual(parseColor('NAVY'), { r: 0, g: 0, b: 128, a: 1 });
  for (const bad of ['', 'notacolor', '#12', '#12345', 'rgb(1,2)', 'var(--x)', 'currentcolor', 'rebeccapurple']) assert.equal(parseColor(bad), null, bad);
  assert.deepEqual(composite({ r: 0, g: 0, b: 0, a: 0.5 }, { r: 255, g: 255, b: 255, a: 1 }), { r: 128, g: 128, b: 128, a: 1 });
});

test('low contrast text is found with its ratio; the large-text allowance and AAA level apply', () => {
  const grey = '<p style="color:#777777">Quiet text</p>';
  const f = only(grey, 'color-contrast');
  assert.equal(f.length, 1);
  assert.match(f[0]!.message, /^The contrast ratio is 4\.48:1; 4\.5:1 is needed for text\./);
  assert.equal(f[0]!.wcag, '1.4.3');
  assert.deepEqual(rules('<p style="color:#767676">Fine</p>'), []);
  assert.deepEqual(rules('<p style="color:#777777;font-size:24px">Large</p>'), [], 'large text needs only 3:1');
  assert.deepEqual(rules('<p style="color:#777777;font-size:19px;font-weight:700">Bold large</p>'), []);
  assert.equal(only('<p style="color:#777777;font-size:17px;font-weight:700">Bold, not large</p>', 'color-contrast').length, 1);
  assert.equal(only('<p style="color:#767676">AAA</p>', 'color-contrast', { level: 'AAA' })[0]?.wcag, '1.4.6');
  const h = only('<h1 style="color:#aaaaaa">Big heading</h1>', 'color-contrast');
  assert.equal(h.length, 1, '#aaa on white is 2.32:1, below even the large-text 3:1');
  assert.match(h[0]!.message, /3:1 is needed for large text/);
});

test('contrast follows inherited colour, backgrounds on ancestors, transparency, and gives up on images', () => {
  assert.equal(only('<div style="background:#000000"><p style="color:#222222">dark on dark</p></div>', 'color-contrast').length, 1);
  assert.deepEqual(rules('<div style="background-color:#000"><p style="color:#fff">light on dark</p></div>'), []);
  assert.equal(only('<div style="color:#999999"><section><p>inherits</p></section></div>', 'color-contrast').length, 1, 'colour inherited from an ancestor');
  assert.equal(only('<div style="background:rgba(0,0,0,0.1)"><p style="color:#8a8a8a">over translucent</p></div>', 'color-contrast').length, 1, 'composited over white first');
  assert.deepEqual(rules('<div style="background-image:url(a.png)"><p style="color:#999">unknown backdrop</p></div>'), [], 'not judged when the backdrop is unknown');
  assert.deepEqual(rules('<p style="color:var(--x)">custom property</p>'), [], 'not judged when the colour is not known');
  assert.deepEqual(rules('<p>no colours declared at all</p>'), []);
  assert.deepEqual(rules('<p hidden style="color:#fefefe">hidden</p><p style="display:none;color:#fefefe">gone</p>'), []);
});

test('images need alt text; a file name is not a description; decorative images are allowed', () => {
  assert.deepEqual(only('<img src="a.png">', 'image-alt').map((f) => f.impact), ['critical']);
  assert.deepEqual(rules('<img src="a.png" alt="">'), [], 'empty alt marks it decorative');
  assert.deepEqual(rules('<img src="a.png" role="presentation">'), []);
  assert.deepEqual(rules('<img src="a.png" aria-label="Logo">'), []);
  assert.equal(only('<img src="a.png" alt="IMG_0042.jpg">', 'image-alt-filename').length, 1);
  assert.equal(only('<img src="a.png" alt="image">', 'image-alt-filename').length, 1);
  assert.deepEqual(rules('<img src="a.png" alt="A red kite over a field">'), []);
  assert.equal(only('<input type="image" src="go.png">', 'input-image-alt').length, 1);
  assert.deepEqual(rules('<input type="image" src="go.png" alt="Search">'), []);
  assert.equal(only('<img src="a.png" alt="" aria-label="x">', 'image-alt-conflict').length, 1);
});

test('links, buttons, frames and fields need names', () => {
  assert.equal(only('<a href="/x"></a>', 'link-name').length, 1);
  assert.deepEqual(rules('<a href="/x"><img src="i.png" alt="Home"></a>'), []);
  assert.equal(only('<a href="/x"><img src="i.png" alt=""></a>', 'link-name').length, 1);
  assert.equal(only('<a href="/x">click here</a>', 'link-purpose').length, 1);
  assert.deepEqual(rules('<a name="anchor"></a>'), [], 'an anchor with no href is not a link');
  assert.equal(only('<button></button>', 'button-name').length, 1);
  assert.deepEqual(rules('<button>Save</button><button aria-label="Close">x</button><input type="submit"><div role="button" aria-label="Go"></div>'), []);
  assert.equal(only('<div role="button"></div>', 'button-name').length, 1);
  assert.equal(only('<iframe src="https://x.test"></iframe>', 'frame-title').length, 1);
  assert.deepEqual(rules('<iframe title="Map" src="https://x.test"></iframe>'), []);
  assert.equal(only('<input type="text" id="n">', 'label').length, 1);
  assert.match(only('<input type="text" placeholder="Name">', 'label')[0]!.message, /placeholder/);
  assert.deepEqual(rules('<label for="n">Name</label><input id="n"><label>Mail <input type="email"></label><input aria-label="Q"><input type="hidden" name="t"><select aria-labelledby="l"></select><span id="l">Pick</span>'), []);
  assert.equal(only('<select></select><textarea></textarea>', 'label').length, 2);
});

test('the accessible name uses labelledby first, ignores hidden content, and counts child images', () => {
  const doc = parse('<span id="a">Alpha</span><span id="b" hidden>Hidden</span><button id="x" aria-labelledby="a b" aria-label="Zed">T</button><button id="y" aria-label="Zed">T</button><button id="z">Go <span hidden>no</span><img alt="now" src="i"> <i aria-hidden="true">x</i></button><a id="t" href="/" title="Titled"></a>');
  const name = (id: string) => accessibleName(query(doc, `#${id}`)[0]!, doc);
  assert.equal(name('x'), 'Alpha Hidden', 'labelledby may name from a hidden element, and beats aria-label');
  assert.equal(name('y'), 'Zed');
  assert.equal(name('z'), 'Go now');
  assert.equal(name('t'), 'Titled');
});

test('references to ids that do not exist, and duplicate ids, are reported', () => {
  assert.equal(only('<input aria-labelledby="nope" aria-label="x">', 'aria-reference').length, 1);
  assert.equal(only('<label for="ghost">x</label>', 'label-for').length, 1);
  const dup = only('<div id="a"></div><p id="a"></p><i id="a"></i>', 'duplicate-id');
  assert.equal(dup.length, 2);
  assert.match(dup[0]!.message, /"a" is used more than once/);
});

test('ARIA misuse: unknown roles and attributes, hidden but focusable, presentational controls', () => {
  assert.equal(only('<div role="buton">x</div>', 'aria-role').length, 1);
  assert.deepEqual(rules('<div role="navigation search">x</div>'), [], 'the first known role in the list is used');
  assert.equal(only('<div aria-lable="x">x</div>', 'aria-attr').length, 1);
  assert.deepEqual(rules('<div aria-live="polite" aria-atomic="true">x</div>'), []);
  assert.equal(only('<div aria-hidden="true"><a href="/x">x</a></div>', 'aria-hidden-focus').length, 1);
  assert.deepEqual(rules('<div aria-hidden="true"><a href="/x" tabindex="-1">x</a></div>'), []);
  assert.equal(only('<button role="presentation">x</button>', 'presentation-focusable').length, 1);
  assert.equal(only('<a href="/x">go <button>b</button></a>', 'nested-interactive').length, 1);
  assert.equal(only('<div role="checkbox"></div>', 'aria-name').length, 1);
});

test('tab order: positive tabindex is flagged and goes first; hidden and disabled things are skipped', () => {
  const html = '<a href="/1" id="one">1</a><button id="two" tabindex="3">2</button><input id="three" tabindex="1"><div id="four" tabindex="0">4</div><span id="five" tabindex="-1">5</span><button id="six" disabled>6</button><a id="seven">7</a><div hidden><a href="/h" id="eight">8</a></div><input type="hidden" id="nine"><a href="/10" id="ten">10</a>';
  const order = focusOrder(parse(html)).map((e) => e.attrs.find((a) => a.name === 'id')!.value);
  assert.deepEqual(order, ['three', 'two', 'one', 'four', 'ten']);
  const f = only(html, 'tabindex-positive');
  assert.equal(f.length, 2);
  assert.equal(f[0]!.impact, 'serious');
});

test('headings: skipped levels, empty headings, extra h1', () => {
  assert.deepEqual(rules('<h1>A</h1><h2>B</h2><h3>C</h3><h2>D</h2>'), []);
  const skip = only('<h1>A</h1><h3>C</h3>', 'heading-order');
  assert.equal(skip.length, 1);
  assert.match(skip[0]!.message, /h1 to h3/);
  assert.equal(only('<h2></h2><h2><span hidden>x</span></h2>', 'empty-heading').length, 2);
  assert.equal(only('<h1>A</h1><h1>B</h1>', 'multiple-h1').length, 1);
  assert.deepEqual(rules('<h2>Starts at two</h2><h3>ok</h3>'), [], 'a fragment may start at any level');
});

test('landmarks: one main, labelled duplicate navs, one banner; a full page needs a main', () => {
  assert.equal(only('<main>a</main><main>b</main>', 'landmark-one-main').length, 1);
  assert.equal(only('<nav><a href="/">Home</a></nav><nav><a href="/x">X</a></nav>', 'landmark-unique').length, 2);
  assert.deepEqual(rules('<nav aria-label="Main"><a href="/">Home</a></nav><nav aria-label="Footer"><a href="/x">X</a></nav>'), []);
  assert.equal(only('<header>a</header><header>b</header>', 'landmark-banner').length, 1);
  assert.deepEqual(rules('<article><header>a</header></article><header>top</header>'), [], 'a header inside an article is not a banner');
  assert.equal(only('<p>x</p>', 'landmark-one-main', { fullPage: true }).length, 1);
  assert.equal(only('<form></form><form></form>', 'landmark-unique').length, 2);
});

test('a whole page needs a language, a title and a zoomable viewport', () => {
  const good = '<html lang="en-GB"><head><title>Page</title><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><main><h1>x</h1></main></body></html>';
  assert.deepEqual(rules(good, { fullPage: true }), []);
  assert.deepEqual(rules('<html><head><title></title></head><body></body></html>'), ['html-lang', 'document-title']);
  assert.equal(only('<html lang="english please"><head><title>T</title></head></html>', 'html-lang-valid').length, 1);
  assert.equal(only('<meta name="viewport" content="width=device-width, user-scalable=no">', 'viewport-zoom')[0]?.impact, 'critical');
  assert.equal(only('<meta name="viewport" content="width=device-width, maximum-scale=1">', 'viewport-zoom').length, 1);
  assert.deepEqual(rules('<meta name="viewport" content="width=device-width, maximum-scale=5">'), []);
  assert.equal(only('<meta http-equiv="refresh" content="5; url=/x">', 'meta-refresh').length, 1);
  assert.deepEqual(rules('<meta http-equiv="refresh" content="0; url=/x">'), [], 'an immediate redirect is allowed');
});

test('video needs captions, data tables need headers, lists need list items', () => {
  assert.equal(only('<video src="v.mp4" controls></video>', 'video-captions').length, 1);
  assert.deepEqual(rules('<video controls><track kind="captions" src="c.vtt"></video>'), []);
  assert.equal(only('<audio src="a.mp3" autoplay></audio>', 'media-autoplay').length, 1);
  assert.equal(only('<table><tr><td>1</td></tr></table>', 'table-headers').length, 1);
  assert.deepEqual(rules('<table><tr><th>A</th></tr><tr><td>1</td></tr></table>'), []);
  assert.deepEqual(rules('<table role="presentation"><tr><td>layout</td></tr></table>'), []);
  assert.equal(only('<ul><div>x</div></ul>', 'list-children').length, 1);
  assert.equal(only('<div><li>x</li></div>', 'li-parent').length, 1);
});

test('the report counts by impact, sorts the worst first, says where, and can skip rules', () => {
  const r = check('<main id="m"><img src="a.png"><h1>T</h1><h3>U</h3><a href="/x">more</a></main>');
  assert.deepEqual(r.counts, { critical: 1, serious: 0, moderate: 1, minor: 1 });
  assert.equal(r.ok, false);
  assert.deepEqual(r.findings.map((f) => f.rule), ['image-alt', 'heading-order', 'link-purpose']);
  assert.equal(r.findings[0]!.where, 'main#m > img');
  assert.equal(r.findings[0]!.html, '<img src="a.png">');
  assert.equal(check('<img src="a.png">', { skip: ['image-alt'] }).findings.length, 0);
  const clean = check('<main><h1>T</h1><p>Hello</p></main>');
  assert.equal(clean.ok, true);
  assert.equal(formatReport(clean), 'No accessibility problems found in 3 elements.');
  assert.equal(formatReport(r).split('\n')[0], '3 problems: 1 critical, 1 moderate, 1 minor');
  assert.match(formatReport(r), /\[critical\] image-alt \(WCAG 1\.1\.1\) main#m > img:/);
});

test('hostile markup does not break the checker, and its text stays text', () => {
  const r = check('<img src=x onerror="alert(1)"><a href="javascript:alert(1)"><script>alert(1)</script></a>' + '<div>'.repeat(200) + '<p style="color:' + 'x'.repeat(10_000) + '">t</p>');
  assert.ok(r.findings.some((f) => f.rule === 'image-alt'));
  assert.ok(r.findings.every((f) => f.html.length <= 160), 'tags in the report are capped');
  assert.equal(r.findings.some((f) => f.rule === 'color-contrast'), false);
});

// ------------------------------------------------------------ colours that are not numbers, and names that are not colours

test('a colour with a malformed number is not a colour; a name from Object.prototype is not a colour name', () => {
  for (const bad of ['rgb(1.2.3, 0, 0)', 'rgb(0, 1..2, 0)', 'rgba(0, 0, 0, .5.5)', 'hsl(1.2.3, 50%, 50%)', 'hsl(10, 5.5.5%, 50%)', 'hsl(10, 50%, 50%, 1.1.1)', 'constructor', '__proto__', 'tostring', 'hasownproperty']) assert.equal(parseColor(bad), null, bad);
  assert.deepEqual(parseColor('rgb(0, 0, 0, .5)'), { r: 0, g: 0, b: 0, a: 0.5 });
  assert.deepEqual(parseColor('hsla(0, 100%, 50%, 50%)'), { r: 255, g: 0, b: 0, a: 0.5 });
  assert.deepEqual(parseColor('hsl(360deg 100% 50%)'), { r: 255, g: 0, b: 0, a: 1 });
  assert.doesNotThrow(() => check('<p style="color:constructor;background:__proto__">x</p><constructor style="color:#aaa">y</constructor>'));
  // a colour that cannot be read is never judged, so malformed numbers cannot produce a quiet NaN pass
  assert.deepEqual(rules('<p style="color:rgb(1.2.3,0,0)">x</p>'), []);
});

test('every named colour is its CSS value', () => {
  const css: Record<string, [number, number, number]> = {
    black: [0, 0, 0], white: [255, 255, 255], red: [255, 0, 0], green: [0, 128, 0], blue: [0, 0, 255], yellow: [255, 255, 0], gray: [128, 128, 128], grey: [128, 128, 128], silver: [192, 192, 192],
    maroon: [128, 0, 0], purple: [128, 0, 128], fuchsia: [255, 0, 255], magenta: [255, 0, 255], lime: [0, 255, 0], olive: [128, 128, 0], navy: [0, 0, 128], teal: [0, 128, 128], aqua: [0, 255, 255],
    cyan: [0, 255, 255], orange: [255, 165, 0], pink: [255, 192, 203], brown: [165, 42, 42], gold: [255, 215, 0], darkgray: [169, 169, 169], darkgrey: [169, 169, 169], lightgray: [211, 211, 211], lightgrey: [211, 211, 211],
    dimgray: [105, 105, 105], dimgrey: [105, 105, 105], darkblue: [0, 0, 139], darkred: [139, 0, 0], darkgreen: [0, 100, 0],
  };
  for (const [name, [r, g, b]] of Object.entries(css)) assert.deepEqual(parseColor(name), { r, g, b, a: 1 }, name);
  assert.deepEqual(parseColor('transparent'), { r: 0, g: 0, b: 0, a: 0 });
  assert.deepEqual(parseColor('  Gold  '), { r: 255, g: 215, b: 0, a: 1 });
  assert.deepEqual(parseColor('#FFF'), { r: 255, g: 255, b: 255, a: 1 });
  assert.deepEqual(parseColor('#0f08'), { r: 0, g: 255, b: 0, a: 136 / 255 });
  assert.deepEqual(parseColor('#112233'), { r: 17, g: 34, b: 51, a: 1 });
  assert.deepEqual(parseColor('#11223300'), { r: 17, g: 34, b: 51, a: 0 });
  assert.equal(parseColor('#1234567'), null);
  assert.deepEqual(parseColor('rgb(300, 5, 128)'), { r: 255, g: 5, b: 128, a: 1 });
  assert.equal(parseColor('rgb(-1, 0, 0)'), null);
  assert.deepEqual(parseColor('rgb(50%, 100%, 0%)'), { r: 128, g: 255, b: 0, a: 1 });
  assert.deepEqual(parseColor('rgba(0, 0, 0, 2)'), { r: 0, g: 0, b: 0, a: 1 });
  assert.deepEqual(parseColor('hsl(240, 100%, 50%)'), { r: 0, g: 0, b: 255, a: 1 });
  assert.deepEqual(parseColor('hsl(60, 100%, 50%)'), { r: 255, g: 255, b: 0, a: 1 });
  assert.deepEqual(parseColor('hsl(0, 0%, 50%)'), { r: 128, g: 128, b: 128, a: 1 });
  assert.deepEqual(parseColor('hsl(180, 50%, 25%)'), { r: 32, g: 96, b: 96, a: 1 });
  assert.deepEqual(parseColor('hsl(300, 100%, 75%)'), { r: 255, g: 128, b: 255, a: 1 });
  assert.deepEqual(parseColor('hsl(30, 100%, 50%)'), { r: 255, g: 128, b: 0, a: 1 });
});

test('luminance and ratio use the WCAG constants and the 0.03928 knee', () => {
  assert.equal(luminance({ r: 255, g: 0, b: 0 }), 0.2126);
  assert.equal(luminance({ r: 0, g: 255, b: 0 }), 0.7152);
  assert.equal(luminance({ r: 0, g: 0, b: 255 }), 0.0722);
  assert.ok(Math.abs(luminance({ r: 10, g: 10, b: 10 }) - 10 / 255 / 12.92) < 1e-12, 'low values are linear');
  assert.ok(Math.abs(luminance({ r: 11, g: 11, b: 11 }) - ((11 / 255 + 0.055) / 1.055) ** 2.4) < 1e-12, 'above the knee the power curve applies');
  assert.ok(Math.abs(contrastRatio({ r: 0, g: 0, b: 0 }, { r: 119, g: 119, b: 119 }) - (luminance({ r: 119, g: 119, b: 119 }) + 0.05) / 0.05) < 1e-12);
  assert.deepEqual(composite({ r: 200, g: 100, b: 0, a: 0 }, { r: 10, g: 20, b: 30, a: 1 }), { r: 10, g: 20, b: 30, a: 1 });
  assert.deepEqual(composite({ r: 200, g: 100, b: 0, a: 1 }, { r: 10, g: 20, b: 30, a: 1 }), { r: 200, g: 100, b: 0, a: 1 });
  assert.deepEqual(composite({ r: 200, g: 100, b: 0, a: 0.25 }, { r: 0, g: 100, b: 200, a: 1 }), { r: 50, g: 100, b: 150, a: 1 });
});

// ------------------------------------------------------------ contrast: what the first version let through

test('text hidden only from assistive technology is still seen, so it still needs contrast', () => {
  assert.equal(only('<p aria-hidden="true" style="color:#cccccc">pretty</p>', 'color-contrast').length, 1);
  assert.equal(only('<div aria-hidden="true"><p style="color:#cccccc">pretty</p></div>', 'color-contrast').length, 1);
  assert.deepEqual(rules('<p style="color:#cccccc;visibility:hidden">gone</p><p inert style="color:#cccccc">inert</p>'), []);
});

test('a colour, size or weight set above an opaque background still reaches the text', () => {
  assert.equal(only('<div style="color:#cccccc"><div style="background:#ffffff"><p>pale</p></div></div>', 'color-contrast').length, 1);
  assert.equal(only('<div style="color:#cccccc"><div style="background-color:#ffffff"><p>pale</p></div></div>', 'color-contrast').length, 1);
  assert.deepEqual(rules('<div style="font-size:24px;color:#777777"><div style="background:#ffffff"><p>large</p></div></div>'), []);
  assert.deepEqual(rules('<div style="font-weight:700;font-size:19px;color:#777777"><div style="background:#ffffff"><p>bold</p></div></div>'), []);
  // a background image above the opaque colour is hidden by it
  assert.equal(only('<div style="background-image:url(a.png)"><div style="background:#ffffff"><p style="color:#999999">x</p></div></div>', 'color-contrast').length, 1);
  // layers: the nearest translucent one is composited over the next
  assert.equal(only('<div style="background:#000000"><div style="background:rgba(255,255,255,0.1)"><p style="color:#333333">x</p></div></div>', 'color-contrast').length, 1);
  assert.deepEqual(rules('<div style="background:#000000"><div style="background:rgba(255,255,255,0.1)"><p style="color:#ffffff">x</p></div></div>'), []);
});

test('disabled controls are exempt from contrast; enabled ones are not', () => {
  assert.deepEqual(rules('<button disabled style="color:#cccccc">Go</button>'), []);
  assert.deepEqual(rules('<fieldset disabled><label>Name <input aria-label="n" style="color:#cccccc" value="v"></label><span style="color:#cccccc">hint</span></fieldset>'), [], 'in a disabled fieldset');
  assert.deepEqual(rules('<div aria-disabled="true"><span style="color:#cccccc">off</span></div>'), []);
  assert.deepEqual(rules('<select disabled aria-label="s" style="color:#cccccc"><option>One</option></select>'), []);
  assert.equal(only('<button style="color:#cccccc">Go</button>', 'color-contrast').length, 1);
  assert.equal(only('<div aria-disabled="false"><span style="color:#cccccc">on</span></div>', 'color-contrast').length, 1);
  assert.equal(only('<a disabled style="color:#cccccc" href="/x">link</a>', 'color-contrast').length, 1, 'disabled means nothing on a link');
});

test('opacity fades text and its background toward the page', () => {
  assert.equal(only('<p style="color:#767676;opacity:0.5">faded</p>', 'color-contrast').length, 1);
  assert.equal(only('<div style="opacity:50%"><p style="color:#000000">half</p></div>', 'color-contrast').length, 1, 'black at half opacity on white is mid grey, 3.95:1');
  assert.equal(only('<div style="opacity:0.75"><p style="color:#000000">most</p></div>', 'color-contrast').length, 0, '#404040 on white is 10:1');
  assert.equal(only('<div style="opacity:0.4"><p style="color:#000000">faint</p></div>', 'color-contrast').length, 1);
  assert.deepEqual(rules('<p style="color:#000000;opacity:1">full</p><p style="color:#000000;opacity:2">over</p>'), []);
  assert.deepEqual(rules('<p style="color:#cccccc;opacity:nonsense">unknown</p>'), [], 'an opacity that cannot be read is not judged');
  assert.equal(only('<div style="background:#000000;opacity:0.5"><p style="color:#ffffff">x</p></div>', 'color-contrast').length, 1, 'black faded to mid grey behind white text is 3.95:1');
  assert.equal(only('<div style="background:#000000;opacity:0.9"><p style="color:#ffffff">x</p></div>', 'color-contrast').length, 0);
});

test('font sizes in em, rem, %, pt and words decide the large-text allowance; a size that cannot be worked out is not judged', () => {
  const grey = (size: string, extra = '') => only(`<p style="color:#777777;font-size:${size};${extra}">t</p>`, 'color-contrast').length;
  assert.equal(grey('2rem'), 0, '32px');
  assert.equal(grey('1.5rem'), 0, '24px');
  assert.equal(grey('1.4rem'), 1, '22.4px');
  assert.equal(grey('150%'), 0);
  assert.equal(grey('140%'), 1);
  assert.equal(grey('1.5em'), 0);
  assert.equal(grey('18pt'), 0, '24px');
  assert.equal(grey('17pt'), 1);
  assert.equal(grey('x-large'), 0, '24px');
  assert.equal(grey('large'), 1, '18px');
  assert.equal(grey('xx-large'), 0);
  assert.equal(grey('small'), 1);
  assert.equal(grey('calc(1rem + 2vw)'), 0, 'calc cannot be worked out here');
  assert.equal(grey('var(--size)'), 0);
  assert.equal(grey('inherit'), 1);
  assert.equal(grey('1.2.3px'), 0);
  assert.equal(only('<div style="font-size:20px;color:#777777"><p style="font-size:1.2em">t</p></div>', 'color-contrast').length, 0, 'em is of the parent: 24px');
  assert.equal(only('<div style="font-size:20px;color:#777777"><p style="font-size:larger">t</p></div>', 'color-contrast').length, 0, '24px');
  assert.equal(only('<div style="font-size:30px;color:#777777"><p style="font-size:smaller">t</p></div>', 'color-contrast').length, 0, '25px');
  assert.equal(only('<div style="font-size:24px;color:#777777"><p style="font-size:smaller">t</p></div>', 'color-contrast').length, 1, '20px');
  assert.equal(only('<div style="font-size:12px;color:#777777"><h1>t</h1></div>', 'color-contrast').length, 0, 'an h1 is twice its parent: 24px');
  assert.equal(only('<div style="font-size:12px;color:#777777"><small>t</small></div>', 'color-contrast').length, 1);
  assert.equal(only('<div style="font-size:8px;color:#aaaaaa"><h2>t</h2></div>', 'color-contrast').length, 1, '12px bold is not large');
});

test('bold comes from the nearest word on the element or above, and a nearer normal weight cancels it', () => {
  const t = (html: string) => only(html, 'color-contrast').length;
  assert.equal(t('<div style="font-weight:700"><p style="font-weight:400;font-size:19px;color:#777777">x</p></div>'), 1);
  assert.equal(t('<div style="font-weight:bold"><p style="font-weight:normal;font-size:19px;color:#777777">x</p></div>'), 1);
  assert.equal(t('<div style="font-weight:lighter;font-size:19px;color:#777777"><p>x</p></div>'), 1);
  assert.equal(t('<b style="color:#777777;font-size:19px">x</b>'), 0);
  assert.equal(t('<b><span style="color:#777777;font-size:19px">x</span></b>'), 0);
  assert.equal(t('<strong><span style="color:#777777;font-size:19px">x</span></strong>'), 0);
  assert.equal(t('<table><tr><th style="color:#777777;font-size:19px">x</th></tr></table>'), 0);
  assert.equal(t('<div style="font-weight:600;color:#777777;font-size:19px"><p>x</p></div>'), 1, '600 is not bold');
  assert.equal(t('<div style="font-weight:900;color:#777777;font-size:19px"><p>x</p></div>'), 0);
  assert.equal(t('<div style="font-weight:bolder;color:#777777;font-size:19px"><p>x</p></div>'), 0);
  assert.equal(t('<div style="font-weight:bold"><b style="font-weight:inherit;color:#777777;font-size:19px">x</b></div>'), 0);
  assert.equal(t('<p style="color:#777777;font-size:14pt;font-weight:bold">x</p>'), 0, '14pt bold is large');
  assert.equal(t('<p style="color:#777777;font-size:13.9pt;font-weight:bold">x</p>'), 1);
  assert.equal(t('<p style="color:#777777;font-size:18.66px;font-weight:bold">x</p>'), 1, '18.66px is just under 14pt');
  assert.equal(t('<p style="color:#777777;font-size:18.67px;font-weight:bold">x</p>'), 0);
  assert.equal(t('<p style="color:#777777;font-size:23.9px">x</p>'), 1);
  assert.equal(t('<p style="color:#777777;font-size:24px">x</p>'), 0);
});

test('the default colours in the options are judged when they are given, over a translucent page colour too', () => {
  assert.deepEqual(rules('<p>no colours declared</p>'), []);
  assert.deepEqual(rules('<p>x</p>', { defaultColor: '#000000' }), []);
  assert.equal(only('<p>x</p>', 'color-contrast', { defaultColor: '#cccccc' }).length, 1);
  assert.equal(only('<p>x</p>', 'color-contrast', { defaultBackground: '#000000' }).length, 1, 'black on black');
  assert.deepEqual(rules('<p>x</p>', { defaultColor: '#ffffff', defaultBackground: '#000000' }), []);
  assert.deepEqual(rules('<p>x</p>', { defaultColor: '#000000', defaultBackground: 'rgba(0,0,0,0.1)' }), [], 'a translucent page colour lies over white');
  assert.equal(only('<p>x</p>', 'color-contrast', { defaultColor: 'notacolour', defaultBackground: 'notacolour' }).length, 0, 'unreadable defaults fall back to black on white');
  assert.equal(only('<p style="color:inherit">x</p><p style="color:unset">y</p>', 'color-contrast', { defaultColor: '#cccccc' }).length, 2, 'inherit and unset keep looking upward');
  assert.equal(only('<div style="color:#cccccc"><p style="color:inherit">x</p></div>', 'color-contrast').length, 1);
});

test('a failing ratio never prints as the threshold it missed', () => {
  const f = only('<p style="color:#647b7d">x</p>', 'color-contrast');
  assert.equal(f.length, 1);
  assert.match(f[0]!.message, /^The contrast ratio is 4\.495:1; 4\.5:1 is needed for text\.$/);
  const aaa = only('<p style="color:#767676">x</p>', 'color-contrast', { level: 'AAA' });
  assert.equal(aaa[0]!.impact, 'moderate');
  assert.match(aaa[0]!.message, /^The contrast ratio is 4\.54:1; 7:1 is needed for text\.$/);
  assert.equal(only('<p style="color:#767676;font-size:24px">x</p>', 'color-contrast', { level: 'AAA' }).length, 0, 'large text needs 4.5:1 at AAA');
  assert.equal(only('<p style="color:#777777;font-size:24px">x</p>', 'color-contrast', { level: 'AAA' }).length, 1);
  assert.equal(only('<p style="color:#777777">x</p>', 'color-contrast')[0]!.impact, 'serious');
  assert.equal(only('<p style="color:#595959">x</p>', 'color-contrast', { level: 'AAA' }).length, 0, 'exactly 7:1 passes');
  assert.equal(only('<p style="color:#757575">x</p>', 'color-contrast').length, 0, '4.6:1');
});

test('contrast ignores script, style and title text, empty elements and text that is only space', () => {
  assert.deepEqual(rules('<style style="color:#ffffff">a{}</style><script style="color:#ffffff">1</script><title style="color:#ffffff">t</title><p style="color:#ffffff">   </p><p style="color:#ffffff"></p>'), []);
  assert.equal(only('<p style="color:#ffffff"> x </p>', 'color-contrast').length, 1);
  assert.equal(only('<p style="COLOR:#ffffff !important">x</p>', 'color-contrast').length, 1);
  assert.equal(only('<p style="color:#ffffff;;color:#ffffff;">x</p>', 'color-contrast').length, 1);
  assert.equal(only('<p style="background:#ffffff url(a.png) no-repeat;color:#ffffff">x</p>', 'color-contrast').length, 0, 'an image behind: not judged');
  assert.equal(only('<p style="background:linear-gradient(red, blue);color:#ffffff">x</p>', 'color-contrast').length, 0);
  assert.equal(only('<p style="background-image:none;background-color:#000000;color:#ffffff">x</p>', 'color-contrast').length, 0);
  assert.equal(only('<p style="background:rgb(0, 0, 0) ;color:#000000">x</p>', 'color-contrast').length, 1, 'a function colour with spaces stays one token');
  assert.equal(only('<p style="background:no-repeat #000000;color:#000000">x</p>', 'color-contrast').length, 0, 'a shorthand that does not start with a colour is not judged');
  assert.equal(only('<p style="background-color:transparent;color:#cccccc">x</p>', 'color-contrast').length, 1);
});

// ------------------------------------------------------------ names, labels, alternatives

test('an alt text that is a file name is flagged whatever the name is', () => {
  for (const alt of ['logo.png', 'hero-banner.JPG', 'photo_01.jpeg', 'IMG_0042.jpg', 'a.webp', 'diagram.svg', 'scan.tiff', 'x.avif', 'chart.gif', '.png', 'icon.heic', 'image', 'Photo', 'GRAPHIC']) assert.equal(only(`<img src="a" alt="${alt}">`, 'image-alt-filename').length, 1, alt);
  for (const alt of ['Our logo', 'A kite, over a field.', 'png', 'photographer at work', 'image of a cat', 'See report.pdf']) assert.equal(only(`<img src="a" alt="${alt}">`, 'image-alt-filename').length, 0, alt);
  assert.equal(only('<img src="a" alt="  logo.png  ">', 'image-alt-filename')[0]!.message, 'The alt text "logo.png" reads like a file name; say what the image shows.');
  assert.equal(only('<img src="a" alt="logo.png">', 'image-alt-filename')[0]!.impact, 'moderate');
  assert.equal(only('<img src="a" alt="  ">', 'image-alt-filename').length, 0);
});

test('every kind of text field needs a label, including a type the browser does not know', () => {
  for (const t of ['foo', '', ' text ', 'TEXT', 'datetime', 'number', 'tel', 'url', 'search', 'password', 'date', 'color', 'file', 'range', 'checkbox', 'radio']) assert.equal(only(`<input type="${t}">`, 'label').length, 1, `type="${t}"`);
  assert.equal(only('<input>', 'label').length, 1);
  for (const t of ['hidden', 'submit', 'reset', 'button', 'image', 'HIDDEN', 'Submit']) assert.equal(only(`<input type="${t}" value="v" alt="a">`, 'label').length, 0, t);
  assert.equal(only('<input aria-label="  ">', 'label').length, 1);
  assert.equal(only('<input title="Tip">', 'label').length, 0, 'a title names it, weakly');
  assert.equal(only('<label for="a">x</label><input id="a"><label for="a"> </label>', 'label').length, 0);
  assert.equal(only('<input id="a"><label for="a"> </label>', 'label').length, 1);
  assert.equal(only('<label>Email<input type="email"></label>', 'label').length, 0);
  assert.equal(only('<label><span><input type="email"></span></label>', 'label').length, 1, 'the label has no text of its own');
  assert.equal(only('<input type="text" placeholder="Name">', 'label')[0]!.impact, 'critical');
  assert.equal(only('<input type="text" placeholder="Name">', 'label')[0]!.wcag, '1.3.1');
  assert.match(only('<input type="text">', 'label')[0]!.message, /^This form field has no label; connect a label with for\/id, wrap it, or add aria-label\.$/);
  assert.match(only('<input type="text" placeholder="Name">', 'label')[0]!.message, /^A placeholder disappears when typing and is not a label; add a visible label\.$/);
  assert.equal(only('<progress></progress><meter></meter>', 'label').length, 0, 'not form fields that take input');
});

test('buttons made with input need a name too; an empty value is not a name, an absent one gets the browser default', () => {
  assert.equal(only('<input type="button">', 'button-name').length, 1);
  assert.equal(only('<input type="button" value="">', 'button-name').length, 1);
  assert.equal(only('<input type="submit" value="  ">', 'button-name').length, 1);
  assert.equal(only('<input type="reset" value="">', 'button-name').length, 1);
  assert.equal(only('<input type="BUTTON" value="">', 'button-name').length, 1);
  assert.deepEqual(rules('<input type="submit"><input type="reset"><input type="button" value="Go"><input type="button" title="Go"><input type="button" aria-label="Go"><input type="submit" value="" title="Send">'), []);
  assert.equal(only('<input type="button" role="button">', 'button-name').length, 1, 'once, not twice');
  assert.equal(only('<input type="button">', 'button-name')[0]!.impact, 'critical');
  const doc = parse('<input id="s" type="submit"><input id="r" type="reset"><input id="b" type="button"><input id="e" type="submit" value=""><input id="i" type="image" value="V"><input id="j" type="image" alt="A" value="V"><input id="k" type="image" alt="">');
  const name = (id: string) => accessibleName(query(doc, `#${id}`)[0]!, doc);
  assert.deepEqual(['s', 'r', 'b', 'e', 'i', 'j', 'k'].map(name), ['Submit', 'Reset', '', '', 'V', 'A', '']);
});

test('roles that need a name get one checked, including links, options, dialogs and meters', () => {
  for (const r of ['link', 'option', 'menuitemcheckbox', 'menuitemradio', 'treeitem', 'progressbar', 'meter', 'scrollbar', 'listbox', 'tree', 'grid', 'treegrid', 'dialog', 'alertdialog', 'checkbox', 'radio', 'switch', 'textbox', 'combobox', 'slider', 'spinbutton', 'searchbox', 'tab', 'menuitem'])
    assert.equal(only(`<div role="${r}"></div>`, 'aria-name').length, 1, r);
  for (const r of ['link', 'dialog', 'progressbar']) assert.equal(only(`<div role="${r}" aria-label="Name"></div>`, 'aria-name').length, 0, r);
  assert.equal(only('<div role="link">Go</div>', 'aria-name').length, 0, 'a link is named from its content');
  assert.equal(only('<div role="dialog">Text but no name</div>', 'aria-name').length, 1, 'a dialog is not named from its content');
  assert.equal(only('<div role="dialog" aria-labelledby="t"><h2 id="t">Title</h2></div>', 'aria-name').length, 0);
  assert.equal(only('<div role="dialog" title="T"></div>', 'aria-name').length, 0);
  assert.equal(only('<div role="img" aria-label="x"></div><div role="group"></div>', 'aria-name').length, 0);
  assert.equal(only('<div role="link"></div>', 'aria-name')[0]!.message, 'An element with role="link" needs an accessible name.');
  assert.equal(only('<div role="link"></div>', 'aria-name')[0]!.impact, 'serious');
  assert.equal(only('<div hidden><div role="link"></div></div>', 'aria-name').length, 0);
  assert.equal(only('<a role="checkbox"></a><input role="checkbox" aria-label="x"><button role="tab">T</button>', 'aria-name').length, 0, 'native elements are judged by their own rules');
});

test('role="img" on any element needs a name; an svg and an img keep their own rules', () => {
  assert.equal(only('<div role="img"></div>', 'role-img-alt').length, 1);
  assert.equal(only('<span role="img">:)</span>', 'role-img-alt').length, 1, 'text content does not name an image');
  assert.equal(only('<span role="img" aria-label="smile">:)</span><div role="img" aria-labelledby="c"></div><i id="c">cap</i>', 'role-img-alt').length, 0);
  assert.equal(only('<div role="img" hidden></div>', 'role-img-alt').length, 0);
  assert.equal(only('<svg role="img"></svg>', 'svg-img-alt').length, 1);
  assert.equal(only('<svg role="img"></svg>', 'role-img-alt').length, 0);
  assert.equal(only('<svg role="img"><title>Chart</title></svg>', 'svg-img-alt').length, 0);
  assert.equal(only('<svg role="img" aria-label="Chart"></svg>', 'svg-img-alt').length, 0);
  assert.equal(only('<img role="img" src="a">', 'role-img-alt').length, 0);
  assert.equal(only('<div role="img"></div>', 'role-img-alt')[0]!.wcag, '1.1.1');
  assert.equal(only('<svg role="img"></svg>', 'svg-img-alt')[0]!.impact, 'serious');
});

test('required ARIA states and properties are checked for roles with no native element', () => {
  const miss = (html: string) => only(html, 'aria-required-attr').map((f) => f.message);
  assert.deepEqual(miss('<div role="checkbox" aria-label="x"></div>'), ['role="checkbox" needs aria-checked.']);
  for (const r of ['radio', 'switch', 'menuitemcheckbox', 'menuitemradio']) assert.equal(miss(`<div role="${r}" aria-label="x"></div>`).length, 1, r);
  assert.deepEqual(miss('<div role="checkbox" aria-label="x" aria-checked="mixed"></div><div role="switch" aria-label="s" aria-checked="false"></div>'), []);
  assert.deepEqual(miss('<div role="slider" aria-label="v"></div>'), ['role="slider" needs aria-valuenow.']);
  assert.deepEqual(miss('<div role="scrollbar" aria-label="v"></div>'), ['role="scrollbar" needs aria-valuenow and aria-controls.']);
  assert.deepEqual(miss('<div role="scrollbar" aria-label="v" aria-valuenow="5"></div>'), ['role="scrollbar" needs aria-controls.']);
  assert.deepEqual(miss('<div role="heading">T</div>'), ['role="heading" needs aria-level.']);
  assert.deepEqual(miss('<div role="heading" aria-level="2">T</div><h2 role="heading">T</h2>'), []);
  assert.deepEqual(miss('<div role="combobox" aria-label="c"></div>'), ['role="combobox" needs aria-expanded.']);
  assert.deepEqual(miss('<div role="combobox" aria-label="c" aria-expanded="false"></div>'), []);
  assert.deepEqual(miss('<input type="checkbox" role="checkbox" aria-label="x"><select role="combobox" aria-label="c"></select><input type="range" role="slider" aria-label="r"><textarea role="textbox" aria-label="t"></textarea>'), [], 'a native control carries its own state');
  assert.deepEqual(miss('<div role="checkbox" aria-label="x" hidden></div>'), []);
  assert.equal(only('<div role="checkbox" aria-label="x"></div>', 'aria-required-attr')[0]!.impact, 'critical');
  assert.equal(only('<div role="checkbox" aria-label="x"></div>', 'aria-required-attr')[0]!.wcag, '4.1.2');
  assert.deepEqual(miss('<div role="constructor"></div><div role="__proto__"></div>'), []);
  assert.deepEqual(miss('<div role="button">B</div><div role="tab">T</div>'), []);
});

test('ARIA attribute values are checked against what each attribute allows', () => {
  const bad = (html: string) => only(html, 'aria-attr-value').map((f) => f.message);
  assert.deepEqual(bad('<div aria-hidden="yes">x</div>'), ['aria-hidden="yes" is not valid: use true, false.']);
  assert.deepEqual(bad('<div aria-checked="1" role="checkbox" aria-label="x"></div>'), ['aria-checked="1" is not valid: use true, false, mixed.']);
  assert.deepEqual(bad('<p aria-live="loud">x</p>'), ['aria-live="loud" is not valid: use off, polite, assertive.']);
  assert.deepEqual(bad('<h2 aria-level="0">x</h2>'), ['aria-level="0" is not valid: use a whole number of 1 or more.']);
  assert.deepEqual(bad('<div aria-level="1.5"></div>'), ['aria-level="1.5" is not valid: use a whole number of 1 or more.']);
  assert.deepEqual(bad('<div aria-posinset="-1"></div>'), ['aria-posinset="-1" is not valid: use a whole number of 1 or more.']);
  assert.deepEqual(bad('<div aria-valuenow="abc"></div><div aria-valuemin="1e"></div>'), ['aria-valuenow="abc" is not valid: use a number.', 'aria-valuemin="1e" is not valid: use a number.']);
  assert.deepEqual(bad('<div aria-valuenow="-1.5"></div><div aria-valuemax="+10"></div><div aria-valuemin=".5"></div><div aria-valuenow="2e3"></div><div aria-valuenow="5."></div>'), []);
  assert.deepEqual(bad('<div aria-hidden="TRUE" aria-busy=" false "></div><div aria-expanded="undefined" aria-orientation="vertical" aria-current="page" aria-haspopup="menu" aria-sort="ascending" aria-autocomplete="list" aria-invalid="spelling" aria-pressed="mixed" aria-selected="true"></div>'), []);
  assert.deepEqual(bad('<div aria-hidden="" aria-live=""></div>'), [], 'an empty value is the same as none');
  assert.deepEqual(bad('<div aria-label="anything goes" aria-describedby="x" data-aria-hidden="no" hidden-aria="x"></div>'), []);
  assert.deepEqual(bad('<div aria-constructor="x" aria-live="polite"></div>'), []);
  for (const [a, v] of [['atomic', 'maybe'], ['busy', '1'], ['disabled', 'yes'], ['modal', 'on'], ['multiline', 'x'], ['multiselectable', 'x'], ['readonly', 'x'], ['required', 'x'], ['expanded', 'x'], ['selected', 'x'], ['grabbed', 'x'], ['pressed', 'x'], ['invalid', 'x'], ['current', 'x'], ['orientation', 'x'], ['autocomplete', 'x'], ['haspopup', 'x'], ['sort', 'x']] as const)
    assert.equal(bad(`<div aria-${a}="${v}"></div>`).length, 1, a);
  assert.equal(only('<div aria-hidden="yes">x</div>', 'aria-attr-value')[0]!.impact, 'serious');
  assert.equal(only('<div aria-hidden="yes">x</div>', 'aria-attr-value')[0]!.wcag, '4.1.2');
});

// ------------------------------------------------------------ keyboard reach

test('aria-hidden on something a keyboard can still reach is found for every kind of focusable thing', () => {
  const t = (inner: string) => only(`<div aria-hidden="true">${inner}</div>`, 'aria-hidden-focus').length;
  for (const inner of ['<a href="/x">x</a>', '<area href="/x">', '<button>b</button>', '<input>', '<select></select>', '<textarea></textarea>', '<summary>s</summary>', '<iframe title="t"></iframe>', '<div contenteditable>e</div>', '<div contenteditable="true">e</div>', '<video controls></video>', '<audio controls></audio>', '<span tabindex="0">t</span>', '<span tabindex="3">t</span>', '<span tabindex=" 0">t</span>']) assert.equal(t(inner), 1, inner);
  for (const inner of ['<a>no href</a>', '<a href="/x" tabindex="-1">x</a>', '<button disabled>b</button>', '<input type="hidden">', '<input disabled>', '<div contenteditable="false">e</div>', '<video></video>', '<span tabindex="-1">t</span>', '<span tabindex="abc">t</span>', '<fieldset disabled><input></fieldset>', '<div hidden><a href="/x">x</a></div>', '<p>text</p>']) assert.equal(t(inner), 0, inner);
  assert.equal(only('<div aria-hidden="TRUE"><a href="/x">x</a></div>', 'aria-hidden-focus').length, 1);
  assert.equal(only('<div aria-hidden=" true "><a href="/x">x</a></div>', 'aria-hidden-focus').length, 1);
  assert.equal(only('<div aria-hidden="false"><a href="/x">x</a></div>', 'aria-hidden-focus').length, 0);
  assert.equal(only('<a href="/x" aria-hidden="true">x</a>', 'aria-hidden-focus').length, 1, 'the element itself');
  assert.equal(only('<a href="/x" aria-hidden="true" tabindex="-1">x</a>', 'aria-hidden-focus').length, 0);
  assert.equal(only('<div aria-hidden="true" tabindex="-1">x</div>', 'aria-hidden-focus').length, 0, 'tabindex -1 takes it out of the tab order');
  assert.equal(only('<div aria-hidden="true" style="display:none"><a href="/x">x</a></div>', 'aria-hidden-focus').length, 0);
  assert.equal(only('<div aria-hidden="true"><div aria-hidden="true"><a href="/x">x</a></div></div>', 'aria-hidden-focus').length, 2);
  assert.equal(only('<div aria-hidden="true"><a href="/x">x</a></div>', 'aria-hidden-focus')[0]!.impact, 'serious');
  assert.match(only('<div aria-hidden="true"><a href="/x">x</a></div>', 'aria-hidden-focus')[0]!.message, /^aria-hidden hides this from screen readers but a keyboard can still reach something inside; remove it or add tabindex="-1"\.$/);
});

test('the tab order leaves out what the browser leaves out: hidden inputs, disabled fieldsets, inert and hidden content', () => {
  const ids = (html: string) => focusOrder(parse(html)).map((e) => e.attrs.find((a) => a.name === 'id')?.value);
  assert.deepEqual(ids('<input type="hidden" tabindex="0" id="h"><input id="v">'), ['v']);
  assert.deepEqual(ids('<input type="HIDDEN" id="h"><input type="text" id="v">'), ['v']);
  assert.deepEqual(ids('<fieldset disabled><input id="a"><button id="b">b</button><select id="s"></select><textarea id="t"></textarea><a href="/x" id="l">l</a></fieldset>'), ['l']);
  assert.deepEqual(ids('<fieldset disabled><legend><input id="in"></legend><input id="out"></fieldset>'), ['in']);
  assert.deepEqual(ids('<fieldset disabled><legend>x</legend><legend><input id="second"></legend></fieldset>'), []);
  assert.deepEqual(ids('<fieldset disabled><div><fieldset><input id="deep"></fieldset></div></fieldset>'), []);
  assert.deepEqual(ids('<fieldset><input id="ok"></fieldset>'), ['ok']);
  assert.deepEqual(ids('<div inert><a href="/x" id="a">a</a></div><a href="/y" id="b">b</a>'), ['b']);
  assert.deepEqual(ids('<div style="visibility:hidden"><a href="/x" id="a">a</a></div><div style="display:none"><a href="/x" id="c">c</a></div>'), []);
  assert.deepEqual(ids('<div tabindex="2x" id="a">a</div><div tabindex="abc" id="b">b</div><div tabindex=" 1" id="c">c</div><div tabindex="" id="d">d</div><div tabindex="-1x" id="e">e</div>'), ['c', 'a']);
  assert.deepEqual(ids('<summary id="s">s</summary><iframe id="f" title="t"></iframe><div contenteditable id="c1">1</div><div contenteditable="false" id="c2">2</div><div contenteditable="TRUE" id="c3">3</div><audio controls id="au"></audio><audio id="no"></audio><area href="/x" id="ar"><area id="na">'), ['s', 'f', 'c1', 'c3', 'au', 'ar']);
  assert.deepEqual(ids('<a id="a" href="/x" tabindex="0">a</a><a id="b" href="/y" tabindex="-1">b</a><button id="c" tabindex="5" disabled>c</button><span id="d" tabindex="2">d</span><span id="e" tabindex="2">e</span><span id="f" tabindex="1">f</span>'), ['f', 'd', 'e', 'a']);
  assert.deepEqual(ids('<input id="a" tabindex="+3"><input id="b" tabindex="0"><input id="c" tabindex="3">'), ['a', 'c', 'b']);
  assert.equal(only('<div tabindex="2x">a</div>', 'tabindex-positive').length, 1);
  assert.equal(only('<div tabindex="+2">a</div>', 'tabindex-positive').length, 1);
  assert.equal(only('<div tabindex="0">a</div><div tabindex="-3">b</div><div tabindex="abc">c</div>', 'tabindex-positive').length, 0);
});

// ------------------------------------------------------------ page, media, tables, landmarks

test('the page title is the document title, not the title of an svg', () => {
  assert.equal(only('<body><svg><title>Chart</title></svg></body>', 'document-title', { fullPage: true }).length, 1);
  assert.equal(only('<html lang="en"><body><svg><title>Chart</title></svg></body></html>', 'document-title').length, 1);
  assert.equal(only('<html lang="en"><head><title>Page</title></head><body><svg><title></title></svg></body></html>', 'document-title').length, 0);
  assert.equal(only('<html lang="en"><head><title>  </title></head><body><svg><title>Chart</title></svg></body></html>', 'document-title').length, 1);
  assert.equal(only('<html lang="en"><head></head></html>', 'document-title')[0]!.where, 'head');
  assert.equal(only('<html lang="en"><head></head></html>', 'document-title')[0]!.impact, 'serious');
  assert.equal(only('<html lang="en"><head></head></html>', 'document-title')[0]!.wcag, '2.4.2');
  assert.equal(only('<html lang="en"><head></head></html>', 'document-title', { skip: ['document-title'] }).length, 0);
  assert.deepEqual(only('<html><head><title>t</title></head></html>', 'html-lang').map((f) => [f.where, f.impact, f.wcag, f.html]), [['html', 'serious', '3.1.1', '<html>']]);
  assert.equal(only('<html lang="  "><head><title>t</title></head></html>', 'html-lang').length, 1);
  assert.equal(only('<html xml:lang="en"><head><title>t</title></head></html>', 'html-lang').length, 0);
  assert.equal(only('<html lang="en_US"><head><title>t</title></head></html>', 'html-lang-valid').length, 1);
  for (const ok of ['en', 'en-GB', 'zh-Hans-CN', 'fil', 'es-419', 'de-CH-1996']) assert.equal(only(`<html lang="${ok}"><head><title>t</title></head></html>`, 'html-lang-valid').length, 0, ok);
  for (const bad of ['e', 'english', 'en-', '1n', 'en--GB']) assert.equal(only(`<html lang="${bad}"><head><title>t</title></head></html>`, 'html-lang-valid').length, 1, bad);
  assert.equal(only('<p>x</p>', 'html-lang', { fullPage: true })[0]!.html, '');
  assert.equal(only('<p>x</p>', 'html-lang').length, 0, 'a fragment has no html element to judge');
  assert.equal(only('<p>x</p>', 'html-lang', { fullPage: true, skip: ['html-lang'] }).length, 0);
});

test('a timed refresh is read as the browser reads the number: leading zeros, a plus sign, a decimal part', () => {
  const t = (c: string) => only(`<meta http-equiv="refresh" content="${c}">`, 'meta-refresh').length;
  assert.equal(t('5; url=/x'), 1);
  assert.equal(t('05; url=/x'), 1);
  assert.equal(t('10'), 1);
  assert.equal(t(' 30 '), 1);
  assert.equal(t('+3; url=/x'), 1);
  assert.equal(t('7.5'), 1);
  assert.equal(t('0; url=/x'), 0);
  assert.equal(t('00'), 0);
  assert.equal(t('0.5'), 0);
  assert.equal(t(''), 0);
  assert.equal(t('url=/x'), 0);
  assert.equal(only('<meta http-equiv="REFRESH" content="9">', 'meta-refresh').length, 1);
  assert.equal(only('<meta http-equiv="refresh" content="9">', 'meta-refresh')[0]!.impact, 'critical');
  assert.equal(only('<meta http-equiv="refresh" content="9">', 'meta-refresh')[0]!.wcag, '2.2.1');
});

test('the viewport must allow zoom to 200 percent', () => {
  const t = (c: string) => only(`<meta name="viewport" content="${c}">`, 'viewport-zoom').length;
  assert.equal(t('width=device-width, user-scalable=no'), 1);
  assert.equal(t('width=device-width, user-scalable=0'), 1);
  assert.equal(t('width=device-width, user-scalable = no'), 1);
  assert.equal(t('width=device-width, USER-SCALABLE=NO'), 1);
  assert.equal(t('width=device-width, user-scalable=yes'), 0);
  assert.equal(t('width=device-width, maximum-scale=1'), 1);
  assert.equal(t('width=device-width, maximum-scale=1.99'), 1);
  assert.equal(t('maximum-scale=1;width=1'), 1);
  assert.equal(t('width=1 maximum-scale=1'), 1);
  assert.equal(t('width=device-width, maximum-scale = 1.5'), 1);
  assert.equal(t('width=device-width, maximum-scale=2'), 0);
  assert.equal(t('width=device-width, maximum-scale=10'), 0);
  assert.equal(t('width=device-width, minimum-scale=1'), 0);
  assert.equal(t('width=device-width, xmaximum-scale=1'), 0);
  assert.equal(only('<meta name="Viewport" content="user-scalable=no">', 'viewport-zoom').length, 1);
  assert.equal(only('<meta name="description" content="user-scalable=no">', 'viewport-zoom').length, 0);
  assert.equal(only('<meta name="viewport" content="user-scalable=no">', 'viewport-zoom')[0]!.wcag, '1.4.4');
});

test('a muted video still needs captions when it has controls, because the reader can turn the sound on', () => {
  assert.equal(only('<video muted autoplay loop></video>', 'video-captions').length, 0);
  assert.equal(only('<video muted controls></video>', 'video-captions').length, 1);
  assert.equal(only('<video controls><track kind="subtitles" src="s.vtt"></video>', 'video-captions').length, 0);
  assert.equal(only('<video controls><track kind="SUBTITLES" src="s.vtt"></video>', 'video-captions').length, 0);
  assert.equal(only('<video controls><track kind="descriptions" src="d.vtt"></video>', 'video-captions').length, 1);
  assert.equal(only('<video controls><track src="d.vtt"></video>', 'video-captions').length, 1);
  assert.equal(only('<video controls></video>', 'video-captions')[0]!.impact, 'critical');
  assert.equal(only('<video controls></video>', 'video-captions')[0]!.wcag, '1.2.2');
  assert.equal(only('<audio controls></audio>', 'video-captions').length, 0);
  assert.equal(only('<video autoplay></video>', 'media-autoplay').length, 1);
  assert.equal(only('<video autoplay muted></video>', 'media-autoplay').length, 0);
  assert.equal(only('<video autoplay controls></video>', 'media-autoplay').length, 0);
  assert.equal(only('<video></video>', 'media-autoplay').length, 0);
  assert.equal(only('<audio autoplay></audio>', 'media-autoplay')[0]!.impact, 'serious');
  assert.equal(only('<audio autoplay></audio>', 'media-autoplay')[0]!.wcag, '1.4.2');
});

test('an empty header cell is found even when it holds only space or an unnamed image', () => {
  const t = (cell: string) => only(`<table><tr><th>A</th>${cell}</tr><tr><td>1</td><td>2</td></tr></table>`, 'empty-th').length;
  assert.equal(t('<th></th>'), 1);
  assert.equal(t('<th> </th>'), 1);
  assert.equal(t('<th>\n  </th>'), 1);
  assert.equal(t('<th><img src="a" alt=""></th>'), 1);
  assert.equal(t('<th><span hidden>x</span></th>'), 1);
  assert.equal(t('<th>B</th>'), 0);
  assert.equal(t('<th><img src="a" alt="B"></th>'), 0);
  assert.equal(t('<th aria-label="B"></th>'), 0);
  assert.equal(t('<th><input aria-label="Select all" type="checkbox"></th>'), 0);
  assert.equal(t('<th><button aria-label="Sort"></button></th>'), 0);
  assert.equal(t('<th><svg role="img"><title>x</title></svg></th>'), 0);
  assert.equal(only('<table><tr><th></th></tr><tr><td>1</td></tr></table>', 'empty-th')[0]!.impact, 'moderate');
  assert.equal(only('<table><tr><td>1</td></tr></table>', 'table-headers')[0]!.impact, 'serious');
  assert.equal(only('<table role="none"><tr><td>1</td></tr></table>', 'table-headers').length, 0);
  assert.equal(only('<table><tr><th>h</th></tr></table>', 'table-headers').length, 0, 'no data cells to describe');
  assert.equal(only('<table><caption>Sales</caption><tr><td>1</td></tr></table>', 'table-headers').length, 1);
  const doc = parse('<table id="t"><caption>Sales by <b>region</b></caption><tr><th>h</th></tr></table>');
  assert.equal(accessibleName(query(doc, '#t')[0]!, doc), 'Sales by region');
});

test('landmarks: labels must differ as well as exist, and the report says what is wrong', () => {
  const t = (html: string) => only(html, 'landmark-unique');
  assert.equal(t('<nav aria-label="Menu"><a href="/">a</a></nav><nav aria-label="menu"><a href="/b">b</a></nav>').length, 2);
  assert.match(t('<nav aria-label="Menu"><a href="/">a</a></nav><nav aria-label="menu"><a href="/b">b</a></nav>')[0]!.message, /^Two navigation landmarks are both called "menu"; give each its own aria-label\.$/);
  assert.equal(t('<nav aria-label="Menu"><a href="/">a</a></nav><nav aria-label="Footer"><a href="/b">b</a></nav>').length, 0);
  assert.equal(t('<nav aria-labelledby="h"><a href="/">a</a></nav><span id="h">Menu</span><div role="navigation" aria-label="Menu"></div>').length, 2);
  assert.equal(t('<nav aria-label="Menu"><a href="/">a</a></nav><nav><a href="/b">b</a></nav>').length, 1, 'only the unlabelled one');
  assert.equal(t('<nav aria-label="  "></nav><nav aria-label="Menu"></nav>').length, 1);
  assert.equal(t('<nav title="Menu"></nav><nav title="Other"></nav>').length, 2, 'a title is not a label for a landmark');
  assert.equal(t('<nav><a href="/">only one</a></nav>').length, 0);
  assert.match(t('<nav></nav><nav></nav>')[0]!.message, /^There is more than one navigation landmark; give each its own aria-label\.$/);
  assert.equal(t('<form aria-label="Search"></form><form aria-label="Login"></form>').length, 0);
  assert.equal(t('<form aria-label="Search"></form><form aria-label="search"></form>').length, 2);
  assert.match(t('<form aria-label="Search"></form><form aria-label="search"></form>')[0]!.message, /^Two forms are both called "search"; give each an aria-label\.$/);
  assert.match(t('<form></form><form></form>')[0]!.message, /^There is more than one form; give each an aria-label\.$/);
  assert.equal(t('<form aria-label="a"></form><form role="search"></form>').length, 0, 'a form with a role is not a form landmark');
  assert.equal(t('<form></form>').length, 0);
  assert.equal(t('<nav></nav><nav></nav>')[0]!.impact, 'moderate');
  assert.equal(t('<nav></nav><nav></nav>')[0]!.wcag, '1.3.1');
  assert.equal(only('<main>a</main><div role="main">b</div>', 'landmark-one-main')[0]!.html, '<div role="main">');
  assert.equal(only('<p>x</p>', 'landmark-one-main', { fullPage: true })[0]!.where, '(page)');
  assert.equal(only('<p>x</p>', 'landmark-one-main', { fullPage: true })[0]!.message, 'The page has no main landmark.');
  assert.equal(only('<main>x</main>', 'landmark-one-main', { fullPage: true }).length, 0);
  assert.equal(only('<p>x</p>', 'landmark-one-main', { fullPage: true, skip: ['landmark-one-main'] }).length, 0);
  assert.equal(only('<div role="banner">a</div><header>b</header>', 'landmark-banner').length, 1);
  assert.equal(only('<header>a</header><nav><header>b</header></nav>', 'landmark-banner').length, 0);
  for (const t of ['article', 'aside', 'main', 'nav', 'section']) assert.equal(only(`<header>top</header><${t}><header>in</header></${t}>`, 'landmark-banner').length, 0, t);
  assert.equal(only('<header>a</header><div><header>b</header></div>', 'landmark-banner').length, 1);
});

test('headings by role, hidden headings, and the level a heading role gets', () => {
  assert.equal(only('<h1>A</h1><div role="heading" aria-level="3">B</div>', 'heading-order').length, 1);
  assert.equal(only('<h1>A</h1><div role="heading" aria-level="2">B</div>', 'heading-order').length, 0);
  assert.equal(only('<h1>A</h1><div role="heading">B</div>', 'heading-order').length, 0, 'no level means 2');
  assert.equal(only('<h1>A</h1><h3 hidden>C</h3><h2>D</h2>', 'heading-order').length, 0);
  assert.equal(only('<h1>A</h1><h2>B</h2><h1>C</h1><h2>D</h2>', 'heading-order').length, 0);
  assert.equal(only('<h1>A</h1><h4>B</h4>', 'heading-order')[0]!.message, 'The heading level jumps from h1 to h4; do not skip levels.');
  assert.equal(only('<h1>A</h1><h3>C</h3>', 'heading-order')[0]!.impact, 'moderate');
  assert.equal(only('<h2>A</h2><h3>B</h3><h5>C</h5><h6>D</h6>', 'heading-order').length, 1);
  assert.equal(only('<div role="heading" aria-level="x">T</div>', 'empty-heading').length, 0, 'an unreadable level is not judged');
  assert.equal(only('<h3 hidden></h3>', 'empty-heading').length, 0);
  assert.equal(only('<h3 aria-hidden="true">x</h3>', 'empty-heading').length, 0, 'aria-hidden is not hidden from sight, and has text');
  assert.equal(only('<h3><img src="a" alt="Logo"></h3>', 'empty-heading').length, 0);
  assert.equal(only('<h3 aria-label="Named"></h3>', 'empty-heading').length, 0);
  assert.equal(only('<h3></h3>', 'empty-heading')[0]!.impact, 'serious');
  assert.equal(only('<h3></h3>', 'empty-heading')[0]!.wcag, '2.4.6');
  assert.equal(only('<h1>A</h1><h1>B</h1><h1>C</h1>', 'multiple-h1').length, 2);
  assert.equal(only('<h1>A</h1><h1>B</h1>', 'multiple-h1')[0]!.impact, 'minor');
});

// ------------------------------------------------------------ every rule, word for word

const GOLDEN: [string, { rule: string; impact: string; wcag: string; message: string; where: string; html: string }][] = [
  ["<img src=\"a.png\">", {"rule":"image-alt","impact":"critical","wcag":"1.1.1","message":"Give the image an alt attribute describing it, or alt=\"\" if it is decorative.","where":"img","html":"<img src=\"a.png\">"}],
  ["<img src=\"a.png\" alt=\"logo.png\">", {"rule":"image-alt-filename","impact":"moderate","wcag":"1.1.1","message":"The alt text \"logo.png\" reads like a file name; say what the image shows.","where":"img","html":"<img src=\"a.png\" alt=\"logo.png\">"}],
  ["<img src=\"a.png\" alt=\"\" aria-label=\"x\">", {"rule":"image-alt-conflict","impact":"minor","wcag":"1.1.1","message":"An empty alt marks the image as decorative, but it also has a label.","where":"img","html":"<img src=\"a.png\" alt=\"\" aria-label=\"x\">"}],
  ["<input type=\"image\" src=\"go.png\">", {"rule":"input-image-alt","impact":"critical","wcag":"1.1.1","message":"Give the image button an alt attribute naming what it does.","where":"input","html":"<input type=\"image\" src=\"go.png\">"}],
  ["<svg role=\"img\"></svg>", {"rule":"svg-img-alt","impact":"serious","wcag":"1.1.1","message":"An svg with role=\"img\" needs a title or aria-label.","where":"svg","html":"<svg role=\"img\">"}],
  ["<div role=\"img\"></div>", {"rule":"role-img-alt","impact":"serious","wcag":"1.1.1","message":"An element with role=\"img\" needs an aria-label or aria-labelledby.","where":"div","html":"<div role=\"img\">"}],
  ["<map><area href=\"/x\"></map>", {"rule":"area-alt","impact":"critical","wcag":"1.1.1","message":"Give the image map area an alt attribute.","where":"map > area","html":"<area href=\"/x\">"}],
  ["<a href=\"/x\"></a>", {"rule":"link-name","impact":"serious","wcag":"2.4.4","message":"This link has no text, image alt or label; say where it goes.","where":"a","html":"<a href=\"/x\">"}],
  ["<a href=\"/x\">more</a>", {"rule":"link-purpose","impact":"minor","wcag":"2.4.4","message":"The link text \"more\" does not say where it goes.","where":"a","html":"<a href=\"/x\">"}],
  ["<button></button>", {"rule":"button-name","impact":"critical","wcag":"4.1.2","message":"This button has no text or label; say what it does.","where":"button","html":"<button>"}],
  ["<iframe src=\"https://x.test\"></iframe>", {"rule":"frame-title","impact":"serious","wcag":"4.1.2","message":"Give the iframe a title.","where":"iframe","html":"<iframe src=\"https://x.test\">"}],
  ["<input type=\"text\">", {"rule":"label","impact":"critical","wcag":"1.3.1","message":"This form field has no label; connect a label with for/id, wrap it, or add aria-label.","where":"input","html":"<input type=\"text\">"}],
  ["<input type=\"text\" placeholder=\"Name\">", {"rule":"label","impact":"critical","wcag":"1.3.1","message":"A placeholder disappears when typing and is not a label; add a visible label.","where":"input","html":"<input type=\"text\" placeholder=\"Name\">"}],
  ["<div role=\"tab\"></div>", {"rule":"aria-name","impact":"serious","wcag":"4.1.2","message":"An element with role=\"tab\" needs an accessible name.","where":"div","html":"<div role=\"tab\">"}],
  ["<div id=\"a\"></div><p id=\"a\"></p>", {"rule":"duplicate-id","impact":"moderate","wcag":"4.1.1","message":"The id \"a\" is used more than once; ids must be unique.","where":"p#a","html":"<p id=\"a\">"}],
  ["<input aria-label=\"x\" aria-labelledby=\"nope\">", {"rule":"aria-reference","impact":"serious","wcag":"1.3.1","message":"aria-labelledby points at \"nope\", which does not exist.","where":"input","html":"<input aria-label=\"x\" aria-labelledby=\"nope\">"}],
  ["<input aria-label=\"x\" aria-describedby=\"n1 n2\">", {"rule":"aria-reference","impact":"serious","wcag":"1.3.1","message":"aria-describedby points at \"n1\", \"n2\", which do not exist.","where":"input","html":"<input aria-label=\"x\" aria-describedby=\"n1 n2\">"}],
  ["<label for=\"ghost\">x</label>", {"rule":"label-for","impact":"serious","wcag":"1.3.1","message":"The label's for=\"ghost\" matches no element.","where":"label","html":"<label for=\"ghost\">"}],
  ["<div aria-lable=\"x\">x</div>", {"rule":"aria-attr","impact":"serious","wcag":"4.1.2","message":"aria-lable is not an ARIA attribute.","where":"div","html":"<div aria-lable=\"x\">"}],
  ["<div role=\"buton\">x</div>", {"rule":"aria-role","impact":"serious","wcag":"4.1.2","message":"role=\"buton\" is not a valid role.","where":"div","html":"<div role=\"buton\">"}],
  ["<div aria-hidden=\"true\"><a href=\"/x\">x</a></div>", {"rule":"aria-hidden-focus","impact":"serious","wcag":"4.1.2","message":"aria-hidden hides this from screen readers but a keyboard can still reach something inside; remove it or add tabindex=\"-1\".","where":"div","html":"<div aria-hidden=\"true\">"}],
  ["<button role=\"presentation\">x</button>", {"rule":"presentation-focusable","impact":"serious","wcag":"4.1.2","message":"A focusable element cannot be presentational; remove the role.","where":"button","html":"<button role=\"presentation\">"}],
  ["<div tabindex=\"2\">x</div>", {"rule":"tabindex-positive","impact":"serious","wcag":"2.4.3","message":"A tabindex above 0 changes the tab order away from the reading order; use 0 or -1.","where":"div","html":"<div tabindex=\"2\">"}],
  ["<a href=\"/x\">go <button>b</button></a>", {"rule":"nested-interactive","impact":"serious","wcag":"4.1.2","message":"Interactive controls must not be nested inside a link.","where":"a","html":"<a href=\"/x\">"}],
  ["<button>go <a href=\"/x\">b</a></button>", {"rule":"nested-interactive","impact":"serious","wcag":"4.1.2","message":"Interactive controls must not be nested inside a button.","where":"button","html":"<button>"}],
  ["<input aria-label=\"a\" autofocus><input aria-label=\"b\" autofocus>", {"rule":"autofocus-many","impact":"minor","wcag":"3.2.1","message":"Only one element should take focus on load.","where":"input:nth-of-type(2)","html":"<input aria-label=\"b\" autofocus=\"\">"}],
  ["<h2></h2>", {"rule":"empty-heading","impact":"serious","wcag":"2.4.6","message":"This heading is empty; give it text or remove it.","where":"h2","html":"<h2>"}],
  ["<h1>A</h1><h3>C</h3>", {"rule":"heading-order","impact":"moderate","wcag":"1.3.1","message":"The heading level jumps from h1 to h3; do not skip levels.","where":"h3","html":"<h3>"}],
  ["<h1>A</h1><h1>B</h1>", {"rule":"multiple-h1","impact":"minor","wcag":"1.3.1","message":"There is more than one h1; a page has one main heading.","where":"h1:nth-of-type(2)","html":"<h1>"}],
  ["<nav></nav><nav></nav>", {"rule":"landmark-unique","impact":"moderate","wcag":"1.3.1","message":"There is more than one navigation landmark; give each its own aria-label.","where":"nav:nth-of-type(1)","html":"<nav>"}],
  ["<main>a</main><main>b</main>", {"rule":"landmark-one-main","impact":"moderate","wcag":"1.3.1","message":"A page has one main landmark.","where":"main:nth-of-type(2)","html":"<main>"}],
  ["<header>a</header><header>b</header>", {"rule":"landmark-banner","impact":"moderate","wcag":"1.3.1","message":"There is more than one top-level banner (header).","where":"header:nth-of-type(2)","html":"<header>"}],
  ["<html><head><title>t</title></head></html>", {"rule":"html-lang","impact":"serious","wcag":"3.1.1","message":"The html element needs a lang attribute.","where":"html","html":"<html>"}],
  ["<html lang=\"english please\"><head><title>T</title></head></html>", {"rule":"html-lang-valid","impact":"serious","wcag":"3.1.1","message":"lang=\"english please\" is not a language tag.","where":"html","html":"<html lang=\"english please\">"}],
  ["<html lang=\"en\"><head></head></html>", {"rule":"document-title","impact":"serious","wcag":"2.4.2","message":"The page needs a non-empty title.","where":"head","html":""}],
  ["<meta name=\"viewport\" content=\"user-scalable=no\">", {"rule":"viewport-zoom","impact":"critical","wcag":"1.4.4","message":"The viewport stops people zooming; remove user-scalable=no and keep maximum-scale at 2 or more.","where":"meta","html":"<meta name=\"viewport\" content=\"user-scalable=no\">"}],
  ["<meta http-equiv=\"refresh\" content=\"5; url=/x\">", {"rule":"meta-refresh","impact":"critical","wcag":"2.2.1","message":"A timed refresh or redirect takes control from the reader.","where":"meta","html":"<meta http-equiv=\"refresh\" content=\"5; url=/x\">"}],
  ["<video src=\"v.mp4\" controls></video>", {"rule":"video-captions","impact":"critical","wcag":"1.2.2","message":"Add a captions track to this video.","where":"video","html":"<video src=\"v.mp4\" controls=\"\">"}],
  ["<audio src=\"a.mp3\" autoplay></audio>", {"rule":"media-autoplay","impact":"serious","wcag":"1.4.2","message":"Media that plays by itself for more than three seconds needs a way to pause it.","where":"audio","html":"<audio src=\"a.mp3\" autoplay=\"\">"}],
  ["<table><tr><td>1</td></tr></table>", {"rule":"table-headers","impact":"serious","wcag":"1.3.1","message":"A data table needs header cells (th); use role=\"presentation\" if it is only layout.","where":"table","html":"<table>"}],
  ["<table><tr><th></th></tr><tr><td>1</td></tr></table>", {"rule":"empty-th","impact":"moderate","wcag":"1.3.1","message":"This header cell is empty.","where":"table > tr:nth-of-type(1) > th","html":"<th>"}],
  ["<ul><div>x</div></ul>", {"rule":"list-children","impact":"minor","wcag":"1.3.1","message":"A list may contain only li elements directly.","where":"ul","html":"<ul>"}],
  ["<div><li>x</li></div>", {"rule":"li-parent","impact":"minor","wcag":"1.3.1","message":"A list item belongs inside a ul or ol.","where":"div > li","html":"<li>"}],
  ["<p style=\"color:#777777\">Quiet</p>", {"rule":"color-contrast","impact":"serious","wcag":"1.4.3","message":"The contrast ratio is 4.48:1; 4.5:1 is needed for text.","where":"p","html":"<p style=\"color:#777777\">"}],
  ["<div role=\"checkbox\" aria-label=\"x\"></div>", {"rule":"aria-required-attr","impact":"critical","wcag":"4.1.2","message":"role=\"checkbox\" needs aria-checked.","where":"div","html":"<div role=\"checkbox\" aria-label=\"x\">"}],
  ["<div aria-hidden=\"yes\">x</div>", {"rule":"aria-attr-value","impact":"serious","wcag":"4.1.2","message":"aria-hidden=\"yes\" is not valid: use true, false.","where":"div","html":"<div aria-hidden=\"yes\">"}],
];

test('each rule reports its impact, criterion, message, place and tag exactly', () => {
  for (const [html, want] of GOLDEN) {
    const got = check(html).findings.find((f) => f.rule === want.rule && f.message === want.message);
    assert.deepEqual(got, want, `${want.rule}: ${html}`);
  }
  assert.equal(new Set(GOLDEN.map(([, w]) => w.rule)).size, 43, 'one case for each rule, two for the rules with two messages');
});

test('every ARIA role and every aria attribute from the standards is accepted, and near misses are not', () => {
  const ROLES = ["alert", "alertdialog", "application", "article", "banner", "blockquote", "button", "caption", "cell", "checkbox", "code", "columnheader", "combobox", "complementary", "contentinfo", "definition", "deletion", "dialog", "directory", "document", "emphasis", "feed", "figure", "form", "generic", "grid", "gridcell", "group", "heading", "img", "insertion", "link", "list", "listbox", "listitem", "log", "main", "mark", "marquee", "math", "menu", "menubar", "menuitem", "menuitemcheckbox", "menuitemradio", "meter", "navigation", "none", "note", "option", "paragraph", "presentation", "progressbar", "radio", "radiogroup", "region", "row", "rowgroup", "rowheader", "scrollbar", "search", "searchbox", "separator", "slider", "spinbutton", "status", "strong", "subscript", "superscript", "switch", "tab", "table", "tablist", "tabpanel", "term", "textbox", "time", "timer", "toolbar", "tooltip", "tree", "treegrid", "treeitem", "comment", "suggestion", "graphics-document", "graphics-object", "graphics-symbol"];
  const ATTRS = ["activedescendant", "atomic", "autocomplete", "braillelabel", "brailleroledescription", "busy", "checked", "colcount", "colindex", "colindextext", "colspan", "controls", "current", "describedby", "description", "details", "disabled", "dropeffect", "errormessage", "expanded", "flowto", "grabbed", "haspopup", "hidden", "invalid", "keyshortcuts", "label", "labelledby", "level", "live", "modal", "multiline", "multiselectable", "orientation", "owns", "placeholder", "posinset", "pressed", "readonly", "relevant", "required", "roledescription", "rowcount", "rowindex", "rowindextext", "rowspan", "selected", "setsize", "sort", "valuemax", "valuemin", "valuenow", "valuetext"];
  for (const r of ROLES) assert.equal(only(`<div role="${r}"></div>`, 'aria-role').length, 0, r);
  for (const r of ROLES) assert.equal(only(`<div role="${r}x"></div>`, 'aria-role').length, 1, `${r}x`);
  for (const a of ATTRS) assert.equal(only(`<div aria-${a}="x"></div>`, 'aria-attr').length, 0, a);
  for (const a of ATTRS) assert.equal(only(`<div aria-${a}x="x"></div>`, 'aria-attr').length, 1, `${a}x`);
  for (const r of ['doc-toc', 'doc-footnote', 'doc-pagebreak', 'graphics-document', 'comment', 'suggestion']) assert.equal(only(`<div role="${r}"></div>`, 'aria-role').length, 0, r);
  for (const abstract of ['command', 'composite', 'input', 'landmark', 'range', 'roletype', 'section', 'sectionhead', 'select', 'structure', 'widget', 'window']) assert.equal(only(`<div role="${abstract}"></div>`, 'aria-role').length, 1, `abstract role ${abstract}`);
  assert.equal(only('<div role="  BUTTON  ">x</div>', 'aria-role').length, 0);
  assert.equal(only('<div role="">x</div>', 'aria-role').length, 1);
  assert.equal(only('<div aria-="x">x</div>', 'aria-attr').length, 1);
  assert.equal(only('<div role="constructor toString">x</div>', 'aria-role').length, 1);
});

// ------------------------------------------------------------ colour parsing in detail

test('colour syntax: anchors, separators, optional parts', () => {
  for (const bad of ['x#fff', '#fff;', '#ffg', '#gggggg', ' #ff ', 'rgb(1,2,3)x', 'xrgb(1,2,3)', 'rgb(1,2,3', 'rgb(1,2,3,)', 'rgb(,2,3)', 'rgb(1 2)', 'rgbx(1,2,3)', 'rgb(1,2,3,4,5)', 'hsl(1,2,3)', 'hsl(1,2%,3)', 'hsl(1,2,3%)', 'hsl(1deg 2% 3%)x', 'xhsl(1,2%,3%)', 'hsl(1,2%,3%', 'hsl(1 2% 3% 4)', 'hsl(1,2%,3%,)', 'hsl(1deg,2%,3%,4%,5)', 'rgb(1%2%3%)']) assert.equal(parseColor(bad), null, bad);
  assert.deepEqual(parseColor('rgb(1,2,3)'), { r: 1, g: 2, b: 3, a: 1 });
  assert.deepEqual(parseColor('rgb(1 2 3)'), { r: 1, g: 2, b: 3, a: 1 });
  assert.deepEqual(parseColor('rgb(  1 ,  2 ,  3  )'), { r: 1, g: 2, b: 3, a: 1 });
  assert.deepEqual(parseColor('RGB(1,2,3)'), { r: 1, g: 2, b: 3, a: 1 });
  assert.deepEqual(parseColor('rgba(1,2,3,0.5)'), { r: 1, g: 2, b: 3, a: 0.5 });
  assert.deepEqual(parseColor('rgba(1,2,3,50%)'), { r: 1, g: 2, b: 3, a: 0.5 });
  assert.deepEqual(parseColor('rgb(1 2 3/0.25)'), { r: 1, g: 2, b: 3, a: 0.25 });
  assert.deepEqual(parseColor('rgb(1 2 3 / 25%)'), { r: 1, g: 2, b: 3, a: 0.25 });
  assert.deepEqual(parseColor('rgb(1.4, 2.5, 3.6)'), { r: 1, g: 3, b: 4, a: 1 });
  assert.deepEqual(parseColor('rgb(10%, 20%, 30%)'), { r: 26, g: 51, b: 77, a: 1 });
  assert.deepEqual(parseColor('rgb(0%, 50%, 100%)'), { r: 0, g: 128, b: 255, a: 1 });
  assert.deepEqual(parseColor('rgb(200%, 0, 0)'), { r: 255, g: 0, b: 0, a: 1 });
  assert.deepEqual(parseColor('rgba(0,0,0,150%)'), { r: 0, g: 0, b: 0, a: 1 });
  assert.deepEqual(parseColor('hsl(0 0% 100%)'), { r: 255, g: 255, b: 255, a: 1 });
  assert.deepEqual(parseColor('hsl(0,0%,0%)'), { r: 0, g: 0, b: 0, a: 1 });
  assert.deepEqual(parseColor('hsla(120, 100%, 25%, 0.5)'), { r: 0, g: 128, b: 0, a: 0.5 });
  assert.deepEqual(parseColor('hsl(120deg 100% 25% / 50%)'), { r: 0, g: 128, b: 0, a: 0.5 });
  assert.deepEqual(parseColor('hsl(120 100% 25%/0.5)'), { r: 0, g: 128, b: 0, a: 0.5 });
  assert.deepEqual(parseColor('hsl(480, 100%, 50%)'), parseColor('hsl(120, 100%, 50%)'));
  assert.deepEqual(parseColor('hsl(0, 200%, 50%)'), { r: 255, g: 0, b: 0, a: 1 });
  assert.deepEqual(parseColor('hsl(0, 100%, 150%)'), { r: 255, g: 255, b: 255, a: 1 });
  assert.deepEqual(parseColor('hsl(0, 100%, 0.5%)'), { r: 3, g: 0, b: 0, a: 1 });
  assert.deepEqual(parseColor('#abc'), { r: 170, g: 187, b: 204, a: 1 });
  assert.deepEqual(parseColor('#ABCD'), { r: 170, g: 187, b: 204, a: 221 / 255 });
  assert.deepEqual(parseColor('#aabbcc'), { r: 170, g: 187, b: 204, a: 1 });
  assert.deepEqual(parseColor('#aabbccdd'), { r: 170, g: 187, b: 204, a: 221 / 255 });
  assert.equal(parseColor('#aabbc'), null);
  assert.equal(parseColor('#aabbccd'), null);
  assert.equal(parseColor('#aa'), null);
  assert.equal(parseColor('#aabbccddee'), null);
});

test('hsl agrees with the CSS Color formula over the whole wheel', () => {
  const ref = (h: number, s: number, l: number) => {
    const a = s * Math.min(l, 1 - l);
    const f = (n: number) => { const k = (n + h / 30) % 12; return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)); };
    return [f(0), f(8), f(4)].map((v) => Math.round(v * 255));
  };
  for (let h = 0; h < 360; h += 7) for (const s of [0, 25, 50, 80, 100]) for (const l of [0, 10, 30, 49, 50, 51, 70, 90, 100]) {
    const c = parseColor(`hsl(${h}, ${s}%, ${l}%)`)!;
    const want = ref(h, s / 100, l / 100);
    for (const [i, k] of (['r', 'g', 'b'] as const).entries()) assert.ok(Math.abs(c[k] - want[i]!) <= 1, `hsl(${h},${s}%,${l}%) ${k}: ${c[k]} vs ${want[i]}`);
  }
});

// ------------------------------------------------------------ style attribute reading

test('the style attribute is read the way CSS reads it: semicolons inside brackets, stray brackets, case and space, a size limit', () => {
  const judged = (style: string) => only(`<p style="${style}">x</p>`, 'color-contrast').length;
  assert.equal(judged('color:#ffffff'), 1);
  assert.equal(judged('  COLOR :  #FFFFFF  ;'), 1);
  assert.equal(judged('color:#ffffff !IMPORTANT'), 1);
  assert.equal(judged('color:#ffffff!important'), 1);
  assert.equal(judged('--x:(;color:#ffffff;)'), 0, 'a semicolon inside brackets does not end the declaration');
  assert.equal(judged('a:b);color:#ffffff'), 1, 'a stray closing bracket does not hide what follows');
  assert.equal(judged('a:b));;color:#ffffff'), 1);
  assert.equal(judged('a:f(g(1;2));color:#ffffff'), 1, 'nested brackets');
  assert.equal(judged('a:f(g(1;2)color:#ffffff'), 0, 'an unclosed bracket swallows the rest');
  assert.equal(judged(':color;color:#ffffff'), 1);
  assert.equal(judged('nocolonhere;color:#ffffff'), 1);
  assert.equal(judged('color:#ffffff;color:#000000'), 0, 'the later declaration wins');
  assert.equal(judged('color:#000000;color:#ffffff'), 1);
  assert.equal(judged('color:#ffffff;;;'), 1);
  const pad = (n: number) => 'color:#ffffff;' + ';'.repeat(n - 'color:#ffffff;'.length);
  assert.equal(pad(4000).length, 4000);
  assert.equal(judged(pad(4000)), 1, 'exactly 4000 characters is still read');
  assert.equal(judged(pad(4001)), 0, 'beyond 4000 it is left alone');
  assert.equal(only('<p>x</p>', 'color-contrast').length, 0);
  assert.equal(only('<p style="">x</p>', 'color-contrast').length, 0);
});

// ------------------------------------------------------------ accessible names, branch by branch

test('the accessible name follows the order: labelledby, label, native text, content, title', () => {
  const doc = parse([
    '<span id="a">Alpha</span><span id="b" aria-label="Bee">ignored</span><span id="e"> </span><div id="hid" hidden>Hidden</div>',
    '<button id="lb" aria-labelledby="a b">T</button>',
    '<button id="lbmiss" aria-labelledby="zzz" aria-label="Own">T</button>',
    '<button id="lbempty" aria-labelledby="e" aria-label="Own">T</button>',
    '<button id="lbmix" aria-labelledby="zzz a">T</button>',
    '<button id="lbspace" aria-labelledby="  a   b  ">T</button>',
    '<button id="al" aria-label="  Spaced  ">T</button>',
    '<button id="alblank" aria-label="   " title="Tt">T</button>',
    '<img id="im1" alt="  Alt  " title="Ti"><img id="im2" alt="" title="Ti"><img id="im3" title=" Only "><img id="im4">',
    '<input id="ii1" type="image" alt="A" value="V" title="T"><input id="ii2" type="image" value="V"><input id="ii3" type="image" title="T"><input id="ii4" type="image" alt=" " title="T"><input id="ii5" type="IMAGE" alt="Up">',
    '<input id="bt1" type="button" value=" Go " title="T"><input id="bt2" type="submit" title="T"><input id="bt3" type="reset" value=""><input id="bt4" type="button" title="T">',
    '<label for="f1">First</label><input id="f1"><label>Wrap <input id="f2"></label><input id="f3" title="Tt"><label for="f4">Lab</label><input id="f4" title="Tt">',
    '<select id="s1"></select><label for="s2">Sel</label><select id="s2"></select><textarea id="ta" title="Area"></textarea><meter id="me" title="Meter"></meter><progress id="pr" title="Prog"></progress><label for="s1" hidden>Hidden label</label>',
    '<iframe id="fr1" title=" Frame "></iframe><iframe id="fr2"></iframe>',
    '<table id="t1"><caption>Cap <b>tion</b></caption></table><table id="t2" title="Tt"></table><table id="t3"><tr><td>x</td></tr></table>',
    '<svg id="sv1"><title> Chart </title></svg><svg id="sv2"></svg><svg id="sv3" title="Tt"></svg>',
    '<a id="a1" href="/">Link text</a><a id="a2" href="/" title="Tt"></a><summary id="su">Sum</summary><th id="th1">Head</th><label id="lab">Lab text</label><legend id="leg">Leg</legend><caption id="cp">Cap</caption><option id="op">Opt</option>',
    '<h1 id="h1">Title</h1><h2 id="h2"> Two </h2><h3 id="h3">3</h3><h4 id="h4">4</h4><h5 id="h5">5</h5><h6 id="h6">6</h6>',
    '<p id="pp">Para</p><div id="dv" title="Dt">Div text</div><span id="sp"> </span>',
    ...['button', 'link', 'heading', 'tab', 'menuitem', 'option', 'checkbox', 'radio', 'switch', 'cell', 'columnheader', 'rowheader', 'treeitem'].map((r) => `<div id="r-${r}" role="${r}">Text ${r}</div>`),
    '<div id="r-img" role="img">Not me</div><div id="r-x" role="group">Not me</div>',
    '<button id="deep"><span> Go </span> <span hidden>no</span><span aria-hidden="true">no</span><span style="display:none">no</span><span aria-label="Lab">ignored</span><img alt="Pic" title="Ti"><img title="Ti"><svg><title>Vec</title></svg><svg></svg><i>end</i></button>',
  ].join(''), { maxNodes: 50_000 } as never);
  const n = (id: string) => accessibleName(query(doc, `#${id}`)[0]!, doc);
  assert.equal(n('lb'), 'Alpha Bee');
  assert.equal(n('lbmiss'), 'Own');
  assert.equal(n('lbempty'), 'Own');
  assert.equal(n('lbmix'), 'Alpha');
  assert.equal(n('lbspace'), 'Alpha Bee');
  assert.equal(n('al'), 'Spaced');
  assert.equal(n('alblank'), 'T', 'a blank aria-label is skipped and the button is named from its content');
  assert.deepEqual(['im1', 'im2', 'im3', 'im4'].map(n), ['Alt', 'Ti', 'Only', '']);
  assert.deepEqual(['ii1', 'ii2', 'ii3', 'ii4', 'ii5'].map(n), ['A', 'V', 'T', 'T', 'Up']);
  assert.deepEqual(['bt1', 'bt2', 'bt3', 'bt4'].map(n), ['Go', 'Submit', '', 'T']);
  assert.deepEqual(['f1', 'f2', 'f3', 'f4'].map(n), ['First', 'Wrap', 'Tt', 'Lab']);
  assert.deepEqual(['s1', 's2', 'ta', 'me', 'pr'].map(n), ['Hidden label', 'Sel', 'Area', 'Meter', 'Prog']);
  assert.deepEqual(['fr1', 'fr2'].map(n), ['Frame', '']);
  assert.deepEqual(['t1', 't2', 't3'].map(n), ['Cap tion', 'Tt', '']);
  assert.deepEqual(['sv1', 'sv2', 'sv3'].map(n), ['Chart', '', 'Tt']);
  assert.deepEqual(['a1', 'a2', 'su', 'th1', 'lab', 'leg', 'cp', 'op'].map(n), ['Link text', 'Tt', 'Sum', 'Head', 'Lab text', 'Leg', 'Cap', 'Opt']);
  assert.deepEqual(['h1', 'h2', 'h3', 'h4', 'h5', 'h6'].map(n), ['Title', 'Two', '3', '4', '5', '6']);
  assert.deepEqual(['pp', 'dv', 'sp'].map(n), ['', 'Dt', ''], 'a paragraph or div is not named from its content');
  for (const r of ['button', 'link', 'heading', 'tab', 'menuitem', 'option', 'checkbox', 'radio', 'switch', 'cell', 'columnheader', 'rowheader', 'treeitem']) assert.equal(n(`r-${r}`), `Text ${r}`, r);
  assert.deepEqual(['r-img', 'r-x'].map(n), ['', '']);
  assert.equal(n('deep'), 'Go Lab Pic Vec end', 'hidden things are skipped, an aria-label replaces its content, an img gives its alt, an svg its title');
  assert.equal(accessibleName(query(doc, '#f1')[0]!), 'First', 'the document is found from the element when not given');
  assert.equal(accessibleName(query(doc, '#lb')[0]!), 'Alpha Bee');
});

// ------------------------------------------------------------ where and what the report shows

test('where an element is: the nearest id, nth-of-type among same tags, at most six steps', () => {
  const w = (html: string, rule: string) => only(html, rule).map((f) => f.where);
  assert.deepEqual(w('<img src="a">', 'image-alt'), ['img']);
  assert.deepEqual(w('<main id="m"><section><div><img src="a"></div></section></main>', 'image-alt'), ['main#m > section > div > img']);
  assert.deepEqual(w('<div><img src="a"><img src="b"></div>', 'image-alt'), ['div > img:nth-of-type(1)', 'div > img:nth-of-type(2)']);
  assert.deepEqual(w('<div><p></p><img src="a"><p></p></div>', 'image-alt'), ['div > img']);
  assert.deepEqual(w('<div id="a b"><img src="a"></div>', 'image-alt'), ['div > img'], 'an id with a space is not used');
  assert.deepEqual(w('<div id="a.b"><img src="a"></div>', 'image-alt'), ['div > img']);
  assert.deepEqual(w('<div id="a_b-C9"><img src="a"></div>', 'image-alt'), ['div#a_b-C9 > img']);
  assert.deepEqual(w('<div id="x"><div id="y"><img src="a"></div></div>', 'image-alt'), ['div#y > img']);
  assert.deepEqual(w('<img id="me" src="a">', 'image-alt'), ['img#me']);
  assert.deepEqual(w('<a><b><i><u><s><em><strong><img src="a"></strong></em></s></u></i></b></a>', 'image-alt'), ['b > i > u > s > em > strong > img'].map((x) => x.split(' > ').slice(-6).join(' > ')));
  assert.deepEqual(w('<ul><li>a</li><li><img src="a"></li></ul>', 'image-alt'), ['ul > li:nth-of-type(2) > img']);
});

test('the opening tag in a finding is cut at 160 characters with three dots', () => {
  const long = '<img src="a" alt="" aria-label="' + 'x'.repeat(200) + '">';
  const f = only(long, 'image-alt-conflict')[0]!;
  assert.equal(f.html.length, 160);
  assert.equal(f.html.endsWith('...'), true);
  assert.equal(f.html, long.slice(0, 157) + '...');
  const exact = '<img src="a" alt="" aria-label="' + 'x'.repeat(160 - '<img src="a" alt="" aria-label="">'.length) + '">';
  assert.equal(exact.length, 160);
  assert.equal(only(exact, 'image-alt-conflict')[0]!.html, exact, 'exactly 160 is whole');
  const over = '<img src="a" alt="" aria-label="' + 'x'.repeat(161 - '<img src="a" alt="" aria-label="">'.length) + '">';
  assert.equal(only(over, 'image-alt-conflict')[0]!.html.length, 160);
});

test('the report: one problem or many, impacts in order and only those present, the counts add up', () => {
  const one = check('<img src="a.png">');
  assert.equal(formatReport(one), '1 problem: 1 critical\n[critical] image-alt (WCAG 1.1.1) img: Give the image an alt attribute describing it, or alt="" if it is decorative.');
  const many = check('<a href="/x">here</a><h2>x</h2><h4>y</h4><img src="a"><button></button><nav></nav><nav></nav><p style="color:#cccccc">z</p>');
  assert.deepEqual(many.counts, { critical: 2, serious: 1, moderate: 3, minor: 1 });
  assert.equal(formatReport(many).split('\n')[0], '7 problems: 2 critical, 1 serious, 3 moderate, 1 minor');
  assert.equal(formatReport(many).split('\n').length, 8);
  assert.deepEqual(many.findings.map((f) => f.impact), ['critical', 'critical', 'serious', 'moderate', 'moderate', 'moderate', 'minor']);
  assert.equal(many.ok, false);
  assert.equal(check('<a href="/x">here</a>').ok, true, 'a minor finding does not fail the page');
  assert.equal(check('<nav></nav><nav></nav>').ok, true, 'nor a moderate one');
  assert.equal(check('<div role="tab"></div>').ok, false, 'a serious one does');
  assert.equal(check('<button></button>').ok, false, 'and a critical one');
  assert.equal(check('<main><h1>T</h1></main>').elementsChecked, 2);
  assert.equal(check('').elementsChecked, 0);
  assert.equal(formatReport(check('')), 'No accessibility problems found in 0 elements.');
});

// ------------------------------------------------------------ rule conditions

test('vague link text is matched whole, in any case, after trimming', () => {
  for (const t of ['click here', 'Click Here', 'here', 'read more', 'more', 'link', 'this', 'learn more', 'details', 'continue', '  here  ', 'READ MORE']) assert.equal(only(`<a href="/x">${t}</a>`, 'link-purpose').length, 1, t);
  for (const t of ['click here now', 'go here', 'more info', 'Home', 'linking', 'thisis', 'detail']) assert.equal(only(`<a href="/x">${t}</a>`, 'link-purpose').length, 0, t);
  assert.equal(only('<a href="/x" aria-label="more">Home</a>', 'link-purpose').length, 1, 'the name is what counts');
  assert.equal(only('<a href="/x" hidden>more</a><a style="display:none" href="/x"></a>', 'link-name').length, 0);
  assert.equal(only('<a href="/x" style="visibility:hidden"></a>', 'link-name').length, 0);
});

test('roles are read trimmed, lower case and by their first word', () => {
  assert.equal(only('<div role=" BUTTON "></div>', 'button-name').length, 1);
  assert.equal(only('<div role="button link"></div>', 'button-name').length, 1);
  assert.equal(only('<div role="link button"></div>', 'button-name').length, 0);
  assert.equal(only('<img src="a" role=" PRESENTATION ">', 'image-alt').length, 0);
  assert.equal(only('<img src="a" role="none">', 'image-alt').length, 0);
  assert.equal(only('<img src="a" role="img">', 'image-alt').length, 1);
  assert.equal(only('<img src="a" role="presentation" alt="">', 'image-alt').length, 0);
  assert.equal(only('<img src="a" title="Only a title">', 'image-alt').length, 0);
  assert.equal(only('<img src="a" aria-labelledby="t"><i id="t">Cap</i>', 'image-alt').length, 0);
  assert.equal(only('<img src="a" hidden>', 'image-alt').length, 0);
  assert.equal(only('<div hidden><img src="a"></div>', 'image-alt').length, 0);
  assert.equal(only('<div aria-hidden="true"><img src="a"></div>', 'image-alt').length, 1, 'aria-hidden does not exempt an image from having alt');
  assert.equal(only('<img src="a" alt="">', 'image-alt-conflict').length, 0);
  assert.equal(only('<img src="a" alt="x" aria-label="y">', 'image-alt-conflict').length, 0);
  assert.equal(only('<img src="a" alt="" aria-labelledby="t"><i id="t">c</i>', 'image-alt-conflict').length, 1);
  assert.equal(only('<img src="a" alt="logo.png" role="presentation">', 'image-alt-filename').length, 1);
});

test('input images, areas, svg images and frames', () => {
  assert.equal(only('<input type="IMAGE" src="g">', 'input-image-alt').length, 1);
  assert.equal(only('<input type="image" src="g" title="Go">', 'input-image-alt').length, 0);
  assert.equal(only('<input type="image" src="g" alt="  ">', 'input-image-alt').length, 1);
  assert.equal(only('<input type="text" src="g">', 'input-image-alt').length, 0);
  assert.equal(only('<map><area href="/x" alt=" "></map><map><area href="/y" alt="Y"></map><map><area alt=""></map>', 'area-alt').length, 1, 'only an area with a link and no alt');
  assert.equal(only('<area href="/x">', 'area-alt').length, 1);
  assert.equal(only('<svg></svg><svg role="presentation"></svg><svg role="img" aria-labelledby="t"></svg><i id="t">T</i>', 'svg-img-alt').length, 0);
  assert.equal(only('<svg role="img"><title> </title></svg>', 'svg-img-alt').length, 1);
  assert.equal(only('<svg role="img"><g><title>Deep</title></g></svg>', 'svg-img-alt').length, 1, 'the title must be a direct child');
  assert.equal(only('<iframe title="  "></iframe><iframe title="t"></iframe><iframe aria-label="a"></iframe><iframe hidden></iframe>', 'frame-title').length, 1);
  assert.equal(only('<iframe aria-labelledby="t"></iframe><i id="t">Name</i>', 'frame-title').length, 0);
});

test('references: each attribute is checked, many ids at once, extra space is fine', () => {
  for (const a of ['aria-labelledby', 'aria-describedby', 'aria-controls', 'aria-owns', 'aria-activedescendant']) {
    assert.equal(only(`<div ${a}="nope">x</div>`, 'aria-reference').length, 1, a);
    assert.equal(only(`<div ${a}="ok"></div><i id="ok"></i>`, 'aria-reference').length, 0, a);
  }
  assert.equal(only('<div aria-details="nope">x</div>', 'aria-reference').length, 0, 'not every reference attribute is judged');
  assert.equal(only('<div aria-owns="  a   b  "></div><i id="a"></i><i id="b"></i>', 'aria-reference').length, 0);
  assert.equal(only('<div aria-owns="a b"></div><i id="a"></i>', 'aria-reference')[0]!.message, 'aria-owns points at "b", which does not exist.');
  assert.equal(only('<div aria-owns=""></div>', 'aria-reference').length, 0);
  assert.equal(only('<div aria-owns="   "></div>', 'aria-reference').length, 0);
  assert.equal(only('<label for="a">x</label><i id="a"></i><label>y</label><label for="">z</label>', 'label-for').length, 0);
  assert.equal(only('<p id="">a</p><p id="">b</p>', 'duplicate-id').length, 0, 'an empty id is no id');
  assert.equal(only('<p id="A">a</p><p id="a">b</p>', 'duplicate-id').length, 0, 'ids are case sensitive');
});

test('nested interactive controls are found for every kind of control, and only inside a link or button', () => {
  for (const inner of ['<a href="/y">y</a>', '<button>b</button>', '<input>', '<select></select>', '<textarea></textarea>']) {
    assert.equal(only(`<a href="/x">go ${inner}</a>`, 'nested-interactive').length, 1, `link > ${inner}`);
    assert.equal(only(`<button>go ${inner}</button>`, 'nested-interactive').length, inner.startsWith('<a') ? 1 : 1, `button > ${inner}`);
  }
  assert.equal(only('<button>go <a>no href</a></button>', 'nested-interactive').length, 0, 'an anchor with no href is not interactive');
  assert.equal(only('<a href="/x">go <a>no href</a></a>', 'nested-interactive').length, 1, 'but inside a link any anchor counts');
  assert.equal(only('<a href="/x">go <span>text</span></a><button>b <b>x</b></button>', 'nested-interactive').length, 0);
  assert.equal(only('<div>go <button>b</button><a href="/x">x</a></div>', 'nested-interactive').length, 0);
});

test('autofocus: the first one is fine, the rest are reported', () => {
  assert.equal(only('<input aria-label="a" autofocus>', 'autofocus-many').length, 0);
  assert.equal(only('<input aria-label="a" autofocus><input aria-label="b" autofocus><input aria-label="c" autofocus><input aria-label="d">', 'autofocus-many').length, 2);
  assert.equal(only('<input aria-label="a"><input aria-label="b" autofocus><input aria-label="c">', 'autofocus-many').length, 0);
});

test('lists and list items: what a list may hold and where an item may sit', () => {
  for (const child of ['li', 'script', 'template']) assert.equal(only(`<ul><${child}></${child}></ul><ol><${child}></${child}></ol>`, 'list-children').length, 0, child);
  for (const child of ['div', 'p', 'span', 'ul', 'a']) assert.equal(only(`<ul><${child}></${child}></ul>`, 'list-children').length, 1, child);
  assert.equal(only('<ol><li>a</li><b>x</b></ol>', 'list-children').length, 1);
  assert.equal(only('<ul>text only<li>a</li></ul>', 'list-children').length, 0, 'text between items is not an element');
  assert.equal(only('<menu><li>a</li></menu><ul><li>a</li></ul><ol><li>a</li></ol><div role="list"><li>a</li></div>', 'li-parent').length, 0);
  for (const parent of ['div', 'span', 'section', 'nav', 'article']) assert.equal(only(`<${parent}><li>a</li></${parent}>`, 'li-parent').length, 1, parent);
  assert.equal(only('<div role="group"><li>a</li></div>', 'li-parent').length, 1);
  assert.equal(only('<li>a</li>', 'li-parent').length, 0, 'at the top of a fragment there is nothing to judge');
  assert.equal(only('<div role="LIST"><li>a</li></div>', 'li-parent').length, 0);
});

test('tables: header cells, layout tables and the first-cell rule', () => {
  assert.equal(only('<table role="PRESENTATION"><tr><td>1</td></tr></table>', 'table-headers').length, 0);
  assert.equal(only('<table role="grid"><tr><td>1</td></tr></table>', 'table-headers').length, 1);
  assert.equal(only('<table><tr><th>h</th></tr><tr><td>1</td></tr><tr><td>2</td></tr></table>', 'table-headers').length, 0);
  assert.equal(only('<table><tr><td>1</td></tr></table><table><tr><td>2</td></tr></table>', 'table-headers').length, 2);
  assert.equal(only('<table role="none"><tr><th></th></tr></table>', 'empty-th').length, 0, 'a layout table is not judged');
});

test('media: autoplay without a way to stop it, and the first captions track', () => {
  assert.equal(only('<audio autoplay controls></audio><audio autoplay muted></audio><audio controls></audio>', 'media-autoplay').length, 0);
  assert.equal(only('<audio autoplay></audio><video autoplay></video>', 'media-autoplay').length, 2);
  assert.equal(only('<video controls><track kind="captions" src="c.vtt"><track kind="metadata" src="m.vtt"></video>', 'video-captions').length, 0);
  assert.equal(only('<video controls><source src="v.mp4"></video>', 'video-captions').length, 1);
  assert.equal(only('<div><video controls></video></div><video controls><track kind="captions"></video>', 'video-captions').length, 1);
});

test('landmarks: a banner role, nesting, and a fragment with no main', () => {
  assert.equal(only('<div role="banner"></div><div role="banner"></div>', 'landmark-banner').length, 1);
  assert.equal(only('<header></header><div role="banner"></div><header></header>', 'landmark-banner').length, 2);
  assert.equal(only('<header>a</header><header>b</header><header>c</header>', 'landmark-banner').length, 2);
  assert.equal(only('<main>a</main><main>b</main><main>c</main>', 'landmark-one-main').length, 2);
  assert.equal(only('<p>x</p>', 'landmark-one-main').length, 0, 'a fragment may have none');
  assert.equal(only('<div role="MAIN">x</div>', 'landmark-one-main', { fullPage: true }).length, 0);
  assert.equal(only('<h1>a</h1><h1>b</h1><h1>c</h1>', 'multiple-h1').length, 2);
  assert.equal(only('<header>a</header><header>b</header>', 'landmark-banner', { skip: ['landmark-banner'] }).length, 0);
});

test('focus order breaks ties by document order, however many share a tabindex', () => {
  const ids = (html: string) => focusOrder(parse(html)).map((e) => e.attrs.find((a) => a.name === 'id')?.value);
  assert.deepEqual(ids('<i id="a" tabindex="2"></i><i id="b" tabindex="2"></i><i id="c" tabindex="2"></i><i id="d" tabindex="2"></i><i id="e" tabindex="2"></i><i id="f" tabindex="1"></i><i id="g" tabindex="2"></i>'), ['f', 'a', 'b', 'c', 'd', 'e', 'g']);
  assert.deepEqual(ids('<i id="a" tabindex="10"></i><i id="b" tabindex="9"></i><i id="c" tabindex="100"></i>'), ['b', 'a', 'c']);
});

test('what is skipped by name is not reported, and the skip list may be empty', () => {
  assert.equal(check('<img src="a">', { skip: [] }).findings.length, 1);
  assert.equal(check('<img src="a"><button></button>', { skip: ['button-name'] }).findings.length, 1);
  assert.equal(check('<html><head></head></html>', { skip: ['html-lang', 'document-title'] }).findings.length, 0);
  assert.equal(check('<html lang="e"><head><title>t</title></head></html>', { skip: ['html-lang-valid'] }).findings.length, 0);
});

// ------------------------------------------------------------ the names of odd things, and rules that must not reach the wrong element

test('names: comments inside content, blank aria-labels, svg titles that are not first, labels that must belong to the control', () => {
  const doc = parse([
    '<button id="c">A<!-- note -->B</button>',
    '<button id="bl"><span aria-label="  ">Go</span></button>',
    '<button id="bl2"><span aria-label="  Lab  ">Go</span></button>',
    '<button id="sv"><svg><desc>d</desc><title>Vec</title></svg></button>',
    '<button id="sw"><svg> <title>Spaced</title></svg></button>',
    '<label>Other</label><input id="free"><div>Some text <input id="indiv"></div>',
    '<label for="two">A</label><label for="two">B</label><input id="two">',
    '<label for="ta">TA</label><textarea id="ta"></textarea><label for="mt">MT</label><meter id="mt"></meter><label for="pg">PG</label><progress id="pg"></progress><label for="sl">SL</label><select id="sl"></select>',
    '<div id="ty" type="image" alt="Alt"></div><button id="bty" type="image" alt="Alt">Content</button>',
    '<div id="dt" title="  Tt  "></div><div id="dtab"><title>T</title></div><div id="dcap"><caption>C</caption></div><img id="imt" title="  Ti  ">',
    '<table id="tb"><caption> Cap </caption></table>',
    '<i id="x" aria-label="Ex"></i><input id="viaref" aria-labelledby="x img1"><img id="img1" alt="Pic">',
    '<input id="viaimg" aria-labelledby="img2"><img id="img2" alt="  Pic2  " aria-label="">',
  ].join(''));
  const n = (id: string) => accessibleName(query(doc, `#${id}`)[0]!, doc);
  assert.equal(n('c'), 'AB');
  assert.equal(n('bl'), 'Go');
  assert.equal(n('bl2'), 'Lab');
  assert.equal(n('sv'), 'Vec');
  assert.equal(n('sw'), 'Spaced');
  assert.equal(n('free'), '', 'a label with no for and not wrapping the control does not name it');
  assert.equal(n('indiv'), '', 'only a label ancestor counts');
  assert.equal(n('two'), 'A B');
  assert.deepEqual(['ta', 'mt', 'pg', 'sl'].map(n), ['TA', 'MT', 'PG', 'SL']);
  assert.equal(n('ty'), '', 'only an input can be an image button');
  assert.equal(n('bty'), 'Content');
  assert.equal(n('dt'), 'Tt');
  assert.equal(n('dtab'), '', 'a title element names nothing but an svg');
  assert.equal(n('dcap'), '', 'a caption names nothing but a table');
  assert.equal(n('imt'), 'Ti');
  assert.equal(n('tb'), 'Cap');
  assert.equal(n('viaref'), 'Ex Pic', 'a referenced element gives its aria-label, or its alt if it is an image');
  assert.equal(n('viaimg'), 'Pic2');
  assert.deepEqual(rules('<label>Other</label><input>'), ['label']);
  assert.deepEqual(rules('<div>Some text <input></div>'), ['label']);
});

test('rules do not reach elements they are not about', () => {
  assert.equal(only('<div type="image"></div>', 'input-image-alt').length, 0);
  assert.equal(only('<link rel="stylesheet" href="a.css">', 'link-name').length, 0);
  assert.equal(only('<output for="ghost"></output>', 'label-for').length, 0);
  assert.equal(only('<xh1></xh1><h1x></h1x>', 'empty-heading').length, 0);
  assert.equal(only('<div autoplay></div>', 'media-autoplay').length, 0);
  assert.equal(only('<div role="button nonsense">x</div><div role="nonsense button">y</div>', 'aria-role').length, 0, 'any known role in the list will do');
  assert.equal(only('<div role="nonsense other">x</div>', 'aria-role').length, 1);
  assert.equal(only('<html lang=" en "><head><title>t</title></head></html>', 'html-lang-valid').length, 0);
  assert.equal(only('<html lang="en "><head><title>t</title></head></html>', 'html-lang-valid').length, 0);
});

test('the page has no main: moderate, 1.3.1, nowhere in particular; critical and serious findings are both counted for ok', () => {
  const f = check('<p>x</p>', { fullPage: true }).findings.find((x) => x.rule === 'landmark-one-main')!;
  assert.deepEqual(f, { rule: 'landmark-one-main', impact: 'moderate', wcag: '1.3.1', message: 'The page has no main landmark.', where: '(page)', html: '' });
  const both = check('<img src="a"><div role="tab"></div>');
  assert.deepEqual(both.counts, { critical: 1, serious: 1, moderate: 0, minor: 0 });
  assert.equal(both.ok, false);
  assert.equal(check('<img src="a">').ok, false);
  assert.equal(check('<div role="tab"></div>').ok, false);
});

test('a background shorthand with a space after the colon is still read; brackets nest', () => {
  assert.equal(only('<p style="background: #000000; color:#000000">x</p>', 'color-contrast').length, 1);
  assert.equal(only('<p style="color: #cccccc ">x</p>', 'color-contrast').length, 1);
  assert.equal(only('<p style="--x:f(g(1);color:#ffffff;a)">x</p>', 'color-contrast').length, 0, 'the semicolon after the inner bracket is still inside the outer one');
  assert.equal(only('<p style="--x:f(g(1);2);color:#ffffff">x</p>', 'color-contrast').length, 1);
});
