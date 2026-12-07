/**
 * Firestore document shapes. `TS` is the Timestamp type of whichever SDK is
 * reading or writing the document (web, admin or a server-timestamp sentinel).
 *
 * Everything a family owns lives under `libraries/{libraryId}`, so one family
 * can never be handed another's data by a query that forgot a filter.
 */

export type DatePrecision = 'day' | 'month' | 'year' | 'decade' | 'unknown';
export type ItemKind = 'photo' | 'video';
export type ItemStatus = 'processing' | 'ready' | 'failed';
export type Role = 'owner' | 'admin' | 'member';

/** `libraries/{libraryId}` */
export interface LibraryDoc<TS = unknown> {
  name: string;
  /** Null until the person who will own it has signed in for the first time. */
  ownerUid: string | null;
  createdAt: TS;
  /** Usage counters, kept in step by whatever adds or removes items. */
  itemCount: number;
  photoCount: number;
  videoCount: number;
  /** Bytes of originals, including the motion half of Live Photos. */
  originalBytes: number;
}

/** `libraries/{libraryId}/items/{itemId}`. The ID is the first 16 hex characters of `sourceHash`. */
export interface ItemDoc<TS = unknown> {
  kind: ItemKind;
  /**
   * Wall-clock time the photo or video was taken, as `YYYY-MM-DDTHH:mm:ss` with
   * no timezone. Parts finer than `datePrecision` are padding. Null when undated.
   */
  takenAt: string | null;
  datePrecision: DatePrecision;
  /** Which page of the stream the item is on. Always `bucketOf(takenAt, datePrecision)`. */
  bucket: string;
  /** From the folder the file was imported from. Searchable. */
  event: string | null;
  caption: string;
  /** Size as displayed, after rotation. */
  width: number;
  height: number;
  /** Videos only. */
  durationSec?: number;
  /** The motion clip of a Live Photo, and where its own original is kept. */
  live?: { durationSec: number; original: { key: string; bytes: number; fileName: string } };
  original: { key: string; bytes: number; fileName: string; contentType: string };
  /** SHA-256 of the original file, hex. */
  sourceHash: string;
  /** Null for the archive import. */
  uploadedBy: string | null;
  status: ItemStatus;
  createdAt: TS;
}

/** What an admin may change about an item. */
export interface ItemEdit {
  caption: string;
  event: string | null;
  takenAt: string | null;
  datePrecision: DatePrecision;
}

/** `libraries/{libraryId}/members/{uid}` */
export interface MemberDoc<TS = unknown> {
  email: string | null;
  displayName: string | null;
  role: Role;
  joinedAt: TS;
}

/** `libraries/{libraryId}/members/{uid}/favorites/{itemId}` */
export interface FavoriteDoc<TS = unknown> {
  addedAt: TS;
}

/** `libraries/{libraryId}/members/{uid}/progress/{itemId}` */
export interface ProgressDoc<TS = unknown> {
  positionSec: number;
  durationSec: number;
  updatedAt: TS;
}

export type UploadStatus =
  /** The browser is still sending the file. */
  | 'uploading'
  /** The file is in storage and waiting for the processor. */
  | 'uploaded'
  | 'processing'
  | 'ready'
  /** The library already had this exact file. `itemId` points at it. */
  | 'duplicate'
  | 'failed';

/**
 * The moving part of a Live Photo, sent as an upload of its own beside the
 * still. It has no record: the still's says where to find it.
 */
export interface UploadLive {
  uploadId: string;
  fileName: string;
  bytes: number;
}

/** `libraries/{libraryId}/uploads/{uploadId}` */
export interface UploadDoc<TS = unknown> {
  fileName: string;
  bytes: number;
  contentType: string;
  /** Set when the file is the still of a Live Photo whose clip was sent with it. */
  live?: UploadLive | null;
  /** The file's own modified time, used as its date when nothing better is inside it. */
  lastModifiedMs: number | null;
  uploadedBy: string;
  status: UploadStatus;
  /** Why it failed, in words meant for the person who uploaded it. */
  failure: string | null;
  itemId: string | null;
  createdAt: TS;
  updatedAt: TS;
}

/** `invites/{code}`. Top-level, because the person redeeming one is not in any library yet. */
export interface InviteDoc<TS = unknown> {
  libraryId: string;
  label: string;
  createdBy: string;
  createdAt: TS;
  expiresAt: TS;
  redeemedBy: string | null;
  redeemedAt: TS | null;
}

/** `libraries/{libraryId}/summary/months`: how many items each page of the stream holds. */
export interface MonthsSummaryDoc {
  buckets: Record<string, number>;
  /**
   * The same counts split by kind. Live Photos count as photos. Missing from
   * summaries written before these were kept, until they are rebuilt.
   */
  photos?: Record<string, number>;
  videos?: Record<string, number>;
}

export interface EventSummary {
  name: string;
  /** Item count per stream page, which also says when the event was. */
  buckets: Record<string, number>;
}

/** `libraries/{libraryId}/summary/events`, keyed by `eventKey(name)`. */
export interface EventsSummaryDoc {
  events: Record<string, EventSummary>;
}

/** Custom claims on the Firebase ID token: the caller's role in each library they belong to. */
export interface ReplayClaims {
  libs?: Record<string, Role>;
}

export const roleIn = (claims: ReplayClaims | null | undefined, libraryId: string): Role | null => {
  const libs = claims?.libs;
  if (!libs || typeof libs !== 'object' || !Object.hasOwn(libs, libraryId)) return null;
  const role = libs[libraryId];
  return role === 'owner' || role === 'admin' || role === 'member' ? role : null;
};

export const canAdminister = (role: Role | null): boolean => role === 'owner' || role === 'admin';

/** Document and collection paths. */
export const paths = {
  libraries: 'libraries',
  invites: 'invites',
  library: (libraryId: string) => `libraries/${libraryId}`,
  items: (libraryId: string) => `libraries/${libraryId}/items`,
  item: (libraryId: string, itemId: string) => `libraries/${libraryId}/items/${itemId}`,
  members: (libraryId: string) => `libraries/${libraryId}/members`,
  member: (libraryId: string, uid: string) => `libraries/${libraryId}/members/${uid}`,
  favorites: (libraryId: string, uid: string) => `libraries/${libraryId}/members/${uid}/favorites`,
  favorite: (libraryId: string, uid: string, itemId: string) =>
    `libraries/${libraryId}/members/${uid}/favorites/${itemId}`,
  progress: (libraryId: string, uid: string) => `libraries/${libraryId}/members/${uid}/progress`,
  progressFor: (libraryId: string, uid: string, itemId: string) =>
    `libraries/${libraryId}/members/${uid}/progress/${itemId}`,
  uploads: (libraryId: string) => `libraries/${libraryId}/uploads`,
  upload: (libraryId: string, uploadId: string) => `libraries/${libraryId}/uploads/${uploadId}`,
  monthsSummary: (libraryId: string) => `libraries/${libraryId}/summary/months`,
  eventsSummary: (libraryId: string) => `libraries/${libraryId}/summary/events`,
  invite: (code: string) => `invites/${code}`,
} as const;

export const LIBRARY_NAME_MAX_LENGTH = 100;
export const CAPTION_MAX_LENGTH = 2000;
export const EVENT_MAX_LENGTH = 200;
export const INVITE_LABEL_MAX_LENGTH = 100;
export const FILE_NAME_MAX_LENGTH = 255;

export const LIBRARY_ID_PATTERN = /^[a-z0-9]{8,32}$/;
export const ITEM_ID_PATTERN = /^[0-9a-f]{16}$/;
export const UPLOAD_ID_PATTERN = /^[A-Za-z0-9]{20}$/;
/** Invite codes are the document ID, so they must be unguessable. */
export const INVITE_CODE_PATTERN = /^[A-Za-z0-9]{24}$/;

export const itemIdFromHash = (sourceHash: string) => sourceHash.slice(0, 16);

function randomString(length: number, alphabet: string): string {
  // Rejection sampling keeps the distribution uniform.
  const limit = 256 - (256 % alphabet.length);
  let text = '';
  while (text.length < length) {
    const bytes = crypto.getRandomValues(new Uint8Array(length * 2));
    for (const byte of bytes) {
      if (byte < limit && text.length < length) text += alphabet[byte % alphabet.length];
    }
  }
  return text;
}

const UNAMBIGUOUS = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';

export const generateInviteCode = () => randomString(24, UNAMBIGUOUS);
export const generateUploadId = () => randomString(20, UNAMBIGUOUS);

/**
 * The clip named by an upload's record, when what is written there can be
 * used. The record is written by the app that sent the files, so its shape is
 * checked here as well as by the rules.
 */
export function uploadLiveOf(upload: Pick<UploadDoc, 'live'>, uploadId: string): UploadLive | null {
  const live = upload.live as Partial<Record<keyof UploadLive, unknown>> | null | undefined;
  if (typeof live !== 'object' || live === null) return null;
  const { uploadId: clipId, fileName, bytes } = live;
  if (typeof clipId !== 'string' || !UPLOAD_ID_PATTERN.test(clipId) || clipId === uploadId) return null;
  if (typeof fileName !== 'string' || fileName.length === 0 || fileName.length > 255) return null;
  if (typeof bytes !== 'number' || !Number.isSafeInteger(bytes) || bytes <= 0) return null;
  return { uploadId: clipId, fileName, bytes };
}
export const generateLibraryId = () => randomString(16, 'abcdefghijkmnopqrstuvwxyz23456789');

/**
 * A short, stable key for an event name, safe to use as a Firestore map key.
 * (cyrb53: two 32-bit halves, plenty for the few thousand events a library has.)
 */
export function eventKey(name: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (const char of name.trim().toLowerCase()) {
    const code = char.codePointAt(0)!;
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `e${(h2 >>> 0).toString(16).padStart(8, '0')}${(h1 >>> 0).toString(16).padStart(8, '0')}`;
}
