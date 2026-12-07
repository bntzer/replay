import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { FieldValue, getFirestore, type Timestamp } from 'firebase-admin/firestore';
import { setGlobalOptions } from 'firebase-functions/v2';
import { HttpsError, onCall, onRequest, type CallableRequest } from 'firebase-functions/v2/https';
import { defineSecret } from 'firebase-functions/params';
import {
  INVITE_CODE_PATTERN,
  ITEM_ID_PATTERN,
  LIBRARY_ID_PATTERN,
  MAX_CLOUD_VIDEO_SEC,
  UNDATED,
  UPLOAD_ID_PATTERN,
  canAdminister,
  parseDateInput,
  paths,
  roleIn,
  uploadKey,
  uploadLiveOf,
  type InviteDoc,
  type MemberDoc,
  type ReplayClaims,
  type Role,
  type UploadDoc,
} from '@replay/shared';
import {
  Catalog,
  LocalStore,
  PROCESSING_STALE_MS,
  R2Store,
  claimsWithRole,
  discardUpload as discardUploadFiles,
  processUpload as runUpload,
  removeItemObjects,
  revokeMembership,
  type MediaStore,
  type R2Config,
} from '@replay/pipeline';

initializeApp();

const PROJECT = process.env.GCLOUD_PROJECT ?? '';
const REGION = 'us-central1';
const EMULATED = process.env.FUNCTIONS_EMULATOR === 'true';
/**
 * Everything runs as the Admin SDK's own service account: it may set claims
 * and write to Firestore, which the default compute account may not.
 */
const SERVICE_ACCOUNT = `firebase-adminsdk-fbsvc@${PROJECT}.iam.gserviceaccount.com`;

setGlobalOptions({ region: REGION, maxInstances: 5, ...(EMULATED ? {} : { serviceAccount: SERVICE_ACCOUNT }) });

/** Where the media lives and the key to it, as JSON: endpoint, accessKeyId, secretAccessKey, bucket. */
const R2_CONFIG = defineSecret('R2_CONFIG');
const storeSecrets = EMULATED ? [] : [R2_CONFIG];

let store: MediaStore | null = null;
function openStore(): MediaStore {
  // The emulators keep media in a folder, laid out the same way as the bucket.
  store ??= EMULATED
    ? new LocalStore(process.env.REPLAY_LOCAL_STORE ?? path.join(os.tmpdir(), 'replay-emulator-store'))
    : new R2Store(JSON.parse(R2_CONFIG.value()) as R2Config);
  return store;
}

const catalog = () => new Catalog(getFirestore());

const INVALID_INVITE = 'That invite link is not valid.';

interface Caller {
  uid: string;
  libraryId: string;
  role: Role;
}

/** The caller's place in the library they named. Throws unless they belong to it. */
function requireMember(request: CallableRequest<{ libraryId?: unknown }>): Caller {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Sign in first.');
  const libraryId = request.data?.libraryId;
  const role = typeof libraryId === 'string' && LIBRARY_ID_PATTERN.test(libraryId) ? roleIn(request.auth.token as ReplayClaims, libraryId) : null;
  // The same answer whether the library exists or not, so IDs cannot be probed.
  if (!role) throw new HttpsError('permission-denied', 'You are not a member of that library.');
  return { uid: request.auth.uid, libraryId: libraryId as string, role };
}

function requireAdmin(request: CallableRequest<{ libraryId?: unknown }>): Caller {
  const caller = requireMember(request);
  if (!canAdminister(caller.role)) throw new HttpsError('permission-denied', 'Only an admin of the library can do that.');
  return caller;
}

function requireId(value: unknown, pattern: RegExp, what: string): string {
  if (typeof value !== 'string' || !pattern.test(value)) throw new HttpsError('invalid-argument', `${what} is required.`);
  return value;
}

/**
 * Turns a signed-in account into a member of the library an invite is for,
 * given an unused invite code. The caller must refresh their ID token
 * afterwards to pick up the new claim.
 */
export const redeemInvite = onCall<{ code?: unknown }>(async (request) => {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Sign in first.');
  const { uid } = request.auth;
  const code = request.data?.code;
  if (typeof code !== 'string' || !INVITE_CODE_PATTERN.test(code)) {
    throw new HttpsError('invalid-argument', INVALID_INVITE);
  }

  const auth = getAuth();
  const db = getFirestore();
  const user = await auth.getUser(uid);
  const inviteRef = db.doc(paths.invite(code));

  const outcome = await db.runTransaction(async (transaction) => {
    const invite = await transaction.get(inviteRef);
    if (!invite.exists) throw new HttpsError('not-found', INVALID_INVITE);
    const data = invite.data() as InviteDoc<Timestamp>;
    if (typeof data.libraryId !== 'string' || !LIBRARY_ID_PATTERN.test(data.libraryId)) {
      throw new HttpsError('not-found', INVALID_INVITE);
    }
    const { libraryId } = data;
    const memberRef = db.doc(paths.member(libraryId, uid));
    const member = await transaction.get(memberRef);
    // Existing members have nothing to redeem, and a retry after a partial failure lands here.
    if (member.exists) {
      return { status: 'already-member' as const, libraryId, role: (member.data() as MemberDoc).role };
    }

    // Applies to the person who used it too, so a removed member cannot rejoin with an old link.
    if (data.redeemedBy !== null) {
      throw new HttpsError('failed-precondition', 'That invite has already been used. Ask for a new one.');
    }
    if (data.expiresAt.toMillis() <= Date.now()) {
      throw new HttpsError('failed-precondition', 'That invite has expired. Ask for a new one.');
    }

    transaction.update(inviteRef, { redeemedBy: uid, redeemedAt: FieldValue.serverTimestamp() });
    const memberDoc: MemberDoc<FieldValue> = {
      email: user.email ?? null,
      displayName: user.displayName ?? null,
      role: 'member',
      joinedAt: FieldValue.serverTimestamp(),
    };
    transaction.create(memberRef, memberDoc);
    return { status: 'joined' as const, libraryId, role: 'member' as Role };
  });

  // Read again rather than reuse `user`: another library may have been joined in the meantime.
  const current = await auth.getUser(uid);
  await auth.setCustomUserClaims(uid, claimsWithRole(current.customClaims, outcome.libraryId, outcome.role));
  return { status: outcome.status, libraryId: outcome.libraryId };
});

/** The role of the person an admin is about to act on, or null when they are not in the library. */
async function targetRole(libraryId: string, uid: string): Promise<Role | null> {
  const member = await getFirestore().doc(paths.member(libraryId, uid)).get();
  return member.exists ? (member.data() as MemberDoc).role : null;
}

function requireTargetUid(value: unknown, caller: Caller, verb: string): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 128 || value.includes('/')) {
    throw new HttpsError('invalid-argument', 'A member ID is required.');
  }
  if (value === caller.uid) throw new HttpsError('failed-precondition', `You cannot ${verb} yourself.`);
  return value;
}

/**
 * Ends someone's membership of a library. Their ID token stops working within
 * the hour and any media token they hold expires within twelve. Their other
 * libraries are untouched.
 */
export const removeMember = onCall<{ libraryId?: unknown; uid?: unknown }>(async (request) => {
  const caller = requireAdmin(request);
  const uid = requireTargetUid(request.data.uid, caller, 'remove');
  const role = await targetRole(caller.libraryId, uid);
  // Without this, an admin of any library could sign anyone at all out by naming them.
  if (role === null) throw new HttpsError('not-found', 'They are not a member of this library.');
  if (role === 'owner') throw new HttpsError('failed-precondition', 'The owner of a library cannot be removed.');
  if (role === 'admin' && caller.role !== 'owner') {
    throw new HttpsError('permission-denied', 'Only the owner can remove an admin.');
  }
  await revokeMembership(getAuth(), getFirestore(), caller.libraryId, uid);
  return { status: 'removed' as const };
});

/** Makes a member an admin of the library, or an admin a member again. Only the owner may. */
export const setMemberRole = onCall<{ libraryId?: unknown; uid?: unknown; role?: unknown }>(async (request) => {
  const caller = requireAdmin(request);
  if (caller.role !== 'owner') throw new HttpsError('permission-denied', 'Only the owner can change who is an admin.');
  const uid = requireTargetUid(request.data.uid, caller, 'change the role of');
  const role = request.data.role;
  if (role !== 'admin' && role !== 'member') throw new HttpsError('invalid-argument', 'The role must be admin or member.');
  if ((await targetRole(caller.libraryId, uid)) === null) throw new HttpsError('not-found', 'They are not a member of this library.');

  const auth = getAuth();
  const user = await auth.getUser(uid);
  await auth.setCustomUserClaims(uid, claimsWithRole(user.customClaims, caller.libraryId, role));
  await getFirestore().doc(paths.member(caller.libraryId, uid)).update({ role });
  return { status: 'changed' as const };
});

/** Changes an item's caption, event and date. `date` is as typed: 1990s, YYYY, YYYY-MM or YYYY-MM-DD; empty for undated. */
export const updateItem = onCall<{ libraryId?: unknown; itemId?: unknown; caption?: unknown; event?: unknown; date?: unknown }>(
  async (request) => {
    const caller = requireAdmin(request);
    const itemId = requireId(request.data.itemId, ITEM_ID_PATTERN, 'An item');
    const { caption, event, date } = request.data;
    if (typeof caption !== 'string' || (event !== null && typeof event !== 'string') || typeof date !== 'string') {
      throw new HttpsError('invalid-argument', 'A caption, an event and a date are required.');
    }
    const taken = date.trim() === '' ? UNDATED : parseDateInput(date);
    if (!taken) throw new HttpsError('invalid-argument', 'That date is not valid. Use 1990s, 1994, 1994-12 or 1994-12-25.');

    let updated;
    try {
      updated = await catalog().editItem(caller.libraryId, itemId, { caption, event, ...taken });
    } catch (error) {
      if (error instanceof HttpsError) throw error;
      throw new HttpsError('invalid-argument', (error as Error).message);
    }
    if (!updated) throw new HttpsError('not-found', 'That item is no longer in the library.');
    return { status: 'updated' as const, bucket: updated.bucket };
  },
);

/** Deletes an item and its files. Members can delete what they added; admins can delete anything. */
export const deleteItem = onCall<{ libraryId?: unknown; itemId?: unknown }>({ secrets: storeSecrets }, async (request) => {
  const caller = requireMember(request);
  const itemId = requireId(request.data.itemId, ITEM_ID_PATTERN, 'An item');
  const items = catalog();
  const item = await items.getItem(caller.libraryId, itemId);
  if (!item) throw new HttpsError('not-found', 'That item is no longer in the library.');
  if (!canAdminister(caller.role) && item.uploadedBy !== caller.uid) {
    throw new HttpsError('permission-denied', 'You can only delete what you added.');
  }
  // The record goes first, so nobody is offered an item whose files are going away.
  await items.removeItem(caller.libraryId, itemId);
  await removeItemObjects(openStore(), caller.libraryId, itemId);
  return { status: 'deleted' as const };
});

const processorUrl = () =>
  EMULATED
    ? `http://127.0.0.1:5001/${PROJECT}/${REGION}/processUpload`
    : `https://${REGION}-${PROJECT}.cloudfunctions.net/processUpload`;

/**
 * Sets the processor going on an upload and returns as soon as it has said it
 * started. The processor carries on by itself after this call hangs up.
 */
async function startProcessor(libraryId: string, uploadId: string): Promise<boolean> {
  const url = processorUrl();
  let headers = new Headers();
  if (!EMULATED) {
    // Only this service account may call the processor. The token proves that is who is calling.
    const { GoogleAuth } = await import('google-auth-library');
    const client = await new GoogleAuth().getIdTokenClient(url);
    // Depending on the library's version this is a Headers object or a plain one. Either can be copied this way.
    headers = new Headers(await client.getRequestHeaders(url));
    if (!headers.has('authorization')) console.error('No identity token to start the processor with.');
  }
  headers.set('Content-Type', 'application/json');
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 20_000);
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({ libraryId, uploadId }),
      signal: abort.signal,
    });
    if (response.status !== 202) console.error(`The processor answered ${response.status} for upload ${uploadId}.`);
    return response.status === 202;
  } catch (error) {
    // No word either way. If it did not start, the upload stays waiting and can be started again.
    console.error(`The processor could not be reached for upload ${uploadId}.`, error);
    return false;
  } finally {
    clearTimeout(timer);
    abort.abort();
  }
}

/**
 * Called by the browser once every part of a file has arrived, and again to
 * retry one that failed. Checks the file is there, then starts the processor.
 */
export const completeUpload = onCall<{ libraryId?: unknown; uploadId?: unknown }>({ secrets: storeSecrets }, async (request) => {
  const caller = requireMember(request);
  const uploadId = requireId(request.data.uploadId, UPLOAD_ID_PATTERN, 'An upload');
  const ref = getFirestore().doc(paths.upload(caller.libraryId, uploadId));
  const snapshot = await ref.get();
  if (!snapshot.exists) throw new HttpsError('not-found', 'That upload is not known.');
  const upload = snapshot.data() as UploadDoc<Timestamp>;
  if (upload.uploadedBy !== caller.uid && !canAdminister(caller.role)) {
    throw new HttpsError('permission-denied', 'That upload belongs to someone else.');
  }

  if (upload.status === 'ready' || upload.status === 'duplicate') return { status: upload.status };
  if (upload.status === 'processing' && Date.now() - upload.updatedAt.toMillis() < PROCESSING_STALE_MS) {
    return { status: upload.status };
  }
  if (upload.status === 'uploading') {
    const store = openStore();
    const bytes = await store.size(uploadKey(caller.libraryId, uploadId));
    if (bytes !== upload.bytes) throw new HttpsError('failed-precondition', 'The file has not finished uploading.');
    // The still of a Live Photo waits for its clip, so the two are never prepared apart.
    const live = uploadLiveOf(upload, uploadId);
    if (live && (await store.size(uploadKey(caller.libraryId, live.uploadId))) !== live.bytes) {
      throw new HttpsError('failed-precondition', 'The file has not finished uploading.');
    }
    await ref.update({ status: 'uploaded', updatedAt: FieldValue.serverTimestamp() });
  }
  const started = await startProcessor(caller.libraryId, uploadId);
  return { status: 'uploaded' as const, started };
});

/** Forgets an upload: one that failed, one that was a duplicate, or one that is finished and acknowledged. */
export const discardUpload = onCall<{ libraryId?: unknown; uploadId?: unknown }>({ secrets: storeSecrets }, async (request) => {
  const caller = requireMember(request);
  const uploadId = requireId(request.data.uploadId, UPLOAD_ID_PATTERN, 'An upload');
  const snapshot = await getFirestore().doc(paths.upload(caller.libraryId, uploadId)).get();
  if (!snapshot.exists) return { status: 'discarded' as const };
  const upload = snapshot.data() as UploadDoc<Timestamp>;
  if (upload.uploadedBy !== caller.uid && !canAdminister(caller.role)) {
    throw new HttpsError('permission-denied', 'That upload belongs to someone else.');
  }
  if (upload.status === 'processing' && Date.now() - upload.updatedAt.toMillis() < PROCESSING_STALE_MS) {
    throw new HttpsError('failed-precondition', 'That file is being prepared right now.');
  }
  await discardUploadFiles({ catalog: catalog(), store: openStore() }, caller.libraryId, uploadId);
  return { status: 'discarded' as const };
});

/** Uses the ffmpeg that ships with the function, where there is one. Otherwise the system's. */
async function useBundledFfmpeg(): Promise<void> {
  if (process.env.FFMPEG_PATH) return;
  try {
    const bundled = (await import('ffmpeg-ffprobe-static')) as { ffmpegPath?: string | null; ffprobePath?: string | null };
    if (bundled.ffmpegPath && bundled.ffprobePath && existsSync(bundled.ffmpegPath) && existsSync(bundled.ffprobePath)) {
      process.env.FFMPEG_PATH = bundled.ffmpegPath;
      process.env.FFPROBE_PATH = bundled.ffprobePath;
    }
  } catch {
    // Not installed, as on a developer's machine. The system's ffmpeg is used.
  }
}

/** Leaves room to finish cleanly before the platform's one-hour limit. */
const PROCESSOR_BUDGET_MS = 50 * 60 * 1000;
/** An upload left waiting this long was never picked up, and is swept up by the next run. */
const ORPHAN_AFTER_MS = 3 * 60 * 1000;

/**
 * Prepares one upload: makes the viewing copies, files the original, and adds
 * the item to the library. Runs for as long as a video takes to encode.
 *
 * Not public. Only this project's service account may call it, which
 * `completeUpload` does on a member's behalf after checking who they are.
 */
export const processUpload = onRequest(
  {
    invoker: EMULATED ? 'private' : [SERVICE_ACCOUNT],
    secrets: storeSecrets,
    timeoutSeconds: 3600,
    memory: '8GiB',
    cpu: 4,
    // One at a time: an encode uses every core and most of the memory.
    concurrency: 1,
    maxInstances: 10,
  },
  async (request, response) => {
    const { libraryId, uploadId } = (request.body ?? {}) as { libraryId?: unknown; uploadId?: unknown };
    if (
      request.method !== 'POST' ||
      typeof libraryId !== 'string' ||
      !LIBRARY_ID_PATTERN.test(libraryId) ||
      typeof uploadId !== 'string' ||
      !UPLOAD_ID_PATTERN.test(uploadId)
    ) {
      response.status(400).send('bad request');
      return;
    }

    // Answer straight away, so the caller knows the work has begun and can hang up.
    response.status(202).setHeader('Content-Type', 'text/plain');
    response.write('started\n');

    const startedAt = Date.now();
    const processor = {
      catalog: catalog(),
      store: openStore(),
      maxVideoSec: MAX_CLOUD_VIDEO_SEC,
      log: (line: string) => console.log(`[${libraryId}] ${line}`),
    };
    try {
      await useBundledFfmpeg();
      const outcome = await runUpload(processor, libraryId, uploadId);
      console.log(`[${libraryId}] upload ${uploadId}: ${outcome}`);

      // Sweep up uploads whose start signal went astray, while there is time.
      const waiting = await getFirestore().collection(paths.uploads(libraryId)).where('status', '==', 'uploaded').limit(20).get();
      for (const doc of waiting.docs) {
        if (Date.now() - startedAt > PROCESSOR_BUDGET_MS / 2) break;
        const updatedAt = (doc.get('updatedAt') as Timestamp | undefined)?.toMillis() ?? 0;
        if (Date.now() - updatedAt < ORPHAN_AFTER_MS) continue;
        console.log(`[${libraryId}] upload ${doc.id} (swept up): ${await runUpload(processor, libraryId, doc.id)}`);
      }
    } catch (error) {
      console.error(`[${libraryId}] upload ${uploadId} failed outside processing`, error);
    } finally {
      response.end('done\n');
    }
  },
);
