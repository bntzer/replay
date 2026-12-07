import { formatTakenDate, parseTakenAt, type TakenDate } from './dates.ts';
import type { EventsSummaryDoc, ItemKind, MonthsSummaryDoc } from './model.ts';

/**
 * The stream is paged by "bucket": a month (`2009-07`), a year for things
 * dated no more precisely than that (`1997`), a decade (`1990s`) or `undated`.
 */
export const UNDATED_BUCKET = 'undated';
export const BUCKET_PATTERN = /^(?:\d{4}-(?:0[1-9]|1[0-2])|\d{4}|\d{3}0s|undated)$/;

export type StreamOrder = 'newest' | 'oldest';

/** Which items the stream shows. A Live Photo is a photo. */
export type KindFilter = 'all' | ItemKind;

export const matchesKind = (item: { kind: ItemKind }, filter: KindFilter) => filter === 'all' || item.kind === filter;

export function bucketOf(date: TakenDate): string {
  const parts = parseTakenAt(date.takenAt);
  if (!parts) return UNDATED_BUCKET;
  const year = String(parts.year).padStart(4, '0');
  switch (date.datePrecision) {
    case 'day':
    case 'month':
      return `${year}-${String(parts.month).padStart(2, '0')}`;
    case 'year':
      return year;
    case 'decade':
      return `${year}s`;
    default:
      return UNDATED_BUCKET;
  }
}

/** The date a bucket stands for, at the bucket's own precision. */
export function bucketDate(bucket: string): TakenDate {
  if (/^\d{4}-\d{2}$/.test(bucket)) return { takenAt: `${bucket}-01T00:00:00`, datePrecision: 'month' };
  if (/^\d{4}$/.test(bucket)) return { takenAt: `${bucket}-01-01T00:00:00`, datePrecision: 'year' };
  if (/^\d{4}s$/.test(bucket)) return { takenAt: `${bucket.slice(0, 4)}-01-01T00:00:00`, datePrecision: 'decade' };
  return { takenAt: null, datePrecision: 'unknown' };
}

/** "July 2009", "1997", "1990s" or "Undated". */
export const bucketLabel = (bucket: string, locale?: string) => formatTakenDate(bucketDate(bucket), locale);

/** The year a bucket starts in, or null for undated. */
export function bucketYear(bucket: string): number | null {
  return bucket === UNDATED_BUCKET ? null : Number(bucket.slice(0, 4));
}

/**
 * Sorts oldest first. "Some time in the 1990s" comes before 1990, and "some
 * time in 1997" before January 1997. Undated is always last, in either order.
 */
function bucketRank(bucket: string): [number, number, number] {
  if (bucket.endsWith('s')) return [Number(bucket.slice(0, 4)), 0, 0];
  if (bucket.length === 4) return [Number(bucket), 1, 0];
  return [Number(bucket.slice(0, 4)), 2, Number(bucket.slice(5, 7))];
}

export function compareBuckets(a: string, b: string, order: StreamOrder = 'oldest'): number {
  if (a === b) return 0;
  if (a === UNDATED_BUCKET) return 1;
  if (b === UNDATED_BUCKET) return -1;
  const [ra, rb] = [bucketRank(a), bucketRank(b)];
  const difference = ra[0] - rb[0] || ra[1] - rb[1] || ra[2] - rb[2];
  return order === 'oldest' ? difference : -difference;
}

export interface BucketCount {
  bucket: string;
  count: number;
}

/**
 * How many items of one kind a page holds. When the split by kind does not add
 * up to the total (a summary from before it was kept), the total is the best
 * that can be said: the page may hold that many, and is shown until loaded.
 */
function kindCount(summary: MonthsSummaryDoc, bucket: string, total: number, kind: ItemKind): number {
  const photos = summary.photos?.[bucket] ?? 0;
  const videos = summary.videos?.[bucket] ?? 0;
  if (photos + videos !== total) return total;
  return kind === 'photo' ? photos : videos;
}

/** The pages of the stream that have anything on them, or anything of the kind asked for, in display order. */
export function listBuckets(summary: MonthsSummaryDoc | null | undefined, order: StreamOrder, filter: KindFilter = 'all'): BucketCount[] {
  return Object.entries(summary?.buckets ?? {})
    .filter(([bucket, count]) => BUCKET_PATTERN.test(bucket) && typeof count === 'number' && count > 0)
    .map(([bucket, count]) => ({ bucket, count: filter === 'all' ? count : kindCount(summary!, bucket, count, filter) }))
    .filter(({ count }) => count > 0)
    .sort((a, b) => compareBuckets(a.bucket, b.bucket, order));
}

interface Groupable extends TakenDate {
  id: string;
  event: string | null;
}

export interface StreamGroup<T> {
  key: string;
  /** The day the group covers, or the whole bucket for items dated less precisely. */
  date: TakenDate;
  event: string | null;
  items: T[];
}

export function sortItems<T extends Groupable>(items: readonly T[], order: StreamOrder): T[] {
  const direction = order === 'oldest' ? 1 : -1;
  return [...items].sort((a, b) => {
    // `takenAt` has a fixed-width format, so string order is date order.
    const [ta, tb] = [a.takenAt ?? '', b.takenAt ?? ''];
    return (ta < tb ? -1 : ta > tb ? 1 : 0) * direction || a.id.localeCompare(b.id);
  });
}

/** Splits one bucket's items into runs that share a day and an event, the way they are captioned. */
export function groupItems<T extends Groupable>(items: readonly T[], order: StreamOrder): StreamGroup<T>[] {
  const groups = new Map<string, StreamGroup<T>>();
  for (const item of sortItems(items, order)) {
    const day = item.datePrecision === 'day' && item.takenAt ? item.takenAt.slice(0, 10) : '';
    const key = `${day}|${item.event ?? ''}`;
    let group = groups.get(key);
    if (!group) {
      const date: TakenDate = day
        ? { takenAt: `${day}T00:00:00`, datePrecision: 'day' }
        : { takenAt: item.takenAt, datePrecision: item.datePrecision };
      group = { key, date, event: item.event, items: [] };
      groups.set(key, group);
    }
    group.items.push(item);
  }
  return [...groups.values()];
}

export interface EventEntry {
  key: string;
  name: string;
  count: number;
  /** Oldest first. */
  buckets: string[];
}

export function listEvents(summary: EventsSummaryDoc | null | undefined): EventEntry[] {
  const entries: EventEntry[] = [];
  for (const [key, event] of Object.entries(summary?.events ?? {})) {
    if (typeof event?.name !== 'string') continue;
    const buckets = Object.entries(event.buckets ?? {}).filter(
      ([bucket, count]) => BUCKET_PATTERN.test(bucket) && typeof count === 'number' && count > 0,
    );
    const count = buckets.reduce((sum, [, n]) => sum + n, 0);
    if (count === 0) continue;
    entries.push({
      key,
      name: event.name,
      count,
      buckets: buckets.map(([bucket]) => bucket).sort((a, b) => compareBuckets(a, b)),
    });
  }
  return entries;
}

/** "July 2009", or "July 2009 to August 2009" for an event that spans pages. */
export function eventSpanLabel(event: Pick<EventEntry, 'buckets'>, locale?: string): string {
  const first = event.buckets[0];
  const last = event.buckets[event.buckets.length - 1];
  if (!first || !last) return '';
  return first === last ? bucketLabel(first, locale) : `${bucketLabel(first, locale)} to ${bucketLabel(last, locale)}`;
}

const searchWords = (query: string) => query.toLowerCase().split(/\s+/).filter(Boolean);

/**
 * Case-insensitive match of every search word against the event's name and
 * when it happened, so "picnic 2009" works. Newest events first.
 */
export function searchEvents(events: readonly EventEntry[], query: string, locale?: string): EventEntry[] {
  const words = searchWords(query);
  if (words.length === 0) return [];
  return events
    .filter((event) => {
      const when = event.buckets.map((bucket) => bucketLabel(bucket, locale)).join(' ');
      const haystack = `${event.name} ${when}`.toLowerCase();
      return words.every((word) => haystack.includes(word));
    })
    .sort(
      (a, b) =>
        compareBuckets(a.buckets[0] ?? UNDATED_BUCKET, b.buckets[0] ?? UNDATED_BUCKET, 'newest') ||
        a.name.localeCompare(b.name, undefined, { numeric: true }),
    );
}

/** Pages of the stream whose own name matches, so "july 2009" or just "2009" can be jumped to. */
export function searchBuckets(buckets: readonly BucketCount[], query: string, locale?: string): BucketCount[] {
  const words = searchWords(query);
  if (words.length === 0) return [];
  return buckets.filter(({ bucket }) => {
    const haystack = bucketLabel(bucket, locale).toLowerCase();
    return words.every((word) => haystack.includes(word));
  });
}
