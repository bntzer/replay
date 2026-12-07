import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LocalStore, hashFile, run } from '@replay/pipeline';
import { runImport, type ImportOptions } from './import.ts';
import { findLiveCandidates, planImport, scan } from './scan.ts';

const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;
const LIB = 'testlibrary01';

describe.skipIf(!hasFfmpeg)('importing a folder', () => {
  let dir: string;
  let media: string;
  const logs: string[] = [];

  const photo = async (relative: string, colour: string, exifDate?: string) => {
    const file = path.join(media, relative);
    await mkdir(path.dirname(file), { recursive: true });
    let image = sharp({ create: { width: 800, height: 600, channels: 3, background: colour } });
    if (exifDate) image = image.withExif({ IFD2: { DateTimeOriginal: exifDate } });
    await image.jpeg().toFile(file);
    return file;
  };

  const video = async (relative: string, seconds: number, size = '320x240') => {
    const file = path.join(media, relative);
    await mkdir(path.dirname(file), { recursive: true });
    await run('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', `testsrc2=size=${size}:rate=15`,
      '-t', String(seconds), '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', file,
    ]);
    return file;
  };

  const options = (overrides: Partial<ImportOptions> = {}): ImportOptions => ({
    inputs: [media],
    libraryId: LIB,
    store: null,
    catalog: null,
    explicitDate: null,
    explicitEvent: null,
    useMetadataDate: true,
    deinterlace: 'auto',
    fast: false,
    force: false,
    dryRun: false,
    jobs: 2,
    only: null,
    limit: null,
    stateFile: path.join(dir, 'state.json'),
    reportDir: dir,
    reporter: { log: (line) => logs.push(line), status: () => {}, clear: () => {} },
    ...overrides,
  });

  beforeAll(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'replay-import-'));
    media = path.join(dir, 'media');

    // Taken in 2009, and filed both under its event and in the catch-all folder.
    const picnic = await photo('2009/Addie school picnic/IMG_0412.JPG', '#3a7', '2009:05:20 11:00:00');
    await mkdir(path.join(media, '2009/Uncategorized'), { recursive: true });
    await cp(picnic, path.join(media, '2009/Uncategorized/IMG_0412 copy.JPG'));
    // A scan: the file says 2015, the folder knows better.
    await photo('Scanned Photos/1990s_Erin College/scan0001.jpg', '#a37', '2015:02:03 09:00:00');
    // Nothing to go on at all.
    await photo('LegacyBox/picture.jpg', '#73a');
    // A Live Photo, and beside it a real video and a note.
    await photo("2014/Steve's Phone/IMG_0777.JPG", '#37a', '2014:03:15 10:15:00');
    await video("2014/Steve's Phone/IMG_0777.MOV", 2);
    await video("2014/Steve's Phone/20140316_120000.mp4", 8);
    await writeFile(path.join(media, '2014/notes.txt'), 'remember the milk');
    await writeFile(path.join(media, '2014/.DS_Store'), 'x');
    await writeFile(path.join(media, '2014/empty.jpg'), '');
  }, 60_000);

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('finds the photos and videos, and pairs, dedupes and names them from their folders', async () => {
    const scanned = await scan([media]);
    expect(scanned.files.map((file) => path.relative(media, file.path))).toEqual([
      '2009/Addie school picnic/IMG_0412.JPG',
      '2009/Uncategorized/IMG_0412 copy.JPG',
      "2014/Steve's Phone/20140316_120000.mp4",
      "2014/Steve's Phone/IMG_0777.JPG",
      "2014/Steve's Phone/IMG_0777.MOV",
      'LegacyBox/picture.jpg',
      'Scanned Photos/1990s_Erin College/scan0001.jpg',
    ]);
    expect([...scanned.other]).toEqual([['txt', 1]]);
    expect(scanned.empty.map((file) => path.basename(file))).toEqual(['empty.jpg']);

    const pairs = findLiveCandidates(scanned.files);
    expect([...pairs].map(([still, clip]) => [still.name, clip.name])).toEqual([['IMG_0777.JPG', 'IMG_0777.MOV']]);

    const hashes = new Map(await Promise.all(scanned.files.map(async (file) => [file, await hashFile(file.path)] as const)));
    const plan = planImport(scanned.files, hashes, pairs, new Date('2026-12-04'));
    expect(plan).toMatchObject({ duplicateFiles: 1, liveClips: 1 });
    expect(plan.items.map((item) => [path.relative(media, item.file.path), item.hints.event, item.hints.date?.takenAt ?? null, item.live?.name ?? null])).toEqual([
      // The copy in the event folder is the one kept.
      ['2009/Addie school picnic/IMG_0412.JPG', 'Addie school picnic', '2009-01-01T00:00:00', null],
      ["2014/Steve's Phone/20140316_120000.mp4", null, '2014-03-16T00:00:00', null],
      ["2014/Steve's Phone/IMG_0777.JPG", null, '2014-01-01T00:00:00', 'IMG_0777.MOV'],
      ['LegacyBox/picture.jpg', null, null, null],
      ['Scanned Photos/1990s_Erin College/scan0001.jpg', 'Erin College', '1990-01-01T00:00:00', null],
    ]);
    expect(plan.items[0]!.duplicates.map((file) => file.name)).toEqual(['IMG_0412 copy.JPG']);
  });

  it('reports what an import would do without doing it', async () => {
    logs.length = 0;
    expect(await runImport(options({ dryRun: true, libraryId: null }))).toBe(0);
    const report = logs.join('\n');
    expect(report).toContain('Found 5 photos and 2 videos.');
    expect(report).toContain('Left alone: 1 other file (.txt 1).');
    expect(report).toContain('Live Photos: 1.');
    expect(report).toContain('Duplicates: 1 extra copy');
    expect(report).toContain('To import: 4 photos and 1 video');
    expect(report).toContain('Dates: 2 from the file itself, 2 from the folder or file name, 1 undated.');
    expect(report).toContain("For 1 of those, the folder's date was used over a later one in the file");
    expect(report).toContain('Events: 2.');
    expect(report).toMatch(/2009 +1 +0/);
    expect(report).toMatch(/2014 +1 +1/);
    expect(report).toMatch(/1990 +1 +0/);
    expect(report).toMatch(/Undated +1 +0/);
    expect(report).toContain('Nothing was changed.');

    const written = JSON.parse(await readFile(path.join(dir, 'import-report.json'), 'utf8'));
    expect(written.undated.map((file: string) => path.basename(file))).toEqual(['picture.jpg']);
    expect(written.events).toEqual({ 'Addie school picnic': 1, 'Erin College': 1 });
    expect(written.duplicates).toHaveLength(1);
    expect((await readdir(dir)).sort()).toEqual(['import-report.json', 'media', 'state.json']);
  }, 60_000);

  it('imports everything into the library layout', async () => {
    logs.length = 0;
    const out = path.join(dir, 'out');
    expect(await runImport(options({ store: new LocalStore(out) }))).toBe(0);
    expect(logs.at(-1)).toMatch(/^5 added to folder .*, 0 failed\.$/);

    const viewed = await readdir(path.join(out, 'l', LIB, 'i'));
    expect(viewed).toHaveLength(5);
    const originals = await readdir(path.join(out, 'l', LIB, 'o'));
    expect(originals.sort()).toEqual(viewed.sort());

    const live = viewed.filter((id) => existsSync(path.join(out, 'l', LIB, 'i', id, 'live.mp4')));
    expect(live).toHaveLength(1);
    expect((await readdir(path.join(out, 'l', LIB, 'o', live[0]!))).sort()).toEqual(['live.mov', 'original.jpg']);
    const videos = viewed.filter((id) => existsSync(path.join(out, 'l', LIB, 'i', id, 'master.m3u8')));
    expect(videos).toHaveLength(1);
    expect(await readdir(path.join(out, 'l', LIB, 'o', videos[0]!))).toEqual(['original.mp4']);
    for (const id of viewed) {
      expect(existsSync(path.join(out, 'l', LIB, 'i', id, 'thumb.jpg'))).toBe(true);
      expect(existsSync(path.join(out, 'l', LIB, 'i', id, 'screen.jpg'))).toBe(true);
    }
  }, 120_000);

  it('reports files it could not process and carries on', async () => {
    logs.length = 0;
    const broken = path.join(media, '2014', 'broken.jpg');
    await writeFile(broken, 'not a picture');
    try {
      const out = path.join(dir, 'out-broken');
      expect(await runImport(options({ store: new LocalStore(out), only: 'photos' }))).toBe(1);
      expect(logs.some((line) => line.includes('broken.jpg: failed, This photo could not be read'))).toBe(true);
      expect(logs.some((line) => /^4 added to folder .*, 1 failed\.$/.test(line))).toBe(true);
      const failures = JSON.parse(await readFile(path.join(dir, 'import-failures.json'), 'utf8'));
      expect(failures).toHaveLength(1);
    } finally {
      await rm(broken);
    }
  }, 120_000);
});
