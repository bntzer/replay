import path from 'node:path';
import { parseArgs } from 'node:util';
import {
  ITEM_ID_PATTERN,
  LIBRARY_ID_PATTERN,
  PIXEL_STEPS,
  formatBytes,
  parseDateInput,
  paths,
  type AnalysisStep,
  type Role,
  type UploadDoc,
} from '@replay/shared';
import {
  LocalStore,
  R2Store,
  grantRole,
  parseAspect,
  processUpload,
  removeItemObjects,
  type DeinterlaceMode,
} from '@replay/pipeline';
import { loadEnvFile, r2Config } from './config.ts';
import { findAccount, openFirebase } from './firebase.ts';
import { defaultJobs, openAnalyzer, pushModels, runAnalyze, runCluster, runReview } from './analyze.ts';
import { runImport, type Reporter } from './import.ts';

const USAGE = `Replay

Usage:
  pnpm replay create-library <name> --owner <email>
  pnpm replay libraries
  pnpm replay set-role <email> --library <id> --role <owner|admin|member>
  pnpm replay import <file-or-folder>... --library <id> [options]
  pnpm replay remove <itemId> --library <id>
  pnpm replay process-uploads --library <id>
  pnpm replay rebuild-summary --library <id>
  pnpm replay analyze --library <id> [options]
  pnpm replay faces cluster --library <id>
  pnpm replay review --library <id>
  pnpm replay models push

Analyze options (finds faces and tags; each item remembers what it has had,
so running again only does what is new, or what a changed model needs):
  --dry-run              Say how much there is to do, then stop.
  --step <a,b>           Only these: faces, clip, quality, moments, poster, transcript, caption.
  --only <kind>          photos or videos.
  --retry-failed         Try again the steps that failed last time.
  --force                Run the steps again even where they are done.
  --derive               Work out tags, flags and which faces can be grouped again, from what
                         is stored. Reads no media.
  --limit <n>            Stop after this many items.
  --jobs <n>             Photos analysed at once.
  --no-cluster           Leave grouping faces into people, and finding duplicates and wrong dates,
                         for "pnpm replay faces cluster" and "pnpm replay review".

Captions come from Gemini on Vertex AI, only for a library whose owner turned them
on, and the dry run gives their cost first. The service account needs the Vertex AI
User role. REPLAY_VERTEX_LOCATION and REPLAY_CAPTION_MODEL choose the region and model.

Import options:
  --dry-run              Report what would be imported (counts, duplicates, undated files), then stop.
  --date <date>          The date for every file given: YYYY, YYYY-MM, YYYY-MM-DD or a decade such as 1990s.
  --event <name>         The event for every file given. Otherwise taken from the folder name.
  --no-metadata-date     Ignore the date stored in video files. Use for tape transfers, whose
                         files carry the day they were digitised.
  --deinterlace <mode>   auto (default), on or off.
  --aspect <ratio>       Force the picture shape of videos, for example 4:3 or 16:9.
  --fast                 Hardware video encoding. Several times faster, somewhat larger files.
  --force                Process again files that are already in the library.
  --only <kind>          photos or videos.
  --limit <n>            Stop after this many files.
  --jobs <n>             Photos processed at once (default 4).
  --no-analyze           Leave finding faces and tags for "pnpm replay analyze".
  --out <folder>         Write into a folder instead of uploading. Nothing is recorded,
                         unless FIRESTORE_EMULATOR_HOST points at the local emulator.

Running the import again carries on where it stopped: files already in the library are skipped.
`;

class UsageError extends Error {}

/** Paths are typed relative to where the command was run, which pnpm reports in INIT_CWD. */
const fromInvocationDir = (value: string) => path.resolve(process.env.INIT_CWD ?? process.cwd(), value);

function createReporter(): Reporter {
  const interactive = process.stderr.isTTY;
  let statusShown = false;
  const clear = () => {
    if (statusShown) process.stderr.write('\r\x1b[K');
    statusShown = false;
  };
  return {
    log: (line: string) => {
      clear();
      console.log(line);
    },
    status: (line: string) => {
      if (!interactive) return;
      process.stderr.write(`\r\x1b[K${line.slice(0, (process.stderr.columns ?? 80) - 1)}`);
      statusShown = true;
    },
    clear,
  };
}

function libraryOption(value: string | undefined): string {
  if (!value) throw new UsageError('Say which library with --library <id>. "pnpm replay libraries" lists them.');
  if (!LIBRARY_ID_PATTERN.test(value)) throw new UsageError(`"${value}" is not a library ID.`);
  return value;
}

async function requireLibrary(libraryId: string) {
  const firebase = openFirebase();
  const library = await firebase.catalog.getLibrary(libraryId);
  if (!library) throw new Error(`There is no library ${libraryId}. "pnpm replay libraries" lists them.`);
  return { ...firebase, library };
}

async function createLibraryCommand(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { owner: { type: 'string' }, id: { type: 'string' } },
  });
  const name = positionals.join(' ').trim();
  if (!name || !values.owner) throw new UsageError('Usage: pnpm replay create-library <name> --owner <email>');
  if (values.id !== undefined && !LIBRARY_ID_PATTERN.test(values.id)) throw new UsageError(`"${values.id}" is not a usable library ID.`);

  const { auth, db, catalog } = openFirebase();
  const owner = await findAccount(auth, values.owner);
  const libraryId = await catalog.createLibrary(name, owner.uid, values.id);
  await grantRole(auth, db, libraryId, owner.uid, 'owner');
  console.log(`Created "${name}" as library ${libraryId}, owned by ${values.owner}.`);
  console.log('They need to sign out and back in to see it.');
  return 0;
}

async function librariesCommand(): Promise<number> {
  const libraries = await openFirebase().catalog.listLibraries();
  if (libraries.length === 0) console.log('No libraries yet. Create one with "pnpm replay create-library".');
  for (const { id, library } of libraries) {
    console.log(
      `${id}  ${library.name}  (${library.photoCount.toLocaleString('en-US')} photos, ` +
        `${library.videoCount.toLocaleString('en-US')} videos, ${formatBytes(library.originalBytes)} of originals)`,
    );
  }
  return 0;
}

async function setRoleCommand(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { library: { type: 'string' }, role: { type: 'string' } },
  });
  const [email] = positionals;
  const role = values.role as Role | undefined;
  if (!email || positionals.length !== 1 || !role || !['owner', 'admin', 'member'].includes(role)) {
    throw new UsageError('Usage: pnpm replay set-role <email> --library <id> --role <owner|admin|member>');
  }
  const libraryId = libraryOption(values.library);
  const { auth, db, library } = await requireLibrary(libraryId);
  const account = await findAccount(auth, email);
  await grantRole(auth, db, libraryId, account.uid, role);
  console.log(`${email} is now ${role === 'member' ? 'a member' : `an ${role}`} of "${library.name}". They need to sign out and back in for it to take effect.`);
  return 0;
}

async function importCommand(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      library: { type: 'string' },
      date: { type: 'string' },
      event: { type: 'string' },
      'no-metadata-date': { type: 'boolean', default: false },
      deinterlace: { type: 'string', default: 'auto' },
      aspect: { type: 'string' },
      fast: { type: 'boolean', default: false },
      force: { type: 'boolean', default: false },
      'dry-run': { type: 'boolean', default: false },
      only: { type: 'string' },
      limit: { type: 'string' },
      jobs: { type: 'string', default: '4' },
      out: { type: 'string' },
      'no-analyze': { type: 'boolean', default: false },
    },
  });

  if (positionals.length === 0) throw new UsageError('Give at least one file or folder to import.');
  if (!['auto', 'on', 'off'].includes(values.deinterlace)) throw new UsageError('--deinterlace must be auto, on or off.');
  if (values.only !== undefined && values.only !== 'photos' && values.only !== 'videos') {
    throw new UsageError('--only must be photos or videos.');
  }
  const explicitDate = values.date === undefined ? null : parseDateInput(values.date);
  if (values.date !== undefined && !explicitDate) {
    throw new UsageError(`"${values.date}" is not a date. Use YYYY, YYYY-MM, YYYY-MM-DD or a decade such as 1990s.`);
  }
  const aspect = values.aspect === undefined ? undefined : parseAspect(values.aspect);
  const limit = values.limit === undefined ? null : Number(values.limit);
  if (limit !== null && (!Number.isInteger(limit) || limit < 1)) throw new UsageError('--limit must be a whole number.');
  const jobs = Number(values.jobs);
  if (!Number.isInteger(jobs) || jobs < 1 || jobs > 16) throw new UsageError('--jobs must be between 1 and 16.');

  const dryRun = values['dry-run'];
  // A folder of output is never recorded in the real library, only in the local emulator.
  const records = values.out ? Boolean(process.env.FIRESTORE_EMULATOR_HOST) : true;
  // A dry run without a library still reports on the folders; it just cannot say what is already there.
  const libraryId = values.library === undefined && dryRun ? null : libraryOption(values.library);
  const catalog = libraryId && records ? (await requireLibrary(libraryId)).catalog : null;
  const store = dryRun ? null : values.out ? new LocalStore(fromInvocationDir(values.out)) : realStore();
  const reporter = createReporter();
  const analyzer = catalog && store && !values['no-analyze'] ? openAnalyzer(catalog.db, store, reporter) : null;

  return runImport({
    inputs: positionals.map(fromInvocationDir),
    libraryId,
    store,
    catalog,
    analyzer,
    explicitDate,
    explicitEvent: values.event?.trim() || null,
    useMetadataDate: !values['no-metadata-date'],
    deinterlace: values.deinterlace as DeinterlaceMode,
    aspect,
    fast: values.fast,
    force: values.force,
    dryRun,
    jobs,
    only: (values.only as 'photos' | 'videos' | undefined) ?? null,
    limit,
    reporter,
  });
}

async function analyzeCommand(args: string[]): Promise<number> {
  const { values } = parseArgs({
    args,
    options: {
      library: { type: 'string' },
      step: { type: 'string' },
      only: { type: 'string' },
      'retry-failed': { type: 'boolean', default: false },
      force: { type: 'boolean', default: false },
      derive: { type: 'boolean', default: false },
      'dry-run': { type: 'boolean', default: false },
      'no-cluster': { type: 'boolean', default: false },
      limit: { type: 'string' },
      jobs: { type: 'string' },
      out: { type: 'string' },
    },
  });
  const libraryId = libraryOption(values.library);
  const steps = values.step?.split(',').map((s) => s.trim()).filter(Boolean) ?? null;
  const unknown = steps?.filter((step) => !(PIXEL_STEPS as readonly string[]).includes(step)) ?? [];
  if (unknown.length > 0) throw new UsageError(`Unknown step ${unknown.join(', ')}. The steps are ${PIXEL_STEPS.join(', ')}.`);
  if (values.only !== undefined && values.only !== 'photos' && values.only !== 'videos') throw new UsageError('--only must be photos or videos.');
  const limit = values.limit === undefined ? null : Number(values.limit);
  if (limit !== null && (!Number.isInteger(limit) || limit < 1)) throw new UsageError('--limit must be a whole number.');
  const jobs = values.jobs === undefined ? defaultJobs() : Number(values.jobs);
  if (!Number.isInteger(jobs) || jobs < 1 || jobs > 16) throw new UsageError('--jobs must be between 1 and 16.');

  const { db } = await requireLibrary(libraryId);
  // The emulators' media lives in a folder; --out says which.
  const store = values.out ? new LocalStore(fromInvocationDir(values.out)) : realStore();
  return runAnalyze({
    db,
    store,
    libraryId,
    only: steps as AnalysisStep[] | null,
    kind: values.only === 'photos' ? 'photo' : values.only === 'videos' ? 'video' : null,
    retryFailed: values['retry-failed'],
    force: values.force,
    derive: values.derive,
    dryRun: values['dry-run'],
    cluster: !values['no-cluster'],
    limit,
    jobs,
    reporter: createReporter(),
  });
}

async function facesCommand(args: string[]): Promise<number> {
  if (args[0] !== 'cluster') throw new UsageError('Usage: pnpm replay faces cluster --library <id>');
  const { values } = parseArgs({ args: args.slice(1), options: { library: { type: 'string' } } });
  const libraryId = libraryOption(values.library);
  const { db } = await requireLibrary(libraryId);
  return runCluster(db, libraryId, createReporter());
}

async function reviewCommand(args: string[]): Promise<number> {
  const { values } = parseArgs({ args, options: { library: { type: 'string' } } });
  const libraryId = libraryOption(values.library);
  const { db } = await requireLibrary(libraryId);
  return runReview(db, libraryId, createReporter());
}

async function modelsCommand(args: string[]): Promise<number> {
  if (args[0] !== 'push' || args.length !== 1) throw new UsageError('Usage: pnpm replay models push');
  return pushModels(realStore(), createReporter());
}

/**
 * The real bucket. Refused while the records are the local emulators', so that
 * a test never reaches into the family's files.
 */
function realStore(): R2Store {
  if (process.env.FIRESTORE_EMULATOR_HOST) {
    throw new UsageError(
      'FIRESTORE_EMULATOR_HOST is set, so this would pair test records with the real storage. ' +
        'Unset it, or for an import add --out <folder> to keep the files local too.',
    );
  }
  return new R2Store(r2Config());
}

async function removeCommand(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { library: { type: 'string' } } });
  const [itemId] = positionals;
  if (!itemId || positionals.length !== 1 || !ITEM_ID_PATTERN.test(itemId)) {
    throw new UsageError('Usage: pnpm replay remove <itemId> --library <id>   (the 16-character ID shown at import)');
  }
  const libraryId = libraryOption(values.library);
  const { catalog } = await requireLibrary(libraryId);
  const store = realStore();
  // Remove the record first so nobody is offered an item whose files are going away.
  const removed = await catalog.removeItem(libraryId, itemId);
  const objects = await removeItemObjects(store, libraryId, itemId);
  if (!removed && objects === 0) {
    console.error(`No item ${itemId} in that library.`);
    return 1;
  }
  console.log(`Removed ${itemId} (${objects} files).`);
  return 0;
}

/** Prepares uploads the cloud could not: videos over its time limit, and anything left stuck. */
async function processUploadsCommand(args: string[]): Promise<number> {
  const { values } = parseArgs({ args, options: { library: { type: 'string' } } });
  const libraryId = libraryOption(values.library);
  const { catalog, db } = await requireLibrary(libraryId);
  const store = realStore();
  const reporter = createReporter();

  const snapshot = await db.collection(paths.uploads(libraryId)).where('status', 'in', ['uploaded', 'failed', 'processing']).get();
  if (snapshot.empty) {
    console.log('Nothing waiting.');
    return 0;
  }
  let failed = 0;
  const analyzer = openAnalyzer(db, store, reporter);
  for (const doc of snapshot.docs) {
    const upload = doc.data() as UploadDoc;
    const outcome = await processUpload(
      { catalog, store, analyzer, log: reporter.log, status: (text) => reporter.status(`${upload.fileName}: ${text}`) },
      libraryId,
      doc.id,
    );
    reporter.clear();
    if (outcome === 'processing') console.log(`${upload.fileName}: being prepared elsewhere, left alone`);
    else if (outcome === 'duplicate') console.log(`${upload.fileName}: already in the library`);
    else if (outcome === 'failed') {
      failed += 1;
      const after = (await doc.ref.get()).get('failure') as string | null;
      console.log(`${upload.fileName}: failed. ${after ?? ''}`);
    }
  }
  return failed > 0 ? 1 : 0;
}

async function rebuildSummaryCommand(args: string[]): Promise<number> {
  const { values } = parseArgs({ args, options: { library: { type: 'string' } } });
  const libraryId = libraryOption(values.library);
  const { catalog, library } = await requireLibrary(libraryId);
  const summary = await catalog.rebuildSummaries(libraryId);
  console.log(`"${library.name}": ${summary.items.toLocaleString('en-US')} items, ${summary.events} events, ${summary.pages} pages of the stream.`);
  return 0;
}

async function main(): Promise<number> {
  loadEnvFile();
  const [command, ...rest] = process.argv.slice(2);
  switch (command) {
    case 'create-library':
      return createLibraryCommand(rest);
    case 'libraries':
      return librariesCommand();
    case 'set-role':
      return setRoleCommand(rest);
    case 'import':
      return importCommand(rest);
    case 'remove':
      return removeCommand(rest);
    case 'process-uploads':
      return processUploadsCommand(rest);
    case 'rebuild-summary':
      return rebuildSummaryCommand(rest);
    case 'analyze':
      return analyzeCommand(rest);
    case 'faces':
      return facesCommand(rest);
    case 'review':
      return reviewCommand(rest);
    case 'models':
      return modelsCommand(rest);
    case undefined:
    case 'help':
    case '--help':
    case '-h':
      console.log(USAGE);
      return 0;
    default:
      throw new UsageError(`Unknown command "${command}".`);
  }
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: Error) => {
    if (error instanceof UsageError || (error as { code?: string }).code?.startsWith('ERR_PARSE_ARGS')) {
      console.error(`${error.message}\n\n${USAGE}`);
    } else {
      console.error(error.message);
    }
    process.exitCode = 1;
  },
);
