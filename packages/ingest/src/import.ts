import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  bucketOf,
  bucketYear,
  formatBytes,
  formatDuration,
  itemIdFromHash,
  type TakenDate,
} from '@replay/shared';
import {
  LIVE_MAX_SEC,
  SummaryDelta,
  analyzeNewItem,
  chooseDate,
  dateFromModified,
  hashFile,
  mapConcurrent,
  probeFile,
  processItem,
  readExifFacts,
  type Analyzer,
  type Catalog,
  type DeinterlaceMode,
  type MediaStore,
} from '@replay/pipeline';
import { REPO_ROOT } from './config.ts';
import { findLiveCandidates, planImport, scan, type PlannedItem, type ScannedFile } from './scan.ts';
import { ImportState } from './state.ts';
import { ImportStatus } from './status.ts';

export interface Reporter {
  log: (line: string) => void;
  /** Rewrites the current status line, for progress. */
  status: (line: string) => void;
  clear: () => void;
}

export interface ImportOptions {
  inputs: string[];
  /** Null only for a dry run that is not being compared against a library. */
  libraryId: string | null;
  /** Null for a dry run, which stops before anything is written. */
  store: MediaStore | null;
  /** Null when only writing to a folder. Nothing is recorded in that case. */
  catalog: Catalog | null;
  /** Finds faces and tags in each file as it is added. Null leaves that to `replay analyze`. */
  analyzer?: Analyzer | null;
  explicitDate: TakenDate | null;
  explicitEvent: string | null;
  useMetadataDate: boolean;
  deinterlace: DeinterlaceMode;
  aspect?: number;
  fast: boolean;
  force: boolean;
  dryRun: boolean;
  /** Photos processed at once. Videos go one at a time, since ffmpeg uses every core. */
  jobs: number;
  only: 'photos' | 'videos' | null;
  limit: number | null;
  /** Where what is learned about the files is remembered between runs. */
  stateFile?: string;
  /** Where the reports are written. */
  reportDir?: string;
  reporter: Reporter;
}

const count = (n: number) => n.toLocaleString('en-US');
const plural = (n: number, one: string, many = `${one}s`) => `${count(n)} ${n === 1 ? one : many}`;

/** Hashes every file not hashed before. This is the slow first pass over a large archive. */
async function hashAll(files: ScannedFile[], state: ImportState, reporter: Reporter): Promise<Map<ScannedFile, string>> {
  const hashes = new Map<ScannedFile, string>();
  const pending = files.filter((file) => {
    const known = state.get(file, 'hash');
    if (known) hashes.set(file, known);
    return !known;
  });
  const totalBytes = pending.reduce((sum, file) => sum + file.bytes, 0);
  let done = 0;
  let doneBytes = 0;
  await mapConcurrent(pending, 4, async (file) => {
    try {
      const hash = await hashFile(file.path);
      hashes.set(file, hash);
      state.set(file, 'hash', hash);
    } catch (error) {
      reporter.log(`${file.path}: could not be read, skipped (${(error as Error).message})`);
    }
    done += 1;
    doneBytes += file.bytes;
    reporter.status(`Reading files: ${count(done)} of ${count(pending.length)} (${formatBytes(doneBytes)} of ${formatBytes(totalBytes)})`);
    if (done % 2000 === 0) await state.save();
  });
  await state.save();
  reporter.clear();
  return hashes;
}

/** A video's length and date, read once and remembered. Null length means it could not be read. */
async function videoFacts(file: ScannedFile, state: ImportState): Promise<{ durationSec: number | null; date: TakenDate | null }> {
  const durationSec = state.get(file, 'durationSec');
  if (durationSec !== undefined) return { durationSec, date: state.get(file, 'date') ?? null };
  try {
    const source = await probeFile(file.path);
    state.set(file, 'durationSec', source.durationSec);
    state.set(file, 'date', source.metadataDate);
    return { durationSec: source.durationSec, date: source.metadataDate };
  } catch {
    state.set(file, 'durationSec', null);
    state.set(file, 'date', null);
    return { durationSec: null, date: null };
  }
}

/** Keeps the name-matched pairs whose clip really is a few seconds long. */
async function confirmLivePairs(
  candidates: Map<ScannedFile, ScannedFile>,
  state: ImportState,
  reporter: Reporter,
): Promise<Map<ScannedFile, ScannedFile>> {
  const pairs = new Map<ScannedFile, ScannedFile>();
  let done = 0;
  await mapConcurrent([...candidates], 8, async ([still, clip]) => {
    const { durationSec } = await videoFacts(clip, state);
    if (durationSec !== null && durationSec <= LIVE_MAX_SEC) pairs.set(still, clip);
    reporter.status(`Looking for Live Photos: ${count(++done)} of ${count(candidates.size)}`);
    if (done % 1000 === 0) await state.save();
  });
  await state.save();
  reporter.clear();
  return pairs;
}

interface DryRunTally {
  fromFile: number;
  fromFolder: number;
  /** Dated by when the file was last changed, there being nothing better. */
  fromModified: number;
  overruled: number;
  /** Files dated from their folder or name rather than from themselves, for checking by eye. */
  datedByFolder: { path: string; date: string | null; insteadOf?: string | null }[];
  undated: string[];
  unreadableVideos: string[];
  videoSeconds: number;
  byYear: Map<string, { photos: number; videos: number }>;
  events: Map<string, number>;
}

/**
 * When the file was last changed, offered only to sharpen a year or month that
 * the folder already gives. With no folder date to check it against it could
 * as easily be the day the file was copied, so such files stay undated.
 */
const modifiedDate = (item: PlannedItem): TakenDate | null =>
  item.hints.date ? dateFromModified(item.file.mtimeMs, 'local') : null;

async function analyse(items: PlannedItem[], options: ImportOptions, state: ImportState): Promise<DryRunTally> {
  const { reporter } = options;
  const tally: DryRunTally = {
    fromFile: 0, fromFolder: 0, fromModified: 0, overruled: 0, datedByFolder: [], undated: [], unreadableVideos: [], videoSeconds: 0,
    byYear: new Map(), events: new Map(),
  };
  let done = 0;
  await mapConcurrent(items, 8, async (item) => {
    let fromFile: TakenDate | null;
    let fromCamera = false;
    if (item.file.kind === 'photo') {
      const known = state.get(item.file, 'date');
      const knownCamera = state.get(item.file, 'fromCamera');
      if (known !== undefined && knownCamera !== undefined) {
        [fromFile, fromCamera] = [known, knownCamera];
      } else {
        ({ date: fromFile, fromCamera } = await readExifFacts(item.file.path));
        state.set(item.file, 'date', fromFile);
        state.set(item.file, 'fromCamera', fromCamera);
      }
    } else {
      const facts = await videoFacts(item.file, state);
      if (facts.durationSec === null) tally.unreadableVideos.push(item.file.path);
      else tally.videoSeconds += facts.durationSec;
      fromFile = options.useMetadataDate ? facts.date : null;
    }
    const choice = chooseDate({
      explicit: options.explicitDate,
      fromFile,
      fromCamera,
      hint: item.hints.date,
      fallback: modifiedDate(item),
    });
    if (choice.source === 'file') tally.fromFile += 1;
    else if (choice.source === 'hint') tally.fromFolder += 1;
    else if (choice.source === 'modified') tally.fromModified += 1;
    else if (choice.source === 'none') tally.undated.push(item.file.path);
    if (choice.overruled) tally.overruled += 1;
    if (choice.source === 'hint' || choice.source === 'modified') {
      tally.datedByFolder.push({
        path: item.file.path,
        date: choice.date.takenAt,
        ...(choice.overruled ? { insteadOf: fromFile?.takenAt ?? null } : {}),
      });
    }

    const year = bucketYear(bucketOf(choice.date));
    const label = year === null ? 'Undated' : String(year);
    const row = tally.byYear.get(label) ?? { photos: 0, videos: 0 };
    if (item.file.kind === 'photo') row.photos += 1;
    else row.videos += 1;
    tally.byYear.set(label, row);

    const event = options.explicitEvent ?? item.hints.event;
    if (event) tally.events.set(event, (tally.events.get(event) ?? 0) + 1);

    reporter.status(`Reading dates: ${count(++done)} of ${count(items.length)}`);
    if (done % 2000 === 0) await state.save();
  });
  await state.save();
  reporter.clear();
  tally.undated.sort();
  tally.datedByFolder.sort((a, b) => a.path.localeCompare(b.path));
  return tally;
}

/** Imports photos and videos from folders on this machine. Returns the process exit code. */
export async function runImport(options: ImportOptions): Promise<number> {
  const { reporter, catalog, store, libraryId } = options;
  const log = reporter.log;
  const state = await ImportState.open(options.stateFile);

  reporter.status('Looking through the folders');
  const scanned = await scan(options.inputs);
  reporter.clear();
  if (scanned.files.length === 0) throw new Error('No photos or videos found.');

  const hashes = await hashAll(scanned.files, state, reporter);
  const livePairs = await confirmLivePairs(findLiveCandidates(scanned.files), state, reporter);
  const plan = planImport(scanned.files, hashes, livePairs);

  const existing = catalog && libraryId ? await catalog.itemIds(libraryId) : new Set<string>();
  let wanted = plan.items.filter((item) => options.only === null || item.file.kind === (options.only === 'photos' ? 'photo' : 'video'));
  const alreadyThere = wanted.filter((item) => existing.has(itemIdFromHash(item.hash))).length;
  if (!options.force) wanted = wanted.filter((item) => !existing.has(itemIdFromHash(item.hash)));
  if (options.limit !== null) wanted = wanted.slice(0, options.limit);

  const photos = scanned.files.filter((file) => file.kind === 'photo').length;
  const otherCount = [...scanned.other.values()].reduce((sum, n) => sum + n, 0);
  const otherKinds = [...scanned.other].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([ext, n]) => `.${ext} ${count(n)}`).join(', ');
  log(`Found ${plural(photos, 'photo')} and ${plural(scanned.files.length - photos, 'video')}.`);
  if (otherCount > 0) log(`  Left alone: ${plural(otherCount, 'other file')} (${otherKinds}).`);
  if (scanned.empty.length > 0) log(`  Left alone: ${plural(scanned.empty.length, 'empty file')}.`);
  log(`  Live Photos: ${count(plan.liveClips)}. Their clips travel with the photo rather than as videos of their own.`);
  log(`  Duplicates: ${plural(plan.duplicateFiles, 'extra copy', 'extra copies')} (${formatBytes(plan.duplicateBytes)}). The copy in an event folder is the one kept.`);
  if (libraryId && catalog) log(`  Already in the library: ${count(alreadyThere)}.`);

  const toImport = {
    photos: wanted.filter((item) => item.file.kind === 'photo').length,
    videos: wanted.filter((item) => item.file.kind === 'video').length,
    bytes: wanted.reduce((sum, item) => sum + item.file.bytes + (item.live?.bytes ?? 0), 0),
  };
  log(`To import: ${plural(toImport.photos, 'photo')} and ${plural(toImport.videos, 'video')}, ${formatBytes(toImport.bytes)} of originals.`);

  if (options.dryRun) {
    const tally = await analyse(wanted, options, state);
    log(`  Video to encode: ${formatDuration(tally.videoSeconds)} (hours:minutes:seconds).`);
    log(`  Dates: ${count(tally.fromFile)} from the file itself, ${count(tally.fromFolder)} from the folder or file name, ${count(tally.undated.length)} undated.`);
    if (tally.fromModified > 0) {
      log(`    ${count(tally.fromModified)} more have no date inside them and take the day from when the file was last changed, where that falls within the folder's year or month.`);
    }
    if (tally.overruled > 0) {
      log(`    For ${count(tally.overruled)} of those, the folder's date was used over a later one in the file, which is the day it was scanned, transferred or re-encoded.`);
    }
    if (tally.unreadableVideos.length > 0) log(`  Videos that could not be read and will fail: ${count(tally.unreadableVideos.length)}.`);
    log(`  Events: ${count(tally.events.size)}.`);
    log('');
    log('  Year       Photos   Videos');
    for (const [year, row] of [...tally.byYear].sort(([a], [b]) => a.localeCompare(b))) {
      log(`  ${year.padEnd(8)} ${count(row.photos).padStart(8)} ${count(row.videos).padStart(8)}`);
    }
    const reportFile = path.join(options.reportDir ?? path.join(REPO_ROOT, '.replay-tmp'), 'import-report.json');
    await mkdir(path.dirname(reportFile), { recursive: true });
    await writeFile(
      reportFile,
      JSON.stringify(
        {
          undated: tally.undated,
          datedByFolder: tally.datedByFolder,
          unreadableVideos: tally.unreadableVideos,
          empty: scanned.empty,
          events: Object.fromEntries([...tally.events].sort((a, b) => b[1] - a[1])),
          duplicates: plan.items.filter((item) => item.duplicates.length > 0).map((item) => ({ kept: item.file.path, leftOut: item.duplicates.map((file) => file.path) })),
        },
        null,
        1,
      ),
    );
    log('');
    log(`The full lists (undated files, files dated by their folder, duplicates, events) are in ${path.relative(process.cwd(), reportFile)}.`);
    log('Nothing was changed. Run again without --dry-run to import.');
    return 0;
  }

  if (!store || !libraryId) throw new Error('importing needs a library and somewhere to store files');

  const delta = new SummaryDelta();
  const failures: Array<{ file: string; message: string }> = [];
  const totals = { done: 0, added: 0, bytes: 0 };
  let stopping = false;
  let lastFlush = Date.now();
  const progress = new Map<string, string>();

  const showProgress = () => {
    const active = [...progress.values()].slice(0, 2).join(' | ');
    reporter.status(`${count(totals.done)} of ${count(wanted.length)} (${formatBytes(totals.bytes)})${active ? `  ${active}` : ''}`);
  };

  // Temporary: tells the import page in the web app how this run is getting on.
  const sizeOf = (item: PlannedItem) => item.file.bytes + (item.live?.bytes ?? 0);
  const footage = new Map<PlannedItem, number>();
  let status: ImportStatus | null = null;
  // Off for a second import run beside the first, which keeps the page.
  if (catalog && process.env.REPLAY_IMPORT_STATUS !== 'off') {
    for (const item of wanted) {
      if (item.file.kind === 'video') footage.set(item, (await videoFacts(item.file, state)).durationSec ?? 0);
    }
    await state.save();
    status = new ImportStatus(
      catalog.db,
      libraryId,
      {
        photos: toImport.photos,
        photoBytes: wanted.reduce((sum, item) => sum + (item.file.kind === 'photo' ? sizeOf(item) : 0), 0),
        videos: toImport.videos,
        videoSec: [...footage.values()].reduce((sum, seconds) => sum + seconds, 0),
      },
      () => [...progress.values()],
    );
    await status.start();
  }

  // So that an import running in the background can be asked to stop: kill -INT, or plain kill, this number.
  const pidFile = path.join(options.reportDir ?? path.join(REPO_ROOT, '.replay-tmp'), 'import.pid');
  await mkdir(path.dirname(pidFile), { recursive: true });
  await writeFile(pidFile, `${process.pid}\n`);

  const onSignal = () => {
    if (stopping) process.exit(130);
    stopping = true;
    reporter.log('Stopping after the files in progress. Press Ctrl-C again to stop at once.');
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);

  const importOne = async (item: PlannedItem) => {
    if (stopping) return;
    const name = item.file.name;
    let addedLine: string | null = null;
    let finished = false;
    try {
      const result = await processItem(
        {
          libraryId,
          kind: item.file.kind,
          fileName: name,
          bytes: item.file.bytes,
          sourceHash: item.hash,
          input: item.file.path,
          live: item.live ? { input: item.live.path, fileName: item.live.name, bytes: item.live.bytes } : null,
          event: options.explicitEvent ?? item.hints.event,
          dates: { explicit: options.explicitDate, hint: item.hints.date, fallback: modifiedDate(item) },
          uploadedBy: null,
          video: {
            deinterlace: options.deinterlace,
            aspect: options.aspect,
            fast: options.fast,
            useMetadataDate: options.useMetadataDate,
          },
        },
        {
          store,
          placeOriginal: (key, meta) => store.put(key, item.file.path, meta),
          placeLiveOriginal: item.live ? (key, meta) => store.put(key, item.live!.path, meta) : undefined,
          status: (text) => {
            // When one of a file's uploads fails, the others can still report in after the file is given up on.
            if (finished) return;
            progress.set(item.file.path, `${name}: ${text}`);
            showProgress();
          },
        },
      );
      const outcome = catalog ? await catalog.saveItem(libraryId, result.itemId, result.item, delta) : 'created';
      if (catalog && options.analyzer) {
        progress.set(item.file.path, `${name}: looking for faces and tags`);
        showProgress();
        await analyzeNewItem(options.analyzer, libraryId, result.itemId, log);
      }
      totals.added += 1;
      addedLine = `${name} (${result.summary})`;
      // Videos are few and slow, so each gets a line. Photos would scroll past by the thousand.
      if (item.file.kind === 'video' || wanted.length <= 20) {
        log(`${name}: ${outcome === 'replaced' ? 'processed again' : 'added'} as ${result.itemId} (${result.summary})`);
      }
    } catch (error) {
      const message = (error as Error).message.split('\n')[0] ?? 'failed';
      failures.push({ file: item.file.path, message });
      log(`${item.file.path}: failed, ${message}`);
      status?.failed(item.file.path.split(path.sep).slice(-3).join('/'), message);
    } finally {
      finished = true;
      progress.delete(item.file.path);
      totals.done += 1;
      totals.bytes += item.file.bytes;
      if (item.file.kind === 'photo') status?.photoDone(sizeOf(item));
      else status?.videoDone(footage.get(item) ?? 0, addedLine);
      showProgress();
      // Counts are written every so often rather than per file, so the apps can follow along.
      if (catalog && Date.now() - lastFlush > 30_000) {
        lastFlush = Date.now();
        await catalog.flush(libraryId, delta).catch(() => {});
      }
    }
  };

  const photoItems = wanted.filter((item) => item.file.kind === 'photo');
  const videoItems = wanted.filter((item) => item.file.kind === 'video');
  try {
    await Promise.all([mapConcurrent(photoItems, options.jobs, importOne), mapConcurrent(videoItems, 1, importOne)]);
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    reporter.clear();
    try {
      if (catalog) {
        // A recount from the items themselves, so the totals are right even after an interrupted run.
        reporter.status('Updating the library totals');
        await catalog.flush(libraryId, delta).catch(() => {});
        const summary = await catalog.rebuildSummaries(libraryId);
        reporter.clear();
        log(`The library now holds ${plural(summary.items, 'item')} across ${plural(summary.events, 'event')}.`);
      }
    } finally {
      await status?.finish(stopping ? 'stopped' : 'finished');
      await rm(pidFile, { force: true });
    }
  }

  log(`${count(totals.added)} added to ${store.label}, ${count(failures.length)} failed${stopping ? ', stopped early' : ''}.`);
  if (failures.length > 0) {
    const failureFile = path.join(options.reportDir ?? path.join(REPO_ROOT, '.replay-tmp'), 'import-failures.json');
    await mkdir(path.dirname(failureFile), { recursive: true });
    await writeFile(failureFile, JSON.stringify(failures, null, 1));
    log(`The files that failed are listed in ${path.relative(process.cwd(), failureFile)}. Running the import again retries them.`);
  }
  return failures.length > 0 || stopping ? 1 : 0;
}
