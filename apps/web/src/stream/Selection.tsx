import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { normalizeTag } from '@replay/shared';
import { deleteItems, editItems, failureMessage, tagItems } from '../data/actions.ts';
import type { Item } from '../data/buckets.ts';
import { useLibrary } from '../data/LibraryProvider.tsx';
import { UndoBar, type Done } from '../people/UndoBar.tsx';
import { Button, CloseIcon, Input } from '../ui.tsx';
import type { GridSelection } from './Grid.tsx';

export interface Selection extends GridSelection {
  active: boolean;
  /** The items picked, as they were when picked, with any tags changed here since. */
  items: Item[];
  start: () => void;
  stop: () => void;
  clear: () => void;
  /** Changes the picked items as an edit here changed them. */
  update: (change: (item: Item) => Item) => void;
  drop: (ids: readonly string[]) => void;
}

export function useSelection(): Selection {
  const [active, setActive] = useState(false);
  const [picked, setPicked] = useState<ReadonlyMap<string, Item>>(new Map());
  const anchor = useRef<string | null>(null);

  const pick = useCallback((item: Item, extend: boolean, shown: readonly Item[]) => {
    setPicked((current) => {
      const next = new Map(current);
      const from = extend && anchor.current ? shown.findIndex((other) => other.id === anchor.current) : -1;
      const to = shown.findIndex((other) => other.id === item.id);
      if (from >= 0 && to >= 0) {
        for (const other of shown.slice(Math.min(from, to), Math.max(from, to) + 1)) next.set(other.id, other);
      } else if (next.has(item.id)) next.delete(item.id);
      else next.set(item.id, item);
      return next;
    });
    anchor.current = item.id;
  }, []);
  const clear = useCallback(() => {
    setPicked(new Map());
    anchor.current = null;
  }, []);
  const start = useCallback(() => setActive(true), []);
  const stop = useCallback(() => {
    setActive(false);
    clear();
  }, [clear]);
  const update = useCallback((change: (item: Item) => Item) => setPicked((current) => new Map([...current].map(([id, item]) => [id, change(item)]))), []);
  const drop = useCallback(
    (ids: readonly string[]) =>
      setPicked((current) => {
        const next = new Map(current);
        for (const id of ids) next.delete(id);
        return next;
      }),
    [],
  );

  useEffect(() => {
    if (!active) return;
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && !(event.target instanceof HTMLInputElement) && stop();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active, stop]);

  const ids = useMemo(() => new Set(picked.keys()), [picked]);
  const items = useMemo(() => [...picked.values()], [picked]);
  return { active, ids, items, pick, start, stop, clear, update, drop };
}

const plural = (n: number) => `${n.toLocaleString()} ${n === 1 ? 'item' : 'items'}`;

/** Along the top while picking items: what can be done to all of them at once. */
export function SelectionBar({ selection }: { selection: Selection }) {
  const { libraryId, isAdmin } = useLibrary();
  const [panel, setPanel] = useState<'tags' | 'dates' | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<Done | null>(null);
  const closeDone = useCallback(() => setDone(null), []);
  const count = selection.items.length;

  const run = async (task: () => Promise<Done | null>) => {
    setBusy(true);
    setError(null);
    try {
      const result = await task();
      if (result) setDone(result);
    } catch (caught) {
      setError(failureMessage(caught, 'That did not work. Check your connection and try again.'));
    } finally {
      setBusy(false);
    }
  };

  const remove = () => {
    if (!window.confirm(`Delete ${plural(count)} from the library for everyone? This cannot be undone.`)) return;
    void run(async () => {
      const itemIds = selection.items.map((item) => item.id);
      const { data } = await deleteItems({ libraryId, itemIds });
      selection.drop(itemIds);
      return { editIds: [], message: `Deleted ${plural(data.deleted)}.` };
    });
  };

  if (!selection.active) return null;
  return (
    <>
      <div className="fixed inset-x-0 top-0 z-50 border-b-[1.5px] border-ink bg-page">
        <div className="mx-auto flex max-w-[120rem] flex-wrap items-center gap-2 px-4 py-3">
          <button type="button" onClick={selection.stop} aria-label="Stop picking" className="-ml-2 flex size-10 items-center justify-center rounded-md text-ink hover:bg-label/40">
            <CloseIcon />
          </button>
          <p className="mr-auto text-sm font-medium" aria-live="polite">
            {count === 0 ? 'Tap photos and videos to pick them. Shift-click picks a run.' : `${plural(count)} picked`}
          </p>
          {count > 0 && (
            <>
              <Button variant="ghost" onClick={selection.clear}>
                Clear
              </Button>
              <Button variant={panel === 'tags' ? 'primary' : 'secondary'} onClick={() => setPanel(panel === 'tags' ? null : 'tags')}>
                Tags
              </Button>
              {isAdmin && (
                <Button variant={panel === 'dates' ? 'primary' : 'secondary'} onClick={() => setPanel(panel === 'dates' ? null : 'dates')}>
                  Date and event
                </Button>
              )}
              {isAdmin && (
                <Button variant="danger" onClick={remove} disabled={busy}>
                  Delete
                </Button>
              )}
            </>
          )}
        </div>
        {count > 0 && panel && (
          <div className="mx-auto max-w-[120rem] px-4 pb-4">
            {panel === 'tags' ? <TagsPanel selection={selection} busy={busy} run={run} /> : <DatesPanel selection={selection} busy={busy} run={run} />}
          </div>
        )}
        {error && <p className="mx-auto max-w-[120rem] px-4 pb-3 text-sm text-danger">{error}</p>}
      </div>
      <UndoBar done={done} onClose={closeDone} />
    </>
  );
}

interface PanelProps {
  selection: Selection;
  busy: boolean;
  run: (task: () => Promise<Done | null>) => Promise<void>;
}

function TagsPanel({ selection, busy, run }: PanelProps) {
  const { libraryId, tags } = useLibrary();
  const [text, setText] = useState('');
  const onThem = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of selection.items) for (const tag of item.tags ?? []) counts.set(tag, (counts.get(tag) ?? 0) + 1);
    return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }, [selection.items]);
  const count = selection.items.length;

  const change = (add: string[], remove: string[]) =>
    run(async () => {
      const itemIds = selection.items.map((item) => item.id);
      const { data } = await tagItems({ libraryId, itemIds, add, remove });
      selection.update((item) => ({ ...item, tags: [...new Set([...(item.tags ?? []).filter((tag) => !remove.includes(tag)), ...add])].sort() }));
      if (!data.editId) return null;
      const what = add.length > 0 ? `Tagged ${plural(data.changed)} “${add.join(', ')}”.` : `Took “${remove.join(', ')}” off ${plural(data.changed)}.`;
      return { editIds: [data.editId], message: what };
    });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const tag = normalizeTag(text);
    if (!tag) return;
    setText('');
    void change([tag], []);
  };

  return (
    <div className="space-y-3">
      <form onSubmit={submit} className="flex max-w-md gap-2">
        <Input value={text} onChange={(event) => setText(event.target.value)} placeholder={`Add a tag to all ${plural(count)}`} list="library-tags" aria-label="Tag to add" />
        <datalist id="library-tags">
          {tags.slice(0, 200).map((tag) => (
            <option key={tag.key} value={tag.name} />
          ))}
        </datalist>
        <Button type="submit" variant="primary" disabled={busy || !normalizeTag(text)}>
          Add
        </Button>
      </form>
      {onThem.length > 0 && (
        <ul className="flex flex-wrap gap-2" aria-label="Tags on the picked items">
          {onThem.map(([tag, n]) => (
            <li key={tag} className="flex items-center gap-1 rounded border-[1.5px] border-ink bg-label py-0.5 pr-1 pl-2.5 text-sm font-medium shadow-hard-sm">
              {tag}
              <span className="font-mono text-[10px] text-ink/70 tabular-nums">{n === count ? 'all' : `${n} of ${count}`}</span>
              <button
                type="button"
                onClick={() => void change([], [tag])}
                disabled={busy}
                aria-label={`Take “${tag}” off all of them`}
                className="flex size-6 items-center justify-center rounded-full text-ink hover:bg-ink/15"
              >
                <CloseIcon className="size-3.5" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function DatesPanel({ selection, busy, run }: PanelProps) {
  const { libraryId, events } = useLibrary();
  const [date, setDate] = useState('');
  const [event, setEvent] = useState('');

  const apply = (change: { date?: string; event?: string | null }, what: string) =>
    run(async () => {
      const { data } = await editItems({ libraryId, itemIds: selection.items.map((item) => item.id), ...change });
      if (!data.editId) return { editIds: [], message: 'They already had that.' };
      return { editIds: [data.editId], message: `${what} on ${plural(data.changed)}.` };
    });

  return (
    <div className="grid max-w-3xl gap-3 sm:grid-cols-2">
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void apply({ date }, date.trim() ? `Set the date to ${date.trim()}` : 'Marked undated');
        }}
      >
        <Input value={date} onChange={(e) => setDate(e.target.value)} placeholder="1990s, 1994, 1994-12 or 1994-12-25" aria-label="Date" />
        <Button type="submit" disabled={busy} className="shrink-0">
          {date.trim() ? 'Set date' : 'Mark undated'}
        </Button>
      </form>
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          const name = event.trim();
          void apply({ event: name || null }, name ? `Filed under ${name}` : 'Took out of their event');
        }}
      >
        <Input value={event} onChange={(e) => setEvent(e.target.value)} placeholder="Event" list="library-events" aria-label="Event" />
        <datalist id="library-events">
          {events.slice(0, 200).map((entry) => (
            <option key={entry.key} value={entry.name} />
          ))}
        </datalist>
        <Button type="submit" disabled={busy} className="shrink-0">
          {event.trim() ? 'Set event' : 'No event'}
        </Button>
      </form>
    </div>
  );
}
