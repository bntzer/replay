import { describe, expect, it } from 'vitest';
import { estimateYears, findDuplicates, hamming, suggestDate, suggestFromLook, type DatedFace, type DupeCandidate } from './review.ts';
import { normalize } from './sface.ts';

const item = (id: string, overrides: Partial<DupeCandidate> = {}): DupeCandidate => ({
  id,
  kind: 'photo',
  takenAt: '2012-07-04T10:00:00',
  datePrecision: 'day',
  width: 4000,
  height: 3000,
  dhash: null,
  sharpness: 100,
  faces: 0,
  bytes: 2_000_000,
  settled: false,
  featureless: false,
  ...overrides,
});

const unit = (...values: number[]) => normalize(Float32Array.from({ length: 8 }, (_, i) => values[i] ?? 0));

describe('findDuplicates', () => {
  it('counts the bits two hashes differ by', () => {
    expect(hamming('0000000000000000', '0000000000000000')).toBe(0);
    expect(hamming('0000000000000000', '000000000000000f')).toBe(4);
    expect(hamming('ffffffffffffffff', '0000000000000000')).toBe(64);
  });

  it('finds copies anywhere in the library and keeps the sharpest, biggest one', () => {
    const groups = findDuplicates(
      [
        item('a', { dhash: '0123456789abcdef', takenAt: '2001-01-01T00:00:00', width: 1000, height: 750 }),
        item('b', { dhash: '0123456789abcdee', takenAt: '2015-05-05T09:00:00' }),
        // Same hash, but a different shape: a crop, not a copy.
        item('c', { dhash: '0123456789abcdef', width: 3000, height: 3000 }),
        // A video is never a copy of a photo.
        item('d', { dhash: '0123456789abcdef', kind: 'video', width: 1000, height: 750 }),
        // Blank pictures all hash alike.
        item('e', { dhash: '0000000000000000', featureless: true }),
        item('f', { dhash: '0000000000000000', featureless: true }),
      ],
      () => undefined,
    );
    expect(groups).toEqual([{ itemIds: ['a', 'b'], keeper: 'b', reason: 'copy' }]);
  });

  it('finds bursts: photos a minute apart that look all but the same', () => {
    const look = unit(1, 0.1);
    const embeddings = new Map([
      ['a', look],
      ['b', unit(1, 0.12)],
      ['c', unit(0, 1)],
      ['d', look],
      ['e', look],
    ]);
    const groups = findDuplicates(
      [
        item('a', { takenAt: '2012-07-04T10:00:00', sharpness: 50 }),
        item('b', { takenAt: '2012-07-04T10:00:20', sharpness: 300, faces: 2 }),
        // Same minute, different picture.
        item('c', { takenAt: '2012-07-04T10:00:30' }),
        // Same picture, an hour later.
        item('d', { takenAt: '2012-07-04T11:00:00' }),
        // A scan's midnight is not a time.
        item('e', { takenAt: '2012-07-04T00:00:00' }),
      ],
      (id) => embeddings.get(id),
    );
    expect(groups).toEqual([{ itemIds: ['a', 'b'], keeper: 'b', reason: 'burst' }]);
  });

  it('leaves alone likenesses someone has already kept', () => {
    const dhash = '0123456789abcdef';
    expect(findDuplicates([item('a', { dhash, settled: true }), item('b', { dhash, settled: true })], () => undefined)).toEqual([]);
    // A new copy of them brings them back.
    expect(findDuplicates([item('a', { dhash, settled: true }), item('b', { dhash, settled: true }), item('c', { dhash })], () => undefined)[0]!.itemIds).toEqual(['a', 'b', 'c']);
  });
});

describe('dates from faces', () => {
  // Erin's face drifts along one axis as she grows: one step a year.
  const erinAt = (year: number) => unit(Math.cos((year - 2000) * 0.1), Math.sin((year - 2000) * 0.1));
  const dated = new Map<string, DatedFace[]>([
    ['erin', Array.from({ length: 13 }, (_, n) => ({ personId: 'erin', itemId: `i${n}`, year: 2000 + n, embedding: erinAt(2000 + n) }))],
  ]);

  it('says when the faces in a photo were most likely seen', () => {
    const estimate = estimateYears('x', [{ personId: 'erin', embedding: erinAt(2006) }], dated);
    expect(estimate).toMatchObject({ votes: 1, year: 2006 });
    expect(estimate!.from).toBeGreaterThanOrEqual(2004);
    expect(estimate!.to).toBeLessThanOrEqual(2008);
    expect(estimateYears('x', [{ personId: 'nobody', embedding: erinAt(2006) }], dated)).toBeNull();
  });

  it('offers a date for an undated photo, and flags a date that cannot be right', () => {
    const people = [{ name: 'Erin', born: 2000 }];
    const estimate = { from: 2005, to: 2007, year: 2006, votes: 2 };
    expect(suggestDate({ takenAt: null, datePrecision: 'unknown' }, estimate, people)).toEqual({
      suggestion: { takenAt: '2006-01-01T00:00:00', datePrecision: 'year', reason: 'Erin looks as in photos from 2005 to 2007', from: 2005, to: 2007 },
      suspect: false,
    });
    // A scan dated the day it was scanned.
    expect(suggestDate({ takenAt: '2019-03-02T00:00:00', datePrecision: 'day' }, estimate, people)).toMatchObject({
      suggestion: { takenAt: '2006-01-01T00:00:00', reason: 'Dated 2019, but Erin looks as in photos from 2005 to 2007' },
      suspect: true,
    });
    // Close enough: nothing to say.
    expect(suggestDate({ takenAt: '2008-03-02T10:00:00', datePrecision: 'day' }, estimate, people)).toEqual({ suggestion: null, suspect: false });
    // One face is not enough to call a date wrong.
    expect(suggestDate({ takenAt: '2019-03-02T00:00:00', datePrecision: 'day' }, { ...estimate, votes: 1 }, people).suspect).toBe(false);
    // Before she was born.
    expect(suggestDate({ takenAt: '1998-03-02T10:00:00', datePrecision: 'day' }, null, people)).toEqual({ suggestion: null, suspect: true });
  });

  it('sharpens a decade, and says nothing when the faces span too long', () => {
    const people = [{ name: 'Erin', born: null }, { name: 'Dad', born: null }];
    expect(suggestDate({ takenAt: '2000-01-01T00:00:00', datePrecision: 'decade' }, { from: 2005, to: 2007, year: 2006, votes: 2 }, people).suggestion).toMatchObject({
      datePrecision: 'year',
      reason: 'Erin and Dad look as in photos from 2005 to 2007',
    });
    expect(suggestDate({ takenAt: null, datePrecision: 'unknown' }, { from: 1995, to: 2012, year: 2004, votes: 3 }, people).suggestion).toBeNull();
    expect(suggestDate({ takenAt: null, datePrecision: 'unknown' }, { from: 2002, to: 2008, year: 2004, votes: 3 }, people).suggestion).toMatchObject({ takenAt: '2000-01-01T00:00:00', datePrecision: 'decade' });
  });
});

describe('dates from the look of a picture', () => {
  it('offers the decade the cloud model guessed, only for undated items and only a sensible decade', () => {
    const now = new Date('2026-12-08T00:00:00');
    expect(suggestFromLook({ datePrecision: 'unknown' }, 1980, now)).toMatchObject({ takenAt: '1980-01-01T00:00:00', datePrecision: 'decade', reason: 'Looks like the 1980s, from the picture itself' });
    expect(suggestFromLook({ datePrecision: 'day' }, 1980, now)).toBeNull();
    expect(suggestFromLook({ datePrecision: 'unknown' }, null, now)).toBeNull();
    expect(suggestFromLook({ datePrecision: 'unknown' }, 1985, now)).toBeNull();
    expect(suggestFromLook({ datePrecision: 'unknown' }, 2030, now)).toBeNull();
    expect(suggestFromLook({ datePrecision: 'unknown' }, 1700, now)).toBeNull();
  });
});
