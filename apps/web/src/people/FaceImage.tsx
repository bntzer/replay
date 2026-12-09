import { useEffect, useState, type CSSProperties } from 'react';
import type { Face } from '../data/faces.ts';
import { useLibrary } from '../data/LibraryProvider.tsx';
import { faceUrl, screenUrl } from '../data/media.ts';
import { Button, PeopleIcon } from '../ui.tsx';

/** A face's own small picture. Something neutral while there is none to show. */
export function FaceImage({ faceId, className = '', alt = '' }: { faceId: string | null; className?: string; alt?: string }) {
  const { libraryId, mediaToken } = useLibrary();
  const [failed, setFailed] = useState<string | null>(null);
  if (!faceId || !mediaToken || failed === faceId) {
    return (
      <div role={alt ? 'img' : undefined} aria-label={alt || undefined} className={`flex items-center justify-center bg-raised text-paper/50 ${className}`}>
        <PeopleIcon className="size-1/3" />
      </div>
    );
  }
  return (
    <img
      src={faceUrl(mediaToken, libraryId, faceId)}
      alt={alt}
      loading="lazy"
      decoding="async"
      draggable={false}
      onError={() => setFailed(faceId)}
      className={`bg-raised object-cover ${className}`}
    />
  );
}

type PlacedFace = Pick<Face, 'id' | 'itemId' | 'box' | 'frameSec'>;
type Size = { width: number; height: number };

/** How much wider than the face the window into its photo is: the whole head, and a little of who and where. */
const ROOM = 2.8;

/** How far past the detected box the outline sits: the box runs from brow to chin and would cut through the face. */
const OUTLINE_MARGIN = 0.15;

/**
 * The square of the photo that puts the face in the middle with room around
 * it, as CSS for the photo, and where the face then is in that square.
 */
function windowOnto(box: PlacedFace['box'], { width, height }: Size): { photo: CSSProperties; face: CSSProperties } {
  const side = Math.min(width, height, Math.max(box[2] * width, box[3] * height) * ROOM);
  const left = Math.min(Math.max(0, (box[0] + box[2] / 2) * width - side / 2), width - side);
  const top = Math.min(Math.max(0, (box[1] + box[3] / 2) * height - side / 2), height - side);
  const percent = (v: number) => `${(v / side) * 100}%`;
  const [w, h] = [box[2] * width, box[3] * height];
  return {
    photo: { width: percent(width), left: percent(-left), top: percent(-top) },
    face: {
      left: percent(box[0] * width - left - w * OUTLINE_MARGIN),
      top: percent(box[1] * height - top - h * OUTLINE_MARGIN),
      width: percent(w * (1 + 2 * OUTLINE_MARGIN)),
      height: percent(h * (1 + 2 * OUTLINE_MARGIN)),
    },
  };
}

/**
 * A face seen in its photo, with more room around it than its own picture
 * has, and outlined so it is plain which of the people there is meant. A
 * face from a video keeps its own picture: the video's poster is another
 * moment.
 */
export function FaceInPhoto({ face, className = '' }: { face: PlacedFace; className?: string }) {
  const { libraryId, mediaToken } = useLibrary();
  const [size, setSize] = useState<Size | null>(null);
  const [failed, setFailed] = useState(false);
  if (face.frameSec !== null || failed || !mediaToken) return <FaceImage faceId={face.id} className={className} />;
  const placed = size ? windowOnto(face.box, size) : null;
  return (
    <div className={`relative overflow-hidden bg-raised ${className}`}>
      <img
        src={screenUrl(mediaToken, libraryId, face.itemId)}
        alt=""
        loading="lazy"
        decoding="async"
        draggable={false}
        onLoad={(event) => setSize({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })}
        onError={() => setFailed(true)}
        className="absolute max-w-none"
        style={placed?.photo ?? { visibility: 'hidden' }}
      />
      {placed && (
        <span aria-hidden className="absolute rounded-xs border-2 border-label shadow-[0_0_0_9999px_rgba(0,0,0,0.45)]" style={placed.face} />
      )}
    </div>
  );
}

/** The whole photo a face is in, with the face outlined. */
export function FacePhoto({ face, label, onClose }: { face: PlacedFace; label: string; onClose: () => void }) {
  const { libraryId, mediaToken } = useLibrary();
  const [x, y, w, h] = face.box;
  useEffect(() => {
    const close = (event: KeyboardEvent) => event.key === 'Escape' && onClose();
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [onClose]);
  return (
    <div role="dialog" aria-modal="true" aria-label={label} onClick={onClose} className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-4 bg-ink/90 p-4">
      {mediaToken && (
        <div className="relative max-h-[80vh] max-w-full" onClick={(event) => event.stopPropagation()}>
          <img src={screenUrl(mediaToken, libraryId, face.itemId)} alt={label} className="block max-h-[80vh] max-w-full rounded border-[1.5px] border-paper/40 object-contain" />
          {face.frameSec === null && (
            <span
              aria-hidden
              className="absolute rounded-xs border-2 border-label shadow-[0_0_0_9999px_rgba(0,0,0,0.35)]"
              style={{ left: `${x * 100}%`, top: `${y * 100}%`, width: `${w * 100}%`, height: `${h * 100}%` }}
            />
          )}
        </div>
      )}
      <Button onClick={onClose}>Close</Button>
    </div>
  );
}
