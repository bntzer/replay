import Hls from 'hls.js';
import {
  MediaAirplayButton,
  MediaCaptionsButton,
  MediaControlBar,
  MediaController,
  MediaFullscreenButton,
  MediaLoadingIndicator,
  MediaMuteButton,
  MediaPipButton,
  MediaPlayButton,
  MediaPlaybackRateButton,
  MediaSeekBackwardButton,
  MediaSeekForwardButton,
  MediaTimeDisplay,
  MediaTimeRange,
  MediaVolumeRange,
} from 'media-chrome/react';
import { useCallback, useEffect, useImperativeHandle, useRef, useState, type CSSProperties, type Ref } from 'react';
import { PROGRESS_SAVE_INTERVAL_SEC, formatDuration } from '@replay/shared';
import { saveProgress } from '../data/actions.ts';
import { useLibrary } from '../data/LibraryProvider.tsx';
import { PLAYBACK_MIN_REMAINING_SEC, getMediaSession, masterUrl, screenUrl } from '../data/media.ts';
import { Button, CastIcon, PauseIcon, PlayIcon } from '../ui.tsx';
import { castVideo, startCasting, stopCasting, useCast, useRemotePlayback } from './cast.ts';

const HLS_MIME = 'application/vnd.apple.mpegurl';

/**
 * Safari plays HLS itself, and only its own player can hand off to AirPlay.
 * Everywhere else hls.js does the work, which adapts quality more predictably.
 */
function prefersNativeHls(video: HTMLVideoElement): boolean {
  if (video.canPlayType(HLS_MIME) === '') return false;
  return 'WebKitPlaybackTargetAvailabilityEvent' in window || !Hls.isSupported();
}

const CONTROLLER_STYLE = {
  '--media-primary-color': '#f4ecd8',
  '--media-secondary-color': 'rgb(31 26 23 / 0.85)',
  '--media-range-bar-color': '#c8321e',
  '--media-range-track-background': 'rgb(244 236 216 / 0.25)',
  '--media-font-family': "'Space Mono', monospace",
  '--media-loading-indicator-icon-height': '64px',
} as CSSProperties;

export interface PlayableVideo {
  id: string;
  /** Shown on a TV when casting. */
  title: string;
  durationSec: number;
  width: number;
  height: number;
}

/** For the page around the player: to jump to a moment, or ask where it is. */
export interface PlayerHandle {
  seek(sec: number): void;
  /** Seconds in, on this device or the TV. */
  time(): number;
}

interface PlayerProps {
  video: PlayableVideo;
  /** Where to start, in seconds. Read once, when the player first appears. */
  startAt: number;
  /** A WebVTT file of what is said, for captions. */
  captions?: { url: string; language: string | null } | null;
  ref?: Ref<PlayerHandle>;
}

export function Player({ video, startAt, captions, ref }: PlayerProps) {
  const { user, libraryId } = useLibrary();
  const videoRef = useRef<HTMLVideoElement>(null);
  /** The latest known position, from the local player or from the TV. */
  const position = useRef({ time: startAt, duration: video.durationSec });
  const lastSaved = useRef(startAt);
  /** Start on arrival, but not when coming back from the TV. */
  const autoplay = useRef(true);

  const [source, setSource] = useState<{ url: string; poster: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  const castStatus = useCast();
  const castSession = castStatus.session;
  const casting = castSession !== null;
  const remote = useRemotePlayback(castSession);

  const save = useCallback(() => {
    const { time, duration } = position.current;
    if (time === lastSaved.current) return;
    lastSaved.current = time;
    void saveProgress(libraryId, user.uid, video.id, time, duration).catch(() => {});
  }, [libraryId, user.uid, video.id]);

  // Save every few seconds, when the tab is hidden, and on the way out.
  // Declared first so that it runs before the player below is torn down.
  useEffect(() => {
    const timer = setInterval(save, PROGRESS_SAVE_INTERVAL_SEC * 1000);
    const onHide = () => {
      if (document.visibilityState === 'hidden') save();
    };
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', save);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', save);
      save();
    };
  }, [save]);

  // A token with hours to spare, so a long tape cannot expire midway.
  useEffect(() => {
    let cancelled = false;
    setError(null);
    getMediaSession(user, libraryId, PLAYBACK_MIN_REMAINING_SEC).then(
      (session) => {
        if (cancelled) return;
        setSource({
          url: masterUrl(session.token, libraryId, video.id),
          poster: screenUrl(session.token, libraryId, video.id),
        });
      },
      (caught: Error) => {
        if (!cancelled) setError(caught.message);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [user, libraryId, video.id, attempt]);

  // Local playback. Idle while a TV is playing instead.
  useEffect(() => {
    const element = videoRef.current;
    if (!element || !source || casting) return;

    const resumeAt = position.current.time < position.current.duration - 1 ? position.current.time : 0;
    const play = () => {
      if (autoplay.current) void element.play().catch(() => {});
    };
    const onMetadata = () => {
      if (resumeAt > 0) element.currentTime = resumeAt;
      play();
    };

    let hls: Hls | null = null;
    if (prefersNativeHls(element)) {
      element.src = source.url;
      element.addEventListener('loadedmetadata', onMetadata, { once: true });
    } else if (Hls.isSupported()) {
      const instance = new Hls({ startPosition: resumeAt > 0 ? resumeAt : -1 });
      hls = instance;
      instance.on(Hls.Events.ERROR, (_event, data) => {
        if (!data.fatal) return;
        if (data.type === Hls.ErrorTypes.MEDIA_ERROR) instance.recoverMediaError();
        else setError('The video stopped loading. Check your connection.');
      });
      instance.on(Hls.Events.MANIFEST_PARSED, play);
      instance.loadSource(source.url);
      instance.attachMedia(element);
    } else {
      setError('This browser cannot play these videos.');
    }

    return () => {
      element.removeEventListener('loadedmetadata', onMetadata);
      hls?.destroy();
      element.removeAttribute('src');
      element.load();
    };
  }, [source, casting]);

  // Hand the video to the TV when one connects.
  useEffect(() => {
    if (!castSession || !source) return;
    autoplay.current = false;
    castVideo(castSession, {
      url: source.url,
      title: video.title,
      posterUrl: source.poster,
      startAt: position.current.time,
    }).catch(() => setError('Could not start the video on the TV.'));
  }, [castSession, source, video.title]);

  useEffect(() => {
    if (casting && remote.loaded) {
      position.current = { time: remote.currentTime, duration: remote.duration || video.durationSec };
    }
  }, [casting, remote.loaded, remote.currentTime, remote.duration, video.durationSec]);

  useImperativeHandle(
    ref,
    () => ({
      seek(sec) {
        position.current = { ...position.current, time: sec };
        if (casting) {
          remote.seek(sec);
          return;
        }
        const element = videoRef.current;
        if (!element) return;
        element.currentTime = sec;
        void element.play().catch(() => {});
      },
      time: () => position.current.time,
    }),
    [casting, remote],
  );

  const onTimeUpdate = () => {
    const element = videoRef.current;
    // An unloaded element reports zero, which must not overwrite the real position.
    if (!element || casting || !Number.isFinite(element.duration)) return;
    position.current = { time: element.currentTime, duration: element.duration };
  };

  const retry = () => {
    setSource(null);
    setAttempt((count) => count + 1);
  };

  return (
    <div
      className="relative overflow-hidden bg-ink"
      // As large as fits: the full width, unless that would make it taller than the space it is in.
      style={{
        aspectRatio: `${video.width} / ${video.height}`,
        width: `min(100%, calc(var(--player-max-height, 80dvh) * ${video.width / video.height}))`,
      }}
    >
      <MediaController
        className="block size-full"
        style={CONTROLLER_STYLE}
      >
        <video
          ref={videoRef}
          slot="media"
          className="size-full"
          playsInline
          poster={source?.poster}
          x-webkit-airplay="allow"
          onTimeUpdate={onTimeUpdate}
          onPause={save}
          onEnded={save}
        >
          {captions && <track kind="captions" src={captions.url} srcLang={captions.language ?? 'en'} label="Captions" />}
        </video>
        <MediaLoadingIndicator slot="centered-chrome" />
        <MediaControlBar>
          <MediaPlayButton />
          <MediaSeekBackwardButton seekOffset={10} />
          <MediaSeekForwardButton seekOffset={10} />
          <MediaTimeRange />
          <MediaTimeDisplay showDuration />
          <MediaMuteButton />
          <MediaVolumeRange />
          <MediaPlaybackRateButton />
          {captions && <MediaCaptionsButton />}
          {castStatus.available && (
            <button
              type="button"
              onClick={startCasting}
              aria-label="Play on a TV"
              title="Play on a TV"
              className="flex items-center bg-[var(--media-secondary-color)] px-2.5 text-[var(--media-primary-color)] hover:bg-raised"
            >
              <CastIcon className="size-5" />
            </button>
          )}
          <MediaAirplayButton />
          <MediaPipButton />
          <MediaFullscreenButton />
        </MediaControlBar>
      </MediaController>

      {casting && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 bg-ink/95 p-6 text-center">
          <CastIcon className="size-10 text-label" />
          <p className="font-display text-xl font-bold tracking-wide text-paper uppercase">Playing on {castStatus.deviceName ?? 'your TV'}</p>
          <div className="flex w-full max-w-md items-center gap-3">
            <Button
              variant="primary"
              className="size-11 shrink-0 rounded-full p-0"
              onClick={remote.togglePlay}
              disabled={!remote.loaded}
              aria-label={remote.paused ? 'Play' : 'Pause'}
            >
              {remote.paused ? <PlayIcon /> : <PauseIcon />}
            </Button>
            <input
              type="range"
              aria-label="Position"
              min={0}
              max={remote.duration || video.durationSec}
              step={1}
              value={remote.currentTime}
              disabled={!remote.loaded}
              onChange={(event) => remote.seek(Number(event.target.value))}
              className="w-full accent-accent"
            />
            <span className="shrink-0 font-mono text-[11px] font-bold text-label tabular-nums">
              {formatDuration(remote.currentTime)} / {formatDuration(remote.duration || video.durationSec)}
            </span>
          </div>
          <Button onClick={stopCasting}>Stop playing on the TV</Button>
        </div>
      )}

      {error && (
        <div role="alert" className="absolute inset-0 flex flex-col items-center justify-center gap-4 bg-ink/95 p-6 text-center">
          <p className="max-w-sm text-paper">{error}</p>
          <Button variant="primary" onClick={retry}>
            Try again
          </Button>
        </div>
      )}
    </div>
  );
}
