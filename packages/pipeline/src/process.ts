import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Readable } from 'node:stream';
import {
  bucketOf,
  contentTypeOf,
  extensionOf,
  formatDuration,
  itemIdFromHash,
  originalKey,
  originalPrefix,
  type ItemDoc,
  type ItemKind,
  type TakenDate,
} from '@replay/shared';
import { detectHdrMethod, encode, encodeLive, extractPoster, type HdrMethod } from './encode.ts';
import { chooseDate, type DateSource } from './folders.ts';
import { finalizeHls } from './hls.ts';
import { buildLadder } from './ladder.ts';
import { SCREEN_NAME, renderPhoto, renderThumbFromPoster } from './photo.ts';
import { detectInterlacing, probeFile, type SourceInfo } from './probe.ts';
import { IMMUTABLE_CACHE, removeStaleObjects, uploadViewFiles, type MediaStore, type ObjectMeta } from './store.ts';

export type DeinterlaceMode = 'auto' | 'on' | 'off';

/** An item as it is first written. `createdAt` is added when it is saved. */
export type NewItem = Omit<ItemDoc, 'createdAt'>;

/** A failure whose message is meant for the person who added the file. */
export class RefusedError extends Error {}

export const LIVE_NAME = 'live.mp4';
/** A Live Photo's motion is about three seconds. Anything much longer is a video in its own right. */
export const LIVE_MAX_SEC = 6;

export async function hashStream(stream: Readable): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of stream) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

export const hashFile = (file: string) => hashStream(createReadStream(file, { highWaterMark: 1 << 20 }));

export async function shouldDeinterlace(input: string, source: SourceInfo, mode: DeinterlaceMode): Promise<boolean> {
  if (mode !== 'auto') return mode === 'on';
  if (source.interlaced === true) return true;

  // Interlaced video only comes in a few shapes: 480 to 576 lines from tape and
  // DV, or 1080 lines from HD camcorders, at 25 or 30 frames per second.
  const tapeSized = source.codedHeight >= 480 && source.codedHeight <= 576;
  const hdCamcorderSized = source.codedHeight === 1080 || source.codedHeight === 1088;
  if ((!tapeSized && !hdCamcorderSized) || (source.fps ?? 30) > 31) return false;
  // A "progressive" flag is trusted on HD footage. Tape captures are often
  // mislabelled, so for those the picture itself is analysed.
  if (source.interlaced === false && !tapeSized) return false;
  return detectInterlacing(input, source.durationSec);
}

export interface ProcessInput {
  libraryId: string;
  kind: ItemKind;
  /** The name the file had where it came from. Kept for downloads. */
  fileName: string;
  bytes: number;
  /** SHA-256 of the file, hex. */
  sourceHash: string;
  /** Where the file can be read: a path, or for a video anything ffmpeg can open. */
  input: string;
  /** The motion clip that goes with a Live Photo. */
  live?: { input: string; fileName: string; bytes: number } | null;
  event: string | null;
  dates: {
    /** Given by a person. Beats everything. */
    explicit?: TakenDate | null;
    /** From the file's name or its folders. */
    hint: TakenDate | null;
    /** For when there is nothing else, such as an upload's modified time. */
    fallback?: TakenDate | null;
  };
  uploadedBy: string | null;
  video?: {
    deinterlace?: DeinterlaceMode;
    aspect?: number;
    /** Hardware encoding on a Mac. */
    fast?: boolean;
    /** False for tape transfers, whose files carry the day they were digitised. */
    useMetadataDate?: boolean;
    /** Longer videos are refused, for places with a time limit. */
    maxDurationSec?: number;
  };
}

export interface ProcessDeps {
  store: MediaStore;
  /** Puts the original where it belongs: sent up from disk, or copied within the store. */
  placeOriginal: (key: string, meta: ObjectMeta) => Promise<void>;
  placeLiveOriginal?: (key: string, meta: ObjectMeta) => Promise<void>;
  /** Rewrites a one-line progress display. */
  status?: (text: string) => void;
  /** Where scratch files go. Defaults to the system's temporary folder. */
  tmpDir?: string;
}

export interface ProcessResult {
  itemId: string;
  item: NewItem;
  dateSource: DateSource;
  /** True when the folder's date was used over the file's own. */
  dateOverruled: boolean;
  /** A line for the log. */
  summary: string;
}

interface Rendered {
  width: number;
  height: number;
  fileDate: TakenDate | null;
  /** True when a camera wrote `fileDate` as it took the picture. */
  fileDateFromCamera: boolean;
  durationSec?: number;
  live?: { durationSec: number };
  /** A video's revision directory, so older segments can be cleared afterwards. */
  revision?: string;
  notes: string[];
}

async function renderPhotoItem(input: ProcessInput, workDir: string, status: (text: string) => void): Promise<Rendered> {
  status('making pictures');
  let photo;
  try {
    photo = await renderPhoto(input.input, input.fileName, workDir);
  } catch (error) {
    throw new RefusedError(`This photo could not be read (${(error as Error).message.split('\n')[0]}).`);
  }
  const rendered: Rendered = {
    width: photo.width,
    height: photo.height,
    fileDate: photo.takenAt,
    fileDateFromCamera: photo.fromCamera,
    notes: [`${photo.width}x${photo.height}`],
  };

  if (input.live) {
    // The still is the photo. If its motion cannot be read, it is still a photo.
    try {
      const source = await probeFile(input.live.input);
      if (source.durationSec <= LIVE_MAX_SEC) {
        const hdrMethod = source.hdr ? await detectHdrMethod() : undefined;
        await encodeLive({ input: input.live.input, source, hdrMethod }, path.join(workDir, LIVE_NAME));
        rendered.live = { durationSec: Math.round(source.durationSec * 1000) / 1000 };
        rendered.notes.push('Live Photo');
      }
    } catch {
      rendered.notes.push('motion unreadable');
    }
  }
  return rendered;
}

async function renderVideoItem(input: ProcessInput, workDir: string, status: (text: string) => void): Promise<Rendered> {
  const options = input.video ?? {};
  let source: SourceInfo;
  try {
    source = await probeFile(input.input, { aspect: options.aspect });
  } catch (error) {
    throw new RefusedError(`This video could not be read (${(error as Error).message.split('\n')[0]}).`);
  }
  if (options.maxDurationSec && source.durationSec > options.maxDurationSec) {
    throw new RefusedError(
      `This video is ${formatDuration(source.durationSec)} long, which is more than can be prepared online ` +
        `(${formatDuration(options.maxDurationSec)}). It is safely stored, and will appear once it has been prepared on the Mac.`,
    );
  }

  const ladder = buildLadder(source.displayWidth, source.displayHeight, source.fps);
  const deinterlace = await shouldDeinterlace(input.input, source, options.deinterlace ?? 'auto');
  const hdrMethod: HdrMethod | undefined = source.hdr ? await detectHdrMethod() : undefined;

  // Each encode gets its own directory, so cached segments of an older encode are never mixed in.
  const revision = Date.now().toString(36);
  await mkdir(path.join(workDir, revision));
  const job = {
    input: input.input,
    outDir: path.join(workDir, revision),
    source,
    ladder,
    deinterlace,
    fast: options.fast ?? false,
    hdrMethod,
  };
  await encode(job, (fraction) => status(`encoding ${Math.floor(fraction * 100)}%`));
  const poster = path.join(workDir, SCREEN_NAME);
  await extractPoster(job, poster);
  await renderThumbFromPoster(poster, workDir);
  await finalizeHls({ workDir, revision, ladder, hasAudio: source.hasAudio, fps: source.fps });

  const top = ladder[0]!;
  const notes = [`${source.displayWidth}x${source.displayHeight}`, formatDuration(source.durationSec), ladder.map((r) => r.name).join(' + ')];
  if (deinterlace) notes.push('deinterlace');
  if (source.hdr) notes.push('HDR to SDR');
  if (!source.hasAudio) notes.push('no audio');
  return {
    width: top.width,
    height: top.height,
    fileDate: options.useMetadataDate === false ? null : source.metadataDate,
    // A video's date is rewritten whenever it is transferred or re-encoded, so it is never taken on trust.
    fileDateFromCamera: false,
    durationSec: Math.round(source.durationSec * 1000) / 1000,
    revision,
    notes,
  };
}

/**
 * Makes everything the apps need to show one photo or video, stores it, and
 * returns the record to save. Used unchanged by the import on a Mac and by the
 * processor in the cloud. Safe to run again for the same file: every key it
 * writes is derived from the file's hash.
 */
export async function processItem(input: ProcessInput, deps: ProcessDeps): Promise<ProcessResult> {
  const { store, libraryId } = { store: deps.store, libraryId: input.libraryId };
  const status = deps.status ?? (() => {});
  const itemId = itemIdFromHash(input.sourceHash);

  const workDir = await mkdtemp(path.join(deps.tmpDir ?? os.tmpdir(), `replay-${itemId}-`));
  try {
    const rendered =
      input.kind === 'photo' ? await renderPhotoItem(input, workDir, status) : await renderVideoItem(input, workDir, status);

    await uploadViewFiles({
      store,
      workDir,
      libraryId,
      itemId,
      onProgress: (done, total) => status(`storing ${done}/${total}`),
    });
    if (rendered.revision) await removeStaleObjects(store, libraryId, itemId, rendered.revision);

    status('storing the original');
    const original = {
      key: originalKey(libraryId, itemId, input.fileName),
      bytes: input.bytes,
      fileName: input.fileName,
      contentType: contentTypeOf(input.fileName),
    };
    await deps.placeOriginal(original.key, {
      cacheControl: IMMUTABLE_CACHE,
      contentType: original.contentType,
      downloadName: input.fileName,
    });

    let live: ItemDoc['live'];
    if (rendered.live && input.live && deps.placeLiveOriginal) {
      const extension = extensionOf(input.live.fileName).replace(/[^a-z0-9]/g, '') || 'mov';
      const key = `${originalPrefix(libraryId, itemId)}live.${extension}`;
      await deps.placeLiveOriginal(key, {
        cacheControl: IMMUTABLE_CACHE,
        contentType: contentTypeOf(input.live.fileName),
        downloadName: input.live.fileName,
      });
      live = {
        durationSec: rendered.live.durationSec,
        original: { key, bytes: input.live.bytes, fileName: input.live.fileName },
      };
    }

    const choice = chooseDate({ ...input.dates, fromFile: rendered.fileDate, fromCamera: rendered.fileDateFromCamera });
    const item: NewItem = {
      kind: input.kind,
      ...choice.date,
      bucket: bucketOf(choice.date),
      event: input.event,
      caption: '',
      width: rendered.width,
      height: rendered.height,
      ...(rendered.durationSec === undefined ? {} : { durationSec: rendered.durationSec }),
      ...(live ? { live } : {}),
      original,
      sourceHash: input.sourceHash,
      uploadedBy: input.uploadedBy,
      status: 'ready',
    };
    return { itemId, item, dateSource: choice.source, dateOverruled: choice.overruled, summary: rendered.notes.join(', ') };
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}
