import { doc, onSnapshot } from 'firebase/firestore';
import { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { FLAG_LABELS, JUNK_FLAGS, paths, type CleanupSummaryDoc, type ItemFlag } from '@replay/shared';
import type { Item } from '../data/buckets.ts';
import { useLibrary } from '../data/LibraryProvider.tsx';
import { db } from '../firebase.ts';
import { UndoBar, type Done } from '../people/UndoBar.tsx';
import { Page } from '../stream/StreamPage.tsx';
import { useViewerParams } from '../stream/useViewerParams.ts';
import { BackIcon, STICKER } from '../ui.tsx';
import { Viewer } from '../viewer/Viewer.tsx';
import { DateQueue } from './DateQueue.tsx';
import { DuplicateQueue } from './DuplicateQueue.tsx';
import { JunkQueue } from './JunkQueue.tsx';
import { PeopleQueue } from './PeopleQueue.tsx';

const TABS = ['duplicates', 'junk', 'dates', 'people'] as const;
type Tab = (typeof TABS)[number];
const TAB_LABELS: Record<Tab, string> = { duplicates: 'Duplicates', junk: 'Junk', dates: 'Dates', people: 'People' };

function useCleanupSummary(libraryId: string): CleanupSummaryDoc | null {
  const [summary, setSummary] = useState<CleanupSummaryDoc | null>(null);
  useEffect(
    () =>
      onSnapshot(
        doc(db, paths.cleanupSummary(libraryId)),
        (snapshot) => setSummary((snapshot.data() as CleanupSummaryDoc | undefined) ?? null),
        () => setSummary(null),
      ),
    [libraryId],
  );
  return summary;
}

const TAB_CLASS = `${STICKER} rounded bg-label px-3 py-1 text-sm font-medium aria-[current=page]:-rotate-1 aria-[current=page]:bg-accent aria-[current=page]:text-white`;

/**
 * Review queues for tidying the library: duplicates, junk, dates the faces
 * disagree with, and people. Worked out each night from what the analysis
 * found, so what is here is as of then.
 */
export function CleanupPage() {
  const { libraryId } = useLibrary();
  const [params, setParams] = useSearchParams();
  const tab: Tab = TABS.includes(params.get('tab') as Tab) ? (params.get('tab') as Tab) : 'duplicates';
  const summary = useCleanupSummary(libraryId);
  const flag: ItemFlag = JUNK_FLAGS.includes(params.get('flag') as ItemFlag)
    ? (params.get('flag') as ItemFlag)
    : (JUNK_FLAGS.find((f) => (summary?.flags[f] ?? 0) > 0) ?? JUNK_FLAGS[0]!);
  const viewer = useViewerParams();
  const [items, setItems] = useState<Item[] | null>(null);
  const [done, setDone] = useState<Done | null>(null);
  const closeDone = useCallback(() => setDone(null), []);

  const go = (next: Record<string, string>) => setParams(next, { replace: true });
  const open = useCallback(
    (itemId: string) =>
      setParams(
        (current) => {
          const next = new URLSearchParams(current);
          next.set('item', itemId);
          return next;
        },
        { state: { viewer: true } },
      ),
    [setParams],
  );

  const counts: Record<Tab, number | null> = {
    duplicates: summary?.duplicates ?? null,
    junk: summary ? JUNK_FLAGS.reduce((sum, f) => sum + (summary.flags[f] ?? 0), 0) : null,
    dates: summary?.dates ?? null,
    people: null,
  };

  return (
    <Page>
      <div className="flex items-center gap-2 pt-4">
        <Link to="/" aria-label="Back to all photos and videos" className="-ml-2 flex size-10 shrink-0 items-center justify-center rounded-md text-ink hover:bg-label/40">
          <BackIcon />
        </Link>
        <div>
          <h1 className="font-display text-3xl font-bold tracking-wide uppercase sm:text-4xl">Tidy up</h1>
          <p className="text-sm text-pencil">{summary ? 'Updated each night.' : 'Nothing has been looked at yet. The analysis puts things here as it goes.'}</p>
        </div>
      </div>

      <nav aria-label="Queues" className="flex flex-wrap gap-2 pt-6">
        {TABS.map((name) => (
          <button key={name} type="button" aria-current={tab === name ? 'page' : undefined} onClick={() => go({ tab: name })} className={TAB_CLASS}>
            {TAB_LABELS[name]}
            {counts[name] ? <> <span className="tabular-nums opacity-60">{counts[name]!.toLocaleString()}</span></> : null}
          </button>
        ))}
      </nav>
      {tab === 'junk' && (
        <nav aria-label="Kinds of junk" className="flex flex-wrap gap-1.5 pt-3">
          {JUNK_FLAGS.map((name) => (
            <button
              key={name}
              type="button"
              aria-current={flag === name ? 'page' : undefined}
              onClick={() => go({ tab: 'junk', flag: name })}
              className="rounded-xs border border-ink/40 px-2.5 py-1 font-mono text-[11px] font-bold uppercase text-pencil hover:text-ink aria-[current=page]:border-ink aria-[current=page]:bg-label aria-[current=page]:text-ink"
            >
              {FLAG_LABELS[name]} {summary?.flags[name] ? <span className="tabular-nums opacity-60">{summary.flags[name]!.toLocaleString()}</span> : null}
            </button>
          ))}
        </nav>
      )}

      <div className="pt-6">
        {tab === 'duplicates' && <DuplicateQueue onOpen={open} onDone={setDone} onItems={setItems} />}
        {tab === 'junk' && <JunkQueue flag={flag} onOpen={open} onDone={setDone} onItems={setItems} />}
        {tab === 'dates' && <DateQueue onOpen={open} onDone={setDone} onItems={setItems} />}
        {tab === 'people' && <PeopleQueue onDone={setDone} />}
      </div>

      {viewer.itemId && <Viewer items={items} itemId={viewer.itemId} onShow={viewer.show} onClose={viewer.close} />}
      <UndoBar done={done} onClose={closeDone} />
    </Page>
  );
}
