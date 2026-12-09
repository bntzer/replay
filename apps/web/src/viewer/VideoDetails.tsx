import { useMemo, useState, type FormEvent, type RefObject } from 'react';
import {
  CHAPTER_TITLE_MAX_LENGTH,
  EVENT_MAX_LENGTH,
  formatDateInput,
  formatDuration,
  formatTakenDate,
  paths,
  personLabel,
  type Chapter,
  type ItemDoc,
} from '@replay/shared';
import { drawFace, editChapters, failureMessage } from '../data/actions.ts';
import type { Item } from '../data/buckets.ts';
import type { Face } from '../data/faces.ts';
import { useLibrary } from '../data/LibraryProvider.tsx';
import type { Captions } from '../data/transcript.ts';
import { useLiveDoc } from '../data/useLiveDoc.ts';
import { FaceImage } from '../people/FaceImage.tsx';
import { NameField, type Who } from '../people/NameField.tsx';
import type { Done } from '../people/UndoBar.tsx';
import type { PlayerHandle } from '../player/Player.tsx';
import { Button, CloseIcon, ErrorNote, INPUT_CLASS, PlusIcon } from '../ui.tsx';

type Panel = 'people' | 'chapters' | 'said' | 'mark';

/** Long enough to be worth splitting into chapters by hand. */
const CHAPTERS_BY_HAND_SEC = 120;

const TAB = 'rounded border-[1.5px] px-3 py-1 text-xs font-medium';

interface VideoDetailsProps {
  item: Item;
  faces: Face[] | null;
  player: RefObject<PlayerHandle | null>;
  captions: Captions | null;
  onSelectFace: (faceId: string) => void;
  onDone: (done: Done) => void;
}

/** Who is in a video and when, its chapters, and what is said, each a tap from that moment. */
export function VideoDetails({ item, faces, player, captions, onSelectFace, onDone }: VideoDetailsProps) {
  const { libraryId, isAdmin } = useLibrary();
  const [panel, setPanel] = useState<Panel | null>(null);
  const [markAt, setMarkAt] = useState(0);
  // Read here as well, since a list of search results is not kept up to date.
  const live = useLiveDoc<Pick<ItemDoc, 'chapters'>>(paths.item(libraryId, item.id));
  const chapters = live?.chapters ?? item.chapters ?? [];
  const canChapter = chapters.length > 0 || (isAdmin && (item.durationSec ?? 0) >= CHAPTERS_BY_HAND_SEC);
  const seek = (sec: number) => player.current?.seek(sec);
  const toggle = (next: Panel) => {
    if (next === 'mark') setMarkAt(player.current?.time() ?? 0);
    setPanel(panel === next ? null : next);
  };

  const tabs: Array<{ id: Panel; label: string; shown: boolean }> = [
    { id: 'people', label: `Who is in it${faces?.length ? ` (${faces.length})` : ''}`, shown: Boolean(faces?.length) },
    { id: 'chapters', label: chapters.length ? `Chapters (${chapters.length})` : 'Chapters', shown: canChapter },
    { id: 'said', label: 'What is said', shown: Boolean(captions) },
    { id: 'mark', label: 'Mark who is here', shown: true },
  ];

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap justify-center gap-1.5">
        {tabs
          .filter((tab) => tab.shown)
          .map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => toggle(tab.id)}
              aria-expanded={panel === tab.id}
              className={`${TAB} ${panel === tab.id ? '-rotate-1 border-ink bg-accent text-white' : 'border-paper/25 bg-raised text-paper hover:bg-paper/15'}`}
            >
              {tab.label}
            </button>
          ))}
      </div>
      {panel === 'people' && faces && <Appearances faces={faces} player={player} onSelectFace={onSelectFace} />}
      {panel === 'chapters' && <Chapters itemId={item.id} chapters={chapters} player={player} onDone={onDone} />}
      {panel === 'said' && captions && (
        <ol className="max-h-40 space-y-1 overflow-y-auto rounded-md border-[1.5px] border-paper/25 bg-raised p-3 text-sm">
          {captions.segments.map((segment, i) => (
            <li key={i}>
              <button type="button" onClick={() => seek(segment.start)} className="flex gap-3 text-left hover:text-label">
                <span className="w-12 shrink-0 font-mono text-[11px] font-bold text-label tabular-nums">{formatDuration(segment.start)}</span>
                <span className="text-paper">{segment.text}</span>
              </button>
            </li>
          ))}
        </ol>
      )}
      {panel === 'mark' && <MarkPanel itemId={item.id} sec={markAt} onClose={() => setPanel(null)} onDone={onDone} />}
    </div>
  );
}

/** Each person once, at the first time they are seen. Tapping again goes on to the next time. */
function Appearances({ faces, player, onSelectFace }: { faces: Face[]; player: RefObject<PlayerHandle | null>; onSelectFace: (faceId: string) => void }) {
  const { people } = useLibrary();
  const rows = useMemo(() => {
    const byPerson = new Map<string, { personId: string | null; faceId: string; times: number[] }>();
    for (const face of faces) {
      const times = face.seenAt.length ? face.seenAt : [face.frameSec ?? 0];
      const person = face.personId ? people[face.personId] : undefined;
      if (person?.hidden) continue;
      const key = face.personId ?? face.id;
      const row = byPerson.get(key) ?? { personId: face.personId, faceId: face.id, times: [] };
      row.times.push(...times);
      byPerson.set(key, row);
    }
    return [...byPerson.values()]
      .map((row) => ({ ...row, times: [...new Set(row.times)].sort((a, b) => a - b) }))
      .sort((a, b) => a.times[0]! - b.times[0]!);
  }, [faces, people]);

  const jump = (times: number[]) => {
    const now = player.current?.time() ?? 0;
    player.current?.seek(times.find((t) => t > now + 1) ?? times[0]!);
  };

  return (
    <ul className="flex flex-wrap justify-center gap-1.5" aria-label="When each person is seen">
      {rows.map((row) => {
        const person = row.personId ? people[row.personId] : undefined;
        const named = Boolean(person?.name);
        return (
          <li key={row.personId ?? row.faceId}>
            <button
              type="button"
              onClick={() => {
                jump(row.times);
                if (!named) onSelectFace(row.faceId);
              }}
              title={row.times.length > 1 ? `Seen ${row.times.length} times. Tap again for the next.` : undefined}
              className="flex items-center gap-1.5 rounded border border-paper/25 bg-raised py-0.5 pr-3 pl-0.5 text-xs text-paper hover:bg-paper/15 hover:text-label"
            >
              <FaceImage faceId={person?.coverFaceId ?? row.faceId} className="size-6 rounded-xs border border-paper/40" />
              {named ? personLabel(person) : 'Who is this?'}
              <span className="font-mono text-[10px] font-bold text-label tabular-nums">{formatDuration(row.times[0]!)}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function MarkPanel({ itemId, sec, onClose, onDone }: { itemId: string; sec: number; onClose: () => void; onDone: (done: Done) => void }) {
  const { libraryId } = useLibrary();
  const [error, setError] = useState<string | null>(null);
  const at = formatDuration(sec);

  const pick = async (who: Who) => {
    setError(null);
    try {
      const { data } = await drawFace({ libraryId, itemId, sec, ...('personId' in who ? { personId: who.personId } : { name: who.name }) });
      const message = data.recognisable
        ? `Marked ${who.name} at ${at}.`
        : `Marked ${who.name} at ${at}. No face could be seen then, so this only says they are in the video.`;
      if (data.editId) onDone({ editIds: [data.editId], message });
      onClose();
    } catch (caught) {
      setError(failureMessage(caught, 'Could not save. Check your connection and try again.'));
    }
  };

  return (
    <div className="space-y-3 rounded-md border-[1.5px] border-paper/25 bg-raised p-4">
      <div className="flex items-center gap-3">
        <p className="min-w-0 flex-1 text-sm text-paper/70">Who is in the video at {at}? Pause where they are best seen.</p>
        <button type="button" onClick={onClose} aria-label="Stop marking" className="flex size-9 items-center justify-center rounded-full text-paper/70 hover:bg-paper/15">
          <CloseIcon />
        </button>
      </div>
      <NameField onPick={pick} autoFocus />
      {error && <ErrorNote>{error}</ErrorNote>}
    </div>
  );
}

const chapterName = (chapter: Chapter, index: number) => chapter.title || `Part ${index + 1}`;

interface ChaptersProps {
  itemId: string;
  chapters: readonly Chapter[];
  player: RefObject<PlayerHandle | null>;
  onDone: (done: Done) => void;
}

function Chapters({ itemId, chapters, player, onDone }: ChaptersProps) {
  const { isAdmin } = useLibrary();
  const [editing, setEditing] = useState(false);

  if (editing) return <ChapterEditor itemId={itemId} chapters={chapters} player={player} onClose={() => setEditing(false)} onDone={onDone} />;
  return (
    <div className="rounded-md border-[1.5px] border-paper/25 bg-raised p-3">
      {chapters.length === 0 ? (
        <p className="text-sm text-paper/70">No chapters yet. Long tapes are split where each recording starts once they are analysed on the Mac.</p>
      ) : (
        <ol className="max-h-40 space-y-1 overflow-y-auto text-sm">
          {chapters.map((chapter, i) => (
            <li key={chapter.startSec}>
              <button type="button" onClick={() => player.current?.seek(chapter.startSec)} className="flex w-full gap-3 text-left hover:text-label">
                <span className="w-12 shrink-0 font-mono text-[11px] font-bold text-label tabular-nums">{formatDuration(chapter.startSec)}</span>
                <span className="min-w-0 flex-1 truncate text-paper">{chapterName(chapter, i)}</span>
                {chapter.takenAt && (
                  <span className="shrink-0 text-paper/70" title={chapter.dateSource === 'stamp' ? 'Read from the date stamp' : undefined}>
                    {formatTakenDate(chapter)}
                  </span>
                )}
              </button>
              {chapter.event && <p className="pl-15 text-xs text-paper/50">{chapter.event}</p>}
            </li>
          ))}
        </ol>
      )}
      {isAdmin && (
        <div className="mt-2 flex justify-end">
          <Button variant="darkGhost" onClick={() => setEditing(true)}>
            {chapters.length ? 'Edit the chapters' : 'Add chapters'}
          </Button>
        </div>
      )}
    </div>
  );
}

interface Draft {
  startSec: number;
  title: string;
  date: string;
  event: string;
}

function ChapterEditor({ itemId, chapters, player, onClose, onDone }: ChaptersProps & { onClose: () => void }) {
  const { libraryId } = useLibrary();
  const [drafts, setDrafts] = useState<Draft[]>(() =>
    chapters.map((chapter) => ({ startSec: chapter.startSec, title: chapter.title, date: formatDateInput(chapter), event: chapter.event ?? '' })),
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const change = (index: number, patch: Partial<Draft>) => setDrafts((list) => list.map((draft, i) => (i === index ? { ...draft, ...patch } : draft)));
  const add = () => {
    const sec = Math.floor(player.current?.time() ?? 0);
    if (drafts.some((draft) => Math.abs(draft.startSec - sec) < 1)) return;
    setDrafts((list) => [...list, { startSec: sec, title: '', date: '', event: '' }].sort((a, b) => a.startSec - b.startSec));
  };

  const save = async (submitted: FormEvent) => {
    submitted.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const { data } = await editChapters({
        libraryId,
        itemId,
        chapters: drafts.map((draft) => ({ startSec: draft.startSec, title: draft.title, date: draft.date, event: draft.event.trim() || null })),
      });
      if (data.editId) onDone({ editIds: [data.editId], message: 'Saved the chapters.' });
      onClose();
    } catch (caught) {
      setError(failureMessage(caught, 'Could not save. Check your connection and try again.'));
      setSaving(false);
    }
  };

  return (
    <form onSubmit={save} className="space-y-2 rounded-md border-[1.5px] border-paper/25 bg-raised p-3">
      <ol className="max-h-56 space-y-2 overflow-y-auto">
        {drafts.map((draft, i) => (
          <li key={draft.startSec} className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={() => player.current?.seek(draft.startSec)} className="w-12 shrink-0 text-left font-mono text-[11px] font-bold text-label tabular-nums hover:text-paper">
              {formatDuration(draft.startSec)}
            </button>
            <input
              aria-label="Name"
              placeholder={`Part ${i + 1}`}
              maxLength={CHAPTER_TITLE_MAX_LENGTH}
              value={draft.title}
              onChange={(e) => change(i, { title: e.target.value })}
              className={`${INPUT_CLASS} min-w-32 flex-1`}
            />
            <input
              aria-label="Date"
              placeholder="1994-12-25"
              value={draft.date}
              onChange={(e) => change(i, { date: e.target.value })}
              className={`${INPUT_CLASS} w-32`}
            />
            <input
              aria-label="Event"
              placeholder="Event"
              maxLength={EVENT_MAX_LENGTH}
              value={draft.event}
              onChange={(e) => change(i, { event: e.target.value })}
              className={`${INPUT_CLASS} w-36`}
            />
            <button
              type="button"
              onClick={() => setDrafts((list) => list.filter((_, j) => j !== i))}
              aria-label={`Remove the chapter at ${formatDuration(draft.startSec)}`}
              className="flex size-8 items-center justify-center rounded-full text-paper/70 hover:bg-paper/15 hover:text-paper"
            >
              <CloseIcon />
            </button>
          </li>
        ))}
      </ol>
      {error && <ErrorNote>{error}</ErrorNote>}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button variant="darkGhost" onClick={add}>
          <PlusIcon /> A chapter starts here
        </Button>
        <div className="flex gap-2">
          <Button variant="darkGhost" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" disabled={saving}>
            {saving ? 'Saving…' : 'Save'}
          </Button>
        </div>
      </div>
    </form>
  );
}
