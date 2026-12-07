import { FieldValue, Timestamp, type Firestore } from 'firebase-admin/firestore';
import { importStatusPath, type ImportStatusDoc } from '@replay/shared';

/** Temporary, with the status page in the web app. See `import-status.ts` in the shared package. */

const WRITE_EVERY_MS = 10_000;
const ACTIVE_KEPT = 6;
const VIDEOS_KEPT = 8;
const FAILURES_KEPT = 25;

type Stored = ImportStatusDoc<Timestamp | FieldValue>;

export interface ImportTotals {
  photos: number;
  photoBytes: number;
  videos: number;
  videoSec: number;
}

/**
 * Tells the web app how an import is getting on, by rewriting one document
 * every few seconds. Nothing here may stop or slow the import: a write that
 * fails is dropped, and the next one carries the same news.
 */
export class ImportStatus {
  private readonly doc: Stored;
  private timer: NodeJS.Timeout | null = null;
  private writing = false;

  constructor(
    private readonly db: Firestore,
    private readonly libraryId: string,
    totals: ImportTotals,
    /** The files in hand at this moment, as lines to show. */
    private readonly active: () => string[],
  ) {
    this.doc = {
      state: 'running',
      startedAt: Timestamp.now(),
      updatedAt: FieldValue.serverTimestamp(),
      photos: { total: totals.photos, done: 0, totalBytes: totals.photoBytes, doneBytes: 0 },
      videos: { total: totals.videos, done: 0, totalSec: totals.videoSec, doneSec: 0 },
      failed: 0,
      active: [],
      recentVideos: [],
      failures: [],
    };
  }

  async start(): Promise<void> {
    await this.write();
    this.timer = setInterval(() => void this.write(), WRITE_EVERY_MS);
    // The import decides when the process ends, not this.
    this.timer.unref();
  }

  photoDone(bytes: number): void {
    this.doc.photos.done += 1;
    this.doc.photos.doneBytes += bytes;
  }

  videoDone(seconds: number, line: string | null): void {
    this.doc.videos.done += 1;
    this.doc.videos.doneSec += seconds;
    if (line) this.doc.recentVideos = [line, ...this.doc.recentVideos].slice(0, VIDEOS_KEPT);
  }

  failed(file: string, message: string): void {
    this.doc.failed += 1;
    this.doc.failures = [{ file, message: message.slice(0, 300) }, ...this.doc.failures].slice(0, FAILURES_KEPT);
  }

  async finish(state: 'finished' | 'stopped'): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.doc.state = state;
    // Let a write already on its way land first, so that this one is the last word.
    for (let waited = 0; this.writing && waited < 50; waited++) await new Promise((resolve) => setTimeout(resolve, 100));
    await this.write();
  }

  private async write(): Promise<void> {
    if (this.writing) return;
    this.writing = true;
    try {
      const active = this.doc.state === 'running' ? this.active().slice(0, ACTIVE_KEPT).map((line) => line.slice(0, 200)) : [];
      await this.db.doc(importStatusPath(this.libraryId)).set({ ...this.doc, active });
    } catch {
      // The page will show its last news as old. The import carries on.
    } finally {
      this.writing = false;
    }
  }
}
