import { FieldValue, type DocumentData, type DocumentReference, type Firestore } from 'firebase-admin/firestore';
import {
  CAPTION_MAX_LENGTH,
  EVENT_MAX_LENGTH,
  LIBRARY_NAME_MAX_LENGTH,
  bucketOf,
  eventKey,
  generateLibraryId,
  isValidTakenDate,
  paths,
  yearOfDate,
  type AnalysisStep,
  type EventsSummaryDoc,
  type FaceDoc,
  type ItemDoc,
  type ItemEdit,
  type LibraryDoc,
  type MonthsSummaryDoc,
} from '@replay/shared';
import { Writes } from './bulk.ts';
import { AnalysisDelta, PeopleDelta, TagsDelta } from './ledger.ts';
import type { NewItem } from './process.ts';

type Counted = Pick<ItemDoc, 'bucket' | 'event' | 'kind' | 'original' | 'live'>;

/** Anything that can take a merge-write: a transaction, a batch, or a bulk writer. */
interface MergeWriter {
  set(ref: DocumentReference, data: DocumentData, options: { merge: true }): unknown;
}

export const originalBytesOf = (item: Pick<ItemDoc, 'original' | 'live'>) =>
  item.original.bytes + (item.live?.original.bytes ?? 0);

/**
 * Changes to a library's counts that have not been written yet: how many
 * items each page of the stream and each event holds, and the usage totals.
 */
export class SummaryDelta {
  private readonly buckets = new Map<string, number>();
  private readonly photoBuckets = new Map<string, number>();
  private readonly videoBuckets = new Map<string, number>();
  private readonly events = new Map<string, { name: string; buckets: Map<string, number> }>();
  private items = 0;
  private photos = 0;
  private videos = 0;
  private bytes = 0;

  add(item: Counted, sign: 1 | -1 = 1): this {
    this.buckets.set(item.bucket, (this.buckets.get(item.bucket) ?? 0) + sign);
    const byKind = item.kind === 'photo' ? this.photoBuckets : this.videoBuckets;
    byKind.set(item.bucket, (byKind.get(item.bucket) ?? 0) + sign);
    if (item.event) {
      const key = eventKey(item.event);
      let event = this.events.get(key);
      if (!event) {
        event = { name: item.event, buckets: new Map() };
        this.events.set(key, event);
      }
      // The name as most recently added wins, so fixing its capitalisation takes hold.
      if (sign === 1) event.name = item.event;
      event.buckets.set(item.bucket, (event.buckets.get(item.bucket) ?? 0) + sign);
    }
    this.items += sign;
    if (item.kind === 'photo') this.photos += sign;
    else this.videos += sign;
    this.bytes += sign * originalBytesOf(item);
    return this;
  }

  /** Adds another set of changes to this one. */
  absorb(other: SummaryDelta): this {
    for (const [bucket, n] of other.buckets) this.buckets.set(bucket, (this.buckets.get(bucket) ?? 0) + n);
    for (const [bucket, n] of other.photoBuckets) this.photoBuckets.set(bucket, (this.photoBuckets.get(bucket) ?? 0) + n);
    for (const [bucket, n] of other.videoBuckets) this.videoBuckets.set(bucket, (this.videoBuckets.get(bucket) ?? 0) + n);
    for (const [key, event] of other.events) {
      const mine = this.events.get(key) ?? { name: event.name, buckets: new Map<string, number>() };
      mine.name = event.name;
      for (const [bucket, n] of event.buckets) mine.buckets.set(bucket, (mine.buckets.get(bucket) ?? 0) + n);
      this.events.set(key, mine);
    }
    this.items += other.items;
    this.photos += other.photos;
    this.videos += other.videos;
    this.bytes += other.bytes;
    return this;
  }

  get isEmpty(): boolean {
    return this.buckets.size === 0;
  }

  clear(): void {
    this.buckets.clear();
    this.photoBuckets.clear();
    this.videoBuckets.clear();
    this.events.clear();
    this.items = this.photos = this.videos = this.bytes = 0;
  }

  /** Writes the changes as increments, so writers working at the same time cannot undo each other. */
  apply(db: Firestore, libraryId: string, writer: MergeWriter): void {
    if (this.isEmpty) return;
    // An empty map is left out altogether: merged in, it would replace the counts already stored with nothing.
    const increments = (counts: Map<string, number>) => {
      const changed = [...counts].filter(([, n]) => n !== 0).map(([key, n]) => [key, FieldValue.increment(n)] as const);
      return changed.length > 0 ? Object.fromEntries(changed) : undefined;
    };

    const months = Object.fromEntries(
      Object.entries({
        buckets: increments(this.buckets),
        photos: increments(this.photoBuckets),
        videos: increments(this.videoBuckets),
      }).filter(([, counts]) => counts !== undefined),
    );
    if (Object.keys(months).length > 0) writer.set(db.doc(paths.monthsSummary(libraryId)), months, { merge: true });
    if (this.events.size > 0) {
      const events = Object.fromEntries(
        [...this.events].map(([key, event]) => {
          const counts = increments(event.buckets);
          return [key, counts ? { name: event.name, buckets: counts } : { name: event.name }];
        }),
      );
      writer.set(db.doc(paths.eventsSummary(libraryId)), { events }, { merge: true });
    }
    writer.set(
      db.doc(paths.library(libraryId)),
      {
        itemCount: FieldValue.increment(this.items),
        photoCount: FieldValue.increment(this.photos),
        videoCount: FieldValue.increment(this.videos),
        originalBytes: FieldValue.increment(this.bytes),
      },
      { merge: true },
    );
  }
}

/** What the analysis and people's corrections to it added to an item. Processing the same file again keeps them. */
const ANALYSIS_FIELDS = [
  'people',
  'tags',
  'autoTags',
  'manualTags',
  'removedTags',
  'aiCaption',
  'aiTags',
  'aiDecade',
  'analysis',
  'quality',
  'flags',
  'dismissedFlags',
  'dupeGroup',
  'dateSuggestion',
  'chapters',
  'chaptersEdited',
] as const satisfies ReadonlyArray<keyof ItemDoc>;

/**
 * The analysis an item keeps when its file is processed again. The pixels are
 * the same (the item's ID is the file's hash), so all of it still holds, except
 * a video's chosen poster: processing writes the default one back, so the
 * poster step is forgotten and runs again.
 */
export function keptAnalysis(old: ItemDoc): Partial<ItemDoc> {
  const kept: Partial<Record<(typeof ANALYSIS_FIELDS)[number], unknown>> = {};
  for (const field of ANALYSIS_FIELDS) if (old[field] !== undefined) kept[field] = old[field];
  if (old.analysis?.poster) {
    const { poster: _, ...rest } = old.analysis;
    kept.analysis = rest;
  }
  return kept as Partial<ItemDoc>;
}

/** Trims an edit into the form that is stored. Throws with a message for the person editing. */
export function normalizeEdit(edit: ItemEdit): ItemEdit {
  const caption = typeof edit.caption === 'string' ? edit.caption.trim() : '';
  if (caption.length > CAPTION_MAX_LENGTH) throw new Error('That caption is too long.');
  const event = typeof edit.event === 'string' ? edit.event.replace(/\s+/g, ' ').trim() : '';
  if (event.length > EVENT_MAX_LENGTH) throw new Error('That event name is too long.');
  const date = { takenAt: edit.takenAt ?? null, datePrecision: edit.datePrecision };
  if (!isValidTakenDate(date)) throw new Error('That date is not valid.');
  return { caption, event: event === '' ? null : event, ...date };
}

/** The record side of a library: Firestore documents and the counts kept beside them. */
export class Catalog {
  constructor(readonly db: Firestore) {}

  async createLibrary(name: string, ownerUid: string | null = null, libraryId = generateLibraryId()): Promise<string> {
    const trimmed = name.trim();
    if (trimmed === '' || trimmed.length > LIBRARY_NAME_MAX_LENGTH) throw new Error('A library needs a name.');
    const library: LibraryDoc<FieldValue> = {
      name: trimmed,
      ownerUid,
      createdAt: FieldValue.serverTimestamp(),
      itemCount: 0,
      photoCount: 0,
      videoCount: 0,
      originalBytes: 0,
    };
    await this.db.doc(paths.library(libraryId)).create(library);
    return libraryId;
  }

  async getLibrary(libraryId: string): Promise<LibraryDoc | null> {
    const snapshot = await this.db.doc(paths.library(libraryId)).get();
    return snapshot.exists ? (snapshot.data() as LibraryDoc) : null;
  }

  async listLibraries(): Promise<Array<{ id: string; library: LibraryDoc }>> {
    const snapshot = await this.db.collection(paths.libraries).get();
    return snapshot.docs.map((doc) => ({ id: doc.id, library: doc.data() as LibraryDoc }));
  }

  /** The IDs of everything in a library, without reading the documents themselves. */
  async itemIds(libraryId: string): Promise<Set<string>> {
    const snapshot = await this.db.collection(paths.items(libraryId)).select().get();
    return new Set(snapshot.docs.map((doc) => doc.id));
  }

  async getItem(libraryId: string, itemId: string): Promise<ItemDoc | null> {
    const snapshot = await this.db.doc(paths.item(libraryId, itemId)).get();
    return snapshot.exists ? (snapshot.data() as ItemDoc) : null;
  }

  /**
   * Adds an item and counts it. If the item is already there (the same file,
   * processed again) its caption, event, date and uploader are left as they
   * were, and so is what the analysis found (see `keptAnalysis`).
   *
   * With `defer`, the counts are collected instead of written, for an import
   * that would otherwise rewrite the same summary document for every file.
   */
  async saveItem(libraryId: string, itemId: string, item: NewItem, defer?: SummaryDelta): Promise<'created' | 'replaced'> {
    const ref = this.db.doc(paths.item(libraryId, itemId));
    const { outcome, delta } = await this.db.runTransaction(async (transaction) => {
      const existing = await transaction.get(ref);
      const delta = new SummaryDelta();
      if (existing.exists) {
        const old = existing.data() as ItemDoc;
        const kept: NewItem = {
          ...item,
          ...keptAnalysis(old),
          caption: old.caption,
          event: old.event,
          takenAt: old.takenAt,
          datePrecision: old.datePrecision,
          bucket: old.bucket,
          uploadedBy: old.uploadedBy,
        };
        delta.add(old, -1).add(kept, 1);
        transaction.set(ref, { ...kept, createdAt: old.createdAt });
      } else {
        delta.add(item, 1);
        transaction.create(ref, { ...item, createdAt: FieldValue.serverTimestamp() });
      }
      if (!defer) delta.apply(this.db, libraryId, transaction);
      return { outcome: existing.exists ? ('replaced' as const) : ('created' as const), delta };
    });
    if (defer) defer.absorb(delta);
    return outcome;
  }

  /** Writes counts collected by `saveItem(..., defer)`. */
  async flush(libraryId: string, delta: SummaryDelta): Promise<void> {
    if (delta.isEmpty) return;
    const batch = this.db.batch();
    delta.apply(this.db, libraryId, batch);
    await batch.commit();
    delta.clear();
  }

  /**
   * Removes an item's record and uncounts it, with everything the analysis
   * stored about it: its faces (and their people's counts), its embedding, its
   * moments and its transcript. Returns what was removed, or null if there was nothing.
   */
  async removeItem(libraryId: string, itemId: string): Promise<ItemDoc | null> {
    const ref = this.db.doc(paths.item(libraryId, itemId));
    const removed = await this.db.runTransaction(async (transaction) => {
      const existing = await transaction.get(ref);
      if (!existing.exists) return null;
      const old = existing.data() as ItemDoc;
      const faces = await transaction.get(this.db.collection(paths.faces(libraryId)).where('itemId', '==', itemId));
      transaction.delete(ref);
      new SummaryDelta().add(old, -1).apply(this.db, libraryId, transaction);

      const people = new PeopleDelta().item(old.people ?? [], []);
      for (const face of faces.docs) {
        people.face((face.data() as FaceDoc).personId, -1);
        transaction.delete(face.ref);
      }
      people.apply(this.db, libraryId, transaction);
      new TagsDelta().item(old.tags ?? [], []).apply(this.db, libraryId, transaction);
      const analysis = new AnalysisDelta();
      for (const [step, record] of Object.entries(old.analysis ?? {})) analysis.uncount(step as AnalysisStep, record);
      analysis.apply(this.db, libraryId, transaction);
      transaction.delete(this.db.doc(paths.embedding(libraryId, itemId)));
      transaction.delete(this.db.doc(paths.transcript(libraryId, itemId)));
      return old;
    });
    if (removed) {
      const moments = await this.db.collection(paths.moments(libraryId)).where('itemId', '==', itemId).select().get();
      const writes = new Writes(this.db);
      for (const doc of moments.docs) writes.delete(doc.ref);
      await writes.close();
    }
    return removed;
  }

  /** Changes an item's caption, event and date, moving it between pages of the stream as needed. */
  async editItem(libraryId: string, itemId: string, edit: ItemEdit): Promise<ItemDoc | null> {
    const normalized = normalizeEdit(edit);
    const ref = this.db.doc(paths.item(libraryId, itemId));
    const result = await this.db.runTransaction(async (transaction) => {
      const existing = await transaction.get(ref);
      if (!existing.exists) return null;
      const old = existing.data() as ItemDoc;
      const changes = { ...normalized, bucket: bucketOf(normalized) };
      const updated: ItemDoc = { ...old, ...changes };
      transaction.update(ref, changes);
      if (old.bucket !== updated.bucket || old.event !== updated.event) {
        new SummaryDelta().add(old, -1).add(updated, 1).apply(this.db, libraryId, transaction);
      }
      return { old, updated };
    });
    if (!result) return null;
    const { old, updated } = result;
    if (old.takenAt !== updated.takenAt || old.datePrecision !== updated.datePrecision) await this.redateAnalysis(libraryId, itemId, updated);
    return updated;
  }

  /** Copies an item's new date to its faces, embedding and moments, which keep one to compare by. */
  async redateAnalysis(libraryId: string, itemId: string, item: Pick<ItemDoc, 'takenAt' | 'datePrecision' | 'bucket'>): Promise<void> {
    const year = yearOfDate(item);
    const [faces, moments, embedding] = await Promise.all([
      this.db.collection(paths.faces(libraryId)).where('itemId', '==', itemId).select().get(),
      this.db.collection(paths.moments(libraryId)).where('itemId', '==', itemId).select().get(),
      this.db.doc(paths.embedding(libraryId, itemId)).get(),
    ]);
    const { writer } = new Writes(this.db);
    // A face or moment can go between the read and the write, with nothing left to date.
    const gone = () => {};
    for (const doc of faces.docs) writer.update(doc.ref, { takenAt: item.takenAt, year }).catch(gone);
    for (const doc of moments.docs) writer.update(doc.ref, { year }).catch(gone);
    if (embedding.exists) writer.update(embedding.ref, { year, bucket: item.bucket }).catch(gone);
    await writer.close();
  }

  /**
   * Recounts a library from its items and overwrites the summaries. Run after
   * an import, and whenever the counts are in doubt.
   */
  async rebuildSummaries(libraryId: string): Promise<{ items: number; pages: number; events: number }> {
    const months: Required<MonthsSummaryDoc> = { buckets: {}, photos: {}, videos: {} };
    const events: EventsSummaryDoc = { events: {} };
    const usage = { itemCount: 0, photoCount: 0, videoCount: 0, originalBytes: 0 };

    const stream = this.db
      .collection(paths.items(libraryId))
      .select('bucket', 'event', 'kind', 'original.bytes', 'live.original.bytes')
      .stream() as AsyncIterable<FirebaseFirestore.QueryDocumentSnapshot>;
    for await (const doc of stream) {
      const item = doc.data() as Counted;
      months.buckets[item.bucket] = (months.buckets[item.bucket] ?? 0) + 1;
      const byKind = item.kind === 'photo' ? months.photos : months.videos;
      byKind[item.bucket] = (byKind[item.bucket] ?? 0) + 1;
      if (item.event) {
        const event = (events.events[eventKey(item.event)] ??= { name: item.event, buckets: {} });
        event.buckets[item.bucket] = (event.buckets[item.bucket] ?? 0) + 1;
      }
      usage.itemCount += 1;
      if (item.kind === 'photo') usage.photoCount += 1;
      else usage.videoCount += 1;
      usage.originalBytes += originalBytesOf(item);
    }

    const batch = this.db.batch();
    batch.set(this.db.doc(paths.monthsSummary(libraryId)), months);
    batch.set(this.db.doc(paths.eventsSummary(libraryId)), events);
    batch.set(this.db.doc(paths.library(libraryId)), usage, { merge: true });
    await batch.commit();
    return {
      items: usage.itemCount,
      pages: Object.keys(months.buckets).length,
      events: Object.keys(events.events).length,
    };
  }
}
