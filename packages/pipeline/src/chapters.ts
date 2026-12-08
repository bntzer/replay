import { spawn } from 'node:child_process';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { CHAPTER_FPS, CHAPTER_FRAME, summariseFrame, type FrameSummary } from '@replay/vision';
import { ffmpegPath } from './exec.ts';
import type { MediaStore } from './store.ts';

/** Reads the words in a picture, such as a camcorder's date stamp. */
export interface StampReader {
  version: string;
  /** All the text found in a JPEG, a line per piece. */
  read(jpeg: string): Promise<string>;
}

/**
 * A summary of every frame of a stored rendition, a few a second, streamed
 * from the store through ffmpeg so that a long tape never lands on disk.
 */
export async function scanFrames(store: MediaStore, initKey: string | null, keys: readonly string[]): Promise<FrameSummary[]> {
  const { width, height } = CHAPTER_FRAME;
  const size = width * height * 3;
  const child = spawn(
    ffmpegPath(),
    ['-hide_banner', '-nostdin', '-loglevel', 'error', '-i', 'pipe:0', '-an', '-sn', '-vf', `fps=${CHAPTER_FPS},scale=${width}:${height}:flags=area`, '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1'],
    { stdio: ['pipe', 'pipe', 'pipe'] },
  );
  const frames: FrameSummary[] = [];
  let pending: Buffer = Buffer.alloc(0);
  child.stdout.on('data', (chunk: Buffer) => {
    pending = pending.length === 0 ? chunk : Buffer.concat([pending, chunk]);
    let offset = 0;
    while (pending.length - offset >= size) {
      frames.push(summariseFrame(pending.subarray(offset, offset + size)));
      offset += size;
    }
    pending = pending.subarray(offset);
  });
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr = (stderr + chunk).slice(-4000)));
  const closed = new Promise<number | null>((resolve, reject) => {
    child.on('error', reject);
    child.on('close', resolve);
  });

  async function* chunks() {
    for (const key of initKey ? [initKey, ...keys] : keys) yield* await store.read(key);
  }
  // ffmpeg may stop reading early, at the end of what it can decode.
  await pipeline(Readable.from(chunks()), child.stdin).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'EPIPE' && error.code !== 'ERR_STREAM_PREMATURE_CLOSE') throw error;
  });
  const code = await closed;
  if (code !== 0 && frames.length === 0) throw new Error(`ffmpeg could not read the video: ${stderr.trim().split('\n').at(-1) ?? code}`);
  return frames;
}
