import { Suspense, lazy, useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode, type PointerEvent as ReactPointerEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import {
  CAPTION_MAX_LENGTH,
  EVENT_MAX_LENGTH,
  eventKey,
  formatBytes,
  formatDateInput,
  formatTakenDate,
  formatTakenTime,
  isResumable,
} from '@replay/shared';
import { deleteItem, failureMessage, setFavorite, updateItem } from '../data/actions.ts';
import type { Item } from '../data/buckets.ts';
import { useItemFaces } from '../data/faces.ts';
import { useLibrary } from '../data/LibraryProvider.tsx';
import { useCaptions } from '../data/transcript.ts';
import type { PlayerHandle } from '../player/Player.tsx';
import { liveUrl, originalUrl, screenUrl, thumbUrl } from '../data/media.ts';
import { DrawLayer, DrawPanel, FaceBoxes, FacePanel, PeopleChips, type Box } from '../people/FaceOverlay.tsx';
import { ItemTags } from './ItemTags.tsx';
import { VideoDetails } from './VideoDetails.tsx';
import { UndoBar, type Done } from '../people/UndoBar.tsx';
import {
  BackIcon,
  Button,
  CloseIcon,
  DownloadIcon,
  EditIcon,
  ErrorNote,
  FaceIcon,
  HeartFilledIcon,
  HeartIcon,
  INPUT_CLASS,
  Input,
  LiveIcon,
  NextIcon,
  Spinner,
  TrashIcon,
} from '../ui.tsx';

// The player is the heaviest part of the app, and looking at photos does not need it.
const Player = lazy(() => import('../player/Player.tsx').then((module) => ({ default: module.Player })));

interface ViewerProps {
  /** Everything that can be stepped through, in the order it is shown. Null while loading. */
  items: Item[] | null;
  itemId: string;
  onShow: (itemId: string) => void;
  /** Called when stepping past the first or last item, where there may be more beyond. */
  onEdge?: (direction: -1 | 1) => void;
  /** Whether there is anything beyond the first and the last item for `onEdge` to go to. */
  beyond?: { before: boolean; after: boolean };
  onClose: () => void;
  /** Called after an edit files the item on a different page of the stream. */
  onMoved?: (bucket: string) => void;
}

const ACTION =
  'flex size-11 items-center justify-center rounded-md text-paper hover:bg-paper/15 ' +
  'focus-visible:outline-2 focus-visible:outline-label disabled:opacity-40';

/** A photo, with its Live Photo motion where it has one. `children` are laid over it, sized to the picture. */
function Photo({ item, token, libraryId, children }: { item: Item; token: string; libraryId: string; children?: ReactNode }) {
  const video = useRef<HTMLVideoElement>(null);
  const [moving, setMoving] = useState(false);
  const [loaded, setLoaded] = useState(false);

  const start = useCallback(() => {
    const element = video.current;
    if (!element) return;
    element.currentTime = 0;
    setMoving(true);
    // Sound needs a tap or a press. A hover does not count, so that falls back to silence.
    element.muted = false;
    element.play().catch(() => {
      element.muted = true;
      return element.play().catch(() => setMoving(false));
    });
  }, []);

  const stop = useCallback(() => {
    video.current?.pause();
    setMoving(false);
  }, []);

  // With a mouse, resting on the badge plays it, and a click there should not then stop it.
  const hovering = useRef(false);

  // Press and hold plays the motion, the way it does on a phone.
  const onPointerDown = (event: ReactPointerEvent) => {
    if (item.live && event.button === 0) start();
  };

  return (
    <div
      className="relative max-h-full max-w-full select-none [-webkit-touch-callout:none]"
      style={{ aspectRatio: `${item.width} / ${item.height}`, height: '100%' }}
      onPointerDown={onPointerDown}
      onPointerUp={stop}
      onPointerCancel={stop}
      onPointerLeave={stop}
      onContextMenu={(event) => item.live && event.preventDefault()}
    >
      {/* The thumbnail is almost always on the device already, and fills in until the full picture arrives. */}
      <img
        src={thumbUrl(token, libraryId, item.id)}
        crossOrigin="anonymous"
        alt=""
        draggable={false}
        className={`absolute inset-0 size-full object-contain ${loaded ? 'opacity-0' : 'opacity-100'}`}
      />
      <img
        src={screenUrl(token, libraryId, item.id)}
        alt={item.caption || item.aiCaption || item.event || 'Photo'}
        draggable={false}
        onLoad={() => setLoaded(true)}
        className="absolute inset-0 size-full object-contain"
      />
      {item.live && (
        <>
          <video
            ref={video}
            src={liveUrl(token, libraryId, item.id)}
            playsInline
            preload="metadata"
            onEnded={stop}
            className={`pointer-events-none absolute inset-0 size-full object-contain ${
              moving ? 'opacity-100' : 'opacity-0'
            }`}
          />
          <button
            type="button"
            onPointerEnter={(event) => {
              if (event.pointerType !== 'mouse') return;
              hovering.current = true;
              start();
            }}
            onPointerLeave={() => {
              hovering.current = false;
              stop();
            }}
            onPointerDown={(event) => event.stopPropagation()}
            onPointerUp={(event) => event.stopPropagation()}
            onClick={() => (moving && !hovering.current ? stop() : moving ? undefined : start())}
            className="absolute top-3 left-3 flex items-center gap-1.5 rounded-xs border border-ink bg-label py-1 pr-2.5 pl-1.5 font-mono text-[11px] font-bold tracking-wider text-ink uppercase"
            aria-label="Play the Live Photo"
          >
            <LiveIcon className="size-4" />
            LIVE
          </button>
        </>
      )}
      {children}
    </div>
  );
}

const SHOW_FACES = 'replay.showFaces';

interface ItemEdit {
  caption: string;
  event: string | null;
  date: string;
}

function EditForm({ item, onSave, onCancel }: { item: Item; onSave: (edit: ItemEdit) => Promise<void>; onCancel: () => void }) {
  const { events } = useLibrary();
  const [caption, setCaption] = useState(item.caption);
  const [event, setEvent] = useState(item.event ?? '');
  const [date, setDate] = useState(formatDateInput(item));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async (submitted: FormEvent) => {
    submitted.preventDefault();
    setSaving(true);
    setError(null);
    try {
      await onSave({ caption, event: event.trim() || null, date });
    } catch (caught) {
      setError(failureMessage(caught, 'Could not save. Check your connection and try again.'));
      setSaving(false);
    }
  };

  return (
    <form onSubmit={save} className="space-y-3 rounded-md border-[1.5px] border-paper/25 bg-raised p-4">
      <label className="block text-sm">
        <span className="mb-1 flex items-baseline gap-2 text-paper/70">
          Caption
          {item.aiCaption && caption.trim() !== item.aiCaption && (
            <button type="button" onClick={() => setCaption(item.aiCaption!)} className="text-xs text-label hover:underline">
              Use Gemini’s caption
            </button>
          )}
        </span>
        <textarea
          rows={2}
          maxLength={CAPTION_MAX_LENGTH}
          value={caption}
          onChange={(e) => setCaption(e.target.value)}
          className={INPUT_CLASS}
        />
      </label>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block text-sm">
          <span className="mb-1 block text-paper/70">Event</span>
          <Input list="event-names" maxLength={EVENT_MAX_LENGTH} value={event} onChange={(e) => setEvent(e.target.value)} />
          <datalist id="event-names">
            {events.map((entry) => (
              <option key={entry.key} value={entry.name} />
            ))}
          </datalist>
        </label>
        <label className="block text-sm">
          <span className="mb-1 block text-paper/70">Date</span>
          <Input placeholder="1994-12-25, 1994-12, 1994 or 1990s" value={date} onChange={(e) => setDate(e.target.value)} />
        </label>
      </div>
      <p className="text-xs text-paper/50">Written as 1994-12-25. Just 1994-12, 1994 or 1990s is fine, and empty if nobody knows.</p>
      {error && <ErrorNote>{error}</ErrorNote>}
      <div className="flex justify-end gap-2">
        <Button variant="darkGhost" onClick={onCancel} disabled={saving}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" disabled={saving}>
          {saving ? 'Saving…' : 'Save'}
        </Button>
      </div>
    </form>
  );
}

/** One photo or video, full screen, with the rest of the list a key press or a swipe away. */
export function Viewer({ items, itemId, onShow, onEdge, beyond, onClose, onMoved }: ViewerProps) {
  const { user, libraryId, isAdmin, mediaToken, favorites, memberNames, progress } = useLibrary();
  const [panel, setPanel] = useState<'edit' | 'delete' | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const swipe = useRef<{ x: number; y: number } | null>(null);
  const faces = useItemFaces(libraryId, itemId);
  const [params] = useSearchParams();
  const startParam = params.get('t');
  const startSec = startParam !== null && Number.isFinite(Number(startParam)) ? Math.max(0, Number(startParam)) : null;
  const player = useRef<PlayerHandle>(null);
  const [showFaces, setShowFaces] = useState(() => localStorage.getItem(SHOW_FACES) === 'on');
  const [faceId, setFaceId] = useState<string | null>(null);
  /** Null unless marking a face; then the box drawn so far, if any. */
  const [drawing, setDrawing] = useState<{ box: Box | null } | null>(null);
  const [done, setDone] = useState<Done | null>(null);
  const closeDone = useCallback(() => setDone(null), []);

  // A change made here reaches the list before, or after, the server answers. While one is under way the
  // item going missing from the list is our own doing, and no reason to close.
  const [pending, setPending] = useState<'sending' | 'settling' | null>(null);
  const settleFrom = useRef<Item[] | null>(null);
  const lastShown = useRef<Item | null>(null);

  const index = items?.findIndex((candidate) => candidate.id === itemId) ?? -1;
  const found = index >= 0 ? items![index]! : null;
  if (found) lastShown.current = found;
  const item = found ?? (pending && lastShown.current?.id === itemId ? lastShown.current : null);
  const editing = panel !== null || faceId !== null || drawing !== null;
  const captions = useCaptions(libraryId, item?.kind === 'video' ? itemId : null);

  // Another moment of the video already playing, such as a second search result in it.
  const shownStart = useRef(startSec);
  useEffect(() => {
    if (startSec === null || startSec === shownStart.current) return;
    shownStart.current = startSec;
    player.current?.seek(startSec);
  }, [startSec]);

  const step = useCallback(
    (direction: -1 | 1) => {
      if (!items || index < 0) return;
      const next = items[index + direction];
      if (next) onShow(next.id);
      else onEdge?.(direction);
    },
    [items, index, onShow, onEdge],
  );

  // A different item starts with its panels closed.
  useEffect(() => {
    setPanel(null);
    setFaceId(null);
    setDrawing(null);
    setError(null);
    setPending(null);
  }, [itemId]);

  // An edit has settled once the item is back in a list: the same one, or after a change of date the one it moved to.
  useEffect(() => {
    if (pending !== 'settling') return;
    if (found && items !== settleFrom.current) {
      setPending(null);
      return;
    }
    // Not for ever, though.
    const timer = setTimeout(() => setPending(null), 10_000);
    return () => clearTimeout(timer);
  }, [pending, found, items]);

  // The item was deleted by someone else: close rather than show nothing.
  useEffect(() => {
    if (items && index < 0 && !pending) onClose();
  }, [items, index, pending, onClose]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // Typing in the edit form, or working the video's own controls, is not navigation.
      const target = event.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, media-controller')) return;
      if (event.key === 'Escape') {
        if (editing) {
          setPanel(null);
          setFaceId(null);
          setDrawing(null);
        } else onClose();
      } else if (event.key === 'ArrowLeft' && !editing) step(-1);
      else if (event.key === 'ArrowRight' && !editing) step(1);
      else return;
      event.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [step, onClose, editing]);

  // The page behind must not scroll while this is open.
  useEffect(() => {
    const previous = document.documentElement.style.overflow;
    document.documentElement.style.overflow = 'hidden';
    return () => {
      document.documentElement.style.overflow = previous;
    };
  }, []);

  // Fetch the pictures either side, so stepping to them is instant.
  useEffect(() => {
    if (!items || index < 0 || !mediaToken) return;
    for (const neighbour of [items[index + 1], items[index - 1]]) {
      if (neighbour) new Image().src = screenUrl(mediaToken, libraryId, neighbour.id);
    }
  }, [items, index, mediaToken, libraryId]);

  if (!item || !mediaToken) {
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink">
        <button type="button" onClick={onClose} aria-label="Close" className={`${ACTION} absolute top-3 left-3`}>
          <CloseIcon />
        </button>
        <Spinner />
      </div>
    );
  }

  const favorite = favorites.has(item.id);
  const canDelete = isAdmin || (item.uploadedBy !== null && item.uploadedBy === user.uid);
  const time = formatTakenTime(item);
  const saved = progress.get(item.id);
  const addedBy = item.uploadedBy ? (memberNames.get(item.uploadedBy) ?? 'a former member') : null;

  const selectedFace = faceId ? faces?.find((face) => face.id === faceId) : undefined;
  const toggleFaces = () => {
    localStorage.setItem(SHOW_FACES, showFaces ? 'off' : 'on');
    setShowFaces(!showFaces);
    setFaceId(null);
    setDrawing(null);
  };
  const selectFace = (id: string) => {
    setPanel(null);
    setFaceId(id);
  };
  const startDrawing = () => {
    setPanel(null);
    setFaceId(null);
    setDrawing({ box: null });
  };

  const toggleFavorite = () => {
    void setFavorite(libraryId, user.uid, item.id, !favorite).catch(() => setError('Could not save that. Check your connection.'));
  };

  const save = async (edit: ItemEdit) => {
    setPending('sending');
    try {
      const { data } = await updateItem({ libraryId, itemId: item.id, ...edit });
      const moved = data.bucket !== item.bucket;
      settleFrom.current = moved ? items : null;
      setPending('settling');
      setPanel(null);
      if (moved) onMoved?.(data.bucket);
    } catch (caught) {
      setPending(null);
      throw caught;
    }
  };

  const remove = async () => {
    setBusy(true);
    setError(null);
    setPending('sending');
    // Worked out now: by the time the server answers, the list may already be without it.
    const neighbour = found ? (items![index + 1] ?? items![index - 1]) : undefined;
    try {
      await deleteItem({ libraryId, itemId: item.id });
      if (neighbour) onShow(neighbour.id);
      else onClose();
    } catch (caught) {
      setPending(null);
      setError(failureMessage(caught, 'Could not delete it. Check your connection and try again.'));
    } finally {
      setBusy(false);
    }
  };

  const onTouchStart = (event: React.TouchEvent) => {
    const touch = event.touches.length === 1 ? event.touches[0] : null;
    swipe.current = touch ? { x: touch.clientX, y: touch.clientY } : null;
  };
  const onTouchEnd = (event: React.TouchEvent) => {
    const began = swipe.current;
    const touch = event.changedTouches[0];
    swipe.current = null;
    if (!began || !touch || editing) return;
    const [dx, dy] = [touch.clientX - began.x, touch.clientY - began.y];
    // Sideways and decisive. Anything else is a press, a scroll or a pinch.
    if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) step(dx < 0 ? 1 : -1);
  };

  return (
    <div role="dialog" aria-modal="true" aria-label="Viewer" className="fixed inset-0 z-50 flex flex-col bg-ink">
      <header className="flex shrink-0 items-center gap-1 px-2 pt-[max(0.5rem,env(safe-area-inset-top))] pb-2">
        <button type="button" onClick={onClose} aria-label="Close" className={ACTION}>
          <CloseIcon />
        </button>
        <div className="min-w-0 flex-1 px-1">
          <p className="truncate font-display text-base font-bold tracking-wide text-paper uppercase">
            {formatTakenDate(item)}
            {time && <span className="pl-2 font-mono text-[11px] font-bold tracking-wider text-label tabular-nums"> {time}</span>}
          </p>
          {item.event && (
            <Link to={`/event/${eventKey(item.event)}`} className="block truncate text-xs text-paper/70 hover:text-label">
              {item.event}
            </Link>
          )}
        </div>
        <button
          type="button"
          onClick={toggleFavorite}
          aria-pressed={favorite}
          aria-label={favorite ? 'Remove from your favourites' : 'Add to your favourites'}
          title={favorite ? 'Remove from your favourites' : 'Add to your favourites'}
          className={`${ACTION} ${favorite ? 'text-accent' : ''}`}
        >
          {favorite ? <HeartFilledIcon /> : <HeartIcon />}
        </button>
        {item.kind === 'photo' && faces && (
          <button
            type="button"
            onClick={toggleFaces}
            aria-pressed={showFaces}
            aria-label={showFaces ? 'Hide the faces' : 'Show who is who'}
            title={showFaces ? 'Hide the faces' : 'Show who is who'}
            className={`${ACTION} ${showFaces ? 'text-label' : ''}`}
          >
            <FaceIcon />
          </button>
        )}
        <a
          href={originalUrl(mediaToken, item.original.key)}
          download={item.original.fileName}
          aria-label="Download the original"
          title={`Download the original (${formatBytes(item.original.bytes)})`}
          className={ACTION}
        >
          <DownloadIcon />
        </a>
        {isAdmin && (
          <button
            type="button"
            onClick={() => {
              setFaceId(null);
              setDrawing(null);
              setPanel(panel === 'edit' ? null : 'edit');
            }}
            aria-expanded={panel === 'edit'}
            aria-label="Edit the caption, event and date"
            title="Edit the caption, event and date"
            className={ACTION}
          >
            <EditIcon />
          </button>
        )}
        {canDelete && (
          <button
            type="button"
            onClick={() => {
              setFaceId(null);
              setDrawing(null);
              setPanel(panel === 'delete' ? null : 'delete');
            }}
            aria-expanded={panel === 'delete'}
            aria-label="Delete"
            title="Delete"
            className={ACTION}
          >
            <TrashIcon />
          </button>
        )}
      </header>

      <div
        // A size container, so that the player can be told to fit whatever height is left once the panels below have taken theirs.
        className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden [container-type:size] [--player-max-height:100cqh]"
        onTouchStart={onTouchStart}
        onTouchEnd={onTouchEnd}
      >
        {item.kind === 'video' ? (
          <Suspense fallback={<Spinner />}>
            <Player
              key={item.id}
              video={{
                id: item.id,
                title: item.caption || item.event || formatTakenDate(item),
                durationSec: item.durationSec ?? 0,
                width: item.width,
                height: item.height,
              }}
              startAt={startSec ?? (saved && isResumable(saved) ? saved.positionSec : 0)}
              captions={captions && { url: captions.url, language: captions.language }}
              ref={player}
            />
          </Suspense>
        ) : (
          <Photo key={item.id} item={item} token={mediaToken} libraryId={libraryId}>
            {drawing ? (
              <DrawLayer box={drawing.box} onBox={(box) => setDrawing({ box })} />
            ) : (
              showFaces && faces && <FaceBoxes faces={faces} selected={faceId} onSelect={selectFace} />
            )}
          </Photo>
        )}

        {index > 0 || (onEdge && beyond?.before !== false) ? (
          <button type="button" onClick={() => step(-1)} aria-label="Previous" className={`${ACTION} absolute top-1/2 left-2 hidden -translate-y-1/2 border-[1.5px] border-paper/25 bg-ink/60 sm:flex`}>
            <BackIcon />
          </button>
        ) : null}
        {index < (items?.length ?? 0) - 1 || (onEdge && beyond?.after !== false) ? (
          <button type="button" onClick={() => step(1)} aria-label="Next" className={`${ACTION} absolute top-1/2 right-2 hidden -translate-y-1/2 border-[1.5px] border-paper/25 bg-ink/60 sm:flex`}>
            <NextIcon />
          </button>
        ) : null}
      </div>

      <footer className="shrink-0 px-4 pt-2 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        <div className="mx-auto max-w-2xl space-y-2">
          {error && <ErrorNote>{error}</ErrorNote>}
          {drawing ? (
            <DrawPanel itemId={item.id} box={drawing.box} onClose={() => setDrawing(null)} onDone={setDone} />
          ) : selectedFace ? (
            <FacePanel key={selectedFace.id} face={selectedFace} onClose={() => setFaceId(null)} onDone={setDone} />
          ) : panel === 'edit' ? (
            <EditForm item={item} onSave={save} onCancel={() => setPanel(null)} />
          ) : panel === 'delete' ? (
            <div className="rounded-md border-[1.5px] border-paper/25 bg-raised p-4">
              <p className="text-sm text-paper">
                Delete this {item.kind === 'video' ? 'video' : 'photo'} for everyone in the family? The original goes too, and
                it cannot be undone.
              </p>
              <div className="mt-3 flex justify-end gap-2">
                <Button variant="darkGhost" onClick={() => setPanel(null)} disabled={busy}>
                  Keep
                </Button>
                <Button variant="danger" onClick={remove} disabled={busy}>
                  {busy ? 'Deleting…' : 'Delete'}
                </Button>
              </div>
            </div>
          ) : (
            <>
              {item.caption ? (
                <p className="text-center text-sm text-paper">{item.caption}</p>
              ) : (
                item.aiCaption && (
                  <p className="text-center text-sm text-paper/70">
                    {item.aiCaption} <span className="text-xs text-paper/50">(written by Gemini)</span>
                  </p>
                )
              )}
              {item.people && <PeopleChips personIds={item.people} />}
              {item.kind === 'video' && (
                <VideoDetails key={`video:${item.id}`} item={item} faces={faces} player={player} captions={captions} onSelectFace={selectFace} onDone={setDone} />
              )}
              {showFaces && item.kind === 'photo' && (
                <div className="flex justify-center">
                  <button type="button" onClick={startDrawing} className="rounded-xs px-2.5 py-0.5 text-xs text-paper/70 hover:bg-paper/15 hover:text-paper">
                    {faces?.length ? 'Someone missed? Mark their face' : 'No faces found. Mark one'}
                  </button>
                </div>
              )}
              <ItemTags key={item.id} item={item} />
              <p className="truncate text-center font-mono text-[11px] font-bold tracking-wider text-paper/50 uppercase tabular-nums">
                {addedBy ? `Added by ${addedBy} · ` : ''}
                {item.original.fileName}
              </p>
            </>
          )}
        </div>
      </footer>
      <UndoBar done={done} onClose={closeDone} />
    </div>
  );
}
