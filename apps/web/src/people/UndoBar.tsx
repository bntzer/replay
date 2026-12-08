import { useEffect, useState } from 'react';
import { failureMessage, undoEdit } from '../data/actions.ts';
import { useLibrary } from '../data/LibraryProvider.tsx';

export interface Done {
  /** In the order they were made. None for a change that cannot be undone, such as a deletion. */
  editIds: string[];
  message: string;
}

/** How long a change can be undone from the note that says it was made. */
const SHOWN_MS = 10_000;

/** A note along the bottom saying what was just changed, with a way to take it back. */
export function UndoBar({ done, onClose }: { done: Done | null; onClose: () => void }) {
  const { libraryId } = useLibrary();
  const [state, setState] = useState<'shown' | 'undoing' | string>('shown');

  useEffect(() => {
    setState('shown');
    if (!done) return;
    const timer = setTimeout(onClose, SHOWN_MS);
    return () => clearTimeout(timer);
  }, [done, onClose]);

  if (!done) return null;
  const undo = async () => {
    setState('undoing');
    try {
      for (const editId of [...done.editIds].reverse()) await undoEdit({ libraryId, editId });
      onClose();
    } catch (caught) {
      setState(failureMessage(caught, 'Could not undo that. Check your connection and try again.'));
    }
  };

  return (
    <div role="status" className="fixed inset-x-0 bottom-4 z-[60] flex justify-center px-4">
      <div className="flex max-w-lg items-center gap-4 rounded-xl bg-stone-800 py-2.5 pr-2 pl-4 text-sm shadow-2xl ring-1 ring-white/10">
        <p className="min-w-0 flex-1">{state === 'shown' || state === 'undoing' ? done.message : state}</p>
        {done.editIds.length > 0 ? (
          <button type="button" onClick={undo} disabled={state === 'undoing'} className="rounded-lg px-3 py-1.5 font-medium text-amber-300 hover:bg-stone-700 disabled:opacity-50">
            {state === 'undoing' ? 'Undoing…' : 'Undo'}
          </button>
        ) : (
          <button type="button" onClick={onClose} className="rounded-lg px-3 py-1.5 text-stone-300 hover:bg-stone-700">
            OK
          </button>
        )}
      </div>
    </div>
  );
}
