import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { FieldValue, type Timestamp } from 'firebase-admin/firestore';
import {
  itemIdFromHash,
  makeDate,
  mediaKindOf,
  paths,
  uploadKey,
  uploadLiveOf,
  type TakenDate,
  type UploadDoc,
  type UploadLive,
  type UploadStatus,
} from '@replay/shared';
import { analyzeNewItem, type Analyzer } from './analysis.ts';
import type { Catalog } from './catalog.ts';
import { dateFromText } from './folders.ts';
import { RefusedError, hashStream, processItem } from './process.ts';
import { download, type MediaStore } from './store.ts';

/** A run that has not reported back for this long is taken to have died. */
export const PROCESSING_STALE_MS = 65 * 60 * 1000;

const GENERIC_FAILURE = 'Something went wrong while preparing this file. Try again.';

export interface UploadProcessor {
  catalog: Catalog;
  store: MediaStore;
  /** Longer videos are refused. Set where a run has a time limit. */
  maxVideoSec?: number;
  /** Finds faces and tags in what was added. Without one, `replay analyze` does it later. */
  analyzer?: Analyzer;
  tmpDir?: string;
  log?: (line: string) => void;
  status?: (text: string) => void;
}

/**
 * A file's modified time as a date. Only ever used when the file itself has
 * none. An upload's is read as UTC, there being no way to know where the
 * phone was; a file on this computer's is read in this computer's time zone.
 */
export function dateFromModified(lastModifiedMs: number | null, zone: 'utc' | 'local' = 'utc'): TakenDate | null {
  if (lastModifiedMs === null || !Number.isFinite(lastModifiedMs) || lastModifiedMs <= 0) return null;
  const date = new Date(lastModifiedMs);
  if (date.getTime() > Date.now() + 86_400_000) return null;
  return zone === 'utc'
    ? makeDate(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate(), {
        hour: date.getUTCHours(),
        minute: date.getUTCMinutes(),
        second: date.getUTCSeconds(),
      })
    : makeDate(date.getFullYear(), date.getMonth() + 1, date.getDate(), {
        hour: date.getHours(),
        minute: date.getMinutes(),
        second: date.getSeconds(),
      });
}

/**
 * The clip of a Live Photo, as the still's record names it, or null when there
 * is none to use. An upload with a record of its own is somebody's file in its
 * own right, never a clip, and is left well alone.
 */
async function liveClipOf(
  db: Catalog['db'],
  libraryId: string,
  uploadId: string,
  upload: Pick<UploadDoc, 'live'>,
): Promise<(UploadLive & { key: string }) | null> {
  const live = uploadLiveOf(upload, uploadId);
  if (!live) return null;
  if ((await db.doc(paths.upload(libraryId, live.uploadId)).get()).exists) return null;
  return { ...live, key: uploadKey(libraryId, live.uploadId) };
}

/**
 * Turns a finished upload into an item in the library: the same steps as the
 * import, with the original copied into place from where the upload landed.
 * Returns the status the upload was left in.
 */
export async function processUpload(processor: UploadProcessor, libraryId: string, uploadId: string): Promise<UploadStatus | 'missing'> {
  const { catalog, store } = processor;
  const db = catalog.db;
  const ref = db.doc(paths.upload(libraryId, uploadId));
  const key = uploadKey(libraryId, uploadId);
  const finish = (fields: Partial<UploadDoc<FieldValue>>) =>
    ref.update({ ...fields, updatedAt: FieldValue.serverTimestamp() });

  // Claim the upload, so two runs started at once cannot both work on it.
  const claimed = await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref);
    if (!snapshot.exists) return 'missing' as const;
    const upload = snapshot.data() as UploadDoc<Timestamp>;
    const stale = upload.status === 'processing' && Date.now() - upload.updatedAt.toMillis() > PROCESSING_STALE_MS;
    if (upload.status !== 'uploaded' && upload.status !== 'failed' && !stale) return upload.status;
    transaction.update(ref, { status: 'processing', failure: null, updatedAt: FieldValue.serverTimestamp() });
    return upload;
  });
  if (typeof claimed === 'string') return claimed;
  const upload = claimed;

  const workDir = await mkdtemp(path.join(processor.tmpDir ?? os.tmpdir(), `replay-upload-${uploadId}-`));
  try {
    const kind = mediaKindOf(upload.fileName);
    if (!kind) throw new RefusedError('Only photos and videos can be added.');
    const clip = await liveClipOf(db, libraryId, uploadId, upload);
    /** Everything this upload left in the uploads area. */
    const staged = clip ? [key, clip.key] : [key];
    const bytes = await store.size(key);
    if (bytes === null) throw new RefusedError('The file never arrived. Add it again.');
    if (bytes !== upload.bytes) throw new RefusedError('The file did not arrive whole. Add it again.');

    processor.status?.('checking for a copy already in the library');
    const sourceHash = await hashStream(await store.read(key));
    const itemId = itemIdFromHash(sourceHash);
    if (await catalog.getItem(libraryId, itemId)) {
      await finish({ status: 'duplicate', itemId });
      await store.delete(staged);
      return 'duplicate';
    }

    // A Live Photo is its still. Motion that did not arrive whole, or is not a
    // video at all, is left out and the photo is added without it.
    const live =
      clip && kind === 'photo' && mediaKindOf(clip.fileName) === 'video' && (await store.size(clip.key)) === clip.bytes
        ? { input: await store.locate(clip.key, 60 * 60), fileName: clip.fileName, bytes: clip.bytes }
        : null;

    let input: string;
    if (kind === 'photo') {
      input = path.join(workDir, 'source');
      await download(store, key, input);
    } else {
      // ffmpeg reads the video where it is, rather than filling scratch space with it.
      input = await store.locate(key, 3 * 60 * 60);
    }

    const stem = path.basename(upload.fileName, path.extname(upload.fileName));
    const result = await processItem(
      {
        libraryId,
        kind,
        fileName: upload.fileName,
        bytes,
        sourceHash,
        input,
        live,
        event: null,
        dates: { hint: dateFromText(stem, new Date().getFullYear()), fallback: dateFromModified(upload.lastModifiedMs) },
        uploadedBy: upload.uploadedBy,
        video: { maxDurationSec: processor.maxVideoSec },
      },
      {
        store,
        placeOriginal: (target, meta) => store.copy(key, target, meta),
        placeLiveOriginal: clip ? (target, meta) => store.copy(clip.key, target, meta) : undefined,
        status: processor.status,
        tmpDir: workDir,
      },
    );

    await catalog.saveItem(libraryId, result.itemId, result.item);
    await finish({ status: 'ready', itemId: result.itemId });
    await store.delete(staged);
    processor.log?.(`${upload.fileName}: added as ${result.itemId} (${result.summary})`);
    if (processor.analyzer) {
      processor.status?.('looking for faces and tags');
      await analyzeNewItem(processor.analyzer, libraryId, result.itemId, processor.log);
    }
    return 'ready';
  } catch (error) {
    // What was uploaded is kept, so trying again does not mean sending it again.
    const refused = error instanceof RefusedError;
    if (!refused) processor.log?.(`${upload.fileName}: ${(error as Error).stack ?? error}`);
    await finish({ status: 'failed', failure: refused ? (error as Error).message : GENERIC_FAILURE });
    return 'failed';
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

/**
 * Throws away an upload that will not be processed: its record and whatever
 * arrived of the file, and of the clip that came with it if it was a Live Photo.
 */
export async function discardUpload(processor: Pick<UploadProcessor, 'catalog' | 'store'>, libraryId: string, uploadId: string): Promise<void> {
  const db = processor.catalog.db;
  const ref = db.doc(paths.upload(libraryId, uploadId));
  const snapshot = await ref.get();
  const clip = snapshot.exists ? await liveClipOf(db, libraryId, uploadId, snapshot.data() as UploadDoc) : null;
  await processor.store.delete(clip ? [uploadKey(libraryId, uploadId), clip.key] : [uploadKey(libraryId, uploadId)]);
  await ref.delete();
}
