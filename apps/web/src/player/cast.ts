import { useCallback, useEffect, useState } from 'react';

let sdk: Promise<boolean> | null = null;

/** Loads Google's Cast sender on first use. Resolves false where casting is not possible. */
function loadCastSdk(): Promise<boolean> {
  sdk ??= new Promise<boolean>((resolve) => {
    // Only Chromium browsers can cast, so nothing is loaded from Google elsewhere.
    if (!('chrome' in window)) {
      resolve(false);
      return;
    }
    window.__onGCastApiAvailable = (available) => {
      if (available) {
        cast.framework.CastContext.getInstance().setOptions({
          receiverApplicationId: chrome.cast.media.DEFAULT_MEDIA_RECEIVER_APP_ID,
          autoJoinPolicy: chrome.cast.AutoJoinPolicy.ORIGIN_SCOPED,
        });
      }
      resolve(available);
    };
    const script = document.createElement('script');
    script.src = 'https://www.gstatic.com/cv/js/sender/v1/cast_sender.js?loadCastFramework=1';
    script.onerror = () => resolve(false);
    document.head.append(script);
  });
  return sdk;
}

export interface CastStatus {
  /** True when there is at least one Cast device to offer. */
  available: boolean;
  /** The connected session, if any. */
  session: cast.framework.CastSession | null;
  deviceName: string | null;
}

const NOT_CASTING: CastStatus = { available: false, session: null, deviceName: null };

export function useCast(): CastStatus {
  const [status, setStatus] = useState(NOT_CASTING);

  useEffect(() => {
    let context: cast.framework.CastContext | null = null;
    let cancelled = false;

    const update = () => {
      if (!context) return;
      const state = context.getCastState();
      const session = state === cast.framework.CastState.CONNECTED ? context.getCurrentSession() : null;
      setStatus({
        available: state !== cast.framework.CastState.NO_DEVICES_AVAILABLE,
        session,
        deviceName: session?.getCastDevice().friendlyName ?? null,
      });
    };

    void loadCastSdk().then((available) => {
      if (!available || cancelled) return;
      context = cast.framework.CastContext.getInstance();
      context.addEventListener(cast.framework.CastContextEventType.CAST_STATE_CHANGED, update);
      update();
    });

    return () => {
      cancelled = true;
      context?.removeEventListener(cast.framework.CastContextEventType.CAST_STATE_CHANGED, update);
    };
  }, []);

  return status;
}

/** Opens the browser's device picker. Dismissing it rejects, which is not an error. */
export function startCasting(): void {
  void cast.framework.CastContext.getInstance().requestSession().catch(() => {});
}

export function stopCasting(): void {
  cast.framework.CastContext.getInstance().endCurrentSession(true);
}

export interface CastRequest {
  url: string;
  title: string;
  posterUrl: string;
  startAt: number;
}

/** Fields the Cast SDK accepts but its published types have not caught up with. */
interface FragmentedMediaInfo extends chrome.cast.media.MediaInfo {
  hlsSegmentFormat?: 'fmp4';
  hlsVideoSegmentFormat?: 'fmp4';
}

export async function castVideo(session: cast.framework.CastSession, request: CastRequest): Promise<void> {
  const media: FragmentedMediaInfo = new chrome.cast.media.MediaInfo(request.url, 'application/x-mpegURL');
  media.streamType = chrome.cast.media.StreamType.BUFFERED;
  // The receiver assumes MPEG-TS segments unless told otherwise.
  media.hlsSegmentFormat = 'fmp4';
  media.hlsVideoSegmentFormat = 'fmp4';

  const metadata = new chrome.cast.media.GenericMediaMetadata();
  metadata.title = request.title;
  metadata.images = [new chrome.cast.Image(request.posterUrl)];
  media.metadata = metadata;

  const load = new chrome.cast.media.LoadRequest(media);
  load.currentTime = request.startAt;
  load.autoplay = true;

  const error = await session.loadMedia(load);
  if (error) throw new Error(`Cast device refused the video (${error})`);
}

export interface RemotePlayback {
  /** False until the TV has the video loaded. */
  loaded: boolean;
  paused: boolean;
  currentTime: number;
  duration: number;
  togglePlay: () => void;
  seek: (time: number) => void;
}

/** Mirrors and controls playback on the Cast device while a session is connected. */
export function useRemotePlayback(session: cast.framework.CastSession | null): RemotePlayback {
  const [remote, setRemote] = useState<{
    player: cast.framework.RemotePlayer;
    controller: cast.framework.RemotePlayerController;
  } | null>(null);
  const [state, setState] = useState({ loaded: false, paused: false, currentTime: 0, duration: 0 });

  useEffect(() => {
    if (!session) {
      setRemote(null);
      setState({ loaded: false, paused: false, currentTime: 0, duration: 0 });
      return;
    }
    const player = new cast.framework.RemotePlayer();
    const controller = new cast.framework.RemotePlayerController(player);
    const update = () =>
      setState({
        loaded: player.isMediaLoaded,
        paused: player.isPaused,
        currentTime: player.currentTime,
        duration: player.duration,
      });
    controller.addEventListener(cast.framework.RemotePlayerEventType.ANY_CHANGE, update);
    setRemote({ player, controller });
    update();
    return () => controller.removeEventListener(cast.framework.RemotePlayerEventType.ANY_CHANGE, update);
  }, [session]);

  const togglePlay = useCallback(() => remote?.controller.playOrPause(), [remote]);
  const seek = useCallback(
    (time: number) => {
      if (!remote) return;
      remote.player.currentTime = time;
      remote.controller.seek();
    },
    [remote],
  );

  return { ...state, togglePlay, seek };
}
