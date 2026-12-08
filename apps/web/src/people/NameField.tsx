import { useId, useMemo, useState, type FormEvent } from 'react';
import { PERSON_NAME_MAX_LENGTH, listPeople, searchPeople } from '@replay/shared';
import { useLibrary } from '../data/LibraryProvider.tsx';
import { Button, Input } from '../ui.tsx';

/** Someone already in the library, or a name for someone new. */
export type Who = { personId: string; name: string } | { name: string };

interface NameFieldProps {
  onPick: (who: Who) => Promise<void> | void;
  /** Left out of the suggestions: the person the face is already. */
  exclude?: string | null;
  label?: string;
  placeholder?: string;
  submitLabel?: string;
  autoFocus?: boolean;
}

/** A box to type a name into, offering the people it could be as it goes. */
export function NameField({ onPick, exclude = null, label = 'Name', placeholder = 'Who is this?', submitLabel = 'Save', autoFocus }: NameFieldProps) {
  const { people } = useLibrary();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const id = useId();
  const named = useMemo(() => listPeople({ people }, { hidden: true }).filter((person) => person.name && person.id !== exclude), [people, exclude]);
  const matches = useMemo(() => (text.trim() ? searchPeople(named, text).slice(0, 5) : []), [named, text]);

  const pick = async (who: Who) => {
    setBusy(true);
    try {
      await onPick(who);
      setText('');
    } finally {
      setBusy(false);
    }
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const name = text.replace(/\s+/g, ' ').trim();
    if (!name) return;
    const same = named.find((person) => person.name.toLowerCase() === name.toLowerCase());
    void pick(same ? { personId: same.id, name: same.name } : { name });
  };

  return (
    <form onSubmit={submit} className="space-y-2">
      <div className="flex gap-2">
        <label htmlFor={id} className="sr-only">
          {label}
        </label>
        <Input
          id={id}
          value={text}
          maxLength={PERSON_NAME_MAX_LENGTH}
          onChange={(event) => setText(event.target.value)}
          placeholder={placeholder}
          autoComplete="off"
          autoFocus={autoFocus}
          disabled={busy}
        />
        <Button type="submit" variant="primary" disabled={busy || !text.trim()}>
          {busy ? 'Saving…' : submitLabel}
        </Button>
      </div>
      {matches.length > 0 && (
        <ul className="flex flex-wrap gap-1.5" aria-label="People it could be">
          {matches.map((person) => (
            <li key={person.id}>
              <button
                type="button"
                disabled={busy}
                onClick={() => void pick({ personId: person.id, name: person.name })}
                className="rounded-full bg-stone-800 px-3 py-1.5 text-sm hover:bg-stone-700 hover:text-amber-300"
              >
                {person.name}
              </button>
            </li>
          ))}
        </ul>
      )}
    </form>
  );
}
