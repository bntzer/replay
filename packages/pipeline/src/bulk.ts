import { GrpcStatus, type BulkWriter, type DocumentData, type DocumentReference, type Firestore, type SetOptions } from 'firebase-admin/firestore';

type BulkWriterError = Parameters<Parameters<BulkWriter['onWriteError']>[0]>[0];

/** Failures that may pass on another try. */
const TRANSIENT = new Set([GrpcStatus.DEADLINE_EXCEEDED, GrpcStatus.UNAVAILABLE, GrpcStatus.ABORTED, GrpcStatus.RESOURCE_EXHAUSTED, GrpcStatus.INTERNAL]);
const ATTEMPTS = 5;

/**
 * A BulkWriter that tries again the writes that timed out or met a busy
 * server. The writes made through it are watched, and `close` throws the
 * first that never went through: left unhandled, it would end the process.
 * Writes whose failure is expected go through `writer` with their own catch.
 */
export class Writes {
  readonly writer: BulkWriter;
  private failure: unknown = null;

  /** `giveUp` sees each failure first; true stops the retrying. */
  constructor(db: Firestore, giveUp?: (error: BulkWriterError) => boolean) {
    this.writer = db.bulkWriter();
    this.writer.onWriteError((error) => !giveUp?.(error) && TRANSIENT.has(error.code) && error.failedAttempts < ATTEMPTS);
  }

  set(ref: DocumentReference, data: DocumentData, options?: SetOptions): void {
    this.watch(options ? this.writer.set(ref, data, options) : this.writer.set(ref, data));
  }

  create(ref: DocumentReference, data: DocumentData): void {
    this.watch(this.writer.create(ref, data));
  }

  update(ref: DocumentReference, data: DocumentData): void {
    this.watch(this.writer.update(ref, data));
  }

  delete(ref: DocumentReference): void {
    this.watch(this.writer.delete(ref));
  }

  async close(): Promise<void> {
    await this.writer.close();
    if (this.failure) throw this.failure;
  }

  private watch(write: Promise<unknown>): void {
    write.catch((error: unknown) => {
      this.failure ??= error;
    });
  }
}
