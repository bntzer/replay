import { doc, getDoc } from 'firebase/firestore';
import { useEffect, useState } from 'react';
import { paths, type TranscriptDoc } from '@replay/shared';
import { db } from '../firebase.ts';

export interface Captions {
  language: string | null;
  segments: TranscriptDoc['segments'];
  /** A WebVTT file of the segments, for the player. */
  url: string;
}

const pad = (value: number, length = 2) => String(value).padStart(length, '0');

function cueTime(sec: number): string {
  const ms = Math.max(0, Math.round(sec * 1000));
  return `${pad(Math.floor(ms / 3_600_000))}:${pad(Math.floor(ms / 60_000) % 60)}:${pad(Math.floor(ms / 1000) % 60)}.${pad(ms % 1000, 3)}`;
}

export function toWebVtt(segments: TranscriptDoc['segments']): string {
  const cues = segments.map((s) => `${cueTime(s.start)} --> ${cueTime(Math.max(s.end, s.start + 0.5))}\n${s.text.replace(/-->/g, '→')}`);
  return `WEBVTT\n\n${cues.join('\n\n')}\n`;
}

/** What is said in a video, once it has been transcribed. Null until then, or for photos. */
export function useCaptions(libraryId: string, itemId: string | null): Captions | null {
  const [captions, setCaptions] = useState<Captions | null>(null);
  useEffect(() => {
    setCaptions(null);
    if (!itemId) return;
    let url: string | null = null;
    let cancelled = false;
    getDoc(doc(db, paths.transcript(libraryId, itemId))).then(
      (snapshot) => {
        const transcript = snapshot.data() as TranscriptDoc | undefined;
        if (cancelled || !transcript?.segments?.length) return;
        url = URL.createObjectURL(new Blob([toWebVtt(transcript.segments)], { type: 'text/vtt' }));
        setCaptions({ language: transcript.language, segments: transcript.segments, url });
      },
      () => {},
    );
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [libraryId, itemId]);
  return captions;
}
