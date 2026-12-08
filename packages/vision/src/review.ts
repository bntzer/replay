import type { DatePrecision, DateSuggestion, ItemKind } from '@replay/shared';
import { dot } from './sface.ts';

/** Bits that may differ between the difference hashes of two copies of one picture: a re-save, a resize, a re-scan. */
export const COPY_HAMMING = 3;
/** Photos this close together in time may be one moment taken several times. */
export const BURST_WINDOW_SEC = 120;
/** And they are, when they look this alike. */
export const BURST_COSINE = 0.95;
/** Bands so common they say nothing: the hashes of flat skies and black frames. */
const BAND_MAX = 300;
/** How far ahead a burst is looked for, in a run of photos taken close together. */
const BURST_LOOKAHEAD = 40;

export interface DupeCandidate {
  id: string;
  kind: ItemKind;
  takenAt: string | null;
  datePrecision: DatePrecision;
  width: number;
  height: number;
  durationSec?: number;
  /** Difference hash, 16 hex digits. Null before the quality step has run. */
  dhash: string | null;
  sharpness: number | null;
  /** Faces recognised in it. */
  faces: number;
  bytes: number;
  /** Someone has already said its likenesses are not duplicates. */
  settled: boolean;
  /** Blank or dark, whose hashes match anything else blank or dark. */
  featureless: boolean;
}

export interface DupeGroup {
  itemIds: string[];
  keeper: string;
  reason: 'copy' | 'burst';
}

const POPCOUNT = Array.from({ length: 16 }, (_, n) => (n & 1) + ((n >> 1) & 1) + ((n >> 2) & 1) + ((n >> 3) & 1));

/** Bits that differ between two 16-digit hex hashes. */
export function hamming(a: string, b: string): number {
  let bits = 0;
  for (let i = 0; i < 16; i++) bits += POPCOUNT[parseInt(a[i]!, 16) ^ parseInt(b[i]!, 16)]!;
  return bits;
}

/** Seconds since 1970 for a local date and time, or null when the item has no time of day worth comparing. */
function secondsOf(item: Pick<DupeCandidate, 'takenAt' | 'datePrecision'>): number | null {
  if (!item.takenAt || item.datePrecision !== 'day') return null;
  // Scans and dates typed by hand say midnight, which is not a time.
  if (item.takenAt.endsWith('T00:00:00')) return null;
  const ms = Date.parse(`${item.takenAt}Z`);
  return Number.isFinite(ms) ? ms / 1000 : null;
}

/** Photos that have another within the burst window, whose embeddings `findDuplicates` will want. */
export function burstCandidates(items: readonly DupeCandidate[]): string[] {
  const timed = items
    .filter((item) => item.kind === 'photo')
    .map((item) => ({ id: item.id, at: secondsOf(item) }))
    .filter((entry): entry is { id: string; at: number } => entry.at !== null)
    .sort((a, b) => a.at - b.at);
  const wanted = new Set<string>();
  for (let i = 1; i < timed.length; i++) {
    if (timed[i]!.at - timed[i - 1]!.at <= BURST_WINDOW_SEC) {
      wanted.add(timed[i - 1]!.id);
      wanted.add(timed[i]!.id);
    }
  }
  return [...wanted];
}

/** Which copy is worth keeping: the sharpest and biggest, with the most faces known. */
export function keeperScore(item: Pick<DupeCandidate, 'sharpness' | 'width' | 'height' | 'faces' | 'bytes'>): number {
  const sharp = Math.min(item.sharpness ?? 0, 400) / 400;
  const pixels = Math.log2(Math.max(1, item.width * item.height)) / 24;
  return 2 * sharp + pixels + 0.3 * item.faces + Math.log2(Math.max(1, item.bytes)) / 1000;
}

const aspect = (item: DupeCandidate) => item.width / Math.max(1, item.height);

/**
 * Copies of one picture across the whole library, and bursts of one moment.
 * `embeddingOf` gives the picture embedding of a photo, for telling a burst
 * from photos that only happen to be taken a minute apart.
 */
export function findDuplicates(items: readonly DupeCandidate[], embeddingOf: (id: string) => ArrayLike<number> | undefined): DupeGroup[] {
  const parent = items.map((_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]!]!;
    return i;
  };
  const copyRoots = new Set<number>();
  const edges: Array<[number, number, 'copy' | 'burst']> = [];
  const link = (a: number, b: number, reason: 'copy' | 'burst') => {
    if (items[a]!.settled && items[b]!.settled) return;
    edges.push([a, b, reason]);
  };

  // Copies: two hashes within three bits agree exactly in at least one of four 16-bit bands.
  const bands = new Map<string, number[]>();
  items.forEach((item, i) => {
    if (!item.dhash || item.featureless) return;
    for (let band = 0; band < 4; band++) {
      const key = `${band}:${item.dhash.slice(band * 4, band * 4 + 4)}`;
      const list = bands.get(key);
      if (list) list.push(i);
      else bands.set(key, [i]);
    }
  });
  const seen = new Set<string>();
  for (const members of bands.values()) {
    if (members.length < 2 || members.length > BAND_MAX) continue;
    for (let x = 0; x < members.length; x++) {
      for (let y = x + 1; y < members.length; y++) {
        const [a, b] = [members[x]!, members[y]!];
        const pair = `${a},${b}`;
        if (seen.has(pair)) continue;
        seen.add(pair);
        const [p, q] = [items[a]!, items[b]!];
        if (p.kind !== q.kind || Math.abs(aspect(p) - aspect(q)) > 0.02) continue;
        if (p.kind === 'video' && Math.abs((p.durationSec ?? 0) - (q.durationSec ?? 0)) > 1) continue;
        if (hamming(p.dhash!, q.dhash!) <= COPY_HAMMING) link(a, b, 'copy');
      }
    }
  }

  // Bursts: photos a minute or two apart that look all but the same.
  const timed = items
    .map((item, i) => ({ i, at: item.kind === 'photo' ? secondsOf(item) : null }))
    .filter((entry): entry is { i: number; at: number } => entry.at !== null)
    .sort((a, b) => a.at - b.at);
  for (let x = 0; x < timed.length; x++) {
    const first = embeddingOf(items[timed[x]!.i]!.id);
    if (!first) continue;
    for (let y = x + 1; y < timed.length && y <= x + BURST_LOOKAHEAD && timed[y]!.at - timed[x]!.at <= BURST_WINDOW_SEC; y++) {
      const second = embeddingOf(items[timed[y]!.i]!.id);
      if (second && dot(first, second) >= BURST_COSINE) link(timed[x]!.i, timed[y]!.i, 'burst');
    }
  }

  for (const [a, b] of edges) parent[find(a)] = find(b);
  for (const [a, , reason] of edges) if (reason === 'copy') copyRoots.add(find(a));

  const groups = new Map<number, number[]>();
  for (const [a, b] of edges) {
    const root = find(a);
    const members = groups.get(root) ?? [];
    for (const i of [a, b]) if (!members.includes(i)) members.push(i);
    groups.set(root, members);
  }
  return [...groups].map(([root, members]) => {
    const group = members.map((i) => items[i]!);
    const keeper = group.reduce((best, item) => (keeperScore(item) > keeperScore(best) ? item : best));
    return { itemIds: group.map((item) => item.id).sort(), keeper: keeper.id, reason: copyRoots.has(root) ? 'copy' : 'burst' };
  });
}

export interface DatedFace {
  personId: string;
  itemId: string;
  year: number;
  embedding: ArrayLike<number>;
}

export interface FaceYears {
  /** Most faces like these were seen from `from` to `to`, most often in `year`. */
  from: number;
  to: number;
  year: number;
  /** Faces in the item that had enough dated likenesses to go by. */
  votes: number;
}

/** Each face is compared with this many of its person's dated faces, the most alike first. */
const NEAREST_DATED = 7;
/** A face needs at least this many dated faces of its person to say anything. */
const MIN_DATED = 5;

/**
 * When the faces in an item were most likely seen. A child's face changes
 * from year to year, so the most alike dated faces of the same person come
 * from about the same time. Faces in the item itself are not counted.
 */
export function estimateYears(itemId: string, faces: ReadonlyArray<{ personId: string; embedding: ArrayLike<number> }>, dated: ReadonlyMap<string, readonly DatedFace[]>): FaceYears | null {
  const years: number[] = [];
  let votes = 0;
  for (const face of faces) {
    const others = (dated.get(face.personId) ?? []).filter((other) => other.itemId !== itemId);
    if (others.length < MIN_DATED) continue;
    const nearest = others
      .map((other) => ({ year: other.year, similarity: dot(face.embedding, other.embedding) }))
      .sort((a, b) => b.similarity - a.similarity)
      .slice(0, NEAREST_DATED);
    years.push(...nearest.map((entry) => entry.year));
    votes++;
  }
  if (votes === 0) return null;
  years.sort((a, b) => a - b);
  const at = (fraction: number) => years[Math.min(years.length - 1, Math.floor(fraction * years.length))]!;
  return { from: at(0.2), to: at(0.8), year: at(0.5), votes };
}

/**
 * For an undated item with no faces to go by: the decade the cloud model
 * guessed from the picture itself (film, colours, clothes, cars).
 */
export function suggestFromLook(item: { datePrecision: DatePrecision }, decade: number | null | undefined, now = new Date()): DateSuggestion | null {
  if (item.datePrecision !== 'unknown' || typeof decade !== 'number' || decade % 10 !== 0) return null;
  if (decade < 1850 || decade > now.getFullYear()) return null;
  return { takenAt: `${decade}-01-01T00:00:00`, datePrecision: 'decade', reason: `Looks like the ${decade}s, from the picture itself`, from: decade, to: decade + 9 };
}

/** Wider than this, faces say too little about the year to suggest one. */
const MAX_SPAN = 8;
/** A dated item is suspect when its faces say a time this many years away. */
const CONFLICT_YEARS = 3;

/**
 * A better date for an item, from the years its faces were seen in, and
 * whether its own date looks wrong. `born` holds the birth years of the people
 * in it, and `names` their names, for the reason given.
 */
export function suggestDate(
  item: { takenAt: string | null; datePrecision: DatePrecision },
  estimate: FaceYears | null,
  people: ReadonlyArray<{ name: string; born: number | null }>,
): { suggestion: DateSuggestion | null; suspect: boolean } {
  const own = item.takenAt && item.datePrecision !== 'unknown' ? Number(item.takenAt.slice(0, 4)) : null;
  const named = people.map((person) => person.name).filter(Boolean);
  const who = named.length === 0 ? 'the faces' : named.length === 1 ? named[0]! : `${named.slice(0, -1).join(', ')} and ${named.at(-1)}`;
  const looks = (span: string) => `${who} ${named.length === 1 ? 'looks' : 'look'} as in photos from ${span}`;
  const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

  let suggestion: DateSuggestion | null = null;
  let likeness = '';
  if (estimate && estimate.to - estimate.from <= MAX_SPAN) {
    const precise = estimate.to - estimate.from <= 3;
    const decade = Math.floor(estimate.from / 10) * 10;
    if (precise || decade === Math.floor(estimate.to / 10) * 10) {
      likeness = looks(estimate.from === estimate.to ? String(estimate.from) : `${estimate.from} to ${estimate.to}`);
      suggestion = {
        takenAt: `${precise ? estimate.year : decade}-01-01T00:00:00`,
        datePrecision: precise ? 'year' : 'decade',
        reason: capital(likeness),
        from: estimate.from,
        to: estimate.to,
      };
    }
  }
  const strong = estimate !== null && estimate.votes >= 2;

  if (own === null) return { suggestion, suspect: false };

  if (item.datePrecision === 'decade') {
    // A year within the decade is a sharper date; a different decade is a wrong one.
    if (!suggestion || !estimate) return { suggestion: null, suspect: false };
    if (estimate.to < own || estimate.from > own + 9) return { suggestion: { ...suggestion, reason: `Dated the ${own}s, but ${likeness}` }, suspect: strong };
    return { suggestion: suggestion.datePrecision === 'year' ? suggestion : null, suspect: false };
  }

  const unborn = people.find((person) => person.born !== null && person.born > own);
  if (unborn) {
    const reason = `Dated ${own}, before ${unborn.name} was born in ${unborn.born}`;
    return { suggestion: suggestion ? { ...suggestion, reason: `${reason}. ${suggestion.reason}` } : null, suspect: true };
  }
  if (estimate && strong && (own < estimate.from - CONFLICT_YEARS || own > estimate.to + CONFLICT_YEARS)) {
    return { suggestion: suggestion ? { ...suggestion, reason: `Dated ${own}, but ${likeness}` } : null, suspect: true };
  }
  return { suggestion: null, suspect: false };
}
