import { collection, doc, getDoc, onSnapshot, type Timestamp } from 'firebase/firestore';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  canAdminister,
  listEvents,
  listTags,
  paths,
  type EventEntry,
  type EventsSummaryDoc,
  type LibraryDoc,
  type MemberDoc,
  type MonthsSummaryDoc,
  type PeopleSummaryDoc,
  type PersonSummary,
  type ProgressDoc,
  type Role,
  type TagEntry,
  type TagsSummaryDoc,
} from '@replay/shared';
import type { User } from 'firebase/auth';
import { rememberLibrary, useAuth } from '../auth/AuthProvider.tsx';
import { db } from '../firebase.ts';
import { BucketStore } from './buckets.ts';
import { BROWSE_MIN_REMAINING_SEC, MediaAccessError, getMediaSession } from './media.ts';

/** `updatedAt` is null for an instant while a local write waits for the server's clock. */
export type Progress = ProgressDoc<Timestamp | null>;

export interface LibraryChoice {
  id: string;
  name: string;
}

interface LibraryContextValue {
  user: User;
  libraryId: string;
  role: Role;
  isAdmin: boolean;
  /** Null until it has loaded. */
  library: LibraryDoc<Timestamp> | null;
  /** Every library this account belongs to, for switching between them. */
  libraries: LibraryChoice[];
  switchLibrary: (libraryId: string) => void;
  /** How many items each page of the stream holds. Null until known. */
  months: MonthsSummaryDoc | null;
  events: EventEntry[];
  /** False until the list of events has arrived. */
  eventsLoaded: boolean;
  store: BucketStore;
  /** For picture addresses. Null until one has been issued. */
  mediaToken: string | null;
  favorites: ReadonlySet<string>;
  progress: ReadonlyMap<string, Progress>;
  /** Names of the library's members, for "added by". */
  memberNames: ReadonlyMap<string, string>;
  /** Everyone the faces have been put with, named or not, hidden or not. */
  people: Readonly<Record<string, PersonSummary>>;
  /** False until the list of people has arrived. */
  peopleLoaded: boolean;
  /** What the pictures have been tagged with, most used first. */
  tags: TagEntry[];
  error: string | null;
}

const NO_PEOPLE: Readonly<Record<string, PersonSummary>> = {};

const LibraryContext = createContext<LibraryContextValue | null>(null);

interface LibraryProviderProps {
  user: User;
  libs: Readonly<Record<string, Role>>;
  libraryId: string;
  onSwitch: (libraryId: string) => void;
  children: ReactNode;
}

/** One set of live subscriptions for the open library, shared by every screen behind the member gate. */
export function LibraryProvider({ user, libs, libraryId, onSwitch, children }: LibraryProviderProps) {
  const { recheckAccess } = useAuth();
  const role = libs[libraryId] as Role;
  const [library, setLibrary] = useState<LibraryDoc<Timestamp> | null>(null);
  const [libraries, setLibraries] = useState<LibraryChoice[]>([]);
  const [months, setMonths] = useState<MonthsSummaryDoc | null>(null);
  const [eventsDoc, setEventsDoc] = useState<EventsSummaryDoc | null>(null);
  const [mediaToken, setMediaToken] = useState<string | null>(null);
  const [favorites, setFavorites] = useState<ReadonlySet<string>>(new Set());
  const [progress, setProgress] = useState<ReadonlyMap<string, Progress>>(new Map());
  const [memberNames, setMemberNames] = useState<ReadonlyMap<string, string>>(new Map());
  const [peopleDoc, setPeopleDoc] = useState<PeopleSummaryDoc | null>(null);
  const [tagsDoc, setTagsDoc] = useState<TagsSummaryDoc | null>(null);
  const [error, setError] = useState<string | null>(null);

  const store = useMemo(() => new BucketStore(libraryId), [libraryId]);
  useEffect(() => () => store.dispose(), [store]);

  useEffect(() => {
    const failed = () => setError('Could not load the library. Check your connection and reload.');
    const stops = [
      onSnapshot(doc(db, paths.library(libraryId)), (snapshot) => {
        if (snapshot.exists()) setLibrary(snapshot.data() as LibraryDoc<Timestamp>);
      }, failed),
      onSnapshot(
        doc(db, paths.monthsSummary(libraryId)),
        { includeMetadataChanges: true },
        (snapshot) => {
          // A missing summary means an empty library, but only once the server has said so.
          if (snapshot.exists()) setMonths(snapshot.data() as MonthsSummaryDoc);
          else if (!snapshot.metadata.fromCache) setMonths({ buckets: {} });
          setError(null);
        },
        failed,
      ),
      onSnapshot(doc(db, paths.eventsSummary(libraryId)), (snapshot) => {
        setEventsDoc(snapshot.exists() ? (snapshot.data() as EventsSummaryDoc) : { events: {} });
      }, () => {}),
      onSnapshot(doc(db, paths.peopleSummary(libraryId)), (snapshot) => {
        setPeopleDoc(snapshot.exists() ? (snapshot.data() as PeopleSummaryDoc) : { people: {} });
      }, () => {}),
      onSnapshot(doc(db, paths.tagsSummary(libraryId)), (snapshot) => {
        setTagsDoc(snapshot.exists() ? (snapshot.data() as TagsSummaryDoc) : { tags: {} });
      }, () => {}),
      onSnapshot(collection(db, paths.favorites(libraryId, user.uid)), (snapshot) => {
        setFavorites(new Set(snapshot.docs.map((d) => d.id)));
      }, () => {}),
      onSnapshot(collection(db, paths.progress(libraryId, user.uid)), (snapshot) => {
        setProgress(new Map(snapshot.docs.map((d) => [d.id, d.data() as Progress])));
      }, () => {}),
      onSnapshot(collection(db, paths.members(libraryId)), (snapshot) => {
        setMemberNames(
          new Map(
            snapshot.docs.map((d) => {
              const member = d.data() as MemberDoc<Timestamp>;
              return [d.id, member.displayName || member.email?.split('@')[0] || 'A family member'];
            }),
          ),
        );
      }, () => {}),
    ];
    return () => stops.forEach((stop) => stop());
  }, [libraryId, user.uid]);

  // The names of the other libraries, for people who belong to more than one family.
  const libraryIds = Object.keys(libs).sort().join(',');
  useEffect(() => {
    let cancelled = false;
    const ids = libraryIds.split(',');
    if (ids.length < 2) {
      setLibraries([]);
      return;
    }
    void Promise.all(
      ids.map(async (id) => {
        const snapshot = await getDoc(doc(db, paths.library(id))).catch(() => null);
        return { id, name: (snapshot?.data() as LibraryDoc | undefined)?.name ?? 'Library' };
      }),
    ).then((choices) => {
      if (!cancelled) setLibraries(choices.sort((a, b) => a.name.localeCompare(b.name)));
    });
    return () => {
      cancelled = true;
    };
  }, [libraryIds]);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const refresh = async () => {
      try {
        const session = await getMediaSession(user, libraryId, BROWSE_MIN_REMAINING_SEC);
        if (cancelled) return;
        setMediaToken(session.token);
        const refreshInMs = (session.expiresAt - BROWSE_MIN_REMAINING_SEC) * 1000 - Date.now();
        timer = setTimeout(refresh, Math.max(refreshInMs, 60_000));
      } catch (caught) {
        if (cancelled) return;
        // Access was revoked. Re-reading the account sends them to the right screen.
        if (caught instanceof MediaAccessError && caught.forbidden) void recheckAccess();
        timer = setTimeout(refresh, 30_000);
      }
    };
    void refresh();

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [user, libraryId, recheckAccess]);

  const switchLibrary = useCallback(
    (id: string) => {
      rememberLibrary(id);
      onSwitch(id);
    },
    [onSwitch],
  );

  const events = useMemo(() => listEvents(eventsDoc), [eventsDoc]);
  const tags = useMemo(() => listTags(tagsDoc), [tagsDoc]);

  const value = useMemo<LibraryContextValue>(
    () => ({
      user,
      libraryId,
      role,
      isAdmin: canAdminister(role),
      library,
      libraries,
      switchLibrary,
      months,
      events,
      eventsLoaded: eventsDoc !== null,
      store,
      mediaToken,
      favorites,
      progress,
      memberNames,
      people: peopleDoc?.people ?? NO_PEOPLE,
      peopleLoaded: peopleDoc !== null,
      tags,
      error,
    }),
    [user, libraryId, role, library, libraries, switchLibrary, months, events, eventsDoc, store, mediaToken, favorites, progress, memberNames, peopleDoc, tags, error],
  );
  return <LibraryContext.Provider value={value}>{children}</LibraryContext.Provider>;
}

export function useLibrary(): LibraryContextValue {
  const value = useContext(LibraryContext);
  if (!value) throw new Error('useLibrary must be used inside LibraryProvider');
  return value;
}
