import { collection, doc, onSnapshot, query, serverTimestamp, setDoc, where, type Timestamp } from 'firebase/firestore';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  FILE_NAME_MAX_LENGTH,
  contentTypeOf,
  maxUploadBytes,
  mediaKindOf,
  paths,
  type UploadDoc,
  type UploadSession,
  type UploadedPart,
} from '@replay/shared';
import { config } from '../config.ts';
import { completeUpload, discardUpload, failureMessage } from '../data/actions.ts';
import { useLibrary } from '../data/LibraryProvider.tsx';
import { db } from '../firebase.ts';

export type UploadState =
  | 'waiting'
  | 'uploading'
  /** Being sent from another tab or device, so there is nothing to show but that. */
  | 'elsewhere'
  | 'processing'
  | 'ready'
  | 'duplicate'
  | 'failed'
  | 'interrupted';

export interface UploadEntry {
  /** A local ID until the server has given the upload one. */
  key: string;
  uploadId: string | null;
  fileName: string;
  bytes: number;
  state: UploadState;
  /** Zero to one, while uploading. */
  progress: number;
  /** Why it failed, in words for the person who added it. */
  failure: string | null;
  /** True when trying again means sending the file again, which needs the file. */
  canRetry: boolean;
}

interface UploadActions {
  add: (files: Iterable<File>) => void;
  retry: (key: string) => void;
  dismiss: (key: string) => void;
  /** Clears everything that has finished. */
  clearFinished: () => void;
}

// Two contexts, so that a progress bar moving does not re-render the pages that only offer the Add button.
const ActionsContext = createContext<UploadActions | null>(null);
const EntriesContext = createContext<UploadEntry[] | null>(null);

/** Files sent at once. Phones on home wifi are the common case, so this stays low. */
const CONCURRENT_FILES = 2;
const PART_ATTEMPTS = 4;
/** Preparing normally starts within seconds of a file arriving. */
const STALLED_WAITING_MS = 3 * 60 * 1000;
/** Nothing takes longer than an hour to prepare, because nothing is allowed to. */
const STALLED_PROCESSING_MS = 65 * 60 * 1000;
/** A big video on a slow connection can take hours. After this it is taken to have been abandoned. */
const ELSEWHERE_MS = 6 * 60 * 60 * 1000;
const STALLED_MESSAGE = 'This is taking longer than it should. Try again.';

interface LocalUpload {
  key: string;
  file: File;
  uploadId: string | null;
  /** Proof to the media server of having started this upload. */
  ticket: string | null;
  state: 'waiting' | 'uploading' | 'failed' | 'sent';
  progress: number;
  failure: string | null;
  /** True when trying again could not help. */
  final: boolean;
  abort: AbortController | null;
}

class UploadFailure extends Error {}
/** The file itself is the problem, so sending it again would end the same way. */
class Unsuitable extends UploadFailure {}

/** Sends one part and reports progress as it goes. `fetch` cannot report upload progress, so this is XHR. */
function sendPart(
  url: string,
  body: Blob,
  headers: Record<string, string>,
  onProgress: (sent: number) => void,
  signal: AbortSignal,
): Promise<UploadedPart> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open('PUT', url);
    for (const [name, value] of Object.entries(headers)) request.setRequestHeader(name, value);
    request.responseType = 'json';
    request.upload.onprogress = (event) => onProgress(event.loaded);
    request.onload = () => {
      if (request.status === 200 && request.response) resolve(request.response as UploadedPart);
      else reject(Object.assign(new Error(`part failed with ${request.status}`), { status: request.status }));
    };
    request.onerror = () => reject(new Error('network error'));
    request.onabort = () => reject(new DOMException('aborted', 'AbortError'));
    signal.addEventListener('abort', () => request.abort(), { once: true });
    request.send(body);
  });
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Sends files to the library and follows them until they appear in it. Lives
 * above the pages, so moving around the app does not interrupt an upload.
 */
export function UploadProvider({ children }: { children: ReactNode }) {
  const { user, libraryId } = useLibrary();
  const locals = useRef<LocalUpload[]>([]);
  const running = useRef(0);
  const [, setTick] = useState(0);
  const [remote, setRemote] = useState<Map<string, UploadDoc<Timestamp | null>>>(new Map());
  const render = useCallback(() => setTick((tick) => tick + 1), []);
  // Progress arrives many times a second. The display only needs it a few times.
  const progressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const renderSoon = useCallback(() => {
    progressTimer.current ??= setTimeout(() => {
      progressTimer.current = null;
      render();
    }, 250);
  }, [render]);
  useEffect(() => () => clearTimeout(progressTimer.current ?? undefined), []);

  // What the server knows about this person's uploads: where the processor has got to with each.
  useEffect(
    () =>
      onSnapshot(
        query(collection(db, paths.uploads(libraryId)), where('uploadedBy', '==', user.uid)),
        (snapshot) => setRemote(new Map(snapshot.docs.map((d) => [d.id, d.data() as UploadDoc<Timestamp | null>]))),
        () => {},
      ),
    [libraryId, user.uid],
  );

  const send = useCallback(
    async (upload: LocalUpload) => {
      const { file } = upload;
      const abort = new AbortController();
      upload.abort = abort;
      const authorization = async () => ({ Authorization: `Bearer ${await user.getIdToken()}` });
      const base = `${config.mediaBaseUrl}/l/${libraryId}/uploads`;

      const kind = mediaKindOf(file.name);
      if (!kind) throw new Unsuitable('Only photos and videos can be added.');
      if (file.size === 0) throw new Unsuitable('This file is empty.');
      if (file.size > maxUploadBytes(kind)) {
        throw new Unsuitable(kind === 'photo' ? 'This photo is too large to add.' : 'This video is too large to add here (the limit is 4 GB).');
      }
      if (file.name.length > FILE_NAME_MAX_LENGTH) throw new Unsuitable('This file has too long a name.');

      const started = await fetch(base, {
        method: 'POST',
        headers: { ...(await authorization()), 'Content-Type': 'application/json' },
        body: JSON.stringify({ fileName: file.name, bytes: file.size }),
        signal: abort.signal,
      });
      if (!started.ok) {
        const body = (await started.json().catch(() => null)) as { message?: string } | null;
        throw new UploadFailure(body?.message ?? 'The upload could not be started.');
      }
      const session = (await started.json()) as UploadSession;
      upload.uploadId = session.uploadId;
      upload.ticket = session.ticket;

      // The record the processor works from, and that everyone's progress display follows.
      const record: UploadDoc<unknown> = {
        fileName: file.name,
        bytes: file.size,
        contentType: contentTypeOf(file.name),
        lastModifiedMs: Number.isFinite(file.lastModified) && file.lastModified > 0 ? Math.round(file.lastModified) : null,
        uploadedBy: user.uid,
        status: 'uploading',
        failure: null,
        itemId: null,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      await setDoc(doc(db, paths.upload(libraryId, session.uploadId)), record);
      render();

      const partCount = Math.max(1, Math.ceil(file.size / session.partBytes));
      const parts: UploadedPart[] = [];
      for (let number = 1; number <= partCount; number++) {
        const offset = (number - 1) * session.partBytes;
        const body = file.slice(offset, offset + session.partBytes);
        for (let attempt = 1; ; attempt++) {
          try {
            const part = await sendPart(
              `${base}/${session.uploadId}/parts/${number}`,
              body,
              { ...(await authorization()), 'X-Upload-Ticket': session.ticket },
              (sent) => {
                upload.progress = (offset + sent) / file.size;
                renderSoon();
              },
              abort.signal,
            );
            parts.push(part);
            break;
          } catch (error) {
            const status = (error as { status?: number }).status;
            // A dropped connection is worth another go. Being told no is not.
            const final = abort.signal.aborted || attempt >= PART_ATTEMPTS || (status !== undefined && status < 500 && status !== 429);
            if (final) throw error;
            await pause(1000 * 2 ** attempt);
          }
        }
      }

      const finished = await fetch(`${base}/${session.uploadId}/complete`, {
        method: 'POST',
        headers: { ...(await authorization()), 'Content-Type': 'application/json', 'X-Upload-Ticket': session.ticket },
        body: JSON.stringify({ parts }),
        signal: abort.signal,
      });
      if (!finished.ok) throw new UploadFailure('The file did not arrive whole. Try it again.');
      upload.progress = 1;
      // The file is safely there. Asking for it to be prepared is cheap to repeat.
      for (let attempt = 1; ; attempt++) {
        try {
          const { data } = await completeUpload({ libraryId, uploadId: session.uploadId });
          // `started: false` means the preparing could not be set going. Past the last attempt the
          // file waits on the server, and is offered for another try once it has waited too long.
          if (data.started !== false || attempt >= 3) break;
        } catch (error) {
          if (attempt >= 3) throw error;
        }
        await pause(1500 * attempt);
      }
    },
    [user, libraryId, render, renderSoon],
  );

  /** Tells both servers to throw away what they have of an upload. */
  const abandon = useCallback(
    (upload: Pick<LocalUpload, 'uploadId' | 'ticket'>) => {
      const { uploadId, ticket } = upload;
      upload.uploadId = null;
      upload.ticket = null;
      if (!uploadId) return;
      void (async () => {
        if (ticket) {
          await fetch(`${config.mediaBaseUrl}/l/${libraryId}/uploads/${uploadId}`, {
            method: 'DELETE',
            headers: { Authorization: `Bearer ${await user.getIdToken()}`, 'X-Upload-Ticket': ticket },
          }).catch(() => {});
        }
        await discardUpload({ libraryId, uploadId }).catch(() => {});
      })();
    },
    [user, libraryId],
  );

  const pump = useCallback(() => {
    while (running.current < CONCURRENT_FILES) {
      const next = locals.current.find((upload) => upload.state === 'waiting');
      if (!next) return;
      next.state = 'uploading';
      next.failure = null;
      next.progress = 0;
      running.current += 1;
      void send(next)
        .then(
          () => {
            next.state = 'sent';
          },
          (error: unknown) => {
            if ((error as { name?: string }).name === 'AbortError') return;
            next.state = 'failed';
            next.final = error instanceof Unsuitable;
            next.failure =
              error instanceof UploadFailure
                ? error.message
                : failureMessage(error, 'The upload was interrupted. Check your connection and try again.');
            // Whatever arrived is of no use without the rest.
            abandon(next);
          },
        )
        .finally(() => {
          next.abort = null;
          running.current -= 1;
          render();
          pump();
        });
      render();
    }
  }, [send, abandon, render]);

  const add = useCallback(
    (files: Iterable<File>) => {
      for (const file of files) {
        locals.current.push({
          key: `local-${crypto.randomUUID()}`,
          file,
          uploadId: null,
          ticket: null,
          final: false,
          state: 'waiting',
          progress: 0,
          failure: null,
          abort: null,
        });
      }
      render();
      pump();
    },
    [pump, render],
  );

  // Warn before closing the page with files still on their way.
  const sending = locals.current.some((upload) => upload.state === 'waiting' || upload.state === 'uploading');
  useEffect(() => {
    if (!sending) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [sending]);

  // Rebuilt on every render: there are never many, and both sources change often.
  const entries: UploadEntry[] = [];
  const claimed = new Set<string>();
  const now = Date.now();
  /** True for an upload that should have moved on by now, so that the person can nudge it. */
  const stalled = (record: UploadDoc<Timestamp | null>) => {
    const age = now - (record.updatedAt?.toMillis() ?? now);
    return (record.status === 'uploaded' && age > STALLED_WAITING_MS) || (record.status === 'processing' && age > STALLED_PROCESSING_MS);
  };
  for (const upload of locals.current) {
    const record = upload.uploadId ? remote.get(upload.uploadId) : undefined;
    if (upload.uploadId) claimed.add(upload.uploadId);
    let state: UploadState = upload.state === 'sent' ? 'processing' : upload.state;
    let failure = upload.failure;
    if (upload.state === 'sent' && record) {
      if (record.status === 'ready' || record.status === 'duplicate' || record.status === 'failed') state = record.status;
      failure = record.failure;
      if (stalled(record)) [state, failure] = ['failed', STALLED_MESSAGE];
    }
    entries.push({
      key: upload.key,
      uploadId: upload.uploadId,
      fileName: upload.file.name,
      bytes: upload.file.size,
      state,
      progress: upload.progress,
      failure,
      canRetry: !upload.final,
    });
  }
  // Uploads from an earlier visit, or from another of this person's devices.
  for (const [uploadId, record] of remote) {
    if (claimed.has(uploadId)) continue;
    const age = now - (record.updatedAt?.toMillis() ?? now);
    let state: UploadState =
      record.status === 'uploading'
        ? age < ELSEWHERE_MS
          ? 'elsewhere'
          : 'interrupted'
        : record.status === 'uploaded'
          ? 'processing'
          : record.status;
    let failure = state === 'interrupted' ? 'This upload did not finish. Add the file again.' : record.failure;
    if (stalled(record)) [state, failure] = ['failed', STALLED_MESSAGE];
    entries.push({
      key: uploadId,
      uploadId,
      fileName: record.fileName,
      bytes: record.bytes,
      state,
      progress: 0,
      failure,
      // The file itself is no longer to hand, but one that got as far as the server can be prepared again.
      canRetry: state === 'failed',
    });
  }

  // Whether something is stalled depends on the clock, so look again now and then while anything is being prepared.
  const preparing = entries.some((entry) => entry.state === 'processing');
  useEffect(() => {
    if (!preparing) return;
    const timer = setInterval(render, 20_000);
    return () => clearInterval(timer);
  }, [preparing, render]);

  const forget = useCallback(
    (key: string) => {
      const local = locals.current.find((upload) => upload.key === key);
      local?.abort?.abort();
      locals.current = locals.current.filter((upload) => upload.key !== key);
      abandon(local ?? { uploadId: key, ticket: null });
    },
    [abandon],
  );

  const dismiss = useCallback(
    (key: string) => {
      forget(key);
      render();
    },
    [forget, render],
  );

  const retry = useCallback(
    (key: string) => {
      const local = locals.current.find((upload) => upload.key === key);
      if (local && local.state === 'failed') {
        // It never fully arrived, so it is sent again from the start.
        local.state = 'waiting';
        render();
        pump();
        return;
      }
      // It arrived but could not be prepared. The server still has it, so only the preparing is repeated.
      const uploadId = local ? local.uploadId : key;
      if (uploadId) void completeUpload({ libraryId, uploadId }).catch(() => {});
    },
    [libraryId, pump, render],
  );

  const latestEntries = useRef(entries);
  latestEntries.current = entries;
  const clearFinished = useCallback(() => {
    for (const entry of latestEntries.current) {
      if (entry.state === 'ready' || entry.state === 'duplicate') forget(entry.key);
    }
    render();
  }, [forget, render]);

  const actions = useMemo(() => ({ add, retry, dismiss, clearFinished }), [add, retry, dismiss, clearFinished]);
  return (
    <ActionsContext.Provider value={actions}>
      <EntriesContext.Provider value={entries}>{children}</EntriesContext.Provider>
    </ActionsContext.Provider>
  );
}

export function useUploadActions(): UploadActions {
  const value = useContext(ActionsContext);
  if (!value) throw new Error('useUploadActions must be used inside UploadProvider');
  return value;
}

export function useUploadEntries(): UploadEntry[] {
  const value = useContext(EntriesContext);
  if (!value) throw new Error('useUploadEntries must be used inside UploadProvider');
  return value;
}
