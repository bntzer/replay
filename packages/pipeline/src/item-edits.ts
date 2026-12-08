import { FieldValue, type Firestore } from 'firebase-admin/firestore';
import {
  CHAPTERS_MAX,
  TAG_MAX_LENGTH,
  effectiveTags,
  normalizeTag,
  paths,
  type Chapter,
  type EditDoc,
  type ItemDoc,
  type ItemEdit,
  type TagsSummaryDoc,
} from '@replay/shared';
import { Catalog } from './catalog.ts';
import { markCleanupDirty } from './cleanup.ts';
import { TagsDelta } from './ledger.ts';
import { PeopleEditError, writeEdit, type EditResult } from './people-edits.ts';
import { mapConcurrent } from './store.ts';

/** Tags one call may add or take off at once. */
export const MAX_TAG_CHANGES = 10;

interface TagsBefore {
  id: string;
  manualTags: string[];
  removedTags: string[];
}

interface DatesBefore {
  id: string;
  takenAt: string | null;
  datePrecision: ItemDoc['datePrecision'];
  event: string | null;
}

/** A tag as typed, made the way tags are kept. */
export function cleanTag(value: unknown): string {
  if (typeof value !== 'string') throw new PeopleEditError('invalid-argument', 'A tag is required.');
  const tag = normalizeTag(value);
  if (!tag || value.trim().length > TAG_MAX_LENGTH) throw new PeopleEditError('invalid-argument', `A tag is 1 to ${TAG_MAX_LENGTH} characters.`);
  return tag;
}

function cleanTags(values: unknown): string[] {
  if (values === undefined) return [];
  if (!Array.isArray(values) || values.length > MAX_TAG_CHANGES) throw new PeopleEditError('invalid-argument', `Up to ${MAX_TAG_CHANGES} tags at a time.`);
  return [...new Set(values.map(cleanTag))];
}

const blockedTags = async (db: Firestore, libraryId: string) =>
  ((await db.doc(paths.tagsSummary(libraryId)).get()).data() as TagsSummaryDoc | undefined)?.blocked ?? [];

/**
 * Changes one item's own tags, and works out the tags shown from them and the
 * automatic ones. In a transaction, since the analysis may be writing the
 * automatic ones at the same moment. Returns what they were, or null when the
 * item is gone or nothing changed.
 */
async function retag(
  db: Firestore,
  libraryId: string,
  itemId: string,
  blocked: readonly string[],
  change: (item: ItemDoc) => { manualTags: string[]; removedTags: string[] },
): Promise<TagsBefore | null> {
  const ref = db.doc(paths.item(libraryId, itemId));
  const embeddingRef = db.doc(paths.embedding(libraryId, itemId));
  return db.runTransaction(async (transaction) => {
    const [snapshot, embedding] = await transaction.getAll(ref, embeddingRef);
    if (!snapshot?.exists) return null;
    const item = snapshot.data() as ItemDoc;
    const before: TagsBefore = { id: itemId, manualTags: item.manualTags ?? [], removedTags: item.removedTags ?? [] };
    const after = change(item);
    const manualTags = [...new Set(after.manualTags)].sort();
    const removedTags = [...new Set(after.removedTags)].sort();
    const tags = effectiveTags(item.autoTags ?? [], manualTags, removedTags, blocked);
    const shown = item.tags ?? [];
    if (manualTags.join() === before.manualTags.join() && removedTags.join() === before.removedTags.join() && tags.join() === shown.join()) return null;
    transaction.update(ref, { manualTags, removedTags, tags });
    if (tags.join() !== shown.join()) {
      if (embedding?.exists) transaction.update(embeddingRef, { tags });
      new TagsDelta().item(shown, tags).apply(db, libraryId, transaction);
    }
    return before;
  });
}

const without = (list: readonly string[], drop: readonly string[]) => list.filter((tag) => !drop.includes(tag));

/**
 * Adds tags to items and takes tags off them. What a person adds or takes off
 * stays that way: the analysis never puts back a tag taken off or removes one
 * added.
 */
export async function tagItems(
  db: Firestore,
  libraryId: string,
  uid: string,
  input: { itemIds: readonly string[]; add?: unknown; remove?: unknown },
): Promise<EditResult> {
  const add = cleanTags(input.add);
  const remove = cleanTags(input.remove).filter((tag) => !add.includes(tag));
  if (add.length === 0 && remove.length === 0) throw new PeopleEditError('invalid-argument', 'Say which tags to add or take off.');
  const blocked = await blockedTags(db, libraryId);
  const before: TagsBefore[] = [];
  await mapConcurrent(input.itemIds, 8, async (itemId) => {
    const was = await retag(db, libraryId, itemId, blocked, (item) => ({
      manualTags: [...without(item.manualTags ?? [], remove), ...add],
      removedTags: [...without(item.removedTags ?? [], add), ...remove.filter((tag) => (item.autoTags ?? []).includes(tag))],
    }));
    if (was) before.push(was);
  });
  if (before.length === 0) return { editId: null, changed: 0 };
  const words = [add.length > 0 ? `added ${add.join(', ')}` : '', remove.length > 0 ? `took off ${remove.join(', ')}` : ''].filter(Boolean).join(' and ');
  const editId = await writeEdit(db, libraryId, {
    action: 'tagItems',
    by: uid,
    summary: `${words.charAt(0).toUpperCase()}${words.slice(1)} on ${before.length} ${before.length === 1 ? 'item' : 'items'}`,
    undo: { items: before },
  });
  return { editId, changed: before.length };
}

/** Every item showing a tag, or with it among its automatic ones. */
async function itemsWith(db: Firestore, libraryId: string, field: 'tags' | 'autoTags', tag: string): Promise<string[]> {
  const snapshot = await db.collection(paths.items(libraryId)).where(field, 'array-contains', tag).select().get();
  return snapshot.docs.map((doc) => doc.id);
}

/**
 * Renames a tag on every item, or merges it into another tag that already
 * exists. Items that had it automatically keep the new name by hand, so the
 * analysis does not bring the old one back.
 */
export async function renameTag(db: Firestore, libraryId: string, uid: string, input: { tag: unknown; into: unknown }): Promise<EditResult> {
  const tag = cleanTag(input.tag);
  const into = cleanTag(input.into);
  if (tag === into) throw new PeopleEditError('invalid-argument', 'That is the name it has.');
  const blocked = await blockedTags(db, libraryId);
  const before: TagsBefore[] = [];
  await mapConcurrent(await itemsWith(db, libraryId, 'tags', tag), 8, async (itemId) => {
    const was = await retag(db, libraryId, itemId, blocked, (item) => ({
      manualTags: [...without(item.manualTags ?? [], [tag]), into],
      removedTags: [...without(item.removedTags ?? [], [into]), ...((item.autoTags ?? []).includes(tag) ? [tag] : [])],
    }));
    if (was) before.push(was);
  });
  if (before.length === 0) throw new PeopleEditError('not-found', 'No items have that tag.');
  const editId = await writeEdit(db, libraryId, {
    action: 'renameTag',
    by: uid,
    summary: `Renamed “${tag}” to “${into}” on ${before.length} ${before.length === 1 ? 'item' : 'items'}`,
    undo: { items: before },
  });
  return { editId, changed: before.length };
}

/** Never suggests a tag again, and takes it off every item that had it automatically; or lets it be suggested again. */
export async function blockTag(db: Firestore, libraryId: string, uid: string, input: { tag: unknown; blocked: unknown }): Promise<EditResult> {
  const tag = cleanTag(input.tag);
  if (typeof input.blocked !== 'boolean') throw new PeopleEditError('invalid-argument', 'Say whether to block the tag.');
  const changed = await setBlocked(db, libraryId, tag, input.blocked);
  const editId = await writeEdit(db, libraryId, {
    action: 'blockTag',
    by: uid,
    summary: input.blocked ? `Stopped suggesting “${tag}”` : `Let “${tag}” be suggested again`,
    undo: { tag, blocked: !input.blocked },
  });
  return { editId, changed };
}

async function setBlocked(db: Firestore, libraryId: string, tag: string, blocked: boolean): Promise<number> {
  await db.doc(paths.tagsSummary(libraryId)).set({ blocked: blocked ? FieldValue.arrayUnion(tag) : FieldValue.arrayRemove(tag) }, { merge: true });
  const list = await blockedTags(db, libraryId);
  let changed = 0;
  await mapConcurrent(await itemsWith(db, libraryId, 'autoTags', tag), 8, async (itemId) => {
    // Nothing of the item's own changes: the tags shown are worked out again with the new list.
    if (await retag(db, libraryId, itemId, list, (item) => ({ manualTags: item.manualTags ?? [], removedTags: item.removedTags ?? [] }))) changed++;
  });
  return changed;
}

/**
 * Gives many items one date or one event, or both. Like a caption or a date
 * on one item, only an admin may.
 */
export async function editItems(
  db: Firestore,
  libraryId: string,
  uid: string,
  input: { itemIds: readonly string[]; date?: Pick<ItemEdit, 'takenAt' | 'datePrecision'>; event?: string | null },
): Promise<EditResult> {
  if (!input.date && input.event === undefined) throw new PeopleEditError('invalid-argument', 'Say what to change: a date, an event, or both.');
  const catalog = new Catalog(db);
  const before: DatesBefore[] = [];
  await mapConcurrent(input.itemIds, 8, async (itemId) => {
    const item = await catalog.getItem(libraryId, itemId);
    if (!item) return;
    const takenAt = input.date ? input.date.takenAt : item.takenAt;
    const datePrecision = input.date ? input.date.datePrecision : item.datePrecision;
    const event = input.event === undefined ? item.event : input.event;
    if (takenAt === item.takenAt && datePrecision === item.datePrecision && event === item.event) return;
    if (await catalog.editItem(libraryId, itemId, { caption: item.caption, event, takenAt, datePrecision })) {
      before.push({ id: itemId, takenAt: item.takenAt, datePrecision: item.datePrecision, event: item.event });
    }
  });
  if (before.length === 0) return { editId: null, changed: 0 };
  const what = [input.date ? 'the date' : '', input.event !== undefined ? 'the event' : ''].filter(Boolean).join(' and ');
  const editId = await writeEdit(db, libraryId, {
    action: 'editItems',
    by: uid,
    summary: `Changed ${what} of ${before.length} ${before.length === 1 ? 'item' : 'items'}`,
    undo: { dates: before },
  });
  return { editId, changed: before.length };
}

export type ChapterInput = Omit<Chapter, 'dateSource'>;

/**
 * Replaces a video's chapters with a person's: renamed, dated, added or taken
 * away. From then on the analysis leaves them be.
 */
export async function editChapters(
  db: Firestore,
  libraryId: string,
  uid: string,
  input: { itemId: string; chapters: readonly ChapterInput[] },
): Promise<EditResult> {
  if (input.chapters.length > CHAPTERS_MAX) throw new PeopleEditError('invalid-argument', `A video has at most ${CHAPTERS_MAX} chapters.`);
  const ref = db.doc(paths.item(libraryId, input.itemId));
  const before = await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref);
    const item = snapshot.data() as ItemDoc | undefined;
    if (!item) throw new PeopleEditError('not-found', 'That video is no longer in the library.');
    if (item.kind !== 'video') throw new PeopleEditError('failed-precondition', 'Only videos have chapters.');
    const duration = item.durationSec ?? 0;
    const sorted = [...input.chapters].sort((a, b) => a.startSec - b.startSec);
    sorted.forEach((chapter, i) => {
      if (chapter.startSec < 0 || chapter.startSec >= Math.max(duration, 1) || (i > 0 && chapter.startSec === sorted[i - 1]!.startSec)) {
        throw new PeopleEditError('invalid-argument', 'Each chapter starts at a different time within the video.');
      }
    });
    const old = item.chapters ?? [];
    const chapters: Chapter[] = sorted.map((chapter) => {
      const was = old.find((o) => o.startSec === chapter.startSec);
      const sameDate = was && was.takenAt === chapter.takenAt && was.datePrecision === chapter.datePrecision;
      return { ...chapter, dateSource: sameDate ? was.dateSource : chapter.takenAt ? 'person' : null };
    });
    if (JSON.stringify(chapters) === JSON.stringify(old) && item.chaptersEdited) return null;
    transaction.update(ref, { chapters, chaptersEdited: true });
    return { chapters: old, chaptersEdited: item.chaptersEdited ?? false };
  });
  if (!before) return { editId: null, changed: 0 };
  await markCleanupDirty(db, libraryId);
  const editId = await writeEdit(db, libraryId, {
    action: 'editChapters',
    by: uid,
    summary: 'Changed the chapters of a video',
    undo: { itemId: input.itemId, ...before },
  });
  return { editId, changed: 1 };
}

/** Puts back what `tagItems`, `renameTag`, `blockTag`, `editItems` and `editChapters` changed. */
export async function undoItemEdit(db: Firestore, libraryId: string, edit: EditDoc): Promise<number> {
  const undo = (edit.undo ?? {}) as {
    items?: TagsBefore[];
    tag?: string;
    blocked?: boolean;
    dates?: DatesBefore[];
    itemId?: string;
    chapters?: Chapter[];
    chaptersEdited?: boolean;
  };
  if (edit.action === 'blockTag' && undo.tag !== undefined && undo.blocked !== undefined) return setBlocked(db, libraryId, undo.tag, undo.blocked);
  if (edit.action === 'editChapters' && undo.itemId && undo.chapters) {
    const ref = db.doc(paths.item(libraryId, undo.itemId));
    const restored = await db.runTransaction(async (transaction) => {
      if (!(await transaction.get(ref)).exists) return 0;
      transaction.update(ref, { chapters: undo.chapters, chaptersEdited: undo.chaptersEdited ?? false });
      return 1;
    });
    await markCleanupDirty(db, libraryId);
    return restored;
  }
  let restored = 0;
  if (undo.items) {
    const blocked = await blockedTags(db, libraryId);
    await mapConcurrent(undo.items, 8, async (was) => {
      if (await retag(db, libraryId, was.id, blocked, () => ({ manualTags: was.manualTags, removedTags: was.removedTags }))) restored++;
    });
  }
  if (undo.dates) {
    const catalog = new Catalog(db);
    await mapConcurrent(undo.dates, 8, async (was) => {
      const item = await catalog.getItem(libraryId, was.id);
      if (item && (await catalog.editItem(libraryId, was.id, { caption: item.caption, event: was.event, takenAt: was.takenAt, datePrecision: was.datePrecision }))) restored++;
    });
  }
  return restored;
}
