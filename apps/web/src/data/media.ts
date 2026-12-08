import type { User } from 'firebase/auth';
import { faceKey, liveKey, masterKey, mediaUrl, screenKey, thumbKey, type MediaSession } from '@replay/shared';
import { config } from '../config.ts';

const STORAGE_KEY = 'replay.mediaSessions';
/** Where the service worker keeps thumbnails. Emptied on sign-out. */
const THUMB_CACHE = 'replay-thumbs-v1';

/** Pictures keep working as long as the token has this much life left. */
export const BROWSE_MIN_REMAINING_SEC = 30 * 60;
/**
 * Playback starts with at least this much, so a long tape cannot expire
 * midway. The longest a token ever has is twelve hours, the least six.
 */
export const PLAYBACK_MIN_REMAINING_SEC = 5 * 60 * 60;

type StoredSessions = Record<string, MediaSession>;

export class MediaAccessError extends Error {
  constructor(
    message: string,
    /** True when the account is no longer a member of the library. */
    readonly forbidden: boolean,
  ) {
    super(message);
  }
}

const inFlight = new Map<string, Promise<MediaSession>>();
const sessionKey = (uid: string, libraryId: string) => `${uid}:${libraryId}`;

function readStored(): StoredSessions {
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as StoredSessions | null;
    return stored && typeof stored === 'object' ? stored : {};
  } catch {
    return {};
  }
}

async function requestSession(user: User, libraryId: string): Promise<MediaSession> {
  let response: Response;
  try {
    response = await fetch(`${config.mediaBaseUrl}/session`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${await user.getIdToken()}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ libraryId }),
    });
  } catch {
    throw new MediaAccessError('Could not reach the media server. Check your connection.', false);
  }
  if (!response.ok) {
    throw new MediaAccessError('The media server turned down this account.', response.status === 403);
  }
  const session = (await response.json()) as MediaSession;
  localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...readStored(), [sessionKey(user.uid, libraryId)]: session }));
  return session;
}

/** A media token for one library with at least `minRemainingSec` left, reusing the stored one when it will do. */
export async function getMediaSession(user: User, libraryId: string, minRemainingSec: number): Promise<MediaSession> {
  const key = sessionKey(user.uid, libraryId);
  const stored = readStored()[key];
  if (stored && stored.expiresAt - Date.now() / 1000 > minRemainingSec) return stored;
  let request = inFlight.get(key);
  if (!request) {
    request = requestSession(user, libraryId).finally(() => inFlight.delete(key));
    inFlight.set(key, request);
  }
  return request;
}

/** Forgets every media token and every cached thumbnail, so nothing is left for the next person at this computer. */
export async function clearMediaSessions(): Promise<void> {
  localStorage.removeItem(STORAGE_KEY);
  try {
    await caches.delete(THUMB_CACHE);
  } catch {
    // No cache storage here, so nothing was kept.
  }
}

const url = (token: string, key: string) => mediaUrl(config.mediaBaseUrl, token, key);

export const thumbUrl = (token: string, libraryId: string, itemId: string) => url(token, thumbKey(libraryId, itemId));
export const screenUrl = (token: string, libraryId: string, itemId: string) => url(token, screenKey(libraryId, itemId));
export const masterUrl = (token: string, libraryId: string, itemId: string) => url(token, masterKey(libraryId, itemId));
export const faceUrl = (token: string, libraryId: string, faceId: string) => url(token, faceKey(libraryId, faceId));
export const liveUrl = (token: string, libraryId: string, itemId: string) => url(token, liveKey(libraryId, itemId));
/** `key` is the one stored on the item, which only ever points into its own library. */
export const originalUrl = (token: string, key: string) => url(token, key);
