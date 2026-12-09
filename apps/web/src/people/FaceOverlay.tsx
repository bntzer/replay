import { useRef, useState, type PointerEvent } from 'react';
import { Link } from 'react-router';
import { UNNAMED } from '@replay/shared';
import { confirmFaces, drawFace, failureMessage, ignoreFaces, mergePeople, nameFaces, rejectFaces, updatePerson } from '../data/actions.ts';
import type { Face } from '../data/faces.ts';
import { useLibrary } from '../data/LibraryProvider.tsx';
import { Button, CloseIcon, ErrorNote } from '../ui.tsx';
import { FaceImage } from './FaceImage.tsx';
import { NameField, type Who } from './NameField.tsx';
import type { Done } from './UndoBar.tsx';

/** A box round each face in a photo, with who it is underneath. Sized in fractions, so it sits on the picture at any size. */
export function FaceBoxes({ faces, selected, onSelect }: { faces: Face[]; selected: string | null; onSelect: (faceId: string) => void }) {
  const { people } = useLibrary();
  return (
    <div className="pointer-events-none absolute inset-0" onPointerDown={(event) => event.stopPropagation()}>
      {faces.map((face) => {
        const [x, y, w, h] = face.box;
        const person = face.personId ? people[face.personId] : undefined;
        // A group nobody has named yet is still a stranger here.
        const name = person?.name || 'Who is this?';
        const unsure = face.assignedBy === 'auto' && Boolean(person?.name);
        return (
          <button
            key={face.id}
            type="button"
            onClick={() => onSelect(face.id)}
            aria-label={`${name}${unsure ? ', not yet checked' : ''}`}
            aria-pressed={selected === face.id}
            className={`pointer-events-auto absolute rounded-xs border-2 shadow-[0_0_0_1px_rgb(0_0_0/0.4)] ${
              selected === face.id ? 'border-accent' : person?.name ? 'border-label hover:border-accent' : 'border-dashed border-label/80 hover:border-accent'
            }`}
            style={{ left: `${x * 100}%`, top: `${y * 100}%`, width: `${w * 100}%`, height: `${h * 100}%` }}
          >
            <span className="absolute top-full left-1/2 mt-1 max-w-40 -translate-x-1/2 truncate rounded-xs border border-ink bg-label px-1.5 py-0.5 font-mono text-[10px] font-bold tracking-wider whitespace-nowrap text-ink uppercase">
              {name}
              {unsure ? '?' : ''}
            </span>
          </button>
        );
      })}
    </div>
  );
}

/** What can be said about one face: who it is, that it is not who it was put with, or that it is not a face. */
export function FacePanel({ face, onClose, onDone }: { face: Face; onClose: () => void; onDone: (done: Done) => void }) {
  const { libraryId, people } = useLibrary();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const person = face.personId ? people[face.personId] : undefined;
  const name = face.personId ? person?.name || UNNAMED : null;
  // Faces put together but never named: a name given here is for all of them.
  const group = face.personId && !person?.name ? face.personId : null;

  const act = async (run: () => Promise<{ data: { editId: string | null } }>, message: string) => {
    setBusy(true);
    setError(null);
    try {
      const { data } = await run();
      if (data.editId) onDone({ editIds: [data.editId], message });
      onClose();
    } catch (caught) {
      setError(failureMessage(caught, 'Could not save. Check your connection and try again.'));
      setBusy(false);
    }
  };

  const pick = (who: Who) => {
    if (group) {
      return 'personId' in who
        ? act(() => mergePeople({ libraryId, from: [group], into: who.personId }), `Put with ${who.name}.`)
        : act(() => updatePerson({ libraryId, personId: group, changes: { name: who.name } }), `Named ${who.name}.`);
    }
    return act(() => nameFaces({ libraryId, faceIds: [face.id], ...('personId' in who ? { personId: who.personId } : { name: who.name }) }), `Named ${who.name}.`);
  };

  return (
    <div className="space-y-3 rounded-md border-[1.5px] border-paper/25 bg-raised p-4">
      <div className="flex items-center gap-3">
        <FaceImage faceId={face.id} className="size-14 shrink-0 rounded border border-paper/40" />
        <p className="min-w-0 flex-1 text-sm text-paper/70">
          {name === null ? (
            'Nobody has said who this is.'
          ) : group ? (
            <>
              Nobody has named this person yet.{' '}
              <Link to={`/people/${group}`} className="font-medium text-paper hover:text-label">
                {person ? `See all ${person.count.toLocaleString()} photos` : 'See the others'}
              </Link>
            </>
          ) : (
            <>
              <Link to={`/people/${face.personId}`} className="font-medium text-paper hover:text-label">
                {name}
              </Link>
              {face.assignedBy === 'auto' ? ', by the look of it.' : ''}
            </>
          )}
        </p>
        <button type="button" onClick={onClose} aria-label="Close" className="flex size-9 items-center justify-center rounded-full text-paper/70 hover:bg-paper/15">
          <CloseIcon />
        </button>
      </div>
      {group && (
        <Button disabled={busy} onClick={() => act(() => rejectFaces({ libraryId, personId: group, faceIds: [face.id] }), 'Taken out of the group.')}>
          Not the same person as the others
        </Button>
      )}
      {face.personId && !group && (
        <div className="flex flex-wrap gap-2">
          {face.assignedBy === 'auto' && (
            <Button variant="primary" disabled={busy} onClick={() => act(() => confirmFaces({ libraryId, personId: face.personId!, faceIds: [face.id] }), `Confirmed ${name}.`)}>
              Yes, it is {name}
            </Button>
          )}
          <Button disabled={busy} onClick={() => act(() => rejectFaces({ libraryId, personId: face.personId!, faceIds: [face.id] }), `Taken off ${name}.`)}>
            Not {name}
          </Button>
        </div>
      )}
      <NameField onPick={pick} exclude={face.personId} placeholder={face.personId && !group ? 'Someone else?' : 'Who is this?'} autoFocus={!face.personId || group !== null} />
      <button
        type="button"
        disabled={busy}
        onClick={() => act(() => ignoreFaces({ libraryId, faceIds: [face.id], ignored: true }), 'Marked as not a face.')}
        className="text-xs text-paper/70 hover:text-paper hover:underline"
      >
        Not a face (a statue, a poster, a picture on a screen)
      </button>
      {error && <ErrorNote>{error}</ErrorNote>}
    </div>
  );
}

export type Box = [number, number, number, number];

const clamp = (v: number) => Math.min(1, Math.max(0, v));

/** Drag across the photo to draw a box round a face the detector missed. */
export function DrawLayer({ box, onBox }: { box: Box | null; onBox: (box: Box) => void }) {
  const start = useRef<{ x: number; y: number } | null>(null);
  const [dragging, setDragging] = useState<Box | null>(null);
  const at = (event: PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    return { x: clamp((event.clientX - rect.left) / rect.width), y: clamp((event.clientY - rect.top) / rect.height) };
  };
  const between = (a: { x: number; y: number }, b: { x: number; y: number }): Box => [Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(a.x - b.x), Math.abs(a.y - b.y)];
  const shown = dragging ?? box;
  return (
    <div
      className="absolute inset-0 cursor-crosshair touch-none"
      onPointerDown={(event) => {
        event.stopPropagation();
        event.currentTarget.setPointerCapture(event.pointerId);
        start.current = at(event);
      }}
      onPointerMove={(event) => start.current && setDragging(between(start.current, at(event)))}
      onPointerUp={(event) => {
        event.stopPropagation();
        const from = start.current;
        start.current = null;
        setDragging(null);
        if (!from) return;
        const drawn = between(from, at(event));
        if (drawn[2] >= 0.015 && drawn[3] >= 0.015) onBox(drawn);
      }}
    >
      {shown && (
        <div
          className="pointer-events-none absolute rounded-xs border-2 border-accent bg-accent/10 shadow-[0_0_0_9999px_rgb(0_0_0/0.35)]"
          style={{ left: `${shown[0] * 100}%`, top: `${shown[1] * 100}%`, width: `${shown[2] * 100}%`, height: `${shown[3] * 100}%` }}
        />
      )}
    </div>
  );
}

/** Says who is in a box drawn on a photo. */
export function DrawPanel({ itemId, box, onClose, onDone }: { itemId: string; box: Box | null; onClose: () => void; onDone: (done: Done) => void }) {
  const { libraryId } = useLibrary();
  const [error, setError] = useState<string | null>(null);

  const pick = async (who: Who) => {
    if (!box) return;
    setError(null);
    try {
      const { data } = await drawFace({ libraryId, itemId, box, ...('personId' in who ? { personId: who.personId } : { name: who.name }) });
      const message = data.recognisable
        ? `Marked ${who.name}.`
        : `Marked ${who.name}. There is no face to recognise there, so this only says they are in the photo.`;
      if (data.editId) onDone({ editIds: [data.editId], message });
      onClose();
    } catch (caught) {
      setError(failureMessage(caught, 'Could not save. Check your connection and try again.'));
    }
  };

  return (
    <div className="space-y-3 rounded-md border-[1.5px] border-paper/25 bg-raised p-4">
      <div className="flex items-center gap-3">
        <p className="min-w-0 flex-1 text-sm text-paper/70">
          {box ? 'Who is this?' : 'Drag a box round the face someone missed, or round their head if their face cannot be seen.'}
        </p>
        <button type="button" onClick={onClose} aria-label="Stop marking" className="flex size-9 items-center justify-center rounded-full text-paper/70 hover:bg-paper/15">
          <CloseIcon />
        </button>
      </div>
      {box && <NameField key={box.join()} onPick={pick} autoFocus />}
      {error && <ErrorNote>{error}</ErrorNote>}
    </div>
  );
}

/** Who is in a photo or video, as links to their pages. */
export function PeopleChips({ personIds }: { personIds: readonly string[] }) {
  const { people } = useLibrary();
  const shown = personIds.filter((id) => people[id] && !people[id]!.hidden);
  if (shown.length === 0) return null;
  return (
    <ul className="flex flex-wrap justify-center gap-1.5" aria-label="People in this">
      {shown.map((id) => (
        <li key={id}>
          <Link to={`/people/${id}`} className="flex items-center gap-1.5 rounded border border-paper/25 bg-raised py-0.5 pr-3 pl-0.5 text-xs text-paper hover:bg-paper/15 hover:text-label">
            <FaceImage faceId={people[id]!.coverFaceId} className="size-6 rounded-xs border border-paper/40" />
            {people[id]!.name || UNNAMED}
          </Link>
        </li>
      ))}
    </ul>
  );
}
