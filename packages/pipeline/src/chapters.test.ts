import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CHAPTER_FPS, findCuts } from '@replay/vision';
import { scanFrames } from './chapters.ts';
import { ffmpegPath, run } from './exec.ts';
import { LocalStore } from './store.ts';

describe('scanFrames', () => {
  let dir = '';
  beforeAll(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'replay-chapters-'));
    // A test pattern, a second of black, then colour bars: two recordings.
    await run(ffmpegPath(), [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'testsrc2=s=160x120:r=10:d=8',
      '-f', 'lavfi', '-i', 'color=black:s=160x120:r=10:d=1',
      '-f', 'lavfi', '-i', 'smptebars=s=160x120:r=10:d=8',
      '-filter_complex', '[0:v][1:v][2:v]concat=n=3:v=1[v]', '-map', '[v]',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-f', 'mpegts', path.join(dir, 'tape.ts'),
    ]);
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  it('streams every frame from the store and finds where the second recording starts', async () => {
    const frames = await scanFrames(new LocalStore(dir), null, ['tape.ts']);
    expect(frames.length).toBeGreaterThanOrEqual(16 * CHAPTER_FPS);
    expect(frames.length).toBeLessThanOrEqual(18 * CHAPTER_FPS);
    expect(findCuts(frames)).toEqual([9]);
  });
});
