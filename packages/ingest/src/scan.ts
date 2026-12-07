import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { extensionOf, mediaKindOf, type ItemKind } from '@replay/shared';
import { hintsFromPath, type PathHints } from '@replay/pipeline';

export interface ScannedFile {
  path: string;
  name: string;
  /** Folder names from the top of what was given down to the folder holding the file. */
  folders: string[];
  kind: ItemKind;
  bytes: number;
  mtimeMs: number;
}

export interface ScanResult {
  files: ScannedFile[];
  /** Files that are not photos or videos, counted by extension. */
  other: Map<string, number>;
  /** Zero-byte files, which are skipped. */
  empty: string[];
}

/** Finds the photos and videos under each input. Paths that are files are taken as given. */
export async function scan(inputs: string[]): Promise<ScanResult> {
  const result: ScanResult = { files: [], other: new Map(), empty: [] };
  const seen = new Set<string>();

  const add = async (file: string, folders: string[]) => {
    if (seen.has(file)) return;
    seen.add(file);
    const name = path.basename(file);
    const kind = mediaKindOf(name);
    if (!kind) {
      const extension = extensionOf(name) || '(none)';
      result.other.set(extension, (result.other.get(extension) ?? 0) + 1);
      return;
    }
    const info = await stat(file);
    if (info.size === 0) {
      result.empty.push(file);
      return;
    }
    result.files.push({ path: file, name, folders, kind, bytes: info.size, mtimeMs: info.mtimeMs });
  };

  for (const input of inputs) {
    const root = path.resolve(input);
    const info = await stat(root).catch(() => null);
    if (!info) throw new Error(`${input} does not exist`);
    if (info.isFile()) {
      await add(root, [path.basename(path.dirname(root))]);
      continue;
    }
    const entries = await readdir(root, { recursive: true, withFileTypes: true });
    for (const entry of entries) {
      // Hidden files are the Finder's and the Photos app's own bookkeeping.
      if (!entry.isFile() || entry.name.startsWith('.')) continue;
      const relative = path.relative(root, entry.parentPath);
      const folders = [path.basename(root), ...(relative ? relative.split(path.sep) : [])];
      if (folders.some((folder) => folder.startsWith('.'))) continue;
      await add(path.join(entry.parentPath, entry.name), folders);
    }
  }
  result.files.sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true }));
  return result;
}

const stemOf = (file: ScannedFile) => path.basename(file.name, path.extname(file.name)).toLowerCase();
const folderOf = (file: ScannedFile) => path.dirname(file.path);

const LIVE_STILL = new Set(['heic', 'heif', 'jpg', 'jpeg']);
const LIVE_MOTION = new Set(['mov', 'mp4']);

/**
 * Pairs each photo with a short clip of the same name beside it: the two
 * halves of a Live Photo as they come off an iPhone. Whether the clip is short
 * enough is for the caller to check; this only matches names.
 */
export function findLiveCandidates(files: readonly ScannedFile[]): Map<ScannedFile, ScannedFile> {
  const stills = new Map<string, ScannedFile>();
  for (const file of files) {
    if (file.kind !== 'photo' || !LIVE_STILL.has(extensionOf(file.name))) continue;
    const key = `${folderOf(file)}\n${stemOf(file)}`;
    const existing = stills.get(key);
    // Where a photo was saved in both formats, the HEIC is the one the clip came with.
    if (!existing || (extensionOf(file.name).startsWith('hei') && !extensionOf(existing.name).startsWith('hei'))) {
      stills.set(key, file);
    }
  }
  const pairs = new Map<ScannedFile, ScannedFile>();
  for (const file of files) {
    if (file.kind !== 'video' || !LIVE_MOTION.has(extensionOf(file.name))) continue;
    const still = stills.get(`${folderOf(file)}\n${stemOf(file)}`);
    if (still && !pairs.has(still)) pairs.set(still, file);
  }
  return pairs;
}

export interface PlannedItem {
  file: ScannedFile;
  hash: string;
  hints: PathHints;
  /** The motion clip, for a Live Photo. */
  live: ScannedFile | null;
  /** Other copies of the same file, which are left out. */
  duplicates: ScannedFile[];
}

export interface ImportPlan {
  items: PlannedItem[];
  duplicateFiles: number;
  duplicateBytes: number;
  liveClips: number;
}

/** Higher is a better home for a file: an event folder beats a dated one, which beats neither. */
function standing(hints: PathHints): number {
  return (hints.event ? 2 : 0) + (hints.date ? 1 : 0);
}

/**
 * Decides what to import: one item per distinct file, taking the copy whose
 * folder says the most about it, with Live Photo clips folded into their photo.
 */
export function planImport(
  files: readonly ScannedFile[],
  hashes: ReadonlyMap<ScannedFile, string>,
  livePairs: ReadonlyMap<ScannedFile, ScannedFile>,
  now = new Date(),
): ImportPlan {
  const clips = new Set(livePairs.values());
  const groups = new Map<string, ScannedFile[]>();
  for (const file of files) {
    if (clips.has(file)) continue;
    const hash = hashes.get(file);
    if (!hash) continue;
    const group = groups.get(hash);
    if (group) group.push(file);
    else groups.set(hash, [file]);
  }

  const plan: ImportPlan = { items: [], duplicateFiles: 0, duplicateBytes: 0, liveClips: 0 };
  for (const [hash, group] of groups) {
    const ranked = group
      .map((file) => ({ file, hints: hintsFromPath(file.folders, file.name, now) }))
      .sort(
        (a, b) =>
          standing(b.hints) - standing(a.hints) ||
          a.file.folders.length - b.file.folders.length ||
          a.file.path.localeCompare(b.file.path, undefined, { numeric: true }),
      );
    const [winner, ...losers] = ranked as [(typeof ranked)[number], ...typeof ranked];
    // Any copy's clip will do: the copies are the same photo.
    const live = group.map((file) => livePairs.get(file)).find((clip) => clip !== undefined) ?? null;
    if (live) plan.liveClips += 1;
    plan.items.push({ file: winner.file, hash, hints: winner.hints, live, duplicates: losers.map((loser) => loser.file) });
    plan.duplicateFiles += losers.length;
    plan.duplicateBytes += losers.reduce((sum, loser) => sum + loser.file.bytes, 0);
  }
  plan.items.sort((a, b) => a.file.path.localeCompare(b.file.path, undefined, { numeric: true }));
  return plan;
}
