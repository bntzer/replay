import { createWriteStream } from 'node:fs';
import { mkdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { masterKey, viewPrefix } from '@replay/shared';
import { ffmpegPath, run } from './exec.ts';
import { parseMediaPlaylist } from './hls.ts';
import { mapConcurrent, type MediaStore } from './store.ts';

export interface StoredRendition {
  /** Relative to the item's view prefix, for example `r1/720p/index.m3u8`. */
  uri: string;
  width: number;
  height: number;
}

export interface StoredVideo {
  renditions: StoredRendition[];
  audioUri: string | null;
}

export function parseMasterPlaylist(text: string): StoredVideo {
  const lines = text.split('\n').map((l) => l.trim());
  const renditions: StoredRendition[] = [];
  let audioUri: string | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.startsWith('#EXT-X-MEDIA:') && line.includes('TYPE=AUDIO')) {
      audioUri = /URI="([^"]+)"/.exec(line)?.[1] ?? null;
    }
    if (line.startsWith('#EXT-X-STREAM-INF:')) {
      const resolution = /RESOLUTION=(\d+)x(\d+)/.exec(line);
      const uri = lines[i + 1];
      if (resolution && uri && !uri.startsWith('#')) {
        renditions.push({ uri, width: Number(resolution[1]), height: Number(resolution[2]) });
      }
    }
  }
  return { renditions, audioUri };
}

/** The faces are found again on the 2048 screen copy of a photo; video frames needn't be larger than this. */
export const ANALYSIS_SHORT_SIDE = 720;

/** The rendition to look at: the largest no bigger than 720 on its short side, else the smallest. */
export function analysisRendition(renditions: readonly StoredRendition[]): StoredRendition | null {
  const short = (r: StoredRendition) => Math.min(r.width, r.height);
  const fits = renditions.filter((r) => short(r) <= ANALYSIS_SHORT_SIDE).sort((a, b) => short(b) - short(a));
  return fits[0] ?? [...renditions].sort((a, b) => short(a) - short(b))[0] ?? null;
}

export const topRendition = (renditions: readonly StoredRendition[]) =>
  [...renditions].sort((a, b) => b.width * b.height - a.width * a.height)[0] ?? null;

export async function readStoredVideo(store: MediaStore, libraryId: string, itemId: string): Promise<StoredVideo> {
  return parseMasterPlaylist(await readText(store, masterKey(libraryId, itemId)));
}

async function readText(store: MediaStore, key: string): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of await store.read(key)) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

export interface RenditionSegment {
  key: string;
  startSec: number;
  durationSec: number;
}

/** The init segment and media segments of one stored rendition, with their times. */
export async function renditionSegments(
  store: MediaStore,
  libraryId: string,
  itemId: string,
  uri: string,
): Promise<{ initKey: string | null; segments: RenditionSegment[] }> {
  const prefix = viewPrefix(libraryId, itemId);
  const dir = path.posix.dirname(uri);
  const playlist = await readText(store, prefix + uri);
  const init = /#EXT-X-MAP:URI="([^"]+)"/.exec(playlist)?.[1];
  let startSec = 0;
  const segments = parseMediaPlaylist(playlist).map((segment) => {
    const entry = { key: `${prefix}${dir}/${segment.uri}`, startSec, durationSec: segment.durationSec };
    startSec += segment.durationSec;
    return entry;
  });
  return { initKey: init ? `${prefix}${dir}/${init}` : null, segments };
}

/**
 * Joins an init segment and media segments into one fragmented MP4 that
 * ffmpeg can read. Timestamps carry on from where the first segment sits in
 * the video, so a seek into it is relative to that segment's start.
 */
export async function assembleSegments(store: MediaStore, initKey: string | null, keys: readonly string[], output: string): Promise<void> {
  await mkdir(path.dirname(output), { recursive: true });
  const all = initKey ? [initKey, ...keys] : keys;
  async function* chunks() {
    for (const key of all) yield* await store.read(key);
  }
  await pipeline(chunks, createWriteStream(output));
}

/** Seconds to look at: one every ten seconds, at least three and at most 360, spread evenly. */
export function frameTimes(durationSec: number, options: { every?: number; min?: number; max?: number } = {}): number[] {
  const { every = 10, min = 3, max = 360 } = options;
  if (!(durationSec > 0)) return [0];
  const count = Math.max(min, Math.min(max, Math.ceil(durationSec / every)));
  const step = durationSec / count;
  return Array.from({ length: count }, (_, i) => Math.round((step * (i + 0.5)) * 100) / 100);
}

/** One JPEG per time, read from a video file. Times that fall past the end are dropped. */
export async function extractFrames(
  video: string,
  times: readonly number[],
  outDir: string,
  options: { offsetSec?: number; longSide?: number; concurrency?: number } = {},
): Promise<{ sec: number; file: string }[]> {
  await mkdir(outDir, { recursive: true });
  const frames: { sec: number; file: string }[] = [];
  const scale = options.longSide
    ? ['-vf', `scale='if(gt(iw,ih),min(${options.longSide},iw),-2)':'if(gt(iw,ih),-2,min(${options.longSide},ih))':flags=lanczos`]
    : [];
  await mapConcurrent(times.map((sec, index) => ({ sec, index })), options.concurrency ?? 4, async ({ sec, index }) => {
    const file = path.join(outDir, `frame-${String(index).padStart(4, '0')}.jpg`);
    const seek = Math.max(0, sec - (options.offsetSec ?? 0));
    try {
      await run(ffmpegPath(), [
        '-hide_banner', '-nostdin', '-y',
        '-ss', seek.toFixed(3),
        '-i', video,
        '-map', '0:v:0',
        ...scale,
        '-frames:v', '1',
        '-q:v', '3',
        '-update', '1',
        '-loglevel', 'error',
        file,
      ]);
    } catch {
      return;
    }
    // Past the last frame ffmpeg may write nothing and still succeed.
    if (((await stat(file).catch(() => null))?.size ?? 0) > 0) frames.push({ sec, file });
  });
  return frames.sort((a, b) => a.sec - b.sec);
}

/**
 * Frames at the given times, read from one stored rendition a segment at a
 * time, so a long recording never needs to be downloaded whole.
 */
export async function framesAt(
  store: MediaStore,
  libraryId: string,
  itemId: string,
  uri: string,
  times: readonly number[],
  dir: string,
  longSide?: number,
): Promise<{ sec: number; file: string }[]> {
  const { initKey, segments } = await renditionSegments(store, libraryId, itemId, uri);
  const bySegment = new Map<number, number[]>();
  for (const sec of times) {
    let index = segments.findIndex((s) => sec >= s.startSec && sec < s.startSec + s.durationSec);
    if (index < 0) index = segments.length - 1;
    if (index < 0) continue;
    bySegment.set(index, [...(bySegment.get(index) ?? []), sec]);
  }
  const out: { sec: number; file: string }[] = [];
  await mapConcurrent([...bySegment], 4, async ([index, secs]) => {
    const segment = segments[index]!;
    const file = path.join(dir, `segment-${index}.mp4`);
    await assembleSegments(store, initKey, [segment.key], file);
    out.push(...(await extractFrames(file, secs, path.join(dir, `s${index}`), { offsetSec: segment.startSec, longSide, concurrency: 1 })));
    await rm(file, { force: true });
  });
  return out.sort((a, b) => a.sec - b.sec);
}
