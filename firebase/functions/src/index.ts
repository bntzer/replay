import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { FieldValue, getFirestore, type Timestamp } from 'firebase-admin/firestore';
import { setGlobalOptions } from 'firebase-functions/v2';
import { HttpsError, onCall, onRequest, type CallableRequest } from 'firebase-functions/v2/https';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import { defineSecret } from 'firebase-functions/params';
import {
  FACE_ID_PATTERN,
  INVITE_CODE_PATTERN,
  DUPE_GROUP_ID_PATTERN,
  CHAPTERS_MAX,
  CHAPTER_TITLE_MAX_LENGTH,
  EVENT_MAX_LENGTH,
  ITEM_FLAGS,
  ITEM_ID_PATTERN,
  LIBRARY_ID_PATTERN,
  MAX_CLOUD_VIDEO_SEC,
  PERSON_ID_PATTERN,
  SEARCH_QUERY_MAX_LENGTH,
  UNDATED,
  UPLOAD_ID_PATTERN,
  canAdminister,
  listPeople,
  listTags,
  parseDateInput,
  parseSearchQuery,
  paths,
  roleIn,
  uploadKey,
  uploadLiveOf,
  type AiSettingsDoc,
  type InviteDoc,
  type ItemFlag,
  type EditDoc,
  type MemberDoc,
  type PeopleSummaryDoc,
  type ReplayClaims,
  type Role,
  type TagsSummaryDoc,
  type UploadDoc,
} from '@replay/shared';
import {
  Analyzer,
  Catalog,
  MAX_CLEANUP_ITEMS,
  acceptDate as acceptDateEdit,
  recountCleanup,
  cleanupDirtyLibraries,
  dismissFlag,
  dismissMerge as dismissMergeEdit,
  blockTag as blockTagEdit,
  drawFace as drawFaceEdit,
  editItems as editItemsEdit,
  editChapters as editChaptersEdit,
  type ChapterInput,
  renameTag as renameTagEdit,
  tagItems as tagItemsEdit,
  geminiCaptioner,
  markCleanupDirty,
  reviewLibrary,
  settleDupes as settleDupeGroup,
  LocalStore,
  PROCESSING_STALE_MS,
  PeopleEditError,
  R2Store,
  claimsWithRole,
  confirmFaces as confirmFaceEdits,
  dirtyLibraries,
  discardUpload as discardUploadFiles,
  ignoreFaces as ignoreFaceEdits,
  mergePeople as mergePeopleEdit,
  nameFaces as nameFaceEdits,
  processUpload as runUpload,
  reclusterLibrary,
  rejectFaces as rejectFaceEdits,
  removeItemObjects,
  mapConcurrent,
  revokeMembership,
  searchItems,
  splitPerson as splitPersonEdit,
  undoEdit as undoPeopleEdit,
  updatePerson as updatePersonEdit,
  storeModelFetcher,
  type MediaStore,
  type R2Config,
} from '@replay/pipeline';
import { Vision, ortDotProducts } from '@replay/vision';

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

let analyzer: Analyzer | null = null;
/** One per instance: its models take a few seconds to load and are kept between requests. */
function openAnalyzer(): Analyzer {
  analyzer ??= new Analyzer({
    db: getFirestore(),
    store: openStore(),
    vision: new Vision({ fetchModel: storeModelFetcher(openStore()) }),
    // Used only for libraries whose owner turned cloud captions on. The emulators never send pictures out.
    captioner: EMULATED || !PROJECT ? null : geminiCaptioner({ project: PROJECT, location: process.env.REPLAY_VERTEX_LOCATION || undefined, model: process.env.REPLAY_CAPTION_MODEL || undefined }),
    log: (line) => console.log(line),
  });
  return analyzer;
}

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

/**
 * Turns cloud captions on or off. Only the owner may: it sends the family's
 * pictures, though never who is in them, to Gemini in this project.
 */
export const setAiSettings = onCall<{ libraryId?: unknown; cloudCaptions?: unknown }>(async (request) => {
  const caller = requireMember(request);
  if (caller.role !== 'owner') throw new HttpsError('permission-denied', 'Only the owner of the library can choose that.');
  const cloudCaptions = request.data.cloudCaptions;
  if (typeof cloudCaptions !== 'boolean') throw new HttpsError('invalid-argument', 'Say whether to caption pictures in the cloud.');
  const settings: AiSettingsDoc<FieldValue> = { cloudCaptions, updatedBy: caller.uid, updatedAt: FieldValue.serverTimestamp() };
  await getFirestore().doc(paths.aiSettings(caller.libraryId)).set(settings, { merge: true });
  analyzer?.forgetSettings(caller.libraryId);
  return { cloudCaptions };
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

/** Faces one call may change: a screen of the batch review. */
const MAX_FACES_PER_CALL = 500;

function requireFaceIds(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_FACES_PER_CALL || !value.every((id) => typeof id === 'string' && FACE_ID_PATTERN.test(id))) {
    throw new HttpsError('invalid-argument', `Between 1 and ${MAX_FACES_PER_CALL} faces are required.`);
  }
  return [...new Set(value as string[])];
}

const optionalPersonId = (value: unknown) => (value === undefined || value === null ? undefined : requireId(value, PERSON_ID_PATTERN, 'A person'));

async function peopleEdit<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof PeopleEditError) throw new HttpsError(error.code, error.message);
    throw error;
  }
}

/** Long enough to move every face of a big group. */
const PEOPLE_EDIT_OPTIONS = { timeoutSeconds: 540, memory: '1GiB' as const };

/** Says who faces are: an existing person by ID, or a person by name, made if there is nobody of that name. Also moves faces between people. */
export const nameFaces = onCall<{ libraryId?: unknown; faceIds?: unknown; personId?: unknown; name?: unknown }>(PEOPLE_EDIT_OPTIONS, async (request) => {
  const caller = requireMember(request);
  const faceIds = requireFaceIds(request.data.faceIds);
  const personId = optionalPersonId(request.data.personId);
  if (!personId && typeof request.data.name !== 'string') throw new HttpsError('invalid-argument', 'A person or a name is required.');
  return peopleEdit(() => nameFaceEdits(getFirestore(), caller.libraryId, caller.uid, { faceIds, personId, name: request.data.name as string | undefined }));
});

/** Says faces the clustering put with someone really are them. */
export const confirmFaces = onCall<{ libraryId?: unknown; faceIds?: unknown; personId?: unknown }>(PEOPLE_EDIT_OPTIONS, async (request) => {
  const caller = requireMember(request);
  const faceIds = requireFaceIds(request.data.faceIds);
  const personId = requireId(request.data.personId, PERSON_ID_PATTERN, 'A person');
  return peopleEdit(() => confirmFaceEdits(getFirestore(), caller.libraryId, caller.uid, { faceIds, personId }));
});

/** "Not this person". */
export const rejectFaces = onCall<{ libraryId?: unknown; faceIds?: unknown; personId?: unknown }>(PEOPLE_EDIT_OPTIONS, async (request) => {
  const caller = requireMember(request);
  const faceIds = requireFaceIds(request.data.faceIds);
  const personId = requireId(request.data.personId, PERSON_ID_PATTERN, 'A person');
  return peopleEdit(() => rejectFaceEdits(getFirestore(), caller.libraryId, caller.uid, { faceIds, personId }));
});

/** "Not a face", or a face after all. */
export const ignoreFaces = onCall<{ libraryId?: unknown; faceIds?: unknown; ignored?: unknown }>(PEOPLE_EDIT_OPTIONS, async (request) => {
  const caller = requireMember(request);
  const faceIds = requireFaceIds(request.data.faceIds);
  if (typeof request.data.ignored !== 'boolean') throw new HttpsError('invalid-argument', 'Ignored is true or false.');
  const ignored = request.data.ignored;
  return peopleEdit(() => ignoreFaceEdits(getFirestore(), caller.libraryId, caller.uid, { faceIds, ignored }));
});

/** Name, other names, year of birth, relationship, member account, cover face, hidden. */
export const updatePerson = onCall<{ libraryId?: unknown; personId?: unknown; changes?: unknown }>(PEOPLE_EDIT_OPTIONS, async (request) => {
  const caller = requireMember(request);
  const personId = requireId(request.data.personId, PERSON_ID_PATTERN, 'A person');
  const changes = request.data.changes;
  if (typeof changes !== 'object' || changes === null || Array.isArray(changes)) throw new HttpsError('invalid-argument', 'Changes are required.');
  return peopleEdit(() => updatePersonEdit(getFirestore(), caller.libraryId, caller.uid, personId, changes));
});

/**
 * Makes several people one; undone with `undoEdit`. Admins may merge anyone.
 * Members may fold groups nobody has named into a person, which is only
 * saying who those faces are.
 */
export const mergePeople = onCall<{ libraryId?: unknown; from?: unknown; into?: unknown }>(PEOPLE_EDIT_OPTIONS, async (request) => {
  const caller = requireMember(request);
  const into = requireId(request.data.into, PERSON_ID_PATTERN, 'A person to merge into');
  const from = request.data.from;
  if (!Array.isArray(from) || from.length === 0 || from.length > 20 || !from.every((id) => typeof id === 'string' && PERSON_ID_PATTERN.test(id))) {
    throw new HttpsError('invalid-argument', 'Between 1 and 20 people to merge are required.');
  }
  const db = getFirestore();
  if (!canAdminister(caller.role)) {
    const people = await db.getAll(...(from as string[]).map((id) => db.doc(paths.person(caller.libraryId, id))));
    if (people.some((person) => person.get('name'))) throw new HttpsError('permission-denied', 'Only an admin can merge people who have names.');
  }
  return peopleEdit(() => mergePeopleEdit(db, caller.libraryId, caller.uid, { from: from as string[], into }));
});

/** Moves faces off into a new person. Admins only. */
export const splitPerson = onCall<{ libraryId?: unknown; faceIds?: unknown; name?: unknown }>(PEOPLE_EDIT_OPTIONS, async (request) => {
  const caller = requireAdmin(request);
  const faceIds = requireFaceIds(request.data.faceIds);
  const name = request.data.name;
  if (name !== undefined && name !== null && typeof name !== 'string') throw new HttpsError('invalid-argument', 'That name is not valid.');
  return peopleEdit(() => splitPersonEdit(getFirestore(), caller.libraryId, caller.uid, { faceIds, name: name ?? undefined }));
});

/** Undoes a change to faces or people. Whoever made it may, and so may admins. */
export const undoEdit = onCall<{ libraryId?: unknown; editId?: unknown }>(PEOPLE_EDIT_OPTIONS, async (request) => {
  const caller = requireMember(request);
  const editId = requireId(request.data.editId, /^[A-Za-z0-9]{20}$/, 'A change');
  const db = getFirestore();
  const edit = (await db.doc(paths.edit(caller.libraryId, editId)).get()).data() as EditDoc | undefined;
  if (!edit) throw new HttpsError('not-found', 'That change is not in this library.');
  if (edit.by !== caller.uid && !canAdminister(caller.role)) throw new HttpsError('permission-denied', 'Only an admin can undo someone else’s change.');
  return peopleEdit(() => undoPeopleEdit(db, caller.libraryId, caller.uid, editId));
});

let callVision: Vision | null = null;
/** The models callables need, loaded on first use and kept for the instance. */
const visionForCalls = () => (callVision ??= new Vision({ fetchModel: storeModelFetcher(openStore()) }));

/** Recent queries' text embeddings: a family searches for the same few things. */
const queryVectors = new Map<string, Float32Array>();
const QUERY_VECTORS_KEPT = 500;

async function embedQuery(text: string): Promise<Float32Array> {
  const known = queryVectors.get(text);
  if (known) {
    queryVectors.delete(text);
    queryVectors.set(text, known);
    return known;
  }
  const started = Date.now();
  const [vector] = await visionForCalls().embedTexts([text]);
  console.log(`search: embedded the words in ${Date.now() - started} ms`);
  queryVectors.set(text, vector!);
  if (queryVectors.size > QUERY_VECTORS_KEPT) queryVectors.delete(queryVectors.keys().next().value!);
  return vector!;
}

/**
 * Photos and videos that answer a search: the people, dates, kind and tags it
 * names, then what is in the pictures for whatever words are left. Answers
 * with item IDs, best first, and with how it read the query.
 */
export const searchLibrary = onCall<{ libraryId?: unknown; query?: unknown }>(
  { memory: '1GiB', timeoutSeconds: 60, secrets: storeSecrets },
  async (request) => {
    const caller = requireMember(request);
    const query = request.data.query;
    if (typeof query !== 'string' || query.trim() === '' || query.length > SEARCH_QUERY_MAX_LENGTH) {
      throw new HttpsError('invalid-argument', `A search of up to ${SEARCH_QUERY_MAX_LENGTH} characters is required.`);
    }
    const db = getFirestore();
    const [people, tags] = await Promise.all([
      db.doc(paths.peopleSummary(caller.libraryId)).get(),
      db.doc(paths.tagsSummary(caller.libraryId)).get(),
    ]);
    const plan = parseSearchQuery(query, {
      people: listPeople(people.data() as PeopleSummaryDoc | undefined, { hidden: true }),
      tags: listTags(tags.data() as TagsSummaryDoc | undefined),
    });
    const outcome = await searchItems(db, caller.libraryId, plan, embedQuery, (line) => console.log(line));
    return { plan, ...outcome };
  },
);

/** Where the emulated functions listen, from the emulator hub: not always the default port. */
async function emulatedFunctionsHost(): Promise<string> {
  const hub = process.env.FIREBASE_EMULATOR_HUB;
  if (!hub) return '127.0.0.1:5001';
  const emulators = (await (await fetch(`http://${hub}/emulators`)).json()) as { functions?: { host: string; port: number } };
  return emulators.functions ? `${emulators.functions.host}:${emulators.functions.port}` : '127.0.0.1:5001';
}

const processorUrl = async () =>
  EMULATED
    ? `http://${await emulatedFunctionsHost()}/${PROJECT}/${REGION}/processUpload`
    : `https://${REGION}-${PROJECT}.cloudfunctions.net/processUpload`;

/**
 * Sets the processor going on an upload and returns as soon as it has said it
 * started. The processor carries on by itself after this call hangs up.
 */
async function startProcessor(libraryId: string, uploadId: string): Promise<boolean> {
  const url = await processorUrl();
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
      analyzer: openAnalyzer(),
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

/**
 * Groups every face into people again, in libraries where faces were found or
 * people changed since the last time. New faces are recognised as they come
 * in; this finds the people among the faces that were not.
 */
export const regroupPeople = onSchedule(
  { schedule: 'every day 03:00', timeoutSeconds: 1800, memory: '4GiB', cpu: 2, maxInstances: 1 },
  async () => {
    const db = getFirestore();
    const similarity = await ortDotProducts();
    for (const libraryId of await dirtyLibraries(db)) {
      const result = await reclusterLibrary(db, libraryId, { similarity, log: (line) => console.log(`[${libraryId}] ${line}`) });
      console.log(`[${libraryId}] regrouped`, result);
      // Dates are checked against people, who may have changed.
      await markCleanupDirty(db, libraryId);
    }
  },
);

/** Every night, after people are regrouped, the cleanup queues of libraries with anything new. */
export const reviewCleanup = onSchedule(
  { schedule: 'every day 04:00', timeoutSeconds: 1800, memory: '4GiB', cpu: 2, maxInstances: 1 },
  async () => {
    const db = getFirestore();
    for (const libraryId of await cleanupDirtyLibraries(db)) {
      console.log(`[${libraryId}] reviewed`, await reviewLibrary(db, libraryId, { log: (line) => console.log(`[${libraryId}] ${line}`) }));
    }
  },
);

function requireItemIds(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_CLEANUP_ITEMS || !value.every((id) => typeof id === 'string' && ITEM_ID_PATTERN.test(id))) {
    throw new HttpsError('invalid-argument', `Between 1 and ${MAX_CLEANUP_ITEMS} items are required.`);
  }
  return [...new Set(value as string[])];
}

/** Keeps items a cleanup queue put up, so they are not put up for it again. */
export const dismissFlags = onCall<{ libraryId?: unknown; itemIds?: unknown; flag?: unknown }>(async (request) => {
  const caller = requireAdmin(request);
  const itemIds = requireItemIds(request.data.itemIds);
  const flag = request.data.flag;
  if (typeof flag !== 'string' || !ITEM_FLAGS.includes(flag as ItemFlag)) throw new HttpsError('invalid-argument', 'A queue is required.');
  return peopleEdit(() => dismissFlag(getFirestore(), caller.libraryId, caller.uid, itemIds, flag as ItemFlag));
});

/** Settles a group of duplicates: keeps some, and deletes the rest with their files. */
export const settleDupes = onCall<{ libraryId?: unknown; groupId?: unknown; keep?: unknown }>(
  { secrets: storeSecrets, timeoutSeconds: 300 },
  async (request) => {
    const caller = requireAdmin(request);
    const groupId = requireId(request.data.groupId, DUPE_GROUP_ID_PATTERN, 'A group of duplicates');
    const keep = requireItemIds(request.data.keep);
    return peopleEdit(() => settleDupeGroup(getFirestore(), openStore(), caller.libraryId, caller.uid, groupId, keep));
  },
);

/** Dates an item as its faces suggest. */
export const acceptDate = onCall<{ libraryId?: unknown; itemId?: unknown }>(async (request) => {
  const caller = requireAdmin(request);
  const itemId = requireId(request.data.itemId, ITEM_ID_PATTERN, 'An item');
  return peopleEdit(() => acceptDateEdit(getFirestore(), caller.libraryId, caller.uid, itemId));
});

/** Deletes a screen of a cleanup queue at once, files and all. */
export const deleteItems = onCall<{ libraryId?: unknown; itemIds?: unknown }>({ secrets: storeSecrets, timeoutSeconds: 300 }, async (request) => {
  const caller = requireAdmin(request);
  const itemIds = requireItemIds(request.data.itemIds);
  const items = catalog();
  let deleted = 0;
  await mapConcurrent(itemIds, 4, async (itemId) => {
    if (!(await items.removeItem(caller.libraryId, itemId))) return;
    await removeItemObjects(openStore(), caller.libraryId, itemId);
    deleted++;
  });
  if (deleted > 0) await recountCleanup(getFirestore(), caller.libraryId);
  return { deleted };
});

/** Marks a face the detector missed, around a box the person drew, and says who it is. */
export const drawFace = onCall<{ libraryId?: unknown; itemId?: unknown; box?: unknown; sec?: unknown; personId?: unknown; name?: unknown }>(
  { ...PEOPLE_EDIT_OPTIONS, timeoutSeconds: 120, secrets: storeSecrets },
  async (request) => {
    const caller = requireMember(request);
    const itemId = requireId(request.data.itemId, ITEM_ID_PATTERN, 'An item');
    const personId = optionalPersonId(request.data.personId);
    if (!personId && typeof request.data.name !== 'string') throw new HttpsError('invalid-argument', 'A person or a name is required.');
    return peopleEdit(() =>
      drawFaceEdit({ db: getFirestore(), store: openStore(), vision: visionForCalls() }, caller.libraryId, caller.uid, {
        itemId,
        box: request.data.box,
        sec: request.data.sec,
        personId,
        name: request.data.name,
      }),
    );
  },
);

/** Adds tags to items or takes them off. Any member may, as with faces. */
export const tagItems = onCall<{ libraryId?: unknown; itemIds?: unknown; add?: unknown; remove?: unknown }>(PEOPLE_EDIT_OPTIONS, async (request) => {
  const caller = requireMember(request);
  const itemIds = requireItemIds(request.data.itemIds);
  return peopleEdit(() => tagItemsEdit(getFirestore(), caller.libraryId, caller.uid, { itemIds, add: request.data.add, remove: request.data.remove }));
});

/** Renames a tag on every item, or merges it into another. */
export const renameTag = onCall<{ libraryId?: unknown; tag?: unknown; into?: unknown }>(PEOPLE_EDIT_OPTIONS, async (request) => {
  const caller = requireAdmin(request);
  return peopleEdit(() => renameTagEdit(getFirestore(), caller.libraryId, caller.uid, { tag: request.data.tag, into: request.data.into }));
});

/** Stops the analysis suggesting a tag, or lets it again. */
export const blockTag = onCall<{ libraryId?: unknown; tag?: unknown; blocked?: unknown }>(PEOPLE_EDIT_OPTIONS, async (request) => {
  const caller = requireAdmin(request);
  return peopleEdit(() => blockTagEdit(getFirestore(), caller.libraryId, caller.uid, { tag: request.data.tag, blocked: request.data.blocked }));
});

/** Gives a selection of items one date or one event. */
export const editItems = onCall<{ libraryId?: unknown; itemIds?: unknown; date?: unknown; event?: unknown }>(PEOPLE_EDIT_OPTIONS, async (request) => {
  const caller = requireAdmin(request);
  const itemIds = requireItemIds(request.data.itemIds);
  const { date, event } = request.data;
  if (date !== undefined && typeof date !== 'string') throw new HttpsError('invalid-argument', 'A date is written as text.');
  if (event !== undefined && event !== null && (typeof event !== 'string' || event.length > EVENT_MAX_LENGTH)) {
    throw new HttpsError('invalid-argument', `An event name is up to ${EVENT_MAX_LENGTH} characters.`);
  }
  const taken = date === undefined ? undefined : date.trim() === '' ? UNDATED : parseDateInput(date);
  if (taken === null) throw new HttpsError('invalid-argument', 'That date is not valid. Use 1990s, 1994, 1994-12 or 1994-12-25.');
  const named = event === undefined ? undefined : (event?.replace(/\s+/g, ' ').trim() || null);
  return peopleEdit(() => editItemsEdit(getFirestore(), caller.libraryId, caller.uid, { itemIds, date: taken, event: named }));
});

/** Renames, dates, adds or takes away a video's chapters. Admins only, as with an item's date. */
export const editChapters = onCall<{ libraryId?: unknown; itemId?: unknown; chapters?: unknown }>(PEOPLE_EDIT_OPTIONS, async (request) => {
  const caller = requireAdmin(request);
  const itemId = requireId(request.data.itemId, ITEM_ID_PATTERN, 'A video');
  const raw = request.data.chapters;
  if (!Array.isArray(raw) || raw.length > CHAPTERS_MAX) throw new HttpsError('invalid-argument', `Up to ${CHAPTERS_MAX} chapters are required.`);
  const chapters: ChapterInput[] = raw.map((entry: unknown) => {
    const { startSec, title, date, event } = (entry ?? {}) as Record<string, unknown>;
    if (typeof startSec !== 'number' || !Number.isFinite(startSec)) throw new HttpsError('invalid-argument', 'Each chapter needs a start time.');
    if (typeof title !== 'string' || title.length > CHAPTER_TITLE_MAX_LENGTH) {
      throw new HttpsError('invalid-argument', `A chapter's name is up to ${CHAPTER_TITLE_MAX_LENGTH} characters.`);
    }
    if (typeof date !== 'string') throw new HttpsError('invalid-argument', 'A date is written as text.');
    const taken = date.trim() === '' ? UNDATED : parseDateInput(date);
    if (taken === null) throw new HttpsError('invalid-argument', 'That date is not valid. Use 1990s, 1994, 1994-12 or 1994-12-25.');
    if (event !== null && (typeof event !== 'string' || event.length > EVENT_MAX_LENGTH)) {
      throw new HttpsError('invalid-argument', `An event name is up to ${EVENT_MAX_LENGTH} characters.`);
    }
    return {
      startSec: Math.round(startSec * 10) / 10,
      title: title.replace(/\s+/g, ' ').trim(),
      ...taken,
      event: event?.replace(/\s+/g, ' ').trim() || null,
    };
  });
  return peopleEdit(() => editChaptersEdit(getFirestore(), caller.libraryId, caller.uid, { itemId, chapters }));
});

/** Says two people the clustering put up as maybe one are two. */
export const dismissMerge = onCall<{ libraryId?: unknown; a?: unknown; b?: unknown }>(async (request) => {
  const caller = requireAdmin(request);
  const a = requireId(request.data.a, PERSON_ID_PATTERN, 'A person');
  const b = requireId(request.data.b, PERSON_ID_PATTERN, 'A person');
  await dismissMergeEdit(getFirestore(), caller.libraryId, a, b);
  return { status: 'dismissed' as const };
});
