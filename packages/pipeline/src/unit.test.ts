import { describe, expect, it } from 'vitest';
import { UNDATED } from '@replay/shared';
import { chooseDate, dateFromText, eventFromFolderName, hintsFromPath } from './folders.ts';
import { parseExifDate } from './photo.ts';
import { buildEncodeArgs, buildLiveArgs, buildPosterArgs } from './encode.ts';
import { avcCodecString, buildMasterPlaylist, parseMediaPlaylist } from './hls.ts';
import { buildLadder } from './ladder.ts';
import { metadataDate, parseIdet, parseProbe, type ProbeOutput } from './probe.ts';

const now = new Date('2026-12-03T12:00:00');

describe('dates and events from folders', () => {
  it.each([
    ['1994-12-25 Christmas', '1994-12-25T00:00:00', 'day'],
    ['VID_20120704_193000', '2012-07-04T00:00:00', 'day'],
    ['Beach trip 1996-07', '1996-07-01T00:00:00', 'month'],
    ['June 1994 recital', '1994-06-01T00:00:00', 'month'],
    ['Apr 19, 2010_2', '2010-04-19T00:00:00', 'day'],
    ['Christmas 1994', '1994-01-01T00:00:00', 'year'],
    ['1997_First Vegas Trip', '1997-01-01T00:00:00', 'year'],
    ['1990s_Erin College', '1990-01-01T00:00:00', 'decade'],
    ["Mom's pics '10", null, null],
  ])('reads the date in "%s"', (text, takenAt, datePrecision) => {
    expect(dateFromText(text, 2026)).toEqual(takenAt === null ? null : { takenAt, datePrecision });
  });

  it('does not mistake camera counters or future years for dates', () => {
    expect(dateFromText('IMG_1994', 2026)).toBeNull();
    expect(dateFromText('MVI_2003', 2026)).toBeNull();
    expect(dateFromText('Party 2099', 2026)).toBeNull();
    expect(dateFromText('Tape 12345', 2026)).toBeNull();
    // "That year onwards" is no year in particular.
    expect(dateFromText('2021+', 2026)).toBeNull();
    expect(hintsFromPath(['2021+'], 'AJTI2788.JPG', now)).toEqual({ event: null, date: null });
    // Copies of camera files, as a computer names them.
    for (const name of ['IMG_1900 1', 'DMRF1942 1', 'IMG_2012_2', 'IMG_1994 (3)', 'IMG_1988 copy', 'IMG_1988 copy 2']) {
      expect(dateFromText(name, 2026)).toBeNull();
    }
    // A name written by hand still counts.
    expect(dateFromText('Europe 2004 1 of 3', 2026)).toEqual({ takenAt: '2004-01-01T00:00:00', datePrecision: 'year' });
  });

  it('ignores the date a camera with no clock stamps on everything', () => {
    expect(dateFromText('Dec 31, 1969_2', 2026)).toBeNull();
    expect(dateFromText('1970-01-01', 2026)).toBeNull();
    expect(hintsFromPath(['media', '2008', "Aiden's camera pics", 'Dec 31, 1969_2'], 'DC00156.jpg', now).date).toEqual({
      takenAt: '2008-01-01T00:00:00',
      datePrecision: 'year',
    });
    // The year by itself is a year like any other.
    expect(dateFromText('Summer 1969', 2026)).toEqual({ takenAt: '1969-01-01T00:00:00', datePrecision: 'year' });
  });

  it.each([
    ['Addie school picnic', 'Addie school picnic'],
    ['1997_First Vegas Trip', 'First Vegas Trip'],
    ['1990s_Erin College', 'Erin College'],
    ['2009-07-04 Fireworks', 'Fireworks'],
    ['Paris Venice 2010', 'Paris Venice 2010'],
    ['Christmas:New Years 08', 'Christmas:New Years 08'],
    ['Uncategorized', null],
    ["Steve's Phone", null],
    ["Erin's iPhone 6", null],
    ['Mom phone', null],
    ['Scanned Photos', null],
    ['LegacyBox', null],
    ['100APPLE', null],
    ['MOML0001', null],
    ['Apr 19, 2010_2', null],
    ['2009', null],
    ['2009-07', null],
  ])('reads the event in "%s"', (name, event) => {
    expect(eventFromFolderName(name)).toBe(event);
  });

  it('takes the event from the nearest folder that names one, and the date from the file name first', () => {
    expect(hintsFromPath(['media', '2009', 'Addie school picnic'], 'IMG_0412.JPG', now)).toEqual({
      event: 'Addie school picnic',
      date: { takenAt: '2009-01-01T00:00:00', datePrecision: 'year' },
    });
    expect(hintsFromPath(['media', '2014', "Steve's Phone"], '20140315_101500.jpg', now)).toEqual({
      event: null,
      date: { takenAt: '2014-03-15T00:00:00', datePrecision: 'day' },
    });
    expect(hintsFromPath(['media', 'Scanned Photos', '1990s_Erin College'], 'scan0001.jpg', now)).toEqual({
      event: 'Erin College',
      date: { takenAt: '1990-01-01T00:00:00', datePrecision: 'decade' },
    });
    expect(hintsFromPath(['media', 'LegacyBox'], 'Tape 3.mp4', now)).toEqual({ event: null, date: null });
  });

  it('trusts the file when it fits the folder, and the folder when it does not', () => {
    const fromFile = { takenAt: '2009-06-12T15:04:05', datePrecision: 'day' } as const;
    const year = (y: number) => ({ takenAt: `${y}-01-01T00:00:00`, datePrecision: 'year' }) as const;
    const explicit = year(1990);

    expect(chooseDate({ explicit, fromFile, hint: year(2009) })).toEqual({ date: explicit, source: 'explicit', overruled: false });
    expect(chooseDate({ fromFile, hint: year(2009) })).toEqual({ date: fromFile, source: 'file', overruled: false });
    // New Year's Eve filed under the year before, and the like.
    expect(chooseDate({ fromFile, hint: year(2008) }).source).toBe('file');
    // A scan or a tape transfer: the file says when it was made, the folder says when it happened.
    expect(chooseDate({ fromFile, hint: year(1997) })).toEqual({ date: year(1997), source: 'hint', overruled: true });
    // A date a camera wrote stands, whatever folder the photo was filed in.
    expect(chooseDate({ fromFile, fromCamera: true, hint: year(1997) })).toEqual({ date: fromFile, source: 'file', overruled: false });
    expect(chooseDate({ fromFile, fromCamera: true, hint: year(2016) }).source).toBe('file');
    // A file cannot have been made before what it shows, so an earlier date stands too: "2010/Uncategorized".
    expect(chooseDate({ fromFile, hint: year(2012) })).toEqual({ date: fromFile, source: 'file', overruled: false });
    expect(chooseDate({ fromFile, hint: { takenAt: '2000-01-01T00:00:00', datePrecision: 'decade' } }).source).toBe('file');
    expect(chooseDate({ fromFile, hint: null })).toEqual({ date: fromFile, source: 'file', overruled: false });
    expect(chooseDate({ fromFile: null, hint: year(1997) }).source).toBe('hint');
    expect(chooseDate({ fromFile: null, hint: null })).toEqual({ date: UNDATED, source: 'none', overruled: false });
  });

  it('reads a scan stamped with the first of January as the year or decade its folder names', () => {
    const year = (y: number) => ({ takenAt: `${y}-01-01T00:00:00`, datePrecision: 'year' }) as const;
    const nineties = { takenAt: '1990-01-01T00:00:00', datePrecision: 'decade' } as const;
    const stamp = { takenAt: '1994-01-01T12:00:00', datePrecision: 'day' } as const;
    expect(chooseDate({ fromFile: stamp, hint: year(1994) })).toEqual({ date: year(1994), source: 'hint', overruled: false });
    expect(chooseDate({ fromFile: { ...stamp, takenAt: '1990-01-01T12:00:00' }, hint: nineties })).toEqual({
      date: nineties,
      source: 'hint',
      overruled: false,
    });
    // A photo really taken on New Year's Day keeps its day, as does any other time of day.
    expect(chooseDate({ fromFile: stamp, fromCamera: true, hint: year(1994) }).date).toBe(stamp);
    const morning = { takenAt: '1994-01-01T09:41:07', datePrecision: 'day' } as const;
    expect(chooseDate({ fromFile: morning, hint: year(1994) }).date).toBe(morning);
    // With no folder to say otherwise, the stamp is all there is.
    expect(chooseDate({ fromFile: stamp, hint: null }).date).toBe(stamp);
  });

  it("falls back on an upload's modified time only when there is nothing else", () => {
    const fallback = { takenAt: '2024-02-03T10:00:00', datePrecision: 'day' } as const;
    const fromFile = { takenAt: '2009-06-12T15:04:05', datePrecision: 'day' } as const;
    expect(chooseDate({ fromFile: null, hint: null, fallback })).toEqual({ date: fallback, source: 'modified', overruled: false });
    expect(chooseDate({ fromFile, hint: null, fallback })).toEqual({ date: fromFile, source: 'file', overruled: false });
  });

  it('lets the modified time supply the day when it falls inside what the folder says', () => {
    const modified = { takenAt: '2007-11-22T12:36:10', datePrecision: 'day' } as const;
    const year = (y: number) => ({ takenAt: `${y}-01-01T00:00:00`, datePrecision: 'year' }) as const;
    const month = (takenAt: string) => ({ takenAt, datePrecision: 'month' }) as const;
    // An old camera's clip in "2007/Thanksgiving": no date inside, but untouched since it was filmed.
    expect(chooseDate({ fromFile: null, hint: year(2007), fallback: modified })).toEqual({ date: modified, source: 'modified', overruled: false });
    expect(chooseDate({ fromFile: null, hint: month('2007-11-01T00:00:00'), fallback: modified }).source).toBe('modified');
    // Copied or scanned at some other time: the folder is all there is to go on.
    expect(chooseDate({ fromFile: null, hint: year(1997), fallback: modified })).toEqual({ date: year(1997), source: 'hint', overruled: false });
    expect(chooseDate({ fromFile: null, hint: month('2007-06-01T00:00:00'), fallback: modified }).source).toBe('hint');
    // A day in the name is already as good as it gets, and a decade is too loose to vouch for anything.
    const day = { takenAt: '2007-11-20T00:00:00', datePrecision: 'day' } as const;
    expect(chooseDate({ fromFile: null, hint: day, fallback: modified }).date).toBe(day);
    expect(chooseDate({ fromFile: null, hint: { takenAt: '2000-01-01T00:00:00', datePrecision: 'decade' }, fallback: modified }).source).toBe('hint');
    // The file's own date is never second-guessed by it.
    const fromFile = { takenAt: '2007-11-21T09:00:00', datePrecision: 'day' } as const;
    expect(chooseDate({ fromFile, hint: year(2007), fallback: modified }).date).toBe(fromFile);
  });

  it('reads container dates', () => {
    expect(
      metadataDate({ 'com.apple.quicktime.creationdate': '2019-07-04T23:30:00-0600', creation_time: '2019-07-05T05:30:00Z' }),
    ).toEqual({ takenAt: '2019-07-04T23:30:00', datePrecision: 'day' });
    expect(metadataDate({ creation_time: '1904-01-01T00:00:00Z' })).toBeNull();
    expect(metadataDate({})).toBeNull();
  });

  it('reads camera dates and ignores clock-reset nonsense', () => {
    expect(parseExifDate('2011:07:04 12:34:56', now)).toEqual({ takenAt: '2011-07-04T12:34:56', datePrecision: 'day' });
    expect(parseExifDate('0000:00:00 00:00:00', now)).toBeNull();
    expect(parseExifDate('1980:01:01 00:00:00', now)).toBeNull();
    expect(parseExifDate('2099:01:01 00:00:00', now)).toBeNull();
    expect(parseExifDate(new Date(), now)).toBeNull();
  });
});

describe('probe', () => {
  const stream = (overrides: object) => ({ codec_type: 'video', avg_frame_rate: '30000/1001', ...overrides });
  const probe = (video: object, extra: object[] = []): ProbeOutput => ({
    streams: [stream(video), ...extra],
    format: { duration: '60.5' },
  });

  it('corrects non-square pixels', () => {
    const info = parseProbe(probe({ width: 720, height: 480, sample_aspect_ratio: '8:9', field_order: 'tt' }));
    expect([info.displayWidth, info.displayHeight]).toEqual([640, 480]);
    expect(info.interlaced).toBe(true);
    expect(info.hasAudio).toBe(false);
  });

  it('assumes 4:3 for tape frame sizes saved without a pixel shape', () => {
    const info = parseProbe(probe({ width: 720, height: 480, sample_aspect_ratio: '1:1' }));
    expect([info.displayWidth, info.displayHeight]).toEqual([640, 480]);
    expect(info.interlaced).toBeNull();
  });

  it('honours a forced aspect ratio', () => {
    const info = parseProbe(probe({ width: 720, height: 480, sample_aspect_ratio: '8:9' }), { aspect: 16 / 9 });
    expect([info.displayWidth, info.displayHeight]).toEqual([854, 480]);
  });

  it('swaps sides for rotated phone video and detects HDR and audio', () => {
    const info = parseProbe(
      probe(
        { width: 1920, height: 1080, field_order: 'progressive', color_transfer: 'arib-std-b67', side_data_list: [{ rotation: -90 }] },
        [{ codec_type: 'audio' }],
      ),
    );
    expect([info.displayWidth, info.displayHeight]).toEqual([1080, 1920]);
    expect(info).toMatchObject({ rotation: 270, hdr: true, hasAudio: true, interlaced: false });
  });

  it('rejects files without video', () => {
    expect(() => parseProbe({ streams: [{ codec_type: 'audio' }], format: { duration: '3' } })).toThrow(/no video/);
  });

  it('reads the interlace detector', () => {
    expect(parseIdet('Multi frame detection: TFF:   580 BFF:     0 Progressive:    12 Undetermined:     8')).toBe(true);
    expect(parseIdet('Multi frame detection: TFF:     3 BFF:     0 Progressive:   590 Undetermined:     7')).toBe(false);
    expect(parseIdet('')).toBe(false);
    // Fine detail in progressive video looks combed, but with no steady field order.
    expect(parseIdet('Multi frame detection: TFF:    83 BFF:    48 Progressive:    19 Undetermined:     0')).toBe(false);
    // ffmpeg prints an all-zero report before the real one.
    const zero = 'Multi frame detection: TFF:     0 BFF:     0 Progressive:     0 Undetermined:     0';
    expect(parseIdet(`${zero}\nMulti frame detection: TFF:   420 BFF:     0 Progressive:     0 Undetermined:     0`)).toBe(true);
  });
});

describe('ladder', () => {
  const names = (w: number, h: number) => buildLadder(w, h, 30).map((r) => `${r.name}:${r.width}x${r.height}`);

  it('never upscales', () => {
    expect(names(640, 480)).toEqual(['480p:640x480', '240p:320x240']);
    expect(names(768, 576)).toEqual(['576p:768x576', '240p:320x240']);
    expect(names(320, 240)).toEqual(['240p:320x240']);
    expect(names(1280, 720)).toEqual(['720p:1280x720', '480p:854x480', '240p:426x240']);
    expect(names(1920, 1080)).toEqual(['1080p:1920x1080', '720p:1280x720', '480p:854x480']);
  });

  it('caps 4K at 1080p and measures portrait video on its short side', () => {
    expect(names(3840, 2160)[0]).toBe('1080p:1920x1080');
    expect(names(1080, 1920)).toEqual(['1080p:1080x1920', '720p:720x1280', '480p:480x854']);
  });

  it('allows more bitrate for high frame rates', () => {
    expect(buildLadder(1920, 1080, 60)[0]!.maxrateKbps).toBeGreaterThan(buildLadder(1920, 1080, 30)[0]!.maxrateKbps);
  });
});

describe('encode arguments', () => {
  const source = parseProbe({
    streams: [
      { codec_type: 'video', width: 720, height: 480, sample_aspect_ratio: '8:9', field_order: 'tt', avg_frame_rate: '30000/1001' },
      { codec_type: 'audio' },
    ],
    format: { duration: '100' },
  });
  const ladder = buildLadder(source.displayWidth, source.displayHeight, source.fps);
  const job = { input: '/in/tape.mpg', outDir: '/out/rev', source, ladder, deinterlace: true, fast: false };

  it('deinterlaces once, then scales each rendition to square pixels', () => {
    const args = buildEncodeArgs(job);
    const graph = args[args.indexOf('-filter_complex') + 1];
    expect(graph).toBe(
      '[0:v:0]bwdif=mode=send_frame:parity=auto:deint=all,format=yuv420p,split=2[s0][s1];' +
        '[s0]scale=640:480:flags=lanczos,setsar=1[v0];[s1]scale=320:240:flags=lanczos,setsar=1[v1]',
    );
    expect(args[args.indexOf('-var_stream_map') + 1]).toBe('v:0,name:480p v:1,name:240p a:0,name:audio');
    expect(args).toContain('libx264');
    expect(args.at(-1)).toBe('/out/rev/%v/index.m3u8');
  });

  it('tone-maps HDR, omits audio when there is none, and can use the hardware encoder', () => {
    const args = buildEncodeArgs({
      ...job,
      deinterlace: false,
      fast: true,
      source: { ...source, hdr: true, hasAudio: false },
    });
    const graph = args[args.indexOf('-filter_complex') + 1]!;
    expect(graph).toContain('scale=out_transfer=bt709:out_primaries=bt709:out_color_matrix=bt709,format=yuv420p');
    expect(graph).not.toContain('bwdif');
    expect(args).toContain('h264_videotoolbox');
    expect(args).not.toContain('aac');
    expect(args[args.indexOf('-var_stream_map') + 1]).toBe('v:0,name:480p v:1,name:240p');
  });

  it('tone-maps properly where the zscale filter is available', () => {
    const args = buildEncodeArgs({ ...job, deinterlace: false, hdrMethod: 'zscale', source: { ...source, hdr: true } });
    const graph = args[args.indexOf('-filter_complex') + 1]!;
    expect(graph).toContain(
      'zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p',
    );
  });

  it('makes a small clip for a Live Photo', () => {
    const args = buildLiveArgs({ input: '/in/IMG_0001.MOV', source: { ...source, displayWidth: 1920, displayHeight: 1440 } }, '/out/live.mp4');
    expect(args[args.indexOf('-vf') + 1]).toContain('scale=1280:960');
    expect(args).toContain('+faststart');
    expect(args.at(-1)).toBe('/out/live.mp4');
  });

  it('never upscales the poster', () => {
    const args = buildPosterArgs(job, '/out/screen.jpg');
    expect(args[args.indexOf('-vf') + 1]).toContain('scale=640:480');
    expect(args[args.indexOf('-ss') + 1]).toBe('10.00');
  });
});

describe('playlists', () => {
  it('parses media playlists', () => {
    const text = '#EXTM3U\n#EXT-X-MAP:URI="init.mp4"\n#EXTINF:4.004000,\n00000.m4s\n#EXTINF:2.002,\n00001.m4s\n#EXT-X-ENDLIST\n';
    expect(parseMediaPlaylist(text)).toEqual([
      { durationSec: 4.004, uri: '00000.m4s' },
      { durationSec: 2.002, uri: '00001.m4s' },
    ]);
  });

  it('reads the codec string from an init segment', () => {
    const init = Buffer.concat([Buffer.from('....stsd....avc1....avcC'), Buffer.from([1, 0x64, 0x00, 0x1e, 0xff])]);
    expect(avcCodecString(init)).toBe('avc1.64001e');
    expect(() => avcCodecString(Buffer.from('nothing here'))).toThrow();
  });

  it('writes a master playlist that starts on a quick-loading variant', () => {
    const [hd, mid, low] = buildLadder(1920, 1080, 30);
    const variant = (rendition: typeof hd, bps: number) => ({
      rendition: rendition!,
      codec: 'avc1.640028',
      bitrate: { peakBps: bps, averageBps: bps / 2 },
    });
    const master = buildMasterPlaylist({
      revision: 'abc',
      variants: [variant(hd, 5_000_000), variant(mid, 3_000_000), variant(low, 1_000_000)],
      audio: { peakBps: 130_000, averageBps: 128_000 },
      fps: 29.97,
    });
    const lines = master.trim().split('\n');
    expect(lines[3]).toBe(
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="Audio",DEFAULT=YES,AUTOSELECT=YES,CHANNELS="2",URI="abc/audio/index.m3u8"',
    );
    expect(lines[4]).toBe(
      '#EXT-X-STREAM-INF:BANDWIDTH=3130000,AVERAGE-BANDWIDTH=1628000,CODECS="avc1.640028,mp4a.40.2",RESOLUTION=1280x720,FRAME-RATE=29.970,AUDIO="audio"',
    );
    expect(lines.filter((line) => line.endsWith('index.m3u8'))).toEqual([
      'abc/720p/index.m3u8',
      'abc/1080p/index.m3u8',
      'abc/480p/index.m3u8',
    ]);
  });

  it('leaves audio out of the master playlist for silent video', () => {
    const [only] = buildLadder(320, 240, 18);
    const master = buildMasterPlaylist({
      revision: 'abc',
      variants: [{ rendition: only!, codec: 'avc1.64000d', bitrate: { peakBps: 300_000, averageBps: 200_000 } }],
      audio: null,
      fps: 18,
    });
    expect(master).not.toContain('EXT-X-MEDIA');
    expect(master).toContain('CODECS="avc1.64000d",RESOLUTION=320x240,FRAME-RATE=18.000\n');
  });
});
