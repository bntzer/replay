import { useEffect, useState } from 'react';
import { formatTakenDate } from '@replay/shared';
import { acceptDate, dismissFlags, failureMessage } from '../data/actions.ts';
import type { Item } from '../data/buckets.ts';
import { useLibrary } from '../data/LibraryProvider.tsx';
import { thumbUrl } from '../data/media.ts';
import type { Done } from '../people/UndoBar.tsx';
import { Button, ErrorNote, Spinner } from '../ui.tsx';
import { useFlagged } from './shared.tsx';

function DateRow({ item, onOpen, onDone }: { item: Item; onOpen: () => void; onDone: (done: Done) => void }) {
  const { libraryId, mediaToken } = useLibrary();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const suggestion = item.dateSuggestion ?? null;
  const suggested = suggestion ? formatTakenDate({ takenAt: suggestion.takenAt, datePrecision: suggestion.datePrecision }) : null;

  const act = async (run: () => Promise<{ data: { editId: string | null } }>, message: string) => {
    setBusy(true);
    setError(null);
    try {
      const { data } = await run();
      if (data.editId) onDone({ editIds: [data.editId], message });
    } catch (caught) {
      setError(failureMessage(caught, 'Could not save. Check your connection and try again.'));
      setBusy(false);
    }
  };

  return (
    <li className="flex flex-wrap items-center gap-4 py-3">
      <button type="button" onClick={onOpen} aria-label="Open it" className="size-20 shrink-0 overflow-hidden rounded border-[1.5px] border-ink bg-page shadow-hard-sm">
        {mediaToken && <img src={thumbUrl(mediaToken, libraryId, item.id)} crossOrigin="anonymous" alt="" className="size-full object-cover" />}
      </button>
      <div className="min-w-0 flex-1 text-sm">
        <p className="text-ink">
          {item.takenAt ? `Dated ${formatTakenDate(item)}` : 'Undated'}
          {suggested && (
            <>
              {' '}
              → <span className="font-medium text-accent">{suggested}</span>
            </>
          )}
        </p>
        {suggestion && <p className="text-pencil">{suggestion.reason}.</p>}
        {!suggestion && <p className="text-pencil">The faces in it do not fit its date.</p>}
        {error && <ErrorNote>{error}</ErrorNote>}
      </div>
      <div className="flex gap-2">
        <Button variant="ghost" disabled={busy} onClick={() => act(() => dismissFlags({ libraryId, itemIds: [item.id], flag: 'dateSuspect' }), 'Left as it was.')}>
          Leave it
        </Button>
        {suggestion && (
          <Button variant="primary" disabled={busy} onClick={() => act(() => acceptDate({ libraryId, itemId: item.id }), `Dated ${suggested}.`)}>
            Use {suggested}
          </Button>
        )}
      </div>
    </li>
  );
}

/** Undated photos the faces can date, and dated ones the faces disagree with. */
export function DateQueue({ onOpen, onDone, onItems }: { onOpen: (itemId: string) => void; onDone: (done: Done) => void; onItems: (items: Item[]) => void }) {
  const { libraryId } = useLibrary();
  const items = useFlagged(libraryId, 'dateSuspect', 60);
  useEffect(() => onItems(items ?? []), [items, onItems]);
  if (items === null) return <Spinner />;
  if (items.length === 0) return <p className="py-16 text-center text-pencil">No dates to check.</p>;
  return (
    <div>
      <p className="pb-2 text-sm text-pencil">Worked out from when the same people look the same age in dated photos.</p>
      <ul className="divide-y divide-ink/20">
        {items.map((item) => (
          <DateRow key={item.id} item={item} onOpen={() => onOpen(item.id)} onDone={onDone} />
        ))}
      </ul>
    </div>
  );
}
