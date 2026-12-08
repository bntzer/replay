import { FieldValue, type Firestore, type Transaction } from 'firebase-admin/firestore';
import {
  faceIdOf,
  paths,
  peopleOfFaces,
  yearOfDate,
  type FaceDoc,
  type ItemDoc,
} from '@replay/shared';
import { cosineDistance, type FoundFace } from '@replay/vision';
import { PeopleDelta } from './ledger.ts';

export type Box = [number, number, number, number];

export function boxIoU(a: Box, b: Box): number {
  const x1 = Math.max(a[0], b[0]);
  const y1 = Math.max(a[1], b[1]);
  const x2 = Math.min(a[0] + a[2], b[0] + b[2]);
  const y2 = Math.min(a[1] + a[3], b[1] + b[3]);
  const overlap = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  const union = a[2] * a[3] + b[2] * b[3] - overlap;
  return union > 0 ? overlap / union : 0;
}

type VectorValue = FirebaseFirestore.VectorValue;

/** A stored vector as numbers. firebase-admin does not export the class to test against. */
export function vectorOf(value: unknown): number[] | null {
  if (Array.isArray(value)) return value as number[];
  const vector = value as Partial<VectorValue> | null;
  return typeof vector?.toArray === 'function' ? vector.toArray() : null;
}

/** A stored face, with its ID. */
export interface StoredFace {
  id: string;
  face: FaceDoc;
}

/** Overlap that makes a face found again the same face. */
const SAME_FACE_IOU = 0.4;
/** A video's faces are shown from whichever frame is best, so they are matched by who they look like. */
const SAME_TRACK_DISTANCE = 0.5;

/**
 * Pairs the faces stored for an item with the faces just found in it, best
 * matches first, each at most once. Drawn faces are a person's own and are
 * never matched.
 */
export function matchFaces(stored: readonly StoredFace[], found: readonly FoundFace[], kind: ItemDoc['kind']): Map<string, number> {
  const candidates: Array<{ id: string; index: number; score: number }> = [];
  for (const { id, face } of stored) {
    if (face.source === 'drawn') continue;
    const embedding = vectorOf(face.embedding);
    found.forEach((f, index) => {
      if (kind === 'video') {
        if (!embedding) return;
        const distance = cosineDistance(embedding, f.embedding);
        if (distance < SAME_TRACK_DISTANCE) candidates.push({ id, index, score: 1 - distance });
      } else {
        const overlap = boxIoU(face.box, f.box);
        if (overlap >= SAME_FACE_IOU) candidates.push({ id, index, score: overlap });
      }
    });
  }
  candidates.sort((a, b) => b.score - a.score);
  const matches = new Map<string, number>();
  const used = new Set<number>();
  for (const { id, index } of candidates) {
    if (matches.has(id) || used.has(index)) continue;
    matches.set(id, index);
    used.add(index);
  }
  return matches;
}

/** Faces a person has had a say in: kept even when the faces are found again and they are not among them. */
const isHumanWork = (face: FaceDoc) => face.assignedBy === 'person' || face.ignored || face.source === 'drawn' || face.rejected.length > 0;

export async function readItemFaces(db: Firestore, transaction: Transaction | null, libraryId: string, itemId: string): Promise<StoredFace[]> {
  const query = db.collection(paths.faces(libraryId)).where('itemId', '==', itemId);
  const snapshot = transaction ? await transaction.get(query) : await query.get();
  return snapshot.docs.map((doc) => ({ id: doc.id, face: doc.data() as FaceDoc }));
}

export const nextCounter = (ids: readonly string[]) =>
  ids.reduce((max, id) => Math.max(max, parseInt(id.slice(17), 36) || 0), -1) + 1;

export interface SavedFaces {
  /** Faces that are new, or kept but not yet anyone's: the ones to try to recognise. */
  unassigned: string[];
  people: string[];
  /** The ID each face found was stored under, in the order found. */
  ids: string[];
}

/**
 * Stores the faces just found in an item. A face found again keeps its ID,
 * and whoever it was said to be; faces that are gone are removed unless a
 * person named, rejected or drew them. Keeps the item's people and every
 * person's counts in step.
 */
export async function saveFaces(
  db: Firestore,
  libraryId: string,
  itemId: string,
  item: Pick<ItemDoc, 'kind' | 'takenAt' | 'datePrecision'>,
  found: readonly FoundFace[],
): Promise<SavedFaces> {
  return db.runTransaction(async (transaction) => {
    const stored = await readItemFaces(db, transaction, libraryId, itemId);
    const matches = matchFaces(stored, found, item.kind);
    const delta = new PeopleDelta();
    const after: Array<{ id: string; face: Pick<FaceDoc, 'personId' | 'ignored'> }> = [];
    const unassigned: string[] = [];
    const takenAt = item.takenAt;
    const year = yearOfDate(item);

    const facts = (f: FoundFace) => ({
      itemId,
      kind: item.kind,
      box: f.box,
      landmarks: f.landmarks,
      embedding: FieldValue.vector(Array.from(f.embedding)),
      score: f.score,
      sharpness: f.sharpness,
      size: f.size,
      frameSec: f.frameSec,
      seenAt: f.seenAt,
      takenAt,
      year,
      clusterable: f.clusterable,
      updatedAt: FieldValue.serverTimestamp(),
    });

    const matchedIndexes = new Set(matches.values());
    const ids: string[] = [];
    for (const [id, index] of matches) ids[index] = id;
    for (const { id, face } of stored) {
      const ref = db.doc(paths.face(libraryId, id));
      const index = matches.get(id);
      if (index !== undefined) {
        transaction.update(ref, facts(found[index]!));
        after.push({ id, face });
        if (!face.personId && !face.ignored) unassigned.push(id);
      } else if (isHumanWork(face)) {
        after.push({ id, face });
      } else {
        transaction.delete(ref);
        delta.face(face.personId, -1);
      }
    }

    let counter = nextCounter(stored.map((s) => s.id));
    found.forEach((f, index) => {
      if (matchedIndexes.has(index)) return;
      const id = faceIdOf(itemId, counter++);
      ids[index] = id;
      const face: FaceDoc<FieldValue, VectorValue> = {
        ...facts(f),
        embedding: FieldValue.vector(Array.from(f.embedding)),
        personId: null,
        assignedBy: null,
        assignedByUid: null,
        distance: null,
        rejected: [],
        assigned: false,
        source: 'detected',
        ignored: false,
      };
      transaction.create(db.doc(paths.face(libraryId, id)), face);
      after.push({ id, face });
      unassigned.push(id);
    });

    const before = peopleOfFaces(stored.map((s) => s.face));
    const people = peopleOfFaces(after.map((a) => a.face));
    delta.item(before, people);
    delta.apply(db, libraryId, transaction);
    if (before.join() !== people.join()) setItemPeople(db, transaction, libraryId, itemId, people);
    return { unassigned, people, ids };
  });
}

/** Writes an item's people where they are read: on the item, and beside its embedding for search. */
export function setItemPeople(db: Firestore, transaction: Transaction, libraryId: string, itemId: string, people: string[]): void {
  transaction.update(db.doc(paths.item(libraryId, itemId)), { people });
  transaction.set(db.doc(paths.embedding(libraryId, itemId)), { people }, { merge: true });
}
