import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { TakenDate } from '@replay/shared';
import { REPO_ROOT } from './config.ts';
import type { ScannedFile } from './scan.ts';

interface FileRecord {
  bytes: number;
  mtimeMs: number;
  hash?: string;
  /** A video's length, or null when it could not be read. */
  durationSec?: number | null;
  /** The date inside the file, or null when it has none. */
  date?: TakenDate | null;
  /** For a photo: whether a camera wrote that date as it took the picture. */
  fromCamera?: boolean;
}

interface StateFile {
  version: 1;
  files: Record<string, FileRecord>;
}

/**
 * What has been learned about the files in an archive: their hashes, lengths
 * and dates. Reading 300 GB takes a while, so it is done once and remembered,
 * which is what makes a second run of the import pick up where the first stopped.
 */
export class ImportState {
  private dirty = false;

  private constructor(
    private readonly file: string,
    private readonly state: StateFile,
  ) {}

  /** Opens the state kept at `file`, or the usual one in the repository's scratch folder. */
  static async open(file = path.join(REPO_ROOT, '.replay-tmp', 'import-files.json')): Promise<ImportState> {
    let state: StateFile = { version: 1, files: {} };
    try {
      const parsed = JSON.parse(await readFile(file, 'utf8')) as StateFile;
      if (parsed.version === 1 && parsed.files) state = parsed;
    } catch {
      // No state yet, or an unreadable one. Either way, start again.
    }
    return new ImportState(file, state);
  }

  /** The record for a file, emptied if the file has changed since it was made. */
  private record(file: ScannedFile): FileRecord {
    const existing = this.state.files[file.path];
    if (existing && existing.bytes === file.bytes && existing.mtimeMs === file.mtimeMs) return existing;
    const fresh: FileRecord = { bytes: file.bytes, mtimeMs: file.mtimeMs };
    this.state.files[file.path] = fresh;
    return fresh;
  }

  get<K extends 'hash' | 'durationSec' | 'date' | 'fromCamera'>(file: ScannedFile, field: K): FileRecord[K] {
    return this.record(file)[field];
  }

  set<K extends 'hash' | 'durationSec' | 'date' | 'fromCamera'>(file: ScannedFile, field: K, value: FileRecord[K]): void {
    this.record(file)[field] = value;
    this.dirty = true;
  }

  async save(): Promise<void> {
    if (!this.dirty) return;
    this.dirty = false;
    await mkdir(path.dirname(this.file), { recursive: true });
    // Written beside and renamed, so an interrupted save cannot leave half a file.
    await writeFile(`${this.file}.tmp`, JSON.stringify(this.state));
    await rename(`${this.file}.tmp`, this.file);
  }
}
