import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { Timestamp, getFirestore } from 'firebase-admin/firestore';
import sharp from 'sharp';
import { beforeAll, describe, expect, it } from 'vitest';
import { generateInviteCode, generateLibraryId, generateUploadId, type ItemDoc, type Role } from '@replay/shared';
import { Catalog, SummaryDelta } from '@replay/pipeline';

// `firebase emulators:exec` points the Admin SDK at the emulators through the environment.
const PROJECT = 'demo-replay';
const AUTH_URL = `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1`;
const FUNCTIONS_URL = `http://127.0.0.1:5001/${PROJECT}/us-central1`;
/** Where the emulated functions keep media. The same default as in the functions themselves. */
const STORE = process.env.REPLAY_LOCAL_STORE ?? path.join(os.tmpdir(), 'replay-emulator-store');

if (getApps().length === 0) initializeApp({ projectId: PROJECT });
const auth = getAuth();
const db = getFirestore();
const catalog = new Catalog(db);

interface Account {
  uid: string;
  email: string;
  idToken: string;
}

let counter = 0;

async function authRequest(action: string, email: string): Promise<Account> {
  const response = await fetch(`${AUTH_URL}/accounts:${action}?key=fake-api-key`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: 'correct horse battery', returnSecureToken: true }),
  });
  const body = (await response.json()) as { localId: string; idToken: string };
  if (!response.ok) throw new Error(`auth emulator: ${JSON.stringify(body)}`);
  return { uid: body.localId, email, idToken: body.idToken };
}

const signUp = (name: string) => authRequest('signUp', `${name}-${++counter}-${Date.now()}@example.com`);
/** Signing in again yields an ID token that carries the latest claims. */
const signIn = (account: Account) => authRequest('signInWithPassword', account.email);

/** A new account that already holds a role in a library, the way the CLI or an invite would leave it. */
async function signUpAs(libraryId: string, role: Role, name: string = role): Promise<Account> {
  const account = await signUp(name);
  await auth.setCustomUserClaims(account.uid, { libs: { [libraryId]: role } });
  await db.doc(`libraries/${libraryId}/members/${account.uid}`).set({
    email: account.email,
    displayName: null,
    role,
    joinedAt: Timestamp.now(),
  });
  return signIn(account);
}

const createLibrary = (name: string) => catalog.createLibrary(name, null, generateLibraryId());

async function createInvite(libraryId: string, overrides: Record<string, unknown> = {}): Promise<string> {
  const code = generateInviteCode();
  await db.doc(`invites/${code}`).set({
    libraryId,
    label: 'Test invite',
    createdBy: 'admin',
    createdAt: Timestamp.now(),
    expiresAt: Timestamp.fromMillis(Date.now() + 86_400_000),
    redeemedBy: null,
    redeemedAt: null,
    ...overrides,
  });
  return code;
}

interface CallResult {
  httpStatus: number;
  result?: { status: string; [key: string]: unknown };
  error?: { status: string; message: string };
}

async function callFunction(name: string, data: unknown, account?: Account): Promise<CallResult> {
  const response = await fetch(`${FUNCTIONS_URL}/${name}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(account ? { Authorization: `Bearer ${account.idToken}` } : {}),
    },
    body: JSON.stringify({ data }),
  });
  return { httpStatus: response.status, ...((await response.json()) as object) };
}

const claimsOf = async (account: Account) => (await auth.getUser(account.uid)).customClaims ?? {};
const memberDoc = (libraryId: string, account: Account) => db.doc(`libraries/${libraryId}/members/${account.uid}`).get();

async function waitFor<T>(what: string, read: () => Promise<T | null | undefined | false>, timeoutMs = 60_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

/** Films for the Live Photo tests are made with ffmpeg, as the pipeline's own tests are. */
const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;

let smiths: string;
let joneses: string;

beforeAll(async () => {
  // The functions emulator loads code lazily. Give the first call time to warm up.
  await callFunction('redeemInvite', {});
  smiths = await createLibrary('The Smiths');
  joneses = await createLibrary('The Joneses');
});

describe('redeemInvite', () => {
  it('makes the caller a member of the invite\'s library and uses up the invite', async () => {
    const account = await signUp('grandma');
    const code = await createInvite(smiths);

    const response = await callFunction('redeemInvite', { code }, account);
    expect(response).toMatchObject({ httpStatus: 200, result: { status: 'joined', libraryId: smiths } });

    expect(await claimsOf(account)).toEqual({ libs: { [smiths]: 'member' } });
    const member = (await memberDoc(smiths, account)).data();
    expect(member).toMatchObject({ email: account.email, role: 'member' });
    expect(member?.joinedAt).toBeInstanceOf(Timestamp);
    expect((await memberDoc(joneses, account)).exists).toBe(false);
    const invite = (await db.doc(`invites/${code}`).get()).data();
    expect(invite).toMatchObject({ redeemedBy: account.uid });
    expect(invite?.redeemedAt).toBeInstanceOf(Timestamp);

    // Opening the link a second time is harmless.
    const again = await callFunction('redeemInvite', { code }, account);
    expect(again).toMatchObject({ httpStatus: 200, result: { status: 'already-member' } });
    expect(await claimsOf(account)).toEqual({ libs: { [smiths]: 'member' } });
  });

  it('lets one person belong to two families, each with its own role', async () => {
    const account = await signUpAs(smiths, 'admin', 'aunt');
    const response = await callFunction('redeemInvite', { code: await createInvite(joneses) }, account);
    expect(response).toMatchObject({ result: { status: 'joined', libraryId: joneses } });
    expect(await claimsOf(account)).toEqual({ libs: { [smiths]: 'admin', [joneses]: 'member' } });
  });

  it('requires a signed-in caller', async () => {
    const code = await createInvite(smiths);
    const response = await callFunction('redeemInvite', { code });
    expect(response).toMatchObject({ httpStatus: 401, error: { status: 'UNAUTHENTICATED' } });
    expect((await db.doc(`invites/${code}`).get()).get('redeemedBy')).toBeNull();
  });

  it('rejects malformed, unknown, used and expired codes without granting access', async () => {
    const account = await signUp('eve');
    const used = await createInvite(smiths, { redeemedBy: 'someone-else', redeemedAt: Timestamp.now() });
    const expired = await createInvite(smiths, { expiresAt: Timestamp.fromMillis(Date.now() - 1000) });
    const noLibrary = await createInvite(smiths, { libraryId: '../../somewhere' });

    const cases: Array<[unknown, string]> = [
      [{}, 'INVALID_ARGUMENT'],
      [{ code: 42 }, 'INVALID_ARGUMENT'],
      [{ code: '../members/admin' }, 'INVALID_ARGUMENT'],
      [{ code: generateInviteCode() }, 'NOT_FOUND'],
      [{ code: noLibrary }, 'NOT_FOUND'],
      [{ code: used }, 'FAILED_PRECONDITION'],
      [{ code: expired }, 'FAILED_PRECONDITION'],
    ];
    for (const [data, status] of cases) {
      expect(await callFunction('redeemInvite', data, account)).toMatchObject({ error: { status } });
    }
    expect(await claimsOf(account)).toEqual({});
    expect((await memberDoc(smiths, account)).exists).toBe(false);
  });

  it('admits exactly one person when two race for the same invite', async () => {
    const [first, second] = await Promise.all([signUp('racer'), signUp('racer')]);
    const code = await createInvite(smiths);

    const responses = await Promise.all([
      callFunction('redeemInvite', { code }, first),
      callFunction('redeemInvite', { code }, second),
    ]);
    expect(responses.filter((r) => r.result?.status === 'joined')).toHaveLength(1);
    expect(responses.filter((r) => r.error?.status === 'FAILED_PRECONDITION')).toHaveLength(1);

    const joined = await Promise.all([first, second].map(async (a) => Object.keys((await claimsOf(a)).libs ?? {}).length));
    expect(joined.sort()).toEqual([0, 1]);
  });

  it('drops claims left over from before libraries existed', async () => {
    const account = await signUp('early');
    await auth.setCustomUserClaims(account.uid, { member: true, admin: true });
    await callFunction('redeemInvite', { code: await createInvite(smiths) }, account);
    expect(await claimsOf(account)).toEqual({ libs: { [smiths]: 'member' } });
  });
});

describe('removeMember and setMemberRole', () => {
  it('revokes access to that library only, and prevents rejoining with the old invite', async () => {
    const admin = await signUpAs(smiths, 'admin');
    const cousin = await signUp('cousin');
    const code = await createInvite(smiths);
    await callFunction('redeemInvite', { code }, cousin);
    await callFunction('redeemInvite', { code: await createInvite(joneses) }, cousin);
    await db.doc(`libraries/${smiths}/members/${cousin.uid}/favorites/0123456789abcdef`).set({ addedAt: Timestamp.now() });

    const response = await callFunction('removeMember', { libraryId: smiths, uid: cousin.uid }, admin);
    expect(response).toMatchObject({ httpStatus: 200, result: { status: 'removed' } });

    const user = await auth.getUser(cousin.uid);
    expect(user.customClaims).toEqual({ libs: { [joneses]: 'member' } });
    expect(user.tokensValidAfterTime).toBeDefined();
    expect((await memberDoc(smiths, cousin)).exists).toBe(false);
    expect((await db.collection(`libraries/${smiths}/members/${cousin.uid}/favorites`).get()).empty).toBe(true);
    expect((await memberDoc(joneses, cousin)).exists).toBe(true);

    const rejoin = await callFunction('redeemInvite', { code }, await signIn(cousin));
    expect(rejoin).toMatchObject({ error: { status: 'FAILED_PRECONDITION' } });
    expect(await claimsOf(cousin)).toEqual({ libs: { [joneses]: 'member' } });
  });

  it('is for admins of that library only', async () => {
    const member = await signUpAs(smiths, 'member');
    const other = await signUpAs(smiths, 'member', 'other');
    const jonesAdmin = await signUpAs(joneses, 'owner', 'jones-owner');
    const outsider = await signUp('eve');

    for (const caller of [member, jonesAdmin, outsider, undefined]) {
      const removal = await callFunction('removeMember', { libraryId: smiths, uid: other.uid }, caller);
      expect(removal.error?.status).toBe(caller ? 'PERMISSION_DENIED' : 'UNAUTHENTICATED');
      const promotion = await callFunction('setMemberRole', { libraryId: smiths, uid: other.uid, role: 'admin' }, caller);
      expect(promotion.error?.status).toBe(caller ? 'PERMISSION_DENIED' : 'UNAUTHENTICATED');
    }
    // Nor sign someone out of their own family by naming them.
    const validAfter = (await auth.getUser(other.uid)).tokensValidAfterTime;
    await new Promise((resolve) => setTimeout(resolve, 1100));
    const sideways = await callFunction('removeMember', { libraryId: joneses, uid: other.uid }, jonesAdmin);
    expect(sideways).toMatchObject({ error: { status: 'NOT_FOUND' } });
    expect((await auth.getUser(other.uid)).tokensValidAfterTime).toBe(validAfter);
    expect(await claimsOf(other)).toEqual({ libs: { [smiths]: 'member' } });
    expect((await memberDoc(smiths, other)).exists).toBe(true);
  });

  it('protects the owner and other admins, refuses self-removal, and validates its input', async () => {
    const owner = await signUpAs(smiths, 'owner');
    const admin = await signUpAs(smiths, 'admin');
    const second = await signUpAs(smiths, 'admin', 'second-admin');

    expect(await callFunction('removeMember', { libraryId: smiths, uid: owner.uid }, admin)).toMatchObject({
      error: { status: 'FAILED_PRECONDITION' },
    });
    expect(await callFunction('removeMember', { libraryId: smiths, uid: second.uid }, admin)).toMatchObject({
      error: { status: 'PERMISSION_DENIED' },
    });
    expect(await callFunction('removeMember', { libraryId: smiths, uid: admin.uid }, admin)).toMatchObject({
      error: { status: 'FAILED_PRECONDITION' },
    });
    expect(await callFunction('removeMember', { libraryId: smiths }, admin)).toMatchObject({ error: { status: 'INVALID_ARGUMENT' } });
    expect(await callFunction('removeMember', { libraryId: '../x', uid: second.uid }, admin)).toMatchObject({
      error: { status: 'PERMISSION_DENIED' },
    });
    expect(await claimsOf(second)).toEqual({ libs: { [smiths]: 'admin' } });

    expect(await callFunction('removeMember', { libraryId: smiths, uid: second.uid }, owner)).toMatchObject({
      result: { status: 'removed' },
    });
  });

  it('lets the owner, and only the owner, decide who is an admin', async () => {
    const owner = await signUpAs(smiths, 'owner');
    const admin = await signUpAs(smiths, 'admin');
    const member = await signUpAs(smiths, 'member');

    expect(await callFunction('setMemberRole', { libraryId: smiths, uid: member.uid, role: 'admin' }, admin)).toMatchObject({
      error: { status: 'PERMISSION_DENIED' },
    });
    expect(await callFunction('setMemberRole', { libraryId: smiths, uid: member.uid, role: 'owner' }, owner)).toMatchObject({
      error: { status: 'INVALID_ARGUMENT' },
    });
    expect(await callFunction('setMemberRole', { libraryId: smiths, uid: 'nobody', role: 'admin' }, owner)).toMatchObject({
      error: { status: 'NOT_FOUND' },
    });
    expect(await callFunction('setMemberRole', { libraryId: smiths, uid: owner.uid, role: 'member' }, owner)).toMatchObject({
      error: { status: 'FAILED_PRECONDITION' },
    });

    expect(await callFunction('setMemberRole', { libraryId: smiths, uid: member.uid, role: 'admin' }, owner)).toMatchObject({
      result: { status: 'changed' },
    });
    expect(await claimsOf(member)).toEqual({ libs: { [smiths]: 'admin' } });
    expect((await memberDoc(smiths, member)).get('role')).toBe('admin');
  });
});

/** Puts an item straight into a library, as the import would. */
async function addItem(libraryId: string, itemId: string, overrides: Partial<ItemDoc> = {}) {
  await catalog.saveItem(libraryId, itemId, {
    kind: 'photo',
    takenAt: '2009-06-12T15:04:05',
    datePrecision: 'day',
    bucket: '2009-06',
    event: 'School picnic',
    caption: '',
    width: 800,
    height: 600,
    original: { key: `l/${libraryId}/o/${itemId}/original.jpg`, bytes: 1000, fileName: 'IMG_0001.JPG', contentType: 'image/jpeg' },
    sourceHash: itemId.padEnd(64, '0'),
    uploadedBy: null,
    status: 'ready',
    ...overrides,
  });
  for (const key of [`l/${libraryId}/o/${itemId}/original.jpg`, `l/${libraryId}/i/${itemId}/thumb.jpg`]) {
    await mkdir(path.dirname(path.join(STORE, key)), { recursive: true });
    await writeFile(path.join(STORE, key), 'x');
  }
}

const summaries = async (libraryId: string) => {
  const months = (await db.doc(`libraries/${libraryId}/summary/months`).get()).data();
  return {
    library: (await db.doc(`libraries/${libraryId}`).get()).data()!,
    months: months?.buckets ?? {},
    kinds: { photos: months?.photos ?? {}, videos: months?.videos ?? {} },
    events: Object.values((await db.doc(`libraries/${libraryId}/summary/events`).get()).data()?.events ?? {}),
  };
};

describe('items', () => {
  it('lets an admin edit an item, and moves it between pages and events as it changes', async () => {
    const library = await createLibrary('Edits');
    const admin = await signUpAs(library, 'admin');
    const member = await signUpAs(library, 'member');
    await addItem(library, 'aaaaaaaaaaaaaaa1');
    await addItem(library, 'aaaaaaaaaaaaaaa2');
    expect(await summaries(library)).toMatchObject({
      library: { itemCount: 2, photoCount: 2, videoCount: 0, originalBytes: 2000 },
      months: { '2009-06': 2 },
      events: [{ name: 'School picnic', buckets: { '2009-06': 2 } }],
    });

    const edit = { libraryId: library, itemId: 'aaaaaaaaaaaaaaa1', caption: ' First day ', event: 'Kindergarten', date: '1990s' };
    expect(await callFunction('updateItem', edit, member)).toMatchObject({ error: { status: 'PERMISSION_DENIED' } });
    expect(await callFunction('updateItem', { ...edit, date: 'last tuesday' }, admin)).toMatchObject({ error: { status: 'INVALID_ARGUMENT' } });
    expect(await callFunction('updateItem', { ...edit, caption: 'x'.repeat(3000) }, admin)).toMatchObject({ error: { status: 'INVALID_ARGUMENT' } });
    expect(await callFunction('updateItem', { ...edit, itemId: 'bbbbbbbbbbbbbbbb' }, admin)).toMatchObject({ error: { status: 'NOT_FOUND' } });

    expect(await callFunction('updateItem', edit, admin)).toMatchObject({ result: { status: 'updated', bucket: '1990s' } });
    expect((await db.doc(`libraries/${library}/items/aaaaaaaaaaaaaaa1`).get()).data()).toMatchObject({
      caption: 'First day',
      event: 'Kindergarten',
      takenAt: '1990-01-01T00:00:00',
      datePrecision: 'decade',
      bucket: '1990s',
    });
    const after = await summaries(library);
    expect(after.months).toEqual({ '2009-06': 1, '1990s': 1 });
    expect(after.kinds).toEqual({ photos: { '2009-06': 1, '1990s': 1 }, videos: {} });
    expect(after.events).toEqual(
      expect.arrayContaining([
        { name: 'School picnic', buckets: { '2009-06': 1 } },
        { name: 'Kindergarten', buckets: { '1990s': 1 } },
      ]),
    );

    // Clearing the date and the event files it under Undated with no event.
    await callFunction('updateItem', { ...edit, event: null, date: '' }, admin);
    expect((await summaries(library)).months).toEqual({ '2009-06': 1, '1990s': 0, undated: 1 });
  });

  it('leaves the counts of every page alone when an edit does not move the item', async () => {
    const library = await createLibrary('Captions');
    const admin = await signUpAs(library, 'admin');
    await addItem(library, 'dddddddddddddd01');
    await addItem(library, 'dddddddddddddd02', { takenAt: '2011-03-02T10:00:00', bucket: '2011-03', event: null });
    const before = await summaries(library);
    expect(before.months).toEqual({ '2009-06': 1, '2011-03': 1 });

    // Only the caption changes: same page, same event.
    const edit = { libraryId: library, itemId: 'dddddddddddddd01', caption: 'Sack race', event: 'School picnic', date: '2009-06-12' };
    expect(await callFunction('updateItem', edit, admin)).toMatchObject({ result: { status: 'updated', bucket: '2009-06' } });
    expect(await summaries(library)).toEqual(before);

    // A new event on the same page changes the events and nothing else.
    expect(await callFunction('updateItem', { ...edit, event: 'Sports day' }, admin)).toMatchObject({ result: { status: 'updated' } });
    const after = await summaries(library);
    expect(after.months).toEqual(before.months);
    expect(after.library).toMatchObject({ itemCount: 2, photoCount: 2, originalBytes: 2000 });
    expect(after.events).toEqual(
      expect.arrayContaining([
        { name: 'School picnic', buckets: { '2009-06': 0 } },
        { name: 'Sports day', buckets: { '2009-06': 1 } },
      ]),
    );
  });

  it('lets members delete what they added, admins delete anything, and nobody reach another family', async () => {
    const library = await createLibrary('Deletes');
    const admin = await signUpAs(library, 'admin');
    const member = await signUpAs(library, 'member');
    const outsider = await signUpAs(smiths, 'owner', 'other-family');
    await addItem(library, 'cccccccccccccc01', { uploadedBy: member.uid });
    await addItem(library, 'cccccccccccccc02', { uploadedBy: admin.uid });
    await addItem(library, 'cccccccccccccc03');
    const files = (id: string) => existsSync(path.join(STORE, 'l', library, 'o', id, 'original.jpg'));

    expect(await callFunction('deleteItem', { libraryId: library, itemId: 'cccccccccccccc02' }, member)).toMatchObject({
      error: { status: 'PERMISSION_DENIED' },
    });
    expect(await callFunction('deleteItem', { libraryId: library, itemId: 'cccccccccccccc01' }, outsider)).toMatchObject({
      error: { status: 'PERMISSION_DENIED' },
    });
    expect(await callFunction('deleteItem', { libraryId: smiths, itemId: 'cccccccccccccc01' }, outsider)).toMatchObject({
      error: { status: 'NOT_FOUND' },
    });
    expect(files('cccccccccccccc01') && files('cccccccccccccc02')).toBe(true);

    expect(await callFunction('deleteItem', { libraryId: library, itemId: 'cccccccccccccc01' }, member)).toMatchObject({
      result: { status: 'deleted' },
    });
    expect(await callFunction('deleteItem', { libraryId: library, itemId: 'cccccccccccccc03' }, admin)).toMatchObject({
      result: { status: 'deleted' },
    });
    expect(files('cccccccccccccc01') || files('cccccccccccccc03')).toBe(false);
    expect(existsSync(path.join(STORE, 'l', library, 'i', 'cccccccccccccc01', 'thumb.jpg'))).toBe(false);
    expect(files('cccccccccccccc02')).toBe(true);
    expect(await summaries(library)).toMatchObject({
      library: { itemCount: 1, photoCount: 1, originalBytes: 1000 },
      months: { '2009-06': 1 },
    });
  });

  it('recounts a library from its items', async () => {
    const library = await createLibrary('Recount');
    const delta = new SummaryDelta();
    await catalog.saveItem(library, 'dddddddddddddd01', { ...(await itemFields(library, 'dddddddddddddd01')), kind: 'video', durationSec: 12 }, delta);
    await catalog.saveItem(library, 'dddddddddddddd02', { ...(await itemFields(library, 'dddddddddddddd02')), event: null, bucket: 'undated' }, delta);
    // Nothing is counted until the collected changes are written.
    expect((await summaries(library)).library.itemCount).toBe(0);
    await catalog.flush(library, delta);
    const counted = await summaries(library);
    expect(counted.library).toMatchObject({ itemCount: 2, photoCount: 1, videoCount: 1, originalBytes: 2000 });
    expect(counted.kinds).toEqual({ photos: { undated: 1 }, videos: { '2009-06': 1 } });

    await db.doc(`libraries/${library}`).update({ itemCount: 99 });
    await db.doc(`libraries/${library}/summary/months`).set({ buckets: { nonsense: 5 } });
    expect(await catalog.rebuildSummaries(library)).toEqual({ items: 2, pages: 2, events: 1 });
    expect(await summaries(library)).toEqual({ ...counted, library: expect.objectContaining({ itemCount: 2 }) });
  });
});

async function itemFields(libraryId: string, itemId: string) {
  return {
    kind: 'photo' as const,
    takenAt: '2009-06-12T15:04:05',
    datePrecision: 'day' as const,
    bucket: '2009-06',
    event: 'School picnic',
    caption: '',
    width: 800,
    height: 600,
    original: { key: `l/${libraryId}/o/${itemId}/original.jpg`, bytes: 1000, fileName: 'IMG_0001.JPG', contentType: 'image/jpeg' },
    sourceHash: itemId.padEnd(64, '0'),
    uploadedBy: null,
    status: 'ready' as const,
  };
}

describe('uploads', () => {
  /** Leaves an upload the way the browser and the Worker would: a record, and the file in the store. */
  async function stageUpload(
    libraryId: string,
    account: Account,
    fileName: string,
    body: Buffer | null,
    live?: { uploadId: string; fileName: string; bytes: number },
  ) {
    const uploadId = generateUploadId();
    const file = path.join(STORE, 'l', libraryId, 'u', uploadId);
    if (body) {
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, body);
    }
    await db.doc(`libraries/${libraryId}/uploads/${uploadId}`).set({
      fileName,
      bytes: body?.length ?? 1234,
      contentType: 'image/jpeg',
      lastModifiedMs: Date.parse('2021-03-04T05:06:07Z'),
      uploadedBy: account.uid,
      status: 'uploading',
      failure: null,
      itemId: null,
      createdAt: Timestamp.now(),
      updatedAt: Timestamp.now(),
      ...(live ? { live } : {}),
    });
    return { uploadId, file, ref: db.doc(`libraries/${libraryId}/uploads/${uploadId}`) };
  }

  /** Leaves the moving part of a Live Photo the way the app would: a file in the store, and no record. */
  async function stageClip(libraryId: string, fileName: string, body: Buffer | null, bytes = body?.length ?? 1234) {
    const uploadId = generateUploadId();
    const file = path.join(STORE, 'l', libraryId, 'u', uploadId);
    if (body) {
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, body);
    }
    return { file, live: { uploadId, fileName, bytes } };
  }

  /** A short film of the given length, as a phone would record one. */
  async function film(seconds: number): Promise<Buffer> {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'replay-functions-test-'));
    try {
      const file = path.join(dir, 'clip.mov');
      const made = spawnSync('ffmpeg', [
        '-hide_banner', '-loglevel', 'error', '-y',
        '-f', 'lavfi', '-i', 'testsrc2=size=640x480:rate=30',
        '-f', 'lavfi', '-i', 'sine=frequency=660:sample_rate=44100',
        '-t', String(seconds), '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
        file,
      ]);
      if (made.status !== 0) throw new Error(`ffmpeg: ${made.stderr}`);
      return await readFile(file);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  const still = (background: string) =>
    sharp({ create: { width: 1200, height: 900, channels: 3, background } })
      .withExif({ IFD2: { DateTimeOriginal: '2019:06:01 12:00:00' } })
      .jpeg()
      .toBuffer();

  const settled = (ref: FirebaseFirestore.DocumentReference) =>
    waitFor('the upload to be processed', async () => {
      const data = (await ref.get()).data();
      return data && ['ready', 'duplicate', 'failed'].includes(data.status) ? data : null;
    });

  it('turns an uploaded photo into an item in the stream', async () => {
    const library = await createLibrary('Uploads');
    const member = await signUpAs(library, 'member');
    const photo = await sharp({ create: { width: 1200, height: 900, channels: 3, background: '#48a' } })
      .withExif({ IFD2: { DateTimeOriginal: '2018:08:09 10:11:12' } })
      .jpeg()
      .toBuffer();
    const upload = await stageUpload(library, member, 'IMG_4242.JPG', photo);

    const response = await callFunction('completeUpload', { libraryId: library, uploadId: upload.uploadId }, member);
    expect(response).toMatchObject({ httpStatus: 200, result: { status: 'uploaded', started: true } });

    const done = await settled(upload.ref);
    expect(done).toMatchObject({ status: 'ready', failure: null });
    const itemId = done.itemId as string;
    const item = (await db.doc(`libraries/${library}/items/${itemId}`).get()).data();
    expect(item).toMatchObject({
      kind: 'photo',
      takenAt: '2018-08-09T10:11:12',
      bucket: '2018-08',
      width: 1200,
      height: 900,
      event: null,
      uploadedBy: member.uid,
      status: 'ready',
      original: { key: `l/${library}/o/${itemId}/original.jpg`, fileName: 'IMG_4242.JPG', bytes: photo.length },
    });
    expect(item?.createdAt).toBeInstanceOf(Timestamp);

    // The original moved out of the uploads area, and the viewing copies exist.
    expect(existsSync(upload.file)).toBe(false);
    expect((await stat(path.join(STORE, 'l', library, 'o', itemId, 'original.jpg'))).size).toBe(photo.length);
    expect(existsSync(path.join(STORE, 'l', library, 'i', itemId, 'thumb.jpg'))).toBe(true);
    expect(existsSync(path.join(STORE, 'l', library, 'i', itemId, 'screen.jpg'))).toBe(true);
    expect(await summaries(library)).toMatchObject({
      library: { itemCount: 1, photoCount: 1, originalBytes: photo.length },
      months: { '2018-08': 1 },
    });

    // The same photo again, from someone else, is recognised rather than added twice.
    const admin = await signUpAs(library, 'admin');
    const again = await stageUpload(library, admin, 'copy of IMG_4242.JPG', photo);
    await callFunction('completeUpload', { libraryId: library, uploadId: again.uploadId }, admin);
    expect(await settled(again.ref)).toMatchObject({ status: 'duplicate', itemId });
    expect(existsSync(again.file)).toBe(false);
    expect((await summaries(library)).library.itemCount).toBe(1);

    // Asking again about a finished upload changes nothing.
    expect(await callFunction('completeUpload', { libraryId: library, uploadId: upload.uploadId }, member)).toMatchObject({
      result: { status: 'ready' },
    });
    // Once acknowledged, its record can go.
    expect(await callFunction('discardUpload', { libraryId: library, uploadId: upload.uploadId }, member)).toMatchObject({
      result: { status: 'discarded' },
    });
    expect((await upload.ref.get()).exists).toBe(false);
    expect((await db.doc(`libraries/${library}/items/${itemId}`).get()).exists).toBe(true);
  }, 90_000);

  it('dates an upload from its modified time only when the file says nothing', async () => {
    const library = await createLibrary('Undated uploads');
    const member = await signUpAs(library, 'member');
    const photo = await sharp({ create: { width: 640, height: 480, channels: 3, background: '#a84' } }).png().toBuffer();
    const upload = await stageUpload(library, member, 'drawing.png', photo);
    await callFunction('completeUpload', { libraryId: library, uploadId: upload.uploadId }, member);
    const done = await settled(upload.ref);
    const item = (await db.doc(`libraries/${library}/items/${done.itemId}`).get()).data();
    expect(item).toMatchObject({ takenAt: '2021-03-04T05:06:07', datePrecision: 'day', bucket: '2021-03' });
  }, 90_000);

  it('marks a file that cannot be read as failed, says why, and lets it be retried or discarded', async () => {
    const library = await createLibrary('Failures');
    const member = await signUpAs(library, 'member');
    const upload = await stageUpload(library, member, 'broken.jpg', Buffer.from('not a picture at all'));

    await callFunction('completeUpload', { libraryId: library, uploadId: upload.uploadId }, member);
    const failed = await settled(upload.ref);
    expect(failed.status).toBe('failed');
    expect(failed.failure).toMatch(/This photo could not be read/);
    // Kept, so that a retry does not need the file sent again.
    expect(existsSync(upload.file)).toBe(true);
    expect((await db.collection(`libraries/${library}/items`).get()).empty).toBe(true);

    const retry = await callFunction('completeUpload', { libraryId: library, uploadId: upload.uploadId }, member);
    expect(retry).toMatchObject({ result: { status: 'uploaded', started: true } });
    await waitFor('the retry to finish', async () => {
      const data = (await upload.ref.get()).data()!;
      return data.status === 'failed' && data.updatedAt.toMillis() > failed.updatedAt.toMillis();
    });

    expect(await callFunction('discardUpload', { libraryId: library, uploadId: upload.uploadId }, member)).toMatchObject({
      result: { status: 'discarded' },
    });
    expect(existsSync(upload.file)).toBe(false);
    expect((await upload.ref.get()).exists).toBe(false);
  }, 90_000);

  it.skipIf(!hasFfmpeg)('keeps the motion of a Live Photo sent as a still and a clip', async () => {
    const library = await createLibrary('Live Photos');
    const member = await signUpAs(library, 'member');
    const photo = await still('#3a7');
    const motion = await film(2.5);
    const clip = await stageClip(library, 'IMG_0777.MOV', motion);
    const upload = await stageUpload(library, member, 'IMG_0777.JPG', photo, clip.live);

    expect(await callFunction('completeUpload', { libraryId: library, uploadId: upload.uploadId }, member)).toMatchObject({
      result: { status: 'uploaded', started: true },
    });
    const done = await settled(upload.ref);
    expect(done).toMatchObject({ status: 'ready', failure: null });
    const itemId = done.itemId as string;
    const item = (await db.doc(`libraries/${library}/items/${itemId}`).get()).data() as ItemDoc;
    expect(item.kind).toBe('photo');
    expect(item.live).toMatchObject({
      original: { key: `l/${library}/o/${itemId}/live.mov`, fileName: 'IMG_0777.MOV', bytes: motion.length },
    });
    expect(item.live!.durationSec).toBeGreaterThan(2);
    expect(item.durationSec).toBeUndefined();

    // Both originals are kept, the clip can be played, and nothing is left where the uploads landed.
    expect((await stat(path.join(STORE, 'l', library, 'o', itemId, 'live.mov'))).size).toBe(motion.length);
    expect((await stat(path.join(STORE, 'l', library, 'o', itemId, 'original.jpg'))).size).toBe(photo.length);
    expect(existsSync(path.join(STORE, 'l', library, 'i', itemId, 'live.mp4'))).toBe(true);
    expect(existsSync(upload.file)).toBe(false);
    expect(existsSync(clip.file)).toBe(false);
    expect(await summaries(library)).toMatchObject({ library: { itemCount: 1, photoCount: 1 } });

    // The same Live Photo again is a copy, and neither of its files is left lying about.
    const clipAgain = await stageClip(library, 'IMG_0777.MOV', motion);
    const again = await stageUpload(library, member, 'IMG_0777.JPG', photo, clipAgain.live);
    await callFunction('completeUpload', { libraryId: library, uploadId: again.uploadId }, member);
    expect(await settled(again.ref)).toMatchObject({ status: 'duplicate', itemId });
    expect(existsSync(again.file)).toBe(false);
    expect(existsSync(clipAgain.file)).toBe(false);
  }, 120_000);

  it('waits for the clip of a Live Photo before starting', async () => {
    const library = await createLibrary('Half a Live Photo');
    const member = await signUpAs(library, 'member');
    const photo = await still('#73a');

    // The still is all there. Its clip has not arrived at all.
    const absent = await stageClip(library, 'IMG_0001.MOV', null);
    const first = await stageUpload(library, member, 'IMG_0001.JPG', photo, absent.live);
    expect(await callFunction('completeUpload', { libraryId: library, uploadId: first.uploadId }, member)).toMatchObject({
      error: { status: 'FAILED_PRECONDITION' },
    });
    // Or only part of it has.
    const partial = await stageClip(library, 'IMG_0002.MOV', Buffer.alloc(500), 2000);
    const second = await stageUpload(library, member, 'IMG_0002.JPG', photo, partial.live);
    expect(await callFunction('completeUpload', { libraryId: library, uploadId: second.uploadId }, member)).toMatchObject({
      error: { status: 'FAILED_PRECONDITION' },
    });
    expect((await first.ref.get()).get('status')).toBe('uploading');
    expect((await second.ref.get()).get('status')).toBe('uploading');
    expect((await db.collection(`libraries/${library}/items`).get()).empty).toBe(true);

    // Giving up on it clears away the still and what there was of the clip.
    expect(await callFunction('discardUpload', { libraryId: library, uploadId: second.uploadId }, member)).toMatchObject({
      result: { status: 'discarded' },
    });
    expect(existsSync(second.file)).toBe(false);
    expect(existsSync(partial.file)).toBe(false);
    expect((await second.ref.get()).exists).toBe(false);
  });

  it.skipIf(!hasFfmpeg)('adds a Live Photo as a still when its clip is no use', async () => {
    const library = await createLibrary('Stills');
    const member = await signUpAs(library, 'member');
    const added = async (background: string, clip: { file: string; live: { uploadId: string; fileName: string; bytes: number } }) => {
      const upload = await stageUpload(library, member, 'IMG_0100.JPG', await still(background), clip.live);
      expect(await callFunction('completeUpload', { libraryId: library, uploadId: upload.uploadId }, member)).toMatchObject({
        result: { status: 'uploaded' },
      });
      const done = await settled(upload.ref);
      expect(done).toMatchObject({ status: 'ready', failure: null });
      expect(existsSync(upload.file)).toBe(false);
      const item = (await db.doc(`libraries/${library}/items/${done.itemId}`).get()).data() as ItemDoc;
      expect(item.kind).toBe('photo');
      return { item, itemId: done.itemId as string };
    };

    // Not a film at all.
    const garbage = await stageClip(library, 'IMG_0100.MOV', Buffer.from('this was never a film'));
    const first = await added('#111', garbage);
    expect(first.item.live).toBeUndefined();
    expect(existsSync(garbage.file)).toBe(false);
    expect(existsSync(path.join(STORE, 'l', library, 'i', first.itemId, 'live.mp4'))).toBe(false);
    expect(existsSync(path.join(STORE, 'l', library, 'o', first.itemId, 'live.mov'))).toBe(false);

    // A film, but far longer than the moment around a photo.
    const long = await stageClip(library, 'IMG_0100.MOV', await film(9));
    const second = await added('#222', long);
    expect(second.item.live).toBeUndefined();
    expect(existsSync(long.file)).toBe(false);

    // Something that is not a film by its name.
    const named = await stageClip(library, 'IMG_0100.txt', await film(2));
    const third = await added('#333', named);
    expect(third.item.live).toBeUndefined();
    expect(existsSync(named.file)).toBe(false);

    // A clip sent along with a video is not wanted, and is cleared away.
    const spare = await stageClip(library, 'IMG_0101.MOV', await film(2));
    const video = await stageUpload(library, member, 'IMG_0101.MOV', await film(3), spare.live);
    await callFunction('completeUpload', { libraryId: library, uploadId: video.uploadId }, member);
    const done = await settled(video.ref);
    expect(done).toMatchObject({ status: 'ready' });
    const item = (await db.doc(`libraries/${library}/items/${done.itemId}`).get()).data() as ItemDoc;
    expect(item.kind).toBe('video');
    expect(item.live).toBeUndefined();
    expect(existsSync(spare.file)).toBe(false);
  }, 240_000);

  it('never takes another upload for the clip of a Live Photo', async () => {
    const library = await createLibrary('Not yours');
    const member = await signUpAs(library, 'member');
    const other = await signUpAs(library, 'member', 'other');
    // Someone else's upload, waiting its turn.
    const theirs = await stageUpload(library, other, 'IMG_0500.MOV', Buffer.from('their own film'));
    const claim = { uploadId: theirs.uploadId, fileName: 'IMG_0500.MOV', bytes: 'their own film'.length };

    // Named as the clip of a photo and discarded: only the photo goes.
    const dropped = await stageUpload(library, member, 'IMG_0500.JPG', await still('#444'), claim);
    expect(await callFunction('discardUpload', { libraryId: library, uploadId: dropped.uploadId }, member)).toMatchObject({
      result: { status: 'discarded' },
    });
    expect(existsSync(dropped.file)).toBe(false);
    expect(existsSync(theirs.file)).toBe(true);

    // Named as the clip of a photo that is added: the photo is a still, and the upload is untouched.
    const kept = await stageUpload(library, member, 'IMG_0501.JPG', await still('#555'), claim);
    await callFunction('completeUpload', { libraryId: library, uploadId: kept.uploadId }, member);
    const done = await settled(kept.ref);
    expect(done).toMatchObject({ status: 'ready' });
    expect((await db.doc(`libraries/${library}/items/${done.itemId}`).get()).get('live')).toBeUndefined();
    expect(existsSync(theirs.file)).toBe(true);
    expect((await theirs.ref.get()).get('status')).toBe('uploading');

    // A record that names itself, or nothing sensible, is a plain photo.
    const odd = await stageUpload(library, member, 'IMG_0502.JPG', await still('#666'));
    await odd.ref.update({ live: { uploadId: odd.uploadId, fileName: 'IMG_0502.MOV', bytes: 10 } });
    await callFunction('completeUpload', { libraryId: library, uploadId: odd.uploadId }, member);
    expect(await settled(odd.ref)).toMatchObject({ status: 'ready' });
  }, 120_000);

  it('will not start on a file that has not arrived, or for someone it does not belong to', async () => {
    const library = await createLibrary('Guards');
    const member = await signUpAs(library, 'member');
    const other = await signUpAs(library, 'member', 'other');
    const outsider = await signUpAs(smiths, 'owner', 'other-family');
    const missing = await stageUpload(library, member, 'IMG_0001.JPG', null);
    const data = { libraryId: library, uploadId: missing.uploadId };

    expect(await callFunction('completeUpload', data, member)).toMatchObject({ error: { status: 'FAILED_PRECONDITION' } });
    expect(await callFunction('completeUpload', data, other)).toMatchObject({ error: { status: 'PERMISSION_DENIED' } });
    expect(await callFunction('completeUpload', data, outsider)).toMatchObject({ error: { status: 'PERMISSION_DENIED' } });
    expect(await callFunction('completeUpload', { ...data, libraryId: smiths }, outsider)).toMatchObject({ error: { status: 'NOT_FOUND' } });
    expect(await callFunction('completeUpload', data)).toMatchObject({ error: { status: 'UNAUTHENTICATED' } });
    expect(await callFunction('discardUpload', data, other)).toMatchObject({ error: { status: 'PERMISSION_DENIED' } });
    expect((await missing.ref.get()).get('status')).toBe('uploading');
  });
});

describe('cleanup', () => {
  it('leaves nothing behind in the store', async () => {
    await rm(STORE, { recursive: true, force: true });
  });
});
