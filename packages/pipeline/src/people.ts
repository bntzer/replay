import {
  FieldPath,
  FieldValue,
  GrpcStatus,
  type DocumentData,
  type Firestore,
  type Query,
  type QueryDocumentSnapshot,
  type Timestamp,
} from 'firebase-admin/firestore';
import {
  generatePersonId,
  mergeKey,
  paths,
  peopleOfFaces,
  type FaceDoc,
  type PeopleReviewDoc,
  type PersonDoc,
  type PersonSummary,
} from '@replay/shared';
import {
  CLUSTER_TUNING,
  clusterFaces,
  facesCamera,
  isClusterable,
  recognizeFace,
  type ClusterFace,
  type ClusterTuning,
  type DotProducts,
} from '@replay/vision';
import { Writes } from './bulk.ts';
import { readItemFaces, setItemPeople, vectorOf } from './faces.ts';
import { PeopleDelta } from './ledger.ts';

const PAGE = 5000;

async function* pages(query: Query): AsyncGenerator<QueryDocumentSnapshot[]> {
  let last: QueryDocumentSnapshot | undefined;
  for (;;) {
    let page = query.orderBy(FieldPath.documentId()).limit(PAGE);
    if (last) page = page.startAfter(last);
    const snapshot = await page.get();
    if (snapshot.size > 0) yield snapshot.docs;
    if (snapshot.size < PAGE) return;
    last = snapshot.docs.at(-1);
  }
}

interface FaceState {
  id: string;
  itemId: string;
  personId: string | null;
  assignedBy: FaceDoc['assignedBy'];
  distance: number | null;
  ignored: boolean;
  score: number;
  size: number;
  clusterable: boolean;
  updateTime: Timestamp;
}

const stateOf = (doc: QueryDocumentSnapshot | FirebaseFirestore.DocumentSnapshot): FaceState => {
  const face = doc.data() as FaceDoc;
  return {
    id: doc.id,
    itemId: face.itemId,
    personId: face.personId ?? null,
    assignedBy: face.assignedBy ?? null,
    distance: face.distance ?? null,
    ignored: face.ignored === true,
    score: face.score ?? 0,
    size: face.size ?? 0,
    clusterable: face.clusterable !== false,
    updateTime: doc.updateTime!,
  };
};

/** Distance changes smaller than this are not worth a write. */
const DISTANCE_SLACK = 0.05;

/** The face to show for a person: one good enough to cluster, then the biggest and surest. */
const coverRank = (face: FaceState) => (face.clusterable ? 1e6 : 0) + face.size * face.score;

export interface ReclusterResult {
  faces: number;
  changed: number;
  people: number;
  created: number;
  removed: number;
  merges: number;
  outliers: number;
  seconds: number;
}

/**
 * Groups every face in the library again. Faces a person placed stay where
 * they are and steer the rest; groups keep their IDs from run to run; people
 * with names are never removed. Writes only what changed, and never over a
 * face someone edited while it ran. Also recounts everyone, which mends any
 * count that drifted.
 */
export async function reclusterLibrary(
  db: Firestore,
  libraryId: string,
  options: { similarity?: DotProducts; tuning?: ClusterTuning; log?: (line: string) => void } = {},
): Promise<ReclusterResult> {
  const started = Date.now();
  const log = options.log ?? (() => {});
  // Cleared first, so faces found while this runs mark it due again.
  await db.doc(paths.peopleReview(libraryId)).set({ dirty: false }, { merge: true });

  const peopleSnapshot = await db.collection(paths.people(libraryId)).get();
  const people = new Map<string, { doc: PersonDoc; updateTime: Timestamp }>();
  for (const doc of peopleSnapshot.docs) {
    const person = doc.data() as PersonDoc;
    if (!person.mergedInto) people.set(doc.id, { doc: person, updateTime: doc.updateTime });
  }

  const faces = new Map<string, FaceState>();
  const input: ClusterFace[] = [];
  const fields = ['itemId', 'embedding', 'year', 'personId', 'assignedBy', 'distance', 'rejected', 'clusterable', 'ignored', 'score', 'size'];
  for await (const docs of pages(db.collection(paths.faces(libraryId)).select(...fields))) {
    for (const doc of docs) {
      const state = stateOf(doc);
      faces.set(doc.id, state);
      const face = doc.data() as FaceDoc;
      const embedding = vectorOf(face.embedding);
      if (state.ignored || !embedding?.length) continue;
      const human = state.assignedBy === 'person' && state.personId !== null;
      input.push({
        id: doc.id,
        itemId: state.itemId,
        embedding: Float32Array.from(embedding),
        year: face.year ?? null,
        personId: human || (state.personId && people.has(state.personId)) ? state.personId : null,
        human,
        rejected: face.rejected ?? [],
        clusterable: state.clusterable,
      });
    }
    log(`Read ${faces.size} faces`);
  }

  const clusterStarted = Date.now();
  const result = await clusterFaces(
    input,
    [...people].map(([id, { doc }]) => ({ id, named: Boolean(doc.name) })),
    generatePersonId,
    { similarity: options.similarity, tuning: options.tuning },
  );
  log(`Grouped ${input.length} faces in ${((Date.now() - clusterStarted) / 1000).toFixed(1)}s`);

  const failed = new Set<string>();
  // Writes that lose a race are noted in `failed` and dealt with below, not thrown.
  const ignore = () => {};
  const writes = new Writes(db, (error) => {
    if (error.code !== GrpcStatus.FAILED_PRECONDITION && error.code !== GrpcStatus.NOT_FOUND) return false;
    failed.add(error.documentRef.path);
    return true;
  });
  const { writer } = writes;

  const created = new Set(result.created);
  for (const id of created) {
    const person: PersonDoc<FieldValue> = {
      name: '',
      aliases: [],
      born: null,
      relationship: null,
      memberUid: null,
      coverFaceId: null,
      faceCount: 0,
      itemCount: 0,
      hidden: false,
      mergedInto: null,
      createdBy: null,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    };
    writes.create(db.doc(paths.person(libraryId, id)), person);
  }

  let changed = 0;
  for (const [id, assignment] of result.assignments) {
    const state = faces.get(id);
    if (!state) continue;
    const moved = assignment.personId !== state.personId;
    const nearer = Math.abs((assignment.distance ?? 0) - (state.distance ?? 0)) > DISTANCE_SLACK;
    if (!moved && !nearer) continue;
    changed++;
    writer.update(
      db.doc(paths.face(libraryId, id)),
      {
        personId: assignment.personId,
        assignedBy: assignment.personId ? 'auto' : null,
        assignedByUid: null,
        distance: assignment.distance,
        assigned: assignment.personId !== null,
        updatedAt: FieldValue.serverTimestamp(),
      },
      { lastUpdateTime: state.updateTime },
    ).catch(ignore);
    state.personId = assignment.personId;
    state.assignedBy = assignment.personId ? 'auto' : null;
  }
  await writer.flush();

  // A face someone changed while this ran is as they left it.
  const facePrefix = `${paths.faces(libraryId)}/`;
  const raced = [...failed].filter((path) => path.startsWith(facePrefix));
  for (const path of raced) {
    const doc = await db.doc(path).get();
    if (doc.exists) faces.set(doc.id, stateOf(doc));
    else faces.delete(doc.id);
  }
  if (raced.length > 0) log(`${raced.length} faces were edited while this ran and were left as they were`);

  const byItem = new Map<string, FaceState[]>();
  const byPerson = new Map<string, FaceState[]>();
  for (const face of faces.values()) {
    byItem.set(face.itemId, [...(byItem.get(face.itemId) ?? []), face]);
    if (face.personId && !face.ignored) byPerson.set(face.personId, [...(byPerson.get(face.personId) ?? []), face]);
  }

  let itemsChanged = 0;
  for await (const docs of pages(db.collection(paths.items(libraryId)).select('people'))) {
    for (const doc of docs) {
      const stored: string[] = (doc.get('people') as string[] | undefined) ?? [];
      const people = peopleOfFaces(byItem.get(doc.id) ?? []);
      if ([...stored].sort().join() === people.join()) continue;
      itemsChanged++;
      writer.update(doc.ref, { people }, { lastUpdateTime: doc.updateTime }).catch(ignore);
      writes.set(db.doc(paths.embedding(libraryId, doc.id)), { people }, { merge: true });
    }
  }
  log(`${changed} faces and ${itemsChanged} items changed`);

  let removed = 0;
  for (const id of new Set([...people.keys(), ...created])) {
    const own = byPerson.get(id) ?? [];
    const existing = people.get(id);
    const ref = db.doc(paths.person(libraryId, id));
    if (own.length === 0 && existing && !existing.doc.name && !existing.doc.memberUid) {
      removed++;
      writer.delete(ref, { lastUpdateTime: existing.updateTime }).catch(ignore);
      continue;
    }
    const faceCount = own.length;
    const itemCount = new Set(own.map((face) => face.itemId)).size;
    const keepCover = existing?.doc.coverFaceId && own.some((face) => face.id === existing.doc.coverFaceId);
    const coverFaceId = keepCover
      ? existing!.doc.coverFaceId
      : (own.reduce<FaceState | null>((best, face) => (!best || coverRank(face) > coverRank(best) ? face : best), null)?.id ?? null);
    if (existing && existing.doc.faceCount === faceCount && existing.doc.itemCount === itemCount && existing.doc.coverFaceId === coverFaceId) continue;
    writes.set(ref, { faceCount, itemCount, coverFaceId, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  }
  await writes.close();

  const summary: Record<string, PersonSummary> = {};
  const fresh = await db.collection(paths.people(libraryId)).get();
  for (const doc of fresh.docs) {
    const person = doc.data() as PersonDoc;
    if (person.mergedInto) continue;
    summary[doc.id] = {
      name: person.name ?? '',
      aliases: person.aliases ?? [],
      count: person.itemCount ?? 0,
      coverFaceId: person.coverFaceId ?? null,
      hidden: person.hidden === true,
      born: person.born ?? null,
    };
  }
  await db.doc(paths.peopleSummary(libraryId)).set({ people: summary });

  const live = (id: string) => id in summary;
  const notSame = new Set(((await db.doc(paths.peopleReview(libraryId)).get()).get('notSame') as string[] | undefined) ?? []);
  const review: PeopleReviewDoc = {
    merges: result.merges.filter((m) => live(m.a) && live(m.b) && !notSame.has(mergeKey(m.a, m.b))),
    outliers: result.outliers.filter((o) => live(o.personId) && faces.get(o.faceId)?.personId === o.personId),
    updatedAt: FieldValue.serverTimestamp(),
  };
  await db.doc(paths.peopleReview(libraryId)).set(review, { merge: true });

  return {
    faces: faces.size,
    changed,
    people: Object.keys(summary).length,
    created: created.size,
    removed,
    merges: review.merges.length,
    outliers: review.outliers.length,
    seconds: Math.round((Date.now() - started) / 100) / 10,
  };
}

/** How many of the nearest placed faces a new face is compared with. */
const NEIGHBOURS = 10;
const NEAREST_DISTANCE = '_distance';

/**
 * Puts an item's new faces with people they clearly are, from the nearest
 * faces already placed. Faces it is not sure of wait for the next full run,
 * which is marked due.
 */
export async function recognizeFaces(
  db: Firestore,
  libraryId: string,
  itemId: string,
  faceIds: readonly string[],
  tuning: ClusterTuning = CLUSTER_TUNING,
): Promise<{ assigned: number; left: number }> {
  if (faceIds.length === 0) return { assigned: 0, left: 0 };
  const collection = db.collection(paths.faces(libraryId));
  const matches: Array<{ id: string; personId: string; distance: number }> = [];
  for (const id of faceIds) {
    const face = (await collection.doc(id).get()).data() as FaceDoc | undefined;
    const embedding = vectorOf(face?.embedding);
    if (!face || face.personId || face.ignored || !embedding?.length) continue;
    const nearest = await collection
      .where('assigned', '==', true)
      .findNearest({ vectorField: 'embedding', queryVector: embedding, limit: NEIGHBOURS, distanceMeasure: 'COSINE', distanceResultField: NEAREST_DISTANCE })
      .get();
    const neighbours = nearest.docs
      .map((doc) => doc.data() as DocumentData)
      .filter((doc) => doc.itemId !== itemId && typeof doc.personId === 'string' && typeof doc[NEAREST_DISTANCE] === 'number')
      .map((doc) => ({ personId: doc.personId as string, distance: doc[NEAREST_DISTANCE] as number }));
    const match = recognizeFace({ rejected: face.rejected ?? [], clusterable: face.clusterable !== false }, neighbours, tuning);
    if (match?.personId) matches.push({ id, personId: match.personId, distance: match.distance ?? 0 });
  }

  const assigned =
    matches.length === 0
      ? 0
      : await db.runTransaction(async (transaction) => {
          const stored = await readItemFaces(db, transaction, libraryId, itemId);
          const byId = new Map(stored.map(({ id, face }) => [id, { ...face }]));
          const before = peopleOfFaces([...byId.values()]);
          const taken = new Set(before);
          const delta = new PeopleDelta();
          let n = 0;
          for (const match of [...matches].sort((a, b) => a.distance - b.distance)) {
            const face = byId.get(match.id);
            if (!face || face.personId || face.ignored || taken.has(match.personId)) continue;
            taken.add(match.personId);
            face.personId = match.personId;
            transaction.update(db.doc(paths.face(libraryId, match.id)), {
              personId: match.personId,
              assignedBy: 'auto',
              assignedByUid: null,
              distance: match.distance,
              assigned: true,
              updatedAt: FieldValue.serverTimestamp(),
            });
            delta.face(match.personId, 1);
            n++;
          }
          const after = peopleOfFaces([...byId.values()]);
          delta.item(before, after).apply(db, libraryId, transaction);
          if (before.join() !== after.join()) setItemPeople(db, transaction, libraryId, itemId, after);
          return n;
        });

  const left = faceIds.length - assigned;
  if (left > 0) await markPeopleDirty(db, libraryId);
  return { assigned, left };
}

/** Asks the nightly run to group faces again. */
export const markPeopleDirty = (db: Firestore, libraryId: string) =>
  db.doc(paths.peopleReview(libraryId)).set({ dirty: true }, { merge: true });

/**
 * Decides again which stored faces are good enough to group, for a change
 * of the rules, reading no media. A video's face is judged by the frame it
 * is shown from, and can only lose its place: the other frames are not kept.
 * Returns how many changed; the next grouping takes them into account.
 */
export async function rejudgeFaces(db: Firestore, libraryId: string): Promise<number> {
  const writes = new Writes(db);
  let changed = 0;
  let failure: unknown = null;
  const fields = ['box', 'landmarks', 'score', 'size', 'sharpness', 'frameSec', 'clusterable'];
  for await (const docs of pages(db.collection(paths.faces(libraryId)).select(...fields))) {
    for (const doc of docs) {
      const face = doc.data() as Pick<FaceDoc, 'box' | 'landmarks' | 'score' | 'size' | 'sharpness' | 'frameSec' | 'clusterable'>;
      const clusterable = face.frameSec === null ? isClusterable(face) : face.clusterable && facesCamera(face);
      if (clusterable === face.clusterable) continue;
      changed++;
      // A face can go with its item while this runs.
      writes.writer.update(doc.ref, { clusterable }).catch((error: { code?: number }) => {
        if (error.code === GrpcStatus.NOT_FOUND) changed--;
        else failure ??= error;
      });
    }
  }
  await writes.close();
  if (failure) throw failure;
  if (changed > 0) await markPeopleDirty(db, libraryId);
  return changed;
}

/** Libraries whose faces have changed since they were last grouped. */
export async function dirtyLibraries(db: Firestore): Promise<string[]> {
  const libraries = await db.collection(paths.libraries).select().get();
  const reviews = libraries.empty ? [] : await db.getAll(...libraries.docs.map((doc) => db.doc(paths.peopleReview(doc.id))));
  return reviews.filter((review) => review.get('dirty') === true).map((review) => review.ref.parent.parent!.id);
}
