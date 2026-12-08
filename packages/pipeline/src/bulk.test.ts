import { describe, expect, it } from 'vitest';
import { GrpcStatus, type BulkWriter, type DocumentReference, type Firestore } from 'firebase-admin/firestore';
import { Writes } from './bulk.ts';

type Policy = Parameters<BulkWriter['onWriteError']>[0];

/** A BulkWriter whose writes fail with the given codes, in turn, then pass. */
function fakeDb(codes: GrpcStatus[]) {
  let policy: Policy = () => false;
  let tries = 0;
  const pending: Promise<unknown>[] = [];
  const write = (ref: DocumentReference) => {
    const attempt = async (failedAttempts: number): Promise<unknown> => {
      const code = codes[tries++];
      if (code === undefined) return {};
      const error = Object.assign(new Error(`code ${code}`), { code, failedAttempts: failedAttempts + 1, documentRef: ref });
      if (policy(error as never)) return attempt(failedAttempts + 1);
      throw error;
    };
    const done = attempt(0);
    pending.push(done.catch(() => {}));
    return done;
  };
  const writer = {
    onWriteError: (next: Policy) => void (policy = next),
    set: write,
    create: write,
    update: write,
    delete: write,
    close: () => Promise.all(pending).then(() => {}),
  };
  return { db: { bulkWriter: () => writer } as unknown as Firestore, tries: () => tries };
}

const ref = { path: 'libraries/l/moments/m' } as DocumentReference;

describe('bulk writes', () => {
  it('tries a timed-out write again', async () => {
    const fake = fakeDb([GrpcStatus.DEADLINE_EXCEEDED, GrpcStatus.UNAVAILABLE]);
    const writes = new Writes(fake.db);
    writes.set(ref, { a: 1 });
    await expect(writes.close()).resolves.toBeUndefined();
    expect(fake.tries()).toBe(3);
  });

  it('reports a write that never went through when closed, rather than ending the process', async () => {
    const fake = fakeDb(Array(10).fill(GrpcStatus.DEADLINE_EXCEEDED));
    const writes = new Writes(fake.db);
    writes.delete(ref);
    await expect(writes.close()).rejects.toMatchObject({ code: GrpcStatus.DEADLINE_EXCEEDED });
    expect(fake.tries()).toBe(5);
  });

  it('gives up at once on a write that cannot pass, or when told to', async () => {
    const wrong = fakeDb([GrpcStatus.INVALID_ARGUMENT]);
    const first = new Writes(wrong.db);
    first.update(ref, { a: 1 });
    await expect(first.close()).rejects.toMatchObject({ code: GrpcStatus.INVALID_ARGUMENT });
    expect(wrong.tries()).toBe(1);

    const raced = fakeDb([GrpcStatus.FAILED_PRECONDITION]);
    const seen: string[] = [];
    const second = new Writes(raced.db, (error) => (seen.push(error.documentRef.path), true));
    second.writer.update(ref, { a: 1 }).catch(() => {});
    await expect(second.close()).resolves.toBeUndefined();
    expect(seen).toEqual([ref.path]);
  });
});
