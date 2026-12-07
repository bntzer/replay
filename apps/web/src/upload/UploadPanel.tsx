import { useState } from 'react';
import { formatBytes } from '@replay/shared';
import { Button, CloseIcon } from '../ui.tsx';
import { useUploadActions, useUploadEntries, type UploadEntry } from './UploadProvider.tsx';

const STATE_LABEL: Record<UploadEntry['state'], string> = {
  waiting: 'Waiting',
  uploading: 'Uploading',
  elsewhere: 'Uploading from another tab or device',
  processing: 'Getting it ready',
  ready: 'Added',
  duplicate: 'Already in the library',
  failed: 'Could not be added',
  interrupted: 'Did not finish',
};

function Row({ entry }: { entry: UploadEntry }) {
  const { retry, dismiss } = useUploadActions();
  const problem = entry.state === 'failed' || entry.state === 'interrupted';
  const active = entry.state === 'uploading' || entry.state === 'processing';
  // What is being sent from elsewhere, or prepared right now, is not this tab's to cancel.
  const removable = entry.state !== 'processing' && entry.state !== 'elsewhere';
  return (
    <li className="px-4 py-3">
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm text-stone-100">{entry.fileName}</p>
          <p className={`text-xs ${problem ? 'text-red-300' : entry.state === 'ready' ? 'text-emerald-300' : 'text-stone-400'}`}>
            {STATE_LABEL[entry.state]}
            {entry.state === 'uploading' && ` · ${Math.floor(entry.progress * 100)}% of ${formatBytes(entry.bytes)}`}
          </p>
        </div>
        {problem && entry.canRetry && (
          <Button className="px-3 py-1.5" onClick={() => retry(entry.key)}>
            Try again
          </Button>
        )}
        {removable ? (
          <button
            type="button"
            onClick={() => dismiss(entry.key)}
            aria-label={entry.state === 'uploading' || entry.state === 'waiting' ? `Cancel ${entry.fileName}` : `Dismiss ${entry.fileName}`}
            className="flex size-8 shrink-0 items-center justify-center rounded-full text-stone-400 hover:bg-stone-800 hover:text-stone-100"
          >
            <CloseIcon className="size-4" />
          </button>
        ) : null}
      </div>
      {active && (
        <div
          role="progressbar"
          aria-label={`${entry.fileName}: ${STATE_LABEL[entry.state]}`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={entry.state === 'uploading' ? Math.floor(entry.progress * 100) : undefined}
          className="mt-2 h-1 overflow-hidden rounded-full bg-stone-800"
        >
          <div
            className={`h-full rounded-full bg-amber-400 ${entry.state === 'processing' ? 'w-full animate-pulse' : 'transition-[width]'}`}
            style={entry.state === 'uploading' ? { width: `${entry.progress * 100}%` } : undefined}
          />
        </div>
      )}
      {problem && entry.failure && <p className="mt-1 text-xs text-stone-400">{entry.failure}</p>}
    </li>
  );
}

/** The list of files on their way in. Stays out of sight until there is something to show. */
export function UploadPanel() {
  const entries = useUploadEntries();
  const { clearFinished } = useUploadActions();
  const [open, setOpen] = useState(true);

  if (entries.length === 0) return null;

  const busy = entries.filter((entry) => ['waiting', 'uploading', 'elsewhere', 'processing'].includes(entry.state)).length;
  const problems = entries.filter((entry) => entry.state === 'failed' || entry.state === 'interrupted').length;
  const finished = entries.length - busy - problems;
  const summary =
    busy > 0
      ? `Adding ${busy} ${busy === 1 ? 'file' : 'files'}`
      : problems > 0
        ? `${problems} could not be added`
        : `${finished} ${finished === 1 ? 'file' : 'files'} added`;

  return (
    <section
      aria-label="Uploads"
      className="fixed right-3 bottom-3 z-40 w-[min(24rem,calc(100vw-1.5rem))] overflow-hidden rounded-xl bg-stone-900 shadow-2xl ring-1 ring-white/10"
    >
      <header className="flex items-center gap-2 px-4 py-3">
        <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="flex-1 text-left text-sm font-medium">
          <span aria-live="polite">{summary}</span>
          {busy > 0 && problems > 0 && <span className="text-red-300"> · {problems} failed</span>}
        </button>
        {finished > 0 && (
          <Button variant="ghost" className="px-3 py-1.5" onClick={clearFinished}>
            Clear
          </Button>
        )}
      </header>
      {open && (
        <>
          <ul className="max-h-[45dvh] divide-y divide-stone-800 overflow-y-auto border-t border-stone-800">
            {entries.map((entry) => (
              <Row key={entry.key} entry={entry} />
            ))}
          </ul>
          {entries.some((entry) => entry.state === 'waiting' || entry.state === 'uploading') && <p className="border-t border-stone-800 px-4 py-2 text-xs text-stone-500">Keep this page open until everything has uploaded.</p>}
        </>
      )}
    </section>
  );
}
