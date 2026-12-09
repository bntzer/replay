import { memo, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type Ref } from 'react';
import { Link } from 'react-router';
import { eventKey, formatDuration, formatTakenDate, groupItems, parseTakenAt, type StreamGroup, type StreamOrder } from '@replay/shared';
import type { Item } from '../data/buckets.ts';
import { thumbUrl } from '../data/media.ts';
import { CheckIcon, HeartFilledIcon, LiveIcon, Osd } from '../ui.tsx';

export interface GridSection {
  key: string;
  title: string;
  /** How many items the section holds, known before they load. */
  count: number;
  /** Null until the section has loaded. */
  items: Item[] | null;
  /** Shown in the order given, best first, rather than by date. */
  ranked?: boolean;
}

export interface GridHandle {
  scrollToSection: (key: string) => void;
}

interface GridProps {
  ref?: Ref<GridHandle>;
  sections: GridSection[];
  order: StreamOrder;
  libraryId: string;
  mediaToken: string | null;
  favorites: ReadonlySet<string>;
  /** The address that opens an item. */
  itemHref: (item: Item, sectionKey: string) => string;
  /** Told which sections are on or near the screen, so they can be loaded. */
  onNear?: (keys: string[]) => void;
  /** Told which section is at the top of the screen. */
  onActive?: (key: string | null) => void;
  /** While picking items, tiles select rather than open. */
  selection?: GridSelection | null;
  /** Videos to open part way, by item: "at 0:42" shows on the tile. */
  jumpTo?: ReadonlyMap<string, number>;
}

export interface GridSelection {
  ids: ReadonlySet<string>;
  /** With `extend`, everything shown between the last item picked and this one. */
  pick: (item: Item, extend: boolean, shown: readonly Item[]) => void;
}

const GAP = 8;
const TITLE_HEIGHT = 68;
const GROUP_HEIGHT = 40;
/** Room for the sticky header above whatever is scrolled to. */
const HEADER_OFFSET = 72;

type Row =
  | { kind: 'title'; top: number; height: number; section: number }
  | { kind: 'group'; top: number; height: number; section: number; group: StreamGroup<Item> }
  | { kind: 'tiles'; top: number; height: number; section: number; items: Item[] }
  | { kind: 'placeholder'; top: number; height: number; section: number };

interface Layout {
  rows: Row[];
  sectionTops: number[];
  height: number;
  columns: number;
  tile: number;
}

/** Grouping a big month is not free, and the same loaded page is laid out many times. */
const groupCache = new WeakMap<Item[], Map<StreamOrder, StreamGroup<Item>[]>>();
function groupsOf(items: Item[], order: StreamOrder): StreamGroup<Item>[] {
  let byOrder = groupCache.get(items);
  if (!byOrder) groupCache.set(items, (byOrder = new Map()));
  let groups = byOrder.get(order);
  if (!groups) byOrder.set(order, (groups = groupItems(items, order)));
  return groups;
}

const DAY_FORMAT = new Intl.DateTimeFormat(undefined, { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric' });
/** "Friday, June 12". The month and year are in the section's title above. */
const formatDay = (takenAt: string) => DAY_FORMAT.format(new Date(`${takenAt.slice(0, 10)}T00:00:00Z`));

/** Marks an address as opened from inside the app, so that closing the viewer can simply go back. */
export const VIEWER_STATE = { viewer: true };

/** The items of one section in the order the grid shows them, which is the order the viewer steps through. */
export const displayOrder = (items: Item[], order: StreamOrder): Item[] => groupsOf(items, order).flatMap((group) => group.items);

const hasCaption = (group: StreamGroup<Item>) => group.date.datePrecision === 'day' || group.event !== null;

/**
 * Works out where everything goes. Sections that have not loaded are given the
 * room their item count says they will need, so the page is its full length
 * from the start and the scrubber can jump anywhere in it.
 */
function buildLayout(sections: GridSection[], order: StreamOrder, width: number): Layout {
  const target = width < 640 ? 108 : width < 1280 ? 150 : 176;
  const columns = Math.max(3, Math.floor((width + GAP) / (target + GAP)));
  const tile = (width - GAP * (columns - 1)) / columns;
  const rowHeight = tile + GAP;

  const rows: Row[] = [];
  const sectionTops: number[] = [];
  let top = 0;
  const push = (row: Row) => {
    rows.push(row);
    top += row.height;
  };

  sections.forEach((section, index) => {
    sectionTops.push(top);
    if (section.title) push({ kind: 'title', top, height: TITLE_HEIGHT, section: index });
    if (!section.items) {
      push({ kind: 'placeholder', top, height: Math.ceil(section.count / columns) * rowHeight, section: index });
      return;
    }
    if (section.ranked) {
      for (let i = 0; i < section.items.length; i += columns) {
        push({ kind: 'tiles', top, height: rowHeight, section: index, items: section.items.slice(i, i + columns) });
      }
      return;
    }
    for (const group of groupsOf(section.items, order)) {
      if (hasCaption(group)) push({ kind: 'group', top, height: GROUP_HEIGHT, section: index, group });
      for (let i = 0; i < group.items.length; i += columns) {
        push({ kind: 'tiles', top, height: rowHeight, section: index, items: group.items.slice(i, i + columns) });
      }
    }
  });
  return { rows, sectionTops, height: top, columns, tile };
}

/** Index of the first row that ends below `y`. */
function firstRowBelow(rows: Row[], y: number): number {
  let low = 0;
  let high = rows.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (rows[middle]!.top + rows[middle]!.height <= y) low = middle + 1;
    else high = middle;
  }
  return low;
}

interface TileProps {
  item: Item;
  left: number;
  size: number;
  href: string;
  src: string | null;
  favorite: boolean;
  jumpTo?: number;
  /** Undefined unless items are being picked. */
  selected?: boolean;
  onPick?: (item: Item, extend: boolean) => void;
}

/** The date the way a camcorder burned it into the corner of the frame: "OCT 18 2019", "MAR 1994", "1980S". */
function osdDate(item: Item): string {
  const parts = parseTakenAt(item.takenAt);
  if (!parts || item.datePrecision === 'unknown') return '';
  if (item.datePrecision === 'decade' || item.datePrecision === 'year') return formatTakenDate(item);
  return new Intl.DateTimeFormat(undefined, {
    timeZone: 'UTC',
    year: 'numeric',
    month: 'short',
    day: item.datePrecision === 'day' ? 'numeric' : undefined,
  })
    .format(new Date(Date.UTC(parts.year, parts.month - 1, parts.day)))
    .replace(/,/g, '');
}

const TILE_CLASS =
  'absolute top-0 block overflow-hidden rounded border-[1.5px] border-ink bg-page shadow-hard-sm focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent';

const Tile = memo(function Tile({ item, left, size, href, src, favorite, jumpTo, selected, onPick }: TileProps) {
  const label = `${item.kind === 'video' ? 'Video' : 'Photo'}, ${formatTakenDate(item)}${item.event ? `, ${item.event}` : ''}`;
  const style = { left, width: size, height: size };
  if (onPick) {
    return (
      <button
        type="button"
        aria-label={label}
        aria-pressed={selected}
        onClick={(event) => onPick(item, event.shiftKey)}
        className={`${TILE_CLASS} cursor-default select-none`}
        style={style}
      >
        <TileContent item={item} src={src} favorite={favorite} jumpTo={jumpTo} />
        <span className={`absolute inset-0 ${selected ? 'bg-accent/20 ring-[2.5px] ring-accent ring-inset' : 'hover:bg-label/20'}`} />
        <span
          className={`absolute top-1.5 left-1.5 flex size-6 items-center justify-center rounded-full border-[1.5px] border-ink ${
            selected ? 'bg-accent text-white' : 'bg-page/80'
          }`}
        >
          {selected && <CheckIcon className="size-4" />}
        </span>
      </button>
    );
  }
  return (
    <Link to={href} state={VIEWER_STATE} aria-label={label} className={TILE_CLASS} style={style}>
      <TileContent item={item} src={src} favorite={favorite} jumpTo={jumpTo} />
    </Link>
  );
});

function TileContent({ item, src, favorite, jumpTo }: Pick<TileProps, 'item' | 'src' | 'favorite' | 'jumpTo'>) {
  return (
    <>
      {src && (
        // Fetched with CORS so the service worker may keep a copy of it.
        <img src={src} crossOrigin="anonymous" alt="" decoding="async" draggable={false} className="size-full object-cover" />
      )}
      <Osd className={`absolute bottom-1 left-1.5 truncate text-[10px] text-white [text-shadow:0_0_2px_#000,0_0_2px_#000] ${item.kind === 'video' ? 'max-w-[calc(100%-3.5rem)]' : 'max-w-[calc(100%-0.75rem)]'}`}>
        {osdDate(item)}
      </Osd>
      {item.kind === 'video' && (
        <Osd className="absolute right-1 bottom-1 rounded-xs border border-ink bg-label px-1 py-px text-[10px] text-ink">
          {jumpTo === undefined ? formatDuration(item.durationSec ?? 0) : `at ${formatDuration(jumpTo)}`}
        </Osd>
      )}
      {item.live && <LiveIcon className="absolute top-1.5 left-1.5 size-4 text-white drop-shadow-[0_0_2px_rgb(0_0_0/0.8)]" />}
      {favorite && <HeartFilledIcon className="absolute top-1.5 right-1.5 size-4 text-accent drop-shadow-[0_0_2px_rgb(255_255_255/0.9)]" />}
    </>
  );
}

/**
 * The grid of thumbnails. Only the rows on or near the screen exist in the
 * page, however long the library is.
 */
export function Grid({ ref, sections, order, libraryId, mediaToken, favorites, itemHref, onNear, onActive, selection, jumpTo }: GridProps) {
  const container = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [range, setRange] = useState({ first: 0, last: -1 });

  const layout = useMemo(() => buildLayout(sections, order, width), [sections, order, width]);
  const latest = useRef({ layout, sections, onNear, onActive });
  latest.current = { layout, sections, onNear, onActive };

  /** What is at the top of the screen, so it can be kept there when sections above change height. */
  const anchor = useRef<{ key: string; offset: number } | null>(null);
  const lastNear = useRef('');
  const lastActive = useRef<string | null>(null);

  useLayoutEffect(() => {
    const element = container.current;
    if (!element) return;
    setWidth(element.clientWidth);
    const observer = new ResizeObserver(() => setWidth(element.clientWidth));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // Reads the scroll position and decides which rows to show and which sections to load.
  const measure = useRef(() => {});
  measure.current = () => {
    const element = container.current;
    if (!element) return;
    const { layout, sections, onNear, onActive } = latest.current;
    const { rows } = layout;
    const viewTop = -element.getBoundingClientRect().top;
    const viewHeight = window.innerHeight;

    const first = Math.max(0, firstRowBelow(rows, viewTop - viewHeight * 0.75));
    const last = Math.min(rows.length - 1, firstRowBelow(rows, viewTop + viewHeight * 1.75));
    setRange((current) => (current.first === first && current.last === last ? current : { first, last }));

    const near = new Set<string>();
    for (let i = firstRowBelow(rows, viewTop - viewHeight); i < rows.length && rows[i]!.top < viewTop + viewHeight * 2; i++) {
      near.add(sections[rows[i]!.section]!.key);
    }
    const nearKey = [...near].join(',');
    if (nearKey !== lastNear.current) {
      lastNear.current = nearKey;
      onNear?.([...near]);
    }

    const topRow = rows[Math.min(rows.length - 1, firstRowBelow(rows, viewTop + HEADER_OFFSET))];
    const active = topRow ? sections[topRow.section]!.key : null;
    anchor.current =
      topRow && viewTop > 0 ? { key: active as string, offset: viewTop - layout.sectionTops[topRow.section]! } : null;
    if (active !== lastActive.current) {
      lastActive.current = active;
      onActive?.(active);
    }
  };

  useEffect(() => {
    let frame = 0;
    const onScroll = () => {
      frame ||= requestAnimationFrame(() => {
        frame = 0;
        measure.current();
      });
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
      cancelAnimationFrame(frame);
    };
  }, []);

  // When a section above the screen turns out taller or shorter than estimated,
  // scroll by the difference so that what is being looked at stays put.
  useLayoutEffect(() => {
    const element = container.current;
    const held = anchor.current;
    if (element && held) {
      const index = sections.findIndex((section) => section.key === held.key);
      if (index >= 0) {
        const shift = layout.sectionTops[index]! + held.offset + element.getBoundingClientRect().top;
        if (Math.abs(shift) >= 1) window.scrollBy(0, shift);
      }
    }
    measure.current();
  }, [layout, sections]);

  useImperativeHandle(
    ref,
    () => ({
      scrollToSection(key: string) {
        const element = container.current;
        const { layout, sections } = latest.current;
        const index = sections.findIndex((section) => section.key === key);
        if (!element || index < 0) return;
        const top = element.getBoundingClientRect().top + window.scrollY + layout.sectionTops[index]! - HEADER_OFFSET;
        window.scrollTo({ top: Math.max(0, top), behavior: 'instant' });
      },
    }),
    [],
  );

  const visible = layout.rows.slice(range.first, range.last + 1);
  const pickWith = selection?.pick;
  const onPick = useMemo(
    () => pickWith && ((item: Item, extend: boolean) => pickWith(item, extend, layout.rows.flatMap((row) => (row.kind === 'tiles' ? row.items : [])))),
    [pickWith, layout],
  );

  return (
    <div ref={container} className="relative" style={{ height: layout.height }}>
      {width > 0 &&
        visible.map((row) => {
          const section = sections[row.section]!;
          const style = { top: row.top, height: row.height };
          switch (row.kind) {
            case 'title':
              return (
                <h2
                  key={`title:${section.key}`}
                  className="absolute inset-x-0 flex items-end pb-3 font-display text-3xl font-bold tracking-wide text-ink uppercase sm:text-4xl"
                  style={style}
                >
                  {section.title}
                </h2>
              );
            case 'group':
              return (
                <h3
                  key={`group:${section.key}:${row.group.key}`}
                  className="absolute inset-x-0 flex items-end gap-2 truncate pb-2 text-sm text-pencil"
                  style={style}
                >
                  {row.group.date.datePrecision === 'day' && (
                    <Osd className="shrink-0 text-ink">
                      {formatDay(row.group.date.takenAt as string)}
                    </Osd>
                  )}
                  {row.group.event && (
                    <Link to={`/event/${eventKey(row.group.event)}`} className="truncate font-medium hover:text-accent">
                      {row.group.event}
                    </Link>
                  )}
                </h3>
              );
            case 'placeholder':
              return (
                <div
                  key={`placeholder:${section.key}`}
                  role="status"
                  aria-label={`Loading ${section.title}`}
                  className="absolute inset-x-0 rounded border-[1.5px] border-dashed border-ink/30"
                  style={{ top: row.top, height: Math.max(0, row.height - GAP) }}
                />
              );
            case 'tiles':
              return (
                <div key={`tiles:${section.key}:${row.items[0]!.id}`} className="absolute inset-x-0" style={style}>
                  {row.items.map((item, column) => (
                    <Tile
                      key={item.id}
                      item={item}
                      left={column * (layout.tile + GAP)}
                      size={layout.tile}
                      href={itemHref(item, section.key)}
                      src={mediaToken ? thumbUrl(mediaToken, libraryId, item.id) : null}
                      favorite={favorites.has(item.id)}
                      jumpTo={jumpTo?.get(item.id)}
                      selected={selection ? selection.ids.has(item.id) : undefined}
                      onPick={onPick}
                    />
                  ))}
                </div>
              );
          }
        })}
    </div>
  );
}
