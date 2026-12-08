import os from 'node:os';
import type { Firestore } from 'firebase-admin/firestore';
import { CAPTION_COST_USD, PIXEL_STEPS, formatDuration, paths, type AnalysisStep, type ItemDoc } from '@replay/shared';
import {
  Analyzer,
  geminiCaptioner,
  indexTranscripts,
  mapConcurrent,
  reclusterLibrary,
  rejudgeFaces,
  reviewLibrary,
  storeModelFetcher,
  type MediaStore,
  type Transcriber,
} from '@replay/pipeline';
import { MODELS, Vision, ensureModel, modelKey, ortDotProducts } from '@replay/vision';
import { firebaseConfig } from './config.ts';
import type { Reporter } from './import.ts';
import { macStampReader } from './ocr.ts';
import { whisperTranscriber } from './whisper.ts';

export interface AnalyzeCommandOptions {
  db: Firestore;
  store: MediaStore;
  libraryId: string;
  only: AnalysisStep[] | null;
  kind: 'photo' | 'video' | null;
  retryFailed: boolean;
  force: boolean;
  /** Work out tags and flags again from what is stored, reading no media. */
  derive: boolean;
  dryRun: boolean;
  /** Group the faces into people once the faces are found. */
  cluster: boolean;
  limit: number | null;
  jobs: number;
  reporter: Reporter;
}

const count = (n: number) => n.toLocaleString('en-US');

/** Rough seconds of work per item, for the estimate before a run. */
const SECONDS_PER_PHOTO = 0.35;
const SECONDS_PER_VIDEO_FRAME = 0.12;

/**
 * The analyzer for this Mac: models from the cache or the bucket, Whisper when
 * it is installed, chapters for long tapes with their date stamps read by
 * macOS, and Gemini for libraries whose owner turned captions on.
 */
export function openAnalyzer(db: Firestore, store: MediaStore, reporter: Reporter): Analyzer {
  const vision = new Vision({ fetchModel: storeModelFetcher(store) });
  const transcriber: Transcriber | null = whisperTranscriber();
  const { projectId, emulator } = firebaseConfig();
  const captioner = emulator
    ? null
    : geminiCaptioner({ project: projectId, location: process.env.REPLAY_VERTEX_LOCATION || undefined, model: process.env.REPLAY_CAPTION_MODEL || undefined });
  return new Analyzer({ db, store, vision, transcriber, captioner, chapters: { stamps: macStampReader() }, log: reporter.log });
}

export async function runAnalyze(options: AnalyzeCommandOptions): Promise<number> {
  const { db, store, libraryId, reporter } = options;
  const log = reporter.log;
  const analyzer = openAnalyzer(db, store, reporter);

  reporter.status('Reading the library');
  const items: Array<{ id: string; item: ItemDoc }> = [];
  const stream = db
    .collection(paths.items(libraryId))
    .select('kind', 'analysis', 'status', 'durationSec')
    .stream() as AsyncIterable<FirebaseFirestore.QueryDocumentSnapshot>;
  for await (const doc of stream) {
    const item = doc.data() as ItemDoc;
    if (item.status !== 'ready') continue;
    if (options.kind && item.kind !== options.kind) continue;
    items.push({ id: doc.id, item });
  }
  reporter.clear();

  if (options.derive) {
    const derivable = items.filter(({ item }) => item.analysis?.clip && !item.analysis.clip.error);
    log(`Working out tags and flags again for ${count(derivable.length)} items, from what is stored.`);
    if (options.dryRun) return 0;
    let done = 0;
    await mapConcurrent(derivable, 16, async ({ id }) => {
      await analyzer.derive(libraryId, id);
      reporter.status(`${count(++done)} of ${count(derivable.length)}`);
    });
    reporter.clear();
    const indexed = await indexTranscripts(db, libraryId);
    if (indexed > 0) log(`Made ${count(indexed)} transcripts searchable.`);
    reporter.status('Deciding which faces are good enough to group');
    const rejudged = await rejudgeFaces(db, libraryId);
    reporter.clear();
    if (rejudged > 0) {
      log(`${count(rejudged)} faces were judged differently for grouping.`);
      if (options.cluster) await runCluster(db, libraryId, reporter);
      else log('Run "pnpm replay faces cluster" to group them into people again.');
    }
    log('Done.');
    return 0;
  }

  const planned: Array<{ id: string; item: ItemDoc; steps: AnalysisStep[] }> = [];
  for (const { id, item } of items) {
    const steps = await analyzer.plan(libraryId, item, { only: options.only ?? undefined, retryFailed: options.retryFailed, force: options.force });
    if (steps.length > 0) planned.push({ id, item, steps });
  }
  const work = options.limit === null ? planned : planned.slice(0, options.limit);

  const byStep = new Map<AnalysisStep, number>();
  for (const { steps } of work) for (const step of steps) byStep.set(step, (byStep.get(step) ?? 0) + 1);
  const photos = work.filter((w) => w.item.kind === 'photo');
  const videos = work.filter((w) => w.item.kind === 'video');
  const videoSec = videos.reduce((sum, w) => sum + (w.item.durationSec ?? 0), 0);
  const estimate = photos.length * SECONDS_PER_PHOTO + (videoSec / 10) * SECONDS_PER_VIDEO_FRAME + videos.length * 3;
  log(`${count(items.length)} items; ${count(work.length)} need analysis (${count(photos.length)} photos, ${count(videos.length)} videos).`);
  for (const step of PIXEL_STEPS) if (byStep.has(step)) log(`  ${step.padEnd(11)} ${count(byStep.get(step)!)}`);
  const captions = byStep.get('caption') ?? 0;
  if (captions > 0) log(`Gemini captions for ${count(captions)} items cost about $${(captions * CAPTION_COST_USD).toFixed(2)} at list prices.`);
  else if (!(await analyzer.versions(libraryId)).caption) log('Cloud captions are off for this library. Its owner can turn them on under Manage the library.');
  if (work.length === 0) return 0;
  log(`About ${formatDuration(estimate)} (hours:minutes:seconds) on this Mac.`);
  if (options.dryRun) {
    log('Nothing was changed. Run again without --dry-run to analyse.');
    return 0;
  }

  let stopping = false;
  const onSignal = () => {
    if (stopping) process.exit(130);
    stopping = true;
    log('Stopping after the items in progress. Running again carries on from there.');
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);

  const totals = { done: 0, failed: 0 };
  const failures = new Map<string, number>();
  const started = Date.now();
  const one = async ({ id, item }: (typeof work)[number]) => {
    if (stopping) return;
    try {
      const outcome = await analyzer.analyze(libraryId, id, { only: options.only ?? undefined, retryFailed: options.retryFailed, force: options.force });
      for (const { step, error } of outcome.failed) {
        totals.failed += 1;
        failures.set(`${step}: ${error}`, (failures.get(`${step}: ${error}`) ?? 0) + 1);
        if (failures.get(`${step}: ${error}`) === 1) log(`${id} (${item.kind}): ${step} failed: ${error}`);
      }
    } catch (error) {
      totals.failed += 1;
      log(`${id}: ${(error as Error).message}`);
    }
    totals.done += 1;
    const rate = totals.done / ((Date.now() - started) / 1000);
    const left = (work.length - totals.done) / Math.max(rate, 0.001);
    reporter.status(`${count(totals.done)} of ${count(work.length)}, ${rate.toFixed(1)} a second, about ${formatDuration(left)} left`);
  };
  try {
    await Promise.all([mapConcurrent(photos, options.jobs, one), mapConcurrent(videos, 1, one)]);
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    reporter.clear();
    await analyzer.deps.vision.release();
  }
  log(`Analysed ${count(totals.done)} items${stopping ? ', stopped early' : ''}. ${count(totals.failed)} steps failed.`);
  for (const [reason, n] of [...failures].sort((a, b) => b[1] - a[1]).slice(0, 10)) log(`  ${count(n)}  ${reason}`);
  if (totals.failed > 0) log('Steps that failed are not tried again until asked: add --retry-failed.');
  if (stopping) return 1;
  if (byStep.has('faces')) {
    if (options.cluster) await runCluster(db, libraryId, reporter);
    else log('Faces were found. Run "pnpm replay faces cluster" to group them into people.');
  }
  if (totals.done > 0 && options.cluster) await runReview(db, libraryId, reporter);
  return 0;
}

/** Works out the cleanup queues again: duplicates, and dates the faces disagree with. */
export async function runReview(db: Firestore, libraryId: string, reporter: Reporter): Promise<number> {
  reporter.status('Looking for duplicates and wrong dates');
  const result = await reviewLibrary(db, libraryId, { log: (line) => reporter.status(`Looking for duplicates and wrong dates: ${line}`) });
  reporter.clear();
  reporter.log(
    `Reviewed ${count(result.items)} items in ${formatDuration(result.seconds)}: ${count(result.duplicates)} groups of duplicates, ` +
      `${count(result.dates)} dates to check, ${count(result.changed)} items changed.`,
  );
  return 0;
}

/** Groups every face in the library into people again. */
export async function runCluster(db: Firestore, libraryId: string, reporter: Reporter): Promise<number> {
  reporter.status('Grouping faces into people');
  const result = await reclusterLibrary(db, libraryId, {
    similarity: await ortDotProducts(),
    log: (line) => reporter.status(`Grouping faces into people: ${line}`),
  });
  reporter.clear();
  reporter.log(
    `Grouped ${count(result.faces)} faces into ${count(result.people)} people in ${formatDuration(result.seconds)}: ` +
      `${count(result.changed)} faces moved, ${count(result.created)} new groups, ${count(result.removed)} empty groups removed, ` +
      `${count(result.merges)} pairs that may be one person.`,
  );
  return 0;
}

/** Copies the model files into the bucket, where the cloud processor reads them. */
export async function pushModels(store: MediaStore, reporter: Reporter): Promise<number> {
  for (const model of Object.values(MODELS)) {
    const key = modelKey(model);
    if ((await store.size(key)) === model.bytes) {
      reporter.log(`${model.file}: already there`);
      continue;
    }
    reporter.status(`${model.file}: fetching`);
    const file = await ensureModel(model);
    reporter.status(`${model.file}: uploading`);
    await store.put(key, file, { cacheControl: 'private, max-age=31536000, immutable', contentType: 'application/octet-stream' });
    reporter.clear();
    reporter.log(`${model.file}: uploaded (${(model.bytes / 1e6).toFixed(0)} MB)`);
  }
  return 0;
}

/** onnxruntime already spreads each model across cores, so a few items at once is enough. */
export const defaultJobs = () => Math.max(1, Math.min(4, Math.floor(os.availableParallelism() / 4)));
