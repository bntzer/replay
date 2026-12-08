import { collection, onSnapshot, orderBy, query, where, type Timestamp } from 'firebase/firestore';
import { useEffect, useState } from 'react';
import { paths, type FaceDoc } from '@replay/shared';
import { db } from '../firebase.ts';

/** A face as the apps read it. The embedding is never needed here. */
export type Face = Omit<FaceDoc<Timestamp>, 'embedding'> & { id: string };

const faceOf = (id: string, data: FaceDoc<Timestamp>): Face => {
  const { embedding: _, ...rest } = data;
  return { id, ...rest };
};

/** The faces in one photo or video, kept up to date. Null while loading. */
export function useItemFaces(libraryId: string, itemId: string | null): Face[] | null {
  const [faces, setFaces] = useState<Face[] | null>(null);
  useEffect(() => {
    setFaces(null);
    if (!itemId) return;
    return onSnapshot(
      query(collection(db, paths.faces(libraryId)), where('itemId', '==', itemId)),
      (snapshot) => setFaces(snapshot.docs.map((d) => faceOf(d.id, d.data() as FaceDoc<Timestamp>)).filter((face) => !face.ignored)),
      () => setFaces([]),
    );
  }, [libraryId, itemId]);
  return faces;
}

/** Faces the clustering put with someone and nobody has checked, least sure first. */
export function useFacesToCheck(libraryId: string, personId: string): Face[] | null {
  const [faces, setFaces] = useState<Face[] | null>(null);
  useEffect(() => {
    setFaces(null);
    return onSnapshot(
      query(collection(db, paths.faces(libraryId)), where('personId', '==', personId), where('assignedBy', '==', 'auto'), orderBy('distance', 'desc')),
      (snapshot) => setFaces(snapshot.docs.map((d) => faceOf(d.id, d.data() as FaceDoc<Timestamp>))),
      () => setFaces([]),
    );
  }, [libraryId, personId]);
  return faces;
}

/** Where someone is first seen in each video they are in, by item ID. */
export function useVideoAppearances(libraryId: string, personId: string): ReadonlyMap<string, number> | undefined {
  const [times, setTimes] = useState<ReadonlyMap<string, number> | undefined>(undefined);
  useEffect(() => {
    setTimes(undefined);
    return onSnapshot(
      query(collection(db, paths.faces(libraryId)), where('personId', '==', personId), where('kind', '==', 'video')),
      (snapshot) => {
        const first = new Map<string, number>();
        for (const d of snapshot.docs) {
          const face = d.data() as FaceDoc<Timestamp>;
          const sec = Math.min(...(face.seenAt.length ? face.seenAt : [face.frameSec ?? 0]));
          if (!first.has(face.itemId) || sec < first.get(face.itemId)!) first.set(face.itemId, sec);
        }
        setTimes(first);
      },
      () => setTimes(undefined),
    );
  }, [libraryId, personId]);
  return times;
}
