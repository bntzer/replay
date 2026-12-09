import { useState } from 'react';
import { CAPTION_COST_USD, PIXEL_STEPS, paths, type AiSettingsDoc, type AnalysisStep, type AnalysisSummaryDoc } from '@replay/shared';
import { failureMessage, setAiSettings } from '../data/actions.ts';
import { useLibrary } from '../data/LibraryProvider.tsx';
import { useLiveDoc } from '../data/useLiveDoc.ts';
import { Button, ErrorNote, Spinner } from '../ui.tsx';

const STEP_LABELS: Record<AnalysisStep, string> = {
  faces: 'Faces',
  clip: 'What is in the picture',
  quality: 'Sharpness and copies',
  caption: 'Cloud captions',
  transcript: 'Speech in videos',
  moments: 'Moments in videos',
  poster: 'Video covers',
  chapters: 'Chapters of long tapes',
};
const VIDEO_ONLY: readonly AnalysisStep[] = ['transcript', 'moments', 'poster', 'chapters'];

const sum = (counts: Record<string, number> | undefined) => Object.values(counts ?? {}).reduce((total, n) => total + n, 0);

function CloudCaptions({ settings }: { settings: AiSettingsDoc | null }) {
  const { libraryId, role, library } = useLibrary();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const on = settings?.cloudCaptions === true;
  const photos = library?.photoCount ?? 0;
  const cost = Math.max(0.01, photos * CAPTION_COST_USD);

  const toggle = async () => {
    setBusy(true);
    setError(null);
    try {
      await setAiSettings({ libraryId, cloudCaptions: !on });
    } catch (failure) {
      setError(failureMessage(failure, 'Could not change that. Check your connection and try again.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-labelledby="captions-heading" className="space-y-3 rounded-md border-[1.5px] border-ink bg-page p-5 shadow-hard">
      <div className="flex flex-wrap items-center gap-3">
        <h2 id="captions-heading" className="flex-1 font-medium">
          Cloud captions <span className="pl-1 text-sm font-normal text-pencil">{on ? 'On' : 'Off'}</span>
        </h2>
        {role === 'owner' && (
          <Button variant={on ? undefined : 'primary'} disabled={busy || settings === undefined} onClick={toggle}>
            {busy ? 'Saving…' : on ? 'Turn off' : 'Turn on'}
          </Button>
        )}
      </div>
      <div className="space-y-2 text-sm text-pencil">
        <p>
          Everything else here runs on Replay’s own servers. Cloud captions send a smaller copy of each picture (1024 pixels, with no names, faces matched, places or
          other details) to Google’s Gemini model in this library’s own Google Cloud project, where Google does not train on it. Gemini writes a caption and tags
          that make searching better, spots screenshots and receipts, and guesses the decade of undated scans.
        </p>
        <p>
          About ${(CAPTION_COST_USD * 1000).toFixed(2)} for every 1,000 pictures: about ${cost.toFixed(2)} for the{' '}
          {photos.toLocaleString()} photos here now. New photos and videos are captioned as they arrive; the ones already here are captioned by the next{' '}
          <code className="rounded-xs border border-ink/40 bg-paper px-1 font-mono text-xs">pnpm replay analyze</code> run.
        </p>
        {role !== 'owner' && <p>Only the owner of the library can turn this on or off.</p>}
      </div>
      {error && <ErrorNote>{error}</ErrorNote>}
    </section>
  );
}

/** How far the analysis has got, and the one part that sends anything out. */
export function AnalysisTab() {
  const { libraryId, library } = useLibrary();
  const summary = useLiveDoc<AnalysisSummaryDoc>(paths.analysisSummary(libraryId));
  const settings = useLiveDoc<AiSettingsDoc>(paths.aiSettings(libraryId));
  if (summary === undefined || settings === undefined) return <Spinner />;

  const total = (step: AnalysisStep) => (VIDEO_ONLY.includes(step) ? 0 : (library?.photoCount ?? 0)) + (library?.videoCount ?? 0);
  const steps = PIXEL_STEPS.filter((step) => sum(summary?.steps[step]) + sum(summary?.failed?.[step]) > 0);

  return (
    <div className="space-y-6">
      <CloudCaptions settings={settings} />
      <section aria-labelledby="progress-heading">
        <h2 id="progress-heading" className="mb-3 font-display text-lg font-bold tracking-wide uppercase">
          Looked at so far
        </h2>
        {steps.length === 0 ? (
          <p className="text-sm text-pencil">Nothing yet. Photos and videos are looked at as they are added, and older ones by <code>pnpm replay analyze</code>.</p>
        ) : (
          <ul className="divide-y divide-ink/20">
            {steps.map((step) => {
              const done = sum(summary?.steps[step]);
              const failed = sum(summary?.failed?.[step]);
              const of = total(step);
              return (
                <li key={step} className="flex items-baseline gap-3 py-2.5 text-sm">
                  <span className="flex-1">{STEP_LABELS[step]}</span>
                  {failed > 0 && <span className="text-pencil">{failed.toLocaleString()} could not be read</span>}
                  <span className="w-44 text-right text-pencil tabular-nums">
                    {done.toLocaleString()}
                    {of > 0 && <span className="text-pencil"> of {of.toLocaleString()}</span>}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
