import { useEffect, useState } from 'react';
import { FLAG_LABELS, formatTakenDate, type ItemFlag } from '@replay/shared';
import { deleteItems, dismissFlags, failureMessage } from '../data/actions.ts';
import type { Item } from '../data/buckets.ts';
import { useLibrary } from '../data/LibraryProvider.tsx';
import type { Done } from '../people/UndoBar.tsx';
import { Button, ErrorNote, Spinner } from '../ui.tsx';
import { PickTile, QUEUE_PAGE, useFlagged } from './shared.tsx';

/**
 * Pictures put up as one kind of junk. Pick the ones to delete, or say the
 * picked ones are fine; either way they leave the queue.
 */
export function JunkQueue({ flag, onOpen, onDone, onItems }: { flag: ItemFlag; onOpen: (itemId: string) => void; onDone: (done: Done) => void; onItems: (items: Item[]) => void }) {
  const { libraryId } = useLibrary();
  const items = useFlagged(libraryId, flag);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const label = FLAG_LABELS[flag].toLowerCase();

  useEffect(() => {
    setPicked(new Set());
    setConfirming(false);
  }, [flag]);
  useEffect(() => onItems(items ?? []), [items, onItems]);
  // Settled ones drop out of the queue, and out of the picking.
  useEffect(() => {
    if (!items) return;
    setPicked((current) => new Set([...current].filter((id) => items.some((item) => item.id === id))));
  }, [items]);

  const toggle = (id: string) =>
    setPicked((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
      setPicked(new Set());
      setConfirming(false);
    } catch (caught) {
      setError(failureMessage(caught, 'Could not do that. Check your connection and try again.'));
    } finally {
      setBusy(false);
    }
  };

  const remove = () =>
    run(async () => {
      const { data } = await deleteItems({ libraryId, itemIds: [...picked] });
      onDone({ editIds: [], message: `Deleted ${data.deleted}.` });
    });
  const keep = () =>
    run(async () => {
      const { data } = await dismissFlags({ libraryId, itemIds: [...picked], flag });
      if (data.editId) onDone({ editIds: [data.editId], message: `Kept ${data.changed}.` });
    });

  if (items === null) return <Spinner />;
  if (items.length === 0) return <p className="py-16 text-center text-stone-400">Nothing put up as {label}.</p>;

  return (
    <div>
      <p className="pb-4 text-sm text-stone-400">
        Pick the ones to delete, or pick the ones that are fine and keep them. {items.length === QUEUE_PAGE ? `The first ${QUEUE_PAGE} are shown; more follow as these are settled.` : ''}
      </p>
      <ul className="grid grid-cols-3 gap-2 sm:grid-cols-5 lg:grid-cols-8">
        {items.map((item) => (
          <li key={item.id}>
            <PickTile
              item={item}
              picked={picked.has(item.id)}
              onToggle={() => toggle(item.id)}
              onOpen={() => onOpen(item.id)}
              label={`${item.kind === 'video' ? 'Video' : 'Photo'}, ${formatTakenDate(item)}`}
            />
          </li>
        ))}
      </ul>
      <div className="sticky bottom-0 mt-6 flex flex-wrap items-center justify-end gap-3 bg-stone-950/90 py-4 backdrop-blur">
        {error && <ErrorNote>{error}</ErrorNote>}
        <Button variant="ghost" disabled={busy} onClick={() => setPicked(picked.size === items.length ? new Set() : new Set(items.map((item) => item.id)))}>
          {picked.size === items.length ? 'Pick none' : 'Pick all'}
        </Button>
        {confirming ? (
          <>
            <span className="text-sm text-stone-300">
              Delete {picked.size} for everyone, originals too? This cannot be undone.
            </span>
            <Button variant="ghost" disabled={busy} onClick={() => setConfirming(false)}>
              Cancel
            </Button>
            <Button variant="danger" disabled={busy} onClick={remove}>
              {busy ? 'Deleting…' : `Delete ${picked.size}`}
            </Button>
          </>
        ) : (
          <>
            <Button disabled={busy || picked.size === 0} onClick={keep}>
              Keep {picked.size || ''}
            </Button>
            <Button variant="danger" disabled={busy || picked.size === 0} onClick={() => setConfirming(true)}>
              Delete {picked.size || ''}
            </Button>
          </>
        )}
      </div>
    </div>
  );
}
