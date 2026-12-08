import { FieldValue, type DocumentData, type DocumentReference, type Firestore } from 'firebase-admin/firestore';
import { normalizeTag, paths, tagKey, type AnalysisStep } from '@replay/shared';

/** Anything that can take a merge-write: a transaction, a batch, or a bulk writer. */
export interface MergeWriter {
  set(ref: DocumentReference, data: DocumentData, options: { merge: true }): unknown;
}

const add = <K>(map: Map<K, number>, key: K, n: number) => map.set(key, (map.get(key) ?? 0) + n);

/**
 * Changes to how many faces and items each person has, written as increments
 * to the person and to the people summary. Every change to faces goes through
 * one of these, so the counts never drift from the faces.
 */
export class PeopleDelta {
  private readonly faces = new Map<string, number>();
  private readonly items = new Map<string, number>();

  face(personId: string | null, n: number): this {
    if (personId && n !== 0) add(this.faces, personId, n);
    return this;
  }

  /** An item's people before and after a change. */
  item(before: readonly string[], after: readonly string[]): this {
    for (const id of before) if (!after.includes(id)) add(this.items, id, -1);
    for (const id of after) if (!before.includes(id)) add(this.items, id, 1);
    return this;
  }

  get isEmpty(): boolean {
    return [...this.faces.values(), ...this.items.values()].every((n) => n === 0);
  }

  apply(db: Firestore, libraryId: string, writer: MergeWriter): void {
    const ids = new Set([...this.faces.keys(), ...this.items.keys()]);
    const summary: Record<string, unknown> = {};
    for (const id of ids) {
      const faces = this.faces.get(id) ?? 0;
      const items = this.items.get(id) ?? 0;
      if (faces === 0 && items === 0) continue;
      const counts: Record<string, unknown> = { updatedAt: FieldValue.serverTimestamp() };
      if (faces !== 0) counts.faceCount = FieldValue.increment(faces);
      if (items !== 0) {
        counts.itemCount = FieldValue.increment(items);
        summary[id] = { count: FieldValue.increment(items) };
      }
      writer.set(db.doc(paths.person(libraryId, id)), counts, { merge: true });
    }
    if (Object.keys(summary).length > 0) writer.set(db.doc(paths.peopleSummary(libraryId)), { people: summary }, { merge: true });
  }
}

/** Changes to how many items carry each tag. */
export class TagsDelta {
  private readonly counts = new Map<string, number>();
  private readonly names = new Map<string, string>();

  item(before: readonly string[], after: readonly string[]): this {
    for (const tag of before) if (!after.includes(tag)) add(this.counts, tagKey(tag), -1);
    for (const tag of after) {
      if (before.includes(tag)) continue;
      add(this.counts, tagKey(tag), 1);
      this.names.set(tagKey(tag), normalizeTag(tag));
    }
    return this;
  }

  get isEmpty(): boolean {
    return [...this.counts.values()].every((n) => n === 0);
  }

  apply(db: Firestore, libraryId: string, writer: MergeWriter): void {
    const tags: Record<string, unknown> = {};
    for (const [key, n] of this.counts) {
      if (n === 0 && !this.names.has(key)) continue;
      tags[key] = { count: FieldValue.increment(n), ...(this.names.has(key) ? { name: this.names.get(key) } : {}) };
    }
    if (Object.keys(tags).length > 0) writer.set(db.doc(paths.tagsSummary(libraryId)), { tags }, { merge: true });
  }
}

/** Summary map keys cannot hold dots, and versions do. */
export const versionKey = (v: string) => v.replace(/\./g, '_');
const key = (step: AnalysisStep, v: string) => `${step}\u0000${versionKey(v)}`;

/** Changes to how many items have had each version of each step. */
export class AnalysisDelta {
  private readonly done = new Map<string, number>();
  private readonly failed = new Map<string, number>();

  step(step: AnalysisStep, before: { v: string; error?: string } | undefined, after: { v: string; error?: string }): this {
    if (before) this.uncount(step, before);
    add(after.error ? this.failed : this.done, key(step, after.v), 1);
    return this;
  }

  uncount(step: AnalysisStep, record: { v: string; error?: string }): this {
    add(record.error ? this.failed : this.done, key(step, record.v), -1);
    return this;
  }

  apply(db: Firestore, libraryId: string, writer: MergeWriter): void {
    const nest = (counts: Map<string, number>) => {
      const out: Record<string, Record<string, unknown>> = {};
      for (const [key, n] of counts) {
        if (n === 0) continue;
        const [step, v] = key.split('\u0000') as [string, string];
        (out[step] ??= {})[v] = FieldValue.increment(n);
      }
      return out;
    };
    const steps = nest(this.done);
    const failed = nest(this.failed);
    if (Object.keys(steps).length === 0 && Object.keys(failed).length === 0) return;
    writer.set(db.doc(paths.analysisSummary(libraryId)), { steps, failed }, { merge: true });
  }
}
