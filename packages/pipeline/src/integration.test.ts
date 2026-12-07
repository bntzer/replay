import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { run } from './exec.ts';
import { readExifDate, renderPhoto } from './photo.ts';
import { hashFile, processItem, shouldDeinterlace, type ProcessInput } from './process.ts';
import { detectInterlacing, probeFile } from './probe.ts';
import { LocalStore, listFiles, type MediaStore } from './store.ts';

const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;
const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures');
const LIB = 'testlibrary01';

interface StreamInfo {
  codec_type: string;
  codec_name: string;
  width?: number;
  height?: number;
  sample_aspect_ratio?: string;
  pix_fmt?: string;
  color_transfer?: string;
  sample_rate?: string;
  channels?: number;
}

async function probeStreams(file: string): Promise<StreamInfo[]> {
  const { stdout } = await run('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_streams', file]);
  return (JSON.parse(stdout) as { streams: StreamInfo[] }).streams;
}

let dir: string;
let outDir: string;
let store: MediaStore;

beforeAll(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'replay-test-'));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

const reset = (name: string) => {
  outDir = path.join(dir, `out-${name}`);
  store = new LocalStore(outDir);
};

const fixture = async (name: string, args: string[]) => {
  const file = path.join(dir, name);
  await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args, file]);
  return file;
};

/** Processes a file the way the import does: read from disk, original sent up from disk. */
async function process(file: string, overrides: Partial<ProcessInput> = {}, live?: string) {
  const kind = overrides.kind ?? (/\.(jpe?g|heic|png)$/i.test(file) ? 'photo' : 'video');
  const result = await processItem(
    {
      libraryId: LIB,
      kind,
      fileName: path.basename(file),
      bytes: (await stat(file)).size,
      sourceHash: await hashFile(file),
      input: file,
      live: live ? { input: live, fileName: path.basename(live), bytes: (await stat(live)).size } : null,
      event: null,
      dates: { hint: null },
      uploadedBy: null,
      ...overrides,
    },
    {
      store,
      placeOriginal: (key, meta) => store.put(key, file, meta),
      placeLiveOriginal: live ? (key, meta) => store.put(key, live, meta) : undefined,
      tmpDir: dir,
    },
  );
  return {
    ...result,
    view: path.join(outDir, 'l', LIB, 'i', result.itemId),
    originals: path.join(outDir, 'l', LIB, 'o', result.itemId),
  };
}

describe('photos', () => {
  it('turns a sideways camera JPEG upright, and keeps the original as it was', async () => {
    reset('jpeg');
    const file = path.join(dir, 'DSC_0042.JPG');
    // Stored on its side, 800 wide and 600 tall, with the tag that says to turn it.
    await sharp({ create: { width: 800, height: 600, channels: 3, background: '#3a7' } })
      .withExif({ IFD2: { DateTimeOriginal: '2011:07:04 12:34:56' } })
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toFile(file);

    const { item, itemId, view, originals, dateSource } = await process(file, { event: 'Fourth of July' });
    expect(itemId).toMatch(/^[0-9a-f]{16}$/);
    expect(item).toMatchObject({
      kind: 'photo',
      width: 600,
      height: 800,
      takenAt: '2011-07-04T12:34:56',
      datePrecision: 'day',
      bucket: '2011-07',
      event: 'Fourth of July',
      status: 'ready',
      original: { key: `l/${LIB}/o/${itemId}/original.jpg`, fileName: 'DSC_0042.JPG', contentType: 'image/jpeg' },
    });
    expect(item.durationSec).toBeUndefined();
    expect(dateSource).toBe('file');

    const thumb = await sharp(path.join(view, 'thumb.jpg')).metadata();
    expect([thumb.width, thumb.height]).toEqual([400, 533]);
    expect(thumb.orientation).toBeUndefined();
    const screen = await sharp(path.join(view, 'screen.jpg')).metadata();
    expect([screen.width, screen.height]).toEqual([600, 800]);

    expect(await readFile(path.join(originals, 'original.jpg'))).toEqual(await readFile(file));
  });

  it('decodes HEIC from an iPhone', async () => {
    reset('heic');
    const file = path.join(dir, 'IMG_0001.HEIC');
    await copyFile(path.join(FIXTURES, 'pattern.heic'), file);
    const { item, view, originals } = await process(file, {
      dates: { hint: { takenAt: '2019-01-01T00:00:00', datePrecision: 'year' } },
    });
    expect(item).toMatchObject({ kind: 'photo', width: 640, height: 480, takenAt: '2019-01-01T00:00:00', bucket: '2019' });
    expect(item.original).toMatchObject({ contentType: 'image/heic', fileName: 'IMG_0001.HEIC' });
    const screen = await sharp(path.join(view, 'screen.jpg')).metadata();
    expect([screen.format, screen.width, screen.height]).toEqual(['jpeg', 640, 480]);
    // The picture really was decoded, not left grey: the test pattern is colourful.
    const { channels } = await sharp(path.join(view, 'thumb.jpg')).stats();
    expect(Math.max(...channels.map((channel) => channel.stdev))).toBeGreaterThan(30);
    expect(existsSync(path.join(originals, 'original.heic'))).toBe(true);
  });

  it('never enlarges a small picture, and shrinks a large one', async () => {
    const small = path.join(dir, 'small.png');
    await sharp({ create: { width: 300, height: 200, channels: 4, background: { r: 200, g: 30, b: 30, alpha: 0.5 } } }).png().toFile(small);
    const out = path.join(dir, 'small-out');
    await rm(out, { recursive: true, force: true });
    await mkdir(out);
    expect(await renderPhoto(small, 'small.png', out)).toMatchObject({ width: 300, height: 200, takenAt: null });
    expect((await sharp(path.join(out, 'thumb.jpg')).metadata()).height).toBe(200);

    const large = path.join(dir, 'large.jpg');
    await sharp({ create: { width: 6000, height: 4000, channels: 3, background: '#246' } }).jpeg().toFile(large);
    await renderPhoto(large, 'large.jpg', out);
    const screen = await sharp(path.join(out, 'screen.jpg')).metadata();
    expect([screen.width, screen.height]).toEqual([2048, 1365]);
    expect(await readExifDate(large)).toBeNull();
  });

  it('refuses a file that is not a picture, in words for the person who sent it', async () => {
    reset('bad');
    const file = path.join(dir, 'broken.jpg');
    await writeFile(file, 'this is not a jpeg');
    await expect(process(file)).rejects.toThrow(/This photo could not be read/);
    expect(existsSync(outDir)).toBe(false);
  });
});

describe.skipIf(!hasFfmpeg)('videos', () => {
  it('turns an interlaced, non-square tape capture into progressive square-pixel HLS', async () => {
    reset('tape');
    const file = await fixture('Christmas 1994.mpg', [
      '-f', 'lavfi', '-i', 'testsrc2=size=720x480:rate=60000/1001',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100',
      '-t', '9',
      '-vf', 'interlace=scan=tff,setsar=8/9',
      '-c:v', 'mpeg2video', '-b:v', '5M', '-flags', '+ilme+ildct', '-top', '1',
      '-c:a', 'mp2', '-ac', '1',
    ]);

    const { item, itemId, view, originals, summary } = await process(file, {
      dates: { hint: { takenAt: '1994-01-01T00:00:00', datePrecision: 'year' } },
    });
    expect(item).toMatchObject({
      kind: 'video',
      takenAt: '1994-01-01T00:00:00',
      datePrecision: 'year',
      bucket: '1994',
      width: 640,
      height: 480,
      original: { key: `l/${LIB}/o/${itemId}/original.mpg`, contentType: 'video/mpeg' },
    });
    expect(item.sourceHash.startsWith(itemId)).toBe(true);
    expect(item.durationSec).toBeGreaterThan(8.5);
    expect(summary).toBe('640x480, 0:09, 480p + 240p, deinterlace');

    const master = await readFile(path.join(view, 'master.m3u8'), 'utf8');
    const variants = master.split('\n').filter((line) => line.endsWith('index.m3u8'));
    expect(variants.map((v) => v.split('/')[1])).toEqual(['480p', '240p']);
    expect(master).toMatch(/CODECS="avc1\.64[0-9a-f]{4},mp4a\.40\.2",RESOLUTION=640x480,FRAME-RATE=29\.970,AUDIO="audio"/);

    const [screen] = await probeStreams(path.join(view, 'screen.jpg'));
    expect(screen).toMatchObject({ width: 640, height: 480 });
    const thumb = await sharp(path.join(view, 'thumb.jpg')).metadata();
    expect([thumb.width, thumb.height]).toEqual([533, 400]);

    const revision = variants[0]!.split('/')[0]!;
    const [video] = await probeStreams(path.join(view, revision, '480p', 'index.m3u8'));
    expect(video).toMatchObject({ codec_name: 'h264', width: 640, height: 480, sample_aspect_ratio: '1:1', pix_fmt: 'yuv420p' });
    // Combing is present in the source and gone from the result.
    expect(await detectInterlacing(file, 9)).toBe(true);
    expect(await detectInterlacing(path.join(view, revision, '480p', 'index.m3u8'), 9)).toBe(false);
    const [audio] = await probeStreams(path.join(view, revision, 'audio', 'index.m3u8'));
    expect(audio).toMatchObject({ codec_name: 'aac', sample_rate: '48000', channels: 2 });

    // The whole thing must play from the master playlist.
    const played = await probeStreams(path.join(view, 'master.m3u8'));
    expect(played.map((s) => s.codec_type).sort()).toEqual(['audio', 'video', 'video']);

    const playlist = await readFile(path.join(view, revision, '480p', 'index.m3u8'), 'utf8');
    expect(playlist).toContain('#EXT-X-MAP:URI="init.mp4"');
    expect(playlist).toContain('#EXT-X-TARGETDURATION:4');

    expect((await stat(path.join(originals, 'original.mpg'))).size).toBe(item.original.bytes);
  }, 120_000);

  it('clears out the old encode when a video is processed again', async () => {
    reset('again');
    const file = await fixture('clip.mp4', [
      '-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=15',
      '-t', '5', '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
    ]);
    const first = await process(file);
    expect(first.item).toMatchObject({ takenAt: null, datePrecision: 'unknown', bucket: 'undated' });
    expect(first.dateSource).toBe('none');
    const master = await readFile(path.join(first.view, 'master.m3u8'), 'utf8');
    expect(master).not.toContain('EXT-X-MEDIA');
    expect(master).toMatch(/RESOLUTION=320x240,FRAME-RATE=15\.000\n/);
    const before = await listFiles(first.view);

    await new Promise((resolve) => setTimeout(resolve, 5));
    const second = await process(file);
    expect(second.itemId).toBe(first.itemId);
    const after = await listFiles(second.view);
    expect(after).toHaveLength(before.length);
    const revisionOf = (files: string[]) => files.find((f) => f.includes('/'))!.split('/')[0];
    expect(revisionOf(after)).not.toBe(revisionOf(before));
  }, 120_000);

  it('rotates and tone-maps HDR phone video, and dates it from Apple metadata', async () => {
    reset('phone');
    const file = await fixture('IMG_1994.mov', [
      '-noautorotate', '-display_rotation:v:0', '-90',
      '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30',
      '-f', 'lavfi', '-i', 'sine=frequency=880:sample_rate=44100',
      '-t', '5',
      '-c:v', 'libx265', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p10le', '-tag:v', 'hvc1',
      '-x265-params', 'log-level=error:colorprim=bt2020:transfer=arib-std-b67:colormatrix=bt2020nc',
      '-color_primaries', 'bt2020', '-color_trc', 'arib-std-b67', '-colorspace', 'bt2020nc',
      '-c:a', 'aac',
      '-movflags', 'use_metadata_tags',
      '-metadata', 'creation_time=2019-07-05T05:30:00Z',
      '-metadata', 'com.apple.quicktime.creationdate=2019-07-04T23:30:00-0600',
    ]);

    const { item, view } = await process(file, { video: { fast: true } });
    expect(item).toMatchObject({ takenAt: '2019-07-04T23:30:00', datePrecision: 'day', bucket: '2019-07', width: 720, height: 1280 });

    const master = await readFile(path.join(view, 'master.m3u8'), 'utf8');
    const variants = master.split('\n').filter((line) => line.endsWith('index.m3u8'));
    expect(variants.map((v) => v.split('/')[1])).toEqual(['720p', '480p', '240p']);
    const [video] = await probeStreams(path.join(view, variants[0]!));
    expect(video).toMatchObject({ width: 720, height: 1280, pix_fmt: 'yuv420p', color_transfer: 'bt709' });
    const [screen] = await probeStreams(path.join(view, 'screen.jpg'));
    expect(screen).toMatchObject({ width: 720, height: 1280 });

    // Tape transfers carry the day they were digitised, which can be switched off.
    const ignored = await process(file, { video: { fast: true, useMetadataDate: false } });
    expect(ignored.item.datePrecision).toBe('unknown');
  }, 180_000);

  it('finds combing in a capture that is wrongly flagged as progressive', async () => {
    const file = await fixture('Tape 4.mp4', [
      '-f', 'lavfi', '-i', 'testsrc2=size=720x480:rate=60000/1001',
      '-t', '6',
      '-vf', 'interlace=scan=tff,setfield=prog,setsar=1',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
    ]);
    expect(await shouldDeinterlace(file, await probeFile(file), 'auto')).toBe(true);
    expect(await shouldDeinterlace(file, await probeFile(file), 'off')).toBe(false);
  }, 60_000);

  it('refuses a video that is too long for where it is being prepared', async () => {
    reset('long');
    const file = path.join(dir, 'clip.mp4');
    await expect(process(file, { video: { maxDurationSec: 3 } })).rejects.toThrow(/more than can be prepared online/);
    expect(existsSync(outDir)).toBe(false);
  }, 60_000);

  it('stores the motion of a Live Photo beside the still', async () => {
    reset('live');
    const still = path.join(dir, 'IMG_0777.JPG');
    await sharp({ create: { width: 1200, height: 900, channels: 3, background: '#a53' } }).jpeg().toFile(still);
    const clip = await fixture('IMG_0777.MOV', [
      '-f', 'lavfi', '-i', 'testsrc2=size=1440x1080:rate=30',
      '-f', 'lavfi', '-i', 'sine=frequency=660:sample_rate=44100',
      '-t', '2.5', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
    ]);

    const { item, itemId, view, originals, summary } = await process(still, {}, clip);
    expect(item.kind).toBe('photo');
    expect(item.live).toMatchObject({
      original: { key: `l/${LIB}/o/${itemId}/live.mov`, fileName: 'IMG_0777.MOV', bytes: (await stat(clip)).size },
    });
    expect(item.live!.durationSec).toBeGreaterThan(2);
    expect(summary).toBe('1200x900, Live Photo');

    const [video, audio] = await probeStreams(path.join(view, 'live.mp4'));
    expect(video).toMatchObject({ codec_name: 'h264', width: 1280, height: 960 });
    expect(audio).toMatchObject({ codec_name: 'aac' });
    expect(existsSync(path.join(originals, 'live.mov'))).toBe(true);
    expect(existsSync(path.join(originals, 'original.jpg'))).toBe(true);
  }, 60_000);
});
