import type { DatePrecision } from './model.ts';

export interface TakenDate {
  takenAt: string | null;
  datePrecision: DatePrecision;
}

export const UNDATED: TakenDate = { takenAt: null, datePrecision: 'unknown' };

const TAKEN_AT_PATTERN = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})$/;

const pad = (value: number, length = 2) => String(value).padStart(length, '0');

function isValidDate(year: number, month: number, day: number): boolean {
  if (year < 1880 || year > 2200 || month < 1 || month > 12 || day < 1) return false;
  return day <= new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** Builds the stored form from whichever parts are known. Returns null for impossible dates. */
export function makeDate(
  year: number,
  month?: number,
  day?: number,
  time?: { hour: number; minute: number; second: number },
): TakenDate | null {
  if (!isValidDate(year, month ?? 1, day ?? 1)) return null;
  if (month === undefined) {
    return { takenAt: `${pad(year, 4)}-01-01T00:00:00`, datePrecision: 'year' };
  }
  if (day === undefined) {
    return { takenAt: `${pad(year, 4)}-${pad(month)}-01T00:00:00`, datePrecision: 'month' };
  }
  const { hour, minute, second } = time ?? { hour: 0, minute: 0, second: 0 };
  if (hour > 23 || minute > 59 || second > 59) return null;
  return {
    takenAt: `${pad(year, 4)}-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(minute)}:${pad(second)}`,
    datePrecision: 'day',
  };
}

/** "Some time in the 1990s". `decade` is its first year. */
export function makeDecade(decade: number): TakenDate | null {
  if (decade % 10 !== 0 || !isValidDate(decade, 1, 1)) return null;
  return { takenAt: `${pad(decade, 4)}-01-01T00:00:00`, datePrecision: 'decade' };
}

/** Parses `1990s`, `YYYY`, `YYYY-MM`, `YYYY-MM-DD` or `YYYY-MM-DDTHH:mm[:ss]`, as typed by a person. */
export function parseDateInput(input: string): TakenDate | null {
  const text = input.trim();
  const decade = /^(\d{3}0)s$/i.exec(text);
  if (decade) return makeDecade(Number(decade[1]));

  const match = /^(\d{4})(?:-(\d{1,2})(?:-(\d{1,2})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2}))?)?)?)?$/.exec(text);
  if (!match) return null;
  const [, year, month, day, hour, minute, second] = match;
  return makeDate(
    Number(year),
    month === undefined ? undefined : Number(month),
    day === undefined ? undefined : Number(day),
    hour === undefined
      ? undefined
      : { hour: Number(hour), minute: Number(minute), second: Number(second ?? 0) },
  );
}

/** The reverse of `parseDateInput`, for filling an edit box. */
export function formatDateInput(date: TakenDate): string {
  const parts = parseTakenAt(date.takenAt);
  if (!parts || date.datePrecision === 'unknown') return '';
  switch (date.datePrecision) {
    case 'decade':
      return `${parts.year}s`;
    case 'year':
      return String(parts.year);
    case 'month':
      return `${parts.year}-${pad(parts.month)}`;
    case 'day': {
      const day = `${parts.year}-${pad(parts.month)}-${pad(parts.day)}`;
      const time = date.takenAt!.slice(11);
      if (time === '00:00:00') return day;
      // The seconds are kept unless there are none, so saving an edit does not shuffle photos taken in the same minute.
      return `${day} ${time.endsWith(':00') ? time.slice(0, 5) : time}`;
    }
  }
}

export interface DateParts {
  year: number;
  month: number;
  day: number;
}

export function parseTakenAt(takenAt: string | null): DateParts | null {
  const match = takenAt ? TAKEN_AT_PATTERN.exec(takenAt) : null;
  if (!match) return null;
  return { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) };
}

export function isDated(date: TakenDate): boolean {
  return date.datePrecision !== 'unknown' && parseTakenAt(date.takenAt) !== null;
}

/** Whether a stored date is internally consistent. Shared by every writer. */
export function isValidTakenDate(date: TakenDate): boolean {
  if (date.datePrecision === 'unknown') return date.takenAt === null;
  const parts = parseTakenAt(date.takenAt);
  if (!parts || !isValidDate(parts.year, parts.month, parts.day)) return false;
  if (date.datePrecision === 'decade') return parts.year % 10 === 0;
  return ['day', 'month', 'year'].includes(date.datePrecision);
}

/** "June 12, 1994", "June 1994", "1994", "1990s" or "Undated". */
export function formatTakenDate(date: TakenDate, locale?: string): string {
  const parts = parseTakenAt(date.takenAt);
  if (!parts || date.datePrecision === 'unknown') return 'Undated';
  if (date.datePrecision === 'decade') return `${parts.year}s`;
  if (date.datePrecision === 'year') return String(parts.year);
  return new Intl.DateTimeFormat(locale, {
    timeZone: 'UTC',
    year: 'numeric',
    month: 'long',
    day: date.datePrecision === 'day' ? 'numeric' : undefined,
  }).format(new Date(Date.UTC(parts.year, parts.month - 1, parts.day)));
}

/** "3:45 PM", or null when the time of day is not known. */
export function formatTakenTime(date: TakenDate, locale?: string): string | null {
  if (date.datePrecision !== 'day' || !date.takenAt || date.takenAt.endsWith('T00:00:00')) return null;
  const [hour, minute] = date.takenAt.slice(11).split(':').map(Number) as [number, number];
  return new Intl.DateTimeFormat(locale, { timeZone: 'UTC', hour: 'numeric', minute: '2-digit' }).format(
    new Date(Date.UTC(2000, 0, 1, hour, minute)),
  );
}

/** "1:02:03" or "4:05". */
export function formatDuration(totalSeconds: number): string {
  const seconds = Math.max(0, Math.round(totalSeconds));
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

/** "1.2 GB", "340 MB". */
export function formatBytes(bytes: number): string {
  const units = ['bytes', 'KB', 'MB', 'GB', 'TB'];
  let value = Math.max(0, bytes);
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000;
    unit += 1;
  }
  return `${unit === 0 || value >= 100 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}
