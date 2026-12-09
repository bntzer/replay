import { useCallback, useMemo, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { normalizeTag, paths, type TagEntry, type TagsSummaryDoc } from '@replay/shared';
import { blockTag, failureMessage, renameTag } from '../data/actions.ts';
import { useLibrary } from '../data/LibraryProvider.tsx';
import { useLiveDoc } from '../data/useLiveDoc.ts';
import { UndoBar, type Done } from '../people/UndoBar.tsx';
import { Button, ErrorNote, Input, Spinner } from '../ui.tsx';

const items = (n: number) => `${n.toLocaleString()} ${n === 1 ? 'item' : 'items'}`;

/** Every tag in the library: renaming, merging and blocking the ones the analysis gets wrong. */
export function TagsTab() {
  const { libraryId, tags } = useLibrary();
  const summary = useLiveDoc<TagsSummaryDoc>(paths.tagsSummary(libraryId));
  const [filter, setFilter] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<Done | null>(null);
  const closeDone = useCallback(() => setDone(null), []);

  const shown = useMemo(() => {
    const wanted = normalizeTag(filter);
    return wanted ? tags.filter((tag) => tag.name.includes(wanted)) : tags;
  }, [tags, filter]);
  const blocked = summary?.blocked ?? [];

  const run = async (task: () => Promise<Done | null>) => {
    setBusy(true);
    setError(null);
    try {
      const result = await task();
      if (result) setDone(result);
      setEditing(null);
    } catch (caught) {
      setError(failureMessage(caught, 'That did not work. Check your connection and try again.'));
    } finally {
      setBusy(false);
    }
  };

  const rename = (tag: TagEntry, into: string) =>
    run(async () => {
      const merging = tags.some((other) => other.name === into);
      const { data } = await renameTag({ libraryId, tag: tag.name, into });
      return data.editId ? { editIds: [data.editId], message: `${merging ? 'Merged' : 'Renamed'} “${tag.name}” into “${into}” on ${items(data.changed)}.` } : null;
    });
  const block = (tag: string, on: boolean) =>
    run(async () => {
      const { data } = await blockTag({ libraryId, tag, blocked: on });
      const message = on ? `“${tag}” will not be suggested again. Taken off ${items(data.changed)}.` : `“${tag}” can be suggested again.`;
      return data.editId ? { editIds: [data.editId], message } : null;
    });

  if (summary === undefined) return <Spinner />;
  return (
    <div className="space-y-8">
      <section className="space-y-3">
        <p className="max-w-2xl text-sm text-pencil">
          Tags come from the analysis and from what people add. Renaming a tag to one that already exists merges the two. Blocking a tag takes it off everything the
          analysis put it on and stops it being suggested; tags people added by hand stay.
        </p>
        <Input value={filter} onChange={(event) => setFilter(event.target.value)} placeholder="Find a tag" aria-label="Find a tag" className="max-w-sm" />
        {error && <ErrorNote>{error}</ErrorNote>}
        {shown.length === 0 ? (
          <p className="py-8 text-sm text-pencil">{tags.length === 0 ? 'No tags yet. They appear as photos are analysed.' : 'No tags match that.'}</p>
        ) : (
          <ul className="divide-y divide-ink/20 rounded-md border-[1.5px] border-ink">
            {shown.slice(0, 300).map((tag) => (
              <li key={tag.key} className="flex flex-wrap items-center gap-3 px-4 py-2.5">
                {editing === tag.key ? (
                  <RenameForm tag={tag} busy={busy} onRename={(into) => void rename(tag, into)} onCancel={() => setEditing(null)} />
                ) : (
                  <>
                    <Link to={`/?q=${encodeURIComponent(tag.name)}`} className="min-w-0 flex-1 truncate hover:text-accent">
                      {tag.name}
                    </Link>
                    <span className="text-sm text-pencil tabular-nums">{items(tag.count)}</span>
                    <Button variant="ghost" onClick={() => setEditing(tag.key)} disabled={busy}>
                      Rename
                    </Button>
                    <Button variant="ghost" onClick={() => void block(tag.name, true)} disabled={busy}>
                      Block
                    </Button>
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
        {shown.length > 300 && <p className="text-sm text-pencil">Showing the 300 most used. Find a tag to see the rest.</p>}
      </section>

      {blocked.length > 0 && (
        <section className="space-y-3">
          <h2 className="font-display text-xl font-bold tracking-wide uppercase">Blocked</h2>
          <ul className="flex flex-wrap gap-2">
            {blocked.map((tag) => (
              <li key={tag} className="flex items-center gap-2 rounded border-[1.5px] border-ink bg-label py-0.5 pr-1 pl-2.5 text-sm font-medium shadow-hard-sm">
                {tag}
                <button type="button" onClick={() => void block(tag, false)} disabled={busy} className="rounded-xs px-2 py-0.5 text-xs text-ink hover:bg-ink/15">
                  Unblock
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      <UndoBar done={done} onClose={closeDone} />
    </div>
  );
}

function RenameForm({ tag, busy, onRename, onCancel }: { tag: TagEntry; busy: boolean; onRename: (into: string) => void; onCancel: () => void }) {
  const [text, setText] = useState(tag.name);
  const into = normalizeTag(text);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (into && into !== tag.name) onRename(into);
  };
  return (
    <form onSubmit={submit} className="flex flex-1 flex-wrap items-center gap-2">
      <Input value={text} onChange={(event) => setText(event.target.value)} aria-label={`New name for ${tag.name}`} autoFocus className="max-w-xs" />
      <Button type="submit" variant="primary" disabled={busy || !into || into === tag.name}>
        Rename
      </Button>
      <Button variant="ghost" onClick={onCancel}>
        Cancel
      </Button>
    </form>
  );
}
