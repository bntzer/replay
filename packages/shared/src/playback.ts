import { extensionOf } from './media.ts';

/**
 * Storage keys. Everything a library owns is under `l/{libraryId}/`:
 * `o/{itemId}/` holds originals, `i/{itemId}/` the copies made for viewing,
 * and `u/{uploadId}` a file that is still on its way in.
 */
export const libraryPrefix = (libraryId: string) => `l/${libraryId}/`;
export const viewPrefix = (libraryId: string, itemId: string) => `l/${libraryId}/i/${itemId}/`;
export const originalPrefix = (libraryId: string, itemId: string) => `l/${libraryId}/o/${itemId}/`;
export const uploadKey = (libraryId: string, uploadId: string) => `l/${libraryId}/u/${uploadId}`;

/** Small square-ish picture for the grid. Photos and videos both have one. */
export const thumbKey = (libraryId: string, itemId: string) => `${viewPrefix(libraryId, itemId)}thumb.jpg`;
/** Screen-sized picture: the photo itself, or a video's poster. */
export const screenKey = (libraryId: string, itemId: string) => `${viewPrefix(libraryId, itemId)}screen.jpg`;
export const masterKey = (libraryId: string, itemId: string) => `${viewPrefix(libraryId, itemId)}master.m3u8`;
/** A face's picture, cut from the photo or the video frame it was found in. */
export const faceKey = (libraryId: string, faceId: string) => `${viewPrefix(libraryId, faceId.slice(0, 16))}face-${faceId.slice(17)}.jpg`;
/** The motion of a Live Photo. */
export const liveKey = (libraryId: string, itemId: string) => `${viewPrefix(libraryId, itemId)}live.mp4`;

/** Originals keep their extension but not their name, which may hold anything. */
export function originalKey(libraryId: string, itemId: string, fileName: string): string {
  const extension = extensionOf(fileName).replace(/[^a-z0-9]/g, '');
  return `${originalPrefix(libraryId, itemId)}original${extension ? `.${extension}` : ''}`;
}

/** The token rides in the path so relative URLs inside playlists inherit it. */
export function mediaUrl(baseUrl: string, token: string, key: string): string {
  return `${baseUrl.replace(/\/+$/, '')}/t/${token}/${key}`;
}

/** Response of `POST /session` on the media Worker. */
export interface MediaSession {
  token: string;
  /** Unix seconds. */
  expiresAt: number;
}

/** Response of `POST /l/{libraryId}/uploads` on the media Worker. */
export interface UploadSession {
  uploadId: string;
  /** Proof of having started this upload. Sent back with every later request about it. */
  ticket: string;
  partBytes: number;
}

export interface UploadedPart {
  partNumber: number;
  etag: string;
}

export const PROGRESS_SAVE_INTERVAL_SEC = 15;

/** Started, but with enough left that resuming makes sense. */
export function isResumable(progress: { positionSec: number; durationSec: number }): boolean {
  return (
    progress.durationSec > 0 &&
    progress.positionSec >= 10 &&
    progress.positionSec < progress.durationSec * 0.95
  );
}
