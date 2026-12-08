import {
  collection,
  deleteDoc,
  doc,
  documentId,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  where,
  type Timestamp,
} from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { useEffect, useState } from 'react';
import { paths, type FavoriteDoc, type ItemDoc, type ItemFlag, type ProgressDoc, type SearchPlan } from '@replay/shared';
import { db, functions } from '../firebase.ts';
import type { Item } from './buckets.ts';

export async function saveProgress(
  libraryId: string,
  uid: string,
  itemId: string,
  positionSec: number,
  durationSec: number,
): Promise<void> {
  if (!(durationSec > 0)) return;
  const progress: ProgressDoc<unknown> = {
    positionSec: Math.round(Math.min(Math.max(positionSec, 0), durationSec) * 10) / 10,
    durationSec: Math.round(durationSec * 10) / 10,
    updatedAt: serverTimestamp(),
  };
  await setDoc(doc(db, paths.progressFor(libraryId, uid, itemId)), progress);
}

/** Favourites are each person's own: nobody else in the family sees them. */
export async function setFavorite(libraryId: string, uid: string, itemId: string, favorite: boolean): Promise<void> {
  const ref = doc(db, paths.favorite(libraryId, uid, itemId));
  if (favorite) await setDoc(ref, { addedAt: serverTimestamp() } satisfies FavoriteDoc<unknown>);
  else await deleteDoc(ref);
}

interface ItemRef {
  libraryId: string;
  itemId: string;
}

export const updateItem = httpsCallable<
  ItemRef & { caption: string; event: string | null; date: string },
  { status: string; bucket: string }
>(functions, 'updateItem');
export const deleteItem = httpsCallable<ItemRef, { status: string }>(functions, 'deleteItem');

interface UploadRef {
  libraryId: string;
  uploadId: string;
}

export const completeUpload = httpsCallable<UploadRef, { status: string; started?: boolean }>(functions, 'completeUpload');
export const discardUpload = httpsCallable<UploadRef, { status: string }>(functions, 'discardUpload');

interface MemberRef {
  libraryId: string;
  uid: string;
}

export const removeMember = httpsCallable<MemberRef, unknown>(functions, 'removeMember');
export const setMemberRole = httpsCallable<MemberRef & { role: 'admin' | 'member' }, unknown>(functions, 'setMemberRole');
export const setAiSettings = httpsCallable<{ libraryId: string; cloudCaptions: boolean }, { cloudCaptions: boolean }>(functions, 'setAiSettings');

interface EditResult {
  /** Null when nothing changed. */
  editId: string | null;
  changed: number;
}
interface FacesRef {
  libraryId: string;
  faceIds: string[];
}

export const nameFaces = httpsCallable<FacesRef & ({ personId: string } | { name: string }), EditResult & { personId: string }>(functions, 'nameFaces');
export const confirmFaces = httpsCallable<FacesRef & { personId: string }, EditResult>(functions, 'confirmFaces');
export const rejectFaces = httpsCallable<FacesRef & { personId: string }, EditResult>(functions, 'rejectFaces');
export const ignoreFaces = httpsCallable<FacesRef & { ignored: boolean }, EditResult>(functions, 'ignoreFaces');
export type PersonChanges = Partial<{
  name: string;
  aliases: string[];
  born: number | null;
  relationship: string | null;
  memberUid: string | null;
  hidden: boolean;
  coverFaceId: string;
}>;
export const updatePerson = httpsCallable<{ libraryId: string; personId: string; changes: PersonChanges }, EditResult>(functions, 'updatePerson');
export const mergePeople = httpsCallable<{ libraryId: string; from: string[]; into: string }, EditResult>(functions, 'mergePeople');
export const splitPerson = httpsCallable<FacesRef & { name?: string }, EditResult & { personId: string }>(functions, 'splitPerson');
export const undoEdit = httpsCallable<{ libraryId: string; editId: string }, EditResult>(functions, 'undoEdit');

export const dismissFlags = httpsCallable<{ libraryId: string; itemIds: string[]; flag: ItemFlag }, EditResult>(functions, 'dismissFlags');
export const settleDupes = httpsCallable<{ libraryId: string; groupId: string; keep: string[] }, EditResult & { deleted: number }>(functions, 'settleDupes');
export const acceptDate = httpsCallable<{ libraryId: string; itemId: string }, EditResult>(functions, 'acceptDate');
export const deleteItems = httpsCallable<{ libraryId: string; itemIds: string[] }, { deleted: number }>(functions, 'deleteItems');
export const dismissMerge = httpsCallable<{ libraryId: string; a: string; b: string }, unknown>(functions, 'dismissMerge');

export const tagItems = httpsCallable<{ libraryId: string; itemIds: string[]; add?: string[]; remove?: string[] }, EditResult>(functions, 'tagItems');
export const renameTag = httpsCallable<{ libraryId: string; tag: string; into: string }, EditResult>(functions, 'renameTag');
export const blockTag = httpsCallable<{ libraryId: string; tag: string; blocked: boolean }, EditResult>(functions, 'blockTag');
/** A date as typed (empty for undated), an event (null for none), or both. */
export const editItems = httpsCallable<{ libraryId: string; itemIds: string[]; date?: string; event?: string | null }, EditResult>(functions, 'editItems');
/** A box on a photo; on a video a moment, `sec`, with or without a box. */
export const drawFace = httpsCallable<
  { libraryId: string; itemId: string; box?: [number, number, number, number]; sec?: number } & ({ personId: string } | { name: string }),
  EditResult & { faceId: string; personId: string; recognisable: boolean }
>(functions, 'drawFace');

/** Every chapter of a video as it should be. A date as typed, empty for none. */
export const editChapters = httpsCallable<
  { libraryId: string; itemId: string; chapters: Array<{ startSec: number; title: string; date: string; event: string | null }> },
  EditResult
>(functions, 'editChapters');

export { failureMessage } from './failure.ts';

/** Firestore takes at most this many IDs in one `in` query. */
const IN_LIMIT = 30;

export async function fetchItems(libraryId: string, ids: readonly string[]): Promise<Item[]> {
  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += IN_LIMIT) chunks.push(ids.slice(i, i + IN_LIMIT));
  const snapshots = await Promise.all(
    chunks.map((chunk) => getDocs(query(collection(db, paths.items(libraryId)), where(documentId(), 'in', chunk)))),
  );
  return snapshots.flatMap((snapshot) => snapshot.docs.map((d) => ({ id: d.id, ...(d.data() as ItemDoc<Timestamp>) })));
}

/**
 * The items with these IDs, for lists that are not a page of the stream:
 * favourites, and videos part-watched. Null while loading. IDs whose item has
 * since been deleted are simply absent.
 */
export function useItemsById(libraryId: string, ids: readonly string[], refresh: unknown = null): Item[] | null {
  const [items, setItems] = useState<Item[] | null>(null);
  const key = [...ids].sort().join(',');
  useEffect(() => {
    let cancelled = false;
    if (key === '') {
      setItems([]);
      return;
    }
    fetchItems(libraryId, key.split(',')).then(
      (found) => {
        if (!cancelled) setItems(found);
      },
      () => {
        if (!cancelled) setItems((current) => current ?? []);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [libraryId, key, refresh]);
  return items;
}

export interface MomentAnswer {
  itemId: string;
  sec: number;
  source: 'picture' | 'speech';
  text: string | null;
}

export interface SearchAnswer {
  plan: SearchPlan;
  hits: Array<{ itemId: string; score: number | null }>;
  method: 'picture' | 'people' | 'tags' | 'none';
  moments: MomentAnswer[];
}
export const searchLibrary = httpsCallable<{ libraryId: string; query: string }, SearchAnswer>(functions, 'searchLibrary');
