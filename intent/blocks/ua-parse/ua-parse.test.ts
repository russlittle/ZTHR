import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ACCEPT_CH, MAX_UA_LENGTH, RULES_VERSION, describe, detectBot, parse, parseBrands, parseUserAgent, pickBrand, sfBoolean, sfString, withTouch } from './index.ts';

const UA = {
  chromeWin: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  edge: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36 Edg/124.0.2478.67',
  opera: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36 OPR/110.0.0.0',
  firefoxWin: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:125.0) Gecko/20100101 Firefox/125.0',
  firefoxLinux: 'Mozilla/5.0 (X11; Ubuntu; Linux x86_64; rv:125.0) Gecko/20100101 Firefox/125.0',
  firefoxAndroid: 'Mozilla/5.0 (Android 14; Mobile; rv:125.0) Gecko/125.0 Firefox/125.0',
  safariMac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4.1 Safari/605.1.15',
  iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4.1 Mobile/15E148 Safari/604.1',
  ipad: 'Mozilla/5.0 (iPad; CPU OS 16_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1',
  chromeIos: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/124.0.6367.88 Mobile/15E148 Safari/604.1',
  androidChrome: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.6367.82 Mobile Safari/537.36',
  samsung: 'Mozilla/5.0 (Linux; Android 13; SAMSUNG SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/23.0 Chrome/115.0.0.0 Mobile Safari/537.36',
  androidTablet: 'Mozilla/5.0 (Linux; Android 12; SM-T870) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  webview: 'Mozilla/5.0 (Linux; Android 13; Pixel 7 Build/TQ3A.230901.001; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/124.0.6367.82 Mobile Safari/537.36',
  reducedAndroid: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36',
  chromeOs: 'Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  ie11: 'Mozilla/5.0 (Windows NT 10.0; WOW64; Trident/7.0; rv:11.0) like Gecko',
  ie9: 'Mozilla/5.0 (compatible; MSIE 9.0; Windows NT 6.1; Trident/5.0)',
  playstation: 'Mozilla/5.0 (PlayStation; PlayStation 5/2.26) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/15.4 Safari/605.1.15',
  tizenTv: 'Mozilla/5.0 (SMART-TV; Linux; Tizen 6.5) AppleWebKit/537.36 (KHTML, like Gecko) 85.0.4183.93/6.5 TV Safari/537.36',
  facebookIos: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/FBIOS;FBAV/450.0.0.0.0;FBDV/iPhone14,2]',
  googlebot: 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
  googlebotPhone: 'Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.6367.201 Mobile Safari/537.36 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
  bing: 'Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)',
  gpt: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; GPTBot/1.1; +https://openai.com/gptbot',
  claude: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; ClaudeBot/1.0; +claudebot@anthropic.com)',
  headless: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/124.0.0.0 Safari/537.36',
};

const row = (ua: string) => {
  const p = parseUserAgent(ua);
  return [p.browser.name, p.browser.major, p.os.name, p.os.version, p.device.type];
};

test('desktop browsers: name, major version, system and class', () => {
  assert.deepEqual(row(UA.chromeWin), ['Chrome', 124, 'Windows', '10', 'desktop']);
  assert.deepEqual(row(UA.firefoxWin), ['Firefox', 125, 'Windows', '10', 'desktop']);
  assert.deepEqual(row(UA.firefoxLinux), ['Firefox', 125, 'Linux', null, 'desktop']);
  assert.deepEqual(row(UA.safariMac), ['Safari', 17, 'macOS', '10.15.7', 'desktop']);
  assert.deepEqual(row(UA.chromeOs), ['Chrome', 124, 'ChromeOS', '14541.0.0', 'desktop']);
});

test('browsers that wear Chrome\'s coat are named for what they are', () => {
  assert.deepEqual(row(UA.edge).slice(0, 2), ['Edge', 124]);
  assert.equal(parseUserAgent(UA.edge).browser.version, '124.0.2478.67');
  assert.deepEqual(row(UA.opera).slice(0, 2), ['Opera', 110]);
  assert.equal(parseUserAgent(UA.samsung).browser.name, 'Samsung Internet');
  assert.equal(parseUserAgent(UA.webview).browser.name, 'Android WebView');
  assert.equal(parseUserAgent(UA.chromeWin).browser.engine, 'Blink');
  assert.equal(parseUserAgent(UA.firefoxWin).browser.engine, 'Gecko');
  assert.equal(parseUserAgent(UA.safariMac).browser.engine, 'WebKit');
});

test('phones and tablets: iOS and Android, with vendor and model where the string carries them', () => {
  const iphone = parseUserAgent(UA.iphone);
  assert.deepEqual([iphone.os, iphone.device], [{ name: 'iOS', version: '17.4.1' }, { type: 'mobile', vendor: 'Apple', model: 'iPhone' }]);
  assert.deepEqual(parseUserAgent(UA.ipad).device, { type: 'tablet', vendor: 'Apple', model: 'iPad' });
  assert.equal(parseUserAgent(UA.chromeIos).browser.name, 'Chrome');
  const pixel = parseUserAgent(UA.androidChrome);
  assert.deepEqual([pixel.os, pixel.device], [{ name: 'Android', version: '14' }, { type: 'mobile', vendor: 'Google', model: 'Pixel 8' }]);
  assert.deepEqual(parseUserAgent(UA.samsung).device, { type: 'mobile', vendor: 'Samsung', model: 'SM-S918B' });
  assert.deepEqual(parseUserAgent(UA.androidTablet).device, { type: 'tablet', vendor: 'Samsung', model: 'SM-T870' }, 'Android without "Mobile" is a tablet');
  assert.deepEqual(parseUserAgent(UA.webview).device.model, 'Pixel 7');
  assert.deepEqual(parseUserAgent(UA.firefoxAndroid).device.type, 'mobile');
});

test('the frozen "K" model of a reduced Android string is not a model', () => {
  const p = parseUserAgent(UA.reducedAndroid);
  assert.deepEqual([p.os, p.device], [{ name: 'Android', version: '10' }, { type: 'mobile', vendor: null, model: null }]);
});

test('old and unusual clients', () => {
  assert.deepEqual(row(UA.ie11), ['Internet Explorer', 11, 'Windows', '10', 'desktop']);
  assert.deepEqual(row(UA.ie9), ['Internet Explorer', 9, 'Windows', '7', 'desktop']);
  assert.equal(parseUserAgent(UA.playstation).device.type, 'console');
  assert.equal(parseUserAgent(UA.tizenTv).device.type, 'tv');
  assert.equal(parseUserAgent(UA.facebookIos).browser.name, 'Facebook App');
  assert.equal(parseUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148').browser.name, 'WebKit WebView');
});

test('bots are named with their kind, and the device class becomes bot', () => {
  const g = parseUserAgent(UA.googlebot);
  assert.deepEqual(g.bot, { name: 'Googlebot', kind: 'search' });
  assert.equal(g.device.type, 'bot');
  assert.deepEqual(detectBot(UA.googlebotPhone), { name: 'Googlebot', kind: 'search' }, 'a phone-shaped Googlebot is still Googlebot');
  assert.deepEqual(detectBot(UA.bing), { name: 'bingbot', kind: 'search' });
  assert.deepEqual(detectBot(UA.gpt), { name: 'GPTBot', kind: 'ai' });
  assert.deepEqual(detectBot(UA.claude), { name: 'ClaudeBot', kind: 'ai' });
  assert.deepEqual(detectBot(UA.headless), { name: 'HeadlessChrome', kind: 'headless' });
  assert.deepEqual(detectBot('curl/8.4.0'), { name: 'curl', kind: 'library' });
  assert.deepEqual(detectBot('python-requests/2.31.0'), { name: 'python-requests', kind: 'library' });
  assert.deepEqual(detectBot('Mozilla/5.0 (compatible; AhrefsBot/7.0; +http://ahrefs.com/robot/)'), { name: 'AhrefsBot', kind: 'seo' });
  assert.deepEqual(detectBot('Mozilla/5.0+(compatible; UptimeRobot/2.0; http://www.uptimerobot.com/)'), { name: 'UptimeRobot', kind: 'monitor' });
  assert.deepEqual(detectBot('Twitterbot/1.0'), { name: 'Twitterbot', kind: 'social' });
});

test('an unnamed crawler is still flagged, and a person is not', () => {
  assert.deepEqual(detectBot('SomeCorp-Research-Spider/0.3'), { name: 'unidentified crawler', kind: 'crawler' });
  assert.equal(detectBot(UA.chromeWin), null);
  assert.equal(detectBot(UA.iphone), null);
  assert.equal(detectBot('Mozilla/5.0 (Windows NT 10.0) Chrome/124.0 Robotics Lab Browser'), null, '"Robotics" is not "bot"');
  assert.equal(detectBot(''), null);
});

test('input is capped, and a hostile string cannot make the rules slow', () => {
  const huge = `Mozilla/5.0 (${'(;'.repeat(500_000)}`;
  const t = Date.now();
  const p = parseUserAgent(huge);
  assert.ok(Date.now() - t < 500, 'a megabyte of brackets reads in well under half a second');
  assert.equal(p.truncated, true);
  const pad = `${UA.chromeWin} ${'x'.repeat(MAX_UA_LENGTH)} Googlebot/2.1`;
  assert.equal(parseUserAgent(pad).bot, null, 'a bot token hidden past the cap is not read');
  assert.equal(parseUserAgent(UA.chromeWin).truncated, false);
  assert.deepEqual(parseUserAgent('').browser, { name: 'unknown', version: null, major: null, engine: null });
  assert.equal(parseUserAgent('').device.type, 'unknown');
  assert.equal(parseUserAgent('\u0000‮<script>').os.name, 'unknown');
});

test('the result says which rule table read it', () => {
  assert.equal(parseUserAgent(UA.chromeWin).rules, RULES_VERSION);
});

test('client hint brands: structured fields are parsed, escapes honoured, junk dropped', () => {
  assert.deepEqual(parseBrands('"Chromium";v="124", "Google Chrome";v="124", "Not-A.Brand";v="99"'), [{ brand: 'Chromium', version: '124' }, { brand: 'Google Chrome', version: '124' }, { brand: 'Not-A.Brand', version: '99' }]);
  assert.deepEqual(parseBrands('"Br\\"and";v="1"'), [{ brand: 'Br"and', version: '1' }]);
  assert.deepEqual(parseBrands('garbage, "Edge";v="2"'), [{ brand: 'Edge', version: '2' }]);
  assert.deepEqual(parseBrands('"Unclosed;v="1"'), []);
  assert.deepEqual(parseBrands(undefined), []);
  assert.deepEqual(parseBrands('"A";v="1",'.repeat(300)), []);
  assert.equal(sfString('"Windows"'), 'Windows');
  assert.equal(sfString('Windows'), null);
  assert.equal(sfString('"a" "b"'), null);
  assert.equal(sfBoolean('?1'), true);
  assert.equal(sfBoolean('?0'), false);
  assert.equal(sfBoolean('yes'), null);
});

test('the real brand is the named browser, not the GREASE entry or the engine', () => {
  assert.deepEqual(pickBrand(parseBrands('"Not/A)Brand";v="8", "Chromium";v="124", "Microsoft Edge";v="124"')), { brand: 'Microsoft Edge', version: '124' });
  assert.deepEqual(pickBrand(parseBrands('"Not_A Brand";v="8", "Chromium";v="124"')), { brand: 'Chromium', version: '124' });
  assert.equal(pickBrand(parseBrands('"Not A;Brand";v="99"')), null);
});

test('hints outrank the string: Windows 11, Brave, full versions and the real model', () => {
  const p = parse(UA.chromeWin, {
    'sec-ch-ua': '"Chromium";v="124", "Brave";v="124", "Not-A.Brand";v="99"',
    'sec-ch-ua-full-version-list': '"Chromium";v="124.0.6367.82", "Brave";v="124.0.6367.82", "Not-A.Brand";v="99.0.0.0"',
    'sec-ch-ua-platform': '"Windows"',
    'sec-ch-ua-platform-version': '"15.0.0"',
    'sec-ch-ua-mobile': '?0',
  });
  assert.deepEqual(p.browser, { name: 'Brave', version: '124.0.6367.82', major: 124, engine: 'Blink' });
  assert.deepEqual(p.os, { name: 'Windows', version: '11' });
  assert.deepEqual(p.fromHints, ['browser', 'os', 'device']);
  assert.equal(parse(UA.chromeWin, { 'sec-ch-ua-platform': '"Windows"', 'sec-ch-ua-platform-version': '"10.0.0"' }).os.version, '10');
  const phone = parse(UA.reducedAndroid, { 'sec-ch-ua-mobile': '?1', 'sec-ch-ua-model': '"Pixel 8 Pro"', 'sec-ch-ua-platform': '"Android"', 'sec-ch-ua-platform-version': '"14.0.0"' });
  assert.deepEqual([phone.device.model, phone.os.version, phone.device.type], ['Pixel 8 Pro', '14.0.0', 'mobile']);
});

test('without hints, or with useless ones, the string stands; Chromium alone does not hide Chrome', () => {
  assert.deepEqual(parse(UA.chromeWin), parseUserAgent(UA.chromeWin));
  const p = parse(UA.chromeWin, { 'sec-ch-ua': '"Chromium";v="124", "Not-A.Brand";v="99"', 'sec-ch-ua-full-version-list': '"Chromium";v="124.0.6367.82"' });
  assert.deepEqual([p.browser.name, p.browser.version], ['Chrome', '124.0.6367.82']);
  assert.deepEqual(p.fromHints, []);
  const bad = parse(UA.chromeWin, { 'sec-ch-ua-platform': 'Windows' });
  assert.equal(bad.os.name, 'Windows');
  assert.ok(ACCEPT_CH.includes('Sec-CH-UA-Platform-Version'));
});

test('hints cannot turn a bot into a person', () => {
  const p = parse(UA.googlebot, { 'sec-ch-ua-mobile': '?1', 'sec-ch-ua-model': '"Pixel"' });
  assert.equal(p.device.type, 'bot');
  assert.equal(p.device.model, null);
});

test('an iPad that says Macintosh is an iPad when it has a touch screen', () => {
  const p = parseUserAgent(UA.safariMac);
  assert.equal(withTouch(p, 0).os.name, 'macOS');
  assert.deepEqual(withTouch(p, 5).device, { type: 'tablet', vendor: 'Apple', model: 'iPad' });
  assert.equal(withTouch(parseUserAgent(UA.chromeWin), 5).os.name, 'Windows');
});

test('a one-line description for reports', () => {
  assert.equal(describe(parse(UA.chromeWin, { 'sec-ch-ua-platform': '"Windows"', 'sec-ch-ua-platform-version': '"13.0.0"' })), 'Chrome 124 on Windows 11 (desktop)');
  assert.equal(describe(parseUserAgent(UA.googlebot)), 'Googlebot (search bot)');
  assert.equal(describe(parseUserAgent('')), 'Unknown browser on unknown system (unknown)');
});

// ---------------------------------------------------------------- the rule table, row by row

const WRAP = (token: string) => `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) ${token}`;
const BROWSER_ROWS: readonly [string, string | null, string][] = [
  ['Edge', 'Blink', WRAP('Chrome/124.0.0.0 Safari/537.36 Edg/{v}')],
  ['Edge', 'Blink', WRAP('Chrome/124.0.0.0 Mobile Safari/537.36 EdgA/{v}')],
  ['Edge', 'Blink', WRAP('Version/17.0 Mobile/15E148 Safari/604.1 EdgiOS/{v}')],
  ['Edge', 'EdgeHTML', WRAP('Chrome/70.0.3538.102 Safari/537.36 Edge/{v}')],
  ['Opera', 'Blink', WRAP('Chrome/124.0.0.0 Safari/537.36 OPR/{v}')],
  ['Opera', 'Blink', WRAP('Version/17.0 Mobile/15E148 Safari/604.1 OPiOS/{v}')],
  ['Opera Mini', 'Presto', 'Opera/9.80 (Android; Opera Mini/{v}/191.1; U; en) Presto/2.12.423 Version/12.16'],
  ['Samsung Internet', 'Blink', WRAP('SamsungBrowser/{v} Chrome/115.0.0.0 Mobile Safari/537.36')],
  ['Vivaldi', 'Blink', WRAP('Chrome/124.0.0.0 Safari/537.36 Vivaldi/{v}')],
  ['Yandex Browser', 'Blink', WRAP('Chrome/124.0.0.0 YaBrowser/{v} Safari/537.36')],
  ['UC Browser', 'Blink', WRAP('Chrome/100.0.0.0 UCBrowser/{v} Mobile Safari/537.36')],
  ['DuckDuckGo', null, WRAP('Version/17.0 Mobile/15E148 DuckDuckGo/{v} Safari/605.1.15')],
  ['Firefox', 'Gecko', 'Mozilla/5.0 (X11; Linux x86_64; rv:125.0) Gecko/20100101 Firefox/{v}'],
  ['Firefox', 'Gecko', WRAP('Mobile/15E148 FxiOS/{v} Safari/605.1.15')],
  ['Facebook App', null, 'Mozilla/5.0 (Linux; Android 13) [FBAN/FB4A;FBAV/{v};FBBV/1]'],
  ['Instagram', null, 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) Mobile/15E148 Instagram {v} (iPhone14,2)'],
  ['Android WebView', 'Blink', 'Mozilla/5.0 (Linux; Android 13; Pixel 7 Build/TQ3A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/{v} Mobile Safari/537.36'],
  ['Chrome', 'Blink', WRAP('Chrome/{v} Safari/537.36')],
  ['Chrome', 'Blink', WRAP('Mobile/15E148 CriOS/{v} Safari/604.1')],
  ['Safari', 'WebKit', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/{v} Safari/605.1.15'],
  ['Internet Explorer', 'Trident', 'Mozilla/4.0 (compatible; MSIE {v}; Windows NT 6.1; Trident/5.0)'],
  ['Internet Explorer', 'Trident', 'Mozilla/5.0 (Windows NT 10.0; Trident/7.0; rv:{v}) like Gecko'],
];

test('every browser rule names the browser, its engine, the whole version and the major', () => {
  for (const [name, engine, tpl] of BROWSER_ROWS) {
    for (const [v, major] of [['123.45.6789.10', 123], ['7', 7], ['124.0', 124]] as const) {
      const b = parseUserAgent(tpl.replace('{v}', v)).browser;
      assert.deepEqual(b, { name, version: v, major, engine }, `${name} ${v}: ${tpl}`);
    }
  }
});

test('the more specific browser wins over the one it pretends to be', () => {
  assert.equal(parseUserAgent(WRAP('Chrome/124.0.0.0 Safari/537.36 Edg/124.0 OPR/110.0 Vivaldi/6.0')).browser.name, 'Edge');
  assert.equal(parseUserAgent(WRAP('Chrome/124.0.0.0 Safari/537.36 OPR/110.0 Vivaldi/6.0')).browser.name, 'Opera');
  assert.equal(parseUserAgent(WRAP('Chrome/124.0.0.0 Safari/537.36 Vivaldi/6.0')).browser.name, 'Vivaldi');
  assert.equal(parseUserAgent(WRAP('Chrome/124.0.0.0 Safari/537.36 Edge/18.1 Edg/124.0')).browser.engine, 'Blink');
  assert.equal(parseUserAgent(WRAP('Version/17.0 Safari/605.1.15 Chrome/124.0')).browser.name, 'Chrome');
});

test('a version token must stand on a word boundary and carry digits', () => {
  assert.equal(parseUserAgent(WRAP('XEdg/124.0')).browser.name, 'unknown');
  assert.equal(parseUserAgent(WRAP('Chrome/abc Safari/537.36')).browser.name, 'unknown');
  assert.equal(parseUserAgent(WRAP('Firefox/ 125')).browser.name, 'unknown');
  assert.equal(parseUserAgent('Mozilla/5.0 (Windows NT 10.0; rv:11.0) Trident/7.0').browser.name, 'unknown', 'Trident without a version before rv: is not IE');
  assert.equal(parseUserAgent('Mozilla/5.0 (Linux; Android 13; wv Chrome/124.0 Mobile').browser.name, 'Chrome', 'wv without a closing bracket is not a WebView');
  assert.equal(parseUserAgent(WRAP('Version/17 Gecko Safari')).browser.name, 'unknown', 'Safari needs "Safari/"');
});

test('a bare engine still gets a name when the rules cannot say more', () => {
  const g = parseUserAgent('Mozilla/5.0 (X11; Linux x86_64; rv:109.0.1) Gecko/20100101');
  assert.deepEqual(g.browser, { name: 'Gecko browser', version: '109.0.1', major: 109, engine: 'Gecko' });
  assert.equal(parseUserAgent('Mozilla/5.0 (X11; rv:109.0) Gecko/x').browser.name, 'unknown', 'Gecko/ needs a digit');
  assert.equal(parseUserAgent('Mozilla/5.0 (X11; Linux) Gecko/20100101').browser.name, 'unknown', 'no rv: no version');
  assert.equal(parseUserAgent('Mozilla/5.0 (X11; Linux; rv:109.0)').browser.name, 'unknown', 'rv: without Gecko/ is nothing');
  const wk = (device: string, safari = '') => `Mozilla/5.0 (${device}; CPU OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148${safari}`;
  for (const d of ['iPhone', 'iPad', 'iPod']) assert.deepEqual(parseUserAgent(wk(d)).browser, { name: 'WebKit WebView', version: null, major: null, engine: 'WebKit' }, d);
  assert.equal(parseUserAgent(wk('iPhone', ' Safari/604.1')).browser.name, 'unknown', 'a Safari token means it is not a bare view');
  assert.equal(parseUserAgent(wk('iPhone').replace('AppleWebKit/605.1.15', 'Applesauce')).browser.name, 'unknown');
  assert.equal(parseUserAgent(wk('Macintosh')).browser.name, 'unknown');
});

// ---------------------------------------------------------------- systems

test('Windows versions come from the NT number, and an unknown number is passed through', () => {
  const nt = (v: string) => parseUserAgent(`Mozilla/5.0 (Windows NT ${v}; Win64; x64)`).os;
  for (const [v, name] of [['10.0', '10'], ['6.3', '8.1'], ['6.2', '8'], ['6.1', '7'], ['6.0', 'Vista'], ['5.2', 'XP'], ['5.1', 'XP'], ['5.0', '2000'], ['4.0', '4.0'], ['11.0', '11.0']] as const) {
    assert.deepEqual(nt(v), { name: 'Windows', version: name }, `NT ${v}`);
  }
  assert.deepEqual(parseUserAgent('Mozilla/5.0 (Windows NT 10; x)').os, { name: 'unknown', version: null }, 'NT needs major.minor');
});

test('every system rule names the system and its version', () => {
  const os = (ua: string) => parseUserAgent(ua).os;
  assert.deepEqual(os('Mozilla/5.0 (compatible; MSIE 10.0; Windows Phone OS 7.5; Trident/3.1; IEMobile/9.0)'), { name: 'Windows Phone', version: '7.5' });
  assert.deepEqual(os('Mozilla/5.0 (Windows Phone 10.0; Android 6.0.1; Microsoft; Lumia 950) Mobile Safari/537.36 Edge/15.15254'), { name: 'Windows Phone', version: '10.0' });
  assert.deepEqual(os('Mozilla/5.0 (iPhone; CPU iPhone OS 12_5_7 like Mac OS X) AppleWebKit/605.1.15'), { name: 'iOS', version: '12.5.7' });
  assert.deepEqual(os('Mozilla/5.0 (iPod touch; CPU iPhone OS 15 like Mac OS X)'), { name: 'iOS', version: '15' });
  assert.deepEqual(os('Mozilla/5.0 (iPad; CPU OS 13_6_1 like Mac OS X) AppleWebKit/605.1.15'), { name: 'iOS', version: '13.6.1' });
  assert.deepEqual(os('Mozilla/5.0 (Linux; Android 9.1.2; X) Mobile'), { name: 'Android', version: '9.1.2' });
  assert.deepEqual(os('Dalvik/2.1.0 (Linux; U; Android/11; X)'), { name: 'Android', version: '11' });
  assert.deepEqual(os('Mozilla/5.0 (Linux; Android; X) Mobile'), { name: 'Android', version: null });
  assert.deepEqual(os('Mozilla/5.0 (X11; CrOS aarch64 15117.111.0) AppleWebKit/537.36'), { name: 'ChromeOS', version: '15117.111.0' });
  assert.deepEqual(os('Mozilla/5.0 (Macintosh; Intel Mac OS X 14_4_1) AppleWebKit/605.1.15'), { name: 'macOS', version: '14.4.1' });
  assert.deepEqual(os('Mozilla/5.0 (Macintosh; Intel Mac OS X 10.6.8; rv:5.0) Gecko/20100101'), { name: 'macOS', version: '10.6.8' });
  assert.deepEqual(os('Mozilla/5.0 (Macintosh; Intel Mac OS X 13) AppleWebKit/605.1.15'), { name: 'macOS', version: '13' });
  assert.deepEqual(os('Mozilla/5.0 (SMART-TV; Linux; Tizen 6.5) AppleWebKit/537.36'), { name: 'Tizen', version: '6.5' });
  assert.deepEqual(os('Mozilla/5.0 (Linux; Tizen/5.0; X) AppleWebKit/537.36'), { name: 'Tizen', version: '5.0' });
  assert.deepEqual(os('Mozilla/5.0 (Mobile; Nokia 8110 4G; rv:48.0) Gecko/48.0 Firefox/48.0 KAIOS/2.5.4'.replace('KAIOS', 'KaiOS')), { name: 'KaiOS', version: '2.5.4' });
  for (const w of ['Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36', 'Mozilla/5.0 (webOS/1.4.5; U; en-US) AppleWebKit/532.2', 'Mozilla/5.0 (Linux; webOS 2.0) AppleWebKit/537.36']) assert.deepEqual(os(w), { name: 'webOS', version: null }, w);
  assert.deepEqual(os('Mozilla/5.0 (PlayStation; PlayStation 5/2.26) AppleWebKit/605.1.15'), { name: 'PlayStation', version: null });
  assert.deepEqual(os('Mozilla/5.0 (PlayStation 4 11.00) AppleWebKit/605.1.15'), { name: 'PlayStation', version: null });
  assert.deepEqual(os('Mozilla/5.0 (Windows NT 10.0; Win64; x64; Xbox; Xbox One) AppleWebKit/537.36 Edge/44'), { name: 'Windows', version: '10' }, 'a Windows token ahead of Xbox wins, as the table says');
  assert.deepEqual(os('Mozilla/5.0 (Xbox; Xbox One) AppleWebKit/537.36'), { name: 'Xbox', version: null });
  for (const l of ['Linux x86_64', 'X11; U', 'Ubuntu', 'Fedora', 'Debian']) assert.deepEqual(os(`Mozilla/5.0 (${l}) Gecko`), { name: 'Linux', version: null }, l);
  assert.deepEqual(os('Mozilla/5.0 (Linuxish)'), { name: 'unknown', version: null });
  assert.deepEqual(os('Mozilla/5.0 (Androidish)'), { name: 'unknown', version: null });
  assert.deepEqual(os('Mozilla/5.0 (Xboxes)'), { name: 'unknown', version: null });
});

// ---------------------------------------------------------------- bots

const BOT_ROWS: readonly [string, string, string][] = [
  ['Googlebot', 'search', 'Googlebot/2.1 (+http://www.google.com/bot.html)'],
  ['Googlebot', 'search', 'Googlebot-Image/1.0'],
  ['Googlebot', 'search', 'Mozilla/5.0 (compatible; Googlebot-News)'],
  ['Google-InspectionTool', 'search', 'Mozilla/5.0 (compatible; Google-InspectionTool/1.0)'],
  ['AdsBot-Google', 'search', 'AdsBot-Google (+http://www.google.com/adsbot.html)'],
  ['AdsBot-Google', 'search', 'Mozilla/5.0 (Linux; Android 7.0) AdsBot-Google-Mobile'],
  ['bingbot', 'search', 'Mozilla/5.0 (compatible; bingbot/2.0)'],
  ['bingbot', 'search', 'Mozilla/5.0 (compatible; BingBot/2.0)'],
  ['bingbot', 'search', 'Mozilla/5.0 BingPreview/1.0b'],
  ['Yahoo Slurp', 'search', 'Mozilla/5.0 (compatible; Yahoo! Slurp; http://help.yahoo.com/help/us/ysearch/slurp)'],
  ['DuckDuckBot', 'search', 'DuckDuckBot/1.1; (+http://duckduckgo.com/duckduckbot.html)'],
  ['Baiduspider', 'search', 'Mozilla/5.0 (compatible; Baiduspider/2.0; +http://www.baidu.com/search/spider.html)'],
  ['YandexBot', 'search', 'Mozilla/5.0 (compatible; YandexBot/3.0; +http://yandex.com/bots)'],
  ['YandexBot', 'search', 'Mozilla/5.0 (compatible; YandexImages/3.0)'],
  ['YandexBot', 'search', 'Mozilla/5.0 (compatible; YandexMetrika/2.0)'],
  ['Applebot', 'search', 'Mozilla/5.0 (Macintosh) Version/17.4 Safari/605.1.15 (Applebot/0.1; +http://www.apple.com/go/applebot)'],
  ['GPTBot', 'ai', 'Mozilla/5.0 AppleWebKit/537.36 (compatible; GPTBot/1.1)'],
  ['GPTBot', 'ai', 'Mozilla/5.0 AppleWebKit/537.36 (compatible; OAI-SearchBot/1.0)'],
  ['GPTBot', 'ai', 'Mozilla/5.0 AppleWebKit/537.36 (compatible; ChatGPT-User/1.0)'],
  ['ClaudeBot', 'ai', 'Mozilla/5.0 (compatible; ClaudeBot/1.0)'],
  ['ClaudeBot', 'ai', 'Mozilla/5.0 (compatible; Claude-Web/1.0)'],
  ['ClaudeBot', 'ai', 'Mozilla/5.0 (compatible; anthropic-ai)'],
  ['PerplexityBot', 'ai', 'Mozilla/5.0 (compatible; PerplexityBot/1.0)'],
  ['PerplexityBot', 'ai', 'Mozilla/5.0 (compatible; Perplexity-User/1.0)'],
  ['CCBot', 'ai', 'CCBot/2.0 (https://commoncrawl.org/faq/)'],
  ['Bytespider', 'ai', 'Mozilla/5.0 (Linux; Android 5.0) Mobile Safari/537.36 (compatible; Bytespider; spider-feedback@bytedance.com)'],
  ['Google-Extended', 'ai', 'Mozilla/5.0 (compatible; Google-Extended)'],
  ['facebookexternalhit', 'social', 'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)'],
  ['facebookexternalhit', 'social', 'Facebot'],
  ['Twitterbot', 'social', 'Twitterbot/1.0'],
  ['LinkedInBot', 'social', 'LinkedInBot/1.0 (compatible; Mozilla/5.0)'],
  ['Slackbot', 'social', 'Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)'],
  ['Slackbot', 'social', 'Slack-ImgProxy (+https://api.slack.com/robots)'],
  ['Discordbot', 'social', 'Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)'],
  ['WhatsApp', 'social', 'WhatsApp/2.23.20.0 A'],
  ['TelegramBot', 'social', 'TelegramBot (like TwitterBot)'],
  ['AhrefsBot', 'seo', 'Mozilla/5.0 (compatible; AhrefsBot/7.0)'],
  ['AhrefsBot', 'seo', 'Mozilla/5.0 (compatible; AhrefsSiteAudit/6.1)'],
  ['SemrushBot', 'seo', 'Mozilla/5.0 (compatible; SemrushBot/7~bl)'],
  ['MJ12bot', 'seo', 'Mozilla/5.0 (compatible; MJ12bot/v1.4.8)'],
  ['DotBot', 'seo', 'Mozilla/5.0 (compatible; DotBot/1.2)'],
  ['Screaming Frog', 'seo', 'Screaming Frog SEO Spider/19.0'],
  ['UptimeRobot', 'monitor', 'Mozilla/5.0 (compatible; UptimeRobot/2.0)'],
  ['Pingdom', 'monitor', 'Pingdom.com_bot_version_1.4_(http://www.pingdom.com/)'],
  ['Uptime Kuma', 'monitor', 'Uptime-Kuma/1.23.11'],
  ['Lighthouse', 'monitor', 'Mozilla/5.0 (X11) Chrome/124.0 Safari/537.36 Chrome-Lighthouse'],
  ['HeadlessChrome', 'headless', 'Mozilla/5.0 (X11; Linux x86_64) HeadlessChrome/124.0.0.0 Safari/537.36'],
  ['PhantomJS', 'headless', 'Mozilla/5.0 (Unknown; Linux x86_64) AppleWebKit/538.1 (KHTML, like Gecko) PhantomJS/2.1.1 Safari/538.1'],
  ['Puppeteer', 'headless', 'Mozilla/5.0 Puppeteer'],
  ['curl', 'library', 'curl/8.4.0'],
  ['Wget', 'library', 'Wget/1.21.4'],
  ['python-requests', 'library', 'python-requests/2.31.0'],
  ['python-urllib', 'library', 'Python-urllib/3.11'],
  ['aiohttp', 'library', 'Python/3.11 aiohttp/3.9.1'],
  ['Go-http-client', 'library', 'Go-http-client/1.1'],
  ['okhttp', 'library', 'okhttp/4.12.0'],
  ['Java', 'library', 'Java/17.0.1'],
  ['Apache-HttpClient', 'library', 'Apache-HttpClient/4.5.14 (Java/17)'],
  ['node-fetch', 'library', 'node-fetch/1.0 (+https://github.com/bitinn/node-fetch)'],
  ['node-fetch', 'library', 'undici'],
  ['node-fetch', 'library', 'axios/1.6.8'],
  ['libwww-perl', 'library', 'libwww-perl/6.72'],
  ['Scrapy', 'library', 'Scrapy/2.11.0 (+https://scrapy.org)'],
  ['Scrapy', 'library', 'Mozilla/5.0 Scrapy/2.11.0'],
];

test('every declared robot is named with its kind', () => {
  for (const [name, kind, ua] of BOT_ROWS) assert.deepEqual(detectBot(ua), { name, kind }, ua);
  assert.deepEqual(parseUserAgent('curl/8.4.0').device, { type: 'bot', vendor: null, model: null });
});

test('library names count only at the start of the string, and look-alikes are people', () => {
  for (const ua of ['Mozilla/5.0 (X11) curl/8.4.0', 'Mozilla/5.0 Wget/1.21', 'x python-requests/2.31', 'Mozilla/5.0 Python-urllib/3.11', 'Mozilla/5.0 Go-http-client/1.1', 'Mozilla/5.0 okhttp/4.12', 'Mozilla/5.0 Java/17.0', 'Mozilla/5.0 Apache-HttpClient/4.5', 'Mozilla/5.0 libwww-perl/6.7', 'Mozilla/5.0 WhatsApp/2.23', 'Mozilla/5.0 Python/3.11 aiohttp/3.9', 'Mozilla/5.0 axios/1.6', 'Mozilla/5.0 undici/1']) {
    assert.equal(detectBot(ua), null, ua);
  }
  assert.equal(detectBot('Java/x'), null, 'Java needs a version digit');
  assert.equal(detectBot('Python/3.11 aiohttp'), null);
  assert.equal(detectBot('Python/ aiohttp/3'), null);
  assert.equal(detectBot('axiosity/1'), null);
  assert.equal(detectBot('Mozilla/5.0 (Windows NT 10.0) Chrome/124.0 Safari/537.36 Googlebots'), null);
  assert.equal(detectBot('Mozilla/5.0 Googlebotx'), null, 'bot tokens end on a word boundary');
  assert.equal(detectBot('Mozilla/5.0 Slackbotx Slack-ImgProxyx DiscordbotX'), null);
});

test('unnamed robots are caught by shape, and people with bot-like words are not', () => {
  for (const ua of ['Mozilla/5.0 (compatible; PetalBot;+https://webmaster.petalsearch.com/site/petalbot)', 'DataForSeoBot/1.0', 'Mozilla/5.0 (compatible; BLEXBot/1.0)', 'acme-bot/1.0', 'linkdexbot/2.2', 'SomeCrawler', 'FooSpider/2', 'MyScraper', 'x-fetcher/3', 'A crawl B', 'A SPIDER B', 'Mozilla/5.0 (compatible; MyCrawler/1.0)']) {
    assert.deepEqual(detectBot(ua), { name: 'unidentified crawler', kind: 'crawler' }, ua);
  }
  for (const ua of ['Mozilla/5.0 (Linux; Android 12; CUBOT P40) AppleWebKit/537.36 Chrome/124.0 Mobile Safari/537.36', 'Mozilla/5.0 (Linux; Android 12; Cubot_X30) Mobile', 'Mozilla/5.0 Robotics Lab', 'Mozilla/5.0 Talbot', 'Mozilla/5.0 Spiders', 'Mozilla/5.0 (X11) bots']) {
    assert.equal(detectBot(ua), null, ua);
  }
});

// ---------------------------------------------------------------- devices

test('known vendors are told from the model string', () => {
  const dev = (model: string) => parseUserAgent(`Mozilla/5.0 (Linux; Android 13; ${model}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36`).device;
  const rows: readonly [string, string | null, string][] = [
    ['SM-G991B', 'Samsung', 'SM-G991B'], ['GT-I9300', 'Samsung', 'GT-I9300'], ['SAMSUNG SM-A546B', 'Samsung', 'SM-A546B'], ['samsung sm-a546b', 'Samsung', 'sm-a546b'],
    ['Pixel 8 Pro', 'Google', 'Pixel 8 Pro'], ['Pixelate', null, 'Pixelate'],
    ['Redmi Note 11', 'Xiaomi', 'Redmi Note 11'], ['Mi 11', 'Xiaomi', 'Mi 11'], ['M2007J3SY', 'Xiaomi', 'M2007J3SY'], ['POCO F3', 'Xiaomi', 'POCO F3'], ['2201123G', 'Xiaomi', '2201123G'],
    ['HUAWEI P40', 'Huawei', 'HUAWEI P40'], ['HONOR 50', 'Huawei', 'HONOR 50'], ['ELE-L29', 'Huawei', 'ELE-L29'],
    ['moto g power', 'Motorola', 'moto g power'], ['XT2113-3', 'Motorola', 'XT2113-3'],
    ['OnePlus 9', 'OnePlus', 'OnePlus 9'], ['LE2113', 'OnePlus', 'LE2113'], ['LE21134', null, 'LE21134'],
    ['CPH2145', 'OPPO', 'CPH2145'], ['RMX3085', 'OPPO', 'RMX3085'],
    ['Kindle Fire', 'Amazon', 'Kindle Fire'], ['KFTT', 'Amazon', 'KFTT'], ['AFTMM', 'Amazon', 'AFTMM'],
    ['Nexus 5X', null, 'Nexus 5X'],
  ];
  for (const [raw, vendor, model] of rows) assert.deepEqual([dev(raw).vendor, dev(raw).model], [vendor, model], raw);
});

test('the Android model is read between the version and the closing bracket, never the filler', () => {
  const dev = (inner: string) => parseUserAgent(`Mozilla/5.0 (Linux; Android 13; ${inner}) AppleWebKit/537.36 Chrome/124.0.0.0 Mobile Safari/537.36`).device;
  assert.equal(dev('Pixel 7 Build/TQ3A.230901.001').model, 'Pixel 7');
  assert.equal(dev('Pixel 7 Build/TQ3A.230901.001; wv').model, 'Pixel 7');
  assert.equal(dev('  Pixel 7  ').model, 'Pixel 7');
  assert.equal(dev('Pixel 7;').model, 'Pixel 7');
  assert.equal(dev('K').model, null);
  assert.equal(dev('Mobile').model, null);
  assert.equal(dev('wv').model, null);
  assert.equal(dev('WV').model, null);
  assert.equal(dev('').model, null);
  assert.equal(dev('Build/X').model, null);
  assert.equal(dev('Kx').model, 'Kx');
  assert.equal(dev('Mobilex').model, 'Mobilex');
  assert.equal(dev('wvx').model, 'wvx');
  assert.equal(parseUserAgent('Mozilla/5.0 (Linux; Android 12 SM-G991B)').device.model, null, 'a model needs the semicolon after the version');
  assert.equal(parseUserAgent('Mozilla/5.0 (Linux; U; Android 4.4.2; en-us; SM-T530 Build/KOT49H) Safari').device.model, 'en-us');
  assert.deepEqual(parseUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)').device, { type: 'desktop', vendor: 'Apple', model: null });
  assert.deepEqual(parseUserAgent('Mozilla/5.0 (iPod touch; CPU iPhone OS 15 like Mac OS X) iPod').device, { type: 'mobile', vendor: 'Apple', model: 'iPod' });
  assert.deepEqual(parseUserAgent('Mozilla/5.0 (X11; Linux x86_64) Android').device.model, null);
});

test('the device class: console, tv, wearable, tablet, mobile, desktop, unknown', () => {
  const type = (ua: string) => parseUserAgent(ua).device.type;
  for (const ua of ['Mozilla/5.0 (Nintendo Switch; WifiWebAuthApplet) AppleWebKit/609.4', 'Mozilla/5.0 (PlayStation 4 11.00)', 'Mozilla/5.0 (Windows NT 10.0; Xbox; Xbox One) Edge/44']) assert.equal(type(ua), 'console', ua);
  for (const t of ['SmartTV', 'SMART-TV', 'HbbTV/1.5.1', 'Web0S', 'webOS', 'AppleTV/11', 'Roku/DVP-9.10', 'CrKey/1.56', 'GoogleTV', 'Android TV', 'BRAVIA 4K', 'AFTMM Build/NS']) assert.equal(type(`Mozilla/5.0 (Linux; ${t}) AppleWebKit/537.36`), 'tv', t);
  assert.equal(type('Mozilla/5.0 (Linux; Tizen 5.0; SAMSUNG; Foo TV) Safari/537.36'), 'tv');
  assert.equal(type('Mozilla/5.0 (Linux; Tizen 5.0) Safari/537.36 TV Safari/537.36'), 'tv', 'a TV token ahead of Safari');
  assert.equal(type('Mozilla/5.0 (Linux; Tizen 5.0; Phone) AppleWebKit'), 'desktop', 'Tizen without TV is not a TV');
  assert.equal(type('Mozilla/5.0 (Linux; Tizen 5.0) TV'), 'desktop', 'TV with no Safari after it, outside Tizen rule');
  for (const t of ['Watch', 'Wear OS', 'SM-R800']) assert.equal(type(`Mozilla/5.0 (Linux; Android 12; ${t}) Mobile`), 'wearable', t);
  for (const t of ['iPad', 'Tablet', 'Kindle', 'Silk', 'PlayBook']) assert.equal(type(`Mozilla/5.0 (X11; ${t}) AppleWebKit/537.36`), 'tablet', t);
  assert.equal(type('Mozilla/5.0 (Linux; Android 12; X) Mobile Safari'), 'mobile');
  assert.equal(type('Mozilla/5.0 (Linux; Android 12; X) Safari'), 'tablet');
  assert.equal(type('Mozilla/5.0 (Linux; Android 12; X) Mobilex Safari'), 'tablet');
  for (const t of ['iPhone', 'iPod', 'Windows Phone 8.1', 'KaiOS/2.5', 'Opera Mini/7.5', 'IEMobile/11']) assert.equal(type(`Mozilla/5.0 (${t}) Gecko`), 'mobile', t);
  assert.equal(type('Mozilla/5.0 (X11; Linux) Mobile Safari'), 'mobile');
  assert.equal(type('Mozilla/5.0 (X11; Linux) Gecko'), 'desktop');
  assert.equal(type('Foo/1.0'), 'unknown');
  assert.equal(type('Mozilla/5.0 (X11; Linux) Watchful'), 'desktop');
  assert.equal(type('Mozilla/5.0 (X11; Linux) Tabletop'), 'desktop');
  assert.equal(type('Mozilla/5.0 (X11; Linux) TVs'), 'desktop');
  assert.equal(type('Mozilla/5.0 (X11; Linux) Xboxes'), 'desktop');
});

test('a Windows Phone that claims to be an iPhone is not Apple', () => {
  const ua = 'Mozilla/5.0 (Mobile; Windows Phone 8.1; Android 4.0; ARM; Trident/7.0; Touch; rv:11.0; IEMobile/11.0; NOKIA; Lumia 930) like iPhone OS 7_0_3 Mac OS X AppleWebKit/537 (KHTML, like Gecko) Mobile Safari/537';
  const p = parseUserAgent(ua);
  assert.equal(p.os.name, 'Windows Phone');
  assert.deepEqual(p.device, { type: 'mobile', vendor: null, model: null });
});

// ---------------------------------------------------------------- hostile input

test('input is cut at exactly 2048 characters', () => {
  const at = (n: number) => `Mozilla/5.0 ${'x'.repeat(n - 'Mozilla/5.0 '.length)}`;
  assert.equal(parseUserAgent(at(2048)).truncated, false);
  assert.equal(parseUserAgent(at(2049)).truncated, true);
  const edge = (pad: number) => `${'x'.repeat(2048 - 'Googlebot'.length - 1 + pad)} Googlebot/2.1`;
  assert.equal(edge(0).indexOf('Googlebot') + 'Googlebot'.length, 2048);
  assert.deepEqual(parseUserAgent(edge(0)).bot, { name: 'Googlebot', kind: 'search' }, 'a name that ends on the last character kept is read');
  assert.equal(parseUserAgent(edge(1)).bot, null, 'one character further, the name is cut short and not read');
  assert.equal(parseUserAgent(edge(1)).truncated, true);
  assert.equal(MAX_UA_LENGTH, 2048);
});

test('no crafted string makes any rule slow, at the cap or well past it', () => {
  const shapes = [
    `Mozilla/5.0 (Linux; Android 14; ${' '.repeat(5000)}`,
    `Android 14; ${' '.repeat(2040)}`,
    `Android 1; ${'a '.repeat(1000)}`,
    `Android 1; a${' Build/'.repeat(290)}`,
    'Android 1;'.repeat(300),
    `Android 1; ${'\t'.repeat(2030)}x`,
    ' '.repeat(5000),
    'Version/1 '.repeat(500),
    '; wv) '.repeat(500),
    'iPhone '.repeat(400),
    'TV '.repeat(900),
    'Tizen '.repeat(400),
    `${'1.'.repeat(1000)}x`,
    `Chrome/${'1.'.repeat(1000)}`,
    `MSIE ${'9.'.repeat(1000)}`,
    `Trident/${'7.'.repeat(500)} rv:`,
    `Mac OS X ${'1_'.repeat(1000)}`,
    'Instagram '.repeat(200),
    'CrOS '.repeat(400),
    `${'a'.repeat(2040)} bot`,
  ];
  for (const s of shapes) {
    const t = Date.now();
    parse(s, { 'sec-ch-ua': s, 'sec-ch-ua-platform': s, 'sec-ch-ua-model': s });
    assert.ok(Date.now() - t < 200, `${s.slice(0, 40)}... took ${Date.now() - t} ms`);
  }
});

// ---------------------------------------------------------------- client hints

test('a structured-field string is printable ASCII, with only \\" and \\\\ escaped', () => {
  assert.equal(sfString('"a\\\\b"'), 'a\\b');
  assert.equal(sfString('"a\\"b"'), 'a"b');
  assert.equal(sfString('"a\\nb"'), null);
  assert.equal(sfString('"a\\'), null);
  assert.equal(sfString('"abc'), null);
  assert.equal(sfString('""'), '');
  assert.equal(sfString('  "x"  '), 'x');
  assert.equal(sfString('"x"y'), null);
  assert.equal(sfString('"x" '), 'x');
  assert.equal(sfString(' '), null);
  assert.equal(sfString(undefined), null);
  assert.equal(sfString('"a\u0000b"'), null, 'control codes are not string characters');
  assert.equal(sfString('"a\u001fb"'), null);
  assert.equal(sfString('"a\u007fb"'), null);
  assert.equal(sfString('"aéb"'), null, 'non-ASCII is not string characters');
  assert.equal(sfString('" ~ "'), ' ~ ', 'space and tilde are the ends of the printable range');
  assert.equal(sfBoolean(' ?1 '), true);
  assert.equal(sfBoolean(' ?0'), false);
  assert.equal(sfBoolean(undefined), null);
  assert.equal(sfBoolean('?2'), null);
  assert.equal(sfBoolean(''), null);
});

test('brand lists: every member shape', () => {
  assert.deepEqual(parseBrands('"A";v="1"'), [{ brand: 'A', version: '1' }]);
  assert.deepEqual(parseBrands('  ,, "A";v="1" , ,"B";v="2"'), [{ brand: 'A', version: '1' }, { brand: 'B', version: '2' }]);
  assert.deepEqual(parseBrands('"A"'), [{ brand: 'A', version: '' }]);
  assert.deepEqual(parseBrands('"A", "B"'), [{ brand: 'A', version: '' }, { brand: 'B', version: '' }]);
  assert.deepEqual(parseBrands('"A" ;v="1"'), [{ brand: 'A', version: '1' }]);
  assert.deepEqual(parseBrands('"A";  v="3"'), [{ brand: 'A', version: '3' }]);
  assert.deepEqual(parseBrands('"A";x=1;v="2"'), [{ brand: 'A', version: '2' }]);
  assert.deepEqual(parseBrands('"A";v=2'), [{ brand: 'A', version: '' }]);
  assert.deepEqual(parseBrands('"A";v="1";v="2"'), [{ brand: 'A', version: '2' }]);
  assert.deepEqual(parseBrands('"A";v="1";q=v="2"'), [{ brand: 'A', version: '1' }]);
  assert.deepEqual(parseBrands('"A" junk, "B";v="2"'), [{ brand: 'B', version: '2' }]);
  assert.deepEqual(parseBrands('"A" junk'), []);
  assert.deepEqual(parseBrands('junk'), []);
  assert.deepEqual(parseBrands('junk, junk2'), []);
  assert.deepEqual(parseBrands('junk,"B";v="2"'), [{ brand: 'B', version: '2' }]);
  assert.deepEqual(parseBrands('"A";v="1\\'), [{ brand: 'A', version: '' }], 'a version that never closes is no version');
  assert.deepEqual(parseBrands(''), []);
  assert.deepEqual(parseBrands('"A";v="1"\u0000'), [{ brand: 'A', version: '1' }]);
  assert.deepEqual(parseBrands('"A\u0000";v="1", "B";v="2"'), [{ brand: 'B', version: '2' }], 'a brand with a control code is dropped');
  const exact = `"A";v="${'1'.repeat(1024 - '"A";v=""'.length)}"`;
  assert.equal(exact.length, 1024);
  assert.deepEqual(parseBrands(exact).map((b) => b.brand), [], 'a version longer than a real one is dropped');
  const exactOk = `${'"A";v="1", '.repeat(92)}"A";v="1"`;
  assert.ok(exactOk.length <= 1024 && exactOk.length > 1000);
  assert.equal(parseBrands(exactOk).length, 93);
  assert.deepEqual(parseBrands(`${exactOk}${' '.repeat(1025 - exactOk.length)}`), [], 'over 1024 characters is not read');
  assert.equal(parseBrands(`${'"A";v="1", '.repeat(80)}"A";v="1"`.padEnd(1024)).length, 81, 'exactly 1024 characters is read');
  assert.deepEqual(parseBrands(`"${'b'.repeat(64)}";v="${'9'.repeat(64)}"`), [{ brand: 'b'.repeat(64), version: '9'.repeat(64) }]);
  assert.deepEqual(parseBrands(`"${'b'.repeat(65)}";v="1"`), []);
  assert.deepEqual(parseBrands(`"b";v="${'9'.repeat(65)}"`), []);
});

test('the GREASE entry is every shape of "Not a brand", and the engine is the last resort', () => {
  const real = (list: string) => pickBrand(parseBrands(list))?.brand ?? null;
  for (const g of ['Not A;Brand', 'Not/A)Brand', 'Not(A:Brand', 'Not_A Brand', 'Not-A.Brand', ' Not  A  Brand', 'NOT A BRAND', 'Not)A;Brand', 'Not;A', 'Not(A', 'Not)A']) {
    assert.equal(real(`"${g}";v="8", "Foo";v="1"`), 'Foo', g);
  }
  assert.equal(real('"Notion";v="1"'), 'Notion');
  assert.equal(real('"Nota";v="1"'), 'Nota');
  assert.equal(real('"Not a Browser";v="1"'), 'Not a Browser');
  assert.equal(real('"Noticeable Brand";v="1"'), 'Noticeable Brand');
  assert.equal(real('" ";v="1", "Foo";v="1"'), 'Foo', 'a blank brand is no brand');
  assert.equal(real('"";v="1", "Foo";v="1"'), 'Foo');
  assert.equal(real('"Chromium";v="1", "Foo";v="1"'), 'Foo');
  assert.equal(real('"CHROMIUM";v="1", "Foo";v="1"'), 'Foo');
  assert.equal(real('"Foo";v="1", "Chromium";v="1"'), 'Foo');
  assert.equal(real('"Chromium";v="1"'), 'Chromium');
  assert.equal(real('"Chromium";v="1", "chromium";v="2"'), 'Chromium');
  assert.equal(real('"Not A Brand";v="1"'), null);
  assert.equal(pickBrand([]), null);
});

test('hints name the browser, with the right display name for each brand', () => {
  const name = (brand: string) => parse(UA.chromeWin, { 'sec-ch-ua': `"${brand}";v="124"` }).browser.name;
  for (const [brand, shown] of [['Google Chrome', 'Chrome'], ['GOOGLE CHROME', 'Chrome'], ['Microsoft Edge', 'Edge'], ['Opera', 'Opera'], ['Brave', 'Brave'], ['Samsung Internet', 'Samsung Internet'], ['Vivaldi', 'Vivaldi'], ['Android WebView', 'Android WebView'], ['Whale', 'Whale']] as const) {
    assert.equal(name(brand), shown, brand);
  }
  assert.equal(name('constructor'), 'constructor', 'a brand called like an object property is just a name');
  assert.equal(name('__proto__'), '__proto__');
  assert.equal(name('toString'), 'toString');
  assert.equal(typeof name('hasOwnProperty'), 'string');
  const p = parse(UA.chromeWin, { 'sec-ch-ua': '"Google Chrome";v="125", "Chromium";v="125"' });
  assert.deepEqual(p.browser, { name: 'Chrome', version: '125', major: 125, engine: 'Blink' });
  assert.deepEqual(p.fromHints, ['browser']);
});

test('the full version list outranks the short one, and an empty one falls back to it', () => {
  const p = parse(UA.chromeWin, { 'sec-ch-ua': '"Brave";v="124"', 'sec-ch-ua-full-version-list': '"Brave";v="124.0.1.2"' });
  assert.equal(p.browser.version, '124.0.1.2');
  const q = parse(UA.chromeWin, { 'sec-ch-ua': '"Brave";v="124"', 'sec-ch-ua-full-version-list': 'junk' });
  assert.equal(q.browser.version, '124');
  const r = parse(UA.chromeWin, { 'sec-ch-ua': '"Brave"' });
  assert.deepEqual(r.browser, { name: 'Brave', version: null, major: null, engine: 'Blink' }, 'no version is null, not NaN or empty');
  assert.equal(parse(UA.chromeWin, { 'sec-ch-ua': '"Brave";v="abc"' }).browser.major, null, 'a version with no number has no major');
  assert.equal(parse(UA.chromeWin, { 'sec-ch-ua': '"Brave";v="124abc"' }).browser.major, 124);
});

test('Chromium alone never hides the named browser the string already shows', () => {
  const chromium = { 'sec-ch-ua': '"Chromium";v="124", "Not-A.Brand";v="99"', 'sec-ch-ua-full-version-list': '"Chromium";v="124.0.6367.82"' };
  const e = parse(UA.edge, chromium);
  assert.deepEqual([e.browser.name, e.browser.version, e.fromHints], ['Edge', '124.0.2478.67', []], 'only Chrome takes the fuller version');
  const c = parse(UA.chromeWin, chromium);
  assert.deepEqual([c.browser.name, c.browser.version, c.browser.major, c.browser.engine, c.fromHints], ['Chrome', '124.0.6367.82', 124, 'Blink', []]);
  assert.equal(parse(UA.chromeWin, { 'sec-ch-ua': '"Chromium"' }).browser.version, '124.0.0.0', 'no hint version leaves the string version');
  const u = parse('Mozilla/5.0', chromium);
  assert.deepEqual([u.browser.name, u.browser.engine, u.fromHints], ['Chromium', 'Blink', ['browser']], 'nothing known: Chromium is the answer');
  const f = parse(UA.firefoxWin, chromium);
  assert.deepEqual([f.browser.name, f.browser.engine], ['Chromium', 'Gecko'], 'a Gecko string with Chromium hints is told so, engine from the string');
});

test('platform hints: names, versions, and the Windows 11 rule', () => {
  const os = (hints: Record<string, string>, ua = UA.chromeWin) => parse(ua, hints).os;
  for (const [given, shown] of [['Windows', 'Windows'], ['macOS', 'macOS'], ['Android', 'Android'], ['Chrome OS', 'ChromeOS'], ['ChromeOS', 'ChromeOS'], ['Linux', 'Linux'], ['iOS', 'iOS'], ['WINDOWS', 'Windows'], ['Fuchsia', 'Fuchsia']]) {
    assert.equal(os({ 'sec-ch-ua-platform': `"${given}"` }).name, shown, given);
  }
  for (const key of ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf']) {
    const o = os({ 'sec-ch-ua-platform': `"${key}"` });
    assert.equal(typeof o.name, 'string', key);
    assert.equal(o.name, key);
  }
  const pv = (v: string, name = 'Windows') => os({ 'sec-ch-ua-platform': `"${name}"`, 'sec-ch-ua-platform-version': `"${v}"` }).version;
  assert.equal(pv('13.0.0'), '11');
  assert.equal(pv('15.0.0'), '11');
  assert.equal(pv('12.9.9'), '10');
  assert.equal(pv('1.0.0'), '10');
  assert.equal(pv('0.0.0'), '10');
  assert.equal(pv('abc'), '10');
  assert.equal(pv('14.0.0', 'macOS'), '14.0.0');
  assert.equal(pv('1'.repeat(32), 'Android'), '1'.repeat(32));
  assert.equal(pv('1'.repeat(33), 'Android'), null, 'a platform version longer than any real one is dropped');
  assert.equal(pv('', 'Android'), null);
  assert.equal(os({ 'sec-ch-ua-platform': '"Windows"' }).version, '10', 'no platform version: the string answers');
  assert.equal(os({ 'sec-ch-ua-platform': '"Windows"' }, 'Mozilla/5.0 (Windows NT 6.1)').version, '7');
  assert.equal(os({ 'sec-ch-ua-platform': '"Windows"' }, UA.safariMac).version, null);
  assert.equal(os({ 'sec-ch-ua-platform': '"Android"' }).version, null);
  assert.deepEqual(os({ 'sec-ch-ua-platform': '"Windows"', 'sec-ch-ua-platform-version': 'unquoted' }).version, '10');
  assert.equal(os({ 'sec-ch-ua-platform': `"${'A'.repeat(64)}"` }).name, 'A'.repeat(64));
  assert.equal(os({ 'sec-ch-ua-platform': `"${'A'.repeat(65)}"` }).name, 'Windows', 'a platform name longer than any real one is ignored');
  assert.equal(os({ 'sec-ch-ua-platform': '"Win\u0000dows"' }).name, 'Windows', 'a control code makes it no string at all; the user-agent answers');
  assert.equal(os({ 'sec-ch-ua-platform': '"Win\u0000dows"' }).name, parseUserAgent(UA.chromeWin).os.name);
  assert.equal(os({ 'sec-ch-ua-platform': '""' }).name, 'Windows', 'an empty platform says nothing');
  assert.equal(os({ 'sec-ch-ua-platform': '""' }).version, '10');
  assert.deepEqual(parse(UA.chromeWin, { 'sec-ch-ua-platform': '""' }).fromHints, []);
});

test('device hints: mobile flag and model refine the class and never invent a vendor', () => {
  const dev = (ua: string, hints: Record<string, string>) => parse(ua, hints);
  assert.equal(dev(UA.androidTablet, { 'sec-ch-ua-mobile': '?1' }).device.type, 'tablet', 'mobile does not demote a tablet');
  assert.equal(dev(UA.chromeWin, { 'sec-ch-ua-mobile': '?1' }).device.type, 'mobile');
  assert.equal(dev(UA.androidChrome, { 'sec-ch-ua-mobile': '?0' }).device.type, 'desktop', 'a phone string that says not mobile is desktop mode');
  assert.equal(dev(UA.androidTablet, { 'sec-ch-ua-mobile': '?0' }).device.type, 'tablet');
  assert.equal(dev(UA.chromeWin, { 'sec-ch-ua-mobile': '?0' }).device.type, 'desktop');
  assert.equal(dev('Foo/1.0', { 'sec-ch-ua-mobile': '?0' }).device.type, 'unknown');
  assert.equal(dev(UA.androidChrome, { 'sec-ch-ua-mobile': 'maybe' }).device.type, 'mobile');
  assert.deepEqual(dev(UA.androidChrome, { 'sec-ch-ua-mobile': 'maybe' }).fromHints, [], 'a flag that is no boolean says nothing');
  const m = dev(UA.androidChrome, { 'sec-ch-ua-model': '"Pixel 9"' });
  assert.deepEqual([m.device.model, m.device.vendor, m.device.type, m.fromHints], ['Pixel 9', 'Google', 'mobile', ['device']], 'the model replaces the model and keeps the vendor');
  assert.equal(dev(UA.androidChrome, { 'sec-ch-ua-model': `"${'m'.repeat(64)}"` }).device.model, 'm'.repeat(64));
  assert.equal(dev(UA.androidChrome, { 'sec-ch-ua-model': `"${'m'.repeat(65)}"` }).device.model, 'Pixel 8', 'a model longer than any real one is not taken');
  assert.deepEqual(dev(UA.androidChrome, { 'sec-ch-ua-model': '""' }).fromHints, [], 'an empty model says nothing');
  assert.equal(dev(UA.androidChrome, { 'sec-ch-ua-model': '"a\u0000b"' }).device.model, 'Pixel 8', 'a model with a control code is not a string');
  assert.equal(dev(UA.androidChrome, { 'sec-ch-ua-model': 'Pixel' }).device.model, 'Pixel 8');
  assert.deepEqual(dev(UA.androidChrome, {}).fromHints, []);
  assert.equal(dev(UA.bing, { 'sec-ch-ua-mobile': '?1', 'sec-ch-ua-model': '"X"' }).device.type, 'bot');
  assert.deepEqual(dev(UA.googlebot, { 'sec-ch-ua-mobile': '?1' }).fromHints, []);
});

test('hints cannot carry control codes into reports, and a robot stays a robot', () => {
  const p = parse(UA.chromeWin, { 'sec-ch-ua': '"Br\u0001ave";v="1"', 'sec-ch-ua-platform': '"Win\u0007"', 'sec-ch-ua-model': '"\u0000"' });
  assert.deepEqual(p.browser, parseUserAgent(UA.chromeWin).browser);
  assert.deepEqual(p.os, parseUserAgent(UA.chromeWin).os);
  assert.deepEqual(p.fromHints, []);
  assert.equal(parse('python-requests/2.31', { 'sec-ch-ua': '"Google Chrome";v="124"' }).bot?.name, 'python-requests');
});

test('touch screens and descriptions', () => {
  const mac = parseUserAgent(UA.safariMac);
  assert.equal(withTouch(mac, 1).os.name, 'macOS');
  assert.equal(withTouch(mac, 2).os.name, 'iPadOS');
  assert.deepEqual(withTouch(mac, 2).os, { name: 'iPadOS', version: null });
  assert.equal(withTouch(parseUserAgent(UA.safariMac.replace('Version/17.4.1 Safari/605.1.15', 'Chrome/124.0 Safari/537.36')), 5).os.name, 'macOS', 'Chrome on a Mac with a touch bar is not an iPad');
  assert.equal(withTouch(parseUserAgent(UA.iphone), 5).os.name, 'iOS');
  assert.equal(describe(parseUserAgent(UA.iphone)), 'Safari 17 on iOS 17.4.1 (mobile)');
  assert.equal(describe(parseUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148')), 'WebKit WebView on iOS 17.4 (mobile)');
  assert.equal(describe(parseUserAgent(UA.firefoxLinux)), 'Firefox 125 on Linux (desktop)');
  assert.equal(describe(parseUserAgent('Mozilla/5.0 (Foo) Chrome/124.0 Safari')), 'Chrome 124 on unknown system (unknown)');
  assert.equal(describe(parseUserAgent('curl/8.4.0')), 'curl (library bot)');
  assert.equal(describe(parseUserAgent('Mozilla/5.0 (Windows NT 10.0)')), 'Unknown browser on Windows 10 (desktop)');
  assert.equal(ACCEPT_CH, 'Sec-CH-UA-Full-Version-List, Sec-CH-UA-Platform-Version, Sec-CH-UA-Model');
  assert.equal(RULES_VERSION, '2026.11');
});

// ---------------------------------------------------------------- the rest of the table: multi-part versions and anchors

test('versions keep every part they carry, however many digits', () => {
  const os = (ua: string) => parseUserAgent(ua).os;
  assert.deepEqual(os('Mozilla/5.0 (Mobile; Windows Phone 8)'), { name: 'Windows Phone', version: '8' });
  assert.deepEqual(os('Mozilla/5.0 (Mobile; Windows Phone 10.0.14393.1066)'), { name: 'Windows Phone', version: '10.0.14393.1066' });
  assert.deepEqual(os('Mozilla/5.0 (Windows NT 10.00; x)'), { name: 'Windows', version: '10.00' });
  assert.deepEqual(os('Mozilla/5.0 (iPad; Build; OS 15_2) AppleWebKit'), { name: 'iOS', version: '15.2' }, 'text may stand between the device and "OS"');
  assert.deepEqual(os('Mozilla/5.0 (iPhone; CPU iPhone OS 10_3_11 like Mac OS X)'), { name: 'iOS', version: '10.3.11' });
  assert.deepEqual(os('Mozilla/5.0 (Mobile; CPU OS 15_10_2 like Mac OS X) AppleWebKit'), { name: 'iOS', version: '15.10.2' }, 'a CPU OS string with no device token');
  assert.deepEqual(os('Mozilla/5.0 (Mobile; CPU OS 9 like Mac OS X) AppleWebKit'), { name: 'iOS', version: '9' });
  assert.deepEqual(os('Mozilla/5.0 (Mobile; CPU OS 17_4 like Mac OS Y) AppleWebKit').name, 'unknown', 'the tail is part of the rule');
  assert.deepEqual(os('Mozilla/5.0 (Linux; Android 10.12.34; X) Mobile'), { name: 'Android', version: '10.12.34' });
  assert.deepEqual(os('Mozilla/5.0 (Linux; Tizen 10.12) AppleWebKit'), { name: 'Tizen', version: '10.12' });
  assert.deepEqual(os('Mozilla/5.0 (Linux; Tizen 6) AppleWebKit'), { name: 'Tizen', version: '6' });
  assert.deepEqual(os('Mozilla/5.0 (Mobile; KaiOS/10.12.1) Gecko'), { name: 'KaiOS', version: '10.12.1' });
  assert.deepEqual(os('Mozilla/5.0 (Mobile; KaiOS/2) Gecko'), { name: 'KaiOS', version: '2' });
  assert.equal(parseUserAgent('Mozilla/5.0 (X11; Linux x86_64; rv:109.10.11) Gecko/20100101').browser.version, '109.10.11');
});

test('vendors are read from the start of the model string only', () => {
  const dev = (model: string) => parseUserAgent(`Mozilla/5.0 (Linux; Android 13; ${model}) Mobile`).device;
  for (const m of ['Foo SM-G991B', 'Foo GT-I9300', 'Foo SAMSUNG X', 'Foo Pixel 7', 'Foo Redmi X', 'Foo Mi 11', 'Foo POCO F3', 'Foo HUAWEI P40', 'Foo HONOR 9', 'Foo ABC-L29', 'Foo moto g', 'Foo XT2113', 'Foo CPH2145', 'Foo RMX3085', 'Foo Kindle', 'Foo KFTT', 'Foo AFTMM']) {
    assert.equal(dev(m).vendor, null, m);
  }
  assert.equal(dev('M12').vendor, null, 'Xiaomi M-models have four digits');
  assert.equal(dev('M2007').vendor, 'Xiaomi');
  assert.equal(dev('XT2').vendor, null, 'Motorola XT-models have four digits');
  assert.equal(dev('XT2113').vendor, 'Motorola');
  assert.equal(dev('Foo wv').model, 'Foo wv', 'only a model that is just "wv" is filler');
  assert.equal(dev('wv').model, null);
  assert.equal(dev('Foo SAMSUNG X').model, 'Foo SAMSUNG X');
  assert.equal(dev('SAMSUNG X').model, 'X');
});

test('a TV token well before Safari still marks a TV', () => {
  assert.equal(parseUserAgent('Mozilla/5.0 (Linux; BrandX TV; rev2 Safari/537.36)').device.type, 'tv');
  assert.equal(parseUserAgent('Mozilla/5.0 (Linux; BrandX TV; rev2) Safari/537.36').device.type, 'desktop', 'a bracket between them breaks the link');
});

test('a brand list never reads a member out of the middle of junk', () => {
  assert.deepEqual(parseBrands('junk"inner";v="9", "B";v="2"'), [{ brand: 'B', version: '2' }]);
  assert.deepEqual(parseBrands('"A" junk "B";v="1"'), []);
  assert.deepEqual(parseBrands('"A";v="1";ab"Z";v=x'), [{ brand: 'A', version: '1' }]);
  assert.deepEqual(pickBrand(parseBrands('"Do not(Browse)";v="1"')), { brand: 'Do not(Browse)', version: '1' }, '"not(" is GREASE only at the start of the brand');
});

test('robot shapes: each suffix, with digits before it, and the version after a product token', () => {
  for (const ua of ['AcmeFetcher', 'AcmeScraper', 'AcmeSpider', 'AcmeCrawler', 'Web2Bot', 'x9Bot/1', 'acme-crawler/2', 'acme-spider/2', 'acme-scraper/2', 'acme-fetcher/2.0', 'ACME-BOT/3']) {
    assert.deepEqual(detectBot(ua), { name: 'unidentified crawler', kind: 'crawler' }, ua);
  }
  for (const ua of ['mybot/x', 'mybot', 'Mozilla/5.0 (X11) Chromebot', 'Cubot', 'Pixelspider']) assert.equal(detectBot(ua), null, ua);
  assert.equal(parseUserAgent('Mozilla/5.0 (Linux; Android 13; Pixel-Build/TQ3A) Mobile').device.model, 'Pixel-Build/TQ3A', 'only " Build/" is the build tag');
  assert.equal(parseUserAgent('Mozilla/5.0 (Linux; Android 13; Pixel 7 Build/TQ3A) Mobile').device.model, 'Pixel 7');
  assert.equal(parseUserAgent('Mozilla/5.0 (Linux; Android 13; Foo Builder X) Mobile').device.model, 'Foo Builder X');
  assert.deepEqual(detectBot('ACMEBOT/3'), { name: 'unidentified crawler', kind: 'crawler' });
  assert.equal(detectBot('Mozilla/5.0 ABotany'), null, 'the suffix ends the word');
});
