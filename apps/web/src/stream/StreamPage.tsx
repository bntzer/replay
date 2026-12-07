import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router';
import {
  UNDATED_BUCKET,
  bucketLabel,
  bucketYear,
  compareBuckets,
  eventSpanLabel,
  formatDuration,
  isResumable,
  listBuckets,
  matchesKind,
  searchBuckets,
  searchEvents,
  type KindFilter,
  type StreamOrder,
} from '@replay/shared';
import { useItemsById } from '../data/actions.ts';
import { useBuckets, type Item } from '../data/buckets.ts';
import { useLibrary } from '../data/LibraryProvider.tsx';
import { thumbUrl } from '../data/media.ts';
import { ErrorNote, Segmented, Spinner } from '../ui.tsx';
import { useUploadActions } from '../upload/UploadProvider.tsx';
import { Viewer } from '../viewer/Viewer.tsx';
import { Grid, VIEWER_STATE, displayOrder, type GridHandle, type GridSection } from './Grid.tsx';
import { Header } from './Header.tsx';
import { FIRST, LAST, useViewerParams } from './useViewerParams.ts';

const ORDER_KEY = 'replay.streamOrder';
const KIND_KEY = 'replay.kindFilter';
const count = (n: number) => n.toLocaleString();
const plural = (n: number, one: string, many = `${one}s`) => `${count(n)} ${n === 1 ? one : many}`;

export function useStreamOrder(): [StreamOrder, (order: StreamOrder) => void] {
  const [order, setOrder] = useState<StreamOrder>(() => (localStorage.getItem(ORDER_KEY) === 'oldest' ? 'oldest' : 'newest'));
  const change = useCallback((next: StreamOrder) => {
    localStorage.setItem(ORDER_KEY, next);
    setOrder(next);
  }, []);
  return [order, change];
}

export function useKindFilter(): [KindFilter, (filter: KindFilter) => void] {
  const [filter, setFilter] = useState<KindFilter>(() => {
    const stored = localStorage.getItem(KIND_KEY);
    return stored === 'photo' || stored === 'video' ? stored : 'all';
  });
  const change = useCallback((next: KindFilter) => {
    localStorage.setItem(KIND_KEY, next);
    setFilter(next);
  }, []);
  return [filter, change];
}

const ORDER_OPTIONS = [
  { value: 'newest', label: 'Newest first' },
  { value: 'oldest', label: 'Oldest first' },
] as const;

const KIND_OPTIONS = [
  { value: 'all', label: 'All' },
  { value: 'photo', label: 'Photos' },
  { value: 'video', label: 'Videos' },
] as const;

export function KindFilterControl({ value, onChange }: { value: KindFilter; onChange: (filter: KindFilter) => void }) {
  return <Segmented label="Show" options={KIND_OPTIONS} value={value} onChange={onChange} />;
}

export const NONE_OF_KIND = { photo: 'There are no photos here.', video: 'There are no videos here.' } as const;

/** Filtering makes a new list, which would defeat the grid's cache of how each loaded page is grouped. */
const filterCache = new WeakMap<Item[], Map<KindFilter, Item[]>>();
export function ofKind(items: Item[], filter: KindFilter): Item[] {
  if (filter === 'all') return items;
  let byFilter = filterCache.get(items);
  if (!byFilter) filterCache.set(items, (byFilter = new Map()));
  let result = byFilter.get(filter);
  if (!result) byFilter.set(filter, (result = items.filter((item) => matchesKind(item, filter))));
  return result;
}

/** The frame every page behind the member gate sits in. Files dropped anywhere on it are uploaded. */
export function Page({ children }: { children: ReactNode }) {
  const { error } = useLibrary();
  const { add } = useUploadActions();
  const [dropping, setDropping] = useState(false);

  const hasFiles = (event: DragEvent) => event.dataTransfer.types.includes('Files');
  return (
    <div
      className="mx-auto min-h-dvh max-w-[120rem] px-4 pb-24"
      onDragOver={(event) => {
        if (!hasFiles(event)) return;
        event.preventDefault();
        setDropping(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropping(false);
      }}
      onDrop={(event) => {
        if (!hasFiles(event)) return;
        event.preventDefault();
        setDropping(false);
        add(Array.from(event.dataTransfer.files));
      }}
    >
      <Header />
      {error && <ErrorNote>{error}</ErrorNote>}
      {children}
      {dropping && (
        <div className="pointer-events-none fixed inset-3 z-40 flex items-center justify-center rounded-2xl border-2 border-dashed border-amber-400 bg-stone-950/80">
          <p className="font-display text-2xl text-amber-300">Drop to add to the library</p>
        </div>
      )}
    </div>
  );
}

interface Mark {
  label: string;
  /** The section to jump to. */
  key: string;
}

/** The rail of years down the side. Tap one, or drag along it, to go there. */
function Scrubber({ marks, active, onJump }: { marks: Mark[]; active: string | null; onJump: (key: string) => void }) {
  const rail = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);
  const last = useRef<string | null>(null);

  const jumpAt = (clientY: number) => {
    const element = rail.current;
    if (!element) return;
    const box = element.getBoundingClientRect();
    const index = Math.round(((clientY - box.top) / box.height) * (marks.length - 1));
    const mark = marks[Math.min(marks.length - 1, Math.max(0, index))];
    if (mark && mark.key !== last.current) {
      last.current = mark.key;
      onJump(mark.key);
    }
  };

  if (marks.length < 2) return null;
  // On a short screen there is not room for every year, so some become dots.
  const step = Math.ceil(marks.length / 28);

  return (
    <nav
      ref={rail}
      aria-label="Jump to a year"
      className="fixed top-20 right-0 bottom-4 z-20 flex w-10 touch-none flex-col items-center justify-between py-1 text-[10px] select-none sm:w-12 sm:text-xs"
      onPointerDown={(event) => {
        dragging.current = true;
        last.current = null;
        event.currentTarget.setPointerCapture(event.pointerId);
        jumpAt(event.clientY);
      }}
      onPointerMove={(event) => dragging.current && jumpAt(event.clientY)}
      onPointerUp={() => (dragging.current = false)}
      onPointerCancel={() => (dragging.current = false)}
    >
      {marks.map((mark, index) => {
        const current = mark.label === active;
        return (
          <button
            key={mark.key}
            type="button"
            // Dragging is handled by the rail. This is for the keyboard and for screen readers.
            onClick={(event) => event.detail === 0 && onJump(mark.key)}
            aria-current={current ? 'true' : undefined}
            aria-label={mark.label}
            className={`rounded px-1 leading-none tabular-nums focus-visible:outline-2 focus-visible:outline-amber-400 ${
              current ? 'font-semibold text-amber-400' : 'text-stone-500 hover:text-stone-200'
            }`}
          >
            {index % step === 0 || current ? mark.label : '·'}
          </button>
        );
      })}
    </nav>
  );
}

const markLabel = (bucket: string) =>
  bucket === UNDATED_BUCKET ? 'Undated' : bucket.endsWith('s') ? bucket : String(bucketYear(bucket));

/** Videos started and not finished, most recent first. */
function ContinueWatching() {
  const { libraryId, progress, mediaToken } = useLibrary();
  const resumable = useMemo(
    () =>
      [...progress.entries()]
        .filter(([, entry]) => isResumable(entry))
        // A write still waiting for the server's timestamp is the newest there is.
        .sort(([, a], [, b]) => (b.updatedAt?.toMillis() ?? Infinity) - (a.updatedAt?.toMillis() ?? Infinity))
        .slice(0, 8),
    [progress],
  );
  const items = useItemsById(libraryId, resumable.map(([id]) => id));
  const byId = new Map((items ?? []).map((item) => [item.id, item]));
  const shown = resumable.filter(([id]) => byId.has(id));
  if (shown.length === 0 || !mediaToken) return null;

  return (
    <section aria-labelledby="continue-heading" className="pt-4">
      <h2 id="continue-heading" className="mb-3 text-sm font-medium text-stone-400">
        Continue watching
      </h2>
      <ul className="-mx-4 flex gap-3 overflow-x-auto px-4 pb-2 [scrollbar-width:thin]">
        {shown.map(([id, entry]) => {
          const item = byId.get(id)!;
          return (
            <li key={id} className="w-44 shrink-0 sm:w-56">
              <Link
                to={`/?item=${id}&b=${item.bucket}`}
                state={VIEWER_STATE}
                className="group block rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400"
              >
                <div className="relative aspect-video overflow-hidden rounded-lg bg-stone-900">
                  <img src={thumbUrl(mediaToken, libraryId, id)} crossOrigin="anonymous" alt="" className="size-full object-cover" />
                  <div className="absolute inset-x-0 bottom-0 h-1 bg-white/20">
                    <div className="h-full bg-amber-400" style={{ width: `${(entry.positionSec / entry.durationSec) * 100}%` }} />
                  </div>
                </div>
                <p className="mt-1.5 truncate text-sm text-stone-200 group-hover:text-amber-300">
                  {item.caption || item.event || bucketLabel(item.bucket)}
                </p>
                <p className="text-xs text-stone-500">{formatDuration(entry.durationSec - entry.positionSec)} left</p>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function Stream() {
  const { libraryId, library, months, store, mediaToken, favorites } = useLibrary();
  const viewer = useViewerParams();
  const [params, setParams] = useSearchParams();
  const [order, setOrder] = useStreamOrder();
  const [filter, setFilter] = useKindFilter();
  const [near, setNear] = useState<string[]>([]);
  const [active, setActive] = useState<string | null>(null);
  const grid = useRef<GridHandle>(null);

  const buckets = useMemo(() => (months ? listBuckets(months, order, filter) : null), [months, order, filter]);
  const isEmpty = months !== null && listBuckets(months, order).length === 0;

  // Scrolling fast passes many pages. Only the ones still near the screen a moment later are loaded.
  const nearTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onNear = useCallback((keys: string[]) => {
    if (nearTimer.current) clearTimeout(nearTimer.current);
    nearTimer.current = setTimeout(() => setNear(keys), 120);
  }, []);
  useEffect(() => () => clearTimeout(nearTimer.current ?? undefined), []);

  const wanted = useMemo(
    () => (viewer.bucket && !near.includes(viewer.bucket) ? [...near, viewer.bucket] : near),
    [near, viewer.bucket],
  );
  const version = useBuckets(store, wanted);

  const sections = useMemo<GridSection[]>(
    () =>
      (buckets ?? [])
        .map(({ bucket, count }) => {
          const loaded = store.items(bucket);
          const items = loaded && ofKind(loaded, filter);
          return { key: bucket, title: bucketLabel(bucket), count: items?.length ?? count, items };
        })
        // An older summary cannot say which pages hold the kind asked for, so some only turn out empty once loaded.
        .filter((section) => section.items === null || section.items.length > 0),
    // `version` changes whenever a page's contents do.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [buckets, store, version, filter],
  );

  const marks = useMemo(() => {
    const result: Mark[] = [];
    for (const { key } of sections) {
      const label = markLabel(key);
      if (result.at(-1)?.label !== label) result.push({ label, key });
    }
    return result;
  }, [sections]);

  const itemHref = useCallback((item: { id: string }, sectionKey: string) => `/?item=${item.id}&b=${sectionKey}`, []);
  const jump = useCallback((key: string) => grid.current?.scrollToSection(key), []);

  // Changing the filter keeps to the same time, or the nearest after it that has anything of that kind.
  const shownFilter = useRef(filter);
  useEffect(() => {
    if (shownFilter.current === filter) return;
    shownFilter.current = filter;
    if (!active || sections.some((section) => section.key === active)) return;
    const next = sections.find((section) => compareBuckets(section.key, active, order) > 0) ?? sections.at(-1);
    // After the grid has laid itself out. Not cancelled when `active` changes, which the grid reports at once.
    if (next) requestAnimationFrame(() => jump(next.key));
  }, [filter, sections, active, order, jump]);

  // `?jump=<bucket>` is how search results send people to a date.
  const jumpTo = params.get('jump');
  const ready = buckets !== null;
  // A date the filter hides is shown with everything else, rather than not gone to.
  const jumpFiltered = jumpTo !== null && ready && filter !== 'all' && !sections.some((section) => section.key === jumpTo);
  useEffect(() => {
    if (jumpFiltered) setFilter('all');
  }, [jumpFiltered, setFilter]);
  useEffect(() => {
    if (!jumpTo || !ready || jumpFiltered) return;
    // After the grid has laid itself out.
    const frame = requestAnimationFrame(() => {
      jump(jumpTo);
      setParams(
        (current) => {
          const next = new URLSearchParams(current);
          next.delete('jump');
          return next;
        },
        { replace: true },
      );
    });
    return () => cancelAnimationFrame(frame);
  }, [jumpTo, ready, jumpFiltered, jump, setParams]);

  // The viewer steps through one page of the stream at a time, then on to the next.
  const { itemId, bucket: viewerBucket, show, close } = viewer;
  const pageItems = viewerBucket ? store.items(viewerBucket) : null;
  const pageFresh = viewerBucket ? store.isFresh(viewerBucket) : false;

  // A link straight to something the filter hides shows it, and everything else, rather than nothing.
  const hidden = pageItems?.find((item) => item.id === itemId && !matchesKind(item, filter));
  useEffect(() => {
    if (hidden) setFilter('all');
  }, [hidden, setFilter]);

  const viewerItems = useMemo(() => {
    if (!pageItems) return null;
    const ordered = displayOrder(ofKind(pageItems, filter), order);
    // What this device remembers may be behind. Wait for the server before deciding that an item is gone.
    const named = itemId !== null && itemId !== FIRST && itemId !== LAST;
    if (!pageFresh && named && !ordered.some((item) => item.id === itemId)) return null;
    return ordered;
  }, [pageItems, pageFresh, order, itemId, filter]);
  useEffect(() => {
    if ((itemId !== FIRST && itemId !== LAST) || !viewerItems) return;
    const target = itemId === FIRST ? viewerItems[0] : viewerItems.at(-1);
    if (target) show(target.id);
    else close();
  }, [itemId, viewerItems, show, close]);

  const sectionIndex = useMemo(() => sections.findIndex((section) => section.key === viewerBucket), [sections, viewerBucket]);
  const onEdge = useCallback(
    (direction: -1 | 1) => {
      const next = sectionIndex < 0 ? undefined : sections[sectionIndex + direction];
      if (next) show(direction > 0 ? FIRST : LAST, next.key);
    },
    [sections, sectionIndex, show],
  );
  const beyond = useMemo(
    () => ({ before: sectionIndex > 0, after: sectionIndex >= 0 && sectionIndex < sections.length - 1 }),
    [sections, sectionIndex],
  );

  // Keep the grid behind the viewer on the page being looked at, so closing it lands nearby. Opening an
  // item from the grid leaves the grid where it was; arriving by a link to an item brings the grid to it.
  const viewerOpen = itemId !== null;
  const arrivedByLink = !viewer.openedHere;
  const followed = useRef<string | null>(null);
  useEffect(() => {
    if (!viewerOpen || !ready) {
      if (!viewerOpen) followed.current = null;
      return;
    }
    if (viewerBucket && (followed.current ? followed.current !== viewerBucket : arrivedByLink)) {
      // After the grid has laid itself out.
      const frame = requestAnimationFrame(() => {
        followed.current = viewerBucket;
        jump(viewerBucket);
      });
      return () => cancelAnimationFrame(frame);
    }
    followed.current = viewerBucket;
  }, [viewerOpen, viewerBucket, arrivedByLink, ready, jump]);

  if (buckets === null) return <Spinner label="Loading the library" />;

  return (
    <>
      {isEmpty ? (
        <div className="py-24 text-center">
          <h1 className="font-display text-2xl">Nothing here yet</h1>
          <p className="mt-2 text-stone-400">Add photos and videos with the Add button, or drop them onto this page.</p>
        </div>
      ) : (
        <div className="pr-8 sm:pr-10">
          {filter !== 'photo' && <ContinueWatching />}
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 pt-4">
            <p className="text-sm text-stone-400">
              {library ? `${plural(library.photoCount, 'photo')} · ${plural(library.videoCount, 'video')}` : ''}
            </p>
            <div className="flex flex-wrap gap-2">
              <KindFilterControl value={filter} onChange={setFilter} />
              <Segmented label="Order" options={ORDER_OPTIONS} value={order} onChange={setOrder} />
            </div>
          </div>
          {filter !== 'all' && sections.length === 0 ? (
            <p className="py-20 text-center text-stone-400">{NONE_OF_KIND[filter]}</p>
          ) : (
            <Grid
              ref={grid}
              sections={sections}
              order={order}
              libraryId={libraryId}
              mediaToken={mediaToken}
              favorites={favorites}
              itemHref={itemHref}
              onNear={onNear}
              onActive={setActive}
            />
          )}
          <Scrubber marks={marks} active={active ? markLabel(active) : null} onJump={jump} />
        </div>
      )}

      {itemId && (
        <Viewer
          items={itemId === FIRST || itemId === LAST || hidden ? null : viewerItems}
          itemId={itemId}
          onShow={show}
          onEdge={onEdge}
          beyond={beyond}
          onClose={close}
          onMoved={(bucket) => show(itemId, bucket)}
        />
      )}
    </>
  );
}

function SearchResults({ query }: { query: string }) {
  const { months, events } = useLibrary();
  const matchingEvents = useMemo(() => searchEvents(events, query), [events, query]);
  const matchingDates = useMemo(() => searchBuckets(listBuckets(months, 'newest'), query), [months, query]);

  return (
    <div className="mx-auto max-w-3xl pt-6">
      {matchingDates.length > 0 && (
        <section aria-labelledby="dates-heading">
          <h2 id="dates-heading" className="mb-3 text-sm font-medium text-stone-400">
            Dates
          </h2>
          <ul className="flex flex-wrap gap-2">
            {matchingDates.slice(0, 36).map(({ bucket, count: items }) => (
              <li key={bucket}>
                <Link to={`/?jump=${bucket}`} className="block rounded-full bg-stone-900 px-4 py-2 text-sm hover:bg-stone-800 hover:text-amber-300">
                  {bucketLabel(bucket)} <span className="text-stone-500">{count(items)}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      {matchingEvents.length > 0 && (
        <section aria-labelledby="events-heading" className="pt-8">
          <h2 id="events-heading" className="mb-1 text-sm font-medium text-stone-400">
            Events
          </h2>
          <ul className="divide-y divide-stone-800">
            {matchingEvents.slice(0, 200).map((event) => (
              <li key={event.key}>
                <Link to={`/event/${event.key}`} className="group flex items-baseline gap-3 py-3">
                  <span className="min-w-0 flex-1 truncate font-medium group-hover:text-amber-300">{event.name}</span>
                  <span className="shrink-0 text-sm text-stone-400">{eventSpanLabel(event)}</span>
                  <span className="w-14 shrink-0 text-right text-sm text-stone-500 tabular-nums">{count(event.count)}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      {matchingDates.length === 0 && matchingEvents.length === 0 && (
        <p className="py-16 text-center text-stone-400">
          No events or dates match “{query}”. Try the name of a trip or an occasion, or a year.
        </p>
      )}
    </div>
  );
}

export function StreamPage() {
  const [params] = useSearchParams();
  const query = (params.get('q') ?? '').trim();
  return <Page>{query ? <SearchResults query={query} /> : <Stream />}</Page>;
}
