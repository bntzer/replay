/**
 * Temporary: a way to watch the command-line import from the web app while
 * the family archive goes in. To take it out again, delete this file and its
 * line in `index.ts`, `packages/ingest/src/status.ts` and its uses in
 * `import.ts`, and `apps/web/src/admin/ImportPage.tsx` with its route and link.
 */

/**
 * `libraries/{libraryId}/summary/import`: how the import is getting on,
 * rewritten every few seconds while it runs. It sits beside the other
 * summaries so that the same rule lets members read it.
 */
export interface ImportStatusDoc<TS = unknown> {
  /** `stopped` is an import that was asked to stop. One that died keeps saying `running`, with an old `updatedAt`. */
  state: 'running' | 'finished' | 'stopped';
  startedAt: TS;
  /** The last time the import wrote anything. */
  updatedAt: TS;
  /** Bytes count a Live Photo's clip along with its still. */
  photos: { total: number; done: number; totalBytes: number; doneBytes: number };
  /** Seconds are of footage, which is what the time to encode follows. */
  videos: { total: number; done: number; totalSec: number; doneSec: number };
  failed: number;
  /** What is being worked on right now, one line per file. */
  active: string[];
  /** The latest videos added, newest first. */
  recentVideos: string[];
  /** The latest failures, newest first. */
  failures: Array<{ file: string; message: string }>;
}

export const importStatusPath = (libraryId: string) => `libraries/${libraryId}/summary/import`;

type Counts = Pick<ImportStatusDoc, 'photos' | 'videos'>;

/**
 * Roughly how many seconds are left, going by the pace so far, or null while
 * there is too little to go on. Photos and videos are worked through side by
 * side, so the import ends when the slower of the two does.
 */
export function importSecondsLeft(status: Counts, elapsedSec: number): number | null {
  if (elapsedSec < 120) return null;
  const left = (done: number, total: number) => {
    if (done >= total) return 0;
    return done > 0 ? ((total - done) / done) * elapsedSec : null;
  };
  const photos = left(status.photos.doneBytes, status.photos.totalBytes);
  const videos = left(status.videos.doneSec, status.videos.totalSec);
  return photos === null || videos === null ? null : Math.max(photos, videos);
}

/** "2 days 5 hours", "3 hours 20 minutes", "12 minutes". */
export function formatTimeLeft(seconds: number): string {
  const minutes = Math.max(1, Math.round(seconds / 60));
  const part = (n: number, unit: string) => `${n} ${unit}${n === 1 ? '' : 's'}`;
  if (minutes < 60) return part(minutes, 'minute');
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return minutes % 60 === 0 ? part(hours, 'hour') : `${part(hours, 'hour')} ${part(minutes % 60, 'minute')}`;
  const days = Math.floor(hours / 24);
  return hours % 24 === 0 ? part(days, 'day') : `${part(days, 'day')} ${part(hours % 24, 'hour')}`;
}
