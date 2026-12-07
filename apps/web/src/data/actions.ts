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
import { paths, type FavoriteDoc, type ItemDoc, type ProgressDoc } from '@replay/shared';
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
