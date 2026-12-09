import { collection, doc, onSnapshot, query, where, type Timestamp } from 'firebase/firestore';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, Navigate, useNavigate, useParams } from 'react-router';
import { ALIASES_MAX, PERSON_NAME_MAX_LENGTH, UNNAMED, paths, type ItemDoc, type PersonDoc } from '@replay/shared';
import { failureMessage, mergePeople, updatePerson, type PersonChanges } from '../data/actions.ts';
import type { Item } from '../data/buckets.ts';
import { useVideoAppearances } from '../data/faces.ts';
import { useLibrary } from '../data/LibraryProvider.tsx';
import { db } from '../firebase.ts';
import { ItemsView } from '../stream/ItemsPages.tsx';
import { Button, ErrorNote, Input, STICKER } from '../ui.tsx';
import { FaceImage } from './FaceImage.tsx';
import { NameField, type Who } from './NameField.tsx';
import { UndoBar, type Done } from './UndoBar.tsx';

function usePerson(libraryId: string, personId: string): PersonDoc<Timestamp> | null | undefined {
  const [person, setPerson] = useState<PersonDoc<Timestamp> | null | undefined>(undefined);
  useEffect(() => {
    setPerson(undefined);
    return onSnapshot(
      doc(db, paths.person(libraryId, personId)),
      (snapshot) => setPerson(snapshot.exists() ? (snapshot.data() as PersonDoc<Timestamp>) : null),
      () => setPerson(null),
    );
  }, [libraryId, personId]);
  return person;
}

function usePersonItems(libraryId: string, personId: string): { items: Item[] | null; fresh: boolean } {
  const [items, setItems] = useState<Item[] | null>(null);
  const [fresh, setFresh] = useState(false);
  useEffect(() => {
    setItems(null);
    setFresh(false);
    return onSnapshot(
      query(collection(db, paths.items(libraryId)), where('people', 'array-contains', personId)),
      { includeMetadataChanges: true },
      (snapshot) => {
        if (snapshot.empty && snapshot.metadata.fromCache) return;
        setItems(snapshot.docs.map((d) => ({ id: d.id, ...(d.data() as ItemDoc<Timestamp>) })));
        setFresh(!snapshot.metadata.fromCache);
      },
      () => setItems([]),
    );
  }, [libraryId, personId]);
  return { items, fresh };
}

function EditPerson({ personId, person, onDone, onCancel }: { personId: string; person: PersonDoc<Timestamp>; onDone: (done: Done | null) => void; onCancel: () => void }) {
  const { libraryId } = useLibrary();
  const [name, setName] = useState(person.name);
  const [aliases, setAliases] = useState(person.aliases.join(', '));
  const [born, setBorn] = useState(person.born?.toString() ?? '');
  const [hidden, setHidden] = useState(person.hidden);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    const changes: PersonChanges = {};
    if (name.trim() && name.trim() !== person.name) changes.name = name.trim();
    const others = aliases.split(',').map((alias) => alias.trim()).filter(Boolean);
    if (others.join(',') !== person.aliases.join(',')) changes.aliases = others;
    const year = born.trim() ? Number(born.trim()) : null;
    if (year !== person.born) changes.born = year;
    if (hidden !== person.hidden) changes.hidden = hidden;
    if (Object.keys(changes).length === 0) return onCancel();
    setSaving(true);
    setError(null);
    try {
      const { data } = await updatePerson({ libraryId, personId, changes });
      onDone(data.editId ? { editIds: [data.editId], message: 'Saved.' } : null);
    } catch (caught) {
      setError(failureMessage(caught, 'Could not save. Check your connection and try again.'));
      setSaving(false);
    }
  };

  return (
    <form onSubmit={save} className="mt-4 max-w-xl space-y-3 rounded-md border-[1.5px] border-ink bg-page p-4 shadow-hard">
      <label className="block text-sm">
        <span className="mb-1 block text-pencil">Name</span>
        <Input value={name} maxLength={PERSON_NAME_MAX_LENGTH} onChange={(e) => setName(e.target.value)} placeholder="Who is this?" />
      </label>
      <label className="block text-sm">
        <span className="mb-1 block text-pencil">Other names, with commas between</span>
        <Input value={aliases} onChange={(e) => setAliases(e.target.value)} placeholder="Nana, Grandma" />
      </label>
      <p className="-mt-2 text-xs text-pencil">Search finds them by any of these. Up to {ALIASES_MAX}.</p>
      <label className="block text-sm">
        <span className="mb-1 block text-pencil">Year born</span>
        <Input value={born} inputMode="numeric" maxLength={4} onChange={(e) => setBorn(e.target.value.replace(/\D/g, ''))} placeholder="1980" className="max-w-32" />
      </label>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={hidden} onChange={(e) => setHidden(e.target.checked)} className="size-4 accent-accent" />
        Hide from the list of people (for strangers in the background)
      </label>
      {error && <ErrorNote>{error}</ErrorNote>}
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={onCancel} disabled={saving}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" disabled={saving}>
          {saving ? 'Saving…' : 'Save'}
        </Button>
      </div>
    </form>
  );
}

/** One person's photos and videos, with what is known about them and the ways to put them right. */
export function PersonPage() {
  const { id = '' } = useParams();
  const { libraryId, isAdmin, people } = useLibrary();
  const navigate = useNavigate();
  const person = usePerson(libraryId, id);
  const { items, fresh } = usePersonItems(libraryId, id);
  const appearances = useVideoAppearances(libraryId, id);
  const [panel, setPanel] = useState<'edit' | 'merge' | null>(null);
  const [done, setDone] = useState<Done | null>(null);
  const [error, setError] = useState<string | null>(null);
  const closeDone = useCallback(() => setDone(null), []);

  if (person?.mergedInto) return <Navigate to={`/people/${person.mergedInto}`} replace />;

  const name = person?.name || '';
  const summary = people[id];
  const label = name || UNNAMED;

  /** Says who this group is: a person already in the library, or a new name. */
  const nameGroup = async (who: Who) => {
    setError(null);
    try {
      if ('personId' in who) {
        const { data } = await mergePeople({ libraryId, from: [id], into: who.personId });
        if (data.editId) setDone({ editIds: [data.editId], message: `Put with ${who.name}.` });
        navigate(`/people/${who.personId}`, { replace: true });
      } else {
        const { data } = await updatePerson({ libraryId, personId: id, changes: { name: who.name } });
        if (data.editId) setDone({ editIds: [data.editId], message: `Named ${who.name}.` });
      }
    } catch (caught) {
      setError(failureMessage(caught, 'Could not save. Check your connection and try again.'));
    }
  };

  const mergeInto = async (who: Who) => {
    if (!('personId' in who)) {
      setError('Choose someone already in the library to merge with.');
      return;
    }
    setError(null);
    try {
      const { data } = await mergePeople({ libraryId, from: [id], into: who.personId });
      if (data.editId) setDone({ editIds: [data.editId], message: `Merged ${label} into ${who.name}.` });
      navigate(`/people/${who.personId}`, { replace: true });
    } catch (caught) {
      setError(failureMessage(caught, 'Could not merge. Check your connection and try again.'));
    }
  };

  const details = [
    summary ? `${summary.count.toLocaleString()} ${summary.count === 1 ? 'photo' : 'photos'}` : '',
    person?.born ? `born ${person.born}` : '',
    person?.aliases.length ? `also ${person.aliases.join(', ')}` : '',
    person?.hidden ? 'hidden' : '',
  ].filter(Boolean);

  const extra = person && (
    <div className="pt-4">
      <div className="flex flex-wrap items-center gap-4">
        <FaceImage faceId={person.coverFaceId} alt={label} className="size-20 shrink-0 rounded border-[1.5px] border-ink shadow-hard-sm" />
        <div className="flex flex-wrap gap-2">
          <Link to={`/people/${id}/review`} className={`${STICKER} rounded-md bg-page px-4 py-2.5 text-sm font-medium hover:bg-label/40`}>
            Check {name ? `${name}’s` : 'these'} faces
          </Link>
          <Button onClick={() => setPanel(panel === 'edit' ? null : 'edit')} aria-expanded={panel === 'edit'}>
            Edit details
          </Button>
          {name && isAdmin && (
            <Button onClick={() => setPanel(panel === 'merge' ? null : 'merge')} aria-expanded={panel === 'merge'}>
              Merge with someone
            </Button>
          )}
        </div>
      </div>
      {!name && (
        <div className="mt-4 max-w-xl rounded-md border-[1.5px] border-ink bg-page p-4 shadow-hard">
          <p className="mb-3 text-sm text-pencil">Who is this? Type a new name, or choose someone already here to put these faces with them.</p>
          <NameField onPick={nameGroup} exclude={id} />
        </div>
      )}
      {panel === 'merge' && (
        <div className="mt-4 max-w-xl rounded-md border-[1.5px] border-ink bg-page p-4 shadow-hard">
          <p className="mb-3 text-sm text-pencil">
            Merge {label} into someone else, when they are the same person. Their faces move across and {label} goes. It can be undone.
          </p>
          <NameField onPick={mergeInto} exclude={id} placeholder="Merge into…" submitLabel="Merge" />
        </div>
      )}
      {panel === 'edit' && (
        <EditPerson
          personId={id}
          person={person}
          onCancel={() => setPanel(null)}
          onDone={(result) => {
            setPanel(null);
            setDone(result);
          }}
        />
      )}
      {error && (
        <div className="mt-3 max-w-xl">
          <ErrorNote>{error}</ErrorNote>
        </div>
      )}
    </div>
  );

  return (
    <>
      <ItemsView
        title={person === undefined ? '' : person === null ? 'Not found' : label}
        subtitle={details.join(' · ')}
        back={{ to: '/people', label: 'Back to people' }}
        extra={extra}
        items={person === null ? [] : items}
        fresh={fresh}
        empty={person === null ? 'This person is no longer in the library.' : 'No photos of them yet.'}
        jumpTo={appearances}
      />
      <UndoBar done={done} onClose={closeDone} />
    </>
  );
}
