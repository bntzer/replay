import { doc, onSnapshot } from 'firebase/firestore';
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router';
import { listPeople, paths, personLabel, type PeopleReviewDoc } from '@replay/shared';
import { confirmFaces, dismissMerge, failureMessage, mergePeople, rejectFaces, updatePerson } from '../data/actions.ts';
import { useLibrary } from '../data/LibraryProvider.tsx';
import { db } from '../firebase.ts';
import { FaceImage } from '../people/FaceImage.tsx';
import type { Done } from '../people/UndoBar.tsx';
import { Button, ErrorNote, Spinner } from '../ui.tsx';

/** Groups this small that nobody has named are mostly strangers in the background. */
const SMALL_GROUP = 3;
const OUTLIERS_SHOWN = 48;
/** People hidden by one press, so the press finishes in reasonable time. */
const HIDE_AT_ONCE = 100;

function usePeopleReview(libraryId: string): PeopleReviewDoc | null {
  const [review, setReview] = useState<PeopleReviewDoc | null>(null);
  useEffect(
    () =>
      onSnapshot(
        doc(db, paths.peopleReview(libraryId)),
        (snapshot) => setReview((snapshot.data() as PeopleReviewDoc | undefined) ?? { merges: [], outliers: [] }),
        () => setReview({ merges: [], outliers: [] }),
      ),
    [libraryId],
  );
  return review;
}

function Heading({ children }: { children: string }) {
  return <h2 className="pb-3 font-display text-xl font-bold tracking-wide uppercase">{children}</h2>;
}

/** Keeping people tidy: likely doubles, faces that look out of place, and big groups nobody has named. */
export function PeopleQueue({ onDone }: { onDone: (done: Done) => void }) {
  const { libraryId, people } = useLibrary();
  const review = usePeopleReview(libraryId);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const unnamed = useMemo(() => listPeople({ people }).filter((person) => !person.name), [people]);
  const big = unnamed.filter((person) => person.count >= SMALL_GROUP).slice(0, 18);
  const small = unnamed.filter((person) => person.count < SMALL_GROUP);

  const act = async (key: string, run: () => Promise<{ data: unknown }>, message: string) => {
    setBusy(key);
    setError(null);
    try {
      const { data } = await run();
      const editId = (data as { editId?: string | null } | null)?.editId;
      onDone({ editIds: editId ? [editId] : [], message });
    } catch (caught) {
      setError(failureMessage(caught, 'Could not save. Check your connection and try again.'));
    } finally {
      setBusy(null);
    }
  };

  const hideSmall = () =>
    act(
      'hide',
      async () => {
        for (const person of small.slice(0, HIDE_AT_ONCE)) await updatePerson({ libraryId, personId: person.id, changes: { hidden: true } });
        return { data: null };
      },
      `Hid ${Math.min(small.length, HIDE_AT_ONCE)} small groups.`,
    );

  if (review === null) return <Spinner />;
  const merges = review.merges.filter((pair) => people[pair.a] && people[pair.b]);
  const outliers = review.outliers.filter((outlier) => people[outlier.personId]).slice(0, OUTLIERS_SHOWN);

  return (
    <div className="space-y-10">
      {error && <ErrorNote>{error}</ErrorNote>}

      <section>
        <Heading>{merges.length > 0 ? 'The same person?' : 'No people look like doubles.'}</Heading>
        <ul className="space-y-2">
          {merges.map(({ a, b }) => {
            // The named one, or the bigger, is the one kept.
            const weight = (id: string) => (people[id]!.name ? Number.MAX_SAFE_INTEGER / 2 : 0) + people[id]!.count;
            const [into, from] = weight(a) >= weight(b) ? [a, b] : [b, a];
            const key = `${a}|${b}`;
            return (
              <li key={key} className="flex flex-wrap items-center gap-3 rounded-md border-[1.5px] border-ink bg-page p-3 shadow-hard-sm">
                {[into, from].map((id) => (
                  <Link key={id} to={`/people/${id}`} className="flex items-center gap-2 hover:text-accent">
                    <FaceImage faceId={people[id]!.coverFaceId} className="size-12 rounded border border-ink" />
                    <span className="text-sm">
                      {personLabel(people[id])}
                      <span className="block text-xs text-pencil">{people[id]!.count.toLocaleString()} photos</span>
                    </span>
                  </Link>
                ))}
                <div className="ml-auto flex gap-2">
                  <Button variant="ghost" disabled={busy !== null} onClick={() => act(key, () => dismissMerge({ libraryId, a, b }), 'Kept apart.')}>
                    Two people
                  </Button>
                  <Button
                    variant="primary"
                    disabled={busy !== null}
                    onClick={() => act(key, () => mergePeople({ libraryId, from: [from], into }), people[into]!.name ? `Put together as ${people[into]!.name}.` : 'Put together.')}
                  >
                    {busy === key ? 'Saving…' : 'Same person'}
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      </section>

      {outliers.length > 0 && (
        <section>
          <Heading>Faces that look out of place</Heading>
          <ul className="grid grid-cols-2 gap-3 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-8">
            {outliers.map(({ personId, faceId }) => {
              const name = personLabel(people[personId]);
              return (
                <li key={faceId} className="rounded-md border-[1.5px] border-ink bg-page p-2 shadow-hard-sm">
                  <FaceImage faceId={faceId} className="aspect-square w-full rounded border border-ink" />
                  <p className="truncate pt-1.5 text-center text-xs text-pencil">{name}?</p>
                  <div className="flex gap-1 pt-1.5">
                    <Button className="flex-1 px-2" disabled={busy !== null} onClick={() => act(faceId, () => rejectFaces({ libraryId, personId, faceIds: [faceId] }), `Taken off ${name}.`)}>
                      No
                    </Button>
                    <Button className="flex-1 px-2" disabled={busy !== null} onClick={() => act(faceId, () => confirmFaces({ libraryId, personId, faceIds: [faceId] }), `Confirmed ${name}.`)}>
                      Yes
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {big.length > 0 && (
        <section>
          <Heading>Who are these?</Heading>
          <ul className="grid grid-cols-3 gap-x-4 gap-y-6 sm:grid-cols-5 md:grid-cols-6 lg:grid-cols-8 xl:grid-cols-10">
            {big.map((person) => (
              <li key={person.id}>
                <Link to={`/people/${person.id}`} className="group block text-center">
                  <FaceImage faceId={person.coverFaceId} className="aspect-square w-full rounded border-[1.5px] border-ink shadow-hard-sm group-hover:border-accent" />
                  <span className="block pt-1.5 text-xs text-pencil group-hover:text-accent">Name these {person.count.toLocaleString()}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      {small.length > 0 && (
        <section className="flex flex-wrap items-center gap-3">
          <p className="flex-1 text-sm text-pencil">
            {small.length.toLocaleString()} unnamed groups are in only one or two photos: mostly strangers in the background. Hidden, they leave the People page but stay
            in the photos.
          </p>
          <Button disabled={busy !== null} onClick={hideSmall}>
            {busy === 'hide' ? 'Hiding…' : `Hide ${Math.min(small.length, HIDE_AT_ONCE).toLocaleString()}`}
          </Button>
        </section>
      )}
    </div>
  );
}
