import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AUDIO_EXT, SUBTITLE_EXT, VIDEO_EXT, identify, parseAlbumDir, parseDiscDir, parseQuality, parseSeasonDir, parseSidecar, parseTrackName, splitExt, titleKey, episodeKey, movieKey } from './index.ts';
import type { Episode, Extra, Movie, Options, Track } from './index.ts';

const NOW = Date.UTC(2026, 5, 1);
const O: Options = { now: () => NOW };
const mov = (p: string, o: Options = O) => {
  const r = identify(p, o);
  assert.equal(r.kind, 'movie', `${p} -> ${JSON.stringify(r)}`);
  return r as Movie;
};
const ep = (p: string, o: Options = O) => {
  const r = identify(p, o);
  assert.equal(r.kind, 'episode', `${p} -> ${JSON.stringify(r)}`);
  return r as Episode;
};

test('splitExt only strips extensions that are media or sidecars', () => {
  assert.deepEqual(splitExt('Movie.2019.mkv'), { base: 'Movie.2019', ext: 'mkv' });
  assert.deepEqual(splitExt('Dr. Strangelove'), { base: 'Dr. Strangelove', ext: '' });
  assert.deepEqual(splitExt('Mr.Robot.S01E01.1080p'), { base: 'Mr.Robot.S01E01.1080p', ext: '' });
  assert.deepEqual(splitExt('song.FLAC'), { base: 'song', ext: 'flac' });
});

test('movies: release names, brackets, year as title, the title keeps its own numbers', () => {
  const rows: [string, string, number | undefined][] = [
    ['The.Matrix.1999.1080p.BluRay.x264-GRP.mkv', 'The Matrix', 1999],
    ['Blade Runner 2049 (2017) 2160p.mkv', 'Blade Runner 2049', 2017],
    ['Blade.Runner.2049.2017.UHD.BluRay.mkv', 'Blade Runner 2049', 2017],
    ['1917.2019.1080p.WEB-DL.mkv', '1917', 2019],
    ['1917.1080p.WEB-DL.mkv', '1917', undefined],
    ['2001 A Space Odyssey (1968).mkv', '2001 A Space Odyssey', 1968],
    ['Se7en.1995.REMASTERED.1080p.mkv', 'Se7en', 1995],
    ['Spider-Man: No Way Home (2021).mp4', 'Spider-Man: No Way Home', 2021],
    ['S.W.A.T.2003.720p.HDTV.mkv', 'S.W.A.T.', 2003],
    ['Amélie (2001).avi', 'Amélie', 2001],
    ['Movie_Name_2010_DVDRip_XviD.avi', 'Movie Name', 2010],
    ['Just A Title.mkv', 'Just A Title', undefined],
  ];
  for (const [p, title, year] of rows) {
    const m = mov(p);
    assert.equal(m.title, title, p);
    assert.equal(m.year, year, p);
  }
  assert.equal(mov('Movie 2040.mkv').year, undefined);
  assert.equal(mov('Movie.2030.mkv', { now: () => Date.UTC(2029, 0, 1) }).year, 2030);
});

test('movie quality, group, editions, parts, ids', () => {
  const m = mov('Dune.2021.IMAX.2160p.UHD.BluRay.REMUX.HDR10.DV.TrueHD.Atmos.7.1.HEVC-FraMeSToR.mkv');
  assert.deepEqual([m.title, m.year], ['Dune', 2021]);
  assert.equal(m.quality.resolution, '2160p');
  assert.equal(m.quality.source, 'bluray');
  assert.equal(m.quality.videoCodec, 'h265');
  assert.equal(m.quality.group, 'FraMeSToR');
  assert.deepEqual(m.quality.hdr, ['hdr10', 'dv']);
  assert.ok(m.quality.audio.includes('truehd') && m.quality.audio.includes('atmos') && m.quality.audio.includes('7.1'));
  assert.ok(m.quality.flags.includes('imax'));
  assert.equal(mov("Blade Runner (1982) Director's Cut.mkv").edition?.toLowerCase(), "director's cut");
  assert.equal(mov('Apocalypse Now (1979) {edition-Final Cut}.mkv').edition, 'Final Cut');
  assert.equal(mov('Movie (2000) - CD2.avi').part, 2);
  assert.equal(mov('Movie.2000.part1.avi').part, 1);
  const ids = mov('Movies/The Matrix (1999) {tmdb-603} [imdbid-tt0133093]/The Matrix (1999).mkv');
  assert.deepEqual(ids.ids, { tmdb: '603', imdb: 'tt0133093' });
  assert.deepEqual(mov('The Matrix (1999) {tmdb-603} [imdbid-tt0133093].mkv').ids, { tmdb: '603', imdb: 'tt0133093' });
  assert.equal(mov('The Matrix (1999) tt0133093.mkv').ids.imdb, 'tt0133093');
});

test('movies: the folder fills in when the file name says little', () => {
  const m = mov('The Matrix (1999) {tmdb-603}/movie.mkv');
  assert.deepEqual([m.title, m.year, m.ids.tmdb], ['The Matrix', 1999, '603']);
  const m2 = mov('Inception (2010)/Inception.1080p.mkv');
  assert.deepEqual([m2.title, m2.year], ['Inception', 2010]);
  const m3 = mov('Inception (2010)/Inception (2010) - 1080p.mkv');
  assert.equal(m3.year, 2010);
});

test('episodes: SxxEyy forms, multi-episode and ranges', () => {
  const rows: [string, number | undefined, number[]][] = [
    ['Show.Name.S01E02.720p.HDTV.x264-GRP.mkv', 1, [2]],
    ['Show Name - S02E05 - Title Here.mkv', 2, [5]],
    ['Show.Name.S01E02E03.mkv', 1, [2, 3]],
    ['Show.Name.S01E02-E04.mkv', 1, [2, 3, 4]],
    ['Show.Name.S01E02-04.mkv', 1, [2, 3, 4]],
    ['Show.Name.S01E02+E03.mkv', 1, [2, 3]],
    ['Show Name 1x07.avi', 1, [7]],
    ['Show Name 3x02-03.avi', 3, [2, 3]],
    ['Show Name Season 2 Episode 9.mkv', 2, [9]],
    ['Show.Name.s10e100.mkv', 10, [100]],
  ];
  for (const [p, s, e] of rows) {
    const r = ep(p);
    assert.equal(r.series, 'Show Name', p);
    assert.equal(r.season, s, p);
    assert.deepEqual(r.episodes, e, p);
  }
  assert.equal(ep('Show Name - S02E05 - Title Here.mkv').title, 'Title Here');
  assert.equal(ep('Show.Name.S01E02.The.Pilot.1080p.WEB-DL.mkv').title, 'The Pilot');
  assert.equal(ep('Show.Name.S01E02.1080p.mkv').quality.resolution, '1080p');
  assert.equal(ep('Show Name (2010) S01E01.mkv').seriesYear, 2010);
  assert.equal(ep('Show Name (2010) S01E01.mkv').series, 'Show Name');
});

test('episodes are not confused with resolutions or codecs', () => {
  assert.equal(identify('Some.Movie.1920x1080.x264.mkv', O).kind, 'movie');
  assert.equal(identify('The.Matrix.1999.1080p.mkv', { ...O, library: 'movies' }).kind, 'movie');
});

test('episodes: daily shows by date, ambiguous day-month order is not guessed', () => {
  const d = ep('The Daily Show 2024-03-15 Guest Name.mkv');
  assert.equal(d.date, '2024-03-15');
  assert.equal(d.season, undefined);
  assert.deepEqual(ep('Show.2024.03.15.720p.mkv').date, '2024-03-15');
  assert.equal(ep('Show 15.03.2024.mkv').date, '2024-03-15');
  assert.notEqual(identify('Show 05.03.2024.mkv', O).kind, 'episode');
  assert.notEqual(identify('Show 2024-02-31.mkv', O).kind, 'episode');
});

test('folders give the series, season and year; the file gives only what it has', () => {
  const r = ep('Breaking Bad (2008) {tvdb-81189}/Season 02/Breaking.Bad.S02E03.mkv');
  assert.deepEqual([r.series, r.seriesYear, r.season, r.episodes, r.ids.tvdb], ['Breaking Bad', 2008, 2, [3], '81189']);
  const r2 = ep('Show/Season 3/05 - The Title.mkv');
  assert.deepEqual([r2.series, r2.season, r2.episodes, r2.title], ['Show', 3, [5], 'The Title']);
  const r3 = ep('Show/S04/Episode 12.mkv');
  assert.deepEqual([r3.season, r3.episodes], [4, [12]]);
  const r4 = ep('Show/Season 1/Show.102.mkv');
  assert.deepEqual([r4.season, r4.episodes, r4.pattern], [1, [2], 'concatenated']);
  const r5 = ep('Show/Specials/Show.S00E03.mkv');
  assert.deepEqual([r5.season, r5.special], [0, true]);
  assert.equal(ep('Show/Specials/Behind It All 02.mkv', { ...O, library: 'series' }).special, true);
  assert.equal(ep('Show/Season 1/Totally Different Name S01E01.mkv').series, 'Show');
  assert.equal(ep('Show/Season 1/Totally Different Name S01E01.mkv', { ...O, prefer: 'file' }).series, 'Totally Different Name');
  assert.equal(identify('Show/Season 1/Show.1080.mkv', O).kind === 'episode', false);
});

test('season folders: languages, shapes, specials', () => {
  assert.equal(parseSeasonDir('Season 01'), 1);
  assert.equal(parseSeasonDir('season 12'), 12);
  assert.equal(parseSeasonDir('S3'), 3);
  assert.equal(parseSeasonDir('Staffel 4'), 4);
  assert.equal(parseSeasonDir('Saison_2'), 2);
  assert.equal(parseSeasonDir('Series 2'), 2);
  assert.equal(parseSeasonDir('Season 1 (2008)'), 1);
  assert.equal(parseSeasonDir('Specials'), 0);
  assert.equal(parseSeasonDir('Season 0'), 0);
  assert.equal(parseSeasonDir('Seasoned Greetings'), undefined);
  assert.equal(parseSeasonDir('Show Name'), undefined);
});

test('anime: fansub names, absolute numbers, ranges, versions, CRC', () => {
  const a = ep('[SubGroup] Some Anime Title - 05 [1080p][ABCD1234].mkv');
  assert.deepEqual([a.series, a.absolute, a.episodes, a.quality.group, a.quality.resolution, a.pattern], ['Some Anime Title', [5], [5], 'SubGroup', '1080p', 'absolute']);
  assert.deepEqual(ep('[Grp] Title - 12v2 (720p) [1A2B3C4D].mkv').absolute, [12]);
  assert.deepEqual(ep('[Grp] Title - 05-07 [480p].mkv').absolute, [5, 6, 7]);
  assert.deepEqual(ep('[Grp] Title - 123.mkv').absolute, [123]);
  const both = ep('Anime - S02E05 (053).mkv');
  assert.deepEqual([both.season, both.episodes, both.absolute], [2, [5], [53]]);
  assert.equal(ep('Anime/Season 1/[Grp] Anime - 03 [BD 1080p].mkv').series, 'Anime');
  assert.equal(ep('Anime/Season 1/[Grp] Anime - 03 [BD 1080p].mkv').season, 1);
});

test('episode keys compare across naming styles', () => {
  assert.equal(episodeKey(ep('The Show.S01E02.mkv')), episodeKey(ep('Show - 1x02.avi')));
  assert.notEqual(episodeKey(ep('Show.S01E02.mkv')), episodeKey(ep('Show.S01E03.mkv')));
  assert.equal(movieKey(mov('The Matrix (1999).mkv')), movieKey(mov('Matrix.1999.1080p.mkv')));
  assert.equal(titleKey('Tom & Jerry: The Movie'), 'tom and jerry the movie');
});

test('quality words are read on their own', () => {
  const q = parseQuality('Name 720p WEB-DL DDP5.1 H.264 MULTi PROPER REPACK-GROUP');
  assert.deepEqual([q.resolution, q.source, q.videoCodec, q.group], ['720p', 'web-dl', 'h264', 'GROUP']);
  assert.ok(q.audio.some((a) => a.startsWith('ddp')));
  assert.ok(q.languages.includes('multi'));
  assert.deepEqual([...q.flags].sort(), ['proper', 'repack']);
  assert.deepEqual(parseQuality('nothing here'), { audio: [], hdr: [], languages: [], flags: [] });
});

test('extras: folders and suffixes', () => {
  const t = identify('Movies/Inception (2010)/Trailers/Official Trailer.mkv', { ...O, library: 'movies' }) as Extra;
  assert.deepEqual([t.kind, t.category, t.of], ['extra', 'trailer', 'Inception']);
  const s = identify('Inception (2010)-trailer.mkv', O) as Extra;
  assert.deepEqual([s.kind, s.category, s.of], ['extra', 'trailer', 'Inception']);
  const f = identify('Show/Featurettes/Making Of.mkv', { ...O, library: 'series' }) as Extra;
  assert.deepEqual([f.category, f.of], ['featurette', 'Show']);
});

test('music: track names in every common shape', () => {
  assert.deepEqual(parseTrackName('01 - Title'), { title: 'Title', track: 1, pattern: 'track-title' });
  assert.deepEqual(parseTrackName('01. Title'), { title: 'Title', track: 1, pattern: 'track-title' });
  assert.deepEqual(parseTrackName('1-02 Title'), { title: 'Title', track: 2, disc: 1, pattern: 'disc-track' });
  assert.deepEqual(parseTrackName('2.05 - Title'), { title: 'Title', track: 5, disc: 2, pattern: 'disc-track' });
  assert.deepEqual(parseTrackName('03_Some_Title'), { title: 'Some Title', track: 3, pattern: 'track-title' });
  assert.deepEqual(parseTrackName('Artist - Title'), { title: 'Title', artist: 'Artist', pattern: 'artist-title' });
  assert.deepEqual(parseTrackName('04 - Artist - Title'), { title: 'Title', track: 4, artist: 'Artist', pattern: 'track-artist-title' });
  assert.deepEqual(parseTrackName('04 - Artist - Title', { artists: ['Other'] }), { title: 'Artist - Title', track: 4, pattern: 'track-title' });
  assert.deepEqual(parseTrackName('21 Guns'), { title: '21 Guns', pattern: 'title' });
  assert.deepEqual(parseTrackName('1979'), { title: '1979', pattern: 'title' });
  assert.deepEqual(parseTrackName('Just A Name'), { title: 'Just A Name', pattern: 'title' });
});

test('music: albums, discs and artists from the folders', () => {
  const t = identify('Pink Floyd/The Wall (1979) [FLAC]/Disc 2/05 - Comfortably Numb.flac', O) as Track;
  assert.deepEqual([t.kind, t.artist, t.albumArtist, t.album, t.year, t.disc, t.track, t.title, t.compilation], ['track', 'Pink Floyd', 'Pink Floyd', 'The Wall', 1979, 2, 5, 'Comfortably Numb', false]);
  const t2 = identify('Artist - Album (2005)/01 - Song.mp3', O) as Track;
  assert.deepEqual([t2.albumArtist, t2.album, t2.year, t2.artist], ['Artist', 'Album', 2005, 'Artist']);
  assert.equal(t2.album, 'Album');
  const v = identify('Various Artists/Hits 2001/03 - Some Band - Some Song.mp3', O) as Track;
  assert.deepEqual([v.compilation, v.artist, v.title, v.albumArtist], [true, 'Some Band', 'Some Song', 'Various Artists']);
  const d = identify('A/B/1-02 Song.flac', O) as Track;
  assert.deepEqual([d.disc, d.track], [1, 2]);
  assert.deepEqual(parseAlbumDir('Artist - Album Name (2010) [FLAC 24-bit]'), { artist: 'Artist', album: 'Album Name', year: 2010, tags: ['flac', '24-bit'] });
  assert.equal(parseDiscDir('CD2'), 2);
  assert.equal(parseDiscDir('Disc 01 - Bonus'), 1);
  assert.equal(parseDiscDir('Discography'), undefined);
});

test('sidecars: language and flags', () => {
  assert.deepEqual(parseSidecar('Movie (2019).en.srt'), { stem: 'Movie (2019)', ext: 'srt', language: 'en', flags: [] });
  assert.deepEqual(parseSidecar('Movie.2019.en.forced.srt'), { stem: 'Movie.2019', ext: 'srt', language: 'en', flags: ['forced'] });
  assert.deepEqual(parseSidecar('Show.S01E01.pt-BR.sdh.ass'), { stem: 'Show.S01E01', ext: 'ass', language: 'pt-br', flags: ['sdh'] });
  assert.deepEqual(parseSidecar('Movie.srt'), { stem: 'Movie', ext: 'srt', flags: [] });
  assert.equal(parseSidecar('Movie.mkv'), undefined);
  assert.equal(parseSidecar('noext'), undefined);
});

test('hostile and odd input: long strings, traversal, empties, control characters', () => {
  assert.equal(identify('', O).kind, 'unknown');
  assert.equal(identify('../../etc/passwd', O).kind, 'unknown');
  assert.equal(identify('/', O).kind, 'unknown');
  const t0 = Date.now();
  for (const nasty of ['S01E01' + '-E01'.repeat(10_000) + '.mkv', 'a'.repeat(200_000) + '.mkv', ('1.'.repeat(50_000)) + 'mkv', '['.repeat(50_000), ('(2001) ').repeat(20_000) + '.mkv', 'Show S01E01' + '-'.repeat(100_000)]) identify(nasty, O);
  assert.ok(Date.now() - t0 < 2000, `took ${Date.now() - t0}ms`);
  const r = identify('S01E01' + '-E03'.repeat(30) + '.mkv', { ...O, library: 'series' }) as Episode;
  assert.ok(r.episodes.length <= 22);
  assert.equal(identify('Show.S01E01-E999.mkv', O).kind, 'episode');
  assert.ok((identify('Show.S01E01-E999.mkv', O) as Episode).episodes.length <= 3);
  assert.equal(identify('nul\u0000byte.mkv', O).kind, 'movie');
  assert.deepEqual(identify('a'.repeat(300) + '.mkv', O), { kind: 'unknown', source: 'a'.repeat(100), reason: 'a name is longer than 255 characters' });
});

test('the library option decides between series and movies', () => {
  assert.equal(identify('Show 101.mkv', { ...O, library: 'movies' }).kind, 'movie');
  assert.equal(identify('Show.S01E01.mkv', { ...O, library: 'movies' }).kind, 'movie');
  assert.equal(identify('Random Movie (2000).mkv', { ...O, library: 'series' }).kind, 'unknown');
  assert.equal(identify('Show 101.mkv', { ...O, library: 'series', concatenated: true }).kind, 'episode');
  assert.equal(identify('song.flac', O).kind, 'track');
  assert.equal(identify('song.mkv', { ...O, library: 'music' }).kind, 'track');
});

// ------------------------------------------------------------ defects found by the night shift

test('a bare episode number in a season folder is an episode, not a movie called "05"', () => {
  const a = ep('Show/Season 3/05.mkv');
  assert.deepEqual([a.series, a.season, a.episodes, a.pattern], ['Show', 3, [5], 'bare-number']);
  const b = ep('Show/Season 1/102.mkv');
  assert.deepEqual([b.season, b.episodes, b.pattern], [1, [2], 'concatenated']);
  assert.deepEqual(ep('Show/Season 2/7.mkv').episodes, [7]);
  assert.deepEqual(ep('Show/Season 2/12v2.mkv').episodes, [12]);
  assert.deepEqual(ep('Show/05.mkv', { ...O, library: 'series' }).episodes, [5]);
  assert.equal(identify('Show/Season 1/2012.mkv', O).kind, 'movie'); // a year is not an episode
  assert.equal(identify('Show/Season 1/1080.mkv', O).kind, 'movie'); // nor a resolution
  assert.equal(identify('05.mkv', O).kind, 'movie'); // with no series context a number is a title
  assert.equal(identify('Show/Season 1/1234567.mkv', O).kind, 'movie');
});

test('a dash-delimited episode number in the middle of a season-folder name is read', () => {
  const r = ep('Show/Season 1/Show - 05 - Title Here.mkv');
  assert.deepEqual([r.series, r.season, r.episodes, r.title, r.pattern], ['Show', 1, [5], 'Title Here', 'dash-number']);
  assert.deepEqual(ep('Show/Season 2/Show - 12v2 - The Title 1080p.mkv').episodes, [12]);
  assert.equal(identify('Show - 05 - Title Here.mkv', O).kind, 'movie'); // outside a series context it is just a title
});

test('a series year before the episode marker is not left in the series name', () => {
  for (const p of ['Show (2019) - S01E01.mkv', 'Show (2019)-S01E01.mkv', 'Show.2019.-.S01E01.mkv', 'Show [2019] - S01E01 - Title.mkv', 'Show 2019 - S01E01.mkv']) {
    const r = ep(p);
    assert.deepEqual([r.series, r.seriesYear], ['Show', 2019], p);
  }
  assert.equal(ep('Show - S01E01.mkv').seriesYear, undefined);
  assert.equal(ep('Show - S01E01.mkv').series, 'Show');
});

test('extras inside a season folder belong to the series, not to "Season 1"', () => {
  const e = identify('Show/Season 1/Extras/Bloopers.mkv', O) as Extra;
  assert.deepEqual([e.kind, e.category, e.of], ['extra', 'extra', 'Show']);
  const f = identify('Show (2010)/Season 02/Featurettes/Making Of.mkv', { ...O, library: 'series' }) as Extra;
  assert.deepEqual([f.category, f.of], ['featurette', 'Show']);
  const g = identify('Season 1/Extras/Bloopers.mkv', O) as Extra;
  assert.equal(g.of, undefined);
});

test('subtitle files give the title of the media they sit next to, not their language code', () => {
  const m = mov('Movie Name.en.srt');
  assert.equal(m.title, 'Movie Name');
  assert.equal(mov('Movie Name.en.forced.srt').title, 'Movie Name');
  assert.equal(mov('Movie Name (2019).pt-BR.sdh.srt').title, 'Movie Name');
  const e = ep('Show/Season 1/Show.S01E01.en.srt');
  assert.deepEqual([e.series, e.episodes, e.title], ['Show', [1], undefined]);
  assert.equal(ep('Show/Season 1/Show - S01E01 - Pilot.en.srt').title, 'Pilot');
  assert.equal(mov('Movie.Name.srt').title, 'Movie Name');
  assert.equal(mov('Dr. Strangelove.srt').title, 'Dr. Strangelove');
});

// ------------------------------------------------------------ extensions and text helpers

test('every extension in the media and sidecar sets is stripped, in any case, and only at the very end of the name', () => {
  for (const e of ['mkv', 'mp4', 'avi', 'm4v', 'mov', 'wmv', 'ts', 'm2ts', 'mpg', 'mpeg', 'webm', 'flv', 'iso', 'ogm', 'ogv', 'divx', 'vob', '3gp']) {
    assert.ok(VIDEO_EXT.has(e), e);
    assert.deepEqual(splitExt(`Name.${e}`), { base: 'Name', ext: e }, e);
    assert.deepEqual(splitExt(`Name.${e.toUpperCase()}`), { base: 'Name', ext: e }, e);
  }
  for (const e of ['mp3', 'flac', 'm4a', 'm4b', 'aac', 'ogg', 'oga', 'opus', 'wav', 'wma', 'alac', 'ape', 'wv', 'aiff', 'aif', 'dsf', 'mka']) {
    assert.ok(AUDIO_EXT.has(e), e);
    assert.deepEqual(splitExt(`Name.${e}`), { base: 'Name', ext: e }, e);
  }
  for (const e of ['srt', 'vtt', 'ass', 'ssa', 'sub', 'idx', 'sup', 'ttml', 'smi']) {
    assert.ok(SUBTITLE_EXT.has(e), e);
    assert.deepEqual(splitExt(`Name.${e}`), { base: 'Name', ext: e }, e);
  }
  for (const e of ['nfo', 'jpg', 'jpeg', 'png', 'txt']) assert.deepEqual(splitExt(`Name.${e.toUpperCase()}`), { base: 'Name', ext: e }, e);
  assert.deepEqual(splitExt('Name.xyz'), { base: 'Name.xyz', ext: '' });
  assert.deepEqual(splitExt('Name.mkv-sample'), { base: 'Name.mkv-sample', ext: '' });
  assert.deepEqual(splitExt('a\nb.mkv'), { base: 'a\nb.mkv', ext: '' });
  assert.deepEqual(splitExt('.mkv'), { base: '.mkv', ext: '' });
  assert.deepEqual(splitExt('a.mkv.mkv'), { base: 'a.mkv', ext: 'mkv' });
  assert.deepEqual(splitExt('Name.toolong'), { base: 'Name.toolong', ext: '' });
});

test('titleKey: no case, accents, leading article, punctuation; & is and', () => {
  assert.equal(titleKey('The Matrix'), 'matrix');
  assert.equal(titleKey('A Beautiful Mind'), 'beautiful mind');
  assert.equal(titleKey('An American Tail'), 'american tail');
  assert.equal(titleKey('Theory of Everything'), 'theory of everything'); // "The" must be a whole word
  assert.equal(titleKey('Another Day'), 'another day');
  assert.equal(titleKey('The'), 'the');
  assert.equal(titleKey('The  Matrix'), 'matrix'); // any run of whitespace after the article
  assert.equal(titleKey('  The Matrix  '), 'matrix');
  assert.equal(titleKey('Amélie'), 'amelie');
  assert.equal(titleKey('Tom&Jerry'), 'tom and jerry');
  assert.equal(titleKey("Ocean's Eleven: Part-2!"), 'ocean s eleven part 2');
  assert.equal(titleKey('Ｍａｔｒｉｘ'), 'matrix');
  assert.equal(titleKey('...'), '');
});

test('quality words: every resolution, source, codec, audio format, hdr and language form', () => {
  const res = (s: string) => parseQuality(`Name ${s}`).resolution;
  for (const r of ['2160p', '1440p', '1080p', '1080i', '720p', '576p', '576i', '540p', '480p', '480i', '360p']) assert.equal(res(r), r, r);
  assert.equal(res('4K'), '2160p');
  assert.equal(res('4k'), '2160p');
  assert.equal(res('UHD'), '2160p');
  assert.equal(res('1080P'), '1080p');
  assert.equal(res('x1080p'), undefined);
  assert.equal(res('1080px'), undefined);
  assert.equal(res('1080'), undefined);
  const src = (s: string) => parseQuality(`Name ${s}`).source;
  const sources: [string, string][] = [['bluray', 'bluray'], ['blu-ray', 'bluray'], ['BluRay', 'bluray'], ['bdremux', 'bdremux'], ['remux', 'remux'], ['bdrip', 'bdrip'], ['brrip', 'brrip'], ['bd25', 'bd25'], ['bd50', 'bd50'], ['webdl', 'web-dl'], ['web-dl', 'web-dl'], ['WEB-DL', 'web-dl'], ['webrip', 'webrip'], ['web-rip', 'webrip'], ['WEBRip', 'webrip'], ['web', 'web'], ['hdtv', 'hdtv'], ['pdtv', 'pdtv'], ['dsr', 'dsr'], ['dvdrip', 'dvdrip'], ['dvdr', 'dvdr'], ['dvd-r', 'dvd-r'], ['dvdscr', 'dvdscr'], ['dvd', 'dvd'], ['hdrip', 'hdrip'], ['hdcam', 'hdcam'], ['camrip', 'camrip'], ['telesync', 'telesync'], ['hdts', 'hdts'], ['r5', 'r5'], ['vhsrip', 'vhsrip'], ['amzn', 'amzn'], ['nf', 'nf'], ['dsnp', 'dsnp'], ['atvp', 'atvp'], ['hmax', 'hmax']];
  for (const [w, c] of sources) assert.equal(src(w), c, w);
  assert.equal(src('xbluray'), undefined);
  assert.equal(src('blurayx'), undefined);
  const vc = (s: string) => parseQuality(`Name ${s}`).videoCodec;
  const codecs: [string, string][] = [['x264', 'x264'], ['x265', 'x265'], ['h264', 'h264'], ['h.264', 'h264'], ['H264', 'h264'], ['h265', 'h265'], ['h.265', 'h265'], ['H.265', 'h265'], ['hevc', 'h265'], ['HEVC', 'h265'], ['avc', 'h264'], ['xvid', 'xvid'], ['divx', 'divx'], ['av1', 'av1'], ['vp9', 'vp9'], ['mpeg2', 'mpeg2'], ['mpeg-2', 'mpeg-2']];
  for (const [w, c] of codecs) assert.equal(vc(w), c, w);
  const au = (s: string) => parseQuality(`Name ${s}`).audio;
  const audio: [string, string[]][] = [['dts-hd', ['dts-hd']], ['dtshd', ['dtshd']], ['dts-hd.ma', ['dts-hdma']], ['dts-hdma', ['dts-hdma']], ['dts-hd ma', ['dts-hd']], ['dts-x', ['dts-x']], ['dtsx', ['dtsx']], ['dts', ['dts']], ['truehd', ['truehd']], ['atmos', ['atmos']], ['eac3', ['eac3']], ['e-ac-3', ['e-ac-3']], ['ac3', ['ac3']], ['ac-3', ['ac-3']], ['dd+', ['dd+']], ['ddp5.1', ['ddp51']], ['dd5.1', ['dd51']], ['dd.5.1', ['dd51', '5.1']], ['ddp.5.1', ['ddp51', '5.1']], ['aac', ['aac']], ['aac2.0', ['aac20']], ['aac.2.0', ['aac20', '2.0']], ['flac', ['flac']], ['opus', ['opus']], ['mp3', ['mp3']], ['lpcm', ['lpcm']], ['pcm', ['pcm']], ['DTS-HD.MA.5.1', ['dts-hdma', '5.1']], ['TrueHD.7.1', ['truehd', '7.1']]];
  for (const [w, c] of audio) assert.deepEqual(au(w), c, w);
  for (const ch of ['5.1', '7.1', '2.0', '2.1', '1.0', '9.1']) assert.deepEqual(au(ch), [ch], ch);
  for (const ch of ['0.1', '5.2', 'a5.1', '5.1x']) assert.deepEqual(au(ch), [], ch);
  assert.deepEqual(parseQuality('Name DTS DTS 5.1').audio, ['dts', '5.1']); // each once
  const hdr = (s: string) => parseQuality(`Name ${s}`).hdr;
  for (const [w, c] of [['hdr10+', ['hdr10+']], ['hdr10', ['hdr10']], ['hdr', ['hdr']], ['dolby.vision', ['dv']], ['dolbyvision', ['dv']], ['DolbyVision', ['dv']], ['dovi', ['dv']], ['DoVi', ['dv']], ['dv', ['dv']], ['hlg', ['hlg']], ['sdr', ['sdr']], ['HDR10 DV', ['hdr10', 'dv']], ['dv dovi', ['dv']], ['DV Dolby.Vision HDR10', ['dv', 'hdr10']]] as [string, string[]][]) assert.deepEqual(hdr(w), c, w);
  const lang = (s: string) => parseQuality(`Name ${s}`).languages;
  for (const l of ['multi', 'dual', 'vostfr', 'truefrench', 'french', 'german', 'spanish', 'italian', 'japanese', 'korean', 'russian', 'swedish', 'dutch', 'polish', 'portuguese', 'hindi', 'subbed', 'dubbed', 'eng', 'ita', 'ger', 'fre', 'spa', 'jpn']) assert.deepEqual(lang(l), [l], l);
  assert.deepEqual(lang('ENG'), ['eng']);
  assert.deepEqual(lang('eng ENG'), ['eng']);
  const fl = (s: string) => parseQuality(`Name ${s}`).flags;
  for (const [w, c] of [['proper', 'proper'], ['repack', 'repack'], ['rerip', 'rerip'], ['internal', 'internal'], ['limited', 'limited'], ['extended', 'extended'], ['unrated', 'unrated'], ['uncut', 'uncut'], ['remastered', 'remastered'], ['imax', 'imax'], ['3d', '3d'], ['hsbs', 'hsbs'], ['hou', 'hou'], ['readnfo', 'readnfo'], ['read.nfo', 'readnfo'], ['complete', 'complete'], ['hybrid', 'hybrid'], ['sample', 'sample'], ['criterion', 'criterion'], ['PROPER', 'proper']] as [string, string][]) assert.deepEqual(fl(w), [c], w);
});

test('release group: a hyphen and two to twelve letters or digits at the end, never a bare number or "dl" or "rip"', () => {
  const g = (s: string) => parseQuality(s).group;
  assert.equal(g('Name-GRP'), 'GRP');
  assert.equal(g('Name-GR'), 'GR');
  assert.equal(g('Name-G'), undefined);
  assert.equal(g('Name-GROUPNAME12'), 'GROUPNAME12');
  assert.equal(g('Name-GROUPNAME123'), 'GROUPNAME123');
  assert.equal(g('Name-ABCDEFGHIJKLM'), undefined); // thirteen
  assert.equal(g(' Name-GRP '), 'GRP');
  assert.equal(g('Name-GRP.mkv'), undefined);
  assert.equal(g('Name-GRP rest'), undefined);
  assert.equal(g('Name-123'), undefined);
  assert.equal(g('Name-DL'), undefined);
  assert.equal(g('Name-dl'), undefined);
  assert.equal(g('Name-RIP'), undefined);
  assert.equal(g('Name-rip'), undefined);
  assert.equal(g('Name-Gr1p'), 'Gr1p');
  assert.equal(g('Name-1GRP'), '1GRP');
  assert.equal(g('Name-DLX'), 'DLX');
  assert.equal(g('Name-4K'), '4K');
  assert.equal(g('a-b-GRP'), 'GRP');
});

test('edition and flag words that are part of a title stay in the title', () => {
  const rows: [string, string, number | undefined, string | undefined][] = [
    ['The Ultimate Gift (2006).mkv', 'The Ultimate Gift', 2006, undefined],
    ['The Final Destination (2009).mkv', 'The Final Destination', 2009, undefined],
    ['The Special Relationship (2010).mkv', 'The Special Relationship', 2010, undefined],
    ['Final Destination 2 (2003).mkv', 'Final Destination 2', 2003, undefined],
    ['Ultimate.Avengers.2006.mkv', 'Ultimate Avengers', 2006, undefined],
    ['The Extended Family.mkv', 'The Extended Family', undefined, undefined],
    ['The Complete Metropolis (2010).mkv', 'The Complete Metropolis', 2010, undefined],
    ['The Limited (2014).mkv', 'The Limited', 2014, undefined],
    ['The.Internal.Affairs.2002.mkv', 'The Internal Affairs', 2002, undefined],
    ['Remastered (2018).mkv', 'Remastered', 2018, undefined],
    ['Anniversary.Party.2001.mkv', 'Anniversary Party', 2001, undefined],
    ['Movie Extended Family 1080p.mkv', 'Movie Extended Family', undefined, undefined],
    ['The.Final.Cut.2004.mkv', 'The Final Cut', 2004, undefined],
    ['The Special Edition (2000).mkv', 'The Special Edition', 2000, undefined],
    // and where a release name does put an edition, it is one
    ['M.1999.Directors.Cut.mkv', 'M', 1999, 'Directors Cut'],
    ["M.1999.Director's.Cut.mkv", 'M', 1999, "Director's Cut"],
    ['M.1999.Final.Cut.mkv', 'M', 1999, 'Final Cut'],
    ['M.1999.Extended.Edition.mkv', 'M', 1999, 'Extended Edition'],
    ['M.1999.Theatrical.Version.mkv', 'M', 1999, 'Theatrical Version'],
    ['M.1999.Unrated.mkv', 'M', 1999, 'Unrated'],
    ['M.1999.Ultimate.Edition.mkv', 'M', 1999, 'Ultimate Edition'],
    ['M.1999.Special.Edition.mkv', 'M', 1999, 'Special Edition'],
    ["M.1999.Collector's.Edition.mkv", 'M', 1999, "Collector's Edition"],
    ['M.1999.Collectors.Edition.mkv', 'M', 1999, 'Collectors Edition'],
    ['M.1999.Anniversary.Edition.mkv', 'M', 1999, 'Anniversary Edition'],
    ['M.1999.Redux.mkv', 'M', 1999, 'Redux'],
    ['M.1999.Uncut.mkv', 'M', 1999, 'Uncut'],
    ['M.1999.IMAX.mkv', 'M', 1999, 'IMAX'],
    ['M.1999.Remastered.mkv', 'M', 1999, 'Remastered'],
    ['M.1999.Restored.mkv', 'M', 1999, 'Restored'],
    ['M.1999.Extended.mkv', 'M', 1999, 'Extended'],
    ['M Final Cut 1999.mkv', 'M', 1999, 'Final Cut'],
    ['M Directors Cut 1080p.mkv', 'M', undefined, 'Directors Cut'],
    ['Movie.Extended.1080p.mkv', 'Movie', undefined, 'Extended'],
    ['Movie 2019 Extended Cut 1080p.mkv', 'Movie', 2019, 'Extended Cut'],
  ];
  for (const [p, title, year, edition] of rows) {
    const m = mov(p);
    assert.deepEqual([m.title, m.year, m.edition], [title, year, edition], p);
  }
  assert.deepEqual(mov('Movie.2019.PROPER-GRP.mkv').quality.flags, ['proper']);
  assert.equal(ep('Show.S01E02.Title.PROPER-GRP.mkv').title, 'Title');
  assert.equal(ep('Show.S01E02.The.Complete.Story.mkv').title, 'The Complete Story');
  assert.equal(ep('Show.S01E02.Title.REPACK.1080p.mkv').title, 'Title');
});

test('ids in tags: every key and bracket form, ids are not taken from other text', () => {
  const ids = (n: string) => mov(`M (2000) ${n}.mkv`).ids;
  assert.deepEqual(ids('[tmdbid-1]'), { tmdb: '1' });
  assert.deepEqual(ids('{tmdb=2}'), { tmdb: '2' });
  assert.deepEqual(ids('[tmdb 3]'), { tmdb: '3' });
  assert.deepEqual(ids('(tvdb-4)'), { tvdb: '4' });
  assert.deepEqual(ids('{tvdbid-5}'), { tvdb: '5' });
  assert.deepEqual(ids('[anidb-6]'), { anidb: '6' });
  assert.deepEqual(ids('{anidbid-7}'), { anidb: '7' });
  assert.deepEqual(ids('[mbid-abcd-ef01]'), { musicbrainz: 'abcd-ef01' });
  assert.deepEqual(ids('[musicbrainz-abc]'), { musicbrainz: 'abc' });
  assert.deepEqual(ids('[imdb-tt1234567]'), { imdb: 'tt1234567' });
  assert.deepEqual(ids('[ tmdb-8 ]'), { tmdb: '8' });
  assert.deepEqual(ids('[TMDB-9]'), { tmdb: '9' });
  assert.deepEqual(ids('tt01234567'), { imdb: 'tt01234567' });
  assert.deepEqual(ids('tt123456'), {});
  assert.deepEqual(ids('tt1234567890'), {});
  assert.deepEqual(ids('xtt1234567'), {});
  assert.deepEqual(ids('tt1234567x'), {});
  assert.deepEqual(ids('[imdbid-tt7654321] tt1234567'), { imdb: 'tt7654321' });
  assert.deepEqual(ids('[tmdb-1][tvdb-2]'), { tmdb: '1', tvdb: '2' });
  assert.deepEqual(ids('[tmdb-]'), {});
  assert.deepEqual(ids('[tmdb--]'), {});
  assert.deepEqual(ids('[mbid-0a-b]'), { musicbrainz: '0a-b' });
  assert.deepEqual(ids('[foo-1]'), {});
  assert.deepEqual(ids('tmdb-1'), {});
  assert.deepEqual(ids('[tmdb-' + '1'.repeat(41) + ']'), {});
  assert.deepEqual(ids('[tmdb-' + '1'.repeat(40) + ']'), { tmdb: '1'.repeat(40) });
  assert.equal(mov('M (2000) tt1234567 and more.mkv').title, 'M');
  assert.equal(mov('M tt1234567 (2000).mkv').title, 'M'); // the id leaves a gap, not a word
  assert.equal(mov('M {edition-Director\'s Cut} (2000).mkv').edition, "Director's Cut");
  assert.equal(mov('M {EDITION-Final} (2000).mkv').edition, 'Final');
  assert.equal(mov('M {edition-' + 'x'.repeat(60) + '} (2000).mkv').edition, 'x'.repeat(60));
  assert.equal(mov('M {edition-' + 'x'.repeat(61) + '} (2000).mkv').edition, undefined);
  assert.equal(mov('M {edition-} (2000).mkv').edition, undefined);
  assert.equal(mov('M {edition-Final Cut} Extended (2000).mkv').edition, 'Final Cut'); // the tag wins over a word
});

test('years: plausible range, brackets win, the last candidate before the quality words, and what is not a year', () => {
  const y = (name: string, o: Options = O) => { const m = mov(name, o); return [m.title, m.year, m.pattern]; };
  assert.deepEqual(y('M (2000).mkv'), ['M', 2000, 'title-(year)']);
  assert.deepEqual(y('M [2000].mkv'), ['M', 2000, 'title-year']);
  assert.deepEqual(y('M (2000.mkv'), ['M', 2000, 'title-year']);
  assert.deepEqual(y('M 2000).mkv'), ['M', 2000, 'title-year']);
  assert.deepEqual(y('M.1880.mkv'), ['M', 1880, 'title-year']);
  assert.deepEqual(y('M.1889.mkv'), ['M', 1889, 'title-year']);
  assert.deepEqual(y('M.1890.mkv'), ['M', 1890, 'title-year']);
  assert.deepEqual(y('M.1799.mkv'), ['M 1799', undefined, 'title']);
  assert.deepEqual(y('M.2028.mkv'), ['M', 2028, 'title-year']);
  assert.deepEqual(y('M.2029.mkv'), ['M 2029', undefined, 'title']);
  assert.deepEqual(y('M.2029.mkv', { now: () => Date.UTC(2027, 0, 1) }), ['M', 2029, 'title-year']);
  assert.deepEqual(y('M.2030.mkv', { now: () => Date.UTC(2027, 0, 1) }), ['M 2030', undefined, 'title']);
  assert.deepEqual(y('M 1999 2005.mkv'), ['M 1999', 2005, 'title-year']);
  assert.deepEqual(y('M (1999) 2005.mkv'), ['M', 1999, 'title-(year)']);
  assert.deepEqual(y('M 1999 (2005).mkv'), ['M 1999', 2005, 'title-(year)']);
  assert.deepEqual(y('M 2005 1999 1080p.mkv'), ['M 2005', 1999, 'title-year']);
  assert.deepEqual(y('M 1080p 1999.mkv'), ['M', 1999, 'title-year']);
  assert.deepEqual(y('M.1999.1080p.2005.mkv'), ['M', 1999, 'title-year']);
  assert.deepEqual(y('M1999.mkv'), ['M1999', undefined, 'title']);
  assert.deepEqual(y('M 1999x.mkv'), ['M 1999x', undefined, 'title']);
  assert.deepEqual(y('M.19999.mkv'), ['M 19999', undefined, 'title']);
  assert.deepEqual(y('2000.1999.mkv'), ['2000', 1999, 'title-year']);
  assert.equal(mov('1999.mkv').title, '1999');
  assert.equal(mov('1999.mkv').year, undefined); // the year is the title
  assert.equal(mov('Movie.2019.mkv', { now: () => Date.UTC(2019, 0, 1) }).year, 2019);
  assert.equal(mov('Movie.2021.mkv', { now: () => Date.UTC(2019, 0, 1) }).year, 2021);
  assert.equal(mov('Movie.2022.mkv', { now: () => Date.UTC(2019, 0, 1) }).year, undefined);
  assert.equal(mov('Movie.1879.mkv', { now: () => Date.UTC(2019, 0, 1) }).year, undefined);
});

test('parts: cd, disc, disk, part, pt with a number of one or two digits', () => {
  const part = (n: string) => { const m = mov(`M ${n}.avi`); return [m.title, m.part]; };
  assert.deepEqual(part('cd1'), ['M', 1]);
  assert.deepEqual(part('disc2'), ['M', 2]);
  assert.deepEqual(part('disk 3'), ['M', 3]);
  assert.deepEqual(part('part1'), ['M', 1]);
  assert.deepEqual(part('pt2'), ['M', 2]);
  assert.deepEqual(part('Part-3'), ['M', 3]);
  assert.deepEqual(part('cd10'), ['M', 10]);
  assert.deepEqual(part('cd100'), ['M cd100', undefined]);
  assert.deepEqual(part('cd1x'), ['M cd1x', undefined]);
  assert.deepEqual(part('xcd1'), ['M xcd1', undefined]);
  assert.deepEqual(part('CD1 CD2'), ['M CD1', 2]);
  assert.deepEqual([mov('cd1.avi').title, mov('cd1.avi').part], ['cd1', undefined]);
  assert.deepEqual([mov('Movie (2000) (Part 2).mkv').title, mov('Movie (2000) (Part 2).mkv').part], ['Movie', 2]);
});

// ------------------------------------------------------------ episodes in depth

const shape = (p: string, o: Options = O) => { const r = ep(p, o); return [r.series, r.season, r.episodes, r.pattern]; };

test('SxxEyy separators, widths, tails and ranges', () => {
  assert.deepEqual(shape('Show S1E2.mkv'), ['Show', 1, [2], 'sxxexx']);
  for (const sep of [' ', '.', '-', '_']) assert.deepEqual(shape(`Show S01${sep}E02.mkv`), ['Show', 1, [2], 'sxxexx'], JSON.stringify(sep));
  assert.equal(identify('Show S01xE02.mkv', O).kind, 'movie');
  assert.equal(identify('Show S1234E2.mkv', O).kind, 'movie');
  assert.equal(identify('Show xS01E02.mkv', O).kind, 'movie');
  assert.equal(identify('Show S01E12345.mkv', O).kind, 'movie'); // a five-digit episode is not read as 1234
  assert.deepEqual(shape('Show S123E1234.mkv'), ['Show', 123, [1234], 'sxxexx']);
  assert.deepEqual(shape('Show S01E02E03E04.mkv'), ['Show', 1, [2, 3, 4], 'sxxexx']);
  assert.deepEqual(shape('Show S01E02 E03.mkv')[2], [2, 3]);
  assert.deepEqual(shape('Show S01E02.E03.mkv')[2], [2, 3]);
  assert.deepEqual(shape('Show S01E02_E03.mkv')[2], [2, 3]);
  assert.deepEqual(shape('Show S01E02-E03-E05.mkv')[2], [2, 3, 4, 5]);
  assert.deepEqual(shape('Show S01E05-E03.mkv')[2], [5, 3]);
  assert.deepEqual(shape('Show S01E01+E02.mkv')[2], [1, 2]);
  assert.deepEqual(shape('Show S01E01+02.mkv')[2], [1, 2]);
  assert.deepEqual(shape('Show S01E01-02-03.mkv')[2], [1, 2, 3]);
  assert.deepEqual(shape('Show S01E02-E03-E04-E05-E06-E07.mkv')[2], [2, 3, 4, 5, 6, 7]);
  assert.deepEqual(shape('Show S01E01-E61.mkv')[2], Array.from({ length: 61 }, (_, i) => i + 1));
  assert.deepEqual(shape('Show S01E01-E62.mkv')[2], [1, 62]);
  assert.deepEqual(shape('Show S01E01-61.mkv')[2], Array.from({ length: 61 }, (_, i) => i + 1));
  assert.deepEqual(shape('Show S01E01-62.mkv')[2], [1, 62]);
  assert.deepEqual(shape('Show S01E10-E10.mkv')[2], [10]);
  assert.deepEqual(shape('Show S01E10-E11.mkv')[2], [10, 11]);
  assert.equal(ep('Show S01E01 - E02.mkv').title, 'E02');
  assert.deepEqual(shape('Show S01 - E02.mkv'), ['Show', 1, [2], 'sxx-exx']);
  assert.deepEqual(shape('Show S01.-.E02.mkv'), ['Show', 1, [2], 'sxx-exx']);
  assert.deepEqual(shape('Show S01_-_E02.mkv'), ['Show', 1, [2], 'sxx-exx']);
  assert.deepEqual(shape('Show S123 - E1234.mkv'), ['Show', 123, [1234], 'sxx-exx']);
  assert.equal(identify('Show S1234 - E2.mkv', O).kind, 'movie');
  assert.equal(identify('Show xS01 - E02.mkv', O).kind, 'movie');
  assert.equal(identify('Show S01 - E12345.mkv', O).kind, 'episode'); // the sxx-exx form reads what it can
  assert.deepEqual(ep('Show S01E02 (053).mkv').absolute, [53]);
  assert.deepEqual(ep('Show S01E02.(53).mkv').absolute, [53]);
  assert.deepEqual(ep('Show S01E02-(53).mkv').absolute, [53]);
  assert.deepEqual(ep('Show S01E02 (1234).mkv').absolute, [1234]);
  assert.equal(ep('Show S01E02 (12345).mkv').absolute, undefined);
  assert.equal(ep('Show S01E02 (12345).mkv').title, '(12345)');
  assert.deepEqual(ep('Show s01e02.mkv').episodes, [2]);
});

test('NxNN: widths, a range tail, and resolutions are not episodes', () => {
  assert.deepEqual(shape('Show 1x01.mkv'), ['Show', 1, [1], 'nxnn']);
  assert.deepEqual(shape('Show 12x34.mkv'), ['Show', 12, [34], 'nxnn']);
  assert.deepEqual(shape('Show 1X01.mkv'), ['Show', 1, [1], 'nxnn']);
  assert.deepEqual(shape('Show 1x001.mkv'), ['Show', 1, [1], 'nxnn']);
  assert.deepEqual(shape('Show 1x01-02-03.mkv')[2], [1, 2, 3]);
  assert.deepEqual(shape('Show 1x01-02-03-04-05-06.mkv')[2], [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(shape('Show 1x01-02-03-04-05-06-07.mkv')[2], [1, 2, 3, 4, 5, 6]);
  assert.equal(ep('Show 1x01-02x.mkv').title, '02x');
  assert.deepEqual(shape('Show 2x05 1080p.mkv'), ['Show', 2, [5], 'nxnn']);
  for (const bad of ['Show 123x45.mkv', 'Show 1x1.mkv', 'Show 1x0123.mkv', 'Show 1920x1080.mkv', 'Show a1x01.mkv', 'Show 1x01a.mkv']) assert.equal(identify(bad, O).kind, 'movie', bad);
});

test('"Season N Episode M" in words', () => {
  for (const p of ['Show Season 1 Episode 2.mkv', 'Show Season1Episode2.mkv', 'Show Season 1, Episode 2.mkv', 'Show Season 1 Ep 2.mkv', 'Show Season 1 E2.mkv', 'Show.Season.1.Episode.2.mkv', 'Show SEASON 1 EPISODE 2.mkv']) assert.deepEqual(shape(p), ['Show', 1, [2], 'season-episode-words'], p);
  assert.deepEqual(shape('Show Series 3 Episode 4.mkv'), ['Show', 3, [4], 'season-episode-words']);
  assert.deepEqual(shape('Show Staffel 2 Episode 3.mkv'), ['Show', 2, [3], 'season-episode-words']);
  assert.deepEqual(shape('Show Saison 2 Episode 3.mkv'), ['Show', 2, [3], 'season-episode-words']);
  assert.deepEqual(shape('Show Season 123 Episode 1234.mkv'), ['Show', 123, [1234], 'season-episode-words']);
  assert.equal(identify('Show Season 1 Episode 12345.mkv', O).kind, 'movie');
  assert.notEqual(ep('Show Season 1234 Episode 1.mkv').pattern, 'season-episode-words');
  assert.equal(ep('Show Season 1 Episode 5x.mkv').title, 'x');
});

test('daily shows: date forms, valid calendar days only, day-first only when unambiguous', () => {
  const date = (p: string) => ep(p).date;
  assert.equal(date('Show 2024-03-15.mkv'), '2024-03-15');
  assert.equal(date('Show 2024 03 15.mkv'), '2024-03-15');
  assert.equal(date('Show 2024_03_15.mkv'), '2024-03-15');
  assert.equal(date('Show 1999-12-31.mkv'), '1999-12-31');
  assert.equal(date('Show 1900-05-05.mkv'), '1900-05-05');
  assert.equal(date('Show 2024-02-29.mkv'), '2024-02-29');
  assert.equal(date('Show 2024-12-01.mkv'), '2024-12-01');
  assert.equal(date('Show 2024-10-10.mkv'), '2024-10-10');
  assert.equal(date('Show 2024-01-31.mkv'), '2024-01-31');
  assert.equal(date('Show 2024-01-30.mkv'), '2024-01-30');
  assert.equal(date('Show 2024-01-20.mkv'), '2024-01-20');
  assert.equal(date('Show 2024-01-10.mkv'), '2024-01-10');
  assert.equal(date('Show 2024-01-01.mkv'), '2024-01-01');
  assert.equal(date('Show 2024-01-09.mkv'), '2024-01-09');
  for (const bad of ['Show 2023-02-29.mkv', 'Show 2024-02-30.mkv', 'Show 2024-13-01.mkv', 'Show 2024-00-10.mkv', 'Show 2024-01-32.mkv', 'Show 2024-01-00.mkv', 'Show 2024-04-31.mkv', 'Show 1899-12-31.mkv', 'Show 20241.mkv', 'Show 12024-03-15.mkv', 'Show 2024-03-155.mkv']) assert.notEqual(identify(bad, O).kind, 'episode', bad);
  assert.equal(date('Show 15.03.2024.mkv'), '2024-03-15');
  assert.equal(date('Show 13-03-2024.mkv'), '2024-03-13');
  assert.equal(date('Show 31.12.2024.mkv'), '2024-12-31');
  assert.equal(date('Show 13.12.1999.mkv'), '1999-12-13');
  assert.equal(date('Show 30.01.2024.mkv'), '2024-01-30');
  assert.equal(date('Show 20.01.2024.mkv'), '2024-01-20');
  assert.equal(date('Show 13.01.2024.mkv'), '2024-01-13');
  assert.equal(date('Show 20.10.2024.mkv'), '2024-10-20');
  assert.equal(date('Show 29.02.2024.mkv'), '2024-02-29');
  for (const bad of ['Show 12-03-2024.mkv', 'Show 32.12.2024.mkv', 'Show 13.13.2024.mkv', 'Show 13.00.2024.mkv', 'Show 00.12.2024.mkv', 'Show 29.02.2023.mkv', 'Show 13.12.1899.mkv', 'Show 13.12.2124.mkv', 'Show 113.12.2024.mkv']) assert.notEqual(identify(bad, O).kind, 'episode', bad);
  assert.deepEqual([ep('Show 2024-03-15 Guest Name.mkv').episodes, ep('Show 2024-03-15 Guest Name.mkv').title], [[], 'Guest Name']);
  assert.equal(ep('Show 2024-03-15.mkv').season, undefined);
  assert.equal(ep('Show/Season 3/Show 2024-03-15.mkv').season, 3);
  assert.equal(ep('Show 2024-03-15.mkv').pattern, 'date-ymd');
  assert.equal(ep('Show 15.03.2024.mkv').pattern, 'date-dmy');
  assert.equal(episodeKey(ep('Show 2024-03-15.mkv')), 'show|2024-03-15');
});

test('"Episode 5", "Ep 5", "E5" and "#5" count in a series folder, and only the long words count outside', () => {
  const inSeason = (n: string) => shape(`Show/Season 1/${n}.mkv`);
  for (const n of ['Episode 5', 'Ep 5', 'E5', 'Ep.5', 'Ep-5', 'Ep_5', '#5', 'Ep 5v2', 'Name Ep5', 'Name E5 Title'.replace(' Title', '')]) assert.deepEqual(inSeason(n), ['Show', 1, [5], 'episode-word'], n);
  assert.deepEqual(inSeason('Ep 5-7')[2], [5, 6, 7]);
  assert.deepEqual(inSeason('Ep 7-5')[2], [7]);
  assert.deepEqual(inSeason('Ep 5-5')[2], [5]);
  assert.deepEqual(inSeason('Ep 1-61')[2], Array.from({ length: 61 }, (_, i) => i + 1));
  assert.deepEqual(inSeason('Ep 1-62')[2], [1]);
  assert.deepEqual(inSeason('Ep 5 v2')[2], [5]);
  for (const bad of ['Ep 12345', 'Ep 5x', 'Namee5', 'Name Ep']) assert.equal(identify(`Show/Season 1/${bad}.mkv`, O).kind, 'movie', bad);
  assert.equal(ep('Show Episode 5.mkv').season, 1);
  assert.deepEqual(shape('Show Ep 5.mkv'), ['Show', 1, [5], 'episode-word']);
  assert.equal(identify('Show E5.mkv', O).kind, 'movie');
  assert.equal(identify('Show #5.mkv', O).kind, 'movie');
  assert.equal(ep('Show/Season 1/Show #5 Title.mkv').title, 'Title');
  assert.deepEqual(shape('Show E5.mkv', { ...O, library: 'series' }), ['Show E5'.slice(0, 4).trim() === 'Show' ? 'Show' : '', 1, [5], 'episode-word']);
});

test('anime: " - 05" forms, ranges, versions, and what stays a title', () => {
  const ab = (p: string) => { const r = ep(p); return [r.series, r.absolute, r.episodes]; };
  assert.deepEqual(ab('[G] Show - 05.mkv'), ['Show', [5], [5]]);
  assert.deepEqual(ab('[G] Show - 5-7.mkv'), ['Show', [5, 6, 7], [5, 6, 7]]);
  assert.deepEqual(ab('[G] Show - 7-5.mkv'), ['Show', [7], [7]]);
  assert.deepEqual(ab('[G] Show - 5-5.mkv'), ['Show', [5], [5]]);
  assert.deepEqual(ab('[G] Show - 5v2-7v3.mkv'), ['Show', [5, 6, 7], [5, 6, 7]]);
  assert.deepEqual(ab('[G] Show - 1-61.mkv')[1], Array.from({ length: 61 }, (_, i) => i + 1));
  assert.deepEqual(ab('[G] Show - 1-62.mkv')[1], [1]);
  assert.deepEqual(ab('[G] Show - 05(x).mkv'), ['Show', [5], [5]]);
  assert.equal(ep('[G] Show - 05(x).mkv').title, '(x)');
  assert.equal(ep('[G] Show - 05[x].mkv').title, 'x');
  assert.deepEqual(ab('Show - 05 [ABCD1234].mkv'), ['Show', [5], [5]]); // a CRC in brackets marks anime
  assert.deepEqual(ab('Show - 05 (ABCD1234).mkv'), ['Show', [5], [5]]);
  assert.deepEqual(ab('[G]Show - 05.mkv'), ['Show', [5], [5]]);
  assert.deepEqual(ab('[G]_Show_-_05.mkv'), ['Show', [5], [5]]);
  assert.deepEqual(ab('[G] Show - 1234.mkv'), ['Show', [1234], [1234]]);
  for (const bad of ['[G] Show -05.mkv', '[G] Show - 12345.mkv', '[G] Show- 05.mkv', '[G] Show 05.mkv', '[G] 05.mkv']) assert.equal(identify(bad, O).kind, 'movie', bad);
  assert.equal(identify('Show - 05.mkv', O).kind, 'movie'); // not anime: just a title with a dash
  assert.equal(ep('[G] Show - 05.mkv').season, undefined);
  assert.equal(ep('[Group Name] Show - 05.mkv').quality.group, 'Group Name');
  assert.equal(ep('[' + 'x'.repeat(40) + '] Show - 05.mkv').quality.group, 'x'.repeat(40));
  assert.equal(identify('[' + 'x'.repeat(41) + '] Show - 05.mkv', O).kind, 'movie');
  assert.equal(episodeKey(ep('[G] Show - 05.mkv')), 'show|abs5');
  assert.equal(episodeKey(ep('Show S02E05 (053).mkv')), 'show|s2e5');
  assert.equal(episodeKey(ep('[G] Show - 05.mkv', O)).startsWith('show'), true);
});

test('concatenated numbers, leading numbers, trailing numbers and specials', () => {
  assert.deepEqual(shape('Show/Season 1/Show.102.mkv'), ['Show', 1, [2], 'concatenated']);
  assert.deepEqual(shape('Show/Season 10/Show.1005.mkv'), ['Show', 10, [5], 'concatenated']);
  assert.deepEqual(shape('Show/Season 30/Show.3001.mkv'), ['Show', 30, [1], 'concatenated']);
  assert.equal(identify('Show/Season 31/Show.3101.mkv', O).kind, 'movie'); // season 31 is out of range
  assert.deepEqual(shape('Show/Season 1/Show.100.mkv'), ['Show', 1, [100], 'trailing-number']); // season 1 episode 0 is not a thing: it is episode 100
  assert.equal(identify('Show/Season 1/Show.1900.mkv', O).kind, 'movie'); // a year
  assert.equal(identify('Show/Season 1/Show.2026.mkv', O).kind, 'movie');
  assert.equal(identify('Show/Season 1/Show.2028.mkv', O).kind, 'movie');
  assert.deepEqual(shape('Show/Season 20/Show.2029.mkv'), ['Show', 20, [29], 'concatenated']);
  assert.deepEqual(shape('Show/Season 18/Show.1899.mkv'), ['Show', 18, [99], 'concatenated']);
  for (const res of [1080, 1440, 2160]) assert.equal(identify(`Show/Season 1/Show.${res}.mkv`, O).kind, 'movie', String(res));
  for (const res of [480, 576, 720]) assert.equal(ep(`Show/Season 1/Show.${res}.mkv`).pattern, 'trailing-number', String(res)); // never read as season 4 episode 80
  assert.deepEqual(shape('Show/Season 1/Show.2160p.102.mkv'), ['Show', 1, [2], 'concatenated']);
  assert.deepEqual(shape('Show 102.mkv', { ...O, concatenated: true }), ['Show', 1, [2], 'concatenated']);
  assert.equal(identify('Show 102.mkv', O).kind, 'movie');
  assert.deepEqual(shape('Show/Season 2/05 - The Title.mkv'), ['Show', 2, [5], 'leading-number']);
  assert.deepEqual(shape('Show/Season 2/05. The Title.mkv')[2], [5]);
  assert.deepEqual(shape('Show/Season 2/05) The Title.mkv')[2], [5]);
  assert.deepEqual(shape('Show/Season 2/05 The Title.mkv')[2], [5]);
  assert.deepEqual(shape('Show/Season 2/05v2 - The Title.mkv')[2], [5]);
  assert.deepEqual(shape('Show/Season 2/005 - The Title.mkv')[2], [5]);
  assert.equal(ep('Show/Season 2/05 - The Title.mkv').title, 'The Title');
  assert.equal(ep('Show/Season 2/05-The Title.mkv').title, 'The Title');
  assert.deepEqual(shape('Show/Season 2/Show - 07.mkv'), ['Show', 2, [7], 'trailing-number']);
  assert.deepEqual(shape('Show/Season 2/Show 7.mkv'), ['Show', 2, [7], 'trailing-number']);
  assert.deepEqual(shape('Show/Season 2/Show 123.mkv'), ['Show', 2, [123], 'trailing-number']); // the folder's season wins over the digits
  assert.deepEqual(shape('Show/Season 2/Show 205.mkv'), ['Show', 2, [5], 'concatenated']);
  assert.deepEqual(shape('Show/Season 2/205.mkv'), ['Show', 2, [5], 'concatenated']);
  assert.deepEqual(shape('Show/Season 0/Show.105.mkv'), ['Show', 0, [105], 'trailing-number']);
  assert.equal(identify('Show/Season 2/Show 1999.mkv', O).kind, 'movie');
  assert.equal(identify('Show/Season 2/Show7.mkv', O).kind, 'movie');
  for (const w of ['Special', 'SP', 'OVA', 'OAD', 'ONA']) assert.deepEqual(shape(`Show ${w}1.mkv`), ['Show', 0, [1], 'special-word'], w);
  assert.deepEqual(shape('Show Special-12.mkv'), ['Show', 0, [12], 'special-word']);
  assert.deepEqual(shape('Show OVA_3.mkv'), ['Show', 0, [3], 'special-word']);
  assert.deepEqual(shape('Show ova.4.mkv'), ['Show', 0, [4], 'special-word']);
  assert.equal(ep('Show OVA 2.mkv').special, true);
  assert.equal(identify('Show OVA 1234.mkv', O).kind, 'movie');
  assert.equal(identify('Show xOVA 1.mkv', O).kind, 'movie');
  assert.equal(identify('Show Specials.mkv', O).kind, 'movie');
  const conflict = ep('Show/Season 0/Show S01E05.mkv'); // the file names its own season: it is not a special
  assert.deepEqual([conflict.season, conflict.special], [1, false]);
  assert.deepEqual([ep('Show/Season 1/Show S00E05.mkv').season, ep('Show/Season 1/Show S00E05.mkv').special], [0, true]);
  assert.equal(ep('Show/Specials/Show - 05.mkv').special, true);
  assert.equal(ep('Show/Specials/Anything 3.mkv').season, 0);
});

test('season folders: every language word, separators, widths, trailing text', () => {
  for (const w of ['Season', 'Series', 'Staffel', 'Saison', 'Temporada', 'Stagione', 'Seizoen']) assert.equal(parseSeasonDir(`${w} 4`), 4, w);
  assert.equal(parseSeasonDir('SEASON 12'), 12);
  assert.equal(parseSeasonDir('season 01'), 1);
  for (const [n, v] of [['S9', 9], ['s10', 10], ['S 11', 11], ['S.12', 12], ['S-13', 13], ['Season_14', 14], ['Season.15', 15], ['Season-16', 16], ['Season1', 1], ['Season 123', 123]] as [string, number][]) assert.equal(parseSeasonDir(n), v, n);
  for (const n of ['Season 1234', 'Season 1 Extras', 'Season 1 (2008) x', 'Seasons 1', 'xSeason 1', 'Season', 'Season x', 'S01E01', 'Sample', 'Extrasseason', 'Specialty', 'Season 1 -']) assert.equal(parseSeasonDir(n), n === 'Season 1 -' ? 1 : undefined, n);
  assert.equal(parseSeasonDir('Season 1 – Extras'), 1);
  assert.equal(parseSeasonDir('Season 1 - Extras'), 1);
  assert.equal(parseSeasonDir('Season 1 (2008)'), 1);
  for (const n of ['special', 'SPECIALS', 'Specials', 'Extras Season', 'Extra Season', 'extras  season', 'Season 0', 'Season00', 'Season 000', 'season0']) assert.equal(parseSeasonDir(n), 0, n);
  assert.equal(parseSeasonDir('  Season 2  '), 2);
  assert.equal(parseSeasonDir('Season  2'), 2);
  assert.equal(parseDiscDir('CD 07'), 7);
  assert.equal(parseDiscDir('cd 2'), 2);
  assert.equal(parseDiscDir('disc-4'), 4);
  assert.equal(parseDiscDir('Disk5'), 5);
  assert.equal(parseDiscDir('DVD6'), 6);
  assert.equal(parseDiscDir('CD1: Foo'), 1);
  assert.equal(parseDiscDir('CD1 – Bar'), 1);
  for (const n of ['CD100', 'CD1 Foo', 'xCD1', 'CD', 'Disc 1 (Live)']) assert.equal(parseDiscDir(n), undefined, n);
});

// ------------------------------------------------------------ extras, music, sidecars in depth

test('extras: every folder name and suffix, what they belong to, and what is not an extra', () => {
  const x = (p: string, o: Options = O) => { const r = identify(p, o) as Extra; assert.equal(r.kind, 'extra', p); return [r.category, r.title, r.of, r.pattern]; };
  for (const [dir, cat] of [['Extras', 'extra'], ['extras', 'extra'], ['Featurettes', 'featurette'], ['Behind The Scenes', 'behindthescenes'], ['Deleted Scenes', 'deletedscene'], ['Interviews', 'interview'], ['Trailers', 'trailer'], ['Samples', 'sample'], ['Shorts', 'short'], ['Scenes', 'scene'], ['Other', 'other']]) assert.deepEqual(x(`Movie (2000)/${dir}/Clip.mkv`), [cat, 'Clip', 'Movie', 'extras-folder'], dir);
  for (const [sfx, cat] of [['trailer', 'trailer'], ['sample', 'sample'], ['featurette', 'featurette'], ['behindthescenes', 'behindthescenes'], ['deleted', 'deletedscene'], ['interview', 'interview'], ['scene', 'scene'], ['short', 'short'], ['other', 'other'], ['TRAILER', 'trailer']]) {
    for (const sep of ['-', '.', ' ', '_']) assert.deepEqual(x(`Movie (2000)/Movie (2000)${sep}${sfx}.mkv`), [cat, cat === 'deletedscene' ? 'deletedscene' : cat, 'Movie', 'extra-suffix'], `${sep}${sfx}`);
  }
  assert.equal(identify('Movie (2000)/Movie (2000)-trailers.mkv', O).kind, 'movie');
  assert.equal(identify('Movie (2000)/Movie (2000)xtrailer.mkv', O).kind, 'movie');
  assert.equal(identify('Movie (2000)/Movie (2000)-trailerx.mkv', O).kind, 'movie');
  assert.deepEqual(x('Movie (2000)/Extras/Making Of 1080p.mkv'), ['extra', 'Making Of', 'Movie', 'extras-folder']);
  assert.deepEqual(x('Movie (2000)/Trailers/Official-trailer.mkv'), ['trailer', 'Official', 'Movie', 'extras-folder']);
  assert.deepEqual(x('Movie (2000)/Extras/Sub/Clip.mkv'), ['extra', 'Clip', 'Movie', 'extras-folder']);
  assert.deepEqual(x('a/b/Extras/c/Trailers/Clip.mkv'), ['trailer', 'Clip', 'c', 'extras-folder']);
  assert.deepEqual(x('Extras/Clip.mkv'), ['extra', 'Clip', undefined, 'extras-folder']);
  assert.deepEqual(x('Show (2010)/Extras/Clip.mkv', { ...O, library: 'series' }), ['extra', 'Clip', 'Show', 'extras-folder']);
  assert.deepEqual(x('Show 2010/Extras/Clip.mkv', { ...O, library: 'series' }), ['extra', 'Clip', 'Show', 'extras-folder']);
  assert.deepEqual(x('Show (2010)/Season 1/Extras/Clip.mkv'), ['extra', 'Clip', 'Show', 'extras-folder']);
  assert.deepEqual(x('Show (2010)/Extras/Season 1/Clip.mkv'), ['extra', 'Clip', 'Show', 'extras-folder']);
  assert.deepEqual(x('Show-trailer.mkv'), ['trailer', 'trailer', 'Show', 'extra-suffix']);
  assert.equal((identify('Movie (2000)/Extras/Making Of [tmdb-5].mkv', O) as Extra).ids.tmdb, '5');
  assert.equal((identify('Movie (2000)/Extras/Making Of-GRP.mkv', O) as Extra).quality.group, 'GRP');
  assert.equal(identify('Artist/Album/Extras/01 - Song.flac', O).kind, 'track'); // music has no extras folders
  assert.equal(identify('Artist/Album/01 - Song-trailer.flac', O).kind, 'track');
});

test('music: track names, hints for artists, widths and separators', () => {
  const t = (n: string, artists?: string[]) => parseTrackName(n, artists ? { artists } : {});
  assert.deepEqual(t('001 - T'), { title: 'T', track: 1, pattern: 'track-title' });
  assert.deepEqual(t('0001 - T'), { title: 'T', artist: '0001', pattern: 'artist-title' });
  assert.deepEqual(t('1 - T'), { title: 'T', track: 1, pattern: 'track-title' });
  for (const sep of ['.', ')', '_', '-']) assert.deepEqual(t(`01${sep}Title`), { title: 'Title', track: 1, pattern: 'track-title' }, sep);
  assert.deepEqual(t('01 Title'), { title: 'Title', track: 1, pattern: 'track-title' });
  assert.deepEqual(t('1 Title'), { title: '1 Title', pattern: 'title' });
  assert.deepEqual(t('12 Title'), { title: '12 Title', pattern: 'title' });
  assert.deepEqual(t('123 Title'), { title: '123 Title', pattern: 'title' });
  assert.deepEqual(t('99 Luftballons'), { title: '99 Luftballons', pattern: 'title' });
  for (const n of ['1-02 Title', '1-02 - Title', '1.02 Title', '1.02.Title', '1-02_Title', '1-02) Title', '1-002 Title']) assert.deepEqual(t(n), { title: 'Title', track: 2, disc: 1, pattern: 'disc-track' }, n);
  assert.deepEqual(t('30-02 Title'), { title: 'Title', track: 2, disc: 30, pattern: 'disc-track' });
  assert.deepEqual(t('31-02 Title'), { title: '02 Title', track: 31, pattern: 'track-title' });
  assert.deepEqual(t('1-0002 Title'), { title: '0002 Title', track: 1, pattern: 'track-title' });
  assert.deepEqual(t('1-2 Title'), { title: '2 Title', track: 1, pattern: 'track-title' });
  assert.deepEqual(t('10-11-12 Title'), { title: '12 Title', track: 11, disc: 10, pattern: 'disc-track' });
  assert.deepEqual(t('A - B - C'), { title: 'B - C', artist: 'A', pattern: 'artist-title' });
  assert.deepEqual(t('Artist  -  Title'), { title: 'Title', artist: 'Artist', pattern: 'artist-title' });
  assert.deepEqual(t('Artist-Title'), { title: 'Artist-Title', pattern: 'title' });
  assert.deepEqual(t('01 Artist - Title'), { title: 'Title', track: 1, artist: 'Artist', pattern: 'track-artist-title' });
  assert.deepEqual(t('01 - Artist - Title', ['Artist']), { title: 'Title', track: 1, artist: 'Artist', pattern: 'track-artist-title' });
  assert.deepEqual(t('01 - Artist - Title', ['ARTIST']), { title: 'Title', track: 1, artist: 'Artist', pattern: 'track-artist-title' }); // hints compare as keys
  assert.deepEqual(t('01 - Artist - Title', ['The Artist']), { title: 'Title', track: 1, artist: 'Artist', pattern: 'track-artist-title' });
  assert.deepEqual(t('01 - Artist - Title', ['Other', 'Artist']), { title: 'Title', track: 1, artist: 'Artist', pattern: 'track-artist-title' });
  assert.deepEqual(t('01 - Artist - Title', ['Other']), { title: 'Artist - Title', track: 1, pattern: 'track-title' });
  assert.deepEqual(t('01 - Artist - Title', []), { title: 'Title', track: 1, artist: 'Artist', pattern: 'track-artist-title' });
  assert.deepEqual(t('02 - ' + 'x'.repeat(100) + ' - T'), { title: 'x'.repeat(100) + ' - T', track: 2, pattern: 'track-title' });
  assert.deepEqual(t('a'.repeat(81) + ' - T'), { title: 'a'.repeat(81) + ' - T', pattern: 'title' });
  assert.deepEqual(t('a'.repeat(80) + ' - T'), { title: 'T', artist: 'a'.repeat(80), pattern: 'artist-title' });
  assert.deepEqual(t(' 01 - T '), { title: 'T', track: 1, pattern: 'track-title' });
  assert.deepEqual(t('Title - '), { title: 'Title -', pattern: 'title' });
  assert.deepEqual(t('Some_Name_-_Other_Name'), { title: 'Other Name', artist: 'Some Name', pattern: 'artist-title' });
  assert.equal(t('01 - ' + 'x'.repeat(2000)).title.length, 995); // cut at a thousand characters
});

test('album folders: tags only where a folder puts them, years, empty brackets', () => {
  const a = (n: string) => parseAlbumDir(n, O);
  assert.deepEqual(a('Artist - Album (2010) [FLAC]'), { artist: 'Artist', album: 'Album', year: 2010, tags: ['flac'] });
  assert.deepEqual(a('Album (2010)'), { album: 'Album', year: 2010, tags: [] });
  assert.deepEqual(a('Artist - Album [MP3 320]'), { artist: 'Artist', album: 'Album', tags: ['mp3', '320'] });
  assert.deepEqual(a('Artist - Album (1999) [24-bit FLAC]'), { artist: 'Artist', album: 'Album', year: 1999, tags: ['24-bit', 'flac'] });
  assert.deepEqual(a('Artist - Album [16 bit]').tags, ['16 bit']);
  assert.deepEqual(a('Artist - Album [V0]').tags, ['v0']);
  assert.deepEqual(a('Artist - Album [V2] [WEB]').tags, ['v2', 'web']);
  assert.deepEqual(a('Artist - Album (vinyl) [lossless]'), { artist: 'Artist', album: 'Album', tags: ['vinyl', 'lossless'] });
  assert.deepEqual(a('Artist - Album (CD, FLAC)').tags, ['cd', 'flac']);
  assert.deepEqual(a('Album [CBR]'), { album: 'Album', tags: ['cbr'] });
  assert.deepEqual(a('Album VBR'), { album: 'Album', tags: ['vbr'] });
  assert.deepEqual(a('AAC Test aac'), { album: 'AAC Test', tags: ['aac'] });
  assert.deepEqual(a('Album FLAC 24-bit'), { album: 'Album', tags: ['flac', '24-bit'] });
  // words that happen to be format names stay in the title
  for (const n of ['Wav Collection', 'Ape Escape', 'Web of Lies', 'The CD Collection', 'Album 320kbps']) assert.deepEqual(a(n), { album: n, tags: [] }, n);
  assert.deepEqual(a('Artist - Album CD'), { artist: 'Artist', album: 'Album CD', tags: [] });
  assert.deepEqual(a('Album 1985'), { album: 'Album', year: 1985, tags: [] });
  assert.deepEqual(a('Album [2010] x'), { album: 'Album x', year: 2010, tags: [] });
  assert.deepEqual(a('Artist - Album (1985) (1999)'), { artist: 'Artist', album: 'Album (1985)', year: 1999, tags: [] });
  assert.deepEqual(a('A - B - C (2001)'), { artist: 'A', album: 'B - C', year: 2001, tags: [] });
  assert.deepEqual(a('Artist_-_Album_(2001)_[FLAC]'), { artist: 'Artist', album: 'Album', year: 2001, tags: ['flac'] });
  assert.deepEqual(a('Artist.-.Album.2001'), { artist: 'Artist', album: 'Album', year: 2001, tags: [] });
  assert.deepEqual(a('Just'), { album: 'Just', tags: [] });
  assert.deepEqual(a('Live at (Foo)'), { album: 'Live at (Foo)', tags: [] });
  assert.deepEqual(a('Album {tmdb-1}'), { album: 'Album', tags: [] });
  assert.deepEqual(a('x'.repeat(101) + ' - Album'), { album: 'x'.repeat(101) + ' - Album', tags: [] });
  assert.deepEqual(a('x'.repeat(100) + ' - Album'), { artist: 'x'.repeat(100), album: 'Album', tags: [] });
  assert.equal(parseAlbumDir('Album (2040)').year, undefined);
  assert.equal(parseAlbumDir('Album (2040)', { now: () => Date.UTC(2040, 0, 1) }).year, 2040);
});

test('music from paths: disc folders, artist folders, compilations, hints', () => {
  const tr = (p: string, o: Options = O) => identify(p, o) as Track;
  const a = tr('Artist/Album (2001)/01 - Song.flac');
  assert.deepEqual([a.artist, a.albumArtist, a.album, a.year, a.disc, a.track, a.title, a.compilation, a.pattern], ['Artist', 'Artist', 'Album', 2001, undefined, 1, 'Song', false, 'track-title']);
  const b = tr('Album/Song.flac');
  assert.deepEqual([b.artist, b.albumArtist, b.album, b.title], [undefined, undefined, 'Album', 'Song']);
  const c = tr('Artist - Album/01 - Song.flac');
  assert.deepEqual([c.artist, c.albumArtist, c.album], ['Artist', 'Artist', 'Album']);
  const d = tr('Artist/Album/CD2/05 - Song.flac');
  assert.deepEqual([d.disc, d.album, d.artist, d.track], [2, 'Album', 'Artist', 5]);
  const e = tr('Artist/Album/CD2/1-05 - Song.flac');
  assert.deepEqual([e.disc, e.track], [1, 5]); // the file's own disc wins
  const f = tr('Music/Artist/Album/05 - Other - Song.flac');
  assert.deepEqual([f.artist, f.albumArtist, f.title], ['Artist', 'Artist', 'Other - Song']);
  const g = tr('Various Artists/Hits/03 - Some Band - Some Song.mp3');
  assert.deepEqual([g.compilation, g.artist, g.albumArtist, g.title], [true, 'Some Band', 'Various Artists', 'Some Song']);
  for (const va of ['Various', 'various artists', 'VA', 'V.A.', 'Compilation', 'Various Artist']) assert.equal(tr(`${va}/Hits/03 - Song.mp3`).compilation, true, va);
  const h = tr('Various Artists/Hits/03 - Song.mp3');
  assert.deepEqual([h.compilation, h.artist, h.albumArtist], [true, undefined, 'Various Artists']);
  assert.equal(tr('Various Artist Names/Hits/03 - Song.mp3').compilation, false);
  const i = tr('Artist/Album/Disc 3/Song.flac');
  assert.deepEqual([i.disc, i.album], [3, 'Album']);
  const j = tr('Disc 1/Song.flac');
  assert.deepEqual([j.disc, j.album, j.albumArtist], [1, undefined, undefined]);
  assert.equal(tr('song.flac').album, undefined);
  assert.equal(tr('song.flac').albumArtist, undefined);
  assert.equal(tr('song.flac').disc, undefined);
  assert.equal(tr('A/B/Song.mkv', { ...O, library: 'music' }).kind, 'track');
  assert.deepEqual(tr('Artist/Album/Song [tmdb-1].flac').ids, {});
  assert.equal(tr('Artist/Album/01 - Song-GRP.flac').quality.group, 'GRP');
  assert.equal(tr('Artist/Album/01 - Song.flac').quality.group, undefined);
});

test('sidecars: language codes, flags, case, and what is not a sidecar', () => {
  const s = (n: string) => parseSidecar(n);
  assert.deepEqual(s('Movie.en.srt'), { stem: 'Movie', ext: 'srt', language: 'en', flags: [] });
  assert.deepEqual(s('Movie.EN.srt'), { stem: 'Movie', ext: 'srt', language: 'en', flags: [] });
  assert.deepEqual(s('Movie.eng.srt'), { stem: 'Movie', ext: 'srt', language: 'eng', flags: [] });
  assert.deepEqual(s('Movie.en-US.srt'), { stem: 'Movie', ext: 'srt', language: 'en-us', flags: [] });
  assert.deepEqual(s('Movie.EN-us.srt'), { stem: 'Movie', ext: 'srt', language: 'en-us', flags: [] });
  assert.deepEqual(s('Movie.en-USA.srt')?.language, 'en-usa');
  for (const f of ['forced', 'sdh', 'cc', 'hi', 'default', 'commentary', 'Forced']) assert.deepEqual(s(`Movie.${f}.srt`), { stem: 'Movie', ext: 'srt', flags: [f.toLowerCase()] }, f);
  assert.deepEqual(s('Movie.en.sdh.forced.srt'), { stem: 'Movie', ext: 'srt', language: 'en', flags: ['sdh', 'forced'] });
  assert.deepEqual(s('Movie.forced.en.srt'), { stem: 'Movie', ext: 'srt', language: 'en', flags: ['forced'] });
  assert.deepEqual(s('Movie.en.fr.srt'), { stem: 'Movie.en', ext: 'srt', language: 'fr', flags: [] }); // one language
  for (const n of ['Movie.1.srt', 'Movie.12.srt', 'Movie.e.srt', 'Movie.engl.srt', 'Movie.en-U.srt', 'Movie.en-USABC.srt', 'forced.srt', 'en.srt']) assert.equal(s(n)!.language, undefined, n);
  assert.equal(s('Movie.12.srt')!.stem, 'Movie.12');
  assert.equal(s('forced.srt')!.stem, 'forced');
  assert.deepEqual(s('Movie.en.mka'), { stem: 'Movie', ext: 'mka', language: 'en', flags: [] });
  assert.deepEqual(s('Movie.mp3'), { stem: 'Movie', ext: 'mp3', flags: [] });
  assert.equal(s('Movie.nfo'), undefined);
  assert.equal(s('Movie'), undefined);
  assert.equal(s('Movie.mkv'), undefined);
  assert.equal(s(('x'.repeat(2000)) + '.srt'), undefined); // cut at a thousand characters, which removes the extension
});

test('subtitle files name their media: only plausible language codes are removed from the title', () => {
  assert.equal(mov('The End.srt').title, 'The End');
  assert.equal(mov('Movie.Name.The.End.srt').title, 'Movie Name The End');
  assert.equal(mov('the.end.srt').title, 'the end');
  assert.equal(mov('Movie.Name.EN.srt').title, 'Movie Name');
  for (const code of ['en', 'pt-BR', 'eng', 'fre', 'fra', 'ger', 'deu', 'spa', 'ita', 'jpn', 'por', 'rus', 'kor', 'zho', 'chi', 'dut', 'nld', 'swe', 'pol', 'hin', 'ara', 'tur', 'und']) assert.equal(mov(`Movie Name.${code}.srt`).title, 'Movie Name', code);
  assert.equal(mov('Movie Name.xyz.srt').title, 'Movie Name.xyz');
  assert.equal(mov('Movie Name.forced.srt').title, 'Movie Name');
  assert.equal(mov('Movie Name (2019).en.forced.srt').year, 2019);
  assert.equal(ep('Show/Season 1/Show.S01E01.en.srt').episodes[0], 1);
  assert.equal(mov('Movie Name.en.mkv').title, 'Movie Name.en'); // only subtitle files are renamed
});

// ------------------------------------------------------------ text clean-up details

test('separators become spaces: runs collapse, one dot between two words is a space, acronyms and decimals survive', () => {
  assert.equal(ep('Show   Name S01E01.mkv').series, 'Show Name');
  assert.equal(mov('Two.Words.mkv').title, 'Two Words');
  assert.equal(mov('Two_Words.mkv').title, 'Two Words');
  assert.equal(mov('Two Words.Again.mkv').title, 'Two Words.Again'); // more spaces than separators: left alone
  assert.equal(mov('Movie.Name.S.W.A.T.2003.mkv').title, 'Movie Name S.W.A.T.');
  assert.equal(mov('Movie.Name.S.W.A.T.mkv').title, 'Movie Name S.W.A.T');
  assert.equal(mov('S.W.A.T. Firefight (2011).mkv').title, 'S.W.A.T. Firefight');
  assert.equal(mov('Movie.Name.5.1.Edition.mkv').title, 'Movie Name 5.1 Edition');
  assert.equal(mov('Movie Name 2.0 (2010).mkv').title, 'Movie Name 2.0');
  assert.equal(mov('Movie..Name.mkv').title, 'Movie Name');
  assert.equal(mov('Movie._Name.mkv').title, 'Movie Name');
});

test('titles lose trailing separators and empty brackets, but keep an acronym\'s last dot', () => {
  assert.equal(mov('Name - 2000.mkv').title, 'Name');
  assert.equal(mov('Name -(2000).mkv').title, 'Name');
  assert.equal(mov('Name - : 2000.mkv').title, 'Name');
  assert.equal(mov('Name ( ) 2000.mkv').title, 'Name');
  assert.equal(mov('Citizen Kane J. (1999).mkv').title, 'Citizen Kane J');
  assert.equal(mov('Name... (1999).mkv').title, 'Name');
  assert.equal(mov('Name (  ) [tmdb-1] (1999).mkv').title, 'Name');
  assert.equal(mov('Name - (1999).mkv').title, 'Name');
  assert.equal(mov('- Name (1999).mkv').title, 'Name');
  assert.equal(mov('.Name (1999).mkv').title, 'Name');
  assert.equal(mov('Name : Sub (1999).mkv').title, 'Name : Sub');
});

test('a folder that is not a season or a special is not one', () => {
  for (const n of ['My Specials', 'Specials Collection', 'xSeason 1', 'Season 1 x', 'Season 1\nSeason 2', 'Season 1\nx']) assert.equal(parseSeasonDir(n), undefined, JSON.stringify(n));
  assert.equal(identify('My Specials/Show S01E01.mkv', O).kind, 'episode');
  assert.equal((identify('My Specials/Show S01E01.mkv', O) as Episode).special, false);
  assert.equal((identify('Show/Specials/Show - 05.mkv', O) as Episode).special, true);
});

test('Dolby Digital forms with and without a plus, a dot and a channel layout', () => {
  const a = (s: string) => parseQuality(`Name ${s}`).audio;
  assert.deepEqual(a('DDP5'), ['ddp5']);
  assert.deepEqual(a('dd5'), ['dd5']);
  assert.deepEqual(a('ddp.5'), ['ddp5']);
  assert.deepEqual(a('DDP5.1'), ['ddp51']);
  assert.deepEqual(a('dd5.1x'), ['dd5']);
  assert.deepEqual(a('dd.5.1'), ['dd51', '5.1']);
});

// ------------------------------------------------------------ identify: folders, fall-backs, reasons, keys

test('a movie file with a placeholder name takes its title and year from the folder, and a different title does not', () => {
  for (const f of ['film', 'video', 'main', 'title', 'movie', 'MOVIE']) {
    const m = mov(`Movie (2000)/${f}.mkv`);
    assert.deepEqual([m.title, m.year, m.pattern], ['Movie', 2000, 'folder+file'], f);
  }
  for (const f of ['Movies', 'xmovie', 'movie x']) assert.equal(mov(`Movie (2000)/${f}.mkv`).title, f, f);
  assert.deepEqual([mov('Movie (2000)/movie cd2.avi').part, mov('Movie (2000)/movie cd2.avi').title], [2, 'Movie']);
  assert.deepEqual([mov('Alien (1979)/Alien.mkv').year, mov('Alien (1979)/ALIEN.mkv').year, mov('Alien (1979)/The Alien.mkv').year], [1979, 1979, 1979]);
  const other = mov('Alien (1979)/Aliens.mkv');
  assert.deepEqual([other.title, other.year, other.pattern], ['Aliens', undefined, 'title']);
  const own = mov('Alien (1979)/Alien (1980).mkv');
  assert.deepEqual([own.title, own.year, own.pattern], ['Alien', 1980, 'title-(year)']);
  const ids = mov('Movie {tmdb-1} (2000)/Movie [imdb-tt1234567].mkv');
  assert.deepEqual(ids.ids, { tmdb: '1', imdb: 'tt1234567' });
  assert.deepEqual(mov('Movie {tmdb-1} (2000)/Movie (2001) {tmdb-2}.mkv').ids, { tmdb: '2' }); // the file wins
  assert.deepEqual(mov('Movie {tmdb-1} (2000)/Other (2001).mkv').ids, { tmdb: '1' });
  assert.equal(mov('Movie {tmdb-1} (2000)/Movie (2001) {tmdb-2}.mkv').year, 2000);
  assert.equal(mov('Show/[tmdb-1].mkv').title, 'Show');
});

test('unknown results say why', () => {
  assert.deepEqual(identify('[tmdb-1].mkv', O), { kind: 'unknown', source: '[tmdb-1].mkv', reason: 'no title in the name' });
  assert.deepEqual(identify('Random Movie (2000).mkv', { ...O, library: 'series' }), { kind: 'unknown', source: 'Random Movie (2000).mkv', reason: 'no episode number found' });
  assert.deepEqual(identify('', O), { kind: 'unknown', source: '', reason: 'empty path' });
  assert.deepEqual(identify('///', O), { kind: 'unknown', source: '///', reason: 'empty path' });
  assert.deepEqual(identify('./././', O), { kind: 'unknown', source: './././', reason: 'empty path' });
  assert.deepEqual(identify('a/../b.mkv', O), { kind: 'unknown', source: 'a/../b.mkv', reason: 'path climbs out of the library' });
  assert.deepEqual(identify('a\\..\\b.mkv', O), { kind: 'unknown', source: 'a\\..\\b.mkv', reason: 'path climbs out of the library' });
  assert.equal(identify('a/./b.mkv', O).kind, 'movie');
  assert.equal(identify('./a.mkv', O).kind, 'movie');
  assert.equal(mov('a\\b\\Film Name (2000).mkv').title, 'Film Name');
  assert.equal(mov('a//b///Film Name (2000).mkv').title, 'Film Name');
  assert.equal(identify('a/' + 'x'.repeat(251) + '.mkv', O).kind, 'movie'); // a name of exactly 255 characters is fine
  assert.equal(identify('a/' + 'x'.repeat(252) + '.mkv', O).kind, 'unknown'); // 256 is not
  assert.equal(identify('x'.repeat(256) + '/a.mkv', O).kind, 'unknown');
});

test('series without season folders: the last folder names the series only when the library says series', () => {
  const lib = { ...O, library: 'series' as const };
  const a = ep('Show (2010)/Show S01E01.mkv', lib);
  assert.deepEqual([a.series, a.seriesYear], ['Show', 2010]);
  const b = ep('Show (2010)/Show S01E01.mkv');
  assert.deepEqual([b.series, b.seriesYear], ['Show', undefined]);
  assert.equal(ep('Folder Name/S01E01.mkv', lib).series, 'Folder Name');
  assert.equal(ep('Folder Name/S01E01.mkv').series, '');
  assert.equal(ep('Folder Name/Season 1/S01E01.mkv').series, 'Folder Name');
  assert.equal(ep('Season 3/Show.S03E01.mkv').series, 'Show'); // a season folder at the top has no series above it
  assert.equal(ep('Season 3/05 - Title.mkv').season, 3);
  assert.equal(ep('Season 3/05 - Title.mkv').series, '');
  assert.equal(ep('Season 3/05 - Title.mkv', lib).series, '');
  assert.equal(ep('A/B/Season 3/05 - Title.mkv').series, 'B');
  assert.equal(ep('A/Season 2/Season 3/05 - Title.mkv').season, 3); // the nearest season folder wins
});

test('music: folder rules for artist, trim, track number', () => {
  const t = identify(' VA /Hits/03 - Song.mp3', O) as Track;
  assert.equal(t.compilation, true);
  assert.equal(t.artist, undefined);
  const solo = identify('song.flac', O) as Track;
  assert.equal('track' in solo, false);
  assert.equal('artist' in solo, false);
  assert.equal(solo.compilation, false);
  assert.equal((identify('Hits/Artist/03 - Song.flac', O) as Track).albumArtist, 'Hits');
  assert.equal((identify('Artist - Album/Song.flac', O) as Track).albumArtist, 'Artist');
  assert.equal((identify('Artist/Album/Song.flac', O) as Track).albumArtist, 'Artist');
  assert.equal((identify('X/Artist/Album/Song.flac', O) as Track).albumArtist, 'Artist');
  assert.equal((identify('Album/Song.flac', O) as Track).albumArtist, undefined);
});

test('movie and episode keys', () => {
  assert.equal(movieKey(mov('Matrix.mkv')), 'matrix|');
  assert.equal(movieKey(mov('The Matrix 1999.mkv')), 'matrix|1999');
  assert.equal(episodeKey(ep('Show.S02E05.mkv')), 'show|s2e5');
  assert.equal(episodeKey(ep('The Show 2024-03-15.mkv')), 'show|2024-03-15');
  assert.equal(episodeKey(ep('[G] Show - 05.mkv')), 'show|abs5');
  assert.equal(episodeKey({ ...ep('Show.S02E05.mkv'), episodes: [] }), 'show|s2e0');
});
