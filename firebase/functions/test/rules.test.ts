import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  Timestamp,
  collection,
  collectionGroup,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest';

// Two families. Everything below is about the Smiths' data staying with the Smiths.
const SMITH = 'smithfamily1';
const JONES = 'jonesfamily1';
const ITEM_ID = '0123456789abcdef';
const UPLOAD_ID = 'ABCDEFGHJKLMNPQRSTUV';
const item = (lib: string) => `libraries/${lib}/items/${ITEM_ID}`;
const invite = (lib: string) => (lib === SMITH ? 'invites/ABCDEFGHJKLMNPQRSTUVWXYZ' : 'invites/ZYXWVUTSRQPNMLKJHGFEDCBA');
const inDays = (days: number) => Timestamp.fromMillis(Date.now() + days * 86_400_000);

let testEnv: RulesTestEnvironment;

const db = (uid: string | null, claims: Record<string, unknown> = {}) =>
  uid ? testEnv.authenticatedContext(uid, claims).firestore() : testEnv.unauthenticatedContext().firestore();

const visitor = () => db(null);
/** Signed in, but not in any library. */
const outsider = () => db('eve');
const alice = () => db('alice', { libs: { [SMITH]: 'member' } });
const bob = () => db('bob', { libs: { [SMITH]: 'member' } });
const smithAdmin = () => db('sam', { libs: { [SMITH]: 'admin' } });
const smithOwner = () => db('olivia', { libs: { [SMITH]: 'owner' } });
/** An owner, but of the other family's library. */
const jonesOwner = () => db('jack', { libs: { [JONES]: 'owner' } });
/** Claims from before libraries existed must not open anything. */
const legacyAdmin = () => db('mallory', { member: true, admin: true });
/** A role that does not exist reads as plain membership, never as admin. */
const oddRole = () => db('odd', { libs: { [SMITH]: 'superuser' } });

const validInvite = (libraryId: string, createdBy: string) => ({
  libraryId,
  label: 'Grandma',
  createdBy,
  createdAt: serverTimestamp(),
  expiresAt: inDays(7),
  redeemedBy: null,
  redeemedAt: null,
});

const validUpload = (uploadedBy: string) => ({
  fileName: 'IMG_0001.HEIC',
  bytes: 2_000_000,
  contentType: 'image/heic',
  lastModifiedMs: 1_700_000_000_000,
  uploadedBy,
  status: 'uploading',
  failure: null,
  itemId: null,
  createdAt: serverTimestamp(),
  updatedAt: serverTimestamp(),
});

beforeAll(async () => {
  testEnv = await initializeTestEnvironment({
    projectId: 'demo-replay',
    firestore: {
      rules: readFileSync(path.resolve(import.meta.dirname, '../../firestore.rules'), 'utf8'),
      host: process.env.FIRESTORE_EMULATOR_HOST!.split(':')[0],
      port: Number(process.env.FIRESTORE_EMULATOR_HOST!.split(':')[1]),
    },
  });
});

afterAll(async () => {
  await testEnv.cleanup();
});

beforeEach(async () => {
  await testEnv.clearFirestore();
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const seed = context.firestore();
    const now = Timestamp.now();
    for (const lib of [SMITH, JONES]) {
      await setDoc(doc(seed, `libraries/${lib}`), {
        name: lib, ownerUid: null, createdAt: now, itemCount: 1, photoCount: 1, videoCount: 0, originalBytes: 10,
      });
      await setDoc(doc(seed, item(lib)), {
        kind: 'photo',
        takenAt: '2009-07-04T12:00:00',
        datePrecision: 'day',
        bucket: '2009-07',
        event: 'Fourth of July',
        caption: '',
        width: 4000,
        height: 3000,
        original: { key: `l/${lib}/o/${ITEM_ID}/original.jpg`, bytes: 10, fileName: 'a.jpg', contentType: 'image/jpeg' },
        sourceHash: ITEM_ID.repeat(4),
        uploadedBy: null,
        status: 'ready',
        createdAt: now,
      });
      await setDoc(doc(seed, `libraries/${lib}/summary/months`), { buckets: { '2009-07': 1 } });
      await setDoc(doc(seed, invite(lib)), { ...validInvite(lib, 'someone'), createdAt: now });
    }
    for (const uid of ['alice', 'bob', 'sam']) {
      await setDoc(doc(seed, `libraries/${SMITH}/members/${uid}`), {
        email: `${uid}@example.com`, displayName: uid, role: uid === 'sam' ? 'admin' : 'member', joinedAt: now,
      });
    }
    await setDoc(doc(seed, `libraries/${JONES}/members/jack`), {
      email: 'jack@example.com', displayName: 'Jack', role: 'owner', joinedAt: now,
    });
    await setDoc(doc(seed, `libraries/${SMITH}/members/alice/favorites/${ITEM_ID}`), { addedAt: now });
    await setDoc(doc(seed, `libraries/${SMITH}/members/alice/progress/${ITEM_ID}`), {
      positionSec: 60, durationSec: 3600, updatedAt: now,
    });
    await setDoc(doc(seed, `libraries/${SMITH}/uploads/${UPLOAD_ID}`), {
      ...validUpload('alice'), createdAt: now, updatedAt: now,
    });
  });
});

describe('isolation between families', () => {
  it('lets members read their own library and nothing of another', async () => {
    await assertSucceeds(getDoc(doc(alice(), `libraries/${SMITH}`)));
    await assertSucceeds(getDoc(doc(alice(), item(SMITH))));
    await assertSucceeds(getDocs(collection(alice(), `libraries/${SMITH}/items`)));
    await assertSucceeds(getDoc(doc(alice(), `libraries/${SMITH}/summary/months`)));

    await assertFails(getDoc(doc(alice(), `libraries/${JONES}`)));
    await assertFails(getDoc(doc(alice(), item(JONES))));
    await assertFails(getDocs(collection(alice(), `libraries/${JONES}/items`)));
    await assertFails(getDoc(doc(alice(), `libraries/${JONES}/summary/months`)));
    await assertFails(getDocs(collection(alice(), `libraries/${JONES}/members`)));
    await assertFails(getDocs(collection(alice(), `libraries/${JONES}/uploads`)));
  });

  it('gives an owner of one library no standing in another', async () => {
    await assertSucceeds(getDoc(doc(jonesOwner(), item(JONES))));
    await assertFails(getDoc(doc(jonesOwner(), item(SMITH))));
    await assertFails(getDocs(collection(jonesOwner(), `libraries/${SMITH}/members`)));
    await assertFails(getDocs(collection(jonesOwner(), `libraries/${SMITH}/uploads`)));
    await assertFails(getDoc(doc(jonesOwner(), invite(SMITH))));
    await assertFails(deleteDoc(doc(jonesOwner(), invite(SMITH))));
    await assertFails(setDoc(doc(jonesOwner(), 'invites/abcdefghijkmnopqrstuvwxy'), validInvite(SMITH, 'jack')));
    await assertFails(setDoc(doc(jonesOwner(), `libraries/${SMITH}/uploads/abcdefghijkmnopqrstu`), validUpload('jack')));
    await assertFails(getDoc(doc(jonesOwner(), `libraries/${SMITH}/members/alice/favorites/${ITEM_ID}`)));
  });

  it('shuts out visitors, strangers and claims from before libraries existed', async () => {
    for (const who of [visitor, outsider, legacyAdmin]) {
      await assertFails(getDoc(doc(who(), `libraries/${SMITH}`)));
      await assertFails(getDoc(doc(who(), item(SMITH))));
      await assertFails(getDocs(collection(who(), `libraries/${SMITH}/items`)));
      await assertFails(getDoc(doc(who(), `libraries/${SMITH}/summary/months`)));
      await assertFails(getDoc(doc(who(), `libraries/${SMITH}/members/alice`)));
      await assertFails(getDoc(doc(who(), invite(SMITH))));
    }
  });

  it('does not allow listing libraries or reading across them', async () => {
    await assertFails(getDocs(collection(smithOwner(), 'libraries')));
    await assertFails(getDocs(collectionGroup(smithOwner(), 'items')));
    await assertFails(getDocs(collectionGroup(smithOwner(), 'members')));
  });
});

describe('libraries, items and summaries', () => {
  it('cannot be written from the apps, even by the owner', async () => {
    await assertFails(updateDoc(doc(smithOwner(), `libraries/${SMITH}`), { name: 'Ours' }));
    await assertFails(deleteDoc(doc(smithOwner(), `libraries/${SMITH}`)));
    await assertFails(setDoc(doc(smithOwner(), 'libraries/brandnewlib1'), { name: 'New' }));
    await assertFails(updateDoc(doc(smithOwner(), item(SMITH)), { caption: 'Hello' }));
    await assertFails(deleteDoc(doc(smithOwner(), item(SMITH))));
    await assertFails(setDoc(doc(smithOwner(), `libraries/${SMITH}/items/fedcba9876543210`), { kind: 'photo' }));
    await assertFails(setDoc(doc(smithOwner(), `libraries/${SMITH}/summary/months`), { buckets: {} }));
  });
});

describe('members', () => {
  it('can see who else is in their library', async () => {
    await assertSucceeds(getDocs(collection(alice(), `libraries/${SMITH}/members`)));
    await assertSucceeds(getDoc(doc(alice(), `libraries/${SMITH}/members/bob`)));
  });

  it('cannot be written from the apps', async () => {
    const member = { email: 'eve@example.com', displayName: 'Eve', role: 'admin', joinedAt: serverTimestamp() };
    await assertFails(setDoc(doc(outsider(), `libraries/${SMITH}/members/eve`), member));
    await assertFails(updateDoc(doc(alice(), `libraries/${SMITH}/members/alice`), { role: 'admin' }));
    await assertFails(setDoc(doc(smithOwner(), `libraries/${SMITH}/members/eve`), member));
    await assertFails(deleteDoc(doc(smithOwner(), `libraries/${SMITH}/members/alice`)));
  });
});

describe('favourites', () => {
  const favorite = (uid: string, itemId = ITEM_ID) => `libraries/${SMITH}/members/${uid}/favorites/${itemId}`;

  it('are private to each person', async () => {
    await assertSucceeds(getDocs(collection(alice(), `libraries/${SMITH}/members/alice/favorites`)));
    await assertSucceeds(setDoc(doc(alice(), favorite('alice', 'fedcba9876543210')), { addedAt: serverTimestamp() }));
    await assertSucceeds(deleteDoc(doc(alice(), favorite('alice'))));

    await assertFails(getDoc(doc(bob(), favorite('alice'))));
    await assertFails(getDocs(collection(bob(), `libraries/${SMITH}/members/alice/favorites`)));
    await assertFails(setDoc(doc(bob(), favorite('alice')), { addedAt: serverTimestamp() }));
    await assertFails(getDoc(doc(smithOwner(), favorite('alice'))));
  });

  it('must be well formed', async () => {
    await assertFails(setDoc(doc(alice(), favorite('alice', 'not-an-item')), { addedAt: serverTimestamp() }));
    await assertFails(setDoc(doc(alice(), favorite('alice')), { addedAt: Timestamp.fromMillis(0) }));
    await assertFails(setDoc(doc(alice(), favorite('alice')), { addedAt: serverTimestamp(), note: 'x' }));
  });
});

describe('watch progress', () => {
  const progress = (uid: string) => `libraries/${SMITH}/members/${uid}/progress/${ITEM_ID}`;
  const position = { positionSec: 120, durationSec: 3600, updatedAt: serverTimestamp() };

  it('belongs to its owner', async () => {
    await assertSucceeds(getDoc(doc(alice(), progress('alice'))));
    await assertSucceeds(getDocs(collection(alice(), `libraries/${SMITH}/members/alice/progress`)));
    await assertSucceeds(setDoc(doc(alice(), progress('alice')), position));
    await assertSucceeds(deleteDoc(doc(alice(), progress('alice'))));

    await assertFails(getDoc(doc(bob(), progress('alice'))));
    await assertFails(setDoc(doc(bob(), progress('alice')), position));
    await assertFails(getDoc(doc(smithOwner(), progress('alice'))));
  });

  it('requires membership of that library', async () => {
    await assertFails(setDoc(doc(outsider(), progress('eve')), position));
    await assertFails(setDoc(doc(jonesOwner(), progress('jack')), position));
  });

  it('must be well formed', async () => {
    const mine = doc(alice(), progress('alice'));
    await assertFails(setDoc(mine, { ...position, positionSec: -1 }));
    await assertFails(setDoc(mine, { ...position, positionSec: 9999 }));
    await assertFails(setDoc(mine, { ...position, durationSec: 0 }));
    await assertFails(setDoc(mine, { ...position, positionSec: '120' }));
    await assertFails(setDoc(mine, { ...position, updatedAt: Timestamp.fromMillis(0) }));
    await assertFails(setDoc(mine, { ...position, extra: true }));
    await assertFails(setDoc(mine, { positionSec: 120, durationSec: 3600 }));
  });
});

describe('uploads', () => {
  const uploads = `libraries/${SMITH}/uploads`;
  const fresh = `${uploads}/abcdefghijkmnopqrstu`;

  it('can be announced by any member, for themselves', async () => {
    await assertSucceeds(setDoc(doc(bob(), fresh), validUpload('bob')));
    await assertFails(setDoc(doc(bob(), `${uploads}/bcdefghijkmnopqrstuv`), validUpload('alice')));
    await assertFails(setDoc(doc(outsider(), `${uploads}/cdefghijkmnopqrstuvw`), validUpload('eve')));
  });

  it('are visible to whoever sent them and to admins', async () => {
    await assertSucceeds(getDoc(doc(alice(), `${uploads}/${UPLOAD_ID}`)));
    await assertSucceeds(getDocs(query(collection(alice(), uploads), where('uploadedBy', '==', 'alice'))));
    await assertSucceeds(getDocs(collection(smithAdmin(), uploads)));
    await assertSucceeds(getDocs(collection(smithOwner(), uploads)));

    await assertFails(getDoc(doc(bob(), `${uploads}/${UPLOAD_ID}`)));
    await assertFails(getDocs(collection(bob(), uploads)));
    await assertFails(getDocs(query(collection(bob(), uploads), where('uploadedBy', '==', 'alice'))));
  });

  it('must be well formed', async () => {
    const mine = doc(alice(), fresh);
    await assertFails(setDoc(doc(alice(), `${uploads}/short`), validUpload('alice')));
    await assertFails(setDoc(mine, { ...validUpload('alice'), status: 'ready' }));
    await assertFails(setDoc(mine, { ...validUpload('alice'), itemId: ITEM_ID }));
    await assertFails(setDoc(mine, { ...validUpload('alice'), failure: 'no' }));
    await assertFails(setDoc(mine, { ...validUpload('alice'), bytes: 0 }));
    await assertFails(setDoc(mine, { ...validUpload('alice'), bytes: 5_000_000_000 }));
    await assertFails(setDoc(mine, { ...validUpload('alice'), bytes: '10' }));
    await assertFails(setDoc(mine, { ...validUpload('alice'), fileName: '' }));
    await assertFails(setDoc(mine, { ...validUpload('alice'), fileName: 'x'.repeat(256) }));
    await assertFails(setDoc(mine, { ...validUpload('alice'), lastModifiedMs: 'today' }));
    await assertFails(setDoc(mine, { ...validUpload('alice'), createdAt: Timestamp.fromMillis(0) }));
    await assertFails(setDoc(mine, { ...validUpload('alice'), extra: true }));
    await assertSucceeds(setDoc(mine, { ...validUpload('alice'), lastModifiedMs: null }));
  });

  it('may carry the moving part of a Live Photo, well formed', async () => {
    const mine = doc(alice(), fresh);
    const live = { uploadId: 'bcdefghijkmnopqrstuv', fileName: 'IMG_0001.MOV', bytes: 3_000_000 };
    await assertFails(setDoc(mine, { ...validUpload('alice'), live: 'IMG_0001.MOV' }));
    await assertFails(setDoc(mine, { ...validUpload('alice'), live: null }));
    await assertFails(setDoc(mine, { ...validUpload('alice'), live: {} }));
    await assertFails(setDoc(mine, { ...validUpload('alice'), live: { ...live, uploadId: 'short' } }));
    await assertFails(setDoc(mine, { ...validUpload('alice'), live: { ...live, uploadId: '../../../../etc/pwd' } }));
    // The clip cannot be the still itself.
    await assertFails(setDoc(mine, { ...validUpload('alice'), live: { ...live, uploadId: 'abcdefghijkmnopqrstu' } }));
    await assertFails(setDoc(mine, { ...validUpload('alice'), live: { ...live, fileName: '' } }));
    await assertFails(setDoc(mine, { ...validUpload('alice'), live: { ...live, fileName: 'x'.repeat(256) } }));
    await assertFails(setDoc(mine, { ...validUpload('alice'), live: { ...live, bytes: 0 } }));
    await assertFails(setDoc(mine, { ...validUpload('alice'), live: { ...live, bytes: 5_000_000_000 } }));
    await assertFails(setDoc(mine, { ...validUpload('alice'), live: { ...live, bytes: '10' } }));
    await assertFails(setDoc(mine, { ...validUpload('alice'), live: { uploadId: live.uploadId, fileName: live.fileName } }));
    await assertFails(setDoc(mine, { ...validUpload('alice'), live: { ...live, key: 'l/other/o/x' } }));
    await assertSucceeds(setDoc(mine, { ...validUpload('alice'), live }));
  });

  it('belong to the functions once announced', async () => {
    await assertFails(updateDoc(doc(alice(), `${uploads}/${UPLOAD_ID}`), { status: 'ready' }));
    await assertFails(updateDoc(doc(smithOwner(), `${uploads}/${UPLOAD_ID}`), { status: 'ready' }));
    await assertFails(deleteDoc(doc(alice(), `${uploads}/${UPLOAD_ID}`)));
  });
});

describe('invites', () => {
  const fresh = 'invites/abcdefghijkmnopqrstuvwxy';

  it('are managed by the admins of their library', async () => {
    await assertSucceeds(setDoc(doc(smithAdmin(), fresh), validInvite(SMITH, 'sam')));
    await assertSucceeds(getDocs(query(collection(smithAdmin(), 'invites'), where('libraryId', '==', SMITH))));
    await assertSucceeds(getDoc(doc(smithOwner(), invite(SMITH))));
    await assertSucceeds(deleteDoc(doc(smithOwner(), fresh)));
  });

  it('are invisible to everyone else, so codes cannot be harvested', async () => {
    await assertFails(getDoc(doc(alice(), invite(SMITH))));
    await assertFails(getDocs(query(collection(alice(), 'invites'), where('libraryId', '==', SMITH))));
    await assertFails(getDoc(doc(oddRole(), invite(SMITH))));
    await assertFails(getDoc(doc(outsider(), invite(SMITH))));
    await assertFails(getDoc(doc(visitor(), invite(SMITH))));
    await assertFails(setDoc(doc(alice(), fresh), validInvite(SMITH, 'alice')));
    await assertFails(deleteDoc(doc(alice(), invite(SMITH))));
    // An admin cannot list every library's invites, only their own.
    await assertFails(getDocs(collection(smithAdmin(), 'invites')));
    await assertFails(getDocs(query(collection(smithAdmin(), 'invites'), where('libraryId', '==', JONES))));
  });

  it('must be well formed', async () => {
    const invites = smithAdmin();
    await assertFails(setDoc(doc(invites, 'invites/short'), validInvite(SMITH, 'sam')));
    await assertFails(setDoc(doc(invites, fresh), { ...validInvite(SMITH, 'sam'), createdBy: 'alice' }));
    await assertFails(setDoc(doc(invites, fresh), { ...validInvite(SMITH, 'sam'), libraryId: JONES }));
    await assertFails(setDoc(doc(invites, fresh), { ...validInvite(SMITH, 'sam'), libraryId: 7 }));
    await assertFails(setDoc(doc(invites, fresh), { ...validInvite(SMITH, 'sam'), expiresAt: inDays(-1) }));
    await assertFails(setDoc(doc(invites, fresh), { ...validInvite(SMITH, 'sam'), expiresAt: inDays(365) }));
    await assertFails(setDoc(doc(invites, fresh), { ...validInvite(SMITH, 'sam'), redeemedBy: 'alice' }));
    await assertFails(setDoc(doc(invites, fresh), { ...validInvite(SMITH, 'sam'), label: 'x'.repeat(101) }));
    await assertFails(setDoc(doc(invites, fresh), { ...validInvite(SMITH, 'sam'), createdAt: Timestamp.fromMillis(0) }));
    await assertFails(setDoc(doc(invites, fresh), { ...validInvite(SMITH, 'sam'), extra: true }));
  });

  it('cannot be marked as redeemed or moved to another library from the apps', async () => {
    await assertFails(updateDoc(doc(smithAdmin(), invite(SMITH)), { redeemedBy: 'sam' }));
    await assertFails(updateDoc(doc(smithAdmin(), invite(SMITH)), { libraryId: JONES }));
    await assertFails(updateDoc(doc(outsider(), invite(SMITH)), { redeemedBy: 'eve', redeemedAt: serverTimestamp() }));
  });
});
