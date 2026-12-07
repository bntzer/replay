import { collection, onSnapshot, query, where, type Timestamp } from 'firebase/firestore';
import { useEffect, useSyncExternalStore } from 'react';
import { paths, type ItemDoc } from '@replay/shared';
import { db } from '../firebase.ts';

export interface Item extends ItemDoc<Timestamp> {
  id: string;
}

interface Entry {
  /** Null until the first answer that can be trusted arrives. */
  items: Item[] | null;
  /** True once the server has confirmed the contents, rather than the device's memory of them. */
  fresh: boolean;
  users: number;
  stop: (() => void) | null;
  release: ReturnType<typeof setTimeout> | null;
}

/** How long a page of the stream stays live after it scrolls away, in case it scrolls straight back. */
const LINGER_MS = 20_000;
/** Pages kept in memory after their listeners have stopped, so going back to them shows something at once. */
const MAX_IDLE = 60;

/**
 * Loads the stream a page ("bucket") at a time and keeps the pages on screen
 * live. One of these exists per open library.
 */
export class BucketStore {
  private readonly entries = new Map<string, Entry>();
  private readonly listeners = new Set<() => void>();
  private version = 0;

  constructor(private readonly libraryId: string) {}

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getVersion = () => this.version;

  private changed() {
    this.version += 1;
    for (const listener of this.listeners) listener();
  }

  items(bucket: string): Item[] | null {
    return this.entries.get(bucket)?.items ?? null;
  }

  /**
   * Whether a page's contents have been confirmed by the server. Until then
   * they are what this device last saw, which may be missing newer items.
   */
  isFresh(bucket: string): boolean {
    return this.entries.get(bucket)?.fresh ?? false;
  }

  /** Starts loading a page and keeps it live until the returned function is called. */
  retain(bucket: string): () => void {
    let entry = this.entries.get(bucket);
    if (!entry) {
      entry = { items: null, fresh: false, users: 0, stop: null, release: null };
      this.entries.set(bucket, entry);
    }
    // Moved to the end, which marks it as the most recently used.
    this.entries.delete(bucket);
    this.entries.set(bucket, entry);

    entry.users += 1;
    if (entry.release) {
      clearTimeout(entry.release);
      entry.release = null;
    }
    if (!entry.stop) {
      const target = entry;
      entry.stop = onSnapshot(
        query(collection(db, paths.items(this.libraryId)), where('bucket', '==', bucket)),
        { includeMetadataChanges: true },
        (snapshot) => {
          // An empty answer from the local cache means "not fetched yet", not "nothing here".
          if (snapshot.empty && snapshot.metadata.fromCache && target.items === null) return;
          target.items = snapshot.docs.map((doc) => ({ id: doc.id, ...(doc.data() as ItemDoc<Timestamp>) }));
          target.fresh = !snapshot.metadata.fromCache;
          this.changed();
        },
        () => {
          // Left as it is. The page shows what it last had, and loads again when next wanted.
          target.stop = null;
          target.fresh = false;
        },
      );
    }

    let released = false;
    return () => {
      if (released) return;
      released = true;
      const current = entry;
      current.users -= 1;
      if (current.users > 0) return;
      current.release = setTimeout(() => {
        current.release = null;
        current.stop?.();
        current.stop = null;
        current.fresh = false;
        this.forgetIdle();
      }, LINGER_MS);
    };
  }

  private forgetIdle() {
    const idle = [...this.entries].filter(([, entry]) => entry.users === 0 && !entry.stop);
    for (const [bucket] of idle.slice(0, Math.max(0, idle.length - MAX_IDLE))) this.entries.delete(bucket);
  }

  dispose() {
    for (const entry of this.entries.values()) {
      if (entry.release) clearTimeout(entry.release);
      entry.stop?.();
    }
    this.entries.clear();
    this.listeners.clear();
  }
}

/** Keeps the given pages loaded and live for as long as the component shows them. */
export function useBuckets(store: BucketStore, wanted: readonly string[]): number {
  const key = wanted.join(',');
  useEffect(() => {
    const releases = (key === '' ? [] : key.split(',')).map((bucket) => store.retain(bucket));
    return () => releases.forEach((release) => release());
  }, [store, key]);
  // Changes whenever any page's contents do, for callers to recompute from.
  return useSyncExternalStore(store.subscribe, store.getVersion);
}
