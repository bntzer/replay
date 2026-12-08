import { collection, limit, onSnapshot, orderBy, query, where, type Timestamp } from 'firebase/firestore';
import { useEffect, useState, type ReactNode } from 'react';
import { paths, type ItemDoc, type ItemFlag } from '@replay/shared';
import type { Item } from '../data/buckets.ts';
import { useLibrary } from '../data/LibraryProvider.tsx';
import { thumbUrl } from '../data/media.ts';
import { db } from '../firebase.ts';
import { CheckIcon } from '../ui.tsx';

/** A screen of a queue: enough to sweep through, few enough to look at each. */
export const QUEUE_PAGE = 120;

/** Items a queue holds, newest first, kept up to date as they are settled. Null while loading. */
export function useFlagged(libraryId: string, flag: ItemFlag, count = QUEUE_PAGE): Item[] | null {
  const [items, setItems] = useState<Item[] | null>(null);
  useEffect(() => {
    setItems(null);
    return onSnapshot(
      query(collection(db, paths.items(libraryId)), where('flags', 'array-contains', flag), orderBy('takenAt', 'desc'), limit(count)),
      (snapshot) => setItems(snapshot.docs.map((d) => ({ id: d.id, ...(d.data() as ItemDoc<Timestamp>) }))),
      () => setItems([]),
    );
  }, [libraryId, flag, count]);
  return items;
}

/** A thumbnail that can be picked, with a way to open it full size. */
export function PickTile({
  item,
  picked,
  onToggle,
  onOpen,
  badge,
  label,
}: {
  item: Item;
  picked: boolean;
  onToggle: () => void;
  onOpen: () => void;
  badge?: ReactNode;
  label: string;
}) {
  const { libraryId, mediaToken } = useLibrary();
  return (
    <div className="group relative aspect-square overflow-hidden rounded-lg bg-stone-900">
      <button type="button" onClick={onToggle} aria-pressed={picked} aria-label={label} className="block size-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400">
        {mediaToken && <img src={thumbUrl(mediaToken, libraryId, item.id)} crossOrigin="anonymous" alt="" draggable={false} className={`size-full object-cover transition ${picked ? 'scale-90 rounded-md' : ''}`} />}
        <span
          className={`absolute top-1.5 left-1.5 flex size-6 items-center justify-center rounded-full border-2 ${picked ? 'border-amber-400 bg-amber-400 text-stone-950' : 'border-white/70 bg-black/30 text-transparent'}`}
        >
          <CheckIcon className="size-4" />
        </span>
      </button>
      {badge && <span className="pointer-events-none absolute bottom-1.5 left-1.5 rounded bg-black/70 px-1.5 py-0.5 text-[11px] font-medium">{badge}</span>}
      <button
        type="button"
        onClick={onOpen}
        className="absolute right-1.5 bottom-1.5 rounded bg-black/70 px-1.5 py-0.5 text-[11px] text-stone-200 opacity-0 transition group-hover:opacity-100 focus-visible:opacity-100"
      >
        Open
      </button>
    </div>
  );
}
