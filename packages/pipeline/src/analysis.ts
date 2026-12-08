import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { FieldValue, type Firestore } from 'firebase-admin/firestore';
import {
  STEPS_FOR,
  transcriptWords,
  effectiveTags,
  faceKey,
  paths,
  pendingSteps,
  screenKey,
  thumbKey,
  yearOfDate,
  JUNK_FLAGS,
  type AiSettingsDoc,
  type AnalysisStep,
  type Chapter,
  type FaceDoc,
  type ItemDoc,
  type ItemFlag,
  type MomentDoc,
  type QualityFacts,
  type StepRecord,
  type TakenDate,
  type TagsSummaryDoc,
  type TranscriptDoc,
} from '@replay/shared';
import {
  CHAPTERS_MIN_VIDEO_SEC,
  CHAPTER_FPS,
  STEP_VERSIONS,
  LOCAL_STEPS,
  analyzeClip,
  chapterStarts,
  findCuts,
  parseStampDate,
  analyzeFaces,
  analyzeQuality,
  choosePosterFrame,
  cropFace,
  deriveItem,
  encodeJpeg,
  fitRgb,
  loadLabels,
  loadRgb,
  measureQuality,
  type FoundFace,
  type Labels,
  type ModelFetcher,
  type Picture,
  type RgbImage,
  type Vision,
} from '@replay/vision';
import { Writes } from './bulk.ts';
import { POSTER_LONG_SIDE } from './encode.ts';
import { ffmpegPath, run } from './exec.ts';
import { readItemFaces, saveFaces, vectorOf } from './faces.ts';
import {
  analysisRendition,
  assembleSegments,
  framesAt,
  frameTimes,
  readStoredVideo,
  renditionSegments,
  topRendition,
  type StoredVideo,
} from './frames.ts';
import { AnalysisDelta, TagsDelta } from './ledger.ts';
import { scanFrames, type StampReader } from './chapters.ts';
import { markCleanupDirty } from './cleanup.ts';
import { CAPTION_LONG_SIDE } from './gemini.ts';
import { recognizeFaces } from './people.ts';
import { SCREEN_LONG_SIDE, SCREEN_NAME, THUMB_NAME, renderThumbFromPoster } from './photo.ts';
import { PICTURE_CACHE, download, mapConcurrent, type MediaStore } from './store.ts';

export interface CaptionResult {
  caption: string;
  tags: string[];
  /** The kind of junk it looks like, as the tag that flags it. */
  junk: 'screenshot' | 'document' | 'receipt' | 'accidental' | null;
  /** The decade it looks to be from, as its first year. */
  decade: number | null;
}

/**
 * Writes a caption for a picture. Only ever used for a library whose owner
 * turned cloud captions on, and only ever given the pixels: nothing about who
 * is in it.
 */
export interface Captioner {
  readonly version: string;
  caption(jpeg: Buffer, context: { kind: ItemDoc['kind'] }): Promise<CaptionResult>;
}

export type Transcript = Pick<TranscriptDoc, 'language' | 'text' | 'segments'>;

/** Writes down what is said in a recording. */
export interface Transcriber {
  readonly version: string;
  transcribe(wav: string): Promise<Transcript>;
}

export interface AnalyzerDeps {
  db: Firestore;
  store: MediaStore;
  vision: Vision;
  captioner?: Captioner | null;
  transcriber?: Transcriber | null;
  /** Splits long videos where each recording starts, reading the dates stamped on them when it can. */
  chapters?: { stamps: StampReader | null } | null;
  tmpDir?: string;
  log?: (line: string) => void;
}

export interface AnalyzeOptions {
  /** The item as already read, to save reading it again. */
  item?: ItemDoc;
  /** Only these steps. */
  only?: readonly AnalysisStep[];
  retryFailed?: boolean;
  /** Run the steps even when they are already done at this version. */
  force?: boolean;
}

export interface AnalyzeOutcome {
  ran: AnalysisStep[];
  failed: Array<{ step: AnalysisStep; error: string }>;
  /** Faces stored and not yet anyone's, for the recognition to look at. */
  unassignedFaces: string[];
}

const NOTHING: AnalyzeOutcome = { ran: [], failed: [], unassignedFaces: [] };

/** Seconds into a chapter that its date stamp is looked for. */
const STAMP_OFFSETS_SEC = [1, 3, 8];

/** Steps that need a video's frames. */
const FRAME_STEPS: readonly AnalysisStep[] = ['faces', 'clip', 'quality', 'moments', 'poster'];

const messageOf = (error: unknown) => ((error as Error)?.message ?? String(error)).split('\n')[0]!.slice(0, 300);

/** Library-level choices are read at most this often. */
const SETTINGS_TTL_MS = 5 * 60 * 1000;

/**
 * Runs the analysis on items already in the library, reading their pictures
 * back from the store: the screen-sized copy of a photo, frames from a video's
 * smaller rendition. What each step found is saved with the version that found
 * it, so nothing is done twice.
 */
export class Analyzer {
  private labels: Promise<Labels> | null = null;
  private readonly settings = new Map<string, { at: number; value: Promise<{ captions: boolean; blocked: string[] }> }>();

  constructor(readonly deps: AnalyzerDeps) {}

  private log(line: string) {
    this.deps.log?.(line);
  }

  private loadLabels(): Promise<Labels> {
    this.labels ??= loadLabels((texts) => this.deps.vision.embedTexts(texts));
    this.labels.catch(() => (this.labels = null));
    return this.labels;
  }

  private librarySettings(libraryId: string) {
    const cached = this.settings.get(libraryId);
    if (cached && Date.now() - cached.at < SETTINGS_TTL_MS) return cached.value;
    const value = (async () => {
      const [settings, tags] = await Promise.all([
        this.deps.db.doc(paths.aiSettings(libraryId)).get(),
        this.deps.db.doc(paths.tagsSummary(libraryId)).get(),
      ]);
      return {
        captions: (settings.data() as AiSettingsDoc | undefined)?.cloudCaptions === true,
        blocked: (tags.data() as TagsSummaryDoc | undefined)?.blocked ?? [],
      };
    })();
    value.catch(() => this.settings.delete(libraryId));
    this.settings.set(libraryId, { at: Date.now(), value });
    return value;
  }

  /** Forgets a library's settings, after they change. */
  forgetSettings(libraryId: string): void {
    this.settings.delete(libraryId);
  }

  /** The version of every step this analyzer can run for a library. */
  async versions(libraryId: string): Promise<Partial<Record<AnalysisStep, string>>> {
    const { captions } = await this.librarySettings(libraryId);
    const versions: Partial<Record<AnalysisStep, string>> = {};
    for (const step of LOCAL_STEPS) versions[step] = STEP_VERSIONS[step];
    if (captions && this.deps.captioner) versions.caption = this.deps.captioner.version;
    if (this.deps.transcriber) versions.transcript = this.deps.transcriber.version;
    if (this.deps.chapters) {
      const stamps = this.deps.chapters.stamps;
      versions.chapters = stamps ? `${STEP_VERSIONS.chapters}.${stamps.version}` : STEP_VERSIONS.chapters;
    }
    return versions;
  }

  async plan(libraryId: string, item: ItemDoc, options: Omit<AnalyzeOptions, 'item'> = {}): Promise<AnalysisStep[]> {
    const versions = await this.versions(libraryId);
    if (!options.force) return pendingSteps(item.kind, item.analysis, versions, options);
    return STEPS_FOR[item.kind].filter((step) => versions[step] && (!options.only || options.only.includes(step)));
  }

  async analyze(libraryId: string, itemId: string, options: AnalyzeOptions = {}): Promise<AnalyzeOutcome> {
    const { db } = this.deps;
    const item = options.item ?? ((await db.doc(paths.item(libraryId, itemId)).get()).data() as ItemDoc | undefined);
    if (!item || item.status !== 'ready') return NOTHING;
    const versions = await this.versions(libraryId);
    const steps = await this.plan(libraryId, item, options);
    if (steps.length === 0) return NOTHING;

    const workDir = await mkdtemp(path.join(this.deps.tmpDir ?? os.tmpdir(), `replay-analyze-${itemId}-`));
    const records: Partial<Record<AnalysisStep, { v: string; error?: string }>> = {};
    const changes: Partial<ItemDoc> = {};
    let embedding: Float32Array | null = null;
    let quality: QualityFacts | null = null;
    let unassignedFaces: string[] = [];

    const attempt = async (step: AnalysisStep, task: () => Promise<void>) => {
      if (!steps.includes(step)) return;
      try {
        await task();
        records[step] = { v: versions[step]! };
      } catch (error) {
        records[step] = { v: versions[step]!, error: messageOf(error) };
        this.log(`${itemId}: ${step} failed: ${(error as Error)?.stack ?? error}`);
      }
    };

    try {
      let media: Media;
      try {
        media = await this.loadMedia(libraryId, itemId, item, steps, workDir);
      } catch (error) {
        // Without the picture no step can run; each is marked as failed at this version.
        for (const step of steps) records[step] = { v: versions[step]!, error: messageOf(error) };
        this.log(`${itemId}: could not read its pictures: ${messageOf(error)}`);
        await this.saveResults(libraryId, itemId, records, changes, null, null);
        return { ran: [], failed: steps.map((step) => ({ step, error: records[step]!.error! })), unassignedFaces: [] };
      }
      const pictures = item.kind === 'photo' ? [{ image: media.screen, sec: null }] : media.frames;
      let faces: FoundFace[] | null = null;
      let perFrame: Float32Array[] | null = null;

      await attempt('faces', async () => {
        const found = await analyzeFaces(this.deps.vision, pictures);
        faces = found;
        const saved = await saveFaces(db, libraryId, itemId, item, found);
        unassignedFaces = saved.unassigned;
        await this.saveFacePictures(libraryId, found, saved.ids, pictures, workDir);
      });

      const needsClip = steps.includes('clip') || (steps.includes('moments') && item.kind === 'video');
      let clipError: unknown = null;
      const clip = needsClip
        ? await analyzeClip(this.deps.vision, pictures).catch((error) => {
            clipError = error;
            return null;
          })
        : null;
      const clipped = async () => {
        if (!clip) throw clipError ?? new Error('no pictures to embed');
        return clip;
      };

      await attempt('clip', async () => {
        embedding = (await clipped()).embedding;
        const doc = {
          embedding: FieldValue.vector(Array.from(embedding)),
          kind: item.kind,
          bucket: item.bucket,
          year: yearOfDate(item),
          people: item.people ?? [],
          tags: item.tags ?? [],
        };
        await db.doc(paths.embedding(libraryId, itemId)).set(doc);
      });

      await attempt('moments', async () => {
        perFrame = (await clipped()).perPicture;
        await this.saveMoments(libraryId, itemId, item, media.frames, perFrame);
      });

      await attempt('poster', async () => {
        const shownFaces = faces ?? (await this.storedFaces(libraryId, itemId));
        const sec = await choosePosterFrame(media.frames, shownFaces);
        if (sec === null) return;
        media.screen = await this.renderPoster(libraryId, itemId, media.video!, sec, workDir);
        changes.posterSec = sec;
      });

      await attempt('quality', async () => {
        quality = item.kind === 'photo' ? await measureQuality(media.screen) : await analyzeQuality(media.screen, media.frames);
        changes.quality = quality;
      });

      await attempt('caption', async () => {
        const captioner = this.deps.captioner!;
        const { image } = await fitRgb(media.screen, CAPTION_LONG_SIDE);
        const result = await captioner.caption(await encodeJpeg(image, 85), { kind: item.kind });
        changes.aiCaption = result.caption;
        changes.aiTags = result.junk ? [...result.tags, result.junk] : result.tags;
        changes.aiDecade = result.decade;
      });

      await attempt('transcript', async () => {
        const transcript = await this.transcribe(libraryId, itemId, media.video!, workDir);
        const doc: TranscriptDoc<FieldValue> = { ...transcript, words: transcriptWords(transcript.text), v: versions.transcript!, updatedAt: FieldValue.serverTimestamp() };
        await db.doc(paths.transcript(libraryId, itemId)).set(doc);
      });

      await attempt('chapters', async () => {
        // Chapters someone has changed are theirs.
        if (item.chaptersEdited) return;
        if ((item.durationSec ?? 0) < CHAPTERS_MIN_VIDEO_SEC) {
          if (item.chapters?.length) changes.chapters = [];
          return;
        }
        changes.chapters = await this.findChapters(libraryId, itemId, item, media.video!, workDir);
      });

      await this.saveResults(libraryId, itemId, records, changes, embedding, quality);
      const ran = steps.filter((step) => !records[step]?.error);
      const failed = steps.filter((step) => records[step]?.error).map((step) => ({ step, error: records[step]!.error! }));
      return { ran, failed, unassignedFaces };
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
  }

  private async storedFaces(libraryId: string, itemId: string): Promise<FoundFace[]> {
    const stored = await readItemFaces(this.deps.db, null, libraryId, itemId);
    return stored.map(({ face }) => storedAsFound(face));
  }

  private async loadMedia(libraryId: string, itemId: string, item: ItemDoc, steps: readonly AnalysisStep[], workDir: string): Promise<Media> {
    const screenFile = path.join(workDir, SCREEN_NAME);
    await download(this.deps.store, screenKey(libraryId, itemId), screenFile);
    const screen = await loadRgb(screenFile, SCREEN_LONG_SIDE);
    if (item.kind === 'photo' || !steps.some((step) => FRAME_STEPS.includes(step))) {
      return { screen, frames: [], video: item.kind === 'video' ? await readStoredVideo(this.deps.store, libraryId, itemId) : null };
    }
    const video = await readStoredVideo(this.deps.store, libraryId, itemId);
    const rendition = analysisRendition(video.renditions);
    if (!rendition) throw new Error('the video has no renditions');
    const times = frameTimes(item.durationSec ?? 0);
    const files = await this.framesAt(libraryId, itemId, rendition.uri, times, path.join(workDir, 'frames'));
    const frames: Picture[] = [];
    for (const { sec, file } of files) frames.push({ sec, image: await loadRgb(file) });
    if (frames.length === 0) throw new Error('no frames could be read from the video');
    return { screen, frames, video };
  }

  private framesAt(libraryId: string, itemId: string, uri: string, times: readonly number[], dir: string, longSide?: number) {
    return framesAt(this.deps.store, libraryId, itemId, uri, times, dir, longSide);
  }

  /** Where each recording on a long tape starts, and the date it was stamped with, if it can be read. */
  private async findChapters(libraryId: string, itemId: string, item: ItemDoc, video: StoredVideo, workDir: string): Promise<Chapter[]> {
    const rendition = analysisRendition(video.renditions);
    if (!rendition) throw new Error('the video has no renditions');
    const { initKey, segments } = await renditionSegments(this.deps.store, libraryId, itemId, rendition.uri);
    const frames = await scanFrames(this.deps.store, initKey, segments.map((segment) => segment.key));
    const starts = chapterStarts(findCuts(frames), item.durationSec ?? frames.length / CHAPTER_FPS);
    const stamps = this.deps.chapters?.stamps ? await this.readStamps(libraryId, itemId, video, starts, item.durationSec ?? 0, workDir) : [];
    return starts.map((startSec, i) => {
      const stamp = stamps[i] ?? null;
      return {
        startSec,
        title: '',
        takenAt: stamp?.takenAt ?? null,
        datePrecision: stamp?.datePrecision ?? 'unknown',
        dateSource: stamp ? 'stamp' : null,
        event: null,
      };
    });
  }

  /**
   * The date stamped near the start of each chapter. A camcorder shows it for
   * the first few seconds of a recording, so a few frames there are read.
   */
  private async readStamps(libraryId: string, itemId: string, video: StoredVideo, starts: readonly number[], durationSec: number, workDir: string) {
    const reader = this.deps.chapters!.stamps!;
    const best = topRendition(video.renditions);
    if (!best || starts.length === 0) return [];
    const wanted = starts.flatMap((start, i) => {
      const end = starts[i + 1] ?? durationSec;
      return STAMP_OFFSETS_SEC.map((offset) => start + offset).filter((sec) => sec < end);
    });
    const frames = await this.framesAt(libraryId, itemId, best.uri, wanted, path.join(workDir, 'stamps'));
    const dates: Array<TakenDate | null> = starts.map(() => null);
    await mapConcurrent(starts.map((start, i) => ({ start, i })), 2, async ({ start, i }) => {
      const end = starts[i + 1] ?? durationSec;
      for (const frame of frames.filter((f) => f.sec >= start && f.sec < end)) {
        const date = parseStampDate(await reader.read(frame.file).catch(() => ''));
        if (date) {
          dates[i] = date;
          return;
        }
      }
    });
    return dates;
  }

  /** Replaces a video's poster and thumbnail with the frame at `sec`, from its best rendition. */
  private async renderPoster(libraryId: string, itemId: string, video: StoredVideo, sec: number, workDir: string): Promise<RgbImage> {
    const best = topRendition(video.renditions);
    if (!best) throw new Error('the video has no renditions');
    const [frame] = await this.framesAt(libraryId, itemId, best.uri, [sec], path.join(workDir, 'poster'), POSTER_LONG_SIDE);
    if (!frame) throw new Error(`no frame at ${sec}s`);
    const outDir = path.dirname(frame.file);
    await renderThumbFromPoster(frame.file, outDir);
    await this.deps.store.put(screenKey(libraryId, itemId), frame.file, { cacheControl: PICTURE_CACHE });
    await this.deps.store.put(thumbKey(libraryId, itemId), path.join(outDir, THUMB_NAME), { cacheControl: PICTURE_CACHE });
    return loadRgb(frame.file);
  }

  /** One moment per frame looked at, reaching halfway to the frames either side. */
  /** A small square picture of each face, from the photo or the frame it is best seen in. */
  private async saveFacePictures(libraryId: string, faces: readonly FoundFace[], ids: readonly string[], pictures: readonly Picture[], workDir: string) {
    await mapConcurrent(
      faces.map((face, index) => ({ face, id: ids[index]! })),
      4,
      async ({ face, id }) => {
        const picture = pictures.find((p) => p.sec === face.frameSec) ?? pictures[0];
        if (!picture) return;
        const file = path.join(workDir, `face-${id.slice(17)}.jpg`);
        await writeFile(file, await encodeJpeg(await cropFace(picture.image, face.box), 82));
        await this.deps.store.put(faceKey(libraryId, id), file, { cacheControl: PICTURE_CACHE, contentType: 'image/jpeg' });
      },
    );
  }

  private async saveMoments(libraryId: string, itemId: string, item: ItemDoc, frames: readonly Picture[], embeddings: readonly Float32Array[]) {
    if (item.kind !== 'video') return;
    const { db } = this.deps;
    const duration = item.durationSec ?? 0;
    const year = yearOfDate(item);
    const existing = await db.collection(paths.moments(libraryId)).where('itemId', '==', itemId).select().get();
    const writes = new Writes(db);
    const kept = new Set<string>();
    frames.forEach((frame, i) => {
      const sec = frame.sec ?? 0;
      const previous = i > 0 ? frames[i - 1]!.sec ?? 0 : 0;
      const next = i < frames.length - 1 ? frames[i + 1]!.sec ?? duration : duration;
      const id = `${itemId}-${i.toString(36)}`;
      kept.add(id);
      const moment: MomentDoc<unknown> = {
        itemId,
        startSec: Math.round(((previous + sec) / 2) * 10) / 10,
        endSec: Math.round(((sec + next) / 2) * 10) / 10,
        embedding: FieldValue.vector(Array.from(embeddings[i]!)),
        year,
      };
      if (i === 0) moment.startSec = 0;
      writes.set(db.doc(paths.moment(libraryId, id)), moment as FirebaseFirestore.DocumentData);
    });
    for (const doc of existing.docs) if (!kept.has(doc.id)) writes.delete(doc.ref);
    await writes.close();
  }

  private async transcribe(libraryId: string, itemId: string, video: StoredVideo, workDir: string): Promise<Transcript> {
    const transcriber = this.deps.transcriber!;
    if (!video.audioUri) return { language: null, text: '', segments: [] };
    const { initKey, segments } = await renditionSegments(this.deps.store, libraryId, itemId, video.audioUri);
    const audio = path.join(workDir, 'audio.mp4');
    await assembleSegments(this.deps.store, initKey, segments.map((s) => s.key), audio);
    const wav = path.join(workDir, 'audio.wav');
    await run(ffmpegPath(), ['-hide_banner', '-nostdin', '-y', '-loglevel', 'error', '-i', audio, '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', wav]);
    await rm(audio, { force: true });
    return transcriber.transcribe(wav);
  }

  /**
   * Writes what the steps found onto the item, works out its tags and flags
   * again, and counts it all. Done in a transaction, since people may be
   * editing the same item's tags at the time.
   */
  private async saveResults(
    libraryId: string,
    itemId: string,
    records: Partial<Record<AnalysisStep, { v: string; error?: string }>>,
    changes: Partial<ItemDoc>,
    embedding: Float32Array | null,
    quality: QualityFacts | null,
    forceDerive = false,
  ): Promise<void> {
    const { db } = this.deps;
    const rederive = forceDerive || Boolean(records.clip || records.quality || records.caption);
    const labels = rederive ? await this.loadLabels() : null;
    const storedEmbedding = rederive && !embedding ? await this.storedEmbedding(libraryId, itemId) : null;
    const { blocked } = await this.librarySettings(libraryId);
    const ref = db.doc(paths.item(libraryId, itemId));

    await db.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref);
      if (!snapshot.exists) return;
      const item = snapshot.data() as ItemDoc;
      const update: Record<string, unknown> = { ...changes };
      const analysisDelta = new AnalysisDelta();
      for (const [step, record] of Object.entries(records) as Array<[AnalysisStep, { v: string; error?: string }]>) {
        const stored: StepRecord<FieldValue> = { v: record.v, at: FieldValue.serverTimestamp(), ...(record.error ? { error: record.error } : {}) };
        update[`analysis.${step}`] = stored;
        analysisDelta.step(step, item.analysis?.[step], record);
      }

      const tagsDelta = new TagsDelta();
      if (labels) {
        const derived = deriveItem(labels, {
          embedding: embedding ?? storedEmbedding,
          quality: quality ?? item.quality ?? null,
          aiTags: changes.aiTags ?? item.aiTags,
          contentType: item.original.contentType,
          kind: item.kind,
          durationSec: item.durationSec,
        });
        const tags = effectiveTags(derived.autoTags, item.manualTags, item.removedTags, blocked);
        update.autoTags = derived.autoTags;
        update.tags = tags;
        update.flags = mergeFlags(item.flags, derived.flags, item.dismissedFlags);
        tagsDelta.item(item.tags ?? [], tags);
        if ((item.tags ?? []).join() !== tags.join()) {
          transaction.set(db.doc(paths.embedding(libraryId, itemId)), { tags }, { merge: true });
        }
      }

      if (Object.keys(update).length > 0) transaction.update(ref, update);
      tagsDelta.apply(db, libraryId, transaction);
      analysisDelta.apply(db, libraryId, transaction);
    });
  }

  private async storedEmbedding(libraryId: string, itemId: string): Promise<number[] | null> {
    const snapshot = await this.deps.db.doc(paths.embedding(libraryId, itemId)).get();
    return vectorOf(snapshot.get('embedding'));
  }

  /**
   * Works out tags and flags again for one item from what the analysis stored,
   * reading no media: for a change of vocabulary or thresholds.
   */
  async derive(libraryId: string, itemId: string): Promise<boolean> {
    const snapshot = await this.deps.db.doc(paths.item(libraryId, itemId)).get();
    if (!snapshot.exists) return false;
    await this.saveResults(libraryId, itemId, {}, {}, null, null, true);
    return true;
  }
}

/** Model files kept in the media bucket, under `models/`, so the cloud never depends on where they were published. */
export function storeModelFetcher(store: MediaStore): ModelFetcher {
  return async (key) => ((await store.size(key)) === null ? null : store.read(key));
}

/**
 * Analyses an item just added to the library. Never throws: the item is in
 * the library whatever happens here, and a step that failed is marked so for
 * `replay analyze --retry-failed`.
 */
export async function analyzeNewItem(analyzer: Analyzer, libraryId: string, itemId: string, log?: (line: string) => void): Promise<AnalyzeOutcome | null> {
  try {
    const outcome = await analyzer.analyze(libraryId, itemId);
    for (const { step, error } of outcome.failed) log?.(`${itemId}: ${step} could not be done: ${error}`);
    if (outcome.unassignedFaces.length > 0) {
      const { assigned } = await recognizeFaces(analyzer.deps.db, libraryId, itemId, outcome.unassignedFaces);
      if (assigned > 0) log?.(`${itemId}: recognised ${assigned} of ${outcome.unassignedFaces.length} faces`);
    }
    await markCleanupDirty(analyzer.deps.db, libraryId);
    return outcome;
  } catch (error) {
    log?.(`${itemId}: analysis failed: ${(error as Error)?.stack ?? error}`);
    return null;
  }
}

interface Media {
  /** The screen-sized picture: a photo's, or a video's poster. */
  screen: RgbImage;
  frames: Picture[];
  video: StoredVideo | null;
}

/** Flags that come from this item alone are replaced; those from comparing items are kept. Dismissed ones stay off. */
export function mergeFlags(current: readonly ItemFlag[] | undefined, own: readonly ItemFlag[], dismissed: readonly ItemFlag[] = []): ItemFlag[] {
  const kept = (current ?? []).filter((flag) => !JUNK_FLAGS.includes(flag));
  return [...new Set([...kept, ...own])].filter((flag) => !dismissed.includes(flag)).sort();
}

function storedAsFound(face: FaceDoc): FoundFace {
  return {
    box: face.box,
    landmarks: face.landmarks,
    embedding: Float32Array.from(vectorOf(face.embedding) ?? []),
    score: face.score,
    sharpness: face.sharpness,
    size: face.size,
    frameSec: face.frameSec,
    seenAt: face.seenAt ?? [],
    clusterable: face.clusterable,
  };
}