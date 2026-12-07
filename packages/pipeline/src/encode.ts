import path from 'node:path';
import { ffmpegPath, run } from './exec.ts';
import type { Rendition } from './ladder.ts';
import type { SourceInfo } from './probe.ts';

export const SEGMENT_SECONDS = 4;
export const KEYFRAME_SECONDS = 2;
export const AUDIO_NAME = 'audio';
export const AUDIO_KBPS = 128;

export interface EncodeJob {
  input: string;
  /** Directory that receives one sub-directory per rendition. */
  outDir: string;
  source: SourceInfo;
  ladder: Rendition[];
  deinterlace: boolean;
  /** Use the VideoToolbox hardware encoder instead of libx264. */
  fast: boolean;
  /** How this ffmpeg converts HDR. Only consulted for HDR sources. Defaults to `scale`. */
  hdrMethod?: HdrMethod;
}

/**
 * ffmpeg 8 converts HDR with options on its `scale` filter. Older builds, like
 * the one the cloud processor carries, need the `zscale` and `tonemap` filters.
 */
export type HdrMethod = 'scale' | 'zscale';

const HDR_FILTERS: Record<HdrMethod, string[]> = {
  scale: ['scale=out_transfer=bt709:out_primaries=bt709:out_color_matrix=bt709'],
  zscale: [
    'zscale=t=linear:npl=100',
    'format=gbrpf32le',
    'zscale=p=bt709',
    'tonemap=tonemap=hable:desat=0',
    'zscale=t=bt709:m=bt709:r=tv',
  ],
};

/**
 * Filters applied once, before the picture is split per rendition.
 * ffmpeg applies rotation metadata on its own before these run.
 */
export function sourceFilters(job: Pick<EncodeJob, 'source' | 'deinterlace' | 'hdrMethod'>): string[] {
  const filters: string[] = [];
  // One output frame per input frame, every frame treated as interlaced.
  if (job.deinterlace) filters.push('bwdif=mode=send_frame:parity=auto:deint=all');
  // HLG and PQ are tone-mapped to standard dynamic range so every device shows them correctly.
  if (job.source.hdr) filters.push(...HDR_FILTERS[job.hdrMethod ?? 'scale']);
  filters.push('format=yuv420p');
  return filters;
}

export function buildEncodeArgs(job: EncodeJob): string[] {
  const { ladder, source } = job;
  const count = ladder.length;

  const splitOutputs = ladder.map((_, i) => `[s${i}]`).join('');
  const scales = ladder.map(
    (r, i) => `[s${i}]scale=${r.width}:${r.height}:flags=lanczos,setsar=1[v${i}]`,
  );
  const filterGraph = [
    `[0:v:0]${[...sourceFilters(job), `split=${count}`].join(',')}${splitOutputs}`,
    ...scales,
  ].join(';');

  const args = ['-hide_banner', '-nostdin', '-y', '-i', job.input, '-filter_complex', filterGraph];
  ladder.forEach((_, i) => args.push('-map', `[v${i}]`));
  if (source.hasAudio) args.push('-map', '0:a:0');

  // Drop location, device and other source metadata.
  args.push('-map_metadata', '-1', '-map_chapters', '-1', '-sn', '-dn');

  if (job.fast) {
    args.push('-c:v', 'h264_videotoolbox', '-profile:v', 'high', '-allow_sw', '1');
    ladder.forEach((r, i) => {
      args.push(
        `-b:v:${i}`, `${Math.round(r.maxrateKbps * 0.75)}k`,
        `-maxrate:v:${i}`, `${r.maxrateKbps}k`,
        `-bufsize:v:${i}`, `${r.maxrateKbps * 2}k`,
      );
    });
  } else {
    args.push('-c:v', 'libx264', '-preset', 'medium', '-profile:v', 'high');
    ladder.forEach((r, i) => {
      args.push(
        `-crf:v:${i}`, String(r.crf),
        `-maxrate:v:${i}`, `${r.maxrateKbps}k`,
        `-bufsize:v:${i}`, `${r.maxrateKbps * 2}k`,
      );
    });
  }

  // A keyframe at every multiple of two seconds, in every rendition, so segments line up.
  args.push('-force_key_frames', `expr:gte(t,n_forced*${KEYFRAME_SECONDS})`);

  if (source.hasAudio) {
    args.push('-c:a', 'aac', '-b:a', `${AUDIO_KBPS}k`, '-ac', '2', '-ar', '48000');
  }

  const streamMap = ladder.map((r, i) => `v:${i},name:${r.name}`);
  if (source.hasAudio) streamMap.push(`a:0,name:${AUDIO_NAME}`);

  args.push(
    '-f', 'hls',
    '-hls_time', String(SEGMENT_SECONDS),
    '-hls_playlist_type', 'vod',
    '-hls_segment_type', 'fmp4',
    '-hls_flags', 'independent_segments',
    '-hls_fmp4_init_filename', 'init.mp4',
    '-hls_segment_filename', path.join(job.outDir, '%v', '%05d.m4s'),
    '-var_stream_map', streamMap.join(' '),
    '-progress', 'pipe:1',
    '-loglevel', 'error',
    path.join(job.outDir, '%v', 'index.m3u8'),
  );
  return args;
}

export async function encode(job: EncodeJob, onProgress?: (fraction: number) => void): Promise<void> {
  await run(ffmpegPath(), buildEncodeArgs(job), {
    onStdoutLine: (line) => {
      const match = /^out_time_us=(\d+)/.exec(line);
      if (match && onProgress) {
        onProgress(Math.min(1, Number(match[1]) / 1e6 / job.source.durationSec));
      }
    },
  });
}

/** A video's poster doubles as its screen-sized picture. */
export const POSTER_LONG_SIDE = 1280;

export function buildPosterArgs(
  job: Pick<EncodeJob, 'input' | 'source' | 'deinterlace' | 'hdrMethod'>,
  output: string,
): string[] {
  const { displayWidth, displayHeight, durationSec } = job.source;
  const scale = Math.min(1, POSTER_LONG_SIDE / Math.max(displayWidth, displayHeight));
  const width = Math.max(2, Math.round((displayWidth * scale) / 2) * 2);
  const height = Math.max(2, Math.round((displayHeight * scale) / 2) * 2);
  // Tapes often open on a blank or noisy screen, so look a little way in.
  const seek = durationSec * 0.1;

  return [
    '-hide_banner', '-nostdin', '-y',
    '-ss', seek.toFixed(2),
    '-i', job.input,
    '-map', '0:v:0',
    // `thumbnail` picks the most representative of the next 50 frames.
    '-vf', [...sourceFilters(job), 'thumbnail=50', `scale=${width}:${height}:flags=lanczos`, 'setsar=1'].join(','),
    '-frames:v', '1',
    '-q:v', '3',
    '-update', '1',
    '-loglevel', 'error',
    output,
  ];
}

export async function extractPoster(
  job: Pick<EncodeJob, 'input' | 'source' | 'deinterlace' | 'hdrMethod'>,
  output: string,
): Promise<void> {
  await run(ffmpegPath(), buildPosterArgs(job, output));
}

let hdrMethod: Promise<HdrMethod> | null = null;

/** Works out, once, how the ffmpeg in use can convert HDR video. Throws if it cannot. */
export function detectHdrMethod(): Promise<HdrMethod> {
  hdrMethod ??= (async () => {
    const scale = await run(ffmpegPath(), ['-hide_banner', '-h', 'filter=scale']);
    if (scale.stdout.includes('out_transfer')) return 'scale';
    const { stdout } = await run(ffmpegPath(), ['-hide_banner', '-filters']);
    if (/\szscale\s/.test(stdout) && /\stonemap\s/.test(stdout)) return 'zscale';
    throw new Error('this ffmpeg cannot convert HDR video. Upgrade with: brew upgrade ffmpeg (version 8 or newer)');
  })();
  // A failure is not remembered, so fixing the installation is enough to recover.
  hdrMethod.catch(() => {
    hdrMethod = null;
  });
  return hdrMethod;
}

export const LIVE_LONG_SIDE = 1280;

/** Arguments for the motion half of a Live Photo: one small MP4 that starts playing at once. */
export function buildLiveArgs(job: Pick<EncodeJob, 'input' | 'source' | 'hdrMethod'>, output: string): string[] {
  const { displayWidth, displayHeight, hasAudio } = job.source;
  const scale = Math.min(1, LIVE_LONG_SIDE / Math.max(displayWidth, displayHeight));
  const width = Math.max(2, Math.round((displayWidth * scale) / 2) * 2);
  const height = Math.max(2, Math.round((displayHeight * scale) / 2) * 2);
  const args = [
    '-hide_banner', '-nostdin', '-y',
    '-i', job.input,
    '-map', '0:v:0',
    '-vf', [...sourceFilters({ ...job, deinterlace: false }), `scale=${width}:${height}:flags=lanczos`, 'setsar=1'].join(','),
    '-c:v', 'libx264', '-preset', 'medium', '-profile:v', 'high', '-crf', '23',
  ];
  if (hasAudio) args.push('-map', '0:a:0', '-c:a', 'aac', '-b:a', '96k', '-ac', '2');
  args.push('-map_metadata', '-1', '-map_chapters', '-1', '-sn', '-dn', '-movflags', '+faststart', '-loglevel', 'error', output);
  return args;
}

export async function encodeLive(job: Pick<EncodeJob, 'input' | 'source' | 'hdrMethod'>, output: string): Promise<void> {
  await run(ffmpegPath(), buildLiveArgs(job, output));
}
