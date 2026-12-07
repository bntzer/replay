import { describe, expect, it } from 'vitest';
import { formatTimeLeft, importSecondsLeft } from './import-status.ts';

const counts = (photoDone: number, photoTotal: number, videoDone: number, videoTotal: number) => ({
  photos: { total: 0, done: 0, totalBytes: photoTotal, doneBytes: photoDone },
  videos: { total: 0, done: 0, totalSec: videoTotal, doneSec: videoDone },
});

describe('how long an import has left', () => {
  it('goes by the slower of photos and videos', () => {
    // A quarter of the photos and a tenth of the footage in an hour: three more hours of photos, nine of video.
    expect(importSecondsLeft(counts(25, 100, 10, 100), 3600)).toBe(9 * 3600);
    expect(importSecondsLeft(counts(10, 100, 25, 100), 3600)).toBe(9 * 3600);
  });

  it('counts a side that is finished, or was never there, as no time at all', () => {
    expect(importSecondsLeft(counts(100, 100, 50, 100), 3600)).toBe(3600);
    expect(importSecondsLeft(counts(50, 100, 0, 0), 3600)).toBe(3600);
    expect(importSecondsLeft(counts(100, 100, 100, 100), 3600)).toBe(0);
  });

  it('says nothing until there is something to go on', () => {
    expect(importSecondsLeft(counts(25, 100, 10, 100), 60)).toBeNull();
    // The first video is still being encoded.
    expect(importSecondsLeft(counts(25, 100, 0, 100), 3600)).toBeNull();
    expect(importSecondsLeft(counts(0, 100, 10, 100), 3600)).toBeNull();
  });

  it.each([
    [20, '1 minute'],
    [12 * 60, '12 minutes'],
    [3600, '1 hour'],
    [3 * 3600 + 20 * 60, '3 hours 20 minutes'],
    [48 * 3600, '2 days'],
    [53 * 3600 + 10 * 60, '2 days 5 hours'],
  ])('writes %i seconds as "%s"', (seconds, text) => {
    expect(formatTimeLeft(seconds)).toBe(text);
  });
});
