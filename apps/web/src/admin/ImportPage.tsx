import { doc, onSnapshot, type Timestamp } from 'firebase/firestore';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { formatBytes, formatDuration, formatTimeLeft, importSecondsLeft, importStatusPath, type ImportStatusDoc } from '@replay/shared';
import { useLibrary } from '../data/LibraryProvider.tsx';
import { db } from '../firebase.ts';
import { Page } from '../stream/StreamPage.tsx';
import { ErrorNote, Spinner } from '../ui.tsx';

/** Temporary: follows the command-line import while the family archive goes in. See `import-status.ts` in the shared package. */

type Status = ImportStatusDoc<Timestamp | null>;

/** A running import writes every ten seconds. Silence for this long means it has stopped or the machine is asleep. */
const QUIET_AFTER_MS = 2 * 60 * 1000;

const count = (n: number) => n.toLocaleString();
const when = (timestamp: Timestamp | null) =>
  timestamp ? timestamp.toDate().toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' }) : '';

function ago(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return seconds <= 1 ? 'just now' : `${seconds} seconds ago`;
  return `${formatTimeLeft(seconds)} ago`;
}

function Bar({ label, detail, done, total }: { label: string; detail: string; done: number; total: number }) {
  const fraction = total > 0 ? Math.min(1, done / total) : 1;
  return (
    <div>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4">
        <p className="font-medium">{label}</p>
        <p className="text-sm text-pencil">{detail}</p>
      </div>
      <div
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.floor(fraction * 100)}
        className="mt-2 h-2 overflow-hidden rounded-xs border border-ink bg-label/60"
      >
        <div className="h-full bg-accent" style={{ width: `${fraction * 100}%` }} />
      </div>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mt-8">
      <h2 className="font-display text-lg font-bold tracking-wide text-ink uppercase">{title}</h2>
      <div className="mt-2">{children}</div>
    </section>
  );
}

/**
 * The footage still to encode and upload. Videos are what an import spends
 * most of its time on, and their pace is steadier in footage than in files.
 */
function VideosLeft({ videos, elapsedSec, pacing }: { videos: Status['videos']; elapsedSec: number; pacing: boolean }) {
  const left = videos.total - videos.done;
  const secLeft = Math.max(0, videos.totalSec - videos.doneSec);
  // Footage per hour so far, once there is enough of a run to go by.
  const perHour = pacing && elapsedSec >= 120 && videos.doneSec > 0 ? (videos.doneSec / elapsedSec) * 3600 : null;
  return (
    <Section title="Videos left">
      <p className="text-ink">
        {count(left)} {left === 1 ? 'video' : 'videos'}, {formatDuration(secLeft)} of footage, still to encode and upload.
      </p>
      {perHour !== null && (
        <p className="mt-1 text-sm text-pencil">
          Encoding {formatDuration(perHour)} of footage an hour so far · about {formatTimeLeft((secLeft / perHour) * 3600)} for the videos at that pace.
        </p>
      )}
    </Section>
  );
}

function Report({ status, now }: { status: Status; now: number }) {
  const { library } = useLibrary();
  const started = status.startedAt?.toMillis() ?? now;
  const updated = status.updatedAt?.toMillis() ?? now;
  const running = status.state === 'running';
  const quiet = running && now - updated > QUIET_AFTER_MS;
  const secondsLeft = running && !quiet ? importSecondsLeft(status, (updated - started) / 1000) : null;
  const { photos, videos } = status;
  const everything = photos.done + videos.done >= photos.total + videos.total;

  let headline: string;
  if (status.state === 'finished') headline = `Finished ${when(status.updatedAt)}`;
  else if (status.state === 'stopped') headline = `Stopped ${when(status.updatedAt)}. Running the import again carries on from here.`;
  else if (quiet) headline = `Gone quiet. Last heard from ${ago(now - updated)}.`;
  else if (everything) headline = 'Finishing off';
  else if (secondsLeft === null) headline = 'Running. Working out how long is left.';
  else headline = `Running. About ${formatTimeLeft(secondsLeft)} left at the pace so far.`;

  return (
    <>
      <p className={`mt-2 text-lg ${quiet ? 'text-danger' : 'text-ink'}`}>{headline}</p>
      <p className="mt-1 text-sm text-pencil">
        Started {when(status.startedAt)}
        {running && !quiet && ` · last heard from ${ago(now - updated)}`}
        {status.failed > 0 && ` · ${count(status.failed)} failed`}
      </p>
      {quiet && (
        <div className="mt-3">
          <ErrorNote>
            The import has not reported in for a while. The Mac may be asleep or offline, or the import may have stopped.
            Starting it again carries on where it left off.
          </ErrorNote>
        </div>
      )}

      {/* A run that carries on from an earlier one may have only photos, or only videos, left to do. */}
      <div className="mt-6 space-y-5">
        {photos.total > 0 && (
          <Bar
            label="Photos"
            detail={`${count(photos.done)} of ${count(photos.total)} · ${formatBytes(photos.doneBytes)} of ${formatBytes(photos.totalBytes)}`}
            done={photos.doneBytes}
            total={photos.totalBytes}
          />
        )}
        {videos.total > 0 && (
          <Bar
            label="Videos"
            detail={`${count(videos.done)} of ${count(videos.total)} · ${formatDuration(videos.doneSec)} of ${formatDuration(videos.totalSec)} of footage`}
            done={videos.doneSec}
            total={videos.totalSec}
          />
        )}
      </div>

      {videos.done < videos.total && (
        <VideosLeft videos={videos} elapsedSec={(updated - started) / 1000} pacing={running && !quiet} />
      )}

      {library && (
        <p className="mt-5 text-sm text-pencil">
          In the library now: {count(library.photoCount)} photos and {count(library.videoCount)} videos,{' '}
          {formatBytes(library.originalBytes)} of originals. <Link to="/" className="text-accent hover:underline">Browse</Link>
        </p>
      )}

      {status.active.length > 0 && (
        <Section title="Working on">
          <ul className="space-y-1 text-sm text-pencil">
            {status.active.map((line) => (
              <li key={line} className="truncate">{line}</li>
            ))}
          </ul>
        </Section>
      )}

      {status.recentVideos.length > 0 && (
        <Section title="Latest videos added">
          <ul className="space-y-1 text-sm text-pencil">
            {status.recentVideos.map((line) => (
              <li key={line} className="truncate">{line}</li>
            ))}
          </ul>
        </Section>
      )}

      {status.failures.length > 0 && (
        <Section title={status.failed > status.failures.length ? `Latest ${status.failures.length} of ${count(status.failed)} failures` : 'Failures'}>
          <ul className="divide-y divide-ink/20 text-sm">
            {status.failures.map((failure) => (
              <li key={failure.file} className="py-2">
                <p className="truncate text-ink">{failure.file}</p>
                <p className="text-pencil">{failure.message}</p>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-sm text-pencil">Running the import again retries the files that failed.</p>
        </Section>
      )}
    </>
  );
}

export function ImportPage() {
  const { libraryId } = useLibrary();
  // Undefined while loading, null when no import has ever reported in.
  const [status, setStatus] = useState<Status | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  useEffect(
    () =>
      onSnapshot(
        doc(db, importStatusPath(libraryId)),
        (snapshot) => {
          setStatus(snapshot.exists() ? (snapshot.data({ serverTimestamps: 'estimate' }) as Status) : null);
          setNow(Date.now());
        },
        () => setError('Could not load the import’s progress.'),
      ),
    [libraryId],
  );

  // Keeps "last heard from" honest, and notices an import that has gone quiet, when no news arrives.
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(timer);
  }, []);

  return (
    <Page>
      <div className="mx-auto max-w-3xl pt-4">
        <h1 className="font-display text-3xl font-bold tracking-wide uppercase sm:text-4xl">Import</h1>
        {error && (
          <div className="mt-4">
            <ErrorNote>{error}</ErrorNote>
          </div>
        )}
        {!error && status === undefined && <Spinner label="Loading the import’s progress" />}
        {!error && status === null && <p className="mt-4 text-pencil">No import has been run for this library yet.</p>}
        {!error && status && <Report status={status} now={now} />}
      </div>
    </Page>
  );
}
