import { useEffect, useMemo, useState } from 'react';
import { listPeople, parseSearchQuery, planNarrows, type SearchPlan } from '@replay/shared';
import { failureMessage, fetchItems, searchLibrary, type MomentAnswer, type SearchAnswer } from './actions.ts';
import type { Item } from './buckets.ts';
import { useLibrary } from './LibraryProvider.tsx';

/** Long enough that a search is not sent for every letter typed. */
const TYPING_PAUSE_MS = 350;

export type PictureResults =
  | { state: 'idle' }
  | { state: 'loading' }
  | { state: 'failed'; message: string }
  | { state: 'done'; method: SearchAnswer['method']; items: Item[]; scored: boolean; moments: Moment[] };

/** A place in a video that answers the search. */
export type Moment = Omit<MomentAnswer, 'itemId'> & { item: Item };

/** How the query reads, worked out here at once, so the people and tags it names show while the server looks. */
export function useSearchPlan(query: string): SearchPlan {
  const { people, tags } = useLibrary();
  const vocabulary = useMemo(() => ({ people: listPeople({ people }, { hidden: true }), tags }), [people, tags]);
  return useMemo(() => parseSearchQuery(query, vocabulary), [query, vocabulary]);
}

/** Photos and videos that answer a query, best first, from `searchLibrary`. */
export function usePictureSearch(query: string, plan: SearchPlan): PictureResults {
  const { libraryId } = useLibrary();
  const [results, setResults] = useState<PictureResults>({ state: 'idle' });
  const wanted = planNarrows(plan);

  useEffect(() => {
    if (!wanted) {
      setResults({ state: 'idle' });
      return;
    }
    let cancelled = false;
    setResults({ state: 'loading' });
    const timer = setTimeout(async () => {
      try {
        const { data } = await searchLibrary({ libraryId, query });
        const moments = data.moments ?? [];
        const ids = [...new Set([...data.hits.map((hit) => hit.itemId), ...moments.map((moment) => moment.itemId)])];
        const found = new Map((await fetchItems(libraryId, ids)).map((item) => [item.id, item]));
        if (cancelled) return;
        setResults({
          state: 'done',
          method: data.method,
          // In the order the server ranked them. Any deleted since are left out.
          items: data.hits.flatMap((hit) => found.get(hit.itemId) ?? []),
          scored: data.method === 'picture',
          moments: moments.flatMap(({ itemId, ...moment }) => {
            const item = found.get(itemId);
            return item ? [{ ...moment, item }] : [];
          }),
        });
      } catch (caught) {
        if (!cancelled) setResults({ state: 'failed', message: failureMessage(caught, 'Could not search the photos. Check your connection and try again.') });
      }
    }, TYPING_PAUSE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [libraryId, query, wanted]);

  return results;
}
