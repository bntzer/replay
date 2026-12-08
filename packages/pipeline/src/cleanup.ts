import { createHash } from 'node:crypto';
import { FieldValue, type Firestore, type QueryDocumentSnapshot, type Timestamp } from 'firebase-admin/firestore';
import {
  FLAG_LABELS,
  ITEM_FLAGS,
  mergeKey,
  paths,
  type CleanupSummaryDoc,
  type DateSuggestion,
  type DupeGroupDoc,
  type EditDoc,
  type ItemDoc,
  type ItemFlag,
  type PeopleReviewDoc,
  type PersonDoc,
} from '@replay/shared';
import { burstCandidates, estimateYears, findDuplicates, suggestDate, suggestFromChapters, suggestFromLook, type DatedFace, type DupeCandidate } from '@replay/vision';
import { Writes } from './bulk.ts';
import { Catalog } from './catalog.ts';
import { vectorOf } from './faces.ts';
import { PeopleEditError, writeEdit, type EditResult } from './people-edits.ts';
import { mapConcurrent, removeItemObjects, type MediaStore } from './store.ts';

const PAGE = 5000;
const EMBEDDINGS_PER_READ = 300;
/** Flags this review decides. The rest come from each item's own analysis. */
const REVIEW_FLAGS: readonly ItemFlag[] = ['duplicate', 'dateSuspect'];

export interface ReviewResult {
  items: number;
  duplicates: number;
  dates: number;
  changed: number;
  seconds: number;
}

/** A group is named after its first item, so the same group keeps its ID from one review to the next. */
export const dupeGroupId = (itemIds: readonly string[]) =>
  createHash('sha1')
    .update([...itemIds].sort()[0]!)
    .digest('hex')
    .slice(0, 16);

type ReviewedItem = Pick<
  ItemDoc,
  'kind' | 'takenAt' | 'datePrecision' | 'bucket' | 'width' | 'height' | 'durationSec' | 'quality' | 'people' | 'flags' | 'dismissedFlags' | 'dupeGroup' | 'dateSuggestion' | 'original' | 'aiDecade' | 'chapters'
>;

async function readAll<T>(query: FirebaseFirestore.Query, fields: string[]): Promise<Array<QueryDocumentSnapshot<T>>> {
  const docs: Array<QueryDocumentSnapshot<T>> = [];
  let last: QueryDocumentSnapshot | undefined;
  for (;;) {
    let page = query.select(...fields).orderBy('__name__').limit(PAGE);
    if (last) page = page.startAfter(last);
    const snapshot = await page.get();
    docs.push(...(snapshot.docs as Array<QueryDocumentSnapshot<T>>));
    if (snapshot.size < PAGE) return docs;
    last = snapshot.docs.at(-1);
  }
}

const sameSuggestion = (a: DateSuggestion | null | undefined, b: DateSuggestion | null) =>
  (a ?? null) === b || (a != null && b !== null && a.takenAt === b.takenAt && a.datePrecision === b.datePrecision && a.reason === b.reason);

/**
 * Works out the library-wide review queues from what the analysis stored:
 * copies and bursts, and dates the faces disagree with. Reads no media.
 * Whatever a person has kept or dismissed stays that way.
 */
export async function reviewLibrary(db: Firestore, libraryId: string, options: { log?: (line: string) => void } = {}): Promise<ReviewResult> {
  const started = Date.now();
  const log = options.log ?? (() => {});
  await db.doc(paths.cleanupSummary(libraryId)).set({ dirty: false }, { merge: true });

  const [itemDocs, faceDocs, personDocs, openGroups] = await Promise.all([
    readAll<ReviewedItem>(db.collection(paths.items(libraryId)), [
      'kind', 'takenAt', 'datePrecision', 'bucket', 'width', 'height', 'durationSec', 'quality', 'people', 'flags', 'dismissedFlags', 'dupeGroup', 'dateSuggestion', 'original.bytes', 'aiDecade', 'chapters',
    ]),
    readAll<{ personId: string; itemId: string; year: number | null; embedding: unknown }>(db.collection(paths.faces(libraryId)).where('assigned', '==', true), [
      'personId', 'itemId', 'year', 'embedding',
    ]),
    db.collection(paths.people(libraryId)).select('name', 'born', 'mergedInto').get(),
    db.collection(paths.dupes(libraryId)).where('resolved', '==', false).get(),
  ]);
  log(`review: ${itemDocs.length} items, ${faceDocs.length} faces`);

  // Copies and bursts.
  const candidates: DupeCandidate[] = itemDocs.map((doc) => {
    const item = doc.data();
    const flags = item.flags ?? [];
    return {
      id: doc.id,
      kind: item.kind,
      takenAt: item.takenAt,
      datePrecision: item.datePrecision,
      width: item.width,
      height: item.height,
      durationSec: item.durationSec,
      dhash: item.quality?.dhash ?? null,
      sharpness: item.quality?.sharpness ?? null,
      faces: item.people?.length ?? 0,
      bytes: item.original?.bytes ?? 0,
      settled: (item.dismissedFlags ?? []).includes('duplicate'),
      featureless: flags.includes('blank') || flags.includes('dark'),
    };
  });
  const wanted = burstCandidates(candidates);
  const embeddings = new Map<string, number[]>();
  for (let i = 0; i < wanted.length; i += EMBEDDINGS_PER_READ) {
    const refs = wanted.slice(i, i + EMBEDDINGS_PER_READ).map((id) => db.doc(paths.embedding(libraryId, id)));
    for (const doc of await db.getAll(...refs, { fieldMask: ['embedding'] })) {
      const vector = vectorOf(doc.get('embedding'));
      if (vector) embeddings.set(doc.id, vector);
    }
  }
  const groups = findDuplicates(candidates, (id) => embeddings.get(id));
  const groupOf = new Map<string, string>();
  const groupDocs = new Map<string, Omit<DupeGroupDoc, 'updatedAt'>>();
  const byId = new Map(itemDocs.map((doc) => [doc.id, doc.data()]));
  for (const group of groups) {
    const id = dupeGroupId(group.itemIds);
    for (const itemId of group.itemIds) groupOf.set(itemId, id);
    const first = byId.get(group.keeper);
    groupDocs.set(id, { itemIds: group.itemIds, keeper: group.keeper, reason: group.reason, resolved: false, bucket: first?.bucket ?? 'undated' });
  }
  log(`review: ${groups.length} groups of duplicates`);

  // Dates the faces disagree with.
  const people = new Map<string, { name: string; born: number | null }>();
  for (const doc of personDocs.docs) {
    const person = doc.data() as Pick<PersonDoc, 'name' | 'born' | 'mergedInto'>;
    if (!person.mergedInto) people.set(doc.id, { name: person.name ?? '', born: person.born ?? null });
  }
  const dated = new Map<string, DatedFace[]>();
  const facesOf = new Map<string, Array<{ personId: string; embedding: number[] }>>();
  for (const doc of faceDocs) {
    const face = doc.data();
    const embedding = vectorOf(face.embedding);
    if (!embedding || !people.has(face.personId)) continue;
    const ofItem = facesOf.get(face.itemId) ?? [];
    ofItem.push({ personId: face.personId, embedding });
    facesOf.set(face.itemId, ofItem);
    if (face.year !== null) {
      const list = dated.get(face.personId) ?? [];
      list.push({ personId: face.personId, itemId: face.itemId, year: face.year, embedding });
      dated.set(face.personId, list);
    }
  }

  const writes = new Writes(db);
  const { writer } = writes;
  let changed = 0;
  let dates = 0;
  const flagCounts: Partial<Record<ItemFlag, number>> = {};
  for (const doc of itemDocs) {
    const item = doc.data();
    const dismissed = item.dismissedFlags ?? [];
    let suggestion: DateSuggestion | null = null;
    let suspect = false;
    const faces = facesOf.get(doc.id);
    // A date stamped on the tape says more than any face.
    const stamped = dismissed.includes('dateSuspect') ? null : suggestFromChapters(item, item.chapters);
    if (stamped) suggestion = stamped;
    else if (faces && !dismissed.includes('dateSuspect')) {
      const inIt = [...new Set(faces.map((face) => face.personId))].map((id) => people.get(id)!);
      ({ suggestion, suspect } = suggestDate(item, estimateYears(doc.id, faces, dated), inIt));
    }
    if (!suggestion && !dismissed.includes('dateSuspect')) suggestion = suggestFromLook(item, item.aiDecade);
    const dupeGroup = groupOf.get(doc.id) ?? null;
    const own = (item.flags ?? []).filter((flag) => !REVIEW_FLAGS.includes(flag));
    if (dupeGroup && !dismissed.includes('duplicate')) own.push('duplicate');
    if (suspect || suggestion) own.push('dateSuspect');
    const flags = [...new Set(own)].sort();
    for (const flag of flags) flagCounts[flag] = (flagCounts[flag] ?? 0) + 1;
    if (flags.includes('dateSuspect')) dates++;

    const update: Record<string, unknown> = {};
    if ((item.flags ?? []).join() !== flags.join()) update.flags = flags;
    if ((item.dupeGroup ?? null) !== dupeGroup) update.dupeGroup = dupeGroup;
    if (!sameSuggestion(item.dateSuggestion, suggestion)) update.dateSuggestion = suggestion;
    if (Object.keys(update).length === 0) continue;
    changed++;
    // Someone may have kept or deleted it meanwhile. Their word stands, and the next review catches up.
    writer.update(doc.ref, update, { lastUpdateTime: doc.updateTime }).catch(() => {});
  }

  const now = FieldValue.serverTimestamp();
  const open = new Set(openGroups.docs.map((doc) => doc.id));
  for (const [id, group] of groupDocs) {
    const before = openGroups.docs.find((doc) => doc.id === id)?.data() as DupeGroupDoc<Timestamp> | undefined;
    if (before && before.keeper === group.keeper && before.reason === group.reason && before.itemIds.join() === group.itemIds.join()) continue;
    writes.set(db.doc(paths.dupe(libraryId, id)), { ...group, updatedAt: now });
  }
  for (const id of open) if (!groupDocs.has(id)) writes.delete(db.doc(paths.dupe(libraryId, id)));
  await writes.close();

  const summary: CleanupSummaryDoc = {
    duplicates: groupDocs.size,
    dates,
    flags: Object.fromEntries(ITEM_FLAGS.map((flag) => [flag, flagCounts[flag] ?? 0])),
    updatedAt: now,
  };
  await db.doc(paths.cleanupSummary(libraryId)).set(summary, { merge: true });
  return { items: itemDocs.length, duplicates: groupDocs.size, dates, changed, seconds: Math.round((Date.now() - started) / 100) / 10 };
}

/** New items were analysed: the next nightly review should look at the library. */
export const markCleanupDirty = (db: Firestore, libraryId: string) => db.doc(paths.cleanupSummary(libraryId)).set({ dirty: true }, { merge: true });

/** Libraries whose review queues are out of date. */
export async function cleanupDirtyLibraries(db: Firestore): Promise<string[]> {
  const libraries = await db.collection(paths.libraries).select().get();
  const summaries = libraries.empty ? [] : await db.getAll(...libraries.docs.map((doc) => db.doc(paths.cleanupSummary(doc.id))));
  return summaries.filter((summary) => summary.get('dirty') === true).map((summary) => summary.ref.parent.parent!.id);
}

/**
 * Counts what the queues hold now, after someone has worked through some of
 * them, so the counts do not wait for the nightly review.
 */
export async function recountCleanup(db: Firestore, libraryId: string): Promise<void> {
  const items = db.collection(paths.items(libraryId));
  const [groups, ...counts] = await Promise.all([
    db.collection(paths.dupes(libraryId)).where('resolved', '==', false).count().get(),
    ...ITEM_FLAGS.map((flag) => items.where('flags', 'array-contains', flag).count().get()),
  ]);
  const flags = Object.fromEntries(ITEM_FLAGS.map((flag, i) => [flag, counts[i]!.data().count])) as Record<ItemFlag, number>;
  const summary: Omit<CleanupSummaryDoc, 'dirty' | 'updatedAt'> = { duplicates: groups.data().count, dates: flags.dateSuspect, flags };
  await db.doc(paths.cleanupSummary(libraryId)).set(summary, { merge: true });
}

/** Items one call may settle: a screen of a queue. */
export const MAX_CLEANUP_ITEMS = 500;

interface Before {
  id: string;
  dupeGroup?: string | null;
  dateSuggestion?: DateSuggestion | null;
}

/**
 * Keeps items a queue put up: says they are not junk of that kind, not
 * duplicates, or dated right. They are not put up for it again.
 */
export async function dismissFlag(db: Firestore, libraryId: string, uid: string, itemIds: readonly string[], flag: ItemFlag): Promise<EditResult> {
  if (!ITEM_FLAGS.includes(flag)) throw new PeopleEditError('invalid-argument', 'That is not something items are flagged for.');
  const snapshots = await db.getAll(...itemIds.map((id) => db.doc(paths.item(libraryId, id))));
  const batch = db.batch();
  const before: Before[] = [];
  for (const snapshot of snapshots) {
    const item = snapshot.data() as ItemDoc | undefined;
    if (!item || !(item.flags ?? []).includes(flag)) continue;
    const update: Record<string, unknown> = { flags: FieldValue.arrayRemove(flag), dismissedFlags: FieldValue.arrayUnion(flag) };
    const was: Before = { id: snapshot.id };
    if (flag === 'duplicate') {
      update.dupeGroup = null;
      was.dupeGroup = item.dupeGroup ?? null;
    }
    if (flag === 'dateSuspect') {
      update.dateSuggestion = null;
      was.dateSuggestion = item.dateSuggestion ?? null;
    }
    batch.update(snapshot.ref, update);
    before.push(was);
  }
  if (before.length === 0) return { editId: null, changed: 0 };
  await batch.commit();
  const editId = await writeEdit(db, libraryId, {
    action: 'resolveCleanup',
    by: uid,
    summary: `Kept ${before.length} put up as ${FLAG_LABELS[flag].toLowerCase()}`,
    undo: { flag, items: before },
  });
  if (flag !== 'duplicate') await recountCleanup(db, libraryId);
  return { editId, changed: before.length };
}

/**
 * Settles a group of duplicates: the items in `keep` stay, and the rest are
 * deleted along with their files. Deleting cannot be undone.
 */
export async function settleDupes(db: Firestore, store: MediaStore, libraryId: string, uid: string, groupId: string, keep: readonly string[]): Promise<EditResult & { deleted: number }> {
  const ref = db.doc(paths.dupe(libraryId, groupId));
  const group = (await ref.get()).data() as DupeGroupDoc | undefined;
  if (!group) throw new PeopleEditError('not-found', 'Those duplicates are no longer in the library.');
  if (group.resolved) throw new PeopleEditError('failed-precondition', 'Those duplicates have already been settled.');
  if (keep.length === 0 || !keep.every((id) => group.itemIds.includes(id))) {
    throw new PeopleEditError('invalid-argument', 'Keep at least one, and only ones in the group.');
  }
  const remove = group.itemIds.filter((id) => !keep.includes(id));
  const catalog = new Catalog(db);
  await mapConcurrent(remove, 4, async (itemId) => {
    // The record goes first, so nobody is offered an item whose files are going away.
    if (await catalog.removeItem(libraryId, itemId)) await removeItemObjects(store, libraryId, itemId);
  });
  const kept = await dismissFlag(db, libraryId, uid, keep, 'duplicate');
  await ref.update({ resolved: true, keeper: keep[0], updatedAt: FieldValue.serverTimestamp() });
  await recountCleanup(db, libraryId);
  const editId = remove.length === 0
    ? kept.editId
    : await writeEdit(db, libraryId, { action: 'resolveCleanup', by: uid, summary: `Deleted ${remove.length} duplicates, kept ${keep.length}`, undo: null });
  return { editId, changed: group.itemIds.length, deleted: remove.length };
}

/** Takes the date the faces suggest for an item. */
export async function acceptDate(db: Firestore, libraryId: string, uid: string, itemId: string): Promise<EditResult> {
  const ref = db.doc(paths.item(libraryId, itemId));
  const item = (await ref.get()).data() as ItemDoc | undefined;
  if (!item) throw new PeopleEditError('not-found', 'That item is no longer in the library.');
  const suggestion = item.dateSuggestion;
  if (!suggestion) throw new PeopleEditError('failed-precondition', 'There is no date to take for that item any more.');
  await new Catalog(db).editItem(libraryId, itemId, { caption: item.caption, event: item.event, takenAt: suggestion.takenAt, datePrecision: suggestion.datePrecision });
  await ref.update({ dateSuggestion: null, flags: FieldValue.arrayRemove('dateSuspect'), dismissedFlags: FieldValue.arrayUnion('dateSuspect') });
  const editId = await writeEdit(db, libraryId, {
    action: 'acceptDate',
    by: uid,
    summary: `Dated ${suggestion.datePrecision === 'decade' ? `the ${suggestion.takenAt.slice(0, 4)}s` : suggestion.takenAt.slice(0, 4)} from the faces`,
    undo: { itemId, takenAt: item.takenAt, datePrecision: item.datePrecision, dateSuggestion: suggestion },
  });
  await recountCleanup(db, libraryId);
  return { editId, changed: 1 };
}

/** Puts back what `dismissFlag` and `acceptDate` changed. */
export async function undoCleanupEdit(db: Firestore, libraryId: string, edit: EditDoc): Promise<number> {
  const undo = (edit.undo ?? {}) as { flag?: ItemFlag; items?: Before[]; itemId?: string; takenAt?: string | null; datePrecision?: ItemDoc['datePrecision']; dateSuggestion?: DateSuggestion };
  if (edit.action === 'acceptDate' && undo.itemId && undo.datePrecision) {
    const ref = db.doc(paths.item(libraryId, undo.itemId));
    const item = (await ref.get()).data() as ItemDoc | undefined;
    if (!item) return 0;
    await new Catalog(db).editItem(libraryId, undo.itemId, { caption: item.caption, event: item.event, takenAt: undo.takenAt ?? null, datePrecision: undo.datePrecision });
    await ref.update({ dateSuggestion: undo.dateSuggestion ?? null, flags: FieldValue.arrayUnion('dateSuspect'), dismissedFlags: FieldValue.arrayRemove('dateSuspect') });
    await recountCleanup(db, libraryId);
    return 1;
  }
  if (edit.action !== 'resolveCleanup' || !undo.flag || !undo.items) return 0;
  const snapshots = undo.items.length === 0 ? [] : await db.getAll(...undo.items.map((was) => db.doc(paths.item(libraryId, was.id))));
  const batch = db.batch();
  const groups = new Set<string>();
  let restored = 0;
  for (const [i, snapshot] of snapshots.entries()) {
    if (!snapshot.exists) continue;
    const was = undo.items[i]!;
    const update: Record<string, unknown> = { flags: FieldValue.arrayUnion(undo.flag), dismissedFlags: FieldValue.arrayRemove(undo.flag) };
    if ('dupeGroup' in was) {
      update.dupeGroup = was.dupeGroup ?? null;
      if (was.dupeGroup) groups.add(was.dupeGroup);
    }
    if ('dateSuggestion' in was) update.dateSuggestion = was.dateSuggestion ?? null;
    batch.update(snapshot.ref, update);
    restored++;
  }
  const open = groups.size === 0 ? [] : await db.getAll(...[...groups].map((id) => db.doc(paths.dupe(libraryId, id))));
  for (const group of open) if (group.exists) batch.update(group.ref, { resolved: false, updatedAt: FieldValue.serverTimestamp() });
  await batch.commit();
  await recountCleanup(db, libraryId);
  return restored;
}

/** Says two people the clustering thinks may be one are not. */
export async function dismissMerge(db: Firestore, libraryId: string, a: string, b: string): Promise<void> {
  const ref = db.doc(paths.peopleReview(libraryId));
  await db.runTransaction(async (transaction) => {
    const review = ((await transaction.get(ref)).data() ?? { merges: [], outliers: [] }) as PeopleReviewDoc;
    const key = mergeKey(a, b);
    transaction.set(
      ref,
      { merges: (review.merges ?? []).filter((m) => mergeKey(m.a, m.b) !== key), notSame: FieldValue.arrayUnion(key) },
      { merge: true },
    );
  });
}
