import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { normalizeTag } from '@replay/shared';
import { failureMessage, tagItems } from '../data/actions.ts';
import type { Item } from '../data/buckets.ts';
import { useLibrary } from '../data/LibraryProvider.tsx';
import { CloseIcon, PlusIcon } from '../ui.tsx';

/** What is in the picture, as tags that search for it. Anyone can add one or take one off. */
export function ItemTags({ item }: { item: Item }) {
  const { libraryId, tags: libraryTags } = useLibrary();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const tags = item.tags ?? [];

  const change = async (add: string[], remove: string[]) => {
    setBusy(true);
    setError(null);
    try {
      await tagItems({ libraryId, itemIds: [item.id], add, remove });
    } catch (caught) {
      setError(failureMessage(caught, 'Could not save. Check your connection and try again.'));
    } finally {
      setBusy(false);
    }
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const tag = normalizeTag(text);
    if (!tag) return;
    setText('');
    void change([tag], []);
  };

  if (tags.length === 0 && !editing) {
    return (
      <div className="flex justify-center">
        <button type="button" onClick={() => setEditing(true)} className="flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs text-stone-500 hover:bg-stone-900 hover:text-stone-200">
          <PlusIcon className="size-3.5" /> Add a tag
        </button>
      </div>
    );
  }
  return (
    <div className="space-y-1">
      <ul className="flex flex-wrap items-center justify-center gap-1.5" aria-label="Tags">
        {tags.map((tag) => (
          <li key={tag} className="flex items-center rounded-full bg-stone-900 text-xs text-stone-300">
            <Link to={`/?q=${encodeURIComponent(tag)}`} className={`py-0.5 hover:text-amber-300 ${editing ? 'pr-1 pl-2.5' : 'px-2.5'}`}>
              {tag}
            </Link>
            {editing && (
              <button
                type="button"
                onClick={() => void change([], [tag])}
                disabled={busy}
                aria-label={`Take off “${tag}”`}
                className="mr-0.5 flex size-5 items-center justify-center rounded-full text-stone-500 hover:bg-stone-700 hover:text-stone-100"
              >
                <CloseIcon className="size-3" />
              </button>
            )}
          </li>
        ))}
        <li>
          {editing ? (
            <form onSubmit={submit} className="flex items-center gap-1">
              <input
                value={text}
                onChange={(event) => setText(event.target.value)}
                placeholder="Add a tag"
                aria-label="Tag to add"
                list="viewer-tags"
                autoFocus
                className="w-28 rounded-full border border-stone-700 bg-stone-900 px-2.5 py-0.5 text-xs text-stone-100 placeholder:text-stone-500 focus:border-amber-400 focus:outline-none"
              />
              <datalist id="viewer-tags">
                {libraryTags.slice(0, 200).map((tag) => (
                  <option key={tag.key} value={tag.name} />
                ))}
              </datalist>
              <button type="button" onClick={() => setEditing(false)} className="rounded-full px-2 py-0.5 text-xs text-amber-300 hover:bg-stone-900">
                Done
              </button>
            </form>
          ) : (
            <button type="button" onClick={() => setEditing(true)} className="rounded-full px-2 py-0.5 text-xs text-stone-500 hover:bg-stone-900 hover:text-stone-200">
              Edit tags
            </button>
          )}
        </li>
      </ul>
      {error && <p className="text-center text-xs text-red-300">{error}</p>}
    </div>
  );
}
