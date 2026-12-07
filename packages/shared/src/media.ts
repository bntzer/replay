import type { ItemKind } from './model.ts';

const PHOTO_TYPES: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  heic: 'image/heic',
  heif: 'image/heif',
  webp: 'image/webp',
  gif: 'image/gif',
  tif: 'image/tiff',
  tiff: 'image/tiff',
};

const VIDEO_TYPES: Record<string, string> = {
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  m4v: 'video/x-m4v',
  avi: 'video/x-msvideo',
  mpg: 'video/mpeg',
  mpeg: 'video/mpeg',
  mkv: 'video/x-matroska',
  wmv: 'video/x-ms-wmv',
  '3gp': 'video/3gpp',
  '3g2': 'video/3gpp2',
  mts: 'video/mp2t',
  m2ts: 'video/mp2t',
  ts: 'video/mp2t',
  dv: 'video/x-dv',
  vob: 'video/mpeg',
  webm: 'video/webm',
  flv: 'video/x-flv',
  asf: 'video/x-ms-asf',
  divx: 'video/x-msvideo',
  mxf: 'application/mxf',
  mod: 'video/mpeg',
  tod: 'video/mpeg',
};

/** Lower-case extension without the dot, or '' when there is none. */
export function extensionOf(fileName: string): string {
  const base = fileName.slice(fileName.lastIndexOf('/') + 1);
  const dot = base.lastIndexOf('.');
  return dot <= 0 ? '' : base.slice(dot + 1).toLowerCase();
}

/** What a file is, judged by its name. Null for anything the library does not hold. */
export function mediaKindOf(fileName: string): ItemKind | null {
  const extension = extensionOf(fileName);
  if (Object.hasOwn(PHOTO_TYPES, extension)) return 'photo';
  if (Object.hasOwn(VIDEO_TYPES, extension)) return 'video';
  return null;
}

export function contentTypeOf(fileName: string): string {
  const extension = extensionOf(fileName);
  return PHOTO_TYPES[extension] ?? VIDEO_TYPES[extension] ?? 'application/octet-stream';
}

/** For a file picker's `accept` attribute. */
export const UPLOAD_ACCEPT = [...Object.keys(PHOTO_TYPES), ...Object.keys(VIDEO_TYPES)]
  .map((extension) => `.${extension}`)
  .join(',');

const MIB = 1024 * 1024;

/** Uploads travel in parts of this size. Every part but the last must be exactly this big. */
export const UPLOAD_PART_BYTES = 16 * MIB;
export const MAX_PHOTO_BYTES = 200 * MIB;
/** Kept under the largest object the store will copy in one request. */
export const MAX_VIDEO_BYTES = 4096 * MIB;

export const maxUploadBytes = (kind: ItemKind) => (kind === 'photo' ? MAX_PHOTO_BYTES : MAX_VIDEO_BYTES);

/**
 * Videos longer than this are not encoded in the cloud, where one request has
 * an hour to finish. They wait for `pnpm replay process-uploads`.
 */
export const MAX_CLOUD_VIDEO_SEC = 15 * 60;
