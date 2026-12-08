import { CHAPTERS_MAX, makeDate, type Chapter, type DatePrecision, type DateSuggestion, type TakenDate } from '@replay/shared';

/** Frames a second looked at to find where each recording on a tape starts. */
export const CHAPTER_FPS = 2;
/** The size those frames are shrunk to: enough to see a cut, small enough to read a whole tape. */
export const CHAPTER_FRAME = { width: 64, height: 48 } as const;
/** Shorter videos are taken to be one recording. */
export const CHAPTERS_MIN_VIDEO_SEC = 5 * 60;
/** A recording shorter than this joins the one before. */
export const CHAPTER_MIN_SEC = 60;

const BINS_PER_CHANNEL = 4;
/** Half the summed difference between colour histograms, 0 to 1, for consecutive frames to count as a cut... */
const CUT_DISTANCE = 0.4;
/** ...and this many times the usual difference around it, so a fast pan is not one. */
const CUT_CONTRAST = 3;
const CUT_NEIGHBOURS = 8;
/** Luminance spread below which a frame is one flat colour: black, or a camcorder's blue screen. */
const BLANK_SPREAD = 8;

export interface FrameSummary {
  histogram: Float32Array;
  blank: boolean;
}

/** A colour histogram and whether the frame is blank, from packed RGB. */
export function summariseFrame(rgb: Uint8Array): FrameSummary {
  const histogram = new Float32Array(BINS_PER_CHANNEL ** 3);
  const shift = 8 - Math.log2(BINS_PER_CHANNEL);
  const pixels = Math.floor(rgb.length / 3);
  let sum = 0;
  let squares = 0;
  for (let i = 0; i < pixels * 3; i += 3) {
    const [r, g, b] = [rgb[i]!, rgb[i + 1]!, rgb[i + 2]!];
    histogram[((r >> shift) * BINS_PER_CHANNEL + (g >> shift)) * BINS_PER_CHANNEL + (b >> shift)]! += 1;
    const luma = 0.299 * r + 0.587 * g + 0.114 * b;
    sum += luma;
    squares += luma * luma;
  }
  for (let i = 0; i < histogram.length; i++) histogram[i]! /= Math.max(1, pixels);
  const mean = sum / Math.max(1, pixels);
  const spread = Math.sqrt(Math.max(0, squares / Math.max(1, pixels) - mean * mean));
  return { histogram, blank: spread < BLANK_SPREAD };
}

function distance(a: Float32Array, b: Float32Array): number {
  let total = 0;
  for (let i = 0; i < a.length; i++) total += Math.abs(a[i]! - b[i]!);
  return total / 2;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
}

/**
 * Seconds where the picture changes all at once, or comes back after a blank:
 * where a camcorder stopped and started recording again.
 */
export function findCuts(frames: readonly FrameSummary[], fps = CHAPTER_FPS): number[] {
  const differences = frames.map((frame, i) => (i === 0 ? 0 : distance(frame.histogram, frames[i - 1]!.histogram)));
  const cuts: number[] = [];
  for (let i = 1; i < frames.length; i++) {
    if (frames[i]!.blank) continue;
    if (frames[i - 1]!.blank) {
      cuts.push(i / fps);
      continue;
    }
    const difference = differences[i]!;
    if (difference < CUT_DISTANCE) continue;
    const around = [...differences.slice(Math.max(1, i - CUT_NEIGHBOURS), i), ...differences.slice(i + 1, i + 1 + CUT_NEIGHBOURS)];
    if (difference >= CUT_CONTRAST * Math.max(median(around), 0.02)) cuts.push(i / fps);
  }
  return cuts;
}

/** Where each chapter starts, from the cuts. Empty when the whole video is one. */
export function chapterStarts(cuts: readonly number[], durationSec: number): number[] {
  const starts = [0];
  for (const cut of [...cuts].sort((a, b) => a - b)) {
    if (cut - starts.at(-1)! < CHAPTER_MIN_SEC || durationSec - cut < CHAPTER_MIN_SEC / 2) continue;
    starts.push(Math.round(cut * 10) / 10);
    if (starts.length === CHAPTERS_MAX) break;
  }
  return starts.length > 1 ? starts : [];
}

const MONTH_NAMES = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const MONTH = `(${MONTH_NAMES.join('|')})[A-Z]*\\.?`;
const SEP = '\\s*[./\\-\\s]\\s*';

function fullYear(text: string, now: Date): number | null {
  let year = Number(text);
  if (text.length === 2) year += year >= 70 ? 1900 : 2000;
  return year >= 1970 && year <= now.getFullYear() ? year : null;
}

/**
 * The date in a camcorder's stamp, as read off the picture: "JUL 4 1995",
 * "4. JUL. 1995", "1995 7 4", "7/4/95". Numbers that could be either way
 * round are read month first, as American camcorders print them.
 */
export function parseStampDate(text: string, now = new Date()): TakenDate | null {
  const upper = text.toUpperCase().replace(/[’']/g, ' ');
  const candidates: Array<() => TakenDate | null> = [
    () => {
      const m = new RegExp(`\\b${MONTH}\\s*(\\d{1,2})[.,]?\\s+(\\d{4}|\\d{2})\\b`).exec(upper);
      const year = m && fullYear(m[3]!, now);
      return m && year ? makeDate(year, MONTH_NAMES.indexOf(m[1]!) + 1, Number(m[2])) : null;
    },
    () => {
      const m = new RegExp(`\\b(\\d{1,2})\\.?\\s*${MONTH}\\s*(\\d{4}|\\d{2})\\b`).exec(upper);
      const year = m && fullYear(m[3]!, now);
      return m && year ? makeDate(year, MONTH_NAMES.indexOf(m[2]!) + 1, Number(m[1])) : null;
    },
    () => {
      const m = new RegExp(`\\b${MONTH}\\s+(\\d{4})\\b`).exec(upper);
      const year = m && fullYear(m[2]!, now);
      return m && year ? makeDate(year, MONTH_NAMES.indexOf(m[1]!) + 1) : null;
    },
    () => {
      const m = new RegExp(`\\b((?:19|20)\\d{2})${SEP}(\\d{1,2})${SEP}(\\d{1,2})\\b`).exec(upper);
      const year = m && fullYear(m[1]!, now);
      return m && year ? makeDate(year, Number(m[2]), Number(m[3])) : null;
    },
    () => {
      const m = new RegExp(`\\b(\\d{1,2})${SEP}(\\d{1,2})${SEP}(\\d{4}|\\d{2})\\b`).exec(upper);
      const year = m && fullYear(m[3]!, now);
      if (!m || !year) return null;
      const [first, second] = [Number(m[1]), Number(m[2])];
      return first > 12 ? makeDate(year, second, first) : makeDate(year, first, second);
    },
  ];
  for (const candidate of candidates) {
    const date = candidate();
    if (date) return date;
  }
  return null;
}

const DATE_WORDS = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const MONTH_WORDS = new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });

function describe(date: { takenAt: string; datePrecision: DatePrecision }): string {
  const at = new Date(`${date.takenAt}Z`);
  if (date.datePrecision === 'day') return DATE_WORDS.format(at);
  if (date.datePrecision === 'month') return MONTH_WORDS.format(at);
  return date.takenAt.slice(0, 4);
}

/**
 * A date for a long video from its chapters' dates, when its own is missing
 * or years away from them. A tape copied to a file usually has the day it was
 * copied, not the day it was filmed.
 */
export function suggestFromChapters(
  item: { takenAt: string | null; datePrecision: DatePrecision },
  chapters: readonly Chapter[] | undefined,
): DateSuggestion | null {
  const dated = (chapters ?? [])
    .filter((chapter): chapter is Chapter & { takenAt: string } => chapter.takenAt !== null && chapter.datePrecision !== 'unknown')
    .sort((a, b) => a.takenAt.localeCompare(b.takenAt));
  const first = dated[0];
  if (!first) return null;
  const from = Number(first.takenAt.slice(0, 4));
  const to = Number(dated.at(-1)!.takenAt.slice(0, 4));
  const own = item.takenAt && item.datePrecision !== 'unknown' ? Number(item.takenAt.slice(0, 4)) : null;
  if (own !== null && own >= from && own <= to && item.datePrecision !== 'decade') return null;
  const reason =
    first.dateSource === 'stamp' ? `The camcorder’s date stamp reads ${describe(first)}` : `Its first dated chapter is from ${describe(first)}`;
  return { takenAt: first.takenAt, datePrecision: first.datePrecision, reason, from, to };
}
