import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router';
import {
  UNDATED_BUCKET,
  bucketLabel,
  bucketYear,
  compareBuckets,
  formatDuration,
  isResumable,
  listBuckets,
  matchesKind,
  type KindFilter,
  type StreamOrder,
} from '@replay/shared';
import { useItemsById } from '../data/actions.ts';
import { useBuckets, type Item } from '../data/buckets.ts';
import { useLibrary } from '../data/LibraryProvider.tsx';
import { thumbUrl } from '../data/media.ts';
import { ErrorNote, Osd, Panel, STICKER, Segmented, Spinner } from '../ui.tsx';
import { useUploadActions } from '../upload/UploadProvider.tsx';
import { Viewer } from '../viewer/Viewer.tsx';
import { Grid, VIEWER_STATE, displayOrder, type GridHandle, type GridSection } from './Grid.tsx';
import { Header } from './Header.tsx';
import { SearchResults } from './SearchResults.tsx';
import { SelectionBar, useSelection } from './Selection.tsx';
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
        <div className="pointer-events-none fixed inset-3 z-40 flex items-center justify-center rounded-md border-[3px] border-dashed border-accent bg-paper/85">
          <p className="font-display text-3xl font-bold tracking-wide text-accent uppercase">Drop to add to the library</p>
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
      className="fixed top-20 right-0 bottom-4 z-20 flex w-10 touch-none flex-col items-center justify-between py-1 font-mono text-[9px] font-bold select-none sm:w-12 sm:text-[10px]"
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
            className={`rounded-xs px-1 py-px leading-none tabular-nums focus-visible:outline-2 focus-visible:outline-accent ${
              current ? 'border border-ink bg-accent text-white' : 'text-pencil hover:text-ink'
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
      <h2 id="continue-heading" className="mb-3 font-display text-xl font-bold tracking-wide uppercase">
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
                className="group block rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
              >
                <Panel className="relative aspect-video overflow-hidden bg-ink shadow-hard-sm">
                  <img src={thumbUrl(mediaToken, libraryId, id)} crossOrigin="anonymous" alt="" className="size-full object-cover" />
                  <div className="absolute inset-x-0 bottom-0 h-1.5 bg-paper/40">
                    <div className="h-full bg-accent" style={{ width: `${(entry.positionSec / entry.durationSec) * 100}%` }} />
                  </div>
                </Panel>
                <p className="mt-2 truncate text-sm font-medium text-ink group-hover:text-accent">
                  {item.caption || item.event || bucketLabel(item.bucket)}
                </p>
                <Osd className="text-pencil">{formatDuration(entry.durationSec - entry.positionSec)} left</Osd>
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
  const selection = useSelection();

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
          <h1 className="font-display text-3xl font-bold tracking-wide uppercase">Nothing here yet</h1>
          <p className="mt-2 text-pencil">Add photos and videos with the Add button, or drop them onto this page.</p>
        </div>
      ) : (
        <div className="pr-8 sm:pr-10">
          {filter !== 'photo' && <ContinueWatching />}
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 pt-4">
            <Osd className="text-pencil">{library ? `${plural(library.photoCount, 'photo')} · ${plural(library.videoCount, 'video')}` : ''}</Osd>
            <div className="flex flex-wrap gap-2">
              <KindFilterControl value={filter} onChange={setFilter} />
              <Segmented label="Order" options={ORDER_OPTIONS} value={order} onChange={setOrder} />
              <SelectButton onClick={selection.start} />
            </div>
          </div>
          {filter !== 'all' && sections.length === 0 ? (
            <p className="py-20 text-center text-pencil">{NONE_OF_KIND[filter]}</p>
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
              selection={selection.active ? selection : null}
            />
          )}
          <Scrubber marks={marks} active={active ? markLabel(active) : null} onJump={jump} />
        </div>
      )}
      <SelectionBar selection={selection} />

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

/** Starts picking items, to tag, date or delete many at once. */
export function SelectButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className={`${STICKER} rounded bg-page px-2.5 py-1 text-sm font-medium hover:bg-label/40`}>
      Pick
    </button>
  );
}

export function StreamPage() {
  const [params] = useSearchParams();
  const query = (params.get('q') ?? '').trim();
  return <Page>{query ? <SearchResults query={query} /> : <Stream />}</Page>;
}
