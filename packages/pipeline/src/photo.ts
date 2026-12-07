/// <reference path="./heic-decode.d.ts" />
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { extensionOf, makeDate, type TakenDate } from '@replay/shared';

export const THUMB_NAME = 'thumb.jpg';
export const SCREEN_NAME = 'screen.jpg';

/** Grid squares are cropped from this, so its short side is what matters. */
export const THUMB_SHORT_SIDE = 400;
/** Sharp on a laptop or a phone held either way, without sending the camera's full resolution. */
export const SCREEN_LONG_SIDE = 2048;

export interface PhotoResult {
  /** Size as displayed, after the camera's rotation has been applied. */
  width: number;
  height: number;
  /** When the camera says it was taken, in the camera's own wall-clock time. */
  takenAt: TakenDate | null;
  /** Whether that date was written by a camera as it took the picture. See `ExifFacts`. */
  fromCamera: boolean;
}

const HEIF_BRANDS = new Set(['heic', 'heix', 'heim', 'heis', 'hevc', 'hevx', 'mif1', 'msf1']);

/** HEIC by content rather than by name: phones and exports do not always agree on the extension. */
export function isHeif(bytes: Uint8Array, fileName: string): boolean {
  if (bytes.length >= 12 && Buffer.from(bytes.subarray(4, 8)).toString('latin1') === 'ftyp') {
    return HEIF_BRANDS.has(Buffer.from(bytes.subarray(8, 12)).toString('latin1'));
  }
  return ['heic', 'heif'].includes(extensionOf(fileName));
}

/** `2019:07:04 12:34:56`, as cameras write it. Clock-reset defaults and nonsense are ignored. */
export function parseExifDate(value: unknown, now = new Date()): TakenDate | null {
  if (typeof value !== 'string') return null;
  const match = /^(\d{4})[:-](\d{2})[:-](\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(value.trim());
  if (!match) return null;
  const [year, month, day, hour, minute, second] = match.slice(1).map(Number) as [
    number, number, number, number, number, number,
  ];
  // Digital cameras that could write this did not exist before the nineties.
  if (year < 1990 || year > now.getFullYear() + 1) return null;
  return makeDate(year, month, day, { hour, minute, second });
}

export interface ExifFacts {
  date: TakenDate | null;
  /**
   * True when the date sits beside exposure settings, which only a camera taking the picture
   * writes. A scanner or an editing program can stamp a date on a file, but not those.
   */
  fromCamera: boolean;
}

/** The longest `ftyp` box a HEIC or AVIF file is recognised by. exifr stops at 50 bytes; iPhones from the 17 on write 52. */
const FTYP_MAX_BYTES = 512;

interface ExifrFile {
  getUint16(offset: number): number;
  getString(offset: number, length: number): string;
}

let exifrLoaded: Promise<typeof import('exifr').default> | null = null;

/** exifr, made to recognise HEIC and AVIF files whose `ftyp` box lists more brands than it expects. */
function loadExifr(): Promise<typeof import('exifr').default> {
  exifrLoaded ??= import('exifr').then(({ default: exifr }) => {
    for (const type of ['heic', 'avif']) {
      if (!exifr.fileParsers.has(type)) continue;
      const Parser = exifr.fileParsers.get(type) as { new (...args: unknown[]): object; type: string };
      exifr.fileParsers.set(
        type,
        class extends Parser {
          static canHandle(file: ExifrFile, firstTwoBytes: number): boolean {
            if (firstTwoBytes !== 0) return false;
            const length = file.getUint16(2);
            if (length > FTYP_MAX_BYTES || file.getString(4, 4) !== 'ftyp') return false;
            for (let offset = 16; offset + 4 <= length; offset += 4) {
              if (file.getString(offset, 4) === Parser.type) return true;
            }
            return false;
          }
        },
      );
    }
    return exifr;
  });
  return exifrLoaded;
}

/** Reads the date inside a photo, given its bytes or its path, and whether a camera put it there. A path is read only as far as needed. */
export async function readExifFacts(source: Uint8Array | string, now = new Date()): Promise<ExifFacts> {
  const exifr = await loadExifr();
  try {
    // Unrevived values are the camera's own digits, with no timezone guessed onto them.
    const tags = (await exifr.parse(source, {
      pick: ['DateTimeOriginal', 'CreateDate', 'ExposureTime', 'FNumber', 'ISO'],
      reviveValues: false,
    })) as Record<string, unknown> | undefined;
    const date = parseExifDate(tags?.DateTimeOriginal, now) ?? parseExifDate(tags?.CreateDate, now);
    const exposed = tags?.ExposureTime !== undefined || tags?.FNumber !== undefined || tags?.ISO !== undefined;
    return { date, fromCamera: date !== null && exposed };
  } catch {
    // No metadata, or metadata this reader cannot follow. Either way there is no date in it.
    return { date: null, fromCamera: false };
  }
}

/** Reads the camera's date from a photo, given its bytes or its path. */
export async function readExifDate(source: Uint8Array | string, now = new Date()): Promise<TakenDate | null> {
  return (await readExifFacts(source, now)).date;
}

/**
 * Makes the grid thumbnail and the screen-sized copy of a photo. The original
 * is not touched.
 */
export async function renderPhoto(source: string | Uint8Array, fileName: string, outDir: string): Promise<PhotoResult> {
  const { default: sharp } = await import('sharp');
  const bytes = typeof source === 'string' ? await readFile(source) : source;

  let image: import('sharp').Sharp;
  let width: number;
  let height: number;

  if (isHeif(bytes, fileName)) {
    // The prebuilt sharp cannot read HEIC, so libheif (as WebAssembly) decodes it to plain
    // pixels first. It applies the rotation stored in the file, so EXIF must not be applied again.
    const { default: decode } = await import('heic-decode');
    const decoded = await decode({ buffer: bytes });
    ({ width, height } = decoded);
    image = sharp(Buffer.from(decoded.data.buffer, decoded.data.byteOffset, decoded.data.byteLength), {
      raw: { width, height, channels: 4 },
    });
  } else {
    const meta = await sharp(bytes, { failOn: 'none' }).metadata();
    if (!meta.width || !meta.height) throw new Error('not a readable image');
    // Orientations five to eight are the sideways ones.
    const sideways = (meta.orientation ?? 1) >= 5;
    width = sideways ? meta.height : meta.width;
    height = sideways ? meta.width : meta.height;
    // `rotate()` with no angle turns the picture the way the camera was held.
    image = sharp(bytes, { failOn: 'none' }).rotate();
  }

  // Transparent pictures (screenshots, clip art) get a white backing rather than black.
  const flat = image.flatten({ background: '#ffffff' });
  await Promise.all([
    flat
      .clone()
      .resize({ width: THUMB_SHORT_SIDE, height: THUMB_SHORT_SIDE, fit: 'outside', withoutEnlargement: true })
      .jpeg({ quality: 72, mozjpeg: true })
      .toFile(path.join(outDir, THUMB_NAME)),
    flat
      .clone()
      .resize({ width: SCREEN_LONG_SIDE, height: SCREEN_LONG_SIDE, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 82, mozjpeg: true })
      .toFile(path.join(outDir, SCREEN_NAME)),
  ]);

  const facts = await readExifFacts(bytes);
  return { width, height, takenAt: facts.date, fromCamera: facts.fromCamera };
}

/** A grid thumbnail cut from a video's poster. */
export async function renderThumbFromPoster(poster: string, outDir: string): Promise<void> {
  const { default: sharp } = await import('sharp');
  await sharp(poster)
    .resize({ width: THUMB_SHORT_SIDE, height: THUMB_SHORT_SIDE, fit: 'outside', withoutEnlargement: true })
    .jpeg({ quality: 72, mozjpeg: true })
    .toFile(path.join(outDir, THUMB_NAME));
}
