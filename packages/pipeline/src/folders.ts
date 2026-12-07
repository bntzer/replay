import path from 'node:path';
import { EVENT_MAX_LENGTH, UNDATED, makeDate, makeDecade, parseTakenAt, type TakenDate } from '@replay/shared';

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const YEAR = '(19\\d{2}|20\\d{2})';
const MONTH = '(0[1-9]|1[0-2])';
const DAY = '(0[1-9]|[12]\\d|3[01])';

const PATTERNS: Array<{ regex: RegExp; read: (match: RegExpExecArray) => TakenDate | null }> = [
  {
    // 1994-12-25, 1994_12_25, 1994.12.25
    regex: new RegExp(`(?<!\\d)${YEAR}[-_.]${MONTH}[-_.]${DAY}(?!\\d)`),
    read: (m) => makeDate(Number(m[1]), Number(m[2]), Number(m[3])),
  },
  {
    // 19941225, as in VID_20120704_193000
    regex: new RegExp(`(?<!\\d)${YEAR}${MONTH}${DAY}(?!\\d)`),
    read: (m) => makeDate(Number(m[1]), Number(m[2]), Number(m[3])),
  },
  {
    // 1994-12
    regex: new RegExp(`(?<!\\d)${YEAR}[-_.]${MONTH}(?!\\d)`),
    read: (m) => makeDate(Number(m[1]), Number(m[2])),
  },
  {
    // Apr 19, 2010, the way photo apps name an import
    regex: new RegExp(`(?<![a-z])(${MONTHS.join('|')})[a-z]*\\.?\\s+(\\d{1,2}),?\\s+${YEAR}(?!\\d)`, 'i'),
    read: (m) => makeDate(Number(m[3]), MONTHS.indexOf(m[1]!.toLowerCase()) + 1, Number(m[2])),
  },
  {
    // June 1994, Jun_1994
    regex: new RegExp(`(?<![a-z])(${MONTHS.join('|')})[a-z]*\\.?[\\s_-]+${YEAR}(?!\\d)`, 'i'),
    read: (m) => makeDate(Number(m[2]), MONTHS.indexOf(m[1]!.toLowerCase()) + 1),
  },
  {
    // 1990s_Erin College
    regex: /(?<!\d)((?:19|20)\d0)s(?![a-z])/i,
    read: (m) => makeDecade(Number(m[1])),
  },
  {
    // Christmas 1994. Not 2021+, which is that year and every one since.
    regex: new RegExp(`(?<!\\d)${YEAR}(?![\\d+])`),
    read: (m) => makeDate(Number(m[1])),
  },
];

/**
 * `IMG_1994`, `MVI_2003` and similar are camera counters, not years. So are the
 * copies a computer makes of them: `IMG_1994 1`, `IMG_1994_2`, `IMG_1994 (3)`, `IMG_1994 copy`.
 */
const CAMERA_COUNTER = /^[A-Za-z]{1,6}[_-]?\d{3,6}(?:[\s_-]*(?:\(\d{1,3}\)|\d{1,3}|copy(?:\s*\d{1,3})?))?$/i;

/** What a camera with no clock set stamps on everything: the first moment of Unix time, seen from either side of Greenwich. */
const UNSET_CLOCK_DAYS = new Set(['1969-12-31', '1970-01-01']);

export function dateFromText(text: string, latestYear: number): TakenDate | null {
  if (CAMERA_COUNTER.test(text.trim())) return null;
  for (const { regex, read } of PATTERNS) {
    const match = regex.exec(text);
    if (!match) continue;
    const date = read(match);
    if (!date || Number(date.takenAt!.slice(0, 4)) > latestYear) continue;
    // "Dec 31, 1969" is how a photo app names an import from such a camera. It says nothing about when.
    if (date.datePrecision === 'day' && UNSET_CLOCK_DAYS.has(date.takenAt!.slice(0, 10))) return null;
    return date;
  }
  return null;
}

/**
 * Folder names that say where files came from rather than what they show.
 * Compared after lower-casing and squeezing out everything but letters and digits.
 */
const GENERIC_NAMES = new Set([
  'uncategorized', 'uncategorised', 'unsorted', 'unknown', 'misc', 'miscellaneous', 'random', 'other', 'others',
  'test', 'tests', 'temp', 'tmp', 'new', 'newfolder', 'untitled', 'untitledfolder', 'folder',
  'photos', 'photo', 'pictures', 'pics', 'images', 'videos', 'video', 'movies', 'media', 'camera', 'cameraroll',
  'scans', 'scanned', 'scannedphotos', 'legacybox', 'dcim', 'import', 'imports', 'imported', 'export', 'exports',
  'downloads', 'desktop', 'documents', 'backup', 'backups', 'archive', 'library', 'originals', 'phone', 'iphone',
  'android', 'ipad', 'icloud', 'googlephotos', 'dropbox', 'all', 'everything', 'stuff',
]);

const squeeze = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, '');

function isGeneric(name: string): boolean {
  const squeezed = squeeze(name);
  if (squeezed === '' || GENERIC_NAMES.has(squeezed)) return true;
  // "Steve's Phone", "Erin's iPhone 6", "Moms iPad": whose device it came off, not what it shows.
  if (/(?:phone|ipad|android|camera)\d*(?:s|plus|pro|max|mini)?$/.test(squeezed)) return true;
  // Camera folders such as 100APPLE or 101CANON, and the ones a Sony keeps its clips in: MOML0001.
  return /^(?:\d{3}(?:apple|canon|nikon|msdcf|olymp|pana|panas|fuji|media|andro|gopro|cloud)|moml[a-z]?\d{4})$/.test(squeezed);
}

/** A date written at the front of a folder name, such as `1997_`, `1990s_` or `2009-07-04 `. */
const LEADING_DATE = /^(?:(?:19|20)\d0s|(?:19|20)\d{2}(?:[-_.](?:0[1-9]|1[0-2])(?:[-_.](?:0[1-9]|[12]\d|3[01]))?)?)(?=$|[\s_-])[\s_-]*/i;

const IMPORT_DATE_NAME = new RegExp(`^(?:${MONTHS.join('|')})[a-z]*\\.?\\s+\\d{1,2},?\\s+\\d{4}(?:[\\s_-]+\\d+)?$`, 'i');

/**
 * The event a folder name stands for, or null when the name is only a date or
 * says nothing about what happened. `1997_First Vegas Trip` gives `First Vegas Trip`.
 */
export function eventFromFolderName(name: string): string | null {
  // "Apr 19, 2010" and "Apr 19, 2010_2" are a photo app's name for an import, not an event.
  if (IMPORT_DATE_NAME.test(name.trim())) return null;
  const withoutDate = name.replace(LEADING_DATE, '');
  const cleaned = withoutDate.replace(/_+/g, ' ').replace(/\s+/g, ' ').trim();
  if (cleaned === '' || isGeneric(cleaned)) return null;
  // What is left must hold at least one letter: "07-04" is still a date, not an event.
  if (!/\p{L}/u.test(cleaned)) return null;
  return cleaned.slice(0, EVENT_MAX_LENGTH);
}

export interface PathHints {
  /** From the nearest folder whose name describes an event. */
  event: string | null;
  /** From the file's own name, or failing that the nearest folder with a date in its name. */
  date: TakenDate | null;
}

/**
 * Reads what a file's place in the folder tree says about it. `folders` are
 * the names from the top of the import down to the folder that holds the file.
 */
export function hintsFromPath(folders: readonly string[], fileName: string, now = new Date()): PathHints {
  const latestYear = now.getFullYear();
  let event: string | null = null;
  let folderDate: TakenDate | null = null;
  for (let i = folders.length - 1; i >= 0; i--) {
    const name = folders[i]!;
    event ??= eventFromFolderName(name);
    folderDate ??= dateFromText(name, latestYear);
    if (event && folderDate) break;
  }
  const stem = path.basename(fileName, path.extname(fileName));
  return { event, date: dateFromText(stem, latestYear) ?? folderDate };
}

/** The first and last year a date could mean. */
function yearRange(date: TakenDate): [number, number] | null {
  const parts = parseTakenAt(date.takenAt);
  if (!parts || date.datePrecision === 'unknown') return null;
  return date.datePrecision === 'decade' ? [parts.year, parts.year + 9] : [parts.year, parts.year];
}

export type DateSource = 'explicit' | 'file' | 'hint' | 'modified' | 'none';

export interface DateChoice {
  date: TakenDate;
  source: DateSource;
  /** True when the file carried a date that the folder overruled. */
  overruled: boolean;
}

/**
 * True for a date that only marks the start of a longer span: the first of
 * January (or of a month) at midnight or noon, which is how a scanning
 * service writes "some time in 1994" into a file.
 */
function isPlaceholderFor(fromFile: TakenDate, hint: TakenDate): boolean {
  const text = fromFile.takenAt;
  if (!text || fromFile.datePrecision !== 'day') return false;
  const time = text.slice(11);
  if (time !== '00:00:00' && time !== '12:00:00') return false;
  if (hint.datePrecision === 'month') return text.slice(8, 10) === '01';
  return (hint.datePrecision === 'year' || hint.datePrecision === 'decade') && text.slice(5, 10) === '01-01';
}

/**
 * Picks the date to store, from what the file says of itself and what its
 * name and folders say.
 *
 * When the two agree, give or take a year (a New Year's party filed under the
 * year before), the file's own date is used, being the more exact.
 *
 * When they disagree, it depends on who wrote the file's date. A camera
 * writes it as the picture is taken, so it stands, and the folder is taken to
 * be where the picture was filed rather than when it was taken. Any other
 * date in a file (a scan, a tape transfer, a re-encoded video) is the day the
 * file was made, which can only be after the event. So if it is later than
 * the folder says, the folder wins; if it is earlier, the file's date stands.
 *
 * A file with no date inside it, such as a clip from an old camera, takes the
 * folder's date. If the folder only gives a year or a month and the file was
 * last modified within it, the modified time supplies the day, so that the
 * clip sits beside the photos taken with it.
 */
export function chooseDate(options: {
  /** Given on the command line. */
  explicit?: TakenDate | null;
  /** From EXIF or the video container. */
  fromFile: TakenDate | null;
  /** True when a camera wrote `fromFile` as it took the picture. */
  fromCamera?: boolean;
  /** From the file's name or the folders above it. */
  hint: TakenDate | null;
  /** The file's modified time. Trusted only as far as described above, or when there is nothing else. */
  fallback?: TakenDate | null;
}): DateChoice {
  if (options.explicit) return { date: options.explicit, source: 'explicit', overruled: false };
  const { fromFile, hint } = options;
  const fallback = options.fallback ?? null;
  if (fromFile && hint) {
    const fileYear = parseTakenAt(fromFile.takenAt)?.year;
    const range = yearRange(hint);
    const file: DateChoice = { date: fromFile, source: 'file', overruled: false };
    if (fileYear === undefined || range === null || options.fromCamera) return file;
    const agrees = fileYear >= range[0] - 1 && fileYear <= range[1] + 1;
    if (agrees) {
      // "1 January 1990, noon" in a folder for the 1990s means the 1990s, not New Year's Day.
      return isPlaceholderFor(fromFile, hint) ? { date: hint, source: 'hint', overruled: false } : file;
    }
    return fileYear > range[1] ? { date: hint, source: 'hint', overruled: true } : file;
  }
  if (fromFile) return { date: fromFile, source: 'file', overruled: false };
  if (hint) {
    // "2007-11" for a month, "2007" for a year: what the modified time must start with to fit.
    const within =
      hint.datePrecision === 'month' ? hint.takenAt!.slice(0, 7) : hint.datePrecision === 'year' ? hint.takenAt!.slice(0, 4) : null;
    if (fallback?.takenAt && within && fallback.takenAt.startsWith(within)) {
      return { date: fallback, source: 'modified', overruled: false };
    }
    return { date: hint, source: 'hint', overruled: false };
  }
  if (fallback) return { date: fallback, source: 'modified', overruled: false };
  return { date: UNDATED, source: 'none', overruled: false };
}
