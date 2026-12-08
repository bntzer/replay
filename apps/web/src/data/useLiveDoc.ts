import { doc, onSnapshot } from 'firebase/firestore';
import { useEffect, useState } from 'react';
import { db } from '../firebase.ts';

/** A document, live. Undefined while loading, null when there is none. */
export function useLiveDoc<T>(path: string): T | null | undefined {
  const [data, setData] = useState<T | null | undefined>(undefined);
  useEffect(
    () =>
      onSnapshot(
        doc(db, path),
        (snapshot) => setData((snapshot.data() as T | undefined) ?? null),
        () => setData(null),
      ),
    [path],
  );
  return data;
}
