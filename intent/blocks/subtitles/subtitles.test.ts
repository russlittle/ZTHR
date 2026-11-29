import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SubtitleError, activeAt, assColour, burnInPlan, changeFrameRate, cleanText, convert, decodeBytes, detect, ffmpegEscape, formatTime, forceStyle, merge, normaliseColour, overlaps, parse, parseAss, parseAssColour, parseMarkup, parseSrt, parseTime,
  parseTtml, parseTtmlTime, parseVtt, plainText, repair, shift, stretch, subtitlesFilter, syncTwoPoints, toAss, toMarkup, toSrt, toTtml, toVtt, write,
} from './index.ts';
import type { Doc, Format } from './index.ts';

const SRT = '﻿1\r\n00:00:01,000 --> 00:00:03,500\r\nHello, <i>world</i> &amp; all\r\n\r\n2\r\n00:00:04.5 --> 00:00:06,000\r\nLine one\r\nLine two\r\n\r\n3\r\n00:01:00,000 --> 00:01:02,000\r\n<font color="red">Red</font> and <b>bold <u>both</u></b>\r\n';

test('parseTime: forms, fractions and limits', () => {
  assert.equal(parseTime('00:00:01,000'), 1000);
  assert.equal(parseTime('01:02:03.456'), 3_723_456);
  assert.equal(parseTime('02:03.5'), 123_500);
  assert.equal(parseTime('00:00:01,5'), 1500);
  assert.equal(parseTime('x'), undefined);
  assert.equal(parseTime('1:99:00,000'), undefined);
  assert.equal(formatTime(3_723_456, ','), '01:02:03,456');
  assert.equal(formatTime(-5), '00:00:00.000');
});

test('markup: canonical, nested, entities, unknown tags dropped, lone < kept', () => {
  assert.equal(cleanText('a < b & c'), 'a &lt; b &amp; c');
  assert.equal(plainText({ text: cleanText('a < b & c') }), 'a < b & c');
  assert.equal(cleanText('<b>x</i><i>y</b>z'), '<b>x</b><b><i>y</i></b><i>z</i>');
  assert.equal(cleanText('<c.yellow>hi</c> <v Bob>there</v> <00:00:01.000>now'), 'hi there now');
  assert.equal(cleanText('<font color="#F00">x</font>'), '<font color="#ff0000">x</font>');
  assert.equal(cleanText('<font color="notacolour">x</font>'), 'x');
  assert.equal(cleanText('&nbsp;&#65;&#x42;&unknown;'), ' AB&amp;unknown;');
  assert.equal(cleanText('<b>unclosed'), '<b>unclosed</b>');
  assert.equal(cleanText('<b>a\nb</b>'), '<b>a</b>\n<b>b</b>');
  const runs = parseMarkup('<b>a<i>b</i></b>c');
  assert.deepEqual(runs.map((r) => [r.text, r.bold, r.italic]), [['a', true, false], ['b', true, true], ['c', false, false]]);
  assert.equal(toMarkup(runs), '<b>a</b><b><i>b</i></b>c');
});

test('SRT: BOM, CRLF, odd times, tags, and a round trip', () => {
  const d = parseSrt(SRT);
  assert.equal(d.cues.length, 3);
  assert.deepEqual([d.cues[0]!.start, d.cues[0]!.end], [1000, 3500]);
  assert.equal(d.cues[0]!.text, 'Hello, <i>world</i> &amp; all');
  assert.equal(d.cues[1]!.start, 4500);
  assert.equal(d.cues[1]!.text, 'Line one\nLine two');
  assert.equal(d.cues[2]!.text, '<font color="#ff0000">Red</font> and <b>bold </b><b><u>both</u></b>');
  assert.deepEqual(parseSrt(toSrt(d)).cues, d.cues);
  assert.match(toSrt(d), /^1\n00:00:01,000 --> 00:00:03,500\n/);
});

test('SRT: bad blocks warn and the rest survives; missing blank lines and indexes cope', () => {
  const d = parseSrt('1\n00:00:01,000 --> 00:00:02,000\nA\n2\n00:00:03,000 --> 00:00:04,000\nB\n\n3\nxx --> yy\nlost\n\n00:00:05,000 --> 00:00:06,000\nC\n');
  assert.deepEqual(d.cues.map((c) => plainText(c)), ['A', 'B', 'C']);
  assert.equal(d.warnings.length, 1);
  assert.equal(parseSrt('nothing here').warnings[0], 'no cues were found');
  assert.throws(() => parseSrt(SRT, { maxCues: 2 }), /more than 2 cues/);
  assert.throws(() => parseSrt('x'.repeat(100), { maxBytes: 10 }), SubtitleError);
});

const VTT = `WEBVTT - A title

NOTE this is ignored
over two lines

STYLE
::cue { color: red }

intro
00:01.000 --> 00:03.000 align:left line:10%
<v Ann>Hello <c.loud>there</c>

00:00:04.000 --> 00:00:05.500
Second &lt;cue&gt;
`;

test('VTT: header, notes, ids, short times, settings, voice tags', () => {
  const d = parseVtt(VTT);
  assert.equal(d.meta.title, 'A title');
  assert.equal(d.cues.length, 2);
  assert.equal(d.cues[0]!.id, 'intro');
  assert.deepEqual([d.cues[0]!.start, d.cues[0]!.end], [1000, 3000]);
  assert.equal(d.cues[0]!.text, 'Hello there');
  assert.equal(d.cues[0]!.align, 7);
  assert.equal(d.cues[0]!.y, 10);
  assert.equal(d.cues[1]!.text, 'Second &lt;cue&gt;');
  assert.equal(d.cues[1]!.align, undefined);
  assert.throws(() => parseVtt('1\n00:00:01.000 --> 00:00:02.000\nx'), /starts with WEBVTT/);
});

test('VTT: write then read back, with positions and colours', () => {
  const d = parseSrt(SRT);
  const d2 = { ...d, cues: [{ ...d.cues[0]!, align: 9, x: 80, y: 5, id: 'a1' }, ...d.cues.slice(1)] };
  const v = toVtt(d2);
  assert.match(v, /^WEBVTT\n\na1\n00:00:01\.000 --> 00:00:03\.500 line:5% position:80% align:right\n/);
  const back = parseVtt(v);
  assert.equal(back.cues.length, 3);
  assert.equal(back.cues[0]!.id, 'a1');
  assert.equal(back.cues[0]!.align, 9);
  assert.equal(plainText(back.cues[1]!), 'Line one\nLine two');
});

const ASS = `[Script Info]
Title: Test
PlayResX: 640
PlayResY: 360

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,Arial,28,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,2,1,2,10,10,20,1
Style: Sign,Impact,40,&H0000FFFF,&H000000FF,&H00112233,&H00000000,-1,0,0,0,100,100,0,0,1,3,0,8,10,10,15,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:01.00,0:00:03.50,Default,,0,0,0,,Hello, {\\i1}world{\\i0}\\Nsecond line
Dialogue: 0,0:00:04.00,0:00:05.00,Sign,,0,0,0,,{\\an9\\pos(320,36)}{\\c&H0000FF&}Red{\\r} normal
Dialogue: 0,0:00:06.00,0:00:07.00,Default,,0,0,0,,{\\p1}m 0 0 l 10 10{\\p0}
Comment: 0,0:00:08.00,0:00:09.00,Default,,0,0,0,,not a dialogue
`;

test('ASS: styles, colours in BGR order, commas in text, overrides, drawings dropped', () => {
  const d = parseAss(ASS);
  assert.equal(d.meta.title, 'Test');
  assert.deepEqual([d.meta.playResX, d.meta.playResY], [640, 360]);
  assert.deepEqual(d.styles.get('Sign'), { name: 'Sign', fontName: 'Impact', fontSize: 40, bold: true, italic: false, underline: false, colour: '#ffff00', outlineColour: '#332211', backColour: '#000000', outline: 3, shadow: 0, align: 8, marginL: 10, marginR: 10, marginV: 15 });
  assert.equal(d.cues.length, 2);
  assert.equal(d.cues[0]!.text, 'Hello, <i>world</i>\nsecond line');
  assert.deepEqual([d.cues[0]!.start, d.cues[0]!.end], [1000, 3500]);
  assert.equal(d.cues[1]!.text, '<font color="#ff0000">Red</font> normal');
  assert.equal(d.cues[1]!.align, 9);
  assert.deepEqual([d.cues[1]!.x, d.cues[1]!.y], [50, 10]);
  assert.equal(d.cues[1]!.style, 'Sign');
});

test('ASS colours: BGR, alpha is inverted, decimal and short forms', () => {
  assert.deepEqual(parseAssColour('&H0000FF&'), { colour: '#ff0000', opacity: 1 });
  assert.deepEqual(parseAssColour('&H80FF0000'), { colour: '#0000ff', opacity: 1 - 128 / 255 });
  assert.deepEqual(parseAssColour('16711680'), { colour: '#0000ff', opacity: 1 });
  assert.equal(parseAssColour('blue'), undefined);
  assert.equal(assColour('#ff0000'), '&H000000FF');
  assert.equal(assColour('#112233', 0.5), '&H80332211');
});

test('ASS: write then read keeps text, styling, position and alignment', () => {
  const src = parseAss(ASS);
  const back = parseAss(toAss(src));
  assert.deepEqual(back.cues.map((c) => [c.start, c.end, c.text, c.align]), src.cues.map((c) => [c.start, c.end, c.text, c.align]));
  assert.equal(back.cues[1]!.x, 50);
  assert.equal(back.styles.get('Sign')!.fontName, 'Impact');
  const odd = toAss({ cues: [{ start: 0, end: 1000, text: 'a {b} &amp; c' }], styles: new Map(), meta: {}, warnings: [] });
  assert.match(odd, /,a \(b\) & c/);
});

test('old SSA alignment numbers are converted', () => {
  const ssa = '[Script Info]\n\n[V4 Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, Alignment\nStyle: Top,Arial,20,&H00FFFFFF,6\nStyle: Mid,Arial,20,&H00FFFFFF,10\nStyle: Bot,Arial,20,&H00FFFFFF,2\n\n[Events]\nFormat: Start, End, Style, Text\nDialogue: 0:00:01.00,0:00:02.00,Top,x\n';
  const d = parseAss(ssa);
  assert.deepEqual([d.styles.get('Top')!.align, d.styles.get('Mid')!.align, d.styles.get('Bot')!.align], [8, 5, 2]);
});

const TTML = `<?xml version="1.0" encoding="UTF-8"?>
<tt xmlns="http://www.w3.org/ns/ttml" xmlns:tts="http://www.w3.org/ns/ttml#styling" xmlns:ttp="http://www.w3.org/ns/ttml#parameter" xml:lang="fr" ttp:frameRate="25">
<head><styling><style xml:id="em" tts:fontStyle="italic" tts:color="yellow"/></styling></head>
<body><div begin="00:01:00.000">
<p xml:id="p1" begin="00:00:01.000" end="00:00:03.000">Bonjour <span style="em">le monde</span><br/>deuxieme &amp; ligne</p>
<p begin="00:00:05:12" dur="2s" tts:textAlign="right"><span tts:fontWeight="bold">Gras</span></p>
<p begin="oops" end="1s">bad</p>
</div></body></tt>`;

test('TTML: language, styles by reference, br, nested begin, frames, dur, bad paragraph skipped', () => {
  const d = parseTtml(TTML);
  assert.equal(d.meta.language, 'fr');
  assert.equal(d.cues.length, 2);
  assert.equal(d.cues[0]!.id, 'p1');
  assert.deepEqual([d.cues[0]!.start, d.cues[0]!.end], [61_000, 63_000]);
  assert.equal(d.cues[0]!.text, 'Bonjour <font color="#ffff00"><i>le monde</i></font>\ndeuxieme &amp; ligne');
  assert.deepEqual([d.cues[1]!.start, d.cues[1]!.end], [65_480, 67_480]);
  assert.equal(d.cues[1]!.text, '<b>Gras</b>');
  assert.equal(d.cues[1]!.align, 3);
  assert.equal(d.warnings.length, 1);
});

test('TTML time expressions', () => {
  assert.equal(parseTtmlTime('00:00:01.500'), 1500);
  assert.equal(parseTtmlTime('00:00:01:15', 30), 1500);
  assert.equal(parseTtmlTime('1.5s'), 1500);
  assert.equal(parseTtmlTime('250ms'), 250);
  assert.equal(parseTtmlTime('2m'), 120_000);
  assert.equal(parseTtmlTime('30f', 25), 1200);
  assert.equal(parseTtmlTime('10000000t', 30, 10_000_000), 1000);
  assert.equal(parseTtmlTime('10000000t'), undefined);
  assert.equal(parseTtmlTime('soon'), undefined);
});

test('TTML: write and read back; refuses DTDs and other XML', () => {
  const d = parseSrt(SRT);
  const x = toTtml({ ...d, meta: { language: 'en' } });
  assert.match(x, /<span tts:fontStyle="italic">world<\/span>/);
  const back = parseTtml(x);
  assert.equal(back.meta.language, 'en');
  assert.deepEqual(back.cues.map((c) => [c.start, c.end, plainText(c)]), d.cues.map((c) => [c.start, c.end, plainText(c)]));
  assert.throws(() => parseTtml('<!DOCTYPE tt [<!ENTITY x "y">]><tt xmlns="http://www.w3.org/ns/ttml"/>'), SubtitleError);
  assert.throws(() => parseTtml('<html/>'), /not a TTML/);
  assert.throws(() => parseTtml('<tt'), SubtitleError);
});

test('detect and parse by sniffing; convert across all pairs keeps the words', () => {
  assert.equal(detect(SRT), 'srt');
  assert.equal(detect(VTT), 'vtt');
  assert.equal(detect(ASS), 'ass');
  assert.equal(detect(TTML), 'ttml');
  assert.equal(detect('hello'), undefined);
  assert.throws(() => parse('hello'), /not recognised/);
  const formats: Format[] = ['srt', 'vtt', 'ass', 'ttml'];
  const words = parse(SRT).cues.map((c) => plainText(c));
  for (const a of formats) {
    const text = convert(SRT, a);
    for (const b of formats) {
      const out = parse(convert(text, b, a));
      assert.deepEqual(out.cues.map((c) => plainText(c)), words, `${a} -> ${b}`);
      assert.deepEqual(out.cues.map((c) => c.start), [1000, 4500, 60_000], `${a} -> ${b} times`);
    }
  }
});

test('decodeBytes: BOMs, UTF-8, and Windows-1252 fallback', () => {
  assert.equal(decodeBytes(Buffer.from('﻿café', 'utf8')), 'café');
  assert.equal(decodeBytes(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('hé', 'utf16le')])), 'hé');
  assert.equal(decodeBytes(Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from('hé', 'utf16le').swap16()])), 'hé');
  assert.equal(decodeBytes(Buffer.from('café', 'utf8')), 'café');
  assert.equal(decodeBytes(Buffer.from([0x63, 0x61, 0x66, 0xe9])), 'café');
});

const base = (): Doc => parseSrt('1\n00:00:01,000 --> 00:00:02,000\nA\n\n2\n00:00:05,000 --> 00:00:06,000\nB\n\n3\n00:00:10,000 --> 00:00:12,000\nC\n');

test('shift: whole file, from a point, negative with clamping and dropping', () => {
  assert.deepEqual(shift(base(), 1500).cues.map((c) => c.start), [2500, 6500, 11_500]);
  assert.deepEqual(shift(base(), 1500, { from: 5000 }).cues.map((c) => c.start), [1000, 6500, 11_500]);
  const neg = shift(base(), -1500);
  assert.deepEqual(neg.cues.map((c) => [c.start, c.end]), [[0, 500], [3500, 4500], [8500, 10_500]]);
  assert.equal(shift(base(), -2500).cues.length, 2);
  assert.throws(() => shift(base(), Number.NaN), SubtitleError);
  assert.equal(base().cues[0]!.start, 1000);
});

test('stretch, frame-rate change and two-point sync', () => {
  assert.deepEqual(stretch(base(), 2).cues.map((c) => c.start), [2000, 10_000, 20_000]);
  const fr = changeFrameRate(base(), 23.976, 25);
  assert.equal(fr.cues[2]!.start, Math.round(10_000 * (23.976 / 25)));
  const sync = syncTwoPoints(base(), { from: 1000, to: 3000 }, { from: 10_000, to: 13_000 });
  assert.deepEqual(sync.cues.map((c) => c.start), [3000, 7444, 13_000]);
  assert.throws(() => syncTwoPoints(base(), { from: 1, to: 1 }, { from: 1, to: 2 }), SubtitleError);
  assert.throws(() => stretch(base(), 0), SubtitleError);
});

test('repair: sorts, lengthens short cues, trims overlaps, caps long ones', () => {
  const messy = parseSrt('1\n00:00:05,000 --> 00:00:05,100\nlate\n\n2\n00:00:01,000 --> 00:00:09,000\nlong overlaps\n\n3\n00:00:02,000 --> 00:00:30,000\nvery long\n');
  assert.equal(overlaps(messy).length, 3);
  const r = repair(messy, { minDurationMs: 500, maxDurationMs: 10_000, minGapMs: 50 });
  assert.deepEqual(r.cues.map((c) => plainText(c)), ['long overlaps', 'very long', 'late']);
  assert.deepEqual(r.cues.map((c) => [c.start, c.end]), [[1000, 1950], [2000, 4950], [5000, 5500]]);
  assert.deepEqual(overlaps(r), []);
  const lone = repair(parseSrt('1\n00:00:01,000 --> 00:00:30,000\nx\n'), { maxDurationMs: 4000 });
  assert.equal(lone.cues[0]!.end, 5000);
});

test('merge and activeAt', () => {
  const a = base();
  const b = parseSrt('1\n00:00:03,000 --> 00:00:04,000\nmid\n');
  const m = merge(a, b);
  assert.deepEqual(m.cues.map((c) => plainText(c)), ['A', 'mid', 'B', 'C']);
  assert.deepEqual(activeAt(m, 3500).map((c) => plainText(c)), ['mid']);
  assert.deepEqual(activeAt(m, 2000), []);
});

test('burn-in plan scales styles to the video and applies positions', () => {
  const d = parseAss(ASS);
  const plan = burnInPlan(d, { width: 1280, height: 720 });
  assert.equal(plan.events.length, 2);
  const e0 = plan.events[0]!;
  assert.equal(e0.style.fontSize, 56);
  assert.equal(e0.style.marginV, 40);
  assert.equal(e0.style.align, 2);
  assert.deepEqual(e0.runs.map((r) => [r.text, r.italic]), [['Hello, ', false], ['world', true], ['\nsecond line', false]]);
  const e1 = plan.events[1]!;
  assert.equal(e1.style.fontName, 'Impact');
  assert.equal(e1.style.align, 9);
  assert.deepEqual(e1.at, { x: 640, y: 72 });
  assert.equal(e1.runs[0]!.bold, true);
  assert.equal(e1.runs[0]!.colour, '#ff0000');
  assert.throws(() => burnInPlan(d, { width: 0, height: 1 }), SubtitleError);
  const missing = burnInPlan({ ...d, cues: [{ ...d.cues[0]!, style: 'Nope' }] }, { width: 640, height: 360 });
  assert.match(missing.warnings[0]!, /not defined/);
});

test('ffmpeg filter text is escaped on both levels', () => {
  assert.equal(ffmpegEscape('a:b'), 'a\\\\:b');
  assert.equal(ffmpegEscape("it's"), "it\\\\\\'s");
  const nasty = "/tmp/x'y:z[1],2;3\\4.srt";
  const f = subtitlesFilter(nasty, { style: { fontName: 'Open Sans', fontSize: 24, colour: '#ffffff', align: 2, bold: true } });
  assert.ok(f.startsWith('subtitles=filename='));
  const afterName = f.slice('subtitles=filename='.length, f.indexOf(':force_style='));
  assert.ok(!/(?<!\\)[\[\],;]/.test(afterName.replace(/\\\\/g, '')), afterName);
  assert.match(f, /force_style=FontName=Open Sans\\,FontSize=24\\,PrimaryColour=&H00FFFFFF\\,Bold=1\\,Alignment=2/);
  assert.throws(() => ffmpegEscape('a\nb'), SubtitleError);
  assert.equal(forceStyle({ fontName: 'A,B=C', outline: 2.4 }), 'FontName=A B C,Outline=2');
});

test('write() dispatches and files produced parse as the same cue count', () => {
  const d = parseAss(ASS);
  for (const f of ['srt', 'vtt', 'ass', 'ttml'] as const) assert.equal(parse(write(d, f), f).cues.length, 2, f);
});

// ---------------------------------------------------------------- hostile input and out-of-range times

const hand = (cues: Doc['cues']): Doc => ({ cues, styles: new Map(), meta: {}, warnings: [] });
const ttmlWith = (attrs: string, begin: string, end: string) => `<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttp="http://www.w3.org/ns/ttml#parameter" ${attrs}><body><div><p begin="${begin}" end="${end}">hi</p></div></body></tt>`;

test('WebVTT and SRT output is canonical even for a Doc built by hand: no script, no foreign tags, no arrow in a cue', () => {
  const d = hand([{ start: 0, end: 1000, text: '<script>alert(1)</script><c.x onmouseover=y>a --> b\n\nz <v Bob>q <b onclick=x>bold</b>' }]);
  const vtt = toVtt(d);
  assert.equal(vtt, 'WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nalert(1)a --&gt; b\nz q <b>bold</b>\n');
  assert.equal(vtt.split('-->').length, 2, 'only the timing line has an arrow');
  assert.ok(!/<script|onmouseover|onclick|<v /.test(vtt));
  assert.equal(toSrt(d), '1\n00:00:00,000 --> 00:00:01,000\nalert(1)a --> b\nz q <b>bold</b>\n');
  // escaped text stays escaped text, in both
  assert.match(toVtt(hand([{ start: 0, end: 1, text: '&lt;script&gt;' }])), /\n&lt;script&gt;\n/);
});

test('TTML times: a zero, negative or missing frame rate or tick rate gives no time, never Infinity or a negative', () => {
  assert.equal(parseTtmlTime('00:00:01:05', 0), undefined);
  assert.equal(parseTtmlTime('00:00:01:05', -30), undefined);
  assert.equal(parseTtmlTime('00:00:01:05', Number.NaN), undefined);
  assert.equal(parseTtmlTime('10f', 0), undefined);
  assert.equal(parseTtmlTime('10f', -25), undefined);
  assert.equal(parseTtmlTime('10t', 30, -10_000_000), undefined);
  assert.equal(parseTtmlTime('10t', 30, 0), undefined);
  assert.equal(parseTtmlTime('10t', 30), undefined);
  assert.equal(parseTtmlTime('00:00:01:15', 30), 1500);
  assert.equal(parseTtmlTime('15f', 30), 500);
  assert.equal(parseTtmlTime('10000000t', 30, 10_000_000), 1000);
  for (const attrs of ['ttp:frameRate="0"', 'ttp:frameRate="-30"']) {
    const d = parseTtml(ttmlWith(attrs, '00:00:01:05', '00:00:02:00'));
    assert.deepEqual(d.cues, [], attrs);
    assert.equal(d.warnings.length, 1, attrs);
  }
  assert.deepEqual(parseTtml(ttmlWith('ttp:tickRate="-10000000"', '10000000t', '20000000t')).cues, []);
});

test('TTML times past 100 hours are refused, in clock, offset and nested-offset form', () => {
  assert.equal(parseTtmlTime('100:00:00'), 360_000_000);
  assert.equal(parseTtmlTime('100:00:01'), undefined);
  assert.equal(parseTtmlTime('9999999999:00:00'), undefined);
  assert.equal(parseTtmlTime('100h'), 360_000_000);
  assert.equal(parseTtmlTime('101h'), undefined);
  assert.equal(parseTtmlTime('1' + '0'.repeat(25) + 'h'), undefined);
  assert.equal(parseTtmlTime('99999999999ms'), undefined);
  const two = `<tt xmlns="http://www.w3.org/ns/ttml"><body begin="99h"><div begin="1h"><p begin="30m" end="40m">late</p></div><div><p begin="1s" end="2s">ok</p></div></body></tt>`;
  const d = parseTtml(two);
  assert.deepEqual(d.cues.map((c) => [c.start, c.end, plainText(c)]), [[99 * 3_600_000 + 1000, 99 * 3_600_000 + 2000, 'ok']]);
  assert.equal(d.warnings.length, 1, 'the paragraph at 100h30m is skipped with a warning');
  const dur = `<tt xmlns="http://www.w3.org/ns/ttml"><body><div><p begin="99h" dur="2h">x</p></div></body></tt>`;
  assert.deepEqual(parseTtml(dur).cues, []);
  assert.equal(formatTime(1e300), '100:00:00.000');
  assert.equal(formatTime(Number.POSITIVE_INFINITY), '100:00:00.000');
  assert.equal(formatTime(Number.NaN), '00:00:00.000');
});

test('shift, stretch and two-point sync keep every time a finite whole number inside the readable range', () => {
  const d = hand([{ start: 1000, end: 2000, text: 'a' }]);
  for (const out of [stretch(d, 1e300), shift(d, 1e300), syncTwoPoints(d, { from: 0, to: 0 }, { from: 1, to: 1e300 })]) {
    assert.deepEqual([out.cues[0]!.start, out.cues[0]!.end], [360_000_000, 360_000_000]);
    assert.doesNotMatch(toSrt(out), /e\+|Infinity|NaN/);
  }
  assert.throws(() => syncTwoPoints(d, { from: 0, to: 0 }, { from: 1, to: Number.POSITIVE_INFINITY }), SubtitleError);
  assert.throws(() => syncTwoPoints(d, { from: Number.NaN, to: 0 }, { from: 1, to: 1 }), SubtitleError);
  assert.throws(() => syncTwoPoints(d, { from: 0, to: 0 }, { from: Number.POSITIVE_INFINITY, to: 1 }), SubtitleError);
  assert.throws(() => syncTwoPoints(d, { from: 0, to: Number.NaN }, { from: 1, to: 1 }), SubtitleError);
  assert.throws(() => syncTwoPoints(d, { from: 0, to: 0 }, { from: 0, to: 1 }), /different times/);
  // a cue ending at or before zero is dropped
  const early = syncTwoPoints(hand([{ start: 0, end: 1000, text: 'a' }, { start: 2000, end: 3000, text: 'b' }]), { from: 1000, to: 0 }, { from: 2000, to: 1000 });
  assert.deepEqual(early.cues.map((c) => [c.start, c.end]), [[1000, 2000]]);
  assert.equal(shift(d, -1500).cues[0]!.start, 0);
  assert.deepEqual(shift(d, -2000).cues, []);
});

test('ASS: a zero or negative PlayRes is ignored', () => {
  assert.deepEqual(parseAss('[Script Info]\nPlayResX: -5\nPlayResY: 0\n').meta, {});
  assert.deepEqual(parseAss('[Script Info]\nPlayResX: 640\nPlayResY: 480\n').meta, { playResX: 640, playResY: 480 });
});

test('malformed input never crashes a parser: every cut and byte flip is a Doc or a SubtitleError', () => {
  const samples: [Format, string][] = [
    ['srt', '1\n00:00:01,000 --> 00:00:03,500\nHello <i>w</i> &amp; <font color="red">x\n\n2\n00:00:04,000 --> 00:00:05,000\nTwo\n'],
    ['vtt', 'WEBVTT - t\n\nNOTE x\n\nid\n00:00:01.000 --> 00:00:02.000 line:10% align:left\n<c.a>hi</c>\n'],
    ['ass', '[Script Info]\nPlayResX: 640\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, Bold, Alignment\nStyle: Default,Arial,20,&H00FFFFFF,0,2\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,{\\an8\\pos(10,20)\\b1}Hi\\Nthere{\\r}\n'],
    ['ttml', ttmlWith('', '00:00:01.000', '00:00:02.000')],
  ];
  const junk = ['\u0000', '<', '{', '}', '-->', '&#99999999;', '\uD800', '\\', '%'];
  for (const [fmt, text] of samples) {
    const tryParse = (t: string) => {
      try {
        const d = parse(t, fmt);
        for (const c of d.cues) assert.ok(Number.isInteger(c.start) && Number.isInteger(c.end) && c.start >= 0 && c.end >= 0 && c.start <= 360_000_000 && c.end <= 360_000_000);
        for (const f of ['srt', 'vtt', 'ass', 'ttml'] as const) write(d, f);
      } catch (e) {
        assert.ok(e instanceof SubtitleError, `${fmt}: ${String(e)}`);
      }
    };
    for (let n = 0; n <= text.length; n++) tryParse(text.slice(0, n));
    for (let n = 0; n < text.length; n++) for (const j of junk) tryParse(text.slice(0, n) + j + text.slice(n + 1));
  }
});

test('too many cues is a SubtitleError in every format, and an over-long file is refused before it is parsed', () => {
  const srt = Array.from({ length: 4 }, (_, i) => `${i + 1}\n00:00:0${i},000 --> 00:00:0${i},500\nx\n`).join('\n');
  assert.throws(() => parseSrt(srt, { maxCues: 3 }), /more than 3 cues/);
  assert.equal(parseSrt(srt, { maxCues: 4 }).cues.length, 4);
  const vtt = 'WEBVTT\n\n' + Array.from({ length: 4 }, (_, i) => `00:00:0${i}.000 --> 00:00:0${i}.500\nx\n`).join('\n');
  assert.throws(() => parseVtt(vtt, { maxCues: 3 }), /more than 3 cues/);
  const ass = '[Events]\nFormat: Start, End, Text\n' + Array.from({ length: 4 }, (_, i) => `Dialogue: 0:00:0${i}.00,0:00:0${i}.50,x`).join('\n');
  assert.throws(() => parseAss(ass, { maxCues: 3 }), /more than 3 cues/);
  const ttml = `<tt xmlns="http://www.w3.org/ns/ttml"><body><div>${Array.from({ length: 4 }, (_, i) => `<p begin="${i}s" end="${i}.5s">x</p>`).join('')}</div></body></tt>`;
  assert.throws(() => parseTtml(ttml, { maxCues: 3 }), /more than 3 cues/);
  for (const f of [parseSrt, parseVtt, parseAss, parseTtml]) assert.throws(() => f('x'.repeat(50), { maxBytes: 10 }), /too large/);
});

// ---------------------------------------------------------------- colours, entities, times and bytes: the exact forms

test('normaliseColour: names, hex of three, six and eight digits, rgb() and rgba(), and what is refused', () => {
  assert.equal(normaliseColour('white'), '#ffffff');
  assert.equal(normaliseColour(' Red '), '#ff0000');
  assert.equal(normaliseColour('LIME'), '#00ff00');
  assert.equal(normaliseColour('#abc'), '#aabbcc');
  assert.equal(normaliseColour('#ABCDEF'), '#abcdef');
  assert.equal(normaliseColour('#abcdef80'), '#abcdef', 'an alpha pair is dropped');
  for (const bad of ['#abcd', '#abcde', '#abcdef8', '#abcdef801', 'abcdef', '#ggg', 'x#abc', '#abcx', '']) assert.equal(normaliseColour(bad), undefined, bad);
  assert.equal(normaliseColour('rgb(255, 0, 5)'), '#ff0005');
  assert.equal(normaliseColour('rgba( 1 ,2 , 3 , 0.5)'), '#010203');
  assert.equal(normaliseColour('RGB(0,0,0)'), '#000000');
  assert.equal(normaliseColour('rgb(256,0,0)'), undefined);
  assert.equal(normaliseColour('rgb(0,0,300)'), undefined);
  assert.equal(normaliseColour('rgb(0,255,0)'), '#00ff00');
  assert.equal(normaliseColour('xrgb(1,2,3)'), undefined);
  assert.equal(normaliseColour('rgb(1,2)'), undefined);
  assert.equal(normaliseColour('rgb(1;2;3)'), undefined);
  assert.equal(normaliseColour('rgb(1234,2,3)'), undefined);
  assert.equal(normaliseColour('rgbx(1,2,3)'), undefined);
  for (const [name, hex] of Object.entries({ white: '#ffffff', black: '#000000', red: '#ff0000', green: '#008000', blue: '#0000ff', yellow: '#ffff00', cyan: '#00ffff', aqua: '#00ffff', magenta: '#ff00ff', fuchsia: '#ff00ff', lime: '#00ff00', orange: '#ffa500', gray: '#808080', grey: '#808080', silver: '#c0c0c0' })) assert.equal(normaliseColour(name), hex, name);
});

test('entities in cue text: named, decimal and hex references, and the ones that are left alone', () => {
  assert.equal(plainText({ text: cleanText('&quot;&apos;&lrm;&rlm;') }), '"\'‎‏');
  assert.equal(plainText({ text: cleanText('&AMP; &Lt;') }), '& <', 'names are case-insensitive');
  assert.equal(plainText({ text: cleanText('&#128512;&#x1F600;') }), '\u{1f600}\u{1f600}');
  assert.equal(plainText({ text: cleanText('&#0;&#x0;') }), '&#0;&#x0;', 'zero is not a character');
  assert.equal(plainText({ text: cleanText('&#1;') }), '\u0001');
  assert.equal(plainText({ text: cleanText('&#x10FFFF;') }), '\u{10ffff}');
  assert.equal(plainText({ text: cleanText('&#x110000;') }), '&#x110000;');
  assert.equal(plainText({ text: cleanText('&#1114112;') }), '&#1114112;');
  assert.equal(plainText({ text: cleanText('&#xD7FF;&#xE000;') }), '퟿');
  assert.equal(plainText({ text: cleanText('&#xD800;&#xDFFF;&#55296;') }), '&#xD800;&#xDFFF;&#55296;', 'surrogates are not characters');
  assert.equal(plainText({ text: cleanText('&#xdc00;') }), '&#xdc00;');
  assert.equal(plainText({ text: cleanText('&#12345678;') }), '&#12345678;', 'more than seven digits is not a reference');
  assert.equal(plainText({ text: cleanText('&amp;lt;') }), '&lt;', 'decoded once');
});

test('cue markup: overlapping tags, colours, tag names and line breaks come out as the one canonical form', () => {
  assert.equal(cleanText('<i>a</i>'), '<i>a</i>');
  assert.equal(cleanText('<u>a</u>'), '<u>a</u>');
  assert.equal(cleanText('<b><i><u>a</u></i></b>'), '<b><i><u>a</u></i></b>');
  assert.equal(cleanText('<font color="#00f"><b>a</b></font>'), '<font color="#0000ff"><b>a</b></font>');
  assert.equal(cleanText("<font color='blue'>a</font>"), '<font color="#0000ff">a</font>');
  assert.equal(cleanText('<font colour=red>a</font>'), '<font color="#ff0000">a</font>');
  assert.equal(cleanText('<font size="3" color=lime>a</font>'), '<font color="#00ff00">a</font>');
  assert.equal(cleanText('<font face="x">a</font>'), 'a');
  assert.equal(cleanText('<font color="red">a<font color="blue">b</font>c</font>'), '<font color="#ff0000">a</font><font color="#0000ff">b</font><font color="#ff0000">c</font>', 'the inner colour wins while it is open');
  assert.equal(cleanText('<B>a</B><I>b</I>'), '<b>a</b><i>b</i>', 'tag names are case-insensitive');
  assert.equal(cleanText('<b class="x" onclick="y">a</b>'), '<b>a</b>');
  assert.equal(cleanText('<b.cls>a</b>'), '<b>a</b>');
  assert.equal(cleanText('<bb>a</bb>'), 'a', 'bb is not b');
  assert.equal(cleanText('a</b>b'), 'ab', 'a close with nothing open is nothing');
  assert.equal(cleanText('<b>a</b></b>b'), '<b>a</b>b');
  assert.equal(cleanText('x<00:01.5>y<1:02:03>z'), 'xyz', 'karaoke timestamps are dropped');
  assert.equal(cleanText('1 < 2 > 0'), '1 &lt; 2 &gt; 0');
  assert.equal(cleanText('a<3 b>c'), 'a&lt;3 b&gt;c', 'not a tag: a digit cannot start a name');
  assert.equal(cleanText('<>x'), '&lt;&gt;x');
  assert.equal(cleanText('a\r\nb\rc'), 'a\nb\nc');
  assert.equal(cleanText('\n\na\n\n'), 'a');
  assert.equal(cleanText('a  \nb\t\nc'), 'a\nb\nc', 'trailing blanks go');
  assert.equal(cleanText('a \n b'), 'a\n b', 'but not leading ones');
  assert.equal(cleanText('<b>a\n\nb</b>'), '<b>a</b>\n\n<b>b</b>');
  assert.equal(cleanText('<b></b>'), '');
  assert.equal(cleanText('<b>a</b><b>b</b>'), '<b>ab</b>', 'neighbours with the same style merge');
  assert.equal(cleanText('<b>a</b><i>b</i>'), '<b>a</b><i>b</i>');
  assert.equal(cleanText('<i>a</i><i>b</i><b>c</b>'), '<i>ab</i><b>c</b>');
  assert.deepEqual(parseMarkup('<b>a</b>b<b>c</b>').map((r) => [r.text, r.bold]), [['a', true], ['b', false], ['c', true]]);
  assert.deepEqual(parseMarkup('<font color="red">a</font><font color="blue">b</font>').map((r) => r.colour), ['#ff0000', '#0000ff']);
  assert.deepEqual(parseMarkup('').length, 0);
  assert.equal(toMarkup([{ text: 'a\nb', bold: true, italic: false, underline: false }, { text: '', bold: false, italic: true, underline: false }]), '<b>a</b>\n<b>b</b>');
  assert.equal(toMarkup([{ text: 'x', bold: true, italic: true, underline: true, colour: '#010203' }]), '<font color="#010203"><b><i><u>x</u></i></b></font>');
});

test('times: the forms read, the limits, the milliseconds and the writers', () => {
  assert.equal(parseTime('1:02'), 62_000);
  assert.equal(parseTime('01:02:03'), 3_723_000);
  assert.equal(parseTime('100:00:00.000'), 360_000_000);
  assert.equal(parseTime('100:00:00.001'), undefined);
  assert.equal(parseTime('999:59:59'), undefined);
  assert.equal(parseTime('1000:00:00'), undefined, 'four digits of hours');
  assert.equal(parseTime('00:00:00.123456789'), 123);
  assert.equal(parseTime('00:00:00.9999'), 1000);
  assert.equal(parseTime('00:00:00:5'), 500, 'a colon before the fraction');
  assert.equal(parseTime('00:00:00.1234567890'), undefined, 'ten digits of fraction');
  assert.equal(parseTime('  00:00:01,5  '), 1500);
  assert.equal(parseTime('1:60:00'), undefined, 'minutes past 59 when there are hours');
  assert.equal(parseTime('1:59:00'), 7_140_000);
  assert.equal(parseTime('90:00'), 5_400_000, 'with no hours, minutes may pass 59');
  assert.equal(parseTime('00:00:100'), 100, 'minutes:seconds:fraction when there are only three groups');
  assert.equal(parseTime('00:100:00'), undefined, 'three digits of minutes');
  assert.equal(parseTime('x00:00:01'), undefined);
  assert.equal(parseTime('00:00:01x'), undefined);
  assert.equal(parseTime('00:00:01,'), undefined);
  assert.equal(formatTime(0), '00:00:00.000');
  assert.equal(formatTime(3_599_999), '00:59:59.999');
  assert.equal(formatTime(3_600_000, ','), '01:00:00,000');
  assert.equal(formatTime(1.6), '00:00:00.002');
  assert.equal(formatTime(61_001), '00:01:01.001');
  assert.match(toAss({ cues: [{ start: 3_723_456, end: 3_723_999, text: 'x' }], styles: new Map(), meta: {}, warnings: [] }), /Dialogue: 0,1:02:03\.46,1:02:04\.00,/);
  assert.match(toAss({ cues: [{ start: 1005, end: 1004, text: 'x' }], styles: new Map(), meta: {}, warnings: [] }), /Dialogue: 0,0:00:01\.01,0:00:01\.00,/);
});

test('decodeBytes and detect: BOMs, encodings and the shortest forms recognised', () => {
  assert.equal(decodeBytes(Buffer.from([0xef, 0xbb, 0xbf, 0x41])), 'A');
  assert.equal(decodeBytes(Buffer.from([0xef, 0xbb, 0xbf])), '');
  assert.equal(decodeBytes(Buffer.from([0xef, 0xbb, 0x41])), 'ï»A', 'two bytes of a BOM are not one (Windows-1252)');
  assert.equal(decodeBytes(Buffer.from([0xef, 0x41, 0xbf, 0x41])), 'ïA¿A');
  assert.equal(decodeBytes(Buffer.from([0xff, 0xfe, 0x41, 0x00, 0x42, 0x00])), 'AB');
  assert.equal(decodeBytes(Buffer.from([0xff, 0xfe])), '');
  assert.equal(decodeBytes(Buffer.from([0xfe, 0xff, 0x00, 0x41, 0x00, 0x42])), 'AB');
  assert.equal(decodeBytes(Buffer.from([0xfe, 0xff])), '');
  assert.equal(decodeBytes(Buffer.from([0xff, 0x41])), 'ÿA', 'FF alone is not a BOM');
  assert.equal(decodeBytes(Buffer.from([0xfe, 0x41])), 'þA');
  assert.equal(decodeBytes(Buffer.from('héllo', 'utf8')), 'héllo');
  assert.equal(decodeBytes(Buffer.from([0x68, 0xe9, 0x80, 0x6c])), 'hé€l', 'not UTF-8: Windows-1252, where 0x80 is the euro sign');
  assert.equal(detect('WEBVTT\n'), 'vtt');
  assert.equal(detect('﻿WEBVTT'), 'vtt');
  assert.equal(detect('  \n WEBVTT'), 'vtt');
  assert.equal(detect('NOTWEBVTT'), undefined);
  assert.equal(detect('[Script Info]\n'), 'ass');
  assert.equal(detect('[script info]'), 'ass');
  assert.equal(detect('x [Script Info]'), undefined);
  assert.equal(detect('﻿[Script Info]'), 'ass');
  assert.equal(detect('junk\n[V4+ Styles]\nFormat: Name'), 'ass');
  assert.equal(detect('junk\n  [V4 Styles]\n'), 'ass');
  assert.equal(detect('junk\n[V4++ Styles]\n'), undefined);
  assert.equal(detect('junk [V4+ Styles]'), undefined, 'the section name starts a line');
  assert.equal(detect('<?xml version="1.0"?>\n<tt xmlns="http://www.w3.org/ns/ttml"/>'), 'ttml');
  assert.equal(detect('<tt xmlns="x"/>'), 'ttml');
  assert.equal(detect('<tt>'), 'ttml');
  assert.equal(detect('<tt:tt xmlns:tt="x"/>'), 'ttml');
  assert.equal(detect('<ttx/>'), undefined);
  assert.equal(detect('<?xml version="1.0"?><!-- c --><tt xmlns="x"/>'), 'ttml', 'a comment between the declaration and the root');
  assert.equal(detect('<?xml version="1.0"?><!-- c --><ttx/>'), undefined);
  assert.equal(detect('<?xml version="1.0"?><root><tt>'), 'ttml');
  assert.equal(detect('<?xml version="1.0"?><root>' + ' '.repeat(1900) + '<tt>'), 'ttml');
  assert.equal(detect('<xml><tt>'), undefined);
  assert.equal(detect('<?xml version="1.0"?><root>' + ' '.repeat(2100) + '<tt>'), undefined, 'the root is looked for in the first 2000 characters');
  assert.equal(detect('1\n00:00:01,000 --> 00:00:02,000\nx'), 'srt');
  assert.equal(detect('0:00:01.0 --> 0:00:02.0'), 'srt');
  assert.equal(detect('00:00:01,0-->00:00:02,0'), 'srt', 'no spaces around the arrow');
  assert.equal(detect('00:00:01,0   -->    00:00:02,0'), 'srt');
  assert.equal(detect('00:00:01 --> 00:00:02'), undefined, 'no fraction');
  assert.equal(detect('00:00:01,0000 --> 00:00:02,0'), undefined, 'four digits of fraction');
  assert.equal(detect('00:00:01,0 --> 0:2,0'), undefined);
  assert.equal(detect('nothing here'), undefined);
  assert.equal(detect('a'.repeat(5000) + '\n00:00:01,000 --> 00:00:02,000\nx'), undefined, 'only the start is searched');
  assert.equal(detect('a'.repeat(4900) + '\n00:00:01,000 --> 00:00:02,000\nx'), 'srt');
});

// ---------------------------------------------------------------- SRT, WebVTT, ASS and TTML in detail

test('SRT: cue boundaries, numbers that belong to the next cue, warnings with their line numbers, and the writer', () => {
  const d = parseSrt('1\n00:00:01,000 --> 00:00:02,000\nfirst\n2\n00:00:03,000 --> 00:00:04,000\nsecond\n\n\n\n3\n00:00:05,000 --> 00:00:06,000\n42\nthird');
  assert.deepEqual(d.cues.map((c) => [c.start, c.text]), [[1000, 'first'], [3000, 'second'], [5000, '42\nthird']], 'a bare number before a time line starts the next cue; other numbers are text');
  assert.deepEqual(parseSrt('00:00:01,000 --> 00:00:02,000\n7\n').cues.map((c) => c.text), ['7'], 'a number at the very end is text');
  const bad = parseSrt('1\n00:00:01,000 --> nonsense\ntext\n\n2\n00:00:03,000 --> 00:00:04,000\nok\n');
  assert.deepEqual(bad.cues.map((c) => c.text), ['ok']);
  assert.deepEqual(bad.warnings, ['line 2: the times are not valid']);
  const bad2 = parseSrt('00:00:01,000 --> 00:00:02,000\nok\n\n00:00:xx --> 00:00:04,000\na\nb\n');
  assert.deepEqual(bad2.warnings, ['line 4: the times are not valid']);
  assert.match(parseSrt('00:00:01,000 --> 99:99:99\nx').warnings[0]!, /the times are not valid/, 'either time being bad');
  assert.match(parseSrt('xx --> 00:00:04,000\nx').warnings[0]!, /the times are not valid/);
  assert.deepEqual(parseSrt('00:00:01,000 --> 00:00:02,000\n<b></b>\n').cues, [], 'a cue with no text is dropped');
  assert.deepEqual(parseSrt('00:00:01,000-->00:00:02,000\nx').cues.length, 1);
  assert.deepEqual(parseSrt('  00:00:01,000   -->   00:00:02,000  \nx').cues.length, 1);
  assert.deepEqual(parseSrt('nothing at all').warnings, ['no cues were found']);
  assert.deepEqual(parseSrt('   \n  ').warnings, [], 'an empty file is not a failure');
  assert.deepEqual(parseSrt('').cues, []);
  assert.deepEqual(parseSrt('1\n00:00:01,000 --> 00:00:02,000\nx').warnings, []);
  assert.throws(() => parseSrt('x'.repeat(11), { maxBytes: 10 }), /too large/);
  assert.equal(parseSrt('x'.repeat(10), { maxBytes: 10 }).cues.length, 0, 'exactly the limit is allowed');
  // writing
  const out = toSrt({ cues: [{ start: 1000, end: 2000, text: 'a\n\n\nb &gt; c &amp; d' }, { start: 3000, end: 4000, text: 'x' }], styles: new Map(), meta: {}, warnings: [] });
  assert.equal(out, '1\n00:00:01,000 --> 00:00:02,000\na\nb > c &amp; d\n\n2\n00:00:03,000 --> 00:00:04,000\nx\n');
  assert.equal(toSrt({ cues: [], styles: new Map(), meta: {}, warnings: [] }), '');
});

test('WebVTT: header, blocks, identifiers, settings in both directions', () => {
  const d = parseVtt('WEBVTT - My Title\n\nNOTE a comment\nover two lines\n\nSTYLE\n::cue { color: red }\n\nREGION\nid:r\n\nintro\n00:00:01.000 --> 00:00:02.000 line:10% position:25% align:right\nhello\n\n00:00:03.000 --> 00:00:04.000\nno id\n\ngarbage line\nmore\n\n00:00:05.000 --> bad\nx\n');
  assert.deepEqual(d.meta, { title: 'My Title' });
  assert.deepEqual(d.cues.map((c) => [c.id, c.start, c.text]), [['intro', 1000, 'hello'], [undefined, 3000, 'no id']]);
  assert.deepEqual(d.warnings, ['a block without times was skipped: "garbage line"', 'the times "00:00:05.000 --> bad" are not valid']);
  assert.deepEqual([d.cues[0]!.x, d.cues[0]!.y, d.cues[0]!.align], [25, 10, 6 + 3], 'line 10% is the top, align right');
  assert.deepEqual(parseVtt('WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nx\n').meta, {});
  assert.deepEqual(parseVtt('WEBVTT\tTitle').meta, { title: 'Title' });
  assert.throws(() => parseVtt('WEBVTT-x'), /starts with WEBVTT/, 'the signature is followed by a space, a tab or the end of the line');
  assert.throws(() => parseVtt('WEBVTTX\n\n'), /starts with WEBVTT/);
  assert.throws(() => parseVtt('\nWEBVTT\n'), /starts with WEBVTT/);
  assert.throws(() => parseVtt(''), /starts with WEBVTT/);
  assert.deepEqual(parseVtt('WEBVTT\nHeader: x\nSecond: y\n\n00:00:01.000 --> 00:00:02.000\nx').cues.length, 1, 'header lines up to the first blank line are skipped');
  assert.deepEqual(parseVtt('WEBVTT\n\nNOTE\n00:00:01.000 --> 00:00:02.000\nx\n').cues, [], 'a NOTE block runs to the next blank line');
  assert.deepEqual(parseVtt('WEBVTT\n\nNOTES\n00:00:01.000 --> 00:00:02.000\nx\n').cues.map((c) => c.id), ['NOTES'], 'NOTES is not a note: it is a cue identifier');
  assert.deepEqual(parseVtt('WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n\n00:00:03.000 --> 00:00:04.000\ny').cues.map((c) => c.start), [3000], 'an empty cue is dropped');
  assert.deepEqual(parseVtt('WEBVTT\n\nid1\nid2\n00:00:01.000 --> 00:00:02.000\nx').warnings.length, 1, 'the arrow may be on the first or second line only');
  const s = (settings: string) => parseVtt(`WEBVTT\n\n00:00:01.000 --> 00:00:02.000 ${settings}\nx`).cues[0]!;
  assert.deepEqual([s('align:left').align, s('align:start').align, s('align:right').align, s('align:end').align, s('align:center').align, s('align:middle').align], [1, 1, 3, 3, 2, 2]);
  assert.deepEqual([s('line:0').align, s('line:3').align, s('line:4').align, s('line:-1').align], [8, 8, 2, 2], 'line numbers: the first four lines are the top');
  assert.deepEqual([s('line:0%').y, s('line:50%').y, s('line:100%').y, s('line:150%').y, s('line:-5%').y], [0, 50, 100, 100, 0]);
  assert.deepEqual([s('line:32%').align, s('line:33%').align, s('line:65%').align, s('line:66%').align], [8, 5, 5, 2]);
  assert.deepEqual([s('position:30%').x, s('position:200%').x, s('position:-3%').x, s('position:30').x], [30, 100, 0, undefined]);
  assert.equal(s('position:30%').align, undefined, 'a position alone sets no alignment');
  assert.equal(s('size:50%').align, undefined);
  assert.equal(s('').align, undefined);
  assert.equal(s('line:abc').align, 2, 'an unreadable line leaves the bottom');
  assert.equal(s('line:x%').y, undefined);
  assert.equal(s('align').align, undefined, 'a setting with no value');
  // writing
  const doc = (c: Doc['cues'][number]): Doc => ({ cues: [c], styles: new Map(), meta: {}, warnings: [] });
  assert.equal(toVtt(doc({ start: 0, end: 1000, text: 'x' })), 'WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nx\n');
  assert.equal(toVtt(doc({ start: 0, end: 1000, text: 'x', id: 'cue 1' })), 'WEBVTT\n\ncue 1\n00:00:00.000 --> 00:00:01.000\nx\n');
  assert.equal(toVtt(doc({ start: 0, end: 1000, text: 'x', id: 'a --> b' })), 'WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nx\n', 'an id with an arrow is not written');
  assert.equal(toVtt(doc({ start: 0, end: 1000, text: 'x', id: 'a\nb' })), 'WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nx\n');
  assert.equal(toVtt(doc({ start: 0, end: 1000, text: 'x', id: 'a\rb' })), 'WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nx\n');
  const w = (align: number | undefined, x?: number, y?: number) => toVtt(doc({ start: 0, end: 1000, text: 'x', ...(align !== undefined ? { align } : {}), ...(x !== undefined ? { x } : {}), ...(y !== undefined ? { y } : {}) })).split('\n')[2]!;
  assert.equal(w(1), '00:00:00.000 --> 00:00:01.000 line:-1 align:left');
  assert.equal(w(2), '00:00:00.000 --> 00:00:01.000 line:-1 align:center');
  assert.equal(w(3), '00:00:00.000 --> 00:00:01.000 line:-1 align:right');
  assert.equal(w(5), '00:00:00.000 --> 00:00:01.000 line:50% align:center');
  assert.equal(w(7), '00:00:00.000 --> 00:00:01.000 line:10% align:left');
  assert.equal(w(9), '00:00:00.000 --> 00:00:01.000 line:10% align:right');
  assert.equal(w(8, 30.4, 12.6), '00:00:00.000 --> 00:00:01.000 line:13% position:30% align:center');
  assert.equal(w(undefined, undefined, 40), '00:00:00.000 --> 00:00:01.000 line:40% align:center');
  assert.equal(w(undefined, 30, undefined), '00:00:00.000 --> 00:00:01.000', 'a position with no line or alignment is not written');
  assert.equal(toVtt(doc({ start: 0, end: 1000, text: '<font color="#ff0000">r</font> <b>b</b>' })).split('\n')[3], '<c.cff0000>r</c> <b>b</b>');
  assert.equal(toVtt({ cues: [], styles: new Map(), meta: {}, warnings: [] }), 'WEBVTT\n\n');
  assert.equal(toVtt({ cues: [{ start: 0, end: 1, text: 'a' }, { start: 2, end: 3, text: 'b' }], styles: new Map(), meta: {}, warnings: [] }), 'WEBVTT\n\n00:00:00.000 --> 00:00:00.001\na\n\n00:00:00.002 --> 00:00:00.003\nb\n');
});

test('ASS: colours, style lines, SSA alignment, dialogue fields and override tags', () => {
  assert.deepEqual(parseAssColour('&H00FF8040'), { colour: '#4080ff', opacity: 1 });
  assert.deepEqual(parseAssColour('&HFF000000'), { colour: '#000000', opacity: 0 });
  assert.deepEqual(parseAssColour('&H0000FF&'), { colour: '#ff0000', opacity: 1 }, 'six digits, trailing ampersand');
  assert.deepEqual(parseAssColour('H00FF00'), { colour: '#00ff00', opacity: 1 }, 'the leading ampersand is optional');
  assert.deepEqual(parseAssColour(' 255 '), { colour: '#ff0000', opacity: 1 }, 'decimal');
  assert.deepEqual(parseAssColour('-1'), { colour: '#ffffff', opacity: 0 }, 'a negative decimal is the 32-bit value');
  assert.equal(parseAssColour('&H123456789&'), undefined, 'nine digits');
  assert.equal(parseAssColour('red'), undefined);
  assert.equal(parseAssColour('12x'), undefined);
  assert.equal(parseAssColour('&H&'), undefined);
  assert.equal(assColour('#4080ff'), '&H00FF8040');
  assert.equal(assColour('#4080FF', 0), '&HFFFF8040');
  assert.equal(assColour('#4080ff', 0.5), '&H80FF8040');
  assert.equal(assColour('red'), '&H00FFFFFF', 'what is not #rrggbb is white');
  assert.equal(assColour('#abc'), '&H00FFFFFF');
  const SCRIPT = [
    '[Script Info]', '; a comment', 'Title:  My Script ', 'PlayResX: 640', 'PlayResY: 480', 'Language: en', '',
    '[V4+ Styles]', 'Format: Name, Fontname, Fontsize, PrimaryColour, OutlineColour, BackColour, Bold, Italic, Underline, Outline, Shadow, Alignment, MarginL, MarginR, MarginV',
    'Style: Default,Arial,24,&H00FFFFFF,&H00000000,&H80000000,-1,0,1,2,1,2,10,20,30', 'Style: Top,Georgia,18,&H000000FF,&H00000000,&H00000000,0,-1,0,0,0,8,5,6,7', 'Style:  ,x,1', '',
    '[Events]', 'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    'Dialogue: 0,0:00:01.00,0:00:02.50,Top,,0,0,0,,{\\an7\\i1}Hello, world\\Nsecond\\hline', 'Dialogue: 0,0:00:03.00,0:00:04.00,Default,,0,0,0,,{\\pos(320,240)\\b1}Pos{\\r} plain', 'Dialogue: 0,bad,0:00:04.00,Default,,0,0,0,,x',
  ].join('\n');
  const d = parseAss(SCRIPT);
  assert.deepEqual(d.meta, { title: 'My Script', language: 'en', playResX: 640, playResY: 480 });
  assert.deepEqual(d.styles.get('Default'), { name: 'Default', fontName: 'Arial', fontSize: 24, bold: true, italic: false, underline: true, colour: '#ffffff', outlineColour: '#000000', backColour: '#000000', outline: 2, shadow: 1, align: 2, marginL: 10, marginR: 20, marginV: 30 });
  assert.deepEqual(d.styles.get('Top'), { name: 'Top', fontName: 'Georgia', fontSize: 18, bold: false, italic: true, underline: false, colour: '#ff0000', outlineColour: '#000000', backColour: '#000000', outline: 0, shadow: 0, align: 8, marginL: 5, marginR: 6, marginV: 7 });
  assert.equal(d.styles.size, 2, 'a style with no usable name is skipped');
  assert.deepEqual(d.cues.map((c) => [c.start, c.end, c.text, c.style, c.align, c.x, c.y]), [
    [1000, 2500, 'Hello, world\nsecond\u00a0line', 'Top', 7, undefined, undefined], // the style is italic already, so \i1 adds no mark
    [3000, 4000, 'Pos plain', 'Default', undefined, 50, 50], // Default is bold already
  ]);
  assert.equal(d.warnings.length, 1);
  assert.match(d.warnings[0]!, /an event has times that are not valid: "bad"/);
  const ssa = (a: number) => parseAss(`[V4 Styles]\nFormat: Name, Alignment\nStyle: S,${a}\n`).styles.get('S')!.align;
  assert.deepEqual([1, 2, 3, 5, 6, 7, 9, 10, 11].map(ssa), [1, 2, 3, 7, 8, 9, 4, 5, 6]);
  const v4plus = (a: number) => parseAss(`[V4+ Styles]\nFormat: Name, Alignment\nStyle: S,${a}\n`).styles.get('S')!.align;
  assert.deepEqual([1, 5, 9, 0, 10].map(v4plus), [1, 5, 9, undefined, undefined]);
  assert.equal(parseAss('[V4 Styles]\nFormat: Name, TertiaryColour\nStyle: S,&H0000FF\n').styles.get('S')!.backColour, '#ff0000', 'SSA names the back colour TertiaryColour');
  assert.equal(parseAss('[V4+ Styles]\nFormat: Name, BackColour, TertiaryColour\nStyle: S,&H00FF00,&H0000FF\n').styles.get('S')!.backColour, '#00ff00');
  const flag = (v: string) => parseAss(`[V4+ Styles]\nFormat: Name, Bold\nStyle: S,${v}\n`).styles.get('S')!.bold;
  assert.deepEqual([flag('0'), flag(' 0 '), flag('-1'), flag('1'), flag('')], [false, false, true, true, false]);
  assert.equal(parseAss('[V4+ Styles]\nFormat: Name, Bold\nStyle: S\n').styles.get('S')!.bold, undefined, 'a field the line lacks is absent');
  assert.equal(parseAss('[V4+ Styles]\nStyle: S,1\n').styles.size, 0, 'a style line before any Format');
  assert.deepEqual(parseAss('[Script Info]\nTitle: x\n').warnings, ['no events were found']);
  assert.deepEqual(parseAss('').warnings, []);
  assert.deepEqual(parseAss('[Events]\nFormat: Start, End, Text\nDialogue: 0:00:01.00,0:00:02.00,a,b,c\n').cues.map((c) => c.text), ['a,b,c'], 'commas in the last field are text');
  assert.deepEqual(parseAss('[Events]\nFormat: Start, End, Text\nDialogue: 0:00:01.00,0:00:02.00,{\\p1}m 0 0 l 10 10{\\p0}kept\n').cues.map((c) => c.text), ['kept'], 'drawings are dropped');
  const t = (text: string, base = '') => parseAss(`${base}[Events]\nFormat: Start, End, Text\nDialogue: 0:00:01.00,0:00:02.00,${text}\n`).cues[0];
  assert.equal(t('{\\b1}a{\\b0}b')!.text, '<b>a</b>b');
  assert.equal(t('{\\i1}a{\\i0}b{\\u1}c{\\u0}d')!.text, '<i>a</i>b<u>c</u>d');
  assert.equal(t('{\\b700}a')!.text, '<b>a</b>');
  assert.equal(t('{\\b1}a{\\b}b')!.text, '<b>a</b>b', 'a bare \\b turns bold off');
  assert.equal(t('{\\c&H0000FF&}a{\\c}b')!.text, '<font color="#ff0000">a</font>b');
  assert.equal(t('{\\1c&H00FF00&}a')!.text, '<font color="#00ff00">a</font>');
  assert.equal(t('{\\1c&H00FF00&}a{\\r}b')!.text, '<font color="#00ff00">a</font>b');
  assert.equal(t('{\\an3}a')!.align, 3);
  assert.equal(t('{\\a2}a')!.align, 2);
  assert.equal(t('{\\a5}a')!.align, 7);
  assert.equal(t('{\\a9}a')!.align, 4);
  assert.equal(t('{\\a11}a')!.align, 6);
  assert.equal(t('{\\pos( 192 , 144 )}a')!.x, 50);
  assert.deepEqual([t('{\\pos(-100,1000)}a')!.x, t('{\\pos(-100,1000)}a')!.y], [0, 100], 'positions clamp to the frame');
  const small = '[Script Info]\nPlayResX: 192\nPlayResY: 144\n';
  assert.deepEqual([t('{\\pos(96,72)}a', small)!.x, t('{\\pos(96,72)}a', small)!.y], [50, 50]);
  assert.equal(t('a\\nb')!.text, 'a\nb');
  assert.equal(t('a\\Nb')!.text, 'a\nb');
  assert.equal(t('{\\fnArial\\fs30}a')!.text, 'a', 'tags that are not understood are dropped');
  assert.equal(t('{comment}a')!.text, 'a');
  assert.equal(t('a{\\b1}b{\\b0}')!.text, 'a<b>b</b>');
  const bold = '[V4+ Styles]\nFormat: Name, Bold, Italic, Underline\nStyle: Default,-1,-1,-1\n';
  assert.equal(t('plain', bold)!.text, 'plain', 'a style that is bold already does not mark every run');
  assert.equal(t('{\\r}plain', bold)!.text, 'plain');
});

test('ASS output: the header, one style line per style, one dialogue line per cue, with every separator kept out of the text', () => {
  const doc: Doc = { cues: [{ start: 1000, end: 2500, text: '<b>bold</b> a,b\nnext {x}', align: 8, x: 50, y: 25, style: 'Top, left' }, { start: 3000, end: 4000, text: '<font color="#ff0000"><i><u>x</u></i></font> y' }], styles: new Map([['Top, left', { name: 'Top, left', fontName: 'Fo,nt', fontSize: 30, bold: true, italic: true, underline: true, colour: '#102030', outlineColour: '#405060', backColour: '#708090', outline: 3, shadow: 4, align: 8, marginL: 1, marginR: 2, marginV: 3 }]]), meta: { title: 'T,\nx', playResX: 640, playResY: 480 }, warnings: [] };
  const out = toAss(doc);
  const lines = out.split('\n');
  assert.deepEqual(lines.slice(0, 6), ['[Script Info]', 'Title: T  x', 'ScriptType: v4.00+', 'PlayResX: 640', 'PlayResY: 480', 'WrapStyle: 0']);
  assert.ok(lines.includes('Style: Top  left,Fo nt,30,&H00302010,&H00302010,&H00605040,&H00908070,-1,-1,-1,0,100,100,0,0,1,3,4,8,1,2,3,1'));
  assert.ok(lines.includes('Style: Default,Arial,20,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,2,0,2,10,10,10,1'), 'a Default style is added when there is none');
  assert.ok(lines.includes('Dialogue: 0,0:00:01.00,0:00:02.50,Top  left,,0,0,0,,{\\an8\\pos(320,120)}{\\b1}bold{\\r} a,b\\Nnext (x)'));
  assert.ok(lines.includes('Dialogue: 0,0:00:03.00,0:00:04.00,Default,,0,0,0,,{\\i1\\u1\\c&H0000FF&}x{\\r}\\hy'));
  assert.equal(out.endsWith('\n'), true);
  assert.equal(parseAss(out).cues.length, 2);
  assert.equal(toAss({ cues: [], styles: new Map(), meta: {}, warnings: [] }).split('\n').filter((l) => l.startsWith('Title:')).length, 0);
  assert.match(toAss({ cues: [], styles: new Map(), meta: {}, warnings: [] }), /PlayResX: 384\nPlayResY: 288/);
});

test('TTML: time expressions, styles by reference, mixed content, and the writer', () => {
  assert.equal(parseTtmlTime('00:00:01.500'), 1500);
  assert.equal(parseTtmlTime('10:00:00'), 36_000_000);
  assert.equal(parseTtmlTime('1:00:00'), undefined, 'hours are at least two digits');
  assert.equal(parseTtmlTime('00:00:01:15', 25), 1600);
  assert.equal(parseTtmlTime('00:00:01:15.5', 30), 1500, 'sub-frames are ignored');
  assert.equal(parseTtmlTime('00:00:01.5x'), undefined);
  assert.equal(parseTtmlTime(' 00:00:01.5 '), 1500);
  assert.equal(parseTtmlTime('1.5h'), 5_400_000);
  assert.equal(parseTtmlTime('2m'), 120_000);
  assert.equal(parseTtmlTime('1.5s'), 1500);
  assert.equal(parseTtmlTime('250ms'), 250);
  assert.equal(parseTtmlTime('3f', 30), 100);
  assert.equal(parseTtmlTime('5000t', 30, 10_000), 500);
  assert.equal(parseTtmlTime('1.5'), undefined);
  assert.equal(parseTtmlTime('s'), undefined);
  assert.equal(parseTtmlTime('1x'), undefined);
  assert.equal(parseTtmlTime('x1s'), undefined);
  assert.equal(parseTtmlTime('1sx'), undefined);
  assert.equal(parseTtmlTime('-1s'), undefined);
  const TT = (attrs: string, body: string) => `<?xml version="1.0"?><tt xmlns="http://www.w3.org/ns/ttml" xmlns:tts="http://www.w3.org/ns/ttml#styling" xmlns:ttp="http://www.w3.org/ns/ttml#parameter" xmlns:xml="http://www.w3.org/XML/1998/namespace" ${attrs}>${body}</tt>`;
  const rates = (attrs: string, begin: string) => parseTtml(TT(attrs, `<body><div><p begin="${begin}" end="${begin}">x</p></div></body>`)).cues[0]?.start;
  assert.equal(rates('ttp:frameRate="25"', '00:00:01:10'), 1400);
  assert.equal(rates('ttp:frameRate="30" ttp:frameRateMultiplier="1000 1001"', '00:00:01:15'), Math.round(1000 + (15 / (30 * 1000 / 1001)) * 1000));
  assert.equal(rates('ttp:frameRate="30" ttp:frameRateMultiplier="1 1"', '00:00:01:15'), 1500);
  assert.equal(rates('ttp:frameRate="30" ttp:frameRateMultiplier="1000"', '00:00:01:15'), 1500, 'a multiplier of one number is ignored');
  assert.equal(rates('ttp:frameRate="30" ttp:frameRateMultiplier="1 0"', '00:00:01:15'), 1500, 'a zero divisor is ignored');
  assert.equal(rates('ttp:tickRate="1000"', '2500t'), 2500);
  assert.equal(rates('', '00:00:01:15'), 1500, 'thirty frames a second when nothing says');
  const d = parseTtml(TT('xml:lang="fr"', `<head><styling><style xml:id="s1" tts:fontWeight="bold" tts:color="red"/><style xml:id="s2" style="s1" tts:fontStyle="italic" tts:textDecoration="underline"/></styling></head><body><div begin="10s"><p xml:id="p1" begin="1s" end="2s" style="s2" tts:textAlign="right">a <span tts:color="#00f">b</span> c<br/>d</p><p begin="3s" dur="1.5s" tts:textAlign="left">e</p><p begin="5s" tts:textAlign="end">no end</p><p begin="6s" end="7s"> </p></div></body>`));
  assert.equal(d.meta.language, 'fr');
  assert.deepEqual(d.cues.map((c) => [c.id, c.start, c.end, c.align]), [['p1', 11_000, 12_000, 3], [undefined, 13_000, 14_500, 1]]);
  assert.equal(d.cues[0]!.text, '<font color="#ff0000"><b><i><u>a </u></i></b></font><font color="#0000ff"><b><i><u>b</u></i></b></font><font color="#ff0000"><b><i><u> c</u></i></b></font>\n<font color="#ff0000"><b><i><u>d</u></i></b></font>');
  assert.deepEqual(d.warnings, ['a paragraph without usable begin and end was skipped']);
  assert.equal(d.cues[1]!.text, 'e');
  assert.equal(parseTtml(TT('', '<body><div><p begin="1s" end="2s" tts:textAlign="center">x</p></div></body>')).cues[0]!.align, undefined);
  assert.equal(parseTtml(TT('', '<body><div><p begin="1s" end="2s">x</p></div></body>')).meta.language, undefined);
  assert.equal(parseTtml(TT('', '<body><div><p begin="1s" end="2s">  a \n   b  </p></div></body>')).cues[0]!.text, 'a b', 'white space collapses');
  assert.equal(parseTtml(TT('', '<body><div><p begin="1s" end="2s" xml:space="preserve">a  b</p></div></body>')).cues[0]!.text, 'a  b');
  assert.equal(parseTtml(TT('', '<body><div><p begin="1s" end="2s" xml:space="preserve">a<span xml:space="default">  b</span></p></div></body>')).cues[0]!.text, 'a b');
  assert.equal(parseTtml(TT('', '<body><div><p begin="1s" end="2s">a<!-- c --><![CDATA[<b>&]]>z</p></div></body>')).cues[0]!.text, 'a&lt;b&gt;&amp;z', 'comments vanish and CDATA is text');
  assert.equal(parseTtml(TT('', '<body><div><p begin="1s" end="2s">a<other>hidden</other>b</p></div></body>')).cues[0]!.text, 'ab');
  assert.equal(parseTtml(TT('', '<body><div><p begin="1s" end="2s" style="nosuch">x</p></div></body>')).cues[0]!.text, 'x');
  assert.equal(parseTtml(TT('', '<body><div><p begin="1s" end="2s" tts:fontStyle="oblique">x</p></div></body>')).cues[0]!.text, '<i>x</i>');
  assert.equal(parseTtml(TT('', '<body><div><p begin="1s" end="2s" tts:fontWeight="normal" tts:textDecoration="none">x</p></div></body>')).cues[0]!.text, 'x');
  assert.equal(parseTtml(TT('', '<body><div><p begin="1s" end="2s" tts:color="notacolour">x</p></div></body>')).cues[0]!.text, 'x');
  assert.equal(parseTtml(TT('', '<body><div begin="1s"><div begin="2s"><p begin="3s" end="4s">x</p></div></div></body>')).cues[0]!.start, 6000, 'begin offsets add up');
  assert.equal(parseTtml(TT('', '<body><div><p begin="1s" end="2s">x</p></div></body>').replace('<tt ', '<tt  ')).cues.length, 1);
  assert.throws(() => parseTtml('<tt xmlns="http://example.com/other"/>'), /not a TTML document/);
  assert.throws(() => parseTtml('<other xmlns="http://www.w3.org/ns/ttml"/>'), /not a TTML document/);
  assert.throws(() => parseTtml('<tt xmlns="http://www.w3.org/ns/ttml">'), /not well-formed XML/);
  assert.throws(() => parseTtml('<!DOCTYPE tt [<!ENTITY x "y">]><tt xmlns="http://www.w3.org/ns/ttml"/>'), SubtitleError);
  assert.throws(() => parseTtml('x'.repeat(11), { maxBytes: 10 }), /too large/);
  // the writer
  const doc: Doc = { cues: [{ start: 1000, end: 2000, text: '<b>bold</b> &amp; <font color="#ff0000"><i><u>x</u></i></font>\nline2', id: 'c1', align: 3 }, { start: 3000, end: 4000, text: 'plain', id: '1bad id', align: 2 }, { start: 5000, end: 6000, text: 'x', align: 1 }, { start: 7000, end: 8000, text: 'y', align: 4 }], styles: new Map(), meta: { language: 'de"x' }, warnings: [] };
  const out = toTtml(doc);
  assert.match(out, /^<\?xml version="1\.0" encoding="UTF-8"\?>\n<tt xmlns="http:\/\/www\.w3\.org\/ns\/ttml" xmlns:tts="http:\/\/www\.w3\.org\/ns\/ttml#styling" xmlns:ttp="http:\/\/www\.w3\.org\/ns\/ttml#parameter" xml:lang="de&quot;x"><body><div>\n/);
  assert.match(out, /<p xml:id="c1" begin="00:00:01\.000" end="00:00:02\.000" tts:textAlign="right"><span tts:fontWeight="bold">bold<\/span> &amp; <span tts:fontStyle="italic" tts:textDecoration="underline" tts:color="#ff0000">x<\/span><br\/>line2<\/p>/);
  assert.match(out, /<p begin="00:00:03\.000" end="00:00:04\.000" tts:textAlign="center">plain<\/p>/, 'an id that is not an XML name is left out');
  assert.match(out, /tts:textAlign="left">x<\/p>/);
  assert.match(out, /tts:textAlign="left">y<\/p>/);
  assert.match(out, /<\/div><\/body><\/tt>\n$/);
  assert.match(toTtml({ cues: [], styles: new Map(), meta: {}, warnings: [] }), /xml:lang="und"/);
  assert.equal(parseTtml(out).cues.length, 4);
});

test('timing changes: shift, stretch, frame rates, two-point sync, repair, overlaps, merge', () => {
  const mk = (...c: [number, number, string?][]): Doc => ({ cues: c.map(([start, end, text]) => ({ start, end, text: text ?? 'x' })), styles: new Map(), meta: {}, warnings: ['w'] });
  const t = (d: Doc) => d.cues.map((c) => [c.start, c.end]);
  assert.deepEqual(t(shift(mk([1000, 2000], [3000, 4000]), 500)), [[1500, 2500], [3500, 4500]]);
  assert.deepEqual(t(shift(mk([1000, 2000], [3000, 4000]), 500.4)), [[1500, 2500], [3500, 4500]], 'rounded to whole milliseconds');
  assert.deepEqual(t(shift(mk([1000, 2000], [3000, 4000]), 500, { from: 3000 })), [[1000, 2000], [3500, 4500]], 'only from the start point on, itself included');
  assert.deepEqual(t(shift(mk([1000, 2000], [3000, 4000]), -500, { from: 3000 })), [[1000, 2000], [2500, 3500]]);
  assert.deepEqual(t(shift(mk([1000, 2000], [3000, 4000]), -1500)), [[0, 500], [1500, 2500]], 'one that starts before zero starts at zero');
  assert.deepEqual(t(shift(mk([1000, 2000], [3000, 4000]), -2000)), [[1000, 2000]].slice(0, 0).concat([[1000, 2000]]).slice(0, 1), 'one that ends at zero is dropped');
  assert.equal(shift(mk([1000, 2000]), 0).warnings[0], 'w', 'warnings stay');
  assert.throws(() => shift(mk([1, 2]), Number.NaN), /not a number/);
  assert.deepEqual(t(stretch(mk([1000, 2000]), 1.5)), [[1500, 3000]]);
  assert.deepEqual(t(stretch(mk([1001, 2001]), 0.5)), [[501, 1001]], 'rounded');
  assert.throws(() => stretch(mk([1, 2]), 0), /above zero/);
  assert.throws(() => stretch(mk([1, 2]), -1), /above zero/);
  assert.throws(() => stretch(mk([1, 2]), Number.NaN), /above zero/);
  assert.deepEqual(t(changeFrameRate(mk([1000, 2000]), 25, 24)), [[1042, 2083]]);
  assert.throws(() => changeFrameRate(mk([1, 2]), 0, 24), /frame rates/);
  assert.throws(() => changeFrameRate(mk([1, 2]), 25, 0), /frame rates/);
  assert.throws(() => changeFrameRate(mk([1, 2]), 25, Number.NaN), /frame rates/);
  assert.deepEqual(t(syncTwoPoints(mk([1000, 2000], [11_000, 12_000]), { from: 1000, to: 2000 }, { from: 11_000, to: 22_000 })), [[2000, 4000], [22_000, 24_000]]);
  assert.deepEqual(t(syncTwoPoints(mk([1000, 2000], [11_000, 12_000]), { from: 1000, to: 3000 }, { from: 11_000, to: 13_000 })), [[3000, 4000], [13_000, 14_000]], 'a plain shift');
  // repair
  const r = (d: Doc, o = {}) => t(repair(d, o));
  assert.deepEqual(r(mk([2000, 3000], [0, 1000])), [[0, 1000], [2000, 3000]], 'sorted');
  assert.deepEqual(r(mk([0, 100])), [[0, 500]], 'a minimum of half a second');
  assert.deepEqual(r(mk([0, 100]), { minDurationMs: 1000 }), [[0, 1000]]);
  assert.deepEqual(r(mk([0, 20_000])), [[0, 10_000]], 'a maximum of ten seconds');
  assert.deepEqual(r(mk([0, 20_000]), { maxDurationMs: 3000 }), [[0, 3000]]);
  assert.deepEqual(r(mk([0, 0])), [[0, 500]], 'a cue that ends where it starts');
  assert.deepEqual(r(mk([1000, 500])), [[1000, 1500]], 'one that ends before it starts');
  assert.deepEqual(r(mk([0, 3000], [2000, 4000])), [[0, 2000], [2000, 4000]], 'overlaps are trimmed');
  assert.deepEqual(r(mk([0, 3000], [2000, 4000]), { minGapMs: 100 }), [[0, 1900], [2000, 4000]]);
  assert.deepEqual(r(mk([0, 3000], [2000, 4000]), { trimOverlaps: false }), [[0, 3000], [2000, 4000]]);
  assert.deepEqual(r(mk([0, 3000], [0, 4000])), [[0, 1], [0, 4000]], 'two cues starting together: the first keeps a millisecond');
  assert.deepEqual(r(mk([0, 100], [200, 1000])), [[0, 200], [200, 1000]], 'a short cue is held to the next one');
  assert.deepEqual(r(mk([5, 6, 'b'], [5, 6, 'a'])).length, 2);
  assert.deepEqual(repair(mk([5, 9, 'b'], [5, 9, 'a'])).cues.map((c) => c.text), ['b', 'a'], 'a stable sort');
  assert.deepEqual(repair(mk([5, 9, 'b'], [5, 7, 'a'])).cues.map((c) => c.text), ['a', 'b'], 'ties on the start go by the end');
  // overlaps
  assert.deepEqual(overlaps(mk([0, 3000], [2000, 4000], [5000, 6000])), [{ a: 0, b: 1, ms: 1000 }]);
  assert.deepEqual(overlaps(mk([0, 5000], [1000, 2000], [1500, 6000])), [{ a: 0, b: 1, ms: 1000 }, { a: 0, b: 2, ms: 3500 }, { a: 1, b: 2, ms: 500 }]);
  assert.deepEqual(overlaps(mk([0, 1000], [1000, 2000])), [], 'touching is not overlapping');
  assert.deepEqual(overlaps(mk([2000, 3000], [0, 2500])), [{ a: 1, b: 0, ms: 500 }], 'indexes are the original ones');
  assert.deepEqual(overlaps(mk()), []);
  // merge
  const a: Doc = { cues: [{ start: 2000, end: 3000, text: 'a2' }, { start: 0, end: 1000, text: 'a0' }], styles: new Map([['S', { name: 'S', fontName: 'A' }], ['T', { name: 'T' }]]), meta: { title: 'A', language: 'en' }, warnings: ['wa'] };
  const b: Doc = { cues: [{ start: 1000, end: 2000, text: 'b1' }, { start: 2000, end: 2500, text: 'b2' }], styles: new Map([['S', { name: 'S', fontName: 'B' }], ['U', { name: 'U' }]]), meta: { title: 'B', playResX: 100 }, warnings: ['wb'] };
  const m = merge(a, b);
  assert.deepEqual(m.cues.map((c) => c.text), ['a0', 'b1', 'a2', 'b2'], 'by start; ties keep the first document first');
  assert.equal(m.styles.get('S')!.fontName, 'A', 'the first document wins a name clash');
  assert.deepEqual([...m.styles.keys()].sort(), ['S', 'T', 'U']);
  assert.deepEqual(m.meta, { title: 'A', language: 'en', playResX: 100 });
  assert.deepEqual(m.warnings, ['wa', 'wb']);
  assert.deepEqual(activeAt(m, 2000).map((c) => c.text), ['a2', 'b2'], 'a cue is showing from its start, up to but not at its end');
  assert.deepEqual(activeAt(m, 1999).map((c) => c.text), ['b1']);
  assert.deepEqual(activeAt(m, 3000).map((c) => c.text), []);
});

test('burn-in plan and the ffmpeg filter text', () => {
  const doc: Doc = { cues: [{ start: 0, end: 1000, text: '<b>x</b>', style: 'S', x: 50, y: 25 }, { start: 1000, end: 2000, text: 'y', style: 'Missing', align: 7 }], styles: new Map([['Default', { name: 'Default', fontName: 'Arial', fontSize: 10, outline: 1, shadow: 2, marginL: 4, marginR: 6, marginV: 8, colour: '#112233', outlineColour: '#445566', align: 2, bold: true }], ['S', { name: 'S', fontSize: 20, italic: true, underline: true, align: 8 }]]), meta: { playResX: 100, playResY: 50 }, warnings: [] };
  const plan = burnInPlan(doc, { width: 200, height: 100 });
  assert.deepEqual(plan.warnings, ['style "Missing" is not defined; the default is used']);
  assert.deepEqual(plan.events[0]!.style, { fontName: 'Arial', fontSize: 40, colour: '#112233', outlineColour: '#445566', outline: 2, shadow: 0 + 4, align: 8, marginL: 8, marginR: 12, marginV: 16 }, 'sizes scale by the height, margins by the width and the height');
  assert.deepEqual(plan.events[0]!.runs, [{ text: 'x', bold: true, italic: true, underline: true, colour: '#112233' }]);
  assert.deepEqual(plan.events[0]!.at, { x: 100, y: 25 });
  assert.equal(plan.events[1]!.style.align, 7, 'a cue alignment beats the style');
  assert.equal(plan.events[1]!.at, undefined);
  const bare = burnInPlan({ cues: [{ start: 0, end: 1, text: 'z' }], styles: new Map(), meta: {}, warnings: [] }, { width: 384, height: 288, defaults: { fontName: 'Mono', colour: '#abcdef' } });
  assert.deepEqual(bare.events[0]!.style, { fontName: 'Mono', fontSize: 20, colour: '#abcdef', outlineColour: '#000000', outline: 2, shadow: 0, align: 2, marginL: 10, marginR: 10, marginV: 10 });
  assert.deepEqual(bare.events[0]!.runs, [{ text: 'z', bold: false, italic: false, underline: false, colour: '#abcdef' }]);
  for (const bad of [{ width: 0, height: 10 }, { width: 10, height: 0 }, { width: 16385, height: 10 }, { width: 10, height: 16385 }, { width: Number.NaN, height: 10 }, { width: 10, height: -1 }]) assert.throws(() => burnInPlan(doc, bad), /video size/);
  assert.doesNotThrow(() => burnInPlan(doc, { width: 16384, height: 16384 }));
  // the filter text
  assert.equal(ffmpegEscape('plain'), 'plain');
  assert.equal(ffmpegEscape("a:b'c\\d"), "a\\\\:b\\\\\\'c\\\\\\\\d", 'colons are escaped once, quotes and backslashes twice');
  assert.equal(ffmpegEscape('a[b],c;d'), 'a\\[b\\]\\,c\\;d');
  assert.throws(() => ffmpegEscape('a\nb'), /control character/);
  assert.throws(() => ffmpegEscape('a\u0000b'), /control character/);
  assert.throws(() => ffmpegEscape('a\u001fb'), /control character/);
  assert.equal(ffmpegEscape('a b\u007f'), 'a b\u007f');
  assert.equal(forceStyle({ fontName: 'A,B=C\\D', fontSize: 20.4, colour: '#ff0000', outlineColour: '#00ff00', bold: true, italic: false, outline: 2.6, shadow: 1, align: 8, marginV: 11.5 }), 'FontName=A B C D,FontSize=20,PrimaryColour=&H000000FF,OutlineColour=&H0000FF00,Bold=1,Italic=0,Outline=3,Shadow=1,Alignment=8,MarginV=12');
  assert.equal(forceStyle({}), '');
  assert.equal(forceStyle({ bold: false }), 'Bold=0');
  assert.equal(forceStyle({ outline: 0, shadow: 0, marginV: 0 }), 'Outline=0,Shadow=0,MarginV=0');
  assert.equal(subtitlesFilter('/a b/c.srt'), 'subtitles=filename=/a b/c.srt');
  assert.equal(subtitlesFilter("/it's:here.srt"), "subtitles=filename=/it\\\\\\'s\\\\:here.srt");
  assert.equal(subtitlesFilter('x.srt', { fontsDir: '/f' }), 'subtitles=filename=x.srt:fontsdir=/f');
  assert.equal(subtitlesFilter('x.srt', { style: { bold: true, fontName: 'A' } }), 'subtitles=filename=x.srt:force_style=FontName=A\\,Bold=1');
  assert.equal(subtitlesFilter('x.srt', { fontsDir: '/f', style: { italic: true } }), 'subtitles=filename=x.srt:fontsdir=/f:force_style=Italic=1');
});

test('smaller edges: BOM lookalikes, blank-looking header lines, section and style lines that only look right, and TTML structure', () => {
  assert.equal(decodeBytes(Buffer.from([0x41, 0xfe, 0x42])), 'AþB', 'FE in second place is no byte order mark unless FF is first');
  assert.equal(decodeBytes(Buffer.from([0x41, 0xff, 0x42])), 'AÿB');
  assert.equal(decodeBytes(Buffer.from([0x41, 0xff, 0xfe])), 'Aÿþ');
  assert.equal(parseVtt('WEBVTT\n \n00:00:01.000 --> 00:00:02.000\nx').cues.length, 1, 'a line of spaces ends the header');
  assert.equal(assColour('#4080ffaa'), '&H00FFFFFF');
  assert.equal(assColour('x#4080ff'), '&H00FFFFFF');
  assert.equal(parseAss('[Script Info]\n[Events] junk\nTitle: T\n').meta.title, 'T', 'a bracket line with something after it is not a section');
  assert.equal(parseAss('[Script Info]\n[Events]\nTitle: T\n').meta.title, undefined);
  assert.equal(parseAss('[V4+ Styles]\nFormat: Name, Fontname\nStyle: A,Arial\nComment: B,Arial\nWrapStyle: C,x\n').styles.size, 1, 'only Style lines make styles');
  const stray = `<tt xmlns="http://www.w3.org/ns/ttml"><p begin="9s" end="10s">stray</p><body><div><p begin="1s" end="2s">in body</p></div></body></tt>`;
  assert.deepEqual(parseTtml(stray).cues.map((c) => plainText(c)), ['in body'], 'when there is a body, paragraphs outside it are not cues');
  assert.deepEqual(parseTtml(`<tt xmlns="http://www.w3.org/ns/ttml"><div><p begin="1s" end="2s">no body</p></div></tt>`).cues.map((c) => plainText(c)), ['no body'], 'with no body the root is searched');
  const two = toTtml({ cues: [{ start: 0, end: 1000, text: 'a' }, { start: 2000, end: 3000, text: 'b' }], styles: new Map(), meta: {}, warnings: [] });
  assert.ok(two.includes('<div>\n<p begin="00:00:00.000" end="00:00:01.000">a</p>\n<p begin="00:00:02.000" end="00:00:03.000">b</p>\n</div>'));
  assert.equal(parseSrt('1\n00:00:01,000 --> 00:00:02,000\nx\n \n2\n00:00:03,000 --> 00:00:04,000\ny').cues.length, 2, 'a line of spaces ends a cue');
  assert.equal(parseAss('[Events]\nFormat: Start, End, Text\nDialogue: 0:00:01.00,0:00:02.00,x\n').cues.length, 1);
});
