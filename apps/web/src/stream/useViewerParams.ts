import { useCallback, useMemo } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router';
import { VIEWER_STATE } from './Grid.tsx';

/** Stand-ins for "whichever item is first (or last) on that page", used when stepping from one page of the stream to the next. */
export const FIRST = '@first';
export const LAST = '@last';

/**
 * The viewer is opened by the address: `?item=<id>`, with `b=<bucket>` on the
 * stream to say which page the item is on, and `t=<seconds>` to start a video
 * part way. So it can be linked to, and the back button closes it.
 */
export function useViewerParams() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const location = useLocation();
  const itemId = params.get('item');
  const bucket = params.get('b');
  const openedHere = (location.state as { viewer?: boolean } | null)?.viewer === true;

  /** Steps to another item without adding to the history, so that Back still closes the viewer. */
  const show = useCallback(
    (nextItem: string, nextBucket?: string) => {
      setParams(
        (current) => {
          const next = new URLSearchParams(current);
          next.set('item', nextItem);
          next.delete('t');
          if (nextBucket) next.set('b', nextBucket);
          return next;
        },
        { replace: true, state: openedHere ? VIEWER_STATE : null },
      );
    },
    [setParams, openedHere],
  );

  const close = useCallback(() => {
    if (openedHere) {
      navigate(-1);
      return;
    }
    // Arrived by a link straight to the item: there is nothing to go back to.
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        next.delete('item');
        next.delete('b');
        next.delete('t');
        return next;
      },
      { replace: true },
    );
  }, [openedHere, navigate, setParams]);

  return useMemo(() => ({ itemId, bucket, show, close, openedHere }), [itemId, bucket, show, close, openedHere]);
}
