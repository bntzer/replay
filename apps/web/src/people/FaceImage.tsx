import { useState } from 'react';
import { useLibrary } from '../data/LibraryProvider.tsx';
import { faceUrl } from '../data/media.ts';
import { PeopleIcon } from '../ui.tsx';

/** A face's own small picture. Something neutral while there is none to show. */
export function FaceImage({ faceId, className = '', alt = '' }: { faceId: string | null; className?: string; alt?: string }) {
  const { libraryId, mediaToken } = useLibrary();
  const [failed, setFailed] = useState<string | null>(null);
  if (!faceId || !mediaToken || failed === faceId) {
    return (
      <div role={alt ? 'img' : undefined} aria-label={alt || undefined} className={`flex items-center justify-center bg-stone-800 text-stone-500 ${className}`}>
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
      className={`bg-stone-800 object-cover ${className}`}
    />
  );
}
