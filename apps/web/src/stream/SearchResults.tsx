import { useCallback, useMemo } from 'react';
import { Link } from 'react-router';
import {
  bucketLabel,
  eventSpanLabel,
  formatDuration,
  formatTakenDate,
  listBuckets,
  listPeople,
  personLabel,
  searchBuckets,
  searchEvents,
  searchPeople,
  searchTags,
  type PersonSummary,
  type SearchPlan,
} from '@replay/shared';
import { useLibrary } from '../data/LibraryProvider.tsx';
import { thumbUrl } from '../data/media.ts';
import { usePictureSearch, useSearchPlan, type Moment } from '../data/search.ts';
import { FaceImage } from '../people/FaceImage.tsx';
import { ErrorNote, Osd, Spinner } from '../ui.tsx';
import { Viewer } from '../viewer/Viewer.tsx';
import { Grid, VIEWER_STATE } from './Grid.tsx';
import { useViewerParams } from './useViewerParams.ts';

const count = (n: number) => n.toLocaleString();
const MONTH_FORMAT = new Intl.DateTimeFormat(undefined, { month: 'long', timeZone: 'UTC' });

/** "Photos and videos of Erin and Dad in 2012 that look like “at the beach”". */
function describePlan(plan: SearchPlan, people: Readonly<Record<string, PersonSummary>>, byTag: boolean): string {
  const names = plan.people.map((id) => personLabel(people[id]));
  const who = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : (names[0] ?? '');
  let when = '';
  if (plan.years) {
    const { from, to } = plan.years;
    if (from !== to) when = `from ${from} to ${to}`;
    else if (plan.month) when = `in ${MONTH_FORMAT.format(new Date(Date.UTC(from, plan.month - 1, 1)))} ${from}`;
    else when = `in ${from}`;
  }
  const look = byTag ? `tagged ${plan.tags.join(' and ')}` : plan.text ? `that look like “${plan.text}”` : '';
  return [plan.kind === 'video' ? 'Videos' : plan.kind === 'photo' ? 'Photos' : 'Photos and videos', who && `of ${who}`, when, look].filter(Boolean).join(' ');
}

const CHIP = 'flex items-center gap-2 rounded border-[1.5px] border-ink bg-label px-3 py-1.5 text-sm font-medium shadow-hard-sm hover:bg-accent hover:text-white';

/** Places in videos that answer the search, each opening the video there. */
function Moments({ moments, query }: { moments: readonly Moment[]; query: string }) {
  const { libraryId, mediaToken } = useLibrary();
  return (
    <ul className="-mx-1 flex gap-3 overflow-x-auto px-1 pb-2">
      {moments.map(({ item, sec, source, text }) => (
        <li key={item.id} className="w-44 shrink-0">
          <Link to={`?q=${encodeURIComponent(query)}&item=${item.id}&t=${Math.floor(sec)}`} state={VIEWER_STATE} className="group block">
            <div className="relative aspect-video overflow-hidden rounded border-[1.5px] border-ink bg-ink shadow-hard-sm">
              {mediaToken && <img src={thumbUrl(mediaToken, libraryId, item.id)} alt="" loading="lazy" className="size-full object-cover" />}
              <Osd className="absolute right-1 bottom-1 rounded-xs border border-ink bg-label px-1 py-px text-[10px] text-ink">{formatDuration(sec)}</Osd>
            </div>
            <p className="mt-2 line-clamp-2 text-xs text-ink group-hover:text-accent">
              {source === 'speech' && text ? `“${text}”` : formatTakenDate(item)}
            </p>
            {source === 'speech' && <Osd className="text-pencil">{formatTakenDate(item)}</Osd>}
          </Link>
        </li>
      ))}
    </ul>
  );
}

function Heading({ id, children }: { id: string; children: string }) {
  return (
    <h2 id={id} className="mb-3 font-display text-xl font-bold tracking-wide uppercase">
      {children}
    </h2>
  );
}

/** Everything a search finds: people, tags, dates and events at once, and then the photos themselves. */
export function SearchResults({ query }: { query: string }) {
  const { libraryId, mediaToken, favorites, months, events, people, tags } = useLibrary();
  const plan = useSearchPlan(query);
  const pictures = usePictureSearch(query, plan);
  const viewer = useViewerParams();

  const matchingEvents = useMemo(() => searchEvents(events, query), [events, query]);
  const matchingDates = useMemo(() => searchBuckets(listBuckets(months, 'newest'), query), [months, query]);
  const matchingPeople = useMemo(() => {
    const everyone = listPeople({ people });
    const named = new Set(plan.people);
    // Those the query names, then any whose name it could be the start of.
    return [...everyone.filter((person) => named.has(person.id)), ...searchPeople(everyone, query).filter((person) => !named.has(person.id))].slice(0, 12);
  }, [people, plan.people, query]);
  const matchingTags = useMemo(() => {
    const found = [...plan.tags, ...searchTags(tags, query).map((tag) => tag.name)];
    return [...new Set(found)].slice(0, 12);
  }, [tags, plan.tags, query]);

  const items = pictures.state === 'done' ? pictures.items : null;
  const moments = pictures.state === 'done' ? pictures.moments : [];
  // The viewer steps through the photos found, and can open a video found only by a moment.
  const viewable = useMemo(() => {
    if (!items) return null;
    const shown = new Set(items.map((item) => item.id));
    return [...items, ...moments.map((moment) => moment.item).filter((item) => !shown.has(item.id))];
  }, [items, moments]);
  const sections = useMemo(() => (items && items.length > 0 ? [{ key: 'results', title: '', count: items.length, items, ranked: true }] : []), [items]);
  const itemHref = useCallback((item: { id: string }) => `?q=${encodeURIComponent(query)}&item=${item.id}`, [query]);

  const nothing =
    matchingDates.length === 0 &&
    matchingEvents.length === 0 &&
    matchingPeople.length === 0 &&
    matchingTags.length === 0 &&
    (pictures.state === 'idle' || (pictures.state === 'done' && pictures.items.length === 0 && pictures.moments.length === 0));

  return (
    <div className="pt-6">
      <div className="space-y-8">
        {matchingPeople.length > 0 && (
          <section aria-labelledby="people-heading">
            <Heading id="people-heading">People</Heading>
            <ul className="flex flex-wrap gap-2">
              {matchingPeople.map((person) => (
                <li key={person.id}>
                  <Link to={`/people/${person.id}`} className={`${CHIP} py-1 pl-1`}>
                    <FaceImage faceId={person.coverFaceId} className="size-8 rounded-xs border border-ink" />
                    {personLabel(person)} <span className="font-mono text-[11px] opacity-70">{count(person.count)}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        )}

        {matchingTags.length > 0 && (
          <section aria-labelledby="tags-heading">
            <Heading id="tags-heading">Things</Heading>
            <ul className="flex flex-wrap gap-2">
              {matchingTags.map((tag) => (
                <li key={tag}>
                  <Link to={`/?q=${encodeURIComponent(tag)}`} replace className={CHIP}>
                    {tag}
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        )}

        {matchingDates.length > 0 && (
          <section aria-labelledby="dates-heading">
            <Heading id="dates-heading">Dates</Heading>
            <ul className="flex flex-wrap gap-2">
              {matchingDates.slice(0, 36).map(({ bucket, count: n }) => (
                <li key={bucket}>
                  <Link to={`/?jump=${bucket}`} className={CHIP}>
                    {bucketLabel(bucket)} <span className="font-mono text-[11px] opacity-70">{count(n)}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        )}

        {moments.length > 0 && (
          <section aria-labelledby="moments-heading">
            <Heading id="moments-heading">Moments in videos</Heading>
            <Moments moments={moments} query={query} />
          </section>
        )}

        {matchingEvents.length > 0 && (
          <section aria-labelledby="events-heading" className="max-w-3xl">
            <Heading id="events-heading">Events</Heading>
            <ul className="-mt-2 divide-y divide-ink/20">
              {matchingEvents.slice(0, 200).map((event) => (
                <li key={event.key}>
                  <Link to={`/event/${event.key}`} className="group flex items-baseline gap-3 py-3">
                    <span className="min-w-0 flex-1 truncate font-medium group-hover:text-accent">{event.name}</span>
                    <Osd className="shrink-0 text-pencil">{eventSpanLabel(event)}</Osd>
                    <Osd className="w-14 shrink-0 text-right text-pencil">{count(event.count)}</Osd>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>

      {pictures.state !== 'idle' && (
        <section aria-labelledby="photos-heading" className="pt-8">
          <div>
            <h2 id="photos-heading" className="font-display text-xl font-bold tracking-wide uppercase">
              {describePlan(plan, people, pictures.state === 'done' && pictures.method === 'tags')}
            </h2>
            {pictures.state === 'done' && pictures.items.length > 0 && (
              <Osd className="mb-3 block text-pencil">
                {count(pictures.items.length)} found{pictures.scored ? ', closest first' : ', newest first'}
              </Osd>
            )}
          </div>
          {pictures.state === 'loading' ? (
            <Spinner />
          ) : pictures.state === 'failed' ? (
            <div className="max-w-3xl pt-3">
              <ErrorNote>{pictures.message}</ErrorNote>
            </div>
          ) : pictures.items.length === 0 ? (
            <p className="pt-3 text-sm text-pencil">
              {pictures.method === 'picture' ? 'None look like that. Photos can only be found this way once they have been analysed.' : 'None found.'}
            </p>
          ) : (
            <Grid sections={sections} order="newest" libraryId={libraryId} mediaToken={mediaToken} favorites={favorites} itemHref={itemHref} />
          )}
        </section>
      )}

      {nothing && (
        <p className="py-16 text-center text-pencil">
          Nothing matches “{query}”. Try someone’s name, a place, an occasion, or a year.
        </p>
      )}

      {viewer.itemId && <Viewer items={viewable} itemId={viewer.itemId} onShow={viewer.show} onClose={viewer.close} />}
    </div>
  );
}
