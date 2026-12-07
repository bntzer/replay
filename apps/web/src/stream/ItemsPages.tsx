import { collection, onSnapshot, query, where, type Timestamp } from 'firebase/firestore';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router';
import { bucketLabel, compareBuckets, eventSpanLabel, matchesKind, paths, type ItemDoc, type StreamOrder } from '@replay/shared';
import { useItemsById } from '../data/actions.ts';
import type { Item } from '../data/buckets.ts';
import { useLibrary } from '../data/LibraryProvider.tsx';
import { db } from '../firebase.ts';
import { BackIcon, Spinner } from '../ui.tsx';
import { Viewer } from '../viewer/Viewer.tsx';
import { Grid, displayOrder, type GridSection } from './Grid.tsx';
import { KindFilterControl, NONE_OF_KIND, Page, ofKind, useKindFilter, useStreamOrder } from './StreamPage.tsx';
import { useViewerParams } from './useViewerParams.ts';

function sectionsFrom(items: Item[], order: StreamOrder): GridSection[] {
  const byBucket = new Map<string, Item[]>();
  for (const item of items) {
    const list = byBucket.get(item.bucket);
    if (list) list.push(item);
    else byBucket.set(item.bucket, [item]);
  }
  return [...byBucket]
    .sort(([a], [b]) => compareBuckets(a, b, order))
    .map(([bucket, list]) => ({ key: bucket, title: bucketLabel(bucket), count: list.length, items: list }));
}

interface ItemsViewProps {
  title: string;
  subtitle?: string;
  /** Null while loading. */
  items: Item[] | null;
  /** False while `items` is only what this device remembers, which may be missing newer ones. */
  fresh?: boolean;
  empty: ReactNode;
}

/** A set of items that is not the whole stream: one event, or someone's favourites. */
function ItemsView({ title, subtitle, items, fresh = true, empty }: ItemsViewProps) {
  const { libraryId, mediaToken, favorites } = useLibrary();
  const viewer = useViewerParams();
  const [order] = useStreamOrder();
  const [filter, setFilter] = useKindFilter();

  // A link straight to something the filter hides shows it, and everything else, rather than nothing.
  const hidden = items?.find((item) => item.id === viewer.itemId && !matchesKind(item, filter));
  useEffect(() => {
    if (hidden) setFilter('all');
  }, [hidden, setFilter]);

  const shown = useMemo(() => items && ofKind(items, filter), [items, filter]);
  const sections = useMemo(() => (shown ? sectionsFrom(shown, order) : []), [shown, order]);
  const ordered = useMemo(() => sections.flatMap((section) => displayOrder(section.items!, order)), [sections, order]);
  const itemHref = useCallback((item: { id: string }) => `?item=${item.id}`, []);

  return (
    <Page>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 pt-4">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <Link to="/" aria-label="Back to all photos and videos" className="-ml-2 flex size-10 shrink-0 items-center justify-center rounded-lg text-stone-300 hover:bg-stone-800">
            <BackIcon />
          </Link>
          <div className="min-w-0">
            <h1 className="truncate font-display text-2xl font-semibold sm:text-3xl">{title}</h1>
            {subtitle && <p className="text-sm text-stone-400">{subtitle}</p>}
          </div>
        </div>
        {items !== null && items.length > 0 && <KindFilterControl value={filter} onChange={setFilter} />}
      </div>

      {items === null ? (
        <Spinner />
      ) : items.length === 0 ? (
        <div className="py-20 text-center text-stone-400">{empty}</div>
      ) : filter !== 'all' && sections.length === 0 ? (
        <p className="py-20 text-center text-stone-400">{NONE_OF_KIND[filter]}</p>
      ) : (
        <Grid sections={sections} order={order} libraryId={libraryId} mediaToken={mediaToken} favorites={favorites} itemHref={itemHref} />
      )}

      {viewer.itemId && (
        <Viewer
          // Not yet confirmed by the server and the item is not among them: wait rather than call it gone.
          items={!hidden && items && (fresh || ordered.some((item) => item.id === viewer.itemId)) ? ordered : null}
          itemId={viewer.itemId}
          onShow={viewer.show}
          onClose={viewer.close}
        />
      )}
    </Page>
  );
}

export function EventPage() {
  const { key = '' } = useParams();
  const { libraryId, events, eventsLoaded } = useLibrary();
  const event = events.find((candidate) => candidate.key === key);
  // Remembered, so that renaming the event while looking at it does not empty the page.
  const name = useRef<string | null>(null);
  name.current = event?.name ?? name.current;
  const eventName = name.current;
  const [items, setItems] = useState<Item[] | null>(null);
  const [fresh, setFresh] = useState(false);

  useEffect(() => {
    if (!eventName) return;
    setItems(null);
    setFresh(false);
    return onSnapshot(
      query(collection(db, paths.items(libraryId)), where('event', '==', eventName)),
      { includeMetadataChanges: true },
      (snapshot) => {
        if (snapshot.empty && snapshot.metadata.fromCache) return;
        setItems(snapshot.docs.map((d) => ({ id: d.id, ...(d.data() as ItemDoc<Timestamp>) })));
        setFresh(!snapshot.metadata.fromCache);
      },
      () => setItems([]),
    );
  }, [libraryId, eventName]);

  const photos = items?.filter((item) => item.kind === 'photo').length ?? 0;
  const videos = (items?.length ?? 0) - photos;
  const parts = [
    event ? eventSpanLabel(event) : '',
    photos > 0 ? `${photos.toLocaleString()} ${photos === 1 ? 'photo' : 'photos'}` : '',
    videos > 0 ? `${videos.toLocaleString()} ${videos === 1 ? 'video' : 'videos'}` : '',
  ].filter(Boolean);

  return (
    <ItemsView
      title={eventName ?? 'Event'}
      subtitle={parts.join(' · ')}
      // No such event, once the list of events is in to say so.
      items={eventName ? items : eventsLoaded ? [] : null}
      fresh={fresh}
      empty="There is nothing filed under this event any more."
    />
  );
}

export function FavoritesPage() {
  const { libraryId, favorites } = useLibrary();
  // Everything that was a favourite at any point during this visit, so that
  // un-hearting one in the viewer does not whisk it away mid-look.
  const [shown, setShown] = useState<string[]>([]);
  useEffect(() => {
    setShown((current) => {
      const added = [...favorites].filter((id) => !current.includes(id));
      return added.length > 0 ? [...current, ...added] : current;
    });
  }, [favorites]);
  const items = useItemsById(libraryId, shown);

  return (
    <ItemsView
      title="Your favourites"
      subtitle="Only you see these."
      items={items}
      empty="Nothing yet. Open a photo or video and tap the heart to keep it here."
    />
  );
}
