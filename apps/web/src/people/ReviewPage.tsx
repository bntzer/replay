import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router';
import { UNNAMED } from '@replay/shared';
import { confirmFaces, failureMessage, nameFaces, rejectFaces, splitPerson } from '../data/actions.ts';
import { useFacesToCheck } from '../data/faces.ts';
import { useLibrary } from '../data/LibraryProvider.tsx';
import { Page } from '../stream/StreamPage.tsx';
import type { Face } from '../data/faces.ts';
import { BackIcon, Button, CloseIcon, ErrorNote, Osd, SearchIcon, Spinner } from '../ui.tsx';
import { FaceInPhoto, FacePhoto } from './FaceImage.tsx';
import { NameField, type Who } from './NameField.tsx';
import { UndoBar, type Done } from './UndoBar.tsx';

/** Faces shown at once: enough to sweep through quickly, few enough to look at each. */
const BATCH = 48;

/**
 * "Is this Erin?": the faces the clustering put with someone and nobody has
 * checked, least sure first. Tap the ones that are not them, then say the
 * rest are. Each batch teaches the clustering who they are.
 */
export function ReviewPage() {
  const { id = '' } = useParams();
  const { libraryId, people } = useLibrary();
  const faces = useFacesToCheck(libraryId, id);
  const [not, setNot] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [splitting, setSplitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<Done | null>(null);
  const closeDone = useCallback(() => setDone(null), []);
  const [looking, setLooking] = useState<Face | null>(null);
  const closeLook = useCallback(() => setLooking(null), []);
  const name = people[id]?.name || UNNAMED;

  const batch = useMemo(() => faces?.slice(0, BATCH) ?? [], [faces]);
  const batchKey = batch.map((face) => face.id).join();
  useEffect(() => {
    setNot(new Set());
    setSplitting(false);
  }, [batchKey]);

  const toggle = (faceId: string) =>
    setNot((current) => {
      const next = new Set(current);
      if (!next.delete(faceId)) next.add(faceId);
      return next;
    });

  const settle = async () => {
    setBusy(true);
    setError(null);
    const yes = batch.filter((face) => !not.has(face.id)).map((face) => face.id);
    const no = [...not];
    try {
      const results = await Promise.all([
        yes.length > 0 ? confirmFaces({ libraryId, personId: id, faceIds: yes }) : null,
        no.length > 0 ? rejectFaces({ libraryId, personId: id, faceIds: no }) : null,
      ]);
      const editIds = results.flatMap((result) => (result?.data.editId ? [result.data.editId] : []));
      const parts = [yes.length > 0 ? `${yes.length} confirmed` : '', no.length > 0 ? `${no.length} taken off` : ''].filter(Boolean);
      if (editIds.length > 0) setDone({ editIds, message: `${parts.join(', ')}.` });
    } catch (caught) {
      setError(failureMessage(caught, 'Could not save. Check your connection and try again.'));
    } finally {
      setBusy(false);
    }
  };

  /** The faces tapped are one other person: someone already here, someone new, or a group to name later. */
  const split = async (who: Who | null) => {
    setBusy(true);
    setError(null);
    const faceIds = [...not];
    try {
      const { data } =
        who && 'personId' in who
          ? await nameFaces({ libraryId, faceIds, personId: who.personId })
          : await splitPerson({ libraryId, faceIds, ...(who ? { name: who.name } : {}) });
      if (data.editId) setDone({ editIds: [data.editId], message: `Moved ${faceIds.length} to ${who?.name ?? 'a new person'}.` });
    } catch (caught) {
      setError(failureMessage(caught, 'Could not save. Check your connection and try again.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Page>
      <div className="flex items-center gap-2 pt-4">
        <Link to={`/people/${id}`} aria-label={`Back to ${name}`} className="-ml-2 flex size-10 shrink-0 items-center justify-center rounded-md text-ink hover:bg-label/40">
          <BackIcon />
        </Link>
        <div className="min-w-0 flex-1">
          <h1 className="truncate font-display text-3xl font-bold tracking-wide uppercase sm:text-4xl">Is this {name}?</h1>
          <p className="text-sm text-pencil">
            {faces === null ? '' : faces.length === 0 ? 'Nothing left to check.' : `${faces.length.toLocaleString()} to check, least sure first. Tap any that are not ${name}.`}
          </p>
        </div>
      </div>

      {faces === null ? (
        <Spinner />
      ) : faces.length === 0 ? (
        <p className="mx-auto max-w-md py-20 text-center text-pencil">
          Every face put with {name} has been looked at. <Link to={`/people/${id}`} className="text-accent hover:underline">Back to {name}</Link>
        </p>
      ) : (
        <>
          <ul className="grid grid-cols-3 gap-2 pt-6 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 xl:grid-cols-8">
            {batch.map((face) => {
              const rejected = not.has(face.id);
              return (
                <li key={face.id} className="relative">
                  <button
                    type="button"
                    onClick={() => toggle(face.id)}
                    aria-pressed={rejected}
                    aria-label={`${rejected ? 'Not' : 'Is'} ${name}${face.year ? `, ${face.year}` : ''}`}
                    className="relative block w-full overflow-hidden rounded border-[1.5px] border-ink shadow-hard-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                  >
                    <FaceInPhoto face={face} className={`aspect-square w-full ${rejected ? 'opacity-30 grayscale' : ''}`} />
                    {rejected && (
                      <span className="absolute inset-0 flex items-center justify-center text-danger">
                        <CloseIcon className="size-10" />
                      </span>
                    )}
                    {face.year && <Osd className="absolute bottom-1 left-1 rounded-xs border border-ink bg-label px-1 text-[10px] text-ink">{face.year}</Osd>}
                  </button>
                  <button
                    type="button"
                    onClick={() => setLooking(face)}
                    aria-label="See the whole photo"
                    title="See the whole photo"
                    className="absolute top-1 right-1 rounded-full border border-ink bg-page/90 p-1.5 text-ink hover:bg-label focus-visible:outline-2 focus-visible:outline-accent"
                  >
                    <SearchIcon className="size-4" />
                  </button>
                </li>
              );
            })}
          </ul>
          <div className="sticky bottom-0 mt-6 flex flex-wrap items-center justify-end gap-3 border-t-[1.5px] border-ink bg-paper py-4">
            {error && <ErrorNote>{error}</ErrorNote>}
            {splitting && not.size > 0 && (
              <div className="w-full max-w-xl space-y-2 rounded-md border-[1.5px] border-ink bg-page p-4">
                <p className="text-sm text-pencil">
                  Who are the {not.size} tapped? Choose someone already here, or type a new name. They are taken off {name} either way.
                </p>
                <NameField onPick={split} exclude={id} placeholder="Who are they?" submitLabel="Move" autoFocus />
                <button type="button" onClick={() => void split(null)} disabled={busy} className="text-xs text-pencil hover:text-ink hover:underline">
                  Not sure who. Keep them together as someone to name later
                </button>
              </div>
            )}
            {not.size > 0 && (
              <Button variant="ghost" onClick={() => setNot(new Set())} disabled={busy}>
                Clear
              </Button>
            )}
            {not.size > 0 && (
              <Button onClick={() => setSplitting(!splitting)} aria-expanded={splitting} disabled={busy}>
                {not.size === 1 ? 'That one is someone else' : `Those ${not.size} are one other person`}
              </Button>
            )}
            <Button variant="primary" onClick={settle} disabled={busy}>
              {busy
                ? 'Saving…'
                : not.size === 0
                  ? `All ${batch.length} are ${name}`
                  : not.size === batch.length
                    ? `None of these are ${name}`
                    : `The other ${batch.length - not.size} are ${name}`}
            </Button>
          </div>
        </>
      )}
      <UndoBar done={done} onClose={closeDone} />
      {looking && <FacePhoto face={looking} label={`The photo this face is in${looking.year ? `, ${looking.year}` : ''}`} onClose={closeLook} />}
    </Page>
  );
}
