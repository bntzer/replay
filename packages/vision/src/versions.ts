import type { AnalysisStep } from '@replay/shared';
import { MODELS } from './models.ts';

const short = (sha256: string) => sha256.slice(0, 8);

/**
 * The version of each analysis step, as stored on every item it ran on. A
 * step runs again on an item only when its version here differs from the
 * item's, so changing one re-does that step across the library and nothing
 * else.
 *
 * Each is the checksums of the models it uses and a revision. Bump the
 * revision whenever a change alters what the step stores: preprocessing,
 * detection sizes, frame sampling, the prompt. Changes to thresholds, tags,
 * clustering or anything else worked out from stored results do not need a
 * bump; `replay analyze --derive` recomputes those without reading media.
 */
export const STEP_VERSIONS: Record<AnalysisStep, string> = {
  faces: `yunet-${short(MODELS.yunet.sha256)}.sface-${short(MODELS.sface.sha256)}.r2`,
  clip: `siglip-${short(MODELS.siglipVision.sha256)}.r1`,
  quality: 'r1',
  caption: 'gemini-3.5-flash-lite.r1',
  transcript: 'whisper-small.r1',
  moments: `siglip-${short(MODELS.siglipVision.sha256)}.r1`,
  poster: 'r1',
  chapters: 'scenes.r1',
};

/**
 * Steps that run anywhere. Captions need the library's consent; transcripts
 * need whisper.cpp, and chapters read a whole tape, so both only run on a Mac.
 */
export const LOCAL_STEPS: readonly AnalysisStep[] = ['faces', 'clip', 'quality', 'moments', 'poster'];

/** The versions to plan against, given which optional steps this run can do. */
export function versionsFor(options: { caption?: boolean; transcript?: boolean; chapters?: boolean }): Partial<Record<AnalysisStep, string>> {
  const versions: Partial<Record<AnalysisStep, string>> = {};
  for (const step of LOCAL_STEPS) versions[step] = STEP_VERSIONS[step];
  if (options.caption) versions.caption = STEP_VERSIONS.caption;
  if (options.transcript) versions.transcript = STEP_VERSIONS.transcript;
  if (options.chapters) versions.chapters = STEP_VERSIONS.chapters;
  return versions;
}
