import { collection, onSnapshot, query, where, type Timestamp } from 'firebase/firestore';
import { useEffect, useState } from 'react';
import { formatBytes, paths, type UploadDoc } from '@replay/shared';
import { completeUpload, discardUpload, failureMessage } from '../data/actions.ts';
import { useLibrary } from '../data/LibraryProvider.tsx';
import { db } from '../firebase.ts';
import { Button, ErrorNote, Spinner } from '../ui.tsx';

interface Upload extends UploadDoc<Timestamp | null> {
  id: string;
}

const STATUS_LABEL: Record<string, string> = {
  uploading: 'Being sent',
  uploaded: 'Waiting to be prepared',
  processing: 'Being prepared',
  failed: 'Failed',
};

const when = (timestamp: Timestamp | null) =>
  timestamp ? timestamp.toDate().toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '';

function UploadRow({ upload, by }: { upload: Upload; by: string }) {
  const { libraryId } = useLibrary();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const failed = upload.status === 'failed';
  // Something sitting in the queue for minutes was probably never picked up.
  const stuck = upload.status === 'uploaded' && Date.now() - (upload.updatedAt?.toMillis() ?? Date.now()) > 3 * 60 * 1000;

  const run = async (action: () => Promise<unknown>, fallback: string) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (failure) {
      setError(failureMessage(failure, fallback));
    } finally {
      setBusy(false);
    }
  };

  return (
    <li className="py-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium">{upload.fileName}</p>
          <p className="text-sm text-stone-400">
            <span className={failed ? 'text-red-300' : ''}>{STATUS_LABEL[upload.status] ?? upload.status}</span> ·{' '}
            {formatBytes(upload.bytes)} · {by} · {when(upload.createdAt)}
          </p>
        </div>
        {(failed || stuck) && (
          <Button disabled={busy} onClick={() => run(() => completeUpload({ libraryId, uploadId: upload.id }), 'Could not start it again.')}>
            Try again
          </Button>
        )}
        {upload.status !== 'processing' && (
          <Button variant="ghost" disabled={busy} onClick={() => run(() => discardUpload({ libraryId, uploadId: upload.id }), 'Could not remove it.')}>
            Remove
          </Button>
        )}
      </div>
      {failed && upload.failure && <p className="mt-1 text-sm text-stone-400">{upload.failure}</p>}
      {error && (
        <div className="mt-2">
          <ErrorNote>{error}</ErrorNote>
        </div>
      )}
    </li>
  );
}

/** Everything anyone has sent that has not made it into the library yet. */
export function UploadsTab() {
  const { libraryId, memberNames } = useLibrary();
  const [uploads, setUploads] = useState<Upload[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(
    () =>
      onSnapshot(
        query(collection(db, paths.uploads(libraryId)), where('status', 'in', ['uploading', 'uploaded', 'processing', 'failed'])),
        (snapshot) =>
          setUploads(
            snapshot.docs
              .map((d) => ({ id: d.id, ...(d.data({ serverTimestamps: 'estimate' }) as UploadDoc<Timestamp | null>) }))
              .sort((a, b) => (b.createdAt?.toMillis() ?? 0) - (a.createdAt?.toMillis() ?? 0)),
          ),
        () => setError('Could not load uploads.'),
      ),
    [libraryId],
  );

  if (error) return <ErrorNote>{error}</ErrorNote>;
  if (uploads === null) return <Spinner label="Loading uploads" />;
  if (uploads.length === 0) {
    return <p className="py-12 text-center text-stone-400">Nothing is waiting or has failed. Everything sent so far is in the library.</p>;
  }

  return (
    <>
      <p className="text-sm text-stone-500">
        Files that are on their way in, and any that could not be added. A failed file is kept for a retry until it is
        removed here or by the person who sent it.
      </p>
      <ul className="mt-2 divide-y divide-stone-800">
        {uploads.map((upload) => (
          <UploadRow key={upload.id} upload={upload} by={memberNames.get(upload.uploadedBy) ?? 'A former member'} />
        ))}
      </ul>
    </>
  );
}
