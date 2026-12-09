import { collection, limit, onSnapshot, orderBy, query, where, type Timestamp } from 'firebase/firestore';
import { useEffect, useMemo, useState } from 'react';
import { formatBytes, formatTakenDate, paths, type DupeGroupDoc } from '@replay/shared';
import { failureMessage, settleDupes, useItemsById } from '../data/actions.ts';
import type { Item } from '../data/buckets.ts';
import { useLibrary } from '../data/LibraryProvider.tsx';
import { db } from '../firebase.ts';
import type { Done } from '../people/UndoBar.tsx';
import { Button, ErrorNote, Spinner } from '../ui.tsx';
import { PickTile } from './shared.tsx';

/** Groups on a screen. Each needs a look of its own. */
const GROUPS = 12;

type Group = DupeGroupDoc<Timestamp> & { id: string };

function useOpenGroups(libraryId: string): Group[] | null {
  const [groups, setGroups] = useState<Group[] | null>(null);
  useEffect(
    () =>
      onSnapshot(
        query(collection(db, paths.dupes(libraryId)), where('resolved', '==', false), orderBy('bucket', 'desc'), limit(GROUPS)),
        (snapshot) => setGroups(snapshot.docs.map((d) => ({ id: d.id, ...(d.data() as DupeGroupDoc<Timestamp>) }))),
        () => setGroups([]),
      ),
    [libraryId],
  );
  return groups;
}

function GroupCard({ group, items, onOpen, onDone }: { group: Group; items: Item[]; onOpen: (itemId: string) => void; onDone: (done: Done) => void }) {
  const { libraryId } = useLibrary();
  const [keep, setKeep] = useState<ReadonlySet<string>>(new Set([group.keeper]));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const others = items.length - keep.size;

  const toggle = (id: string) =>
    setKeep((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  const settle = async (kept: string[]) => {
    setBusy(true);
    setError(null);
    try {
      const { data } = await settleDupes({ libraryId, groupId: group.id, keep: kept });
      onDone(data.deleted > 0 ? { editIds: [], message: `Kept ${kept.length}, deleted ${data.deleted}.` } : { editIds: data.editId ? [data.editId] : [], message: `Kept all ${kept.length}.` });
    } catch (caught) {
      setError(failureMessage(caught, 'Could not settle these. Check your connection and try again.'));
      setBusy(false);
    }
  };

  return (
    <li className="rounded-md border-[1.5px] border-ink bg-page p-4 shadow-hard">
      <p className="pb-3 text-sm text-pencil">
        {group.reason === 'copy' ? 'Copies of one picture' : 'Taken moments apart'} · {items.length} · tick the ones to keep
      </p>
      <ul className="grid grid-cols-3 gap-2 sm:grid-cols-5 lg:grid-cols-6">
        {items.map((item) => (
          <li key={item.id}>
            <PickTile
              item={item}
              picked={keep.has(item.id)}
              onToggle={() => toggle(item.id)}
              onOpen={() => onOpen(item.id)}
              badge={item.id === group.keeper ? 'Best' : undefined}
              label={`${keep.has(item.id) ? 'Keeping' : 'Deleting'} ${formatTakenDate(item)}`}
            />
            <p className="truncate pt-1 font-mono text-[10px] font-bold tracking-wider text-pencil uppercase tabular-nums">
              {item.width}×{item.height} · {formatBytes(item.original.bytes)}
            </p>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap items-center justify-end gap-2 pt-3">
        {error && <ErrorNote>{error}</ErrorNote>}
        <Button variant="ghost" disabled={busy} onClick={() => settle(items.map((item) => item.id))}>
          Keep all
        </Button>
        <Button variant="danger" disabled={busy || keep.size === 0 || others === 0} onClick={() => settle([...keep])}>
          {busy ? 'Working…' : `Keep ${keep.size}, delete ${others}`}
        </Button>
      </div>
    </li>
  );
}

/** Copies and bursts, a group at a time, with the best of each picked to keep. */
export function DuplicateQueue({ onOpen, onDone, onItems }: { onOpen: (itemId: string) => void; onDone: (done: Done) => void; onItems: (items: Item[]) => void }) {
  const { libraryId } = useLibrary();
  const groups = useOpenGroups(libraryId);
  const ids = useMemo(() => groups?.flatMap((group) => group.itemIds) ?? [], [groups]);
  const items = useItemsById(libraryId, ids, groups);
  const byId = useMemo(() => new Map((items ?? []).map((item) => [item.id, item])), [items]);
  useEffect(() => onItems(items ?? []), [items, onItems]);

  if (groups === null || (groups.length > 0 && items === null)) return <Spinner />;
  if (groups.length === 0) return <p className="py-16 text-center text-pencil">No duplicates to look at.</p>;
  return (
    <ul className="space-y-4">
      {groups.map((group) => {
        const members = group.itemIds.flatMap((id) => byId.get(id) ?? []);
        // Some already deleted another way: nothing left to choose between.
        if (members.length < 2) return null;
        return <GroupCard key={`${group.id}:${group.itemIds.join()}`} group={group} items={members} onOpen={onOpen} onDone={onDone} />;
      })}
    </ul>
  );
}
