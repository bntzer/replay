import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { listPeople, type PersonEntry } from '@replay/shared';
import { useLibrary } from '../data/LibraryProvider.tsx';
import { Page } from '../stream/StreamPage.tsx';
import { BackIcon, Osd, Spinner } from '../ui.tsx';
import { FaceImage } from './FaceImage.tsx';

const count = (n: number) => `${n.toLocaleString()} ${n === 1 ? 'photo' : 'photos'}`;

function PersonTile({ person }: { person: PersonEntry }) {
  return (
    <li>
      <Link to={`/people/${person.id}`} className="group block text-center focus-visible:outline-none">
        <FaceImage
          faceId={person.coverFaceId}
          className="mx-auto aspect-square w-full rounded border-[1.5px] border-ink shadow-hard-sm group-hover:border-accent group-focus-visible:outline-2 group-focus-visible:outline-offset-2 group-focus-visible:outline-accent"
        />
        <p className={`mx-auto mt-2 max-w-full truncate rounded-xs border border-ink px-1.5 text-sm font-medium ${person.name ? 'bg-label' : 'bg-page text-pencil'} group-hover:bg-accent group-hover:text-white`}>
          {person.name || 'Add a name'}
        </p>
        <Osd className="mt-1 block text-pencil">{count(person.count)}</Osd>
      </Link>
    </li>
  );
}

const GRID = 'grid grid-cols-3 gap-x-4 gap-y-6 sm:grid-cols-5 md:grid-cols-6 lg:grid-cols-8 xl:grid-cols-10';

/** Everyone the faces belong to: the named first, then the groups nobody has named yet, biggest first. */
export function PeoplePage() {
  const { people, peopleLoaded } = useLibrary();
  const [showHidden, setShowHidden] = useState(false);
  const all = useMemo(() => listPeople({ people }, { hidden: showHidden }), [people, showHidden]);
  const named = all.filter((person) => person.name);
  const unnamed = all.filter((person) => !person.name);
  const hiddenCount = useMemo(() => listPeople({ people }, { hidden: true }).filter((person) => person.hidden).length, [people]);

  return (
    <Page>
      <div className="flex items-center gap-2 pt-4">
        <Link to="/" aria-label="Back to all photos and videos" className="-ml-2 flex size-10 shrink-0 items-center justify-center rounded-md text-ink hover:bg-label/40">
          <BackIcon />
        </Link>
        <h1 className="flex-1 font-display text-3xl font-bold tracking-wide uppercase sm:text-4xl">People</h1>
        {hiddenCount > 0 && (
          <button type="button" onClick={() => setShowHidden(!showHidden)} aria-pressed={showHidden} className="rounded-md px-3 py-2 text-sm text-pencil hover:bg-label/40 hover:text-ink">
            {showHidden ? 'Leave out hidden people' : `Show ${hiddenCount} hidden`}
          </button>
        )}
      </div>

      {!peopleLoaded ? (
        <Spinner />
      ) : all.length === 0 ? (
        <p className="mx-auto max-w-md py-20 text-center text-pencil">
          Nobody yet. Faces are found as photos and videos are added, and grouped into people overnight.
        </p>
      ) : (
        <>
          {named.length > 0 && (
            <ul className={`${GRID} pt-6`} aria-label="People with names">
              {named.map((person) => (
                <PersonTile key={person.id} person={person} />
              ))}
            </ul>
          )}
          {unnamed.length > 0 && (
            <section aria-labelledby="unnamed-heading" className="pt-10">
              <h2 id="unnamed-heading" className="font-display text-2xl font-bold tracking-wide uppercase">
                Not named yet
              </h2>
              <p className="mb-5 text-sm text-pencil">Faces that look like one person. Give them a name and every photo of them can be found.</p>
              <ul className={GRID}>
                {unnamed.map((person) => (
                  <PersonTile key={person.id} person={person} />
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </Page>
  );
}
