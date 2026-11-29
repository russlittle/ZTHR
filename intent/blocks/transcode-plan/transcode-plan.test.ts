import assert from 'node:assert/strict';
import { test } from 'node:test';
import { probe } from '../iso-bmff-probe/index.ts';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Probe } from '../iso-bmff-probe/index.ts';
import { escapeFilterGraphValue, escapeFilterValue, ffmpegArgs, ladderFor, LIMITS, mediaFromProbe, plan, PlanError, PROFILES } from './index.ts';
import type { MediaInfo } from './index.ts';

const h264 = (over: Partial<NonNullable<MediaInfo['video']>> = {}): NonNullable<MediaInfo['video']> => ({ codec: 'h264', profile: 'high', level: 40, width: 1920, height: 1080, fps: 30, bitrate: 6_000_000, bitDepth: 8, ...over });
const media = (over: Partial<MediaInfo> = {}): MediaInfo => ({ container: 'mp4', durationSeconds: 100, video: h264(), audio: [{ codec: 'aac', channels: 2, bitrate: 128_000 }], subtitles: [], ...over });
const chrome = PROFILES['chrome']!;
const { hls: _noHls, ...chromeNoHls } = chrome;
const bare = (codec: 'hevc' | 'h264'): NonNullable<MediaInfo['video']> => ({ codec, width: 1920, height: 1080, fps: 30, bitrate: 6_000_000, bitDepth: 8 });
const safari = PROFILES['safari']!;
const tv = PROFILES['android-tv-basic']!;
const codes = (p: ReturnType<typeof plan>) => p.reasons.map((x) => x.code);

// ------------------------------------------------------------ the decision

test('direct play when the container, video and audio are all taken as they are', () => {
  const p = plan(media(), chrome);
  assert.equal(p.mode, 'direct-play');
  assert.deepEqual([p.videoAction, p.audioAction, p.subtitleAction], ['copy', 'copy', 'none']);
  assert.deepEqual(p.reasons, []);
  assert.equal(p.target, undefined);
});

test('remux when only the container is wrong: video and audio are copied into one the device plays', () => {
  const p = plan(media({ container: 'mkv' }), chrome);
  assert.equal(p.mode, 'remux');
  assert.deepEqual(codes(p), ['ContainerNotSupported']);
  assert.equal(p.container, 'mp4');
  assert.deepEqual([p.videoAction, p.audioAction], ['copy', 'copy']);
});

test('remux when only the audio must change: the video is copied and the audio re-encoded', () => {
  const p = plan(media({ audio: [{ codec: 'ac3', channels: 6 }] }), chrome);
  assert.equal(p.mode, 'remux');
  assert.deepEqual(codes(p), ['AudioCodecNotSupported']);
  assert.deepEqual([p.videoAction, p.audioAction], ['copy', 'transcode']);
  assert.equal(plan(media({ audio: [{ codec: 'aac', channels: 8 }] }), chrome).audioReasons[0]!.code, 'AudioChannelsNotSupported');
});

test('transcode when the video codec is not supported, with the codec the device does take as the target', () => {
  const p = plan(media({ video: bare('hevc') }), chrome);
  assert.equal(p.mode, 'transcode');
  assert.deepEqual(p.videoReasons.map((x) => x.code), ['VideoCodecNotSupported']);
  assert.equal(p.target!.codec, 'h264');
  assert.equal(p.videoAction, 'transcode');
  assert.equal(plan(media({ video: h264({ codec: 'hevc' }) }), safari).mode, 'direct-play');
  assert.equal(p.reasons[0]!.message, 'the video codec is not supported by this device');
});

test('each video limit has its own reason: profile, level, size, frame rate, bit depth, HDR', () => {
  const only = (v: Partial<NonNullable<MediaInfo['video']>>, profile = tv) => plan(media({ video: h264(v) }), profile).videoReasons.map((x) => x.code);
  assert.deepEqual(only({ profile: 'high' }, { ...tv, video: [{ codec: 'h264', maxProfile: 'main' }] }), ['VideoProfileNotSupported']);
  assert.deepEqual(only({ level: 51 }), ['VideoLevelTooHigh']);
  assert.deepEqual(only({ width: 3840, height: 2160 }), ['VideoResolutionTooHigh']);
  assert.deepEqual(only({ fps: 120 }), ['VideoFramerateTooHigh']);
  assert.deepEqual(only({ bitDepth: 10 }), ['VideoBitDepthNotSupported']);
  assert.deepEqual(only({ hdr: true }), ['HdrNotSupported']);
  assert.deepEqual(only({ level: 40 }), []);
  assert.deepEqual(only({ fps: 60 }), []); // exactly at the limit is fine
});

test('a vertical phone video is judged by its displayed size, and the transcode target keeps the aspect ratio with even sides', () => {
  const p = plan(media({ video: h264({ width: 3840, height: 2160, rotation: 90 }) }), tv);
  assert.deepEqual(p.videoReasons.map((x) => x.code), ['VideoResolutionTooHigh']);
  assert.deepEqual([p.target!.width, p.target!.height], [606, 1080]); // shown upright: 2160x3840 scaled to fit 1080 high
  const a = ffmpegArgs(p, { input: '/m/a.mp4', output: '/t/o.mp4' });
  assert.equal(a[a.indexOf('-vf') + 1], 'scale=606:1080'); // applied after the picture is turned upright
  assert.ok(p.target!.width % 2 === 0 && p.target!.height % 2 === 0);
  const landscape = plan(media({ video: h264({ width: 3840, height: 2160 }) }), tv);
  assert.deepEqual([landscape.target!.width, landscape.target!.height], [1920, 1080]);
  const odd = plan(media({ video: h264({ width: 2560, height: 1440 }) }), tv);
  assert.deepEqual([odd.target!.width, odd.target!.height], [1920, 1080]);
});

test('a bitrate above the connection or the device limit forces a transcode down to what fits, leaving room for audio', () => {
  const p = plan(media({ video: h264({ bitrate: 30_000_000 }) }), tv);
  assert.deepEqual(p.videoReasons.map((x) => x.code), ['VideoBitrateTooHigh']);
  assert.equal(p.target!.videoBitrate, 20_000_000 - 128_000);
  const slow = plan(media(), chrome, { maxBitrate: 2_000_000 });
  assert.equal(slow.mode, 'transcode');
  assert.equal(slow.target!.videoBitrate, 2_000_000 - 128_000);
  assert.equal(plan(media({ video: h264({ bitrate: 6_000_000 }) }), chrome, { maxBitrate: 8_000_000 }).mode, 'direct-play');
  assert.equal(plan(media({ video: (({ bitrate: _b, ...rest }) => rest)(h264()) }), chrome, { maxBitrate: 1_000_000 }).mode, 'direct-play'); // unknown bitrate cannot be judged
});

test('subtitles the device cannot show are burned in, which forces a transcode; ones it can show stay external', () => {
  const m = media({ subtitles: [{ format: 'ass', language: 'eng' }, { format: 'webvtt', language: 'fra' }] });
  const burn = plan(m, chrome, { subtitleIndex: 0 });
  assert.equal(burn.subtitleAction, 'burn');
  assert.equal(burn.mode, 'transcode');
  assert.deepEqual(burn.subtitleReasons.map((x) => x.code), ['SubtitleNotSupported']);
  const ext = plan(m, chrome, { subtitleIndex: 1 });
  assert.equal(ext.subtitleAction, 'external');
  assert.equal(ext.mode, 'direct-play');
  assert.equal(plan(m, chrome).subtitleAction, 'none');
  assert.throws(() => plan(m, chrome, { subtitleIndex: 5 }), /subtitle track 5 does not exist/);
});

test('audio track choice, forced transcode, silent video, and audio-only media', () => {
  const m = media({ audio: [{ codec: 'ac3', channels: 6 }, { codec: 'aac', channels: 2 }] });
  assert.equal(plan(m, chrome, { audioIndex: 0 }).audioAction, 'transcode');
  assert.equal(plan(m, chrome, { audioIndex: 1 }).audioAction, 'copy');
  assert.throws(() => plan(m, chrome, { audioIndex: 2 }), /audio track 2 does not exist/);
  assert.deepEqual(codes(plan(media(), chrome, { forceTranscode: true })), ['ForcedTranscode']);
  assert.equal(plan(media({ audio: [] }), chrome).audioAction, 'none');
  const song = plan({ container: 'mp4', audio: [{ codec: 'aac', channels: 2 }], subtitles: [] }, chrome);
  assert.deepEqual([song.mode, song.videoAction, song.audioAction], ['direct-play', 'none', 'copy']);
});

// ------------------------------------------------------------ from a probe

test('media information is read from a probe: container, codec, profile and level from the codec string', () => {
  const cat = (...parts: (Uint8Array | number[])[]): Uint8Array => { const out = new Uint8Array(parts.reduce((n, x) => n + x.length, 0)); let o = 0; for (const x of parts) { out.set(x, o); o += x.length; } return out; };
  const u32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
  const u16 = (n: number) => [(n >> 8) & 255, n & 255];
  const str = (s: string) => Array.from(s, (c) => c.charCodeAt(0));
  const box = (t: string, ...p: (Uint8Array | number[])[]) => { const b = cat(...p); return cat(u32(8 + b.length), str(t), b); };
  const fullBox = (t: string, ...p: (Uint8Array | number[])[]) => box(t, [0, 0, 0, 0], ...p);
  const fx = (n: number) => u32(Math.round(n * 65536));
  const M = [...fx(1), ...fx(0), ...fx(0), ...fx(0), ...fx(1), ...fx(0), ...u32(0), ...u32(0), ...u32(0x40000000)];
  const entry = box('avc1', new Array(6).fill(0), u16(1), new Array(16).fill(0), u16(1280), u16(720), u32(0x480000), u32(0x480000), u32(0), u16(1), new Array(32).fill(0), u16(24), u16(0xffff), box('avcC', [1, 0x4d, 0, 0x1f, 0xff, 0xe0, 0]));
  const trak = box('trak', fullBox('tkhd', u32(0), u32(0), u32(1), u32(0), u32(2000), new Array(8).fill(0), u16(0), u16(0), u16(0), u16(0), M, fx(1280), fx(720)),
    box('mdia', fullBox('mdhd', u32(0), u32(0), u32(1000), u32(2000), u16(0x55c4), u16(0)), fullBox('hdlr', u32(0), str('vide'), new Array(12).fill(0), [0]), box('minf', box('stbl', fullBox('stsd', u32(1), entry)))));
  const bytes = cat(box('ftyp', str('isom'), u32(0), str('isom')), box('moov', fullBox('mvhd', u32(0), u32(0), u32(1000), u32(2000), u32(65536), u16(256), new Array(10).fill(0), M, new Array(24).fill(0), u32(2)), trak), box('mdat', [0]));
  const m = mediaFromProbe(probe(bytes));
  assert.equal(m.container, 'mp4');
  assert.deepEqual({ ...m.video! }, { codec: 'h264', profile: 'main', level: 0x1f, width: 1280, height: 720, bitDepth: 8, rotation: 0 });
  assert.equal(m.durationSeconds, 2);
  assert.equal(plan(m, chrome).mode, 'direct-play');
  assert.equal(plan(m, { ...chrome, video: [{ codec: 'h264', maxProfile: 'baseline' }] }).videoReasons[0]!.code, 'VideoProfileNotSupported');
});

// ------------------------------------------------------------ ffmpeg arguments

test('direct play and remux give a stream copy, with faststart for mp4, and the input is a file: path', () => {
  const p = plan(media({ container: 'mkv' }), chrome);
  const a = ffmpegArgs(p, { input: '/media/movie.mkv', output: '/tmp/out.mp4' });
  assert.deepEqual(a, ['-nostdin', '-hide_banner', '-loglevel', 'error', '-y', '-i', 'file:/media/movie.mkv', '-map', '0:v:0', '-map', '0:a:0', '-sn', '-dn', '-map_metadata', '-1', '-c:v', 'copy', '-c:a', 'copy', '-f', 'mp4', '-movflags', '+faststart', '/tmp/out.mp4']);
});

test('a transcode sets codec, bitrate, buffer, scale and pixel format, with the audio re-encoded to what the device takes', () => {
  const p = plan(media({ video: h264({ width: 3840, height: 2160, bitrate: 30_000_000 }), audio: [{ codec: 'ac3', channels: 6 }] }), tv);
  const a = ffmpegArgs(p, { input: '/m/a.mp4', output: '/t/o.mp4', startSeconds: 90.5 });
  assert.deepEqual(a.slice(5, 8), ['-ss', '90.5', '-i']);
  const get = (flag: string) => a[a.indexOf(flag) + 1];
  assert.equal(get('-c:v'), 'libx264');
  assert.equal(get('-vf'), 'scale=1920:1080');
  assert.equal(get('-b:v'), String(20_000_000 - 128_000));
  assert.equal(get('-maxrate'), String(Math.round((20_000_000 - 128_000) * 1.5)));
  assert.equal(get('-bufsize'), String((20_000_000 - 128_000) * 2));
  assert.equal(get('-pix_fmt'), 'yuv420p');
  assert.equal(get('-preset'), 'veryfast');
  assert.equal(get('-c:a'), 'copy'); // the TV takes AC-3 as it is
  assert.equal(a.includes('-ac'), false);
});

test('audio that must change goes to AAC for a device that takes it, with channels capped', () => {
  const p = plan(media({ audio: [{ codec: 'flac', channels: 8 }] }), tv);
  assert.equal(p.audioAction, 'transcode');
  const a = ffmpegArgs(p, { input: '/m/a.mp4', output: '/t/o.mp4' });
  assert.equal(a[a.indexOf('-c:a') + 1], 'aac');
  assert.equal(a[a.indexOf('-ac') + 1], '6');
  assert.equal(a[a.indexOf('-b:a') + 1], '256000');
});

test('HDR is tone-mapped for an SDR device, hardware encoders pick their own codec names, and an impossible one is refused', () => {
  const p = plan(media({ video: h264({ codec: 'hevc', bitDepth: 10, hdr: true }) }), safari.hdr ? { ...safari, hdr: false } : safari);
  const a = ffmpegArgs(p, { input: '/m/a.mp4', output: '/t/o.mp4' });
  assert.match(a[a.indexOf('-vf') + 1]!, /tonemap=tonemap=hable/);
  assert.equal(a[a.indexOf('-c:v') + 1], 'libx265');
  assert.equal(ffmpegArgs(p, { input: '/m/a.mp4', output: '/t/o.mp4', encoder: 'nvenc' })[ffmpegArgs(p, { input: '/m/a.mp4', output: '/t/o.mp4', encoder: 'nvenc' }).indexOf('-c:v') + 1], 'hevc_nvenc');
  const av1 = plan(media({ video: h264({ codec: 'av1' }) }), { ...chrome, video: [{ codec: 'av1' }] }, { maxBitrate: 1_000_000 });
  assert.throws(() => ffmpegArgs(av1, { input: '/m/a.mp4', output: '/t/o.mp4', encoder: 'videotoolbox' }), /cannot make av1/);
});

test('burned-in subtitles go through a filter with the path escaped', () => {
  const m = media({ subtitles: [{ format: 'ass' }] });
  const p = plan(m, chrome, { subtitleIndex: 0 });
  const a = ffmpegArgs(p, { input: "/m/it's: [a],b=c;.mkv", output: '/t/o.mp4' });
  assert.equal(a[a.indexOf('-vf') + 1], "subtitles=filename=/m/it\\\\\\'s\\\\: \\[a\\]\\,b\\\\=c\\;.mkv:si=0");
  assert.equal(escapeFilterValue('a:b'), 'a\\:b');
  assert.throws(() => escapeFilterValue('a\nb'), /control characters/);
});

test('HLS output names the segment type from the profile, with keyframes at the segment length', () => {
  const p = plan(media({ video: h264({ width: 3840, height: 2160, fps: 25 }) }), chrome, { forceTranscode: true });
  const a = ffmpegArgs(p, { input: '/m/a.mp4', output: '/t/index.m3u8', hls: { segmentSeconds: 6, segmentPattern: '/t/seg-%05d.m4s' } });
  const get = (flag: string) => a[a.indexOf(flag) + 1];
  assert.equal(get('-f'), 'hls');
  assert.equal(get('-hls_time'), '6');
  assert.equal(get('-hls_segment_type'), 'fmp4');
  assert.equal(get('-hls_segment_filename'), '/t/seg-%05d.m4s');
  assert.equal(get('-g'), '150');
  assert.equal(get('-sc_threshold'), '0');
  assert.equal(a.at(-1), '/t/index.m3u8');
  const tvPlan = plan(media({ video: h264({ fps: 25, codec: 'hevc' }) }), tv);
  assert.equal(ffmpegArgs(tvPlan, { input: '/m/a.mp4', output: '/t/i.m3u8', hls: { segmentSeconds: 4, segmentPattern: '/t/s%d.ts' } })[ffmpegArgs(tvPlan, { input: '/m/a.mp4', output: '/t/i.m3u8', hls: { segmentSeconds: 4, segmentPattern: '/t/s%d.ts' } }).indexOf('-hls_segment_type') + 1], 'mpegts');
  assert.throws(() => ffmpegArgs(p, { input: '/m/a.mp4', output: '/t/i.m3u8', hls: { segmentSeconds: 0, segmentPattern: '/t/s%d.ts' } }), /between 1 and 30/);
  assert.throws(() => ffmpegArgs(p, { input: '/m/a.mp4', output: '/t/i.m3u8', hls: { segmentSeconds: 6, segmentPattern: '/t/seg.m4s' } }), /needs a counter/);
  assert.throws(() => ffmpegArgs(plan(media(), chromeNoHls), { input: '/m/a.mp4', output: '/t/i.m3u8', hls: { segmentSeconds: 6, segmentPattern: '/t/s%d.ts' } }), /cannot play HLS/);
});

test('hostile paths and options are refused: leading dash, protocols, NUL, bad start time and threads', () => {
  const p = plan(media(), chrome);
  const base = { input: '/m/a.mp4', output: '/t/o.mp4' };
  assert.throws(() => ffmpegArgs(p, { ...base, input: '-i /etc/passwd' }), /begins with "-"/);
  assert.throws(() => ffmpegArgs(p, { ...base, output: '-f' }), /begins with "-"/);
  assert.throws(() => ffmpegArgs(p, { ...base, input: 'concat:/etc/passwd|/m/a.mp4' }), /looks like a URL or protocol/);
  assert.throws(() => ffmpegArgs(p, { ...base, input: 'http://evil.example/x.mp4' }), /URL or protocol/);
  assert.throws(() => ffmpegArgs(p, { ...base, input: '/m/a\u0000.mp4' }), /NUL/);
  assert.throws(() => ffmpegArgs(p, { ...base, input: '' }), /empty/);
  assert.throws(() => ffmpegArgs(p, { ...base, startSeconds: -1 }), /zero or more/);
  assert.throws(() => ffmpegArgs(p, { ...base, startSeconds: NaN }), /zero or more/);
  assert.throws(() => ffmpegArgs(p, { ...base, threads: 1.5 }), /whole number/);
  assert.deepEqual(ffmpegArgs(p, { ...base, input: 'C:\\media\\a.mp4' }).slice(5, 7), ['-i', 'C:\\media\\a.mp4']);
  assert.deepEqual(ffmpegArgs(p, { ...base, input: 'file:/m/a.mp4' }).slice(5, 7), ['-i', 'file:/m/a.mp4']);
  assert.equal(PlanError.name, 'PlanError');
});

// ------------------------------------------------------------ ladder

test('the ladder is the standard one cut to the device: no rung above its size, none above its bitrate', () => {
  const full = ladderFor(media({ video: h264({ width: 3840, height: 2160 }) }), chrome);
  assert.deepEqual(full.map((x) => x.height), [240, 360, 480, 720, 1080, 1440, 2160]);
  const cast = ladderFor(media({ video: h264({ width: 3840, height: 2160 }) }), PROFILES['chromecast']!);
  assert.equal(cast.at(-1)!.height, 1080);
  assert.ok(cast.every((x) => x.bandwidth <= 12_000_000));
  const slow = ladderFor(media(), chrome, { maxBitrate: 3_000_000 });
  assert.deepEqual(slow.map((x) => x.height), [240, 360, 480]); // 720p peaks near 4.5 Mbit/s: above the 3 Mbit/s link
  assert.ok(slow.length >= 1);
  const rotated = ladderFor(media({ video: h264({ width: 1920, height: 1080, rotation: 90 }) }), chrome);
  assert.equal(rotated.at(-1)!.width, 1080);
  assert.throws(() => ladderFor({ container: 'mp4', audio: [], subtitles: [] }, chrome), /no video/);
  assert.throws(() => ladderFor(media(), chromeNoHls), /cannot play HLS/);
});

// ------------------------------------------------------------ hostile metadata and impossible requests

const ffmpegExists = ['/usr/local/bin/ffmpeg', '/usr/bin/ffmpeg'].some((f) => existsSync(f));
const bad = (m: unknown, re: RegExp) => assert.throws(() => plan(m as MediaInfo, chrome), re);

test('media that no real file gives is refused: sizes, rates, durations and bitrates out of range, wrong types, unknown names', () => {
  bad(media({ video: h264({ width: 0 }) }), /video width/);
  bad(media({ video: h264({ height: -1080 }) }), /video height/);
  bad(media({ video: h264({ width: LIMITS.dimension + 1 }) }), /video width/);
  bad(media({ video: h264({ width: 1920.5 }) }), /whole number/);
  bad(media({ video: h264({ width: NaN }) }), /video width/);
  bad(media({ video: h264({ width: Infinity }) }), /video width/);
  bad(media({ video: h264({ fps: 0 }) }), /frame rate/);
  bad(media({ video: h264({ fps: 5000 }) }), /frame rate/);
  bad(media({ video: h264({ bitrate: -5 }) }), /video bitrate/);
  bad(media({ video: h264({ bitrate: 1e12 }) }), /video bitrate/);
  bad(media({ video: h264({ bitDepth: 99 }) }), /bit depth/);
  bad(media({ video: h264({ rotation: 45 as 90 }) }), /rotation/);
  bad(media({ video: h264({ profile: 'ultra' as 'high' }) }), /profile/);
  bad(media({ durationSeconds: -1 }), /durationSeconds/);
  bad(media({ durationSeconds: LIMITS.durationSeconds + 1 }), /durationSeconds/);
  bad(media({ durationSeconds: NaN }), /durationSeconds/);
  bad(media({ audio: [{ codec: 'aac', channels: 0 }] }), /audio channels/);
  bad(media({ audio: [{ codec: 'aac', channels: LIMITS.channels + 1 }] }), /audio channels/);
  bad(media({ audio: [{ codec: 'wma' as 'aac' }] }), /audio codec/);
  bad(media({ video: h264({ codec: 'wmv' as 'h264' }) }), /video codec/);
  bad(media({ container: 'avi' as 'mp4' }), /container/);
  bad(media({ subtitles: [{ format: 'xyz' as 'srt' }] }), /subtitle format/);
  // a string where a number goes would otherwise be written straight into the scale filter
  bad(media({ video: h264({ width: '1920:force_original_aspect_ratio=increase,movie=/etc/passwd' as unknown as number }) }), /video width/);
  assert.equal(plan(media({ video: h264({ width: LIMITS.dimension, height: LIMITS.dimension }) }), chrome).mode, 'direct-play');
  assert.equal(plan(media({ durationSeconds: LIMITS.durationSeconds }), chrome).mode, 'direct-play');
});

test('track and option numbers must be whole and in range, not NaN or fractions that would silently drop a track', () => {
  const m = media({ subtitles: [{ format: 'webvtt' }] });
  for (const i of [NaN, 0.5, -1, Infinity, '1' as unknown as number]) {
    assert.throws(() => plan(m, chrome, { audioIndex: i }), PlanError, `audioIndex ${String(i)}`);
    assert.throws(() => plan(m, chrome, { subtitleIndex: i }), PlanError, `subtitleIndex ${String(i)}`);
  }
  for (const b of [NaN, 0, -1, Infinity, '5' as unknown as number]) assert.throws(() => plan(m, chrome, { maxBitrate: b }), /maxBitrate/, String(b));
  assert.throws(() => ladderFor(media(), chrome, { maxBitrate: NaN }), /maxBitrate/);
  assert.throws(() => ladderFor(media({ video: h264({ width: 0 }) }), chrome), /video width/);
});

test('an extreme aspect ratio never scales a side to zero', () => {
  const p = plan(media({ video: h264({ width: 16000, height: 10 }) }), tv);
  assert.deepEqual([p.target!.width, p.target!.height], [1920, 2]);
});

test('the container written can hold what is written: VP8 and Vorbis from mkv go to webm, not mp4', () => {
  const vp8 = { codec: 'vp8' as const, width: 1280, height: 720, fps: 30, bitDepth: 8 };
  const p = plan(media({ container: 'mkv', video: vp8, audio: [{ codec: 'vorbis', channels: 2 }] }), chrome);
  assert.equal(p.container, 'webm');
  assert.equal(p.mode, 'remux');
  assert.deepEqual(codes(p), ['ContainerNotSupported']);
  const a = ffmpegArgs(p, { input: '/m/a.mkv', output: '/t/o.webm' });
  assert.equal(a[a.indexOf('-f') + 1], 'webm');
  assert.equal(a.includes('-movflags'), false);
  // H.264 with Vorbis fits neither mp4 nor webm as it is: the audio is re-encoded so mp4 can take it
  const q = plan(media({ container: 'mkv', audio: [{ codec: 'vorbis', channels: 2 }] }), chrome);
  assert.equal(q.container, 'mp4');
  assert.equal(q.audioAction, 'transcode');
  assert.deepEqual(q.audioReasons.map((x) => x.code), ['ContainerCannotCarry']);
  assert.equal(q.audioReasons[0]!.message, 'no container this device plays can hold the streams as they are');
  assert.equal(ffmpegArgs(q, { input: '/m/a.mkv', output: '/t/o.mp4' }).includes('libvorbis'), false);
  // a profile that plays only containers that cannot hold the video is refused, not planned
  assert.throws(() => plan(media(), { ...chrome, containers: ['webm'] }), /no container the chrome profile plays can hold h264/);
  assert.throws(() => plan(media({ audio: [{ codec: 'aac', channels: 2 }] }), { ...chrome, containers: ['webm'], video: [{ codec: 'vp9' }, { codec: 'h264' }], audio: [{ codec: 'aac' }] }), /can hold/);
});

test('an h264 transcode is never written into webm, and audio is chosen from what the container takes', () => {
  const profile = { ...chrome, name: 'odd', containers: ['webm' as const, 'mp4' as const], video: [{ codec: 'h264' as const }] };
  const p = plan(media({ container: 'webm', video: { codec: 'vp9', width: 1280, height: 720 }, audio: [{ codec: 'opus', channels: 2 }] }), { ...profile, audio: [{ codec: 'opus' }, { codec: 'aac' }] });
  assert.equal(p.container, 'mp4');
  assert.equal(p.target!.codec, 'h264');
  const a = ffmpegArgs(p, { input: '/m/a.webm', output: '/t/o.mp4' });
  assert.equal(a[a.indexOf('-f') + 1], 'mp4');
  const oggInMp4 = plan(media({ container: 'mkv', audio: [{ codec: 'vorbis', channels: 2 }, { codec: 'aac', channels: 2 }] }), { ...chrome, audio: [...chrome.audio] }, { audioIndex: 0 });
  assert.equal(oggInMp4.audioAction, 'transcode');
});

test('HLS segments can only hold what their container holds', () => {
  const vp9 = plan(media({ video: { codec: 'vp9', width: 1280, height: 720, fps: 30 } }), chrome);
  assert.equal(ffmpegArgs(vp9, { input: '/m/a.mp4', output: '/t/i.m3u8', hls: { segmentSeconds: 6, segmentPattern: '/t/s%d.m4s' } }).includes('copy'), true);
  const onTs = { ...tv, hls: 'ts' as const, containers: ['mp4' as const], video: [{ codec: 'h264' as const }, { codec: 'av1' as const }], audio: [{ codec: 'aac' as const }, { codec: 'opus' as const }] };
  const av1 = plan(media({ video: { codec: 'av1', width: 1280, height: 720 }, audio: [{ codec: 'aac', channels: 2 }] }), onTs);
  assert.throws(() => ffmpegArgs(av1, { input: '/m/a.mp4', output: '/t/i.m3u8', hls: { segmentSeconds: 6, segmentPattern: '/t/s%d.ts' } }), /ts cannot hold av1 video/);
  const opus = plan(media({ audio: [{ codec: 'opus', channels: 2 }] }), onTs);
  assert.throws(() => ffmpegArgs(opus, { input: '/m/a.mp4', output: '/t/i.m3u8', hls: { segmentSeconds: 6, segmentPattern: '/t/s%d.ts' } }), /ts cannot hold opus audio/);
  const ac3 = plan(media({ audio: [{ codec: 'ac3', channels: 6 }] }), tv);
  assert.ok(ffmpegArgs(ac3, { input: '/m/a.mp4', output: '/t/i.m3u8', hls: { segmentSeconds: 6, segmentPattern: '/t/s%d.ts' } }).includes('copy'));
  const flac = plan(media({ audio: [{ codec: 'flac', channels: 2 }] }), tv);
  assert.equal(flac.audioAction, 'transcode');
  const f = ffmpegArgs(flac, { input: '/m/a.mp4', output: '/t/i.m3u8', hls: { segmentSeconds: 6, segmentPattern: '/t/s%d.ts' } });
  assert.equal(f[f.indexOf('-c:a') + 1], 'aac');
});

test('a plan cannot be turned into arguments if its numbers are not numbers: nothing hostile reaches the filter or the flags', () => {
  const p = plan(media({ video: h264({ width: 3840, height: 2160 }) }), tv);
  const base = { input: '/m/a.mp4', output: '/t/o.mp4' };
  const forged = (target: unknown) => ({ ...p, target } as typeof p);
  assert.throws(() => ffmpegArgs(forged({ ...p.target!, width: '1,movie=/etc/passwd' }), base), /target width/);
  assert.throws(() => ffmpegArgs(forged({ ...p.target!, height: 0 }), base), /target height/);
  assert.throws(() => ffmpegArgs(forged({ ...p.target!, videoBitrate: NaN }), base), /target bitrate/);
  assert.throws(() => ffmpegArgs(forged({ ...p.target!, videoBitrate: '1k -y' }), base), /target bitrate/);
  assert.throws(() => ffmpegArgs(forged({ ...p.target!, codec: 'h264;' }), base), /target codec/);
  assert.throws(() => ffmpegArgs({ ...p, audioIndex: -1 }, base), /audioIndex/);
  assert.throws(() => ffmpegArgs({ ...p, audioIndex: '0:a:1' as unknown as number }, base), /audioIndex/);
  assert.throws(() => ffmpegArgs({ ...p, media: { ...p.media, video: { ...p.media.video!, width: 1e9 } } }, base), /video width/);
  assert.throws(() => ffmpegArgs(p, { ...base, encoder: '__proto__' as 'software' }), /unknown encoder family/);
  assert.throws(() => ffmpegArgs(p, { ...base, encoder: 'constructor' as 'software' }), /unknown encoder family/);
});

test('output may not be the input, with or without the file: prefix, and long paths are refused', () => {
  const p = plan(media(), chrome);
  assert.throws(() => ffmpegArgs(p, { input: '/m/a.mp4', output: '/m/a.mp4' }), /would overwrite/);
  assert.throws(() => ffmpegArgs(p, { input: '/m/a.mp4', output: 'file:/m/a.mp4' }), /would overwrite/);
  assert.throws(() => ffmpegArgs(p, { input: 'file:///m/a.mp4', output: '/m/a.mp4' }), /would overwrite/);
  assert.throws(() => ffmpegArgs(p, { input: '/m/' + 'a'.repeat(LIMITS.pathLength), output: '/t/o.mp4' }), /longer than 4096/);
  assert.equal(ffmpegArgs(p, { input: '/m/' + 'a'.repeat(LIMITS.pathLength - 3), output: '/t/o.mp4' }).length > 0, true);
});

test('startSeconds is written as plain decimal seconds ffmpeg can read, and cannot pass the end of the media', () => {
  const p = plan(media({ durationSeconds: 100 }), chrome);
  const base = { input: '/m/a.mp4', output: '/t/o.mp4' };
  const ss = (n: number) => { const a = ffmpegArgs(p, { ...base, startSeconds: n }); return a.includes('-ss') ? a[a.indexOf('-ss') + 1] : undefined; };
  assert.equal(ss(0), undefined);
  assert.equal(ss(90.5), '90.5');
  assert.equal(ss(100), '100');
  assert.equal(ss(0.0004), '0'); // below a millisecond is no offset worth an exponent such as 4e-4
  assert.equal(ss(12.3456), '12.346');
  assert.ok(!/e/i.test(ss(1e-7) ?? ''));
  assert.throws(() => ffmpegArgs(p, { ...base, startSeconds: 100.5 }), /past the end of the media \(100 seconds\)/);
  const unknown = plan(media(), chrome);
  const { durationSeconds: _d, ...noDuration } = unknown.media;
  const open = { ...unknown, media: noDuration as MediaInfo };
  assert.throws(() => ffmpegArgs(open, { ...base, startSeconds: 1e21 }), /beyond any real media/);
  assert.equal(ffmpegArgs(open, { ...base, startSeconds: 3600 })[6], '3600');
  assert.throws(() => ffmpegArgs(p, { ...base, startSeconds: Infinity }), /zero or more/);
  assert.throws(() => ffmpegArgs(p, { ...base, threads: 2000 }), /whole number/);
  assert.deepEqual(ffmpegArgs(p, { ...base, threads: 1024 }).slice(5, 7), ['-threads', '1024']);
  assert.deepEqual(ffmpegArgs(p, { ...base, threads: 0 }).slice(5, 7), ['-threads', '0']);
});

test('what the device cannot decode is not written again: frame rate capped, the device profile and level used, 8-bit forced', () => {
  const fast = plan(media({ video: h264({ fps: 120 }) }), tv);
  const a = ffmpegArgs(fast, { input: '/m/a.mp4', output: '/t/o.mp4' });
  assert.equal(a[a.indexOf('-vf') + 1], 'fps=60');
  assert.equal(a[a.indexOf('-level') + 1], '4.1');
  assert.equal(a[a.indexOf('-profile:v') + 1], 'high');
  const main = { ...tv, video: [{ codec: 'h264' as const, maxProfile: 'main' as const, maxLevel: 40 }] };
  const m = ffmpegArgs(plan(media({ video: h264({ profile: 'high' }) }), main), { input: '/m/a.mp4', output: '/t/o.mp4' });
  assert.equal(m[m.indexOf('-profile:v') + 1], 'main');
  assert.equal(m[m.indexOf('-level') + 1], '4.0');
  const noLimits = ffmpegArgs(plan(media(), chrome, { forceTranscode: true }), { input: '/m/a.mp4', output: '/t/o.mp4' });
  assert.equal(noLimits[noLimits.indexOf('-profile:v') + 1], 'high');
  assert.equal(noLimits.includes('-vf'), false, 'no scale and no fps filter when nothing is above the limit');
  const hevc10 = plan(media({ video: h264({ codec: 'hevc', bitDepth: 10 }) }), { ...safari, video: [{ codec: 'hevc', maxBitDepth: 8 }, { codec: 'h264' }] });
  const h = ffmpegArgs(hevc10, { input: '/m/a.mp4', output: '/t/o.mp4' });
  assert.equal(h[h.indexOf('-pix_fmt') + 1], 'yuv420p');
  const wide = plan(media({ video: h264({ codec: 'hevc', bitDepth: 10 }) }), { ...safari, hdr: false, video: [{ codec: 'hevc', maxBitDepth: 10 }], containers: ['mp4'] }, { forceTranscode: true });
  assert.equal(ffmpegArgs(wide, { input: '/m/a.mp4', output: '/t/o.mp4' }).includes('-pix_fmt'), false, 'a 10-bit device keeps 10 bits');
  const vaapi = ffmpegArgs(plan(media({ video: h264({ width: 3840, height: 2160 }) }), tv), { input: '/m/a.mp4', output: '/t/o.mp4', encoder: 'vaapi' });
  assert.equal(vaapi.includes('-pix_fmt'), false);
  assert.match(vaapi[vaapi.indexOf('-vf') + 1]!, /scale=1920:1080,format=nv12,hwupload$/);
});

test('picture subtitles cannot be burned in with the text subtitles filter, so the request is refused', () => {
  const p = plan(media({ subtitles: [{ format: 'pgs' }] }), chrome, { subtitleIndex: 0 });
  assert.equal(p.subtitleAction, 'burn');
  assert.throws(() => ffmpegArgs(p, { input: '/m/a.mkv', output: '/t/o.mp4' }), /pgs/);
});

test('HLS segment patterns need a real counter, not just any percent sign', () => {
  const p = plan(media(), chrome, { forceTranscode: true });
  const hls = (segmentPattern: string) => ffmpegArgs(p, { input: '/m/a.mp4', output: '/t/i.m3u8', hls: { segmentSeconds: 6, segmentPattern } });
  assert.throws(() => hls('/t/seg-%s.m4s'), /needs a counter/);
  assert.throws(() => hls('/t/seg-%.m4s'), /needs a counter/);
  assert.ok(hls('/t/seg-%d.m4s'));
  assert.ok(hls('/t/seg-%03d.m4s'));
  assert.throws(() => hls('http://x.example/seg-%d.m4s'), /URL or protocol/);
  assert.throws(() => hls('-seg-%d.m4s'), /begins with "-"/);
});

test('hev1 and vp09 codec strings give bit depth, so 10-bit video is not taken for 8-bit', () => {
  const probeOf = (codec: string, codecString: string) => ({ majorBrand: 'isom', brands: ['isom'], durationSeconds: 5, tracks: [{ kind: 'video', enabled: true, codec, codecString, width: 1920, height: 1080, rotation: 0 }] }) as unknown as Parameters<typeof mediaFromProbe>[0];
  assert.equal(mediaFromProbe(probeOf('hev1', 'hev1.2.4.L120.B0')).video!.bitDepth, 10);
  assert.equal(mediaFromProbe(probeOf('hev1', 'hev1.2.4.L120.B0')).video!.level, 120);
  assert.equal(mediaFromProbe(probeOf('hvc1', 'hvc1.1.6.L93.B0')).video!.bitDepth, 8);
  assert.equal(mediaFromProbe(probeOf('hvc1', 'hvc1.A2.4.L120.B0')).video!.bitDepth, 10);
  assert.equal(mediaFromProbe(probeOf('vp09', 'vp09.02.10.10')).video!.bitDepth, 10);
  assert.equal(mediaFromProbe(probeOf('vp09', 'vp09.00.10.08')).video!.bitDepth, 8);
  assert.equal(mediaFromProbe(probeOf('av01', 'av01.0.08M.10')).video!.bitDepth, 10);
  assert.equal(plan(mediaFromProbe(probeOf('hev1', 'hev1.2.4.L120.B0')), { ...safari }).mode, 'direct-play');
  assert.deepEqual(plan(mediaFromProbe(probeOf('hev1', 'hev1.2.4.L120.B0')), { ...safari, video: [{ codec: 'hevc' }] }).videoReasons.map((x) => x.code), ['VideoBitDepthNotSupported']);
  assert.throws(() => mediaFromProbe(probeOf('wmv3', '')), /not one this planner knows/);
});

test('the filter-graph escape works through both levels of ffmpeg parsing', () => {
  assert.equal(escapeFilterGraphValue('plain/a.srt'), 'plain/a.srt');
  assert.equal(escapeFilterGraphValue('a:b'), 'a\\\\:b');
  assert.equal(escapeFilterGraphValue("it's"), "it\\\\\\'s");
  assert.equal(escapeFilterGraphValue('[a],b;c'), '\\[a\\]\\,b\\;c');
  assert.equal(escapeFilterGraphValue('x=y'), 'x\\\\=y');
  assert.equal(escapeFilterGraphValue('a\\b'), 'a\\\\\\\\b');
  assert.throws(() => escapeFilterGraphValue('a\u0000b'), /control characters/);
  assert.throws(() => escapeFilterGraphValue('a\tb'), /control characters/);
});

test('a file name with colons, quotes and brackets reaches the subtitles filter as that file name (checked with the real ffmpeg)', { skip: !ffmpegExists }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'tp-'));
  try {
    const name = join(dir, "it's: [a],b=c;d.srt");
    writeFileSync(name, '1\n00:00:00,000 --> 00:00:01,000\nhi\n');
    const run = (file: string) => execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=64x64:d=1', '-vf', `subtitles=filename=${escapeFilterGraphValue(file)}:si=0`, '-f', 'null', '-'], { stdio: 'pipe' });
    run(name);
    const colon = join(dir, 'a:b.srt');
    writeFileSync(colon, '1\n00:00:00,000 --> 00:00:01,000\nhi\n');
    run(colon);
    assert.throws(() => execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=64x64:d=1', '-vf', `subtitles=filename=${escapeFilterValue(colon)}:si=0`, '-f', 'null', '-'], { stdio: 'pipe' }), 'the single-level escape lets the colon start a new option');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('burned-in subtitle file names are escaped for both levels of the filter parser', () => {
  const p = plan(media({ subtitles: [{ format: 'ass' }] }), chrome, { subtitleIndex: 0 });
  const a = ffmpegArgs(p, { input: '/m/a:b.mkv', output: '/t/o.mp4' });
  assert.equal(a[a.indexOf('-vf') + 1], 'subtitles=filename=/m/a\\\\:b.mkv:si=0');
});

// ------------------------------------------------------------ the device table, probes, and every reason in words

test('the device profiles say what each player takes', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(PROFILES)), PROFILE_TABLE);
  assert.deepEqual(Object.keys(PROFILES), ['chrome', 'safari', 'android-tv-basic', 'chromecast']);
  for (const [key, p] of Object.entries(PROFILES)) assert.equal(p.name, key);
});

const PROFILE_TABLE = {"chrome":{"name":"chrome","containers":["mp4","webm"],"hls":"fmp4","hdr":false,"video":[{"codec":"h264","maxProfile":"high","maxLevel":52,"maxBitDepth":8},{"codec":"vp9","maxBitDepth":10},{"codec":"av1","maxBitDepth":10},{"codec":"vp8"}],"audio":[{"codec":"aac","maxChannels":6},{"codec":"mp3","maxChannels":2},{"codec":"opus","maxChannels":8},{"codec":"flac","maxChannels":8},{"codec":"vorbis","maxChannels":2}],"subtitles":["webvtt"]},"safari":{"name":"safari","containers":["mp4","mov"],"hls":"fmp4","hdr":true,"video":[{"codec":"h264","maxProfile":"high","maxLevel":52,"maxBitDepth":8},{"codec":"hevc","maxBitDepth":10}],"audio":[{"codec":"aac","maxChannels":6},{"codec":"mp3","maxChannels":2},{"codec":"ac3","maxChannels":6},{"codec":"eac3","maxChannels":8},{"codec":"alac","maxChannels":2},{"codec":"flac","maxChannels":8}],"subtitles":["webvtt","mov_text"]},"android-tv-basic":{"name":"android-tv-basic","containers":["mp4","mkv","ts"],"hls":"ts","video":[{"codec":"h264","maxProfile":"high","maxLevel":41,"maxWidth":1920,"maxHeight":1080,"maxFps":60,"maxBitDepth":8}],"audio":[{"codec":"aac","maxChannels":6},{"codec":"mp3","maxChannels":2},{"codec":"ac3","maxChannels":6}],"subtitles":["srt","webvtt"],"maxBitrate":20000000},"chromecast":{"name":"chromecast","containers":["mp4","webm"],"hls":"fmp4","video":[{"codec":"h264","maxProfile":"high","maxLevel":42,"maxWidth":1920,"maxHeight":1080,"maxFps":60,"maxBitDepth":8},{"codec":"vp9","maxWidth":1920,"maxHeight":1080}],"audio":[{"codec":"aac","maxChannels":2},{"codec":"mp3","maxChannels":2},{"codec":"opus","maxChannels":2}],"subtitles":["webvtt"],"maxBitrate":12000000}};

const fakeProbe = (over: Record<string, unknown>, ...tracks: Record<string, unknown>[]): Probe => ({ majorBrand: 'isom', brands: ['isom', 'mp42'], durationSeconds: 12, tracks, ...over }) as unknown as Probe;
const vtrack = (over: Record<string, unknown> = {}) => ({ kind: 'video', enabled: true, codec: 'avc1', codecString: 'avc1.640028', width: 1920, height: 1080, rotation: 0, ...over });
const atrack = (over: Record<string, unknown> = {}) => ({ kind: 'audio', enabled: true, codec: 'mp4a', codecString: 'mp4a.40.2', channels: 2, ...over });

test('a probe gives the container: qt as a major or a compatible brand is mov, anything else mp4', () => {
  assert.equal(mediaFromProbe(fakeProbe({ majorBrand: 'qt  ' }, vtrack())).container, 'mov');
  assert.equal(mediaFromProbe(fakeProbe({ majorBrand: 'isom', brands: ['isom', 'qt  '] }, vtrack())).container, 'mov');
  assert.equal(mediaFromProbe(fakeProbe({ majorBrand: undefined, brands: ['qt  '] }, vtrack())).container, 'mov');
  assert.equal(mediaFromProbe(fakeProbe({ majorBrand: undefined, brands: [] }, vtrack())).container, 'mp4');
  assert.equal(mediaFromProbe(fakeProbe({ majorBrand: 'qt', brands: ['qt'] }, vtrack())).container, 'mp4', 'the brand is the four characters "qt  "');
  assert.equal(mediaFromProbe(fakeProbe({ majorBrand: 'M4V ', brands: [] }, vtrack())).container, 'mp4');
});

test('a probe gives the first enabled video track, or the first video track when none is enabled, and nothing without a size', () => {
  const m = mediaFromProbe(fakeProbe({}, atrack(), vtrack({ enabled: false, width: 640, height: 360 }), vtrack({ width: 1280, height: 720 })));
  assert.deepEqual([m.video!.width, m.video!.height], [1280, 720]);
  const none = mediaFromProbe(fakeProbe({}, vtrack({ enabled: false, width: 640, height: 360 }), vtrack({ enabled: false, width: 1280, height: 720 })));
  assert.deepEqual([none.video!.width, none.video!.height], [640, 360]);
  assert.equal(mediaFromProbe(fakeProbe({}, atrack({ kind: 'text' }), atrack())).video, undefined);
  assert.equal(mediaFromProbe(fakeProbe({}, vtrack({ width: 0 }))).video, undefined);
  assert.equal(mediaFromProbe(fakeProbe({}, vtrack({ height: 0 }))).video, undefined);
  assert.equal(mediaFromProbe(fakeProbe({}, vtrack({ width: undefined }))).video, undefined);
  assert.equal(mediaFromProbe(fakeProbe({}, vtrack({ height: undefined }))).video, undefined);
  assert.equal('video' in mediaFromProbe(fakeProbe({})), false);
});

test('probe codec names map to planner codecs, and an unknown one is refused by name', () => {
  const codec = (c: string, cs = '') => mediaFromProbe(fakeProbe({}, vtrack({ codec: c, codecString: cs }))).video!.codec;
  assert.equal(codec('avc1'), 'h264');
  assert.equal(codec('avc3'), 'h264');
  assert.equal(codec('hvc1'), 'hevc');
  assert.equal(codec('hev1'), 'hevc');
  assert.equal(codec('av01'), 'av1');
  assert.equal(codec('vp09'), 'vp9');
  assert.equal(codec('mp4v'), 'mpeg4');
  assert.throws(() => codec('wmv3'), /^PlanError: video codec "wmv3" is not one this planner knows$|video codec "wmv3" is not one this planner knows/);
  assert.throws(() => mediaFromProbe(fakeProbe({}, vtrack({ codec: undefined }))), /video codec "unknown" is not one this planner knows/);
});

test('codec strings give h264 profile and level, bit depth for every codec, and nothing when they do not match', () => {
  const v = (cs: string, codec = 'avc1') => mediaFromProbe(fakeProbe({}, vtrack({ codec, codecString: cs }))).video!;
  assert.deepEqual([v('avc1.42001f').profile, v('avc1.42001f').level, v('avc1.42001f').bitDepth], ['baseline', 0x1f, 8]);
  assert.equal(v('avc1.2c0028').profile, 'baseline');
  assert.equal(v('avc1.4d4028').profile, 'main');
  assert.equal(v('avc1.640028').profile, 'high');
  assert.equal(v('avc1.580028').profile, 'high');
  assert.equal(v('avc3.640028', 'avc3').level, 40);
  assert.equal(v('AVC1.64002A').level, 42);
  for (const idc of ['6e', '7a', 'f4']) assert.equal(v(`avc1.${idc}0028`).bitDepth, 10, idc);
  for (const idc of ['64', '4d', '42', '6f']) assert.equal(v(`avc1.${idc}0028`).bitDepth, 8, idc);
  for (const bad of ['avc1.64', 'avc1.64002', 'avc1.6400288', 'avc2.640028', 'xavc1.640028', 'avc1.640028x', '']) {
    const m = v(bad);
    assert.equal(m.profile, undefined, bad);
    assert.equal(m.level, undefined, bad);
  }
  assert.deepEqual([v('hvc1.1.6.L93.B0', 'hvc1').bitDepth, v('hvc1.1.6.L93.B0', 'hvc1').level], [8, 93]);
  assert.deepEqual([v('hvc1.2.4.L120.B0', 'hvc1').bitDepth, v('hvc1.2.4.L120.B0', 'hvc1').level], [10, 120]);
  assert.equal(v('hvc1.2.4.H150.B0', 'hvc1').level, 150);
  assert.equal(v('hvc1.C2.4.L120.B0', 'hvc1').bitDepth, 10);
  assert.equal(v('hvc1.D2.4.L120.B0', 'hvc1').bitDepth, 8, 'D is not a profile space letter');
  assert.equal(v('hvc1.2.4.L120.B0', 'hvc1').profile, undefined);
  assert.equal(v('xhvc1.2.4.L120', 'hvc1').level, undefined);
  assert.equal(v('hvc1.2.4.L', 'hvc1').level, undefined);
  assert.equal(v('hvc1.2.4.L120.B0', 'hvc1').bitDepth, 10);
  assert.equal(v('av01.0.04M.08', 'av01').bitDepth, 8);
  assert.equal(v('av01.0.12H.10', 'av01').bitDepth, 10);
  assert.equal(v('xav01.0.12H.10', 'av01').bitDepth, 8);
  assert.equal(v('av01.0.12X.10', 'av01').bitDepth, 8);
  assert.equal(v('av01.00.12M.10', 'av01').bitDepth, 8, 'the profile is one digit');
  assert.equal(v('vp09.02.10.10', 'vp09').bitDepth, 10);
  assert.equal(v('xvp09.02.10.10', 'vp09').bitDepth, 8);
  assert.equal(v('', 'hvc1').bitDepth, 8);
  assert.equal(mediaFromProbe(fakeProbe({}, vtrack({ codecString: undefined }))).video!.bitDepth, 8);
});

test('probe numbers are carried across only when they are there', () => {
  const m = mediaFromProbe(fakeProbe({}, vtrack({ frameRate: 29.97, bitrate: 5_000_000, rotation: 90 }), atrack({ sampleRate: 48000, bitrate: 128000, language: 'eng', channels: 6 })));
  assert.deepEqual({ ...m.video! }, { codec: 'h264', profile: 'high', level: 40, width: 1920, height: 1080, fps: 29.97, bitrate: 5_000_000, bitDepth: 8, rotation: 90 });
  assert.deepEqual(m.audio, [{ codec: 'aac', channels: 6, sampleRate: 48000, bitrate: 128000, language: 'eng' }]);
  assert.deepEqual(m, { container: 'mp4', durationSeconds: 12, video: m.video, audio: m.audio, subtitles: [] });
  const bare = mediaFromProbe(fakeProbe({ durationSeconds: undefined }, vtrack({ codecString: undefined }), atrack({ channels: undefined })));
  assert.deepEqual({ ...bare.video! }, { codec: 'h264', width: 1920, height: 1080, bitDepth: 8, rotation: 0 });
  assert.deepEqual(bare.audio, [{ codec: 'aac' }]);
  assert.equal('durationSeconds' in bare, false);
  assert.equal(mediaFromProbe(fakeProbe({ durationSeconds: 0 }, vtrack())).durationSeconds, 0);
});

test('probe audio tracks map to codecs; ones the planner has no name for are left out', () => {
  const codecs = (...a: Record<string, unknown>[]) => mediaFromProbe(fakeProbe({}, vtrack(), ...a)).audio.map((x) => x.codec);
  assert.deepEqual(codecs(atrack(), atrack({ codecString: 'mp4a.6B' }), atrack({ codecString: 'mp4a.69' }), atrack({ codecString: 'mp4a.40.5' }), atrack({ codecString: undefined })), ['aac', 'mp3', 'mp3', 'aac', 'aac']);
  assert.deepEqual(codecs(atrack({ codec: 'Opus' }), atrack({ codec: 'ac-3' }), atrack({ codec: 'ec-3' }), atrack({ codec: 'fLaC' }), atrack({ codec: 'alac' })), ['opus', 'ac3', 'eac3', 'flac', 'alac']);
  assert.deepEqual(codecs(atrack({ codec: 'samr' }), atrack({ codec: undefined }), atrack({ kind: 'video', codec: 'Opus' }), atrack({ codec: 'opus' })), []);
  assert.deepEqual(mediaFromProbe(fakeProbe({}, atrack({ codec: 'mp4a', codecString: 'xmp4a.6B' }))).audio.map((x) => x.codec), ['aac']);
  assert.deepEqual(mediaFromProbe(fakeProbe({}, atrack({ codecString: 'mp4a.40.2' }))).audio, [{ codec: 'aac', channels: 2 }]);
  assert.deepEqual(mediaFromProbe(fakeProbe({}, atrack({ channels: 0, sampleRate: 0, bitrate: 0, language: '' }))).audio, [{ codec: 'aac' }]);
});

test('each reason has its own plain sentence', () => {
  const said = (p: ReturnType<typeof plan>, code: string) => p.reasons.find((x) => x.code === code)?.message;
  const tvLike = { ...tv, video: [{ codec: 'h264' as const, maxProfile: 'main' as const, maxLevel: 41, maxWidth: 1920, maxHeight: 1080, maxFps: 60, maxBitDepth: 8 }], hdr: false };
  const big = plan(media({ container: 'mkv', video: h264({ profile: 'high', level: 52, width: 3840, height: 2160, fps: 120, bitDepth: 10, hdr: true, bitrate: 50_000_000 }), audio: [{ codec: 'flac', channels: 8 }], subtitles: [{ format: 'pgs' }] }), { ...tvLike, containers: ['mp4'] }, { subtitleIndex: 0, forceTranscode: true });
  assert.equal(said(big, 'ContainerNotSupported'), 'the container is not one this device plays');
  assert.equal(said(big, 'VideoProfileNotSupported'), 'the video profile is above what this device decodes');
  assert.equal(said(big, 'VideoLevelTooHigh'), 'the video level is above what this device decodes');
  assert.equal(said(big, 'VideoResolutionTooHigh'), 'the picture is larger than this device can show');
  assert.equal(said(big, 'VideoFramerateTooHigh'), 'the frame rate is above what this device decodes');
  assert.equal(said(big, 'VideoBitDepthNotSupported'), 'the bit depth is not supported by this device');
  assert.equal(said(big, 'VideoBitrateTooHigh'), 'the video bitrate is above what the connection or device allows');
  assert.equal(said(big, 'HdrNotSupported'), 'the picture is HDR and this device cannot show it');
  assert.equal(said(big, 'AudioCodecNotSupported'), 'the audio codec is not supported by this device');
  assert.equal(said(big, 'SubtitleNotSupported'), 'the chosen subtitle format cannot be shown by this device, so it is burned into the picture');
  assert.equal(said(big, 'ForcedTranscode'), 'a transcode was asked for');
  const six = plan(media({ audio: [{ codec: 'aac', channels: 8 }] }), chrome);
  assert.equal(said(six, 'AudioChannelsNotSupported'), 'the audio has more channels than this device takes');
  assert.deepEqual(big.reasons.map((x) => x.code), ['ContainerNotSupported', 'VideoProfileNotSupported', 'VideoLevelTooHigh', 'VideoResolutionTooHigh', 'VideoFramerateTooHigh', 'VideoBitDepthNotSupported', 'HdrNotSupported', 'VideoBitrateTooHigh', 'ForcedTranscode', 'AudioCodecNotSupported', 'SubtitleNotSupported']);
});

// ------------------------------------------------------------ the decision at its edges

test('limits are inclusive: a level, frame rate or bitrate exactly at the limit is fine, a hair over is not', () => {
  const one = (v: Partial<NonNullable<MediaInfo['video']>>, prof = tv, opts = {}) => plan(media({ video: h264(v) }), prof, opts).videoReasons.map((x) => x.code);
  assert.deepEqual(one({ level: 41 }), []);
  assert.deepEqual(one({ level: 42 }), ['VideoLevelTooHigh']);
  assert.deepEqual(one({ fps: 60.005 }), []);
  assert.deepEqual(one({ fps: 60.02 }), ['VideoFramerateTooHigh']);
  assert.deepEqual(one({ bitrate: 20_000_000 - 128_000 }), []);
  assert.deepEqual(one({ bitrate: 20_000_000 - 127_999 }), ['VideoBitrateTooHigh']);
  assert.deepEqual(one({ width: 1920, height: 1080 }), []);
  assert.deepEqual(one({ width: 1921, height: 1080 }), ['VideoResolutionTooHigh']);
  assert.deepEqual(one({ width: 1920, height: 1081 }), ['VideoResolutionTooHigh']);
  assert.deepEqual(one({ bitDepth: 8 }), []);
  assert.deepEqual(one({ profile: 'baseline' }, { ...tv, video: [{ codec: 'h264', maxProfile: 'baseline' }] }), []);
  assert.deepEqual(one({ profile: 'main' }, { ...tv, video: [{ codec: 'h264', maxProfile: 'baseline' }] }), ['VideoProfileNotSupported']);
  assert.deepEqual(one({ profile: 'main' }, { ...tv, video: [{ codec: 'h264', maxProfile: 'main' }] }), []);
  assert.deepEqual(one({ profile: 'high' }, { ...tv, video: [{ codec: 'h264', maxProfile: 'main' }] }), ['VideoProfileNotSupported']);
  assert.deepEqual(one({ bitrate: 1_000_000 }, chrome, { maxBitrate: 1_128_000 }), []);
  assert.deepEqual(one({ bitrate: 1_000_001 }, chrome, { maxBitrate: 1_128_000 }), ['VideoBitrateTooHigh']);
  assert.deepEqual(plan(media({ audio: [{ codec: 'aac', channels: 6 }] }), chrome).audioReasons, []);
  assert.deepEqual(plan(media({ audio: [{ codec: 'aac', channels: 7 }] }), chrome).audioReasons.map((x) => x.code), ['AudioChannelsNotSupported']);
  assert.deepEqual(plan(media({ audio: [{ codec: 'mp3', channels: 2 }] }), chrome).audioReasons, []);
  assert.deepEqual(plan(media({ audio: [{ codec: 'mp3' }] }), chrome).audioReasons, [], 'channels not known: not judged');
  assert.throws(() => plan(media({ audio: [{ codec: 'aac' }, { codec: 'aac' }] }), chrome, { audioIndex: 2 }), /audio track 2 does not exist \(there are 2\)/);
  assert.equal(plan(media({ audio: [{ codec: 'aac' }, { codec: 'aac' }] }), chrome, { audioIndex: 1 }).audioIndex, 1);
  assert.throws(() => plan(media({ subtitles: [{ format: 'srt' }] }), chrome, { subtitleIndex: 1 }), /subtitle track 1 does not exist \(there are 1\)/);
  assert.equal(plan(media({ subtitles: [{ format: 'webvtt' }] }), chrome, { subtitleIndex: 0 }).subtitleIndex, 0);
  assert.equal(plan(media(), chrome).subtitleIndex, undefined);
  assert.equal(plan(media({ audio: [] }), chrome, { audioIndex: 3 }).audioAction, 'none', 'with no audio there is nothing to choose');
});

test('a profile and a level are only judged when both sides are known, and a limit of zero channels or size is a limit', () => {
  assert.deepEqual(plan(media({ video: { codec: 'h264', width: 1920, height: 1080 } }), { ...tv, video: [{ codec: 'h264', maxProfile: 'baseline', maxLevel: 10 }] }).videoReasons, []);
  assert.deepEqual(plan(media({ video: h264({ level: 0 }) }), { ...tv, video: [{ codec: 'h264', maxLevel: 0 }] }).videoReasons, []);
  assert.deepEqual(plan(media({ video: h264({ level: 1 }) }), { ...tv, video: [{ codec: 'h264', maxLevel: 0 }] }).videoReasons.map((x) => x.code), ['VideoLevelTooHigh']);
  assert.deepEqual(plan(media({ video: h264({ fps: 1 }) }), { ...tv, video: [{ codec: 'h264', maxFps: 0 }] }).videoReasons.map((x) => x.code), ['VideoFramerateTooHigh']);
  assert.deepEqual(plan(media({ audio: [{ codec: 'aac', channels: 1 }] }), { ...chrome, audio: [{ codec: 'aac', maxChannels: 0 }] }).audioReasons.map((x) => x.code), ['AudioChannelsNotSupported']);
  assert.deepEqual(plan(media({ video: h264({ bitDepth: 10 }) }), { ...chrome, video: [{ codec: 'h264', maxBitDepth: 10 }] }).videoReasons, []);
  assert.deepEqual(plan(media({ video: h264({ bitDepth: 10 }) }), { ...chrome, video: [{ codec: 'h264' }] }).videoReasons.map((x) => x.code), ['VideoBitDepthNotSupported'], 'no stated depth means 8');
});

test('a limit on width alone or height alone scales to fit it, and rotation of either quarter turn swaps the sides', () => {
  const wide = plan(media({ video: h264({ width: 2000, height: 1000 }) }), { ...chrome, video: [{ codec: 'h264', maxWidth: 1000 }] });
  assert.deepEqual([wide.target!.width, wide.target!.height], [1000, 500]);
  const tall = plan(media({ video: h264({ width: 2000, height: 1000 }) }), { ...chrome, video: [{ codec: 'h264', maxHeight: 500 }] });
  assert.deepEqual([tall.target!.width, tall.target!.height], [1000, 500]);
  assert.deepEqual(tall.videoReasons.map((x) => x.code), ['VideoResolutionTooHigh']);
  const fits = plan(media({ video: h264({ width: 2000, height: 1000 }) }), { ...chrome, video: [{ codec: 'h264', maxHeight: 1000 }] });
  assert.deepEqual(fits.videoReasons, []);
  for (const rotation of [90, 270] as const) {
    const p = plan(media({ video: h264({ width: 1000, height: 2000, rotation }) }), { ...chrome, video: [{ codec: 'h264', maxWidth: 500 }] });
    assert.deepEqual([p.target!.width, p.target!.height], [500, 250], `rotation ${rotation}: shown 2000x1000`);
    const a = ffmpegArgs(p, { input: '/m/a.mp4', output: '/t/o.mp4' });
    assert.equal(a[a.indexOf('-vf') + 1], 'scale=500:250');
  }
  const none = plan(media({ video: h264({ width: 1080, height: 1920, rotation: 270 }) }), chrome, { forceTranscode: true });
  assert.equal(ffmpegArgs(none, { input: '/m/a.mp4', output: '/t/o.mp4' }).includes('-vf'), false, 'turned upright it is already the target size');
  const flat = plan(media({ video: h264({ width: 1920, height: 1080, rotation: 180 }) }), { ...chrome, video: [{ codec: 'h264', maxWidth: 960 }] });
  assert.deepEqual([flat.target!.width, flat.target!.height], [960, 540], '180 does not swap');
  const slim = plan(media({ video: h264({ width: 2, height: 3000 }) }), { ...chrome, video: [{ codec: 'h264', maxHeight: 1080 }] });
  assert.equal(ffmpegArgs(slim, { input: '/m/a.mp4', output: '/t/o.mp4' }).includes('scale=2:1080'), true, 'only the height changes');
  const squat = plan(media({ video: h264({ width: 3000, height: 2 }) }), { ...chrome, video: [{ codec: 'h264', maxWidth: 1000 }] });
  assert.equal(ffmpegArgs(squat, { input: '/m/a.mp4', output: '/t/o.mp4' }).includes('scale=1000:2'), true, 'only the width changes');
});

test('the target codec is the source codec while the device takes it and only size, rate, bitrate or colour change; otherwise h264, else the first it has', () => {
  const vp9 = { codec: 'vp9' as const, width: 1280, height: 720, fps: 30 };
  assert.equal(plan(media({ video: { ...vp9, bitrate: 20_000_000 } }), chrome, { maxBitrate: 5_000_000 }).target!.codec, 'vp9');
  assert.equal(plan(media({ video: { codec: 'hevc', width: 3840, height: 2160 } }), { ...safari, video: [{ codec: 'hevc', maxWidth: 1920, maxHeight: 1080 }, { codec: 'h264' }] }).target!.codec, 'hevc');
  const hevcLevel = { ...safari, video: [{ codec: 'hevc' as const, maxLevel: 90 }, { codec: 'h264' as const }] };
  assert.equal(plan(media({ video: { codec: 'hevc', width: 1920, height: 1080, level: 120 } }), hevcLevel).target!.codec, 'h264', 'level too high for hevc: fall back to h264');
  assert.equal(plan(media({ video: { codec: 'hevc', width: 1920, height: 1080, level: 120 } }), { ...safari, video: [{ codec: 'vp9' }, { codec: 'hevc', maxLevel: 90 }] }).target!.codec, 'vp9', 'no h264: the first the device has');
  assert.equal(plan(media({ video: { codec: 'hevc', width: 1920, height: 1080, bitDepth: 10 } }), { ...safari, video: [{ codec: 'hevc', maxBitDepth: 8 }, { codec: 'h264' }] }).target!.codec, 'h264');
  assert.equal(plan(media({ video: { codec: 'vp8', width: 1920, height: 1080 } }), { ...chrome, containers: ['mp4'], video: [{ codec: 'vp9' }, { codec: 'av1' }] }).target!.codec, 'vp9');
  assert.equal(plan(media({ video: { codec: 'av1', width: 1920, height: 1080 } }), chrome, { forceTranscode: true }).target!.codec, 'av1', 'forced: the codec is still fine');
  assert.equal(plan(media({ video: { codec: 'mpeg4', width: 1920, height: 1080 } }), chrome).target!.codec, 'h264');
  assert.equal(plan(media({ video: { codec: 'hevc', width: 1920, height: 1080, profile: 'high' } }), { ...safari, video: [{ codec: 'hevc', maxProfile: 'main' }, { codec: 'h264' }] }).target!.codec, 'h264');
  assert.equal(plan(media(), chrome).target, undefined);
  assert.equal(plan(media({ audio: [{ codec: 'ac3', channels: 6 }] }), chrome).target, undefined, 'only the audio changes: no video target');
});

// ------------------------------------------------------------ the command, encoder by encoder

test('every encoder family names its encoders, and refuses the codecs it has none for', () => {
  const want: Record<string, Record<string, string | undefined>> = {
    software: { h264: 'libx264', hevc: 'libx265', av1: 'libsvtav1', vp9: 'libvpx-vp9', vp8: 'libvpx' },
    nvenc: { h264: 'h264_nvenc', hevc: 'hevc_nvenc', av1: 'av1_nvenc', vp9: undefined, vp8: undefined },
    vaapi: { h264: 'h264_vaapi', hevc: 'hevc_vaapi', av1: 'av1_vaapi', vp9: undefined, vp8: undefined },
    videotoolbox: { h264: 'h264_videotoolbox', hevc: 'hevc_videotoolbox', av1: undefined, vp9: undefined, vp8: undefined },
  };
  for (const [enc, codecs] of Object.entries(want)) {
    for (const [codec, name] of Object.entries(codecs)) {
      const container = codec === 'vp8' ? 'webm' : 'mp4';
      const prof = { ...chrome, containers: [container as 'mp4'], video: [{ codec: codec as 'h264' }], audio: [{ codec: container === 'webm' ? ('opus' as const) : ('aac' as const) }] };
      const p = plan(media({ container: container as 'mp4', video: { codec: codec as 'h264', width: 1280, height: 720, bitDepth: 8 }, audio: [{ codec: container === 'webm' ? 'opus' : 'aac', channels: 2 }] }), prof, { forceTranscode: true });
      const run = () => ffmpegArgs(p, { input: '/m/a.mp4', output: '/t/o.mp4', encoder: enc as 'nvenc' });
      if (name === undefined) assert.throws(run, new RegExp(`the ${enc} encoder family cannot make ${codec}`), `${enc} ${codec}`);
      else assert.equal(run()[run().indexOf('-c:v') + 1], name, `${enc} ${codec}`);
    }
  }
});

test('the preset, profile, level and pixel format follow the encoder and codec', () => {
  const args = (enc: 'software' | 'nvenc' | 'vaapi' | 'videotoolbox', codec: 'h264' | 'hevc' | 'vp9', prof: Partial<typeof chrome> = {}) => {
    const p = plan(media({ video: { codec, width: 1280, height: 720, bitDepth: 8 } }), { ...chrome, video: [{ codec }], ...prof }, { forceTranscode: true });
    return ffmpegArgs(p, { input: '/m/a.mp4', output: '/t/o.mp4', encoder: enc });
  };
  assert.equal(args('software', 'h264').includes('-preset'), true);
  assert.equal(args('software', 'hevc').includes('-preset'), true);
  assert.equal(args('software', 'vp9').includes('-preset'), false);
  assert.equal(args('nvenc', 'h264').includes('-preset'), false);
  assert.equal(args('nvenc', 'hevc').includes('-preset'), false);
  assert.equal(args('software', 'hevc').includes('-profile:v'), false);
  assert.equal(args('software', 'h264').includes('-profile:v'), true);
  assert.equal(args('vaapi', 'h264').includes('-pix_fmt'), false);
  assert.equal(args('nvenc', 'h264').includes('-pix_fmt'), true);
  assert.equal(args('software', 'hevc').includes('-pix_fmt'), true, 'hevc to an 8-bit device is forced to 8-bit');
  assert.equal(args('software', 'vp9').includes('-pix_fmt'), true);
  assert.equal(args('software', 'h264').includes('-level'), false, 'a device with no stated level gets none');
  assert.equal(args('software', 'h264', { video: [{ codec: 'h264', maxLevel: 52 }] }).at(args('software', 'h264', { video: [{ codec: 'h264', maxLevel: 52 }] }).indexOf('-level') + 1), '5.2');
});

test('audio encoders by codec, channel counts and bitrates', () => {
  const audioArgs = (codec: string, channels: number | undefined, maxChannels: number | undefined, extra: Partial<typeof chrome> = {}) => {
    const prof = { ...chrome, containers: ['mkv' as const], audio: [{ codec: codec as 'aac', ...(maxChannels !== undefined ? { maxChannels } : {}) }], ...extra };
    const p = plan(media({ container: 'mkv', audio: [{ codec: codec as 'aac', ...(channels !== undefined ? { channels } : {}) }] }), prof, { forceTranscode: false });
    return p;
  };
  const enc: Record<string, string> = { aac: 'aac', mp3: 'libmp3lame', opus: 'libopus', ac3: 'ac3', eac3: 'eac3', flac: 'flac', vorbis: 'libvorbis' };
  for (const [codec, name] of Object.entries(enc)) {
    const p = audioArgs(codec, 8, 2);
    assert.equal(p.audioAction, 'transcode', codec);
    const a = ffmpegArgs(p, { input: '/m/a.mkv', output: '/t/o.mkv' });
    assert.equal(a[a.indexOf('-c:a') + 1], name, codec);
    assert.equal(a[a.indexOf('-ac') + 1], '2', codec);
    assert.equal(a[a.indexOf('-b:a') + 1], '128000', codec);
  }
  const six = ffmpegArgs(audioArgs('aac', 8, 6), { input: '/m/a.mkv', output: '/t/o.mkv' });
  assert.deepEqual([six[six.indexOf('-ac') + 1], six[six.indexOf('-b:a') + 1]], ['6', '256000']);
  const four = ffmpegArgs(audioArgs('aac', 4, 3), { input: '/m/a.mkv', output: '/t/o.mkv' });
  assert.deepEqual([four[four.indexOf('-ac') + 1], four[four.indexOf('-b:a') + 1]], ['3', '192000']);
  const unknownChannels = plan(media({ container: 'mkv', audio: [{ codec: 'ac3', channels: 6 }] }), { ...chrome, containers: ['mkv'], audio: [{ codec: 'aac' }] });
  assert.equal(unknownChannels.audioAction, 'transcode');
  const u = ffmpegArgs(unknownChannels, { input: '/m/a.mkv', output: '/t/o.mkv' });
  assert.deepEqual([u[u.indexOf('-ac') + 1], u[u.indexOf('-b:a') + 1]], ['2', '128000'], 'a device with no stated channel limit gets stereo');
  const mono = plan(media({ container: 'mkv', audio: [{ codec: 'flac', channels: 1 }] }), { ...chrome, containers: ['mkv'], audio: [{ codec: 'flac', maxChannels: 0 }] });
  assert.equal(mono.audioAction, 'transcode');
  const m = ffmpegArgs(mono, { input: '/m/a.mkv', output: '/t/o.mkv' });
  assert.equal(m[m.indexOf('-ac') + 1], '0');
  const noChannelsKnown = plan(media({ container: 'mkv', audio: [{ codec: 'ac3' }] }), { ...chrome, containers: ['mkv'], audio: [{ codec: 'aac', maxChannels: 6 }] });
  const n = ffmpegArgs(noChannelsKnown, { input: '/m/a.mkv', output: '/t/o.mkv' });
  assert.equal(n[n.indexOf('-ac') + 1], '2', 'unknown source channels are taken as stereo');
  // alac has no encoder here, so a device that wants it still gets another codec it can have
  const alac = plan(media({ audio: [{ codec: 'alac', channels: 8 }] }), safari);
  assert.equal(alac.audioAction, 'transcode');
  const al = ffmpegArgs(alac, { input: '/m/a.mp4', output: '/t/o.mp4' });
  assert.equal(al[al.indexOf('-c:a') + 1], 'aac');
  assert.throws(() => plan(media({ audio: [{ codec: 'alac', channels: 8 }] }), { ...safari, audio: [{ codec: 'alac', maxChannels: 2 }] }), /no container the safari profile plays can hold h264 with alac/);
});

test('the container flag and movflags follow the container written', () => {
  const run = (src: string, prof: typeof chrome, m: MediaInfo) => ffmpegArgs(plan(m, prof), { input: src, output: '/t/o.out' });
  const mov = run('/m/a.mov', safari, media({ container: 'mov' }));
  assert.deepEqual(mov.slice(-5), ['-f', 'mov', '-movflags', '+faststart', '/t/o.out']);
  const mp4 = run('/m/a.mp4', chrome, media());
  assert.deepEqual(mp4.slice(-5), ['-f', 'mp4', '-movflags', '+faststart', '/t/o.out']);
  const mkv = run('/m/a.mkv', tv, media({ container: 'mkv' }));
  assert.deepEqual(mkv.slice(-3), ['-f', 'matroska', '/t/o.out']);
  const ts = run('/m/a.ts', tv, media({ container: 'ts' }));
  assert.deepEqual(ts.slice(-3), ['-f', 'mpegts', '/t/o.out']);
  const webm = run('/m/a.webm', chrome, media({ container: 'webm', video: { codec: 'vp9', width: 1280, height: 720 }, audio: [{ codec: 'opus', channels: 2 }] }));
  assert.deepEqual(webm.slice(-3), ['-f', 'webm', '/t/o.out']);
});

test('a silent video maps no audio, an audio-only file maps no video, and copy-only plans map exactly what they copy', () => {
  const silent = ffmpegArgs(plan(media({ audio: [] }), chrome), { input: '/m/a.mp4', output: '/t/o.mp4' });
  assert.equal(silent.some((x) => x.startsWith('0:a')), false);
  assert.equal(silent.includes('-c:a'), false);
  assert.equal(silent.includes('0:v:0'), true);
  const song = ffmpegArgs(plan({ container: 'mp4', audio: [{ codec: 'aac', channels: 2 }], subtitles: [] }, chrome), { input: '/m/a.m4a', output: '/t/o.mp4' });
  assert.equal(song.includes('0:v:0'), false);
  assert.equal(song.includes('-c:v'), false);
  assert.equal(song[song.indexOf('-map') + 1], '0:a:0');
  const second = ffmpegArgs(plan(media({ audio: [{ codec: 'aac' }, { codec: 'aac' }] }), chrome, { audioIndex: 1 }), { input: '/m/a.mp4', output: '/t/o.mp4' });
  assert.equal(second.includes('0:a:1'), true);
});

test('a transcode argument list is exactly what ffmpeg is told, in order', () => {
  const p = plan(media({ video: h264({ width: 3840, height: 2160, fps: 25, bitrate: 30_000_000 }) }), tv);
  assert.deepEqual(ffmpegArgs(p, { input: '/m/a.mp4', output: '/t/o.mp4', threads: 2, startSeconds: 5 }), [
    '-nostdin', '-hide_banner', '-loglevel', 'error', '-y', '-ss', '5', '-threads', '2', '-i', 'file:/m/a.mp4',
    '-map', '0:v:0', '-map', '0:a:0', '-sn', '-dn', '-map_metadata', '-1',
    '-c:v', 'libx264', '-vf', 'scale=1920:1080', '-b:v', '19872000', '-maxrate', '29808000', '-bufsize', '39744000',
    '-preset', 'veryfast', '-profile:v', 'high', '-level', '4.1', '-pix_fmt', 'yuv420p', '-c:a', 'copy', '-f', 'mp4', '-movflags', '+faststart', '/t/o.mp4',
  ]);
  const hls = ffmpegArgs(p, { input: '/m/a.mp4', output: '/t/i.m3u8', hls: { segmentSeconds: 4, segmentPattern: '/t/s%05d.ts' } });
  assert.deepEqual(hls.slice(hls.indexOf('-pix_fmt')), ['-pix_fmt', 'yuv420p', '-g', '100', '-sc_threshold', '0', '-c:a', 'copy', '-f', 'hls', '-hls_time', '4', '-hls_playlist_type', 'vod', '-hls_segment_type', 'mpegts', '-hls_segment_filename', '/t/s%05d.ts', '/t/i.m3u8']);
});

test('HLS segment length and the keyframe interval: edges, rounding, a default frame rate', () => {
  const p = plan(media({ video: h264({ width: 3840, height: 2160, fps: 29.97 }) }), chrome, { forceTranscode: true });
  const hls = (segmentSeconds: number, plan2 = p) => ffmpegArgs(plan2, { input: '/m/a.mp4', output: '/t/i.m3u8', hls: { segmentSeconds, segmentPattern: '/t/s%d.m4s' } });
  assert.equal(hls(1)[hls(1).indexOf('-hls_time') + 1], '1');
  assert.equal(hls(30)[hls(30).indexOf('-hls_time') + 1], '30');
  assert.equal(hls(6)[hls(6).indexOf('-g') + 1], '180', '6 x 29.97 rounds to 180');
  assert.equal(hls(2.5)[hls(2.5).indexOf('-g') + 1], '75');
  assert.throws(() => hls(0.99), /between 1 and 30/);
  assert.throws(() => hls(30.01), /between 1 and 30/);
  assert.throws(() => hls(NaN), /between 1 and 30/);
  const noFps = plan(media({ video: (({ fps: _f, ...rest }) => rest)(h264({ width: 3840, height: 2160 })) }), chrome, { forceTranscode: true });
  assert.equal(hls(4, noFps)[hls(4, noFps).indexOf('-g') + 1], '120', 'a frame rate of 30 is assumed');
  const copy = plan(media(), chrome);
  assert.equal(hls(6, copy).includes('-g'), false, 'a copied video keeps its own keyframes');
  assert.throws(() => ffmpegArgs(p, { input: '/m/a.mp4', output: '/t/i.m3u8', hls: { segmentSeconds: 6, segmentPattern: '-%d.m4s' } }), /^PlanError: segment path|segment path "-%d.m4s" begins with "-"/);
});

test('path errors say which path and show only its first twenty characters', () => {
  const p = plan(media(), chrome);
  const base = { input: '/m/a.mp4', output: '/t/o.mp4' };
  const long = '-' + 'x'.repeat(40);
  assert.throws(() => ffmpegArgs(p, { ...base, input: long }), (e: Error) => e.message === `input path "${long.slice(0, 20)}" begins with "-" and would be read as an option`);
  assert.throws(() => ffmpegArgs(p, { ...base, output: long }), (e: Error) => e.message.startsWith('output path "') && !e.message.includes('x'.repeat(30)));
  assert.throws(() => ffmpegArgs(p, { ...base, input: 'https://' + 'x'.repeat(40) }), (e: Error) => e.message === `input path "${('https://' + 'x'.repeat(40)).slice(0, 20)}" looks like a URL or protocol; give a local file path`);
  assert.throws(() => ffmpegArgs(p, { ...base, input: 123 as unknown as string }), /input path is empty/);
  assert.throws(() => ffmpegArgs(p, { ...base, output: undefined as unknown as string }), /output path is empty/);
  assert.throws(() => ffmpegArgs(p, { ...base, input: 'a\u0000b' }), /input path has a NUL byte/);
  const burn = plan(media({ subtitles: [{ format: 'ass' }] }), chrome, { subtitleIndex: 0 });
  assert.throws(() => ffmpegArgs(burn, { ...base, subtitleSource: '-x.ass' }), /subtitle source path "-x.ass" begins with "-"/);
  assert.throws(() => ffmpegArgs(burn, { ...base, subtitleSource: 'http://x/y.ass' }), /subtitle source path/);
  assert.throws(() => ffmpegArgs(p, { ...base, input: 'ftp://host/file:a.mp4' }), /URL or protocol/, 'a file: later in the string does not make it local');
  assert.throws(() => ffmpegArgs(p, { ...base, input: 'xfile:/m/a.mp4' }), /URL or protocol/);
  assert.equal(ffmpegArgs(p, { ...base, input: 'file:/m/a.mp4' })[6], 'file:/m/a.mp4');
  assert.equal(ffmpegArgs(p, { ...base, input: './file:x.mp4' })[6], 'file:./file:x.mp4', 'only a leading file: counts');
  assert.equal(ffmpegArgs(p, { ...base, input: '/m/C:/x.mp4' })[6], 'file:/m/C:/x.mp4', 'only a leading drive letter counts');
  assert.equal(ffmpegArgs(p, { ...base, input: 'D:/media/x.mp4' })[6], 'D:/media/x.mp4');
  assert.equal(ffmpegArgs(p, { ...base, input: 'D:\\media\\x.mp4' })[6], 'D:\\media\\x.mp4');
  assert.throws(() => ffmpegArgs(p, { ...base, input: 'DD:/media/x.mp4' }), /URL or protocol/);
});

test('the burned-in subtitle source defaults to the input and the stream index is the chosen track', () => {
  const m = media({ subtitles: [{ format: 'srt' }, { format: 'ass' }] });
  const p = plan(m, { ...chrome, subtitles: ['webvtt'] }, { subtitleIndex: 1 });
  const a = ffmpegArgs(p, { input: '/m/movie.mkv', output: '/t/o.mp4' });
  assert.equal(a[a.indexOf('-vf') + 1], 'subtitles=filename=/m/movie.mkv:si=1');
  const b = ffmpegArgs(p, { input: '/m/movie.mkv', output: '/t/o.mp4', subtitleSource: '/m/sub.ass' });
  assert.equal(b[b.indexOf('-vf') + 1], 'subtitles=filename=/m/sub.ass:si=1');
  const hdr = plan(media({ subtitles: [{ format: 'ass' }], video: h264({ hdr: true, width: 3840, height: 2160 }) }), { ...chrome, hdr: false }, { subtitleIndex: 0 });
  const h = ffmpegArgs(hdr, { input: '/m/a.mkv', output: '/t/o.mp4' });
  const vf = h[h.indexOf('-vf') + 1]!;
  assert.ok(vf.startsWith('subtitles=') && vf.includes(',zscale=t=linear') && vf.endsWith(',scale=3840:2160') === false);
  assert.equal(h[h.indexOf('-vf') + 1]!.split(',').filter((x) => x.startsWith('subtitles=')).length, 1);
});

test('HDR is tone-mapped only when the picture is HDR and the device is not', () => {
  const hdrVideo = h264({ hdr: true });
  const mapped = (prof: typeof chrome) => { const a = ffmpegArgs(plan(media({ video: hdrVideo }), prof), { input: '/m/a.mp4', output: '/t/o.mp4' }); return a.includes('-vf') && a[a.indexOf('-vf') + 1]!.includes('tonemap'); };
  assert.equal(mapped(chrome), true);
  assert.equal(mapped({ ...chrome, hdr: true }), false);
  const sdr = plan(media({ video: h264({ width: 3840, height: 2160 }) }), tv);
  assert.equal(ffmpegArgs(sdr, { input: '/m/a.mp4', output: '/t/o.mp4' }).join(' ').includes('tonemap'), false);
  const a = ffmpegArgs(plan(media({ video: h264({ hdr: true, width: 3840, height: 2160 }) }), tv), { input: '/m/a.mp4', output: '/t/o.mp4' });
  assert.match(a[a.indexOf('-vf') + 1]!, /^zscale=t=linear:npl=100,.*format=yuv420p,scale=1920:1080$/);
});

// ------------------------------------------------------------ the ladder

test('the ladder takes its size, rate, bitrate and codec from the device', () => {
  const m = media({ video: h264({ width: 3840, height: 2160, fps: 60 }) });
  const rungs = ladderFor(m, tv);
  assert.equal(rungs.at(-1)!.height, 1080);
  assert.equal(rungs.at(-1)!.width, 1920);
  assert.ok(rungs.every((x) => x.frameRate === 60));
  assert.ok(rungs.every((x) => x.codecs.startsWith('avc1.')));
  assert.ok(rungs.every((x) => x.bandwidth <= 20_000_000));
  const slow = ladderFor(m, { ...tv, video: [{ codec: 'h264', maxFps: 30, maxWidth: 1920, maxHeight: 1080 }] });
  assert.ok(slow.every((x) => x.frameRate === 30));
  const keepsFps = ladderFor(m, { ...tv, video: [{ codec: 'h264', maxWidth: 1920, maxHeight: 1080 }] });
  assert.ok(keepsFps.every((x) => x.frameRate === 60));
  const noFps = ladderFor(media({ video: (({ fps: _f, ...rest }) => rest)(h264({ width: 1920, height: 1080 })) }), tv);
  assert.ok(noFps.every((x) => x.frameRate === 30), 'the default frame rate');
  const hevcOnly = ladderFor(m, { ...safari, video: [{ codec: 'hevc', maxWidth: 1920, maxHeight: 1080 }] });
  assert.ok(hevcOnly.every((x) => x.codecs.startsWith('hvc1.') || x.codecs.startsWith('hev1.')), hevcOnly[0]!.codecs);
  const av1Only = ladderFor(m, { ...chrome, video: [{ codec: 'av1' }] });
  assert.ok(av1Only.every((x) => x.codecs.startsWith('av01.')), av1Only[0]!.codecs);
  const vp9Only = ladderFor(m, { ...chrome, video: [{ codec: 'vp9' }] });
  assert.ok(vp9Only.every((x) => x.codecs.startsWith('avc1.')), 'a codec the ladder has no strings for is written as h264');
  const h264Second = ladderFor(m, { ...chrome, video: [{ codec: 'av1' }, { codec: 'h264', maxWidth: 1280, maxHeight: 720 }] });
  assert.equal(h264Second.at(-1)!.height, 720, 'the h264 entry is the one used');
  assert.ok(h264Second.every((x) => x.codecs.startsWith('avc1.')));
});

test('the ladder scales a source that is bigger than the device by the tighter side, evenly, and cuts rungs above the link', () => {
  const m = media({ video: h264({ width: 4000, height: 2000, fps: 30 }) });
  const wide = ladderFor(m, { ...tv, video: [{ codec: 'h264', maxWidth: 1000 }] });
  assert.deepEqual([wide.at(-1)!.width, wide.at(-1)!.height], [1000, 500]);
  const tall = ladderFor(m, { ...tv, video: [{ codec: 'h264', maxHeight: 500 }] });
  assert.deepEqual([tall.at(-1)!.width, tall.at(-1)!.height], [1000, 500]);
  const both = ladderFor(m, { ...tv, video: [{ codec: 'h264', maxWidth: 1000, maxHeight: 400 }] });
  assert.deepEqual([both.at(-1)!.width, both.at(-1)!.height], [800, 400]);
  const small = ladderFor(media({ video: h264({ width: 640, height: 360 }) }), { ...tv, video: [{ codec: 'h264', maxWidth: 1920, maxHeight: 1080 }] });
  assert.deepEqual([small.at(-1)!.width, small.at(-1)!.height], [640, 360], 'never scaled up');
  for (const rotation of [90, 270] as const) {
    const r = ladderFor(media({ video: h264({ width: 1920, height: 1080, rotation }) }), chrome);
    assert.deepEqual([r.at(-1)!.width, r.at(-1)!.height], [1080, 1920], `rotation ${rotation}`);
  }
  const turned = ladderFor(media({ video: h264({ width: 1920, height: 1080, rotation: 180 }) }), chrome);
  assert.deepEqual([turned.at(-1)!.width, turned.at(-1)!.height], [1920, 1080]);
  const odd = ladderFor(media({ video: h264({ width: 1999, height: 999 }) }), { ...tv, video: [{ codec: 'h264', maxWidth: 1001 }] });
  assert.ok(odd.at(-1)!.width % 2 === 0 && odd.at(-1)!.height % 2 === 0);
  const capped = ladderFor(media({ video: h264({ width: 1920, height: 1080 }) }), chrome, { maxBitrate: 5_000_000 });
  assert.ok(capped.length >= 1 && capped.slice(1).every((x) => x.bandwidth <= 5_000_000), 'rungs above the link are cut but the first stays');
  assert.ok(capped.every((x) => x.videoBitrate <= 5_000_000 - 128_000));
  const uncapped = ladderFor(media({ video: h264({ width: 1920, height: 1080 }) }), chrome);
  assert.ok(uncapped.length > capped.length);
  assert.ok(uncapped.some((x) => x.bandwidth > 5_000_000));
  const tiny = ladderFor(media({ video: h264({ width: 1920, height: 1080 }) }), chrome, { maxBitrate: 50_000 });
  assert.equal(tiny.length >= 1, true);
  assert.ok(tiny.every((x) => x.videoBitrate === 100_000), 'the floor is 100 kbit/s');
  const exact = uncapped.find((x) => x.height === 360)!;
  const atEdge = ladderFor(media({ video: h264({ width: 1920, height: 1080 }) }), chrome, { maxBitrate: exact.bandwidth });
  assert.ok(atEdge.some((x) => x.height === 360 && x.bandwidth <= exact.bandwidth), 'a rung exactly at the link is kept');
});

test('probe tracks: a disabled video is found even when another kind of track comes first; mp3 codec strings may carry more after the object type', () => {
  const m = mediaFromProbe(fakeProbe({}, atrack(), vtrack({ enabled: false, width: 640, height: 360 })));
  assert.deepEqual([m.video?.width, m.video?.height], [640, 360]);
  assert.equal(mediaFromProbe(fakeProbe({}, atrack({ kind: 'subtitle' }), vtrack({ enabled: false }))).video?.width, 1920);
  for (const cs of ['mp4a.69.1', 'mp4a.6B.1']) assert.equal(mediaFromProbe(fakeProbe({}, atrack({ codecString: cs }))).audio[0]!.codec, 'mp3', cs);
  assert.equal(mediaFromProbe(fakeProbe({}, atrack({ codecString: 'xmp4a.69' }))).audio[0]!.codec, 'aac');
});

test('the frame rate limit has a hundredth of a frame of slack, and no more', () => {
  const t = (fps: number) => plan(media({ video: h264({ fps }) }), tv).videoReasons.map((x) => x.code);
  assert.deepEqual(t(60.01), []);
  assert.deepEqual(t(60.0100001), ['VideoFramerateTooHigh']);
});

test('a source codec the device does not take is replaced even when other limits are also exceeded', () => {
  const p = plan(media({ video: { codec: 'hevc', width: 3840, height: 2160, bitrate: 40_000_000 } }), tv);
  assert.deepEqual(p.videoReasons.map((x) => x.code), ['VideoCodecNotSupported', 'VideoBitrateTooHigh']);
  assert.equal(p.target!.codec, 'h264');
  const none = plan(media(), { ...chrome, video: [] });
  assert.equal(none.target!.codec, 'h264', 'a device that lists no video at all still gets h264');
  assert.deepEqual(none.videoReasons.map((x) => x.code), ['VideoCodecNotSupported']);
});

test('a quarter turn of 90 degrees already shows the target size, so no scale is added', () => {
  const p = plan(media({ video: h264({ width: 1080, height: 1920, rotation: 90 }) }), chrome, { forceTranscode: true });
  assert.deepEqual([p.target!.width, p.target!.height], [1920, 1080]);
  assert.equal(ffmpegArgs(p, { input: '/m/a.mp4', output: '/t/o.mp4' }).includes('-vf'), false);
  const q = plan(media({ video: h264({ width: 1080, height: 1920, rotation: 0 }) }), chrome, { forceTranscode: true });
  assert.equal(ffmpegArgs(q, { input: '/m/a.mp4', output: '/t/o.mp4' }).includes('-vf'), false);
});
