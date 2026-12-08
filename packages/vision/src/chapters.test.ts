import { describe, expect, it } from 'vitest';
import type { Chapter } from '@replay/shared';
import { CHAPTER_FRAME, chapterStarts, findCuts, parseStampDate, suggestFromChapters, summariseFrame, type FrameSummary } from './chapters.ts';

const pixels = CHAPTER_FRAME.width * CHAPTER_FRAME.height;

/** A frame of noisy colour around `base`, or one flat colour. */
function frame(base: [number, number, number], noise = 40, seed = 1): FrameSummary {
  const rgb = new Uint8Array(pixels * 3);
  let state = seed;
  for (let i = 0; i < rgb.length; i++) {
    state = (state * 1103515245 + 12345) % 2 ** 31;
    rgb[i] = Math.max(0, Math.min(255, base[i % 3]! + ((state % (2 * noise + 1)) - noise)));
  }
  return summariseFrame(rgb);
}

const run = (base: [number, number, number], count: number, noise = 40) => Array.from({ length: count }, (_, i) => frame(base, noise, i + 1));

describe('summariseFrame', () => {
  it('calls one flat colour blank', () => {
    expect(frame([0, 0, 0], 0).blank).toBe(true);
    expect(frame([20, 40, 200], 2).blank).toBe(true);
    expect(frame([120, 100, 90]).blank).toBe(false);
  });
});

describe('findCuts', () => {
  it('finds a hard cut between two scenes, and nothing within either', () => {
    const frames = [...run([200, 180, 60], 40), ...run([30, 60, 160], 40)];
    expect(findCuts(frames, 2)).toEqual([20]);
  });

  it('finds where the picture comes back after a blank', () => {
    const frames = [...run([200, 180, 60], 20), ...run([0, 0, 0], 4, 0), ...run([200, 180, 60], 20)];
    expect(findCuts(frames, 2)).toEqual([12]);
  });
});

describe('chapterStarts', () => {
  it('drops cuts too close together or to the end', () => {
    expect(chapterStarts([30, 100, 130, 400, 590], 600)).toEqual([0, 100, 400]);
  });

  it('is empty for a single recording', () => {
    expect(chapterStarts([10, 595], 600)).toEqual([]);
  });
});

describe('parseStampDate', () => {
  const now = new Date('2026-01-01');
  it.each([
    ['AM 10:32\nJUL. 4 1995', '1995-07-04T00:00:00', 'day'],
    ['4. JUL. 1995', '1995-07-04T00:00:00', 'day'],
    ['DEC 25 88', '1988-12-25T00:00:00', 'day'],
    ['1995 7 4', '1995-07-04T00:00:00', 'day'],
    ['7/4/95', '1995-07-04T00:00:00', 'day'],
    ['25.12.1990', '1990-12-25T00:00:00', 'day'],
    ['AUG 1993', '1993-08-01T00:00:00', 'month'],
  ])('reads %j', (text, takenAt, datePrecision) => {
    expect(parseStampDate(text, now)).toEqual({ takenAt, datePrecision });
  });

  it('ignores times, nonsense and years to come', () => {
    expect(parseStampDate('PM 12:45', now)).toBeNull();
    expect(parseStampDate('REC ● SP', now)).toBeNull();
    expect(parseStampDate('JUL 4 2031', now)).toBeNull();
  });
});

describe('suggestFromChapters', () => {
  const chapter = (startSec: number, takenAt: string | null): Chapter => ({
    startSec,
    title: '',
    takenAt,
    datePrecision: takenAt ? 'day' : 'unknown',
    dateSource: takenAt ? 'stamp' : null,
    event: null,
  });

  it('suggests the earliest stamp for a tape dated the day it was copied', () => {
    const suggestion = suggestFromChapters({ takenAt: '2021-03-02T00:00:00', datePrecision: 'day' }, [
      chapter(0, null),
      chapter(300, '1995-07-04T00:00:00'),
      chapter(900, '1994-12-25T00:00:00'),
    ]);
    expect(suggestion).toEqual({
      takenAt: '1994-12-25T00:00:00',
      datePrecision: 'day',
      reason: 'The camcorder’s date stamp reads 25 December 1994',
      from: 1994,
      to: 1995,
    });
  });

  it('leaves a date the stamps agree with', () => {
    expect(suggestFromChapters({ takenAt: '1995-01-01T00:00:00', datePrecision: 'day' }, [chapter(0, '1994-12-25T00:00:00'), chapter(60, '1995-07-04T00:00:00')])).toBeNull();
    expect(suggestFromChapters({ takenAt: null, datePrecision: 'unknown' }, [chapter(0, null)])).toBeNull();
  });
});
