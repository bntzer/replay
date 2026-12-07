import { describe, expect, it } from 'vitest';
import {
  INVITE_CODE_PATTERN,
  LIBRARY_ID_PATTERN,
  UNDATED,
  UPLOAD_ID_PATTERN,
  bucketLabel,
  bucketOf,
  canAdminister,
  compareBuckets,
  contentTypeOf,
  eventKey,
  eventSpanLabel,
  formatBytes,
  formatDateInput,
  formatDuration,
  formatTakenDate,
  formatTakenTime,
  generateInviteCode,
  generateLibraryId,
  generateUploadId,
  groupItems,
  isResumable,
  isValidTakenDate,
  listBuckets,
  listEvents,
  matchesKind,
  makeDate,
  makeDecade,
  mediaKindOf,
  mediaUrl,
  originalKey,
  parseDateInput,
  roleIn,
  searchBuckets,
  searchEvents,
  thumbKey,
  uploadLiveOf,
  type DatePrecision,
} from './index.ts';

describe('dates', () => {
  it('pads missing parts and records the precision', () => {
    expect(parseDateInput('1994')).toEqual({ takenAt: '1994-01-01T00:00:00', datePrecision: 'year' });
    expect(parseDateInput('1994-6')).toEqual({ takenAt: '1994-06-01T00:00:00', datePrecision: 'month' });
    expect(parseDateInput('1994-06-12')).toEqual({ takenAt: '1994-06-12T00:00:00', datePrecision: 'day' });
    expect(parseDateInput('2012-07-04T23:30')).toEqual({ takenAt: '2012-07-04T23:30:00', datePrecision: 'day' });
    expect(parseDateInput('1990s')).toEqual({ takenAt: '1990-01-01T00:00:00', datePrecision: 'decade' });
  });

  it('rejects impossible dates', () => {
    expect(parseDateInput('1994-02-30')).toBeNull();
    expect(parseDateInput('1994-13')).toBeNull();
    expect(parseDateInput('94')).toBeNull();
    expect(parseDateInput('1995s')).toBeNull();
    expect(makeDate(2024, 2, 29)).not.toBeNull();
    expect(makeDate(2023, 2, 29)).toBeNull();
    expect(makeDecade(1994)).toBeNull();
  });

  it('formats to the stored precision without shifting across timezones', () => {
    expect(formatTakenDate({ takenAt: '1994-12-25T23:59:59', datePrecision: 'day' }, 'en-US')).toBe('December 25, 1994');
    expect(formatTakenDate({ takenAt: '1994-06-01T00:00:00', datePrecision: 'month' }, 'en-US')).toBe('June 1994');
    expect(formatTakenDate({ takenAt: '1994-01-01T00:00:00', datePrecision: 'year' }, 'en-US')).toBe('1994');
    expect(formatTakenDate({ takenAt: '1990-01-01T00:00:00', datePrecision: 'decade' }, 'en-US')).toBe('1990s');
    expect(formatTakenDate(UNDATED)).toBe('Undated');
    expect(formatTakenTime({ takenAt: '1994-12-25T15:45:10', datePrecision: 'day' }, 'en-US')).toBe('3:45 PM');
    expect(formatTakenTime({ takenAt: '1994-12-25T00:00:00', datePrecision: 'day' }, 'en-US')).toBeNull();
  });

  it('round-trips through the edit box', () => {
    for (const input of ['1990s', '1994', '1994-06', '1994-06-12', '1994-06-12 23:30', '1994-06-12 23:30:07']) {
      expect(formatDateInput(parseDateInput(input)!)).toBe(input);
    }
    expect(formatDateInput(UNDATED)).toBe('');
  });

  it('knows a consistent stored date from an inconsistent one', () => {
    expect(isValidTakenDate(UNDATED)).toBe(true);
    expect(isValidTakenDate({ takenAt: '1994-06-12T10:00:00', datePrecision: 'day' })).toBe(true);
    expect(isValidTakenDate({ takenAt: '1990-01-01T00:00:00', datePrecision: 'decade' })).toBe(true);
    expect(isValidTakenDate({ takenAt: '1994-01-01T00:00:00', datePrecision: 'decade' })).toBe(false);
    expect(isValidTakenDate({ takenAt: null, datePrecision: 'day' })).toBe(false);
    expect(isValidTakenDate({ takenAt: '1994-06-12T10:00:00', datePrecision: 'unknown' })).toBe(false);
    expect(isValidTakenDate({ takenAt: '1994-02-31T10:00:00', datePrecision: 'day' })).toBe(false);
    expect(isValidTakenDate({ takenAt: 'yesterday', datePrecision: 'day' })).toBe(false);
  });

  it('formats durations and sizes', () => {
    expect(formatDuration(245)).toBe('4:05');
    expect(formatDuration(3723)).toBe('1:02:03');
    expect(formatBytes(512)).toBe('512 bytes');
    expect(formatBytes(1_500_000)).toBe('1.5 MB');
    expect(formatBytes(340_000_000)).toBe('340 MB');
  });
});

const item = (id: string, takenAt: string | null, datePrecision: DatePrecision, event: string | null = null) => ({
  id,
  takenAt,
  datePrecision,
  event,
});

describe('stream', () => {
  it('files each item on the page for its precision', () => {
    expect(bucketOf({ takenAt: '2009-07-04T12:00:00', datePrecision: 'day' })).toBe('2009-07');
    expect(bucketOf({ takenAt: '2009-07-01T00:00:00', datePrecision: 'month' })).toBe('2009-07');
    expect(bucketOf({ takenAt: '1997-01-01T00:00:00', datePrecision: 'year' })).toBe('1997');
    expect(bucketOf({ takenAt: '1990-01-01T00:00:00', datePrecision: 'decade' })).toBe('1990s');
    expect(bucketOf(UNDATED)).toBe('undated');
  });

  it('labels pages', () => {
    expect(bucketLabel('2009-07', 'en-US')).toBe('July 2009');
    expect(bucketLabel('1997', 'en-US')).toBe('1997');
    expect(bucketLabel('1990s', 'en-US')).toBe('1990s');
    expect(bucketLabel('undated', 'en-US')).toBe('Undated');
  });

  it('orders vaguer dates ahead of the precise ones they contain, and undated last', () => {
    const buckets = ['undated', '1990-03', '1997', '1990s', '1997-01', '1990', '2009-07'];
    expect([...buckets].sort((a, b) => compareBuckets(a, b, 'oldest'))).toEqual([
      '1990s', '1990', '1990-03', '1997', '1997-01', '2009-07', 'undated',
    ]);
    expect([...buckets].sort((a, b) => compareBuckets(a, b, 'newest'))).toEqual([
      '2009-07', '1997-01', '1997', '1990-03', '1990', '1990s', 'undated',
    ]);
  });

  it('lists only pages that hold something', () => {
    const summary = { buckets: { '2009-07': 3, '2009-08': 0, '1997': 2, nonsense: 4, undated: 1 } };
    expect(listBuckets(summary, 'newest')).toEqual([
      { bucket: '2009-07', count: 3 },
      { bucket: '1997', count: 2 },
      { bucket: 'undated', count: 1 },
    ]);
    expect(listBuckets(null, 'newest')).toEqual([]);
  });

  it('lists only pages that hold something of the kind asked for', () => {
    const summary = {
      buckets: { '2009-07': 3, '2009-08': 2, '1997': 1 },
      photos: { '2009-07': 2, '2009-08': 2, '1997': 0 },
      videos: { '2009-07': 1, '2009-08': 0, '1997': 1 },
    };
    expect(listBuckets(summary, 'newest', 'photo')).toEqual([
      { bucket: '2009-08', count: 2 },
      { bucket: '2009-07', count: 2 },
    ]);
    expect(listBuckets(summary, 'newest', 'video')).toEqual([
      { bucket: '2009-07', count: 1 },
      { bucket: '1997', count: 1 },
    ]);
    expect(listBuckets(summary, 'newest', 'all')).toEqual(listBuckets(summary, 'newest'));
  });

  it('falls back to the whole count for a page whose split by kind does not add up', () => {
    // From before the split was kept, then one video added on a new page.
    const summary = { buckets: { '2009-07': 5, '2009-08': 1 }, videos: { '2009-08': 1 } };
    expect(listBuckets(summary, 'newest', 'photo')).toEqual([{ bucket: '2009-07', count: 5 }]);
    expect(listBuckets(summary, 'newest', 'video')).toEqual([
      { bucket: '2009-08', count: 1 },
      { bucket: '2009-07', count: 5 },
    ]);
  });

  it('filters items by kind', () => {
    expect(matchesKind({ kind: 'photo' }, 'photo')).toBe(true);
    expect(matchesKind({ kind: 'photo' }, 'video')).toBe(false);
    expect(matchesKind({ kind: 'video' }, 'all')).toBe(true);
  });

  it('groups a page by day and event', () => {
    const groups = groupItems(
      [
        item('c', '2009-07-04T18:00:00', 'day', 'Fourth of July'),
        item('a', '2009-07-04T09:00:00', 'day', 'Fourth of July'),
        item('b', '2009-07-04T12:00:00', 'day', null),
        item('d', '2009-07-12T10:00:00', 'day', 'Picnic'),
        item('e', '2009-07-01T00:00:00', 'month', 'Picnic'),
      ],
      'oldest',
    );
    expect(groups.map((group) => [group.key, group.items.map((i) => i.id)])).toEqual([
      ['|Picnic', ['e']],
      ['2009-07-04|Fourth of July', ['a', 'c']],
      ['2009-07-04|', ['b']],
      ['2009-07-12|Picnic', ['d']],
    ]);
    expect(groups[0]!.date).toEqual({ takenAt: '2009-07-01T00:00:00', datePrecision: 'month' });
    expect(groups[1]!.date).toEqual({ takenAt: '2009-07-04T00:00:00', datePrecision: 'day' });

    const newest = groupItems([item('a', '2009-07-04T09:00:00', 'day'), item('b', '2009-07-05T09:00:00', 'day')], 'newest');
    expect(newest.map((group) => group.key)).toEqual(['2009-07-05|', '2009-07-04|']);
  });

  it('searches event names and when they happened', () => {
    const events = listEvents({
      events: {
        a: { name: 'Addie school picnic', buckets: { '2009-05': 40 } },
        b: { name: '4th of July weekend 09', buckets: { '2009-07': 120, '2009-06': 2 } },
        c: { name: 'Christmas', buckets: { '2010-12': 80 } },
        d: { name: 'Emptied out', buckets: { '2010-12': 0 } },
      },
    });
    expect(events).toHaveLength(3);
    expect(searchEvents(events, 'PICNIC', 'en-US').map((event) => event.name)).toEqual(['Addie school picnic']);
    expect(searchEvents(events, '2009', 'en-US').map((event) => event.name)).toEqual([
      '4th of July weekend 09',
      'Addie school picnic',
    ]);
    expect(searchEvents(events, 'christmas 2010', 'en-US')).toHaveLength(1);
    expect(searchEvents(events, 'christmas 2009', 'en-US')).toHaveLength(0);
    expect(searchEvents(events, '  ', 'en-US')).toHaveLength(0);

    const july = events.find((event) => event.name.startsWith('4th'))!;
    expect(july.count).toBe(122);
    expect(eventSpanLabel(july, 'en-US')).toBe('June 2009 to July 2009');
  });

  it('finds pages by name', () => {
    const buckets = listBuckets({ buckets: { '2009-07': 3, '2009-08': 5, '2010-07': 1, '1990s': 2 } }, 'newest');
    expect(searchBuckets(buckets, 'july', 'en-US').map((b) => b.bucket)).toEqual(['2010-07', '2009-07']);
    expect(searchBuckets(buckets, 'july 2009', 'en-US').map((b) => b.bucket)).toEqual(['2009-07']);
    expect(searchBuckets(buckets, '1990s', 'en-US').map((b) => b.bucket)).toEqual(['1990s']);
  });

  it('gives event names stable, path-safe keys', () => {
    expect(eventKey('Addie school picnic')).toBe(eventKey('  addie SCHOOL picnic '));
    expect(eventKey('Addie school picnic')).not.toBe(eventKey('Addie school picnic 2'));
    expect(eventKey("Steve's 40th. /Big one/")).toMatch(/^e[0-9a-f]{16}$/);
  });
});

describe('roles', () => {
  it('reads the role for one library only', () => {
    const claims = { libs: { familyaaaa: 'owner', familybbbb: 'member' } } as const;
    expect(roleIn(claims, 'familyaaaa')).toBe('owner');
    expect(roleIn(claims, 'familybbbb')).toBe('member');
    expect(roleIn(claims, 'familycccc')).toBeNull();
    expect(roleIn({}, 'familyaaaa')).toBeNull();
    expect(roleIn(null, 'familyaaaa')).toBeNull();
    // Names that exist on every object must not read as membership.
    expect(roleIn(claims, 'constructor')).toBeNull();
    expect(roleIn({ libs: { familyaaaa: 'emperor' as never } }, 'familyaaaa')).toBeNull();
  });

  it('lets owners and admins administer', () => {
    expect(canAdminister('owner')).toBe(true);
    expect(canAdminister('admin')).toBe(true);
    expect(canAdminister('member')).toBe(false);
    expect(canAdminister(null)).toBe(false);
  });
});

describe('media', () => {
  it('tells photos from videos by name', () => {
    expect(mediaKindOf('IMG_0001.HEIC')).toBe('photo');
    expect(mediaKindOf('scan 12.jpeg')).toBe('photo');
    expect(mediaKindOf('clip.MOV')).toBe('video');
    expect(mediaKindOf('notes.pdf')).toBeNull();
    expect(mediaKindOf('.jpg')).toBeNull();
    expect(mediaKindOf('noextension')).toBeNull();
    expect(contentTypeOf('IMG_0001.HEIC')).toBe('image/heic');
    expect(contentTypeOf('clip.mov')).toBe('video/quicktime');
  });

  it('builds storage keys under the library', () => {
    expect(thumbKey('familyaaaa', '0123456789abcdef')).toBe('l/familyaaaa/i/0123456789abcdef/thumb.jpg');
    expect(originalKey('familyaaaa', '0123456789abcdef', 'Grandma & me (1).HEIC')).toBe(
      'l/familyaaaa/o/0123456789abcdef/original.heic',
    );
    expect(originalKey('familyaaaa', '0123456789abcdef', 'noextension')).toBe('l/familyaaaa/o/0123456789abcdef/original');
  });

  it('puts the token in the path', () => {
    expect(mediaUrl('https://media.example/', 'tok', 'l/a/i/b/master.m3u8')).toBe(
      'https://media.example/t/tok/l/a/i/b/master.m3u8',
    );
  });

  it('offers to resume only partway through', () => {
    expect(isResumable({ positionSec: 5, durationSec: 100 })).toBe(false);
    expect(isResumable({ positionSec: 50, durationSec: 100 })).toBe(true);
    expect(isResumable({ positionSec: 97, durationSec: 100 })).toBe(false);
  });
});

describe('identifiers', () => {
  it('generates IDs that match their patterns', () => {
    const codes = new Set(Array.from({ length: 50 }, generateInviteCode));
    expect(codes.size).toBe(50);
    for (const code of codes) expect(code).toMatch(INVITE_CODE_PATTERN);
    expect(generateLibraryId()).toMatch(LIBRARY_ID_PATTERN);
    expect(generateUploadId()).toMatch(UPLOAD_ID_PATTERN);
  });

  it('reads the clip of a Live Photo from an upload only when it is well formed', () => {
    const still = 'abcdefghijkmnopqrstu';
    const live = { uploadId: 'bcdefghijkmnopqrstuv', fileName: 'IMG_0001.MOV', bytes: 3_000_000 };
    expect(uploadLiveOf({ live }, still)).toEqual(live);
    // Only what is expected is passed on.
    expect(uploadLiveOf({ live: { ...live, key: 'l/other/o/x' } as never }, still)).toEqual(live);

    expect(uploadLiveOf({}, still)).toBeNull();
    expect(uploadLiveOf({ live: null }, still)).toBeNull();
    const bad: unknown[] = [
      'IMG_0001.MOV',
      [],
      {},
      { ...live, uploadId: still },
      { ...live, uploadId: 'short' },
      { ...live, uploadId: '../../../o/0123456789' },
      { ...live, uploadId: 42 },
      { ...live, fileName: '' },
      { ...live, fileName: 'x'.repeat(256) },
      { ...live, fileName: null },
      { ...live, bytes: 0 },
      { ...live, bytes: -5 },
      { ...live, bytes: 1.5 },
      { ...live, bytes: '3000000' },
      { ...live, bytes: Number.POSITIVE_INFINITY },
    ];
    for (const value of bad) expect(uploadLiveOf({ live: value as never }, still), JSON.stringify(value)).toBeNull();
  });
});
