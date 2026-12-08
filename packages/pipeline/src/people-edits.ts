import { FieldValue, type Firestore } from 'firebase-admin/firestore';
import {
  ALIASES_MAX,
  PERSON_NAME_MAX_LENGTH,
  generatePersonId,
  itemIdOfFace,
  paths,
  peopleOfFaces,
  type EditAction,
  type EditDoc,
  type FaceDoc,
  type PersonDoc,
  type PersonSummary,
} from '@replay/shared';
import { CLUSTER_TUNING } from '@replay/vision';
import { undoCleanupEdit } from './cleanup.ts';
import { undoItemEdit } from './item-edits.ts';
import { readItemFaces, setItemPeople } from './faces.ts';
import { PeopleDelta } from './ledger.ts';
import { markPeopleDirty } from './people.ts';
import { mapConcurrent } from './store.ts';

/** The parts of a face a person can change. */
export type FaceFields = Pick<FaceDoc, 'personId' | 'assignedBy' | 'assignedByUid' | 'distance' | 'rejected' | 'ignored'>;
export type FaceEdit = (face: FaceFields) => FaceFields;

const fieldsOf = (face: FaceDoc): FaceFields => ({
  personId: face.personId ?? null,
  assignedBy: face.assignedBy ?? null,
  assignedByUid: face.assignedByUid ?? null,
  distance: face.distance ?? null,
  rejected: face.rejected ?? [],
  ignored: face.ignored === true,
});

const sameFields = (a: FaceFields, b: FaceFields) =>
  a.personId === b.personId &&
  a.assignedBy === b.assignedBy &&
  a.assignedByUid === b.assignedByUid &&
  a.distance === b.distance &&
  a.ignored === b.ignored &&
  a.rejected.join() === b.rejected.join();

/** A face as it was before an edit, to put it back. */
export interface FaceBefore extends FaceFields {
  faceId: string;
}

/** How many items are edited at once: each is its own transaction. */
const ITEMS_AT_ONCE = 16;

/**
 * Changes faces, one transaction per item, so that a person is never in one
 * photo twice and every count stays exact. When a face is put with someone
 * already in its photo, the other face is taken off them, or with
 * `giveWay` the edited face is left with nobody. Returns every face that
 * changed as it was before, for undoing.
 */
export async function editFaces(
  db: Firestore,
  libraryId: string,
  edits: ReadonlyMap<string, FaceEdit>,
  options: { giveWay?: boolean } = {},
): Promise<FaceBefore[]> {
  const byItem = new Map<string, string[]>();
  for (const faceId of edits.keys()) byItem.set(itemIdOfFace(faceId), [...(byItem.get(itemIdOfFace(faceId)) ?? []), faceId]);
  const before: FaceBefore[] = [];
  await mapConcurrent([...byItem], ITEMS_AT_ONCE, async ([itemId, faceIds]) => {
    const changed = await db.runTransaction(async (transaction) => {
      const stored = await readItemFaces(db, transaction, libraryId, itemId);
      const now = new Map(stored.map(({ id, face }) => [id, fieldsOf(face)]));
      const was = new Map(now);
      for (const faceId of faceIds) {
        const face = now.get(faceId);
        if (!face) continue;
        const next = edits.get(faceId)!({ ...face, rejected: [...face.rejected] });
        if (next.ignored || (next.personId && next.rejected.includes(next.personId))) next.personId = null;
        if (!next.personId && next.assignedBy === 'auto') next.assignedBy = null;
        if (next.personId && options.giveWay && [...now].some(([otherId, other]) => otherId !== faceId && other.personId === next.personId)) {
          next.personId = null;
          next.assignedBy = null;
          next.assignedByUid = null;
        }
        now.set(faceId, next);
        if (!next.personId) continue;
        for (const [otherId, other] of now) {
          if (otherId !== faceId && other.personId === next.personId) now.set(otherId, { ...other, personId: null, assignedBy: null, assignedByUid: null, distance: null });
        }
      }

      const delta = new PeopleDelta();
      const out: FaceBefore[] = [];
      for (const [faceId, face] of now) {
        const old = was.get(faceId)!;
        if (sameFields(old, face)) continue;
        out.push({ faceId, ...old });
        if (!old.ignored) delta.face(old.personId, -1);
        if (!face.ignored) delta.face(face.personId, 1);
        transaction.update(db.doc(paths.face(libraryId, faceId)), { ...face, assigned: face.personId !== null, updatedAt: FieldValue.serverTimestamp() });
      }
      const peopleBefore = peopleOfFaces([...was.values()]);
      const peopleAfter = peopleOfFaces([...now.values()]);
      delta.item(peopleBefore, peopleAfter).apply(db, libraryId, transaction);
      if (peopleBefore.join() !== peopleAfter.join()) setItemPeople(db, transaction, libraryId, itemId, peopleAfter);
      return out;
    });
    before.push(...changed);
  });
  return before;
}

/** Puts faces back as they were before an edit. */
export async function restoreFaces(db: Firestore, libraryId: string, faces: readonly FaceBefore[]): Promise<FaceBefore[]> {
  const edits = new Map<string, FaceEdit>();
  for (const { faceId, ...fields } of faces) edits.set(faceId, () => ({ ...fields, rejected: [...fields.rejected] }));
  return editFaces(db, libraryId, edits);
}

/** Faces whose person a human decided. */
export const byPerson = (personId: string | null, uid: string): FaceEdit => (face) => ({
  ...face,
  personId,
  assignedBy: personId ? 'person' : null,
  assignedByUid: personId ? uid : null,
  distance: null,
  rejected: personId ? face.rejected.filter((id) => id !== personId) : face.rejected,
  ignored: false,
});

export async function writeEdit(
  db: Firestore,
  libraryId: string,
  edit: { action: EditAction; by: string; summary: string; undo: Record<string, unknown> | null },
): Promise<string> {
  const doc: EditDoc<FieldValue> = { ...edit, at: FieldValue.serverTimestamp(), undone: false };
  const ref = await db.collection(paths.edits(libraryId)).add(doc);
  return ref.id;
}

export class PeopleEditError extends Error {
  constructor(
    readonly code: 'invalid-argument' | 'not-found' | 'failed-precondition',
    message: string,
  ) {
    super(message);
  }
}

export function cleanName(name: unknown): string {
  if (typeof name !== 'string') throw new PeopleEditError('invalid-argument', 'A name is required.');
  const cleaned = name.replace(/\s+/g, ' ').trim();
  if (!cleaned) throw new PeopleEditError('invalid-argument', 'A name is required.');
  if (cleaned.length > PERSON_NAME_MAX_LENGTH) throw new PeopleEditError('invalid-argument', `Names are at most ${PERSON_NAME_MAX_LENGTH} characters.`);
  return cleaned;
}

const summaryOf = (person: Pick<PersonDoc, 'name' | 'aliases' | 'coverFaceId' | 'hidden' | 'born'>): Omit<PersonSummary, 'count'> => ({
  name: person.name,
  aliases: person.aliases,
  coverFaceId: person.coverFaceId,
  hidden: person.hidden,
  born: person.born,
});

/**
 * The person with this name, or a new one. Names are matched without regard
 * to case, so "nana" and "Nana" are one person.
 */
export async function personNamed(db: Firestore, libraryId: string, name: string, uid: string): Promise<{ personId: string; created: boolean }> {
  const wanted = name.toLowerCase();
  const summary = (await db.doc(paths.peopleSummary(libraryId)).get()).get('people') as Record<string, PersonSummary> | undefined;
  const existing = Object.entries(summary ?? {}).find(([, person]) => person.name?.toLowerCase() === wanted);
  if (existing) {
    const doc = await db.doc(paths.person(libraryId, existing[0])).get();
    if (doc.exists && !doc.get('mergedInto')) return { personId: existing[0], created: false };
  }
  const personId = generatePersonId();
  const person: PersonDoc<FieldValue> = {
    name,
    aliases: [],
    born: null,
    relationship: null,
    memberUid: null,
    coverFaceId: null,
    faceCount: 0,
    itemCount: 0,
    hidden: false,
    mergedInto: null,
    createdBy: uid,
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  };
  const batch = db.batch();
  batch.create(db.doc(paths.person(libraryId, personId)), person);
  batch.set(db.doc(paths.peopleSummary(libraryId)), { people: { [personId]: { ...summaryOf(person), count: 0 } } }, { merge: true });
  await batch.commit();
  return { personId, created: true };
}

export async function requirePerson(db: Firestore, libraryId: string, personId: string): Promise<PersonDoc> {
  const doc = await db.doc(paths.person(libraryId, personId)).get();
  const person = doc.data() as PersonDoc | undefined;
  if (!person || person.mergedInto) throw new PeopleEditError('not-found', 'That person is not in this library.');
  return person;
}

export async function setCoverIfNone(db: Firestore, libraryId: string, personId: string, faceId: string | undefined): Promise<void> {
  if (!faceId) return;
  await db.runTransaction(async (transaction) => {
    const ref = db.doc(paths.person(libraryId, personId));
    const person = (await transaction.get(ref)).data() as PersonDoc | undefined;
    if (!person || person.coverFaceId) return;
    transaction.update(ref, { coverFaceId: faceId });
    transaction.set(db.doc(paths.peopleSummary(libraryId)), { people: { [personId]: { coverFaceId: faceId } } }, { merge: true });
  });
}

export interface EditResult {
  editId: string | null;
  changed: number;
}

export async function finishEdit(
  db: Firestore,
  libraryId: string,
  action: EditAction,
  uid: string,
  summary: string,
  faces: FaceBefore[],
  extra: Record<string, unknown> = {},
): Promise<EditResult> {
  if (faces.length === 0 && Object.keys(extra).length === 0) return { editId: null, changed: 0 };
  await markPeopleDirty(db, libraryId);
  const editId = await writeEdit(db, libraryId, { action, by: uid, summary, undo: { faces, ...extra } });
  return { editId, changed: faces.length };
}

/** Says who faces are: an existing person, or one found or made by name. */
export async function nameFaces(
  db: Firestore,
  libraryId: string,
  uid: string,
  input: { faceIds: readonly string[]; personId?: string; name?: string },
): Promise<EditResult & { personId: string }> {
  let personId = input.personId;
  let label: string;
  if (personId) label = (await requirePerson(db, libraryId, personId)).name;
  else {
    label = cleanName(input.name);
    personId = (await personNamed(db, libraryId, label, uid)).personId;
  }
  const edit = byPerson(personId, uid);
  const faces = await editFaces(db, libraryId, new Map(input.faceIds.map((id) => [id, edit])));
  await setCoverIfNone(db, libraryId, personId, input.faceIds[0]);
  const plural = input.faceIds.length === 1 ? 'a face' : `${input.faceIds.length} faces`;
  return { ...(await finishEdit(db, libraryId, 'nameFaces', uid, `Named ${plural} ${label || 'an unnamed person'}`, faces)), personId };
}

/** Says faces put with a person by the clustering are them. */
export async function confirmFaces(db: Firestore, libraryId: string, uid: string, input: { faceIds: readonly string[]; personId: string }): Promise<EditResult> {
  const person = await requirePerson(db, libraryId, input.personId);
  const edit: FaceEdit = (face) => (face.personId === input.personId ? byPerson(input.personId, uid)(face) : face);
  const faces = await editFaces(db, libraryId, new Map(input.faceIds.map((id) => [id, edit])));
  return finishEdit(db, libraryId, 'confirmFaces', uid, `Confirmed ${faces.length} faces of ${person.name || 'an unnamed person'}`, faces);
}

/** "Not this person": takes faces off someone, and keeps them off. */
export async function rejectFaces(db: Firestore, libraryId: string, uid: string, input: { faceIds: readonly string[]; personId: string }): Promise<EditResult> {
  const person = await requirePerson(db, libraryId, input.personId);
  const edit: FaceEdit = (face) => ({
    ...face,
    rejected: face.rejected.includes(input.personId) ? face.rejected : [...face.rejected, input.personId],
    ...(face.personId === input.personId ? { personId: null, assignedBy: null, assignedByUid: null, distance: null } : {}),
  });
  const faces = await editFaces(db, libraryId, new Map(input.faceIds.map((id) => [id, edit])));
  return finishEdit(db, libraryId, 'rejectFaces', uid, `Said ${faces.length} faces are not ${person.name || 'an unnamed person'}`, faces);
}

/** "Not a face": a statue, a poster, a face on a screen. Kept, so finding faces again does not bring it back. */
export async function ignoreFaces(db: Firestore, libraryId: string, uid: string, input: { faceIds: readonly string[]; ignored: boolean }): Promise<EditResult> {
  const edit: FaceEdit = (face) => ({ ...face, ignored: input.ignored, ...(input.ignored ? { personId: null, assignedBy: null, assignedByUid: null, distance: null } : {}) });
  const faces = await editFaces(db, libraryId, new Map(input.faceIds.map((id) => [id, edit])));
  const what = input.ignored ? 'not faces' : 'faces after all';
  return finishEdit(db, libraryId, 'ignoreFaces', uid, `Marked ${faces.length} as ${what}`, faces);
}

export interface PersonChanges {
  name?: unknown;
  aliases?: unknown;
  born?: unknown;
  relationship?: unknown;
  memberUid?: unknown;
  hidden?: unknown;
  coverFaceId?: unknown;
}

/**
 * Changes what is known about a person. Naming a group the clustering found
 * also confirms the faces it is surest of, so they steer the next run.
 */
export async function updatePerson(db: Firestore, libraryId: string, uid: string, personId: string, changes: PersonChanges): Promise<EditResult> {
  const update: Partial<PersonDoc> = {};
  if (changes.name !== undefined) update.name = cleanName(changes.name);
  if (changes.aliases !== undefined) {
    if (!Array.isArray(changes.aliases) || changes.aliases.length > ALIASES_MAX) throw new PeopleEditError('invalid-argument', `Up to ${ALIASES_MAX} other names.`);
    update.aliases = [...new Set(changes.aliases.map(cleanName))];
  }
  if (changes.born !== undefined) {
    const born = changes.born;
    const thisYear = new Date().getUTCFullYear();
    if (born !== null && (typeof born !== 'number' || !Number.isInteger(born) || born < 1850 || born > thisYear)) {
      throw new PeopleEditError('invalid-argument', `A year of birth is a year from 1850 to ${thisYear}.`);
    }
    update.born = born;
  }
  if (changes.relationship !== undefined) {
    if (changes.relationship !== null && (typeof changes.relationship !== 'string' || changes.relationship.length > PERSON_NAME_MAX_LENGTH)) {
      throw new PeopleEditError('invalid-argument', 'That relationship is not valid.');
    }
    update.relationship = typeof changes.relationship === 'string' ? changes.relationship.trim() || null : null;
  }
  if (changes.memberUid !== undefined) {
    if (changes.memberUid !== null && typeof changes.memberUid !== 'string') throw new PeopleEditError('invalid-argument', 'That member is not valid.');
    if (typeof changes.memberUid === 'string' && !(await db.doc(paths.member(libraryId, changes.memberUid)).get()).exists) {
      throw new PeopleEditError('not-found', 'That member is not in this library.');
    }
    update.memberUid = changes.memberUid;
  }
  if (changes.hidden !== undefined) {
    if (typeof changes.hidden !== 'boolean') throw new PeopleEditError('invalid-argument', 'Hidden is true or false.');
    update.hidden = changes.hidden;
  }
  if (changes.coverFaceId !== undefined) {
    if (typeof changes.coverFaceId !== 'string') throw new PeopleEditError('invalid-argument', 'A face is required.');
    const face = (await db.doc(paths.face(libraryId, changes.coverFaceId)).get()).data() as FaceDoc | undefined;
    if (face?.personId !== personId) throw new PeopleEditError('invalid-argument', 'That face is not this person’s.');
    update.coverFaceId = changes.coverFaceId;
  }
  if (Object.keys(update).length === 0) return { editId: null, changed: 0 };

  const before = await db.runTransaction(async (transaction) => {
    const ref = db.doc(paths.person(libraryId, personId));
    const person = (await transaction.get(ref)).data() as PersonDoc | undefined;
    if (!person || person.mergedInto) throw new PeopleEditError('not-found', 'That person is not in this library.');
    if (update.name && update.name.toLowerCase() !== person.name.toLowerCase()) {
      const summary = (await transaction.get(db.doc(paths.peopleSummary(libraryId)))).get('people') as Record<string, PersonSummary> | undefined;
      const clash = Object.entries(summary ?? {}).find(([id, other]) => id !== personId && other.name?.toLowerCase() === update.name!.toLowerCase());
      if (clash) throw new PeopleEditError('failed-precondition', `There is already someone called ${clash[1].name}. Merge the two instead.`);
    }
    transaction.update(ref, { ...update, updatedAt: FieldValue.serverTimestamp() });
    transaction.set(db.doc(paths.peopleSummary(libraryId)), { people: { [personId]: summaryOf({ ...person, ...update }) } }, { merge: true });
    return person;
  });

  let faces: FaceBefore[] = [];
  if (update.name && !before.name) {
    const gate = CLUSTER_TUNING.distance * CLUSTER_TUNING.gateFactor;
    const sure = await db.collection(paths.faces(libraryId)).where('personId', '==', personId).where('assignedBy', '==', 'auto').select('distance').get();
    const edit = byPerson(personId, uid);
    faces = await editFaces(db, libraryId, new Map(sure.docs.filter((doc) => (doc.get('distance') ?? 1) <= gate).map((doc) => [doc.id, edit])));
  }
  const previous = Object.fromEntries(Object.keys(update).map((key) => [key, before[key as keyof PersonDoc] ?? null]));
  const label = update.name ?? before.name ?? 'an unnamed person';
  return finishEdit(db, libraryId, 'updatePerson', uid, `Changed ${label}: ${Object.keys(update).join(', ')}`, faces, { personId, person: previous });
}

/**
 * Makes several people one. Their faces move to the one kept, faces said not
 * to be them are said not to be it, and the others are kept, marked merged,
 * so the merge can be undone.
 */
export async function mergePeople(db: Firestore, libraryId: string, uid: string, input: { from: readonly string[]; into: string }): Promise<EditResult> {
  const from = [...new Set(input.from)].filter((id) => id !== input.into);
  if (from.length === 0) throw new PeopleEditError('invalid-argument', 'Choose people to merge.');
  const into = await requirePerson(db, libraryId, input.into);
  const merged = await Promise.all(from.map(async (id) => ({ id, person: await requirePerson(db, libraryId, id) })));

  const edits = new Map<string, FaceEdit>();
  const faces = db.collection(paths.faces(libraryId));
  for (const id of from) {
    for (const doc of (await faces.where('personId', '==', id).select().get()).docs) {
      edits.set(doc.id, (face) => ({ ...face, personId: input.into, rejected: face.rejected.filter((r) => r !== input.into) }));
    }
    for (const doc of (await faces.where('rejected', 'array-contains', id).select().get()).docs) {
      const prior = edits.get(doc.id);
      edits.set(doc.id, (face) => {
        const next = prior ? prior(face) : face;
        return { ...next, rejected: [...new Set(next.rejected.map((r) => (r === id ? input.into : r)))] };
      });
    }
  }
  const changedFaces = await editFaces(db, libraryId, edits, { giveWay: true });

  const names = merged.map(({ person }) => person.name).filter((name) => name && name.toLowerCase() !== into.name.toLowerCase());
  const keptName = into.name || names.shift() || '';
  const aliases = [...new Set([...into.aliases, ...names, ...merged.flatMap(({ person }) => person.aliases)])].filter((a) => a !== keptName).slice(0, ALIASES_MAX);
  const batch = db.batch();
  const summary: Record<string, unknown> = {};
  for (const { id } of merged) {
    batch.update(db.doc(paths.person(libraryId, id)), { mergedInto: input.into, updatedAt: FieldValue.serverTimestamp() });
    summary[id] = FieldValue.delete();
  }
  const born = into.born ?? merged.find(({ person }) => person.born !== null)?.person.born ?? null;
  const memberUid = into.memberUid ?? merged.find(({ person }) => person.memberUid)?.person.memberUid ?? null;
  batch.update(db.doc(paths.person(libraryId, input.into)), { name: keptName, aliases, born, memberUid, updatedAt: FieldValue.serverTimestamp() });
  summary[input.into] = summaryOf({ ...into, name: keptName, aliases, born });
  batch.set(db.doc(paths.peopleSummary(libraryId)), { people: summary }, { merge: true });
  await batch.commit();

  const label = keptName || 'an unnamed person';
  return finishEdit(db, libraryId, 'mergePeople', uid, `Merged ${merged.length} ${merged.length === 1 ? 'person' : 'people'} into ${label}`, changedFaces, {
    into: input.into,
    intoBefore: { name: into.name, aliases: into.aliases, born: into.born, memberUid: into.memberUid },
    from: from,
  });
}

/** Moves faces to a new person, named or not. */
export async function splitPerson(db: Firestore, libraryId: string, uid: string, input: { faceIds: readonly string[]; name?: string }): Promise<EditResult & { personId: string }> {
  if (input.faceIds.length === 0) throw new PeopleEditError('invalid-argument', 'Choose faces to split off.');
  let personId: string;
  if (input.name !== undefined) personId = (await personNamed(db, libraryId, cleanName(input.name), uid)).personId;
  else {
    personId = generatePersonId();
    const person: PersonDoc<FieldValue> = {
      name: '', aliases: [], born: null, relationship: null, memberUid: null, coverFaceId: input.faceIds[0]!, faceCount: 0, itemCount: 0,
      hidden: false, mergedInto: null, createdBy: uid, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
    };
    const batch = db.batch();
    batch.create(db.doc(paths.person(libraryId, personId)), person);
    batch.set(db.doc(paths.peopleSummary(libraryId)), { people: { [personId]: { ...summaryOf(person), count: 0 } } }, { merge: true });
    await batch.commit();
  }
  const edit = byPerson(personId, uid);
  const faces = await editFaces(db, libraryId, new Map(input.faceIds.map((id) => [id, edit])));
  await setCoverIfNone(db, libraryId, personId, input.faceIds[0]);
  return { ...(await finishEdit(db, libraryId, 'splitPerson', uid, `Split ${faces.length} faces off into ${input.name ?? 'a new person'}`, faces)), personId };
}

/**
 * Undoes an edit to faces or people. Faces changed since by someone else are
 * put back too: the undo is of the whole edit.
 */
export async function undoEdit(db: Firestore, libraryId: string, uid: string, editId: string): Promise<EditResult> {
  const ref = db.doc(paths.edit(libraryId, editId));
  const edit = (await ref.get()).data() as EditDoc | undefined;
  if (!edit) throw new PeopleEditError('not-found', 'That change is not in this library.');
  if (edit.undone) throw new PeopleEditError('failed-precondition', 'That change has already been undone.');
  const undo = (edit.undo ?? {}) as { faces?: FaceBefore[]; personId?: string; person?: Partial<PersonDoc>; into?: string; intoBefore?: Partial<PersonDoc>; from?: string[] };

  if (edit.action === 'mergePeople' && undo.into && undo.from) {
    const batch = db.batch();
    const summary: Record<string, unknown> = {};
    for (const id of undo.from) {
      const person = (await db.doc(paths.person(libraryId, id)).get()).data() as PersonDoc | undefined;
      if (!person) continue;
      batch.update(db.doc(paths.person(libraryId, id)), { mergedInto: null, updatedAt: FieldValue.serverTimestamp() });
      summary[id] = { ...summaryOf(person), count: 0 };
    }
    const into = (await db.doc(paths.person(libraryId, undo.into)).get()).data() as PersonDoc | undefined;
    if (into && undo.intoBefore) {
      batch.update(db.doc(paths.person(libraryId, undo.into)), { ...undo.intoBefore, updatedAt: FieldValue.serverTimestamp() });
      summary[undo.into] = summaryOf({ ...into, ...undo.intoBefore });
    }
    batch.set(db.doc(paths.peopleSummary(libraryId)), { people: summary }, { merge: true });
    await batch.commit();
  }
  if (edit.action === 'updatePerson' && undo.personId && undo.person) {
    const personRef = db.doc(paths.person(libraryId, undo.personId));
    const person = (await personRef.get()).data() as PersonDoc | undefined;
    if (person && !person.mergedInto) {
      await personRef.update({ ...undo.person, updatedAt: FieldValue.serverTimestamp() });
      await db.doc(paths.peopleSummary(libraryId)).set({ people: { [undo.personId]: summaryOf({ ...person, ...undo.person }) } }, { merge: true });
    }
  }
  const items =
    edit.action === 'resolveCleanup' || edit.action === 'acceptDate'
      ? await undoCleanupEdit(db, libraryId, edit)
      : ['tagItems', 'renameTag', 'blockTag', 'editItems', 'editChapters'].includes(edit.action)
        ? await undoItemEdit(db, libraryId, edit)
        : 0;
  const faces = await restoreFaces(db, libraryId, undo.faces ?? []);
  if (edit.action === 'drawFace' && typeof (edit.undo as { drawn?: unknown })?.drawn === 'string') {
    await removeDrawnFace(db, libraryId, (edit.undo as { drawn: string }).drawn);
  }
  await ref.update({ undone: true, undoneBy: uid, undoneAt: FieldValue.serverTimestamp() });
  await markPeopleDirty(db, libraryId);
  return { editId, changed: faces.length + items };
}

/** Takes away a drawn face once undoing has left it with nobody. */
async function removeDrawnFace(db: Firestore, libraryId: string, faceId: string): Promise<void> {
  const ref = db.doc(paths.face(libraryId, faceId));
  await db.runTransaction(async (transaction) => {
    const face = (await transaction.get(ref)).data() as FaceDoc | undefined;
    if (face?.source === 'drawn' && !face.personId) transaction.delete(ref);
  });
}
